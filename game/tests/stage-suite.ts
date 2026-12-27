/** Vitest runs test files in parallel, so the slow stage checks are split into groups (stages-*.test.ts). */
import { describe, expect, it } from 'vitest';
import { SITUATIONS } from '../src/situations';
import { blindBot, modelAnswerBot, N, tally } from './bots';

export const runGroup = (group: number, groups: number) => describe.each(SITUATIONS.filter((_, i) => i % groups === group).map((s) => [s.id, s] as const))('%s', (id, s) => {
  it('reading the game clears it (80%+), not looking does not (30% or less)', () => {
    const model = tally(s, () => modelAnswerBot);
    const blind = tally(s, blindBot);
    const show = (t: typeof model) => `${t.clears}/${N} score ${t.score.toFixed(0)} decide ${t.decide.toFixed(0)} ${JSON.stringify(t.reasons)}`;
    console.log(`BOT ${id} model ${show(model)} | blind ${show(blind)}`);
    expect(model.clears / N).toBeGreaterThanOrEqual(0.8);
    if (!s.fixed) expect(blind.clears / N).toBeLessThanOrEqual(0.3);
    expect(model.score).toBeGreaterThan(blind.score);
  }, 60000);
});

