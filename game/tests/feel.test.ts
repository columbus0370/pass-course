import { describe, expect, it } from 'vitest';
import { SITUATIONS } from '../src/situations';
import { createWorld, NO_INPUT, player, step } from '../src/core/world';
import { len, vec, type Vec } from '../src/core/vec';
import { readStick, STICK } from '../src/ui/touch';

/** Run right for 2s, then hold `next` until `done`; returns seconds taken and metres travelled along x. */
const after = (sprint: boolean, next: Vec, done: (v: Vec, top: number) => boolean) => {
  const w = createWorld(SITUATIONS[0]);
  const p = player(w);
  p.pos = vec(40, 50);
  for (let i = 0; i < 100; i++) step(w, { ...NO_INPUT, move: vec(1, 0), sprint });
  const x0 = p.pos.x;
  for (let i = 1; i <= 150; i++) {
    step(w, { ...NO_INPUT, move: next, sprint });
    if (done(p.vel, sprint ? 7 : 4.5)) return { t: i / 50, x: p.pos.x - x0 };
  }
  return { t: Infinity, x: Infinity };
};

describe('player movement does not slide', () => {
  it.each([false, true])('sprint=%s', (sprint) => {
    const stop = after(sprint, vec(0, 0), (v) => len(v) < 0.1);
    const back = after(sprint, vec(-1, 0), (v) => v.x <= 0);
    const turn = after(sprint, vec(0, -1), (v, top) => v.x < top * 0.1 && v.y < -top * 0.9);
    console.log(`FEEL sprint=${sprint} stop ${stop.t}s ${stop.x.toFixed(2)}m | reverse ${back.t}s ${back.x.toFixed(2)}m | turn90 ${turn.t}s ${turn.x.toFixed(2)}m`);
    expect(stop.t).toBeLessThanOrEqual(0.4); // CS2: 0.375-0.405s
    expect(stop.x).toBeLessThanOrEqual(sprint ? 0.9 : 0.5);
    expect(back.t).toBeLessThanOrEqual(0.12); // CS2 counter-strafe: 0.11-0.125s
    expect(turn.t).toBeLessThanOrEqual(0.45);
  });
});

describe('stick', () => {
  const R = STICK.radius;
  it('ignores a resting thumb, reaches full speed before the rim and keeps direction', () => {
    expect(readStick(R * 0.1, 0, false)).toMatchObject({ x: 0, y: 0, sprint: false });
    expect(readStick(R * 0.9, 0, false).x).toBeCloseTo(1);
    const d = readStick(R * 0.3, -R * 0.3, false);
    expect(d.x).toBeCloseTo(d.y);
    expect(d.x).toBeGreaterThan(0);
  });
  it('sprint does not flicker at the rim, and the origin follows a thumb that goes far', () => {
    expect(readStick(R * 1.05, 0, false).sprint).toBe(false);
    expect(readStick(R * 1.05, 0, true).sprint).toBe(true);
    expect(readStick(R * 1.2, 0, true).followX).toBe(0);
    expect(readStick(R * 2, 0, true).followX).toBeCloseTo(R * (2 - STICK.leash));
  });
});
