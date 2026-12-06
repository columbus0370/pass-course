import * as THREE from 'three';

/**
 * Procedural 3D models for the first-person view: an articulated low-poly
 * player (kit texture with shirt numbers, jointed arms/legs with a run
 * cycle) and a paneled soccer ball. Everything is generated in code, so
 * there are no external model files to ship.
 *
 * Models face +X, matching the scene convention (rotation.y = -facing).
 */

export interface KitColors {
  shirt: number;
  trim: number;
  shorts: number;
  socks: number;
}

export const KITS: Record<'ally' | 'enemy', KitColors> = {
  ally: { shirt: 0x2456c8, trim: 0xffffff, shorts: 0xf2f3f5, socks: 0x2456c8 },
  enemy: { shirt: 0xd8362a, trim: 0xffffff, shorts: 0x23262b, socks: 0xd8362a },
};

const SKIN_TONES = [0xf1c27d, 0xe0b48f, 0xc68863, 0x8d5524];
const HAIR_COLORS = [0x1c1a17, 0x33241a, 0x6b4a2a, 0x9a8f7d];

const css = (n: number): string => `#${n.toString(16).padStart(6, '0')}`;

/** Shirt front/back textures with collar, trim and the player's number. */
const shirtTextures = (kit: KitColors, number: number): { front: THREE.CanvasTexture; back: THREE.CanvasTexture } => {
  const make = (draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const g = c.getContext('2d')!;
    g.fillStyle = css(kit.shirt);
    g.fillRect(0, 0, 256, 256);
    // Soft vertical shading so the torso does not read as a flat box.
    const grad = g.createLinearGradient(0, 0, 256, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0.22)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.10)');
    grad.addColorStop(1, 'rgba(0,0,0,0.22)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    // Hem trim.
    g.fillStyle = css(kit.trim);
    g.fillRect(0, 240, 256, 10);
    draw(g);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  };
  const collar = (g: CanvasRenderingContext2D) => {
    g.strokeStyle = css(kit.trim);
    g.lineWidth = 10;
    g.beginPath();
    g.moveTo(88, 0);
    g.lineTo(128, 42);
    g.lineTo(168, 0);
    g.stroke();
  };
  const front = make((g) => {
    collar(g);
    // Small chest number.
    g.fillStyle = css(kit.trim);
    g.font = 'bold 44px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(number), 176, 96);
  });
  const back = make((g) => {
    collar(g);
    // Name bar and a large back number.
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.fillRect(58, 34, 140, 16);
    g.font = 'bold 150px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 10;
    g.strokeStyle = 'rgba(0,0,0,0.35)';
    const label = String(number);
    g.strokeText(label, 128, 150);
    g.fillStyle = css(kit.trim);
    g.fillText(label, 128, 150);
  });
  return { front, back };
};

const lambert = (color: number): THREE.MeshLambertMaterial => new THREE.MeshLambertMaterial({ color });

const capsule = (r: number, len: number, mat: THREE.Material): THREE.Mesh => new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 10), mat);

export interface PlayerModel {
  group: THREE.Group;
  /** Advance the run cycle. speed is m/s, phase advances with distance. */
  setPose: (speed: number, phase: number, idleTime: number) => void;
}

export const createPlayerModel = (side: 'ally' | 'enemy', number: number, seed: number): PlayerModel => {
  const kit = KITS[side];
  const skin = lambert(SKIN_TONES[seed % SKIN_TONES.length]);
  const hair = lambert(HAIR_COLORS[(seed >> 2) % HAIR_COLORS.length]);
  const shirtSide = lambert(kit.shirt);
  const shortsMat = lambert(kit.shorts);
  const socksMat = lambert(kit.socks);
  const bootMat = lambert(0x17181c);

  const group = new THREE.Group();

  // --- legs: hip pivots -> thigh (skin under shorts) -> knee -> shin (sock) -> boot
  const makeLeg = (zSide: number): { hip: THREE.Group; knee: THREE.Group } => {
    const hip = new THREE.Group();
    hip.position.set(0, 0.92, zSide * 0.11);
    const thigh = capsule(0.075, 0.26, skin);
    thigh.position.y = -0.19;
    hip.add(thigh);
    const knee = new THREE.Group();
    knee.position.y = -0.42;
    const shin = capsule(0.055, 0.26, socksMat);
    shin.position.y = -0.18;
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.09, 0.1), bootMat);
    boot.position.set(0.05, -0.4, 0);
    knee.add(shin, boot);
    hip.add(knee);
    group.add(hip);
    return { hip, knee };
  };
  const legL = makeLeg(1);
  const legR = makeLeg(-1);

  // --- shorts block over the hips
  const shorts = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.3, 0.4), shortsMat);
  shorts.position.y = 0.82;
  group.add(shorts);

  // --- torso: box with shirt textures (front +X, back -X)
  const { front, back } = shirtTextures(kit, number);
  const torsoMats = [
    new THREE.MeshLambertMaterial({ map: front }),
    new THREE.MeshLambertMaterial({ map: back }),
    shirtSide,
    shirtSide,
    shirtSide,
    shirtSide,
  ];
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.56, 0.44), torsoMats);
  torso.position.y = 1.24;
  group.add(torso);
  // Shoulders soften the box silhouette.
  for (const zSide of [1, -1]) {
    const sh = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), shirtSide);
    sh.position.set(0, 1.47, zSide * 0.24);
    group.add(sh);
  }

  // --- arms: shoulder pivots -> sleeve (shirt) -> elbow -> forearm (skin)
  const makeArm = (zSide: number): { shoulder: THREE.Group; elbow: THREE.Group } => {
    const shoulder = new THREE.Group();
    shoulder.position.set(0, 1.45, zSide * 0.27);
    const upper = capsule(0.055, 0.16, shirtSide);
    upper.position.y = -0.13;
    shoulder.add(upper);
    const elbow = new THREE.Group();
    elbow.position.y = -0.28;
    const fore = capsule(0.045, 0.16, skin);
    fore.position.y = -0.12;
    elbow.add(fore);
    shoulder.add(elbow);
    group.add(shoulder);
    return { shoulder, elbow };
  };
  const armL = makeArm(1);
  const armR = makeArm(-1);

  // --- head: face, hair cap, nose marker for facing
  const head = new THREE.Group();
  head.position.y = 1.66;
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 12), skin);
  skull.position.y = 0.05;
  // Top-only cap (thetaLength < hemisphere) so the hair never covers the face.
  const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.131, 14, 10, 0, Math.PI * 2, 0, 1.45), hair);
  hairCap.position.set(-0.012, 0.058, 0);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.05), skin);
  nose.position.set(0.125, 0.03, 0);
  head.add(skull, hairCap, nose);
  group.add(head);

  const setPose = (speed: number, phase: number, idleTime: number): void => {
    const run = THREE.MathUtils.clamp(speed / 5.5, 0, 1);
    const swing = run * 0.62;
    const s = Math.sin(phase);
    const c = Math.sin(phase + Math.PI);
    // Legs swing around Z (facing +X), knees bend as the leg comes forward.
    legL.hip.rotation.z = s * swing;
    legR.hip.rotation.z = c * swing;
    legL.knee.rotation.z = -Math.max(0, Math.sin(phase - 0.7)) * run * 0.95 - 0.04;
    legR.knee.rotation.z = -Math.max(0, Math.sin(phase + Math.PI - 0.7)) * run * 0.95 - 0.04;
    // Arms swing opposite to the same-side leg, elbows stay bent.
    armL.shoulder.rotation.z = c * swing * 0.75;
    armR.shoulder.rotation.z = s * swing * 0.75;
    armL.elbow.rotation.z = -0.5 - run * 0.25;
    armR.elbow.rotation.z = -0.5 - run * 0.25;
    // Bob and a slight forward lean while running; a gentle breath at idle.
    torso.position.y = 1.24 + Math.abs(Math.cos(phase)) * 0.035 * run;
    group.rotation.z = -run * 0.07;
    const breath = speed < 0.2 ? Math.sin(idleTime * 2) * 0.006 : 0;
    torso.scale.y = 1 + breath;
  };

  return { group, setPose };
};

/** Equirect canvas texture with the 12 black pentagons of a classic ball. */
const ballTexture = (): THREE.CanvasTexture => {
  const W = 1024;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f6f5f1';
  g.fillRect(0, 0, W, H);
  // Faint panel shading.
  g.fillStyle = 'rgba(0,0,0,0.05)';
  for (let i = 0; i < 24; i++) g.fillRect((i * W) / 24, 0, 2, H);

  const phi = (1 + Math.sqrt(5)) / 2;
  const verts: Array<[number, number, number]> = [];
  for (const a of [1, -1]) for (const b of [phi, -phi]) {
    verts.push([0, a, b], [a, b, 0], [b, 0, a]);
  }
  const drawPentagon = (cx: number, cy: number, r: number, rot: number) => {
    g.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = rot + (i * 2 * Math.PI) / 5 - Math.PI / 2;
      const x = cx + r * Math.cos(a);
      const y = cy + r * Math.sin(a) * 0.92;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    g.fillStyle = '#191a1e';
    g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.35)';
    g.lineWidth = 3;
    g.stroke();
  };
  for (const [x, y, z] of verts) {
    const len = Math.hypot(x, y, z);
    const lat = Math.asin(y / len);
    const lon = Math.atan2(z, x);
    const u = ((lon + Math.PI) / (2 * Math.PI)) * W;
    const v = (0.5 - lat / Math.PI) * H;
    const r = H * 0.155 * (0.75 + 0.25 * Math.cos(lat));
    // Draw at u and u +/- W so the pattern wraps seamlessly.
    for (const du of [-W, 0, W]) drawPentagon(u + du, v, r, lon);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
};

export interface BallModel {
  group: THREE.Group;
  /** Roll the ball over the ground. dx/dz are three-space deltas. */
  roll: (dx: number, dz: number) => void;
}

export const BALL_RADIUS = 0.11;

export const createBallModel = (): BallModel => {
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(BALL_RADIUS, 28, 20),
    new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.55, metalness: 0.05 }),
  );
  group.add(mesh);
  const roll = (dx: number, dz: number): void => {
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-6) return;
    const axis = new THREE.Vector3(dz / dist, 0, -dx / dist);
    const q = new THREE.Quaternion().setFromAxisAngle(axis, dist / BALL_RADIUS);
    mesh.quaternion.premultiply(q);
  };
  return { group, roll };
};
