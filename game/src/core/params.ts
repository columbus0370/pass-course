/**
 * Tunable parameters. Values come from docs/requirements/02_game_design.md §7 (GD-P*)
 * and 03_level_ai.md §5.5 (AI tier table). All are provisional.
 */
export const TICK_HZ = 50; // TECH: fixed 50Hz simulation
export const DT = 1 / TICK_HZ;
export const AI_EVERY_TICKS = 5; // AI decisions at 10Hz

export const PITCH = { length: 105, width: 68 };
export const GOAL = { x: 105, y: 34 };

export const MOVE = {
  walk: 2.0,
  jog: 4.5,
  sprint: 7.0,
  accel: 7.0, // 0 -> sprint in ~1.0s (GD-P02)
  bodyTurnRate: (360 * Math.PI) / 180, // rad/s (GD-072)
};

/**
 * The human player's ground movement, modelled on first-person shooters: friction proportional to speed
 * (with a floor, so it really stops) and quick acceleration. Reference: CS2 stops in about 0.4s on
 * release and about 0.12s when the opposite direction is pressed.
 */
export const PLAYER_MOVE = {
  accel: 18, // m/s^2 along the stick direction
  friction: 9, // 1/s
  stopSpeed: 1.6, // m/s: friction never gets weaker than at this speed
  counterFriction: 3, // times friction while pushing against the current movement
};

export const BALL = {
  rollDecel: 2.5, // m/s^2 (GD-P12)
  groundSpeedMin: 8,
  groundSpeedMax: 25,
  arriveSpeed: 7, // target arrival speed for auto-strength passes (GD-102)
  controlRadius: 1.0, // reach for cutting / generic touches (GD-022)
  cutStepRadius: 3.0, // reach of the defender who won the cut roll, at the cut point
  receiveRadius: 2.0, // intended receiver of a pass takes a step to it (no miscontrol)
  looseCaptureRadius: 0.9,
  // The human player gets a wider reach so first-person receiving is not fiddly.
  playerControlRadius: 1.8,
  playerLooseCaptureRadius: 1.6,
  looseCaptureMaxSpeed: 5,
  dribbleOffset: 0.6,
};

export const PASS = {
  sigmaDeg: 1.5, // direction error base (GD-P13)
  safeLane: 0.8, // passes at or above this lane chance are never cut
  releaseTicks: 12, // 0.25s kick motion (GD-027)
};

export const CUT = {
  reachRadius: 1.0,
  defenderSpeed: 7.0,
  k: 8.0, // sigmoid slope. GD-P15 says 4.0; 8.0 after prototype tuning (a defender 0.3s late cuts ~8%, not ~23%)
  sampleDt: 0.05,
};

export type AiTier = 'easy' | 'normal' | 'hard';

/** AI tier table (03_level_ai.md §5.5, PM ruling D-12). */
export const TIERS: Record<AiTier, { reaction: number; speedMul: number; pressTrigger: number }> = {
  easy: { reaction: 0.45, speedMul: 0.9, pressTrigger: 0.5 },
  normal: { reaction: 0.3, speedMul: 1.0, pressTrigger: 0.8 },
  hard: { reaction: 0.18, speedMul: 1.05, pressTrigger: 1.0 },
};

export const TACKLE = {
  range: 1.2, // danger zone (GD-P18)
  baseWin: 0.55, // (GD-P19)
  intervalTicks: 40, // one attempt per 0.8s while in range
};

export const SCAN = {
  awayDeg: 60, // GD-051
  dwellSec: 0.15,
  returnSec: 1.0,
  returnWithinDeg: 30,
  seenHalfAngleDeg: 30, // "seen" = within ±30° of gaze for 0.15s (D-08)
  fovHalfDeg: 45, // horizontal FOV 90° (UX-102)
  ghostSec: 2.0, // memory of last-seen position (D-07)
};

export const SHOT = {
  speed: 23, // m/s, flat drive (GD-120: simple shoot)
  sigmaDeg: 1.0, // direction error base, scaled by pressure and distance like passes
  windupTicks: 12, // same 0.25s kick motion as passes (GD-027)
};

/** Keeper and blocks. The keeper covers `reach` plus `speed` for every second after `reaction`. */
export const KEEPER = { x: 103.8, reaction: 0.3, speed: 3.0, reach: 0.9, blockRadius: 0.45, blockMargin: 0.4 };

/** Feint: a sharp change of direction at speed wrong-foots a close opponent. */
export const FEINT = { minAngleDeg: 50, minSpeed: 2.5, sampleTicks: 12, range: 3.2, stunTicks: 35, cooldownTicks: 60 };

export const EAGLE = { ticks: 75, timeScale: 0.5, scanGain: 25, endBeforeArrivalSec: 0.6 };

export const REQUEST = {
  cooldownTicks: 75, // 1.5s (GD-P08)
  activeTicks: 75,
  answerMinLane: 0.8, // D-20 says 0.7; 0.8 = PASS.safeLane, so an answered call always gets through
};
