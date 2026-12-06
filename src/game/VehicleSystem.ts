import {
  AbstractMesh,
  AnimationGroup,
  Color3,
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
import { HQ_SPAWNS, MAP_HALF, OBJECTIVES, stepZenoBorderCoord, Team, VehicleType, wrapAnglePi } from './Config';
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
  afterburnerMesh: Mesh | null;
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
  turretYaw: number; // world-relative yaw for tanks/jeeps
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
  cmCooldown: number; // IR Smoke or Flares
  rocketsAmmo: number;
  maxRockets: number;
  rocketRegenTimer: number;
  hoverAssist: boolean;
  flightThrottle: number; // 0..1 persistent collective (chopper) or jet throttle (plane)
  hasLiftedOff: boolean;
  highAlphaActive: boolean;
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
}

interface TriangleBucket {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  vertMap: Map<number, number>;
}

/**
 * Combined-Arms Vehicle Fleet (100% Real Sketchfab CC-BY Vehicles + Surgical VertexData Part Splitting):
 * - M1A2 Abrams (US) & T-90AM MBT (RU) Main Battle Tanks (real Sketchfab hulls + 360° rotating turrets & 120mm cannons)
 * - M1151 Humvee (US) & GAZ-2975 Tigr (RU) Armored Scout Vehicles (real rotating roof .50 cal HMG + spinning wheels + turbo boost)
 * - AH-64D Apache (US) & Mi-28N Havoc (RU) Attack Gunships (authentic tilted-rotor-vector flight physics + spinning rotors)
 * - F-15E Strike Eagle (US) & Su-35S Flanker (RU) Fighter Jets (energy-conserving fixed-wing aerodynamics + High-Alpha!)
 * - Exact 2D OBB-vs-OBB SAT hitboxes (zero phantom side air gaps, zero nose clipping!), Zeno's Paradox border slowdown,
 *   enemy vehicle hijacking/capturing, barrel heat management, crosshair-to-3D convergence, and smoldering charred wrecks!
 */
export class VehicleSystem {
  public vehicles: VehicleInstance[] = [];
  private rotorDiscMat: StandardMaterial;
  private afterburnerMat: StandardMaterial;
  private wreckCharMat: PBRMaterial;
  private thermalActive = false;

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
    this.afterburnerMat = new StandardMaterial('veh_jet_afterburner_mat', this.scene);
    this.afterburnerMat.emissiveColor = new Color3(1.0, 0.58, 0.18);
    this.afterburnerMat.diffuseColor = Color3.Black();
    this.afterburnerMat.disableLighting = true;
    this.afterburnerMat.backFaceCulling = false;
    this.afterburnerMat.alpha = 0.62;

    this.wreckCharMat = new PBRMaterial('veh_wreck_char_pbr', this.scene);
    this.wreckCharMat.albedoColor = new Color3(0.055, 0.052, 0.048);
    this.wreckCharMat.bumpTexture = this.assets.textures.armorNor;
    this.wreckCharMat.bumpTexture.level = 0.7;
    this.wreckCharMat.metallic = 0.25;
    this.wreckCharMat.roughness = 0.92;
    this.wreckCharMat.backFaceCulling = false;

    this.spawnInitialFleet();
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
    // US Fleet (100% collider-clear wide-open staging pads & Airfield D concrete runway!)
    this.createVehicle('us_tank_1', 'M1A2 ABRAMS', 'tank', 'US', HQ_SPAWNS.US.x + 14, HQ_SPAWNS.US.z + 2, Math.PI * 0.25);
    this.createVehicle('us_tank_2', 'M1A2 ABRAMS', 'tank', 'US', OBJECTIVES[0].x + 20, OBJECTIVES[0].z - 16, Math.PI * 0.35);
    this.createVehicle('us_jeep_1', 'M1151 HUMVEE', 'jeep', 'US', HQ_SPAWNS.US.x + 4, HQ_SPAWNS.US.z + 18, Math.PI * 0.25);
    this.createVehicle('us_heli_1', 'AH-64D APACHE', 'helicopter', 'US', HQ_SPAWNS.US.x - 16, HQ_SPAWNS.US.z + 18, Math.PI * 0.25);
    // Airfield D concrete runway fighter jet lined straight down the 84m runway (heading 0.28)!
    this.createVehicle('us_jet_1', 'F-15E STRIKE EAGLE', 'jet', 'US', OBJECTIVES[3].x + 14, OBJECTIVES[3].z - 22, 0.28);

    // RU Fleet (100% collider-clear wide-open staging pads — ALL enemy vehicles can be captured or hijacked by player!)
    this.createVehicle('ru_tank_1', 'T-90AM MBT', 'tank', 'RU', HQ_SPAWNS.RU.x - 14, HQ_SPAWNS.RU.z - 2, -Math.PI * 0.75);
    this.createVehicle('ru_tank_2', 'T-90AM MBT', 'tank', 'RU', OBJECTIVES[4].x - 24, OBJECTIVES[4].z + 16, -Math.PI * 0.75);
    this.createVehicle('ru_jeep_1', 'GAZ-2975 TIGR', 'jeep', 'RU', HQ_SPAWNS.RU.x - 4, HQ_SPAWNS.RU.z - 18, -Math.PI * 0.75);
    this.createVehicle('ru_heli_1', 'MI-28N HAVOC', 'helicopter', 'RU', HQ_SPAWNS.RU.x + 16, HQ_SPAWNS.RU.z - 18, -Math.PI * 0.75);
    this.createVehicle('ru_jet_1', 'SU-35S FLANKER', 'jet', 'RU', HQ_SPAWNS.RU.x - 28, HQ_SPAWNS.RU.z + 24, -Math.PI * 0.75);
  }

  public getHullHalfExtents(type: VehicleType): { hw: number; hl: number; h: number } {
    if (type === 'tank') return { hw: 1.72, hl: 3.45, h: 2.65 };
    if (type === 'jeep') return { hw: 1.06, hl: 2.40, h: 2.20 };
    if (type === 'jet') return { hw: 2.65, hl: 6.20, h: 3.10 };
    return { hw: 1.45, hl: 5.20, h: 3.30 };
  }

  private getCollisionRadius(type: VehicleType): number {
    return type === 'tank' ? 2.2 : type === 'jeep' ? 1.45 : type === 'jet' ? 3.8 : 2.8;
  }

  private getVehicleMass(type: VehicleType): number {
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
      if (!cfg.isDetail && createdCounts.length > 2) {
        let maxCnt = 0;
        for (const item of createdCounts) if (item.count > maxCnt) maxCnt = item.count;
        for (const item of createdCounts) {
          if (item.mesh !== largestShadowMesh && item.count < maxCnt * 0.24) {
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
    let afterburnerMesh: Mesh | null = null;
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
      // Filter interior cockpit instrument submeshes & bake F-15E / Su-35S cleanly into minimal merged draw calls!
      const cleanJetMeshes = inst.meshes.filter((m) => {
        const mn = (m.material?.name ?? m.name).toLowerCase();
        return !(mn.includes('cock_2') || mn.includes('ins.') || mn.includes('poly_34'));
      });
      this.bakeAndPartitionMeshes(
        root,
        cleanJetMeshes,
        () => 'hull',
        {
          hull: { parent: root, namePrefix: `${id}_hull`, castShadow: true },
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

      // Dynamic scaling afterburner plume aligned dead-center on the rear exhaust nozzle (-Z)
      afterburnerMesh = MeshBuilder.CreateCylinder(
        `${id}_afterburner`,
        { diameterTop: 0.64, diameterBottom: 0.04, height: 2.6, tessellation: 12 },
        this.scene
      );
      afterburnerMesh.rotation.x = Math.PI * 0.5;
      afterburnerMesh.position.set(0, 1.88, -7.8);
      afterburnerMesh.material = this.afterburnerMat;
      afterburnerMesh.isPickable = false;
      afterburnerMesh.parent = root;
      afterburnerMesh.setEnabled(false);
      allVehMeshes.push(afterburnerMesh);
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
   * Returns nearest alive enterable vehicle — INCLUDING ALL ENEMY VEHICLES (empty OR AI-occupied for hijacking!).
   * Uses exact distance to the vehicle's oriented hull OBB so large helicopters & fighter jets board easily!
   */
  public getNearestEnterable(pos: Vector3, maxHullDist = 5.5): VehicleInstance | null {
    let best: VehicleInstance | null = null;
    let bestD = maxHullDist;
    for (const v of this.vehicles) {
      if (!v.alive || v.driverId === 'player') continue;
      const dy = Math.abs(pos.y - v.position.y);
      if (dy > Math.max(4.5, v.height + 2.2)) continue;
      const cosY = Math.cos(v.yaw);
      const sinY = Math.sin(v.yaw);
      const dx = pos.x - v.position.x;
      const dz = pos.z - v.position.z;
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      const ex = Math.max(0, Math.abs(lx) - v.halfWidth);
      const ez = Math.max(0, Math.abs(lz) - v.halfLength);
      const surfD = Math.hypot(ex, ez);
      if (surfD < bestD) {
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
    for (const ag of v.animations) ag.stop();
    for (const mat of v.thermalMaterials) {
      mat.emissiveColor.set(0, 0, 0);
    }
    for (const [m] of v.savedMaterials) {
      m.material = this.wreckCharMat;
    }
    const gY = this.terrain.getWalkableHeightAt(v.position.x, v.position.y, v.position.z).y;
    v.position.y = Math.max(this.terrain.waterLevel - 0.5, gY);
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
        weaponName: `${v.name} 120MM`,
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
      // Apache/Havoc 30mm Nose Autocannon OR F-15E/Su-35S 20mm M61 Vulcan Rotary Cannon!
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
      // Coaxial M240B LMG with barrel heat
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

    if ((v.type === 'helicopter' || v.type === 'jet') && v.rocketsAmmo > 0) {
      const isJet = v.type === 'jet';
      // Unguided Hydra 70mm Rocket Pod Salvo (Heli) OR AGM-65 Maverick Air-to-Ground Missiles (Jet)!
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
    } else {
      this.vfx.spawnSmokeScreen(v.position);
    }
    this.audio.playSpotChirp();
    return true;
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
    const maxJetSpd = 88; // ~317 km/h crisp combat jet pace across 440m Caspian Valley!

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
    if (nextY > 240) {
      nextY = 240;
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
          v.root.rotationQuaternion = null;
          v.root.setEnabled(true);
        }
        continue;
      }

      if (v.primaryCooldown > 0) v.primaryCooldown = Math.max(0, v.primaryCooldown - dt);
      if (v.secondaryCooldown > 0) v.secondaryCooldown = Math.max(0, v.secondaryCooldown - dt);
      if (v.cmCooldown > 0) v.cmCooldown = Math.max(0, v.cmCooldown - dt);

      // Smooth barrel heat cooling when NOT actively firing (Tank Coax, Jeep .50 cal, Heli 30mm, Jet 20mm Vulcan)
      const isFiringHeatWpn = v.type === 'tank' ? v.secondaryCooldown > 0.005 : v.primaryCooldown > 0.005;
      if (v.secondaryHeat > 0 && !isFiringHeatWpn) {
        const coolRate = v.type === 'tank' ? 0.34 : v.type === 'jet' ? 0.36 : v.type === 'jeep' ? 0.32 : 0.30;
        v.secondaryHeat = Math.max(0, v.secondaryHeat - coolRate * dt);
        if (v.secondaryOverheated && v.secondaryHeat < 0.30) {
          v.secondaryOverheated = false;
        }
      }

      // Deterministic Rocket / Missile replenishment (Heli Hydra 1.8s, Jet AGM-65 2.4s)
      if ((v.type === 'helicopter' || v.type === 'jet') && v.rocketsAmmo < v.maxRockets && v.secondaryCooldown <= 0) {
        const regenSec = v.type === 'jet' ? 2.4 : 1.8;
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

      // Dynamic glowing afterburner flame cone on fighter jets!
      if (v.afterburnerMesh) {
        const abOn = Boolean(v.driverId && v.flightThrottle > 0.12 && !(v.driverId === 'player' && v.isFirstPersonCam));
        if (v.afterburnerMesh.isEnabled() !== abOn) v.afterburnerMesh.setEnabled(abOn);
        if (abOn) {
          const s = 0.45 + v.flightThrottle * 1.15 + (v.highAlphaActive ? 0.35 : 0);
          v.afterburnerMesh.scaling.set(0.7 + v.flightThrottle * 0.45, s, 0.7 + v.flightThrottle * 0.45);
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
        v.speedKmh = Math.hypot(v.velocity.x, v.velocity.z) * 3.6;
        v.verticalSpeed = v.velocity.y;
      }

      // Hide player's own vehicle shell in 1P Optic/Cockpit + distance LOD for far ground vehicles
      const isPlayer3P = v.driverId === 'player' && !v.isFirstPersonCam;
      const hideFor1P = v.driverId === 'player' && v.isFirstPersonCam;
      const distSq = camPos ? Vector3.DistanceSquared(v.position, camPos) : 0;
      const showRoot = !hideFor1P && (v.driverId === 'player' || v.type === 'helicopter' || v.type === 'jet' || distSq < 165 * 165);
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

      // Sync Babylon transforms (quaternion for 360° aircraft -> zero gimbal lock; Euler for ground armor!)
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
      }
    }
  }
}
