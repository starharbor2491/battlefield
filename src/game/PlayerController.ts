import {
  Color3,
  FreeCamera,
  MeshBuilder,
  Ray,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { AISystem } from './AISystem';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  CLASSES,
  ClassId,
  CombatantStats,
  GameSettings,
  MAP_HALF,
  WEAPONS,
  WeaponDef,
} from './Config';
import { DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VehicleInstance, VehicleSystem } from './VehicleSystem';
import { ViewModelSystem } from './ViewModelSystem';
import { HitTargetSoldier, HitTargetVehicle, WeaponBallistics } from './WeaponBallistics';

export interface DeployedFieldGadget {
  id: string;
  kind: 'medkit' | 'ammo' | 'beacon';
  mesh: TransformNode;
  position: Vector3;
  age: number;
  maxAge: number;
  pulseTimer: number;
}

interface WeaponSlotState {
  def: WeaponDef;
  mag: number;
  reserve: number;
}

/**
 * Complete Skill-Based Battlefield Player Controller:
 * - Responsive FPS infantry movement (walk, sprint, crouch, jump, parachute bailout!)
 * - True gunplay (recoil climb, dynamic spread bloom, ADS zoom, 6x sniper scope + hold breath, reloads)
 * - 4 distinct class gadgets (Medkit Crate, RPG-7 Anti-Tank, Sticky C4 + Ammo, T-UGS Motion Radar)
 * - Seamless Vehicle Entry/Exit (Tank 3P + 1P Gunner Optic, Armed Jeep, Attack Helicopter)
 * - Tactical Spotting (Q), Frag Grenades (G), Quick Melee (F), Health Regen & Suppression!
 */
export class PlayerController {
  public stats: CombatantStats = {
    id: 'player',
    name: 'YOU [ALPHA-1]',
    team: 'US',
    classId: 'assault',
    isPlayer: true,
    kills: 0,
    deaths: 0,
    captures: 0,
    score: 0,
    alive: false,
  };

  public position = new Vector3(-150, 6, -150);
  public velocity = Vector3.Zero();
  public yaw = Math.PI * 0.25;
  public pitch = 0;
  public hp = 100;
  public maxHp = 100;
  public alive = false;

  public currentVehicle: VehicleInstance | null = null;
  public isAds = false;
  public isCrouching = false;
  public isSprinting = false;
  public isParachuting = false;
  public isHoldingBreath = false;

  public slots: WeaponSlotState[] = [];
  public activeSlot = 0; // 0 = Primary, 1 = Secondary, 2 = RPG (if Engineer)
  public grenades = 2;
  public gadgetCharges = 3;
  public gadgetCooldown = 0;
  public isReloading = false;
  public reloadTimer = 0;
  public fireCooldown = 0;
  public currentSpread = 0.02;

  public suppression = 0;
  public damageFlash = 0;
  public lastDamageAngle = 0;
  public lastDamageTimer = 0;
  public screenShake = 0;
  public outOfCombatTimer = 0;
  public airstrikeReady = false;
  private airstrikeScoreThreshold = 300;

  public deployedGadgets: DeployedFieldGadget[] = [];

  private keys = new Set<string>();
  private mouseLeft = false;
  private mouseRight = false;
  private semiAutoLock = false;
  private grounded = true;
  private eyeHeight = 1.68;
  private pointerLocked = false;
  private recoilPitchAccum = 0;

  // Zero-GC cached hit target, ray, scratch vectors & shared gadget materials for 60-240 FPS hot loops
  private cachedHitTarget!: HitTargetSoldier;
  private tmpCamDir = new Vector3();
  private tmpCamTarget = new Vector3();
  private tmpCamPos = new Vector3();
  private readonly tmpRay = new Ray(Vector3.Zero(), Vector3.Forward(), 1);
  private readonly gadgetLedMats: Partial<Record<'medkit' | 'ammo' | 'beacon', StandardMaterial>> = {};
  private readonly gadgetBoxMats: Partial<Record<'medkit' | 'ammo' | 'beacon', StandardMaterial>> = {};

  public onScoreEvent?: (label: string, points: number, isKill?: boolean) => void;
  public onBanner?: (kicker: string, title: string, alert?: boolean) => void;
  public onPlayerDied?: (killerName: string, weaponName: string) => void;
  public onCallAirstrike?: (targetPos: Vector3) => boolean;
  public onDetonateC4?: () => number;

  constructor(
    private scene: Scene,
    public camera: FreeCamera,
    private canvas: HTMLCanvasElement,
    private settings: GameSettings,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vehicles: VehicleSystem,
    private ai: AISystem,
    private ballistics: WeaponBallistics,
    private viewModel: ViewModelSystem,
    private audio: AudioManager
  ) {
    this.cachedHitTarget = {
      id: 'player',
      team: 'US',
      position: this.position,
      radius: 0.55,
      height: 1.82,
      alive: false,
      isPlayer: true,
      onHit: (damage, _hs, attackerId, weaponName, hitDir) => {
        if (!this.alive) return;
        this.hp -= damage;
        this.damageFlash = 0.85;
        this.outOfCombatTimer = 0;
        this.addScreenShake(0.28);

        const incomingYaw = Math.atan2(-hitDir.x, -hitDir.z);
        this.lastDamageAngle = incomingYaw - this.yaw;
        this.lastDamageTimer = 1.1;

        if (this.hp <= 0) {
          this.hp = 0;
          this.alive = false;
          this.stats.alive = false;
          this.stats.deaths++;
          this.viewModel.setVisible(false);
          this.releasePointerLock();
          const bot = this.ai.bots.find((b) => b.id === attackerId);
          this.onPlayerDied?.(bot ? bot.stats.name : 'ENEMY FORCES', weaponName);
        }
      },
    };
    this.bindInputs();
  }

  private bindInputs(): void {
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (!this.alive) return;

      if (e.code === 'Digit1') this.switchSlot(0);
      else if (e.code === 'Digit2') this.switchSlot(1);
      else if (e.code === 'Digit3') this.useClassGadget();
      else if (e.code === 'KeyR') this.startReload();
      else if (e.code === 'KeyG') this.throwFragGrenade();
      else if (e.code === 'KeyQ') this.trySpotTarget();
      else if (e.code === 'KeyE') this.tryToggleVehicle();
      else if (e.code === 'KeyC') {
        if (this.currentVehicle) {
          this.currentVehicle.isFirstPersonCam = !this.currentVehicle.isFirstPersonCam;
          if (!this.currentVehicle.isFirstPersonCam) this.currentVehicle.isThermalOptic = false;
        } else {
          this.isCrouching = !this.isCrouching;
        }
      } else if ((e.code === 'ControlLeft' || e.code === 'ControlRight') && !this.currentVehicle && !e.repeat) {
        this.isCrouching = !this.isCrouching;
      } else if (e.code === 'KeyT' && this.currentVehicle?.type === 'tank') {
        if (!this.currentVehicle.isFirstPersonCam) {
          this.currentVehicle.isFirstPersonCam = true;
          this.currentVehicle.isThermalOptic = true;
        } else {
          this.currentVehicle.isThermalOptic = !this.currentVehicle.isThermalOptic;
        }
        this.audio.playSpotChirp();
      } else if (e.code === 'KeyF' && !this.currentVehicle && this.ballistics.c4Packs.length > 0) {
        this.detonateC4();
      } else if (e.code === 'KeyX' && this.currentVehicle) {
        this.vehicles.triggerCountermeasure(this.currentVehicle);
      } else if (e.code === 'KeyH' && this.currentVehicle?.type === 'helicopter') {
        this.currentVehicle.hoverAssist = !this.currentVehicle.hoverAssist;
      } else if (e.code === 'Digit5' && this.airstrikeReady) {
        this.triggerAirstrike();
      } else if (e.code === 'Space') {
        if (!this.currentVehicle) {
          if (this.grounded) {
            this.velocity.y = 7.4;
            this.grounded = false;
            this.isCrouching = false;
          } else if (this.position.y - this.terrain.getHeightAt(this.position.x, this.position.z) > 6.5) {
            this.isParachuting = !this.isParachuting;
          }
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('mousedown', (e) => {
      if (!this.alive) return;
      this.audio.unlock();
      if (e.button === 0) {
        this.mouseLeft = true;
      } else if (e.button === 2) {
        this.mouseRight = true;
        if (!this.currentVehicle && this.stats.classId === 'support' && this.ballistics.c4Packs.length > 0 && this.keys.has('ShiftLeft')) {
          this.detonateC4();
        }
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.mouseLeft = false;
        this.semiAutoLock = false;
      } else if (e.button === 2) {
        this.mouseRight = false;
      }
    });

    window.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('mousemove', (e) => {
      if (!this.alive || !this.pointerLocked) return;
      const sens = 0.0021 * this.settings.sensitivity * (this.isAds && this.getActiveWeapon().isScoped ? 0.35 : this.isAds ? 0.68 : 1.0);
      const dx = e.movementX * sens;
      const dy = e.movementY * sens * (this.settings.invertY ? -1 : 1);

      this.yaw += dx;
      this.pitch = Math.max(-1.42, Math.min(1.42, this.pitch + dy));

      if (this.currentVehicle) {
        if (this.currentVehicle.type === 'helicopter') {
          // Responsive Battlefield helicopter mouse yaw + nose weapon gimbal pitch!
          this.currentVehicle.yaw += dx * 0.85;
          this.currentVehicle.turretYaw = this.currentVehicle.yaw;
          this.currentVehicle.turretPitch = Math.max(-0.55, Math.min(0.28, this.currentVehicle.turretPitch - dy * 0.8));
        } else {
          this.currentVehicle.turretYaw += dx;
          this.currentVehicle.turretPitch = Math.max(-0.22, Math.min(0.45, this.currentVehicle.turretPitch - dy));
        }
      } else {
        this.viewModel.addLookSway(e.movementX, e.movementY);
      }
    });

    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
    });
  }

  public requestPointerLock(): void {
    try {
      this.canvas.requestPointerLock?.();
    } catch {
      // Headless or browser-blocked pointer lock safely ignored
    }
  }

  public releasePointerLock(): void {
    try {
      if (document.pointerLockElement) document.exitPointerLock?.();
    } catch {
      // Ignore
    }
  }

  public spawn(pos: Vector3, yaw: number, classId: ClassId): void {
    this.stats.classId = classId;
    this.stats.alive = true;
    this.alive = true;
    this.hp = this.maxHp;
    this.position.copyFrom(pos);
    this.position.y = this.terrain.getHeightAt(pos.x, pos.z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.currentVehicle = null;
    this.isAds = false;
    this.isCrouching = false;
    this.isParachuting = false;
    this.isReloading = false;
    this.suppression = 0;
    this.damageFlash = 0;
    this.lastDamageTimer = 0;
    this.screenShake = 0;
    this.outOfCombatTimer = 5;

    const cdef = CLASSES[classId];
    const pri = WEAPONS[cdef.primaryWeaponId];
    const sec = WEAPONS[cdef.secondaryWeaponId];
    this.slots = [
      { def: pri, mag: pri.magSize, reserve: pri.reserveAmmo },
      { def: sec, mag: sec.magSize, reserve: sec.reserveAmmo },
    ];
    if (classId === 'engineer') {
      const rpg = WEAPONS.rpg7;
      this.slots.push({ def: rpg, mag: rpg.magSize, reserve: rpg.reserveAmmo });
    }
    this.activeSlot = 0;
    this.grenades = cdef.grenades;
    this.gadgetCharges = cdef.gadget.maxCharges;
    this.gadgetCooldown = 0;

    this.viewModel.setVisible(true);
    this.viewModel.equip(this.getActiveWeapon());
    this.updateCameraTransform(0.016);
  }

  public getActiveSlot(): WeaponSlotState {
    return this.slots[this.activeSlot] ?? this.slots[0];
  }

  public getActiveWeapon(): WeaponDef {
    return this.getActiveSlot().def;
  }

  public switchSlot(idx: number): void {
    if (this.currentVehicle || idx < 0 || idx >= this.slots.length || idx === this.activeSlot) return;
    this.activeSlot = idx;
    this.isReloading = false;
    this.isAds = false;
    this.viewModel.equip(this.getActiveWeapon());
  }

  public startReload(): void {
    if (this.currentVehicle || this.isReloading) return;
    const slot = this.getActiveSlot();
    if (slot.mag >= slot.def.magSize || slot.reserve <= 0) return;
    this.isReloading = true;
    this.reloadTimer = slot.def.reloadTime;
    this.isAds = false;
    this.audio.playReload();
  }

  public useClassGadget(): void {
    if (this.currentVehicle) return;
    const cid = this.stats.classId;

    if (cid === 'engineer') {
      this.switchSlot(2); // Equip RPG-7!
      return;
    }

    if (cid === 'support') {
      // If we already threw C4 and press 3 again while holding >= 1 pack (or out of charges), detonate!
      if (this.ballistics.c4Packs.length >= 2 || (this.ballistics.c4Packs.length > 0 && this.gadgetCharges <= 0)) {
        this.detonateC4();
        return;
      }
      if (this.gadgetCharges > 0) {
        this.gadgetCharges--;
        const dir = this.getAimDirection();
        this.ballistics.throwC4(
          this.camera.position.clone(),
          dir,
          'player',
          'US',
          this.vehicles.getHitTargets()
        );
        // Drop an ammo resupply crate only if none is already deployed within 8m
        const hasNearbyAmmo = this.deployedGadgets.some(
          (g) => g.kind === 'ammo' && Vector3.Distance(g.position, this.position) < 8.0
        );
        if (!hasNearbyAmmo) {
          this.spawnFieldGadget('ammo');
        }
        this.onScoreEvent?.('C4 PLANTED ([F] DETONATE • [3] PLANT MORE)', 25);
        this.audio.playSpotChirp();
      }
      return;
    }

    if (this.gadgetCooldown > 0 || this.gadgetCharges <= 0) return;
    this.gadgetCharges--;
    this.gadgetCooldown = CLASSES[cid].gadget.cooldown;

    if (cid === 'assault') {
      this.spawnFieldGadget('medkit');
      this.onScoreEvent?.('MEDIC BAG DEPLOYED', 25);
      this.audio.playSpotChirp();
    } else if (cid === 'recon') {
      this.spawnFieldGadget('beacon');
      this.onScoreEvent?.('T-UGS MOTION RADAR ONLINE', 50);
      this.audio.playSpotChirp();
    }
  }

  private detonateC4(): void {
    const count = this.onDetonateC4 ? this.onDetonateC4() : 0;
    if (count > 0) {
      this.onScoreEvent?.(`C4 DETONATED (${count}x)`, 50);
    }
  }

  private getSharedGadgetLedMat(kind: 'medkit' | 'ammo' | 'beacon'): StandardMaterial {
    let mat = this.gadgetLedMats[kind];
    if (!mat) {
      mat = new StandardMaterial(`gled_shared_${kind}`, this.scene);
      mat.emissiveColor =
        kind === 'medkit'
          ? new Color3(0.2, 0.95, 0.4)
          : kind === 'ammo'
          ? new Color3(1.0, 0.78, 0.18)
          : new Color3(0.25, 0.78, 1.0);
      mat.disableLighting = true;
      this.gadgetLedMats[kind] = mat;
    }
    return mat;
  }

  private getSharedGadgetBoxMat(kind: 'medkit' | 'ammo' | 'beacon'): StandardMaterial {
    let mat = this.gadgetBoxMats[kind];
    if (!mat) {
      mat = new StandardMaterial(`gmat_shared_${kind}`, this.scene);
      mat.diffuseColor =
        kind === 'medkit'
          ? new Color3(0.85, 0.88, 0.86)
          : kind === 'ammo'
          ? new Color3(0.28, 0.36, 0.22)
          : new Color3(0.18, 0.22, 0.28);
      this.gadgetBoxMats[kind] = mat;
    }
    return mat;
  }

  private spawnFieldGadget(kind: 'medkit' | 'ammo' | 'beacon'): void {
    const fwd = new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const p = this.position.add(fwd.scale(2.1));
    p.y = this.terrain.getHeightAt(p.x, p.z);

    const modelKey = kind === 'medkit' ? 'prop_medkit' : kind === 'ammo' ? 'prop_ammo_box' : 'prop_radio';
    const uid = `${kind}_${Date.now()}`;
    let node: TransformNode;
    const inst = this.assets.instantiate(modelKey, `gadget_${uid}`, false);
    if (inst) {
      this.assets.normalizeTransform(inst.root, {
        targetHeight: kind === 'beacon' ? 0.56 : 0.36,
        groundAtZero: true,
      });
      inst.root.position.copyFrom(p);
      inst.root.rotation.y = this.yaw;
      for (const m of inst.meshes) {
        m.isPickable = false;
        m.receiveShadows = true;
      }
      // Tiny tactical status LED on top using cached shared material (ZERO GPU material leaks on gadget expiry!)
      const led = MeshBuilder.CreateSphere(`gadget_led_${uid}`, { diameter: 0.09, segments: 6 }, this.scene);
      led.material = this.getSharedGadgetLedMat(kind);
      led.position.set(0, kind === 'beacon' ? 0.58 : 0.38, 0);
      led.parent = inst.root;
      led.isPickable = false;
      node = inst.root;
    } else {
      const box = MeshBuilder.CreateBox(`gadget_${uid}`, { width: 0.55, height: 0.3, depth: 0.42 }, this.scene);
      box.position.set(p.x, p.y + 0.15, p.z);
      box.material = this.getSharedGadgetBoxMat(kind);
      box.isPickable = false;
      node = box;
    }

    this.deployedGadgets.push({
      id: uid,
      kind,
      mesh: node,
      position: p,
      age: 0,
      maxAge: 45,
      pulseTimer: 0,
    });
  }

  public throwFragGrenade(): void {
    if (this.currentVehicle || this.grenades <= 0) return;
    this.grenades--;
    const dir = this.getAimDirection().add(new Vector3(0, 0.22, 0)).normalize();
    this.ballistics.spawn({
      origin: this.camera.position.add(dir.scale(0.8)),
      direction: dir,
      speed: 24,
      gravityScale: 1.5,
      damage: 145,
      headshotMult: 1.0,
      team: 'US',
      ownerId: 'player',
      weaponName: 'M67 FRAG',
      kind: 'grenade',
      splashRadius: 9.5,
      splashDamage: 145,
      vehicleDamageMult: 0.9,
      isPlayerOwned: true,
    });
    this.audio.playSpotChirp();
  }

  public trySpotTarget(): void {
    const camPos = this.camera.position;
    const aim = this.getAimDirection();
    const now = performance.now() * 0.001;
    let spottedSomething = false;

    for (const bot of this.ai.bots) {
      if (!bot.alive || bot.stats.team === 'US') continue;
      const toBot = bot.position.add(new Vector3(0, 1.3, 0)).subtract(camPos);
      const dist = toBot.length();
      if (dist > 220) continue;
      if (Vector3.Dot(toBot.normalize(), aim) > 0.972) {
        bot.spottedUntil = now + 10;
        spottedSomething = true;
      }
    }
    for (const v of this.vehicles.vehicles) {
      if (!v.alive || v.team === 'US') continue;
      const toV = v.position.add(new Vector3(0, 1.6, 0)).subtract(camPos);
      const dist = toV.length();
      if (dist > 260) continue;
      if (Vector3.Dot(toV.normalize(), aim) > 0.96) {
        v.spottedUntil = now + 12;
        spottedSomething = true;
      }
    }
    if (spottedSomething) {
      this.audio.playSpotChirp();
      this.onScoreEvent?.('HOSTILE SPOTTED', 25);
    }
  }

  public tryToggleVehicle(): void {
    if (this.currentVehicle) {
      // Exit vehicle safely to its left side!
      const v = this.currentVehicle;
      v.driverId = null;
      v.isFirstPersonCam = false;
      v.isThermalOptic = false;
      this.currentVehicle = null;

      const exitLeft = new Vector3(-Math.cos(v.yaw), 0, Math.sin(v.yaw)).scale(v.radius + 1.4);
      this.position.copyFrom(v.position).addInPlace(exitLeft);
      const gY = this.terrain.getHeightAt(this.position.x, this.position.z);
      if (this.position.y > gY + 6.5) {
        // Bailed out of flying helicopter -> deploy parachute automatically!
        this.isParachuting = true;
      } else {
        this.position.y = gY;
      }
      this.velocity.set(0, 0, 0);
      this.lastDamageTimer = 0;
      this.damageFlash = 0;
      this.suppression = 0;
      this.viewModel.setVisible(true);
      this.audio.updateVehicleEngine('none', 0);
      return;
    }

    const veh = this.vehicles.getNearestEnterable(this.position);
    if (veh) {
      this.enterVehicle(veh);
    }
  }

  public enterVehicle(veh: VehicleInstance): void {
    if (!veh.alive) return;
    if (this.currentVehicle && this.currentVehicle !== veh) {
      this.currentVehicle.driverId = null;
      this.currentVehicle.isFirstPersonCam = false;
      this.currentVehicle.isThermalOptic = false;
    }
    veh.driverId = 'player';
    veh.team = 'US';
    veh.turretYaw = veh.yaw;
    veh.turretPitch = 0;
    veh.isThermalOptic = false;
    this.currentVehicle = veh;
    this.isAds = false;
    this.isReloading = false;
    this.isParachuting = false;
    this.lastDamageTimer = 0;
    this.damageFlash = 0;
    this.suppression = 0;
    this.viewModel.setVisible(false);
    this.audio.playSpotChirp();
  }

  private triggerAirstrike(): void {
    const aim = this.getAimDirection();
    // Project onto terrain ~65m ahead
    const target = this.position.add(new Vector3(aim.x, 0, aim.z).normalize().scale(65));
    target.y = this.terrain.getHeightAt(target.x, target.z);
    if (this.onCallAirstrike?.(target)) {
      this.airstrikeReady = false;
      this.airstrikeScoreThreshold += 500;
      this.onBanner?.('SQUAD LEADER CALL-IN', 'F-15 PRECISION AIRSTRIKE INBOUND', true);
    }
  }

  public addScore(pts: number): void {
    this.stats.score += pts;
    if (this.stats.score >= this.airstrikeScoreThreshold && !this.airstrikeReady) {
      this.airstrikeReady = true;
      this.onBanner?.('SUPPORT STREAK READY', 'PRESS [5] TO CALL F-15 AIRSTRIKE', true);
    }
  }

  /** Cleans up deployed gadgets, streak thresholds, and combat stats on match reset. */
  public resetForNewMatch(): void {
    for (let i = 0; i < this.deployedGadgets.length; i++) {
      this.deployedGadgets[i].mesh.dispose();
    }
    this.deployedGadgets.length = 0;
    this.currentVehicle = null;
    this.alive = false;
    this.stats.alive = false;
    this.stats.kills = 0;
    this.stats.deaths = 0;
    this.stats.captures = 0;
    this.stats.score = 0;
    this.airstrikeReady = false;
    this.airstrikeScoreThreshold = 300;
    this.isAds = false;
    this.isReloading = false;
    this.isParachuting = false;
    this.damageFlash = 0;
    this.suppression = 0;
    this.lastDamageTimer = 0;
    this.screenShake = 0;
  }

  public addScreenShake(amt: number): void {
    this.screenShake = Math.min(1.2, this.screenShake + amt);
  }

  public addSuppression(amt: number): void {
    this.suppression = Math.min(1.0, this.suppression + amt);
  }

  public getHitTarget(): HitTargetSoldier {
    this.cachedHitTarget.height = this.isCrouching ? 1.25 : 1.82;
    this.cachedHitTarget.alive = this.alive && !this.currentVehicle;
    return this.cachedHitTarget;
  }

  public getAimDirection(): Vector3 {
    const cosP = Math.cos(this.pitch);
    return new Vector3(Math.sin(this.yaw) * cosP, -Math.sin(this.pitch), Math.cos(this.yaw) * cosP).normalize();
  }

  public fireCurrentWeapon(): void {
    if (this.currentVehicle || this.isReloading || this.fireCooldown > 0) return;
    const slot = this.getActiveSlot();
    if (slot.mag <= 0) {
      this.startReload();
      return;
    }

    const def = slot.def;
    slot.mag--;
    this.fireCooldown = 60 / def.rpm;
    this.outOfCombatTimer = 0;

    // Ballistic spread & recoil
    const spreadBase = this.isAds ? def.adsSpread : def.hipSpread;
    const movePen = Math.min(0.02, Math.hypot(this.velocity.x, this.velocity.z) * 0.0025);
    const totalSpread = (spreadBase + movePen) * (this.isCrouching ? 0.72 : 1.0) * (this.isHoldingBreath ? 0.45 : 1.0);
    this.currentSpread = Math.min(0.08, this.currentSpread + totalSpread * 0.65);

    const aimDir = this.getAimDirection();
    const right = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const up = Vector3.Cross(aimDir, right).normalize();
    const rx = (Math.random() - 0.5) * 2 * totalSpread;
    const ry = (Math.random() - 0.5) * 2 * totalSpread;
    const shotDir = aimDir.add(right.scale(rx)).add(up.scale(ry)).normalize();

    const origin = this.camera.position.add(aimDir.scale(0.65));

    this.ballistics.spawn({
      origin,
      direction: shotDir,
      speed: def.muzzleVelocity,
      gravityScale: def.gravityScale,
      damage: def.damage,
      headshotMult: def.headshotMult,
      team: 'US',
      ownerId: 'player',
      weaponName: def.shortName,
      kind: def.category === 'launcher' ? 'rocket' : 'bullet',
      splashRadius: def.splashRadius,
      splashDamage: def.splashDamage,
      vehicleDamageMult: def.vehicleDamageMult ?? 0.2,
      isPlayerOwned: true,
    });

    // Punchy recoil climb & viewmodel kick
    const recoilPitch = def.recoilPitch * (this.isAds ? 0.8 : 1.0) * (this.isCrouching ? 0.78 : 1.0);
    const recoilYaw = (Math.random() - 0.5) * 2 * def.recoilYaw;
    this.pitch = Math.max(-1.42, this.pitch - recoilPitch);
    this.yaw += recoilYaw;
    this.recoilPitchAccum += recoilPitch;
    this.addScreenShake(def.category === 'sniper' || def.category === 'launcher' ? 0.35 : 0.08);
    this.viewModel.triggerFireKick(def.category === 'sniper' || def.category === 'launcher' ? 2.2 : 1.0);
    this.audio.playGunshot(def.soundType, 0);

    if (slot.mag === 0 && slot.reserve > 0) {
      this.startReload();
    }
  }

  public update(dt: number, _vehicles: HitTargetVehicle[]): void {
    if (!this.alive) return;

    // Timers & feedback decay
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    if (this.gadgetCooldown > 0) this.gadgetCooldown = Math.max(0, this.gadgetCooldown - dt);
    if (this.damageFlash > 0) this.damageFlash = Math.max(0, this.damageFlash - dt * 1.9);
    if (this.lastDamageTimer > 0) this.lastDamageTimer = Math.max(0, this.lastDamageTimer - dt);
    if (this.suppression > 0) this.suppression = Math.max(0, this.suppression - dt * 0.45);
    if (this.screenShake > 0) this.screenShake = Math.max(0, this.screenShake - dt * 2.6);

    // Smooth recoil recovery
    if (this.recoilPitchAccum > 0.001 && !this.mouseLeft) {
      const rec = Math.min(this.recoilPitchAccum, dt * 0.14);
      this.pitch = Math.min(1.42, this.pitch + rec * 0.45);
      this.recoilPitchAccum -= rec;
    }

    // Battlefield health regeneration after 5 seconds out of combat
    this.outOfCombatTimer += dt;
    if (this.outOfCombatTimer > 5.0 && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + 12 * dt);
    }

    // Update deployed field gadgets (Medkits heal, Ammo resupplies, T-UGS radar spots enemies!)
    this.updateDeployedGadgets(dt);

    // VEHICLE CONTROL MODE
    if (this.currentVehicle) {
      const v = this.currentVehicle;
      if (!v.alive) {
        this.currentVehicle = null;
        this.hp = 0;
        this.alive = false;
        this.stats.alive = false;
        this.stats.deaths++;
        this.audio.updateVehicleEngine('none', 0);
        this.releasePointerLock();
        const killerBot = v.lastAttackerId ? this.ai.bots.find((b) => b.id === v.lastAttackerId) : null;
        this.onPlayerDied?.(killerBot?.stats.name ?? 'ENEMY FORCES', v.lastWeaponName || 'VEHICLE DESTROYED');
        return;
      }

      const fwdIn = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
      const steerIn = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);

      if (v.type === 'helicopter') {
        const climbIn = (this.keys.has('Space') ? 1 : 0) - (this.keys.has('ShiftLeft') || this.keys.has('ControlLeft') ? 1 : 0);
        const strafeIn = (this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('ArrowLeft') ? 1 : 0);
        this.vehicles.flyHelicopter(v, dt, fwdIn, steerIn, climbIn, strafeIn);
        this.audio.updateVehicleEngine('helicopter', Math.min(1, v.velocity.length() / 35));
      } else {
        this.vehicles.driveGroundVehicle(v, dt, fwdIn, steerIn, this.keys.has('ShiftLeft'));
        this.audio.updateVehicleEngine(v.type, Math.min(1, v.velocity.length() / 22));
      }

      this.position.copyFrom(v.position);

      if (this.mouseLeft) {
        this.camera.getForwardRayToRef(this.tmpRay, 1);
        const aimDir = this.tmpRay.direction.normalize();
        const fired = this.vehicles.fireVehiclePrimary(v, 'player', 'US', true, aimDir);
        if (fired && v.type === 'tank') this.addScreenShake(0.55);
      }
      if (this.mouseRight) {
        this.camera.getForwardRayToRef(this.tmpRay, 1);
        const aimDir = this.tmpRay.direction.normalize();
        this.vehicles.fireVehicleSecondary(v, 'player', 'US', true, aimDir);
      }

      this.updateCameraTransform(dt);
      return;
    }

    // INFANTRY MOVEMENT & GUNPLAY (zero-GC scalar basis math!)
    const moveFwd = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const moveRight = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    this.isAds = this.mouseRight && !this.isReloading;
    this.isSprinting = this.keys.has('ShiftLeft') && moveFwd > 0 && !this.isAds && !this.isCrouching;
    this.isHoldingBreath = this.isAds && Boolean(this.getActiveWeapon().isScoped) && this.keys.has('ShiftLeft');

    const baseSpeed = this.isSprinting ? 8.8 : this.isCrouching ? 3.2 : this.isAds ? 3.6 : 5.8;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    let wishX = sinY * moveFwd + cosY * moveRight;
    let wishZ = cosY * moveFwd - sinY * moveRight;
    const wishLenSq = wishX * wishX + wishZ * wishZ;
    if (wishLenSq > 0.001) {
      const invL = 1 / Math.sqrt(wishLenSq);
      wishX *= invL;
      wishZ *= invL;
    }

    const accel = this.grounded ? 14 : 4;
    this.velocity.x += (wishX * baseSpeed - this.velocity.x) * Math.min(1, dt * accel);
    this.velocity.z += (wishZ * baseSpeed - this.velocity.z) * Math.min(1, dt * accel);

    // Gravity / Parachute slow glide
    const grav = this.isParachuting ? 3.8 : 20.5;
    this.velocity.y -= grav * dt;
    if (this.isParachuting && this.velocity.y < -4.2) {
      this.velocity.y = -4.2;
    }

    // Apply horizontal movement with building AABB collision sliding
    const nextX = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, this.position.x + this.velocity.x * dt));
    const nextZ = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, this.position.z + this.velocity.z * dt));

    if (!this.collidesBuilding(nextX, this.position.y, this.position.z)) {
      this.position.x = nextX;
    } else {
      this.velocity.x = 0;
    }
    if (!this.collidesBuilding(this.position.x, this.position.y, nextZ)) {
      this.position.z = nextZ;
    } else {
      this.velocity.z = 0;
    }

    this.position.y += this.velocity.y * dt;
    const floorY = this.terrain.getHeightAt(this.position.x, this.position.z);
    if (this.position.y <= floorY) {
      this.position.y = floorY;
      this.velocity.y = 0;
      this.grounded = true;
      this.isParachuting = false;
    } else {
      this.grounded = false;
    }

    // Reload timer
    if (this.isReloading) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) {
        const slot = this.getActiveSlot();
        const need = slot.def.magSize - slot.mag;
        const take = Math.min(need, slot.reserve);
        slot.mag += take;
        slot.reserve -= take;
        this.isReloading = false;
      }
    }

    // Firing input
    if (this.mouseLeft && !this.isReloading) {
      const def = this.getActiveWeapon();
      if (def.fireMode === 'AUTO') {
        this.fireCurrentWeapon();
      } else if (!this.semiAutoLock) {
        this.fireCurrentWeapon();
        this.semiAutoLock = true;
      }
    }

    // Smooth crosshair spread decay
    const targetSpread = (this.isAds ? this.getActiveWeapon().adsSpread : this.getActiveWeapon().hipSpread) + Math.hypot(this.velocity.x, this.velocity.z) * 0.002;
    this.currentSpread += (targetSpread - this.currentSpread) * Math.min(1, dt * 10);

    // Hide 3D viewmodel cleanly when sniper 6x scope overlay is engaged!
    const scopedActive = this.isAds && Boolean(this.getActiveWeapon().isScoped);
    this.viewModel.setVisible(!scopedActive);

    const hSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const reloadProg = this.isReloading ? 1 - this.reloadTimer / this.getActiveWeapon().reloadTime : 0;
    this.viewModel.update(dt, hSpeed, this.isSprinting, this.isAds, this.isReloading, reloadProg);

    this.updateCameraTransform(dt);
  }

  private collidesBuilding(x: number, y: number, z: number): boolean {
    const r = 0.45;
    for (const col of this.destruction.colliders) {
      if (!col.active) continue;
      if (y + 1.6 < col.minY || y > col.maxY) continue;
      if (x + r > col.minX && x - r < col.maxX && z + r > col.minZ && z - r < col.maxZ) {
        return true;
      }
    }
    return false;
  }

  private updateDeployedGadgets(dt: number): void {
    const now = performance.now() * 0.001;
    for (let i = this.deployedGadgets.length - 1; i >= 0; i--) {
      const g = this.deployedGadgets[i];
      g.age += dt;
      g.pulseTimer += dt;
      if (g.age >= g.maxAge) {
        g.mesh.dispose();
        this.deployedGadgets.splice(i, 1);
        continue;
      }

      if (g.kind === 'medkit' && g.pulseTimer >= 0.5) {
        g.pulseTimer = 0;
        if (Vector3.Distance(this.position, g.position) < 6.5 && this.hp < this.maxHp) {
          this.hp = Math.min(this.maxHp, this.hp + 12);
        }
        for (const bot of this.ai.bots) {
          if (bot.alive && bot.stats.team === 'US' && bot.hp < bot.maxHp && Vector3.Distance(bot.position, g.position) < 6.5) {
            bot.hp = Math.min(bot.maxHp, bot.hp + 15);
            this.addScore(15);
          }
        }
      } else if (g.kind === 'ammo' && g.pulseTimer >= 1.5) {
        g.pulseTimer = 0;
        if (Vector3.Distance(this.position, g.position) < 6.5) {
          for (const sl of this.slots) {
            sl.reserve = Math.min(sl.def.reserveAmmo, sl.reserve + sl.def.magSize);
          }
          if (this.grenades < 3) this.grenades++;
        }
      } else if (g.kind === 'beacon' && g.pulseTimer >= 2.0) {
        g.pulseTimer = 0;
        for (const bot of this.ai.bots) {
          if (bot.alive && bot.stats.team === 'RU' && Vector3.Distance(bot.position, g.position) < 78) {
            bot.spottedUntil = now + 4.0;
          }
        }
      }
    }
  }

  private updateCameraTransform(dt: number): void {
    const shakeX = (Math.random() - 0.5) * this.screenShake * 0.22;
    const shakeY = (Math.random() - 0.5) * this.screenShake * 0.22;

    if (this.currentVehicle) {
      const v = this.currentVehicle;
      if (v.type === 'tank' && v.isFirstPersonCam) {
        // 1st-Person Tank Gunner Ballistic Optic cleanly forward of turret (zero-GC!)
        const cosP = Math.cos(v.turretPitch);
        this.tmpCamDir.set(Math.sin(v.turretYaw) * cosP, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cosP);
        this.camera.position.set(
          v.position.x + this.tmpCamDir.x * 2.8,
          v.position.y + 2.62 + this.tmpCamDir.y * 2.8,
          v.position.z + this.tmpCamDir.z * 2.8
        );
        this.tmpCamTarget.set(
          this.camera.position.x + this.tmpCamDir.x * 60,
          this.camera.position.y + this.tmpCamDir.y * 60,
          this.camera.position.z + this.tmpCamDir.z * 60
        );
        this.camera.setTarget(this.tmpCamTarget);
        this.camera.fov += (((38 * Math.PI) / 180) - this.camera.fov) * Math.min(1, dt * 12);
      } else if (v.type === 'helicopter' && v.isFirstPersonCam) {
        // 1st-Person Attack Helicopter Chin-Gunner / Cockpit View!
        const cosP = Math.cos(v.turretPitch);
        this.tmpCamDir.set(Math.sin(v.yaw) * cosP, Math.sin(v.turretPitch), Math.cos(v.yaw) * cosP);
        this.camera.position.set(
          v.position.x + Math.sin(v.yaw) * 4.2,
          v.position.y + 1.5,
          v.position.z + Math.cos(v.yaw) * 4.2
        );
        this.tmpCamTarget.set(
          this.camera.position.x + this.tmpCamDir.x * 80,
          this.camera.position.y + this.tmpCamDir.y * 80,
          this.camera.position.z + this.tmpCamDir.z * 80
        );
        this.camera.setTarget(this.tmpCamTarget);
        this.camera.fov += (((this.settings.fov - 4) * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 10);
      } else {
        // Cinematic Battlefield 3rd-person armored / gunship chase camera (zero-GC!)
        const followYaw = v.type === 'helicopter' ? v.yaw : v.turretYaw;
        const sinF = Math.sin(followYaw);
        const cosF = Math.cos(followYaw);
        const dist = v.type === 'helicopter' ? 18.2 : v.type === 'tank' ? 10.6 : 8.3;
        const lift = v.type === 'helicopter' ? 6.95 : v.type === 'tank' ? 5.15 : 3.65;
        const sideOff = v.type === 'tank' ? 0.95 : v.type === 'jeep' ? 1.48 : 0;
        const cx = v.position.x - sinF * dist + cosF * sideOff;
        const cz = v.position.z - cosF * dist - sinF * sideOff;
        let cy = v.position.y + lift;
        const minCamY = this.terrain.getHeightAt(cx, cz) + 1.5;
        if (cy < minCamY) cy = minCamY;
        this.tmpCamPos.set(cx, cy, cz);
        this.camera.position.copyFrom(this.tmpCamPos);
        const pitchDrop = v.type === 'helicopter' ? Math.sin(v.turretPitch) * 20 : Math.sin(v.turretPitch) * 14;
        const lookY = v.type === 'helicopter' ? 4.45 : v.type === 'tank' ? 1.85 : 1.65;
        this.tmpCamTarget.set(v.position.x + sinF * 22, v.position.y + lookY + pitchDrop, v.position.z + cosF * 22);
        this.camera.setTarget(this.tmpCamTarget);
        this.camera.fov += (((this.settings.fov + 4) * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 8);
      }
      return;
    }

    // First-person Infantry camera
    const targetEye = this.isCrouching ? 1.12 : 1.68;
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, dt * 12);

    this.camera.position.set(this.position.x + shakeX, this.position.y + this.eyeHeight + shakeY, this.position.z);
    this.camera.rotation.set(this.pitch + shakeY * 0.25, this.yaw + shakeX * 0.25, 0);

    const targetFovDeg = this.isAds ? this.getActiveWeapon().adsFov : this.isSprinting ? this.settings.fov + 6 : this.settings.fov;
    const targetFovRad = (targetFovDeg * Math.PI) / 180;
    this.camera.fov += (targetFovRad - this.camera.fov) * Math.min(1, dt * 14);
  }
}
