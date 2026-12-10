import {
  AbstractMesh,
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
  ShadowGenerator,
  Vector3,
} from './babylon';
import { AISystem } from './AISystem';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  ARCHIPELAGO_BRIDGES,
  ClassId,
  DeathRecapInfo,
  GamePhase,
  GameSettings,
  HQ_SPAWNS,
  PlayerLoadout,
  VehicleType,
  WEAPONS,
  isNavalVehicle,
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
 * Purely skill-based, instant-deploy Conquest Large across the 880m Iron Archipelago (Land, Sea & Air).
 */
export class BattlefieldGame {
  public engine: Engine;
  public scene: Scene;
  public camera: FreeCamera;
  public phase: GamePhase = 'LOADING';

  public settings: GameSettings = {
    quality: 'high',
    sensitivity: 1.2,
    adsSensMult: 0.65,
    fov: 78,
    volume: 0.75,
    invertY: false,
    invertFlightY: false,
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
  private csm: ShadowGenerator | null = null;
  private globalShadowCasters: AbstractMesh[] = [];
  private localShadowCasters: AbstractMesh[] = [];
  private pipeline: DefaultRenderingPipeline | null = null;
  private instrumentation!: SceneInstrumentation;
  private elapsedSec = 0;
  private menuOrbitAngle = -2.35;
  private scoreboardOpen = false;
  private pauseReturnPhase: 'PLAYING' | 'DEPLOY' = 'PLAYING';
  private deathRecapTimer = 0;
  private readonly deathRecapDuration = 2.6;
  private deathKillerPos: Vector3 | null = null;
  private smoothedFps = 60;
  private lastThermalState = false;
  private lastUnderwaterState = false;
  private lastShadowSnapX = 99999;
  private lastShadowSnapZ = 99999;
  private shadowListTimer = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.engine = this.createCompatibleEngine(canvas);
    this.engine.enableOfflineSupport = false;

    // Graceful WebGL context-lost / context-restored recovery (Chrome GPU resets, laptop sleep/wake, tab switches)
    this.engine.onContextLostObservable.add(() => {
      console.warn('[Game] WebGL context lost — pausing render loop until restored.');
    });
    this.engine.onContextRestoredObservable.add(() => {
      this.engine.resize();
    });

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
    this.scene.clearColor = new Color4(0.68, 0.74, 0.79, 1);
    this.scene.collisionsEnabled = false;
    this.scene.fogMode = Scene.FOGMODE_EXP2;
    this.scene.fogColor = new Color3(0.68, 0.74, 0.79);
    this.scene.fogDensity = 0.00078;

    this.camera = new FreeCamera('main_cam', new Vector3(-160, 78, -200), this.scene);
    this.camera.minZ = 0.08;
    this.camera.maxZ = 5600;
    this.camera.fov = (this.settings.fov * Math.PI) / 180;
    this.camera.setTarget(new Vector3(4, 6, -6));

    this.audio = new AudioManager();

    this.hud = new HUDController(this.scene, this.settings, {
      onEnterDeploy: () => {
        this.audio.unlock();
        this.setPhase('DEPLOY');
      },
      onDeployNow: (classId, spawnId, loadout) => {
        this.audio.unlock();
        this.deployPlayer(classId, spawnId, loadout);
      },
      onOpenSettingsFromDeploy: () => {
        this.pauseReturnPhase = 'DEPLOY';
        this.hud.setPauseContext(true);
        this.setPhase('PAUSED');
      },
      onDeathDeployNow: () => {
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
        this.setPhase('DEPLOY');
      },
      onToggleGameOverScoreboard: (show) => {
        this.scoreboardOpen = show;
        this.hud.setScoreboardVisible(show, this.conquest, this.player, this.ai, true);
      },
      onResume: () => {
        const target = this.pauseReturnPhase;
        this.setPhase(target, target === 'DEPLOY');
        if (target === 'PLAYING') {
          this.player.requestPointerLock();
        }
      },
      onRedeploy: () => {
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
        this.player.forceLeaveVehicle();
        this.player.clearInputs();
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        this.player.alive = false;
        this.player.stats.alive = false;
        this.viewModel.setVisible(false);
        this.setPhase('DEPLOY');
      },
      onReturnMenu: () => {
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
        this.player.forceLeaveVehicle();
        this.player.clearInputs();
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        this.player.alive = false;
        this.player.stats.alive = false;
        this.viewModel.setVisible(false);
        this.setPhase('MENU');
      },
      onPlayAgain: () => {
        this.resetMatch();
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

  /**
   * Universal 3-tier WebGL engine bootstrapper:
   * Works reliably on Chrome (with or without hardware acceleration), Edge, Safari, Firefox, Brave, Arc, and Chromebooks!
   */
  private createCompatibleEngine(canvas: HTMLCanvasElement): Engine {
    const attempts: { antialias: boolean; opts: ConstructorParameters<typeof Engine>[2] }[] = [
      {
        antialias: true,
        opts: {
          preserveDrawingBuffer: false,
          stencil: true,
          antialias: true,
          powerPreference: 'high-performance',
          failIfMajorPerformanceCaveat: false,
          doNotHandleContextLost: false,
        },
      },
      {
        antialias: false,
        opts: {
          preserveDrawingBuffer: false,
          stencil: false,
          antialias: false,
          powerPreference: 'default',
          failIfMajorPerformanceCaveat: false,
          doNotHandleContextLost: false,
        },
      },
      {
        antialias: false,
        opts: {
          preserveDrawingBuffer: false,
          stencil: false,
          antialias: false,
          disableWebGL2Support: true,
          failIfMajorPerformanceCaveat: false,
          doNotHandleContextLost: false,
        },
      },
    ];

    let lastErr: unknown = null;
    for (const cfg of attempts) {
      try {
        return new Engine(canvas, cfg.antialias, cfg.opts);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error('WebGL could not be initialized. Please enable WebGL / Hardware Acceleration in your browser settings.');
  }

  public async init(): Promise<void> {
    this.hud.setPhase('LOADING');
    this.hud.setLoadingProgress(5, 'CONFIGURING HYPERREALISTIC PBR & HDRI LIGHTING...');

    this.setupLightingAndIBL();

    this.assets = new AssetManager(this.scene);
    await this.assets.loadAll((pct, label) => this.hud.setLoadingProgress(pct, label));

    const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

    this.hud.setLoadingProgress(90, 'SCULPTING IRON ARCHIPELAGO TERRAIN & SEAS...');
    await yieldFrame();

    this.terrain = new TerrainSystem(this.scene, this.assets);
    this.vfx = new VFXSystem(this.scene);
    this.destruction = new DestructionSystem(this.scene, this.terrain, this.vfx, this.audio);

    this.world = new WorldBuilder(this.scene, this.assets, this.terrain, this.destruction, this.vfx);
    await this.world.build((pct, label) => this.hud.setLoadingProgress(pct, label));

    this.hud.setLoadingProgress(93, 'STAGING COMBINED-ARMS ARMOR, AIR & NAVAL FLEET...');
    await yieldFrame();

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

    this.hud.setLoadingProgress(95, 'DEPLOYING 32-COMBATANT TACTICAL SQUADS...');
    await yieldFrame();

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
      this.vfx,
      this.audio
    );
    this.player.canAcceptInput = () => this.phase === 'PLAYING';
    this.vehicles.onPlayerShake = this.onPlayerShakeCb;

    // Wire high-impact Battlefield events
    this.player.onScoreEvent = (label, pts, isKill) => {
      this.player.addScore(pts);
      this.hud.pushScoreEvent(label, pts, isKill);
    };
    this.player.onBanner = (k, t, alert) => this.hud.showCenterBanner(k, t, alert);
    this.player.onPlayerDied = (recap: DeathRecapInfo) => {
      this.player.clearInputs();
      this.player.releasePointerLock();
      this.conquest.deductTicket('US', 1);
      this.hud.pushKillFeed(
        recap.killerName,
        recap.killerTeam,
        this.player.stats.name,
        'US',
        recap.weaponName,
        recap.headshot
      );
      this.deathRecapTimer = this.deathRecapDuration;
      this.deathKillerPos = recap.killerPos ? recap.killerPos.clone() : null;
      this.hud.showDeathRecap(recap, this.deathRecapDuration);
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

    // Cap static world/foliage/prop PBR materials to 2 lights (Sun + Hemi) BEFORE shader precompilation!
    this.capStaticWorldMaterialLights();

    // Non-blocking time-sliced shader warm-up (ZERO Chrome ANGLE/D3D11/Metal GPU lockups!)
    this.hud.setLoadingProgress(97, 'WARMING UP WEAPON, NAVAL & ARMOR SHADERS...');
    await yieldFrame();
    await this.viewModel.preloadAll();
    this.viewModel.setVisible(true);
    this.viewModel.equip(WEAPONS.m416);
    await this.assets.precompileMeshes(
      [...this.viewModel.getPrecompileMeshes(), ...this.scene.meshes, ...this.ballistics.getPoolMeshes()],
      2600
    );
    this.scene.render();
    this.viewModel.setVisible(false);

    // Freeze immutable static world/foliage/prop PBR materials to cut per-frame uniform validation CPU!
    this.freezeStaticWorldMaterials();

    this.exposeDebugHarness();

    this.hud.setLoadingProgress(100, 'READY FOR DEPLOYMENT');
    this.setPhase('MENU');

    this.engine.runRenderLoop(() => this.tick());
  }

  private isStaticWorldMaterialName(n: string): boolean {
    if (
      n === 'caspian_terrain_pbr' ||
      n.includes('sky') ||
      n.includes('water') ||
      n.includes('bot_') ||
      n.includes('naval_') ||
      n.includes('vfx') ||
      n.includes('fp_') ||
      n.includes('afterburner') ||
      n.includes('beacon') ||
      n.includes('flir')
    ) {
      return false;
    }
    return (
      n.startsWith('bf_concrete') ||
      n.startsWith('bf_brick') ||
      n.startsWith('bf_metal') ||
      n.startsWith('bf_sandbag') ||
      n.startsWith('bf_mil_') ||
      n.startsWith('bf_charred') ||
      n.startsWith('bf_explosive_barrel') ||
      n.startsWith('bf_compound_win') ||
      n.startsWith('bf_blast_scorch') ||
      n.startsWith('caspian_pine') ||
      n.startsWith('caspian_birch') ||
      n.startsWith('caspian_wild_grass') ||
      n.startsWith('caspian_woodland_shrub') ||
      n.startsWith('caspian_horizon') ||
      n.startsWith('tower_') ||
      n.startsWith('hangar_') ||
      n.startsWith('thin_dest_') ||
      n.startsWith('flagpole_') ||
      n.startsWith('radar_dish_') ||
      n.startsWith('ord_') ||
      n === 'veh_wreck_char_pbr' ||
      n.startsWith('ph_') ||
      n.includes('boulder') ||
      n.includes('rock') ||
      n.includes('barrel') ||
      n.includes('bridge') ||
      n.includes('runway') ||
      n.includes('helipad')
    );
  }

  private capStaticWorldMaterialLights(): void {
    for (let i = 0; i < this.scene.materials.length; i++) {
      const m = this.scene.materials[i];
      if (!('maxSimultaneousLights' in m)) continue;
      const mat = m as unknown as { maxSimultaneousLights: number };
      if (this.isStaticWorldMaterialName((m.name || '').toLowerCase())) {
        mat.maxSimultaneousLights = 2;
      } else if (mat.maxSimultaneousLights > 3) {
        mat.maxSimultaneousLights = 3;
      }
    }
  }

  private freezeStaticWorldMaterials(): void {
    for (let i = 0; i < this.scene.materials.length; i++) {
      const m = this.scene.materials[i];
      if (this.isStaticWorldMaterialName((m.name || '').toLowerCase())) {
        m.freeze();
      }
    }
  }

  private setupLightingAndIBL(): void {
    const isWebGL2 = this.engine.webGLVersion >= 2;
    const caps = this.engine.getCaps();
    const supportsHdrEnv = isWebGL2 && Boolean(caps.textureHalfFloatLinearFiltering || caps.textureFloatLinearFiltering);

    if (supportsHdrEnv) {
      try {
        const hdrTex = new HDRCubeTexture(
          './textures/env_sky.hdr',
          this.scene,
          64,
          false,
          true,
          false,
          true,
          undefined,
          () => {
            // Graceful fallback if HDR decode fails in any browser
            this.scene.environmentTexture = null;
            if (this.hemiLight) this.hemiLight.intensity = 0.85;
          }
        );
        this.scene.environmentTexture = hdrTex;
        this.scene.environmentIntensity = 0.82;
      } catch (e) {
        console.warn('[Game] HDRI fallback active:', e);
      }
    }

    this.sunLight = new DirectionalLight('sun_light', new Vector3(-0.56, -0.23, -0.79).normalize(), this.scene);
    this.sunLight.position = new Vector3(145, 72, 205);
    this.sunLight.diffuse = new Color3(1.0, 0.84, 0.62);
    this.sunLight.specular = new Color3(1.0, 0.88, 0.68);
    this.sunLight.intensity = 4.10;

    this.hemiLight = new HemisphericLight('hemi_fill', new Vector3(0, 1, 0), this.scene);
    this.hemiLight.diffuse = new Color3(0.48, 0.66, 0.92);
    this.hemiLight.groundColor = new Color3(0.32, 0.28, 0.21);
    this.hemiLight.intensity = supportsHdrEnv ? 0.58 : 0.86;
  }

  private setupCascadedShadowsAndPostFX(): void {
    const isWebGL2 = this.engine.webGLVersion >= 2;
    const caps = this.engine.getCaps();
    const shadowRes = isWebGL2 && (caps.maxTextureSize || 2048) >= 4096 ? 2048 : 1024;

    // Tight 128m dynamic shadow frustum following the player -> 6.2 cm/texel razor-sharp infantry/vehicle PCF shadows in 1 single pass!
    this.sunLight.shadowFrustumSize = 128;
    this.sunLight.shadowMinZ = 8;
    this.sunLight.shadowMaxZ = 290;
    this.sunLight.autoCalcShadowZBounds = false;
    this.sunLight.autoUpdateExtends = false;

    try {
      this.csm = new ShadowGenerator(shadowRes, this.sunLight);
      if (isWebGL2) {
        this.csm.usePercentageCloserFiltering = true;
        this.csm.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
      } else {
        this.csm.useBlurExponentialShadowMap = false;
      }
      this.csm.bias = 0.0005;
      this.csm.normalBias = 0.015;
      this.csm.darkness = 0.24;

      this.globalShadowCasters.length = 0;
      this.localShadowCasters.length = 0;
      for (const m of this.world.shadowCasters) {
        const mn = m.name.toLowerCase();
        // Keep only landmark architecture in globalShadowCasters; island-partitioned foliage, rocks & vehicles stay in localShadowCasters!
        const isGlobal =
          mn.includes('world_compounds') ||
          mn.includes('archipelago_bridges') ||
          mn.includes('naval_piers') ||
          mn.includes('airfield_hangar_shell') ||
          mn.includes('radar_bunker_conc');
        if (isGlobal) {
          this.globalShadowCasters.push(m);
        } else {
          this.localShadowCasters.push(m);
        }
        this.csm.addShadowCaster(m, false);
      }
    } catch (err) {
      console.warn('[Game] ShadowGenerator disabled for GPU compatibility:', err);
      this.csm = null;
    }

    // On WebGL1 / software GPUs, skip heavy 7-FBO DefaultRenderingPipeline and use lightweight native ACES tone mapping (3-5x faster!)
    if (!isWebGL2) {
      const ip = this.scene.imageProcessingConfiguration;
      ip.toneMappingEnabled = true;
      ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
      ip.exposure = 1.08;
      ip.contrast = 1.16;
      this.pipeline = null;
      return;
    }

    try {
      const useHdrPipe = Boolean(caps.textureHalfFloatRender && caps.textureHalfFloatLinearFiltering);
      const pipe = new DefaultRenderingPipeline('bf_cinematic_pipe', useHdrPipe, this.scene, [this.camera]);

      // Dedicated ImageProcessingConfiguration (0 PBR material observers!) so FLIR/underwater toggles take <0.05ms.
      // CRITICAL: Subscribe to pipe.onBuildObservable because toggling bloomEnabled/sharpenEnabled/samples rebuilds
      // pipe.imageProcessing and resets its imageProcessingConfiguration back to scene.imageProcessingConfiguration!
      const postIp = new ImageProcessingConfiguration();
      postIp.applyByPostProcess = true;
      postIp.toneMappingEnabled = true;
      postIp.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
      postIp.exposure = 1.08;
      postIp.contrast = 1.18;

      const curves = new ColorCurves();
      curves.shadowsHue = 216;
      curves.shadowsDensity = 24;
      curves.highlightsHue = 34;
      curves.highlightsDensity = 24;
      curves.globalSaturation = 12;
      postIp.colorCurvesEnabled = true;
      postIp.colorCurves = curves;

      const bindPostIp = () => {
        if (pipe.imageProcessing && pipe.imageProcessing.imageProcessingConfiguration !== postIp) {
          pipe.imageProcessing.imageProcessingConfiguration = postIp;
        }
      };
      pipe.onBuildObservable.add(bindPostIp);

      pipe.fxaaEnabled = true;
      pipe.samples = (caps.maxMSAASamples || 1) >= 2 ? 2 : 1;
      pipe.imageProcessingEnabled = true;

      pipe.bloomEnabled = useHdrPipe;
      pipe.bloomThreshold = 0.88;
      pipe.bloomWeight = 0.28;
      pipe.bloomKernel = 48;
      pipe.bloomScale = 0.5;

      pipe.sharpenEnabled = true;
      pipe.sharpen.edgeAmount = 0.22;
      pipe.sharpen.colorAmount = 1.0;

      bindPostIp();
      this.pipeline = pipe;
    } catch (err) {
      console.warn('[Game] Post-processing pipeline fallback active:', err);
      this.pipeline = null;
    }
  }

  /** Updates post-process ImageProcessing parameters in <0.05ms with ZERO material dirtying on WebGL2! */
  private updatePostProcessIP(
    fn: (ip: { exposure: number; contrast: number; colorCurves: ColorCurves | null }) => void
  ): void {
    const ip = this.pipeline
      ? this.pipeline.imageProcessing.imageProcessingConfiguration
      : this.scene.imageProcessingConfiguration;
    fn(ip);
  }

  private applyDaylightAtmosphere(): void {
    this.sunLight.intensity = 4.10;
    this.hemiLight.diffuse.set(0.48, 0.66, 0.92);
    this.hemiLight.intensity = 0.58;
    this.scene.environmentIntensity = 0.82;
    this.scene.clearColor.set(0.68, 0.74, 0.79, 1);
    this.scene.fogColor.set(0.68, 0.74, 0.79);
    this.scene.fogDensity = 0.00078;
    this.updatePostProcessIP((ip) => {
      ip.exposure = 1.08;
      ip.contrast = 1.18;
      if (ip.colorCurves) {
        ip.colorCurves.globalSaturation = 12;
        ip.colorCurves.highlightsHue = 34;
        ip.colorCurves.highlightsDensity = 24;
        ip.colorCurves.shadowsHue = 216;
        ip.colorCurves.shadowsDensity = 24;
      }
    });
  }

  /** Switches abyssal underwater cerulean fog & caustic ambiance when diving below the waves in a Submarine! */
  private syncUnderwaterPostFX(active: boolean): void {
    if (active === this.lastUnderwaterState) return;
    this.lastUnderwaterState = active;
    if (this.lastThermalState) return;
    if (active) {
      this.sunLight.intensity = 0.55;
      this.hemiLight.diffuse.set(0.18, 0.62, 0.78);
      this.hemiLight.intensity = 0.88;
      this.scene.environmentIntensity = 0.36;
      // sRGB (0.16, 0.38, 0.47) converts in linear PBR fog to (~0.018, 0.118, 0.190), matching bfWater & bfSky underwater fog!
      this.scene.clearColor.set(0.16, 0.38, 0.47, 1);
      this.scene.fogColor.set(0.16, 0.38, 0.47);
      this.scene.fogDensity = 0.0145;
      this.updatePostProcessIP((ip) => {
        ip.exposure = 1.02;
        ip.contrast = 1.14;
        if (ip.colorCurves) {
          ip.colorCurves.globalSaturation = 16;
          ip.colorCurves.highlightsHue = 192;
          ip.colorCurves.highlightsDensity = 28;
          ip.colorCurves.shadowsHue = 210;
          ip.colorCurves.shadowsDensity = 34;
        }
      });
    } else {
      this.applyDaylightAtmosphere();
    }
  }

  /**
   * True White-Hot BF4 FLIR Thermal Imaging (Tank Gunner Optic, Warship Aegis FCS & Submarine Periscope):
   */
  private syncThermalPostFX(active: boolean): void {
    if (active === this.lastThermalState) return;
    this.lastThermalState = active;
    this.terrain?.setThermalMode(active);
    this.ai?.setThermalMode(active);
    this.vehicles?.setThermalMode(active);
    this.vfx?.setThermalMode(active);

    if (active) {
      this.sunLight.intensity = 0.78;
      this.hemiLight.intensity = 0.38;
      this.scene.environmentIntensity = 0.28;
      this.scene.fogColor.set(0.08, 0.10, 0.09);
      this.scene.fogDensity = 0.0014;
      this.updatePostProcessIP((ip) => {
        ip.exposure = 0.96;
        ip.contrast = 1.62;
        const curves = ip.colorCurves;
        if (curves) {
          curves.globalSaturation = -100;
          curves.highlightsHue = 135;
          curves.highlightsDensity = 5;
          curves.shadowsHue = 148;
          curves.shadowsDensity = 8;
        }
      });
    } else if (this.lastUnderwaterState) {
      this.lastUnderwaterState = false;
      this.syncUnderwaterPostFX(true);
    } else {
      this.applyDaylightAtmosphere();
    }
  }

  public applyGraphicsQuality(): void {
    const q = this.settings.quality;
    const dpr = window.devicePixelRatio || 1;
    const isWebGL2 = this.engine.webGLVersion >= 2;
    const caps = this.engine.getCaps();
    const maxMsaa = isWebGL2 && (caps.maxMSAASamples || 1) >= 2 ? 2 : 1;
    const supportsHdr = isWebGL2 && Boolean(caps.textureHalfFloatRender && caps.textureHalfFloatLinearFiltering);
    if (q === 'low') {
      this.engine.setHardwareScalingLevel(1.25);
      if (this.pipeline) {
        this.pipeline.bloomEnabled = false;
        this.pipeline.sharpenEnabled = false;
        this.pipeline.samples = 1;
      }
      if (this.csm) this.csm.filteringQuality = ShadowGenerator.QUALITY_LOW;
    } else if (q === 'medium') {
      this.engine.setHardwareScalingLevel(1.0);
      if (this.pipeline) {
        this.pipeline.bloomEnabled = supportsHdr;
        this.pipeline.sharpenEnabled = false;
        this.pipeline.samples = maxMsaa;
      }
      if (this.csm) this.csm.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
    } else {
      this.engine.setHardwareScalingLevel(1 / Math.min(dpr, 1.5));
      if (this.pipeline) {
        this.pipeline.bloomEnabled = supportsHdr;
        this.pipeline.sharpenEnabled = isWebGL2;
        this.pipeline.samples = maxMsaa;
      }
      if (this.csm) this.csm.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
    }
  }

  public setPhase(phase: GamePhase, preserveVehSelection = false): void {
    this.phase = phase;
    this.hud.setPhase(phase, preserveVehSelection);
    if (phase !== 'PLAYING') {
      this.scoreboardOpen = false;
      this.syncThermalPostFX(false);
      this.syncUnderwaterPostFX(false);
      this.player?.clearInputs();
      this.player?.releasePointerLock();
      this.audio.updateVehicleEngine('none', 0);
    }
    if (phase === 'DEPLOY' && this.conquest && this.terrain && this.ai && this.vehicles) {
      this.hud.updateDeployScreen(this.conquest, this.terrain, this.ai, this.vehicles, 1);
    }
  }

  public deployPlayer(classId: ClassId, spawnId: string, loadout?: PlayerLoadout): void {
    this.deathRecapTimer = 0;
    this.deathKillerPos = null;
    this.hud.hideDeathRecap();
    const activeLoadout = loadout ?? this.hud.getSelectedLoadout(classId);
    let sx = HQ_SPAWNS.US.x + 6;
    let sz = HQ_SPAWNS.US.z + 6;
    let yaw = HQ_SPAWNS.US.yaw;
    let deployVehType: VehicleType | null = null;

    if (spawnId === 'VEH_TANK') deployVehType = 'tank';
    else if (spawnId === 'VEH_JEEP') deployVehType = 'jeep';
    else if (spawnId === 'VEH_HELI') deployVehType = 'helicopter';
    else if (spawnId === 'VEH_JET') deployVehType = 'jet';
    else if (spawnId === 'VEH_BOAT') deployVehType = 'patrol_boat';
    else if (spawnId === 'VEH_SHIP') deployVehType = 'warship';
    else if (spawnId === 'VEH_SUB') deployVehType = 'submarine';

    if (deployVehType) {
      const hqRadius = isNavalVehicle(deployVehType) ? 195 : 80;
      const avail =
        this.vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === 'US' &&
            v.type === deployVehType &&
            !v.driverId &&
            Vector3.DistanceSquared(v.position, v.spawnPos) < 22 * 22
        ) ??
        this.vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === 'US' &&
            v.type === deployVehType &&
            !v.driverId &&
            Math.hypot(v.position.x - HQ_SPAWNS.US.x, v.position.z - HQ_SPAWNS.US.z) < hqRadius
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
        this.player.spawn(avail.position.clone(), avail.yaw, classId, activeLoadout);
        this.player.enterVehicle(avail);
        this.setPhase('PLAYING');
        this.player.requestPointerLock();
        this.hud.showCenterBanner(
          deployVehType === 'jet'
            ? 'AIRFIELD D // STRIKE FIGHTER'
            : deployVehType === 'helicopter'
            ? 'AIRBORNE // ATTACK GUNSHIP'
            : isNavalVehicle(deployVehType)
            ? 'NAVAL FLEET // SEA COMMAND'
            : 'ARMOR DEPLOYED',
          `${avail.name} — COMMANDING ARCHIPELAGO ADVANCE`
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
        yaw = Math.atan2(4 - sx, -6 - sz);
      }
    }

    this.player.spawn(new Vector3(sx, 0, sz), yaw, classId, activeLoadout);
    this.setPhase('PLAYING');
    this.player.requestPointerLock();
    this.hud.showCenterBanner('DEPLOYED // IRON ARCHIPELAGO', `CLASS: ${classId.toUpperCase()} — CAPTURE OBJECTIVES A–E`);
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
    this.deathRecapTimer = 0;
    this.deathKillerPos = null;
    this.audio.cancelPendingEffects();
    this.player.forceLeaveVehicle();
    this.syncThermalPostFX(false);
    this.syncUnderwaterPostFX(false);
    this.ballistics.reset();
    this.vfx.reset();
    this.conquest.reset();
    this.destruction.reset();
    this.terrain.resetCraters();
    this.vehicles.reset();
    this.ai.reset();
    this.player.resetForNewMatch();
    this.hud.resetForNewMatch();
    this.setPhase('DEPLOY');
  }

  private handleGlobalKeys(e: KeyboardEvent): void {
    if (e.code === 'Space' && !e.repeat) {
      if (this.phase === 'PLAYING' && !this.player.alive && this.deathRecapTimer > 0) {
        e.preventDefault();
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
        this.setPhase('DEPLOY');
        return;
      }
      if (this.phase === 'DEPLOY') {
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          (active.id === 'btn-deploy-settings' ||
            active.id === 'btn-deploy-menu' ||
            active.tagName === 'SELECT' ||
            active.tagName === 'INPUT')
        ) {
          return;
        }
        e.preventDefault();
        this.audio.unlock();
        this.deployPlayer(this.hud.selectedClass, this.hud.selectedSpawnId, this.hud.getSelectedLoadout());
        return;
      }
    }
    if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
      if (this.phase === 'GAMEOVER' && this.scoreboardOpen) {
        this.scoreboardOpen = false;
        this.hud.setScoreboardVisible(false, this.conquest, this.player, this.ai, true);
        return;
      }
      if (this.phase === 'PLAYING') {
        if (!this.player.alive) return;
        this.pauseReturnPhase = 'PLAYING';
        this.hud.setPauseContext(false);
        this.setPhase('PAUSED');
      } else if (this.phase === 'DEPLOY') {
        this.pauseReturnPhase = 'DEPLOY';
        this.hud.setPauseContext(true);
        this.setPhase('PAUSED');
      } else if (this.phase === 'PAUSED') {
        const target = this.pauseReturnPhase;
        this.setPhase(target, target === 'DEPLOY');
        if (target === 'PLAYING') {
          this.player.requestPointerLock();
        }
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
  private readonly onVehicleDamagedCb = (
    veh: any,
    _dmg: number,
    attackerId: string,
    weaponName: string,
    isCrit: boolean,
    zoneLabel?: string
  ) => {
    if (attackerId === 'player') {
      const isFriendlyVeh = veh.team === 'US' || (!veh.team && veh.homeTeam === 'US');
      if (isFriendlyVeh) return;
      const killed = veh.hp <= 0;
      this.hud.showHitmarker(isCrit, killed);
      this.audio.playHitmarker(isCrit, killed);
      if (killed) {
        this.player.addScore(350);
        this.hud.pushScoreEvent(`VEHICLE DESTROYED (${veh.name})`, 350, true);
        this.hud.pushKillFeed(this.player.stats.name, 'US', veh.name, veh.team ?? veh.homeTeam, weaponName, false);
      } else if (isCrit) {
        this.hud.pushScoreEvent(zoneLabel ? `CRITICAL HIT — ${zoneLabel}` : 'ARMOR CRITICAL HIT', 50);
      }
    }
  };
  private readonly onTerrainHeightCb = (x: number, z: number) => this.terrain.getHeightAt(x, z);
  private readonly onJetFlybyCb = () => this.audio.playJetFlyby();
  private readonly onAirstrikeBombsCb = (strikeTarget: Vector3) => this.executeAirstrikeBombs(strikeTarget);
  private readonly onPlayerSuppressCb = (amt: number) => this.player.addSuppression(amt);
  private readonly onPlayerShakeCb = (amt: number) => {
    this.player.addScreenShake(amt);
    if (amt >= 0.42 && this.phase === 'PLAYING' && this.player.alive) {
      this.hud.triggerConcussionFlash(Math.min(1, amt));
    }
  };
  private readonly onObjectiveCapturedCb = (obj: any, newOwner: 'US' | 'RU', playerInside: boolean) => {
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
  private readonly menuTarget = new Vector3(4, 8, -6);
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
    let liveFogDensity = 0.00078;
    if (!this.lastThermalState && !this.lastUnderwaterState) {
      const altT = Math.max(0, Math.min(1, (this.camera.position.y - 160) / 880));
      liveFogDensity = 0.00078 * (1 - altT * 0.48);
      if (Math.abs(this.scene.fogDensity - liveFogDensity) > 1e-6) {
        this.scene.fogDensity = liveFogDensity;
      }
    }
    this.terrain.update(this.elapsedSec, this.camera.position, liveFogDensity);

    if (this.phase !== 'PAUSED' && this.phase !== 'LOADING') {
      this.world.update(dt, this.onJetFlybyCb, this.onAirstrikeBombsCb, this.camera.position);
      this.destruction.update(dt, this.elapsedSec, this.camera.position);
      this.vfx.update(dt, this.onTerrainHeightCb);

      const { allSoldiers, vehTargets } = this.buildCombatTargets();
      this.vehicles.syncCombatContext(allSoldiers, this.camera.position);

      this.ballistics.update(
        dt,
        allSoldiers,
        vehTargets,
        this.player.position,
        this.onPlayerSuppressCb,
        this.onPlayerShakeCb
      );

      const isOverview = this.phase === 'MENU' || this.phase === 'DEPLOY';
      const isZoomed = this.camera.fov < 0.72;
      const focusX = isOverview ? 4 : this.player.position.x;
      const focusZ = isOverview ? -6 : this.player.position.z;
      const snapX = Math.round(focusX * 0.25) * 4;
      const snapZ = Math.round(focusZ * 0.25) * 4;
      this.sunLight.position.set(snapX + 96, 60, snapZ + 135);

      this.shadowListTimer -= dt;
      const smList = this.csm?.getShadowMap()?.renderList;
      if (smList && (snapX !== this.lastShadowSnapX || snapZ !== this.lastShadowSnapZ || this.shadowListTimer <= 0)) {
        this.lastShadowSnapX = snapX;
        this.lastShadowSnapZ = snapZ;
        this.shadowListTimer = 0.25;
        smList.length = 0;
        for (let i = 0; i < this.globalShadowCasters.length; i++) {
          const gm = this.globalShadowCasters[i];
          if (gm.isEnabled()) smList.push(gm);
        }
        const shadowRad = 104;
        const canopyRad = 82;
        for (let i = 0; i < this.localShadowCasters.length; i++) {
          const lm = this.localShadowCasters[i];
          if (!lm.isEnabled()) continue;
          if (lm.hasThinInstances) {
            const bs = lm.getBoundingInfo().boundingSphere;
            const dx = bs.centerWorld.x - snapX;
            const dz = bs.centerWorld.z - snapZ;
            const lim = canopyRad + bs.radiusWorld;
            if (dx * dx + dz * dz <= lim * lim) {
              smList.push(lm);
            }
          } else {
            const pos = lm.getAbsolutePosition();
            const dx = pos.x - snapX;
            const dz = pos.z - snapZ;
            if (dx * dx + dz * dz <= shadowRad * shadowRad) {
              smList.push(lm);
            }
          }
        }
      }

      const preCamX = this.camera.position.x;
      const preCamZ = this.camera.position.z;
      this.vehicles.update(dt, allSoldiers, this.camera.position, isZoomed);
      this.ai.update(
        dt,
        this.elapsedSec,
        this.player.position,
        this.player.alive && this.phase === 'PLAYING',
        'US',
        isZoomed,
        this.camera.position,
        isOverview
      );

      if (this.phase === 'PLAYING') {
        this.player.update(dt, vehTargets);
      }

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
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
        this.player.forceLeaveVehicle();
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        this.hud.showGameOver(this.conquest.winner, this.conquest, this.player);
        this.setPhase('GAMEOVER');
      }

      if (this.phase === 'MENU') {
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.menuOrbitAngle += dt * 0.075;
        const r = 245;
        this.camera.position.set(
          Math.cos(this.menuOrbitAngle) * r + 4,
          74 + Math.sin(this.menuOrbitAngle * 1.4) * 7.5,
          Math.sin(this.menuOrbitAngle) * r - 6
        );
        this.camera.setTarget(this.menuTarget);
        this.camera.fov = (56 * Math.PI) / 180;
      } else if (this.phase === 'DEPLOY') {
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.camera.position.set(-16, 415, -108);
        this.camera.setTarget(this.deployTarget);
        this.camera.fov = (52 * Math.PI) / 180;
        this.hud.updateDeployScreen(this.conquest, this.terrain, this.ai, this.vehicles, dt);
      } else if (this.phase === 'PLAYING') {
        // Tactical Death Recap Killcam countdown & killer camera drift
        if (!this.player.alive && this.deathRecapTimer > 0) {
          this.deathRecapTimer -= dt;
          if (this.deathKillerPos) {
            (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
            this.camera.upVector.set(0, 1, 0);
            this.camera.position.y = Math.max(
              this.terrain.getHeightAt(this.camera.position.x, this.camera.position.z) + 0.85,
              this.camera.position.y + dt * 0.85
            );
            this.camera.setTarget(this.deathKillerPos);
          }
          this.hud.updateDeathRecap(this.deathRecapTimer, this.deathRecapDuration);
          if (this.deathRecapTimer <= 0) {
            this.deathKillerPos = null;
            this.hud.hideDeathRecap();
            this.setPhase('DEPLOY');
          }
        }

        if (this.phase === 'PLAYING') {
          const cv = this.player.currentVehicle;
          const javelinCluOn = Boolean(
            !cv &&
              this.player.alive &&
              this.player.isAds &&
              this.player.slots.length > 0 &&
              this.player.getActiveWeapon().scopeType === 'javelin'
          );
          const thermalOn =
            javelinCluOn ||
            Boolean(
              cv &&
                cv.isFirstPersonCam &&
                cv.isThermalOptic &&
                (cv.type === 'tank' || cv.type === 'warship' || (cv.type === 'submarine' && cv.subDepth <= 6.2))
            );
          const underwaterOn = !thermalOn && this.camera.position.y < this.terrain.waterLevel - 0.08;
          this.syncThermalPostFX(thermalOn);
          this.syncUnderwaterPostFX(underwaterOn);
          const incomingMissileDist =
            cv && this.player.alive ? this.ballistics.getIncomingMissileDistance(cv.id, cv.position) : -1;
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
            this.camera,
            incomingMissileDist,
            this.audio
          );
        }
      }

      // Only re-run vehicle visibility when camera jumped/zoom-toggled since vehicles.update() (eliminates duplicate loop!)
      const camJumpSq = (this.camera.position.x - preCamX) ** 2 + (this.camera.position.z - preCamZ) ** 2;
      const nowZoomed = this.camera.fov < 0.72;
      if (camJumpSq > 64 || nowZoomed !== isZoomed) {
        this.vehicles.refreshVisibility(this.camera.position, nowZoomed);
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
        this.vehicles.syncCombatContext(allSoldiers, this.camera.position);
        const drop = center.add(new Vector3((i - 1.5) * 12, 0, (i - 1.5) * 7));
        drop.y = this.terrain.getHeightAt(drop.x, drop.z);
        this.ballistics.applyExplosion(
          drop,
          24,
          420,
          2.6,
          'player',
          'US',
          'F-15 AIRSTRIKE',
          allSoldiers,
          vehTargets,
          this.player.position,
          (a) => this.player.addScreenShake(a),
          4.2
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
        vehiclesTotal: this.vehicles.vehicles.length,
        vehiclesAlive: this.vehicles.vehicles.filter((v) => v.alive).length,
        spawnPadCount: this.vehicles.spawnPads.length,
        towerState: this.destruction.towerState,
        playerHp: Math.round(this.player.hp),
        playerScore: this.player.stats.score,
        playerClass: this.player.stats.classId,
        playerLoadout: { ...this.player.activeLoadout },
        playerPos: [
          Number(this.player.position.x.toFixed(1)),
          Number(this.player.position.y.toFixed(1)),
          Number(this.player.position.z.toFixed(1)),
        ],
        inVehicle: this.player.currentVehicle?.name ?? null,
        underwaterFx: this.lastUnderwaterState,
        hasLocalStorageWrites: window.localStorage.length,
      }),
      getPlayerState: () => {
        const slot = this.player.slots.length > 0 ? this.player.getActiveSlot() : null;
        const veh = this.player.currentVehicle;
        return {
          alive: this.player.alive,
          score: this.player.stats.score,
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
          grounded: this.player.grounded,
          isAds: this.player.isAds,
          isAdsToggled: this.player.isAdsToggled,
          isCrouching: this.player.isCrouching,
          isSprinting: this.player.isSprinting,
          isSwimming: this.player.isSwimming,
          isParachuting: this.player.isParachuting,
          freefallAltitude: Number(this.player.freefallAltitude.toFixed(1)),
          freefallSpeedKmh: this.player.freefallSpeedKmh,
          isReloading: this.player.isReloading,
          isFreeLooking: this.player.isFreeLooking,
          pointerLocked: this.player.pointerLocked,
          scopeZoom: Number(this.player.scopeZoom.toFixed(2)),
          vehicleOpticZoom: Number(this.player.vehicleOpticZoom.toFixed(2)),
          vehicleChaseDist: Number(this.player.vehicleChaseDist.toFixed(2)),
          borderSlowFactor: Number(this.player.borderSlowFactor.toFixed(3)),
          ceilingSlowFactor: Number(this.player.ceilingSlowFactor.toFixed(3)),
          vehicleToggleCooldown: Number(this.player.vehicleToggleCooldown.toFixed(3)),
          cameraFovDeg: Number(((this.camera.fov * 180) / Math.PI).toFixed(2)),
          mag: slot?.mag ?? 0,
          reserve: slot?.reserve ?? 0,
          activeWeapon: slot?.def.id ?? null,
          activeSlot: this.player.activeSlot,
          slotWeapons: this.player.slots.map((s) => s.def.id),
          activeLoadout: { ...this.player.activeLoadout },
          lockState: this.player.lockState,
          lockProgress: Number(this.player.lockProgress.toFixed(2)),
          lockTargetVehicleId: this.player.lockTargetVehicleId,
          lockTargetName: this.player.lockTargetName,
          lockTargetDist: this.player.lockTargetDist,
          inVehicleId: veh?.id ?? null,
          inVehicleType: veh?.type ?? null,
          inVehicleTeam: veh?.team ?? null,
          inVehicleHomeTeam: veh?.homeTeam ?? null,
          inVehicleFirstPerson: veh?.isFirstPersonCam ?? false,
          inVehicleThermal: veh?.isThermalOptic ?? false,
          subDepth: veh ? Number(veh.subDepth.toFixed(2)) : 0,
        };
      },
      getProjectiles: () => this.ballistics.getActiveProjectilesSnapshot(),
      getVehicles: () =>
        this.vehicles.vehicles.map((v) => ({
          id: v.id,
          padId: v.padId,
          isExtraClone: v.isExtraClone,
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
          subDepth: Number(v.subDepth.toFixed(2)),
          borderSlowFactor: Number(v.borderSlowFactor.toFixed(3)),
          ceilingSlowFactor: Number(v.ceilingSlowFactor.toFixed(3)),
          boostEnergy: Number(v.boostEnergy.toFixed(2)),
          secondaryHeat: Number(v.secondaryHeat.toFixed(2)),
          rocketsAmmo: v.rocketsAmmo,
          driverId: v.driverId,
          respawnTimer: Number(v.respawnTimer.toFixed(2)),
          abandonedTimer: Number(v.abandonedTimer.toFixed(2)),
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
      getSpawnPads: () =>
        this.vehicles.spawnPads.map((p) => ({
          padId: p.padId,
          type: p.template.type,
          homeTeam: p.template.homeTeam,
          respawnTimer: Number(p.respawnTimer.toFixed(2)),
          cloneCounter: p.cloneCounter,
          pos: [Number(p.spawnPos.x.toFixed(1)), Number(p.spawnPos.y.toFixed(1)), Number(p.spawnPos.z.toFixed(1))],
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
          return {
            id: v.id,
            type: v.type,
            clear,
            waterDepth: Number(this.terrain.getWaterDepthAt(v.position.x, v.position.y, v.position.z).toFixed(2)),
          };
        });
        // Audit ALL 6 archipelago bridges for soffit clearance (zero terrain pokethrough) + shipping headroom!
        const bridgeAudits = ARCHIPELAGO_BRIDGES.map((br) => {
          const centerDeckY = Number(this.terrain.getBridgeDeckHeight(br.cx, br.cz).toFixed(2));
          const centerGroundY = Number(this.terrain.getGroundHeightOnly(br.cx, br.cz).toFixed(2));
          const underWalk = this.terrain.getWalkableHeightAt(br.cx, centerGroundY, br.cz);
          const onWalk = this.terrain.getWalkableHeightAt(br.cx, centerDeckY, br.cz);
          let maxPokethrough = -99;
          for (let s = -9; s <= 9; s++) {
            const frac = s / 10; // [-0.9, +0.9] inner bridge deck
            const sx = br.cx + br.cos * (frac * br.halfSpan);
            const sz = br.cz - br.sin * (frac * br.halfSpan);
            const deckY = this.terrain.getBridgeDeckHeight(sx, sz);
            const gY = this.terrain.getGroundHeightOnly(sx, sz);
            const poke = gY - (deckY - 0.5);
            if (poke > maxPokethrough) maxPokethrough = poke;
          }
          return {
            id: br.id,
            span: Number((br.halfSpan * 2).toFixed(1)),
            centerDeckY,
            centerGroundY,
            shippingHeadroomM: Number((centerDeckY - 1.05 - this.terrain.waterLevel).toFixed(2)),
            maxTerrainAboveSoffitM: Number(maxPokethrough.toFixed(2)),
            zeroPokethrough: maxPokethrough <= 0.05,
            underBridgeStaysUnder: !underWalk.onBridge && underWalk.y < centerDeckY - 2,
            onBridgeStaysOn: onWalk.onBridge && Math.abs(onWalk.y - centerDeckY) < 0.05,
          };
        });
        return {
          colliderCount: this.destruction.colliders.length,
          activeColliderCount: activeColliders.length,
          cylinderCount: activeCylinders.length,
          invalidColliders,
          vehicleCount: vehicleChecks.length,
          vehiclesClearCount: vehicleChecks.filter((vc) => vc.clear).length,
          blockedVehicles: vehicleChecks.filter((vc) => !vc.clear).map((vc) => vc.id),
          vehicleChecks,
          bridgeCount: bridgeAudits.length,
          allBridgesClean: bridgeAudits.every((b) => b.zeroPokethrough && b.underBridgeStaysUnder && b.onBridgeStaysOn),
          bridgeAudits,
          waterLevel: this.terrain.waterLevel,
        };
      },
      goMenu: () => this.setPhase('MENU'),
      goDeploy: () => this.setPhase('DEPLOY'),
      deploy: (classId: ClassId = 'assault', spawnId = 'HQ_US', loadout?: PlayerLoadout) => {
        this.hud.selectClass(classId);
        if (loadout) this.hud.setClassLoadout(classId, loadout);
        this.deployPlayer(classId, spawnId, loadout ?? this.hud.getSelectedLoadout(classId));
      },
      switchSlot: (idx: number) => this.player.switchSlot(idx),
      teleport: (x: number, z: number, yaw = 0, pitch = 0) => {
        this.player.position.set(x, this.terrain.getHeightAt(x, z), z);
        this.player.yaw = yaw;
        this.player.pitch = pitch;
      },
      healPlayer: () => {
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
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
          veh.position.set(-72, Math.max(0, this.terrain.getHeightAt(-72, -52)) + 30, -52);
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
          veh.position.set(-96, Math.max(0, this.terrain.getHeightAt(-96, -78)) + 58, -78);
          veh.yaw = 0.72;
          veh.turretYaw = 0.72;
          veh.pitch = -0.05;
          veh.roll = -0.22;
          veh.flightThrottle = 0.85;
          veh.hasLiftedOff = true;
          veh.velocity.set(Math.sin(0.72) * 58, 2, Math.cos(0.72) * 58);
          this.player.syncVehicleCamera(0.72, -0.04);
        } else if (type === 'tank') {
          veh.position.set(-16, this.terrain.getHeightAt(-16, -12), -12);
          veh.yaw = 0.80;
          veh.turretYaw = 0.96;
          this.player.syncVehicleCamera(0.96, 0.04);
        } else if (type === 'jeep') {
          veh.position.set(-24, this.terrain.getHeightAt(-24, -18), -18);
          veh.yaw = 0.76;
          veh.turretYaw = 0.94;
          this.player.syncVehicleCamera(0.94, 0.04);
        } else if (type === 'patrol_boat') {
          veh.position.set(-92, this.terrain.waterLevel, -162);
          veh.yaw = 0.42;
          veh.turretYaw = 0.42;
          veh.velocity.set(Math.sin(0.42) * 14, 0, Math.cos(0.42) * 14);
          this.player.syncVehicleCamera(0.42, 0.08);
        } else if (type === 'warship') {
          veh.position.set(-78, this.terrain.waterLevel, -126);
          veh.yaw = 0.16;
          veh.turretYaw = 0.25;
          veh.velocity.set(Math.sin(0.16) * 8, 0, Math.cos(0.16) * 8);
          this.player.syncVehicleCamera(0.25, 0.08);
        } else if (type === 'submarine') {
          veh.position.set(-116, this.terrain.waterLevel, -110);
          veh.subDepth = 0;
          veh.targetSubDepth = 0;
          veh.yaw = 0.58;
          veh.turretYaw = 0.58;
          veh.velocity.set(Math.sin(0.58) * 7, 0, Math.cos(0.58) * 7);
          this.player.syncVehicleCamera(0.58, 0.08);
        }
        return true;
      },
      setSubDepth: (depthMeters: number) => {
        const v = this.player.currentVehicle;
        if (v && v.type === 'submarine') {
          const d = Math.max(0, Math.min(20, depthMeters));
          v.subDepth = d;
          v.targetSubDepth = d;
          v.position.y = this.terrain.waterLevel - d;
        }
      },
      setTankThermal: (on: boolean) => {
        const v = this.player.currentVehicle;
        if (v && (v.type === 'tank' || v.type === 'warship' || v.type === 'submarine')) {
          v.isThermalOptic = on;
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
      getEngineCaps: () => {
        const caps = this.engine.getCaps();
        const glInfo = this.engine.getGlInfo();
        return {
          webGLVersion: this.engine.webGLVersion,
          renderer: glInfo.renderer,
          vendor: glInfo.vendor,
          maxTextureSize: caps.maxTextureSize,
          maxAnisotropy: caps.maxAnisotropy,
          textureHalfFloatRender: caps.textureHalfFloatRender,
          maxMSAASamples: caps.maxMSAASamples,
          shadowsEnabled: Boolean(this.csm),
          postFXEnabled: Boolean(this.pipeline),
        };
      },
      getCompoundHitboxAudit: () => {
        const byType: Record<string, { count: number; parts: string[] }> = {};
        for (const v of this.vehicles.vehicles) {
          if (!byType[v.type]) {
            byType[v.type] = {
              count: v.hitboxParts.length,
              parts: v.hitboxParts.map((p) => `${p.name}(${p.zone}:${p.dmgMult}x${p.attach === 'turret' ? ':T' : ''})`),
            };
          }
        }
        return {
          soldierZones: ['head', 'chest', 'abdomen', 'arm_l', 'arm_r', 'leg_l', 'leg_r'],
          vehiclesByType: byType,
        };
      },
      testCompoundRay: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
        const { allSoldiers, vehTargets } = this.buildCombatTargets();
        return this.ballistics.raycastCompoundTest(
          new Vector3(ax, ay, az),
          new Vector3(bx, by, bz),
          allSoldiers,
          vehTargets
        );
      },
      setVehicleTurretYaw: (vehicleId: string, turretYaw: number) => {
        const v = this.vehicles.vehicles.find((x) => x.id === vehicleId);
        if (!v) return false;
        v.turretYaw = turretYaw;
        if (v.turretNode) v.turretNode.rotation.y = v.turretYaw - v.yaw;
        return true;
      },
      getAINavAudit: () => this.ai.getNavAudit(),
      triggerTestExplosion: (
        x: number,
        y: number,
        z: number,
        radius = 18,
        maxDmg = 280,
        fxScale = 3.2,
        attackerTeam: 'US' | 'RU' = 'US'
      ) => {
        const { allSoldiers, vehTargets } = this.buildCombatTargets();
        this.ballistics.applyExplosion(
          new Vector3(x, y, z),
          radius,
          maxDmg,
          2.2,
          'environment',
          attackerTeam,
          'TEST DETONATION',
          allSoldiers,
          vehTargets,
          this.player.position,
          this.onPlayerShakeCb,
          fxScale,
          false,
          false,
          this.onPlayerSuppressCb
        );
      },
      resetMatch: () => this.resetMatch(),
      getSettings: () => ({ ...this.settings }),
      openPause: (fromDeploy = false) => {
        this.pauseReturnPhase = fromDeploy ? 'DEPLOY' : 'PLAYING';
        this.hud.setPauseContext(fromDeploy);
        this.setPhase('PAUSED');
      },
      simulateDeathRecap: (headshot = true) => {
        const killer = this.ai.bots.find((b) => b.alive && b.stats.team === 'RU');
        this.player.hp = 0;
        this.player.alive = false;
        this.player.stats.alive = false;
        this.player.forceLeaveVehicle();
        this.viewModel.setVisible(false);
        this.player.onPlayerDied?.({
          killerName: killer?.stats.name ?? 'SGT. VOLKOV [ALPHA-2]',
          killerTeam: 'RU',
          weaponName: 'AK-12M',
          distanceMeters: 64,
          killerHp: 74,
          killerMaxHp: 100,
          headshot,
          isVehicleKill: false,
          isSelfKill: false,
          killerPos: killer ? killer.position.clone() : this.player.position.add(new Vector3(12, 2, 18)),
        });
      },
      simulateGameOver: (winner: 'US' | 'RU' = 'US') => {
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
        this.player.forceLeaveVehicle();
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        this.hud.showGameOver(winner, this.conquest, this.player);
        this.setPhase('GAMEOVER');
      },
      setCamera: (x: number, y: number, z: number, tx: number, ty: number, tz: number) => {
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.camera.position.set(x, y, z);
        this.camera.setTarget(new Vector3(tx, ty, tz));
        this.vehicles.refreshVisibility(this.camera.position, this.camera.fov < 0.72);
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
      renderOnly: () => {
        this.scene.render();
      },
    };
  }
}
