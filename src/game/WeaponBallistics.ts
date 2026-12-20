import {
  Color3,
  Matrix,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Quaternion,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
} from './babylon';
import { AssetManager, VERIFIED_MODEL_ROTY } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  FPV_DRONE_LIMITS,
  PLAYER_MISSILE_SPEED_MPS,
  PlayerFpvQuatState,
  Quat4,
  Vec3Mut,
  quatFromAxisAngleToRef,
  quatMulToRef,
  quatRotateVec3ToRef,
  segmentIntersectsAABBSlab,
  shouldPlayerMissileSnapHit,
  stepPlayerFpvQuaternion,
} from './CombatInvariants';
import { HELI_CEILING_LIMIT, IslandId, getAltitudeGravityScale, MAP_HALF, Team, VehicleType } from './Config';
import { DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';

export type ProjectileKind =
  | 'bullet'
  | 'rocket'
  | 'missile'
  | 'tank_shell'
  | 'grenade'
  | 'bomb'
  | 'torpedo'
  | 'fpv_drone'
  | 'cluster_bomblet'
  | 'icbm';
export type GuidanceMode = 'none' | 'homing_air' | 'homing_all' | 'top_attack';

export type SoldierHitZone = 'head' | 'chest' | 'abdomen' | 'arm_l' | 'arm_r' | 'leg_l' | 'leg_r';

export type VehicleHitZone =
  | 'hull_front'
  | 'hull_side'
  | 'hull_rear'
  | 'turret'
  | 'ammo_rack'
  | 'engine'
  | 'cockpit'
  | 'wing'
  | 'rotor'
  | 'tail'
  | 'bridge'
  | 'sail'
  | 'wheel'
  | 'barrel';

export interface CompoundHitboxPart {
  name: string;
  zone: VehicleHitZone;
  /** Local box center relative to vehicle root (or turretPivot when attach === 'turret') */
  cx: number;
  cy: number;
  cz: number;
  /** Half-extents along local X (width), Y (height), Z (length) */
  hx: number;
  hy: number;
  hz: number;
  /** Coordinate frame this sub-box is attached to */
  attach: 'hull' | 'turret';
  /** Armor damage multiplier (e.g. 0.72 heavy front glacis, 1.65 rear engine, 1.75 ammo rack) */
  dmgMult: number;
  /** Heavy sloped armor plate capable of deflecting grazing small-arms bullets */
  heavyArmor?: boolean;
  /** High-value vulnerable component triggering critical hitmarker + tactical HUD callout */
  critical?: boolean;
  /** Tactical HUD callout label (e.g. 'REAR ENGINE', 'AMMO RACK', 'TAIL ROTOR') */
  label: string;
}

interface SoldierHitResult {
  hit: boolean;
  t: number;
  zone: SoldierHitZone;
  headshot: boolean;
  dmgMult: number;
  normalX: number;
  normalY: number;
  normalZ: number;
}

interface VehicleHitResult {
  hit: boolean;
  t: number;
  part: CompoundHitboxPart | null;
  normalX: number;
  normalY: number;
  normalZ: number;
}

export interface ProjectileSpawn {
  origin: Vector3;
  direction: Vector3;
  speed: number;
  gravityScale: number;
  damage: number;
  headshotMult: number;
  team: Team;
  ownerId: string;
  weaponName: string;
  kind: ProjectileKind;
  splashRadius?: number;
  splashDamage?: number;
  vehicleDamageMult?: number;
  isPlayerOwned: boolean;
  guidance?: GuidanceMode;
  lockTargetVehicleId?: string;
  cruiseSpeed?: number;
  tracerLengthScale?: number;
  ricocheted?: boolean;
  maxAgeOverride?: number;
  alwaysMiss?: boolean;
  /** Number of cluster submunition bomblets ejected on detonation (Drone Mothership swarm!) */
  clusterCount?: number;
  clusterRadius?: number;
  clusterDamage?: number;
  /** Phase offset (radians) for organic FPV swarm weaving */
  swarmPhase?: number;
  /** Optional world aim target point for FPV swarm / ICBM terminal dive */
  aimPoint?: Vector3;
  /** True when this FPV drone is directly steered by the player (UTG-style FPV goggles!) */
  playerControlled?: boolean;
  /** True for Drone Mothership wingman FPV drones flying in formation alongside the player-steered lead drone */
  followPlayerDrone?: boolean;
  /** Shared salvo ID grouping lead + wingmen so strike continues until ALL drones in the swarm die */
  swarmGroupId?: number;
  /** Explicit explosion scale override for huge FPV & ICBM detonations */
  fxScaleOverride?: number;
  /** Number of MIRV warheads spawned at ICBM apogee */
  mirvCount?: number;
  /** Target apogee altitude for ICBM ballistic arc */
  icbmApexY?: number;
  /** When set, ICBM carries a 475 kt thermonuclear warhead that permanently obliterates this island on impact! */
  nukeIslandId?: IslandId;
  formationOffsetX?: number;
  formationOffsetY?: number;
  formationOffsetZ?: number;
  initialYaw?: number;
  initialPitch?: number;
}

export interface PlayerFpvControlInput {
  dmx: number;
  dmy: number;
  keyTurn: number;
  up: boolean;
  down: boolean;
  detonate: boolean;
  abort: boolean;
  invY: number;
}

export interface PlayerFpvTelemetry {
  pos: Vector3;
  quat: Quaternion;
  forward: Vector3;
  up: Vector3;
  right: Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  speedMps: number;
  speedKmh: number;
  altM: number;
  phase: 'launch' | 'fly' | 'fall';
  isClusterSwarm: boolean;
  wingmenAlive: number;
  swarmRemaining: number;
  handoverSeq: number;
  batterySec: number;
  maxBatterySec: number;
  weaponName: string;
}

export interface PlayerFpvDetonationInfo {
  seq: number;
  pos: Vector3;
  dir: Vector3;
  isCluster: boolean;
}

export interface HitTargetSoldier {
  id: string;
  team: Team;
  position: Vector3; // feet position
  yaw?: number;
  isCrouching?: boolean;
  stridePhase?: number;
  radius: number;
  height: number;
  alive: boolean;
  isPlayer: boolean;
  onHit: (
    damage: number,
    headshot: boolean,
    attackerId: string,
    weaponName: string,
    hitDir: Vector3,
    hitZone?: SoldierHitZone
  ) => void;
}

export interface HitTargetVehicle {
  id: string;
  type?: VehicleType;
  team: Team | null;
  position: Vector3;
  forward: Vector3;
  yaw: number;
  pitch?: number;
  roll?: number;
  turretYaw?: number;
  turretPivotY?: number;
  turretPivotZ?: number;
  radius: number;
  halfWidth?: number;
  halfLength?: number;
  height: number;
  alive: boolean;
  cmActive?: boolean;
  velocity?: Vector3;
  parts?: readonly CompoundHitboxPart[];
  applyBlastImpulse?: (ix: number, iy: number, iz: number) => void;
  onHit: (
    damage: number,
    attackerId: string,
    weaponName: string,
    hitPos: Vector3,
    isRearHit: boolean,
    zoneLabel?: string
  ) => void;
}

interface ActiveProjectile {
  mesh: TransformNode | null; // null for Thin-Instanced zero-GC bullet tracers!
  pos: Vector3;
  prevPos: Vector3;
  vel: Vector3;
  gravity: number;
  age: number;
  maxAge: number;
  damage: number;
  headshotMult: number;
  team: Team;
  ownerId: string;
  weaponName: string;
  kind: ProjectileKind;
  splashRadius: number;
  splashDamage: number;
  vehicleDamageMult: number;
  isPlayerOwned: boolean;
  snappedPlayer: boolean;
  guidance: GuidanceMode;
  lockTargetVehicleId: string | null;
  lockTargetSoldierId: string | null;
  cruiseSpeed: number;
  tracerLengthScale: number;
  trailTimer: number;
  spinAngle: number;
  topAttackPhase: 'soft' | 'climb' | 'dive';
  spoofed: boolean;
  ricocheted: boolean;
  alwaysMiss: boolean;
  missSide: number;
  clusterCount: number;
  clusterRadius: number;
  clusterDamage: number;
  swarmPhase: number;
  hasAimPoint: boolean;
  aimPoint: Vector3;
  playerControlled: boolean;
  followPlayerDrone: boolean;
  swarmGroupId: number;
  fxScaleOverride: number;
  mirvCount: number;
  icbmPhase: 'cold' | 'boost' | 'dive';
  icbmApexY: number;
  nukeIslandId: IslandId | null;
  formationOffsetX: number;
  formationOffsetY: number;
  formationOffsetZ: number;
  fpvPhase: 'launch' | 'fly' | 'fall';
  fpvQuat: Quaternion;
  fpvYaw: number;
  fpvPitch: number;
  fpvRoll: number;
  fpvAimYaw: number;
  fpvAimPitch: number;
  fpvSpeed: number;
  manualDetonate: boolean;
}

export interface ActiveC4Pack {
  mesh: TransformNode;
  pos: Vector3;
  attachedVehicleId?: string;
  attachedLocalOffset?: Vector3;
  ownerId: string;
  team: Team;
}

const MAX_TRACER_INSTANCES = 256;

/**
 * True Ballistic & Guided Ordnance Engine:
 * - Zero-GC Fixed Pre-Allocated Projectile Pool (ZERO new Vector3 / object allocation / splice() per bullet!)
 * - Exact Orthonormal Velocity-Aligned Orientation (`orientQuatAlongDir`) across ALL bullets, rockets, missiles, shells, bombs & torpedoes!
 * - Multi-Part Compound Hitboxes: 7-part anatomical soldier hitboxes (head/chest/abdomen/arms/legs with real gaps) & 5–8 part sculpted 3D vehicle armor/weak-spot hitboxes (full yaw/pitch/roll + rotating turrets)!
 * - Grazing Heavy-Armor Ricochet Physics + Solid-Cover Blast Occlusion + Shockwave Impulse Jostle!
 * - Hardware Thin-Instanced Tapered Ballistic Tracers (ALL 160 US/RU rounds in 2 GPU draw calls!)
 */
export class WeaponBallistics {
  private pool: ActiveProjectile[] = [];
  private activeCount = 0;
  public c4Packs: ActiveC4Pack[] = [];
  public onNuclearIcbmImpact?: (islandId: IslandId, pos: Vector3, ownerId: string, team: Team) => void;

  private usTracerMat: StandardMaterial;
  private ruTracerMat: StandardMaterial;
  private usTracerMaster: Mesh;
  private ruTracerMaster: Mesh;
  private usTracerBuf = new Float32Array(MAX_TRACER_INSTANCES * 16);
  private ruTracerBuf = new Float32Array(MAX_TRACER_INSTANCES * 16);
  private tmpMat = new Matrix();
  private tmpQuat = new Quaternion();
  private tmpVehQuat = new Quaternion();
  private tmpVehInvQuat = new Quaternion();
  private tmpScale = new Vector3(1, 1, 1);
  private tmpDir = new Vector3();
  private tmpHitDir = new Vector3();
  private tmpNegDir = new Vector3();
  private tmpImpactPt = new Vector3();
  private tmpImpactNormal = new Vector3();
  private tmpReflectDir = new Vector3();
  private tmpRicoOrigin = new Vector3();
  private tmpBlastOrigin = new Vector3();
  private tmpPlayerEye = new Vector3();
  private tmpCenter = new Vector3();
  private tmpLocalA = new Vector3();
  private tmpLocalB = new Vector3();
  private tmpLocalN = new Vector3();
  private tmpWorldN = new Vector3();
  private tmpAB = new Vector3();
  private tmpAP = new Vector3();
  private tmpClosest = new Vector3();
  private tmpDesiredDir = new Vector3();
  private tmpTrailPos = new Vector3();
  private tmpColRes = { x: 0, z: 0, hit: false, normalX: 0, normalZ: 0 };
  private tmpSlabOut = { t: -1, nx: 0, ny: 0, nz: 0 };
  private tmpRayRes: { t: number; destructibleId: string | null } = { t: -1, destructibleId: null };
  private tmpWalkSurf = { y: 0, onBridge: false };
  private tmpSoldierHit: SoldierHitResult = {
    hit: false,
    t: 2,
    zone: 'chest',
    headshot: false,
    dmgMult: 1,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
  };
  private tmpVehHit: VehicleHitResult = {
    hit: false,
    t: 2,
    part: null,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
  };

  private rocketFlameOuterMat: StandardMaterial;
  private rocketFlameCoreMat: StandardMaterial;
  private shellTracerMat: StandardMaterial;
  private ordnanceMetalMat: PBRMaterial;
  private ordnanceOliveMat: PBRMaterial;
  private ordnanceBrassMat: PBRMaterial;
  private missileWhiteMat: PBRMaterial;
  private missileSeekerMat: PBRMaterial;
  private bombBandMat: PBRMaterial;
  private torpedoBodyMat: PBRMaterial;
  private grenadeMat: PBRMaterial;
  private c4Mat: PBRMaterial;
  private c4LedMat: StandardMaterial;
  private fpvFrameMat: PBRMaterial;
  private fpvLedMat: StandardMaterial;
  private clusterGlowMat: StandardMaterial;
  private projSeq = 0;

  // Player-steered FPV drone state (unrestricted 3D quaternion piloting + swarm handover + hold-cam)
  private fpvInput: PlayerFpvControlInput | null = null;
  private fpvDetonationSeq = 0;
  private fpvHandoverSeq = 0;
  private swarmGroupSeq = 0;
  private fpvMeshVisible = false;
  private lastFpvDetonation: PlayerFpvDetonationInfo | null = null;
  private readonly tmpFpvQuatState: PlayerFpvQuatState = { qx: 0, qy: 0, qz: 0, qw: 1, bankRoll: 0, speed: 0 };
  private readonly tmpQStepA: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
  private readonly tmpLocalFwdAxis = new Vector3(0, 0, 1);
  private readonly tmpQStepB: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
  private readonly tmpQCur: Quat4 = { x: 0, y: 0, z: 0, w: 1 };
  private readonly tmpVecFwd: Vec3Mut = { x: 0, y: 0, z: 1 };
  private readonly tmpVecRight: Vec3Mut = { x: 1, y: 0, z: 0 };
  private readonly tmpVecUp: Vec3Mut = { x: 0, y: 1, z: 0 };
  private readonly tmpRollQuat = new Quaternion();
  private readonly tmpFpvLeadPos = new Vector3();
  private readonly tmpFpvTelemetryPos = new Vector3();
  private readonly tmpFpvDetPos = new Vector3();
  private readonly tmpFpvDetDir = new Vector3();
  private fpvChassisProto: Mesh | null = null;
  private fpvLedProto: Mesh | null = null;
  private fpvVertexMat: PBRMaterial;
  private readonly fpvTelemetryObj: PlayerFpvTelemetry = {
    pos: new Vector3(),
    quat: Quaternion.Identity(),
    forward: new Vector3(0, 0, 1),
    up: new Vector3(0, 1, 0),
    right: new Vector3(1, 0, 0),
    yaw: 0,
    pitch: 0,
    roll: 0,
    speedMps: 0,
    speedKmh: 0,
    altM: 0,
    phase: 'launch',
    isClusterSwarm: false,
    wingmenAlive: 0,
    swarmRemaining: 0,
    handoverSeq: 0,
    batterySec: FPV_DRONE_LIMITS.MAX_FLIGHT_SEC,
    maxBatterySec: FPV_DRONE_LIMITS.MAX_FLIGHT_SEC,
    weaponName: '',
  };

  // Zero-GC pre-allocated ordnance mesh pools (eliminates runtime instantiate/dispose churn!)
  private ordnancePools: Record<Exclude<ProjectileKind, 'bullet'>, TransformNode[]> = {
    rocket: [],
    missile: [],
    tank_shell: [],
    bomb: [],
    grenade: [],
    torpedo: [],
    fpv_drone: [],
    cluster_bomblet: [],
    icbm: [],
  };

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vfx: VFXSystem,
    private audio: AudioManager
  ) {
    // Pre-allocate all projectile structs once at startup (ZERO per-shot heap allocations!)
    for (let i = 0; i < MAX_TRACER_INSTANCES; i++) {
      this.pool.push({
        mesh: null,
        pos: new Vector3(),
        prevPos: new Vector3(),
        vel: new Vector3(),
        gravity: 9.81,
        age: 0,
        maxAge: 2.6,
        damage: 0,
        headshotMult: 1,
        team: 'US',
        ownerId: '',
        weaponName: '',
        kind: 'bullet',
        splashRadius: 0,
        splashDamage: 0,
        vehicleDamageMult: 0.22,
        isPlayerOwned: false,
        snappedPlayer: false,
        guidance: 'none',
        lockTargetVehicleId: null,
        lockTargetSoldierId: null,
        cruiseSpeed: 0,
        tracerLengthScale: 1,
        trailTimer: 0,
        spinAngle: 0,
        topAttackPhase: 'soft',
        spoofed: false,
        ricocheted: false,
        alwaysMiss: false,
        missSide: 1,
        clusterCount: 0,
        clusterRadius: 0,
        clusterDamage: 0,
        swarmPhase: 0,
        hasAimPoint: false,
        aimPoint: new Vector3(),
        playerControlled: false,
        followPlayerDrone: false,
        swarmGroupId: 0,
        fxScaleOverride: 0,
        mirvCount: 0,
        icbmPhase: 'cold',
        icbmApexY: 175,
        nukeIslandId: null,
        formationOffsetX: 0,
        formationOffsetY: 0,
        formationOffsetZ: 0,
        fpvPhase: 'launch',
        fpvQuat: Quaternion.Identity(),
        fpvYaw: 0,
        fpvPitch: 0,
        fpvRoll: 0,
        fpvAimYaw: 0,
        fpvAimPitch: 0,
        fpvSpeed: 0,
        manualDetonate: false,
      });
    }

    // Realistic glowing HDR hot-core bullet tracers (bright golden-amber US / molten crimson-orange RU for daylight bloom!)
    this.usTracerMat = new StandardMaterial('tracer_us', this.scene);
    this.usTracerMat.emissiveColor = new Color3(1.95, 1.52, 0.68);
    this.usTracerMat.diffuseColor = Color3.Black();
    this.usTracerMat.disableLighting = true;
    this.usTracerMat.alpha = 0.96;

    this.ruTracerMat = new StandardMaterial('tracer_ru', this.scene);
    this.ruTracerMat.emissiveColor = new Color3(2.10, 0.68, 0.20);
    this.ruTracerMat.diffuseColor = Color3.Black();
    this.ruTracerMat.disableLighting = true;
    this.ruTracerMat.alpha = 0.96;

    // Sleek tapered ballistic ogive tracer needle pointing STRICTLY along +Z (nose sharp, tail tapered — ZERO flat bricks!)
    const buildTracerMaster = (name: string, mat: StandardMaterial): Mesh => {
      const nose = MeshBuilder.CreateCylinder(
        `${name}_n`,
        { diameterTop: 0.004, diameterBottom: 0.028, height: 0.42, tessellation: 6 },
        this.scene
      );
      nose.rotation.x = Math.PI * 0.5;
      nose.position.z = 0.48;
      const tail = MeshBuilder.CreateCylinder(
        `${name}_t`,
        { diameterTop: 0.026, diameterBottom: 0.004, height: 1.05, tessellation: 6 },
        this.scene
      );
      tail.rotation.x = Math.PI * 0.5;
      tail.position.z = -0.24;
      const merged = Mesh.MergeMeshes([nose, tail], true, true, undefined, false, false)!;
      merged.name = name;
      merged.material = mat;
      merged.isPickable = false;
      merged.alwaysSelectAsActiveMesh = true;
      return merged;
    };

    this.usTracerMaster = buildTracerMaster('us_tracer_thin_master', this.usTracerMat);
    this.usTracerMaster.thinInstanceSetBuffer('matrix', this.usTracerBuf, 16, false);
    this.usTracerMaster.thinInstanceCount = 0;

    this.ruTracerMaster = buildTracerMaster('ru_tracer_thin_master', this.ruTracerMat);
    this.ruTracerMaster.thinInstanceSetBuffer('matrix', this.ruTracerBuf, 16, false);
    this.ruTracerMaster.thinInstanceCount = 0;

    // Layered additive nozzle flame materials (crisp translucent incandescent plume instead of flat opaque orange blocks!)
    this.rocketFlameOuterMat = new StandardMaterial('rocket_flame_outer', this.scene);
    this.rocketFlameOuterMat.emissiveColor = new Color3(1.0, 0.48, 0.10);
    this.rocketFlameOuterMat.diffuseColor = Color3.Black();
    this.rocketFlameOuterMat.disableLighting = true;
    this.rocketFlameOuterMat.backFaceCulling = false;
    this.rocketFlameOuterMat.alpha = 0.62;
    this.rocketFlameOuterMat.alphaMode = 1; // Additive glow!

    this.rocketFlameCoreMat = new StandardMaterial('rocket_flame_core', this.scene);
    this.rocketFlameCoreMat.emissiveColor = new Color3(1.0, 0.96, 0.80);
    this.rocketFlameCoreMat.diffuseColor = Color3.Black();
    this.rocketFlameCoreMat.disableLighting = true;
    this.rocketFlameCoreMat.backFaceCulling = false;
    this.rocketFlameCoreMat.alpha = 0.90;
    this.rocketFlameCoreMat.alphaMode = 1;

    this.shellTracerMat = new StandardMaterial('shell_base_tracer', this.scene);
    this.shellTracerMat.emissiveColor = new Color3(1.0, 0.78, 0.34);
    this.shellTracerMat.diffuseColor = Color3.Black();
    this.shellTracerMat.disableLighting = true;
    this.shellTracerMat.alpha = 0.88;
    this.shellTracerMat.alphaMode = 1;

    this.ordnanceMetalMat = new PBRMaterial('ord_gunmetal_pbr', this.scene);
    this.ordnanceMetalMat.albedoColor = new Color3(0.24, 0.25, 0.27);
    this.ordnanceMetalMat.metallic = 0.78;
    this.ordnanceMetalMat.roughness = 0.32;

    this.ordnanceOliveMat = new PBRMaterial('ord_olive_pbr', this.scene);
    this.ordnanceOliveMat.albedoColor = new Color3(0.23, 0.28, 0.18);
    this.ordnanceOliveMat.metallic = 0.28;
    this.ordnanceOliveMat.roughness = 0.56;

    this.ordnanceBrassMat = new PBRMaterial('ord_brass_pbr', this.scene);
    this.ordnanceBrassMat.albedoColor = new Color3(0.76, 0.60, 0.26);
    this.ordnanceBrassMat.metallic = 0.86;
    this.ordnanceBrassMat.roughness = 0.28;

    this.missileWhiteMat = new PBRMaterial('msl_white_pbr', this.scene);
    this.missileWhiteMat.albedoColor = new Color3(0.84, 0.85, 0.82);
    this.missileWhiteMat.metallic = 0.22;
    this.missileWhiteMat.roughness = 0.40;

    this.missileSeekerMat = new PBRMaterial('msl_seeker_pbr', this.scene);
    this.missileSeekerMat.albedoColor = new Color3(0.10, 0.12, 0.14);
    this.missileSeekerMat.metallic = 0.72;
    this.missileSeekerMat.roughness = 0.18;

    this.bombBandMat = new PBRMaterial('bomb_band_pbr', this.scene);
    this.bombBandMat.albedoColor = new Color3(0.88, 0.74, 0.16);
    this.bombBandMat.metallic = 0.18;
    this.bombBandMat.roughness = 0.45;

    this.torpedoBodyMat = new PBRMaterial('torpedo_body_pbr', this.scene);
    this.torpedoBodyMat.albedoColor = new Color3(0.14, 0.22, 0.17);
    this.torpedoBodyMat.metallic = 0.58;
    this.torpedoBodyMat.roughness = 0.34;

    this.grenadeMat = new PBRMaterial('grenade_pbr', this.scene);
    this.grenadeMat.albedoColor = new Color3(0.20, 0.25, 0.16);
    this.grenadeMat.metallic = 0.25;
    this.grenadeMat.roughness = 0.72;

    this.c4Mat = new PBRMaterial('c4_pbr', this.scene);
    this.c4Mat.albedoColor = new Color3(0.38, 0.36, 0.30);
    this.c4Mat.metallic = 0.08;
    this.c4Mat.roughness = 0.85;

    this.c4LedMat = new StandardMaterial('c4_led_mat', this.scene);
    this.c4LedMat.emissiveColor = new Color3(1.0, 0.15, 0.08);
    this.c4LedMat.disableLighting = true;

    this.fpvFrameMat = new PBRMaterial('fpv_carbon_pbr', this.scene);
    this.fpvFrameMat.albedoColor = new Color3(0.11, 0.12, 0.14);
    this.fpvFrameMat.metallic = 0.55;
    this.fpvFrameMat.roughness = 0.36;

    this.fpvLedMat = new StandardMaterial('fpv_armed_led_mat', this.scene);
    this.fpvLedMat.emissiveColor = new Color3(2.4, 0.32, 0.12);
    this.fpvLedMat.diffuseColor = Color3.Black();
    this.fpvLedMat.disableLighting = true;

    this.clusterGlowMat = new StandardMaterial('cluster_bomblet_glow_mat', this.scene);
    this.clusterGlowMat.emissiveColor = new Color3(2.2, 0.92, 0.22);
    this.clusterGlowMat.diffuseColor = Color3.Black();
    this.clusterGlowMat.disableLighting = true;
    this.clusterGlowMat.alpha = 0.92;

    this.fpvVertexMat = new PBRMaterial('fpv_instanced_pbr', this.scene);
    this.fpvVertexMat.albedoColor = Color3.White();
    this.fpvVertexMat.metallic = 0.32;
    this.fpvVertexMat.roughness = 0.44;
    this.fpvVertexMat.maxSimultaneousLights = 2;

    this.buildFpvDronePrototypes();

    // Pre-warm ordnance pools (zero runtime GPU churn even for 30x Mothership Mega Swarms & MIRV ICBMs!)
    for (let i = 0; i < 8; i++) this.releaseOrdnanceMesh('rocket', this.createOrdnanceNode('rocket'));
    for (let i = 0; i < 16; i++) this.releaseOrdnanceMesh('missile', this.createOrdnanceNode('missile'));
    for (let i = 0; i < 6; i++) this.releaseOrdnanceMesh('tank_shell', this.createOrdnanceNode('tank_shell'));
    for (let i = 0; i < 6; i++) this.releaseOrdnanceMesh('torpedo', this.createOrdnanceNode('torpedo'));
    for (let i = 0; i < 4; i++) this.releaseOrdnanceMesh('bomb', this.createOrdnanceNode('bomb'));
    for (let i = 0; i < 4; i++) this.releaseOrdnanceMesh('grenade', this.createOrdnanceNode('grenade'));
    for (let i = 0; i < 36; i++) this.releaseOrdnanceMesh('fpv_drone', this.createOrdnanceNode('fpv_drone'));
    for (let i = 0; i < 96; i++) this.releaseOrdnanceMesh('cluster_bomblet', this.createOrdnanceNode('cluster_bomblet'));
    for (let i = 0; i < 8; i++) this.releaseOrdnanceMesh('icbm', this.createOrdnanceNode('icbm'));
  }

  /**
   * Bakes the 16-mesh fpv_drone.glb + underslung PG-7V warhead into ONE hardware-instanced vertex-colored prototype mesh
   * so an entire 30x Mega Swarm renders in 2 GPU draw calls instead of 540!
   */
  private buildFpvDronePrototypes(): void {
    const bakedParts: Mesh[] = [];
    const bakeColoredPart = (m: Mesh, fallbackR: number, fallbackG: number, fallbackB: number): void => {
      if (m.getTotalVertices() <= 0) return;
      let r = fallbackR;
      let g = fallbackG;
      let b = fallbackB;
      const mat = m.material;
      if (mat && 'albedoColor' in mat && mat.albedoColor instanceof Color3) {
        r = mat.albedoColor.r;
        g = mat.albedoColor.g;
        b = mat.albedoColor.b;
      } else if (mat && 'diffuseColor' in mat && mat.diffuseColor instanceof Color3) {
        r = mat.diffuseColor.r;
        g = mat.diffuseColor.g;
        b = mat.diffuseColor.b;
      }
      m.makeGeometryUnique();
      m.computeWorldMatrix(true);
      const negDet = m.getWorldMatrix().determinant() < 0;
      m.setParent(null);
      m.bakeCurrentTransformIntoVertices(false);
      if (negDet) m.flipFaces(false);
      m.overrideMaterialSideOrientation = 1;
      m.removeVerticesData(VertexBuffer.UVKind);
      m.removeVerticesData(VertexBuffer.UV2Kind);
      m.removeVerticesData(VertexBuffer.TangentKind);
      const vCount = m.getTotalVertices();
      const cols = new Float32Array(vCount * 4);
      for (let vi = 0; vi < vCount; vi++) {
        const off = vi * 4;
        cols[off] = r;
        cols[off + 1] = g;
        cols[off + 2] = b;
        cols[off + 3] = 1.0;
      }
      m.setVerticesData(VertexBuffer.ColorKind, cols, false);
      bakedParts.push(m);
    };

    const dInst = this.assets.instantiate('fpv_drone', 'fpv_proto_src', false, true);
    if (dInst) {
      // Strip the studio backdrop floor disc (`Circle.006`) baked into the Sketchfab model BEFORE measuring bounds!
      for (const dm of dInst.meshes) {
        if (dm.name.includes('Circle.006')) {
          dm.dispose(false, false);
        }
      }
      this.assets.normalizeTransform(dInst.root, {
        targetLength: 1.48,
        rotY: VERIFIED_MODEL_ROTY.fpv_drone ?? 0,
        groundAtZero: false,
      });
      dInst.root.computeWorldMatrix(true);
      for (const dm of dInst.meshes) {
        if (!dm.isDisposed() && dm instanceof Mesh && dm.getTotalVertices() > 0) {
          bakeColoredPart(dm, 0.24, 0.26, 0.30);
        }
      }
      dInst.root.dispose(false, false);
    } else {
      const body = MeshBuilder.CreateBox('fpv_p_body', { width: 0.26, height: 0.12, depth: 0.40 }, this.scene);
      body.position.set(0, 0.04, 0);
      const armA = MeshBuilder.CreateBox('fpv_p_armA', { width: 1.08, height: 0.04, depth: 0.065 }, this.scene);
      armA.rotation.y = Math.PI * 0.25;
      armA.position.y = 0.05;
      const armB = MeshBuilder.CreateBox('fpv_p_armB', { width: 1.08, height: 0.04, depth: 0.065 }, this.scene);
      armB.rotation.y = -Math.PI * 0.25;
      armB.position.y = 0.05;
      for (const m of [body, armA, armB]) bakeColoredPart(m, 0.14, 0.15, 0.17);
      const motorOffsets: [number, number][] = [
        [-0.38, 0.38],
        [0.38, 0.38],
        [-0.38, -0.38],
        [0.38, -0.38],
      ];
      for (let r = 0; r < motorOffsets.length; r++) {
        const [mx, mz] = motorOffsets[r];
        const disc = MeshBuilder.CreateCylinder(`fpv_p_rot_${r}`, { diameter: 0.42, height: 0.015, tessellation: 10 }, this.scene);
        disc.position.set(mx, 0.145, mz);
        bakeColoredPart(disc, 0.45, 0.50, 0.55);
      }
    }

    // Underslung PG-7V HEAT/HE warhead baked directly into the same single-draw-call prototype!
    const warhead = MeshBuilder.CreateCylinder(
      'fpv_p_wh',
      { diameterTop: 0.036, diameterBottom: 0.12, height: 0.40, tessellation: 10 },
      this.scene
    );
    warhead.rotation.x = Math.PI * 0.5;
    warhead.position.set(0, -0.055, 0.04);
    bakeColoredPart(warhead, 0.24, 0.30, 0.19);

    if (bakedParts.length > 0) {
      this.fpvVertexMat.backFaceCulling = false;
      const merged =
        bakedParts.length === 1
          ? bakedParts[0]
          : Mesh.MergeMeshes(bakedParts, true, true, undefined, false, false);
      if (merged) {
        merged.name = 'fpv_chassis_proto';
        merged.material = this.fpvVertexMat;
        merged.isPickable = false;
        merged.setEnabled(false);
        this.fpvChassisProto = merged;
      }
    }

    const led = MeshBuilder.CreateSphere('fpv_led_proto', { diameter: 0.068, segments: 6 }, this.scene);
    led.material = this.fpvLedMat;
    led.isPickable = false;
    led.setEnabled(false);
    this.fpvLedProto = led;
  }

  /**
   * 100% Exact Orthonormal Velocity Alignment in Babylon.js LH Space:
   * Maps local +Z (projectile nose) directly onto normalized direction (dx, dy, dz) with zero skew or gimbal flip!
   */
  private orientQuatAlongDir(dx: number, dy: number, dz: number, roll: number, out: Quaternion): void {
    const horiz = Math.hypot(dx, dz);
    const yaw = horiz > 1e-5 ? Math.atan2(dx, dz) : 0;
    const pitch = -Math.atan2(dy, horiz);
    Quaternion.RotationYawPitchRollToRef(yaw, pitch, roll, out);
  }

  private createMergedPart(
    name: string,
    parts: Mesh[],
    mat: PBRMaterial | StandardMaterial,
    parent: TransformNode
  ): Mesh {
    const m = parts.length === 1 ? parts[0] : Mesh.MergeMeshes(parts, true, true, undefined, false, false)!;
    m.name = name;
    m.material = mat;
    m.parent = parent;
    m.isPickable = false;
    m.alwaysSelectAsActiveMesh = true;
    return m;
  }

  private createOrdnanceNode(kind: Exclude<ProjectileKind, 'bullet'>): TransformNode {
    const seq = ++this.projSeq;
    const pivot = new TransformNode(`pool_${kind}_pivot_${seq}`, this.scene);
    pivot.rotationQuaternion = Quaternion.Identity();

    if (kind === 'rocket') {
      const rInst = this.assets.instantiate('weapon_rocket', `pool_rkt_${seq}`, false);
      if (rInst) {
        const rawNorm = this.assets.normalizeTransform(rInst.root, { targetHeight: 0.92, groundAtZero: false });
        if (rawNorm.size.y >= Math.max(rawNorm.size.x, rawNorm.size.z) * 1.15) {
          rInst.root.rotation.set(Math.PI * 0.5, 0, 0);
        } else {
          const rotY = this.assets.detectWeaponForwardRotY(rInst.root);
          this.assets.normalizeTransform(rInst.root, { targetLength: 0.92, rotY, groundAtZero: false });
          rInst.root.rotation.set(0, 0, 0);
        }
        rInst.root.parent = pivot;
        for (const rm of rInst.meshes) {
          rm.isPickable = false;
          rm.alwaysSelectAsActiveMesh = true;
        }
      } else {
        const nose = MeshBuilder.CreateCylinder(`rkt_n_${seq}`, { diameterTop: 0.015, diameterBottom: 0.11, height: 0.30, tessellation: 10 }, this.scene);
        nose.rotation.x = Math.PI * 0.5;
        nose.position.z = 0.32;
        const body = MeshBuilder.CreateCylinder(`rkt_b_${seq}`, { diameterTop: 0.11, diameterBottom: 0.055, height: 0.62, tessellation: 10 }, this.scene);
        body.rotation.x = Math.PI * 0.5;
        body.position.z = -0.14;
        this.createMergedPart(`pool_rkt_body_${seq}`, [nose, body], this.ordnanceOliveMat, pivot);
      }

      // Compact layered additive rocket nozzle flame (bright white core + translucent tapered amber cone at -Z!)
      const core = MeshBuilder.CreateCylinder(
        `pool_rkt_core_${seq}`,
        { diameterTop: 0.055, diameterBottom: 0.008, height: 0.24, tessellation: 8 },
        this.scene
      );
      core.rotation.x = Math.PI * 0.5;
      core.position.z = -0.56;
      this.createMergedPart(`pool_rkt_fcore_${seq}`, [core], this.rocketFlameCoreMat, pivot);

      const outer = MeshBuilder.CreateCylinder(
        `pool_rkt_outer_${seq}`,
        { diameterTop: 0.088, diameterBottom: 0.012, height: 0.52, tessellation: 8 },
        this.scene
      );
      outer.rotation.x = Math.PI * 0.5;
      outer.position.z = -0.72;
      this.createMergedPart(`pool_rkt_fouter_${seq}`, [outer], this.rocketFlameOuterMat, pivot);
      return pivot;
    }

    if (kind === 'missile') {
      // Authentic Guided Tactical Missile (Stinger SAM / Javelin ATGM / AGM-65 / Tomahawk) — nosecone strictly along +Z!
      const fus = MeshBuilder.CreateCylinder(
        `msl_fus_${seq}`,
        { diameter: 0.135, height: 1.32, tessellation: 10 },
        this.scene
      );
      fus.rotation.x = Math.PI * 0.5;
      fus.position.z = -0.02;

      const yellowBand = MeshBuilder.CreateCylinder(
        `msl_band_${seq}`,
        { diameter: 0.142, height: 0.10, tessellation: 10 },
        this.scene
      );
      yellowBand.rotation.x = Math.PI * 0.5;
      yellowBand.position.z = 0.34;

      const seeker = MeshBuilder.CreateCylinder(
        `msl_seek_${seq}`,
        { diameterTop: 0.018, diameterBottom: 0.135, height: 0.28, tessellation: 10 },
        this.scene
      );
      seeker.rotation.x = Math.PI * 0.5;
      seeker.position.z = 0.78;

      const metalParts: Mesh[] = [];
      // Cruciform aft stabilizing delta fins (-Z) & forward steering canards (+Z)
      for (const ang of [0, Math.PI * 0.5]) {
        const aftFin = MeshBuilder.CreateBox(`msl_afin_${seq}_${ang}`, { width: 0.42, height: 0.018, depth: 0.24 }, this.scene);
        aftFin.position.z = -0.54;
        aftFin.rotation.z = ang;
        metalParts.push(aftFin);

        const fwdFin = MeshBuilder.CreateBox(`msl_ffin_${seq}_${ang}`, { width: 0.24, height: 0.014, depth: 0.12 }, this.scene);
        fwdFin.position.z = 0.46;
        fwdFin.rotation.z = ang;
        metalParts.push(fwdFin);
      }
      const nozzle = MeshBuilder.CreateCylinder(
        `msl_noz_${seq}`,
        { diameterTop: 0.11, diameterBottom: 0.09, height: 0.12, tessellation: 8 },
        this.scene
      );
      nozzle.rotation.x = Math.PI * 0.5;
      nozzle.position.z = -0.72;
      metalParts.push(nozzle);

      this.createMergedPart(`pool_msl_white_${seq}`, [fus], this.missileWhiteMat, pivot);
      this.createMergedPart(`pool_msl_band_${seq}`, [yellowBand], this.bombBandMat, pivot);
      this.createMergedPart(`pool_msl_seek_${seq}`, [seeker], this.missileSeekerMat, pivot);
      this.createMergedPart(`pool_msl_fins_${seq}`, metalParts, this.ordnanceMetalMat, pivot);

      const core = MeshBuilder.CreateCylinder(
        `msl_fcore_${seq}`,
        { diameterTop: 0.075, diameterBottom: 0.01, height: 0.36, tessellation: 8 },
        this.scene
      );
      core.rotation.x = Math.PI * 0.5;
      core.position.z = -0.94;
      this.createMergedPart(`pool_msl_core_${seq}`, [core], this.rocketFlameCoreMat, pivot);

      const outer = MeshBuilder.CreateCylinder(
        `msl_fouter_${seq}`,
        { diameterTop: 0.125, diameterBottom: 0.014, height: 0.82, tessellation: 8 },
        this.scene
      );
      outer.rotation.x = Math.PI * 0.5;
      outer.position.z = -1.16;
      this.createMergedPart(`pool_msl_outer_${seq}`, [outer], this.rocketFlameOuterMat, pivot);
      return pivot;
    }

    if (kind === 'tank_shell') {
      // Authentic Fin-Stabilized APFSDS-T / 127mm Naval Shell (metallic dart/ogive + incandescent base tracer, ZERO glowing brick!)
      const ogive = MeshBuilder.CreateCylinder(
        `sh_ogive_${seq}`,
        { diameterTop: 0.014, diameterBottom: 0.115, height: 0.48, tessellation: 10 },
        this.scene
      );
      ogive.rotation.x = Math.PI * 0.5;
      ogive.position.z = 0.56;

      const body = MeshBuilder.CreateCylinder(
        `sh_body_${seq}`,
        { diameter: 0.115, height: 0.72, tessellation: 10 },
        this.scene
      );
      body.rotation.x = Math.PI * 0.5;
      body.position.z = -0.04;

      const fins: Mesh[] = [ogive, body];
      for (const ang of [0, Math.PI * 0.5]) {
        const fin = MeshBuilder.CreateBox(`sh_fin_${seq}_${ang}`, { width: 0.24, height: 0.014, depth: 0.18 }, this.scene);
        fin.position.z = -0.34;
        fin.rotation.z = ang;
        fins.push(fin);
      }
      this.createMergedPart(`pool_shell_metal_${seq}`, fins, this.ordnanceMetalMat, pivot);

      const brassBand = MeshBuilder.CreateCylinder(
        `sh_brass_${seq}`,
        { diameter: 0.122, height: 0.14, tessellation: 10 },
        this.scene
      );
      brassBand.rotation.x = Math.PI * 0.5;
      brassBand.position.z = 0.24;
      this.createMergedPart(`pool_shell_brass_${seq}`, [brassBand], this.ordnanceBrassMat, pivot);

      // Compact hot base-tracer flare streak trailing strictly behind the shell (-Z)
      const tracer = MeshBuilder.CreateCylinder(
        `sh_tracer_${seq}`,
        { diameterTop: 0.095, diameterBottom: 0.012, height: 1.45, tessellation: 8 },
        this.scene
      );
      tracer.rotation.x = Math.PI * 0.5;
      tracer.position.z = -1.12;
      this.createMergedPart(`pool_shell_tracer_${seq}`, [tracer], this.shellTracerMat, pivot);
      return pivot;
    }

    if (kind === 'torpedo') {
      // Sculpted Mk-48 / UGST Heavyweight Naval Torpedo (brass sonar dome at +Z, olive hull, bronze propeller shroud at -Z!)
      const nose = MeshBuilder.CreateSphere(
        `torp_nose_${seq}`,
        { diameterX: 0.44, diameterY: 0.44, diameterZ: 0.72, segments: 10 },
        this.scene
      );
      nose.position.z = 1.55;
      const propParts: Mesh[] = [nose];
      const shroud = MeshBuilder.CreateCylinder(
        `torp_shroud_${seq}`,
        { diameterTop: 0.36, diameterBottom: 0.32, height: 0.36, tessellation: 10 },
        this.scene
      );
      shroud.rotation.x = Math.PI * 0.5;
      shroud.position.z = -1.78;
      propParts.push(shroud);
      for (const ang of [0, Math.PI * 0.5]) {
        const fin = MeshBuilder.CreateBox(`torp_fin_${seq}_${ang}`, { width: 0.52, height: 0.03, depth: 0.34 }, this.scene);
        fin.position.z = -1.62;
        fin.rotation.z = ang;
        propParts.push(fin);
      }
      this.createMergedPart(`pool_torp_brass_${seq}`, propParts, this.ordnanceBrassMat, pivot);

      const hull = MeshBuilder.CreateCylinder(
        `torp_hull_${seq}`,
        { diameterTop: 0.44, diameterBottom: 0.40, height: 3.1, tessellation: 12 },
        this.scene
      );
      hull.rotation.x = Math.PI * 0.5;
      hull.position.z = 0.0;
      const tailCone = MeshBuilder.CreateCylinder(
        `torp_tail_${seq}`,
        { diameterTop: 0.40, diameterBottom: 0.22, height: 0.45, tessellation: 10 },
        this.scene
      );
      tailCone.rotation.x = Math.PI * 0.5;
      tailCone.position.z = -1.74;
      this.createMergedPart(`pool_torp_hull_${seq}`, [hull, tailCone], this.torpedoBodyMat, pivot);
      return pivot;
    }

    if (kind === 'bomb') {
      // Sculpted Olive-Drab Mk-82 500lb Aerial GP Bomb (tapered teardrop nose +Z, yellow HE stripe, box tail fins -Z!)
      const nose = MeshBuilder.CreateCylinder(
        `bomb_nose_${seq}`,
        { diameterTop: 0.04, diameterBottom: 0.36, height: 0.46, tessellation: 10 },
        this.scene
      );
      nose.rotation.x = Math.PI * 0.5;
      nose.position.z = 0.72;
      const body = MeshBuilder.CreateCylinder(
        `bomb_body_${seq}`,
        { diameterTop: 0.36, diameterBottom: 0.26, height: 1.04, tessellation: 10 },
        this.scene
      );
      body.rotation.x = Math.PI * 0.5;
      body.position.z = -0.02;
      const oliveParts: Mesh[] = [nose, body];
      for (const ang of [0, Math.PI * 0.5]) {
        const fin = MeshBuilder.CreateBox(`bomb_fin_${seq}_${ang}`, { width: 0.54, height: 0.028, depth: 0.42 }, this.scene);
        fin.position.z = -0.74;
        fin.rotation.z = ang;
        oliveParts.push(fin);
      }
      this.createMergedPart(`pool_bomb_olive_${seq}`, oliveParts, this.ordnanceOliveMat, pivot);

      const stripe = MeshBuilder.CreateCylinder(
        `bomb_stripe_${seq}`,
        { diameter: 0.368, height: 0.11, tessellation: 10 },
        this.scene
      );
      stripe.rotation.x = Math.PI * 0.5;
      stripe.position.z = 0.44;
      this.createMergedPart(`pool_bomb_stripe_${seq}`, [stripe], this.bombBandMat, pivot);
      return pivot;
    }

    if (kind === 'fpv_drone') {
      // Hardware-instanced single-mesh S9 quadcopter + PG-7V warhead & armed LED beacon (2 GPU draw calls for ALL 36 drones!)
      if (this.fpvChassisProto) {
        const inst = this.fpvChassisProto.createInstance(`pool_fpv_inst_${seq}`);
        inst.parent = pivot;
        inst.isPickable = false;
        inst.alwaysSelectAsActiveMesh = true;
      } else {
        const body = MeshBuilder.CreateBox(`fpv_body_${seq}`, { width: 0.26, height: 0.12, depth: 0.40 }, this.scene);
        this.createMergedPart(`pool_fpv_frame_${seq}`, [body], this.fpvFrameMat, pivot);
      }
      if (this.fpvLedProto) {
        const ledInst = this.fpvLedProto.createInstance(`pool_fpv_led_${seq}`);
        ledInst.position.set(0, 0.038, -0.15);
        ledInst.parent = pivot;
        ledInst.isPickable = false;
        ledInst.alwaysSelectAsActiveMesh = true;
      }
      return pivot;
    }

    if (kind === 'icbm') {
      // Multi-stage 4.8m Strategic Ballistic Missile (RT-2UTTH Topol-M / Minuteman style RV + booster plume!)
      const stage1 = MeshBuilder.CreateCylinder(
        `icbm_s1_${seq}`,
        { diameterTop: 0.56, diameterBottom: 0.62, height: 2.4, tessellation: 12 },
        this.scene
      );
      stage1.rotation.x = Math.PI * 0.5;
      stage1.position.z = -1.1;
      const finParts: Mesh[] = [stage1];
      for (let f = 0; f < 4; f++) {
        const fin = MeshBuilder.CreateBox(`icbm_fin_${seq}_${f}`, { width: 1.05, height: 0.045, depth: 0.65 }, this.scene);
        fin.position.z = -2.0;
        fin.rotation.z = f * Math.PI * 0.25;
        finParts.push(fin);
      }
      this.createMergedPart(`pool_icbm_s1_${seq}`, finParts, this.ordnanceOliveMat, pivot);

      const stage2 = MeshBuilder.CreateCylinder(
        `icbm_s2_${seq}`,
        { diameterTop: 0.48, diameterBottom: 0.56, height: 1.35, tessellation: 12 },
        this.scene
      );
      stage2.rotation.x = Math.PI * 0.5;
      stage2.position.z = 0.78;
      this.createMergedPart(`pool_icbm_s2_${seq}`, [stage2], this.missileWhiteMat, pivot);

      const rvCone = MeshBuilder.CreateCylinder(
        `icbm_rv_${seq}`,
        { diameterTop: 0.04, diameterBottom: 0.48, height: 1.25, tessellation: 12 },
        this.scene
      );
      rvCone.rotation.x = Math.PI * 0.5;
      rvCone.position.z = 2.08;
      this.createMergedPart(`pool_icbm_rv_${seq}`, [rvCone], this.missileSeekerMat, pivot);

      const outerFlame = MeshBuilder.CreateCylinder(
        `icbm_fl_o_${seq}`,
        { diameterTop: 0.68, diameterBottom: 0.08, height: 4.8, tessellation: 10 },
        this.scene
      );
      outerFlame.rotation.x = Math.PI * 0.5;
      outerFlame.position.z = -4.65;
      this.createMergedPart(`pool_icbm_fo_${seq}`, [outerFlame], this.rocketFlameOuterMat, pivot);

      const coreFlame = MeshBuilder.CreateCylinder(
        `icbm_fl_c_${seq}`,
        { diameterTop: 0.34, diameterBottom: 0.04, height: 3.1, tessellation: 8 },
        this.scene
      );
      coreFlame.rotation.x = Math.PI * 0.5;
      coreFlame.position.z = -3.85;
      this.createMergedPart(`pool_icbm_fc_${seq}`, [coreFlame], this.rocketFlameCoreMat, pivot);
      return pivot;
    }

    if (kind === 'cluster_bomblet') {
      // M77 / DPICM Cluster Submunition Bomblet with incandescent amber trail!
      const canister = MeshBuilder.CreateCylinder(
        `cl_can_${seq}`,
        { diameter: 0.16, height: 0.34, tessellation: 8 },
        this.scene
      );
      canister.rotation.x = Math.PI * 0.5;
      this.createMergedPart(`pool_cl_body_${seq}`, [canister], this.bombBandMat, pivot);

      const glow = MeshBuilder.CreateCylinder(
        `cl_glow_${seq}`,
        { diameterTop: 0.12, diameterBottom: 0.015, height: 0.72, tessellation: 6 },
        this.scene
      );
      glow.rotation.x = Math.PI * 0.5;
      glow.position.z = -0.48;
      this.createMergedPart(`pool_cl_glow_${seq}`, [glow], this.clusterGlowMat, pivot);
      return pivot;
    }

    // M67 Frag Grenade
    const gInst = this.assets.instantiate('weapon_grenade', `pool_frag_${seq}`, false);
    if (gInst) {
      this.assets.normalizeTransform(gInst.root, { targetHeight: 0.22, groundAtZero: false });
      gInst.root.parent = pivot;
      for (const gm of gInst.meshes) {
        gm.isPickable = false;
        gm.alwaysSelectAsActiveMesh = true;
      }
      return pivot;
    }
    const m = MeshBuilder.CreateSphere(`pool_frag_${seq}`, { diameter: 0.22, segments: 8 }, this.scene);
    this.createMergedPart(`pool_frag_m_${seq}`, [m], this.grenadeMat, pivot);
    return pivot;
  }

  private acquireOrdnanceMesh(kind: Exclude<ProjectileKind, 'bullet'>): TransformNode {
    const pool = this.ordnancePools[kind];
    const node = pool.length > 0 ? pool.pop()! : this.createOrdnanceNode(kind);
    node.setEnabled(true);
    return node;
  }

  private releaseOrdnanceMesh(kind: ProjectileKind, node: TransformNode | null): void {
    if (!node || kind === 'bullet') return;
    node.setEnabled(false);
    this.ordnancePools[kind].push(node);
  }

  /** O(1) zero-GC swap-pop removal from fixed pool */
  private despawnAt(index: number): void {
    const p = this.pool[index];
    this.releaseOrdnanceMesh(p.kind, p.mesh);
    p.mesh = null;
    const last = this.activeCount - 1;
    if (index !== last) {
      const tmp = this.pool[last];
      this.pool[last] = p;
      this.pool[index] = tmp;
    }
    this.activeCount = last;
  }

  /** Allocates a unique swarm group ID so Mothership/Carrier salvos stay linked until ALL drones die. */
  public allocateSwarmGroupId(): number {
    return ++this.swarmGroupSeq;
  }

  public spawn(spec: ProjectileSpawn): void {
    let slot: ActiveProjectile;
    if (this.activeCount >= MAX_TRACER_INSTANCES) {
      let evictIdx = 0;
      for (let i = 0; i < this.activeCount; i++) {
        if (!this.pool[i].playerControlled && !this.pool[i].followPlayerDrone && this.pool[i].kind !== 'icbm') {
          evictIdx = i;
          break;
        }
      }
      slot = this.pool[evictIdx];
      this.releaseOrdnanceMesh(slot.kind, slot.mesh);
      slot.mesh = null;
    } else {
      slot = this.pool[this.activeCount++];
    }

    const node: TransformNode | null = spec.kind === 'bullet' ? null : this.acquireOrdnanceMesh(spec.kind);
    this.tmpDir.copyFrom(spec.direction).normalize();
    const isPlayerFpv = Boolean(spec.playerControlled && spec.kind === 'fpv_drone');
    const isWingmanFpv = Boolean(spec.followPlayerDrone && spec.kind === 'fpv_drone');
    if (node) {
      node.position.copyFrom(spec.origin);
      if (!node.rotationQuaternion) node.rotationQuaternion = Quaternion.Identity();
      this.orientQuatAlongDir(this.tmpDir.x, this.tmpDir.y, this.tmpDir.z, 0, node.rotationQuaternion);
      node.setEnabled(isPlayerFpv ? this.fpvMeshVisible : true);
    }

    slot.mesh = node;
    slot.pos.copyFrom(spec.origin);
    slot.prevPos.copyFrom(spec.origin);
    const isGuaranteedPlayerMissile = spec.isPlayerOwned && spec.kind === 'missile' && !spec.alwaysMiss;
    const launchSpeed = isGuaranteedPlayerMissile ? PLAYER_MISSILE_SPEED_MPS : spec.speed;
    slot.vel.set(this.tmpDir.x * launchSpeed, this.tmpDir.y * launchSpeed, this.tmpDir.z * launchSpeed);
    slot.gravity = isGuaranteedPlayerMissile || isPlayerFpv || spec.kind === 'icbm' ? 0 : 9.81 * spec.gravityScale;
    slot.age = 0;
    slot.maxAge = isGuaranteedPlayerMissile
      ? Math.max(spec.maxAgeOverride ?? 0, 60.0)
      : isPlayerFpv || isWingmanFpv
      ? FPV_DRONE_LIMITS.MAX_FLIGHT_SEC
      : spec.maxAgeOverride ??
        (spec.kind === 'icbm'
          ? spec.nukeIslandId
            ? 28.0
            : 24.0
          : spec.kind === 'grenade'
          ? 2.4
          : spec.kind === 'cluster_bomblet'
          ? 2.8
          : spec.kind === 'fpv_drone'
          ? 14.0
          : spec.kind === 'bullet'
          ? 2.6
          : spec.kind === 'torpedo'
          ? 11.0
          : spec.kind === 'missile'
          ? spec.guidance && spec.guidance !== 'none'
            ? 25.0
            : 12.0
          : 6.5);
    slot.damage = spec.damage;
    slot.headshotMult = spec.headshotMult;
    slot.team = spec.team;
    slot.ownerId = spec.ownerId;
    slot.weaponName = spec.weaponName;
    slot.kind = spec.kind;
    slot.splashRadius = spec.splashRadius ?? 0;
    slot.splashDamage = spec.splashDamage ?? spec.damage;
    slot.vehicleDamageMult = spec.vehicleDamageMult ?? (spec.splashRadius ? 1.8 : 0.22);
    slot.isPlayerOwned = spec.isPlayerOwned;
    slot.snappedPlayer = false;
    slot.guidance = spec.guidance ?? 'none';
    slot.lockTargetVehicleId = spec.lockTargetVehicleId ?? null;
    slot.lockTargetSoldierId = null;
    slot.cruiseSpeed = spec.cruiseSpeed ?? spec.speed;
    slot.tracerLengthScale = spec.tracerLengthScale ?? (spec.damage >= 50 ? 1.45 : spec.splashRadius ? 1.65 : 1.0);
    slot.trailTimer = 0;
    slot.spinAngle = 0;
    slot.topAttackPhase = spec.guidance === 'top_attack' ? 'soft' : 'dive';
    slot.spoofed = false;
    slot.ricocheted = spec.ricocheted ?? false;
    slot.alwaysMiss = Boolean(spec.alwaysMiss);
    slot.missSide = Math.random() < 0.5 ? 1 : -1;
    slot.clusterCount = spec.clusterCount ?? 0;
    slot.clusterRadius = spec.clusterRadius ?? 14.0;
    slot.clusterDamage = spec.clusterDamage ?? 210;
    slot.swarmPhase = spec.swarmPhase ?? Math.random() * Math.PI * 2;
    slot.hasAimPoint = Boolean(spec.aimPoint);
    if (spec.aimPoint) {
      slot.aimPoint.copyFrom(spec.aimPoint);
    } else {
      slot.aimPoint.set(0, 0, 0);
    }
    slot.playerControlled = isPlayerFpv;
    slot.followPlayerDrone = isWingmanFpv;
    slot.swarmGroupId = spec.swarmGroupId ?? 0;
    slot.fxScaleOverride = spec.fxScaleOverride ?? 0;
    slot.mirvCount = spec.mirvCount ?? 0;
    slot.icbmPhase = spec.kind === 'icbm' ? (spec.mirvCount === -1 ? 'dive' : 'cold') : 'cold';
    slot.icbmApexY = spec.icbmApexY ?? Math.max(spec.origin.y + 155, 175);
    slot.nukeIslandId = spec.nukeIslandId ?? null;
    slot.formationOffsetX = spec.formationOffsetX ?? 0;
    slot.formationOffsetY = spec.formationOffsetY ?? 0;
    slot.formationOffsetZ = spec.formationOffsetZ ?? 0;
    const initYaw = spec.initialYaw ?? Math.atan2(this.tmpDir.x, this.tmpDir.z);
    const initPitch = spec.initialPitch ?? Math.asin(Math.max(-0.98, Math.min(0.98, this.tmpDir.y)));
    slot.fpvPhase = isPlayerFpv ? 'launch' : 'fly';
    Quaternion.RotationYawPitchRollToRef(initYaw, -initPitch, 0, slot.fpvQuat);
    slot.fpvYaw = initYaw;
    slot.fpvPitch = initPitch;
    slot.fpvRoll = 0;
    slot.fpvAimYaw = initYaw;
    slot.fpvAimPitch = initPitch;
    slot.fpvSpeed = isPlayerFpv ? 0 : launchSpeed;
    slot.manualDetonate = false;
  }

  /** Supplies the latest frame's direct player FPV steering input (UTG-style). */
  public setPlayerFpvInput(input: PlayerFpvControlInput | null): void {
    this.fpvInput = input;
  }

  private readonly nukeTelemetryOut: {
    islandId: IslandId;
    distM: number;
    etaSec: number;
    altM: number;
    phase: 'cold' | 'boost' | 'dive';
  } = { islandId: 'C', distM: 0, etaSec: 0, altM: 0, phase: 'cold' };

  /** Returns live telemetry for an airborne strategic nuclear ICBM targeting an island (zero-GC!). */
  public getActiveNuclearIcbmTelemetry(): {
    islandId: IslandId;
    distM: number;
    etaSec: number;
    altM: number;
    phase: 'cold' | 'boost' | 'dive';
  } | null {
    for (let i = 0; i < this.activeCount; i++) {
      const p = this.pool[i];
      if (p.kind === 'icbm' && p.nukeIslandId) {
        const dist = Vector3.Distance(p.pos, p.aimPoint);
        const spd = Math.max(80, p.vel.length());
        this.nukeTelemetryOut.islandId = p.nukeIslandId;
        this.nukeTelemetryOut.distM = dist;
        this.nukeTelemetryOut.etaSec = dist / spd + (p.icbmPhase === 'boost' ? 1.2 : 0);
        this.nukeTelemetryOut.altM = Math.max(0, p.pos.y);
        this.nukeTelemetryOut.phase = p.icbmPhase;
        return this.nukeTelemetryOut;
      }
    }
    return null;
  }

  /** Returns true while a player-steered FPV drone is currently airborne and linked. */
  public hasActivePlayerFpvDrone(): boolean {
    for (let i = 0; i < this.activeCount; i++) {
      if (this.pool[i].playerControlled) return true;
    }
    return false;
  }

  /** Shows/hides the player's real 3D FPV quadcopter mesh (visible in 3P 360° Chase & Alt Orbit, hidden in 1P Nose Goggles). */
  public setPlayerFpvMeshVisible(visible: boolean): void {
    this.fpvMeshVisible = visible;
    for (let i = 0; i < this.activeCount; i++) {
      const p = this.pool[i];
      if (p.playerControlled && p.mesh) {
        if (p.mesh.isEnabled() !== visible) p.mesh.setEnabled(visible);
      }
    }
  }

  /** Zero-GC live telemetry for the active player-steered FPV drone (or null if none linked). */
  public getPlayerFpvTelemetry(): PlayerFpvTelemetry | null {
    let lead: ActiveProjectile | null = null;
    for (let i = 0; i < this.activeCount; i++) {
      if (this.pool[i].playerControlled) {
        lead = this.pool[i];
        break;
      }
    }
    if (!lead) return null;
    let wingmen = 0;
    for (let i = 0; i < this.activeCount; i++) {
      const p = this.pool[i];
      if (p !== lead && p.followPlayerDrone && (lead.swarmGroupId === 0 || p.swarmGroupId === lead.swarmGroupId)) {
        wingmen++;
      }
    }
    const groundY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(lead.pos.x, lead.pos.z));
    this.tmpFpvTelemetryPos.copyFrom(lead.pos);
    this.tmpQCur.x = lead.fpvQuat.x;
    this.tmpQCur.y = lead.fpvQuat.y;
    this.tmpQCur.z = lead.fpvQuat.z;
    this.tmpQCur.w = lead.fpvQuat.w;
    quatRotateVec3ToRef(this.tmpQCur, 0, 0, 1, this.tmpVecFwd);
    quatRotateVec3ToRef(this.tmpQCur, 0, 1, 0, this.tmpVecUp);
    quatRotateVec3ToRef(this.tmpQCur, 1, 0, 0, this.tmpVecRight);

    const t = this.fpvTelemetryObj;
    t.pos.copyFrom(this.tmpFpvTelemetryPos);
    t.quat.copyFrom(lead.fpvQuat);
    t.forward.set(this.tmpVecFwd.x, this.tmpVecFwd.y, this.tmpVecFwd.z);
    t.up.set(this.tmpVecUp.x, this.tmpVecUp.y, this.tmpVecUp.z);
    t.right.set(this.tmpVecRight.x, this.tmpVecRight.y, this.tmpVecRight.z);
    t.yaw = Math.atan2(this.tmpVecFwd.x, this.tmpVecFwd.z);
    t.pitch = Math.asin(Math.max(-1, Math.min(1, this.tmpVecFwd.y)));
    t.roll = lead.fpvRoll;
    t.speedMps = lead.fpvSpeed;
    t.speedKmh = Math.round(lead.fpvSpeed * 3.6);
    t.altM = Math.max(0, Math.round(lead.pos.y - groundY));
    t.phase = lead.fpvPhase;
    t.isClusterSwarm = lead.clusterCount > 0;
    t.wingmenAlive = wingmen;
    t.swarmRemaining = 1 + wingmen;
    t.handoverSeq = this.fpvHandoverSeq;
    t.batterySec = Math.max(0, lead.maxAge - lead.age);
    t.maxBatterySec = lead.maxAge;
    t.weaponName = lead.weaponName;
    return t;
  }

  /** Returns the most recent player-piloted FPV detonation for the UTG post-impact hold-cam. */
  public getLastPlayerFpvDetonation(): PlayerFpvDetonationInfo | null {
    return this.lastFpvDetonation;
  }

  /** Cuts link on any active player-steered FPV drone immediately (death, exit vehicle, explicit F/E/Esc abort). */
  public abortPlayerFpvDrone(): void {
    let releasePos: Vector3 | null = null;
    for (let i = 0; i < this.activeCount; i++) {
      const p = this.pool[i];
      if (p.playerControlled) {
        p.playerControlled = false;
        p.fpvPhase = 'fall';
        p.gravity = 16.0;
        p.maxAge = Math.min(p.maxAge, p.age + 3.0);
        if (p.mesh) p.mesh.setEnabled(true);
        this.tmpQCur.x = p.fpvQuat.x;
        this.tmpQCur.y = p.fpvQuat.y;
        this.tmpQCur.z = p.fpvQuat.z;
        this.tmpQCur.w = p.fpvQuat.w;
        quatRotateVec3ToRef(this.tmpQCur, 0, 0, 1, this.tmpVecFwd);
        this.tmpFpvLeadPos.set(
          p.pos.x + this.tmpVecFwd.x * 60,
          Math.max(this.terrain.waterLevel, p.pos.y + this.tmpVecFwd.y * 60 - 6),
          p.pos.z + this.tmpVecFwd.z * 60
        );
        releasePos = this.tmpFpvLeadPos;
      }
    }
    if (releasePos) {
      this.releaseFormationWingmenToPoint(releasePos);
    }
    this.fpvInput = null;
  }

  /** Releases Mothership & Carrier formation wingmen into a high-speed cascading dive onto `impactPos`! */
  private releaseFormationWingmenToPoint(impactPos: Vector3): void {
    let idx = 0;
    for (let i = 0; i < this.activeCount; i++) {
      const w = this.pool[i];
      if (!w.followPlayerDrone) continue;
      w.followPlayerDrone = false;
      w.lockTargetVehicleId = null;
      w.lockTargetSoldierId = null;
      const k = idx++;
      const ang = k * 2.399963 + w.swarmPhase;
      const spread = 4.0 + (k % 3) * 4.2;
      const ax = impactPos.x + Math.cos(ang) * spread;
      const az = impactPos.z + Math.sin(ang) * spread;
      const surfY = Math.max(this.terrain.waterLevel + 0.35, this.terrain.getGroundHeightOnly(ax, az) + 0.5);
      const ay = Math.max(surfY, impactPos.y - 1.5 - (k % 2) * 1.2);
      w.hasAimPoint = true;
      w.aimPoint.set(ax, ay, az);
      w.cruiseSpeed = 220;
      w.maxAge = Math.min(w.maxAge, w.age + 4.5);
    }
  }

  public throwC4(origin: Vector3, dir: Vector3, ownerId: string, team: Team, vehicles: HitTargetVehicle[]): void {
    const reach = 4.5;
    const reachPos = origin.add(dir.scale(reach));
    let targetPos = reachPos.clone();

    // 1. Check if stuck onto a nearby vehicle's compound hull (classic Battlefield Jihad-Jeep / C4 tank kill!)
    let attachedVehicleId: string | undefined;
    let attachedLocalOffset: Vector3 | undefined;
    for (const v of vehicles) {
      if (!v.alive) continue;
      this.segmentIntersectsVehicleCompound(origin, reachPos, v, this.tmpVehHit);
      const tVeh = this.tmpVehHit.hit ? this.tmpVehHit.t : -1;
      if (tVeh >= 0 || Vector3.Distance(reachPos, v.position) < v.radius + 2.2) {
        if (tVeh >= 0) {
          targetPos = Vector3.Lerp(origin, reachPos, Math.max(0.15, tVeh - 0.04));
        }
        attachedVehicleId = v.id;
        // Convert world offset into vehicle-local coordinates so C4 rotates WITH the vehicle!
        const dx = targetPos.x - v.position.x;
        const dy = Math.max(0.4, Math.min(v.height, targetPos.y - v.position.y));
        const dz = targetPos.z - v.position.z;
        const cosY = Math.cos(v.yaw);
        const sinY = Math.sin(v.yaw);
        attachedLocalOffset = new Vector3(dx * cosY - dz * sinY, dy, dx * sinY + dz * cosY);
        break;
      }
    }

    // 2. If not stuck to a vehicle, stick onto any wall/crate/cover along the throw ray, else drop cleanly onto the ground!
    if (!attachedVehicleId) {
      const tWall = this.destruction.raycastColliders(origin, reachPos, true, false);
      if (tWall >= 0 && tWall <= 1) {
        const hitDist = Math.max(0.45, tWall * reach - 0.14);
        targetPos.set(origin.x + dir.x * hitDist, origin.y + dir.y * hitDist, origin.z + dir.z * hitDist);
        const groundY = this.terrain.getWalkableY(targetPos.x, origin.y, targetPos.z) + 0.08;
        if (targetPos.y < groundY) targetPos.y = groundY;
      } else {
        // Open air throw -> lands on walkable ground/bridge deck directly at throw landing point (NEVER floats frozen in mid-air!)
        const horizLen = Math.hypot(dir.x, dir.z);
        const throwDist = horizLen > 0.1 ? Math.min(reach, Math.max(1.8, reach * horizLen)) : 2.0;
        const gx = origin.x + (horizLen > 0.05 ? (dir.x / horizLen) * throwDist : 0);
        const gz = origin.z + (horizLen > 0.05 ? (dir.z / horizLen) * throwDist : 0);
        const groundY = this.terrain.getWalkableY(gx, origin.y, gz) + 0.08;
        targetPos.set(gx, groundY, gz);
      }
    }

    const packRoot = MeshBuilder.CreateBox(`c4_pack_${++this.projSeq}`, { width: 0.34, height: 0.10, depth: 0.22 }, this.scene);
    packRoot.position.copyFrom(targetPos);
    packRoot.material = this.c4Mat;
    packRoot.isPickable = false;

    const led = MeshBuilder.CreateBox(`c4_led_${this.projSeq}`, { width: 0.04, height: 0.03, depth: 0.04 }, this.scene);
    led.position.set(0.08, 0.06, 0.04);
    led.material = this.c4LedMat;
    led.parent = packRoot;
    led.isPickable = false;

    this.c4Packs.push({
      mesh: packRoot,
      pos: targetPos,
      attachedVehicleId,
      attachedLocalOffset,
      ownerId,
      team,
    });
  }

  public detonateC4(
    ownerId: string,
    soldiers: HitTargetSoldier[],
    vehicles: HitTargetVehicle[],
    playerPos: Vector3,
    onShake: (amt: number) => void
  ): number {
    let detonated = 0;
    for (let i = this.c4Packs.length - 1; i >= 0; i--) {
      const pack = this.c4Packs[i];
      if (pack.ownerId !== ownerId) continue;
      this.applyExplosion(
        pack.pos,
        16.5,
        340,
        2.8,
        pack.ownerId,
        pack.team,
        'C4 EXPLOSIVE',
        soldiers,
        vehicles,
        playerPos,
        onShake
      );
      pack.mesh.dispose();
      this.c4Packs.splice(i, 1);
      detonated++;
    }
    return detonated;
  }

  public applyExplosion(
    center: Vector3,
    radius: number,
    maxDamage: number,
    vehicleMult: number,
    attackerId: string,
    attackerTeam: Team,
    weaponName: string,
    soldiers: HitTargetSoldier[],
    vehicles: HitTargetVehicle[],
    playerPos: Vector3,
    onShake: (amt: number) => void,
    fxScaleOverride?: number,
    damageAllTeams = false,
    isWaterSurface = false,
    onPlayerSuppressed?: (intensity: number) => void,
    noEntityDamage = false,
    isDeath = false
  ): void {
    const scale = fxScaleOverride ?? (isDeath ? Math.max(2.8, radius / 6.0) : Math.min(2.75, Math.max(1.05, radius / 6.0)));
    const groundY = this.terrain.getGroundHeightOnly(center.x, center.z);
    const inOpenWater =
      isWaterSurface ||
      (center.y <= this.terrain.waterLevel + 1.1 && this.terrain.waterLevel - groundY > 0.8);

    if (inOpenWater) {
      // Open-water explosive impact: bold frothy geyser & blast fireball on projectile hits, massive towering plume on naval deaths!
      const geyserScale = isDeath ? Math.min(5.2, Math.max(2.6, radius / 4.0)) : Math.min(3.5, Math.max(1.35, radius / 4.2));
      this.tmpBlastOrigin.set(center.x, this.terrain.waterLevel, center.z);
      this.vfx.spawnWaterSplash(this.tmpBlastOrigin, geyserScale);
      if (isDeath || scale >= 0.95 || radius >= 7.0) {
        this.vfx.spawnExplosion(center, isDeath ? Math.min(4.2, scale) : Math.min(2.5, scale * 0.92), true, isDeath);
      }
    } else {
      this.vfx.spawnExplosion(center, scale, false, isDeath);
      if (center.y - groundY < Math.max(14, radius * 0.9)) {
        this.terrain.addBlastScorch(center.x, center.z, radius * (isDeath ? 0.92 : 0.62));
      }
    }

    const distToPlayer = Vector3.Distance(center, playerPos);
    this.audio.playExplosion(distToPlayer, inOpenWater && radius < 8 ? 0.55 : Math.min(2.8, scale));
    const shakeRange = Math.max(58, radius * 3.6);
    if (distToPlayer < shakeRange) {
      const prox = 1 - distToPlayer / shakeRange;
      onShake(Math.min(2.4, Math.max(0.18, prox * prox * 1.15 * Math.min(3.0, scale))));
      if (onPlayerSuppressed && distToPlayer < radius * 1.85) {
        const conc = (1 - distToPlayer / (radius * 1.85)) * Math.min(0.85, 0.38 * scale);
        if (conc > 0.08) onPlayerSuppressed(conc);
      }
    }

    if (noEntityDamage) return;

    // Damage destructible cover, explosive barrels & Comm Tower legs FIRST so shattered wooden crates pass shrapnel while surviving concrete buildings shield soldiers!
    this.destruction.applySplashDamage(center, radius * 1.15, maxDamage * 1.65);

    // Damage soldiers in blast radius with REAL solid-cover blast occlusion raycasts (zero-GC!)
    const envBlast = attackerId === 'environment';
    this.tmpBlastOrigin.set(center.x, center.y + 0.35, center.z);
    for (let si = 0; si < soldiers.length; si++) {
      const s = soldiers[si];
      if (!s.alive) continue;
      if (!envBlast && s.team === attackerTeam && !s.isPlayer) continue;
      this.tmpCenter.set(s.position.x, s.position.y + (s.isCrouching ? 0.68 : 1.05), s.position.z);
      const d = Vector3.Distance(center, this.tmpCenter);
      if (d <= radius) {
        // Real solid-wall blast shielding: intact concrete walls/buildings block lethal shrapnel, leaving 0.22x concussive overpressure!
        let coverMult = 1.0;
        if (d > 1.8) {
          const tCover = this.destruction.raycastColliders(this.tmpBlastOrigin, this.tmpCenter, true, false);
          if (tCover >= 0 && tCover < 0.96) {
            coverMult = 0.22;
          }
        }
        // Realistic inverse-pressure dropoff (deadly near core, tapering toward blast rim)
        const normD = d / Math.max(0.5, radius);
        const dmg = maxDamage * Math.pow(Math.max(0.08, 1 - normD * 0.78), 1.35) * coverMult;
        this.tmpHitDir.set(this.tmpCenter.x - center.x, this.tmpCenter.y - center.y, this.tmpCenter.z - center.z);
        if (this.tmpHitDir.lengthSquared() < 1e-4) this.tmpHitDir.set(0, 1, 0);
        else this.tmpHitDir.normalize();
        s.onHit(dmg, false, attackerId, weaponName, this.tmpHitDir, 'chest');
      }
    }

    // Damage AND shock-jostle nearby vehicles in blast radius (strictly bounded 3D vehicle extents — never infinite vertical sphere!)
    for (let vi = 0; vi < vehicles.length; vi++) {
      const v = vehicles[vi];
      if (!v.alive) continue;
      const hw = v.halfWidth ?? v.radius * 0.62;
      const hl = v.halfLength ?? v.radius * 0.85;
      const dx = Math.max(0, Math.abs(center.x - v.position.x) - hw);
      const dz = Math.max(0, Math.abs(center.z - v.position.z) - hl);
      const minY = v.position.y - 0.35;
      const maxY = v.position.y + Math.max(1.8, v.height);
      const dy = center.y < minY ? minY - center.y : center.y > maxY ? center.y - maxY : 0;
      const dSurf = Math.hypot(dx, dy, dz);
      if (dSurf <= radius) {
        const falloff = Math.max(0.32, 1 - (dSurf / (radius + 1)) * 0.74);
        const dCenter = Vector3.Distance(center, v.position);
        // Physical shockwave overpressure jostle on ALL nearby vehicles (even friendly jeeps/choppers rock from near blasts!)
        if (v.applyBlastImpulse && dCenter > 0.5) {
          const invD = 1 / dCenter;
          const massMult = v.type === 'jeep' ? 1.45 : v.type === 'helicopter' ? 1.15 : 0.72;
          const push = Math.min(14.5, (maxDamage / 46) * falloff * massMult);
          v.applyBlastImpulse(
            (v.position.x - center.x) * invD * push,
            Math.min(4.2, push * 0.28),
            (v.position.z - center.z) * invD * push
          );
        }
        if (!damageAllTeams && !envBlast && v.team === attackerTeam) continue;
        v.onHit(maxDamage * vehicleMult * falloff, attackerId, weaponName, center, false);
      }
    }
  }

  public update(
    dt: number,
    soldiers: HitTargetSoldier[],
    vehicles: HitTargetVehicle[],
    playerPos: Vector3,
    onPlayerSuppressed: (intensity: number) => void,
    onShake: (amt: number) => void
  ): void {
    // Keep stuck C4 packs attached AND rotated cleanly with moving vehicles!
    for (let ci = 0; ci < this.c4Packs.length; ci++) {
      const pack = this.c4Packs[ci];
      if (pack.attachedVehicleId && pack.attachedLocalOffset) {
        for (let vi = 0; vi < vehicles.length; vi++) {
          const veh = vehicles[vi];
          if (veh.id === pack.attachedVehicleId && veh.alive) {
            const cosY = Math.cos(veh.yaw);
            const sinY = Math.sin(veh.yaw);
            const lx = pack.attachedLocalOffset.x;
            const ly = pack.attachedLocalOffset.y;
            const lz = pack.attachedLocalOffset.z;
            pack.pos.set(
              veh.position.x + lx * cosY + lz * sinY,
              veh.position.y + ly,
              veh.position.z - lx * sinY + lz * cosY
            );
            pack.mesh.position.copyFrom(pack.pos);
            pack.mesh.rotation.y = veh.yaw;
            break;
          }
        }
      }
    }

    this.tmpPlayerEye.set(playerPos.x, playerPos.y + 1.5, playerPos.z);
    let usTracerCount = 0;
    let ruTracerCount = 0;

    // Locate the active player-steered FPV lead drone once (zero-GC) so Mothership wingmen can fly in V-formation!
    let fpvLead: ActiveProjectile | null = null;
    for (let li = 0; li < this.activeCount; li++) {
      if (this.pool[li].playerControlled) {
        fpvLead = this.pool[li];
        break;
      }
    }

    for (let i = this.activeCount - 1; i >= 0; i--) {
      const p = this.pool[i];
      p.age += dt;
      p.prevPos.copyFrom(p.pos);

      // 1. Realistic Aerodynamic Drag, Rocket Motor Boost & Guided Stinger/Javelin Flight Profiles!
      const altGrav = p.gravity * getAltitudeGravityScale(p.pos.y);
      const isGuaranteedPlayerMissile = p.isPlayerOwned && p.kind === 'missile' && !p.alwaysMiss;
      let lockedVeh: HitTargetVehicle | null = null;
      let lockedSoldier: HitTargetSoldier | null = null;

      let stepAlreadyApplied = false;
      if (p.kind === 'bullet') {
        // Subtle aerodynamic drag + realistic ballistic gravity curve
        const drag = Math.exp(-0.08 * dt);
        p.vel.x *= drag;
        p.vel.z *= drag;
        p.vel.y = p.vel.y * drag - altGrav * dt;
      } else if (p.kind === 'rocket') {
        // Rocket motor boost acceleration over first 0.45s, then smooth ballistic coast!
        if (p.age < 0.45) {
          const curSpd = p.vel.length();
          if (curSpd > 0.5) {
            const targetSpd = Math.min(p.cruiseSpeed * 1.28, curSpd + 42 * dt);
            p.vel.scaleInPlace(targetSpd / curSpd);
          }
        }
        p.vel.y -= altGrav * dt;
      } else if (p.kind === 'missile') {
        if (isGuaranteedPlayerMissile) {
          // Player missiles: 500 m/s, instant turn, 100% perfect tracking, immune to flares & obstacles!
          p.spoofed = false;
          if (p.lockTargetVehicleId) {
            for (let vi = 0; vi < vehicles.length; vi++) {
              const tv = vehicles[vi];
              if (tv.id === p.lockTargetVehicleId && tv.alive && (tv.team === null || tv.team !== p.team)) {
                lockedVeh = tv;
                break;
              }
            }
          }
          if (!lockedVeh && p.lockTargetSoldierId) {
            for (let si = 0; si < soldiers.length; si++) {
              const s = soldiers[si];
              if (s.id === p.lockTargetSoldierId && s.alive && s.team !== p.team && s.id !== p.ownerId) {
                lockedSoldier = s;
                break;
              }
            }
          }

          // Auto-acquire or re-acquire best live enemy (vehicle or soldier) along aim line / nearest
          if (!lockedVeh && !lockedSoldier) {
            const vLen = p.vel.length() || 1;
            const fx = p.vel.x / vLen;
            const fy = p.vel.y / vLen;
            const fz = p.vel.z / vLen;
            let bestVeh: HitTargetVehicle | null = null;
            let bestVehScore = Infinity;
            for (let vi = 0; vi < vehicles.length; vi++) {
              const tv = vehicles[vi];
              if (!tv.alive || tv.team === null || tv.team === p.team) continue;
              const dx = tv.position.x - p.pos.x;
              const dy = tv.position.y + tv.height * 0.5 - p.pos.y;
              const dz = tv.position.z - p.pos.z;
              const d = Math.hypot(dx, dy, dz);
              const dot = d > 0.01 ? (dx * fx + dy * fy + dz * fz) / d : 1;
              const angPen = Math.max(0.05, 1.0 - dot);
              const score = d * (0.25 + 1.8 * angPen);
              if (score < bestVehScore) {
                bestVehScore = score;
                bestVeh = tv;
              }
            }
            let bestSol: HitTargetSoldier | null = null;
            let bestSolScore = Infinity;
            for (let si = 0; si < soldiers.length; si++) {
              const s = soldiers[si];
              if (!s.alive || s.team === p.team || s.id === p.ownerId) continue;
              const dx = s.position.x - p.pos.x;
              const dy = s.position.y + 1.05 - p.pos.y;
              const dz = s.position.z - p.pos.z;
              const d = Math.hypot(dx, dy, dz);
              const dot = d > 0.01 ? (dx * fx + dy * fy + dz * fz) / d : 1;
              const angPen = Math.max(0.05, 1.0 - dot);
              const score = d * (0.35 + 1.8 * angPen) * 1.15;
              if (score < bestSolScore) {
                bestSolScore = score;
                bestSol = s;
              }
            }

            if (bestVeh && (!bestSol || bestVehScore <= bestSolScore)) {
              lockedVeh = bestVeh;
              p.lockTargetVehicleId = bestVeh.id;
              p.lockTargetSoldierId = null;
              if (p.guidance === 'none') p.guidance = 'homing_all';
            } else if (bestSol) {
              lockedSoldier = bestSol;
              p.lockTargetSoldierId = bestSol.id;
              p.lockTargetVehicleId = null;
              if (p.guidance === 'none') p.guidance = 'homing_all';
            }
          }

          if (lockedVeh || lockedSoldier) {
            const tx = lockedVeh ? lockedVeh.position.x : lockedSoldier!.position.x;
            const ty = lockedVeh
              ? lockedVeh.position.y + lockedVeh.height * 0.5
              : lockedSoldier!.position.y + 1.05;
            const tz = lockedVeh ? lockedVeh.position.z : lockedSoldier!.position.z;
            const dx = tx - p.pos.x;
            const dy = ty - p.pos.y;
            const dz = tz - p.pos.z;
            const dist = Math.hypot(dx, dy, dz);
            const missileSpd = PLAYER_MISSILE_SPEED_MPS;
            if (dist > 1e-4) {
              const inv = 1 / dist;
              p.vel.set(dx * inv * missileSpd, dy * inv * missileSpd, dz * inv * missileSpd);
            }
            if (shouldPlayerMissileSnapHit(dist, missileSpd, dt)) {
              p.pos.set(tx, ty, tz);
            } else {
              p.pos.x += p.vel.x * dt;
              p.pos.y += p.vel.y * dt;
              p.pos.z += p.vel.z * dt;
            }
            stepAlreadyApplied = true;
          } else {
            const curSpd = p.vel.length();
            if (curSpd > 0.1) p.vel.scaleInPlace(PLAYER_MISSILE_SPEED_MPS / curSpd);
          }
        } else {
          // AI / Enemy missiles (with flare / IR smoke countermeasure spoofing & alwaysMiss breakaway)
          if (p.lockTargetVehicleId && !p.spoofed) {
            for (let vi = 0; vi < vehicles.length; vi++) {
              const tv = vehicles[vi];
              if (tv.id === p.lockTargetVehicleId && tv.alive) {
                if (tv.cmActive) {
                  p.spoofed = true;
                  p.vel.x += (Math.random() - 0.5) * 48;
                  p.vel.y += 28;
                  p.vel.z += (Math.random() - 0.5) * 48;
                } else {
                  lockedVeh = tv;
                }
                break;
              }
            }
          }

          const targetVeh = lockedVeh;
          if ((p.guidance === 'homing_air' || p.guidance === 'homing_all') && targetVeh) {
            const dist = Vector3.Distance(p.pos, targetVeh.position);
            const maxSpd = p.guidance === 'homing_all' ? 205 : 195;
            const curSpd = Math.min(maxSpd, Math.max(p.vel.length(), 78) + 165 * dt);
            const leadT = Math.min(1.15, dist / Math.max(70, curSpd));
            const vx = targetVeh.velocity ? targetVeh.velocity.x : 0;
            const vy = targetVeh.velocity ? targetVeh.velocity.y : 0;
            const vz = targetVeh.velocity ? targetVeh.velocity.z : 0;
            let handledAlwaysMiss = false;
            if (p.alwaysMiss) {
              const dxT = targetVeh.position.x - p.pos.x;
              const dzT = targetVeh.position.z - p.pos.z;
              const hLen = Math.hypot(dxT, dzT);
              const rx = hLen > 0.01 ? -dzT / hLen : 1;
              const rz = hLen > 0.01 ? dxT / hLen : 0;
              const safeOffset = Math.max(24, p.splashRadius + targetVeh.radius + 10);
              if (dist < safeOffset + 16) {
                p.spoofed = true;
                p.vel.x += rx * p.missSide * 42;
                p.vel.y += 24;
                p.vel.z += rz * p.missSide * 42;
                handledAlwaysMiss = true;
              } else {
                this.tmpDesiredDir.set(
                  targetVeh.position.x + vx * leadT + rx * p.missSide * safeOffset - p.pos.x,
                  targetVeh.position.y + Math.max(12, targetVeh.height + 8) + vy * leadT - p.pos.y,
                  targetVeh.position.z + vz * leadT + rz * p.missSide * safeOffset - p.pos.z
                );
              }
            } else {
              this.tmpDesiredDir.set(
                targetVeh.position.x + vx * leadT - p.pos.x,
                targetVeh.position.y + targetVeh.height * 0.52 + vy * leadT - p.pos.y,
                targetVeh.position.z + vz * leadT - p.pos.z
              );
            }
            if (!handledAlwaysMiss && this.tmpDesiredDir.lengthSquared() > 1e-4) {
              this.tmpDesiredDir.normalize();
              const curDirLen = p.vel.length() || 1;
              this.tmpDir.set(p.vel.x / curDirLen, p.vel.y / curDirLen, p.vel.z / curDirLen);
              if (dist > 25) {
                const aheadX = p.pos.x + this.tmpDir.x * 18;
                const aheadZ = p.pos.z + this.tmpDir.z * 18;
                const minSafeY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(aheadX, aheadZ)) + 4.5;
                if (p.pos.y < minSafeY) {
                  this.tmpDesiredDir.y = Math.max(this.tmpDesiredDir.y, 0.34);
                  this.tmpDesiredDir.normalize();
                }
              }
              const alignDot = Vector3.Dot(this.tmpDir, this.tmpDesiredDir);
              if (alignDot < -0.95) {
                this.tmpDesiredDir.y += 0.55;
                this.tmpDesiredDir.normalize();
              }
              const steerRate = 1 - Math.exp(-16.0 * dt);
              this.tmpDir.x += (this.tmpDesiredDir.x - this.tmpDir.x) * steerRate;
              this.tmpDir.y += (this.tmpDesiredDir.y - this.tmpDir.y) * steerRate;
              this.tmpDir.z += (this.tmpDesiredDir.z - this.tmpDir.z) * steerRate;
              if (this.tmpDir.lengthSquared() < 1e-5) {
                this.tmpDir.copyFrom(this.tmpDesiredDir);
              } else {
                this.tmpDir.normalize();
              }
              p.vel.set(this.tmpDir.x * curSpd, this.tmpDir.y * curSpd, this.tmpDir.z * curSpd);
            }
          } else if (p.guidance === 'top_attack' && targetVeh) {
            let spoofedTopAttack = false;
            if (p.alwaysMiss) {
              const distTop = Vector3.Distance(p.pos, targetVeh.position);
              if (distTop < Math.max(36, p.splashRadius + targetVeh.radius + 16)) {
                const dxT = targetVeh.position.x - p.pos.x;
                const dzT = targetVeh.position.z - p.pos.z;
                const hLen = Math.hypot(dxT, dzT);
                const rx = hLen > 0.01 ? -dzT / hLen : 1;
                const rz = hLen > 0.01 ? dxT / hLen : 0;
                p.spoofed = true;
                p.vel.x += rx * p.missSide * 42;
                p.vel.y += 24;
                p.vel.z += rz * p.missSide * 42;
                spoofedTopAttack = true;
              }
            }
            if (!spoofedTopAttack) {
              const tx0 = targetVeh.position.x;
              const ty0 = targetVeh.position.y + targetVeh.height * 0.58;
              const tz0 = targetVeh.position.z;
              const horizDist = Math.hypot(tx0 - p.pos.x, tz0 - p.pos.z);

              if (p.topAttackPhase === 'soft') {
                p.vel.y -= 4.5 * dt;
                if (p.age >= 0.22) {
                  p.topAttackPhase = horizDist > 26 ? 'climb' : 'dive';
                }
              } else {
                const apexY = Math.max(ty0 + 38, p.pos.y + 4);
                if (p.topAttackPhase === 'climb' && (horizDist <= 34 || p.pos.y >= ty0 + 36 || p.age > 1.35)) {
                  p.topAttackPhase = 'dive';
                }
                const curSpd = Math.min(p.topAttackPhase === 'dive' ? 145 : 108, Math.max(p.vel.length(), 42) + 135 * dt);
                const dist = Vector3.Distance(p.pos, targetVeh.position);
                if (p.topAttackPhase === 'climb') {
                  const climbFraction = Math.min(0.65, 22 / Math.max(25, horizDist));
                  const aimX = p.pos.x + (tx0 - p.pos.x) * Math.max(0.35, climbFraction);
                  const aimZ = p.pos.z + (tz0 - p.pos.z) * Math.max(0.35, climbFraction);
                  this.tmpDesiredDir.set(aimX - p.pos.x, apexY - p.pos.y, aimZ - p.pos.z).normalize();
                } else {
                  const leadT = Math.min(0.65, dist / Math.max(70, curSpd));
                  const vx = targetVeh.velocity ? targetVeh.velocity.x : 0;
                  const vy = targetVeh.velocity ? targetVeh.velocity.y : 0;
                  const vz = targetVeh.velocity ? targetVeh.velocity.z : 0;
                  this.tmpDesiredDir
                    .set(tx0 + vx * leadT - p.pos.x, ty0 + vy * leadT - p.pos.y, tz0 + vz * leadT - p.pos.z)
                    .normalize();
                }
                const curDirLen = p.vel.length() || 1;
                const steerRate = 1 - Math.exp(-(p.topAttackPhase === 'dive' ? 15.5 : 8.5) * dt);
                this.tmpDir.set(p.vel.x / curDirLen, p.vel.y / curDirLen, p.vel.z / curDirLen);
                this.tmpDir.x += (this.tmpDesiredDir.x - this.tmpDir.x) * steerRate;
                this.tmpDir.y += (this.tmpDesiredDir.y - this.tmpDir.y) * steerRate;
                this.tmpDir.z += (this.tmpDesiredDir.z - this.tmpDir.z) * steerRate;
                if (this.tmpDir.lengthSquared() < 1e-5) {
                  this.tmpDir.copyFrom(this.tmpDesiredDir);
                } else {
                  this.tmpDir.normalize();
                }
                p.vel.set(this.tmpDir.x * curSpd, this.tmpDir.y * curSpd, this.tmpDir.z * curSpd);
              }
            }
          } else {
            // Unguided / spoofed AI missile burnout
            if (p.age < 0.7) {
              const curSpd = p.vel.length();
              if (curSpd > 1) {
                const nextSpd = Math.min(Math.max(115, p.cruiseSpeed), curSpd + 65 * dt);
                p.vel.scaleInPlace(nextSpd / curSpd);
              }
            }
            p.vel.y -= altGrav * dt;
          }
        }
      } else if (p.kind === 'icbm') {
        // 3-Phase Strategic Ballistic Missile (cold launch pop -> boost climb -> apogee MIRV split / hypersonic terminal dive!)
        const tx = p.hasAimPoint ? p.aimPoint.x : p.pos.x + p.vel.x * 2.5;
        const ty = p.hasAimPoint ? p.aimPoint.y : this.terrain.getGroundHeightOnly(p.pos.x, p.pos.z);
        const tz = p.hasAimPoint ? p.aimPoint.z : p.pos.z + p.vel.z * 2.5;
        if (p.icbmPhase === 'cold') {
          p.vel.set(0, 26, 0);
          if (p.age >= 0.45) {
            p.icbmPhase = 'boost';
            this.vfx.spawnImpact(p.pos, Vector3.UpReadOnly, 'dirt');
          }
        } else if (p.icbmPhase === 'boost') {
          const hDx = tx - p.pos.x;
          const hDz = tz - p.pos.z;
          const hDist = Math.hypot(hDx, hDz) || 1;
          // Arc steeply upward while leaning toward target zone
          const climbY = p.icbmApexY - p.pos.y;
          const climbWeight = Math.max(0.18, Math.min(2.2, climbY / 55));
          this.tmpDesiredDir.set((hDx / hDist) * 0.65, climbWeight, (hDz / hDist) * 0.65).normalize();
          const curSpd = Math.min(168, Math.max(48, p.vel.length() + 145 * dt));
          const vLen = p.vel.length() || 1;
          const steer = 1 - Math.exp(-3.8 * dt);
          this.tmpDir.set(p.vel.x / vLen, p.vel.y / vLen, p.vel.z / vLen);
          this.tmpDir.x += (this.tmpDesiredDir.x - this.tmpDir.x) * steer;
          this.tmpDir.y += (this.tmpDesiredDir.y - this.tmpDir.y) * steer;
          this.tmpDir.z += (this.tmpDesiredDir.z - this.tmpDir.z) * steer;
          this.tmpDir.normalize();
          p.vel.set(this.tmpDir.x * curSpd, this.tmpDir.y * curSpd, this.tmpDir.z * curSpd);

          if (p.pos.y >= p.icbmApexY - 12 || p.age >= 2.6 || hDist < 42) {
            if (p.mirvCount > 0) {
              // MIRV Bus Separation! Split into 5 hypersonic independently targeted warheads fanning across target zone!
              const splitN = p.mirvCount;
              const splitOriginX = p.pos.x;
              const splitOriginY = p.pos.y;
              const splitOriginZ = p.pos.z;
              const splitTeam = p.team;
              const splitOwner = p.ownerId;
              const splitWpn = p.weaponName;
              const splitPlayer = p.isPlayerOwned;
              const splitMiss = p.alwaysMiss;
              p.mirvCount = 0;
              this.vfx.spawnExplosion(p.pos, 1.35, false, false);
              for (let mi = 0; mi < splitN; mi++) {
                const ang = (mi / splitN) * Math.PI * 2 + 0.35;
                const spreadR = mi === 0 ? 0 : 28 + (mi % 2) * 14;
                const mtX = tx + Math.cos(ang) * spreadR;
                const mtZ = tz + Math.sin(ang) * spreadR;
                const mtY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(mtX, mtZ));
                this.tmpBlastOrigin.set(
                  splitOriginX + Math.cos(ang) * 2.5,
                  splitOriginY,
                  splitOriginZ + Math.sin(ang) * 2.5
                );
                this.tmpReflectDir.set(mtX - splitOriginX, mtY - splitOriginY, mtZ - splitOriginZ).normalize();
                this.tmpCenter.set(mtX, mtY, mtZ);
                this.spawn({
                  origin: this.tmpBlastOrigin,
                  direction: this.tmpReflectDir,
                  speed: 220,
                  gravityScale: 0,
                  damage: 900,
                  headshotMult: 1.0,
                  team: splitTeam,
                  ownerId: splitOwner,
                  weaponName: `${splitWpn} MIRV`,
                  kind: 'icbm',
                  splashRadius: 34,
                  splashDamage: 850,
                  vehicleDamageMult: 2.6,
                  isPlayerOwned: splitPlayer,
                  alwaysMiss: splitMiss,
                  aimPoint: this.tmpCenter,
                  fxScaleOverride: 4.5,
                  mirvCount: -1, // Already terminal dive RV!
                });
              }
              this.despawnAt(i);
              continue;
            }
            p.icbmPhase = 'dive';
          }
        } else {
          // Hypersonic terminal dive directly onto target coordinates!
          this.tmpDesiredDir.set(tx - p.pos.x, ty - p.pos.y, tz - p.pos.z);
          const dist = this.tmpDesiredDir.length();
          const maxSpd = p.nukeIslandId ? 310 : 245;
          const curSpd = Math.min(maxSpd, Math.max(150, p.vel.length() + 215 * dt));
          if (p.nukeIslandId && dist <= Math.max(14, curSpd * dt * 1.4)) {
            p.pos.set(tx, ty + 2.0, tz);
            p.manualDetonate = true;
          } else if (dist > 0.2) {
            this.tmpDesiredDir.scaleInPlace(1 / dist);
            const vLen = p.vel.length() || 1;
            const steer = 1 - Math.exp(-9.5 * dt);
            this.tmpDir.set(p.vel.x / vLen, p.vel.y / vLen, p.vel.z / vLen);
            this.tmpDir.x += (this.tmpDesiredDir.x - this.tmpDir.x) * steer;
            this.tmpDir.y += (this.tmpDesiredDir.y - this.tmpDir.y) * steer;
            this.tmpDir.z += (this.tmpDesiredDir.z - this.tmpDir.z) * steer;
            this.tmpDir.normalize();
            p.vel.set(this.tmpDir.x * curSpd, this.tmpDir.y * curSpd, this.tmpDir.z * curSpd);
          }
        }
      } else if (p.kind === 'fpv_drone' && p.playerControlled) {
        // Unrestricted 3D Quaternion FPV Kamikaze / Cluster Lead Drone (ZERO pitch lock — full 360° vertical loops!)
        const inp = this.fpvInput;
        if (inp?.abort) {
          p.playerControlled = false;
          p.fpvPhase = 'fall';
          p.gravity = 16.0;
          p.maxAge = Math.min(p.maxAge, p.age + 3.0);
          if (p.mesh) p.mesh.setEnabled(true);
          this.tmpQCur.x = p.fpvQuat.x;
          this.tmpQCur.y = p.fpvQuat.y;
          this.tmpQCur.z = p.fpvQuat.z;
          this.tmpQCur.w = p.fpvQuat.w;
          quatRotateVec3ToRef(this.tmpQCur, 0, 0, 1, this.tmpVecFwd);
          this.tmpFpvLeadPos.set(
            p.pos.x + this.tmpVecFwd.x * 60,
            Math.max(this.terrain.waterLevel, p.pos.y + this.tmpVecFwd.y * 60 - 6),
            p.pos.z + this.tmpVecFwd.z * 60
          );
          this.releaseFormationWingmenToPoint(this.tmpFpvLeadPos);
          fpvLead = null;
        } else if (p.fpvPhase === 'launch') {
          // Crisp 0.55s vertical lift-off off Drone Carrier / Mothership flight deck while letting player pre-aim freely!
          if (inp) {
            this.tmpQCur.x = p.fpvQuat.x;
            this.tmpQCur.y = p.fpvQuat.y;
            this.tmpQCur.z = p.fpvQuat.z;
            this.tmpQCur.w = p.fpvQuat.w;
            const dYaw = inp.dmx * FPV_DRONE_LIMITS.YAW_SENS + inp.keyTurn * FPV_DRONE_LIMITS.KEY_TURN_RAD_S * dt;
            const dPitch = inp.dmy * FPV_DRONE_LIMITS.PITCH_SENS * (inp.invY < 0 ? -1 : 1);
            if (Math.abs(dYaw) > 1e-8) {
              quatFromAxisAngleToRef(0, 1, 0, dYaw, this.tmpQStepA);
              quatMulToRef(this.tmpQCur, this.tmpQStepA, this.tmpQStepB);
              this.tmpQCur.x = this.tmpQStepB.x; this.tmpQCur.y = this.tmpQStepB.y; this.tmpQCur.z = this.tmpQStepB.z; this.tmpQCur.w = this.tmpQStepB.w;
            }
            if (Math.abs(dPitch) > 1e-8) {
              quatFromAxisAngleToRef(1, 0, 0, dPitch, this.tmpQStepA);
              quatMulToRef(this.tmpQCur, this.tmpQStepA, this.tmpQStepB);
              this.tmpQCur.x = this.tmpQStepB.x; this.tmpQCur.y = this.tmpQStepB.y; this.tmpQCur.z = this.tmpQStepB.z; this.tmpQCur.w = this.tmpQStepB.w;
            }
            p.fpvQuat.set(this.tmpQCur.x, this.tmpQCur.y, this.tmpQCur.z, this.tmpQCur.w);
          }
          p.fpvSpeed = 0;
          p.vel.set(0, FPV_DRONE_LIMITS.LAUNCH_CLIMB_MPS, 0);
          if (p.age >= FPV_DRONE_LIMITS.LAUNCH_PHASE_SEC) {
            p.fpvPhase = 'fly';
            p.fpvSpeed = FPV_DRONE_LIMITS.DEFAULT_SPEED * 0.92;
          }
        } else {
          // Unrestricted 3D quaternion FPV flight (continuous vertical looping past +/-90°, zero gimbal lock!)
          this.tmpFpvQuatState.qx = p.fpvQuat.x;
          this.tmpFpvQuatState.qy = p.fpvQuat.y;
          this.tmpFpvQuatState.qz = p.fpvQuat.z;
          this.tmpFpvQuatState.qw = p.fpvQuat.w;
          this.tmpFpvQuatState.bankRoll = p.fpvRoll;
          this.tmpFpvQuatState.speed = p.fpvSpeed;
          stepPlayerFpvQuaternion(
            this.tmpFpvQuatState,
            inp ?? { dmx: 0, dmy: 0, keyTurn: 0, up: false, down: false, invY: 1 },
            dt
          );
          p.fpvQuat.set(
            this.tmpFpvQuatState.qx,
            this.tmpFpvQuatState.qy,
            this.tmpFpvQuatState.qz,
            this.tmpFpvQuatState.qw
          );
          p.fpvRoll = this.tmpFpvQuatState.bankRoll;
          p.fpvSpeed = this.tmpFpvQuatState.speed;

          this.tmpQCur.x = p.fpvQuat.x;
          this.tmpQCur.y = p.fpvQuat.y;
          this.tmpQCur.z = p.fpvQuat.z;
          this.tmpQCur.w = p.fpvQuat.w;
          quatRotateVec3ToRef(this.tmpQCur, 0, 0, 1, this.tmpVecFwd);
          p.fpvYaw = Math.atan2(this.tmpVecFwd.x, this.tmpVecFwd.z);
          p.fpvPitch = Math.asin(Math.max(-1, Math.min(1, this.tmpVecFwd.y)));
          p.vel.set(
            this.tmpVecFwd.x * p.fpvSpeed,
            this.tmpVecFwd.y * p.fpvSpeed,
            this.tmpVecFwd.z * p.fpvSpeed
          );

          // Keep directly steered drone smoothly inside map boundaries & sky ceiling
          const borderLim = MAP_HALF - 18;
          if (Math.abs(p.pos.x + p.vel.x * dt) > borderLim) p.vel.x = 0;
          if (Math.abs(p.pos.z + p.vel.z * dt) > borderLim) p.vel.z = 0;
          if (p.pos.y + p.vel.y * dt > HELI_CEILING_LIMIT - 25 && p.vel.y > 0) p.vel.y = 0;

          if (inp?.detonate && p.age >= FPV_DRONE_LIMITS.LAUNCH_PHASE_SEC + 0.12) {
            p.manualDetonate = true;
            inp.detonate = false;
          }
        }
      } else if (p.kind === 'fpv_drone' && p.followPlayerDrone && fpvLead) {
        // Tight 3D Quaternion Swarm Wingman: follows leader cleanly through full 360° loops & dives!
        if (fpvLead.fpvPhase === 'launch') {
          p.vel.set(0, FPV_DRONE_LIMITS.LAUNCH_CLIMB_MPS * 0.96, 0);
        } else {
          this.tmpQCur.x = fpvLead.fpvQuat.x;
          this.tmpQCur.y = fpvLead.fpvQuat.y;
          this.tmpQCur.z = fpvLead.fpvQuat.z;
          this.tmpQCur.w = fpvLead.fpvQuat.w;
          quatRotateVec3ToRef(this.tmpQCur, 0, 0, 1, this.tmpVecFwd);
          quatRotateVec3ToRef(this.tmpQCur, 1, 0, 0, this.tmpVecRight);
          quatRotateVec3ToRef(this.tmpQCur, 0, 1, 0, this.tmpVecUp);
          const wobbleX = Math.sin(p.age * 4.8 + p.swarmPhase) * 0.35;
          const wobbleY = Math.cos(p.age * 4.2 + p.swarmPhase) * 0.25;
          const offX = p.formationOffsetX + wobbleX;
          const offY = p.formationOffsetY + wobbleY;
          const offZ = p.formationOffsetZ;
          const slotX =
            fpvLead.pos.x + this.tmpVecRight.x * offX + this.tmpVecUp.x * offY + this.tmpVecFwd.x * offZ;
          const slotY = Math.max(
            this.terrain.waterLevel + 1.4,
            fpvLead.pos.y + this.tmpVecRight.y * offX + this.tmpVecUp.y * offY + this.tmpVecFwd.y * offZ
          );
          const slotZ =
            fpvLead.pos.z + this.tmpVecRight.z * offX + this.tmpVecUp.z * offY + this.tmpVecFwd.z * offZ;
          const dxS = slotX - p.pos.x;
          const dyS = slotY - p.pos.y;
          const dzS = slotZ - p.pos.z;
          const distS = Math.hypot(dxS, dyS, dzS);
          const pullGain = Math.min(16.0, 6.5 + distS * 0.38);
          p.vel.set(
            fpvLead.vel.x + dxS * pullGain,
            fpvLead.vel.y + dyS * pullGain,
            fpvLead.vel.z + dzS * pullGain
          );
          const vSpd = p.vel.length();
          if (vSpd > 275) p.vel.scaleInPlace(275 / vSpd);
        }
      } else if (p.kind === 'fpv_drone') {
        // Agile Kamikaze FPV Quadcopter: rapid climb-off-rail, dynamic swarm weave, target acquisition & terminal dive!
        if (p.fpvPhase === 'fall') {
          p.vel.y -= altGrav * dt;
        } else if (!p.alwaysMiss) {
          if (p.lockTargetVehicleId) {
            for (let vi = 0; vi < vehicles.length; vi++) {
              const tv = vehicles[vi];
              if (tv.id === p.lockTargetVehicleId && tv.alive && (tv.team === null || tv.team !== p.team)) {
                lockedVeh = tv;
                break;
              }
            }
          }
          if (!lockedVeh && p.lockTargetSoldierId) {
            for (let si = 0; si < soldiers.length; si++) {
              const s = soldiers[si];
              if (s.id === p.lockTargetSoldierId && s.alive && s.team !== p.team && s.id !== p.ownerId) {
                lockedSoldier = s;
                break;
              }
            }
          }

          // After 0.16s off launch rail, seek closest enemy near aimPoint (or along flight vector)
          const terminalAimDive = p.hasAimPoint && Vector3.Distance(p.pos, p.aimPoint) < 38;
          if (!lockedVeh && !lockedSoldier && p.age > 0.16 && !terminalAimDive) {
            const refX = p.hasAimPoint ? p.aimPoint.x : p.pos.x;
            const refZ = p.hasAimPoint ? p.aimPoint.z : p.pos.z;
            const vLen = p.vel.length() || 1;
            const fx = p.vel.x / vLen;
            const fy = p.vel.y / vLen;
            const fz = p.vel.z / vLen;
            let bestVeh: HitTargetVehicle | null = null;
            let bestVehScore = 240;
            for (let vi = 0; vi < vehicles.length; vi++) {
              const tv = vehicles[vi];
              if (!tv.alive || tv.team === null || tv.team === p.team) continue;
              const d = Vector3.Distance(p.pos, tv.position);
              if (d > 380) continue;
              const dRef = p.hasAimPoint ? Math.hypot(tv.position.x - refX, tv.position.z - refZ) : d;
              const dot = d > 0.1 ? ((tv.position.x - p.pos.x) * fx + (tv.position.y - p.pos.y) * fy + (tv.position.z - p.pos.z) * fz) / d : 1;
              if (!p.hasAimPoint && dot < 0.35) continue;
              const score = dRef * 0.72 + d * 0.28;
              if (score < bestVehScore) {
                bestVehScore = score;
                bestVeh = tv;
              }
            }
            let bestSol: HitTargetSoldier | null = null;
            let bestSolScore = 165;
            for (let si = 0; si < soldiers.length; si++) {
              const s = soldiers[si];
              if (!s.alive || s.team === p.team || s.id === p.ownerId) continue;
              const d = Vector3.Distance(p.pos, s.position);
              if (d > 260) continue;
              const dRef = p.hasAimPoint ? Math.hypot(s.position.x - refX, s.position.z - refZ) : d;
              const dot = d > 0.1 ? ((s.position.x - p.pos.x) * fx + (s.position.y - p.pos.y) * fy + (s.position.z - p.pos.z) * fz) / d : 1;
              if (!p.hasAimPoint && dot < 0.42) continue;
              const score = (dRef * 0.75 + d * 0.25) * 1.15;
              if (score < bestSolScore) {
                bestSolScore = score;
                bestSol = s;
              }
            }
            if (bestVeh && (!bestSol || bestVehScore <= bestSolScore)) {
              lockedVeh = bestVeh;
              p.lockTargetVehicleId = bestVeh.id;
            } else if (bestSol) {
              lockedSoldier = bestSol;
              p.lockTargetSoldierId = bestSol.id;
            }
          }
        }

        if (p.fpvPhase !== 'fall') {
          const cruise = Math.max(155, p.cruiseSpeed);
          const curSpd = Math.min(cruise, Math.max(p.vel.length(), 78) + 165 * dt);
          const hasTarget = Boolean(lockedVeh || lockedSoldier || p.hasAimPoint);
          if (p.age > 0.14 && hasTarget && !p.alwaysMiss) {
            const tx = lockedVeh ? lockedVeh.position.x : lockedSoldier ? lockedSoldier.position.x : p.aimPoint.x;
            const ty = lockedVeh
              ? lockedVeh.position.y + lockedVeh.height * 0.48
              : lockedSoldier
              ? lockedSoldier.position.y + 1.05
              : p.aimPoint.y;
            const tz = lockedVeh ? lockedVeh.position.z : lockedSoldier ? lockedSoldier.position.z : p.aimPoint.z;
            const dxT = tx - p.pos.x;
            const dyT = ty - p.pos.y;
            const dzT = tz - p.pos.z;
            const dist = Math.hypot(dxT, dyT, dzT);

            if (!lockedVeh && !lockedSoldier && p.hasAimPoint && dist <= Math.max(5.5, curSpd * dt * 1.4)) {
              p.manualDetonate = true;
            }

            // Swarm organic weave during cruise, tightening smoothly into razor-sharp kamikaze dive < 30m!
            const weaveAmp = dist > 30 ? Math.min(1, (dist - 30) / 55) * 0.20 : 0;
            const hLen = Math.hypot(dxT, dzT) || 1;
            const rx = -dzT / hLen;
            const rz = dxT / hLen;
            const weaveLat = Math.sin(p.age * 6.8 + p.swarmPhase) * weaveAmp;
            const weaveLift = dist > 26 ? 0.14 + Math.cos(p.age * 5.2 + p.swarmPhase) * weaveAmp * 0.55 : 0;

            if (dist > 0.05) {
              this.tmpDesiredDir.set(dxT / dist + rx * weaveLat, dyT / dist + weaveLift, dzT / dist + rz * weaveLat);
              // Terrain-hugging climb over islands & waves while cruising to distant target
              if (dist > 28) {
                const aheadX = p.pos.x + (dxT / hLen) * 14;
                const aheadZ = p.pos.z + (dzT / hLen) * 14;
                const minClearY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(aheadX, aheadZ)) + 4.8;
                if (p.pos.y < minClearY) {
                  this.tmpDesiredDir.y = Math.max(this.tmpDesiredDir.y, 0.36);
                }
              }
              this.tmpDesiredDir.normalize();
              const vLen = p.vel.length() || 1;
              const steer = 1 - Math.exp(-(dist < 38 ? 14.5 : 7.8) * dt);
              this.tmpDir.set(p.vel.x / vLen, p.vel.y / vLen, p.vel.z / vLen);
              this.tmpDir.x += (this.tmpDesiredDir.x - this.tmpDir.x) * steer;
              this.tmpDir.y += (this.tmpDesiredDir.y - this.tmpDir.y) * steer;
              this.tmpDir.z += (this.tmpDesiredDir.z - this.tmpDir.z) * steer;
              if (this.tmpDir.lengthSquared() < 1e-5) this.tmpDir.copyFrom(this.tmpDesiredDir);
              else this.tmpDir.normalize();
              p.vel.set(this.tmpDir.x * curSpd, this.tmpDir.y * curSpd, this.tmpDir.z * curSpd);
            }
          } else if (p.alwaysMiss) {
            // Enemy AI FPV drone breaks sharply upward & sideways well clear of player!
            const distToPlayer = Vector3.Distance(p.pos, playerPos);
            if (distToPlayer < 52) {
              p.vel.y += 58 * dt;
              p.vel.x += p.missSide * 48 * dt;
              p.vel.z -= p.missSide * 26 * dt;
            }
            const vLen = p.vel.length();
            if (vLen > 0.5) p.vel.scaleInPlace(Math.min(curSpd, Math.max(85, vLen)) / vLen);
          } else {
            // Maintain brisk forward FPV cruise when fired without an explicit aim target
            const vLen = p.vel.length();
            if (vLen > 0.5) p.vel.scaleInPlace(curSpd / vLen);
          }
        }
      } else {
        p.vel.y -= altGrav * dt;
      }

      if (!stepAlreadyApplied) {
        p.pos.x += p.vel.x * dt;
        p.pos.y += p.vel.y * dt;
        p.pos.z += p.vel.z * dt;
      }

      if (p.kind === 'grenade') {
        // Bouncing frag grenade physics with OBB wall/parapet reflections & context-aware floor!
        const colRes = this.destruction.resolveCircleCollisions(
          p.pos.x,
          p.pos.y - 0.14,
          p.pos.z,
          0.28,
          0.16,
          this.tmpColRes,
          false,
          true
        );
        if (colRes.hit) {
          p.pos.x = colRes.x;
          p.pos.z = colRes.z;
          const vn = p.vel.x * colRes.normalX + p.vel.z * colRes.normalZ;
          if (vn < 0) {
            p.vel.x -= 1.48 * vn * colRes.normalX;
            p.vel.z -= 1.48 * vn * colRes.normalZ;
            p.vel.x *= 0.65;
            p.vel.z *= 0.65;
          }
        }
        const floor = this.terrain.getWalkableY(p.pos.x, p.prevPos.y, p.pos.z) + 0.14;
        if (p.pos.y < floor) {
          p.pos.y = floor;
          p.vel.y = Math.abs(p.vel.y) * 0.42;
          p.vel.x *= 0.65;
          p.vel.z *= 0.65;
        }
        if (p.mesh) {
          p.mesh.position.copyFrom(p.pos);
          p.spinAngle += dt * 7.5;
          if (!p.mesh.rotationQuaternion) p.mesh.rotationQuaternion = Quaternion.Identity();
          Quaternion.RotationYawPitchRollToRef(p.spinAngle * 0.4, p.spinAngle, p.spinAngle * 0.6, p.mesh.rotationQuaternion);
        }
        if (p.age >= p.maxAge) {
          this.applyExplosion(
            p.pos,
            p.splashRadius > 0 ? p.splashRadius : 13.0,
            p.splashDamage > 0 ? p.splashDamage : 195,
            1.45,
            p.ownerId,
            p.team,
            p.weaponName,
            soldiers,
            vehicles,
            playerPos,
            onShake
          );
          this.despawnAt(i);
        }
        continue;
      }

      // Heavyweight Submarine Torpedoes maintain hydro-cruise depth just beneath ocean surface (never leap out of water!)
      if (p.kind === 'torpedo') {
        const ceilingY = this.terrain.waterLevel - 1.1;
        if (p.pos.y > ceilingY) {
          p.pos.y = ceilingY;
          if (p.vel.y > 0) p.vel.y = 0;
        }
      }

      // 2. Exact Orthonormal Nose-Forward Orientation + Continuous Exhaust / Hydro-Wake Contrails!
      const velSq = p.vel.lengthSquared();
      if (p.mesh) {
        p.mesh.position.copyFrom(p.pos);
        if (p.kind === 'fpv_drone' && p.playerControlled) {
          if (!p.mesh.rotationQuaternion) p.mesh.rotationQuaternion = Quaternion.Identity();
          Quaternion.RotationAxisToRef(this.tmpLocalFwdAxis, p.fpvRoll, this.tmpRollQuat);
          p.fpvQuat.multiplyToRef(this.tmpRollQuat, p.mesh.rotationQuaternion);
        }
        if (velSq > 0.04) {
          const invLen = 1 / Math.sqrt(velSq);
          const dx = p.vel.x * invLen;
          const dy = p.vel.y * invLen;
          const dz = p.vel.z * invLen;
          if (!(p.kind === 'fpv_drone' && p.playerControlled)) {
            // Subtle realistic ballistic spin stabilization on rockets, missiles & APFSDS shells; dynamic banking on FPV drones!
            if (p.kind === 'rocket' || p.kind === 'missile' || p.kind === 'tank_shell' || p.kind === 'icbm') {
              p.spinAngle += dt * (p.kind === 'tank_shell' ? 14 : p.kind === 'icbm' ? 2.4 : 5.5);
            } else if (p.kind === 'fpv_drone') {
              p.spinAngle = Math.sin(p.age * 6.8 + p.swarmPhase) * 0.34;
            }
            if (!p.mesh.rotationQuaternion) p.mesh.rotationQuaternion = Quaternion.Identity();
            this.orientQuatAlongDir(dx, dy, dz, p.spinAngle, p.mesh.rotationQuaternion);
          }

          // Continuous zero-GC exhaust contrails, ICBM booster plumes, FPV wisps, cluster trails & foaming torpedo wakes!
          if (
            p.kind === 'rocket' ||
            p.kind === 'missile' ||
            p.kind === 'icbm' ||
            p.kind === 'tank_shell' ||
            p.kind === 'torpedo' ||
            p.kind === 'fpv_drone' ||
            p.kind === 'cluster_bomblet'
          ) {
            const emitEvery =
              p.kind === 'icbm'
                ? 0.016
                : p.kind === 'missile'
                ? 0.022
                : p.kind === 'rocket'
                ? 0.028
                : p.kind === 'cluster_bomblet'
                ? 0.036
                : p.kind === 'fpv_drone'
                ? 0.052
                : p.kind === 'torpedo'
                ? 0.045
                : 0.032;
            p.trailTimer -= dt;
            if (p.trailTimer <= 0 && !(p.kind === 'missile' && p.topAttackPhase === 'soft')) {
              p.trailTimer = emitEvery;
              const backOff =
                p.kind === 'icbm'
                  ? 2.65
                  : p.kind === 'torpedo'
                  ? 1.85
                  : p.kind === 'missile'
                  ? 0.85
                  : p.kind === 'fpv_drone'
                  ? 0.42
                  : p.kind === 'cluster_bomblet'
                  ? 0.32
                  : 0.65;
              this.tmpTrailPos.set(
                p.pos.x - dx * backOff,
                p.kind === 'torpedo' ? this.terrain.waterLevel + 0.08 : p.pos.y - dy * backOff,
                p.pos.z - dz * backOff
              );
              this.tmpNegDir.set(-dx, -dy, -dz);
              this.vfx.spawnProjectileTrail(
                this.tmpTrailPos,
                this.tmpNegDir,
                p.kind === 'icbm' ? 4 : p.kind === 'missile' ? 3 : p.kind === 'rocket' || p.kind === 'cluster_bomblet' ? 2 : 1,
                p.kind === 'icbm'
                  ? 2.25
                  : p.kind === 'missile'
                  ? 1.15
                  : p.kind === 'torpedo'
                  ? 1.25
                  : p.kind === 'fpv_drone'
                  ? 0.58
                  : p.kind === 'cluster_bomblet'
                  ? 0.65
                  : 0.85
              );
            }
          }
        }
      }

      // Supersonic bullet near-miss crack & suppression against the player!
      if (!p.snappedPlayer && !p.isPlayerOwned && p.team === 'RU' && p.kind === 'bullet') {
        const dPlayer = this.pointToSegmentDist(this.tmpPlayerEye, p.prevPos, p.pos);
        if (dPlayer < 3.4) {
          p.snappedPlayer = true;
          this.audio.playBulletSnap((Math.random() - 0.5) * 1.4);
          onPlayerSuppressed(0.32);
        }
      }

      // TRUE PARAMETRIC EARLIEST-HIT ORDERING along swept segment [prevPos -> pos]:
      type HitCategory = 'none' | 'static' | 'destructible' | 'terrain' | 'water' | 'vehicle' | 'soldier';
      let bestCat: HitCategory = 'none';
      let bestT = 2.0;
      let bestDestId: string | null = null;
      let bestVehIdx = -1;
      let bestVehPart: CompoundHitboxPart | null = null;
      let bestVehNX = 0;
      let bestVehNY = 1;
      let bestVehNZ = 0;
      let bestSoldierIdx = -1;
      let bestHeadshot = false;
      let bestSoldierZone: SoldierHitZone = 'chest';
      let bestSoldierMult = 1.0;

      // Player missiles actively pursuing a live enemy target NEVER detonate early on walls, trees, hills, or waves!
      const bypassWorldObstacles = isGuaranteedPlayerMissile && Boolean(lockedVeh || lockedSoldier);

      // A + B. Unified Single-Pass Zero-GC DDA Spatial Raycast across ALL Static AND Destructible Colliders (Walls, Barriers, Crates, Barrels, Tower Legs, Trees)!
      if (!bypassWorldObstacles) {
        const tWorld = this.destruction.raycastCollidersToRef(p.prevPos, p.pos, this.tmpRayRes, true, false);
        if (tWorld >= 0 && tWorld < bestT) {
          bestT = tWorld;
          if (this.tmpRayRes.destructibleId) {
            bestCat = 'destructible';
            bestDestId = this.tmpRayRes.destructibleId;
          } else {
            bestCat = 'static';
          }
        }
      }

      // C. Terrain / Seabed / Bridge Surface Impact + Ocean Water Surface Splash!
      let groundY: number;
      let onBridge = false;
      if (p.kind === 'torpedo') {
        groundY = this.terrain.getGroundHeightOnly(p.pos.x, p.pos.z);
      } else {
        this.terrain.getWalkableHeightToRef(p.pos.x, p.prevPos.y, p.pos.z, this.tmpWalkSurf);
        groundY = this.tmpWalkSurf.y;
        onBridge = this.tmpWalkSurf.onBridge;
      }
      const wl = this.terrain.waterLevel;
      if (bypassWorldObstacles) {
        // Keep player missile skimming smoothly above terrain/water while en route to distant target
        const tgtPos = lockedVeh ? lockedVeh.position : lockedSoldier!.position;
        if (Vector3.Distance(p.pos, tgtPos) > 12) {
          const minSurfY = Math.max(groundY, wl) + 1.1;
          if (p.pos.y < minSurfY) {
            p.pos.y = minSurfY;
            if (p.mesh) p.mesh.position.y = minSurfY;
          }
        }
      } else {
        if (p.pos.y <= groundY) {
          const prevClear = p.prevPos.y - groundY;
          const currPen = groundY - p.pos.y;
          const tGround = prevClear > 0 ? Math.max(0, Math.min(1, prevClear / (prevClear + currPen))) : 0;
          if (tGround < bestT) {
            bestT = tGround;
            bestCat = 'terrain';
          }
        }
        // Ocean water surface impact for airborne rounds/shells/rockets/missiles/bombs/drones (never torpedoes!)
        if (p.kind !== 'torpedo' && !onBridge && groundY < wl - 0.25 && p.prevPos.y > wl && p.pos.y <= wl) {
          const tWater = Math.max(0, Math.min(1, (p.prevPos.y - wl) / Math.max(1e-5, p.prevPos.y - p.pos.y)));
          if (tWater < bestT) {
            bestT = tWater;
            bestCat = 'water';
          }
        }
      }

      // D. Multi-Part 3D Compound Vehicle Hitboxes (Hull + Rotating Turret + Weak Spots) + Stinger/Player/FPV Proximity Fuse!
      if (!p.alwaysMiss) {
        for (let vi = 0; vi < vehicles.length; vi++) {
          const v = vehicles[vi];
          if (!v.alive || (v.team !== null && v.team === p.team)) continue;
          this.segmentIntersectsVehicleCompound(p.prevPos, p.pos, v, this.tmpVehHit);
          if (this.tmpVehHit.hit && this.tmpVehHit.t < bestT) {
            bestT = this.tmpVehHit.t;
            bestCat = 'vehicle';
            bestVehIdx = vi;
            bestVehPart = this.tmpVehHit.part;
            bestVehNX = this.tmpVehHit.normalX;
            bestVehNY = this.tmpVehHit.normalY;
            bestVehNZ = this.tmpVehHit.normalZ;
          } else if (
            ((isGuaranteedPlayerMissile || p.guidance === 'homing_air' || p.guidance === 'homing_all') &&
              v.id === p.lockTargetVehicleId &&
              !p.spoofed) ||
            (p.kind === 'fpv_drone' && p.age > 0.15)
          ) {
            // Strictly Y-bounded multi-domain missile & kamikaze FPV drone proximity fuse (never triggers high above a ship/tank!)
            const segMinY = p.prevPos.y < p.pos.y ? p.prevPos.y : p.pos.y;
            const segMaxY = p.prevPos.y > p.pos.y ? p.prevPos.y : p.pos.y;
            const yMargin = isGuaranteedPlayerMissile ? 2.8 : p.kind === 'fpv_drone' ? 1.35 : 1.85;
            if (segMaxY >= v.position.y - 0.55 && segMinY <= v.position.y + v.height + yMargin) {
              const horizProx = isGuaranteedPlayerMissile
                ? Math.max(7.5, v.radius * 1.12)
                : p.kind === 'fpv_drone'
                ? Math.max(3.2, v.radius * 0.78)
                : Math.max(4.6, v.radius * 0.88);
              const midX = (p.prevPos.x + p.pos.x) * 0.5;
              const midZ = (p.prevPos.z + p.pos.z) * 0.5;
              const dxH = midX - v.position.x;
              const dzH = midZ - v.position.z;
              if (dxH * dxH + dzH * dzH <= horizProx * horizProx) {
                bestT = 0.5;
                bestCat = 'vehicle';
                bestVehIdx = vi;
                bestVehPart = null;
                bestVehNX = 0;
                bestVehNY = 1;
                bestVehNZ = 0;
              }
            }
          }
        }

        // E. 7-Part Anatomical Compound Soldier Hitbox (Head, Chest, Abdomen, Arms, Legs w/ true gaps) along CLAMPED segment!
        const clampT = bestCat !== 'none' ? bestT : 1.0;
        Vector3.LerpToRef(p.prevPos, p.pos, clampT, this.tmpClosest);
        for (let si = 0; si < soldiers.length; si++) {
          const s = soldiers[si];
          if (!s.alive || s.id === p.ownerId || s.team === p.team) continue;
          this.segmentIntersectsSoldierCompound(p.prevPos, this.tmpClosest, s, p.headshotMult, this.tmpSoldierHit);
          if (this.tmpSoldierHit.hit) {
            const tSol = this.tmpSoldierHit.t * clampT;
            if (tSol < bestT) {
              bestT = tSol;
              bestCat = 'soldier';
              bestSoldierIdx = si;
              bestHeadshot = this.tmpSoldierHit.headshot;
              bestSoldierZone = this.tmpSoldierHit.zone;
              bestSoldierMult = this.tmpSoldierHit.dmgMult;
            }
          } else if (
            (isGuaranteedPlayerMissile && s.id === p.lockTargetSoldierId) ||
            (p.kind === 'fpv_drone' && p.age > 0.15)
          ) {
            this.tmpCenter.set(s.position.x, s.position.y + 1.05, s.position.z);
            const proxR = p.kind === 'fpv_drone' ? 2.4 : 3.6;
            if (this.pointToSegmentDist(this.tmpCenter, p.prevPos, p.pos) <= proxR) {
              bestT = 0.5;
              bestCat = 'soldier';
              bestSoldierIdx = si;
              bestHeadshot = false;
              bestSoldierZone = 'chest';
              bestSoldierMult = 1.0;
            }
          }
        }
      }

      // Resolve ONLY the single earliest parametric hit!
      let hit = false;
      let spawnRico = false;
      let ricoSpeed = 0;
      let ricoDmg = 0;
      let ricoTeam: Team = p.team;
      let ricoOwnerId = p.ownerId;
      let ricoWeapon = p.weaponName;
      let ricoPlayerOwned = p.isPlayerOwned;

      if (bestCat !== 'none') {
        hit = true;
        Vector3.LerpToRef(p.prevPos, p.pos, Math.min(1, bestT), this.tmpImpactPt);
        p.pos.copyFrom(this.tmpImpactPt);
        this.tmpHitDir.copyFrom(p.vel).normalize();
        this.tmpNegDir.set(-this.tmpHitDir.x, -this.tmpHitDir.y, -this.tmpHitDir.z);

        if (bestCat === 'soldier' && bestSoldierIdx >= 0) {
          const s = soldiers[bestSoldierIdx];
          const dmg = p.damage * bestSoldierMult;
          s.onHit(dmg, bestHeadshot, p.ownerId, p.weaponName, this.tmpHitDir, bestSoldierZone);
          this.vfx.spawnImpact(this.tmpImpactPt, this.tmpNegDir, 'blood');
        } else if (bestCat === 'vehicle' && bestVehIdx >= 0) {
          const v = vehicles[bestVehIdx];
          this.tmpImpactNormal.set(bestVehNX, bestVehNY, bestVehNZ);
          if (this.tmpImpactNormal.lengthSquared() < 1e-4) {
            this.tmpImpactNormal.copyFrom(this.tmpNegDir);
          } else {
            this.tmpImpactNormal.normalize();
          }

          const cosInc = Math.abs(Vector3.Dot(this.tmpHitDir, this.tmpImpactNormal));
          const isTankShellRicochet =
            p.kind === 'tank_shell' && !p.ricocheted && Boolean(bestVehPart?.heavyArmor) && cosInc < 0.34;
          const isGrazingRicochet =
            isTankShellRicochet ||
            (p.kind === 'bullet' && !p.ricocheted && Boolean(bestVehPart?.heavyArmor) && cosInc < 0.36);

          const partMult = bestVehPart ? bestVehPart.dmgMult : 1.0;
          const isTopPlunge = p.guidance === 'top_attack' && this.tmpHitDir.y < -0.45;
          const isCrit =
            !isGrazingRicochet &&
            (Boolean(bestVehPart?.critical) ||
              isTopPlunge ||
              (!bestVehPart && Vector3.Dot(this.tmpHitDir, v.forward) > 0.45));
          const zoneLabel = isGrazingRicochet
            ? 'ARMOR RICOCHET'
            : isTopPlunge
            ? 'TOP-ATTACK ROOF HIT'
            : bestVehPart?.label;
          const effMult = isTankShellRicochet
            ? 0.45
            : isGrazingRicochet
            ? 0.22
            : isTopPlunge
            ? Math.max(1.55, partMult)
            : partMult;
          const dmg = p.damage * p.vehicleDamageMult * effMult;
          v.onHit(dmg, p.ownerId, p.weaponName, p.pos, isCrit, zoneLabel);

          if (isGrazingRicochet) {
            // Deflect bullet/shell smoothly along surface reflection vector with incandescent spark shower & metallic PING!
            const dn = Vector3.Dot(this.tmpHitDir, this.tmpImpactNormal);
            this.tmpReflectDir.set(
              this.tmpHitDir.x - 2 * dn * this.tmpImpactNormal.x + (Math.random() - 0.5) * 0.08,
              this.tmpHitDir.y - 2 * dn * this.tmpImpactNormal.y + (Math.random() - 0.5) * 0.06 + 0.04,
              this.tmpHitDir.z - 2 * dn * this.tmpImpactNormal.z + (Math.random() - 0.5) * 0.08
            );
            if (this.tmpReflectDir.lengthSquared() > 1e-5) {
              this.tmpReflectDir.normalize();
              this.tmpRicoOrigin.set(
                this.tmpImpactPt.x + this.tmpImpactNormal.x * 0.14,
                this.tmpImpactPt.y + this.tmpImpactNormal.y * 0.14,
                this.tmpImpactPt.z + this.tmpImpactNormal.z * 0.14
              );
              this.vfx.spawnRicochetSparks(this.tmpImpactPt, this.tmpReflectDir);
              this.audio.playRicochet(Vector3.Distance(this.tmpImpactPt, playerPos));
              spawnRico = true;
              ricoSpeed = Math.max(45, p.vel.length() * (isTankShellRicochet ? 0.56 : 0.48));
              ricoDmg = p.damage * (isTankShellRicochet ? 0.45 : 0.28);
              ricoTeam = p.team;
              ricoOwnerId = p.ownerId;
              ricoWeapon = p.weaponName;
              ricoPlayerOwned = p.isPlayerOwned;
            }
          } else {
            this.vfx.spawnImpact(p.pos, this.tmpImpactNormal, 'metal');
          }

          if (p.kind === 'torpedo') {
            this.tmpBlastOrigin.set(p.pos.x, this.terrain.waterLevel, p.pos.z);
            this.vfx.spawnWaterSplash(this.tmpBlastOrigin, 2.4);
          }
        } else if (bestCat === 'destructible' && bestDestId) {
          this.destruction.applyDamage(
            bestDestId,
            p.damage * (p.kind === 'bullet' ? 0.95 : 2.3),
            this.tmpImpactPt,
            this.tmpHitDir
          );
        } else if (bestCat === 'static') {
          this.vfx.spawnImpact(this.tmpImpactPt, this.tmpNegDir, 'concrete');
        } else if (bestCat === 'water') {
          p.pos.y = wl;
          if (p.splashRadius <= 0) {
            this.vfx.spawnWaterSplash(p.pos, 0.72);
          }
          this.audio.playWaterSplash(Vector3.Distance(p.pos, playerPos));
        } else if (bestCat === 'terrain') {
          p.pos.y = groundY;
          if (p.kind === 'bullet') {
            this.vfx.spawnImpact(p.pos, Vector3.UpReadOnly as Vector3, 'dirt');
          }
        }
      }

      if (p.manualDetonate) {
        hit = true;
      }

      if (hit || p.age >= p.maxAge) {
        const suppressSplashOnRicochet = spawnRico && p.kind === 'tank_shell';
        const isClusterSub = p.kind === 'cluster_bomblet';
        const wasPlayerFpv = p.playerControlled;
        const deadGroupId = p.swarmGroupId;
        const effFxScale =
          p.fxScaleOverride > 0
            ? p.fxScaleOverride
            : isClusterSub
            ? 2.1
            : p.kind === 'fpv_drone'
            ? 3.85
            : p.kind === 'icbm'
            ? 6.2
            : undefined;
        const isMegaOrdnanceBlast = Boolean(effFxScale && effFxScale >= 2.85);
        const clusterN = hit && !suppressSplashOnRicochet ? p.clusterCount : 0;
        const clusterRad = p.clusterRadius;
        const clusterDmg = p.clusterDamage;
        const clusterTeam = p.team;
        const clusterOwner = p.ownerId;
        const clusterWpn = p.weaponName;
        const clusterPlayer = p.isPlayerOwned;
        const clusterMiss = p.alwaysMiss;
        const clusterX = p.pos.x;
        const clusterY = p.pos.y + 1.15;
        const clusterZ = p.pos.z;

        let handedOver = false;
        if (wasPlayerFpv) {
          this.tmpFpvDetPos.copyFrom(p.pos);
          // Only cancel the drone strike if ALL drones in this swarm are dead — promote nearest surviving wingman!
          let bestWingman: ActiveProjectile | null = null;
          let bestWingmanDistSq = Infinity;
          for (let j = 0; j < this.activeCount; j++) {
            if (j === i) continue;
            const w = this.pool[j];
            if (
              w.kind === 'fpv_drone' &&
              w.followPlayerDrone &&
              (deadGroupId === 0 || w.swarmGroupId === deadGroupId) &&
              w.age < w.maxAge - 0.1
            ) {
              const dSq = Vector3.DistanceSquared(p.pos, w.pos);
              if (dSq < bestWingmanDistSq) {
                bestWingmanDistSq = dSq;
                bestWingman = w;
              }
            }
          }

          p.playerControlled = false;
          if (bestWingman) {
            bestWingman.playerControlled = true;
            bestWingman.followPlayerDrone = false;
            bestWingman.fpvPhase = 'fly';
            bestWingman.fpvQuat.copyFrom(p.fpvQuat);
            bestWingman.fpvYaw = p.fpvYaw;
            bestWingman.fpvPitch = p.fpvPitch;
            bestWingman.fpvRoll = p.fpvRoll;
            bestWingman.fpvSpeed = Math.max(bestWingman.fpvSpeed, p.fpvSpeed, FPV_DRONE_LIMITS.DEFAULT_SPEED);
            bestWingman.formationOffsetX = 0;
            bestWingman.formationOffsetY = 0;
            bestWingman.formationOffsetZ = 0;
            if (bestWingman.mesh) bestWingman.mesh.setEnabled(this.fpvMeshVisible);
            fpvLead = bestWingman;
            this.fpvHandoverSeq++;
            handedOver = true;
          } else {
            this.tmpQCur.x = p.fpvQuat.x;
            this.tmpQCur.y = p.fpvQuat.y;
            this.tmpQCur.z = p.fpvQuat.z;
            this.tmpQCur.w = p.fpvQuat.w;
            quatRotateVec3ToRef(this.tmpQCur, 0, 0, 1, this.tmpVecFwd);
            this.tmpFpvDetDir.set(this.tmpVecFwd.x, this.tmpVecFwd.y, this.tmpVecFwd.z);
            if (this.tmpFpvDetDir.lengthSquared() < 1e-4) this.tmpFpvDetDir.set(0, -0.35, 1).normalize();
            else this.tmpFpvDetDir.normalize();
            this.lastFpvDetonation = {
              seq: ++this.fpvDetonationSeq,
              pos: this.tmpFpvDetPos.clone(),
              dir: this.tmpFpvDetDir.clone(),
              isCluster: clusterN > 0,
            };
            fpvLead = null;
          }
        }

        const nukeIsland = p.nukeIslandId;
        const nukeOwnerId = p.ownerId;
        const nukeTeam = p.team;
        if (nukeIsland) {
          this.tmpBlastOrigin.copyFrom(p.pos);
        }

        if (hit && p.splashRadius > 0 && !suppressSplashOnRicochet) {
          this.applyExplosion(
            p.pos,
            p.splashRadius,
            p.splashDamage,
            p.vehicleDamageMult,
            p.ownerId,
            p.team,
            p.weaponName,
            soldiers,
            vehicles,
            playerPos,
            onShake,
            nukeIsland ? 0.01 : effFxScale,
            false,
            bestCat === 'water' && !nukeIsland,
            onPlayerSuppressed,
            p.alwaysMiss,
            isMegaOrdnanceBlast && !nukeIsland
          );
        }
        this.despawnAt(i);
        if (nukeIsland) {
          this.onNuclearIcbmImpact?.(nukeIsland, this.tmpBlastOrigin, nukeOwnerId, nukeTeam);
        }
        if (wasPlayerFpv && !handedOver) {
          this.releaseFormationWingmenToPoint(this.tmpFpvDetPos);
        }
        if (clusterN > 0) {
          // Cluster Bomb Submunition Burst: scatter glowing bomblets radially upward & outward for cascading secondary explosions!
          const angleStep = (Math.PI * 2) / clusterN;
          const baseAng = Math.random() * Math.PI * 2;
          for (let ci = 0; ci < clusterN; ci++) {
            const ang = baseAng + ci * angleStep + (Math.random() - 0.5) * 0.35;
            const horizSpd = 14 + Math.random() * 14;
            const upSpd = 12 + Math.random() * 9;
            const totalSpd = Math.hypot(horizSpd, upSpd);
            this.tmpBlastOrigin.set(clusterX + Math.cos(ang) * 0.65, clusterY, clusterZ + Math.sin(ang) * 0.65);
            this.tmpReflectDir.set(
              (Math.cos(ang) * horizSpd) / totalSpd,
              upSpd / totalSpd,
              (Math.sin(ang) * horizSpd) / totalSpd
            );
            this.spawn({
              origin: this.tmpBlastOrigin,
              direction: this.tmpReflectDir,
              speed: totalSpd,
              gravityScale: 2.35,
              damage: clusterDmg,
              headshotMult: 1.0,
              team: clusterTeam,
              ownerId: clusterOwner,
              weaponName: `${clusterWpn} CLUSTER`,
              kind: 'cluster_bomblet',
              splashRadius: clusterRad,
              splashDamage: clusterDmg,
              vehicleDamageMult: 1.75,
              isPlayerOwned: clusterPlayer,
              alwaysMiss: clusterMiss,
              fxScaleOverride: 2.1,
            });
          }
        }
        if (spawnRico) {
          const isShellRico = p.kind === 'tank_shell';
          this.spawn({
            origin: this.tmpRicoOrigin,
            direction: this.tmpReflectDir,
            speed: ricoSpeed,
            gravityScale: 1.35,
            damage: ricoDmg,
            splashRadius: isShellRico ? 2.2 : 0,
            splashDamage: isShellRico ? p.splashDamage * 0.42 : 0,
            headshotMult: 1.5,
            team: ricoTeam,
            ownerId: ricoOwnerId,
            weaponName: ricoWeapon,
            kind: isShellRico ? 'tank_shell' : 'bullet',
            vehicleDamageMult: isShellRico ? 0.45 : 0.12,
            isPlayerOwned: ricoPlayerOwned,
            tracerLengthScale: isShellRico ? 1.55 : 0.75,
            ricocheted: true,
            maxAgeOverride: isShellRico ? 1.15 : 0.42,
          });
        }
        continue;
      }

      // 3. Zero-GC Hardware Thin-Instanced Tapered Bullet Tracer Matrix Population (100% Exact Orthonormal Orientation!)
      if (!p.mesh && velSq > 0.25) {
        const camPos = this.scene.activeCamera?.globalPosition;
        if (!camPos || Vector3.DistanceSquared(p.pos, camPos) > 2.25) {
          const invLen = 1 / Math.sqrt(velSq);
          this.orientQuatAlongDir(p.vel.x * invLen, p.vel.y * invLen, p.vel.z * invLen, 0, this.tmpQuat);
          this.tmpScale.set(
            p.tracerLengthScale > 1.2 ? 1.25 : 1.0,
            p.tracerLengthScale > 1.2 ? 1.25 : 1.0,
            p.tracerLengthScale
          );
          Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, p.pos, this.tmpMat);
          if (p.team === 'US' && usTracerCount < MAX_TRACER_INSTANCES) {
            this.tmpMat.copyToArray(this.usTracerBuf, usTracerCount * 16);
            usTracerCount++;
          } else if (p.team === 'RU' && ruTracerCount < MAX_TRACER_INSTANCES) {
            this.tmpMat.copyToArray(this.ruTracerBuf, ruTracerCount * 16);
            ruTracerCount++;
          }
        }
      }
    }

    const hasUs = usTracerCount > 0;
    if (this.usTracerMaster.isEnabled() !== hasUs) this.usTracerMaster.setEnabled(hasUs);
    this.usTracerMaster.thinInstanceCount = usTracerCount;
    if (hasUs) this.usTracerMaster.thinInstanceBufferUpdated('matrix');

    const hasRu = ruTracerCount > 0;
    if (this.ruTracerMaster.isEnabled() !== hasRu) this.ruTracerMaster.setEnabled(hasRu);
    this.ruTracerMaster.thinInstanceCount = ruTracerCount;
    if (hasRu) this.ruTracerMaster.thinInstanceBufferUpdated('matrix');
  }

  private segmentIntersectsAABBWithNormal(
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
    out: { t: number; nx: number; ny: number; nz: number }
  ): boolean {
    return segmentIntersectsAABBSlab(ax, ay, az, bx, by, bz, cx, cy, cz, hx, hy, hz, out);
  }

  /**
   * 7-Part Oriented Anatomical Soldier Compound Hitbox (Zero-GC!):
   * - Tests Head, Chest, Abdomen, Left/Right Arms & Left/Right Legs rotated into live soldier yaw + stance + stride!
   * - Preserves true silhouette gaps (between legs, past ears, above shoulders) so narrow misses NEVER falsely magnet-hit!
   */
  private segmentIntersectsSoldierCompound(
    a: Vector3,
    b: Vector3,
    s: HitTargetSoldier,
    headshotMult: number,
    out: SoldierHitResult
  ): void {
    out.hit = false;
    out.t = 2.0;

    // Fast world-space AABB broad-phase rejection (6 comparisons!)
    const sx = s.position.x;
    const sy = s.position.y;
    const sz = s.position.z;
    const h = s.height;
    const broadR = 0.62;
    if (
      (a.x < sx - broadR && b.x < sx - broadR) ||
      (a.x > sx + broadR && b.x > sx + broadR) ||
      (a.z < sz - broadR && b.z < sz - broadR) ||
      (a.z > sz + broadR && b.z > sz + broadR) ||
      (a.y < sy - 0.06 && b.y < sy - 0.06) ||
      (a.y > sy + h + 0.12 && b.y > sy + h + 0.12)
    ) {
      return;
    }

    const yaw = s.yaw ?? 0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const adx = a.x - sx;
    const adz = a.z - sz;
    const lax = adx * cosY - adz * sinY;
    const lay = a.y - sy;
    const laz = adx * sinY + adz * cosY;

    const bdx = b.x - sx;
    const bdz = b.z - sz;
    const lbx = bdx * cosY - bdz * sinY;
    const lby = b.y - sy;
    const lbz = bdx * sinY + bdz * cosY;

    const hs = h / 1.84;
    const crouch = Boolean(s.isCrouching);
    const stride = s.stridePhase ? Math.sin(s.stridePhase) * (crouch ? 0.05 : 0.13) : 0;
    const slab = this.tmpSlabOut;

    let bestT = 2.0;
    let bestZone: SoldierHitZone = 'chest';
    let bestMult = 1.0;
    let bestHS = false;
    let lnx = 0;
    let lny = 1;
    let lnz = 0;

    if (this.segmentIntersectsAABBWithNormal(lax, lay, laz, lbx, lby, lbz, 0, (crouch ? 1.66 : 1.69) * hs, crouch ? 0.09 : 0.02, 0.135, 0.145 * hs, 0.145, slab) && slab.t < bestT) {
      bestT = slab.t; bestZone = 'head'; bestMult = headshotMult; bestHS = true; lnx = slab.nx; lny = slab.ny; lnz = slab.nz;
    }
    if (this.segmentIntersectsAABBWithNormal(lax, lay, laz, lbx, lby, lbz, 0, (crouch ? 1.25 : 1.30) * hs, crouch ? 0.05 : 0.0, 0.21, 0.215 * hs, 0.15, slab) && slab.t < bestT) {
      bestT = slab.t; bestZone = 'chest'; bestMult = 1.05; bestHS = false; lnx = slab.nx; lny = slab.ny; lnz = slab.nz;
    }
    if (this.segmentIntersectsAABBWithNormal(lax, lay, laz, lbx, lby, lbz, 0, (crouch ? 0.88 : 0.94) * hs, 0.0, 0.185, 0.145 * hs, 0.14, slab) && slab.t < bestT) {
      bestT = slab.t; bestZone = 'abdomen'; bestMult = 1.0; bestHS = false; lnx = slab.nx; lny = slab.ny; lnz = slab.nz;
    }
    if (this.segmentIntersectsAABBWithNormal(lax, lay, laz, lbx, lby, lbz, -0.285, (crouch ? 1.20 : 1.24) * hs, crouch ? 0.12 : 0.06, 0.075, 0.24 * hs, 0.10, slab) && slab.t < bestT) {
      bestT = slab.t; bestZone = 'arm_l'; bestMult = 0.78; bestHS = false; lnx = slab.nx; lny = slab.ny; lnz = slab.nz;
    }
    if (this.segmentIntersectsAABBWithNormal(lax, lay, laz, lbx, lby, lbz, 0.285, (crouch ? 1.20 : 1.24) * hs, crouch ? 0.14 : 0.08, 0.075, 0.24 * hs, 0.10, slab) && slab.t < bestT) {
      bestT = slab.t; bestZone = 'arm_r'; bestMult = 0.78; bestHS = false; lnx = slab.nx; lny = slab.ny; lnz = slab.nz;
    }
    if (this.segmentIntersectsAABBWithNormal(lax, lay, laz, lbx, lby, lbz, -0.145, 0.40 * hs, stride, 0.08, 0.40 * hs, crouch ? 0.14 : 0.105, slab) && slab.t < bestT) {
      bestT = slab.t; bestZone = 'leg_l'; bestMult = 0.72; bestHS = false; lnx = slab.nx; lny = slab.ny; lnz = slab.nz;
    }
    if (this.segmentIntersectsAABBWithNormal(lax, lay, laz, lbx, lby, lbz, 0.145, 0.40 * hs, -stride, 0.08, 0.40 * hs, crouch ? 0.14 : 0.105, slab) && slab.t < bestT) {
      bestT = slab.t; bestZone = 'leg_r'; bestMult = 0.72; bestHS = false; lnx = slab.nx; lny = slab.ny; lnz = slab.nz;
    }

    if (bestT <= 1.0) {
      out.hit = true;
      out.t = bestT;
      out.zone = bestZone;
      out.headshot = bestHS;
      out.dmgMult = bestMult;
      // Rotate local hit normal back into world space (+yaw)
      out.normalX = lnx * cosY + lnz * sinY;
      out.normalY = lny;
      out.normalZ = -lnx * sinY + lnz * cosY;
    }
  }

  /**
   * Multi-Part 3D Sculpted Compound Vehicle Hitbox Intersection (Zero-GC!):
   * - Full 3D Yaw/Pitch/Roll quaternion transformation for banked jets, pitched choppers, rolling ships & tanks!
   * - Independently rotates turret-mounted parts (turret cheeks, bustle ammo rack, barrel, bow gun) by live `turretYaw`!
   * - Returns earliest parametric `t`, exact `CompoundHitboxPart`, and exact world-space outward armor normal for ricochets!
   */
  private segmentIntersectsVehicleCompound(
    a: Vector3,
    b: Vector3,
    v: HitTargetVehicle,
    out: VehicleHitResult
  ): void {
    out.hit = false;
    out.t = 2.0;
    out.part = null;

    const hw = v.halfWidth ?? v.radius * 0.58;
    const hl = v.halfLength ?? v.radius * 0.96;
    const h = v.height;
    const boundR = Math.max(Math.hypot(hw, hl, h) + 2.2, v.type === 'helicopter' ? 8.2 : v.type === 'jet' ? 8.6 : 4.5);

    // Fast world-space AABB broad-phase rejection
    const vx = v.position.x;
    const vy = v.position.y;
    const vz = v.position.z;
    if (
      (a.x < vx - boundR && b.x < vx - boundR) ||
      (a.x > vx + boundR && b.x > vx + boundR) ||
      (a.z < vz - boundR && b.z < vz - boundR) ||
      (a.z > vz + boundR && b.z > vz + boundR) ||
      (a.y < vy - boundR && b.y < vy - boundR) ||
      (a.y > vy + boundR && b.y > vy + boundR)
    ) {
      return;
    }

    const parts = v.parts;
    const pitch = v.pitch ?? 0;
    const roll = v.roll ?? 0;
    const use3DQuat = Math.abs(pitch) > 1e-4 || Math.abs(roll) > 1e-4;
    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);

    // Transform segment [a, b] into vehicle root-local hull coordinates
    let lax: number;
    let lay: number;
    let laz: number;
    let lbx: number;
    let lby: number;
    let lbz: number;

    if (use3DQuat) {
      Quaternion.RotationYawPitchRollToRef(v.yaw, pitch, roll, this.tmpVehQuat);
      this.tmpVehInvQuat.copyFrom(this.tmpVehQuat).conjugateInPlace();
      this.tmpLocalA.set(a.x - vx, a.y - vy, a.z - vz);
      this.tmpLocalA.rotateByQuaternionToRef(this.tmpVehInvQuat, this.tmpLocalA);
      this.tmpLocalB.set(b.x - vx, b.y - vy, b.z - vz);
      this.tmpLocalB.rotateByQuaternionToRef(this.tmpVehInvQuat, this.tmpLocalB);
      lax = this.tmpLocalA.x;
      lay = this.tmpLocalA.y;
      laz = this.tmpLocalA.z;
      lbx = this.tmpLocalB.x;
      lby = this.tmpLocalB.y;
      lbz = this.tmpLocalB.z;
    } else {
      const adx = a.x - vx;
      const adz = a.z - vz;
      lax = adx * cosY - adz * sinY;
      lay = a.y - vy;
      laz = adx * sinY + adz * cosY;
      const bdx = b.x - vx;
      const bdz = b.z - vz;
      lbx = bdx * cosY - bdz * sinY;
      lby = b.y - vy;
      lbz = bdx * sinY + bdz * cosY;
    }

    const slab = this.tmpSlabOut;

    if (!parts || parts.length === 0) {
      if (
        this.segmentIntersectsAABBWithNormal(
          lax,
          lay,
          laz,
          lbx,
          lby,
          lbz,
          0,
          h * 0.5,
          0,
          hw,
          h * 0.5 + 0.1,
          hl,
          slab
        )
      ) {
        out.hit = true;
        out.t = slab.t;
        out.part = null;
        if (use3DQuat) {
          this.tmpLocalN.set(slab.nx, slab.ny, slab.nz);
          this.tmpLocalN.rotateByQuaternionToRef(this.tmpVehQuat, this.tmpWorldN);
          out.normalX = this.tmpWorldN.x;
          out.normalY = this.tmpWorldN.y;
          out.normalZ = this.tmpWorldN.z;
        } else {
          out.normalX = slab.nx * cosY + slab.nz * sinY;
          out.normalY = slab.ny;
          out.normalZ = -slab.nx * sinY + slab.nz * cosY;
        }
      }
      return;
    }

    // Lazily compute turret-local segment ONLY if vehicle has turret-attached parts
    let turretPrepared = false;
    let tax = 0;
    let tay = 0;
    let taz = 0;
    let tbx = 0;
    let tby = 0;
    let tbz = 0;
    let cT = 1;
    let sT = 0;

    let bestT = 2.0;
    let bestPart: CompoundHitboxPart | null = null;
    let bestHullNX = 0;
    let bestHullNY = 1;
    let bestHullNZ = 0;

    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      if (part.attach === 'turret') {
        if (!turretPrepared) {
          turretPrepared = true;
          const relYaw = (v.turretYaw ?? v.yaw) - v.yaw;
          cT = Math.cos(relYaw);
          sT = Math.sin(relYaw);
          const pY = v.turretPivotY ?? 0;
          const pZ = v.turretPivotZ ?? 0;
          const daX = lax;
          const daZ = laz - pZ;
          tax = daX * cT - daZ * sT;
          tay = lay - pY;
          taz = daX * sT + daZ * cT;
          const dbX = lbx;
          const dbZ = lbz - pZ;
          tbx = dbX * cT - dbZ * sT;
          tby = lby - pY;
          tbz = dbX * sT + dbZ * cT;
        }
        if (
          this.segmentIntersectsAABBWithNormal(
            tax,
            tay,
            taz,
            tbx,
            tby,
            tbz,
            part.cx,
            part.cy,
            part.cz,
            part.hx,
            part.hy,
            part.hz,
            slab
          )
        ) {
          if (slab.t < bestT) {
            bestT = slab.t;
            bestPart = part;
            // Rotate turret-local normal into hull-local space (+relYaw)
            bestHullNX = slab.nx * cT + slab.nz * sT;
            bestHullNY = slab.ny;
            bestHullNZ = -slab.nx * sT + slab.nz * cT;
          }
        }
      } else {
        if (
          this.segmentIntersectsAABBWithNormal(
            lax,
            lay,
            laz,
            lbx,
            lby,
            lbz,
            part.cx,
            part.cy,
            part.cz,
            part.hx,
            part.hy,
            part.hz,
            slab
          )
        ) {
          if (slab.t < bestT) {
            bestT = slab.t;
            bestPart = part;
            bestHullNX = slab.nx;
            bestHullNY = slab.ny;
            bestHullNZ = slab.nz;
          }
        }
      }
    }

    if (bestT <= 1.0 && bestPart) {
      out.hit = true;
      out.t = bestT;
      out.part = bestPart;
      if (use3DQuat) {
        this.tmpLocalN.set(bestHullNX, bestHullNY, bestHullNZ);
        this.tmpLocalN.rotateByQuaternionToRef(this.tmpVehQuat, this.tmpWorldN);
        out.normalX = this.tmpWorldN.x;
        out.normalY = this.tmpWorldN.y;
        out.normalZ = this.tmpWorldN.z;
      } else {
        out.normalX = bestHullNX * cosY + bestHullNZ * sinY;
        out.normalY = bestHullNY;
        out.normalZ = -bestHullNX * sinY + bestHullNZ * cosY;
      }
    }
  }

  /**
   * Side-effect-free diagnostic raycast against ALL live compound soldier & vehicle hitboxes
   * (used by automated geometric accuracy & silhouette-gap verification tests!).
   */
  public raycastCompoundTest(
    a: Vector3,
    b: Vector3,
    soldiers: HitTargetSoldier[],
    vehicles: HitTargetVehicle[]
  ): {
    hit: boolean;
    category: 'none' | 'soldier' | 'vehicle';
    targetId: string | null;
    partName: string | null;
    zone: string | null;
    dmgMult: number;
    headshot: boolean;
    critical: boolean;
    heavyArmor: boolean;
    t: number;
    impactPoint: [number, number, number] | null;
    impactNormal: [number, number, number] | null;
  } {
    let bestT = 2.0;
    let cat: 'none' | 'soldier' | 'vehicle' = 'none';
    let targetId: string | null = null;
    let partName: string | null = null;
    let zone: string | null = null;
    let dmgMult = 1;
    let headshot = false;
    let critical = false;
    let heavyArmor = false;
    let nx = 0;
    let ny = 1;
    let nz = 0;

    for (let vi = 0; vi < vehicles.length; vi++) {
      const v = vehicles[vi];
      if (!v.alive) continue;
      this.segmentIntersectsVehicleCompound(a, b, v, this.tmpVehHit);
      if (this.tmpVehHit.hit && this.tmpVehHit.t < bestT) {
        bestT = this.tmpVehHit.t;
        cat = 'vehicle';
        targetId = v.id;
        partName = this.tmpVehHit.part?.name ?? 'hull';
        zone = this.tmpVehHit.part?.zone ?? 'hull_side';
        dmgMult = this.tmpVehHit.part?.dmgMult ?? 1;
        headshot = false;
        critical = Boolean(this.tmpVehHit.part?.critical);
        heavyArmor = Boolean(this.tmpVehHit.part?.heavyArmor);
        nx = this.tmpVehHit.normalX;
        ny = this.tmpVehHit.normalY;
        nz = this.tmpVehHit.normalZ;
      }
    }

    for (let si = 0; si < soldiers.length; si++) {
      const s = soldiers[si];
      if (!s.alive) continue;
      this.segmentIntersectsSoldierCompound(a, b, s, 2.2, this.tmpSoldierHit);
      if (this.tmpSoldierHit.hit && this.tmpSoldierHit.t < bestT) {
        bestT = this.tmpSoldierHit.t;
        cat = 'soldier';
        targetId = s.id;
        partName = this.tmpSoldierHit.zone;
        zone = this.tmpSoldierHit.zone;
        dmgMult = this.tmpSoldierHit.dmgMult;
        headshot = this.tmpSoldierHit.headshot;
        critical = this.tmpSoldierHit.headshot;
        heavyArmor = false;
        nx = this.tmpSoldierHit.normalX;
        ny = this.tmpSoldierHit.normalY;
        nz = this.tmpSoldierHit.normalZ;
      }
    }

    if (cat === 'none') {
      return {
        hit: false,
        category: 'none',
        targetId: null,
        partName: null,
        zone: null,
        dmgMult: 0,
        headshot: false,
        critical: false,
        heavyArmor: false,
        t: -1,
        impactPoint: null,
        impactNormal: null,
      };
    }

    const pt = Vector3.Lerp(a, b, bestT);
    return {
      hit: true,
      category: cat,
      targetId,
      partName,
      zone,
      dmgMult: Number(dmgMult.toFixed(2)),
      headshot,
      critical,
      heavyArmor,
      t: Number(bestT.toFixed(4)),
      impactPoint: [Number(pt.x.toFixed(3)), Number(pt.y.toFixed(3)), Number(pt.z.toFixed(3))],
      impactNormal: [Number(nx.toFixed(3)), Number(ny.toFixed(3)), Number(nz.toFixed(3))],
    };
  }

  /** Returns a read-only diagnostic snapshot of active in-flight projectiles (orientation & guidance audit). */
  public getActiveProjectilesSnapshot(): {
    kind: ProjectileKind;
    weaponName: string;
    guidance: GuidanceMode;
    phase: string;
    pos: [number, number, number];
    vel: [number, number, number];
    alignDot: number;
    team: Team;
    isPlayerOwned: boolean;
    alwaysMiss: boolean;
    spoofed: boolean;
  }[] {
    const out: {
      kind: ProjectileKind;
      weaponName: string;
      guidance: GuidanceMode;
      phase: string;
      pos: [number, number, number];
      vel: [number, number, number];
      alignDot: number;
      team: Team;
      isPlayerOwned: boolean;
      alwaysMiss: boolean;
      spoofed: boolean;
    }[] = [];
    for (let i = 0; i < this.activeCount; i++) {
      const p = this.pool[i];
      const vLen = p.vel.length();
      let alignDot = 1.0;
      if (p.mesh && p.mesh.rotationQuaternion && vLen > 0.01) {
        const fwd = new Vector3(0, 0, 1).rotateByQuaternionToRef(p.mesh.rotationQuaternion, new Vector3()).normalize();
        alignDot = (fwd.x * p.vel.x + fwd.y * p.vel.y + fwd.z * p.vel.z) / vLen;
      }
      out.push({
        kind: p.kind,
        weaponName: p.weaponName,
        guidance: p.guidance,
        phase: p.topAttackPhase,
        pos: [Number(p.pos.x.toFixed(2)), Number(p.pos.y.toFixed(2)), Number(p.pos.z.toFixed(2))],
        vel: [Number(p.vel.x.toFixed(2)), Number(p.vel.y.toFixed(2)), Number(p.vel.z.toFixed(2))],
        alignDot: Number(alignDot.toFixed(4)),
        team: p.team,
        isPlayerOwned: p.isPlayerOwned,
        alwaysMiss: p.alwaysMiss,
        spoofed: p.spoofed,
      });
    }
    return out;
  }

  /** Zero-GC scan returning the nearest active non-spoofed homing/top-attack missile distance (m) locked onto `vehicleId`, or -1 if clear! */
  public getIncomingMissileDistance(vehicleId: string, vehiclePos: Vector3): number {
    let bestSq = Infinity;
    for (let i = 0; i < this.activeCount; i++) {
      const p = this.pool[i];
      if (p.spoofed || p.guidance === 'none' || p.lockTargetVehicleId !== vehicleId) continue;
      const dx = p.pos.x - vehiclePos.x;
      const dy = p.pos.y - vehiclePos.y;
      const dz = p.pos.z - vehiclePos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestSq) bestSq = dSq;
    }
    return bestSq < Infinity ? Math.sqrt(bestSq) : -1;
  }

  /** Zero-GC count of active in-flight projectiles matching `kind`. */
  public getActiveCountByKind(kind: ProjectileKind): number {
    let count = 0;
    for (let i = 0; i < this.activeCount; i++) {
      if (this.pool[i].kind === kind) count++;
    }
    return count;
  }

  /** Returns number of live armed C4 packs planted by the player. */
  public getPlayerC4Count(): number {
    let count = 0;
    for (let i = 0; i < this.c4Packs.length; i++) {
      if (this.c4Packs[i].ownerId === 'player') count++;
    }
    return count;
  }

  /** Clears all in-flight projectiles, tracers, and planted C4 packs cleanly on match reset. */
  public reset(): void {
    this.fpvInput = null;
    this.lastFpvDetonation = null;
    while (this.activeCount > 0) {
      this.despawnAt(this.activeCount - 1);
    }
    this.usTracerMaster.thinInstanceCount = 0;
    this.usTracerMaster.setEnabled(false);
    this.ruTracerMaster.thinInstanceCount = 0;
    this.ruTracerMaster.setEnabled(false);
    for (let i = 0; i < this.c4Packs.length; i++) {
      this.c4Packs[i].mesh.dispose();
    }
    this.c4Packs.length = 0;
  }

  private pointToSegmentDist(pt: Vector3, a: Vector3, b: Vector3): number {
    this.tmpAB.set(b.x - a.x, b.y - a.y, b.z - a.z);
    const lenSq = this.tmpAB.lengthSquared();
    if (lenSq < 0.00001) return Vector3.Distance(pt, a);
    this.tmpAP.set(pt.x - a.x, pt.y - a.y, pt.z - a.z);
    const t = Math.max(0, Math.min(1, Vector3.Dot(this.tmpAP, this.tmpAB) / lenSq));
    this.tmpClosest.set(a.x + this.tmpAB.x * t, a.y + this.tmpAB.y * t, a.z + this.tmpAB.z * t);
    return Vector3.Distance(pt, this.tmpClosest);
  }
}
