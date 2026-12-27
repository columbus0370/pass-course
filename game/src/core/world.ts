import { runAi, startPass } from './ai';
import { bestShot, evaluateLane, groundPassSpeed, keeperReach, leadPoint, passOption, shotSigma } from './model';
import { AI_EVERY_TICKS, BALL, DT, EAGLE, FEINT, GOAL, KEEPER, MOVE, PASS, PLAYER_MOVE, REQUEST, SCAN, SHOT, TACKLE, TICK_HZ } from './params';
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
    stun: 0,
  }));
  const seen: World['seen'] = {};
  for (const u of units) seen[u.id] = { dwell: 0, lastSeenTick: -9999, lastVisibleTick: -9999, lastVisiblePos: { ...u.pos } };
  return {
    situation: s,
    tick: 0,
    rng: createRng(s.seed),
    units,
    playerId: s.player_unit.unit_id,
    ball: { pos: { ...s.ball.pos }, vel: vec(0, 0), owner: s.ball.owner, pass: null, kickWindup: 0, pendingPass: null, pendingShot: false, shot: false, shotFrom: null, shotDir: 0, shotAim: null, shotTick: 0, keeperY: GOAL.y },
    holdTicks: 0,
    status: 'playing',
    failReason: null,
    events: [],
    requestActive: 0,
    requestCooldown: 0,
    pendingAnswerTicks: 0,
    scan: { phase: 'idle', awayTicks: 0, sinceAwayTicks: 0, counted: false, total: 0, fresh: false, ticks: [] },
    seen,
    lastReceiveBody: null,
    receivedOk: false,
    lastFeeder: null,
    gauge: s.variation?.assist === 'easy' ? 100 : 0,
    eagleTicks: 0,
    feint: { dir: null, sampleTick: 0, cooldown: 0 },
    lastSpotTick: -9999,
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
  saved: 'キーパーに止められた',
  blocked: 'シュートが敵に当たった',
};

const fail = (w: World, reason: FailReason): void => {
  if (w.status !== 'playing') return;
  w.status = 'fail';
  w.failReason = reason;
  w.events.push({ tick: w.tick, kind: 'fail', text: `失敗：${FAIL_TEXT[reason]}` });
};

/** Offside line = second-last opponent. Without an enemy GK in the data, assume one on the goal line. */
export const offsideLine = (w: World): number => {
  const xs = w.units.filter((u) => u.side === 'enemy').map((u) => u.pos.x);
  if (!w.units.some((u) => u.side === 'enemy' && u.role === 'GK')) xs.push(104.5);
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
  // A clear lane is always rewarded: no unlucky cut on a pass the player could see was on.
  for (const c of lane.pLane >= PASS.safeLane ? [] : [...lane.cuts].sort((a, b) => b.p - a.p)) {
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
const startShot = (w: World, from: Unit, gaze: number): void => {
  if (!w.situation.rules.shoot_enabled || w.ball.pendingPass || w.ball.pendingShot) return;
  w.ball.pendingShot = true;
  w.ball.shotDir = gaze;
  // Remember the spot aimed at, so moving during the kick motion does not drag the shot off it.
  const reach = GOAL.x - from.pos.x;
  w.ball.shotAim = Math.cos(gaze) > 0.1 && reach > 0 ? vec(GOAL.x, from.pos.y + reach * Math.tan(gaze)) : null;
  w.ball.kickWindup = SHOT.windupTicks;
};

const releaseShot = (w: World, from: Unit): void => {
  const aimed = w.ball.shotAim ? angleOf(sub(w.ball.shotAim, from.pos)) : w.ball.shotDir;
  const dir = aimed + nextGaussian(w.rng) * shotSigma(w, from.pos);
  w.ball.shotTick = w.tick;
  w.ball.keeperY = w.units.find((u) => u.side === 'enemy' && u.role === 'GK')?.pos.y ?? NaN;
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
    w.events.push({ tick: w.tick, kind: 'lost', text: `${u.number}番に奪われた` });
    fail(w, 'lost');
    return;
  }
  // Step 2 (pass type): the player's pass reached a teammate after a good first touch -> clear.
  // Goal-type stages clear only by scoring, so a completed pass does not finish them.
  if (!u.isPlayer && pass && from?.isPlayer && w.receivedOk && w.situation.clear_conditions.then !== 'goal') {
    if (u.id === w.lastFeeder) {
      w.receivedOk = false;
      w.events.push({ tick: w.tick, kind: 'hint', text: '出し手に戻した。もう一度受けて、別の味方につなごう' });
      return;
    }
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
    w.lastFeeder = from ? from.id : null;
    w.eagleTicks = 0;
    w.feint = { dir: null, sampleTick: w.tick, cooldown: 0 };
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

/** A sharp change of direction at speed wrong-foots opponents who are close. */
const detectFeint = (w: World, p: Unit, dir: number | null): void => {
  const f = w.feint;
  if (f.cooldown > 0) f.cooldown--;
  if (dir === null) {
    f.dir = null;
    f.sampleTick = w.tick;
    return;
  }
  if (f.dir !== null && f.cooldown === 0 && len(p.vel) >= FEINT.minSpeed && Math.abs(angleDiff(dir, f.dir)) >= deg(FEINT.minAngleDeg)) {
    const beaten = w.units.filter((e) => e.side === 'enemy' && e.role !== 'GK' && dist(e.pos, p.pos) <= FEINT.range);
    if (beaten.length) {
      for (const e of beaten) e.stun = FEINT.stunTicks;
      f.cooldown = FEINT.cooldownTicks;
      w.gauge = Math.min(100, w.gauge + 10);
      w.events.push({ tick: w.tick, kind: 'feint', text: `${beaten[0].number}番をかわした！` });
    }
    f.dir = dir;
    f.sampleTick = w.tick;
  } else if (f.dir === null || w.tick - f.sampleTick >= FEINT.sampleTicks) {
    f.dir = dir;
    f.sampleTick = w.tick;
  }
};

const applyPlayerInput = (w: World, p: Unit, input: PlayerInput): void => {
  // Gaze: the human turns the head instantly; the body follows (simplification of GD-050/072).
  const owner = w.ball.owner === p.id;
  if (input.eagle && !owner && w.eagleTicks === 0 && w.gauge >= 100) {
    w.gauge = 0;
    w.eagleTicks = EAGLE.ticks;
    w.events.push({ tick: w.tick, kind: 'eagle', text: 'イーグルアイ！' });
  }
  if (w.eagleTicks === 0) p.facing = turnToward(p.facing, input.gaze, MOVE.bodyTurnRate * 2 * DT);
  const mag = clamp(len(input.move), 0, 1);
  if (owner) detectFeint(w, p, mag > 0.5 ? angleOf(input.move) : null);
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

  if (w.eagleTicks > 0) return; // Eagle Eye: movement only
  if (input.request && !owner && w.requestCooldown === 0) {
    w.requestActive = REQUEST.activeTicks;
    w.requestCooldown = REQUEST.cooldownTicks;
    w.events.push({ tick: w.tick, kind: 'request', text: '「ヘイ！」（ボールを要求）' });
  }
  if (input.passTo && owner) {
    const to = w.units.find((u) => u.id === input.passTo && u.side === 'ally' && !u.isPlayer);
    if (to) startPass(w, p, to);
  }
  if (input.shoot && owner) startShot(w, p, input.gaze);
};

/**
 * First-person feel: whatever part of the velocity the stick is not asking for is removed by friction
 * right away, so the player neither slides after release nor drifts wide in turns.
 */
const playerVelocity = (vel: Vec, desired: Vec): Vec => {
  const wish = len(desired);
  const dir = wish > 0 ? norm(desired) : vec(0, 0);
  const along = vel.x * dir.x + vel.y * dir.y;
  const keep = clamp(along, 0, wish); // already going the right way
  const waste = sub(vel, scale(dir, keep));
  const w0 = len(waste);
  const against = along < 0 ? PLAYER_MOVE.counterFriction : 1;
  const w1 = Math.max(0, w0 - Math.max(w0, PLAYER_MOVE.stopSpeed) * PLAYER_MOVE.friction * against * DT);
  return add(scale(dir, Math.min(wish, keep + PLAYER_MOVE.accel * DT)), w0 > 0 ? scale(waste, w1 / w0) : waste);
};

const moveUnits = (w: World): void => {
  for (const u of w.units) {
    const toTarget = sub(u.target, u.pos);
    const d = len(toTarget);
    // Arrive smoothly: slow down within 1.5m of the target.
    const cutting = w.ball.pass?.cutter === u.id;
    const speed = (cutting ? 1.15 : 1) * u.targetSpeed * clamp(d / 1.5, 0, 1) * (u.stun > 0 ? 0.12 : 1);
    const desired = d > 0.05 ? scale(norm(toTarget), speed) : vec(0, 0);
    const dv = sub(desired, u.vel);
    const maxDv = MOVE.accel * (cutting ? 3 : 1) * DT; // the lane model has no run-up, so the cutter bursts
    u.vel = u.isPlayer ? playerVelocity(u.vel, desired) : len(dv) > maxDv ? add(u.vel, scale(norm(dv), maxDv)) : desired;
    u.pos = add(u.pos, scale(u.vel, DT));
    if (!u.isPlayer && len(u.vel) > 0.3) u.facing = turnToward(u.facing, angleOf(u.vel), MOVE.bodyTurnRate * DT);
    if (!u.isPlayer && len(u.vel) <= 0.3) u.facing = turnToward(u.facing, angleOf(sub(w.ball.pos, u.pos)), MOVE.bodyTurnRate * DT);
    if (u.stun > 0) u.stun--;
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

  // A shot can hit an outfield opponent on the way.
  if (b.shot) {
    const hit = w.units.find((u) => u.side === 'enemy' && u.role !== 'GK' && ballDist(b, u.pos) <= KEEPER.blockRadius);
    if (hit) {
      fail(w, 'blocked');
      return;
    }
  }
  // A shot reaching the goal line: goal, save or wide. Scoring always clears; the evaluation covers how it was done.
  if (b.shot && prevPos.x < GOAL.x && b.pos.x >= GOAL.x) {
    const t = (GOAL.x - prevPos.x) / Math.max(1e-9, b.pos.x - prevPos.x);
    const yCross = prevPos.y + (b.pos.y - prevPos.y) * t;
    if (Math.abs(yCross - GOAL.y) <= 3.66) {
      if (Math.abs(yCross - b.keeperY) <= keeperReach((w.tick - b.shotTick) * DT)) {
        fail(w, 'saved');
      } else {
        w.status = 'clear';
        const how = w.receivedOk ? (w.situation.clear_text ?? 'クリア！') : 'ゴール！枠の外で受けて決める別解だった';
        w.events.push({ tick: w.tick, kind: 'clear', text: `${how}　シュートを決めた` });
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
    // The cut was decided at release. Once the ball gets to the cut point the defender steps in, so a lane
    // shown as closed really is closed (GD-003).
    const start = sub(b.pos, pass.cutPoint!);
    const reached = start.x * b.vel.x + start.y * b.vel.y >= 0;
    if (dist(c.pos, b.pos) <= (reached ? BALL.cutStepRadius : BALL.controlRadius)) {
      w.events.push({ tick: w.tick, kind: 'cut', text: `パスカットされた（${c.number}番）` });
      gainBall(w, c);
      return;
    }
  }
  if (pass) {
    const r = unit(w, pass.to);
    if (pass.cutter && dist(unit(w, pass.cutter).pos, pass.cutPoint!) < BALL.cutStepRadius && sub(pass.cutPoint!, b.pos).x * b.vel.x + sub(pass.cutPoint!, b.pos).y * b.vel.y > 0) return;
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
    if (e.side !== 'enemy' || e.tackleCooldown > 0 || e.stun > 0) continue;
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

const spotted = (w: World, unitId: string, text: string): void => {
  w.lastSpotTick = w.tick;
  w.events.push({ tick: w.tick, kind: 'spot', text, unit: unitId });
};

/** "I see it!": the player has just looked at the teammate who is open (pass stages, C-21). */
const spotMate = (w: World, p: Unit, u: Unit): void => {
  if (u.id !== w.situation.variation?.open || w.tick < 25 || w.tick - w.lastSpotTick < 3 * TICK_HZ) return;
  if (passOption(w, p, u).lane.pLane >= 0.7) spotted(w, u.id, '見えた！');
};

/** Same for a shot: facing the goal with a real gap to aim at. Once per attempt. */
const spotShot = (w: World, p: Unit, gaze: number): void => {
  if (w.ball.owner !== p.id || !w.situation.rules.shoot_enabled || w.tick % 5 !== 0 || w.lastSpotTick > 0) return;
  if (Math.abs(angleDiff(gaze, angleOf(sub(vec(GOAL.x, GOAL.y), p.pos)))) > deg(25)) return;
  if (bestShot(w, p.pos).p >= 0.7) spotted(w, p.id, '見えた！シュートコース');
};

/** Scan counting (GD-051) and the "seen" record (D-08) for the human player. */
const trackVision = (w: World, p: Unit, gaze: number): void => {
  const s = w.scan;
  if (w.eagleTicks > 0) {
    // The overhead view shows everyone, but does not count as a scan.
    w.eagleTicks--;
    s.phase = 'idle';
    for (const u of w.units) {
      if (u.isPlayer) continue;
      w.seen[u.id] = { dwell: 0, lastSeenTick: w.tick, lastVisibleTick: w.tick, lastVisiblePos: { ...u.pos } };
    }
    const speed = len(w.ball.vel);
    if (w.ball.pass?.to === p.id && speed > 0 && dist(w.ball.pos, p.pos) / speed < EAGLE.endBeforeArrivalSec) w.eagleTicks = 0;
    return;
  }
  if (w.ball.owner !== p.id) {
    const ballDir = angleOf(sub(w.ball.pos, p.pos));
    const off = Math.abs(angleDiff(gaze, ballDir)) * (180 / Math.PI);
    if (s.phase === 'idle') {
      if (off >= SCAN.awayDeg) {
        s.phase = 'away';
        s.awayTicks = 0;
        s.sinceAwayTicks = 0;
        s.fresh = false;
      }
    } else {
      s.sinceAwayTicks++;
      if (off >= SCAN.awayDeg) s.awayTicks++;
      if (off <= SCAN.returnWithinDeg) {
        if (s.awayTicks >= Math.round(SCAN.dwellSec * TICK_HZ) && s.sinceAwayTicks <= Math.round(SCAN.returnSec * TICK_HZ)) {
          s.total++;
          s.ticks.push(w.tick);
          if (s.fresh) w.gauge = Math.min(100, w.gauge + EAGLE.scanGain);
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
    if (r.dwell >= dwellNeed) {
      if (w.tick - r.lastSeenTick > TICK_HZ) {
        s.fresh = true;
        spotMate(w, p, u);
      }
      r.lastSeenTick = w.tick;
    }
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
  spotShot(w, p, input.gaze);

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
