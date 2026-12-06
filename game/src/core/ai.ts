import { BALL, MOVE, REQUEST, TIERS } from './params';
import { clampInside, evaluateLane, groundPassSpeed, passOption, pitchValue, type PassOption } from './model';
import type { Unit, World } from './types';
import { add, dist, len, norm, scale, sub, vec, type Vec } from './vec';

const unitById = (w: World, id: string | null): Unit | undefined => (id ? w.units.find((u) => u.id === id) : undefined);

// AI positions stay 3m inside the lines, so passes to them never have to be played toward the touchline.
const clampToArea = (w: World, p: Vec): Vec => clampInside(w, p, 3);

/** Block shift: the whole unit slides with the ball (simplified zonal defending / support shape). */
const shiftedHome = (w: World, u: Unit, xFactor: number, yFactor: number): Vec => {
  const start = w.situation.ball.pos;
  const b = w.ball.pos;
  return clampToArea(w, vec(u.home.x + (b.x - start.x) * xFactor, u.home.y + (b.y - 34) * yFactor));
};

const nearest = (units: Unit[], p: Vec): Unit | undefined =>
  units.reduce<Unit | undefined>((best, u) => (!best || dist(u.pos, p) < dist(best.pos, p) ? u : best), undefined);

export const startPass = (w: World, from: Unit, to: Unit): void => {
  if (w.ball.owner !== from.id || w.ball.pendingPass) return;
  w.ball.pendingPass = to.id;
  w.ball.kickWindup = 12; // 0.25s (GD-027)
};

/** Best pass by expected value among lanes that are safe enough (AI-0xx: AI avoids reckless passes). */
const bestPass = (w: World, owner: Unit, minLane: number): PassOption | undefined => {
  let best: PassOption | undefined;
  for (const u of w.units) {
    if (u.side !== owner.side || u.id === owner.id) continue;
    const opt = passOption(w, owner, u);
    if (opt.lane.pLane < minLane) continue;
    if (!best || opt.ev > best.ev) best = opt;
  }
  return best;
};

const say = (w: World, kind: string, text: string): void => {
  w.events.push({ tick: w.tick, kind, text });
};

/** Ally ball holder decision (03_level_ai.md §4.2, simplified). */
const allyHolder = (w: World, owner: Unit): void => {
  const player = unitById(w, w.playerId)!;
  owner.target = owner.pos;
  owner.targetSpeed = 0;
  if (w.ball.pendingPass) return;

  const enemies = w.units.filter((u) => u.side === 'enemy');
  const closest = nearest(enemies, owner.pos);
  const pressured = closest !== undefined && dist(closest.pos, owner.pos) < 2.5;
  if (closest && dist(closest.pos, owner.pos) < 4) {
    // Shield: step away from the presser.
    owner.target = clampToArea(w, add(owner.pos, scale(norm(sub(owner.pos, closest.pos)), 2)));
    owner.targetSpeed = MOVE.walk;
  }

  // Answer the player's request (D-20): pass if the lane is good, otherwise a visible "not now".
  if (w.requestActive > 0 && w.pendingAnswerTicks === 0 && owner.id !== w.playerId) {
    const opt = passOption(w, owner, player);
    if (opt.lane.pLane >= REQUEST.answerMinLane) {
      w.pendingAnswerTicks = 15; // answer within 0.3s
      say(w, 'ally', `${owner.number}番「OK、出す！」`);
    } else {
      w.requestActive = 0;
      say(w, 'ally', `${owner.number}番「今は無理！コースが切られてる（成功率${Math.round(opt.lane.pLane * 100)}%）」`);
    }
    return;
  }

  const held = w.holdTicks;
  if ((pressured && held > 25) || held > 200) {
    // Under heavy pressure for long, accept riskier passes rather than losing the ball standing still.
    const opt = bestPass(w, owner, 0.7) ?? (pressured && held > 75 ? bestPass(w, owner, 0.4) : undefined);
    const target = opt && unitById(w, opt.to);
    if (opt && target && opt.ev > -0.05) startPass(w, owner, target);
  }
};

/** Per-world cache of support targets (keyed by world so parallel worlds never share state). */
const supportCache = new WeakMap<World, Map<string, Vec>>();
let supportTargets = new Map<string, Vec>();

/**
 * Support positioning (LV §4.1, simplified): around the unit's shifted home, pick the spot that
 * gives the holder the safest and most valuable passing lane, with a small cost for drifting.
 */
const supportSpot = (w: World, holder: Unit, u: Unit): Vec => {
  const home = shiftedHome(w, u, 0.5, 0.25);
  let best = home;
  let bestScore = -Infinity;
  for (let dx = -6; dx <= 6; dx += 3) {
    for (let dy = -6; dy <= 6; dy += 3) {
      const p = clampToArea(w, add(home, vec(dx, dy)));
      const d = dist(holder.pos, p);
      if (d < 6) continue;
      if (others(w, u).some((o) => dist(o.pos, p) < 5)) continue;
      const lane = evaluateLane(w, holder.pos, p, groundPassSpeed(d)).pLane;
      const score = lane * (0.6 + pitchValue(p)) - 0.01 * dist(p, home);
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
  }
  return best;
};

/**
 * Step onto the ball's path. Aim for the point of the rolling line nearest to where the pass was aimed
 * (the receiver was meant to be there), not just nearest to the receiver, so momentum does not carry
 * them past the line.
 */
const interceptPoint = (w: World, u: Unit): Vec => {
  const b = w.ball.pos;
  if (len(w.ball.vel) < 0.3) return b;
  const dir = norm(w.ball.vel);
  const ref = w.ball.pass?.aim && dist(u.pos, b) > 3 ? w.ball.pass.aim : u.pos;
  const rel = sub(ref, b);
  const along = rel.x * dir.x + rel.y * dir.y;
  return clampInside(w, along <= 0 ? b : add(b, scale(dir, along)));
};

const others = (w: World, u: Unit): Unit[] => w.units.filter((o) => o.side === u.side && o.id !== u.id);

export const runAi = (w: World): void => {
  supportTargets = supportCache.get(w) ?? new Map();
  supportCache.set(w, supportTargets);
  const tier = TIERS[w.situation.ai_tier];
  const owner = unitById(w, w.ball.owner);
  const pass = w.ball.pass;
  const ballSpeed = len(w.ball.vel);

  for (const u of w.units) {
    if (u.isPlayer) continue;
    u.targetSpeed = MOVE.jog;

    if (u.side === 'ally') {
      if (owner && owner.id === u.id) {
        allyHolder(w, u);
        continue;
      }
      if (pass && pass.to === u.id) {
        u.target = interceptPoint(w, u);
        u.targetSpeed = MOVE.sprint;
        continue;
      }
      if (!owner && !pass) {
        // Loose ball: nearest ally goes for it.
        const allies = w.units.filter((x) => x.side === 'ally' && !x.isPlayer);
        if (nearest(allies, w.ball.pos) === u) {
          u.target = w.ball.pos;
          u.targetSpeed = MOVE.sprint;
          continue;
        }
      }
      if (owner && owner.side === 'ally') {
        // Re-think the support position twice a second (keeps movement calm, avoids jitter).
        if ((w.tick / 5 + u.number) % 5 === 0 || !supportTargets.has(u.id)) supportTargets.set(u.id, supportSpot(w, owner, u));
        u.target = supportTargets.get(u.id)!;
        continue;
      }
      u.target = shiftedHome(w, u, 0.5, 0.25);
      continue;
    }

    // Enemy
    if (pass && pass.cutter === u.id && pass.cutPoint) {
      u.target = pass.cutPoint;
      u.targetSpeed = MOVE.sprint * tier.speedMul;
      continue;
    }
    if (!owner && (!pass || ballSpeed < BALL.looseCaptureMaxSpeed)) {
      const enemies = w.units.filter((x) => x.side === 'enemy');
      if (nearest(enemies, w.ball.pos) === u) {
        u.target = w.ball.pos;
        u.targetSpeed = MOVE.sprint * tier.speedMul;
        continue;
      }
    }
    const pressers = w.units.filter((x) => x.side === 'enemy' && x.aiProfile !== 'df_line');
    if (owner && owner.side === 'ally' && nearest(pressers, owner.pos) === u && dist(u.pos, owner.pos) < 16) {
      // Press the ball, approaching from the goal side.
      const goalSide = add(owner.pos, vec(1.0, 0));
      u.target = goalSide;
      u.targetSpeed = dist(u.pos, owner.pos) > 4 ? MOVE.sprint * 0.85 * tier.speedMul : MOVE.jog;
      continue;
    }
    if (u.aiProfile === 'df_line') {
      u.target = shiftedHome(w, u, 0.35, 0.45);
      continue;
    }
    u.target = shiftedHome(w, u, 0.45, 0.4);
  }
};
