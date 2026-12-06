import { describe, expect, it } from 'vitest';
import { SITUATIONS } from '../src/situations';
import type { PlayerInput, Situation, World } from '../src/core/types';
import { bodyClass, createWorld, offsideLine, player, step } from '../src/core/world';
import { add, angleOf, clamp, dist, len, norm, scale, sub, vec, type Vec } from '../src/core/vec';
import { evaluateLane, groundPassSpeed, passOption } from '../src/core/model';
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

/** Step 2: pass to the teammate with the safest lane. */
const bestPassTarget = (w: World): string | null => {
  const p = player(w);
  let best: string | null = null;
  let bestLane = -1;
  for (const u of w.units) {
    if (u.side !== 'ally' || u.isPlayer) continue;
    const lane = passOption(w, p, u).lane.pLane;
    if (lane > bestLane) {
      bestLane = lane;
      best = u.id;
    }
  }
  return best;
};

export const modelAnswerBot = (w: World): PlayerInput => {
  const p = player(w);
  if (w.ball.owner === p.id) {
    // Goal-type stages (CF): dribble toward goal and shoot once in range.
    if (situation.clear_conditions.then === 'goal') {
      const goal = vec(105, 34);
      const dGoal = dist(p.pos, goal);
      const nearestEnemy = Math.min(...w.units.filter((e) => e.side === 'enemy').map((e) => dist(e.pos, p.pos)));
      const shootNow = w.receivedOk && (dGoal <= 19 || (dGoal <= 25 && nearestEnemy < 2.2));
      const toGoal = angleOf(sub(goal, p.pos));
      if (shootNow) return { move: vec(0, 0), sprint: false, gaze: toGoal, request: false, passTo: null, shoot: true };
      return { move: norm(sub(goal, p.pos)), sprint: true, gaze: toGoal, request: false, passTo: null, shoot: false };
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
    request: dist(p.pos, target) < 2 && w.tick % 40 === 0,
    passTo: null,
    shoot: false,
  };
};

export const play = (seed: number, s?: Situation) => {
  if (s) situation = s;
  botTarget = null;
  const w = createWorld({ ...situation, seed });
  while (w.status === 'playing') step(w, modelAnswerBot(w));
  return w;
};

describe.each(SITUATIONS.map((s) => [s.id, s] as const))('%s model answer', (_id, s) => {
  it('clears in most seeds (target: 80%+, LV-404)', () => {
    situation = s;
    let clears = 0;
    const reasons: Record<string, number> = {};
    const N = 40;
    for (let i = 0; i < N; i++) {
      const w = play(1000 + i);
      if (w.status === 'clear') clears++;
      else reasons[w.failReason ?? '?'] = (reasons[w.failReason ?? '?'] ?? 0) + 1;
    }
    console.log(`${s.id} model answer clear rate ${clears}/${N}`, reasons);
    expect(clears / N).toBeGreaterThanOrEqual(0.8);
  });
});

describe('body rule', () => {
  it('receiving with the back to goal does not clear', () => {
    expect(bodyClass(Math.PI, vec(62, 20), vec(44, 34))).not.toBe('open');
  });
});
