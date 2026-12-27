import { describe, expect, it } from 'vitest';
import { SITUATIONS } from '../src/situations';
import { createEvaluator } from '../src/core/evaluation';
import { bestShot, passOption } from '../src/core/model';
import { validateSituation } from '../src/core/situation';
import type { PlayerInput, World } from '../src/core/types';
import { varySituation } from '../src/core/variation';
import { createWorld, fingerprint, NO_INPUT, player, step, unit } from '../src/core/world';
import { vec } from '../src/core/vec';
import { play } from './bots';

const stage = (id: string) => SITUATIONS.find((s) => s.id === id)!;

describe('variation', () => {
  it('every variation of every stage is valid data', () => {
    for (const s of SITUATIONS) for (let i = 0; i < 200; i++) expect(validateSituation(varySituation(s, i, 'normal')), `${s.id} seed ${i}`).toEqual([]);
  });

  it('is pure, and different seeds give different layouts, sides and open teammates', () => {
    const p03 = stage('LV-P03');
    expect(varySituation(p03, 5, 'easy')).toEqual(varySituation(p03, 5, 'easy'));
    const many = Array.from({ length: 40 }, (_, i) => varySituation(p03, i, 'normal'));
    expect(new Set(many.map((v) => v.variation!.open)).size).toBeGreaterThanOrEqual(3);
    expect(new Set(many.map((v) => v.clear_conditions.zone.y_min)).size).toBe(2);
    const mirrored = many.find((v) => v.clear_conditions.zone.y_min > 34)!;
    expect(mirrored.goal_text).toContain('右ハーフスペース');
  });
});

describe('shots', () => {
  const ready = (gkY: number) => {
    const w = createWorld({ ...stage('LV-P09'), seed: 3 });
    const p = player(w);
    p.pos = vec(90, 34);
    w.ball.owner = p.id;
    for (const u of w.units) if (u.side === 'enemy' && u.role !== 'GK') u.pos = vec(45, 60);
    unit(w, 'E1').pos = vec(103.8, gkY);
    return w;
  };
  const shoot = (w: World, dir: number) => {
    const input: PlayerInput = { ...NO_INPUT, gaze: dir };
    step(w, { ...input, shoot: true });
    while (w.status === 'playing') step(w, input);
    return w;
  };

  it('straight at the keeper is saved; the open side scores even without receiving in the zone', () => {
    expect(shoot(ready(34), 0).failReason).toBe('saved');
    const w = ready(33);
    const best = bestShot(w, player(w).pos);
    expect(best.y).toBeGreaterThan(34);
    expect(shoot(w, best.dir).status).toBe('clear');
  });
});

describe('feint', () => {
  it('a sharp turn at speed wrong-foots a close opponent, a straight run does not', () => {
    const run = (turn: boolean) => {
      const w = createWorld({ ...stage('LV-P09'), seed: 3 });
      const p = player(w);
      p.pos = vec(70, 10);
      w.ball.owner = p.id;
      for (let i = 0; i < 40; i++) step(w, { ...NO_INPUT, move: vec(1, 0), sprint: true });
      const e = unit(w, 'E9');
      e.pos = vec(p.pos.x + 2.5, p.pos.y);
      e.tackleCooldown = 40;
      step(w, { ...NO_INPUT, move: turn ? vec(0, 1) : vec(1, 0), sprint: true });
      return e.stun;
    };
    expect(run(true)).toBeGreaterThan(0);
    expect(run(false)).toBe(0);
  });
});

describe('Eagle Eye', () => {
  it('needs a full gauge, shows everyone, is not a scan, and lasts 1.5s of game time', () => {
    const easy = createWorld(varySituation(stage('LV-P03'), 1, 'easy'));
    step(easy, { ...NO_INPUT, eagle: true });
    expect(easy.eagleTicks).toBeGreaterThan(0);
    expect(easy.gauge).toBe(0);
    let n = 1;
    while (easy.eagleTicks > 0) {
      step(easy, NO_INPUT);
      n++;
    }
    expect(n).toBe(75);
    expect(easy.scan.total).toBe(0);
    for (const u of easy.units) if (!u.isPlayer) expect(easy.tick - easy.seen[u.id].lastSeenTick).toBeLessThan(5);
    const normal = createWorld(varySituation(stage('LV-P03'), 1, 'normal'));
    step(normal, { ...NO_INPUT, eagle: true });
    expect(normal.eagleTicks).toBe(0);
  });
});

describe('evaluation', () => {
  /** Put the player on the ball in a pass stage with a settled variation, then pass to the best or worst option. */
  const decideWith = (which: 'best' | 'worst') => {
    const w = createWorld(varySituation(stage('LV-P03'), 4, 'normal'));
    const ev = createEvaluator();
    const p = player(w);
    const z = w.situation.clear_conditions.zone;
    p.pos = vec((z.x_min + z.x_max) / 2, (z.y_min + z.y_max) / 2);
    for (let i = 0; i < 150; i++) step(w, NO_INPUT);
    w.ball.owner = p.id;
    w.lastFeeder = 'A6';
    w.lastReceiveBody = 'open';
    w.receivedOk = true;
    ev.observe(w);
    const opts = w.units.filter((u) => u.side === 'ally' && !u.isPlayer && u.id !== 'A6').sort((a, b) => passOption(w, p, b).ev - passOption(w, p, a).ev);
    step(w, { ...NO_INPUT, passTo: opts[which === 'best' ? 0 : opts.length - 1].id });
    ev.observe(w);
    return ev.result(w);
  };

  it('rates the choice, not the luck: best option high, worst low, with advice naming the better one', () => {
    const good = decideWith('best');
    const bad = decideWith('worst');
    expect(good.decide).toBeGreaterThanOrEqual(80);
    expect(bad.decide).toBeLessThanOrEqual(30);
    expect(bad.moments.at(-1)!.ideal).not.toBeNull();
    expect(good.moments.at(-1)!.ideal).toBeNull();
    expect(bad.improve.length).toBeGreaterThan(0);
    expect(bad.improve.length).toBeLessThanOrEqual(2);
  });

  it('failed attempts are capped at B and get no stars; doing nothing still gets advice', () => {
    const w = createWorld(varySituation(stage('LV-P03'), 4, 'normal'));
    const ev = createEvaluator();
    while (w.status === 'playing') {
      step(w, NO_INPUT);
      ev.observe(w);
    }
    const r = ev.result(w);
    expect(r.stars).toBe(0);
    expect(r.total).toBeLessThan(75);
    expect(r.good && r.improve.length).toBeTruthy();
    expect(r.moments[0].ideal).not.toBeNull(); // there is always something to look at in the replay
  });
});

describe('replay', () => {
  it('the same variation and inputs replay identically', () => {
    const inputs: PlayerInput[] = [];
    const { w, ev } = play(1003, stage('LV-P05'));
    expect(ev.moments.length).toBeGreaterThan(0);
    const a = createWorld(w.situation);
    for (let i = 0; i < 300; i++) {
      const input = { ...NO_INPUT, move: vec(Math.cos(i / 20), Math.sin(i / 20)), request: i % 60 === 0, gaze: i / 30, eagle: i === 40 };
      inputs.push(input);
      step(a, input);
    }
    const b = createWorld(w.situation);
    for (const input of inputs) step(b, input);
    expect(fingerprint(a)).toBe(fingerprint(b));
  });
});
