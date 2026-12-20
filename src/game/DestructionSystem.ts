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
  TransformNode,
  Vector3,
  getCanvas2DContext,
} from './babylon';
import { AudioManager } from './AudioManager';
import { islandEllipseNormSq } from './CombatInvariants';
import { ARCHIPELAGO_BRIDGES, IslandDef, MAP_HALF, MAP_SIZE } from './Config';
import { TerrainSystem } from './TerrainSystem';
import { DebrisMaterialKind, VFXSystem } from './VFXSystem';
import { VoxelDestructionSystem, VoxelRayResult } from './VoxelDestructionSystem';

const SPATIAL_GRID_RES = 64;
const SPATIAL_CELL_SIZE = MAP_SIZE / SPATIAL_GRID_RES;
const SPATIAL_INV_CELL = 1 / SPATIAL_CELL_SIZE;

export interface ColliderBox {
  id: string;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  rotY: number;
  cosR: number;
  sinR: number;
  minY: number;
  maxY: number;
  // Precomputed world-space broadphase AABB for fast O(1) rejection
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  active: boolean;
  destructibleId?: string;
  destructibleKind?: 'wall' | 'barrel' | 'crate' | 'tower_leg';
  visitStamp: number;
}

export interface CylinderCollider {
  id: string;
  cx: number;
  cz: number;
  radius: number;
  minY: number;
  maxY: number;
  active: boolean;
  treeIndex?: number;
  destructibleId?: string;
  visitStamp: number;
}

export interface CircleResolveResult {
  x: number;
  z: number;
  hit: boolean;
  normalX: number;
  normalZ: number;
}

export interface SATResult {
  hit: boolean;
  pen: number;
  normalX: number;
  normalZ: number;
}

export interface ThinDestructibleHandle {
  meshes: Mesh[];
  buffers: Float32Array[];
  origBuffers: Float32Array[];
  index: number;
}

export interface DestructibleItem {
  id: string;
  kind: 'wall' | 'barrel' | 'crate' | 'tower_leg';
  mesh?: Mesh;
  thinHandle?: ThinDestructibleHandle;
  materialKind?: DebrisMaterialKind;
  position: Vector3;
  radius: number;
  hp: number;
  maxHp: number;
  destroyed: boolean;
  collider?: ColliderBox;
  cylinder?: CylinderCollider;
  origY?: number;
  origRotX?: number;
  origRotY?: number;
  origRotZ?: number;
  damagedStage?: number;
}

export interface DestructibleTreeGroup {
  meshes: Mesh[];
  buf: Float32Array;
  origBuf: Float32Array;
  dirty: boolean;
}

export interface DestructibleTree {
  group: DestructibleTreeGroup;
  instanceIndex: number;
  pos: Vector3;
  rotY: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  collider: CylinderCollider;
  state: 'STANDING' | 'FALLING' | 'FALLEN';
  fallYaw: number;
  fallAngle: number;
  fallVel: number;
  targetAngle: number;
  bounced: boolean;
}

/**
 * Battlefield Micro-Destruction, True Oriented Bounding Box (OBB) Physics, Toppling Forest & 45m Comm Tower Levolution!
 * - True rotated OBB + cylinder colliders indexed in a 32x32 uniform 2D spatial hash grid with DDA ray traversal (50-100x faster!)
 * - Destructible brick walls, sandbag bunkers, concrete jersey barriers, supply crates, and chain-reacting fuel barrels
 * - Progressive wall damage/chipping + persistent grounded rubble piles + toppling pine & birch trees!
 * - Destructible 45-meter Red/White Steel Lattice Radio Tower with terrain-hugging hillside collapse!
 */
export class DestructionSystem {
  public items: DestructibleItem[] = [];
  private itemsById = new Map<string, DestructibleItem>();
  public colliders: ColliderBox[] = [];
  public cylinders: CylinderCollider[] = [];
  public treeGroups: DestructibleTreeGroup[] = [];
  public trees: DestructibleTree[] = [];
  public voxels: VoxelDestructionSystem;
  private tmpVoxelRay: VoxelRayResult = { t: -1, structId: -1, vx: 0, vy: 0, vz: 0 };

  // 32x32 uniform 2D spatial hash grids for O(1) broadphase collision & DDA raycast traversal
  private boxGrid: ColliderBox[][] = Array.from({ length: SPATIAL_GRID_RES * SPATIAL_GRID_RES }, () => []);
  private cylGrid: CylinderCollider[][] = Array.from({ length: SPATIAL_GRID_RES * SPATIAL_GRID_RES }, () => []);
  private queryStamp = 1;

  // Levolution Comm Tower state
  public towerPivot!: TransformNode;
  public towerMastRoot!: TransformNode;
  public towerBasePos!: Vector3;
  public towerState: 'STANDING' | 'COLLAPSING' | 'FALLEN' = 'STANDING';
  public towerLegsRemaining = 4;
  private towerFallDirX = -0.880;
  private towerFallDirZ = -0.475;
  private towerFallYaw = 0;
  private towerTargetFallAngle = 1.72;
  private towerFallenPivotY = 0;
  private towerFallAngle = 0;
  private towerFallVel = 0;
  private towerNextBlastIdx = 0;
  private towerFireTimer = 0;
  private towerGuyWires: Mesh[] = [];
  private towerBeacons: Mesh[] = [];
  private towerShearedStumps: Mesh | null = null;
  private levoPlumes: { dispose: () => void }[] = [];
  private tmpPulsePos = new Vector3();
  private tmpDir = new Vector3();
  private tmpTreeScale = new Vector3();
  private tmpTreePos = new Vector3();
  private tmpTreeQuat = new Quaternion();
  private tmpTreeSpin = new Quaternion();
  private tmpTreeMat = new Matrix();
  private onLevolutionCallback?: () => void;
  private onScreenShakeCallback?: (amount: number) => void;

  constructor(
    private scene: Scene,
    private terrain: TerrainSystem,
    private vfx: VFXSystem,
    private audio: AudioManager
  ) {
    this.voxels = new VoxelDestructionSystem(this.scene, this.terrain, this.vfx);
  }

  public setThermalMode(active: boolean): void {
    this.voxels.setThermalMode(active);
  }

  private nextStamp(): number {
    this.queryStamp++;
    if (this.queryStamp >= 0x7fffffff) {
      this.queryStamp = 1;
      for (let i = 0; i < this.colliders.length; i++) this.colliders[i].visitStamp = 0;
      for (let i = 0; i < this.cylinders.length; i++) this.cylinders[i].visitStamp = 0;
    }
    return this.queryStamp;
  }

  private clampCell(v: number): number {
    const c = Math.floor((v + MAP_HALF) * SPATIAL_INV_CELL);
    return c < 0 ? 0 : c >= SPATIAL_GRID_RES ? SPATIAL_GRID_RES - 1 : c;
  }

  public setCallbacks(onLevolution: () => void, onShake: (amt: number) => void): void {
    this.onLevolutionCallback = onLevolution;
    this.onScreenShakeCallback = onShake;
  }

  /**
   * Registers a true 2D Oriented Bounding Box (OBB) matching Babylon.js LH `rotation.y = rotY`.
   * Pass exact un-inflated local `sx` (width) and `sz` (depth) plus `rotY`!
   */
  public addStaticCollider(
    id: string,
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    rotY = 0
  ): ColliderBox {
    const halfW = Math.max(0.05, sx * 0.5);
    const halfD = Math.max(0.05, sz * 0.5);
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    const extX = Math.abs(cosR) * halfW + Math.abs(sinR) * halfD;
    const extZ = Math.abs(sinR) * halfW + Math.abs(cosR) * halfD;
    const box: ColliderBox = {
      id,
      cx,
      cz,
      halfW,
      halfD,
      rotY,
      cosR,
      sinR,
      minY: cy - sy * 0.5,
      maxY: cy + sy * 0.5,
      minX: cx - extX,
      maxX: cx + extX,
      minZ: cz - extZ,
      maxZ: cz + extZ,
      active: true,
      visitStamp: 0,
    };
    this.colliders.push(box);
    const gx0 = this.clampCell(box.minX);
    const gx1 = this.clampCell(box.maxX);
    const gz0 = this.clampCell(box.minZ);
    const gz1 = this.clampCell(box.maxZ);
    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * SPATIAL_GRID_RES;
      for (let gx = gx0; gx <= gx1; gx++) {
        this.boxGrid[row + gx].push(box);
      }
    }
    return box;
  }

  /** Registers a solid vertical cylinder collider (tree trunks, boulders, flagpoles, radar mast). */
  public addCylinderCollider(
    id: string,
    cx: number,
    cz: number,
    radius: number,
    minY: number,
    maxY: number
  ): CylinderCollider {
    const cyl: CylinderCollider = { id, cx, cz, radius, minY, maxY, active: true, visitStamp: 0 };
    this.cylinders.push(cyl);
    const gx0 = this.clampCell(cx - radius);
    const gx1 = this.clampCell(cx + radius);
    const gz0 = this.clampCell(cz - radius);
    const gz1 = this.clampCell(cz + radius);
    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * SPATIAL_GRID_RES;
      for (let gx = gx0; gx <= gx1; gx++) {
        this.cylGrid[row + gx].push(cyl);
      }
    }
    return cyl;
  }

  public registerDestructible(item: DestructibleItem): void {
    if (item.mesh) {
      item.mesh.metadata = { destructibleId: item.id };
      item.origY = item.mesh.position.y;
      item.origRotX = item.mesh.rotation.x;
      item.origRotY = item.mesh.rotation.y;
      item.origRotZ = item.mesh.rotation.z;
    }
    item.damagedStage = 0;
    if (item.collider) {
      item.collider.destructibleId = item.id;
      item.collider.destructibleKind = item.kind;
    }
    if (item.cylinder) {
      item.cylinder.destructibleId = item.id;
    }
    this.items.push(item);
    this.itemsById.set(item.id, item);
  }

  /** Registers a thin-instanced forest group so heavy tanks & explosions can physically topple trees at 0 extra draw calls! */
  public registerDestructibleTreeGroup(
    meshes: Mesh[],
    buf: Float32Array,
    entries: {
      instanceIndex: number;
      pos: Vector3;
      rotY: number;
      scaleX: number;
      scaleY: number;
      scaleZ: number;
      collider: CylinderCollider;
    }[]
  ): void {
    const group: DestructibleTreeGroup = {
      meshes,
      buf,
      origBuf: new Float32Array(buf),
      dirty: false,
    };
    this.treeGroups.push(group);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const idx = this.trees.length;
      e.collider.treeIndex = idx;
      this.trees.push({
        group,
        instanceIndex: e.instanceIndex,
        pos: e.pos.clone(),
        rotY: e.rotY,
        scaleX: e.scaleX,
        scaleY: e.scaleY,
        scaleZ: e.scaleZ,
        collider: e.collider,
        state: 'STANDING',
        fallYaw: 0,
        fallAngle: 0,
        fallVel: 0,
        targetAngle: Math.PI * 0.49,
        bounced: false,
      });
    }
  }

  /**
   * Resolves a horizontal circle against all active OBBs and static cylinders with exact penetration pushout
   * and smooth multi-iteration wall sliding (zero corner trapping, zero inflated AABB air walls!).
   */
  public resolveCircleCollisions(
    x: number,
    y: number,
    z: number,
    entityHeight: number,
    radius: number,
    out: CircleResolveResult,
    crushWalls = false,
    includeCylinders = true
  ): CircleResolveResult {
    let px = x;
    let pz = z;
    let hit = false;
    let nSumX = 0;
    let nSumZ = 0;
    const entMinY = y + 0.18;
    const entMaxY = y + entityHeight;

    const skin = 0.004;
    for (let iter = 0; iter < 4; iter++) {
      let movedThisPass = false;
      const stamp = this.nextStamp();
      const gx0 = this.clampCell(px - radius);
      const gx1 = this.clampCell(px + radius);
      const gz0 = this.clampCell(pz - radius);
      const gz1 = this.clampCell(pz + radius);

      // 1. Exact OBB collisions (spatially indexed!)
      for (let gz = gz0; gz <= gz1; gz++) {
        const row = gz * SPATIAL_GRID_RES;
        for (let gx = gx0; gx <= gx1; gx++) {
          const cell = this.boxGrid[row + gx];
          for (let i = 0; i < cell.length; i++) {
            const col = cell[i];
            if (col.visitStamp === stamp) continue;
            col.visitStamp = stamp;
            if (!col.active) continue;
            if (entMaxY < col.minY || entMinY > col.maxY) continue;
            if (px + radius < col.minX || px - radius > col.maxX || pz + radius < col.minZ || pz - radius > col.maxZ) {
              continue;
            }

            // World -> OBB local space (inverse of Babylon LH Matrix.RotationY(rotY))
            const dx = px - col.cx;
            const dz = pz - col.cz;
            const lx = dx * col.cosR - dz * col.sinR;
            const lz = dx * col.sinR + dz * col.cosR;

            const clx = lx < -col.halfW ? -col.halfW : lx > col.halfW ? col.halfW : lx;
            const clz = lz < -col.halfD ? -col.halfD : lz > col.halfD ? col.halfD : lz;
            const dlx = lx - clx;
            const dlz = lz - clz;
            const distSq = dlx * dlx + dlz * dlz;

            if (distSq >= radius * radius) continue;

            // Heavy tanks moving fast smash straight through destructible brick/sandbag walls, barriers & wooden crates!
            if (crushWalls && (col.destructibleKind === 'wall' || col.destructibleKind === 'crate') && col.destructibleId) {
              const item = this.itemsById.get(col.destructibleId);
              if (item && !item.destroyed) {
                this.tmpDir.set(item.position.x - px, 0.35, item.position.z - pz);
                if (this.tmpDir.lengthSquared() > 1e-4) this.tmpDir.normalize();
                else this.tmpDir.set(0, 0.5, 1);
                this.applyDamage(item.id, 999, item.position, this.tmpDir);
                continue;
              }
            }

            let plx = 0;
            let plz = 0;
            if (distSq > 1e-8) {
              const d = Math.sqrt(distSq);
              const pen = radius - d + skin;
              plx = (dlx / d) * pen;
              plz = (dlz / d) * pen;
            } else {
              // Center inside OBB: push out along shallowest local axis
              const penX = col.halfW - Math.abs(lx) + radius + skin;
              const penZ = col.halfD - Math.abs(lz) + radius + skin;
              if (penX < penZ) {
                plx = lx >= 0 ? penX : -penX;
              } else {
                plz = lz >= 0 ? penZ : -penZ;
              }
            }

            // Local push -> World push
            const wx = plx * col.cosR + plz * col.sinR;
            const wz = -plx * col.sinR + plz * col.cosR;
            px += wx;
            pz += wz;
            const wLen = Math.hypot(wx, wz) || 1;
            nSumX += wx / wLen;
            nSumZ += wz / wLen;
            hit = true;
            movedThisPass = true;
          }
        }
      }

      // 2. Exact vertical cylinder collisions (tree trunks, boulders, flagpoles — spatially indexed!)
      if (includeCylinders) {
        const cGx0 = this.clampCell(px - radius - 2.0);
        const cGx1 = this.clampCell(px + radius + 2.0);
        const cGz0 = this.clampCell(pz - radius - 2.0);
        const cGz1 = this.clampCell(pz + radius + 2.0);
        for (let gz = cGz0; gz <= cGz1; gz++) {
          const row = gz * SPATIAL_GRID_RES;
          for (let gx = cGx0; gx <= cGx1; gx++) {
            const cell = this.cylGrid[row + gx];
            for (let i = 0; i < cell.length; i++) {
              const cyl = cell[i];
              if (cyl.visitStamp === stamp) continue;
              cyl.visitStamp = stamp;
              if (!cyl.active) continue;
              if (entMaxY < cyl.minY || entMinY > cyl.maxY) continue;
              const minR = radius + cyl.radius;
              const dx = px - cyl.cx;
              const dz = pz - cyl.cz;
              const dSq = dx * dx + dz * dz;
              if (dSq >= minR * minR) continue;

              // Heavy tanks smash right through pine & birch trees, toppling them away from the hull!
              if (crushWalls && cyl.treeIndex !== undefined) {
                const tree = this.trees[cyl.treeIndex];
                if (tree && tree.state === 'STANDING') {
                  const pushX = cyl.cx - px;
                  const pushZ = cyl.cz - pz;
                  this.toppleTree(tree, pushX, pushZ);
                  continue;
                }
              }

              const d = Math.sqrt(dSq);
              let nx = 1;
              let nz = 0;
              if (d > 1e-5) {
                nx = dx / d;
                nz = dz / d;
              }
              const pen = minR - d + skin;
              px += nx * pen;
              pz += nz * pen;
              nSumX += nx;
              nSumZ += nz;
              hit = true;
              movedThisPass = true;
            }
          }
        }
      }

      if (!movedThisPass) break;
    }

    const nLen = Math.hypot(nSumX, nSumZ);
    out.x = px;
    out.z = pz;
    out.hit = hit;
    out.normalX = nLen > 1e-5 ? nSumX / nLen : 0;
    out.normalZ = nLen > 1e-5 ? nSumZ / nLen : 0;
    this.voxels.resolveCircleCollision(out.x, y, out.z, entityHeight, radius, out);
    return out;
  }

  /** Fast spatially-indexed check whether a circle at (x, y, z) overlaps ANY active static OBB or cylinder collider. */
  public isCircleClear(x: number, y: number, z: number, entityHeight: number, radius: number, includeCylinders = true): boolean {
    const entMinY = y + 0.18;
    const entMaxY = y + entityHeight;
    const stamp = this.nextStamp();
    const gx0 = this.clampCell(x - radius);
    const gx1 = this.clampCell(x + radius);
    const gz0 = this.clampCell(z - radius);
    const gz1 = this.clampCell(z + radius);
    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * SPATIAL_GRID_RES;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.boxGrid[row + gx];
        for (let i = 0; i < cell.length; i++) {
          const col = cell[i];
          if (col.visitStamp === stamp) continue;
          col.visitStamp = stamp;
          if (!col.active) continue;
          if (entMaxY < col.minY || entMinY > col.maxY) continue;
          if (x + radius < col.minX || x - radius > col.maxX || z + radius < col.minZ || z - radius > col.maxZ) continue;
          const dx = x - col.cx;
          const dz = z - col.cz;
          const lx = dx * col.cosR - dz * col.sinR;
          const lz = dx * col.sinR + dz * col.cosR;
          const clx = lx < -col.halfW ? -col.halfW : lx > col.halfW ? col.halfW : lx;
          const clz = lz < -col.halfD ? -col.halfD : lz > col.halfD ? col.halfD : lz;
          const dlx = lx - clx;
          const dlz = lz - clz;
          if (dlx * dlx + dlz * dlz < radius * radius) return false;
        }
      }
    }
    if (includeCylinders) {
      const cGx0 = this.clampCell(x - radius - 2.0);
      const cGx1 = this.clampCell(x + radius + 2.0);
      const cGz0 = this.clampCell(z - radius - 2.0);
      const cGz1 = this.clampCell(z + radius + 2.0);
      for (let gz = cGz0; gz <= cGz1; gz++) {
        const row = gz * SPATIAL_GRID_RES;
        for (let gx = cGx0; gx <= cGx1; gx++) {
          const cell = this.cylGrid[row + gx];
          for (let i = 0; i < cell.length; i++) {
            const cyl = cell[i];
            if (cyl.visitStamp === stamp) continue;
            cyl.visitStamp = stamp;
            if (!cyl.active) continue;
            if (entMaxY < cyl.minY || entMinY > cyl.maxY) continue;
            const minR = radius + cyl.radius;
            const dx = x - cyl.cx;
            const dz = z - cyl.cz;
            if (dx * dx + dz * dz < minR * minR) return false;
          }
        }
      }
    }
    if (!this.voxels.isCircleClear(x, y, z, entityHeight, radius)) return false;
    return true;
  }

  private readonly tmpSat: SATResult = { hit: false, pen: 0, normalX: 0, normalZ: 0 };

  /**
   * Exact zero-GC 2D Oriented Bounding Box (OBB) vs OBB Separating Axis Theorem (SAT) test.
   * Normal points from OBB B toward OBB A (i.e. direction to push A out of B).
   */
  public static testOBBPairSAT(
    ax: number,
    az: number,
    ahw: number,
    ahl: number,
    aCos: number,
    aSin: number,
    bx: number,
    bz: number,
    bhw: number,
    bhl: number,
    bCos: number,
    bSin: number,
    out: SATResult
  ): boolean {
    // Local axes matching Babylon LH rotation.y = yaw: right=(cos, -sin), fwd=(sin, cos)
    const aRx = aCos;
    const aRz = -aSin;
    const aFx = aSin;
    const aFz = aCos;

    const bRx = bCos;
    const bRz = -bSin;
    const bFx = bSin;
    const bFz = bCos;

    const dx = ax - bx;
    const dz = az - bz;

    let minOverlap = Infinity;
    let bestNx = 1;
    let bestNz = 0;

    // Test 4 candidate separating axes: A.right, A.fwd, B.right, B.fwd
    for (let k = 0; k < 4; k++) {
      let ux: number;
      let uz: number;
      if (k === 0) {
        ux = aRx; uz = aRz;
      } else if (k === 1) {
        ux = aFx; uz = aFz;
      } else if (k === 2) {
        ux = bRx; uz = bRz;
      } else {
        ux = bFx; uz = bFz;
      }
      const dist = dx * ux + dz * uz;
      const rA = Math.abs(ux * aRx + uz * aRz) * ahw + Math.abs(ux * aFx + uz * aFz) * ahl;
      const rB = Math.abs(ux * bRx + uz * bRz) * bhw + Math.abs(ux * bFx + uz * bFz) * bhl;
      const overlap = rA + rB - Math.abs(dist);
      if (overlap <= 0) {
        out.hit = false;
        out.pen = 0;
        return false;
      }
      if (overlap < minOverlap) {
        minOverlap = overlap;
        if (dist < 0) {
          bestNx = -ux;
          bestNz = -uz;
        } else {
          bestNx = ux;
          bestNz = uz;
        }
      }
    }

    out.hit = true;
    out.pen = minOverlap;
    out.normalX = bestNx;
    out.normalZ = bestNz;
    return true;
  }

  /**
   * Resolves an oriented rectangular vehicle hull OBB against ALL active static OBBs and vertical cylinders
   * with exact 2D SAT minimum-translation-vector pushout (spatially indexed!).
   */
  public resolveOBBCollisions(
    x: number,
    y: number,
    z: number,
    entityHeight: number,
    halfW: number,
    halfL: number,
    yaw: number,
    out: CircleResolveResult,
    crushWalls: boolean | 0 | 1 | 2 = false,
    includeCylinders = true,
    groundClearance = 0.18
  ): CircleResolveResult {
    const crushLevel = crushWalls === true ? 2 : crushWalls === false ? 0 : crushWalls;
    let px = x;
    let pz = z;
    let hit = false;
    let nSumX = 0;
    let nSumZ = 0;
    const entMinY = y + groundClearance;
    const entMaxY = y + entityHeight;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const extX = Math.abs(cosY) * halfW + Math.abs(sinY) * halfL;
    const extZ = Math.abs(sinY) * halfW + Math.abs(cosY) * halfL;
    const skin = 0.005;

    for (let iter = 0; iter < 4; iter++) {
      let movedThisPass = false;
      const stamp = this.nextStamp();
      const gx0 = this.clampCell(px - extX);
      const gx1 = this.clampCell(px + extX);
      const gz0 = this.clampCell(pz - extZ);
      const gz1 = this.clampCell(pz + extZ);

      // 1. Exact OBB-vs-OBB SAT against buildings, walls, bridge parapets, barriers, crates, wrecks
      for (let gz = gz0; gz <= gz1; gz++) {
        const row = gz * SPATIAL_GRID_RES;
        for (let gx = gx0; gx <= gx1; gx++) {
          const cell = this.boxGrid[row + gx];
          for (let i = 0; i < cell.length; i++) {
            const col = cell[i];
            if (col.visitStamp === stamp) continue;
            col.visitStamp = stamp;
            if (!col.active) continue;
            if (entMaxY < col.minY || entMinY > col.maxY) continue;
            if (px + extX < col.minX || px - extX > col.maxX || pz + extZ < col.minZ || pz - extZ > col.maxZ) {
              continue;
            }

            if (
              !DestructionSystem.testOBBPairSAT(
                px,
                pz,
                halfW,
                halfL,
                cosY,
                sinY,
                col.cx,
                col.cz,
                col.halfW,
                col.halfD,
                col.cosR,
                col.sinR,
                this.tmpSat
              )
            ) {
              continue;
            }

            const canCrushThis =
              (crushLevel >= 2 && (col.destructibleKind === 'wall' || col.destructibleKind === 'crate')) ||
              (crushLevel >= 1 && col.destructibleKind === 'crate');
            if (canCrushThis && col.destructibleId) {
              const item = this.itemsById.get(col.destructibleId);
              if (item && !item.destroyed) {
                this.tmpDir.set(item.position.x - px, 0.35, item.position.z - pz);
                if (this.tmpDir.lengthSquared() > 1e-4) this.tmpDir.normalize();
                else this.tmpDir.set(0, 0.5, 1);
                this.applyDamage(item.id, 999, item.position, this.tmpDir);
                continue;
              }
            }

            const push = this.tmpSat.pen + skin;
            px += this.tmpSat.normalX * push;
            pz += this.tmpSat.normalZ * push;
            nSumX += this.tmpSat.normalX;
            nSumZ += this.tmpSat.normalZ;
            hit = true;
            movedThisPass = true;
          }
        }
      }

      // 2. Exact OBB-vs-Cylinder (in vehicle-local coordinates!) against trees, boulders, barrels, flagpoles
      if (includeCylinders) {
        const cGx0 = this.clampCell(px - extX - 2.0);
        const cGx1 = this.clampCell(px + extX + 2.0);
        const cGz0 = this.clampCell(pz - extZ - 2.0);
        const cGz1 = this.clampCell(pz + extZ + 2.0);
        for (let gz = cGz0; gz <= cGz1; gz++) {
          const row = gz * SPATIAL_GRID_RES;
          for (let gx = cGx0; gx <= cGx1; gx++) {
            const cell = this.cylGrid[row + gx];
            for (let i = 0; i < cell.length; i++) {
              const cyl = cell[i];
              if (cyl.visitStamp === stamp) continue;
              cyl.visitStamp = stamp;
              if (!cyl.active) continue;
              if (entMaxY < cyl.minY || entMinY > cyl.maxY) continue;
              if (
                px + extX + cyl.radius < cyl.cx ||
                px - extX - cyl.radius > cyl.cx ||
                pz + extZ + cyl.radius < cyl.cz ||
                pz - extZ - cyl.radius > cyl.cz
              ) {
                continue;
              }

              // Cylinder center in vehicle-local space
              const dx = cyl.cx - px;
              const dz = cyl.cz - pz;
              const lx = dx * cosY - dz * sinY;
              const lz = dx * sinY + dz * cosY;

              const clx = lx < -halfW ? -halfW : lx > halfW ? halfW : lx;
              const clz = lz < -halfL ? -halfL : lz > halfL ? halfL : lz;
              const dlx = lx - clx;
              const dlz = lz - clz;
              const distSq = dlx * dlx + dlz * dlz;
              if (distSq >= cyl.radius * cyl.radius) continue;

              if (crushLevel >= 2 && cyl.treeIndex !== undefined) {
                const tree = this.trees[cyl.treeIndex];
                if (tree && tree.state === 'STANDING') {
                  this.toppleTree(tree, cyl.cx - px, cyl.cz - pz);
                  continue;
                }
              }

              // Tanks & moving Humvees smash straight through destructible oil barrels instead of snagging!
              if (crushLevel >= 1 && cyl.destructibleId) {
                const item = this.itemsById.get(cyl.destructibleId);
                if (item && !item.destroyed) {
                  this.tmpDir.set(item.position.x - px, 0.35, item.position.z - pz);
                  if (this.tmpDir.lengthSquared() > 1e-4) this.tmpDir.normalize();
                  else this.tmpDir.set(0, 0.5, 1);
                  this.applyDamage(item.id, 999, item.position, this.tmpDir);
                  continue;
                }
              }

              // Push vehicle away from cylinder (opposite of vector from box to cylinder)
              let plx = 0;
              let plz = 0;
              if (distSq > 1e-8) {
                const d = Math.sqrt(distSq);
                const pen = cyl.radius - d + skin;
                plx = -(dlx / d) * pen;
                plz = -(dlz / d) * pen;
              } else {
                const penX = halfW - Math.abs(lx) + cyl.radius + skin;
                const penZ = halfL - Math.abs(lz) + cyl.radius + skin;
                if (penX < penZ) plx = lx >= 0 ? -penX : penX;
                else plz = lz >= 0 ? -penZ : penZ;
              }

              const wx = plx * cosY + plz * sinY;
              const wz = -plx * sinY + plz * cosY;
              px += wx;
              pz += wz;
              const wLen = Math.hypot(wx, wz) || 1;
              nSumX += wx / wLen;
              nSumZ += wz / wLen;
              hit = true;
              movedThisPass = true;
            }
          }
        }
      }

      if (!movedThisPass) break;
    }

    const nLen = Math.hypot(nSumX, nSumZ);
    out.x = px;
    out.z = pz;
    out.hit = hit;
    out.normalX = nLen > 1e-5 ? nSumX / nLen : 0;
    out.normalZ = nLen > 1e-5 ? nSumZ / nLen : 0;
    this.voxels.resolveOBBCollision(out.x, y, out.z, entityHeight, halfW, halfL, yaw, crushLevel, out);
    return out;
  }

  /** Fast exact spatially-indexed OBB clearance check for vehicle spawning & placement. */
  public isOBBClear(
    x: number,
    y: number,
    z: number,
    entityHeight: number,
    halfW: number,
    halfL: number,
    yaw: number,
    includeCylinders = true
  ): boolean {
    const entMinY = y + 0.18;
    const entMaxY = y + entityHeight;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const extX = Math.abs(cosY) * halfW + Math.abs(sinY) * halfL;
    const extZ = Math.abs(sinY) * halfW + Math.abs(cosY) * halfL;
    const stamp = this.nextStamp();
    const gx0 = this.clampCell(x - extX);
    const gx1 = this.clampCell(x + extX);
    const gz0 = this.clampCell(z - extZ);
    const gz1 = this.clampCell(z + extZ);

    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * SPATIAL_GRID_RES;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.boxGrid[row + gx];
        for (let i = 0; i < cell.length; i++) {
          const col = cell[i];
          if (col.visitStamp === stamp) continue;
          col.visitStamp = stamp;
          if (!col.active) continue;
          if (entMaxY < col.minY || entMinY > col.maxY) continue;
          if (x + extX < col.minX || x - extX > col.maxX || z + extZ < col.minZ || z - extZ > col.maxZ) continue;
          if (
            DestructionSystem.testOBBPairSAT(
              x, z, halfW, halfL, cosY, sinY,
              col.cx, col.cz, col.halfW, col.halfD, col.cosR, col.sinR,
              this.tmpSat
            )
          ) {
            return false;
          }
        }
      }
    }
    if (includeCylinders) {
      const cGx0 = this.clampCell(x - extX - 2.0);
      const cGx1 = this.clampCell(x + extX + 2.0);
      const cGz0 = this.clampCell(z - extZ - 2.0);
      const cGz1 = this.clampCell(z + extZ + 2.0);
      for (let gz = cGz0; gz <= cGz1; gz++) {
        const row = gz * SPATIAL_GRID_RES;
        for (let gx = cGx0; gx <= cGx1; gx++) {
          const cell = this.cylGrid[row + gx];
          for (let i = 0; i < cell.length; i++) {
            const cyl = cell[i];
            if (cyl.visitStamp === stamp) continue;
            cyl.visitStamp = stamp;
            if (!cyl.active) continue;
            if (entMaxY < cyl.minY || entMinY > cyl.maxY) continue;
            const dx = cyl.cx - x;
            const dz = cyl.cz - z;
            const lx = dx * cosY - dz * sinY;
            const lz = dx * sinY + dz * cosY;
            const clx = lx < -halfW ? -halfW : lx > halfW ? halfW : lx;
            const clz = lz < -halfL ? -halfL : lz > halfL ? halfL : lz;
            const dlx = lx - clx;
            const dlz = lz - clz;
            if (dlx * dlx + dlz * dlz < cyl.radius * cyl.radius) return false;
          }
        }
      }
    }
    if (!this.voxels.isCircleClear(x, y, z, entityHeight, Math.hypot(halfW, halfL) * 0.72)) return false;
    return true;
  }

  /** Exact swept 3D line segment intersection against a single OBB collider (zero-GC). Returns `t` in [0, 1] or -1. */
  public raycastSingleCollider(a: Vector3, b: Vector3, col: ColliderBox): number {
    if (!col.active) return -1;
    const segMinX = a.x < b.x ? a.x : b.x;
    const segMaxX = a.x > b.x ? a.x : b.x;
    const segMinY = a.y < b.y ? a.y : b.y;
    const segMaxY = a.y > b.y ? a.y : b.y;
    const segMinZ = a.z < b.z ? a.z : b.z;
    const segMaxZ = a.z > b.z ? a.z : b.z;
    if (
      segMaxX < col.minX ||
      segMinX > col.maxX ||
      segMaxY < col.minY ||
      segMinY > col.maxY ||
      segMaxZ < col.minZ ||
      segMinZ > col.maxZ
    ) {
      return -1;
    }

    const adx = a.x - col.cx;
    const adz = a.z - col.cz;
    const lax = adx * col.cosR - adz * col.sinR;
    const laz = adx * col.sinR + adz * col.cosR;

    const bdx = b.x - col.cx;
    const bdz = b.z - col.cz;
    const lbx = bdx * col.cosR - bdz * col.sinR;
    const lbz = bdx * col.sinR + bdz * col.cosR;

    let tMin = 0;
    let tMax = 1;

    const dX = lbx - lax;
    if (Math.abs(dX) < 1e-6) {
      if (lax < -col.halfW || lax > col.halfW) return -1;
    } else {
      let t1 = (-col.halfW - lax) / dX;
      let t2 = (col.halfW - lax) / dX;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }

    const dY = b.y - a.y;
    if (Math.abs(dY) < 1e-6) {
      if (a.y < col.minY || a.y > col.maxY) return -1;
    } else {
      let t1 = (col.minY - a.y) / dY;
      let t2 = (col.maxY - a.y) / dY;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }

    const dZ = lbz - laz;
    if (Math.abs(dZ) < 1e-6) {
      if (laz < -col.halfD || laz > col.halfD) return -1;
    } else {
      let t1 = (-col.halfD - laz) / dZ;
      let t2 = (col.halfD - laz) / dZ;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }

    return tMin <= 1.0 ? tMin : -1;
  }

  /**
   * Exact swept 3D line segment intersection against all active OBB AND cylinder colliders
   * accelerated via Amanatides-Woo 2D DDA grid traversal (zero-GC, early-out on closest hit!).
   */
  private readonly tmpRayRes: { t: number; destructibleId: string | null } = { t: -1, destructibleId: null };

  public raycastColliders(a: Vector3, b: Vector3, includeCylinders = true, skipDestructibles = false): number {
    return this.raycastCollidersToRef(a, b, this.tmpRayRes, includeCylinders, skipDestructibles);
  }

  /**
   * Zero-GC, zero-closure Amanatides-Woo 2D DDA grid traversal across all static AND destructible boxes + cylinders!
   * Writes closest hit parametric t and optional destructibleId into `out` in one single pass.
   */
  public raycastCollidersToRef(
    a: Vector3,
    b: Vector3,
    out: { t: number; destructibleId: string | null },
    includeCylinders = true,
    skipDestructibles = false
  ): number {
    out.t = -1;
    out.destructibleId = null;

    const segMinX = a.x < b.x ? a.x : b.x;
    const segMaxX = a.x > b.x ? a.x : b.x;
    const segMinY = a.y < b.y ? a.y : b.y;
    const segMaxY = a.y > b.y ? a.y : b.y;
    const segMinZ = a.z < b.z ? a.z : b.z;
    const segMaxZ = a.z > b.z ? a.z : b.z;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const A = dx * dx + dz * dz;

    // Clip segment start/end to map grid bounds in parametric [0, 1] for 2D DDA
    let t0 = 0;
    let t1 = 1;
    if (Math.abs(dx) < 1e-7) {
      if (a.x < -MAP_HALF - 40 || a.x > MAP_HALF + 40) return -1;
    } else {
      let tx0 = (-MAP_HALF - a.x) / dx;
      let tx1 = (MAP_HALF - a.x) / dx;
      if (tx0 > tx1) { const tmp = tx0; tx0 = tx1; tx1 = tmp; }
      if (tx0 > t0) t0 = tx0;
      if (tx1 < t1) t1 = tx1;
    }
    if (Math.abs(dz) < 1e-7) {
      if (a.z < -MAP_HALF - 40 || a.z > MAP_HALF + 40) return -1;
    } else {
      let tz0 = (-MAP_HALF - a.z) / dz;
      let tz1 = (MAP_HALF - a.z) / dz;
      if (tz0 > tz1) { const tmp = tz0; tz0 = tz1; tz1 = tmp; }
      if (tz0 > t0) t0 = tz0;
      if (tz1 < t1) t1 = tz1;
    }
    if (t0 > t1) return -1;

    const stamp = this.nextStamp();
    let bestT = 2.0;
    let bestDestId: string | null = null;

    const sx = a.x + dx * t0;
    const sz = a.z + dz * t0;
    const ex = a.x + dx * t1;
    const ez = a.z + dz * t1;

    let gx = this.clampCell(sx);
    let gz = this.clampCell(sz);
    const endGx = this.clampCell(ex);
    const endGz = this.clampCell(ez);

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(SPATIAL_CELL_SIZE / dx) : 1e9;
    const tDeltaZ = stepZ !== 0 ? Math.abs(SPATIAL_CELL_SIZE / dz) : 1e9;
    let tMaxX = stepX !== 0 ? (((gx + (stepX > 0 ? 1 : 0)) * SPATIAL_CELL_SIZE - MAP_HALF) - a.x) / dx : 1e9;
    let tMaxZ = stepZ !== 0 ? (((gz + (stepZ > 0 ? 1 : 0)) * SPATIAL_CELL_SIZE - MAP_HALF) - a.z) / dz : 1e9;
    if (tMaxX < t0) tMaxX = t0;
    if (tMaxZ < t0) tMaxZ = t0;

    // Step through every intersected grid cell along ray segment (zero closure alloc!)
    let curT = t0;
    for (let step = 0; step < 68; step++) {
      const cellIdx = gz * SPATIAL_GRID_RES + gx;
      const bCell = this.boxGrid[cellIdx];
      for (let i = 0; i < bCell.length; i++) {
        const col = bCell[i];
        if (col.visitStamp === stamp) continue;
        col.visitStamp = stamp;
        if (!col.active) continue;
        if (skipDestructibles && col.destructibleId) continue;
        const t = this.raycastSingleCollider(a, b, col);
        if (t >= 0 && t < bestT) {
          bestT = t;
          bestDestId = col.destructibleId ?? null;
        }
      }
      if (includeCylinders) {
        const cCell = this.cylGrid[cellIdx];
        for (let i = 0; i < cCell.length; i++) {
          const cyl = cCell[i];
          if (cyl.visitStamp === stamp) continue;
          cyl.visitStamp = stamp;
          if (!cyl.active) continue;
          if (skipDestructibles && cyl.destructibleId) continue;
          if (segMaxY < cyl.minY || segMinY > cyl.maxY) continue;
          if (
            segMaxX < cyl.cx - cyl.radius ||
            segMinX > cyl.cx + cyl.radius ||
            segMaxZ < cyl.cz - cyl.radius ||
            segMinZ > cyl.cz + cyl.radius
          ) {
            continue;
          }
          const ox = a.x - cyl.cx;
          const oz = a.z - cyl.cz;
          const C = ox * ox + oz * oz - cyl.radius * cyl.radius;
          if (A < 1e-8) {
            if (C <= 0 && a.y >= cyl.minY && a.y <= cyl.maxY && 0 < bestT) {
              bestT = 0;
              bestDestId = cyl.destructibleId ?? null;
            }
            continue;
          }
          const B = ox * dx + oz * dz;
          const disc = B * B - A * C;
          if (disc < 0) continue;
          const sqrtD = Math.sqrt(disc);
          let t = (-B - sqrtD) / A;
          if (t < 0) {
            const t2 = (-B + sqrtD) / A;
            if (t2 < 0) continue;
            t = 0;
          }
          if (t >= 0 && t < bestT && t <= 1.0) {
            const hitY = a.y + dy * t;
            if (hitY >= cyl.minY && hitY <= cyl.maxY) {
              bestT = t;
              bestDestId = cyl.destructibleId ?? null;
            }
          }
        }
      }

      if (gx === endGx && gz === endGz) break;
      if (tMaxX < tMaxZ) {
        curT = tMaxX;
        if (curT > bestT) break;
        gx += stepX;
        tMaxX += tDeltaX;
      } else {
        curT = tMaxZ;
        if (curT > bestT) break;
        gz += stepZ;
        tMaxZ += tDeltaZ;
      }
      if (gx < 0 || gx >= SPATIAL_GRID_RES || gz < 0 || gz >= SPATIAL_GRID_RES) break;
    }

    if (!skipDestructibles) {
      const vt = this.voxels.raycastVoxelsToRef(a, b, bestT, this.tmpVoxelRay);
      if (vt >= 0 && vt < bestT) {
        bestT = vt;
        bestDestId = `voxel:${this.tmpVoxelRay.structId}:${this.tmpVoxelRay.vx}:${this.tmpVoxelRay.vy}:${this.tmpVoxelRay.vz}`;
      }
    }

    if (bestT <= 1.0) {
      out.t = bestT;
      out.destructibleId = bestDestId;
      return bestT;
    }
    return -1;
  }

  /**
   * Builds the iconic 45-meter Caspian Border inspired Steel Lattice Comm Tower at Objective E!
   * Uses a two-node hinge (`towerPivot` -> `towerMastRoot`) with terrain-sampled hillside landing angle
   * so the collapsed 45m lattice lies 100% flush along the sloped hillside with zero mid-air hover!
   */
  public buildLevolutionTower(x: number, z: number, shadowCasters: Mesh[]): void {
    const baseY = this.terrain.getGroundHeightOnly(x, z);
    const hingeY = baseY + 2.45;
    this.towerBasePos = new Vector3(x, baseY, z);

    // Normalized SW valley collapse vector & exact terrain-sampled landing angle
    const dLen = Math.hypot(-0.88, -0.475);
    this.towerFallDirX = -0.88 / dLen;
    this.towerFallDirZ = -0.475 / dLen;
    this.towerFallYaw = Math.atan2(this.towerFallDirX, this.towerFallDirZ);
    this.towerFallenPivotY = baseY + 1.05;

    const fx0 = x + this.towerFallDirX * 1.8;
    const fz0 = z + this.towerFallDirZ * 1.8;
    const sampleFallAngle = (d: number): number => {
      const gx = fx0 + this.towerFallDirX * d;
      const gz = fz0 + this.towerFallDirZ * d;
      const gy = this.terrain.getGroundHeightOnly(gx, gz);
      const halfW = Math.max(0.55, 2.75 * (1 - Math.min(1, d / 44.5) * 0.72));
      const cosA = Math.max(-0.55, Math.min(0.92, (gy + halfW * 0.65 - this.towerFallenPivotY) / d));
      return Math.acos(cosA);
    };
    const aMid = sampleFallAngle(24);
    const aDeck = sampleFallAngle(35);
    const aTip = sampleFallAngle(44);
    this.towerTargetFallAngle = Math.max(aMid, aDeck * 0.55 + aTip * 0.45);

    this.towerPivot = new TransformNode('levolution_comm_tower', this.scene);
    this.towerPivot.position.set(x, hingeY, z);
    this.towerPivot.rotation.set(0, this.towerFallYaw, 0);

    // Counter-rotated inner mast root aligns square footings cleanly at fallAngle=0 while pitching around single X hinge!
    this.towerMastRoot = new TransformNode('levolution_comm_tower_mast', this.scene);
    this.towerMastRoot.parent = this.towerPivot;
    this.towerMastRoot.rotation.set(0, -this.towerFallYaw, 0);

    const redSteel = new PBRMaterial('tower_red_steel', this.scene);
    redSteel.albedoColor = new Color3(0.62, 0.14, 0.10); // Weathered industrial aviation red (zero toy-bright red!)
    redSteel.metallic = 0.58;
    redSteel.roughness = 0.56;

    const whiteSteel = new PBRMaterial('tower_white_steel', this.scene);
    whiteSteel.albedoColor = new Color3(0.74, 0.75, 0.72);
    whiteSteel.metallic = 0.48;
    whiteSteel.roughness = 0.58;

    const darkSteel = new PBRMaterial('tower_dark_steel', this.scene);
    darkSteel.albedoColor = new Color3(0.22, 0.24, 0.26);
    darkSteel.metallic = 0.68;
    darkSteel.roughness = 0.48;

    const charredSteel = new PBRMaterial('tower_charred_steel', this.scene);
    charredSteel.albedoColor = new Color3(0.11, 0.10, 0.095);
    charredSteel.metallic = 0.55;
    charredSteel.roughness = 0.72;

    const concTex = new DynamicTexture('tower_foot_conc_tex', 256, this.scene, false);
    const cctx = getCanvas2DContext(concTex);
    cctx.fillStyle = '#8b867e';
    cctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 640; i++) {
      const rx = (i * 73) % 256;
      const ry = (i * 131) % 256;
      cctx.fillStyle = i % 3 === 0 ? 'rgba(62, 58, 52, 0.24)' : 'rgba(172, 166, 156, 0.24)';
      cctx.fillRect(rx, ry, 4 + (i % 10), 3 + (i % 7));
    }
    // Horizontal formwork seam lines & subtle scorched soot near anchor bolts
    cctx.fillStyle = 'rgba(54, 50, 45, 0.28)';
    cctx.fillRect(0, 84, 256, 3);
    cctx.fillRect(0, 172, 256, 3);
    const soot = cctx.createLinearGradient(0, 0, 0, 110);
    soot.addColorStop(0, 'rgba(32, 28, 25, 0.36)');
    soot.addColorStop(1, 'rgba(32, 28, 25, 0.0)');
    cctx.fillStyle = soot;
    cctx.fillRect(0, 0, 256, 110);
    concTex.update();

    const concreteBaseMat = new PBRMaterial('tower_base_conc', this.scene);
    concreteBaseMat.albedoTexture = concTex;
    concreteBaseMat.albedoColor = new Color3(0.70, 0.67, 0.62);
    concreteBaseMat.metallic = 0.02;
    concreteBaseMat.roughness = 0.90;
    concreteBaseMat.specularIntensity = 0.14;
    concreteBaseMat.environmentIntensity = 0.66;

    const beaconMat = new StandardMaterial('tower_beacon_mat', this.scene);
    beaconMat.emissiveColor = new Color3(1.0, 0.16, 0.08);
    beaconMat.diffuseColor = new Color3(0.9, 0.1, 0.05);

    const legOffsets = [
      [-2.75, -2.75],
      [2.75, -2.75],
      [2.75, 2.75],
      [-2.75, 2.75],
    ];

    // 4 World-Anchored Concrete Foundation Plinths + hidden sheared steel stumps revealed on collapse
    const footParts: Mesh[] = [];
    const stumpParts: Mesh[] = [];
    legOffsets.forEach(([ox, oz], idx) => {
      const foot = MeshBuilder.CreateBox(
        `tower_foot_${idx}`,
        { width: 2.35, height: 3.4, depth: 2.35 },
        this.scene
      );
      foot.position.set(x + ox, baseY + 0.85, z + oz);
      foot.material = concreteBaseMat;
      footParts.push(foot);

      // Destructible heavy steel gusset anchor collar (reinforced against stray AI rifle crossfire!)
      const leg = MeshBuilder.CreateBox(
        `tower_leg_${idx}`,
        { width: 1.05, height: 2.1, depth: 1.05 },
        this.scene
      );
      leg.position.set(x + ox, baseY + 2.85, z + oz);
      leg.material = darkSteel;
      leg.receiveShadows = true;
      leg.freezeWorldMatrix();

      // Jagged bent sheared steel stumps seated directly on the concrete plinths (revealed on collapse!)
      for (let k = 0; k < 2; k++) {
        const stub = MeshBuilder.CreateBox(
          `tower_stump_${idx}_${k}`,
          { width: 0.34, height: 0.95 + k * 0.45, depth: 0.28 },
          this.scene
        );
        stub.position.set(x + ox + (k === 0 ? -0.22 : 0.24), baseY + 2.65 + k * 0.15, z + oz + (k === 0 ? 0.14 : -0.18));
        stub.rotation.set((idx % 2 === 0 ? 1 : -1) * 0.35 + k * 0.22, idx * 0.8, 0.42 + k * 0.35);
        stub.material = charredSteel;
        stumpParts.push(stub);
      }

      const col = this.addStaticCollider(`tower_leg_col_${idx}`, x + ox, baseY + 2.0, z + oz, 1.9, 4.2, 1.9);
      this.registerDestructible({
        id: `tower_leg_${idx}`,
        kind: 'tower_leg',
        materialKind: 'metal',
        mesh: leg,
        position: new Vector3(x + ox, baseY + 2.5, z + oz),
        radius: 1.75,
        hp: 520,
        maxHp: 520,
        destroyed: false,
        collider: col,
      });
    });

    const mergedFootings = Mesh.MergeMeshes(footParts, true, true, undefined, false, false);
    if (mergedFootings) {
      mergedFootings.name = 'tower_footings_merged';
      mergedFootings.material = concreteBaseMat;
      mergedFootings.receiveShadows = true;
      mergedFootings.freezeWorldMatrix();
    }

    const mergedStumps = Mesh.MergeMeshes(stumpParts, true, true, undefined, false, false);
    if (mergedStumps) {
      mergedStumps.name = 'tower_sheared_stumps';
      mergedStumps.material = charredSteel;
      mergedStumps.receiveShadows = true;
      mergedStumps.setEnabled(false);
      mergedStumps.freezeWorldMatrix();
      this.towerShearedStumps = mergedStumps;
    }

    // Tapered 8-section red/white steel lattice mast rising 45m from y0 = 0.0 (directly rooted on footings!)
    const sections = 8;
    const totalHeight = 44.5;
    const secH = totalHeight / sections;
    const redParts: Mesh[] = [];
    const whiteParts: Mesh[] = [];
    const darkParts: Mesh[] = [];

    for (let s = 0; s < sections; s++) {
      const y0 = s * secH;
      const y1 = y0 + secH;
      const r0 = 2.75 * (1 - (s / sections) * 0.72);
      const r1 = 2.75 * (1 - ((s + 1) / sections) * 0.72);
      const isWhite = s % 2 === 0;
      const mat = isWhite ? whiteSteel : redSteel;
      const bucket = isWhite ? whiteParts : redParts;

      for (let c = 0; c < 4; c++) {
        const sx = c === 0 || c === 3 ? -1 : 1;
        const sz = c < 2 ? -1 : 1;
        const p0 = new Vector3(sx * r0, y0, sz * r0);
        const p1 = new Vector3(sx * r1, y1, sz * r1);
        bucket.push(this.createBeam(p0, p1, 0.26, mat, `t_strut_${s}_${c}`));
      }

      const corners = [
        new Vector3(-r1, y1, -r1),
        new Vector3(r1, y1, -r1),
        new Vector3(r1, y1, r1),
        new Vector3(-r1, y1, r1),
      ];
      const botCorners = [
        new Vector3(-r0, y0, -r0),
        new Vector3(r0, y0, -r0),
        new Vector3(r0, y0, r0),
        new Vector3(-r0, y0, r0),
      ];
      for (let c = 0; c < 4; c++) {
        const next = (c + 1) % 4;
        bucket.push(this.createBeam(corners[c], corners[next], 0.17, mat, `t_ring_${s}_${c}`));
        darkParts.push(this.createBeam(botCorners[c], corners[next], 0.12, darkSteel, `t_diag_${s}_${c}`));
      }
    }

    // Base shear gusset plate ring at y = 0.0 so the mast visually roots straight into its footings
    for (let c = 0; c < 4; c++) {
      const sx = c === 0 || c === 3 ? -1 : 1;
      const sz = c < 2 ? -1 : 1;
      const nextC = (c + 1) % 4;
      const nsx = nextC === 0 || nextC === 3 ? -1 : 1;
      const nsz = nextC < 2 ? -1 : 1;
      darkParts.push(
        this.createBeam(
          new Vector3(sx * 2.75, 0.25, sz * 2.75),
          new Vector3(nsx * 2.75, 0.25, nsz * 2.75),
          0.22,
          darkSteel,
          `t_base_ring_${c}`
        )
      );
    }

    // Observation & Radar Platform at y = 35.0m (world +37.45m)
    const deck = MeshBuilder.CreateBox('tower_deck', { width: 5.4, height: 0.45, depth: 5.4 }, this.scene);
    deck.position.set(0, 35.0, 0);
    deck.material = darkSteel;
    darkParts.push(deck);

    for (const side of [-1, 1]) {
      const dish = MeshBuilder.CreateCylinder(
        `tower_dish_${side}`,
        { diameterTop: 3.4, diameterBottom: 0.6, height: 0.9, tessellation: 14 },
        this.scene
      );
      dish.position.set(side * 2.4, 36.7, 0);
      dish.rotation.z = side * Math.PI * 0.45;
      dish.material = whiteSteel;
      whiteParts.push(dish);
    }

    const spire = MeshBuilder.CreateCylinder('tower_spire', { diameterTop: 0.08, diameterBottom: 0.36, height: 9.5, tessellation: 8 }, this.scene);
    spire.position.set(0, 49.0, 0);
    spire.material = redSteel;
    redParts.push(spire);

    // Merge all ~105 static tower beams into 3 single draw calls!
    const mergedConfigs: [Mesh[], PBRMaterial, string][] = [
      [redParts, redSteel, 'tower_merged_red'],
      [whiteParts, whiteSteel, 'tower_merged_white'],
      [darkParts, darkSteel, 'tower_merged_dark'],
    ];
    for (const [parts, mat, mName] of mergedConfigs) {
      const merged = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
      if (merged) {
        merged.name = mName;
        merged.material = mat;
        merged.parent = this.towerMastRoot;
        merged.receiveShadows = true;
        merged.isPickable = true;
        if (mName !== 'tower_merged_dark') shadowCasters.push(merged);
      }
    }

    const beaconParts: Mesh[] = [];
    for (const by of [36.3, 53.8]) {
      const beacon = MeshBuilder.CreateSphere(`tower_beacon_${by}`, { diameter: 0.95, segments: 8 }, this.scene);
      beacon.position.set(0, by, 0);
      beacon.material = beaconMat;
      beaconParts.push(beacon);
    }
    const mergedBeacons = Mesh.MergeMeshes(beaconParts, true, true, undefined, false, false);
    if (mergedBeacons) {
      mergedBeacons.name = 'tower_beacons_merged';
      mergedBeacons.material = beaconMat;
      mergedBeacons.parent = this.towerMastRoot;
      this.towerBeacons.push(mergedBeacons);
    }

    // 4 Tension Guy-Wires anchored to the hillside (merged into 1 GPU draw call!)
    const wireDirs = [
      [24, 24],
      [-24, 24],
      [-24, -24],
      [24, -24],
    ];
    const wireParts: Mesh[] = [];
    for (let i = 0; i < wireDirs.length; i++) {
      const [wx, wz] = wireDirs[i];
      const groundDeltaY = this.terrain.getGroundHeightOnly(x + wx, z + wz) - hingeY;
      const wire = this.createBeam(
        new Vector3(0, 32.5, 0),
        new Vector3(wx, groundDeltaY, wz),
        0.09,
        darkSteel,
        `tower_guy_${i}`
      );
      wireParts.push(wire);
    }
    const mergedWires = Mesh.MergeMeshes(wireParts, true, true, undefined, false, false);
    if (mergedWires) {
      mergedWires.name = 'tower_guy_wires_merged';
      mergedWires.material = darkSteel;
      mergedWires.parent = this.towerMastRoot;
      this.towerGuyWires.push(mergedWires);
    }
  }

  private createBeam(p0: Vector3, p1: Vector3, thickness: number, mat: PBRMaterial, name: string): Mesh {
    const diff = p1.subtract(p0);
    const len = diff.length();
    const box = MeshBuilder.CreateBox(name, { width: thickness, height: len, depth: thickness }, this.scene);
    box.position = p0.add(p1).scale(0.5);
    const up = Vector3.Up();
    const dir = diff.normalize();
    const dot = Vector3.Dot(up, dir);
    if (Math.abs(dot) < 0.9999) {
      const axis = Vector3.Cross(up, dir).normalize();
      const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
      box.rotate(axis, angle);
    }
    box.material = mat;
    box.isPickable = true;
    return box;
  }

  private getItemDebrisKind(item: DestructibleItem): DebrisMaterialKind {
    if (item.materialKind) return item.materialKind;
    if (item.kind === 'crate') return 'wood';
    if (item.kind === 'barrel' || item.kind === 'tower_leg') return 'metal';
    return 'concrete';
  }

  public applyDamage(id: string, dmg: number, hitPos?: Vector3, hitDir?: Vector3): boolean {
    if (id.startsWith('voxel:')) {
      const parts = id.split(':');
      if (parts.length === 5) {
        const structId = Number(parts[1]);
        const vx = Number(parts[2]);
        const vy = Number(parts[3]);
        const vz = Number(parts[4]);
        if (hitPos) {
          this.vfx.spawnImpact(hitPos, Vector3.UpReadOnly, 'concrete');
        }
        return this.voxels.damageVoxel(structId, vx, vy, vz, dmg, hitDir);
      }
      return false;
    }

    const item = this.items.find((it) => it.id === id && !it.destroyed);
    if (!item) return false;

    // Reinforced structural steel tower legs resist light rifle chip damage (use explosives, tank shells, RPGs, or C4!)
    const effectiveDmg = item.kind === 'tower_leg' && dmg < 45 ? dmg * 0.2 : dmg;
    item.hp -= effectiveDmg;

    const matKind = this.getItemDebrisKind(item);
    const fxPos = hitPos ?? item.position;
    if (hitPos) {
      const impKind = item.kind === 'barrel' || item.kind === 'tower_leg' ? 'metal' : item.kind === 'crate' ? 'dirt' : 'concrete';
      this.vfx.spawnImpact(hitPos, Vector3.Up(), impKind);
    }

    if (item.hp <= 0) {
      this.destroyItem(item, hitDir);
      return true;
    }

    // Visceral hit-chipping debris slabs flying off the exact impact point on every hit!
    const chipDir = hitDir ? this.tmpDir.set(-hitDir.x, Math.max(0.25, -hitDir.y + 0.35), -hitDir.z).normalize() : null;
    this.vfx.spawnDirectionalDebrisBurst(fxPos, chipDir, item.kind === 'barrel' ? 2 : 4, matKind, 6.5, 0.72, 0.35);

    // Progressive structural wall crack/tilt when damaged past 58% HP!
    if (item.kind === 'wall' && item.mesh && item.damagedStage === 0 && item.hp < item.maxHp * 0.58) {
      item.damagedStage = 1;
      item.mesh.unfreezeWorldMatrix();
      item.mesh.position.y = (item.origY ?? item.mesh.position.y) - 0.12;
      item.mesh.rotation.z = (item.origRotZ ?? 0) + (item.id.length % 2 === 0 ? 0.065 : -0.065);
      item.mesh.rotation.x = (item.origRotX ?? 0) + 0.04;
      item.mesh.computeWorldMatrix(true);
      this.vfx.spawnDirectionalDebrisBurst(item.position, chipDir, 8, matKind, 7.5, 0.95, 1.4);
    }

    return false;
  }

  public applySplashDamage(center: Vector3, radius: number, maxDamage: number): void {
    // Carve organic 3D blast craters out of destructible voxel buildings & trigger structural collapse!
    this.voxels.carveBlastSphere(center, radius * 0.92, maxDamage * 1.15);

    for (const item of this.items) {
      if (item.destroyed) continue;
      const dist = Vector3.Distance(center, item.position);
      if (dist <= radius + item.radius) {
        const falloff = Math.max(0.25, 1 - dist / (radius + item.radius + 1));
        const dmg = maxDamage * falloff;
        const effectiveDmg = item.kind === 'tower_leg' && dmg < 45 ? dmg * 0.2 : dmg;
        item.hp -= effectiveDmg;
        if (item.hp <= 0) {
          this.tmpDir.set(item.position.x - center.x, 0.45, item.position.z - center.z);
          if (this.tmpDir.lengthSquared() > 1e-4) this.tmpDir.normalize();
          else this.tmpDir.set(0, 0.6, 1);
          this.destroyItem(item, this.tmpDir);
        } else if (item.kind === 'wall' && item.mesh && item.damagedStage === 0 && item.hp < item.maxHp * 0.58) {
          item.damagedStage = 1;
          item.mesh.unfreezeWorldMatrix();
          item.mesh.position.y = (item.origY ?? item.mesh.position.y) - 0.12;
          item.mesh.rotation.z = (item.origRotZ ?? 0) + (item.id.length % 2 === 0 ? 0.065 : -0.065);
          item.mesh.computeWorldMatrix(true);
          this.vfx.spawnDirectionalDebrisBurst(item.position, null, 7, this.getItemDebrisKind(item), 8.5, 0.95, 1.2);
        }
      }
    }

    // High-explosive blasts physically topple nearby pine & birch trees (strictly bounded vertically!)
    if (maxDamage >= 75 && this.trees.length > 0) {
      const treeBlastR = radius * 0.95;
      const treeBlastRSq = treeBlastR * treeBlastR;
      const maxTreeDy = treeBlastR + 6.0;
      for (let i = 0; i < this.trees.length; i++) {
        const tree = this.trees[i];
        if (tree.state !== 'STANDING') continue;
        if (Math.abs(tree.pos.y + 3.5 - center.y) > maxTreeDy) continue;
        const dx = tree.pos.x - center.x;
        const dz = tree.pos.z - center.z;
        if (dx * dx + dz * dz <= treeBlastRSq) {
          this.toppleTree(tree, dx, dz);
        }
      }
    }
  }

  /** Snaps a pine/birch tree collider and triggers gravity-driven toppling physics + flying timber splinters! */
  public toppleTree(tree: DestructibleTree, pushX: number, pushZ: number): void {
    if (tree.state !== 'STANDING') return;
    tree.state = 'FALLING';
    tree.collider.active = false;
    const len = Math.hypot(pushX, pushZ);
    const dx = len > 1e-4 ? pushX / len : Math.sin(tree.rotY);
    const dz = len > 1e-4 ? pushZ / len : Math.cos(tree.rotY);
    tree.fallYaw = Math.atan2(dx, dz);
    tree.fallAngle = 0.04;
    tree.fallVel = 0.85;
    tree.bounced = false;

    // Sample downhill terrain 8.5m along the tree's fall line so the felled trunk rests flush on slopes!
    const y0 = this.terrain.getGroundHeightOnly(tree.pos.x, tree.pos.z);
    const yTip = this.terrain.getGroundHeightOnly(tree.pos.x + dx * 8.5, tree.pos.z + dz * 8.5);
    tree.targetAngle = Math.max(1.22, Math.min(1.88, Math.PI * 0.49 + Math.atan2(y0 - yTip, 8.5)));

    this.tmpDir.set(dx, 0.42, dz).normalize();
    this.vfx.spawnDirectionalDebrisBurst(
      new Vector3(tree.pos.x, y0 + 1.4, tree.pos.z),
      this.tmpDir,
      10,
      'wood',
      9.2,
      1.05,
      0.8
    );
    this.vfx.spawnImpact(new Vector3(tree.pos.x, y0 + 0.8, tree.pos.z), Vector3.Up(), 'dirt');
  }

  private hideThinDestructible(handle: ThinDestructibleHandle): void {
    const off = handle.index * 16;
    for (let m = 0; m < handle.meshes.length; m++) {
      const buf = handle.buffers[m];
      for (let k = 0; k < 16; k++) buf[off + k] = 0;
      handle.meshes[m].thinInstanceBufferUpdated('matrix');
    }
  }

  private destroyItem(item: DestructibleItem, hitDir?: Vector3): void {
    if (item.destroyed) return;
    item.destroyed = true;
    if (item.collider) item.collider.active = false;
    if (item.cylinder) item.cylinder.active = false;
    if (item.mesh) item.mesh.setEnabled(false);
    if (item.thinHandle) this.hideThinDestructible(item.thinHandle);

    const camPos = this.scene.activeCamera?.globalPosition;
    const dist = camPos ? Vector3.Distance(item.position, camPos) : 0;
    const matKind = this.getItemDebrisKind(item);
    const getGround = (gx: number, gz: number) => this.terrain.getGroundHeightOnly(gx, gz);

    if (item.kind === 'barrel') {
      // Explosive red fuel barrel chain reaction + charred shrapnel + scorch crater!
      this.vfx.spawnExplosion(item.position, 1.15, false, false);
      this.vfx.spawnDirectionalDebrisBurst(item.position, hitDir ?? null, 14, 'metal', 14.5, 1.0, 0.7);
      this.vfx.spawnRubblePile(item.position, 1.15, 'metal', getGround, 2);
      this.terrain.addBlastScorch(item.position.x, item.position.z, 5.5);
      this.audio.playExplosion(dist, 1.15);
      if (dist < 95) this.onScreenShakeCallback?.(0.45 * (1 - dist / 95));
      // Chain-react nearby destructibles
      this.applySplashDamage(item.position, 8.5, 120);
    } else if (item.kind === 'wall') {
      // Visceral wall/barrier collapse: 24 directional slabs + dust cloud + persistent grounded rubble mounds!
      const blastSpread = Math.min(3.0, Math.max(1.0, item.radius * 0.75));
      this.vfx.spawnDirectionalDebrisBurst(item.position, hitDir ?? null, 22, matKind, 11.5, 1.25, blastSpread);
      this.vfx.spawnDirectionalDebrisBurst(item.position, hitDir ?? null, 8, 'dirt', 8.5, 0.95, blastSpread);
      this.vfx.spawnImpact(item.position, Vector3.Up(), 'concrete');
      this.vfx.spawnRubblePile(item.position, Math.min(2.8, Math.max(1.2, item.radius * 0.72)), matKind, getGround, 3);
      this.audio.playExplosion(dist, 0.62);
      if (dist < 42) this.onScreenShakeCallback?.(0.24 * (1 - dist / 42));
    } else if (item.kind === 'crate') {
      // Splintering wooden military crate: 18 flying timber planks + grounded splinter pile!
      this.vfx.spawnDirectionalDebrisBurst(item.position, hitDir ?? null, 18, 'wood', 10.2, 1.05, 0.9);
      this.vfx.spawnImpact(item.position, Vector3.Up(), 'dirt');
      this.vfx.spawnRubblePile(item.position, 0.95, 'wood', getGround, 2);
      this.audio.playExplosion(dist, 0.42);
    } else if (item.kind === 'tower_leg') {
      this.vfx.spawnExplosion(item.position, 2.8, false, true);
      this.vfx.spawnDirectionalDebrisBurst(item.position, hitDir ?? null, 16, 'metal', 14, 1.2, 1.1);
      this.vfx.spawnRubblePile(item.position, 1.5, 'concrete', getGround, 2);
      this.audio.playExplosion(dist, 1.25);
      if (dist < 140) this.onScreenShakeCallback?.(0.52 * (1 - dist / 140));
      this.towerLegsRemaining--;
      if (this.towerLegsRemaining <= 1 && this.towerState === 'STANDING') {
        this.triggerLevolutionCollapse();
      }
    }
  }

  /** Triggers the dramatic 45-meter Comm Tower Levolution collapse! */
  public triggerLevolutionCollapse(): void {
    if (this.towerState !== 'STANDING') return;
    this.towerState = 'COLLAPSING';
    this.towerFallAngle = 0;
    this.towerFallVel = 0.08;
    this.towerNextBlastIdx = 0;
    this.towerFireTimer = 0;

    // Shatter all intact steel anchor legs immediately and reveal jagged twisted sheared stumps!
    for (const item of this.items) {
      if (item.kind === 'tower_leg') {
        item.destroyed = true;
        if (item.mesh) item.mesh.setEnabled(false);
        if (item.collider) item.collider.active = false;
      }
    }
    this.towerLegsRemaining = 0;
    if (this.towerShearedStumps) {
      this.towerShearedStumps.setEnabled(true);
    }

    // Snap tension guy-wires with catastrophic fiery base explosions & billowing smoke!
    for (const w of this.towerGuyWires) {
      w.setEnabled(false);
    }
    this.terrain.addBlastScorch(this.towerBasePos.x, this.towerBasePos.z, 11);
    this.vfx.spawnLevolutionCatastrophe(this.towerBasePos.add(new Vector3(0, 4.2, -1.8)), 1.25);
    this.vfx.spawnLevolutionCatastrophe(this.towerBasePos.add(new Vector3(-1.5, 11, -1)), 0.85);
    this.levoPlumes.push(this.vfx.spawnPersistentSmokePlume(this.towerBasePos.add(new Vector3(0, 2.8, 0)), 1.35));
    this.audio.playLevolutionCollapse();
    this.onScreenShakeCallback?.(0.95);
    this.onLevolutionCallback?.();
  }

  /** Completely clears all map colliders, destructibles, trees, and Levolution state for zero-leak map switching! */
  public clearWorld(): void {
    for (const p of this.levoPlumes) p.dispose();
    this.levoPlumes.length = 0;

    if (this.towerPivot) {
      this.towerPivot.dispose(false, false);
    }
    if (this.towerMastRoot) {
      this.towerMastRoot.dispose(false, false);
    }
    if (this.towerShearedStumps) {
      this.towerShearedStumps.dispose(false, false);
      this.towerShearedStumps = null;
    }
    this.towerGuyWires.length = 0;
    this.towerBeacons.length = 0;
    this.towerState = 'STANDING';
    this.towerLegsRemaining = 4;
    this.towerFallAngle = 0;
    this.towerFallVel = 0;
    this.towerNextBlastIdx = 0;
    this.towerFireTimer = 0;

    this.items.length = 0;
    this.itemsById.clear();
    this.colliders.length = 0;
    this.cylinders.length = 0;
    this.treeGroups.length = 0;
    this.trees.length = 0;
    for (let i = 0; i < this.boxGrid.length; i++) this.boxGrid[i].length = 0;
    for (let i = 0; i < this.cylGrid.length; i++) this.cylGrid[i].length = 0;
    this.queryStamp = 1;
    this.voxels.clear();
  }

  /** Restores the 45m Comm Tower, guy wires, felled trees, and all destructible walls/barriers/crates/barrels on match reset! */
  public reset(): void {
    for (const p of this.levoPlumes) p.dispose();
    this.levoPlumes.length = 0;

    this.towerState = 'STANDING';
    this.towerLegsRemaining = 4;
    this.towerFallAngle = 0;
    this.towerFallVel = 0;
    this.towerNextBlastIdx = 0;
    this.towerFireTimer = 0;
    if (this.towerPivot && this.towerBasePos) {
      this.towerPivot.rotation.set(0, this.towerFallYaw, 0);
      this.towerPivot.position.set(this.towerBasePos.x, this.towerBasePos.y + 2.45, this.towerBasePos.z);
    }
    if (this.towerShearedStumps) {
      this.towerShearedStumps.setEnabled(false);
    }
    for (const w of this.towerGuyWires) {
      w.setEnabled(true);
    }

    // Restore individual meshes & thin-instanced crates/barriers
    const restoredThinMeshes = new Set<Mesh>();
    for (const item of this.items) {
      item.destroyed = false;
      item.hp = item.maxHp;
      item.damagedStage = 0;
      if (item.mesh) {
        if (item.origY !== undefined) item.mesh.position.y = item.origY;
        if (item.origRotX !== undefined) item.mesh.rotation.x = item.origRotX;
        if (item.origRotY !== undefined) item.mesh.rotation.y = item.origRotY;
        if (item.origRotZ !== undefined) item.mesh.rotation.z = item.origRotZ;
        item.mesh.setEnabled(true);
        item.mesh.computeWorldMatrix(true);
        item.mesh.freezeWorldMatrix();
      }
      if (item.thinHandle) {
        const off = item.thinHandle.index * 16;
        for (let m = 0; m < item.thinHandle.meshes.length; m++) {
          const buf = item.thinHandle.buffers[m];
          const orig = item.thinHandle.origBuffers[m];
          for (let k = 0; k < 16; k++) buf[off + k] = orig[off + k];
          restoredThinMeshes.add(item.thinHandle.meshes[m]);
        }
      }
      if (item.collider) item.collider.active = true;
      if (item.cylinder) item.cylinder.active = true;
    }
    for (const m of restoredThinMeshes) {
      m.thinInstanceBufferUpdated('matrix');
    }

    // Stand all felled pine & birch trees back upright and reactivate their trunk colliders!
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i];
      t.state = 'STANDING';
      t.fallAngle = 0;
      t.fallVel = 0;
      t.bounced = false;
      t.collider.active = true;
    }
    for (let g = 0; g < this.treeGroups.length; g++) {
      const grp = this.treeGroups[g];
      grp.buf.set(grp.origBuf);
      grp.dirty = false;
      for (let m = 0; m < grp.meshes.length; m++) {
        grp.meshes[m].thinInstanceBufferUpdated('matrix');
      }
    }
    for (let i = 0; i < this.colliders.length; i++) this.colliders[i].active = true;
    for (let i = 0; i < this.cylinders.length; i++) this.cylinders[i].active = true;
    if (this.towerPivot) this.towerPivot.setEnabled(true);
    if (this.towerMastRoot) this.towerMastRoot.setEnabled(true);
    this.voxels.reset();
  }

  /**
   * Permanently annihilates every collider, destructible wall/prop/barrel, tree, voxel structure,
   * and the Levolution Comm Tower (if standing on that island) when an island is nuked!
   */
  public obliterateIsland(isl: IslandDef): void {
    const updatedThinMeshes = new Set<Mesh>();
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (item.destroyed) continue;
      if (islandEllipseNormSq(item.position.x, item.position.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
        item.destroyed = true;
        item.hp = 0;
        if (item.mesh) item.mesh.setEnabled(false);
        if (item.thinHandle) {
          const off = item.thinHandle.index * 16;
          for (let m = 0; m < item.thinHandle.meshes.length; m++) {
            const buf = item.thinHandle.buffers[m];
            for (let k = 0; k < 15; k++) buf[off + k] = 0;
            buf[off + 13] = -999;
            buf[off + 15] = 1;
            updatedThinMeshes.add(item.thinHandle.meshes[m]);
          }
        }
        if (item.collider) item.collider.active = false;
        if (item.cylinder) item.cylinder.active = false;
      }
    }
    for (const m of updatedThinMeshes) {
      m.thinInstanceBufferUpdated('matrix');
    }

    const deadBridgePrefixes: string[] = [];
    for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
      const b = ARCHIPELAGO_BRIDGES[bi];
      if (b.from === isl.id || b.to === isl.id) {
        deadBridgePrefixes.push(`${b.id}_`);
      }
    }

    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      if (!c.active) continue;
      let matchBridge = false;
      for (let bp = 0; bp < deadBridgePrefixes.length; bp++) {
        if (c.id.startsWith(deadBridgePrefixes[bp])) {
          matchBridge = true;
          break;
        }
      }
      if (matchBridge || islandEllipseNormSq(c.cx, c.cz, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
        c.active = false;
      }
    }
    for (let i = 0; i < this.cylinders.length; i++) {
      const c = this.cylinders[i];
      if (!c.active) continue;
      if (islandEllipseNormSq(c.cx, c.cz, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
        c.active = false;
      }
    }

    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i];
      if (islandEllipseNormSq(t.pos.x, t.pos.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
        t.state = 'FALLEN';
        t.collider.active = false;
        const off = t.instanceIndex * 16;
        for (let k = 0; k < 15; k++) t.group.buf[off + k] = 0;
        t.group.buf[off + 13] = -999;
        t.group.buf[off + 15] = 1;
        t.group.dirty = true;
      }
    }
    for (let g = 0; g < this.treeGroups.length; g++) {
      const grp = this.treeGroups[g];
      if (!grp.dirty) continue;
      grp.dirty = false;
      for (let m = 0; m < grp.meshes.length; m++) {
        grp.meshes[m].thinInstanceBufferUpdated('matrix');
      }
    }

    if (
      this.towerBasePos &&
      islandEllipseNormSq(this.towerBasePos.x, this.towerBasePos.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0
    ) {
      this.towerState = 'FALLEN';
      this.towerLegsRemaining = 0;
      if (this.towerPivot) this.towerPivot.setEnabled(false);
      if (this.towerMastRoot) this.towerMastRoot.setEnabled(false);
      if (this.towerShearedStumps) this.towerShearedStumps.setEnabled(false);
      for (let i = 0; i < this.towerGuyWires.length; i++) this.towerGuyWires[i].setEnabled(false);
      for (let i = 0; i < this.towerBeacons.length; i++) this.towerBeacons[i].setEnabled(false);
    }

    this.voxels.obliterateIsland(isl);
  }

  public getDestroyedItemCount(): number {
    let n = 0;
    for (let i = 0; i < this.items.length; i++) if (this.items[i].destroyed) n++;
    return n;
  }

  public getFelledTreeCount(): number {
    let n = 0;
    for (let i = 0; i < this.trees.length; i++) if (this.trees[i].state !== 'STANDING') n++;
    return n;
  }

  private itemCullTimer = 0;
  private lastItemCullCam = new Vector3(99999, 0, 99999);

  public update(dt: number, elapsedSec: number, camPos?: Vector3): void {
    this.voxels.update(dt);
    const wantBeacon = this.towerState !== 'FALLEN' && Math.sin(elapsedSec * 4.5) > 0.15;
    for (let bi = 0; bi < this.towerBeacons.length; bi++) {
      const b = this.towerBeacons[bi];
      if (b.isEnabled() !== wantBeacon) b.setEnabled(wantBeacon);
    }

    if (camPos) {
      this.itemCullTimer -= dt;
      const movedSq = Vector3.DistanceSquared(camPos, this.lastItemCullCam);
      if (this.itemCullTimer <= 0 || movedSq > 64) {
        this.itemCullTimer = 0.16;
        this.lastItemCullCam.copyFrom(camPos);
        for (let i = 0; i < this.items.length; i++) {
          const item = this.items[i];
          if (item.destroyed || item.kind === 'tower_leg' || !item.mesh) continue;
          const show = Vector3.DistanceSquared(item.position, camPos) < 115 * 115;
          if (item.mesh.isEnabled() !== show) item.mesh.setEnabled(show);
        }
      }
    }

    for (let i = 0; i < this.trees.length; i++) {
      const tree = this.trees[i];
      if (tree.state !== 'FALLING') continue;

      tree.fallVel += 2.65 * dt;
      tree.fallAngle += tree.fallVel * dt;
      if (tree.fallAngle >= tree.targetAngle) {
        tree.fallAngle = tree.targetAngle;
        if (!tree.bounced && tree.fallVel > 1.2) {
          tree.bounced = true;
          tree.fallVel = -tree.fallVel * 0.24;
          const tipX = tree.pos.x + Math.sin(tree.fallYaw) * 6.5;
          const tipZ = tree.pos.z + Math.cos(tree.fallYaw) * 6.5;
          const tipY = this.terrain.getGroundHeightOnly(tipX, tipZ);
          this.tmpTreePos.set(tipX, tipY + 0.3, tipZ);
          this.vfx.spawnImpact(this.tmpTreePos, Vector3.UpReadOnly, 'dirt');
          this.tmpTreePos.y = tipY + 0.4;
          this.vfx.spawnDirectionalDebrisBurst(this.tmpTreePos, null, 6, 'wood', 6.0, 0.85, 1.5);
        } else {
          tree.state = 'FALLEN';
          tree.fallVel = 0;
        }
      }

      this.tmpTreeScale.set(tree.scaleX, tree.scaleY, tree.scaleZ);
      Quaternion.RotationYawPitchRollToRef(tree.fallYaw, tree.fallAngle, 0, this.tmpTreeQuat);
      Quaternion.RotationYawPitchRollToRef(tree.rotY - tree.fallYaw, 0, 0, this.tmpTreeSpin);
      this.tmpTreeQuat.multiplyInPlace(this.tmpTreeSpin);
      this.tmpTreePos.set(tree.pos.x, tree.pos.y + Math.sin(Math.min(Math.PI * 0.5, tree.fallAngle)) * 0.28, tree.pos.z);
      Matrix.ComposeToRef(this.tmpTreeScale, this.tmpTreeQuat, this.tmpTreePos, this.tmpTreeMat);
      this.tmpTreeMat.copyToArray(tree.group.buf, tree.instanceIndex * 16);
      tree.group.dirty = true;
    }

    for (let g = 0; g < this.treeGroups.length; g++) {
      const grp = this.treeGroups[g];
      if (!grp.dirty) continue;
      grp.dirty = false;
      for (let m = 0; m < grp.meshes.length; m++) {
        grp.meshes[m].thinInstanceBufferUpdated('matrix');
      }
    }

    if (this.towerState === 'COLLAPSING') {
      // Accelerating gravity-driven rotational topple directly off the shattered concrete footings!
      this.towerFallVel += 0.62 * dt;
      this.towerFallAngle += this.towerFallVel * dt;

      const frac = Math.min(1, this.towerFallAngle / Math.max(0.1, this.towerTargetFallAngle));
      const clampedAngle = Math.min(this.towerTargetFallAngle, this.towerFallAngle);

      // Single clean hinge pitch along exact hillside vector + smooth downward shear off concrete plinths!
      const pivX = this.towerBasePos.x + this.towerFallDirX * 1.8 * frac;
      const pivY = this.towerBasePos.y + 2.45 + (this.towerFallenPivotY - (this.towerBasePos.y + 2.45)) * frac;
      const pivZ = this.towerBasePos.z + this.towerFallDirZ * 1.8 * frac;
      this.towerPivot.position.set(pivX, pivY, pivZ);
      this.towerPivot.rotation.set(clampedAngle, this.towerFallYaw, 0);

      // Continuous roaring pyroclastic hinge fireballs & shearing molten spark showers right atop the shattered concrete footings!
      this.towerFireTimer -= dt;
      if (this.towerFireTimer <= 0) {
        this.towerFireTimer = 0.12;
        this.tmpPulsePos.set(
          this.towerBasePos.x + (Math.random() - 0.5) * 4.4,
          this.towerBasePos.y + 3.1 + Math.random() * 1.1,
          this.towerBasePos.z - 1.4 + (Math.random() - 0.5) * 2.8
        );
        this.vfx.spawnLevolutionFirePulse(this.tmpPulsePos, 1.05);
        // Secondary mid-mast structural buckling spark & dark wind-sheared smoke shear aligned directly along falling mast!
        const midH = 10 + (elapsedSec * 14) % 18;
        this.tmpPulsePos.set(
          pivX + this.towerFallDirX * Math.sin(clampedAngle) * midH,
          pivY + Math.cos(clampedAngle) * midH,
          pivZ + this.towerFallDirZ * Math.sin(clampedAngle) * midH
        );
        this.vfx.spawnLevolutionFirePulse(this.tmpPulsePos, 0.44);
      }

      // Cascading fiery orange-red structural detonations & billowing charcoal smoke along the collapsing mast!
      const blastFracs = [0.10, 0.22, 0.36, 0.52, 0.70, 0.86];
      const blastHeights = [7, 16, 25, 33, 21, 12];
      while (this.towerNextBlastIdx < blastFracs.length && frac >= blastFracs[this.towerNextBlastIdx]) {
        const h = blastHeights[this.towerNextBlastIdx];
        this.tmpPulsePos.set(
          pivX + this.towerFallDirX * Math.sin(clampedAngle) * h,
          pivY + Math.cos(clampedAngle) * h,
          pivZ + this.towerFallDirZ * Math.sin(clampedAngle) * h
        );
        this.vfx.spawnLevolutionCatastrophe(this.tmpPulsePos, 0.50 + (this.towerNextBlastIdx % 2) * 0.12);
        this.onScreenShakeCallback?.(0.65);
        this.towerNextBlastIdx++;
      }

      if (this.towerFallAngle >= this.towerTargetFallAngle) {
        this.towerState = 'FALLEN';
        const getGround = (gx: number, gz: number) => this.terrain.getGroundHeightOnly(gx, gz);
        const impactDist = 34;
        const impactX = pivX + this.towerFallDirX * Math.sin(this.towerTargetFallAngle) * impactDist;
        const impactZ = pivZ + this.towerFallDirZ * Math.sin(this.towerTargetFallAngle) * impactDist;
        const impactPos = new Vector3(impactX, getGround(impactX, impactZ), impactZ);
        const midX = pivX + this.towerFallDirX * Math.sin(this.towerTargetFallAngle) * 18;
        const midZ = pivZ + this.towerFallDirZ * Math.sin(this.towerTargetFallAngle) * 18;
        const midPos = new Vector3(midX, getGround(midX, midZ), midZ);

        this.vfx.spawnLevolutionCatastrophe(impactPos, 1.35);
        this.vfx.spawnLevolutionCatastrophe(midPos, 0.95);
        this.vfx.spawnDirectionalDebrisBurst(impactPos, null, 20, 'metal', 14.5, 1.35, 4.0);
        this.vfx.spawnDirectionalDebrisBurst(midPos, null, 16, 'concrete', 11.5, 1.35, 3.5);
        this.vfx.spawnRubblePile(this.towerBasePos, 3.2, 'concrete', getGround, 3);
        this.vfx.spawnRubblePile(midPos, 3.0, 'metal', getGround, 3);
        this.vfx.spawnRubblePile(impactPos, 3.6, 'metal', getGround, 4);
        this.terrain.addBlastScorch(impactPos.x, impactPos.z, 18);
        this.levoPlumes.push(this.vfx.spawnPersistentSmokePlume(impactPos, 1.55));
        this.onScreenShakeCallback?.(1.2);
      }
    }
  }
}
