import { expect, it } from 'vitest';
import p03 from '../src/situations/p03.json';
import type { Situation } from '../src/core/types';
import { createWorld, step, NO_INPUT } from '../src/core/world';

/** LV-404 ③-like: doing nothing must not clear the situation. */
it('standing still never clears P03', () => {
  for (let i = 0; i < 20; i++) {
    const w = createWorld({ ...(p03 as unknown as Situation), seed: 2000 + i });
    while (w.status === 'playing') step(w, { ...NO_INPUT, gaze: 2 });
    expect(w.status).toBe('fail');
  }
});
