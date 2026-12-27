import * as THREE from 'three';
import type { Unit, World } from '../core/types';
import type { Vec } from '../core/vec';
import { offsideLine } from '../core/world';
import { BALL_RADIUS, createBallModel, createPlayerModel, strideLength, type BallModel, type PlayerModel } from './models';

/** Sim (x, y) on the pitch -> three (x, height, z). Sim y maps to three z, so "right of facing +x" is +z in both. */
const at = (x: number, y: number, h = 0): THREE.Vector3 => new THREE.Vector3(x, h, y);

const EYE_HEIGHT = 1.65; // UX-104
const H_FOV_DEG = 90; // UX-102

interface UnitView {
  group: THREE.Group;
  model: PlayerModel;
  phase: number;
  prevFacing: number;
  turnRate: number;
  prevOwner: string | null;
  prevPassTo: string | null;
  kickStart: number;
  trapStart: number;
  seedOffset: number;
}

const pitchLinesTexture = (): THREE.CanvasTexture => {
  const pxPerM = 20;
  const c = document.createElement('canvas');
  c.width = 105 * pxPerM;
  c.height = 68 * pxPerM;
  const g = c.getContext('2d')!;
  // Mowing stripes as a light/dark overlay on top of the grass texture.
  for (let i = 0; i < 14; i++) {
    g.fillStyle = i % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
    g.fillRect(i * 7.5 * pxPerM, 0, 7.5 * pxPerM, c.height);
  }
  g.strokeStyle = 'rgba(255,255,255,0.92)';
  g.lineWidth = 0.12 * pxPerM;
  const rect = (x0: number, y0: number, x1: number, y1: number) => g.strokeRect(x0 * pxPerM, y0 * pxPerM, (x1 - x0) * pxPerM, (y1 - y0) * pxPerM);
  rect(0.06, 0.06, 104.94, 67.94);
  rect(88.5, 13.84, 105, 54.16);
  rect(99.5, 24.84, 105, 43.16);
  rect(0, 13.84, 16.5, 54.16);
  rect(0, 24.84, 5.5, 43.16);
  g.beginPath();
  g.moveTo(52.5 * pxPerM, 0);
  g.lineTo(52.5 * pxPerM, c.height);
  g.stroke();
  g.beginPath();
  g.arc(52.5 * pxPerM, 34 * pxPerM, 9.15 * pxPerM, 0, Math.PI * 2);
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
};

const numberSprite = (n: number, color: string): THREE.Sprite => {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.beginPath();
  g.arc(64, 64, 52, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 6;
  g.stroke();
  g.fillStyle = '#fff';
  g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(n), 64, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(0.55, 0.55, 1);
  s.renderOrder = 10;
  return s;
};

const makeUnit = (u: Unit): UnitView => {
  const model = createPlayerModel(u.side === 'enemy' && u.role === 'GK' ? 'keeper' : u.side, u.number, u.number * 7 + (u.side === 'enemy' ? 3 : 0));
  const num = numberSprite(u.number, u.side === 'ally' ? '#2456c8' : '#d8362a');
  num.position.y = 2.12;
  model.group.add(num);
  return {
    group: model.group,
    model,
    phase: 0,
    prevFacing: u.facing,
    turnRate: 0,
    prevOwner: null,
    prevPassTo: null,
    kickStart: -1,
    trapStart: -1,
    seedOffset: (u.number * 1.37) % (Math.PI * 2),
  };
};

export class FirstPersonView {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(60, 1, 0.05, 400);
  private units = new Map<string, UnitView>();
  private ball: BallModel;
  private lastBallPos = new THREE.Vector3();
  private lastTime = performance.now();
  private baseFov = 60;
  private zone: THREE.Mesh;
  private offside: THREE.Mesh;
  private targetRing: THREE.Mesh;
  private spotRing: THREE.Mesh;
  private spot: { id: string; at: number } | null = null;
  private stride = 0;
  private pace = 0;
  /** Head bob and sprint FOV (can be switched off: motion comfort). */
  motion = true;
  /** Called each time the player's own foot lands. */
  onStep: ((speed: number) => void) | null = null;
  /** Whether the target zone is painted on the grass. */
  showZone = true;

  constructor(canvas: HTMLCanvasElement, w: World) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.background = new THREE.Color(0x0b1430);
    this.scene.fog = new THREE.Fog(0x0b1430, 90, 200);

    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x2a4a2a, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(30, 60, 10);
    this.scene.add(sun);

    const loader = new THREE.TextureLoader();
    const grass = loader.load('./assets/grass_tile.jpg');
    grass.wrapS = grass.wrapT = THREE.RepeatWrapping;
    grass.colorSpace = THREE.SRGBColorSpace;
    grass.anisotropy = 4;
    const groundSize = { x: 150, z: 110 };
    grass.repeat.set(groundSize.x / 5, groundSize.z / 5);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(groundSize.x, groundSize.z), new THREE.MeshLambertMaterial({ map: grass }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.copy(at(52.5, 34));
    this.scene.add(ground);

    const lines = new THREE.Mesh(
      new THREE.PlaneGeometry(105, 68),
      new THREE.MeshBasicMaterial({ map: pitchLinesTexture(), transparent: true, depthWrite: false }),
    );
    lines.rotation.x = -Math.PI / 2;
    lines.position.copy(at(52.5, 34, 0.01));
    this.scene.add(lines);

    // Stadium: the panorama is mirrored and repeated around a cylinder so the seams line up.
    const pano = loader.load('./assets/stadium_panorama.jpg');
    pano.colorSpace = THREE.SRGBColorSpace;
    pano.wrapS = THREE.MirroredRepeatWrapping;
    pano.repeat.set(6, 1);
    const stadium = new THREE.Mesh(
      new THREE.CylinderGeometry(95, 95, 56, 64, 1, true),
      new THREE.MeshBasicMaterial({ map: pano, side: THREE.BackSide, fog: false }),
    );
    stadium.position.copy(at(52.5, 34, 26));
    this.scene.add(stadium);

    // Goals (simple frames) so the attacking direction is obvious in first person.
    for (const gx of [0, 105]) {
      const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
      const postGeo = new THREE.CylinderGeometry(0.06, 0.06, 2.44, 8);
      for (const gy of [34 - 3.66, 34 + 3.66]) {
        const post = new THREE.Mesh(postGeo, mat);
        post.position.copy(at(gx, gy, 1.22));
        this.scene.add(post);
      }
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 7.32, 8), mat);
      bar.rotation.x = Math.PI / 2;
      bar.position.copy(at(gx, 34, 2.44));
      this.scene.add(bar);
    }

    // Unit plane, scaled to the stage's clear zone in reset().
    this.zone = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0x50ff8c, transparent: true, opacity: 0.25, depthWrite: false }),
    );
    this.zone.rotation.x = -Math.PI / 2;
    this.scene.add(this.zone);

    this.offside = new THREE.Mesh(
      new THREE.PlaneGeometry(0.15, 68),
      new THREE.MeshBasicMaterial({ color: 0xffe600, transparent: true, opacity: 0.6, depthWrite: false }),
    );
    this.offside.rotation.x = -Math.PI / 2;
    this.scene.add(this.offside);

    this.targetRing = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.75, 32),
      new THREE.MeshBasicMaterial({ color: 0xff9f1c, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    this.targetRing.rotation.x = -Math.PI / 2;
    this.targetRing.visible = false;
    this.scene.add(this.targetRing);

    this.spotRing = new THREE.Mesh(
      new THREE.RingGeometry(0.8, 1.05, 40),
      new THREE.MeshBasicMaterial({ color: 0x7dff9a, transparent: true, depthWrite: false }),
    );
    this.spotRing.rotation.x = -Math.PI / 2;
    this.spotRing.visible = false;
    this.scene.add(this.spotRing);

    this.ball = createBallModel();
    this.scene.add(this.ball.group);

    this.reset(w);
  }

  /** Pulse a ring under a player ("I see it!"). */
  highlight(id: string): void {
    this.spot = { id, at: performance.now() };
  }

  /** Rebuild the player meshes for a (new) world. */
  reset(w: World): void {
    const z = w.situation.clear_conditions.zone;
    this.zone.scale.set(z.x_max - z.x_min, z.y_max - z.y_min, 1);
    this.zone.position.copy(at((z.x_min + z.x_max) / 2, (z.y_min + z.y_max) / 2, 0.02));
    for (const v of this.units.values()) this.scene.remove(v.group);
    this.units.clear();
    this.spot = null;
    for (const u of w.units) {
      if (u.isPlayer) continue; // first person: we do not draw ourselves
      const view = makeUnit(u);
      this.scene.add(view.group);
      this.units.set(u.id, view);
    }
    this.lastBallPos.copy(at(w.ball.pos.x, w.ball.pos.y, BALL_RADIUS));
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    this.camera.aspect = aspect;
    // Keep the horizontal FOV fixed so every phone shows the same amount of the pitch (UX-103).
    const h = (H_FOV_DEG * Math.PI) / 180;
    this.baseFov = this.camera.fov = (2 * Math.atan(Math.tan(h / 2) / aspect) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  /**
   * `prev` holds the positions one simulation step ago and `alpha` how far we are toward the next one:
   * the 50Hz simulation is blended so movement is even on a 60/120Hz screen.
   */
  render(w: World, yaw: number, pitch: number, targetId: string | null, prev: Map<string, Vec> | null = null, alpha = 1): void {
    const blend = (id: string, p: Vec): Vec => {
      const q = prev?.get(id);
      return q ? { x: q.x + (p.x - q.x) * alpha, y: q.y + (p.y - q.y) * alpha } : p;
    };
    const now = performance.now();
    const dt = Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;
    const tSec = now / 1000;
    for (const u of w.units) {
      const v = this.units.get(u.id);
      if (!v) continue;
      const shown = blend(u.id, u.pos);
      v.group.position.copy(at(shown.x, shown.y));
      // Sim facing angle a -> rotation about +Y. three's +X rotated by -a around Y points to (cos a, 0, sin a).
      v.group.rotation.y = -u.facing;
      const speed = Math.hypot(u.vel.x, u.vel.y);
      v.phase += (speed * dt * Math.PI * 2) / strideLength(speed);

      // Turn banking: lean into facing changes (smoothed).
      let dFacing = u.facing - v.prevFacing;
      while (dFacing > Math.PI) dFacing -= Math.PI * 2;
      while (dFacing < -Math.PI) dFacing += Math.PI * 2;
      v.prevFacing = u.facing;
      if (dt > 0) v.turnRate += (dFacing / dt - v.turnRate) * 0.25;
      let bank = THREE.MathUtils.clamp(v.turnRate * 0.045, -0.2, 0.2);
      // Keeper dives toward the shot; a wrong-footed defender lurches.
      if (u.role === 'GK' && u.side === 'enemy' && w.ball.shot) bank = -Math.sign(u.vel.y) * Math.min(1.2, Math.abs(u.vel.y) * 0.35);
      else if (u.stun > 0) bank = 0.45 * Math.sin((u.stun / 35) * Math.PI);

      // --- NPC action motions, derived from the ball state
      const b = w.ball;
      // Kick release: this unit owned the ball last frame and its pass is now flying.
      if (v.prevOwner === u.id && b.pass && b.pass.from === u.id && b.owner !== u.id) v.kickStart = tSec;
      // Same for a shot: the ball just left this unit's foot toward goal.
      if (v.prevOwner === u.id && b.shot && b.shotFrom === u.id && b.owner !== u.id) v.kickStart = tSec;
      // Trap: this unit just gained the ball it was passed.
      if (v.prevOwner !== u.id && b.owner === u.id && v.prevPassTo === u.id) v.trapStart = tSec;

      let action: 'none' | 'windup' | 'kick' | 'receive' = 'none';
      let actionT = 0;
      let dip = 0;
      if (v.kickStart >= 0 && tSec - v.kickStart < 0.34) {
        action = 'kick';
        actionT = (tSec - v.kickStart) / 0.34;
      } else if (b.owner === u.id && (b.pendingPass || b.pendingShot)) {
        action = 'windup';
        actionT = 1 - THREE.MathUtils.clamp(b.kickWindup / 12, 0, 1);
      } else if (v.trapStart >= 0 && tSec - v.trapStart < 0.28) {
        const k = (tSec - v.trapStart) / 0.28;
        action = 'receive';
        actionT = 1 - k;
        dip = Math.sin(k * Math.PI);
      } else if (b.pass && b.pass.to === u.id) {
        const dist = Math.hypot(b.pos.x - u.pos.x, b.pos.y - u.pos.y);
        if (dist < 3) {
          action = 'receive';
          actionT = THREE.MathUtils.clamp(1 - dist / 3, 0, 1);
        }
      }

      // Head: scan around while waiting, glance around on the ball, look down for actions.
      let headYaw = Math.sin(tSec * 0.45 + v.seedOffset) * 0.18;
      if (action !== 'none') headYaw = 0;
      else if (b.owner === u.id) headYaw = Math.sin(tSec * 1.1 + v.seedOffset) * 0.3;
      else if (speed < 1.2) headYaw = Math.sin(tSec * 0.75 + v.seedOffset) * 0.55;

      v.model.setPose({ speed, phase: v.phase, time: tSec, bank, headYaw, headPitch: 0, action, actionT, dip });
      v.prevOwner = b.owner;
      v.prevPassTo = b.pass ? b.pass.to : null;
    }
    const shownBall = blend('ball', w.ball.pos);
    const ballPos = at(shownBall.x, shownBall.y, BALL_RADIUS);
    this.ball.roll(ballPos.x - this.lastBallPos.x, ballPos.z - this.lastBallPos.z);
    this.lastBallPos.copy(ballPos);
    this.ball.group.position.copy(ballPos);
    this.offside.position.copy(at(offsideLine(w), 34, 0.015));

    this.zone.visible = this.showZone;
    const spotUnit = this.spot ? w.units.find((u) => u.id === this.spot!.id && !u.isPlayer) : undefined;
    const age = this.spot ? (now - this.spot.at) / 900 : 1;
    this.spotRing.visible = !!spotUnit && age < 1;
    if (spotUnit && age < 1) {
      this.spotRing.position.copy(at(spotUnit.pos.x, spotUnit.pos.y, 0.04));
      this.spotRing.scale.setScalar(1 + age * 1.6);
      (this.spotRing.material as THREE.MeshBasicMaterial).opacity = 1 - age;
    }

    const target = targetId ? w.units.find((u) => u.id === targetId) : undefined;
    this.targetRing.visible = !!target;
    if (target) this.targetRing.position.copy(at(target.pos.x, target.pos.y, 0.03));

    const me = w.units.find((u) => u.isPlayer)!;
    const mePos = blend(me.id, me.pos);
    const eye = at(mePos.x, mePos.y, EYE_HEIGHT);
    // Weight: the eye dips with each step (position only, so the reticle stays steady), feet are heard,
    // and a sprint widens the view a little.
    const speed = w.status === 'playing' ? Math.hypot(me.vel.x, me.vel.y) : 0;
    this.pace += (speed - this.pace) * Math.min(1, dt * 14);
    const before = Math.floor(this.stride / Math.PI);
    if (speed > 0.6) this.stride += (speed * dt * Math.PI * 2) / strideLength(speed);
    if (Math.floor(this.stride / Math.PI) !== before) this.onStep?.(speed);
    if (this.motion) {
      const amp = 0.006 * this.pace;
      eye.y -= Math.cos(this.stride * 2) * amp;
      const sway = Math.sin(this.stride) * amp * 0.5;
      eye.x -= Math.sin(yaw) * sway;
      eye.z += Math.cos(yaw) * sway;
    }
    const fov = this.baseFov + (this.motion ? 4 * THREE.MathUtils.clamp((this.pace - 4.8) / 1.8, 0, 1) : 0);
    if (Math.abs(fov - this.camera.fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.copy(eye);
    const dir = new THREE.Vector3(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch));
    this.camera.lookAt(eye.clone().add(dir));
    this.renderer.render(this.scene, this.camera);
  }
}
