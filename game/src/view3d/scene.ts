import * as THREE from 'three';
import type { Unit, World } from '../core/types';
import { offsideLine } from '../core/world';
import { BALL_RADIUS, createBallModel, createPlayerModel, type BallModel, type PlayerModel } from './models';

/** Sim (x, y) on the pitch -> three (x, height, z). Sim y maps to three z, so "right of facing +x" is +z in both. */
const at = (x: number, y: number, h = 0): THREE.Vector3 => new THREE.Vector3(x, h, y);

const EYE_HEIGHT = 1.65; // UX-104
const H_FOV_DEG = 90; // UX-102

interface UnitView {
  group: THREE.Group;
  model: PlayerModel;
  phase: number;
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
  const model = createPlayerModel(u.side, u.number, u.number * 7 + (u.side === 'enemy' ? 3 : 0));
  const num = numberSprite(u.number, u.side === 'ally' ? '#2456c8' : '#d8362a');
  num.position.y = 2.12;
  model.group.add(num);
  return { group: model.group, model, phase: 0 };
};

export class FirstPersonView {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(60, 1, 0.05, 400);
  private units = new Map<string, UnitView>();
  private ball: BallModel;
  private lastBallPos = new THREE.Vector3();
  private lastTime = performance.now();
  private zone: THREE.Mesh;
  private offside: THREE.Mesh;
  private targetRing: THREE.Mesh;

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

    this.ball = createBallModel();
    this.scene.add(this.ball.group);

    this.reset(w);
  }

  /** Rebuild the player meshes for a (new) world. */
  reset(w: World): void {
    const z = w.situation.clear_conditions.zone;
    this.zone.scale.set(z.x_max - z.x_min, z.y_max - z.y_min, 1);
    this.zone.position.copy(at((z.x_min + z.x_max) / 2, (z.y_min + z.y_max) / 2, 0.02));
    for (const v of this.units.values()) this.scene.remove(v.group);
    this.units.clear();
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
    this.camera.fov = (2 * Math.atan(Math.tan(h / 2) / aspect) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  render(w: World, yaw: number, pitch: number, targetId: string | null): void {
    const now = performance.now();
    const dt = Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;
    for (const u of w.units) {
      const v = this.units.get(u.id);
      if (!v) continue;
      v.group.position.copy(at(u.pos.x, u.pos.y));
      // Sim facing angle a -> rotation about +Y. three's +X rotated by -a around Y points to (cos a, 0, sin a).
      v.group.rotation.y = -u.facing;
      // setPose writes the run-cycle lean to rotation.z of the same group; with the
      // default XYZ euler order that lean is applied in the model's local frame
      // before the Y facing rotation, so it always pitches the player forward.
      const speed = Math.hypot(u.vel.x, u.vel.y);
      v.phase += speed * dt * 4.4; // ~2.9 m per full run cycle
      v.model.setPose(speed, v.phase, now / 1000);
    }
    const ballPos = at(w.ball.pos.x, w.ball.pos.y, BALL_RADIUS);
    this.ball.roll(ballPos.x - this.lastBallPos.x, ballPos.z - this.lastBallPos.z);
    this.lastBallPos.copy(ballPos);
    this.ball.group.position.copy(ballPos);
    this.offside.position.copy(at(offsideLine(w), 34, 0.015));

    const target = targetId ? w.units.find((u) => u.id === targetId) : undefined;
    this.targetRing.visible = !!target;
    if (target) this.targetRing.position.copy(at(target.pos.x, target.pos.y, 0.03));

    const me = w.units.find((u) => u.isPlayer)!;
    const eye = at(me.pos.x, me.pos.y, EYE_HEIGHT);
    this.camera.position.copy(eye);
    const dir = new THREE.Vector3(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch));
    this.camera.lookAt(eye.clone().add(dir));
    this.renderer.render(this.scene, this.camera);
  }
}
