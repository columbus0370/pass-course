import { describe, expect, it } from 'vitest';
import { SITUATIONS } from '../src/situations';
import type { PlayerInput, Situation, World } from '../src/core/types';
import { bodyClass, createWorld, player, step } from '../src/core/world';
import { add, angleOf, dist, len, norm, scale, sub, vec, type Vec } from '../src/core/vec';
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
    // Take a short moment (0.3s) after the first touch, then pass.
    return { move: vec(0, 0), sprint: false, gaze: p.facing, request: false, passTo: w.holdTicks > 15 ? bestPassTarget(w) : null };
  }
  if (!botTarget || w.tick % 25 === 0) botTarget = bestSpot(w);
  let target = botTarget;
  // A pass is on its way: step onto its line, like a human would.
  if (w.ball.pass?.to === p.id && len(w.ball.vel) > 0.3) {
    const dir = norm(w.ball.vel);
    const rel = sub(p.pos, w.ball.pos);
    const along = Math.max(0, rel.x * dir.x + rel.y * dir.y);
    const meet = add(w.ball.pos, scale(dir, along));
    const z = situation.clear_conditions.zone;
    if (meet.x > z.x_min && meet.x < z.x_max && meet.y > z.y_min && meet.y < z.y_max) target = meet;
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
