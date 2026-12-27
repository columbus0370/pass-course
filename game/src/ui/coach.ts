import type { World } from '../core/types';
import { angleDiff } from '../core/vec';
import { player } from '../core/world';

/** Step-by-step guide for the tutorial: each line stays until the player has done it. */
export const createCoach = () => {
  let turned = 0;
  let last: number | null = null;
  return (w: World, gaze: number): string => {
    if (last !== null) turned += Math.abs(angleDiff(gaze, last));
    last = gaze;
    const p = player(w).pos;
    const z = w.situation.clear_conditions.zone;
    const inZone = p.x >= z.x_min && p.x <= z.x_max && p.y >= z.y_min && p.y <= z.y_max;
    if (w.ball.owner === w.playerId) {
      return w.receivedOk ? '⑤ 照準の丸を味方に合わせて「パス」' : '枠の外で受けた。照準を味方に合わせて「パス」で戻そう';
    }
    if (w.ball.pass?.to === w.playerId) return '④ ボールが来る！ そのまま待てば受けられる';
    if (turned < 2.5) return '① 画面の右側をドラッグして、まわりを見回そう';
    if (!inZone) return '② 画面の左側をドラッグして、緑の枠へ動こう';
    return '③ 「要求」をタップして、ボールを呼ぼう';
  };
};
