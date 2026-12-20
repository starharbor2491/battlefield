import {
  Color3,
  DynamicTexture,
  Matrix,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Quaternion,
  Scene,
  Vector3,
  getCanvas2DContext,
} from './babylon';
import { findUnsupportedVoxelIndices, islandEllipseNormSq } from './CombatInvariants';
import { IslandDef } from './Config';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';

export type VoxelMaterialId = 0 | 1 | 2 | 3 | 4 | 5 | 6;

const MAT_MAX_HP: readonly number[] = [0, 72, 48, 52, 92, 68, 40];
const MAT_COLORS: readonly [number, number, number][] = [
  [0, 0, 0],
  [0.64, 0.65, 0.66], // 1: Reinforced Concrete
  [0.62, 0.34, 0.26], // 2: Brick Masonry
  [0.74, 0.63, 0.47], // 3: Desert Sandstone
  [0.32, 0.35, 0.39], // 4: Dark Structural Steel / Roof Slab
  [0.58, 0.63, 0.69], // 5: Arctic Insulated Slate
  [0.58, 0.52, 0.39], // 6: Fortified Sandbag
];

export interface VoxelStructure {
  id: number;
  name: string;
  cx: number;
  baseY: number;
  cz: number;
  rotY: number;
  cosR: number;
  sinR: number;
  voxelSize: number;
  nx: number;
  ny: number;
  nz: number;
  halfLocalX: number;
  halfLocalZ: number;
  // Tight world-space 3D broadphase AABB (strictly finite vertically!)
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  cells: Uint8Array;
  origCells: Uint8Array;
  hp: Uint8Array;
  origHp: Uint8Array;
  intactCount: number;
  initialCount: number;
}

interface DynamicVoxelChunk {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  wx: number;
  wy: number;
  wz: number;
  size: number;
  r: number;
  g: number;
  b: number;
  age: number;
  life: number;
  settled: boolean;
  bounces: number;
}

export interface VoxelRayResult {
  t: number;
  structId: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface VoxelStats {
  structureCount: number;
  totalInitialVoxels: number;
  totalIntactVoxels: number;
  destroyedVoxels: number;
  activeFallingChunks: number;
  renderedStaticInstances: number;
}

const MAX_STATIC_VOXELS = 8192;
const MAX_DYNAMIC_CHUNKS = 420;

/**
 * GPU Thin-Instanced Voxel Destruction Physics System (2 draw calls total across the entire battlefield!):
 * - Static voxels across all destructible buildings/bunkers/walls share 1 thin-instanced box mesh (`voxel_static_master`).
 * - Blasted & structurally collapsed voxels eject into a 420-chunk dynamic physics ring buffer (`voxel_debris_master`)
 *   with gravity, 3D tumbling spin, terrain bounce/friction, dust puffs, and grounded settling!
 * - Strictly finite vertical bounds `[baseY, baseY + ny * voxelSize]` on every collision & raycast query!
 */
export class VoxelDestructionSystem {
  public structures: VoxelStructure[] = [];
  private staticMesh: Mesh;
  private debrisMesh: Mesh;
  private voxelMat: PBRMaterial;

  private staticMatrices = new Float32Array(MAX_STATIC_VOXELS * 16);
  private staticColors = new Float32Array(MAX_STATIC_VOXELS * 4);
  private staticDirty = false;
  private staticCount = 0;

  private chunks: DynamicVoxelChunk[] = [];
  private chunkCursor = 0;
  private activeChunkCount = 0;
  private debrisMatrices = new Float32Array(MAX_DYNAMIC_CHUNKS * 16);
  private debrisColors = new Float32Array(MAX_DYNAMIC_CHUNKS * 4);

  private bfsVisited = new Uint8Array(4096);
  private bfsQueue = new Int32Array(4096);

  private tmpScale = new Vector3();
  private tmpPos = new Vector3();
  private tmpQuat = new Quaternion();
  private tmpMat = new Matrix();
  private tmpDustPos = new Vector3();
  private destroyedTotal = 0;

  constructor(
    private scene: Scene,
    private terrain: TerrainSystem,
    private vfx: VFXSystem
  ) {
    this.voxelMat = this.buildVoxelMaterial();

    this.staticMesh = MeshBuilder.CreateBox('voxel_static_master', { size: 1 }, this.scene);
    this.staticMesh.material = this.voxelMat;
    this.staticMesh.isPickable = false;
    this.staticMesh.alwaysSelectAsActiveMesh = true;
    this.staticMesh.receiveShadows = true;
    this.staticMesh.thinInstanceSetBuffer('matrix', this.staticMatrices, 16, false);
    this.staticMesh.thinInstanceSetBuffer('color', this.staticColors, 4, false);
    this.staticMesh.thinInstanceCount = 0;

    this.debrisMesh = MeshBuilder.CreateBox('voxel_debris_master', { size: 1 }, this.scene);
    this.debrisMesh.material = this.voxelMat;
    this.debrisMesh.isPickable = false;
    this.debrisMesh.alwaysSelectAsActiveMesh = true;
    this.debrisMesh.receiveShadows = true;
    this.debrisMesh.thinInstanceSetBuffer('matrix', this.debrisMatrices, 16, false);
    this.debrisMesh.thinInstanceSetBuffer('color', this.debrisColors, 4, false);
    this.debrisMesh.thinInstanceCount = 0;

    for (let i = 0; i < MAX_DYNAMIC_CHUNKS; i++) {
      this.chunks.push({
        active: false,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        wx: 0,
        wy: 0,
        wz: 0,
        size: 0.85,
        r: 0.6,
        g: 0.6,
        b: 0.6,
        age: 0,
        life: 8,
        settled: false,
        bounces: 0,
      });
    }
  }

  private buildVoxelMaterial(): PBRMaterial {
    const tex = new DynamicTexture('voxel_block_albedo', { width: 128, height: 128 }, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = '#dcdcdc';
    ctx.fillRect(0, 0, 128, 128);
    // Subtle concrete/masonry grain + bevel edge framing so individual voxel blocks read crisply!
    for (let i = 0; i < 650; i++) {
      const px = (i * 53) % 128;
      const py = (i * 97 + (i >> 3) * 19) % 128;
      const shade = 195 + ((i * 31) % 45);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(px, py, 3, 2);
    }
    ctx.strokeStyle = 'rgba(35,38,42,0.34)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 124, 124);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(5, 122);
    ctx.lineTo(5, 5);
    ctx.lineTo(122, 5);
    ctx.stroke();
    tex.update();

    const mat = new PBRMaterial('voxel_block_pbr', this.scene);
    mat.albedoTexture = tex;
    mat.albedoColor = Color3.White();
    mat.roughness = 0.86;
    mat.metallic = 0.08;
    mat.maxSimultaneousLights = 2;
    return mat;
  }

  public setThermalMode(active: boolean): void {
    this.voxelMat.emissiveColor = active ? new Color3(0.06, 0.06, 0.06) : Color3.Black();
  }

  /**
   * Adds a breachable 3D voxel building (hollow interior, doorways, firing windows, reinforced roof slab).
   * Strictly grounded at `baseY` with finite vertical bounds `[baseY, baseY + ny * voxelSize]`.
   */
  public addVoxelBuilding(
    name: string,
    cx: number,
    baseY: number,
    cz: number,
    rotY: number,
    nx: number,
    ny: number,
    nz: number,
    voxelSize: number,
    wallMat: VoxelMaterialId,
    roofMat: VoxelMaterialId = 4,
    withRoof = true
  ): VoxelStructure {
    const total = nx * ny * nz;
    const cells = new Uint8Array(total);
    const hp = new Uint8Array(total);
    const strideZ = nx;
    const strideY = nx * nz;
    const doorMidX = Math.floor(nx * 0.5);
    const doorMidZ = Math.floor(nz * 0.5);

    let initialCount = 0;
    for (let y = 0; y < ny; y++) {
      const isRoof = withRoof && y === ny - 1;
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const onOuterX = x === 0 || x === nx - 1;
          const onOuterZ = z === 0 || z === nz - 1;
          const onPerimeter = onOuterX || onOuterZ;
          if (!isRoof && !onPerimeter) continue;

          // Carve walk-through doorways on front/back walls (lower 2-3 voxels) so players can enter & fight inside!
          if (!isRoof && onOuterZ && y < Math.min(3, ny - 1) && Math.abs(x - doorMidX) <= 1 && nx >= 6) {
            continue;
          }
          // Carve tactical firing windows on side walls (mid-height)
          if (!isRoof && onOuterX && y === Math.floor(ny * 0.5) && Math.abs(z - doorMidZ) <= 1 && nz >= 6) {
            continue;
          }

          const matId: VoxelMaterialId = isRoof
            ? roofMat
            : (onOuterX && onOuterZ)
            ? 1 // Reinforced corner pillars
            : wallMat;
          const idx = y * strideY + z * strideZ + x;
          cells[idx] = matId;
          hp[idx] = MAT_MAX_HP[matId];
          initialCount++;
        }
      }
    }

    return this.registerStructure(name, cx, baseY, cz, rotY, nx, ny, nz, voxelSize, cells, hp, initialCount);
  }

  /**
   * Adds a breachable multi-voxel defensive fortification wall / pillbox parapet!
   */
  public addVoxelWall(
    name: string,
    cx: number,
    baseY: number,
    cz: number,
    rotY: number,
    nx: number,
    ny: number,
    nz: number,
    voxelSize: number,
    wallMat: VoxelMaterialId,
    crenellated = false
  ): VoxelStructure {
    const total = nx * ny * nz;
    const cells = new Uint8Array(total);
    const hp = new Uint8Array(total);
    const strideZ = nx;
    const strideY = nx * nz;
    let initialCount = 0;

    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          if (crenellated && y === ny - 1 && (x % 2 === 1)) continue;
          const idx = y * strideY + z * strideZ + x;
          cells[idx] = wallMat;
          hp[idx] = MAT_MAX_HP[wallMat];
          initialCount++;
        }
      }
    }
    return this.registerStructure(name, cx, baseY, cz, rotY, nx, ny, nz, voxelSize, cells, hp, initialCount);
  }

  private registerStructure(
    name: string,
    cx: number,
    baseY: number,
    cz: number,
    rotY: number,
    nx: number,
    ny: number,
    nz: number,
    voxelSize: number,
    cells: Uint8Array,
    hp: Uint8Array,
    initialCount: number
  ): VoxelStructure {
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    const halfLocalX = nx * voxelSize * 0.5;
    const halfLocalZ = nz * voxelSize * 0.5;
    const extX = Math.abs(cosR) * halfLocalX + Math.abs(sinR) * halfLocalZ;
    const extZ = Math.abs(sinR) * halfLocalX + Math.abs(cosR) * halfLocalZ;

    const struct: VoxelStructure = {
      id: this.structures.length,
      name,
      cx,
      baseY,
      cz,
      rotY,
      cosR,
      sinR,
      voxelSize,
      nx,
      ny,
      nz,
      halfLocalX,
      halfLocalZ,
      minX: cx - extX,
      maxX: cx + extX,
      minY: baseY,
      maxY: baseY + ny * voxelSize,
      minZ: cz - extZ,
      maxZ: cz + extZ,
      cells,
      origCells: new Uint8Array(cells),
      hp,
      origHp: new Uint8Array(hp),
      intactCount: initialCount,
      initialCount,
    };
    this.structures.push(struct);
    this.staticDirty = true;
    return struct;
  }

  /** Converts voxel cell `(vx, vy, vz)` center into world coordinates. */
  private voxelCenterToWorld(s: VoxelStructure, vx: number, vy: number, vz: number, out: Vector3): void {
    const lx = (vx + 0.5) * s.voxelSize - s.halfLocalX;
    const lz = (vz + 0.5) * s.voxelSize - s.halfLocalZ;
    out.set(
      s.cx + lx * s.cosR + lz * s.sinR,
      s.baseY + (vy + 0.5) * s.voxelSize,
      s.cz - lx * s.sinR + lz * s.cosR
    );
  }

  private voxelColor(matId: number, vx: number, vy: number, vz: number, hpFrac: number): [number, number, number] {
    const base = MAT_COLORS[matId] ?? MAT_COLORS[1];
    // Deterministic per-brick micro-shading + darker charring when damaged
    const h = (((vx * 73 + vy * 31 + vz * 113) & 31) / 31 - 0.5) * 0.09;
    const dmgShade = 0.66 + 0.34 * Math.max(0, Math.min(1, hpFrac));
    return [
      Math.max(0.08, Math.min(1.0, (base[0] + h) * dmgShade)),
      Math.max(0.08, Math.min(1.0, (base[1] + h) * dmgShade)),
      Math.max(0.08, Math.min(1.0, (base[2] + h) * dmgShade)),
    ];
  }

  /** Rebuilds the single GPU thin-instance buffer ONLY when a voxel was added, damaged, or destroyed. */
  public flushStaticBuffers(): void {
    if (!this.staticDirty) return;
    this.staticDirty = false;

    let count = 0;
    for (let si = 0; si < this.structures.length; si++) {
      const s = this.structures[si];
      if (s.intactCount <= 0) continue;
      const vs = s.voxelSize;
      const strideZ = s.nx;
      const strideY = s.nx * s.nz;
      Quaternion.RotationYawPitchRollToRef(s.rotY, 0, 0, this.tmpQuat);
      this.tmpScale.set(vs * 0.992, vs * 0.992, vs * 0.992);

      for (let y = 0; y < s.ny; y++) {
        const yOff = y * strideY;
        const wy = s.baseY + (y + 0.5) * vs;
        for (let z = 0; z < s.nz; z++) {
          const zOff = yOff + z * strideZ;
          const lz = (z + 0.5) * vs - s.halfLocalZ;
          for (let x = 0; x < s.nx; x++) {
            const idx = zOff + x;
            const matId = s.cells[idx];
            if (matId === 0) continue;
            if (count >= MAX_STATIC_VOXELS) break;

            const lx = (x + 0.5) * vs - s.halfLocalX;
            this.tmpPos.set(
              s.cx + lx * s.cosR + lz * s.sinR,
              wy,
              s.cz - lx * s.sinR + lz * s.cosR
            );
            Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, this.tmpPos, this.tmpMat);
            this.tmpMat.copyToArray(this.staticMatrices, count * 16);

            const maxHp = MAT_MAX_HP[matId] || 50;
            const [r, g, b] = this.voxelColor(matId, x, y, z, s.hp[idx] / maxHp);
            const cOff = count * 4;
            this.staticColors[cOff] = r;
            this.staticColors[cOff + 1] = g;
            this.staticColors[cOff + 2] = b;
            this.staticColors[cOff + 3] = 1.0;
            count++;
          }
          if (count >= MAX_STATIC_VOXELS) break;
        }
        if (count >= MAX_STATIC_VOXELS) break;
      }
    }

    this.staticCount = count;
    this.staticMesh.thinInstanceCount = count;
    if (count > 0) {
      this.staticMesh.thinInstanceBufferUpdated('matrix');
      this.staticMesh.thinInstanceBufferUpdated('color');
    }
  }

  private spawnFallingChunk(
    wx: number,
    wy: number,
    wz: number,
    velX: number,
    velY: number,
    velZ: number,
    size: number,
    matId: number,
    vx: number,
    vy: number,
    vz: number
  ): void {
    const c = this.chunks[this.chunkCursor];
    this.chunkCursor = (this.chunkCursor + 1) % MAX_DYNAMIC_CHUNKS;
    const [r, g, b] = this.voxelColor(matId, vx, vy, vz, 0.14);
    const scorch = 0.68 + Math.random() * 0.16;
    c.active = true;
    c.px = wx;
    c.py = wy;
    c.pz = wz;
    c.vx = velX;
    c.vy = velY;
    c.vz = velZ;
    c.rx = Math.random() * Math.PI * 2;
    c.ry = Math.random() * Math.PI * 2;
    c.rz = Math.random() * Math.PI * 2;
    c.wx = (Math.random() - 0.5) * 7.5;
    c.wy = (Math.random() - 0.5) * 7.5;
    c.wz = (Math.random() - 0.5) * 7.5;
    c.size = size * (0.72 + Math.random() * 0.24);
    c.r = r * scorch;
    c.g = g * scorch;
    c.b = b * scorch;
    c.age = 0;
    c.life = 7.5 + Math.random() * 4.5;
    c.settled = false;
    c.bounces = 0;
  }

  /** Checks structural support in structure `s` via grounded BFS and drops any floating overhangs into dynamic physics! */
  private collapseUnsupported(s: VoxelStructure, blastCenter?: Vector3): number {
    const total = s.nx * s.ny * s.nz;
    if (total > this.bfsVisited.length) {
      this.bfsVisited = new Uint8Array(total);
      this.bfsQueue = new Int32Array(total);
    }
    const detached = findUnsupportedVoxelIndices(s.cells, s.nx, s.ny, s.nz, this.bfsVisited, this.bfsQueue);
    if (detached.length === 0) return 0;

    const strideZ = s.nx;
    const strideY = s.nx * s.nz;
    let dustCount = 0;
    for (let i = 0; i < detached.length; i++) {
      const idx = detached[i];
      const matId = s.cells[idx];
      if (matId === 0) continue;
      s.cells[idx] = 0;
      s.hp[idx] = 0;
      s.intactCount = Math.max(0, s.intactCount - 1);
      this.destroyedTotal++;

      const vy = Math.floor(idx / strideY);
      const rem = idx - vy * strideY;
      const vz = Math.floor(rem / strideZ);
      const vx = rem - vz * strideZ;
      this.voxelCenterToWorld(s, vx, vy, vz, this.tmpPos);

      let outX = (Math.random() - 0.5) * 4.2;
      let outZ = (Math.random() - 0.5) * 4.2;
      if (blastCenter) {
        const dx = this.tmpPos.x - blastCenter.x;
        const dz = this.tmpPos.z - blastCenter.z;
        const d = Math.hypot(dx, dz) + 0.4;
        outX += (dx / d) * 3.8;
        outZ += (dz / d) * 3.8;
      }
      this.spawnFallingChunk(
        this.tmpPos.x,
        this.tmpPos.y,
        this.tmpPos.z,
        outX,
        1.2 + Math.random() * 2.8,
        outZ,
        s.voxelSize,
        matId,
        vx,
        vy,
        vz
      );
      if (dustCount < 4 && (i % 5 === 0)) {
        this.vfx.spawnImpact(this.tmpPos, Vector3.UpReadOnly, 'concrete');
        dustCount++;
      }
    }
    this.staticDirty = true;
    return detached.length;
  }

  /** Damages a single voxel hit by a bullet/shell/projectile and spawns dynamic tumbling rubble on destruction. */
  public damageVoxel(
    structId: number,
    vx: number,
    vy: number,
    vz: number,
    damage: number,
    hitDir?: Vector3
  ): boolean {
    const s = this.structures[structId];
    if (!s) return false;
    if (vx < 0 || vx >= s.nx || vy < 0 || vy >= s.ny || vz < 0 || vz >= s.nz) return false;
    const idx = vy * s.nx * s.nz + vz * s.nx + vx;
    const matId = s.cells[idx];
    if (matId === 0) return false;

    const remHp = s.hp[idx] - damage;
    this.voxelCenterToWorld(s, vx, vy, vz, this.tmpPos);
    if (remHp > 0) {
      s.hp[idx] = Math.max(1, Math.round(remHp));
      this.staticDirty = true;
      return false;
    }

    s.cells[idx] = 0;
    s.hp[idx] = 0;
    s.intactCount = Math.max(0, s.intactCount - 1);
    this.destroyedTotal++;
    this.staticDirty = true;

    const dirX = hitDir ? hitDir.x * 7.5 : (Math.random() - 0.5) * 6;
    const dirY = hitDir ? Math.max(2.2, hitDir.y * 4.5 + 3.5) : 3.5 + Math.random() * 2.5;
    const dirZ = hitDir ? hitDir.z * 7.5 : (Math.random() - 0.5) * 6;
    this.spawnFallingChunk(
      this.tmpPos.x,
      this.tmpPos.y,
      this.tmpPos.z,
      dirX + (Math.random() - 0.5) * 3.0,
      dirY,
      dirZ + (Math.random() - 0.5) * 3.0,
      s.voxelSize,
      matId,
      vx,
      vy,
      vz
    );
    this.collapseUnsupported(s, this.tmpPos);
    return true;
  }

  /**
   * Carves a 3D organic blast crater through every overlapping voxel structure, ejects blasted blocks into
   * dynamic physics, and triggers structural collapse for any newly unsupported upper floors/roofs!
   */
  public carveBlastSphere(center: Vector3, radius: number, maxDamage: number): number {
    if (radius <= 0.1 || maxDamage <= 0 || this.structures.length === 0) return 0;
    let totalCarved = 0;

    for (let si = 0; si < this.structures.length; si++) {
      const s = this.structures[si];
      if (s.intactCount <= 0) continue;
      // Fast 3D AABB rejection (strictly finite vertically!)
      if (
        center.x + radius < s.minX ||
        center.x - radius > s.maxX ||
        center.y + radius < s.minY ||
        center.y - radius > s.maxY ||
        center.z + radius < s.minZ ||
        center.z - radius > s.maxZ
      ) {
        continue;
      }

      // Transform blast center into structure local coordinates
      const rdx = center.x - s.cx;
      const rdz = center.z - s.cz;
      const locCx = rdx * s.cosR - rdz * s.sinR;
      const locCz = rdx * s.sinR + rdz * s.cosR;
      const locCy = center.y - s.baseY;
      const vs = s.voxelSize;
      const invVs = 1 / vs;

      const x0 = Math.max(0, Math.floor((locCx - radius + s.halfLocalX) * invVs));
      const x1 = Math.min(s.nx - 1, Math.floor((locCx + radius + s.halfLocalX) * invVs));
      const y0 = Math.max(0, Math.floor((locCy - radius) * invVs));
      const y1 = Math.min(s.ny - 1, Math.floor((locCy + radius) * invVs));
      const z0 = Math.max(0, Math.floor((locCz - radius + s.halfLocalZ) * invVs));
      const z1 = Math.min(s.nz - 1, Math.floor((locCz + radius + s.halfLocalZ) * invVs));

      const strideZ = s.nx;
      const strideY = s.nx * s.nz;
      const rSq = radius * radius;
      let structDestroyed = 0;
      let spawnedThisBlast = 0;

      for (let vy = y0; vy <= y1; vy++) {
        const cy = (vy + 0.5) * vs;
        const dy = cy - locCy;
        const dySq = dy * dy;
        for (let vz = z0; vz <= z1; vz++) {
          const cz = (vz + 0.5) * vs - s.halfLocalZ;
          const dz = cz - locCz;
          const dyzSq = dySq + dz * dz;
          if (dyzSq > rSq) continue;
          for (let vx = x0; vx <= x1; vx++) {
            const idx = vy * strideY + vz * strideZ + vx;
            const matId = s.cells[idx];
            if (matId === 0) continue;

            const cxL = (vx + 0.5) * vs - s.halfLocalX;
            const dx = cxL - locCx;
            const distSq = dx * dx + dyzSq;
            if (distSq > rSq) continue;

            const dist = Math.sqrt(distSq);
            const falloff = Math.max(0.18, 1 - dist / (radius + 0.25));
            // Slight deterministic edge roughness so blast holes look jagged & organic, never sterile spheres
            const jitter = 0.84 + (((vx * 19 + vy * 37 + vz * 53) & 15) / 15) * 0.34;
            const dmg = maxDamage * falloff * jitter;

            if (dmg >= s.hp[idx]) {
              s.cells[idx] = 0;
              s.hp[idx] = 0;
              s.intactCount = Math.max(0, s.intactCount - 1);
              this.destroyedTotal++;
              structDestroyed++;
              totalCarved++;

              // Cap per-blast chunk burst at 44 chunks so colossal ICBM blasts remain silky 60fps
              if (spawnedThisBlast < 44) {
                this.voxelCenterToWorld(s, vx, vy, vz, this.tmpPos);
                const ox = this.tmpPos.x - center.x;
                const oy = this.tmpPos.y - center.y;
                const oz = this.tmpPos.z - center.z;
                const oLen = Math.hypot(ox, oy, oz) + 0.25;
                const impulse = Math.min(28, 7.5 + (1 - dist / (radius + 0.2)) * 18.0);
                this.spawnFallingChunk(
                  this.tmpPos.x,
                  this.tmpPos.y,
                  this.tmpPos.z,
                  (ox / oLen) * impulse + (Math.random() - 0.5) * 4.0,
                  Math.max(3.5, (oy / oLen) * impulse + 5.2 + Math.random() * 3.5),
                  (oz / oLen) * impulse + (Math.random() - 0.5) * 4.0,
                  vs,
                  matId,
                  vx,
                  vy,
                  vz
                );
                spawnedThisBlast++;
              }
            } else {
              s.hp[idx] = Math.max(1, Math.round(s.hp[idx] - dmg));
              this.staticDirty = true;
            }
          }
        }
      }

      if (structDestroyed > 0) {
        this.staticDirty = true;
        totalCarved += this.collapseUnsupported(s, center);
      }
    }

    return totalCarved;
  }

  /**
   * Exact finite-Y circle-vs-voxel collision resolution: ONLY tests intact voxels overlapping `[y + 0.18, y + entH]`!
   * Blowing a doorway-sized hole through a voxel wall immediately lets players & vehicles pass cleanly through!
   */
  public resolveCircleCollision(
    px: number,
    py: number,
    pz: number,
    entityHeight: number,
    radius: number,
    out: { x: number; z: number; hit: boolean; normalX: number; normalZ: number }
  ): boolean {
    const entMinY = py + 0.18;
    const entMaxY = py + entityHeight;
    let curX = px;
    let curZ = pz;
    let hit = false;
    let nSumX = 0;
    let nSumZ = 0;
    const skin = 0.012;

    for (let si = 0; si < this.structures.length; si++) {
      const s = this.structures[si];
      if (s.intactCount <= 0) continue;
      if (entMaxY < s.minY || entMinY > s.maxY) continue;
      if (curX + radius < s.minX || curX - radius > s.maxX || curZ + radius < s.minZ || curZ - radius > s.maxZ) {
        continue;
      }

      const vs = s.voxelSize;
      const halfVs = vs * 0.5;
      const invVs = 1 / vs;
      const y0 = Math.max(0, Math.floor((entMinY - s.baseY) * invVs));
      const y1 = Math.min(s.ny - 1, Math.floor((entMaxY - s.baseY) * invVs));
      if (y0 > y1) continue;

      // Local coordinates in structure frame
      const rdx = curX - s.cx;
      const rdz = curZ - s.cz;
      let lx = rdx * s.cosR - rdz * s.sinR;
      let lz = rdx * s.sinR + rdz * s.cosR;

      const x0 = Math.max(0, Math.floor((lx - radius + s.halfLocalX) * invVs));
      const x1 = Math.min(s.nx - 1, Math.floor((lx + radius + s.halfLocalX) * invVs));
      const z0 = Math.max(0, Math.floor((lz - radius + s.halfLocalZ) * invVs));
      const z1 = Math.min(s.nz - 1, Math.floor((lz + radius + s.halfLocalZ) * invVs));

      const strideZ = s.nx;
      const strideY = s.nx * s.nz;
      const radSq = radius * radius;
      let structMoved = false;

      for (let vz = z0; vz <= z1; vz++) {
        const cellCz = (vz + 0.5) * vs - s.halfLocalZ;
        for (let vx = x0; vx <= x1; vx++) {
          // Check if ANY voxel in this (vx, vz) column overlaps [entMinY, entMaxY]
          let solid = false;
          for (let vy = y0; vy <= y1; vy++) {
            if (s.cells[vy * strideY + vz * strideZ + vx] !== 0) {
              solid = true;
              break;
            }
          }
          if (!solid) continue;

          const cellCx = (vx + 0.5) * vs - s.halfLocalX;
          const clX = Math.max(cellCx - halfVs, Math.min(cellCx + halfVs, lx));
          const clZ = Math.max(cellCz - halfVs, Math.min(cellCz + halfVs, lz));
          const dlx = lx - clX;
          const dlz = lz - clZ;
          const distSq = dlx * dlx + dlz * dlz;
          if (distSq < radSq) {
            let plx = 0;
            let plz = 0;
            if (distSq > 1e-8) {
              const d = Math.sqrt(distSq);
              const pen = radius - d + skin;
              plx = (dlx / d) * pen;
              plz = (dlz / d) * pen;
            } else {
              const penX = halfVs - Math.abs(lx - cellCx) + radius + skin;
              const penZ = halfVs - Math.abs(lz - cellCz) + radius + skin;
              if (penX < penZ) plx = lx >= cellCx ? penX : -penX;
              else plz = lz >= cellCz ? penZ : -penZ;
            }
            lx += plx;
            lz += plz;
            const wx = plx * s.cosR + plz * s.sinR;
            const wz = -plx * s.sinR + plz * s.cosR;
            const wLen = Math.hypot(wx, wz) || 1;
            nSumX += wx / wLen;
            nSumZ += wz / wLen;
            hit = true;
            structMoved = true;
          }
        }
      }

      if (structMoved) {
        curX = s.cx + lx * s.cosR + lz * s.sinR;
        curZ = s.cz - lx * s.sinR + lz * s.cosR;
      }
    }

    if (hit) {
      out.x = curX;
      out.z = curZ;
      out.hit = true;
      const nLen = Math.hypot(nSumX, nSumZ);
      if (nLen > 1e-5) {
        out.normalX = nSumX / nLen;
        out.normalZ = nSumZ / nLen;
      }
    }
    return hit;
  }

  /** Fast strictly-finite-Y circle clearance check against live voxels. */
  public isCircleClear(x: number, y: number, z: number, entityHeight: number, radius: number): boolean {
    const entMinY = y + 0.18;
    const entMaxY = y + entityHeight;
    const radSq = radius * radius;

    for (let si = 0; si < this.structures.length; si++) {
      const s = this.structures[si];
      if (s.intactCount <= 0) continue;
      if (entMaxY < s.minY || entMinY > s.maxY) continue;
      if (x + radius < s.minX || x - radius > s.maxX || z + radius < s.minZ || z - radius > s.maxZ) {
        continue;
      }

      const vs = s.voxelSize;
      const halfVs = vs * 0.5;
      const invVs = 1 / vs;
      const y0 = Math.max(0, Math.floor((entMinY - s.baseY) * invVs));
      const y1 = Math.min(s.ny - 1, Math.floor((entMaxY - s.baseY) * invVs));
      if (y0 > y1) continue;

      const rdx = x - s.cx;
      const rdz = z - s.cz;
      const lx = rdx * s.cosR - rdz * s.sinR;
      const lz = rdx * s.sinR + rdz * s.cosR;

      const x0 = Math.max(0, Math.floor((lx - radius + s.halfLocalX) * invVs));
      const x1 = Math.min(s.nx - 1, Math.floor((lx + radius + s.halfLocalX) * invVs));
      const z0 = Math.max(0, Math.floor((lz - radius + s.halfLocalZ) * invVs));
      const z1 = Math.min(s.nz - 1, Math.floor((lz + radius + s.halfLocalZ) * invVs));
      const strideZ = s.nx;
      const strideY = s.nx * s.nz;

      for (let vz = z0; vz <= z1; vz++) {
        const cellCz = (vz + 0.5) * vs - s.halfLocalZ;
        for (let vx = x0; vx <= x1; vx++) {
          let solid = false;
          for (let vy = y0; vy <= y1; vy++) {
            if (s.cells[vy * strideY + vz * strideZ + vx] !== 0) {
              solid = true;
              break;
            }
          }
          if (!solid) continue;
          const cellCx = (vx + 0.5) * vs - s.halfLocalX;
          const clX = Math.max(cellCx - halfVs, Math.min(cellCx + halfVs, lx));
          const clZ = Math.max(cellCz - halfVs, Math.min(cellCz + halfVs, lz));
          const dlx = lx - clX;
          const dlz = lz - clZ;
          if (dlx * dlx + dlz * dlz < radSq) return false;
        }
      }
    }
    return true;
  }

  /**
   * Exact finite-Y vehicle OBB vs voxel collision (with heavy armor crush!).
   * Heavy tanks/ICBM TELs (`crushLevel >= 2`) smash right through voxel masonry walls, exploding voxels into flying chunks!
   */
  public resolveOBBCollision(
    px: number,
    py: number,
    pz: number,
    entityHeight: number,
    halfW: number,
    halfL: number,
    yaw: number,
    crushLevel: number,
    out: { x: number; z: number; hit: boolean; normalX: number; normalZ: number }
  ): boolean {
    const entMinY = py + 0.25;
    const entMaxY = py + entityHeight;
    const boundR = Math.hypot(halfW, halfL);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    let curX = px;
    let curZ = pz;
    let hit = false;
    let nSumX = 0;
    let nSumZ = 0;
    const skin = 0.02;

    for (let si = 0; si < this.structures.length; si++) {
      const s = this.structures[si];
      if (s.intactCount <= 0) continue;
      if (entMaxY < s.minY || entMinY > s.maxY) continue;
      if (curX + boundR < s.minX || curX - boundR > s.maxX || curZ + boundR < s.minZ || curZ - boundR > s.maxZ) {
        continue;
      }

      const vs = s.voxelSize;
      const halfVs = vs * 0.5;
      const invVs = 1 / vs;
      const y0 = Math.max(0, Math.floor((entMinY - s.baseY) * invVs));
      const y1 = Math.min(s.ny - 1, Math.floor((entMaxY - s.baseY) * invVs));
      if (y0 > y1) continue;

      const rdx = curX - s.cx;
      const rdz = curZ - s.cz;
      const vLx = rdx * s.cosR - rdz * s.sinR;
      const vLz = rdx * s.sinR + rdz * s.cosR;

      const x0 = Math.max(0, Math.floor((vLx - boundR + s.halfLocalX) * invVs));
      const x1 = Math.min(s.nx - 1, Math.floor((vLx + boundR + s.halfLocalX) * invVs));
      const z0 = Math.max(0, Math.floor((vLz - boundR + s.halfLocalZ) * invVs));
      const z1 = Math.min(s.nz - 1, Math.floor((vLz + boundR + s.halfLocalZ) * invVs));
      const strideZ = s.nx;
      const strideY = s.nx * s.nz;
      let crushedAny = false;

      for (let vz = z0; vz <= z1; vz++) {
        const cellCz = (vz + 0.5) * vs - s.halfLocalZ;
        for (let vx = x0; vx <= x1; vx++) {
          let solid = false;
          for (let vy = y0; vy <= y1; vy++) {
            if (s.cells[vy * strideY + vz * strideZ + vx] !== 0) {
              solid = true;
              break;
            }
          }
          if (!solid) continue;

          const cellCx = (vx + 0.5) * vs - s.halfLocalX;
          const cellWx = s.cx + cellCx * s.cosR + cellCz * s.sinR;
          const cellWz = s.cz - cellCx * s.sinR + cellCz * s.cosR;

          // Transform voxel center into vehicle OBB local frame
          const dwx = cellWx - curX;
          const dwz = cellWz - curZ;
          const olx = dwx * cosY - dwz * sinY;
          const olz = dwx * sinY + dwz * cosY;

          const clx = Math.max(-halfW, Math.min(halfW, olx));
          const clz = Math.max(-halfL, Math.min(halfL, olz));
          const ex = olx - clx;
          const ez = olz - clz;
          const distSq = ex * ex + ez * ez;
          if (distSq >= halfVs * halfVs) continue;

          // Heavy armored vehicles (Tank / ICBM TEL) smash straight through masonry voxels!
          if (crushLevel >= 2) {
            for (let vy = y0; vy <= y1; vy++) {
              const idx = vy * strideY + vz * strideZ + vx;
              const matId = s.cells[idx];
              if (matId === 0) continue;
              s.cells[idx] = 0;
              s.hp[idx] = 0;
              s.intactCount = Math.max(0, s.intactCount - 1);
              this.destroyedTotal++;
              crushedAny = true;
              this.voxelCenterToWorld(s, vx, vy, vz, this.tmpPos);
              this.spawnFallingChunk(
                this.tmpPos.x,
                this.tmpPos.y,
                this.tmpPos.z,
                sinY * 9 + (Math.random() - 0.5) * 5,
                4.2 + Math.random() * 3.0,
                cosY * 9 + (Math.random() - 0.5) * 5,
                vs,
                matId,
                vx,
                vy,
                vz
              );
            }
            continue;
          }

          let plx = 0;
          let plz = 0;
          if (distSq > 1e-8) {
            const d = Math.sqrt(distSq);
            const pen = halfVs - d + skin;
            plx = -(ex / d) * pen;
            plz = -(ez / d) * pen;
          } else {
            const penX = halfW - Math.abs(olx) + halfVs + skin;
            const penZ = halfL - Math.abs(olz) + halfVs + skin;
            if (penX < penZ) plx = olx >= 0 ? -penX : penX;
            else plz = olz >= 0 ? -penZ : penZ;
          }
          const wx = plx * cosY + plz * sinY;
          const wz = -plx * sinY + plz * cosY;
          curX += wx;
          curZ += wz;
          const wLen = Math.hypot(wx, wz) || 1;
          nSumX += wx / wLen;
          nSumZ += wz / wLen;
          hit = true;
        }
      }

      if (crushedAny) {
        this.staticDirty = true;
        this.tmpPos.set(curX, py + 1.2, curZ);
        this.collapseUnsupported(s, this.tmpPos);
      }
    }

    if (hit) {
      out.x = curX;
      out.z = curZ;
      out.hit = true;
      const nLen = Math.hypot(nSumX, nSumZ);
      if (nLen > 1e-5) {
        out.normalX = nSumX / nLen;
        out.normalZ = nSumZ / nLen;
      }
    }
    return hit;
  }

  /**
   * Exact 3D Amanatides-Woo voxel DDA raycast against all live voxel structures.
   * Strictly finite vertically (`[s.minY, s.maxY]`) and zero-GC!
   */
  public raycastVoxelsToRef(a: Vector3, b: Vector3, maxT: number, out: VoxelRayResult): number {
    out.t = -1;
    out.structId = -1;
    if (this.structures.length === 0) return -1;

    const segMinX = a.x < b.x ? a.x : b.x;
    const segMaxX = a.x > b.x ? a.x : b.x;
    const segMinY = a.y < b.y ? a.y : b.y;
    const segMaxY = a.y > b.y ? a.y : b.y;
    const segMinZ = a.z < b.z ? a.z : b.z;
    const segMaxZ = a.z > b.z ? a.z : b.z;

    let bestT = maxT;
    let bestStruct = -1;
    let bestVx = 0;
    let bestVy = 0;
    let bestVz = 0;

    for (let si = 0; si < this.structures.length; si++) {
      const s = this.structures[si];
      if (s.intactCount <= 0) continue;
      if (
        segMaxX < s.minX ||
        segMinX > s.maxX ||
        segMaxY < s.minY ||
        segMinY > s.maxY ||
        segMaxZ < s.minZ ||
        segMinZ > s.maxZ
      ) {
        continue;
      }

      // Transform segment endpoints to structure grid-unit space [0..nx, 0..ny, 0..nz]
      const invVs = 1 / s.voxelSize;
      const ax0 = a.x - s.cx;
      const az0 = a.z - s.cz;
      const bx0 = b.x - s.cx;
      const bz0 = b.z - s.cz;

      const laX = (ax0 * s.cosR - az0 * s.sinR + s.halfLocalX) * invVs;
      const laY = (a.y - s.baseY) * invVs;
      const laZ = (ax0 * s.sinR + az0 * s.cosR + s.halfLocalZ) * invVs;

      const lbX = (bx0 * s.cosR - bz0 * s.sinR + s.halfLocalX) * invVs;
      const lbY = (b.y - s.baseY) * invVs;
      const lbZ = (bx0 * s.sinR + bz0 * s.cosR + s.halfLocalZ) * invVs;

      const dX = lbX - laX;
      const dY = lbY - laY;
      const dZ = lbZ - laZ;

      // Clip segment to [0, nx] x [0, ny] x [0, nz]
      let tMin = 0;
      let tMax = bestT;

      if (Math.abs(dX) < 1e-8) {
        if (laX < 0 || laX > s.nx) continue;
      } else {
        let tx0 = (0 - laX) / dX;
        let tx1 = (s.nx - laX) / dX;
        if (tx0 > tx1) { const tmp = tx0; tx0 = tx1; tx1 = tmp; }
        if (tx0 > tMin) tMin = tx0;
        if (tx1 < tMax) tMax = tx1;
        if (tMin > tMax) continue;
      }

      if (Math.abs(dY) < 1e-8) {
        if (laY < 0 || laY > s.ny) continue;
      } else {
        let ty0 = (0 - laY) / dY;
        let ty1 = (s.ny - laY) / dY;
        if (ty0 > ty1) { const tmp = ty0; ty0 = ty1; ty1 = tmp; }
        if (ty0 > tMin) tMin = ty0;
        if (ty1 < tMax) tMax = ty1;
        if (tMin > tMax) continue;
      }

      if (Math.abs(dZ) < 1e-8) {
        if (laZ < 0 || laZ > s.nz) continue;
      } else {
        let tz0 = (0 - laZ) / dZ;
        let tz1 = (s.nz - laZ) / dZ;
        if (tz0 > tz1) { const tmp = tz0; tz0 = tz1; tz1 = tmp; }
        if (tz0 > tMin) tMin = tz0;
        if (tz1 < tMax) tMax = tz1;
        if (tMin > tMax) continue;
      }

      // 3D Amanatides-Woo DDA stepping across voxel grid cells
      const startT = Math.max(0, tMin);
      const sx = laX + dX * startT;
      const sy = laY + dY * startT;
      const sz = laZ + dZ * startT;

      let vx = Math.max(0, Math.min(s.nx - 1, Math.floor(sx)));
      let vy = Math.max(0, Math.min(s.ny - 1, Math.floor(sy)));
      let vz = Math.max(0, Math.min(s.nz - 1, Math.floor(sz)));

      const stepX = dX > 1e-8 ? 1 : dX < -1e-8 ? -1 : 0;
      const stepY = dY > 1e-8 ? 1 : dY < -1e-8 ? -1 : 0;
      const stepZ = dZ > 1e-8 ? 1 : dZ < -1e-8 ? -1 : 0;

      const tDeltaX = stepX !== 0 ? Math.abs(1 / dX) : 1e9;
      const tDeltaY = stepY !== 0 ? Math.abs(1 / dY) : 1e9;
      const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dZ) : 1e9;

      let tMaxX = stepX !== 0 ? ((vx + (stepX > 0 ? 1 : 0)) - laX) / dX : 1e9;
      let tMaxY = stepY !== 0 ? ((vy + (stepY > 0 ? 1 : 0)) - laY) / dY : 1e9;
      let tMaxZ = stepZ !== 0 ? ((vz + (stepZ > 0 ? 1 : 0)) - laZ) / dZ : 1e9;
      if (tMaxX < startT) tMaxX = startT;
      if (tMaxY < startT) tMaxY = startT;
      if (tMaxZ < startT) tMaxZ = startT;

      const strideZ = s.nx;
      const strideY = s.nx * s.nz;
      let curT = startT;
      const maxSteps = s.nx + s.ny + s.nz + 4;

      for (let step = 0; step < maxSteps; step++) {
        if (vx < 0 || vx >= s.nx || vy < 0 || vy >= s.ny || vz < 0 || vz >= s.nz) break;
        if (s.cells[vy * strideY + vz * strideZ + vx] !== 0) {
          if (curT < bestT) {
            bestT = curT;
            bestStruct = s.id;
            bestVx = vx;
            bestVy = vy;
            bestVz = vz;
          }
          break;
        }
        if (tMaxX < tMaxY && tMaxX < tMaxZ) {
          curT = tMaxX;
          if (curT > tMax || curT >= bestT) break;
          vx += stepX;
          tMaxX += tDeltaX;
        } else if (tMaxY < tMaxZ) {
          curT = tMaxY;
          if (curT > tMax || curT >= bestT) break;
          vy += stepY;
          tMaxY += tDeltaY;
        } else {
          curT = tMaxZ;
          if (curT > tMax || curT >= bestT) break;
          vz += stepZ;
          tMaxZ += tDeltaZ;
        }
      }
    }

    if (bestStruct >= 0 && bestT <= maxT) {
      out.t = bestT;
      out.structId = bestStruct;
      out.vx = bestVx;
      out.vy = bestVy;
      out.vz = bestVz;
      return bestT;
    }
    return -1;
  }

  /** Steps tumbling dynamic voxel chunks (gravity, 3D spin, ground bounce/friction) & flushes dirty static buffer. */
  public update(dt: number): void {
    this.flushStaticBuffers();

    let count = 0;
    const grav = -24.5;
    for (let i = 0; i < MAX_DYNAMIC_CHUNKS; i++) {
      const c = this.chunks[i];
      if (!c.active) continue;
      c.age += dt;
      if (c.age >= c.life) {
        c.active = false;
        continue;
      }

      if (!c.settled) {
        c.vy += grav * dt;
        c.px += c.vx * dt;
        c.py += c.vy * dt;
        c.pz += c.vz * dt;
        c.rx += c.wx * dt;
        c.ry += c.wy * dt;
        c.rz += c.wz * dt;

        const floorY = this.terrain.getGroundHeightOnly(c.px, c.pz) + c.size * 0.48;
        if (c.py <= floorY) {
          c.py = floorY;
          if (c.bounces === 0 && Math.abs(c.vy) > 6.5 && (i & 3) === 0) {
            this.tmpDustPos.set(c.px, floorY, c.pz);
            this.vfx.spawnImpact(this.tmpDustPos, Vector3.UpReadOnly, 'dirt');
          }
          c.bounces++;
          if (Math.abs(c.vy) > 2.2 && c.bounces < 4) {
            c.vy = -c.vy * 0.28;
            c.vx *= 0.62;
            c.vz *= 0.62;
            c.wx *= 0.55;
            c.wy *= 0.55;
            c.wz *= 0.55;
          } else {
            c.vx = 0;
            c.vy = 0;
            c.vz = 0;
            c.wx = 0;
            c.wy = 0;
            c.wz = 0;
            c.settled = true;
          }
        }
      }

      // Smooth sink/shrink in final 1.2s of lifetime so rubble never pops out abruptly
      const fade = c.age > c.life - 1.2 ? Math.max(0.01, (c.life - c.age) / 1.2) : 1.0;
      const sc = c.size * fade;
      this.tmpScale.set(sc, sc, sc);
      Quaternion.RotationYawPitchRollToRef(c.ry, c.rx, c.rz, this.tmpQuat);
      this.tmpPos.set(c.px, c.py, c.pz);
      Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, this.tmpPos, this.tmpMat);
      this.tmpMat.copyToArray(this.debrisMatrices, count * 16);
      const cOff = count * 4;
      this.debrisColors[cOff] = c.r;
      this.debrisColors[cOff + 1] = c.g;
      this.debrisColors[cOff + 2] = c.b;
      this.debrisColors[cOff + 3] = 1.0;
      count++;
    }

    this.activeChunkCount = count;
    this.debrisMesh.thinInstanceCount = count;
    if (count > 0) {
      this.debrisMesh.thinInstanceBufferUpdated('matrix');
      this.debrisMesh.thinInstanceBufferUpdated('color');
    }
  }

  public getStats(): VoxelStats {
    let initial = 0;
    let intact = 0;
    for (let i = 0; i < this.structures.length; i++) {
      initial += this.structures[i].initialCount;
      intact += this.structures[i].intactCount;
    }
    return {
      structureCount: this.structures.length,
      totalInitialVoxels: initial,
      totalIntactVoxels: intact,
      destroyedVoxels: this.destroyedTotal,
      activeFallingChunks: this.activeChunkCount,
      renderedStaticInstances: this.staticCount,
    };
  }

  public reset(): void {
    this.destroyedTotal = 0;
    for (let i = 0; i < this.structures.length; i++) {
      const s = this.structures[i];
      s.cells.set(s.origCells);
      s.hp.set(s.origHp);
      s.intactCount = s.initialCount;
    }
    for (let i = 0; i < MAX_DYNAMIC_CHUNKS; i++) {
      this.chunks[i].active = false;
    }
    this.activeChunkCount = 0;
    this.debrisMesh.thinInstanceCount = 0;
    this.staticDirty = true;
    this.flushStaticBuffers();
  }

  /** Permanently vaporizes every voxel structure standing on a nuked island. */
  public obliterateIsland(isl: IslandDef): number {
    let wiped = 0;
    for (let i = 0; i < this.structures.length; i++) {
      const s = this.structures[i];
      if (s.intactCount === 0) continue;
      const cx = (s.minX + s.maxX) * 0.5;
      const cz = (s.minZ + s.maxZ) * 0.5;
      if (islandEllipseNormSq(cx, cz, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
        wiped += s.intactCount;
        this.destroyedTotal += s.intactCount;
        s.cells.fill(0);
        s.hp.fill(0);
        s.intactCount = 0;
        this.staticDirty = true;
      }
    }
    if (this.staticDirty) this.flushStaticBuffers();
    return wiped;
  }

  public clear(): void {
    this.structures.length = 0;
    this.destroyedTotal = 0;
    this.staticCount = 0;
    this.staticMesh.thinInstanceCount = 0;
    for (let i = 0; i < MAX_DYNAMIC_CHUNKS; i++) {
      this.chunks[i].active = false;
    }
    this.activeChunkCount = 0;
    this.debrisMesh.thinInstanceCount = 0;
    this.staticDirty = false;
  }
}
