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
import { CircleResolveResult, DestructionSystem } from './DestructionSystem';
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
 * - Bulletproof click-to-lock pointer lock + drag-look fallback + MacBook Trackpad [V] ADS toggle
 * - Strict phase input gating & zero stuck keys/buttons across blur, visibility, and pointer-lock transitions
 * - Responsive FPS infantry movement (OBB/cylinder/vehicle sliding, cliff slope clamping, Caspian River swimming & wading, parachute bailout!)
 * - True gunplay (recoil climb, dynamic spread bloom, ADS zoom, 6x sniper scope + hold breath, reloads)
 * - 4 distinct class gadgets (Medkit Crate, RPG-7 Anti-Tank, Sticky C4 + Ammo, T-UGS Motion Radar)
 * - Seamless Vehicle Entry/Exit with 8-direction collider-clear search, 1P/3P modes for Tank/Jeep/Heli,
 *   3P camera wall pull-in, and true crosshair-to-3D-raycast weapon convergence!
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
  public isAdsToggled = false;
  public isCrouching = false;
  public isSprinting = false;
  public isSwimming = false;
  public isParachuting = false;
  public isHoldingBreath = false;
  public pointerLocked = false;
  public canAcceptInput: () => boolean = () => true;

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
  private mouseLeftQueued = false;
  private mouseRightQueued = false;
  private semiAutoLock = false;
  private grounded = true;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private shakeClock = 0;
  private eyeHeight = 1.68;
  private recoilPitchAccum = 0;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private hasLastMouse = false;

  // Zero-GC cached hit target, ray, collision & scratch vectors for 60–240 FPS hot loops
  private cachedHitTarget!: HitTargetSoldier;
  private tmpColRes: CircleResolveResult = { x: 0, z: 0, hit: false, normalX: 0, normalZ: 0 };
  private tmpNorm = new Vector3();
  private tmpCamDir = new Vector3();
  private tmpCamTarget = new Vector3();
  private tmpCamPos = new Vector3();
  private tmpCamPivot = new Vector3();
  private tmpAimEnd = new Vector3();
  private tmpAimTarget = new Vector3();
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
          this.forceLeaveVehicle();
          this.clearInputs();
          this.viewModel.setVisible(false);
          this.releasePointerLock();
          const bot = this.ai.bots.find((b) => b.id === attackerId);
          this.onPlayerDied?.(bot ? bot.stats.name : 'ENEMY FORCES', weaponName);
        }
      },
    };
    this.bindInputs();
  }

  /** Cleanly vacates any occupied vehicle so driverId, 1P/FLIR flags, and engine audio never leak on death/redeploy/menu! */
  public forceLeaveVehicle(): void {
    if (!this.currentVehicle) return;
    const v = this.currentVehicle;
    if (v.driverId === 'player') {
      v.driverId = null;
    }
    v.isFirstPersonCam = false;
    v.isThermalOptic = false;
    this.currentVehicle = null;
    this.audio.updateVehicleEngine('none', 0);
  }

  /** Clears all latched keyboard/mouse states so pauses, alt-tabs, or deaths NEVER leave stuck inputs! */
  public clearInputs(): void {
    this.keys.clear();
    this.mouseLeft = false;
    this.mouseRight = false;
    this.mouseLeftQueued = false;
    this.mouseRightQueued = false;
    this.semiAutoLock = false;
    this.isAdsToggled = false;
    this.isAds = false;
    this.isSprinting = false;
    this.isHoldingBreath = false;
    this.hasLastMouse = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
  }

  private bindInputs(): void {
    window.addEventListener('keydown', (e) => {
      if (!this.alive || !this.canAcceptInput()) return;
      this.keys.add(e.code);

      // Guard ALL one-shot toggle/action keys against OS key auto-repeat!
      if (e.repeat) return;

      if (e.code === 'Digit1') this.switchSlot(0);
      else if (e.code === 'Digit2') this.switchSlot(1);
      else if (e.code === 'Digit3') this.useClassGadget();
      else if (e.code === 'KeyR') this.startReload();
      else if (e.code === 'KeyG') this.throwFragGrenade();
      else if (e.code === 'KeyQ') this.trySpotTarget();
      else if (e.code === 'KeyE') this.tryToggleVehicle();
      else if (e.code === 'KeyV' && !this.currentVehicle) {
        if (!this.isSwimming) {
          this.isAdsToggled = !this.isAdsToggled;
        }
      } else if (e.code === 'KeyC') {
        if (this.currentVehicle) {
          this.currentVehicle.isFirstPersonCam = !this.currentVehicle.isFirstPersonCam;
          if (!this.currentVehicle.isFirstPersonCam) this.currentVehicle.isThermalOptic = false;
        } else if (!this.isSwimming) {
          this.isCrouching = !this.isCrouching;
        }
      } else if ((e.code === 'ControlLeft' || e.code === 'ControlRight') && !this.currentVehicle) {
        if (!this.isSwimming) {
          this.isCrouching = !this.isCrouching;
        }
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
          if (this.isSwimming) {
            // Swim boost upward onto low riverbanks
            this.velocity.y = 4.6;
          } else if (this.grounded || this.coyoteTimer > 0) {
            this.velocity.y = 7.4;
            this.grounded = false;
            this.coyoteTimer = 0;
            this.jumpBufferTimer = 0;
            this.isCrouching = false;
          } else {
            this.jumpBufferTimer = 0.12;
            const groundBelow = this.terrain.getWalkableHeightAt(this.position.x, this.position.y, this.position.z).y;
            if (this.position.y - groundBelow > 6.5) {
              this.isParachuting = !this.isParachuting;
              this.jumpBufferTimer = 0;
            }
          }
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    const isInteractiveUi = (target: EventTarget | null): boolean => {
      if (this.pointerLocked) return false;
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(
          'button, input, select, textarea, a, label, #main-menu, #deploy-screen, #pause-menu, #gameover-screen, #scoreboard, #loading-screen'
        )
      );
    };

    let lastFireDownTs = -1;
    let lastFireDownBtn = -1;

    const handleFireDown = (e: MouseEvent | PointerEvent) => {
      if (!this.alive || !this.canAcceptInput()) return;
      if (isInteractiveUi(e.target)) return;

      const btn = e.button;
      const now = e.timeStamp || performance.now();
      const isDuplicatePairedEvent = now - lastFireDownTs < 35 && btn === lastFireDownBtn;
      lastFireDownTs = now;
      lastFireDownBtn = btn;

      this.audio.unlock();
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.hasLastMouse = true;

      // Latch trigger state BEFORE requesting pointer lock so first click fires instantaneously in BOTH infantry & vehicles!
      if (btn === 0) {
        this.mouseLeft = true;
        this.mouseLeftQueued = true;
      } else if (btn === 2) {
        this.mouseRight = true;
        this.mouseRightQueued = true;
        if (
          !isDuplicatePairedEvent &&
          !this.currentVehicle &&
          this.stats.classId === 'support' &&
          this.ballistics.c4Packs.length > 0 &&
          this.keys.has('ShiftLeft')
        ) {
          this.detonateC4();
        }
      }

      if (!this.pointerLocked && !isDuplicatePairedEvent) {
        this.requestPointerLock();
      }
    };

    const handleFireUp = (e: MouseEvent | PointerEvent) => {
      if (e.button === 0 && (e.buttons & 1) === 0) {
        this.mouseLeft = false;
        this.semiAutoLock = false;
      } else if (e.button === 2 && (e.buttons & 2) === 0) {
        this.mouseRight = false;
      }
    };

    // Capture-phase window listeners for BOTH pointerdown and mousedown guarantee clicks ALWAYS fire
    // across macOS Trackpad, Magic Mouse, Safari, Chrome, Arc, and Firefox (in guns & every vehicle)!
    window.addEventListener('pointerdown', handleFireDown, true);
    window.addEventListener('mousedown', handleFireDown, true);
    window.addEventListener('pointerup', handleFireUp, true);
    window.addEventListener('mouseup', handleFireUp, true);
    window.addEventListener(
      'pointercancel',
      () => {
        this.mouseLeft = false;
        this.mouseRight = false;
        this.semiAutoLock = false;
      },
      true
    );

    window.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('mousemove', (e) => {
      if (!this.alive || !this.canAcceptInput()) return;

      // Self-heal held fire triggers if OS/browser dropped a down event across focus/pointer-lock transition
      if ((e.buttons & 1) !== 0 && !this.mouseLeft && !isInteractiveUi(e.target)) {
        this.mouseLeft = true;
        this.mouseLeftQueued = true;
      }
      if ((e.buttons & 2) !== 0 && !this.mouseRight && !isInteractiveUi(e.target)) {
        this.mouseRight = true;
        this.mouseRightQueued = true;
      }

      let rawDx = 0;
      let rawDy = 0;
      if (this.pointerLocked) {
        // Ignore only impossible macOS cursor-wrap glitches (> 700px); clamp legitimate rapid trackpad flicks cleanly!
        if (Math.abs(e.movementX) > 700 || Math.abs(e.movementY) > 700) return;
        rawDx = Math.max(-280, Math.min(280, e.movementX));
        rawDy = Math.max(-280, Math.min(280, e.movementY));
        // Seamless fallback for synthetic/remote-desktop/trackpad pointer-lock moves that emit movementX=0 with real clientX deltas
        if (rawDx === 0 && rawDy === 0 && this.hasLastMouse && (e.clientX !== this.lastMouseX || e.clientY !== this.lastMouseY)) {
          rawDx = Math.max(-280, Math.min(280, e.clientX - this.lastMouseX));
          rawDy = Math.max(-280, Math.min(280, e.clientY - this.lastMouseY));
        }
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.hasLastMouse = true;
      } else if ((e.buttons & 1) !== 0 || (e.buttons & 2) !== 0) {
        // Smooth drag-look fallback whenever pointer lock is unavailable/declined
        if (!this.hasLastMouse) {
          this.lastMouseX = e.clientX;
          this.lastMouseY = e.clientY;
          this.hasLastMouse = true;
          return;
        }
        rawDx = Math.max(-280, Math.min(280, e.clientX - this.lastMouseX));
        rawDy = Math.max(-280, Math.min(280, e.clientY - this.lastMouseY));
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      } else {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.hasLastMouse = true;
        return;
      }

      if (rawDx === 0 && rawDy === 0) return;

      // Crisp responsive FPS & vehicle sensitivity calibrated for macOS Trackpads AND gaming mice!
      const sens =
        0.0052 *
        this.settings.sensitivity *
        (this.isAds && this.getActiveWeapon().isScoped ? 0.34 : this.isAds ? 0.65 : 1.0);
      const dx = rawDx * sens;
      const dy = rawDy * sens * (this.settings.invertY ? -1 : 1);

      this.yaw += dx;
      this.pitch = Math.max(-1.42, Math.min(1.42, this.pitch + dy));

      if (this.currentVehicle) {
        if (this.currentVehicle.type === 'helicopter') {
          this.currentVehicle.yaw += dx * 0.85;
          this.currentVehicle.turretYaw = this.currentVehicle.yaw;
          this.currentVehicle.turretPitch = Math.max(-0.55, Math.min(0.28, this.currentVehicle.turretPitch - dy * 0.8));
        } else {
          this.currentVehicle.turretYaw += dx;
          this.currentVehicle.turretPitch = Math.max(-0.22, Math.min(0.45, this.currentVehicle.turretPitch - dy));
        }
      } else {
        this.viewModel.addLookSway(rawDx, rawDy);
      }
    });

    const onPointerLockChange = () => {
      const docAny = document as Document & { webkitPointerLockElement?: Element | null };
      const locked =
        document.pointerLockElement === this.canvas || docAny.webkitPointerLockElement === this.canvas;
      // Guard against async requestPointerLock() resolving after Pause, Death, Deploy, or Menu transition!
      if (locked && (!this.alive || !this.canAcceptInput())) {
        this.pointerLocked = false;
        this.releasePointerLock();
        return;
      }
      const wasLocked = this.pointerLocked;
      this.pointerLocked = locked;
      if (!locked && wasLocked) {
        this.mouseLeft = false;
        this.mouseRight = false;
        this.mouseLeftQueued = false;
        this.mouseRightQueued = false;
        this.semiAutoLock = false;
        this.hasLastMouse = false;
      }
    };
    document.addEventListener('pointerlockchange', onPointerLockChange);
    document.addEventListener('webkitpointerlockchange', onPointerLockChange);

    window.addEventListener('blur', () => this.clearInputs());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clearInputs();
    });
  }

  public requestPointerLock(): void {
    if (!this.alive || !this.canAcceptInput()) return;
    try {
      const canvasAny = this.canvas as HTMLCanvasElement & {
        requestPointerLock?: () => Promise<void> | void;
        webkitRequestPointerLock?: () => void;
      };
      // IMPORTANT: Never pass `{ unadjustedMovement: true }` — on macOS Chrome/Arc it disables trackpad acceleration
      // and drops look sensitivity by 4x–6x! Standard requestPointerLock preserves crisp native macOS movement.
      if (canvasAny.requestPointerLock) {
        const maybePromise = canvasAny.requestPointerLock();
        if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
          (maybePromise as Promise<void>)
            .then(() => {
              if (!this.alive || !this.canAcceptInput()) this.releasePointerLock();
            })
            .catch(() => {
              // Headless or browser-blocked pointer lock safely ignored
            });
        }
      } else {
        canvasAny.webkitRequestPointerLock?.();
      }
    } catch {
      // Headless or browser-blocked pointer lock safely ignored
    }
  }

  public releasePointerLock(): void {
    this.pointerLocked = false;
    try {
      const docAny = document as Document & {
        webkitPointerLockElement?: Element | null;
        webkitExitPointerLock?: () => void;
      };
      if (document.pointerLockElement) document.exitPointerLock?.();
      else if (docAny.webkitPointerLockElement) docAny.webkitExitPointerLock?.();
    } catch {
      // Ignore
    }
  }

  public spawn(pos: Vector3, yaw: number, classId: ClassId): void {
    this.stats.classId = classId;
    this.stats.alive = true;
    this.alive = true;
    this.hp = this.maxHp;

    // Ensure infantry spawn spot is collider-clear
    let sx = pos.x;
    let sz = pos.z;
    let sy = this.terrain.getHeightAt(sx, sz);
    if (!this.destruction.isCircleClear(sx, sy, sz, 1.8, 0.55, true)) {
      for (let r = 1.5; r <= 10; r += 1.5) {
        let found = false;
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI * 2) / 8;
          const cx = pos.x + Math.cos(a) * r;
          const cz = pos.z + Math.sin(a) * r;
          const cy = this.terrain.getHeightAt(cx, cz);
          if (this.destruction.isCircleClear(cx, cy, cz, 1.8, 0.55, true)) {
            sx = cx;
            sy = cy;
            sz = cz;
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }

    this.forceLeaveVehicle();
    this.position.set(sx, sy, sz);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.isAds = false;
    this.isAdsToggled = false;
    this.isCrouching = false;
    this.isSprinting = false;
    this.isSwimming = false;
    this.isParachuting = false;
    this.isReloading = false;
    this.grounded = true;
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
    this.isAdsToggled = false;
    this.viewModel.equip(this.getActiveWeapon());
  }

  public startReload(): void {
    if (this.currentVehicle || this.isReloading || this.isSwimming) return;
    const slot = this.getActiveSlot();
    if (slot.mag >= slot.def.magSize || slot.reserve <= 0) return;
    this.isReloading = true;
    this.reloadTimer = slot.def.reloadTime;
    this.isAds = false;
    this.isAdsToggled = false;
    this.audio.playReload();
  }

  public useClassGadget(): void {
    if (this.currentVehicle || this.isSwimming) return;
    const cid = this.stats.classId;

    if (cid === 'engineer') {
      this.switchSlot(2);
      return;
    }

    if (cid === 'support') {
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
    p.y = this.terrain.getWalkableHeightAt(p.x, this.position.y, p.z).y;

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
    if (this.currentVehicle || this.isSwimming || this.grenades <= 0) return;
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
      // Safe 8-direction radial exit search so players NEVER spawn trapped inside walls or bridge parapets!
      const v = this.currentVehicle;
      v.driverId = null;
      v.isFirstPersonCam = false;
      v.isThermalOptic = false;
      this.currentVehicle = null;

      const exitDist = v.radius + 1.1;
      // Local-angle priority: left, right, rear-left, rear-right, rear, front-left, front-right, front
      const relAngles = [
        -Math.PI * 0.5,
        Math.PI * 0.5,
        -Math.PI * 0.75,
        Math.PI * 0.75,
        Math.PI,
        -Math.PI * 0.25,
        Math.PI * 0.25,
        0,
      ];

      let chosenX = v.position.x - Math.cos(v.yaw) * exitDist;
      let chosenZ = v.position.z + Math.sin(v.yaw) * exitDist;
      let chosenFloorY = this.terrain.getWalkableHeightAt(chosenX, v.position.y, chosenZ).y;
      let foundDry = false;
      let foundAny = false;

      for (let i = 0; i < relAngles.length; i++) {
        const ang = v.yaw + relAngles[i];
        const cx = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, v.position.x + Math.sin(ang) * exitDist));
        const cz = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, v.position.z + Math.cos(ang) * exitDist));
        const floorY = this.terrain.getWalkableHeightAt(cx, v.position.y, cz).y;
        const checkY = v.type === 'helicopter' && v.position.y > floorY + 4 ? v.position.y : floorY;
        if (this.destruction.isCircleClear(cx, checkY, cz, 1.8, 0.52, true)) {
          const wet = this.terrain.getWaterDepthAt(cx, floorY, cz) > 1.1;
          if (!foundAny) {
            chosenX = cx;
            chosenZ = cz;
            chosenFloorY = floorY;
            foundAny = true;
          }
          if (!wet) {
            chosenX = cx;
            chosenZ = cz;
            chosenFloorY = floorY;
            foundDry = true;
            break;
          }
        }
      }
      if (!foundAny && !foundDry) {
        // Fallback: keep safe above vehicle roof if completely boxed in
        chosenX = v.position.x;
        chosenZ = v.position.z;
        chosenFloorY = Math.max(this.terrain.getWalkableHeightAt(chosenX, v.position.y, chosenZ).y, v.position.y + v.height + 0.2);
      }

      this.position.set(chosenX, v.position.y, chosenZ);
      if (v.position.y > chosenFloorY + 6.5) {
        this.isParachuting = true;
        this.grounded = false;
      } else {
        this.position.y = chosenFloorY;
        this.isParachuting = false;
        this.grounded = true;
      }

      this.yaw = v.type === 'helicopter' ? v.yaw : v.turretYaw;
      this.pitch = 0;
      this.velocity.set(0, 0, 0);
      this.isAds = false;
      this.isAdsToggled = false;
      this.isSwimming = false;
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
    this.yaw = veh.yaw;
    this.pitch = 0;
    this.isAds = false;
    this.isAdsToggled = false;
    this.isSwimming = false;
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
    this.clearInputs();
    this.isSwimming = false;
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

  /**
   * Computes the exact 3D world point under the player's center crosshair for true 1P/3P vehicle convergence!
   * Tests OBB world colliders, live enemy vehicles, and terrain height (clamped >= 14m ahead so shots never fire backward).
   */
  private computeCrosshairTargetPoint(maxDist = 240): Vector3 {
    this.camera.getViewMatrix(true);
    this.camera.getForwardRayToRef(this.tmpRay, maxDist);
    const origin = this.tmpRay.origin;
    const dir = this.tmpRay.direction.normalize();

    this.tmpAimEnd.set(
      origin.x + dir.x * maxDist,
      origin.y + dir.y * maxDist,
      origin.z + dir.z * maxDist
    );

    let bestDist = maxDist;

    // 1. OBB building/parapet/barrier colliders
    const tCol = this.destruction.raycastColliders(origin, this.tmpAimEnd);
    if (tCol >= 0) {
      const colDist = tCol * maxDist;
      if (colDist >= 14 && colDist < bestDist) {
        bestDist = colDist;
      }
    }

    // 2. Other live vehicles (enemy armor/jeeps/gunships)
    for (let i = 0; i < this.vehicles.vehicles.length; i++) {
      const veh = this.vehicles.vehicles[i];
      if (!veh.alive || veh === this.currentVehicle) continue;
      const cx = veh.position.x - origin.x;
      const cy = veh.position.y + veh.height * 0.5 - origin.y;
      const cz = veh.position.z - origin.z;
      const proj = cx * dir.x + cy * dir.y + cz * dir.z;
      if (proj < 14 || proj >= bestDist) continue;
      const perpSq = cx * cx + cy * cy + cz * cz - proj * proj;
      const hitRad = veh.radius * 1.15;
      if (perpSq <= hitRad * hitRad) {
        const hitDist = Math.max(14, proj - Math.sqrt(hitRad * hitRad - perpSq));
        if (hitDist < bestDist) bestDist = hitDist;
      }
    }

    // 3. Terrain & bridge deck ray march with binary refinement
    const steps = 28;
    let prevT = 14;
    for (let s = 1; s <= steps; s++) {
      const t = 14 + ((bestDist - 14) * s) / steps;
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      const surfY = this.terrain.getWalkableHeightAt(px, py + 1.5, pz).y;
      if (py <= surfY) {
        let lo = prevT;
        let hi = t;
        for (let b = 0; b < 3; b++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin.x + dir.x * mid;
          const my = origin.y + dir.y * mid;
          const mz = origin.z + dir.z * mid;
          if (my <= this.terrain.getWalkableHeightAt(mx, my + 1.5, mz).y) hi = mid;
          else lo = mid;
        }
        bestDist = hi;
        break;
      }
      prevT = t;
    }

    return this.tmpAimTarget.set(
      origin.x + dir.x * bestDist,
      origin.y + dir.y * bestDist,
      origin.z + dir.z * bestDist
    );
  }

  public fireCurrentWeapon(): void {
    if (this.currentVehicle || this.isReloading || this.isSwimming || this.fireCooldown > 0) return;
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
    const totalSpread =
      (spreadBase + movePen) * (this.isCrouching ? 0.72 : 1.0) * (this.isHoldingBreath ? 0.45 : 1.0);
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
    if (this.coyoteTimer > 0) this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    if (this.jumpBufferTimer > 0) this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);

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

    // Update deployed field gadgets
    this.updateDeployedGadgets(dt);

    // VEHICLE CONTROL MODE
    if (this.currentVehicle) {
      const v = this.currentVehicle;
      if (!v.alive) {
        this.forceLeaveVehicle();
        this.hp = 0;
        this.alive = false;
        this.stats.alive = false;
        this.stats.deaths++;
        this.clearInputs();
        this.releasePointerLock();
        const killerBot = v.lastAttackerId ? this.ai.bots.find((b) => b.id === v.lastAttackerId) : null;
        this.onPlayerDied?.(killerBot?.stats.name ?? 'ENEMY FORCES', v.lastWeaponName || 'VEHICLE DESTROYED');
        return;
      }

      const fwdIn = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);

      if (v.type === 'helicopter') {
        const strafeIn = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
        const climbIn =
          (this.keys.has('Space') ? 1 : 0) -
          (this.keys.has('ShiftLeft') || this.keys.has('ControlLeft') ? 1 : 0);
        const yawIn = (this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('ArrowLeft') ? 1 : 0);
        this.vehicles.flyHelicopter(v, dt, fwdIn, yawIn, climbIn, strafeIn);
        this.audio.updateVehicleEngine('helicopter', Math.min(1, v.velocity.length() / 35));
      } else {
        const steerIn = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
        this.vehicles.driveGroundVehicle(v, dt, fwdIn, steerIn, this.keys.has('ShiftLeft'));
        this.audio.updateVehicleEngine(v.type, Math.min(1, v.velocity.length() / 22));
      }

      this.position.copyFrom(v.position);

      // Update camera BEFORE firing so 3D crosshair raycast uses this exact frame's camera matrix!
      this.updateCameraTransform(dt);

      const wantPrimary = this.mouseLeft || this.mouseLeftQueued;
      const wantSecondary = this.mouseRight || this.mouseRightQueued;
      if (wantPrimary || wantSecondary) {
        const targetPt = this.computeCrosshairTargetPoint(240);
        const aimDir = this.tmpRay.direction;
        if (wantPrimary) {
          const fired = this.vehicles.fireVehiclePrimary(v, 'player', 'US', true, aimDir, targetPt);
          if (fired && v.type === 'tank') this.addScreenShake(0.55);
        }
        if (wantSecondary) {
          this.vehicles.fireVehicleSecondary(v, 'player', 'US', true, aimDir, targetPt);
        }
      }
      this.mouseLeftQueued = false;
      this.mouseRightQueued = false;
      return;
    }

    // INFANTRY MOVEMENT, SWIMMING, OBB SLIDING & GUNPLAY
    const moveFwd = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const moveRight = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const waterDepthNow = this.terrain.getWaterDepthAt(this.position.x, this.position.y, this.position.z);
    const wading = waterDepthNow > 0.35 && waterDepthNow <= 1.15;

    this.isAds = (this.mouseRight || this.isAdsToggled) && !this.isReloading && !this.isSwimming;
    this.isSprinting =
      this.keys.has('ShiftLeft') && moveFwd > 0 && !this.isAds && !this.isCrouching && !this.isSwimming;
    this.isHoldingBreath = this.isAds && Boolean(this.getActiveWeapon().isScoped) && this.keys.has('ShiftLeft');

    let baseSpeed = this.isSwimming
      ? 3.8
      : this.isSprinting
      ? 8.8
      : this.isCrouching
      ? 3.2
      : this.isAds
      ? 3.6
      : 5.8;
    if (wading && !this.isSwimming) {
      baseSpeed *= 0.78;
    }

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

    const accel = this.isSwimming ? 7 : this.grounded ? 14 : 4;
    this.velocity.x += (wishX * baseSpeed - this.velocity.x) * Math.min(1, dt * accel);
    this.velocity.z += (wishZ * baseSpeed - this.velocity.z) * Math.min(1, dt * accel);

    const oldX = this.position.x;
    const oldZ = this.position.z;
    const rawNextX = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, oldX + this.velocity.x * dt));
    const rawNextZ = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, oldZ + this.velocity.z * dt));

    // 1. Exact OBB + Cylinder sliding collisions (buildings, rotated walls, parapets, crates, boulders, trees)
    const entH = this.isCrouching ? 1.25 : 1.8;
    const colRes = this.destruction.resolveCircleCollisions(
      rawNextX,
      this.position.y,
      rawNextZ,
      entH,
      0.46,
      this.tmpColRes,
      false,
      true
    );
    let px = colRes.x;
    let pz = colRes.z;
    if (colRes.hit) {
      const vn = this.velocity.x * colRes.normalX + this.velocity.z * colRes.normalZ;
      if (vn < 0) {
        this.velocity.x -= vn * colRes.normalX;
        this.velocity.z -= vn * colRes.normalZ;
      }
    }

    // 2. Solid live-vehicle collision pushout (infantry never walk through tanks, Humvees, or gunships!)
    for (let i = 0; i < this.vehicles.vehicles.length; i++) {
      const veh = this.vehicles.vehicles[i];
      if (!veh.alive) continue;
      if (this.position.y > veh.position.y + veh.height + 0.3 || this.position.y + entH < veh.position.y - 0.3) {
        continue;
      }
      const minR = (veh.type === 'tank' ? 2.35 : veh.type === 'jeep' ? 1.55 : 3.2) + 0.46;
      const dx = px - veh.position.x;
      const dz = pz - veh.position.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minR * minR) {
        const d = Math.sqrt(dSq);
        const nx = d > 1e-4 ? dx / d : 1;
        const nz = d > 1e-4 ? dz / d : 0;
        px = veh.position.x + nx * minR;
        pz = veh.position.z + nz * minR;
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.velocity.x -= vn * nx;
          this.velocity.z -= vn * nz;
        }
      }
    }

    // 3. Steep cliff slope clamp: slide along contour instead of scaling 75° vertical mountains!
    const candFloorY = this.terrain.getWalkableHeightAt(px, this.position.y, pz).y;
    const norm = this.terrain.getNormalAtToRef(px, pz, this.tmpNorm, this.position.y);
    if (this.grounded && !this.isSwimming && norm.y < 0.65 && candFloorY > this.position.y + 0.12) {
      const stepX = px - oldX;
      const stepZ = pz - oldZ;
      const hLen = Math.hypot(norm.x, norm.z);
      if (hLen > 1e-4) {
        const downX = norm.x / hLen;
        const downZ = norm.z / hLen;
        const intoSlope = stepX * downX + stepZ * downZ;
        if (intoSlope < 0) {
          px = oldX + stepX - downX * intoSlope;
          pz = oldZ + stepZ - downZ * intoSlope;
        }
      }
    }

    this.position.x = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, px));
    this.position.z = Math.max(-MAP_HALF + 14, Math.min(MAP_HALF - 14, pz));

    // 4. Context-aware floor height & Caspian River swimming physics!
    const walkSurf = this.terrain.getWalkableHeightAt(this.position.x, this.position.y, this.position.z);
    const floorY = walkSurf.y;
    const waterDepth = this.terrain.getWaterDepthAt(this.position.x, this.position.y, this.position.z);

    if (waterDepth > 0.95) {
      this.isSwimming = true;
      this.isParachuting = false;
      this.isCrouching = false;
      this.isSprinting = false;
      this.isAds = false;
      this.isAdsToggled = false;
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;

      const targetSwimY = this.terrain.waterLevel - 1.10 + (this.keys.has('Space') ? 0.38 : 0);
      this.velocity.y += (targetSwimY - this.position.y) * 16.5 * dt;
      this.velocity.y *= Math.pow(0.03, dt);
      this.position.y += this.velocity.y * dt;
      if (this.position.y < floorY) {
        this.position.y = floorY;
        this.velocity.y = Math.max(0, this.velocity.y);
      }
    } else {
      this.isSwimming = false;
      const grav = this.isParachuting ? 3.8 : 20.5;
      this.velocity.y -= grav * dt;
      if (this.isParachuting && this.velocity.y < -4.2) {
        this.velocity.y = -4.2;
      }
      this.position.y += this.velocity.y * dt;
      if (this.position.y <= floorY) {
        this.position.y = floorY;
        this.velocity.y = 0;
        this.grounded = true;
        this.coyoteTimer = 0.1;
        this.isParachuting = false;
        if (this.jumpBufferTimer > 0) {
          this.velocity.y = 7.4;
          this.grounded = false;
          this.coyoteTimer = 0;
          this.jumpBufferTimer = 0;
          this.isCrouching = false;
        }
      } else {
        this.grounded = false;
      }
    }

    // Strict simulation invariant guard: never allow NaN/Infinity coordinates or velocities
    if (
      !Number.isFinite(this.position.x) ||
      !Number.isFinite(this.position.y) ||
      !Number.isFinite(this.position.z) ||
      !Number.isFinite(this.velocity.x) ||
      !Number.isFinite(this.velocity.y) ||
      !Number.isFinite(this.velocity.z)
    ) {
      const safeX = -215;
      const safeZ = 152;
      this.position.set(safeX, this.terrain.getHeightAt(safeX, safeZ) + 0.1, safeZ);
      this.velocity.set(0, 0, 0);
      this.grounded = true;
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

    // Firing input (disabled while swimming or reloading; honors single-frame tap-click buffer!)
    const wantFire = this.mouseLeft || this.mouseLeftQueued;
    if (wantFire && !this.isReloading && !this.isSwimming) {
      const def = this.getActiveWeapon();
      if (def.fireMode === 'AUTO') {
        this.fireCurrentWeapon();
      } else if (!this.semiAutoLock) {
        this.fireCurrentWeapon();
        this.semiAutoLock = this.mouseLeft;
      }
    }
    this.mouseLeftQueued = false;
    this.mouseRightQueued = false;

    // Smooth crosshair spread decay
    const targetSpread =
      (this.isAds ? this.getActiveWeapon().adsSpread : this.getActiveWeapon().hipSpread) +
      Math.hypot(this.velocity.x, this.velocity.z) * 0.002;
    this.currentSpread += (targetSpread - this.currentSpread) * Math.min(1, dt * 10);

    // Hide 3D viewmodel cleanly during sniper 6x scope OR swimming!
    const scopedActive = this.isAds && Boolean(this.getActiveWeapon().isScoped);
    this.viewModel.setVisible(!scopedActive && !this.isSwimming);

    const hSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const reloadProg = this.isReloading ? 1 - this.reloadTimer / this.getActiveWeapon().reloadTime : 0;
    this.viewModel.update(dt, hSpeed, this.isSprinting, this.isAds, this.isReloading, reloadProg);

    this.updateCameraTransform(dt);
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
          if (
            bot.alive &&
            bot.stats.team === 'US' &&
            bot.hp < bot.maxHp &&
            Vector3.Distance(bot.position, g.position) < 6.5
          ) {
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
    // Always enforce level world horizon (never let Babylon TargetCamera upVector accumulate roll tilt!)
    this.camera.upVector.set(0, 1, 0);
    const trauma = this.screenShake * this.screenShake;
    this.shakeClock += dt * 38;
    const shakeX =
      trauma * (Math.sin(this.shakeClock * 1.13) * 0.65 + Math.cos(this.shakeClock * 2.41) * 0.35) * 0.18;
    const shakeY =
      trauma * (Math.cos(this.shakeClock * 1.37) * 0.65 + Math.sin(this.shakeClock * 2.89) * 0.35) * 0.18;

    if (this.currentVehicle) {
      const v = this.currentVehicle;
      if (v.type === 'tank' && v.isFirstPersonCam) {
        // 1st-Person Tank Gunner Ballistic Optic (FOV 38°)
        const cosP = Math.cos(v.turretPitch);
        this.tmpCamDir.set(Math.sin(v.turretYaw) * cosP, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cosP);
        this.camera.position.set(
          v.position.x + this.tmpCamDir.x * 2.2 + shakeX * 0.35,
          v.position.y + 2.55 + this.tmpCamDir.y * 2.2 + shakeY * 0.35,
          v.position.z + this.tmpCamDir.z * 2.2
        );
        this.tmpCamTarget.set(
          this.camera.position.x + this.tmpCamDir.x * 60,
          this.camera.position.y + this.tmpCamDir.y * 60,
          this.camera.position.z + this.tmpCamDir.z * 60
        );
        this.camera.setTarget(this.tmpCamTarget);
        this.camera.fov += ((38 * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 12);
      } else if (v.type === 'jeep' && v.isFirstPersonCam) {
        // 1st-Person Humvee / GAZ Tigr Roof .50 Cal Gunner Sight (FOV 54°)
        const cosP = Math.cos(v.turretPitch);
        this.tmpCamDir.set(Math.sin(v.turretYaw) * cosP, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cosP);
        this.camera.position.set(
          v.position.x + this.tmpCamDir.x * 0.4 + shakeX * 0.4,
          v.position.y + 2.65 + this.tmpCamDir.y * 0.4 + shakeY * 0.4,
          v.position.z + this.tmpCamDir.z * 0.4
        );
        this.tmpCamTarget.set(
          this.camera.position.x + this.tmpCamDir.x * 60,
          this.camera.position.y + this.tmpCamDir.y * 60,
          this.camera.position.z + this.tmpCamDir.z * 60
        );
        this.camera.setTarget(this.tmpCamTarget);
        this.camera.fov += ((54 * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 12);
      } else if (v.type === 'helicopter' && v.isFirstPersonCam) {
        // 1st-Person Attack Helicopter Chin-Gunner / Cockpit View!
        const cosP = Math.cos(v.turretPitch);
        this.tmpCamDir.set(Math.sin(v.yaw) * cosP, Math.sin(v.turretPitch), Math.cos(v.yaw) * cosP);
        this.camera.position.set(
          v.position.x + Math.sin(v.yaw) * 3.8 + shakeX * 0.35,
          v.position.y + 1.55 + shakeY * 0.35,
          v.position.z + Math.cos(v.yaw) * 3.8
        );
        this.tmpCamTarget.set(
          this.camera.position.x + this.tmpCamDir.x * 80,
          this.camera.position.y + this.tmpCamDir.y * 80,
          this.camera.position.z + this.tmpCamDir.z * 80
        );
        this.camera.setTarget(this.tmpCamTarget);
        this.camera.fov += (((this.settings.fov - 4) * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 10);
      } else {
        // Cinematic Battlefield 3rd-person chase camera with wall pull-in collision raycast (ALL 3 Vehicles!)
        const followYaw = v.type === 'helicopter' ? v.yaw : v.turretYaw;
        const sinF = Math.sin(followYaw);
        const cosF = Math.cos(followYaw);
        const dist = v.type === 'helicopter' ? 18.2 : v.type === 'tank' ? 10.6 : 8.2;
        const lift = v.type === 'helicopter' ? 6.95 : v.type === 'tank' ? 5.15 : 3.65;
        const sideOff = v.type === 'tank' ? 0.95 : v.type === 'jeep' ? 1.35 : 0;
        const cx = v.position.x - sinF * dist + cosF * sideOff;
        const cz = v.position.z - cosF * dist - sinF * sideOff;
        let cy = v.position.y + lift;
        const minCamY = this.terrain.getWalkableHeightAt(cx, v.position.y + 2.0, cz).y + 1.5;
        if (cy < minCamY) cy = minCamY;

        this.tmpCamPivot.set(v.position.x, v.position.y + 2.2, v.position.z);
        this.tmpCamPos.set(cx, cy, cz);

        // Pull 3P camera cleanly forward of any obstructing building/wall/parapet!
        const tWall = this.destruction.raycastColliders(this.tmpCamPivot, this.tmpCamPos);
        if (tWall >= 0) {
          const pull = Math.max(0.24, tWall * 0.85);
          Vector3.LerpToRef(this.tmpCamPivot, this.tmpCamPos, pull, this.tmpCamPos);
        }

        this.camera.position.set(
          this.tmpCamPos.x + shakeX * 0.45,
          this.tmpCamPos.y + shakeY * 0.45,
          this.tmpCamPos.z
        );
        const pitchDrop = v.type === 'helicopter' ? Math.sin(v.turretPitch) * 20 : Math.sin(v.turretPitch) * 14;
        const lookY = v.type === 'helicopter' ? 4.45 : v.type === 'tank' ? 1.85 : 1.65;
        this.tmpCamTarget.set(v.position.x + sinF * 22, v.position.y + lookY + pitchDrop, v.position.z + cosF * 22);
        this.camera.setTarget(this.tmpCamTarget);
        const boostFov = v.isBoosting ? 6.5 : 0;
        this.camera.fov +=
          (((this.settings.fov + 4 + boostFov) * Math.PI) / 180 - this.camera.fov) * Math.min(1, dt * 8);
      }
      return;
    }

    // First-person Infantry camera (keep rotation.z strictly 0 so TargetCamera upVector stays permanently level!)
    const targetEye = this.isCrouching ? 1.12 : 1.68;
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, dt * 12);

    this.camera.position.set(this.position.x + shakeX, this.position.y + this.eyeHeight + shakeY, this.position.z);
    this.camera.rotation.set(this.pitch + shakeY * 0.25, this.yaw + shakeX * 0.25, 0);

    const targetFovDeg = this.isAds
      ? this.getActiveWeapon().adsFov
      : this.isSprinting
      ? this.settings.fov + 6
      : this.settings.fov;
    const targetFovRad = (targetFovDeg * Math.PI) / 180;
    this.camera.fov += (targetFovRad - this.camera.fov) * Math.min(1, dt * 14);
  }
}
