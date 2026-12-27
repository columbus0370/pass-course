import { SITUATIONS } from './situations';
import { createEvaluator, type Evaluation, type Moment } from './core/evaluation';
import { passOption } from './core/model';
import { DT, EAGLE, TICK_HZ } from './core/params';
import { validateSituation } from './core/situation';
import type { Assist, GameEvent, PlayerInput, Situation, World } from './core/types';
import { varySituation } from './core/variation';
import { createWorld, player, step, timeLeft } from './core/world';
import { angleDiff, angleOf, clamp, deg, dist, sub, vec, type Vec } from './core/vec';
import { audio } from './ui/audio';
import { createCoach } from './ui/coach';
import { termsIn } from './ui/glossary';
import { pickTarget } from './ui/targeting';
import { bindButton, bindFreeLook, createTouchControls } from './ui/touch';
import { drawMoment, fitCamera, liveBody, render as render2d, renderBriefing, toWorld, type Camera, type Overlays } from './view2d/render';
import { FirstPersonView } from './view3d/scene';

for (const s of SITUATIONS) {
  const problems = validateSituation(s);
  if (problems.length) console.error(`situation errors in ${s.id}`, problems);
}
let stageIndex = 0;
let situation: Situation = SITUATIONS[0];
const store = {
  get<T>(key: string, fallback: T): T {
    try {
      return JSON.parse(localStorage.getItem(`pass-course.${key}`) ?? 'null') ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(`pass-course.${key}`, JSON.stringify(value));
    } catch {
      /* private mode etc. */
    }
  },
};
const cleared = new Set(store.get<string[]>('cleared', []));
const best = store.get<Record<string, { total: number; rank: string }>>('best', {});
let assist: Assist = store.get<Assist>('assist', 'easy');
/** Look speed in radians per CSS px, constant (no acceleration). */
const LOOK_SPEED = { low: 0.0038, mid: 0.0055, high: 0.008 };
type LookLevel = keyof typeof LOOK_SPEED;
let lookLevel: LookLevel = store.get<LookLevel>('look', 'mid');
let motionOn = store.get<boolean>('motion', !matchMedia('(prefers-reduced-motion: reduce)').matches);
/** Developer extras (overhead view during play, event log): add ?dev to the URL. */
const DEV = new URLSearchParams(location.search).has('dev');

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---- state -----------------------------------------------------------------
let world: World = createWorld(situation);
let view: 'fp' | 'top' = 'fp';
let started = false;
let replaying = false;
let replayIndex = 0;
let recorded: PlayerInput[] = [];
let recordedPitch: number[] = [];
let evaluator = createEvaluator();
let evaluation: Evaluation | null = null;
let coach = createCoach();
/** Replay pauses still to come, and the one on screen now. */
let pendingMoments: Moment[] = [];
let moment: { m: Moment; left: number } | null = null;
let seenEvents = 0;
let endedAt = 0;
let slowUntil = 0;
const newSeed = () => Math.floor(Math.random() * 2 ** 31);

const startFacing = () => deg(situation.units.find((u) => u.id === situation.player_unit.unit_id)!.facing_deg);
let yaw = startFacing();
let pitch = deg(-8); // UX-105
let shoulder: { dir: number; t: number } | null = null;
let target: string | null = null;
let mainPressed = false;
let shootPressed = false;
let eaglePressed = false;
let sprintHeld = false;

// ---- views -----------------------------------------------------------------
const fpCanvas = $<HTMLCanvasElement>('fp');
const topCanvas = $<HTMLCanvasElement>('pitch');
const g2d = topCanvas.getContext('2d')!;
const fp = new FirstPersonView(fpCanvas, world);
const overlays: Overlays = { lanes: true, shadows: false, passOdds: true, vision: false };
let cam2d: Camera = fitCamera(world, 1, 1);

const resize = () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  fp.resize(w, h);
  const dpr = window.devicePixelRatio || 1;
  topCanvas.width = Math.round(w * dpr);
  topCanvas.height = Math.round(h * dpr);
  cam2d = fitCamera(world, topCanvas.width, topCanvas.height);
};
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

// ---- input -----------------------------------------------------------------
const touch = createTouchControls($('touch'), $('stick'), $('knob'));
const freeLook = bindFreeLook($('btnLook'), () => startShoulder(lastSide));
bindButton($('btnMain'), () => (mainPressed = true));
bindButton($('btnShoot'), () => (shootPressed = true));
bindButton($('btnEagle'), () => (eaglePressed = true));
bindButton($('btnSprint'), () => (sprintHeld = true), () => (sprintHeld = false));

const keys = new Set<string>();
let mouse2d: Vec | null = null;
let click2d: Vec | null = null;
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  keys.add(k);
  if (k === ' ' || k === 'f' || k === 'enter') {
    mainPressed = true;
    e.preventDefault();
  }
  if (k === 'x') shootPressed = true;
  if (k === 'z') startShoulder(-1);
  if (k === 'c' && view === 'fp') startShoulder(1);
  if (k === 'g') eaglePressed = true;
  if (k === 'r' && started) $('btnRetry').click();
  if (k === 't' && DEV) toggleView();
  if (view === 'top') {
    if (k === 'l') overlays.lanes = !overlays.lanes;
    if (k === 'c') overlays.shadows = !overlays.shadows;
    if (k === 'p') overlays.passOdds = !overlays.passOdds;
    if (k === 'v') overlays.vision = !overlays.vision;
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
topCanvas.addEventListener('mousemove', (e) => {
  const dpr = topCanvas.width / window.innerWidth;
  mouse2d = vec(e.clientX * dpr, e.clientY * dpr);
});
topCanvas.addEventListener('mousedown', (e) => {
  const dpr = topCanvas.width / window.innerWidth;
  click2d = toWorld(cam2d, vec(e.clientX * dpr, e.clientY * dpr));
});

/** Shoulder check: 0.18s out to ±150°, hold 0.2s, 0.2s back (UX-122). */
const SHOULDER = { out: 0.18, hold: 0.2, back: 0.2, angle: deg(150) };
const startShoulder = (dir: number) => {
  if (!shoulder && dir) shoulder = { dir, t: 0 };
};
/** Head turned away from the body: held look-around button, or the quick look behind. */
let headTurn = 0;
let lastSide = 1;
const FREE_LOOK_MAX = deg(150);
const headOffset = (): number => {
  if (!shoulder) return headTurn;
  const { t, dir } = shoulder;
  const k = t < SHOULDER.out ? t / SHOULDER.out : t < SHOULDER.out + SHOULDER.hold ? 1 : 1 - (t - SHOULDER.out - SHOULDER.hold) / SHOULDER.back;
  return dir * SHOULDER.angle * clamp(k, 0, 1);
};

const keyAxis = (pos: string[], neg: string[]) => (pos.some((k) => keys.has(k)) ? 1 : 0) - (neg.some((k) => keys.has(k)) ? 1 : 0);

/** Camera input, read every drawn frame (not every simulation step) so the view follows the finger directly. */
const updateLook = (real: number) => {
  const speed = LOOK_SPEED[lookLevel];
  // The head stays put while the view is overhead (GD-094).
  if (world.eagleTicks === 0) {
    yaw += touch.lookX * speed + keyAxis(['e', 'arrowright'], ['q', 'arrowleft']) * deg(150) * real;
    pitch = clamp(pitch - touch.lookY * speed * 0.8, deg(-45), deg(15));
    if (freeLook.dx) lastSide = Math.sign(freeLook.dx);
    if (freeLook.held) headTurn = clamp(headTurn + freeLook.dx * speed * 1.8, -FREE_LOOK_MAX, FREE_LOOK_MAX);
  }
  if (!freeLook.held) headTurn = Math.abs(headTurn) < 0.01 ? 0 : headTurn * Math.exp(-real * 18);
  touch.lookX = touch.lookY = freeLook.dx = 0;
  if (shoulder) {
    shoulder.t += real;
    if (shoulder.t > SHOULDER.out + SHOULDER.hold + SHOULDER.back) shoulder = null;
  }
};

const readInputFp = (): PlayerInput => {
  const gaze = yaw + headOffset();

  const eagle = eaglePressed;
  eaglePressed = false;
  // Move relative to where the body faces, so looking around never bends the run.
  const sx = touch.stick.x + keyAxis(['d'], ['a']);
  const sy = touch.stick.y + keyAxis(['w'], ['s']);
  const fwd = vec(Math.cos(yaw), Math.sin(yaw));
  const right = vec(Math.cos(yaw + Math.PI / 2), Math.sin(yaw + Math.PI / 2));
  let move = vec(fwd.x * sy + right.x * sx, fwd.y * sy + right.y * sx);
  // Eagle Eye is seen from above: up on the stick is up on the screen.
  if (world.eagleTicks > 0) move = vec(sx, -sy);
  const l = Math.hypot(move.x, move.y);
  if (l > 1) move = vec(move.x / l, move.y / l);

  const holding = world.ball.owner === world.playerId;
  target = holding ? pickTarget(world, gaze, target) : null;
  const press = mainPressed;
  mainPressed = false;
  const shoot = shootPressed;
  shootPressed = false;
  return {
    move,
    sprint: touch.sprint || sprintHeld || keys.has('shift'),
    gaze,
    request: press && !holding,
    passTo: press && holding ? target : null,
    shoot: shoot && holding,
    eagle: eagle && !holding,
  };
};

let gaze2d = startFacing();
const readInputTop = (): PlayerInput => {
  const p = player(world);
  const mx = keyAxis(['d', 'arrowright'], ['a', 'arrowleft']);
  const my = keyAxis(['s', 'arrowdown'], ['w', 'arrowup']);
  const l = Math.hypot(mx, my) || 1;
  if (mouse2d) {
    const m = toWorld(cam2d, mouse2d);
    if (dist(m, p.pos) > 0.5) gaze2d = angleOf(sub(m, p.pos));
  }
  let passTo: string | null = null;
  if (click2d) {
    const near = world.units
      .filter((u) => u.side === 'ally' && !u.isPlayer)
      .map((u) => ({ u, d: dist(u.pos, click2d!) }))
      .sort((a, b) => a.d - b.d)[0];
    if (near && near.d < 3) passTo = near.u.id;
    click2d = null;
  }
  const press = mainPressed;
  mainPressed = false;
  const shoot = shootPressed;
  shootPressed = false;
  const holding = world.ball.owner === world.playerId;
  yaw = gaze2d;
  return {
    move: vec(mx / l, my / l),
    sprint: keys.has('shift'),
    gaze: gaze2d,
    request: press && !holding,
    passTo: passTo ?? (press && holding ? pickTarget(world, gaze2d, null) : null),
    shoot: shoot && holding,
  };
};

// ---- flow ------------------------------------------------------------------
/** Start the current layout from the beginning (used by replay and by a new attempt). */
const rewind = () => {
  world = createWorld(situation);
  replayIndex = 0;
  yaw = startFacing();
  gaze2d = yaw;
  pitch = deg(-8);
  shoulder = null;
  target = null;
  mainPressed = shootPressed = eaglePressed = false;
  touch.lookX = touch.lookY = freeLook.dx = 0;
  headTurn = 0;
  previous = null;
  seenEvents = 0;
  endedAt = 0;
  slowUntil = 0;
  moment = null;
  lastZoneText = '';
  fp.reset(world);
  fp.showZone = zoneShown();
  fp.motion = motionOn;
  cam2d = fitCamera(world, topCanvas.width, topCanvas.height);
  $('result').hidden = true;
  $('confetti').innerHTML = '';
};

/** New attempt: a fresh layout every time, so the answer has to be read and not remembered. */
const newAttempt = () => {
  situation = varySituation(SITUATIONS[stageIndex], newSeed(), assist);
  recorded = [];
  recordedPitch = [];
  replaying = false;
  evaluation = null;
  evaluator = createEvaluator();
  coach = createCoach();
  rewind();
  setView('fp');
};

/** The zone is painted for beginners and on the easier stages; otherwise it is only on the tactics board. */
const zoneShown = () => assist === 'easy' || (SITUATIONS[stageIndex].difficulty ?? 1) <= 2;

const startReplay = () => {
  replaying = true;
  pendingMoments = [...(evaluation?.moments ?? [])];
  rewind();
  setView('top');
};

const setView = (v: 'fp' | 'top') => {
  view = v;
  document.body.className = `${v}${replaying ? ' replay' : ''}`;
  $('btnView').textContent = v === 'fp' ? '俯瞰（開発用）' : '一人称に戻す';
  $('caption').hidden = true;
  resize();
};
const toggleView = () => setView(view === 'fp' ? 'top' : 'fp');

$('btnView').hidden = !DEV;
$('log').hidden = !DEV;
$('btnView').addEventListener('click', toggleView);
$('btnRetry').addEventListener('click', newAttempt);
$('btnAgain').addEventListener('click', () => {
  audio.play('whistle');
  newAttempt();
});
$('btnReplay').addEventListener('click', startReplay);

// ---- stage select ------------------------------------------------------------
const ROLE_NAME: Record<string, string> = { CB: 'センターバック', SB: 'サイドバック', DM: 'ボランチ', IH: 'インサイドハーフ', WG: 'ウイング', CF: 'センターフォワード', GK: 'GK' };

const renderStageList = () => {
  $('stages').innerHTML = SITUATIONS.map((s, i) => {
    const stars = '★'.repeat(s.difficulty ?? 1) + '☆'.repeat(Math.max(0, 5 - (s.difficulty ?? 1)));
    const top = best[s.id];
    const done = cleared.has(s.id) ? `<span class="done">✓ クリア済${top ? `　最高 ${top.rank}（${top.total}点）` : ''}</span>` : '';
    return `<button class="stage" data-i="${i}"><b>${s.title}</b><small>${ROLE_NAME[s.player_unit.role] ?? s.player_unit.role}　${stars}</small>${done}</button>`;
  }).join('');
  $('optEasy').classList.toggle('on', assist === 'easy');
  $('optNormal').classList.toggle('on', assist === 'normal');
  $('optSound').textContent = audio.muted ? '音：オフ' : '音：オン';
  $('optLook').textContent = `視点の速さ：${{ low: '遅い', mid: '標準', high: '速い' }[lookLevel]}`;
  $('optMotion').textContent = motionOn ? '画面の揺れ：オン' : '画面の揺れ：オフ';
};

const setAssist = (a: Assist) => {
  assist = a;
  store.set('assist', a);
  renderStageList();
};
$('optEasy').addEventListener('click', () => setAssist('easy'));
$('optNormal').addEventListener('click', () => setAssist('normal'));
$('optLook').addEventListener('click', () => {
  lookLevel = ({ low: 'mid', mid: 'high', high: 'low' } as const)[lookLevel];
  store.set('look', lookLevel);
  renderStageList();
});
$('optMotion').addEventListener('click', () => {
  motionOn = !motionOn;
  store.set('motion', motionOn);
  renderStageList();
});
$('optSound').addEventListener('click', () => {
  audio.toggleMute();
  renderStageList();
});

const showMenu = () => {
  started = false;
  replaying = false;
  setView('fp');
  $('result').hidden = true;
  $('confetti').innerHTML = '';
  renderStageList();
  $('stageInfo').hidden = true;
  $('stageList').hidden = false;
  $('start').hidden = false;
};

/** Load a stage and show its briefing (tactics board, goal, terms) before play. */
const selectStage = (i: number) => {
  stageIndex = i;
  newAttempt();
  $('startTitle').textContent = `${situation.id}　${situation.title}`;
  $('startGoal').textContent = situation.goal_text;
  $('terms').innerHTML = termsIn(situation.goal_text)
    .map((x) => `<dt>${x.term}</dt><dd>${x.note}</dd>`)
    .join('');
  renderBriefing($<HTMLCanvasElement>('board'), world);
  $('stageList').hidden = true;
  $('stageInfo').hidden = false;
};

$('stages').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('.stage');
  if (!btn) return;
  audio.unlock();
  audio.play('tap');
  selectStage(Number(btn.dataset.i));
});
$('btnBack').addEventListener('click', showMenu);
$('btnMenu').addEventListener('click', showMenu);
$('btnStages').addEventListener('click', showMenu);
$('btnNext').addEventListener('click', () => {
  showMenu();
  selectStage((stageIndex + 1) % SITUATIONS.length);
});

$('btnStart').addEventListener('click', async () => {
  if (started) return;
  audio.unlock();
  audio.play('whistle');
  started = true;
  $('start').hidden = true;
  // Best effort: fullscreen + landscape lock (works on Android Chrome; iOS Safari ignores it).
  try {
    if (matchMedia('(pointer: coarse)').matches && document.documentElement.requestFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen();
    const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await o.lock?.('landscape');
  } catch {
    /* not supported */
  }
  resize();
});

// ---- event effects -----------------------------------------------------------
const flashSpot = (text: string) => {
  const el = $('spot');
  el.textContent = text;
  el.classList.remove('on');
  void el.offsetWidth; // restart the animation
  el.classList.add('on');
};

const confetti = () => {
  const colors = ['#ff9f1c', '#57d9ff', '#7dff9a', '#ffd24a', '#ffffff'];
  $('confetti').innerHTML = Array.from({ length: 36 }, (_, i) => `<i style="left:${Math.random() * 100}%;background:${colors[i % 5]};animation-delay:${(Math.random() * 0.5).toFixed(2)}s"></i>`).join('');
};

const onEvent = (e: GameEvent) => {
  if (e.kind === 'pass') audio.play('kick');
  else if (e.kind === 'shot') audio.play('shot');
  else if (e.kind === 'receive') audio.play('trap');
  else if (e.kind === 'request') audio.play('call');
  else if (e.kind === 'tackle' || e.kind === 'cut') audio.play('tackle');
  else if (e.kind === 'eagle') audio.play('eagle');
  else if (e.kind === 'feint') audio.play('feint');
  else if (e.kind === 'fail') audio.play('sigh');
  else if (e.kind === 'clear') audio.play('cheer');
  if (replaying) return;
  if (e.kind === 'spot') {
    audio.play('spot');
    flashSpot(e.text);
    if (e.unit) fp.highlight(e.unit);
    navigator.vibrate?.(25);
  } else if (e.kind === 'feint') flashSpot('かわした！');
  else if (e.kind === 'clear') {
    flashSpot(world.ball.shot ? 'ゴール！' : 'ナイスパス！');
    confetti();
    navigator.vibrate?.([30, 40, 60]);
  }
};

// ---- HUD -------------------------------------------------------------------
const BODY_TEXT = { open: 'オープン（前を向ける）', semi: '半身（セミ）', closed: '背中向き（クローズ）' } as const;
/** Kinds with their own effect, or internal: not repeated in the toast. */
const QUIET = new Set(['spot', 'lost', 'eagle']);
let lastZoneText = '';

/** Distance to the target zone, plus which way to turn when the zone is painted. */
const zoneHint = (gaze: number): string => {
  if (replaying || world.ball.owner === world.playerId || world.eagleTicks > 0 || world.status !== 'playing') return '';
  const z = situation.clear_conditions.zone;
  const p = player(world).pos;
  const near = vec(clamp(p.x, z.x_min, z.x_max), clamp(p.y, z.y_min, z.y_max));
  const d = dist(p, near);
  if (d < 0.1) return 'ねらいの場所に入った';
  const rel = Math.round((angleDiff(angleOf(sub(near, p)), gaze) * 180) / Math.PI / 15) * 15;
  return zoneShown() ? `<i style="transform:rotate(${rel}deg)">▲</i> 緑の枠まで ${Math.ceil(d)}m` : `作戦図の場所まで ${Math.ceil(d)}m`;
};

const BARS: [keyof Pick<Evaluation, 'look' | 'receive' | 'decide'>, string][] = [
  ['look', '見る'],
  ['receive', '受ける'],
  ['decide', '選ぶ'],
];

const showResult = () => {
  const ok = world.status === 'clear';
  if (!replaying || !evaluation) {
    evaluation = evaluator.result(world);
    if (ok) {
      cleared.add(situation.id);
      store.set('cleared', [...cleared]);
      if (evaluation.total > (best[situation.id]?.total ?? -1)) {
        best[situation.id] = { total: evaluation.total, rank: evaluation.rank };
        store.set('best', best);
      }
    }
  }
  const ev = evaluation;
  $('btnNext').hidden = !ok;
  $('btnAgain').textContent = ok ? 'もう一度（配置が変わる）' : 'もう一度挑戦';
  $('btnAgain').className = ok ? 'cta sub' : 'cta';
  $('result').className = `overlay ${ok ? 'clear' : 'fail'}`;
  $('resultTitle').textContent = ok ? `CLEAR ${'★'.repeat(ev.stars)}${'☆'.repeat(3 - ev.stars)}` : 'FAILED';
  $('resultText').textContent = world.events.filter((e) => e.kind === 'clear' || e.kind === 'fail').pop()?.text ?? '';
  $('rank').textContent = ev.rank;
  $('rankNote').textContent = `${ev.total}点${assist === 'easy' ? '（補助 ×0.9）' : ''}`;
  $('bars').innerHTML = BARS.map(([k, name]) => `<div class="bar"><span>${name}</span><div><b style="width:${ev[k] ?? 0}%"></b></div><span>${ev[k] ?? '—'}</span></div>`).join('');
  $('feedback').innerHTML = `<li class="g"><b>良かった</b>${ev.good}</li>` + ev.improve.map((x) => `<li class="i"><b>次は</b>${x}</li>`).join('');
  $('btnReplay').hidden = ev.moments.length === 0;
  $('result').hidden = false;
};

const updateHud = (gaze: number, now: number) => {
  for (; seenEvents < world.events.length; seenEvents++) onEvent(world.events[seenEvents]);
  $('time').textContent = `残り ${timeLeft(world).toFixed(1)} 秒`;
  $('scans').textContent = `首振り ${world.scan.total} 回`;
  const body = liveBody(world, gaze);
  const holding = world.ball.owner === world.playerId;
  $('body').textContent = body ? `体の向き：${BODY_TEXT[body]}` : 'ボール保持中';
  $('body').className = `chip ${body ?? ''}`;
  const finishStage = situation.clear_conditions.then === 'goal';
  $('mode').textContent = replaying
    ? '▶ 解説リプレイ'
    : holding && finishStage
      ? 'STEP 2：運んで、空いたコースへシュート'
      : holding && world.receivedOk
        ? 'STEP 2：空いている味方にパス'
        : holding
          ? '一度パスで戻して、受け直そう'
          : 'STEP 1：ねらいの場所で受けよう';

  const icon = holding ? './assets/icon_pass.png' : './assets/icon_request.png';
  if (!($('btnMainIcon') as HTMLImageElement).src.endsWith(icon.slice(1))) ($('btnMainIcon') as HTMLImageElement).src = icon;
  $('btnMainLabel').textContent = holding ? 'パス' : '要求';
  // Shoot and Eagle Eye share a spot: one is for on the ball, the other for off it.
  $('btnShoot').hidden = !(holding && situation.rules.shoot_enabled);
  $('btnEagle').hidden = holding || !!situation.fixed;
  $('btnEagle').style.setProperty('--g', String(world.gauge));
  $('btnEagle').classList.toggle('ready', world.gauge >= 100);
  document.body.classList.toggle('eagle', world.eagleTicks > 0 && view === 'fp');

  const hint = zoneHint(gaze);
  if (hint !== lastZoneText) $('zoneHint').innerHTML = lastZoneText = hint;
  $('coach').textContent = situation.fixed && started && !replaying && world.status === 'playing' ? coach(world, gaze) : '';

  const t = target ? world.units.find((u) => u.id === target) : undefined;
  if (holding && t && !replaying) {
    // Beginners see how open the lane is; otherwise it has to be read from the picture.
    const p = passOption(world, player(world), t).lane.pLane;
    $('target').textContent = `→ ${t.number}番${assist === 'easy' ? (p >= 0.7 ? '　通りやすい' : p >= 0.4 ? '　五分五分' : '　通りにくい') : ''}`;
    $('target').style.color = assist !== 'easy' ? '#fff' : p >= 0.7 ? '#7dff9a' : p >= 0.4 ? '#ffe066' : '#ff7a7a';
  } else {
    $('target').textContent = holding && !finishStage ? '照準を味方に合わせよう' : '';
    $('target').style.color = '#fff';
  }

  const ev = world.events.filter((e) => !QUIET.has(e.kind)).pop();
  $('toast').textContent = ev && world.tick - ev.tick < TICK_HZ * 2.5 ? ev.text : '';
  if (DEV)
    $('log').innerHTML = world.events
      .slice(-6)
      .map((e) => `<div>${(e.tick / TICK_HZ).toFixed(1)}s ${e.text}</div>`)
      .join('');

  // Let the finish be seen for a moment before the result covers it.
  if (started && world.status !== 'playing' && $('result').hidden && !moment) {
    if (!endedAt) endedAt = now;
    else if (now - endedAt > 1100) showResult();
  }
};

// ---- loop ------------------------------------------------------------------
const MOMENT_SEC = 2.6;

/** Game speed: Eagle Eye halves it; beginner assist slows the pass to the player and the second after it. */
const timeScale = (): number => {
  if (replaying) return 1;
  if (world.eagleTicks > 0) return EAGLE.timeScale;
  if (assist !== 'easy' || world.status !== 'playing') return 1;
  if (world.ball.pass?.to === world.playerId) slowUntil = world.tick + TICK_HZ;
  return world.tick < slowUntil ? 0.6 : 1;
};

/** Positions one simulation step ago, for smooth drawing between steps. */
let previous: Map<string, Vec> | null = null;
const snapshot = (): Map<string, Vec> => new Map<string, Vec>([...world.units.map((u) => [u.id, u.pos] as const), ['ball', world.ball.pos]]);
fp.onStep = (speed) => {
  if (view === 'fp' && world.eagleTicks === 0 && speed > 1) audio.play('step');
};

let acc = 0;
let last = performance.now();
const frame = (now: number) => {
  const real = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (moment) {
    moment.left -= real;
    if (moment.left <= 0) {
      moment = null;
      $('caption').hidden = true;
    }
  } else acc += real * timeScale();
  const live = started && !replaying && world.status === 'playing';
  if (live && view === 'fp') updateLook(real);
  if (!started || world.status !== 'playing') previous = null;
  let gaze = yaw + headOffset();
  while (acc >= DT) {
    acc -= DT;
    if (!started || world.status !== 'playing') continue;
    let input: PlayerInput;
    if (replaying) {
      input = recorded[replayIndex] ?? { move: vec(0, 0), sprint: false, gaze, request: false, passTo: null, shoot: false };
      pitch = recordedPitch[replayIndex] ?? pitch;
      replayIndex++;
      // Keep the camera on the recorded gaze, so frames without a sim step (60Hz screen vs 50Hz sim)
      // and the frames after the replay ends do not snap back to the starting direction.
      yaw = input.gaze;
      shoulder = null;
    } else {
      input = view === 'fp' ? readInputFp() : readInputTop();
      recorded.push(input);
      recordedPitch.push(pitch);
    }
    gaze = input.gaze;
    previous = snapshot();
    step(world, input);
    if (!replaying) evaluator.observe(world);
    else if (pendingMoments[0] && world.tick >= pendingMoments[0].tick) {
      moment = { m: pendingMoments.shift()!, left: MOMENT_SEC };
      $('caption').textContent = moment.m.text;
      $('caption').hidden = false;
      acc = 0;
      break;
    }
  }
  if (view === 'fp' && world.eagleTicks === 0) fp.render(world, gaze, pitch, target, previous, clamp(acc / DT, 0, 1));
  else render2d(g2d, world, gaze, view === 'top' ? overlays : EAGLE_OVERLAYS, cam2d);
  if (moment) drawMoment(g2d, cam2d, moment.m);
  updateHud(gaze, now);
  requestAnimationFrame(frame);
};
const EAGLE_OVERLAYS: Overlays = { lanes: false, shadows: false, passOdds: false, vision: false };

// Lets automated play tests read the state (only with ?dev).
if (DEV) Object.defineProperty(window, '__world', { get: () => ({ world, yaw, situation }) });

showMenu();
resize();
requestAnimationFrame((t) => {
  last = t;
  frame(t);
});
