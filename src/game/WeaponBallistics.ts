import {
  AbstractMesh,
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
} from '@babylonjs/core';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import { Team } from './Config';
import { DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';

export type ProjectileKind = 'bullet' | 'rocket' | 'tank_shell' | 'grenade' | 'bomb' | 'torpedo';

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
}

export interface HitTargetSoldier {
  id: string;
  team: Team;
  position: Vector3; // feet position
  radius: number;
  height: number;
  alive: boolean;
  isPlayer: boolean;
  onHit: (damage: number, headshot: boolean, attackerId: string, weaponName: string, hitDir: Vector3) => void;
}

export interface HitTargetVehicle {
  id: string;
  team: Team | null;
  position: Vector3;
  forward: Vector3;
  yaw: number;
  radius: number;
  halfWidth?: number;
  halfLength?: number;
  height: number;
  alive: boolean;
  onHit: (damage: number, attackerId: string, weaponName: string, hitPos: Vector3, isRearHit: boolean) => void;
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
}

export interface ActiveC4Pack {
  mesh: TransformNode;
  pos: Vector3;
  attachedVehicleId?: string;
  attachedLocalOffset?: Vector3;
  ownerId: string;
  team: Team;
}

const MAX_TRACER_INSTANCES = 160;

/**
 * True Ballistic Projectile Engine:
 * - Zero-GC Fixed Pre-Allocated Projectile Pool (ZERO new Vector3 / object allocation / splice() per bullet!)
 * - Hardware Thin-Instanced Bullet Tracers (ALL 160 US/RU bullets rendered in 2 GPU draw calls!)
 * - Swept-segment bullet drop, true vertical-capsule + head-sphere soldier hitboxes, OBB world & vehicle hits,
 *   bouncing grenades, sticky rotating C4 charges, F-15 bombs, directional tank armor, and supersonic near-miss cracks!
 */
export class WeaponBallistics {
  private pool: ActiveProjectile[] = [];
  private activeCount = 0;
  public c4Packs: ActiveC4Pack[] = [];

  private usTracerMat: StandardMaterial;
  private ruTracerMat: StandardMaterial;
  private usTracerMaster: Mesh;
  private ruTracerMaster: Mesh;
  private usTracerBuf = new Float32Array(MAX_TRACER_INSTANCES * 16);
  private ruTracerBuf = new Float32Array(MAX_TRACER_INSTANCES * 16);
  private tmpMat = new Matrix();
  private tmpQuat = new Quaternion();
  private tmpScale = new Vector3(1, 1, 1);
  private tmpDir = new Vector3();
  private tmpHitDir = new Vector3();
  private tmpNegDir = new Vector3();
  private tmpImpactPt = new Vector3();
  private tmpPlayerEye = new Vector3();
  private tmpCenter = new Vector3();
  private tmpHead = new Vector3();
  private tmpAB = new Vector3();
  private tmpAP = new Vector3();
  private tmpClosest = new Vector3();
  private tmpColRes = { x: 0, z: 0, hit: false, normalX: 0, normalZ: 0 };

  private rocketMat: StandardMaterial;
  private torpedoWakeMat: StandardMaterial;
  private torpedoBodyMat: PBRMaterial;
  private grenadeMat: PBRMaterial;
  private c4Mat: PBRMaterial;
  private c4LedMat: StandardMaterial;
  private projSeq = 0;
  private allPoolMeshes: AbstractMesh[] = [];

  // Zero-GC pre-allocated ordnance mesh pools (eliminates runtime CreateBox/instantiate/dispose churn!)
  private ordnancePools: Record<Exclude<ProjectileKind, 'bullet'>, TransformNode[]> = {
    rocket: [],
    tank_shell: [],
    bomb: [],
    grenade: [],
    torpedo: [],
  };

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vfx: VFXSystem,
    private audio: AudioManager
  ) {
    // Pre-allocate all 160 projectile structs once at startup (ZERO per-shot heap allocations!)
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
      });
    }

    this.usTracerMat = new StandardMaterial('tracer_us', this.scene);
    this.usTracerMat.emissiveColor = new Color3(1.0, 0.86, 0.42);
    this.usTracerMat.disableLighting = true;

    this.ruTracerMat = new StandardMaterial('tracer_ru', this.scene);
    this.ruTracerMat.emissiveColor = new Color3(1.0, 0.36, 0.14);
    this.ruTracerMat.disableLighting = true;

    // Pre-allocated Thin-Instanced bullet tracer masters (ZERO CreateBox/dispose GC per shot!)
    this.usTracerMaster = MeshBuilder.CreateBox('us_tracer_thin_master', { width: 0.032, height: 0.032, depth: 1.65 }, this.scene);
    this.usTracerMaster.material = this.usTracerMat;
    this.usTracerMaster.isPickable = false;
    this.usTracerMaster.alwaysSelectAsActiveMesh = true;
    this.usTracerMaster.thinInstanceSetBuffer('matrix', this.usTracerBuf, 16, false);
    this.usTracerMaster.thinInstanceCount = 0;

    this.ruTracerMaster = MeshBuilder.CreateBox('ru_tracer_thin_master', { width: 0.032, height: 0.032, depth: 1.65 }, this.scene);
    this.ruTracerMaster.material = this.ruTracerMat;
    this.ruTracerMaster.isPickable = false;
    this.ruTracerMaster.alwaysSelectAsActiveMesh = true;
    this.ruTracerMaster.thinInstanceSetBuffer('matrix', this.ruTracerBuf, 16, false);
    this.ruTracerMaster.thinInstanceCount = 0;

    this.rocketMat = new StandardMaterial('rocket_glow', this.scene);
    this.rocketMat.emissiveColor = new Color3(1.0, 0.62, 0.18);
    this.rocketMat.disableLighting = true;
    this.rocketMat.backFaceCulling = false;

    this.torpedoWakeMat = new StandardMaterial('torpedo_wake_glow', this.scene);
    this.torpedoWakeMat.emissiveColor = new Color3(0.75, 0.96, 1.0);
    this.torpedoWakeMat.diffuseColor = Color3.Black();
    this.torpedoWakeMat.disableLighting = true;
    this.torpedoWakeMat.backFaceCulling = false;
    this.torpedoWakeMat.alpha = 0.85;

    this.torpedoBodyMat = new PBRMaterial('torpedo_body_pbr', this.scene);
    this.torpedoBodyMat.albedoColor = new Color3(0.14, 0.22, 0.16);
    this.torpedoBodyMat.metallic = 0.55;
    this.torpedoBodyMat.roughness = 0.36;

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

    // Pre-warm ordnance pools (8 rockets, 6 tank shells, 6 torpedoes, 4 jet bombs, 4 frag grenades -> zero runtime GPU churn!)
    for (let i = 0; i < 8; i++) this.releaseOrdnanceMesh('rocket', this.createOrdnanceNode('rocket'));
    for (let i = 0; i < 6; i++) this.releaseOrdnanceMesh('tank_shell', this.createOrdnanceNode('tank_shell'));
    for (let i = 0; i < 6; i++) this.releaseOrdnanceMesh('torpedo', this.createOrdnanceNode('torpedo'));
    for (let i = 0; i < 4; i++) this.releaseOrdnanceMesh('bomb', this.createOrdnanceNode('bomb'));
    for (let i = 0; i < 4; i++) this.releaseOrdnanceMesh('grenade', this.createOrdnanceNode('grenade'));
  }

  /** Returns all pooled ordnance meshes so Game.init() compiles their PBR shaders synchronously before Frame 1! */
  public getPoolMeshes(): AbstractMesh[] {
    return this.allPoolMeshes;
  }

  private createOrdnanceNode(kind: Exclude<ProjectileKind, 'bullet'>): TransformNode {
    const seq = ++this.projSeq;
    if (kind === 'rocket') {
      const pivot = new TransformNode(`pool_rkt_pivot_${seq}`, this.scene);
      // Use cloneMaterials=true (Mesh, not InstancedMesh) + alwaysSelectAsActiveMesh=true so RPG-7 warhead renders from Frame 1!
      const rInst = this.assets.instantiate('weapon_rocket', `pool_rkt_${seq}`, true);
      if (rInst) {
        // weapon_rocket.glb is authored upright (+Y = warhead nose, -Y = rocket motor tail).
        // Normalize along its true longest axis (targetHeight -> 0.96m), then pitch +90 deg around X inside
        // an unscaled pivot so the warhead nose strictly points along local +Z (matching pivot.lookAt()!).
        const rawNorm = this.assets.normalizeTransform(rInst.root, { targetHeight: 0.96, groundAtZero: false });
        if (rawNorm.size.y >= Math.max(rawNorm.size.x, rawNorm.size.z) * 1.15) {
          rInst.root.rotation.set(Math.PI * 0.5, 0, 0);
        } else {
          const rotY = this.assets.detectWeaponForwardRotY(rInst.root);
          this.assets.normalizeTransform(rInst.root, { targetLength: 0.96, rotY, groundAtZero: false });
          rInst.root.rotation.set(0, 0, 0);
        }
        rInst.root.parent = pivot;
        for (const rm of rInst.meshes) {
          rm.isPickable = false;
          rm.alwaysSelectAsActiveMesh = true;
          this.allPoolMeshes.push(rm);
        }

        // Tapered glowing rocket motor exhaust plume seated flush behind the rocket tail nozzle (-Z)
        const plume = MeshBuilder.CreateCylinder(
          `pool_rkt_plume_${seq}`,
          { diameterTop: 0.11, diameterBottom: 0.02, height: 0.64, tessellation: 8 },
          this.scene
        );
        plume.material = this.rocketMat;
        plume.rotation.x = Math.PI * 0.5;
        plume.position.set(0, 0, -0.76);
        plume.parent = pivot;
        plume.isPickable = false;
        plume.alwaysSelectAsActiveMesh = true;
        this.allPoolMeshes.push(plume);
        return pivot;
      }
      const m = MeshBuilder.CreateBox(`pool_ord_${seq}`, { width: 0.14, height: 0.14, depth: 0.95 }, this.scene);
      m.material = this.rocketMat;
      m.parent = pivot;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = true;
      this.allPoolMeshes.push(m);
      return pivot;
    }
    if (kind === 'torpedo') {
      const pivot = new TransformNode(`pool_torp_pivot_${seq}`, this.scene);
      const body = MeshBuilder.CreateCylinder(
        `pool_torp_body_${seq}`,
        { diameterTop: 0.42, diameterBottom: 0.46, height: 3.4, tessellation: 10 },
        this.scene
      );
      body.rotation.x = Math.PI * 0.5;
      body.material = this.torpedoBodyMat;
      body.parent = pivot;
      body.isPickable = false;
      body.alwaysSelectAsActiveMesh = true;
      const wake = MeshBuilder.CreateCylinder(
        `pool_torp_wake_${seq}`,
        { diameterTop: 0.36, diameterBottom: 0.06, height: 4.8, tessellation: 8 },
        this.scene
      );
      wake.rotation.x = Math.PI * 0.5;
      wake.position.set(0, 0, -3.9);
      wake.material = this.torpedoWakeMat;
      wake.parent = pivot;
      wake.isPickable = false;
      wake.alwaysSelectAsActiveMesh = true;
      this.allPoolMeshes.push(body, wake);
      return pivot;
    }
    if (kind === 'tank_shell') {
      const m = MeshBuilder.CreateBox(`pool_shell_${seq}`, { width: 0.18, height: 0.18, depth: 3.2 }, this.scene);
      m.material = this.rocketMat;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = true;
      this.allPoolMeshes.push(m);
      return m;
    }
    if (kind === 'bomb') {
      const pivot = new TransformNode(`pool_bomb_pivot_${seq}`, this.scene);
      const m = MeshBuilder.CreateCylinder(`pool_bomb_${seq}`, { diameter: 0.42, height: 1.65, tessellation: 10 }, this.scene);
      m.material = this.rocketMat;
      m.rotation.x = Math.PI * 0.5;
      m.parent = pivot;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = true;
      this.allPoolMeshes.push(m);
      return pivot;
    }
    const gInst = this.assets.instantiate('weapon_grenade', `pool_frag_${seq}`, true);
    if (gInst) {
      this.assets.normalizeTransform(gInst.root, { targetHeight: 0.22, groundAtZero: false });
      for (const gm of gInst.meshes) {
        gm.isPickable = false;
        gm.alwaysSelectAsActiveMesh = true;
        this.allPoolMeshes.push(gm);
      }
      return gInst.root;
    }
    const m = MeshBuilder.CreateSphere(`pool_frag_${seq}`, { diameter: 0.22, segments: 8 }, this.scene);
    m.material = this.grenadeMat;
    m.isPickable = false;
    m.alwaysSelectAsActiveMesh = true;
    this.allPoolMeshes.push(m);
    return m;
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

  public spawn(spec: ProjectileSpawn): void {
    let slot: ActiveProjectile;
    if (this.activeCount >= MAX_TRACER_INSTANCES) {
      // Recycle slot 0 without shifting array
      slot = this.pool[0];
      this.releaseOrdnanceMesh(slot.kind, slot.mesh);
      slot.mesh = null;
    } else {
      slot = this.pool[this.activeCount++];
    }

    const node: TransformNode | null = spec.kind === 'bullet' ? null : this.acquireOrdnanceMesh(spec.kind);
    this.tmpDir.copyFrom(spec.direction).normalize();
    if (node) {
      node.position.copyFrom(spec.origin);
      this.tmpImpactPt.set(
        spec.origin.x + this.tmpDir.x,
        spec.origin.y + this.tmpDir.y,
        spec.origin.z + this.tmpDir.z
      );
      node.lookAt(this.tmpImpactPt);
    }

    slot.mesh = node;
    slot.pos.copyFrom(spec.origin);
    slot.prevPos.copyFrom(spec.origin);
    slot.vel.set(this.tmpDir.x * spec.speed, this.tmpDir.y * spec.speed, this.tmpDir.z * spec.speed);
    slot.gravity = 9.81 * spec.gravityScale;
    slot.age = 0;
    slot.maxAge = spec.kind === 'grenade' ? 2.4 : spec.kind === 'bullet' ? 2.6 : spec.kind === 'torpedo' ? 11.0 : 6.5;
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
  }

  public throwC4(origin: Vector3, dir: Vector3, ownerId: string, team: Team, vehicles: HitTargetVehicle[]): void {
    const targetPos = origin.add(dir.scale(4.5));
    const groundY = this.terrain.getWalkableHeightAt(targetPos.x, origin.y, targetPos.z).y + 0.12;
    if (targetPos.y < groundY) targetPos.y = groundY;

    // Check if stuck onto a nearby vehicle (classic Battlefield Jihad-Jeep / C4 tank kill!)
    let attachedVehicleId: string | undefined;
    let attachedLocalOffset: Vector3 | undefined;
    for (const v of vehicles) {
      if (!v.alive) continue;
      if (Vector3.Distance(targetPos, v.position) < v.radius + 2.5) {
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
        11.5,
        220,
        2.5,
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
    onShake: (amt: number) => void
  ): void {
    const scale = Math.max(0.9, radius / 8.5);
    this.vfx.spawnExplosion(center, scale);
    this.terrain.addBlastScorch(center.x, center.z, radius * 0.65);

    const distToPlayer = Vector3.Distance(center, playerPos);
    this.audio.playExplosion(distToPlayer, scale);
    if (distToPlayer < 45) {
      onShake(Math.max(0.15, (1 - distToPlayer / 45) * 0.85 * scale));
    }

    // Damage destructible cover, explosive barrels & Comm Tower legs!
    this.destruction.applySplashDamage(center, radius, maxDamage * 1.15);

    // Damage soldiers in blast radius (zero-GC!)
    for (let si = 0; si < soldiers.length; si++) {
      const s = soldiers[si];
      if (!s.alive) continue;
      if (s.team === attackerTeam && !s.isPlayer) continue;
      this.tmpCenter.set(s.position.x, s.position.y + 0.9, s.position.z);
      const d = Vector3.Distance(center, this.tmpCenter);
      if (d <= radius) {
        const dmg = maxDamage * (1 - (d / radius) * 0.72);
        this.tmpHitDir.set(this.tmpCenter.x - center.x, this.tmpCenter.y - center.y, this.tmpCenter.z - center.z).normalize();
        s.onHit(dmg, false, attackerId, weaponName, this.tmpHitDir);
      }
    }

    // Damage vehicles in blast radius
    for (let vi = 0; vi < vehicles.length; vi++) {
      const v = vehicles[vi];
      if (!v.alive) continue;
      if (v.team === attackerTeam) continue;
      const d = Vector3.Distance(center, v.position);
      if (d <= radius + v.radius) {
        const falloff = Math.max(0.3, 1 - d / (radius + v.radius + 1));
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

    for (let i = this.activeCount - 1; i >= 0; i--) {
      const p = this.pool[i];
      p.age += dt;
      p.prevPos.copyFrom(p.pos);
      p.vel.y -= p.gravity * dt;
      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += p.vel.z * dt;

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
        const floor = this.terrain.getWalkableHeightAt(p.pos.x, p.prevPos.y, p.pos.z).y + 0.14;
        if (p.pos.y < floor) {
          p.pos.y = floor;
          p.vel.y = Math.abs(p.vel.y) * 0.42;
          p.vel.x *= 0.65;
          p.vel.z *= 0.65;
        }
        if (p.mesh) {
          p.mesh.position.copyFrom(p.pos);
          p.mesh.rotation.x += dt * 8;
        }
        if (p.age >= p.maxAge) {
          this.applyExplosion(
            p.pos,
            p.splashRadius > 0 ? p.splashRadius : 9.5,
            p.splashDamage > 0 ? p.splashDamage : 135,
            1.1,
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

      if (p.mesh) {
        p.mesh.position.copyFrom(p.pos);
        if (p.vel.lengthSquared() > 0.1) {
          this.tmpDir.set(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z);
          p.mesh.lookAt(this.tmpDir);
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
      // Guarantees bullets/shells/rockets NEVER penetrate solid walls, boulders, trees, barriers, or tanks into soldiers behind cover!
      type HitCategory = 'none' | 'static' | 'destructible' | 'terrain' | 'vehicle' | 'soldier';
      let bestCat: HitCategory = 'none';
      let bestT = 2.0;
      let bestItemIdx = -1;
      let bestVehIdx = -1;
      let bestSoldierIdx = -1;
      let bestHeadshot = false;

      // A. Static Buildings, Hangars, Bridge Parapets/Piers, Boulders & Trees (skip destructibles tested in Step B)
      const tStatic = this.destruction.raycastColliders(p.prevPos, p.pos, true, true);
      if (tStatic >= 0 && tStatic < bestT) {
        bestT = tStatic;
        bestCat = 'static';
      }

      // B. Destructible Walls, Concrete Barriers, Wooden Crates, Explosive Barrels & Comm Tower Legs
      const items = this.destruction.items;
      const segDx = p.pos.x - p.prevPos.x;
      const segDy = p.pos.y - p.prevPos.y;
      const segDz = p.pos.z - p.prevPos.z;
      const segLenSq = segDx * segDx + segDy * segDy + segDz * segDz || 1e-6;

      for (let ii = 0; ii < items.length; ii++) {
        const item = items[ii];
        if (item.destroyed) continue;
        if (item.collider && item.collider.active) {
          const tCol = this.destruction.raycastSingleCollider(p.prevPos, p.pos, item.collider);
          if (tCol >= 0 && tCol < bestT) {
            bestT = tCol;
            bestCat = 'destructible';
            bestItemIdx = ii;
          }
        } else {
          const minBY = item.position.y - 0.72;
          const maxBY = item.position.y + 0.72;
          if ((p.prevPos.y < minBY && p.pos.y < minBY) || (p.prevPos.y > maxBY && p.pos.y > maxBY)) continue;
          if (this.pointToSegmentDist(item.position, p.prevPos, p.pos) <= item.radius) {
            const tProj = Math.max(
              0,
              Math.min(
                1,
                ((item.position.x - p.prevPos.x) * segDx +
                  (item.position.y - p.prevPos.y) * segDy +
                  (item.position.z - p.prevPos.z) * segDz) /
                  segLenSq
              )
            );
            if (tProj < bestT) {
              bestT = tProj;
              bestCat = 'destructible';
              bestItemIdx = ii;
            }
          }
        }
      }

      // C. Terrain / Seabed / Bridge Surface Impact (exact linear entry interpolation!)
      const groundY =
        p.kind === 'torpedo'
          ? this.terrain.getGroundHeightOnly(p.pos.x, p.pos.z)
          : this.terrain.getWalkableHeightAt(p.pos.x, p.prevPos.y, p.pos.z).y;
      if (p.pos.y <= groundY) {
        const prevClear = p.prevPos.y - groundY;
        const currPen = groundY - p.pos.y;
        const tGround = prevClear > 0 ? Math.max(0, Math.min(1, prevClear / (prevClear + currPen))) : 0;
        if (tGround < bestT) {
          bestT = tGround;
          bestCat = 'terrain';
        }
      }

      // D. Oriented Vehicle Hull Hitbox (exact local OBB slab test -> returns exact parametric tVeh!)
      for (let vi = 0; vi < vehicles.length; vi++) {
        const v = vehicles[vi];
        if (!v.alive || (v.team !== null && v.team === p.team)) continue;
        const tVeh = this.segmentIntersectsVehicleOBB(p.prevPos, p.pos, v);
        if (tVeh >= 0 && tVeh < bestT) {
          bestT = tVeh;
          bestCat = 'vehicle';
          bestVehIdx = vi;
        }
      }

      // E. True Vertical-Capsule Soldier Body + Precision Head-Sphere Hitbox along CLAMPED [prevPos -> earliestCoverPt]!
      const clampT = bestCat !== 'none' ? bestT : 1.0;
      Vector3.LerpToRef(p.prevPos, p.pos, clampT, this.tmpClosest);
      for (let si = 0; si < soldiers.length; si++) {
        const s = soldiers[si];
        if (!s.alive || s.id === p.ownerId || s.team === p.team) continue;
        this.tmpHead.set(s.position.x, s.position.y + s.height - 0.16, s.position.z);
        const distHead = this.pointToSegmentDist(this.tmpHead, p.prevPos, this.tmpClosest);
        const isHeadshot = distHead <= 0.21;
        const distBody = isHeadshot
          ? distHead
          : this.segmentToVerticalSegmentDist(
              p.prevPos,
              this.tmpClosest,
              s.position.x,
              s.position.y + 0.18,
              s.position.y + s.height - 0.22,
              s.position.z
            );
        if (isHeadshot || distBody <= 0.35) {
          const hitY = isHeadshot ? s.position.y + s.height - 0.16 : s.position.y + s.height * 0.55;
          const tSol = Math.max(
            0,
            Math.min(
              1,
              ((s.position.x - p.prevPos.x) * segDx + (hitY - p.prevPos.y) * segDy + (s.position.z - p.prevPos.z) * segDz) /
                segLenSq
            )
          );
          if (tSol < bestT) {
            bestT = tSol;
            bestCat = 'soldier';
            bestSoldierIdx = si;
            bestHeadshot = isHeadshot;
          }
        }
      }

      // Resolve ONLY the single earliest parametric hit!
      let hit = false;
      if (bestCat !== 'none') {
        hit = true;
        Vector3.LerpToRef(p.prevPos, p.pos, Math.min(1, bestT), this.tmpImpactPt);
        p.pos.copyFrom(this.tmpImpactPt);
        this.tmpHitDir.copyFrom(p.vel).normalize();
        this.tmpNegDir.set(-this.tmpHitDir.x, -this.tmpHitDir.y, -this.tmpHitDir.z);

        if (bestCat === 'soldier' && bestSoldierIdx >= 0) {
          const s = soldiers[bestSoldierIdx];
          const dmg = p.damage * (bestHeadshot ? p.headshotMult : 1.0);
          this.tmpCenter.set(
            s.position.x,
            bestHeadshot ? s.position.y + s.height - 0.16 : s.position.y + s.height * 0.55,
            s.position.z
          );
          s.onHit(dmg, bestHeadshot, p.ownerId, p.weaponName, this.tmpHitDir);
          this.vfx.spawnImpact(this.tmpCenter, this.tmpNegDir, 'blood');
        } else if (bestCat === 'vehicle' && bestVehIdx >= 0) {
          const v = vehicles[bestVehIdx];
          const isRear = Vector3.Dot(this.tmpHitDir, v.forward) > 0.45;
          const dmg = p.damage * p.vehicleDamageMult * (isRear ? 1.55 : 1.0);
          v.onHit(dmg, p.ownerId, p.weaponName, p.pos, isRear);
          this.vfx.spawnImpact(p.pos, this.tmpNegDir, 'metal');
        } else if (bestCat === 'destructible' && bestItemIdx >= 0) {
          const item = items[bestItemIdx];
          this.destruction.applyDamage(
            item.id,
            p.damage * (p.kind === 'bullet' ? 0.95 : 2.2),
            this.tmpImpactPt,
            this.tmpHitDir
          );
        } else if (bestCat === 'static') {
          this.vfx.spawnImpact(this.tmpImpactPt, this.tmpNegDir, 'concrete');
        } else if (bestCat === 'terrain') {
          p.pos.y = groundY;
          if (p.kind === 'bullet') {
            this.vfx.spawnImpact(p.pos, Vector3.UpReadOnly as Vector3, 'dirt');
          }
        }
      }

      if (hit || p.age >= p.maxAge) {
        if (hit && p.splashRadius > 0) {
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
            onShake
          );
        }
        this.despawnAt(i);
        continue;
      }

      // Zero-GC Hardware Thin-Instanced Bullet Tracer Matrix Population (visible from > 1.5m out!)
      if (!p.mesh && p.vel.lengthSquared() > 0.25) {
        const camPos = this.scene.activeCamera?.globalPosition;
        if (!camPos || Vector3.DistanceSquared(p.pos, camPos) > 2.25) {
          this.tmpDir.copyFrom(p.vel).normalize();
          const refUp = Math.abs(this.tmpDir.y) > 0.992 ? Vector3.RightReadOnly : Vector3.UpReadOnly;
          Quaternion.FromLookDirectionLHToRef(this.tmpDir, refUp, this.tmpQuat);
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

  /** Exact zero-GC 3D OBB slab test against a vehicle's real hull dimensions & yaw */
  private segmentIntersectsVehicleOBB(a: Vector3, b: Vector3, v: HitTargetVehicle): number {
    const hw = v.halfWidth ?? v.radius * 0.58;
    const hl = v.halfLength ?? v.radius * 0.96;
    const minY = v.position.y - 0.1;
    const maxY = v.position.y + v.height + 0.15;
    if ((a.y < minY && b.y < minY) || (a.y > maxY && b.y > maxY)) return -1;

    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const adx = a.x - v.position.x;
    const adz = a.z - v.position.z;
    const lax = adx * cosY - adz * sinY;
    const laz = adx * sinY + adz * cosY;

    const bdx = b.x - v.position.x;
    const bdz = b.z - v.position.z;
    const lbx = bdx * cosY - bdz * sinY;
    const lbz = bdx * sinY + bdz * cosY;

    let tMin = 0;
    let tMax = 1;
    const dx = lbx - lax;
    if (Math.abs(dx) < 1e-6) {
      if (lax < -hw || lax > hw) return -1;
    } else {
      let t1 = (-hw - lax) / dx;
      let t2 = (hw - lax) / dx;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }
    const dy = b.y - a.y;
    if (Math.abs(dy) < 1e-6) {
      if (a.y < minY || a.y > maxY) return -1;
    } else {
      let t1 = (minY - a.y) / dy;
      let t2 = (maxY - a.y) / dy;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }
    const dz = lbz - laz;
    if (Math.abs(dz) < 1e-6) {
      if (laz < -hl || laz > hl) return -1;
    } else {
      let t1 = (-hl - laz) / dz;
      let t2 = (hl - laz) / dz;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }
    return tMin;
  }

  /** Zero-GC exact distance between 3D segment [a, b] and a vertical segment [(sx, sy0, sz), (sx, sy1, sz)] */
  private segmentToVerticalSegmentDist(
    a: Vector3,
    b: Vector3,
    sx: number,
    sy0: number,
    sy1: number,
    sz: number
  ): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const hLenSq = dx * dx + dz * dz;
    let t = 0;
    if (hLenSq > 1e-7) {
      t = ((sx - a.x) * dx + (sz - a.z) * dz) / hLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const pz = a.z + dz * t;
    const cy = py < sy0 ? sy0 : py > sy1 ? sy1 : py;
    // Also check if segment crosses sy0 or sy1 closer than horizontal closest t
    let bestSq = (px - sx) * (px - sx) + (py - cy) * (py - cy) + (pz - sz) * (pz - sz);
    if (Math.abs(dy) > 1e-6) {
      const t0 = (sy0 - a.y) / dy;
      if (t0 >= 0 && t0 <= 1) {
        const qx = a.x + dx * t0 - sx;
        const qz = a.z + dz * t0 - sz;
        const dSq = qx * qx + qz * qz;
        if (dSq < bestSq) bestSq = dSq;
      }
      const t1 = (sy1 - a.y) / dy;
      if (t1 >= 0 && t1 <= 1) {
        const qx = a.x + dx * t1 - sx;
        const qz = a.z + dz * t1 - sz;
        const dSq = qx * qx + qz * qz;
        if (dSq < bestSq) bestSq = dSq;
      }
    }
    return Math.sqrt(bestSq);
  }

  /** Clears all in-flight projectiles, tracers, and planted C4 packs cleanly on match reset. */
  public reset(): void {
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
