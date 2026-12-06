import {
  AbstractMesh,
  AnimationGroup,
  Color3,
  Constants,
  DynamicTexture,
  Material,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Quaternion,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
  VertexData,
} from '@babylonjs/core';
import { AssetManager, VERIFIED_MODEL_ROTY } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  HQ_SPAWNS,
  isNavalVehicle,
  MAP_HALF,
  NAVAL_BERTHS,
  OBJECTIVES,
  stepZenoBorderCoord,
  Team,
  VehicleType,
  wrapAnglePi,
} from './Config';
import { CircleResolveResult, DestructionSystem, SATResult } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';
import { HitTargetSoldier, HitTargetVehicle, WeaponBallistics } from './WeaponBallistics';

export interface VehicleInstance {
  id: string;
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
  wakeMesh: Mesh | null;
  radarNode: TransformNode | null;
  periscopeNode: TransformNode | null;
  wheelMeshes: AbstractMesh[];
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
  hp: number;
  maxHp: number;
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
  driverId: string | null; // 'player' | botId | null
  primaryCooldown: number;
  primaryReloadTime: number;
  secondaryCooldown: number;
  cmCooldown: number; // IR Smoke, Flares, Chaff or Acoustic Decoy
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
  savedMaterials: Map<AbstractMesh, Material | null>;
  thermalMaterials: PBRMaterial[];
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
 * Combined-Arms Land, Air & Naval Vehicle Fleet (16 Vehicles across Iron Archipelago):
 * - Land: M1A2 Abrams / T-90AM MBT Tanks, M1151 Humvee / GAZ-2975 Tigr Scouts
 * - Air: AH-64D Apache / Mi-28N Havoc Gunships, F-15E Strike Eagle / Su-35S Flanker Fighter Jets
 * - Sea: RCB-90 / Raptor Patrol Boats, Arleigh Burke / Steregushchiy Warships, Virginia / Yasen Submarines!
 */
export class VehicleSystem {
  public vehicles: VehicleInstance[] = [];
  private rotorDiscMat: StandardMaterial;
  private afterburnerMat: StandardMaterial;
  private afterburnerCoreMat: StandardMaterial;
  private navalWakeMat: StandardMaterial;
  private wreckCharMat: PBRMaterial;
  private thermalActive = false;
  private waveClock = 0;

  // Reusable zero-GC scratch structures for hot loops
  private tmpColRes: CircleResolveResult = { x: 0, z: 0, hit: false, normalX: 0, normalZ: 0 };
  private tmpSat: SATResult = { hit: false, pen: 0, normalX: 0, normalZ: 0 };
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 256, 256);

    // Build feathered wake row-by-row with Gaussian cross-section across twin Kelvin V-arms + turbulent center wash!
    let seed = 48271;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Soft frothy center propeller wash fading smoothly from stern (y=6) to tail (y=240)
    for (let i = 0; i < 48; i++) {
      const t = i / 47; // 0 = stern, 1 = far aft
      const y = 8 + t * 224;
      const spreadX = 14 + t * 44;
      const rx = 18 + t * 28;
      const ry = 10 + t * 18;
      const alpha = Math.pow(1 - t, 1.45) * 0.22 * Math.min(1, t * 8 + 0.25);

      // Center turbulent wash puff
      const cg = ctx.createRadialGradient(128, y, 2, 128, y, rx);
      cg.addColorStop(0.0, `rgba(244, 252, 255, ${(alpha * 1.35).toFixed(3)})`);
      cg.addColorStop(0.55, `rgba(218, 240, 250, ${(alpha * 0.55).toFixed(3)})`);
      cg.addColorStop(1.0, 'rgba(200, 232, 245, 0.0)');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.ellipse(128, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Twin port & starboard Kelvin bow/stern V-wake foam arms (strictly inside [28..228] -> zero edge clipping!)
      const armSpread = 16 + t * 76;
      const armR = 10 + t * 18;
      const armAlpha = Math.pow(1 - t, 1.25) * 0.24 * Math.min(1, t * 6 + 0.15);
      for (const side of [-1, 1]) {
        const ax = 128 + side * armSpread;
        const ag = ctx.createRadialGradient(ax, y, 1, ax, y, armR);
        ag.addColorStop(0.0, `rgba(248, 254, 255, ${(armAlpha * 1.4).toFixed(3)})`);
        ag.addColorStop(0.5, `rgba(215, 240, 250, ${(armAlpha * 0.5).toFixed(3)})`);
        ag.addColorStop(1.0, 'rgba(195, 228, 244, 0.0)');
        ctx.fillStyle = ag;
        ctx.beginPath();
        ctx.ellipse(ax, y, armR, ry * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      void spreadX;
    }

    // Crisp organic sea-foam flecks inside the wake envelope
    for (let f = 0; f < 220; f++) {
      const t = Math.pow(rand(), 0.85);
      const y = 10 + t * 222;
      const maxX = 18 + t * 74;
      const x = 128 + (rand() * 2 - 1) * maxX;
      const r = 1.6 + rand() * (3.2 + t * 3.5);
      const a = (1 - t) * (0.12 + rand() * 0.24) * (1 - Math.abs(x - 128) / (maxX + 12));
      const fg = ctx.createRadialGradient(x, y, 0.3, x, y, r);
      fg.addColorStop(0.0, `rgba(255, 255, 255, ${Math.max(0, a).toFixed(3)})`);
      fg.addColorStop(1.0, 'rgba(225, 245, 255, 0.0)');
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
    mat.alpha = 0.82;
    return mat;
  }

  /** Subtle translucent high-RPM aerodynamic rotor motion-blur disc paired with real spinning Sketchfab blades! */
  private createRotorBlurMaterial(): StandardMaterial {
    const tex = new DynamicTexture('heli_rotor_blur_tex', 256, this.scene, false);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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

  private spawnInitialFleet(): void {
    // === US COMBINED-ARMS FLEET (Land + Air + Sea: 8 vehicles!) ===
    this.createVehicle('us_tank_1', 'M1A2 ABRAMS', 'tank', 'US', HQ_SPAWNS.US.x + 14, HQ_SPAWNS.US.z + 2, Math.PI * 0.25);
    this.createVehicle('us_tank_2', 'M1A2 ABRAMS', 'tank', 'US', OBJECTIVES[0].x + 22, OBJECTIVES[0].z - 16, Math.PI * 0.35);
    this.createVehicle('us_jeep_1', 'M1151 HUMVEE', 'jeep', 'US', HQ_SPAWNS.US.x + 4, HQ_SPAWNS.US.z + 18, Math.PI * 0.25);
    this.createVehicle('us_heli_1', 'AH-64D APACHE', 'helicopter', 'US', HQ_SPAWNS.US.x - 18, HQ_SPAWNS.US.z + 16, Math.PI * 0.25);
    this.createVehicle('us_jet_1', 'F-15E STRIKE EAGLE', 'jet', 'US', OBJECTIVES[3].x + 14, OBJECTIVES[3].z - 26, 0.28);
    // US Naval Strike Group staged directly off US Naval Base Pier in deep harbor water!
    this.createNavalVehicle('us_boat_1', 'RCB-90 PATROL BOAT', 'patrol_boat', 'US', NAVAL_BERTHS.US.patrolBoat.x, NAVAL_BERTHS.US.patrolBoat.z, NAVAL_BERTHS.US.patrolBoat.yaw);
    this.createNavalVehicle('us_ship_1', 'ARLEIGH BURKE DDG', 'warship', 'US', NAVAL_BERTHS.US.warship.x, NAVAL_BERTHS.US.warship.z, NAVAL_BERTHS.US.warship.yaw);
    this.createNavalVehicle('us_sub_1', 'VIRGINIA-CLASS SSN', 'submarine', 'US', NAVAL_BERTHS.US.submarine.x, NAVAL_BERTHS.US.submarine.z, NAVAL_BERTHS.US.submarine.yaw);

    // === RU COMBINED-ARMS FLEET (Land + Air + Sea: 8 vehicles — ALL hijackable/enterable!) ===
    this.createVehicle('ru_tank_1', 'T-90AM MBT', 'tank', 'RU', HQ_SPAWNS.RU.x - 14, HQ_SPAWNS.RU.z - 2, -Math.PI * 0.75);
    this.createVehicle('ru_tank_2', 'T-90AM MBT', 'tank', 'RU', OBJECTIVES[4].x - 24, OBJECTIVES[4].z + 16, -Math.PI * 0.75);
    this.createVehicle('ru_jeep_1', 'GAZ-2975 TIGR', 'jeep', 'RU', HQ_SPAWNS.RU.x - 4, HQ_SPAWNS.RU.z - 18, -Math.PI * 0.75);
    this.createVehicle('ru_heli_1', 'MI-28N HAVOC', 'helicopter', 'RU', HQ_SPAWNS.RU.x + 18, HQ_SPAWNS.RU.z - 16, -Math.PI * 0.75);
    this.createVehicle('ru_jet_1', 'SU-35S FLANKER', 'jet', 'RU', HQ_SPAWNS.RU.x - 28, HQ_SPAWNS.RU.z + 24, -Math.PI * 0.75);
    // RU Naval Task Force staged off RU Naval Base Pier!
    this.createNavalVehicle('ru_boat_1', 'RAPTOR PATROL BOAT', 'patrol_boat', 'RU', NAVAL_BERTHS.RU.patrolBoat.x, NAVAL_BERTHS.RU.patrolBoat.z, NAVAL_BERTHS.RU.patrolBoat.yaw);
    this.createNavalVehicle('ru_ship_1', 'STEREGUSHCHIY DDG', 'warship', 'RU', NAVAL_BERTHS.RU.warship.x, NAVAL_BERTHS.RU.warship.z, NAVAL_BERTHS.RU.warship.yaw);
    this.createNavalVehicle('ru_sub_1', 'YASEN-CLASS SSN', 'submarine', 'RU', NAVAL_BERTHS.RU.submarine.x, NAVAL_BERTHS.RU.submarine.z, NAVAL_BERTHS.RU.submarine.yaw);
  }

  public getHullHalfExtents(type: VehicleType): { hw: number; hl: number; h: number } {
    if (type === 'tank') return { hw: 1.72, hl: 3.45, h: 2.65 };
    if (type === 'jeep') return { hw: 1.06, hl: 2.40, h: 2.20 };
    if (type === 'jet') return { hw: 2.65, hl: 6.20, h: 3.10 };
    if (type === 'patrol_boat') return { hw: 1.80, hl: 6.20, h: 3.20 };
    if (type === 'warship') return { hw: 3.20, hl: 14.80, h: 8.60 };
    if (type === 'submarine') return { hw: 2.10, hl: 12.60, h: 5.40 };
    return { hw: 1.45, hl: 5.20, h: 3.30 };
  }

  private getCollisionRadius(type: VehicleType): number {
    if (type === 'warship') return 8.5;
    if (type === 'submarine') return 6.4;
    if (type === 'patrol_boat') return 3.4;
    return type === 'tank' ? 2.2 : type === 'jeep' ? 1.45 : type === 'jet' ? 3.8 : 2.8;
  }

  private getVehicleMass(type: VehicleType): number {
    if (type === 'warship') return 240;
    if (type === 'submarine') return 190;
    if (type === 'patrol_boat') return 16;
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
    const wheelMeshes: AbstractMesh[] = [];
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
        const wMeshes = baked[`wheel_${wi}`];
        if (wMeshes && wMeshes.length > 0) {
          for (const wm of wMeshes) wheelMeshes.push(wm);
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
      // Filter interior cockpit instrument submeshes & bake F-15E / Su-35S cleanly with ZERO distance airframe culling!
      const cleanJetMeshes = inst.meshes.filter((m) => {
        const mn = (m.material?.name ?? m.name).toLowerCase();
        return !(mn.includes('cock_2') || mn.includes('ins.') || mn.includes('poly_34'));
      });
      this.bakeAndPartitionMeshes(
        root,
        cleanJetMeshes,
        () => 'hull',
        {
          hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true, skipAutoDetail: true },
        },
        savedMaterials,
        thermalMatSet,
        allVehMeshes,
        detailMeshes
      );
      modelWrap.dispose(false, false);

      // Subtle slate-flanker livery tint on RU Su-35S so US vs RU fighter jets read unmistakably at a glance!
      if (homeTeam === 'RU') {
        for (const m of allVehMeshes) {
          if (m.material instanceof PBRMaterial && !(m.material.name ?? '').toLowerCase().includes('glass')) {
            const c = m.material.albedoColor;
            m.material.albedoColor = new Color3(c.r * 0.72, c.g * 0.80, c.b * 0.94);
          }
        }
      }

      // Dual-layered glowing afterburner plume anchored DEAD-CENTER inside the exact measured circular exhaust nozzle lip!
      // (Verified from normalized jet_f15.glb exhaust ring: x=-0.018, y=3.26, z=-7.52, diameter=1.08m!)
      const abPivot = new TransformNode(`${id}_afterburner_pivot`, this.scene);
      abPivot.position.set(-0.018, 3.26, -7.52);
      abPivot.parent = root;

      const outerPlume = MeshBuilder.CreateCylinder(
        `${id}_ab_outer`,
        { diameterTop: 0.78, diameterBottom: 0.02, height: 2.15, tessellation: 14 },
        this.scene
      );
      outerPlume.rotation.x = Math.PI * 0.5;
      outerPlume.position.set(0, 0, -1.07); // Base sits flush at nozzle lip (z=0 in pivot), tip extends strictly backward (-Z)!
      outerPlume.material = this.afterburnerMat;
      outerPlume.isPickable = false;
      outerPlume.parent = abPivot;

      const innerCore = MeshBuilder.CreateCylinder(
        `${id}_ab_core`,
        { diameterTop: 0.44, diameterBottom: 0.02, height: 1.35, tessellation: 12 },
        this.scene
      );
      innerCore.rotation.x = Math.PI * 0.5;
      innerCore.position.set(0, 0, -0.67);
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

    this.vehicles.push({
      id,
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
      wakeMesh: null,
      radarNode: null,
      periscopeNode: null,
      wheelMeshes,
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
      hp: type === 'tank' ? 650 : type === 'jet' ? 380 : type === 'helicopter' ? 420 : 280,
      maxHp: type === 'tank' ? 650 : type === 'jet' ? 380 : type === 'helicopter' ? 420 : 280,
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
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: type === 'tank' ? 3.2 : type === 'jet' ? 0.055 : type === 'jeep' ? 0.095 : 0.11,
      secondaryCooldown: 0,
      cmCooldown: 0,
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
      savedMaterials,
      thermalMaterials: Array.from(thermalMatSet),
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
   * Constructs ultra-detailed military PBR Naval Vessels (2–3 merged draw calls each!):
   * - Patrol Boat: US RCB-90 Interceptor / RU Project 03160 Raptor (V-planing stealth hull + rotating 25mm bow turret)
   * - Warship: US Arleigh Burke DDG / RU Steregushchiy Corvette (stealth Aegis superstructure + spinning radar + rotating 127mm/100mm gun + CIWS + helipad)
   * - Submarine: US Virginia-Class SSN / RU Yasen-Class SSN (anechoic teardrop pressure hull + diving planes + retractable photonic periscope + stern pump-jet!)
   */
  private createNavalVehicle(
    id: string,
    name: string,
    type: 'patrol_boat' | 'warship' | 'submarine',
    homeTeam: Team,
    x: number,
    z: number,
    yaw: number
  ): void {
    const root = new TransformNode(`veh_master_${id}`, this.scene);
    const hullExt = this.getHullHalfExtents(type);
    const minDraft = type === 'patrol_boat' ? 2.5 : 6.0;
    const clearSpot = this.findClearNavalSpawnSpot(x, z, minDraft, hullExt.h, hullExt.hw, hullExt.hl, yaw);

    const savedMaterials = new Map<AbstractMesh, Material | null>();
    const thermalMatSet = new Set<PBRMaterial>();
    const allVehMeshes: AbstractMesh[] = [];
    const detailMeshes: AbstractMesh[] = [];

    // Grounded military naval PBR materials (calibrated for steelDiff ~0.36 base luminance -> sunlit Naval Haze Gray!)
    const hullMat = new PBRMaterial(`naval_hull_${id}`, this.scene);
    hullMat.albedoTexture = this.assets.textures.steelDiff;
    hullMat.bumpTexture = this.assets.textures.armorNor;
    hullMat.bumpTexture.level = 0.62;
    hullMat.metallic = type === 'submarine' ? 0.28 : 0.24;
    hullMat.roughness = type === 'submarine' ? 0.56 : 0.48;
    hullMat.environmentIntensity = 1.05;
    hullMat.backFaceCulling = false;
    if (type === 'submarine') {
      hullMat.albedoColor = homeTeam === 'US' ? new Color3(0.36, 0.40, 0.45) : new Color3(0.40, 0.38, 0.39);
    } else {
      hullMat.albedoColor = homeTeam === 'US' ? new Color3(0.88, 0.93, 0.98) : new Color3(0.74, 0.82, 0.90);
    }
    thermalMatSet.add(hullMat);

    const accentMat = new PBRMaterial(`naval_accent_${id}`, this.scene);
    accentMat.albedoTexture = this.assets.textures.steelDiff;
    accentMat.bumpTexture = this.assets.textures.steelNor;
    accentMat.bumpTexture.level = 0.52;
    accentMat.metallic = 0.26;
    accentMat.roughness = 0.54;
    accentMat.environmentIntensity = 0.95;
    accentMat.backFaceCulling = false;
    accentMat.albedoColor =
      type === 'submarine'
        ? homeTeam === 'US'
          ? new Color3(0.56, 0.62, 0.68)
          : new Color3(0.84, 0.34, 0.26)
        : homeTeam === 'US'
        ? new Color3(0.46, 0.52, 0.58)
        : new Color3(0.88, 0.36, 0.28);
    thermalMatSet.add(accentMat);

    const glassMat = new PBRMaterial(`naval_glass_${id}`, this.scene);
    glassMat.albedoColor = new Color3(0.14, 0.30, 0.42);
    glassMat.emissiveColor = new Color3(0.06, 0.14, 0.18);
    glassMat.metallic = 0.85;
    glassMat.roughness = 0.10;
    glassMat.environmentIntensity = 1.35;
    glassMat.backFaceCulling = false;
    thermalMatSet.add(glassMat);

    const hullParts: Mesh[] = [];
    const accentParts: Mesh[] = [];
    const glassParts: Mesh[] = [];
    let turretNode: TransformNode | null = null;
    let radarNode: TransformNode | null = null;
    let periscopeNode: TransformNode | null = null;
    let wakeMesh: Mesh | null = null;

    if (type === 'patrol_boat') {
      // === FAST ATTACK PATROL BOAT (12.6m long, 3.6m beam): V-Planing Hull + Armored Wheelhouse + Bow 25mm Turret ===
      const mainHull = MeshBuilder.CreateBox(`${id}_mhull`, { width: 3.3, height: 1.35, depth: 8.8 }, this.scene);
      mainHull.position.set(0, 0.42, -0.9);
      hullParts.push(mainHull);

      // Sharp tapered V-bow wave-piercer (+Z forward)
      const bow = MeshBuilder.CreateCylinder(`${id}_bow`, { diameterTop: 0.32, diameterBottom: 3.35, height: 4.1, tessellation: 4 }, this.scene);
      bow.rotation.set(Math.PI * 0.5, 0, Math.PI * 0.25);
      bow.scaling.set(0.82, 1.0, 0.46);
      bow.position.set(0, 0.48, 5.1);
      hullParts.push(bow);

      // Dark waterline rubbing strake bumper & transom waterjet guard
      const strake = MeshBuilder.CreateBox(`${id}_strake`, { width: 3.55, height: 0.28, depth: 9.2 }, this.scene);
      strake.position.set(0, 0.18, -0.8);
      accentParts.push(strake);

      // Sloped stealth wheelhouse cabin
      const cabin = MeshBuilder.CreateBox(`${id}_cabin`, { width: 2.55, height: 1.45, depth: 4.4 }, this.scene);
      cabin.position.set(0, 1.72, -0.2);
      hullParts.push(cabin);

      // Tinted armored wrap-around bridge windshield
      const windshield = MeshBuilder.CreateBox(`${id}_wind`, { width: 2.38, height: 0.62, depth: 0.45 }, this.scene);
      windshield.position.set(0, 2.02, 1.98);
      windshield.rotation.x = -0.32;
      glassParts.push(windshield);

      // Aft radar arch + radome + twin outboard waterjet shrouds
      const arch = MeshBuilder.CreateBox(`${id}_arch`, { width: 2.5, height: 0.22, depth: 0.35 }, this.scene);
      arch.position.set(0, 3.05, -1.9);
      accentParts.push(arch);
      const radome = MeshBuilder.CreateCylinder(`${id}_radome`, { diameter: 0.72, height: 0.36, tessellation: 12 }, this.scene);
      radome.position.set(0, 3.28, -1.9);
      hullParts.push(radome);
      for (const sx of [-0.95, 0.95]) {
        const post = MeshBuilder.CreateBox(`${id}_apost_${sx}`, { width: 0.18, height: 1.0, depth: 0.24 }, this.scene);
        post.position.set(sx, 2.60, -1.9);
        accentParts.push(post);
        const jetNoz = MeshBuilder.CreateCylinder(`${id}_wjet_${sx}`, { diameter: 0.44, height: 0.85, tessellation: 10 }, this.scene);
        jetNoz.rotation.x = Math.PI * 0.5;
        jetNoz.position.set(sx, 0.14, -5.55);
        accentParts.push(jetNoz);
      }

      // Rotating Bow 25mm Mk-38 Autocannon Turret!
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 1.18, 3.15);
      turretNode.parent = root;
      const tBase = MeshBuilder.CreateCylinder(`${id}_tbase`, { diameterTop: 0.92, diameterBottom: 1.15, height: 0.62, tessellation: 10 }, this.scene);
      tBase.position.set(0, 0.31, 0);
      const tGun = MeshBuilder.CreateCylinder(`${id}_tgun`, { diameterTop: 0.11, diameterBottom: 0.16, height: 2.35, tessellation: 8 }, this.scene);
      tGun.rotation.x = Math.PI * 0.5;
      tGun.position.set(0, 0.42, 1.25);
      const tMerged = Mesh.MergeMeshes([tBase, tGun], true, true, undefined, false, false)!;
      tMerged.name = `${id}_turret_merged`;
      tMerged.material = accentMat;
      tMerged.parent = turretNode;
      tMerged.receiveShadows = true;
      savedMaterials.set(tMerged, accentMat);
      allVehMeshes.push(tMerged);

      // Animated frothy white V-wake behind stern
      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 5.4, height: 14.0 }, this.scene);
      wakeMesh.position.set(0, 0.14, -11.5);
      wakeMesh.material = this.navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allVehMeshes.push(wakeMesh);
    } else if (type === 'warship') {
      // === GUIDED-MISSILE DESTROYER / CORVETTE (30.0m long, 6.4m beam, 8.6m mast — sails under ALL +11.2m bridges!) ===
      const mainHull = MeshBuilder.CreateBox(`${id}_dhull`, { width: 6.1, height: 3.1, depth: 21.0 }, this.scene);
      mainHull.position.set(0, 0.95, -2.0);
      hullParts.push(mainHull);

      // Sharp flared destroyer clipper bow (+Z forward)
      const bow = MeshBuilder.CreateCylinder(`${id}_dbow`, { diameterTop: 0.35, diameterBottom: 6.2, height: 9.6, tessellation: 4 }, this.scene);
      bow.rotation.set(Math.PI * 0.5, 0, Math.PI * 0.25);
      bow.scaling.set(0.76, 1.0, 0.54);
      bow.position.set(0, 1.15, 11.4);
      hullParts.push(bow);

      // Red-oxide / dark anti-fouling boot-top waterline band + rear helipad deck marking
      const bootBand = MeshBuilder.CreateBox(`${id}_boot`, { width: 6.28, height: 0.85, depth: 22.0 }, this.scene);
      bootBand.position.set(0, 0.02, -1.8);
      accentParts.push(bootBand);

      const helipad = MeshBuilder.CreateBox(`${id}_hpad`, { width: 5.2, height: 0.14, depth: 6.4 }, this.scene);
      helipad.position.set(0, 2.55, -9.2);
      accentParts.push(helipad);

      // Multi-tier Aegis / stealth tumblehome deckhouse superstructure + octagonal phased-array radar panels
      const lowerDeckhouse = MeshBuilder.CreateBox(`${id}_deckh1`, { width: 4.8, height: 2.35, depth: 11.2 }, this.scene);
      lowerDeckhouse.position.set(0, 3.55, -0.4);
      hullParts.push(lowerDeckhouse);

      const bridgeTower = MeshBuilder.CreateBox(`${id}_bridge`, { width: 4.1, height: 1.95, depth: 5.4 }, this.scene);
      bridgeTower.position.set(0, 5.45, 1.2);
      hullParts.push(bridgeTower);

      const bridgeWin = MeshBuilder.CreateBox(`${id}_bwin`, { width: 3.85, height: 0.65, depth: 1.4 }, this.scene);
      bridgeWin.position.set(0, 5.75, 3.65);
      glassParts.push(bridgeWin);

      // Stealth funnel stack & aft helicopter hangar block
      const stack = MeshBuilder.CreateBox(`${id}_stack`, { width: 2.6, height: 1.95, depth: 3.2 }, this.scene);
      stack.position.set(0, 5.4, -3.6);
      accentParts.push(stack);

      // Forward Mk-41 VLS missile deck cells + Phalanx / AK-630 CIWS dome
      const vlsDeck = MeshBuilder.CreateBox(`${id}_vls`, { width: 3.2, height: 0.34, depth: 3.6 }, this.scene);
      vlsDeck.position.set(0, 2.65, 6.2);
      accentParts.push(vlsDeck);
      const ciws = MeshBuilder.CreateCylinder(`${id}_ciws`, { diameter: 0.92, height: 1.35, tessellation: 10 }, this.scene);
      ciws.position.set(0, 4.95, 4.85);
      hullParts.push(ciws);

      // Spinning naval radar mast atop bridge (total height = 8.4m -> sails cleanly under +11.2m bridges!)
      radarNode = new TransformNode(`${id}_radar_mast`, this.scene);
      radarNode.position.set(0, 6.65, 0.8);
      radarNode.parent = root;
      const mastPole = MeshBuilder.CreateCylinder(`${id}_mpole`, { diameterTop: 0.22, diameterBottom: 0.55, height: 1.75, tessellation: 8 }, this.scene);
      mastPole.position.set(0, 0.82, 0);
      const radarBar = MeshBuilder.CreateBox(`${id}_rbar`, { width: 3.1, height: 0.34, depth: 0.36 }, this.scene);
      radarBar.position.set(0, 1.62, 0);
      const rMerged = Mesh.MergeMeshes([mastPole, radarBar], true, true, undefined, false, false)!;
      rMerged.name = `${id}_radar_merged`;
      rMerged.material = accentMat;
      rMerged.parent = radarNode;
      savedMaterials.set(rMerged, accentMat);
      allVehMeshes.push(rMerged);

      // 360° Rotating Bow 127mm Mk-45 / 100mm A-190 Stealth Naval Deck Gun Turret!
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 2.55, 9.4);
      turretNode.parent = root;
      const gHouse = MeshBuilder.CreateBox(`${id}_ghouse`, { width: 2.1, height: 1.45, depth: 2.65 }, this.scene);
      gHouse.position.set(0, 0.72, 0);
      const gBarrel = MeshBuilder.CreateCylinder(`${id}_gbarrel`, { diameterTop: 0.20, diameterBottom: 0.28, height: 5.2, tessellation: 10 }, this.scene);
      gBarrel.rotation.x = Math.PI * 0.5 - 0.08;
      gBarrel.position.set(0, 0.92, 3.2);
      const gMerged = Mesh.MergeMeshes([gHouse, gBarrel], true, true, undefined, false, false)!;
      gMerged.name = `${id}_gun_merged`;
      gMerged.material = hullMat;
      gMerged.parent = turretNode;
      gMerged.receiveShadows = true;
      savedMaterials.set(gMerged, hullMat);
      allVehMeshes.push(gMerged);

      // Wide churning destroyer wake behind stern
      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 10.5, height: 24.0 }, this.scene);
      wakeMesh.position.set(0, 0.14, -22.5);
      wakeMesh.material = this.navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allVehMeshes.push(wakeMesh);
    } else {
      // === NUCLEAR ATTACK SUBMARINE (26.0m long, 4.2m beam): Anechoic Teardrop Hull + Sail + Diving Planes + Periscope ===
      const pressureHull = MeshBuilder.CreateCylinder(`${id}_shull`, { diameter: 3.9, height: 18.0, tessellation: 18 }, this.scene);
      pressureHull.rotation.x = Math.PI * 0.5;
      pressureHull.position.set(0, -0.35, -0.5);
      hullParts.push(pressureHull);

      // Rounded hydro-acoustic sonar dome bow (+Z forward)
      const bowDome = MeshBuilder.CreateSphere(`${id}_sbow`, { diameterX: 3.9, diameterY: 3.85, diameterZ: 7.4, segments: 14 }, this.scene);
      bowDome.position.set(0, -0.35, 8.6);
      hullParts.push(bowDome);

      // Tapered hydrodynamic stern cone + shrouded pump-jet propulsor (-Z aft)
      const sternCone = MeshBuilder.CreateCylinder(`${id}_sstern`, { diameterTop: 3.85, diameterBottom: 0.72, height: 7.2, tessellation: 16 }, this.scene);
      sternCone.rotation.x = Math.PI * 0.5;
      sternCone.position.set(0, -0.35, -12.6);
      hullParts.push(sternCone);

      const propShroud = MeshBuilder.CreateTorus(`${id}_pshroud`, { diameter: 1.55, thickness: 0.24, tessellation: 14 }, this.scene);
      propShroud.position.set(0, -0.35, -15.6);
      accentParts.push(propShroud);

      // Cruciform stern diving planes & vertical rudder fins
      const sternH = MeshBuilder.CreateBox(`${id}_stfin_h`, { width: 4.5, height: 0.22, depth: 1.8 }, this.scene);
      sternH.position.set(0, -0.35, -13.6);
      accentParts.push(sternH);
      const sternV = MeshBuilder.CreateBox(`${id}_stfin_v`, { width: 0.24, height: 4.2, depth: 2.1 }, this.scene);
      sternV.position.set(0, -0.15, -13.6);
      accentParts.push(sternV);

      // Sleek forward Conning Tower / Sail + Fairwater Diving Planes + Flat Casing Deck!
      const deckCasing = MeshBuilder.CreateBox(`${id}_casing`, { width: 2.35, height: 0.55, depth: 17.6 }, this.scene);
      deckCasing.position.set(0, 1.48, -0.6);
      hullParts.push(deckCasing);

      const sail = MeshBuilder.CreateBox(`${id}_sail`, { width: 1.65, height: 3.25, depth: 5.4 }, this.scene);
      sail.position.set(0, 3.05, 3.2);
      hullParts.push(sail);

      const sailPlanes = MeshBuilder.CreateBox(`${id}_splanes`, { width: 5.0, height: 0.18, depth: 1.35 }, this.scene);
      sailPlanes.position.set(0, 3.45, 3.7);
      accentParts.push(sailPlanes);

      const sailStripe = MeshBuilder.CreateBox(`${id}_sstripe`, { width: 1.72, height: 0.36, depth: 5.48 }, this.scene);
      sailStripe.position.set(0, 4.35, 3.2);
      accentParts.push(sailStripe);

      // Retractable Photonic Periscope & Communications Mast atop Conning Tower!
      periscopeNode = new TransformNode(`${id}_periscope`, this.scene);
      periscopeNode.position.set(0, 4.65, 4.2);
      periscopeNode.parent = root;
      const pTube = MeshBuilder.CreateCylinder(`${id}_ptube`, { diameter: 0.24, height: 2.4, tessellation: 10 }, this.scene);
      pTube.position.set(0, 1.15, 0);
      const pHead = MeshBuilder.CreateBox(`${id}_phead`, { width: 0.38, height: 0.34, depth: 0.62 }, this.scene);
      pHead.position.set(0, 2.35, 0.16);
      const pMerged = Mesh.MergeMeshes([pTube, pHead], true, true, undefined, false, false)!;
      pMerged.name = `${id}_periscope_merged`;
      pMerged.material = accentMat;
      pMerged.parent = periscopeNode;
      savedMaterials.set(pMerged, accentMat);
      allVehMeshes.push(pMerged);

      // Subtle surfaced submarine bow/stern wake (hidden automatically when submerged!)
      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 6.4, height: 18.0 }, this.scene);
      wakeMesh.position.set(0, 0.12, -20.5);
      wakeMesh.material = this.navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allVehMeshes.push(wakeMesh);
    }

    // Merge hull / accent / glass into at most 3 draw calls!
    const finishGroup = (parts: Mesh[], mName: string, mat: PBRMaterial, castShadow: boolean) => {
      if (parts.length === 0) return;
      const merged = parts.length === 1 ? parts[0] : Mesh.MergeMeshes(parts, true, true, undefined, false, false);
      if (!merged) return;
      merged.name = mName;
      merged.material = mat;
      merged.parent = root;
      merged.receiveShadows = true;
      merged.isPickable = true;
      if (castShadow) this.shadowCasters.push(merged);
      savedMaterials.set(merged, mat);
      allVehMeshes.push(merged);
    };
    finishGroup(hullParts, `${id}_hull_merged`, hullMat, false);
    finishGroup(accentParts, `${id}_accent_merged`, accentMat, false);
    finishGroup(glassParts, `${id}_glass_merged`, glassMat, false);

    root.position.set(clearSpot.x, clearSpot.y, clearSpot.z);
    root.rotation.y = yaw;
    this.assets.forceUpdateHierarchy(root);

    const maxHp = type === 'warship' ? 1450 : type === 'submarine' ? 1050 : 480;
    const primaryReload = type === 'warship' ? 2.6 : type === 'submarine' ? 3.4 : 0.12;
    const maxOrd = type === 'submarine' ? 8 : type === 'warship' ? 0 : 0;

    this.vehicles.push({
      id,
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
      wakeMesh,
      radarNode,
      periscopeNode,
      wheelMeshes: [],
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
      hp: maxHp,
      maxHp,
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
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: primaryReload,
      secondaryCooldown: 0,
      cmCooldown: 0,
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
      savedMaterials,
      thermalMaterials: Array.from(thermalMatSet),
    });
  }

  /** Restores entire vehicle fleet cleanly on match reset and disposes any active wreck smoke plumes. */
  public reset(): void {
    this.setThermalMode(false);
    for (const v of this.vehicles) {
      if (v.wreckSmoke) {
        v.wreckSmoke.dispose();
        v.wreckSmoke = null;
      }
      for (const ag of v.animations) ag.stop();
      v.alive = true;
      v.hp = v.maxHp;
      v.team = v.homeTeam;
      v.driverId = null;
      v.wreckTimer = 0;
      v.respawnTimer = 0;
      v.primaryCooldown = 0;
      v.secondaryCooldown = 0;
      v.cmCooldown = 0;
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
      if (v.wakeMesh) v.wakeMesh.setEnabled(false);
      v.root.rotationQuaternion = null;
      v.root.position.copyFrom(v.position);
      v.root.rotation.set(0, v.yaw, 0);
      if (v.turretNode) v.turretNode.rotation.y = 0;
      if (v.barrelNode) v.barrelNode.rotation.x = 0;
      v.root.setEnabled(true);
    }
  }

  /** Switches live vehicle hot engines/armor into true white-hot FLIR thermal contrast! */
  public setThermalMode(active: boolean): void {
    if (this.thermalActive === active) return;
    this.thermalActive = active;
    for (const v of this.vehicles) {
      for (let i = 0; i < v.thermalMaterials.length; i++) {
        const mat = v.thermalMaterials[i];
        if (active && v.alive) {
          const mName = (mat.name ?? '').toLowerCase();
          const g = mName.includes('glass') || mName.includes('mirror') ? 0.55 : i % 2 === 0 ? 1.55 : 1.85;
          mat.emissiveColor.set(g, g * 1.03, g);
        } else {
          mat.emissiveColor.set(0, 0, 0);
        }
      }
    }
  }

  /**
   * Returns nearest alive enterable vehicle — INCLUDING ALL ENEMY LAND, AIR & NAVAL VEHICLES (empty OR AI-occupied!).
   * Uses exact distance to the vehicle's oriented hull OBB so large helicopters, jets, warships & subs board smoothly!
   */
  public getNearestEnterable(pos: Vector3, maxHullDist = 5.5): VehicleInstance | null {
    let best: VehicleInstance | null = null;
    let bestD = Infinity;
    for (const v of this.vehicles) {
      if (!v.alive || v.driverId === 'player') continue;
      const limit = isNavalVehicle(v.type) ? Math.max(maxHullDist, 9.5) : maxHullDist;
      const dy = Math.abs(pos.y - v.position.y);
      if (dy > Math.max(5.5, v.height + 3.2)) continue;
      const cosY = Math.cos(v.yaw);
      const sinY = Math.sin(v.yaw);
      const dx = pos.x - v.position.x;
      const dz = pos.z - v.position.z;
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
  private activeDamageCb:
    | ((veh: VehicleInstance, dmg: number, attackerId: string, weaponName: string, isRear: boolean) => void)
    | null = null;

  public getHitTargets(
    onVehicleDamaged?: (veh: VehicleInstance, dmg: number, attackerId: string, weaponName: string, isRear: boolean) => void
  ): HitTargetVehicle[] {
    if (onVehicleDamaged) this.activeDamageCb = onVehicleDamaged;
    if (this.cachedHitTargets.length !== this.vehicles.length) {
      this.cachedHitTargets = this.vehicles.map((v) => ({
        id: v.id,
        team: v.team,
        position: v.position,
        forward: new Vector3(Math.sin(v.yaw), 0, Math.cos(v.yaw)),
        yaw: v.yaw,
        radius: v.radius,
        halfWidth: v.halfWidth,
        halfLength: v.halfLength,
        height: v.height,
        alive: v.alive,
        onHit: (damage, attackerId, weaponName, _hitPos, isRearHit) => {
          if (!v.alive) return;
          v.hp -= damage;
          v.lastAttackerId = attackerId;
          v.lastWeaponName = weaponName;
          this.activeDamageCb?.(v, damage, attackerId, weaponName, isRearHit);
          if (v.hp <= 0) {
            this.destroyVehicle(v);
          }
        },
      }));
    } else {
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        const t = this.cachedHitTargets[i];
        t.team = v.team;
        t.alive = v.alive;
        t.yaw = v.yaw;
        t.halfWidth = v.halfWidth;
        t.halfLength = v.halfLength;
        t.forward.set(Math.sin(v.yaw), 0, Math.cos(v.yaw));
      }
    }
    return this.cachedHitTargets;
  }

  private destroyVehicle(v: VehicleInstance): void {
    v.alive = false;
    v.hp = 0;
    v.driverId = null;
    v.isFirstPersonCam = false;
    v.isThermalOptic = false;
    v.speedKmh = 0;
    v.isBoosting = false;
    v.wreckTimer = 18;
    v.respawnTimer = 34;

    v.root.setEnabled(true);
    if (v.rotorDisc) v.rotorDisc.setEnabled(false);
    if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(false);
    if (v.afterburnerMesh) v.afterburnerMesh.setEnabled(false);
    if (v.wakeMesh) v.wakeMesh.setEnabled(false);
    for (const ag of v.animations) ag.stop();
    for (const mat of v.thermalMaterials) {
      mat.emissiveColor.set(0, 0, 0);
    }
    for (const [m] of v.savedMaterials) {
      m.material = this.wreckCharMat;
    }
    if (isNavalVehicle(v.type)) {
      v.subDepth = 0;
      v.targetSubDepth = 0;
      v.position.y = this.terrain.waterLevel - (v.type === 'warship' ? 1.6 : 1.0);
    } else {
      const gY = this.terrain.getWalkableHeightAt(v.position.x, v.position.y, v.position.z).y;
      v.position.y = Math.max(this.terrain.waterLevel - 0.5, gY);
    }
    v.root.rotationQuaternion = null;
    v.root.position.copyFrom(v.position);
    v.root.rotation.set(0.14, v.yaw, -0.11);

    this.tmpFxPos.set(v.position.x, v.position.y + 1.4, v.position.z);
    v.wreckSmoke = this.vfx.spawnPersistentSmokePlume(this.tmpFxPos, 0.72);
    this.tmpFxPos.y = v.position.y + 1.5;
    this.vfx.spawnExplosion(this.tmpFxPos, 2.4);
    this.terrain.addBlastScorch(v.position.x, v.position.z, 9.0);
    const camPos = this.scene.activeCamera?.globalPosition;
    const dist = camPos ? Vector3.Distance(v.position, camPos) : 0;
    this.audio.playExplosion(dist, 1.45);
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
    const groundY = this.terrain.getWalkableHeightAt(this.tmpFireMuzzle.x, refY, this.tmpFireMuzzle.z).y;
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
    aimTargetPoint?: Vector3
  ): boolean {
    if (!v.alive || v.primaryCooldown > 0) return false;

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
        damage: 210,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: `${v.name} ${v.homeTeam === 'RU' || v.name.includes('T-90') ? '125MM' : '120MM'}`,
        kind: 'tank_shell',
        splashRadius: 11.5,
        splashDamage: 165,
        vehicleDamageMult: 1.5,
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
        damage: 42,
        headshotMult: 1.6,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? '30MM 2A42 NAVAL' : '25MM MK-38 AUTOCANNON',
        kind: 'bullet',
        splashRadius: 3.2,
        splashDamage: 38,
        vehicleDamageMult: 0.72,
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
        damage: 240,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: isRu ? '100MM A-190 NAVAL GUN' : '127MM MK-45 DECK GUN',
        kind: 'tank_shell',
        splashRadius: 13.5,
        splashDamage: 195,
        vehicleDamageMult: 1.75,
        isPlayerOwned: isPlayer,
      });
      this.vfx.spawnImpact(this.tmpFireMuzzle, this.tmpFireDir, 'metal');
      this.audio.playTankCannon(this.getWeaponAudioDist(v, isPlayer));
      v.pitch -= 0.022;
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
        damage: 295,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'UGST HEAVY TORPEDO' : 'MK-48 ADCAP TORPEDO',
        kind: 'torpedo',
        splashRadius: 14.5,
        splashDamage: 240,
        vehicleDamageMult: 2.35,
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
        damage: 34,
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

    if (v.type === 'helicopter' || v.type === 'jet') {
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
        damage: isJet ? 36 : 45,
        headshotMult: 1.5,
        team,
        ownerId: attackerId,
        weaponName: isJet ? '20MM VULCAN' : '30MM AUTOCANNON',
        kind: 'bullet',
        splashRadius: isJet ? 2.6 : 3.4,
        splashDamage: isJet ? 34 : 42,
        vehicleDamageMult: isJet ? 0.72 : 0.65,
        isPlayerOwned: isPlayer,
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
    aimTargetPoint?: Vector3
  ): boolean {
    if (!v.alive || v.secondaryCooldown > 0) return false;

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
        damage: 24,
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
        damage: 32,
        headshotMult: 1.5,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'AK-630 CIWS' : 'PHALANX CIWS',
        kind: 'bullet',
        splashRadius: 2.2,
        splashDamage: 26,
        vehicleDamageMult: 0.68,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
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
        damage: 28,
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
        damage: 210,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: v.homeTeam === 'RU' ? 'KALIBR VLS MISSILE' : 'TOMAHAWK VLS MISSILE',
        kind: 'rocket',
        splashRadius: 13.0,
        splashDamage: 185,
        vehicleDamageMult: 1.95,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('rpg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if ((v.type === 'helicopter' || v.type === 'jet') && v.rocketsAmmo > 0) {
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

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: isJet ? 155 : 118,
        gravityScale: isJet ? 0.14 : 0.22,
        damage: isJet ? 165 : 130,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: isJet ? 'AGM-65 MISSILES' : 'HYDRA ROCKETS',
        kind: 'rocket',
        splashRadius: isJet ? 11.5 : 9.0,
        splashDamage: isJet ? 150 : 120,
        vehicleDamageMult: isJet ? 1.85 : 1.65,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('rpg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    return false;
  }

  public triggerCountermeasure(v: VehicleInstance): boolean {
    if (!v.alive || v.cmCooldown > 0) return false;
    v.cmCooldown = 12;
    if (v.type === 'helicopter' || v.type === 'jet') {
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
   * - Smooth coastline shoal deflection + OBB pier/ship collisions + Zeno's Paradox open-ocean border!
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
        v.targetSubDepth = Math.max(0, Math.min(maxSafeDepth, v.targetSubDepth + depthCmd * 6.5 * dt));
      } else {
        v.targetSubDepth = Math.min(v.targetSubDepth, maxSafeDepth);
      }
      const prevDepth = v.subDepth;
      v.subDepth += (v.targetSubDepth - v.subDepth) * Math.min(1, dt * 3.4);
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
    const maxRev = isBoat ? 8.5 : 5.5;
    const accel = isBoat ? (v.isBoosting ? 18.0 : 12.5) : isSub ? 5.8 : 4.8;
    const turnRate = isBoat ? 1.55 : isSub ? 0.68 : 0.56;

    const preSinY = Math.sin(v.yaw);
    const preCosY = Math.cos(v.yaw);
    const curFwd = v.velocity.x * preSinY + v.velocity.z * preCosY;

    // Rudder helm turning (boats turn sharply; warships & subs turn smoothly even at slow steerageway!)
    if (Math.abs(steer) > 0.01) {
      const steerAuth = isBoat ? Math.min(1, Math.abs(curFwd) / 3.5 + 0.38) : Math.min(1, Math.abs(curFwd) / 3.0 + 0.45);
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
    const zx = stepZenoBorderCoord(prevX, v.velocity.x, dt, navStart, navLimit);
    const zz = stepZenoBorderCoord(prevZ, v.velocity.z, dt, navStart, navLimit);
    v.borderSlowFactor = Math.min(zx.factor, zz.factor);

    let candX = Math.max(-navLimit, Math.min(navLimit, zx.next));
    let candZ = Math.max(-navLimit, Math.min(navLimit, zz.next));

    // Coastline & shallow shoal grounding guard (check bow, center & stern against min keel draft!)
    const minDraft = isBoat ? 1.2 : isSub ? Math.max(2.6, v.subDepth + 1.8) : 2.8;
    const checkDraftAt = (tx: number, tz: number): boolean => {
      const bowX = tx + sinY * (v.halfLength * 0.78);
      const bowZ = tz + cosY * (v.halfLength * 0.78);
      const stnX = tx - sinY * (v.halfLength * 0.78);
      const stnZ = tz - cosY * (v.halfLength * 0.78);
      const dC = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(tx, tz);
      const dB = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(bowX, bowZ);
      const dS = this.terrain.waterLevel - this.terrain.getGroundHeightOnly(stnX, stnZ);
      return dC >= minDraft && dB >= minDraft * 0.85 && dS >= minDraft * 0.85;
    };

    if (!checkDraftAt(candX, candZ)) {
      // Allow smooth sliding along the coastline contour instead of hard sticking!
      if (checkDraftAt(candX, prevZ)) {
        candZ = prevZ;
        v.velocity.z *= 0.25;
      } else if (checkDraftAt(prevX, candZ)) {
        candX = prevX;
        v.velocity.x *= 0.25;
      } else {
        candX = prevX;
        candZ = prevZ;
        v.velocity.x *= -0.22;
        v.velocity.z *= -0.22;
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
      false,
      true
    );
    candX = colRes.x;
    candZ = colRes.z;
    if (colRes.hit) {
      const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
      if (vn < 0) {
        v.velocity.x -= 1.2 * vn * colRes.normalX;
        v.velocity.z -= 1.2 * vn * colRes.normalZ;
      }
    }

    // Ship-vs-Ship OBB SAT separation
    for (let oi = 0; oi < this.vehicles.length; oi++) {
      const other = this.vehicles[oi];
      if (other === v || !other.alive || !isNavalVehicle(other.type)) continue;
      if (Math.abs(waterlineY - other.position.y) > Math.max(v.height, other.height) + 1.5) continue;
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
        const vn = v.velocity.x * this.tmpSat.normalX + v.velocity.z * this.tmpSat.normalZ;
        if (vn < 0) {
          v.velocity.x -= 1.15 * vn * this.tmpSat.normalX;
          v.velocity.z -= 1.15 * vn * this.tmpSat.normalZ;
        }
      }
    }

    v.position.x = candX;
    v.position.z = candZ;
    // Ocean wave buoyancy bobbing damped out when submerged in a Submarine!
    const surfFactor = isSub ? Math.max(0, 1 - v.subDepth / 3.0) : 1.0;
    const swellBob =
      (Math.sin(candX * 0.085 + candZ * 0.062 + this.waveClock * 1.45) * 0.14 +
        Math.cos(candX * 0.14 - candZ * 0.11 + this.waveClock * 1.95) * 0.07) *
      surfFactor;
    v.position.y = waterlineY + swellBob;

    // Realistic hull pitch (planing bow rise on Patrol Boat / dive trim on Submarine!) & rudder bank heel
    const planingPitch = isBoat ? -Math.max(0, nextFwd / 24) * 0.10 : isSub ? (v.targetSubDepth - v.subDepth) * 0.032 : 0;
    const swellPitch = Math.cos(candX * 0.08 + this.waveClock * 1.4) * (isBoat ? 0.028 : 0.012) * surfFactor;
    const targetPitch = Math.max(-0.24, Math.min(0.24, planingPitch + swellPitch));
    const targetRoll =
      -steer * (isBoat ? 0.16 : 0.055) * Math.min(1, Math.abs(nextFwd) / 10) +
      Math.sin(candZ * 0.09 + this.waveClock * 1.2) * (isBoat ? 0.032 : 0.014) * surfFactor;
    v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 6);
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 6);

    const safeDt = Math.max(0.001, dt);
    const actualFwd = ((v.position.x - prevX) * sinY + (v.position.z - prevZ) * cosY) / safeDt;
    v.speedKmh = actualFwd * 3.6;
  }

  public driveGroundVehicle(v: VehicleInstance, dt: number, throttle: number, steer: number, boost: boolean): void {
    const depth = this.terrain.getWaterDepthAt(v.position.x, v.position.y, v.position.z);
    v.inDeepWater = depth > 1.15;
    v.throttleInput = throttle;

    // Humvee / GAZ Tigr Turbo Boost with smooth drain & recharge
    const wantsBoost = v.type === 'jeep' && boost && Math.abs(throttle) > 0.1 && !v.inDeepWater;
    if (wantsBoost && v.boostEnergy > 0.05) {
      v.isBoosting = true;
      v.boostEnergy = Math.max(0, v.boostEnergy - 0.38 * dt);
    } else {
      v.isBoosting = false;
      v.boostEnergy = Math.min(1, v.boostEnergy + 0.22 * dt);
    }

    const waterSpeedMult = depth > 1.15 ? 0.34 : depth > 0.35 ? 0.68 : 1.0;
    const maxSpeed = (v.type === 'tank' ? 15.0 : v.isBoosting ? 33.0 : 25.0) * waterSpeedMult;
    const accel = (v.type === 'tank' ? 13.0 : v.isBoosting ? 29.5 : 22.0) * (depth > 1.15 ? 0.55 : 1.0);

    const preSinY = Math.sin(v.yaw);
    const preCosY = Math.cos(v.yaw);
    this.tmpFwd.set(preSinY, 0, preCosY);
    const curSpeed = Vector3.Dot(v.velocity, this.tmpFwd);

    // Tanks neutral-steer cleanly in place at any speed; jeeps steer proportional to speed with natural reverse steering!
    if (Math.abs(steer) > 0.01) {
      if (v.type === 'tank') {
        v.yaw = wrapAnglePi(v.yaw + steer * 1.25 * dt);
      } else {
        const steerFactor = Math.min(1, Math.abs(curSpeed) / 4.5 + 0.22);
        const revSign = curSpeed < -0.5 ? -1 : 1;
        v.yaw = wrapAnglePi(v.yaw + steer * 1.85 * steerFactor * revSign * dt);
      }
    }

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);
    this.tmpFwd.set(sinY, 0, cosY);

    let nextSpeed = curSpeed + throttle * accel * dt;
    if (Math.abs(throttle) < 0.05) {
      nextSpeed *= Math.pow(depth > 0.35 ? 0.025 : 0.08, dt);
    } else if (depth > 0.35) {
      nextSpeed *= Math.pow(0.45, dt);
    }
    nextSpeed = Math.max(-maxSpeed * 0.55, Math.min(maxSpeed, nextSpeed));

    const prevX = v.position.x;
    const prevZ = v.position.z;
    v.velocity.x = sinY * nextSpeed;
    v.velocity.z = cosY * nextSpeed;

    // Zeno's Paradox asymptotic border slowdown (frame-rate independent progressive slowdown!)
    const borderStart = MAP_HALF - 52;
    const borderLimit = MAP_HALF - 8;
    const zx = stepZenoBorderCoord(prevX, v.velocity.x, dt, borderStart, borderLimit);
    const zz = stepZenoBorderCoord(prevZ, v.velocity.z, dt, borderStart, borderLimit);
    v.borderSlowFactor = Math.min(zx.factor, zz.factor);

    const nextX = zx.next;
    const nextZ = zz.next;
    const candY = this.terrain.getWalkableHeightAt(nextX, v.position.y, nextZ).y;

    // Exact 2D OBB-vs-OBB SAT + OBB-vs-Cylinder collisions matching exact hull width & length!
    const crushWalls = v.type === 'tank' && Math.abs(nextSpeed) >= 2.2;
    const colRes = this.destruction.resolveOBBCollisions(
      nextX,
      candY,
      nextZ,
      v.height,
      v.halfWidth,
      v.halfLength,
      v.yaw,
      this.tmpColRes,
      crushWalls,
      true
    );

    v.position.x = Math.max(-borderLimit, Math.min(borderLimit, colRes.x));
    v.position.z = Math.max(-borderLimit, Math.min(borderLimit, colRes.z));
    v.position.y = this.terrain.getWalkableHeightAt(v.position.x, candY, v.position.z).y;

    if (colRes.hit) {
      // Smooth wall-tangent sliding (NEVER reverse-bounce into a trap!)
      const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
      if (vn < 0) {
        v.velocity.x -= vn * colRes.normalX;
        v.velocity.z -= vn * colRes.normalZ;
        v.velocity.x *= 0.88;
        v.velocity.z *= 0.88;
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
      if (Math.abs(v.position.y - o.position.y) >= 3.5) continue;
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

      v.position.x = Math.max(-borderLimit, Math.min(borderLimit, v.position.x + nx * pen * wV));
      v.position.z = Math.max(-borderLimit, Math.min(borderLimit, v.position.z + nz * pen * wV));
      o.position.x = Math.max(-borderLimit, Math.min(borderLimit, o.position.x - nx * pen * wO));
      o.position.z = Math.max(-borderLimit, Math.min(borderLimit, o.position.z - nz * pen * wO));
      needsPostPushColliderResolve = true;

      // Keep displaced partner vehicle strictly outside static building/rock colliders too!
      const oCol = this.destruction.resolveOBBCollisions(
        o.position.x,
        o.position.y,
        o.position.z,
        o.height,
        o.halfWidth,
        o.halfLength,
        o.yaw,
        this.tmpColRes,
        false,
        true
      );
      o.position.x = Math.max(-borderLimit, Math.min(borderLimit, oCol.x));
      o.position.z = Math.max(-borderLimit, Math.min(borderLimit, oCol.z));
      if (o.type !== 'helicopter' && o.type !== 'jet') {
        o.position.y = this.terrain.getWalkableHeightAt(o.position.x, o.position.y, o.position.z).y;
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

        if (closing > 8.5 && massV > massO * 2 && o.team !== v.team) {
          o.hp = Math.max(1, o.hp - (closing - 7.5) * 3.5);
        }
      }
    }

    // Context-aware walkable floor height (stays cleanly under Bridge C when in riverbed!)
    const walk = this.terrain.getWalkableHeightAt(v.position.x, v.position.y, v.position.z);
    v.position.y = walk.y;

    // Slope check & smooth Caspian Valley pitch/roll alignment
    let norm = this.terrain.getNormalAtToRef(v.position.x, v.position.z, this.tmpNorm, v.position.y);
    if (norm.y < 0.58) {
      const push = (0.58 - norm.y) * 14 * dt;
      v.position.x = Math.max(-borderLimit, Math.min(borderLimit, v.position.x + norm.x * push));
      v.position.z = Math.max(-borderLimit, Math.min(borderLimit, v.position.z + norm.z * push));
      needsPostPushColliderResolve = true;
      const uphill = v.velocity.x * -norm.x + v.velocity.z * -norm.z;
      if (uphill > 0) {
        v.velocity.x += norm.x * uphill;
        v.velocity.z += norm.z * uphill;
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
        false,
        true
      );
      v.position.x = Math.max(-borderLimit, Math.min(borderLimit, postCol.x));
      v.position.z = Math.max(-borderLimit, Math.min(borderLimit, postCol.z));
      v.position.y = this.terrain.getWalkableHeightAt(v.position.x, v.position.y, v.position.z).y;
      norm = this.terrain.getNormalAtToRef(v.position.x, v.position.z, this.tmpNorm, v.position.y);
    }

    // Babylon.js left-handed Euler: +rotation.x pitches +Z downward; +rotation.z lifts +X upward
    this.tmpRight.set(cosY, 0, -sinY);
    const targetPitch = Math.asin(Math.max(-0.5, Math.min(0.5, Vector3.Dot(norm, this.tmpFwd))));
    const targetRoll = -Math.asin(Math.max(-0.5, Math.min(0.5, Vector3.Dot(norm, this.tmpRight))));
    v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 8);
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 8);

    // Accurate telemetry & spinning wheels from actual Zeno/collision-resolved displacement!
    const safeDt = Math.max(0.001, dt);
    const actualFwdSpeed = ((v.position.x - prevX) * sinY + (v.position.z - prevZ) * cosY) / safeDt;
    v.speedKmh = actualFwdSpeed * 3.6;
    if (v.wheelMeshes.length > 0 && Math.abs(actualFwdSpeed) > 0.05) {
      const wheelRot = (actualFwdSpeed / 0.45) * dt;
      for (let wi = 0; wi < v.wheelMeshes.length; wi++) {
        v.wheelMeshes[wi].rotation.x += wheelRot;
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

    // Persistent collective throttle (0..1); hover equilibrium ~= 9.81 / 23 = 0.4265
    if (Math.abs(collectiveAdjust) > 0.01) {
      v.flightThrottle = Math.max(0, Math.min(1, v.flightThrottle + collectiveAdjust * dt * 0.90));
    } else if (v.hoverAssist && v.hasLiftedOff) {
      const hoverEq = 9.81 / 23.0;
      const trim = hoverEq - v.velocity.y * 0.045;
      v.flightThrottle += (Math.max(0.18, Math.min(0.82, trim)) - v.flightThrottle) * (1 - Math.exp(-5.0 * dt));
    }

    // Smooth cursor yaw heading tracking (utg AIRCRAFT_ROTATION_GAIN feel!)
    if (targetYaw !== undefined) {
      const maxYawStep = 3.2 * dt;
      const yawStep = wrapAnglePi(targetYaw - v.yaw) * (1 - Math.exp(-4.2 * dt));
      v.yaw = wrapAnglePi(v.yaw + Math.max(-maxYawStep, Math.min(maxYawStep, yawStep)));
    }
    v.turretYaw = v.yaw;

    const walkY = this.terrain.getWalkableHeightAt(v.position.x, v.position.y, v.position.z).y;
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

    const gravity = 9.81;
    const collective = v.flightThrottle * 23.0;
    const dragF = fwdSpeed * (0.09 + Math.abs(fwdSpeed) * (fwdSpeed < 0 ? 0.006 : 0.0018));
    const dragS = sideSpeed * (0.16 + Math.abs(sideSpeed) * 0.004);
    const accF = rotorZ * collective - dragF;
    const accS = rotorX * collective - dragS;

    v.velocity.x += (accF * sinY + accS * cosY) * dt;
    v.velocity.z += (accF * cosY - accS * sinY) * dt;
    v.velocity.y += (rotorY * collective - gravity - v.velocity.y * 0.17) * dt;

    if (grounded && v.velocity.y <= 0) {
      const skidFriction = Math.exp(-7 * dt);
      v.velocity.x *= skidFriction;
      v.velocity.z *= skidFriction;
    }

    // Zeno's Paradox outer-valley airspace border (frame-rate independent progressive slowdown!)
    const airStart = MAP_HALF - 30;
    const airLimit = MAP_HALF + 55;
    const prevX = v.position.x;
    const prevZ = v.position.z;
    const zx = stepZenoBorderCoord(prevX, v.velocity.x, dt, airStart, airLimit);
    const zz = stepZenoBorderCoord(prevZ, v.velocity.z, dt, airStart, airLimit);
    v.borderSlowFactor = Math.min(zx.factor, zz.factor);

    const nextX = zx.next;
    const nextZ = zz.next;
    let nextY = v.position.y + v.velocity.y * dt;

    if (nextY > 180) {
      nextY = 180;
      v.velocity.y = Math.min(0, v.velocity.y);
    }

    const nextWalkY = this.terrain.getWalkableHeightAt(nextX, nextY, nextZ).y;
    const minY = Math.max(this.terrain.waterLevel + 0.35, nextWalkY);
    if (nextY <= minY + 0.04) {
      const hardSlam = v.velocity.y < -10.5;
      if (hardSlam) {
        v.hp -= Math.abs(v.velocity.y + 8) * 12;
        if (v.hp <= 0) {
          this.destroyVehicle(v);
          return;
        }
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
    const finalWalkY = this.terrain.getWalkableHeightAt(v.position.x, nextY, v.position.z).y;
    v.position.y = Math.max(Math.max(this.terrain.waterLevel + 0.35, finalWalkY), nextY);

    if (colRes.hit) {
      const vn = v.velocity.x * colRes.normalX + v.velocity.z * colRes.normalZ;
      if (vn < 0) {
        if (-vn > 14) {
          v.hp -= (-vn - 12) * 7;
          if (v.hp <= 0) {
            this.destroyVehicle(v);
            return;
          }
        }
        v.velocity.x -= 1.15 * vn * colRes.normalX;
        v.velocity.z -= 1.15 * vn * colRes.normalZ;
        v.velocity.x *= 0.80;
        v.velocity.z *= 0.80;
      }
    }

    const safeDt = Math.max(0.001, dt);
    v.speedKmh = (Math.hypot(v.position.x - prevX, v.position.z - prevZ) / safeDt) * 3.6;
    v.verticalSpeed = v.velocity.y;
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

    const nextX = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.x + v.velocity.x * dt));
    const nextZ = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.z + v.velocity.z * dt));
    let nextY = v.position.y + v.velocity.y * dt;
    const walkY = this.terrain.getWalkableHeightAt(nextX, nextY, nextZ).y;
    const minY = Math.max(this.terrain.waterLevel + 0.35, walkY);
    if (nextY < minY) {
      nextY = minY;
      v.velocity.y = 0;
    }
    if (nextY > 105) {
      nextY = 105;
      v.velocity.y = Math.min(0, v.velocity.y);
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
    v.verticalSpeed = v.velocity.y;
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

    const walkY = this.terrain.getWalkableHeightAt(v.position.x, v.position.y, v.position.z).y;
    const groundY = Math.max(this.terrain.waterLevel + 0.45, walkY);
    if (v.position.y > groundY + 3.2) v.hasLiftedOff = true;

    const highAlpha = Boolean(highAlphaHeld && v.hasLiftedOff);
    v.highAlphaActive = highAlpha;
    const onRunwayRollout = v.position.y <= groundY + 0.18 && v.flightThrottle < 0.25;

    // 1. Nose Orientation: 360° cursor aim + A/D roll + Arrow pitch + Shift High-Alpha 2.5x authority!
    const preAirSpd = v.velocity.length();
    const aeroAuth = !v.hasLiftedOff
      ? 1.0
      : highAlpha
      ? Math.max(0.32, v.flightThrottle)
      : Math.max(0.2, Math.min(1.0, preAirSpd / 26));
    const yawRateCap = (highAlpha ? 3.8 : 1.85) * aeroAuth;
    const pitchRateCap = (highAlpha ? 4.4 : 2.25) * aeroAuth;
    const rollRateCap = (highAlpha ? 5.0 : 3.8) * aeroAuth;

    const hasManualRoll = Math.abs(kbRoll) > 0.05 || Math.abs(flightRollDelta) > 0.0005;

    if (targetYaw !== undefined) {
      const yawErr = wrapAnglePi(targetYaw - v.yaw);
      const yawResp = highAlpha ? 6.8 : 3.4;
      const yawDelta = Math.max(-yawRateCap * dt, Math.min(yawRateCap * dt, yawErr * (1 - Math.exp(-yawResp * dt))));
      v.yaw = wrapAnglePi(v.yaw + yawDelta);
      // Coordinated auto-bank into cursor turns when airborne (yields to explicit A/D roll and runway rollout)
      if (v.hasLiftedOff && !onRunwayRollout && !hasManualRoll) {
        const targetBank = Math.max(-1.18, Math.min(1.18, -yawErr * (highAlpha ? 1.1 : 1.55)));
        const bankErr = wrapAnglePi(targetBank - v.roll);
        v.roll = wrapAnglePi(v.roll + Math.max(-rollRateCap * dt, Math.min(rollRateCap * dt, bankErr * (1 - Math.exp(-5.5 * dt)))));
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
      v.pitch = wrapAnglePi(v.pitch - kbPitch * pitchRateCap * 0.78 * dt);
    } else if (targetPitch !== undefined) {
      const desiredPitch = onRunwayRollout
        ? Math.max(-0.02, Math.min(0.02, targetPitch))
        : v.hasLiftedOff
        ? wrapAnglePi(targetPitch)
        : Math.max(-0.32, Math.min(0.02, targetPitch)); // On runway: pull nose up for takeoff, never dig into tarmac!
      const pErr = wrapAnglePi(desiredPitch - v.pitch);
      const pResp = highAlpha ? 7.5 : 4.2;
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
    const maxJetSpd = 96; // ~346 km/h crisp combat jet pace across 880m Iron Archipelago!

    if (!v.hasLiftedOff) {
      // Runway taxi, braking, takeoff acceleration & rotation
      const thrustAcc = v.flightThrottle * 36.0;
      const fwdSpd = Math.max(0, v.velocity.x * sinH + v.velocity.z * cosH);
      const wheelBrake = v.flightThrottle < 0.1 ? (airbrake || throttleAdjust < -0.1 ? 18.0 : 8.5) : 0;
      const rollDrag = 0.00145 * fwdSpd * fwdSpd + 0.12 * fwdSpd + wheelBrake;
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

      // (a) Gravity ALWAYS acts (climbing trades kinetic energy for altitude; diving accelerates!)
      v.velocity.y -= 9.81 * dt;

      // (b) Engine thrust strictly along nose forward vector (0 when throttle = 0!)
      const thrustAcc = v.flightThrottle * 29.0;
      v.velocity.x += noseX * thrustAcc * dt;
      v.velocity.y += noseY * thrustAcc * dt;
      v.velocity.z += noseZ * thrustAcc * dt;

      // (c) Dynamic-pressure aerodynamic wing lift along wingUp (zero vertical lift when pitched vertical!)
      const qDyn = Math.max(0, Math.min(1.25, (vFwd / 32) * (vFwd / 32)));
      const rawLift = 9.81 * qDyn * Math.max(-0.3, Math.min(1.0, upY));
      const liftAcc =
        upY > 0.05 && v.velocity.y > noseY * vFwd - 0.5
          ? Math.min(rawLift, 9.81 * Math.max(0, Math.min(1, upY)))
          : rawLift;
      v.velocity.x += upX * liftAcc * dt;
      v.velocity.y += upY * liftAcc * dt;
      v.velocity.z += upZ * liftAcc * dt;

      if (upY > 0.85 && Math.abs(noseY) < 0.18 && vFwd > 32) {
        v.velocity.y += (noseY * vFwd - v.velocity.y) * (1 - Math.exp(-2.4 * dt));
      }

      // (d) Parasitic + high-AoA induced drag + airbrake
      const spdPost = v.velocity.length();
      if (spdPost > 0.05) {
        const parasiticDrag = 0.00145 * spdPost * spdPost;
        const inducedDrag = sinAoASq * (highAlpha ? 24 : 13) * Math.max(0.2, Math.min(1.5, spdPost / 25));
        const airbrakeDrag = airbrake ? 8.5 : 0;
        const nextSpd = Math.max(0, spdPost - (parasiticDrag + inducedDrag + airbrakeDrag) * dt);
        v.velocity.scaleInPlace(nextSpd / spdPost);
      }

      // (e) Aerodynamic velocity-to-nose alignment (preserving speed; loose during High-Alpha Cobra maneuvers!)
      const curSpd = v.velocity.length();
      const postDotNose = v.velocity.x * noseX + v.velocity.y * noseY + v.velocity.z * noseZ;
      if (curSpd > 6 && postDotNose > 2) {
        const alignRate = (highAlpha ? 0.85 : 4.2) * Math.max(0.15, Math.min(1.0, vFwd / 38));
        const alignT = 1 - Math.exp(-alignRate * dt);
        v.velocity.x += (noseX * curSpd - v.velocity.x) * alignT;
        v.velocity.y += (noseY * curSpd - v.velocity.y) * alignT;
        v.velocity.z += (noseZ * curSpd - v.velocity.z) * alignT;
        const alignedLen = v.velocity.length();
        if (alignedLen > 0.001) v.velocity.scaleInPlace(curSpd / alignedLen);
      }

      // (f) Stall droop at low airspeed (< 22 m/s above ground effect)
      if (vFwd < 22 && !(highAlpha && v.flightThrottle > 0.55) && v.position.y > groundY + 12.0) {
        const stallFrac = Math.max(0, Math.min(1, (22 - vFwd) / 16));
        const velPitch = Math.atan2(v.velocity.y, Math.max(2, Math.hypot(v.velocity.x, v.velocity.z)));
        const targetDroopPitch = Math.max(0.18, Math.min(1.05, -velPitch));
        if (v.pitch < targetDroopPitch) {
          v.pitch = wrapAnglePi(v.pitch + Math.min(targetDroopPitch - v.pitch, stallFrac * 2.1 * dt));
        }
      }

      const finalSpd = v.velocity.length();
      if (finalSpd > maxJetSpd * 1.12) v.velocity.scaleInPlace((maxJetSpd * 1.12) / finalSpd);
    }

    // Zeno's Paradox spacious outer-valley airspace slowdown (preserves aerodynamic lift so jet never fake-stalls!)
    const jetStart = MAP_HALF - 20;
    const jetLimit = MAP_HALF + 85;
    const prevX = v.position.x;
    const prevY = v.position.y;
    const prevZ = v.position.z;
    const zx = stepZenoBorderCoord(prevX, v.velocity.x, dt, jetStart, jetLimit);
    const zz = stepZenoBorderCoord(prevZ, v.velocity.z, dt, jetStart, jetLimit);
    v.borderSlowFactor = Math.min(zx.factor, zz.factor);

    const nextX = zx.next;
    const nextZ = zz.next;
    let nextY = prevY + v.velocity.y * dt;
    if (nextY > 260) {
      nextY = 260;
      v.velocity.y = Math.min(0, v.velocity.y);
    }

    const nextWalkY = this.terrain.getWalkableHeightAt(nextX, nextY, nextZ).y;
    const minY = Math.max(this.terrain.waterLevel + 0.45, nextWalkY);
    if (nextY <= minY + 0.08) {
      if (v.hasLiftedOff && (v.velocity.y < -14 || Math.abs(v.roll) > 0.72)) {
        v.hp -= Math.max(80, Math.abs(v.velocity.y) * 14);
        if (v.hp <= 0) {
          this.destroyVehicle(v);
          return;
        }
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
        if (-vn > 22) {
          v.hp -= (-vn - 18) * 9;
          if (v.hp <= 0) {
            this.destroyVehicle(v);
            return;
          }
        }
        v.velocity.x -= 1.1 * vn * colRes.normalX;
        v.velocity.z -= 1.1 * vn * colRes.normalZ;
      }
    }

    const safeDt = Math.max(0.001, dt);
    v.speedKmh = (Math.hypot(v.position.x - prevX, v.position.y - prevY, v.position.z - prevZ) / safeDt) * 3.6;
    v.verticalSpeed = v.velocity.y;
  }

  public update(dt: number, _soldiers: HitTargetSoldier[], camPos?: Vector3): void {
    this.waveClock += dt;
    for (const v of this.vehicles) {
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
        v.respawnTimer -= dt;
        if (v.respawnTimer <= 0) {
          v.alive = true;
          v.hp = v.maxHp;
          v.team = v.homeTeam;
          v.driverId = null;
          v.lastAttackerId = null;
          v.lastWeaponName = '';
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
          for (const [m, origMat] of v.savedMaterials) {
            m.material = origMat;
          }
          if (this.thermalActive) {
            for (let i = 0; i < v.thermalMaterials.length; i++) {
              const mat = v.thermalMaterials[i];
              const mName = (mat.name ?? '').toLowerCase();
              const g = mName.includes('glass') || mName.includes('mirror') ? 0.55 : i % 2 === 0 ? 1.55 : 1.85;
              mat.emissiveColor.set(g, g * 1.03, g);
            }
          }
          if (v.rotorDisc) v.rotorDisc.setEnabled(true);
          if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(true);
          if (v.afterburnerMesh) v.afterburnerMesh.setEnabled(false);
          if (v.wakeMesh) v.wakeMesh.setEnabled(false);
          v.root.rotationQuaternion = null;
          v.root.setEnabled(true);
        }
        continue;
      }

      if (v.primaryCooldown > 0) v.primaryCooldown = Math.max(0, v.primaryCooldown - dt);
      if (v.secondaryCooldown > 0) v.secondaryCooldown = Math.max(0, v.secondaryCooldown - dt);
      if (v.cmCooldown > 0) v.cmCooldown = Math.max(0, v.cmCooldown - dt);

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

      // Deterministic Rocket / Missile replenishment (Heli Hydra 1.8s, Jet AGM-65 2.4s, Sub VLS 4.5s)
      if (
        (v.type === 'helicopter' || v.type === 'jet' || v.type === 'submarine') &&
        v.rocketsAmmo < v.maxRockets &&
        v.secondaryCooldown <= 0
      ) {
        const regenSec = v.type === 'submarine' ? 4.5 : v.type === 'jet' ? 2.4 : 1.8;
        v.rocketRegenTimer += dt;
        if (v.rocketRegenTimer >= regenSec) {
          v.rocketRegenTimer -= regenSec;
          v.rocketsAmmo++;
        }
      } else {
        v.rocketRegenTimer = 0;
      }

      // Spin REAL Sketchfab Apache/Havoc main & tail rotors scaled dynamically by collective!
      const rotorRate = v.driverId ? 14 + v.flightThrottle * 18 : 10;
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

      // Dynamic glowing afterburner flame cone aligned straight along -Z from exact nozzle lip!
      if (v.afterburnerMesh) {
        const abOn = Boolean(v.driverId && v.flightThrottle > 0.12 && !(v.driverId === 'player' && v.isFirstPersonCam));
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

      // Gently settle unmanned vehicles on context-aware terrain/waterline & recharge boost
      if (!v.driverId) {
        v.isBoosting = false;
        v.highAlphaActive = false;
        v.throttleInput = 0;
        v.collectiveInput = 0;
        v.flightThrottle *= Math.pow(0.15, dt);
        v.boostEnergy = Math.min(1, v.boostEnergy + 0.22 * dt);

        if (isNavalVehicle(v.type)) {
          // Buoy unmanned naval hulls on ocean swells (submarines gently blow ballast back toward surface)
          v.targetSubDepth = Math.max(0, v.targetSubDepth - 1.5 * dt);
          v.subDepth += (v.targetSubDepth - v.subDepth) * Math.min(1, dt * 1.8);
          v.velocity.scaleInPlace(Math.pow(0.18, dt));
          const surfFactor = v.type === 'submarine' ? Math.max(0, 1 - v.subDepth / 3.0) : 1.0;
          const swellBob =
            (Math.sin(v.position.x * 0.085 + v.position.z * 0.062 + this.waveClock * 1.45) * 0.14 +
              Math.cos(v.position.x * 0.14 - v.position.z * 0.11 + this.waveClock * 1.95) * 0.07) *
            (v.type === 'patrol_boat' ? 1.05 : 0.62) *
            surfFactor;
          v.position.y = this.terrain.waterLevel - v.subDepth + swellBob;
          const targetPitch =
            Math.cos(v.position.x * 0.08 + this.waveClock * 1.4) * (v.type === 'patrol_boat' ? 0.024 : 0.01) * surfFactor;
          const targetRoll =
            Math.sin(v.position.z * 0.09 + this.waveClock * 1.2) * (v.type === 'patrol_boat' ? 0.028 : 0.012) * surfFactor;
          v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 4);
          v.roll += (targetRoll - v.roll) * Math.min(1, dt * 4);
        } else {
          const walkY = this.terrain.getWalkableHeightAt(v.position.x, v.position.y, v.position.z).y;
          const floorY = v.type === 'helicopter' || v.type === 'jet' ? Math.max(this.terrain.waterLevel + 0.4, walkY) : walkY;
          if (v.position.y > floorY + 0.1) {
            v.velocity.y -= 14 * dt;
            v.position.y = Math.max(floorY, v.position.y + v.velocity.y * dt);
          } else {
            v.position.y = floorY;
            v.velocity.y = 0;
            v.velocity.scaleInPlace(Math.pow(0.05, dt));
            v.hasLiftedOff = false;
          }
          if (v.type === 'helicopter' || v.type === 'jet') {
            const levelDecay = Math.pow(0.04, dt);
            v.pitch *= levelDecay;
            v.roll *= levelDecay;
            if (Math.abs(v.pitch) < 0.002) v.pitch = 0;
            if (Math.abs(v.roll) < 0.002) v.roll = 0;
          }
        }
        v.speedKmh = Math.hypot(v.velocity.x, v.velocity.z) * 3.6;
        v.verticalSpeed = v.velocity.y;
      }

      // Hide player's own vehicle shell in 1P Optic/Cockpit + distance LOD for far ground vehicles
      const isPlayer3P = v.driverId === 'player' && !v.isFirstPersonCam;
      const hideFor1P = v.driverId === 'player' && v.isFirstPersonCam;
      const distSq = camPos ? Vector3.DistanceSquared(v.position, camPos) : 0;
      const showRoot =
        !hideFor1P &&
        (v.driverId === 'player' ||
          v.type === 'helicopter' ||
          v.type === 'jet' ||
          (isNavalVehicle(v.type) && distSq < 540 * 540) ||
          distSq < 260 * 260);
      if (v.root.isEnabled() !== showRoot) {
        v.root.setEnabled(showRoot);
      }
      const showDetails = showRoot && (isPlayer3P || distSq < 28 * 28);
      for (const dm of v.detailMeshes) {
        if (dm.isEnabled() !== showDetails) dm.setEnabled(showDetails);
      }
      for (const m of v.meshes) {
        if (m.alwaysSelectAsActiveMesh !== isPlayer3P) {
          m.alwaysSelectAsActiveMesh = isPlayer3P;
        }
      }

      // Sync Babylon transforms (quaternion for 360° aircraft -> zero gimbal lock; Euler for ground/naval!)
      v.root.position.copyFrom(v.position);
      if (v.type === 'helicopter' || v.type === 'jet') {
        if (!v.root.rotationQuaternion) v.root.rotationQuaternion = new Quaternion();
        Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, v.root.rotationQuaternion);
      } else {
        v.root.rotationQuaternion = null;
        v.root.rotation.set(v.pitch, v.yaw, v.roll);
      }

      if (v.turretNode) {
        v.turretNode.rotation.y = v.turretYaw - v.yaw;
      }
      if (v.barrelNode) {
        const targetElev = Math.max(-0.24, Math.min(0.14, -v.turretPitch - 0.04));
        v.barrelNode.rotation.x += (targetElev - v.barrelNode.rotation.x) * Math.min(1, dt * 12);
      }
      if (showRoot) {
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
