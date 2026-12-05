import * as THREE from 'three';
import type { Unit, World } from '../core/types';
import { offsideLine } from '../core/world';

/** Sim (x, y) on the pitch -> three (x, height, z). Sim y maps to three z, so "right of facing +x" is +z in both. */
const at = (x: number, y: number, h = 0): THREE.Vector3 => new THREE.Vector3(x, h, y);

const EYE_HEIGHT = 1.65; // UX-104
const H_FOV_DEG = 90; // UX-102

const COLORS = { ally: 0x2f7de1, enemy: 0xe14b3b, shorts: 0x1b2333, skin: 0xe0b48f };

interface UnitView {
  group: THREE.Group;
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

const makeUnit = (u: Unit): THREE.Group => {
  const g = new THREE.Group();
  const jersey = new THREE.MeshLambertMaterial({ color: u.side === 'ally' ? COLORS.ally : COLORS.enemy });
  const dark = new THREE.MeshLambertMaterial({ color: COLORS.shorts });
  const skin = new THREE.MeshLambertMaterial({ color: COLORS.skin });
  const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.13, 0.85, 10), dark);
  legs.position.y = 0.43;
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.45, 4, 10), jersey);
  torso.position.y = 1.18;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), skin);
  head.position.y = 1.68;
  // A nose-like marker so you can read which way an opponent is facing.
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.06), dark);
  nose.position.set(0.13, 1.66, 0);
  const num = numberSprite(u.number, u.side === 'ally' ? '#2f7de1' : '#e14b3b');
  num.position.y = 2.15;
  g.add(legs, torso, head, nose, num);
  return g;
};

export class FirstPersonView {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(60, 1, 0.05, 400);
  private units = new Map<string, UnitView>();
  private ball: THREE.Mesh;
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

    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    this.scene.add(this.ball);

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
      const group = makeUnit(u);
      this.scene.add(group);
      this.units.set(u.id, { group });
    }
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
    for (const u of w.units) {
      const v = this.units.get(u.id);
      if (!v) continue;
      v.group.position.copy(at(u.pos.x, u.pos.y));
      // Sim facing angle a -> rotation about +Y. three's +X rotated by -a around Y points to (cos a, 0, sin a).
      v.group.rotation.y = -u.facing;
    }
    this.ball.position.copy(at(w.ball.pos.x, w.ball.pos.y, 0.11));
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
