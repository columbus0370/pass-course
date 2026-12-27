import { describe, expect, it } from 'vitest';
import p03 from '../src/situations/p03.json';
import { evaluateLane, groundPassSpeed, pitchValue } from '../src/core/model';
import { validateSituation } from '../src/core/situation';
import type { PlayerInput, Situation } from '../src/core/types';
import { bodyClass, createWorld, fingerprint, offsideLine, player, step } from '../src/core/world';
import { vec } from '../src/core/vec';

const situation = p03 as unknown as Situation;

/** A scripted "human": run into the zone between the lines, scan over the shoulder, ask for the ball, open up. */
const scriptedInput = (tick: number): PlayerInput => {
  const t = tick / 50;
  const moving = t < 2.4;
  const gaze = t > 1.0 && t < 1.3 ? Math.PI * 0.1 : (Math.PI * 3) / 4; // short look toward goal, then back to the ball
  return {
    move: moving ? vec(0.92, -0.25) : vec(0, 0),
    sprint: moving,
    gaze: t > 2.4 ? -Math.PI / 6 : gaze,
    request: t > 2.0 && t < 2.1,
    passTo: null,
    shoot: false,
  };
};

const run = (ticks: number) => {
  const w = createWorld(situation);
  for (let i = 0; i < ticks; i++) step(w, scriptedInput(i));
  return w;
};

describe('situation data', () => {
  it('P03 is valid', () => {
    expect(validateSituation(situation)).toEqual([]);
  });
});

describe('determinism (TECH-040)', () => {
  it('same seed and inputs give identical states', () => {
    const a = run(800);
    const b = run(800);
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(a.events).toEqual(b.events);
  });

  it('different seed changes the outcome stream', () => {
    const w1 = createWorld(situation);
    const w2 = createWorld({ ...situation, seed: situation.seed + 1 });
    expect(w1.rng.state).not.toBe(w2.rng.state);
  });
});

describe('model', () => {
  it('pitch value grows toward the goal', () => {
    expect(pitchValue(vec(90, 34))).toBeGreaterThan(pitchValue(vec(50, 34)));
    expect(pitchValue(vec(60, 34))).toBeGreaterThan(pitchValue(vec(60, 2)));
  });

  it('a defender standing on the line makes the lane unlikely', () => {
    const w = createWorld(situation);
    const from = vec(44, 34);
    const to = vec(64, 34);
    w.units.filter((u) => u.side === 'enemy').forEach((u, i) => (u.pos = vec(20 + i * 2, 66)));
    const open = evaluateLane(w, from, to, groundPassSpeed(20)).pLane;
    w.units.find((u) => u.id === 'E9')!.pos = vec(54, 34);
    const blocked = evaluateLane(w, from, to, groundPassSpeed(20)).pLane;
    expect(open).toBeGreaterThan(0.95);
    expect(blocked).toBeLessThan(0.35);
  });

  it('body orientation: facing between the ball and the goal is open', () => {
    // GD-070: open = facing the bisector of "toward the passer" and "toward the goal".
    const bisector = Math.atan2(0.66, 0.25);
    expect(bodyClass(bisector, vec(60, 20), vec(44, 34))).toBe('open');
    expect(bodyClass(Math.atan2(14, -16), vec(60, 20), vec(44, 34))).toBe('closed');
  });

  it('offside line is the second-last defender', () => {
    const w = createWorld(situation);
    expect(offsideLine(w)).toBe(69);
  });
});

describe('play', () => {
  it('the scripted run tracks scans and keeps the player inside the area', () => {
    const w = run(600);
    const p = player(w);
    expect(p.pos.x).toBeGreaterThan(52);
    expect(w.scan.total).toBeGreaterThanOrEqual(1);
  });
});

describe('body rule', () => {
  it('receiving with the back to goal does not clear', () => {
    expect(bodyClass(Math.PI, vec(62, 20), vec(44, 34))).not.toBe('open');
  });
});
