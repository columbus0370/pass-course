import type { World } from '../core/types';
import { angleDiff, angleOf, deg, sub } from '../core/vec';

const CONE = deg(15); // UX-331: teammates within ±15° of the reticle
const HYSTERESIS = deg(3); // UX-333

/**
 * Pass target under the reticle: the visible teammate closest in angle to the gaze, within ±15°.
 * Keeps the previous target unless another one is clearly (3°+) closer, so it does not flicker.
 */
export const pickTarget = (w: World, gaze: number, previous: string | null): string | null => {
  const me = w.units.find((u) => u.isPlayer)!;
  let best: { id: string; off: number } | null = null;
  let prevOff = Infinity;
  for (const u of w.units) {
    if (u.side !== 'ally' || u.isPlayer) continue;
    const off = Math.abs(angleDiff(angleOf(sub(u.pos, me.pos)), gaze));
    if (off > CONE) continue;
    if (u.id === previous) prevOff = off;
    if (!best || off < best.off) best = { id: u.id, off };
  }
  if (!best) return null;
  if (previous && prevOff !== Infinity && prevOff - best.off < HYSTERESIS) return previous;
  return best.id;
};
