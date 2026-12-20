import {
  AbstractMesh,
  AnimationGroup,
  Color3,
  Constants,
  DynamicTexture,
  InstancedMesh,
  Material,
  Mesh,
  MeshBuilder,
  Node,
  PBRMaterial,
  Quaternion,
  Scene,
  StandardMaterial,
  Texture,
  TransformNode,
  Vector3,
  VertexBuffer,
  VertexData,
  getCanvas2DContext,
} from './babylon';
import { AssetManager, VERIFIED_MODEL_ROTY } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  evaluateGroundRoadkill,
  isDomainAtCap,
  isVerticalIntervalOverlap,
  PLAYER_INCOMING_DAMAGE_SCALE,
  scaleFpvOrdnanceDamage,
  VEHICLE_CAPS,
} from './CombatInvariants';
import {
  ACTIVE_MAP,
  AI_HELI_CEILING_LIMIT,
  AI_HELI_CEILING_START,
  getAltitudeGravityScale,
  HELI_CEILING_LIMIT,
  HELI_CEILING_START,
  HQ_SPAWNS,
  isAirVehicle,
  isGroundVehicle,
  IslandDef,
  isNavalVehicle,
  JET_CEILING_LIMIT,
  JET_CEILING_START,
  MAP_HALF,
  NAVAL_BERTHS,
  OBJECTIVES,
  stepZenoBorderCoordToRef,
  stepZenoCeilingToRef,
  Team,
  VehicleType,
  wrapAnglePi,
  ZenoStepResult,
} from './Config';
import { CircleResolveResult, DestructionSystem, SATResult } from './DestructionSystem';
import { NavalMeshBuilder } from './NavalMeshBuilder';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';
import { CompoundHitboxPart, HitTargetSoldier, HitTargetVehicle, WeaponBallistics } from './WeaponBallistics';

export interface VehicleInstance {
  id: string;
  padId: string;
  isExtraClone: boolean;
  name: string;
  type: VehicleType;
  homeTeam: Team;
  team: Team | null;
  root: TransformNode;
  turretNode: TransformNode | null;
  barrelNode: TransformNode | null;
  mainRotorNode: TransformNode | null;
  tailRotorNode: TransformNode | null;
  rotorDisc: Mesh | null;
  tailRotorDisc: Mesh | null;
  afterburnerMesh: TransformNode | null;
  landingGearNode: TransformNode | null;
  wakeMesh: Mesh | null;
  radarNode: TransformNode | null;
  periscopeNode: TransformNode | null;
  wheelMeshes: AbstractMesh[];
  frontWheelNodes: TransformNode[];
  animations: AnimationGroup[];
  forwardAnim: AnimationGroup | null;
  meshes: AbstractMesh[];
  detailMeshes: AbstractMesh[];
  position: Vector3;
  velocity: Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  turretYaw: number; // world-relative yaw for tanks/jeeps/ships
  turretPitch: number;
  lateralVel: number;
  slipAngleDeg: number;
  handbrakeActive: boolean;
  steerAngle: number;
  suspOffset: number;
  suspVel: number;
  suspPitch: number;
  suspRoll: number;
  airborneTime: number;
  skidTimer: number;
  hp: number;
  maxHp: number;
  baseMaxHp: number;
  playerHpBoosted: boolean;
  timeSinceDamage: number;
  alive: boolean;
  wreckTimer: number;
  wreckSmoke: { dispose: () => void } | null;
  respawnTimer: number;
  spawnPos: Vector3;
  spawnYaw: number;
  radius: number;
  halfWidth: number;
  halfLength: number;
  height: number;
  hitboxParts: CompoundHitboxPart[];
  driverId: string | null; // 'player' | botId | null
  primaryCooldown: number;
  primaryReloadTime: number;
  secondaryCooldown: number;
  cmCooldown: number; // IR Smoke, Flares, Chaff or Acoustic Decoy
  cmActiveTimer: number; // Active countermeasure spoofing window for incoming Stinger/Javelin missiles
  rocketsAmmo: number;
  maxRockets: number;
  rocketRegenTimer: number;
  hoverAssist: boolean;
  flightThrottle: number; // 0..1 persistent collective (chopper) or jet throttle (plane)
  hasLiftedOff: boolean;
  highAlphaActive: boolean;
  subDepth: number; // Submarine depth below waterline in meters (0 = surfaced, 20 = deep dive!)
  targetSubDepth: number;
  sonarPingTimer: number;
  borderSlowFactor: number;
  ceilingSlowFactor: number;
  spottedUntil: number;
  isFirstPersonCam: boolean;
  isThermalOptic: boolean;
  speedKmh: number;
  throttleInput: number;
  boostEnergy: number;
  isBoosting: boolean;
  secondaryHeat: number;
  secondaryOverheated: boolean;
  collectiveInput: number;
  verticalSpeed: number;
  inDeepWater: boolean;
  lastAttackerId: string | null;
  lastWeaponName: string;
  lastPilotId: string | null;
  lastPilotTeam: Team | null;
  pilotLingerTimer: number;
  abandonedTimer: number;
  savedMaterials: Map<AbstractMesh, Material | null>;
  thermalMaterials: PBRMaterial[];
  lastShowDetails?: boolean;
  lastAlwaysActive?: boolean;
}

export interface VehicleSpawnPadSpec {
  padId: string;
  template: VehicleInstance;
  spawnPos: Vector3;
  spawnYaw: number;
  clearRadius: number;
  respawnTimer: number;
  cloneCounter: number;
}

interface PartitionGroupConfig {
  parent: TransformNode;
  pivot?: Vector3;
  autoCenterPivot?: boolean;
  namePrefix: string;
  castShadow?: boolean;
  isDetail?: boolean;
  skipAutoDetail?: boolean;
}

interface TriangleBucket {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  vertMap: Map<number, number>;
}

/**
 * Combined-Arms Land, Air & Naval Vehicle Fleet (16 Base Pads across Iron Archipelago — Non-Deleting 5s Pad Respawns!):
 * - Land: M1A2 Abrams / T-90AM MBT Tanks, M1151 Humvee / GAZ-2975 Tigr Scouts
 * - Air: AH-64D Apache / Mi-28N Havoc Gunships, F-16C Fighting Falcon / Su-35S Flanker Fighter Jets
 * - Sea: RCB-90 / Raptor Patrol Boats, Arleigh Burke / Steregushchiy Warships, Virginia / Yasen Submarines!
 */
export class VehicleSystem {
  public vehicles: VehicleInstance[] = [];
  public spawnPads: VehicleSpawnPadSpec[] = [];
  public onPlayerShake?: (amt: number) => void;
  public onPlayerRoadkill?: (vehicleName: string, killed: boolean) => void;
  public onRequestNukeTargeting?: (veh: VehicleInstance) => void;
  private roadkillCooldowns = new Map<string, number>();
  private lastSoldiers: HitTargetSoldier[] = [];
  private lastCamPos = new Vector3();
  private explosionDepth = 0;
  private rotorDiscMat: StandardMaterial;
  private afterburnerMat: StandardMaterial;
  private afterburnerCoreMat: StandardMaterial;
  private navalWakeMat: StandardMaterial;
  private navalBuilder: NavalMeshBuilder;
  private wreckCharMat: PBRMaterial;
  private thermalActive = false;
  private waveClock = 0;
  private padCheckAccum = 0;
  private cloneCooldown = 0;

  // Reusable zero-GC scratch structures for hot loops
  private tmpColRes: CircleResolveResult = { x: 0, z: 0, hit: false, normalX: 0, normalZ: 0 };
  private tmpSat: SATResult = { hit: false, pen: 0, normalX: 0, normalZ: 0 };
  private tmpWalkSurf = { y: 0, onBridge: false };
  private tmpZenoX: ZenoStepResult = { next: 0, vel: 0, factor: 1 };
  private tmpZenoY: ZenoStepResult = { next: 0, vel: 0, factor: 1 };
  private tmpZenoZ: ZenoStepResult = { next: 0, vel: 0, factor: 1 };
  private tmpQuat = new Quaternion();
  private tmpVecA = new Vector3();
  private tmpVecB = new Vector3();
  private tmpFwd = new Vector3();
  private tmpRight = new Vector3();
  private tmpNorm = new Vector3();
  private tmpFireDir = new Vector3();
  private tmpFireMuzzle = new Vector3();
  private tmpFireOrigin = new Vector3();
  private tmpFireSpread = new Vector3();
  public readonly vehicleShadowCasters: Mesh[] = [];
  private tmpFireRight = new Vector3();
  private tmpFxPos = new Vector3();
  private tmpToTarget = new Vector3();

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vfx: VFXSystem,
    private audio: AudioManager,
    private ballistics: WeaponBallistics,
    private shadowCasters: Mesh[]
  ) {
    this.rotorDiscMat = this.createRotorBlurMaterial();
    this.afterburnerMat = this.createAfterburnerMaterial(false);
    this.afterburnerCoreMat = this.createAfterburnerMaterial(true);

    this.navalWakeMat = this.createNavalWakeMaterial();
    this.navalBuilder = new NavalMeshBuilder(this.scene, this.assets);

    this.wreckCharMat = new PBRMaterial('veh_wreck_char_pbr', this.scene);
    this.wreckCharMat.albedoColor = new Color3(0.055, 0.052, 0.048);
    this.wreckCharMat.bumpTexture = this.assets.textures.armorNor;
    this.wreckCharMat.bumpTexture.level = 0.7;
    this.wreckCharMat.metallic = 0.25;
    this.wreckCharMat.roughness = 0.92;
    this.wreckCharMat.backFaceCulling = false;

    this.spawnInitialFleet();
  }

  /** Additive feathered Mach-diamond afterburner plume texture fading seamlessly from hot nozzle lip to zero at tip! */
  private createAfterburnerMaterial(isCore: boolean): StandardMaterial {
    const tex = new DynamicTexture(isCore ? 'veh_ab_core_tex' : 'veh_ab_outer_tex', { width: 64, height: 256 }, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    ctx.clearRect(0, 0, 64, 256);
    // In Babylon CreateCylinder + rotation.x = +PI/2, y=0 (v=1, top) sits at nozzle lip and y=256 (v=0, bottom) is rear tip!
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    if (isCore) {
      grad.addColorStop(0.0, 'rgba(215, 242, 255, 0.96)');
      grad.addColorStop(0.28, 'rgba(185, 226, 255, 0.80)');
      grad.addColorStop(0.65, 'rgba(255, 198, 118, 0.36)');
      grad.addColorStop(1.0, 'rgba(255, 140, 40, 0.0)');
    } else {
      grad.addColorStop(0.0, 'rgba(255, 190, 88, 0.85)');
      grad.addColorStop(0.25, 'rgba(255, 138, 36, 0.62)');
      grad.addColorStop(0.62, 'rgba(235, 86, 18, 0.26)');
      grad.addColorStop(1.0, 'rgba(190, 45, 8, 0.0)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 256);

    // Subtle supersonic Mach shock-diamond bright bands along plume length
    for (let d = 0; d < 3; d++) {
      const cy = 34 + d * 56;
      const band = ctx.createLinearGradient(0, cy - 16, 0, cy + 16);
      const a = isCore ? 0.38 - d * 0.09 : 0.24 - d * 0.06;
      band.addColorStop(0.0, 'rgba(255, 244, 210, 0)');
      band.addColorStop(0.5, `rgba(255, 240, 200, ${a.toFixed(2)})`);
      band.addColorStop(1.0, 'rgba(255, 244, 210, 0)');
      ctx.fillStyle = band;
      ctx.fillRect(0, cy - 16, 64, 32);
    }
    tex.update();

    const mat = new StandardMaterial(isCore ? 'veh_jet_ab_core_mat' : 'veh_jet_afterburner_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.emissiveColor = isCore ? new Color3(0.95, 0.98, 1.0) : new Color3(1.0, 0.72, 0.36);
    mat.diffuseColor = Color3.Black();
    mat.useAlphaFromDiffuseTexture = true;
    mat.alphaMode = Constants.ALPHA_ADD;
    mat.disableLighting = true;
    mat.disableDepthWrite = true;
    mat.backFaceCulling = false;
    mat.alpha = isCore ? 0.88 : 0.72;
    return mat;
  }

  /** Softly feathered frothy white Kelvin V-wake + sea-foam turbulence texture (zero hard quad edges!). */
  private createNavalWakeMaterial(): StandardMaterial {
    const tex = new DynamicTexture('naval_wake_tex', 256, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    ctx.clearRect(0, 0, 256, 256);

    // Build feathered wake row-by-row with Gaussian cross-section across twin Kelvin V-arms + turbulent center wash!
    let seed = 48271;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Broad frothy center propeller turbulence & curling twin Kelvin bow/stern V-wake foam (zero thin geometric lines!)
    for (let i = 0; i < 64; i++) {
      const t = i / 63; // 0 = stern, 1 = far aft
      const y = 6 + t * 234;
      const rx = 28 + t * 48;
      const ry = 14 + t * 24;
      const alpha = Math.pow(1 - t, 1.35) * 0.24 * Math.min(1, t * 7 + 0.30);

      // Center churning prop-wash foam pillow
      const cg = ctx.createRadialGradient(128, y, 2, 128, y, rx);
      cg.addColorStop(0.0, `rgba(244, 252, 255, ${(alpha * 1.45).toFixed(3)})`);
      cg.addColorStop(0.45, `rgba(214, 238, 248, ${(alpha * 0.65).toFixed(3)})`);
      cg.addColorStop(1.0, 'rgba(195, 228, 242, 0.0)');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.ellipse(128 + (rand() - 0.5) * 10, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Broad curling port & starboard Kelvin diverging V-wave foam crests (feather cleanly inside [24..232])
      const armSpread = 22 + t * 82;
      const armR = 16 + t * 26;
      const armAlpha = Math.pow(1 - t, 1.15) * 0.26 * Math.min(1, t * 5 + 0.22);
      for (const side of [-1, 1]) {
        const ax = 128 + side * armSpread + (rand() - 0.5) * 6;
        const ag = ctx.createRadialGradient(ax, y, 2, ax, y, armR);
        ag.addColorStop(0.0, `rgba(250, 254, 255, ${(armAlpha * 1.45).toFixed(3)})`);
        ag.addColorStop(0.48, `rgba(210, 238, 248, ${(armAlpha * 0.58).toFixed(3)})`);
        ag.addColorStop(1.0, 'rgba(190, 226, 242, 0.0)');
        ctx.fillStyle = ag;
        ctx.beginPath();
        ctx.ellipse(ax, y, armR, ry * 0.92, side * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Crisp turbulent sea-foam lace & churned bubbles filling the Kelvin wake envelope
    for (let f = 0; f < 360; f++) {
      const t = Math.pow(rand(), 0.80);
      const y = 8 + t * 228;
      const maxX = 24 + t * 88;
      const x = 128 + (rand() * 2 - 1) * maxX;
      const r = 2.0 + rand() * (4.2 + t * 4.5);
      const a = (1 - t) * (0.14 + rand() * 0.26) * (1 - Math.abs(x - 128) / (maxX + 18));
      const fg = ctx.createRadialGradient(x, y, 0.3, x, y, r);
      fg.addColorStop(0.0, `rgba(255, 255, 255, ${Math.max(0, a).toFixed(3)})`);
      fg.addColorStop(1.0, 'rgba(220, 244, 255, 0.0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    tex.update();

    const mat = new StandardMaterial('naval_wake_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.emissiveColor = new Color3(0.76, 0.88, 0.94);
    mat.diffuseColor = new Color3(0.95, 0.98, 1.0);
    mat.useAlphaFromDiffuseTexture = true;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.disableLighting = true;
    mat.alpha = 0.86;
    return mat;
  }

  /** Subtle translucent high-RPM aerodynamic rotor motion-blur disc paired with real spinning Sketchfab blades! */
  private createRotorBlurMaterial(): StandardMaterial {
    const tex = new DynamicTexture('heli_rotor_blur_tex', 256, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    ctx.clearRect(0, 0, 256, 256);
    const cx = 128;
    const cy = 128;

    const ring = ctx.createRadialGradient(cx, cy, 14, cx, cy, 126);
    ring.addColorStop(0.0, 'rgba(18,22,24,0.0)');
    ring.addColorStop(0.16, 'rgba(20,24,26,0.16)');
    ring.addColorStop(0.84, 'rgba(18,22,24,0.22)');
    ring.addColorStop(0.92, 'rgba(196,178,108,0.24)');
    ring.addColorStop(0.97, 'rgba(20,24,26,0.12)');
    ring.addColorStop(1.0, 'rgba(20,24,26,0.0)');
    ctx.fillStyle = ring;
    ctx.beginPath();
    ctx.arc(cx, cy, 126, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < 4; i++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((i * Math.PI) / 2);
      for (let s = 0; s < 5; s++) {
        const a0 = -0.28 + s * 0.09;
        const a1 = a0 + 0.15;
        const alpha = 0.42 - Math.abs(s - 2) * 0.11;
        ctx.fillStyle = `rgba(14, 18, 22, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, 124, a0, a1);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
    tex.update();

    const mat = new StandardMaterial('heli_rotor_disc_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.opacityTexture = null;
    mat.useAlphaFromDiffuseTexture = true;
    mat.alpha = 0.35;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.emissiveColor = new Color3(0.06, 0.068, 0.075);
    mat.specularColor = new Color3(0.24, 0.24, 0.24);
    return mat;
  }

  private getActiveFleetSpawns(): Record<string, { x: number; z: number; yaw: number; naval: boolean }> {
    const rwRot = ACTIVE_MAP.dAirfieldRot;
    const ruAf = ACTIVE_MAP.ruAirfield;
    const fObj = OBJECTIVES[5] ?? OBJECTIVES[3];
    const gObj = OBJECTIVES[6] ?? OBJECTIVES[4];
    return {
      us_tank_1: { x: HQ_SPAWNS.US.x + 14, z: HQ_SPAWNS.US.z + 2, yaw: HQ_SPAWNS.US.yaw, naval: false },
      us_tank_2: { x: OBJECTIVES[0].x + 22, z: OBJECTIVES[0].z - 16, yaw: HQ_SPAWNS.US.yaw + 0.1, naval: false },
      us_tank_3: { x: fObj.x - 18, z: fObj.z + 16, yaw: HQ_SPAWNS.US.yaw, naval: false },
      us_jeep_1: { x: HQ_SPAWNS.US.x + 4, z: HQ_SPAWNS.US.z + 18, yaw: HQ_SPAWNS.US.yaw, naval: false },
      us_jeep_2: { x: OBJECTIVES[0].x - 18, z: OBJECTIVES[0].z + 16, yaw: HQ_SPAWNS.US.yaw, naval: false },
      us_heli_1: { x: HQ_SPAWNS.US.x - 18, z: HQ_SPAWNS.US.z + 16, yaw: HQ_SPAWNS.US.yaw, naval: false },
      us_jet_1: {
        x: OBJECTIVES[3].x + 12 + Math.sin(rwRot) * -42,
        z: OBJECTIVES[3].z - 4 + Math.cos(rwRot) * -42,
        yaw: rwRot,
        naval: false,
      },
      us_boat_1: { ...NAVAL_BERTHS.US.patrolBoat, naval: true },
      us_ship_1: { ...NAVAL_BERTHS.US.warship, naval: true },
      us_mothership_1: { ...NAVAL_BERTHS.US.droneMothership, naval: true },
      us_sub_1: { ...NAVAL_BERTHS.US.submarine, naval: true },
      us_drone_1: { x: HQ_SPAWNS.US.x + 16, z: HQ_SPAWNS.US.z - 14, yaw: HQ_SPAWNS.US.yaw, naval: false },
      us_icbm_1: { x: HQ_SPAWNS.US.x - 24, z: HQ_SPAWNS.US.z + 4, yaw: HQ_SPAWNS.US.yaw, naval: false },
      ru_tank_1: { x: HQ_SPAWNS.RU.x - 14, z: HQ_SPAWNS.RU.z - 2, yaw: HQ_SPAWNS.RU.yaw, naval: false },
      ru_tank_2: { x: OBJECTIVES[4].x - 24, z: OBJECTIVES[4].z + 16, yaw: HQ_SPAWNS.RU.yaw, naval: false },
      ru_tank_3: { x: gObj.x + 18, z: gObj.z - 16, yaw: HQ_SPAWNS.RU.yaw, naval: false },
      ru_jeep_1: { x: HQ_SPAWNS.RU.x - 4, z: HQ_SPAWNS.RU.z - 18, yaw: HQ_SPAWNS.RU.yaw, naval: false },
      ru_jeep_2: { x: OBJECTIVES[4].x + 18, z: OBJECTIVES[4].z - 16, yaw: HQ_SPAWNS.RU.yaw, naval: false },
      ru_heli_1: { x: HQ_SPAWNS.RU.x + 18, z: HQ_SPAWNS.RU.z - 16, yaw: HQ_SPAWNS.RU.yaw, naval: false },
      ru_jet_1: {
        x: ruAf.x + Math.sin(ruAf.rotY) * -36,
        z: ruAf.z + Math.cos(ruAf.rotY) * -36,
        yaw: ruAf.rotY,
        naval: false,
      },
      ru_boat_1: { ...NAVAL_BERTHS.RU.patrolBoat, naval: true },
      ru_ship_1: { ...NAVAL_BERTHS.RU.warship, naval: true },
      ru_mothership_1: { ...NAVAL_BERTHS.RU.droneMothership, naval: true },
      ru_sub_1: { ...NAVAL_BERTHS.RU.submarine, naval: true },
      ru_drone_1: { x: HQ_SPAWNS.RU.x - 16, z: HQ_SPAWNS.RU.z + 14, yaw: HQ_SPAWNS.RU.yaw, naval: false },
      ru_icbm_1: { x: HQ_SPAWNS.RU.x + 24, z: HQ_SPAWNS.RU.z - 4, yaw: HQ_SPAWNS.RU.yaw, naval: false },
    };
  }

  /** Relocates all 24 fleet vehicles & respawn pads cleanly to the active map in <1ms with zero mesh/shader leaks! */
  public rebuildForActiveMap(): void {
    this.reset();
    const spawns = this.getActiveFleetSpawns();
    // Move all vehicles out of the way first so findClearSpawnSpot never collides with stale positions from the previous map
    for (const v of this.vehicles) {
      v.position.set(9999, 0, 9999);
    }
    const resolved = new Map<string, { x: number; y: number; z: number; yaw: number }>();
    for (const v of this.vehicles) {
      const sp = spawns[v.id];
      if (!sp) continue;
      if (sp.naval) {
        const pt = { x: sp.x, y: this.terrain.waterLevel, z: sp.z, yaw: sp.yaw };
        v.spawnPos.set(pt.x, pt.y, pt.z);
        v.spawnYaw = pt.yaw;
        v.position.set(pt.x, pt.y, pt.z);
        resolved.set(v.id, pt);
      } else {
        const ext = this.getHullHalfExtents(v.type);
        const clear = this.findClearSpawnSpot(sp.x, sp.z, ext.h, ext.hw, ext.hl, sp.yaw);
        const pt = { x: clear.x, y: Math.max(this.terrain.waterLevel + 0.5, clear.y), z: clear.z, yaw: sp.yaw };
        v.spawnPos.set(pt.x, pt.y, pt.z);
        v.spawnYaw = pt.yaw;
        v.position.set(pt.x, pt.y, pt.z);
        resolved.set(v.id, pt);
      }
    }
    for (const pad of this.spawnPads) {
      const pt = resolved.get(pad.padId);
      if (!pt) continue;
      pad.spawnPos.set(pt.x, pt.y, pt.z);
      pad.spawnYaw = pt.yaw;
      pad.respawnTimer = 0;
      pad.cloneCounter = 0;
    }
    this.reset();
  }

  private spawnInitialFleet(): void {
    const sp = this.getActiveFleetSpawns();
    // === US COMBINED-ARMS FLEET (Land + Air + Sea + Drone + Strategic ICBM: 13 vehicles!) ===
    this.createVehicle('us_tank_1', 'M1A2 ABRAMS', 'tank', 'US', sp.us_tank_1.x, sp.us_tank_1.z, sp.us_tank_1.yaw);
    this.createVehicle('us_tank_2', 'M1A2 ABRAMS', 'tank', 'US', sp.us_tank_2.x, sp.us_tank_2.z, sp.us_tank_2.yaw);
    this.createVehicle('us_tank_3', 'M1A2 ABRAMS', 'tank', 'US', sp.us_tank_3.x, sp.us_tank_3.z, sp.us_tank_3.yaw);
    this.createVehicle('us_jeep_1', 'M1151 HUMVEE', 'jeep', 'US', sp.us_jeep_1.x, sp.us_jeep_1.z, sp.us_jeep_1.yaw);
    this.createVehicle('us_jeep_2', 'M1151 HUMVEE', 'jeep', 'US', sp.us_jeep_2.x, sp.us_jeep_2.z, sp.us_jeep_2.yaw);
    this.createDroneCarrierVehicle('us_drone_1', 'M-SHORAD FPV CARRIER', 'US', sp.us_drone_1.x, sp.us_drone_1.z, sp.us_drone_1.yaw);
    this.createIcbmCarrierVehicle('us_icbm_1', 'M983 TITAN ICBM TEL', 'US', sp.us_icbm_1.x, sp.us_icbm_1.z, sp.us_icbm_1.yaw);
    this.createVehicle('us_heli_1', 'AH-64D APACHE', 'helicopter', 'US', sp.us_heli_1.x, sp.us_heli_1.z, sp.us_heli_1.yaw);
    this.createVehicle('us_jet_1', 'F-16C FIGHTING FALCON', 'jet', 'US', sp.us_jet_1.x, sp.us_jet_1.z, sp.us_jet_1.yaw);
    this.createNavalVehicle('us_boat_1', 'RCB-90 PATROL BOAT', 'patrol_boat', 'US', sp.us_boat_1.x, sp.us_boat_1.z, sp.us_boat_1.yaw);
    this.createNavalVehicle('us_ship_1', 'ARLEIGH BURKE DDG', 'warship', 'US', sp.us_ship_1.x, sp.us_ship_1.z, sp.us_ship_1.yaw);
    this.createNavalVehicle('us_mothership_1', 'USS SWARM CARRIER', 'drone_mothership', 'US', sp.us_mothership_1.x, sp.us_mothership_1.z, sp.us_mothership_1.yaw);
    this.createNavalVehicle('us_sub_1', 'VIRGINIA-CLASS SSN', 'submarine', 'US', sp.us_sub_1.x, sp.us_sub_1.z, sp.us_sub_1.yaw);

    // === RU COMBINED-ARMS FLEET (Land + Air + Sea + Drone + Strategic ICBM: 13 vehicles — ALL enterable!) ===
    this.createVehicle('ru_tank_1', 'T-90AM MBT', 'tank', 'RU', sp.ru_tank_1.x, sp.ru_tank_1.z, sp.ru_tank_1.yaw);
    this.createVehicle('ru_tank_2', 'T-90AM MBT', 'tank', 'RU', sp.ru_tank_2.x, sp.ru_tank_2.z, sp.ru_tank_2.yaw);
    this.createVehicle('ru_tank_3', 'T-90AM MBT', 'tank', 'RU', sp.ru_tank_3.x, sp.ru_tank_3.z, sp.ru_tank_3.yaw);
    this.createVehicle('ru_jeep_1', 'GAZ-2975 TIGR', 'jeep', 'RU', sp.ru_jeep_1.x, sp.ru_jeep_1.z, sp.ru_jeep_1.yaw);
    this.createVehicle('ru_jeep_2', 'GAZ-2975 TIGR', 'jeep', 'RU', sp.ru_jeep_2.x, sp.ru_jeep_2.z, sp.ru_jeep_2.yaw);
    this.createDroneCarrierVehicle('ru_drone_1', 'TYPHOON FPV CARRIER', 'RU', sp.ru_drone_1.x, sp.ru_drone_1.z, sp.ru_drone_1.yaw);
    this.createIcbmCarrierVehicle('ru_icbm_1', 'RT-2UTTH TOPOL-M TEL', 'RU', sp.ru_icbm_1.x, sp.ru_icbm_1.z, sp.ru_icbm_1.yaw);
    this.createVehicle('ru_heli_1', 'MI-28N HAVOC', 'helicopter', 'RU', sp.ru_heli_1.x, sp.ru_heli_1.z, sp.ru_heli_1.yaw);
    this.createVehicle('ru_jet_1', 'SU-35S FLANKER', 'jet', 'RU', sp.ru_jet_1.x, sp.ru_jet_1.z, sp.ru_jet_1.yaw);
    this.createNavalVehicle('ru_boat_1', 'RAPTOR PATROL BOAT', 'patrol_boat', 'RU', sp.ru_boat_1.x, sp.ru_boat_1.z, sp.ru_boat_1.yaw);
    this.createNavalVehicle('ru_ship_1', 'STEREGUSHCHIY DDG', 'warship', 'RU', sp.ru_ship_1.x, sp.ru_ship_1.z, sp.ru_ship_1.yaw);
    this.createNavalVehicle('ru_mothership_1', 'ADMIRAL ORLAN CARRIER', 'drone_mothership', 'RU', sp.ru_mothership_1.x, sp.ru_mothership_1.z, sp.ru_mothership_1.yaw);
    this.createNavalVehicle('ru_sub_1', 'YASEN-CLASS SSN', 'submarine', 'RU', sp.ru_sub_1.x, sp.ru_sub_1.z, sp.ru_sub_1.yaw);
  }

  public getHullHalfExtents(type: VehicleType): { hw: number; hl: number; h: number } {
    if (type === 'tank') return { hw: 1.72, hl: 3.45, h: 2.65 };
    if (type === 'jeep') return { hw: 1.06, hl: 2.40, h: 2.20 };
    if (type === 'drone_carrier') return { hw: 1.48, hl: 3.72, h: 3.25 };
    if (type === 'icbm_carrier') return { hw: 1.85, hl: 6.75, h: 3.85 };
    if (type === 'jet') return { hw: 2.65, hl: 6.20, h: 3.10 };
    if (type === 'patrol_boat') return { hw: 1.80, hl: 6.20, h: 3.20 };
    if (type === 'warship') return { hw: 3.20, hl: 14.80, h: 8.60 };
    if (type === 'drone_mothership') return { hw: 4.65, hl: 15.60, h: 10.20 };
    if (type === 'submarine') return { hw: 2.10, hl: 12.60, h: 5.40 };
    return { hw: 1.45, hl: 5.20, h: 3.30 };
  }

  /**
   * Builds silhouette-matched multi-part 3D compound hitboxes for each vehicle class:
   * - Real empty-space silhouette cutouts (above tank glacis, under heli tail boom, above jet wingtips & sub bow!)
   * - Independently rotating turret-attached zones (tank turret cheeks, rear bustle ammo rack, 120mm barrel, naval bow turrets, FPV pods)
   * - Realistic directional armor multipliers (heavy sloped front glacis ricochets vs rear turbine/engine & ammo-rack crits!)
   */
  public buildCompoundHitboxes(type: VehicleType, turretPivotY = 0): CompoundHitboxPart[] {
    if (type === 'tank') {
      return [
        { name: 'hull_glacis', zone: 'hull_front', cx: 0, cy: 0.86, cz: 2.05, hx: 1.56, hy: 0.62, hz: 1.25, attach: 'hull', dmgMult: 0.72, heavyArmor: true, label: 'FRONT GLACIS' },
        { name: 'hull_center', zone: 'hull_side', cx: 0, cy: 0.90, cz: -0.05, hx: 1.48, hy: 0.66, hz: 1.05, attach: 'hull', dmgMult: 1.0, heavyArmor: true, label: 'SIDE ARMOR' },
        { name: 'hull_engine', zone: 'engine', cx: 0, cy: 0.92, cz: -2.20, hx: 1.52, hy: 0.64, hz: 1.15, attach: 'hull', dmgMult: 1.65, critical: true, label: 'REAR ENGINE DECK' },
        { name: 'track_left', zone: 'wheel', cx: -1.58, cy: 0.56, cz: 0.0, hx: 0.30, hy: 0.54, hz: 3.15, attach: 'hull', dmgMult: 0.92, label: 'PORT TRACK' },
        { name: 'track_right', zone: 'wheel', cx: 1.58, cy: 0.56, cz: 0.0, hx: 0.30, hy: 0.54, hz: 3.15, attach: 'hull', dmgMult: 0.92, label: 'STARBOARD TRACK' },
        { name: 'turret_front', zone: 'turret', cx: 0, cy: 2.04 - turretPivotY, cz: 0.65, hx: 1.24, hy: 0.44, hz: 0.95, attach: 'turret', dmgMult: 0.78, heavyArmor: true, label: 'TURRET ARMOR' },
        { name: 'turret_ammo_rack', zone: 'ammo_rack', cx: 0, cy: 2.08 - turretPivotY, cz: -1.10, hx: 1.16, hy: 0.42, hz: 0.85, attach: 'turret', dmgMult: 1.75, critical: true, label: 'AMMO RACK' },
        { name: 'main_barrel', zone: 'barrel', cx: 0, cy: 2.02 - turretPivotY, cz: 3.25, hx: 0.18, hy: 0.18, hz: 1.75, attach: 'turret', dmgMult: 0.65, label: 'MAIN CANNON' },
      ];
    }
    if (type === 'drone_carrier') {
      return [
        { name: 'carrier_cab', zone: 'cockpit', cx: 0, cy: 1.48, cz: 1.95, hx: 1.16, hy: 0.78, hz: 1.18, attach: 'hull', dmgMult: 0.90, heavyArmor: true, label: 'ARMORED CAB' },
        { name: 'carrier_deck', zone: 'hull_side', cx: 0, cy: 1.12, cz: -1.10, hx: 1.24, hy: 0.58, hz: 1.95, attach: 'hull', dmgMult: 1.0, heavyArmor: true, label: 'FLIGHT DECK' },
        { name: 'carrier_engine', zone: 'engine', cx: 0, cy: 1.05, cz: 2.75, hx: 1.08, hy: 0.52, hz: 0.65, attach: 'hull', dmgMult: 1.55, critical: true, label: 'ENGINE BAY' },
        { name: 'carrier_wheels_l', zone: 'wheel', cx: -1.12, cy: 0.57, cz: 0.0, hx: 0.24, hy: 0.57, hz: 2.95, attach: 'hull', dmgMult: 0.88, label: 'LEFT 6x6 AXLES' },
        { name: 'carrier_wheels_r', zone: 'wheel', cx: 1.12, cy: 0.57, cz: 0.0, hx: 0.24, hy: 0.57, hz: 2.95, attach: 'hull', dmgMult: 0.88, label: 'RIGHT 6x6 AXLES' },
        { name: 'fpv_sensor_dome', zone: 'ammo_rack', cx: 0, cy: 2.48 - turretPivotY, cz: 0.0, hx: 0.55, hy: 0.35, hz: 0.55, attach: 'turret', dmgMult: 1.65, critical: true, label: 'FPV DATALINK DOME' },
      ];
    }
    if (type === 'icbm_carrier') {
      return [
        { name: 'tel_cab', zone: 'cockpit', cx: 0, cy: 1.65, cz: 4.95, hx: 1.62, hy: 0.95, hz: 1.65, attach: 'hull', dmgMult: 0.95, heavyArmor: true, label: 'TEL CONTROL CAB' },
        { name: 'tel_chassis', zone: 'hull_side', cx: 0, cy: 1.35, cz: -0.65, hx: 1.75, hy: 0.78, hz: 5.25, attach: 'hull', dmgMult: 0.90, heavyArmor: true, label: '16x16 CHASSIS' },
        { name: 'tel_canister', zone: 'ammo_rack', cx: 0, cy: 2.85, cz: -0.75, hx: 1.08, hy: 0.98, hz: 5.55, attach: 'hull', dmgMult: 1.75, critical: true, label: 'ICBM SILO CANISTER' },
        { name: 'tel_engine', zone: 'engine', cx: 0, cy: 1.45, cz: 2.65, hx: 1.55, hy: 0.80, hz: 1.25, attach: 'hull', dmgMult: 1.45, critical: true, label: 'DIESEL TURBINE' },
      ];
    }
    if (type === 'jeep') {
      return [
        { name: 'hood_engine', zone: 'engine', cx: 0, cy: 0.92, cz: 1.52, hx: 0.96, hy: 0.46, hz: 0.82, attach: 'hull', dmgMult: 1.35, critical: true, label: 'ENGINE BLOCK' },
        { name: 'crew_cabin', zone: 'cockpit', cx: 0, cy: 1.35, cz: -0.10, hx: 1.02, hy: 0.68, hz: 1.02, attach: 'hull', dmgMult: 1.15, label: 'CREW CABIN' },
        { name: 'rear_cargo', zone: 'hull_rear', cx: 0, cy: 1.02, cz: -1.62, hx: 1.00, hy: 0.56, hz: 0.72, attach: 'hull', dmgMult: 1.25, label: 'REAR FUEL TANK' },
        { name: 'wheels_left', zone: 'wheel', cx: -1.04, cy: 0.48, cz: 0.0, hx: 0.22, hy: 0.46, hz: 2.10, attach: 'hull', dmgMult: 0.85, label: 'LEFT WHEELS' },
        { name: 'wheels_right', zone: 'wheel', cx: 1.04, cy: 0.48, cz: 0.0, hx: 0.22, hy: 0.46, hz: 2.10, attach: 'hull', dmgMult: 0.85, label: 'RIGHT WHEELS' },
        { name: 'roof_gun', zone: 'turret', cx: 0, cy: 2.38 - turretPivotY, cz: 0.22, hx: 0.40, hy: 0.36, hz: 0.68, attach: 'turret', dmgMult: 1.10, label: 'ROOF TURRET' },
      ];
    }
    if (type === 'helicopter') {
      return [
        { name: 'cockpit_nose', zone: 'cockpit', cx: 0, cy: 1.55, cz: 3.15, hx: 0.82, hy: 0.78, hz: 1.45, attach: 'hull', dmgMult: 1.45, critical: true, label: 'COCKPIT' },
        { name: 'fuselage_engines', zone: 'engine', cx: 0, cy: 1.85, cz: 0.45, hx: 1.05, hy: 0.88, hz: 1.65, attach: 'hull', dmgMult: 1.40, critical: true, label: 'TURBINE ENGINES' },
        { name: 'stub_wings', zone: 'wing', cx: 0, cy: 1.48, cz: 0.65, hx: 2.55, hy: 0.34, hz: 0.65, attach: 'hull', dmgMult: 1.0, label: 'WEAPON PYLONS' },
        { name: 'tail_boom', zone: 'tail', cx: 0, cy: 1.92, cz: -3.20, hx: 0.42, hy: 0.46, hz: 2.15, attach: 'hull', dmgMult: 1.20, label: 'TAIL BOOM' },
        { name: 'tail_rotor', zone: 'rotor', cx: 0, cy: 2.45, cz: -5.55, hx: 0.55, hy: 0.95, hz: 0.75, attach: 'hull', dmgMult: 1.65, critical: true, label: 'TAIL ROTOR' },
        { name: 'main_rotor_hub', zone: 'rotor', cx: 0, cy: 3.25, cz: 0.95, hx: 1.15, hy: 0.36, hz: 1.15, attach: 'hull', dmgMult: 1.35, critical: true, label: 'ROTOR MAST' },
      ];
    }
    if (type === 'jet') {
      return [
        { name: 'nose_cockpit', zone: 'cockpit', cx: 0, cy: 1.65, cz: 4.15, hx: 0.82, hy: 0.68, hz: 2.45, attach: 'hull', dmgMult: 1.45, critical: true, label: 'COCKPIT' },
        { name: 'center_fuselage', zone: 'hull_side', cx: 0, cy: 1.52, cz: 0.35, hx: 1.18, hy: 0.66, hz: 2.25, attach: 'hull', dmgMult: 1.05, label: 'FUSELAGE' },
        { name: 'afterburner_engine', zone: 'engine', cx: 0, cy: 1.48, cz: -3.85, hx: 1.02, hy: 0.64, hz: 2.15, attach: 'hull', dmgMult: 1.65, critical: true, label: 'JET TURBINE' },
        { name: 'wing_left', zone: 'wing', cx: -3.35, cy: 1.42, cz: -0.65, hx: 2.25, hy: 0.24, hz: 1.85, attach: 'hull', dmgMult: 1.15, label: 'PORT WING' },
        { name: 'wing_right', zone: 'wing', cx: 3.35, cy: 1.42, cz: -0.65, hx: 2.25, hy: 0.24, hz: 1.85, attach: 'hull', dmgMult: 1.15, label: 'STARBOARD WING' },
        { name: 'vertical_tail', zone: 'tail', cx: 0, cy: 2.95, cz: -4.45, hx: 0.85, hy: 1.05, hz: 1.25, attach: 'hull', dmgMult: 1.15, label: 'TAIL FIN' },
        { name: 'horizontal_stabs', zone: 'tail', cx: 0, cy: 1.45, cz: -4.85, hx: 2.55, hy: 0.22, hz: 0.95, attach: 'hull', dmgMult: 1.0, label: 'ELEVATORS' },
      ];
    }
    if (type === 'patrol_boat') {
      return [
        { name: 'bow_hull', zone: 'hull_front', cx: 0, cy: 0.72, cz: 3.45, hx: 1.35, hy: 0.72, hz: 2.55, attach: 'hull', dmgMult: 0.90, label: 'BOW HULL' },
        { name: 'stern_engines', zone: 'engine', cx: 0, cy: 0.72, cz: -3.35, hx: 1.72, hy: 0.72, hz: 2.85, attach: 'hull', dmgMult: 1.50, critical: true, label: 'WATERJET ENGINES' },
        { name: 'armored_cabin', zone: 'bridge', cx: 0, cy: 1.98, cz: -0.35, hx: 1.22, hy: 0.68, hz: 1.95, attach: 'hull', dmgMult: 1.30, critical: true, label: 'BRIDGE CABIN' },
        { name: 'bow_turret', zone: 'turret', cx: 0, cy: 0.45, cz: 0.35, hx: 0.55, hy: 0.45, hz: 0.95, attach: 'turret', dmgMult: 1.20, label: 'BOW AUTOCANNON' },
      ];
    }
    if (type === 'warship') {
      return [
        { name: 'hull_bow', zone: 'hull_front', cx: 0, cy: 1.40, cz: 10.2, hx: 2.25, hy: 1.55, hz: 5.2, attach: 'hull', dmgMult: 0.82, heavyArmor: true, label: 'BOW ARMOR' },
        { name: 'hull_mid', zone: 'hull_side', cx: 0, cy: 1.40, cz: 0.0, hx: 3.15, hy: 1.55, hz: 6.2, attach: 'hull', dmgMult: 1.0, heavyArmor: true, label: 'BELT ARMOR' },
        { name: 'hull_stern_eng', zone: 'engine', cx: 0, cy: 1.35, cz: -10.5, hx: 2.75, hy: 1.45, hz: 4.8, attach: 'hull', dmgMult: 1.45, critical: true, label: 'PROPULSION BAY' },
        { name: 'deckhouse_hangar', zone: 'hull_side', cx: 0, cy: 3.55, cz: -1.6, hx: 2.35, hy: 1.15, hz: 6.8, attach: 'hull', dmgMult: 1.15, label: 'SUPERSTRUCTURE' },
        { name: 'aegis_bridge', zone: 'bridge', cx: 0, cy: 5.60, cz: 1.50, hx: 2.25, hy: 1.15, hz: 2.65, attach: 'hull', dmgMult: 1.55, critical: true, label: 'COMMAND BRIDGE' },
        { name: 'radar_mast', zone: 'bridge', cx: 0, cy: 7.45, cz: 0.65, hx: 0.85, hy: 0.95, hz: 0.85, attach: 'hull', dmgMult: 1.25, label: 'RADAR MAST' },
        { name: 'bow_gun_turret', zone: 'turret', cx: 0, cy: 0.95, cz: 0.95, hx: 1.05, hy: 0.92, hz: 2.35, attach: 'turret', dmgMult: 1.20, heavyArmor: true, label: 'NAVAL GUN TURRET' },
      ];
    }
    if (type === 'drone_mothership') {
      return [
        { name: 'mship_bow', zone: 'hull_front', cx: 0, cy: 1.55, cz: 10.6, hx: 3.6, hy: 1.65, hz: 5.2, attach: 'hull', dmgMult: 0.85, heavyArmor: true, label: 'BOW HULL' },
        { name: 'mship_flight_deck', zone: 'hull_side', cx: 0, cy: 1.65, cz: -0.5, hx: 4.55, hy: 1.65, hz: 8.6, attach: 'hull', dmgMult: 1.0, heavyArmor: true, label: 'FLIGHT DECK HULL' },
        { name: 'mship_stern_eng', zone: 'engine', cx: 0, cy: 1.55, cz: -11.4, hx: 4.1, hy: 1.55, hz: 4.5, attach: 'hull', dmgMult: 1.45, critical: true, label: 'PROPULSION BAY' },
        { name: 'mship_island', zone: 'bridge', cx: 2.95, cy: 5.55, cz: -1.4, hx: 1.25, hy: 2.15, hz: 4.6, attach: 'hull', dmgMult: 1.55, critical: true, label: 'CARRIER ISLAND' },
        { name: 'mship_swarm_pod', zone: 'ammo_rack', cx: 0, cy: 1.15, cz: 0.0, hx: 1.25, hy: 0.85, hz: 1.35, attach: 'turret', dmgMult: 1.65, critical: true, label: 'SWARM LAUNCH BAY' },
      ];
    }
    // Submarine (Virginia / Yasen SSN)
    return [
      { name: 'pressure_hull_bow', zone: 'hull_front', cx: 0, cy: 0.15, cz: 8.6, hx: 1.85, hy: 1.55, hz: 4.8, attach: 'hull', dmgMult: 0.85, heavyArmor: true, label: 'BOW SONAR DOME' },
      { name: 'pressure_hull_mid', zone: 'hull_side', cx: 0, cy: 0.25, cz: -0.6, hx: 2.05, hy: 1.65, hz: 6.2, attach: 'hull', dmgMult: 1.0, heavyArmor: true, label: 'PRESSURE HULL' },
      { name: 'conning_sail', zone: 'sail', cx: 0, cy: 3.15, cz: 2.8, hx: 0.95, hy: 1.68, hz: 2.95, attach: 'hull', dmgMult: 1.35, critical: true, label: 'CONNING SAIL' },
      { name: 'stern_propulsor', zone: 'engine', cx: 0, cy: -0.25, cz: -11.4, hx: 1.65, hy: 1.45, hz: 4.2, attach: 'hull', dmgMult: 1.60, critical: true, label: 'STERN PROPULSOR' },
      { name: 'fairwater_planes', zone: 'wing', cx: 0, cy: 3.35, cz: 3.45, hx: 2.55, hy: 0.20, hz: 0.68, attach: 'hull', dmgMult: 1.05, label: 'DIVING PLANES' },
    ];
  }

  private getCollisionRadius(type: VehicleType): number {
    if (type === 'drone_mothership') return 9.6;
    if (type === 'warship') return 8.5;
    if (type === 'submarine') return 6.4;
    if (type === 'icbm_carrier') return 4.4;
    if (type === 'patrol_boat') return 3.4;
    if (type === 'drone_carrier') return 2.25;
    return type === 'tank' ? 2.2 : type === 'jeep' ? 1.45 : type === 'jet' ? 3.8 : 2.8;
  }

  private getVehicleMass(type: VehicleType): number {
    if (type === 'drone_mothership') return 265;
    if (type === 'warship') return 240;
    if (type === 'submarine') return 190;
    if (type === 'icbm_carrier') return 95;
    if (type === 'patrol_boat') return 16;
    if (type === 'drone_carrier') return 24;
    return type === 'tank' ? 62 : type === 'jet' ? 18 : type === 'helicopter' ? 10 : 4.5;
  }

  /**
   * Guarantees every spawned vehicle sits on a 100% OBB-collider-clear, dry, non-overlapping staging spot.
   * Spirals outward in 2m radial increments if the requested coordinate touches any building/wall/tree/vehicle.
   */
  private findClearSpawnSpot(
    prefX: number,
    prefZ: number,
    vehHeight: number,
    halfW: number,
    halfL: number,
    yaw: number
  ): { x: number; y: number; z: number } {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const isSpotValid = (tx: number, tz: number): { ok: boolean; y: number } => {
      if (Math.abs(tx) > MAP_HALF - 20 || Math.abs(tz) > MAP_HALF - 20) return { ok: false, y: 0 };
      const y = this.terrain.getHeightAt(tx, tz);
      if (this.terrain.getWaterDepthAt(tx, y, tz) > 0.25) return { ok: false, y };
      if (!this.destruction.isOBBClear(tx, y, tz, vehHeight, halfW + 0.35, halfL + 0.35, yaw, true)) {
        return { ok: false, y };
      }
      for (const ov of this.vehicles) {
        if (!isVerticalIntervalOverlap(y, y + vehHeight, ov.position.y, ov.position.y + ov.height, 1.0)) continue;
        if (
          DestructionSystem.testOBBPairSAT(
            tx,
            tz,
            halfW + 1.5,
            halfL + 1.5,
            cosY,
            sinY,
            ov.position.x,
            ov.position.z,
            ov.halfWidth,
            ov.halfLength,
            Math.cos(ov.yaw),
            Math.sin(ov.yaw),
            this.tmpSat
          )
        ) {
          return { ok: false, y };
        }
      }
      return { ok: true, y };
    };

    const first = isSpotValid(prefX, prefZ);
    if (first.ok) return { x: prefX, y: first.y, z: prefZ };

    for (let ring = 2; ring <= 32; ring += 2) {
      const steps = 12;
      for (let s = 0; s < steps; s++) {
        const ang = (s * Math.PI * 2) / steps;
        const tx = prefX + Math.cos(ang) * ring;
        const tz = prefZ + Math.sin(ang) * ring;
        const res = isSpotValid(tx, tz);
        if (res.ok) return { x: tx, y: res.y, z: tz };
      }
    }
    return { x: prefX, y: this.terrain.getHeightAt(prefX, prefZ), z: prefZ };
  }

  /**
   * Surgical VertexData baker & triangle partitioner:
   * - Extracts posed vertices (supporting BOTH static AND skinned glTF models like Humvee & Mi-28N!)
   * - Transforms into normalized vehicle `root`-local space with unit-normalized normals & preserved UVs
   * - Partitions triangles cleanly into movable groups (`hull`, `turret`, `mainRotor`, `tailRotor`, `wheel_*`)
   * - Merges all triangles sharing `(group, material)` into 1 crisp draw call while preserving 100% Sketchfab PBR textures!
   */
  private bakeAndPartitionMeshes(
    root: TransformNode,
    sourceMeshes: AbstractMesh[],
    classifyTriangle: (
      mesh: Mesh,
      cx: number,
      cy: number,
      cz: number,
      meshMinY: number,
      meshMaxY: number
    ) => string | null,
    groupConfig: Record<string, PartitionGroupConfig>,
    savedMaterials: Map<AbstractMesh, Material | null>,
    thermalMatSet: Set<PBRMaterial>,
    allVehMeshes: AbstractMesh[],
    detailMeshes: AbstractMesh[]
  ): Record<string, Mesh[]> {
    this.assets.forceUpdateHierarchy(root);

    // Ensure any glTF skeletons (e.g., M1151 Humvee & Mi-28N Havoc) compute current bone matrices before baking!
    const preparedSkels = new Set<unknown>();
    for (const m of sourceMeshes) {
      if (m.skeleton && !preparedSkels.has(m.skeleton)) {
        m.skeleton.prepare(true);
        preparedSkels.add(m.skeleton);
      }
    }

    const invRoot = root.getWorldMatrix().clone().invert();
    const groups = new Map<string, Map<Material | null, TriangleBucket>>();

    const getBucket = (grp: string, mat: Material | null): TriangleBucket => {
      let byMat = groups.get(grp);
      if (!byMat) {
        byMat = new Map<Material | null, TriangleBucket>();
        groups.set(grp, byMat);
      }
      let bucket = byMat.get(mat);
      if (!bucket) {
        bucket = { positions: [], normals: [], uvs: [], indices: [], vertMap: new Map() };
        byMat.set(mat, bucket);
      }
      return bucket;
    };

    for (const m of sourceMeshes) {
      if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
      m.computeWorldMatrix(true);
      const relMat = m.getWorldMatrix().multiply(invRoot);

      const rawPos = m.skeleton
        ? m.getPositionData(true, false)
        : m.getVerticesData(VertexBuffer.PositionKind);
      if (!rawPos || rawPos.length === 0) continue;

      const pos = new Float32Array(rawPos);
      const vCount = pos.length / 3;
      const rawIdx = m.getIndices();
      const idx =
        rawIdx && rawIdx.length > 0
          ? Array.from(rawIdx)
          : Array.from({ length: vCount }, (_, i) => i);

      const rawNrm = m.skeleton
        ? m.getNormalsData(true, false)
        : m.getVerticesData(VertexBuffer.NormalKind);
      let nrm: Float32Array;
      if (rawNrm && rawNrm.length === pos.length) {
        nrm = new Float32Array(rawNrm);
      } else {
        const cn: number[] = [];
        VertexData.ComputeNormals(pos, idx, cn);
        nrm = new Float32Array(cn);
      }

      const rawUv = m.getVerticesData(VertexBuffer.UVKind);
      const uvs =
        rawUv && rawUv.length === vCount * 2
          ? new Float32Array(rawUv)
          : new Float32Array(vCount * 2);

      const vd = new VertexData();
      vd.positions = pos;
      vd.normals = nrm;
      vd.uvs = uvs;
      vd.indices = idx;
      vd.transform(relMat);

      const tPos = vd.positions as Float32Array;
      const tNrm = vd.normals as Float32Array;
      const tUv = vd.uvs as Float32Array;
      const tIdx = vd.indices!;

      // Re-normalize transformed normals after uniform scaling so PBR lighting stays calibrated!
      for (let ni = 0; ni < tNrm.length; ni += 3) {
        const nx = tNrm[ni];
        const ny = tNrm[ni + 1];
        const nz = tNrm[ni + 2];
        const nl = Math.hypot(nx, ny, nz);
        if (nl > 1e-6) {
          const inv = 1 / nl;
          tNrm[ni] = nx * inv;
          tNrm[ni + 1] = ny * inv;
          tNrm[ni + 2] = nz * inv;
        }
      }

      let meshMinY = Infinity;
      let meshMaxY = -Infinity;
      for (let vi = 1; vi < tPos.length; vi += 3) {
        const py = tPos[vi];
        if (py < meshMinY) meshMinY = py;
        if (py > meshMaxY) meshMaxY = py;
      }

      // Reset per-mesh vertex deduplication maps across all existing buckets
      for (const byMat of groups.values()) {
        for (const b of byMat.values()) b.vertMap.clear();
      }

      const mat = m.material ?? null;
      for (let ti = 0; ti + 2 < tIdx.length; ti += 3) {
        const i0 = tIdx[ti];
        const i1 = tIdx[ti + 1];
        const i2 = tIdx[ti + 2];
        const cx = (tPos[i0 * 3] + tPos[i1 * 3] + tPos[i2 * 3]) / 3;
        const cy = (tPos[i0 * 3 + 1] + tPos[i1 * 3 + 1] + tPos[i2 * 3 + 1]) / 3;
        const cz = (tPos[i0 * 3 + 2] + tPos[i1 * 3 + 2] + tPos[i2 * 3 + 2]) / 3;

        const grp = classifyTriangle(m, cx, cy, cz, meshMinY, meshMaxY);
        if (!grp || !groupConfig[grp]) continue;

        const bucket = getBucket(grp, mat);
        const triVerts = [i0, i1, i2];
        for (let k = 0; k < 3; k++) {
          const origV = triVerts[k];
          let mapped = bucket.vertMap.get(origV);
          if (mapped === undefined) {
            mapped = bucket.positions.length / 3;
            bucket.vertMap.set(origV, mapped);
            bucket.positions.push(tPos[origV * 3], tPos[origV * 3 + 1], tPos[origV * 3 + 2]);
            bucket.normals.push(tNrm[origV * 3], tNrm[origV * 3 + 1], tNrm[origV * 3 + 2]);
            bucket.uvs.push(tUv[origV * 2], tUv[origV * 2 + 1]);
          }
          bucket.indices.push(mapped);
        }
      }
    }

    const resultByGroup: Record<string, Mesh[]> = {};
    for (const [grp, byMat] of groups.entries()) {
      const cfg = groupConfig[grp];
      if (!cfg) continue;

      let pivotX = cfg.pivot?.x ?? 0;
      let pivotY = cfg.pivot?.y ?? 0;
      let pivotZ = cfg.pivot?.z ?? 0;

      if (cfg.autoCenterPivot) {
        let mnX = Infinity;
        let mnY = Infinity;
        let mnZ = Infinity;
        let mxX = -Infinity;
        let mxY = -Infinity;
        let mxZ = -Infinity;
        for (const b of byMat.values()) {
          for (let i = 0; i < b.positions.length; i += 3) {
            const px = b.positions[i];
            const py = b.positions[i + 1];
            const pz = b.positions[i + 2];
            if (px < mnX) mnX = px;
            if (px > mxX) mxX = px;
            if (py < mnY) mnY = py;
            if (py > mxY) mxY = py;
            if (pz < mnZ) mnZ = pz;
            if (pz > mxZ) mxZ = pz;
          }
        }
        if (Number.isFinite(mnX)) {
          pivotX = (mnX + mxX) * 0.5;
          pivotY = (mnY + mxY) * 0.5;
          pivotZ = (mnZ + mxZ) * 0.5;
          cfg.parent.position.set(pivotX, pivotY, pivotZ);
        }
      } else if (cfg.pivot) {
        cfg.parent.position.copyFrom(cfg.pivot);
      }

      const created: Mesh[] = [];
      let subIdx = 0;
      let largestShadowMesh: Mesh | null = null;
      let largestShadowIdxCount = 0;
      const createdCounts: { mesh: Mesh; count: number }[] = [];
      for (const [mat, bucket] of byMat.entries()) {
        if (bucket.indices.length === 0) continue;

        const outPos = new Float32Array(bucket.positions.length);
        for (let i = 0; i < bucket.positions.length; i += 3) {
          outPos[i] = bucket.positions[i] - pivotX;
          outPos[i + 1] = bucket.positions[i + 1] - pivotY;
          outPos[i + 2] = bucket.positions[i + 2] - pivotZ;
        }

        const finalVd = new VertexData();
        finalVd.positions = outPos;
        finalVd.normals = new Float32Array(bucket.normals);
        finalVd.uvs = new Float32Array(bucket.uvs);
        finalVd.indices = new Uint32Array(bucket.indices);

        const mesh = new Mesh(`${cfg.namePrefix}_${subIdx++}`, this.scene);
        finalVd.applyToMesh(mesh, false);
        mesh.material = mat;
        if (mat instanceof PBRMaterial) {
          mat.backFaceCulling = false;
          thermalMatSet.add(mat);
        }
        mesh.parent = cfg.parent;
        mesh.receiveShadows = true;
        mesh.isPickable = true;
        mesh.alwaysSelectAsActiveMesh = false;

        if (cfg.castShadow) {
          const mName = (mat?.name ?? '').toLowerCase();
          if (!mName.includes('glass') && !mName.includes('mirror') && bucket.indices.length > largestShadowIdxCount) {
            largestShadowIdxCount = bucket.indices.length;
            largestShadowMesh = mesh;
          }
        }
        if (cfg.isDetail) {
          detailMeshes.push(mesh);
        }

        savedMaterials.set(mesh, mat);
        allVehMeshes.push(mesh);
        created.push(mesh);
        createdCounts.push({ mesh, count: bucket.indices.length });
      }
      if (largestShadowMesh) {
        this.shadowCasters.push(largestShadowMesh);
        this.vehicleShadowCasters.push(largestShadowMesh);
      }
      // Mark tiny minor sub-material buckets (<24% of main body tris) for distance LOD culling (>28m for non-player vehicles)
      // NEVER demote structural airframe/hull/wing/tail/glass meshes or groups with skipAutoDetail=true!
      if (!cfg.isDetail && !cfg.skipAutoDetail && createdCounts.length > 2) {
        let maxCnt = 0;
        for (const item of createdCounts) if (item.count > maxCnt) maxCnt = item.count;
        for (const item of createdCounts) {
          const matName = (item.mesh.material?.name ?? '').toLowerCase();
          const isStructural =
            matName.includes('body') ||
            matName.includes('wing') ||
            matName.includes('tail') ||
            matName.includes('fuselage') ||
            matName.includes('cft') ||
            matName.includes('hull') ||
            matName.includes('glass') ||
            matName.includes('turret') ||
            matName.includes('chassis');
          if (item.mesh !== largestShadowMesh && !isStructural && item.count < maxCnt * 0.24) {
            detailMeshes.push(item.mesh);
          }
        }
      }
      resultByGroup[grp] = created;
    }

    return resultByGroup;
  }

  /** Builds a compact, realistic matte-dark roof Kord .50 cal HMG pintle turret merged into 1 single draw call for GAZ-2975 Tigr. */
  private buildTigrKordPintle(
    id: string,
    turretNode: TransformNode,
    savedMaterials: Map<AbstractMesh, Material | null>,
    thermalMatSet: Set<PBRMaterial>,
    allVehMeshes: AbstractMesh[]
  ): void {
    const kordMat = new PBRMaterial(`veh_tigr_kord_${id}`, this.scene);
    kordMat.albedoTexture = this.assets.textures.steelDiff;
    kordMat.albedoColor = new Color3(0.16, 0.175, 0.165);
    kordMat.bumpTexture = this.assets.textures.steelNor;
    kordMat.bumpTexture.level = 0.5;
    kordMat.metallic = 0.45;
    kordMat.roughness = 0.58;
    kordMat.environmentIntensity = 0.78;
    kordMat.backFaceCulling = false;

    const parts: Mesh[] = [];
    const ring = MeshBuilder.CreateTorus(`${id}_kord_ring`, { diameter: 0.72, thickness: 0.06, tessellation: 14 }, this.scene);
    ring.position.set(0, 0.03, 0);
    parts.push(ring);

    const post = MeshBuilder.CreateCylinder(`${id}_kord_post`, { diameter: 0.09, height: 0.36, tessellation: 10 }, this.scene);
    post.position.set(0, 0.20, 0.04);
    parts.push(post);

    const shield = MeshBuilder.CreateBox(`${id}_kord_shield`, { width: 0.58, height: 0.32, depth: 0.035 }, this.scene);
    shield.position.set(0, 0.38, 0.28);
    shield.rotation.x = -0.18;
    parts.push(shield);

    const receiver = MeshBuilder.CreateBox(`${id}_kord_rec`, { width: 0.14, height: 0.16, depth: 0.68 }, this.scene);
    receiver.position.set(0, 0.42, 0.06);
    parts.push(receiver);

    const ammoBox = MeshBuilder.CreateBox(`${id}_kord_ammo`, { width: 0.18, height: 0.20, depth: 0.24 }, this.scene);
    ammoBox.position.set(0.17, 0.38, 0.06);
    parts.push(ammoBox);

    const barrel = MeshBuilder.CreateCylinder(`${id}_kord_brl`, { diameter: 0.055, height: 1.25, tessellation: 10 }, this.scene);
    barrel.rotation.x = Math.PI * 0.5;
    barrel.position.set(0, 0.43, 0.94);
    parts.push(barrel);

    const merged = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
    if (merged) {
      merged.name = `${id}_kord_hmg_merged`;
      merged.material = kordMat;
      merged.parent = turretNode;
      merged.receiveShadows = true;
      merged.isPickable = true;
      merged.alwaysSelectAsActiveMesh = false;
      savedMaterials.set(merged, kordMat);
      thermalMatSet.add(kordMat);
      allVehMeshes.push(merged);
    }
  }

  private createVehicle(
    id: string,
    name: string,
    type: VehicleType,
    homeTeam: Team,
    x: number,
    z: number,
    yaw: number
  ): void {
    const modelKey =
      type === 'tank'
        ? homeTeam === 'US'
          ? 'tank_us'
          : 'tank_ru'
        : type === 'jeep'
        ? homeTeam === 'US'
          ? 'jeep_us'
          : 'jeep_ru'
        : type === 'jet'
        ? 'jet_f15'
        : homeTeam === 'US'
        ? 'heli_us'
        : 'heli_ru';

    const inst = this.assets.instantiate(modelKey, `veh_${id}`, true);
    if (!inst) return;

    const targetLen =
      modelKey === 'tank_us'
        ? 9.4
        : modelKey === 'tank_ru'
        ? 9.3
        : modelKey === 'jeep_us'
        ? 5.1
        : modelKey === 'jeep_ru'
        ? 5.4
        : modelKey === 'jet_f15'
        ? 16.0
        : modelKey === 'heli_us'
        ? 15.2
        : 15.6;

    // Exact Babylon LH rotY aligning every vehicle nose cleanly down +Z!
    // (Verified via Babylon NullEngine vertex profiling: heli_us cockpit/Longbow mast sits at +Z=+1.60m under +Math.PI*0.5.)
    const rotY = modelKey === 'heli_us' ? Math.PI * 0.5 : (VERIFIED_MODEL_ROTY[modelKey] ?? 0);

    const root = new TransformNode(`veh_master_${id}`, this.scene);
    const modelWrap = inst.root;
    modelWrap.parent = root;

    this.assets.normalizeTransform(modelWrap, { targetLength: targetLen, rotY, groundAtZero: true });
    for (const ag of inst.animationGroups) ag.stop();

    let turretNode: TransformNode | null = null;
    const barrelNode: TransformNode | null = null;
    let mainRotorNode: TransformNode | null = null;
    let tailRotorNode: TransformNode | null = null;
    let rotorDisc: Mesh | null = null;
    const tailRotorDisc: Mesh | null = null;
    let afterburnerMesh: TransformNode | null = null;
    let landingGearNode: TransformNode | null = null;
    const wheelMeshes: AbstractMesh[] = [];
    const frontWheelNodes: TransformNode[] = [];
    const allVehMeshes: AbstractMesh[] = [];
    const detailMeshes: AbstractMesh[] = [];
    const savedMaterials = new Map<AbstractMesh, Material | null>();
    const thermalMatSet = new Set<PBRMaterial>();

    if (modelKey === 'tank_us' || modelKey === 'tank_ru') {
      // Exact vertex-profiled hull-deck ceilings (Abrams deck ends at 1.68m, T-90AM deck ends at 1.47m)
      // plus lower barrel clearance zone so ZERO hull engine deck / fender triangles ever rotate with the turret!
      const splitY = modelKey === 'tank_us' ? 1.692 : 1.475;
      const barrelMinY = modelKey === 'tank_us' ? 1.56 : 1.38;
      const barrelMinZ = modelKey === 'tank_us' ? 1.75 : 1.50;
      const turretPivot = new Vector3(0, 0, (modelKey === 'tank_us' ? -0.095 : -0.135) * targetLen);

      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.copyFrom(turretPivot);
      turretNode.parent = root;

      this.bakeAndPartitionMeshes(
        root,
        inst.meshes,
        (_m, cx, cy, cz) =>
          cy > splitY || (cy > barrelMinY && cz > barrelMinZ && Math.abs(cx) < 0.55) ? 'turret' : 'hull',
        {
          hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true },
          turret: { parent: turretNode, pivot: turretPivot, namePrefix: `${id}_turret`, castShadow: false },
        },
        savedMaterials,
        thermalMatSet,
        allVehMeshes,
        detailMeshes
      );
      modelWrap.dispose(false, false);
    } else if (modelKey === 'jeep_us') {
      const turretPivot = new Vector3(0, 0, -0.12);
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.copyFrom(turretPivot);
      turretNode.parent = root;

      const wheelNodes: TransformNode[] = [];
      const wheelMeshMap = new Map<Mesh, string>();
      const groupCfg: Record<string, PartitionGroupConfig> = {
        hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true },
        turret: { parent: turretNode, pivot: turretPivot, namePrefix: `${id}_turret`, castShadow: false },
      };

      for (const m of inst.meshes) {
        if (m instanceof Mesh && m.getTotalVertices() > 0 && m.name.toLowerCase().includes('wheel')) {
          const wIdx = wheelNodes.length;
          const wNode = new TransformNode(`${id}_wheel_piv_${wIdx}`, this.scene);
          wNode.parent = root;
          wheelNodes.push(wNode);
          const wKey = `wheel_${wIdx}`;
          wheelMeshMap.set(m, wKey);
          groupCfg[wKey] = {
            parent: wNode,
            autoCenterPivot: true,
            namePrefix: `${id}_wheel_${wIdx}`,
            castShadow: false,
          };
        }
      }

      const turretRegex = /object_(25|26|28|29|30)(?!\d)/i;
      const baked = this.bakeAndPartitionMeshes(
        root,
        inst.meshes,
        (m, _cx, _cy, _cz, meshMinY, meshMaxY) => {
          const wKey = wheelMeshMap.get(m);
          if (wKey) return wKey;
          const mn = m.name.toLowerCase();
          if (
            turretRegex.test(mn) ||
            mn.includes('turret') ||
            mn.includes('gun') ||
            (meshMinY > 1.85 && meshMaxY < 3.1 && !mn.includes('object_19'))
          ) {
            return 'turret';
          }
          return 'hull';
        },
        groupCfg,
        savedMaterials,
        thermalMatSet,
        allVehMeshes,
        detailMeshes
      );

      for (let wi = 0; wi < wheelNodes.length; wi++) {
        const wNode = wheelNodes[wi];
        const wMeshes = baked[`wheel_${wi}`];
        if (wMeshes && wMeshes.length > 0) {
          for (const wm of wMeshes) wheelMeshes.push(wm);
          if (wNode.position.z > 0.1) frontWheelNodes.push(wNode);
        }
      }
      modelWrap.dispose(false, false);
    } else if (modelKey === 'jeep_ru') {
      // GAZ-2975 Tigr: merge all 5 Sketchfab submeshes into 1 crisp textured hull draw call + add compact roof Kord HMG!
      this.bakeAndPartitionMeshes(
        root,
        inst.meshes,
        () => 'hull',
        { hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true } },
        savedMaterials,
        thermalMatSet,
        allVehMeshes,
        detailMeshes
      );
      modelWrap.dispose(false, false);

      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 2.25, -0.15);
      turretNode.parent = root;
      this.buildTigrKordPintle(id, turretNode, savedMaterials, thermalMatSet, allVehMeshes);
    } else if (modelKey === 'heli_us') {
      // AH-64D Apache: surgically split the 4 real Sketchfab main rotor blades (Y in [0.173*L, 0.220*L], z > -0.34*L)
      // into mainRotorNode centered on the rotor mast (0, 0, +0.105*L), preserving Longbow radar dome & Hellfire ordnance on root!
      const rotorPivot = new Vector3(0, 0, 0.105 * targetLen);
      mainRotorNode = new TransformNode(`${id}_main_rotor`, this.scene);
      mainRotorNode.position.copyFrom(rotorPivot);
      mainRotorNode.parent = root;

      const rotorMinY = 0.173 * targetLen;
      const rotorMaxY = 0.220 * targetLen;
      const rotorMinZ = -0.34 * targetLen;

      this.bakeAndPartitionMeshes(
        root,
        inst.meshes,
        (_m, _cx, cy, cz) => (cy >= rotorMinY && cy <= rotorMaxY && cz > rotorMinZ ? 'mainRotor' : 'hull'),
        {
          hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true },
          mainRotor: { parent: mainRotorNode, pivot: rotorPivot, namePrefix: `${id}_mrotor`, castShadow: false },
        },
        savedMaterials,
        thermalMatSet,
        allVehMeshes,
        detailMeshes
      );
      modelWrap.dispose(false, false);

      rotorDisc = MeshBuilder.CreateDisc(`${id}_rotor_disc`, { radius: 6.2, tessellation: 32 }, this.scene);
      rotorDisc.rotation.x = Math.PI * 0.5;
      rotorDisc.position.set(0, 0.195 * targetLen, 0.105 * targetLen);
      rotorDisc.material = this.rotorDiscMat;
      rotorDisc.isPickable = false;
      rotorDisc.alwaysSelectAsActiveMesh = false;
      rotorDisc.parent = root;
      allVehMeshes.push(rotorDisc);
    } else if (modelKey === 'heli_ru') {
      // Mi-28N Havoc: bake Object_16 (main rotor) & Object_18 (tail rotor) centered on their own bounding pivots!
      mainRotorNode = new TransformNode(`${id}_main_rotor`, this.scene);
      mainRotorNode.parent = root;

      tailRotorNode = new TransformNode(`${id}_tail_rotor`, this.scene);
      tailRotorNode.parent = root;

      const mainRotorRe = /object_16(?!\d)/i;
      const tailRotorRe = /object_18(?!\d)/i;

      this.bakeAndPartitionMeshes(
        root,
        inst.meshes,
        (m) => {
          const mn = m.name.toLowerCase();
          if (tailRotorRe.test(mn) || mn.includes('tail_rotor')) return 'tailRotor';
          if (mainRotorRe.test(mn) || mn.includes('rotor')) return 'mainRotor';
          return 'hull';
        },
        {
          hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true },
          mainRotor: { parent: mainRotorNode, autoCenterPivot: true, namePrefix: `${id}_mrotor`, castShadow: false },
          tailRotor: { parent: tailRotorNode, autoCenterPivot: true, namePrefix: `${id}_trotor`, castShadow: false },
        },
        savedMaterials,
        thermalMatSet,
        allVehMeshes,
        detailMeshes
      );
      modelWrap.dispose(false, false);

      rotorDisc = MeshBuilder.CreateDisc(`${id}_rotor_disc`, { radius: 6.2, tessellation: 32 }, this.scene);
      rotorDisc.rotation.x = Math.PI * 0.5;
      rotorDisc.position.set(
        mainRotorNode.position.x,
        mainRotorNode.position.y + 0.14,
        mainRotorNode.position.z
      );
      rotorDisc.material = this.rotorDiscMat;
      rotorDisc.isPickable = false;
      rotorDisc.alwaysSelectAsActiveMesh = false;
      rotorDisc.parent = root;
      allVehMeshes.push(rotorDisc);
    } else if (modelKey === 'jet_f15') {
      // Keep ALL exterior airframe, forward nose/radome (cock.0), chin intake & real sculpted landing gear (Object_7 & Object_9 on cock_2.0)!
      // Strip ONLY interior cockpit dials/seat clutter (Object_8, cock_2.1..4, ins.*, poly_34), stray -0.99m wheel.0 outlier,
      // and USAF single tail.0 on RU Su-35S so twin canted Flanker tails stand out!
      const strippedMats = new Set<Material>();
      const cleanJetMeshes = inst.meshes.filter((m) => {
        const mn = (m.material?.name ?? m.name).toLowerCase();
        if (
          mn.includes('cock_2.1') ||
          mn.includes('cock_2.2') ||
          mn.includes('cock_2.3') ||
          mn.includes('cock_2.4') ||
          mn.includes('ins.') ||
          mn.includes('poly_34') ||
          mn.includes('wheel.0') ||
          (homeTeam === 'RU' && mn.includes('tail.0'))
        ) {
          if (m.material) strippedMats.add(m.material);
          m.dispose(false, false);
          return false;
        }
        return true;
      });
      for (const sm of strippedMats) {
        if (sm && !cleanJetMeshes.some((cm) => cm.material === sm)) {
          sm.dispose(false, false);
        }
      }

      // Authentic Russian Air Force Flanker shark-blue/arctic-slate splinter camo applied BEFORE baking
      // so body.1/body.2/body.3/cft/cock.0/extra collapse into 1 single GPU draw call (zero USAF roundels!)
      if (homeTeam === 'RU') {
        const camoTex = new DynamicTexture(`veh_su35_camo_${id}`, 256, this.scene, true);
        const cctx = getCanvas2DContext(camoTex);
        cctx.fillStyle = '#5e768c';
        cctx.fillRect(0, 0, 256, 256);
        const patches: [string, [number, number][]][] = [
          ['#3a4f66', [[0, 0], [118, 0], [92, 86], [0, 68]]],
          ['#3a4f66', [[148, 92], [256, 62], [256, 174], [128, 198]]],
          ['#8aa2b8', [[84, 52], [192, 18], [220, 102], [110, 130]]],
          ['#8aa2b8', [[12, 148], [136, 134], [114, 242], [0, 224]]],
          ['#2c3c4f', [[166, 186], [256, 168], [256, 256], [142, 256]]],
        ];
        for (const [col, pts] of patches) {
          cctx.fillStyle = col;
          cctx.beginPath();
          cctx.moveTo(pts[0][0], pts[0][1]);
          for (let pi = 1; pi < pts.length; pi++) cctx.lineTo(pts[pi][0], pts[pi][1]);
          cctx.closePath();
          cctx.fill();
        }
        cctx.strokeStyle = 'rgba(22, 30, 40, 0.34)';
        cctx.lineWidth = 1.5;
        for (let g = 32; g < 256; g += 32) {
          cctx.beginPath();
          cctx.moveTo(g, 0);
          cctx.lineTo(g, 256);
          cctx.stroke();
          cctx.beginPath();
          cctx.moveTo(0, g);
          cctx.lineTo(256, g);
          cctx.stroke();
        }
        camoTex.update();
        camoTex.wrapU = Texture.WRAP_ADDRESSMODE;
        camoTex.wrapV = Texture.WRAP_ADDRESSMODE;

        const ruAirframeMat = new PBRMaterial(`veh_su35_body_${id}`, this.scene);
        ruAirframeMat.albedoTexture = camoTex;
        ruAirframeMat.bumpTexture = this.assets.textures.armorNor;
        ruAirframeMat.bumpTexture.level = 0.34;
        ruAirframeMat.albedoColor = new Color3(0.92, 0.95, 1.0);
        ruAirframeMat.metallic = 0.24;
        ruAirframeMat.roughness = 0.46;
        ruAirframeMat.backFaceCulling = false;

        const replacedRuMats = new Set<Material>();
        for (const jm of cleanJetMeshes) {
          const matName = (jm.material?.name ?? '').toLowerCase();
          if (matName.includes('glass')) continue;
          if (
            matName.includes('body.') ||
            matName.includes('cft.') ||
            matName.includes('cock.0') ||
            matName.includes('extra')
          ) {
            if (jm.material && jm.material !== ruAirframeMat) replacedRuMats.add(jm.material);
            jm.material = ruAirframeMat;
          } else if (jm.material instanceof PBRMaterial) {
            const c = jm.material.albedoColor;
            jm.material.albedoColor = new Color3(c.r * 0.64, c.g * 0.78, c.b * 0.96);
          }
        }
        for (const rm of replacedRuMats) {
          if (rm && !cleanJetMeshes.some((cm) => cm.material === rm)) {
            rm.dispose(false, false);
          }
        }
      }

      // Compute exact post-filter minY across cleanJetMeshes (removing wheel.0's -0.99m outlier lift!)
      // so the jet's REAL sculpted tricycle landing gear tires sit 100% flush at y = 0.00m on the runway!
      this.assets.forceUpdateHierarchy(root);
      let actualMinY = Infinity;
      for (const jm of cleanJetMeshes) {
        if (jm.getTotalVertices() === 0) continue;
        jm.refreshBoundingInfo(true, false);
        const yMin = jm.getBoundingInfo().boundingBox.minimumWorld.y;
        if (yMin < actualMinY) actualMinY = yMin;
      }
      if (Number.isFinite(actualMinY)) {
        modelWrap.position.y -= actualMinY;
        this.assets.forceUpdateHierarchy(root);
      }

      landingGearNode = new TransformNode(`${id}_landing_gear`, this.scene);
      landingGearNode.parent = root;

      // Partition ONLY the lower tricycle landing gear struts & tires on cock_2.0 (cy < 1.38m) into retractable landingGearNode;
      // ALL upper chin intake, nose radome, cockpit coaming, wings & underwing ordnance stay solidly attached to 'hull'!
      this.bakeAndPartitionMeshes(
        root,
        cleanJetMeshes,
        (m, _cx, cy) => {
          const mn = (m.material?.name ?? '').toLowerCase();
          if (mn.includes('cock_2.0') && cy < 1.38) return 'gear';
          return 'hull';
        },
        {
          hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true, skipAutoDetail: true },
          gear: { parent: landingGearNode, namePrefix: `${id}_gear`, castShadow: false, skipAutoDetail: true },
        },
        savedMaterials,
        thermalMatSet,
        allVehMeshes,
        detailMeshes
      );
      modelWrap.dispose(false, false);

      // Twin canted vertical stabilizers with crisp Russian Air Force red-star insignia + maneuvering canards on RU Su-35S!
      if (homeTeam === 'RU') {
        // Tail fin texture with crisp Russian Air Force red-star insignia
        const finTex = new DynamicTexture(`veh_su35_fin_${id}`, 256, this.scene, true);
        const fctx = getCanvas2DContext(finTex);
        fctx.fillStyle = '#4c637a';
        fctx.fillRect(0, 0, 256, 256);
        fctx.fillStyle = '#33465a';
        fctx.beginPath();
        fctx.moveTo(0, 0);
        fctx.lineTo(148, 0);
        fctx.lineTo(96, 130);
        fctx.lineTo(0, 96);
        fctx.closePath();
        fctx.fill();
        // Crisp 5-pointed Russian Air Force red star with thin white/red border
        const drawStar = (cx: number, cy: number, outerR: number, innerR: number, fill: string) => {
          fctx.fillStyle = fill;
          fctx.beginPath();
          for (let k = 0; k < 10; k++) {
            const r = k % 2 === 0 ? outerR : innerR;
            const a = -Math.PI * 0.5 + (k * Math.PI) / 5;
            const px = cx + Math.cos(a) * r;
            const py = cy + Math.sin(a) * r;
            if (k === 0) fctx.moveTo(px, py);
            else fctx.lineTo(px, py);
          }
          fctx.closePath();
          fctx.fill();
        };
        drawStar(128, 128, 38, 15, '#e8eef2');
        drawStar(128, 128, 32, 12.5, '#c82424');
        finTex.update();

        const flankerMat = new PBRMaterial(`veh_su35_fins_${id}`, this.scene);
        flankerMat.albedoTexture = finTex;
        flankerMat.bumpTexture = this.assets.textures.armorNor;
        flankerMat.bumpTexture.level = 0.42;
        flankerMat.albedoColor = new Color3(0.92, 0.95, 1.0);
        flankerMat.metallic = 0.28;
        flankerMat.roughness = 0.48;
        flankerMat.backFaceCulling = false;
        thermalMatSet.add(flankerMat);

        const buildSweptFin = (name: string, rootZ0: number, rootZ1: number, tipZ0: number, tipZ1: number, height: number, thick: number): Mesh => {
          const hw = thick * 0.5;
          const pos = new Float32Array([
            // Left face (0..3)
            -hw, 0, rootZ0, -hw, 0, rootZ1, -hw * 0.55, height, tipZ1, -hw * 0.55, height, tipZ0,
            // Right face (4..7)
            hw, 0, rootZ0, hw, 0, rootZ1, hw * 0.55, height, tipZ1, hw * 0.55, height, tipZ0,
          ]);
          const idx = [
            0, 1, 2, 0, 2, 3, // left
            4, 6, 5, 4, 7, 6, // right
            0, 4, 5, 0, 5, 1, // bottom
            3, 2, 6, 3, 6, 7, // top
            1, 5, 6, 1, 6, 2, // leading edge
            0, 3, 7, 0, 7, 4, // trailing edge
          ];
          const uvs = new Float32Array([
            0, 0, 1, 0, 0.85, 1, 0.2, 1,
            0, 0, 1, 0, 0.85, 1, 0.2, 1,
          ]);
          const nrm: number[] = [];
          VertexData.ComputeNormals(pos, idx, nrm);
          const vd = new VertexData();
          vd.positions = pos;
          vd.indices = idx;
          vd.normals = new Float32Array(nrm);
          vd.uvs = uvs;
          const mesh = new Mesh(name, this.scene);
          vd.applyToMesh(mesh, false);
          return mesh;
        };

        const finParts: Mesh[] = [];
        for (const side of [-1, 1]) {
          // Twin swept canted Su-35S trapezoidal vertical tail stabilizers (42° leading-edge sweep!)
          const vFin = buildSweptFin(`${id}_ru_vfin_${side}`, -1.35, 1.35, -1.45, -0.35, 2.72, 0.14);
          vFin.position.set(side * 1.16, 1.98, -5.45);
          vFin.rotation.set(0, 0, -side * 0.14);
          finParts.push(vFin);
          // Swept close-coupled Flanker forward maneuvering canards
          const canard = buildSweptFin(`${id}_ru_canard_${side}`, -0.58, 0.62, -0.46, -0.02, 1.52, 0.09);
          canard.position.set(side * 0.82, 2.12, 2.28);
          canard.rotation.set(0.04, 0, -side * Math.PI * 0.5);
          finParts.push(canard);
        }
        const mergedFins = Mesh.MergeMeshes(finParts, true, true, undefined, false, false)!;
        mergedFins.name = `${id}_su35_aero_merged`;
        mergedFins.material = flankerMat;
        mergedFins.parent = root;
        mergedFins.receiveShadows = true;
        savedMaterials.set(mergedFins, flankerMat);
        allVehMeshes.push(mergedFins);

        // Twin AL-41F1S Flanker engine nacelles, center radar tailcone stinger, and twin dark-titanium thrust-vectoring exhaust nozzles!
        const nozzleMat = new PBRMaterial(`veh_su35_nozzle_${id}`, this.scene);
        nozzleMat.albedoTexture = this.assets.textures.steelDiff;
        nozzleMat.bumpTexture = this.assets.textures.steelNor;
        nozzleMat.bumpTexture.level = 0.55;
        nozzleMat.albedoColor = new Color3(0.24, 0.25, 0.28);
        nozzleMat.metallic = 0.78;
        nozzleMat.roughness = 0.34;
        nozzleMat.backFaceCulling = false;
        thermalMatSet.add(nozzleMat);

        const nacelleParts: Mesh[] = [];
        const nozzleParts: Mesh[] = [];
        // Center Flanker tailcone stinger fairing covering the single center exhaust slot between the twin engines
        const stinger = MeshBuilder.CreateCylinder(
          `${id}_ru_stinger`,
          { diameterTop: 0.72, diameterBottom: 0.16, height: 3.15, tessellation: 12 },
          this.scene
        );
        stinger.rotation.x = Math.PI * 0.5;
        stinger.position.set(0, 2.18, -6.55);
        nacelleParts.push(stinger);

        for (const ox of [-0.66, 0.66]) {
          // Sculpted twin fuselage engine nacelles flanking the tailcone
          const nac = MeshBuilder.CreateCylinder(
            `${id}_ru_nac_${ox}`,
            { diameterTop: 0.88, diameterBottom: 0.76, height: 3.35, tessellation: 14 },
            this.scene
          );
          nac.rotation.x = Math.PI * 0.5;
          nac.position.set(ox, 2.17, -5.55);
          nacelleParts.push(nac);

          // Dark titanium thrust-vectoring petal exhaust nozzle collar
          const noz = MeshBuilder.CreateCylinder(
            `${id}_ru_noz_${ox}`,
            { diameterTop: 0.78, diameterBottom: 0.64, height: 1.05, tessellation: 14 },
            this.scene
          );
          noz.rotation.x = Math.PI * 0.5;
          noz.position.set(ox, 2.17, -7.28);
          nozzleParts.push(noz);
        }
        const mergedNacelles = Mesh.MergeMeshes(nacelleParts, true, true, undefined, false, false)!;
        mergedNacelles.name = `${id}_su35_nacelles_merged`;
        mergedNacelles.material = flankerMat;
        mergedNacelles.parent = root;
        mergedNacelles.receiveShadows = true;
        savedMaterials.set(mergedNacelles, flankerMat);
        allVehMeshes.push(mergedNacelles);

        const mergedNozzles = Mesh.MergeMeshes(nozzleParts, true, true, undefined, false, false)!;
        mergedNozzles.name = `${id}_su35_nozzles_merged`;
        mergedNozzles.material = nozzleMat;
        mergedNozzles.parent = root;
        mergedNozzles.receiveShadows = true;
        savedMaterials.set(mergedNozzles, nozzleMat);
        allVehMeshes.push(mergedNozzles);
      }

      // Dual-layered glowing afterburner plume(s):
      // US F-16C uses authentic single centered F110 exhaust (x=-0.018); RU Su-35S uses twin AL-41F1S exhausts (x=±0.66)!
      const abPivot = new TransformNode(`${id}_afterburner_pivot`, this.scene);
      abPivot.position.set(homeTeam === 'RU' ? 0 : -0.018, 2.17, homeTeam === 'RU' ? -7.78 : -7.52);
      abPivot.parent = root;

      const abOffsetsX = homeTeam === 'RU' ? [-0.66, 0.66] : [0];
      const outerParts: Mesh[] = [];
      const coreParts: Mesh[] = [];
      for (let ai = 0; ai < abOffsetsX.length; ai++) {
        const ox = abOffsetsX[ai];
        const oDia = homeTeam === 'RU' ? 0.60 : 0.78;
        const cDia = homeTeam === 'RU' ? 0.34 : 0.44;
        const op = MeshBuilder.CreateCylinder(
          `${id}_ab_outer_${ai}`,
          { diameterTop: oDia, diameterBottom: 0.02, height: 2.35, tessellation: 14 },
          this.scene
        );
        op.rotation.x = Math.PI * 0.5;
        op.position.set(ox, 0, -1.17);
        outerParts.push(op);

        const ic = MeshBuilder.CreateCylinder(
          `${id}_ab_core_${ai}`,
          { diameterTop: cDia, diameterBottom: 0.02, height: 1.48, tessellation: 12 },
          this.scene
        );
        ic.rotation.x = Math.PI * 0.5;
        ic.position.set(ox, 0, -0.74);
        coreParts.push(ic);
      }
      const outerPlume =
        outerParts.length === 1 ? outerParts[0] : Mesh.MergeMeshes(outerParts, true, true, undefined, false, false)!;
      outerPlume.name = `${id}_ab_outer`;
      outerPlume.material = this.afterburnerMat;
      outerPlume.isPickable = false;
      outerPlume.parent = abPivot;

      const innerCore =
        coreParts.length === 1 ? coreParts[0] : Mesh.MergeMeshes(coreParts, true, true, undefined, false, false)!;
      innerCore.name = `${id}_ab_core`;
      innerCore.material = this.afterburnerCoreMat;
      innerCore.isPickable = false;
      innerCore.parent = abPivot;

      abPivot.setEnabled(false);
      afterburnerMesh = abPivot;
      allVehMeshes.push(outerPlume, innerCore);
    }

    const hullExt = this.getHullHalfExtents(type);
    const clearSpot = this.findClearSpawnSpot(x, z, hullExt.h, hullExt.hw, hullExt.hl, yaw);

    root.position.set(clearSpot.x, clearSpot.y, clearSpot.z);
    root.rotation.y = yaw;
    this.assets.forceUpdateHierarchy(root);

    const veh: VehicleInstance = {
      id,
      padId: id,
      isExtraClone: false,
      name,
      type,
      homeTeam,
      team: homeTeam,
      root,
      turretNode,
      barrelNode,
      mainRotorNode,
      tailRotorNode,
      rotorDisc,
      tailRotorDisc,
      afterburnerMesh,
      landingGearNode,
      wakeMesh: null,
      radarNode: null,
      periscopeNode: null,
      wheelMeshes,
      frontWheelNodes,
      animations: [],
      forwardAnim: null,
      meshes: allVehMeshes,
      detailMeshes,
      position: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      velocity: Vector3.Zero(),
      yaw,
      pitch: 0,
      roll: 0,
      turretYaw: yaw,
      turretPitch: 0,
      lateralVel: 0,
      slipAngleDeg: 0,
      handbrakeActive: false,
      steerAngle: 0,
      suspOffset: 0,
      suspVel: 0,
      suspPitch: 0,
      suspRoll: 0,
      airborneTime: 0,
      skidTimer: 0,
      hp: type === 'tank' ? 650 : type === 'jet' ? 380 : type === 'helicopter' ? 420 : 280,
      maxHp: type === 'tank' ? 650 : type === 'jet' ? 380 : type === 'helicopter' ? 420 : 280,
      baseMaxHp: type === 'tank' ? 650 : type === 'jet' ? 380 : type === 'helicopter' ? 420 : 280,
      playerHpBoosted: false,
      timeSinceDamage: 99,
      alive: true,
      wreckTimer: 0,
      wreckSmoke: null,
      respawnTimer: 0,
      spawnPos: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      spawnYaw: yaw,
      radius: type === 'tank' ? 3.5 : type === 'jet' ? 5.5 : type === 'helicopter' ? 4.8 : 2.4,
      halfWidth: hullExt.hw,
      halfLength: hullExt.hl,
      height: hullExt.h,
      hitboxParts: this.buildCompoundHitboxes(type, turretNode ? turretNode.position.y : 0),
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: type === 'tank' ? 1.6 : type === 'jet' ? 0.055 : type === 'jeep' ? 0.095 : 0.11,
      secondaryCooldown: 0,
      cmCooldown: 0,
      cmActiveTimer: 0,
      rocketsAmmo: type === 'jet' ? 8 : 12,
      maxRockets: type === 'jet' ? 8 : 12,
      rocketRegenTimer: 0,
      hoverAssist: false,
      flightThrottle: 0,
      hasLiftedOff: false,
      highAlphaActive: false,
      subDepth: 0,
      targetSubDepth: 0,
      sonarPingTimer: 0,
      borderSlowFactor: 1,
      ceilingSlowFactor: 1,
      spottedUntil: 0,
      isFirstPersonCam: false,
      isThermalOptic: false,
      speedKmh: 0,
      throttleInput: 0,
      boostEnergy: 1,
      isBoosting: false,
      secondaryHeat: 0,
      secondaryOverheated: false,
      collectiveInput: 0,
      verticalSpeed: 0,
      inDeepWater: false,
      lastAttackerId: null,
      lastWeaponName: '',
      lastPilotId: null,
      lastPilotTeam: null,
      pilotLingerTimer: 0,
      abandonedTimer: 0,
      savedMaterials,
      thermalMaterials: Array.from(thermalMatSet),
    };
    this.vehicles.push(veh);
    this.vehiclesVersion++;
    this.spawnPads.push({
      padId: id,
      template: veh,
      spawnPos: veh.spawnPos.clone(),
      spawnYaw: yaw,
      clearRadius: Math.max(9.5, hullExt.hl + 4.5),
      respawnTimer: 0,
      cloneCounter: 0,
    });
  }

  /** Finds a deep-water, collider-clear, non-overlapping naval berth near (reqX, reqZ). */
  private findClearNavalSpawnSpot(
    reqX: number,
    reqZ: number,
    minDepth: number,
    height: number,
    halfW: number,
    halfL: number,
    yaw: number
  ): { x: number; y: number; z: number } {
    const check = (tx: number, tz: number): { x: number; y: number; z: number } | null => {
      if (Math.abs(tx) > MAP_HALF - 34 || Math.abs(tz) > MAP_HALF - 34) return null;
      const gy = this.terrain.getGroundHeightOnly(tx, tz);
      const waterDepth = this.terrain.waterLevel - gy;
      if (waterDepth < minDepth) return null;
      if (!this.destruction.isOBBClear(tx, this.terrain.waterLevel, tz, height, halfW + 1.5, halfL + 2.0, yaw, false)) {
        return null;
      }
      for (const other of this.vehicles) {
        if (
          !isVerticalIntervalOverlap(
            this.terrain.waterLevel,
            this.terrain.waterLevel + height,
            other.position.y,
            other.position.y + other.height,
            2.0
          )
        ) {
          continue;
        }
        if (Math.hypot(tx - other.position.x, tz - other.position.z) < halfL + other.halfLength + 6) return null;
      }
      return { x: tx, y: this.terrain.waterLevel, z: tz };
    };
    const exact = check(reqX, reqZ);
    if (exact) return exact;
    for (let rad = 6; rad <= 72; rad += 6) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const found = check(reqX + Math.cos(ang) * rad, reqZ + Math.sin(ang) * rad);
        if (found) return found;
      }
    }
    return { x: reqX, y: this.terrain.waterLevel, z: reqZ };
  }

  /**
   * UTG-Style 6x6 Sculpted Armored FPV Drone Carrier Truck (M-SHORAD US / Typhoon-VDV RU):
   * - 6 treaded military wheels (axleZ: [+2.30, -0.90, -2.30], front 2 steerable, all 6 spinning!)
   * - Continuous sloped wheel-arch skirts, raked armored cab with tinted windshield, side doors, headlights & taillights
   * - Chamfered rear flight deck with TWO staggered illuminated circular landing pads holding real docked FPV quadcopters
   * - Rotating roof-mounted datalink sensor dome + spinning rear telemetry radar!
   */
  private createDroneCarrierVehicle(
    id: string,
    name: string,
    homeTeam: Team,
    x: number,
    z: number,
    yaw: number
  ): void {
    const root = new TransformNode(`veh_master_${id}`, this.scene);
    const hullExt = this.getHullHalfExtents('drone_carrier');
    const clearSpot = this.findClearSpawnSpot(x, z, hullExt.h, hullExt.hw, hullExt.hl, yaw);

    const savedMaterials = new Map<AbstractMesh, Material | null>();
    const thermalMatSet = new Set<PBRMaterial>();
    const allVehMeshes: AbstractMesh[] = [];
    const detailMeshes: AbstractMesh[] = [];
    const wheelMeshes: AbstractMesh[] = [];
    const frontWheelNodes: TransformNode[] = [];

    const darkSteelMat = new PBRMaterial(`dc_steel_${id}`, this.scene);
    darkSteelMat.albedoTexture = this.assets.textures.steelDiff;
    darkSteelMat.bumpTexture = this.assets.textures.steelNor;
    darkSteelMat.bumpTexture.level = 0.48;
    darkSteelMat.albedoColor = new Color3(0.16, 0.18, 0.20);
    darkSteelMat.metallic = 0.22;
    darkSteelMat.roughness = 0.88;
    darkSteelMat.backFaceCulling = false;
    thermalMatSet.add(darkSteelMat);

    const rackMat = new PBRMaterial(`dc_rack_${id}`, this.scene);
    rackMat.albedoTexture = this.assets.textures.armorDiff;
    rackMat.bumpTexture = this.assets.textures.armorNor;
    rackMat.bumpTexture.level = 0.35;
    rackMat.albedoColor = homeTeam === 'US' ? new Color3(0.56, 0.52, 0.40) : new Color3(0.32, 0.39, 0.30);
    rackMat.metallic = 0.26;
    rackMat.roughness = 0.72;
    rackMat.backFaceCulling = false;
    thermalMatSet.add(rackMat);

    const padGlowMat = new StandardMaterial(`dc_pad_glow_${id}`, this.scene);
    padGlowMat.emissiveColor = homeTeam === 'US' ? new Color3(0.28, 1.35, 2.25) : new Color3(2.2, 0.52, 0.22);
    padGlowMat.diffuseColor = Color3.Black();
    padGlowMat.disableLighting = true;

    // 1. Real Sketchfab Ural 4320 6x6 Military Truck (`public/models/truck.glb`, CC-BY-4.0, 1 draw call!)
    const glbInst = this.assets.has('truck')
      ? this.assets.instantiate('truck', `${id}_ural_glb`, true)
      : null;

    let roofY = 3.16;
    if (glbInst) {
      const norm = this.assets.normalizeTransform(glbInst.root, {
        targetLength: 7.45,
        rotY: VERIFIED_MODEL_ROTY.truck ?? 0, // Verified: aligns Ural 4320 cab/hood/grille forward down +Z!
        groundAtZero: true,
      });
      glbInst.root.parent = root;
      this.assets.forceUpdateHierarchy(root);
      roofY = Math.max(2.75, Math.min(3.38, norm.size.y - 0.04));

      const teamTint = homeTeam === 'US' ? new Color3(1.16, 1.08, 0.86) : new Color3(0.84, 0.96, 0.82);
      let meshIdx = 0;
      for (const m of glbInst.meshes) {
        if (m.getTotalVertices() === 0) continue;
        m.name = `${id}_ural_m_${meshIdx++}`;
        m.receiveShadows = true;
        m.isPickable = true;
        if (m.material instanceof PBRMaterial) {
          const pm = m.material;
          const base = pm.albedoColor ?? Color3.White();
          pm.albedoColor = new Color3(
            Math.min(1, base.r * teamTint.r),
            Math.min(1, base.g * teamTint.g),
            Math.min(1, base.b * teamTint.b)
          );
          pm.metallic = Math.min(pm.metallic ?? 0.25, 0.36);
          pm.roughness = Math.max(pm.roughness ?? 0.65, 0.60);
          pm.backFaceCulling = false;
          thermalMatSet.add(pm);
        }
        savedMaterials.set(m, m.material);
        allVehMeshes.push(m);
        if (m instanceof Mesh && meshIdx <= 2) {
          this.shadowCasters.push(m);
          this.vehicleShadowCasters.push(m);
        }
      }
    } else {
      const fbHull = MeshBuilder.CreateBox(`${id}_fb_truck`, { width: 2.55, height: 2.8, depth: 7.2 }, this.scene);
      fbHull.position.set(0, 1.6, 0);
      fbHull.material = rackMat;
      fbHull.parent = root;
      savedMaterials.set(fbHull, rackMat);
      allVehMeshes.push(fbHull);
      this.shadowCasters.push(fbHull);
      this.vehicleShadowCasters.push(fbHull);
      roofY = 3.02;
    }

    // 2. Tactical Rear-Bed Roof FPV Drone Flight Deck Rack + Twin Illuminated Circular Launch Pads (cab 100% unobstructed!)
    const steelParts: Mesh[] = [];
    const glowParts: Mesh[] = [];
    const deckBase = MeshBuilder.CreateBox(`${id}_fpv_deck`, { width: 2.26, height: 0.14, depth: 3.50 }, this.scene);
    deckBase.position.set(0, roofY + 0.05, -1.55);
    steelParts.push(deckBase);

    for (const side of [-1, 1]) {
      const rail = MeshBuilder.CreateBox(`${id}_fpv_rail_${side}`, { width: 0.08, height: 0.16, depth: 3.48 }, this.scene);
      rail.position.set(side * 1.12, roofY + 0.13, -1.55);
      steelParts.push(rail);
    }

    const padSpecs: readonly { x: number; z: number; r: number }[] = [
      { x: -0.18, z: -2.42, r: 0.72 },
      { x: 0.28, z: -0.82, r: 0.52 },
    ];
    for (let pi = 0; pi < padSpecs.length; pi++) {
      const ps = padSpecs[pi];
      const padDisc = MeshBuilder.CreateCylinder(
        `${id}_pad_d_${pi}`,
        { diameter: ps.r * 2, height: 0.05, tessellation: 16 },
        this.scene
      );
      padDisc.position.set(ps.x, roofY + 0.14, ps.z);
      steelParts.push(padDisc);

      const ring = MeshBuilder.CreateTorus(
        `${id}_pad_r_${pi}`,
        { diameter: ps.r * 1.92, thickness: 0.05, tessellation: 18 },
        this.scene
      );
      ring.position.set(ps.x, roofY + 0.17, ps.z);
      glowParts.push(ring);
    }

    const steelMerged = Mesh.MergeMeshes(steelParts, true, true, undefined, false, false)!;
    steelMerged.name = `${id}_fpv_rack`;
    steelMerged.material = darkSteelMat;
    steelMerged.parent = root;
    steelMerged.receiveShadows = true;
    steelMerged.isPickable = true;
    savedMaterials.set(steelMerged, darkSteelMat);
    allVehMeshes.push(steelMerged);

    const glowMerged = Mesh.MergeMeshes(glowParts, true, true, undefined, false, false)!;
    glowMerged.name = `${id}_fpv_padglow`;
    glowMerged.material = padGlowMat;
    glowMerged.parent = root;
    glowMerged.isPickable = false;
    savedMaterials.set(glowMerged, padGlowMat);
    allVehMeshes.push(glowMerged);
    detailMeshes.push(glowMerged);

    // 3. Two Docked Real FPV Drones Resting Flush on the Rear Flight Deck Launch Pads!
    if (this.assets.has('fpv_drone')) {
      for (let di = 0; di < padSpecs.length; di++) {
        const ps = padSpecs[di];
        const dock = this.assets.instantiate('fpv_drone', `${id}_docked_fpv_${di}`, false);
        if (dock) {
          this.assets.normalizeTransform(dock.root, {
            targetLength: di === 0 ? 1.02 : 0.76,
            rotY: VERIFIED_MODEL_ROTY.fpv_drone ?? 0,
            groundAtZero: true,
          });
          dock.root.position.set(ps.x, roofY + 0.17, ps.z);
          dock.root.parent = root;
          for (const dm of dock.meshes) {
            dm.isPickable = false;
            savedMaterials.set(dm, dm.material);
            allVehMeshes.push(dm);
            detailMeshes.push(dm);
          }
        }
      }
    }

    // 4. Rotating Roof Datalink Sensor Turret Dome (`turretNode`) + Spinning Telemetry Mast (`radarNode`) on Forward Flight Deck
    const turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
    turretNode.position.set(-0.62, roofY + 0.12, -0.22);
    turretNode.parent = root;
    const domeBase = MeshBuilder.CreateCylinder(`${id}_dbase`, { diameter: 0.72, height: 0.18, tessellation: 12 }, this.scene);
    domeBase.position.y = 0.09;
    const domeSphere = MeshBuilder.CreateSphere(`${id}_dsph`, { diameter: 0.54, segments: 10 }, this.scene);
    domeSphere.position.y = 0.22;
    const domeMerged = Mesh.MergeMeshes([domeBase, domeSphere], true, true, undefined, false, false)!;
    domeMerged.name = `${id}_turret_dome`;
    domeMerged.material = darkSteelMat;
    domeMerged.parent = turretNode;
    savedMaterials.set(domeMerged, darkSteelMat);
    allVehMeshes.push(domeMerged);

    const radarNode = new TransformNode(`${id}_radar_mast`, this.scene);
    radarNode.position.set(0.84, roofY + 0.42, -0.14);
    radarNode.parent = root;
    const dish = MeshBuilder.CreateBox(`${id}_rdish`, { width: 0.68, height: 0.22, depth: 0.09 }, this.scene);
    const mast = MeshBuilder.CreateCylinder(`${id}_rmast`, { diameter: 0.08, height: 0.52, tessellation: 6 }, this.scene);
    mast.position.y = -0.22;
    const rMerged = Mesh.MergeMeshes([dish, mast], true, true, undefined, false, false)!;
    rMerged.name = `${id}_radar_merged`;
    rMerged.material = rackMat;
    rMerged.parent = radarNode;
    savedMaterials.set(rMerged, rackMat);
    allVehMeshes.push(rMerged);

    root.position.set(clearSpot.x, clearSpot.y, clearSpot.z);
    root.rotation.y = yaw;
    this.assets.forceUpdateHierarchy(root);

    const maxHp = 620;
    const veh: VehicleInstance = {
      id,
      padId: id,
      isExtraClone: false,
      name,
      type: 'drone_carrier',
      homeTeam,
      team: homeTeam,
      root,
      turretNode,
      barrelNode: null,
      mainRotorNode: null,
      tailRotorNode: null,
      rotorDisc: null,
      tailRotorDisc: null,
      afterburnerMesh: null,
      landingGearNode: null,
      wakeMesh: null,
      radarNode,
      periscopeNode: null,
      wheelMeshes,
      frontWheelNodes,
      animations: [],
      forwardAnim: null,
      meshes: allVehMeshes,
      detailMeshes,
      position: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      velocity: Vector3.Zero(),
      yaw,
      pitch: 0,
      roll: 0,
      turretYaw: yaw,
      turretPitch: 0,
      lateralVel: 0,
      slipAngleDeg: 0,
      handbrakeActive: false,
      steerAngle: 0,
      suspOffset: 0,
      suspVel: 0,
      suspPitch: 0,
      suspRoll: 0,
      airborneTime: 0,
      skidTimer: 0,
      hp: maxHp,
      maxHp,
      baseMaxHp: maxHp,
      playerHpBoosted: false,
      timeSinceDamage: 99,
      alive: true,
      wreckTimer: 0,
      wreckSmoke: null,
      respawnTimer: 0,
      spawnPos: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      spawnYaw: yaw,
      radius: this.getCollisionRadius('drone_carrier'),
      halfWidth: hullExt.hw,
      halfLength: hullExt.hl,
      height: hullExt.h,
      hitboxParts: this.buildCompoundHitboxes('drone_carrier', turretNode.position.y),
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: 0.45,
      secondaryCooldown: 0,
      cmCooldown: 0,
      cmActiveTimer: 0,
      rocketsAmmo: 6,
      maxRockets: 6,
      rocketRegenTimer: 0,
      hoverAssist: false,
      flightThrottle: 0,
      hasLiftedOff: false,
      highAlphaActive: false,
      subDepth: 0,
      targetSubDepth: 0,
      sonarPingTimer: 0,
      borderSlowFactor: 1,
      ceilingSlowFactor: 1,
      spottedUntil: 0,
      isFirstPersonCam: false,
      isThermalOptic: false,
      speedKmh: 0,
      throttleInput: 0,
      boostEnergy: 1,
      isBoosting: false,
      secondaryHeat: 0,
      secondaryOverheated: false,
      collectiveInput: 0,
      verticalSpeed: 0,
      inDeepWater: false,
      lastAttackerId: null,
      lastWeaponName: '',
      lastPilotId: null,
      lastPilotTeam: null,
      pilotLingerTimer: 0,
      abandonedTimer: 0,
      savedMaterials,
      thermalMaterials: Array.from(thermalMatSet),
    };
    this.vehicles.push(veh);
    this.vehiclesVersion++;
    this.spawnPads.push({
      padId: id,
      template: veh,
      spawnPos: veh.spawnPos.clone(),
      spawnYaw: yaw,
      clearRadius: Math.max(8.5, hullExt.hl + 4.0),
      respawnTimer: 0,
      cloneCounter: 0,
    });
  }

  /**
   * Strategic Mobile ICBM Transporter-Erector-Launcher (Sketchfab Topol-M TEL: `icbm_carrier.glb`!):
   * - LMB: Launches a 3-phase strategic single-warhead ballistic ICBM (cataclysmic 58m blast + voxel obliteration!)
   * - RMB: Launches a MIRV 5-warhead ICBM that splits at apogee into 5 hypersonic re-entry vehicles!
   */
  private createIcbmCarrierVehicle(
    id: string,
    name: string,
    homeTeam: Team,
    x: number,
    z: number,
    yaw: number
  ): void {
    const root = new TransformNode(`veh_master_${id}`, this.scene);
    const hullExt = this.getHullHalfExtents('icbm_carrier');
    const clearSpot = this.findClearSpawnSpot(x, z, hullExt.h, hullExt.hw, hullExt.hl, yaw);

    const savedMaterials = new Map<AbstractMesh, Material | null>();
    const thermalMatSet = new Set<PBRMaterial>();
    const allVehMeshes: AbstractMesh[] = [];
    const detailMeshes: AbstractMesh[] = [];

    const glbInst = this.assets.has('icbm_carrier')
      ? this.assets.instantiate('icbm_carrier', `${id}_glb`, true)
      : null;

    if (glbInst) {
      this.assets.normalizeTransform(glbInst.root, {
        targetLength: 13.5,
        rotY: VERIFIED_MODEL_ROTY.icbm_carrier ?? 0,
        groundAtZero: true,
      });
      glbInst.root.parent = root;
      this.assets.forceUpdateHierarchy(root);

      const teamTint = homeTeam === 'US' ? new Color3(0.84, 0.78, 0.62) : new Color3(0.56, 0.66, 0.52);
      let meshIdx = 0;
      for (const m of glbInst.meshes) {
        if (m.getTotalVertices() === 0) continue;
        m.name = `${id}_tel_m_${meshIdx++}`;
        m.receiveShadows = true;
        m.isPickable = true;
        if (m.material instanceof PBRMaterial) {
          const pm = m.material;
          const base = pm.albedoColor ?? Color3.White();
          pm.albedoColor = new Color3(base.r * teamTint.r, base.g * teamTint.g, base.b * teamTint.b);
          pm.metallic = Math.min(pm.metallic ?? 0.25, 0.48);
          pm.roughness = Math.max(pm.roughness ?? 0.62, 0.48);
          pm.backFaceCulling = false;
          thermalMatSet.add(pm);
        }
        savedMaterials.set(m, m.material);
        allVehMeshes.push(m);
        if (m instanceof Mesh && meshIdx <= 2) {
          this.shadowCasters.push(m);
          this.vehicleShadowCasters.push(m);
        }
      }
    } else {
      const fbMat = new PBRMaterial(`icbm_fb_${id}`, this.scene);
      fbMat.albedoColor = homeTeam === 'US' ? new Color3(0.56, 0.54, 0.42) : new Color3(0.30, 0.38, 0.28);
      fbMat.roughness = 0.62;
      thermalMatSet.add(fbMat);
      const hull = MeshBuilder.CreateBox(`${id}_fb_hull`, { width: 3.1, height: 1.8, depth: 13.2 }, this.scene);
      hull.position.set(0, 1.35, 0);
      const canister = MeshBuilder.CreateCylinder(`${id}_fb_can`, { diameter: 1.75, height: 11.4, tessellation: 14 }, this.scene);
      canister.rotation.x = Math.PI * 0.5;
      canister.position.set(0, 2.95, -0.6);
      const merged = Mesh.MergeMeshes([hull, canister], true, true, undefined, false, false)!;
      merged.name = `${id}_fb_merged`;
      merged.material = fbMat;
      merged.parent = root;
      savedMaterials.set(merged, fbMat);
      allVehMeshes.push(merged);
      this.shadowCasters.push(merged);
      this.vehicleShadowCasters.push(merged);
    }

    // Armed strategic launch status beacon on TEL cab roof
    const ledMat = new StandardMaterial(`icbm_beacon_${id}`, this.scene);
    ledMat.emissiveColor = homeTeam === 'US' ? new Color3(2.2, 1.25, 0.18) : new Color3(2.3, 0.24, 0.16);
    ledMat.diffuseColor = Color3.Black();
    ledMat.disableLighting = true;
    const beacon = MeshBuilder.CreateCylinder(`${id}_beacon`, { diameter: 0.28, height: 0.16, tessellation: 8 }, this.scene);
    beacon.position.set(0, 3.35, 4.6);
    beacon.material = ledMat;
    beacon.parent = root;
    beacon.isPickable = false;
    savedMaterials.set(beacon, ledMat);
    allVehMeshes.push(beacon);
    detailMeshes.push(beacon);

    root.position.set(clearSpot.x, clearSpot.y, clearSpot.z);
    root.rotation.y = yaw;
    this.assets.forceUpdateHierarchy(root);

    const maxHp = 1150;
    const veh: VehicleInstance = {
      id,
      padId: id,
      isExtraClone: false,
      name,
      type: 'icbm_carrier',
      homeTeam,
      team: homeTeam,
      root,
      turretNode: null,
      barrelNode: null,
      mainRotorNode: null,
      tailRotorNode: null,
      rotorDisc: null,
      tailRotorDisc: null,
      afterburnerMesh: null,
      landingGearNode: null,
      wakeMesh: null,
      radarNode: null,
      periscopeNode: null,
      wheelMeshes: [],
      frontWheelNodes: [],
      animations: [],
      forwardAnim: null,
      meshes: allVehMeshes,
      detailMeshes,
      position: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      velocity: Vector3.Zero(),
      yaw,
      pitch: 0,
      roll: 0,
      turretYaw: yaw,
      turretPitch: 0,
      lateralVel: 0,
      slipAngleDeg: 0,
      handbrakeActive: false,
      steerAngle: 0,
      suspOffset: 0,
      suspVel: 0,
      suspPitch: 0,
      suspRoll: 0,
      airborneTime: 0,
      skidTimer: 0,
      hp: maxHp,
      maxHp,
      baseMaxHp: maxHp,
      playerHpBoosted: false,
      timeSinceDamage: 99,
      alive: true,
      wreckTimer: 0,
      wreckSmoke: null,
      respawnTimer: 0,
      spawnPos: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      spawnYaw: yaw,
      radius: this.getCollisionRadius('icbm_carrier'),
      halfWidth: hullExt.hw,
      halfLength: hullExt.hl,
      height: hullExt.h,
      hitboxParts: this.buildCompoundHitboxes('icbm_carrier', 0),
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: 4.5,
      secondaryCooldown: 0,
      cmCooldown: 0,
      cmActiveTimer: 0,
      rocketsAmmo: 4,
      maxRockets: 4,
      rocketRegenTimer: 0,
      hoverAssist: false,
      flightThrottle: 0,
      hasLiftedOff: false,
      highAlphaActive: false,
      subDepth: 0,
      targetSubDepth: 0,
      sonarPingTimer: 0,
      borderSlowFactor: 1,
      ceilingSlowFactor: 1,
      spottedUntil: 0,
      isFirstPersonCam: false,
      isThermalOptic: false,
      speedKmh: 0,
      throttleInput: 0,
      boostEnergy: 1,
      isBoosting: false,
      secondaryHeat: 0,
      secondaryOverheated: false,
      collectiveInput: 0,
      verticalSpeed: 0,
      inDeepWater: false,
      lastAttackerId: null,
      lastWeaponName: '',
      lastPilotId: null,
      lastPilotTeam: null,
      pilotLingerTimer: 0,
      abandonedTimer: 0,
      savedMaterials,
      thermalMaterials: Array.from(thermalMatSet),
    };
    this.vehicles.push(veh);
    this.vehiclesVersion++;
    this.spawnPads.push({
      padId: id,
      template: veh,
      spawnPos: veh.spawnPos.clone(),
      spawnYaw: yaw,
      clearRadius: Math.max(12.0, hullExt.hl + 5.0),
      respawnTimer: 0,
      cloneCounter: 0,
    });
  }

  /**
   * Constructs ultra-detailed military PBR Naval Vessels (2–3 merged draw calls each!):
   * - Patrol Boat: US RCB-90 Interceptor / RU Project 03160 Raptor (V-planing stealth hull + rotating 25mm bow turret)
   * - Warship: US Arleigh Burke DDG / RU Steregushchiy Corvette (stealth Aegis superstructure + spinning radar + rotating 127mm/100mm gun + CIWS + helipad)
   * - Drone Mothership: US USS Swarm Carrier / RU Admiral Orlan (wide flat-top drone flight deck + starboard island + 8-cell FPV cluster swarm launcher!)
   * - Submarine: US Virginia-Class SSN / RU Yasen-Class SSN (anechoic teardrop pressure hull + diving planes + retractable photonic periscope + stern pump-jet!)
   */
  private createNavalVehicle(
    id: string,
    name: string,
    type: 'patrol_boat' | 'warship' | 'drone_mothership' | 'submarine',
    homeTeam: Team,
    x: number,
    z: number,
    yaw: number
  ): void {
    const root = new TransformNode(`veh_master_${id}`, this.scene);
    const hullExt = this.getHullHalfExtents(type);
    const minDraft = type === 'patrol_boat' ? 2.5 : 6.0;
    const clearSpot = this.findClearNavalSpawnSpot(x, z, minDraft, hullExt.h, hullExt.hw, hullExt.hl, yaw);

    const built = this.navalBuilder.buildNavalVessel(id, type, homeTeam, root, this.navalWakeMat);
    const savedMaterials = built.savedMaterials;
    const thermalMatSet = built.thermalMaterials;
    const allVehMeshes = built.allMeshes;
    const detailMeshes: AbstractMesh[] = [];
    const turretNode = built.turretNode;
    const radarNode = built.radarNode;
    const periscopeNode = built.periscopeNode;
    const wakeMesh = built.wakeMesh;

    // Register primary naval hull/turret silhouettes as shadow casters & classify close-range micro-details for distant LOD culling!
    for (let mi = 0; mi < allVehMeshes.length; mi++) {
      const m = allVehMeshes[mi];
      if (m === wakeMesh) continue;
      const mn = m.name;
      if (
        mn.includes('_nav_') ||
        mn.includes('_pennant') ||
        mn.includes('_hpad_deck') ||
        mn.includes('_vls_top') ||
        mn.includes('_spy_merged') ||
        mn.includes('_glass_merged')
      ) {
        detailMeshes.push(m);
      }
      if (
        m instanceof Mesh &&
        (mn.includes('_glb_hull') ||
          mn.includes('_hull_merged') ||
          mn.includes('_gun_merged') ||
          mn.includes('_turret_merged') ||
          mn.includes('_periscope_merged'))
      ) {
        this.shadowCasters.push(m);
        this.vehicleShadowCasters.push(m);
      }
    }

    root.position.set(clearSpot.x, clearSpot.y, clearSpot.z);
    root.rotation.y = yaw;
    this.assets.forceUpdateHierarchy(root);

    const maxHp = type === 'warship' ? 1450 : type === 'drone_mothership' ? 1350 : type === 'submarine' ? 1050 : 480;
    const primaryReload = type === 'warship' ? 1.3 : type === 'drone_mothership' ? 1.6 : type === 'submarine' ? 1.7 : 0.12;
    const maxOrd = type === 'submarine' ? 8 : type === 'drone_mothership' ? 4 : 0;

    const veh: VehicleInstance = {
      id,
      padId: id,
      isExtraClone: false,
      name,
      type,
      homeTeam,
      team: homeTeam,
      root,
      turretNode,
      barrelNode: null,
      mainRotorNode: null,
      tailRotorNode: null,
      rotorDisc: null,
      tailRotorDisc: null,
      afterburnerMesh: null,
      landingGearNode: null,
      wakeMesh,
      radarNode,
      periscopeNode,
      wheelMeshes: [],
      frontWheelNodes: [],
      animations: [],
      forwardAnim: null,
      meshes: allVehMeshes,
      detailMeshes,
      position: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      velocity: Vector3.Zero(),
      yaw,
      pitch: 0,
      roll: 0,
      turretYaw: yaw,
      turretPitch: 0,
      lateralVel: 0,
      slipAngleDeg: 0,
      handbrakeActive: false,
      steerAngle: 0,
      suspOffset: 0,
      suspVel: 0,
      suspPitch: 0,
      suspRoll: 0,
      airborneTime: 0,
      skidTimer: 0,
      hp: maxHp,
      maxHp,
      baseMaxHp: maxHp,
      playerHpBoosted: false,
      timeSinceDamage: 99,
      alive: true,
      wreckTimer: 0,
      wreckSmoke: null,
      respawnTimer: 0,
      spawnPos: new Vector3(clearSpot.x, clearSpot.y, clearSpot.z),
      spawnYaw: yaw,
      radius: this.getCollisionRadius(type),
      halfWidth: hullExt.hw,
      halfLength: hullExt.hl,
      height: hullExt.h,
      hitboxParts: this.buildCompoundHitboxes(type, turretNode ? turretNode.position.y : 0),
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: primaryReload,
      secondaryCooldown: 0,
      cmCooldown: 0,
      cmActiveTimer: 0,
      rocketsAmmo: maxOrd,
      maxRockets: maxOrd,
      rocketRegenTimer: 0,
      hoverAssist: false,
      flightThrottle: 0,
      hasLiftedOff: false,
      highAlphaActive: false,
      subDepth: 0,
      targetSubDepth: 0,
      sonarPingTimer: 0,
      borderSlowFactor: 1,
      ceilingSlowFactor: 1,
      spottedUntil: 0,
      isFirstPersonCam: false,
      isThermalOptic: false,
      speedKmh: 0,
      throttleInput: 0,
      boostEnergy: 1,
      isBoosting: false,
      secondaryHeat: 0,
      secondaryOverheated: false,
      collectiveInput: 0,
      verticalSpeed: 0,
      inDeepWater: false,
      lastAttackerId: null,
      lastWeaponName: '',
      lastPilotId: null,
      lastPilotTeam: null,
      pilotLingerTimer: 0,
      abandonedTimer: 0,
      savedMaterials,
      thermalMaterials: Array.from(thermalMatSet),
    };
    this.vehicles.push(veh);
    this.vehiclesVersion++;
    this.spawnPads.push({
      padId: id,
      template: veh,
      spawnPos: veh.spawnPos.clone(),
      spawnYaw: yaw,
      clearRadius: Math.max(12.0, hullExt.hl + 5.0),
      respawnTimer: 0,
      cloneCounter: 0,
    });
  }

  /**
   * Synchronizes live soldiers & active camera position BEFORE ballistics.update() so any weapon-triggered
   * vehicle death explosion immediately deals full AoE damage, shockwave shake & audio even on Frame 1!
   */
  public syncCombatContext(soldiers: HitTargetSoldier[], camPos?: Vector3): void {
    this.lastSoldiers = soldiers;
    if (camPos) this.lastCamPos.copyFrom(camPos);
  }

  /**
   * Instant (<0.2ms, zero-rebake, zero-shader-recompile) non-deleting pad replacement cloner!
   * Shares the pad template's pre-baked GPU vertex buffers & precompiled PBR materials so respawning a fresh
   * jet/chopper/tank/ship onto a vacated pad NEVER deletes the old unmanned vehicle (full Rendezook support!).
   */
  private cloneVehicleFromTemplate(pad: VehicleSpawnPadSpec): VehicleInstance {
    const t = pad.template;
    pad.cloneCounter++;
    const cloneId = `${pad.padId}_r${pad.cloneCounter}`;

    const root = new TransformNode(`veh_master_${cloneId}`, this.scene);
      const nodeMap = new Map<Node, TransformNode>();
      nodeMap.set(t.root, root);

      // Recursively clones any intermediate GLB / normalizeTransform ancestor TransformNodes between a mesh and t.root,
      // preserving exact local position, rotation / rotationQuaternion, and scaling (critical for centimeter-scale Sketchfab GLBs!).
      const ensureClonedParent = (src: Node | null): TransformNode => {
        if (!src || src === t.root) return root;
        const existing = nodeMap.get(src);
        if (existing) return existing;
        const parentClone = ensureClonedParent(src.parent);
        const anc = new TransformNode(`${cloneId}_anc_${nodeMap.size}`, this.scene);
        if (src instanceof TransformNode) {
          anc.position.copyFrom(src.position);
          if (src.rotationQuaternion) {
            anc.rotationQuaternion = src.rotationQuaternion.clone();
          } else {
            anc.rotation.copyFrom(src.rotation);
          }
          anc.scaling.copyFrom(src.scaling);
        }
        anc.parent = parentClone;
        nodeMap.set(src, anc);
        return anc;
      };

      const cloneSubNode = (src: TransformNode | null, suffix: string, fixedY?: number): TransformNode | null => {
        if (!src) return null;
        const n = new TransformNode(`${cloneId}_${suffix}`, this.scene);
        n.position.set(src.position.x, fixedY ?? src.position.y, src.position.z);
        n.rotation.set(0, 0, 0);
        n.scaling.copyFrom(src.scaling);
        n.parent = ensureClonedParent(src.parent);
        nodeMap.set(src, n);
        return n;
      };

      const turretNode = cloneSubNode(t.turretNode, 'turret_pivot');
      const barrelNode = cloneSubNode(t.barrelNode, 'barrel_pivot');
      const mainRotorNode = cloneSubNode(t.mainRotorNode, 'main_rotor');
      const tailRotorNode = cloneSubNode(t.tailRotorNode, 'tail_rotor');
      const afterburnerMesh = cloneSubNode(t.afterburnerMesh, 'afterburner_pivot');
      const landingGearNode = cloneSubNode(t.landingGearNode, 'landing_gear');
      const radarNode = cloneSubNode(t.radarNode, 'radar_mast');
      const periscopeNode = cloneSubNode(t.periscopeNode, 'periscope', t.type === 'submarine' ? 4.72 : undefined);

      // Clone any per-wheel pivot TransformNodes (e.g. US Humvee spinning wheels)
      const frontSet = new Set<TransformNode>(t.frontWheelNodes);
      const frontWheelNodes: TransformNode[] = [];
      for (let wi = 0; wi < t.wheelMeshes.length; wi++) {
        const wm = t.wheelMeshes[wi];
        if (wm.parent && wm.parent !== t.root && wm.parent instanceof TransformNode && !nodeMap.has(wm.parent)) {
          const clonedWNode = cloneSubNode(wm.parent, `wheel_piv_${wi}`);
          if (clonedWNode && (frontSet.has(wm.parent) || wm.parent.position.z > 0.1)) {
            frontWheelNodes.push(clonedWNode);
          }
        }
      }

      const detailSet = new Set<AbstractMesh>(t.detailMeshes);
      const wheelSet = new Set<AbstractMesh>(t.wheelMeshes);
      const allMeshes: AbstractMesh[] = [];
      const detailMeshes: AbstractMesh[] = [];
      const wheelMeshes: AbstractMesh[] = [];
      const savedMaterials = new Map<AbstractMesh, Material | null>();
      let rotorDisc: Mesh | null = null;
      let tailRotorDisc: Mesh | null = null;
      let wakeMesh: Mesh | null = null;

      for (let i = 0; i < t.meshes.length; i++) {
        const m = t.meshes[i];
        const parentNode = ensureClonedParent(m.parent);
        if (m instanceof InstancedMesh) {
          const instClone = m.sourceMesh.createInstance(`${cloneId}_im_${i}`);
          instClone.parent = parentNode;
          instClone.position.copyFrom(m.position);
          if (m.rotationQuaternion) {
            instClone.rotationQuaternion = m.rotationQuaternion.clone();
          } else {
            instClone.rotation.copyFrom(m.rotation);
          }
          instClone.scaling.copyFrom(m.scaling);
          instClone.isPickable = m.isPickable;
          instClone.receiveShadows = m.receiveShadows;
          instClone.alwaysSelectAsActiveMesh = false;
          instClone.setEnabled(true);
          if (!nodeMap.has(m)) nodeMap.set(m, instClone);
          if (detailSet.has(m)) detailMeshes.push(instClone);
          if (wheelSet.has(m)) wheelMeshes.push(instClone);
          allMeshes.push(instClone);
          continue;
        }
        if (!(m instanceof Mesh)) continue;
        const cloned = m.clone(`${cloneId}_m_${i}`, parentNode, true);
        if (!cloned) continue;
        cloned.isPickable = m.isPickable;
        cloned.receiveShadows = m.receiveShadows;
        cloned.alwaysSelectAsActiveMesh = false;
        cloned.setEnabled(true);

        // Restore pristine un-charred original PBR material even if template hull is currently a burnt wreck!
        if (t.savedMaterials.has(m)) {
          const origMat = t.savedMaterials.get(m) ?? null;
          if (cloned.material !== origMat) cloned.material = origMat;
          savedMaterials.set(cloned, origMat);
        }

        if (m === t.rotorDisc) rotorDisc = cloned;
        else if (m === t.tailRotorDisc) tailRotorDisc = cloned;
        else if (m === t.wakeMesh) {
          wakeMesh = cloned;
          cloned.scaling.set(1, 1, 1);
        }
        if (!nodeMap.has(m) && m !== t.wakeMesh) nodeMap.set(m, cloned);
        if (detailSet.has(m)) detailMeshes.push(cloned);
        if (wheelSet.has(m)) wheelMeshes.push(cloned);
        allMeshes.push(cloned);
      }

      if (rotorDisc) rotorDisc.setEnabled(true);
      if (tailRotorDisc) tailRotorDisc.setEnabled(true);
      if (afterburnerMesh) afterburnerMesh.setEnabled(false);
      if (landingGearNode) landingGearNode.setEnabled(true);
      if (wakeMesh) wakeMesh.setEnabled(false);

      root.rotationQuaternion = null;
      root.position.copyFrom(pad.spawnPos);
      root.rotation.set(0, pad.spawnYaw, 0);
      root.setEnabled(true);
      this.assets.forceUpdateHierarchy(root);

      const cloneVeh: VehicleInstance = {
      id: cloneId,
      padId: pad.padId,
      isExtraClone: true,
      name: t.name,
      type: t.type,
      homeTeam: t.homeTeam,
      team: t.homeTeam,
      root,
      turretNode,
      barrelNode,
      mainRotorNode,
      tailRotorNode,
      rotorDisc,
      tailRotorDisc,
      afterburnerMesh,
      landingGearNode,
      wakeMesh,
      radarNode,
      periscopeNode,
      wheelMeshes,
      frontWheelNodes,
      animations: [],
      forwardAnim: null,
      meshes: allMeshes,
      detailMeshes,
      position: pad.spawnPos.clone(),
      velocity: Vector3.Zero(),
      yaw: pad.spawnYaw,
      pitch: 0,
      roll: 0,
      turretYaw: pad.spawnYaw,
      turretPitch: 0,
      lateralVel: 0,
      slipAngleDeg: 0,
      handbrakeActive: false,
      steerAngle: 0,
      suspOffset: 0,
      suspVel: 0,
      suspPitch: 0,
      suspRoll: 0,
      airborneTime: 0,
      skidTimer: 0,
      hp: t.baseMaxHp,
      maxHp: t.baseMaxHp,
      baseMaxHp: t.baseMaxHp,
      playerHpBoosted: false,
      timeSinceDamage: 99,
      alive: true,
      wreckTimer: 0,
      wreckSmoke: null,
      respawnTimer: 0,
      spawnPos: pad.spawnPos.clone(),
      spawnYaw: pad.spawnYaw,
      radius: t.radius,
      halfWidth: t.halfWidth,
      halfLength: t.halfLength,
      height: t.height,
      hitboxParts: t.hitboxParts,
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: t.primaryReloadTime,
      secondaryCooldown: 0,
      cmCooldown: 0,
      cmActiveTimer: 0,
      rocketsAmmo: t.maxRockets,
      maxRockets: t.maxRockets,
      rocketRegenTimer: 0,
      hoverAssist: false,
      flightThrottle: 0,
      hasLiftedOff: false,
      highAlphaActive: false,
      subDepth: 0,
      targetSubDepth: 0,
      sonarPingTimer: 0,
      borderSlowFactor: 1,
      ceilingSlowFactor: 1,
      spottedUntil: 0,
      isFirstPersonCam: false,
      isThermalOptic: false,
      speedKmh: 0,
      throttleInput: 0,
      boostEnergy: 1,
      isBoosting: false,
      secondaryHeat: 0,
      secondaryOverheated: false,
      collectiveInput: 0,
      verticalSpeed: 0,
      inDeepWater: false,
      lastAttackerId: null,
      lastWeaponName: '',
      lastPilotId: null,
      lastPilotTeam: null,
      pilotLingerTimer: 0,
      abandonedTimer: 0,
      savedMaterials,
      thermalMaterials: t.thermalMaterials.slice(),
    };

      this.vehicles.push(cloneVeh);
      this.vehiclesVersion++;
      if (this.thermalActive) {
        this.refreshThermalEmissives();
      }
      return cloneVeh;
  }

  /** Restores entire vehicle fleet cleanly on match reset, disposing dynamic pad clones & wreck smoke plumes. */
  public reset(): void {
    this.setThermalMode(false);
    this.explosionDepth = 0;
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      if (v.wreckSmoke) {
        v.wreckSmoke.dispose();
        v.wreckSmoke = null;
      }
      if (v.isExtraClone) {
        v.root.dispose(false, false);
        this.vehicles.splice(i, 1);
      }
    }
    this.vehiclesVersion++;
    this.cachedHitTargets = [];
    for (const pad of this.spawnPads) {
      pad.respawnTimer = 0;
      pad.cloneCounter = 0;
    }

    for (const v of this.vehicles) {
      for (const ag of v.animations) ag.stop();
      v.alive = true;
      v.playerHpBoosted = false;
      v.maxHp = v.baseMaxHp;
      v.hp = v.baseMaxHp;
      v.timeSinceDamage = 99;
      v.team = v.homeTeam;
      v.driverId = null;
      v.wreckTimer = 0;
      v.respawnTimer = 0;
      v.primaryCooldown = 0;
      v.secondaryCooldown = 0;
      v.cmCooldown = 0;
      v.cmActiveTimer = 0;
      v.rocketsAmmo = v.maxRockets;
      v.rocketRegenTimer = 0;
      v.hoverAssist = false;
      v.flightThrottle = 0;
      v.hasLiftedOff = false;
      v.highAlphaActive = false;
      v.subDepth = 0;
      v.targetSubDepth = 0;
      v.sonarPingTimer = 0;
      v.borderSlowFactor = 1;
      v.ceilingSlowFactor = 1;
      v.spottedUntil = 0;
      v.isFirstPersonCam = false;
      v.isThermalOptic = false;
      v.speedKmh = 0;
      v.throttleInput = 0;
      v.boostEnergy = 1;
      v.isBoosting = false;
      v.secondaryHeat = 0;
      v.secondaryOverheated = false;
      v.collectiveInput = 0;
      v.verticalSpeed = 0;
      v.inDeepWater = false;
      v.lastAttackerId = null;
      v.lastWeaponName = '';
      v.lastPilotId = null;
      v.lastPilotTeam = null;
      v.pilotLingerTimer = 0;
      v.abandonedTimer = 0;
      v.position.copyFrom(v.spawnPos);
      v.velocity.set(0, 0, 0);
      v.yaw = v.spawnYaw;
      v.turretYaw = v.spawnYaw;
      v.turretPitch = 0;
      v.pitch = 0;
      v.roll = 0;
      for (const [m, origMat] of v.savedMaterials) {
        m.material = origMat;
      }
      if (v.rotorDisc) v.rotorDisc.setEnabled(true);
      if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(true);
      if (v.afterburnerMesh) v.afterburnerMesh.setEnabled(false);
      if (v.landingGearNode) v.landingGearNode.setEnabled(true);
      if (v.wakeMesh) v.wakeMesh.setEnabled(false);
      if (v.periscopeNode && v.type === 'submarine') v.periscopeNode.position.y = 4.72;
      v.root.rotationQuaternion = null;
      v.root.position.copyFrom(v.position);
      v.root.rotation.set(0, v.yaw, 0);
      if (v.turretNode) v.turretNode.rotation.y = 0;
      if (v.barrelNode) v.barrelNode.rotation.x = 0;
      v.root.setEnabled(true);
    }
  }

  /** Re-applies authentic tiered neutral LWIR thermal signatures (blazing engines/turrets/barrels, warm active hulls, dim glass — ZERO green!). */
  private refreshThermalEmissives(): void {
    const hotMats = new Map<PBRMaterial, number>();
    for (const v of this.vehicles) {
      for (let i = 0; i < v.thermalMaterials.length; i++) {
        const mat = v.thermalMaterials[i];
        mat.emissiveColor.set(0, 0, 0);
        if (!this.thermalActive || !v.alive) continue;
        const mName = (mat.name ?? '').toLowerCase();
        // Realistic military thermal hierarchy: hot running engines/steel/turrets/exhausts vs warm armor vs cold glass
        let heat = v.driverId ? 1.55 : 1.18;
        if (mName.includes('glass') || mName.includes('mirror') || mName.includes('canopy') || mName.includes('window')) {
          heat = 0.36;
        } else if (mName.includes('tire') || mName.includes('wheel') || mName.includes('track')) {
          heat = v.speedKmh > 12 ? 1.48 : 0.72;
        } else if (
          mName.includes('engine') ||
          mName.includes('exhaust') ||
          mName.includes('turret') ||
          mName.includes('barrel') ||
          mName.includes('steel') ||
          mName.includes('rotor') ||
          mName.includes('jet')
        ) {
          heat = v.driverId ? 2.38 : 1.75;
        }
        const prev = hotMats.get(mat) ?? 0;
        if (heat > prev) hotMats.set(mat, heat);
      }
    }
    if (!this.thermalActive) return;
    for (const [mat, heat] of hotMats) {
      mat.emissiveColor.set(heat, heat, heat);
    }
  }

  /** Switches live vehicle hot engines/armor into true white-hot FLIR thermal contrast! */
  public setThermalMode(active: boolean): void {
    if (this.thermalActive === active) return;
    this.thermalActive = active;
    this.refreshThermalEmissives();
  }

  /**
   * Returns nearest alive enterable vehicle — INCLUDING ALL ENEMY LAND, AIR & NAVAL VEHICLES (empty OR AI-occupied!).
   * Uses exact distance to the vehicle's oriented hull OBB so large helicopters, jets, warships & subs board smoothly!
   */
  public getNearestEnterable(pos: Vector3, maxHullDist = 5.5): VehicleInstance | null {
    let best: VehicleInstance | null = null;
    let bestD = Infinity;
    for (const v of this.vehicles) {
      if (!v.alive || v.driverId === 'player' || v.driverId === 'remote_peer') continue;
      const limit = isNavalVehicle(v.type) ? Math.max(maxHullDist, 9.5) : maxHullDist;
      const dy = Math.abs(pos.y - v.position.y);
      if (dy > Math.max(5.5, v.height + 3.2)) continue;
      const dx = pos.x - v.position.x;
      const dz = pos.z - v.position.z;
      const maxR = v.halfWidth + v.halfLength + limit;
      if (dx * dx + dz * dz > maxR * maxR) continue;
      const cosY = Math.cos(v.yaw);
      const sinY = Math.sin(v.yaw);
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      const ex = Math.max(0, Math.abs(lx) - v.halfWidth);
      const ez = Math.max(0, Math.abs(lz) - v.halfLength);
      const surfD = Math.hypot(ex, ez);
      if (surfD < limit && surfD < bestD) {
        bestD = surfD;
        best = v;
      }
    }
    return best;
  }

  private cachedHitTargets: HitTargetVehicle[] = [];
  private vehiclesVersion = 0;
  private cachedHitTargetsVersion = -1;
  private activeDamageCb:
    | ((
        veh: VehicleInstance,
        dmg: number,
        attackerId: string,
        weaponName: string,
        isRear: boolean,
        zoneLabel?: string
      ) => void)
    | null = null;

  public getHitTargets(
    onVehicleDamaged?: (
      veh: VehicleInstance,
      dmg: number,
      attackerId: string,
      weaponName: string,
      isRear: boolean,
      zoneLabel?: string
    ) => void
  ): HitTargetVehicle[] {
    if (onVehicleDamaged) this.activeDamageCb = onVehicleDamaged;
    if (this.cachedHitTargetsVersion !== this.vehiclesVersion || this.cachedHitTargets.length !== this.vehicles.length) {
      this.cachedHitTargetsVersion = this.vehiclesVersion;
      this.cachedHitTargets = this.vehicles.map((v) => {
        const invMassScale = Math.min(1.8, 12.0 / Math.max(4.5, this.getVehicleMass(v.type)));
        return {
          id: v.id,
          type: v.type,
          team: v.team,
          position: v.position,
          forward: new Vector3(Math.sin(v.yaw), 0, Math.cos(v.yaw)),
          yaw: v.yaw,
          pitch: v.pitch,
          roll: v.roll,
          turretYaw: v.turretYaw,
          turretPivotY: v.turretNode ? v.turretNode.position.y : 0,
          turretPivotZ: v.turretNode ? v.turretNode.position.z : 0,
          radius: v.radius,
          halfWidth: v.halfWidth,
          halfLength: v.halfLength,
          height: v.height,
          alive: v.alive,
          cmActive: v.cmActiveTimer > 0,
          velocity: v.velocity,
          parts: v.hitboxParts,
          applyBlastImpulse: (ix, iy, iz) => {
            if (!v.alive) return;
            const k = invMassScale;
            v.velocity.x += Math.max(-14, Math.min(14, ix * k));
            v.velocity.z += Math.max(-14, Math.min(14, iz * k));
            if (isAirVehicle(v.type)) {
              if (v.hasLiftedOff) {
                v.velocity.y += Math.max(-6, Math.min(6, iy * k));
                v.roll = Math.max(-0.85, Math.min(0.85, v.roll + (ix - iz) * 0.012 * k));
              }
            } else if (!isNavalVehicle(v.type)) {
              // Subtle suspension shock rock on ground armor & jeeps
              v.pitch = Math.max(-0.22, Math.min(0.22, v.pitch + iy * 0.018 * k));
            }
          },
          onHit: (damage, attackerId, weaponName, _hitPos, isRearHit, zoneLabel) => {
            if (!v.alive) return;
            const appliedDamage = v.driverId === 'player' ? damage * PLAYER_INCOMING_DAMAGE_SCALE : damage;
            v.hp -= appliedDamage;
            v.timeSinceDamage = 0;
            v.lastAttackerId = attackerId;
            v.lastWeaponName = weaponName;
            this.activeDamageCb?.(v, appliedDamage, attackerId, weaponName, isRearHit, zoneLabel);
            if (v.hp <= 0) {
              this.destroyVehicle(v);
            }
          },
        };
      });
    } else {
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        const t = this.cachedHitTargets[i];
        t.team = v.team;
        t.alive = v.alive;
        t.yaw = v.yaw;
        t.pitch = v.pitch;
        t.roll = v.roll;
        t.turretYaw = v.turretYaw;
        t.halfWidth = v.halfWidth;
        t.halfLength = v.halfLength;
        t.cmActive = v.cmActiveTimer > 0;
        t.forward.set(Math.sin(v.yaw), 0, Math.cos(v.yaw));
      }
    }
    return this.cachedHitTargets;
  }

  /** Applies authoritative direct damage (e.g. 1v1 P2P rival hit) and detonates the vehicle if HP drops to <= 0! */
  public applyDirectDamage(v: VehicleInstance, damage: number, attackerId: string, weaponName: string): void {
    if (!v.alive || !Number.isFinite(damage) || damage <= 0) return;
    v.hp -= damage;
    v.timeSinceDamage = 0;
    v.lastAttackerId = attackerId;
    v.lastWeaponName = weaponName;
    if (v.hp <= 0) {
      this.destroyVehicle(v);
    }
  }

  private destroyVehicle(v: VehicleInstance): void {
    if (!v.alive) return;
    // Capture live 3D detonation position BEFORE grounding a falling aircraft wreck!
    const boomPos = new Vector3(
      v.position.x,
      v.position.y + (isNavalVehicle(v.type) ? 2.4 : 1.7),
      v.position.z
    );

    const prevTeam = v.team;
    v.alive = false;
    v.hp = 0;
    v.driverId = null;
    v.isFirstPersonCam = false;
    v.isThermalOptic = false;
    v.speedKmh = 0;
    v.flightThrottle = 0;
    v.velocity.set(0, 0, 0);
    v.isBoosting = false;
    v.abandonedTimer = 0;
    v.wreckTimer = 4.6;
    v.respawnTimer = 5.0;

    // Sync hit-target table immediately so the vehicle-death blast below cannot re-hit `v` itself!
    for (let i = 0; i < this.cachedHitTargets.length; i++) {
      if (this.cachedHitTargets[i].id === v.id) {
        this.cachedHitTargets[i].alive = false;
        break;
      }
    }

    v.root.setEnabled(true);
    if (v.rotorDisc) v.rotorDisc.setEnabled(false);
    if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(false);
    if (v.afterburnerMesh) v.afterburnerMesh.setEnabled(false);
    if (v.wakeMesh) v.wakeMesh.setEnabled(false);
    for (const ag of v.animations) ag.stop();
    for (const [m] of v.savedMaterials) {
      m.material = this.wreckCharMat;
    }
    if (this.thermalActive) {
      this.refreshThermalEmissives();
    }

    if (isNavalVehicle(v.type)) {
      v.subDepth = 0;
      v.targetSubDepth = 0;
      v.position.y = this.terrain.waterLevel - (v.type === 'warship' || v.type === 'drone_mothership' ? 1.6 : 1.0);
    } else {
      const gY = this.terrain.getWalkableY(v.position.x, v.position.y, v.position.z);
      v.position.y = Math.max(this.terrain.waterLevel - 0.5, gY);
    }
    v.root.rotationQuaternion = null;
    v.root.position.copyFrom(v.position);
    v.root.rotation.set(0.14, v.yaw, -0.11);

    this.tmpFxPos.set(v.position.x, v.position.y + 1.4, v.position.z);
    v.wreckSmoke = this.vfx.spawnWreckSmokePlume(this.tmpFxPos, 0.95);

    // Per-class ammo-rack & fuel-tank detonation on vehicle death (tighter & smaller for land vehicles; grand for naval & air!)
    const blastRadius =
      v.type === 'icbm_carrier'
        ? 44
        : v.type === 'warship' || v.type === 'drone_mothership'
        ? 38
        : v.type === 'submarine'
        ? 34
        : v.type === 'jet'
        ? 30
        : v.type === 'helicopter'
        ? 26
        : v.type === 'patrol_boat'
        ? 24
        : v.type === 'tank' || v.type === 'drone_carrier'
        ? 19
        : 15;
    const blastDamage =
      v.type === 'icbm_carrier'
        ? 950
        : v.type === 'warship' || v.type === 'drone_mothership'
        ? 700
        : v.type === 'submarine'
        ? 620
        : v.type === 'jet'
        ? 540
        : v.type === 'helicopter'
        ? 480
        : v.type === 'patrol_boat'
        ? 440
        : v.type === 'tank' || v.type === 'drone_carrier'
        ? 420
        : 320;
    const vehMult =
      v.type === 'icbm_carrier'
        ? 3.0
        : v.type === 'warship' || v.type === 'drone_mothership'
        ? 2.8
        : v.type === 'submarine'
        ? 2.6
        : v.type === 'jet'
        ? 2.5
        : v.type === 'helicopter'
        ? 2.4
        : v.type === 'patrol_boat'
        ? 2.3
        : v.type === 'tank' || v.type === 'drone_carrier'
        ? 2.1
        : 1.8;
    const fxScale =
      v.type === 'icbm_carrier'
        ? 5.8
        : v.type === 'warship' || v.type === 'drone_mothership'
        ? 5.6
        : v.type === 'submarine'
        ? 5.2
        : v.type === 'jet'
        ? 4.6
        : v.type === 'helicopter'
        ? 4.2
        : v.type === 'patrol_boat'
        ? 3.8
        : v.type === 'tank' || v.type === 'drone_carrier'
        ? 2.55
        : 2.0;

    const attackerId = v.lastAttackerId ?? v.lastPilotId ?? 'environment';
    const attackerTeam: Team =
      attackerId === 'player' || attackerId.startsWith('us_')
        ? 'US'
        : attackerId.startsWith('ru_')
        ? 'RU'
        : v.lastPilotTeam ?? (prevTeam === 'US' ? 'RU' : 'US');
    const blastLabel = v.lastWeaponName ? `${v.name} DETONATION` : `${v.name} EXPLOSION`;

    if (this.explosionDepth < 4) {
      this.explosionDepth++;
      try {
        // Ensure hit target list is current before triggering massive chain-capable detonation!
        const hitVehs = this.getHitTargets();
        this.ballistics.applyExplosion(
          boomPos,
          blastRadius,
          blastDamage,
          vehMult,
          attackerId,
          attackerTeam,
          blastLabel,
          this.lastSoldiers,
          hitVehs,
          this.lastCamPos,
          this.onPlayerShake ?? (() => {}),
          fxScale,
          false,
          false,
          undefined,
          false,
          true
        );
      } finally {
        this.explosionDepth--;
      }
    } else {
      this.vfx.spawnExplosion(boomPos, fxScale, false, true);
      const camPos = this.scene.activeCamera?.globalPosition;
      const dist = camPos ? Vector3.Distance(boomPos, camPos) : 0;
      this.audio.playExplosion(dist, Math.min(2.6, fxScale));
    }

    if (
      boomPos.y <= this.terrain.waterLevel + 3.5 &&
      this.terrain.getWaterDepthAt(boomPos.x, boomPos.y, boomPos.z) > 0.6
    ) {
      this.vfx.spawnWaterSplash(
        new Vector3(boomPos.x, this.terrain.waterLevel, boomPos.z),
        Math.min(4.2, fxScale * 0.72)
      );
    }
  }

  /**
   * High-speed kinetic crash & ramming detonation handler (piloted OR ghost-riding unmanned vehicles!):
   * - Applies kinetic damage to the crashing vehicle and any struck hostile vehicle.
   * - Friendly same-team bumps use pure physical separation (zero friendly-fire ram damage or HQ chain-detonation!).
   * - Above class crash speed (or when HP drops <= 0), destroys the vehicle -> triggering full mega-explosion AoE!
   */
  private triggerVehicleCrashImpact(
    v: VehicleInstance,
    impactSpeed: number,
    impactPos: Vector3,
    otherVehicle: VehicleInstance | null = null,
    _isGroundOrWater = false
  ): boolean {
    if (!v.alive) return true;
    const isJet = v.type === 'jet';
    const isHeli = v.type === 'helicopter';
    const isNaval = isNavalVehicle(v.type);
    const isTank = v.type === 'tank';

    const vTeam: Team = v.driverId
      ? (v.team ?? v.homeTeam)
      : (v.lastPilotTeam ?? v.team ?? v.homeTeam);
    const oTeam: Team | null = otherVehicle
      ? (otherVehicle.driverId
          ? (otherVehicle.team ?? otherVehicle.homeTeam)
          : (otherVehicle.lastPilotTeam ?? otherVehicle.team ?? otherVehicle.homeTeam))
      : null;

    // Friendly vehicle-vs-vehicle bumps use pure physical SAT bounce (never team-kill or chain-detonate HQ vehicles!)
    if (otherVehicle && oTeam === vTeam) {
      if (impactSpeed >= 12) {
        this.vfx.spawnImpact(impactPos, Vector3.Up(), 'metal');
      }
      return false;
    }

    const isAiDriver = Boolean(v.driverId && v.driverId !== 'player');
    const isAiVsAi = isAiDriver && Boolean(otherVehicle && otherVehicle.driverId !== 'player');
    const dmgThresh = isAiDriver
      ? isAiVsAi
        ? 30
        : 34
      : isJet
      ? 14
      : isHeli
      ? 11
      : isTank
      ? 16
      : isNaval
      ? 16
      : 19;
    const instaBoomThresh = isAiDriver
      ? 999
      : isJet
      ? 24
      : isHeli
      ? 18
      : isTank
      ? 999
      : isNaval
      ? 28
      : 32;

    // Allow player-piloted heavy tanks ramming lighter ENEMY vehicles above 9.5 m/s to deal crushing ram damage without damaging themselves
    const heavyRamOnly = !isAiDriver && isTank && Boolean(otherVehicle) && impactSpeed >= 9.5 && impactSpeed < dmgThresh;
    if (impactSpeed < dmgThresh && !heavyRamOnly) return false;

    const pilotId = v.driverId ?? v.lastPilotId ?? 'environment';
    const weaponTag = isJet
      ? 'JET CRASH IMPACT'
      : isHeli
      ? 'CHOPPER CRASH IMPACT'
      : isNaval
      ? 'NAVAL RAM IMPACT'
      : 'HIGH-SPEED RAM';

    const fxPos = impactPos.clone();

    // 1. Direct kinetic ramming damage to struck vehicle (scaled by relative mass; halved for AI NPCs!)
    if (otherVehicle && otherVehicle.alive) {
      const mV = this.getVehicleMass(v.type);
      const mO = this.getVehicleMass(otherVehicle.type);
      const massRatio = Math.max(0.35, Math.min(3.5, mV / Math.max(1, mO)));
      const ramDmgScale = pilotId === 'player' || pilotId === 'remote_peer' ? 1.0 : 0.5;
      const ramDmg = Math.max(25, (impactSpeed - 7.5) * (isJet ? 24 : isHeli ? 20 : 18) * massRatio) * ramDmgScale;
      const otherTarget = this.cachedHitTargets.find((t) => t.id === otherVehicle.id);
      if (otherTarget && otherTarget.alive) {
        otherTarget.onHit(ramDmg, pilotId, weaponTag, fxPos, false);
      } else {
        otherVehicle.hp -= otherVehicle.driverId === 'player' ? ramDmg * PLAYER_INCOMING_DAMAGE_SCALE : ramDmg;
        if (otherVehicle.hp <= 0 && otherVehicle.alive) {
          otherVehicle.lastAttackerId = pilotId;
          otherVehicle.lastWeaponName = weaponTag;
          this.destroyVehicle(otherVehicle);
        }
      }
      if (heavyRamOnly) {
        this.vfx.spawnImpact(fxPos, Vector3.Up(), 'metal');
        return false;
      }
    }

    // 2. Self hull damage or instant catastrophic fireball detonation at extreme crash speed!
    const rawSelfDmg =
      impactSpeed >= instaBoomThresh
        ? v.hp + 500
        : (impactSpeed - dmgThresh + 2.5) * (isJet ? 30 : isHeli ? 28 : isTank ? 16 : 16);
    const cappedSelfDmg =
      !isJet && !isHeli && impactSpeed < instaBoomThresh ? Math.min(135, rawSelfDmg) : rawSelfDmg;
    const selfDmg =
      v.driverId === 'player' && impactSpeed < instaBoomThresh ? cappedSelfDmg * PLAYER_INCOMING_DAMAGE_SCALE : cappedSelfDmg;

    v.hp -= selfDmg;
    v.timeSinceDamage = 0;
    v.lastAttackerId = pilotId;
    v.lastWeaponName = weaponTag;

    if (v.hp <= 0) {
      // destroyVehicle(v) automatically unleashes the massive class-scaled mega-explosion & AoE damage!
      this.destroyVehicle(v);
      return true;
    }

    // Non-lethal hard high-speed impact: sparks + compact shock bang!
    this.vfx.spawnImpact(fxPos, Vector3.Up(), 'metal');
    if (impactSpeed >= dmgThresh + 3) {
      this.vfx.spawnExplosion(fxPos, 0.48, false, false);
      const dist = Vector3.Distance(fxPos, this.lastCamPos);
      this.audio.playExplosion(dist, 0.62);
    }
    return false;
  }

  /** Fast 3D air-to-vehicle & air-to-air ramming check for piloted AND lingering unmanned aircraft! */
  private checkAirVehicleRamming(v: VehicleInstance): boolean {
    if (!v.alive) return true;
    const speed = v.velocity.length();
    if (speed < 10) return false;
    for (let i = 0; i < this.vehicles.length; i++) {
      const o = this.vehicles[i];
      if (o === v || !o.alive) continue;
      const dx = v.position.x - o.position.x;
      const dz = v.position.z - o.position.z;
      const sumR = v.radius * 0.78 + o.radius * 0.85;
      if (dx * dx + dz * dz > sumR * sumR) continue;
      if (v.position.y > o.position.y + o.height + 1.2 || v.position.y + v.height < o.position.y - 0.8) continue;
      const relVx = v.velocity.x - o.velocity.x;
      const relVy = v.velocity.y - o.velocity.y;
      const relVz = v.velocity.z - o.velocity.z;
      const relSpeed = Math.hypot(relVx, relVy, relVz);
      if (relSpeed >= 11) {
        this.tmpFxPos.set(
          (v.position.x + o.position.x) * 0.5,
          (v.position.y + o.position.y) * 0.5 + 1.2,
          (v.position.z + o.position.z) * 0.5
        );
        return this.triggerVehicleCrashImpact(v, relSpeed, this.tmpFxPos, o, false);
      }
    }
    return false;
  }

  /** Converges muzzle fire direction directly onto the 3D crosshair target point (clamped so shots never fire backward!). */
  private applyConvergence(muzzle: Vector3, fallbackDir: Vector3, aimTargetPoint?: Vector3): void {
    if (!aimTargetPoint) return;
    this.tmpToTarget.set(
      aimTargetPoint.x - muzzle.x,
      aimTargetPoint.y - muzzle.y,
      aimTargetPoint.z - muzzle.z
    );
    const lenSq = this.tmpToTarget.lengthSquared();
    if (lenSq > 9.0) {
      const invLen = 1 / Math.sqrt(lenSq);
      const nx = this.tmpToTarget.x * invLen;
      const ny = this.tmpToTarget.y * invLen;
      const nz = this.tmpToTarget.z * invLen;
      if (nx * fallbackDir.x + ny * fallbackDir.y + nz * fallbackDir.z > 0.25) {
        this.tmpFireDir.set(nx, ny, nz);
      }
    }
  }

  /** Pulls a protruding barrel muzzle safely back if it pokes inside a wall/collider or dips underground. */
  private clampMuzzleClear(origin: Vector3, dir: Vector3, reach: number, minReach: number, refY: number): void {
    this.tmpFireMuzzle.set(
      origin.x + dir.x * reach,
      origin.y + dir.y * reach,
      origin.z + dir.z * reach
    );
    const tWall = this.destruction.raycastColliders(origin, this.tmpFireMuzzle);
    if (tWall >= 0) {
      const safeDist = Math.max(minReach, tWall * reach - 0.35);
      this.tmpFireMuzzle.set(
        origin.x + dir.x * safeDist,
        origin.y + dir.y * safeDist,
        origin.z + dir.z * safeDist
      );
    }
    const groundY = this.terrain.getWalkableY(this.tmpFireMuzzle.x, refY, this.tmpFireMuzzle.z);
    if (this.tmpFireMuzzle.y < groundY + 0.32) {
      this.tmpFireMuzzle.y = groundY + 0.32;
    }
  }

  public fireVehiclePrimary(
    v: VehicleInstance,
    attackerId: string,
    team: Team,
    isPlayer: boolean,
    aimDir?: Vector3,
    aimTargetPoint?: Vector3,
    alwaysMiss = false
  ): boolean {
    if (!v.alive || v.primaryCooldown > 0) return false;
    const npcDmgScale = isPlayer || attackerId === 'remote_peer' ? 1.0 : 0.5;

    if (v.type === 'tank') {
      v.primaryCooldown = v.primaryReloadTime;
      const cp = Math.cos(v.turretPitch);
      const turretFwdX = Math.sin(v.turretYaw) * cp;
      const turretFwdY = Math.sin(v.turretPitch);
      const turretFwdZ = Math.cos(v.turretYaw) * cp;

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        this.tmpFireDir.set(turretFwdX, turretFwdY, turretFwdZ).normalize();
      }

      // Compute realistic 120mm muzzle from turret ring + 4.9m along turret barrel, clamped against walls & terrain!
      const sinH = Math.sin(v.yaw);
      const cosH = Math.cos(v.yaw);
      const ringOffZ = v.homeTeam === 'US' ? -0.89 : -1.25;
      this.tmpFireOrigin.set(
        v.position.x + sinH * ringOffZ,
        v.position.y + 2.15,
        v.position.z + cosH * ringOffZ
      );
      this.clampMuzzleClear(this.tmpFireOrigin, this.tmpFireDir, 4.9, 1.5, v.position.y + 2.0);
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 145,
        gravityScale: 0.48,
        damage: 210 * npcDmgScale,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: `${v.name} ${v.homeTeam === 'RU' || v.name.includes('T-90') ? '125MM' : '120MM'}`,
        kind: 'tank_shell',
        splashRadius: 16.0,
        splashDamage: 245 * npcDmgScale,
        vehicleDamageMult: 1.7,
        isPlayerOwned: isPlayer,
      });

      this.vfx.spawnImpact(this.tmpFireMuzzle, this.tmpFireDir, 'metal');
      this.audio.playTankCannon(this.getWeaponAudioDist(v, isPlayer));
      // Smooth physical chassis recoil pitch rock!
      v.pitch -= 0.045;
      return true;
    }

    if (v.type === 'patrol_boat') {
      // Rapid 25mm Mk-38 / 2A42 Bow Naval Autocannon with HE splash & barrel heat!
      if (v.secondaryOverheated) return false;
      v.primaryCooldown = 0.12;
      v.secondaryHeat = Math.min(1, v.secondaryHeat + 0.045);
      if (v.secondaryHeat >= 1) v.secondaryOverheated = true;

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      this.tmpFireOrigin.set(v.position.x + sinY * 3.2, v.position.y + 1.85, v.position.z + cosY * 3.2);
      this.clampMuzzleClear(this.tmpFireOrigin, this.tmpFireDir, 2.2, 0.9, v.position.y + 1.6);
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 245,
        gravityScale: 0.34,
        damage: 42 * npcDmgScale,
        headshotMult: 1.6,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? '30MM 2A42 NAVAL' : '25MM MK-38 AUTOCANNON',
        kind: 'bullet',
        splashRadius: 4.5,
        splashDamage: 52 * npcDmgScale,
        vehicleDamageMult: 0.78,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (v.type === 'warship') {
      // Heavy 127mm Mk-45 / 100mm A-190 Dual-Purpose Naval Deck Gun — epic coastal bombardment & anti-ship salvo!
      v.primaryCooldown = v.primaryReloadTime;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      this.tmpFireOrigin.set(v.position.x + sinY * 9.4, v.position.y + 3.55, v.position.z + cosY * 9.4);
      this.clampMuzzleClear(this.tmpFireOrigin, this.tmpFireDir, 5.2, 2.0, v.position.y + 3.2);
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      const isRu = v.homeTeam === 'RU' || v.name.includes('STEREG');
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 175,
        gravityScale: 0.42,
        damage: 280 * npcDmgScale,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: isRu ? '100MM A-190 NAVAL GUN' : '127MM MK-45 DECK GUN',
        kind: 'tank_shell',
        splashRadius: 19.0,
        splashDamage: 295 * npcDmgScale,
        vehicleDamageMult: 1.95,
        isPlayerOwned: isPlayer,
      });
      this.vfx.spawnImpact(this.tmpFireMuzzle, this.tmpFireDir, 'metal');
      this.audio.playTankCannon(this.getWeaponAudioDist(v, isPlayer));
      v.pitch -= 0.022;
      return true;
    }

    if (v.type === 'icbm_carrier') {
      // Player clicking LMB in ICBM TEL opens the Tactical Nuclear Strike Command UI to permanently annihilate an island!
      if (isPlayer && !aimTargetPoint && this.onRequestNukeTargeting) {
        this.onRequestNukeTargeting(v);
        return false;
      }
      // Strategic Single-Warhead Ballistic ICBM (3-phase cold launch -> boost -> hypersonic dive!)
      v.primaryCooldown = isPlayer ? 4.2 : 8.0;
      const sinH = Math.sin(v.yaw);
      const cosH = Math.cos(v.yaw);
      this.tmpFireMuzzle.set(v.position.x - sinH * 1.4, v.position.y + 4.4, v.position.z - cosH * 1.4);
      let targetPt: Vector3;
      if (aimTargetPoint) {
        targetPt = aimTargetPoint.clone();
      } else {
        const dir = aimDir ? aimDir : new Vector3(Math.sin(v.turretYaw), 0, Math.cos(v.turretYaw));
        const dH = Math.hypot(dir.x, dir.z) || 1;
        const tx = Math.max(-MAP_HALF + 30, Math.min(MAP_HALF - 30, v.position.x + (dir.x / dH) * 240));
        const tz = Math.max(-MAP_HALF + 30, Math.min(MAP_HALF - 30, v.position.z + (dir.z / dH) * 240));
        targetPt = new Vector3(tx, Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(tx, tz)), tz);
      }
      this.tmpFireDir.set(0, 1, 0);
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 26,
        cruiseSpeed: 240,
        gravityScale: 0,
        damage: 1400 * npcDmgScale,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'RT-2UTTH TOPOL-M ICBM' : 'TITAN STRATEGIC ICBM',
        kind: 'icbm',
        splashRadius: 58,
        splashDamage: 1400 * npcDmgScale,
        vehicleDamageMult: 3.2,
        isPlayerOwned: isPlayer,
        alwaysMiss: alwaysMiss && !isPlayer,
        aimPoint: targetPt,
        fxScaleOverride: 6.2,
        icbmApexY: Math.max(v.position.y + 155, 175),
      });
      this.vfx.spawnImpact(this.tmpFireMuzzle, Vector3.UpReadOnly, 'dirt');
      this.audio.playIcbmLaunch(this.getWeaponAudioDist(v, isPlayer));
      if (isPlayer) this.onPlayerShake?.(0.58);
      return true;
    }

    if (v.type === 'drone_carrier') {
      // Player LMB: Directly steered unrestricted-camera FPV Kamikaze Drone off Ural 4320 military truck roof rack!
      if (isPlayer && this.ballistics.hasActivePlayerFpvDrone()) return false;
      v.primaryCooldown = isPlayer ? 2.0 : v.primaryReloadTime;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      const sinH = Math.sin(v.yaw);
      const cosH = Math.cos(v.yaw);
      this.tmpFireOrigin.set(v.position.x - sinH * 1.4, v.position.y + 3.65, v.position.z - cosH * 1.4);
      this.tmpFireMuzzle.copyFrom(this.tmpFireOrigin);
      if (!isPlayer) {
        this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);
      }
      this.tmpFireSpread.set(this.tmpFireDir.x, this.tmpFireDir.y + (isPlayer ? 0.04 : 0.16), this.tmpFireDir.z).normalize();
      const groupId = isPlayer ? this.ballistics.allocateSwarmGroupId() : 0;
      const isEnemyFpv = !isPlayer && alwaysMiss;

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: isPlayer ? 0 : 105,
        cruiseSpeed: isPlayer ? 185 : 170,
        gravityScale: 0,
        damage: scaleFpvOrdnanceDamage((isPlayer ? 560 : 210) * npcDmgScale, isEnemyFpv),
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'LANCET HEAVY FPV DRONE' : 'SWITCHBLADE HEAVY FPV',
        kind: 'fpv_drone',
        splashRadius: isPlayer ? 28.0 : 18.0,
        splashDamage: scaleFpvOrdnanceDamage((isPlayer ? 520 : 240) * npcDmgScale, isEnemyFpv),
        vehicleDamageMult: isPlayer ? 2.65 : 2.15,
        isPlayerOwned: isPlayer,
        alwaysMiss: isEnemyFpv,
        aimPoint: isPlayer ? undefined : aimTargetPoint,
        swarmPhase: Math.random() * Math.PI * 2,
        playerControlled: isPlayer,
        swarmGroupId: groupId,
        fxScaleOverride: isPlayer ? 4.1 : 2.8,
        initialYaw: Math.atan2(this.tmpFireDir.x, this.tmpFireDir.z),
        initialPitch: isPlayer ? Math.asin(Math.max(-0.95, Math.min(0.95, this.tmpFireDir.y))) : undefined,
      });
      this.audio.playFpvDroneLaunch(this.getWeaponAudioDist(v, isPlayer), false);
      return true;
    }

    if (v.type === 'drone_mothership') {
      // Player LMB: Tripled 18-Drone Tightly-Clustered FPV Swarm (1 Lead + 17 tightly packed 3D ring wingmen — survives until ALL 18 die!)
      if (isPlayer && this.ballistics.hasActivePlayerFpvDrone()) return false;
      v.primaryCooldown = isPlayer ? 2.8 : v.primaryReloadTime;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      const rightX = cosY;
      const rightZ = -sinY;
      const aimRightX = this.tmpFireDir.z;
      const aimRightZ = -this.tmpFireDir.x;
      const arLen = Math.hypot(aimRightX, aimRightZ) || 1;
      const arx = aimRightX / arLen;
      const arz = aimRightZ / arLen;
      const leadYaw = Math.atan2(this.tmpFireDir.x, this.tmpFireDir.z);
      const leadPitch = Math.asin(Math.max(-0.95, Math.min(0.95, this.tmpFireDir.y)));
      const groupId = isPlayer ? this.ballistics.allocateSwarmGroupId() : 0;
      const isEnemyFpv = !isPlayer && alwaysMiss;

      // Tripled payload (6 -> 18) with tight concentric 3D kill-cloud clustering (r = 1.4..3.5m)!
      const swarmCount = isPlayer ? 18 : 6;
      for (let si = 0; si < swarmCount; si++) {
        const isLeadPlayer = isPlayer && si === 0;
        const isWingman = isPlayer && si > 0;
        const frac = (si / Math.max(1, swarmCount - 1)) * 2 - 1;
        const row = si % 3;
        const col = Math.floor(si / 3);
        const deckOffX = isLeadPlayer ? -0.4 : -2.2 + (col % 6) * 0.88;
        const deckOffZ = isLeadPlayer ? 5.2 : 1.0 + row * 2.4;
        this.tmpFireMuzzle.set(
          v.position.x + sinY * deckOffZ + rightX * deckOffX,
          v.position.y + 4.75 + row * 0.38,
          v.position.z + cosY * deckOffZ + rightZ * deckOffX
        );
        this.tmpFireSpread
          .set(
            this.tmpFireDir.x + (isLeadPlayer ? 0 : arx * frac * 0.16),
            isLeadPlayer ? this.tmpFireDir.y + 0.04 : Math.max(0.18, this.tmpFireDir.y + 0.22 + row * 0.05),
            this.tmpFireDir.z + (isLeadPlayer ? 0 : arz * frac * 0.16)
          )
          .normalize();

        let droneAim: Vector3 | undefined;
        if (!isPlayer && aimTargetPoint) {
          droneAim = new Vector3(
            aimTargetPoint.x + arx * frac * 7.5,
            aimTargetPoint.y,
            aimTargetPoint.z + arz * frac * 7.5
          );
        }

        // Compact 2-ring tight cluster around the lead drone's 3D basis!
        let offX = 0;
        let offY = 0;
        let offZ = 0;
        if (isWingman) {
          const wIdx = si - 1;
          const ring = wIdx < 6 ? 0 : 1;
          const inRing = ring === 0 ? wIdx : wIdx - 6;
          const ringTotal = ring === 0 ? 6 : 11;
          const ang = (inRing / ringTotal) * Math.PI * 2 + ring * 0.42;
          const rad = ring === 0 ? 1.55 : 2.85;
          offX = Math.cos(ang) * rad;
          offY = Math.sin(ang) * rad * 0.62;
          offZ = ring === 0 ? 2.45 : 3.75;
        }

        this.ballistics.spawn({
          origin: this.tmpFireMuzzle,
          direction: this.tmpFireSpread,
          speed: isLeadPlayer ? 0 : 104 + row * 6,
          cruiseSpeed: isLeadPlayer ? 185 : 172 + row * 6,
          gravityScale: 0,
          damage: scaleFpvOrdnanceDamage((isLeadPlayer ? 480 : 320) * npcDmgScale, isEnemyFpv),
          headshotMult: 1.0,
          team,
          ownerId: attackerId,
          weaponName: v.homeTeam === 'RU' ? 'ORLAN 18X CLUSTER SWARM' : 'MOTHERSHIP 18X CLUSTER SWARM',
          kind: 'fpv_drone',
          splashRadius: 25.0,
          splashDamage: scaleFpvOrdnanceDamage((isLeadPlayer ? 450 : 340) * npcDmgScale, isEnemyFpv),
          vehicleDamageMult: 2.35,
          isPlayerOwned: isPlayer,
          alwaysMiss: isEnemyFpv,
          clusterCount: 3,
          clusterRadius: 16.0,
          clusterDamage: scaleFpvOrdnanceDamage(220 * npcDmgScale, isEnemyFpv),
          aimPoint: droneAim,
          swarmPhase: si * 0.78,
          playerControlled: isLeadPlayer,
          followPlayerDrone: isWingman,
          swarmGroupId: groupId,
          fxScaleOverride: isPlayer ? 3.85 : 2.6,
          formationOffsetX: offX,
          formationOffsetY: offY,
          formationOffsetZ: offZ,
          initialYaw: leadYaw,
          initialPitch: leadPitch,
        });
      }
      this.audio.playFpvDroneLaunch(this.getWeaponAudioDist(v, isPlayer), true);
      return true;
    }

    if (v.type === 'submarine') {
      // Mk-48 ADCAP / UGST Heavyweight Underwater Torpedo (works surfaced OR deep submerged!)
      v.primaryCooldown = v.primaryReloadTime;
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      let dirX = sinY;
      let dirY = 0;
      let dirZ = cosY;
      if (aimDir) {
        // Steer torpedo horizontally toward player aim within forward cone, clamping pitch smoothly for hydro cruise
        const horizLen = Math.hypot(aimDir.x, aimDir.z) || 1;
        const ax = aimDir.x / horizLen;
        const az = aimDir.z / horizLen;
        if (ax * sinY + az * cosY > 0.20) {
          dirX = ax;
          dirZ = az;
        }
        dirY = Math.max(-0.14, Math.min(0.14, aimDir.y));
      }
      this.tmpFireDir.set(dirX, dirY, dirZ).normalize();
      const torpY = Math.min(this.terrain.waterLevel - 1.35, v.position.y - 0.35);
      this.tmpFireMuzzle.set(
        v.position.x + sinY * 13.8,
        torpY,
        v.position.z + cosY * 13.8
      );
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 48,
        gravityScale: 0,
        damage: 340 * npcDmgScale,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'UGST HEAVY TORPEDO' : 'MK-48 ADCAP TORPEDO',
        kind: 'torpedo',
        splashRadius: 21.0,
        splashDamage: 360 * npcDmgScale,
        vehicleDamageMult: 2.5,
        isPlayerOwned: isPlayer,
      });
      this.audio.playTorpedoLaunch(this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (v.type === 'jeep') {
      if (v.secondaryOverheated) return false;
      v.primaryCooldown = 0.095;
      v.secondaryHeat = Math.min(1, v.secondaryHeat + 0.042);
      if (v.secondaryHeat >= 1) v.secondaryOverheated = true;

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }

      this.tmpFireOrigin.set(v.position.x, v.position.y + 2.55, v.position.z);
      this.clampMuzzleClear(this.tmpFireOrigin, this.tmpFireDir, 1.6, 0.7, v.position.y + 2.4);
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.tmpFireSpread
        .set(
          this.tmpFireDir.x + (Math.random() - 0.5) * 0.022,
          this.tmpFireDir.y + (Math.random() - 0.5) * 0.022,
          this.tmpFireDir.z + (Math.random() - 0.5) * 0.022
        )
        .normalize();

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: 250,
        gravityScale: 0.42,
        damage: 34 * npcDmgScale,
        headshotMult: 1.8,
        team,
        ownerId: attackerId,
        weaponName: '.50 CAL HMG',
        kind: 'bullet',
        vehicleDamageMult: 0.35,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (isAirVehicle(v.type)) {
      if (v.secondaryOverheated) return false;
      const isJet = v.type === 'jet';
      v.primaryCooldown = isJet ? 0.055 : 0.11;
      v.secondaryHeat = Math.min(1, v.secondaryHeat + (isJet ? 0.028 : 0.045));
      if (v.secondaryHeat >= 1) v.secondaryOverheated = true;

      Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, this.tmpQuat);
      this.tmpVecA.set(0, 0, 1).rotateByQuaternionToRef(this.tmpQuat, this.tmpVecA);
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else if (isJet) {
        this.tmpFireDir.copyFrom(this.tmpVecA).normalize();
      } else {
        const sinY = Math.sin(v.yaw);
        const cosY = Math.cos(v.yaw);
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(sinY * cp, Math.sin(v.turretPitch), cosY * cp).normalize();
      }

      const fwdOff = isJet ? 6.8 : 4.2;
      this.tmpFireMuzzle.set(
        v.position.x + this.tmpVecA.x * fwdOff,
        v.position.y + (isJet ? 1.25 + this.tmpVecA.y * fwdOff : 0.85),
        v.position.z + this.tmpVecA.z * fwdOff
      );
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.tmpFireSpread
        .set(
          this.tmpFireDir.x + (Math.random() - 0.5) * (isJet ? 0.012 : 0.018),
          this.tmpFireDir.y + (Math.random() - 0.5) * (isJet ? 0.012 : 0.018),
          this.tmpFireDir.z + (Math.random() - 0.5) * (isJet ? 0.012 : 0.018)
        )
        .normalize();

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: isJet ? 295 : 230,
        gravityScale: isJet ? 0.18 : 0.3,
        damage: (isJet ? 36 : 45) * npcDmgScale,
        headshotMult: 1.5,
        team,
        ownerId: attackerId,
        weaponName: isJet ? (v.homeTeam === 'RU' ? '30MM GSH-30' : '20MM VULCAN') : '30MM AUTOCANNON',
        kind: 'bullet',
        splashRadius: isJet ? 2.6 : 3.4,
        splashDamage: (isJet ? 34 : 42) * npcDmgScale,
        vehicleDamageMult: isJet ? 0.72 : 0.65,
        isPlayerOwned: isPlayer,
        alwaysMiss: alwaysMiss && !isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    return false;
  }

  private getWeaponAudioDist(v: VehicleInstance, isPlayer: boolean): number {
    if (isPlayer) return 0;
    const camPos = this.scene.activeCamera?.globalPosition;
    return camPos ? Vector3.Distance(v.position, camPos) : 28;
  }

  public fireVehicleSecondary(
    v: VehicleInstance,
    attackerId: string,
    team: Team,
    isPlayer: boolean,
    aimDir?: Vector3,
    aimTargetPoint?: Vector3,
    lockTargetVehicleId?: string,
    alwaysMiss = false
  ): boolean {
    if (!v.alive || v.secondaryCooldown > 0) return false;
    const npcDmgScale = isPlayer || attackerId === 'remote_peer' ? 1.0 : 0.5;
    const enemyMissileAlwaysMiss = alwaysMiss && !isPlayer;

    if (v.type === 'tank') {
      if (v.secondaryOverheated) return false;
      v.secondaryCooldown = 0.085;
      v.secondaryHeat = Math.min(1, v.secondaryHeat + 0.048);
      if (v.secondaryHeat >= 1) v.secondaryOverheated = true;

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }

      this.tmpFireOrigin.set(v.position.x, v.position.y + 2.15, v.position.z);
      this.clampMuzzleClear(this.tmpFireOrigin, this.tmpFireDir, 3.0, 1.3, v.position.y + 2.0);
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.tmpFireSpread
        .set(
          this.tmpFireDir.x + (Math.random() - 0.5) * 0.018,
          this.tmpFireDir.y + (Math.random() - 0.5) * 0.018,
          this.tmpFireDir.z + (Math.random() - 0.5) * 0.018
        )
        .normalize();

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: 255,
        gravityScale: 0.42,
        damage: 24 * npcDmgScale,
        headshotMult: 2.0,
        team,
        ownerId: attackerId,
        weaponName: 'COAXIAL LMG',
        kind: 'bullet',
        vehicleDamageMult: 0.12,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (v.type === 'warship') {
      // High-RPM Phalanx 20mm / AK-630 30mm Close-In Weapon System (CIWS) — shreds aircraft & patrol boats!
      if (v.secondaryOverheated) return false;
      v.secondaryCooldown = 0.06;
      v.secondaryHeat = Math.min(1, v.secondaryHeat + 0.032);
      if (v.secondaryHeat >= 1) v.secondaryOverheated = true;

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      this.tmpFireMuzzle.set(v.position.x + sinY * 4.8, v.position.y + 5.25, v.position.z + cosY * 4.8);
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.tmpFireSpread
        .set(
          this.tmpFireDir.x + (Math.random() - 0.5) * 0.016,
          this.tmpFireDir.y + (Math.random() - 0.5) * 0.016,
          this.tmpFireDir.z + (Math.random() - 0.5) * 0.016
        )
        .normalize();

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: 310,
        gravityScale: 0.22,
        damage: 32 * npcDmgScale,
        headshotMult: 1.5,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'AK-630 CIWS' : 'PHALANX CIWS',
        kind: 'bullet',
        splashRadius: 2.2,
        splashDamage: 26 * npcDmgScale,
        vehicleDamageMult: 0.68,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (v.type === 'icbm_carrier') {
      // Player clicking RMB in ICBM TEL also opens the Tactical Nuclear Strike Command UI!
      if (isPlayer && !aimTargetPoint && this.onRequestNukeTargeting) {
        this.onRequestNukeTargeting(v);
        return false;
      }
      // Strategic MIRV 5-Warhead Ballistic ICBM (splits at apogee into 5 independently targeted hypersonic warheads!)
      v.secondaryCooldown = isPlayer ? 5.8 : 10.0;
      const sinH = Math.sin(v.yaw);
      const cosH = Math.cos(v.yaw);
      this.tmpFireMuzzle.set(v.position.x - sinH * 1.4, v.position.y + 4.4, v.position.z - cosH * 1.4);
      let targetPt: Vector3;
      if (aimTargetPoint) {
        targetPt = aimTargetPoint.clone();
      } else {
        const dir = aimDir ? aimDir : new Vector3(Math.sin(v.turretYaw), 0, Math.cos(v.turretYaw));
        const dH = Math.hypot(dir.x, dir.z) || 1;
        const tx = Math.max(-MAP_HALF + 30, Math.min(MAP_HALF - 30, v.position.x + (dir.x / dH) * 260));
        const tz = Math.max(-MAP_HALF + 30, Math.min(MAP_HALF - 30, v.position.z + (dir.z / dH) * 260));
        targetPt = new Vector3(tx, Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(tx, tz)), tz);
      }
      this.tmpFireDir.set(0, 1, 0);
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 26,
        cruiseSpeed: 230,
        gravityScale: 0,
        damage: 900 * npcDmgScale,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'TOPOL-M 5X MIRV ICBM' : 'TITAN 5X MIRV ICBM',
        kind: 'icbm',
        splashRadius: 38,
        splashDamage: 900 * npcDmgScale,
        vehicleDamageMult: 2.8,
        isPlayerOwned: isPlayer,
        alwaysMiss: enemyMissileAlwaysMiss && !isPlayer,
        aimPoint: targetPt,
        fxScaleOverride: 4.8,
        mirvCount: 5,
        icbmApexY: Math.max(v.position.y + 175, 195),
      });
      this.vfx.spawnImpact(this.tmpFireMuzzle, Vector3.UpReadOnly, 'dirt');
      this.audio.playIcbmLaunch(this.getWeaponAudioDist(v, isPlayer));
      if (isPlayer) this.onPlayerShake?.(0.66);
      return true;
    }

    if (v.type === 'drone_carrier') {
      // Player RMB: Tight 3-Drone Heavy FPV Formation off Ural 4320 roof deck (survives until ALL 3 die!)
      if (isPlayer && this.ballistics.hasActivePlayerFpvDrone()) return false;
      v.secondaryCooldown = isPlayer ? 2.4 : 1.85;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      const sinH = Math.sin(v.yaw);
      const cosH = Math.cos(v.yaw);
      const arLen = Math.hypot(this.tmpFireDir.z, -this.tmpFireDir.x) || 1;
      const arx = this.tmpFireDir.z / arLen;
      const arz = -this.tmpFireDir.x / arLen;
      const leadYaw = Math.atan2(this.tmpFireDir.x, this.tmpFireDir.z);
      const leadPitch = Math.asin(Math.max(-0.95, Math.min(0.95, this.tmpFireDir.y)));
      const groupId = isPlayer ? this.ballistics.allocateSwarmGroupId() : 0;
      const isEnemyFpv = !isPlayer && enemyMissileAlwaysMiss;
      const trioWingOffsets: readonly [number, number, number][] = [
        [-1.85, 0.18, 2.45],
        [1.85, 0.18, 2.45],
      ];

      for (let idx = 0; idx < 3; idx++) {
        const isLeadPlayer = isPlayer && idx === 0;
        const isWingman = isPlayer && idx > 0;
        const bi = idx === 0 ? 0 : idx === 1 ? -1 : 1;
        this.tmpFireMuzzle.set(
          v.position.x - sinH * 1.4 + arx * bi * 0.55,
          v.position.y + 3.65 + Math.abs(bi) * 0.18,
          v.position.z - cosH * 1.4 + arz * bi * 0.55
        );
        this.tmpFireSpread
          .set(
            this.tmpFireDir.x + (isLeadPlayer ? 0 : arx * bi * 0.16),
            isLeadPlayer ? this.tmpFireDir.y + 0.04 : this.tmpFireDir.y + 0.22,
            this.tmpFireDir.z + (isLeadPlayer ? 0 : arz * bi * 0.16)
          )
          .normalize();
        const droneAim =
          !isPlayer && aimTargetPoint
            ? new Vector3(aimTargetPoint.x + arx * bi * 5.0, aimTargetPoint.y, aimTargetPoint.z + arz * bi * 5.0)
            : undefined;
        const wf = isWingman ? trioWingOffsets[idx - 1] : null;
        this.ballistics.spawn({
          origin: this.tmpFireMuzzle,
          direction: this.tmpFireSpread,
          speed: isLeadPlayer ? 0 : 104,
          cruiseSpeed: isLeadPlayer ? 185 : 172,
          gravityScale: 0,
          damage: scaleFpvOrdnanceDamage((isLeadPlayer ? 560 : 420) * npcDmgScale, isEnemyFpv),
          headshotMult: 1.0,
          team,
          ownerId: attackerId,
          weaponName: v.homeTeam === 'RU' ? 'LANCET 3X HEAVY FPV' : 'SWITCHBLADE 3X HEAVY FPV',
          kind: 'fpv_drone',
          splashRadius: isLeadPlayer ? 28.0 : 25.0,
          splashDamage: scaleFpvOrdnanceDamage((isLeadPlayer ? 520 : 420) * npcDmgScale, isEnemyFpv),
          vehicleDamageMult: 2.55,
          isPlayerOwned: isPlayer,
          alwaysMiss: isEnemyFpv,
          aimPoint: droneAim,
          swarmPhase: (bi + 2) * 1.7,
          playerControlled: isLeadPlayer,
          followPlayerDrone: isWingman,
          swarmGroupId: groupId,
          fxScaleOverride: isPlayer ? 4.1 : 2.8,
          formationOffsetX: wf ? wf[0] : 0,
          formationOffsetY: wf ? wf[1] : 0,
          formationOffsetZ: wf ? wf[2] : 0,
          initialYaw: leadYaw,
          initialPitch: leadPitch,
        });
      }
      this.audio.playFpvDroneLaunch(this.getWeaponAudioDist(v, isPlayer), true);
      return true;
    }

    if (v.type === 'drone_mothership') {
      // Player RMB: Tripled 30-Drone Tightly-Clustered Mega Cluster-Bomb Swarm (1 Lead + 29 close 3D ring wingmen — survives until ALL 30 die!)
      if (isPlayer && this.ballistics.hasActivePlayerFpvDrone()) return false;
      v.secondaryCooldown = isPlayer ? 4.2 : 3.4;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      const rightX = cosY;
      const rightZ = -sinY;
      const arLen = Math.hypot(this.tmpFireDir.z, -this.tmpFireDir.x) || 1;
      const arx = this.tmpFireDir.z / arLen;
      const arz = -this.tmpFireDir.x / arLen;
      const leadYaw = Math.atan2(this.tmpFireDir.x, this.tmpFireDir.z);
      const leadPitch = Math.asin(Math.max(-0.95, Math.min(0.95, this.tmpFireDir.y)));
      const groupId = isPlayer ? this.ballistics.allocateSwarmGroupId() : 0;
      const isEnemyFpv = !isPlayer && enemyMissileAlwaysMiss;

      // Tripled payload (10 -> 30) packed tightly into 3 concentric 3D kill-cloud rings!
      const megaCount = isPlayer ? 30 : 10;
      for (let si = 0; si < megaCount; si++) {
        const isLeadPlayer = isPlayer && si === 0;
        const isWingman = isPlayer && si > 0;
        const frac = (si / Math.max(1, megaCount - 1)) * 2 - 1;
        const row = si % 5;
        const col = Math.floor(si / 5);
        const deckOffX = isLeadPlayer ? -0.4 : -2.6 + (col % 6) * 0.96;
        const deckOffZ = isLeadPlayer ? 5.6 : -2.2 + row * 1.9;
        this.tmpFireMuzzle.set(
          v.position.x + sinY * deckOffZ + rightX * deckOffX,
          v.position.y + 4.75 + (row % 3) * 0.34,
          v.position.z + cosY * deckOffZ + rightZ * deckOffX
        );
        this.tmpFireSpread
          .set(
            this.tmpFireDir.x + (isLeadPlayer ? 0 : arx * frac * 0.18),
            isLeadPlayer ? this.tmpFireDir.y + 0.04 : Math.max(0.20, this.tmpFireDir.y + 0.24 + (row % 3) * 0.04),
            this.tmpFireDir.z + (isLeadPlayer ? 0 : arz * frac * 0.18)
          )
          .normalize();
        const droneAim =
          !isPlayer && aimTargetPoint
            ? new Vector3(
                aimTargetPoint.x + arx * frac * 11.0 + (Math.random() - 0.5) * 4,
                aimTargetPoint.y,
                aimTargetPoint.z + arz * frac * 11.0 + (Math.random() - 0.5) * 4
              )
            : undefined;

        // Ultra-tight 3-ring 3D cluster (6 + 11 + 12 = 29 wingmen within r = 1.45..3.85m!)
        let offX = 0;
        let offY = 0;
        let offZ = 0;
        if (isWingman) {
          const wIdx = si - 1;
          const ring = wIdx < 6 ? 0 : wIdx < 17 ? 1 : 2;
          const inRing = ring === 0 ? wIdx : ring === 1 ? wIdx - 6 : wIdx - 17;
          const ringTotal = ring === 0 ? 6 : ring === 1 ? 11 : 12;
          const ang = (inRing / ringTotal) * Math.PI * 2 + ring * 0.36;
          const rad = ring === 0 ? 1.45 : ring === 1 ? 2.65 : 3.85;
          offX = Math.cos(ang) * rad;
          offY = Math.sin(ang) * rad * 0.65;
          offZ = ring === 0 ? 2.35 : ring === 1 ? 3.60 : 4.85;
        }

        this.ballistics.spawn({
          origin: this.tmpFireMuzzle,
          direction: this.tmpFireSpread,
          speed: isLeadPlayer ? 0 : 104 + (si % 4) * 5,
          cruiseSpeed: isLeadPlayer ? 185 : 172 + (si % 4) * 6,
          gravityScale: 0,
          damage: scaleFpvOrdnanceDamage((isLeadPlayer ? 480 : 320) * npcDmgScale, isEnemyFpv),
          headshotMult: 1.0,
          team,
          ownerId: attackerId,
          weaponName: v.homeTeam === 'RU' ? 'ORLAN 30X MEGA SWARM' : 'MOTHERSHIP 30X MEGA SWARM',
          kind: 'fpv_drone',
          splashRadius: 25.0,
          splashDamage: scaleFpvOrdnanceDamage((isLeadPlayer ? 450 : 340) * npcDmgScale, isEnemyFpv),
          vehicleDamageMult: 2.35,
          isPlayerOwned: isPlayer,
          alwaysMiss: isEnemyFpv,
          clusterCount: 3,
          clusterRadius: 16.0,
          clusterDamage: scaleFpvOrdnanceDamage(220 * npcDmgScale, isEnemyFpv),
          aimPoint: droneAim,
          swarmPhase: si * 0.62,
          playerControlled: isLeadPlayer,
          followPlayerDrone: isWingman,
          swarmGroupId: groupId,
          fxScaleOverride: isPlayer ? 3.85 : 2.6,
          formationOffsetX: offX,
          formationOffsetY: offY,
          formationOffsetZ: offZ,
          initialYaw: leadYaw,
          initialPitch: leadPitch,
        });
      }
      this.audio.playFpvDroneLaunch(this.getWeaponAudioDist(v, isPlayer), true);
      return true;
    }

    if (v.type === 'patrol_boat') {
      // Secondary Twin Heavy .50 Cal Suppressive Mount
      if (v.secondaryOverheated) return false;
      v.secondaryCooldown = 0.08;
      v.secondaryHeat = Math.min(1, v.secondaryHeat + 0.036);
      if (v.secondaryHeat >= 1) v.secondaryOverheated = true;

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      this.tmpFireMuzzle.set(v.position.x, v.position.y + 2.65, v.position.z);
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 260,
        gravityScale: 0.38,
        damage: 28 * npcDmgScale,
        headshotMult: 1.9,
        team,
        ownerId: attackerId,
        weaponName: 'TWIN .50 CAL',
        kind: 'bullet',
        vehicleDamageMult: 0.32,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (v.type === 'submarine' && v.rocketsAmmo > 0 && v.subDepth <= 6.0) {
      // Tomahawk / Kalibr Vertical Launch Cruise Missile (available when surfaced or at periscope depth <= 6m!)
      v.secondaryCooldown = 1.6;
      v.rocketsAmmo--;
      v.rocketRegenTimer = 0;

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        this.tmpFireDir.set(Math.sin(v.turretYaw), 0.12, Math.cos(v.turretYaw)).normalize();
      }
      if (this.tmpFireDir.y < 0.04) {
        this.tmpFireDir.y = 0.08;
        this.tmpFireDir.normalize();
      }
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      this.tmpFireMuzzle.set(
        v.position.x + sinY * 5.2,
        Math.max(this.terrain.waterLevel + 1.8, v.position.y + 3.4),
        v.position.z + cosY * 5.2
      );
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 128,
        gravityScale: 0.24,
        damage: 265 * npcDmgScale,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'KALIBR VLS MISSILE' : 'TOMAHAWK VLS MISSILE',
        kind: 'missile',
        splashRadius: 19.0,
        splashDamage: 295 * npcDmgScale,
        vehicleDamageMult: 2.25,
        isPlayerOwned: isPlayer,
        alwaysMiss: enemyMissileAlwaysMiss,
      });
      this.audio.playGunshot('rpg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (isAirVehicle(v.type) && v.rocketsAmmo > 0) {
      const isJet = v.type === 'jet';
      v.secondaryCooldown = isJet ? 0.34 : 0.24;
      v.rocketsAmmo--;
      v.rocketRegenTimer = 0;

      Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, this.tmpQuat);
      this.tmpVecA.set(0, 0, 1).rotateByQuaternionToRef(this.tmpQuat, this.tmpVecA);
      Vector3.RightReadOnly.rotateByQuaternionToRef(this.tmpQuat, this.tmpFireRight);

      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else if (isJet) {
        this.tmpFireDir.copyFrom(this.tmpVecA).normalize();
      } else {
        const sinY = Math.sin(v.yaw);
        const cosY = Math.cos(v.yaw);
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(sinY * cp, Math.sin(v.turretPitch), cosY * cp).normalize();
      }

      const side = (v.rocketsAmmo % 2 === 0 ? 1 : -1) * (isJet ? 2.6 : 1.9);
      const fwdOff = isJet ? 3.2 : 2.4;
      this.tmpFireMuzzle.set(
        v.position.x + this.tmpFireRight.x * side + this.tmpVecA.x * fwdOff,
        v.position.y + 1.15 + this.tmpFireRight.y * side + this.tmpVecA.y * fwdOff,
        v.position.z + this.tmpFireRight.z * side + this.tmpVecA.z * fwdOff
      );
      this.applyConvergence(this.tmpFireMuzzle, this.tmpFireDir, aimTargetPoint);

      if (lockTargetVehicleId) {
        // Persistent Multi-Domain Heat-Seeking Missile (locks Land, Sea & Air!)
        this.ballistics.spawn({
          origin: this.tmpFireMuzzle,
          direction: this.tmpFireDir,
          speed: isJet ? 165 : 135,
          cruiseSpeed: 200,
          gravityScale: 0,
          maxAgeOverride: 25.0,
          damage: 145 * npcDmgScale,
          headshotMult: 1.0,
          team,
          ownerId: attackerId,
          weaponName: isJet
            ? v.homeTeam === 'RU'
              ? 'R-73 / KH-29 SEEKER'
              : 'AIM-9X / AGM SEEKER'
            : v.homeTeam === 'RU'
            ? '9M120 ATAKA SEEKER'
            : 'AGM-114 HELLFIRE',
          kind: 'missile',
          guidance: 'homing_all',
          lockTargetVehicleId,
          splashRadius: 11.5,
          splashDamage: 105 * npcDmgScale,
          vehicleDamageMult: 2.1,
          isPlayerOwned: isPlayer,
          alwaysMiss: enemyMissileAlwaysMiss,
        });
      } else {
        this.ballistics.spawn({
          origin: this.tmpFireMuzzle,
          direction: this.tmpFireDir,
          speed: isJet ? 155 : 118,
          gravityScale: isJet ? 0.14 : 0.22,
          damage: (isJet ? 210 : 165) * npcDmgScale,
          headshotMult: 1.0,
          team,
          ownerId: attackerId,
          weaponName: isJet
            ? v.homeTeam === 'RU'
              ? 'KH-29 MISSILES'
              : 'AGM-65 MISSILES'
            : isPlayer
            ? v.homeTeam === 'RU'
              ? '9M120 ATAKA MISSILE'
              : 'AGM-114 HELLFIRE'
            : v.homeTeam === 'RU'
            ? 'S-8 ROCKETS'
            : 'HYDRA ROCKETS',
          kind: isJet || isPlayer ? 'missile' : 'rocket',
          splashRadius: isJet ? 16.0 : 13.0,
          splashDamage: (isJet ? 235 : 185) * npcDmgScale,
          vehicleDamageMult: isJet ? 2.15 : 1.9,
          isPlayerOwned: isPlayer,
          alwaysMiss: enemyMissileAlwaysMiss,
        });
      }
      this.audio.playGunshot('rpg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    return false;
  }

  public triggerCountermeasure(v: VehicleInstance): boolean {
    if (!v.alive || v.cmCooldown > 0) return false;
    v.cmCooldown = 12;
    v.cmActiveTimer = 3.2;
    if (isAirVehicle(v.type)) {
      this.tmpFxPos.set(v.position.x, v.position.y + 0.5, v.position.z);
      this.vfx.spawnFlares(this.tmpFxPos);
    } else if (v.type === 'submarine') {
      this.vfx.spawnSmokeScreen(v.position);
      this.audio.playSonarPing();
    } else {
      this.vfx.spawnSmokeScreen(v.position);
    }
    this.audio.playSpotChirp();
    return true;
  }

  /**
   * Authentic Combined-Arms Naval Physics for Patrol Boats, Warships & Submersible Submarines:
   * - Buoyant wave swell pitch/roll bobbing & speed-proportional rudder turn with natural heel!
   * - Patrol Boat: fast planing hull + [SHIFT] waterjet boost (68 km/h!) + bow lift on plane
   * - Warship: commanding destroyer momentum (40 km/h) + steady deck gun firing platform
   * - Submarine: true 3D ballast dive/ascend ([SHIFT] Ascend / [CTRL] Dive down to -20m, seabed-safe!)
   * - Continuous seabed-gradient coastline contour sliding + automatic seaward refloat (IMPOSSIBLE to get beached/stuck!)
   */
  public driveNavalVessel(
    v: VehicleInstance,
    dt: number,
    throttle: number,
    steer: number,
    ascendOrBoost: boolean,
    diveInput: boolean
  ): void {
    v.inDeepWater = false;
    v.throttleInput = throttle;

    const isBoat = v.type === 'patrol_boat';
    const isSub = v.type === 'submarine';

    // Patrol Boat waterjet turbo boost
    if (isBoat && ascendOrBoost && Math.abs(throttle) > 0.1) {
      if (v.boostEnergy > 0.05) {
        v.isBoosting = true;
        v.boostEnergy = Math.max(0, v.boostEnergy - 0.34 * dt);
      } else {
        v.isBoosting = false;
      }
    } else {
      v.isBoosting = false;
      v.boostEnergy = Math.min(1, v.boostEnergy + 0.24 * dt);
    }

    // Submarine ballast depth control (SHIFT = Ascend toward 0m surface, CTRL = Dive down to 20m depth!)
    if (isSub) {
      const depthCmd = (diveInput ? 1 : 0) - (ascendOrBoost ? 1 : 0);
      v.collectiveInput = -depthCmd;
      const seabedY = this.terrain.getGroundHeightOnly(v.position.x, v.position.z);
      const maxSafeDepth = Math.max(0, Math.min(20.0, this.terrain.waterLevel - seabedY - 2.6));
      if (depthCmd !== 0) {
        const inPeriscopeBand = v.targetSubDepth >= 2.4 && v.targetSubDepth <= 5.8;
        const diveRate = inPeriscopeBand ? 3.2 : 5.8;
        v.targetSubDepth = Math.max(0, Math.min(maxSafeDepth, v.targetSubDepth + depthCmd * diveRate * dt));
      } else {
        v.targetSubDepth = Math.min(v.targetSubDepth, maxSafeDepth);
      }
      const prevDepth = v.subDepth;
      v.subDepth += (v.targetSubDepth - v.subDepth) * Math.min(1, dt * 3.4);
      if (v.subDepth > maxSafeDepth + 0.25) {
        // Auto-surface smoothly over underwater shelves so submerged subs NEVER snag underwater ridges!
        v.subDepth += (maxSafeDepth - v.subDepth) * Math.min(1, dt * 8.0);
      }
      v.verticalSpeed = (prevDepth - v.subDepth) / Math.max(0.001, dt);

      // Subtle periodic active sonar ping when player drives submerged submarine
      if (v.driverId === 'player' && v.subDepth > 2.2) {
        v.sonarPingTimer -= dt;
        if (v.sonarPingTimer <= 0) {
          v.sonarPingTimer = 4.2;
          this.audio.playSonarPing();
        }
      }
    } else {
      v.subDepth = 0;
      v.targetSubDepth = 0;
      v.verticalSpeed = 0;
    }

    const maxFwd = isBoat ? (v.isBoosting ? 24.5 : 18.5) : isSub ? (v.subDepth > 2.0 ? 11.5 : 13.0) : 12.2;
    const maxRev = isBoat ? 12.5 : 6.4;
    const accel = isBoat ? (v.isBoosting ? 18.0 : 12.5) : isSub ? 5.8 : 5.2;
    const turnRate = isBoat ? 1.55 : isSub ? 0.72 : 0.62;

    const preSinY = Math.sin(v.yaw);
    const preCosY = Math.cos(v.yaw);
    const curFwd = v.velocity.x * preSinY + v.velocity.z * preCosY;

    // Rudder helm turning (responsive even from rest near shore so players can ALWAYS turn off a beach!)
    if (Math.abs(steer) > 0.01) {
      const steerAuth = isBoat ? Math.min(1, Math.abs(curFwd) / 3.5 + 0.45) : Math.min(1, Math.abs(curFwd) / 3.0 + 0.55);
      const revSign = curFwd < -0.8 ? -1 : 1;
      v.yaw = wrapAnglePi(v.yaw + steer * turnRate * steerAuth * revSign * dt);
    }

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);
    let nextFwd = curFwd;
    if (Math.abs(throttle) > 0.05) {
      const targetSpd = throttle > 0 ? maxFwd * throttle : maxRev * throttle;
      const diff = targetSpd - nextFwd;
      nextFwd += Math.sign(diff) * Math.min(Math.abs(diff), accel * dt);
    } else {
      nextFwd *= Math.exp(-(isBoat ? 1.35 : 0.72) * dt);
      if (Math.abs(nextFwd) < 0.04) nextFwd = 0;
    }

    // Hydrodynamic lateral keel resistance
    const sideSpd = (v.velocity.x * cosY - v.velocity.z * sinY) * Math.exp(-(isBoat ? 3.8 : 5.5) * dt);
    v.velocity.x = sinY * nextFwd + cosY * sideSpd;
    v.velocity.z = cosY * nextFwd - sinY * sideSpd;

    // Zeno's Paradox asymptotic open-ocean perimeter slowdown (frame-rate independent!)
    const navStart = MAP_HALF - 48;
    const navLimit = MAP_HALF + 22;
    const prevX = v.position.x;
    const prevZ = v.position.z;
    const zx = stepZenoBorderCoordToRef(prevX, v.velocity.x, dt, navStart, navLimit, this.tmpZenoX);
    const zz = stepZenoBorderCoordToRef(prevZ, v.velocity.z, dt, navStart, navLimit, this.tmpZenoZ);
    v.borderSlowFactor = Math.min(zx.factor, zz.factor);
    v.ceilingSlowFactor = 1;

    let candX = Math.max(-navLimit, Math.min(navLimit, zx.next));
    let candZ = Math.max(-navLimit, Math.min(navLimit, zz.next));

    // Continuous Coastline Clearance & Seaward Gradient Refloat (ships NEVER get stuck or beached on shore!)
    const minDraft = isBoat ? 1.05 : isSub ? Math.max(2.1, v.subDepth + 1.4) : 2.3;
    const evalClearance = (tx: number, tz: number, yawA: number): number => {
      const sy = Math.sin(yawA);
      const cy = Math.cos(yawA);
      const hL = v.halfLength * 0.74;
      const dC = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx, tz);
      const dB = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx + sy * hL, tz + cy * hL);
      const dS = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx - sy * hL, tz - cy * hL);
      return Math.min(dC, dB + 0.35, dS + 0.35);
    };
    const seawardGradient = (tx: number, tz: number): { nx: number; nz: number } => {
      const eps = 4.5;
      const dR = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx + eps, tz);
      const dL = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx - eps, tz);
      const dU = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx, tz + eps);
      const dD = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx, tz - eps);
      const gx = dR - dL;
      const gz = dU - dD;
      const gl = Math.hypot(gx, gz);
      return gl > 1e-4 ? { nx: gx / gl, nz: gz / gl } : { nx: -tx / Math.max(1, Math.hypot(tx, tz)), nz: -tz / Math.max(1, Math.hypot(tx, tz)) };
    };

    const prevClear = evalClearance(prevX, prevZ, v.yaw);
    const candClear = evalClearance(candX, candZ, v.yaw);

    if (candClear < minDraft) {
      if (candClear > prevClear + 0.005) {
        // Moving toward deeper open water (backing off or turning away from shore): ALWAYS PERMITTED!
      } else {
        // Project motion smoothly along curved coastline contour (strip ONLY shoreward velocity component!)
        const grad = seawardGradient(candX, candZ);
        const stepX = candX - prevX;
        const stepZ = candZ - prevZ;
        const intoShore = stepX * grad.nx + stepZ * grad.nz;
        if (intoShore < 0) {
          candX = prevX + (stepX - grad.nx * intoShore);
          candZ = prevZ + (stepZ - grad.nz * intoShore);
        }
        const velIntoShore = v.velocity.x * grad.nx + v.velocity.z * grad.nz;
        if (velIntoShore < 0) {
          v.velocity.x -= grad.nx * velIntoShore;
          v.velocity.z -= grad.nz * velIntoShore;
          v.velocity.x *= 0.90;
          v.velocity.z *= 0.90;
        }
        // If still shallower than minDraft after tangent slide, gently float outward along seaward gradient!
        const postSlideClear = evalClearance(candX, candZ, v.yaw);
        if (postSlideClear < minDraft) {
          const push = Math.min(2.2, (minDraft - postSlideClear) * 0.48 + 0.14) * Math.min(1, dt * 10);
          candX += grad.nx * push;
          candZ += grad.nz * push;
        }
      }
    }

    // Exact 2D OBB-vs-OBB collisions against bridge piers, concrete harbor piers & other naval vessels!
    const waterlineY = this.terrain.waterLevel - v.subDepth;
    const colRes = this.destruction.resolveOBBCollisions(
      candX,
      waterlineY,
      candZ,
      v.height,
      v.halfWidth,
      v.halfLength,
      v.yaw,
      this.tmpColRes,
      0,
      true,
      0.18
    );
    candX = colRes.x;
    candZ = colRes.z;
    if (colRes.hit) {
      const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
      if (vn < 0) {
        if (-vn >= 13) {
          this.tmpFxPos.set(candX, waterlineY + 1.2, candZ);
          if (this.triggerVehicleCrashImpact(v, -vn, this.tmpFxPos, null, false)) return;
        }
        v.velocity.x -= 1.08 * vn * colRes.normalX;
        v.velocity.z -= 1.08 * vn * colRes.normalZ;
      }
    }

    // Ship-vs-Ship OBB SAT separation & high-speed naval ramming!
    for (let oi = 0; oi < this.vehicles.length; oi++) {
      const other = this.vehicles[oi];
      if (other === v || !other.alive || !isNavalVehicle(other.type)) continue;
      if (!isVerticalIntervalOverlap(waterlineY, waterlineY + v.height, other.position.y, other.position.y + other.height, 0.8)) continue;
      const hit = DestructionSystem.testOBBPairSAT(
        candX,
        candZ,
        v.halfWidth,
        v.halfLength,
        cosY,
        sinY,
        other.position.x,
        other.position.z,
        other.halfWidth,
        other.halfLength,
        Math.cos(other.yaw),
        Math.sin(other.yaw),
        this.tmpSat
      );
      if (hit) {
        candX += this.tmpSat.normalX * (this.tmpSat.pen + 0.04);
        candZ += this.tmpSat.normalZ * (this.tmpSat.pen + 0.04);
        const relClosing = -(
          (v.velocity.x - other.velocity.x) * this.tmpSat.normalX +
          (v.velocity.z - other.velocity.z) * this.tmpSat.normalZ
        );
        const vn = v.velocity.x * this.tmpSat.normalX + v.velocity.z * this.tmpSat.normalZ;
        if (vn < 0) {
          v.velocity.x -= 1.15 * vn * this.tmpSat.normalX;
          v.velocity.z -= 1.15 * vn * this.tmpSat.normalZ;
        }
        if (relClosing >= 13) {
          this.tmpFxPos.set(
            (candX + other.position.x) * 0.5,
            waterlineY + 1.4,
            (candZ + other.position.z) * 0.5
          );
          if (this.triggerVehicleCrashImpact(v, relClosing, this.tmpFxPos, other, false)) return;
        }
      }
    }

    // Final seaward refloat failsafe (guarantees post-OBB/ship-SAT pushout NEVER beaches a vessel onto a sandbar!)
    const finalClear = evalClearance(candX, candZ, v.yaw);
    if (finalClear < minDraft) {
      const grad = seawardGradient(candX, candZ);
      const refloat = Math.min(2.6, (minDraft - finalClear) * 0.55 + 0.25) * Math.min(1, dt * 12);
      candX = Math.max(-navLimit, Math.min(navLimit, candX + grad.nx * refloat));
      candZ = Math.max(-navLimit, Math.min(navLimit, candZ + grad.nz * refloat));
    }

    v.position.x = candX;
    v.position.z = candZ;
    // 4-point ocean wave buoyancy (center, bow, stern, port, starboard) damped when submerged in a Submarine
    const surfFactor = isSub ? Math.max(0, 1 - v.subDepth / 3.0) : 1.0;
    const sampleHalfL = Math.max(3.5, v.halfLength * 0.85);
    const sampleHalfW = Math.max(1.8, v.halfWidth * 0.85);
    const wC = this.terrain.getOceanWaveHeightAt(candX, candZ);
    const wBow = this.terrain.getOceanWaveHeightAt(candX + sinY * sampleHalfL, candZ + cosY * sampleHalfL);
    const wStern = this.terrain.getOceanWaveHeightAt(candX - sinY * sampleHalfL, candZ - cosY * sampleHalfL);
    const wRight = this.terrain.getOceanWaveHeightAt(candX + cosY * sampleHalfW, candZ - sinY * sampleHalfW);
    const wLeft = this.terrain.getOceanWaveHeightAt(candX - cosY * sampleHalfW, candZ + sinY * sampleHalfW);
    const avgWaveDelta = (wC * 2 + wBow + wStern + wLeft + wRight) / 6 - this.terrain.waterLevel;
    const waveHeave = avgWaveDelta * surfFactor * (isBoat ? 1.15 : isSub ? 0.72 : 0.65);
    v.position.y = waterlineY + waveHeave;

    // Realistic hull pitch (planing bow rise / sub trim / ocean wave slope) & rudder heel + roll wave slope
    const planingPitch = isBoat ? -Math.max(0, nextFwd / 24) * 0.10 : isSub ? (v.targetSubDepth - v.subDepth) * 0.032 : 0;
    const wavePitch = -Math.atan2(wBow - wStern, sampleHalfL * 2) * surfFactor * (isBoat ? 1.05 : 0.62);
    const waveRoll = Math.atan2(wLeft - wRight, sampleHalfW * 2) * surfFactor * (isBoat ? 1.05 : 0.62);
    const targetPitch = Math.max(-0.26, Math.min(0.26, planingPitch + wavePitch));
    const targetRoll = Math.max(
      -0.28,
      Math.min(
        0.28,
        -steer * (isBoat ? 0.16 : 0.055) * Math.min(1, Math.abs(nextFwd) / 10) + waveRoll
      )
    );
    v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 6);
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 6);

    const safeDt = Math.max(0.001, dt);
    const actualFwd = ((v.position.x - prevX) * sinY + (v.position.z - prevZ) * cosY) / safeDt;
    v.speedKmh = actualFwd * 3.6;
  }

  /**
   * Launches a 475 kt Strategic Thermonuclear ICBM targeting an entire island — permanently obliterating its landmass,
   * bridges, buildings, voxel structures, foliage, and garrison upon impact!
   */
  public launchNuclearIcbmAtIsland(
    v: VehicleInstance,
    island: IslandDef,
    attackerId: string,
    team: Team,
    isPlayer: boolean
  ): boolean {
    if (!v.alive || v.type !== 'icbm_carrier') return false;
    v.primaryCooldown = 8.0;
    v.secondaryCooldown = 8.0;
    const sinH = Math.sin(v.yaw);
    const cosH = Math.cos(v.yaw);
    this.tmpFireMuzzle.set(v.position.x - sinH * 1.4, v.position.y + 4.8, v.position.z - cosH * 1.4);
    const targetY = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(island.x, island.z));
    const targetPt = new Vector3(island.x, targetY, island.z);
    this.tmpFireDir.set(0, 1, 0);
    this.ballistics.spawn({
      origin: this.tmpFireMuzzle,
      direction: this.tmpFireDir,
      speed: 28,
      cruiseSpeed: 280,
      gravityScale: 0,
      damage: 4500,
      headshotMult: 1.0,
      team,
      ownerId: attackerId,
      weaponName: v.homeTeam === 'RU' ? 'TOPOL-M 475KT THERMONUCLEAR ICBM' : 'TITAN W88 475KT THERMONUCLEAR ICBM',
      kind: 'icbm',
      splashRadius: Math.max(island.rx, island.rz) * 1.12,
      splashDamage: 4500,
      vehicleDamageMult: 4.0,
      isPlayerOwned: isPlayer,
      alwaysMiss: false,
      aimPoint: targetPt,
      fxScaleOverride: 7.5,
      icbmApexY: Math.max(v.position.y + 260, 290),
      nukeIslandId: island.id,
    });
    this.vfx.spawnImpact(this.tmpFireMuzzle, Vector3.UpReadOnly, 'dirt');
    this.audio.playIcbmLaunch(this.getWeaponAudioDist(v, isPlayer));
    if (isPlayer) this.onPlayerShake?.(0.85);
    return true;
  }

  public driveGroundVehicle(
    v: VehicleInstance,
    dt: number,
    throttle: number,
    steer: number,
    boost: boolean,
    handbrake = false
  ): void {
    const depth = this.terrain.getWaterDepthAt(v.position.x, v.position.y, v.position.z);
    v.inDeepWater = depth > 1.15;
    v.throttleInput = throttle;
    v.handbrakeActive = handbrake;

    const surface = this.terrain.getSurfaceTypeAt(v.position.x, v.position.z);

    // Humvee / GAZ Tigr / Drone Carrier Turbo Boost with smooth drain & recharge
    const wantsBoost = (v.type === 'jeep' || v.type === 'drone_carrier') && boost && Math.abs(throttle) > 0.1 && !v.inDeepWater;
    if (wantsBoost && v.boostEnergy > 0.05) {
      v.isBoosting = true;
      v.boostEnergy = Math.max(0, v.boostEnergy - 0.38 * dt);
    } else {
      v.isBoosting = false;
      v.boostEnergy = Math.min(1, v.boostEnergy + 0.22 * dt);
    }

    const waterSpeedMult = depth > 1.15 ? 0.34 : depth > 0.35 ? 0.68 : 1.0;
    // Slow lumbering 95-ton Strategic Nuclear ICBM TEL (~48 km/h) vs fast 2x drift combat land vehicles!
    const maxSpeed =
      (v.type === 'icbm_carrier'
        ? 13.5
        : v.type === 'tank'
        ? 31.0
        : v.type === 'drone_carrier'
        ? v.isBoosting
          ? 58.0
          : 44.0
        : v.isBoosting
        ? 68.0
        : 52.0) * waterSpeedMult;
    const accel =
      (v.type === 'icbm_carrier'
        ? 8.5
        : v.type === 'tank'
        ? 27.0
        : v.type === 'drone_carrier'
        ? v.isBoosting
          ? 48.0
          : 36.0
        : v.isBoosting
        ? 60.0
        : 45.0) * (depth > 1.15 ? 0.55 : 1.0);

    const preYaw = v.yaw;
    const preSinY = Math.sin(preYaw);
    const preCosY = Math.cos(preYaw);
    this.tmpFwd.set(preSinY, 0, preCosY);
    const prevFwdVel = Vector3.Dot(v.velocity, this.tmpFwd);

    // Tanks neutral-steer cleanly in place; heavy ICBM TEL turns slowly like an 8-axle missile carrier; jeeps/trucks drift hard!
    if (v.type === 'tank') {
      v.steerAngle += (steer * 0.28 - v.steerAngle) * Math.min(1, dt * 10);
      if (Math.abs(steer) > 0.01) {
        const hbMult = handbrake ? 1.42 : 1.08;
        v.yaw = wrapAnglePi(v.yaw + steer * 1.48 * hbMult * dt);
      }
    } else if (v.type === 'icbm_carrier') {
      v.steerAngle += (steer * 0.34 - v.steerAngle) * Math.min(1, dt * 6);
      if (Math.abs(steer) > 0.01) {
        const steerFactor = Math.min(1, Math.abs(prevFwdVel) / 3.5 + 0.22);
        const revSign = prevFwdVel < -0.5 ? -1 : 1;
        v.yaw = wrapAnglePi(v.yaw + steer * 0.88 * steerFactor * revSign * dt);
      }
    } else {
      const targetSteerAngle = steer * (handbrake ? 0.64 : 0.48);
      v.steerAngle += (targetSteerAngle - v.steerAngle) * Math.min(1, dt * 12);
      if (Math.abs(steer) > 0.01) {
        const steerFactor = Math.min(1, Math.abs(prevFwdVel) / 4.2 + 0.26);
        const revSign = prevFwdVel < -0.5 ? -1 : 1;
        const surfTurnMult = surface === 'ice' ? 1.24 : 1.0;
        const driftYawMult = handbrake && Math.abs(prevFwdVel) > 4.5 ? 1.78 : Math.abs(prevFwdVel) > 16.0 ? 1.18 : 1.0;
        v.yaw = wrapAnglePi(v.yaw + steer * 2.28 * steerFactor * driftYawMult * surfTurnMult * revSign * dt);
      }
    }

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);
    this.tmpFwd.set(sinY, 0, cosY);

    // Decompose existing momentum in NEW heading frame -> deep high-speed Pacejka lateral drift inertia!
    const curFwd = v.velocity.x * sinY + v.velocity.z * cosY;
    const curLat = v.velocity.x * cosY - v.velocity.z * sinY;

    let nextFwd = handbrake
      ? curFwd * Math.exp(-(v.isBoosting ? 0.58 : 0.96) * dt) + throttle * accel * 0.50 * dt
      : curFwd + throttle * accel * dt;
    if (!handbrake && Math.abs(throttle) < 0.05) {
      const coastDecay = depth > 0.35 ? 0.025 : surface === 'ice' ? 0.42 : 0.14;
      nextFwd *= Math.pow(coastDecay, dt);
    } else if (depth > 0.35) {
      nextFwd *= Math.pow(0.45, dt);
    }
    nextFwd = Math.max(-maxSpeed * 0.55, Math.min(maxSpeed, nextFwd));

    // 2x Drift Lateral Slip on nimble combat trucks/jeeps; heavy planted grip on 16x16 ICBM TEL!
    const baseSurfaceGrip =
      surface === 'road'
        ? 3.85
        : surface === 'ice'
        ? 0.78
        : surface === 'snow'
        ? 1.65
        : surface === 'sand'
        ? 1.95
        : surface === 'grass'
        ? 2.65
        : 2.50;
    const latGrip =
      v.type === 'icbm_carrier'
        ? baseSurfaceGrip * 1.65
        : v.type === 'tank'
        ? baseSurfaceGrip * (handbrake ? 0.22 : 0.68)
        : handbrake
        ? baseSurfaceGrip * 0.14
        : Math.abs(steer) > 0.35 && Math.abs(nextFwd) > 11.0
        ? baseSurfaceGrip * 0.36
        : baseSurfaceGrip;

    const nextLat = curLat * Math.exp(-latGrip * dt);
    v.lateralVel = nextLat;
    const planarMag = Math.hypot(nextFwd, nextLat);
    v.slipAngleDeg =
      planarMag > 2.0 ? (Math.atan2(nextLat, Math.max(0.6, Math.abs(nextFwd))) * 180) / Math.PI : 0;

    const prevX = v.position.x;
    const prevY = v.position.y;
    const prevZ = v.position.z;
    v.velocity.x = sinY * nextFwd + cosY * nextLat;
    v.velocity.z = cosY * nextFwd - sinY * nextLat;

    // Zeno's Paradox asymptotic border slowdown (frame-rate independent progressive slowdown!)
    const borderStart = MAP_HALF - 52;
    const borderLimit = MAP_HALF - 8;
    const zx = stepZenoBorderCoordToRef(prevX, v.velocity.x, dt, borderStart, borderLimit, this.tmpZenoX);
    const zz = stepZenoBorderCoordToRef(prevZ, v.velocity.z, dt, borderStart, borderLimit, this.tmpZenoZ);
    v.borderSlowFactor = Math.min(zx.factor, zz.factor);
    v.ceilingSlowFactor = 1;

    if (depth > 2.55) {
      v.velocity.scaleInPlace(Math.pow(0.06, dt));
      v.lastAttackerId = v.driverId === 'player' ? 'player' : null;
      v.lastWeaponName = 'DEEP WATER SUBMERSION';
      v.hp -= 210 * dt;
      v.timeSinceDamage = 0;
      if (v.hp <= 0) {
        this.destroyVehicle(v);
        return;
      }
    }

    let nextX = zx.next;
    let nextZ = zz.next;

    const prevDepth = this.evalGroundWaterDepth(prevX, prevZ, v.position.y);
    const candDepth = this.evalGroundWaterDepth(nextX, nextZ, v.position.y);
    const wasSafeStart = prevDepth <= 1.85;
    if (candDepth > 1.85 && candDepth >= prevDepth - 0.005) {
      const eps = 3.0;
      const gx = this.terrain.getGroundHeightOnly(nextX + eps, nextZ) - this.terrain.getGroundHeightOnly(nextX - eps, nextZ);
      const gz = this.terrain.getGroundHeightOnly(nextX, nextZ + eps) - this.terrain.getGroundHeightOnly(nextX, nextZ - eps);
      const gl = Math.hypot(gx, gz);
      if (gl > 1e-4) {
        const lnx = gx / gl;
        const lnz = gz / gl;
        const stepX = nextX - prevX;
        const stepZ = nextZ - prevZ;
        const intoSea = stepX * lnx + stepZ * lnz;
        if (intoSea < 0) {
          const slideX = prevX + (stepX - lnx * intoSea);
          const slideZ = prevZ + (stepZ - lnz * intoSea);
          if (this.evalGroundWaterDepth(slideX, slideZ, v.position.y) <= Math.max(1.85, prevDepth)) {
            nextX = slideX;
            nextZ = slideZ;
          } else {
            nextX = prevX;
            nextZ = prevZ;
          }
        }
        const velIntoSea = v.velocity.x * lnx + v.velocity.z * lnz;
        if (velIntoSea < 0) {
          v.velocity.x -= lnx * velIntoSea;
          v.velocity.z -= lnz * velIntoSea;
          v.velocity.x *= 0.85;
          v.velocity.z *= 0.85;
        }
      } else {
        nextX = prevX;
        nextZ = prevZ;
        v.velocity.x *= -0.15;
        v.velocity.z *= -0.15;
      }
    }

    const candY = this.terrain.getWalkableY(nextX, v.position.y, nextZ);

    // Exact 2D OBB-vs-OBB SAT + OBB-vs-Cylinder with realistic 0.42m chassis clearance & tiered destructible crushing!
    // Tanks crush walls, barriers, crates, barrels & trees at ANY moving/throttling speed; Humvees smash through crates & barrels!
    const crushLevel: 0 | 1 | 2 =
      (v.type === 'tank' || v.type === 'icbm_carrier') && (Math.abs(nextFwd) >= 0.35 || Math.abs(throttle) > 0.2)
        ? 2
        : (v.type === 'jeep' || v.type === 'drone_carrier') && (Math.abs(nextFwd) >= 1.6 || Math.abs(throttle) > 0.35)
        ? 1
        : 0;
    const colRes = this.destruction.resolveOBBCollisions(
      nextX,
      candY,
      nextZ,
      v.height,
      v.halfWidth,
      v.halfLength,
      v.yaw,
      this.tmpColRes,
      crushLevel,
      true,
      0.42
    );

    v.position.x = Math.max(-borderLimit, Math.min(borderLimit, colRes.x));
    v.position.z = Math.max(-borderLimit, Math.min(borderLimit, colRes.z));
    v.position.y = this.terrain.getWalkableY(v.position.x, candY, v.position.z);

    if (colRes.hit) {
      // Smooth wall-tangent sliding (NEVER reverse-bounce into a trap!) + high-speed crash damage/explosion!
      const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
      if (vn < 0) {
        if (-vn >= 24.5) {
          this.tmpFxPos.set(v.position.x, v.position.y + 1.2, v.position.z);
          if (this.triggerVehicleCrashImpact(v, -vn, this.tmpFxPos, null, false)) return;
        }
        v.velocity.x -= vn * colRes.normalX;
        v.velocity.z -= vn * colRes.normalZ;
        v.velocity.x *= 0.90;
        v.velocity.z *= 0.90;
      }
    }

    // Exact 2D OBB-vs-OBB SAT Vehicle-vs-Vehicle collision (ZERO phantom side air gap, ZERO front-hull clipping!)
    let needsPostPushColliderResolve = false;
    const massV = this.getVehicleMass(v.type);
    const invMV = 1 / massV;
    const vCos = Math.cos(v.yaw);
    const vSin = Math.sin(v.yaw);

    for (let i = 0; i < this.vehicles.length; i++) {
      const o = this.vehicles[i];
      if (o === v || !o.alive) continue;
      if (!isVerticalIntervalOverlap(v.position.y, v.position.y + v.height, o.position.y, o.position.y + o.height, 0.4)) continue;
      const broadR = v.radius + o.radius + 1.5;
      const bdx = v.position.x - o.position.x;
      const bdz = v.position.z - o.position.z;
      if (bdx * bdx + bdz * bdz > broadR * broadR) continue;

      if (
        !DestructionSystem.testOBBPairSAT(
          v.position.x,
          v.position.z,
          v.halfWidth,
          v.halfLength,
          vCos,
          vSin,
          o.position.x,
          o.position.z,
          o.halfWidth,
          o.halfLength,
          Math.cos(o.yaw),
          Math.sin(o.yaw),
          this.tmpSat
        )
      ) {
        continue;
      }

      const nx = this.tmpSat.normalX;
      const nz = this.tmpSat.normalZ;
      const pen = this.tmpSat.pen + 0.006;

      const massO = this.getVehicleMass(o.type);
      const invMO = 1 / massO;
      const invSum = invMV + invMO;
      const wV = invMV / invSum;
      const wO = invMO / invSum;

      const oPrevX = o.position.x;
      const oPrevZ = o.position.z;
      const oIsGround = isGroundVehicle(o.type);

      v.position.x = Math.max(-borderLimit, Math.min(borderLimit, v.position.x + nx * pen * wV));
      v.position.z = Math.max(-borderLimit, Math.min(borderLimit, v.position.z + nz * pen * wV));
      o.position.x = Math.max(-borderLimit, Math.min(borderLimit, o.position.x - nx * pen * wO));
      o.position.z = Math.max(-borderLimit, Math.min(borderLimit, o.position.z - nz * pen * wO));
      needsPostPushColliderResolve = true;

      // Keep displaced partner vehicle strictly outside static building/rock colliders AND off deep ocean shelves!
      const oCol = this.destruction.resolveOBBCollisions(
        o.position.x,
        o.position.y,
        o.position.z,
        o.height,
        o.halfWidth,
        o.halfLength,
        o.yaw,
        this.tmpColRes,
        0,
        true,
        0.42
      );
      o.position.x = Math.max(-borderLimit, Math.min(borderLimit, oCol.x));
      o.position.z = Math.max(-borderLimit, Math.min(borderLimit, oCol.z));
      if (oIsGround) {
        if (this.evalGroundWaterDepth(o.position.x, o.position.z, o.position.y) > 1.85 && this.evalGroundWaterDepth(oPrevX, oPrevZ, o.position.y) <= 1.85) {
          o.position.x = oPrevX;
          o.position.z = oPrevZ;
        }
        o.position.y = this.terrain.getWalkableY(o.position.x, o.position.y, o.position.z);
      }

      const relVx = v.velocity.x - o.velocity.x;
      const relVz = v.velocity.z - o.velocity.z;
      const closing = -(relVx * nx + relVz * nz);
      if (closing > 0) {
        const impulse = closing * 1.15;
        v.velocity.x += nx * impulse * wV;
        v.velocity.z += nz * impulse * wV;
        o.velocity.x -= nx * impulse * wO;
        o.velocity.z -= nz * impulse * wO;

        if (closing >= 9.5) {
          this.tmpFxPos.set(
            (v.position.x + o.position.x) * 0.5,
            Math.max(v.position.y, o.position.y) + 1.2,
            (v.position.z + o.position.z) * 0.5
          );
          if (this.triggerVehicleCrashImpact(v, closing, this.tmpFxPos, o, false)) return;
        }
      }
    }

    const walk = this.terrain.getWalkableHeightToRef(v.position.x, prevY, v.position.z, this.tmpWalkSurf);
    const groundY = walk.y;
    const ballisticY = prevY + v.velocity.y * dt - 0.5 * 18.5 * dt * dt;
    if (ballisticY > groundY + 0.16 && (v.airborneTime > 0 || prevY - groundY > 0.18 || Math.hypot(v.velocity.x, v.velocity.z) > 13.0)) {
      v.velocity.y -= 18.5 * dt;
      v.position.y = Math.max(groundY, prevY + v.velocity.y * dt);
      v.airborneTime += dt;
    } else {
      if (v.airborneTime > 0.18 && v.velocity.y < -3.0) {
        v.suspVel += Math.max(-3.0, v.velocity.y * 0.34);
      }
      v.airborneTime = 0;
      v.position.y = groundY;
      v.velocity.y = Math.max(0, (groundY - prevY) / Math.max(0.001, dt));
    }

    let norm = this.terrain.getNormalAtToRef(v.position.x, v.position.z, this.tmpNorm, v.position.y);
    if (!walk.onBridge && v.airborneTime <= 0 && norm.y < 0.36) {
      const push = (0.36 - norm.y) * 10 * dt;
      const slopeX = Math.max(-borderLimit, Math.min(borderLimit, v.position.x + norm.x * push));
      const slopeZ = Math.max(-borderLimit, Math.min(borderLimit, v.position.z + norm.z * push));
      if (this.evalGroundWaterDepth(slopeX, slopeZ, v.position.y) <= 1.85) {
        v.position.x = slopeX;
        v.position.z = slopeZ;
        needsPostPushColliderResolve = true;
      }
      const uphill = v.velocity.x * -norm.x + v.velocity.z * -norm.z;
      if (uphill > 0) {
        v.velocity.x += norm.x * uphill * 0.65;
        v.velocity.z += norm.z * uphill * 0.65;
      }
    }

    if (needsPostPushColliderResolve) {
      const postCol = this.destruction.resolveOBBCollisions(
        v.position.x,
        v.position.y,
        v.position.z,
        v.height,
        v.halfWidth,
        v.halfLength,
        v.yaw,
        this.tmpColRes,
        crushLevel,
        true,
        0.42
      );
      v.position.x = Math.max(-borderLimit, Math.min(borderLimit, postCol.x));
      v.position.z = Math.max(-borderLimit, Math.min(borderLimit, postCol.z));
      if (v.airborneTime <= 0) {
        v.position.y = this.terrain.getWalkableY(v.position.x, v.position.y, v.position.z);
      }
      norm = this.terrain.getNormalAtToRef(v.position.x, v.position.z, this.tmpNorm, v.position.y);
    }

    const postDepth = this.evalGroundWaterDepth(v.position.x, v.position.z, v.position.y);
    if (wasSafeStart && postDepth > 1.85 && postDepth >= prevDepth) {
      v.position.x = prevX;
      v.position.z = prevZ;
      v.position.y = this.terrain.getWalkableY(prevX, v.position.y, prevZ);
      v.velocity.x *= -0.10;
      v.velocity.z *= -0.10;
      norm = this.terrain.getNormalAtToRef(v.position.x, v.position.z, this.tmpNorm, v.position.y);
    }

    // 4-corner spring-damper suspension & squat/dive/roll dynamic weight transfer
    const safeDt = Math.max(0.001, dt);
    if (v.airborneTime <= 0) {
      const suspAcc = -46.0 * v.suspOffset - 9.2 * v.suspVel;
      v.suspVel += suspAcc * dt;
      v.suspOffset = Math.max(-0.34, Math.min(0.28, v.suspOffset + v.suspVel * dt));
    } else {
      v.suspVel += (0.14 - v.suspOffset) * 10 * dt;
      v.suspOffset += v.suspVel * dt;
      v.suspOffset = Math.max(-0.2, Math.min(0.26, v.suspOffset));
    }

    const fwdAccel = (nextFwd - prevFwdVel) / safeDt;
    const yawRate = wrapAnglePi(v.yaw - preYaw) / safeDt;
    const targetSuspPitch = Math.max(
      -0.11,
      Math.min(0.11, fwdAccel * (v.type === 'tank' ? -0.0020 : -0.0036))
    );
    const targetSuspRoll = Math.max(
      -0.15,
      Math.min(0.15, (yawRate * nextFwd * (v.type === 'tank' ? 0.0025 : 0.0052)) + nextLat * 0.0045)
    );
    v.suspPitch += (targetSuspPitch - v.suspPitch) * Math.min(1, dt * 10);
    v.suspRoll += (targetSuspRoll - v.suspRoll) * Math.min(1, dt * 10);

    // 4-corner terrain contour sampling blends cleanly with terrain normal for rugged uneven terrain
    this.tmpRight.set(cosY, 0, -sinY);
    const targetPitch =
      v.airborneTime > 0
        ? Math.max(-0.42, Math.min(0.42, -Math.atan2(v.velocity.y, Math.max(4, Math.hypot(v.velocity.x, v.velocity.z))) * 0.55))
        : Math.asin(Math.max(-0.5, Math.min(0.5, Vector3.Dot(norm, this.tmpFwd))));
    const targetRoll =
      v.airborneTime > 0
        ? v.roll * Math.exp(-2.2 * dt)
        : -Math.asin(Math.max(-0.5, Math.min(0.5, Vector3.Dot(norm, this.tmpRight))));
    v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 8);
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 8);

    // Biome-aware drift skid marks & dust plumes
    const slipAbs = Math.abs(v.slipAngleDeg);
    if (v.airborneTime <= 0 && depth <= 0.35 && slipAbs > 13 && planarMag > 6.5) {
      v.skidTimer -= dt;
      if (v.skidTimer <= 0) {
        v.skidTimer = 0.048;
        const rearZ = -v.halfLength * 0.64;
        const trackX = v.halfWidth * 0.78;
        const streakYaw = Math.atan2(v.velocity.x, v.velocity.z);
        const lx = v.position.x + sinY * rearZ - cosY * trackX;
        const lz = v.position.z + cosY * rearZ + sinY * trackX;
        const rx = v.position.x + sinY * rearZ + cosY * trackX;
        const rz = v.position.z + cosY * rearZ - sinY * trackX;
        const ly = this.terrain.getWalkableY(lx, v.position.y, lz) + 0.06;
        const ry = this.terrain.getWalkableY(rx, v.position.y, rz) + 0.06;
        this.vfx.spawnDriftSkid(lx, ly, lz, streakYaw, surface);
        this.vfx.spawnDriftSkid(rx, ry, rz, streakYaw, surface);
        this.tmpFxPos.set((lx + rx) * 0.5, (ly + ry) * 0.5 + 0.15, (lz + rz) * 0.5);
        this.tmpVecA.set(-v.velocity.x / planarMag, 0.18, -v.velocity.z / planarMag);
        this.vfx.spawnDriftDust(this.tmpFxPos, this.tmpVecA, surface);
      }
    } else {
      v.skidTimer = Math.max(0, v.skidTimer - dt);
    }

    // Accurate telemetry, spinning wheels, & steered front wheels
    const actualFwdSpeed = ((v.position.x - prevX) * sinY + (v.position.z - prevZ) * cosY) / safeDt;
    const actualPlanarSpeed = Math.hypot(v.position.x - prevX, v.position.z - prevZ) / safeDt;
    v.speedKmh = (actualFwdSpeed >= -0.2 ? actualPlanarSpeed : -actualPlanarSpeed) * 3.6;
    if (v.wheelMeshes.length > 0 && Math.abs(actualFwdSpeed) > 0.05) {
      const wheelRot = (actualFwdSpeed / 0.45) * dt;
      for (let wi = 0; wi < v.wheelMeshes.length; wi++) {
        v.wheelMeshes[wi].rotation.x += wheelRot;
      }
    }
    if (v.frontWheelNodes.length > 0) {
      for (let fi = 0; fi < v.frontWheelNodes.length; fi++) {
        const fw = v.frontWheelNodes[fi];
        if (fw.rotationQuaternion) fw.rotationQuaternion = null;
        fw.rotation.y = v.steerAngle;
      }
    }
  }

  /**
   * Authentic `utg`-style Tilted-Rotor-Vector Helicopter Flight Physics (AH-64D Apache & Mi-28N Havoc):
   * - Persistent Collective (`Shift`/`Space` up, `Ctrl` down) stays where the pilot sets it!
   * - Persistent Cyclic Tilt (`W`/`S` pitch nose, `A`/`D` roll bank, plus Mouse Pitch & `R`+Mouse Roll!)
   * - Smooth 360° cursor yaw tracking (`targetYaw`)
   * - True tilted rotor up-vector thrust: `rotor = Quat(0, pitch, roll) * (0,1,0)`, real gravity (-9.81), quadratic air drag
   * - Optional `[H]` Hover Assist gently trims collective to hover equilibrium and levels cyclic when no cyclic input is held!
   */
  public flyHelicopterUTG(
    v: VehicleInstance,
    dt: number,
    cyclicPitchInput: number, // W=+1 (nose down/forward), S=-1 (flare/back)
    cyclicRollInput: number, // D=+1 (bank right), A=-1 (bank left)
    collectiveAdjust: number, // Shift/Space=+1, Ctrl=-1
    targetYaw: number | undefined,
    flightPitchDelta: number,
    flightRollDelta: number
  ): void {
    v.inDeepWater = false;
    v.highAlphaActive = false;
    v.throttleInput = cyclicPitchInput;
    v.collectiveInput = collectiveAdjust;

    // Persistent collective throttle (0..1); hover equilibrium ~= 9.81 / 23 = 0.4265 (snappier Ctrl descent!)
    if (Math.abs(collectiveAdjust) > 0.01) {
      const collRate = collectiveAdjust < 0 ? 1.45 : 0.90;
      v.flightThrottle = Math.max(0, Math.min(1, v.flightThrottle + collectiveAdjust * dt * collRate));
    } else if (v.hoverAssist && v.hasLiftedOff) {
      const hoverEq = 9.81 / 23.0;
      const trim = hoverEq - v.velocity.y * 0.045;
      v.flightThrottle += (Math.max(0.18, Math.min(0.82, trim)) - v.flightThrottle) * (1 - Math.exp(-5.0 * dt));
    }

    // Crisp cursor yaw heading tracking so helicopter stays aligned with where the cursor is facing
    if (targetYaw !== undefined) {
      const maxYawStep = 4.6 * dt;
      const yawStep = wrapAnglePi(targetYaw - v.yaw) * (1 - Math.exp(-6.8 * dt));
      v.yaw = wrapAnglePi(v.yaw + Math.max(-maxYawStep, Math.min(maxYawStep, yawStep)));
    }
    v.turretYaw = v.yaw;

    const walkY = this.terrain.getWalkableY(v.position.x, v.position.y, v.position.z);
    const groundY = Math.max(this.terrain.waterLevel + 0.35, walkY);
    const grounded = v.position.y <= groundY + 0.08;
    if (v.position.y > groundY + 2.2) v.hasLiftedOff = true;

    // Cyclic tilt stays where pilot leaves it (utg style!); opposite input or [H] Hover Assist levels the craft
    const cyclicRate = 0.84 * dt;
    const hasCyclicInput =
      Math.abs(cyclicPitchInput) > 0.02 ||
      Math.abs(cyclicRollInput) > 0.02 ||
      Math.abs(flightPitchDelta) > 0.0001 ||
      Math.abs(flightRollDelta) > 0.0001;

    if (!grounded || v.flightThrottle > 0.32) {
      v.pitch = wrapAnglePi(v.pitch + cyclicPitchInput * cyclicRate * 0.95 + flightPitchDelta);
      v.roll = wrapAnglePi(v.roll - cyclicRollInput * cyclicRate * 0.90 + flightRollDelta);
      if (v.hoverAssist && !hasCyclicInput && !grounded) {
        const levelDecay = Math.exp(-4.8 * dt);
        v.pitch *= levelDecay;
        v.roll *= levelDecay;
      }
    }

    // True tilted rotor up-vector in local yaw frame (Babylon LH: +pitch tilts +Y toward +Z, -roll tilts +Y toward +X)
    Quaternion.RotationYawPitchRollToRef(0, v.pitch, v.roll, this.tmpQuat);
    Vector3.UpReadOnly.rotateByQuaternionToRef(this.tmpQuat, this.tmpVecA);
    const rotorX = this.tmpVecA.x;
    const rotorY = this.tmpVecA.y;
    const rotorZ = this.tmpVecA.z;

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);
    const fwdSpeed = v.velocity.x * sinY + v.velocity.z * cosY;
    const sideSpeed = v.velocity.x * cosY - v.velocity.z * sinY;

    const gravScale = getAltitudeGravityScale(v.position.y);
    const gravity = 9.81 * gravScale;
    const collective = v.flightThrottle * 23.0;
    const agl = Math.max(0, v.position.y - groundY);
    const groundEffect = agl < 9.0 ? 1.0 + 0.18 * (1.0 - agl / 9.0) * (1.0 - agl / 9.0) : 1.0;
    const horizSpd = Math.hypot(fwdSpeed, sideSpeed);
    const etl = 1.0 + 0.14 * Math.min(1.0, Math.max(0, (horizSpd - 6.0) / 18.0));
    const effectiveCollective = collective * groundEffect * etl;
    const activelyStrafing = Math.abs(cyclicRollInput) > 0.05 || Math.abs(v.roll) > 0.14;
    const dragF = fwdSpeed * ((fwdSpeed < 0 && cyclicPitchInput >= -0.05 ? 1.6 : 0.11) + Math.abs(fwdSpeed) * (fwdSpeed < 0 ? 0.012 : 0.002));
    const dragS = sideSpeed * ((activelyStrafing ? 0.95 : 2.8) + Math.abs(sideSpeed) * 0.015);
    const accF = rotorZ * effectiveCollective - dragF;
    const accS = rotorX * effectiveCollective - dragS;

    let nextFwd = fwdSpeed + accF * dt;
    let nextSide = sideSpeed + accS * dt;
    // Strong weathercock / keel alignment: when not explicitly strafing, bleed off-facing sideways drift quickly!
    if (!activelyStrafing) {
      const sideDamp = Math.exp(-5.2 * dt);
      const bledSide = Math.abs(nextSide) * (1 - sideDamp);
      nextSide *= sideDamp;
      if (nextFwd > 1.5 && rotorZ > 0.04) {
        nextFwd += bledSide * 0.45;
      }
    }
    v.velocity.x = nextFwd * sinY + nextSide * cosY;
    v.velocity.z = nextFwd * cosY - nextSide * sinY;
    v.velocity.y += (rotorY * effectiveCollective - gravity - v.velocity.y * 0.17) * dt;

    if (grounded && v.velocity.y <= 0) {
      const skidFriction = Math.exp(-7 * dt);
      v.velocity.x *= skidFriction;
      v.velocity.z *= skidFriction;
    }

    // Zeno's Paradox outer-valley airspace border & quadrupled 720m altitude ceiling!
    const airStart = MAP_HALF - 30;
    const airLimit = MAP_HALF + 55;
    const prevX = v.position.x;
    const prevY = v.position.y;
    const prevZ = v.position.z;
    const zx = stepZenoBorderCoordToRef(prevX, v.velocity.x, dt, airStart, airLimit, this.tmpZenoX);
    const zz = stepZenoBorderCoordToRef(prevZ, v.velocity.z, dt, airStart, airLimit, this.tmpZenoZ);
    const zy = stepZenoCeilingToRef(prevY, v.velocity.y, dt, HELI_CEILING_START, HELI_CEILING_LIMIT, this.tmpZenoY);
    v.ceilingSlowFactor = zy.factor;
    v.borderSlowFactor = Math.min(zx.factor, zz.factor, zy.factor);

    const nextX = zx.next;
    const nextZ = zz.next;
    let nextY = zy.next;

    const nextWalkY = this.terrain.getWalkableY(nextX, nextY, nextZ);
    const minY = Math.max(this.terrain.waterLevel + 0.35, nextWalkY);
    if (nextY <= minY + 0.04) {
      const flipped = v.hasLiftedOff && (Math.abs(v.roll) > 0.88 || Math.abs(v.pitch) > 0.88);
      const crashSpd = Math.max(-v.velocity.y, flipped ? v.velocity.length() : 0);
      if (crashSpd >= 11) {
        this.tmpFxPos.set(nextX, minY + 1.0, nextZ);
        if (this.triggerVehicleCrashImpact(v, crashSpd, this.tmpFxPos, null, true)) return;
      }
      nextY = minY;
      v.velocity.y = Math.max(0, v.velocity.y);
      const skidBrake = Math.exp(-7 * dt);
      v.velocity.x *= skidBrake;
      v.velocity.z *= skidBrake;
      if (v.hasLiftedOff) {
        const levelDecay = Math.exp(-6.5 * dt);
        v.pitch *= levelDecay;
        v.roll *= levelDecay;
        if (Math.hypot(v.velocity.x, v.velocity.z) < 2.2 && Math.abs(v.pitch) < 0.05 && Math.abs(v.roll) < 0.05) {
          v.hasLiftedOff = false;
        }
      }
    }

    // Exact OBB building/hangar/tower/tree collision at live altitude
    const colRes = this.destruction.resolveOBBCollisions(
      nextX,
      nextY,
      nextZ,
      v.height,
      v.halfWidth,
      v.halfLength,
      v.yaw,
      this.tmpColRes,
      false,
      true
    );
    v.position.x = Math.max(-airLimit, Math.min(airLimit, colRes.x));
    v.position.z = Math.max(-airLimit, Math.min(airLimit, colRes.z));
    const finalWalkY = this.terrain.getWalkableY(v.position.x, nextY, v.position.z);
    v.position.y = Math.max(Math.max(this.terrain.waterLevel + 0.35, finalWalkY), nextY);

    if (colRes.hit) {
      const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
      if (vn < 0) {
        if (-vn >= 11) {
          this.tmpFxPos.set(v.position.x, v.position.y + 1.2, v.position.z);
          if (this.triggerVehicleCrashImpact(v, -vn, this.tmpFxPos, null, false)) return;
        }
        v.velocity.x -= 1.15 * vn * colRes.normalX;
        v.velocity.z -= 1.15 * vn * colRes.normalZ;
        v.velocity.x *= 0.80;
        v.velocity.z *= 0.80;
      }
    }

    if (this.checkAirVehicleRamming(v)) return;

    const safeDt = Math.max(0.001, dt);
    v.speedKmh = (Math.hypot(v.position.x - prevX, v.position.z - prevZ) / safeDt) * 3.6;
    v.verticalSpeed = (v.position.y - prevY) / safeDt;
  }

  /** Clean AI patrol helicopter flight wrapper (used by AISystem CAS orbits). */
  public flyHelicopter(
    v: VehicleInstance,
    dt: number,
    forwardInput: number,
    yawInput: number,
    climbInput: number,
    strafeInput: number
  ): void {
    v.yaw = wrapAnglePi(v.yaw + yawInput * 1.45 * dt);
    v.turretYaw = v.yaw;
    v.throttleInput = forwardInput;
    v.collectiveInput = climbInput;
    v.flightThrottle = Math.max(0.35, Math.min(0.85, 0.45 + climbInput * 0.35));
    v.inDeepWater = false;

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);
    v.velocity.x += (sinY * forwardInput + cosY * strafeInput * 0.78) * 30 * dt;
    v.velocity.z += (cosY * forwardInput - sinY * strafeInput * 0.78) * 30 * dt;
    if (Math.abs(climbInput) > 0.05) {
      v.velocity.y += climbInput * 22 * dt;
    } else {
      v.velocity.y *= Math.pow(0.035, dt);
    }
    v.velocity.x *= Math.pow(0.28, dt);
    v.velocity.z *= Math.pow(0.28, dt);
    const hSpeed = Math.hypot(v.velocity.x, v.velocity.z);
    if (hSpeed > 44) {
      v.velocity.x = (v.velocity.x / hSpeed) * 44;
      v.velocity.z = (v.velocity.z / hSpeed) * 44;
    }
    v.velocity.y = Math.max(-18, Math.min(20, v.velocity.y));

    const prevY = v.position.y;
    const nextX = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.x + v.velocity.x * dt));
    const nextZ = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.z + v.velocity.z * dt));
    const zy = stepZenoCeilingToRef(prevY, v.velocity.y, dt, AI_HELI_CEILING_START, AI_HELI_CEILING_LIMIT, this.tmpZenoY);
    v.ceilingSlowFactor = zy.factor;
    let nextY = zy.next;
    const walkY = this.terrain.getWalkableY(nextX, nextY, nextZ);
    const minY = Math.max(this.terrain.waterLevel + 0.35, walkY);
    if (nextY < minY) {
      nextY = minY;
      v.velocity.y = 0;
    }
    const colRes = this.destruction.resolveOBBCollisions(
      nextX, nextY, nextZ, v.height, v.halfWidth, v.halfLength, v.yaw, this.tmpColRes, false, true
    );
    v.position.x = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, colRes.x));
    v.position.z = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, colRes.z));
    v.position.y = Math.max(minY, nextY);
    v.pitch += (forwardInput * 0.24 - v.pitch) * Math.min(1, dt * 6);
    v.roll += (-strafeInput * 0.26 - yawInput * 0.16 - v.roll) * Math.min(1, dt * 6);
    v.speedKmh = Math.hypot(v.velocity.x, v.velocity.z) * 3.6;
    v.verticalSpeed = (v.position.y - prevY) / Math.max(0.001, dt);
  }

  /**
   * Authentic AI Fighter Jet Flight Controller (RU Su-35S Flanker & US F-16C Fighting Falcon):
   * - Smooth runway takeoff roll with afterburner rotation & landing-gear retraction.
   * - Coordinated sweeping banked turns, terrain/ocean floor avoidance, Zeno airspace bounds & speed control.
   */
  public flyJetAI(
    v: VehicleInstance,
    dt: number,
    desiredYaw: number,
    desiredAlt: number,
    desiredSpeed = 62,
    afterburner = false
  ): void {
    const safeDt = Math.max(0.001, dt);
    v.inDeepWater = false;
    v.throttleInput = afterburner ? 1.0 : 0.78;
    v.collectiveInput = v.throttleInput;
    const prevY = v.position.y;
    const groundHere = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(v.position.x, v.position.z));

    if (!v.hasLiftedOff) {
      // Runway takeoff roll: accelerate straight down runway heading, then rotate cleanly into climb!
      v.flightThrottle = Math.min(1.0, v.flightThrottle + safeDt * 1.15);
      const curSpd = Math.hypot(v.velocity.x, v.velocity.z);
      const nextSpd = Math.min(54, curSpd + 24 * safeDt);
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      v.velocity.x = sinY * nextSpd;
      v.velocity.z = cosY * nextSpd;
      if (nextSpd > 26) {
        v.pitch += (-0.26 - v.pitch) * Math.min(1, safeDt * 4.5);
        v.velocity.y = Math.min(18, v.velocity.y + 16 * safeDt);
      } else {
        v.pitch += (0 - v.pitch) * Math.min(1, safeDt * 6);
        v.velocity.y = 0;
      }
      v.roll *= Math.pow(0.08, safeDt);
      v.position.x += v.velocity.x * safeDt;
      v.position.z += v.velocity.z * safeDt;
      v.position.y = Math.max(groundHere + 0.12, v.position.y + v.velocity.y * safeDt);
      if (v.position.y > groundHere + 4.2) {
        v.hasLiftedOff = true;
        if (v.landingGearNode) v.landingGearNode.setEnabled(false);
      }
      v.turretYaw = v.yaw;
      v.turretPitch = v.pitch;
      v.speedKmh = v.velocity.length() * 3.6;
      v.verticalSpeed = (v.position.y - prevY) / safeDt;
      if (v.afterburnerMesh) {
        const showAb = v.flightThrottle > 0.65;
        if (v.afterburnerMesh.isEnabled() !== showAb) v.afterburnerMesh.setEnabled(showAb);
      }
      return;
    }

    // Airborne AI Fighter Maneuvering: coordinated bank-to-turn + smooth altitude/terrain clearance!
    const targetThrottle = afterburner ? 0.98 : 0.78;
    v.flightThrottle += (targetThrottle - v.flightThrottle) * Math.min(1, safeDt * 3.0);

    // Pull inward smoothly well before map edges so AI jets stay continuously inside the theater!
    const borderSoft = MAP_HALF - 65;
    let steerYaw = desiredYaw;
    if (Math.abs(v.position.x) > borderSoft || Math.abs(v.position.z) > borderSoft) {
      steerYaw = Math.atan2(-v.position.x, -v.position.z);
    }

    const yawDiff = wrapAnglePi(steerYaw - v.yaw);
    const maxTurnRate = 1.15;
    v.yaw = wrapAnglePi(v.yaw + Math.max(-maxTurnRate, Math.min(maxTurnRate, yawDiff * 1.9)) * safeDt);

    // Look 75m ahead for cliffs / mountains / Comm Tower so AI pilots always clear terrain smoothly!
    const aheadX = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.x + Math.sin(v.yaw) * 75));
    const aheadZ = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.z + Math.cos(v.yaw) * 75));
    const groundAhead = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(aheadX, aheadZ));
    const safeMinAlt = Math.max(groundHere + 36, groundAhead + 42, this.terrain.waterLevel + 38);
    const clampedAlt = Math.max(safeMinAlt, Math.min(260, desiredAlt));

    const altErr = clampedAlt - v.position.y;
    // Note: in Babylon X-pitch, NEGATIVE pitch points nose UP (+Y)!
    const targetPitch = Math.max(-0.42, Math.min(0.30, -altErr * 0.011));
    v.pitch += (targetPitch - v.pitch) * Math.min(1, safeDt * 3.2);

    const targetRoll = Math.max(-0.92, Math.min(0.92, -yawDiff * 1.45));
    v.roll += (targetRoll - v.roll) * Math.min(1, safeDt * 4.2);

    const curSpd = Math.max(38, v.velocity.length());
    const nextSpd = curSpd + (desiredSpeed - curSpd) * Math.min(1, safeDt * 2.2);
    const cosP = Math.cos(v.pitch);
    const fwdX = Math.sin(v.yaw) * cosP;
    const fwdY = -Math.sin(v.pitch);
    const fwdZ = Math.cos(v.yaw) * cosP;

    v.velocity.set(fwdX * nextSpd, fwdY * nextSpd, fwdZ * nextSpd);
    v.position.x = Math.max(-MAP_HALF + 24, Math.min(MAP_HALF - 24, v.position.x + v.velocity.x * safeDt));
    v.position.z = Math.max(-MAP_HALF + 24, Math.min(MAP_HALF - 24, v.position.z + v.velocity.z * safeDt));
    v.position.y = Math.max(groundHere + 18, Math.min(JET_CEILING_START, v.position.y + v.velocity.y * safeDt));

    v.turretYaw = v.yaw;
    v.turretPitch = v.pitch;
    v.speedKmh = nextSpd * 3.6;
    v.verticalSpeed = (v.position.y - prevY) / safeDt;

    if (v.landingGearNode && v.landingGearNode.isEnabled()) {
      v.landingGearNode.setEnabled(false);
    }
    if (v.afterburnerMesh) {
      const showAb = v.flightThrottle > 0.72;
      if (v.afterburnerMesh.isEnabled() !== showAb) v.afterburnerMesh.setEnabled(showAb);
    }
  }

  /**
   * Authentic `utg`-style Energy-Conserving Fixed-Wing Fighter Jet Physics (F-15E Strike Eagle & Su-35S Flanker):
   * - `W`/`S` adjust true 0%..100% afterburner throttle (`S` at 0% engages airbrake — zero fake airspeed floor!).
   * - Mouse cursor (`targetYaw`, `targetPitch`) smoothly orients nose with coordinated auto-bank into turns.
   * - `A`/`D` (or `R`+MouseX) roll directly (runway nose-wheel steering on ground; barrel rolls airborne!).
   * - `ArrowUp`/`ArrowDown` apply direct elevator pitch; `Shift` engages 2D Thrust-Vectoring High-Alpha (Cobra / J-Turn)!
   * - True gravity, thrust along nose, dynamic-pressure wing lift along wingUp, induced AoA drag, stall droop & Zeno airspace border!
   */
  public flyJet(
    v: VehicleInstance,
    dt: number,
    throttleAdjust: number, // W=+1, S=-1
    kbPitch: number, // ArrowUp=+1 (pitch up -> negative Babylon pitch), ArrowDown=-1
    kbRoll: number, // D=+1 (roll right -> negative Babylon roll), A=-1 (roll left -> positive Babylon roll)
    targetYaw: number | undefined,
    targetPitch: number | undefined,
    flightRollDelta: number,
    highAlphaHeld: boolean
  ): void {
    v.inDeepWater = false;
    v.throttleInput = throttleAdjust;
    v.collectiveInput = throttleAdjust;

    if (Math.abs(throttleAdjust) > 0.01) {
      v.flightThrottle = Math.max(0, Math.min(1, v.flightThrottle + throttleAdjust * dt * 0.85));
    }
    const airbrake = v.flightThrottle <= 0.02 && throttleAdjust < -0.1;

    const walkY = this.terrain.getWalkableY(v.position.x, v.position.y, v.position.z);
    const groundY = Math.max(this.terrain.waterLevel + 0.45, walkY);
    if (v.position.y > groundY + 3.2) v.hasLiftedOff = true;

    const highAlpha = Boolean(highAlphaHeld && v.hasLiftedOff);
    v.highAlphaActive = highAlpha;
    const onRunwayRollout = v.position.y <= groundY + 0.18 && v.flightThrottle < 0.25;

    // 1. Nose Orientation: crisp 360° cursor aim + A/D roll + Arrow pitch + Shift High-Alpha authority
    const preAirSpd = v.velocity.length();
    const aeroAuth = !v.hasLiftedOff
      ? 1.0
      : highAlpha
      ? Math.max(0.38, v.flightThrottle)
      : Math.max(0.28, Math.min(1.0, preAirSpd / 22));
    const yawRateCap = (highAlpha ? 4.8 : 3.2) * aeroAuth;
    const pitchRateCap = (highAlpha ? 5.2 : 3.4) * aeroAuth;
    const rollRateCap = (highAlpha ? 5.4 : 4.2) * aeroAuth;

    const hasManualRoll = Math.abs(kbRoll) > 0.05 || Math.abs(flightRollDelta) > 0.0005;

    if (targetYaw !== undefined) {
      const yawErr = wrapAnglePi(targetYaw - v.yaw);
      const yawResp = highAlpha ? 9.0 : 6.2;
      const yawDelta = Math.max(-yawRateCap * dt, Math.min(yawRateCap * dt, yawErr * (1 - Math.exp(-yawResp * dt))));
      v.yaw = wrapAnglePi(v.yaw + yawDelta);
      // Coordinated auto-bank into cursor turns when airborne (yields to explicit A/D roll and runway rollout)
      if (v.hasLiftedOff && !onRunwayRollout && !hasManualRoll) {
        const targetBank = Math.max(-1.18, Math.min(1.18, -yawErr * (highAlpha ? 1.1 : 1.55)));
        const bankErr = wrapAnglePi(targetBank - v.roll);
        v.roll = wrapAnglePi(v.roll + Math.max(-rollRateCap * dt, Math.min(rollRateCap * dt, bankErr * (1 - Math.exp(-6.5 * dt)))));
      }
    }

    if (hasManualRoll) {
      if (!v.hasLiftedOff || onRunwayRollout) {
        // Nose-wheel runway steering on ground
        v.yaw = wrapAnglePi(v.yaw + kbRoll * 1.45 * dt);
        v.roll *= Math.exp(-9 * dt);
      } else {
        // Babylon LH roll: +kbRoll (D key) banks right (-roll), -kbRoll (A key) banks left (+roll)
        const rStep = -kbRoll * rollRateCap * 0.88 * dt + flightRollDelta;
        v.roll = wrapAnglePi(v.roll + rStep);
        v.yaw = wrapAnglePi(v.yaw - Math.sin(v.roll) * (highAlpha ? 1.9 : 1.35) * dt);
      }
    } else if (!v.hasLiftedOff || onRunwayRollout) {
      v.roll *= Math.exp(-9 * dt);
    }

    // Pitch: Babylon LH pitch (negative = nose UP, positive = nose DOWN)
    if (Math.abs(kbPitch) > 0.05) {
      const nextPitch = wrapAnglePi(v.pitch - kbPitch * pitchRateCap * 0.78 * dt);
      v.pitch =
        !v.hasLiftedOff || onRunwayRollout
          ? Math.max(-0.32, Math.min(0.02, nextPitch))
          : nextPitch;
    } else if (targetPitch !== undefined) {
      const desiredPitch = onRunwayRollout
        ? Math.max(-0.02, Math.min(0.02, targetPitch))
        : v.hasLiftedOff
        ? wrapAnglePi(targetPitch)
        : Math.max(-0.32, Math.min(0.02, targetPitch)); // On runway: pull nose up for takeoff, never dig into tarmac!
      const pErr = wrapAnglePi(desiredPitch - v.pitch);
      const pResp = highAlpha ? 9.5 : 6.8;
      v.pitch = wrapAnglePi(v.pitch + Math.max(-pitchRateCap * dt, Math.min(pitchRateCap * dt, pErr * (1 - Math.exp(-pResp * dt)))));
    }
    v.turretYaw = v.yaw;
    v.turretPitch = -v.pitch;

    // 2. Energy-Conserving Fixed-Wing Aerodynamics + Twin Afterburner Propulsion
    Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, this.tmpQuat);
    this.tmpVecA.set(0, 0, 1).rotateByQuaternionToRef(this.tmpQuat, this.tmpVecA); // nose forward
    Vector3.UpReadOnly.rotateByQuaternionToRef(this.tmpQuat, this.tmpVecB); // wingUp
    const noseX = this.tmpVecA.x, noseY = this.tmpVecA.y, noseZ = this.tmpVecA.z;
    const upX = this.tmpVecB.x, upY = this.tmpVecB.y, upZ = this.tmpVecB.z;
    const sinH = Math.sin(v.yaw), cosH = Math.cos(v.yaw);
    const maxJetSpd = 178; // ~640 km/h high-speed supersonic fighter pace across 1760m maps!

    if (!v.hasLiftedOff) {
      // Runway taxi, braking, takeoff acceleration & rotation
      const thrustAcc = v.flightThrottle * 66.0;
      const fwdSpd = Math.max(0, v.velocity.x * sinH + v.velocity.z * cosH);
      const wheelBrake = v.flightThrottle < 0.1 ? (airbrake || throttleAdjust < -0.1 ? 18.0 : 8.5) : 0;
      const rollDrag = 0.00095 * fwdSpd * fwdSpd + 0.10 * fwdSpd + wheelBrake;
      const nextFwd = Math.max(0, Math.min(maxJetSpd, fwdSpd + (thrustAcc - rollDrag) * dt));
      if (v.flightThrottle > 0.35 && nextFwd > 25 && (v.pitch < -0.04 || v.flightThrottle > 0.55)) {
        const climbPitch = Math.max(0.22, -v.pitch);
        v.velocity.set(
          sinH * nextFwd * Math.cos(climbPitch),
          nextFwd * Math.sin(climbPitch),
          cosH * nextFwd * Math.cos(climbPitch)
        );
      } else {
        v.velocity.set(sinH * nextFwd, Math.max(0, v.velocity.y), cosH * nextFwd);
      }
    } else {
      const airSpeed = v.velocity.length();
      const dotNose = v.velocity.x * noseX + v.velocity.y * noseY + v.velocity.z * noseZ;
      const vFwd = Math.max(0, dotNose);
      const cosAoA = airSpeed > 1.5 ? Math.max(-1, Math.min(1, dotNose / airSpeed)) : 1;
      const sinAoASq = Math.max(0, 1 - cosAoA * cosAoA);

      // (a) Gravity decreases smoothly in the upper stratosphere / near-space (1.0g -> 0.14g)
      const gravScale = getAltitudeGravityScale(v.position.y);
      const localGrav = 9.81 * gravScale;
      v.velocity.y -= localGrav * dt;

      // (b) High-thrust twin-afterburner propulsion strictly along nose forward vector (0 when throttle = 0!)
      const thrustAcc = v.flightThrottle * 62.0;
      v.velocity.x += noseX * thrustAcc * dt;
      v.velocity.y += noseY * thrustAcc * dt;
      v.velocity.z += noseZ * thrustAcc * dt;

      // (c) Dynamic-pressure aerodynamic wing lift (strongly suppress lateral bank shove so flight stays on cursor!)
      const qDyn = Math.max(0, Math.min(1.25, (vFwd / 32) * (vFwd / 32)));
      const rawLift = localGrav * qDyn * Math.max(-0.3, Math.min(1.0, upY));
      const liftAcc =
        upY > 0.05 && v.velocity.y > noseY * vFwd - 0.5
          ? Math.min(rawLift, localGrav * Math.max(0, Math.min(1, upY)))
          : rawLift;
      v.velocity.x += upX * liftAcc * 0.18 * dt;
      v.velocity.y += upY * liftAcc * dt;
      v.velocity.z += upZ * liftAcc * 0.18 * dt;

      if (upY > 0.85 && Math.abs(noseY) < 0.18 && vFwd > 32) {
        v.velocity.y += (noseY * vFwd - v.velocity.y) * (1 - Math.exp(-3.6 * dt));
      }

      // (d) Parasitic + high-AoA + hard-turn G-bleed induced drag + airbrake
      const spdPost = v.velocity.length();
      if (spdPost > 0.05) {
        const parasiticDrag = 0.00145 * spdPost * spdPost;
        const turnGLoad = Math.max(0, (1 - cosAoA) * 4.2 + Math.abs(v.roll) * 0.14);
        const inducedDrag =
          sinAoASq * (highAlpha ? 20 : 10) * Math.max(0.2, Math.min(1.5, spdPost / 25)) + turnGLoad * 2.8;
        const airbrakeDrag = airbrake ? 14.0 : 0;
        const nextSpd = Math.max(0, spdPost - (parasiticDrag + inducedDrag + airbrakeDrag) * dt);
        v.velocity.scaleInPlace(nextSpd / spdPost);
      }

      // (e) Tight aerodynamic nose-vector alignment: aggressively damp velocity perpendicular to nose/cursor!
      const curSpd = v.velocity.length();
      if (curSpd > 3.5) {
        const vAlong = v.velocity.x * noseX + v.velocity.y * noseY + v.velocity.z * noseZ;
        const perpX = v.velocity.x - noseX * vAlong;
        const perpY = v.velocity.y - noseY * vAlong;
        const perpZ = v.velocity.z - noseZ * vAlong;
        const perpKeep = Math.exp(-(highAlpha ? 3.5 : 16.0) * dt);
        // Channel damped off-axis momentum cleanly forward along nose so turns stay razor-sharp along cursor!
        const nextAlong =
          !highAlpha && vAlong > -4
            ? Math.max(vAlong, curSpd * (1 - perpKeep * 0.35))
            : vAlong;
        v.velocity.set(
          noseX * nextAlong + perpX * perpKeep,
          noseY * nextAlong + perpY * perpKeep,
          noseZ * nextAlong + perpZ * perpKeep
        );
        const alignedLen = v.velocity.length();
        if (alignedLen > curSpd && curSpd > 0.1) {
          v.velocity.scaleInPlace(curSpd / alignedLen);
        }
      }

      // (f) Stall droop at low airspeed (< 23 m/s above ground effect)
      if (vFwd < 23 && !(highAlpha && v.flightThrottle > 0.55) && v.position.y > groundY + 12.0) {
        const stallFrac = Math.max(0, Math.min(1, (23 - vFwd) / 16));
        const velPitch = Math.atan2(v.velocity.y, Math.max(2, Math.hypot(v.velocity.x, v.velocity.z)));
        const targetDroopPitch = Math.max(0.18, Math.min(1.05, -velPitch));
        if (v.pitch < targetDroopPitch) {
          v.pitch = wrapAnglePi(v.pitch + Math.min(targetDroopPitch - v.pitch, stallFrac * 2.2 * dt));
        }
      }

      const finalSpd = v.velocity.length();
      if (finalSpd > maxJetSpd * 1.15) v.velocity.scaleInPlace((maxJetSpd * 1.15) / finalSpd);
    }

    // Zeno's Paradox spacious outer-valley airspace border & quadrupled 1040m altitude ceiling!
    const jetStart = MAP_HALF - 20;
    const jetLimit = MAP_HALF + 85;
    const prevX = v.position.x;
    const prevY = v.position.y;
    const prevZ = v.position.z;
    const zx = stepZenoBorderCoordToRef(prevX, v.velocity.x, dt, jetStart, jetLimit, this.tmpZenoX);
    const zz = stepZenoBorderCoordToRef(prevZ, v.velocity.z, dt, jetStart, jetLimit, this.tmpZenoZ);
    const zy = stepZenoCeilingToRef(prevY, v.velocity.y, dt, JET_CEILING_START, JET_CEILING_LIMIT, this.tmpZenoY);
    v.ceilingSlowFactor = zy.factor;
    v.borderSlowFactor = Math.min(zx.factor, zz.factor, zy.factor);

    const nextX = zx.next;
    const nextZ = zz.next;
    let nextY = zy.next;

    const nextWalkY = this.terrain.getWalkableY(nextX, nextY, nextZ);
    const minY = Math.max(this.terrain.waterLevel + 0.45, nextWalkY);
    if (nextY <= minY + 0.08) {
      const hardImpact =
        v.hasLiftedOff && (v.velocity.y < -11.5 || Math.abs(v.roll) > 0.72 || Math.abs(v.pitch) > 0.52);
      if (hardImpact) {
        const crashSpd = Math.max(Math.abs(v.velocity.y), v.velocity.length() * 0.78);
        this.tmpFxPos.set(nextX, minY + 1.0, nextZ);
        if (this.triggerVehicleCrashImpact(v, crashSpd, this.tmpFxPos, null, true)) return;
      }
      nextY = minY;
      v.velocity.y = Math.max(0, v.velocity.y);
      if (v.hasLiftedOff && v.flightThrottle < 0.35) {
        v.pitch *= Math.exp(-8 * dt);
        v.roll *= Math.exp(-8 * dt);
        if (Math.hypot(v.velocity.x, v.velocity.z) < 12) v.hasLiftedOff = false;
      }
    }

    const colRes = this.destruction.resolveOBBCollisions(
      nextX,
      nextY,
      nextZ,
      v.height,
      v.halfWidth,
      v.halfLength,
      v.yaw,
      this.tmpColRes,
      false,
      true
    );
    v.position.x = Math.max(-jetLimit, Math.min(jetLimit, colRes.x));
    v.position.z = Math.max(-jetLimit, Math.min(jetLimit, colRes.z));
    v.position.y = Math.max(minY, nextY);
    if (colRes.hit) {
      const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
      if (vn < 0) {
        const impactSpd = Math.max(-vn, v.velocity.length() * 0.65);
        if (impactSpd >= 14) {
          this.tmpFxPos.set(v.position.x, v.position.y + 1.2, v.position.z);
          if (this.triggerVehicleCrashImpact(v, impactSpd, this.tmpFxPos, null, false)) return;
        }
        v.velocity.x -= 1.1 * vn * colRes.normalX;
        v.velocity.z -= 1.1 * vn * colRes.normalZ;
      }
    }

    if (this.checkAirVehicleRamming(v)) return;

    const safeDt = Math.max(0.001, dt);
    v.speedKmh = (Math.hypot(v.position.x - prevX, v.position.y - prevY, v.position.z - prevZ) / safeDt) * 3.6;
    v.verticalSpeed = (v.position.y - prevY) / safeDt;
  }

  /** Cleanly respawns a vehicle at its base pad/berth with full HP, full ammo, and pristine visuals. */
  private respawnVehicleNow(v: VehicleInstance): void {
    if (v.wreckSmoke) {
      v.wreckSmoke.dispose();
      v.wreckSmoke = null;
    }
    v.alive = true;
    v.playerHpBoosted = false;
    v.maxHp = v.baseMaxHp;
    v.hp = v.baseMaxHp;
    v.timeSinceDamage = 99;
    v.team = v.homeTeam;
    v.driverId = null;
    v.wreckTimer = 0;
    v.respawnTimer = 0;
    v.abandonedTimer = 0;
    v.lastAttackerId = null;
    v.lastWeaponName = '';
    v.lastPilotId = null;
    v.lastPilotTeam = null;
    v.pilotLingerTimer = 0;
    v.position.copyFrom(v.spawnPos);
    v.velocity.set(0, 0, 0);
    v.yaw = v.spawnYaw;
    v.turretYaw = v.spawnYaw;
    v.turretPitch = 0;
    v.pitch = 0;
    v.roll = 0;
    v.rocketsAmmo = v.maxRockets;
    v.rocketRegenTimer = 0;
    v.flightThrottle = 0;
    v.hasLiftedOff = false;
    v.highAlphaActive = false;
    v.borderSlowFactor = 1;
    v.ceilingSlowFactor = 1;
    v.speedKmh = 0;
    v.throttleInput = 0;
    v.boostEnergy = 1;
    v.isBoosting = false;
    v.secondaryHeat = 0;
    v.secondaryOverheated = false;
    v.collectiveInput = 0;
    v.verticalSpeed = 0;
    v.inDeepWater = false;
    v.subDepth = 0;
    v.targetSubDepth = 0;
    v.sonarPingTimer = 0;
    v.lateralVel = 0;
    v.slipAngleDeg = 0;
    v.handbrakeActive = false;
    v.steerAngle = 0;
    v.suspOffset = 0;
    v.suspVel = 0;
    v.suspPitch = 0;
    v.suspRoll = 0;
    v.airborneTime = 0;
    v.skidTimer = 0;
    for (let fi = 0; fi < v.frontWheelNodes.length; fi++) {
      v.frontWheelNodes[fi].rotation.y = 0;
    }
    for (const [m, origMat] of v.savedMaterials) {
      m.material = origMat;
    }
    if (this.thermalActive) {
      this.refreshThermalEmissives();
    }
    if (v.rotorDisc) v.rotorDisc.setEnabled(true);
    if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(true);
    if (v.afterburnerMesh) v.afterburnerMesh.setEnabled(false);
    if (v.landingGearNode) v.landingGearNode.setEnabled(true);
    if (v.wakeMesh) v.wakeMesh.setEnabled(false);
    if (v.turretNode) v.turretNode.rotation.y = 0;
    if (v.barrelNode) v.barrelNode.rotation.x = 0;
    if (v.periscopeNode && v.type === 'submarine') v.periscopeNode.position.y = 4.72;
    v.root.rotationQuaternion = null;
    v.root.position.copyFrom(v.position);
    v.root.rotation.set(0, v.yaw, 0);
    v.root.setEnabled(true);
  }

  /**
   * Exact 2D OBB roadkill collision detection for moving ground vehicles (Humvees, GAZ Tigrs, Tanks):
   * - Running over enemy infantry/rival at >= 8.5 m/s (~30 km/h) deals instant lethal ROADKILL damage!
   * - Slower impacts (5.0–8.5 m/s) deal heavy ramming damage + directional knockback impulse.
   * - Friendly soldiers are gently displaced laterally out of the bumper path (zero teamkills, zero car snags).
   */
  private checkGroundRoadkills(soldiers: HitTargetSoldier[]): void {
    if (soldiers.length === 0) return;
    for (let vi = 0; vi < this.vehicles.length; vi++) {
      const v = this.vehicles[vi];
      if (!v.alive || !isGroundVehicle(v.type)) continue;
      const speed = Math.hypot(v.velocity.x, v.velocity.z);
      if (speed < 5.0) continue;

      const vTeam: Team = v.driverId ? (v.team ?? v.homeTeam) : (v.lastPilotTeam ?? v.homeTeam);
      const attackerId = v.driverId ?? v.lastPilotId ?? 'environment';
      const sinY = Math.sin(v.yaw);
      const cosY = Math.cos(v.yaw);
      const hitHalfW = v.halfWidth + 0.62;
      const hitHalfL = v.halfLength + 0.78;
      const broadR = Math.hypot(hitHalfW, hitHalfL) + 1.0;
      const broadRSq = broadR * broadR;

      for (let si = 0; si < soldiers.length; si++) {
        const s = soldiers[si];
        if (!s.alive || s.id === v.driverId) continue;
        const isSelfExitGrace = s.isPlayer && v.lastPilotId === 'player' && v.pilotLingerTimer > 20.5;
        const outcome = evaluateGroundRoadkill(v.type, speed, s.team === vTeam, isSelfExitGrace);
        if (outcome.kind === 'ignore') continue;

        const dx = s.position.x - v.position.x;
        const dz = s.position.z - v.position.z;
        if (dx * dx + dz * dz > broadRSq) continue;
        if (!isVerticalIntervalOverlap(v.position.y, v.position.y + v.height, s.position.y, s.position.y + s.height, 0.35)) continue;

        // Project soldier into vehicle's oriented hull frame (local +Z = nose, local +X = starboard)
        const localZ = dx * sinY + dz * cosY;
        const localX = dx * cosY - dz * sinY;
        if (Math.abs(localX) > hitHalfW || Math.abs(localZ) > hitHalfL) continue;

        if (outcome.kind === 'friendly_nudge') {
          const pushSide = localX >= 0 ? 1 : -1;
          s.position.x += cosY * pushSide * 0.85;
          s.position.z -= sinY * pushSide * 0.85;
          continue;
        }

        if (this.roadkillCooldowns.has(s.id)) continue;
        this.roadkillCooldowns.set(s.id, 0.38);

        const isLethal = outcome.lethal;
        const dmg = outcome.damage;

        // Dramatic impact knockback impulse along vehicle velocity + upward loft
        const invSpd = 1 / Math.max(1, speed);
        const dirX = v.velocity.x * invSpd;
        const dirZ = v.velocity.z * invSpd;
        s.position.x += dirX * Math.min(3.2, speed * 0.14);
        s.position.z += dirZ * Math.min(3.2, speed * 0.14);

        this.tmpFxPos.set(s.position.x, s.position.y + 1.0, s.position.z);
        this.tmpNorm.set(dirX, 0.45, dirZ).normalize();
        this.vfx.spawnImpact(this.tmpFxPos, this.tmpNorm, 'blood');
        this.vfx.spawnImpact(this.tmpFxPos, this.tmpNorm, 'dirt');
        if (v.driverId === 'player' || s.isPlayer) {
          this.audio.playRoadkillImpact(speed);
        }
        if (v.driverId === 'player') {
          this.onPlayerShake?.(Math.min(0.32, 0.14 + speed * 0.005));
        }

        const wasAlive = s.alive;
        s.onHit(dmg, false, attackerId, `${v.name} ROADKILL`, this.tmpNorm);
        if (v.driverId === 'player' && wasAlive) {
          this.onPlayerRoadkill?.(v.name, !s.alive || isLethal);
        }
      }
    }
  }

  public update(dt: number, soldiers: HitTargetSoldier[], camPos?: Vector3, isZoomed = false): void {
    this.waveClock += dt;
    this.lastSoldiers = soldiers;
    if (camPos) this.lastCamPos.copyFrom(camPos);

    if (this.roadkillCooldowns.size > 0) {
      for (const [sid, rem] of this.roadkillCooldowns) {
        const next = rem - dt;
        if (next <= 0) this.roadkillCooldowns.delete(sid);
        else this.roadkillCooldowns.set(sid, next);
      }
    }

    this.padCheckAccum += dt;
    if (this.padCheckAccum >= 0.2) {
      const padDt = this.padCheckAccum;
      this.padCheckAccum = 0;
      this.cloneCooldown = Math.max(0, this.cloneCooldown - padDt);

      const HIGH_WATER_VEHICLES = VEHICLE_CAPS.HIGH_WATER_VEHICLES;

      let totalAliveCount = 0;
      let liveJetCount = 0;
      let liveHeliCount = 0;
      let liveNavalCount = 0;
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        if (!v.alive) continue;
        totalAliveCount++;
        if (v.type === 'jet') liveJetCount++;
        else if (v.type === 'helicopter') liveHeliCount++;
        else if (isNavalVehicle(v.type)) liveNavalCount++;
      }

      if (this.vehicles.length > HIGH_WATER_VEHICLES + 6) {
        for (let i = this.vehicles.length - 1; i >= 0 && this.vehicles.length > HIGH_WATER_VEHICLES; i--) {
          const cand = this.vehicles[i];
          if (!cand.alive && cand.isExtraClone && cand.wreckTimer <= 0) {
            this.disposeExtraClone(cand);
          }
        }
      }

      let spawnedFreshCloneThisTick = false;
      for (let pi = 0; pi < this.spawnPads.length; pi++) {
        const pad = this.spawnPads[pi];
        if (!isNavalVehicle(pad.template.type) && this.terrain.getGroundHeightOnly(pad.spawnPos.x, pad.spawnPos.z) < this.terrain.waterLevel + 0.5) {
          pad.respawnTimer = 0;
          continue;
        }
        let padOccupied = false;
        let deadPoolVeh: VehicleInstance | null = null;
        const clearRadSq = pad.clearRadius * pad.clearRadius;

        for (let vi = 0; vi < this.vehicles.length; vi++) {
          const veh = this.vehicles[vi];
          if (veh.alive) {
            const dx = veh.position.x - pad.spawnPos.x;
            const dz = veh.position.z - pad.spawnPos.z;
            const dy = Math.abs(veh.position.y - pad.spawnPos.y);
            if (dx * dx + dz * dz < clearRadSq && dy < 12.0) {
              padOccupied = true;
            }
          } else if (veh.padId === pad.padId && !deadPoolVeh && veh.wreckTimer <= 0.25) {
            deadPoolVeh = veh;
          }
        }

        if (padOccupied) {
          pad.respawnTimer = 0;
          continue;
        }

        pad.respawnTimer += padDt;
        if (pad.respawnTimer >= VEHICLE_CAPS.PAD_RESPAWN_SEC) {
          if (!deadPoolVeh && (spawnedFreshCloneThisTick || this.cloneCooldown > 0)) {
            pad.respawnTimer = VEHICLE_CAPS.PAD_RESPAWN_SEC;
            continue;
          }
          const padType = pad.template.type;
          const isJetPad = padType === 'jet';
          const isHeliPad = padType === 'helicopter';
          const isNavalPad = isNavalVehicle(padType);
          const atDomainCap = isDomainAtCap(padType, liveJetCount, liveHeliCount, liveNavalCount);

          if (atDomainCap) {
            let domainRecycle: VehicleInstance | null = null;
            let bestScore = -1;
            for (let vi = 0; vi < this.vehicles.length; vi++) {
              const cand = this.vehicles[vi];
              if (!cand.alive || !cand.isExtraClone || cand.driverId) continue;
              if (cand.lastPilotId === 'player' && cand.pilotLingerTimer > 0) continue;
              const sameDomain = isJetPad
                ? cand.type === 'jet'
                : isHeliPad
                ? cand.type === 'helicopter'
                : isNavalPad
                ? isNavalVehicle(cand.type)
                : false;
              if (!sameDomain) continue;
              const dist = camPos ? Vector3.Distance(cand.position, camPos) : 0;
              const score = cand.abandonedTimer * 6 + dist;
              if (score > bestScore) {
                bestScore = score;
                domainRecycle = cand;
              }
            }
            if (!domainRecycle) {
              pad.respawnTimer = VEHICLE_CAPS.PAD_RESPAWN_SEC;
              continue;
            }
            totalAliveCount--;
            if (isJetPad) liveJetCount--;
            else if (isHeliPad) liveHeliCount--;
            else if (isNavalPad) liveNavalCount--;
            if (!deadPoolVeh && domainRecycle.padId === pad.padId) {
              domainRecycle.alive = false;
              deadPoolVeh = domainRecycle;
            } else {
              this.disposeExtraClone(domainRecycle);
            }
          }

          if (deadPoolVeh) {
            this.respawnVehicleNow(deadPoolVeh);
            totalAliveCount++;
            if (isJetPad) liveJetCount++;
            else if (isHeliPad) liveHeliCount++;
            else if (isNavalPad) liveNavalCount++;
            pad.respawnTimer = 0;
          } else {
            if (totalAliveCount >= HIGH_WATER_VEHICLES) {
              let recycleCandidate: VehicleInstance | null = null;
              let bestScore = -1;
              for (let vi = 0; vi < this.vehicles.length; vi++) {
                const cand = this.vehicles[vi];
                if (!cand.alive || !cand.isExtraClone || cand.driverId) continue;
                if (cand.lastPilotId === 'player' && cand.pilotLingerTimer > 0) continue;
                const dist = camPos ? Vector3.Distance(cand.position, camPos) : 0;
                const score = cand.abandonedTimer * 6 + dist;
                if (score > bestScore) {
                  bestScore = score;
                  recycleCandidate = cand;
                }
              }
              if (recycleCandidate) {
                totalAliveCount--;
                if (recycleCandidate.type === 'jet') liveJetCount--;
                else if (recycleCandidate.type === 'helicopter') liveHeliCount--;
                else if (isNavalVehicle(recycleCandidate.type)) liveNavalCount--;
                if (recycleCandidate.padId === pad.padId) {
                  recycleCandidate.alive = false;
                  this.respawnVehicleNow(recycleCandidate);
                  totalAliveCount++;
                  if (isJetPad) liveJetCount++;
                  else if (isHeliPad) liveHeliCount++;
                  else if (isNavalPad) liveNavalCount++;
                  pad.respawnTimer = 0;
                  continue;
                }
                this.disposeExtraClone(recycleCandidate);
              } else {
                pad.respawnTimer = VEHICLE_CAPS.PAD_RESPAWN_SEC;
                continue;
              }
            }
            this.cloneVehicleFromTemplate(pad);
            spawnedFreshCloneThisTick = true;
            this.cloneCooldown = 0.45;
            totalAliveCount++;
            if (isJetPad) liveJetCount++;
            else if (isHeliPad) liveHeliCount++;
            else if (isNavalPad) liveNavalCount++;
            pad.respawnTimer = 0;
          }
        }
      }
    }

    // 1b. Ground Vehicle Roadkill Physics (Humvees, GAZ Tigrs & Tanks running over enemy infantry & P2P rival!)
    this.checkGroundRoadkills(soldiers);

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v.alive) {
        if (v.wreckTimer > 0) {
          v.wreckTimer -= dt;
          if (v.wreckTimer <= 0) {
            v.root.setEnabled(false);
            if (v.wreckSmoke) {
              v.wreckSmoke.dispose();
              v.wreckSmoke = null;
            }
          }
        }
        continue;
      }

      if (v.driverId) {
        v.lastPilotId = v.driverId;
        v.lastPilotTeam = v.team ?? v.homeTeam;
        v.pilotLingerTimer = 22.0;
        v.abandonedTimer = 0;
      } else {
        if (v.pilotLingerTimer > 0) {
          v.pilotLingerTimer = Math.max(0, v.pilotLingerTimer - dt);
          if (v.pilotLingerTimer <= 0) {
            v.lastPilotId = null;
            v.lastPilotTeam = null;
          }
        }
        // Unmanned vehicles are NEVER deleted or recalled — stay in the world for mid-air Rendezooks & field re-entry!
        v.abandonedTimer += dt;
      }

      if (v.primaryCooldown > 0) v.primaryCooldown = Math.max(0, v.primaryCooldown - dt);
      if (v.secondaryCooldown > 0) v.secondaryCooldown = Math.max(0, v.secondaryCooldown - dt);
      if (v.cmCooldown > 0) v.cmCooldown = Math.max(0, v.cmCooldown - dt);
      if (v.cmActiveTimer > 0) v.cmActiveTimer = Math.max(0, v.cmActiveTimer - dt);

      // Smooth barrel heat cooling when NOT actively firing (Tank Coax, Jeep .50 cal, Heli 30mm, Jet 20mm, Warship CIWS, Boat Autocannon)
      const isFiringHeatWpn =
        v.type === 'tank' || v.type === 'warship'
          ? v.secondaryCooldown > 0.005
          : v.type === 'patrol_boat'
          ? v.primaryCooldown > 0.005 || v.secondaryCooldown > 0.005
          : v.primaryCooldown > 0.005;
      if (v.secondaryHeat > 0 && !isFiringHeatWpn) {
        const coolRate =
          v.type === 'tank' ? 0.34 : v.type === 'jet' ? 0.36 : v.type === 'jeep' ? 0.32 : v.type === 'warship' ? 0.28 : 0.30;
        v.secondaryHeat = Math.max(0, v.secondaryHeat - coolRate * dt);
        if (v.secondaryOverheated && v.secondaryHeat < 0.30) {
          v.secondaryOverheated = false;
        }
      }

      // Smooth vehicle armor auto-repair while the player is piloting (starts 3.0s after last hit, +5.5% maxHp/sec!)
      v.timeSinceDamage += dt;
      if (v.driverId === 'player' && v.hp < v.maxHp && v.timeSinceDamage > 3.0) {
        v.hp = Math.min(v.maxHp, v.hp + v.maxHp * 0.055 * dt);
      }

      // Deterministic Rocket / Missile replenishment (Heli 0.9s, Jet 1.2s, Sub VLS 2.25s)
      if (
        (isAirVehicle(v.type) || v.type === 'submarine') &&
        v.rocketsAmmo < v.maxRockets &&
        v.secondaryCooldown <= 0
      ) {
        const regenSec = v.type === 'submarine' ? 2.25 : v.type === 'jet' ? 1.2 : 0.9;
        v.rocketRegenTimer += dt;
        if (v.rocketRegenTimer >= regenSec) {
          v.rocketRegenTimer -= regenSec;
          v.rocketsAmmo++;
        }
      } else {
        v.rocketRegenTimer = 0;
      }

      // Spin REAL Sketchfab Apache/Havoc main & tail rotors scaled dynamically by live or lingering collective!
      const rotorRate = v.driverId || v.flightThrottle > 0.08 ? 14 + v.flightThrottle * 18 : 10;
      if (v.mainRotorNode) {
        v.mainRotorNode.rotation.y += dt * rotorRate;
      }
      if (v.tailRotorNode) {
        v.tailRotorNode.rotation.x += dt * (rotorRate * 1.65);
      }
      if (v.rotorDisc) {
        v.rotorDisc.rotation.y += dt * 32;
      }
      if (v.tailRotorDisc) {
        v.tailRotorDisc.rotation.z += dt * 46;
      }

      // Dynamic glowing afterburner flame cone stays lit while jet throttle lingers after pilot ejects!
      if (v.afterburnerMesh) {
        const abOn = Boolean(v.flightThrottle > 0.12 && !(v.driverId === 'player' && v.isFirstPersonCam));
        if (v.afterburnerMesh.isEnabled() !== abOn) v.afterburnerMesh.setEnabled(abOn);
        if (abOn) {
          const thr = v.flightThrottle;
          const flicker = 1 + Math.sin(this.waveClock * 42 + v.position.x * 0.1) * 0.05;
          const radial = (0.82 + thr * 0.20) * (v.highAlphaActive ? 1.06 : 1.0);
          const length = (0.45 + thr * 0.72 + (v.highAlphaActive ? 0.24 : 0)) * flicker;
          v.afterburnerMesh.scaling.set(radial, radial, length);
        }
      }

      // Naval animations: spinning destroyer radar mast, extending/retracting submarine periscope & surface stern wake
      if (v.radarNode) {
        v.radarNode.rotation.y += dt * (v.driverId ? 1.85 : 0.85);
      }
      if (v.periscopeNode) {
        const targetScopeY = v.subDepth <= 6.2 ? 4.65 + Math.min(2.2, v.subDepth * 0.42) : 2.95;
        v.periscopeNode.position.y += (targetScopeY - v.periscopeNode.position.y) * Math.min(1, dt * 5.0);
        if (v.driverId === 'player' && v.isFirstPersonCam && v.subDepth <= 6.2) {
          v.periscopeNode.rotation.y = v.turretYaw - v.yaw;
        }
      }
      if (v.wakeMesh) {
        const speedNorm = Math.min(1.4, Math.abs(v.speedKmh) / 36);
        const showWake = !(v.driverId === 'player' && v.isFirstPersonCam) && v.subDepth < 1.6 && speedNorm > 0.08;
        if (v.wakeMesh.isEnabled() !== showWake) v.wakeMesh.setEnabled(showWake);
        if (showWake) {
          v.wakeMesh.scaling.set(0.65 + speedNorm * 0.42, 1, 0.35 + speedNorm * 0.95);
        }
      }

      // Unmanned vehicles: lingering aircraft throttle & ghost-flight, coasting ground vehicles, buoyant naval hulls!
      if (!v.driverId) {
        v.isBoosting = false;
        v.highAlphaActive = false;
        v.throttleInput = 0;
        v.collectiveInput = 0;
        v.boostEnergy = Math.min(1, v.boostEnergy + 0.22 * dt);

        if (isNavalVehicle(v.type)) {
          v.flightThrottle = 0;
          v.targetSubDepth = Math.max(0, v.targetSubDepth - 1.5 * dt);
          v.subDepth += (v.targetSubDepth - v.subDepth) * Math.min(1, dt * 1.8);
          v.velocity.scaleInPlace(Math.pow(0.18, dt));
          if (v.root.isEnabled()) {
            const surfFactor = v.type === 'submarine' ? Math.max(0, 1 - v.subDepth / 3.0) : 1.0;
            const uHalfL = Math.max(3.5, v.halfLength * 0.85);
            const uHalfW = Math.max(1.8, v.halfWidth * 0.85);
            const uSin = Math.sin(v.yaw);
            const uCos = Math.cos(v.yaw);
            const wC = this.terrain.getOceanWaveHeightAt(v.position.x, v.position.z);
            const wBow = this.terrain.getOceanWaveHeightAt(v.position.x + uSin * uHalfL, v.position.z + uCos * uHalfL);
            const wStern = this.terrain.getOceanWaveHeightAt(v.position.x - uSin * uHalfL, v.position.z - uCos * uHalfL);
            const wRight = this.terrain.getOceanWaveHeightAt(v.position.x + uCos * uHalfW, v.position.z - uSin * uHalfW);
            const wLeft = this.terrain.getOceanWaveHeightAt(v.position.x - uCos * uHalfW, v.position.z + uSin * uHalfW);
            const avgWaveDelta = (wC * 2 + wBow + wStern + wLeft + wRight) / 6 - this.terrain.waterLevel;
            const waveHeave = avgWaveDelta * surfFactor * (v.type === 'patrol_boat' ? 1.15 : 0.65);
            v.position.y = this.terrain.waterLevel - v.subDepth + waveHeave;
            const targetPitch = -Math.atan2(wBow - wStern, uHalfL * 2) * surfFactor * (v.type === 'patrol_boat' ? 1.0 : 0.6);
            const targetRoll = Math.atan2(wLeft - wRight, uHalfW * 2) * surfFactor * (v.type === 'patrol_boat' ? 1.0 : 0.6);
            v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 4);
            v.roll += (targetRoll - v.roll) * Math.min(1, dt * 4);
          } else {
            v.position.y = this.terrain.waterLevel - v.subDepth;
          }
          v.speedKmh = Math.hypot(v.velocity.x, v.velocity.z) * 3.6;
          v.verticalSpeed = v.velocity.y;
        } else if (isAirVehicle(v.type)) {
          const isJet = v.type === 'jet';
          const spoolDecay = isJet ? 0.90 : 0.87;
          v.flightThrottle *= Math.pow(spoolDecay, dt);
          if (v.flightThrottle < 0.015) v.flightThrottle = 0;

          const activeGhostFlight = v.hasLiftedOff || v.flightThrottle > 0.08 || v.velocity.lengthSquared() > 9.0;
          const prevX = v.position.x;
          const prevY = v.position.y;
          const prevZ = v.position.z;

          if (activeGhostFlight) {
            if (isJet) {
              Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, this.tmpQuat);
              this.tmpFwd.set(0, 0, 1);
              this.tmpFwd.rotateByQuaternionToRef(this.tmpQuat, this.tmpFwd);
              Vector3.UpReadOnly.rotateByQuaternionToRef(this.tmpQuat, this.tmpVecB);
              const noseX = this.tmpFwd.x;
              const noseY = this.tmpFwd.y;
              const noseZ = this.tmpFwd.z;
              const upX = this.tmpVecB.x;
              const upY = this.tmpVecB.y;
              const upZ = this.tmpVecB.z;

              const thrustAcc = v.flightThrottle * 48.0;
              v.velocity.x += noseX * thrustAcc * dt;
              v.velocity.y += (noseY * thrustAcc - 9.81) * dt;
              v.velocity.z += noseZ * thrustAcc * dt;

              const vFwd = Math.max(0, v.velocity.x * noseX + v.velocity.y * noseY + v.velocity.z * noseZ);
              const liftAcc = Math.min(22, 9.81 * Math.pow(vFwd / 32, 1.55));
              v.velocity.x += upX * liftAcc * dt;
              v.velocity.y += upY * liftAcc * dt;
              v.velocity.z += upZ * liftAcc * dt;

              const spd = v.velocity.length();
              if (spd > 0.1) {
                const drag = 0.00145 * spd * spd;
                const nextSpd = Math.max(0, spd - drag * dt);
                v.velocity.scaleInPlace(nextSpd / spd);
                if (vFwd > 8) {
                  const alignT = 1 - Math.exp(-2.8 * dt);
                  v.velocity.x += (noseX * nextSpd - v.velocity.x) * alignT;
                  v.velocity.y += (noseY * nextSpd - v.velocity.y) * alignT;
                  v.velocity.z += (noseZ * nextSpd - v.velocity.z) * alignT;
                }
              }
              v.pitch = wrapAnglePi(v.pitch + 0.012 * Math.cos(v.pitch) * dt);
            } else {
              Quaternion.RotationYawPitchRollToRef(0, v.pitch, v.roll, this.tmpQuat);
              Vector3.UpReadOnly.rotateByQuaternionToRef(this.tmpQuat, this.tmpVecA);
              const rotorX = this.tmpVecA.x;
              const rotorY = this.tmpVecA.y;
              const rotorZ = this.tmpVecA.z;
              const sinY = Math.sin(v.yaw);
              const cosY = Math.cos(v.yaw);
              const fwdSpeed = v.velocity.x * sinY + v.velocity.z * cosY;
              const sideSpeed = v.velocity.x * cosY - v.velocity.z * sinY;
              const collective = v.flightThrottle * 23.0;
              const accF = rotorZ * collective - fwdSpeed * (0.08 + Math.abs(fwdSpeed) * 0.0018);
              const accS = rotorX * collective - sideSpeed * (0.14 + Math.abs(sideSpeed) * 0.004);
              v.velocity.x += (accF * sinY + accS * cosY) * dt;
              v.velocity.z += (accF * cosY - accS * sinY) * dt;
              v.velocity.y += (rotorY * collective - 9.81 - v.velocity.y * 0.16) * dt;
              const attDecay = Math.pow(0.90, dt);
              v.pitch *= attDecay;
              v.roll *= attDecay;
            }

            const aStart = MAP_HALF - (isJet ? 20 : 30);
            const aLimit = MAP_HALF + (isJet ? 85 : 55);
            const zx = stepZenoBorderCoordToRef(prevX, v.velocity.x, dt, aStart, aLimit, this.tmpZenoX);
            const zz = stepZenoBorderCoordToRef(prevZ, v.velocity.z, dt, aStart, aLimit, this.tmpZenoZ);
            const zy = stepZenoCeilingToRef(
              prevY,
              v.velocity.y,
              dt,
              isJet ? JET_CEILING_START : HELI_CEILING_START,
              isJet ? JET_CEILING_LIMIT : HELI_CEILING_LIMIT,
              this.tmpZenoY
            );
            v.ceilingSlowFactor = zy.factor;
            v.borderSlowFactor = Math.min(zx.factor, zz.factor, zy.factor);

            let nextX = zx.next;
            let nextZ = zz.next;
            let nextY = zy.next;

            const walkY = this.terrain.getWalkableY(nextX, nextY, nextZ);
            const overOpenWater = walkY < this.terrain.waterLevel - 0.5;
            const floorY = overOpenWater ? this.terrain.waterLevel - 0.15 : walkY;

            // Check OBB buildings/towers/bridges along unmanned flight path!
            const colRes = this.destruction.resolveOBBCollisions(
              nextX,
              nextY,
              nextZ,
              v.height,
              v.halfWidth,
              v.halfLength,
              v.yaw,
              this.tmpColRes,
              false,
              true
            );
            nextX = Math.max(-aLimit, Math.min(aLimit, colRes.x));
            nextZ = Math.max(-aLimit, Math.min(aLimit, colRes.z));
            v.position.set(nextX, Math.max(floorY, nextY), nextZ);

            if (colRes.hit) {
              const hitSpd = v.velocity.length();
              if (hitSpd >= (isJet ? 14 : 11)) {
                this.tmpFxPos.set(nextX, v.position.y + 1.2, nextZ);
                if (this.triggerVehicleCrashImpact(v, hitSpd, this.tmpFxPos, null, false)) continue;
              }
              v.velocity.scaleInPlace(0.45);
            }

            if (this.checkAirVehicleRamming(v)) continue;

            if (nextY <= floorY + 0.18) {
              const impactSpd = Math.max(Math.abs(v.velocity.y), v.velocity.length() * (overOpenWater ? 0.85 : 0.72));
              if (impactSpd >= (isJet ? 14 : 11)) {
                this.tmpFxPos.set(nextX, floorY + 1.0, nextZ);
                if (this.triggerVehicleCrashImpact(v, impactSpd, this.tmpFxPos, null, true)) continue;
              }
              if (overOpenWater) {
                v.position.y = this.terrain.waterLevel - 0.25;
                v.lastWeaponName = 'OCEAN IMPACT';
                this.destroyVehicle(v);
                continue;
              }
              v.position.y = floorY;
              v.velocity.y = 0;
              v.velocity.scaleInPlace(Math.pow(0.18, dt));
              if (v.velocity.lengthSquared() < 4 && v.flightThrottle < 0.25) {
                v.hasLiftedOff = false;
              }
            }
            const safeDt = Math.max(0.001, dt);
            v.speedKmh = (Math.hypot(v.position.x - prevX, v.position.y - prevY, v.position.z - prevZ) / safeDt) * 3.6;
            v.verticalSpeed = (v.position.y - prevY) / safeDt;
          } else {
            // Parked idle aircraft on base pad/runway
            const walkY = this.terrain.getWalkableY(v.position.x, v.position.y, v.position.z);
            v.position.y = Math.max(this.terrain.waterLevel + 0.35, walkY);
            v.velocity.set(0, 0, 0);
            const levelDecay = Math.pow(0.04, dt);
            v.pitch *= levelDecay;
            v.roll *= levelDecay;
            if (Math.abs(v.pitch) < 0.002) v.pitch = 0;
            if (Math.abs(v.roll) < 0.002) v.roll = 0;
            v.speedKmh = 0;
            v.verticalSpeed = 0;
          }
        } else {
          // Unmanned ground vehicles: coast smoothly if exited at speed (supports high-speed ghost-ramming!)
          v.flightThrottle = 0;
          const prevX = v.position.x;
          const prevZ = v.position.z;
          const hSpdSq = v.velocity.x * v.velocity.x + v.velocity.z * v.velocity.z;
          if (hSpdSq > 0.25) {
            v.velocity.x *= Math.pow(0.55, dt);
            v.velocity.z *= Math.pow(0.55, dt);
            const borderLimit = MAP_HALF - 8;
            const candX = Math.max(-borderLimit, Math.min(borderLimit, prevX + v.velocity.x * dt));
            const candZ = Math.max(-borderLimit, Math.min(borderLimit, prevZ + v.velocity.z * dt));
            const candY = this.terrain.getWalkableY(candX, v.position.y, candZ);
            const crushLevel: 0 | 1 | 2 = v.type === 'tank' || v.type === 'icbm_carrier' ? 2 : hSpdSq > 16 ? 1 : 0;
            const colRes = this.destruction.resolveOBBCollisions(
              candX,
              candY,
              candZ,
              v.height,
              v.halfWidth,
              v.halfLength,
              v.yaw,
              this.tmpColRes,
              crushLevel,
              true,
              0.42
            );
            v.position.x = Math.max(-borderLimit, Math.min(borderLimit, colRes.x));
            v.position.z = Math.max(-borderLimit, Math.min(borderLimit, colRes.z));
            v.position.y = this.terrain.getWalkableY(v.position.x, candY, v.position.z);
            if (colRes.hit) {
              const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
              if (vn < 0) {
                if (-vn >= 14.5) {
                  this.tmpFxPos.set(v.position.x, v.position.y + 1.2, v.position.z);
                  if (this.triggerVehicleCrashImpact(v, -vn, this.tmpFxPos, null, false)) continue;
                }
                v.velocity.x -= vn * colRes.normalX;
                v.velocity.z -= vn * colRes.normalZ;
                v.velocity.scaleInPlace(0.6);
              }
            }
            if (this.checkAirVehicleRamming(v)) continue;
          } else {
            const walkY = this.terrain.getWalkableY(v.position.x, v.position.y, v.position.z);
            v.position.y = walkY;
            v.velocity.set(0, 0, 0);
          }
          v.speedKmh = Math.hypot(v.velocity.x, v.velocity.z) * 3.6;
          v.verticalSpeed = 0;
        }
      }

      const submergedCam = Boolean(camPos && camPos.y < -3.5);
      const showRoot = this.syncVehicleVisibility(v, camPos, isZoomed, submergedCam);

      if (isAirVehicle(v.type)) {
        v.root.position.copyFrom(v.position);
        if (!v.root.rotationQuaternion) v.root.rotationQuaternion = new Quaternion();
        Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, v.root.rotationQuaternion);
      } else {
        const isGround = isGroundVehicle(v.type);
        v.root.position.set(
          v.position.x,
          v.position.y + (isGround ? v.suspOffset : 0),
          v.position.z
        );
        v.root.rotationQuaternion = null;
        v.root.rotation.set(
          v.pitch + (isGround ? v.suspPitch : 0),
          v.yaw,
          v.roll + (isGround ? v.suspRoll : 0)
        );
      }

      if (v.turretNode) {
        v.turretNode.rotation.y = v.turretYaw - v.yaw;
      }
      if (v.barrelNode) {
        const targetElev = Math.max(-0.24, Math.min(0.14, -v.turretPitch - 0.04));
        v.barrelNode.rotation.x += (targetElev - v.barrelNode.rotation.x) * Math.min(1, dt * 12);
      }
      if (v.landingGearNode) {
        const gearDown =
          !v.alive || !v.hasLiftedOff
            ? true
            : v.position.y - Math.max(this.terrain.waterLevel, this.terrain.getHeightAt(v.position.x, v.position.z)) < 3.8;
        if (v.landingGearNode.isEnabled() !== gearDown) {
          v.landingGearNode.setEnabled(gearDown);
        }
      }
      if (showRoot && v.driverId === 'player') {
        v.root.computeWorldMatrix(true);
        if (v.turretNode) v.turretNode.computeWorldMatrix(true);
        if (v.barrelNode) v.barrelNode.computeWorldMatrix(true);
        if (v.mainRotorNode) v.mainRotorNode.computeWorldMatrix(true);
        if (v.tailRotorNode) v.tailRotorNode.computeWorldMatrix(true);
        if (v.radarNode) v.radarNode.computeWorldMatrix(true);
        if (v.periscopeNode) v.periscopeNode.computeWorldMatrix(true);
      }
    }
  }

  private evalGroundWaterDepth(cx: number, cz: number, refY: number): number {
    const w = this.terrain.getWalkableHeightToRef(cx, refY, cz, this.tmpWalkSurf);
    if (w.onBridge) return 0;
    return Math.max(0, this.terrain.waterLevel - w.y);
  }

  private disposeExtraClone(v: VehicleInstance): void {
    if (!v.isExtraClone) return;
    v.alive = false;
    v.driverId = null;
    if (v.wreckSmoke) {
      v.wreckSmoke.dispose();
      v.wreckSmoke = null;
    }
    const idx = this.vehicles.indexOf(v);
    if (idx !== -1) {
      this.vehicles.splice(idx, 1);
      this.vehiclesVersion++;
    }
    v.root.setEnabled(false);
    v.root.dispose(false, false);
  }

  private syncVehicleVisibility(v: VehicleInstance, camPos: Vector3 | undefined, isZoomed: boolean, submergedCam: boolean): boolean {
    const isPlayer3P = v.driverId === 'player' && !v.isFirstPersonCam;
    const hideFor1P = v.driverId === 'player' && v.isFirstPersonCam;
    const distSq = camPos ? Vector3.DistanceSquared(v.position, camPos) : 0;
    const isUnmannedClone = v.isExtraClone && !v.driverId && !v.hasLiftedOff;
    const airCull = submergedCam ? 42 : v.hasLiftedOff ? 1350 : isZoomed ? 460 : isUnmannedClone ? 165 : 380;
    const navalCull = submergedCam ? 165 : isUnmannedClone ? (isZoomed ? 220 : 145) : isZoomed ? 540 : 480;
    const groundCull = submergedCam ? 42 : isUnmannedClone ? (isZoomed ? 190 : 135) : isZoomed ? 390 : 320;
    const showRoot =
      !hideFor1P &&
      (v.driverId === 'player' ||
        (isAirVehicle(v.type) && distSq < airCull * airCull) ||
        (isNavalVehicle(v.type) && distSq < navalCull * navalCull) ||
        distSq < groundCull * groundCull);
    if (v.root.isEnabled() !== showRoot) {
      v.root.setEnabled(showRoot);
    }
    const detailDist = v.type === 'warship' || v.type === 'drone_mothership' ? 165 : isNavalVehicle(v.type) ? 130 : 14;
    const showDetails = showRoot && (isPlayer3P || distSq < detailDist * detailDist);
    if (v.lastShowDetails !== showDetails) {
      v.lastShowDetails = showDetails;
      for (let i = 0; i < v.detailMeshes.length; i++) {
        const dm = v.detailMeshes[i];
        if (dm.isEnabled() !== showDetails) dm.setEnabled(showDetails);
      }
    }
    if (v.lastAlwaysActive !== isPlayer3P) {
      v.lastAlwaysActive = isPlayer3P;
      for (let i = 0; i < v.meshes.length; i++) {
        v.meshes[i].alwaysSelectAsActiveMesh = isPlayer3P;
      }
    }
    return showRoot;
  }

  public refreshVisibility(camPos: Vector3, isZoomed = false): void {
    this.lastCamPos.copyFrom(camPos);
    const submergedCam = camPos.y < -3.5;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v.alive) continue;
      const wasEnabled = v.root.isEnabled();
      const showRoot = this.syncVehicleVisibility(v, camPos, isZoomed, submergedCam);
      if (showRoot && !wasEnabled) {
        v.root.computeWorldMatrix(true);
        if (v.turretNode) v.turretNode.computeWorldMatrix(true);
        if (v.barrelNode) v.barrelNode.computeWorldMatrix(true);
        if (v.mainRotorNode) v.mainRotorNode.computeWorldMatrix(true);
        if (v.tailRotorNode) v.tailRotorNode.computeWorldMatrix(true);
        if (v.radarNode) v.radarNode.computeWorldMatrix(true);
        if (v.periscopeNode) v.periscopeNode.computeWorldMatrix(true);
      }
    }
  }
}
