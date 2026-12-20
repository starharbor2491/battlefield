import {
  Color3,
  DynamicTexture,
  Material,
  Matrix,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Quaternion,
  RawTexture,
  Scene,
  StandardMaterial,
  Texture,
  TransformNode,
  Vector3,
  Vector4,
  VertexBuffer,
  VertexData,
  getCanvas2DContext,
} from './babylon';
import { AssetManager } from './AssetManager';
import { islandEllipseNormSq } from './CombatInvariants';
import {
  ACTIVE_MAP,
  ARCHIPELAGO_BRIDGES,
  HQ_SPAWNS,
  ISLAND_DEFS,
  IslandDef,
  LEVOLUTION_TOWER_POS,
  MAP_HALF,
  NAVAL_BERTHS,
  OBJECTIVES,
} from './Config';
import { ColliderBox, CylinderCollider, DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';
import { VoxelMaterialId } from './VoxelDestructionSystem';

export interface AmbientF15 {
  root: TransformNode;
  active: boolean;
  progress: number;
  startPos: Vector3;
  endPos: Vector3;
  cooldown: number;
  isAirstrike: boolean;
  strikeTarget?: Vector3;
  bombsDropped: boolean;
}

/**
 * Constructs the 1760m x 1760m combined-arms battlefield environment across all 3 theatres:
 * - Iron Archipelago (Temperate Volcanic Islands), Frostbite Fjord (Arctic Glacial Bay), Crimson Canyon (Red-Rock Desert Refinery)
 * - High-clearance Warren-Truss Armored Bridges connecting all 11 landmasses per theatre
 * - US & RU Naval Base Concrete Piers / Harbor Quays for Patrol Boats, Warships & Submarines
 * - Merged Corrugated Airfield Hangar & Runway + Biome-specific signature setpieces
 * - Levolution Steel Comm Tower + Thin-Instanced Biome Foliage & Photoscanned Cover.
 */
export class WorldBuilder {
  public shadowCasters: Mesh[] = [];
  public radarDishPivot: TransformNode | null = null;
  public ambientF15: AmbientF15 | null = null;
  private concreteMat!: PBRMaterial;
  private brickMat!: PBRMaterial;
  private darkMetalMat!: PBRMaterial;
  private winDarkMat!: PBRMaterial;
  private sandbagMat!: PBRMaterial;
  private milTruckMat!: PBRMaterial;
  private tireMat!: PBRMaterial;
  private redBarrelMat!: PBRMaterial;
  private bridgeAsphaltMat!: PBRMaterial;
  private runwayMat: PBRMaterial | null = null;
  private hangarMat: PBRMaterial | null = null;
  private hangarLampMat: StandardMaterial | null = null;
  private hangarPoolMat: StandardMaterial | null = null;
  private hangarOilMat: PBRMaterial | null = null;
  private helipadMats = new Map<string, PBRMaterial>();
  private charredWreckMat: PBRMaterial | null = null;
  private blastScorchMat: PBRMaterial | null = null;
  private persistentSharedMats = new Set<unknown>();
  private persistentSharedTexs = new Set<unknown>();
  private radarBeaconMat: StandardMaterial | null = null;
  private radarBeaconTimer = 0;

  // Global static CPU geometry batches across ALL war-torn compounds (4 GPU uploads, 0 throwaway meshes!)
  private static readonly BOX_POS = [
    1, -1, 1, -1, -1, 1, -1, 1, 1, 1, 1, 1,
    1, 1, -1, -1, 1, -1, -1, -1, -1, 1, -1, -1,
    1, 1, -1, 1, -1, -1, 1, -1, 1, 1, 1, 1,
    -1, 1, 1, -1, -1, 1, -1, -1, -1, -1, 1, -1,
    -1, 1, 1, -1, 1, -1, 1, 1, -1, 1, 1, 1,
    1, -1, 1, 1, -1, -1, -1, -1, -1, -1, -1, 1,
  ];
  private static readonly BOX_NORM = [
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
  ];
  private static readonly BOX_IDX = [
    0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15, 16, 17, 18, 16, 18, 19, 20, 21, 22, 20, 22, 23,
  ];
  private static readonly DEFAULT_FACE_UV: readonly [number, number, number, number][] = [
    [0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 1],
  ];
  private compoundBrickBatch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] } = { pos: [], norm: [], uv: [], idx: [] };
  private compoundConcBatch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] } = { pos: [], norm: [], uv: [], idx: [] };
  private compoundTrimBatch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] } = { pos: [], norm: [], uv: [], idx: [] };
  private compoundDarkBatch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] } = { pos: [], norm: [], uv: [], idx: [] };
  private grassIslandChunks: { mesh: Mesh; cx: number; cz: number; cullR: number; obliterated?: boolean }[] = [];
  private shrubIslandChunks: { mesh: Mesh; cx: number; cz: number; cullR: number; obliterated?: boolean }[] = [];
  private distantTrunkChunks: { mesh: Mesh; cx: number; cz: number; cullR: number; obliterated?: boolean }[] = [];
  private aboveWaterWorldMeshes: Mesh[] = [];
  private obliteratedMeshSet = new Set<Mesh>();
  private lastSubmergedCull = false;
  private thermalMode = false;
  private ambientPlumes: {
    pos: Vector3;
    smoke: { emitRate: number; layerMask?: number; stop: () => void; start: () => void; isStarted: () => boolean };
    fire: { emitRate: number; stop: () => void; start: () => void; isStarted: () => boolean };
    active: boolean;
    obliterated?: boolean;
  }[] = [];
  private readonly tmpJetPos = new Vector3();
  private readonly tmpJetDir = new Vector3();
  private readonly tmpBuildNorm = new Vector3();

  // Exact scene resource ownership snapshot for guaranteed 0-leak disposal across map switches!
  private sharedMaterialsReady = false;
  private persistentFoliageTex = new Map<string, Texture>();
  private ownedMeshes: Mesh[] = [];
  private ownedNodes: TransformNode[] = [];
  private ownedMaterials: { dispose: (forceDisposeEffect?: boolean, forceDisposeTextures?: boolean) => void }[] = [];
  private ownedTextures: { dispose: () => void }[] = [];
  private ownedParticles: { dispose: (disposeTexture?: boolean) => void }[] = [];

  private clearGeoBatch(b: { pos: number[]; norm: number[]; uv: number[]; idx: number[] }): void {
    b.pos.length = 0;
    b.norm.length = 0;
    b.uv.length = 0;
    b.idx.length = 0;
  }

  private pushBatchBox(
    batch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] },
    cx: number,
    cy: number,
    cz: number,
    bCos: number,
    bSin: number,
    lx: number,
    ly: number,
    lz: number,
    w: number,
    h: number,
    d: number,
    rotZ = 0,
    rotY = 0,
    rotX = 0,
    faceUV: readonly [number, number, number, number][] = WorldBuilder.DEFAULT_FACE_UV
  ): void {
    const vBase = batch.pos.length / 3;
    const hx = w * 0.5;
    const hy = h * 0.5;
    const hz = d * 0.5;
    const czL = rotZ === 0 ? 1 : Math.cos(rotZ);
    const szL = rotZ === 0 ? 0 : Math.sin(rotZ);
    const cxL = rotX === 0 ? 1 : Math.cos(rotX);
    const sxL = rotX === 0 ? 0 : Math.sin(rotX);
    const cyL = rotY === 0 ? 1 : Math.cos(rotY);
    const syL = rotY === 0 ? 0 : Math.sin(rotY);
    const basePos = WorldBuilder.BOX_POS;
    const baseNorm = WorldBuilder.BOX_NORM;
    const baseIdx = WorldBuilder.BOX_IDX;

    for (let i = 0; i < 24; i++) {
      let px = basePos[i * 3] * hx;
      let py = basePos[i * 3 + 1] * hy;
      let pz = basePos[i * 3 + 2] * hz;
      let nx = baseNorm[i * 3];
      let ny = baseNorm[i * 3 + 1];
      let nz = baseNorm[i * 3 + 2];

      if (rotZ !== 0) {
        const rx = px * czL - py * szL;
        const ry = px * szL + py * czL;
        px = rx;
        py = ry;
        const rnx = nx * czL - ny * szL;
        const rny = nx * szL + ny * czL;
        nx = rnx;
        ny = rny;
      }
      if (rotX !== 0) {
        const ry = py * cxL - pz * sxL;
        const rz = py * sxL + pz * cxL;
        py = ry;
        pz = rz;
        const rny = ny * cxL - nz * sxL;
        const rnz = ny * sxL + nz * cxL;
        ny = rny;
        nz = rnz;
      }
      if (rotY !== 0) {
        const rx = px * cyL + pz * syL;
        const rz = -px * syL + pz * cyL;
        px = rx;
        pz = rz;
        const rnx = nx * cyL + nz * syL;
        const rnz = -nx * syL + nz * cyL;
        nx = rnx;
        nz = rnz;
      }
      const bx = px + lx;
      const by = cy + py + ly;
      const bz = pz + lz;
      batch.pos.push(cx + bx * bCos + bz * bSin, by, cz - bx * bSin + bz * bCos);
      batch.norm.push(nx * bCos + nz * bSin, ny, -nx * bSin + nz * bCos);
    }
    for (let f = 0; f < 6; f++) {
      const [u0, v0, u1, v1] = faceUV[f];
      batch.uv.push(u1, v1, u0, v1, u0, v0, u1, v0);
    }
    for (let k = 0; k < 36; k++) {
      batch.idx.push(vBase + baseIdx[k]);
    }
  }

  private pushBatchCylinder(
    batch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] },
    cx: number,
    cy: number,
    cz: number,
    bCos: number,
    bSin: number,
    lx: number,
    ly: number,
    lz: number,
    diameter: number,
    height: number,
    tessellation = 8
  ): void {
    const r = diameter * 0.5;
    const hh = height * 0.5;
    const step = (Math.PI * 2) / tessellation;
    const sideBase = batch.pos.length / 3;

    for (let i = 0; i <= tessellation; i++) {
      const a = i * step;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const bx = lx + ca * r;
      const bz = lz + sa * r;
      const wx = cx + bx * bCos + bz * bSin;
      const wz = cz - bx * bSin + bz * bCos;
      const wnx = ca * bCos + sa * bSin;
      const wnz = -ca * bSin + sa * bCos;
      const u = i / tessellation;

      batch.pos.push(wx, cy + ly - hh, wz, wx, cy + ly + hh, wz);
      batch.norm.push(wnx, 0, wnz, wnx, 0, wnz);
      batch.uv.push(u, 0, u, 1);
    }
    for (let i = 0; i < tessellation; i++) {
      const i0 = sideBase + i * 2;
      const i1 = i0 + 2;
      batch.idx.push(i0, i1, i1 + 1, i0, i1 + 1, i0 + 1);
    }

    // Top cap (+Y normal)
    const topCenter = batch.pos.length / 3;
    const cwX = cx + lx * bCos + lz * bSin;
    const cwZ = cz - lx * bSin + lz * bCos;
    batch.pos.push(cwX, cy + ly + hh, cwZ);
    batch.norm.push(0, 1, 0);
    batch.uv.push(0.5, 0.5);
    for (let i = 0; i <= tessellation; i++) {
      const a = i * step;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const bx = lx + ca * r;
      const bz = lz + sa * r;
      batch.pos.push(cx + bx * bCos + bz * bSin, cy + ly + hh, cz - bx * bSin + bz * bCos);
      batch.norm.push(0, 1, 0);
      batch.uv.push(0.5 + ca * 0.5, 0.5 + sa * 0.5);
    }
    for (let i = 0; i < tessellation; i++) {
      batch.idx.push(topCenter, topCenter + 1 + i, topCenter + 2 + i);
    }
  }

  private uploadGeoBatch(
    batch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] },
    name: string,
    mat: PBRMaterial,
    shadowCast: boolean,
    pickable: boolean,
    boxUvScale: number,
    addToAboveWater = true
  ): Mesh | null {
    if (batch.pos.length === 0) return null;
    const mesh = new Mesh(name, this.scene);
    const vd = new VertexData();
    vd.positions = new Float32Array(batch.pos);
    vd.normals = new Float32Array(batch.norm);
    vd.uvs = new Float32Array(batch.uv);
    vd.indices = new Uint32Array(batch.idx);
    vd.applyToMesh(mesh, false);
    mesh.material = mat;
    if (boxUvScale > 0) this.applyBoxProjectedUVs(mesh, boxUvScale);
    mesh.receiveShadows = true;
    mesh.isPickable = pickable;
    mesh.freezeWorldMatrix();
    if (shadowCast) this.shadowCasters.push(mesh);
    if (addToAboveWater) this.aboveWaterWorldMeshes.push(mesh);
    return mesh;
  }

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vfx: VFXSystem
  ) {}

  /** Renders a procedural alpha-tested foliage texture on a CPU-backed 2D canvas (zero Skia GPU readback stall) and caches it across map switches. */
  private createAlphaDilatedTexture(
    cacheKey: string,
    texName: string,
    size: number,
    drawFn: (ctx: CanvasRenderingContext2D) => void,
    dilateFn: (data: Uint8ClampedArray) => void
  ): Texture {
    const cached = this.persistentFoliageTex.get(cacheKey);
    if (cached) return cached;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.clearRect(0, 0, size, size);
    drawFn(ctx);

    const img = ctx.getImageData(0, 0, size, size);
    dilateFn(img.data);

    const tex = RawTexture.CreateRGBATexture(
      img.data,
      size,
      size,
      this.scene,
      true,
      true,
      Texture.TRILINEAR_SAMPLINGMODE
    );
    tex.name = texName;
    tex.hasAlpha = true;
    this.persistentFoliageTex.set(cacheKey, tex);
    return tex;
  }

  /** Disposes EVERY mesh, node, material, texture & particle system created during build() with zero leaks! */
  public dispose(): void {
    for (const ps of this.ownedParticles) {
      try {
        ps.dispose(false);
      } catch {
        // already disposed
      }
    }
    this.ownedParticles.length = 0;

    for (const m of this.ownedMeshes) {
      if (m && !m.isDisposed()) {
        try {
          // Babylon 7.54 binds 4 VertexBuffers (world0..world3) to one thin-instance matrix Buffer (references=4),
          // so Mesh.dispose() only decrements 4->3 and leaks the GPU VBO! Explicitly drain matrix/color buffers first!
          const storage = (m as unknown as {
            _thinInstanceDataStorage?: { matrixBuffer?: { dispose: () => void; isDisposed?: boolean } | null };
          })._thinInstanceDataStorage;
          const mb = storage?.matrixBuffer;
          if (mb) {
            for (let tries = 0; tries < 6 && !mb.isDisposed; tries++) {
              mb.dispose();
            }
          }
          if (m.thinInstanceCount > 0) {
            m.thinInstanceSetBuffer('color', null);
          }
          m.dispose(false, false);
        } catch {
          // ignore
        }
      }
    }
    this.ownedMeshes.length = 0;

    for (const n of this.ownedNodes) {
      if (n && !n.isDisposed()) {
        try {
          n.dispose(false, false);
        } catch {
          // ignore
        }
      }
    }
    this.ownedNodes.length = 0;

    for (const mat of this.ownedMaterials) {
      try {
        mat.dispose(false, false);
      } catch {
        // ignore
      }
    }
    this.ownedMaterials.length = 0;

    for (const tex of this.ownedTextures) {
      try {
        tex.dispose();
      } catch {
        // ignore
      }
    }
    this.ownedTextures.length = 0;

    this.shadowCasters.length = 0;
    this.radarDishPivot = null;
    if (this.ambientF15) {
      this.ambientF15.active = false;
      this.ambientF15.isAirstrike = false;
      this.ambientF15.bombsDropped = false;
      this.ambientF15.progress = 0;
      this.ambientF15.root.setEnabled(false);
    }
    this.radarBeaconMat = null;
    this.clearGeoBatch(this.compoundBrickBatch);
    this.clearGeoBatch(this.compoundConcBatch);
    this.clearGeoBatch(this.compoundTrimBatch);
    this.clearGeoBatch(this.compoundDarkBatch);
    this.grassIslandChunks.length = 0;
    this.shrubIslandChunks.length = 0;
    this.distantTrunkChunks.length = 0;
    this.aboveWaterWorldMeshes.length = 0;
    this.obliteratedMeshSet.clear();
    this.ambientPlumes.length = 0;
    this.lastSubmergedCull = false;
  }

  public lastBuildTimings: Record<string, number> = {};

  public async build(onProgress?: (pct: number, label: string) => void, sync = false): Promise<void> {
    const yieldFrame = () => (sync ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, 0)));
    const mark = (name: string, tStart: number) => {
      this.lastBuildTimings[name] = Math.round(performance.now() - tStart);
      return performance.now();
    };
    let t = performance.now();

    if (!this.sharedMaterialsReady) {
      this.createSharedMaterials();
      this.setupAmbientF15();
      this.sharedMaterialsReady = true;
    } else if (this.ambientF15) {
      this.ambientF15.active = true;
      this.ambientF15.progress = 0.38;
      this.ambientF15.startPos.set(-480, 56, -210);
      this.ambientF15.endPos.set(480, 56, 210);
      this.ambientF15.cooldown = 16;
      this.ambientF15.isAirstrike = false;
      this.ambientF15.bombsDropped = false;
      this.ambientF15.root.setEnabled(true);
    }
    t = mark('sharedMats', t);

    // Snapshot pre-build scene resources so dispose() guarantees 0 leaks on map switches
    const preMeshes = new Set(this.scene.meshes);
    const preNodes = new Set(this.scene.transformNodes);
    const preMats = new Set(this.scene.materials);
    const preTexs = new Set(this.scene.textures);
    const prePs = new Set(this.scene.particleSystems);

    try {
      onProgress?.(90, `BUILDING ${ACTIVE_MAP.name} BRIDGES & NAVAL QUAYS...`);
      await yieldFrame();
      this.buildArchipelagoBridges();
      this.buildNavalPiers();
      t = mark('bridgesPiers', t);
      onProgress?.(91, 'FORTIFYING SECTORS A–G & AIRFIELD D...');
      await yieldFrame();
      if (ACTIVE_MAP.id === 'frostbite_fjord') {
        this.buildFrostbiteSectors();
      } else if (ACTIVE_MAP.id === 'crimson_canyon') {
        this.buildCrimsonSectors();
      } else {
        this.buildIronArchipelagoSectors();
      }
      t = mark('sectors', t);
      this.buildAirfieldD();
      this.buildMainHQs();
      this.buildVoxelDestructibleStructures();
      this.buildBiomeLandmarks();
      this.flushBatchedCompounds();
      t = mark('hqLandmarksFlush', t);
      onProgress?.(92, 'PLANTING BIOME ENVIRONMENT & TACTICAL COVER...');
      await yieldFrame();
      await this.scatterEnvironmentThinInstances(sync);
      t = mark('scatter', t);
      this.spawnAmbientWarzonePlumes();
      mark('plumesF15', t);
    } finally {
      this.ownedMeshes = this.scene.meshes.filter((m) => !preMeshes.has(m)) as Mesh[];
      for (let i = 0; i < this.ownedMeshes.length; i++) {
        const m = this.ownedMeshes[i];
        const isAnimated =
          (this.radarDishPivot && (m.parent === this.radarDishPivot || m.isDescendantOf(this.radarDishPivot))) ||
          (this.ambientF15 && m.isDescendantOf(this.ambientF15.root)) ||
          m.name.includes('tower') ||
          m.name.includes('destruct') ||
          m.name.includes('barrel') ||
          m.name.includes('crate') ||
          m.name.includes('wall_') ||
          m.name.includes('voxel');
        if (!isAnimated && !m.isWorldMatrixFrozen && m.thinInstanceCount === 0) {
          m.computeWorldMatrix(true);
          m.freezeWorldMatrix();
        }
        if (m.isWorldMatrixFrozen) {
          m.doNotSyncBoundingInfo = true;
        }
      }
      this.ownedNodes = this.scene.transformNodes.filter((n) => !preNodes.has(n));
      this.ownedMaterials = this.scene.materials.filter(
        (m) => !preMats.has(m) && !this.persistentSharedMats.has(m) && !this.assets.isContainerMaterial(m)
      );
      const cachedTexSet = new Set<unknown>(this.persistentFoliageTex.values());
      this.ownedTextures = this.scene.textures.filter(
        (tex) =>
          !preTexs.has(tex) &&
          !cachedTexSet.has(tex) &&
          !this.persistentSharedTexs.has(tex) &&
          !this.assets.isContainerTexture(tex)
      );
      this.ownedParticles = this.scene.particleSystems.filter((p) => !prePs.has(p));
    }
  }

  private createSharedMaterials(): void {
    // Rich 512x512 weathered military poured-concrete albedo (shuttering seams, tie-rod dimples, rain-wash grime & spalling — matches Poly Haven Jersey barriers!)
    const concTex = new DynamicTexture('bf_weathered_concrete_tex', 512, this.scene, true);
    const cctx = getCanvas2DContext(concTex);
    cctx.fillStyle = '#8b877d';
    cctx.fillRect(0, 0, 512, 512);
    let cSeed = 91823;
    const cRnd = () => {
      cSeed = (cSeed * 1664525 + 1013904223) >>> 0;
      return cSeed / 4294967296;
    };
    // Large organic concrete damp & aggregate mottling blotches
    for (let i = 0; i < 85; i++) {
      const gx = cRnd() * 512;
      const gy = cRnd() * 512;
      const r = 24 + cRnd() * 72;
      const g = cctx.createRadialGradient(gx, gy, 3, gx, gy, r);
      const dark = i % 2 === 0;
      g.addColorStop(0, dark ? 'rgba(42, 40, 36, 0.22)' : 'rgba(186, 180, 168, 0.16)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      cctx.fillStyle = g;
      cctx.fillRect(gx - r, gy - r, r * 2, r * 2);
    }
    // Poured concrete shuttering form seams & recessed tie-rod bolt holes
    for (let y = 0; y < 512; y += 128) {
      cctx.fillStyle = 'rgba(26, 24, 21, 0.42)';
      cctx.fillRect(0, y, 512, 3);
      cctx.fillStyle = 'rgba(204, 198, 186, 0.18)';
      cctx.fillRect(0, y + 3, 512, 2);
      for (let x = 64; x < 512; x += 128) {
        cctx.fillStyle = 'rgba(24, 22, 19, 0.56)';
        cctx.beginPath();
        cctx.arc(x, y + 64, 4.5, 0, Math.PI * 2);
        cctx.fill();
        // Vertical rainwater rust/soot drip below each tie-rod hole
        const dg = cctx.createLinearGradient(x, y + 64, x, y + 124);
        dg.addColorStop(0, 'rgba(34, 30, 24, 0.34)');
        dg.addColorStop(1, 'rgba(34, 30, 24, 0)');
        cctx.fillStyle = dg;
        cctx.fillRect(x - 3, y + 66, 6, 58);
      }
    }
    for (let x = 0; x < 512; x += 256) {
      cctx.fillStyle = 'rgba(30, 28, 24, 0.30)';
      cctx.fillRect(x, 0, 2.5, 512);
    }
    // Vertical rain-wash weathering streaks & fine concrete aggregate spalling grit
    for (let i = 0; i < 65; i++) {
      const rx = cRnd() * 512;
      const ry = cRnd() * 340;
      const rh = 55 + cRnd() * 170;
      const rg = cctx.createLinearGradient(rx, ry, rx, ry + rh);
      rg.addColorStop(0, 'rgba(30, 29, 25, 0.24)');
      rg.addColorStop(0.55, 'rgba(38, 36, 31, 0.10)');
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      cctx.fillStyle = rg;
      cctx.fillRect(rx, ry, 3 + cRnd() * 8, rh);
    }
    for (let i = 0; i < 2400; i++) {
      const v = 64 + Math.floor(cRnd() * 96);
      cctx.fillStyle = `rgba(${v},${v - 2},${v - 6},0.28)`;
      cctx.fillRect(cRnd() * 512, cRnd() * 512, 2 + cRnd() * 3, 2 + cRnd() * 3);
    }
    concTex.update();
    concTex.wrapU = Texture.WRAP_ADDRESSMODE;
    concTex.wrapV = Texture.WRAP_ADDRESSMODE;
    concTex.uScale = 1.4;
    concTex.vScale = 1.4;

    this.concreteMat = new PBRMaterial('bf_concrete_pbr', this.scene);
    this.concreteMat.albedoTexture = concTex;
    this.concreteMat.bumpTexture = this.assets.textures.concreteNor.clone();
    this.concreteMat.bumpTexture.level = 1.48;
    if (this.concreteMat.bumpTexture instanceof Texture) {
      this.concreteMat.bumpTexture.uScale = 2.6;
      this.concreteMat.bumpTexture.vScale = 2.6;
    }
    this.concreteMat.metallic = 0.03;
    this.concreteMat.roughness = 0.93;
    this.concreteMat.albedoColor = new Color3(0.76, 0.74, 0.70);
    this.concreteMat.environmentIntensity = 0.60;
    this.concreteMat.maxSimultaneousLights = 2;

    this.brickMat = new PBRMaterial('bf_brick_pbr', this.scene);
    this.brickMat.albedoTexture = this.assets.textures.brickDiff.clone();
    this.brickMat.bumpTexture = this.assets.textures.brickNor.clone();
    this.brickMat.bumpTexture.level = 0.96;
    if (this.brickMat.albedoTexture instanceof Texture) {
      this.brickMat.albedoTexture.uScale = 2.5;
      this.brickMat.albedoTexture.vScale = 1.5;
    }
    this.brickMat.metallic = 0.02;
    this.brickMat.roughness = 0.89;
    this.brickMat.albedoColor = new Color3(0.80, 0.72, 0.65);
    this.brickMat.maxSimultaneousLights = 2;

    this.darkMetalMat = new PBRMaterial('bf_metal_pbr', this.scene);
    this.darkMetalMat.albedoTexture = this.assets.textures.steelDiff.clone();
    this.darkMetalMat.bumpTexture = this.assets.textures.steelNor.clone();
    this.darkMetalMat.bumpTexture.level = 0.72;
    this.darkMetalMat.albedoColor = new Color3(0.40, 0.43, 0.47);
    this.darkMetalMat.metallic = 0.22;
    this.darkMetalMat.roughness = 0.76;
    this.darkMetalMat.environmentIntensity = 0.48;
    this.darkMetalMat.backFaceCulling = false;
    this.darkMetalMat.maxSimultaneousLights = 2;

    // Authentic dusty tan-khaki military woven burlap sandbag texture with dark stitched seam crevices & dirty edges!
    const sbTex = new DynamicTexture('sandbag_burlap_albedo', 256, this.scene, false);
    const sctx = getCanvas2DContext(sbTex);
    sctx.fillStyle = '#9b8866';
    sctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 3) {
      const v = 0.84 + ((y * 37) % 13) * 0.020;
      sctx.fillStyle = `rgba(${Math.round(162 * v)}, ${Math.round(142 * v)}, ${Math.round(106 * v)}, 0.58)`;
      sctx.fillRect(0, y, 256, 1.5);
    }
    for (let x = 0; x < 256; x += 3) {
      const v = 0.82 + ((x * 53) % 11) * 0.022;
      sctx.fillStyle = `rgba(${Math.round(128 * v)}, ${Math.round(112 * v)}, ${Math.round(82 * v)}, 0.48)`;
      sctx.fillRect(x, 0, 1.5, 256);
    }
    // Horizontal woven sack fold creases & darkened earth-dusted contact seams
    for (const sy of [0, 64, 128, 192]) {
      const sg = sctx.createLinearGradient(0, sy, 0, sy + 14);
      sg.addColorStop(0, 'rgba(36, 28, 18, 0.56)');
      sg.addColorStop(1, 'rgba(36, 28, 18, 0)');
      sctx.fillStyle = sg;
      sctx.fillRect(0, sy, 256, 14);
    }
    for (let i = 0; i < 950; i++) {
      const px = (i * 73) % 256;
      const py = (i * 139) % 256;
      sctx.fillStyle = i % 3 === 0 ? 'rgba(52, 42, 28, 0.34)' : 'rgba(196, 178, 142, 0.22)';
      sctx.fillRect(px, py, 3, 2);
    }
    sbTex.update();
    sbTex.wrapU = Texture.WRAP_ADDRESSMODE;
    sbTex.wrapV = Texture.WRAP_ADDRESSMODE;
    sbTex.uScale = 2.4;
    sbTex.vScale = 2.4;

    this.sandbagMat = new PBRMaterial('bf_sandbag_pbr', this.scene);
    this.sandbagMat.albedoTexture = sbTex;
    this.sandbagMat.bumpTexture = this.assets.textures.fabricNor.clone();
    this.sandbagMat.bumpTexture.level = 1.25;
    this.sandbagMat.albedoColor = new Color3(0.88, 0.82, 0.68);
    this.sandbagMat.metallic = 0.0;
    this.sandbagMat.roughness = 0.97;
    this.sandbagMat.specularIntensity = 0.06;
    this.sandbagMat.maxSimultaneousLights = 2;

    this.milTruckMat = new PBRMaterial('bf_mil_truck_pbr', this.scene);
    this.milTruckMat.albedoTexture = this.assets.textures.armorDiff;
    this.milTruckMat.bumpTexture = this.assets.textures.armorNor;
    this.milTruckMat.bumpTexture.level = 0.55;
    this.milTruckMat.albedoColor = new Color3(0.50, 0.54, 0.40); // Sunlit NATO Olive Drab (readable detail on fuel & supply trucks!)
    this.milTruckMat.metallic = 0.20;
    this.milTruckMat.roughness = 0.62;
    this.milTruckMat.environmentIntensity = 0.72;
    this.milTruckMat.maxSimultaneousLights = 2;

    this.tireMat = new PBRMaterial('bf_mil_tire_pbr', this.scene);
    this.tireMat.albedoColor = new Color3(0.08, 0.08, 0.08);
    this.tireMat.metallic = 0.06;
    this.tireMat.roughness = 0.88;
    this.tireMat.maxSimultaneousLights = 2;

    // Photorealistic heavily-weathered rusty crimson steel fuel drum w/ oil grime & scuffed hazard band (zero toy-red plastic!)
    const barTex = new DynamicTexture('explosive_barrel_weathered_tex', 256, this.scene, false);
    const bctx = getCanvas2DContext(barTex);
    bctx.fillStyle = '#5c1e16'; // Deep oxidized industrial rust-crimson base
    bctx.fillRect(0, 0, 256, 256);
    // Horizontal rolling-hoop shadows & scuffed bare-steel wear bands
    for (const ry of [62, 128, 194]) {
      bctx.fillStyle = 'rgba(20, 14, 12, 0.58)';
      bctx.fillRect(0, ry - 4, 256, 8);
      bctx.fillStyle = 'rgba(130, 118, 108, 0.28)';
      bctx.fillRect(0, ry - 6, 256, 2);
    }
    // Worn faded yellow-ochre military fuel hazard stripe across mid-drum
    bctx.fillStyle = 'rgba(182, 134, 38, 0.72)';
    bctx.fillRect(0, 106, 256, 44);
    bctx.fillStyle = 'rgba(30, 22, 18, 0.65)';
    for (let sx = -32; sx < 288; sx += 28) {
      bctx.beginPath();
      bctx.moveTo(sx, 106);
      bctx.lineTo(sx + 12, 106);
      bctx.lineTo(sx - 6, 150);
      bctx.lineTo(sx - 18, 150);
      bctx.closePath();
      bctx.fill();
    }
    // Heavy rust patches, chipped paint & oil streaks
    for (let i = 0; i < 680; i++) {
      const rx = (i * 83) % 256;
      const ry = (i * 151) % 256;
      bctx.fillStyle =
        i % 4 === 0
          ? 'rgba(34, 20, 14, 0.45)'
          : i % 3 === 0
          ? 'rgba(104, 48, 22, 0.36)'
          : 'rgba(84, 78, 72, 0.24)';
      bctx.fillRect(rx, ry, 4 + (i % 12), 2 + (i % 9));
    }
    const grime = bctx.createLinearGradient(0, 0, 0, 256);
    grime.addColorStop(0, 'rgba(18, 14, 12, 0.52)');
    grime.addColorStop(0.22, 'rgba(18, 14, 12, 0.0)');
    grime.addColorStop(0.78, 'rgba(18, 14, 12, 0.0)');
    grime.addColorStop(1, 'rgba(14, 12, 10, 0.64)');
    bctx.fillStyle = grime;
    bctx.fillRect(0, 0, 256, 256);
    barTex.update();

    this.redBarrelMat = new PBRMaterial('bf_explosive_barrel_pbr', this.scene);
    this.redBarrelMat.albedoTexture = barTex;
    this.redBarrelMat.bumpTexture = this.assets.textures.armorNor;
    this.redBarrelMat.bumpTexture.level = 0.72;
    this.redBarrelMat.albedoColor = new Color3(0.84, 0.78, 0.74);
    this.redBarrelMat.metallic = 0.30;
    this.redBarrelMat.roughness = 0.66;
    this.redBarrelMat.specularIntensity = 0.24;
    this.redBarrelMat.environmentIntensity = 0.54;

    // War-torn glazed architectural window glass (dark room depth, dusty diagonal reflections & shattered pane mullions!)
    const winTex = new DynamicTexture('bf_compound_win_tex', 256, this.scene, true);
    const wctx = getCanvas2DContext(winTex);
    const wg = wctx.createLinearGradient(0, 0, 256, 256);
    wg.addColorStop(0.0, '#1c2a36');
    wg.addColorStop(0.45, '#101820');
    wg.addColorStop(1.0, '#0a0f15');
    wctx.fillStyle = wg;
    wctx.fillRect(0, 0, 256, 256);
    // Subtle sky glare streak across intact panes + dark jagged void of a broken pane
    wctx.fillStyle = 'rgba(135, 172, 200, 0.20)';
    wctx.beginPath();
    wctx.moveTo(14, 0); wctx.lineTo(108, 0); wctx.lineTo(38, 256); wctx.lineTo(0, 256); wctx.closePath();
    wctx.fill();
    wctx.fillStyle = 'rgba(8, 10, 12, 0.82)';
    wctx.beginPath();
    wctx.moveTo(132, 110); wctx.lineTo(242, 134); wctx.lineTo(234, 248); wctx.lineTo(148, 232); wctx.closePath();
    wctx.fill();
    // Subtle dark steel frame & hairline cracks
    wctx.strokeStyle = 'rgba(200, 224, 240, 0.28)';
    wctx.lineWidth = 2;
    wctx.beginPath();
    wctx.moveTo(132, 110); wctx.lineTo(180, 74); wctx.moveTo(132, 110); wctx.lineTo(98, 152);
    wctx.stroke();
    wctx.strokeStyle = 'rgba(18, 22, 26, 0.75)';
    wctx.lineWidth = 8;
    wctx.strokeRect(4, 4, 248, 248);
    wctx.beginPath(); wctx.moveTo(0, 128); wctx.lineTo(256, 128); wctx.stroke();
    winTex.update();

    this.winDarkMat = new PBRMaterial('bf_compound_win_dark', this.scene);
    this.winDarkMat.albedoTexture = winTex;
    this.winDarkMat.albedoColor = new Color3(0.85, 0.90, 0.95);
    this.winDarkMat.metallic = 0.22;
    this.winDarkMat.roughness = 0.26;
    this.winDarkMat.clearCoat.isEnabled = true;
    this.winDarkMat.clearCoat.intensity = 0.72;
    this.winDarkMat.clearCoat.roughness = 0.14;
    this.winDarkMat.environmentIntensity = 0.95;
    this.winDarkMat.maxSimultaneousLights = 2;

    const brRoadTex = new DynamicTexture('bridge_road_lane_tex', 256, this.scene, true);
    const brCtx = getCanvas2DContext(brRoadTex);
    brCtx.fillStyle = '#4c4e52';
    brCtx.fillRect(0, 0, 256, 256);
    let brS = 54321;
    const brR = () => { brS = (brS * 1664525 + 1013904223) >>> 0; return brS / 4294967296; };
    for (let i = 0; i < 950; i++) {
      const v = 54 + Math.floor(brR() * 34);
      brCtx.fillStyle = `rgb(${v},${v},${v + 2})`;
      brCtx.fillRect(brR() * 256, brR() * 256, 3 + brR() * 6, 3 + brR() * 6);
    }
    brCtx.fillStyle = 'rgba(210, 208, 200, 0.56)';
    brCtx.fillRect(14, 0, 6, 256);
    brCtx.fillRect(236, 0, 6, 256);
    brCtx.fillStyle = 'rgba(218, 174, 52, 0.68)';
    brCtx.fillRect(122, 16, 5, 84);
    brCtx.fillRect(122, 142, 5, 84);
    brCtx.fillRect(130, 16, 5, 84);
    brCtx.fillRect(130, 142, 5, 84);
    brRoadTex.update();
    brRoadTex.wrapU = Texture.CLAMP_ADDRESSMODE;
    brRoadTex.wrapV = Texture.WRAP_ADDRESSMODE;

    this.bridgeAsphaltMat = new PBRMaterial('bridge_asphalt_mat', this.scene);
    this.bridgeAsphaltMat.albedoTexture = brRoadTex;
    this.bridgeAsphaltMat.bumpTexture = this.assets.textures.asphaltNor.clone();
    this.bridgeAsphaltMat.bumpTexture.level = 0.65;
    this.bridgeAsphaltMat.albedoColor = new Color3(0.86, 0.85, 0.82);
    this.bridgeAsphaltMat.metallic = 0.02;
    this.bridgeAsphaltMat.roughness = 0.89;
    this.bridgeAsphaltMat.specularIntensity = 0.14;
    this.bridgeAsphaltMat.environmentIntensity = 0.72;
    this.bridgeAsphaltMat.maxSimultaneousLights = 2;
  }

  /** Applies world-space triplanar box-projected UVs so merged bridge concrete & asphalt show crisp PBR grain! */
  private applyBoxProjectedUVs(mesh: Mesh, tileScale = 0.20): void {
    const pos = mesh.getVerticesData(VertexBuffer.PositionKind);
    const norm = mesh.getVerticesData(VertexBuffer.NormalKind);
    if (!pos || !norm) return;
    const count = pos.length / 3;
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const px = pos[i * 3];
      const py = pos[i * 3 + 1];
      const pz = pos[i * 3 + 2];
      const ax = Math.abs(norm[i * 3]);
      const ay = Math.abs(norm[i * 3 + 1]);
      const az = Math.abs(norm[i * 3 + 2]);
      if (ay >= ax && ay >= az) {
        uvs[i * 2] = px * tileScale;
        uvs[i * 2 + 1] = pz * tileScale;
      } else if (ax >= az) {
        uvs[i * 2] = pz * tileScale;
        uvs[i * 2 + 1] = py * tileScale;
      } else {
        uvs[i * 2] = px * tileScale;
        uvs[i * 2 + 1] = py * tileScale;
      }
    }
    mesh.setVerticesData(VertexBuffer.UVKind, uvs, false);
  }

  private sandbagTplPos: Float32Array | null = null;
  private sandbagTplIdx: Uint16Array | null = null;

  private ensureSandbagTemplate(): { pos: Float32Array; idx: Uint16Array } {
    if (this.sandbagTplPos && this.sandbagTplIdx) {
      return { pos: this.sandbagTplPos, idx: this.sandbagTplIdx };
    }
    const tmp = MeshBuilder.CreateSphere('__sb_tpl', { diameter: 1, segments: 5 }, this.scene);
    const rawPos = tmp.getVerticesData(VertexBuffer.PositionKind)!;
    const rawIdx = tmp.getIndices()!;
    const pos = new Float32Array(rawPos.length);
    for (let i = 0; i < rawPos.length; i += 3) {
      const nx = rawPos[i] * 2;
      const ny = rawPos[i + 1] * 2;
      const nz = rawPos[i + 2] * 2;
      const sx = Math.sign(nx) * Math.pow(Math.abs(nx), 0.68);
      const sy = Math.sign(ny) * Math.pow(Math.abs(ny), 0.52);
      const sz = Math.sign(nz) * Math.pow(Math.abs(nz), 0.66);
      const endPinch = 1.0 - Math.max(0, Math.abs(nx) - 0.58) * 0.52;
      pos[i] = sx * 0.5;
      pos[i + 1] = sy * 0.5 * endPinch;
      pos[i + 2] = sz * 0.5 * (0.94 + (1.0 - Math.abs(ny)) * 0.08);
    }
    const idx = new Uint16Array(rawIdx.length);
    for (let i = 0; i < rawIdx.length; i++) idx[i] = rawIdx[i];
    tmp.dispose();
    this.sandbagTplPos = pos;
    this.sandbagTplIdx = idx;
    return { pos, idx };
  }

  /** Helper to merge static architectural meshes into a single GPU draw call with frozen matrix */
  private mergeStaticGroup(meshes: Mesh[], name: string, shadowCast = true, pickable = true, boxUvScale = 0): Mesh | null {
    if (meshes.length === 0) return null;
    for (const m of meshes) m.computeWorldMatrix(true);
    const merged = Mesh.MergeMeshes(meshes, true, true, undefined, false, false);
    if (!merged) return null;
    merged.name = name;
    if (boxUvScale > 0) this.applyBoxProjectedUVs(merged, boxUvScale);
    merged.receiveShadows = true;
    merged.isPickable = pickable;
    merged.freezeWorldMatrix();
    if (shadowCast) this.shadowCasters.push(merged);
    if (!name.startsWith('archipelago_bridges') && !name.startsWith('naval_piers')) {
      this.aboveWaterWorldMeshes.push(merged);
    }
    return merged;
  }

  /** Helper to create a destructible brick/concrete/sandbag cover wall with live AABB collision */
  private addDestructibleWall(
    id: string,
    x: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    rotY: number,
    material: PBRMaterial,
    hp = 130
  ): void {
    // Sample left, center, and right ground elevations so walls on sloped embankments never float!
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    const yC = this.terrain.getHeightAt(x, z);
    const yL = this.terrain.getHeightAt(x - cosR * width * 0.45, z + sinR * width * 0.45);
    const yR = this.terrain.getHeightAt(x + cosR * width * 0.45, z - sinR * width * 0.45);
    const baseGroundY = Math.min(yC, yL, yR);
    const y = baseGroundY + height * 0.5 - 0.16;
    let mesh: Mesh;

    if (material === this.sandbagMat) {
      // Pyramid-tapered interlocking burlap sandbag courses built in ONE CPU VertexData upload (ZERO throwaway GPU buffers!)
      const tpl = this.ensureSandbagTemplate();
      const tplVCount = tpl.pos.length / 3;
      const courses = Math.max(5, Math.round(height / 0.23));
      const bagH = height / courses;
      const bagsPerRow = Math.max(7, Math.round(width / 0.66));
      const bagW = width / bagsPerRow;
      let seed = id.length * 919 + Math.round(x * 13 + z * 29);
      const rnd = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      const bagSpecs: { px: number; py: number; pz: number; sx: number; sy: number; sz: number; ry: number }[] = [];
      for (let r = 0; r < courses; r++) {
        const rowT = r / Math.max(1, courses - 1);
        const rowHalfW = width * (0.50 - rowT * 0.095);
        const rowDepth = depth * (1.06 - rowT * 0.16);
        const stagger = (r % 2) * (bagW * 0.45);
        for (let i = 0; i < bagsPerRow; i++) {
          const bx = -rowHalfW + stagger + (i + 0.5) * bagW;
          if (bx < -rowHalfW + bagW * 0.34 || bx > rowHalfW - bagW * 0.34) continue;
          bagSpecs.push({
            px: bx + (rnd() - 0.5) * 0.025,
            py: -height * 0.5 + (r + 0.46) * bagH,
            pz: (rnd() - 0.5) * 0.045,
            sx: bagW * (0.98 + rnd() * 0.10),
            sy: bagH * (0.94 + rnd() * 0.10),
            sz: rowDepth * (0.96 + rnd() * 0.10),
            ry: (rnd() - 0.5) * 0.09,
          });
        }
      }

      const outPos = new Float32Array(bagSpecs.length * tpl.pos.length);
      const outIdx = new Uint32Array(bagSpecs.length * tpl.idx.length);
      for (let bi = 0; bi < bagSpecs.length; bi++) {
        const sp = bagSpecs[bi];
        const cy = Math.cos(sp.ry);
        const sy = Math.sin(sp.ry);
        const vOff = bi * tplVCount;
        const pOff = bi * tpl.pos.length;
        for (let vi = 0; vi < tplVCount; vi++) {
          const lx = tpl.pos[vi * 3] * sp.sx;
          const ly = tpl.pos[vi * 3 + 1] * sp.sy;
          const lz = tpl.pos[vi * 3 + 2] * sp.sz;
          outPos[pOff + vi * 3] = lx * cy + lz * sy + sp.px;
          outPos[pOff + vi * 3 + 1] = ly + sp.py;
          outPos[pOff + vi * 3 + 2] = -lx * sy + lz * cy + sp.pz;
        }
        const iOff = bi * tpl.idx.length;
        for (let ii = 0; ii < tpl.idx.length; ii++) {
          outIdx[iOff + ii] = tpl.idx[ii] + vOff;
        }
      }

      const bagsMesh = new Mesh(`${id}_bags`, this.scene);
      const outNrm: number[] = [];
      VertexData.ComputeNormals(outPos, outIdx, outNrm);
      const vd = new VertexData();
      vd.positions = outPos;
      vd.indices = outIdx;
      vd.normals = outNrm;
      vd.uvs = new Float32Array((outPos.length / 3) * 2);
      vd.applyToMesh(bagsMesh, false);
      bagsMesh.material = material;

      const berm = MeshBuilder.CreateBox(
        `${id}_berm`,
        { width: width * 0.96, height: 0.62, depth: depth * 1.12 },
        this.scene
      );
      berm.position.set(0, -height * 0.5 - 0.18, 0);
      berm.material = material;

      mesh = Mesh.MergeMeshes([berm, bagsMesh], true, true, undefined, false, false) ?? bagsMesh;
      mesh.name = id;
      this.applyBoxProjectedUVs(mesh, 0.72);
      mesh.material = material;
    } else {
      mesh = MeshBuilder.CreateBox(id, { width, height: height + 0.45, depth }, this.scene);
      this.applyBoxProjectedUVs(mesh, 0.32);
      mesh.material = material;
    }

    mesh.position.set(x, y, z);
    mesh.rotation.y = rotY;
    mesh.receiveShadows = true;
    mesh.isPickable = true;
    mesh.freezeWorldMatrix();

    const col = this.destruction.addStaticCollider(`${id}_col`, x, y, z, width, height, depth, rotY);
    this.destruction.registerDestructible({
      id,
      kind: 'wall',
      materialKind: material === this.sandbagMat ? 'sandbag' : material === this.brickMat ? 'brick' : 'concrete',
      mesh,
      position: new Vector3(x, y, z),
      radius: Math.max(width, depth) * 0.55,
      hp,
      maxHp: hp,
      destroyed: false,
      collider: col,
    });
  }

  /** Explosive fuel drum using REAL photoscanned Poly Haven `ph_barrel` GLTF with weathered rusted-crimson hazard texture! */
  private addExplosiveBarrel(id: string, x: number, z: number): void {
    const y = this.terrain.getHeightAt(x, z);
    const inst = this.assets.instantiate('ph_barrel', id, false, true);

    let barrelMesh: Mesh;
    if (inst && inst.meshes.length > 0) {
      this.assets.normalizeTransform(inst.root, { targetHeight: 1.16, groundAtZero: true });
      inst.root.position.set(x, y - 0.03, z);
      const validMeshes = inst.meshes.filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
      for (const m of validMeshes) {
        m.material = this.redBarrelMat;
        m.receiveShadows = true;
        m.isPickable = true;
        m.computeWorldMatrix(true);
      }
      const merged = validMeshes.length > 0 ? Mesh.MergeMeshes(validMeshes, true, true, undefined, false, false) : null;
      inst.root.dispose();
      barrelMesh = merged ?? MeshBuilder.CreateCylinder(id, { diameter: 0.72, height: 1.16, tessellation: 14 }, this.scene);
      barrelMesh.name = id;
      barrelMesh.material = this.redBarrelMat;
    } else {
      barrelMesh = MeshBuilder.CreateCylinder(id, { diameter: 0.72, height: 1.16, tessellation: 14 }, this.scene);
      barrelMesh.position.set(x, y + 0.58, z);
      barrelMesh.material = this.redBarrelMat;
    }

    barrelMesh.receiveShadows = true;
    barrelMesh.isPickable = true;
    barrelMesh.freezeWorldMatrix();

    const barrelCyl = this.destruction.addCylinderCollider(`${id}_cyl`, x, z, 0.36, y - 0.1, y + 1.18);
    this.destruction.registerDestructible({
      id,
      kind: 'barrel',
      mesh: barrelMesh,
      position: new Vector3(x, y + 0.6, z),
      radius: 0.46,
      hp: 35,
      maxHp: 35,
      destroyed: false,
      cylinder: barrelCyl,
    });
  }

  /** Helper to place a real downloaded 3D building/vehicle GLB with grounding, exact un-inflated OBB collider & military repaint */
  private placeGLBStructure(
    key: string,
    name: string,
    x: number,
    z: number,
    targetHeight: number,
    rotY: number,
    withCollider = true
  ): TransformNode | null {
    const inst = this.assets.instantiate(key, name, key !== 'truck', true);
    if (!inst) return null;
    // Measure exact unrotated local dimensions first (rotY=0) so OBB collider is NEVER double-rotated or AABB-bloated!
    const norm = this.assets.normalizeTransform(inst.root, { targetHeight, rotY: 0, groundAtZero: true });
    const y = this.terrain.getHeightAt(x, z) - 0.26;
    inst.root.position.set(x, y, z);
    inst.root.rotation.y = rotY;
    this.assets.forceUpdateHierarchy(inst.root);

    if (key === 'truck') {
      const byMat = new Map<Material | null, Mesh[]>();
      let partIdx = 0;
      for (const m of inst.meshes) {
        if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
        m.material = m.name.toLowerCase().includes('wheel') ? this.tireMat : this.milTruckMat;
        m.computeWorldMatrix(true);
        const srcVd = VertexData.ExtractFromMesh(m, true, true);
        if (!srcVd.positions || srcVd.positions.length === 0) continue;
        const pos = new Float32Array(srcVd.positions);
        const vCount = pos.length / 3;
        const idx =
          srcVd.indices && srcVd.indices.length > 0
            ? Array.from(srcVd.indices)
            : Array.from({ length: vCount }, (_, i) => i);
        const nrm =
          srcVd.normals && srcVd.normals.length === pos.length
            ? new Float32Array(srcVd.normals)
            : (() => {
                const cn: number[] = [];
                VertexData.ComputeNormals(pos, idx, cn);
                return new Float32Array(cn);
              })();
        const cleanVd = new VertexData();
        cleanVd.positions = pos;
        cleanVd.indices = idx;
        cleanVd.normals = nrm;
        cleanVd.uvs = new Float32Array(vCount * 2);
        cleanVd.transform(m.getWorldMatrix());
        const part = new Mesh(`${name}_p_${partIdx++}`, this.scene);
        cleanVd.applyToMesh(part, false);
        const matKey = m.material ?? this.milTruckMat;
        if (!byMat.has(matKey)) byMat.set(matKey, []);
        byMat.get(matKey)!.push(part);
      }
      inst.root.dispose();

      let gIdx = 0;
      for (const [mat, parts] of byMat.entries()) {
        const mrg = parts.length === 1 ? parts[0] : Mesh.MergeMeshes(parts, true, true, undefined, false, false);
        if (mrg) {
          mrg.name = `${name}_mrg_${gIdx++}`;
          this.applyBoxProjectedUVs(mrg, 0.5);
          mrg.material = mat;
          mrg.receiveShadows = true;
          mrg.isPickable = true;
          mrg.freezeWorldMatrix();
        }
      }
    } else {
      for (const m of inst.meshes) {
        const mn = (m.material?.name ?? m.name).toLowerCase();
        if (
          key === 'jet_f15' &&
          (mn.includes('cock_2.1') ||
            mn.includes('cock_2.2') ||
            mn.includes('cock_2.3') ||
            mn.includes('cock_2.4') ||
            mn.includes('ins.') ||
            mn.includes('poly_34') ||
            mn.includes('wheel.0'))
        ) {
          m.setEnabled(false);
          continue;
        }
        m.receiveShadows = true;
        m.isPickable = true;
        m.alwaysSelectAsActiveMesh = false;
      }
    }

    if (withCollider) {
      const sx = norm.size.x * 0.90;
      const sz = norm.size.z * 0.90;
      this.destruction.addStaticCollider(`${name}_col`, x, y + norm.size.y * 0.5, z, sx, norm.size.y, sz, rotY);
    }
    return null;
  }

  /**
   * Objective C: Smooth Monolithic Arched Armored Warren-Truss Bridge spanning Caspian River!
   * - Flush buried highway approach ramps & low tapered wing-walls seated inside flat 3.45m earth embankments (zero exposed grey step!)
   * - Riveted gusset plates + diagonal steel Warren truss cross-braces + overhead girders
   * - MERGED by material across ALL 6 connected archipelago bridges into just 3 GPU draw calls!
   */
  private buildArchipelagoBridges(): void {
    const asphaltDeckMat = this.bridgeAsphaltMat;
    const deckFaceUV: readonly [number, number, number, number][] = [
      [0.14, 0, 0.42, 1], [0.14, 0, 0.42, 1], [0.14, 0, 0.42, 1],
      [0.14, 0, 0.42, 1], [0, 0, 1, 1], [0.14, 0, 0.42, 1],
    ];
    const mkBatch = () => ({ pos: [] as number[], norm: [] as number[], uv: [] as number[], idx: [] as number[] });
    const deckBatch = mkBatch();
    const concBatch = mkBatch();
    const steelBatch = mkBatch();
    const pushBox = (
      batch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] },
      cx: number,
      cz: number,
      bCos: number,
      bSin: number,
      lx: number,
      ly: number,
      lz: number,
      w: number,
      h: number,
      d: number,
      rotZ = 0,
      rotY = 0,
      faceUV = WorldBuilder.DEFAULT_FACE_UV
    ) => this.pushBatchBox(batch, cx, 0, cz, bCos, bSin, lx, ly, lz, w, h, d, rotZ, rotY, 0, faceUV);
    const uploadBatch = (
      batch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] },
      name: string,
      mat: PBRMaterial,
      shadowCast: boolean,
      boxUvScale: number
    ) => this.uploadGeoBatch(batch, name, mat, shadowCast, true, boxUvScale, false);

    for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
      const b = ARCHIPELAGO_BRIDGES[bi];
      const totalLen = b.halfSpan * 2;
      const segs = Math.max(14, Math.round(totalLen / 5.5));
      const segLen = totalLen / segs;
      const halfW = b.deckWidth * 0.5;

      for (let i = 0; i < segs; i++) {
        const lx = -b.halfSpan + (i + 0.5) * segLen;
        const clampedX = Math.max(-b.halfSpan, Math.min(b.halfSpan, lx));
        const arch = Math.cos((clampedX / b.halfSpan) * Math.PI * 0.5);
        const y = b.abutY + arch * b.crownLift;
        const dydx = -b.crownLift * ((Math.PI * 0.5) / b.halfSpan) * Math.sin((clampedX / b.halfSpan) * Math.PI * 0.5);
        const slopeAngle = Math.atan(dydx);

        pushBox(deckBatch, b.cx, b.cz, b.cos, b.sin, lx, y - 0.50, 0, segLen + 0.5, 1.0, b.deckWidth + 0.4, slopeAngle, 0, deckFaceUV);
        pushBox(concBatch, b.cx, b.cz, b.cos, b.sin, lx, y - 1.18, 0, segLen + 0.42, 1.35, b.deckWidth, slopeAngle, 0);
        for (const side of [-1, 1]) {
          pushBox(concBatch, b.cx, b.cz, b.cos, b.sin, lx, y + 0.52, side * (halfW + 0.12), segLen + 0.42, 1.32, 0.76, slopeAngle, 0);
        }
      }

      const pierLxList = [-b.halfSpan * 0.68, b.halfSpan * 0.68];
      for (let pi = 0; pi < pierLxList.length; pi++) {
        const lx = pierLxList[pi];
        const archDeckY = b.abutY + Math.cos((Math.abs(lx) / b.halfSpan) * Math.PI * 0.5) * b.crownLift;
        const pierTop = archDeckY - 0.8;
        const pierBot = -19.5;
        const pierH = pierTop - pierBot;
        const pierCy = (pierTop + pierBot) * 0.5;
        for (const sideZ of [-5.2, 5.2]) {
          pushBox(concBatch, b.cx, b.cz, b.cos, b.sin, lx, pierCy, sideZ, 2.6, pierH, 2.8);
          const wx = b.cx + lx * b.cos + sideZ * b.sin;
          const wz = b.cz - lx * b.sin + sideZ * b.cos;
          this.destruction.addStaticCollider(`${b.id}_pier_col_${pi}_${sideZ}`, wx, pierCy, wz, 2.7, pierH, 2.9, b.rotY);
        }
      }

      for (const dir of [-1, 1]) {
        pushBox(concBatch, b.cx, b.cz, b.cos, b.sin, dir * (b.halfSpan + 0.4), b.abutY - 8.1, 0, 11.0, 16.0, b.deckWidth + 1.0);
        pushBox(steelBatch, b.cx, b.cz, b.cos, b.sin, dir * b.halfSpan, b.abutY + 0.04, 0, 0.85, 0.14, b.deckWidth);
        pushBox(deckBatch, b.cx, b.cz, b.cos, b.sin, dir * (b.halfSpan + 3.8), b.abutY - 0.96, 0, 8.2, 1.8, b.deckWidth + 0.2, dir * -0.024, 0, deckFaceUV);

        for (const side of [-1, 1]) {
          pushBox(concBatch, b.cx, b.cz, b.cos, b.sin, dir * (b.halfSpan + 0.3), b.abutY + 0.18, side * (halfW + 0.12), 1.35, 2.5, 1.15);
          pushBox(concBatch, b.cx, b.cz, b.cos, b.sin, dir * (b.halfSpan + 2.4), b.abutY - 0.08, side * (halfW + 0.12), 4.0, 1.45, 0.72, dir * -0.36, 0);
        }
      }

      const trussHalf = Math.min(24, b.halfSpan * 0.52);
      const trussCols = 5;
      const trussXs: number[] = [];
      for (let ti = 0; ti < trussCols; ti++) {
        trussXs.push(-trussHalf + (ti / (trussCols - 1)) * trussHalf * 2);
      }
      const trussTopY = b.abutY + b.crownLift + 6.4;
      for (const ax of trussXs) {
        const archY = b.abutY + Math.cos((Math.abs(ax) / b.halfSpan) * Math.PI * 0.5) * b.crownLift;
        const postH = trussTopY - archY;
        for (const side of [-halfW, halfW]) {
          pushBox(steelBatch, b.cx, b.cz, b.cos, b.sin, ax, archY + postH * 0.5, side, 0.62, postH, 0.62);
        }
        pushBox(steelBatch, b.cx, b.cz, b.cos, b.sin, ax, trussTopY, 0, 0.66, 0.66, b.deckWidth + 0.6);
      }
      for (const side of [-halfW, halfW]) {
        pushBox(steelBatch, b.cx, b.cz, b.cos, b.sin, 0, trussTopY, side, trussHalf * 2 + 0.8, 0.56, 0.56);

        for (let k = 0; k < trussXs.length - 1; k++) {
          const x1 = trussXs[k];
          const x2 = trussXs[k + 1];
          const y1 = b.abutY + Math.cos((Math.abs(x1) / b.halfSpan) * Math.PI * 0.5) * b.crownLift + 0.5;
          const y2 = trussTopY - 0.3;
          const dx = x2 - x1;
          const dy = y2 - y1;
          pushBox(
            steelBatch,
            b.cx, b.cz, b.cos, b.sin,
            (x1 + x2) * 0.5, (y1 + y2) * 0.5, side,
            Math.hypot(dx, dy), 0.38, 0.38,
            k % 2 === 0 ? Math.atan2(dy, dx) : -Math.atan2(dy, dx),
            0
          );
        }
      }
      for (let k = 0; k < trussXs.length - 1; k++) {
        const x1 = trussXs[k];
        const x2 = trussXs[k + 1];
        const dx = x2 - x1;
        const dz = b.deckWidth;
        const xLen = Math.hypot(dx, dz);
        const xAng = Math.atan2(dz, dx);
        for (const sgn of [-1, 1]) {
          pushBox(steelBatch, b.cx, b.cz, b.cos, b.sin, (x1 + x2) * 0.5, trussTopY, 0, xLen, 0.24, 0.26, 0, sgn * xAng);
        }
      }

      const parapetSegs = 9;
      const parapetStart = -b.halfSpan + 0.4;
      const parapetSpan = Math.max(4.0, b.halfSpan * 2 - 0.8);
      const pSegLen = parapetSpan / parapetSegs;
      const archAt = (lx: number) => b.abutY + Math.cos(Math.min(1, Math.abs(lx) / b.halfSpan) * Math.PI * 0.5) * b.crownLift;
      for (const side of [-1, 1]) {
        const lz = side * (halfW + 0.20);
        for (let si = 0; si < parapetSegs; si++) {
          const lx0 = parapetStart + si * pSegLen;
          const lx1 = lx0 + pSegLen;
          const lxMid = (lx0 + lx1) * 0.5;
          const y0 = archAt(lx0);
          const y1 = archAt(lx1);
          const segMinY = Math.min(y0, y1) - 0.15;
          const segMaxY = Math.max(y0, y1) + 2.35;
          const segCy = (segMinY + segMaxY) * 0.5;
          const segH = segMaxY - segMinY;
          const wx = b.cx + lxMid * b.cos + lz * b.sin;
          const wz = b.cz - lxMid * b.sin + lz * b.cos;
          this.destruction.addStaticCollider(`${b.id}_parapet_${side}_${si}`, wx, segCy, wz, pSegLen + 0.15, segH, 0.82, b.rotY);
        }
      }
    }

    uploadBatch(deckBatch, 'archipelago_bridges_asphalt_merged', asphaltDeckMat, false, 0);
    uploadBatch(concBatch, 'archipelago_bridges_concrete_merged', this.concreteMat, true, 0.20);
    uploadBatch(steelBatch, 'archipelago_bridges_steel_merged', this.darkMetalMat, true, 0.40);
  }

  /** Objective C: Citadel Crossing — Central Archipelago Crossroads Fortress Island */
  private buildCitadelC(): void {
    const obj = OBJECTIVES[2];
    this.buildWarTornCompound('c_citadel_north', obj.x - 16, obj.z + 18, 12.2, 6.2, 8.6, 0.25, true);
    this.buildWarTornCompound('c_citadel_south', obj.x + 18, obj.z - 16, 10.6, 5.2, 7.4, -0.45, false);
    this.addDestructibleWall('c_cover_w1', obj.x - 18, obj.z - 12, 6.8, 1.42, 0.95, 0.35, this.sandbagMat, 100);
    this.addDestructibleWall('c_cover_e1', obj.x + 16, obj.z + 16, 6.8, 1.42, 0.95, -0.42, this.sandbagMat, 100);
    this.addExplosiveBarrel('c_barrel_1', obj.x - 10, obj.z + 11);
    this.addExplosiveBarrel('c_barrel_2', obj.x + 12, obj.z - 9);
  }

  /** Sculpted Military Radar Command Outpost (Sloped Octagonal Bunker + Open Steel Lattice Tower + Curved Parabolic Dish!) */
  private buildRadarOutpostA(objIdx = 0): void {
    const obj = OBJECTIVES[objIdx] ?? OBJECTIVES[0];
    const bx = obj.x - 10;
    const bz = obj.z - 8;
    const baseY = this.terrain.getGroundHeightOnly(bx, bz);

    const bunkerRoot = new TransformNode('radar_bunker_root', this.scene);
    bunkerRoot.position.set(bx, baseY, bz);

    const concParts: Mesh[] = [];
    const steelParts: Mesh[] = [];

    // 1. Sloped octagonal reinforced concrete command bunker (deeply anchored foundation + angled blast walls + roof parapet!)
    const bunkerBody = MeshBuilder.CreateCylinder(
      'radar_bunker_oct',
      { diameterTop: 10.2, diameterBottom: 12.6, height: 5.4, tessellation: 8 },
      this.scene
    );
    bunkerBody.position.set(0, 1.55, 0);
    bunkerBody.rotation.y = Math.PI / 8;
    bunkerBody.parent = bunkerRoot;
    bunkerBody.material = this.concreteMat;
    concParts.push(bunkerBody);

    // Roof ring parapet & elevated equipment plinth
    const roofRing = MeshBuilder.CreateCylinder(
      'radar_bunker_parapet',
      { diameterTop: 10.5, diameterBottom: 10.6, height: 0.72, tessellation: 8 },
      this.scene
    );
    roofRing.position.set(0, 4.42, 0);
    roofRing.rotation.y = Math.PI / 8;
    roofRing.parent = bunkerRoot;
    roofRing.material = this.concreteMat;
    concParts.push(roofRing);

    const mastPedestal = MeshBuilder.CreateCylinder(
      'radar_pedestal',
      { diameterTop: 3.4, diameterBottom: 4.4, height: 1.0, tessellation: 8 },
      this.scene
    );
    mastPedestal.position.set(0, 5.15, 0);
    mastPedestal.parent = bunkerRoot;
    mastPedestal.material = this.concreteMat;
    concParts.push(mastPedestal);

    // Recessed armored steel blast door vestibule & protective concrete brow on front (+Z) face
    const doorFrame = MeshBuilder.CreateBox('radar_door_frame', { width: 3.4, height: 3.1, depth: 1.6 }, this.scene);
    doorFrame.position.set(0, 1.65, 5.3);
    doorFrame.parent = bunkerRoot;
    doorFrame.material = this.concreteMat;
    concParts.push(doorFrame);

    const doorBrow = MeshBuilder.CreateBox('radar_door_brow', { width: 3.8, height: 0.36, depth: 2.2 }, this.scene);
    doorBrow.position.set(0, 3.25, 5.65);
    doorBrow.parent = bunkerRoot;
    doorBrow.material = this.concreteMat;
    concParts.push(doorBrow);

    const blastDoor = MeshBuilder.CreateBox('radar_blast_door', { width: 2.1, height: 2.55, depth: 0.32 }, this.scene);
    blastDoor.position.set(0, 1.45, 6.02);
    blastDoor.parent = bunkerRoot;
    blastDoor.material = this.darkMetalMat;
    steelParts.push(blastDoor);

    // Armored observation slit & HVAC exhaust louvres on flanks
    for (const side of [-1, 1]) {
      const slitHood = MeshBuilder.CreateBox(`radar_slit_hood_${side}`, { width: 1.0, height: 0.32, depth: 3.4 }, this.scene);
      slitHood.position.set(side * 5.2, 3.15, 0);
      slitHood.parent = bunkerRoot;
      slitHood.material = this.concreteMat;
      concParts.push(slitHood);

      const slitDark = MeshBuilder.CreateBox(`radar_slit_dark_${side}`, { width: 0.38, height: 0.52, depth: 2.8 }, this.scene);
      slitDark.position.set(side * 5.15, 2.75, 0);
      slitDark.parent = bunkerRoot;
      slitDark.material = this.darkMetalMat;
      steelParts.push(slitDark);
    }

    // 2. Open 4-Legged Tapered Lattice Steel Radar Tower rising from y=5.5m to y=11.6m!
    const towerBaseY = 5.5;
    const towerTopY = 11.4;
    const towerH = towerTopY - towerBaseY;
    const rBot = 1.45;
    const rTop = 0.72;
    const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let ci = 0; ci < 4; ci++) {
      const [sx, sz] = corners[ci];
      const p0 = new Vector3(sx * rBot, towerBaseY, sz * rBot);
      const p1 = new Vector3(sx * rTop, towerTopY, sz * rTop);
      const leg = MeshBuilder.CreateCylinder(`radar_leg_${ci}`, { diameter: 0.18, height: Vector3.Distance(p0, p1), tessellation: 6 }, this.scene);
      leg.position.copyFrom(p0).addInPlace(p1).scaleInPlace(0.5);
      leg.lookAt(p1);
      leg.rotation.x += Math.PI * 0.5;
      leg.parent = bunkerRoot;
      leg.material = this.darkMetalMat;
      steelParts.push(leg);
    }
    // Horizontal collars & diagonal steel lattice cross-bracing on 3 tiers
    for (let tier = 0; tier < 3; tier++) {
      const t0 = tier / 3;
      const t1 = (tier + 1) / 3;
      const y0 = towerBaseY + t0 * towerH;
      const y1 = towerBaseY + t1 * towerH;
      const rad0 = rBot + (rTop - rBot) * t0;
      const rad1 = rBot + (rTop - rBot) * t1;
      for (let side = 0; side < 4; side++) {
        const [ax, az] = corners[side];
        const [bx2, bz2] = corners[(side + 1) % 4];
        const c00 = new Vector3(ax * rad0, y0, az * rad0);
        const c10 = new Vector3(bx2 * rad0, y0, bz2 * rad0);
        const c01 = new Vector3(ax * rad1, y1, az * rad1);
        const c11 = new Vector3(bx2 * rad1, y1, bz2 * rad1);

        // Top horizontal rung
        const rung = MeshBuilder.CreateBox(`radar_rung_${tier}_${side}`, { width: Vector3.Distance(c01, c11), height: 0.12, depth: 0.12 }, this.scene);
        rung.position.copyFrom(c01).addInPlace(c11).scaleInPlace(0.5);
        rung.rotation.y = Math.atan2(c11.x - c01.x, c11.z - c01.z) + Math.PI * 0.5;
        rung.parent = bunkerRoot;
        rung.material = this.darkMetalMat;
        steelParts.push(rung);

        // X-brace diagonals
        for (const [pa, pb] of [[c00, c11], [c10, c01]]) {
          const dLen = Vector3.Distance(pa, pb);
          const br = MeshBuilder.CreateCylinder(`radar_xb_${tier}_${side}_${pa === c00 ? 0 : 1}`, { diameter: 0.085, height: dLen, tessellation: 5 }, this.scene);
          br.position.copyFrom(pa).addInPlace(pb).scaleInPlace(0.5);
          br.lookAt(pb);
          br.rotation.x += Math.PI * 0.5;
          br.parent = bunkerRoot;
          br.material = this.darkMetalMat;
          steelParts.push(br);
        }
      }
    }
    // Top rotary turret collar & service walkway ring
    const topDeck = MeshBuilder.CreateCylinder('radar_top_deck', { diameter: 2.3, height: 0.24, tessellation: 12 }, this.scene);
    topDeck.position.set(0, towerTopY + 0.1, 0);
    topDeck.parent = bunkerRoot;
    topDeck.material = this.darkMetalMat;
    steelParts.push(topDeck);

    bunkerRoot.computeWorldMatrix(true);
    this.mergeStaticGroup(concParts, 'radar_bunker_conc_merged', true, true, 0.22);
    this.mergeStaticGroup(steelParts, 'radar_tower_steel_merged', true, true);
    bunkerRoot.dispose();
    this.destruction.addStaticCollider('radar_bunker_col', bx, baseY + 2.2, bz, 10.8, 4.8, 10.8);

    // 3. Rotating Curved Parabolic Military Surveillance Radar Dish + Rear Truss + Tripod Dipole Feed Horn!
    this.radarDishPivot = new TransformNode('radar_dish_pivot', this.scene);
    this.radarDishPivot.position.set(bx, baseY + towerTopY + 1.55, bz);

    const dishParts: Mesh[] = [];
    const dishSteelParts: Mesh[] = [];
    const dishMat = new PBRMaterial('radar_dish_composite_pbr', this.scene);
    dishMat.albedoTexture = this.assets.textures.steelDiff;
    dishMat.bumpTexture = this.assets.textures.steelNor;
    dishMat.bumpTexture.level = 0.42;
    dishMat.albedoColor = new Color3(0.68, 0.72, 0.75);
    dishMat.metallic = 0.28;
    dishMat.roughness = 0.56;
    dishMat.maxSimultaneousLights = 2;

    // 7-segment concave parabolic arc dish (curls forward smoothly to focus radar waves!)
    const segs = 7;
    const totalW = 8.4;
    const segW = totalW / segs;
    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs - 0.5; // -0.5 .. +0.5
      const xPos = t * totalW;
      const zCurve = t * t * 3.4; // Concave parabola opening toward +Z!
      const yawAng = -Math.atan(t * 6.8 / totalW);
      const panel = MeshBuilder.CreateBox(`radar_dish_seg_${i}`, { width: segW + 0.08, height: 2.75, depth: 0.16 }, this.scene);
      panel.position.set(xPos, 0.2, zCurve - 0.55);
      panel.rotation.y = yawAng;
      panel.rotation.x = -0.10;
      panel.material = dishMat;
      dishParts.push(panel);
    }
    const mergedDish = Mesh.MergeMeshes(dishParts, true, true, undefined, false, false);
    if (mergedDish) {
      mergedDish.name = 'radar_parabolic_dish';
      mergedDish.material = dishMat;
      mergedDish.parent = this.radarDishPivot;
      mergedDish.receiveShadows = true;
      mergedDish.isPickable = false;
      this.shadowCasters.push(mergedDish);
    }

    // Rear rotary motor housing, support yoke, 3 tripod struts & forward Dipole Feed Horn!
    const motorBox = MeshBuilder.CreateBox('radar_motor_box', { width: 1.5, height: 1.25, depth: 1.4 }, this.scene);
    motorBox.position.set(0, -0.55, -0.85);
    dishSteelParts.push(motorBox);
    const backSpine = MeshBuilder.CreateBox('radar_back_spine', { width: 7.4, height: 0.28, depth: 0.28 }, this.scene);
    backSpine.position.set(0, 0.2, -0.78);
    dishSteelParts.push(backSpine);
    const feedPos = new Vector3(0, 0.42, 2.35);
    const tripodAnchors = [new Vector3(-2.1, -0.45, -0.25), new Vector3(2.1, -0.45, -0.25), new Vector3(0, 1.35, -0.35)];
    for (let ti = 0; ti < tripodAnchors.length; ti++) {
      const a = tripodAnchors[ti];
      const strut = MeshBuilder.CreateCylinder(`radar_feed_strut_${ti}`, { diameter: 0.09, height: Vector3.Distance(a, feedPos), tessellation: 6 }, this.scene);
      strut.position.copyFrom(a).addInPlace(feedPos).scaleInPlace(0.5);
      strut.lookAt(feedPos);
      strut.rotation.x += Math.PI * 0.5;
      dishSteelParts.push(strut);
    }
    const feedHorn = MeshBuilder.CreateCylinder('radar_feed_horn', { diameterTop: 0.46, diameterBottom: 0.22, height: 0.65, tessellation: 10 }, this.scene);
    feedHorn.position.copyFrom(feedPos);
    feedHorn.rotation.x = Math.PI * 0.5;
    dishSteelParts.push(feedHorn);
    const beaconPole = MeshBuilder.CreateCylinder('radar_beacon_pole', { diameter: 0.08, height: 1.85, tessellation: 6 }, this.scene);
    beaconPole.position.set(0, 2.35, -0.55);
    dishSteelParts.push(beaconPole);

    for (const dp of dishSteelParts) dp.material = this.darkMetalMat;
    const mergedDishFrame = Mesh.MergeMeshes(dishSteelParts, true, true, undefined, false, false);
    if (mergedDishFrame) {
      mergedDishFrame.name = 'radar_dish_frame';
      mergedDishFrame.material = this.darkMetalMat;
      mergedDishFrame.parent = this.radarDishPivot;
      mergedDishFrame.isPickable = false;
    }

    // Blinking red aviation obstruction warning beacon atop the radar mast
    const beaconMat = new StandardMaterial('radar_beacon_red_mat', this.scene);
    beaconMat.emissiveColor = new Color3(2.2, 0.14, 0.08);
    beaconMat.diffuseColor = Color3.Black();
    beaconMat.disableLighting = true;
    this.radarBeaconMat = beaconMat;
    const beacon = MeshBuilder.CreateSphere('radar_aviation_beacon', { diameter: 0.42, segments: 8 }, this.scene);
    beacon.position.set(0, 3.35, -0.55);
    beacon.material = beaconMat;
    beacon.parent = this.radarDishPivot;
    beacon.isPickable = false;

    this.placeGLBStructure('truck', 'radar_supply_truck', obj.x + 12, obj.z - 10, 3.0, 0.85, true);
    this.addDestructibleWall('a_wall_1', obj.x + 9, obj.z + 8, 7.5, 2.2, 0.8, 0.35, this.brickMat, 110);
    this.addDestructibleWall('a_wall_2', obj.x - 8, obj.z + 11, 6.5, 1.4, 0.9, -0.2, this.sandbagMat, 85);
    this.addExplosiveBarrel('a_barrel_1', obj.x + 7, obj.z + 6);
    this.addExplosiveBarrel('a_barrel_2', obj.x + 8.1, obj.z + 6.4);
  }

  /**
   * Builds a gritty war-torn Eastern European Battlefield concrete & brick compound building
   * (with concrete foundation plinth, vertical corner pilasters, 3D framed architectural windows
   * with lintels/sills/jambs/mullions, recessed doorway, roof parapet & rooftop HVAC/antenna)
   * using 100% Poly Haven 1K PBR concrete/brick/steel maps — merged into 4 static draw calls!
   */
  private buildWarTornCompound(
    name: string,
    x: number,
    z: number,
    w: number,
    h: number,
    d: number,
    rotY: number,
    useBrick: boolean
  ): void {
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    const yC = this.terrain.getGroundHeightOnly(x, z);
    let minCornerY = yC;
    for (const sx of [-0.5, 0.5]) {
      for (const sz of [-0.5, 0.5]) {
        const cx = x + sx * w * cosR + sz * d * sinR;
        const cz = z - sx * w * sinR + sz * d * cosR;
        const cy = this.terrain.getGroundHeightOnly(cx, cz);
        if (cy < minCornerY) minCornerY = cy;
      }
    }
    const baseY = yC;
    const rootY = baseY - 0.55;
    const masonryBatch = useBrick ? this.compoundBrickBatch : this.compoundConcBatch;
    const trimBatch = this.compoundTrimBatch;
    const darkBatch = this.compoundDarkBatch;

    const addBox = (
      batch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] },
      lx: number,
      ly: number,
      lz: number,
      bw: number,
      bh: number,
      bd: number,
      rx = 0,
      ry = 0,
      rz = 0
    ) => this.pushBatchBox(batch, x, rootY, z, cosR, sinR, lx, ly, lz, bw, bh, bd, rz, ry, rx);

    const addCyl = (
      batch: { pos: number[]; norm: number[]; uv: number[]; idx: number[] },
      lx: number,
      ly: number,
      lz: number,
      diameter: number,
      ch: number,
      tess: number
    ) => this.pushBatchCylinder(batch, x, rootY, z, cosR, sinR, lx, ly, lz, diameter, ch, tess);

    // Main monolithic wall structure + deep concrete foundation plinth
    addBox(masonryBatch, 0, h * 0.5, 0, w, h, d);
    const dropDepth = Math.max(1.6, baseY - minCornerY + 1.8);
    addBox(trimBatch, 0, 1.1 - (dropDepth + 1.1) * 0.5, 0, w + 0.42, dropDepth + 1.1, d + 0.42);

    // Corner pilasters, roof cornice, optional mid-floor stringcourse band
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addBox(trimBatch, sx * (w * 0.5 - 0.08), h * 0.5 + 0.1, sz * (d * 0.5 - 0.08), 0.52, h + 0.3, 0.52);
      }
    }
    addBox(trimBatch, 0, h + 0.15, 0, w + 0.55, 0.55, d + 0.55);
    if (h > 6.5) {
      addBox(trimBatch, 0, 4.15, 0, w + 0.32, 0.32, d + 0.32);
    }

    // Stepped & battle-notched roof parapet walls
    for (const side of [-1, 1]) {
      const segW = w * 0.37;
      for (const sx of [-1, 1]) {
        const pH = sx === side ? 1.15 : 0.78;
        addBox(trimBatch, sx * (w * 0.5 - segW * 0.5 + 0.12), h + 0.42 + pH * 0.5, side * (d * 0.5 - 0.15), segW, pH, 0.42);
      }
      addBox(trimBatch, side * (w * 0.5 - 0.15), h + (side === 1 ? 0.90 : 0.76), 0, 0.42, side === 1 ? 1.05 : 0.76, d * 0.84);
    }

    // Framed 3D window bays, recessed doorway canopy, lintels, sills, jambs, mullions & soot streaks
    const floors = h > 6.5 ? 2 : 1;
    const colsX = Math.max(2, Math.floor(w / 3.4));
    for (let fl = 0; fl < floors; fl++) {
      const wy = 2.55 + fl * 3.3;
      if (wy > h - 1.2) continue;
      for (let c = 0; c < colsX; c++) {
        const wx = -w * 0.5 + ((c + 0.5) / colsX) * w;
        for (const side of [-1, 1]) {
          if (fl === 0 && side === 1 && c === Math.floor(colsX / 2)) {
            addBox(darkBatch, wx, 1.85, side * (d * 0.5 + 0.01), 1.55, 2.55, 0.24);
            addBox(trimBatch, wx, 3.22, side * (d * 0.5 + 0.35), 2.15, 0.24, 0.95);
            continue;
          }
          const zFace = side * (d * 0.5 + 0.02);
          addBox(darkBatch, wx, wy, zFace, 1.38, 1.72, 0.14);
          addBox(trimBatch, wx, wy + 0.94, side * (d * 0.5 + 0.08), 1.72, 0.22, 0.28);
          addBox(trimBatch, wx, wy - 0.94, side * (d * 0.5 + 0.11), 1.76, 0.22, 0.36);
          for (const jSide of [-1, 1]) {
            addBox(trimBatch, wx + jSide * 0.72, wy, side * (d * 0.5 + 0.07), 0.16, 1.72, 0.24);
          }
          addBox(trimBatch, wx, wy, side * (d * 0.5 + 0.07), 0.09, 1.72, 0.20);
          if ((fl + c + (side > 0 ? 1 : 0)) % 3 === 0 && wy + 1.42 < h - 0.35) {
            addBox(darkBatch, wx, wy + 1.34, side * (d * 0.5 + 0.015), 1.18, 0.58, 0.04);
          }
        }
      }
      for (const side of [-1, 1]) {
        addBox(darkBatch, side * (w * 0.5 + 0.02), wy, 0, 0.14, 1.72, 1.44);
        addBox(trimBatch, side * (w * 0.5 + 0.08), wy + 0.94, 0, 0.28, 0.22, 1.76);
        addBox(trimBatch, side * (w * 0.5 + 0.11), wy - 0.94, 0, 0.34, 0.22, 1.78);
      }
    }

    // Rooftop penthouse, HVAC unit, exhaust stack & comms mast
    addBox(trimBatch, -w * 0.18, h + 1.25, -d * 0.12, 2.8, 2.1, 2.4);
    addBox(darkBatch, w * 0.20, h + 0.95, d * 0.14, 2.2, 1.35, 1.8);
    addCyl(darkBatch, w * 0.26, h + 1.85, -d * 0.20, 0.42, 2.4, 8);
    addCyl(darkBatch, -w * 0.25, h + 2.6, d * 0.2, 0.12, 4.8, 6);

    // Exterior concrete rubble chunks grounded to actual terrain height
    for (let rb = 0; rb < 3; rb++) {
      const lx = (rb - 1) * (w * 0.34);
      const lz = (rb % 2 === 0 ? 1 : -1) * (d * 0.5 + 0.55);
      const wx = x + lx * cosR + lz * sinR;
      const wz = z - lx * sinR + lz * cosR;
      const groundY = this.terrain.getHeightAt(wx, wz);
      addBox(
        trimBatch,
        lx,
        groundY - baseY + 0.14,
        lz,
        0.95 + rb * 0.22,
        0.55 + (rb % 2) * 0.24,
        0.85,
        0.10 * rb,
        0.55 * rb,
        -0.08 * rb
      );
    }

    this.destruction.addStaticCollider(`${name}_col`, x, baseY + h * 0.5, z, w + 0.15, h + 1.4, d + 0.15, rotY);
  }

  /** Flushes all batched war-torn compounds into 4 static GPU draw calls with zero intermediate mesh churn. */
  private flushBatchedCompounds(): void {
    this.uploadGeoBatch(this.compoundBrickBatch, 'world_compounds_brick', this.brickMat, true, true, 0.22, true);
    this.uploadGeoBatch(this.compoundConcBatch, 'world_compounds_concrete', this.concreteMat, true, true, 0.22, true);
    this.uploadGeoBatch(this.compoundTrimBatch, 'world_compounds_trim', this.concreteMat, false, true, 0.25, true);
    this.uploadGeoBatch(this.compoundDarkBatch, 'world_compounds_dark', this.winDarkMat, false, false, 0, true);
    this.clearGeoBatch(this.compoundBrickBatch);
    this.clearGeoBatch(this.compoundConcBatch);
    this.clearGeoBatch(this.compoundTrimBatch);
    this.clearGeoBatch(this.compoundDarkBatch);
  }

  /** Objective B: Ruined Village Plaza (Authentic War-Torn Concrete/Brick Battlefield Compound + Destructible Walls!) */
  private buildRuinedPlazaB(): void {
    const obj = OBJECTIVES[1];
    this.buildWarTornCompound('plaza_barracks_n', obj.x - 16, obj.z + 17, 13.5, 8.6, 8.8, 0.15, true);
    this.buildWarTornCompound('plaza_depot_e', obj.x + 19, obj.z + 11, 11.2, 7.6, 8.2, -1.42, false);
    this.buildWarTornCompound('plaza_outpost_w', obj.x - 20, obj.z - 12, 9.5, 4.8, 7.4, 1.55, false);
    this.buildWarTornCompound('plaza_checkpoint_s', obj.x + 15, obj.z - 18, 12.0, 8.2, 8.0, 3.05, true);

    this.addDestructibleWall('b_wall_1', obj.x - 6, obj.z + 6, 7.5, 2.8, 0.65, 0.1, this.brickMat, 115);
    this.addDestructibleWall('b_wall_2', obj.x + 7, obj.z + 5, 7.0, 2.8, 0.65, -0.25, this.brickMat, 115);
    this.addDestructibleWall('b_wall_3', obj.x - 5, obj.z - 8, 6.8, 2.4, 0.65, 0.2, this.brickMat, 105);
    this.addDestructibleWall('b_wall_4', obj.x + 8, obj.z - 7, 6.2, 1.35, 0.9, -0.1, this.sandbagMat, 90);
    this.addExplosiveBarrel('b_barrel_1', obj.x - 3, obj.z + 4);
    this.addExplosiveBarrel('b_barrel_2', obj.x + 6, obj.z - 5);
  }

  /** Objective D: Merged Corrugated Airfield Hangar (Grounded Foundations!), Runway & Parked Strike Fighter */
  private buildAirfieldD(): void {
    const obj = OBJECTIVES[3];
    const dRot = ACTIVE_MAP.dAirfieldRot;
    const baseY = this.terrain.getGroundHeightOnly(obj.x, obj.z);

    const runway = MeshBuilder.CreateGround('airfield_runway', { width: 20, height: 112 }, this.scene);
    runway.position.set(obj.x + 12, baseY + 0.08, obj.z - 4);
    runway.rotation.y = dRot;
    if (!this.runwayMat) {
      const rwTex = new DynamicTexture('runway_tex', { width: 512, height: 1024 }, this.scene, true);
      const ctx = getCanvas2DContext(rwTex);
      // Weathered sun-faded charcoal-grey military asphalt base (kills MS-Paint navy rectangle!)
      ctx.fillStyle = '#3c4044';
      ctx.fillRect(0, 0, 512, 1024);

      let rSeed = 77311;
      const rRnd = () => {
        rSeed = (rSeed * 1664525 + 1013904223) >>> 0;
        return rSeed / 4294967296;
      };
      // Subtle dusty gravel apron border feathering along runway edges
      const edgeL = ctx.createLinearGradient(0, 0, 28, 0);
      edgeL.addColorStop(0, 'rgba(94, 88, 76, 0.72)');
      edgeL.addColorStop(1, 'rgba(94, 88, 76, 0)');
      ctx.fillStyle = edgeL;
      ctx.fillRect(0, 0, 28, 1024);
      const edgeR = ctx.createLinearGradient(512, 0, 484, 0);
      edgeR.addColorStop(0, 'rgba(94, 88, 76, 0.72)');
      edgeR.addColorStop(1, 'rgba(94, 88, 76, 0)');
      ctx.fillStyle = edgeR;
      ctx.fillRect(484, 0, 28, 1024);

      // Asphalt aggregate grit & tonal concrete paving slab joints
      for (let i = 0; i < 4200; i++) {
        const v = 44 + Math.floor(rRnd() * 34);
        ctx.fillStyle = `rgb(${v},${v + 1},${v + 2})`;
        ctx.fillRect(rRnd() * 512, rRnd() * 1024, 2 + rRnd() * 5, 2 + rRnd() * 6);
      }
      ctx.strokeStyle = 'rgba(22, 24, 26, 0.42)';
      ctx.lineWidth = 2;
      for (let y = 64; y < 1024; y += 64) {
        ctx.beginPath(); ctx.moveTo(14, y); ctx.lineTo(498, y); ctx.stroke();
      }
      for (let x = 128; x < 512; x += 128) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 1024); ctx.stroke();
      }
      // Weathered tar-sealed surface cracks
      ctx.strokeStyle = 'rgba(16, 18, 20, 0.55)';
      ctx.lineWidth = 1.6;
      for (let c = 0; c < 28; c++) {
        let cx = 40 + rRnd() * 432;
        let cy = 30 + rRnd() * 960;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        for (let s = 0; s < 5; s++) {
          cx += (rRnd() - 0.5) * 34;
          cy += (rRnd() - 0.5) * 42;
          ctx.lineTo(cx, cy);
        }
        ctx.stroke();
      }

      // Faded chipped NATO runway markings: edge stripes, centerline dashes, piano-key thresholds, aiming blocks & 09/27 stencils
      ctx.fillStyle = 'rgba(208, 206, 198, 0.82)';
      ctx.fillRect(32, 0, 10, 1024);
      ctx.fillRect(470, 0, 10, 1024);
      for (let y = 138; y < 884; y += 84) ctx.fillRect(249, y, 14, 46);
      for (let x = 68; x <= 418; x += 42) {
        if (Math.abs(x - 243) < 28) continue;
        ctx.fillRect(x, 22, 22, 68);
        ctx.fillRect(x, 934, 22, 68);
      }
      // Aiming-point touchdown blocks
      ctx.fillRect(128, 210, 44, 72);
      ctx.fillRect(340, 210, 44, 72);
      ctx.fillRect(128, 742, 44, 72);
      ctx.fillRect(340, 742, 44, 72);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 54px "Arial Narrow", sans-serif';
      // North threshold (y=134 -> +Z): rotated 180 deg so pilots approaching from north read "27" right-side-up!
      ctx.save();
      ctx.translate(256, 134);
      ctx.rotate(Math.PI);
      ctx.fillText('27', 0, 0);
      ctx.restore();
      // South threshold (y=890 -> -Z): upright so pilots approaching from south looking +Z read "09" right-side-up!
      ctx.fillText('09', 256, 890);

      // Heavy dark rubber touchdown tire skid marks in BOTH landing zones (instant photorealism!)
      for (const tzY of [235, 765]) {
        for (let k = 0; k < 55; k++) {
          const sx = 256 + (rRnd() - 0.5) * 165;
          const sy = tzY + (rRnd() - 0.5) * 135;
          const sh = 50 + rRnd() * 110;
          const g = ctx.createLinearGradient(sx, sy - sh * 0.5, sx, sy + sh * 0.5);
          g.addColorStop(0, 'rgba(18, 19, 21, 0)');
          g.addColorStop(0.5, `rgba(18, 19, 21, ${(0.12 + rRnd() * 0.22).toFixed(2)})`);
          g.addColorStop(1, 'rgba(18, 19, 21, 0)');
          ctx.fillStyle = g;
          ctx.fillRect(sx, sy - sh * 0.5, 4 + rRnd() * 10, sh);
        }
      }
      // Fine wear speckles breaking up fresh paint lines
      for (let i = 0; i < 650; i++) {
        ctx.fillStyle = 'rgba(60, 64, 68, 0.45)';
        ctx.fillRect(rRnd() * 512, rRnd() * 1024, 3 + rRnd() * 6, 3 + rRnd() * 5);
      }

      rwTex.update();
      const rwMat = new PBRMaterial('runway_mat', this.scene);
      rwMat.albedoTexture = rwTex;
      rwMat.bumpTexture = this.assets.textures.asphaltNor;
      rwMat.bumpTexture.level = 0.62;
      rwMat.metallic = 0.04;
      rwMat.roughness = 0.88;
      rwMat.specularIntensity = 0.16;
      this.runwayMat = rwMat;
      this.persistentSharedMats.add(rwMat);
      this.persistentSharedTexs.add(rwTex);
    }
    runway.material = this.runwayMat;
    runway.receiveShadows = true;
    runway.freezeWorldMatrix();

    // Corrugated steel panel texture for Airfield Hangar (cached persistently across map switches!)
    if (!this.hangarMat) {
      const corrTex = new DynamicTexture('hangar_corrugated', 256, this.scene, false);
      const cctx = corrTex.getContext();
      for (let x = 0; x < 256; x += 8) {
        cctx.fillStyle = x % 16 === 0 ? '#485057' : '#353c42';
        cctx.fillRect(x, 0, 8, 256);
      }
      cctx.fillStyle = 'rgba(20, 24, 28, 0.42)';
      for (let y = 0; y < 256; y += 64) cctx.fillRect(0, y, 256, 3);
      corrTex.update();
      corrTex.wrapU = Texture.WRAP_ADDRESSMODE;
      corrTex.wrapV = Texture.WRAP_ADDRESSMODE;
      corrTex.uScale = 5;
      corrTex.vScale = 3;

      const hm = new PBRMaterial('hangar_steel_pbr', this.scene);
      hm.albedoTexture = corrTex;
      hm.bumpTexture = this.assets.textures.steelNor;
      hm.bumpTexture.level = 0.45;
      hm.metallic = 0.34;
      hm.roughness = 0.64;
      hm.specularIntensity = 0.45;
      hm.emissiveColor = new Color3(0.025, 0.020, 0.014);
      hm.backFaceCulling = false;
      this.hangarMat = hm;
      this.persistentSharedMats.add(hm);
      this.persistentSharedTexs.add(corrTex);
    }
    const hangarMat = this.hangarMat;

    const hangarRoot = new TransformNode('airfield_hangar', this.scene);
    hangarRoot.position.set(obj.x - 16, baseY, obj.z - 6);
    hangarRoot.rotation.y = dRot;

    const shellParts: Mesh[] = [];
    const ribParts: Mesh[] = [];
    const padParts: Mesh[] = [];

    // Grounded concrete hangar apron pad + taxiway connector slab linking Hangar D cleanly to the runway!
    const pad = MeshBuilder.CreateBox('hangar_pad', { width: 23, height: 2.2, depth: 26 }, this.scene);
    pad.position.set(0, -1.02, 0);
    pad.parent = hangarRoot;
    pad.material = this.concreteMat;
    padParts.push(pad);

    const taxiApron = MeshBuilder.CreateBox('hangar_taxi_apron', { width: 10.5, height: 2.0, depth: 18 }, this.scene);
    taxiApron.position.set(14.5, -0.98, 4.2);
    taxiApron.parent = hangarRoot;
    taxiApron.material = this.concreteMat;
    padParts.push(taxiApron);

    for (const side of [-1, 1]) {
      const hWall = MeshBuilder.CreateBox(`hangar_wall_${side}`, { width: 1.1, height: 9.0, depth: 24.4 }, this.scene);
      hWall.position.set(side * 10, 3.0, 0);
      hWall.parent = hangarRoot;
      hWall.material = hangarMat;
      shellParts.push(hWall);
      const wx = obj.x - 16 + side * 10 * Math.cos(dRot);
      const wz = obj.z - 6 - side * 10 * Math.sin(dRot);
      // Exact rotated OBB matching the hangar side wall (drive & walk right through the hangar interior!)
      this.destruction.addStaticCollider(`hangar_wcol_${side}`, wx, baseY + 3.75, wz, 1.35, 8.2, 24.4, dRot);
    }
    const roof = MeshBuilder.CreateCylinder(
      'hangar_roof',
      { diameter: 21.4, height: 24.4, tessellation: 20, arc: 0.5, cap: Mesh.NO_CAP },
      this.scene
    );
    roof.position.set(0, 7.35, 0);
    roof.rotation.x = Math.PI * 0.5;
    roof.parent = hangarRoot;
    roof.material = hangarMat;
    shellParts.push(roof);

    for (const rz of [-11.6, -5.8, 0, 5.8, 11.6]) {
      const rib = MeshBuilder.CreateCylinder(
        `hangar_rib_${rz}`,
        { diameter: 22.0, height: 0.55, tessellation: 20, arc: 0.5, cap: Mesh.NO_CAP },
        this.scene
      );
      rib.position.set(0, 7.35, rz);
      rib.rotation.x = Math.PI * 0.5;
      rib.parent = hangarRoot;
      rib.material = this.darkMetalMat;
      ribParts.push(rib);

      // Interior structural steel tie-beam & knee braces inside hangar arch
      const tie = MeshBuilder.CreateBox(`hangar_tie_${rz}`, { width: 19.2, height: 0.32, depth: 0.34 }, this.scene);
      tie.position.set(0, 7.35, rz);
      tie.parent = hangarRoot;
      tie.material = this.darkMetalMat;
      ribParts.push(tie);
    }

    // Warm glowing sodium high-bay lamps suspended along hangar interior ceiling ridge (facing DOWN!)
    if (!this.hangarLampMat) {
      const lm = new StandardMaterial('hangar_sodium_lamp_mat', this.scene);
      lm.emissiveColor = new Color3(2.15, 1.48, 0.62);
      lm.diffuseColor = Color3.Black();
      lm.disableLighting = true;
      lm.backFaceCulling = false;
      this.hangarLampMat = lm;
      this.persistentSharedMats.add(lm);
    }
    const lampMat = this.hangarLampMat;

    // Soft warm amber light pools projected on the concrete floor directly beneath each sodium high-bay lamp
    if (!this.hangarPoolMat) {
      const glowTex = new DynamicTexture('hangar_lamp_pool_tex', 128, this.scene, false);
      const gctx = getCanvas2DContext(glowTex);
      gctx.clearRect(0, 0, 128, 128);
      const radG = gctx.createRadialGradient(64, 64, 4, 64, 64, 62);
      radG.addColorStop(0, 'rgba(255, 198, 108, 0.34)');
      radG.addColorStop(0.52, 'rgba(255, 174, 82, 0.14)');
      radG.addColorStop(1, 'rgba(255, 152, 64, 0)');
      gctx.fillStyle = radG;
      gctx.fillRect(0, 0, 128, 128);
      glowTex.hasAlpha = true;
      glowTex.update();

      const pm = new StandardMaterial('hangar_lamp_pool_mat', this.scene);
      pm.emissiveTexture = glowTex;
      pm.opacityTexture = glowTex;
      pm.diffuseColor = Color3.Black();
      pm.disableLighting = true;
      pm.backFaceCulling = false;
      pm.needDepthPrePass = false;
      pm.alphaMode = 2; // ALPHA_ADD
      this.hangarPoolMat = pm;
      this.persistentSharedMats.add(pm);
      this.persistentSharedTexs.add(glowTex);
    }
    const poolMat = this.hangarPoolMat;

    const lampParts: Mesh[] = [];
    const poolParts: Mesh[] = [];
    for (const lz of [-8.0, 0, 8.0]) {
      for (const lx of [-4.2, 4.2]) {
        const shade = MeshBuilder.CreateCylinder(`hangar_lshade_${lx}_${lz}`, { diameterTop: 0.45, diameterBottom: 1.05, height: 0.42, tessellation: 8 }, this.scene);
        shade.position.set(lx, 7.15, lz);
        shade.parent = hangarRoot;
        shade.material = this.darkMetalMat;
        ribParts.push(shade);

        const bulb = MeshBuilder.CreateDisc(`hangar_lbulb_${lx}_${lz}`, { radius: 0.48, tessellation: 10 }, this.scene);
        bulb.position.set(lx, 6.91, lz);
        bulb.rotation.x = -Math.PI * 0.5;
        bulb.parent = hangarRoot;
        bulb.material = lampMat;
        lampParts.push(bulb);

        const pool = MeshBuilder.CreateDisc(`hangar_lpool_${lx}_${lz}`, { radius: 4.1, tessellation: 12 }, this.scene);
        pool.position.set(lx, 0.10, lz);
        pool.rotation.x = Math.PI * 0.5;
        pool.parent = hangarRoot;
        pool.material = poolMat;
        poolParts.push(pool);
      }
    }
    // Interior maintenance workbenches with overhanging top slabs & stacked supply crates (clear drive-through lane!)
    for (const [cx, cz, cw, ch, cd] of [
      [-8.3, -8.5, 1.6, 1.0, 3.8],
      [-8.3, 4.5, 1.5, 1.25, 2.6],
      [8.3, -6.0, 1.6, 1.05, 3.4],
      [8.2, 7.2, 1.7, 1.3, 2.4],
    ]) {
      const rack = MeshBuilder.CreateBox(`hangar_bench_${cx}_${cz}`, { width: cw, height: ch, depth: cd }, this.scene);
      rack.position.set(cx, ch * 0.5 + 0.06, cz);
      rack.parent = hangarRoot;
      rack.material = this.darkMetalMat;
      ribParts.push(rack);

      const top = MeshBuilder.CreateBox(`hangar_bench_top_${cx}_${cz}`, { width: cw + 0.18, height: 0.12, depth: cd + 0.18 }, this.scene);
      top.position.set(cx, ch + 0.12, cz);
      top.parent = hangarRoot;
      top.material = this.darkMetalMat;
      ribParts.push(top);

      const chest = MeshBuilder.CreateBox(`hangar_chest_${cx}_${cz}`, { width: cw * 0.62, height: 0.52, depth: cd * 0.36 }, this.scene);
      chest.position.set(cx, ch + 0.44, cz - cd * 0.22);
      chest.parent = hangarRoot;
      chest.material = this.darkMetalMat;
      ribParts.push(chest);
    }

    // Feathered irregular dark aviation oil/grease stains on concrete hangar floor (zero flat geometric circles!)
    if (!this.hangarOilMat) {
      const oilTex = new DynamicTexture('hangar_oil_tex', 128, this.scene, false);
      const octx = getCanvas2DContext(oilTex);
      octx.clearRect(0, 0, 128, 128);
      let oSeed = 19381;
      const oRnd = () => {
        oSeed = (oSeed * 1664525 + 1013904223) >>> 0;
        return oSeed / 4294967296;
      };
      for (let b = 0; b < 14; b++) {
        const bx = 64 + (oRnd() - 0.5) * 34;
        const by = 64 + (oRnd() - 0.5) * 34;
        const br = 12 + oRnd() * 24;
        const og = octx.createRadialGradient(bx, by, 2, bx, by, br);
        og.addColorStop(0, `rgba(14, 15, 16, ${(0.24 + oRnd() * 0.22).toFixed(2)})`);
        og.addColorStop(0.58, `rgba(22, 23, 24, ${(0.12 + oRnd() * 0.10).toFixed(2)})`);
        og.addColorStop(1, 'rgba(22, 23, 24, 0)');
        octx.fillStyle = og;
        octx.beginPath();
        octx.arc(bx, by, br, 0, Math.PI * 2);
        octx.fill();
      }
      oilTex.hasAlpha = true;
      oilTex.update();

      const om = new PBRMaterial('hangar_oil_stain_mat', this.scene);
      om.albedoTexture = oilTex;
      om.useAlphaFromAlbedoTexture = true;
      om.transparencyMode = PBRMaterial.MATERIAL_ALPHABLEND;
      om.metallic = 0.04;
      om.roughness = 0.58;
      om.specularIntensity = 0.18;
      om.maxSimultaneousLights = 2;
      this.hangarOilMat = om;
      this.persistentSharedMats.add(om);
      this.persistentSharedTexs.add(oilTex);
    }
    const oilMat = this.hangarOilMat;
    const oilParts: Mesh[] = [];
    for (const [ox, oz, rad, rot] of [
      [-1.5, -2.8, 2.8, 0.4],
      [2.2, 4.6, 2.3, 1.9],
      [-0.4, 9.2, 2.5, 3.1],
    ]) {
      const oil = MeshBuilder.CreateDisc(`hangar_oil_${ox}_${oz}`, { radius: rad, tessellation: 12 }, this.scene);
      oil.position.set(ox, 0.115, oz);
      oil.rotation.x = Math.PI * 0.5;
      oil.rotation.z = rot;
      oil.parent = hangarRoot;
      oil.material = oilMat;
      oilParts.push(oil);
    }

    hangarRoot.computeWorldMatrix(true);
    this.mergeStaticGroup(padParts, 'airfield_hangar_pad_merged', false, true);
    this.mergeStaticGroup(shellParts, 'airfield_hangar_shell_merged', true, true);
    this.mergeStaticGroup(ribParts, 'airfield_hangar_ribs_merged', false, false);
    this.mergeStaticGroup(lampParts, 'airfield_hangar_lamps_merged', false, false);
    this.mergeStaticGroup(poolParts, 'airfield_hangar_lamp_pools_merged', false, false);
    this.mergeStaticGroup(oilParts, 'airfield_hangar_oil_merged', false, false);
    hangarRoot.dispose();

    // Live flyable F-15E Strike Eagle is spawned directly on Airfield D runway by VehicleSystem!
    this.placeGLBStructure('truck', 'airfield_fuel_truck', obj.x - 6, obj.z + 18, 3.2, -0.5, true);

    this.addDestructibleWall('d_cover_1', obj.x - 6, obj.z + 24, 7.0, 1.45, 0.9, 0.28, this.sandbagMat, 95);
    this.addExplosiveBarrel('d_barrel_1', obj.x - 13, obj.z + 12);
    this.addExplosiveBarrel('d_barrel_2', obj.x - 11.8, obj.z + 12.3);
  }

  /** Objective E: Comm Tower Ridge + Signature 45m Levolution Tower */
  private buildCommTowerE(): void {
    this.destruction.buildLevolutionTower(LEVOLUTION_TOWER_POS.x, LEVOLUTION_TOWER_POS.z, this.shadowCasters);

    const ex = LEVOLUTION_TOWER_POS.x;
    const ez = LEVOLUTION_TOWER_POS.z;
    // Stage explosive fuel barrels beside the flanking bunkers (outside blast radius of the tower legs!)
    this.addExplosiveBarrel('e_tower_barrel_1', ex - 10.5, ez - 8.2);
    this.addExplosiveBarrel('e_tower_barrel_2', ex + 10.2, ez - 8.8);
    // Authentic heavy burlap sandbag fortifications flanking Comm Tower E (zero raw untextured grey slabs!)
    this.addDestructibleWall('e_bunker_1', ex - 12, ez - 9, 6.8, 1.45, 0.95, 0.65, this.sandbagMat, 110);
    this.addDestructibleWall('e_bunker_2', ex + 11, ez - 10, 7.0, 1.50, 0.95, -0.5, this.sandbagMat, 110);
    this.buildWarTornCompound('e_comm_shack', ex + 15, ez + 12, 8.6, 4.6, 6.8, -0.7, false);
  }

  private buildIronArchipelagoSectors(): void {
    this.buildRadarOutpostA(0);
    this.buildRuinedPlazaB();
    this.buildCitadelC();
    this.buildCommTowerE();
    this.buildNavalDrydockF();
    this.buildCoastalBatteryG();
  }

  private buildFrostbiteSectors(): void {
    this.buildArcticPolarStationA();
    this.buildRadarOutpostA(1);
    this.buildArcticGeothermalPlantC();
    this.buildArcticSubmarinePenE();
    this.buildArcticCryoLabF();
    this.buildArcticLighthouseG();
  }

  private buildCrimsonSectors(): void {
    this.buildDesertSolarArrayA();
    this.buildDesertHydroDamB();
    this.buildDesertRefineryC();
    this.buildDesertOasisVillageE();
    this.buildDesertPipelineYardF();
    this.buildDesertQuarryFortressG();
  }

  /**
   * Builds real 3D voxel-destructible bunkers, masonry guardhouses, watchtowers, and breachable perimeter walls
   * across Objectives A–G and forward HQ staging zones on all 3 maps (1 GPU draw call!).
   */
  private buildVoxelDestructibleStructures(): void {
    const isArctic = ACTIVE_MAP.id === 'frostbite_fjord';
    const isDesert = ACTIVE_MAP.id === 'crimson_canyon';
    const mainWallMat: VoxelMaterialId = isArctic ? 5 : isDesert ? 3 : 2;
    const bunkerMat: VoxelMaterialId = isArctic ? 5 : isDesert ? 3 : 1;
    const wallFortMat: VoxelMaterialId = isArctic ? 1 : 6;
    const roofMat: VoxelMaterialId = 4;

    const findClearSpot = (
      cx: number,
      cz: number,
      minR: number,
      maxR: number,
      halfW: number,
      halfD: number,
      rotY: number,
      seedAngle: number
    ): { x: number; y: number; z: number } | null => {
      for (let attempt = 0; attempt < 24; attempt++) {
        const ang = seedAngle + attempt * 0.52;
        const rad = minR + ((attempt % 4) / 3) * (maxR - minR);
        const px = cx + Math.cos(ang) * rad;
        const pz = cz + Math.sin(ang) * rad;
        const gy = this.terrain.getGroundHeightOnly(px, pz);
        if (gy < this.terrain.waterLevel + 1.35) continue;
        // Ensure reasonably flat footprint so voxel base sits grounded without floating corners
        const h1 = this.terrain.getGroundHeightOnly(px + halfW, pz + halfD);
        const h2 = this.terrain.getGroundHeightOnly(px - halfW, pz - halfD);
        const h3 = this.terrain.getGroundHeightOnly(px + halfW, pz - halfD);
        const h4 = this.terrain.getGroundHeightOnly(px - halfW, pz + halfD);
        const minH = Math.min(gy, h1, h2, h3, h4);
        const maxH = Math.max(gy, h1, h2, h3, h4);
        if (maxH - minH > 1.55) continue;
        if (!this.destruction.isOBBClear(px, minH, pz, 5.2, halfW + 1.4, halfD + 1.4, rotY, true)) continue;
        // Sink base slightly (0.35m) into ground so sloped edges never show an air gap
        return { x: px, y: minH - 0.35, z: pz };
      }
      return null;
    };

    // Place a breachable Voxel Guardhouse/Bunker + Fortification Wall at each Objective A-G
    for (let oi = 0; oi < OBJECTIVES.length; oi++) {
      const obj = OBJECTIVES[oi];
      const rotY = (oi * 0.67 + 0.25) % (Math.PI * 2);
      const isAirfield = obj.id === 'D';
      const minR = isAirfield ? 34 : 18;
      const maxR = isAirfield ? 56 : 36;

      // Breachable 3D Voxel Guardhouse / Command Bunker (hollow interior, doorways, windows, collapsible roof!)
      const bSpot = findClearSpot(obj.x, obj.z, minR, maxR, 4.0, 3.5, rotY, oi * 1.15);
      if (bSpot) {
        const isTower = oi % 3 === 1;
        this.destruction.voxels.addVoxelBuilding(
          `voxel_bunker_${obj.id}`,
          bSpot.x,
          bSpot.y,
          bSpot.z,
          rotY,
          isTower ? 6 : 8,
          isTower ? 6 : 5,
          isTower ? 6 : 7,
          0.92,
          oi % 2 === 0 ? mainWallMat : bunkerMat,
          roofMat,
          true
        );
      }

      // Crenellated Voxel Fortification Wall flanking the objective
      const wRot = rotY + Math.PI * 0.5;
      const wSpot = findClearSpot(obj.x, obj.z, Math.max(14, minR - 5), maxR - 6, 4.6, 1.0, wRot, oi * 1.15 + 2.4);
      if (wSpot) {
        this.destruction.voxels.addVoxelWall(
          `voxel_wall_${obj.id}`,
          wSpot.x,
          wSpot.y,
          wSpot.z,
          wRot,
          10,
          3,
          1,
          0.88,
          wallFortMat,
          true
        );
      }
    }

    // Featured Voxel Breach Compound near US HQ forward perimeter (instant tactile demo right after deploy!)
    const usHq = HQ_SPAWNS.US;
    const hqSpot = findClearSpot(usHq.x + 28, usHq.z + 24, 14, 34, 4.2, 3.6, 0.42, 0.35);
    if (hqSpot) {
      this.destruction.voxels.addVoxelBuilding(
        'voxel_hq_breach_house',
        hqSpot.x,
        hqSpot.y,
        hqSpot.z,
        0.42,
        8,
        5,
        7,
        0.92,
        mainWallMat,
        roofMat,
        true
      );
    }

    this.destruction.voxels.flushStaticBuffers();
  }

  /** Helper creating a weathered coated steel PBR material for specialized sector structures */
  private makeSectorPaintMat(name: string, r: number, g: number, b: number, metallic = 0.24, roughness = 0.56): PBRMaterial {
    const mat = new PBRMaterial(name, this.scene);
    mat.albedoTexture = this.assets.textures.steelDiff;
    mat.bumpTexture = this.assets.textures.steelNor;
    mat.bumpTexture.level = 0.45;
    mat.albedoColor = new Color3(r, g, b);
    mat.metallic = metallic;
    mat.roughness = roughness;
    mat.maxSimultaneousLights = 2;
    return mat;
  }

  /** Iron Archipelago Objective F: Naval Drydock Slipway & Twin Shipyard Gantry Cranes */
  private buildNavalDrydockF(): void {
    const obj = OBJECTIVES[5];
    if (!obj) return;
    const baseY = this.terrain.getGroundHeightOnly(obj.x, obj.z);
    const root = new TransformNode('drydock_f_root', this.scene);
    root.position.set(obj.x - 12, baseY, obj.z + 8);
    root.rotation.y = 0.22;

    const craneYellow = this.makeSectorPaintMat('bf_drydock_crane_yellow', 0.82, 0.60, 0.14, 0.26, 0.54);
    const cargoBlue = this.makeSectorPaintMat('bf_drydock_cargo_blue', 0.16, 0.34, 0.48, 0.20, 0.62);
    const concParts: Mesh[] = [];
    const yellowParts: Mesh[] = [];
    const steelParts: Mesh[] = [];
    const blueParts: Mesh[] = [];

    // Grounded concrete drydock keel quay & rail plinths
    const quay = MeshBuilder.CreateBox('drydock_quay', { width: 22, height: 2.2, depth: 14 }, this.scene);
    quay.position.set(0, -0.92, 0);
    quay.parent = root;
    quay.material = this.concreteMat;
    concParts.push(quay);

    // Two heavy shipyard overhead portal gantry cranes straddling the slipway bay
    for (const gz of [-4.2, 4.2]) {
      for (const gx of [-8.2, 8.2]) {
        const leg = MeshBuilder.CreateBox(`drydock_leg_${gz}_${gx}`, { width: 1.05, height: 10.6, depth: 1.05 }, this.scene);
        leg.position.set(gx, 5.2, gz);
        leg.parent = root;
        leg.material = craneYellow;
        yellowParts.push(leg);
        const cosR = Math.cos(0.22);
        const sinR = Math.sin(0.22);
        const wx = obj.x - 12 + gx * cosR + gz * sinR;
        const wz = obj.z + 8 - gx * sinR + gz * cosR;
        this.destruction.addStaticCollider(`drydock_leg_col_${gz}_${gx}`, wx, baseY + 5.0, wz, 1.25, 10.6, 1.25, 0.22);
      }
      const girder = MeshBuilder.CreateBox(`drydock_girder_${gz}`, { width: 19.6, height: 1.35, depth: 1.25 }, this.scene);
      girder.position.set(0, 10.6, gz);
      girder.parent = root;
      girder.material = craneYellow;
      yellowParts.push(girder);

      const trolley = MeshBuilder.CreateBox(`drydock_trolley_${gz}`, { width: 2.6, height: 0.9, depth: 1.6 }, this.scene);
      trolley.position.set(gz > 0 ? 2.4 : -2.2, 9.65, gz);
      trolley.parent = root;
      trolley.material = this.darkMetalMat;
      steelParts.push(trolley);

      const cable = MeshBuilder.CreateCylinder(`drydock_cable_${gz}`, { diameter: 0.14, height: 4.8, tessellation: 6 }, this.scene);
      cable.position.set(gz > 0 ? 2.4 : -2.2, 7.0, gz);
      cable.parent = root;
      cable.material = this.darkMetalMat;
      steelParts.push(cable);

      const hook = MeshBuilder.CreateBox(`drydock_hook_${gz}`, { width: 1.0, height: 0.75, depth: 0.8 }, this.scene);
      hook.position.set(gz > 0 ? 2.4 : -2.2, 4.4, gz);
      hook.parent = root;
      hook.material = craneYellow;
      yellowParts.push(hook);
    }

    // Drydock ISO shipping container stacks on east wing
    const containerSpecs: [number, number, number, boolean][] = [
      [14.5, 1.22, -4.5, true],
      [14.5, 3.68, -4.5, false],
      [14.5, 1.22, 2.5, false],
    ];
    for (let ci = 0; ci < containerSpecs.length; ci++) {
      const [cx, cy, cz, isBlue] = containerSpecs[ci];
      const box = MeshBuilder.CreateBox(`drydock_iso_${ci}`, { width: 2.5, height: 2.45, depth: 6.1 }, this.scene);
      box.position.set(cx, cy, cz);
      box.parent = root;
      box.material = isBlue ? cargoBlue : craneYellow;
      (isBlue ? blueParts : yellowParts).push(box);
    }
    const cosR = Math.cos(0.22);
    const sinR = Math.sin(0.22);
    this.destruction.addStaticCollider(
      'drydock_iso_stack_col',
      obj.x - 12 + 14.5 * cosR + -4.5 * sinR,
      baseY + 2.45,
      obj.z + 8 - 14.5 * sinR + -4.5 * cosR,
      2.6,
      5.0,
      6.2,
      0.22
    );
    this.destruction.addStaticCollider(
      'drydock_iso_low_col',
      obj.x - 12 + 14.5 * cosR + 2.5 * sinR,
      baseY + 1.22,
      obj.z + 8 - 14.5 * sinR + 2.5 * cosR,
      2.6,
      2.5,
      6.2,
      0.22
    );

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(concParts, 'drydock_quay_conc_merged', false, true, 0.25);
    this.mergeStaticGroup(yellowParts, 'drydock_cranes_yellow_merged', true, true, 0.22);
    this.mergeStaticGroup(steelParts, 'drydock_steel_merged', true, true);
    this.mergeStaticGroup(blueParts, 'drydock_cargo_blue_merged', true, true, 0.22);
    root.dispose();

    this.buildWarTornCompound('f_drydock_workshop', obj.x + 17, obj.z - 16, 11.4, 5.4, 8.0, -0.35, true);
    this.addExplosiveBarrel('f_barrel_1', obj.x - 18, obj.z + 4);
    this.addExplosiveBarrel('f_barrel_2', obj.x + 11, obj.z - 9);
  }

  /** Iron Archipelago Objective G: Reinforced Concrete 155mm Coastal Artillery Battery */
  private buildCoastalBatteryG(): void {
    const obj = OBJECTIVES[6];
    if (!obj) return;
    const concParts: Mesh[] = [];
    const steelParts: Mesh[] = [];
    const roots: TransformNode[] = [];

    const casemates: [number, number, number][] = [
      [obj.x - 14, obj.z + 13, 0.42],
      [obj.x + 15, obj.z - 13, -0.28],
    ];
    for (let i = 0; i < casemates.length; i++) {
      const [cx, cz, yaw] = casemates[i];
      const gy = this.terrain.getGroundHeightOnly(cx, cz);
      const r = new TransformNode(`battery_casemate_${i}`, this.scene);
      r.position.set(cx, gy, cz);
      r.rotation.y = yaw;
      roots.push(r);

      const pit = MeshBuilder.CreateCylinder(
        `bat_pit_${i}`,
        { diameterTop: 9.2, diameterBottom: 11.4, height: 3.6, tessellation: 10 },
        this.scene
      );
      pit.position.set(0, 0.6, 0);
      pit.parent = r;
      pit.material = this.concreteMat;
      concParts.push(pit);

      const roofSlab = MeshBuilder.CreateBox(`bat_roof_${i}`, { width: 9.4, height: 0.95, depth: 6.4 }, this.scene);
      roofSlab.position.set(0, 4.1, -1.2);
      roofSlab.rotation.x = 0.08;
      roofSlab.parent = r;
      roofSlab.material = this.concreteMat;
      concParts.push(roofSlab);

      for (const side of [-1, 1]) {
        const pier = MeshBuilder.CreateBox(`bat_pier_${i}_${side}`, { width: 1.5, height: 2.6, depth: 5.4 }, this.scene);
        pier.position.set(side * 3.8, 2.7, -1.2);
        pier.parent = r;
        pier.material = this.concreteMat;
        concParts.push(pier);
      }

      const turret = MeshBuilder.CreateCylinder(`bat_turret_${i}`, { diameterTop: 3.0, diameterBottom: 3.8, height: 1.55, tessellation: 10 }, this.scene);
      turret.position.set(0, 2.7, 0.3);
      turret.parent = r;
      turret.material = this.darkMetalMat;
      steelParts.push(turret);

      const barrel = MeshBuilder.CreateCylinder(`bat_gun_${i}`, { diameterTop: 0.32, diameterBottom: 0.44, height: 7.4, tessellation: 10 }, this.scene);
      barrel.position.set(0, 3.45, 3.9);
      barrel.rotation.x = Math.PI * 0.5 - 0.16;
      barrel.parent = r;
      barrel.material = this.darkMetalMat;
      steelParts.push(barrel);

      this.destruction.addCylinderCollider(`bat_col_${i}`, cx, cz, 5.2, gy - 0.5, gy + 4.8);
    }

    for (const r of roots) r.computeWorldMatrix(true);
    this.mergeStaticGroup(concParts, 'coastal_battery_conc_merged', true, true, 0.20);
    this.mergeStaticGroup(steelParts, 'coastal_battery_guns_merged', true, true);
    for (const r of roots) r.dispose();

    this.buildWarTornCompound('g_ammo_bunker', obj.x - 13, obj.z - 16, 10.0, 4.8, 7.6, -0.45, false);
    this.addDestructibleWall('g_sb_1', obj.x + 12, obj.z + 11, 7.2, 1.45, 0.95, 0.52, this.sandbagMat, 110);
    this.addExplosiveBarrel('g_barrel_1', obj.x - 7, obj.z - 12);
    this.addExplosiveBarrel('g_barrel_2', obj.x + 9, obj.z - 8);
  }

  /** Frostbite Fjord Objective A: Insulated Polar Science Outpost (pairs with Geodesic Radome!) */
  private buildArcticPolarStationA(): void {
    const obj = OBJECTIVES[0];
    if (!obj) return;
    const baseY = this.terrain.getGroundHeightOnly(obj.x - 14, obj.z + 11);
    const root = new TransformNode('arctic_polar_a_root', this.scene);
    root.position.set(obj.x - 14, baseY, obj.z + 11);
    root.rotation.y = 0.34;

    const wallWhite = this.makeSectorPaintMat('bf_arctic_ops_white', 0.84, 0.88, 0.93, 0.16, 0.48);
    const trimOrange = this.makeSectorPaintMat('bf_arctic_ops_orange', 0.82, 0.32, 0.08, 0.24, 0.56);
    const whiteParts: Mesh[] = [];
    const orangeParts: Mesh[] = [];
    const darkParts: Mesh[] = [];

    const pod = MeshBuilder.CreateBox('polar_ops_pod', { width: 13.6, height: 3.6, depth: 6.4 }, this.scene);
    pod.position.set(0, 2.7, 0);
    pod.parent = root;
    pod.material = wallWhite;
    whiteParts.push(pod);

    const stripe = MeshBuilder.CreateBox('polar_ops_stripe', { width: 13.78, height: 0.65, depth: 6.56 }, this.scene);
    stripe.position.set(0, 3.9, 0);
    stripe.parent = root;
    stripe.material = trimOrange;
    orangeParts.push(stripe);

    const winBand = MeshBuilder.CreateBox('polar_ops_win', { width: 10.6, height: 0.95, depth: 6.52 }, this.scene);
    winBand.position.set(0, 2.85, 0);
    winBand.parent = root;
    winBand.material = this.winDarkMat;
    darkParts.push(winBand);

    for (const sx of [-5.2, 0, 5.2]) {
      for (const sz of [-2.4, 2.4]) {
        const stilt = MeshBuilder.CreateCylinder(`polar_stilt_${sx}_${sz}`, { diameter: 0.52, height: 3.4, tessellation: 8 }, this.scene);
        stilt.position.set(sx, 0.1, sz);
        stilt.parent = root;
        stilt.material = this.darkMetalMat;
        darkParts.push(stilt);
      }
    }

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(whiteParts, 'arctic_polar_a_white_merged', true, true, 0.22);
    this.mergeStaticGroup(orangeParts, 'arctic_polar_a_orange_merged', false, true, 0.22);
    this.mergeStaticGroup(darkParts, 'arctic_polar_a_dark_merged', false, false);
    root.dispose();
    this.destruction.addStaticCollider('arctic_polar_a_col', obj.x - 14, baseY + 2.4, obj.z + 11, 13.8, 4.6, 6.6, 0.34);

    this.buildWarTornCompound('arctic_a_annex', obj.x + 14, obj.z + 14, 9.6, 4.4, 7.0, -0.45, false);
    this.addDestructibleWall('arctic_a_sb', obj.x + 12, obj.z - 10, 6.8, 1.4, 0.9, 0.3, this.sandbagMat, 110);
    this.addExplosiveBarrel('arctic_a_bar1', obj.x - 5, obj.z + 11);
    this.addExplosiveBarrel('arctic_a_bar2', obj.x + 9, obj.z + 11);
  }

  /** Frostbite Fjord Objective C: Hyperboloid Concrete Geothermal Power Plant & Overhead Steam Pipes */
  private buildArcticGeothermalPlantC(): void {
    const obj = OBJECTIVES[2];
    if (!obj) return;
    const concParts: Mesh[] = [];
    const steelParts: Mesh[] = [];
    const orangeParts: Mesh[] = [];
    const roots: TransformNode[] = [];

    const frostWhite = this.makeSectorPaintMat('bf_arctic_geo_pipe', 0.80, 0.85, 0.90, 0.28, 0.45);
    const valveOrange = this.makeSectorPaintMat('bf_arctic_geo_valve', 0.82, 0.34, 0.08, 0.28, 0.54);

    const towerCoords: [number, number][] = [
      [obj.x - 19, obj.z + 14],
      [obj.x + 19, obj.z - 14],
    ];
    for (let ti = 0; ti < towerCoords.length; ti++) {
      const [tx, tz] = towerCoords[ti];
      const gy = this.terrain.getGroundHeightOnly(tx, tz);
      const r = new TransformNode(`geo_tower_${ti}`, this.scene);
      r.position.set(tx, gy, tz);
      roots.push(r);

      const lower = MeshBuilder.CreateCylinder(
        `geo_t_low_${ti}`,
        { diameterTop: 6.8, diameterBottom: 10.6, height: 8.6, tessellation: 14 },
        this.scene
      );
      lower.position.set(0, 3.2, 0);
      lower.parent = r;
      lower.material = this.concreteMat;
      concParts.push(lower);

      const upper = MeshBuilder.CreateCylinder(
        `geo_t_up_${ti}`,
        { diameterTop: 8.2, diameterBottom: 6.8, height: 6.4, tessellation: 14 },
        this.scene
      );
      upper.position.set(0, 10.6, 0);
      upper.parent = r;
      upper.material = this.concreteMat;
      concParts.push(upper);

      const collar = MeshBuilder.CreateCylinder(
        `geo_t_col_${ti}`,
        { diameterTop: 8.6, diameterBottom: 8.6, height: 0.55, tessellation: 14 },
        this.scene
      );
      collar.position.set(0, 13.7, 0);
      collar.parent = r;
      collar.material = valveOrange;
      orangeParts.push(collar);

      this.destruction.addCylinderCollider(`geo_tower_col_${ti}`, tx, tz, 4.9, gy - 0.5, gy + 14.2);
    }

    // Overhead insulated geothermal steam manifold pipe connecting the two halves
    const pRoot = new TransformNode('geo_pipe_rack', this.scene);
    const cy = this.terrain.getGroundHeightOnly(obj.x, obj.z);
    pRoot.position.set(obj.x, cy, obj.z);
    pRoot.rotation.y = -0.62;
    roots.push(pRoot);
    for (const offZ of [-1.2, 1.2]) {
      const pipe = MeshBuilder.CreateCylinder(`geo_steam_pipe_${offZ}`, { diameter: 0.92, height: 34, tessellation: 10 }, this.scene);
      pipe.position.set(0, 5.4, offZ);
      pipe.rotation.z = Math.PI * 0.5;
      pipe.parent = pRoot;
      pipe.material = frostWhite;
      steelParts.push(pipe);
    }
    for (const sx of [-11, 0, 11]) {
      for (const sz of [-1.8, 1.8]) {
        const post = MeshBuilder.CreateBox(`geo_bent_${sx}_${sz}`, { width: 0.42, height: 6.2, depth: 0.42 }, this.scene);
        post.position.set(sx, 2.5, sz);
        post.parent = pRoot;
        post.material = this.darkMetalMat;
        orangeParts.push(post);
      }
    }

    for (const r of roots) r.computeWorldMatrix(true);
    this.mergeStaticGroup(concParts, 'arctic_geo_towers_conc_merged', true, true, 0.16);
    this.mergeStaticGroup(steelParts, 'arctic_geo_pipes_merged', true, true);
    this.mergeStaticGroup(orangeParts, 'arctic_geo_accents_merged', false, true);
    for (const r of roots) r.dispose();

    this.buildWarTornCompound('c_geo_turbine_hall', obj.x + 17, obj.z + 18, 12.0, 5.8, 8.2, -0.35, true);
    this.addExplosiveBarrel('c_geo_bar1', obj.x - 10, obj.z + 12);
    this.addExplosiveBarrel('c_geo_bar2', obj.x + 11, obj.z - 10);
  }

  /** Frostbite Fjord Objective E: Heavy Reinforced Concrete 2-Bay U-Boat Submarine Pen + Levolution Tower */
  private buildArcticSubmarinePenE(): void {
    this.destruction.buildLevolutionTower(LEVOLUTION_TOWER_POS.x, LEVOLUTION_TOWER_POS.z, this.shadowCasters);

    const ex = LEVOLUTION_TOWER_POS.x;
    const ez = LEVOLUTION_TOWER_POS.z;
    const px = ex - 19;
    const pz = ez - 18;
    const py = this.terrain.getGroundHeightOnly(px, pz);
    const root = new TransformNode('sub_pen_e_root', this.scene);
    root.position.set(px, py, pz);
    root.rotation.y = 0.28;

    const concParts: Mesh[] = [];
    const steelParts: Mesh[] = [];

    // Bomb-proof concrete roof slab (24m x 1.8m x 18m) supported by 3 heavy blast partition walls!
    const roof = MeshBuilder.CreateBox('sub_pen_roof', { width: 24.4, height: 1.85, depth: 18.2 }, this.scene);
    roof.position.set(0, 7.6, 0);
    roof.parent = root;
    roof.material = this.concreteMat;
    concParts.push(roof);

    const cosR = Math.cos(0.28);
    const sinR = Math.sin(0.28);
    for (const wxLocal of [-11.0, 0, 11.0]) {
      const wall = MeshBuilder.CreateBox(`sub_pen_wall_${wxLocal}`, { width: 2.1, height: 7.4, depth: 18.0 }, this.scene);
      wall.position.set(wxLocal, 3.1, 0);
      wall.parent = root;
      wall.material = this.concreteMat;
      concParts.push(wall);
      const wx = px + wxLocal * cosR;
      const wz = pz - wxLocal * sinR;
      this.destruction.addStaticCollider(`sub_pen_wall_col_${wxLocal}`, wx, py + 3.4, wz, 2.2, 7.6, 18.0, 0.28);
    }
    const apronBeam = MeshBuilder.CreateBox('sub_pen_fascia', { width: 24.6, height: 1.6, depth: 1.4 }, this.scene);
    apronBeam.position.set(0, 6.2, 8.6);
    apronBeam.parent = root;
    apronBeam.material = this.darkMetalMat;
    steelParts.push(apronBeam);

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(concParts, 'arctic_sub_pen_conc_merged', true, true, 0.16);
    this.mergeStaticGroup(steelParts, 'arctic_sub_pen_steel_merged', false, true);
    root.dispose();

    this.buildWarTornCompound('e_sub_command', ex + 18, ez + 16, 10.4, 5.0, 7.4, -0.5, false);
    this.addDestructibleWall('e_sub_sb1', ex + 12, ez - 11, 7.0, 1.45, 0.95, -0.4, this.sandbagMat, 110);
    this.addExplosiveBarrel('e_sub_bar1', ex - 10, ez + 11);
    this.addExplosiveBarrel('e_sub_bar2', ex + 11, ez - 9);
  }

  /** Frostbite Fjord Objective F: Cryo Research Lab & Liquid Nitrogen Storage Silos */
  private buildArcticCryoLabF(): void {
    const obj = OBJECTIVES[5];
    if (!obj) return;
    const baseY = this.terrain.getGroundHeightOnly(obj.x - 14, obj.z - 12);
    const root = new TransformNode('cryo_f_root', this.scene);
    root.position.set(obj.x - 14, baseY, obj.z - 12);

    const cryoWhite = this.makeSectorPaintMat('bf_arctic_cryo_white', 0.86, 0.91, 0.96, 0.26, 0.36);
    const cryoCyan = this.makeSectorPaintMat('bf_arctic_cryo_cyan', 0.20, 0.68, 0.88, 0.20, 0.48);
    const whiteParts: Mesh[] = [];
    const cyanParts: Mesh[] = [];

    for (const sx of [-4.2, 4.2]) {
      const silo = MeshBuilder.CreateCylinder(`cryo_silo_${sx}`, { diameter: 4.8, height: 10.2, tessellation: 14 }, this.scene);
      silo.position.set(sx, 4.3, 0);
      silo.parent = root;
      silo.material = cryoWhite;
      whiteParts.push(silo);

      const band = MeshBuilder.CreateCylinder(`cryo_band_${sx}`, { diameter: 4.94, height: 1.25, tessellation: 14 }, this.scene);
      band.position.set(sx, 7.1, 0);
      band.parent = root;
      band.material = cryoCyan;
      cyanParts.push(band);

      this.destruction.addCylinderCollider(`cryo_silo_col_${sx}`, obj.x - 14 + sx, obj.z - 12, 2.55, baseY - 0.5, baseY + 9.5);
    }
    const bridgePipe = MeshBuilder.CreateCylinder('cryo_top_pipe', { diameter: 0.72, height: 9.0, tessellation: 8 }, this.scene);
    bridgePipe.position.set(0, 8.6, 0);
    bridgePipe.rotation.z = Math.PI * 0.5;
    bridgePipe.parent = root;
    bridgePipe.material = cryoWhite;
    whiteParts.push(bridgePipe);

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(whiteParts, 'arctic_cryo_silos_white_merged', true, true, 0.18);
    this.mergeStaticGroup(cyanParts, 'arctic_cryo_silos_cyan_merged', false, true);
    root.dispose();

    this.buildWarTornCompound('f_cryo_lab_wing', obj.x + 14, obj.z + 13, 12.2, 5.4, 8.2, 0.22, true);
    this.addExplosiveBarrel('f_cryo_bar1', obj.x - 7, obj.z + 10);
    this.addExplosiveBarrel('f_cryo_bar2', obj.x + 12, obj.z - 10);
  }

  /** Frostbite Fjord Objective G: 21m Red-and-White Striped Coastal Navigation Lighthouse */
  private buildArcticLighthouseG(): void {
    const obj = OBJECTIVES[6];
    if (!obj) return;
    const lx = obj.x - 13;
    const lz = obj.z + 12;
    const baseY = this.terrain.getGroundHeightOnly(lx, lz);
    const root = new TransformNode('arctic_lighthouse_root', this.scene);
    root.position.set(lx, baseY, lz);

    const lhWhite = this.makeSectorPaintMat('bf_arctic_lh_white', 0.86, 0.88, 0.91, 0.08, 0.62);
    const lhRed = this.makeSectorPaintMat('bf_arctic_lh_red', 0.74, 0.16, 0.14, 0.08, 0.62);
    const whiteParts: Mesh[] = [];
    const redParts: Mesh[] = [];
    const darkParts: Mesh[] = [];

    // 4 tapered octagonal lighthouse tiers alternating white & maritime signal crimson
    for (let t = 0; t < 4; t++) {
      const dBot = 6.2 - t * 0.62;
      const dTop = 6.2 - (t + 1) * 0.62;
      const tier = MeshBuilder.CreateCylinder(
        `lh_tier_${t}`,
        { diameterTop: dTop, diameterBottom: dBot, height: 4.5, tessellation: 8 },
        this.scene
      );
      tier.position.set(0, 1.6 + t * 4.45, 0);
      tier.parent = root;
      const isRed = t % 2 === 1;
      tier.material = isRed ? lhRed : lhWhite;
      (isRed ? redParts : whiteParts).push(tier);
    }
    const gallery = MeshBuilder.CreateCylinder('lh_gallery', { diameter: 4.8, height: 0.45, tessellation: 10 }, this.scene);
    gallery.position.set(0, 17.55, 0);
    gallery.parent = root;
    gallery.material = this.darkMetalMat;
    darkParts.push(gallery);

    const lanternGlass = MeshBuilder.CreateCylinder('lh_glass', { diameter: 2.6, height: 2.3, tessellation: 10 }, this.scene);
    lanternGlass.position.set(0, 18.85, 0);
    lanternGlass.parent = root;
    lanternGlass.material = this.winDarkMat;
    darkParts.push(lanternGlass);

    const capDome = MeshBuilder.CreateCylinder('lh_cap', { diameterTop: 0.25, diameterBottom: 3.1, height: 1.5, tessellation: 10 }, this.scene);
    capDome.position.set(0, 20.6, 0);
    capDome.parent = root;
    capDome.material = lhRed;
    redParts.push(capDome);

    const beaconMat = new StandardMaterial('bf_arctic_lh_beacon', this.scene);
    beaconMat.emissiveColor = new Color3(2.2, 1.55, 0.45);
    beaconMat.diffuseColor = Color3.Black();
    beaconMat.disableLighting = true;
    const beacon = MeshBuilder.CreateSphere('lh_beacon', { diameter: 0.85, segments: 8 }, this.scene);
    beacon.position.set(lx, baseY + 18.85, lz);
    beacon.material = beaconMat;
    beacon.isPickable = false;
    beacon.freezeWorldMatrix();

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(whiteParts, 'arctic_lh_white_merged', true, true, 0.20);
    this.mergeStaticGroup(redParts, 'arctic_lh_red_merged', true, true, 0.20);
    this.mergeStaticGroup(darkParts, 'arctic_lh_dark_merged', false, true);
    root.dispose();
    this.destruction.addCylinderCollider('arctic_lh_col', lx, lz, 3.0, baseY - 0.5, baseY + 20.0);

    this.buildWarTornCompound('g_keeper_house', obj.x + 13, obj.z - 14, 10.6, 4.8, 7.6, -0.35, false);
    this.addDestructibleWall('g_lh_sb', obj.x + 11, obj.z + 11, 6.8, 1.4, 0.9, 0.4, this.sandbagMat, 110);
    this.addExplosiveBarrel('g_lh_bar1', obj.x - 6, obj.z - 11);
  }

  /** Crimson Canyon Objective A: Concentrated Solar Receiver Tower & Parabolic Heliostat Mirror Array */
  private buildDesertSolarArrayA(): void {
    const obj = OBJECTIVES[0];
    if (!obj) return;
    const tx = obj.x - 14;
    const tz = obj.z - 10;
    const baseY = this.terrain.getGroundHeightOnly(tx, tz);
    const towerRoot = new TransformNode('desert_solar_tower', this.scene);
    towerRoot.position.set(tx, baseY, tz);

    const towerWhite = this.makeSectorPaintMat('bf_desert_solar_white', 0.88, 0.85, 0.78, 0.06, 0.70);
    const mirrorMat = this.makeSectorPaintMat('bf_desert_solar_mirror', 0.62, 0.78, 0.90, 0.76, 0.14);
    const whiteParts: Mesh[] = [];
    const mirrorParts: Mesh[] = [];
    const steelParts: Mesh[] = [];
    const roots: TransformNode[] = [towerRoot];

    const shaft = MeshBuilder.CreateCylinder('solar_tower_shaft', { diameterTop: 3.4, diameterBottom: 5.2, height: 17.5, tessellation: 10 }, this.scene);
    shaft.position.set(0, 7.6, 0);
    shaft.parent = towerRoot;
    shaft.material = towerWhite;
    whiteParts.push(shaft);

    const receiverMat = new StandardMaterial('bf_desert_solar_receiver', this.scene);
    receiverMat.emissiveColor = new Color3(2.4, 1.45, 0.42);
    receiverMat.diffuseColor = Color3.Black();
    receiverMat.disableLighting = true;
    const crown = MeshBuilder.CreateCylinder('solar_receiver_glow', { diameter: 3.85, height: 2.6, tessellation: 12 }, this.scene);
    crown.position.set(tx, baseY + 17.5, tz);
    crown.material = receiverMat;
    crown.isPickable = false;
    crown.freezeWorldMatrix();
    this.destruction.addCylinderCollider('desert_solar_tower_col', tx, tz, 2.7, baseY - 0.5, baseY + 19.2);

    // 12 tilted heliostat mirror panels arcing around the eastern/southern apron pointing at the receiver tower!
    for (let i = 0; i < 12; i++) {
      const ang = -0.9 + i * 0.34;
      const rad = i < 6 ? 19.5 : 26.5;
      const mx = obj.x + Math.cos(ang) * rad;
      const mz = obj.z + Math.sin(ang) * rad;
      if (this.isNearAnyBridge(mx, mz, 9)) continue;
      const my = this.terrain.getGroundHeightOnly(mx, mz);
      if (my < 2.5) continue;
      const mr = new TransformNode(`solar_mirror_${i}`, this.scene);
      mr.position.set(mx, my, mz);
      mr.rotation.y = Math.atan2(tx - mx, tz - mz);
      roots.push(mr);

      const pylon = MeshBuilder.CreateCylinder(`solar_pylon_${i}`, { diameter: 0.32, height: 2.5, tessellation: 6 }, this.scene);
      pylon.position.set(0, 1.0, 0);
      pylon.parent = mr;
      pylon.material = this.darkMetalMat;
      steelParts.push(pylon);

      const panel = MeshBuilder.CreateBox(`solar_panel_${i}`, { width: 3.8, height: 2.7, depth: 0.14 }, this.scene);
      panel.position.set(0, 2.6, 0.1);
      panel.rotation.x = -0.52;
      panel.parent = mr;
      panel.material = mirrorMat;
      mirrorParts.push(panel);
    }

    for (const r of roots) r.computeWorldMatrix(true);
    this.mergeStaticGroup(whiteParts, 'desert_solar_tower_merged', true, true, 0.18);
    this.mergeStaticGroup(mirrorParts, 'desert_solar_mirrors_merged', true, true);
    this.mergeStaticGroup(steelParts, 'desert_solar_pylons_merged', false, true);
    for (const r of roots) r.dispose();

    this.buildWarTornCompound('a_solar_control', obj.x + 16, obj.z - 18, 9.8, 4.6, 7.2, -0.35, false);
    this.addExplosiveBarrel('a_solar_bar1', obj.x - 7, obj.z + 11);
  }

  /** Crimson Canyon Objective B: Stepped Reinforced Concrete Canyon Hydro Dam Wall & Spillway */
  private buildDesertHydroDamB(): void {
    const obj = OBJECTIVES[1];
    if (!obj) return;
    const dx = obj.x - 16;
    const dz = obj.z - 16;
    const baseY = this.terrain.getGroundHeightOnly(dx, dz);
    const root = new TransformNode('desert_dam_b_root', this.scene);
    root.position.set(dx, baseY, dz);
    root.rotation.y = -0.35;

    const concParts: Mesh[] = [];
    const steelParts: Mesh[] = [];
    const darkParts: Mesh[] = [];

    const wall = MeshBuilder.CreateBox('hydro_dam_wall', { width: 36, height: 11.4, depth: 5.2 }, this.scene);
    wall.position.set(0, 4.8, 0);
    wall.parent = root;
    wall.material = this.concreteMat;
    concParts.push(wall);

    const cosR = Math.cos(-0.35);
    const sinR = Math.sin(-0.35);
    this.destruction.addStaticCollider('hydro_dam_wall_col', dx, baseY + 5.0, dz, 36.2, 11.6, 5.4, -0.35);

    for (const bx of [-13.5, -4.5, 4.5, 13.5]) {
      const pier = MeshBuilder.CreateBox(`hydro_buttress_${bx}`, { width: 2.2, height: 11.2, depth: 8.6 }, this.scene);
      pier.position.set(bx, 4.4, 2.0);
      pier.rotation.x = -0.22;
      pier.parent = root;
      pier.material = this.concreteMat;
      concParts.push(pier);
    }
    for (const sx of [-9.0, 0, 9.0]) {
      const gate = MeshBuilder.CreateBox(`hydro_spillway_${sx}`, { width: 5.4, height: 4.8, depth: 0.45 }, this.scene);
      gate.position.set(sx, 2.2, 2.65);
      gate.parent = root;
      gate.material = this.winDarkMat;
      darkParts.push(gate);

      const wx = dx + sx * cosR;
      const wz = dz - sx * sinR;
      const mast = MeshBuilder.CreateCylinder(`hydro_gantry_${sx}`, { diameter: 0.36, height: 4.4, tessellation: 6 }, this.scene);
      mast.position.set(sx, 12.2, 0);
      mast.parent = root;
      mast.material = this.darkMetalMat;
      steelParts.push(mast);
      void wx;
      void wz;
    }

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(concParts, 'desert_dam_conc_merged', true, true, 0.14);
    this.mergeStaticGroup(steelParts, 'desert_dam_steel_merged', true, true);
    this.mergeStaticGroup(darkParts, 'desert_dam_dark_merged', false, false);
    root.dispose();

    this.buildWarTornCompound('b_dam_house', obj.x + 17, obj.z + 15, 11.2, 5.4, 8.2, 0.28, true);
    this.addDestructibleWall('b_dam_sb', obj.x - 10, obj.z + 12, 7.0, 1.45, 0.95, 0.45, this.sandbagMat, 110);
    this.addExplosiveBarrel('b_dam_bar1', obj.x + 10, obj.z - 9);
  }

  /** Crimson Canyon Objective C: Oil Refinery Distillation Towers & Central Cracking Spire (Levolution Tower) */
  private buildDesertRefineryC(): void {
    this.destruction.buildLevolutionTower(LEVOLUTION_TOWER_POS.x, LEVOLUTION_TOWER_POS.z, this.shadowCasters);

    const cx = LEVOLUTION_TOWER_POS.x;
    const cz = LEVOLUTION_TOWER_POS.z;
    const steelParts: Mesh[] = [];
    const roots: TransformNode[] = [];
    const towerSilver = this.makeSectorPaintMat('bf_desert_cracker_silver', 0.68, 0.66, 0.62, 0.56, 0.44);

    for (const [tx, tz, h] of [
      [cx - 21, cz - 20, 14.5],
      [cx + 21, cz + 18, 12.8],
    ]) {
      const gy = this.terrain.getGroundHeightOnly(tx, tz);
      const r = new TransformNode(`cracker_${tx}_${tz}`, this.scene);
      r.position.set(tx, gy, tz);
      roots.push(r);

      const col = MeshBuilder.CreateCylinder(`cracker_col_${tx}`, { diameter: 2.8, height: h, tessellation: 12 }, this.scene);
      col.position.set(0, h * 0.5 - 0.5, 0);
      col.parent = r;
      col.material = towerSilver;
      steelParts.push(col);

      for (const ry of [h * 0.45, h * 0.78]) {
        const ring = MeshBuilder.CreateCylinder(`cracker_walk_${tx}_${ry}`, { diameter: 3.9, height: 0.32, tessellation: 12 }, this.scene);
        ring.position.set(0, ry, 0);
        ring.parent = r;
        ring.material = this.darkMetalMat;
        steelParts.push(ring);
      }
      this.destruction.addCylinderCollider(`cracker_col_${tx}_${tz}`, tx, tz, 1.65, gy - 0.5, gy + h);
    }

    for (const r of roots) r.computeWorldMatrix(true);
    this.mergeStaticGroup(steelParts, 'desert_refinery_crackers_merged', true, true);
    for (const r of roots) r.dispose();

    this.buildWarTornCompound('c_refinery_ops', cx + 19, cz - 19, 10.6, 5.2, 7.8, -0.4, false);
    this.addDestructibleWall('c_ref_sb1', cx - 12, cz + 11, 6.8, 1.45, 0.95, 0.55, this.sandbagMat, 110);
    this.addExplosiveBarrel('c_ref_bar1', cx - 10, cz - 10);
    this.addExplosiveBarrel('c_ref_bar2', cx + 10, cz + 9);
  }

  /** Crimson Canyon Objective E: Terracotta Adobe Oasis Courtyard Village & Stone Water Well */
  private buildDesertOasisVillageE(): void {
    const obj = OBJECTIVES[4];
    if (!obj) return;
    const adobeMat = this.makeSectorPaintMat('bf_desert_adobe_pbr', 0.80, 0.58, 0.40, 0.0, 0.94);
    const woodMat = this.makeSectorPaintMat('bf_desert_oasis_wood', 0.44, 0.29, 0.16, 0.0, 0.92);
    const poolMat = this.makeSectorPaintMat('bf_desert_oasis_pool', 0.12, 0.42, 0.48, 0.08, 0.18);

    const wx = obj.x + 12;
    const wz = obj.z + 10;
    const wy = this.terrain.getGroundHeightOnly(wx, wz);
    const root = new TransformNode('oasis_well_root', this.scene);
    root.position.set(wx, wy, wz);
    const adobeParts: Mesh[] = [];
    const woodParts: Mesh[] = [];
    const poolParts: Mesh[] = [];

    const curb = MeshBuilder.CreateCylinder('oasis_well_curb', { diameter: 5.8, height: 1.05, tessellation: 10 }, this.scene);
    curb.position.set(0, 0.42, 0);
    curb.parent = root;
    curb.material = adobeMat;
    adobeParts.push(curb);

    const waterDisc = MeshBuilder.CreateCylinder('oasis_well_water', { diameter: 4.5, height: 0.25, tessellation: 10 }, this.scene);
    waterDisc.position.set(0, 0.85, 0);
    waterDisc.parent = root;
    waterDisc.material = poolMat;
    poolParts.push(waterDisc);

    for (const side of [-1, 1]) {
      const post = MeshBuilder.CreateBox(`oasis_post_${side}`, { width: 0.28, height: 2.6, depth: 0.28 }, this.scene);
      post.position.set(side * 2.5, 1.55, 0);
      post.parent = root;
      post.material = woodMat;
      woodParts.push(post);
    }
    const crossBeam = MeshBuilder.CreateBox('oasis_crossbeam', { width: 5.4, height: 0.26, depth: 0.26 }, this.scene);
    crossBeam.position.set(0, 2.8, 0);
    crossBeam.parent = root;
    crossBeam.material = woodMat;
    woodParts.push(crossBeam);

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(adobeParts, 'desert_oasis_adobe_merged', true, true, 0.22);
    this.mergeStaticGroup(woodParts, 'desert_oasis_wood_merged', false, true);
    this.mergeStaticGroup(poolParts, 'desert_oasis_pool_merged', false, false);
    root.dispose();
    this.destruction.addCylinderCollider('desert_oasis_well_col', wx, wz, 2.95, wy - 0.5, wy + 1.2);

    this.buildWarTornCompound('e_oasis_north', obj.x - 16, obj.z + 15, 11.6, 5.2, 8.2, 0.18, true);
    this.buildWarTornCompound('e_oasis_south', obj.x - 14, obj.z - 16, 10.4, 4.6, 7.4, -0.32, false);
    this.buildWarTornCompound('e_oasis_east', obj.x + 17, obj.z - 14, 9.6, 4.8, 7.0, 1.4, false);
    this.addDestructibleWall('e_oasis_sb', obj.x + 7, obj.z - 9, 6.8, 1.4, 0.9, 0.4, this.sandbagMat, 105);
  }

  /** Crimson Canyon Objective F: Crude Oil Trunk Pipelines & Horizontal Separator Vessels */
  private buildDesertPipelineYardF(): void {
    const obj = OBJECTIVES[5];
    if (!obj) return;
    const baseY = this.terrain.getGroundHeightOnly(obj.x - 14, obj.z + 12);
    const root = new TransformNode('pipeline_f_root', this.scene);
    root.position.set(obj.x - 14, baseY, obj.z + 12);
    root.rotation.y = 0.20;

    const pipeRust = this.makeSectorPaintMat('bf_desert_pipe_rust', 0.48, 0.36, 0.28, 0.42, 0.62);
    const tankWhite = this.makeSectorPaintMat('bf_desert_vessel_white', 0.78, 0.74, 0.66, 0.34, 0.52);
    const rustParts: Mesh[] = [];
    const whiteParts: Mesh[] = [];
    const concParts: Mesh[] = [];

    for (const pz of [-2.4, 0, 2.4]) {
      const pipe = MeshBuilder.CreateCylinder(`pipe_trunk_${pz}`, { diameter: 1.15, height: 34, tessellation: 10 }, this.scene);
      pipe.position.set(0, 1.45, pz);
      pipe.rotation.z = Math.PI * 0.5;
      pipe.parent = root;
      pipe.material = pipeRust;
      rustParts.push(pipe);
    }
    for (const sx of [-12, -4, 4, 12]) {
      const saddle = MeshBuilder.CreateBox(`pipe_saddle_${sx}`, { width: 0.75, height: 1.5, depth: 6.4 }, this.scene);
      saddle.position.set(sx, 0.55, 0);
      saddle.parent = root;
      saddle.material = this.concreteMat;
      concParts.push(saddle);
    }
    const cosR = Math.cos(0.20);
    const sinR = Math.sin(0.20);
    this.destruction.addStaticCollider('desert_pipe_rack_col', obj.x - 14, baseY + 1.1, obj.z + 12, 34.0, 2.3, 6.4, 0.20);

    for (const vx of [-4.5, 4.5]) {
      const vessel = MeshBuilder.CreateCylinder(`pipe_vessel_${vx}`, { diameter: 2.8, height: 8.2, tessellation: 12 }, this.scene);
      vessel.position.set(vx, 2.1, -6.2);
      vessel.rotation.z = Math.PI * 0.5;
      vessel.parent = root;
      vessel.material = tankWhite;
      whiteParts.push(vessel);
      this.destruction.addStaticCollider(
        `desert_vessel_col_${vx}`,
        obj.x - 14 + vx * cosR + -6.2 * sinR,
        baseY + 2.0,
        obj.z + 12 - vx * sinR + -6.2 * cosR,
        8.4,
        3.5,
        3.0,
        0.20
      );
    }

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(rustParts, 'desert_pipe_trunks_merged', true, true);
    this.mergeStaticGroup(whiteParts, 'desert_pipe_vessels_merged', true, true);
    this.mergeStaticGroup(concParts, 'desert_pipe_saddles_merged', false, true, 0.25);
    root.dispose();

    this.buildWarTornCompound('f_pumphouse', obj.x + 17, obj.z - 16, 11.4, 5.2, 8.0, -0.35, true);
    this.addExplosiveBarrel('f_pipe_bar1', obj.x - 8, obj.z - 12);
    this.addExplosiveBarrel('f_pipe_bar2', obj.x + 9, obj.z + 10);
  }

  /** Crimson Canyon Objective G: Terraced Sandstone Quarry Fortress & Steel Ore Crusher Hopper */
  private buildDesertQuarryFortressG(): void {
    const obj = OBJECTIVES[6];
    if (!obj) return;
    const qx = obj.x - 14;
    const qz = obj.z + 12;
    const baseY = this.terrain.getGroundHeightOnly(qx, qz);
    const root = new TransformNode('quarry_g_root', this.scene);
    root.position.set(qx, baseY, qz);
    root.rotation.y = -0.25;

    const stoneMat = this.makeSectorPaintMat('bf_desert_quarry_stone', 0.72, 0.42, 0.26, 0.0, 0.95);
    const stoneParts: Mesh[] = [];
    const steelParts: Mesh[] = [];

    const hopperTower = MeshBuilder.CreateBox('quarry_frame', { width: 6.4, height: 8.6, depth: 6.4 }, this.scene);
    hopperTower.position.set(0, 4.0, 0);
    hopperTower.parent = root;
    hopperTower.material = this.darkMetalMat;
    steelParts.push(hopperTower);

    const funnel = MeshBuilder.CreateCylinder('quarry_funnel', { diameterTop: 7.4, diameterBottom: 2.2, height: 3.4, tessellation: 4 }, this.scene);
    funnel.position.set(0, 9.6, 0);
    funnel.rotation.y = Math.PI * 0.25;
    funnel.parent = root;
    funnel.material = this.darkMetalMat;
    steelParts.push(funnel);

    const chute = MeshBuilder.CreateBox('quarry_chute', { width: 1.8, height: 0.7, depth: 12.5 }, this.scene);
    chute.position.set(0, 4.4, 7.2);
    chute.rotation.x = 0.56;
    chute.parent = root;
    chute.material = this.darkMetalMat;
    steelParts.push(chute);

    const bastion = MeshBuilder.CreateBox('quarry_bastion', { width: 14.5, height: 4.2, depth: 2.8 }, this.scene);
    bastion.position.set(14.5, 1.9, -4.0);
    bastion.parent = root;
    bastion.material = stoneMat;
    stoneParts.push(bastion);

    const cosR = Math.cos(-0.25);
    const sinR = Math.sin(-0.25);
    this.destruction.addStaticCollider('quarry_hopper_col', qx, baseY + 4.4, qz, 6.6, 9.0, 6.6, -0.25);
    this.destruction.addStaticCollider(
      'quarry_bastion_col',
      qx + 14.5 * cosR + -4.0 * sinR,
      baseY + 2.0,
      qz - 14.5 * sinR + -4.0 * cosR,
      14.6,
      4.4,
      2.9,
      -0.25
    );

    root.computeWorldMatrix(true);
    this.mergeStaticGroup(steelParts, 'desert_quarry_steel_merged', true, true);
    this.mergeStaticGroup(stoneParts, 'desert_quarry_stone_merged', true, true, 0.16);
    root.dispose();

    this.buildWarTornCompound('g_quarry_ops', obj.x + 16, obj.z - 16, 10.6, 5.2, 7.8, 0.45, false);
    this.addDestructibleWall('g_quarry_sb', obj.x - 10, obj.z - 12, 7.0, 1.45, 0.95, -0.35, this.sandbagMat, 110);
    this.addExplosiveBarrel('g_quarry_bar1', obj.x + 10, obj.z + 9);
  }

  /** US & RU Main HQ Staging Bases with Painted Helipads & Wide-Open Vehicle Driveways */
  private buildMainHQs(): void {
    const configs: { team: 'US' | 'RU'; x: number; z: number }[] = [
      { team: 'US', x: HQ_SPAWNS.US.x, z: HQ_SPAWNS.US.z },
      { team: 'RU', x: HQ_SPAWNS.RU.x, z: HQ_SPAWNS.RU.z },
    ];

    for (const hq of configs) {
      const s = hq.team === 'US' ? 1 : -1;
      const padX = hq.x - s * 18;
      const padZ = hq.z + s * 16;
      const padY = this.terrain.getGroundHeightOnly(padX, padZ);
      const pad = MeshBuilder.CreateCylinder(
        `helipad_${hq.team}`,
        {
          diameterTop: 15.8,
          diameterBottom: 16.9,
          height: 0.56,
          tessellation: 32,
          faceUV: [new Vector4(0, 0, 0.05, 0.05), new Vector4(0, 0, 0.05, 0.05), new Vector4(0, 0, 1, 1)],
        },
        this.scene
      );
      pad.position.set(padX, padY + 0.04, padZ);
      let padMat = this.helipadMats.get(hq.team);
      if (!padMat) {
        const padTex = new DynamicTexture(`helipad_tex_${hq.team}`, 512, this.scene, true);
        const ctx = getCanvas2DContext(padTex);
        ctx.fillStyle = '#383d42';
        ctx.fillRect(0, 0, 512, 512);
        // Weathered concrete grit, expansion seams & rotor-wash exhaust scorch ring
        let hs = hq.team === 'US' ? 19283 : 98213;
        const hr = () => { hs = (hs * 1664525 + 1013904223) >>> 0; return hs / 4294967296; };
        for (let i = 0; i < 1800; i++) {
          const v = 42 + Math.floor(hr() * 34);
          ctx.fillStyle = `rgb(${v},${v + 2},${v + 3})`;
          ctx.fillRect(hr() * 512, hr() * 512, 3 + hr() * 7, 3 + hr() * 7);
        }
        ctx.strokeStyle = 'rgba(20, 22, 24, 0.42)';
        ctx.lineWidth = 3;
        for (let p = 128; p < 512; p += 128) {
          ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, 512); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(512, p); ctx.stroke();
        }
        // Subtle rotor-wash oil ring
        const sg = ctx.createRadialGradient(256, 256, 30, 256, 256, 175);
        sg.addColorStop(0, 'rgba(16, 18, 20, 0.28)');
        sg.addColorStop(1, 'rgba(16, 18, 20, 0)');
        ctx.fillStyle = sg;
        ctx.fillRect(0, 0, 512, 512);
        // Crisp military amber safety circle, inner dashed ring & stencil H
        ctx.strokeStyle = 'rgba(232, 174, 38, 0.88)';
        ctx.lineWidth = 18;
        ctx.beginPath();
        ctx.arc(256, 256, 212, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([20, 14]);
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(256, 256, 182, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(232, 174, 38, 0.88)';
        ctx.fillRect(166, 140, 34, 232);
        ctx.fillRect(312, 140, 34, 232);
        ctx.fillRect(166, 236, 180, 38);
        padTex.update();
        padMat = new PBRMaterial(`helipad_mat_${hq.team}`, this.scene);
        padMat.albedoTexture = padTex;
        padMat.bumpTexture = this.assets.textures.concreteNor;
        padMat.bumpTexture.level = 0.55;
        padMat.metallic = 0.04;
        padMat.roughness = 0.86;
        padMat.maxSimultaneousLights = 2;
        this.helipadMats.set(hq.team, padMat);
        this.persistentSharedMats.add(padMat);
        this.persistentSharedTexs.add(padTex);
      }
      pad.material = padMat;
      pad.receiveShadows = true;
      pad.freezeWorldMatrix();

      // 8 glowing amber perimeter helipad landing beacon lights (1 merged draw call per pad!)
      const hLightMat = new StandardMaterial(`helipad_beacon_mat_${hq.team}`, this.scene);
      hLightMat.emissiveColor = new Color3(2.0, 1.35, 0.22);
      hLightMat.diffuseColor = Color3.Black();
      hLightMat.disableLighting = true;
      const hLightParts: Mesh[] = [];
      for (let li = 0; li < 8; li++) {
        const ang = (li / 8) * Math.PI * 2;
        const lamp = MeshBuilder.CreateSphere(`hpad_l_${hq.team}_${li}`, { diameter: 0.30, segments: 6 }, this.scene);
        lamp.position.set(padX + Math.cos(ang) * 7.55, padY + 0.36, padZ + Math.sin(ang) * 7.55);
        lamp.material = hLightMat;
        hLightParts.push(lamp);
      }
      const hLightsMerged = Mesh.MergeMeshes(hLightParts, true, true, undefined, false, false);
      if (hLightsMerged) {
        hLightsMerged.name = `helipad_lights_${hq.team}`;
        hLightsMerged.material = hLightMat;
        hLightsMerged.isPickable = false;
        hLightsMerged.freezeWorldMatrix();
      }

      // Command bunker set cleanly behind staging yard; sandbag gate flanks OUTSIDE the vehicle exit highway!
      this.buildWarTornCompound(`hq_cmd_${hq.team}`, hq.x - s * 20, hq.z - s * 18, 10.5, 5.4, 7.6, hq.team === 'US' ? 0.6 : -2.4, false);
      this.addDestructibleWall(`hq_gate_${hq.team}`, hq.x + s * 22, hq.z - s * 10, 7.5, 1.55, 0.9, 0.78, this.sandbagMat, 120);
    }

    // RU Naval Base Coastal Forward Fighter Airstrip (flush 96m paved tarmac strip for RU SU-35S Flanker!)
    const ruAf = ACTIVE_MAP.ruAirfield;
    const ruStripY = this.terrain.getGroundHeightOnly(ruAf.x, ruAf.z);
    const ruRunway = MeshBuilder.CreateGround('ru_forward_runway', { width: 16, height: 96 }, this.scene);
    ruRunway.position.set(ruAf.x, ruStripY + 0.08, ruAf.z);
    ruRunway.rotation.y = ruAf.rotY;
    ruRunway.material = this.runwayMat ?? this.concreteMat;
    ruRunway.receiveShadows = true;
    ruRunway.freezeWorldMatrix();
  }

  /** Strict bridge-corridor exclusion helper so no iceberg, mesa, or landmark ever clips an archipelago bridge! */
  private isNearAnyBridge(x: number, z: number, pad = 16): boolean {
    for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
      const b = ARCHIPELAGO_BRIDGES[bi];
      const dx = x - b.cx;
      const dz = z - b.cz;
      const lx = dx * b.cos - dz * b.sin;
      const lz = dx * b.sin + dz * b.cos;
      if (Math.abs(lx) < b.halfSpan + pad && Math.abs(lz) < b.deckWidth * 0.5 + pad) return true;
    }
    return false;
  }

  /** Builds bespoke signature biome landmarks (only 3-4 merged draw calls!) to give each map an unforgettable silhouette. */
  private buildBiomeLandmarks(): void {
    if (ACTIVE_MAP.biome === 'arctic') {
      this.buildArcticLandmarks();
    } else if (ACTIVE_MAP.biome === 'desert') {
      this.buildDesertLandmarks();
    }
  }

  /** Frostbite Fjord signature landmarks: sculpted flat-shaded glacial icebergs + geodesic Polar Radomes with aviation beacons! */
  private buildArcticLandmarks(): void {
    const iceMat = new PBRMaterial('bf_arctic_glacier_ice_pbr', this.scene);
    iceMat.bumpTexture = this.assets.textures.cliffNor;
    iceMat.bumpTexture.level = 0.52;
    // Stay well below HDR bloomThreshold (0.88) so icebergs read as crisp sunlit glacial ice, NEVER glowing neon cones!
    iceMat.albedoColor = new Color3(0.64, 0.78, 0.88);
    iceMat.emissiveColor = Color3.Black();
    iceMat.metallic = 0.04;
    iceMat.roughness = 0.36;
    iceMat.specularIntensity = 0.62;
    iceMat.environmentIntensity = 0.65;
    iceMat.maxSimultaneousLights = 2;

    const snowCapMat = new PBRMaterial('bf_arctic_iceberg_snow_pbr', this.scene);
    snowCapMat.albedoColor = new Color3(0.76, 0.81, 0.86);
    snowCapMat.emissiveColor = Color3.Black();
    snowCapMat.metallic = 0.0;
    snowCapMat.roughness = 0.92;
    snowCapMat.specularIntensity = 0.14;
    snowCapMat.environmentIntensity = 0.55;
    snowCapMat.maxSimultaneousLights = 2;

    // 18 deeply rooted angular glacial icebergs strictly in open deep-water fjords (100% clear of bridges, piers & harbor basins!)
    const icebergSpecs: [number, number, number, number, number][] = [
      [-175, 250, 17, 22, 0.3],
      [185, 265, 19, 25, 1.1],
      [-370, 235, 16, 21, 0.7],
      [390, -225, 20, 26, 2.2],
      [165, -265, 18, 22, 1.5],
      [-190, -245, 19, 24, 0.5],
      [-585, 230, 16, 19, 2.7],
      [585, -245, 17, 21, 1.9],
      [-310, -210, 14, 17, 0.9],
      [310, 210, 14, 18, 2.4],
      [-340, 645, 20, 25, 0.2],
      [130, 675, 21, 27, 1.3],
      [525, 625, 19, 24, 2.9],
      [-520, -640, 19, 24, 0.6],
      [-95, -675, 21, 26, 1.7],
      [345, -640, 18, 22, 2.1],
      [-715, -295, 17, 21, 0.8],
      [715, 295, 17, 22, 2.6],
    ];
    const iceParts: Mesh[] = [];
    const snowCapParts: Mesh[] = [];
    for (let i = 0; i < icebergSpecs.length; i++) {
      const [bx, bz, rad, h, rot] = icebergSpecs[i];
      if (!this.terrain.isNavigableWater(bx, bz, 6.0)) continue;
      if (this.isNearAnyBridge(bx, bz, rad + 18)) continue;
      let inHarbor = false;
      for (const hb of ACTIVE_MAP.harborBasins) {
        if (Math.hypot(bx - hb.x, bz - hb.z) < hb.r + rad + 12) { inHarbor = true; break; }
      }
      if (inHarbor) continue;

      // Broad angular tabular glacier slab + jagged peak ridges rooted -28m into seabed (zero floating bases!)
      const slab = MeshBuilder.CreateCylinder(
        `arctic_berg_slab_${i}`,
        { diameterTop: rad * 1.48, diameterBottom: rad * 2.15, height: h * 0.42 + 28, tessellation: 7 },
        this.scene
      );
      slab.position.set(bx, (h * 0.42 - 28) * 0.5, bz);
      slab.rotation.set(0.05 * Math.sin(i), rot, 0.06 * Math.cos(i));
      slab.scaling.set(1.24, 1.0, 0.84);
      slab.material = iceMat;
      iceParts.push(slab);

      const peakA = MeshBuilder.CreateCylinder(
        `arctic_berg_pk_${i}`,
        { diameterTop: rad * 0.24, diameterBottom: rad * 1.25, height: h + 12, tessellation: 6 },
        this.scene
      );
      peakA.position.set(bx + Math.cos(rot) * rad * 0.35, (h - 12) * 0.5, bz + Math.sin(rot) * rad * 0.35);
      peakA.rotation.set(-0.10, rot + 0.85, 0.09);
      peakA.scaling.set(1.18, 1.0, 0.72);
      peakA.material = iceMat;
      iceParts.push(peakA);

      const ridgeB = MeshBuilder.CreateCylinder(
        `arctic_berg_sh2_${i}`,
        { diameterTop: rad * 0.34, diameterBottom: rad * 1.18, height: h * 0.62 + 12, tessellation: 5 },
        this.scene
      );
      ridgeB.position.set(bx - Math.cos(rot + 0.5) * rad * 0.52, (h * 0.62 - 12) * 0.5, bz - Math.sin(rot + 0.5) * rad * 0.52);
      ridgeB.rotation.set(0.08, rot + 2.0, -0.07);
      ridgeB.material = iceMat;
      iceParts.push(ridgeB);

      // Matte wind-packed snow deck perched on top of tabular glacial ledge
      const cap = MeshBuilder.CreateCylinder(
        `arctic_berg_cap_${i}`,
        { diameterTop: rad * 1.22, diameterBottom: rad * 1.44, height: 1.35, tessellation: 7 },
        this.scene
      );
      cap.position.set(bx, h * 0.42 + 0.45, bz);
      cap.rotation.set(0.04 * Math.sin(i), rot, 0.05 * Math.cos(i));
      cap.scaling.set(1.18, 1.0, 0.80);
      cap.material = snowCapMat;
      snowCapParts.push(cap);

      this.destruction.addCylinderCollider(`arctic_berg_col_${i}`, bx, bz, rad * 0.96, -28, h);
    }
    const mergedIce = this.mergeStaticGroup(iceParts, 'arctic_glacial_icebergs_merged', true, true);
    if (mergedIce) mergedIce.convertToFlatShadedMesh();
    const mergedSnowCaps = this.mergeStaticGroup(snowCapParts, 'arctic_glacial_snowcaps_merged', false, false);
    if (mergedSnowCaps) mergedSnowCaps.convertToFlatShadedMesh();

    // Procedural geodesic triangular panel seam texture for Polar Radomes (kills untextured ping-pong ball look!)
    const domeTex = new DynamicTexture('bf_arctic_geodesic_tex', 256, this.scene, true);
    const dctx = getCanvas2DContext(domeTex);
    dctx.fillStyle = '#d4dde4';
    dctx.fillRect(0, 0, 256, 256);
    dctx.strokeStyle = '#6c7c89';
    dctx.lineWidth = 2.2;
    const step = 32;
    for (let y = 0; y <= 256; y += step) {
      dctx.beginPath();
      dctx.moveTo(0, y);
      dctx.lineTo(256, y);
      dctx.stroke();
      for (let x = 0; x <= 256; x += step) {
        dctx.beginPath();
        dctx.moveTo(x, y);
        dctx.lineTo(x + step * 0.5, y + step);
        dctx.lineTo(x + step, y);
        dctx.stroke();
      }
    }
    // Subtle weather grime & polar frost streaks
    dctx.fillStyle = 'rgba(65, 80, 92, 0.14)';
    for (let i = 0; i < 18; i++) {
      dctx.fillRect((i * 37) % 256, (i * 53) % 220, 4, 28);
    }
    domeTex.update();

    const domeMat = new PBRMaterial('bf_arctic_radome_white_pbr', this.scene);
    domeMat.albedoTexture = domeTex;
    domeMat.bumpTexture = this.assets.textures.steelNor;
    domeMat.bumpTexture.level = 0.45;
    domeMat.albedoColor = new Color3(0.84, 0.88, 0.92);
    domeMat.metallic = 0.14;
    domeMat.roughness = 0.52;
    domeMat.maxSimultaneousLights = 2;

    const orangeMat = new PBRMaterial('bf_arctic_polar_orange_pbr', this.scene);
    orangeMat.albedoTexture = this.assets.textures.steelDiff;
    orangeMat.bumpTexture = this.assets.textures.steelNor;
    orangeMat.bumpTexture.level = 0.45;
    orangeMat.albedoColor = new Color3(0.78, 0.30, 0.08);
    orangeMat.metallic = 0.28;
    orangeMat.roughness = 0.58;
    orangeMat.maxSimultaneousLights = 2;

    const beaconMat = new StandardMaterial('bf_arctic_radome_beacon_mat', this.scene);
    beaconMat.emissiveColor = new Color3(1.6, 0.18, 0.12);
    beaconMat.diffuseColor = Color3.Black();
    beaconMat.disableLighting = true;

    const domeWhiteParts: Mesh[] = [];
    const domeOrangeParts: Mesh[] = [];
    const beaconParts: Mesh[] = [];
    const radomeSpots: [number, number, number][] = [
      [OBJECTIVES[0].x + 21, OBJECTIVES[0].z - 19, 7.4],
      [OBJECTIVES[5].x - 19, OBJECTIVES[5].z + 18, 6.8],
      [HQ_SPAWNS.US.x - 18, HQ_SPAWNS.US.z - 22, 7.0],
    ];
    for (let i = 0; i < radomeSpots.length; i++) {
      const [rx, rz, diam] = radomeSpots[i];
      const gy = this.terrain.getGroundHeightOnly(rx, rz);
      if (gy < 2.5) continue;
      if (!this.destruction.isCircleClear(rx, gy, rz, 8.0, diam * 0.5 + 1.0, true)) continue;
      const baseRing = MeshBuilder.CreateCylinder(
        `polar_dome_base_${i}`,
        { diameterTop: diam * 0.84, diameterBottom: diam * 0.96, height: 3.8, tessellation: 8 },
        this.scene
      );
      baseRing.position.set(rx, gy + 1.3, rz);
      baseRing.material = orangeMat;
      domeOrangeParts.push(baseRing);

      // Catwalk collar & access doorway box
      const collar = MeshBuilder.CreateCylinder(
        `polar_dome_col_${i}`,
        { diameter: diam * 0.98, height: 0.35, tessellation: 8 },
        this.scene
      );
      collar.position.set(rx, gy + 3.15, rz);
      collar.material = orangeMat;
      domeOrangeParts.push(collar);

      // True flat-faceted geodesic icosphere radome!
      const ico = MeshBuilder.CreateIcoSphere(
        `polar_dome_sph_${i}`,
        { radius: diam * 0.5, subdivisions: 2, flat: true },
        this.scene
      );
      ico.position.set(rx, gy + 2.9 + diam * 0.34, rz);
      ico.material = domeMat;
      domeWhiteParts.push(ico);

      // Aviation obstruction warning beacon on crown
      const bcn = MeshBuilder.CreateSphere(`polar_dome_bcn_${i}`, { diameter: 0.42, segments: 6 }, this.scene);
      bcn.position.set(rx, gy + 2.9 + diam * 0.86, rz);
      bcn.material = beaconMat;
      beaconParts.push(bcn);

      this.destruction.addCylinderCollider(`polar_dome_col_${i}`, rx, rz, diam * 0.48, gy - 0.5, gy + diam + 3.5);
    }
    this.mergeStaticGroup(domeWhiteParts, 'arctic_radomes_white_merged', true, true);
    this.mergeStaticGroup(domeOrangeParts, 'arctic_radomes_orange_merged', false, true);
    this.mergeStaticGroup(beaconParts, 'arctic_radomes_beacon_merged', false, false);
  }

  /** Crimson Canyon signature landmarks: Collider-clear Oil Refinery tanks + pipe-rack stanchions + live flare flame + bridge-clear Red-Rock Mesas! */
  private buildDesertLandmarks(): void {
    const tankSteelMat = new PBRMaterial('bf_desert_refinery_steel_pbr', this.scene);
    tankSteelMat.albedoTexture = this.assets.textures.steelDiff;
    tankSteelMat.albedoColor = new Color3(0.74, 0.70, 0.64);
    tankSteelMat.bumpTexture = this.assets.textures.steelNor;
    tankSteelMat.bumpTexture.level = 0.52;
    tankSteelMat.metallic = 0.48;
    tankSteelMat.roughness = 0.54;
    tankSteelMat.maxSimultaneousLights = 2;

    const hazardMat = new PBRMaterial('bf_desert_refinery_hazard_pbr', this.scene);
    hazardMat.albedoTexture = this.assets.textures.steelDiff;
    hazardMat.albedoColor = new Color3(0.72, 0.22, 0.11);
    hazardMat.metallic = 0.24;
    hazardMat.roughness = 0.60;
    hazardMat.maxSimultaneousLights = 2;

    const steelParts: Mesh[] = [];
    const hazardParts: Mesh[] = [];
    // Place cylindrical Oil Refinery tanks on clear industrial fringes outside Refinery C & Pipeline Yard F!
    const tankSpots: [number, number, number, number][] = [
      [OBJECTIVES[2].x - 32, OBJECTIVES[2].z + 24, 10.6, 8.8],
      [OBJECTIVES[2].x + 32, OBJECTIVES[2].z + 24, 10.6, 8.8],
      [OBJECTIVES[2].x - 32, OBJECTIVES[2].z - 22, 9.2, 8.0],
      [OBJECTIVES[2].x + 32, OBJECTIVES[2].z - 22, 9.2, 8.0],
      [OBJECTIVES[5].x + 25, OBJECTIVES[5].z - 22, 9.6, 8.2],
      [OBJECTIVES[5].x - 25, OBJECTIVES[5].z + 22, 9.6, 8.2],
      [OBJECTIVES[5].x + 24, OBJECTIVES[5].z + 22, 9.0, 7.8],
      [OBJECTIVES[5].x - 24, OBJECTIVES[5].z - 22, 9.0, 7.8],
    ];
    for (let i = 0; i < tankSpots.length; i++) {
      const [tx, tz, diam, h] = tankSpots[i];
      const gy = this.terrain.getGroundHeightOnly(tx, tz);
      if (gy < 2.4) continue;
      if (this.isNearAnyBridge(tx, tz, diam * 0.5 + 8)) continue;
      if (!this.destruction.isCircleClear(tx, gy, tz, h + 1.0, diam * 0.54 + 1.2, true)) continue;
      const body = MeshBuilder.CreateCylinder(
        `refinery_tank_${i}`,
        { diameter: diam, height: h + 2.2, tessellation: 14 },
        this.scene
      );
      body.position.set(tx, gy + h * 0.5 - 1.1, tz);
      body.material = tankSteelMat;
      steelParts.push(body);

      // Conical riveted storage tank dome roof
      const domeRoof = MeshBuilder.CreateCylinder(
        `refinery_roof_${i}`,
        { diameterTop: diam * 0.16, diameterBottom: diam + 0.25, height: 1.45, tessellation: 14 },
        this.scene
      );
      domeRoof.position.set(tx, gy + h + 0.65, tz);
      domeRoof.material = tankSteelMat;
      steelParts.push(domeRoof);

      const stripe = MeshBuilder.CreateCylinder(
        `refinery_stripe_${i}`,
        { diameter: diam + 0.18, height: 1.15, tessellation: 14 },
        this.scene
      );
      stripe.position.set(tx, gy + h * 0.72, tz);
      stripe.material = hazardMat;
      hazardParts.push(stripe);

      this.destruction.addCylinderCollider(`refinery_tank_col_${i}`, tx, tz, diam * 0.52, gy - 0.5, gy + h + 1.2);
    }

    // Overhead steel refinery pipeline bridge + grounded vertical steel H-bent support stanchions (ZERO floating pipes!)
    const cY = this.terrain.getGroundHeightOnly(OBJECTIVES[2].x, OBJECTIVES[2].z);
    for (const pz of [-24, 24]) {
      const pipe = MeshBuilder.CreateCylinder(
        `refinery_pipe_${pz}`,
        { diameter: 1.25, height: 54, tessellation: 10 },
        this.scene
      );
      pipe.position.set(OBJECTIVES[2].x, cY + 7.2, OBJECTIVES[2].z + pz);
      pipe.rotation.z = Math.PI * 0.5;
      pipe.material = tankSteelMat;
      steelParts.push(pipe);

      for (const sx of [-16, 0, 16]) {
        const stX = OBJECTIVES[2].x + sx;
        const stZ = OBJECTIVES[2].z + pz;
        const stY = this.terrain.getGroundHeightOnly(stX, stZ);
        if (stY < 1.5) continue;
        const postH = Math.max(4.5, cY + 7.2 - stY + 1.2);
        const post = MeshBuilder.CreateBox(`refinery_stanchion_${pz}_${sx}`, { width: 0.42, height: postH, depth: 0.42 }, this.scene);
        post.position.set(stX, stY + postH * 0.5 - 0.8, stZ);
        post.material = tankSteelMat;
        steelParts.push(post);
      }
    }

    // Vertical cracking flare stack at Crimson Refinery C with LIVE burning gas flare plume!
    const fx = OBJECTIVES[2].x + 34;
    const fz = OBJECTIVES[2].z;
    const fy = this.terrain.getGroundHeightOnly(fx, fz);
    if (fy >= 2.2) {
      const stack = MeshBuilder.CreateCylinder(
        'refinery_flare_stack',
        { diameterTop: 0.85, diameterBottom: 2.1, height: 26, tessellation: 10 },
        this.scene
      );
      stack.position.set(fx, fy + 12.2, fz);
      stack.material = hazardMat;
      hazardParts.push(stack);
      this.destruction.addCylinderCollider('refinery_stack_col', fx, fz, 1.35, fy - 0.5, fy + 25.5);

      const flarePos = new Vector3(fx, fy + 25.4, fz);
      const flarePlume = this.vfx.spawnPersistentSmokePlume(flarePos, 0.72);
      this.ambientPlumes.push({ pos: flarePos, smoke: flarePlume.smoke, fire: flarePlume.fire, active: true });
    }

    this.mergeStaticGroup(steelParts, 'desert_refinery_steel_merged', true, true, 0.28);
    this.mergeStaticGroup(hazardParts, 'desert_refinery_hazard_merged', false, true);

    // 18 towering Red-Rock Sandstone Buttes & Sea-Stacks strictly in open gulf pockets (100% clear of ALL bridges & harbors!)
    const mesaMat = new PBRMaterial('bf_desert_redrock_mesa_pbr', this.scene);
    mesaMat.albedoTexture = this.assets.textures.cliffDiff;
    mesaMat.bumpTexture = this.assets.textures.cliffNor;
    mesaMat.bumpTexture.level = 0.88;
    mesaMat.albedoColor = new Color3(0.76, 0.36, 0.22);
    mesaMat.metallic = 0.0;
    mesaMat.roughness = 0.95;
    mesaMat.maxSimultaneousLights = 2;

    const mesaSpots: [number, number, number, number, number][] = [
      [-190, -245, 22, 30, 0.3],
      [205, 255, 24, 32, 1.4],
      [-230, 240, 21, 29, 0.8],
      [215, -245, 22, 31, 2.1],
      [-210, -10, 14, 21, 0.5],
      [215, 10, 14, 22, 1.9],
      [-10, -245, 15, 23, 1.2],
      [10, 250, 15, 23, 2.5],
      [-490, -280, 23, 32, 0.4],
      [485, 260, 23, 33, 1.7],
      [-650, -340, 26, 36, 2.8],
      [645, 340, 26, 36, 0.9],
      [-640, 490, 25, 35, 1.1],
      [640, -490, 25, 34, 2.3],
      [-255, -650, 24, 33, 0.6],
      [265, 650, 24, 34, 1.8],
      [-665, -25, 22, 31, 2.6],
      [675, 25, 22, 30, 0.2],
    ];
    const mesaParts: Mesh[] = [];
    for (let i = 0; i < mesaSpots.length; i++) {
      const [mx, mz, rad, h, rot] = mesaSpots[i];
      if (!this.terrain.isNavigableWater(mx, mz, 5.0)) continue;
      if (this.isNearAnyBridge(mx, mz, rad + 18)) continue;
      let inHarbor = false;
      for (const hb of ACTIVE_MAP.harborBasins) {
        if (Math.hypot(mx - hb.x, mz - hb.z) < hb.r + rad + 12) { inHarbor = true; break; }
      }
      if (inHarbor) continue;
      // Stepped terraced angular sandstone canyon mesa anchored -28m into seabed (solid even for deep submarines!)
      const tier1 = MeshBuilder.CreateCylinder(
        `redrock_mesa_base_${i}`,
        { diameterTop: rad * 1.48, diameterBottom: rad * 2.38, height: h * 0.48 + 28, tessellation: 9 },
        this.scene
      );
      tier1.position.set(mx, (h * 0.48 - 28) * 0.5, mz);
      tier1.rotation.y = rot;
      tier1.scaling.set(1.22, 1.0, 0.82);
      tier1.material = mesaMat;
      mesaParts.push(tier1);

      const tier2 = MeshBuilder.CreateCylinder(
        `redrock_mesa_mid_${i}`,
        { diameterTop: rad * 1.12, diameterBottom: rad * 1.44, height: h * 0.34, tessellation: 9 },
        this.scene
      );
      tier2.position.set(mx + Math.cos(rot) * rad * 0.14, h * 0.48 + h * 0.15, mz + Math.sin(rot) * rad * 0.14);
      tier2.rotation.y = rot + 0.35;
      tier2.scaling.set(1.16, 1.0, 0.86);
      tier2.material = mesaMat;
      mesaParts.push(tier2);

      const tier3 = MeshBuilder.CreateCylinder(
        `redrock_mesa_cap_${i}`,
        { diameterTop: rad * 0.84, diameterBottom: rad * 1.02, height: h * 0.24, tessellation: 8 },
        this.scene
      );
      tier3.position.set(mx - Math.cos(rot) * rad * 0.10, h * 0.80 + h * 0.10, mz - Math.sin(rot) * rad * 0.10);
      tier3.rotation.y = rot + 0.7;
      tier3.scaling.set(1.10, 1.0, 0.88);
      tier3.material = mesaMat;
      mesaParts.push(tier3);

      this.destruction.addCylinderCollider(`redrock_mesa_col_${i}`, mx, mz, rad * 0.98, -28, h);
    }
    const mergedMesas = this.mergeStaticGroup(mesaParts, 'desert_redrock_mesas_merged', true, true, 0.14);
    if (mergedMesas) mergedMesas.convertToFlatShadedMesh();
  }

  /** Concrete Naval Base Harbor Piers with Mooring Bollards & Pilings for US & RU Naval Fleets (2 merged draw calls!) */
  private buildNavalPiers(): void {
    const concBatch = { pos: [] as number[], norm: [] as number[], uv: [] as number[], idx: [] as number[] };
    const steelBatch = { pos: [] as number[], norm: [] as number[], uv: [] as number[], idx: [] as number[] };

    for (const team of ['US', 'RU'] as const) {
      const berth = NAVAL_BERTHS[team].pier;
      const cosR = Math.cos(berth.rotY);
      const sinR = Math.sin(berth.rotY);

      this.pushBatchBox(concBatch, berth.x, 0, berth.z, cosR, sinR, 0, 0.75, 0, 32, 1.4, 8.4);

      for (const px of [-12, -4, 4, 12]) {
        for (const pz of [-3.2, 3.2]) {
          this.pushBatchCylinder(concBatch, berth.x, 0, berth.z, cosR, sinR, px, -6.5, pz, 0.9, 14, 8);
        }
        for (const pz of [-3.7, 3.7]) {
          this.pushBatchCylinder(steelBatch, berth.x, 0, berth.z, cosR, sinR, px, 1.72, pz, 0.36, 0.62, 8);
        }
      }

      this.destruction.addStaticCollider(`naval_pier_col_${team}`, berth.x, -1.35, berth.z, 31.8, 4.8, 8.2, berth.rotY);
    }

    this.uploadGeoBatch(concBatch, 'naval_piers_concrete_merged', this.concreteMat, true, true, 0.35, false);
    this.uploadGeoBatch(steelBatch, 'naval_piers_steel_merged', this.darkMetalMat, false, false, 0, false);
  }

  /**
   * Generates an ultra-fine, sharp alpha-tested 512x512 Caspian Conifer Spruce Needle Twig texture
   * with ragged airy dark-to-olive spruce needle shoots (65% open air gaps — ZERO solid fern paddles!)
   * and alpha-dilated conifer RGB padding so mipmaps stay crisp at any distance!
   */
  private createPineBoughTexture(): Texture {
    const biome = ACTIVE_MAP.biome;
    const padR = biome === 'arctic' ? 76 : biome === 'desert' ? 88 : 52;
    const padG = biome === 'arctic' ? 104 : biome === 'desert' ? 84 : 84;
    const padB = biome === 'arctic' ? 108 : biome === 'desert' ? 50 : 38;
    return this.createAlphaDilatedTexture(
      `pine_bough_${biome}`,
      `caspian_pine_bough_${biome}_tex`,
      512,
      (ctx) => {

    const drawNeedleTwig = (cx: number, cy: number, angle: number, len: number, width: number, seedVal: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      // Dark woody conifer branch spine
      ctx.strokeStyle = '#332417';
      ctx.lineWidth = Math.max(1.8, width * 0.068);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -len);
      ctx.stroke();

      let s = seedVal;
      const rnd = () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
      };
      const biome = ACTIVE_MAP.biome;
      // Multi-depth 3D-shaded spruce needles: deep woody shadow core -> sunlit biome-accurate needle tips!
      const count = Math.round(len * 2.15);
      for (let i = 0; i < count; i++) {
        const t = i / count;
        if (rnd() < 0.20) continue; // Airy natural gaps break up solid triangular paper silhouettes
        const y = -t * len;
        const taper = Math.sin(Math.min(1, t * 1.12) * Math.PI * 0.88) * 0.86 + 0.16;
        for (const side of [-1, 1]) {
          if (rnd() < 0.18) continue;
          const nLen = width * taper * (0.35 + rnd() * 0.85);
          const nAng = side * (0.28 + rnd() * 0.82);
          const ex = Math.sin(nAng) * nLen;
          const ey = y - Math.cos(nAng) * nLen;
          const sunLit = 0.56 + t * 0.52 + (rnd() - 0.5) * 0.34;
          const grad = ctx.createLinearGradient(0, y, ex, ey);
          if (biome === 'arctic') {
            // Deep blue-spruce conifer base -> frost-dusted snow-tipped outer boughs!
            const frostedTip = t > 0.36 && rnd() < 0.52;
            grad.addColorStop(0.0, `rgb(${Math.round(24 * sunLit)},${Math.round(44 * sunLit)},${Math.round(42 * sunLit)})`);
            grad.addColorStop(0.58, `rgb(${Math.round(52 * sunLit)},${Math.round(84 * sunLit)},${Math.round(78 * sunLit)})`);
            grad.addColorStop(
              1.0,
              frostedTip
                ? `rgb(${Math.min(235, Math.round(188 * sunLit))},${Math.min(242, Math.round(204 * sunLit))},${Math.min(248, Math.round(216 * sunLit))})`
                : `rgb(${Math.min(165, Math.round(96 * sunLit))},${Math.min(192, Math.round(128 * sunLit))},${Math.min(188, Math.round(126 * sunLit))})`
            );
          } else if (biome === 'desert') {
            // Dry sun-baked olive-khaki desert juniper/cypress needles
            grad.addColorStop(0.0, `rgb(${Math.round(38 * sunLit)},${Math.round(40 * sunLit)},${Math.round(22 * sunLit)})`);
            grad.addColorStop(0.55, `rgb(${Math.round(78 * sunLit)},${Math.round(76 * sunLit)},${Math.round(42 * sunLit)})`);
            grad.addColorStop(1.0, `rgb(${Math.min(182, Math.round(118 * sunLit))},${Math.min(170, Math.round(112 * sunLit))},${Math.min(108, Math.round(64 * sunLit))})`);
          } else {
            // Deep shadowed inner needle base -> sunlit warm olive-spruce needle tip
            grad.addColorStop(0.0, `rgb(${Math.round(24 * sunLit)},${Math.round(40 * sunLit)},${Math.round(20 * sunLit)})`);
            grad.addColorStop(0.55, `rgb(${Math.round(48 * sunLit)},${Math.round(80 * sunLit)},${Math.round(36 * sunLit)})`);
            grad.addColorStop(1.0, `rgb(${Math.min(165, Math.round(86 * sunLit))},${Math.min(190, Math.round(118 * sunLit))},${Math.min(98, Math.round(50 * sunLit))})`);
          }
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.15 + rnd() * 1.05;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(ex, ey);
          ctx.stroke();
        }
      }
      ctx.restore();
    };

    // Organic asymmetric spruce bough spray + 2nd-order feathered outer sub-shoots (eliminates paper-cutout edges!)
    drawNeedleTwig(256, 496, 0.03, 456, 62, 101);
    drawNeedleTwig(256, 444, -0.82, 224, 46, 202);
    drawNeedleTwig(256, 428, 0.76, 234, 46, 303);
    drawNeedleTwig(192, 392, -1.12, 118, 30, 1212);
    drawNeedleTwig(322, 382, 1.08, 122, 30, 1313);
    drawNeedleTwig(256, 356, -0.68, 208, 44, 404);
    drawNeedleTwig(256, 338, 0.64, 200, 42, 505);
    drawNeedleTwig(198, 298, -0.96, 106, 28, 1414);
    drawNeedleTwig(314, 288, 0.94, 104, 28, 1515);
    drawNeedleTwig(256, 266, -0.60, 174, 40, 606);
    drawNeedleTwig(256, 248, 0.56, 178, 38, 707);
    drawNeedleTwig(256, 182, -0.50, 132, 34, 808);
    drawNeedleTwig(256, 168, 0.48, 124, 32, 909);
    drawNeedleTwig(256, 108, -0.40, 86, 28, 1010);
    drawNeedleTwig(256, 98, 0.38, 82, 26, 1111);

      },
      (d) => {
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 20) {
            d[i] = padR;
            d[i + 1] = padG;
            d[i + 2] = padB;
          }
        }
      }
    );
  }

  /** Generates a rich 512x512 Golden-Autumn Caspian Birch / Poplar deciduous leaf cluster alpha texture! */
  private createAutumnLeafClusterTexture(): Texture {
    return this.createAlphaDilatedTexture(
      'autumn_leaf',
      'caspian_birch_leaves_tex',
      512,
      (ctx) => {
        let s = 314159;
        const rnd = () => {
          s = (s * 1664525 + 1013904223) >>> 0;
          return s / 4294967296;
        };

        ctx.strokeStyle = '#3b2e22';
        ctx.lineCap = 'round';
        for (let b = 0; b < 7; b++) {
          const ang = -1.1 + b * 0.36 + (rnd() - 0.5) * 0.16;
          const len = 180 + rnd() * 210;
          ctx.lineWidth = 4.2 - b * 0.25;
          ctx.beginPath();
          ctx.moveTo(256, 485);
          ctx.quadraticCurveTo(256 + Math.sin(ang) * len * 0.45, 485 - len * 0.5, 256 + Math.sin(ang) * len, 485 - Math.cos(ang) * len);
          ctx.stroke();
        }

        const palette = [
          [196, 148, 48],
          [172, 118, 38],
          [148, 84, 34],
          [122, 134, 52],
          [214, 172, 66],
          [96, 114, 46],
        ];
        for (let i = 0; i < 620; i++) {
          const a = rnd() * Math.PI * 2;
          const rad = Math.pow(rnd(), 0.58) * 224;
          const lx = 256 + Math.cos(a) * rad * 0.96;
          const ly = 248 + Math.sin(a) * rad * 0.92;
          if (lx < 16 || lx > 496 || ly < 16 || ly > 496) continue;
          const col = palette[Math.floor(rnd() * palette.length)];
          const v = 0.84 + rnd() * 0.34;
          const r = Math.min(232, Math.round(col[0] * v));
          const g = Math.min(196, Math.round(col[1] * v));
          const b = Math.min(98, Math.round(col[2] * v));
          const len = 7.5 + rnd() * 10.5;
          const wid = len * (0.48 + rnd() * 0.16);
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(rnd() * Math.PI * 2);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.beginPath();
          ctx.moveTo(-len * 0.85, 0);
          ctx.quadraticCurveTo(-len * 0.25, -wid, len * 0.35, -wid * 0.52);
          ctx.lineTo(len, 0);
          ctx.lineTo(len * 0.35, wid * 0.52);
          ctx.quadraticCurveTo(-len * 0.25, wid, -len * 0.85, 0);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = `rgba(${Math.min(255, r + 32)},${Math.min(240, g + 28)},${Math.min(160, b + 20)},0.34)`;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(-len * 0.65, 0);
          ctx.lineTo(len * 0.72, 0);
          ctx.stroke();
          ctx.restore();
        }
      },
      (d) => {
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 140) {
            d[i] = 152;
            d[i + 1] = 114;
            d[i + 2] = 44;
            if (d[i + 3] < 88) d[i + 3] = 0;
          }
        }
      }
    );
  }

  /**
   * Builds a Frostbite/Battlefield-style Caspian Conifer Pine Forest using Thin Instances:
   * - Organic irregular tilted branch geometry (ZERO horizontal pancake discs!)
   * - Spherical Frostbite foliage normals + per-instance color buffer variation!
   * - Renders 190 trees in just 2 GPU draw calls!
   */
  private buildThinInstancedPineForest(
    transforms: { pos: Vector3; rotY: number; scale: number; collider?: CylinderCollider }[]
  ): void {
    if (transforms.length === 0) return;

    const barkMat = new PBRMaterial('caspian_pine_bark_pbr', this.scene);
    barkMat.albedoTexture = this.assets.textures.barkDiff.clone();
    barkMat.bumpTexture = this.assets.textures.barkNor.clone();
    barkMat.bumpTexture.level = 0.85;
    if (barkMat.albedoTexture instanceof Texture) {
      barkMat.albedoTexture.uScale = 1.5;
      barkMat.albedoTexture.vScale = 4.0;
    }
    barkMat.albedoColor = new Color3(0.54, 0.46, 0.36);
    barkMat.metallic = 0.0;
    barkMat.roughness = 0.93;

    const trunk = MeshBuilder.CreateCylinder(
      'caspian_pine_trunk_master',
      { diameterBottom: 0.76, diameterTop: 0.11, height: 13.6, tessellation: 8 },
      this.scene
    );
    trunk.position.y = 6.8;
    trunk.bakeCurrentTransformIntoVertices();
    trunk.material = barkMat;

    const needleTex = this.createPineBoughTexture();
    const foliageMat = new PBRMaterial('caspian_pine_foliage_pbr', this.scene);
    foliageMat.albedoTexture = needleTex;
    foliageMat.useAlphaFromAlbedoTexture = true;
    foliageMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    foliageMat.alphaCutOff = 0.36;
    foliageMat.backFaceCulling = false;
    foliageMat.metallic = 0.0;
    foliageMat.roughness = 0.94;
    foliageMat.specularIntensity = 0.08; // Soft matte pine needles without glare blowout
    foliageMat.environmentIntensity = 0.44;
    foliageMat.albedoColor =
      ACTIVE_MAP.biome === 'arctic'
        ? new Color3(0.76, 0.88, 0.96)
        : ACTIVE_MAP.biome === 'desert'
        ? new Color3(0.68, 0.66, 0.44)
        : new Color3(0.76, 0.86, 0.64);

    // Organic asymmetric drooping & swept conifer clusters (varied pitch/roll/height -> ZERO stacked horizontal discs!)
    const boughParts: Mesh[] = [];
    let s = 55109;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const tiers = [
      { y: 2.9, count: 7, r: 3.1, len: 3.9, w: 3.0, droop: 1.12 },
      { y: 4.6, count: 7, r: 2.75, len: 3.6, w: 2.7, droop: 1.05 },
      { y: 6.3, count: 6, r: 2.4, len: 3.2, w: 2.45, droop: 0.98 },
      { y: 8.0, count: 6, r: 1.95, len: 2.85, w: 2.15, droop: 0.90 },
      { y: 9.7, count: 5, r: 1.5, len: 2.4, w: 1.8, droop: 0.82 },
      { y: 11.3, count: 5, r: 0.98, len: 1.95, w: 1.45, droop: 0.68 },
      { y: 12.8, count: 4, r: 0.52, len: 1.55, w: 1.15, droop: 0.46 },
    ];
    let bIdx = 0;
    for (let t = 0; t < tiers.length; t++) {
      const tier = tiers[t];
      for (let k = 0; k < tier.count; k++) {
        const ang = (k / tier.count) * Math.PI * 2 + t * 0.89 + (rnd() - 0.5) * 0.52;
        const sc = 0.78 + rnd() * 0.42;
        const card = MeshBuilder.CreatePlane(`pine_bough_${bIdx++}`, { width: tier.w * sc, height: tier.len * sc }, this.scene);
        const pivot = new TransformNode(`pb_piv_${bIdx}`, this.scene);
        pivot.position.set(0, tier.y + (rnd() - 0.5) * 0.85, 0);
        pivot.rotation.y = ang;
        card.parent = pivot;
        card.position.set(0, 0, tier.r * (0.42 + rnd() * 0.26));
        card.rotation.x = tier.droop + (rnd() - 0.5) * 0.48;
        card.rotation.z = (rnd() - 0.5) * 0.85;
        card.material = foliageMat;
        pivot.computeWorldMatrix(true);
        card.computeWorldMatrix(true);
        card.setParent(null);
        card.bakeCurrentTransformIntoVertices();
        pivot.dispose();
        boughParts.push(card);
      }
    }
    // Inner organic crossed vertical needle volume
    for (let k = 0; k < 3; k++) {
      const inner = MeshBuilder.CreatePlane(`pine_inner_${k}`, { width: 3.8, height: 10.2 }, this.scene);
      inner.position.set(0, 8.4, 0);
      inner.rotation.y = (k * Math.PI) / 3 + 0.25;
      inner.material = foliageMat;
      inner.bakeCurrentTransformIntoVertices();
      boughParts.push(inner);
    }

    const canopy = Mesh.MergeMeshes(boughParts, true, true, undefined, false, false)!;
    canopy.name = 'caspian_pine_canopy_master';
    canopy.material = foliageMat;

    // Frostbite Spherical Foliage Normals (soft golden-hour sunlit canopy volume, zero black undersides!)
    const cPos = canopy.getVerticesData(VertexBuffer.PositionKind);
    if (cPos) {
      const sNorm = new Float32Array(cPos.length);
      for (let i = 0; i < cPos.length; i += 3) {
        const nx = cPos[i];
        const ny = (cPos[i + 1] - 5.5) * 0.55 + 2.8;
        const nz = cPos[i + 2];
        const len = Math.hypot(nx, ny, nz) || 1;
        sNorm[i] = nx / len;
        sNorm[i + 1] = ny / len;
        sNorm[i + 2] = nz / len;
      }
      canopy.setVerticesData(VertexBuffer.NormalKind, sNorm, false);
    }

    // Partition conifer pines by island so Babylon frustum-culls off-screen islands AND shadow-culls distant forests!
    const pineByIsl = new Map<string, typeof transforms>();
    for (let i = 0; i < transforms.length; i++) {
      const tr = transforms[i];
      const gid = this.terrain.getIslandIdAt(tr.pos.x, tr.pos.z);
      let arr = pineByIsl.get(gid);
      if (!arr) { arr = []; pineByIsl.set(gid, arr); }
      arr.push(tr);
    }
    if (trunk.material instanceof PBRMaterial) trunk.material.maxSimultaneousLights = 2;
    if (canopy.material instanceof PBRMaterial) canopy.material.maxSimultaneousLights = 2;

    const mat = new Matrix();
    const tmpSc = new Vector3();
    const tmpQ = new Quaternion();
    const pineChunks: [string, typeof transforms, Mesh, Mesh][] = [];
    let firstPine = true;
    for (const [gid, list] of pineByIsl) {
      let tMesh: Mesh;
      let cMesh: Mesh;
      if (firstPine) {
        tMesh = trunk;
        cMesh = canopy;
        tMesh.name = `caspian_pine_trunk_${gid}`;
        cMesh.name = `caspian_pine_canopy_${gid}`;
      } else {
        tMesh = trunk.clone(`caspian_pine_trunk_${gid}`, null, true)!;
        tMesh.makeGeometryUnique();
        tMesh.material = trunk.material;
        cMesh = canopy.clone(`caspian_pine_canopy_${gid}`, null, true)!;
        cMesh.makeGeometryUnique();
        cMesh.material = canopy.material;
      }
      firstPine = false;
      pineChunks.push([gid, list, tMesh, cMesh]);
    }
    let gPineIdx = 0;
    for (const [, list, tMesh, cMesh] of pineChunks) {

      const buf = new Float32Array(list.length * 16);
      const colBuf = new Float32Array(list.length * 4);
      const treeEntries: {
        instanceIndex: number;
        pos: Vector3;
        rotY: number;
        scaleX: number;
        scaleY: number;
        scaleZ: number;
        collider: CylinderCollider;
      }[] = [];
      for (let i = 0; i < list.length; i++) {
        const gi = gPineIdx++;
        const tr = list[i];
        const hVar = 0.85 + ((gi * 19) % 11) * 0.035;
        const sx = tr.scale * (0.9 + (gi % 5) * 0.05);
        const sy = tr.scale * hVar;
        const sz = tr.scale * (0.9 + ((gi * 3) % 5) * 0.05);
        tmpSc.set(sx, sy, sz);
        Quaternion.RotationYawPitchRollToRef(tr.rotY, ((gi % 5) - 2) * 0.018, (((gi * 3) % 5) - 2) * 0.018, tmpQ);
        Matrix.ComposeToRef(tmpSc, tmpQ, tr.pos, mat);
        mat.copyToArray(buf, i * 16);
        if (tr.collider) {
          treeEntries.push({ instanceIndex: i, pos: tr.pos, rotY: tr.rotY, scaleX: sx, scaleY: sy, scaleZ: sz, collider: tr.collider });
        }
        const tint = 0.82 + ((gi * 37) % 10) * 0.032;
        const warm = ((gi * 13) % 7) * 0.022;
        colBuf[i * 4] = Math.min(1.12, tint + warm);
        colBuf[i * 4 + 1] = Math.min(1.12, tint * 1.05);
        colBuf[i * 4 + 2] = Math.min(0.98, tint * 0.88);
        colBuf[i * 4 + 3] = 1.0;
      }

      tMesh.thinInstanceSetBuffer('matrix', buf, 16, false);
      cMesh.thinInstanceSetBuffer('matrix', buf, 16, false);
      cMesh.thinInstanceSetBuffer('color', colBuf, 4, true);

      for (const master of [tMesh, cMesh]) {
        master.thinInstanceRefreshBoundingInfo(true);
        master.receiveShadows = true;
        master.isPickable = false;
        master.alwaysSelectAsActiveMesh = false;
        master.freezeWorldMatrix();
        this.aboveWaterWorldMeshes.push(master);
      }
      const tbs = tMesh.getBoundingInfo().boundingSphere;
      this.distantTrunkChunks.push({ mesh: tMesh, cx: tbs.centerWorld.x, cz: tbs.centerWorld.z, cullR: tbs.radiusWorld });
      this.shadowCasters.push(cMesh);
      if (treeEntries.length > 0) {
        this.destruction.registerDestructibleTreeGroup([tMesh, cMesh], buf, treeEntries);
      }
    }
  }

  /**
   * 2nd Iconic Caspian Border Tree Species: Golden-Autumn Russian Birch & Poplar Forest!
   * - Soft silver-grey weathered birch bark trunk + forked upper limbs
   * - Dense 11-lobe golden-autumn deciduous leaf canopy clusters, island-partitioned for frustum & shadow culling!
   */
  private buildThinInstancedAutumnBirchForest(
    transforms: { pos: Vector3; rotY: number; scale: number; collider?: CylinderCollider }[]
  ): void {
    if (transforms.length === 0) return;

    // 1. Crisp 512x512 papery Russian Silver Birch bark (4x faster boot & VRAM than 1024x1024 with crisp lenticels!)
    const bTex = new DynamicTexture('caspian_birch_bark_tex', 512, this.scene, true);
    const bctx = getCanvas2DContext(bTex);
    const baseGrad = bctx.createLinearGradient(0, 0, 512, 0);
    baseGrad.addColorStop(0.0, '#c6bfb2');
    baseGrad.addColorStop(0.32, '#cfc9bc');
    baseGrad.addColorStop(0.65, '#beb6a6');
    baseGrad.addColorStop(1.0, '#c6bfb2');
    bctx.fillStyle = baseGrad;
    bctx.fillRect(0, 0, 512, 512);

    let bs = 88421;
    const brnd = () => {
      bs = (bs * 1664525 + 1013904223) >>> 0;
      return bs / 4294967296;
    };

    for (let i = 0; i < 160; i++) {
      const y = brnd() * 450;
      const x = brnd() * 512;
      const w = 28 + brnd() * 96;
      const h = 4 + brnd() * 12;
      const warm = brnd() < 0.36;
      const g = bctx.createLinearGradient(x - w * 0.5, y, x + w * 0.5, y);
      const col = warm ? '156, 141, 121' : '226, 221, 211';
      g.addColorStop(0.0, `rgba(${col}, 0)`);
      g.addColorStop(0.28, `rgba(${col}, 0.22)`);
      g.addColorStop(0.72, `rgba(${col}, 0.22)`);
      g.addColorStop(1.0, `rgba(${col}, 0)`);
      bctx.fillStyle = g;
      bctx.beginPath();
      bctx.ellipse(x, y, w * 0.5, h * 0.5, (brnd() - 0.5) * 0.08, 0, Math.PI * 2);
      bctx.fill();
    }

    for (let i = 0; i < 650; i++) {
      const x = brnd() * 512;
      const y = brnd() * 470;
      const len = 4 + brnd() * 18;
      bctx.strokeStyle = brnd() < 0.5 ? 'rgba(92, 84, 72, 0.14)' : 'rgba(235, 231, 222, 0.16)';
      bctx.lineWidth = 0.7 + brnd() * 0.8;
      bctx.beginPath();
      bctx.moveTo(x, y);
      bctx.lineTo(x + len, y + (brnd() - 0.5) * 1.2);
      bctx.stroke();
    }

    bctx.lineCap = 'round';
    for (let i = 0; i < 400; i++) {
      const y = brnd() * 455;
      const x = brnd() * 512;
      const w = 6 + brnd() * 28;
      const bend = (brnd() - 0.5) * 2.0;
      bctx.strokeStyle = i % 5 === 0 ? 'rgba(38, 34, 29, 0.62)' : 'rgba(72, 66, 56, 0.36)';
      bctx.lineWidth = 0.8 + brnd() * 1.4;
      bctx.beginPath();
      bctx.moveTo(x, y);
      bctx.quadraticCurveTo(x + w * 0.5, y + bend, x + w, y + (brnd() - 0.5) * 1.0);
      bctx.stroke();
    }

    for (let k = 0; k < 22; k++) {
      const kx = brnd() * 480 + 16;
      const ky = brnd() * 410 + 20;
      const rx = 6 + brnd() * 9;
      const ry = 2.5 + brnd() * 3.5;
      const kg = bctx.createRadialGradient(kx, ky, 0.5, kx, ky, rx);
      kg.addColorStop(0.0, 'rgba(34, 29, 24, 0.78)');
      kg.addColorStop(0.55, 'rgba(66, 57, 46, 0.42)');
      kg.addColorStop(1.0, 'rgba(110, 98, 82, 0)');
      bctx.save();
      bctx.translate(kx, ky);
      bctx.scale(1, ry / rx);
      bctx.fillStyle = kg;
      bctx.beginPath();
      bctx.arc(0, 0, rx, 0, Math.PI * 2);
      bctx.fill();
      bctx.restore();
    }

    const rootGrad = bctx.createLinearGradient(0, 375, 0, 512);
    rootGrad.addColorStop(0, 'rgba(56, 50, 42, 0)');
    rootGrad.addColorStop(0.52, 'rgba(48, 43, 36, 0.58)');
    rootGrad.addColorStop(1, 'rgba(34, 30, 24, 0.92)');
    bctx.fillStyle = rootGrad;
    bctx.fillRect(0, 375, 512, 137);
    for (let f = 0; f < 90; f++) {
      const fx = brnd() * 512;
      const fy = 395 + brnd() * 117;
      bctx.strokeStyle = 'rgba(24, 20, 16, 0.48)';
      bctx.lineWidth = 1.0 + brnd() * 1.6;
      bctx.beginPath();
      bctx.moveTo(fx, fy);
      bctx.lineTo(fx + (brnd() - 0.5) * 8, fy + 14 + brnd() * 28);
      bctx.stroke();
    }
    bTex.update();
    bTex.wrapU = Texture.WRAP_ADDRESSMODE;
    bTex.wrapV = Texture.CLAMP_ADDRESSMODE;
    bTex.anisotropicFilteringLevel = 4;

    const birchBarkMat = new PBRMaterial('caspian_birch_bark_pbr', this.scene);
    birchBarkMat.albedoTexture = bTex;
    const birchBump = this.assets.textures.barkNor.clone();
    birchBump.uScale = 2.0;
    birchBump.vScale = 5.0;
    birchBump.level = 0.62;
    birchBarkMat.bumpTexture = birchBump;
    birchBarkMat.albedoColor = new Color3(0.66, 0.63, 0.58);
    birchBarkMat.metallic = 0.0;
    birchBarkMat.roughness = 0.92;
    birchBarkMat.specularIntensity = 0.08;
    birchBarkMat.maxSimultaneousLights = 2;

    const trunkParts: Mesh[] = [];
    const stemPath = [
      new Vector3(0.0, -0.45, 0.0),
      new Vector3(0.04, 0.45, -0.02),
      new Vector3(0.14, 2.3, 0.06),
      new Vector3(0.08, 4.4, 0.14),
      new Vector3(-0.08, 6.6, 0.05),
      new Vector3(-0.14, 8.6, -0.06),
      new Vector3(-0.06, 10.4, -0.04),
    ];
    const stemRadii = [0.42, 0.28, 0.22, 0.18, 0.145, 0.10, 0.055];
    const mainStem = MeshBuilder.CreateTube(
      'birch_stem',
      {
        path: stemPath,
        radiusFunction: (i) => stemRadii[Math.min(i, stemRadii.length - 1)],
        tessellation: 12,
        cap: Mesh.CAP_END,
      },
      this.scene
    );
    trunkParts.push(mainStem);
    for (let r = 0; r < 3; r++) {
      const ra = (r * Math.PI * 2) / 3 + 0.35;
      const rootSpur = MeshBuilder.CreateTube(
        `birch_root_${r}`,
        {
          path: [
            new Vector3(Math.cos(ra) * 0.14, 0.32, Math.sin(ra) * 0.14),
            new Vector3(Math.cos(ra) * 0.34, 0.02, Math.sin(ra) * 0.34),
            new Vector3(Math.cos(ra) * 0.56, -0.34, Math.sin(ra) * 0.56),
          ],
          radiusFunction: (i) => (i === 0 ? 0.14 : i === 1 ? 0.10 : 0.04),
          tessellation: 6,
        },
        this.scene
      );
      trunkParts.push(rootSpur);
    }
    for (let f = 0; f < 3; f++) {
      const ang = (f * Math.PI * 2) / 3 + 0.45;
      const startY = 5.6 + f * 0.65;
      const limbPath = [
        new Vector3(-0.04, startY, 0.04),
        new Vector3(Math.cos(ang) * 0.55, startY + 1.15, Math.sin(ang) * 0.55),
        new Vector3(Math.cos(ang) * 1.18, startY + 2.45, Math.sin(ang) * 1.18),
        new Vector3(Math.cos(ang) * 1.62, startY + 3.45, Math.sin(ang) * 1.62),
      ];
      const limb = MeshBuilder.CreateTube(
        `birch_limb_${f}`,
        {
          path: limbPath,
          radiusFunction: (i) => 0.115 - i * 0.028,
          tessellation: 6,
          cap: Mesh.CAP_END,
        },
        this.scene
      );
      trunkParts.push(limb);
    }
    const birchTrunk = Mesh.MergeMeshes(trunkParts, true, true, undefined, false, false)!;
    birchTrunk.name = 'caspian_birch_trunk_master';
    birchTrunk.material = birchBarkMat;

    const leafTex = this.createAutumnLeafClusterTexture();
    const leafMat = new PBRMaterial('caspian_birch_leaves_pbr', this.scene);
    leafMat.albedoTexture = leafTex;
    leafMat.useAlphaFromAlbedoTexture = true;
    leafMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    leafMat.alphaCutOff = 0.50;
    leafMat.backFaceCulling = false;
    leafMat.metallic = 0.0;
    leafMat.roughness = 0.86;
    leafMat.specularIntensity = 0.14;
    leafMat.environmentIntensity = 0.64;
    leafMat.albedoColor = new Color3(0.92, 0.86, 0.70);
    leafMat.maxSimultaneousLights = 2;

    const crownParts: Mesh[] = [];
    const lobes = [
      { x: -0.08, y: 10.1, z: -0.04, s: 4.8 },
      { x: 1.45, y: 8.6, z: 0.9, s: 4.2 },
      { x: -1.5, y: 8.8, z: 1.0, s: 4.2 },
      { x: 0.4, y: 8.1, z: -1.6, s: 4.3 },
      { x: -1.4, y: 6.9, z: -1.2, s: 3.9 },
      { x: 1.5, y: 6.6, z: -0.9, s: 3.8 },
      { x: 0.2, y: 6.3, z: 1.4, s: 3.7 },
      { x: -0.3, y: 7.8, z: 0.1, s: 4.5 },
      { x: 1.35, y: 5.2, z: 0.75, s: 3.3 },
      { x: -1.25, y: 4.7, z: -0.65, s: 3.1 },
      { x: 0.15, y: 5.5, z: -1.25, s: 3.2 },
    ];
    let lIdx = 0;
    for (const lb of lobes) {
      for (let k = 0; k < 3; k++) {
        const card = MeshBuilder.CreatePlane(`birch_lobe_${lIdx++}`, { size: lb.s }, this.scene);
        card.position.set(lb.x, lb.y, lb.z);
        card.rotation.set(((lIdx % 3) - 1) * 0.42, (k * Math.PI) / 3 + lIdx * 0.48, (((lIdx * 7) % 3) - 1) * 0.38);
        card.material = leafMat;
        card.bakeCurrentTransformIntoVertices();
        crownParts.push(card);
      }
    }
    const birchCanopy = Mesh.MergeMeshes(crownParts, true, true, undefined, false, false)!;
    birchCanopy.name = 'caspian_birch_canopy_master';
    birchCanopy.material = leafMat;

    const bPos = birchCanopy.getVerticesData(VertexBuffer.PositionKind);
    if (bPos) {
      const sNorm = new Float32Array(bPos.length);
      for (let i = 0; i < bPos.length; i += 3) {
        const nx = bPos[i];
        const ny = (bPos[i + 1] - 7.5) * 0.65 + 2.2;
        const nz = bPos[i + 2];
        const len = Math.hypot(nx, ny, nz) || 1;
        sNorm[i] = nx / len;
        sNorm[i + 1] = ny / len;
        sNorm[i + 2] = nz / len;
      }
      birchCanopy.setVerticesData(VertexBuffer.NormalKind, sNorm, false);
    }

    // Island-partition birch groves so Babylon frustum-culls off-screen islands & shadow-culls distant islands!
    const birchByIsl = new Map<string, typeof transforms>();
    for (let i = 0; i < transforms.length; i++) {
      const tr = transforms[i];
      const gid = this.terrain.getIslandIdAt(tr.pos.x, tr.pos.z);
      let arr = birchByIsl.get(gid);
      if (!arr) { arr = []; birchByIsl.set(gid, arr); }
      arr.push(tr);
    }

    const mat = new Matrix();
    const tmpSc = new Vector3();
    const tmpQ = new Quaternion();
    const birchChunks: [string, typeof transforms, Mesh, Mesh][] = [];
    let firstBirch = true;
    for (const [gid, list] of birchByIsl) {
      let tMesh: Mesh;
      let cMesh: Mesh;
      if (firstBirch) {
        tMesh = birchTrunk;
        cMesh = birchCanopy;
        tMesh.name = `caspian_birch_trunk_${gid}`;
        cMesh.name = `caspian_birch_canopy_${gid}`;
      } else {
        tMesh = birchTrunk.clone(`caspian_birch_trunk_${gid}`, null, true)!;
        tMesh.makeGeometryUnique();
        tMesh.material = birchBarkMat;
        cMesh = birchCanopy.clone(`caspian_birch_canopy_${gid}`, null, true)!;
        cMesh.makeGeometryUnique();
        cMesh.material = leafMat;
      }
      firstBirch = false;
      birchChunks.push([gid, list, tMesh, cMesh]);
    }
    let gBirchIdx = 0;
    for (const [, list, tMesh, cMesh] of birchChunks) {

      const buf = new Float32Array(list.length * 16);
      const colBuf = new Float32Array(list.length * 4);
      const treeEntries: {
        instanceIndex: number;
        pos: Vector3;
        rotY: number;
        scaleX: number;
        scaleY: number;
        scaleZ: number;
        collider: CylinderCollider;
      }[] = [];
      for (let i = 0; i < list.length; i++) {
        const gi = gBirchIdx++;
        const tr = list[i];
        const sx = tr.scale;
        const sy = tr.scale * (0.90 + ((gi * 11) % 7) * 0.04);
        const sz = tr.scale;
        tmpSc.set(sx, sy, sz);
        Quaternion.RotationYawPitchRollToRef(tr.rotY, ((gi % 5) - 2) * 0.025, (((gi * 3) % 5) - 2) * 0.025, tmpQ);
        Matrix.ComposeToRef(tmpSc, tmpQ, tr.pos, mat);
        mat.copyToArray(buf, i * 16);
        if (tr.collider) {
          treeEntries.push({ instanceIndex: i, pos: tr.pos, rotY: tr.rotY, scaleX: sx, scaleY: sy, scaleZ: sz, collider: tr.collider });
        }
        const variant = gi % 4;
        if (variant === 0) {
          colBuf[i * 4] = 0.96; colBuf[i * 4 + 1] = 0.78; colBuf[i * 4 + 2] = 0.42; colBuf[i * 4 + 3] = 1.0;
        } else if (variant === 1) {
          colBuf[i * 4] = 0.94; colBuf[i * 4 + 1] = 0.56; colBuf[i * 4 + 2] = 0.30; colBuf[i * 4 + 3] = 1.0;
        } else if (variant === 2) {
          colBuf[i * 4] = 0.68; colBuf[i * 4 + 1] = 0.80; colBuf[i * 4 + 2] = 0.44; colBuf[i * 4 + 3] = 1.0;
        } else {
          colBuf[i * 4] = 0.88; colBuf[i * 4 + 1] = 0.72; colBuf[i * 4 + 2] = 0.38; colBuf[i * 4 + 3] = 1.0;
        }
      }

      tMesh.thinInstanceSetBuffer('matrix', buf, 16, false);
      cMesh.thinInstanceSetBuffer('matrix', buf, 16, false);
      cMesh.thinInstanceSetBuffer('color', colBuf, 4, true);

      for (const master of [tMesh, cMesh]) {
        master.thinInstanceRefreshBoundingInfo(true);
        master.receiveShadows = true;
        master.isPickable = false;
        master.alwaysSelectAsActiveMesh = false;
        master.freezeWorldMatrix();
        this.aboveWaterWorldMeshes.push(master);
      }
      const bbs = tMesh.getBoundingInfo().boundingSphere;
      this.distantTrunkChunks.push({ mesh: tMesh, cx: bbs.centerWorld.x, cz: bbs.centerWorld.z, cullR: bbs.radiusWorld });
      this.shadowCasters.push(cMesh);
      if (treeEntries.length > 0) {
        this.destruction.registerDestructibleTreeGroup([tMesh, cMesh], buf, treeEntries);
      }
    }
  }

  /**
   * Lush Fine-Bladed Windswept Caspian Meadow Grass partitioned by island with frustum + 115m distance culling!
   * Cuts per-frame grass vertices & alpha-test overdraw by 75-85% while keeping every foreground meadow lush!
   */
  private buildThinInstancedWildGrass(transforms: { pos: Vector3; rotY: number; scale: number }[]): void {
    if (transforms.length === 0) return;

    const biome = ACTIVE_MAP.biome;
    const padR = biome === 'arctic' ? 164 : biome === 'desert' ? 142 : 80;
    const padG = biome === 'arctic' ? 178 : biome === 'desert' ? 118 : 88;
    const padB = biome === 'arctic' ? 190 : biome === 'desert' ? 68 : 46;
    const tex = this.createAlphaDilatedTexture(
      `wild_grass_${biome}`,
      `caspian_wild_grass_${biome}_tex`,
      256,
      (ctx) => {
        let s = 77331;
        const rnd = () => {
          s = (s * 1664525 + 1013904223) >>> 0;
          return s / 4294967296;
        };
        const bladeCount = biome === 'arctic' ? 88 : biome === 'desert' ? 105 : 140;
        for (let i = 0; i < bladeCount; i++) {
          const bx = 8 + rnd() * 240;
          const h = (biome === 'temperate' ? 68 : 48) + rnd() * (biome === 'temperate' ? 144 : 96);
          const lean = (rnd() - 0.5) * 86;
          const g = ctx.createLinearGradient(bx, 256, bx + lean, 256 - h);
          const dry = rnd() > 0.44;
          if (biome === 'arctic') {
            g.addColorStop(0.0, 'rgb(112, 126, 138)');
            g.addColorStop(0.48, dry ? 'rgb(168, 182, 194)' : 'rgb(144, 160, 174)');
            g.addColorStop(1.0, dry ? 'rgb(218, 228, 236)' : 'rgb(196, 210, 222)');
          } else if (biome === 'desert') {
            g.addColorStop(0.0, 'rgb(106, 86, 48)');
            g.addColorStop(0.48, dry ? 'rgb(154, 128, 76)' : 'rgb(134, 114, 62)');
            g.addColorStop(1.0, dry ? 'rgb(190, 162, 102)' : 'rgb(168, 144, 86)');
          } else {
            g.addColorStop(0.0, 'rgb(64, 70, 38)');
            g.addColorStop(0.48, dry ? 'rgb(112, 102, 56)' : 'rgb(80, 92, 44)');
            g.addColorStop(1.0, dry ? 'rgb(138, 124, 68)' : 'rgb(102, 114, 54)');
          }
          ctx.strokeStyle = g;
          ctx.lineWidth = 1.1 + rnd() * 1.1;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(bx, 256);
          ctx.quadraticCurveTo(bx + lean * 0.44, 256 - h * 0.62, bx + lean, 256 - h);
          ctx.stroke();
        }
      },
      (d) => {
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 18) {
            d[i] = padR;
            d[i + 1] = padG;
            d[i + 2] = padB;
          }
        }
      }
    );

    const grassMat = new PBRMaterial('caspian_wild_grass_pbr', this.scene);
    grassMat.albedoTexture = tex;
    grassMat.useAlphaFromAlbedoTexture = true;
    grassMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    grassMat.alphaCutOff = biome === 'arctic' ? 0.42 : 0.30;
    grassMat.backFaceCulling = false;
    grassMat.metallic = 0.0;
    grassMat.roughness = 0.98;
    grassMat.specularIntensity = 0.03;
    grassMat.environmentIntensity = 0.36;
    grassMat.albedoColor =
      ACTIVE_MAP.biome === 'arctic'
        ? new Color3(0.86, 0.91, 0.95)
        : ACTIVE_MAP.biome === 'desert'
        ? new Color3(0.96, 0.78, 0.46)
        : new Color3(0.76, 0.78, 0.58);
    grassMat.maxSimultaneousLights = 2;

    const cardH = biome === 'arctic' ? 0.34 : 0.54;
    const cardY = biome === 'arctic' ? 0.13 : 0.21;
    const cards: Mesh[] = [];
    for (let k = 0; k < 3; k++) {
      const p = MeshBuilder.CreatePlane(`grass_c_${k}`, { width: biome === 'arctic' ? 1.85 : 2.35, height: cardH }, this.scene);
      p.position.y = cardY;
      p.rotation.y = (k * Math.PI) / 3;
      p.rotation.x = 0.18;
      p.material = grassMat;
      p.bakeCurrentTransformIntoVertices();
      cards.push(p);
    }
    const tuft = Mesh.MergeMeshes(cards, true, true, undefined, false, false)!;
    tuft.name = 'caspian_wild_grass_master';
    tuft.material = grassMat;

    const gPos = tuft.getVerticesData(VertexBuffer.PositionKind);
    if (gPos) {
      const upNorm = new Float32Array(gPos.length);
      for (let i = 0; i < gPos.length; i += 3) {
        upNorm[i] = 0;
        upNorm[i + 1] = 1;
        upNorm[i + 2] = 0;
      }
      tuft.setVerticesData(VertexBuffer.NormalKind, upNorm, false);
    }

    const grassByIsl = new Map<string, typeof transforms>();
    for (let i = 0; i < transforms.length; i++) {
      const tr = transforms[i];
      const gid = this.terrain.getIslandIdAt(tr.pos.x, tr.pos.z);
      let arr = grassByIsl.get(gid);
      if (!arr) { arr = []; grassByIsl.set(gid, arr); }
      arr.push(tr);
    }

    const mat = new Matrix();
    const tmpSc = new Vector3();
    const tmpQ = new Quaternion();
    const grassChunks: [string, typeof transforms, Mesh][] = [];
    let firstGrass = true;
    for (const [gid, list] of grassByIsl) {
      let chunkMesh: Mesh;
      if (firstGrass) {
        chunkMesh = tuft;
        chunkMesh.name = `caspian_wild_grass_${gid}`;
      } else {
        chunkMesh = tuft.clone(`caspian_wild_grass_${gid}`, null, true)!;
        chunkMesh.makeGeometryUnique();
        chunkMesh.material = grassMat;
      }
      firstGrass = false;
      grassChunks.push([gid, list, chunkMesh]);
    }
    let gi = 0;
    for (const [, list, chunkMesh] of grassChunks) {

      const buf = new Float32Array(list.length * 16);
      const colBuf = new Float32Array(list.length * 4);
      let sumX = 0;
      let sumZ = 0;
      for (let i = 0; i < list.length; i++) {
        const idx = gi++;
        const tr = list[i];
        sumX += tr.pos.x;
        sumZ += tr.pos.z;
        tmpSc.set(tr.scale, tr.scale * 0.86, tr.scale);
        Quaternion.RotationYawPitchRollToRef(tr.rotY, 0, 0, tmpQ);
        Matrix.ComposeToRef(tmpSc, tmpQ, tr.pos, mat);
        mat.copyToArray(buf, i * 16);
        const v = 0.78 + ((idx * 29) % 9) * 0.022;
        const ochre = ((idx * 17) % 5) * 0.028;
        colBuf[i * 4] = Math.min(0.98, v + ochre);
        colBuf[i * 4 + 1] = Math.min(0.96, v * 0.99);
        colBuf[i * 4 + 2] = Math.min(0.84, v * 0.84);
        colBuf[i * 4 + 3] = 1.0;
      }
      const cx = sumX / list.length;
      const cz = sumZ / list.length;
      let maxR = 20;
      for (let i = 0; i < list.length; i++) {
        const r = Math.hypot(list[i].pos.x - cx, list[i].pos.z - cz);
        if (r > maxR) maxR = r;
      }

      chunkMesh.thinInstanceSetBuffer('matrix', buf, 16, true);
      chunkMesh.thinInstanceSetBuffer('color', colBuf, 4, true);
      chunkMesh.thinInstanceRefreshBoundingInfo(true);
      chunkMesh.receiveShadows = true;
      chunkMesh.isPickable = false;
      chunkMesh.alwaysSelectAsActiveMesh = false;
      chunkMesh.freezeWorldMatrix();
      this.grassIslandChunks.push({ mesh: chunkMesh, cx, cz, cullR: maxR });
    }
  }

  /**
   * High-Efficiency Coastal Woodland Shrubs (16 tris/bush vs 1,817-tri ph_shrub -> saves ~640,000 verts/frame!):
   * Island-partitioned with spherical Frostbite normals, frustum culling, and 155m distance culling!
   */
  private buildThinInstancedWoodlandShrubs(transforms: { pos: Vector3; rotY: number; scale: number }[]): void {
    if (transforms.length === 0) return;

    const tex = this.createAlphaDilatedTexture(
      'woodland_shrub',
      'caspian_woodland_shrub_tex',
      256,
      (ctx) => {
        let s = 44819;
        const rnd = () => {
          s = (s * 1664525 + 1013904223) >>> 0;
          return s / 4294967296;
        };
        ctx.strokeStyle = '#3b3224';
        ctx.lineCap = 'round';
        for (let t = 0; t < 16; t++) {
          const ang = -Math.PI * 0.5 + (rnd() - 0.5) * 1.45;
          const len = 72 + rnd() * 115;
          ctx.lineWidth = 2.2 + rnd() * 2.4;
          ctx.beginPath();
          ctx.moveTo(128 + (rnd() - 0.5) * 26, 246);
          ctx.quadraticCurveTo(
            128 + Math.cos(ang) * len * 0.52,
            240 + Math.sin(ang) * len * 0.58,
            128 + Math.cos(ang) * len,
            240 + Math.sin(ang) * len
          );
          ctx.stroke();
        }
        const greens = ['#374824', '#465a2c', '#586c34', '#69783a', '#2e3d1e', '#767a3c'];
        for (let i = 0; i < 165; i++) {
          const rad = Math.sqrt(rnd()) * 102;
          const ang = -Math.PI * 0.92 + rnd() * Math.PI * 0.84;
          const lx = 128 + Math.cos(ang) * rad;
          const ly = 224 + Math.sin(ang) * rad * 0.92;
          const lw = 7 + rnd() * 11;
          const lh = 4 + rnd() * 6;
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(rnd() * Math.PI * 2);
          ctx.fillStyle = greens[Math.floor(rnd() * greens.length)];
          ctx.beginPath();
          ctx.moveTo(-lw, 0);
          ctx.quadraticCurveTo(0, -lh, lw, 0);
          ctx.quadraticCurveTo(0, lh, -lw, 0);
          ctx.fill();
          ctx.restore();
        }
      },
      (d) => {
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 20) {
            d[i] = 68;
            d[i + 1] = 84;
            d[i + 2] = 42;
          }
        }
      }
    );

    const shrubMat = new PBRMaterial('caspian_woodland_shrub_pbr', this.scene);
    shrubMat.albedoTexture = tex;
    shrubMat.useAlphaFromAlbedoTexture = true;
    shrubMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    shrubMat.alphaCutOff = 0.36;
    shrubMat.backFaceCulling = false;
    shrubMat.metallic = 0.0;
    shrubMat.roughness = 0.94;
    shrubMat.specularIntensity = 0.05;
    shrubMat.environmentIntensity = 0.44;
    shrubMat.albedoColor =
      ACTIVE_MAP.biome === 'arctic'
        ? new Color3(0.78, 0.86, 0.92)
        : ACTIVE_MAP.biome === 'desert'
        ? new Color3(0.84, 0.72, 0.48)
        : new Color3(0.84, 0.88, 0.74);
    shrubMat.maxSimultaneousLights = 2;

    const cards: Mesh[] = [];
    for (let k = 0; k < 4; k++) {
      const p = MeshBuilder.CreatePlane(`shrub_c_${k}`, { width: 1.95, height: 1.35 }, this.scene);
      p.position.y = 0.56;
      p.rotation.y = (k * Math.PI) / 4;
      p.rotation.x = k % 2 === 0 ? 0.16 : -0.14;
      p.material = shrubMat;
      p.bakeCurrentTransformIntoVertices();
      cards.push(p);
    }
    const bush = Mesh.MergeMeshes(cards, true, true, undefined, false, false)!;
    bush.name = 'caspian_woodland_shrub_master';
    bush.material = shrubMat;

    const sPos = bush.getVerticesData(VertexBuffer.PositionKind);
    if (sPos) {
      const sNorm = new Float32Array(sPos.length);
      for (let i = 0; i < sPos.length; i += 3) {
        const nx = sPos[i];
        const ny = Math.max(0.25, sPos[i + 1] + 0.35);
        const nz = sPos[i + 2];
        const len = Math.hypot(nx, ny, nz) || 1;
        sNorm[i] = nx / len;
        sNorm[i + 1] = ny / len;
        sNorm[i + 2] = nz / len;
      }
      bush.setVerticesData(VertexBuffer.NormalKind, sNorm, false);
    }

    const byIsl = new Map<string, typeof transforms>();
    for (let i = 0; i < transforms.length; i++) {
      const tr = transforms[i];
      const gid = this.terrain.getIslandIdAt(tr.pos.x, tr.pos.z);
      let arr = byIsl.get(gid);
      if (!arr) { arr = []; byIsl.set(gid, arr); }
      arr.push(tr);
    }

    const mat = new Matrix();
    const tmpSc = new Vector3();
    const tmpQ = new Quaternion();
    const shrubChunks: [string, typeof transforms, Mesh][] = [];
    let first = true;
    for (const [gid, list] of byIsl) {
      let m: Mesh;
      if (first) {
        m = bush;
        m.name = `caspian_woodland_shrub_${gid}`;
      } else {
        m = bush.clone(`caspian_woodland_shrub_${gid}`, null, true)!;
        m.makeGeometryUnique();
        m.material = shrubMat;
      }
      first = false;
      shrubChunks.push([gid, list, m]);
    }
    for (const [, list, m] of shrubChunks) {

      const buf = new Float32Array(list.length * 16);
      let sumX = 0;
      let sumZ = 0;
      for (let i = 0; i < list.length; i++) {
        const tr = list[i];
        sumX += tr.pos.x;
        sumZ += tr.pos.z;
        tmpSc.set(tr.scale, tr.scale * 0.92, tr.scale);
        Quaternion.RotationYawPitchRollToRef(tr.rotY, 0, 0, tmpQ);
        Matrix.ComposeToRef(tmpSc, tmpQ, tr.pos, mat);
        mat.copyToArray(buf, i * 16);
      }
      const cx = sumX / list.length;
      const cz = sumZ / list.length;
      let maxR = 20;
      for (let i = 0; i < list.length; i++) {
        const r = Math.hypot(list[i].pos.x - cx, list[i].pos.z - cz);
        if (r > maxR) maxR = r;
      }

      m.thinInstanceSetBuffer('matrix', buf, 16, true);
      m.thinInstanceRefreshBoundingInfo(true);
      m.receiveShadows = true;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = false;
      m.freezeWorldMatrix();
      this.shrubIslandChunks.push({ mesh: m, cx, cz, cullR: maxR });
    }
  }

  /**
   * High-Performance Island-Partitioned Thin-Instanced Multi-Species Caspian Forest,
   * Fine-Bladed Wild Meadow Grass, Woodland Shrubs, Photoscanned Poly Haven Boulders, Rocks, Barriers & Crates!
   */
  private async scatterEnvironmentThinInstances(sync = false): Promise<void> {
    const yieldFrame = () => (sync ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, 0)));
    let seed = 421337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const plumeSpots = [
      { x: OBJECTIVES[0].x + 28, z: OBJECTIVES[0].z - 22, rotY: 0.48 },
      { x: OBJECTIVES[1].x + 32, z: OBJECTIVES[1].z - 24, rotY: -0.75 },
      { x: OBJECTIVES[5].x - 26, z: OBJECTIVES[5].z + 22, rotY: 1.15 },
      { x: OBJECTIVES[6].x + 24, z: OBJECTIVES[6].z - 24, rotY: 2.25 },
    ];

    const dRot = ACTIVE_MAP.dAirfieldRot;
    const dCos = Math.cos(dRot);
    const dSin = Math.sin(dRot);
    const dObjX = OBJECTIVES[3].x;
    const dObjZ = OBJECTIVES[3].z;
    const ruAf = ACTIVE_MAP.ruAirfield;
    const ruCos = Math.cos(ruAf.rotY);
    const ruSin = Math.sin(ruAf.rotY);
    const hqList = [HQ_SPAWNS.US, HQ_SPAWNS.RU];
    const islCos = ISLAND_DEFS.map((isl) => Math.cos(isl.rot));
    const islSin = ISLAND_DEFS.map((isl) => Math.sin(isl.rot));

    const isInsideAirfieldApron = (x: number, z: number): boolean => {
      const dx = x - (dObjX + 4);
      const dz = z - (dObjZ - 4);
      if (Math.abs(dx) < 130 && Math.abs(dz) < 130) {
        const lx = dx * dCos - dz * dSin;
        const lz = dx * dSin + dz * dCos;
        if (Math.abs(lx) < 35 && Math.abs(lz) < 62) return true;
        const rdx = x - (dObjX + 12);
        const rlx = rdx * dCos - dz * dSin;
        const rlz = rdx * dSin + dz * dCos;
        if (Math.abs(rlx) < 26 && rlz > -82 && rlz < 120) return true;
      }
      const rudx = x - ruAf.x;
      const rudz = z - ruAf.z;
      if (Math.abs(rudx) > 135 || Math.abs(rudz) > 135) return false;
      const rulx = rudx * ruCos - rudz * ruSin;
      const rulz = rudx * ruSin + rudz * ruCos;
      return Math.abs(rulx) < 22 && rulz > -58 && rulz < 125;
    };

    const isNearBridge = (x: number, z: number, pad = 14): boolean => {
      for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
        const b = ARCHIPELAGO_BRIDGES[bi];
        const dx = x - b.cx;
        const dz = z - b.cz;
        const lim = b.halfSpan + pad + 14;
        if (Math.abs(dx) > lim || Math.abs(dz) > lim) continue;
        const lx = dx * b.cos - dz * b.sin;
        const lz = dx * b.sin + dz * b.cos;
        if (Math.abs(lx) < b.halfSpan + pad && Math.abs(lz) < b.deckWidth * 0.5 + pad) return true;
      }
      return false;
    };

    const isClearForProp = (x: number, z: number, minObjDist: number, checkRad = 1.5): boolean => {
      if (Math.abs(x) > MAP_HALF - 22 || Math.abs(z) > MAP_HALF - 22) return false;
      if (this.terrain.getRoadMaskFast(x, z) > 0.14) return false;
      if (isNearBridge(x, z, 11)) return false;
      if (isInsideAirfieldApron(x, z)) return false;
      for (let pi = 0; pi < plumeSpots.length; pi++) {
        const p = plumeSpots[pi];
        const dx = x - p.x;
        const dz = z - p.z;
        if (dx * dx + dz * dz < 484) return false;
      }
      const minObjSq = minObjDist * minObjDist;
      for (let oi = 0; oi < OBJECTIVES.length; oi++) {
        const obj = OBJECTIVES[oi];
        const dx = x - obj.x;
        const dz = z - obj.z;
        if (dx * dx + dz * dz < minObjSq) return false;
      }
      for (let hi = 0; hi < 2; hi++) {
        const hq = hqList[hi];
        const dx = x - hq.x;
        const dz = z - hq.z;
        if (dx * dx + dz * dz < 1764) return false;
      }
      const gy = this.terrain.getGroundHeightOnly(x, z);
      if (gy < 1.8) return false;
      if (!this.destruction.isCircleClear(x, gy, z, 5.0, checkRad, true)) return false;
      return true;
    };

    const pineList: { pos: Vector3; rotY: number; scale: number; collider?: CylinderCollider }[] = [];
    const birchList: { pos: Vector3; rotY: number; scale: number; collider?: CylinderCollider }[] = [];
    const shrubList: { pos: Vector3; rotY: number; scale: number }[] = [];
    const boulderList: { pos: Vector3; rotY: number; scale: number }[] = [];
    const rockList: { pos: Vector3; rotY: number; scale: number }[] = [];
    const grassList: { pos: Vector3; rotY: number; scale: number }[] = [];

    const tmpPt = { x: 0, z: 0 };
    const sampleIslandPoint = (marginScale = 0.84): { x: number; z: number } => {
      const idx = Math.floor(rand() * ISLAND_DEFS.length);
      const isl = ISLAND_DEFS[idx];
      const ang = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * marginScale;
      const lx = Math.cos(ang) * isl.rx * rad;
      const lz = Math.sin(ang) * isl.rz * rad;
      const c = islCos[idx];
      const s = islSin[idx];
      tmpPt.x = isl.x + lx * c + lz * s;
      tmpPt.z = isl.z - lx * s + lz * c;
      return tmpPt;
    };

    // 1. Biome-tuned Island Vegetation (Temperate Pine+Birch / Arctic Frosted Spruce / Desert Arid Oasis Junipers!)
    const maxPines = ACTIVE_MAP.biome === 'desert' ? 68 : ACTIVE_MAP.biome === 'arctic' ? 380 : 340;
    const maxBirches = ACTIVE_MAP.biome === 'temperate' ? 190 : 0;
    for (let i = 0; i < 3400; i++) {
      const pt = sampleIslandPoint(0.84);
      const x = pt.x;
      const z = pt.z;
      if (!isClearForProp(x, z, 24, 1.8)) continue;
      const y = this.terrain.getGroundHeightOnly(x, z);
      if (y < 2.6 || y > 24.5) continue;
      if (this.terrain.getNormalAtToRef(x, z, this.tmpBuildNorm).y < 0.74) continue;

      const rotY = rand() * Math.PI * 2;
      const sc = (ACTIVE_MAP.biome === 'desert' ? 0.65 : 0.80) + rand() * 0.60;
      const preferBirch = maxBirches > 0 && y < 10.5 && rand() < 0.40;
      if (preferBirch && birchList.length < maxBirches) {
        const col = this.destruction.addCylinderCollider(`tree_birch_${birchList.length + 1}`, x, z, 0.38 * sc, y - 0.5, y + 7.5);
        birchList.push({ pos: new Vector3(x, y - 0.35, z), rotY, scale: sc * 0.96, collider: col });
      } else if (pineList.length < maxPines) {
        const col = this.destruction.addCylinderCollider(`tree_pine_${pineList.length + 1}`, x, z, 0.44 * sc, y - 0.5, y + 8.5);
        pineList.push({ pos: new Vector3(x, y - 0.35, z), rotY, scale: sc, collider: col });
      }
      if (pineList.length >= maxPines && birchList.length >= maxBirches) break;
    }

    // 2. Woodland / Desert Scrub Shrubs clustered on dry island slopes
    const maxShrubs = ACTIVE_MAP.biome === 'desert' ? 185 : ACTIVE_MAP.biome === 'arctic' ? 110 : 175;
    for (let i = 0; i < 960; i++) {
      const pt = sampleIslandPoint(0.85);
      if (!isClearForProp(pt.x, pt.z, 19, 1.0)) continue;
      if (this.terrain.getRoadMaskFast(pt.x, pt.z) > 0.04) continue;
      const y = this.terrain.getGroundHeightOnly(pt.x, pt.z);
      if (y < 2.2 || y > 18.0) continue;
      if (this.terrain.getNormalAtToRef(pt.x, pt.z, this.tmpBuildNorm).y < 0.80) continue;
      shrubList.push({ pos: new Vector3(pt.x, y - 0.10, pt.z), rotY: rand() * Math.PI * 2, scale: 0.78 + rand() * 0.52 });
      if (shrubList.length >= maxShrubs) break;
    }

    // 3. Photoscanned Poly Haven Coastal Boulders (`ph_boulder`) & Drivable Scatter Rocks (`ph_rock`)
    for (let i = 0; i < 1400; i++) {
      const pt = sampleIslandPoint(0.92);
      const x = pt.x;
      const z = pt.z;
      if (this.terrain.getRoadMaskFast(x, z) > 0.04) continue;
      if (isNearBridge(x, z, 20)) continue;
      if (isInsideAirfieldApron(x, z)) continue;
      const y = this.terrain.getGroundHeightOnly(x, z);
      if (y < 0.8 || y > 18.5) continue;
      if (this.terrain.getNormalAtToRef(x, z, this.tmpBuildNorm).y < 0.84) continue;
      if (y < 3.4 || y > 10.5) {
        let tooClose = false;
        for (let oi = 0; oi < OBJECTIVES.length; oi++) {
          const obj = OBJECTIVES[oi];
          const dx = x - obj.x;
          const dz = z - obj.z;
          if (dx * dx + dz * dz < 784) { tooClose = true; break; }
        }
        if (!tooClose) {
          for (let hi = 0; hi < 2; hi++) {
            const hq = hqList[hi];
            const dx = x - hq.x;
            const dz = z - hq.z;
            if (dx * dx + dz * dz < 2304) { tooClose = true; break; }
          }
        }
        if (!tooClose && !this.destruction.isCircleClear(x, y, z, 2.5, 2.6, true)) tooClose = true;
        if (!tooClose) {
          for (let ti = 0; ti < birchList.length; ti++) {
            const tr = birchList[ti];
            const dx = x - tr.pos.x;
            const dz = z - tr.pos.z;
            if (dx * dx + dz * dz < 49) { tooClose = true; break; }
          }
        }
        if (!tooClose) {
          for (let ti = 0; ti < pineList.length; ti++) {
            const tr = pineList[ti];
            const dx = x - tr.pos.x;
            const dz = z - tr.pos.z;
            if (dx * dx + dz * dz < 49) { tooClose = true; break; }
          }
        }
        if (!tooClose) {
          const sc = 0.85 + rand() * 0.75;
          if (boulderList.length < 64 && rand() < 0.5) {
            boulderList.push({ pos: new Vector3(x, y - 0.16 * sc, z), rotY: rand() * Math.PI * 2, scale: sc });
            this.destruction.addCylinderCollider(`boulder_${boulderList.length}`, x, z, 0.52 * sc, y - 0.2, y + 1.25 * sc);
          } else if (rockList.length < 72) {
            rockList.push({ pos: new Vector3(x, y - 0.12 * sc, z), rotY: rand() * Math.PI * 2, scale: sc * 0.72 });
          }
        }
      }
      if (boulderList.length >= 64 && rockList.length >= 72) break;
    }

    // 4. Biome-density Windswept Ground Grass clustered across all 11 islands (O(1) road mask + zero-GC normals!)
    const maxGrass = ACTIVE_MAP.biome === 'temperate' ? 7800 : ACTIVE_MAP.biome === 'arctic' ? 280 : 900;
    const usPadX = HQ_SPAWNS.US.x - 18;
    const usPadZ = HQ_SPAWNS.US.z + 16;
    const ruPadX = HQ_SPAWNS.RU.x + 18;
    const ruPadZ = HQ_SPAWNS.RU.z - 16;
    for (let i = 0; i < 34000; i++) {
      const pt = sampleIslandPoint(0.86);
      const x = pt.x;
      const z = pt.z;
      const swath = Math.sin(x * 0.045) * Math.cos(z * 0.041) + Math.sin((x + z) * 0.028) * 0.5;
      if (swath < -0.25 && rand() < 0.70) continue;
      if (this.terrain.getRoadMaskFast(x, z) > 0.17) continue;
      if (isInsideAirfieldApron(x, z)) continue;
      if (isNearBridge(x, z, 8.5)) continue;
      const dux = x - usPadX;
      const duz = z - usPadZ;
      const drx = x - ruPadX;
      const drz = z - ruPadZ;
      if (dux * dux + duz * duz < 125.44 || drx * drx + drz * drz < 125.44) continue;
      const y = this.terrain.getGroundHeightOnly(x, z);
      if (y < 2.2 || y > 17.5) continue;
      if (this.terrain.getNormalAtToRef(x, z, this.tmpBuildNorm).y < 0.78) continue;
      const isCoastal = y < 4.0;
      grassList.push({
        pos: new Vector3(x, y - 0.08, z),
        rotY: rand() * Math.PI * 2,
        scale: isCoastal ? 1.14 + rand() * 0.72 : 0.90 + rand() * 0.88,
      });
      if (grassList.length >= maxGrass) break;
    }

    // 5. Destructible Poly Haven Concrete Jersey Barriers & Wooden Military Supply Crates fortifying Objectives A–G!
    const barrierList: { pos: Vector3; rotY: number; scale: number; collider: ColliderBox; centerPos: Vector3 }[] = [];
    const crateList: { pos: Vector3; rotY: number; scale: number; collider: ColliderBox; centerPos: Vector3 }[] = [];

    const tryAddBarrier = (bx: number, bz: number, rotY: number) => {
      if (this.terrain.getRoadMaskFast(bx, bz) > 0.14) return;
      if (isNearBridge(bx, bz, 8)) return;
      const by = this.terrain.getGroundHeightOnly(bx, bz);
      if (by < 2.4) return;
      if (this.terrain.getNormalAtToRef(bx, bz, this.tmpBuildNorm).y < 0.80) return;
      if (!this.destruction.isCircleClear(bx, by, bz, 1.8, 1.85, true)) return;
      const col = this.destruction.addStaticCollider(`barrier_col_${barrierList.length + 1}`, bx, by + 0.56, bz, 2.45, 1.15, 0.72, rotY);
      barrierList.push({ pos: new Vector3(bx, by - 0.08, bz), rotY, scale: 1.0, collider: col, centerPos: new Vector3(bx, by + 0.60, bz) });
    };

    const tryAddCrate = (cx: number, cz: number, rotY: number) => {
      if (this.terrain.getRoadMaskFast(cx, cz) > 0.14) return;
      if (isNearBridge(cx, cz, 8)) return;
      const cy = this.terrain.getGroundHeightOnly(cx, cz);
      if (cy < 2.4) return;
      if (this.terrain.getNormalAtToRef(cx, cz, this.tmpBuildNorm).y < 0.80) return;
      if (!this.destruction.isCircleClear(cx, cy, cz, 1.6, 1.35, true)) return;
      const col = this.destruction.addStaticCollider(`crate_col_${crateList.length + 1}`, cx, cy + 0.54, cz, 1.16, 1.05, 0.98, rotY);
      crateList.push({ pos: new Vector3(cx, cy - 0.06, cz), rotY, scale: 1.05, collider: col, centerPos: new Vector3(cx, cy + 0.56, cz) });
    };

    for (const obj of OBJECTIVES) {
      const isLevObj = Math.hypot(obj.x - LEVOLUTION_TOWER_POS.x, obj.z - LEVOLUTION_TOWER_POS.z) < 6;
      for (let k = 0; k < 6; k++) {
        const ang = (k / 6) * Math.PI * 2 + 0.35;
        const r = isLevObj ? 14.5 + (k % 2) * 4.0 : 12.5 + (k % 2) * 4.5;
        const bx = obj.x + Math.cos(ang) * r;
        const bz = obj.z + Math.sin(ang) * r;
        if (obj.id === 'D' && isInsideAirfieldApron(bx, bz)) continue;
        tryAddBarrier(bx, bz, ang + Math.PI * 0.5);
      }
      for (let k = 0; k < 3; k++) {
        const ang = (k / 3) * Math.PI * 2 + 1.1;
        const r = isLevObj ? 12.8 : 9.2;
        const cx = obj.x + Math.cos(ang) * r;
        const cz = obj.z + Math.sin(ang) * r;
        if (obj.id === 'D' && isInsideAirfieldApron(cx, cz)) continue;
        tryAddCrate(cx, cz, ang);
      }
    }

    const getIsl = (x: number, z: number) => this.terrain.getIslandIdAt(x, z);
    this.buildThinInstancedPineForest(pineList);
    await yieldFrame();
    this.buildThinInstancedAutumnBirchForest(birchList);
    await yieldFrame();
    this.buildThinInstancedWildGrass(grassList);
    this.buildThinInstancedWoodlandShrubs(shrubList);
    await yieldFrame();
    this.assets.scatterThinInstances('ph_boulder', boulderList, 1.55, undefined, getIsl);
    this.assets.scatterThinInstances('ph_rock', rockList, 0.95, undefined, getIsl);

    const barrierGroup = this.assets.scatterDestructibleThinInstances('ph_barrier', barrierList, 1.15);
    if (barrierGroup.meshes.length > 0) {
      for (let i = 0; i < barrierList.length; i++) {
        const b = barrierList[i];
        this.destruction.registerDestructible({
          id: `ph_barrier_${i + 1}`,
          kind: 'wall',
          materialKind: 'concrete',
          thinHandle: {
            meshes: barrierGroup.meshes,
            buffers: barrierGroup.buffers,
            origBuffers: barrierGroup.origBuffers,
            index: i,
          },
          position: b.centerPos,
          radius: 1.55,
          hp: 115,
          maxHp: 115,
          destroyed: false,
          collider: b.collider,
        });
      }
    }

    const crateGroup = this.assets.scatterDestructibleThinInstances('ph_crate', crateList, 1.1);
    if (crateGroup.meshes.length > 0) {
      for (let i = 0; i < crateList.length; i++) {
        const c = crateList[i];
        this.destruction.registerDestructible({
          id: `ph_crate_${i + 1}`,
          kind: 'crate',
          materialKind: 'wood',
          thinHandle: {
            meshes: crateGroup.meshes,
            buffers: crateGroup.buffers,
            origBuffers: crateGroup.origBuffers,
            index: i,
          },
          position: c.centerPos,
          radius: 0.95,
          hp: 55,
          maxHp: 55,
          destroyed: false,
          collider: c.collider,
        });
      }
    }
  }

  /**
   * Rising dramatic oil-fire warzone smoke pillars grounded by sculpted charred IFV/BTR wrecks
   * and blast-scorched craters directly beneath every plume on dry island terrain!
   */
  private spawnAmbientWarzonePlumes(): void {
    const spots = [
      { x: OBJECTIVES[0].x + 28, z: OBJECTIVES[0].z - 22, rotY: 0.48 },
      { x: OBJECTIVES[1].x + 32, z: OBJECTIVES[1].z - 24, rotY: -0.75 },
      { x: OBJECTIVES[5].x - 26, z: OBJECTIVES[5].z + 22, rotY: 1.15 },
      { x: OBJECTIVES[6].x + 24, z: OBJECTIVES[6].z - 24, rotY: 2.25 },
    ];

    if (!this.charredWreckMat) {
      const cm = new PBRMaterial('bf_charred_wreck_pbr', this.scene);
      cm.albedoTexture = this.assets.textures.steelDiff;
      cm.bumpTexture = this.assets.textures.armorNor;
      cm.bumpTexture.level = 0.9;
      cm.albedoColor = new Color3(0.055, 0.052, 0.048);
      cm.metallic = 0.36;
      cm.roughness = 0.88;
      cm.emissiveColor = new Color3(0.012, 0.003, 0.0);
      this.charredWreckMat = cm;
      this.persistentSharedMats.add(cm);
    }
    const charredMat = this.charredWreckMat;

    if (!this.blastScorchMat) {
      const scorchTex = new DynamicTexture('bf_blast_scorch_tex', 128, this.scene, false);
      const sctx = getCanvas2DContext(scorchTex);
      const sg = sctx.createRadialGradient(64, 64, 6, 64, 64, 60);
      sg.addColorStop(0.0, 'rgba(14, 12, 10, 0.92)');
      sg.addColorStop(0.55, 'rgba(26, 22, 18, 0.62)');
      sg.addColorStop(1.0, 'rgba(26, 22, 18, 0.0)');
      sctx.fillStyle = sg;
      sctx.fillRect(0, 0, 128, 128);
      scorchTex.hasAlpha = true;
      scorchTex.update();

      const sm = new PBRMaterial('bf_blast_scorch_pbr', this.scene);
      sm.albedoTexture = scorchTex;
      sm.useAlphaFromAlbedoTexture = true;
      sm.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
      sm.metallic = 0.0;
      sm.roughness = 0.98;
      sm.zOffset = -2;
      this.blastScorchMat = sm;
      this.persistentSharedMats.add(sm);
      this.persistentSharedTexs.add(scorchTex);
    }
    const scorchMat = this.blastScorchMat;

    const wreckParts: Mesh[] = [];
    const scorchParts: Mesh[] = [];

    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      if (this.isNearAnyBridge(sp.x, sp.z, 12)) continue;
      const gy = this.terrain.getGroundHeightOnly(sp.x, sp.z);
      if (gy < 2.2) continue;
      const root = new TransformNode(`wreck_root_${i}`, this.scene);
      root.position.set(sp.x, gy - 0.10, sp.z);
      root.rotation.set(0.06, sp.rotY, -0.09);

      const lowerHull = MeshBuilder.CreateBox(`wreck_lhull_${i}`, { width: 2.55, height: 0.82, depth: 5.6 }, this.scene);
      lowerHull.position.set(0, 0.56, 0);
      lowerHull.parent = root;
      lowerHull.material = charredMat;
      wreckParts.push(lowerHull);

      const upperDeck = MeshBuilder.CreateBox(`wreck_udeck_${i}`, { width: 2.15, height: 0.64, depth: 4.1 }, this.scene);
      upperDeck.position.set(0, 1.20, -0.25);
      upperDeck.parent = root;
      upperDeck.material = charredMat;
      wreckParts.push(upperDeck);

      const glacis = MeshBuilder.CreateBox(`wreck_glacis_${i}`, { width: 2.25, height: 0.24, depth: 1.65 }, this.scene);
      glacis.position.set(0, 1.12, 2.15);
      glacis.rotation.x = 0.44;
      glacis.parent = root;
      glacis.material = charredMat;
      wreckParts.push(glacis);

      const rearRamp = MeshBuilder.CreateBox(`wreck_ramp_${i}`, { width: 1.9, height: 0.16, depth: 1.45 }, this.scene);
      rearRamp.position.set(0, 0.62, -2.95);
      rearRamp.rotation.x = -0.58;
      rearRamp.parent = root;
      rearRamp.material = charredMat;
      wreckParts.push(rearRamp);

      const blownHatch = MeshBuilder.CreateBox(`wreck_hatch_${i}`, { width: 0.95, height: 0.12, depth: 0.95 }, this.scene);
      blownHatch.position.set(-0.35, 1.72, -0.8);
      blownHatch.rotation.set(0.45, 0.25, 0.85);
      blownHatch.parent = root;
      blownHatch.material = charredMat;
      wreckParts.push(blownHatch);

      const blownTurret = MeshBuilder.CreateCylinder(`wreck_tur_${i}`, { diameterTop: 1.25, diameterBottom: 1.80, height: 0.64, tessellation: 8 }, this.scene);
      blownTurret.position.set(1.75, 0.34, -1.6);
      blownTurret.rotation.set(0.32, 0.65, 0.45);
      blownTurret.parent = root;
      blownTurret.material = charredMat;
      wreckParts.push(blownTurret);

      const autocannon = MeshBuilder.CreateCylinder(`wreck_gun_${i}`, { diameterTop: 0.09, diameterBottom: 0.14, height: 2.4, tessellation: 8 }, this.scene);
      autocannon.position.set(2.45, 0.58, -0.55);
      autocannon.rotation.set(1.38, 0.55, 0.25);
      autocannon.parent = root;
      autocannon.material = charredMat;
      wreckParts.push(autocannon);

      for (const sx of [-1.36, 1.36]) {
        for (const sz of [-2.0, -0.68, 0.68, 2.0]) {
          const wheel = MeshBuilder.CreateCylinder(`wreck_wh_${i}_${sx}_${sz}`, { diameter: 0.96, height: 0.44, tessellation: 10 }, this.scene);
          wheel.rotation.z = Math.PI * 0.5;
          wheel.position.set(sx, 0.44, sz);
          wheel.parent = root;
          wheel.material = charredMat;
          wreckParts.push(wheel);
        }
      }

      root.computeWorldMatrix(true);
      for (const p of wreckParts) {
        if (p.parent === root) p.setParent(null);
      }
      root.dispose();

      this.destruction.addStaticCollider(`warzone_wreck_col_${i}`, sp.x, gy + 0.88, sp.z, 2.65, 1.85, 5.6, sp.rotY);

      const scorch = MeshBuilder.CreateDisc(`wreck_scorch_${i}`, { radius: 6.2, tessellation: 16 }, this.scene);
      scorch.rotation.x = Math.PI * 0.5;
      scorch.position.set(sp.x, gy + 0.08, sp.z);
      scorch.material = scorchMat;
      scorchParts.push(scorch);

      const plumePos = new Vector3(sp.x, gy + 1.15, sp.z);
      const pHandle = this.vfx.spawnPersistentSmokePlume(plumePos, 1.45);
      this.ambientPlumes.push({ pos: plumePos, smoke: pHandle.smoke, fire: pHandle.fire, active: true });
    }

    this.mergeStaticGroup(wreckParts, 'warzone_wrecks_merged', true, true, 0.35);
    this.mergeStaticGroup(scorchParts, 'warzone_scorches_merged', false, false);
  }

  /** Periodic F-16D/F-15E supersonic air-superiority flybys sweeping across the 1760m theatre. */
  private setupAmbientF15(): void {
    const inst = this.assets.instantiate('jet_f15', 'flyby_f15', true);
    if (!inst) return;
    this.assets.normalizeTransform(inst.root, { targetLength: 16, rotY: Math.PI, groundAtZero: false });
    this.assets.forceUpdateHierarchy(inst.root);

    const oldMats = new Set<Material>();
    const preKept: Mesh[] = [];
    for (const m of inst.meshes) {
      const mn = (m.material?.name ?? m.name).toLowerCase();
      if (
        mn.includes('cock_2.1') ||
        mn.includes('cock_2.2') ||
        mn.includes('cock_2.3') ||
        mn.includes('cock_2.4') ||
        mn.includes('ins.') ||
        mn.includes('poly_34') ||
        mn.includes('wheel.0')
      ) {
        if (m.material) oldMats.add(m.material);
        m.dispose(false, false);
        continue;
      }
      if (m instanceof Mesh && m.getTotalVertices() > 0) {
        if (m.material) oldMats.add(m.material);
        preKept.push(m);
      }
    }

    if (preKept.length > 0) {
      const flyMat = new PBRMaterial('bf_mil_flyby_f15_pbr', this.scene);
      flyMat.albedoColor = new Color3(0.46, 0.50, 0.54);
      flyMat.metallic = 0.42;
      flyMat.roughness = 0.48;
      flyMat.backFaceCulling = false;
      flyMat.maxSimultaneousLights = 2;
      let cleanMinY = Infinity;
      for (const km of preKept) {
        km.setParent(null);
        // CRITICAL: Detach from AssetContainer's shared Geometry before baking transform or slicing indices,
        // otherwise VehicleSystem's live F-16C & Su-35S inherit a double -90° X rotation or lose landing gear!
        km.makeGeometryUnique();
        km.bakeCurrentTransformIntoVertices();
        km.refreshBoundingInfo(true, false);
        const yMin = km.getBoundingInfo().boundingBox.minimumWorld.y;
        if (yMin < cleanMinY) cleanMinY = yMin;
      }
      const gearCutY = Number.isFinite(cleanMinY) ? cleanMinY + 1.55 : -Infinity;
      const kept: Mesh[] = [];
      for (const km of preKept) {
        const mn = (km.material?.name ?? km.name).toLowerCase();
        if (mn.includes('cock_2.0')) {
          const pos = km.getVerticesData('position');
          const idx = km.getIndices();
          if (pos && idx && idx.length > 0) {
            const triKeep: number[] = [];
            for (let t = 0; t < idx.length; t += 3) {
              const i0 = idx[t];
              const i1 = idx[t + 1];
              const i2 = idx[t + 2];
              if (pos[i0 * 3 + 1] >= gearCutY && pos[i1 * 3 + 1] >= gearCutY && pos[i2 * 3 + 1] >= gearCutY) {
                triKeep.push(i0, i1, i2);
              }
            }
            if (triKeep.length === 0) {
              km.dispose(false, false);
              continue;
            }
            km.setIndices(triKeep);
            km.refreshBoundingInfo(true, false);
          }
        }
        km.material = flyMat;
        km.isPickable = false;
        kept.push(km);
      }
      inst.root.scaling.set(1, 1, 1);
      inst.root.position.set(0, 0, 0);
      inst.root.rotation.set(0, 0, 0);
      if (kept.length > 0) {
        const mergedJet = kept.length === 1 ? kept[0] : Mesh.MergeMeshes(kept, true, true, undefined, false, false);
        if (mergedJet) {
          mergedJet.name = 'flyby_f15_merged';
          mergedJet.material = flyMat;
          mergedJet.parent = inst.root;
          mergedJet.isPickable = false;
        }
      }
      for (const om of oldMats) {
        if (om && om !== flyMat) om.dispose(false, false);
      }
    }

    // Soft gradient blue-white/amber additive jet plume (matches playable fighter jets; zero flat solid orange cone!)
    const abTex = new DynamicTexture('f15_ab_plume_tex', { width: 64, height: 128 }, this.scene, false);
    const abCtx = getCanvas2DContext(abTex);
    abCtx.clearRect(0, 0, 64, 128);
    const abGrad = abCtx.createLinearGradient(0, 0, 0, 128);
    abGrad.addColorStop(0.0, 'rgba(215, 240, 255, 0.92)');
    abGrad.addColorStop(0.24, 'rgba(255, 210, 120, 0.84)');
    abGrad.addColorStop(0.62, 'rgba(255, 118, 28, 0.42)');
    abGrad.addColorStop(1.0, 'rgba(255, 64, 12, 0.0)');
    abCtx.fillStyle = abGrad;
    abCtx.fillRect(0, 0, 64, 128);
    abTex.hasAlpha = true;
    abTex.update();

    const abMat = new StandardMaterial('f15_afterburner_mat', this.scene);
    abMat.emissiveTexture = abTex;
    abMat.opacityTexture = abTex;
    abMat.emissiveColor = new Color3(1.15, 0.78, 0.36);
    abMat.diffuseColor = Color3.Black();
    abMat.disableLighting = true;
    abMat.backFaceCulling = false;
    abMat.disableDepthWrite = true;
    abMat.alphaMode = 1; // ALPHA_ADD
    const cone = MeshBuilder.CreateCylinder(
      'f16_afterburner',
      { diameterTop: 0.76, diameterBottom: 0.04, height: 3.9, tessellation: 10, cap: Mesh.NO_CAP },
      this.scene
    );
    cone.rotation.x = Math.PI * 0.5;
    cone.position.set(0, -0.16, -9.2);
    cone.material = abMat;
    cone.parent = inst.root;

    inst.root.setEnabled(true);
    this.ambientF15 = {
      root: inst.root,
      active: true,
      progress: 0.38,
      startPos: new Vector3(-480, 56, -210),
      endPos: new Vector3(480, 56, 210),
      cooldown: 16,
      isAirstrike: false,
      bombsDropped: false,
    };
  }

  public callAirstrike(target: Vector3): boolean {
    if (!this.ambientF15 || this.ambientF15.active) return false;
    this.ambientF15.active = true;
    this.ambientF15.progress = 0;
    this.ambientF15.isAirstrike = true;
    this.ambientF15.bombsDropped = false;
    this.ambientF15.strikeTarget = target.clone();
    this.ambientF15.startPos = new Vector3(target.x - 420, 62, target.z - 260);
    this.ambientF15.endPos = new Vector3(target.x + 420, 62, target.z + 260);
    this.ambientF15.root.setEnabled(true);
    return true;
  }

  public update(
    dt: number,
    onJetFlybySound: () => void,
    onAirstrikeImpact?: (target: Vector3) => void,
    camPos?: Vector3
  ): void {
    if (this.radarDishPivot) {
      this.radarDishPivot.rotation.y += dt * 0.72;
    }
    if (this.radarBeaconMat) {
      this.radarBeaconTimer += dt;
      const pulse = Math.sin(this.radarBeaconTimer * 3.8) > 0.25 ? 2.4 : 0.25;
      this.radarBeaconMat.emissiveColor.set(pulse, 0.06 * pulse, 0.04 * pulse);
    }

    // Distance-cull island meadow grass (>115m), shrubs (>155m), smoke plumes (>285m) & above-water props when deep underwater!
    if (camPos) {
      this.updateDistanceCulling(camPos);
    }

    const jet = this.ambientF15;
    if (!jet) return;
    if (!jet.active) {
      jet.cooldown -= dt;
      if (jet.cooldown <= 0) {
        jet.active = true;
        jet.progress = 0;
        jet.isAirstrike = false;
        jet.bombsDropped = false;
        const zOff = (Math.random() - 0.5) * 600;
        jet.startPos.set(-860, 82 + Math.random() * 28, zOff - 160);
        jet.endPos.set(860, 82 + Math.random() * 28, zOff + 160);
        jet.root.setEnabled(true);
        onJetFlybySound();
      }
    } else {
      jet.progress += dt * 0.095;
      Vector3.LerpToRef(jet.startPos, jet.endPos, jet.progress, this.tmpJetPos);
      jet.root.position.copyFrom(this.tmpJetPos);
      jet.endPos.subtractToRef(jet.startPos, this.tmpJetDir);
      this.tmpJetDir.normalize();
      jet.root.rotation.y = Math.atan2(this.tmpJetDir.x, this.tmpJetDir.z);
      jet.root.rotation.z = Math.sin(jet.progress * Math.PI) * 0.28;

      if (jet.isAirstrike && !jet.bombsDropped && jet.progress >= 0.48 && jet.strikeTarget) {
        jet.bombsDropped = true;
        onAirstrikeImpact?.(jet.strikeTarget);
      }
      if (jet.progress >= 1.0) {
        jet.active = false;
        jet.root.setEnabled(false);
        jet.cooldown = 34 + Math.random() * 22;
      }
    }
  }

  /** Toggles LWIR FLIR thermal visibility for ambient battlefield smoke plumes (smoke is invisible in thermal!). */
  public setThermalMode(active: boolean): void {
    if (this.thermalMode === active) return;
    this.thermalMode = active;
    const mask = active ? 0 : 0x0fffffff;
    for (let i = 0; i < this.ambientPlumes.length; i++) {
      this.ambientPlumes[i].smoke.layerMask = mask;
    }
  }

  /**
   * Permanently erases all buildings, landmarks, piers, bridges, props, foliage chunks, thin instances,
   * and ambient plumes belonging to a thermonuclear-obliterated island.
   */
  public obliterateIsland(isl: IslandDef): void {
    const deadBridges = ARCHIPELAGO_BRIDGES.filter((b) => b.from === isl.id || b.to === isl.id);
    const inObliteratedZone = (wx: number, wz: number): boolean => {
      if (islandEllipseNormSq(wx, wz, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) return true;
      for (let bi = 0; bi < deadBridges.length; bi++) {
        const b = deadBridges[bi];
        const dx = wx - b.cx;
        const dz = wz - b.cz;
        const lx = dx * b.cos - dz * b.sin;
        const lz = dx * b.sin + dz * b.cos;
        if (Math.abs(lx) <= b.halfSpan + 11.5 && Math.abs(lz) <= b.deckWidth * 0.5 + 5.0) return true;
      }
      return false;
    };

    for (let i = 0; i < this.ambientPlumes.length; i++) {
      const p = this.ambientPlumes[i];
      if (!p.obliterated && inObliteratedZone(p.pos.x, p.pos.z)) {
        p.obliterated = true;
        p.active = false;
        p.smoke.emitRate = 0;
        p.fire.emitRate = 0;
        p.smoke.stop();
        p.fire.stop();
      }
    }

    const disableChunks = (list: { mesh: Mesh; cx: number; cz: number; cullR: number; obliterated?: boolean }[]) => {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c.obliterated && inObliteratedZone(c.cx, c.cz)) {
          c.obliterated = true;
          if (!c.mesh.isDisposed()) c.mesh.setEnabled(false);
        }
      }
    };
    disableChunks(this.grassIslandChunks);
    disableChunks(this.shrubIslandChunks);
    disableChunks(this.distantTrunkChunks);

    const tmpWorld = new Vector3();
    for (let i = 0; i < this.ownedMeshes.length; i++) {
      const m = this.ownedMeshes[i];
      if (!m || m.isDisposed() || !m.isEnabled() || this.obliteratedMeshSet.has(m)) continue;
      if (this.ambientF15 && m.isDescendantOf(this.ambientF15.root)) continue;

      // 1. Thin-instanced world props (barriers, trees, rocks, fences, containers, icebergs)
      if (m.thinInstanceCount > 0) {
        const storage = (m as unknown as { _thinInstanceDataStorage?: { matrixData?: Float32Array | null } })
          ._thinInstanceDataStorage;
        const buf = storage?.matrixData;
        if (buf && buf.length >= m.thinInstanceCount * 16) {
          let dirty = false;
          for (let ti = 0; ti < m.thinInstanceCount; ti++) {
            const off = ti * 16;
            const tx = buf[off + 12];
            const tz = buf[off + 14];
            if (inObliteratedZone(tx, tz)) {
              for (let k = 0; k < 15; k++) buf[off + k] = 0;
              buf[off + 13] = -999;
              buf[off + 15] = 1;
              dirty = true;
            }
          }
          if (dirty) {
            m.thinInstanceBufferUpdated('matrix');
          }
        }
        continue;
      }

      // 2. Global world-space merged batches (bridges, war-torn compounds, piers, wrecks, scorches)
      const isGlobalMerged =
        m.name.startsWith('world_compounds_') ||
        m.name.startsWith('archipelago_bridges_') ||
        m.name.includes('_merged');
      if (isGlobalMerged) {
        const rawPos = m.getVerticesData(VertexBuffer.PositionKind);
        const indices = m.getIndices();
        if (rawPos && rawPos.length >= 9) {
          const pos = new Float32Array(rawPos);
          const wm = m.getWorldMatrix();
          let modified = false;
          if (indices && indices.length >= 3) {
            for (let ii = 0; ii < indices.length; ii += 3) {
              const i0 = indices[ii] * 3;
              const i1 = indices[ii + 1] * 3;
              const i2 = indices[ii + 2] * 3;
              Vector3.TransformCoordinatesFromFloatsToRef(pos[i0], pos[i0 + 1], pos[i0 + 2], wm, tmpWorld);
              let hit = inObliteratedZone(tmpWorld.x, tmpWorld.z);
              if (!hit) {
                Vector3.TransformCoordinatesFromFloatsToRef(pos[i1], pos[i1 + 1], pos[i1 + 2], wm, tmpWorld);
                hit = inObliteratedZone(tmpWorld.x, tmpWorld.z);
              }
              if (!hit) {
                Vector3.TransformCoordinatesFromFloatsToRef(pos[i2], pos[i2 + 1], pos[i2 + 2], wm, tmpWorld);
                hit = inObliteratedZone(tmpWorld.x, tmpWorld.z);
              }
              if (hit) {
                pos[i0] = isl.x; pos[i0 + 1] = -999; pos[i0 + 2] = isl.z;
                pos[i1] = isl.x; pos[i1 + 1] = -999; pos[i1 + 2] = isl.z;
                pos[i2] = isl.x; pos[i2 + 1] = -999; pos[i2 + 2] = isl.z;
                modified = true;
              }
            }
          } else {
            for (let vi = 0; vi < pos.length; vi += 3) {
              Vector3.TransformCoordinatesFromFloatsToRef(pos[vi], pos[vi + 1], pos[vi + 2], wm, tmpWorld);
              if (inObliteratedZone(tmpWorld.x, tmpWorld.z)) {
                pos[vi] = isl.x;
                pos[vi + 1] = -999;
                pos[vi + 2] = isl.z;
                modified = true;
              }
            }
          }
          if (modified) {
            m.setVerticesData(VertexBuffer.PositionKind, pos, false);
            m.refreshBoundingInfo(true);
          }
        }
        continue;
      }

      // 3. Individual structures, hangars, bunkers, runways, helipads, piers, landmarks
      const bb = m.getBoundingInfo().boundingBox;
      const center = bb.centerWorld;
      if (inObliteratedZone(center.x, center.z)) {
        m.setEnabled(false);
        m.isPickable = false;
        this.obliteratedMeshSet.add(m);
      }
    }
  }

  public updateDistanceCulling(camPos: Vector3): void {
    const deepSubmerged = camPos.y < -4.2;
    if (deepSubmerged !== this.lastSubmergedCull) {
      this.lastSubmergedCull = deepSubmerged;
      for (let i = 0; i < this.aboveWaterWorldMeshes.length; i++) {
        const m = this.aboveWaterWorldMeshes[i];
        if (m && !m.isDisposed() && !this.obliteratedMeshSet.has(m)) {
          m.setEnabled(!deepSubmerged);
        }
      }
    }
    for (let i = 0; i < this.grassIslandChunks.length; i++) {
      const g = this.grassIslandChunks[i];
      if (g.obliterated) continue;
      const dx = camPos.x - g.cx;
      const dz = camPos.z - g.cz;
      const maxD = g.cullR + 115;
      const show = !deepSubmerged && dx * dx + dz * dz < maxD * maxD && camPos.y < 145;
      if (g.mesh.isEnabled() !== show) g.mesh.setEnabled(show);
    }
    for (let i = 0; i < this.shrubIslandChunks.length; i++) {
      const s = this.shrubIslandChunks[i];
      if (s.obliterated) continue;
      const dx = camPos.x - s.cx;
      const dz = camPos.z - s.cz;
      const maxD = s.cullR + 155;
      const show = !deepSubmerged && dx * dx + dz * dz < maxD * maxD && camPos.y < 210;
      if (s.mesh.isEnabled() !== show) s.mesh.setEnabled(show);
    }
    for (let i = 0; i < this.distantTrunkChunks.length; i++) {
      const t = this.distantTrunkChunks[i];
      if (t.obliterated) continue;
      const dx = camPos.x - t.cx;
      const dz = camPos.z - t.cz;
      const maxD = t.cullR + 260;
      const show = !deepSubmerged && dx * dx + dz * dz < maxD * maxD && camPos.y < 280;
      if (t.mesh.isEnabled() !== show) t.mesh.setEnabled(show);
    }
    for (let i = 0; i < this.ambientPlumes.length; i++) {
      const p = this.ambientPlumes[i];
      if (p.obliterated) continue;
      const dSq = Vector3.DistanceSquared(camPos, p.pos);
      if (p.active && (deepSubmerged || dSq > 310 * 310)) {
        p.active = false;
        p.smoke.emitRate = 0;
        p.fire.emitRate = 0;
      } else if (!p.active && !deepSubmerged && dSq < 275 * 275) {
        p.active = true;
        p.smoke.emitRate = 25;
        p.fire.emitRate = 20;
      }
    }
  }
}
