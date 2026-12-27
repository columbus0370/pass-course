import { passOption } from '../core/model';
import { SCAN, TICK_HZ } from '../core/params';
import type { Moment } from '../core/evaluation';
import type { Unit, World } from '../core/types';
import { bodyClass, offsideLine, player } from '../core/world';
import { add, angleOf, deg, fromAngle, sub, type Vec } from '../core/vec';

export interface Overlays {
  lanes: boolean;
  shadows: boolean;
  passOdds: boolean;
  vision: boolean;
}

export interface Camera {
  scale: number;
  ox: number;
  oy: number;
}

export const fitCamera = (w: World, cw: number, ch: number): Camera => {
  const a = w.situation.pitch_area;
  const pad = 2;
  const scale = Math.min(cw / (a.x_max - a.x_min + pad * 2), ch / (a.y_max - a.y_min + pad * 2));
  const ox = (cw - (a.x_max - a.x_min) * scale) / 2 - a.x_min * scale;
  const oy = (ch - (a.y_max - a.y_min) * scale) / 2 - a.y_min * scale;
  return { scale, ox, oy };
};

export const toScreen = (c: Camera, p: Vec): Vec => ({ x: p.x * c.scale + c.ox, y: p.y * c.scale + c.oy });
export const toWorld = (c: Camera, p: Vec): Vec => ({ x: (p.x - c.ox) / c.scale, y: (p.y - c.oy) / c.scale });

const COLORS = {
  ally: '#2f7de1',
  enemy: '#e14b3b',
  player: '#ff9f1c',
  line: 'rgba(255,255,255,0.75)',
  zone: 'rgba(80,255,140,0.22)',
  zoneEdge: 'rgba(80,255,140,0.9)',
};

const drawPitch = (g: CanvasRenderingContext2D, c: Camera, w: World): void => {
  const S = (p: Vec) => toScreen(c, p);
  // Grass stripes over the full pitch.
  for (let i = 0; i < 14; i++) {
    const a = S({ x: i * 7.5, y: 0 });
    const b = S({ x: (i + 1) * 7.5, y: 68 });
    g.fillStyle = i % 2 ? '#2f8a3e' : '#2a7f38';
    g.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  }
  g.strokeStyle = COLORS.line;
  g.lineWidth = Math.max(1, c.scale * 0.12);
  const rect = (x0: number, y0: number, x1: number, y1: number) => {
    const a = S({ x: x0, y: y0 });
    const b = S({ x: x1, y: y1 });
    g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  };
  rect(0, 0, 105, 68);
  rect(88.5, 13.84, 105, 54.16); // penalty area
  rect(99.5, 24.84, 105, 43.16); // goal area
  rect(0, 13.84, 16.5, 54.16);
  const h0 = S({ x: 52.5, y: 0 });
  const h1 = S({ x: 52.5, y: 68 });
  g.beginPath();
  g.moveTo(h0.x, h0.y);
  g.lineTo(h1.x, h1.y);
  g.stroke();
  const cc = S({ x: 52.5, y: 34 });
  g.beginPath();
  g.arc(cc.x, cc.y, 9.15 * c.scale, 0, Math.PI * 2);
  g.stroke();

  // Dim everything outside the playable area of this situation.
  const a = w.situation.pitch_area;
  const tl = S({ x: a.x_min, y: a.y_min });
  const br = S({ x: a.x_max, y: a.y_max });
  g.fillStyle = 'rgba(0,0,0,0.45)';
  g.fillRect(0, 0, tl.x, g.canvas.height);
  g.fillRect(br.x, 0, g.canvas.width - br.x, g.canvas.height);
};

const drawLanes = (g: CanvasRenderingContext2D, c: Camera): void => {
  const S = (p: Vec) => toScreen(c, p);
  g.save();
  g.setLineDash([6, 6]);
  g.strokeStyle = 'rgba(255,255,255,0.35)';
  g.lineWidth = 1;
  for (const y of [13.84, 24.84, 43.16, 54.16]) {
    const a = S({ x: 0, y });
    const b = S({ x: 105, y });
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.stroke();
  }
  for (const x of [35, 70]) {
    const a = S({ x, y: 0 });
    const b = S({ x, y: 68 });
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.stroke();
  }
  g.fillStyle = 'rgba(255,255,255,0.08)';
  for (const [y0, y1] of [
    [13.84, 24.84],
    [43.16, 54.16],
  ]) {
    const a = S({ x: 0, y: y0 });
    const b = S({ x: 105, y: y1 });
    g.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  }
  g.restore();
};

/** Cover shadow (LV-005): a 12° half-angle, 15m cone behind each defender as seen from the ball. */
const drawShadows = (g: CanvasRenderingContext2D, c: Camera, w: World): void => {
  const ball = w.ball.pos;
  g.fillStyle = 'rgba(0,0,0,0.25)';
  for (const u of w.units) {
    if (u.side !== 'enemy') continue;
    const dir = angleOf(sub(u.pos, ball));
    const p0 = toScreen(c, u.pos);
    const p1 = toScreen(c, add(u.pos, fromAngle(dir - deg(12), 15)));
    const p2 = toScreen(c, add(u.pos, fromAngle(dir + deg(12), 15)));
    g.beginPath();
    g.moveTo(p0.x, p0.y);
    g.lineTo(p1.x, p1.y);
    g.lineTo(p2.x, p2.y);
    g.closePath();
    g.fill();
  }
};

const drawZone = (g: CanvasRenderingContext2D, c: Camera, w: World): void => {
  const z = w.situation.clear_conditions.zone;
  const a = toScreen(c, { x: z.x_min, y: z.y_min });
  const b = toScreen(c, { x: z.x_max, y: z.y_max });
  g.fillStyle = COLORS.zone;
  g.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  g.strokeStyle = COLORS.zoneEdge;
  g.lineWidth = 2;
  g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
};

const drawOffsideLine = (g: CanvasRenderingContext2D, c: Camera, w: World): void => {
  const x = offsideLine(w);
  const a = toScreen(c, { x, y: 0 });
  const b = toScreen(c, { x, y: 68 });
  g.save();
  g.strokeStyle = 'rgba(255,230,0,0.55)';
  g.setLineDash([10, 8]);
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.lineTo(b.x, b.y);
  g.stroke();
  g.restore();
};

const drawVisionCone = (g: CanvasRenderingContext2D, c: Camera, p: Unit, gaze: number): void => {
  const o = toScreen(c, p.pos);
  const r = 40 * c.scale;
  g.fillStyle = 'rgba(255,255,255,0.07)';
  g.beginPath();
  g.moveTo(o.x, o.y);
  g.arc(o.x, o.y, r, gaze - deg(SCAN.fovHalfDeg), gaze + deg(SCAN.fovHalfDeg));
  g.closePath();
  g.fill();
  g.fillStyle = 'rgba(255,255,255,0.10)';
  g.beginPath();
  g.moveTo(o.x, o.y);
  g.arc(o.x, o.y, r, gaze - deg(SCAN.seenHalfAngleDeg), gaze + deg(SCAN.seenHalfAngleDeg));
  g.closePath();
  g.fill();
};

const drawUnit = (g: CanvasRenderingContext2D, c: Camera, u: Unit, alpha: number, pos: Vec = u.pos): void => {
  const o = toScreen(c, pos);
  const r = Math.max(6, 0.9 * c.scale);
  g.globalAlpha = alpha;
  g.fillStyle = u.isPlayer ? COLORS.player : u.side === 'ally' ? COLORS.ally : COLORS.enemy;
  g.beginPath();
  g.arc(o.x, o.y, r, 0, Math.PI * 2);
  g.fill();
  if (u.isPlayer) {
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.stroke();
  }
  const f = add(o, fromAngle(u.facing, r * 1.6));
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(o.x, o.y);
  g.lineTo(f.x, f.y);
  g.stroke();
  g.fillStyle = '#fff';
  g.font = `bold ${Math.round(r * 1.1)}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(u.number), o.x, o.y + 0.5);
  g.globalAlpha = 1;
};

export const render = (g: CanvasRenderingContext2D, w: World, gaze: number, ov: Overlays, cam: Camera): void => {
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  drawPitch(g, cam, w);
  if (ov.lanes) drawLanes(g, cam);
  drawZone(g, cam, w);
  drawOffsideLine(g, cam, w);
  if (ov.shadows) drawShadows(g, cam, w);

  const p = player(w);
  drawVisionCone(g, cam, p, gaze);

  // Pass lanes in flight.
  if (w.ball.pass) {
    const from = toScreen(cam, w.units.find((u) => u.id === w.ball.pass!.from)!.pos);
    const b = toScreen(cam, w.ball.pos);
    g.strokeStyle = 'rgba(255,255,255,0.5)';
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(from.x, from.y);
    g.lineTo(b.x, b.y);
    g.stroke();
    g.setLineDash([]);
  }

  // Pass odds from the current holder to each teammate (GD-105). Shown as % next to each receiver.
  const owner = w.units.find((u) => u.id === w.ball.owner);
  if (ov.passOdds && owner && owner.side === 'ally') {
    for (const u of w.units) {
      if (u.side !== 'ally' || u.id === owner.id) continue;
      // In vision mode, no information about teammates you cannot see.
      if (ov.vision && !u.isPlayer && w.tick - w.seen[u.id].lastVisibleTick > 1) continue;
      const opt = passOption(w, owner, u);
      const s = toScreen(cam, u.pos);
      const pct = Math.round(opt.lane.pLane * 100);
      g.fillStyle = pct >= 70 ? '#7dff9a' : pct >= 40 ? '#ffe066' : '#ff7a7a';
      g.font = `bold ${Math.max(11, cam.scale * 0.9)}px system-ui, sans-serif`;
      g.textAlign = 'left';
      g.fillText(`${pct}%`, s.x + cam.scale * 1.3, s.y - cam.scale * 1.1);
    }
  }

  for (const u of w.units) {
    if (u.isPlayer || !ov.vision) {
      drawUnit(g, cam, u, 1);
      continue;
    }
    // Vision mode: only what is inside the 90° field of view; the rest stays as a fading ghost (D-07).
    const r = w.seen[u.id];
    const age = (w.tick - r.lastVisibleTick) / TICK_HZ;
    if (age <= 0.02) drawUnit(g, cam, u, 1);
    else if (age < SCAN.ghostSec) drawUnit(g, cam, u, 0.35 * (1 - age / SCAN.ghostSec), r.lastVisiblePos);
  }

  const b = toScreen(cam, w.ball.pos);
  g.fillStyle = '#fff';
  g.strokeStyle = '#111';
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(b.x, b.y, Math.max(3.5, 0.35 * cam.scale), 0, Math.PI * 2);
  g.fill();
  g.stroke();
};

const label = (g: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, color: string): void => {
  g.font = `bold ${size}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = size / 4;
  g.strokeStyle = 'rgba(0,0,0,0.8)';
  g.strokeText(text, x, y);
  g.fillStyle = color;
  g.fillText(text, x, y);
};

/** Tactics board for the briefing: where you, the ball and the target zone are. */
export const renderBriefing = (canvas: HTMLCanvasElement, w: World): void => {
  const g = canvas.getContext('2d')!;
  // Zoom to what matters: you, the ball and the target zone.
  const zone = w.situation.clear_conditions.zone;
  const pts = [player(w).pos, w.ball.pos, { x: zone.x_min, y: zone.y_min }, { x: zone.x_max, y: zone.y_max }];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const pad = 8;
  const scale = Math.min(canvas.width / (Math.max(...xs) - Math.min(...xs) + pad * 2), canvas.height / (Math.max(...ys) - Math.min(...ys) + pad * 2));
  const cam: Camera = {
    scale,
    ox: canvas.width / 2 - ((Math.max(...xs) + Math.min(...xs)) / 2) * scale,
    oy: canvas.height / 2 - ((Math.max(...ys) + Math.min(...ys)) / 2) * scale,
  };
  render(g, w, player(w).facing, { lanes: false, shadows: false, passOdds: false, vision: false }, cam);
  const size = Math.max(16, canvas.height / 17);
  const me = toScreen(cam, player(w).pos);
  const c = toScreen(cam, { x: (zone.x_min + zone.x_max) / 2, y: (zone.y_min + zone.y_max) / 2 });
  const b = toScreen(cam, w.ball.pos);
  const inside = (y: number) => Math.min(canvas.height - size, Math.max(size, y));
  g.strokeStyle = '#ffe066';
  g.lineWidth = size / 6;
  g.setLineDash([size / 2, size / 3]);
  arrow(g, me, c, size * 0.6);
  g.setLineDash([]);
  label(g, 'あなた', me.x, inside(me.y + size * 1.2), size, '#ffc46b');
  label(g, 'ねらい', c.x, inside(c.y - size * 0.9), size, '#8dffb0');
  label(g, 'ボール', b.x, inside(b.y - size * 1.2), size, '#fff');
};

const arrow = (g: CanvasRenderingContext2D, a: Vec, b: Vec, head: number): void => {
  const d = angleOf(sub(b, a));
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.lineTo(b.x, b.y);
  g.stroke();
  g.save();
  g.setLineDash([]);
  g.beginPath();
  for (const s of [-1, 1]) {
    g.moveTo(b.x, b.y);
    g.lineTo(b.x - head * Math.cos(d + s * 0.5), b.y - head * Math.sin(d + s * 0.5));
  }
  g.stroke();
  g.restore();
};

/** Replay pause: what was chosen (orange) against the better option (green). */
export const drawMoment = (g: CanvasRenderingContext2D, c: Camera, m: Moment): void => {
  const size = Math.max(16, g.canvas.height / 24);
  const from = toScreen(c, m.from);
  const draw = (to: Vec, color: string, text: string, dy: number) => {
    const p = toScreen(c, to);
    g.strokeStyle = color;
    g.lineWidth = size / 5;
    arrow(g, from, p, size * 0.8);
    g.beginPath();
    g.arc(p.x, p.y, size * 0.95, 0, Math.PI * 2);
    g.stroke();
    label(g, text, Math.min(g.canvas.width - size * 2.5, Math.max(size * 2.5, p.x)), Math.min(g.canvas.height - size, Math.max(size, p.y + dy)), size, color);
  };
  draw(m.chosen, m.ideal ? '#ffb347' : '#7dff9a', m.ideal ? 'あなた' : '良い選択', size * 1.7);
  if (m.ideal) draw(m.ideal, '#7dff9a', 'おすすめ', -size * 1.7);
};

/** Live body orientation relative to the ball holder (what the player would get if the ball arrived now). */
export const liveBody = (w: World, gaze: number): 'open' | 'semi' | 'closed' | null => {
  const p = player(w);
  if (w.ball.owner === p.id) return null;
  const from = w.ball.pass ? w.units.find((u) => u.id === w.ball.pass!.from)!.pos : w.ball.pos;
  return bodyClass(gaze, p.pos, from);
};
