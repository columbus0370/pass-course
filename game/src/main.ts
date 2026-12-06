import { SITUATIONS } from './situations';
import { passOption } from './core/model';
import { DT, TICK_HZ } from './core/params';
import { validateSituation } from './core/situation';
import type { PlayerInput, Situation, World } from './core/types';
import { createWorld, player, step, timeLeft } from './core/world';
import { angleOf, clamp, deg, dist, sub, vec, type Vec } from './core/vec';
import { pickTarget } from './ui/targeting';
import { bindButton, createTouchControls } from './ui/touch';
import { fitCamera, liveBody, render as render2d, toWorld, type Camera, type Overlays } from './view2d/render';
import { FirstPersonView } from './view3d/scene';

for (const s of SITUATIONS) {
  const problems = validateSituation(s);
  if (problems.length) console.error(`situation errors in ${s.id}`, problems);
}
let stageIndex = 0;
let situation: Situation = SITUATIONS[0];
const CLEARED_KEY = 'pass-course.cleared';
const loadCleared = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(CLEARED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
};
const cleared = loadCleared();
const markCleared = (id: string) => {
  cleared.add(id);
  try {
    localStorage.setItem(CLEARED_KEY, JSON.stringify([...cleared]));
  } catch {
    /* private mode etc. */
  }
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---- state -----------------------------------------------------------------
let world: World = createWorld(situation);
let view: 'fp' | 'top' = 'fp';
let started = false;
let replaying = false;
let replayIndex = 0;
let recorded: PlayerInput[] = [];
let recordedPitch: number[] = [];

const startFacing = () => deg(situation.units.find((u) => u.id === situation.player_unit.unit_id)!.facing_deg);
let yaw = startFacing();
let pitch = deg(-8); // UX-105
let shoulder: { dir: number; t: number } | null = null;
let target: string | null = null;
let mainPressed = false;
let shootPressed = false;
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
bindButton($('btnMain'), () => (mainPressed = true));
bindButton($('btnShoot'), () => (shootPressed = true));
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
  if (k === 'r') restart();
  if (k === 't') toggleView();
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
const shoulderOffset = (): number => {
  if (!shoulder) return 0;
  const { t, dir } = shoulder;
  const k = t < SHOULDER.out ? t / SHOULDER.out : t < SHOULDER.out + SHOULDER.hold ? 1 : 1 - (t - SHOULDER.out - SHOULDER.hold) / SHOULDER.back;
  return dir * SHOULDER.angle * clamp(k, 0, 1);
};

const keyAxis = (pos: string[], neg: string[]) => (pos.some((k) => keys.has(k)) ? 1 : 0) - (neg.some((k) => keys.has(k)) ? 1 : 0);

const readInputFp = (): PlayerInput => {
  // Look: touch drag + Q/E/arrow keys.
  yaw += touch.dYaw + keyAxis(['e', 'arrowright'], ['q', 'arrowleft']) * deg(150) * DT;
  pitch = clamp(pitch + touch.dPitch, deg(-45), deg(15));
  touch.dYaw = touch.dPitch = 0;
  if (touch.flick) {
    startShoulder(touch.flick);
    touch.flick = 0;
  }
  if (shoulder) {
    shoulder.t += DT;
    if (shoulder.t > SHOULDER.out + SHOULDER.hold + SHOULDER.back) shoulder = null;
  }
  const gaze = yaw + shoulderOffset();

  // Move relative to where you face (not where the shoulder check looks).
  const sx = touch.stick.x + keyAxis(['d'], ['a']);
  const sy = touch.stick.y + keyAxis(['w'], ['s']);
  const fwd = vec(Math.cos(yaw), Math.sin(yaw));
  const right = vec(Math.cos(yaw + Math.PI / 2), Math.sin(yaw + Math.PI / 2));
  let move = vec(fwd.x * sy + right.x * sx, fwd.y * sy + right.y * sx);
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
const restart = () => {
  world = createWorld(situation);
  recorded = [];
  recordedPitch = [];
  replaying = false;
  replayIndex = 0;
  yaw = startFacing();
  gaze2d = yaw;
  pitch = deg(-8);
  shoulder = null;
  target = null;
  shootPressed = false;
  fp.reset(world);
  cam2d = fitCamera(world, topCanvas.width, topCanvas.height);
  $('result').hidden = true;
};

const startReplay = () => {
  const inputs = recorded;
  const pitches = recordedPitch;
  restart();
  recorded = inputs;
  recordedPitch = pitches;
  replaying = true;
  setView('top');
};

const setView = (v: 'fp' | 'top') => {
  view = v;
  document.body.className = v;
  $('btnView').textContent = v === 'fp' ? '俯瞰（開発用）' : '一人称に戻す';
  resize();
};
const toggleView = () => setView(view === 'fp' ? 'top' : 'fp');

$('btnView').addEventListener('click', toggleView);
$('btnRetry').addEventListener('click', () => {
  restart();
  setView('fp');
});
$('btnAgain').addEventListener('click', () => {
  restart();
  setView('fp');
});
$('btnReplay').addEventListener('click', startReplay);
// ---- stage select ------------------------------------------------------------
const ROLE_NAME: Record<string, string> = { CB: 'センターバック', SB: 'サイドバック', DM: 'ボランチ', IH: 'インサイドハーフ', WG: 'ウイング', CF: 'センターフォワード', GK: 'GK' };

const renderStageList = () => {
  $('stages').innerHTML = SITUATIONS.map((s, i) => {
    const stars = '★'.repeat(s.difficulty ?? 1) + '☆'.repeat(Math.max(0, 5 - (s.difficulty ?? 1)));
    const done = cleared.has(s.id) ? '<span class="done">✓ クリア済</span>' : '';
    return `<button class="stage" data-i="${i}"><b>${s.title}</b><small>${ROLE_NAME[s.player_unit.role] ?? s.player_unit.role}　${stars}</small>${done}</button>`;
  }).join('');
};

const showMenu = () => {
  started = false;
  $('result').hidden = true;
  renderStageList();
  $('stageInfo').hidden = true;
  $('stageList').hidden = false;
  $('start').hidden = false;
};

/** Load a stage and show its briefing (goal) before play. */
const selectStage = (i: number) => {
  stageIndex = i;
  situation = SITUATIONS[i];
  restart();
  setView('fp');
  $('startTitle').textContent = `${situation.id}　${situation.title}`;
  $('startGoal').textContent = situation.goal_text;
  $('stageList').hidden = true;
  $('stageInfo').hidden = false;
};

$('stages').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('.stage');
  if (btn) selectStage(Number(btn.dataset.i));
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

// ---- HUD -------------------------------------------------------------------
const BODY_TEXT = { open: 'オープン（前を向ける）', semi: '半身（セミ）', closed: '背中向き（クローズ）' } as const;
let lastToastTick = -1;

const updateHud = (gaze: number) => {
  $('time').textContent = `残り ${timeLeft(world).toFixed(1)} 秒`;
  $('scans').textContent = `首振り ${world.scan.total} 回`;
  const body = liveBody(world, gaze);
  const holding = world.ball.owner === world.playerId;
  $('body').textContent = body ? `体の向き：${BODY_TEXT[body]}` : 'ボール保持中';
  $('body').className = `chip ${body ?? ''}`;
  const finishStage = world.situation.clear_conditions.then === 'goal';
  $('mode').textContent = replaying
    ? '▶ リプレイ中'
    : world.receivedOk && holding
      ? finishStage
        ? 'STEP 2：ドリブルで運んでシュートを打とう'
        : 'STEP 2：味方にパスをつなごう'
      : 'STEP 1：緑の枠で受けよう';

  ($('btnMainIcon') as HTMLImageElement).src = holding ? './assets/icon_pass.png' : './assets/icon_request.png';
  $('btnMainLabel').textContent = holding ? 'パス' : '要求';
  // Shoot is its own button, available whenever the player holds the ball in a shoot-enabled stage.
  $('btnShoot').hidden = !(holding && world.situation.rules.shoot_enabled);

  const t = target ? world.units.find((u) => u.id === target) : undefined;
  if (holding && t) {
    const pct = Math.round(passOption(world, player(world), t).lane.pLane * 100);
    $('target').textContent = `→ ${t.number}番　成功率 ${pct}%`;
    $('target').style.color = pct >= 70 ? '#7dff9a' : pct >= 40 ? '#ffe066' : '#ff7a7a';
  } else {
    $('target').textContent = holding ? '照準を味方に合わせよう' : '';
    $('target').style.color = '#fff';
  }

  const ev = world.events[world.events.length - 1];
  if (ev && world.tick - ev.tick < TICK_HZ * 2.5) {
    if (ev.tick !== lastToastTick) {
      $('toast').textContent = ev.text;
      lastToastTick = ev.tick;
    }
  } else $('toast').textContent = '';
  $('log').innerHTML = world.events
    .slice(-6)
    .map((e) => `<div>${(e.tick / TICK_HZ).toFixed(1)}s ${e.text}</div>`)
    .join('');

  if (world.status !== 'playing' && $('result').hidden) {
    const ok = world.status === 'clear';
    if (ok && !replaying) markCleared(situation.id);
    $('btnNext').hidden = !ok;
    $('result').className = `overlay ${ok ? 'clear' : 'fail'}`;
    $('resultTitle').textContent = ok ? 'CLEAR' : 'FAILED';
    const last = world.events.filter((e) => e.kind === 'clear' || e.kind === 'fail').pop();
    $('resultText').textContent = last?.text ?? '';
    $('resultDetail').textContent = `首振り ${world.scan.total} 回 ／ 受けたときの体の向き：${world.lastReceiveBody ? BODY_TEXT[world.lastReceiveBody] : '—'}`;
    $('result').hidden = false;
  }
};

// ---- loop ------------------------------------------------------------------
let acc = 0;
let last = performance.now();
const frame = (now: number) => {
  acc += Math.min(0.25, (now - last) / 1000);
  last = now;
  let gaze = yaw + shoulderOffset();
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
    step(world, input);
  }
  if (view === 'fp') fp.render(world, gaze, pitch, target);
  else render2d(g2d, world, gaze, overlays, cam2d);
  updateHud(gaze);
  requestAnimationFrame(frame);
};

showMenu();
resize();
requestAnimationFrame((t) => {
  last = t;
  frame(t);
});
