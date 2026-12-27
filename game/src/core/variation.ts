import { createRng, nextFloat } from './rng';
import type { Assist, Situation, SituationUnit } from './types';
import { add, dist, scale, sub, vec, type Vec } from './vec';

const swapSides = (t: string): string => t.replace(/[左右]/g, (c) => (c === '左' ? '右' : '左'));
const mirrorY = (p: Vec): Vec => vec(p.x, 68 - p.y);

const segmentDist = (p: Vec, a: Vec, b: Vec): number => {
  const ab = sub(b, a);
  const k = Math.min(1, Math.max(0, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / (ab.x * ab.x + ab.y * ab.y)));
  return dist(p, add(a, scale(ab, k)));
};

const mirror = (s: Situation): Situation => ({
  ...s,
  goal_text: swapSides(s.goal_text),
  clear_text: s.clear_text && swapSides(s.clear_text),
  pitch_area: { ...s.pitch_area, y_min: 68 - s.pitch_area.y_max, y_max: 68 - s.pitch_area.y_min },
  units: s.units.map((u) => ({ ...u, pos: mirrorY(u.pos), facing_deg: -u.facing_deg })),
  ball: { ...s.ball, pos: mirrorY(s.ball.pos) },
  clear_conditions: { ...s.clear_conditions, zone: { ...s.clear_conditions.zone, y_min: 68 - s.clear_conditions.zone.y_max, y_max: 68 - s.clear_conditions.zone.y_min } },
  answers: s.answers?.best?.receive_pos ? { ...s.answers, best: { ...s.answers.best, receive_pos: mirrorY(s.answers.best.receive_pos) } } : s.answers,
});

/**
 * Make a fresh version of a stage from a seed, so a stage cannot be solved by memory:
 * left/right mirrored, positions nudged, and (pass stages) all but one teammate closed off by an
 * opponent standing in the lane. Pure: same stage + seed + assist = same result, which replays rely on.
 */
export const varySituation = (base: Situation, seed: number, assist: Assist): Situation => {
  if (base.fixed) return { ...base, seed, variation: { assist, blocks: {}, open: null, keeperBias: 0 } };
  const rng = createRng(seed ^ 0x5bd1e995);
  const s = nextFloat(rng) < 0.5 ? mirror(base) : base;
  const holder = s.ball.owner;
  const me = s.player_unit.unit_id;
  const a = s.pitch_area;
  const lineShift = (nextFloat(rng) - 0.5) * 2; // the back line moves together, so it stays a line

  const units: SituationUnit[] = s.units.map((u) => {
    const jx = u.ai_profile === 'df_line' ? lineShift : (nextFloat(rng) - 0.5) * 3;
    const jy = (nextFloat(rng) - 0.5) * 3;
    if (u.id === holder || u.id === me || u.role === 'GK') return u;
    const pos = vec(Math.min(a.x_max - 1, Math.max(a.x_min + 1, u.pos.x + jx)), Math.min(66, Math.max(2, u.pos.y + jy)));
    return { ...u, pos };
  });

  // Pass stages: one teammate stays open; the others get an opponent in the lane, as far as numbers allow.
  const blocks: Record<string, string> = {};
  let open: string | null = null;
  if (s.clear_conditions.then !== 'goal') {
    const mates = units.filter((u) => u.side === 'ally' && u.id !== holder && u.id !== me && u.role !== 'GK');
    const z = s.clear_conditions.zone;
    const mid = vec((z.x_min + z.x_max) / 2, (z.y_min + z.y_max) / 2);
    const holderPos = units.find((u) => u.id === holder)!.pos;
    const byHolder = units.filter((u) => u.side === 'enemy' && u.role !== 'GK').sort((p, q) => dist(p.pos, holderPos) - dist(q.pos, holderPos));
    const free = byHolder.slice(1); // the nearest one keeps pressing the ball

    /** Who closes whom if `openId` is the open one, and how clear that lane then is (m). */
    const plan = (openId: string) => {
      const pool = [...free];
      const assigned: Record<string, string> = {};
      const standing: Vec[] = [];
      for (const m of mates.filter((u) => u.id !== openId).sort((p, q) => dist(p.pos, mid) - dist(q.pos, mid))) {
        const spot = add(m.pos, scale(sub(mid, m.pos), 0.4));
        pool.sort((p, q) => dist(p.pos, spot) - dist(q.pos, spot));
        const e = pool.shift();
        if (!e) break;
        assigned[e.id] = m.id;
        standing.push(spot);
      }
      const to = mates.find((u) => u.id === openId)!.pos;
      const clearance = Math.min(...[...standing, ...pool.map((e) => e.pos)].map((p) => segmentDist(p, mid, to)));
      return { openId, assigned, clearance };
    };
    const plans = mates.map((m) => plan(m.id)).sort((p, q) => q.clearance - p.clearance);
    const fair = plans.filter((p) => p.clearance >= 5);
    const pick = fair.length ? fair[Math.floor(nextFloat(rng) * fair.length)] : plans[0];
    open = pick.openId;
    Object.assign(blocks, pick.assigned);
  }
  return { ...s, seed, units, variation: { assist, blocks, open, keeperBias: (nextFloat(rng) < 0.5 ? -1 : 1) * (0.8 + nextFloat(rng) * 0.6) } };
};
