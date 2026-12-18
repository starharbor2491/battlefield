import {
  AnimationGroup,
  Color3,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Quaternion,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from './babylon';
import { AssetManager } from './AssetManager';
import { CombatantStats, isAirVehicle, Team, WEAPONS, wrapAnglePi } from './Config';
import { P2PFireMsg, P2PStateMsg } from './P2PManager';
import { VehicleInstance, VehicleSystem } from './VehicleSystem';
import { HitTargetSoldier, SoldierHitZone, WeaponBallistics } from './WeaponBallistics';
import { AudioManager } from './AudioManager';

/**
 * Live 3D Networked Rival for 1v1 Peer-to-Peer Duels:
 * - Real rigged Mixamo Soldier.glb with faction camo & glowing tactical visor (US Cyan / RU Crimson)
 * - Smooth 60-240 FPS kinematic interpolation + capped dead-reckoning between 30Hz WebRTC snapshots
 * - Full 7-zone compound HitTargetSoldier wired into WeaponBallistics (rifles, launchers, armor, aircraft, naval, C4!)
 * - Seamless vehicle synchronization across all 7 vehicle classes (Tank, Jeep, Heli, Jet, Boat, Warship, Submarine)
 */
export class RemotePlayer {
  public readonly id = 'remote_peer';
  public stats: CombatantStats = {
    id: 'remote_peer',
    name: 'RIVAL',
    team: 'RU',
    classId: 'assault',
    isPlayer: false,
    kills: 0,
    deaths: 0,
    captures: 0,
    score: 0,
    alive: false,
  };

  public position = new Vector3(0, -100, 0);
  public targetPos = new Vector3(0, -100, 0);
  public velocity = new Vector3();
  public yaw = 0;
  public targetYaw = 0;
  public pitch = 0;
  public hp = 100;
  public readonly maxHp = 100;
  public alive = false;
  public isCrouching = false;
  public isSwimming = false;
  public isParachuting = false;
  public weaponId = 'm416';
  public vehicle: VehicleInstance | null = null;
  public active = false;

  private root: TransformNode;
  private bodyMat: PBRMaterial;
  private visorMat: StandardMaterial;
  private bodyMeshes: Mesh[] = [];
  private visorMeshes: Mesh[] = [];
  private muzzleMesh: Mesh;
  private chuteRoot: TransformNode;
  private idleAnim: AnimationGroup | null = null;
  private walkAnim: AnimationGroup | null = null;
  private runAnim: AnimationGroup | null = null;
  private currentAnim: 'idle' | 'walk' | 'run' = 'idle';
  private muzzleTimer = 0;
  private stridePhase = 0;
  private timeSincePacket = 0;
  private hasReceivedFirstState = false;

  // Target vehicle kinematics from peer snapshots
  private targetVehYaw = 0;
  private targetVehPitch = 0;
  private targetVehRoll = 0;
  private targetTurYaw = 0;
  private targetTurPitch = 0;
  private targetSubDepth = 0;
  private targetThr = 0;

  private hitTarget: HitTargetSoldier;
  private onDamagedByLocalCb?: (
    damage: number,
    headshot: boolean,
    weaponName: string,
    hitDir: Vector3,
    hitZone?: SoldierHitZone
  ) => void;

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private vehicles: VehicleSystem,
    private ballistics: WeaponBallistics,
    private audio: AudioManager
  ) {
    this.root = new TransformNode('remote_peer_root', this.scene);
    this.root.position.set(0, -100, 0);

    this.bodyMat = new PBRMaterial('remote_peer_body_pbr', this.scene);
    this.bodyMat.metallic = 0.04;
    this.bodyMat.roughness = 0.92;
    this.bodyMat.albedoColor = new Color3(0.42, 0.30, 0.28);
    this.bodyMat.maxSimultaneousLights = 2;

    this.visorMat = new StandardMaterial('remote_peer_visor_mat', this.scene);
    this.visorMat.emissiveColor = new Color3(0.18, 0.08, 0.06);
    this.visorMat.diffuseColor = Color3.Black();
    this.visorMat.disableLighting = true;

    const inst = this.assets.instantiate('soldier_us', 'remote_peer_soldier', false, true);
    if (inst) {
      inst.root.parent = this.root;
      this.assets.normalizeTransform(inst.root, { targetHeight: 1.84, rotY: Math.PI, groundAtZero: true });
      for (const m of inst.meshes) {
        m.isPickable = false;
        m.receiveShadows = true;
        m.alwaysSelectAsActiveMesh = false;
        if (m instanceof Mesh && m.getTotalVertices() > 0) {
          if (m.name.toLowerCase().includes('visor')) {
            this.visorMeshes.push(m);
            m.material = this.visorMat;
          } else {
            this.bodyMeshes.push(m);
            m.material = this.bodyMat;
          }
        }
      }
      for (const ag of inst.animationGroups) {
        ag.stop();
        const ln = ag.name.toLowerCase();
        if (ln.includes('idle')) this.idleAnim = ag;
        else if (ln.includes('walk')) this.walkAnim = ag;
        else if (ln.includes('run')) this.runAnim = ag;
      }
    } else {
      const cap = MeshBuilder.CreateCapsule('remote_peer_fallback', { radius: 0.34, height: 1.8 }, this.scene);
      cap.position.y = 0.9;
      cap.parent = this.root;
      cap.material = this.bodyMat;
      this.bodyMeshes.push(cap);
    }

    // Equip detailed 3P combat rifle (zero extra draw calls via shared AISystem gun master!)
    const sharedGunMaster = this.scene.getMeshByName('bot_gun_master_weapon_ar');
    if (sharedGunMaster instanceof Mesh) {
      const gunInst = sharedGunMaster.createInstance('remote_peer_rifle');
      gunInst.parent = this.root;
      gunInst.position.set(0.16, 1.28, 0.28);
      gunInst.rotation.set(-0.04, -0.04, 0);
      gunInst.isPickable = false;
      gunInst.alwaysSelectAsActiveMesh = false;
    } else {
      const gunMat = new PBRMaterial('remote_peer_gun_pbr', this.scene);
      gunMat.albedoColor = new Color3(0.16, 0.17, 0.19);
      gunMat.metallic = 0.55;
      gunMat.roughness = 0.45;
      const rifle = MeshBuilder.CreateBox('remote_peer_rifle', { width: 0.08, height: 0.12, depth: 0.72 }, this.scene);
      rifle.position.set(0.18, 1.28, 0.34);
      rifle.material = gunMat;
      rifle.parent = this.root;
      rifle.isPickable = false;
    }

    const mfMat = new StandardMaterial('remote_peer_mf_mat', this.scene);
    mfMat.emissiveColor = new Color3(2.4, 1.65, 0.55);
    mfMat.diffuseColor = Color3.Black();
    mfMat.disableLighting = true;
    mfMat.backFaceCulling = false;
    const mfA = MeshBuilder.CreatePlane('remote_peer_mf_a', { width: 0.42, height: 0.14 }, this.scene);
    const mfB = MeshBuilder.CreatePlane('remote_peer_mf_b', { width: 0.14, height: 0.42 }, this.scene);
    const mfC = MeshBuilder.CreatePlane('remote_peer_mf_c', { width: 0.34, height: 0.11 }, this.scene);
    mfC.rotation.z = Math.PI * 0.25;
    const mfD = MeshBuilder.CreatePlane('remote_peer_mf_d', { width: 0.34, height: 0.11 }, this.scene);
    mfD.rotation.z = -Math.PI * 0.25;
    const mfMerged = Mesh.MergeMeshes([mfA, mfB, mfC, mfD], true, true, undefined, false, false)!;
    mfMerged.name = 'remote_peer_muzzle';
    mfMerged.position.set(0.16, 1.31, 0.84);
    mfMerged.material = mfMat;
    mfMerged.parent = this.root;
    mfMerged.isPickable = false;
    mfMerged.setEnabled(false);
    this.muzzleMesh = mfMerged;

    // Parachute canopy displayed while remote player glides down
    this.chuteRoot = new TransformNode('remote_peer_chute', this.scene);
    this.chuteRoot.parent = this.root;
    this.chuteRoot.position.set(0, 3.8, 0);
    const chuteMat = new PBRMaterial('remote_peer_chute_pbr', this.scene);
    chuteMat.albedoColor = new Color3(0.32, 0.38, 0.30);
    chuteMat.roughness = 0.9;
    chuteMat.metallic = 0.0;
    chuteMat.backFaceCulling = false;
    const canopy = MeshBuilder.CreateSphere(
      'remote_peer_canopy',
      { diameterX: 4.8, diameterY: 2.2, diameterZ: 2.8, slice: 0.5, segments: 10 },
      this.scene
    );
    canopy.material = chuteMat;
    canopy.parent = this.chuteRoot;
    canopy.isPickable = false;
    this.chuteRoot.setEnabled(false);

    this.root.setEnabled(false);

    this.hitTarget = {
      id: this.id,
      team: this.stats.team,
      position: this.position,
      yaw: 0,
      isCrouching: false,
      stridePhase: 0,
      radius: 0.46,
      height: 1.82,
      alive: false,
      isPlayer: false,
      onHit: (damage, headshot, attackerId, weaponName, hitDir, hitZone) => {
        if (!this.active || !this.alive) return;
        if (attackerId !== 'player') return;
        this.onDamagedByLocalCb?.(damage, headshot, weaponName, hitDir, hitZone);
      },
    };
  }

  /** Returns the 3D soldier body meshes for Game's dynamic shadow caster list. */
  public getShadowMeshes(): Mesh[] {
    return this.bodyMeshes;
  }

  public setTeam(team: Team, name?: string): void {
    this.stats.team = team;
    this.stats.name = name ?? (team === 'US' ? 'RIVAL [US]' : 'RIVAL [RU]');
    this.hitTarget.team = team;
    const sharedBody = this.scene.getMaterialByName(team === 'US' ? 'bot_us_body_shared' : 'bot_ru_body_shared');
    const sharedVisor = this.scene.getMaterialByName(team === 'US' ? 'bot_us_visor_shared' : 'bot_ru_visor_shared');
    if (team === 'US') {
      this.bodyMat.albedoColor.set(0.34, 0.44, 0.50);
      this.visorMat.emissiveColor.set(0.18, 0.85, 1.30);
    } else {
      this.bodyMat.albedoColor.set(0.42, 0.28, 0.26);
      this.visorMat.emissiveColor.set(1.30, 0.26, 0.16);
    }
    for (const m of this.bodyMeshes) {
      m.material = sharedBody ?? this.bodyMat;
    }
    for (const m of this.visorMeshes) {
      m.material = sharedVisor ?? this.visorMat;
    }
  }

  public setActive(enabled: boolean): void {
    this.active = enabled;
    if (!enabled) {
      this.releaseVehicle();
      this.alive = false;
      this.stats.alive = false;
      this.hasReceivedFirstState = false;
      this.root.setEnabled(false);
      this.chuteRoot.setEnabled(false);
      this.idleAnim?.stop();
      this.walkAnim?.stop();
      this.runAnim?.stop();
    }
  }

  public resetScores(): void {
    this.stats.kills = 0;
    this.stats.deaths = 0;
    this.stats.score = 0;
    this.stats.captures = 0;
    this.alive = false;
    this.stats.alive = false;
    this.hp = this.maxHp;
    this.hasReceivedFirstState = false;
    this.releaseVehicle();
    this.root.setEnabled(false);
  }

  private releaseVehicle(): void {
    if (this.vehicle) {
      if (this.vehicle.driverId === this.id) {
        this.vehicle.driverId = null;
      }
      this.vehicle = null;
    }
  }

  public applyState(msg: P2PStateMsg): void {
    if (!this.active) return;
    this.timeSincePacket = 0;
    this.hp = msg.hp;
    this.alive = msg.alive;
    this.stats.alive = msg.alive;
    this.isCrouching = msg.crouch;
    this.isSwimming = msg.swim;
    this.isParachuting = msg.chute;
    this.weaponId = msg.wpn || 'm416';
    this.pitch = msg.pitch;
    this.velocity.set(msg.vx, msg.vy, msg.vz);
    this.targetPos.set(msg.x, msg.y, msg.z);
    this.targetYaw = msg.yaw;

    if (!this.hasReceivedFirstState || Vector3.DistanceSquared(this.position, this.targetPos) > 45 * 45) {
      this.position.copyFrom(this.targetPos);
      this.yaw = this.targetYaw;
      this.hasReceivedFirstState = true;
    }

    // Sync vehicle occupancy cleanly across all 7 vehicle classes!
    if (msg.alive && msg.vehId) {
      if (!this.vehicle || this.vehicle.id !== msg.vehId) {
        this.releaseVehicle();
        const found = this.vehicles.vehicles.find((v) => v.id === msg.vehId && v.alive);
        if (found) {
          this.vehicle = found;
          found.driverId = this.id;
          found.team = this.stats.team;
        }
      }
      if (this.vehicle) {
        this.targetVehYaw = msg.vehYaw;
        this.targetVehPitch = msg.vehPitch;
        this.targetVehRoll = msg.vehRoll;
        this.targetTurYaw = msg.turYaw;
        this.targetTurPitch = msg.turPitch;
        this.targetSubDepth = msg.subDepth;
        this.targetThr = msg.thr;
      }
    } else {
      this.releaseVehicle();
    }
  }

  /** Renders visible incoming tracers, rockets, shells & muzzle flashes fired by the rival over WebRTC! */
  public applyRemoteFire(msg: P2PFireMsg, localPlayerPos: Vector3): void {
    if (!this.active || !this.alive) return;
    this.muzzleTimer = 0.08;
    const origin = new Vector3(msg.ox, msg.oy, msg.oz);
    const dir = new Vector3(msg.dx, msg.dy, msg.dz);
    if (dir.lengthSquared() < 1e-6) dir.set(0, 0, 1);
    else dir.normalize();

    const dist = Vector3.Distance(origin, localPlayerPos);
    const wDef = WEAPONS[msg.wpnId];

    // Cosmetic projectile tracer (damage is authoritatively sent via reliable P2PHitMsg by shooter so hitreg feels 0ms crisp!)
    if (msg.vehType) {
      if (msg.vehType === 'drone_carrier' || msg.vehType === 'drone_mothership') {
        const isMothership = msg.vehType === 'drone_mothership';
        const count = isMothership ? (msg.isSec ? 8 : 5) : msg.isSec ? 3 : 1;
        for (let di = 0; di < count; di++) {
          const frac = count > 1 ? (di / (count - 1)) * 2 - 1 : 0;
          const dDir = new Vector3(
            dir.x + dir.z * frac * 0.25,
            Math.max(0.14, dir.y + 0.2),
            dir.z - dir.x * frac * 0.25
          ).normalize();
          this.ballistics.spawn({
            origin,
            direction: dDir,
            speed: 62,
            cruiseSpeed: 98,
            gravityScale: 0,
            damage: 0,
            headshotMult: 1,
            team: this.stats.team,
            ownerId: this.id,
            weaponName: msg.wpnId || msg.vehType.toUpperCase(),
            kind: 'fpv_drone',
            splashRadius: 9.0,
            splashDamage: 0,
            isPlayerOwned: false,
            clusterCount: isMothership ? 3 : 0,
            clusterRadius: 7.0,
            clusterDamage: 0,
            swarmPhase: di * 1.1,
          });
        }
        this.audio.playFpvDroneLaunch(dist, count > 1);
        return;
      }
      const isHeavy = !msg.isSec && (msg.vehType === 'tank' || msg.vehType === 'warship');
      const isTorp = !msg.isSec && msg.vehType === 'submarine';
      const isMissile = Boolean(msg.isSec && (isAirVehicle(msg.vehType) || msg.vehType === 'submarine'));
      this.ballistics.spawn({
        origin,
        direction: dir,
        speed: isTorp ? 48 : isHeavy ? 185 : isMissile ? 115 : 230,
        gravityScale: isTorp ? 0 : isHeavy ? 0.55 : isMissile ? 0.08 : 0.35,
        damage: 0,
        headshotMult: 1,
        team: this.stats.team,
        ownerId: this.id,
        weaponName: msg.wpnId || msg.vehType.toUpperCase(),
        kind: isTorp ? 'torpedo' : isHeavy ? 'tank_shell' : isMissile ? 'missile' : 'bullet',
        splashRadius: isTorp ? 10.0 : isHeavy ? 6.5 : isMissile ? 7.5 : undefined,
        splashDamage: 0,
        isPlayerOwned: false,
      });
      if (isTorp) this.audio.playTorpedoLaunch(dist);
      else if (isHeavy) this.audio.playTankCannon(dist);
      else if (isMissile) this.audio.playGunshot('rpg', dist);
      else this.audio.playGunshot('lmg', dist);
      return;
    }

    const isLauncher = wDef?.category === 'launcher';
    this.ballistics.spawn({
      origin,
      direction: dir,
      speed: wDef?.muzzleVelocity ?? 240,
      gravityScale: wDef?.gravityScale ?? 0.45,
      damage: 0,
      headshotMult: 1,
      team: this.stats.team,
      ownerId: this.id,
      weaponName: wDef?.name ?? 'RIFLE',
      kind: isLauncher ? 'rocket' : 'bullet',
      splashRadius: isLauncher ? 7.0 : undefined,
      splashDamage: 0,
      isPlayerOwned: false,
    });
    this.audio.playGunshot(wDef?.soundType ?? 'rifle', dist);
  }

  public getHitTarget(
    onDamaged: (
      damage: number,
      headshot: boolean,
      weaponName: string,
      hitDir: Vector3,
      hitZone?: SoldierHitZone
    ) => void
  ): HitTargetSoldier {
    this.onDamagedByLocalCb = onDamaged;
    this.hitTarget.team = this.stats.team;
    this.hitTarget.position = this.position;
    this.hitTarget.yaw = this.yaw;
    this.hitTarget.isCrouching = this.isCrouching;
    this.hitTarget.stridePhase = this.stridePhase;
    this.hitTarget.height = this.isCrouching ? 1.32 : 1.82;
    this.hitTarget.alive = this.active && this.alive && !this.vehicle;
    return this.hitTarget;
  }

  private switchAnim(next: 'idle' | 'walk' | 'run'): void {
    if (this.currentAnim === next) return;
    this.currentAnim = next;
    this.idleAnim?.stop();
    this.walkAnim?.stop();
    this.runAnim?.stop();
    if (next === 'idle') this.idleAnim?.start(true, 1.0);
    else if (next === 'walk') this.walkAnim?.start(true, 1.15);
    else this.runAnim?.start(true, 1.3);
  }

  public update(dt: number): void {
    if (!this.active || !this.alive) {
      if (this.root.isEnabled()) this.root.setEnabled(false);
      return;
    }

    this.timeSincePacket = Math.min(0.14, this.timeSincePacket + dt);
    const blend = Math.min(1, dt * 16);

    // Smooth position + short capped dead-reckoning
    const predX = this.targetPos.x + this.velocity.x * this.timeSincePacket * 0.45;
    const predY = this.targetPos.y + this.velocity.y * this.timeSincePacket * 0.45;
    const predZ = this.targetPos.z + this.velocity.z * this.timeSincePacket * 0.45;
    this.position.x += (predX - this.position.x) * blend;
    this.position.y += (predY - this.position.y) * blend;
    this.position.z += (predZ - this.position.z) * blend;

    const dyaw = wrapAnglePi(this.targetYaw - this.yaw);
    this.yaw = wrapAnglePi(this.yaw + dyaw * blend);

    // Vehicle sync if rival is piloting/driving a vehicle
    if (this.vehicle && this.vehicle.alive) {
      const v = this.vehicle;
      v.driverId = this.id;
      v.team = this.stats.team;
      v.position.copyFrom(this.position);
      v.velocity.copyFrom(this.velocity);
      v.yaw = wrapAnglePi(v.yaw + wrapAnglePi(this.targetVehYaw - v.yaw) * blend);
      v.pitch += (this.targetVehPitch - v.pitch) * blend;
      v.roll += (this.targetVehRoll - v.roll) * blend;
      v.turretYaw = wrapAnglePi(v.turretYaw + wrapAnglePi(this.targetTurYaw - v.turretYaw) * blend);
      v.turretPitch += (this.targetTurPitch - v.turretPitch) * blend;
      v.subDepth += (this.targetSubDepth - v.subDepth) * blend;
      v.flightThrottle += (this.targetThr - v.flightThrottle) * blend;
      v.hasLiftedOff = isAirVehicle(v.type) ? v.flightThrottle > 0.25 || v.position.y > 10 : false;
      v.speedKmh = Math.hypot(v.velocity.x, v.velocity.z) * 3.6;
      v.root.position.copyFrom(v.position);
      if (isAirVehicle(v.type)) {
        if (!v.root.rotationQuaternion) v.root.rotationQuaternion = new Quaternion();
        Quaternion.RotationYawPitchRollToRef(v.yaw, v.pitch, v.roll, v.root.rotationQuaternion);
      } else {
        v.root.rotationQuaternion = null;
        v.root.rotation.set(v.pitch, v.yaw, v.roll);
      }
      if (this.root.isEnabled()) this.root.setEnabled(false);
      return;
    }

    if (!this.root.isEnabled()) {
      this.root.setEnabled(true);
      this.idleAnim?.start(true, 1.0);
    }

    this.root.position.copyFrom(this.position);
    this.root.rotation.y = this.yaw;
    this.root.scaling.y = this.isCrouching ? 0.78 : 1.0;

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (horizSpeed > 4.2) {
      this.switchAnim('run');
      this.stridePhase += dt * 9.5;
    } else if (horizSpeed > 0.65) {
      this.switchAnim('walk');
      this.stridePhase += dt * 6.0;
    } else {
      this.switchAnim('idle');
    }

    if (this.chuteRoot.isEnabled() !== this.isParachuting) {
      this.chuteRoot.setEnabled(this.isParachuting);
    }

    if (this.muzzleTimer > 0) {
      this.muzzleTimer -= dt;
      if (!this.muzzleMesh.isEnabled()) this.muzzleMesh.setEnabled(true);
    } else if (this.muzzleMesh.isEnabled()) {
      this.muzzleMesh.setEnabled(false);
    }
  }
}
