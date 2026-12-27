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

export type Kit = 'ally' | 'enemy' | 'keeper';

export const KITS: Record<Kit, KitColors> = {
  ally: { shirt: 0x2456c8, trim: 0xffffff, shorts: 0xf2f3f5, socks: 0x2456c8 },
  enemy: { shirt: 0xd8362a, trim: 0xffffff, shorts: 0x23262b, socks: 0xd8362a },
  keeper: { shirt: 0xe8b21e, trim: 0x111111, shorts: 0x111111, socks: 0xe8b21e },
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

/** Length of a full two-step cycle (m): short when walking, long when sprinting. */
export const strideLength = (speed: number): number => 0.9 + 0.37 * speed;

/** Leg swing that makes the planted foot cover the ground it should, so feet do not skate (leg ~0.9 m). */
const legSwing = (speed: number): number => Math.min(0.72, Math.asin(Math.min(1, strideLength(speed) / 3.6))) * THREE.MathUtils.clamp(speed / 0.8, 0, 1);

export type PoseAction = 'none' | 'windup' | 'kick' | 'receive';

export interface PoseState {
  /** Sim speed (m/s). Drives the walk/run gait blend. */
  speed: number;
  /** Run-cycle phase (radians), advanced by the caller with distance. */
  phase: number;
  /** Seconds, for idle breathing and other time-based details. */
  time: number;
  /** Body roll into a turn (radians, local X axis). */
  bank: number;
  /** Head yaw relative to the body (radians) — scanning, looking around. */
  headYaw: number;
  /** Head pitch (radians, negative looks down at the ball). */
  headPitch: number;
  action: PoseAction;
  /** Action progress 0..1. For 'receive' during an incoming pass it is proximity. */
  actionT: number;
  /** 0..1 cushion dip right after trapping the ball. */
  dip: number;
}

export interface PlayerModel {
  group: THREE.Group;
  setPose: (p: PoseState) => void;
}

const easeOut = (t: number): number => 1 - Math.pow(1 - t, 3);
const lerp = THREE.MathUtils.lerp;

export const createPlayerModel = (side: Kit, number: number, seed: number): PlayerModel => {
  const kit = KITS[side];
  const skin = lambert(SKIN_TONES[seed % SKIN_TONES.length]);
  const hair = lambert(HAIR_COLORS[(seed >> 2) % HAIR_COLORS.length]);
  const shirtSide = lambert(kit.shirt);
  const shortsMat = lambert(kit.shorts);
  const socksMat = lambert(kit.socks);
  const bootMat = lambert(0x17181c);

  const group = new THREE.Group();
  // Inner group carries bob, lean and bank so the outer group stays a pure
  // position + facing transform driven by the scene.
  const inner = new THREE.Group();
  group.add(inner);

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
    inner.add(hip);
    return { hip, knee };
  };
  const legL = makeLeg(1);
  const legR = makeLeg(-1);

  // --- shorts block over the hips
  const shorts = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.3, 0.4), shortsMat);
  shorts.position.y = 0.82;
  inner.add(shorts);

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
  inner.add(torso);
  // Shoulders soften the box silhouette.
  for (const zSide of [1, -1]) {
    const sh = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), shirtSide);
    sh.position.set(0, 1.47, zSide * 0.24);
    inner.add(sh);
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
    inner.add(shoulder);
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
  inner.add(head);

  const setPose = (p: PoseState): void => {
    const run = THREE.MathUtils.clamp(p.speed / 5.5, 0, 1);
    const swing = legSwing(p.speed);
    const s = Math.sin(p.phase);
    const c = Math.sin(p.phase + Math.PI);

    // Base gait.
    let hipL = s * swing;
    let hipR = c * swing;
    let kneeL = -Math.max(0, Math.sin(p.phase - 0.7)) * run * 0.95 - 0.04;
    let kneeR = -Math.max(0, Math.sin(p.phase + Math.PI - 0.7)) * run * 0.95 - 0.04;
    let swArmL = c * swing * 0.75;
    let swArmR = s * swing * 0.75;
    let abd = 0.06; // arms hang almost straight at rest
    let pitch = -run * 0.07;
    let headPitch = p.headPitch;

    // Actions take over the right (kicking) leg and plant the left leg.
    const t = THREE.MathUtils.clamp(p.actionT, 0, 1);
    if (p.action === 'windup') {
      const e = easeOut(t);
      hipR = lerp(hipR, -0.85, e);
      kneeR = lerp(kneeR, -0.95, e);
      hipL = lerp(hipL, 0.02, e);
      kneeL = lerp(kneeL, -0.05, e);
      pitch += 0.07 * e;
      abd = lerp(abd, 0.38, e);
      headPitch = lerp(headPitch, -0.3, e);
    } else if (p.action === 'kick') {
      if (t < 0.35) {
        const e = easeOut(t / 0.35);
        hipR = lerp(-0.85, 1.18, e);
        kneeR = lerp(-0.95, -0.04, e);
      } else {
        const d = 1 - (t - 0.35) / 0.65;
        hipR = lerp(hipR, 0.92, d);
        kneeR = lerp(kneeR, -0.18, d);
      }
      hipL = lerp(hipL, 0.02, 0.85);
      kneeL = lerp(kneeL, -0.05, 0.85);
      swArmL = lerp(swArmL, -0.55, 0.7);
      swArmR = lerp(swArmR, 0.5, 0.7);
      pitch += 0.1 * (1 - t);
      abd = lerp(abd, 0.42, 0.8);
      headPitch = lerp(headPitch, -0.22, 0.8);
    } else if (p.action === 'receive') {
      hipR = lerp(hipR, 0.68, t);
      kneeR = lerp(kneeR, -0.55, t);
      hipL = lerp(hipL, 0.02, t * 0.8);
      kneeL = lerp(kneeL, -0.05, t * 0.8);
      abd = lerp(abd, 0.34, t);
      headPitch = lerp(headPitch, -0.3, t);
    }

    legL.hip.rotation.z = hipL;
    legR.hip.rotation.z = hipR;
    legL.knee.rotation.z = kneeL;
    legR.knee.rotation.z = kneeR;
    armL.shoulder.rotation.z = swArmL;
    armR.shoulder.rotation.z = swArmR;
    armL.shoulder.rotation.x = abd;
    armR.shoulder.rotation.x = -abd;
    armL.elbow.rotation.z = -0.5 - run * 0.25;
    armR.elbow.rotation.z = -0.5 - run * 0.25;

    // Whole-body: bob while running, cushion dip after a trap, turn bank, lean.
    const bob = Math.abs(Math.cos(p.phase)) * 0.035 * run;
    inner.position.y = bob - p.dip * 0.05;
    inner.rotation.z = pitch;
    inner.rotation.x = p.bank;
    head.rotation.y = p.headYaw;
    head.rotation.z = headPitch;
    const breath = p.speed < 0.2 && p.action === 'none' ? Math.sin(p.time * 2) * 0.006 : 0;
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
