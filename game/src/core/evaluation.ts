import { bestReceiveSpot, bestShot, evaluateLane, groundPassSpeed, passOption, shotChance } from './model';
import { GOAL, TICK_HZ } from './params';
import type { World } from './types';
import { offsideLine, player, unit } from './world';
import { add, clamp, dist, fromAngle, vec, type Vec } from './vec';

/** A point of the attempt worth pausing on in the replay: what was done and what would have been best. */
export interface Moment {
  tick: number;
  kind: 'receive' | 'decide';
  text: string;
  from: Vec;
  /** Where the player went / aimed. */
  chosen: Vec;
  /** Best alternative, or null when the choice was already (about) the best. */
  ideal: Vec | null;
}

export type Rank = 'S' | 'A' | 'B' | 'C' | 'D';

export interface Evaluation {
  /** Theme scores 0-100. null = never got that far. */
  look: number | null;
  receive: number;
  decide: number | null;
  total: number;
  rank: Rank;
  stars: 0 | 1 | 2 | 3;
  good: string;
  improve: string[];
  moments: Moment[];
}

const LOOK_WINDOW = 3 * TICK_HZ;
const sec = (tick: number): string => `${(tick / TICK_HZ).toFixed(1)}秒`;
const oddsWord = (p: number): string => (p >= 0.7 ? '通りやすい' : p >= 0.4 ? '五分五分' : '通りにくい');

interface Received {
  tick: number;
  inZone: boolean;
  body: 'open' | 'semi' | 'closed';
  lane: number;
  /** Teammates (pass stages) or opponents around the way to goal (shoot stages) seen just before. */
  seen: Set<string>;
  watch: string[];
}

interface Decision {
  tick: number;
  /** 0-1: how close to the best available option. */
  quality: number;
  /** The option that was picked had been looked at before the ball arrived / before deciding. */
  informed: boolean;
  chosenText: string;
  bestText: string;
  shot: boolean;
  held: number;
}

const rankOf = (s: number): Rank => (s >= 90 ? 'S' : s >= 75 ? 'A' : s >= 55 ? 'B' : s >= 35 ? 'C' : 'D');

/**
 * Watches an attempt from outside the simulation and scores look / receive / decide.
 * Decisions are judged on what was available at that moment, not on whether they came off (GD-002).
 */
export const createEvaluator = () => {
  let received: Received | null = null;
  let decision: Decision | null = null;
  let best: { r: Received; d: Decision | null } | null = null;
  let laneAtPass = 0;
  let prevOwner: string | null = null;
  let prevAction = false;
  let prevPassTo: string | null = null;
  let requests = 0;
  let refused = 0;
  let events = 0;
  const moments: Moment[] = [];
  /** Shown in the replay when the ball never reached the player: where it could have been received. */
  let missed: Moment | null = null;

  const missedSpot = (w: World): Moment | null => {
    const holder = w.units.find((u) => u.id === w.ball.owner);
    if (!holder || holder.isPlayer || holder.side !== 'ally') return missed;
    return { tick: w.tick, kind: 'receive', text: '受ける位置：印の場所なら、出し手との間に敵がいなかった', from: { ...holder.pos }, chosen: { ...player(w).pos }, ideal: bestReceiveSpot(w, holder.pos) };
  };

  const observe = (w: World): void => {
    const p = player(w);
    const b = w.ball;
    const shootStage = w.situation.clear_conditions.then === 'goal';
    for (; events < w.events.length; events++) {
      const e = w.events[events];
      if (e.kind === 'request') requests++;
      if (e.kind === 'refuse') {
        refused++;
        missed = missedSpot(w);
      }
    }

    // A pass to the player leaves the feeder's foot: judge the spot.
    if (b.pass?.to === p.id && prevPassTo !== p.id) {
      const from = unit(w, b.pass.from).pos;
      laneAtPass = b.pass.pLane;
      const ideal = bestReceiveSpot(w, from);
      const zoneNeedsRun = ideal.x > offsideLine(w);
      const here = evaluateLane(w, from, p.pos, groundPassSpeed(dist(from, p.pos))).pLane;
      const z = w.situation.clear_conditions.zone;
      const close = p.pos.x > z.x_min - 1 && p.pos.x < z.x_max + 1 && p.pos.y > z.y_min - 1 && p.pos.y < z.y_max + 1;
      const fine = close && here >= 0.7;
      moments.push({
        tick: w.tick,
        kind: 'receive',
        text: fine ? `受ける位置：良い（パスは${oddsWord(here)}）` : zoneNeedsRun ? '受ける位置：パスに合わせて印の場所へ走り込もう' : '受ける位置：印の場所のほうが受けやすく、前を向ける',
        from: { ...from },
        chosen: { ...p.pos },
        ideal: fine ? null : ideal,
      });
    }
    prevPassTo = b.pass?.to ?? null;
    if (refused === 0 && w.tick % 100 === 0) missed = missedSpot(w);

    // The player has just received.
    if (b.owner === p.id && prevOwner !== p.id && w.lastReceiveBody) {
      const watch = shootStage
        ? w.units.filter((u) => u.side === 'enemy' && (u.role === 'GK' || dist(u.pos, p.pos) < 18)).map((u) => u.id)
        : w.units.filter((u) => u.side === 'ally' && !u.isPlayer && u.role !== 'GK' && u.id !== w.lastFeeder).map((u) => u.id);
      const z = w.situation.clear_conditions.zone;
      received = {
        tick: w.tick,
        inZone: p.pos.x >= z.x_min && p.pos.x <= z.x_max && p.pos.y >= z.y_min && p.pos.y <= z.y_max,
        body: w.lastReceiveBody,
        lane: laneAtPass,
        seen: new Set(watch.filter((id) => w.tick - w.seen[id].lastSeenTick <= LOOK_WINDOW)),
        watch,
      };
      decision = null;
      best = { r: received, d: null };
    }
    prevOwner = b.owner;

    // The player has just committed to a pass or a shot.
    const action = b.owner === p.id && (b.pendingPass !== null || b.pendingShot);
    if (action && !prevAction) {
      const from = { ...p.pos };
      const held = received ? (w.tick - received.tick) / TICK_HZ : 0;
      if (b.pendingShot) {
        const top = bestShot(w, p.pos);
        const got = shotChance(w, p.pos, b.shotDir);
        const aim = add(p.pos, fromAngle(b.shotDir, dist(p.pos, GOAL)));
        const good = got >= top.p - 0.15;
        const keeper = w.units.find((u) => u.side === 'enemy' && u.role === 'GK');
        decision = {
          tick: w.tick,
          quality: clamp((top.p > 0 ? 0.6 * Math.min(1, got / top.p) : 0) + 0.4 * Math.min(1, top.p / 0.6), 0, 1),
          informed: !keeper || w.tick - w.seen[keeper.id].lastSeenTick <= LOOK_WINDOW,
          chosenText: `シュート（決まりやすさ：${got >= 0.6 ? '高い' : got >= 0.3 ? '五分五分' : '低い'}）`,
          bestText: top.p < 0.3 ? 'もう少し運んで、コースが見えてから打つ' : 'キーパーから遠い側をねらう',
          shot: true,
          held,
        };
        moments.push({
          tick: w.tick,
          kind: 'decide',
          text: good && top.p >= 0.3 ? '選択：空いているコースへ打てた' : `選択：${decision.bestText}`,
          from,
          chosen: aim,
          ideal: good ? null : vec(GOAL.x, top.y),
        });
      } else {
        const options = w.units
          .filter((u) => u.side === 'ally' && !u.isPlayer && (shootStage || u.id !== w.lastFeeder))
          .map((u) => ({ u, o: passOption(w, p, u) }))
          .sort((x, y) => y.o.ev - x.o.ev);
        const to = unit(w, b.pendingPass!);
        const mine = passOption(w, p, to);
        const top = options[0];
        const low = options[options.length - 1];
        const span = top.o.ev - low.o.ev;
        const near = top.o.ev - mine.ev <= 0.02;
        decision = {
          tick: w.tick,
          quality: to.id === w.lastFeeder && !shootStage ? 0.2 : near || span <= 0 ? 1 : clamp((mine.ev - low.o.ev) / span, 0, 1),
          informed: received ? received.seen.has(to.id) : true,
          chosenText: `${to.number}番へのパス（${oddsWord(mine.lane.pLane)}）`,
          bestText: `${top.u.number}番へのパス（${oddsWord(top.o.lane.pLane)}）`,
          shot: false,
          held,
        };
        moments.push({
          tick: w.tick,
          kind: 'decide',
          text: decision.quality >= 0.8 ? `選択：良い。${decision.chosenText}` : `選択：${decision.bestText}がねらえた`,
          from,
          chosen: { ...to.pos },
          ideal: decision.quality >= 0.8 ? null : { ...top.u.pos },
        });
      }
      if (best) best.d = decision;
    }
    prevAction = action;
  };

  const result = (w: World): Evaluation => {
    const shootStage = w.situation.clear_conditions.then === 'goal';
    const r = best?.r ?? null;
    const d = best?.d ?? null;
    const needSemi = w.situation.clear_conditions.body !== 'open';
    const bodyScore = !r ? 0 : r.body === 'open' ? 1 : r.body === 'semi' ? (needSemi ? 1 : 0.6) : 0.2;
    const seenShare = r ? (r.watch.length ? r.seen.size / r.watch.length : 1) : 0;
    const look = r ? 100 * (0.6 * Math.min(1, seenShare * 1.25) + (d?.informed ? 0.4 : 0)) : null;
    const receive = r ? 100 * (0.4 * (r.inZone ? 1 : 0.2) + 0.35 * bodyScore + 0.25 * r.lane) : 0;
    const decide = d ? 100 * clamp(d.quality - Math.max(0, d.held - (shootStage ? 6 : 3)) * 0.08, 0, 1) : null;

    const cleared = w.status === 'clear';
    const process = 0.3 * (look ?? 0) + 0.3 * receive + 0.4 * (decide ?? 0);
    const outcome = cleared ? 100 : w.receivedOk ? 50 : 0;
    let total = 0.7 * process + 0.3 * outcome;
    if (w.situation.variation?.assist === 'easy') total *= 0.9; // D-05
    if (!cleared) total = Math.min(total, 74); // capped at B (GD-172)
    total = Math.round(total);
    const rank = rankOf(total);

    // Feedback: one good point, up to two things to try next (GD-173, 177).
    const goods: [number, string][] = [];
    const bads: [number, string][] = [];
    if (w.failReason === 'offside') bads.push([9, 'パスが出た瞬間に前へ出すぎていた。黄色い線の手前で待ち、パスと同時に走り出そう']);
    if (!r) {
      if (w.failReason !== 'offside') {
        bads.push(
          requests === 0
            ? [8, '緑の枠に入ったら「要求」でボールを呼ぼう']
            : refused > 0
              ? [8, '出し手との間に敵がいた。横に数歩ずれて、パスの通り道を作ってから呼ぼう']
              : [8, '緑の枠で足を止めて、出し手のほうを見ながら受けよう'],
        );
      }
      if (w.scan.total === 0) bads.push([5, '受ける前に首を振って、敵と味方の位置を見ておこう']);
      else goods.push([1, `首を${w.scan.total}回振って、まわりを見ようとしていた`]);
      if (!goods.length) goods.push([0, 'まずは挑戦した。配置は毎回変わるので、もう一度見るところから']);
    } else {
      if (r.inZone) goods.push([2, `${sec(r.tick)}：ねらいの場所で受けられた`]);
      else bads.push([4, '受けた場所がねらいからずれていた。先に緑の枠へ入ってから呼ぼう']);
      if (bodyScore >= 1) goods.push([3, `${sec(r.tick)}：次のプレーに移れる体の向きで受けられた`]);
      else bads.push([4 * (1 - bodyScore) + 1, '受ける瞬間は、ボールとゴールの両方が見える向き（半身）を作ろう']);
      if (seenShare >= 0.7) goods.push([4, `受ける前に${shootStage ? '敵とキーパー' : '味方'}の位置を見ておけた`]);
      else bads.push([5 * (1 - seenShare), `パスが来る前に首を振って、${shootStage ? 'ゴール前の敵とキーパー' : '味方がどこで空いているか'}を見ておこう`]);
      if (d) {
        if (d.quality >= 0.8) goods.push([6, `${sec(d.tick)}：${d.chosenText}は良い判断${cleared ? 'だった' : '。結果は運もあるので、この選択を続けよう'}`]);
        else bads.push([7 * (1 - d.quality), `${sec(d.tick)}：${d.chosenText}を選んだ。${d.shot ? `${d.bestText}と決まりやすい` : `${d.bestText}もねらえた`}`]);
        if (d.held > (shootStage ? 6 : 3)) bads.push([3, '持つ時間が長かった。受ける前に次を決めておくと早く出せる']);
      } else if (!cleared) {
        bads.push([6, shootStage ? '敵が近づいたら急に向きを変えてかわし、コースが見えたら早めに打とう' : '受けたあと持ちすぎた。受ける前に次のパス先を決めておこう']);
      }
      if (!goods.length) goods.push([0, 'ボールを受けるところまでは行けた']);
    }
    goods.sort((a, c) => c[0] - a[0]);
    bads.sort((a, c) => c[0] - a[0]);

    return {
      look: look === null ? null : Math.round(look),
      receive: Math.round(receive),
      decide: decide === null ? null : Math.round(decide),
      total,
      rank,
      stars: !cleared ? 0 : rank === 'S' ? 3 : rank === 'A' ? 2 : 1,
      good: goods[0][1],
      improve: bads.slice(0, 2).map((x) => x[1]),
      moments: moments.length || !missed ? moments : [missed],
    };
  };

  return { observe, result };
};
