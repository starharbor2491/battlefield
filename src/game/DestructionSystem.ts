import {
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { AudioManager } from './AudioManager';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';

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
}

export interface CylinderCollider {
  id: string;
  cx: number;
  cz: number;
  radius: number;
  minY: number;
  maxY: number;
  active: boolean;
}

export interface CircleResolveResult {
  x: number;
  z: number;
  hit: boolean;
  normalX: number;
  normalZ: number;
}

export interface DestructibleItem {
  id: string;
  kind: 'wall' | 'barrel' | 'crate' | 'tower_leg';
  mesh: Mesh;
  position: Vector3;
  radius: number;
  hp: number;
  maxHp: number;
  destroyed: boolean;
  collider?: ColliderBox;
}

/**
 * Battlefield Micro-Destruction, True Oriented Bounding Box (OBB) Physics & 45m Comm Tower Levolution!
 * - True rotated OBB + cylinder colliders with smooth normal-based sliding (zero inflated AABB invisible walls!)
 * - Destructible village brick walls, sandbags, crates, and chain-reacting fuel barrels
 * - Destructible 45-meter Red/White Steel Lattice Radio Tower with real-time physics collapse!
 */
export class DestructionSystem {
  public items: DestructibleItem[] = [];
  public colliders: ColliderBox[] = [];
  public cylinders: CylinderCollider[] = [];

  // Levolution Comm Tower state
  public towerPivot!: TransformNode;
  public towerBasePos!: Vector3;
  public towerState: 'STANDING' | 'COLLAPSING' | 'FALLEN' = 'STANDING';
  public towerLegsRemaining = 4;
  private towerFallAngle = 0;
  private towerFallVel = 0;
  private towerNextBlastIdx = 0;
  private towerFireTimer = 0;
  private towerGuyWires: Mesh[] = [];
  private towerBeacons: Mesh[] = [];
  private towerShearedStumps: Mesh | null = null;
  private levoPlumes: { dispose: () => void }[] = [];
  private tmpPulsePos = new Vector3();
  private onLevolutionCallback?: () => void;
  private onScreenShakeCallback?: (amount: number) => void;

  constructor(
    private scene: Scene,
    private terrain: TerrainSystem,
    private vfx: VFXSystem,
    private audio: AudioManager
  ) {}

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
    };
    this.colliders.push(box);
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
    const cyl: CylinderCollider = { id, cx, cz, radius, minY, maxY, active: true };
    this.cylinders.push(cyl);
    return cyl;
  }

  public registerDestructible(item: DestructibleItem): void {
    item.mesh.metadata = { destructibleId: item.id };
    if (item.collider) {
      item.collider.destructibleId = item.id;
      item.collider.destructibleKind = item.kind;
    }
    this.items.push(item);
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

      // 1. Exact OBB collisions
      for (let i = 0; i < this.colliders.length; i++) {
        const col = this.colliders[i];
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

        // Heavy tanks moving fast smash straight through destructible brick/sandbag cover walls!
        if (crushWalls && col.destructibleKind === 'wall' && col.destructibleId) {
          const item = this.items.find((it) => !it.destroyed && it.id === col.destructibleId);
          if (item) {
            this.applyDamage(item.id, 999, item.position);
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

      // 2. Exact vertical cylinder collisions (tree trunks, boulders, flagpoles)
      if (includeCylinders) {
        for (let i = 0; i < this.cylinders.length; i++) {
          const cyl = this.cylinders[i];
          if (!cyl.active) continue;
          if (entMaxY < cyl.minY || entMinY > cyl.maxY) continue;
          const minR = radius + cyl.radius;
          const dx = px - cyl.cx;
          const dz = pz - cyl.cz;
          const dSq = dx * dx + dz * dz;
          if (dSq >= minR * minR) continue;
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

      if (!movedThisPass) break;
    }

    const nLen = Math.hypot(nSumX, nSumZ);
    out.x = px;
    out.z = pz;
    out.hit = hit;
    out.normalX = nLen > 1e-5 ? nSumX / nLen : 0;
    out.normalZ = nLen > 1e-5 ? nSumZ / nLen : 0;
    return out;
  }

  /** Fast check whether a circle at (x, y, z) overlaps ANY active static OBB or cylinder collider. */
  public isCircleClear(x: number, y: number, z: number, entityHeight: number, radius: number, includeCylinders = true): boolean {
    const entMinY = y + 0.18;
    const entMaxY = y + entityHeight;
    for (let i = 0; i < this.colliders.length; i++) {
      const col = this.colliders[i];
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
    if (includeCylinders) {
      for (let i = 0; i < this.cylinders.length; i++) {
        const cyl = this.cylinders[i];
        if (!cyl.active) continue;
        if (entMaxY < cyl.minY || entMinY > cyl.maxY) continue;
        const minR = radius + cyl.radius;
        const dx = x - cyl.cx;
        const dz = z - cyl.cz;
        if (dx * dx + dz * dz < minR * minR) return false;
      }
    }
    return true;
  }

  /**
   * Exact swept 3D line segment intersection against all active OBB colliders (zero-GC!).
   * Returns closest hit fraction `t` in [0, 1], or -1 if clear.
   */
  public raycastColliders(a: Vector3, b: Vector3): number {
    let bestT = 2.0;
    const segMinX = a.x < b.x ? a.x : b.x;
    const segMaxX = a.x > b.x ? a.x : b.x;
    const segMinY = a.y < b.y ? a.y : b.y;
    const segMaxY = a.y > b.y ? a.y : b.y;
    const segMinZ = a.z < b.z ? a.z : b.z;
    const segMaxZ = a.z > b.z ? a.z : b.z;

    for (let i = 0; i < this.colliders.length; i++) {
      const col = this.colliders[i];
      if (!col.active) continue;
      if (
        segMaxX < col.minX ||
        segMinX > col.maxX ||
        segMaxY < col.minY ||
        segMinY > col.maxY ||
        segMaxZ < col.minZ ||
        segMinZ > col.maxZ
      ) {
        continue;
      }

      // Transform endpoints into OBB local space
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
        if (lax < -col.halfW || lax > col.halfW) continue;
      } else {
        let t1 = (-col.halfW - lax) / dX;
        let t2 = (col.halfW - lax) / dX;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) continue;
      }

      const dY = b.y - a.y;
      if (Math.abs(dY) < 1e-6) {
        if (a.y < col.minY || a.y > col.maxY) continue;
      } else {
        let t1 = (col.minY - a.y) / dY;
        let t2 = (col.maxY - a.y) / dY;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) continue;
      }

      const dZ = lbz - laz;
      if (Math.abs(dZ) < 1e-6) {
        if (laz < -col.halfD || laz > col.halfD) continue;
      } else {
        let t1 = (-col.halfD - laz) / dZ;
        let t2 = (col.halfD - laz) / dZ;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) continue;
      }

      if (tMin < bestT) bestT = tMin;
    }

    return bestT <= 1.0 ? bestT : -1;
  }

  /**
   * Builds the iconic 45-meter Caspian Border inspired Steel Lattice Comm Tower at Objective E!
   * Visible across the entire 440m valley as the defining silhouette landmark.
   */
  public buildLevolutionTower(x: number, z: number, shadowCasters: Mesh[]): void {
    const baseY = this.terrain.getGroundHeightOnly(x, z);
    const hingeY = baseY + 2.45;
    this.towerBasePos = new Vector3(x, baseY, z);
    this.towerPivot = new TransformNode('levolution_comm_tower', this.scene);
    // Anchor pivot right atop the concrete footings (zero floating sky gap during collapse!)
    this.towerPivot.position.set(x, hingeY, z);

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
    const cctx = concTex.getContext() as unknown as CanvasRenderingContext2D;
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

      // Destructible steel gusset anchor collar (disabled immediately upon Levolution collapse!)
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
        mesh: leg,
        position: new Vector3(x + ox, baseY + 2.5, z + oz),
        radius: 2.2,
        hp: 160,
        maxHp: 160,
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
        merged.parent = this.towerPivot;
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
      mergedBeacons.parent = this.towerPivot;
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
      mergedWires.parent = this.towerPivot;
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

  public applyDamage(id: string, dmg: number, hitPos?: Vector3): boolean {
    const item = this.items.find((it) => it.id === id && !it.destroyed);
    if (!item) return false;
    item.hp -= dmg;
    if (hitPos) {
      this.vfx.spawnImpact(hitPos, Vector3.Up(), item.kind === 'barrel' || item.kind === 'tower_leg' ? 'metal' : 'concrete');
    }
    if (item.hp <= 0) {
      this.destroyItem(item);
      return true;
    }
    return false;
  }

  public applySplashDamage(center: Vector3, radius: number, maxDamage: number): void {
    for (const item of this.items) {
      if (item.destroyed) continue;
      const dist = Vector3.Distance(center, item.position);
      if (dist <= radius + item.radius) {
        const falloff = Math.max(0.25, 1 - dist / (radius + item.radius + 1));
        item.hp -= maxDamage * falloff;
        if (item.hp <= 0) {
          this.destroyItem(item);
        }
      }
    }
  }

  private destroyItem(item: DestructibleItem): void {
    if (item.destroyed) return;
    item.destroyed = true;
    if (item.collider) item.collider.active = false;
    item.mesh.setEnabled(false);

    const camPos = this.scene.activeCamera?.globalPosition;
    const dist = camPos ? Vector3.Distance(item.position, camPos) : 0;

    if (item.kind === 'barrel') {
      // Explosive red fuel barrel chain reaction!
      this.vfx.spawnExplosion(item.position, 1.35);
      this.terrain.addBlastScorch(item.position.x, item.position.z, 5.5);
      this.audio.playExplosion(dist, 1.15);
      if (dist < 95) this.onScreenShakeCallback?.(0.45 * (1 - dist / 95));
      // Chain-react nearby destructibles
      this.applySplashDamage(item.position, 8.5, 120);
    } else if (item.kind === 'wall') {
      this.vfx.spawnDebrisBurst(item.position, 10, 0.35, 10);
      this.vfx.spawnImpact(item.position, Vector3.Up(), 'concrete');
      this.audio.playExplosion(dist, 0.55);
    } else if (item.kind === 'crate') {
      this.vfx.spawnDebrisBurst(item.position, 6, 0.24, 8);
    } else if (item.kind === 'tower_leg') {
      this.vfx.spawnExplosion(item.position, 1.4);
      this.audio.playExplosion(dist, 1.25);
      if (dist < 140) this.onScreenShakeCallback?.(0.52 * (1 - dist / 140));
      this.towerLegsRemaining--;
      if (this.towerLegsRemaining <= 2 && this.towerState === 'STANDING') {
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
        item.mesh.setEnabled(false);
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

  /** Restores the 45m Comm Tower, guy wires, and all destructible walls/barrels & disposes Levolution smoke plumes on match reset! */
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
      this.towerPivot.rotation.set(0, 0, 0);
      this.towerPivot.position.set(this.towerBasePos.x, this.towerBasePos.y + 2.45, this.towerBasePos.z);
    }
    if (this.towerShearedStumps) {
      this.towerShearedStumps.setEnabled(false);
    }
    for (const w of this.towerGuyWires) {
      w.setEnabled(true);
    }
    for (const item of this.items) {
      item.destroyed = false;
      item.hp = item.maxHp;
      item.mesh.setEnabled(true);
      if (item.collider) item.collider.active = true;
    }
  }

  public update(dt: number, elapsedSec: number, camPos?: Vector3): void {
    // Blink aviation red beacons on Comm Tower
    const blink = Math.sin(elapsedSec * 4.5) > 0.15;
    for (const b of this.towerBeacons) {
      b.setEnabled(this.towerState !== 'FALLEN' && blink);
    }

    // Distance-cull small destructible cover walls & barrels beyond 115m to keep WebGL draw calls ultra-lean!
    if (camPos) {
      for (const item of this.items) {
        if (item.destroyed || item.kind === 'tower_leg') continue;
        const show = Vector3.DistanceSquared(item.position, camPos) < 115 * 115;
        if (item.mesh.isEnabled() !== show) item.mesh.setEnabled(show);
      }
    }

    if (this.towerState === 'COLLAPSING') {
      // Accelerating gravity-driven rotational topple directly off the shattered concrete footings!
      this.towerFallVel += 0.56 * dt;
      this.towerFallAngle += this.towerFallVel * dt;

      // Fall along diagonal toward the valley floor (-X, -Z) with subtle downward settle as steel buckles
      this.towerPivot.rotation.z = this.towerFallAngle * 0.85;
      this.towerPivot.rotation.x = -this.towerFallAngle * 0.42;
      this.towerPivot.position.y = this.towerBasePos.y + 2.45 - Math.min(0.65, this.towerFallAngle * 0.55);

      // Continuous roaring pyroclastic hinge fireballs & shearing molten spark showers right atop the shattered concrete footings!
      this.towerFireTimer -= dt;
      if (this.towerFireTimer <= 0) {
        this.towerFireTimer = 0.12;
        const a = this.towerFallAngle;
        // Blazing fire & smoke shear erupting cleanly over the front sheared concrete footings!
        this.tmpPulsePos.set(
          this.towerBasePos.x + (Math.random() - 0.5) * 4.4,
          this.towerBasePos.y + 3.1 + Math.random() * 1.1,
          this.towerBasePos.z - 1.4 + (Math.random() - 0.5) * 2.8
        );
        this.vfx.spawnLevolutionFirePulse(this.tmpPulsePos, 1.05);
        // Secondary mid-mast structural buckling spark & dark wind-sheared smoke shear (zero round balloon!)
        const midH = 8 + (elapsedSec * 14) % 14;
        this.tmpPulsePos.set(
          this.towerBasePos.x - Math.sin(a * 0.85) * midH,
          this.towerBasePos.y + 2.6 + Math.cos(a * 0.85) * midH,
          this.towerBasePos.z - Math.sin(a * 0.42) * midH
        );
        this.vfx.spawnLevolutionFirePulse(this.tmpPulsePos, 0.44);
      }

      // Cascading fiery orange-red structural detonations & billowing charcoal smoke along the collapsing mast!
      const blastAngles = [0.14, 0.30, 0.48, 0.68, 0.92, 1.18];
      const blastHeights = [7, 16, 25, 33, 21, 12];
      while (this.towerNextBlastIdx < blastAngles.length && this.towerFallAngle >= blastAngles[this.towerNextBlastIdx]) {
        const h = blastHeights[this.towerNextBlastIdx];
        const a = this.towerFallAngle;
        this.tmpPulsePos.set(
          this.towerBasePos.x - Math.sin(a * 0.85) * h,
          this.towerBasePos.y + 2.5 + Math.cos(a * 0.85) * h,
          this.towerBasePos.z - Math.sin(a * 0.42) * h
        );
        this.vfx.spawnLevolutionCatastrophe(this.tmpPulsePos, 0.50 + (this.towerNextBlastIdx % 2) * 0.12);
        this.onScreenShakeCallback?.(0.65);
        this.towerNextBlastIdx++;
      }

      if (this.towerFallAngle >= 1.46) {
        this.towerState = 'FALLEN';
        const impactPos = this.towerBasePos.add(new Vector3(-34, -6, -15));
        impactPos.y = this.terrain.getGroundHeightOnly(impactPos.x, impactPos.z);
        this.vfx.spawnLevolutionCatastrophe(impactPos, 1.35);
        this.vfx.spawnLevolutionCatastrophe(impactPos.add(new Vector3(12, 1, 5)), 0.95);
        this.terrain.addBlastScorch(impactPos.x, impactPos.z, 18);
        this.levoPlumes.push(this.vfx.spawnPersistentSmokePlume(impactPos, 1.55));
        this.onScreenShakeCallback?.(1.2);
      }
    }
  }
}
