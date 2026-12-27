import type { Rng } from './rng';
import type { Vec } from './vec';
import type { AiTier } from './params';

export type Side = 'ally' | 'enemy';
export type Role = 'GK' | 'CB' | 'SB' | 'DM' | 'IH' | 'WG' | 'CF';

/** Situation data (schema follows docs/requirements/05_tech.md §7, subset for the prototype). */
export interface SituationUnit {
  id: string;
  side: Side;
  role: Role;
  number: number;
  pos: Vec;
  facing_deg: number;
  ai_profile: string;
  speed_rating?: number;
}

export interface Zone {
  x_min: number;
  x_max: number;
  y_min: number;
  y_max: number;
}

/** 'easy' = beginner assist (zone and pass odds shown, slow motion on the receive). */
export type Assist = 'easy' | 'normal';

export interface Variation {
  assist: Assist;
  /** Enemy id -> teammate id whose lane from the player that enemy closes. */
  blocks: Record<string, string>;
  /** The teammate deliberately left open (pass stages). */
  open: string | null;
  /** How far the keeper stands off-centre (m). */
  keeperBias: number;
}

export interface Situation {
  schema_version: number;
  id: string;
  version: number;
  title: string;
  goal_text: string;
  /** Message shown on clear. */
  clear_text?: string;
  /** 1-5 stars (LV list). */
  difficulty?: number;
  seed: number;
  ai_tier: AiTier;
  pitch_area: Zone;
  rules: { offside: boolean; shoot_enabled: boolean };
  player_unit: { unit_id: string; role: Role };
  start_state: 'off_ball' | 'on_ball';
  time_limit_sec: number;
  units: SituationUnit[];
  ball: { owner: string | null; pos: Vec };
  clear_conditions: { type: 'receive_in_zone'; zone: Zone; body: 'open' | 'semi' | 'any'; then?: 'pass' | 'goal' };
  /** Never varied (tutorial). */
  fixed?: boolean;
  /** Filled in by varySituation(). */
  variation?: Variation;
  answers?: { best?: { receive_pos?: Vec } };
}

export interface Unit {
  id: string;
  side: Side;
  role: Role;
  number: number;
  isPlayer: boolean;
  aiProfile: string;
  speedRating: number;
  pos: Vec;
  vel: Vec;
  /** Body direction (rad). For the human player this follows the gaze. */
  facing: number;
  home: Vec;
  /** AI movement target. */
  target: Vec;
  /** Desired speed toward target. */
  targetSpeed: number;
  tackleCooldown: number;
  /** Ticks until this unit may touch a loose ball again (after losing it, etc.). */
  touchLock: number;
  /** Ticks this unit is wrong-footed by a feint (barely moves, cannot tackle). */
  stun: number;
}

export interface PassInfo {
  from: string;
  to: string;
  releaseTick: number;
  /** Enemy chosen (by seeded roll) to cut this pass, or null if the pass gets through. */
  cutter: string | null;
  cutPoint: Vec | null;
  /** Where the passer aimed (lead point). */
  aim?: Vec;
  /** Lane success probability at release, for logging/evaluation. */
  pLane: number;
  /** Offside status of the receiver at release (GD-080). */
  receiverOffside: boolean;
}

export type Status = 'playing' | 'clear' | 'fail';
export type FailReason = 'lost' | 'out_of_play' | 'offside' | 'time_up' | 'missed_shot' | 'saved' | 'blocked';

export interface GameEvent {
  tick: number;
  kind: string;
  text: string;
  /** Unit the event is about ('spot' events). */
  unit?: string;
}

/** Per-tick input of the human player. */
export interface PlayerInput {
  /** Move vector in pitch coordinates, length 0..1. */
  move: Vec;
  sprint: boolean;
  /** Gaze direction (rad) in pitch coordinates. */
  gaze: number;
  request: boolean;
  /** Unit id to pass to (only meaningful while holding the ball). */
  passTo: string | null;
  /** Shoot at goal (only in shoot_enabled situations, direction = gaze). */
  shoot: boolean;
  /** Trigger Eagle Eye (needs a full gauge, off the ball only). */
  eagle?: boolean;
}

export interface ScanTracker {
  /** 'idle' | 'away' (looking away from the ball) */
  phase: 'idle' | 'away';
  awayTicks: number;
  sinceAwayTicks: number;
  counted: boolean;
  total: number;
  /** The current look away found someone not seen for 1s+ (only such scans charge the gauge). */
  fresh: boolean;
  /** Tick of each completed scan. */
  ticks: number[];
}

export interface World {
  situation: Situation;
  tick: number;
  rng: Rng;
  units: Unit[];
  playerId: string;
  ball: {
    pos: Vec;
    vel: Vec;
    owner: string | null;
    pass: PassInfo | null;
    kickWindup: number;
    pendingPass: string | null;
    /** A shot is being wound up (released when kickWindup reaches 0). */
    pendingShot: boolean;
    /** True while a shot is in flight. */
    shot: boolean;
    shotFrom: string | null;
    /** Gaze direction captured when the shot was triggered. */
    shotDir: number;
    /** Point on the goal line the shot was aimed at. */
    shotAim: Vec | null;
    shotTick: number;
    /** Keeper's position across the goal when the shot left the foot. */
    keeperY: number;
  };
  /** Ticks the current owner has held the ball. */
  holdTicks: number;
  status: Status;
  failReason: FailReason | null;
  events: GameEvent[];
  requestActive: number;
  requestCooldown: number;
  /** Ally AI answer to a request is delayed to look natural (D-20: within 0.5s). */
  pendingAnswerTicks: number;
  scan: ScanTracker;
  /** Per-unit: dwell ticks inside the ±30° "seen" cone, last tick seen, last visible position. */
  seen: Record<string, { dwell: number; lastSeenTick: number; lastVisibleTick: number; lastVisiblePos: Vec }>;
  /** Body orientation class at the moment the player last received the ball. */
  lastReceiveBody: 'open' | 'semi' | 'closed' | null;
  /** Step 1 done: the player received the ball in the zone with the required body shape. Step 2 is a completed pass, or a goal when clear_conditions.then is 'goal'. */
  receivedOk: boolean;
  /** Teammate who last passed to the player: giving it straight back does not finish a pass stage. */
  lastFeeder: string | null;
  /** Eagle Eye: gauge 0-100 and remaining ticks of game time (0 = off). */
  gauge: number;
  eagleTicks: number;
  /** Feint detection: movement direction a moment ago. */
  feint: { dir: number | null; sampleTick: number; cooldown: number };
  lastSpotTick: number;
}
