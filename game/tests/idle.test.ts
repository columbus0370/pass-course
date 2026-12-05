import { describe, expect, it } from 'vitest';
import { SITUATIONS } from '../src/situations';
import { validateSituation } from '../src/core/situation';
import { createWorld, step, NO_INPUT } from '../src/core/world';

describe.each(SITUATIONS.map((s) => [s.id, s] as const))('%s', (_id, s) => {
  it('has valid data (LV-404 ①)', () => {
    expect(validateSituation(s)).toEqual([]);
  });

  /** LV-404 ③-like: doing nothing must not clear the situation. */
  it('standing still never clears', () => {
    for (let i = 0; i < 20; i++) {
      const w = createWorld({ ...s, seed: 2000 + i });
      const gaze = (s.units.find((u) => u.id === s.player_unit.unit_id)!.facing_deg * Math.PI) / 180;
      while (w.status === 'playing') step(w, { ...NO_INPUT, gaze });
      expect(w.status).toBe('fail');
    }
  });
});
