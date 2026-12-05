import p03 from './situations/p03.json';
import { DT, TICK_HZ } from './core/params';
import { validateSituation } from './core/situation';
import type { PlayerInput, Situation, World } from './core/types';
import { createWorld, player, step, timeLeft } from './core/world';
import { angleOf, dist, sub, vec, type Vec } from './core/vec';
import { fitCamera, liveBody, render, toWorld, type Camera, type Overlays } from './view2d/render';

const situation = p03 as unknown as Situation;
const problems = validateSituation(situation);
if (problems.length) console.error('situation errors', problems);

const canvas = document.getElementById('pitch') as HTMLCanvasElement;
const g = canvas.getContext('2d')!;
const hud = {
  title: document.getElementById('title')!,
  goal: document.getElementById('goal')!,
  time: document.getElementById('time')!,
  scans: document.getElementById('scans')!,
  body: document.getElementById('body')!,
  log: document.getElementById('log')!,
  result: document.getElementById('result')!,
  mode: document.getElementById('mode')!,
};

const overlays: Overlays = { lanes: true, shadows: false, passOdds: true, vision: false };

let world: World = createWorld(situation);
let recorded: PlayerInput[] = [];
let replaying = false;
let replayIndex = 0;
let paused = false;
let cam: Camera = fitCamera(world, canvas.width, canvas.height);

const keys = new Set<string>();
let mouseScreen: Vec | null = null;
let clickedWorld: Vec | null = null;
let requestPressed = false;
let lastGaze = (situation.units.find((u) => u.id === situation.player_unit.unit_id)!.facing_deg * Math.PI) / 180;

const resize = () => {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  cam = fitCamera(world, canvas.width, canvas.height);
};
window.addEventListener('resize', resize);

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === ' ') {
    requestPressed = true;
    e.preventDefault();
  }
  if (k === 'r') restart();
  if (k === 'k' && world.status !== 'playing') startReplay();
  if (k === 'l') overlays.lanes = !overlays.lanes;
  if (k === 'c') overlays.shadows = !overlays.shadows;
  if (k === 'p') overlays.passOdds = !overlays.passOdds;
  if (k === 'v') overlays.vision = !overlays.vision;
  if (k === 'escape') paused = !paused;
  keys.add(k);
  if (k.startsWith('arrow')) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  const dpr = canvas.width / r.width;
  mouseScreen = vec((e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr);
});
canvas.addEventListener('mousedown', (e) => {
  const r = canvas.getBoundingClientRect();
  const dpr = canvas.width / r.width;
  clickedWorld = toWorld(cam, vec((e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr));
});

const readInput = (): PlayerInput => {
  const p = player(world);
  let mx = 0;
  let my = 0;
  if (keys.has('w') || keys.has('arrowup')) my -= 1;
  if (keys.has('s') || keys.has('arrowdown')) my += 1;
  if (keys.has('a') || keys.has('arrowleft')) mx -= 1;
  if (keys.has('d') || keys.has('arrowright')) mx += 1;
  const l = Math.hypot(mx, my) || 1;
  if (mouseScreen) {
    const m = toWorld(cam, mouseScreen);
    if (dist(m, p.pos) > 0.5) lastGaze = angleOf(sub(m, p.pos));
  }
  let passTo: string | null = null;
  if (clickedWorld) {
    const target = world.units
      .filter((u) => u.side === 'ally' && !u.isPlayer)
      .map((u) => ({ u, d: dist(u.pos, clickedWorld!) }))
      .sort((a, b) => a.d - b.d)[0];
    if (target && target.d < 3) passTo = target.u.id;
    clickedWorld = null;
  }
  const input: PlayerInput = {
    move: vec(mx / l, my / l),
    sprint: keys.has('shift'),
    gaze: lastGaze,
    request: requestPressed,
    passTo,
  };
  requestPressed = false;
  return input;
};

const restart = () => {
  world = createWorld(situation);
  recorded = [];
  replaying = false;
  replayIndex = 0;
  cam = fitCamera(world, canvas.width, canvas.height);
};

/** Replay = re-simulate from the same seed with the recorded inputs (deterministic core). */
const startReplay = () => {
  const inputs = recorded;
  world = createWorld(situation);
  recorded = inputs;
  replaying = true;
  replayIndex = 0;
};

const BODY_TEXT = { open: 'オープン（前を向ける）', semi: '半身（セミ）', closed: '背中向き（クローズ）' } as const;

const updateHud = (gaze: number) => {
  hud.time.textContent = `残り ${timeLeft(world).toFixed(1)} 秒`;
  hud.scans.textContent = `首振り ${world.scan.total} 回`;
  const body = liveBody(world, gaze);
  hud.body.textContent = body ? `体の向き：${BODY_TEXT[body]}` : 'ボール保持中：味方をクリックでパス';
  hud.body.className = body ?? 'hold';
  hud.mode.textContent = replaying ? '▶ リプレイ中' : paused ? '一時停止中（Esc で再開）' : '';
  const lines = world.events.slice(-6).map((e) => `${(e.tick / TICK_HZ).toFixed(1)}s ${e.text}`);
  hud.log.innerHTML = lines.map((l) => `<div>${l}</div>`).join('');
  if (world.status === 'playing') {
    hud.result.hidden = true;
  } else {
    hud.result.hidden = false;
    const ok = world.status === 'clear';
    hud.result.className = ok ? 'clear' : 'fail';
    const last = world.events.filter((e) => e.kind === 'clear' || e.kind === 'fail').pop();
    hud.result.innerHTML = `<h2>${ok ? 'CLEAR' : 'FAILED'}</h2><p>${last?.text ?? ''}</p>
      <p>首振り：${world.scan.total} 回 ／ 受けたときの体の向き：${world.lastReceiveBody ? BODY_TEXT[world.lastReceiveBody] : '—'}</p>
      <p><b>R</b> もう一度　<b>K</b> リプレイを見る</p>`;
  }
};

let acc = 0;
let last = performance.now();
const frame = (now: number) => {
  acc += Math.min(0.25, (now - last) / 1000);
  last = now;
  let gaze = lastGaze;
  while (acc >= DT) {
    acc -= DT;
    if (paused || world.status !== 'playing') continue;
    let input: PlayerInput;
    if (replaying) {
      input = recorded[replayIndex++] ?? { move: vec(0, 0), sprint: false, gaze: lastGaze, request: false, passTo: null };
    } else {
      input = readInput();
      recorded.push(input);
    }
    gaze = input.gaze;
    step(world, input);
  }
  if (replaying) gaze = recorded[Math.max(0, replayIndex - 1)]?.gaze ?? gaze;
  render(g, world, gaze, overlays, cam);
  updateHud(gaze);
  requestAnimationFrame(frame);
};

hud.title.textContent = `${situation.id}　${situation.title}`;
hud.goal.textContent = situation.goal_text;
resize();
requestAnimationFrame((t) => {
  last = t;
  frame(t);
});
