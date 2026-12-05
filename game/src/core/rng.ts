/**
 * Seeded PRNG (mulberry32). The whole simulation draws randomness only from here,
 * so the same seed and the same inputs always give the same match (GD-005, LV-031).
 */
export interface Rng {
  state: number;
}

export const createRng = (seed: number): Rng => ({ state: seed >>> 0 });

export const nextFloat = (rng: Rng): number => {
  rng.state = (rng.state + 0x6d2b79f5) >>> 0;
  let t = rng.state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Standard normal sample (Box-Muller). */
export const nextGaussian = (rng: Rng): number => {
  const u = Math.max(nextFloat(rng), 1e-12);
  const v = nextFloat(rng);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
