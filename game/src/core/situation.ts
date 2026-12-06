import type { Situation } from './types';
import { dist } from './vec';

/** Minimal data validation (LV-404 ①): catches typos before they turn into odd behaviour in play. */
export const validateSituation = (s: Situation): string[] => {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const u of s.units) {
    if (ids.has(u.id)) errors.push(`duplicate unit id ${u.id}`);
    ids.add(u.id);
    const a = s.pitch_area;
    if (u.pos.x < a.x_min || u.pos.x > a.x_max || u.pos.y < a.y_min || u.pos.y > a.y_max) errors.push(`${u.id} is outside pitch_area`);
  }
  for (let i = 0; i < s.units.length; i++) {
    for (let j = i + 1; j < s.units.length; j++) {
      if (dist(s.units[i].pos, s.units[j].pos) < 1) errors.push(`${s.units[i].id} and ${s.units[j].id} overlap (<1m)`);
    }
  }
  if (!ids.has(s.player_unit.unit_id)) errors.push(`player unit ${s.player_unit.unit_id} not found`);
  if (s.ball.owner && !ids.has(s.ball.owner)) errors.push(`ball owner ${s.ball.owner} not found`);
  const owner = s.units.find((u) => u.id === s.ball.owner);
  if (s.start_state === 'off_ball' && owner?.id === s.player_unit.unit_id) errors.push('off_ball start but the player owns the ball');
  if (s.start_state === 'on_ball' && owner?.id !== s.player_unit.unit_id) errors.push('on_ball start but the player does not own the ball');
  if (s.clear_conditions.then === 'goal' && !s.rules.shoot_enabled) errors.push('goal-type stage (then: goal) needs rules.shoot_enabled');
  return errors;
};
