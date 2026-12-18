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
  if (vehicleType !== 'jeep' && vehicleType !== 'tank' && vehicleType !== 'drone_carrier') return { kind: 'ignore' };
  if (!Number.isFinite(speedMps) || speedMps < 5.0) return { kind: 'ignore' };
  if (isSelfExitGrace) return { kind: 'ignore' };
  if (sameTeam) return { kind: 'friendly_nudge' };
  const lethal = speedMps >= 8.5 || vehicleType === 'tank' || vehicleType === 'drone_carrier';
  const damage = lethal ? 165 : Math.round(55 + (speedMps - 5.0) * 18);
  return { kind: 'hit', damage, lethal };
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
  MAX_PITCH_RAD: 1.15,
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
  POST_DETONATION_HOLD_SEC: 1.75,
});

export interface PlayerFpvKinematics {
  yaw: number;
  pitch: number;
  roll: number;
  aimYaw: number;
  aimPitch: number;
  speed: number;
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
 * Pure UTG-style direct player FPV quadcopter flight kinematics:
 * - Mouse steers aimYaw & aimPitch (±1.15 rad) with A/D direct yaw turn assist
 * - Attitude smoothly tracks aim via exponential damping (k=14) and banks into turns (±0.5 rad)
 * - W/S throttle linearly between 0 m/s (hover) and 48 m/s (173 km/h), relaxing to 32 m/s cruise when released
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
  state.aimPitch = Math.max(
    -FPV_DRONE_LIMITS.MAX_PITCH_RAD,
    Math.min(FPV_DRONE_LIMITS.MAX_PITCH_RAD, state.aimPitch - dmy * FPV_DRONE_LIMITS.PITCH_SENS * invY)
  );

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


