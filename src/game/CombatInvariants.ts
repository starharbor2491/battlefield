import type { Team, VehicleType } from './Config';
import { isNavalVehicle } from './Config.ts';

export const PLAYER_INCOMING_DAMAGE_SCALE = 0.1;
export const VEHICLE_EXIT_INVULN_SEC = 3.0;
export const VEHICLE_TOGGLE_COOLDOWN_SEC = 1.0;
export const PLAYER_MISSILE_SPEED_MPS = 500;
export const COYOTE_TIME_SEC = 0.12;
export const JUMP_BUFFER_SEC = 0.11;

export const VEHICLE_CAPS = Object.freeze({
  MAX_LIVE_JETS: 3,
  MAX_LIVE_HELIS: 3,
  MAX_LIVE_NAVAL: 8,
  HIGH_WATER_VEHICLES: 52,
  PAD_RESPAWN_SEC: 5.0,
  MAX_AI_AIR_PER_TEAM: 1,
  MAX_AI_SEA_PER_TEAM: 1,
});

export const JUPITER_THRESHOLDS = Object.freeze({
  SPACE_TRIGGER_ALT: 920,
  SPACE_RESET_ALT: 740,
  ENCOUNTER_ALT: 1950,
  ENCOUNTER_APPROACH: 0.52,
  VICTORY_ESCALATION_SEC: 14.0,
  VICTORY_ESCALATION_ALT: 1600,
});

export type JupiterPhase = 'dormant' | 'approaching' | 'wave1' | 'boss' | 'victory';

export interface SlabHitOut {
  t: number;
  nx: number;
  ny: number;
  nz: number;
}

/**
 * Authoritative incoming player damage rule (singleplayer Conquest vs AI/environment):
 * - Zero damage during hidden post-vehicle-exit invulnerability window
 * - 90% damage reduction (0.1x) on all enemy/environmental hits; never affects outgoing player damage
 */
export function computePlayerIncomingDamage(rawDamage: number, exitInvulnTimer: number): number {
  if (!Number.isFinite(rawDamage) || rawDamage <= 0) return 0;
  if (exitInvulnTimer > 0) return 0;
  return rawDamage * PLAYER_INCOMING_DAMAGE_SCALE;
}

/**
 * Authoritative incoming PvP damage rule for 1v1 P2P duels:
 * - Full 1.0x damage so human vs human duels stay lethal and crisp (no 0.1x bot damage sponge!)
 * - Still honors the 3s post-vehicle-exit invulnerability window
 */
export function computePvpIncomingDamage(rawDamage: number, exitInvulnTimer: number): number {
  if (!Number.isFinite(rawDamage) || rawDamage <= 0) return 0;
  if (exitInvulnTimer > 0) return 0;
  return rawDamage;
}

/**
 * Authoritative 3x vehicle HP boost when player enters a vehicle (idempotent: never double-multiplies on re-entry).
 */
export function computeVehicleEntryHp(
  baseMaxHp: number,
  currentHp: number,
  alreadyBoosted: boolean,
  isPlayer: boolean
): { hp: number; maxHp: number; boosted: boolean } {
  const safeBase = Math.max(1, baseMaxHp);
  const clampedHp = Number.isFinite(currentHp) ? Math.max(0, currentHp) : 0;
  const boostedMax = safeBase * 3;
  if (!isPlayer) {
    const cap = alreadyBoosted ? boostedMax : safeBase;
    return { hp: Math.min(cap, clampedHp), maxHp: cap, boosted: alreadyBoosted };
  }
  if (alreadyBoosted) {
    return { hp: Math.min(boostedMax, clampedHp), maxHp: boostedMax, boosted: true };
  }
  return { hp: Math.min(boostedMax, Math.round(clampedHp * 3)), maxHp: boostedMax, boosted: true };
}

export function isDomainAtCap(
  type: VehicleType,
  liveJets: number,
  liveHelis: number,
  liveNaval: number
): boolean {
  if (type === 'jet') return liveJets >= VEHICLE_CAPS.MAX_LIVE_JETS;
  if (type === 'helicopter') return liveHelis >= VEHICLE_CAPS.MAX_LIVE_HELIS;
  if (isNavalVehicle(type)) return liveNaval >= VEHICLE_CAPS.MAX_LIVE_NAVAL;
  return false;
}

export type RoadkillOutcome =
  | { kind: 'ignore' }
  | { kind: 'friendly_nudge' }
  | { kind: 'hit'; damage: number; lethal: boolean };

export function evaluateGroundRoadkill(
  vehicleType: VehicleType,
  speedMps: number,
  sameTeam: boolean,
  isSelfExitGrace: boolean
): RoadkillOutcome {
  if (
    vehicleType !== 'jeep' &&
    vehicleType !== 'tank' &&
    vehicleType !== 'drone_carrier' &&
    vehicleType !== 'icbm_carrier'
  ) {
    return { kind: 'ignore' };
  }
  if (!Number.isFinite(speedMps) || speedMps < 5.0) return { kind: 'ignore' };
  if (isSelfExitGrace) return { kind: 'ignore' };
  if (sameTeam) return { kind: 'friendly_nudge' };
  const lethal =
    speedMps >= 8.5 || vehicleType === 'tank' || vehicleType === 'drone_carrier' || vehicleType === 'icbm_carrier';
  const damage = lethal ? 165 : Math.round(55 + (speedMps - 5.0) * 18);
  return { kind: 'hit', damage, lethal };
}

/**
 * Finite 3D vertical interval overlap test — guarantees no hitbox or trigger volume ever extends vertically to ±infinity.
 */
export function isVerticalIntervalOverlap(
  aMinY: number,
  aMaxY: number,
  bMinY: number,
  bMaxY: number,
  margin = 0
): boolean {
  if (
    !Number.isFinite(aMinY) ||
    !Number.isFinite(aMaxY) ||
    !Number.isFinite(bMinY) ||
    !Number.isFinite(bMaxY)
  ) {
    return false;
  }
  return aMaxY + margin >= bMinY && aMinY - margin <= bMaxY;
}

export function shouldEnemyOrdnanceMiss(shooterTeam: Team, playerTeam: Team): boolean {
  return shooterTeam !== playerTeam;
}

export function shouldPlayerMissileSnapHit(distToTargetM: number, speedMps: number, dt: number): boolean {
  if (!Number.isFinite(distToTargetM) || distToTargetM < 0) return false;
  const stepDist = Math.max(0, speedMps) * Math.max(0, dt);
  return distToTargetM <= stepDist + 0.5;
}

export function segmentIntersectsAABBSlab(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  out: SlabHitOut
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;

  let tMin = 0;
  let tMax = 1;
  let hitAxis = -1;
  let hitSign = 1;

  const minX = cx - hx;
  const maxX = cx + hx;
  if (Math.abs(dx) < 1e-8) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ax) * inv;
    let t2 = (maxX - ax) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitAxis = 0;
      hitSign = s;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  const minY = cy - hy;
  const maxY = cy + hy;
  if (Math.abs(dy) < 1e-8) {
    if (ay < minY || ay > maxY) return false;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - ay) * inv;
    let t2 = (maxY - ay) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitAxis = 1;
      hitSign = s;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  const minZ = cz - hz;
  const maxZ = cz + hz;
  if (Math.abs(dz) < 1e-8) {
    if (az < minZ || az > maxZ) return false;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - az) * inv;
    let t2 = (maxZ - az) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitAxis = 2;
      hitSign = s;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  out.t = tMin;
  if (hitAxis === 0) {
    out.nx = hitSign;
    out.ny = 0;
    out.nz = 0;
  } else if (hitAxis === 1) {
    out.nx = 0;
    out.ny = hitSign;
    out.nz = 0;
  } else if (hitAxis === 2) {
    out.nx = 0;
    out.ny = 0;
    out.nz = hitSign;
  } else {
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-5) {
      out.nx = -dx / len;
      out.ny = -dy / len;
      out.nz = -dz / len;
    } else {
      out.nx = 0;
      out.ny = 1;
      out.nz = 0;
    }
  }
  return true;
}

export interface JupiterStateTransition {
  phase: JupiterPhase;
  shouldReset: boolean;
  shouldActivate: boolean;
  shouldSpawnWave: boolean;
  shouldSpawnBoss: boolean;
  shouldCelebrateVictory: boolean;
}

export function stepJupiterEncounterPhase(
  phase: JupiterPhase,
  altitudeY: number,
  approach: number,
  aliveKeis: number,
  playerAlive: boolean,
  victoryCooldown: number
): JupiterStateTransition {
  if (!Number.isFinite(altitudeY) || altitudeY < JUPITER_THRESHOLDS.SPACE_RESET_ALT) {
    return {
      phase: 'dormant',
      shouldReset: phase !== 'dormant',
      shouldActivate: false,
      shouldSpawnWave: false,
      shouldSpawnBoss: false,
      shouldCelebrateVictory: false,
    };
  }
  if (phase === 'dormant') {
    if (altitudeY >= JUPITER_THRESHOLDS.SPACE_TRIGGER_ALT) {
      return {
        phase: 'approaching',
        shouldReset: false,
        shouldActivate: true,
        shouldSpawnWave: false,
        shouldSpawnBoss: false,
        shouldCelebrateVictory: false,
      };
    }
    return {
      phase: 'dormant',
      shouldReset: false,
      shouldActivate: false,
      shouldSpawnWave: false,
      shouldSpawnBoss: false,
      shouldCelebrateVictory: false,
    };
  }
  if (phase === 'approaching') {
    if (
      playerAlive &&
      (approach >= JUPITER_THRESHOLDS.ENCOUNTER_APPROACH || altitudeY >= JUPITER_THRESHOLDS.ENCOUNTER_ALT)
    ) {
      return {
        phase: 'wave1',
        shouldReset: false,
        shouldActivate: false,
        shouldSpawnWave: true,
        shouldSpawnBoss: false,
        shouldCelebrateVictory: false,
      };
    }
  } else if (phase === 'wave1') {
    if (aliveKeis <= 0 && playerAlive) {
      return {
        phase: 'boss',
        shouldReset: false,
        shouldActivate: false,
        shouldSpawnWave: false,
        shouldSpawnBoss: true,
        shouldCelebrateVictory: false,
      };
    }
  } else if (phase === 'boss') {
    if (aliveKeis <= 0) {
      return {
        phase: 'victory',
        shouldReset: false,
        shouldActivate: false,
        shouldSpawnWave: false,
        shouldSpawnBoss: false,
        shouldCelebrateVictory: true,
      };
    }
  } else if (phase === 'victory') {
    if (victoryCooldown <= 0 && playerAlive && altitudeY >= JUPITER_THRESHOLDS.VICTORY_ESCALATION_ALT) {
      return {
        phase: 'wave1',
        shouldReset: false,
        shouldActivate: false,
        shouldSpawnWave: true,
        shouldSpawnBoss: false,
        shouldCelebrateVictory: false,
      };
    }
  }
  return {
    phase,
    shouldReset: false,
    shouldActivate: false,
    shouldSpawnWave: false,
    shouldSpawnBoss: false,
    shouldCelebrateVictory: false,
  };
}

export interface CoyoteJumpState {
  coyoteTimer: number;
  jumpBufferTimer: number;
  triggered: boolean;
}

/**
 * Pure coyote-time + jump-input-buffer evaluator:
 * - Leaving a ledge grants a 120ms coyote grace window during which pressing Space still executes a crisp ground jump.
 * - Pressing Space up to 110ms before touching down buffers the jump and fires on the exact landing frame.
 */
export function stepCoyoteJump(
  grounded: boolean,
  swimming: boolean,
  parachuting: boolean,
  jumpPressedEdge: boolean,
  prevCoyoteTimer: number,
  prevJumpBufferTimer: number,
  dt: number
): CoyoteJumpState {
  if (swimming || parachuting) {
    return { coyoteTimer: 0, jumpBufferTimer: 0, triggered: false };
  }
  let coyoteTimer = grounded ? COYOTE_TIME_SEC : Math.max(0, prevCoyoteTimer - dt);
  let jumpBufferTimer = jumpPressedEdge ? JUMP_BUFFER_SEC : Math.max(0, prevJumpBufferTimer - dt);
  if (jumpBufferTimer > 0 && coyoteTimer > 0) {
    return { coyoteTimer: 0, jumpBufferTimer: 0, triggered: true };
  }
  return { coyoteTimer, jumpBufferTimer, triggered: false };
}

export type ImpactFeedbackTier = 'headshot' | 'knife' | 'roadkill' | 'vehicle' | 'boss';

export interface ImpactFeedbackProfile {
  readonly hitstopSec: number;
  readonly impactFrameSec: number;
  readonly fovPunchDeg: number;
  readonly shake: number;
}

export const IMPACT_FEEDBACK_PROFILES: Readonly<Record<ImpactFeedbackTier, ImpactFeedbackProfile>> = Object.freeze({
  headshot: Object.freeze({ hitstopSec: 0.038, impactFrameSec: 0.055, fovPunchDeg: 1.5, shake: 0.14 }),
  knife: Object.freeze({ hitstopSec: 0.055, impactFrameSec: 0.068, fovPunchDeg: 2.2, shake: 0.24 }),
  roadkill: Object.freeze({ hitstopSec: 0.048, impactFrameSec: 0.062, fovPunchDeg: 1.8, shake: 0.22 }),
  vehicle: Object.freeze({ hitstopSec: 0.062, impactFrameSec: 0.075, fovPunchDeg: 2.4, shake: 0.30 }),
  boss: Object.freeze({ hitstopSec: 0.075, impactFrameSec: 0.095, fovPunchDeg: 3.0, shake: 0.42 }),
});

export const FPV_DRONE_LIMITS = Object.freeze({
  MIN_SPEED: 0,
  DEFAULT_SPEED: 105, // 378 km/h high-speed FPV cruise
  MAX_SPEED: 185, // 666 km/h full-throttle W boost!
  ACCEL_MPS2: 135,
  SPEED_RELAX_RATE: 1.8,
  MAX_PITCH_RAD: Math.PI * 100, // Unrestricted full 360° vertical loops — zero pitch lock!
  YAW_SENS: 0.0028,
  PITCH_SENS: 0.0024,
  KEY_TURN_RAD_S: 2.1,
  ATTITUDE_DAMP: 15,
  BANK_GAIN: 0.36,
  MAX_BANK_RAD: 0.58,
  BANK_DAMP: 7,
  LAUNCH_PHASE_SEC: 0.28,
  LAUNCH_CLIMB_MPS: 16.0,
  MAX_FLIGHT_SEC: 65,
  POST_DETONATION_HOLD_SEC: 2.8,
});

export interface Quat4 {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface Vec3Mut {
  x: number;
  y: number;
  z: number;
}

/** Multiplies two unit quaternions `a * b` into `out` and normalizes (Babylon.js LH-compatible Hamilton product). */
export function quatMulToRef(a: Quat4, b: Quat4, out: Quat4): Quat4 {
  const ax = a.x, ay = a.y, az = a.z, aw = a.w;
  const bx = b.x, by = b.y, bz = b.z, bw = b.w;
  let rx = aw * bx + ax * bw + ay * bz - az * by;
  let ry = aw * by - ax * bz + ay * bw + az * bx;
  let rz = aw * bz + ax * by - ay * bx + az * bw;
  let rw = aw * bw - ax * bx - ay * by - az * bz;
  const len = Math.hypot(rx, ry, rz, rw) || 1;
  out.x = rx / len;
  out.y = ry / len;
  out.z = rz / len;
  out.w = rw / len;
  return out;
}

/** Constructs an axis-angle quaternion into `out` (matches `Quaternion.RotationAxis`). */
export function quatFromAxisAngleToRef(ax: number, ay: number, az: number, angleRad: number, out: Quat4): Quat4 {
  const half = angleRad * 0.5;
  const s = Math.sin(half);
  const c = Math.cos(half);
  const len = Math.hypot(ax, ay, az) || 1;
  out.x = (ax / len) * s;
  out.y = (ay / len) * s;
  out.z = (az / len) * s;
  out.w = c;
  return out;
}

/** Rotates vector `(vx, vy, vz)` by unit quaternion `q` into `out` (matches Babylon.js `rotateByQuaternionToRef`). */
export function quatRotateVec3ToRef(q: Quat4, vx: number, vy: number, vz: number, out: Vec3Mut): Vec3Mut {
  const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out.x = vx + qw * tx + (qy * tz - qz * ty);
  out.y = vy + qw * ty + (qz * tx - qx * tz);
  out.z = vz + qw * tz + (qx * ty - qy * tx);
  return out;
}

export interface PlayerFpvKinematics {
  yaw: number;
  pitch: number;
  roll: number;
  aimYaw: number;
  aimPitch: number;
  speed: number;
}

export interface PlayerFpvQuatState {
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  speed: number;
  bankRoll: number;
}

export interface PlayerFpvSteerInput {
  dmx: number;
  dmy: number;
  keyTurn: number; // -1 (A/Left) .. +1 (D/Right)
  up: boolean; // W/Up
  down: boolean; // S/Down
  invY: number; // 1 normal, -1 inverted
}

/**
 * Pure UTG-style direct player FPV quadcopter flight kinematics (unrestricted pitch — ZERO vertical lock!):
 * - Mouse steers aimYaw & unclamped aimPitch (can continuously loop vertically past ±90° through inverted and back up!)
 * - Attitude smoothly tracks aim via exponential damping and banks into turns (±0.58 rad)
 * - W/S throttle linearly between 0 m/s (hover) and 185 m/s (666 km/h), relaxing to 105 m/s cruise when released
 */
export function stepPlayerFpvKinematics(
  state: PlayerFpvKinematics,
  input: PlayerFpvSteerInput,
  dt: number
): void {
  const safeDt = Math.max(1e-4, Math.min(0.1, Number.isFinite(dt) ? dt : 0.016));
  const dmx = Number.isFinite(input.dmx) ? input.dmx : 0;
  const dmy = Number.isFinite(input.dmy) ? input.dmy : 0;
  const keyTurn = Math.max(-1, Math.min(1, Number.isFinite(input.keyTurn) ? input.keyTurn : 0));
  const invY = input.invY < 0 ? -1 : 1;

  state.aimYaw += dmx * FPV_DRONE_LIMITS.YAW_SENS + keyTurn * FPV_DRONE_LIMITS.KEY_TURN_RAD_S * safeDt;
  // NO pitch clamp! Continuous vertical looking down/up loops freely past ±90° through inverted and back!
  state.aimPitch -= dmy * FPV_DRONE_LIMITS.PITCH_SENS * invY;

  const attAlpha = 1 - Math.exp(-FPV_DRONE_LIMITS.ATTITUDE_DAMP * safeDt);
  const turn = (state.aimYaw - state.yaw) * attAlpha;
  state.yaw += turn;
  state.pitch += (state.aimPitch - state.pitch) * attAlpha;

  if (input.up) {
    state.speed = Math.min(FPV_DRONE_LIMITS.MAX_SPEED, state.speed + FPV_DRONE_LIMITS.ACCEL_MPS2 * safeDt);
  } else if (input.down) {
    state.speed = Math.max(FPV_DRONE_LIMITS.MIN_SPEED, state.speed - FPV_DRONE_LIMITS.ACCEL_MPS2 * safeDt);
  } else {
    state.speed +=
      (FPV_DRONE_LIMITS.DEFAULT_SPEED - state.speed) * (1 - Math.exp(-FPV_DRONE_LIMITS.SPEED_RELAX_RATE * safeDt));
  }

  const bankTarget = Math.max(
    -FPV_DRONE_LIMITS.MAX_BANK_RAD,
    Math.min(FPV_DRONE_LIMITS.MAX_BANK_RAD, (-turn / safeDt) * FPV_DRONE_LIMITS.BANK_GAIN)
  );
  state.roll += (bankTarget - state.roll) * (1 - Math.exp(-FPV_DRONE_LIMITS.BANK_DAMP * safeDt));
}

const tmpQCur: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
const tmpQStep: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
const tmpQRes: Quat4 = { x: 0, y: 0, z: 0, w: 1 };

/**
 * Pure 3D Quaternion Acro FPV Drone flight step — ZERO gimbal lock, ZERO vertical pitch stop!
 * Looking continuously down (dmy > 0) rotates cleanly past -90° through inverted flight and back up!
 */
export function stepPlayerFpvQuaternion(
  state: PlayerFpvQuatState,
  input: PlayerFpvSteerInput,
  dt: number
): void {
  const safeDt = Math.max(1e-4, Math.min(0.1, Number.isFinite(dt) ? dt : 0.016));
  const dmx = Number.isFinite(input.dmx) ? input.dmx : 0;
  const dmy = Number.isFinite(input.dmy) ? input.dmy : 0;
  const keyTurn = Math.max(-1, Math.min(1, Number.isFinite(input.keyTurn) ? input.keyTurn : 0));
  const invY = input.invY < 0 ? -1 : 1;

  const dYaw = dmx * FPV_DRONE_LIMITS.YAW_SENS + keyTurn * FPV_DRONE_LIMITS.KEY_TURN_RAD_S * safeDt;
  // Positive X rotation in Babylon LH space pitches +Z nose DOWN (dmy > 0 looks down, continues through -90° -> inverted -> up!)
  const dPitch = dmy * FPV_DRONE_LIMITS.PITCH_SENS * invY;

  tmpQCur.x = state.qx;
  tmpQCur.y = state.qy;
  tmpQCur.z = state.qz;
  tmpQCur.w = state.qw;

  if (Math.abs(dYaw) > 1e-8) {
    quatFromAxisAngleToRef(0, 1, 0, dYaw, tmpQStep);
    quatMulToRef(tmpQCur, tmpQStep, tmpQRes);
    tmpQCur.x = tmpQRes.x;
    tmpQCur.y = tmpQRes.y;
    tmpQCur.z = tmpQRes.z;
    tmpQCur.w = tmpQRes.w;
  }
  if (Math.abs(dPitch) > 1e-8) {
    quatFromAxisAngleToRef(1, 0, 0, dPitch, tmpQStep);
    quatMulToRef(tmpQCur, tmpQStep, tmpQRes);
    tmpQCur.x = tmpQRes.x;
    tmpQCur.y = tmpQRes.y;
    tmpQCur.z = tmpQRes.z;
    tmpQCur.w = tmpQRes.w;
  }

  state.qx = tmpQCur.x;
  state.qy = tmpQCur.y;
  state.qz = tmpQCur.z;
  state.qw = tmpQCur.w;

  if (input.up) {
    state.speed = Math.min(FPV_DRONE_LIMITS.MAX_SPEED, state.speed + FPV_DRONE_LIMITS.ACCEL_MPS2 * safeDt);
  } else if (input.down) {
    state.speed = Math.max(FPV_DRONE_LIMITS.MIN_SPEED, state.speed - FPV_DRONE_LIMITS.ACCEL_MPS2 * safeDt);
  } else {
    state.speed +=
      (FPV_DRONE_LIMITS.DEFAULT_SPEED - state.speed) * (1 - Math.exp(-FPV_DRONE_LIMITS.SPEED_RELAX_RATE * safeDt));
  }

  const yawRate = dYaw / safeDt;
  const bankTarget = Math.max(
    -FPV_DRONE_LIMITS.MAX_BANK_RAD,
    Math.min(FPV_DRONE_LIMITS.MAX_BANK_RAD, -yawRate * FPV_DRONE_LIMITS.BANK_GAIN)
  );
  state.bankRoll += (bankTarget - state.bankRoll) * (1 - Math.exp(-FPV_DRONE_LIMITS.BANK_DAMP * safeDt));
}

export interface ZeroGSuitState {
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

export interface ZeroGSuitInput {
  dmx: number;
  dmy: number;
  invY: number;
  moveFwd: number; // -1..+1 (S/W)
  moveRight: number; // -1..+1 (A/D)
  moveUp: number; // -1..+1 (Ctrl/Space)
  rollInput: number; // -1..+1 (Q/E)
  boost: boolean; // Shift
}

export interface ZeroGChamberBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

const tmpZGFwd: Vec3Mut = { x: 0, y: 0, z: 1 };
const tmpZGRight: Vec3Mut = { x: 1, y: 0, z: 0 };
const tmpZGUp: Vec3Mut = { x: 0, y: 1, z: 0 };

/**
 * Pure 6-DOF Zero-G Space Suit Kinematics for the Jupiter 2011 *Odyssey 9* Spacecraft Interior:
 * - Unrestricted local-axis quaternion camera (ZERO pitch lock — pitch past ±90°, flip upside-down, roll freely with Q/E!)
 * - True 3D inertial RCS jetpack thrust along camera forward/right/up axes with smooth micro-damping & chamber AABB bounce
 */
export function stepZeroGSuitKinematics(
  state: ZeroGSuitState,
  input: ZeroGSuitInput,
  bounds: ZeroGChamberBounds | null,
  dt: number
): void {
  const safeDt = Math.max(1e-4, Math.min(0.1, Number.isFinite(dt) ? dt : 0.016));
  const dmx = Number.isFinite(input.dmx) ? input.dmx : 0;
  const dmy = Number.isFinite(input.dmy) ? input.dmy : 0;
  const invY = input.invY < 0 ? -1 : 1;
  const rollIn = Math.max(-1, Math.min(1, Number.isFinite(input.rollInput) ? input.rollInput : 0));

  tmpQCur.x = state.qx;
  tmpQCur.y = state.qy;
  tmpQCur.z = state.qz;
  tmpQCur.w = state.qw;

  const dYaw = dmx * 0.0024;
  const dPitch = dmy * 0.0024 * invY;
  const dRoll = -rollIn * 2.15 * safeDt;

  if (Math.abs(dYaw) > 1e-8) {
    quatFromAxisAngleToRef(0, 1, 0, dYaw, tmpQStep);
    quatMulToRef(tmpQCur, tmpQStep, tmpQRes);
    tmpQCur.x = tmpQRes.x; tmpQCur.y = tmpQRes.y; tmpQCur.z = tmpQRes.z; tmpQCur.w = tmpQRes.w;
  }
  if (Math.abs(dPitch) > 1e-8) {
    quatFromAxisAngleToRef(1, 0, 0, dPitch, tmpQStep);
    quatMulToRef(tmpQCur, tmpQStep, tmpQRes);
    tmpQCur.x = tmpQRes.x; tmpQCur.y = tmpQRes.y; tmpQCur.z = tmpQRes.z; tmpQCur.w = tmpQRes.w;
  }
  if (Math.abs(dRoll) > 1e-8) {
    quatFromAxisAngleToRef(0, 0, 1, dRoll, tmpQStep);
    quatMulToRef(tmpQCur, tmpQStep, tmpQRes);
    tmpQCur.x = tmpQRes.x; tmpQCur.y = tmpQRes.y; tmpQCur.z = tmpQRes.z; tmpQCur.w = tmpQRes.w;
  }

  state.qx = tmpQCur.x;
  state.qy = tmpQCur.y;
  state.qz = tmpQCur.z;
  state.qw = tmpQCur.w;

  // Derive 3D orthonormal suit thrust basis directly from unrestricted orientation quaternion
  quatRotateVec3ToRef(tmpQCur, 0, 0, 1, tmpZGFwd);
  quatRotateVec3ToRef(tmpQCur, 1, 0, 0, tmpZGRight);
  quatRotateVec3ToRef(tmpQCur, 0, 1, 0, tmpZGUp);

  const f = Math.max(-1, Math.min(1, Number.isFinite(input.moveFwd) ? input.moveFwd : 0));
  const r = Math.max(-1, Math.min(1, Number.isFinite(input.moveRight) ? input.moveRight : 0));
  const u = Math.max(-1, Math.min(1, Number.isFinite(input.moveUp) ? input.moveUp : 0));

  let ax = tmpZGFwd.x * f + tmpZGRight.x * r + tmpZGUp.x * u;
  let ay = tmpZGFwd.y * f + tmpZGRight.y * r + tmpZGUp.y * u;
  let az = tmpZGFwd.z * f + tmpZGRight.z * r + tmpZGUp.z * u;
  const aLen = Math.hypot(ax, ay, az);
  if (aLen > 1e-5) {
    const thrust = input.boost ? 42.0 : 24.0;
    ax = (ax / aLen) * thrust;
    ay = (ay / aLen) * thrust;
    az = (az / aLen) * thrust;
    state.vx += ax * safeDt;
    state.vy += ay * safeDt;
    state.vz += az * safeDt;
  }

  // Subtle inertial RCS stabilization drag (feels floaty & weightless while staying controllable in open space!)
  const damp = Math.exp(-(aLen > 1e-5 ? 1.05 : 0.62) * safeDt);
  state.vx *= damp;
  state.vy *= damp;
  state.vz *= damp;

  const maxSpd = input.boost ? 34.0 : 18.5;
  const spd = Math.hypot(state.vx, state.vy, state.vz);
  if (spd > maxSpd) {
    const s = maxSpd / spd;
    state.vx *= s;
    state.vy *= s;
    state.vz *= s;
  }

  state.px += state.vx * safeDt;
  state.py += state.vy * safeDt;
  state.pz += state.vz * safeDt;

  if (bounds) {
    if (state.px < bounds.minX) { state.px = bounds.minX; if (state.vx < 0) state.vx = -state.vx * 0.25; }
    else if (state.px > bounds.maxX) { state.px = bounds.maxX; if (state.vx > 0) state.vx = -state.vx * 0.25; }
    if (state.py < bounds.minY) { state.py = bounds.minY; if (state.vy < 0) state.vy = -state.vy * 0.25; }
    else if (state.py > bounds.maxY) { state.py = bounds.maxY; if (state.vy > 0) state.vy = -state.vy * 0.25; }
    if (state.pz < bounds.minZ) { state.pz = bounds.minZ; if (state.vz < 0) state.vz = -state.vz * 0.25; }
    else if (state.pz > bounds.maxZ) { state.pz = bounds.maxZ; if (state.vz > 0) state.vz = -state.vz * 0.25; }
  }
}

/** Enemy FPV drones and enemy FPV cluster bomblets always miss the player and deal strictly 0.1x damage. */
export const ENEMY_FPV_DAMAGE_SCALE = 0.1;

export function scaleFpvOrdnanceDamage(rawDamage: number, isEnemyFpv: boolean): number {
  const safe = Number.isFinite(rawDamage) ? Math.max(0, rawDamage) : 0;
  return isEnemyFpv ? safe * ENEMY_FPV_DAMAGE_SCALE : safe;
}

/**
 * Computes significant cinematic camera pull-back distance & elevation during post-detonation FPV hold-cam
 * so the player sees the entire massive FPV blast, shockwave, and plume instead of sitting inside smoke!
 */
export function computeFpvDetonationZoom(
  progress01: number,
  isCluster: boolean
): { backDist: number; liftY: number; fovDeg: number } {
  const t = Math.max(0, Math.min(1, Number.isFinite(progress01) ? progress01 : 0));
  const ease = 1 - Math.pow(1 - t, 2.4);
  const startBack = isCluster ? 34.0 : 28.0;
  const endBack = isCluster ? 94.0 : 74.0;
  const startLift = isCluster ? 18.0 : 14.5;
  const endLift = isCluster ? 48.0 : 38.0;
  return {
    backDist: startBack + (endBack - startBack) * ease,
    liftY: startLift + (endLift - startLift) * ease,
    fovDeg: 84 + 10 * ease,
  };
}

/** Returns normalized squared radial distance (< 1 means strictly inside the island's rotated ellipse). */
export function islandEllipseNormSq(
  x: number,
  z: number,
  islX: number,
  islZ: number,
  rx: number,
  rz: number,
  rot: number,
  marginScale = 1.0
): number {
  const dx = x - islX;
  const dz = z - islZ;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const lx = dx * c + dz * s;
  const lz = -dx * s + dz * c;
  const erx = Math.max(1, rx * marginScale);
  const erz = Math.max(1, rz * marginScale);
  const nx = lx / erx;
  const nz = lz / erz;
  return nx * nx + nz * nz;
}

/**
 * Pure structural-integrity solver: finds all intact voxels disconnected from ground layer (vy === 0)
 * via 6-connected face adjacency. Deterministic, fast, zero Babylon dependency.
 */
export function findUnsupportedVoxelIndices(
  cells: Uint8Array,
  nx: number,
  ny: number,
  nz: number,
  visitedScratch?: Uint8Array,
  queueScratch?: Int32Array
): number[] {
  const total = nx * ny * nz;
  const visited = visitedScratch && visitedScratch.length >= total ? visitedScratch : new Uint8Array(total);
  visited.fill(0, 0, total);
  const queue = queueScratch && queueScratch.length >= total ? queueScratch : new Int32Array(total);
  const strideZ = nx;
  const strideY = nx * nz;
  let qHead = 0;
  let qTail = 0;

  for (let z = 0; z < nz; z++) {
    const rowOff = z * strideZ;
    for (let x = 0; x < nx; x++) {
      const idx = rowOff + x;
      if (cells[idx] !== 0) {
        visited[idx] = 1;
        queue[qTail++] = idx;
      }
    }
  }

  while (qHead < qTail) {
    const idx = queue[qHead++];
    const y = Math.floor(idx / strideY);
    const rem = idx - y * strideY;
    const z = Math.floor(rem / strideZ);
    const x = rem - z * strideZ;

    if (x > 0) {
      const n = idx - 1;
      if (cells[n] !== 0 && visited[n] === 0) { visited[n] = 1; queue[qTail++] = n; }
    }
    if (x + 1 < nx) {
      const n = idx + 1;
      if (cells[n] !== 0 && visited[n] === 0) { visited[n] = 1; queue[qTail++] = n; }
    }
    if (z > 0) {
      const n = idx - strideZ;
      if (cells[n] !== 0 && visited[n] === 0) { visited[n] = 1; queue[qTail++] = n; }
    }
    if (z + 1 < nz) {
      const n = idx + strideZ;
      if (cells[n] !== 0 && visited[n] === 0) { visited[n] = 1; queue[qTail++] = n; }
    }
    if (y > 0) {
      const n = idx - strideY;
      if (cells[n] !== 0 && visited[n] === 0) { visited[n] = 1; queue[qTail++] = n; }
    }
    if (y + 1 < ny) {
      const n = idx + strideY;
      if (cells[n] !== 0 && visited[n] === 0) { visited[n] = 1; queue[qTail++] = n; }
    }
  }

  const detached: number[] = [];
  for (let i = 0; i < total; i++) {
    if (cells[i] !== 0 && visited[i] === 0) detached.push(i);
  }
  return detached;
}
