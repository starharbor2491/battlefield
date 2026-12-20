import {
  Color3,
  FreeCamera,
  Material,
  Mesh,
  MeshBuilder,
  Quaternion,
  Ray,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexData,
} from './babylon';
import { AISystem } from './AISystem';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  computeFpvDetonationZoom,
  computePlayerIncomingDamage,
  computePvpIncomingDamage,
  computeVehicleEntryHp,
  FPV_DRONE_LIMITS,
  Quat4,
  quatFromAxisAngleToRef,
  quatMulToRef,
  quatRotateVec3ToRef,
  stepCoyoteJump,
  stepZeroGSuitKinematics,
  VEHICLE_EXIT_INVULN_SEC,
  VEHICLE_TOGGLE_COOLDOWN_SEC,
  ZeroGChamberBounds,
  ZeroGSuitInput,
  ZeroGSuitState,
} from './CombatInvariants';
import {
  CLASSES,
  ClassId,
  CombatantStats,
  DeathRecapInfo,
  GADGET_DEFS,
  GameSettings,
  HQ_SPAWNS,
  JET_CEILING_LIMIT,
  JET_CEILING_START,
  MAP_HALF,
  PlayerLoadout,
  Team,
  VehicleType,
  WEAPONS,
  WeaponDef,
  getAltitudeGravityScale,
  getDefaultLoadout,
  isAirVehicle,
  isNavalVehicle,
  stepZenoBorderCoord,
  stepZenoCeiling,
  wrapAnglePi,
} from './Config';
import { CircleResolveResult, DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VehicleInstance, VehicleSystem } from './VehicleSystem';
import { VFXSystem } from './VFXSystem';
import { ViewModelSystem } from './ViewModelSystem';
import {
  HitTargetSoldier,
  HitTargetVehicle,
  PlayerFpvControlInput,
  PlayerFpvTelemetry,
  WeaponBallistics,
} from './WeaponBallistics';

export interface DeployedFieldGadget {
  id: string;
  kind: 'medkit' | 'ammo' | 'beacon';
  mesh: TransformNode;
  position: Vector3;
  age: number;
  maxAge: number;
  pulseTimer: number;
}

interface WeaponSlotState {
  def: WeaponDef;
  mag: number;
  reserve: number;
}

/**
 * Complete Skill-Based Battlefield Player Controller:
 * - Bulletproof click-to-lock pointer lock + drag-look fallback + MacBook Trackpad [V] ADS toggle
 * - Scroll-wheel continuous optical magnification in Sniper (3x–16x), LMG (1.8x–6x), Javelin CLU (2x–6x), Vehicle 1P optics & 3P chase
 * - Full Loadout Customization (any primary, any launcher: RPG-7, Bazooka, Stinger, Javelin, and any field gadget)
 * - Momentum-preserving aircraft bailout/ejection, optional [SPACE] deploy/cut parachute & realistic fall damage
 * - Authentic Stinger AA & Javelin Top-Attack IR target lock-on seeker with audio tones & 3D screen lock brackets
 * - Zeno's Paradox asymptotic map border slowdown & enemy vehicle capture/hijacking!
 */
const FPV_MAX_PITCH = 1.568; // ~89.84° straight up & straight down in FPV (avoids exact ±PI/2 gimbal singularity)

export class PlayerController {
  public stats: CombatantStats = {
    id: 'player',
    name: 'YOU [ALPHA-1]',
    team: 'US',
    classId: 'assault',
    isPlayer: true,
    kills: 0,
    deaths: 0,
    captures: 0,
    score: 0,
    alive: false,
  };

  public position = new Vector3(-150, 6, -150);
  public velocity = Vector3.Zero();
  public yaw = Math.PI * 0.25;
  public pitch = 0;
  public hp = 100;
  public maxHp = 100;
  public alive = false;

  public currentVehicle: VehicleInstance | null = null;
  public isAds = false;
  public isAdsToggled = false;
  public isCrouching = false;
  public isSprinting = false;
  public isSwimming = false;
  public isParachuting = false;
  public isHoldingBreath = false;
  public freefallAltitude = 0;
  public freefallSpeedKmh = 0;
  public pointerLocked = false;
  public scopeZoom = 6.0;
  public vehicleOpticZoom = 2.0;
  public vehicleChaseDist = 1.0;
  public borderSlowFactor = 1.0;
  public ceilingSlowFactor = 1.0;
  public vehicleToggleCooldown = 0;
  public isFreeLooking = false;
  public canAcceptInput: () => boolean = () => true;

  // Universal Military 8–14 µm LWIR FLIR Thermal State (ALL vehicles, 3rd person, scopes, infantry & FPV drones!)
  public fpvThermalOn = false;
  public infantryThermalOn = false;
  public thermalPolarity: 'whot' | 'bhot' = 'whot';

  // Jupiter 2011 Odyssey 9 Zero-G EVA Space Suit Mode (unrestricted 6-DOF, zero camera pitch lock!)
  public inZeroGShip = false;
  public onRequestExitZeroGShip?: () => void;
  public zeroGSuitState: ZeroGSuitState = {
    px: 0,
    py: 4201.0,
    pz: -28.0,
    vx: 0,
    vy: 0,
    vz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
  };
  private zeroGBounds: ZeroGChamberBounds | null = null;
  private zeroGMouseDx = 0;
  private zeroGMouseDy = 0;
  private readonly tmpZeroGQuat = new Quaternion();
  private readonly tmpZeroGInput: ZeroGSuitInput = {
    dmx: 0,
    dmy: 0,
    invY: 1,
    moveFwd: 0,
    moveRight: 0,
    moveUp: 0,
    rollInput: 0,
    boost: false,
  };

  public activeLoadout: PlayerLoadout = getDefaultLoadout('assault');
  public slots: WeaponSlotState[] = [];
  public activeSlot = 0; // 0 = Primary, 1 = Secondary, 2 = Launcher (when equipped!)
  public grenades = 2;
  public gadgetCharges = 3;
  public gadgetCooldown = 0;
  public isReloading = false;
  public reloadTimer = 0;
  public fireCooldown = 0;
  public currentSpread = 0.02;

  // Live Stinger AA & Javelin Top-Attack IR Seeker Lock-On State
  public lockState: 'none' | 'seeking' | 'locking' | 'locked' = 'none';
  public lockProgress = 0; // 0..1
  public lockTargetVehicleId: string | null = null;
  public lockTargetName = '';
  public lockTargetDist = 0;
  public lockTargetPos = new Vector3();

  public suppression = 0;
  public damageFlash = 0;
  public lastDamageAngle = 0;
  public lastDamageTimer = 0;
  public readonly damageIndicators: { worldYaw: number; timer: number; maxTimer: number }[] = [
    { worldYaw: 0, timer: 0, maxTimer: 1.2 },
    { worldYaw: 0, timer: 0, maxTimer: 1.2 },
    { worldYaw: 0, timer: 0, maxTimer: 1.2 },
    { worldYaw: 0, timer: 0, maxTimer: 1.2 },
  ];
  public screenShake = 0;
  public outOfCombatTimer = 0;
  public airstrikeReady = false;
  private airstrikeScoreThreshold = 300;

  public deployedGadgets: DeployedFieldGadget[] = [];

  private keys = new Set<string>();
  private mouseLeft = false;
  private mouseRight = false;
  private mouseLeftQueued = false;
  private mouseRightQueued = false;
  private semiAutoLock = false;
  public grounded = true;
  public coyoteTimer = 0;
  public jumpBufferTimer = 0;
  private jumpPressedEdge = false;
  public coyoteJumpCount = 0;
  public bufferedJumpCount = 0;
  private fovPunchDeg = 0;
  public hitstopCount = 0;
  private exitGraceVehicleId: string | null = null;
  private exitVehicleGraceTimer = 0;
  private vehicleExitInvulnTimer = 0;
  private knifeCooldown = 0;
  public resolveMeleeTargets?: () => HitTargetSoldier[];
  private tmpMeleeHit: { t: number; destructibleId: string | null } = { t: -1, destructibleId: null };
  private shakeClock = 0;
  private eyeHeight = 1.68;
  private recoilPitchAccum = 0;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private hasLastMouse = false;
  private pointerLockAcquiredAt = 0;
  private dropInitialLockWarp = false;
  private readonly gadgetMasterCache: Partial<Record<'medkit' | 'ammo' | 'beacon', Mesh[]>> = {};

  // UTG-style 360° vehicle camera, Alt free-look orbit & cyclic/roll deltas
  private vehCamYaw = 0;
  private vehCamPitch = 0.04;
  private orbitYaw = 0;
  private orbitPitch = 0;
  private flightPitchDelta = 0;
  private flightRollDelta = 0;
  private vehFollowPivot = new Vector3();
  private vehCamInit = false;
  private navalCamCeilSmooth = 40;
  public freefallRoll = 0;
  public airLockHeld = false;
  private prevMouseRightInAir = false;

  // UTG-style direct player FPV drone steering & post-detonation hold-cam state (unrestricted 3D quaternion!)
  public isFpvDroneActive = false;
  public fpvThirdPerson = true;
  public fpvHoldCamTimer = 0;
  public fpvHoldCamIsCluster = false;
  public fpvDroneTelemetry: PlayerFpvTelemetry | null = null;
  private fpvChaseDist = 1.0;
  private fpvMouseDx = 0;
  private fpvMouseDy = 0;
  public fpvFreeLookYaw = 0;
  public fpvFreeLookPitch = 0;
  private readonly fpvOrbitQuat: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
  private readonly tmpOrbitStep: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
  private readonly tmpOrbitRes: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
  private readonly tmpOrbitVec = { x: 0, y: 0, z: 1 };
  private readonly tmpOrbitUp = { x: 0, y: 1, z: 0 };
  private fpvLastHandoverSeq = 0;
  private fpvLaunchGraceTimer = 0;
  private fpvDetonateQueued = false;
  private fpvAbortQueued = false;
  private fpvLastDetonationSeq = 0;
  private readonly fpvHoldPos = new Vector3();
  private readonly fpvHoldLookAt = new Vector3();
  private readonly fpvDetImpactPos = new Vector3();
  private readonly fpvDetBackDir = new Vector3(0, 0, -1);
  private readonly tmpFpvQuat = new Quaternion();
  private readonly tmpFpvInput: PlayerFpvControlInput = {
    dmx: 0,
    dmy: 0,
    keyTurn: 0,
    up: false,
    down: false,
    detonate: false,
    abort: false,
    invY: 1,
  };

  // Zero-GC cached hit target, ray, collision & scratch vectors for 60–240 FPS hot loops
  private cachedHitTarget!: HitTargetSoldier;
  private tmpColRes: CircleResolveResult = { x: 0, z: 0, hit: false, normalX: 0, normalZ: 0 };
  private readonly tmpWalkSurf = { y: 0, onBridge: false };
  private readonly tmpEjectQuat = new Quaternion();
  private readonly tmpEjectUp = new Vector3();
  private readonly tmpEjectFwd = new Vector3();
  private tmpNorm = new Vector3();
  private tmpCamDir = new Vector3();
  private tmpCamUp = new Vector3();
  private tmpCamRight = new Vector3();
  private tmpCamTarget = new Vector3();
  private tmpCamPos = new Vector3();
  private tmpCamPivot = new Vector3();
  private tmpAimEnd = new Vector3();
  private tmpAimTarget = new Vector3();
  private tmpFireOrigin = new Vector3();
  private tmpSplashPos = new Vector3();
  private tmpCamQuat = new Quaternion();
  private readonly tmpRay = new Ray(Vector3.Zero(), Vector3.Forward(), 1);
  private readonly listenerAbort = new AbortController();
  private readonly gadgetLedMats: Partial<Record<'medkit' | 'ammo' | 'beacon', StandardMaterial>> = {};
  private readonly gadgetBoxMats: Partial<Record<'medkit' | 'ammo' | 'beacon', StandardMaterial>> = {};

  public onScoreEvent?: (label: string, points: number, isKill?: boolean) => void;
  public onBanner?: (kicker: string, title: string, alert?: boolean) => void;
  public onPlayerDied?: (recap: DeathRecapInfo) => void;
  public onCallAirstrike?: (targetPos: Vector3) => boolean;
  public onDetonateC4?: () => number;
  public onLocalFire?: (
    origin: Vector3,
    dir: Vector3,
    wpnId: string,
    vehType?: VehicleType,
    isSec?: boolean
  ) => void;
  public resolveRemoteAttacker?: () => { name: string; team: Team; hp: number; maxHp: number; pos: Vector3 | null; inVehicle: boolean };

  public setTeam(team: Team, name?: string): void {
    this.stats.team = team;
    this.stats.name = name ?? (team === 'US' ? 'YOU (US)' : 'YOU (RU)');
    if (this.cachedHitTarget) this.cachedHitTarget.team = team;
  }

  /** Applies authoritative incoming damage from a 1v1 P2P rival over WebRTC! */
  public applyRemoteDamage(
    damage: number,
    weaponName: string,
    headshot: boolean,
    distM: number,
    attackerPos: Vector3,
    killerName: string,
    killerTeam: Team,
    killerHp: number
  ): void {
    if (!this.alive) return;
    const pvpDamage = computePvpIncomingDamage(damage, this.vehicleExitInvulnTimer);
    if (pvpDamage <= 0) return;
    if (this.currentVehicle && this.currentVehicle.alive) {
      this.damageFlash = 0.55;
      this.addScreenShake(0.32);
      this.vehicles.applyDirectDamage(this.currentVehicle, pvpDamage, 'remote_peer', weaponName);
      return;
    }
    this.hp -= pvpDamage;
    this.damageFlash = 0.85;
    this.outOfCombatTimer = 0;
    this.addScreenShake(headshot ? 0.42 : 0.28);
    const toAtt = attackerPos.subtract(this.position);
    const incomingYaw = Math.atan2(toAtt.x, toAtt.z);
    this.lastDamageAngle = incomingYaw - this.yaw;
    this.lastDamageTimer = 1.2;
    this.pushDamageDirection(incomingYaw);

    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.stats.alive = false;
      this.stats.deaths++;
      this.forceLeaveVehicle();
      this.clearZeroGState();
      this.clearInputs();
      this.viewModel.setVisible(false);
      this.releasePointerLock();
      this.onPlayerDied?.({
        killerName,
        killerTeam,
        weaponName,
        distanceMeters: Math.round(distM),
        killerHp: Math.max(0, Math.round(killerHp)),
        killerMaxHp: 100,
        headshot,
        isVehicleKill: false,
        isSelfKill: false,
        killerPos: attackerPos.clone(),
      });
    }
  }

  public get armedC4Count(): number {
    return this.ballistics.getPlayerC4Count();
  }

  private pushDamageDirection(incomingWorldYaw: number): void {
    // Reuse an existing slot pointing within 28 deg, otherwise pick the slot with smallest remaining timer
    let bestIdx = 0;
    let lowestTimer = Infinity;
    for (let i = 0; i < this.damageIndicators.length; i++) {
      const slot = this.damageIndicators[i];
      if (slot.timer > 0 && Math.abs(wrapAnglePi(slot.worldYaw - incomingWorldYaw)) < 0.48) {
        slot.worldYaw = incomingWorldYaw;
        slot.timer = slot.maxTimer;
        return;
      }
      if (slot.timer < lowestTimer) {
        lowestTimer = slot.timer;
        bestIdx = i;
      }
    }
    this.damageIndicators[bestIdx].worldYaw = incomingWorldYaw;
    this.damageIndicators[bestIdx].timer = this.damageIndicators[bestIdx].maxTimer;
  }

  public clearDamageIndicators(): void {
    this.damageFlash = 0;
    this.suppression = 0;
    this.lastDamageTimer = 0;
    this.screenShake = 0;
    for (let i = 0; i < this.damageIndicators.length; i++) {
      this.damageIndicators[i].timer = 0;
    }
  }

  constructor(
    private scene: Scene,
    public camera: FreeCamera,
    private canvas: HTMLCanvasElement,
    private settings: GameSettings,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vehicles: VehicleSystem,
    private ai: AISystem,
    private ballistics: WeaponBallistics,
    private viewModel: ViewModelSystem,
    private vfx: VFXSystem,
    private audio: AudioManager
  ) {
    this.cachedHitTarget = {
      id: 'player',
      team: this.stats.team,
      position: this.position,
      radius: 0.55,
      height: 1.82,
      alive: false,
      isPlayer: true,
      onHit: (damage, hs, attackerId, weaponName, hitDir) => {
        if (!this.alive) return;
        const reducedDamage = computePlayerIncomingDamage(damage, this.vehicleExitInvulnTimer);
        if (reducedDamage <= 0) return;
        this.hp -= reducedDamage;
        this.damageFlash = 0.85;
        this.outOfCombatTimer = 0;
        this.addScreenShake(0.28);

        const incomingYaw = Math.atan2(-hitDir.x, -hitDir.z);
        this.lastDamageAngle = incomingYaw - this.yaw;
        this.lastDamageTimer = 1.2;
        this.pushDamageDirection(incomingYaw);

        if (this.hp <= 0) {
          this.hp = 0;
          this.alive = false;
          this.stats.alive = false;
          this.stats.deaths++;
          this.forceLeaveVehicle();
          this.clearZeroGState();
          this.clearInputs();
          this.viewModel.setVisible(false);
          this.releasePointerLock();
          if (attackerId === 'player') {
            this.onPlayerDied?.({
              killerName: this.stats.name,
              killerTeam: this.stats.team,
              weaponName,
              distanceMeters: 0,
              killerHp: 0,
              killerMaxHp: 100,
              headshot: false,
              isVehicleKill: false,
              isSelfKill: true,
              killerPos: null,
            });
          } else if (attackerId === 'remote_peer' && this.resolveRemoteAttacker) {
            const r = this.resolveRemoteAttacker();
            const distM = r.pos ? Math.round(Vector3.Distance(this.position, r.pos)) : 0;
            this.onPlayerDied?.({
              killerName: r.name,
              killerTeam: r.team,
              weaponName,
              distanceMeters: distM,
              killerHp: Math.max(0, Math.round(r.hp)),
              killerMaxHp: r.maxHp,
              headshot: hs,
              isVehicleKill: r.inVehicle,
              isSelfKill: false,
              killerPos: r.pos,
            });
          } else {
            const bot = this.ai.bots.find((b) => b.id === attackerId);
            const isKei = attackerId.startsWith('kei_');
            const kPos = bot ? bot.position.clone() : null;
            const distM = kPos ? Math.round(Vector3.Distance(this.position, kPos)) : 0;
            const fallbackEnemy: Team = this.stats.team === 'US' ? 'RU' : 'US';
            this.onPlayerDied?.({
              killerName: bot ? bot.stats.name : isKei ? 'JOVIAN KEI ENTITY' : 'ENEMY FORCES',
              killerTeam: bot ? bot.stats.team : fallbackEnemy,
              weaponName,
              distanceMeters: distM,
              killerHp: bot ? Math.max(0, Math.round(bot.hp)) : 100,
              killerMaxHp: bot ? Math.round(bot.maxHp) : 100,
              headshot: hs,
              isVehicleKill: Boolean(bot?.vehicle),
              isSelfKill: false,
              killerPos: isKei ? null : kPos,
            });
          }
        }
      },
    };
    this.bindInputs();
  }

  /** Cleanly exits Zero-G space station mode and restores Earth Euler camera control. */
  public clearZeroGState(): void {
    this.inZeroGShip = false;
    this.zeroGBounds = null;
    this.zeroGMouseDx = 0;
    this.zeroGMouseDy = 0;
    (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
    this.camera.upVector.set(0, 1, 0);
  }

  /** Aborts any active player-steered FPV drone or post-impact hold-cam and restores normal vehicle camera. */
  public abortFpvLink(): void {
    this.ballistics.abortPlayerFpvDrone();
    this.isFpvDroneActive = false;
    this.fpvHoldCamTimer = 0;
    this.fpvDroneTelemetry = null;
    this.fpvMouseDx = 0;
    this.fpvMouseDy = 0;
    this.fpvFreeLookYaw = 0;
    this.fpvFreeLookPitch = 0;
    this.fpvLaunchGraceTimer = 0;
    this.fpvDetonateQueued = false;
    this.fpvAbortQueued = false;
  }

  /** Enters direct UTG-style FPV drone piloting immediately after launching a player-controlled drone. */
  public activatePlayerFpvLink(): void {
    const t = this.ballistics.getPlayerFpvTelemetry();
    if (!t) return;
    this.isFpvDroneActive = true;
    this.fpvDroneTelemetry = t;
    this.fpvLaunchGraceTimer = FPV_DRONE_LIMITS.LAUNCH_PHASE_SEC;
    this.fpvMouseDx = 0;
    this.fpvMouseDy = 0;
    this.fpvFreeLookYaw = 0;
    this.fpvFreeLookPitch = 0;
    this.fpvOrbitQuat.x = 0;
    this.fpvOrbitQuat.y = 0;
    this.fpvOrbitQuat.z = 0;
    this.fpvOrbitQuat.w = 1;
    this.fpvLastHandoverSeq = t.handoverSeq;
    this.ballistics.setPlayerFpvMeshVisible(this.fpvThirdPerson || this.isFreeLooking);
    this.syncCameraTransformImmediate();
  }

  /** Returns true whenever authentic 8–14 µm LWIR FLIR thermal vision is engaged (scope, 3P, infantry, or FPV drone). */
  public isThermalActive(): boolean {
    if (this.isFpvDroneActive) return this.fpvThermalOn;
    if (this.currentVehicle) return Boolean(this.currentVehicle.isThermalOptic);
    return this.infantryThermalOn;
  }

  /** Programmatically enables/disables thermal vision + optional WHOT/BHOT polarity across scope, 3P, infantry & FPV. */
  public setThermalOptic(on: boolean, polarity?: 'whot' | 'bhot', forceFirstPerson = false): void {
    if (polarity) this.thermalPolarity = polarity;
    if (this.isFpvDroneActive) {
      this.fpvThermalOn = on;
      return;
    }
    if (!this.currentVehicle) {
      this.infantryThermalOn = on;
      return;
    }
    if (on) {
      if (forceFirstPerson) {
        this.currentVehicle.isFirstPersonCam = true;
        if (this.vehicleOpticZoom < 1.2) this.vehicleOpticZoom = 2.0;
      }
      this.currentVehicle.isThermalOptic = true;
    } else {
      this.currentVehicle.isThermalOptic = false;
    }
    this.syncCameraTransformImmediate();
  }

  /** Toggles authentic military FLIR polarity between White-Hot (WHOT) and Black-Hot (BHOT). */
  public toggleThermalPolarity(): void {
    this.thermalPolarity = this.thermalPolarity === 'whot' ? 'bhot' : 'whot';
    this.audio.playSpotChirp();
  }

  /** Transitions player out of aircraft into an EVA Space Suit inside *Odyssey 9* (zero-G, ZERO camera pitch lock!). */
  public enterZeroGShip(spawnPos: Vector3, bounds: ZeroGChamberBounds): void {
    this.forceLeaveVehicle();
    this.inZeroGShip = true;
    this.zeroGBounds = bounds;
    this.alive = true;
    this.stats.alive = true;
    this.hp = this.maxHp;
    this.isCrouching = false;
    this.isSprinting = false;
    this.isSwimming = false;
    this.isParachuting = false;
    this.isAds = false;
    this.isAdsToggled = false;
    this.freefallAltitude = 0;
    this.freefallSpeedKmh = 0;
    this.freefallRoll = 0;
    this.zeroGMouseDx = 0;
    this.zeroGMouseDy = 0;

    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s.def.category !== 'melee') {
        s.mag = s.def.magSize;
        s.reserve = Math.max(s.reserve, s.def.reserveAmmo);
      }
    }

    this.zeroGSuitState.px = spawnPos.x;
    this.zeroGSuitState.py = spawnPos.y;
    this.zeroGSuitState.pz = spawnPos.z;
    this.zeroGSuitState.vx = 0;
    this.zeroGSuitState.vy = 0;
    this.zeroGSuitState.vz = 0;
    this.zeroGSuitState.qx = 0;
    this.zeroGSuitState.qy = 0;
    this.zeroGSuitState.qz = 0;
    this.zeroGSuitState.qw = 1;
    this.tmpZeroGQuat.set(0, 0, 0, 1);

    this.position.set(spawnPos.x, spawnPos.y - 1.5, spawnPos.z);
    this.velocity.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.viewModel.setVisible(true);
    this.syncCameraTransformImmediate();
  }

  /** Exits *Odyssey 9* via Escape Pod back into Earth's atmosphere with parachute deployed. */
  public exitZeroGShip(returnPos: Vector3): void {
    this.inZeroGShip = false;
    this.zeroGBounds = null;
    this.zeroGMouseDx = 0;
    this.zeroGMouseDy = 0;
    (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
    this.camera.upVector.set(0, 1, 0);
    this.position.copyFrom(returnPos);
    this.velocity.set(0, -4.5, 0);
    this.yaw = 0;
    this.pitch = 0.12;
    this.grounded = false;
    this.isParachuting = true;
    this.viewModel.setVisible(true);
    this.syncCameraTransformImmediate();
  }

  /** Injects synthetic mouse delta into Zero-G Space Suit camera for deterministic testing of unrestricted vertical pitch. */
  public injectZeroGInput(dmx: number, dmy: number): void {
    this.zeroGMouseDx += dmx;
    this.zeroGMouseDy += dmy;
  }

  /** Toggles between 3P 360° Chase Camera (real quadcopter visible) and 1P Nose FPV Goggles. */
  public setFpvThirdPerson(on: boolean): void {
    this.fpvThirdPerson = on;
    if (this.isFpvDroneActive) {
      this.ballistics.setPlayerFpvMeshVisible(this.fpvThirdPerson || this.isFreeLooking);
      this.syncCameraTransformImmediate();
    }
  }

  /** Sets 360° FPV free-look orbit angles directly for deterministic verification & camera staging. */
  public setFpvFreeLook(yaw: number, pitch: number, active: boolean): void {
    if (active) this.keys.add('AltLeft');
    else this.keys.delete('AltLeft');
    this.isFreeLooking = active;
    this.fpvFreeLookYaw = wrapAnglePi(yaw);
    this.fpvFreeLookPitch = pitch;
    quatFromAxisAngleToRef(0, 1, 0, this.fpvFreeLookYaw, this.fpvOrbitQuat);
    quatFromAxisAngleToRef(1, 0, 0, this.fpvFreeLookPitch, this.tmpOrbitStep);
    quatMulToRef(this.fpvOrbitQuat, this.tmpOrbitStep, this.fpvOrbitQuat);
    if (this.isFpvDroneActive) {
      this.ballistics.setPlayerFpvMeshVisible(this.fpvThirdPerson || this.isFreeLooking);
      this.syncCameraTransformImmediate();
    }
  }

  /** Injects synthetic mouse/throttle/detonate/abort input into active player FPV drone for deterministic testing. */
  public injectFpvSteerInput(dmx: number, dmy: number, detonate = false, abort = false): void {
    this.fpvMouseDx += dmx;
    this.fpvMouseDy += dmy;
    if (detonate) this.fpvDetonateQueued = true;
    if (abort) this.fpvAbortQueued = true;
  }

  /** Cleanly vacates any occupied vehicle so driverId, 1P/FLIR flags, quaternion camera, and engine audio never leak on death/redeploy/menu! */
  public forceLeaveVehicle(): void {
    this.abortFpvLink();
    this.fpvThermalOn = false;
    if (!this.currentVehicle) return;
    const v = this.currentVehicle;
    if (v.driverId === 'player') {
      v.driverId = null;
    }
    v.isFirstPersonCam = false;
    v.isThermalOptic = false;
    this.currentVehicle = null;
    this.isFreeLooking = false;
    this.vehCamInit = false;
    this.flightPitchDelta = 0;
    this.flightRollDelta = 0;
    this.freefallRoll = 0;
    this.airLockHeld = false;
    this.prevMouseRightInAir = false;
    this.clearMissileLock();
    (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
    this.camera.upVector.set(0, 1, 0);
    this.audio.updateVehicleEngine('none', 0);
    this.audio.updateDriftAudio(0, 'road');
  }

  /** Clears all latched keyboard/mouse states so pauses, alt-tabs, or deaths NEVER leave stuck inputs! */
  public clearInputs(): void {
    this.keys.clear();
    this.mouseLeft = false;
    this.mouseRight = false;
    this.mouseLeftQueued = false;
    this.mouseRightQueued = false;
    this.airLockHeld = false;
    this.prevMouseRightInAir = false;
    this.semiAutoLock = false;
    this.isAdsToggled = false;
    this.isAds = false;
    this.isSprinting = false;
    this.isHoldingBreath = false;
    this.isFreeLooking = false;
    this.flightPitchDelta = 0;
    this.flightRollDelta = 0;
    this.fpvMouseDx = 0;
    this.fpvMouseDy = 0;
    this.zeroGMouseDx = 0;
    this.zeroGMouseDy = 0;
    this.fpvDetonateQueued = false;
    this.fpvAbortQueued = false;
    this.hasLastMouse = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.jumpPressedEdge = false;
    this.fovPunchDeg = 0;
  }

  public triggerImpactPunch(hitstopSec: number, fovPunchDeg: number, shake: number): void {
    if (!this.alive) return;
    this.viewModel.triggerHitstop(hitstopSec);
    this.fovPunchDeg = Math.max(this.fovPunchDeg, Math.min(4.0, fovPunchDeg));
    this.addScreenShake(shake);
    this.hitstopCount++;
  }

  public queueJumpPress(): void {
    if (!this.alive || this.currentVehicle) return;
    if (this.isSwimming) {
      const pierClimb = this.terrain.getNearPierClimbPoint(this.position.x, this.position.z);
      if (pierClimb) {
        this.position.set(pierClimb.x, pierClimb.y, pierClimb.z);
        this.velocity.set(0, 0, 0);
        this.isSwimming = false;
        this.grounded = true;
        this.isCrouching = false;
        this.audio.playWaterSplash(0);
      } else {
        this.velocity.y = 4.8;
      }
      return;
    }
    if (!this.grounded && this.coyoteTimer <= 0) {
      const groundBelow = this.terrain.getWalkableY(this.position.x, this.position.y, this.position.z);
      const altAbove = this.position.y - Math.max(this.terrain.waterLevel, groundBelow);
      if (this.isParachuting || altAbove > 3.2 || (altAbove > 2.0 && this.velocity.y < -10.5)) {
        this.isParachuting = !this.isParachuting;
        this.jumpBufferTimer = 0;
        this.jumpPressedEdge = false;
        if (this.isParachuting) {
          this.velocity.y = Math.max(this.velocity.y, -5.5);
          this.addScreenShake(0.18);
          this.audio.playParachuteDeploy();
        }
        return;
      }
    }
    this.jumpPressedEdge = true;
  }

  /** Adjusts continuous optical zoom inside scopes/vehicle 1P sights, OR 3P chase camera distance! */
  public adjustScrollZoom(deltaY: number): void {
    const clamped = Math.max(-240, Math.min(240, deltaY));
    if (Math.abs(clamped) < 0.01) return;
    const zoomMul = Math.exp(-clamped * 0.0022);

    if (this.isFpvDroneActive) {
      if (this.fpvThirdPerson || this.isFreeLooking) {
        const distMul = Math.exp(clamped * 0.0018);
        this.fpvChaseDist = Math.max(0.55, Math.min(2.2, this.fpvChaseDist * distMul));
      }
      return;
    }

    if (!this.currentVehicle) {
      const def = this.getActiveWeapon();
      if (this.isAds && def.isScoped) {
        const minZ = def.scopeMinZoom ?? 1.8;
        const maxZ = def.scopeMaxZoom ?? 16.0;
        this.scopeZoom = Math.max(minZ, Math.min(maxZ, this.scopeZoom * zoomMul));
      }
      return;
    }

    if (this.currentVehicle.isFirstPersonCam && !this.isFreeLooking) {
      const vt = this.currentVehicle.type;
      const minZ =
        vt === 'tank' || vt === 'drone_carrier' || vt === 'icbm_carrier'
          ? 1.5
          : vt === 'warship' || vt === 'drone_mothership' || vt === 'submarine'
          ? 1.2
          : 1.0;
      const maxZ =
        vt === 'tank' || vt === 'drone_carrier' || vt === 'icbm_carrier'
          ? 10.0
          : vt === 'warship' || vt === 'drone_mothership' || vt === 'submarine'
          ? 8.0
          : 6.0;
      this.vehicleOpticZoom = Math.max(minZ, Math.min(maxZ, this.vehicleOpticZoom * zoomMul));
    } else {
      const distMul = Math.exp(clamped * 0.0018);
      this.vehicleChaseDist = Math.max(0.65, Math.min(1.65, this.vehicleChaseDist * distMul));
    }
  }

  public setDebugAds(on: boolean): void {
    this.mouseRight = on;
    this.isAds = on;
  }

  public dispose(): void {
    this.listenerAbort.abort();
    this.clearInputs();
    this.releasePointerLock();
  }

  private bindInputs(): void {
    const { signal } = this.listenerAbort;
    window.addEventListener('keydown', (e) => {
      if (!this.alive || !this.canAcceptInput()) return;

      // Prevent browser scrolling/menu-bar stealing during active vehicle flight, zero-G EVA, & Alt 360° free-look
      if (
        e.code === 'AltLeft' ||
        e.code === 'AltRight' ||
        ((this.currentVehicle || this.inZeroGShip) &&
          (e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'Space'))
      ) {
        e.preventDefault();
      }

      // Engage UTG-style 360° Alt Free-Look Orbit around any vehicle or FPV drone without disturbing attitude!
      if ((e.code === 'AltLeft' || e.code === 'AltRight') && this.currentVehicle && !this.isFreeLooking) {
        if (this.isFpvDroneActive) {
          this.fpvMouseDx = 0;
          this.fpvMouseDy = 0;
        } else {
          this.orbitYaw = this.vehCamYaw;
          this.orbitPitch = this.vehCamPitch;
          this.flightPitchDelta = 0;
          this.flightRollDelta = 0;
        }
        this.isFreeLooking = true;
      }

      this.keys.add(e.code);

      // Keyboard zoom fallback (= / ] zoom in, - / [ zoom out) for players without a scroll wheel
      if (e.code === 'Equal' || e.code === 'BracketRight') {
        if (this.fpvHoldCamTimer <= 0) this.adjustScrollZoom(-110);
        return;
      } else if (e.code === 'Minus' || e.code === 'BracketLeft') {
        if (this.fpvHoldCamTimer <= 0) this.adjustScrollZoom(110);
        return;
      }

      // Guard ALL one-shot toggle/action keys against OS key auto-repeat!
      if (e.repeat) return;

      if (this.isFpvDroneActive || this.fpvHoldCamTimer > 0) {
        if (e.code === 'KeyC' && this.isFpvDroneActive) {
          this.setFpvThirdPerson(!this.fpvThirdPerson);
        } else if (e.code === 'KeyT' && this.isFpvDroneActive) {
          this.fpvThermalOn = !this.fpvThermalOn;
          this.audio.playSpotChirp();
        } else if (e.code === 'KeyY' && this.isFpvDroneActive && this.fpvThermalOn) {
          this.toggleThermalPolarity();
        } else if (e.code === 'KeyE') {
          this.fpvAbortQueued = true;
        } else if (e.code === 'Space') {
          this.fpvDetonateQueued = true;
        }
        return;
      }

      if (this.inZeroGShip && e.code === 'KeyB') {
        this.onRequestExitZeroGShip?.();
        return;
      }

      if (e.code === 'Digit1') this.switchSlot(0);
      else if (e.code === 'Digit2') this.switchSlot(1);
      else if (e.code === 'Digit3') {
        const lIdx = this.slots.findIndex((s) => s.def.category === 'launcher');
        if (lIdx >= 0) this.switchSlot(lIdx);
        else this.useClassGadget();
      } else if (e.code === 'Digit4') {
        this.useClassGadget();
      } else if (e.code === 'Digit6' || e.code === 'KeyK') {
        this.equipKnife();
      } else if (e.code === 'KeyR' && !this.currentVehicle) this.startReload();
      else if (e.code === 'KeyG') this.throwFragGrenade();
      else if (e.code === 'KeyQ' && !this.inZeroGShip) this.trySpotTarget();
      else if (e.code === 'KeyE' && !this.inZeroGShip) this.tryToggleVehicle();
      else if (e.code === 'KeyV' && !this.currentVehicle) {
        this.isAdsToggled = !this.isAdsToggled;
      } else if (e.code === 'KeyC') {
        if (this.currentVehicle) {
          this.currentVehicle.isFirstPersonCam = !this.currentVehicle.isFirstPersonCam;
          if (!this.currentVehicle.isFirstPersonCam) {
            // Preserve isThermalOptic when switching between 1P scope and 3rd person!
            const isAir = isAirVehicle(this.currentVehicle.type);
            if (!isAir) {
              this.vehCamPitch = Math.max(-0.68, Math.min(0.62, this.vehCamPitch));
            }
          } else {
            const vt = this.currentVehicle.type;
            this.vehicleOpticZoom =
              vt === 'tank' ||
              vt === 'drone_carrier' ||
              vt === 'icbm_carrier' ||
              vt === 'warship' ||
              vt === 'drone_mothership' ||
              vt === 'submarine'
                ? 2.0
                : vt === 'jeep' || vt === 'patrol_boat'
                ? 1.4
                : 1.25;
          }
        } else if (!this.isSwimming && !this.inZeroGShip) {
          this.isCrouching = !this.isCrouching;
        }
      } else if ((e.code === 'ControlLeft' || e.code === 'ControlRight') && !this.currentVehicle && !this.inZeroGShip) {
        if (!this.isSwimming) {
          this.isCrouching = !this.isCrouching;
        }
      } else if (e.code === 'KeyT') {
        // Universal Military 8–14 µm LWIR Thermal Vision works seamlessly in 3rd person, 1P scopes, and infantry!
        if (this.currentVehicle) {
          this.currentVehicle.isThermalOptic = !this.currentVehicle.isThermalOptic;
        } else {
          this.infantryThermalOn = !this.infantryThermalOn;
        }
        this.audio.playSpotChirp();
      } else if (e.code === 'KeyY' && this.isThermalActive()) {
        this.toggleThermalPolarity();
      } else if (e.code === 'KeyF' && !this.currentVehicle) {
        if (this.ballistics.c4Packs.length > 0) {
          this.detonateC4();
        } else {
          this.performKnifeAttack(false, true);
        }
      } else if (e.code === 'KeyX' && this.currentVehicle) {
        this.vehicles.triggerCountermeasure(this.currentVehicle);
      } else if (e.code === 'KeyH' && this.currentVehicle?.type === 'helicopter') {
        this.currentVehicle.hoverAssist = !this.currentVehicle.hoverAssist;
      } else if (e.code === 'Digit5') {
        if (this.airstrikeReady) this.triggerAirstrike();
        else this.equipKnife();
      } else if (e.code === 'Space') {
        if (!this.currentVehicle && !this.inZeroGShip) {
          this.queueJumpPress();
        }
      }
    }, { signal });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'AltLeft' || e.code === 'AltRight') {
        this.isFreeLooking = Boolean(this.currentVehicle && (this.keys.has('AltLeft') || this.keys.has('AltRight')));
      }
    }, { signal });

    const isInteractiveUi = (target: EventTarget | null): boolean => {
      if (this.pointerLocked) return false;
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(
          'button, input, select, textarea, a, label, #main-menu, #deploy-screen, #pause-menu, #gameover-screen, #scoreboard, #loading-screen, #p2p-lobby-modal, #death-overlay'
        )
      );
    };

    // Smooth Mouse Wheel & Trackpad Two-Finger Scroll Zoom in Scopes, Vehicle 1P Optics & 3P Chase Camera!
    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.alive || !this.canAcceptInput() || e.ctrlKey || e.metaKey) return;
        if (isInteractiveUi(e.target)) return;
        e.preventDefault();
        this.adjustScrollZoom(e.deltaY);
      },
      { passive: false, signal }
    );

    let lastFireDownTs = -1;
    let lastFireDownBtn = -1;

    const handleFireDown = (e: MouseEvent | PointerEvent) => {
      if (!this.alive || !this.canAcceptInput()) return;
      if (isInteractiveUi(e.target)) return;

      const btn = e.button;
      const now = e.timeStamp || performance.now();
      const isDuplicatePairedEvent = now - lastFireDownTs < 35 && btn === lastFireDownBtn;
      lastFireDownTs = now;
      lastFireDownBtn = btn;

      this.audio.unlock();
      if (!this.pointerLocked) {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.hasLastMouse = true;
      }

      // Latch trigger state BEFORE requesting pointer lock so first click fires instantaneously in BOTH infantry & vehicles!
      if (btn === 0) {
        this.mouseLeft = true;
        this.mouseLeftQueued = true;
      } else if (btn === 2) {
        this.mouseRight = true;
        this.mouseRightQueued = true;
        if (
          !isDuplicatePairedEvent &&
          !this.currentVehicle &&
          this.activeLoadout.gadgetId === 'c4' &&
          this.ballistics.c4Packs.length > 0 &&
          this.keys.has('ShiftLeft')
        ) {
          this.detonateC4();
        }
      }

      if (!this.pointerLocked && 'pointerId' in e && typeof this.canvas.setPointerCapture === 'function') {
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore if element/pointer cannot be captured
        }
      }

      if (!this.pointerLocked && !isDuplicatePairedEvent) {
        this.requestPointerLock();
      }
    };

    const handleFireUp = (e: MouseEvent | PointerEvent) => {
      if (e.button === 0 && (e.buttons & 1) === 0) {
        this.mouseLeft = false;
        this.semiAutoLock = false;
      } else if (e.button === 2 && (e.buttons & 2) === 0) {
        this.mouseRight = false;
      }
    };

    // Capture-phase window listeners for BOTH pointerdown and mousedown guarantee clicks ALWAYS fire
    // across macOS Trackpad, Magic Mouse, Safari, Chrome, Arc, and Firefox (in guns & every vehicle)!
    window.addEventListener('pointerdown', handleFireDown, { capture: true, signal });
    window.addEventListener('mousedown', handleFireDown, { capture: true, signal });
    window.addEventListener('pointerup', handleFireUp, { capture: true, signal });
    window.addEventListener('mouseup', handleFireUp, { capture: true, signal });
    window.addEventListener(
      'pointercancel',
      () => {
        this.mouseLeft = false;
        this.mouseRight = false;
        this.semiAutoLock = false;
      },
      { capture: true, signal }
    );

    window.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });

    window.addEventListener('mousemove', (e) => {
      if (!this.alive || !this.canAcceptInput()) return;

      // Symmetric button self-healing: catches dropped down events AND dropped outside-viewport mouseup events!
      if ((e.buttons & 1) !== 0 && !this.mouseLeft && !isInteractiveUi(e.target)) {
        this.mouseLeft = true;
        this.mouseLeftQueued = true;
      } else if ((e.buttons & 1) === 0 && this.mouseLeft) {
        this.mouseLeft = false;
        this.semiAutoLock = false;
      }
      if ((e.buttons & 2) !== 0 && !this.mouseRight && !isInteractiveUi(e.target)) {
        this.mouseRight = true;
        this.mouseRightQueued = true;
      } else if ((e.buttons & 2) === 0 && this.mouseRight) {
        this.mouseRight = false;
      }

      let rawDx = 0;
      let rawDy = 0;
      if (this.pointerLocked) {
        // Strictly trust relative pointer-lock deltas (movementX/Y)! Never fall back to clientX - lastMouseX
        // while locked, because browsers re-center or anchor clientX/Y with movementX=0/movementY=0 on lock/clicks.
        const mx = e.movementX || 0;
        const my = e.movementY || 0;
        if (Math.abs(mx) > 700 || Math.abs(my) > 700) return;
        // Drop one-shot synthetic browser/OS cursor-recenter warp on the first mousemove after locking (regardless of frame hitch timing!)
        if (this.dropInitialLockWarp) {
          this.dropInitialLockWarp = false;
          return;
        }
        if (performance.now() - this.pointerLockAcquiredAt < 120 && (Math.abs(mx) > 160 || Math.abs(my) > 160)) {
          return;
        }
        rawDx = Math.max(-120, Math.min(120, mx));
        rawDy = Math.max(-120, Math.min(120, my));
        this.hasLastMouse = false;
      } else if ((e.buttons & 1) !== 0 || (e.buttons & 2) !== 0) {
        // Smooth drag-look fallback whenever pointer lock is unavailable/declined
        if (!this.hasLastMouse) {
          this.lastMouseX = e.clientX;
          this.lastMouseY = e.clientY;
          this.hasLastMouse = true;
          return;
        }
        rawDx = Math.max(-120, Math.min(120, e.clientX - this.lastMouseX));
        rawDy = Math.max(-120, Math.min(120, e.clientY - this.lastMouseY));
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      } else {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.hasLastMouse = true;
        return;
      }

      if (rawDx === 0 && rawDy === 0) return;

      // Smoothly scale sensitivity with live optical zoom FOV + dedicated ADS multiplier (matching UTG feel across 1x–16x!)
      const liveFovDeg = (this.camera.fov * 180) / Math.PI;
      const liveRatio = Math.max(0.08, Math.min(1.0, liveFovDeg / Math.max(45, this.settings.fov)));
      const fovScale = liveRatio < 0.96 ? liveRatio * (0.90 + 0.10 * liveRatio) : 1.0;
      const adsMult = !this.currentVehicle && this.isAds ? this.settings.adsSensMult : 1.0;
      const baseSens = 0.0052 * this.settings.sensitivity * fovScale * adsMult;
      const invY = this.settings.invertY ? -1 : 1;
      const flightInvY = this.settings.invertFlightY ? -1 : 1;

      if (this.inZeroGShip) {
        // Zero-G EVA Space Suit inside Odyssey 9: unrestricted 360° vertical pitch/yaw — ZERO camera lock!
        this.zeroGMouseDx += rawDx * this.settings.sensitivity * fovScale * adsMult;
        this.zeroGMouseDy += rawDy * this.settings.sensitivity * fovScale * adsMult;
        this.viewModel.addLookSway(rawDx, rawDy);
        return;
      }

      if (this.currentVehicle) {
        if (this.fpvHoldCamTimer > 0) return;
        if (this.isFpvDroneActive) {
          if (this.isFreeLooking) {
            // Unrestricted 3D quaternion Alt Free-Look orbit around FPV drone — ZERO vertical pitch lock!
            const orbitSens = 0.0062 * this.settings.sensitivity;
            const dYaw = rawDx * orbitSens;
            const dPitch = rawDy * orbitSens * invY;
            this.fpvFreeLookYaw = wrapAnglePi(this.fpvFreeLookYaw + dYaw);
            this.fpvFreeLookPitch = wrapAnglePi(this.fpvFreeLookPitch + dPitch);
            if (Math.abs(dYaw) > 1e-8) {
              quatFromAxisAngleToRef(0, 1, 0, dYaw, this.tmpOrbitStep);
              quatMulToRef(this.fpvOrbitQuat, this.tmpOrbitStep, this.tmpOrbitRes);
              this.fpvOrbitQuat.x = this.tmpOrbitRes.x;
              this.fpvOrbitQuat.y = this.tmpOrbitRes.y;
              this.fpvOrbitQuat.z = this.tmpOrbitRes.z;
              this.fpvOrbitQuat.w = this.tmpOrbitRes.w;
            }
            if (Math.abs(dPitch) > 1e-8) {
              quatFromAxisAngleToRef(1, 0, 0, dPitch, this.tmpOrbitStep);
              quatMulToRef(this.fpvOrbitQuat, this.tmpOrbitStep, this.tmpOrbitRes);
              this.fpvOrbitQuat.x = this.tmpOrbitRes.x;
              this.fpvOrbitQuat.y = this.tmpOrbitRes.y;
              this.fpvOrbitQuat.z = this.tmpOrbitRes.z;
              this.fpvOrbitQuat.w = this.tmpOrbitRes.w;
            }
          } else {
            const fpvSens = this.settings.sensitivity * 1.05;
            this.fpvMouseDx += rawDx * fpvSens;
            this.fpvMouseDy += rawDy * fpvSens;
          }
          return;
        }
        const isAircraft = isAirVehicle(this.currentVehicle.type);
        if (this.isFreeLooking) {
          // 360° Free-Look Orbit around vehicle without disturbing turret or aircraft attitude!
          const orbitSens = 0.0062 * this.settings.sensitivity;
          this.orbitYaw = wrapAnglePi(this.orbitYaw + rawDx * orbitSens);
          const nextOP = this.orbitPitch + rawDy * orbitSens * invY;
          this.orbitPitch = isAircraft ? wrapAnglePi(nextOP) : Math.max(-1.45, Math.min(1.45, nextOP));
        } else if (isAircraft) {
          // UTG 360° unclamped aircraft flight cursor + R-hold Mouse Roll!
          const airSens = baseSens * 1.15;
          const adx = rawDx * airSens;
          const ady = rawDy * airSens * flightInvY;
          if (this.keys.has('KeyR')) {
            this.flightRollDelta -= adx;
          } else {
            this.vehCamYaw = wrapAnglePi(this.vehCamYaw + adx);
          }
          this.flightPitchDelta += ady;
          this.vehCamPitch = wrapAnglePi(this.vehCamPitch + ady);
          this.yaw = this.vehCamYaw;
          this.pitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, this.vehCamPitch));
        } else {
          // Tank, Humvee, ICBM TEL & Naval 360° commander orbital camera (1P FPV looks all the way straight down & up!)
          const dx = rawDx * baseSens;
          const dy = rawDy * baseSens * invY;
          this.vehCamYaw = wrapAnglePi(this.vehCamYaw + dx);
          const minP = this.currentVehicle.isFirstPersonCam ? -FPV_MAX_PITCH : -0.68;
          const maxP = this.currentVehicle.isFirstPersonCam ? FPV_MAX_PITCH : 0.62;
          this.vehCamPitch = Math.max(minP, Math.min(maxP, this.vehCamPitch + dy));
          this.yaw = this.vehCamYaw;
          this.pitch = this.vehCamPitch;
        }
      } else {
        const dx = rawDx * baseSens;
        const dy = rawDy * baseSens * invY;
        this.yaw += dx;
        this.pitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, this.pitch + dy));
        this.viewModel.addLookSway(rawDx, rawDy);
      }
    }, { signal });

    const onPointerLockChange = () => {
      const docAny = document as Document & {
        webkitPointerLockElement?: Element | null;
        mozPointerLockElement?: Element | null;
      };
      const locked =
        document.pointerLockElement === this.canvas ||
        docAny.webkitPointerLockElement === this.canvas ||
        docAny.mozPointerLockElement === this.canvas;
      // Guard against async requestPointerLock() resolving after Pause, Death, Deploy, or Menu transition!
      if (locked && (!this.alive || !this.canAcceptInput())) {
        this.pointerLocked = false;
        this.hasLastMouse = false;
        this.releasePointerLock();
        return;
      }
      const wasLocked = this.pointerLocked;
      this.pointerLocked = locked;
      this.hasLastMouse = false;
      if (locked && !wasLocked) {
        this.pointerLockAcquiredAt = performance.now();
        this.dropInitialLockWarp = true;
      }
      if (!locked && wasLocked) {
        this.dropInitialLockWarp = false;
        this.mouseLeft = false;
        this.mouseRight = false;
        this.mouseLeftQueued = false;
        this.mouseRightQueued = false;
        this.semiAutoLock = false;
      }
    };
    const onPointerLockError = () => {
      this.pointerLocked = false;
      this.dropInitialLockWarp = false;
    };
    document.addEventListener('pointerlockchange', onPointerLockChange, { signal });
    document.addEventListener('webkitpointerlockchange', onPointerLockChange, { signal });
    document.addEventListener('mozpointerlockchange', onPointerLockChange, { signal });
    document.addEventListener('pointerlockerror', onPointerLockError, { signal });
    document.addEventListener('webkitpointerlockerror', onPointerLockError, { signal });

    window.addEventListener('blur', () => this.clearInputs(), { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clearInputs();
    }, { signal });
  }

  public requestPointerLock(): void {
    if (!this.alive || !this.canAcceptInput()) return;
    try {
      const canvasAny = this.canvas as HTMLCanvasElement & {
        requestPointerLock?: () => Promise<void> | void;
        webkitRequestPointerLock?: () => void;
        mozRequestPointerLock?: () => void;
      };
      // IMPORTANT: Never pass `{ unadjustedMovement: true }` — on macOS Chrome/Arc it disables trackpad acceleration
      // and drops look sensitivity by 4x–6x! Standard requestPointerLock preserves crisp native macOS movement.
      if (canvasAny.requestPointerLock) {
        const maybePromise = canvasAny.requestPointerLock();
        if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
          (maybePromise as Promise<void>)
            .then(() => {
              if (!this.alive || !this.canAcceptInput()) this.releasePointerLock();
            })
            .catch(() => {
              // Chrome ESC cooldown / headless / browser-blocked pointer lock safely falls back to drag-aim
            });
        }
      } else if (canvasAny.webkitRequestPointerLock) {
        canvasAny.webkitRequestPointerLock();
      } else {
        canvasAny.mozRequestPointerLock?.();
      }
    } catch {
      // Headless or browser-blocked pointer lock safely ignored
    }
  }

  public releasePointerLock(): void {
    this.pointerLocked = false;
    try {
      const docAny = document as Document & {
        webkitPointerLockElement?: Element | null;
        mozPointerLockElement?: Element | null;
        webkitExitPointerLock?: () => void;
        mozExitPointerLock?: () => void;
      };
      if (document.pointerLockElement) document.exitPointerLock?.();
      else if (docAny.webkitPointerLockElement) docAny.webkitExitPointerLock?.();
      else if (docAny.mozPointerLockElement) docAny.mozExitPointerLock?.();
    } catch {
      // Ignore
    }
  }

  public spawn(pos: Vector3, yaw: number, classId: ClassId, loadout?: PlayerLoadout): void {
    this.stats.classId = classId;
    this.stats.alive = true;
    this.alive = true;
    this.hp = this.maxHp;

    // Ensure infantry spawn spot is collider-clear
    let sx = pos.x;
    let sz = pos.z;
    let sy = this.terrain.getHeightAt(sx, sz);
    if (!this.destruction.isCircleClear(sx, sy, sz, 1.8, 0.55, true)) {
      for (let r = 1.5; r <= 10; r += 1.5) {
        let found = false;
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI * 2) / 8;
          const cx = pos.x + Math.cos(a) * r;
          const cz = pos.z + Math.sin(a) * r;
          const cy = this.terrain.getHeightAt(cx, cz);
          if (this.destruction.isCircleClear(cx, cy, cz, 1.8, 0.55, true)) {
            sx = cx;
            sy = cy;
            sz = cz;
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }

    this.forceLeaveVehicle();
    this.abortFpvLink();
    this.clearZeroGState();
    this.infantryThermalOn = false;
    this.fpvThermalOn = false;
    this.position.set(sx, sy, sz);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.isAds = false;
    this.isAdsToggled = false;
    this.isCrouching = false;
    this.isSprinting = false;
    this.isSwimming = false;
    this.isParachuting = false;
    this.freefallAltitude = 0;
    this.freefallSpeedKmh = 0;
    this.freefallRoll = 0;
    this.airLockHeld = false;
    this.prevMouseRightInAir = false;
    this.exitGraceVehicleId = null;
    this.exitVehicleGraceTimer = 0;
    this.vehicleExitInvulnTimer = 0;
    this.knifeCooldown = 0;
    this.isReloading = false;
    this.reloadTimer = 0;
    this.fireCooldown = 0;
    this.recoilPitchAccum = 0;
    this.semiAutoLock = false;
    this.mouseLeftQueued = false;
    this.mouseRightQueued = false;
    this.hasLastMouse = false;
    this.borderSlowFactor = 1.0;
    this.ceilingSlowFactor = 1.0;
    this.vehicleToggleCooldown = 0;
    this.currentSpread = 0.02;
    this.grounded = true;
    this.clearDamageIndicators();
    this.outOfCombatTimer = 5;
    this.clearMissileLock();

    const cdef = CLASSES[classId];
    const resolved: PlayerLoadout = loadout ? { ...loadout } : getDefaultLoadout(classId);
    if (!WEAPONS[resolved.primaryWeaponId]) resolved.primaryWeaponId = cdef.primaryWeaponId;
    if (!WEAPONS[resolved.secondaryWeaponId]) resolved.secondaryWeaponId = cdef.secondaryWeaponId;
    if (resolved.launcherWeaponId && !WEAPONS[resolved.launcherWeaponId]) {
      resolved.launcherWeaponId = cdef.defaultLauncherId;
    }
    if (!GADGET_DEFS[resolved.gadgetId]) {
      resolved.gadgetId = cdef.gadget.id as PlayerLoadout['gadgetId'];
    }
    this.activeLoadout = resolved;

    const pri = WEAPONS[resolved.primaryWeaponId];
    const sec = WEAPONS[resolved.secondaryWeaponId];
    this.slots = [
      { def: pri, mag: pri.magSize, reserve: pri.reserveAmmo },
      { def: sec, mag: sec.magSize, reserve: sec.reserveAmmo },
    ];
    if (resolved.launcherWeaponId) {
      const lDef = WEAPONS[resolved.launcherWeaponId];
      this.slots.push({ def: lDef, mag: lDef.magSize, reserve: lDef.reserveAmmo });
    }
    // Every soldier always carries the M9 Bayonet Tactical Combat Knife ([6]/[K]/scroll or instant [F] quick-knife!)
    this.slots.push({ def: WEAPONS.knife, mag: 1, reserve: 0 });
    this.activeSlot = 0;
    this.scopeZoom = pri.scopeDefaultZoom ?? 6.0;
    this.grenades = cdef.grenades;
    this.gadgetCharges = GADGET_DEFS[resolved.gadgetId].maxCharges;
    this.gadgetCooldown = 0;

    this.viewModel.setVisible(true);
    this.viewModel.equip(this.getActiveWeapon());
    this.updateCameraTransform(0.016);
  }

  public getActiveSlot(): WeaponSlotState {
    return this.slots[this.activeSlot] ?? this.slots[0];
  }

  public getActiveWeapon(): WeaponDef {
    return this.getActiveSlot().def;
  }

  private clearMissileLock(): void {
    this.lockState = 'none';
    this.lockProgress = 0;
    this.lockTargetVehicleId = null;
    this.lockTargetName = '';
    this.lockTargetDist = 0;
  }

  public switchSlot(idx: number): void {
    if (this.currentVehicle || idx < 0 || idx >= this.slots.length || idx === this.activeSlot) return;
    this.activeSlot = idx;
    this.isReloading = false;
    this.isAds = false;
    this.isAdsToggled = false;
    this.clearMissileLock();
    const def = this.getActiveWeapon();
    this.scopeZoom = def.scopeDefaultZoom ?? 6.0;
    this.viewModel.equip(def);
  }

  public equipKnife(): void {
    if (this.currentVehicle) return;
    const kIdx = this.slots.findIndex((s) => s.def.category === 'melee');
    if (kIdx >= 0) this.switchSlot(kIdx);
  }

  /**
   * Executes a tactical combat knife slash, heavy lunge stab, or instant Battlefield Quick-Knife ([F]):
   * - Smart forward melee lunge when an enemy soldier is in front cone (<= 3.5m)
   * - Instant lethal frontal slash (100 HP) and backstab takedown (+50 bonus, 150 HP)
   * - Breaks destructible crates/barrels & sparks on metal/vehicles!
   */
  public performKnifeAttack(heavy = false, quickKnife = false): boolean {
    if (!this.alive || this.currentVehicle || this.knifeCooldown > 0) return false;
    this.knifeCooldown = heavy ? 0.56 : quickKnife ? 0.44 : 0.36;
    this.isReloading = false;
    this.isAds = false;
    this.isAdsToggled = false;
    this.outOfCombatTimer = 0;
    this.viewModel.triggerKnifeSwing(heavy, quickKnife);
    this.audio.playKnifeSwing(heavy);
    this.addScreenShake(heavy ? 0.12 : 0.06);

    const aimDir = this.getAimDirection();
    const eye = this.camera.position;
    const reach = heavy ? 3.55 : 3.15;
    const soldiers = this.resolveMeleeTargets ? this.resolveMeleeTargets() : [];

    let bestTarget: HitTargetSoldier | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < soldiers.length; i++) {
      const s = soldiers[i];
      if (!s.alive || s.isPlayer || s.team === this.stats.team) continue;
      const dx = s.position.x - eye.x;
      const dy = s.position.y + 1.15 - eye.y;
      const dz = s.position.z - eye.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > reach || dist < 0.05) continue;
      const invD = 1 / dist;
      const dot = (dx * aimDir.x + dy * aimDir.y + dz * aimDir.z) * invD;
      if (dot < 0.54) continue;
      const score = dist * (1.35 - dot);
      if (score < bestScore) {
        bestScore = score;
        bestTarget = s;
      }
    }

    if (bestTarget) {
      // Tactical forward melee lunge impulse
      const toX = bestTarget.position.x - this.position.x;
      const toZ = bestTarget.position.z - this.position.z;
      const toLen = Math.hypot(toX, toZ);
      if (toLen > 0.75 && (this.grounded || this.isSwimming)) {
        const lunge = Math.min(5.8, (toLen - 0.6) * 3.2);
        this.velocity.x += (toX / toLen) * lunge;
        this.velocity.z += (toZ / toLen) * lunge;
      }

      // Detect backstab when striking from behind target's facing direction
      const targetYaw = bestTarget.yaw ?? 0;
      const tFwdX = Math.sin(targetYaw);
      const tFwdZ = Math.cos(targetYaw);
      const aimPlanarLen = Math.max(0.001, Math.hypot(aimDir.x, aimDir.z));
      const facingDot = (aimDir.x * tFwdX + aimDir.z * tFwdZ) / aimPlanarLen;
      const isBackstab = facingDot > 0.35;
      const dmg = isBackstab || heavy ? 150 : 100;
      const wpnLabel = isBackstab ? 'M9 BAYONET [BACKSTAB]' : 'M9 BAYONET';

      this.tmpSplashPos.set(bestTarget.position.x, bestTarget.position.y + 1.25, bestTarget.position.z);
      this.vfx.spawnImpact(this.tmpSplashPos, aimDir.scale(-1), 'blood');
      this.audio.playKnifeHit('flesh', isBackstab);
      this.addScreenShake(isBackstab ? 0.24 : 0.15);
      bestTarget.onHit(dmg, isBackstab, 'player', wpnLabel, aimDir);
      if (isBackstab) {
        this.onScoreEvent?.('BACKSTAB TAKEDOWN', 50, true);
      }
      return true;
    }

    // Check close-range world / destructible prop / vehicle slash
    this.tmpFireOrigin.set(eye.x + aimDir.x * 2.65, eye.y + aimDir.y * 2.65, eye.z + aimDir.z * 2.65);
    const hitT = this.destruction.raycastCollidersToRef(eye, this.tmpFireOrigin, this.tmpMeleeHit, true, false);
    if (hitT >= 0 && hitT <= 1.0) {
      this.tmpSplashPos.set(
        eye.x + aimDir.x * 2.65 * hitT,
        eye.y + aimDir.y * 2.65 * hitT,
        eye.z + aimDir.z * 2.65 * hitT
      );
      if (this.tmpMeleeHit.destructibleId) {
        this.destruction.applyDamage(this.tmpMeleeHit.destructibleId, heavy ? 85 : 55, this.tmpSplashPos, aimDir);
      }
      this.vfx.spawnImpact(this.tmpSplashPos, aimDir.scale(-1), 'concrete');
      this.audio.playKnifeHit('world', false);
      return true;
    }

    // Metallic clang when slashing adjacent vehicles
    const vehs = this.vehicles.vehicles;
    for (let vi = 0; vi < vehs.length; vi++) {
      const v = vehs[vi];
      if (!v.alive) continue;
      const d = Vector3.Distance(eye, v.position);
      if (d < v.radius + 2.2) {
        this.tmpSplashPos.set(eye.x + aimDir.x * 1.4, eye.y + aimDir.y * 1.4, eye.z + aimDir.z * 1.4);
        this.vfx.spawnImpact(this.tmpSplashPos, aimDir.scale(-1), 'metal');
        this.audio.playKnifeHit('metal', false);
        return true;
      }
    }

    return true;
  }

  public startReload(): void {
    if (this.currentVehicle || this.isReloading) return;
    const slot = this.getActiveSlot();
    if (slot.def.category === 'melee') return;
    if (slot.mag >= slot.def.magSize || slot.reserve <= 0) return;
    this.isReloading = true;
    this.reloadTimer = slot.def.reloadTime;
    this.isAds = false;
    this.isAdsToggled = false;
    this.clearMissileLock();
    this.audio.playReload(slot.def.reloadTime);
  }

  public useClassGadget(): void {
    if (this.currentVehicle) return;
    const gid = this.activeLoadout.gadgetId;
    const gdef = GADGET_DEFS[gid];
    const gadgetKeyLabel = this.slots.some((s) => s.def.category === 'launcher') ? '[4]' : '[3]';

    if (gid === 'c4') {
      if (this.ballistics.c4Packs.length >= 2 || (this.ballistics.c4Packs.length > 0 && this.gadgetCharges <= 0)) {
        this.detonateC4();
        return;
      }
      if (this.gadgetCharges > 0) {
        this.gadgetCharges--;
        const dir = this.getAimDirection();
        const throwOrigin = this.camera.position.clone();
        if (this.isSwimming) throwOrigin.y = Math.max(throwOrigin.y, this.terrain.waterLevel + 0.2);
        this.ballistics.throwC4(
          throwOrigin,
          dir,
          'player',
          this.stats.team,
          this.vehicles.getHitTargets()
        );
        if (!this.isSwimming) {
          const hasNearbyAmmo = this.deployedGadgets.some(
            (g) => g.kind === 'ammo' && Vector3.Distance(g.position, this.position) < 8.0
          );
          if (!hasNearbyAmmo) {
            this.spawnFieldGadget('ammo');
          }
        }
        this.onScoreEvent?.(`C4 PLANTED ([F] DETONATE • ${gadgetKeyLabel} PLANT MORE)`, 25);
        this.audio.playSpotChirp();
      }
      return;
    }

    if (this.gadgetCooldown > 0 || this.gadgetCharges <= 0) return;

    if (gid === 'repair') {
      let bestVeh: VehicleInstance | null = null;
      let bestDist = 11.5;
      for (const v of this.vehicles.vehicles) {
        if (!v.alive || (v.team && v.team !== this.stats.team) || v.hp >= v.maxHp) continue;
        const d = Vector3.Distance(this.position, v.position) - v.radius * 0.65;
        if (d < bestDist) {
          bestDist = d;
          bestVeh = v;
        }
      }
      if (!bestVeh) {
        this.onBanner?.('REPAIR TORCH', 'MOVE CLOSER TO A DAMAGED FRIENDLY VEHICLE', false);
        return;
      }
      this.gadgetCharges--;
      this.gadgetCooldown = gdef.cooldown;
      const healAmt = Math.min(220, bestVeh.maxHp - bestVeh.hp);
      bestVeh.hp = Math.min(bestVeh.maxHp, bestVeh.hp + healAmt);
      this.vfx.spawnImpact(
        new Vector3(bestVeh.position.x, bestVeh.position.y + bestVeh.height * 0.55, bestVeh.position.z),
        Vector3.Up(),
        'metal'
      );
      this.onScoreEvent?.(`REPAIRED ${bestVeh.name} (+${Math.round(healAmt)} HP)`, 50);
      this.audio.playSpotChirp();
      return;
    }

    this.gadgetCharges--;
    this.gadgetCooldown = gdef.cooldown;

    if (gid === 'medkit') {
      if (this.isSwimming) {
        if (this.hp >= this.maxHp - 0.5) {
          this.onScoreEvent?.('HEALTH ALREADY FULL', 0);
          this.gadgetCharges++;
          this.gadgetCooldown = 0;
          return;
        }
        const healed = Math.round(Math.min(this.maxHp - this.hp, 45));
        this.hp = Math.min(this.maxHp, this.hp + 45);
        this.onScoreEvent?.(`FIELD MEDKIT APPLIED (+${healed} HP)`, 25);
      } else {
        this.spawnFieldGadget('medkit');
        this.onScoreEvent?.('MEDIC BAG DEPLOYED', 25);
      }
      this.audio.playSpotChirp();
    } else if (gid === 'ammo') {
      if (this.isSwimming) {
        const needsAmmo = this.slots.some((s) => s.reserve < s.def.reserveAmmo) || this.grenades < 3;
        if (!needsAmmo) {
          this.onScoreEvent?.('AMMO ALREADY FULL', 0);
          this.gadgetCharges++;
          this.gadgetCooldown = 0;
          return;
        }
        for (const s of this.slots) {
          s.reserve = Math.min(s.def.reserveAmmo, s.reserve + s.def.magSize);
        }
        this.grenades = Math.min(3, this.grenades + 1);
        this.onScoreEvent?.('AMMO RESUPPLIED IN WATER', 25);
      } else {
        this.spawnFieldGadget('ammo');
        this.onScoreEvent?.('AMMO BOX DEPLOYED', 25);
      }
      this.audio.playSpotChirp();
    } else if (gid === 'beacon') {
      if (this.isSwimming) {
        this.onScoreEvent?.('T-UGS REQUIRES DRY LAND', 0);
        this.gadgetCharges++;
        this.gadgetCooldown = 0;
        return;
      }
      this.spawnFieldGadget('beacon');
      this.onScoreEvent?.('T-UGS MOTION RADAR ONLINE', 50);
      this.audio.playSpotChirp();
    }
  }

  private detonateC4(): void {
    const count = this.onDetonateC4 ? this.onDetonateC4() : 0;
    if (count > 0) {
      this.onScoreEvent?.(`C4 DETONATED (${count}x)`, 50);
    }
  }

  private getSharedGadgetLedMat(kind: 'medkit' | 'ammo' | 'beacon'): StandardMaterial {
    let mat = this.gadgetLedMats[kind];
    if (!mat) {
      mat = new StandardMaterial(`gled_shared_${kind}`, this.scene);
      mat.emissiveColor =
        kind === 'medkit'
          ? new Color3(0.2, 0.95, 0.4)
          : kind === 'ammo'
          ? new Color3(1.0, 0.78, 0.18)
          : new Color3(0.25, 0.78, 1.0);
      mat.disableLighting = true;
      this.gadgetLedMats[kind] = mat;
    }
    return mat;
  }

  private getSharedGadgetBoxMat(kind: 'medkit' | 'ammo' | 'beacon'): StandardMaterial {
    let mat = this.gadgetBoxMats[kind];
    if (!mat) {
      mat = new StandardMaterial(`gmat_shared_${kind}`, this.scene);
      mat.diffuseColor =
        kind === 'medkit'
          ? new Color3(0.85, 0.88, 0.86)
          : kind === 'ammo'
          ? new Color3(0.28, 0.36, 0.22)
          : new Color3(0.18, 0.22, 0.28);
      this.gadgetBoxMats[kind] = mat;
    }
    return mat;
  }

  private getGadgetMasters(kind: 'medkit' | 'ammo' | 'beacon'): Mesh[] | null {
    const cached = this.gadgetMasterCache[kind];
    if (cached) return cached;
    const modelKey = kind === 'medkit' ? 'prop_medkit' : kind === 'ammo' ? 'prop_ammo_box' : 'prop_radio';
    const inst = this.assets.instantiate(modelKey, `gadget_tpl_${kind}`, true);
    if (!inst) return null;
    this.assets.normalizeTransform(inst.root, {
      targetHeight: kind === 'beacon' ? 0.56 : 0.36,
      groundAtZero: true,
    });
    this.assets.forceUpdateHierarchy(inst.root);
    const invRoot = inst.root.getWorldMatrix().clone().invert();
    const byMat = new Map<Material | null, Mesh[]>();
    let pIdx = 0;
    for (const m of inst.meshes) {
      if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
      m.computeWorldMatrix(true);
      const srcVd = VertexData.ExtractFromMesh(m, true, true);
      if (!srcVd.positions || srcVd.positions.length === 0) continue;
      const pos = new Float32Array(srcVd.positions);
      const vCount = pos.length / 3;
      const idx = srcVd.indices && srcVd.indices.length > 0 ? Array.from(srcVd.indices) : Array.from({ length: vCount }, (_, i) => i);
      const nrm =
        srcVd.normals && srcVd.normals.length === pos.length
          ? new Float32Array(srcVd.normals)
          : (() => {
              const cn: number[] = [];
              VertexData.ComputeNormals(pos, idx, cn);
              return new Float32Array(cn);
            })();
      const uvs = srcVd.uvs && srcVd.uvs.length === vCount * 2 ? new Float32Array(srcVd.uvs) : new Float32Array(vCount * 2);
      const cleanVd = new VertexData();
      cleanVd.positions = pos;
      cleanVd.indices = idx;
      cleanVd.normals = nrm;
      cleanVd.uvs = uvs;
      cleanVd.transform(m.getWorldMatrix().multiply(invRoot));
      const baked = new Mesh(`gadget_baked_${kind}_${pIdx++}`, this.scene);
      cleanVd.applyToMesh(baked, false);
      const matKey = m.material ?? this.getSharedGadgetBoxMat(kind);
      if (!byMat.has(matKey)) byMat.set(matKey, []);
      byMat.get(matKey)!.push(baked);
    }
    inst.root.dispose();

    const masters: Mesh[] = [];
    let gIdx = 0;
    for (const [mat, parts] of byMat.entries()) {
      const mrg = parts.length === 1 ? parts[0] : Mesh.MergeMeshes(parts, true, true, undefined, false, false);
      if (!mrg) continue;
      mrg.name = `gadget_master_${kind}_${gIdx++}`;
      mrg.material = mat;
      mrg.receiveShadows = true;
      mrg.isPickable = false;
      mrg.setEnabled(false);
      masters.push(mrg);
    }
    if (masters.length === 0) return null;
    this.gadgetMasterCache[kind] = masters;
    return masters;
  }

  private spawnFieldGadget(kind: 'medkit' | 'ammo' | 'beacon'): void {
    const fwd = new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const p = this.position.add(fwd.scale(2.1));
    p.y = this.terrain.getWalkableY(p.x, this.position.y, p.z);

    const uid = `${kind}_${Date.now()}`;
    let node: TransformNode;
    const masters = this.getGadgetMasters(kind);
    if (masters && masters.length > 0) {
      node = new TransformNode(`gadget_${uid}`, this.scene);
      node.position.copyFrom(p);
      node.rotation.y = this.yaw;
      for (let i = 0; i < masters.length; i++) {
        const ci = masters[i].createInstance(`gadget_${uid}_p${i}`);
        ci.parent = node;
        ci.isPickable = false;
      }
      const led = MeshBuilder.CreateSphere(`gadget_led_${uid}`, { diameter: 0.09, segments: 6 }, this.scene);
      led.material = this.getSharedGadgetLedMat(kind);
      led.position.set(0, kind === 'beacon' ? 0.58 : 0.38, 0);
      led.parent = node;
      led.isPickable = false;
    } else {
      const box = MeshBuilder.CreateBox(`gadget_${uid}`, { width: 0.55, height: 0.3, depth: 0.42 }, this.scene);
      box.position.set(p.x, p.y + 0.15, p.z);
      box.material = this.getSharedGadgetBoxMat(kind);
      box.isPickable = false;
      node = box;
    }

    this.deployedGadgets.push({
      id: uid,
      kind,
      mesh: node,
      position: p,
      age: 0,
      maxAge: 45,
      pulseTimer: 0,
    });
  }

  public throwFragGrenade(): void {
    if (this.currentVehicle || this.grenades <= 0) return;
    this.grenades--;
    const dir = this.getAimDirection().add(new Vector3(0, 0.22, 0)).normalize();
    const origin = this.camera.position.add(dir.scale(0.8));
    if (this.isSwimming) origin.y = Math.max(origin.y, this.terrain.waterLevel + 0.18);
    this.ballistics.spawn({
      origin,
      direction: dir,
      speed: 24,
      gravityScale: 1.5,
      damage: 145,
      headshotMult: 1.0,
      team: this.stats.team,
      ownerId: 'player',
      weaponName: 'M67 FRAG',
      kind: 'grenade',
      splashRadius: 9.5,
      splashDamage: 145,
      vehicleDamageMult: 0.9,
      isPlayerOwned: true,
    });
    this.audio.playSpotChirp();
  }

  public trySpotTarget(): void {
    const camPos = this.camera.position;
    const aim = this.getAimDirection();
    const now = performance.now() * 0.001;
    let spottedSomething = false;

    for (const bot of this.ai.bots) {
      if (!bot.alive || bot.stats.team === this.stats.team) continue;
      const toBot = bot.position.add(new Vector3(0, 1.3, 0)).subtract(camPos);
      const dist = toBot.length();
      if (dist > 220) continue;
      if (Vector3.Dot(toBot.normalize(), aim) > 0.972) {
        bot.spottedUntil = now + 10;
        spottedSomething = true;
      }
    }
    for (const v of this.vehicles.vehicles) {
      if (!v.alive || v.team === this.stats.team) continue;
      const toV = v.position.add(new Vector3(0, 1.6, 0)).subtract(camPos);
      const dist = toV.length();
      if (dist > 260) continue;
      if (Vector3.Dot(toV.normalize(), aim) > 0.96) {
        v.spottedUntil = now + 12;
        spottedSomething = true;
      }
    }
    if (spottedSomething) {
      this.audio.playSpotChirp();
      this.onScoreEvent?.('HOSTILE SPOTTED', 25);
    }
  }

  public tryToggleVehicle(): void {
    if (this.vehicleToggleCooldown > 0) return;

    if (this.currentVehicle) {
      // Safe OBB-aware exit + authentic momentum-preserving aircraft ejection/bailout (parachute optional via [SPACE]!)
      const v = this.currentVehicle;
      const vehVel = v.velocity.clone();
      const isAir = isAirVehicle(v.type);
      v.driverId = null;
      v.team = null;
      v.lastPilotId = 'player';
      v.lastPilotTeam = this.stats.team;
      v.pilotLingerTimer = 22.0;
      v.isFirstPersonCam = false;
      v.isThermalOptic = false;
      this.currentVehicle = null;
      this.vehicleToggleCooldown = VEHICLE_TOGGLE_COOLDOWN_SEC;
      this.isFreeLooking = false;
      this.vehCamInit = false;
      this.flightPitchDelta = 0;
      this.flightRollDelta = 0;
      (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
      this.camera.upVector.set(0, 1, 0);

      const underGroundY = this.terrain.getWalkableY(v.position.x, v.position.y, v.position.z);
      const highAirborne = isAir && v.position.y > Math.max(this.terrain.waterLevel, underGroundY) + 4.5;

      if (highAirborne) {
        // Momentum-preserving mid-air ejection/bailout!
        if (v.type === 'jet') {
          // Canopy ejection: clear cockpit along jet's 3D up vector while preserving 100% momentum & orientation!
          Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, this.tmpEjectQuat);
          Vector3.UpReadOnly.rotateByQuaternionToRef(this.tmpEjectQuat, this.tmpEjectUp);
          this.tmpEjectFwd.set(0, 0, 1).rotateByQuaternionToRef(this.tmpEjectQuat, this.tmpEjectFwd);
          const ex = Math.max(
            -MAP_HALF + 8,
            Math.min(MAP_HALF - 8, v.position.x + this.tmpEjectUp.x * 3.2 - this.tmpEjectFwd.x * 0.8)
          );
          const ey = Math.min(
            JET_CEILING_LIMIT - 0.5,
            Math.max(this.terrain.waterLevel + 1.0, v.position.y + this.tmpEjectUp.y * 3.2 - this.tmpEjectFwd.y * 0.8)
          );
          const ez = Math.max(
            -MAP_HALF + 8,
            Math.min(MAP_HALF - 8, v.position.z + this.tmpEjectUp.z * 3.2 - this.tmpEjectFwd.z * 0.8)
          );
          this.position.set(ex, ey, ez);
          this.velocity.set(
            vehVel.x + this.tmpEjectUp.x * 11.5,
            vehVel.y + this.tmpEjectUp.y * 11.5,
            vehVel.z + this.tmpEjectUp.z * 11.5
          );
          this.addScreenShake(0.24);
        } else {
          // Helicopter door bailout: clear rotor/fuselage side + preserve full airspeed + slight lateral push
          const sideDist = Math.max(v.halfWidth, 1.8) + 2.1;
          const sideX = -Math.cos(v.yaw);
          const sideZ = Math.sin(v.yaw);
          const ex = Math.max(-MAP_HALF + 8, Math.min(MAP_HALF - 8, v.position.x + sideX * sideDist));
          const ez = Math.max(-MAP_HALF + 8, Math.min(MAP_HALF - 8, v.position.z + sideZ * sideDist));
          this.position.set(ex, Math.min(JET_CEILING_LIMIT - 0.5, v.position.y + 0.65), ez);
          this.velocity.set(vehVel.x + sideX * 3.2, Math.max(vehVel.y, -2.0) + 2.5, vehVel.z + sideZ * 3.2);
          this.addScreenShake(0.14);
        }
        // Parachute is OPTIONAL — stay in exhilarating freefall until player hits [SPACE]!
        this.isParachuting = false;
        this.grounded = false;
        this.isSwimming = false;
        this.exitGraceVehicleId = v.id;
        this.exitVehicleGraceTimer = 0.68;
      } else {
        const sideExit = Math.max(v.halfWidth, 1.4) + 1.35;
        const endExit = Math.max(v.halfLength, 2.2) + 1.35;
        const relCandidates: { ang: number; dist: number }[] = [
          { ang: -Math.PI * 0.5, dist: sideExit },
          { ang: Math.PI * 0.5, dist: sideExit },
          { ang: -Math.PI * 0.75, dist: Math.hypot(sideExit, endExit) * 0.75 },
          { ang: Math.PI * 0.75, dist: Math.hypot(sideExit, endExit) * 0.75 },
          { ang: Math.PI, dist: endExit },
          { ang: -Math.PI * 0.25, dist: Math.hypot(sideExit, endExit) * 0.75 },
          { ang: Math.PI * 0.25, dist: Math.hypot(sideExit, endExit) * 0.75 },
          { ang: 0, dist: endExit },
        ];

        let chosenX = v.position.x - Math.cos(v.yaw) * sideExit;
        let chosenZ = v.position.z + Math.sin(v.yaw) * sideExit;
        let chosenFloorY = this.terrain.getWalkableY(chosenX, v.position.y, chosenZ);
        let foundDry = false;
        let foundAny = false;

        for (let i = 0; i < relCandidates.length; i++) {
          const ang = v.yaw + relCandidates[i].ang;
          const d = relCandidates[i].dist;
          const cx = Math.max(-MAP_HALF + 8, Math.min(MAP_HALF - 8, v.position.x + Math.sin(ang) * d));
          const cz = Math.max(-MAP_HALF + 8, Math.min(MAP_HALF - 8, v.position.z + Math.cos(ang) * d));
          const floorY = this.terrain.getWalkableY(cx, v.position.y, cz);
          const checkY = isAir && v.position.y > floorY + 4 ? v.position.y : floorY;
          if (this.destruction.isCircleClear(cx, checkY, cz, 1.8, 0.52, true)) {
            const wet = this.terrain.getWaterDepthAt(cx, floorY, cz) > 1.1;
            if (!foundAny) {
              chosenX = cx;
              chosenZ = cz;
              chosenFloorY = floorY;
              foundAny = true;
            }
            if (!wet) {
              chosenX = cx;
              chosenZ = cz;
              chosenFloorY = floorY;
              foundDry = true;
              break;
            }
          }
        }
        if (!foundAny && !foundDry) {
          chosenX = Math.max(-MAP_HALF + 8, Math.min(MAP_HALF - 8, v.position.x));
          chosenZ = Math.max(-MAP_HALF + 8, Math.min(MAP_HALF - 8, v.position.z));
          chosenFloorY = Math.max(
            this.terrain.getWalkableY(chosenX, v.position.y, chosenZ),
            v.position.y + v.height + 0.2
          );
        }

        this.position.set(chosenX, v.position.y, chosenZ);
        const exitWaterDepth = this.terrain.getWaterDepthAt(chosenX, chosenFloorY, chosenZ);
        const hSpd = Math.hypot(vehVel.x, vehVel.z);
        const carryScale = hSpd > 0.5 ? Math.min(16, hSpd * 0.65) / hSpd : 0;

        if (exitWaterDepth > 1.0 && (!isAir || v.position.y <= this.terrain.waterLevel + 3.5)) {
          this.position.y = this.terrain.waterLevel - 1.05;
          this.velocity.set(vehVel.x * carryScale * 0.5, 0, vehVel.z * carryScale * 0.5);
          this.isParachuting = false;
          this.grounded = false;
          this.isSwimming = true;
        } else if (v.position.y > chosenFloorY + 4.5) {
          this.velocity.set(vehVel.x, Math.max(vehVel.y, -2.0), vehVel.z);
          this.isParachuting = false;
          this.grounded = false;
          this.isSwimming = false;
        } else {
          this.position.y = chosenFloorY;
          this.velocity.set(vehVel.x * carryScale, 0, vehVel.z * carryScale);
          this.isParachuting = false;
          this.grounded = true;
          this.isSwimming = false;
        }
        this.exitGraceVehicleId = v.id;
        this.exitVehicleGraceTimer = 0.45;
      }
      this.vehicleExitInvulnTimer = VEHICLE_EXIT_INVULN_SEC;

      if (highAirborne && v.type === 'jet') {
        this.yaw = v.yaw;
        this.pitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, v.pitch));
        this.freefallRoll = v.roll;
      } else {
        this.yaw = isAir ? v.yaw : v.turretYaw;
        this.pitch = 0;
        this.freefallRoll = 0;
      }
      this.airLockHeld = false;
      this.prevMouseRightInAir = false;
      this.isAds = false;
      this.isAdsToggled = false;
      this.clearMissileLock();
      this.clearDamageIndicators();
      this.viewModel.setVisible(true);
      this.audio.updateVehicleEngine('none', 0);
      return;
    }

    const veh = this.vehicles.getNearestEnterable(this.position);
    if (veh) {
      this.enterVehicle(veh);
    }
  }

  /** Synchronizes 360° vehicle chase & orbital camera angles to the active vehicle's heading. */
  public syncVehicleCamera(yaw?: number, pitch?: number): void {
    const v = this.currentVehicle;
    if (!v) return;
    const isAir = isAirVehicle(v.type);
    const defYaw = isAir ? v.yaw : v.turretYaw;
    const defPitch = v.type === 'jet' ? -0.10 : v.type === 'helicopter' ? 0.08 : isNavalVehicle(v.type) ? 0.06 : 0.04;
    this.vehCamYaw = wrapAnglePi(yaw ?? defYaw);
    const minGP = v.isFirstPersonCam ? -FPV_MAX_PITCH : -0.68;
    const maxGP = v.isFirstPersonCam ? FPV_MAX_PITCH : 0.62;
    this.vehCamPitch = isAir ? wrapAnglePi(pitch ?? defPitch) : Math.max(minGP, Math.min(maxGP, pitch ?? defPitch));
    this.orbitYaw = this.vehCamYaw;
    this.orbitPitch = this.vehCamPitch;
    this.vehFollowPivot.copyFrom(v.position);
    this.vehCamInit = true;
    this.isFreeLooking = false;
    this.flightPitchDelta = 0;
    this.flightRollDelta = 0;
    this.yaw = this.vehCamYaw;
    this.pitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, this.vehCamPitch));
  }

  public enterVehicle(veh: VehicleInstance): void {
    if (!veh.alive) return;
    if (this.currentVehicle && this.currentVehicle !== veh) {
      this.currentVehicle.driverId = null;
      this.currentVehicle.isFirstPersonCam = false;
      this.currentVehicle.isThermalOptic = false;
    }

    // Prevent boarding a vehicle currently driven by the live 1v1 P2P rival!
    if (veh.driverId === 'remote_peer') return;
    const prevDriverId = veh.driverId;
    const enemyTeam: Team = this.stats.team === 'US' ? 'RU' : 'US';
    const wasEnemyVeh = veh.team === enemyTeam;
    let hijackedEnemyBot = false;
    if (prevDriverId && prevDriverId !== 'player') {
      const bot = this.ai.bots.find((b) => b.id === prevDriverId);
      if (bot) {
        if (bot.stats.team === enemyTeam) hijackedEnemyBot = true;
        bot.vehicle = null;
        const sideD = Math.max(veh.halfWidth, 1.5) + 2.3;
        const rawEx = Math.max(-MAP_HALF + 10, Math.min(MAP_HALF - 10, veh.position.x + Math.cos(veh.yaw) * sideD));
        const rawEz = Math.max(-MAP_HALF + 10, Math.min(MAP_HALF - 10, veh.position.z - Math.sin(veh.yaw) * sideD));
        const col = this.destruction.resolveCircleCollisions(
          rawEx,
          veh.position.y,
          rawEz,
          1.8,
          0.52,
          this.tmpColRes,
          false,
          true
        );
        const ex = Math.max(-MAP_HALF + 10, Math.min(MAP_HALF - 10, col.x));
        const ez = Math.max(-MAP_HALF + 10, Math.min(MAP_HALF - 10, col.z));
        const walkY = this.terrain.getWalkableY(ex, veh.position.y, ez);
        const ey = isNavalVehicle(veh.type) ? Math.max(this.terrain.waterLevel - 1.12, walkY) : walkY;
        bot.position.set(ex, ey, ez);
        bot.root.setEnabled(bot.alive);
        bot.root.position.copyFrom(bot.position);
      }
    }

    veh.driverId = 'player';
    veh.team = this.stats.team;
    veh.lastPilotId = 'player';
    veh.lastPilotTeam = this.stats.team;
    veh.pilotLingerTimer = 0;
    const entryHp = computeVehicleEntryHp(veh.baseMaxHp, veh.hp, veh.playerHpBoosted, true);
    veh.playerHpBoosted = entryHp.boosted;
    veh.maxHp = entryHp.maxHp;
    veh.hp = entryHp.hp;
    veh.turretYaw = veh.yaw;
    veh.turretPitch = 0;
    veh.isThermalOptic = false;
    this.currentVehicle = veh;
    this.vehicleToggleCooldown = VEHICLE_TOGGLE_COOLDOWN_SEC;
    this.vehicleOpticZoom =
      veh.type === 'tank' ||
      veh.type === 'drone_carrier' ||
      veh.type === 'icbm_carrier' ||
      veh.type === 'warship' ||
      veh.type === 'drone_mothership' ||
      veh.type === 'submarine'
        ? 2.0
        : veh.type === 'jeep' || veh.type === 'patrol_boat'
        ? 1.4
        : 1.15;
    this.syncVehicleCamera();
    this.isAds = false;
    this.isAdsToggled = false;
    this.isSwimming = false;
    this.isReloading = false;
    this.isParachuting = false;
    this.freefallAltitude = 0;
    this.freefallSpeedKmh = 0;
    this.freefallRoll = 0;
    this.airLockHeld = false;
    this.prevMouseRightInAir = false;
    this.clearMissileLock();
    this.lastDamageTimer = 0;
    this.damageFlash = 0;
    this.suppression = 0;
    this.viewModel.setVisible(false);
    this.audio.playSpotChirp();

    // Score awarded ONCE via onScoreEvent callback (which credits player.addScore + HUD feed!)
    if (hijackedEnemyBot) {
      this.onScoreEvent?.(`ENEMY ${veh.name} HIJACKED`, 150);
    } else if (wasEnemyVeh) {
      this.onScoreEvent?.(`ENEMY ${veh.name} CAPTURED`, 100);
    }
  }

  private triggerAirstrike(): void {
    const aim = this.getAimDirection();
    const target = this.position.add(new Vector3(aim.x, 0, aim.z).normalize().scale(65));
    target.y = this.terrain.getHeightAt(target.x, target.z);
    if (this.onCallAirstrike?.(target)) {
      this.airstrikeReady = false;
      this.airstrikeScoreThreshold += 500;
      this.onBanner?.('SQUAD LEADER CALL-IN', 'F-15 PRECISION AIRSTRIKE INBOUND', true);
    }
  }

  public addScore(pts: number): void {
    this.stats.score += pts;
    if (this.stats.score >= this.airstrikeScoreThreshold && !this.airstrikeReady) {
      this.airstrikeReady = true;
      this.onBanner?.('SUPPORT STREAK READY', 'PRESS [5] TO CALL F-15 AIRSTRIKE', true);
    }
  }

  /** Cleans up deployed gadgets, streak thresholds, and combat stats on match reset. */
  public resetForNewMatch(): void {
    for (let i = 0; i < this.deployedGadgets.length; i++) {
      this.deployedGadgets[i].mesh.dispose();
    }
    this.deployedGadgets.length = 0;
    this.currentVehicle = null;
    this.abortFpvLink();
    this.clearZeroGState();
    this.fpvThermalOn = false;
    this.infantryThermalOn = false;
    this.thermalPolarity = 'whot';
    this.alive = false;
    this.stats.alive = false;
    this.stats.kills = 0;
    this.stats.deaths = 0;
    this.stats.captures = 0;
    this.stats.score = 0;
    this.airstrikeReady = false;
    this.airstrikeScoreThreshold = 300;
    this.clearInputs();
    this.clearMissileLock();
    this.isSwimming = false;
    this.isReloading = false;
    this.isParachuting = false;
    this.freefallAltitude = 0;
    this.freefallSpeedKmh = 0;
    this.freefallRoll = 0;
    this.airLockHeld = false;
    this.prevMouseRightInAir = false;
    this.exitGraceVehicleId = null;
    this.exitVehicleGraceTimer = 0;
    this.vehicleToggleCooldown = 0;
    this.borderSlowFactor = 1.0;
    this.ceilingSlowFactor = 1.0;
    this.clearDamageIndicators();
  }

  public addScreenShake(amt: number): void {
    this.screenShake = Math.min(1.2, this.screenShake + amt);
  }

  public addSuppression(amt: number): void {
    this.suppression = Math.min(1.0, this.suppression + amt);
  }

  public getHitTarget(): HitTargetSoldier {
    this.cachedHitTarget.yaw = this.yaw;
    this.cachedHitTarget.isCrouching = this.isCrouching;
    this.cachedHitTarget.height = this.isCrouching ? 1.25 : 1.82;
    this.cachedHitTarget.alive = this.alive && !this.currentVehicle;
    return this.cachedHitTarget;
  }

  public getAimDirection(): Vector3 {
    if (this.inZeroGShip) {
      const fwd = new Vector3(0, 0, 1);
      fwd.rotateByQuaternionToRef(this.tmpZeroGQuat, fwd);
      return fwd.normalize();
    }
    const cosP = Math.cos(this.pitch);
    return new Vector3(Math.sin(this.yaw) * cosP, -Math.sin(this.pitch), Math.cos(this.yaw) * cosP).normalize();
  }

  /**
   * Computes the exact 3D world point under the player's center crosshair for true 1P/3P vehicle convergence!
   * Tests OBB world colliders, live enemy vehicles, and terrain height (clamped >= 14m ahead so shots never fire backward).
   */
  private computeCrosshairTargetPoint(maxDist = 240): Vector3 {
    this.camera.getViewMatrix(true);
    this.camera.getForwardRayToRef(this.tmpRay, maxDist);
    const origin = this.tmpRay.origin;
    const dir = this.tmpRay.direction.normalize();

    this.tmpAimEnd.set(
      origin.x + dir.x * maxDist,
      origin.y + dir.y * maxDist,
      origin.z + dir.z * maxDist
    );

    let bestDist = maxDist;

    // 1. OBB building/parapet/barrier colliders
    const tCol = this.destruction.raycastColliders(origin, this.tmpAimEnd);
    if (tCol >= 0) {
      const colDist = tCol * maxDist;
      if (colDist >= 14 && colDist < bestDist) {
        bestDist = colDist;
      }
    }

    // 2. Other live vehicles (enemy armor/jeeps/gunships) with strict finite vertical bounds!
    for (let i = 0; i < this.vehicles.vehicles.length; i++) {
      const veh = this.vehicles.vehicles[i];
      if (!veh.alive || veh === this.currentVehicle) continue;
      const cx = veh.position.x - origin.x;
      const cy = veh.position.y + veh.height * 0.5 - origin.y;
      const cz = veh.position.z - origin.z;
      const proj = cx * dir.x + cy * dir.y + cz * dir.z;
      if (proj < 14 || proj >= bestDist) continue;
      const perpSq = cx * cx + cy * cy + cz * cz - proj * proj;
      const hitRad = veh.radius * 1.15;
      if (perpSq <= hitRad * hitRad) {
        const hitDist = Math.max(14, proj - Math.sqrt(hitRad * hitRad - perpSq));
        const hitY = origin.y + dir.y * hitDist;
        if (hitY < veh.position.y - 0.85 || hitY > veh.position.y + veh.height + 1.15) continue;
        if (hitDist < bestDist) bestDist = hitDist;
      }
    }

    // 3. Terrain & bridge deck ray march with binary refinement
    const steps = 28;
    let prevT = 14;
    for (let s = 1; s <= steps; s++) {
      const t = 14 + ((bestDist - 14) * s) / steps;
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      const surfY = this.terrain.getWalkableY(px, py + 1.5, pz);
      if (py <= surfY) {
        let lo = prevT;
        let hi = t;
        for (let b = 0; b < 3; b++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin.x + dir.x * mid;
          const my = origin.y + dir.y * mid;
          const mz = origin.z + dir.z * mid;
          if (my <= this.terrain.getWalkableY(mx, my + 1.5, mz)) hi = mid;
          else lo = mid;
        }
        bestDist = hi;
        break;
      }
      prevT = t;
    }

    return this.tmpAimTarget.set(
      origin.x + dir.x * bestDist,
      origin.y + dir.y * bestDist,
      origin.z + dir.z * bestDist
    );
  }

  public fireCurrentWeapon(): void {
    if (this.currentVehicle || this.isReloading) return;
    const slot = this.getActiveSlot();
    if (slot.def.category === 'melee') {
      this.performKnifeAttack(false, false);
      return;
    }
    if (this.fireCooldown > 0) return;
    if (slot.mag <= 0) {
      this.startReload();
      return;
    }

    const def = slot.def;
    slot.mag--;
    this.fireCooldown = 60 / def.rpm;
    this.outOfCombatTimer = 0;

    // Ballistic spread & recoil
    const spreadBase = this.isAds ? def.adsSpread : def.hipSpread;
    const movePen = Math.min(0.02, Math.hypot(this.velocity.x, this.velocity.z) * 0.0025);
    const totalSpread =
      (spreadBase + movePen) * (this.isCrouching ? 0.72 : 1.0) * (this.isHoldingBreath ? 0.45 : 1.0);
    this.currentSpread = Math.min(0.08, this.currentSpread + totalSpread * 0.65);

    const aimDir = this.getAimDirection();
    const right = this.inZeroGShip
      ? new Vector3(1, 0, 0).rotateByQuaternionToRef(this.tmpZeroGQuat, new Vector3())
      : new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const up = this.inZeroGShip
      ? new Vector3(0, 1, 0).rotateByQuaternionToRef(this.tmpZeroGQuat, new Vector3())
      : Vector3.Cross(aimDir, right).normalize();
    const rx = (Math.random() - 0.5) * 2 * totalSpread;
    const ry = (Math.random() - 0.5) * 2 * totalSpread;
    const shotDir = aimDir.add(right.scale(rx)).add(up.scale(ry)).normalize();

    if (def.category === 'launcher') {
      // Spawn cleanly 1.45m ahead of tube mouth (ZERO camera near-plane clipping!) converged to exact crosshair point
      const sideBias = this.isAds ? 0.06 : 0.16;
      const origin = this.camera.position
        .add(aimDir.scale(1.45))
        .add(right.scale(sideBias))
        .add(up.scale(-0.08));
      if (this.isSwimming) {
        origin.y = Math.max(origin.y, this.terrain.waterLevel + 0.16);
      }
      const targetPt = this.computeCrosshairTargetPoint(def.lockRange ?? 450);
      let launchDir = targetPt.subtract(origin);
      if (launchDir.lengthSquared() < 16) launchDir = shotDir.clone();
      else launchDir.normalize();

      const lKind = def.launcherKind ?? 'rpg7';
      const isGuidedLocked =
        (lKind === 'stinger' || lKind === 'javelin') &&
        this.lockState === 'locked' &&
        Boolean(this.lockTargetVehicleId);

      if (lKind === 'stinger') {
        this.ballistics.spawn({
          origin,
          direction: launchDir,
          speed: 56,
          cruiseSpeed: def.muzzleVelocity,
          gravityScale: isGuidedLocked ? 0.03 : 0.12,
          damage: def.damage,
          headshotMult: def.headshotMult,
          team: this.stats.team,
          ownerId: 'player',
          weaponName: def.shortName,
          kind: 'missile',
          guidance: isGuidedLocked ? 'homing_air' : 'none',
          lockTargetVehicleId: isGuidedLocked ? this.lockTargetVehicleId! : undefined,
          splashRadius: def.splashRadius,
          splashDamage: def.splashDamage,
          vehicleDamageMult: def.vehicleDamageMult ?? 2.4,
          isPlayerOwned: true,
        });
        this.audio.playMissileLaunch('stinger', 0, 0);
        this.clearMissileLock();
      } else if (lKind === 'javelin') {
        if (isGuidedLocked) {
          // Authentic Javelin upward pneumatic soft-launch kick before booster climbs to top-attack apex!
          launchDir.y = Math.min(0.62, launchDir.y + 0.24);
          launchDir.normalize();
        }
        this.ballistics.spawn({
          origin,
          direction: launchDir,
          speed: isGuidedLocked ? 24 : 46,
          cruiseSpeed: 66,
          gravityScale: isGuidedLocked ? 0.06 : 0.16,
          damage: def.damage,
          headshotMult: def.headshotMult,
          team: this.stats.team,
          ownerId: 'player',
          weaponName: def.shortName,
          kind: 'missile',
          guidance: isGuidedLocked ? 'top_attack' : 'none',
          lockTargetVehicleId: isGuidedLocked ? this.lockTargetVehicleId! : undefined,
          splashRadius: def.splashRadius,
          splashDamage: def.splashDamage,
          vehicleDamageMult: def.vehicleDamageMult ?? 2.85,
          isPlayerOwned: true,
        });
        this.audio.playMissileLaunch('javelin', 0, 0);
        this.clearMissileLock();
      } else {
        // RPG-7V2 or M9A1 Bazooka unguided high-explosive anti-tank rocket!
        this.ballistics.spawn({
          origin,
          direction: launchDir,
          speed: def.muzzleVelocity * 0.78,
          cruiseSpeed: def.muzzleVelocity,
          gravityScale: this.inZeroGShip ? 0 : def.gravityScale,
          damage: def.damage,
          headshotMult: def.headshotMult,
          team: this.stats.team,
          ownerId: 'player',
          weaponName: def.shortName,
          kind: 'rocket',
          splashRadius: def.splashRadius,
          splashDamage: def.splashDamage,
          vehicleDamageMult: def.vehicleDamageMult ?? 2.2,
          isPlayerOwned: true,
        });
        if (lKind === 'bazooka') {
          this.audio.playMissileLaunch('bazooka', 0, 0);
        } else {
          this.audio.playGunshot('rpg', 0);
        }
      }
      this.onLocalFire?.(origin, launchDir, def.id);
    } else {
      const origin = this.camera.position.add(aimDir.scale(0.65));
      if (this.isSwimming) {
        origin.y = Math.max(origin.y, this.terrain.waterLevel + 0.14);
      }
      const tracerScale = def.category === 'sniper' ? 1.25 : def.category === 'lmg' ? 1.05 : def.category === 'pistol' ? 0.72 : 0.92;
      this.ballistics.spawn({
        origin,
        direction: shotDir,
        speed: def.muzzleVelocity,
        gravityScale: this.inZeroGShip ? 0 : def.gravityScale,
        damage: def.damage,
        headshotMult: def.headshotMult,
        team: this.stats.team,
        ownerId: 'player',
        weaponName: def.shortName,
        kind: 'bullet',
        splashRadius: def.splashRadius,
        splashDamage: def.splashDamage,
        vehicleDamageMult: def.vehicleDamageMult ?? 0.2,
        isPlayerOwned: true,
        tracerLengthScale: tracerScale,
      });
      this.audio.playGunshot(def.soundType, 0);
      this.onLocalFire?.(origin, shotDir, def.id);
    }

    // Punchy recoil climb & viewmodel kick
    const recoilPitch = def.recoilPitch * (this.isAds ? 0.8 : 1.0) * (this.isCrouching ? 0.78 : 1.0);
    const recoilYaw = (Math.random() - 0.5) * 2 * def.recoilYaw;
    this.pitch = Math.max(-FPV_MAX_PITCH, this.pitch - recoilPitch);
    this.yaw += recoilYaw;
    this.recoilPitchAccum += recoilPitch;
    this.addScreenShake(def.category === 'sniper' || def.category === 'launcher' ? 0.35 : 0.08);
    this.viewModel.triggerFireKick(def.category === 'sniper' || def.category === 'launcher' ? 2.2 : 1.0);

    if (slot.mag === 0 && slot.reserve > 0) {
      this.startReload();
    }
  }

  /** Live Stinger AA & Javelin CLU Top-Attack Infrared Seeker Target Acquisition */
  private updateMissileLock(dt: number): void {
    const slot = this.getActiveSlot();
    const def = slot.def;
    if (!def.lockTargets || this.isReloading || slot.mag <= 0) {
      this.clearMissileLock();
      return;
    }

    const camPos = this.camera.position;
    const aimDir = this.getAimDirection();
    const maxRange = def.lockRange ?? 450;
    const lockDuration = def.lockTime ?? 1.4;
    const coneCos = Math.cos(((this.isAds ? 16 : 12) * Math.PI) / 180);

    let bestVeh: VehicleInstance | null = null;
    let bestScore = -1;
    let bestDist = maxRange;
    const enemyTeam = this.stats.team === 'US' ? 'RU' : 'US';

    for (let i = 0; i < this.vehicles.vehicles.length; i++) {
      const v = this.vehicles.vehicles[i];
      if (!v.alive) continue;
      // Lock onto hostile forces (active enemy vehicles or unoccupied enemy home vehicles)
      const isHostile = v.team === enemyTeam || (v.team === null && v.homeTeam === enemyTeam);
      if (!isHostile) continue;
      // Countermeasure flares/smoke break IR seeker lock!
      if (v.cmActiveTimer > 0) continue;

      const air = isAirVehicle(v.type);
      if (def.lockTargets === 'air' && !air) continue;
      if (def.lockTargets === 'ground_naval') {
        if (air) continue;
        // Deep-submerged submarines cannot be IR-locked by a Javelin CLU
        if (v.type === 'submarine' && v.subDepth > 4.5) continue;
      }

      const tx = v.position.x;
      const ty = v.position.y + v.height * 0.55;
      const tz = v.position.z;
      const dx = tx - camPos.x;
      const dy = ty - camPos.y;
      const dz = tz - camPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 10 || dist > maxRange) continue;
      const invD = 1 / dist;
      const dot = (dx * aimDir.x + dy * aimDir.y + dz * aimDir.z) * invD;
      if (dot < coneCos) continue;

      // Quick terrain LOS check so seeker cannot lock cleanly through solid mountain ridges
      let blocked = false;
      for (let s = 1; s <= 5; s++) {
        const frac = s / 6;
        const sx = camPos.x + dx * frac;
        const sy = camPos.y + dy * frac;
        const sz = camPos.z + dz * frac;
        if (this.terrain.getGroundHeightOnly(sx, sz) > sy + 1.4) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Bias slightly toward currently tracked target to prevent erratic jumping
      const stickBonus = v.id === this.lockTargetVehicleId ? 0.035 : 0;
      const score = dot + stickBonus;
      if (score > bestScore) {
        bestScore = score;
        bestVeh = v;
        bestDist = dist;
      }
    }

    if (bestVeh) {
      if (this.lockTargetVehicleId !== bestVeh.id) {
        this.lockTargetVehicleId = bestVeh.id;
        this.lockProgress = 0.08;
      } else {
        this.lockProgress = Math.min(1, this.lockProgress + dt / lockDuration);
      }
      this.lockTargetName = bestVeh.name;
      this.lockTargetDist = Math.round(bestDist);
      this.lockTargetPos.set(bestVeh.position.x, bestVeh.position.y + bestVeh.height * 0.55, bestVeh.position.z);
      this.lockState = this.lockProgress >= 0.995 ? 'locked' : 'locking';
      this.audio.playLockTone(this.lockState === 'locked');
    } else {
      this.lockTargetVehicleId = null;
      this.lockTargetName = '';
      this.lockTargetDist = 0;
      this.lockProgress = Math.max(0, this.lockProgress - dt * 2.2);
      this.lockState = 'seeking';
    }
  }

  private updateAircraftMissileLock(dt: number, selfVeh: VehicleInstance): void {
    this.camera.getViewMatrix(true);
    this.camera.getForwardRayToRef(this.tmpRay, 1);
    const camPos = this.tmpRay.origin;
    const aimDir = this.tmpRay.direction;
    const maxRange = 1450;
    const lockDuration = 0.60;
    const coneCos = Math.cos((16 * Math.PI) / 180);

    let bestVeh: VehicleInstance | null = null;
    let bestScore = -1;
    let bestDist = maxRange;
    const enemyTeam = this.stats.team === 'US' ? 'RU' : 'US';

    for (let i = 0; i < this.vehicles.vehicles.length; i++) {
      const ev = this.vehicles.vehicles[i];
      if (!ev.alive || ev === selfVeh) continue;
      const isHostile = ev.team === enemyTeam || (ev.team === null && ev.homeTeam === enemyTeam);
      if (!isHostile) continue;
      if (ev.cmActiveTimer > 0) continue;
      if (ev.type === 'submarine' && ev.subDepth > 4.5) continue;

      const tx = ev.position.x;
      const ty = ev.position.y + ev.height * 0.55;
      const tz = ev.position.z;
      const dx = tx - camPos.x;
      const dy = ty - camPos.y;
      const dz = tz - camPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 15 || dist > maxRange) continue;
      const invD = 1 / dist;
      const dot = (dx * aimDir.x + dy * aimDir.y + dz * aimDir.z) * invD;
      if (dot < coneCos) continue;

      // Quick terrain ridge occlusion check (air-to-surface/air-to-air seeker LOS)
      let blocked = false;
      for (let s = 1; s <= 5; s++) {
        const frac = s / 6;
        const sx = camPos.x + dx * frac;
        const sy = camPos.y + dy * frac;
        const sz = camPos.z + dz * frac;
        if (this.terrain.getGroundHeightOnly(sx, sz) > sy + 1.8) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const stickBonus = ev.id === this.lockTargetVehicleId ? 0.035 : 0;
      const score = dot + stickBonus;
      if (score > bestScore) {
        bestScore = score;
        bestVeh = ev;
        bestDist = dist;
      }
    }

    if (bestVeh) {
      if (this.lockTargetVehicleId !== bestVeh.id) {
        this.lockTargetVehicleId = bestVeh.id;
        this.lockProgress = 0.10;
      } else {
        this.lockProgress = Math.min(1, this.lockProgress + dt / lockDuration);
      }
      this.lockTargetName = bestVeh.name;
      this.lockTargetDist = Math.round(bestDist);
      this.lockTargetPos.set(bestVeh.position.x, bestVeh.position.y + bestVeh.height * 0.55, bestVeh.position.z);
      this.lockState = this.lockProgress >= 0.995 ? 'locked' : 'locking';
      this.audio.playLockTone(this.lockState === 'locked');
    } else {
      this.lockTargetVehicleId = null;
      this.lockTargetName = '';
      this.lockTargetDist = 0;
      this.lockProgress = Math.max(0, this.lockProgress - dt * 2.4);
      this.lockState = 'seeking';
    }
  }

  public update(dt: number, _vehicles: HitTargetVehicle[]): void {
    if (!this.alive) return;

    // Timers & feedback decay
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    if (this.gadgetCooldown > 0) this.gadgetCooldown = Math.max(0, this.gadgetCooldown - dt);
    if (this.vehicleToggleCooldown > 0) this.vehicleToggleCooldown = Math.max(0, this.vehicleToggleCooldown - dt);
    if (this.exitVehicleGraceTimer > 0) {
      this.exitVehicleGraceTimer = Math.max(0, this.exitVehicleGraceTimer - dt);
      if (this.exitVehicleGraceTimer <= 0) this.exitGraceVehicleId = null;
    }
    if (this.vehicleExitInvulnTimer > 0) {
      this.vehicleExitInvulnTimer = Math.max(0, this.vehicleExitInvulnTimer - dt);
    }
    if (this.knifeCooldown > 0) {
      this.knifeCooldown = Math.max(0, this.knifeCooldown - dt);
    }
    if (this.damageFlash > 0) this.damageFlash = Math.max(0, this.damageFlash - dt * 1.9);
    if (this.lastDamageTimer > 0) this.lastDamageTimer = Math.max(0, this.lastDamageTimer - dt);
    for (let di = 0; di < this.damageIndicators.length; di++) {
      if (this.damageIndicators[di].timer > 0) {
        this.damageIndicators[di].timer = Math.max(0, this.damageIndicators[di].timer - dt);
      }
    }
    if (this.suppression > 0) this.suppression = Math.max(0, this.suppression - dt * 0.45);
    if (this.screenShake > 0) this.screenShake = Math.max(0, this.screenShake - dt * 2.6);
    if (this.fovPunchDeg > 0.01) {
      this.fovPunchDeg *= Math.exp(-16 * dt);
      if (this.fovPunchDeg < 0.01) this.fovPunchDeg = 0;
    }

    // Smooth recoil recovery
    if (this.recoilPitchAccum > 0.001 && !this.mouseLeft) {
      const rec = Math.min(this.recoilPitchAccum, dt * 0.14);
      this.pitch = Math.min(FPV_MAX_PITCH, this.pitch + rec * 0.45);
      this.recoilPitchAccum -= rec;
    }

    // Battlefield health regeneration (fast smooth regen inside vehicles after 1.5s, infantry after 5.0s)
    this.outOfCombatTimer += dt;
    if (this.currentVehicle && this.hp < this.maxHp) {
      if (this.outOfCombatTimer > 1.5) {
        this.hp = Math.min(this.maxHp, this.hp + 18 * dt);
      }
    } else if (this.outOfCombatTimer > 5.0 && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + 12 * dt);
    }

    // Update deployed field gadgets
    this.updateDeployedGadgets(dt);

    // ZERO-G EVA SPACE SUIT MODE (Jupiter 2011 Odyssey 9 Spacecraft Interior — 6-DOF thrust, Q/E roll, ZERO camera pitch lock!)
    if (this.inZeroGShip) {
      this.audio.updateDriftAudio(0, 'road');
      this.audio.updateVehicleEngine('none', 0);

      const zgFwd = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
      const zgRight = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
      const zgUp =
        (this.keys.has('Space') ? 1 : 0) -
        (this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyC') ? 1 : 0);
      const zgRoll = (this.keys.has('KeyE') ? 1 : 0) - (this.keys.has('KeyQ') ? 1 : 0);
      const zgBoost = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

      this.tmpZeroGInput.dmx = this.zeroGMouseDx;
      this.tmpZeroGInput.dmy = this.zeroGMouseDy;
      this.tmpZeroGInput.invY = this.settings.invertY ? -1 : 1;
      this.tmpZeroGInput.moveFwd = zgFwd;
      this.tmpZeroGInput.moveRight = zgRight;
      this.tmpZeroGInput.moveUp = zgUp;
      this.tmpZeroGInput.rollInput = zgRoll;
      this.tmpZeroGInput.boost = zgBoost;
      this.zeroGMouseDx = 0;
      this.zeroGMouseDy = 0;

      stepZeroGSuitKinematics(this.zeroGSuitState, this.tmpZeroGInput, this.zeroGBounds, dt);

      const s = this.zeroGSuitState;
      this.position.set(s.px, s.py - 1.5, s.pz);
      this.velocity.set(s.vx, s.vy, s.vz);
      this.tmpZeroGQuat.set(s.qx, s.qy, s.qz, s.qw);

      // Update scalar yaw/pitch only for compass/minimap readouts (camera itself uses unrestricted 3D quaternion!)
      quatRotateVec3ToRef(this.tmpZeroGQuat, 0, 0, 1, this.tmpOrbitVec);
      this.yaw = Math.atan2(this.tmpOrbitVec.x, this.tmpOrbitVec.z);
      this.pitch = -Math.asin(Math.max(-1, Math.min(1, this.tmpOrbitVec.y)));

      this.grounded = false;
      this.isSwimming = false;
      this.isParachuting = false;
      this.isCrouching = false;
      this.isSprinting = false;
      this.isAds = (this.mouseRight || this.isAdsToggled) && !this.isReloading && this.getActiveWeapon().category !== 'melee';
      this.isHoldingBreath = false;

      if (this.isReloading) {
        this.reloadTimer -= dt;
        if (this.reloadTimer <= 0) {
          this.isReloading = false;
          const slot = this.getActiveSlot();
          const needed = slot.def.magSize - slot.mag;
          const load = Math.min(needed, slot.reserve);
          slot.mag += load;
          slot.reserve -= load;
        }
      }

      this.updateCameraTransform(dt);

      const activeDef = this.getActiveWeapon();
      const wantsFire = this.mouseLeft || this.mouseLeftQueued;
      if (wantsFire && !this.isReloading) {
        if (activeDef.fireMode === 'AUTO') {
          this.fireCurrentWeapon();
        } else if (!this.semiAutoLock) {
          this.fireCurrentWeapon();
          this.semiAutoLock = this.mouseLeft;
        }
      }
      this.mouseLeftQueued = false;
      this.mouseRightQueued = false;

      this.viewModel.setVisible(true);
      const moveSpeed = Math.hypot(s.vx, s.vy, s.vz);
      const reloadProg = this.isReloading ? 1 - this.reloadTimer / activeDef.reloadTime : 0;
      this.viewModel.update(dt, moveSpeed * 0.25, false, this.isAds, this.isReloading, reloadProg);
      return;
    }

    // VEHICLE CONTROL MODE (Authentic UTG Chopper, Energy-Conserving Fighter Jet, & Combined-Arms Armor!)
    if (this.currentVehicle) {
      const v = this.currentVehicle;
      if (!v.alive) {
        this.forceLeaveVehicle();
        this.hp = 0;
        this.alive = false;
        this.stats.alive = false;
        this.stats.deaths++;
        this.clearInputs();
        this.releasePointerLock();
        if (v.lastAttackerId === 'player' || v.lastWeaponName === 'DEEP WATER SUBMERSION') {
          this.onPlayerDied?.({
            killerName: this.stats.name,
            killerTeam: this.stats.team,
            weaponName: v.lastWeaponName || 'VEHICLE DESTROYED',
            distanceMeters: 0,
            killerHp: 0,
            killerMaxHp: 100,
            headshot: false,
            isVehicleKill: true,
            isSelfKill: true,
            killerPos: null,
          });
        } else if (v.lastAttackerId === 'remote_peer' && this.resolveRemoteAttacker) {
          const r = this.resolveRemoteAttacker();
          const distM = r.pos ? Math.round(Vector3.Distance(this.position, r.pos)) : 0;
          this.onPlayerDied?.({
            killerName: r.name,
            killerTeam: r.team,
            weaponName: v.lastWeaponName || 'VEHICLE DESTROYED',
            distanceMeters: distM,
            killerHp: Math.max(0, Math.round(r.hp)),
            killerMaxHp: r.maxHp,
            headshot: false,
            isVehicleKill: true,
            isSelfKill: false,
            killerPos: r.pos,
          });
        } else {
          const killerBot = v.lastAttackerId ? this.ai.bots.find((b) => b.id === v.lastAttackerId) : null;
          const kPos = killerBot ? killerBot.position.clone() : null;
          const distM = kPos ? Math.round(Vector3.Distance(this.position, kPos)) : 0;
          const fallbackEnemy: Team = this.stats.team === 'US' ? 'RU' : 'US';
          this.onPlayerDied?.({
            killerName: killerBot?.stats.name ?? 'ENEMY FORCES',
            killerTeam: killerBot?.stats.team ?? fallbackEnemy,
            weaponName: v.lastWeaponName || 'VEHICLE DESTROYED',
            distanceMeters: distM,
            killerHp: killerBot ? Math.max(0, Math.round(killerBot.hp)) : 100,
            killerMaxHp: killerBot ? Math.round(killerBot.maxHp) : 100,
            headshot: false,
            isVehicleKill: true,
            isSelfKill: false,
            killerPos: kPos,
          });
        }
        return;
      }

      this.isFreeLooking = this.keys.has('AltLeft') || this.keys.has('AltRight');
      const fPitch = this.flightPitchDelta;
      const fRoll = this.flightRollDelta;
      this.flightPitchDelta = 0;
      this.flightRollDelta = 0;

      // UTG-Style Direct Player FPV Drone Piloting & Post-Impact Blast Hold-Cam!
      const liveFpv = this.ballistics.getPlayerFpvTelemetry();
      this.fpvDroneTelemetry = liveFpv;
      const lastDet = this.ballistics.getLastPlayerFpvDetonation();
      if (lastDet && lastDet.seq !== this.fpvLastDetonationSeq) {
        this.fpvLastDetonationSeq = lastDet.seq;
        // ONLY cancel the strike into hold-cam when NO drones remain in the swarm!
        if (this.isFpvDroneActive && !liveFpv) {
          this.isFpvDroneActive = false;
          this.fpvThermalOn = false;
          this.fpvHoldCamTimer = FPV_DRONE_LIMITS.POST_DETONATION_HOLD_SEC;
          this.fpvHoldCamIsCluster = lastDet.isCluster;
          this.fpvDetImpactPos.copyFrom(lastDet.pos);
          // Pull camera cleanly back opposite horizontal flight direction (fallback to camera offset on vertical dives)
          let backX = -lastDet.dir.x;
          let backZ = -lastDet.dir.z;
          let hLen = Math.hypot(backX, backZ);
          if (hLen < 0.18) {
            backX = this.camera.position.x - lastDet.pos.x;
            backZ = this.camera.position.z - lastDet.pos.z;
            hLen = Math.hypot(backX, backZ);
          }
          if (hLen < 0.05) {
            backX = 0;
            backZ = -1;
            hLen = 1;
          }
          this.fpvDetBackDir.set(backX / hLen, 0, backZ / hLen);
          const z0 = computeFpvDetonationZoom(0, lastDet.isCluster);
          const bx = lastDet.pos.x + this.fpvDetBackDir.x * z0.backDist;
          const bz = lastDet.pos.z + this.fpvDetBackDir.z * z0.backDist;
          const floorY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(bx, bz)) + 4.0;
          const by = Math.max(floorY, lastDet.pos.y + z0.liftY);
          this.fpvHoldPos.set(bx, by, bz);
          this.fpvHoldLookAt.set(lastDet.pos.x, lastDet.pos.y + z0.liftY * 0.25, lastDet.pos.z);
          this.addScreenShake(0.52);
          this.audio.updateVehicleEngine('none', 0);
        }
      }

      if (this.fpvHoldCamTimer > 0) {
        this.fpvHoldCamTimer = Math.max(0, this.fpvHoldCamTimer - dt);
        if (this.mouseRightQueued || this.fpvAbortQueued || this.fpvDetonateQueued) {
          this.fpvHoldCamTimer = 0;
        }
        this.mouseLeftQueued = false;
        this.mouseRightQueued = false;
        this.fpvDetonateQueued = false;
        this.fpvAbortQueued = false;
        this.fpvMouseDx = 0;
        this.fpvMouseDy = 0;
        this.ballistics.setPlayerFpvInput(null);
        // Carrier brakes smoothly while viewing the blast!
        if (isNavalVehicle(v.type)) this.vehicles.driveNavalVessel(v, dt, 0, 0, false, false);
        else if (!isAirVehicle(v.type)) this.vehicles.driveGroundVehicle(v, dt, 0, 0, false, true);
        this.audio.updateDriftAudio(0, 'road');
        this.position.copyFrom(v.position);
        this.updateCameraTransform(dt);
        if (this.fpvHoldCamTimer <= 0) {
          (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
          this.camera.upVector.set(0, 1, 0);
        }
        return;
      }

      if (liveFpv) {
        this.isFpvDroneActive = true;
        if (liveFpv.handoverSeq !== this.fpvLastHandoverSeq) {
          this.fpvLastHandoverSeq = liveFpv.handoverSeq;
          this.addScreenShake(0.24);
          this.audio.playSpotChirp();
        }
        this.fpvLaunchGraceTimer = Math.max(0, this.fpvLaunchGraceTimer - dt);
        this.ballistics.setPlayerFpvMeshVisible(this.fpvThirdPerson || this.isFreeLooking);
        if (!this.isFreeLooking) {
          const rec = 1 - Math.exp(-9.0 * dt);
          this.fpvFreeLookYaw *= 1 - rec;
          this.fpvFreeLookPitch *= 1 - rec;
          this.fpvOrbitQuat.x *= 1 - rec;
          this.fpvOrbitQuat.y *= 1 - rec;
          this.fpvOrbitQuat.z *= 1 - rec;
          this.fpvOrbitQuat.w += (1 - this.fpvOrbitQuat.w) * rec;
          const oLen =
            Math.hypot(this.fpvOrbitQuat.x, this.fpvOrbitQuat.y, this.fpvOrbitQuat.z, this.fpvOrbitQuat.w) || 1;
          this.fpvOrbitQuat.x /= oLen;
          this.fpvOrbitQuat.y /= oLen;
          this.fpvOrbitQuat.z /= oLen;
          this.fpvOrbitQuat.w /= oLen;
          if (Math.abs(this.fpvFreeLookYaw) < 0.001) this.fpvFreeLookYaw = 0;
          if (Math.abs(this.fpvFreeLookPitch) < 0.001) this.fpvFreeLookPitch = 0;
        }
        const keyTurn =
          (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
          (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
        const upIn = this.keys.has('KeyW') || this.keys.has('ArrowUp');
        const downIn = this.keys.has('KeyS') || this.keys.has('ArrowDown');
        const wantDet =
          !this.isFreeLooking &&
          this.fpvLaunchGraceTimer <= 0 &&
          (this.mouseLeftQueued || this.fpvDetonateQueued);
        const wantAbort = this.mouseRightQueued || this.fpvAbortQueued;

        this.tmpFpvInput.dmx = this.isFreeLooking ? 0 : this.fpvMouseDx;
        this.tmpFpvInput.dmy = this.isFreeLooking ? 0 : this.fpvMouseDy;
        this.tmpFpvInput.keyTurn = keyTurn;
        this.tmpFpvInput.up = upIn;
        this.tmpFpvInput.down = downIn;
        this.tmpFpvInput.detonate = wantDet;
        this.tmpFpvInput.abort = wantAbort;
        this.tmpFpvInput.invY = this.settings.invertFlightY ? -1 : 1;
        this.ballistics.setPlayerFpvInput(this.tmpFpvInput);

        this.fpvMouseDx = 0;
        this.fpvMouseDy = 0;
        this.mouseLeftQueued = false;
        this.mouseRightQueued = false;
        this.fpvDetonateQueued = false;
        this.fpvAbortQueued = false;

        if (wantAbort) {
          this.abortFpvLink();
          this.fpvThermalOn = false;
          (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
          this.camera.upVector.set(0, 1, 0);
        } else {
          // Carrier brakes to a stop and holds its turret while the player steers the FPV drone!
          if (isNavalVehicle(v.type)) this.vehicles.driveNavalVessel(v, dt, 0, 0, false, false);
          else if (!isAirVehicle(v.type)) this.vehicles.driveGroundVehicle(v, dt, 0, 0, false, true);
          this.audio.updateDriftAudio(0, 'road');
          this.audio.updateVehicleEngine('fpv_drone', Math.min(1, liveFpv.speedMps / FPV_DRONE_LIMITS.MAX_SPEED));
          this.position.copyFrom(v.position);
          this.updateCameraTransform(dt);
          return;
        }
      } else {
        if (this.isFpvDroneActive) {
          this.isFpvDroneActive = false;
          this.fpvThermalOn = false;
          (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
          this.camera.upVector.set(0, 1, 0);
        }
        this.ballistics.setPlayerFpvInput(null);
      }

      if (v.type === 'helicopter') {
        const cyclicPitch = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
        const cyclicRoll = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
        const kbYaw = (this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('ArrowLeft') ? 1 : 0);
        if (kbYaw !== 0 && !this.isFreeLooking) {
          this.vehCamYaw = wrapAnglePi(this.vehCamYaw + kbYaw * 1.65 * dt);
        }
        const collAdj =
          (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('Space') ? 1 : 0) -
          (this.keys.has('ControlLeft') || this.keys.has('ControlRight') ? 1 : 0);
        this.vehicles.flyHelicopterUTG(
          v,
          dt,
          cyclicPitch,
          cyclicRoll,
          collAdj,
          this.isFreeLooking ? undefined : this.vehCamYaw,
          this.isFreeLooking ? 0 : fPitch,
          this.isFreeLooking ? 0 : fRoll
        );
        this.audio.updateVehicleEngine('helicopter', Math.min(1, Math.max(v.flightThrottle, v.velocity.length() / 38)));
      } else if (v.type === 'jet') {
        const throttleAdj = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
        const kbPitch = (this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('ArrowDown') ? 1 : 0);
        const kbRoll =
          (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
          (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
        const highAlphaHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
        const manualKbPitch = Math.abs(kbPitch) > 0.05;
        const manualKbRoll = Math.abs(kbRoll) > 0.05 || Math.abs(fRoll) > 0.0005;
        this.vehicles.flyJet(
          v,
          dt,
          throttleAdj,
          kbPitch,
          kbRoll,
          this.isFreeLooking || manualKbRoll ? undefined : this.vehCamYaw,
          this.isFreeLooking || manualKbPitch ? undefined : this.vehCamPitch,
          this.isFreeLooking ? 0 : fRoll,
          highAlphaHeld
        );
        // Keep 1P cockpit & 3P chase camera locked cleanly to keyboard pitch/bank maneuvers with zero snap-back on release!
        if (!this.isFreeLooking) {
          if (manualKbPitch) {
            this.vehCamPitch = v.pitch;
          }
          if (manualKbRoll) {
            this.vehCamYaw = v.yaw;
          }
        }
        this.audio.updateVehicleEngine('jet', Math.min(1, Math.max(v.flightThrottle, v.velocity.length() / 75)));
      } else if (isNavalVehicle(v.type)) {
        const fwdIn =
          (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
          (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
        const steerIn =
          (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
          (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
        const ascendOrBoost =
          this.keys.has('ShiftLeft') ||
          this.keys.has('ShiftRight') ||
          (v.type === 'submarine' && this.keys.has('Space'));
        const diveHeld =
          v.type === 'submarine' &&
          (this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyZ'));
        this.vehicles.driveNavalVessel(v, dt, fwdIn, steerIn, ascendOrBoost, diveHeld);
        if (!this.isFreeLooking) {
          const slewYaw = v.type === 'warship' ? 3.2 : v.type === 'submarine' ? 4.8 : 7.2;
          const yawDiff = wrapAnglePi(this.vehCamYaw - v.turretYaw);
          v.turretYaw = wrapAnglePi(
            v.turretYaw + Math.max(-slewYaw * dt, Math.min(slewYaw * dt, yawDiff * Math.min(1, dt * 14)))
          );
          const wantElev = Math.max(-0.26, Math.min(0.45, -this.vehCamPitch));
          v.turretPitch += (wantElev - v.turretPitch) * Math.min(1, dt * 14);
        }
        this.audio.updateVehicleEngine(
          v.type,
          Math.min(1, Math.abs(v.speedKmh) / (v.type === 'patrol_boat' ? 70 : 42))
        );
      } else {
        const fwdIn =
          (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
          (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
        const steerIn =
          (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
          (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
        const boostIn = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
        const handbrakeIn = this.keys.has('Space');
        this.vehicles.driveGroundVehicle(v, dt, fwdIn, steerIn, boostIn, handbrakeIn);
        const surfaceNow = this.terrain.getSurfaceTypeAt(v.position.x, v.position.z);
        const slipDeg = Math.abs(v.slipAngleDeg);
        const driftIntensity =
          v.airborneTime <= 0 && !v.inDeepWater && Math.abs(v.speedKmh) > 16 && slipDeg > 11
            ? Math.min(1, (slipDeg - 11) / 34)
            : 0;
        this.audio.updateDriftAudio(driftIntensity, surfaceNow);
        if (!this.isFreeLooking) {
          const slewYaw = v.type === 'tank' ? 4.2 : 8.5;
          const yawDiff = wrapAnglePi(this.vehCamYaw - v.turretYaw);
          v.turretYaw = wrapAnglePi(
            v.turretYaw + Math.max(-slewYaw * dt, Math.min(slewYaw * dt, yawDiff * Math.min(1, dt * 16)))
          );
          const wantElev = Math.max(-0.22, Math.min(0.45, -this.vehCamPitch));
          v.turretPitch += (wantElev - v.turretPitch) * Math.min(1, dt * 14);
        }
        this.audio.updateVehicleEngine(v.type, Math.min(1, Math.max(Math.abs(v.speedKmh) / 68, handbrakeIn ? 0.25 : 0)));
      }

      if (isAirVehicle(v.type) || isNavalVehicle(v.type)) {
        this.audio.updateDriftAudio(0, 'road');
      }

      this.borderSlowFactor = v.borderSlowFactor;
      this.ceilingSlowFactor = v.ceilingSlowFactor;
      this.position.copyFrom(v.position);

      // Update camera BEFORE firing so 3D crosshair raycast uses this exact frame's camera matrix!
      this.updateCameraTransform(dt);

      const isAircraft = isAirVehicle(v.type);
      if (isAircraft) {
        const rmbNow = this.mouseRight && !this.isFreeLooking;
        if (rmbNow && v.secondaryCooldown <= 0 && v.rocketsAmmo > 0) {
          this.airLockHeld = true;
          this.updateAircraftMissileLock(dt, v);
        } else {
          if (!this.isFreeLooking && v.secondaryCooldown <= 0 && v.rocketsAmmo > 0) {
            if (
              this.prevMouseRightInAir &&
              !rmbNow &&
              (this.lockState === 'locked' || this.lockState === 'locking') &&
              this.lockTargetVehicleId
            ) {
              const aimToLocked = this.lockTargetPos.subtract(v.position);
              if (aimToLocked.lengthSquared() > 1e-4) aimToLocked.normalize();
              const firedSec = this.vehicles.fireVehicleSecondary(
                v,
                'player',
                this.stats.team,
                true,
                aimToLocked,
                this.lockTargetPos,
                this.lockTargetVehicleId
              );
              if (firedSec) {
                this.tmpFireOrigin.set(v.position.x, v.position.y + 2.4, v.position.z);
                this.onLocalFire?.(this.tmpFireOrigin, aimToLocked, v.name, v.type, true);
              }
            } else if (!rmbNow && ((this.prevMouseRightInAir && !this.lockTargetVehicleId) || (!this.prevMouseRightInAir && this.mouseRightQueued))) {
              const targetPt = this.computeCrosshairTargetPoint(320);
              const aimDir = this.tmpRay.direction;
              const firedSec = this.vehicles.fireVehicleSecondary(v, 'player', this.stats.team, true, aimDir, targetPt);
              if (firedSec) {
                this.tmpFireOrigin.set(v.position.x, v.position.y + 2.4, v.position.z);
                this.onLocalFire?.(this.tmpFireOrigin, aimDir, v.name, v.type, true);
              }
            }
          }
          if (!rmbNow || v.secondaryCooldown > 0 || v.rocketsAmmo <= 0) {
            this.airLockHeld = false;
            this.clearMissileLock();
          }
        }
        this.prevMouseRightInAir = rmbNow;
      } else {
        this.airLockHeld = false;
        this.prevMouseRightInAir = false;
      }

      const wantPrimary = (this.mouseLeft || this.mouseLeftQueued) && !this.isFreeLooking;
      const wantSecondary = !isAircraft && (this.mouseRight || this.mouseRightQueued) && !this.isFreeLooking;
      if (wantPrimary || wantSecondary) {
        if (v.type === 'icbm_carrier') {
          this.mouseLeft = false;
          this.mouseRight = false;
          this.mouseLeftQueued = false;
          this.mouseRightQueued = false;
          this.vehicles.fireVehiclePrimary(v, 'player', this.stats.team, true);
        } else {
          const targetPt = this.computeCrosshairTargetPoint(isNavalVehicle(v.type) ? 380 : 280);
          const aimDir = this.tmpRay.direction;
          if (wantPrimary) {
            const fired = this.vehicles.fireVehiclePrimary(v, 'player', this.stats.team, true, aimDir, targetPt);
            if (fired) {
              this.tmpFireOrigin.set(v.position.x, v.position.y + 2.4, v.position.z);
              this.onLocalFire?.(this.tmpFireOrigin, aimDir, v.name, v.type, false);
              if (v.type === 'tank' || v.type === 'warship') this.addScreenShake(0.52);
              else if (v.type === 'submarine') this.addScreenShake(0.28);
              else if (
                (v.type === 'drone_carrier' || v.type === 'drone_mothership') &&
                this.ballistics.hasActivePlayerFpvDrone()
              ) {
                this.activatePlayerFpvLink();
              }
            }
          }
          if (wantSecondary) {
            const firedSec = this.vehicles.fireVehicleSecondary(v, 'player', this.stats.team, true, aimDir, targetPt);
            if (firedSec) {
              this.tmpFireOrigin.set(v.position.x, v.position.y + 2.4, v.position.z);
              this.onLocalFire?.(this.tmpFireOrigin, aimDir, v.name, v.type, true);
              if (
                (v.type === 'drone_carrier' || v.type === 'drone_mothership') &&
                this.ballistics.hasActivePlayerFpvDrone()
              ) {
                this.activatePlayerFpvLink();
              }
            }
          }
        }
      }
      this.mouseLeftQueued = false;
      this.mouseRightQueued = false;
      return;
    }

    this.audio.updateDriftAudio(0, 'road');

    // INFANTRY MOVEMENT, MOMENTUM-PRESERVING FREEFALL, OPTIONAL PARACHUTE, SWIMMING & GUNPLAY
    const moveFwd = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const moveRight = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const waterDepthNow = this.terrain.getWaterDepthAt(this.position.x, this.position.y, this.position.z);
    const wading = waterDepthNow > 0.35 && waterDepthNow <= 1.15;

    this.isAds = (this.mouseRight || this.isAdsToggled) && !this.isReloading && this.getActiveWeapon().category !== 'melee';
    this.isSprinting =
      this.keys.has('ShiftLeft') && moveFwd > 0 && !this.isAds && !this.isCrouching && !this.isSwimming && this.grounded;
    this.isHoldingBreath = this.isAds && Boolean(this.getActiveWeapon().isScoped) && this.keys.has('ShiftLeft');

    const swimSprinting = this.isSwimming && this.keys.has('ShiftLeft') && moveFwd > 0 && !this.isAds;
    let baseSpeed = this.isSwimming
      ? swimSprinting
        ? 5.5
        : 3.8
      : this.isSprinting
      ? 8.8
      : this.isCrouching
      ? 3.2
      : this.isAds
      ? 3.6
      : 5.8;
    if (wading && !this.isSwimming) {
      baseSpeed *= 0.78;
    } else if (this.getActiveWeapon().category === 'melee') {
      baseSpeed *= 1.14;
    }

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    let wishX = sinY * moveFwd + cosY * moveRight;
    let wishZ = cosY * moveFwd - sinY * moveRight;
    const wishLenSq = wishX * wishX + wishZ * wishZ;
    if (wishLenSq > 0.001) {
      const invL = 1 / Math.sqrt(wishLenSq);
      wishX *= invL;
      wishZ *= invL;
    }

    if (this.grounded || this.isSwimming) {
      const accel = this.isSwimming ? 7 : 14;
      this.velocity.x += (wishX * baseSpeed - this.velocity.x) * Math.min(1, dt * accel);
      this.velocity.z += (wishZ * baseSpeed - this.velocity.z) * Math.min(1, dt * accel);
    } else if (this.isParachuting) {
      // Ram-air parachute canopy glide: smooth directional glide + graceful bleed-down from high-speed jet ejection!
      const glideFwd = moveFwd > 0 ? 12.5 : moveFwd < 0 ? 3.0 : 7.2;
      const targetVx = sinY * glideFwd + cosY * moveRight * 6.8;
      const targetVz = cosY * glideFwd - sinY * moveRight * 6.8;
      const chuteBlend = Math.min(1, dt * 2.4);
      this.velocity.x += (targetVx - this.velocity.x) * chuteBlend;
      this.velocity.z += (targetVz - this.velocity.z) * chuteBlend;
    } else {
      // Momentum-preserving skydiving/freefall! Low air drag preserves full jet/heli ejection speed while allowing subtle air steer!
      const airDrag = Math.exp(-0.14 * dt);
      this.velocity.x *= airDrag;
      this.velocity.z *= airDrag;
      if (wishLenSq > 0.001) {
        const curAlongWish = this.velocity.x * wishX + this.velocity.z * wishZ;
        if (curAlongWish < 8.5) {
          const addSpd = Math.min(8.5 - curAlongWish, 10.5 * dt);
          this.velocity.x += wishX * addSpd;
          this.velocity.z += wishZ * addSpd;
        }
      }
    }

    // Zeno's Paradox Asymptotic Map Border: smoothly slows outward motion as remaining border gap halves, full speed inward!
    const oldX = this.position.x;
    const oldZ = this.position.z;
    const infBorderStart = MAP_HALF - 48;
    const infBorderLimit = MAP_HALF - 6;
    const zx = stepZenoBorderCoord(oldX, this.velocity.x, dt, infBorderStart, infBorderLimit);
    const zz = stepZenoBorderCoord(oldZ, this.velocity.z, dt, infBorderStart, infBorderLimit);
    this.borderSlowFactor = Math.min(zx.factor, zz.factor);
    const rawNextX = zx.next;
    const rawNextZ = zz.next;

    // 1. Exact OBB + Cylinder sliding collisions (buildings, rotated walls, parapets, crates, boulders, trees)
    const entH = this.isCrouching ? 1.25 : 1.8;
    const colRes = this.destruction.resolveCircleCollisions(
      rawNextX,
      this.position.y,
      rawNextZ,
      entH,
      0.44,
      this.tmpColRes,
      false,
      true
    );
    let px = colRes.x;
    let pz = colRes.z;
    if (colRes.hit) {
      const vn = this.velocity.x * colRes.normalX + this.velocity.z * colRes.normalZ;
      if (vn < 0) {
        this.velocity.x -= vn * colRes.normalX;
        this.velocity.z -= vn * colRes.normalZ;
      }
    }

    // 2. Exact Circle-vs-Vehicle-OBB collision pushout (skipping exited vehicle briefly so ejection momentum never clips!)
    const infR = 0.44;
    for (let i = 0; i < this.vehicles.vehicles.length; i++) {
      const veh = this.vehicles.vehicles[i];
      if (!veh.alive) continue;
      if (this.exitVehicleGraceTimer > 0 && veh.id === this.exitGraceVehicleId) continue;
      if (this.position.y > veh.position.y + veh.height + 0.3 || this.position.y + entH < veh.position.y - 0.3) {
        continue;
      }
      const dx = px - veh.position.x;
      const dz = pz - veh.position.z;
      const broadR = veh.radius + 2.2;
      if (dx * dx + dz * dz > broadR * broadR) continue;

      const cosV = Math.cos(veh.yaw);
      const sinV = Math.sin(veh.yaw);
      const lx = dx * cosV - dz * sinV;
      const lz = dx * sinV + dz * cosV;
      const hw = veh.halfWidth;
      const hl = veh.halfLength;
      const cx = Math.max(-hw, Math.min(hw, lx));
      const cz = Math.max(-hl, Math.min(hl, lz));
      const ex = lx - cx;
      const ez = lz - cz;
      const dSq = ex * ex + ez * ez;
      if (dSq < infR * infR) {
        let lnx = 0;
        let lnz = 0;
        let push = 0;
        if (dSq > 1e-8) {
          const d = Math.sqrt(dSq);
          lnx = ex / d;
          lnz = ez / d;
          push = infR - d;
        } else {
          const penX = hw - Math.abs(lx);
          const penZ = hl - Math.abs(lz);
          if (penX < penZ) {
            lnx = lx >= 0 ? 1 : -1;
            push = penX + infR;
          } else {
            lnz = lz >= 0 ? 1 : -1;
            push = penZ + infR;
          }
        }
        const nx = lnx * cosV + lnz * sinV;
        const nz = -lnx * sinV + lnz * cosV;
        px += nx * push;
        pz += nz * push;
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.velocity.x -= vn * nx;
          this.velocity.z -= vn * nz;
        }
      }
    }

    // 3. Steep cliff slope clamp + downhill slide on >61° precipices so player never climbs/hangs on cliffs!
    const candFloorY = this.terrain.getWalkableY(px, this.position.y, pz);
    const norm = this.terrain.getNormalAtToRef(px, pz, this.tmpNorm, this.position.y);
    if (this.grounded && !this.isSwimming && norm.y < 0.65 && candFloorY > this.position.y + 0.12) {
      const stepX = px - oldX;
      const stepZ = pz - oldZ;
      const hLen = Math.hypot(norm.x, norm.z);
      if (hLen > 1e-4) {
        const downX = norm.x / hLen;
        const downZ = norm.z / hLen;
        const intoSlope = stepX * downX + stepZ * downZ;
        if (intoSlope < 0) {
          px = oldX + stepX - downX * intoSlope;
          pz = oldZ + stepZ - downZ * intoSlope;
        }
      }
    }

    this.position.x = Math.max(-infBorderLimit, Math.min(infBorderLimit, px));
    this.position.z = Math.max(-infBorderLimit, Math.min(infBorderLimit, pz));

    // 4. Context-aware floor height, ocean splashdown, parachute descent & realistic fall damage! (zero-GC)
    const walkSurf = this.terrain.getWalkableHeightToRef(this.position.x, this.position.y, this.position.z, this.tmpWalkSurf);
    if (this.grounded && !this.isSwimming && !walkSurf.onBridge && norm.y < 0.48) {
      const hLen = Math.hypot(norm.x, norm.z);
      if (hLen > 1e-4) {
        const slidePush = (0.48 - norm.y) * 8.0 * dt;
        this.position.x = Math.max(-infBorderLimit, Math.min(infBorderLimit, this.position.x + (norm.x / hLen) * slidePush));
        this.position.z = Math.max(-infBorderLimit, Math.min(infBorderLimit, this.position.z + (norm.z / hLen) * slidePush));
      }
    }
    const floorY = walkSurf.y;
    const waterDepth = walkSurf.onBridge ? 0 : Math.max(0, this.terrain.waterLevel - floorY);
    const swimThresholdY = this.isSwimming ? this.terrain.waterLevel - 0.15 : this.terrain.waterLevel - 0.55;
    const inWater = waterDepth > 0.95 && !walkSurf.onBridge && this.position.y <= swimThresholdY;

    if (inWater) {
      if (!this.isSwimming) {
        if (this.velocity.y < -8.0) {
          this.tmpSplashPos.set(this.position.x, this.terrain.waterLevel, this.position.z);
          this.vfx.spawnWaterSplash(
            this.tmpSplashPos,
            Math.min(2.2, Math.abs(this.velocity.y) / 14)
          );
          this.audio.playWaterSplash(0);
          this.addScreenShake(0.18);
        } else {
          // Gentle wade/plunge water-entry feedback so entering water never feels silent
          this.audio.playWaterSplash(28);
        }
        // Safe water entry — damp speed without fall death!
        this.velocity.y = Math.max(-3.2, this.velocity.y * 0.28);
      }
      this.isSwimming = true;
      this.ceilingSlowFactor = 1.0;
      this.isParachuting = false;
      this.isCrouching = false;
      this.isSprinting = false;
      this.grounded = false;
      this.freefallRoll = 0;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;

      const waveDelta = this.terrain.getOceanWaveHeightAt(this.position.x, this.position.z) - this.terrain.waterLevel;
      const shallowRise = waterDepth < 1.45 && this.keys.has('Space');
      const targetSwimY = this.terrain.waterLevel + waveDelta - 1.10 + (shallowRise ? 0.85 : this.keys.has('Space') ? 0.38 : 0);
      const deepSub = this.position.y < this.terrain.waterLevel - 2.2;
      this.velocity.y += (targetSwimY - this.position.y) * (deepSub ? 10.0 : 14.0) * dt;
      this.velocity.y *= Math.pow(deepSub ? 0.14 : 0.03, dt);
      this.velocity.y = Math.max(-4.5, Math.min(deepSub ? 9.5 : 4.6, this.velocity.y));
      this.position.y += this.velocity.y * dt;
      const maxSwimY = (shallowRise ? this.terrain.waterLevel + 0.25 : this.terrain.waterLevel - 0.35) + waveDelta;
      if (this.position.y > maxSwimY && this.velocity.y > 0) {
        this.position.y = maxSwimY;
        this.velocity.y = 0;
      }
      if (this.position.y < floorY) {
        this.position.y = floorY;
        this.velocity.y = Math.max(0, this.velocity.y);
      }
    } else {
      const wasGrounded = this.grounded;
      const wasParachuting = this.isParachuting;
      this.isSwimming = false;
      const gravScale = getAltitudeGravityScale(this.position.y);
      const grav = (this.isParachuting ? 3.8 : 20.5) * gravScale;
      this.velocity.y -= grav * dt;
      if (this.isParachuting) {
        this.freefallRoll *= Math.exp(-3.5 * dt);
      }
      const termFall = this.isParachuting ? -4.4 : -56 * Math.max(0.45, Math.sqrt(gravScale));
      if (this.velocity.y < termFall) {
        this.velocity.y = termFall;
      }
      const preImpactVy = this.velocity.y;
      const zy = stepZenoCeiling(this.position.y, this.velocity.y, dt, JET_CEILING_START, JET_CEILING_LIMIT);
      this.ceilingSlowFactor = zy.factor;
      this.borderSlowFactor = Math.min(this.borderSlowFactor, zy.factor);
      this.position.y = zy.next;

      // Smoothly transition into swimming on splashdown over open ocean without snapping below surface
      if (waterDepth > 0.95 && !walkSurf.onBridge && this.position.y <= this.terrain.waterLevel - 0.55) {
        if (preImpactVy < -8.0) {
          this.tmpSplashPos.set(this.position.x, this.terrain.waterLevel, this.position.z);
          this.vfx.spawnWaterSplash(
            this.tmpSplashPos,
            Math.min(2.2, Math.abs(preImpactVy) / 14)
          );
          this.audio.playWaterSplash(0);
          this.addScreenShake(0.18);
        }
        this.isSwimming = true;
        this.isParachuting = false;
        this.grounded = false;
        this.freefallRoll = 0;
        this.velocity.y = Math.max(-3.2, this.velocity.y * 0.28);
      } else if (this.position.y <= floorY) {
        this.position.y = floorY;
        this.velocity.y = 0;
        this.grounded = true;
        this.isParachuting = false;
        this.freefallRoll = 0;

        if (!wasGrounded && !wasParachuting && preImpactVy < -15.5) {
          const excess = Math.abs(preImpactVy) - 15.5;
          const fallDmg = Math.min(115, 10 + excess * 7.5);
          this.cachedHitTarget.onHit(fallDmg, false, 'player', 'FALL IMPACT', Vector3.Down());
          if (!this.alive) return;
        }
      } else {
        this.grounded = false;
      }
    }

    const wasGroundedBeforeJump = this.grounded;
    const hadBufferedBeforeJump = !this.jumpPressedEdge && this.jumpBufferTimer > 0;
    const jumpStep = stepCoyoteJump(
      this.grounded,
      this.isSwimming,
      this.isParachuting,
      this.jumpPressedEdge,
      this.coyoteTimer,
      this.jumpBufferTimer,
      dt
    );
    this.jumpPressedEdge = false;
    this.coyoteTimer = jumpStep.coyoteTimer;
    this.jumpBufferTimer = jumpStep.jumpBufferTimer;
    if (jumpStep.triggered) {
      this.velocity.y = 7.4;
      this.grounded = false;
      this.isCrouching = false;
      if (!wasGroundedBeforeJump) this.coyoteJumpCount++;
      if (hadBufferedBeforeJump) this.bufferedJumpCount++;
    }

    const refFloor = Math.max(this.terrain.waterLevel, floorY);
    this.freefallAltitude = !this.grounded && !this.isSwimming ? Math.max(0, this.position.y - refFloor) : 0;
    this.freefallSpeedKmh = Math.round(this.velocity.length() * 3.6);

    // Strict simulation invariant guard: never allow NaN/Infinity coordinates or velocities
    if (
      !Number.isFinite(this.position.x) ||
      !Number.isFinite(this.position.y) ||
      !Number.isFinite(this.position.z) ||
      !Number.isFinite(this.velocity.x) ||
      !Number.isFinite(this.velocity.y) ||
      !Number.isFinite(this.velocity.z)
    ) {
      const safeX = HQ_SPAWNS.US.x;
      const safeZ = HQ_SPAWNS.US.z;
      this.position.set(safeX, this.terrain.getHeightAt(safeX, safeZ) + 0.1, safeZ);
      this.velocity.set(0, 0, 0);
      this.grounded = true;
    }

    // Reload timer
    if (this.isReloading) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) {
        const slot = this.getActiveSlot();
        const need = slot.def.magSize - slot.mag;
        const take = Math.min(need, slot.reserve);
        slot.mag += take;
        slot.reserve -= take;
        this.isReloading = false;
      }
    }

    // Update live Stinger AA & Javelin Top-Attack IR seeker lock-on!
    this.updateMissileLock(dt);

    // Firing input (works on dry land, freefall, AND while swimming; honors single-frame tap-click buffer!)
    const wantFire = this.mouseLeft || this.mouseLeftQueued;
    const activeDef = this.getActiveWeapon();
    if (activeDef.category === 'melee' && (this.mouseRight || this.mouseRightQueued)) {
      this.performKnifeAttack(true, false);
    } else if (wantFire && !this.isReloading) {
      if (activeDef.fireMode === 'AUTO') {
        this.fireCurrentWeapon();
      } else if (!this.semiAutoLock) {
        this.fireCurrentWeapon();
        this.semiAutoLock = this.mouseLeft;
      }
    }
    this.mouseLeftQueued = false;
    this.mouseRightQueued = false;

    // Smooth crosshair spread decay
    const targetSpread =
      (this.isAds ? this.getActiveWeapon().adsSpread : this.getActiveWeapon().hipSpread) +
      Math.hypot(this.velocity.x, this.velocity.z) * 0.002;
    this.currentSpread += (targetSpread - this.currentSpread) * Math.min(1, dt * 10);

    // Always keep genuine 3D viewmodel visible during ADS (M98B uses 3D hollowed scope tube + reticle; M249 uses iron sights!)
    this.viewModel.setVisible(true);

    const hSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const reloadProg = this.isReloading ? 1 - this.reloadTimer / this.getActiveWeapon().reloadTime : 0;
    this.viewModel.update(dt, hSpeed, this.isSprinting, this.isAds, this.isReloading, reloadProg);

    this.updateCameraTransform(dt);
  }

  private updateDeployedGadgets(dt: number): void {
    const now = performance.now() * 0.001;
    for (let i = this.deployedGadgets.length - 1; i >= 0; i--) {
      const g = this.deployedGadgets[i];
      g.age += dt;
      g.pulseTimer += dt;
      if (g.age >= g.maxAge) {
        g.mesh.dispose();
        this.deployedGadgets.splice(i, 1);
        continue;
      }

      if (g.kind === 'medkit' && g.pulseTimer >= 0.5) {
        g.pulseTimer = 0;
        if (Vector3.Distance(this.position, g.position) < 6.5 && this.hp < this.maxHp) {
          this.hp = Math.min(this.maxHp, this.hp + 12);
        }
        for (const bot of this.ai.bots) {
          if (
            bot.alive &&
            bot.stats.team === this.stats.team &&
            bot.hp < bot.maxHp &&
            Vector3.Distance(bot.position, g.position) < 6.5
          ) {
            bot.hp = Math.min(bot.maxHp, bot.hp + 15);
            this.addScore(15);
          }
        }
      } else if (g.kind === 'ammo' && g.pulseTimer >= 1.5) {
        g.pulseTimer = 0;
        if (Vector3.Distance(this.position, g.position) < 6.5) {
          for (const sl of this.slots) {
            sl.reserve = Math.min(sl.def.reserveAmmo, sl.reserve + sl.def.magSize);
          }
          if (this.grenades < 3) this.grenades++;
        }
      } else if (g.kind === 'beacon' && g.pulseTimer >= 2.0) {
        g.pulseTimer = 0;
        const enemyTeam: Team = this.stats.team === 'US' ? 'RU' : 'US';
        for (const bot of this.ai.bots) {
          if (bot.alive && bot.stats.team === enemyTeam && Vector3.Distance(bot.position, g.position) < 78) {
            bot.spottedUntil = now + 4.0;
          }
        }
      }
    }
  }

  public syncCameraTransformImmediate(): void {
    this.updateCameraTransform(0.016);
  }

  private updateCameraTransform(dt: number): void {
    const trauma = this.screenShake * this.screenShake;
    this.shakeClock += dt * 38;
    const shakeX =
      trauma * (Math.sin(this.shakeClock * 1.13) * 0.65 + Math.cos(this.shakeClock * 2.41) * 0.35) * 0.18;
    const shakeY =
      trauma * (Math.cos(this.shakeClock * 1.37) * 0.65 + Math.sin(this.shakeClock * 2.89) * 0.35) * 0.18;

    // 0) Jupiter 2011 Odyssey 9 Zero-G EVA Space Suit Camera — unrestricted 3D quaternion (ZERO camera pitch lock!)
    if (this.inZeroGShip) {
      const s = this.zeroGSuitState;
      this.tmpZeroGQuat.set(s.qx, s.qy, s.qz, s.qw);
      Vector3.UpReadOnly.rotateByQuaternionToRef(this.tmpZeroGQuat, this.tmpCamUp);
      Vector3.RightReadOnly.rotateByQuaternionToRef(this.tmpZeroGQuat, this.tmpCamRight);
      this.camera.upVector.copyFrom(this.tmpCamUp);
      this.camera.position.set(
        s.px + this.tmpCamRight.x * shakeX * 0.65 + this.tmpCamUp.x * shakeY * 0.65,
        s.py + this.tmpCamRight.y * shakeX * 0.65 + this.tmpCamUp.y * shakeY * 0.65,
        s.pz + this.tmpCamRight.z * shakeX * 0.65 + this.tmpCamUp.z * shakeY * 0.65
      );
      if (!this.camera.rotationQuaternion) {
        this.camera.rotationQuaternion = this.tmpZeroGQuat.clone();
      } else {
        this.camera.rotationQuaternion.copyFrom(this.tmpZeroGQuat);
      }
      const activeWep = this.getActiveWeapon();
      this.camera.minZ = this.isAds && activeWep.id === 'm98b' ? 0.018 : 0.12;
      const baseTargetFovDeg = this.isAds
        ? activeWep.isScoped
          ? Math.max(4.5, Math.min(58, this.settings.fov / this.scopeZoom))
          : activeWep.adsFov
        : this.settings.fov + 4;
      const targetFovDeg = Math.max(4.5, baseTargetFovDeg - this.fovPunchDeg);
      this.camera.fov += ((targetFovDeg * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 14);
      return;
    }

    if (this.currentVehicle) {
      const v = this.currentVehicle;
      this.camera.minZ = 0.15;

      // 1) UTG Post-Detonation Impact Hold-Cam: dramatically zooms far back & upward to frame the entire massive FPV blast & plume!
      if (this.fpvHoldCamTimer > 0) {
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        const progress01 = Math.max(
          0,
          Math.min(1, 1 - this.fpvHoldCamTimer / Math.max(0.1, FPV_DRONE_LIMITS.POST_DETONATION_HOLD_SEC))
        );
        const z = computeFpvDetonationZoom(progress01, this.fpvHoldCamIsCluster);
        const tx = this.fpvDetImpactPos.x + this.fpvDetBackDir.x * z.backDist;
        const tz = this.fpvDetImpactPos.z + this.fpvDetBackDir.z * z.backDist;
        const floorY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(tx, tz)) + 4.5;
        const ty = Math.max(floorY, this.fpvDetImpactPos.y + z.liftY);
        const blend = Math.min(1, dt * 8.5);
        this.fpvHoldPos.x += (tx - this.fpvHoldPos.x) * blend;
        this.fpvHoldPos.y += (ty - this.fpvHoldPos.y) * blend;
        this.fpvHoldPos.z += (tz - this.fpvHoldPos.z) * blend;
        this.fpvHoldLookAt.set(
          this.fpvDetImpactPos.x,
          this.fpvDetImpactPos.y + z.liftY * 0.28,
          this.fpvDetImpactPos.z
        );
        this.camera.position.set(
          this.fpvHoldPos.x + shakeX * 0.65,
          this.fpvHoldPos.y + shakeY * 0.65,
          this.fpvHoldPos.z
        );
        this.camera.setTarget(this.fpvHoldLookAt);
        const holdFov = (z.fovDeg * Math.PI) / 180;
        this.camera.fov += (holdFov - this.camera.fov) * Math.min(1, dt * 10);
        return;
      }

      // 2) Live Direct-Steered FPV Drone Camera: Unrestricted 3D Quaternion 3P Chase / Alt Orbit / 1P Goggles — ZERO pitch lock!
      if (this.isFpvDroneActive && this.fpvDroneTelemetry) {
        const t = this.fpvDroneTelemetry;
        const speedRatio = Math.min(1, t.speedMps / FPV_DRONE_LIMITS.MAX_SPEED);
        if (this.fpvThirdPerson || this.isFreeLooking) {
          // Compose drone's unrestricted 3D quaternion with Alt free-look orbit quaternion (no Euler pitch clamp!)
          quatMulToRef(t.quat, this.fpvOrbitQuat, this.tmpOrbitRes);
          quatRotateVec3ToRef(this.tmpOrbitRes, 0, 0, 1, this.tmpOrbitVec);
          quatRotateVec3ToRef(this.tmpOrbitRes, 0, 1, 0, this.tmpOrbitUp);

          const chaseDist = 3.05 * this.fpvChaseDist;
          const lift = this.isFreeLooking ? 0.15 : 0.72 * this.fpvChaseDist;
          const cx = t.pos.x - this.tmpOrbitVec.x * chaseDist + this.tmpOrbitUp.x * lift + shakeX * 0.14;
          const cz = t.pos.z - this.tmpOrbitVec.z * chaseDist + this.tmpOrbitUp.z * lift;
          let cy = t.pos.y - this.tmpOrbitVec.y * chaseDist + this.tmpOrbitUp.y * lift + shakeY * 0.14;
          const floorY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(cx, cz)) + 0.65;
          if (cy < floorY) cy = floorY;

          this.camera.position.set(cx, cy, cz);
          this.camera.upVector.set(this.tmpOrbitUp.x, this.tmpOrbitUp.y, this.tmpOrbitUp.z);

          // Apply slight downward look offset in 3P chase so the drone & tight swarm stay framed cleanly in center-lower view!
          if (!this.isFreeLooking) {
            quatFromAxisAngleToRef(1, 0, 0, 0.14, this.tmpOrbitStep);
            quatMulToRef(this.tmpOrbitRes, this.tmpOrbitStep, this.tmpOrbitRes);
          }
          this.tmpFpvQuat.set(this.tmpOrbitRes.x, this.tmpOrbitRes.y, this.tmpOrbitRes.z, this.tmpOrbitRes.w);
          if (!this.camera.rotationQuaternion) {
            this.camera.rotationQuaternion = this.tmpFpvQuat.clone();
          } else {
            this.camera.rotationQuaternion.copyFrom(this.tmpFpvQuat);
          }
          const chaseFovRad = ((84 + speedRatio * 14) * Math.PI) / 180;
          this.camera.fov += (chaseFovRad - this.camera.fov) * Math.min(1, dt * 14);
          return;
        }
        // 1P Nose FPV Goggles: direct unrestricted drone quaternion (continuous 360° vertical loops!)
        this.camera.position.set(
          t.pos.x + t.forward.x * 0.45 + t.up.x * 0.08 + t.right.x * shakeX * 0.14,
          t.pos.y + t.forward.y * 0.45 + t.up.y * 0.08 + t.up.y * shakeY * 0.14,
          t.pos.z + t.forward.z * 0.45 + t.up.z * 0.08 + t.right.z * shakeX * 0.14
        );
        this.camera.upVector.copyFrom(t.up);
        this.tmpFpvQuat.copyFrom(t.quat);
        if (!this.camera.rotationQuaternion) {
          this.camera.rotationQuaternion = this.tmpFpvQuat.clone();
        } else {
          this.camera.rotationQuaternion.copyFrom(this.tmpFpvQuat);
        }
        const fpvFovRad = ((94 + speedRatio * 12) * Math.PI) / 180;
        this.camera.fov += (fpvFovRad - this.camera.fov) * Math.min(1, dt * 16);
        return;
      }

      // Smooth UTG-style spring-damped follow pivot (snaps cleanly on spawn/teleport > 25m)
      if (!this.vehCamInit || Vector3.DistanceSquared(this.vehFollowPivot, v.position) > 625) {
        this.vehFollowPivot.copyFrom(v.position);
        this.vehCamInit = true;
      } else {
        const followAlpha = 1 - Math.exp(-14.5 * Math.min(0.08, Math.max(0.001, dt)));
        Vector3.LerpToRef(this.vehFollowPivot, v.position, followAlpha, this.vehFollowPivot);
      }

      const isAircraft = isAirVehicle(v.type);
      const isNaval = isNavalVehicle(v.type);
      const viewYaw = this.isFreeLooking ? this.orbitYaw : this.vehCamYaw;
      const viewPitch = this.isFreeLooking ? this.orbitPitch : this.vehCamPitch;

      if (
        (v.type === 'tank' || v.type === 'drone_carrier' || v.type === 'icbm_carrier') &&
        v.isFirstPersonCam &&
        !this.isFreeLooking
      ) {
        // 1st-Person Tank / Drone Carrier / ICBM TEL Gunner Ballistic & FLIR Optic with full downward FPV look & live scroll magnification (1.5x–10x)!
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        const fpvPitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, this.vehCamPitch + shakeY * 0.12));
        const sinTY = Math.sin(v.turretYaw);
        const cosTY = Math.cos(v.turretYaw);
        const fwdEye = v.type === 'icbm_carrier' ? 2.4 : v.type === 'drone_carrier' ? 1.15 : 1.95;
        const eyeH = v.type === 'icbm_carrier' ? 4.65 : v.type === 'drone_carrier' ? 3.55 : 2.68;
        this.camera.position.set(
          v.position.x + sinTY * fwdEye + shakeX * 0.35,
          v.position.y + eyeH + shakeY * 0.35,
          v.position.z + cosTY * fwdEye
        );
        this.camera.rotation.set(fpvPitch, v.turretYaw + shakeX * 0.08, 0);
        const targetDeg = Math.max(6.5, Math.min(58, this.settings.fov / this.vehicleOpticZoom));
        this.camera.fov += ((targetDeg * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 14);
      } else if (v.type === 'jeep' && v.isFirstPersonCam && !this.isFreeLooking) {
        // 1st-Person Humvee / GAZ Tigr Roof .50 Cal Gunner Sight with full downward FPV look & live scroll zoom (1x–6x)!
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        const fpvPitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, this.vehCamPitch + shakeY * 0.12));
        const sinTY = Math.sin(v.turretYaw);
        const cosTY = Math.cos(v.turretYaw);
        this.camera.position.set(
          v.position.x + sinTY * 0.45 + shakeX * 0.4,
          v.position.y + 2.72 + shakeY * 0.4,
          v.position.z + cosTY * 0.45
        );
        this.camera.rotation.set(fpvPitch, v.turretYaw + shakeX * 0.08, 0);
        const targetDeg = Math.max(12, Math.min(72, this.settings.fov / this.vehicleOpticZoom));
        this.camera.fov += ((targetDeg * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 14);
      } else if (isNaval && v.isFirstPersonCam && !this.isFreeLooking) {
        // 1st-Person Naval FCS / Bridge Optic / Submarine Periscope (above waves!) & Deep Underwater Sonar Viewport!
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        const fpvPitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, this.vehCamPitch + shakeY * 0.12));
        const sinH = Math.sin(v.yaw);
        const cosH = Math.cos(v.yaw);
        let eyeX = v.position.x + sinH * 1.6;
        let eyeY = v.position.y + 4.15;
        let eyeZ = v.position.z + cosH * 1.6;
        if (v.type === 'warship') {
          eyeX = v.position.x + sinH * 5.2;
          eyeY = v.position.y + 8.1;
          eyeZ = v.position.z + cosH * 5.2;
        } else if (v.type === 'drone_mothership') {
          eyeX = v.position.x + sinH * 3.8 + cosH * 2.6;
          eyeY = v.position.y + 8.6;
          eyeZ = v.position.z + cosH * 3.8 - sinH * 2.6;
        } else if (v.type === 'submarine') {
          if (v.subDepth <= 6.2) {
            eyeX = v.position.x + sinH * 4.2;
            eyeY = Math.max(this.terrain.waterLevel + 1.55, v.position.y + 4.6);
            eyeZ = v.position.z + cosH * 4.2;
          } else {
            eyeX = v.position.x + sinH * 10.5;
            eyeY = v.position.y + 2.2;
            eyeZ = v.position.z + cosH * 10.5;
          }
        }
        this.camera.position.set(eyeX + shakeX * 0.35, eyeY + shakeY * 0.35, eyeZ);
        this.camera.rotation.set(fpvPitch, v.turretYaw + shakeX * 0.08, 0);
        const minFov = v.type === 'patrol_boat' ? 12 : 8.5;
        const targetDeg = Math.max(minFov, Math.min(70, this.settings.fov / this.vehicleOpticZoom));
        this.camera.fov += ((targetDeg * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 14);
      } else if (isAircraft) {
        // Authentic UTG 360° Unclamped Quaternion Flight Camera (ZERO gimbal lock across vertical loops & barrel rolls!)
        const isJet = v.type === 'jet';
        Quaternion.RotationYawPitchRollToRef(
          viewYaw + shakeX * 0.08,
          viewPitch + shakeY * 0.08,
          0,
          this.tmpCamQuat
        );
        this.tmpCamDir.set(0, 0, 1).rotateByQuaternionToRef(this.tmpCamQuat, this.tmpCamDir);
        Vector3.UpReadOnly.rotateByQuaternionToRef(this.tmpCamQuat, this.tmpCamUp);
        Vector3.RightReadOnly.rotateByQuaternionToRef(this.tmpCamQuat, this.tmpCamRight);
        this.camera.upVector.copyFrom(this.tmpCamUp);

        if (v.isFirstPersonCam && !this.isFreeLooking) {
          // 1st-Person Cockpit / FLIR Targeting Pod Sight with continuous scroll magnification (1x–6x)!
          const noseOff = isJet ? 4.4 : 3.6;
          this.camera.position.set(
            v.position.x + this.tmpCamDir.x * noseOff + this.tmpCamRight.x * shakeX * 0.35,
            v.position.y + (isJet ? 1.45 : 1.55) + this.tmpCamDir.y * noseOff + this.tmpCamUp.y * shakeY * 0.35,
            v.position.z + this.tmpCamDir.z * noseOff + this.tmpCamRight.z * shakeX * 0.35
          );
          if (!this.camera.rotationQuaternion) {
            this.camera.rotationQuaternion = this.tmpCamQuat.clone();
          } else {
            this.camera.rotationQuaternion.copyFrom(this.tmpCamQuat);
          }
          const targetDeg = Math.max(12, Math.min(76, this.settings.fov / this.vehicleOpticZoom));
          this.camera.fov += ((targetDeg * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 14);
        } else {
          // 360° Orbital Flight Chase Camera + Alt Free-Look + Scroll Chase Distance!
          const anchorY = isJet ? 2.5 : 2.8;
          this.tmpCamPivot.set(this.vehFollowPivot.x, this.vehFollowPivot.y + anchorY, this.vehFollowPivot.z);
          const dist = (isJet ? 21.0 : 17.6) * this.vehicleChaseDist;
          const upLift = this.isFreeLooking ? 0.6 : isJet ? 2.6 : 3.1;
          this.tmpCamPos.set(
            this.tmpCamPivot.x - this.tmpCamDir.x * dist + this.tmpCamUp.x * upLift,
            this.tmpCamPivot.y - this.tmpCamDir.y * dist + this.tmpCamUp.y * upLift,
            this.tmpCamPivot.z - this.tmpCamDir.z * dist + this.tmpCamUp.z * upLift
          );

          const tWall = this.destruction.raycastColliders(this.tmpCamPivot, this.tmpCamPos);
          if (tWall >= 0) {
            const pull = Math.max(0.22, tWall * 0.86);
            Vector3.LerpToRef(this.tmpCamPivot, this.tmpCamPos, pull, this.tmpCamPos);
          }
          const minCamY = this.terrain.getWalkableY(this.tmpCamPos.x, v.position.y + 2.0, this.tmpCamPos.z) + 1.35;
          if (this.tmpCamPos.y < minCamY) this.tmpCamPos.y = minCamY;

          this.camera.position.set(
            this.tmpCamPos.x + this.tmpCamRight.x * shakeX * 0.45,
            this.tmpCamPos.y + this.tmpCamUp.y * shakeY * 0.45,
            this.tmpCamPos.z + this.tmpCamRight.z * shakeX * 0.45
          );
          if (!this.camera.rotationQuaternion) {
            this.camera.rotationQuaternion = this.tmpCamQuat.clone();
          } else {
            this.camera.rotationQuaternion.copyFrom(this.tmpCamQuat);
          }

          const speedFov = isJet
            ? Math.min(13, Math.abs(v.speedKmh) * 0.045) + (v.highAlphaActive ? 4.5 : 0)
            : Math.min(6, Math.abs(v.speedKmh) * 0.03);
          this.camera.fov +=
            (((this.settings.fov + 4 + speedFov) * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 8);
        }
      } else {
        // Ground & Naval 360° Orbital Chase Camera & Alt Free-Look with Scroll Distance + Wall/Seabed Pull-In!
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        const cosP = Math.cos(viewPitch);
        const sinP = Math.sin(viewPitch);
        const sinY = Math.sin(viewYaw);
        const cosY = Math.cos(viewYaw);
        this.tmpCamDir.set(sinY * cosP, -sinP, cosY * cosP);

        const baseDist =
          (v.type === 'drone_mothership'
            ? 36.0
            : v.type === 'warship'
            ? 32.0
            : v.type === 'submarine'
            ? 23.5
            : v.type === 'icbm_carrier'
            ? 18.2
            : v.type === 'patrol_boat'
            ? 14.5
            : v.type === 'tank' || v.type === 'drone_carrier'
            ? 11.4
            : 8.4) * this.vehicleChaseDist;
        const sideOff =
          this.isFreeLooking || isNaval || v.type === 'icbm_carrier'
            ? 0
            : v.type === 'tank' || v.type === 'drone_carrier'
            ? 0.85
            : 1.15;
        const liftOff = this.isFreeLooking
          ? 0.8
          : v.type === 'drone_mothership'
          ? 8.0
          : v.type === 'warship'
          ? 7.2
          : v.type === 'icbm_carrier'
          ? 4.4
          : v.type === 'submarine'
          ? v.subDepth > 2.0
            ? 3.2
            : 4.5
          : v.type === 'patrol_boat'
          ? 3.2
          : v.type === 'tank' || v.type === 'drone_carrier'
          ? 2.55
          : 1.65;
        const anchorY =
          v.type === 'drone_mothership'
            ? 5.4
            : v.type === 'warship'
            ? 4.8
            : v.type === 'icbm_carrier'
            ? 3.55
            : v.type === 'drone_carrier'
            ? 2.85
            : v.type === 'submarine'
            ? 2.4
            : v.type === 'patrol_boat'
            ? 2.2
            : 2.35;
        this.tmpCamPivot.set(this.vehFollowPivot.x, this.vehFollowPivot.y + anchorY, this.vehFollowPivot.z);

        const cx = this.tmpCamPivot.x - this.tmpCamDir.x * baseDist + cosY * sideOff;
        let cy = this.tmpCamPivot.y - this.tmpCamDir.y * baseDist + liftOff;
        const cz = this.tmpCamPivot.z - this.tmpCamDir.z * baseDist - sinY * sideOff;

        if (isNaval) {
          let bridgeCeil = 40;
          for (let s = 0; s <= 5; s++) {
            const frac = s / 5;
            const sx = this.tmpCamPivot.x + (cx - this.tmpCamPivot.x) * frac;
            const sz = this.tmpCamPivot.z + (cz - this.tmpCamPivot.z) * frac;
            const deckH = this.terrain.getBridgeDeckHeight(sx, sz);
            if (deckH > -100 && v.position.y < deckH - 2.0) {
              const soffitCeil = deckH - 2.35;
              if (soffitCeil < bridgeCeil) bridgeCeil = soffitCeil;
            }
          }
          const ceilRate = bridgeCeil < this.navalCamCeilSmooth ? 16 : 6;
          this.navalCamCeilSmooth += (bridgeCeil - this.navalCamCeilSmooth) * Math.min(1, dt * ceilRate);
          if (cy > this.navalCamCeilSmooth) {
            cy = this.navalCamCeilSmooth;
          }

          const seabedY = this.terrain.getGroundHeightOnly(cx, cz);
          const minY =
            v.type === 'submarine' && v.subDepth > 1.8
              ? seabedY + 1.4
              : Math.max(seabedY + 1.4, this.terrain.waterLevel + 1.1);
          if (cy < minY) cy = minY;
        } else {
          const minCamY = this.terrain.getWalkableY(cx, v.position.y + 2.0, cz) + 1.35;
          if (cy < minCamY) cy = minCamY;
        }
        this.tmpCamPos.set(cx, cy, cz);

        const tWall = this.destruction.raycastColliders(this.tmpCamPivot, this.tmpCamPos);
        if (tWall >= 0) {
          const pull = Math.max(0.24, tWall * 0.85);
          Vector3.LerpToRef(this.tmpCamPivot, this.tmpCamPos, pull, this.tmpCamPos);
        }

        this.camera.position.set(
          this.tmpCamPos.x + shakeX * 0.45,
          this.tmpCamPos.y + shakeY * 0.45,
          this.tmpCamPos.z
        );
        if (this.isFreeLooking) {
          this.camera.setTarget(this.tmpCamPivot);
        } else {
          this.tmpCamTarget.set(
            this.tmpCamPivot.x + this.tmpCamDir.x * (isNaval ? 58 : 38),
            this.tmpCamPivot.y + this.tmpCamDir.y * (isNaval ? 58 : 38),
            this.tmpCamPivot.z + this.tmpCamDir.z * (isNaval ? 58 : 38)
          );
          this.camera.setTarget(this.tmpCamTarget);
        }
        const boostFov = v.isBoosting ? 6.5 : 0;
        const vehTargetFov = Math.max(40, this.settings.fov + 4 + boostFov - this.fovPunchDeg);
        this.camera.fov +=
          ((vehTargetFov * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 8);
      }
      return;
    }

    (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
    this.camera.upVector.set(0, 1, 0);
    const targetEye = this.isCrouching ? 1.12 : 1.68;
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, dt * 12);

    this.camera.position.set(this.position.x + shakeX, this.position.y + this.eyeHeight + shakeY, this.position.z);
    const clampedPitch = Math.max(-FPV_MAX_PITCH, Math.min(FPV_MAX_PITCH, this.pitch + shakeY * 0.25));
    this.camera.rotation.set(clampedPitch, this.yaw + shakeX * 0.25, this.freefallRoll);

    const activeWep = this.getActiveWeapon();
    this.camera.minZ = this.isAds && activeWep.id === 'm98b' ? 0.018 : 0.15;
    const baseTargetFovDeg = this.isAds
      ? activeWep.isScoped
        ? Math.max(4.5, Math.min(58, this.settings.fov / this.scopeZoom))
        : activeWep.adsFov
      : this.isSprinting
      ? this.settings.fov + 6
      : this.settings.fov;
    const targetFovDeg = Math.max(4.5, baseTargetFovDeg - this.fovPunchDeg);
    const targetFovRad = (targetFovDeg * Math.PI) / 180;
    this.camera.fov += (targetFovRad - this.camera.fov) * Math.min(1, dt * 14);
  }
}
