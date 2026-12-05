import { BALL, CUT, GOAL, PITCH, TIERS } from './params';
import type { Unit, World } from './types';
import { add, clamp, dist, norm, scale, sub, type Vec } from './vec';

/** Pitch value V(p) in [0,1] for the attacking side (GD-010). */
export const pitchValue = (p: Vec): number => {
  const d = Math.max(dist(p, GOAL), 0.01);
  const cos = clamp((GOAL.x - p.x) / d, -1, 1);
  return 0.02 + 0.98 * Math.exp(-d / 18) * (0.6 + 0.4 * cos);
};

/** Loss cost (GD-011): losing the ball near our own goal costs more. */
export const lossCost = (p: Vec): number => {
  const mirrored = { x: PITCH.length - p.x, y: PITCH.width - p.y };
  return 0.05 + 0.5 * pitchValue(mirrored);
};

/** Initial speed for a ground pass that arrives at about BALL.arriveSpeed (GD-102). */
export const groundPassSpeed = (distance: number): number => {
  const v0 = Math.sqrt(BALL.arriveSpeed ** 2 + 2 * BALL.rollDecel * distance);
  return clamp(v0, BALL.groundSpeedMin, BALL.groundSpeedMax);
};

/** Time for a ground ball with initial speed v0 to cover distance d, or Infinity if it stops first. */
export const groundTravelTime = (v0: number, d: number): number => {
  const a = BALL.rollDecel;
  const disc = v0 * v0 - 2 * a * d;
  if (disc < 0) return Infinity;
  return (v0 - Math.sqrt(disc)) / a;
};

/** The intended receiver is expecting the ball, so reacts faster than a defender. */
const RECEIVER_REACTION = 0.1;

export interface LaneResult {
  pLane: number;
  /** Per enemy: cut probability and the point where they have the best chance. */
  cuts: { id: string; p: number; point: Vec }[];
  travelTime: number;
}

/**
 * Pass lane evaluation (GD-104/105). Shared by the evaluation, the ally AI and the actual cut
 * decision so that "the lane looked open" and "the pass got cut" never disagree (GD-003).
 */
export const evaluateLane = (world: World, from: Vec, to: Vec, v0: number, receiver: Vec = to): LaneResult => {
  const reaction = TIERS[world.situation.ai_tier].reaction;
  const speedMul = TIERS[world.situation.ai_tier].speedMul;
  const dir = norm(sub(to, from));
  const total = dist(from, to);
  const travelTime = groundTravelTime(v0, total);
  const tEnd = Number.isFinite(travelTime) ? travelTime : v0 / BALL.rollDecel;
  const cuts: LaneResult['cuts'] = [];
  let pLane = 1;
  for (const u of world.units) {
    if (u.side !== 'enemy') continue;
    const speed = CUT.defenderSpeed * u.speedRating * speedMul;
    let best = -Infinity;
    let bestPoint = from;
    for (let t = CUT.sampleDt; t <= tEnd + 1e-9; t += CUT.sampleDt) {
      const s = Math.min(v0 * t - 0.5 * BALL.rollDecel * t * t, total);
      const p = add(from, scale(dir, s));
      const tDef = reaction + Math.max(0, dist(u.pos, p) - CUT.reachRadius) / speed;
      // The receiver also comes to meet the ball: the defender must beat both (GD-104 amendment).
      const tRecv = RECEIVER_REACTION + Math.max(0, dist(receiver, p) - CUT.reachRadius) / CUT.defenderSpeed;
      const margin = Math.min(t, tRecv) - tDef;
      if (margin > best) {
        best = margin;
        bestPoint = p;
      }
    }
    const p = 1 / (1 + Math.exp(-CUT.k * best));
    cuts.push({ id: u.id, p, point: bestPoint });
    pLane *= 1 - p;
  }
  return { pLane, cuts, travelTime: tEnd };
};

/** Where to aim a pass to a (possibly moving) teammate: one-step lead on its velocity. */
export const leadPoint = (world: World, from: Vec, receiver: Unit): Vec => {
  const d = dist(from, receiver.pos);
  const t = groundTravelTime(groundPassSpeed(d), d);
  // The human player changes direction more often than the AI, so lead them less.
  const maxLead = receiver.isPlayer ? 0.8 : 1.5;
  const lead = Number.isFinite(t) ? Math.min(t, maxLead) : 0;
  return clampInside(world, add(receiver.pos, scale(receiver.vel, lead)), 3);
};

/** Keep a point inside the situation area and at least `margin` m inside the real pitch lines. */
export const clampInside = (world: World, p: Vec, margin = 1.5): Vec => {
  const a = world.situation.pitch_area;
  return {
    x: clamp(p.x, Math.max(a.x_min, margin), Math.min(a.x_max, PITCH.length - margin)),
    y: clamp(p.y, Math.max(a.y_min, margin), Math.min(a.y_max, PITCH.width - margin)),
  };
};

export interface PassOption {
  to: string;
  aim: Vec;
  v0: number;
  lane: LaneResult;
  ev: number;
}

/** Expected value of a ground pass to a teammate (GD-151, simplified for the prototype). */
export const passOption = (world: World, from: Unit, to: Unit): PassOption => {
  const aim = leadPoint(world, from.pos, to);
  const v0 = groundPassSpeed(dist(from.pos, aim));
  const lane = evaluateLane(world, from.pos, aim, v0, to.pos);
  const cutPoint = lane.cuts.reduce((a, b) => (b.p > a.p ? b : a), { id: '', p: 0, point: aim }).point;
  const ev = lane.pLane * pitchValue(aim) - (1 - lane.pLane) * lossCost(cutPoint);
  return { to: to.id, aim, v0, lane, ev };
};
