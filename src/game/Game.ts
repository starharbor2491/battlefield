import {
  CascadedShadowGenerator,
  Color3,
  Color4,
  ColorCurves,
  DefaultRenderingPipeline,
  DirectionalLight,
  Engine,
  FreeCamera,
  HDRCubeTexture,
  HemisphericLight,
  ImageProcessingConfiguration,
  Scene,
  SceneInstrumentation,
  Vector3,
} from '@babylonjs/core';
import { AISystem } from './AISystem';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  ClassId,
  GamePhase,
  GameSettings,
  HQ_SPAWNS,
  OBJECTIVES,
  VehicleType,
  WEAPONS,
} from './Config';
import { ConquestMode } from './ConquestMode';
import { DestructionSystem } from './DestructionSystem';
import { HUDController } from './HUDController';
import { PlayerController } from './PlayerController';
import { TerrainSystem } from './TerrainSystem';
import { VehicleSystem } from './VehicleSystem';
import { VFXSystem } from './VFXSystem';
import { ViewModelSystem } from './ViewModelSystem';
import { WeaponBallistics } from './WeaponBallistics';
import { WorldBuilder } from './WorldBuilder';

/**
 * BATTLEFIELD: IRON HORIZON — Master Babylon.js Combined-Arms Engine
 * Optimized for hyperrealistic 60–240 FPS rendering on Apple Silicon MacBooks and desktop GPUs.
 * Purely skill-based, instant-deploy Conquest Large with zero persistent storage or accounts.
 */
export class BattlefieldGame {
  public engine: Engine;
  public scene: Scene;
  public camera: FreeCamera;
  public phase: GamePhase = 'LOADING';

  public settings: GameSettings = {
    quality: 'high',
    sensitivity: 1.2,
    fov: 78,
    volume: 0.75,
    invertY: false,
  };

  public audio: AudioManager;
  public assets!: AssetManager;
  public terrain!: TerrainSystem;
  public vfx!: VFXSystem;
  public destruction!: DestructionSystem;
  public world!: WorldBuilder;
  public conquest!: ConquestMode;
  public ballistics!: WeaponBallistics;
  public vehicles!: VehicleSystem;
  public ai!: AISystem;
  public viewModel!: ViewModelSystem;
  public player!: PlayerController;
  public hud!: HUDController;

  private sunLight!: DirectionalLight;
  private hemiLight!: HemisphericLight;
  private csm: CascadedShadowGenerator | null = null;
  private pipeline: DefaultRenderingPipeline | null = null;
  private instrumentation!: SceneInstrumentation;
  private elapsedSec = 0;
  private menuOrbitAngle = -2.35;
  private scoreboardOpen = false;
  private smoothedFps = 60;
  private lastThermalState = false;

  constructor(private canvas: HTMLCanvasElement) {
    this.engine = new Engine(canvas, true, {
      preserveDrawingBuffer: false,
      stencil: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.engine.enableOfflineSupport = false;

    this.scene = new Scene(this.engine);
    // CRITICAL: Detach Babylon's built-in InputManager from renderCanvas so it NEVER calls evt.preventDefault()
    // on pointerdown (which suppresses compatibility mousedown events on Safari/macOS Chrome trackpads!)
    this.scene.preventDefaultOnPointerDown = false;
    this.scene.preventDefaultOnPointerUp = false;
    this.scene.detachControl();

    this.instrumentation = new SceneInstrumentation(this.scene);
    this.instrumentation.captureFrameTime = false;
    this.instrumentation.captureRenderTime = false;
    this.instrumentation.captureInterFrameTime = false;
    this.instrumentation.captureActiveMeshesEvaluationTime = false;
    this.instrumentation.captureRenderTargetsRenderTime = false;
    this.scene.clearColor = new Color4(0.68, 0.73, 0.77, 1);
    this.scene.collisionsEnabled = false;
    this.scene.fogMode = Scene.FOGMODE_EXP2;
    this.scene.fogColor = new Color3(0.68, 0.73, 0.77);
    this.scene.fogDensity = 0.00215;

    this.camera = new FreeCamera('main_cam', new Vector3(-60, 38, -80), this.scene);
    this.camera.minZ = 0.08;
    this.camera.maxZ = 1800;
    this.camera.fov = (this.settings.fov * Math.PI) / 180;
    this.camera.setTarget(new Vector3(4, 5, -4));

    this.audio = new AudioManager();

    this.hud = new HUDController(this.scene, this.settings, {
      onEnterDeploy: () => {
        this.audio.unlock();
        this.setPhase('DEPLOY');
      },
      onDeployNow: (classId, spawnId) => {
        this.audio.unlock();
        this.deployPlayer(classId, spawnId);
      },
      onResume: () => {
        this.setPhase('PLAYING');
        this.player.requestPointerLock();
      },
      onRedeploy: () => {
        this.player.forceLeaveVehicle();
        this.player.clearInputs();
        this.syncThermalPostFX(false);
        this.player.alive = false;
        this.player.stats.alive = false;
        this.viewModel.setVisible(false);
        this.setPhase('DEPLOY');
      },
      onReturnMenu: () => {
        this.player.forceLeaveVehicle();
        this.player.clearInputs();
        this.syncThermalPostFX(false);
        this.player.alive = false;
        this.player.stats.alive = false;
        this.viewModel.setVisible(false);
        this.setPhase('MENU');
      },
      onPlayAgain: () => {
        this.resetMatch();
        this.setPhase('DEPLOY');
      },
      onSettingsChanged: () => {
        this.audio.setVolume(this.settings.volume);
        this.applyGraphicsQuality();
      },
    });

    window.addEventListener('resize', () => this.engine.resize());
    window.addEventListener('keydown', (e) => this.handleGlobalKeys(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Tab') {
        this.scoreboardOpen = false;
        if (this.phase === 'PLAYING') {
          this.hud.setScoreboardVisible(false, this.conquest, this.player, this.ai);
        }
      }
    });
    const closeScoreboardOnFocusLoss = () => {
      if (this.scoreboardOpen) {
        this.scoreboardOpen = false;
        this.hud.setScoreboardVisible(false, this.conquest, this.player, this.ai);
      }
    };
    window.addEventListener('blur', closeScoreboardOnFocusLoss);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) closeScoreboardOnFocusLoss();
    });
  }

  public async init(): Promise<void> {
    this.hud.setPhase('LOADING');
    this.hud.setLoadingProgress(5, 'CONFIGURING HYPERREALISTIC PBR & HDRI LIGHTING...');

    this.setupLightingAndIBL();

    this.assets = new AssetManager(this.scene);
    await this.assets.loadAll((pct, label) => this.hud.setLoadingProgress(pct, label));

    this.hud.setLoadingProgress(96, 'BUILDING CASPIAN VALLEY & COMBINED-ARMS FLEET...');

    this.terrain = new TerrainSystem(this.scene, this.assets);
    this.vfx = new VFXSystem(this.scene);
    this.destruction = new DestructionSystem(this.scene, this.terrain, this.vfx, this.audio);

    this.world = new WorldBuilder(this.scene, this.assets, this.terrain, this.destruction, this.vfx);
    this.world.build();

    this.conquest = new ConquestMode(this.scene, this.terrain, this.world.shadowCasters, this.destruction);
    this.ballistics = new WeaponBallistics(this.scene, this.assets, this.terrain, this.destruction, this.vfx, this.audio);

    this.vehicles = new VehicleSystem(
      this.scene,
      this.assets,
      this.terrain,
      this.destruction,
      this.vfx,
      this.audio,
      this.ballistics,
      this.world.shadowCasters
    );

    this.ai = new AISystem(
      this.scene,
      this.assets,
      this.terrain,
      this.destruction,
      this.conquest,
      this.vehicles,
      this.ballistics,
      this.audio,
      this.world.shadowCasters
    );

    this.viewModel = new ViewModelSystem(this.scene, this.camera, this.assets);
    this.viewModel.setVisible(false);

    this.player = new PlayerController(
      this.scene,
      this.camera,
      this.canvas,
      this.settings,
      this.assets,
      this.terrain,
      this.destruction,
      this.vehicles,
      this.ai,
      this.ballistics,
      this.viewModel,
      this.audio
    );
    this.player.canAcceptInput = () => this.phase === 'PLAYING';

    // Wire high-impact Battlefield events
    this.player.onScoreEvent = (label, pts, isKill) => {
      this.player.addScore(pts);
      this.hud.pushScoreEvent(label, pts, isKill);
    };
    this.player.onBanner = (k, t, alert) => this.hud.showCenterBanner(k, t, alert);
    this.player.onPlayerDied = (killer, weapon) => {
      this.conquest.deductTicket('US', 1);
      this.hud.pushKillFeed(killer, 'RU', this.player.stats.name, 'US', weapon, false);
      this.hud.showCenterBanner('KILLED IN ACTION', `ELIMINATED BY ${killer} [${weapon}]`, true);
      this.scheduleMatchTimer(() => {
        if (this.phase === 'PLAYING' && !this.player.alive) {
          this.setPhase('DEPLOY');
        }
      }, 2200);
    };
    this.player.onCallAirstrike = (targetPos) => {
      const ok = this.world.callAirstrike(targetPos);
      if (ok) this.audio.playJetFlyby();
      return ok;
    };
    this.player.onDetonateC4 = () => {
      const { allSoldiers, vehTargets } = this.buildCombatTargets();
      return this.ballistics.detonateC4('player', allSoldiers, vehTargets, this.player.position, (amt) =>
        this.player.addScreenShake(amt)
      );
    };

    this.destruction.setCallbacks(
      () => {
        this.hud.showCenterBanner('LEVOLUTION EVENT', 'COMM TOWER DESTROYED — SECTOR E ALTERED', true, true);
        if (this.player.alive) {
          this.player.addScore(500);
          this.hud.pushScoreEvent('LEVOLUTION TRIGGERED', 500, true);
        }
      },
      (amt) => this.player.addScreenShake(amt)
    );

    this.setupCascadedShadowsAndPostFX();
    this.applyGraphicsQuality();

    // Preload ALL 6 first-person weapons + optics and force synchronous WebGL shader compilation
    // AFTER one hidden pipeline warm-up frame so CSM & ACES defines match 100% and tanks/rifles NEVER miss Frame 1!
    this.hud.setLoadingProgress(98, 'PRECOMPILING PBR WEAPON & ARMOR SHADERS...');
    await this.viewModel.preloadAll();
    this.viewModel.setVisible(true);
    this.viewModel.equip(WEAPONS.m416);
    this.scene.render();
    for (const v of this.vehicles.vehicles) {
      for (const m of v.meshes) {
        if (m.isEnabled()) m.alwaysSelectAsActiveMesh = true;
      }
    }
    await this.assets.precompileMeshes(this.scene.meshes);
    this.scene.render();
    this.viewModel.setVisible(false);
    for (const v of this.vehicles.vehicles) {
      for (const m of v.meshes) {
        m.alwaysSelectAsActiveMesh = false;
      }
    }

    this.exposeDebugHarness();

    this.hud.setLoadingProgress(100, 'READY FOR DEPLOYMENT');
    this.setPhase('MENU');

    this.engine.runRenderLoop(() => this.tick());
  }

  private setupLightingAndIBL(): void {
    // Real Poly Haven 1K Outdoor Warzone HDRI for physically accurate metallic & glass reflections!
    try {
      const hdrTex = new HDRCubeTexture('./textures/env_sky.hdr', this.scene, 64, false, true, false, true);
      this.scene.environmentTexture = hdrTex;
      this.scene.environmentIntensity = 0.82;
    } catch (e) {
      console.warn('[Game] HDRI fallback active:', e);
    }

    // Iconic BF3/BF4 Caspian Border Golden-Hour NE quartering-front backlighting (synced 1:1 with TerrainSystem.sunDirection!)
    this.sunLight = new DirectionalLight('sun_light', new Vector3(-0.56, -0.23, -0.79).normalize(), this.scene);
    this.sunLight.position = new Vector3(145, 72, 205);
    this.sunLight.diffuse = new Color3(1.0, 0.84, 0.62);
    this.sunLight.specular = new Color3(1.0, 0.88, 0.68);
    this.sunLight.intensity = 4.10;

    // Cool sky + warm earth hemisphere fill for rich golden-hour shadow/highlight contrast without black crush!
    this.hemiLight = new HemisphericLight('hemi_fill', new Vector3(0, 1, 0), this.scene);
    this.hemiLight.diffuse = new Color3(0.48, 0.66, 0.92);
    this.hemiLight.groundColor = new Color3(0.32, 0.28, 0.21);
    this.hemiLight.intensity = 0.58;
  }

  private setupCascadedShadowsAndPostFX(): void {
    // 2048px 2-Cascade Shadow Maps — crisp shadows with natural sky-bounce fill (no pitch-black shadow crush!)
    this.csm = new CascadedShadowGenerator(2048, this.sunLight);
    this.csm.numCascades = 2;
    this.csm.stabilizeCascades = true;
    this.csm.lambda = 0.76;
    this.csm.shadowMaxZ = 165;
    this.csm.cascadeBlendPercentage = 0.14;
    this.csm.bias = 0.0007;
    this.csm.normalBias = 0.018;
    this.csm.darkness = 0.26;
    this.csm.filteringQuality = CascadedShadowGenerator.QUALITY_MEDIUM;

    for (const m of this.world.shadowCasters) {
      this.csm.addShadowCaster(m, false);
    }

    // Cinematic Battlefield ACES Filmic Rendering Pipeline
    const pipe = new DefaultRenderingPipeline('bf_cinematic_pipe', true, this.scene, [this.camera]);
    pipe.fxaaEnabled = true;
    pipe.samples = 2;

    // ACES Filmic Tone Mapping + BF3/BF4 cool-cobalt shadow / warm-amber highlight grade!
    pipe.imageProcessingEnabled = true;
    pipe.imageProcessing.toneMappingEnabled = true;
    pipe.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    pipe.imageProcessing.exposure = 1.08;
    pipe.imageProcessing.contrast = 1.18;

    const curves = new ColorCurves();
    curves.shadowsHue = 216;
    curves.shadowsDensity = 24;
    curves.highlightsHue = 34;
    curves.highlightsDensity = 24;
    curves.globalSaturation = 12;
    pipe.imageProcessing.colorCurvesEnabled = true;
    pipe.imageProcessing.colorCurves = curves;

    // HDR Bloom on explosions, muzzle flashes, tracers & golden sun glints
    pipe.bloomEnabled = true;
    pipe.bloomThreshold = 0.88;
    pipe.bloomWeight = 0.30;
    pipe.bloomKernel = 48;
    pipe.bloomScale = 0.5;

    // Crisp sharpening for PBR bark, cliff strata, asphalt & gunmetal
    pipe.sharpenEnabled = true;
    pipe.sharpen.edgeAmount = 0.22;
    pipe.sharpen.colorAmount = 1.0;

    this.pipeline = pipe;
  }

  /**
   * True White-Hot BF4 FLIR Thermal Imaging:
   * Drops ambient/sun/IBL illumination so cold concrete, sandbags & terrain fall into dark slate monochrome
   * while live soldiers, hot vehicle armor/engines, and active explosions blaze incandescent white-hot!
   */
  private syncThermalPostFX(active: boolean): void {
    if (active === this.lastThermalState || !this.pipeline) return;
    this.lastThermalState = active;
    const ip = this.pipeline.imageProcessing;
    const curves = ip.colorCurves;
    this.terrain?.setThermalMode(active);
    this.ai?.setThermalMode(active);
    this.vehicles?.setThermalMode(active);
    this.vfx?.setThermalMode(active);

    if (active) {
      this.sunLight.intensity = 0.78;
      this.hemiLight.intensity = 0.38;
      this.scene.environmentIntensity = 0.28;
      this.scene.fogColor.set(0.08, 0.10, 0.09);
      ip.exposure = 0.92;
      ip.contrast = 1.54;
      if (curves) {
        curves.globalSaturation = -100;
        curves.highlightsHue = 138;
        curves.highlightsDensity = 10;
        curves.shadowsHue = 152;
        curves.shadowsDensity = 16;
      }
    } else {
      this.sunLight.intensity = 4.10;
      this.hemiLight.intensity = 0.58;
      this.scene.environmentIntensity = 0.82;
      this.scene.fogColor.set(0.68, 0.73, 0.77);
      ip.exposure = 1.08;
      ip.contrast = 1.18;
      if (curves) {
        curves.globalSaturation = 12;
        curves.highlightsHue = 34;
        curves.highlightsDensity = 24;
        curves.shadowsHue = 216;
        curves.shadowsDensity = 24;
      }
    }
  }

  public applyGraphicsQuality(): void {
    const q = this.settings.quality;
    const dpr = window.devicePixelRatio || 1;
    // Monotonic hardware scaling across both 1x monitors & 2x Retina MacBooks (no DPR inversion on Low/Med!)
    if (q === 'low') {
      this.engine.setHardwareScalingLevel(1.25);
      if (this.pipeline) {
        this.pipeline.bloomEnabled = false;
        this.pipeline.sharpenEnabled = false;
        this.pipeline.samples = 1;
      }
      if (this.csm) this.csm.filteringQuality = CascadedShadowGenerator.QUALITY_LOW;
    } else if (q === 'medium') {
      this.engine.setHardwareScalingLevel(1.0);
      if (this.pipeline) {
        this.pipeline.bloomEnabled = true;
        this.pipeline.sharpenEnabled = false;
        this.pipeline.samples = 2;
      }
      if (this.csm) this.csm.filteringQuality = CascadedShadowGenerator.QUALITY_MEDIUM;
    } else {
      // HIGH: razor-crisp Retina cap at 1.5x max + 2x MSAA + FXAA so M1/M2/M3/M4 MacBooks scream at 120-240 FPS!
      this.engine.setHardwareScalingLevel(1 / Math.min(dpr, 1.5));
      if (this.pipeline) {
        this.pipeline.bloomEnabled = true;
        this.pipeline.sharpenEnabled = true;
        this.pipeline.samples = 2;
      }
      if (this.csm) this.csm.filteringQuality = CascadedShadowGenerator.QUALITY_MEDIUM;
    }
  }

  public setPhase(phase: GamePhase): void {
    this.phase = phase;
    this.hud.setPhase(phase);
    if (phase !== 'PLAYING') {
      this.scoreboardOpen = false;
      this.syncThermalPostFX(false);
      this.player?.clearInputs();
      this.player?.releasePointerLock();
      this.audio.updateVehicleEngine('none', 0);
    }
    if (phase === 'DEPLOY' && this.conquest && this.terrain && this.ai && this.vehicles) {
      this.hud.updateDeployScreen(this.conquest, this.terrain, this.ai, this.vehicles, 1);
    }
  }

  public deployPlayer(classId: ClassId, spawnId: string): void {
    let sx = HQ_SPAWNS.US.x + 6;
    let sz = HQ_SPAWNS.US.z + 6;
    let yaw = HQ_SPAWNS.US.yaw;
    let deployVehType: VehicleType | null = null;

    if (spawnId === 'VEH_TANK') deployVehType = 'tank';
    else if (spawnId === 'VEH_JEEP') deployVehType = 'jeep';
    else if (spawnId === 'VEH_HELI') deployVehType = 'helicopter';
    else if (spawnId === 'VEH_JET') deployVehType = 'jet';

    if (deployVehType) {
      // Prefer unmanned US vehicles staged inside US HQ staging yard (< 58m), then unmanned anywhere,
      // then reclaim an AI-driven friendly vehicle so a human player deploying into armor/air ALWAYS gets their vehicle!
      const avail =
        this.vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === 'US' &&
            v.type === deployVehType &&
            !v.driverId &&
            Math.hypot(v.position.x - HQ_SPAWNS.US.x, v.position.z - HQ_SPAWNS.US.z) < 58
        ) ??
        this.vehicles.vehicles.find(
          (v) => v.alive && v.homeTeam === 'US' && v.type === deployVehType && !v.driverId
        ) ??
        this.vehicles.vehicles.find(
          (v) => v.alive && v.homeTeam === 'US' && v.type === deployVehType && v.driverId !== 'player'
        );
      if (avail) {
        if (avail.driverId && avail.driverId !== 'player') {
          const botDriver = this.ai.bots.find((b) => b.id === avail.driverId);
          if (botDriver) {
            botDriver.vehicle = null;
          }
          avail.driverId = null;
        }
        this.player.spawn(avail.position.clone(), avail.yaw, classId);
        this.player.enterVehicle(avail);
        this.setPhase('PLAYING');
        this.player.requestPointerLock();
        this.hud.showCenterBanner(
          deployVehType === 'jet'
            ? 'AIRFIELD D // STRIKE FIGHTER'
            : deployVehType === 'helicopter'
            ? 'AIRBORNE // ATTACK GUNSHIP'
            : 'ARMOR DEPLOYED',
          `${avail.name} — COMMANDING SECTOR ADVANCE`
        );
        return;
      }
    }

    if (spawnId.startsWith('OBJ_')) {
      const flagId = spawnId.slice(4);
      const obj = this.conquest.objectives.find((o) => o.def.id === flagId && o.owner === 'US');
      if (obj) {
        const ang = Math.random() * Math.PI * 2;
        sx = obj.def.x + Math.cos(ang) * 9;
        sz = obj.def.z + Math.sin(ang) * 9;
        yaw = Math.atan2(4 - sx, -4 - sz);
      }
    }

    this.player.spawn(new Vector3(sx, 0, sz), yaw, classId);
    this.setPhase('PLAYING');
    this.player.requestPointerLock();
    this.hud.showCenterBanner('DEPLOYED // CONQUEST LARGE', `CLASS: ${classId.toUpperCase()} — CAPTURE OBJECTIVES A–E`);
  }

  private matchTimers = new Set<number>();

  private scheduleMatchTimer(fn: () => void, ms: number): void {
    const tid = window.setTimeout(() => {
      this.matchTimers.delete(tid);
      fn();
    }, ms);
    this.matchTimers.add(tid);
  }

  private resetMatch(): void {
    for (const tid of this.matchTimers) {
      window.clearTimeout(tid);
    }
    this.matchTimers.clear();
    this.audio.cancelPendingEffects();
    this.player.forceLeaveVehicle();
    this.syncThermalPostFX(false);
    this.ballistics.reset();
    this.vfx.clearActiveDebris();
    this.vfx.clearRubble();
    this.conquest.reset();
    this.destruction.reset();
    this.terrain.resetCraters();
    this.vehicles.reset();
    this.ai.reset();
    this.player.resetForNewMatch();
  }

  private handleGlobalKeys(e: KeyboardEvent): void {
    if (e.code === 'Space' && this.phase === 'DEPLOY' && !e.repeat) {
      e.preventDefault();
      this.audio.unlock();
      this.deployPlayer(this.hud.selectedClass, this.hud.selectedSpawnId);
      return;
    }
    if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
      if (this.phase === 'PLAYING') {
        this.setPhase('PAUSED');
      } else if (this.phase === 'PAUSED') {
        this.setPhase('PLAYING');
        this.player.requestPointerLock();
      }
      return;
    }
    if (e.code === 'Tab' && this.phase === 'PLAYING') {
      e.preventDefault();
      if (!this.scoreboardOpen) {
        this.scoreboardOpen = true;
        this.hud.setScoreboardVisible(true, this.conquest, this.player, this.ai);
      }
    }
  }

  // Zero-GC cached combat target & combatant arrays + bound simulation callbacks!
  private cachedAllSoldiers: any[] = [];
  private cachedCombatants: { team: 'US' | 'RU'; position: Vector3; alive: boolean; isPlayer: boolean }[] = [];
  private readonly onBotKilledCb = (victim: any, attackerId: string, weaponName: string, headshot: boolean) => {
    const isPlayerKill = attackerId === 'player';
    const killerBot = this.ai.bots.find((b) => b.id === attackerId);
    const killerName = isPlayerKill ? this.player.stats.name : killerBot?.stats.name ?? 'FORCES';
    const killerTeam = isPlayerKill ? 'US' : killerBot?.stats.team ?? 'US';
    this.hud.pushKillFeed(killerName, killerTeam, victim.stats.name, victim.stats.team, weaponName, headshot);
    if (isPlayerKill) {
      this.player.stats.kills++;
      this.player.addScore(headshot ? 125 : 100);
      this.hud.pushScoreEvent(headshot ? 'HEADSHOT ELIMINATION' : 'ENEMY KILLED', headshot ? 125 : 100, true);
    }
  };
  private readonly onPlayerHitBotCb = (_bot: any, _dmg: number, headshot: boolean, killed: boolean) => {
    this.hud.showHitmarker(headshot, killed);
    this.audio.playHitmarker(headshot, killed);
  };
  private readonly onVehicleDamagedCb = (veh: any, _dmg: number, attackerId: string, weaponName: string, isRear: boolean) => {
    if (attackerId === 'player') {
      const killed = veh.hp <= 0;
      this.hud.showHitmarker(isRear, killed);
      this.audio.playHitmarker(isRear, killed);
      if (killed) {
        this.player.addScore(350);
        this.hud.pushScoreEvent(`VEHICLE DESTROYED (${veh.name})`, 350, true);
        this.hud.pushKillFeed(this.player.stats.name, 'US', veh.name, veh.homeTeam, weaponName, false);
      } else if (isRear) {
        this.hud.pushScoreEvent('REAR ARMOR CRITICAL HIT', 50);
      }
    }
  };
  private readonly onTerrainHeightCb = (x: number, z: number) => this.terrain.getHeightAt(x, z);
  private readonly onJetFlybyCb = () => this.audio.playJetFlyby();
  private readonly onAirstrikeBombsCb = (strikeTarget: Vector3) => this.executeAirstrikeBombs(strikeTarget);
  private readonly onPlayerSuppressCb = (amt: number) => this.player.addSuppression(amt);
  private readonly onPlayerShakeCb = (amt: number) => this.player.addScreenShake(amt);
  private readonly onObjectiveCapturedCb = (obj: any, newOwner: 'US' | 'RU', playerInside: boolean) => {
    // Credit every live squad bot on the capturing team inside the flag radius for PTFO scoreboard telemetry!
    const capRad = obj.def.radius + 5;
    for (let i = 0; i < this.ai.bots.length; i++) {
      const bot = this.ai.bots[i];
      if (!bot.alive || bot.stats.team !== newOwner) continue;
      if (Math.hypot(bot.position.x - obj.def.x, bot.position.z - obj.def.z) <= capRad) {
        bot.stats.captures++;
        bot.stats.score += 250;
      }
    }
    if (this.phase === 'PLAYING') {
      this.audio.playObjectiveCaptured(newOwner === 'US');
      this.hud.showCenterBanner(
        newOwner === 'US' ? 'OBJECTIVE CAPTURED' : 'OBJECTIVE LOST',
        `${obj.def.id} — ${obj.def.name}`,
        newOwner !== 'US'
      );
      if (playerInside && newOwner === 'US') {
        this.player.stats.captures++;
        this.player.addScore(500);
        this.hud.pushScoreEvent(`CAPTURED ${obj.def.name}`, 500, true);
      }
    }
  };
  private readonly menuTarget = new Vector3(6, 9, -2);
  private readonly deployTarget = new Vector3(4, 4, 4);

  private buildCombatTargets() {
    const botTargets = this.ai.getHitTargets(this.onBotKilledCb, this.onPlayerHitBotCb);
    this.cachedAllSoldiers.length = 0;
    if (this.player.alive) {
      this.cachedAllSoldiers.push(this.player.getHitTarget());
    }
    for (let i = 0; i < botTargets.length; i++) {
      this.cachedAllSoldiers.push(botTargets[i]);
    }
    const vehTargets = this.vehicles.getHitTargets(this.onVehicleDamagedCb);
    return { allSoldiers: this.cachedAllSoldiers, vehTargets };
  }

  private stepSimulation(dt: number): void {
    this.elapsedSec += dt;
    this.terrain.update(this.elapsedSec, this.camera.position);

    if (this.phase !== 'PAUSED' && this.phase !== 'LOADING') {
      this.world.update(dt, this.onJetFlybyCb, this.onAirstrikeBombsCb);
      this.destruction.update(dt, this.elapsedSec, this.camera.position);
      this.vfx.update(dt, this.onTerrainHeightCb);

      const { allSoldiers, vehTargets } = this.buildCombatTargets();

      this.ballistics.update(
        dt,
        allSoldiers,
        vehTargets,
        this.player.position,
        this.onPlayerSuppressCb,
        this.onPlayerShakeCb
      );

      this.vehicles.update(dt, allSoldiers, this.camera.position);
      this.ai.update(
        dt,
        this.elapsedSec,
        this.player.position,
        this.player.alive && this.phase === 'PLAYING',
        'US',
        this.camera.fov < 0.72
      );

      if (this.phase === 'PLAYING') {
        this.player.update(dt, vehTargets);
      }

      // Zero-GC reusable combatant positions buffer
      const totalCombatants = 1 + this.ai.bots.length;
      if (this.cachedCombatants.length !== totalCombatants) {
        this.cachedCombatants = [
          { team: 'US', position: this.player.position, alive: false, isPlayer: true },
          ...this.ai.bots.map((b) => ({ team: b.stats.team, position: b.position, alive: b.alive, isPlayer: false })),
        ];
      }
      this.cachedCombatants[0].alive = this.player.alive && this.phase === 'PLAYING';
      for (let i = 0; i < this.ai.bots.length; i++) {
        this.cachedCombatants[i + 1].alive = this.ai.bots[i].alive;
      }

      const playerObj = this.conquest.update(dt, this.elapsedSec, this.cachedCombatants, this.onObjectiveCapturedCb);

      if (this.conquest.winner && (this.phase === 'PLAYING' || this.phase === 'DEPLOY')) {
        this.player.forceLeaveVehicle();
        this.syncThermalPostFX(false);
        this.hud.showGameOver(this.conquest.winner, this.conquest, this.player);
        this.setPhase('GAMEOVER');
      }

      if (this.phase === 'MENU') {
        this.syncThermalPostFX(false);
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.menuOrbitAngle += dt * 0.10;
        const r = 84;
        this.camera.position.set(
          Math.cos(this.menuOrbitAngle) * r + 8,
          28 + Math.sin(this.menuOrbitAngle * 1.4) * 3.5,
          Math.sin(this.menuOrbitAngle) * r + 4
        );
        this.camera.setTarget(this.menuTarget);
        this.camera.fov = (56 * Math.PI) / 180;
      } else if (this.phase === 'DEPLOY') {
        this.syncThermalPostFX(false);
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.camera.position.set(-10, 168, -48);
        this.camera.setTarget(this.deployTarget);
        this.camera.fov = (48 * Math.PI) / 180;
        this.hud.updateDeployScreen(this.conquest, this.terrain, this.ai, this.vehicles, dt);
      } else if (this.phase === 'PLAYING') {
        const thermalOn = Boolean(
          this.player.currentVehicle?.type === 'tank' &&
            this.player.currentVehicle.isFirstPersonCam &&
            this.player.currentVehicle.isThermalOptic
        );
        this.syncThermalPostFX(thermalOn);
        this.hud.updateCombatHUD(
          dt,
          this.smoothedFps,
          this.conquest,
          playerObj,
          this.player,
          this.terrain,
          this.destruction,
          this.ai,
          this.vehicles,
          this.camera
        );
      }
    }
  }

  private tick(): void {
    const rawDt = this.engine.getDeltaTime() * 0.001;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    const instFps = rawDt > 0 ? 1 / rawDt : 60;
    this.smoothedFps = this.smoothedFps * 0.92 + instFps * 0.08;

    this.stepSimulation(dt);
    this.scene.render();
  }

  private executeAirstrikeBombs(center: Vector3): void {
    for (let i = 0; i < 4; i++) {
      this.scheduleMatchTimer(() => {
        const { allSoldiers, vehTargets } = this.buildCombatTargets();
        const drop = center.add(new Vector3((i - 1.5) * 12, 0, (i - 1.5) * 7));
        drop.y = this.terrain.getHeightAt(drop.x, drop.z);
        this.ballistics.applyExplosion(
          drop,
          16,
          260,
          2.2,
          'player',
          'US',
          'F-15 AIRSTRIKE',
          allSoldiers,
          vehTargets,
          this.player.position,
          (a) => this.player.addScreenShake(a)
        );
      }, i * 240);
    }
  }

  /** Automated Playwright test & screenshot inspection harness */
  private exposeDebugHarness(): void {
    (window as unknown as Record<string, unknown>).__BF_DEBUG = {
      getState: () => ({
        phase: this.phase,
        fps: Math.round(this.smoothedFps),
        loadedModels: this.assets.loadedCount,
        totalModels: this.assets.totalCount,
        drawCalls: Math.round(this.instrumentation.drawCallsCounter.current),
        activeMeshes: this.scene.getActiveMeshes().length,
        tickets: this.conquest.tickets,
        activeBots: this.ai.bots.filter((b) => b.alive).length,
        vehiclesAlive: this.vehicles.vehicles.filter((v) => v.alive).length,
        towerState: this.destruction.towerState,
        playerHp: Math.round(this.player.hp),
        playerClass: this.player.stats.classId,
        playerPos: [
          Number(this.player.position.x.toFixed(1)),
          Number(this.player.position.y.toFixed(1)),
          Number(this.player.position.z.toFixed(1)),
        ],
        inVehicle: this.player.currentVehicle?.name ?? null,
        hasLocalStorageWrites: window.localStorage.length,
      }),
      getPlayerState: () => {
        const slot = this.player.slots.length > 0 ? this.player.getActiveSlot() : null;
        const veh = this.player.currentVehicle;
        return {
          alive: this.player.alive,
          pos: [
            Number(this.player.position.x.toFixed(2)),
            Number(this.player.position.y.toFixed(2)),
            Number(this.player.position.z.toFixed(2)),
          ],
          vel: [
            Number(this.player.velocity.x.toFixed(2)),
            Number(this.player.velocity.y.toFixed(2)),
            Number(this.player.velocity.z.toFixed(2)),
          ],
          yaw: Number(this.player.yaw.toFixed(4)),
          pitch: Number(this.player.pitch.toFixed(4)),
          hp: Math.round(this.player.hp),
          isAds: this.player.isAds,
          isAdsToggled: this.player.isAdsToggled,
          isCrouching: this.player.isCrouching,
          isSprinting: this.player.isSprinting,
          isSwimming: this.player.isSwimming,
          isParachuting: this.player.isParachuting,
          isReloading: this.player.isReloading,
          isFreeLooking: this.player.isFreeLooking,
          pointerLocked: this.player.pointerLocked,
          scopeZoom: Number(this.player.scopeZoom.toFixed(2)),
          vehicleOpticZoom: Number(this.player.vehicleOpticZoom.toFixed(2)),
          vehicleChaseDist: Number(this.player.vehicleChaseDist.toFixed(2)),
          borderSlowFactor: Number(this.player.borderSlowFactor.toFixed(3)),
          cameraFovDeg: Number(((this.camera.fov * 180) / Math.PI).toFixed(2)),
          mag: slot?.mag ?? 0,
          reserve: slot?.reserve ?? 0,
          activeWeapon: slot?.def.id ?? null,
          inVehicleId: veh?.id ?? null,
          inVehicleType: veh?.type ?? null,
          inVehicleTeam: veh?.team ?? null,
          inVehicleHomeTeam: veh?.homeTeam ?? null,
          inVehicleFirstPerson: veh?.isFirstPersonCam ?? false,
          inVehicleThermal: veh?.isThermalOptic ?? false,
        };
      },
      getVehicles: () =>
        this.vehicles.vehicles.map((v) => ({
          id: v.id,
          name: v.name,
          type: v.type,
          homeTeam: v.homeTeam,
          team: v.team,
          alive: v.alive,
          hp: Math.round(v.hp),
          pos: [
            Number(v.position.x.toFixed(2)),
            Number(v.position.y.toFixed(2)),
            Number(v.position.z.toFixed(2)),
          ],
          yaw: Number(v.yaw.toFixed(4)),
          pitch: Number(v.pitch.toFixed(4)),
          roll: Number(v.roll.toFixed(4)),
          turretYaw: Number(v.turretYaw.toFixed(4)),
          halfWidth: v.halfWidth,
          halfLength: v.halfLength,
          speedKmh: Number(v.speedKmh.toFixed(1)),
          flightThrottle: Number(v.flightThrottle.toFixed(2)),
          hasLiftedOff: v.hasLiftedOff,
          highAlphaActive: v.highAlphaActive,
          borderSlowFactor: Number(v.borderSlowFactor.toFixed(3)),
          boostEnergy: Number(v.boostEnergy.toFixed(2)),
          secondaryHeat: Number(v.secondaryHeat.toFixed(2)),
          rocketsAmmo: v.rocketsAmmo,
          driverId: v.driverId,
          isClearAtSpawn: this.destruction.isOBBClear(
            v.position.x,
            v.position.y,
            v.position.z,
            v.height,
            v.halfWidth,
            v.halfLength,
            v.yaw,
            true
          ),
        })),
      getMapAudit: () => {
        const activeColliders = this.destruction.colliders.filter((c) => c.active);
        const activeCylinders = this.destruction.cylinders.filter((c) => c.active);
        const invalidColliders = activeColliders
          .filter((c) => c.halfW <= 0 || c.halfD <= 0 || c.maxY <= c.minY || Number.isNaN(c.cx) || Number.isNaN(c.cz))
          .map((c) => c.id);
        const vehicleChecks = this.vehicles.vehicles.map((v) => {
          const clear = this.destruction.isOBBClear(
            v.position.x,
            v.position.y,
            v.position.z,
            v.height,
            v.halfWidth,
            v.halfLength,
            v.yaw,
            true
          );
          return { id: v.id, clear, waterDepth: Number(this.terrain.getWaterDepthAt(v.position.x, v.position.y, v.position.z).toFixed(2)) };
        });
        const bridgeCenterDeckY = Number(this.terrain.getBridgeDeckHeight(4, -4).toFixed(2));
        const bridgeUnderGroundY = Number(this.terrain.getGroundHeightOnly(4, -4).toFixed(2));
        const underBridgeWalk = this.terrain.getWalkableHeightAt(4, bridgeUnderGroundY, -4);
        const onBridgeWalk = this.terrain.getWalkableHeightAt(4, bridgeCenterDeckY, -4);
        return {
          colliderCount: this.destruction.colliders.length,
          activeColliderCount: activeColliders.length,
          cylinderCount: activeCylinders.length,
          invalidColliders,
          vehicleCount: vehicleChecks.length,
          vehiclesClearCount: vehicleChecks.filter((vc) => vc.clear).length,
          blockedVehicles: vehicleChecks.filter((vc) => !vc.clear).map((vc) => vc.id),
          vehicleChecks,
          bridgeCenterDeckY,
          bridgeUnderGroundY,
          underBridgeStaysUnder: !underBridgeWalk.onBridge && underBridgeWalk.y < bridgeCenterDeckY - 2,
          onBridgeStaysOn: onBridgeWalk.onBridge && Math.abs(onBridgeWalk.y - bridgeCenterDeckY) < 0.05,
          waterLevel: this.terrain.waterLevel,
        };
      },
      goMenu: () => this.setPhase('MENU'),
      goDeploy: () => this.setPhase('DEPLOY'),
      deploy: (classId: ClassId = 'assault', spawnId = 'HQ_US') => {
        this.hud.selectClass(classId);
        this.deployPlayer(classId, spawnId);
      },
      teleport: (x: number, z: number, yaw = 0, pitch = 0) => {
        this.player.position.set(x, this.terrain.getHeightAt(x, z), z);
        this.player.yaw = yaw;
        this.player.pitch = pitch;
      },
      healPlayer: () => {
        this.player.hp = this.player.maxHp;
        this.player.alive = true;
        this.player.stats.alive = true;
        this.player.damageFlash = 0;
        this.player.lastDamageTimer = 0;
        this.player.suppression = 0;
        if (this.phase !== 'PLAYING') this.setPhase('PLAYING');
      },
      setAds: (on: boolean) => {
        (this.player as unknown as { mouseRight: boolean }).mouseRight = on;
        this.player.isAds = on;
      },
      fireOnce: () => this.player.fireCurrentWeapon(),
      enterVehicleByType: (type: VehicleType, firstPerson = false, team: 'US' | 'RU' = 'US') => {
        const veh = this.vehicles.vehicles.find((v) => v.alive && v.type === type && v.homeTeam === team);
        if (!veh) return false;
        this.player.enterVehicle(veh);
        veh.isFirstPersonCam = firstPerson;
        if (type === 'helicopter') {
          veh.position.set(-34, this.terrain.getHeightAt(-34, -26) + 27, -26);
          veh.yaw = 0.78;
          veh.turretYaw = 0.78;
          veh.turretPitch = -0.15;
          veh.pitch = 0.14;
          veh.flightThrottle = 0.45;
          veh.hasLiftedOff = true;
          veh.hoverAssist = true;
          veh.velocity.set(14, 0, 14);
          this.player.syncVehicleCamera(0.78, 0.08);
        } else if (type === 'jet') {
          veh.position.set(-40, this.terrain.getHeightAt(-40, -30) + 52, -30);
          veh.yaw = 0.72;
          veh.turretYaw = 0.72;
          veh.pitch = -0.05;
          veh.roll = -0.22;
          veh.flightThrottle = 0.85;
          veh.hasLiftedOff = true;
          veh.velocity.set(Math.sin(0.72) * 58, 2, Math.cos(0.72) * 58);
          this.player.syncVehicleCamera(0.72, -0.04);
        } else if (type === 'tank') {
          veh.position.set(-46, this.terrain.getHeightAt(-46, -22), -22);
          veh.yaw = 0.80;
          veh.turretYaw = 0.96;
          this.player.syncVehicleCamera(0.96, 0.04);
        } else if (type === 'jeep') {
          veh.position.set(-62, this.terrain.getHeightAt(-62, -26), -26);
          veh.yaw = 0.76;
          veh.turretYaw = 0.94;
          this.player.syncVehicleCamera(0.94, 0.04);
        }
        return true;
      },
      setTankThermal: (on: boolean) => {
        if (this.player.currentVehicle?.type === 'tank') {
          this.player.currentVehicle.isThermalOptic = on;
        }
      },
      exitVehicle: () => {
        if (this.player.currentVehicle) this.player.tryToggleVehicle();
      },
      triggerLevolution: () => {
        this.destruction.triggerLevolutionCollapse();
      },
      toggleScoreboard: (on: boolean) => {
        this.scoreboardOpen = on;
        this.hud.setScoreboardVisible(on, this.conquest, this.player, this.ai);
      },
      spawnDemoExplosion: (x: number, z: number) => {
        const y = this.terrain.getHeightAt(x, z);
        this.vfx.spawnExplosion(new Vector3(x, y + 1, z), 1.8);
      },
      clearDebris: () => {
        this.vfx.clearActiveDebris();
      },
      getDestructionAudit: () => {
        const samples: { L: number; wx: number; wy: number; wz: number; groundY: number; clearance: number }[] = [];
        if (this.destruction.towerPivot && this.destruction.towerMastRoot) {
          this.destruction.towerPivot.computeWorldMatrix(true);
          this.destruction.towerMastRoot.computeWorldMatrix(true);
          const wm = this.destruction.towerMastRoot.getWorldMatrix();
          for (const L of [2, 12, 24, 35, 44]) {
            const pt = Vector3.TransformCoordinates(new Vector3(0, L, 0), wm);
            const gy = this.terrain.getGroundHeightOnly(pt.x, pt.z);
            samples.push({
              L,
              wx: Number(pt.x.toFixed(1)),
              wy: Number(pt.y.toFixed(2)),
              wz: Number(pt.z.toFixed(1)),
              groundY: Number(gy.toFixed(2)),
              clearance: Number((pt.y - gy).toFixed(2)),
            });
          }
        }
        return {
          towerState: this.destruction.towerState,
          towerLegsRemaining: this.destruction.towerLegsRemaining,
          towerSamples: samples,
          totalDestructibles: this.destruction.items.length,
          destroyedItems: this.destruction.getDestroyedItemCount(),
          totalTrees: this.destruction.trees.length,
          felledTrees: this.destruction.getFelledTreeCount(),
          activeDebris: this.vfx.getActiveDebrisCount(),
          activeRubble: this.vfx.getActiveRubbleCount(),
          sensitivity: this.settings.sensitivity,
          preventDefaultOnPointerDown: this.scene.preventDefaultOnPointerDown,
          sampleWalls: this.destruction.items
            .filter((it) => it.kind === 'wall' || it.kind === 'crate' || it.kind === 'barrel')
            .slice(0, 12)
            .map((it) => ({
              id: it.id,
              kind: it.kind,
              hp: Math.round(it.hp),
              maxHp: it.maxHp,
              destroyed: it.destroyed,
              pos: [Number(it.position.x.toFixed(1)), Number(it.position.y.toFixed(1)), Number(it.position.z.toFixed(1))],
            })),
          sampleTrees: this.destruction.trees.slice(0, 6).map((t) => ({
            state: t.state,
            pos: [Number(t.pos.x.toFixed(1)), Number(t.pos.y.toFixed(1)), Number(t.pos.z.toFixed(1))],
          })),
        };
      },
      resetMatch: () => this.resetMatch(),
      setCamera: (x: number, y: number, z: number, tx: number, ty: number, tz: number) => {
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.camera.position.set(x, y, z);
        this.camera.setTarget(new Vector3(tx, ty, tz));
      },
      spawnImpactDemo: (x: number, y: number, z: number, kind: 'dirt' | 'metal' | 'blood' | 'concrete' = 'metal') => {
        this.vfx.spawnImpact(new Vector3(x, y, z), Vector3.Up(), kind);
      },
      setRenderLoopActive: (active: boolean) => {
        if (active) {
          this.engine.runRenderLoop(() => this.tick());
        } else {
          this.engine.stopRenderLoop();
        }
      },
      advanceSim: (seconds: number) => {
        const steps = Math.max(1, Math.round(seconds / 0.04));
        for (let i = 0; i < steps; i++) {
          this.stepSimulation(0.04);
        }
      },
      stepRender: (frames = 1) => {
        for (let i = 0; i < frames; i++) {
          this.stepSimulation(0.016);
          this.scene.render();
        }
      },
    };
  }
}
