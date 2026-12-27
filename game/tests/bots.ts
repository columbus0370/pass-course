import { SITUATIONS } from '../src/situations';
import type { PlayerInput, Situation, World } from '../src/core/types';
import { createWorld, offsideLine, player, step } from '../src/core/world';
import { add, angleOf, clamp, dist, len, norm, scale, sub, vec, type Vec } from '../src/core/vec';
import { bestShot, evaluateLane, groundPassSpeed, passOption } from '../src/core/model';
import { varySituation } from '../src/core/variation';
import { createEvaluator } from '../src/core/evaluation';
import { angleDiff } from '../src/core/vec';
import { TICK_HZ } from '../src/core/params';

export let situation: Situation = SITUATIONS[0];

/**
 * LV-404 ②: the model answer must actually clear the situation.
 * Bot: run to the best receive position, keep the body open between the holder and the goal,
 * check over the shoulder now and then, and ask for the ball.
 */
let botTarget: Vec | null = null;

/** Best spot in the clear zone for the current holder's lane (what the hint/ideal position would show). */
const bestSpot = (w: World): Vec => {
  const z = situation.clear_conditions.zone;
  const holder = w.units.find((u) => u.id === w.ball.owner);
  const fallback = situation.answers!.best!.receive_pos!;
  if (!holder || holder.isPlayer) return botTarget ?? fallback;
  let best = fallback;
  let bestLane = -1;
  for (let x = z.x_min + 1; x <= z.x_max - 1; x += 1) {
    for (let y = z.y_min + 1; y <= z.y_max - 1; y += 1) {
      const p = vec(x, y);
      const d = dist(holder.pos, p);
      const lane = evaluateLane(w, holder.pos, p, groundPassSpeed(d), p).pLane - 0.01 * dist(p, player(w).pos);
      if (lane > bestLane) {
        bestLane = lane;
        best = p;
      }
    }
  }
  return best;
};

/** Step 2: pass to the teammate with the safest lane; with nothing on, give it back and start again. */
const bestPassTarget = (w: World): string | null => {
  const p = player(w);
  let best: string | null = null;
  let bestLane = -1;
  for (const u of w.units) {
    if (u.side !== 'ally' || u.isPlayer || u.id === w.lastFeeder) continue;
    const lane = passOption(w, p, u).lane.pLane;
    if (lane > bestLane) {
      bestLane = lane;
      best = u.id;
    }
  }
  if (bestLane >= 0.6) return best;
  const feeder = w.units.find((u) => u.id === w.lastFeeder);
  if (feeder && w.holdTicks > 50 && passOption(w, p, feeder).lane.pLane >= 0.6) return feeder.id;
  return w.holdTicks > 100 ? best : null;
};

export const modelAnswerBot = (w: World): PlayerInput => {
  const p = player(w);
  if (w.ball.owner === p.id) {
    // Goal-type stages (CF): dribble toward goal and shoot once in range.
    if (situation.clear_conditions.then === 'goal') {
      const goal = vec(105, 34);
      const shot = bestShot(w, p.pos);
      const enemy = w.units.filter((e) => e.side === 'enemy' && e.role !== 'GK').sort((a, b) => dist(a.pos, p.pos) - dist(b.pos, p.pos))[0];
      const close = dist(enemy.pos, p.pos);
      const shootNow = shot.p >= 0.85 || (close < 2 && shot.p >= 0.4) || w.holdTicks > 250;
      if (shootNow) return { move: vec(0, 0), sprint: false, gaze: shot.dir, request: false, passTo: null, shoot: true };
      // Carry toward goal, bending around the closest opponent (which is also what a feint is).
      let dir = angleOf(sub(goal, p.pos));
      const toEnemy = angleOf(sub(enemy.pos, p.pos));
      if (close < 3 && Math.abs(angleDiff(toEnemy, dir)) < 1.2) dir = toEnemy + (angleDiff(dir, toEnemy) >= 0 ? 1.3 : -1.3);
      return { move: vec(Math.cos(dir), Math.sin(dir)), sprint: true, gaze: angleOf(sub(goal, p.pos)), request: false, passTo: null, shoot: false };
    }
    // Take a short moment (0.3s) after the first touch, then pass.
    return { move: vec(0, 0), sprint: false, gaze: p.facing, request: false, passTo: w.holdTicks > 15 ? bestPassTarget(w) : null, shoot: false };
  }
  if (!botTarget || w.tick % 25 === 0) botTarget = bestSpot(w);
  let target = botTarget;
  // Stay onside until the pass is actually released (through-ball stages put the zone beyond the line).
  if (situation.rules.offside && !w.ball.pass) {
    const line = offsideLine(w);
    if (target.x > line - 0.3) target = vec(line - 0.3, target.y);
  }
  // A pass is on its way: step onto its line, like a human would.
  if (w.ball.pass?.to === p.id && len(w.ball.vel) > 0.3) {
    const dir = norm(w.ball.vel);
    const z = situation.clear_conditions.zone;
    // Meet the ball where its line crosses the zone, at the crossing point nearest to me,
    // so the receive both connects and counts.
    const rel = sub(p.pos, w.ball.pos);
    const tPlayer = Math.max(0, rel.x * dir.x + rel.y * dir.y);
    let t0 = 0;
    let t1 = Infinity;
    for (const [c0, d, lo, hi] of [
      [w.ball.pos.x, dir.x, z.x_min + 0.3, z.x_max - 0.3],
      [w.ball.pos.y, dir.y, z.y_min + 0.3, z.y_max - 0.3],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (c0 < lo || c0 > hi) {
          t0 = 1;
          t1 = 0;
          break;
        }
        continue;
      }
      let ta = (lo - c0) / d;
      let tb = (hi - c0) / d;
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
    }
    if (t0 <= t1) {
      target = add(w.ball.pos, scale(dir, clamp(tPlayer, t0, t1)));
    } else {
      // The line misses the zone: step to the zone edge if it passes close, else just meet the ball.
      const center = vec((z.x_min + z.x_max) / 2, (z.y_min + z.y_max) / 2);
      const relC = sub(center, w.ball.pos);
      const alongC = Math.max(0, relC.x * dir.x + relC.y * dir.y);
      const onLine = add(w.ball.pos, scale(dir, alongC));
      const inZone = vec(clamp(onLine.x, z.x_min + 0.3, z.x_max - 0.3), clamp(onLine.y, z.y_min + 0.3, z.y_max - 0.3));
      const meet = add(w.ball.pos, scale(dir, tPlayer));
      if (dist(inZone, onLine) < 1.2) target = inZone;
      else if (meet.x > z.x_min && meet.x < z.x_max && meet.y > z.y_min && meet.y < z.y_max) target = meet;
    }
  }
  const toTarget = sub(target, p.pos);
  const far = dist(p.pos, target) > 0.6;
  const holder = w.units.find((u) => u.id === (w.ball.pass?.from ?? w.ball.owner)) ?? p;
  // Open body: aim at the bisector of "toward the ball" and "toward goal" (GD-070).
  const toBall = norm(sub(holder.pos, p.pos));
  const open = angleOf(vec(toBall.x + 1, toBall.y));
  const t = w.tick / TICK_HZ;
  const shoulderCheck = !w.ball.pass && t % 2.5 > 2.1 && t % 2.5 < 2.4;
  return {
    move: far ? norm(toTarget) : vec(0, 0),
    sprint: dist(p.pos, target) > 3,
    gaze: shoulderCheck ? open + Math.PI * 0.6 : open,
    request: dist(p.pos, target) < 2 && w.tick % 10 === 0 && !w.ball.pass && passOption(w, holder, p).lane.pLane >= 0.82,
    passTo: null,
    shoot: false,
  };
};

/** One attempt at a fresh variation of the stage. */
export const play = (seed: number, s: Situation, bot: (w: World) => PlayerInput = modelAnswerBot) => {
  situation = varySituation(s, seed, 'normal');
  botTarget = null;
  const w = createWorld(situation);
  const ev = createEvaluator();
  while (w.status === 'playing') {
    step(w, bot(w));
    ev.observe(w);
  }
  return { w, ev: ev.result(w) };
};

/**
 * A player who never looks around: runs to the marked zone, spams the request button, then passes to
 * someone at random or shoots straight at the goal centre.
 */
export const blindBot = (pick: number) => (w: World): PlayerInput => {
  const p = player(w);
  const goal = vec(105, 34);
  const shootStage = situation.clear_conditions.then === 'goal';
  if (w.ball.owner === p.id) {
    const mates = w.units.filter((u) => u.side === 'ally' && !u.isPlayer && u.role !== 'GK');
    const toGoal = sub(goal, p.pos);
    const inRange = dist(goal, p.pos) < 20;
    return {
      move: shootStage && !inRange ? norm(toGoal) : vec(0, 0),
      sprint: true,
      gaze: shootStage ? angleOf(toGoal) : p.facing,
      request: false,
      passTo: !shootStage && w.holdTicks > 5 ? mates[(pick + Math.floor(w.tick / 50)) % mates.length].id : null,
      shoot: shootStage && inRange,
    };
  }
  const z = situation.clear_conditions.zone;
  let target = vec((z.x_min + z.x_max) / 2, (z.y_min + z.y_max) / 2);
  if (!w.ball.pass) target = vec(Math.min(target.x, offsideLine(w) - 0.3), target.y);
  const coming = w.ball.pass?.to === p.id;
  const toBall = norm(sub(w.ball.pos, p.pos));
  return { move: !coming && dist(target, p.pos) > 0.6 ? norm(sub(target, p.pos)) : vec(0, 0), sprint: true, gaze: angleOf(vec(toBall.x + 1, toBall.y)), request: w.tick % 10 === 0, passTo: null, shoot: false };
};

export const N = 60;
export const tally = (s: Situation, bot: (i: number) => (w: World) => PlayerInput) => {
  let clears = 0;
  let score = 0;
  let decide = 0;
  const reasons: Record<string, number> = {};
  for (let i = 0; i < N; i++) {
    const { w, ev } = play(1000 + i, s, bot(i));
    score += ev.total / N;
    decide += (ev.decide ?? 0) / N;
    if (w.status === 'clear') clears++;
    else reasons[w.failReason ?? '?'] = (reasons[w.failReason ?? '?'] ?? 0) + 1;
  }
  return { clears, score, decide, reasons };
};

