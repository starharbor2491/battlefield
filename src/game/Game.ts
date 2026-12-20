import {
  AbstractMesh,
  Color3,
  Color4,
  ColorCurves,
  DefaultRenderingPipeline,
  DirectionalLight,
  Effect,
  Engine,
  FreeCamera,
  HDRCubeTexture,
  HemisphericLight,
  ImageProcessingConfiguration,
  PostProcess,
  Scene,
  SceneInstrumentation,
  ShadowGenerator,
  Vector3,
} from './babylon';
import { AISystem, BotAgent } from './AISystem';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import { IMPACT_FEEDBACK_PROFILES, ImpactFeedbackTier, islandEllipseNormSq } from './CombatInvariants';
import {
  ACTIVE_MAP,
  ARCHIPELAGO_BRIDGES,
  ClassId,
  DeathRecapInfo,
  GameMode,
  GamePhase,
  GameSettings,
  HQ_SPAWNS,
  IslandDef,
  IslandId,
  MAP_HALF,
  MAP_SIZE,
  MAPS,
  MapId,
  OBJECTIVES,
  PlayerLoadout,
  Team,
  VehicleType,
  getAltitudeGravityScale,
  getSpaceSkyFactor,
  isAirVehicle,
  isNavalVehicle,
  setActiveMap,
} from './Config';
import { ConquestMode, ObjectiveState } from './ConquestMode';
import { DestructionSystem } from './DestructionSystem';
import { canTransitionPhase } from './GamePhaseMachine';
import { HUDController } from './HUDController';
import { P2PManager, P2PMessage, P2PStateMsg } from './P2PManager';
import { PlayerController } from './PlayerController';
import { RemotePlayer } from './RemotePlayer';
import { JupiterKeisEasterEgg } from './JupiterKeisEasterEgg';
import { TerrainSystem } from './TerrainSystem';
import { VehicleInstance, VehicleSystem } from './VehicleSystem';
import { VFXSystem } from './VFXSystem';
import { ViewModelSystem } from './ViewModelSystem';
import { HitTargetSoldier, HitTargetVehicle, WeaponBallistics } from './WeaponBallistics';
import { WorldBuilder } from './WorldBuilder';

/**
 * BATTLEFIELD: IRON HORIZON — Master Babylon.js Combined-Arms Engine
 * Conquest Large (48P) & 1v1 WebRTC P2P across 3 unique 1760m theatres (Land, Sea & Air).
 */
export class BattlefieldGame {
  public engine: Engine;
  public scene: Scene;
  public camera: FreeCamera;
  public phase: GamePhase = 'LOADING';
  public activeMapId: MapId = 'iron_archipelago';
  public gameMode: GameMode = 'conquest';
  public duelKillLimit = 5;
  private mapSwitchInFlight = false;
  private pendingMapId: MapId | null = null;
  private pendingEnterDeploy = false;
  private p2pSendAccum = 0;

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
  public p2p = new P2PManager();
  public assets!: AssetManager;
  public terrain!: TerrainSystem;
  public vfx!: VFXSystem;
  public destruction!: DestructionSystem;
  public world!: WorldBuilder;
  public conquest!: ConquestMode;
  public ballistics!: WeaponBallistics;
  public jupiterEgg!: JupiterKeisEasterEgg;
  public vehicles!: VehicleSystem;
  public ai!: AISystem;
  public remotePlayer!: RemotePlayer;
  public viewModel!: ViewModelSystem;
  public player!: PlayerController;
  public hud!: HUDController;
  private cachedAllVehTargets: HitTargetVehicle[] = [];

  private sunLight!: DirectionalLight;
  private hemiLight!: HemisphericLight;
  private csm: ShadowGenerator | null = null;
  private globalShadowCasters: AbstractMesh[] = [];
  private localShadowCasters: AbstractMesh[] = [];
  private pipeline: DefaultRenderingPipeline | null = null;
  private masterFxPostProcess: PostProcess | null = null;
  private masterFxAttached = false;
  private masterFxShaderRegistered = false;
  private pendingNukeVehicle: VehicleInstance | null = null;
  private instrumentation!: SceneInstrumentation;
  private elapsedSec = 0;
  private duelElapsedSec = 0;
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
  private readonly listenerAbort = new AbortController();
  private bootTimings: Record<string, number> = {};
  private lastSwitchTimings: Record<string, number> = {};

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
    this.scene.fogDensity = 0.00044;
    // Zero-compromise Babylon.js render optimizations: game uses custom FPS/vehicle raycasts (not scene pointer picking!)
    this.scene.skipPointerMovePicking = true;
    this.scene.skipPointerDownPicking = true;
    this.scene.skipPointerUpPicking = true;
    this.scene.constantlyUpdateMeshUnderPointer = false;

    this.camera = new FreeCamera('main_cam', new Vector3(-160, 78, -200), this.scene);
    this.camera.minZ = 0.08;
    this.camera.maxZ = 14000;
    this.camera.fov = (this.settings.fov * Math.PI) / 180;
    this.camera.setTarget(new Vector3(4, 6, -6));

    this.audio = new AudioManager();

    this.hud = new HUDController(this.scene, this.settings, {
      onEnterDeploy: () => {
        this.audio.unlock();
        if (this.mapSwitchInFlight) {
          this.pendingEnterDeploy = true;
          return;
        }
        if (this.gameMode === 'duel_1v1' || this.p2p.role !== 'none') {
          this.leaveP2PMode();
        }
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
        this.hud.setScoreboardVisible(show, this.conquest, this.player, this.ai, true, this.remotePlayer, this.gameMode);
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
        this.hud.closeNukeTargetingUI();
        this.player.forceLeaveVehicle();
        this.cleanupSpaceStationEncounter();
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
        this.hud.closeNukeTargetingUI();
        this.player.forceLeaveVehicle();
        this.cleanupSpaceStationEncounter();
        this.player.clearInputs();
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        this.player.alive = false;
        this.player.stats.alive = false;
        this.viewModel.setVisible(false);
        if (this.gameMode === 'duel_1v1' || this.p2p.role !== 'none') {
          this.leaveP2PMode();
        }
        this.setPhase('MENU');
      },
      onPlayAgain: () => {
        if (this.gameMode === 'duel_1v1') {
          if (this.p2p.isConnected()) {
            this.p2p.send({ type: 'rematch', mapId: this.activeMapId, killLimit: this.duelKillLimit }, true);
            void this.launch1v1Duel(this.activeMapId, this.duelKillLimit);
          } else {
            this.leaveP2PMode();
            this.resetMatch();
          }
        } else {
          this.resetMatch();
        }
      },
      onSettingsChanged: () => {
        this.audio.setVolume(this.settings.volume);
        this.applyGraphicsQuality();
      },
      onSelectMap: (mapId) => {
        void this.switchMap(mapId);
      },
      onOpenP2PLobby: () => {
        this.audio.unlock();
        this.hud.setP2PLobbyVisible(true);
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      },
      onCloseP2PLobby: () => {
        this.hud.setP2PLobbyVisible(false);
        if (this.gameMode !== 'duel_1v1' && this.p2p.role !== 'none') {
          this.p2p.disconnect(true);
        }
      },
      onP2PHostCreate: () => {
        this.p2p.hostRoom();
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      },
      onP2PJoin: (code) => {
        this.p2p.joinRoom(code);
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      },
      onP2PMapChange: (mapId) => {
        void this.switchMap(mapId).then(() => {
          this.sendP2PLobbySync();
          this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
        });
      },
      onP2PKillLimitChange: (kills) => {
        this.duelKillLimit = Math.max(1, Math.min(25, kills));
        this.sendP2PLobbySync();
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      },
      onP2PGenerateOffer: () => this.p2p.createManualOffer(),
      onP2PGenerateAnswer: (offerCode) => this.p2p.acceptManualOffer(offerCode),
      onP2PApplyAnswer: (answerCode) => this.p2p.applyManualAnswer(answerCode),
      onP2PDisconnect: () => {
        this.leaveP2PMode();
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      },
      onP2PStartDuel: () => {
        if (!this.p2p.isConnected()) return;
        this.p2p.send({ type: 'start', mapId: this.activeMapId, killLimit: this.duelKillLimit }, true);
        void this.launch1v1Duel(this.activeMapId, this.duelKillLimit);
      },
    });

    const { signal } = this.listenerAbort;
    window.addEventListener('resize', () => this.engine.resize(), { signal });
    window.addEventListener('keydown', (e) => this.handleGlobalKeys(e), { signal });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Tab') {
        this.scoreboardOpen = false;
        if (this.phase === 'PLAYING') {
          this.hud.setScoreboardVisible(false, this.conquest, this.player, this.ai, false, this.remotePlayer, this.gameMode);
        }
      }
    }, { signal });
    const closeScoreboardOnFocusLoss = () => {
      if (this.scoreboardOpen) {
        this.scoreboardOpen = false;
        this.hud.setScoreboardVisible(false, this.conquest, this.player, this.ai, false, this.remotePlayer, this.gameMode);
      }
    };
    window.addEventListener('blur', closeScoreboardOnFocusLoss, { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) closeScoreboardOnFocusLoss();
    }, { signal });
  }

  public dispose(): void {
    this.listenerAbort.abort();
    for (const tid of this.matchTimers) window.clearTimeout(tid);
    this.matchTimers.clear();
    this.p2p.disconnect(true);
    this.player?.dispose();
    this.hud?.dispose();
    this.audio.cancelPendingEffects();
    this.world?.dispose();
    this.engine.stopRenderLoop();
    this.scene.dispose();
    this.engine.dispose();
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
    const bootT0 = performance.now();
    this.hud.setPhase('LOADING');
    this.hud.setLoadingProgress(5, 'CONFIGURING HYPERREALISTIC PBR & HDRI LIGHTING...');

    this.setupLightingAndIBL();

    this.assets = new AssetManager(this.scene);
    await this.assets.loadAll((pct, label) => this.hud.setLoadingProgress(pct, label));
    this.bootTimings.assetsBootMs = Math.round(performance.now() - bootT0);

    // Begin streaming first-person weapon & gadget GLBs in parallel while world/vehicles/AI construct!
    void this.assets.startDeferredLoad();

    const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

    this.hud.setLoadingProgress(88, 'SCULPTING IRON ARCHIPELAGO TERRAIN & SEAS...');
    await yieldFrame();

    const worldT0 = performance.now();
    this.terrain = new TerrainSystem(this.scene, this.assets);
    this.bootTimings.terrainMs = Math.round(performance.now() - worldT0);
    const vfxT0 = performance.now();
    this.vfx = new VFXSystem(this.scene);
    this.syncVolumetricLighting();
    this.destruction = new DestructionSystem(this.scene, this.terrain, this.vfx, this.audio);
    this.bootTimings.vfxMs = Math.round(performance.now() - vfxT0);

    const wbT0 = performance.now();
    this.world = new WorldBuilder(this.scene, this.assets, this.terrain, this.destruction, this.vfx);
    await this.world.build((pct, label) => this.hud.setLoadingProgress(pct, label));
    this.bootTimings.worldBuildMs = Math.round(performance.now() - wbT0);
    this.bootTimings.worldMs = Math.round(performance.now() - worldT0);

    this.hud.setLoadingProgress(93, 'STAGING COMBINED-ARMS ARMOR, AIR & NAVAL FLEET...');
    await yieldFrame();

    const sysT0 = performance.now();
    this.conquest = new ConquestMode(this.scene, this.terrain, this.world.shadowCasters, this.destruction);
    this.ballistics = new WeaponBallistics(this.scene, this.assets, this.terrain, this.destruction, this.vfx, this.audio);
    this.jupiterEgg = new JupiterKeisEasterEgg(this.scene, this.assets, this.ballistics, this.vfx, this.audio);
    this.jupiterEgg.setCallbacks(
      (keiName, isBoss, attackerId, weaponName, scoreBonus) => {
        if (attackerId === 'player') {
          this.player.stats.kills++;
          this.player.addScore(scoreBonus);
          this.hud.showHitmarker(isBoss, true);
          this.audio.playHitmarker(isBoss, true);
          this.triggerImpactFeedback(isBoss ? 'boss' : 'vehicle');
          const enemyTeam: Team = this.player.stats.team === 'US' ? 'RU' : 'US';
          this.hud.pushKillFeed(this.player.stats.name, this.player.stats.team, keiName, enemyTeam, weaponName, isBoss);
          this.hud.pushScoreEvent(
            isBoss ? 'JUPITER 2011 INCIDENT RESOLVED!' : `${keiName} SHATTERED`,
            scoreBonus,
            true
          );
        }
      },
      (_keiName, _dmg, isBoss, attackerId) => {
        if (attackerId === 'player') {
          this.hud.showHitmarker(isBoss, false);
          this.audio.playHitmarker(isBoss, false);
        }
      },
      (spawnPos, bounds) => {
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        this.player.enterZeroGShip(spawnPos, bounds);
      },
      (returnPos) => {
        this.player.exitZeroGShip(returnPos);
        this.hud.showCenterBanner('ESCAPE POD DEPLOYED', 'RETURNING TO EARTH AIRSPACE — PARACHUTE OPEN', true, true);
      }
    );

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

    this.hud.setLoadingProgress(96, 'DEPLOYING 48-COMBATANT TACTICAL SQUADS...');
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

    this.remotePlayer = new RemotePlayer(this.scene, this.assets, this.vehicles, this.ballistics, this.audio);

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
    this.player.canAcceptInput = () => this.phase === 'PLAYING' && !this.hud.isNukeTargetingOpen();
    this.player.resolveMeleeTargets = () => this.buildCombatTargets().allSoldiers;
    this.player.onRequestExitZeroGShip = () => this.jupiterEgg?.requestExitShip();
    this.vehicles.onPlayerShake = this.onPlayerShakeCb;
    this.vehicles.onRequestNukeTargeting = (veh) => this.openNuclearTargetingForVehicle(veh);
    this.ballistics.onNuclearIcbmImpact = (islandId, pos, ownerId, team) =>
      this.handleNuclearIslandObliteration(islandId, pos, ownerId, team);
    this.vehicles.onPlayerRoadkill = (_vehName, killed) => {
      this.hud.showHitmarker(false, killed);
      if (killed) {
        this.player.addScore(25);
        this.hud.pushScoreEvent('ROADKILL BONUS', 25, true);
        this.triggerImpactFeedback('roadkill');
      }
    };
    this.vfx.onBlastFlash = (pos, scale) => {
      if (this.phase !== 'PLAYING' || !this.player.alive) return;
      const dist = Vector3.Distance(this.camera.position, pos);
      const maxRange = 52 * Math.min(2.6, scale * 0.72);
      if (dist < maxRange) {
        const falloff = Math.pow(1 - dist / maxRange, 1.8);
        const flashStrength = Math.min(0.92, falloff * (0.35 + scale * 0.22));
        if (flashStrength > 0.08) {
          this.hud.triggerConcussionFlash(flashStrength);
          this.player.addScreenShake(Math.min(0.65, falloff * 0.32 * scale));
        }
      }
    };
    this.bootTimings.systemsMs = Math.round(performance.now() - sysT0);

    // Wire WebRTC 1v1 P2P PeerManager callbacks
    this.p2p.onStatusChange = (snap) => {
      if (this.hud.isP2PLobbyOpen()) {
        this.hud.updateP2PLobbyUI(snap, this.activeMapId, this.duelKillLimit);
      }
      if (this.gameMode === 'duel_1v1') {
        this.hud.updateDuelHud(
          this.gameMode,
          this.player.stats.kills,
          this.remotePlayer.stats.kills,
          this.duelKillLimit,
          this.player.stats.team,
          snap
        );
      }
    };
    this.p2p.onPeerConnected = () => {
      if (this.p2p.role === 'host') {
        this.sendP2PLobbySync();
      }
      if (this.hud.isP2PLobbyOpen()) {
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      }
    };
    this.p2p.onPeerDisconnected = () => {
      if (this.hud.isP2PLobbyOpen()) {
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      }
      if (this.gameMode === 'duel_1v1') {
        this.remotePlayer.setActive(false);
        if (this.phase === 'GAMEOVER') {
          this.hud.setGameOverPeerDisconnected();
        }
        this.hud.showCenterBanner('1V1 P2P LINK LOST', 'RIVAL DISCONNECTED — PRESS ESC TO RETURN TO TITLE', true, true);
      }
    };
    this.p2p.onMessage = (msg) => this.handleP2PMessage(msg);

    // Wire high-impact Battlefield events
    this.player.onLocalFire = (origin, dir, wpnId, vehType, isSec) => {
      if (this.gameMode === 'duel_1v1' && this.p2p.isConnected()) {
        this.p2p.send(
          {
            type: 'fire',
            ox: Math.round(origin.x * 100) * 0.01,
            oy: Math.round(origin.y * 100) * 0.01,
            oz: Math.round(origin.z * 100) * 0.01,
            dx: Math.round(dir.x * 10000) * 0.0001,
            dy: Math.round(dir.y * 10000) * 0.0001,
            dz: Math.round(dir.z * 10000) * 0.0001,
            wpnId,
            vehType,
            isSec,
          },
          true
        );
      }
    };
    this.player.resolveRemoteAttacker = () => ({
      name: this.remotePlayer.stats.name,
      team: this.remotePlayer.stats.team,
      hp: this.remotePlayer.hp,
      maxHp: this.remotePlayer.maxHp,
      pos: this.remotePlayer.position.clone(),
      inVehicle: Boolean(this.remotePlayer.vehicle),
    });
    this.player.onScoreEvent = (label, pts, isKill) => {
      this.player.addScore(pts);
      this.hud.pushScoreEvent(label, pts, isKill);
    };
    this.player.onBanner = (k, t, alert) => this.hud.showCenterBanner(k, t, alert);
    this.player.onPlayerDied = (recap: DeathRecapInfo) => {
      const diedInSpaceStation = Boolean(
        this.player.inZeroGShip || this.jupiterEgg?.isInShipInterior() || this.jupiterEgg?.getHudSnapshot().visible
      );
      this.hud.closeNukeTargetingUI();
      this.player.clearInputs();
      this.player.releasePointerLock();
      this.syncThermalPostFX(false);
      if (diedInSpaceStation) {
        this.cleanupSpaceStationEncounter();
      }
      const myTeam = this.player.stats.team;
      this.hud.pushKillFeed(
        recap.killerName,
        recap.killerTeam,
        this.player.stats.name,
        myTeam,
        recap.weaponName,
        recap.headshot
      );
      if (this.gameMode === 'duel_1v1') {
        const rivalTeam = this.remotePlayer.stats.team;
        this.remotePlayer.stats.kills++;
        if (!recap.isSelfKill) {
          this.remotePlayer.stats.score += recap.headshot ? 125 : 100;
        }
        if (this.p2p.isConnected()) {
          this.p2p.send(
            {
              type: 'kill',
              killerTeam: rivalTeam,
              weapon: recap.weaponName,
              hs: recap.headshot,
              dist: Math.round(recap.distanceMeters),
              isSelfKill: Boolean(recap.isSelfKill),
            },
            true
          );
          this.sendP2PStateSnapshot();
        }
        this.hud.updateDuelHud(
          this.gameMode,
          this.player.stats.kills,
          this.remotePlayer.stats.kills,
          this.duelKillLimit,
          myTeam,
          this.p2p.getStatus()
        );
        if (this.remotePlayer.stats.kills >= this.duelKillLimit) {
          this.finish1v1Duel(rivalTeam);
          return;
        }
      } else {
        this.conquest.deductTicket(myTeam, 1);
      }
      this.deathRecapTimer = this.deathRecapDuration;
      this.deathKillerPos =
        !diedInSpaceStation && recap.killerPos
          ? new Vector3(recap.killerPos.x, recap.killerPos.y, recap.killerPos.z)
          : null;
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

    // Cap static world/foliage/prop PBR materials to 2 lights (Sun + Hemi) BEFORE first render!
    this.capStaticWorldMaterialLights();

    // Fast non-blocking warmup: compile volumetric explosion shaders + render first MENU frame immediately!
    const warmT0 = performance.now();
    this.hud.setLoadingProgress(98, 'FINALIZING SHADERS & LAUNCHING THEATRE...');
    await yieldFrame();
    await this.assets.precompileMeshes(this.vfx.getWarmupMeshes(), 350);
    this.scene.render();
    this.freezeStaticWorldMaterials();
    this.bootTimings.warmupMs = Math.round(performance.now() - warmT0);
    this.bootTimings.totalMs = Math.round(performance.now() - bootT0);

    this.exposeDebugHarness();

    this.hud.setLoadingProgress(100, 'READY FOR DEPLOYMENT');
    this.setPhase('MENU');

    this.engine.runRenderLoop(() => this.tick());

    // Stream remaining first-person weapon GLBs & precompile weapon viewmodel shaders cleanly in background!
    void this.warmDeferredWeaponsInBackground();
  }

  private syncVolumetricLighting(): void {
    const biome = ACTIVE_MAP.biome;
    const dustColor =
      biome === 'arctic'
        ? new Color3(0.68, 0.72, 0.76)
        : biome === 'desert'
        ? new Color3(0.64, 0.44, 0.28)
        : new Color3(0.46, 0.40, 0.32);
    this.vfx.setEnvironmentLighting(this.terrain.sunDirection, dustColor);
  }

  private async warmDeferredWeaponsInBackground(): Promise<void> {
    await this.assets.ensureDeferredLoaded();
    this.bootTimings.deferredWeaponsReadyMs = Math.round(performance.now());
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
      n.startsWith('bf_arctic_') ||
      n.startsWith('bf_desert_') ||
      n.startsWith('bf_drydock_') ||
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
      n.includes('barrier') ||
      n.includes('crate') ||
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
        if (mat.maxSimultaneousLights !== 2) mat.maxSimultaneousLights = 2;
      } else if (mat.maxSimultaneousLights > 3) {
        mat.maxSimultaneousLights = 3;
      }
    }
  }

  private freezeStaticWorldMaterials(forceRefresh = false): void {
    for (let i = 0; i < this.scene.materials.length; i++) {
      const m = this.scene.materials[i];
      if (!this.isStaticWorldMaterialName((m.name || '').toLowerCase())) continue;
      if (forceRefresh && m.isFrozen) {
        m.unfreeze();
        m.freeze();
      } else if (!m.isFrozen) {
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

    const a = ACTIVE_MAP.atmosphere;
    this.sunLight = new DirectionalLight('sun_light', new Vector3(-a.sunDir[0], -a.sunDir[1], -a.sunDir[2]).normalize(), this.scene);
    this.sunLight.position = new Vector3(a.sunDir[0] * 260, a.sunDir[1] * 260 + 25, a.sunDir[2] * 260);
    this.sunLight.diffuse = Color3.FromArray(a.sunDiffuse);
    this.sunLight.specular = Color3.FromArray(a.sunSpecular);
    this.sunLight.intensity = a.sunIntensity;

    this.hemiLight = new HemisphericLight('hemi_fill', new Vector3(0, 1, 0), this.scene);
    this.hemiLight.diffuse = Color3.FromArray(a.hemiDiffuse);
    this.hemiLight.groundColor = Color3.FromArray(a.hemiGround);
    this.hemiLight.intensity = supportsHdrEnv ? a.hemiIntensity : a.hemiIntensity + 0.26;
  }

  private rebuildShadowCasters(): void {
    if (!this.csm) return;
    const sm = this.csm.getShadowMap();
    if (sm && sm.renderList) sm.renderList.length = 0;
    this.globalShadowCasters.length = 0;
    this.localShadowCasters.length = 0;

    // Collect live world casters + curated 1-per-entity vehicle/bot/rival casters cleanly (ZERO extra detail/turret/visor shadow draw calls!)
    const allCasters: AbstractMesh[] = [...this.world.shadowCasters];
    if (this.vehicles) {
      for (const m of this.vehicles.vehicleShadowCasters) {
        if (!m.isDisposed()) allCasters.push(m);
      }
    }
    if (this.ai) {
      for (const m of this.ai.botShadowCasters) {
        if (!m.isDisposed()) allCasters.push(m);
      }
    }
    if (this.remotePlayer) {
      const rpMeshes = this.remotePlayer.getShadowMeshes();
      if (rpMeshes.length > 0 && !rpMeshes[0].isDisposed()) allCasters.push(rpMeshes[0]);
    }

    const seen = new Set<AbstractMesh>();
    for (const m of allCasters) {
      if (!m || m.isDisposed() || seen.has(m)) continue;
      seen.add(m);
      const mn = m.name.toLowerCase();
      const isGlobal =
        mn.includes('world_compounds') ||
        mn.includes('archipelago_bridges') ||
        mn.includes('naval_piers') ||
        mn.includes('airfield_hangar_shell') ||
        mn.includes('radar_bunker_conc') ||
        mn.includes('arctic_glacial_icebergs') ||
        mn.includes('desert_refinery_steel') ||
        mn.includes('desert_redrock_mesas');
      if (isGlobal) {
        this.globalShadowCasters.push(m);
      } else {
        this.localShadowCasters.push(m);
      }
      this.csm.addShadowCaster(m, false);
    }
    this.shadowListTimer = 0;
    this.lastShadowSnapX = 99999;
    this.lastShadowSnapZ = 99999;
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
      this.csm.darkness = 0.10;
      const sm = this.csm.getShadowMap();
      if (sm) sm.refreshRate = 2;

      this.rebuildShadowCasters();
    } catch (err) {
      console.warn('[Game] ShadowGenerator disabled for GPU compatibility:', err);
      this.csm = null;
    }

    // On WebGL1 / software GPUs, skip heavy 7-FBO DefaultRenderingPipeline and use lightweight native ACES tone mapping + 1-pass HDR vibrance pop!
    if (!isWebGL2) {
      const ip = this.scene.imageProcessingConfiguration;
      ip.toneMappingEnabled = true;
      ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
      ip.exposure = 1.24;
      ip.contrast = 1.20;
      this.pipeline = null;
      this.ensureMasterFxPostProcess();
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
      postIp.exposure = 1.26;
      postIp.contrast = 1.22;

      const curves = new ColorCurves();
      curves.shadowsHue = 214;
      curves.shadowsDensity = 20;
      curves.highlightsHue = 36;
      curves.highlightsDensity = 28;
      curves.highlightsExposure = 10;
      curves.midtonesExposure = 8;
      curves.globalSaturation = 30;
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
      pipe.bloomThreshold = 0.78;
      pipe.bloomWeight = 0.36;
      pipe.bloomKernel = 54;
      pipe.bloomScale = 0.5;

      pipe.sharpenEnabled = true;
      pipe.sharpen.edgeAmount = 0.24;
      pipe.sharpen.colorAmount = 1.0;

      bindPostIp();
      this.pipeline = pipe;
    } catch (err) {
      console.warn('[Game] Post-processing pipeline fallback active:', err);
      this.pipeline = null;
    }
    this.ensureMasterFxPostProcess();
  }

  /**
   * Registers and permanently attaches ONE unified master post-process (`bfMasterFxFragmentShader`) handling BOTH:
   * - Global HDR Luminous Exposure, Perceptual Vibrance & Filmic Micro-Contrast (when `uFlirActive < 0.5`)
   * - Authentic 8–14 µm Military LWIR FLIR Thermal Imaging (when `uFlirActive >= 0.5`)
   * Pre-compiled once at boot so pressing [T] toggles instantaneously with ZERO black frames and ZERO FBO churn!
   */
  private ensureMasterFxPostProcess(): void {
    if (!this.masterFxShaderRegistered) {
      this.masterFxShaderRegistered = true;
      Effect.ShadersStore['bfMasterFxFragmentShader'] = `
        precision highp float;
        varying vec2 vUV;
        uniform sampler2D textureSampler;
        uniform float uFlirActive;
        uniform float uBrightness;
        uniform float uVibrance;
        uniform float uPolarity;
        uniform float uTime;
        uniform vec2 uTexelSize;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float thermalLuma(vec3 c) {
          return dot(c, vec3(0.299, 0.587, 0.114));
        }

        void main(void) {
          vec3 col = texture2D(textureSampler, vUV).rgb;

          if (uFlirActive > 0.5) {
            float lum = thermalLuma(col);

            // 5-tap LWIR optical thermal bloom halo + Digital Detail Enhancement (DDE) edge sharpening
            vec2 o = uTexelSize * 2.2;
            float n1 = thermalLuma(texture2D(textureSampler, vUV + vec2(o.x, o.y)).rgb);
            float n2 = thermalLuma(texture2D(textureSampler, vUV + vec2(-o.x, o.y)).rgb);
            float n3 = thermalLuma(texture2D(textureSampler, vUV + vec2(o.x, -o.y)).rgb);
            float n4 = thermalLuma(texture2D(textureSampler, vUV + vec2(-o.x, -o.y)).rgb);
            float avgN = 0.25 * (n1 + n2 + n3 + n4);
            float dde = (lum - avgN) * 0.55;
            float hotHalo =
              max(0.0, n1 - 0.62) +
              max(0.0, n2 - 0.62) +
              max(0.0, n3 - 0.62) +
              max(0.0, n4 - 0.62);

            float ir = clamp(0.08 + pow(max(0.0, lum), 0.72) * 0.92 + dde + hotHalo * 0.36, 0.0, 1.0);
            ir = smoothstep(0.02, 0.97, ir);

            // Subtle VOx microbolometer FPA read noise & faint row readout fixed-pattern texture
            vec2 sensorPx = floor(vUV / max(uTexelSize, vec2(0.0002)));
            float grain = (hash21(sensorPx + fract(uTime * 19.3) * 71.0) - 0.5) * 0.024;
            float rowFpn = (hash21(vec2(sensorPx.y, 17.0)) - 0.5) * 0.010;
            float scanLine = sin(vUV.y * 540.0) * 0.005;
            ir = clamp(ir + grain + rowFpn + scanLine, 0.0, 1.0);

            // White-Hot (WHOT, uPolarity=0) vs Black-Hot (BHOT, uPolarity=1) polarity switch
            float outVal = mix(ir, 1.0 - ir, uPolarity);

            // Subtle Germanium objective lens cold-shield peripheral falloff
            vec2 centered = (vUV - 0.5) * vec2(1.14, 1.0);
            float r2 = dot(centered, centered);
            float coldShield = 1.0 - smoothstep(0.28, 0.78, r2) * 0.16;
            outVal *= coldShield;

            // Authentic neutral monochrome cooled-IR phosphor gray (ZERO artificial green tint!)
            gl_FragColor = vec4(outVal * 0.99, outVal * 0.995, outVal, 1.0);
            return;
          }

          // Global HDR luminous exposure lift with smooth filmic highlight shoulder
          col *= uBrightness;
          col = col / (vec3(1.0) + col * 0.14) * 1.12;

          // Perceptual HDR Vibrance: enriches ocean blues, lush foliage, warm sunlight & explosions without clipping peaks
          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          float maxC = max(col.r, max(col.g, col.b));
          float minC = min(col.r, min(col.g, col.b));
          float sat = maxC - minC;
          float vibBoost = uVibrance * (1.0 - smoothstep(0.32, 0.92, sat));
          col = mix(vec3(lum), col, 1.0 + vibBoost);

          // Crisp subtle S-curve micro-contrast so silhouettes, vehicles, and terrain contours pop cleanly
          vec3 sCurve = col * col * (3.0 - 2.0 * col);
          col = mix(col, sCurve, 0.14);

          gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }
      `;
    }

    if (!this.masterFxPostProcess) {
      this.masterFxPostProcess = new PostProcess(
        'bf_master_fx_postprocess',
        'bfMasterFx',
        ['uFlirActive', 'uBrightness', 'uVibrance', 'uPolarity', 'uTime', 'uTexelSize'],
        null,
        1.0,
        null,
        undefined,
        this.engine,
        true
      );
      this.masterFxPostProcess.onApply = (effect) => {
        const isArctic = ACTIVE_MAP.biome === 'arctic';
        effect.setFloat('uFlirActive', this.lastThermalState ? 1.0 : 0.0);
        effect.setFloat('uBrightness', isArctic ? 1.07 : 1.12);
        effect.setFloat('uVibrance', isArctic ? 0.24 : 0.30);
        effect.setFloat('uPolarity', this.player?.thermalPolarity === 'bhot' ? 1.0 : 0.0);
        effect.setFloat('uTime', this.elapsedSec);
        const w = Math.max(1, this.engine.getRenderWidth());
        const h = Math.max(1, this.engine.getRenderHeight());
        effect.setFloat2('uTexelSize', 1 / w, 1 / h);
      };
    }

    if (!this.masterFxAttached) {
      this.camera.attachPostProcess(this.masterFxPostProcess);
      this.masterFxAttached = true;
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

  private syncSunShadowAnchor(focusX: number, focusZ: number): { snapX: number; snapZ: number } {
    const snapX = Math.round(focusX * 0.25) * 4;
    const snapZ = Math.round(focusZ * 0.25) * 4;
    const groundY = Math.max(0, Math.min(48, this.terrain ? this.terrain.getGroundHeightOnly(snapX, snapZ) : 4));
    const snapY = Math.round(groundY * 0.25) * 4;
    const sunDist = 165;
    this.sunLight.position.set(
      snapX - this.sunLight.direction.x * sunDist,
      snapY - this.sunLight.direction.y * sunDist,
      snapZ - this.sunLight.direction.z * sunDist
    );
    return { snapX, snapZ };
  }

  private applyDaylightAtmosphere(): void {
    const a = ACTIVE_MAP.atmosphere;
    const hasHdr = Boolean(this.scene.environmentTexture);
    this.sunLight.direction.set(-a.sunDir[0], -a.sunDir[1], -a.sunDir[2]).normalize();
    this.sunLight.diffuse.set(a.sunDiffuse[0], a.sunDiffuse[1], a.sunDiffuse[2]);
    this.sunLight.specular.set(a.sunSpecular[0], a.sunSpecular[1], a.sunSpecular[2]);
    this.sunLight.intensity = a.sunIntensity * 1.18;
    this.syncSunShadowAnchor(OBJECTIVES[2]?.x ?? 0, OBJECTIVES[2]?.z ?? 0);
    this.hemiLight.diffuse.set(a.hemiDiffuse[0], a.hemiDiffuse[1], a.hemiDiffuse[2]);
    this.hemiLight.groundColor.set(a.hemiGround[0], a.hemiGround[1], a.hemiGround[2]);
    this.hemiLight.intensity = (hasHdr ? a.hemiIntensity : a.hemiIntensity + 0.28) * 1.16;
    this.scene.environmentIntensity = ACTIVE_MAP.biome === 'arctic' ? 1.06 : 1.02;
    this.scene.clearColor.set(a.fogColor[0], a.fogColor[1], a.fogColor[2], 1);
    this.scene.fogColor.set(a.fogColor[0], a.fogColor[1], a.fogColor[2]);
    this.scene.fogDensity = a.fogDensity;
    this.updatePostProcessIP((ip) => {
      ip.exposure = ACTIVE_MAP.biome === 'arctic' ? 1.18 : 1.26;
      ip.contrast = 1.22;
      if (ip.colorCurves) {
        ip.colorCurves.globalSaturation = Math.min(48, a.curvesSaturation + 22);
        ip.colorCurves.highlightsHue = a.curvesHighlightsHue;
        ip.colorCurves.highlightsDensity = 26;
        ip.colorCurves.highlightsExposure = 10;
        ip.colorCurves.midtonesExposure = 8;
        ip.colorCurves.shadowsHue = a.curvesShadowsHue;
        ip.colorCurves.shadowsDensity = 20;
      }
    });
  }

  /**
   * Switches active battlefield theatre cleanly with zero mesh/material/texture/collider leaks.
   * Callable from Main Menu, 1v1 P2P Lobby, or debug API.
   */
  public async switchMap(mapId: MapId, force = false): Promise<void> {
    if (this.mapSwitchInFlight) {
      this.pendingMapId = mapId;
      return;
    }
    if (!force && this.activeMapId === mapId) {
      this.hud.syncMapLabels(this.gameMode);
      return;
    }
    this.mapSwitchInFlight = true;
    const loadingEl = document.getElementById('menu-map-loading');
    const loadingTitle = document.getElementById('mml-title');
    const loadingSub = document.getElementById('mml-sub');
    const actionsEl = document.querySelector('.menu-actions');
    const liveMapName = document.getElementById('menu-live-map-name');
    const targetDef = MAPS[mapId] ?? MAPS.iron_archipelago;
    try {
      // Immediately highlight clicked map card, reveal switching loader & yield 2 frames so browser paints before heavy rebuild
      document.querySelectorAll('.menu-map-card').forEach((card) => {
        const el = card as HTMLElement;
        const match = el.dataset.mapId === mapId;
        el.classList.toggle('active', match);
        el.classList.toggle('switching', match);
      });
      actionsEl?.classList.add('busy');
      if (loadingTitle) loadingTitle.textContent = `LOADING ${targetDef.name}...`;
      if (loadingSub) loadingSub.textContent = 'REBUILDING 1760M TERRAIN & HEIGHTFIELDS...';
      if (liveMapName) liveMapName.textContent = `LOADING ${targetDef.name}...`;
      loadingEl?.classList.remove('hidden');
      const swT0 = performance.now();
      const swMarks: Record<string, number> = {};
      let swPrev = swT0;
      const markSw = (k: string) => {
        const now = performance.now();
        swMarks[k] = Math.round(now - swPrev);
        swPrev = now;
      };
      await new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => window.setTimeout(r, 140)))
      );
      markSw('uiYieldMs');
      setActiveMap(mapId);

      for (const tid of this.matchTimers) window.clearTimeout(tid);
      this.matchTimers.clear();
      this.deathRecapTimer = 0;
      this.deathKillerPos = null;
      this.audio.cancelPendingEffects();
      this.player?.forceLeaveVehicle();
      this.player?.clearInputs();
      this.syncThermalPostFX(false);
      this.syncUnderwaterPostFX(false);
      if (this.player) {
        this.player.alive = false;
        this.player.stats.alive = false;
      }
      this.viewModel?.setVisible(false);

      this.ballistics.reset();
      this.jupiterEgg?.reset();
      this.terrain.setJupiterSkyShadow(0, 0, 0.3, 1);
      this.vfx.reset();
      this.destruction.clearWorld();
      this.world.dispose();
      markSw('disposeMs');
      this.terrain.rebuildForActiveMap();
      markSw('terrainMs');

      if (loadingSub) loadingSub.textContent = 'CONSTRUCTING ISLANDS, BRIDGES & STRUCTURES...';
      await new Promise<void>((r) => window.setTimeout(r, 0));
      await this.world.build(undefined, true);
      markSw('worldBuildMs');
      if (loadingSub) loadingSub.textContent = 'DEPLOYING VEHICLES & 48P SQUADS...';
      this.conquest.rebuildForActiveMap(this.world.shadowCasters);
      this.vehicles.rebuildForActiveMap();
      this.ai.onMapChanged();
      if (this.gameMode === 'duel_1v1') {
        this.ai.setActive(false);
      }
      this.player.resetForNewMatch();

      this.menuTarget.set(OBJECTIVES[2].x, 8, OBJECTIVES[2].z);
      this.deployTarget.set(OBJECTIVES[2].x, 4, OBJECTIVES[2].z);

      this.rebuildShadowCasters();
      this.capStaticWorldMaterialLights();
      const prevEnvIntensity = this.scene.environmentIntensity;
      this.applyDaylightAtmosphere();
      this.freezeStaticWorldMaterials(this.scene.environmentIntensity !== prevEnvIntensity);
      this.syncVolumetricLighting();
      markSw('systemsAndLightsMs');

      this.hud.invalidateTopoCanvas();
      this.hud.resetForNewMatch(this.player.stats.team);
      this.activeMapId = mapId;
      this.hud.syncMapLabels(this.gameMode);
      if (this.phase === 'DEPLOY') {
        const dk = this.getDuelTeamKills();
        this.hud.updateDeployScreen(
          this.conquest,
          this.terrain,
          this.ai,
          this.vehicles,
          1,
          this.player.stats.team,
          this.gameMode,
          dk.us,
          dk.ru
        );
      }
      markSw('hudResetMs');
      this.world.updateDistanceCulling(this.camera.position);
      this.scene.render();
      markSw('firstRenderMs');
      swMarks.totalMs = Math.round(performance.now() - swT0);
      this.lastSwitchTimings = { ...swMarks, ...Object.fromEntries(Object.entries(this.world.lastBuildTimings).map(([k, v]) => [`wb_${k}`, v])) };
    } finally {
      loadingEl?.classList.add('hidden');
      actionsEl?.classList.remove('busy');
      document.querySelectorAll('.menu-map-card').forEach((card) => {
        card.classList.remove('switching');
      });
      this.mapSwitchInFlight = false;
      const queued = this.pendingMapId;
      this.pendingMapId = null;
      if (queued && queued !== this.activeMapId) {
        await this.switchMap(queued);
      } else if (this.pendingEnterDeploy) {
        this.pendingEnterDeploy = false;
        if (this.gameMode === 'duel_1v1' || this.p2p.role !== 'none') {
          this.leaveP2PMode();
        }
        this.setPhase('DEPLOY');
      }
    }
  }

  private getDuelTeamKills(): { us: number; ru: number } {
    if (!this.player || !this.remotePlayer) return { us: 0, ru: 0 };
    const us = this.player.stats.team === 'US' ? this.player.stats.kills : this.remotePlayer.stats.kills;
    const ru = this.player.stats.team === 'RU' ? this.player.stats.kills : this.remotePlayer.stats.kills;
    return { us, ru };
  }

  private sendP2PLobbySync(): void {
    if (!this.p2p.isConnected() || this.p2p.role !== 'host') return;
    this.p2p.send(
      {
        type: 'lobby',
        mapId: this.activeMapId,
        killLimit: this.duelKillLimit,
        hostName: 'HOST [US]',
        guestName: 'RIVAL [RU]',
      },
      true
    );
  }

  private sendP2PStateSnapshot(): void {
    if (this.gameMode !== 'duel_1v1' || !this.p2p.isConnected() || !this.player) return;
    const veh = this.player.currentVehicle;
    const slot = this.player.slots.length > 0 ? this.player.getActiveSlot() : null;
    const pos = veh ? veh.position : this.player.position;
    const vel = veh ? veh.velocity : this.player.velocity;
    const msg: P2PStateMsg = {
      type: 'state',
      x: Math.round(pos.x * 100) * 0.01,
      y: Math.round(pos.y * 100) * 0.01,
      z: Math.round(pos.z * 100) * 0.01,
      yaw: Math.round(this.player.yaw * 10000) * 0.0001,
      pitch: Math.round(this.player.pitch * 10000) * 0.0001,
      vx: Math.round(vel.x * 100) * 0.01,
      vy: Math.round(vel.y * 100) * 0.01,
      vz: Math.round(vel.z * 100) * 0.01,
      hp: Math.max(0, Math.round(this.player.hp)),
      alive: this.player.alive && this.phase === 'PLAYING',
      crouch: this.player.isCrouching,
      swim: this.player.isSwimming,
      chute: this.player.isParachuting,
      wpn: slot?.def.id ?? 'm416',
      vehId: veh?.id ?? null,
      vehYaw: veh ? Math.round(veh.yaw * 10000) * 0.0001 : 0,
      vehPitch: veh ? Math.round(veh.pitch * 10000) * 0.0001 : 0,
      vehRoll: veh ? Math.round(veh.roll * 10000) * 0.0001 : 0,
      turYaw: veh ? Math.round(veh.turretYaw * 10000) * 0.0001 : 0,
      turPitch: veh ? Math.round(veh.turretPitch * 10000) * 0.0001 : 0,
      subDepth: veh ? Math.round(veh.subDepth * 100) * 0.01 : 0,
      thr: veh ? Math.round(veh.flightThrottle * 100) * 0.01 : 0,
    };
    this.p2p.send(msg, false);
  }

  private handleP2PMessage(msg: P2PMessage): void {
    if (msg.type === 'lobby') {
      this.duelKillLimit = Math.max(1, Math.min(25, msg.killLimit || 5));
      const nextMap = msg.mapId;
      if (nextMap && nextMap !== this.activeMapId) {
        void this.switchMap(nextMap).then(() => {
          this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
        });
      } else {
        this.hud.updateP2PLobbyUI(this.p2p.getStatus(), this.activeMapId, this.duelKillLimit);
      }
      return;
    }

    if (msg.type === 'start' || msg.type === 'rematch') {
      void this.launch1v1Duel(msg.mapId, msg.killLimit);
      return;
    }

    if (msg.type === 'state') {
      this.remotePlayer?.applyState(msg);
      return;
    }

    if (msg.type === 'fire') {
      this.remotePlayer?.applyRemoteFire(msg, this.player.position);
      return;
    }

    if (msg.type === 'hit') {
      if (this.gameMode !== 'duel_1v1' || this.phase === 'GAMEOVER') return;
      const attPos = new Vector3(msg.ax, msg.ay, msg.az);
      if (msg.vehId && this.player.currentVehicle && this.player.currentVehicle.id === msg.vehId) {
        this.player.applyRemoteDamage(
          msg.dmg,
          msg.wpn,
          msg.hs,
          msg.dist,
          attPos,
          this.remotePlayer.stats.name,
          this.remotePlayer.stats.team,
          this.remotePlayer.hp
        );
      } else if (!msg.vehId) {
        this.player.applyRemoteDamage(
          msg.dmg,
          msg.wpn,
          msg.hs,
          msg.dist,
          attPos,
          this.remotePlayer.stats.name,
          this.remotePlayer.stats.team,
          this.remotePlayer.hp
        );
      }
      return;
    }

    if (msg.type === 'kill') {
      if (this.gameMode !== 'duel_1v1' || this.phase === 'GAMEOVER') return;
      const myTeam = this.player.stats.team;
      this.player.stats.kills++;
      this.remotePlayer.stats.deaths++;
      this.remotePlayer.alive = false;
      this.remotePlayer.stats.alive = false;
      if (msg.isSelfKill) {
        this.hud.pushScoreEvent('RIVAL SELF-ELIMINATION', 0, false);
        this.hud.pushKillFeed(
          this.remotePlayer.stats.name,
          this.remotePlayer.stats.team,
          this.remotePlayer.stats.name,
          this.remotePlayer.stats.team,
          msg.weapon,
          false
        );
      } else {
        const pts = msg.hs ? 125 : 100;
        this.player.addScore(pts);
        this.hud.showHitmarker(msg.hs, true);
        this.audio.playHitmarker(msg.hs, true);
        this.hud.pushScoreEvent(msg.hs ? 'RIVAL HEADSHOT ELIMINATION' : 'RIVAL ELIMINATED', pts, true);
        this.hud.pushKillFeed(
          this.player.stats.name,
          myTeam,
          this.remotePlayer.stats.name,
          this.remotePlayer.stats.team,
          msg.weapon,
          msg.hs
        );
      }
      this.hud.updateDuelHud(
        this.gameMode,
        this.player.stats.kills,
        this.remotePlayer.stats.kills,
        this.duelKillLimit,
        myTeam,
        this.p2p.getStatus()
      );
      if (this.player.stats.kills >= this.duelKillLimit) {
        this.finish1v1Duel(myTeam);
      }
    }
  }

  public async launch1v1Duel(mapId: MapId, killLimit: number): Promise<void> {
    this.duelKillLimit = Math.max(1, Math.min(25, killLimit || 5));
    this.duelElapsedSec = 0;
    this.gameMode = 'duel_1v1';
    if (mapId && mapId !== this.activeMapId) {
      await this.switchMap(mapId);
    }

    const myTeam: Team = this.p2p.role === 'guest' ? 'RU' : 'US';
    const rivalTeam: Team = myTeam === 'US' ? 'RU' : 'US';

    for (const tid of this.matchTimers) window.clearTimeout(tid);
    this.matchTimers.clear();
    this.deathRecapTimer = 0;
    this.deathKillerPos = null;
    this.audio.cancelPendingEffects();
    this.player.forceLeaveVehicle();
    this.player.clearInputs();
    this.syncThermalPostFX(false);
    this.syncUnderwaterPostFX(false);
    this.ballistics.reset();
    this.vfx.reset();
    this.conquest.reset();
    this.destruction.reset();
    this.terrain.resetCraters();
    this.vehicles.reset();

    this.ai.setActive(false);
    this.player.setTeam(myTeam, `YOU (${myTeam})`);
    this.player.resetForNewMatch();
    this.remotePlayer.setTeam(rivalTeam, `RIVAL (${rivalTeam})`);
    this.remotePlayer.setActive(true);
    this.remotePlayer.resetScores();
    this.rebuildShadowCasters();

    this.hud.setP2PLobbyVisible(false);
    this.hud.resetForNewMatch(myTeam);
    this.hud.syncMapLabels('duel_1v1', this.duelKillLimit);
    this.hud.updateDuelHud('duel_1v1', 0, 0, this.duelKillLimit, myTeam, this.p2p.getStatus());
    this.setPhase('DEPLOY');
    this.sendP2PStateSnapshot();
  }

  private finish1v1Duel(winnerTeam: Team): void {
    this.deathRecapTimer = 0;
    this.deathKillerPos = null;
    this.hud.hideDeathRecap();
    this.player.forceLeaveVehicle();
    this.player.clearInputs();
    this.syncThermalPostFX(false);
    this.syncUnderwaterPostFX(false);
    const dk = this.getDuelTeamKills();
    this.hud.showGameOver(winnerTeam, this.conquest, this.player, 'duel_1v1', dk.us, dk.ru);
    this.setPhase('GAMEOVER');
  }

  public leaveP2PMode(): void {
    const wasDuel = this.gameMode === 'duel_1v1';
    this.p2p.disconnect(true);
    this.gameMode = 'conquest';
    this.duelElapsedSec = 0;
    this.remotePlayer?.setActive(false);
    this.remotePlayer?.resetScores();
    this.player?.setTeam('US', 'YOU (US)');
    if (wasDuel) {
      this.ai?.setActive(true);
      this.hud.resetForNewMatch('US');
    }
    this.hud.syncMapLabels('conquest');
    this.hud.updateDuelHud('conquest', 0, 0, this.duelKillLimit, 'US', this.p2p.getStatus());
  }

  /** Switches abyssal underwater cerulean fog & caustic ambiance when diving below the waves in a Submarine! */
  private syncUnderwaterPostFX(active: boolean): void {
    if (active === this.lastUnderwaterState) return;
    this.lastUnderwaterState = active;
    if (this.lastThermalState) return;
    if (active) {
      this.sunLight.intensity = 0.55;
      this.sunLight.specular.set(0.10, 0.28, 0.36);
      this.hemiLight.diffuse.set(0.18, 0.62, 0.78);
      this.hemiLight.intensity = 0.88;
      this.scene.environmentIntensity = 0.16;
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
   * Authentic Military 8–14 µm LWIR FLIR Thermal Imaging (enabled across ALL 10 vehicle classes + infantry + FPV drones!):
   * Uses the always-attached unified `bfMasterFx` post-process so toggling [T] switches instantaneously with ZERO black frames!
   */
  private syncThermalPostFX(active: boolean): void {
    if (active === this.lastThermalState) return;
    this.lastThermalState = active;
    this.terrain?.setThermalMode(active);
    this.destruction?.setThermalMode(active);
    this.ai?.setThermalMode(active);
    this.vehicles?.setThermalMode(active);
    this.vfx?.setThermalMode(active);
    this.world?.setThermalMode(active);
    this.ensureMasterFxPostProcess();

    if (active) {
      this.sunLight.intensity = 0.88;
      this.hemiLight.intensity = 0.66;
      this.scene.environmentIntensity = 0.46;
      this.scene.fogColor.set(0.14, 0.14, 0.14);
      this.scene.fogDensity = 0.00065;
      this.updatePostProcessIP((ip) => {
        ip.exposure = 1.06;
        ip.contrast = 1.18;
        const curves = ip.colorCurves;
        if (curves) {
          curves.globalSaturation = -100;
          curves.highlightsDensity = 0;
          curves.shadowsDensity = 0;
        }
      });
    } else {
      if (this.lastUnderwaterState) {
        this.lastUnderwaterState = false;
        this.syncUnderwaterPostFX(true);
      } else {
        this.applyDaylightAtmosphere();
      }
    }
  }

  /** Guarantees complete cleanup of Odyssey 9 space station, Zero-G camera quaternion, sky dome & EVA HUD on death/respawn. */
  private cleanupSpaceStationEncounter(): void {
    this.jupiterEgg?.reset();
    this.terrain?.setJupiterSkyShadow(0, 0, 0.3, 1);
    this.player?.clearZeroGState();
    if (this.terrain && this.sunLight && this.hemiLight) {
      this.applyDaylightAtmosphere();
    }
    if (this.jupiterEgg && this.hud) {
      this.hud.updateJupiterAnomaly(this.jupiterEgg.getHudSnapshot());
    }
  }

  /** Opens the Strategic Nuclear Strike Command UI when the player clicks fire inside the ICBM Carrier TEL. */
  private openNuclearTargetingForVehicle(veh: VehicleInstance): void {
    if (this.phase !== 'PLAYING' || !this.player.alive || !veh.alive || veh.type !== 'icbm_carrier') return;
    if (this.hud.isNukeTargetingOpen()) return;
    this.pendingNukeVehicle = veh;
    this.player.clearInputs();
    this.player.releasePointerLock();
    this.hud.openNukeTargetingUI(
      this.terrain,
      veh.position,
      (island: IslandDef) => {
        const launcher = this.pendingNukeVehicle;
        this.pendingNukeVehicle = null;
        if (launcher && launcher.alive && this.player.currentVehicle === launcher) {
          const launched = this.vehicles.launchNuclearIcbmAtIsland(
            launcher,
            island,
            'player',
            this.player.stats.team,
            true
          );
          if (launched) {
            this.player.addScreenShake(0.75);
            this.hud.showCenterBanner(
              '☢ 475KT NUCLEAR ICBM LAUNCHED',
              `TARGET LOCKED: ${island.id} — ${island.name} (PERMANENT ANNIHILATION)`,
              true
            );
          }
        }
        if (this.phase === 'PLAYING' && this.player.alive) {
          this.player.requestPointerLock();
        }
      },
      () => {
        this.pendingNukeVehicle = null;
        if (this.phase === 'PLAYING' && this.player.alive) {
          this.player.requestPointerLock();
        }
      }
    );
  }

  /**
   * Executes permanent thermonuclear obliteration of an entire island:
   * craters terrain below sea level, floods ocean over ground zero, collapses connected bridges,
   * vaporizes all structures/voxels/trees/colliders/objectives, wipes the island garrison, and spawns a nuclear mushroom cloud!
   */
  private handleNuclearIslandObliteration(
    islandId: IslandId,
    _impactPos: Vector3,
    ownerId: string,
    team: Team
  ): void {
    const isl = ACTIVE_MAP.islands.find((i) => i.id === islandId);
    if (!isl) return;

    this.terrain.obliterateIsland(isl);
    this.world.obliterateIsland(isl);
    this.destruction.obliterateIsland(isl);
    this.conquest.obliterateIsland(isl);
    this.hud.invalidateTopoCache();

    const groundZero = new Vector3(isl.x, 0.2, isl.z);
    this.vfx.spawnNuclearExplosion(groundZero, 0);
    this.audio.playExplosion(0, 2.5);
    this.player.addScreenShake(1.35);
    this.hud.triggerConcussionFlash(0.95);

    // Vaporize all enemy & neutral vehicles and AI soldiers caught on the obliterated island!
    let kills = 0;
    const { allSoldiers } = this.buildCombatTargets();
    for (let i = 0; i < allSoldiers.length; i++) {
      const s = allSoldiers[i];
      if (!s.alive || s.isPlayer) continue;
      if (islandEllipseNormSq(s.position.x, s.position.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.25) < 1.0) {
        s.onHit(9999, false, ownerId, '475KT NUCLEAR ICBM', Vector3.Up());
        if (s.team !== team) kills++;
      }
    }
    for (const v of this.vehicles.vehicles) {
      if (!v.alive) continue;
      if (islandEllipseNormSq(v.position.x, v.position.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.25) < 1.0) {
        this.vehicles.applyDirectDamage(v, 9999, ownerId, '475KT NUCLEAR ICBM');
      }
    }
    if (
      this.player.alive &&
      !this.player.inZeroGShip &&
      !this.player.currentVehicle &&
      islandEllipseNormSq(this.player.position.x, this.player.position.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.15) < 1.0
    ) {
      this.player.getHitTarget().onHit(9999, false, ownerId, '475KT NUCLEAR ICBM', Vector3.Up());
    }

    if (ownerId === 'player') {
      const bonus = 500 + kills * 100;
      this.player.addScore(bonus);
      this.hud.pushScoreEvent(`☢ ISLAND OBLITERATED: ${isl.name}`, bonus, true);
    }
    this.hud.showCenterBanner(
      `☢ ${isl.id} — ${isl.name} OBLITERATED`,
      'LANDMASS SUNK • BRIDGES SEVERED • OCEAN FLOODING GROUND ZERO',
      true,
      true
    );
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
    if (!canTransitionPhase(this.phase, phase)) {
      console.warn(`[Game] Ignored illegal GamePhase transition: ${this.phase} -> ${phase}`);
      return;
    }
    this.phase = phase;
    const myTeam = this.player?.stats.team ?? 'US';
    this.hud.setPhase(phase, preserveVehSelection, myTeam);
    if (phase !== 'PLAYING') {
      this.scoreboardOpen = false;
      this.hud.closeNukeTargetingUI();
      this.hud.updateNukeInboundBanner(null);
      this.syncThermalPostFX(false);
      this.syncUnderwaterPostFX(false);
      if (phase === 'DEPLOY' || phase === 'MENU') {
        this.cleanupSpaceStationEncounter();
      }
      this.player?.clearInputs();
      this.player?.releasePointerLock();
      this.audio.updateVehicleEngine('none', 0);
    }
    if (phase === 'DEPLOY' && this.conquest && this.terrain && this.ai && this.vehicles) {
      const dk = this.getDuelTeamKills();
      this.hud.updateDeployScreen(
        this.conquest,
        this.terrain,
        this.ai,
        this.vehicles,
        1,
        myTeam,
        this.gameMode,
        dk.us,
        dk.ru
      );
    }
  }

  public deployPlayer(classId: ClassId, spawnId: string, loadout?: PlayerLoadout): void {
    this.deathRecapTimer = 0;
    this.deathKillerPos = null;
    this.hud.hideDeathRecap();
    this.hud.closeNukeTargetingUI();
    this.cleanupSpaceStationEncounter();
    this.syncThermalPostFX(false);
    this.syncUnderwaterPostFX(false);
    const myTeam = this.player.stats.team;
    const hq = HQ_SPAWNS[myTeam];
    const activeLoadout = loadout ?? this.hud.getSelectedLoadout(classId);
    let sx = hq.x + (myTeam === 'US' ? 6 : -6);
    let sz = hq.z + (myTeam === 'US' ? 6 : -6);
    let yaw = hq.yaw;
    let deployVehType: VehicleType | null = null;

    // If the home HQ island was permanently nuked, safely reroute default spawn to the nearest intact island!
    const homeHqIslId: IslandId = myTeam === 'RU' ? 'RU_HQ' : 'US_HQ';
    if (this.terrain.nukedIslandIds.has(homeHqIslId)) {
      const intact = ACTIVE_MAP.islands.find((i) => !this.terrain.nukedIslandIds.has(i.id));
      if (intact) {
        sx = intact.x;
        sz = intact.z;
      }
    }

    if (spawnId === 'VEH_TANK') deployVehType = 'tank';
    else if (spawnId === 'VEH_JEEP') deployVehType = 'jeep';
    else if (spawnId === 'VEH_DRONE_CARRIER') deployVehType = 'drone_carrier';
    else if (spawnId === 'VEH_ICBM') deployVehType = 'icbm_carrier';
    else if (spawnId === 'VEH_HELI') deployVehType = 'helicopter';
    else if (spawnId === 'VEH_JET') deployVehType = 'jet';
    else if (spawnId === 'VEH_BOAT') deployVehType = 'patrol_boat';
    else if (spawnId === 'VEH_SHIP') deployVehType = 'warship';
    else if (spawnId === 'VEH_MOTHERSHIP') deployVehType = 'drone_mothership';
    else if (spawnId === 'VEH_SUB') deployVehType = 'submarine';

    if (deployVehType) {
      const hqRadius = isNavalVehicle(deployVehType) ? 195 : 80;
      const avail =
        this.vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === myTeam &&
            v.type === deployVehType &&
            !v.driverId &&
            Vector3.DistanceSquared(v.position, v.spawnPos) < 22 * 22
        ) ??
        this.vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === myTeam &&
            v.type === deployVehType &&
            !v.driverId &&
            Math.hypot(v.position.x - hq.x, v.position.z - hq.z) < hqRadius
        ) ??
        this.vehicles.vehicles.find(
          (v) => v.alive && v.homeTeam === myTeam && v.type === deployVehType && !v.driverId
        ) ??
        this.vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === myTeam &&
            v.type === deployVehType &&
            v.driverId !== 'player' &&
            v.driverId !== 'remote_peer'
        );
      if (avail) {
        if (avail.driverId && avail.driverId !== 'player' && avail.driverId !== 'remote_peer') {
          const botDriver = this.ai.bots.find((b) => b.id === avail.driverId);
          if (botDriver) {
            botDriver.vehicle = null;
          }
          avail.driverId = null;
        }
        this.player.spawn(avail.position.clone(), avail.yaw, classId, activeLoadout);
        this.player.enterVehicle(avail);
        this.setPhase('PLAYING');
        this.syncPostDeployImmediate();
        this.player.requestPointerLock();
        this.hud.showCenterBanner(
          deployVehType === 'jet'
            ? myTeam === 'RU'
              ? 'RU AIRSTRIP // STRIKE FIGHTER'
              : 'AIRFIELD D // STRIKE FIGHTER'
            : deployVehType === 'helicopter'
            ? 'AIRBORNE // ATTACK GUNSHIP'
            : isNavalVehicle(deployVehType)
            ? 'NAVAL FLEET // SEA COMMAND'
            : 'ARMOR DEPLOYED',
          `${avail.name} — ${ACTIVE_MAP.name}`
        );
        if (this.gameMode === 'duel_1v1') this.sendP2PStateSnapshot();
        return;
      }
    }

    if (this.gameMode !== 'duel_1v1' && spawnId.startsWith('OBJ_')) {
      const flagId = spawnId.slice(4);
      const obj = this.conquest.objectives.find((o) => o.def.id === flagId && o.owner === myTeam);
      if (obj) {
        const ang = Math.random() * Math.PI * 2;
        sx = obj.def.x + Math.cos(ang) * 9;
        sz = obj.def.z + Math.sin(ang) * 9;
        yaw = Math.atan2(OBJECTIVES[2].x - sx, OBJECTIVES[2].z - sz);
      }
    }

    this.player.spawn(new Vector3(sx, 0, sz), yaw, classId, activeLoadout);
    if (this.gameMode === 'duel_1v1' && !deployVehType && spawnId.startsWith('HQ_')) {
      const cObj = OBJECTIVES[2] ?? OBJECTIVES[0];
      const baseAngle = Math.atan2(0.65, 0.76) + (myTeam === 'US' ? Math.PI : 0);
      const radii = [66, 56, 48, 40, 32, 24, 16];
      const angleOffsets = [0, 0.22, -0.22, 0.45, -0.45, 0.75, -0.75, 1.1, -1.1];
      let chosenX: number | null = null;
      let chosenY = 0;
      let chosenZ = 0;
      for (const r of radii) {
        for (const da of angleOffsets) {
          const ang = baseAngle + da;
          const tx = cObj.x + Math.sin(ang) * r;
          const tz = cObj.z + Math.cos(ang) * r;
          const ty = this.terrain.getGroundHeightOnly(tx, tz);
          if (ty > 2.2 && this.destruction.isCircleClear(tx, ty, tz, 1.8, 1.8, true)) {
            chosenX = tx;
            chosenY = ty;
            chosenZ = tz;
            break;
          }
        }
        if (chosenX !== null) break;
      }
      if (chosenX !== null) {
        const duelYaw = Math.atan2(cObj.x - chosenX, cObj.z - chosenZ);
        this.player.spawn(new Vector3(chosenX, chosenY, chosenZ), duelYaw, classId, activeLoadout);
      }
    }
    this.setPhase('PLAYING');
    this.syncPostDeployImmediate();
    this.player.requestPointerLock();
    if (this.gameMode === 'duel_1v1') {
      this.hud.showCenterBanner(
        `1V1 P2P DUEL // ${ACTIVE_MAP.name}`,
        `TEAM ${myTeam} • FIRST TO ${this.duelKillLimit} KILLS`
      );
      this.sendP2PStateSnapshot();
    } else {
      this.hud.showCenterBanner(`DEPLOYED // ${ACTIVE_MAP.name}`, `CLASS: ${classId.toUpperCase()} — CAPTURE OBJECTIVES A–G`);
    }
  }

  private syncPostDeployImmediate(): void {
    this.player.syncCameraTransformImmediate();
    this.syncSunShadowAnchor(this.player.position.x, this.player.position.z);
    this.lastShadowSnapX = 99999;
    this.lastShadowSnapZ = 99999;
    this.vehicles.refreshVisibility(this.camera.position, false);
    this.world.updateDistanceCulling(this.camera.position);
    this.hud.forceMinimapRefresh();
    this.hud.updateCombatHUD(
      0.016,
      this.smoothedFps,
      this.conquest,
      null,
      this.player,
      this.terrain,
      this.destruction,
      this.ai,
      this.vehicles,
      this.camera,
      -1,
      this.audio,
      this.remotePlayer,
      this.gameMode,
      this.duelElapsedSec
    );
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
    this.hud.closeNukeTargetingUI();
    this.hud.updateNukeInboundBanner(null);
    this.player.forceLeaveVehicle();
    this.syncThermalPostFX(false);
    this.syncUnderwaterPostFX(false);
    this.ballistics.reset();
    this.cleanupSpaceStationEncounter();
    this.vfx.reset();
    const hadNukedIslands = this.terrain.nukedIslandIds.size > 0;
    if (hadNukedIslands) {
      this.terrain.resetNukedIslands();
      this.hud.invalidateTopoCache();
    }
    this.conquest.reset();
    this.destruction.reset();
    this.terrain.resetCraters();
    this.vehicles.reset();
    this.ai.reset();
    this.rebuildShadowCasters();
    this.player.resetForNewMatch();
    this.hud.resetForNewMatch(this.player.stats.team);
    this.setPhase('DEPLOY');
    if (hadNukedIslands) {
      void this.switchMap(this.activeMapId, true);
    }
  }

  private handleGlobalKeys(e: KeyboardEvent): void {
    if (this.hud.isNukeTargetingOpen()) {
      if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        this.pendingNukeVehicle = null;
        this.hud.closeNukeTargetingUI();
        if (this.phase === 'PLAYING' && this.player.alive) {
          this.player.requestPointerLock();
        }
      }
      return;
    }
    if (this.hud.isP2PLobbyOpen()) {
      if (e.code === 'Escape' && !e.repeat) {
        this.hud.setP2PLobbyVisible(false);
        if (this.gameMode !== 'duel_1v1' && this.p2p.role !== 'none') {
          this.p2p.disconnect(true);
        }
      }
      return;
    }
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
        this.hud.setScoreboardVisible(false, this.conquest, this.player, this.ai, true, this.remotePlayer, this.gameMode);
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
        this.hud.setScoreboardVisible(true, this.conquest, this.player, this.ai, false, this.remotePlayer, this.gameMode);
      }
    }
  }

  // Zero-GC cached combat target & combatant arrays + bound simulation callbacks!
  private cachedAllSoldiers: HitTargetSoldier[] = [];
  private cachedCombatants: { team: 'US' | 'RU'; position: Vector3; alive: boolean; isPlayer: boolean }[] = [];
  private readonly onBotKilledCb = (victim: BotAgent, attackerId: string, weaponName: string, headshot: boolean) => {
    const isPlayerKill = attackerId === 'player';
    const killerBot = this.ai.bots.find((b) => b.id === attackerId);
    const killerName = isPlayerKill ? this.player.stats.name : killerBot?.stats.name ?? 'FORCES';
    const killerTeam = isPlayerKill ? this.player.stats.team : killerBot?.stats.team ?? 'US';
    this.hud.pushKillFeed(killerName, killerTeam, victim.stats.name, victim.stats.team, weaponName, headshot);
    if (isPlayerKill) {
      this.player.stats.kills++;
      this.player.addScore(headshot ? 125 : 100);
      this.hud.pushScoreEvent(headshot ? 'HEADSHOT ELIMINATION' : 'ENEMY KILLED', headshot ? 125 : 100, true);
      const upperWpn = weaponName.toUpperCase();
      if (upperWpn.includes('KNIFE') || upperWpn.includes('BAYONET')) {
        this.triggerImpactFeedback('knife');
      } else if (headshot) {
        this.triggerImpactFeedback('headshot');
      }
    }
  };
  private triggerImpactFeedback(tier: ImpactFeedbackTier): void {
    const profile = IMPACT_FEEDBACK_PROFILES[tier];
    this.player.triggerImpactPunch(profile.hitstopSec, profile.fovPunchDeg, profile.shake);
    this.hud.triggerImpactFrame(tier);
  }
  private readonly onPlayerHitBotCb = (_bot: BotAgent, _dmg: number, headshot: boolean, killed: boolean) => {
    this.hud.showHitmarker(headshot, killed);
    this.audio.playHitmarker(headshot, killed);
  };
  private readonly onPlayerHitRemoteCb = (
    dmg: number,
    headshot: boolean,
    weaponName: string
  ) => {
    this.hud.showHitmarker(headshot, false);
    this.audio.playHitmarker(headshot, false);
    if (this.gameMode === 'duel_1v1' && this.p2p.isConnected()) {
      const dist = Math.round(Vector3.Distance(this.player.position, this.remotePlayer.position));
      this.p2p.send(
        {
          type: 'hit',
          dmg: Math.round(dmg),
          wpn: weaponName,
          hs: headshot,
          dist,
          vehId: null,
          ax: Number(this.player.position.x.toFixed(2)),
          ay: Number((this.player.position.y + 1.5).toFixed(2)),
          az: Number(this.player.position.z.toFixed(2)),
        },
        true
      );
    }
  };
  private readonly onVehicleDamagedCb = (
    veh: VehicleInstance,
    dmg: number,
    attackerId: string,
    weaponName: string,
    isCrit: boolean,
    zoneLabel?: string
  ) => {
    if (attackerId === 'player') {
      const myTeam = this.player.stats.team;
      const isRivalVeh = this.gameMode === 'duel_1v1' && veh.driverId === 'remote_peer';
      const isFriendlyVeh = !isRivalVeh && (veh.team === myTeam || (!veh.team && veh.homeTeam === myTeam));
      if (isFriendlyVeh) return;
      const killed = veh.hp <= 0;
      this.hud.showHitmarker(isCrit, killed);
      this.audio.playHitmarker(isCrit, killed);
      if (killed) {
        this.triggerImpactFeedback('vehicle');
      }
      if (isRivalVeh && this.p2p.isConnected()) {
        const dist = Math.round(Vector3.Distance(this.player.position, veh.position));
        this.p2p.send(
          {
            type: 'hit',
            dmg: Math.round(dmg),
            wpn: weaponName,
            hs: isCrit,
            dist,
            vehId: veh.id,
            ax: Number(this.player.position.x.toFixed(2)),
            ay: Number((this.player.position.y + 1.5).toFixed(2)),
            az: Number(this.player.position.z.toFixed(2)),
          },
          true
        );
      }
      if (killed) {
        this.player.addScore(350);
        this.hud.pushScoreEvent(`VEHICLE DESTROYED (${veh.name})`, 350, true);
        this.hud.pushKillFeed(this.player.stats.name, myTeam, veh.name, veh.team ?? veh.homeTeam, weaponName, false);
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
  private readonly onObjectiveCapturedCb = (obj: ObjectiveState, newOwner: 'US' | 'RU', playerInside: boolean) => {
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
      const myTeam = this.player.stats.team;
      this.audio.playObjectiveCaptured(newOwner === myTeam);
      this.hud.showCenterBanner(
        newOwner === myTeam ? 'OBJECTIVE CAPTURED' : 'OBJECTIVE LOST',
        `${obj.def.id} — ${obj.def.name}`,
        newOwner !== myTeam
      );
      if (playerInside && newOwner === myTeam) {
        this.player.stats.captures++;
        this.player.addScore(500);
        this.hud.pushScoreEvent(`CAPTURED ${obj.def.name}`, 500, true);
      }
    }
  };
  private readonly menuTarget = new Vector3(4, 8, -6);
  private readonly deployTarget = new Vector3(4, 4, 4);

  private readonly cachedCombatTargetsResult: {
    allSoldiers: HitTargetSoldier[];
    vehTargets: HitTargetVehicle[];
  } = { allSoldiers: [], vehTargets: [] };

  private buildCombatTargets() {
    this.cachedAllSoldiers.length = 0;
    if (this.player.alive) {
      this.cachedAllSoldiers.push(this.player.getHitTarget());
    }
    if (this.gameMode === 'duel_1v1') {
      if (this.remotePlayer && this.remotePlayer.active && this.remotePlayer.alive && !this.remotePlayer.vehicle) {
        this.cachedAllSoldiers.push(this.remotePlayer.getHitTarget(this.onPlayerHitRemoteCb));
      }
    } else {
      const botTargets = this.ai.getHitTargets(this.onBotKilledCb, this.onPlayerHitBotCb);
      for (let i = 0; i < botTargets.length; i++) {
        this.cachedAllSoldiers.push(botTargets[i]);
      }
    }
    const baseVehTargets = this.vehicles.getHitTargets(this.onVehicleDamagedCb);
    const keiTargets = this.jupiterEgg ? this.jupiterEgg.getHitTargets() : [];
    this.cachedCombatTargetsResult.allSoldiers = this.cachedAllSoldiers;
    if (keiTargets.length === 0) {
      this.cachedCombatTargetsResult.vehTargets = baseVehTargets;
      return this.cachedCombatTargetsResult;
    }
    this.cachedAllVehTargets.length = 0;
    for (let i = 0; i < baseVehTargets.length; i++) this.cachedAllVehTargets.push(baseVehTargets[i]);
    for (let i = 0; i < keiTargets.length; i++) this.cachedAllVehTargets.push(keiTargets[i]);
    this.cachedCombatTargetsResult.vehTargets = this.cachedAllVehTargets;
    return this.cachedCombatTargetsResult;
  }

  private stepSimulation(dt: number): void {
    this.elapsedSec += dt;
    const baseFog = ACTIVE_MAP.atmosphere.fogDensity;
    let liveFogDensity = baseFog;
    const spaceF = getSpaceSkyFactor(this.camera.position.y);
    if (!this.lastThermalState && !this.lastUnderwaterState) {
      const altT = Math.max(0, Math.min(1, (this.camera.position.y - 160) / 2200));
      liveFogDensity = baseFog * (1 - altT * 0.94);
      if (Math.abs(this.scene.fogDensity - liveFogDensity) > 1e-6) {
        this.scene.fogDensity = liveFogDensity;
      }
      // Subtly dim atmospheric sky hemisphere fill in near-space while preserving crisp direct sunlight
      if (this.hemiLight) {
        const a = ACTIVE_MAP.atmosphere;
        const baseHemi = this.scene.environmentTexture ? a.hemiIntensity : a.hemiIntensity + 0.26;
        const targetHemi = baseHemi * (1 - spaceF * 0.58);
        if (Math.abs(this.hemiLight.intensity - targetHemi) > 0.005) {
          this.hemiLight.intensity = targetHemi;
        }
      }
    }
    this.terrain.update(this.elapsedSec, this.camera.position, liveFogDensity);

    if (this.phase !== 'PAUSED' && this.phase !== 'LOADING') {
      this.world.update(dt, this.onJetFlybyCb, this.onAirstrikeBombsCb, this.camera.position);
      this.destruction.update(dt, this.elapsedSec, this.camera.position);
      this.vfx.update(dt, this.onTerrainHeightCb);

      if (this.gameMode === 'duel_1v1' && this.remotePlayer) {
        this.remotePlayer.update(dt);
      }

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
      const focusX = isOverview ? (OBJECTIVES[2]?.x ?? 4) : this.player.position.x;
      const focusZ = isOverview ? (OBJECTIVES[2]?.z ?? -6) : this.player.position.z;
      const { snapX, snapZ } = this.syncSunShadowAnchor(focusX, focusZ);

      this.shadowListTimer -= dt;
      const smList = this.csm?.getShadowMap()?.renderList;
      if (smList && (snapX !== this.lastShadowSnapX || snapZ !== this.lastShadowSnapZ || this.shadowListTimer <= 0)) {
        this.lastShadowSnapX = snapX;
        this.lastShadowSnapZ = snapZ;
        this.shadowListTimer = 0.25;
        smList.length = 0;
        // Skip ground shadow caster pass when flying high above 220m (shadows are sub-pixel at altitude!)
        if (this.camera.position.y < 220) {
          for (let i = 0; i < this.globalShadowCasters.length; i++) {
            const gm = this.globalShadowCasters[i];
            if (gm.isEnabled()) smList.push(gm);
          }
          const isGL2 = this.engine.webGLVersion >= 2;
          const shadowRad = isGL2 ? 78 : 64;
          const canopyRad = isGL2 ? 64 : 48;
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
      }

      const preCamX = this.camera.position.x;
      const preCamY = this.camera.position.y;
      const preCamZ = this.camera.position.z;
      this.vehicles.update(dt, allSoldiers, this.camera.position, isZoomed);
      if (this.gameMode !== 'duel_1v1') {
        this.ai.update(
          dt,
          this.elapsedSec,
          this.player.position,
          this.player.alive && this.phase === 'PLAYING',
          this.player.stats.team,
          isZoomed,
          this.camera.position,
          isOverview
        );
      }

      if (this.phase === 'PLAYING') {
        if (this.gameMode === 'duel_1v1') {
          this.duelElapsedSec += dt;
        }
        this.player.update(dt, vehTargets);
      }

      const camFwd = this.camera.getForwardRay(1).direction;
      const activeHeadingYaw =
        Math.hypot(camFwd.x, camFwd.z) > 0.05
          ? Math.atan2(camFwd.x, camFwd.z)
          : this.player.currentVehicle
          ? this.player.currentVehicle.yaw
          : this.player.yaw;
      this.jupiterEgg?.update(
        dt,
        this.player.position,
        this.camera.position,
        activeHeadingYaw,
        this.player.alive && this.phase === 'PLAYING',
        this.player.stats.team
      );
      if (this.jupiterEgg) {
        const jSky = this.jupiterEgg.getSkyShadowState();
        this.terrain.setJupiterSkyShadow(jSky.approach, jSky.dirX, jSky.dirY, jSky.dirZ);
      }

      // 30Hz P2P state snapshot replication over WebRTC DataChannel
      if (this.gameMode === 'duel_1v1' && this.p2p.isConnected()) {
        this.p2pSendAccum += dt;
        if (this.p2pSendAccum >= 0.033) {
          this.p2pSendAccum = 0;
          this.sendP2PStateSnapshot();
        }
      }

      let playerObj = null;
      if (this.gameMode !== 'duel_1v1') {
        const totalCombatants = 1 + this.ai.bots.length;
        if (this.cachedCombatants.length !== totalCombatants) {
          this.cachedCombatants = [
            { team: this.player.stats.team, position: this.player.position, alive: false, isPlayer: true },
            ...this.ai.bots.map((b) => ({ team: b.stats.team, position: b.position, alive: b.alive, isPlayer: false })),
          ];
        }
        this.cachedCombatants[0].team = this.player.stats.team;
        this.cachedCombatants[0].alive = this.player.alive && this.phase === 'PLAYING';
        for (let i = 0; i < this.ai.bots.length; i++) {
          this.cachedCombatants[i + 1].alive = this.ai.bots[i].alive;
        }

        playerObj = this.conquest.update(dt, this.elapsedSec, this.cachedCombatants, this.onObjectiveCapturedCb);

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
      }

      if (this.phase === 'MENU') {
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.menuOrbitAngle += dt * 0.075;
        const r = 360;
        this.camera.position.set(
          Math.cos(this.menuOrbitAngle) * r + 4,
          105 + Math.sin(this.menuOrbitAngle * 1.4) * 9.5,
          Math.sin(this.menuOrbitAngle) * r - 6
        );
        this.camera.setTarget(this.menuTarget);
        this.camera.fov = (56 * Math.PI) / 180;
      } else if (this.phase === 'DEPLOY') {
        this.syncThermalPostFX(false);
        this.syncUnderwaterPostFX(false);
        (this.camera as { rotationQuaternion?: unknown }).rotationQuaternion = undefined;
        this.camera.upVector.set(0, 1, 0);
        this.camera.position.set(-24, 780, -180);
        this.camera.setTarget(this.deployTarget);
        this.camera.fov = (52 * Math.PI) / 180;
        const dk = this.getDuelTeamKills();
        this.hud.updateDeployScreen(
          this.conquest,
          this.terrain,
          this.ai,
          this.vehicles,
          dt,
          this.player.stats.team,
          this.gameMode,
          dk.us,
          dk.ru
        );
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
          const thermalOn = this.player.isThermalActive();
          const underwaterOn = !thermalOn && this.camera.position.y < this.terrain.waterLevel - 0.08;
          this.syncThermalPostFX(thermalOn);
          this.syncUnderwaterPostFX(underwaterOn);
          const incomingMissileDist =
            cv && this.player.alive ? this.ballistics.getIncomingMissileDistance(cv.id, cv.position) : -1;
          if (this.gameMode === 'duel_1v1') {
            this.hud.updateDuelHud(
              this.gameMode,
              this.player.stats.kills,
              this.remotePlayer.stats.kills,
              this.duelKillLimit,
              this.player.stats.team,
              this.p2p.getStatus()
            );
          }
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
            this.audio,
            this.remotePlayer,
            this.gameMode,
            this.duelElapsedSec
          );
          if (this.jupiterEgg) {
            this.hud.updateJupiterAnomaly(this.jupiterEgg.getHudSnapshot());
          }
          this.hud.updateNukeInboundBanner(this.ballistics.getActiveNuclearIcbmTelemetry());
          if (this.hud.isNukeTargetingOpen()) {
            this.hud.renderNukeTargetingFrame();
          }
        }
      }

      // Only re-run vehicle & vegetation visibility when camera jumped/zoom-toggled since update() (eliminates duplicate loop & frame-1 deploy pop!)
      const camJumpSq =
        (this.camera.position.x - preCamX) ** 2 +
        (this.camera.position.y - preCamY) ** 2 +
        (this.camera.position.z - preCamZ) ** 2;
      const nowZoomed = this.camera.fov < 0.72;
      if (camJumpSq > 64 || nowZoomed !== isZoomed) {
        this.vehicles.refreshVisibility(this.camera.position, nowZoomed);
        this.world.updateDistanceCulling(this.camera.position);
      }
    }
  }

  private tick(): void {
    const rawDt = this.engine.getDeltaTime() * 0.001;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    const instFps = rawDt > 0 ? 1 / rawDt : 60;
    this.smoothedFps = this.smoothedFps * 0.92 + instFps * 0.08;

    this.stepSimulation(dt);
    this.vfx?.flushPendingVolumetric();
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
          this.player.stats.team,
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
        activeMapId: this.activeMapId,
        isSwitchingMap: this.mapSwitchInFlight,
        gameMode: this.gameMode,
        playerTeam: this.player.stats.team,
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
          kills: this.player.stats.kills,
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
          coyoteTimer: Number(this.player.coyoteTimer.toFixed(4)),
          jumpBufferTimer: Number(this.player.jumpBufferTimer.toFixed(4)),
          coyoteJumpCount: this.player.coyoteJumpCount,
          bufferedJumpCount: this.player.bufferedJumpCount,
          hitstopCount: this.player.hitstopCount,
          impactFrameCount: this.hud.impactFrameCount,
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
      getVehicleBounds: () =>
        this.vehicles.vehicles
          .filter((v) => v.alive)
          .map((v) => {
            this.assets.forceUpdateHierarchy(v.root);
            let minX = Infinity;
            let minY = Infinity;
            let minZ = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            let maxZ = -Infinity;
            let counted = 0;
            for (const m of v.meshes) {
              if (!m.isEnabled(false) || m.getTotalVertices() === 0 || m === v.wakeMesh) continue;
              if (v.afterburnerMesh && m.parent === v.afterburnerMesh) continue;
              const bb = m.getBoundingInfo().boundingBox;
              if (bb.minimumWorld.x < minX) minX = bb.minimumWorld.x;
              if (bb.minimumWorld.y < minY) minY = bb.minimumWorld.y;
              if (bb.minimumWorld.z < minZ) minZ = bb.minimumWorld.z;
              if (bb.maximumWorld.x > maxX) maxX = bb.maximumWorld.x;
              if (bb.maximumWorld.y > maxY) maxY = bb.maximumWorld.y;
              if (bb.maximumWorld.z > maxZ) maxZ = bb.maximumWorld.z;
              counted++;
            }
            const dx = counted > 0 ? maxX - minX : 0;
            const dy = counted > 0 ? maxY - minY : 0;
            const dz = counted > 0 ? maxZ - minZ : 0;
            return {
              id: v.id,
              padId: v.padId,
              type: v.type,
              isExtraClone: v.isExtraClone,
              countedMeshes: counted,
              size: [Number(dx.toFixed(2)), Number(dy.toFixed(2)), Number(dz.toFixed(2))],
              maxDim: Number(Math.max(dx, dy, dz).toFixed(2)),
              minY: counted > 0 ? Number(minY.toFixed(2)) : 0,
              posY: Number(v.position.y.toFixed(2)),
            };
          }),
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
        const y = Math.max(this.terrain.waterLevel - 1.05, this.terrain.getWalkableY(x, 30, z));
        this.player.position.set(x, y, z);
        this.player.velocity.set(0, 0, 0);
        this.player.yaw = yaw;
        this.player.pitch = pitch;
        this.vehicles.refreshVisibility(this.player.position, this.camera.fov < 0.72);
        this.world.updateDistanceCulling(this.player.position);
      },
      liftPlayerForTest: (dy: number) => {
        this.player.position.y += dy;
        this.player.velocity.y = 0;
      },
      healPlayer: () => {
        this.deathRecapTimer = 0;
        this.deathKillerPos = null;
        this.hud.hideDeathRecap();
        this.player.hp = this.player.maxHp;
        this.player.alive = true;
        this.player.stats.alive = true;
        this.player.clearDamageIndicators();
        if (this.phase !== 'PLAYING') this.setPhase('PLAYING');
      },
      setAds: (on: boolean) => {
        this.player.setDebugAds(on);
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
        } else if (type === 'drone_carrier') {
          veh.position.set(-20, this.terrain.getHeightAt(-20, -28), -28);
          veh.yaw = 0.72;
          veh.turretYaw = 0.85;
          this.player.syncVehicleCamera(0.85, 0.06);
        } else if (type === 'icbm_carrier') {
          veh.position.set(-28, this.terrain.getHeightAt(-28, -34), -34);
          veh.yaw = 0.72;
          veh.turretYaw = 0.85;
          this.player.syncVehicleCamera(0.85, 0.06);
        } else if (type === 'patrol_boat') {
          veh.position.set(-92, this.terrain.waterLevel, -162);
          veh.yaw = 0.42;
          veh.turretYaw = 0.42;
          veh.velocity.set(Math.sin(0.42) * 14, 0, Math.cos(0.42) * 14);
          this.player.syncVehicleCamera(0.42, 0.08);
        } else if (type === 'warship') {
          veh.position.set(-88, this.terrain.waterLevel, -176);
          veh.yaw = 0.22;
          veh.turretYaw = 0.25;
          veh.velocity.set(Math.sin(0.22) * 8, 0, Math.cos(0.22) * 8);
          this.player.syncVehicleCamera(0.25, 0.08);
        } else if (type === 'drone_mothership') {
          veh.position.set(-122, this.terrain.waterLevel, -210);
          veh.yaw = 0.32;
          veh.turretYaw = 0.35;
          veh.velocity.set(Math.sin(0.32) * 7, 0, Math.cos(0.32) * 7);
          this.player.syncVehicleCamera(0.35, 0.08);
        } else if (type === 'submarine') {
          veh.position.set(-142, this.terrain.waterLevel, -162);
          veh.subDepth = 0;
          veh.targetSubDepth = 0;
          veh.yaw = 0.48;
          veh.turretYaw = 0.48;
          veh.velocity.set(Math.sin(0.48) * 7, 0, Math.cos(0.48) * 7);
          this.player.syncVehicleCamera(0.48, 0.08);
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
        this.player.setThermalOptic(on);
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
      switchMap: (mapId: MapId) => this.switchMap(mapId),
      getSwitchTimings: () => ({ ...this.lastSwitchTimings }),
      pressJump: () => this.player.queueJumpPress(),
      triggerImpactFeedback: (tier: ImpactFeedbackTier) => this.triggerImpactFeedback(tier),
      getActiveMapId: () => this.activeMapId,
      getEnemyAccuracyAudit: () => ({
        enemyShotsTotal: this.ai.enemyShotsTotal,
        enemyShotsIntentionalMiss: this.ai.enemyShotsIntentionalMiss,
        missRatio:
          this.ai.enemyShotsTotal > 0
            ? Number((this.ai.enemyShotsIntentionalMiss / this.ai.enemyShotsTotal).toFixed(3))
            : 0,
        enemyMissilesTotal: this.ai.enemyMissilesTotal,
        enemyMissilesMissed: this.ai.enemyMissilesMissed,
        missileMissRatio:
          this.ai.enemyMissilesTotal > 0
            ? Number((this.ai.enemyMissilesMissed / this.ai.enemyMissilesTotal).toFixed(3))
            : 0,
      }),
      getResourceCounts: () => ({
        meshes: this.scene.meshes.length,
        materials: this.scene.materials.length,
        textures: this.scene.textures.length,
        transformNodes: this.scene.transformNodes.length,
        colliders: this.destruction.colliders.length,
        cylinders: this.destruction.cylinders.length,
      }),
      getP2PStatus: () => this.p2p.getStatus(),
      getRemotePlayerState: () => ({
        active: this.remotePlayer.active,
        alive: this.remotePlayer.alive,
        team: this.remotePlayer.stats.team,
        hp: Math.round(this.remotePlayer.hp),
        pos: [
          Number(this.remotePlayer.position.x.toFixed(2)),
          Number(this.remotePlayer.position.y.toFixed(2)),
          Number(this.remotePlayer.position.z.toFixed(2)),
        ],
        kills: this.remotePlayer.stats.kills,
        deaths: this.remotePlayer.stats.deaths,
        vehicleId: this.remotePlayer.vehicle?.id ?? null,
      }),
      getDuelScores: () => ({
        mode: this.gameMode,
        killLimit: this.duelKillLimit,
        myTeam: this.player.stats.team,
        youKills: this.player.stats.kills,
        rivalKills: this.remotePlayer.stats.kills,
      }),
      hostP2PRoom: (code?: string) => this.p2p.hostRoom(code),
      joinP2PRoom: (code: string) => this.p2p.joinRoom(code),
      startP2PDuel: () => {
        if (!this.p2p.isConnected()) return false;
        this.p2p.send({ type: 'start', mapId: this.activeMapId, killLimit: this.duelKillLimit }, true);
        void this.launch1v1Duel(this.activeMapId, this.duelKillLimit);
        return true;
      },
      setDuelKillLimit: (n: number) => {
        this.duelKillLimit = Math.max(1, Math.min(25, Math.round(n)));
        this.sendP2PLobbySync();
      },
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
        this.world.updateDistanceCulling(this.camera.position);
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
      stepOnce: (dt = 0.016) => {
        this.stepSimulation(dt);
      },
      profileSubsystems: (frames = 180, dt = 0.016) => {
        const totals: Record<string, number> = {
          terrain: 0,
          world: 0,
          destruction: 0,
          vfx: 0,
          buildTargets: 0,
          ballistics: 0,
          vehicles: 0,
          ai: 0,
          player: 0,
          jupiter: 0,
          conquest: 0,
          hud: 0,
        };
        const maxes: Record<string, number> = { ...totals };
        const add = (k: string, ms: number) => {
          totals[k] += ms;
          if (ms > maxes[k]) maxes[k] = ms;
        };
        const vehBefore = this.vehicles.vehicles.length;
        for (let i = 0; i < frames; i++) {
          this.elapsedSec += dt;
          const baseFog = ACTIVE_MAP.atmosphere.fogDensity;
          let t0 = performance.now();
          this.terrain.update(this.elapsedSec, this.camera.position, baseFog);
          add('terrain', performance.now() - t0);

          t0 = performance.now();
          this.world.update(dt, this.onJetFlybyCb, this.onAirstrikeBombsCb, this.camera.position);
          add('world', performance.now() - t0);

          t0 = performance.now();
          this.destruction.update(dt, this.elapsedSec, this.camera.position);
          add('destruction', performance.now() - t0);

          t0 = performance.now();
          this.vfx.update(dt, this.onTerrainHeightCb);
          add('vfx', performance.now() - t0);

          t0 = performance.now();
          const { allSoldiers, vehTargets } = this.buildCombatTargets();
          this.vehicles.syncCombatContext(allSoldiers, this.camera.position);
          add('buildTargets', performance.now() - t0);

          t0 = performance.now();
          this.ballistics.update(dt, allSoldiers, vehTargets, this.player.position, this.onPlayerSuppressCb, this.onPlayerShakeCb);
          add('ballistics', performance.now() - t0);

          const isZoomed = this.camera.fov < 0.72;
          t0 = performance.now();
          this.vehicles.update(dt, allSoldiers, this.camera.position, isZoomed);
          add('vehicles', performance.now() - t0);

          t0 = performance.now();
          this.ai.update(dt, this.elapsedSec, this.player.position, this.player.alive && this.phase === 'PLAYING', this.player.stats.team, isZoomed, this.camera.position, false);
          add('ai', performance.now() - t0);

          t0 = performance.now();
          if (this.phase === 'PLAYING') this.player.update(dt, vehTargets);
          add('player', performance.now() - t0);

          t0 = performance.now();
          const camFwdStep = this.camera.getForwardRay(1).direction;
          const activeYaw =
            Math.hypot(camFwdStep.x, camFwdStep.z) > 0.05
              ? Math.atan2(camFwdStep.x, camFwdStep.z)
              : this.player.currentVehicle
              ? this.player.currentVehicle.yaw
              : this.player.yaw;
          this.jupiterEgg?.update(dt, this.player.position, this.camera.position, activeYaw, this.player.alive && this.phase === 'PLAYING', this.player.stats.team);
          if (this.jupiterEgg) {
            const jSky = this.jupiterEgg.getSkyShadowState();
            this.terrain.setJupiterSkyShadow(jSky.approach, jSky.dirX, jSky.dirY, jSky.dirZ);
          }
          add('jupiter', performance.now() - t0);

          t0 = performance.now();
          const totalCombatants = 1 + this.ai.bots.length;
          if (this.cachedCombatants.length !== totalCombatants) {
            this.cachedCombatants = [
              { team: this.player.stats.team, position: this.player.position, alive: false, isPlayer: true },
              ...this.ai.bots.map((b) => ({ team: b.stats.team, position: b.position, alive: b.alive, isPlayer: false })),
            ];
          }
          this.cachedCombatants[0].team = this.player.stats.team;
          this.cachedCombatants[0].alive = this.player.alive && this.phase === 'PLAYING';
          for (let ci = 0; ci < this.ai.bots.length; ci++) {
            this.cachedCombatants[ci + 1].alive = this.ai.bots[ci].alive;
          }
          const playerObj = this.conquest.update(dt, this.elapsedSec, this.cachedCombatants, this.onObjectiveCapturedCb);
          add('conquest', performance.now() - t0);

          t0 = performance.now();
          if (this.phase === 'PLAYING') {
            const cv = this.player.currentVehicle;
            const incDist = cv && this.player.alive ? this.ballistics.getIncomingMissileDistance(cv.id, cv.position) : -1;
            this.hud.updateCombatHUD(dt, this.smoothedFps, this.conquest, playerObj, this.player, this.terrain, this.destruction, this.ai, this.vehicles, this.camera, incDist, this.audio, this.remotePlayer, this.gameMode, this.duelElapsedSec);
            if (this.jupiterEgg) this.hud.updateJupiterAnomaly(this.jupiterEgg.getHudSnapshot());
          }
          add('hud', performance.now() - t0);
        }
        const meanMs: Record<string, number> = {};
        for (const k of Object.keys(totals)) {
          meanMs[k] = Number((totals[k] / frames).toFixed(4));
          maxes[k] = Number(maxes[k].toFixed(3));
        }
        return { frames, dt, vehBefore, vehAfter: this.vehicles.vehicles.length, meanMs, maxMs: maxes };
      },
      stepRender: (frames = 1) => {
        for (let i = 0; i < frames; i++) {
          this.stepSimulation(0.016);
          this.vfx?.flushPendingVolumetric();
          this.scene.render();
        }
      },
      getMapSummary: () => ({
        id: ACTIVE_MAP.id,
        name: ACTIVE_MAP.name,
        size: MAP_SIZE,
        half: MAP_HALF,
        objectives: this.conquest.objectives.map((o) => ({
          id: o.def.id,
          x: o.def.x,
          z: o.def.z,
          owner: o.owner,
        })),
        islands: ACTIVE_MAP.islands.length,
        bridges: ARCHIPELAGO_BRIDGES.length,
        vehicles: this.vehicles.vehicles.length,
      }),
      getBotSummary: () => {
        let us = 0;
        let ru = 0;
        let aliveUs = 0;
        let aliveRu = 0;
        const aliveRuInf = this.ai.bots.filter((b) => b.alive && !b.vehicle && b.stats.team === 'RU');
        for (const b of this.ai.bots) {
          if (b.stats.team === 'US') {
            us++;
            if (b.alive) aliveUs++;
          } else {
            ru++;
            if (b.alive) aliveRu++;
          }
        }
        let nearestSum = 0;
        for (let i = 0; i < aliveRuInf.length; i++) {
          let best = Infinity;
          for (let j = 0; j < aliveRuInf.length; j++) {
            if (i === j) continue;
            const d = Math.hypot(
              aliveRuInf[i].position.x - aliveRuInf[j].position.x,
              aliveRuInf[i].position.z - aliveRuInf[j].position.z
            );
            if (d < best) best = d;
          }
          if (Number.isFinite(best)) nearestSum += best;
        }
        return {
          total: this.ai.bots.length,
          us,
          ru,
          aliveUs,
          aliveRu,
          ruAvgNearestAllyDist: aliveRuInf.length > 1 ? Number((nearestSum / aliveRuInf.length).toFixed(2)) : 0,
        };
      },
      getPlayerDriftState: () => {
        const v = this.player.currentVehicle;
        return {
          inVehicle: Boolean(v),
          type: v?.type ?? null,
          speedKmh: v?.speedKmh ?? 0,
          slipAngleDeg: v?.slipAngleDeg ?? 0,
          handbrakeActive: v?.handbrakeActive ?? false,
          steerAngle: v?.steerAngle ?? 0,
          suspOffset: v?.suspOffset ?? 0,
          skidCount: this.vfx.getActiveSkidCount(),
          freefallRoll: this.player.freefallRoll,
          airLockHeld: this.player.airLockHeld,
          lockState: this.player.lockState,
          lockTarget: this.player.lockTargetVehicleId,
        };
      },
      getActiveMissiles: () =>
        this.ballistics.getActiveProjectilesSnapshot().filter((p) => p.kind === 'missile' || p.kind === 'rocket'),
      getActiveProjectiles: () => this.ballistics.getActiveProjectilesSnapshot(),
      sendP2PHit: (dmg: number, vehId: string | null = null, weapon = 'M416') => {
        if (!this.p2p.isConnected()) return false;
        this.p2p.send({
          type: 'hit',
          dmg,
          wpn: weapon,
          hs: false,
          dist: 18,
          vehId,
          ax: this.player.position.x,
          ay: this.player.position.y + 1.5,
          az: this.player.position.z,
        });
        return true;
      },
      stageEnemyBotAt: (x: number, z: number) => {
        const bot = this.ai.bots.find((b) => b.alive && !b.vehicle && b.stats.team === 'RU');
        if (!bot) return null;
        const y = Math.max(this.terrain.waterLevel + 0.5, this.terrain.getWalkableY(x, 30, z));
        bot.position.set(x, y, z);
        bot.root.position.copyFrom(bot.position);
        bot.root.setEnabled(true);
        bot.scanTimer = 0;
        bot.fireCooldown = 0;
        bot.hasCachedEnemy = false;
        return bot.id;
      },
      repositionVehicle: (id: string, x: number, y: number, z: number, yaw: number) => {
        const v = this.vehicles.vehicles.find((xVeh) => xVeh.id === id && xVeh.alive);
        if (!v) return false;
        v.position.set(x, y, z);
        v.yaw = yaw;
        v.turretYaw = yaw;
        v.pitch = 0;
        v.roll = 0;
        if (isAirVehicle(v.type)) {
          v.hasLiftedOff = y > this.terrain.getHeightAt(x, z) + 2;
        }
        if (v.type === 'jet' && v.hasLiftedOff) {
          v.velocity.set(Math.sin(yaw) * 58, 0, Math.cos(yaw) * 58);
          v.flightThrottle = 0.85;
        } else {
          v.velocity.set(0, 0, 0);
        }
        v.root.position.copyFrom(v.position);
        if (v === this.player.currentVehicle) {
          this.player.syncVehicleCamera(yaw, 0);
          this.world.updateDistanceCulling(v.position);
        }
        return true;
      },
      getAllProjectiles: () => this.ballistics.getActiveProjectilesSnapshot(),
      prepEnemyOrdnanceTest: (source: 'jet' | 'jet_gun' | 'heli' | 'sub' | 'engineer') => {
        const enemyTeam: 'US' | 'RU' = this.player.stats.team === 'US' ? 'RU' : 'US';
        const pv = this.player.currentVehicle;
        const targetPos = pv ? pv.position : this.player.position;
        if (source === 'engineer') {
          const bot = this.ai.bots.find(
            (b) => b.alive && !b.vehicle && b.stats.team === enemyTeam && b.stats.classId === 'engineer'
          );
          if (!bot) return { ok: false, reason: 'no_enemy_engineer' };
          const sx = targetPos.x + 28;
          const sz = targetPos.z;
          const sy = this.terrain.getWalkableY(sx, 30, sz);
          bot.position.set(sx, sy, sz);
          bot.root.position.copyFrom(bot.position);
          bot.root.setEnabled(true);
          bot.rpgCooldown = 0;
          bot.fireCooldown = 99;
          bot.scanTimer = 0;
          bot.hasCachedEnemy = false;
          return { ok: true, id: bot.id, source };
        }
        const wantType = source === 'jet' || source === 'jet_gun' ? 'jet' : source === 'heli' ? 'helicopter' : 'submarine';
        const veh = this.vehicles.vehicles.find((v) => v.alive && v.type === wantType && v.homeTeam === enemyTeam);
        if (!veh) return { ok: false, reason: `no_enemy_${wantType}` };
        let pilot = this.ai.bots.find((b) => b.alive && b.vehicle === veh);
        if (!pilot) {
          pilot = this.ai.bots.find((b) => b.alive && !b.vehicle && b.stats.team === enemyTeam);
          if (!pilot) return { ok: false, reason: 'no_enemy_pilot' };
          veh.driverId = pilot.id;
          veh.team = enemyTeam;
          pilot.vehicle = veh;
          pilot.root.setEnabled(false);
        }
        const dist = wantType === 'jet' ? 165 : wantType === 'helicopter' ? 110 : 92;
        const vx = targetPos.x;
        const vz = targetPos.z - dist;
        const vy =
          wantType === 'jet'
            ? targetPos.y
            : wantType === 'helicopter'
            ? targetPos.y + 18
            : this.terrain.waterLevel - 1.2;
        const aimYaw = Math.atan2(targetPos.x - vx, targetPos.z - vz);
        veh.position.set(vx, vy, vz);
        veh.yaw = aimYaw;
        veh.turretYaw = aimYaw;
        veh.pitch = 0;
        veh.roll = 0;
        veh.root.position.copyFrom(veh.position);
        if (wantType === 'jet') {
          veh.hasLiftedOff = true;
          veh.flightThrottle = 0.85;
          veh.velocity.set(Math.sin(aimYaw) * 62, 0, Math.cos(aimYaw) * 62);
        } else if (wantType === 'helicopter') {
          veh.hasLiftedOff = true;
          veh.velocity.set(0, 0, 0);
        } else {
          veh.subDepth = 1.2;
          veh.targetSubDepth = 1.2;
          veh.velocity.set(0, 0, 0);
        }
        veh.rocketsAmmo = Math.max(6, veh.rocketsAmmo);
        veh.secondaryHeat = 0;
        veh.secondaryOverheated = false;
        if (source === 'jet_gun') {
          veh.primaryCooldown = 0;
          veh.secondaryCooldown = 99;
        } else {
          veh.primaryCooldown = 99;
          veh.secondaryCooldown = 0;
        }
        pilot.position.copyFrom(veh.position);
        pilot.scanTimer = 0;
        return { ok: true, id: veh.id, pilotId: pilot.id, source };
      },
      spawnTestEnemyMissileAtPlayer: () => {
        const enemyTeam: 'US' | 'RU' = this.player.stats.team === 'US' ? 'RU' : 'US';
        const pv = this.player.currentVehicle;
        const target = pv ? pv.position : this.player.position;
        const origin = new Vector3(target.x, target.y + 4, target.z - 22);
        const dir = new Vector3(target.x - origin.x, target.y + 1.2 - origin.y, target.z - origin.z).normalize();
        this.ballistics.spawn({
          origin,
          direction: dir,
          speed: 135,
          gravityScale: 0.08,
          damage: 250,
          headshotMult: 1,
          team: enemyTeam,
          ownerId: 'ru_test_bot',
          weaponName: 'KH-29 MISSILES',
          kind: 'missile',
          splashRadius: 19,
          splashDamage: 290,
          vehicleDamageMult: 2.2,
          isPlayerOwned: false,
          alwaysMiss: true,
        });
        return true;
      },
      pushTestKillFeed: (weapon: string) => {
        this.hud.pushKillFeed('RIVAL', 'RU', 'YOU', 'US', weapon, false);
        this.hud.pushScoreEvent(weapon, 100);
        return true;
      },
      getBootTimings: () => ({
        ...this.bootTimings,
        worldSub: { ...this.world.lastBuildTimings },
        deferredLoaded: this.assets.isDeferredLoaded(),
      }),
      equipKnife: () => {
        this.player.equipKnife();
        return this.player.getActiveWeapon().id;
      },
      performKnifeAttack: (heavy = false, quick = false) => this.player.performKnifeAttack(heavy, quick),
      spawnExplosionAt: (x: number, y: number, z: number, scale = 2.6, isWater = false, isDeath = false) => {
        this.vfx.spawnExplosion(new Vector3(x, y, z), scale, isWater, isDeath);
        return true;
      },
      spawnSmokeScreenAt: (x: number, y: number, z: number) => {
        this.vfx.spawnSmokeScreen(new Vector3(x, y, z));
        return true;
      },
      getAltitudePhysics: (y: number) => ({
        gravityScale: getAltitudeGravityScale(y),
        spaceFactor: getSpaceSkyFactor(y),
      }),
      stressEndlessConquest: () => {
        this.conquest.deductTicket('US', 99999);
        this.conquest.deductTicket('RU', 99999);
        this.conquest.update(7200, this.elapsedSec + 7200, [], () => {});
        return {
          phase: this.phase,
          winner: this.conquest.winner,
          tickets: { ...this.conquest.tickets },
          timeRemaining: this.conquest.timeRemaining,
        };
      },
      damageCurrentVehicle: (dmg: number) => {
        const cv = this.player.currentVehicle;
        if (!cv) return null;
        cv.hp = Math.max(1, cv.hp - dmg);
        cv.timeSinceDamage = 0;
        return { hp: cv.hp, maxHp: cv.maxHp, baseMaxHp: cv.baseMaxHp, playerHpBoosted: cv.playerHpBoosted };
      },
      getVehicleRegenState: () => {
        const cv = this.player.currentVehicle;
        return {
          playerHp: this.player.hp,
          playerMaxHp: this.player.maxHp,
          vehHp: cv?.hp ?? null,
          vehMaxHp: cv?.maxHp ?? null,
          vehBaseMaxHp: cv?.baseMaxHp ?? null,
          vehBoosted: cv?.playerHpBoosted ?? null,
          vehTimeSinceDamage: cv?.timeSinceDamage ?? null,
        };
      },
      getReloadAndSpawnAudit: () => {
        const enemyTeam: Team = this.player.stats.team === 'US' ? 'RU' : 'US';
        const enemyHq = HQ_SPAWNS[enemyTeam];
        const enemyBots = this.ai.bots.filter((b) => b.stats.team === enemyTeam);
        const maxDistFromBase = enemyBots.reduce(
          (m, b) => Math.max(m, Math.hypot(b.position.x - enemyHq.x, b.position.z - enemyHq.z)),
          0
        );
        const tank = this.vehicles.vehicles.find((v) => v.type === 'tank');
        return {
          activeWeaponReload: this.player.getActiveWeapon().reloadTime,
          tankReload: tank?.primaryReloadTime ?? null,
          enemyCount: enemyBots.length,
          enemyMaxDistFromBase: Math.round(maxDistFromBase * 10) / 10,
        };
      },
      exitVehicleNow: () => {
        this.player.vehicleToggleCooldown = 0;
        this.player.tryToggleVehicle();
        return !this.player.currentVehicle;
      },
      damagePlayerNow: (dmg: number) => {
        const before = this.player.hp;
        this.player.getHitTarget().onHit(dmg, false, 'ru_bot_1', 'TEST DAMAGE', new Vector3(1, 0, 0));
        return { before, after: this.player.hp };
      },
      getPadRespawnStats: () => ({
        totalVehicles: this.vehicles.vehicles.length,
        aliveVehicles: this.vehicles.vehicles.filter((v) => v.alive).length,
        aiCrewedVehicles: this.vehicles.vehicles.filter((v) => v.alive && v.driverId && v.driverId !== 'player').length,
        extraClonesAlive: this.vehicles.vehicles.filter((v) => v.alive && v.isExtraClone).length,
      }),
      getInfantrySpawnStats: () => this.ai.getInfantrySpawnStats(this.player.stats.team),
      stageEnemyAhead: (distM: number) => {
        const enemyTeam: 'US' | 'RU' = this.player.stats.team === 'US' ? 'RU' : 'US';
        const bot = this.ai.bots.find((b) => b.alive && !b.vehicle && b.stats.team === enemyTeam);
        if (!bot) return null;
        const pv = this.player.currentVehicle;
        const basePos = pv ? pv.position : this.player.position;
        const yaw = pv ? pv.yaw : this.player.yaw;
        const bx = basePos.x + Math.sin(yaw) * distM;
        const bz = basePos.z + Math.cos(yaw) * distM;
        const by = this.terrain.getWalkableY(bx, basePos.y, bz);
        bot.position.set(bx, by, bz);
        bot.root.position.copyFrom(bot.position);
        bot.root.setEnabled(true);
        bot.hp = 100;
        bot.yaw = yaw;
        return { id: bot.id, pos: [bx, by, bz] };
      },
      killBotOnTeam: (team: 'US' | 'RU') => {
        const targets = this.buildCombatTargets().allSoldiers;
        const t = targets.find((s) => s.alive && !s.isPlayer && s.team === team);
        if (!t) return null;
        t.onHit(500, false, 'player', 'TEST KILL', new Vector3(1, 0, 0));
        return t.id;
      },
      placePlayerVehicleAt: (x: number, z: number, yaw: number) => {
        const pv = this.player.currentVehicle;
        if (!pv) return false;
        const y = this.terrain.getWalkableY(x, pv.position.y + 4, z);
        pv.position.set(x, y + 0.15, z);
        pv.velocity.set(0, 0, 0);
        pv.yaw = yaw;
        pv.turretYaw = yaw;
        pv.pitch = 0;
        pv.roll = 0;
        pv.root.position.copyFrom(pv.position);
        return true;
      },
      getEnemyDomainBreakdown: () => {
        const enemyTeam: Team = this.player.stats.team === 'US' ? 'RU' : 'US';
        let totalAlive = 0;
        let onFoot = 0;
        let groundVeh = 0;
        let airVeh = 0;
        let seaVeh = 0;
        for (const b of this.ai.bots) {
          if (!b.alive || b.stats.team !== enemyTeam) continue;
          totalAlive++;
          if (!b.vehicle || !b.vehicle.alive) {
            onFoot++;
          } else if (isAirVehicle(b.vehicle.type)) {
            airVeh++;
          } else if (isNavalVehicle(b.vehicle.type)) {
            seaVeh++;
          } else {
            groundVeh++;
          }
        }
        return {
          totalAlive,
          onFoot,
          groundVeh,
          airVeh,
          seaVeh,
          groundRatio: totalAlive > 0 ? Number(((onFoot + groundVeh) / totalAlive).toFixed(3)) : 0,
        };
      },
      fireCurrentVehicle: (secondary = false, aimX?: number, aimY?: number, aimZ?: number) => {
        const v = this.player.currentVehicle;
        if (!v || !v.alive) return false;
        const target =
          aimX !== undefined && aimY !== undefined && aimZ !== undefined
            ? new Vector3(aimX, aimY, aimZ)
            : new Vector3(
                v.position.x + Math.sin(v.turretYaw) * 90,
                Math.max(this.terrain.waterLevel, this.terrain.getHeightAt(v.position.x + Math.sin(v.turretYaw) * 90, v.position.z + Math.cos(v.turretYaw) * 90)),
                v.position.z + Math.cos(v.turretYaw) * 90
              );
        const dir = target.subtract(new Vector3(v.position.x, v.position.y + 3.0, v.position.z)).normalize();
        const fired = secondary
          ? this.vehicles.fireVehicleSecondary(v, 'player', this.player.stats.team, true, dir, target)
          : this.vehicles.fireVehiclePrimary(v, 'player', this.player.stats.team, true, dir, target);
        if (
          fired &&
          (v.type === 'drone_carrier' || v.type === 'drone_mothership') &&
          this.ballistics.hasActivePlayerFpvDrone()
        ) {
          this.player.activatePlayerFpvLink();
        }
        return fired;
      },
      getActiveFpvDrone: () => {
        const t = this.ballistics.getPlayerFpvTelemetry();
        return {
          active: this.player.isFpvDroneActive,
          thirdPerson: this.player.fpvThirdPerson,
          freeLooking: this.player.isFreeLooking,
          freeLookYaw: Number(this.player.fpvFreeLookYaw.toFixed(4)),
          freeLookPitch: Number(this.player.fpvFreeLookPitch.toFixed(4)),
          holdCamTimer: Number(this.player.fpvHoldCamTimer.toFixed(3)),
          holdCamIsCluster: this.player.fpvHoldCamIsCluster,
          telemetry: t
            ? {
                x: Number(t.pos.x.toFixed(2)),
                y: Number(t.pos.y.toFixed(2)),
                z: Number(t.pos.z.toFixed(2)),
                yaw: Number(t.yaw.toFixed(4)),
                pitch: Number(t.pitch.toFixed(4)),
                roll: Number(t.roll.toFixed(4)),
                speedMps: Number(t.speedMps.toFixed(2)),
                speedKmh: Math.round(t.speedKmh),
                altM: Number(t.altM.toFixed(2)),
                phase: t.phase,
                isClusterSwarm: t.isClusterSwarm,
                wingmenAlive: t.wingmenAlive,
                batterySec: Number(t.batterySec.toFixed(2)),
                weaponName: t.weaponName,
              }
            : null,
        };
      },
      steerFpvDrone: (dmx: number, dmy: number, detonate = false, abort = false) => {
        this.player.injectFpvSteerInput(dmx, dmy, detonate, abort);
      },
      setFpvThirdPerson: (on: boolean) => {
        this.player.setFpvThirdPerson(on);
      },
      setFpvFreeLook: (yaw: number, pitch: number, active: boolean) => {
        this.player.setFpvFreeLook(yaw, pitch, active);
      },
      hitCurrentVehicleViaHitTarget: (dmg: number) => {
        const cv = this.player.currentVehicle;
        if (!cv) return null;
        const before = cv.hp;
        const target = this.vehicles.getHitTargets().find((t) => t.id === cv.id);
        target?.onHit(dmg, 'ru_bot_1', 'TEST SHELL', cv.position, false, 'HULL');
        return { before, after: cv.hp, delta: Number((before - cv.hp).toFixed(2)) };
      },
      testPlayerMissileHit: (mode: 'unlocked_away' | 'flaring_jet' | 'javelin_unlocked') => {
        const enemyTeam: Team = this.player.stats.team === 'US' ? 'RU' : 'US';
        const pPos = this.player.currentVehicle ? this.player.currentVehicle.position : this.player.position;
        if (mode === 'flaring_jet') {
          const jet = this.vehicles.vehicles.find((v) => v.alive && v.type === 'jet' && v.team === enemyTeam);
          if (!jet) return { ok: false, reason: 'no_enemy_jet' };
          jet.position.set(pPos.x, Math.max(pPos.y + 45, 95), pPos.z + 170);
          jet.hasLiftedOff = true;
          jet.velocity.set(75, 8, 45);
          jet.cmActiveTimer = 6.0; // flares blasting!
          const beforeHp = jet.hp;
          this.ballistics.spawn({
            origin: new Vector3(pPos.x, pPos.y + 3, pPos.z),
            direction: new Vector3(0, 0.3, -1).normalize(), // fired 180 deg AWAY!
            speed: 56,
            cruiseSpeed: 185,
            gravityScale: 0.05,
            damage: 145,
            headshotMult: 1,
            team: this.player.stats.team,
            ownerId: 'player',
            weaponName: 'STINGER',
            kind: 'missile',
            guidance: 'homing_air',
            lockTargetVehicleId: jet.id,
            splashRadius: 11,
            splashDamage: 120,
            vehicleDamageMult: 2.4,
            isPlayerOwned: true,
          });
          return { ok: true, targetId: jet.id, beforeHp };
        }
        const tank = this.vehicles.vehicles.find((v) => v.alive && v.team === enemyTeam && v.type === 'tank');
        if (!tank) return { ok: false, reason: 'no_enemy_tank' };
        const beforeHp = tank.hp;
        const dir =
          mode === 'unlocked_away'
            ? new Vector3(0, 0.4, -1).normalize()
            : new Vector3(1, 0.25, 0).normalize();
        this.ballistics.spawn({
          origin: new Vector3(pPos.x, pPos.y + 2.5, pPos.z),
          direction: dir,
          speed: mode === 'javelin_unlocked' ? 28 : 56,
          cruiseSpeed: 120,
          gravityScale: 0.12,
          damage: 180,
          headshotMult: 1,
          team: this.player.stats.team,
          ownerId: 'player',
          weaponName: mode === 'javelin_unlocked' ? 'JAVELIN' : 'AGM-65',
          kind: 'missile',
          guidance: mode === 'javelin_unlocked' ? 'top_attack' : 'none',
          splashRadius: 12,
          splashDamage: 140,
          vehicleDamageMult: 2.6,
          isPlayerOwned: true,
        });
        return { ok: true, targetId: tank.id, beforeHp };
      },
      getVehicleHpById: (id: string) => {
        const v = this.vehicles.vehicles.find((x) => x.id === id);
        return v ? { hp: v.hp, alive: v.alive } : null;
      },
      getEnemyVehicleTotalHp: () => {
        const enemyTeam: Team = this.player.stats.team === 'US' ? 'RU' : 'US';
        return this.vehicles.vehicles
          .filter((v) => v.team === enemyTeam)
          .reduce((acc, v) => acc + (v.alive ? v.hp : 0), 0);
      },
      getJupiterState: () => this.jupiterEgg?.getHudSnapshot() ?? null,
      jumpToJupiterSpace: (altY = 2350, approach = 0.0) => {
        if (altY < 740 && this.player.inZeroGShip) {
          this.jupiterEgg?.reset();
          this.player.exitZeroGShip(new Vector3(0, altY, 0));
        }
        const cv = this.player.currentVehicle;
        const yw = cv ? cv.yaw : this.player.yaw;
        if (cv) {
          cv.position.set(0, altY, 0);
          cv.yaw = yw;
          cv.pitch = 0;
          cv.roll = 0;
          cv.hasLiftedOff = true;
          cv.flightThrottle = 0.72;
          cv.velocity.set(Math.sin(yw) * 58, 0, Math.cos(yw) * 58);
          cv.root.position.copyFrom(cv.position);
        }
        this.player.position.set(0, altY, 0);
        const cf = this.camera.getForwardRay(1).direction;
        const viewYaw = Math.hypot(cf.x, cf.z) > 0.05 ? Math.atan2(cf.x, cf.z) : yw;
        if (approach > 0) this.jupiterEgg?.debugForceApproach(approach, viewYaw);
        if (this.jupiterEgg) {
          const jSky = this.jupiterEgg.getSkyShadowState();
          this.terrain.setJupiterSkyShadow(jSky.approach, jSky.dirX, jSky.dirY, jSky.dirZ);
        }
        return this.jupiterEgg?.getHudSnapshot() ?? null;
      },
      fireMissileAtKei: () => {
        const targets = this.jupiterEgg?.getHitTargets() ?? [];
        const first = targets.find((t) => t.alive);
        if (!first) return { ok: false, reason: 'no_live_kei' };
        const pPos = this.player.currentVehicle ? this.player.currentVehicle.position : this.player.position;
        this.ballistics.spawn({
          origin: new Vector3(pPos.x, pPos.y + 3, pPos.z + 4),
          direction: new Vector3(0, 0, 1),
          speed: 500,
          cruiseSpeed: 500,
          gravityScale: 0,
          damage: 320,
          headshotMult: 1,
          team: this.player.stats.team,
          ownerId: 'player',
          weaponName: 'AIM-9X SEEKER',
          kind: 'missile',
          guidance: 'homing_all',
          lockTargetVehicleId: first.id,
          splashRadius: 12,
          splashDamage: 160,
          vehicleDamageMult: 2.2,
          isPlayerOwned: true,
        });
        return { ok: true, targetId: first.id };
      },
      getVoxelStats: () => this.destruction.voxels.getStats(),
      carveVoxelTest: (x: number, y: number, z: number, radius = 4.5, damage = 400) => {
        const destroyed = this.destruction.voxels.carveBlastSphere(new Vector3(x, y, z), radius, damage);
        return { destroyed, stats: this.destruction.voxels.getStats() };
      },
      getFirstVoxelStructureCenter: () => {
        const s = this.destruction.voxels.structures[0];
        if (!s) return null;
        return {
          id: s.id,
          x: (s.minX + s.maxX) * 0.5,
          y: (s.minY + s.maxY) * 0.5,
          z: (s.minZ + s.maxZ) * 0.5,
          minY: s.minY,
          maxY: s.maxY,
          intact: s.intactCount,
        };
      },
      enterZeroGShip: async () => {
        await this.jupiterEgg.debugEnterShipNow();
        this.stepSimulation(0.016);
        this.scene.render();
        return {
          inZeroGShip: this.player.inZeroGShip,
          pos: { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z },
          jupiter: this.jupiterEgg.getHudSnapshot(),
        };
      },
      exitZeroGShip: () => {
        this.jupiterEgg.requestExitShip();
        return this.jupiterEgg.getHudSnapshot();
      },
      injectZeroGLook: (dmx: number, dmy: number, steps = 1) => {
        for (let i = 0; i < steps; i++) {
          this.player.injectZeroGInput(dmx, dmy);
          this.stepSimulation(0.016);
        }
        const q = this.camera.rotationQuaternion;
        const up = q ? Vector3.UpReadOnly.rotateByQuaternionToRef(q, new Vector3()) : Vector3.Up();
        const fwd = q ? new Vector3(0, 0, 1).rotateByQuaternionToRef(q, new Vector3()) : Vector3.Forward();
        return {
          inZeroGShip: this.player.inZeroGShip,
          camUpY: Number(up.y.toFixed(4)),
          camFwdY: Number(fwd.y.toFixed(4)),
          camFwdZ: Number(fwd.z.toFixed(4)),
        };
      },
      setThermalMode: (on: boolean, polarity?: 'whot' | 'bhot', forceFirstPerson = true) => {
        this.player.setThermalOptic(on, polarity, forceFirstPerson);
        this.syncThermalPostFX(this.player.isThermalActive());
        return {
          active: this.player.isThermalActive(),
          polarity: this.player.thermalPolarity,
          hasPostProcess: this.lastThermalState && this.masterFxAttached,
          hdrPopAttached: !this.lastThermalState && this.masterFxAttached,
          isFirstPerson: Boolean(this.player.currentVehicle?.isFirstPersonCam),
          vehicleType: this.player.currentVehicle?.type ?? null,
        };
      },
      getThermalState: () => ({
        active: this.player.isThermalActive(),
        polarity: this.player.thermalPolarity,
        hasPostProcess: this.lastThermalState && this.masterFxAttached,
        hdrPopAttached: !this.lastThermalState && this.masterFxAttached,
        isFirstPerson: Boolean(this.player.currentVehicle?.isFirstPersonCam),
        infantryThermalOn: this.player.infantryThermalOn,
        vehicleType: this.player.currentVehicle?.type ?? null,
        fpvActive: this.player.isFpvDroneActive,
      }),
      getHdrState: () => {
        const ip = this.pipeline
          ? this.pipeline.imageProcessing.imageProcessingConfiguration
          : this.scene.imageProcessingConfiguration;
        return {
          hdrPopAttached: !this.lastThermalState && this.masterFxAttached,
          flirAttached: this.lastThermalState && this.masterFxAttached,
          masterFxAttached: this.masterFxAttached,
          exposure: Number(ip.exposure.toFixed(3)),
          contrast: Number(ip.contrast.toFixed(3)),
          globalSaturation: ip.colorCurves ? ip.colorCurves.globalSaturation : 0,
          sunIntensity: Number(this.sunLight.intensity.toFixed(3)),
          hemiIntensity: Number(this.hemiLight.intensity.toFixed(3)),
        };
      },
      openNukeUI: () => {
        const v = this.player.currentVehicle;
        if (!v || v.type !== 'icbm_carrier') return { ok: false, reason: 'not_in_icbm_carrier' };
        this.openNuclearTargetingForVehicle(v);
        return { ok: this.hud.isNukeTargetingOpen(), islands: ACTIVE_MAP.islands.map((i) => i.id) };
      },
      launchNukeAtIsland: (islandId: IslandId) => {
        const v = this.player.currentVehicle;
        const isl = ACTIVE_MAP.islands.find((i) => i.id === islandId);
        if (!v || v.type !== 'icbm_carrier' || !isl) return { ok: false };
        const ok = this.vehicles.launchNuclearIcbmAtIsland(v, isl, 'player', this.player.stats.team, true);
        return { ok, islandId, telemetry: this.ballistics.getActiveNuclearIcbmTelemetry() };
      },
      getNukedIslands: () => ({
        nuked: Array.from(this.terrain.nukedIslandIds),
        telemetry: this.ballistics.getActiveNuclearIcbmTelemetry(),
        nukeUiOpen: this.hud.isNukeTargetingOpen(),
      }),
      teleportZeroGSuit: (x: number, y: number, z: number) => {
        if (!this.player.inZeroGShip) return { ok: false };
        this.player.zeroGSuitState.px = x;
        this.player.zeroGSuitState.py = y;
        this.player.zeroGSuitState.pz = z;
        this.player.zeroGSuitState.vx = 0;
        this.player.zeroGSuitState.vy = 0;
        this.player.zeroGSuitState.vz = 0;
        this.player.position.set(x, y - 1.5, z);
        this.stepSimulation(0.016);
        return { ok: true, hud: this.jupiterEgg.getHudSnapshot(), pos: { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z } };
      },
      killPlayerInSpaceStation: () => {
        // Kills player through the REAL hitTarget.onHit path while inside Odyssey 9 so death -> respawn is empirically verified!
        this.player.getHitTarget().onHit(99999, false, 'kei_1', 'KEI ENERGY BOLT', new Vector3(0, 0, -1));
        return {
          alive: this.player.alive,
          inZeroGShip: this.player.inZeroGShip,
          jupiterHud: this.jupiterEgg.getHudSnapshot(),
          hasCamQuat: Boolean((this.camera as { rotationQuaternion?: unknown }).rotationQuaternion),
        };
      },
      getPlayerRespawnDiagnostics: () => ({
        phase: this.phase,
        alive: this.player.alive,
        hp: this.player.hp,
        inZeroGShip: this.player.inZeroGShip,
        hasCamQuat: Boolean((this.camera as { rotationQuaternion?: unknown }).rotationQuaternion),
        camUpY: Number(this.camera.upVector.y.toFixed(3)),
        pos: {
          x: Number(this.player.position.x.toFixed(2)),
          y: Number(this.player.position.y.toFixed(2)),
          z: Number(this.player.position.z.toFixed(2)),
        },
        camPos: {
          x: Number(this.camera.position.x.toFixed(2)),
          y: Number(this.camera.position.y.toFixed(2)),
          z: Number(this.camera.position.z.toFixed(2)),
        },
        jupiterPhase: this.jupiterEgg.getHudSnapshot().phase,
        jupiterInShip: this.jupiterEgg.isInShipInterior(),
        jupiterVisible: this.jupiterEgg.getHudSnapshot().visible,
      }),
      getFpvSwarmState: () => {
        const t = this.ballistics.getPlayerFpvTelemetry();
        const camQ = this.camera.rotationQuaternion;
        const up = camQ ? Vector3.UpReadOnly.rotateByQuaternionToRef(camQ, new Vector3()) : this.camera.upVector;
        return {
          active: this.player.isFpvDroneActive,
          holdTimer: this.player.fpvHoldCamTimer,
          swarmRemaining: t ? t.swarmRemaining : 0,
          wingmenAlive: t ? t.wingmenAlive : 0,
          handoverSeq: t ? t.handoverSeq : 0,
          speedKmh: t ? Math.round(t.speedKmh) : 0,
          camUpY: Number(up.y.toFixed(4)),
          droneFwdY: t ? Number(t.forward.y.toFixed(4)) : 0,
          droneUpY: t ? Number(t.up.y.toFixed(4)) : 1,
          camPos: {
            x: Number(this.camera.position.x.toFixed(2)),
            y: Number(this.camera.position.y.toFixed(2)),
            z: Number(this.camera.position.z.toFixed(2)),
          },
        };
      },
      launchIcbmTest: (mirv = false) => {
        const v = this.player.currentVehicle;
        if (!v || v.type !== 'icbm_carrier') return { ok: false, reason: 'not_in_icbm_carrier' };
        const aimDir = new Vector3(Math.sin(v.yaw), 0.15, Math.cos(v.yaw)).normalize();
        const targetPt = new Vector3(v.position.x + Math.sin(v.yaw) * 260, this.terrain.getHeightAt(v.position.x + Math.sin(v.yaw) * 260, v.position.z + Math.cos(v.yaw) * 260), v.position.z + Math.cos(v.yaw) * 260);
        const fired = mirv
          ? this.vehicles.fireVehicleSecondary(v, 'player', this.player.stats.team, true, aimDir, targetPt)
          : this.vehicles.fireVehiclePrimary(v, 'player', this.player.stats.team, true, aimDir, targetPt);
        return { ok: fired, icbmCount: this.ballistics.getActiveCountByKind('icbm') };
      },
      renderOnly: () => {
        this.vfx?.flushPendingVolumetric();
        this.scene.render();
      },
    };
  }
}
