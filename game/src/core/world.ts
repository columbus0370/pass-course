import { runAi, startPass } from './ai';
import { evaluateLane, groundPassSpeed, leadPoint } from './model';
import { AI_EVERY_TICKS, BALL, DT, GOAL, MOVE, PASS, REQUEST, SCAN, SHOT, TACKLE, TICK_HZ } from './params';
import { createRng, nextFloat, nextGaussian } from './rng';
import type { FailReason, PlayerInput, Situation, Unit, World } from './types';
import { add, angleDiff, angleOf, clamp, deg, dist, fromAngle, len, norm, scale, sub, turnToward, vec, type Vec } from './vec';

export const NO_INPUT: PlayerInput = { move: vec(0, 0), sprint: false, gaze: 0, request: false, passTo: null, shoot: false };

export const createWorld = (s: Situation): World => {
  const units: Unit[] = s.units.map((u) => ({
    id: u.id,
    side: u.side,
    role: u.role,
    number: u.number,
    isPlayer: u.id === s.player_unit.unit_id,
    aiProfile: u.ai_profile,
    speedRating: u.speed_rating ?? 1,
    pos: { ...u.pos },
    vel: vec(0, 0),
    facing: deg(u.facing_deg),
    home: { ...u.pos },
    target: { ...u.pos },
    targetSpeed: 0,
    tackleCooldown: 0,
    touchLock: 0,
  }));
  const seen: World['seen'] = {};
  for (const u of units) seen[u.id] = { dwell: 0, lastSeenTick: -9999, lastVisibleTick: -9999, lastVisiblePos: { ...u.pos } };
  return {
    situation: s,
    tick: 0,
    rng: createRng(s.seed),
    units,
    playerId: s.player_unit.unit_id,
    ball: { pos: { ...s.ball.pos }, vel: vec(0, 0), owner: s.ball.owner, pass: null, kickWindup: 0, pendingPass: null, pendingShot: false, shot: false, shotFrom: null, shotDir: 0 },
    holdTicks: 0,
    status: 'playing',
    failReason: null,
    events: [],
    requestActive: 0,
    requestCooldown: 0,
    pendingAnswerTicks: 0,
    scan: { phase: 'idle', awayTicks: 0, sinceAwayTicks: 0, counted: false, total: 0, ticks: [] },
    seen,
    lastReceiveBody: null,
    receivedOk: false,
  };
};

export const unit = (w: World, id: string): Unit => {
  const u = w.units.find((x) => x.id === id);
  if (!u) throw new Error(`unknown unit ${id}`);
  return u;
};

export const player = (w: World): Unit => unit(w, w.playerId);

const FAIL_TEXT: Record<FailReason, string> = {
  lost: 'ボールを奪われた',
  out_of_play: 'ボールがエリアの外に出た',
  offside: 'オフサイド',
  time_up: '時間切れ',
  missed_shot: 'シュートは枠を外れた',
  early_goal: 'ゴール！でも、このステージはまず緑の枠で受けるのが課題',
};

const fail = (w: World, reason: FailReason): void => {
  if (w.status !== 'playing') return;
  w.status = 'fail';
  w.failReason = reason;
  w.events.push({ tick: w.tick, kind: 'fail', text: `失敗：${FAIL_TEXT[reason]}` });
};

/** Offside line = second-last opponent. Enemy GK is not on the field in the prototype, so assume one on the goal line. */
export const offsideLine = (w: World): number => {
  const xs = w.units.filter((u) => u.side === 'enemy').map((u) => u.pos.x);
  xs.push(104.5);
  xs.sort((a, b) => b - a);
  return xs[1];
};

/** Body orientation when receiving (GD-070): compare facing with the bisector of "toward the ball" and "toward goal". */
export const bodyClass = (facing: number, receiverPos: Vec, ballFrom: Vec): 'open' | 'semi' | 'closed' => {
  const toBall = norm(sub(ballFrom, receiverPos));
  const bisector = norm(add(toBall, vec(1, 0)));
  const ref = len(bisector) > 1e-6 ? angleOf(bisector) : angleOf(toBall) + Math.PI / 2;
  const d = Math.abs(angleDiff(facing, ref)) * (180 / Math.PI);
  return d <= 30 ? 'open' : d <= 60 ? 'semi' : 'closed';
};

const releasePass = (w: World, from: Unit, to: Unit): void => {
  const aim = leadPoint(w, from.pos, to);
  const d = dist(from.pos, aim);
  const v0 = groundPassSpeed(d);
  // Direction error (GD-103, simplified: pressure and distance only).
  const enemyNear = w.units.some((u) => u.side === 'enemy' && dist(u.pos, from.pos) < 3);
  const sigma = deg(PASS.sigmaDeg) * (enemyNear ? 1.6 : 1) * (1 + d / 40);
  const dir = angleOf(sub(aim, from.pos)) + nextGaussian(w.rng) * sigma;
  const realAim = add(from.pos, fromAngle(dir, d));
  const lane = evaluateLane(w, from.pos, realAim, v0, to.pos);
  // Decide the cut once, with the seeded RNG (D-12). The chosen defender then runs to the cut point.
  let cutter: string | null = null;
  let cutPoint: Vec | null = null;
  for (const c of lane.cuts) {
    if (nextFloat(w.rng) < c.p) {
      cutter = c.id;
      cutPoint = c.point;
      break;
    }
  }
  const receiverOffside =
    w.situation.rules.offside && to.pos.x > 52.5 && to.pos.x > from.pos.x && to.pos.x > offsideLine(w);
  w.ball.owner = null;
  w.ball.vel = fromAngle(dir, v0);
  w.ball.pass = { from: from.id, to: to.id, releaseTick: w.tick, cutter, cutPoint, pLane: lane.pLane, receiverOffside, aim };
  from.touchLock = 20;
  w.holdTicks = 0;
  w.events.push({
    tick: w.tick,
    kind: 'pass',
    text: `${from.number}番 → ${to.number}番へパス（成功率${Math.round(lane.pLane * 100)}%）`,
  });
};

/** Trigger a shot (GD-120: simple, direction = gaze). Released after the same windup as a pass. */
const startShot = (w: World, gaze: number): void => {
  if (!w.situation.rules.shoot_enabled || w.ball.pendingPass || w.ball.pendingShot) return;
  w.ball.pendingShot = true;
  w.ball.shotDir = gaze;
  w.ball.kickWindup = SHOT.windupTicks;
};

const releaseShot = (w: World, from: Unit): void => {
  const goal = vec(GOAL.x, GOAL.y);
  const d = dist(from.pos, goal);
  const enemyNear = w.units.some((u) => u.side === 'enemy' && dist(u.pos, from.pos) < 3);
  const sigma = deg(SHOT.sigmaDeg) * (enemyNear ? 1.5 : 1) * (1 + d / 60);
  const dir = w.ball.shotDir + nextGaussian(w.rng) * sigma;
  w.ball.owner = null;
  w.ball.vel = fromAngle(dir, SHOT.speed);
  w.ball.pass = null;
  w.ball.shot = true;
  w.ball.shotFrom = from.id;
  from.touchLock = 20;
  w.holdTicks = 0;
  w.events.push({ tick: w.tick, kind: 'shot', text: 'シュート！' });
};

const gainBall = (w: World, u: Unit): void => {
  const pass = w.ball.pass;
  const from = pass ? unit(w, pass.from) : null;
  w.ball.owner = u.id;
  w.ball.vel = vec(0, 0);
  w.ball.pass = null;
  w.ball.shot = false;
  w.ball.shotFrom = null;
  w.holdTicks = 0;
  if (u.side === 'enemy') {
    fail(w, 'lost');
    return;
  }
  // Step 2 (pass type): the player's pass reached a teammate after a good first touch -> clear.
  // Goal-type stages clear only by scoring, so a completed pass does not finish them.
  if (!u.isPlayer && pass && from?.isPlayer && w.receivedOk && w.situation.clear_conditions.then !== 'goal') {
    w.status = 'clear';
    w.events.push({ tick: w.tick, kind: 'clear', text: `${w.situation.clear_text ?? 'クリア！'}　${u.number}番へつないだ` });
    return;
  }
  if (u.isPlayer) {
    w.requestActive = 0;
    if (pass && pass.to === u.id && pass.receiverOffside) {
      fail(w, 'offside');
      return;
    }
    const body = bodyClass(u.facing, u.pos, from ? from.pos : w.ball.pos);
    w.lastReceiveBody = body;
    const bodyText = body === 'open' ? '前を向ける体の向き（オープン）' : body === 'semi' ? '半身（セミ）' : '背中向き（クローズ）';
    w.events.push({ tick: w.tick, kind: 'receive', text: `受けた：${bodyText}` });
    checkClear(w, u, body);
  }
};

/** Step 1: receiving in the zone with the right body shape. Clearing needs a completed pass afterwards. */
const checkClear = (w: World, u: Unit, body: 'open' | 'semi' | 'closed'): void => {
  const c = w.situation.clear_conditions;
  const z = c.zone;
  const inZone = u.pos.x >= z.x_min && u.pos.x <= z.x_max && u.pos.y >= z.y_min && u.pos.y <= z.y_max;
  const bodyOk = c.body === 'any' || body === 'open' || (c.body === 'semi' && body === 'semi');
  w.receivedOk = inZone && bodyOk;
  if (w.receivedOk) {
    const hint =
      w.situation.clear_conditions.then === 'goal' ? 'ナイストラップ！ドリブルで運んで、シュートを打とう' : 'ナイストラップ！次は味方にパスをつなごう';
    w.events.push({ tick: w.tick, kind: 'hint', text: hint });
  } else if (inZone) {
    const hint = c.body === 'semi' ? '位置は良い。半身（ボールとゴールの両方が見える向き）で受けよう' : '位置は良い。体を開いて（ボールとゴールの間を向いて）受けよう';
    w.events.push({ tick: w.tick, kind: 'hint', text: `${hint}（一度戻して、もう一度）` });
  } else {
    w.events.push({ tick: w.tick, kind: 'hint', text: '緑の枠の中で受けよう（一度戻して、もう一度）' });
  }
};

const applyPlayerInput = (w: World, p: Unit, input: PlayerInput): void => {
  // Gaze: the human turns the head instantly; the body follows (simplification of GD-050/072).
  p.facing = turnToward(p.facing, input.gaze, MOVE.bodyTurnRate * 2 * DT);
  const mag = clamp(len(input.move), 0, 1);
  const owner = w.ball.owner === p.id;
  const top = owner ? (input.sprint ? 6.5 : 5.5) : input.sprint ? MOVE.sprint : MOVE.jog;
  p.target = mag > 0.05 ? add(p.pos, scale(norm(input.move), 5)) : p.pos;
  p.targetSpeed = top * mag;
  // Receive assist: with no move input, step onto the line of a pass that is coming to you.
  if (mag <= 0.05 && w.ball.pass?.to === p.id && len(w.ball.vel) > 0.3) {
    const dir = norm(w.ball.vel);
    const rel = sub(p.pos, w.ball.pos);
    const along = Math.max(0, rel.x * dir.x + rel.y * dir.y);
    p.target = add(w.ball.pos, scale(dir, along));
    p.targetSpeed = MOVE.jog;
  }

  if (input.request && !owner && w.requestCooldown === 0) {
    w.requestActive = REQUEST.activeTicks;
    w.requestCooldown = REQUEST.cooldownTicks;
    w.events.push({ tick: w.tick, kind: 'request', text: '「ヘイ！」（ボールを要求）' });
  }
  if (input.passTo && owner) {
    const to = w.units.find((u) => u.id === input.passTo && u.side === 'ally' && !u.isPlayer);
    if (to) startPass(w, p, to);
  }
  if (input.shoot && owner) startShot(w, input.gaze);
};

const moveUnits = (w: World): void => {
  for (const u of w.units) {
    const toTarget = sub(u.target, u.pos);
    const d = len(toTarget);
    // Arrive smoothly: slow down within 1.5m of the target.
    const speed = u.targetSpeed * clamp(d / 1.5, 0, 1);
    const desired = d > 0.05 ? scale(norm(toTarget), speed) : vec(0, 0);
    const dv = sub(desired, u.vel);
    const maxDv = MOVE.accel * DT;
    u.vel = len(dv) > maxDv ? add(u.vel, scale(norm(dv), maxDv)) : desired;
    u.pos = add(u.pos, scale(u.vel, DT));
    if (!u.isPlayer && len(u.vel) > 0.3) u.facing = turnToward(u.facing, angleOf(u.vel), MOVE.bodyTurnRate * DT);
    if (!u.isPlayer && len(u.vel) <= 0.3) u.facing = turnToward(u.facing, angleOf(sub(w.ball.pos, u.pos)), MOVE.bodyTurnRate * DT);
    if (u.touchLock > 0) u.touchLock--;
    if (u.tackleCooldown > 0) u.tackleCooldown--;
  }
};

const updateBall = (w: World): void => {
  const b = w.ball;
  if (b.owner) {
    const o = unit(w, b.owner);
    const dir = len(o.vel) > 0.5 ? angleOf(o.vel) : o.facing;
    b.pos = add(o.pos, fromAngle(dir, BALL.dribbleOffset));
    w.holdTicks++;
    if (b.pendingShot) {
      b.kickWindup--;
      if (b.kickWindup <= 0) {
        b.pendingShot = false;
        releaseShot(w, o);
      }
    } else if (b.pendingPass) {
      b.kickWindup--;
      if (b.kickWindup <= 0) {
        const to = unit(w, b.pendingPass);
        b.pendingPass = null;
        releasePass(w, o, to);
      }
    }
    return;
  }

  // Ball rolling: constant deceleration.
  const prevPos = { ...b.pos };
  const speed = len(b.vel);
  if (speed > 0) {
    const ns = Math.max(0, speed - BALL.rollDecel * DT);
    b.vel = ns > 0.05 ? scale(norm(b.vel), ns) : vec(0, 0);
    b.pos = add(b.pos, scale(b.vel, DT));
  }

  // A shot crossing the goal line: goal (clear only after step 1), post/wide, or too early.
  if (b.shot && prevPos.x < GOAL.x && b.pos.x >= GOAL.x) {
    const t = (GOAL.x - prevPos.x) / Math.max(1e-9, b.pos.x - prevPos.x);
    const yCross = prevPos.y + (b.pos.y - prevPos.y) * t;
    if (Math.abs(yCross - GOAL.y) <= 3.66) {
      if (w.receivedOk) {
        w.status = 'clear';
        w.events.push({ tick: w.tick, kind: 'clear', text: `${w.situation.clear_text ?? 'クリア！'}　シュートを決めた` });
      } else {
        fail(w, 'early_goal');
      }
    } else {
      fail(w, 'missed_shot');
    }
    return;
  }

  // Out of play: over the real pitch lines, or clearly (5m+) outside this situation's area.
  const a = w.situation.pitch_area;
  const m = 5;
  const outsidePitch = b.pos.x < 0 || b.pos.x > 105 || b.pos.y < 0 || b.pos.y > 68;
  const farOutsideArea = b.pos.x < a.x_min - m || b.pos.x > a.x_max + m || b.pos.y < a.y_min - m || b.pos.y > a.y_max + m;
  if (outsidePitch || farOutsideArea) {
    fail(w, 'out_of_play');
    return;
  }

  const pass = b.pass;
  if (pass?.cutter) {
    const c = unit(w, pass.cutter);
    if (dist(c.pos, b.pos) <= BALL.controlRadius) {
      w.events.push({ tick: w.tick, kind: 'cut', text: `パスカットされた（${c.number}番）` });
      gainBall(w, c);
      return;
    }
  }
  if (pass) {
    const r = unit(w, pass.to);
    if (r.touchLock === 0 && ballDist(b, r.pos) <= reach(r, BALL.receiveRadius, BALL.playerControlRadius)) {
      // No miscontrol: a ball that reaches the receiver is always controlled.
      gainBall(w, r);
      return;
    }
  }
  // Loose (or slow) ball: the closest unit within reach takes it.
  // A shot in flight is too fast to control (like a pass, it can only be cut by a designated cutter).
  if ((!pass || len(b.vel) < BALL.looseCaptureMaxSpeed) && !(b.shot && len(b.vel) >= BALL.looseCaptureMaxSpeed)) {
    let best: Unit | null = null;
    for (const u of w.units) {
      if (u.touchLock > 0) continue;
      if (pass && u.side === 'enemy' && pass.cutter !== u.id && len(b.vel) >= BALL.looseCaptureMaxSpeed) continue;
      const d = ballDist(b, u.pos);
      if (d <= reach(u, BALL.looseCaptureRadius, BALL.playerLooseCaptureRadius) && (!best || d < ballDist(b, best.pos))) best = u;
    }
    if (best) gainBall(w, best);
  }
};

/** Receive reach: wider for the human player. */
const reach = (u: Unit, normal: number, player: number): number => (u.isPlayer ? player : normal);

/** Distance from p to the ball's path during the last tick, so a fast ball cannot skip past a receiver. */
const ballDist = (b: World['ball'], p: Vec): number => {
  const prev = sub(b.pos, scale(b.vel, DT));
  const seg = sub(b.pos, prev);
  const l2 = seg.x * seg.x + seg.y * seg.y;
  const t = l2 > 0 ? clamp(((p.x - prev.x) * seg.x + (p.y - prev.y) * seg.y) / l2, 0, 1) : 1;
  return dist(p, add(prev, scale(seg, t)));
};

const tackles = (w: World): void => {
  const owner = w.ball.owner ? unit(w, w.ball.owner) : null;
  if (!owner || owner.side !== 'ally') return;
  for (const e of w.units) {
    if (e.side !== 'enemy' || e.tackleCooldown > 0) continue;
    if (dist(e.pos, owner.pos) > TACKLE.range) continue;
    e.tackleCooldown = TACKLE.intervalTicks;
    // Shield (GD-113): owner's back toward the tackler halves the chance.
    const toEnemy = angleOf(sub(e.pos, owner.pos));
    const shield = Math.abs(angleDiff(owner.facing + Math.PI, toEnemy)) < deg(45);
    const p = Math.min(0.95, TACKLE.baseWin * (shield ? 0.5 : 1));
    if (nextFloat(w.rng) < p) {
      w.events.push({ tick: w.tick, kind: 'tackle', text: `${e.number}番にボールを奪われた` });
      w.ball.pendingPass = null;
      gainBall(w, e);
      return;
    }
  }
};

/** Scan counting (GD-051) and the "seen" record (D-08) for the human player. */
const trackVision = (w: World, p: Unit, gaze: number): void => {
  const s = w.scan;
  if (w.ball.owner !== p.id) {
    const ballDir = angleOf(sub(w.ball.pos, p.pos));
    const off = Math.abs(angleDiff(gaze, ballDir)) * (180 / Math.PI);
    if (s.phase === 'idle') {
      if (off >= SCAN.awayDeg) {
        s.phase = 'away';
        s.awayTicks = 0;
        s.sinceAwayTicks = 0;
      }
    } else {
      s.sinceAwayTicks++;
      if (off >= SCAN.awayDeg) s.awayTicks++;
      if (off <= SCAN.returnWithinDeg) {
        if (s.awayTicks >= Math.round(SCAN.dwellSec * TICK_HZ) && s.sinceAwayTicks <= Math.round(SCAN.returnSec * TICK_HZ)) {
          s.total++;
          s.ticks.push(w.tick);
        }
        s.phase = 'idle';
      }
    }
  } else {
    s.phase = 'idle';
  }

  const dwellNeed = Math.round(SCAN.dwellSec * TICK_HZ);
  for (const u of w.units) {
    if (u.isPlayer) continue;
    const r = w.seen[u.id];
    const off = Math.abs(angleDiff(gaze, angleOf(sub(u.pos, p.pos)))) * (180 / Math.PI);
    r.dwell = off <= SCAN.seenHalfAngleDeg ? r.dwell + 1 : 0;
    if (r.dwell >= dwellNeed) r.lastSeenTick = w.tick;
    if (off <= SCAN.fovHalfDeg) {
      r.lastVisibleTick = w.tick;
      r.lastVisiblePos = { ...u.pos };
    }
  }
};

/** Advance the world by one fixed tick (1/50s). Pure function of (world, input, seeded RNG). */
export const step = (w: World, input: PlayerInput): void => {
  if (w.status !== 'playing') return;
  const p = player(w);
  applyPlayerInput(w, p, input);

  if (w.pendingAnswerTicks > 0) {
    w.pendingAnswerTicks--;
    if (w.pendingAnswerTicks === 0 && w.ball.owner && w.ball.owner !== p.id && w.requestActive > 0) {
      startPass(w, unit(w, w.ball.owner), p);
      w.requestActive = 0;
    }
  }
  if (w.tick % AI_EVERY_TICKS === 0) runAi(w);

  moveUnits(w);
  updateBall(w);
  if (w.status === 'playing') tackles(w);
  trackVision(w, p, input.gaze);

  if (w.requestActive > 0) w.requestActive--;
  if (w.requestCooldown > 0) w.requestCooldown--;
  w.tick++;
  if (w.status === 'playing' && w.tick >= w.situation.time_limit_sec * TICK_HZ) fail(w, 'time_up');
};

export const timeLeft = (w: World): number => Math.max(0, w.situation.time_limit_sec - w.tick / TICK_HZ);

/** Deterministic fingerprint of the state, used by tests and replay checks. */
export const fingerprint = (w: World): string =>
  [
    w.tick,
    w.status,
    w.ball.owner ?? '-',
    w.ball.pos.x.toFixed(6),
    w.ball.pos.y.toFixed(6),
    ...w.units.map((u) => `${u.id}:${u.pos.x.toFixed(6)},${u.pos.y.toFixed(6)}`),
    w.rng.state,
  ].join('|');
