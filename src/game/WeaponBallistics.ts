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
} from '@babylonjs/core';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import { Team } from './Config';
import { DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';

export type ProjectileKind = 'bullet' | 'rocket' | 'tank_shell' | 'grenade' | 'bomb';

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
  radius: number;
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
  attachedOffset?: Vector3;
  ownerId: string;
  team: Team;
}

const MAX_TRACER_INSTANCES = 160;

/**
 * True Ballistic Projectile Engine:
 * - Zero-GC Fixed Pre-Allocated Projectile Pool (ZERO new Vector3 / object allocation / splice() per bullet!)
 * - Hardware Thin-Instanced Bullet Tracers (ALL 160 US/RU bullets rendered in 2 GPU draw calls!)
 * - Swept-segment bullet drop, real GLB RPG-7 rockets & M67 frag grenades, 120mm tank shells,
 *   sticky remote-detonated C4 charges, F-15 airstrike bombs, headshot hitboxes, directional tank armor,
 *   and supersonic near-miss cracks!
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

  private rocketMat: StandardMaterial;
  private grenadeMat: PBRMaterial;
  private c4Mat: PBRMaterial;
  private c4LedMat: StandardMaterial;
  private projSeq = 0;

  // Zero-GC pre-allocated ordnance mesh pools (eliminates runtime CreateBox/instantiate/dispose churn!)
  private ordnancePools: Record<Exclude<ProjectileKind, 'bullet'>, TransformNode[]> = {
    rocket: [],
    tank_shell: [],
    bomb: [],
    grenade: [],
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

    // Pre-warm ordnance pools (8 rockets, 6 tank shells, 4 jet bombs, 4 frag grenades -> zero runtime GPU churn!)
    for (let i = 0; i < 8; i++) this.releaseOrdnanceMesh('rocket', this.createOrdnanceNode('rocket'));
    for (let i = 0; i < 6; i++) this.releaseOrdnanceMesh('tank_shell', this.createOrdnanceNode('tank_shell'));
    for (let i = 0; i < 4; i++) this.releaseOrdnanceMesh('bomb', this.createOrdnanceNode('bomb'));
    for (let i = 0; i < 4; i++) this.releaseOrdnanceMesh('grenade', this.createOrdnanceNode('grenade'));
  }

  private createOrdnanceNode(kind: Exclude<ProjectileKind, 'bullet'>): TransformNode {
    const seq = ++this.projSeq;
    if (kind === 'rocket') {
      const rInst = this.assets.instantiate('weapon_rocket', `pool_rkt_${seq}`, false);
      if (rInst) {
        const rotY = this.assets.detectWeaponForwardRotY(rInst.root);
        this.assets.normalizeTransform(rInst.root, { targetLength: 0.92, rotY, groundAtZero: false });
        for (const rm of rInst.meshes) rm.isPickable = false;
        const plume = MeshBuilder.CreateBox(`pool_rkt_plume_${seq}`, { width: 0.14, height: 0.14, depth: 0.85 }, this.scene);
        plume.material = this.rocketMat;
        plume.position.set(0, 0, -0.78);
        plume.parent = rInst.root;
        plume.isPickable = false;
        return rInst.root;
      }
      const m = MeshBuilder.CreateBox(`pool_ord_${seq}`, { width: 0.18, height: 0.18, depth: 1.6 }, this.scene);
      m.material = this.rocketMat;
      m.isPickable = false;
      return m;
    }
    if (kind === 'tank_shell') {
      const m = MeshBuilder.CreateBox(`pool_shell_${seq}`, { width: 0.18, height: 0.18, depth: 3.2 }, this.scene);
      m.material = this.rocketMat;
      m.isPickable = false;
      return m;
    }
    if (kind === 'bomb') {
      const m = MeshBuilder.CreateCylinder(`pool_bomb_${seq}`, { diameter: 0.45, height: 1.8, tessellation: 8 }, this.scene);
      m.material = this.rocketMat;
      m.isPickable = false;
      return m;
    }
    const gInst = this.assets.instantiate('weapon_grenade', `pool_frag_${seq}`, false);
    if (gInst) {
      this.assets.normalizeTransform(gInst.root, { targetHeight: 0.22, groundAtZero: false });
      for (const gm of gInst.meshes) gm.isPickable = false;
      return gInst.root;
    }
    const m = MeshBuilder.CreateSphere(`pool_frag_${seq}`, { diameter: 0.22, segments: 8 }, this.scene);
    m.material = this.grenadeMat;
    m.isPickable = false;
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
    slot.maxAge = spec.kind === 'grenade' ? 2.4 : spec.kind === 'bullet' ? 2.6 : 5.5;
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
    const groundY = this.terrain.getHeightAt(targetPos.x, targetPos.z) + 0.12;
    if (targetPos.y < groundY) targetPos.y = groundY;

    // Check if stuck onto a nearby vehicle (classic Battlefield Jihad-Jeep / C4 tank kill!)
    let attachedVehicleId: string | undefined;
    let attachedOffset: Vector3 | undefined;
    for (const v of vehicles) {
      if (!v.alive) continue;
      if (Vector3.Distance(targetPos, v.position) < v.radius + 2.5) {
        attachedVehicleId = v.id;
        attachedOffset = targetPos.subtract(v.position);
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
      attachedOffset,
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
    // Keep stuck C4 packs attached to moving vehicles
    for (let ci = 0; ci < this.c4Packs.length; ci++) {
      const pack = this.c4Packs[ci];
      if (pack.attachedVehicleId && pack.attachedOffset) {
        for (let vi = 0; vi < vehicles.length; vi++) {
          const veh = vehicles[vi];
          if (veh.id === pack.attachedVehicleId && veh.alive) {
            pack.pos.copyFrom(veh.position).addInPlace(pack.attachedOffset);
            pack.mesh.position.copyFrom(pack.pos);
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
        // Bouncing frag grenade physics!
        const floor = this.terrain.getHeightAt(p.pos.x, p.pos.z) + 0.14;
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

      if (p.mesh) {
        p.mesh.position.copyFrom(p.pos);
        if (p.vel.lengthSquared() > 0.1) {
          this.tmpDir.set(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z);
          p.mesh.lookAt(this.tmpDir);
        }
      }

      // Supersonic bullet near-miss crack & suppression against the player!
      if (!p.snappedPlayer && !p.isPlayerOwned && p.team === 'RU') {
        const dPlayer = this.pointToSegmentDist(this.tmpPlayerEye, p.prevPos, p.pos);
        if (dPlayer < 3.4) {
          p.snappedPlayer = true;
          this.audio.playBulletSnap((Math.random() - 0.5) * 1.4);
          onPlayerSuppressed(0.32);
        }
      }

      let hit = false;

      // 1. Check soldier cylinder + headshot hitboxes along swept segment (zero-GC!)
      for (let si = 0; si < soldiers.length; si++) {
        const s = soldiers[si];
        if (!s.alive || s.id === p.ownerId || s.team === p.team) continue;
        this.tmpCenter.set(s.position.x, s.position.y + s.height * 0.5, s.position.z);
        const distBody = this.pointToSegmentDist(this.tmpCenter, p.prevPos, p.pos);
        if (distBody <= s.radius + 0.35) {
          this.tmpHead.set(s.position.x, s.position.y + s.height - 0.16, s.position.z);
          const distHead = this.pointToSegmentDist(this.tmpHead, p.prevPos, p.pos);
          const isHeadshot = distHead <= 0.23;
          const dmg = p.damage * (isHeadshot ? p.headshotMult : 1.0);
          this.tmpHitDir.copyFrom(p.vel).normalize();
          this.tmpNegDir.set(-this.tmpHitDir.x, -this.tmpHitDir.y, -this.tmpHitDir.z);
          s.onHit(dmg, isHeadshot, p.ownerId, p.weaponName, this.tmpHitDir);
          this.vfx.spawnImpact(this.tmpCenter, this.tmpNegDir, 'blood');
          hit = true;
          break;
        }
      }

      // 2. Check Vehicle hitboxes (with authentic Battlefield rear-armor critical damage!)
      if (!hit) {
        for (let vi = 0; vi < vehicles.length; vi++) {
          const v = vehicles[vi];
          if (!v.alive || (v.team !== null && v.team === p.team)) continue;
          this.tmpCenter.set(v.position.x, v.position.y + v.height * 0.45, v.position.z);
          if (this.pointToSegmentDist(this.tmpCenter, p.prevPos, p.pos) <= v.radius) {
            this.tmpHitDir.copyFrom(p.vel).normalize();
            this.tmpNegDir.set(-this.tmpHitDir.x, -this.tmpHitDir.y, -this.tmpHitDir.z);
            const isRear = Vector3.Dot(this.tmpHitDir, v.forward) > 0.45;
            const dmg = p.damage * p.vehicleDamageMult * (isRear ? 1.55 : 1.0);
            v.onHit(dmg, p.ownerId, p.weaponName, p.pos, isRear);
            this.vfx.spawnImpact(p.pos, this.tmpNegDir, 'metal');
            hit = true;
            break;
          }
        }
      }

      // 3. Check Destructible walls, explosive barrels & Comm Tower legs!
      if (!hit) {
        const items = this.destruction.items;
        for (let ii = 0; ii < items.length; ii++) {
          const item = items[ii];
          if (item.destroyed) continue;
          if (this.pointToSegmentDist(item.position, p.prevPos, p.pos) <= item.radius) {
            this.destruction.applyDamage(item.id, p.damage * (p.kind === 'bullet' ? 0.85 : 2.2), p.pos);
            hit = true;
            break;
          }
        }
      }

      // 4. Swept Segment-vs-AABB Check against Static Building & Destructible Wall Colliders (zero sniper tunneling!)
      if (!hit) {
        const cols = this.destruction.colliders;
        for (let ci = 0; ci < cols.length; ci++) {
          const col = cols[ci];
          if (!col.active) continue;
          const tHit = this.segmentIntersectsAABB(p.prevPos, p.pos, col);
          if (tHit >= 0) {
            Vector3.LerpToRef(p.prevPos, p.pos, tHit, this.tmpImpactPt);
            p.pos.copyFrom(this.tmpImpactPt);
            this.tmpHitDir.copyFrom(p.vel).normalize();
            this.tmpNegDir.set(-this.tmpHitDir.x, -this.tmpHitDir.y, -this.tmpHitDir.z);
            this.vfx.spawnImpact(this.tmpImpactPt, this.tmpNegDir, 'concrete');
            hit = true;
            break;
          }
        }
      }

      // 5. Check Terrain / Bridge impact
      if (!hit) {
        const groundY = this.terrain.getHeightAt(p.pos.x, p.pos.z);
        if (p.pos.y <= groundY) {
          p.pos.y = groundY;
          if (p.kind === 'bullet') {
            this.vfx.spawnImpact(p.pos, Vector3.UpReadOnly as Vector3, 'dirt');
          }
          hit = true;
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

      // Zero-GC Hardware Thin-Instanced Bullet Tracer Matrix Population!
      if (!p.mesh && p.vel.lengthSquared() > 0.25) {
        const camPos = this.scene.activeCamera?.globalPosition;
        if (!camPos || Vector3.DistanceSquared(p.pos, camPos) > 20.25) {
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

  private segmentIntersectsAABB(
    a: Vector3,
    b: Vector3,
    col: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }
  ): number {
    let tMin = 0;
    let tMax = 1;
    const dx = b.x - a.x;
    if (Math.abs(dx) < 1e-6) {
      if (a.x < col.minX || a.x > col.maxX) return -1;
    } else {
      let t1 = (col.minX - a.x) / dx;
      let t2 = (col.maxX - a.x) / dx;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }
    const dy = b.y - a.y;
    if (Math.abs(dy) < 1e-6) {
      if (a.y < col.minY || a.y > col.maxY) return -1;
    } else {
      let t1 = (col.minY - a.y) / dy;
      let t2 = (col.maxY - a.y) / dy;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }
    const dz = b.z - a.z;
    if (Math.abs(dz) < 1e-6) {
      if (a.z < col.minZ || a.z > col.maxZ) return -1;
    } else {
      let t1 = (col.minZ - a.z) / dz;
      let t2 = (col.maxZ - a.z) / dz;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return -1;
    }
    return tMin;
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
