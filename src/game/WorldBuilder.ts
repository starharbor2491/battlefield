import {
  Color3,
  DynamicTexture,
  Matrix,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Quaternion,
  Scene,
  StandardMaterial,
  Texture,
  TransformNode,
  Vector3,
  Vector4,
  VertexBuffer,
  VertexData,
} from './babylon';
import { AssetManager } from './AssetManager';
import {
  ARCHIPELAGO_BRIDGES,
  HQ_SPAWNS,
  ISLAND_DEFS,
  LEVOLUTION_TOWER_POS,
  MAP_HALF,
  MAP_SIZE,
  NAVAL_BERTHS,
  OBJECTIVES,
} from './Config';
import { ColliderBox, CylinderCollider, DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';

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
 * Constructs the full 880m x 880m Iron Archipelago combined-arms battlefield environment:
 * - Six high-clearance Warren-Truss Armored Bridges connecting all 7 islands (merged into just 3 draw calls!)
 * - US & RU Naval Base Concrete Piers / Harbor Quays for Patrol Boats, Warships & Submarines
 * - Merged Corrugated Airfield Hangar & 112m Runway on Airfield Atoll D
 * - Batched War-Torn Concrete/Brick Compounds across Radar A, Plaza B, Citadel C, Tower E & Naval HQs
 * - 45m Levolution Steel Comm Tower Ridge on Island E
 * - Frostbite-style Thin-Instanced Pine & Golden-Autumn Birch Island Forests + Coastal Meadow Grass
 * - Photoscanned Poly Haven Boulders, Rocks, Shrubs, Destructible Concrete Barriers, Crates & Barrels!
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
  private runwayMat: PBRMaterial | null = null;

  // Global static batching buckets across ALL war-torn compounds (4 draw calls total!)
  private compoundBrickParts: Mesh[] = [];
  private compoundConcParts: Mesh[] = [];
  private compoundTrimParts: Mesh[] = [];
  private compoundDarkParts: Mesh[] = [];
  private compoundRoots: TransformNode[] = [];
  private grassIslandChunks: { mesh: Mesh; cx: number; cz: number; cullR: number }[] = [];
  private shrubIslandChunks: { mesh: Mesh; cx: number; cz: number; cullR: number }[] = [];
  private ambientPlumes: {
    pos: Vector3;
    smoke: { emitRate: number; stop: () => void; start: () => void; isStarted: () => boolean };
    fire: { emitRate: number; stop: () => void; start: () => void; isStarted: () => boolean };
    active: boolean;
  }[] = [];
  private readonly tmpJetPos = new Vector3();
  private readonly tmpJetDir = new Vector3();
  private readonly tmpBuildNorm = new Vector3();

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vfx: VFXSystem
  ) {}

  public async build(onProgress?: (pct: number, label: string) => void): Promise<void> {
    const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));
    this.createSharedMaterials();
    onProgress?.(90, 'BUILDING ARCHIPELAGO BRIDGES & NAVAL QUAYS...');
    await yieldFrame();
    this.buildArchipelagoBridges();
    this.buildNavalPiers();
    onProgress?.(91, 'FORTIFYING SECTORS A–E & AIRFIELD D...');
    await yieldFrame();
    this.buildRadarOutpostA();
    this.buildRuinedPlazaB();
    this.buildCitadelC();
    this.buildAirfieldD();
    this.buildCommTowerE();
    this.buildMainHQs();
    this.flushBatchedCompounds();
    onProgress?.(92, 'PLANTING ISLAND FORESTS, GRASS & TACTICAL COVER...');
    await yieldFrame();
    await this.scatterEnvironmentThinInstances();
    this.spawnAmbientWarzonePlumes();
    this.setupAmbientF15();
  }

  private createSharedMaterials(): void {
    // Real Poly Haven photoscanned architectural poured concrete + normal relief (zero blocky procedural fillRects!)
    const concAlbedo = this.assets.textures.concreteDiff.clone();
    concAlbedo.wrapU = Texture.WRAP_ADDRESSMODE;
    concAlbedo.wrapV = Texture.WRAP_ADDRESSMODE;
    concAlbedo.uScale = 2.4;
    concAlbedo.vScale = 2.4;

    this.concreteMat = new PBRMaterial('bf_concrete_pbr', this.scene);
    this.concreteMat.albedoTexture = concAlbedo;
    this.concreteMat.bumpTexture = this.assets.textures.concreteNor.clone();
    this.concreteMat.bumpTexture.level = 1.25;
    if (this.concreteMat.bumpTexture instanceof Texture) {
      this.concreteMat.bumpTexture.uScale = 2.4;
      this.concreteMat.bumpTexture.vScale = 2.4;
    }
    this.concreteMat.metallic = 0.04;
    this.concreteMat.roughness = 0.91;
    this.concreteMat.albedoColor = new Color3(0.84, 0.82, 0.78);
    this.concreteMat.environmentIntensity = 0.72;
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

    // Authentic dusty tan-khaki military woven burlap sandbag texture + Poly Haven fabric normal map (no dark olive sausages!)
    const sbTex = new DynamicTexture('sandbag_burlap_albedo', 256, this.scene, false);
    const sctx = sbTex.getContext() as unknown as CanvasRenderingContext2D;
    sctx.fillStyle = '#a89674';
    sctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 3) {
      const v = 0.88 + ((y * 37) % 13) * 0.018;
      sctx.fillStyle = `rgba(${Math.round(172 * v)}, ${Math.round(154 * v)}, ${Math.round(118 * v)}, 0.52)`;
      sctx.fillRect(0, y, 256, 1.5);
    }
    for (let x = 0; x < 256; x += 3) {
      const v = 0.85 + ((x * 53) % 11) * 0.020;
      sctx.fillStyle = `rgba(${Math.round(142 * v)}, ${Math.round(126 * v)}, ${Math.round(94 * v)}, 0.44)`;
      sctx.fillRect(x, 0, 1.5, 256);
    }
    for (let i = 0; i < 820; i++) {
      const px = (i * 73) % 256;
      const py = (i * 139) % 256;
      sctx.fillStyle = i % 3 === 0 ? 'rgba(72, 60, 42, 0.24)' : 'rgba(202, 186, 152, 0.20)';
      sctx.fillRect(px, py, 3, 2);
    }
    sbTex.update();
    sbTex.wrapU = Texture.WRAP_ADDRESSMODE;
    sbTex.wrapV = Texture.WRAP_ADDRESSMODE;
    sbTex.uScale = 2.6;
    sbTex.vScale = 2.6;

    this.sandbagMat = new PBRMaterial('bf_sandbag_pbr', this.scene);
    this.sandbagMat.albedoTexture = sbTex;
    this.sandbagMat.bumpTexture = this.assets.textures.fabricNor.clone();
    this.sandbagMat.bumpTexture.level = 1.05;
    this.sandbagMat.albedoColor = new Color3(0.94, 0.88, 0.74);
    this.sandbagMat.metallic = 0.0;
    this.sandbagMat.roughness = 0.97;
    this.sandbagMat.specularIntensity = 0.07;
    this.sandbagMat.maxSimultaneousLights = 2;

    this.milTruckMat = new PBRMaterial('bf_mil_truck_pbr', this.scene);
    this.milTruckMat.albedoTexture = this.assets.textures.armorDiff;
    this.milTruckMat.bumpTexture = this.assets.textures.armorNor;
    this.milTruckMat.bumpTexture.level = 0.55;
    this.milTruckMat.albedoColor = new Color3(0.42, 0.46, 0.34); // Sunlit Military Olive Drab (never crushes black!)
    this.milTruckMat.metallic = 0.22;
    this.milTruckMat.roughness = 0.64;
    this.milTruckMat.maxSimultaneousLights = 2;

    this.tireMat = new PBRMaterial('bf_mil_tire_pbr', this.scene);
    this.tireMat.albedoColor = new Color3(0.08, 0.08, 0.08);
    this.tireMat.metallic = 0.06;
    this.tireMat.roughness = 0.88;
    this.tireMat.maxSimultaneousLights = 2;

    // Photorealistic heavily-weathered rusty crimson steel fuel drum w/ oil grime & scuffed hazard band (zero toy-red plastic!)
    const barTex = new DynamicTexture('explosive_barrel_weathered_tex', 256, this.scene, false);
    const bctx = barTex.getContext() as unknown as CanvasRenderingContext2D;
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

    this.winDarkMat = new PBRMaterial('bf_compound_win_dark', this.scene);
    this.winDarkMat.albedoColor = new Color3(0.035, 0.04, 0.045);
    this.winDarkMat.metallic = 0.25;
    this.winDarkMat.roughness = 0.45;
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
    const inst = this.assets.instantiate('ph_barrel', id, true);

    let barrelMesh: Mesh;
    if (inst && inst.meshes.length > 0) {
      this.assets.normalizeTransform(inst.root, { targetHeight: 1.16, groundAtZero: true });
      inst.root.position.set(x, y - 0.03, z);
      const validMeshes = inst.meshes.filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
      const oldMats = new Set<any>();
      for (const m of validMeshes) {
        if (m.material && m.material !== this.redBarrelMat) oldMats.add(m.material);
        m.material = this.redBarrelMat;
        m.receiveShadows = true;
        m.isPickable = true;
        m.computeWorldMatrix(true);
      }
      const merged = validMeshes.length > 0 ? Mesh.MergeMeshes(validMeshes, true, true, undefined, false, false) : null;
      inst.root.dispose();
      for (const om of oldMats) om.dispose(false, false);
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
    const inst = this.assets.instantiate(key, name, true);
    if (!inst) return null;
    // Measure exact unrotated local dimensions first (rotY=0) so OBB collider is NEVER double-rotated or AABB-bloated!
    const norm = this.assets.normalizeTransform(inst.root, { targetHeight, rotY: 0, groundAtZero: true });
    const y = this.terrain.getHeightAt(x, z) - 0.26;
    inst.root.position.set(x, y, z);
    inst.root.rotation.y = rotY;
    this.assets.forceUpdateHierarchy(inst.root);

    if (key === 'truck') {
      const byMat = new Map<any, Mesh[]>();
      const oldMats = new Set<any>();
      let partIdx = 0;
      for (const m of inst.meshes) {
        if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
        if (m.material && m.material !== this.tireMat && m.material !== this.milTruckMat) oldMats.add(m.material);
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
      for (const om of oldMats) om.dispose(false, false);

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
    const asphaltDeckMat = new PBRMaterial('bridge_asphalt_mat', this.scene);
    asphaltDeckMat.albedoTexture = this.assets.textures.asphaltDiff.clone();
    asphaltDeckMat.bumpTexture = this.assets.textures.asphaltNor.clone();
    asphaltDeckMat.albedoColor = new Color3(0.60, 0.59, 0.56);
    asphaltDeckMat.metallic = 0.02;
    asphaltDeckMat.roughness = 0.90;
    asphaltDeckMat.specularIntensity = 0.12;
    asphaltDeckMat.environmentIntensity = 0.72;

    const deckParts: Mesh[] = [];
    const concParts: Mesh[] = [];
    const steelParts: Mesh[] = [];
    const roots: TransformNode[] = [];

    for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
      const b = ARCHIPELAGO_BRIDGES[bi];
      const root = new TransformNode(`${b.id}_root`, this.scene);
      root.position.set(b.cx, 0, b.cz);
      root.rotation.y = b.rotY;
      roots.push(root);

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

        const deck = MeshBuilder.CreateBox(`${b.id}_deck_${i}`, { width: segLen + 0.5, height: 1.0, depth: b.deckWidth + 0.4 }, this.scene);
        deck.position.set(lx, y - 0.50, 0);
        deck.rotation.z = slopeAngle;
        deck.parent = root;
        deck.material = asphaltDeckMat;
        deckParts.push(deck);

        const under = MeshBuilder.CreateBox(`${b.id}_under_${i}`, { width: segLen + 0.42, height: 1.35, depth: b.deckWidth }, this.scene);
        under.position.set(lx, y - 1.18, 0);
        under.rotation.z = slopeAngle;
        under.parent = root;
        under.material = this.concreteMat;
        concParts.push(under);

        for (const side of [-1, 1]) {
          const wall = MeshBuilder.CreateBox(`${b.id}_rail_${i}_${side}`, { width: segLen + 0.42, height: 1.32, depth: 0.76 }, this.scene);
          wall.position.set(lx, y + 0.52, side * (halfW + 0.12));
          wall.rotation.z = slopeAngle;
          wall.parent = root;
          wall.material = this.concreteMat;
          concParts.push(wall);
        }
      }

      // Only 2 pairs of deep-water support piers at outer quarters (±0.68 * halfSpan), leaving a HUGE wide-open
      // central deep-water shipping channel (50m–76m wide, +11.2m clear overhead!) for Warships, Patrol Boats & Submarines!
      const pierLxList = [-b.halfSpan * 0.68, b.halfSpan * 0.68];
      for (let pi = 0; pi < pierLxList.length; pi++) {
        const lx = pierLxList[pi];
        const archDeckY = b.abutY + Math.cos((Math.abs(lx) / b.halfSpan) * Math.PI * 0.5) * b.crownLift;
        const pierTop = archDeckY - 0.8;
        const pierBot = -19.5;
        const pierH = pierTop - pierBot;
        const pierCy = (pierTop + pierBot) * 0.5;
        for (const sideZ of [-5.2, 5.2]) {
          const pier = MeshBuilder.CreateBox(`${b.id}_pier_${pi}_${sideZ}`, { width: 2.6, height: pierH, depth: 2.8 }, this.scene);
          pier.position.set(lx, pierCy, sideZ);
          pier.parent = root;
          pier.material = this.concreteMat;
          concParts.push(pier);

          const wx = b.cx + lx * b.cos + sideZ * b.sin;
          const wz = b.cz - lx * b.sin + sideZ * b.cos;
          this.destruction.addStaticCollider(`${b.id}_pier_col_${pi}_${sideZ}`, wx, pierCy, wz, 2.7, pierH, 2.9, b.rotY);
        }
      }

      // Solid concrete abutments, expansion joints & flush sloping asphalt approach aprons meeting graded +4.2m island roads!
      for (const dir of [-1, 1]) {
        const abut = MeshBuilder.CreateBox(`${b.id}_abut_${dir}`, { width: 11.0, height: 16.0, depth: b.deckWidth + 1.0 }, this.scene);
        abut.position.set(dir * (b.halfSpan + 0.4), b.abutY - 8.1, 0);
        abut.parent = root;
        abut.material = this.concreteMat;
        concParts.push(abut);

        const expJoint = MeshBuilder.CreateBox(`${b.id}_expj_${dir}`, { width: 0.85, height: 0.14, depth: b.deckWidth }, this.scene);
        expJoint.position.set(dir * b.halfSpan, b.abutY + 0.04, 0);
        expJoint.parent = root;
        expJoint.material = this.darkMetalMat;
        steelParts.push(expJoint);

        const ramp = MeshBuilder.CreateBox(`${b.id}_ramp_${dir}`, { width: 8.2, height: 1.8, depth: b.deckWidth + 0.2 }, this.scene);
        ramp.position.set(dir * (b.halfSpan + 3.8), b.abutY - 0.96, 0);
        ramp.rotation.z = dir * -0.024;
        ramp.parent = root;
        ramp.material = asphaltDeckMat;
        deckParts.push(ramp);

        for (const side of [-1, 1]) {
          const pilaster = MeshBuilder.CreateBox(`${b.id}_pilaster_${dir}_${side}`, { width: 1.35, height: 2.5, depth: 1.15 }, this.scene);
          pilaster.position.set(dir * (b.halfSpan + 0.3), b.abutY + 0.18, side * (halfW + 0.12));
          pilaster.parent = root;
          pilaster.material = this.concreteMat;
          concParts.push(pilaster);

          const wing = MeshBuilder.CreateBox(`${b.id}_wing_${dir}_${side}`, { width: 4.0, height: 1.45, depth: 0.72 }, this.scene);
          wing.position.set(dir * (b.halfSpan + 2.4), b.abutY - 0.08, side * (halfW + 0.12));
          wing.rotation.z = dir * -0.36;
          wing.parent = root;
          wing.material = this.concreteMat;
          concParts.push(wing);
        }
      }

      // Overhead Steel Warren Truss Portal Arches spanning the central section of each bridge!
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
          const post = MeshBuilder.CreateBox(`${b.id}_post_${ax.toFixed(0)}_${side}`, { width: 0.62, height: postH, depth: 0.62 }, this.scene);
          post.position.set(ax, archY + postH * 0.5, side);
          post.parent = root;
          post.material = this.darkMetalMat;
          steelParts.push(post);
        }
        const beam = MeshBuilder.CreateBox(`${b.id}_beam_${ax.toFixed(0)}`, { width: 0.66, height: 0.66, depth: b.deckWidth + 0.6 }, this.scene);
        beam.position.set(ax, trussTopY, 0);
        beam.parent = root;
        beam.material = this.darkMetalMat;
        steelParts.push(beam);
      }
      for (const side of [-halfW, halfW]) {
        const topRail = MeshBuilder.CreateBox(`${b.id}_top_${side}`, { width: trussHalf * 2 + 0.8, height: 0.56, depth: 0.56 }, this.scene);
        topRail.position.set(0, trussTopY, side);
        topRail.parent = root;
        topRail.material = this.darkMetalMat;
        steelParts.push(topRail);

        for (let k = 0; k < trussXs.length - 1; k++) {
          const x1 = trussXs[k];
          const x2 = trussXs[k + 1];
          const y1 = b.abutY + Math.cos((Math.abs(x1) / b.halfSpan) * Math.PI * 0.5) * b.crownLift + 0.5;
          const y2 = trussTopY - 0.3;
          const dx = x2 - x1;
          const dy = y2 - y1;
          const diag = MeshBuilder.CreateBox(`${b.id}_diag_${k}_${side}`, { width: Math.hypot(dx, dy), height: 0.38, depth: 0.38 }, this.scene);
          diag.position.set((x1 + x2) * 0.5, (y1 + y2) * 0.5, side);
          diag.rotation.z = k % 2 === 0 ? Math.atan2(dy, dx) : -Math.atan2(dy, dx);
          diag.parent = root;
          diag.material = this.darkMetalMat;
          steelParts.push(diag);
        }
      }

      // Arch-following rotated OBB colliders for BOTH concrete parapets (9 segments per side):
      // hugs the sloped roadway deck so the central 55m shipping channel has +9.8m..+11.8m TRUE headroom AND ramp entries never snag!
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

    for (const r of roots) r.computeWorldMatrix(true);
    this.mergeStaticGroup(deckParts, 'archipelago_bridges_asphalt_merged', false, true, 0.24);
    this.mergeStaticGroup(concParts, 'archipelago_bridges_concrete_merged', true, true, 0.42);
    this.mergeStaticGroup(steelParts, 'archipelago_bridges_steel_merged', true, true, 0.40);
    for (const r of roots) r.dispose();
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

  /** Objective A: Radar Outpost */
  private buildRadarOutpostA(): void {
    const obj = OBJECTIVES[0];
    const baseY = this.terrain.getGroundHeightOnly(obj.x, obj.z);

    const bunker = MeshBuilder.CreateBox('radar_bunker', { width: 11, height: 5.2, depth: 8 }, this.scene);
    bunker.position.set(obj.x - 10, baseY + 1.6, obj.z - 8);
    this.applyBoxProjectedUVs(bunker, 0.22);
    bunker.material = this.concreteMat;
    bunker.receiveShadows = true;
    bunker.freezeWorldMatrix();
    this.shadowCasters.push(bunker);
    this.destruction.addStaticCollider('radar_bunker_col', obj.x - 10, baseY + 2.0, obj.z - 8, 11, 4.4, 8);

    const mast = MeshBuilder.CreateCylinder('radar_mast', { diameter: 1.4, height: 5.5, tessellation: 12 }, this.scene);
    mast.position.set(obj.x - 10, baseY + 6.8, obj.z - 8);
    mast.material = this.darkMetalMat;
    mast.freezeWorldMatrix();

    this.radarDishPivot = new TransformNode('radar_dish_pivot', this.scene);
    this.radarDishPivot.position.set(obj.x - 10, baseY + 9.8, obj.z - 8);
    const dish = MeshBuilder.CreateBox('radar_dish_panel', { width: 7.4, height: 2.3, depth: 0.45 }, this.scene);
    dish.parent = this.radarDishPivot;
    dish.material = this.concreteMat;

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
    const root = new TransformNode(`${name}_root`, this.scene);
    root.position.set(x, baseY - 0.55, z);
    root.rotation.y = rotY;

    const wallMat = useBrick ? this.brickMat : this.concreteMat;
    const masonryBucket = useBrick ? this.compoundBrickParts : this.compoundConcParts;

    // Grounded monolithic main structure
    const body = MeshBuilder.CreateBox(`${name}_body`, { width: w, height: h, depth: d }, this.scene);
    body.position.set(0, h * 0.5, 0);
    body.parent = root;
    body.material = wallMat;
    masonryBucket.push(body);

    // Deep concrete foundation plinth base extending well below lowest corner slope (ZERO floating corners on hills!)
    const dropDepth = Math.max(1.6, baseY - minCornerY + 1.8);
    const plinth = MeshBuilder.CreateBox(`${name}_plinth`, { width: w + 0.42, height: dropDepth + 1.1, depth: d + 0.42 }, this.scene);
    plinth.position.set(0, 1.1 - (dropDepth + 1.1) * 0.5, 0);
    plinth.parent = root;
    plinth.material = this.concreteMat;
    this.compoundTrimParts.push(plinth);

    // 4 Structural vertical concrete corner pilasters (breaks up simple box corners!)
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pil = MeshBuilder.CreateBox(`${name}_pil_${sx}_${sz}`, { width: 0.52, height: h + 0.3, depth: 0.52 }, this.scene);
        pil.position.set(sx * (w * 0.5 - 0.08), h * 0.5 + 0.1, sz * (d * 0.5 - 0.08));
        pil.parent = root;
        pil.material = this.concreteMat;
        this.compoundTrimParts.push(pil);
      }
    }

    // Reinforced concrete roof cornice + mid-floor stringcourse band (for 2-story buildings)
    const cornice = MeshBuilder.CreateBox(`${name}_cornice`, { width: w + 0.55, height: 0.55, depth: d + 0.55 }, this.scene);
    cornice.position.set(0, h + 0.15, 0);
    cornice.parent = root;
    cornice.material = this.concreteMat;
    this.compoundTrimParts.push(cornice);

    if (h > 6.5) {
      const midBand = MeshBuilder.CreateBox(`${name}_midband`, { width: w + 0.32, height: 0.32, depth: d + 0.32 }, this.scene);
      midBand.position.set(0, 4.15, 0);
      midBand.parent = root;
      midBand.material = this.concreteMat;
      this.compoundTrimParts.push(midBand);
    }

    // Stepped & battle-notched roof parapet walls (breaks up flat rectilinear roofline + creates authentic sniper firing notches!)
    for (const side of [-1, 1]) {
      const segW = w * 0.37;
      for (const sx of [-1, 1]) {
        const pH = sx === side ? 1.15 : 0.78; // Asymmetric war-damaged height variation
        const pZ = MeshBuilder.CreateBox(`${name}_par_z_${side}_${sx}`, { width: segW, height: pH, depth: 0.42 }, this.scene);
        pZ.position.set(sx * (w * 0.5 - segW * 0.5 + 0.12), h + 0.42 + pH * 0.5, side * (d * 0.5 - 0.15));
        pZ.parent = root;
        pZ.material = this.concreteMat;
        this.compoundTrimParts.push(pZ);
      }

      const pX = MeshBuilder.CreateBox(`${name}_par_x_${side}`, { width: 0.42, height: side === 1 ? 1.05 : 0.76, depth: d * 0.84 }, this.scene);
      pX.position.set(side * (w * 0.5 - 0.15), h + (side === 1 ? 0.90 : 0.76), 0);
      pX.parent = root;
      pX.material = this.concreteMat;
      this.compoundTrimParts.push(pX);
    }

    // Real 3D Framed Architectural Window Bays (lintel + sill + jambs + center mullion around dark recessed glass!)
    const floors = h > 6.5 ? 2 : 1;
    const colsX = Math.max(2, Math.floor(w / 3.4));
    for (let fl = 0; fl < floors; fl++) {
      const wy = 2.55 + fl * 3.3;
      if (wy > h - 1.2) continue;
      for (let c = 0; c < colsX; c++) {
        const wx = -w * 0.5 + ((c + 0.5) / colsX) * w;
        for (const side of [-1, 1]) {
          // Ground-floor center bay on front facade becomes a recessed concrete-canopy doorway!
          if (fl === 0 && side === 1 && c === Math.floor(colsX / 2)) {
            const door = MeshBuilder.CreateBox(`${name}_door`, { width: 1.55, height: 2.55, depth: 0.24 }, this.scene);
            door.position.set(wx, 1.85, side * (d * 0.5 + 0.01));
            door.parent = root;
            door.material = this.winDarkMat;
            this.compoundDarkParts.push(door);

            const canopy = MeshBuilder.CreateBox(`${name}_canopy`, { width: 2.15, height: 0.24, depth: 0.95 }, this.scene);
            canopy.position.set(wx, 3.22, side * (d * 0.5 + 0.35));
            canopy.parent = root;
            canopy.material = this.concreteMat;
            this.compoundTrimParts.push(canopy);
            continue;
          }

          const zFace = side * (d * 0.5 + 0.02);
          const wBay = MeshBuilder.CreateBox(`${name}_w_${fl}_${c}_${side}`, { width: 1.38, height: 1.72, depth: 0.14 }, this.scene);
          wBay.position.set(wx, wy, zFace);
          wBay.parent = root;
          wBay.material = this.winDarkMat;
          this.compoundDarkParts.push(wBay);

          // Top concrete lintel + bottom projecting sill
          const lintel = MeshBuilder.CreateBox(`${name}_lint_${fl}_${c}_${side}`, { width: 1.72, height: 0.22, depth: 0.28 }, this.scene);
          lintel.position.set(wx, wy + 0.94, side * (d * 0.5 + 0.08));
          lintel.parent = root;
          lintel.material = this.concreteMat;
          this.compoundTrimParts.push(lintel);

          const sill = MeshBuilder.CreateBox(`${name}_sill_${fl}_${c}_${side}`, { width: 1.76, height: 0.22, depth: 0.36 }, this.scene);
          sill.position.set(wx, wy - 0.94, side * (d * 0.5 + 0.11));
          sill.parent = root;
          sill.material = this.concreteMat;
          this.compoundTrimParts.push(sill);

          // Left & right protruding masonry jambs + thin vertical center mullion
          for (const jSide of [-1, 1]) {
            const jamb = MeshBuilder.CreateBox(`${name}_jamb_${fl}_${c}_${side}_${jSide}`, { width: 0.16, height: 1.72, depth: 0.24 }, this.scene);
            jamb.position.set(wx + jSide * 0.72, wy, side * (d * 0.5 + 0.07));
            jamb.parent = root;
            jamb.material = this.concreteMat;
            this.compoundTrimParts.push(jamb);
          }
          const mullion = MeshBuilder.CreateBox(`${name}_mul_${fl}_${c}_${side}`, { width: 0.09, height: 1.72, depth: 0.20 }, this.scene);
          mullion.position.set(wx, wy, side * (d * 0.5 + 0.07));
          mullion.parent = root;
          mullion.material = this.concreteMat;
          this.compoundTrimParts.push(mullion);
        }
      }
      // End-wall framed windows
      for (const side of [-1, 1]) {
        const eBay = MeshBuilder.CreateBox(`${name}_ew_${fl}_${side}`, { width: 0.14, height: 1.72, depth: 1.44 }, this.scene);
        eBay.position.set(side * (w * 0.5 + 0.02), wy, 0);
        eBay.parent = root;
        eBay.material = this.winDarkMat;
        this.compoundDarkParts.push(eBay);

        const eLintel = MeshBuilder.CreateBox(`${name}_elint_${fl}_${side}`, { width: 0.28, height: 0.22, depth: 1.76 }, this.scene);
        eLintel.position.set(side * (w * 0.5 + 0.08), wy + 0.94, 0);
        eLintel.parent = root;
        eLintel.material = this.concreteMat;
        this.compoundTrimParts.push(eLintel);

        const eSill = MeshBuilder.CreateBox(`${name}_esill_${fl}_${side}`, { width: 0.34, height: 0.22, depth: 1.78 }, this.scene);
        eSill.position.set(side * (w * 0.5 + 0.11), wy - 0.94, 0);
        eSill.parent = root;
        eSill.material = this.concreteMat;
        this.compoundTrimParts.push(eSill);
      }
    }

    // Rooftop concrete stairwell access penthouse + steel HVAC ducting + comms mast (kills boxy slab silhouette!)
    const penthouse = MeshBuilder.CreateBox(`${name}_pent`, { width: 2.8, height: 2.1, depth: 2.4 }, this.scene);
    penthouse.position.set(-w * 0.18, h + 1.25, -d * 0.12);
    penthouse.parent = root;
    penthouse.material = this.concreteMat;
    this.compoundTrimParts.push(penthouse);

    const hvac = MeshBuilder.CreateBox(`${name}_hvac`, { width: 2.2, height: 1.35, depth: 1.8 }, this.scene);
    hvac.position.set(w * 0.20, h + 0.95, d * 0.14);
    hvac.parent = root;
    hvac.material = this.winDarkMat;
    this.compoundDarkParts.push(hvac);

    const ventPipe = MeshBuilder.CreateCylinder(`${name}_vent`, { diameter: 0.42, height: 2.4, tessellation: 8 }, this.scene);
    ventPipe.position.set(w * 0.26, h + 1.85, -d * 0.20);
    ventPipe.parent = root;
    ventPipe.material = this.winDarkMat;
    this.compoundDarkParts.push(ventPipe);

    const ant = MeshBuilder.CreateCylinder(`${name}_ant`, { diameter: 0.12, height: 4.8, tessellation: 6 }, this.scene);
    ant.position.set(-w * 0.25, h + 2.6, d * 0.2);
    ant.parent = root;
    ant.material = this.winDarkMat;
    this.compoundDarkParts.push(ant);

    // Exterior weathered concrete rubble chunks grounded cleanly to actual terrain height along the plinth!
    for (let rb = 0; rb < 3; rb++) {
      const lx = (rb - 1) * (w * 0.34);
      const lz = (rb % 2 === 0 ? 1 : -1) * (d * 0.5 + 0.55);
      const wx = x + lx * cosR + lz * sinR;
      const wz = z - lx * sinR + lz * cosR;
      const groundY = this.terrain.getHeightAt(wx, wz);
      const rChunk = MeshBuilder.CreateBox(
        `${name}_rubble_${rb}`,
        { width: 0.95 + rb * 0.22, height: 0.55 + (rb % 2) * 0.24, depth: 0.85 },
        this.scene
      );
      rChunk.position.set(lx, groundY - baseY + 0.14, lz);
      rChunk.rotation.set(0.10 * rb, 0.55 * rb, -0.08 * rb);
      rChunk.parent = root;
      rChunk.material = this.concreteMat;
      this.compoundTrimParts.push(rChunk);
    }

    root.computeWorldMatrix(true);
    this.compoundRoots.push(root);

    this.destruction.addStaticCollider(`${name}_col`, x, baseY + h * 0.5, z, w + 0.15, h + 1.4, d + 0.15, rotY);
  }

  /** Flushes all 7 war-torn compounds across Caspian Valley into just 4 static GPU draw calls! */
  private flushBatchedCompounds(): void {
    this.mergeStaticGroup(this.compoundBrickParts, 'world_compounds_brick', true, true, 0.22);
    this.mergeStaticGroup(this.compoundConcParts, 'world_compounds_concrete', true, true, 0.22);
    this.mergeStaticGroup(this.compoundTrimParts, 'world_compounds_trim', false, true, 0.25);
    this.mergeStaticGroup(this.compoundDarkParts, 'world_compounds_dark', false, false);
    for (const r of this.compoundRoots) r.dispose();
    this.compoundBrickParts.length = 0;
    this.compoundConcParts.length = 0;
    this.compoundTrimParts.length = 0;
    this.compoundDarkParts.length = 0;
    this.compoundRoots.length = 0;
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

  /** Objective D: Merged Corrugated Airfield Hangar (Grounded Foundations!), Runway & Parked F-16 Fighting Falcon */
  private buildAirfieldD(): void {
    const obj = OBJECTIVES[3];
    const baseY = this.terrain.getGroundHeightOnly(obj.x, obj.z);

    const runway = MeshBuilder.CreateGround('airfield_runway', { width: 20, height: 112 }, this.scene);
    runway.position.set(obj.x + 12, baseY + 0.08, obj.z - 4);
    runway.rotation.y = 0.28;
    const rwTex = new DynamicTexture('runway_tex', { width: 512, height: 1024 }, this.scene, true);
    const ctx = rwTex.getContext() as unknown as CanvasRenderingContext2D;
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
    ctx.fillText('09', 256, 134);
    ctx.save();
    ctx.translate(256, 890);
    ctx.rotate(Math.PI);
    ctx.fillText('27', 0, 0);
    ctx.restore();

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
    runway.material = rwMat;
    runway.receiveShadows = true;
    runway.freezeWorldMatrix();

    // Corrugated steel panel texture for Airfield Hangar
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

    const hangarMat = new PBRMaterial('hangar_steel_pbr', this.scene);
    hangarMat.albedoTexture = corrTex;
    hangarMat.bumpTexture = this.assets.textures.steelNor;
    hangarMat.bumpTexture.level = 0.45;
    hangarMat.metallic = 0.58;
    hangarMat.roughness = 0.50;
    hangarMat.backFaceCulling = false;

    const hangarRoot = new TransformNode('airfield_hangar', this.scene);
    hangarRoot.position.set(obj.x - 16, baseY, obj.z - 6);
    hangarRoot.rotation.y = 0.28;

    const shellParts: Mesh[] = [];
    const ribParts: Mesh[] = [];

    // Grounded concrete hangar apron pad (eliminates any terrain gap/white wedge under hangar walls!)
    const pad = MeshBuilder.CreateBox('hangar_pad', { width: 23, height: 2.2, depth: 26 }, this.scene);
    pad.position.set(0, -1.02, 0);
    pad.parent = hangarRoot;
    pad.material = this.concreteMat;
    pad.receiveShadows = true;
    pad.computeWorldMatrix(true);
    pad.setParent(null);
    pad.freezeWorldMatrix();

    for (const side of [-1, 1]) {
      const hWall = MeshBuilder.CreateBox(`hangar_wall_${side}`, { width: 1.1, height: 9.0, depth: 24.4 }, this.scene);
      hWall.position.set(side * 10, 3.0, 0);
      hWall.parent = hangarRoot;
      hWall.material = hangarMat;
      shellParts.push(hWall);
      const wx = obj.x - 16 + side * 10 * Math.cos(0.28);
      const wz = obj.z - 6 - side * 10 * Math.sin(0.28);
      // Exact rotated OBB matching the hangar side wall (drive & walk right through the hangar interior!)
      this.destruction.addStaticCollider(`hangar_wcol_${side}`, wx, baseY + 3.75, wz, 1.35, 8.2, 24.4, 0.28);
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
    }

    hangarRoot.computeWorldMatrix(true);
    this.mergeStaticGroup(shellParts, 'airfield_hangar_shell_merged', true, true);
    this.mergeStaticGroup(ribParts, 'airfield_hangar_ribs_merged', false, false);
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
          diameter: 16,
          height: 0.56,
          tessellation: 24,
          faceUV: [new Vector4(0, 0, 0.05, 0.05), new Vector4(0, 0, 0.05, 0.05), new Vector4(0, 0, 1, 1)],
        },
        this.scene
      );
      pad.position.set(padX, padY + 0.04, padZ);
      const padTex = new DynamicTexture(`helipad_tex_${hq.team}`, 256, this.scene, false);
      const ctx = padTex.getContext();
      ctx.fillStyle = '#343940';
      ctx.fillRect(0, 0, 256, 256);
      ctx.strokeStyle = '#e5a920';
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.arc(128, 128, 104, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#e5a920';
      ctx.fillRect(82, 68, 18, 120);
      ctx.fillRect(156, 68, 18, 120);
      ctx.fillRect(82, 118, 92, 20);
      padTex.update();
      const padMat = new PBRMaterial(`helipad_mat_${hq.team}`, this.scene);
      padMat.albedoTexture = padTex;
      padMat.bumpTexture = this.assets.textures.concreteNor;
      padMat.bumpTexture.level = 0.4;
      padMat.metallic = 0.05;
      padMat.roughness = 0.86;
      pad.material = padMat;
      pad.receiveShadows = true;
      pad.freezeWorldMatrix();

      // Command bunker set cleanly behind staging yard; sandbag gate flanks OUTSIDE the vehicle exit highway!
      this.buildWarTornCompound(`hq_cmd_${hq.team}`, hq.x - s * 20, hq.z - s * 18, 10.5, 5.4, 7.6, hq.team === 'US' ? 0.6 : -2.4, false);
      this.addDestructibleWall(`hq_gate_${hq.team}`, hq.x + s * 22, hq.z - s * 10, 7.5, 1.55, 0.9, 0.78, this.sandbagMat, 120);
    }

    // RU Naval Base Coastal Forward Fighter Airstrip (flush 96m paved tarmac strip for RU SU-35S Flanker!)
    const ruStripY = this.terrain.getGroundHeightOnly(306, 340);
    const ruRunway = MeshBuilder.CreateGround('ru_forward_runway', { width: 16, height: 96 }, this.scene);
    ruRunway.position.set(306, ruStripY + 0.08, 340);
    ruRunway.rotation.y = -1.52;
    ruRunway.material = this.runwayMat ?? this.concreteMat;
    ruRunway.receiveShadows = true;
    ruRunway.freezeWorldMatrix();
  }

  /** Concrete Naval Base Harbor Piers with Mooring Bollards & Pilings for US & RU Naval Fleets (2 merged draw calls!) */
  private buildNavalPiers(): void {
    const concParts: Mesh[] = [];
    const steelParts: Mesh[] = [];
    const roots: TransformNode[] = [];

    for (const team of ['US', 'RU'] as const) {
      const berth = NAVAL_BERTHS[team].pier;
      const root = new TransformNode(`naval_pier_${team}`, this.scene);
      root.position.set(berth.x, 0, berth.z);
      root.rotation.y = berth.rotY;
      roots.push(root);

      // Sturdy concrete pier deck extending from beach out into deep water (top surface at +1.45m above waterline)
      const deck = MeshBuilder.CreateBox(`pier_deck_${team}`, { width: 32, height: 1.4, depth: 8.4 }, this.scene);
      deck.position.set(0, 0.75, 0);
      deck.parent = root;
      deck.material = this.concreteMat;
      concParts.push(deck);

      // Deep submerged concrete pier pilings anchored down into seabed
      for (const px of [-12, -4, 4, 12]) {
        for (const pz of [-3.2, 3.2]) {
          const piling = MeshBuilder.CreateCylinder(`pier_pile_${team}_${px}_${pz}`, { diameter: 0.9, height: 14, tessellation: 8 }, this.scene);
          piling.position.set(px, -6.5, pz);
          piling.parent = root;
          piling.material = this.concreteMat;
          concParts.push(piling);
        }
        // Steel mooring bollards along pier edge
        for (const pz of [-3.7, 3.7]) {
          const bollard = MeshBuilder.CreateCylinder(`pier_bol_${team}_${px}_${pz}`, { diameter: 0.36, height: 0.62, tessellation: 8 }, this.scene);
          bollard.position.set(px, 1.72, pz);
          bollard.parent = root;
          bollard.material = this.darkMetalMat;
          steelParts.push(bollard);
        }
      }

      // Single OBB collider for pier structure (prevents ships from clipping through the concrete pier!)
      this.destruction.addStaticCollider(`naval_pier_col_${team}`, berth.x, -0.5, berth.z, 32.0, 4.2, 8.6, berth.rotY);
    }

    for (const r of roots) r.computeWorldMatrix(true);
    this.mergeStaticGroup(concParts, 'naval_piers_concrete_merged', true, true, 0.35);
    this.mergeStaticGroup(steelParts, 'naval_piers_steel_merged', false, false);
    for (const r of roots) r.dispose();
  }

  /**
   * Generates an ultra-fine, sharp alpha-tested 512x512 Caspian Conifer Spruce Needle Twig texture
   * with ragged airy dark-to-olive spruce needle shoots (65% open air gaps — ZERO solid fern paddles!)
   * and alpha-dilated conifer RGB padding so mipmaps stay crisp at any distance!
   */
  private createPineBoughTexture(): DynamicTexture {
    const tex = new DynamicTexture('caspian_pine_bough_tex', 512, this.scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 512, 512);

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
      // Multi-depth 3D-shaded spruce needles: deep woody shadow core -> sunlit warm olive-emerald tips!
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
          // Deep shadowed inner needle base -> sunlit warm olive-spruce needle tip
          grad.addColorStop(0.0, `rgb(${Math.round(24 * sunLit)},${Math.round(40 * sunLit)},${Math.round(20 * sunLit)})`);
          grad.addColorStop(0.55, `rgb(${Math.round(48 * sunLit)},${Math.round(80 * sunLit)},${Math.round(36 * sunLit)})`);
          grad.addColorStop(1.0, `rgb(${Math.min(165, Math.round(86 * sunLit))},${Math.min(190, Math.round(118 * sunLit))},${Math.min(98, Math.round(50 * sunLit))})`);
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

    // Alpha-dilate conifer green into transparent pixels for clean mipmaps
    const img = ctx.getImageData(0, 0, 512, 512);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 20) {
        d[i] = 52;
        d[i + 1] = 84;
        d[i + 2] = 38;
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
  }

  /** Generates a rich 512x512 Golden-Autumn Caspian Birch / Poplar deciduous leaf cluster alpha texture! */
  private createAutumnLeafClusterTexture(): DynamicTexture {
    const tex = new DynamicTexture('caspian_birch_leaves_tex', 512, this.scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 512, 512);

    let s = 314159;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    // Delicate dark twigs radiating inside the leaf cluster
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

    // 560 individual crisp birch/poplar leaves in iconic Caspian Border autumn gold, ochre, russet & olive!
    const palette = [
      [182, 134, 44],  // Sunlit Caspian Gold
      [158, 108, 36],  // Warm Autumn Ochre
      [136, 78, 32],   // Burnt Russet Amber
      [112, 122, 46],  // Late-Summer Olive Gold
      [196, 154, 58],  // Bright Golden Tip
      [88, 104, 42],   // Shadowed Olive Leaf
    ];
    for (let i = 0; i < 560; i++) {
      const a = rnd() * Math.PI * 2;
      const rad = Math.pow(rnd(), 0.60) * 222;
      const lx = 256 + Math.cos(a) * rad * 0.96;
      const ly = 248 + Math.sin(a) * rad * 0.92;
      if (lx < 16 || lx > 496 || ly < 16 || ly > 496) continue;
      const col = palette[Math.floor(rnd() * palette.length)];
      const v = 0.80 + rnd() * 0.36;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(rnd() * Math.PI * 2);
      const rx = 6.2 + rnd() * 8.5;
      const ry = 3.8 + rnd() * 5.0;
      ctx.fillStyle = `rgb(${Math.min(186, Math.round(col[0] * v))},${Math.min(156, Math.round(col[1] * v))},${Math.min(82, Math.round(col[2] * v))})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const img = ctx.getImageData(0, 0, 512, 512);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 140) {
        d[i] = 112;
        d[i + 1] = 80;
        d[i + 2] = 32;
        if (d[i + 3] < 96) d[i + 3] = 0;
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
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
    foliageMat.albedoColor = new Color3(0.76, 0.86, 0.64);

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
      }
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
    const bctx = bTex.getContext() as unknown as CanvasRenderingContext2D;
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
    leafMat.roughness = 0.90;
    leafMat.specularIntensity = 0.12;
    leafMat.environmentIntensity = 0.48;
    leafMat.albedoColor = new Color3(0.80, 0.74, 0.58);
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
      }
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

    const tex = new DynamicTexture('caspian_wild_grass_tex', 256, this.scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 256, 256);

    let s = 77331;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 140; i++) {
      const bx = 8 + rnd() * 240;
      const h = 68 + rnd() * 144;
      const lean = (rnd() - 0.5) * 86;
      const g = ctx.createLinearGradient(bx, 256, bx + lean, 256 - h);
      const dry = rnd() > 0.44;
      g.addColorStop(0.0, 'rgb(64, 70, 38)');
      g.addColorStop(0.48, dry ? 'rgb(112, 102, 56)' : 'rgb(80, 92, 44)');
      g.addColorStop(1.0, dry ? 'rgb(138, 124, 68)' : 'rgb(102, 114, 54)');
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.1 + rnd() * 1.1;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bx, 256);
      ctx.quadraticCurveTo(bx + lean * 0.44, 256 - h * 0.62, bx + lean, 256 - h);
      ctx.stroke();
    }
    const img = ctx.getImageData(0, 0, 256, 256);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 18) {
        d[i] = 80;
        d[i + 1] = 88;
        d[i + 2] = 46;
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();

    const grassMat = new PBRMaterial('caspian_wild_grass_pbr', this.scene);
    grassMat.albedoTexture = tex;
    grassMat.useAlphaFromAlbedoTexture = true;
    grassMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    grassMat.alphaCutOff = 0.30;
    grassMat.backFaceCulling = false;
    grassMat.metallic = 0.0;
    grassMat.roughness = 0.98;
    grassMat.specularIntensity = 0.03;
    grassMat.environmentIntensity = 0.36;
    grassMat.albedoColor = new Color3(0.76, 0.78, 0.58);
    grassMat.maxSimultaneousLights = 2;

    const cards: Mesh[] = [];
    for (let k = 0; k < 3; k++) {
      const p = MeshBuilder.CreatePlane(`grass_c_${k}`, { width: 2.35, height: 0.54 }, this.scene);
      p.position.y = 0.21;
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

    const tex = new DynamicTexture('caspian_woodland_shrub_tex', 256, this.scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 256, 256);
    let s = 44819;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    // Woody branching core twigs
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
    // Layered organic serrated woodland bush leaves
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
    // Alpha-bleed fill so mipmaps never get dark halos
    const img = ctx.getImageData(0, 0, 256, 256);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 20) {
        d[i] = 68;
        d[i + 1] = 84;
        d[i + 2] = 42;
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();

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
    shrubMat.albedoColor = new Color3(0.84, 0.88, 0.74);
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
  private async scatterEnvironmentThinInstances(): Promise<void> {
    const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));
    let seed = 421337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const plumeSpots = [
      { x: OBJECTIVES[0].x + 28, z: OBJECTIVES[0].z - 22, rotY: 0.48 },
      { x: OBJECTIVES[1].x + 32, z: OBJECTIVES[1].z - 24, rotY: -0.75 },
      { x: OBJECTIVES[2].x - 26, z: OBJECTIVES[2].z - 22, rotY: 1.15 },
      { x: OBJECTIVES[4].x - 30, z: OBJECTIVES[4].z + 18, rotY: 2.25 },
    ];

    const isInsideAirfieldApron = (x: number, z: number): boolean => {
      const c = Math.cos(0.28);
      const s = Math.sin(0.28);
      const dx = x - (OBJECTIVES[3].x + 4);
      const dz = z - (OBJECTIVES[3].z - 4);
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      if (Math.abs(lx) < 35 && Math.abs(lz) < 62) return true;
      const rdx = x - (OBJECTIVES[3].x + 12);
      const rdz = z - (OBJECTIVES[3].z - 4);
      const rlx = rdx * c - rdz * s;
      const rlz = rdx * s + rdz * c;
      if (Math.abs(rlx) < 26 && rlz > -82 && rlz < 120) return true;
      const ruC = Math.cos(-1.52);
      const ruS = Math.sin(-1.52);
      const rudx = x - 306;
      const rudz = z - 340;
      const rulx = rudx * ruC - rudz * ruS;
      const rulz = rudx * ruS + rudz * ruC;
      return Math.abs(rulx) < 22 && rulz > -58 && rulz < 125;
    };

    const isNearBridge = (x: number, z: number, pad = 14): boolean => {
      for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
        const b = ARCHIPELAGO_BRIDGES[bi];
        const dx = x - b.cx;
        const dz = z - b.cz;
        const lx = dx * b.cos - dz * b.sin;
        const lz = dx * b.sin + dz * b.cos;
        if (Math.abs(lx) < b.halfSpan + pad && Math.abs(lz) < b.deckWidth * 0.5 + pad) return true;
      }
      return false;
    };

    const isClearForProp = (x: number, z: number, minObjDist: number, checkRad = 1.5): boolean => {
      if (Math.abs(x) > MAP_HALF - 22 || Math.abs(z) > MAP_HALF - 22) return false;
      if (this.terrain.getRoadMask(x, z) > 0.14) return false;
      if (isNearBridge(x, z, 11)) return false;
      if (isInsideAirfieldApron(x, z)) return false;
      for (const p of plumeSpots) {
        if (Math.hypot(x - p.x, z - p.z) < 22.0) return false;
      }
      for (const obj of OBJECTIVES) {
        if (Math.hypot(x - obj.x, z - obj.z) < minObjDist) return false;
      }
      for (const hq of [HQ_SPAWNS.US, HQ_SPAWNS.RU]) {
        if (Math.hypot(x - hq.x, z - hq.z) < 42) return false;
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

    const sampleIslandPoint = (marginScale = 0.84): { x: number; z: number } => {
      const isl = ISLAND_DEFS[Math.floor(rand() * ISLAND_DEFS.length)];
      const ang = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * marginScale;
      const lx = Math.cos(ang) * isl.rx * rad;
      const lz = Math.sin(ang) * isl.rz * rad;
      const c = Math.cos(isl.rot);
      const s = Math.sin(isl.rot);
      return { x: isl.x + lx * c + lz * s, z: isl.z - lx * s + lz * c };
    };

    // 1. Multi-Species Coastal Island Woodland Groves: 240 Conifer Pines + 135 Golden-Autumn Birches across all 7 islands!
    for (let i = 0; i < 2400; i++) {
      const pt = sampleIslandPoint(0.84);
      const x = pt.x;
      const z = pt.z;
      if (!isClearForProp(x, z, 24, 1.8)) continue;
      const y = this.terrain.getGroundHeightOnly(x, z);
      if (y < 2.6 || y > 24.5) continue;
      if (this.terrain.getNormalAtToRef(x, z, this.tmpBuildNorm).y < 0.74) continue;

      const rotY = rand() * Math.PI * 2;
      const sc = 0.80 + rand() * 0.65;
      const preferBirch = y < 10.5 && rand() < 0.40;
      if (preferBirch && birchList.length < 135) {
        const col = this.destruction.addCylinderCollider(`tree_birch_${birchList.length + 1}`, x, z, 0.38 * sc, y - 0.5, y + 7.5);
        birchList.push({ pos: new Vector3(x, y - 0.35, z), rotY, scale: sc * 0.96, collider: col });
      } else if (pineList.length < 240) {
        const col = this.destruction.addCylinderCollider(`tree_pine_${pineList.length + 1}`, x, z, 0.44 * sc, y - 0.5, y + 8.5);
        pineList.push({ pos: new Vector3(x, y - 0.35, z), rotY, scale: sc, collider: col });
      }
      if (pineList.length >= 240 && birchList.length >= 135) break;
    }

    // 2. Woodland Shrubs clustered on dry island slopes
    for (let i = 0; i < 640; i++) {
      const pt = sampleIslandPoint(0.85);
      if (!isClearForProp(pt.x, pt.z, 19, 1.0)) continue;
      if (this.terrain.getRoadMask(pt.x, pt.z) > 0.04) continue;
      const y = this.terrain.getGroundHeightOnly(pt.x, pt.z);
      if (y < 2.2 || y > 18.0) continue;
      if (this.terrain.getNormalAtToRef(pt.x, pt.z, this.tmpBuildNorm).y < 0.80) continue;
      shrubList.push({ pos: new Vector3(pt.x, y - 0.10, pt.z), rotY: rand() * Math.PI * 2, scale: 0.78 + rand() * 0.52 });
      if (shrubList.length >= 120) break;
    }

    // 3. Photoscanned Poly Haven Coastal Boulders (`ph_boulder`) & Drivable Scatter Rocks (`ph_rock`)
    for (let i = 0; i < 900; i++) {
      const pt = sampleIslandPoint(0.92);
      const x = pt.x;
      const z = pt.z;
      if (this.terrain.getRoadMask(x, z) > 0.04) continue;
      if (isNearBridge(x, z, 20)) continue;
      if (isInsideAirfieldApron(x, z)) continue;
      const y = this.terrain.getGroundHeightOnly(x, z);
      if (y < 0.8 || y > 18.5) continue;
      if (this.terrain.getNormalAtToRef(x, z, this.tmpBuildNorm).y < 0.84) continue;
      if (y < 3.4 || y > 10.5) {
        let tooClose = false;
        for (const obj of OBJECTIVES) if (Math.hypot(x - obj.x, z - obj.z) < 28) tooClose = true;
        for (const hq of [HQ_SPAWNS.US, HQ_SPAWNS.RU]) if (Math.hypot(x - hq.x, z - hq.z) < 48) tooClose = true;
        if (!tooClose && !this.destruction.isCircleClear(x, y, z, 2.5, 2.6, true)) tooClose = true;
        if (!tooClose) {
          for (const tr of birchList) if (Math.hypot(x - tr.pos.x, z - tr.pos.z) < 7.0) { tooClose = true; break; }
        }
        if (!tooClose) {
          for (const tr of pineList) if (Math.hypot(x - tr.pos.x, z - tr.pos.z) < 7.0) { tooClose = true; break; }
        }
        if (!tooClose) {
          const sc = 0.85 + rand() * 0.75;
          if (boulderList.length < 44 && rand() < 0.5) {
            boulderList.push({ pos: new Vector3(x, y - 0.16 * sc, z), rotY: rand() * Math.PI * 2, scale: sc });
            this.destruction.addCylinderCollider(`boulder_${boulderList.length}`, x, z, 0.52 * sc, y - 0.2, y + 1.25 * sc);
          } else if (rockList.length < 52) {
            rockList.push({ pos: new Vector3(x, y - 0.12 * sc, z), rotY: rand() * Math.PI * 2, scale: sc * 0.72 });
          }
        }
      }
      if (boulderList.length >= 44 && rockList.length >= 52) break;
    }

    // 4. Dense Fine-Bladed Windswept Coastal Meadow Grass clustered across all 7 islands (zero-GC getNormalAtToRef!)
    const usPadX = HQ_SPAWNS.US.x - 18;
    const usPadZ = HQ_SPAWNS.US.z + 16;
    const ruPadX = HQ_SPAWNS.RU.x + 18;
    const ruPadZ = HQ_SPAWNS.RU.z - 16;
    for (let i = 0; i < 28000; i++) {
      const pt = sampleIslandPoint(0.86);
      const x = pt.x;
      const z = pt.z;
      const swath = Math.sin(x * 0.045) * Math.cos(z * 0.041) + Math.sin((x + z) * 0.028) * 0.5;
      if (swath < -0.25 && rand() < 0.70) continue;
      if (this.terrain.getRoadMask(x, z) > 0.17) continue;
      if (isInsideAirfieldApron(x, z)) continue;
      if (isNearBridge(x, z, 8.5)) continue;
      if (Math.hypot(x - usPadX, z - usPadZ) < 11.2 || Math.hypot(x - ruPadX, z - ruPadZ) < 11.2) continue;
      const y = this.terrain.getGroundHeightOnly(x, z);
      if (y < 2.2 || y > 17.5) continue;
      if (this.terrain.getNormalAtToRef(x, z, this.tmpBuildNorm).y < 0.78) continue;
      const isCoastal = y < 4.0;
      grassList.push({
        pos: new Vector3(x, y - 0.08, z),
        rotY: rand() * Math.PI * 2,
        scale: isCoastal ? 1.14 + rand() * 0.72 : 0.90 + rand() * 0.88,
      });
      if (grassList.length >= 6400) break;
    }

    // 5. Destructible Poly Haven Concrete Jersey Barriers & Wooden Military Supply Crates fortifying Objectives A–E!
    const barrierList: { pos: Vector3; rotY: number; scale: number; collider: ColliderBox; centerPos: Vector3 }[] = [];
    const crateList: { pos: Vector3; rotY: number; scale: number; collider: ColliderBox; centerPos: Vector3 }[] = [];

    const tryAddBarrier = (bx: number, bz: number, rotY: number) => {
      if (this.terrain.getRoadMask(bx, bz) > 0.14) return;
      if (isNearBridge(bx, bz, 8)) return;
      const by = this.terrain.getGroundHeightOnly(bx, bz);
      if (by < 2.4) return;
      if (this.terrain.getNormalAtToRef(bx, bz, this.tmpBuildNorm).y < 0.80) return;
      if (!this.destruction.isCircleClear(bx, by, bz, 1.8, 1.85, true)) return;
      const col = this.destruction.addStaticCollider(`barrier_col_${barrierList.length + 1}`, bx, by + 0.56, bz, 2.45, 1.15, 0.72, rotY);
      barrierList.push({ pos: new Vector3(bx, by - 0.08, bz), rotY, scale: 1.0, collider: col, centerPos: new Vector3(bx, by + 0.60, bz) });
    };

    const tryAddCrate = (cx: number, cz: number, rotY: number) => {
      if (this.terrain.getRoadMask(cx, cz) > 0.14) return;
      if (isNearBridge(cx, cz, 8)) return;
      const cy = this.terrain.getGroundHeightOnly(cx, cz);
      if (cy < 2.4) return;
      if (this.terrain.getNormalAtToRef(cx, cz, this.tmpBuildNorm).y < 0.80) return;
      if (!this.destruction.isCircleClear(cx, cy, cz, 1.6, 1.35, true)) return;
      const col = this.destruction.addStaticCollider(`crate_col_${crateList.length + 1}`, cx, cy + 0.54, cz, 1.16, 1.05, 0.98, rotY);
      crateList.push({ pos: new Vector3(cx, cy - 0.06, cz), rotY, scale: 1.05, collider: col, centerPos: new Vector3(cx, cy + 0.56, cz) });
    };

    for (const obj of OBJECTIVES) {
      for (let k = 0; k < 6; k++) {
        const ang = (k / 6) * Math.PI * 2 + 0.35;
        const r = obj.id === 'E' ? 14.5 + (k % 2) * 4.0 : 12.5 + (k % 2) * 4.5;
        const bx = obj.x + Math.cos(ang) * r;
        const bz = obj.z + Math.sin(ang) * r;
        if (obj.id === 'D' && isInsideAirfieldApron(bx, bz)) continue;
        tryAddBarrier(bx, bz, ang + Math.PI * 0.5);
      }
      for (let k = 0; k < 3; k++) {
        const ang = (k / 3) * Math.PI * 2 + 1.1;
        const r = obj.id === 'E' ? 12.8 : 9.2;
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
      { x: OBJECTIVES[2].x - 26, z: OBJECTIVES[2].z - 22, rotY: 1.15 },
      { x: OBJECTIVES[4].x - 30, z: OBJECTIVES[4].z + 18, rotY: 2.25 },
    ];

    const charredMat = new PBRMaterial('bf_charred_wreck_pbr', this.scene);
    charredMat.albedoTexture = this.assets.textures.steelDiff;
    charredMat.bumpTexture = this.assets.textures.armorNor;
    charredMat.bumpTexture.level = 0.9;
    charredMat.albedoColor = new Color3(0.055, 0.052, 0.048);
    charredMat.metallic = 0.36;
    charredMat.roughness = 0.88;
    charredMat.emissiveColor = new Color3(0.012, 0.003, 0.0);

    const scorchTex = new DynamicTexture('bf_blast_scorch_tex', 128, this.scene, false);
    const sctx = scorchTex.getContext() as unknown as CanvasRenderingContext2D;
    const sg = sctx.createRadialGradient(64, 64, 6, 64, 64, 60);
    sg.addColorStop(0.0, 'rgba(14, 12, 10, 0.92)');
    sg.addColorStop(0.55, 'rgba(26, 22, 18, 0.62)');
    sg.addColorStop(1.0, 'rgba(26, 22, 18, 0.0)');
    sctx.fillStyle = sg;
    sctx.fillRect(0, 0, 128, 128);
    scorchTex.hasAlpha = true;
    scorchTex.update();

    const scorchMat = new PBRMaterial('bf_blast_scorch_pbr', this.scene);
    scorchMat.albedoTexture = scorchTex;
    scorchMat.useAlphaFromAlbedoTexture = true;
    scorchMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    scorchMat.metallic = 0.0;
    scorchMat.roughness = 0.98;
    scorchMat.zOffset = -2;

    const wreckParts: Mesh[] = [];
    const scorchParts: Mesh[] = [];

    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      const gy = this.terrain.getGroundHeightOnly(sp.x, sp.z);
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

  /** Periodic F-16D/F-15E supersonic air-superiority flybys sweeping across the 880m Iron Archipelago! */
  private setupAmbientF15(): void {
    const inst = this.assets.instantiate('jet_f15', 'flyby_f15', true);
    if (!inst) return;
    const kept: Mesh[] = [];
    const oldMats = new Set<any>();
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
        kept.push(m);
      }
    }
    this.assets.normalizeTransform(inst.root, { targetLength: 16, rotY: Math.PI, groundAtZero: false });
    this.assets.forceUpdateHierarchy(inst.root);
    if (kept.length > 0) {
      const flyMat = new PBRMaterial('bf_mil_flyby_f15_pbr', this.scene);
      flyMat.albedoColor = new Color3(0.46, 0.50, 0.54);
      flyMat.metallic = 0.42;
      flyMat.roughness = 0.48;
      flyMat.maxSimultaneousLights = 2;
      for (const km of kept) {
        km.setParent(null);
        km.bakeCurrentTransformIntoVertices();
        km.material = flyMat;
        km.isPickable = false;
      }
      inst.root.scaling.set(1, 1, 1);
      inst.root.position.set(0, 0, 0);
      inst.root.rotation.set(0, 0, 0);
      const mergedJet = kept.length === 1 ? kept[0] : Mesh.MergeMeshes(kept, true, true, undefined, false, false);
      if (mergedJet) {
        mergedJet.name = 'flyby_f15_merged';
        mergedJet.material = flyMat;
        mergedJet.parent = inst.root;
        mergedJet.isPickable = false;
      }
      for (const om of oldMats) {
        if (om && om !== flyMat) om.dispose(false, false);
      }
    }

    const abMat = new StandardMaterial('f15_afterburner_mat', this.scene);
    abMat.emissiveColor = new Color3(1.0, 0.56, 0.14);
    abMat.diffuseColor = Color3.Black();
    abMat.disableLighting = true;
    abMat.backFaceCulling = false;
    abMat.alpha = 0.85;
    const cone = MeshBuilder.CreateCylinder(
      'f16_afterburner',
      { diameterTop: 0.84, diameterBottom: 0.06, height: 3.6, tessellation: 10 },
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

    // Distance-cull island meadow grass (>115m), shrubs (>155m), and distant warzone smoke plumes (>285m)
    if (camPos) {
      for (let i = 0; i < this.grassIslandChunks.length; i++) {
        const g = this.grassIslandChunks[i];
        const dx = camPos.x - g.cx;
        const dz = camPos.z - g.cz;
        const maxD = g.cullR + 115;
        const show = dx * dx + dz * dz < maxD * maxD && camPos.y < 145;
        if (g.mesh.isEnabled() !== show) g.mesh.setEnabled(show);
      }
      for (let i = 0; i < this.shrubIslandChunks.length; i++) {
        const s = this.shrubIslandChunks[i];
        const dx = camPos.x - s.cx;
        const dz = camPos.z - s.cz;
        const maxD = s.cullR + 155;
        const show = dx * dx + dz * dz < maxD * maxD && camPos.y < 210;
        if (s.mesh.isEnabled() !== show) s.mesh.setEnabled(show);
      }
      for (let i = 0; i < this.ambientPlumes.length; i++) {
        const p = this.ambientPlumes[i];
        const dSq = Vector3.DistanceSquared(camPos, p.pos);
        if (p.active && dSq > 310 * 310) {
          p.active = false;
          p.smoke.emitRate = 0;
          p.fire.emitRate = 0;
        } else if (!p.active && dSq < 275 * 275) {
          p.active = true;
          p.smoke.emitRate = 25;
          p.fire.emitRate = 20;
        }
      }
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
        const zOff = (Math.random() - 0.5) * 260;
        jet.startPos.set(-490, 72 + Math.random() * 24, zOff - 140);
        jet.endPos.set(490, 72 + Math.random() * 24, zOff + 140);
        jet.root.setEnabled(true);
        onJetFlybySound();
      }
    } else {
      jet.progress += dt * 0.16;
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
}
