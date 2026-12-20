import { Camera, Matrix, Ray, Scene, Vector3, Viewport } from './babylon';
import { AISystem } from './AISystem';
import { AudioManager } from './AudioManager';
import { IMPACT_FEEDBACK_PROFILES, ImpactFeedbackTier } from './CombatInvariants';
import {
  ACTIVE_MAP,
  ARCHIPELAGO_BRIDGES,
  CLASSES,
  ClassId,
  CombatantStats,
  DeathRecapInfo,
  GADGET_DEFS,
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
  NAVAL_BERTHS,
  OBJECTIVES,
  PlayerLoadout,
  STARTING_TICKETS,
  Team,
  VehicleType,
  WEAPONS,
  getDefaultLoadout,
  isAirVehicle,
  isNavalVehicle,
} from './Config';
import { ConquestMode, ObjectiveState } from './ConquestMode';
import { DestructionSystem } from './DestructionSystem';
import { P2PStatusSnapshot } from './P2PManager';
import { PlayerController } from './PlayerController';
import { RemotePlayer } from './RemotePlayer';
import { TerrainSystem } from './TerrainSystem';
import { VehicleSystem } from './VehicleSystem';

export interface SpawnPointOption {
  id: string;
  label: string;
  shortTag: string;
  x: number;
  z: number;
  available: boolean;
  owner: Team | null;
}

const STANCE_SVG_PATHS: Record<'stand' | 'crouch' | 'swim' | 'chute', string> = {
  stand:
    '<circle cx="12" cy="4.2" r="2.2"/><path d="M9.5 8h5l1.2 6h-1.8l-.6-3.5-.3 9.5h-1.8l-.5-5.5-.5 5.5H8.4l-.3-9.5L7.5 14H5.7z"/>',
  crouch:
    '<circle cx="13" cy="7.2" r="2.1"/><path d="M9.5 10.6h5.5l1.5 3.4-1.7.9-1-2.2-2.2.8 3.2 2.8v3.7h-2v-2.7l-3.4-2.1-2.3 3.3-1.6-1.1 2.5-4.3z"/>',
  swim:
    '<circle cx="16.8" cy="8.2" r="2"/><path d="M6 12.2l5.6-2.4 3.4 2 2.8-1.1.8 1.6-4 1.8-2.8-1.4-4.8 1.5z"/><path d="M3 16.5q2.2-1.8 4.5 0t4.5 0 4.5 0 4.5 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  chute:
    '<path d="M4 10a8 8 0 0 1 16 0H4z"/><path d="M6 10l6 6m6-6l-6 6m0-6v6" stroke="currentColor" stroke-width="1.3" fill="none"/><circle cx="12" cy="17.5" r="1.5"/><path d="M10.5 19.5h3l.6 2.5h-4.2z"/>',
};

/**
 * Complete Battlefield UI / Frontend UX Controller:
 * Drives Loading, Live Main Menu, 2-Column War-Room Tactical Deploy Map & Loadout Customizer (Land, Air & Naval),
 * Combat HUD, Death Recap Killcam, Rotating Minimap, AABB-Deconflicted 3D World Markers,
 * Variable-Zoom Sniper, See-Through LMG & Javelin CLU Thermal Scopes, Stinger/Javelin Lock-On Brackets,
 * Optional Parachute/Freefall Telemetry, Tank Gunner Optic, Heli/Jet Avionics, Naval/Submarine Periscope & Depth Ladder HUD, Scoreboard, Pause & End-of-Round.
 */
export class HUDController {
  // Selected deployment & customizable loadout state (purely in-memory; zero persistent storage!)
  public selectedClass: ClassId = 'assault';
  public selectedSpawnId = 'HQ_US';
  public customLoadouts: Record<ClassId, PlayerLoadout> = {
    assault: getDefaultLoadout('assault'),
    engineer: getDefaultLoadout('engineer'),
    support: getDefaultLoadout('support'),
    recon: getDefaultLoadout('recon'),
  };

  // DOM References
  private loadingScreen = document.getElementById('loading-screen')!;
  private loadingBar = document.getElementById('loading-bar-fill')!;
  private loadingStatus = document.getElementById('loading-status')!;
  private loadingPct = document.getElementById('loading-pct')!;

  private mainMenu = document.getElementById('main-menu')!;
  private deployScreen = document.getElementById('deploy-screen')!;
  private combatHud = document.getElementById('combat-hud')!;
  private deathOverlay = document.getElementById('death-overlay')!;
  private scoreboardEl = document.getElementById('scoreboard')!;
  private pauseMenu = document.getElementById('pause-menu')!;
  private gameoverScreen = document.getElementById('gameover-screen')!;

  private worldMarkersEl = document.getElementById('world-markers')!;
  private sniperOpticReadoutEl = document.getElementById('sniper-optic-readout')!;
  private tankOpticEl = document.getElementById('tank-optic')!;
  private tank3pHudEl = document.getElementById('tank-3p-hud')!;
  private jeepHudEl = document.getElementById('jeep-hud')!;
  private heliHudEl = document.getElementById('heli-hud')!;
  private navalHudEl = document.getElementById('naval-hud')!;
  private fpvDroneHudEl = document.getElementById('fpv-drone-hud')!;

  private damageVig = document.getElementById('damage-vignette')!;
  private suppressVig = document.getElementById('suppression-vignette')!;
  private flashOverlay = document.getElementById('flash-overlay')!;
  private impactFrameOverlay = document.getElementById('impact-frame-overlay')!;

  private minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  private minimapCtx = this.minimapCanvas.getContext('2d')!;
  private deployRadarCanvas = document.getElementById('deploy-radar-overlay') as HTMLCanvasElement;
  private deployRadarCtx = this.deployRadarCanvas.getContext('2d')!;

  private hitmarkerEl = document.getElementById('hitmarker')!;
  private hitmarkerTimer = 0;
  private bannerTimer = 0;
  private bannerPriorityActive = false;
  private concussionFlash = 0;
  private impactFrameTimer = 0;
  private impactFrameDur = 0.06;
  private lastImpactOp = '0';
  public impactFrameCount = 0;
  private rwrAudioTimer = 0;
  private deathRecapActive = false;
  private compassTapeEl = document.getElementById('compass-tape')!;
  private compassDegEl = document.getElementById('compass-deg')!;

  // Pre-cached HUD DOM element map (ZERO per-frame document.getElementById / querySelector calls!)
  private el = {
    aimLockBanner: document.getElementById('aim-lock-banner')!,
    aimLockText: document.getElementById('aim-lock-text')!,
    centerBanner: document.getElementById('center-banner')!,
    cbKicker: document.getElementById('cb-kicker')!,
    cbTitle: document.getElementById('cb-title')!,
    dmgRing: document.getElementById('damage-indicator-ring')!,
    dmgWedges: [
      document.getElementById('dmg-wedge-0') as unknown as SVGGElement,
      document.getElementById('dmg-wedge-1') as unknown as SVGGElement,
      document.getElementById('dmg-wedge-2') as unknown as SVGGElement,
      document.getElementById('dmg-wedge-3') as unknown as SVGGElement,
    ],
    vehRwrAlert: document.getElementById('veh-rwr-alert')!,
    vehRwrText: document.getElementById('veh-rwr-text')!,
    hudTimer: document.getElementById('hud-timer')!,
    hudFps: document.getElementById('hud-fps')!,
    hudTicketsUs: document.getElementById('hud-tickets-us')!,
    hudTicketsRu: document.getElementById('hud-tickets-ru')!,
    hudBarUs: document.getElementById('hud-bar-us') as HTMLElement,
    hudBarRu: document.getElementById('hud-bar-ru') as HTMLElement,
    hudObjectives: document.getElementById('hud-objectives')!,
    capBanner: document.getElementById('capture-banner')!,
    capFlagId: document.getElementById('cap-flag-id')!,
    capFlagName: document.getElementById('cap-flag-name')!,
    capStatus: document.getElementById('cap-status-label')!,
    capFill: document.getElementById('cap-progress-fill') as HTMLElement,
    capUs: document.getElementById('cap-us-count')!,
    capRu: document.getElementById('cap-ru-count')!,
    hudSector: document.getElementById('hud-sector-name')!,
    hudClass: document.getElementById('hud-class-badge')!,
    minimapShell: document.querySelector('.minimap-shell') as HTMLElement | null,
    quickControls: document.querySelector('.quick-controls-strip') as HTMLElement | null,
    crosshair: document.getElementById('crosshair')!,
    scopeZoom: document.getElementById('scope-zoom')!,
    scopeRange: document.getElementById('scope-range')!,
    scopeBreath: document.getElementById('scope-breath-status')!,
    lockDiamond: document.getElementById('lock-diamond')!,
    lockDiamondLabel: document.getElementById('lock-diamond-label')!,
    missileLockHud: document.getElementById('missile-lock-hud')!,
    mlhWeapon: document.getElementById('mlh-weapon')!,
    mlhStatus: document.getElementById('mlh-status')!,
    mlhFill: document.getElementById('mlh-fill') as HTMLElement,
    airborneChuteBadge: document.getElementById('airborne-chute-badge')!,
    acbMode: document.getElementById('acb-mode')!,
    acbTelemetry: document.getElementById('acb-telemetry')!,
    acbHint: document.getElementById('acb-hint')!,
    loadoutGadgetLabel: document.getElementById('loadout-gadget-label')!,
    // Tank 1P Gunner Optic
    tankOpticTitle: document.getElementById('tank-optic-title')!,
    tankOpticMode: document.getElementById('tank-optic-mode')!,
    tankOpticZoom: document.getElementById('tank-optic-zoom')!,
    tankOpticRange: document.getElementById('tank-optic-range')!,
    tankOpticShellLbl: document.getElementById('tank-optic-shell-lbl')!,
    tankOpticCoaxLbl: document.getElementById('tank-optic-coax-lbl')!,
    tankOpticCtrlHint: document.getElementById('tank-optic-ctrl-hint')!,
    tankReloadFill: document.getElementById('tank-reload-fill') as HTMLElement,
    tankShellReady: document.getElementById('tank-shell-ready')!,
    tankOpticCoaxFill: document.getElementById('tank-optic-coax-fill') as HTMLElement,
    tankOpticCoaxStatus: document.getElementById('tank-optic-coax-status')!,
    tankOpticSpeed: document.getElementById('tank-optic-speed')!,
    tankOpticGear: document.getElementById('tank-optic-gear')!,
    tankOpticSmoke: document.getElementById('tank-optic-smoke')!,
    tankTurretSvg: document.getElementById('tank-turret-svg')!,
    // Tank 3P Commander HUD & Telemetry Strip
    tank3pReloadRing: document.getElementById('tank-3p-reload-ring') as unknown as SVGCircleElement,
    tank3pReticleStatus: document.getElementById('tank-3p-reticle-status')!,
    tank3pReticleCoax: document.getElementById('tank-3p-reticle-coax')!,
    tank3pLmbHint: document.getElementById('tank-3p-lmb-hint')!,
    tank3pRmbHint: document.getElementById('tank-3p-rmb-hint')!,
    tank3pShellLbl: document.getElementById('tank-3p-shell-lbl')!,
    tank3pCoaxLbl: document.getElementById('tank-3p-coax-lbl')!,
    tank3pCompass: document.getElementById('tank-3p-compass')!,
    tank3pTurretSvg: document.getElementById('tank-3p-turret-svg')!,
    tank3pDeg: document.getElementById('tank-3p-deg')!,
    tank3pSpeed: document.getElementById('tank-3p-speed')!,
    tank3pGear: document.getElementById('tank-3p-gear')!,
    tank3pSmoke: document.getElementById('tank-3p-smoke')!,
    tank3pWater: document.getElementById('tank-3p-water')!,
    tank3pShellStatus: document.getElementById('tank-3p-shell-status')!,
    tank3pReloadFill: document.getElementById('tank-3p-reload-fill') as HTMLElement,
    tank3pCoaxStatus: document.getElementById('tank-3p-coax-status')!,
    tank3pCoaxFill: document.getElementById('tank-3p-coax-fill') as HTMLElement,
    // Tactical Scout Humvee / GAZ Tigr HUD & Dash Cluster
    jeep1pBadge: document.getElementById('jeep-1p-badge')!,
    jeepReticleHeatFill: document.getElementById('jeep-reticle-heat-fill') as HTMLElement,
    jeepReticleHeatLabel: document.getElementById('jeep-reticle-heat-label')!,
    jeepDash: document.getElementById('jeep-dash')!,
    jeepTurretSvg: document.getElementById('jeep-turret-svg')!,
    jeepTurretDeg: document.getElementById('jeep-turret-deg')!,
    jeepSpeed: document.getElementById('jeep-speed')!,
    jeepGear: document.getElementById('jeep-gear')!,
    jeepSmokeStatus: document.getElementById('jeep-smoke-status')!,
    jeepBoostStatus: document.getElementById('jeep-boost-status')!,
    jeepBoostFill: document.getElementById('jeep-boost-fill') as HTMLElement,
    jeepHeatStatus: document.getElementById('jeep-heat-status')!,
    jeepHeatFill: document.getElementById('jeep-heat-fill') as HTMLElement,
    // Naval Fleet Command HUD & Helm Dash (Patrol Boat, Warship, Submarine)
    navalVesselTag: document.getElementById('naval-vessel-tag')!,
    navalReticleStatus: document.getElementById('naval-reticle-status')!,
    navalRangePill: document.getElementById('naval-range-pill')!,
    navalDepthPill: document.getElementById('naval-depth-pill')!,
    subDepthLadder: document.getElementById('sub-depth-ladder')!,
    subDepthCursor: document.getElementById('sub-depth-cursor') as HTMLElement,
    subDepthCursorVal: document.getElementById('sub-depth-cursor-val')!,
    subVlsZonePill: document.getElementById('sub-vls-zone-pill')!,
    navalCtrlBar: document.getElementById('naval-ctrl-bar')!,
    navalDash: document.getElementById('naval-dash')!,
    navalTurretSvg: document.getElementById('naval-turret-svg')!,
    navalAzTitle: document.getElementById('naval-az-title')!,
    navalTurretDeg: document.getElementById('naval-turret-deg')!,
    navalSpeed: document.getElementById('naval-speed')!,
    navalGear: document.getElementById('naval-gear')!,
    navalSmokeStatus: document.getElementById('naval-smoke-status')!,
    navalDepthBadge: document.getElementById('naval-depth-badge')!,
    navalPriLbl: document.getElementById('naval-pri-lbl')!,
    navalPriStatus: document.getElementById('naval-pri-status')!,
    navalPriFill: document.getElementById('naval-pri-fill') as HTMLElement,
    navalSecLbl: document.getElementById('naval-sec-lbl')!,
    navalSecStatus: document.getElementById('naval-sec-status')!,
    navalSecFill: document.getElementById('naval-sec-fill') as HTMLElement,
    // Direct-Steered FPV Drone Goggles OSD (UTG Style)
    fpvLinkTag: document.getElementById('fpv-link-tag')!,
    fpvHorizonLine: document.getElementById('fpv-horizon-line') as HTMLElement,
    fpvModePill: document.getElementById('fpv-mode-pill')!,
    fpvSpd: document.getElementById('fpv-spd')!,
    fpvAlt: document.getElementById('fpv-alt')!,
    fpvRng: document.getElementById('fpv-rng')!,
    fpvExtraLbl: document.getElementById('fpv-extra-lbl')!,
    fpvExtraVal: document.getElementById('fpv-extra-val')!,
    // Attack Helicopter & Fighter Jet Avionics HUD
    heliAirframeTag: document.getElementById('heli-airframe-tag')!,
    heliLowAltWarn: document.getElementById('heli-low-alt-warn')!,
    heliCollLabel: document.getElementById('heli-coll-label')!,
    heliCollFill: document.getElementById('heli-coll-fill') as HTMLElement,
    heliCollVal: document.getElementById('heli-coll-val')!,
    heliAlt: document.getElementById('heli-alt')!,
    heliVsi: document.getElementById('heli-vsi')!,
    heliSpd: document.getElementById('heli-spd')!,
    heliWpnSecondaryTag: document.getElementById('heli-wpn-secondary-tag')!,
    heliWpnPrimaryTag: document.getElementById('heli-wpn-primary-tag')!,
    heliRocketRack: document.getElementById('heli-rocket-rack') as HTMLElement,
    heliRocketPips: Array.from(document.querySelectorAll('#heli-rocket-rack .hydra-pip')) as HTMLElement[],
    heliRockets: document.getElementById('heli-rockets')!,
    heliCannonHeatFill: document.getElementById('heli-cannon-heat-fill') as HTMLElement,
    heliCannonHeatStatus: document.getElementById('heli-cannon-heat-status')!,
    heliCam: document.getElementById('heli-cam-badge')!,
    heliHover: document.getElementById('heli-hover-badge')!,
    heliFlare: document.getElementById('heli-flare-badge')!,
    heliHorizon: document.getElementById('heli-horizon-bar') as HTMLElement,
    heliCtrlBar: document.getElementById('heli-ctrl-bar')!,
    // Vitals & Loadout + Tactical Callouts
    airstrikeReadyBadge: document.getElementById('airstrike-ready-badge')!,
    c4ArmedBadge: document.getElementById('c4-armed-badge')!,
    c4ArmedText: document.getElementById('c4-armed-text')!,
    vehVitals: document.getElementById('vehicle-vitals-panel')!,
    vehExtraRow: document.getElementById('veh-extra-row')!,
    infVitals: document.getElementById('infantry-vitals-panel')!,
    vehName: document.getElementById('veh-hud-name')!,
    vehSeat: document.getElementById('veh-hud-seat')!,
    vehArmorFill: document.getElementById('veh-armor-fill') as HTMLElement,
    vehArmorVal: document.getElementById('veh-armor-val')!,
    vehAmmoPri: document.getElementById('veh-ammo-primary')!,
    vehCm: document.getElementById('veh-cm-status')!,
    weaponName: document.getElementById('hud-weapon-name')!,
    fireMode: document.getElementById('hud-fire-mode')!,
    hudReloadWrap: document.getElementById('hud-reload-wrap')!,
    hudReloadFill: document.getElementById('hud-reload-fill') as HTMLElement,
    hudReloadTime: document.getElementById('hud-reload-time')!,
    ammoMag: document.getElementById('hud-ammo-mag')!,
    ammoReserve: document.getElementById('hud-ammo-reserve')!,
    hudSlots: document.getElementById('hud-slots')!,
    slotGadgetItem: document.getElementById('slot-gadget-item')!,
    slot2Cd: document.getElementById('slot-2-cd') as HTMLElement,
    slot4Cd: document.getElementById('slot-4-cd') as HTMLElement,
    slot4Name: document.getElementById('slot-4-name')!,
    slotNames: [
      document.getElementById('slot-0-name')!,
      document.getElementById('slot-1-name')!,
      document.getElementById('slot-2-name')!,
      document.getElementById('slot-3-name')!,
    ],
    slotItems: [
      document.querySelector('#hud-slots .slot-item[data-slot="0"]') as HTMLElement,
      document.querySelector('#hud-slots .slot-item[data-slot="1"]') as HTMLElement,
      document.querySelector('#hud-slots .slot-item[data-slot="2"]') as HTMLElement,
    ],
    hudStanceWrap: document.getElementById('hud-stance-wrap')!,
    hudStanceSvg: document.getElementById('hud-stance-svg') as unknown as SVGSVGElement,
    healthVal: document.getElementById('hud-health-val')!,
    healthFill: document.getElementById('hud-health-fill') as HTMLElement,
    interactPrompt: document.getElementById('interact-prompt')!,
    interactKey: document.querySelector('#interact-prompt .key-cap') as HTMLElement,
    interactText: document.getElementById('interact-text')!,
    // Death Recap Killcam Overlay
    deathCard: document.getElementById('death-card')!,
    deathKicker: document.getElementById('death-kicker')!,
    deathHsBadge: document.getElementById('death-hs-badge')!,
    deathVehBadge: document.getElementById('death-veh-badge')!,
    deathKillerName: document.getElementById('death-killer-name')!,
    deathWeaponName: document.getElementById('death-weapon-name')!,
    deathDistance: document.getElementById('death-distance')!,
    deathHpCol: document.getElementById('death-hp-col')!,
    deathKillerHpVal: document.getElementById('death-killer-hp-val')!,
    deathKillerHpFill: document.getElementById('death-killer-hp-fill') as HTMLElement,
    deathCountdownLabel: document.getElementById('death-countdown-label')!,
    deathTimerFill: document.getElementById('death-timer-fill') as HTMLElement,
    // Deploy Screen & Direct Vehicle Staging
    deployTicketsUs: document.getElementById('deploy-tickets-us')!,
    deployTicketsRu: document.getElementById('deploy-tickets-ru')!,
    deploySelectedLabel: document.getElementById('deploy-selected-label')!,
    deploySpawnNodes: document.getElementById('deploy-spawn-nodes')!,
    vehBtnTank: document.getElementById('veh-btn-tank') as HTMLButtonElement,
    vehBtnJeep: document.getElementById('veh-btn-jeep') as HTMLButtonElement,
    vehBtnDrone: document.getElementById('veh-btn-drone') as HTMLButtonElement,
    vehBtnIcbm: document.getElementById('veh-btn-icbm') as HTMLButtonElement,
    vehBtnHeli: document.getElementById('veh-btn-heli') as HTMLButtonElement,
    vehBtnJet: document.getElementById('veh-btn-jet') as HTMLButtonElement,
    vehBtnBoat: document.getElementById('veh-btn-boat') as HTMLButtonElement,
    vehBtnShip: document.getElementById('veh-btn-ship') as HTMLButtonElement,
    vehBtnMothership: document.getElementById('veh-btn-mothership') as HTMLButtonElement,
    vehBtnSub: document.getElementById('veh-btn-sub') as HTMLButtonElement,
    vehCntTank: document.getElementById('veh-cnt-tank')!,
    vehCntJeep: document.getElementById('veh-cnt-jeep')!,
    vehCntDrone: document.getElementById('veh-cnt-drone')!,
    vehCntIcbm: document.getElementById('veh-cnt-icbm')!,
    vehCntHeli: document.getElementById('veh-cnt-heli')!,
    vehCntJet: document.getElementById('veh-cnt-jet')!,
    vehCntBoat: document.getElementById('veh-cnt-boat')!,
    vehCntShip: document.getElementById('veh-cnt-ship')!,
    vehCntMothership: document.getElementById('veh-cnt-mothership')!,
    vehCntSub: document.getElementById('veh-cnt-sub')!,
    // Universal LWIR FLIR Thermal Overlay, Zero-G EVA Visor & Jupiter Blackout Fade Veil
    flirOverlay: document.getElementById('vehicle-flir-overlay') as HTMLElement,
    flirVehicleTag: document.getElementById('flir-vehicle-tag')!,
    flirPolarityTag: document.getElementById('flir-polarity-tag')!,
    flirZoomTag: document.getElementById('flir-zoom-tag')!,
    spacesuitVisor: document.getElementById('spacesuit-visor') as HTMLElement,
    evaVelReadout: document.getElementById('eva-vel-readout')!,
    jupiterFadeOverlay: document.getElementById('jupiter-fade-overlay') as HTMLElement,
    // Strategic Tactical Nuclear Strike UI & Inbound Telemetry Banner
    nukeInboundBanner: document.getElementById('nuke-inbound-banner') as HTMLElement,
    nukeInboundText: document.getElementById('nuke-inbound-text')!,
    nukeInboundEta: document.getElementById('nuke-inbound-eta')!,
    nukeTargetingOverlay: document.getElementById('nuke-targeting-overlay') as HTMLElement,
    nukeMapCanvas: document.getElementById('nuke-map-canvas') as HTMLCanvasElement,
    nukeIslandList: document.getElementById('nuke-island-list') as HTMLElement,
    nukeSelName: document.getElementById('nuke-sel-name')!,
    nukeSelEffect: document.getElementById('nuke-sel-effect')!,
    nukeSelStatus: document.getElementById('nuke-sel-status')!,
    btnNukeLaunch: document.getElementById('btn-nuke-launch') as HTMLButtonElement,
    btnNukeAbort: document.getElementById('btn-nuke-abort') as HTMLButtonElement,
    btnNukeClose: document.getElementById('btn-nuke-close') as HTMLButtonElement,
    // Scoreboard & Pause Context
    sbFooterHint: document.getElementById('sb-footer-hint')!,
    btnSbClose: document.getElementById('btn-sb-close')!,
    btnResume: document.getElementById('btn-resume')!,
    btnRedeploy: document.getElementById('btn-redeploy')!,
    pauseEyebrow: document.querySelector('.pause-eyebrow') as HTMLElement,
    scoreFeed: document.getElementById('score-feed')!,
    killFeed: document.getElementById('kill-feed')!,
    // 1v1 P2P Duel Top Bar & Lobby Modal
    conquestBar: document.querySelector('.conquest-bar') as HTMLElement,
    duelTopBar: document.getElementById('duel-top-bar')!,
    duelYouTag: document.getElementById('duel-you-tag')!,
    duelYouScore: document.getElementById('duel-you-score')!,
    duelGoalLabel: document.getElementById('duel-goal-label')!,
    duelLinkLabel: document.getElementById('duel-link-label')!,
    duelRivalScore: document.getElementById('duel-rival-score')!,
    duelRivalTag: document.getElementById('duel-rival-tag')!,
    p2pLobbyModal: document.getElementById('p2p-lobby-modal')!,
    p2pStatusStrip: document.getElementById('p2p-status-strip')!,
    p2pStatusText: document.getElementById('p2p-status-text')!,
    p2pMapSelect: document.getElementById('p2p-map-select') as HTMLSelectElement,
    p2pHostCodeBox: document.getElementById('p2p-host-code-box')!,
    p2pRoomCodeDisplay: document.getElementById('p2p-room-code-display')!,
    p2pJoinInput: document.getElementById('p2p-join-input') as HTMLInputElement,
    p2pGuestSummary: document.getElementById('p2p-guest-summary')!,
    p2pGuestMap: document.getElementById('p2p-guest-map')!,
    p2pGuestKills: document.getElementById('p2p-guest-kills')!,
    p2pOfferOut: document.getElementById('p2p-offer-out') as HTMLTextAreaElement,
    p2pAnswerIn: document.getElementById('p2p-answer-in') as HTMLTextAreaElement,
    p2pOfferIn: document.getElementById('p2p-offer-in') as HTMLTextAreaElement,
    p2pAnswerOut: document.getElementById('p2p-answer-out') as HTMLTextAreaElement,
    btnP2pDisconnect: document.getElementById('btn-p2p-disconnect') as HTMLButtonElement,
    btnP2pStart: document.getElementById('btn-p2p-start') as HTMLButtonElement,
    p2pStartLabel: document.getElementById('p2p-start-label')!,
  };

  private lastAirCtrlMode = '';
  private lastNavalCtrlMode = '';
  private lastTankLmbCal = '';
  private lastAirMaxRockets = -1;
  private lastChuteHintMode = '';
  private lastMlhLockW = '';
  private lastReloadW = '';
  private lastStanceKey = '';
  private lastSubCursorTop = '';
  private lastSlot2CdH = '';
  private lastSlot4CdH = '';
  private lastFlashOp = '';
  private lastWedgeOp = ['0', '0', '0', '0'];
  private lastWedgeTf = ['', '', '', ''];

  // Dirty-checking helpers for textContent, class toggles & CSSOM writes (ZERO redundant mutations at 120-240 FPS!)
  private textCache = new WeakMap<HTMLElement, string>();
  private toggleCache = new WeakMap<Element, Map<string, boolean>>();
  private classCache = new WeakMap<HTMLElement, string>();

  private clearDomCaches(): void {
    this.textCache = new WeakMap();
    this.toggleCache = new WeakMap();
    this.classCache = new WeakMap();
  }

  private setText(node: HTMLElement, text: string): void {
    if (this.textCache.get(node) === text) return;
    this.textCache.set(node, text);
    if (node.textContent !== text) node.textContent = text;
  }

  private setToggle(node: Element, cls: string, on: boolean): void {
    let map = this.toggleCache.get(node);
    if (!map) {
      map = new Map<string, boolean>();
      this.toggleCache.set(node, map);
    } else if (map.get(cls) === on) {
      return;
    }
    map.set(cls, on);
    node.classList.toggle(cls, on);
  }

  private setClass(node: HTMLElement, cls: string): void {
    if (this.classCache.get(node) === cls) return;
    this.classCache.set(node, cls);
    this.toggleCache.delete(node);
    if (node.className !== cls) node.className = cls;
  }

  private lastDmgVigOp = '';
  private lastSupVigOp = '';
  private lastCompassTx = '';
  private lastBarUsW = '';
  private lastBarRuW = '';
  private lastCapFillW = '';
  private lastCapFillBg = '';
  private lastSpreadPx = -1;
  private lastCrosshairOp = '';
  private lastVehArmorW = '';
  private lastVehArmorPct = 100;
  private lastHealthW = '';
  private lastHealthHp = 100;
  private lastTankReloadW = '';
  private lastTankOpticCoaxW = '';
  private lastTankTurretTf = '';
  private lastTank3pRingOff = '';
  private lastTank3pReloadW = '';
  private lastTank3pCoaxW = '';
  private lastTank3pTurretTf = '';
  private lastJeepTurretTf = '';
  private lastJeepBoostW = '';
  private lastJeepHeatW = '';
  private lastNavalTurretTf = '';
  private lastNavalPriW = '';
  private lastNavalSecW = '';
  private lastFpvHorizonTf = '';
  private lastHeliHorizonTf = '';
  private lastHeliCollH = '';
  private lastHeliCollB = '';
  private lastHeliCannonHeatW = '';
  private lastHeliRocketsCount = -1;
  private lastLockDiamondTf = '';
  private hitmarkerPopAlt = false;
  private feedTimers = new Set<number>();

  // Pooled 3D world marker elements for zero DOM thrashing (JS-cached CSSOM state avoids Chromium normalization mismatches!)
  private flagMarkers = new Map<string, HTMLDivElement>();
  private spotMarkers: HTMLDivElement[] = [];
  private friendlyMarkers: HTMLDivElement[] = [];
  private vehicleMarkers: HTMLDivElement[] = [];
  private rivalMarker: HTMLDivElement | null = null;
  private losCache = new Map<string, { ok: boolean; exp: number }>();
  private losSimTimeSec = 0;
  private lastLosCamPos = new Vector3(1e9, 1e9, 1e9);
  private lastJupBarW = '';
  private static readonly COMPARE_DIST_ASC = (a: { dist: number }, b: { dist: number }) => a.dist - b.dist;
  private markerPosCache = new WeakMap<HTMLElement, { x: number; y: number }>();
  private markerStyleCache = new WeakMap<
    HTMLElement,
    {
      disp: string;
      op: string;
      z: string;
      tf: string;
      sk: string;
      vid: string;
      vdist: number;
      rTag?: HTMLSpanElement;
      rFill?: HTMLDivElement;
    }
  >();
  private topoCanvas: HTMLCanvasElement | null = null;
  private rangefinderTimer = 0;
  private minimapTimer = 0;
  private deployTimer = 0;
  private cachedScopeRange = '250m';
  private cachedTankRange = '---M';
  private cachedNavalRange = '---M';

  // Resize-cached CSS viewport size -> ZERO per-frame canvas.clientWidth forced synchronous DOM layout reflows!
  private viewportW = window.innerWidth || 1280;
  private viewportH = window.innerHeight || 720;
  private readonly tmpRay = new Ray(Vector3.Zero(), Vector3.Forward(), 1);
  private readonly tmpViewport = new Viewport(0, 0, 1280, 720);

  private callbacks: {
    onEnterDeploy: () => void;
    onDeployNow: (classId: ClassId, spawnId: string, loadout: PlayerLoadout) => void;
    onOpenSettingsFromDeploy: () => void;
    onDeathDeployNow: () => void;
    onToggleGameOverScoreboard: (show: boolean) => void;
    onResume: () => void;
    onRedeploy: () => void;
    onReturnMenu: () => void;
    onPlayAgain: () => void;
    onSettingsChanged: () => void;
    onSelectMap?: (mapId: MapId) => void;
    onOpenP2PLobby?: () => void;
    onCloseP2PLobby?: () => void;
    onP2PHostCreate?: () => void;
    onP2PJoin?: (code: string) => void;
    onP2PMapChange?: (mapId: MapId) => void;
    onP2PKillLimitChange?: (kills: number) => void;
    onP2PGenerateOffer?: () => Promise<string>;
    onP2PGenerateAnswer?: (offerCode: string) => Promise<string>;
    onP2PApplyAnswer?: (answerCode: string) => Promise<void>;
    onP2PDisconnect?: () => void;
    onP2PStartDuel?: () => void;
  };

  constructor(
    _scene: Scene,
    private settings: GameSettings,
    callbacks: HUDController['callbacks']
  ) {
    this.callbacks = callbacks;
    const syncViewport = () => {
      this.viewportW = window.innerWidth || 1280;
      this.viewportH = window.innerHeight || 720;
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    this.initCompassTape();
    this.buildClassCards();
    this.bindUIEvents();
    this.syncMapLabels();
  }

  private initCompassTape(): void {
    const marks = [
      'N', '15', '30', 'NE', '60', '75', 'E', '105', '120', 'SE', '150', '165',
      'S', '195', '210', 'SW', '240', '255', 'W', '285', '300', 'NW', '330', '345',
    ];
    const cardinals = new Set(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
    const seq = [...marks, ...marks, ...marks];
    this.compassTapeEl.innerHTML = seq
      .map((m) => `<span class="compass-tick ${cardinals.has(m) ? 'cardinal' : ''}">${m}</span>`)
      .join('');
  }

  /** Invalidates cached tactical topo canvas when switching to another map! */
  public invalidateTopoCanvas(): void {
    this.topoCanvas = null;
    this.deployTimer = 0;
    this.minimapTimer = 0;
    this.losCache.clear();
    this.lastLosCamPos.set(1e9, 1e9, 1e9);
  }

  /** Updates all UI map names, live badges, scoreboard/pause titles & active map card states! */
  public syncMapLabels(gameMode: GameMode = 'conquest', duelKillLimit = 5): void {
    const m = ACTIVE_MAP;
    const modeTag = gameMode === 'duel_1v1' ? `1V1 P2P DUEL • FIRST TO ${duelKillLimit} KILLS` : 'CONQUEST LARGE • 1760M';
    const deployMapName = document.querySelector('.deploy-map-name') as HTMLElement | null;
    if (deployMapName) deployMapName.textContent = m.name;
    const deployMode = document.querySelector('.deploy-mode') as HTMLElement | null;
    if (deployMode) deployMode.textContent = modeTag;
    const sbMap = document.querySelector('.sb-map') as HTMLElement | null;
    if (sbMap) sbMap.textContent = m.name;
    const pauseTitle = document.querySelector('#pause-menu h2') as HTMLElement | null;
    if (pauseTitle) pauseTitle.textContent = `${m.name} // ${gameMode === 'duel_1v1' ? '1V1 DUEL' : 'CONQUEST'}`;
    const goKicker = document.getElementById('go-kicker');
    if (goKicker) goKicker.textContent = `ROUND CONCLUDED // ${m.name}`;
    const liveMap = document.getElementById('menu-live-map-name');
    if (liveMap) liveMap.textContent = m.name;
    document.querySelectorAll('.menu-map-card').forEach((card) => {
      const id = (card as HTMLElement).dataset.mapId;
      card.classList.toggle('active', id === m.id);
    });
    const lobbyMapSel = document.getElementById('p2p-map-select') as HTMLSelectElement | null;
    if (lobbyMapSel && lobbyMapSel.value !== m.id) {
      lobbyMapSel.value = m.id;
    }
  }

  /** Pre-renders a crisp cached 1760m bathymetric + multi-island topographic + bridge tactical map styled for the active biome! */
  private ensureTopoCanvas(terrain: TerrainSystem): HTMLCanvasElement {
    if (this.topoCanvas) return this.topoCanvas;
    const S = 512;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(S, S);

    // Read pre-baked road channel straight from TerrainSystem's CPU Uint8Array (0 GPU readbacks, <5ms vs 1,192ms!)
    const roadData = terrain.getRoadMaskData();
    const sW = 512;
    const sH = 512;
    const atmo = ACTIVE_MAP.atmosphere;
    const seaDeep = atmo.topoSeaDeep;
    const seaMid = atmo.topoSeaMid;
    const seaShal = atmo.topoSeaShallow;
    const landLo = atmo.topoLandLow;
    const landMd = atmo.topoLandMid;
    const landHi = atmo.topoLandHigh;
    const isArctic = ACTIVE_MAP.biome === 'arctic';

    for (let py = 0; py < S; py++) {
      const wz = (1 - py / (S - 1) - 0.5) * MAP_SIZE;
      const sy = Math.min(sH - 1, Math.round((py / (S - 1)) * (sH - 1)));
      for (let px = 0; px < S; px++) {
        const wx = (px / (S - 1) - 0.5) * MAP_SIZE;
        const h = terrain.getGroundHeightOnly(wx, wz);
        const sx = Math.min(sW - 1, Math.round((px / (S - 1)) * (sW - 1)));
        const road = roadData[sy * sW + sx] / 255;
        const idx = (py * S + px) * 4;

        let r: number;
        let g: number;
        let b: number;

        if (h < -5.5) {
          const depthT = Math.min(1, (-h - 5.5) / 16);
          r = seaMid[0] + (seaDeep[0] - seaMid[0]) * depthT;
          g = seaMid[1] + (seaDeep[1] - seaMid[1]) * depthT;
          b = seaMid[2] + (seaDeep[2] - seaMid[2]) * depthT;
        } else if (h < 0.0) {
          const shoalT = (h + 5.5) / 5.5;
          r = seaMid[0] + (seaShal[0] - seaMid[0]) * shoalT;
          g = seaMid[1] + (seaShal[1] - seaMid[1]) * shoalT;
          b = seaMid[2] + (seaShal[2] - seaMid[2]) * shoalT;
        } else if (h < 1.8) {
          r = landLo[0] * 0.92;
          g = landLo[1] * 0.92;
          b = landLo[2] * 0.92;
        } else {
          const elev = Math.max(0, Math.min(1, h / 22));
          if (elev < 0.5) {
            const t = elev * 2;
            r = landLo[0] + (landMd[0] - landLo[0]) * t;
            g = landLo[1] + (landMd[1] - landLo[1]) * t;
            b = landLo[2] + (landMd[2] - landLo[2]) * t;
          } else {
            const t = (elev - 0.5) * 2;
            r = landMd[0] + (landHi[0] - landMd[0]) * t;
            g = landMd[1] + (landHi[1] - landMd[1]) * t;
            b = landMd[2] + (landHi[2] - landMd[2]) * t;
          }
          const contour = Math.abs((h % 3.5) - 1.75);
          if (contour < 0.14) {
            const delta = isArctic ? -22 : 16;
            r += delta; g += delta; b += delta;
          }
          if (road > 0.35) {
            const roadCol = isArctic ? 74 : 112;
            r = r * 0.35 + roadCol * 0.65;
            g = g * 0.35 + (roadCol + 4) * 0.65;
            b = b * 0.35 + (roadCol + 10) * 0.65;
          }
        }
        img.data[idx] = Math.min(255, Math.max(0, r));
        img.data[idx + 1] = Math.min(255, Math.max(0, g));
        img.data[idx + 2] = Math.min(255, Math.max(0, b));
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    const toPx = (wx: number, wz: number): [number, number] => [
      ((wx + MAP_HALF) / MAP_SIZE) * S,
      (1 - (wz + MAP_HALF) / MAP_SIZE) * S,
    ];
    const pxPerM = S / MAP_SIZE;

    // Draw ALL connected intact high-clearance Archipelago Bridges accurately (skip collapsed spans!)
    for (const br of ARCHIPELAGO_BRIDGES) {
      if (terrain.nukedIslandIds.has(br.from) || terrain.nukedIslandIds.has(br.to)) continue;
      const [bx, by] = toPx(br.cx, br.cz);
      const lenPx = br.halfSpan * 2 * pxPerM;
      const wPx = Math.max(5.5, br.deckWidth * pxPerM);
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(br.rotY);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-lenPx * 0.5 - 1, -wPx * 0.5 - 1, lenPx + 2, wPx + 2);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(-lenPx * 0.5, -wPx * 0.5, lenPx, wPx);
      ctx.restore();
    }

    // Draw US & RU Naval Base harbor piers (only if their base island still exists)
    for (const team of ['US', 'RU'] as const) {
      const baseIsl = team === 'US' ? 'US_HQ' : 'RU_HQ';
      if (terrain.nukedIslandIds.has(baseIsl)) continue;
      const pier = NAVAL_BERTHS[team].pier;
      const [px, py] = toPx(pier.x, pier.z);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(pier.rotY);
      ctx.fillStyle = team === 'US' ? '#38bdf8' : '#fb7185';
      ctx.fillRect(-20 * pxPerM, -4.5 * pxPerM, 40 * pxPerM, 9 * pxPerM);
      ctx.restore();
    }

    // Draw Airfield D 112m runway strip if Island D has not been obliterated
    if (!terrain.nukedIslandIds.has('D')) {
      const [dx, dy] = toPx(OBJECTIVES[3].x + 12, OBJECTIVES[3].z - 4);
      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(ACTIVE_MAP.dAirfieldRot);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(-9 * pxPerM, -56 * pxPerM, 18 * pxPerM, 112 * pxPerM);
      ctx.restore();
    }

    // Draw dark flooded blast calderas & crimson radiation rings over permanently obliterated islands!
    if (terrain.nukedIslandIds.size > 0) {
      for (const isl of ACTIVE_MAP.islands) {
        if (!terrain.nukedIslandIds.has(isl.id)) continue;
        const [ix, iy] = toPx(isl.x, isl.z);
        const rxPx = Math.max(12, isl.rx * pxPerM * 1.05);
        const rzPx = Math.max(12, isl.rz * pxPerM * 1.05);
        ctx.save();
        ctx.translate(ix, iy);
        ctx.rotate(isl.rot);
        ctx.fillStyle = 'rgba(18, 6, 8, 0.52)';
        ctx.beginPath();
        ctx.ellipse(0, 0, rxPx, rzPx, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.82)';
        ctx.lineWidth = 2.2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.ellipse(0, 0, rxPx * 1.08, rzPx * 1.08, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    const ruAf = ACTIVE_MAP.ruAirfield;
    const [rx, ry] = toPx(ruAf.x, ruAf.z);
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(ruAf.rotY);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(-7.5 * pxPerM, -48 * pxPerM, 15 * pxPerM, 96 * pxPerM);
    ctx.restore();

    this.topoCanvas = c;
    return c;
  }

  public getSelectedLoadout(classId: ClassId = this.selectedClass): PlayerLoadout {
    return { ...this.customLoadouts[classId] };
  }

  public setClassLoadout(classId: ClassId, loadout: PlayerLoadout): void {
    this.customLoadouts[classId] = { ...loadout };
    this.buildClassCards();
    this.syncLoadoutBarUI();
  }

  private buildClassCards(): void {
    const container = document.getElementById('deploy-class-cards')!;
    container.innerHTML = '';

    (Object.keys(CLASSES) as ClassId[]).forEach((cid) => {
      const c = CLASSES[cid];
      const lo = this.customLoadouts[cid];
      const w = WEAPONS[lo.primaryWeaponId] ?? WEAPONS[c.primaryWeaponId];
      const lDef = lo.launcherWeaponId ? WEAPONS[lo.launcherWeaponId] : null;
      const gDef = GADGET_DEFS[lo.gadgetId] ?? c.gadget;
      const kitLine = lDef
        ? `${lDef.shortName} • ${gDef.shortName} • ${c.grenades}x FRAG`
        : `${gDef.name} • ${c.grenades}x FRAG`;
      const btn = document.createElement('button');
      btn.className = `class-card ${cid === this.selectedClass ? 'selected' : ''}`;
      btn.dataset.classId = cid;
      btn.innerHTML = `
        <div class="cc-head">
          <span class="cc-name">${c.name}</span>
          <span class="cc-role">${c.role}</span>
        </div>
        <div class="cc-weapon">${w.name}</div>
        <div class="cc-gadget">${kitLine}</div>
        <div class="cc-bars">
          <div class="cc-bar-row"><span>DMG</span><div class="cc-bar-track"><div class="cc-bar-fill" style="width:${w.statBars.dmg}%"></div></div></div>
          <div class="cc-bar-row"><span>RPM</span><div class="cc-bar-track"><div class="cc-bar-fill" style="width:${w.statBars.rpm}%"></div></div></div>
          <div class="cc-bar-row"><span>RNG</span><div class="cc-bar-track"><div class="cc-bar-fill" style="width:${w.statBars.rng}%"></div></div></div>
        </div>
      `;
      btn.addEventListener('click', () => {
        this.selectClass(cid);
      });
      container.appendChild(btn);
    });
    this.refreshLoadoutSummary();
    this.syncLoadoutBarUI();
  }

  public selectClass(cid: ClassId): void {
    this.selectedClass = cid;
    document.querySelectorAll('.class-card').forEach((el) => {
      el.classList.toggle('selected', (el as HTMLElement).dataset.classId === cid);
    });
    this.refreshLoadoutSummary();
    this.syncLoadoutBarUI();
  }

  private syncLoadoutBarUI(): void {
    const lo = this.customLoadouts[this.selectedClass];
    document.querySelectorAll('#loadout-primary-opts .dlb-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.primary === lo.primaryWeaponId);
    });
    const activeL = lo.launcherWeaponId ?? 'none';
    document.querySelectorAll('#loadout-launcher-opts .dlb-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.launcher === activeL);
    });
    document.querySelectorAll('#loadout-gadget-opts .dlb-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.gadget === lo.gadgetId);
    });
    this.setText(this.el.loadoutGadgetLabel, lo.launcherWeaponId ? 'GADGET [4]' : 'GADGET [3]');
  }

  private refreshLoadoutSummary(): void {
    const c = CLASSES[this.selectedClass];
    const lo = this.customLoadouts[this.selectedClass];
    const pri = WEAPONS[lo.primaryWeaponId] ?? WEAPONS[c.primaryWeaponId];
    const lDef = lo.launcherWeaponId ? WEAPONS[lo.launcherWeaponId] : null;
    const gDef = GADGET_DEFS[lo.gadgetId] ?? c.gadget;
    const el = document.getElementById('deploy-loadout-summary')!;
    const launcherPart = lDef ? ` + <strong>${lDef.shortName}</strong>` : '';
    el.innerHTML = `<strong>${c.name}</strong> — ${pri.name}${launcherPart} • ${gDef.name}.`;
  }

  private bindUIEvents(): void {
    document.getElementById('btn-enter-battle')!.addEventListener('click', () => this.callbacks.onEnterDeploy());
    document.getElementById('btn-deploy-now')!.addEventListener('click', () =>
      this.callbacks.onDeployNow(this.selectedClass, this.selectedSpawnId, this.getSelectedLoadout())
    );
    document.getElementById('btn-deploy-settings')!.addEventListener('click', () =>
      this.callbacks.onOpenSettingsFromDeploy()
    );
    document.getElementById('btn-deploy-menu')!.addEventListener('click', () => this.callbacks.onReturnMenu());
    document.getElementById('btn-death-deploy')!.addEventListener('click', () => this.callbacks.onDeathDeployNow());
    document.getElementById('btn-resume')!.addEventListener('click', () => this.callbacks.onResume());
    document.getElementById('btn-redeploy')!.addEventListener('click', () => this.callbacks.onRedeploy());
    document.getElementById('btn-back-menu')!.addEventListener('click', () => this.callbacks.onReturnMenu());
    document.getElementById('btn-play-again')!.addEventListener('click', () => this.callbacks.onPlayAgain());
    document.getElementById('btn-go-scoreboard')!.addEventListener('click', () =>
      this.callbacks.onToggleGameOverScoreboard(true)
    );
    document.getElementById('btn-go-menu')!.addEventListener('click', () => this.callbacks.onReturnMenu());
    document.getElementById('btn-sb-close')!.addEventListener('click', () =>
      this.callbacks.onToggleGameOverScoreboard(false)
    );

    // Main Menu 3-Map Selector cards & 1v1 P2P Duel Mode button
    document.querySelectorAll('.menu-map-card').forEach((card) => {
      card.addEventListener('click', () => {
        const id = (card as HTMLElement).dataset.mapId as MapId | undefined;
        if (id && MAPS[id]) {
          this.callbacks.onSelectMap?.(id);
        }
      });
    });
    const btnEnterP2p = document.getElementById('btn-enter-p2p');
    if (btnEnterP2p) {
      btnEnterP2p.addEventListener('click', () => this.callbacks.onOpenP2PLobby?.());
    }

    // 1v1 WebRTC P2P Lobby Modal Controls (6-Char Room Code + Serverless Direct BF1/BF2 Code)
    const copyWithFeedback = (btn: HTMLButtonElement | null, text: string) => {
      if (!text) return;
      const orig = btn?.textContent ?? '';
      const flash = (label: string) => {
        if (btn) {
          btn.textContent = label;
          const tid = window.setTimeout(() => {
            this.feedTimers.delete(tid);
            if (btn.textContent === label) btn.textContent = orig;
          }, 1200);
          this.feedTimers.add(tid);
        }
      };
      const execFallback = (): boolean => {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          ta.style.pointerEvents = 'none';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(ta);
          return ok;
        } catch {
          return false;
        }
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => flash('COPIED!'))
          .catch(() => {
            flash(execFallback() ? 'COPIED!' : 'SELECT & COPY');
          });
      } else {
        flash(execFallback() ? 'COPIED!' : 'SELECT & COPY');
      }
    };

    document.getElementById('btn-p2p-close')?.addEventListener('click', () => this.callbacks.onCloseP2PLobby?.());
    document.querySelectorAll('.p2p-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const key = (tab as HTMLElement).dataset.p2ptab;
        document.querySelectorAll('.p2p-tab').forEach((t) => t.classList.toggle('active', t === tab));
        document.getElementById('p2p-pane-room')?.classList.toggle('hidden', key !== 'room');
        document.getElementById('p2p-pane-direct')?.classList.toggle('hidden', key !== 'direct');
      });
    });

    this.el.p2pMapSelect?.addEventListener('change', () => {
      const id = this.el.p2pMapSelect.value as MapId;
      if (MAPS[id]) this.callbacks.onP2PMapChange?.(id);
    });
    document.querySelectorAll('#p2p-kills-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kills = parseInt((btn as HTMLElement).dataset.kills || '5', 10);
        document.querySelectorAll('#p2p-kills-group button').forEach((b) => b.classList.toggle('active', b === btn));
        this.callbacks.onP2PKillLimitChange?.(kills);
      });
    });

    document.getElementById('btn-p2p-create')?.addEventListener('click', () => this.callbacks.onP2PHostCreate?.());
    document.getElementById('btn-p2p-copy-code')?.addEventListener('click', (ev) => {
      copyWithFeedback(ev.currentTarget as HTMLButtonElement, this.el.p2pRoomCodeDisplay.textContent?.trim() || '');
    });
    const submitJoin = () => {
      const code = this.el.p2pJoinInput.value.trim();
      this.callbacks.onP2PJoin?.(code);
    };
    document.getElementById('btn-p2p-join')?.addEventListener('click', submitJoin);
    this.el.p2pJoinInput?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        submitJoin();
      }
    });

    document.getElementById('btn-p2p-gen-offer')?.addEventListener('click', async () => {
      if (!this.callbacks.onP2PGenerateOffer) return;
      try {
        const code = await this.callbacks.onP2PGenerateOffer();
        this.el.p2pOfferOut.value = code;
      } catch (err) {
        this.setP2PError(err instanceof Error ? err.message : 'Failed to generate offer code.');
      }
    });
    document.getElementById('btn-p2p-copy-offer')?.addEventListener('click', (ev) => {
      copyWithFeedback(ev.currentTarget as HTMLButtonElement, this.el.p2pOfferOut.value.trim());
    });
    document.getElementById('btn-p2p-gen-answer')?.addEventListener('click', async () => {
      if (!this.callbacks.onP2PGenerateAnswer) return;
      const offer = this.el.p2pOfferIn.value.trim();
      if (!offer) {
        this.setP2PError('PASTE THE HOST BF1-... OFFER CODE FIRST');
        return;
      }
      try {
        const ans = await this.callbacks.onP2PGenerateAnswer(offer);
        this.el.p2pAnswerOut.value = ans;
      } catch (err) {
        this.setP2PError(err instanceof Error ? err.message : 'Invalid BF1 offer code.');
      }
    });
    document.getElementById('btn-p2p-copy-answer')?.addEventListener('click', (ev) => {
      copyWithFeedback(ev.currentTarget as HTMLButtonElement, this.el.p2pAnswerOut.value.trim());
    });
    document.getElementById('btn-p2p-apply-answer')?.addEventListener('click', async () => {
      if (!this.callbacks.onP2PApplyAnswer) return;
      const ans = this.el.p2pAnswerIn.value.trim();
      if (!ans) {
        this.setP2PError('PASTE THE GUEST BF2-... ANSWER CODE FIRST');
        return;
      }
      try {
        await this.callbacks.onP2PApplyAnswer(ans);
      } catch (err) {
        this.setP2PError(err instanceof Error ? err.message : 'Invalid BF2 answer code.');
      }
    });
    this.el.btnP2pDisconnect?.addEventListener('click', () => {
      this.el.p2pJoinInput.value = '';
      this.el.p2pOfferOut.value = '';
      this.el.p2pOfferIn.value = '';
      this.el.p2pAnswerOut.value = '';
      this.el.p2pAnswerIn.value = '';
      this.callbacks.onP2PDisconnect?.();
    });
    this.el.btnP2pStart?.addEventListener('click', () => this.callbacks.onP2PStartDuel?.());

    // Pause Modal Tabs (Settings vs Controls Reference)
    document.querySelectorAll('.pause-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const key = (tab as HTMLElement).dataset.ptab;
        document.querySelectorAll('.pause-tab').forEach((t) => t.classList.toggle('active', t === tab));
        document.getElementById('pause-tab-settings')!.classList.toggle('hidden', key !== 'settings');
        document.getElementById('pause-tab-controls')!.classList.toggle('hidden', key !== 'controls');
      });
    });

    // Pause Controls Sub-Tabs (Infantry / Armor / Aircraft / Naval)
    document.querySelectorAll('.ctrl-subtab').forEach((sub) => {
      sub.addEventListener('click', () => {
        const key = (sub as HTMLElement).dataset.ctab;
        document.querySelectorAll('.ctrl-subtab').forEach((s) => s.classList.toggle('active', s === sub));
        document.querySelectorAll('.ctrl-ref-pane').forEach((p) => {
          p.classList.toggle('hidden', (p as HTMLElement).dataset.cpane !== key);
        });
      });
    });

    // Interactive Deploy Screen Loadout Customizer (Primary, Launcher [RPG-7/Bazooka/Stinger/Javelin], Gadget)
    document.querySelectorAll('#loadout-primary-opts .dlb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const wid = (btn as HTMLElement).dataset.primary;
        if (wid && WEAPONS[wid]) {
          this.customLoadouts[this.selectedClass].primaryWeaponId = wid;
          this.buildClassCards();
        }
      });
    });
    document.querySelectorAll('#loadout-launcher-opts .dlb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lid = (btn as HTMLElement).dataset.launcher;
        this.customLoadouts[this.selectedClass].launcherWeaponId = !lid || lid === 'none' ? null : lid;
        this.buildClassCards();
      });
    });
    document.querySelectorAll('#loadout-gadget-opts .dlb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gid = (btn as HTMLElement).dataset.gadget as PlayerLoadout['gadgetId'] | undefined;
        if (gid && GADGET_DEFS[gid]) {
          this.customLoadouts[this.selectedClass].gadgetId = gid;
          this.buildClassCards();
        }
      });
    });
    document.getElementById('btn-loadout-reset')!.addEventListener('click', () => {
      this.customLoadouts[this.selectedClass] = getDefaultLoadout(this.selectedClass);
      this.buildClassCards();
    });

    // Direct HQ/Harbor/Airfield Vehicle Deploy buttons (Land, Air & Naval!)
    const bindVehDeploy = (btn: HTMLButtonElement, spawnId: string) => {
      btn.addEventListener('click', () => {
        if (!btn.disabled) {
          this.selectedSpawnId = spawnId;
          this.deployTimer = 0;
        }
      });
    };
    bindVehDeploy(this.el.vehBtnTank, 'VEH_TANK');
    bindVehDeploy(this.el.vehBtnJeep, 'VEH_JEEP');
    bindVehDeploy(this.el.vehBtnDrone, 'VEH_DRONE_CARRIER');
    bindVehDeploy(this.el.vehBtnIcbm, 'VEH_ICBM');
    bindVehDeploy(this.el.vehBtnHeli, 'VEH_HELI');
    bindVehDeploy(this.el.vehBtnJet, 'VEH_JET');
    bindVehDeploy(this.el.vehBtnBoat, 'VEH_BOAT');
    bindVehDeploy(this.el.vehBtnShip, 'VEH_SHIP');
    bindVehDeploy(this.el.vehBtnMothership, 'VEH_MOTHERSHIP');
    bindVehDeploy(this.el.vehBtnSub, 'VEH_SUB');

    // Bind full 7-setting parity across Main Menu & Pause Modal (purely in-memory; ZERO storage writes!)
    const bindQuality = (groupId: string) => {
      const grp = document.getElementById(groupId)!;
      grp.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', () => {
          const q = btn.dataset.q as GameSettings['quality'];
          this.settings.quality = q;
          this.syncSettingsUI();
          this.callbacks.onSettingsChanged();
        });
      });
    };
    bindQuality('menu-quality-group');
    bindQuality('pause-quality-group');

    const bindRange = (id: string, onVal: (v: number) => void) => {
      const el = document.getElementById(id) as HTMLInputElement;
      el.addEventListener('input', () => {
        onVal(parseFloat(el.value));
        this.syncSettingsUI();
        this.callbacks.onSettingsChanged();
      });
    };

    bindRange('menu-sens', (v) => (this.settings.sensitivity = v));
    bindRange('pause-sens', (v) => (this.settings.sensitivity = v));
    bindRange('menu-ads-sens', (v) => (this.settings.adsSensMult = v / 100));
    bindRange('pause-ads-sens', (v) => (this.settings.adsSensMult = v / 100));
    bindRange('menu-fov', (v) => (this.settings.fov = v));
    bindRange('pause-fov', (v) => (this.settings.fov = v));
    bindRange('menu-vol', (v) => (this.settings.volume = v / 100));
    bindRange('pause-vol', (v) => (this.settings.volume = v / 100));

    const bindToggle = (ids: string[], onToggle: () => void) => {
      ids.forEach((id) => {
        document.getElementById(id)!.addEventListener('click', () => {
          onToggle();
          this.syncSettingsUI();
          this.callbacks.onSettingsChanged();
        });
      });
    };
    bindToggle(['menu-invert-y', 'pause-invert-y'], () => {
      this.settings.invertY = !this.settings.invertY;
    });
    bindToggle(['menu-invert-flight', 'pause-invert-flight'], () => {
      this.settings.invertFlightY = !this.settings.invertFlightY;
    });

    this.syncSettingsUI();
  }

  private syncSettingsUI(): void {
    document.querySelectorAll('#menu-quality-group button, #pause-quality-group button').forEach((b) => {
      b.classList.toggle('active', (b as HTMLElement).dataset.q === this.settings.quality);
    });
    (document.getElementById('menu-sens') as HTMLInputElement).value = String(this.settings.sensitivity);
    (document.getElementById('pause-sens') as HTMLInputElement).value = String(this.settings.sensitivity);
    document.getElementById('menu-sens-val')!.textContent = this.settings.sensitivity.toFixed(1);
    document.getElementById('pause-sens-val')!.textContent = this.settings.sensitivity.toFixed(1);

    const adsPct = Math.round(this.settings.adsSensMult * 100);
    (document.getElementById('menu-ads-sens') as HTMLInputElement).value = String(adsPct);
    (document.getElementById('pause-ads-sens') as HTMLInputElement).value = String(adsPct);
    document.getElementById('menu-ads-sens-val')!.textContent = `${adsPct}%`;
    document.getElementById('pause-ads-sens-val')!.textContent = `${adsPct}%`;

    (document.getElementById('menu-fov') as HTMLInputElement).value = String(this.settings.fov);
    (document.getElementById('pause-fov') as HTMLInputElement).value = String(this.settings.fov);
    document.getElementById('menu-fov-val')!.textContent = `${this.settings.fov}°`;
    document.getElementById('pause-fov-val')!.textContent = `${this.settings.fov}°`;

    const volPct = Math.round(this.settings.volume * 100);
    (document.getElementById('menu-vol') as HTMLInputElement).value = String(volPct);
    (document.getElementById('pause-vol') as HTMLInputElement).value = String(volPct);
    document.getElementById('menu-vol-val')!.textContent = `${volPct}%`;
    document.getElementById('pause-vol-val')!.textContent = `${volPct}%`;

    const syncChip = (id: string, prefix: string, on: boolean) => {
      const btn = document.getElementById(id)!;
      btn.textContent = `${prefix}: ${on ? 'ON' : 'OFF'}`;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    };
    syncChip('menu-invert-y', 'LOOK Y', this.settings.invertY);
    syncChip('pause-invert-y', 'LOOK Y', this.settings.invertY);
    syncChip('menu-invert-flight', 'FLIGHT', this.settings.invertFlightY);
    syncChip('pause-invert-flight', 'FLIGHT', this.settings.invertFlightY);
  }

  public setPauseContext(fromDeploy: boolean): void {
    this.setText(this.el.pauseEyebrow, fromDeploy ? 'DEPLOYMENT SETTINGS' : 'TACTICAL PAUSE');
    this.setText(this.el.btnResume, fromDeploy ? 'BACK TO DEPLOY' : 'RESUME COMBAT');
    this.setToggle(this.el.btnRedeploy, 'hidden', fromDeploy);
  }

  public setLoadingProgress(pct: number, status: string): void {
    this.loadingBar.style.width = `${Math.max(4, Math.min(100, pct))}%`;
    this.loadingStatus.textContent = status;
    this.loadingPct.textContent = `${Math.round(pct)}%`;
  }

  public triggerConcussionFlash(strength: number): void {
    this.concussionFlash = Math.max(this.concussionFlash, Math.min(0.72, strength * 0.65));
  }

  public triggerImpactFrame(tier: ImpactFeedbackTier): void {
    const tierClasses: Record<ImpactFeedbackTier, string> = {
      headshot: 'impact-headshot',
      knife: 'impact-knife',
      roadkill: 'impact-roadkill',
      vehicle: 'impact-vehicle',
      boss: 'impact-boss',
    };
    const profile = IMPACT_FEEDBACK_PROFILES[tier];
    this.impactFrameOverlay.className = tierClasses[tier];
    this.impactFrameDur = profile.impactFrameSec;
    this.impactFrameTimer = profile.impactFrameSec;
    this.lastImpactOp = '1';
    this.impactFrameOverlay.style.opacity = '1';
    this.impactFrameCount++;
  }

  public showDeathRecap(recap: DeathRecapInfo, durationSec = 2.6): void {
    this.deathRecapActive = true;
    const e = this.el;
    this.setToggle(this.worldMarkersEl, 'hidden', true);
    if (e.minimapShell) this.setToggle(e.minimapShell, 'hidden', true);
    this.deathOverlay.classList.remove('hidden');
    e.deathCard.classList.toggle('self-kill', recap.isSelfKill);
    this.setText(e.deathKicker, recap.isSelfKill ? 'SELF-ELIMINATED' : 'KILLED IN ACTION');
    this.setToggle(e.deathHsBadge, 'hidden', !recap.headshot);
    this.setToggle(e.deathVehBadge, 'hidden', !recap.isVehicleKill);
    this.setText(e.deathKillerName, recap.killerName);
    this.setText(e.deathWeaponName, recap.weaponName);
    this.setText(e.deathDistance, recap.distanceMeters > 0 ? `${Math.round(recap.distanceMeters)}M` : 'CLOSE RANGE');
    const showHp = !recap.isSelfKill && recap.killerMaxHp > 0;
    this.setToggle(e.deathHpCol, 'hidden', !showHp);
    if (showHp) {
      const pct = Math.max(0, Math.min(100, Math.round((recap.killerHp / recap.killerMaxHp) * 100)));
      this.setText(e.deathKillerHpVal, `${pct}%`);
      e.deathKillerHpFill.style.width = `${pct}%`;
    }
    this.updateDeathRecap(durationSec, durationSec);
  }

  public updateDeathRecap(remainingSec: number, durationSec: number): void {
    if (!this.deathRecapActive) return;
    const rem = Math.max(0, remainingSec);
    const pct = Math.max(0, Math.min(100, (rem / Math.max(0.1, durationSec)) * 100));
    this.setText(this.el.deathCountdownLabel, `RETURNING TO TACTICAL MAP IN ${rem.toFixed(1)}S`);
    this.el.deathTimerFill.style.width = `${pct.toFixed(1)}%`;
  }

  public hideDeathRecap(): void {
    this.deathRecapActive = false;
    this.deathOverlay.classList.add('hidden');
  }

  public setP2PLobbyVisible(open: boolean): void {
    this.el.p2pLobbyModal.classList.toggle('hidden', !open);
  }

  public isP2PLobbyOpen(): boolean {
    return !this.el.p2pLobbyModal.classList.contains('hidden');
  }

  public setP2PError(msg: string): void {
    this.el.p2pStatusStrip.classList.remove('connected');
    this.el.p2pStatusStrip.classList.add('error');
    this.setText(this.el.p2pStatusText, msg);
  }

  public updateP2PLobbyUI(snap: P2PStatusSnapshot, mapId: MapId, killLimit: number): void {
    const e = this.el;
    const isConn = snap.state === 'connected';
    const isErr = snap.state === 'error' || snap.state === 'disconnected';
    e.p2pStatusStrip.classList.toggle('connected', isConn);
    e.p2pStatusStrip.classList.toggle('error', isErr);

    let statusLine = snap.statusText || "CREATE A ROOM CODE OR ENTER YOUR RIVAL'S CODE TO CONNECT";
    if (isConn && snap.rttMs > 0) {
      statusLine = `${statusLine} • ${snap.rttMs}MS RTT`;
    }
    this.setText(e.p2pStatusText, statusLine);

    const showCode = snap.role === 'host' && Boolean(snap.roomCode) && snap.roomCode !== 'DIRECT';
    e.p2pHostCodeBox.classList.toggle('hidden', !showCode);
    if (showCode) {
      this.setText(e.p2pRoomCodeDisplay, snap.roomCode);
    }

    const isGuest = snap.role === 'guest';
    e.p2pGuestSummary.classList.toggle('hidden', !isGuest);
    if (isGuest) {
      this.setText(e.p2pGuestMap, MAPS[mapId]?.name ?? mapId);
      this.setText(e.p2pGuestKills, `FIRST TO ${killLimit} KILLS`);
    }

    if (e.p2pMapSelect.value !== mapId) {
      e.p2pMapSelect.value = mapId;
    }
    e.p2pMapSelect.disabled = isGuest;
    document.querySelectorAll('#p2p-kills-group button').forEach((b) => {
      const k = parseInt((b as HTMLElement).dataset.kills || '5', 10);
      b.classList.toggle('active', k === killLimit);
      (b as HTMLButtonElement).disabled = isGuest;
    });

    const btnCreate = document.getElementById('btn-p2p-create') as HTMLButtonElement | null;
    const btnJoin = document.getElementById('btn-p2p-join') as HTMLButtonElement | null;
    if (btnCreate) btnCreate.disabled = isConn;
    if (btnJoin) btnJoin.disabled = isConn;
    e.p2pJoinInput.disabled = isConn;

    const showDisconnect = snap.state !== 'idle' && !(snap.state === 'error' && snap.role === 'none');
    e.btnP2pDisconnect.classList.toggle('hidden', !showDisconnect);
    if (isConn && snap.role === 'host') {
      e.btnP2pStart.disabled = false;
      this.setText(e.p2pStartLabel, 'START 1V1 DUEL');
    } else if (isConn && snap.role === 'guest') {
      e.btnP2pStart.disabled = true;
      this.setText(e.p2pStartLabel, 'LINKED — WAITING FOR HOST TO LAUNCH...');
    } else {
      e.btnP2pStart.disabled = true;
      this.setText(e.p2pStartLabel, 'WAITING FOR RIVAL CONNECTION...');
    }
  }

  public updateDuelHud(
    gameMode: GameMode,
    youKills: number,
    rivalKills: number,
    killLimit: number,
    playerTeam: Team,
    snap: P2PStatusSnapshot
  ): void {
    const isDuel = gameMode === 'duel_1v1';
    this.setToggle(this.el.conquestBar, 'hidden', isDuel);
    this.setToggle(this.el.duelTopBar, 'hidden', !isDuel);
    if (!isDuel) return;
    const rivalTeam: Team = playerTeam === 'US' ? 'RU' : 'US';
    this.setText(this.el.duelYouTag, `YOU • ${playerTeam}`);
    this.setText(this.el.duelRivalTag, `RIVAL • ${rivalTeam}`);
    this.setText(this.el.duelYouScore, String(youKills));
    this.setText(this.el.duelRivalScore, String(rivalKills));
    this.setText(this.el.duelGoalLabel, `FIRST TO ${killLimit}`);
    const linkKind = snap.transport === 'webrtc' ? 'P2P DIRECT' : snap.transport === 'relay' ? 'P2P RELAY' : 'OFFLINE';
    this.setText(this.el.duelLinkLabel, `${linkKind} • ${snap.rttMs || 1}ms`);
  }

  public setPhase(phase: GamePhase, preserveVehSelection = false, playerTeam: Team = 'US'): void {
    this.deployTimer = 0;
    this.minimapTimer = 0;
    if (phase !== 'PLAYING') {
      this.hideDeathRecap();
      this.concussionFlash = 0;
      if (this.lastFlashOp !== '0') {
        this.lastFlashOp = '0';
        this.flashOverlay.style.opacity = '0';
      }
      this.impactFrameTimer = 0;
      if (this.lastImpactOp !== '0') {
        this.lastImpactOp = '0';
        this.impactFrameOverlay.style.opacity = '0';
      }
    }
    if (phase === 'DEPLOY' && !preserveVehSelection && this.selectedSpawnId.startsWith('VEH_')) {
      this.selectedSpawnId = playerTeam === 'RU' ? 'HQ_RU' : 'HQ_US';
    }
    this.loadingScreen.classList.toggle('hidden', phase !== 'LOADING');
    this.mainMenu.classList.toggle('hidden', phase !== 'MENU');
    this.deployScreen.classList.toggle('hidden', phase !== 'DEPLOY');
    this.combatHud.classList.toggle('hidden', phase !== 'PLAYING');
    this.pauseMenu.classList.toggle('hidden', phase !== 'PAUSED');
    this.gameoverScreen.classList.toggle('hidden', phase !== 'GAMEOVER');
    this.worldMarkersEl.classList.toggle('hidden', phase !== 'PLAYING');
    if (this.el.minimapShell) this.el.minimapShell.classList.remove('hidden');
    if (phase !== 'PLAYING') {
      this.sniperOpticReadoutEl.classList.add('hidden');
      this.el.lockDiamond.classList.add('hidden');
      this.el.missileLockHud.classList.add('hidden');
      this.el.airborneChuteBadge.classList.add('hidden');
      this.el.vehRwrAlert.classList.add('hidden');
      this.el.airstrikeReadyBadge.classList.add('hidden');
      this.el.c4ArmedBadge.classList.add('hidden');
      this.tankOpticEl.classList.add('hidden');
      this.tankOpticEl.classList.remove('flir-active');
      this.tank3pHudEl.classList.add('hidden');
      this.el.tank3pCompass.classList.add('hidden');
      this.jeepHudEl.classList.add('hidden');
      this.jeepHudEl.classList.remove('jeep-1p');
      this.el.jeepDash.classList.add('hidden');
      this.el.jeep1pBadge.classList.add('hidden');
      this.navalHudEl.classList.add('hidden');
      this.navalHudEl.classList.remove('naval-1p', 'naval-sub-periscope', 'naval-sub-sonar', 'flir-active');
      this.fpvDroneHudEl.classList.add('hidden');
      this.fpvDroneHudEl.classList.remove('signal-lost');
      this.el.navalDash.classList.add('hidden');
      this.el.navalVesselTag.classList.add('hidden');
      this.el.subDepthLadder.classList.add('hidden');
      this.el.navalRangePill.classList.add('hidden');
      this.heliHudEl.classList.add('hidden');
      this.heliHudEl.classList.remove('heli-1p');
      this.el.heliAirframeTag.classList.add('hidden');
      this.el.vehVitals.classList.add('hidden');
      this.el.infVitals.classList.remove('hidden');
      this.el.capBanner.classList.add('hidden');
      this.el.interactPrompt.classList.add('hidden');
      this.el.aimLockBanner.classList.add('hidden');
      this.el.aimLockBanner.classList.remove('in-optic');
      this.el.flirOverlay.classList.add('hidden');
      this.el.flirOverlay.classList.remove('flir-bhot');
      this.el.spacesuitVisor.classList.add('hidden');
      this.el.jupiterFadeOverlay.classList.add('hidden');
      this.scoreboardEl.classList.add('hidden');
    }
    this.clearDomCaches();
  }

  public setScoreboardVisible(
    show: boolean,
    conquest: ConquestMode,
    player: PlayerController,
    ai: AISystem,
    fromGameOver = false,
    remotePlayer?: RemotePlayer | null,
    gameMode: GameMode = 'conquest'
  ): void {
    this.scoreboardEl.classList.toggle('hidden', !show);
    if (!show) return;

    const isDuel = gameMode === 'duel_1v1';
    const sbModeEl = document.querySelector('.sb-mode') as HTMLElement | null;
    if (sbModeEl) sbModeEl.textContent = isDuel ? '1V1 P2P DUEL // DIRECT WEBRTC' : 'CONQUEST LARGE // 48 COMBATANTS';
    const usHead = document.querySelector('.sb-team-head.us') as HTMLElement | null;
    const ruHead = document.querySelector('.sb-team-head.ru') as HTMLElement | null;
    if (usHead) usHead.textContent = isDuel ? 'US HOST (1)' : 'US COALITION (16)';
    if (ruHead) ruHead.textContent = isDuel ? 'RU GUEST (1)' : 'RU OPPOSITION (32)';

    if (isDuel) {
      const usKills = player.stats.team === 'US' ? player.stats.kills : remotePlayer?.stats.kills ?? 0;
      const ruKills = player.stats.team === 'RU' ? player.stats.kills : remotePlayer?.stats.kills ?? 0;
      document.getElementById('sb-us-tickets')!.textContent = String(usKills);
      document.getElementById('sb-ru-tickets')!.textContent = String(ruKills);
    } else {
      document.getElementById('sb-us-tickets')!.textContent = String(Math.round(conquest.tickets.US));
      document.getElementById('sb-ru-tickets')!.textContent = String(Math.round(conquest.tickets.RU));
    }
    this.setToggle(this.el.btnSbClose, 'hidden', !fromGameOver);
    this.el.sbFooterHint.innerHTML = fromGameOver
      ? 'END-OF-ROUND SCOREBOARD • CLICK <b>CLOSE</b> OR PRESS <kbd>ESC</kbd>'
      : 'HOLD <kbd>TAB</kbd> TO VIEW • RELEASE <kbd>TAB</kbd> TO CLOSE';

    const classTag: Record<ClassId, string> = {
      assault: 'AST',
      engineer: 'ENG',
      support: 'SUP',
      recon: 'RCN',
    };
    const vehGlyph = (vt: VehicleType | null): string => {
      if (!vt) return '';
      if (vt === 'tank') return '<span class="sb-veh-ico" title="Tank">■</span>';
      if (vt === 'jeep') return '<span class="sb-veh-ico" title="Scout">▲</span>';
      if (vt === 'helicopter') return '<span class="sb-veh-ico" title="Heli">✕</span>';
      if (vt === 'jet') return '<span class="sb-veh-ico" title="Jet">✈</span>';
      return '<span class="sb-veh-ico" title="Naval">⚓</span>';
    };

    const entries: { stats: CombatantStats; vehType: VehicleType | null }[] = isDuel
      ? [
          { stats: player.stats, vehType: player.currentVehicle?.type ?? null },
          ...(remotePlayer ? [{ stats: remotePlayer.stats, vehType: remotePlayer.vehicle?.type ?? null }] : []),
        ]
      : [
          { stats: player.stats, vehType: player.currentVehicle?.type ?? null },
          ...ai.bots.map((b) => ({ stats: b.stats, vehType: b.vehicle?.type ?? null })),
        ];
    const renderRows = (list: { stats: CombatantStats; vehType: VehicleType | null }[]) =>
      list
        .map(({ stats: s, vehType }) => {
          const deadCls = !s.alive ? 'is-dead' : '';
          const statusTag = !s.alive ? '<span class="sb-kia">KIA</span>' : vehGlyph(vehType);
          return `
          <div class="sb-row ${s.isPlayer ? 'is-player' : ''} ${deadCls}">
            <span>${s.name}${statusTag}</span>
            <span>${classTag[s.classId]}</span>
            <span>${s.kills}</span>
            <span>${s.deaths}</span>
            <span>${s.captures}</span>
            <span>${s.score}</span>
          </div>`;
        })
        .join('');

    const usList = entries.filter((item) => item.stats.team === 'US').sort((a, b) => b.stats.score - a.stats.score);
    const ruList = entries.filter((item) => item.stats.team === 'RU').sort((a, b) => b.stats.score - a.stats.score);

    const usEl = document.getElementById('sb-rows-us');
    if (usEl) usEl.innerHTML = renderRows(usList);

    const colsEl = document.getElementById('sb-columns');
    const ru1El = document.getElementById('sb-rows-ru');
    const ru2ColEl = document.getElementById('sb-subcol-ru-2');
    const ru2El = document.getElementById('sb-rows-ru-2');

    if (ruList.length > 16 && ru1El && ru2ColEl && ru2El) {
      ru1El.innerHTML = renderRows(ruList.slice(0, 16));
      ru2El.innerHTML = renderRows(ruList.slice(16));
      ru2ColEl.classList.remove('hidden');
      colsEl?.classList.add('wide-ru');
    } else if (ru1El) {
      ru1El.innerHTML = renderRows(ruList);
      if (ru2El) ru2El.innerHTML = '';
      ru2ColEl?.classList.add('hidden');
      colsEl?.classList.remove('wide-ru');
    }
  }

  public showHitmarker(headshot: boolean, kill: boolean): void {
    this.hitmarkerPopAlt = !this.hitmarkerPopAlt;
    const popCls = this.hitmarkerPopAlt ? 'pop-a' : 'pop-b';
    this.hitmarkerEl.classList.remove('hidden', 'headshot', 'kill', 'pop', 'pop-a', 'pop-b');
    if (kill) this.hitmarkerEl.classList.add('kill');
    else if (headshot) this.hitmarkerEl.classList.add('headshot');
    this.hitmarkerEl.classList.add(popCls);
    this.hitmarkerTimer = kill ? 0.28 : 0.16;
  }

  public pushScoreEvent(label: string, points: number, isKill = false): void {
    const feed = this.el.scoreFeed;
    const row = document.createElement('div');
    row.className = `sf-row ${isKill ? 'sf-kill' : ''}`;
    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    const ptsSpan = document.createElement('span');
    ptsSpan.className = 'sf-pts';
    ptsSpan.textContent = `+${points}`;
    row.append(labelSpan, ptsSpan);
    feed.appendChild(row);
    while (feed.children.length > 5) feed.removeChild(feed.firstChild!);
    const tid = window.setTimeout(() => {
      this.feedTimers.delete(tid);
      row.remove();
    }, 3200);
    this.feedTimers.add(tid);
  }

  public pushKillFeed(killer: string, killerTeam: Team, victim: string, victimTeam: Team, weapon: string, headshot: boolean): void {
    const kf = this.el.killFeed;
    const row = document.createElement('div');
    const isSelfDeath = victim.startsWith('YOU');
    const isSelfKill = !isSelfDeath && killer.startsWith('YOU');
    row.className = `kf-entry${isSelfKill ? ' kf-self-kill' : isSelfDeath ? ' kf-self-death' : ''}`;
    const killerSpan = document.createElement('span');
    killerSpan.className = killerTeam === 'US' ? 'kf-us' : 'kf-ru';
    killerSpan.textContent = killer;
    const wpnSpan = document.createElement('span');
    wpnSpan.className = 'kf-weapon';
    wpnSpan.textContent = weapon;
    if (headshot) {
      wpnSpan.append(' ');
      const hsEl = document.createElement('b');
      hsEl.className = 'kf-hs';
      hsEl.textContent = '⌖HS';
      wpnSpan.appendChild(hsEl);
    }
    const victimSpan = document.createElement('span');
    victimSpan.className = victimTeam === 'US' ? 'kf-us' : 'kf-ru';
    victimSpan.textContent = victim;
    row.append(killerSpan, wpnSpan, victimSpan);
    kf.prepend(row);
    while (kf.children.length > 5) kf.removeChild(kf.lastChild!);
    const tid = window.setTimeout(() => {
      this.feedTimers.delete(tid);
      row.remove();
    }, 5500);
    this.feedTimers.add(tid);
  }

  public showCenterBanner(kicker: string, title: string, alert = false, priority = false): void {
    // Protect high-priority banners (like LEVOLUTION EVENT) from being overwritten by lower-priority streak callouts!
    if (this.bannerTimer > 0 && this.bannerPriorityActive && !priority) return;
    this.setText(this.el.cbKicker, kicker);
    this.setText(this.el.cbTitle, title);
    this.setToggle(this.el.centerBanner, 'hidden', false);
    this.setToggle(this.el.centerBanner, 'alert', alert);
    this.bannerTimer = priority ? 3.2 : 2.2;
    this.bannerPriorityActive = priority;
  }

  public dispose(): void {
    for (const tid of this.feedTimers) {
      window.clearTimeout(tid);
    }
    this.feedTimers.clear();
  }

  /** Clears all live Match 1 HUD banners, kill feed, score rows, and resets default deploy spawn to team HQ! */
  public resetForNewMatch(playerTeam: Team = 'US'): void {
    for (const tid of this.feedTimers) {
      window.clearTimeout(tid);
    }
    this.feedTimers.clear();
    this.selectedSpawnId = playerTeam === 'RU' ? 'HQ_RU' : 'HQ_US';
    this.bannerTimer = 0;
    this.bannerPriorityActive = false;
    this.hitmarkerTimer = 0;
    this.concussionFlash = 0;
    this.losCache.clear();
    this.losSimTimeSec = 0;
    this.lastLosCamPos.set(1e9, 1e9, 1e9);
    this.hideDeathRecap();
    if (this.lastFlashOp !== '0') {
      this.lastFlashOp = '0';
      this.flashOverlay.style.opacity = '0';
    }
    this.impactFrameTimer = 0;
    if (this.lastImpactOp !== '0') {
      this.lastImpactOp = '0';
      this.impactFrameOverlay.style.opacity = '0';
    }
    this.lastDmgVigOp = '0';
    this.damageVig.style.opacity = '0';
    this.lastSupVigOp = '0';
    this.suppressVig.style.opacity = '0';
    for (let wi = 0; wi < 4; wi++) {
      this.lastWedgeOp[wi] = '0';
      this.el.dmgWedges[wi]?.setAttribute('opacity', '0');
    }
    this.lastHealthHp = 100;
    this.lastHealthW = '100%';
    this.el.healthFill.style.transition = 'none';
    this.el.healthFill.style.width = '100%';
    this.el.healthFill.classList.remove('critical');
    this.lastVehArmorPct = 100;
    this.lastVehArmorW = '100%';
    this.el.vehArmorFill.style.transition = 'none';
    this.el.vehArmorFill.style.width = '100%';
    this.el.vehArmorFill.classList.remove('damaged', 'critical');
    requestAnimationFrame(() => {
      this.el.healthFill.style.transition = '';
      this.el.vehArmorFill.style.transition = '';
    });
    this.el.centerBanner.classList.add('hidden');
    this.el.centerBanner.classList.remove('alert');
    this.el.killFeed.innerHTML = '';
    this.el.scoreFeed.innerHTML = '';
    this.hitmarkerEl.classList.remove('show', 'kill', 'headshot', 'pop', 'pop-a', 'pop-b');
    this.hitmarkerEl.classList.add('hidden');
    this.lastLockDiamondTf = '';
    this.el.lockDiamond.classList.add('hidden');
    this.el.missileLockHud.classList.add('hidden');
    this.el.capBanner.classList.add('hidden');
    this.el.interactPrompt.classList.add('hidden');
    this.el.airborneChuteBadge.classList.add('hidden');
    this.el.vehRwrAlert.classList.add('hidden');
    this.el.airstrikeReadyBadge.classList.add('hidden');
    this.el.c4ArmedBadge.classList.add('hidden');
    this.clearDomCaches();
  }

  public showGameOver(
    winner: Team,
    conquest: ConquestMode,
    player: PlayerController,
    gameMode: GameMode = 'conquest',
    duelUsKills = 0,
    duelRuKills = 0
  ): void {
    const titleEl = document.getElementById('go-title')!;
    const panelEl = document.querySelector('.gameover-panel');
    const isDuel = gameMode === 'duel_1v1';
    const isWin = winner === player.stats.team;
    titleEl.textContent = isWin ? 'VICTORY' : 'DEFEAT';
    titleEl.className = isWin ? 'victory' : 'defeat';
    panelEl?.classList.toggle('defeat', !isWin);
    document.getElementById('go-us-tickets')!.textContent = String(isDuel ? duelUsKills : Math.round(conquest.tickets.US));
    document.getElementById('go-ru-tickets')!.textContent = String(isDuel ? duelRuKills : Math.round(conquest.tickets.RU));

    const playAgainBtn = document.getElementById('btn-play-again');
    if (playAgainBtn) {
      playAgainBtn.textContent = isDuel ? 'REMATCH 1V1 DUEL ▸' : 'DEPLOY NEW MATCH ▸';
    }

    const kd = player.stats.deaths > 0 ? (player.stats.kills / player.stats.deaths).toFixed(2) : player.stats.kills.toFixed(2);
    const fourthVal = isDuel ? `TEAM ${player.stats.team}` : String(player.stats.captures);
    const fourthLbl = isDuel ? '1V1 P2P DUEL' : 'FLAGS CAPTURED';
    document.getElementById('go-stats-grid')!.innerHTML = `
      <div class="go-stat-card"><div class="go-stat-val">${player.stats.score}</div><div class="go-stat-lbl">COMBAT SCORE</div></div>
      <div class="go-stat-card"><div class="go-stat-val">${player.stats.kills}</div><div class="go-stat-lbl">ELIMINATIONS</div></div>
      <div class="go-stat-card"><div class="go-stat-val">${kd}</div><div class="go-stat-lbl">K / D RATIO</div></div>
      <div class="go-stat-card"><div class="go-stat-val">${fourthVal}</div><div class="go-stat-lbl">${fourthLbl}</div></div>
    `;
  }

  public setGameOverPeerDisconnected(): void {
    const playAgainBtn = document.getElementById('btn-play-again');
    if (playAgainBtn) {
      playAgainBtn.textContent = 'RIVAL DISCONNECTED — NEW CONQUEST ▸';
    }
    const goKicker = document.getElementById('go-kicker');
    if (goKicker) {
      goKicker.textContent = `1V1 LINK LOST // ${ACTIVE_MAP.name}`;
    }
  }

  private lastDeployTeam: Team | null = null;

  /** Renders live 1:1 Square Topographic Tactical Deploy Map, Direct HQ/Harbor/Airfield Vehicle Deploy + Live Targeting Reticle (15 Hz) */
  public updateDeployScreen(
    conquest: ConquestMode,
    terrain: TerrainSystem,
    ai: AISystem,
    vehicles: VehicleSystem,
    dt = 0.066,
    playerTeam: Team = 'US',
    gameMode: GameMode = 'conquest',
    duelUsKills = 0,
    duelRuKills = 0
  ): void {
    this.deployTimer -= dt;
    if (this.deployTimer > 0) return;
    this.deployTimer = 0.066;

    const isDuel = gameMode === 'duel_1v1';
    this.setText(this.el.deployTicketsUs, String(isDuel ? duelUsKills : Math.round(conquest.tickets.US)));
    this.setText(this.el.deployTicketsRu, String(isDuel ? duelRuKills : Math.round(conquest.tickets.RU)));

    if (this.lastDeployTeam !== playerTeam) {
      this.lastDeployTeam = playerTeam;
      const isRu = playerTeam === 'RU';
      const setBtnLabel = (btn: HTMLButtonElement, prefix: string, name: string, cntId: string) => {
        const cntEl = document.getElementById(cntId);
        const cntTxt = cntEl?.textContent ?? '0';
        btn.innerHTML = `${prefix} ${name} <b id="${cntId}">${cntTxt}</b>`;
      };
      setBtnLabel(this.el.vehBtnTank, '■', isRu ? 'T-90' : 'M1A2', 'veh-cnt-tank');
      setBtnLabel(this.el.vehBtnJeep, '▲', isRu ? 'TIGR' : 'HUMVEE', 'veh-cnt-jeep');
      setBtnLabel(this.el.vehBtnDrone, '❖', isRu ? 'TYPHOON FPV' : 'FPV CARRIER', 'veh-cnt-drone');
      setBtnLabel(this.el.vehBtnIcbm, '▲', isRu ? 'TOPOL-M' : 'ICBM TEL', 'veh-cnt-icbm');
      setBtnLabel(this.el.vehBtnHeli, '✕', isRu ? 'MI-28' : 'APACHE', 'veh-cnt-heli');
      setBtnLabel(this.el.vehBtnJet, '✈', isRu ? 'SU-35S' : 'F-16C', 'veh-cnt-jet');
      this.el.vehBtnTank.title = isRu
        ? 'Deploy directly into T-90M Main Battle Tank at RU Base'
        : 'Deploy directly into M1A2 Abrams Main Battle Tank at US Base';
      this.el.vehBtnJeep.title = isRu
        ? 'Deploy directly into GAZ Tigr Scout (Kord HMG + Turbo) at RU Base'
        : 'Deploy directly into M1151 Humvee Scout (.50 Cal + Turbo) at US Base';
      this.el.vehBtnDrone.title = isRu
        ? 'Deploy directly into Typhoon FPV Drone Carrier (FPV Kamikaze Drones + 3x Salvo) at RU Base'
        : 'Deploy directly into M-SHORAD FPV Drone Carrier (FPV Kamikaze Drones + 3x Salvo) at US Base';
      this.el.vehBtnIcbm.title = isRu
        ? 'Deploy directly into RT-2PM2 Topol-M ICBM Carrier (Single Warhead + 5x MIRV) at RU Base'
        : 'Deploy directly into Topol-M Strategic ICBM Carrier (Single Warhead + 5x MIRV) at US Base';
      this.el.vehBtnHeli.title = isRu
        ? 'Deploy directly into Mi-28N Havoc Attack Helicopter at RU Base'
        : 'Deploy directly into AH-64D Apache Attack Helicopter at US Base';
      this.el.vehBtnJet.title = isRu
        ? 'Deploy directly into Su-35S Flanker-E on RU Airstrip'
        : 'Deploy directly into F-16C Fighting Falcon on Airfield D Runway';
      this.el.vehBtnBoat.title = isRu
        ? 'Deploy directly into Raptor-Class Fast Patrol Boat at RU Pier'
        : 'Deploy directly into RCB-90 Fast Patrol Boat at US Pier';
      this.el.vehBtnShip.title = isRu
        ? 'Deploy directly into Admiral Gorshkov Guided-Missile Frigate at RU Harbor'
        : 'Deploy directly into Arleigh Burke Guided-Missile Destroyer at US Harbor';
      this.el.vehBtnMothership.title = isRu
        ? 'Deploy directly into Admiral Orlan Drone Mothership (18x & 30x FPV Cluster Swarms) at RU Harbor'
        : 'Deploy directly into USS Swarm Carrier Drone Mothership (18x & 30x FPV Cluster Swarms) at US Harbor';
      this.el.vehBtnSub.title = isRu
        ? 'Deploy directly into Yasen-Class Nuclear Attack Submarine'
        : 'Deploy directly into Virginia-Class Nuclear Attack Submarine';
      this.el.vehCntTank = document.getElementById('veh-cnt-tank')!;
      this.el.vehCntJeep = document.getElementById('veh-cnt-jeep')!;
      this.el.vehCntDrone = document.getElementById('veh-cnt-drone')!;
      this.el.vehCntIcbm = document.getElementById('veh-cnt-icbm')!;
      this.el.vehCntHeli = document.getElementById('veh-cnt-heli')!;
      this.el.vehCntJet = document.getElementById('veh-cnt-jet')!;
    }

    const countAvail = (type: VehicleType) =>
      vehicles.vehicles.filter(
        (v) => v.alive && v.homeTeam === playerTeam && v.type === type && v.driverId !== 'player' && v.driverId !== 'remote_peer'
      ).length;
    const availTank = countAvail('tank');
    const availJeep = countAvail('jeep');
    const availDrone = countAvail('drone_carrier');
    const availIcbm = countAvail('icbm_carrier');
    const availHeli = countAvail('helicopter');
    const availJet = countAvail('jet');
    const availBoat = countAvail('patrol_boat');
    const availShip = countAvail('warship');
    const availMothership = countAvail('drone_mothership');
    const availSub = countAvail('submarine');

    this.setText(this.el.vehCntTank, String(availTank));
    this.setText(this.el.vehCntJeep, String(availJeep));
    this.setText(this.el.vehCntDrone, String(availDrone));
    this.setText(this.el.vehCntIcbm, String(availIcbm));
    this.setText(this.el.vehCntHeli, String(availHeli));
    this.setText(this.el.vehCntJet, String(availJet));
    this.setText(this.el.vehCntBoat, String(availBoat));
    this.setText(this.el.vehCntShip, String(availShip));
    this.setText(this.el.vehCntMothership, String(availMothership));
    this.setText(this.el.vehCntSub, String(availSub));
    this.el.vehBtnTank.disabled = availTank === 0;
    this.el.vehBtnJeep.disabled = availJeep === 0;
    this.el.vehBtnDrone.disabled = availDrone === 0;
    this.el.vehBtnIcbm.disabled = availIcbm === 0;
    this.el.vehBtnHeli.disabled = availHeli === 0;
    this.el.vehBtnJet.disabled = availJet === 0;
    this.el.vehBtnBoat.disabled = availBoat === 0;
    this.el.vehBtnShip.disabled = availShip === 0;
    this.el.vehBtnMothership.disabled = availMothership === 0;
    this.el.vehBtnSub.disabled = availSub === 0;

    const myHq = HQ_SPAWNS[playerTeam];
    const enemyTeam: Team = playerTeam === 'US' ? 'RU' : 'US';
    const enemyHq = HQ_SPAWNS[enemyTeam];
    const myHqId = playerTeam === 'RU' ? 'HQ_RU' : 'HQ_US';
    const hqIsland = ACTIVE_MAP.islands.find((isl) => isl.id === (playerTeam === 'RU' ? 'RU_HQ' : 'US_HQ'));
    const myHqLabel = hqIsland?.name ?? (playerTeam === 'RU' ? 'RU NAVAL BASE' : 'US NAVAL BASE');

    const options: SpawnPointOption[] = [
      { id: myHqId, label: myHqLabel, shortTag: 'HQ', x: myHq.x, z: myHq.z, available: true, owner: playerTeam },
      ...conquest.objectives.map((o) => ({
        id: `OBJ_${o.def.id}`,
        label: o.obliterated ? `${o.def.id} — OBLITERATED` : `${o.def.id} — ${o.def.name}`,
        shortTag: o.obliterated ? '✕' : o.def.id,
        x: o.def.x,
        z: o.def.z,
        available: !isDuel && !o.obliterated && o.owner === playerTeam,
        owner: o.obliterated ? null : o.owner,
      })),
    ];

    const isRu = playerTeam === 'RU';
    const vehLabels: Record<string, { label: string; type: VehicleType; avail: boolean }> = {
      VEH_TANK: { label: isRu ? 'RU BASE — T-90M MAIN BATTLE TANK' : 'US BASE — M1A2 ABRAMS', type: 'tank', avail: availTank > 0 },
      VEH_JEEP: { label: isRu ? 'RU BASE — GAZ TIGR SCOUT' : 'US BASE — M1151 HUMVEE', type: 'jeep', avail: availJeep > 0 },
      VEH_DRONE_CARRIER: {
        label: isRu ? 'RU BASE — TYPHOON FPV CARRIER' : 'US BASE — M-SHORAD FPV CARRIER',
        type: 'drone_carrier',
        avail: availDrone > 0,
      },
      VEH_ICBM: {
        label: isRu ? 'RU BASE — RT-2PM2 TOPOL-M ICBM TEL' : 'US BASE — STRATEGIC ICBM TEL',
        type: 'icbm_carrier',
        avail: availIcbm > 0,
      },
      VEH_HELI: { label: isRu ? 'RU BASE — MI-28N HAVOC' : 'US BASE — AH-64D APACHE', type: 'helicopter', avail: availHeli > 0 },
      VEH_JET: { label: isRu ? 'RU AIRSTRIP — SU-35S FLANKER-E' : 'AIRFIELD D — F-16C FIGHTING FALCON', type: 'jet', avail: availJet > 0 },
      VEH_BOAT: { label: isRu ? 'RU PIER — RAPTOR PATROL BOAT' : 'US PIER — RCB-90 PATROL BOAT', type: 'patrol_boat', avail: availBoat > 0 },
      VEH_SHIP: { label: isRu ? 'RU HARBOR — GORSHKOV FRIGATE' : 'US HARBOR — ARLEIGH BURKE DDG', type: 'warship', avail: availShip > 0 },
      VEH_MOTHERSHIP: {
        label: isRu ? 'RU HARBOR — ADMIRAL ORLAN DRONE MOTHERSHIP' : 'US HARBOR — USS SWARM CARRIER MOTHERSHIP',
        type: 'drone_mothership',
        avail: availMothership > 0,
      },
      VEH_SUB: { label: isRu ? 'RU DEEP BERTH — YASEN-M SSN' : 'US DEEP BERTH — VIRGINIA-CLASS SSN', type: 'submarine', avail: availSub > 0 },
    };

    const vehChoice = vehLabels[this.selectedSpawnId];
    if (vehChoice && vehChoice.avail) {
      this.setText(this.el.deploySelectedLabel, `DEPLOY: ${vehChoice.label}`);
    } else {
      const selOpt = options.find((o) => o.id === this.selectedSpawnId && o.available) ?? options[0];
      this.selectedSpawnId = selOpt.id;
      this.setText(this.el.deploySelectedLabel, `SPAWN POINT: ${selOpt.label}`);
    }

    this.el.vehBtnTank.classList.toggle('selected', this.selectedSpawnId === 'VEH_TANK');
    this.el.vehBtnJeep.classList.toggle('selected', this.selectedSpawnId === 'VEH_JEEP');
    this.el.vehBtnDrone.classList.toggle('selected', this.selectedSpawnId === 'VEH_DRONE_CARRIER');
    this.el.vehBtnIcbm.classList.toggle('selected', this.selectedSpawnId === 'VEH_ICBM');
    this.el.vehBtnHeli.classList.toggle('selected', this.selectedSpawnId === 'VEH_HELI');
    this.el.vehBtnJet.classList.toggle('selected', this.selectedSpawnId === 'VEH_JET');
    this.el.vehBtnBoat.classList.toggle('selected', this.selectedSpawnId === 'VEH_BOAT');
    this.el.vehBtnShip.classList.toggle('selected', this.selectedSpawnId === 'VEH_SHIP');
    this.el.vehBtnMothership.classList.toggle('selected', this.selectedSpawnId === 'VEH_MOTHERSHIP');
    this.el.vehBtnSub.classList.toggle('selected', this.selectedSpawnId === 'VEH_SUB');

    const ctx = this.deployRadarCtx;
    const W = this.deployRadarCanvas.width;
    const H = this.deployRadarCanvas.height;
    ctx.clearRect(0, 0, W, H);

    // Draw real 1760m bathymetric + island + bridge topographic map (true 1:1 aspect ratio)
    const topo = this.ensureTopoCanvas(terrain);
    ctx.globalAlpha = 0.94;
    ctx.drawImage(topo, 0, 0, W, H);
    ctx.globalAlpha = 1.0;

    // Subtle military sector grid
    ctx.strokeStyle = 'rgba(180, 210, 238, 0.10)';
    ctx.lineWidth = 1;
    const gridStep = W / 8;
    for (let x = gridStep; x < W; x += gridStep) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, x); ctx.lineTo(W, x); ctx.stroke();
    }

    const toPx = (wx: number, wz: number): [number, number] => [
      ((wx + MAP_HALF) / MAP_SIZE) * W,
      (1 - (wz + MAP_HALF) / MAP_SIZE) * H,
    ];

    // Helper to resolve clean non-overlapping canvas coordinates for parked HQ/Airfield vehicles
    const getVehicleMapPos = (v: VehicleSystem['vehicles'][number]): [number, number] => {
      let [px, py] = toPx(v.position.x, v.position.z);
      const nearUsHq = Math.hypot(v.position.x - HQ_SPAWNS.US.x, v.position.z - HQ_SPAWNS.US.z) < 42;
      const nearRuHq = Math.hypot(v.position.x - HQ_SPAWNS.RU.x, v.position.z - HQ_SPAWNS.RU.z) < 42;
      if (nearUsHq) {
        if (v.type === 'helicopter') { px += 26; py -= 40; }
        else if (v.type === 'tank') { px += 28; py += 16; }
        else if (v.type === 'drone_carrier') { px += 12; py -= 18; }
        else if (v.type === 'icbm_carrier') { px -= 26; py -= 18; }
        else if (v.type === 'jeep') { px -= 22; py += 20; }
      } else if (nearRuHq) {
        if (v.type === 'helicopter') { px -= 34; py += 26; }
        else if (v.type === 'tank') { px -= 26; py += 14; }
        else if (v.type === 'drone_carrier') { px -= 12; py -= 18; }
        else if (v.type === 'icbm_carrier') { px += 26; py -= 18; }
        else if (v.type === 'jeep') { px += 20; py += 16; }
      } else if (v.type === 'jet' && Math.hypot(v.position.x - OBJECTIVES[3].x, v.position.z - OBJECTIVES[3].z) < 55) {
        px += 26;
        py -= 18;
      }
      return [px, py];
    };

    // Draw live AI soldiers & distinct Land/Air/Naval vehicle silhouettes on the deploy map!
    if (!isDuel) {
      for (const bot of ai.bots) {
        if (!bot.alive || bot.vehicle) continue;
        const [px, py] = toPx(bot.position.x, bot.position.z);
        ctx.fillStyle = bot.stats.team === 'US' ? '#38bdf8' : 'rgba(255, 90, 54, 0.8)';
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const v of vehicles.vehicles) {
      if (!v.alive) continue;
      const [px, py] = getVehicleMapPos(v);
      const icoColor = isNavalVehicle(v.type)
        ? v.homeTeam === 'US'
          ? '#22d3ee'
          : '#fb7185'
        : v.homeTeam === 'US'
        ? '#7dd3fc'
        : '#ff7744';
      this.drawVehicleIcon(ctx, px, py, v.type, icoColor);
    }

    // Pulsing amber targeting reticle on the live vehicle selected via Direct Vehicle Deploy!
    if (vehChoice && vehChoice.avail) {
      const vt = vehChoice.type;
      const hqRadius = isNavalVehicle(vt) ? 195 : 80;
      const targetVeh =
        vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === playerTeam &&
            v.type === vt &&
            !v.driverId &&
            Vector3.DistanceSquared(v.position, v.spawnPos) < 22 * 22
        ) ??
        vehicles.vehicles.find(
          (v) =>
            v.alive &&
            v.homeTeam === playerTeam &&
            v.type === vt &&
            !v.driverId &&
            Math.hypot(v.position.x - myHq.x, v.position.z - myHq.z) < hqRadius
        ) ??
        vehicles.vehicles.find((v) => v.alive && v.homeTeam === playerTeam && v.type === vt && !v.driverId) ??
        vehicles.vehicles.find(
          (v) => v.alive && v.homeTeam === playerTeam && v.type === vt && v.driverId !== 'player' && v.driverId !== 'remote_peer'
        );
      if (targetVeh) {
        const [tx, ty] = getVehicleMapPos(targetVeh);
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.007);
        const rad = 14 + pulse * 4;
        ctx.save();
        ctx.strokeStyle = `rgba(251, 191, 36, ${(0.72 + pulse * 0.28).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(tx, ty, rad, 0, Math.PI * 2);
        ctx.stroke();
        // 4 tactical cross-ticks
        ctx.beginPath();
        ctx.moveTo(tx - rad - 5, ty); ctx.lineTo(tx - rad + 2, ty);
        ctx.moveTo(tx + rad - 2, ty); ctx.lineTo(tx + rad + 5, ty);
        ctx.moveTo(tx, ty - rad - 5); ctx.lineTo(tx, ty - rad + 2);
        ctx.moveTo(tx, ty + rad - 2); ctx.lineTo(tx, ty + rad + 5);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Draw enemy HQ stronghold indicator on the opposite side of the map!
    const [ehX, ehY] = toPx(enemyHq.x, enemyHq.z);
    ctx.fillStyle = enemyTeam === 'RU' ? 'rgba(104, 24, 15, 0.90)' : 'rgba(14, 56, 86, 0.90)';
    ctx.strokeStyle = enemyTeam === 'RU' ? '#ff5a36' : '#38bdf8';
    ctx.lineWidth = 2;
    ctx.fillRect(ehX - 15, ehY - 13, 30, 26);
    ctx.strokeRect(ehX - 15, ehY - 13, 30, 26);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px Barlow Condensed, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(enemyTeam, ehX, ehY + 0.5);
    ctx.fillStyle = 'rgba(8, 13, 20, 0.90)';
    ctx.fillRect(ehX - 44, ehY - 30, 88, 14);
    ctx.fillStyle = enemyTeam === 'RU' ? '#fca5a5' : '#bae6fd';
    ctx.font = 'bold 9px JetBrains Mono, monospace';
    ctx.fillText(`${enemyTeam} NAVAL BASE`, ehX, ehY - 22.5);

    // Sync clickable spawn buttons (rebuild whenever team or objective labels change!)
    const nodesEl = this.el.deploySpawnNodes;
    const firstId = (nodesEl.children[0] as HTMLElement | undefined)?.dataset.spawnId;
    const secondLabel = (nodesEl.children[1]?.querySelector('.spawn-name') as HTMLElement | null)?.textContent;
    if (nodesEl.children.length !== options.length || firstId !== options[0].id || secondLabel !== options[1]?.label) {
      nodesEl.innerHTML = '';
      options.forEach((opt) => {
        const btn = document.createElement('button');
        btn.className = 'spawn-node';
        btn.dataset.spawnId = opt.id;
        btn.innerHTML = `<span class="spawn-badge">${opt.shortTag}</span><span class="spawn-name">${opt.label}</span>`;
        btn.addEventListener('click', () => {
          if (!btn.classList.contains('disabled')) {
            this.selectedSpawnId = opt.id;
            this.deployTimer = 0;
          }
        });
        nodesEl.appendChild(btn);
      });
    }

    options.forEach((opt, i) => {
      const btn = nodesEl.children[i] as HTMLButtonElement;
      const [px, py] = toPx(opt.x, opt.z);
      const leftStr = `${((px / W) * 100).toFixed(2)}%`;
      const topStr = `${((py / H) * 100).toFixed(2)}%`;
      if (btn.dataset.left !== leftStr) {
        btn.dataset.left = leftStr;
        btn.style.left = leftStr;
      }
      if (btn.dataset.top !== topStr) {
        btn.dataset.top = topStr;
        btn.style.top = topStr;
      }
      const labelTop =
        opt.id === 'OBJ_B' || opt.id === 'OBJ_F' || opt.id === 'HQ_US' || opt.id === 'HQ_RU' ? 'label-top' : '';
      const cls = `spawn-node ${labelTop} ${opt.owner === 'US' ? 'us' : opt.owner === 'RU' ? 'ru' : ''} ${
        opt.id === this.selectedSpawnId ? 'selected' : ''
      } ${!opt.available ? 'disabled' : ''}`;
      if (btn.className !== cls) btn.className = cls;
    });
  }

  private tmpWmPos = new Vector3();
  private tmpWmDelta = new Vector3();
  private tmpWmProj = new Vector3();
  private tmpWmTransform = new Matrix();
  private tmpRangeEnd = new Vector3();
  private readonly visibleFlagsBuf: {
    el: HTMLDivElement;
    x: number;
    y: number;
    dist: number;
    baseOp: number;
    scale: number;
  }[] = [];
  private readonly placedBoxesBuf: { cx: number; cy: number; hw: number; hh: number }[] = [];
  private readonly vehCandidatesBuf: {
    veh: VehicleSystem['vehicles'][number];
    x: number;
    y: number;
    dist: number;
    centerDist: number;
  }[] = [];
  private readonly labeledPadPositions = new Map<string, Vector3>();

  /**
   * Zero-GC analytic laser rangefinder (replaces brute-force 115,200-tri scene.pickWithRay!):
   * Checks spatially-indexed OBB/cylinder colliders, live vehicles, soldiers, ocean surface, and analytic terrain/bridges in <0.05ms!
   */
  private measureRange(
    camera: Camera,
    player: PlayerController,
    terrain: TerrainSystem,
    destruction: DestructionSystem,
    ai: AISystem,
    vehicles: VehicleSystem,
    maxDist = 700,
    remotePlayer?: RemotePlayer | null
  ): number {
    camera.getForwardRayToRef(this.tmpRay, maxDist);
    const ox = this.tmpRay.origin.x;
    const oy = this.tmpRay.origin.y;
    const oz = this.tmpRay.origin.z;
    const dx = this.tmpRay.direction.x;
    const dy = this.tmpRay.direction.y;
    const dz = this.tmpRay.direction.z;
    let bestDist = maxDist;

    // 1. Spatially-indexed static/destructible buildings, walls, rocks, trees
    this.tmpRangeEnd.set(ox + dx * maxDist, oy + dy * maxDist, oz + dz * maxDist);
    const tCol = destruction.raycastColliders(this.tmpRay.origin, this.tmpRangeEnd, true, false);
    if (tCol >= 0) {
      const d = tCol * maxDist;
      if (d < bestDist) bestDist = d;
    }

    // 2. Live vehicles (bounding sphere test)
    for (let i = 0; i < vehicles.vehicles.length; i++) {
      const veh = vehicles.vehicles[i];
      if (!veh.alive || veh === player.currentVehicle) continue;
      const vx = veh.position.x - ox;
      const vy = veh.position.y + veh.height * 0.5 - oy;
      const vz = veh.position.z - oz;
      const proj = vx * dx + vy * dy + vz * dz;
      if (proj <= 0.5 || proj >= bestDist) continue;
      const r = Math.max(veh.radius, veh.halfLength * 0.85);
      const perpSq = vx * vx + vy * vy + vz * vz - proj * proj;
      if (perpSq <= r * r) {
        const hitD = Math.max(0.5, proj - Math.sqrt(r * r - perpSq));
        if (hitD < bestDist) bestDist = hitD;
      }
    }

    // 3. Live enemy/friendly infantry (bounding sphere test)
    for (let i = 0; i < ai.bots.length; i++) {
      const bot = ai.bots[i];
      if (!bot.alive || bot.vehicle) continue;
      const bx = bot.position.x - ox;
      const by = bot.position.y + 1.0 - oy;
      const bz = bot.position.z - oz;
      const proj = bx * dx + by * dy + bz * dz;
      if (proj <= 0.5 || proj >= bestDist) continue;
      const perpSq = bx * bx + by * by + bz * bz - proj * proj;
      if (perpSq <= 0.95 * 0.95) {
        if (proj < bestDist) bestDist = proj;
      }
    }

    // 3b. Live 1v1 P2P remote rival soldier (bounding sphere test)
    if (remotePlayer && remotePlayer.active && remotePlayer.alive && !remotePlayer.vehicle) {
      const rx = remotePlayer.position.x - ox;
      const ry = remotePlayer.position.y + 1.0 - oy;
      const rz = remotePlayer.position.z - oz;
      const proj = rx * dx + ry * dy + rz * dz;
      if (proj > 0.5 && proj < bestDist) {
        const perpSq = rx * rx + ry * ry + rz * rz - proj * proj;
        if (perpSq <= 0.95 * 0.95) {
          bestDist = proj;
        }
      }
    }

    // 4. Water surface intersection if aiming downward toward ocean
    if (dy < -1e-4 && oy > terrain.waterLevel) {
      const tWater = (terrain.waterLevel - oy) / dy;
      if (tWater > 0.5 && tWater < bestDist) {
        const wx = ox + dx * tWater;
        const wz = oz + dz * tWater;
        if (terrain.getGroundHeightOnly(wx, wz) < terrain.waterLevel) {
          bestDist = tWater;
        }
      }
    }

    // 5. Analytic terrain + bridge deck ray-march with 4-step binary refinement
    const steps = 44;
    const stepSize = bestDist / steps;
    let prevT = 0;
    for (let s = 1; s <= steps; s++) {
      const t = s * stepSize;
      const px = ox + dx * t;
      const py = oy + dy * t;
      const pz = oz + dz * t;
      if (Math.abs(px) > MAP_HALF + 40 || Math.abs(pz) > MAP_HALF + 40) break;
      const surfY = terrain.getWalkableY(px, py + 1.5, pz);
      if (py <= surfY) {
        let lo = prevT;
        let hi = t;
        for (let b = 0; b < 4; b++) {
          const mid = (lo + hi) * 0.5;
          const my = oy + dy * mid;
          if (my <= terrain.getWalkableY(ox + dx * mid, my + 1.5, oz + dz * mid)) hi = mid;
          else lo = mid;
        }
        if (hi < bestDist) bestDist = hi;
        break;
      }
      prevT = t;
    }

    return bestDist;
  }

  /** GPU-composited zero-reflow marker placement with numeric 0.5px dirty check (ZERO string allocs when steady!) */
  private setMarkerPos(el: HTMLElement, x: number, y: number): void {
    const rx = Math.round(x * 2) * 0.5;
    const ry = Math.round(y * 2) * 0.5;
    const prev = this.markerPosCache.get(el);
    if (!prev) {
      this.markerPosCache.set(el, { x: rx, y: ry });
      el.style.transform = `translate3d(${rx}px, ${ry}px, 0px) translate(-50%, -100%)`;
    } else if (prev.x !== rx || prev.y !== ry) {
      prev.x = rx;
      prev.y = ry;
      el.style.transform = `translate3d(${rx}px, ${ry}px, 0px) translate(-50%, -100%)`;
    }
  }

  private getMarkerStyle(
    el: HTMLElement
  ): {
    disp: string;
    op: string;
    z: string;
    tf: string;
    sk: string;
    vid: string;
    vdist: number;
    rTag?: HTMLSpanElement;
    rFill?: HTMLDivElement;
  } {
    let s = this.markerStyleCache.get(el);
    if (!s) {
      s = { disp: '', op: '', z: '', tf: '', sk: '', vid: '', vdist: -1 };
      this.markerStyleCache.set(el, s);
    }
    return s;
  }

  private setMarkerDisplay(el: HTMLElement, disp: string): void {
    const s = this.getMarkerStyle(el);
    if (s.disp !== disp) {
      s.disp = disp;
      el.style.display = disp;
    }
  }

  private setMarkerOpacity(el: HTMLElement, op: string): void {
    const s = this.getMarkerStyle(el);
    if (s.op !== op) {
      s.op = op;
      el.style.opacity = op;
    }
  }

  private setMarkerZ(el: HTMLElement, z: string): void {
    const s = this.getMarkerStyle(el);
    if (s.z !== z) {
      s.z = z;
      el.style.zIndex = z;
    }
  }

  private setFlagTransform(el: HTMLElement, tf: string): void {
    const s = this.getMarkerStyle(el);
    if (s.tf !== tf) {
      s.tf = tf;
      el.style.transform = tf;
    }
  }

  /** Main per-frame Combat HUD update (100% cached DOM refs — ZERO per-frame getElementById or layout reflows!) */
  public updateCombatHUD(
    dt: number,
    fps: number,
    conquest: ConquestMode,
    playerObj: ObjectiveState | null,
    player: PlayerController,
    terrain: TerrainSystem,
    destruction: DestructionSystem,
    ai: AISystem,
    vehicles: VehicleSystem,
    camera: Camera,
    incomingMissileDist = -1,
    audio?: AudioManager,
    remotePlayer?: RemotePlayer | null,
    gameMode: GameMode = 'conquest',
    duelElapsedSec = 0
  ): void {
    this.losSimTimeSec += dt;
    const e = this.el;

    // Hitmarker & banner timers
    if (this.hitmarkerTimer > 0) {
      this.hitmarkerTimer -= dt;
      if (this.hitmarkerTimer <= 0) this.hitmarkerEl.classList.add('hidden');
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.bannerPriorityActive = false;
        this.setToggle(e.centerBanner, 'hidden', true);
      }
    }

    // Concussion Flash decay (dirty-checked!)
    if (this.concussionFlash > 0) {
      this.concussionFlash = Math.max(0, this.concussionFlash - dt * 1.45);
    }
    const flOp = this.concussionFlash > 0.005 ? this.concussionFlash.toFixed(3) : '0';
    if (flOp !== this.lastFlashOp) {
      this.lastFlashOp = flOp;
      this.flashOverlay.style.opacity = flOp;
    }

    if (this.impactFrameTimer > 0) {
      this.impactFrameTimer = Math.max(0, this.impactFrameTimer - dt);
    }
    const impOp =
      this.impactFrameTimer > 0.002 ? Math.min(1, this.impactFrameTimer / Math.max(0.02, this.impactFrameDur)).toFixed(3) : '0';
    if (impOp !== this.lastImpactOp) {
      this.lastImpactOp = impOp;
      this.impactFrameOverlay.style.opacity = impOp;
    }

    // Screen Damage & Suppression Vignettes (dirty-checked for zero redundant CSSOM mutations at 240 FPS!)
    const lowHpFactor = player.alive && player.hp < 35 ? (1 - player.hp / 35) * 0.65 : 0;
    const dmgOp = Math.min(0.92, Math.max(player.damageFlash * 0.75, lowHpFactor)).toFixed(3);
    if (dmgOp !== this.lastDmgVigOp) {
      this.lastDmgVigOp = dmgOp;
      this.damageVig.style.opacity = dmgOp;
    }
    const supOp = Math.min(0.85, player.suppression * 0.8).toFixed(3);
    if (supOp !== this.lastSupVigOp) {
      this.lastSupVigOp = supOp;
      this.suppressVig.style.opacity = supOp;
    }

    // Exact pixel-locked Compass Tape driven by actual active camera forward direction (zero-GC getForwardRayToRef!)
    camera.getForwardRayToRef(this.tmpRay, 1);
    const camFwd = this.tmpRay.direction;
    const camYaw = Math.atan2(camFwd.x, camFwd.z);
    const deg = (((camYaw * 180) / Math.PI) % 360 + 360) % 360;
    this.setText(this.compassDegEl, `${Math.round(deg).toString().padStart(3, '0')}°`);
    const pxOffset = -(960 + 20 + (deg / 360) * 960);
    const compassTx = `translateX(${pxOffset.toFixed(1)}px)`;
    if (compassTx !== this.lastCompassTx) {
      this.lastCompassTx = compassTx;
      this.compassTapeEl.style.transform = compassTx;
    }

    // 4-Slot Multi-Directional SVG Damage Wedges (tracks up to 4 simultaneous incoming fire bearings cleanly!)
    for (let wi = 0; wi < 4; wi++) {
      const dSlot = player.damageIndicators[wi];
      const wedge = e.dmgWedges[wi];
      if (dSlot && dSlot.timer > 0 && player.alive) {
        const wOp = Math.min(1, dSlot.timer / Math.max(0.25, dSlot.maxTimer * 0.65)).toFixed(2);
        if (wOp !== this.lastWedgeOp[wi]) {
          this.lastWedgeOp[wi] = wOp;
          wedge.setAttribute('opacity', wOp);
        }
        const relDeg = (((dSlot.worldYaw - camYaw) * 180) / Math.PI).toFixed(1);
        const wTf = `rotate(${relDeg} 90 90)`;
        if (wTf !== this.lastWedgeTf[wi]) {
          this.lastWedgeTf[wi] = wTf;
          wedge.setAttribute('transform', wTf);
        }
      } else if (this.lastWedgeOp[wi] !== '0') {
        this.lastWedgeOp[wi] = '0';
        wedge.setAttribute('opacity', '0');
      }
    }

    // Match Timer & FPS (live elapsed MM:SS in 1v1 Duel; countdown in Conquest)
    const clockSec = gameMode === 'duel_1v1' ? Math.max(0, duelElapsedSec) : Math.max(0, conquest.timeRemaining);
    const mins = Math.floor(clockSec / 60);
    const secs = Math.floor(clockSec % 60);
    this.setText(e.hudTimer, `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`);
    this.setText(e.hudFps, `${Math.round(fps)} FPS`);

    // Tickets & Objective Strip
    this.setText(e.hudTicketsUs, String(Math.round(conquest.tickets.US)));
    this.setText(e.hudTicketsRu, String(Math.round(conquest.tickets.RU)));
    const barUsW = `${((conquest.tickets.US / STARTING_TICKETS) * 100).toFixed(1)}%`;
    if (barUsW !== this.lastBarUsW) {
      this.lastBarUsW = barUsW;
      e.hudBarUs.style.width = barUsW;
    }
    const barRuW = `${((conquest.tickets.RU / STARTING_TICKETS) * 100).toFixed(1)}%`;
    if (barRuW !== this.lastBarRuW) {
      this.lastBarRuW = barRuW;
      e.hudBarRu.style.width = barRuW;
    }

    const objStrip = e.hudObjectives;
    if (objStrip.children.length !== conquest.objectives.length) {
      objStrip.innerHTML = conquest.objectives.map((o) => `<div class="obj-pill" data-id="${o.def.id}">${o.def.id}</div>`).join('');
    }
    for (let i = 0; i < conquest.objectives.length; i++) {
      const o = conquest.objectives[i];
      const pill = objStrip.children[i] as HTMLElement;
      const cls = `obj-pill ${o.owner === 'US' ? 'us' : o.owner === 'RU' ? 'ru' : ''} ${o.contested ? 'contested' : ''}`;
      if (pill.className !== cls) pill.className = cls;
    }

    // Keep Killcam / Death Recap overlay crisp & uncluttered while dead!
    if (this.deathRecapActive || !player.alive) {
      this.setToggle(this.worldMarkersEl, 'hidden', true);
      if (e.minimapShell) this.setToggle(e.minimapShell, 'hidden', true);
      this.setToggle(this.sniperOpticReadoutEl, 'hidden', true);
      this.setToggle(this.tankOpticEl, 'hidden', true);
      this.setToggle(this.tank3pHudEl, 'hidden', true);
      this.setToggle(e.tank3pCompass, 'hidden', true);
      this.setToggle(this.jeepHudEl, 'hidden', true);
      this.setToggle(e.jeepDash, 'hidden', true);
      this.setToggle(e.jeep1pBadge, 'hidden', true);
      this.setToggle(this.navalHudEl, 'hidden', true);
      this.setToggle(this.fpvDroneHudEl, 'hidden', true);
      this.setToggle(e.navalDash, 'hidden', true);
      this.setToggle(e.navalVesselTag, 'hidden', true);
      this.setToggle(e.subDepthLadder, 'hidden', true);
      this.setToggle(e.navalRangePill, 'hidden', true);
      this.setToggle(this.heliHudEl, 'hidden', true);
      this.setToggle(e.heliAirframeTag, 'hidden', true);
      this.setToggle(e.vehVitals, 'hidden', true);
      this.setToggle(e.infVitals, 'hidden', true);
      this.setToggle(e.airstrikeReadyBadge, 'hidden', true);
      this.setToggle(e.c4ArmedBadge, 'hidden', true);
      this.setToggle(e.vehRwrAlert, 'hidden', true);
      this.setToggle(e.aimLockBanner, 'hidden', true);
      this.setToggle(e.capBanner, 'hidden', true);
      this.setToggle(e.centerBanner, 'hidden', true);
      this.setToggle(e.interactPrompt, 'hidden', true);
      this.setToggle(e.lockDiamond, 'hidden', true);
      this.setToggle(e.missileLockHud, 'hidden', true);
      this.setToggle(e.airborneChuteBadge, 'hidden', true);
      if (e.quickControls) this.setToggle(e.quickControls, 'hidden', true);
      if (this.lastCrosshairOp !== '0') {
        this.lastCrosshairOp = '0';
        e.crosshair.style.opacity = '0';
      }
      return;
    }
    this.setToggle(this.worldMarkersEl, 'hidden', false);
    if (e.minimapShell) this.setToggle(e.minimapShell, 'hidden', false);

    // Active Vehicle & Optic Classification: M98B uses 3D hollowed scope + numeric readout; all other weapons use 3D sights!
    const v = player.currentVehicle;
    const activeWep = player.getActiveWeapon();
    const sniper3dScoped = Boolean(!v && player.isAds && !player.isReloading && (activeWep.scopeType === 'sniper' || activeWep.isScoped));
    const fpvDroneOn = Boolean(v && (player.isFpvDroneActive || player.fpvHoldCamTimer > 0));
    const isHeavyGround = Boolean(
      v && !fpvDroneOn && (v.type === 'tank' || v.type === 'drone_carrier' || v.type === 'icbm_carrier')
    );
    const tankOpticOn = Boolean(isHeavyGround && v?.isFirstPersonCam);
    const tank3pOn = Boolean(isHeavyGround && !v?.isFirstPersonCam);
    const jeepHudOn = Boolean(v && !fpvDroneOn && v.type === 'jeep');
    const jeep1pOn = Boolean(jeepHudOn && v?.isFirstPersonCam);
    const navalHudOn = Boolean(v && !fpvDroneOn && isNavalVehicle(v.type));
    const naval1pOn = Boolean(navalHudOn && v?.isFirstPersonCam);
    const heliHudOn = Boolean(v && !fpvDroneOn && isAirVehicle(v.type));

    // Universal Military 8–14 µm LWIR FLIR Thermal Overlay (Scope, 3rd Person, Infantry & FPV Drones!)
    const flirActive = player.isThermalActive();
    const flirIsScoped = Boolean(
      (v && !fpvDroneOn && v.isFirstPersonCam) || (!v && !fpvDroneOn && player.isAds)
    );
    this.setToggle(e.flirOverlay, 'hidden', !flirActive);
    this.setToggle(e.flirOverlay, 'flir-bhot', flirActive && player.thermalPolarity === 'bhot');
    this.setToggle(e.flirOverlay, 'flir-unobstructed', flirActive && !flirIsScoped);
    if (flirActive) {
      const flirVehName = fpvDroneOn
        ? 'FPV DRONE SEEKER'
        : v
        ? v.isFirstPersonCam
          ? `${v.name} SCOPE`
          : `${v.name} (3P)`
        : player.isAds
        ? 'INFANTRY OPTIC'
        : 'INFANTRY THERMAL';
      this.setText(e.flirVehicleTag, `${flirVehName} // LWIR 8-14µm`);
      this.setText(e.flirPolarityTag, player.thermalPolarity === 'bhot' ? 'BHOT [Y]' : 'WHOT [Y]');
      this.setText(
        e.flirZoomTag,
        fpvDroneOn
          ? '1.0X • SMOKE-PEN • NUC OK'
          : v
          ? v.isFirstPersonCam
            ? `${player.vehicleOpticZoom.toFixed(1)}X • SMOKE-PEN • NUC OK`
            : '3RD-PERSON • SMOKE-PEN • NUC OK'
          : player.isAds
          ? `${player.scopeZoom.toFixed(1)}X • SMOKE-PEN • NUC OK`
          : '1.0X • SMOKE-PEN • NUC OK'
      );
    }

    // Jupiter 2011 Odyssey 9 Zero-G EVA Space Suit Visor
    this.setToggle(e.spacesuitVisor, 'hidden', !player.inZeroGShip);
    if (player.inZeroGShip) {
      const evaSpd = Math.hypot(player.velocity.x, player.velocity.y, player.velocity.z);
      this.setText(e.evaVelReadout, `RCS VEL ${evaSpd.toFixed(1)} M/S`);
    }

    // Vehicle Radar Warning Receiver (RWR) Alert when a guided missile is homing on player's vehicle!
    if (v && incomingMissileDist >= 0) {
      const urgent = incomingMissileDist < 85;
      const cmLabel =
        isAirVehicle(v.type) ? 'FLARES' : v.type === 'submarine' ? 'DECOY' : 'SMOKE';
      this.setToggle(e.vehRwrAlert, 'hidden', false);
      this.setToggle(e.vehRwrAlert, 'urgent', urgent);
      this.setText(e.vehRwrText, `MISSILE INBOUND (${Math.round(incomingMissileDist)}M) — [X] ${cmLabel}`);
      this.rwrAudioTimer -= dt;
      if (this.rwrAudioTimer <= 0) {
        this.rwrAudioTimer = urgent ? 0.24 : 0.48;
        audio?.playRwrAlert(urgent);
      }
    } else {
      this.setToggle(e.vehRwrAlert, 'hidden', true);
      this.rwrAudioTimer = 0;
    }

    // Pointer-Lock Tactical Pill (context-aware for infantry, zero-G EVA, ground, air, naval & direct FPV goggles!)
    const showAimLock = !player.pointerLocked && this.bannerTimer <= 0;
    this.setToggle(e.aimLockBanner, 'hidden', !showAimLock);
    this.setToggle(e.aimLockBanner, 'in-optic', tankOpticOn || flirActive);
    if (showAimLock) {
      const aimHint = player.inZeroGShip
        ? 'ODYSSEY 9 ZERO-G  •  [WASD] THRUST  •  [SPACE/CTRL] UP/DN  •  [Q/E] ROLL  •  [LMB] FIRE  •  [B] ESCAPE POD'
        : fpvDroneOn
        ? 'CLICK TO LOCK AIM  •  [MOUSE] 360° STEER  •  [W/S] SPEED  •  [C] 3P/1P  •  [T] FLIR  •  [LMB/SPACE] DETONATE  •  [RMB/E] ABORT'
        : v?.type === 'icbm_carrier'
        ? 'CLICK TO LOCK AIM  •  [LMB] TACTICAL NUKE TARGETING UI  •  [C] 1P/3P  •  [T] FLIR'
        : v?.type === 'drone_carrier'
        ? 'CLICK TO LOCK AIM  •  [LMB] PILOT FPV  •  [RMB] PILOT 3X SWARM  •  [C] 1P/3P  •  [T] FLIR'
        : v?.type === 'tank'
        ? 'CLICK SCREEN TO LOCK AIM  •  [C] 1P/3P  •  [T] FLIR  •  [ALT] 360°  •  [SCROLL] ZOOM'
        : v?.type === 'jet'
        ? 'CLICK TO LOCK AIM  •  [W/S] THR  •  [SHIFT] HIGH-ALPHA  •  [T] FLIR  •  [ALT] 360°  •  [C] CAM'
        : v?.type === 'helicopter'
        ? 'CLICK TO LOCK AIM  •  [SHIFT/CTRL] COLL  •  [W/S/A/D] CYCLIC  •  [T] FLIR  •  [H] HOVER  •  [ALT] 360°'
        : v?.type === 'submarine'
        ? 'CLICK TO LOCK AIM  •  [SHIFT/CTRL] ASCEND/DIVE  •  [C] PERISCOPE  •  [T] FLIR  •  [LMB] TORP  •  [RMB] VLS'
        : v?.type === 'drone_mothership'
        ? 'CLICK TO LOCK AIM  •  [LMB] PILOT 18X SWARM  •  [RMB] PILOT 30X MEGA  •  [C] 1P FCS  •  [T] FLIR'
        : v?.type === 'warship'
        ? `CLICK TO LOCK AIM  •  [LMB] ${v.homeTeam === 'RU' ? '100MM' : '127MM'}  •  [RMB] CIWS  •  [C] 1P FCS  •  [T] FLIR  •  [ALT] 360°`
        : v?.type === 'patrol_boat'
        ? 'CLICK TO LOCK AIM  •  [SHIFT] WATERJET  •  [LMB] 25MM  •  [RMB] TWIN .50  •  [T] FLIR  •  [C] 1P'
        : v
        ? 'CLICK SCREEN TO LOCK AIM  •  [C] 1P/3P  •  [T] FLIR  •  [ALT] 360°  •  [SCROLL] ZOOM'
        : 'CLICK SCREEN TO LOCK MOUSE AIM  •  [V] TOGGLE ADS  •  [SCROLL] SCOPE ZOOM  •  [P] PAUSE';
      this.setText(e.aimLockText, aimHint);
    }

    // Objective Capture Banner when standing inside a flag zone
    const capBannerVisible = Boolean(playerObj && this.bannerTimer <= 0 && !fpvDroneOn && !player.inZeroGShip);
    if (capBannerVisible && playerObj) {
      const hasVehTopTag = tankOpticOn || jeep1pOn || heliHudOn || navalHudOn || flirActive;
      this.setToggle(e.capBanner, 'hidden', false);
      this.setToggle(e.capBanner, 'below-aim-banner', showAimLock && !hasVehTopTag);
      this.setToggle(e.capBanner, 'in-optic', hasVehTopTag);
      this.setText(e.capFlagId, playerObj.def.id);
      this.setText(e.capFlagName, playerObj.def.name);
      this.setText(
        e.capStatus,
        playerObj.contested
          ? 'CONTESTED'
          : playerObj.owner === player.stats.team && Math.abs(playerObj.progress) >= 99
          ? 'SECURED'
          : 'CAPTURING'
      );
      const capW = `${(((playerObj.progress + 100) / 200) * 100).toFixed(1)}%`;
      if (capW !== this.lastCapFillW) {
        this.lastCapFillW = capW;
        e.capFill.style.width = capW;
      }
      const capBg = playerObj.progress >= 0 ? '#38bdf8' : '#ff5a36';
      if (capBg !== this.lastCapFillBg) {
        this.lastCapFillBg = capBg;
        e.capFill.style.background = capBg;
      }
      this.setText(e.capUs, `US ${playerObj.usCount}`);
      this.setText(e.capRu, `RU ${playerObj.ruCount}`);
    } else {
      this.setToggle(e.capBanner, 'hidden', true);
    }

    // Minimap Sector Label
    if (player.inZeroGShip) {
      this.setText(e.hudSector, 'ODYSSEY 9 // ZERO-G BAY');
    } else if (fpvDroneOn) {
      this.setText(
        e.hudSector,
        player.fpvHoldCamTimer > 0
          ? 'FPV IMPACT CAM'
          : player.fpvDroneTelemetry?.isClusterSwarm
          ? 'FPV CLUSTER SWARM'
          : 'FPV LIVE LINK'
      );
    } else if (player.ceilingSlowFactor < 0.92 && player.ceilingSlowFactor <= player.borderSlowFactor + 0.01) {
      this.setText(e.hudSector, `CEILING DAMPING ${Math.round(player.ceilingSlowFactor * 100)}%`);
    } else if (player.borderSlowFactor < 0.92) {
      this.setText(e.hudSector, `BORDER DAMPING ${Math.round(player.borderSlowFactor * 100)}%`);
    } else if (v?.type === 'submarine' && v.subDepth > 1.2) {
      this.setText(
        e.hudSector,
        v.subDepth <= 6.2 ? `PERISCOPE -${v.subDepth.toFixed(1)}M` : `SUBMERGED -${v.subDepth.toFixed(1)}M`
      );
    } else if (!v && player.isSwimming) {
      const seaShort =
        ACTIVE_MAP.biome === 'arctic'
          ? 'ARCTIC STRAIT'
          : ACTIVE_MAP.biome === 'desert'
          ? 'CRIMSON GULF'
          : 'OPEN STRAIT';
      this.setText(e.hudSector, `SWIM • ${seaShort}`);
    } else if (v && player.isFreeLooking) {
      this.setText(e.hudSector, '360° FREE-LOOK ORBIT');
    } else if (!v && player.isParachuting) {
      this.setText(e.hudSector, 'PARACHUTE DESCENT');
    } else if (!v && !player.grounded && player.freefallAltitude > 4.0) {
      this.setText(e.hudSector, 'FREEFALL — [SPACE] CHUTE');
    } else if (playerObj && this.bannerTimer <= 0) {
      this.setText(e.hudSector, `${playerObj.def.id} // ${playerObj.def.shortName}`);
    } else {
      const islId = terrain.getIslandIdAt(player.position.x, player.position.z);
      if (islId) {
        const isl = terrain.getNearestIsland(player.position.x, player.position.z);
        this.setText(e.hudSector, isl.name);
      } else {
        this.setText(e.hudSector, ACTIVE_MAP.seaLabel);
      }
    }

    // Class Badge
    this.setText(e.hudClass, CLASSES[player.stats.classId].name);

    // Vehicle & Optic Telemetry Visibility Toggles (100% dirty-checked!)
    const subPeriscope1p = Boolean(navalHudOn && v && v.type === 'submarine' && v.isFirstPersonCam && v.subDepth <= 6.2);
    const subSonar1p = Boolean(navalHudOn && v && v.type === 'submarine' && v.isFirstPersonCam && v.subDepth > 6.2);
    this.setToggle(this.sniperOpticReadoutEl, 'hidden', !sniper3dScoped);
    this.setToggle(this.tankOpticEl, 'hidden', !tankOpticOn);
    this.setToggle(this.tankOpticEl, 'flir-active', Boolean(tankOpticOn && v?.isThermalOptic));
    this.setToggle(this.tank3pHudEl, 'hidden', !tank3pOn);
    this.setToggle(e.tank3pCompass, 'hidden', !tank3pOn);
    this.setToggle(this.jeepHudEl, 'hidden', !jeepHudOn);
    this.setToggle(this.jeepHudEl, 'jeep-1p', jeep1pOn);
    this.setToggle(e.jeepDash, 'hidden', !jeepHudOn);
    this.setToggle(this.navalHudEl, 'hidden', !navalHudOn);
    this.setToggle(this.navalHudEl, 'naval-1p', naval1pOn && v?.type !== 'submarine');
    this.setToggle(this.navalHudEl, 'naval-sub-periscope', subPeriscope1p);
    this.setToggle(this.navalHudEl, 'naval-sub-sonar', subSonar1p);
    this.setToggle(this.navalHudEl, 'flir-active', Boolean(naval1pOn && v?.isThermalOptic));
    this.setToggle(e.navalDash, 'hidden', !navalHudOn);
    this.setToggle(this.fpvDroneHudEl, 'hidden', !fpvDroneOn);
    this.setToggle(this.fpvDroneHudEl, 'signal-lost', Boolean(fpvDroneOn && player.fpvHoldCamTimer > 0));
    this.setToggle(this.heliHudEl, 'hidden', !heliHudOn);
    this.setToggle(this.heliHudEl, 'heli-1p', Boolean(heliHudOn && v?.isFirstPersonCam));

    // Never allow center alert banner to obstruct M98B Scope, 1P Optics, Air Avionics, or FPV Goggles!
    const suppressCenterBanner = sniper3dScoped || tankOpticOn || heliHudOn || jeep1pOn || naval1pOn || fpvDroneOn;
    if (suppressCenterBanner) {
      this.setToggle(e.centerBanner, 'hidden', true);
    }

    // Suppress top-center vehicle tags ONLY when #center-banner is actively visible in that top slot!
    const bannerShowing = this.bannerTimer > 0 && !suppressCenterBanner;
    this.setToggle(e.jeep1pBadge, 'hidden', !jeep1pOn);
    this.setToggle(e.heliAirframeTag, 'hidden', !heliHudOn);
    this.setToggle(e.navalVesselTag, 'hidden', !navalHudOn || (!naval1pOn && bannerShowing));

    // Hide infantry quick-controls strip whenever in ANY vehicle OR looking through M98B 3D Scope!
    if (e.quickControls) this.setToggle(e.quickControls, 'hidden', Boolean(v) || sniper3dScoped);

    // Generic Infantry Crosshair visibility & spread: hidden in ALL vehicles & ADS views (visible while swimming!)
    const hideCrosshair = Boolean(v) || sniper3dScoped || player.isAds;
    const chOp = hideCrosshair ? '0' : '1';
    if (chOp !== this.lastCrosshairOp) {
      this.lastCrosshairOp = chOp;
      e.crosshair.style.opacity = chOp;
    }
    if (!hideCrosshair) {
      const spreadPx = Math.round(6 + player.currentSpread * 420);
      if (spreadPx !== this.lastSpreadPx) {
        this.lastSpreadPx = spreadPx;
        e.crosshair.style.setProperty('--spread', `${spreadPx}px`);
      }
    }

    this.rangefinderTimer -= dt;
    const doRangePick = this.rangefinderTimer <= 0;
    const ranRangePick = doRangePick && (sniper3dScoped || tankOpticOn || (naval1pOn && !subSonar1p));
    if (ranRangePick) {
      this.rangefinderTimer = 0.12;
    }

    if (sniper3dScoped) {
      if (doRangePick) {
        const bestDist = this.measureRange(camera, player, terrain, destruction, ai, vehicles, 700, remotePlayer);
        this.cachedScopeRange = bestDist < 699 ? `${Math.round(bestDist)}m` : '---m';
      }
      this.setText(e.scopeZoom, `${player.scopeZoom.toFixed(1)}x`);
      this.setText(e.scopeRange, this.cachedScopeRange);
      this.setText(e.scopeBreath, player.isHoldingBreath ? 'BREATH STEADY ●' : 'HOLD [SHIFT] STEADY');
    }

    // Compact Seeker Lock Bar (FIM-92 Stinger / FGM-148 Javelin bottom bay / Aircraft Hold-RMB upper bay)
    const aircraftLocking = Boolean(v && isAirVehicle(v.type) && player.airLockHeld);
    const showMissileBar = (!v && Boolean(activeWep.lockTargets)) || aircraftLocking;
    this.setToggle(e.missileLockHud, 'hidden', !showMissileBar);
    this.setToggle(e.missileLockHud, 'air-seeker', aircraftLocking);
    if (showMissileBar) {
      const lState = player.lockState;
      const pct = Math.round(player.lockProgress * 100);
      if (aircraftLocking && v) {
        const seekerTag = v.type === 'jet' ? 'AGM-65 // SEEKER' : 'AGM-114 // SEEKER';
        this.setText(e.mlhWeapon, seekerTag);
        this.setText(
          e.mlhStatus,
          lState === 'locked'
            ? `LOCKED: ${player.lockTargetName} — REL [RMB]`
            : lState === 'locking'
            ? `LOCKING ${pct}% • ${player.lockTargetName}`
            : 'SEEKING — REL [RMB] UNGUIDED'
        );
      } else {
        const isStinger = activeWep.launcherKind === 'stinger';
        this.setText(e.mlhWeapon, isStinger ? 'FIM-92 STINGER // IR' : 'FGM-148 JAVELIN // CLU');
        this.setText(
          e.mlhStatus,
          lState === 'locked'
            ? `LOCKED: ${player.lockTargetName} — FIRE [LMB]`
            : lState === 'locking'
            ? `LOCKING ${pct}% • ${player.lockTargetName}`
            : isStinger
            ? 'SEEKING AIR (HELIS / JETS)'
            : 'SEEKING ARMOR / NAVAL'
        );
      }
      this.setToggle(e.missileLockHud, 'locking', lState === 'locking');
      this.setToggle(e.missileLockHud, 'locked', lState === 'locked');
      const mlhW = `${pct}%`;
      if (mlhW !== this.lastMlhLockW) {
        this.lastMlhLockW = mlhW;
        e.mlhFill.style.width = mlhW;
      }
    }

    // 3D Screen-Projected IR Seeker Lock-On Target Diamond (clamped away from Javelin CLU side readout!)
    const showLockDiamond =
      (!v || aircraftLocking) &&
      (player.lockState === 'locking' || player.lockState === 'locked') &&
      Boolean(player.lockTargetVehicleId);
    if (showLockDiamond) {
      camera.viewport.toGlobalToRef(this.viewportW, this.viewportH, this.tmpViewport);
      camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), this.tmpWmTransform);
      Vector3.ProjectToRef(player.lockTargetPos, Matrix.IdentityReadOnly, this.tmpWmTransform, this.tmpViewport, this.tmpWmProj);
      const inBounds =
        this.tmpWmProj.z >= 0 &&
        this.tmpWmProj.z <= 1 &&
        this.tmpWmProj.x >= 24 &&
        this.tmpWmProj.x <= this.viewportW - 24 &&
        this.tmpWmProj.y >= 24 &&
        this.tmpWmProj.y <= this.viewportH - 24;
      this.setToggle(e.lockDiamond, 'hidden', !inBounds);
      if (inBounds) {
        const lx = Math.round(this.tmpWmProj.x);
        const ly = Math.round(this.tmpWmProj.y);
        const ldTf = `translate3d(${lx}px, ${ly}px, 0px) translate(-50%, -35%)`;
        if (this.lastLockDiamondTf !== ldTf) {
          this.lastLockDiamondTf = ldTf;
          e.lockDiamond.style.transform = ldTf;
        }
        const isLocked = player.lockState === 'locked';
        this.setToggle(e.lockDiamond, 'locked', isLocked);
        this.setText(
          e.lockDiamondLabel,
          isLocked
            ? `LOCKED • ${player.lockTargetName} ${player.lockTargetDist}M`
            : `LOCK ${Math.round(player.lockProgress * 100)}% • ${player.lockTargetDist}M`
        );
      }
    } else {
      this.setToggle(e.lockDiamond, 'hidden', true);
    }

    // Momentum-Preserving Freefall & Optional Parachute Telemetry Badge
    const showAirborneBadge =
      !v &&
      !sniper3dScoped &&
      !player.grounded &&
      !player.isSwimming &&
      (player.isParachuting || player.freefallAltitude > 3.5);
    this.setToggle(e.airborneChuteBadge, 'hidden', !showAirborneBadge);
    if (showAirborneBadge) {
      const open = player.isParachuting;
      const danger = !open && player.velocity.y < -15.5 && player.freefallAltitude < 48;
      this.setToggle(e.airborneChuteBadge, 'chute-open', open);
      this.setToggle(e.airborneChuteBadge, 'danger', danger);
      this.setText(e.acbMode, open ? 'PARACHUTE OPEN' : danger ? 'PULL CHUTE!' : 'FREEFALL');
      this.setText(e.acbTelemetry, `${Math.round(player.freefallAltitude)}M AGL • ${player.freefallSpeedKmh} KM/H`);
      const hintKey = open ? 'open' : 'freefall';
      if (this.lastChuteHintMode !== hintKey) {
        this.lastChuteHintMode = hintKey;
        e.acbHint.innerHTML = open
          ? '[WASD] GLIDE • <b>[SPACE]</b> CUT CHUTE'
          : 'PRESS <b>[SPACE]</b> DEPLOY PARACHUTE';
      }
    }

    // ==================== TANK / DRONE CARRIER / ICBM TEL 1P GUNNER OPTIC (DAYLIGHT & LWIR FLIR) ====================
    if (v && (v.type === 'tank' || v.type === 'drone_carrier' || v.type === 'icbm_carrier')) {
      const isDroneCarrier = v.type === 'drone_carrier';
      const isIcbmCarrier = v.type === 'icbm_carrier';
      const isRuVeh = v.homeTeam === 'RU' || v.name.includes('T-90') || v.name.includes('TYPHOON') || v.name.includes('TOPOL');
      const shellCal = isRuVeh ? '125MM' : '120MM';
      if (isIcbmCarrier) {
        this.setText(e.tankOpticTitle, isRuVeh ? 'RT-2PM2 TOPOL-M // ICBM FCS' : 'STRATEGIC ICBM TEL // LAUNCH FCS');
        this.setText(e.tankOpticShellLbl, 'STRATEGIC ICBM');
        this.setText(e.tankOpticCoaxLbl, '5X MIRV SALVO');
        this.setText(e.tankOpticCtrlHint, '[LMB] LAUNCH ICBM • [RMB] 5X MIRV');
      } else if (isDroneCarrier) {
        this.setText(e.tankOpticTitle, isRuVeh ? 'TYPHOON FPV // DRONE FCS' : 'M-SHORAD FPV // DRONE FCS');
        this.setText(e.tankOpticShellLbl, 'FPV KAMIKAZE DRONE');
        this.setText(e.tankOpticCoaxLbl, '3X FPV SWARM');
        this.setText(e.tankOpticCtrlHint, '[LMB] PILOT FPV • [RMB] PILOT 3X');
      } else {
        this.setText(e.tankOpticTitle, isRuVeh ? 'T-90AM // FCS' : 'M1A2 ABRAMS // FCS');
        this.setText(e.tankOpticShellLbl, `${shellCal} APFSDS-T`);
        this.setText(e.tankOpticCoaxLbl, '7.62 COAX LMG');
        this.setText(e.tankOpticCtrlHint, `[LMB] ${shellCal} • [RMB] COAX`);
      }
    }
    if (tankOpticOn && v) {
      const isDroneCarrier = v.type === 'drone_carrier';
      const isIcbmCarrier = v.type === 'icbm_carrier';
      this.setText(e.tankOpticZoom, `ZOOM: ${player.vehicleOpticZoom.toFixed(1)}X`);

      const reloadFrac = Math.max(0, Math.min(1, 1 - v.primaryCooldown / v.primaryReloadTime));
      const reloadW = `${Math.round(reloadFrac * 100)}%`;
      if (reloadW !== this.lastTankReloadW) {
        this.lastTankReloadW = reloadW;
        e.tankReloadFill.style.width = reloadW;
      }
      this.setToggle(e.tankReloadFill, 'reloading', v.primaryCooldown > 0);
      this.setText(e.tankShellReady, v.primaryCooldown <= 0 ? 'READY' : `LOAD ${v.primaryCooldown.toFixed(1)}S`);
      this.setText(
        e.tankOpticMode,
        v.isThermalOptic
          ? `LWIR FLIR // ${player.thermalPolarity === 'bhot' ? 'BLACK-HOT' : 'WHITE-HOT'}`
          : 'DAYLIGHT TELEMETRY'
      );

      if (isDroneCarrier || isIcbmCarrier) {
        const secDur = isIcbmCarrier ? 8.5 : 4.2;
        const salvoFrac = Math.max(0, Math.min(1, 1 - v.secondaryCooldown / secDur));
        const salvoW = `${Math.round(salvoFrac * 100)}%`;
        if (salvoW !== this.lastTankOpticCoaxW) {
          this.lastTankOpticCoaxW = salvoW;
          e.tankOpticCoaxFill.style.width = salvoW;
        }
        const salvoCooling = v.secondaryCooldown > 0;
        this.setToggle(e.tankOpticCoaxFill, 'warm', salvoCooling);
        this.setToggle(e.tankOpticCoaxFill, 'overheat', false);
        this.setToggle(e.tankOpticCoaxStatus, 'warm', salvoCooling);
        this.setToggle(e.tankOpticCoaxStatus, 'overheat', false);
        this.setText(e.tankOpticCoaxStatus, salvoCooling ? `${v.secondaryCooldown.toFixed(1)}S` : 'READY');
      } else {
        const coaxHeat = Math.max(0, Math.min(1, v.secondaryHeat));
        const coaxW = `${Math.round(coaxHeat * 100)}%`;
        if (coaxW !== this.lastTankOpticCoaxW) {
          this.lastTankOpticCoaxW = coaxW;
          e.tankOpticCoaxFill.style.width = coaxW;
        }
        const coaxWarm = !v.secondaryOverheated && coaxHeat >= 0.55;
        this.setToggle(e.tankOpticCoaxFill, 'warm', coaxWarm);
        this.setToggle(e.tankOpticCoaxFill, 'overheat', v.secondaryOverheated);
        this.setToggle(e.tankOpticCoaxStatus, 'warm', coaxWarm);
        this.setToggle(e.tankOpticCoaxStatus, 'overheat', v.secondaryOverheated);
        this.setText(e.tankOpticCoaxStatus, v.secondaryOverheated ? 'OVERHEAT' : coaxHeat >= 0.15 ? `${Math.round(coaxHeat * 100)}%` : 'COOL');
      }

      const spdKmh = v.speedKmh;
      this.setText(e.tankOpticSpeed, String(Math.round(Math.abs(spdKmh))).padStart(2, '0'));
      const isRev = spdKmh < -1.5 || (Math.abs(spdKmh) < 2 && v.throttleInput < -0.15);
      const isFwd = !isRev && (spdKmh > 1.5 || v.throttleInput > 0.15);
      this.setText(e.tankOpticGear, isRev ? 'REV' : isFwd ? 'FWD' : 'NEUT');
      this.setClass(e.tankOpticGear, isRev ? 'gear-pill rev' : isFwd ? 'gear-pill fwd' : 'gear-pill neut');
      const tankOptSmokeReady = v.cmCooldown <= 0;
      this.setText(e.tankOpticSmoke, tankOptSmokeReady ? '[X] SMOKE' : `SMK ${Math.ceil(v.cmCooldown)}S`);
      this.setClass(e.tankOpticSmoke, tankOptSmokeReady ? 'smoke-pill ready' : 'smoke-pill cooling');

      const relDeg = ((v.turretYaw - v.yaw) * 180) / Math.PI;
      const tankTf = `rotate(${relDeg.toFixed(1)} 40 40)`;
      if (tankTf !== this.lastTankTurretTf) {
        this.lastTankTurretTf = tankTf;
        e.tankTurretSvg.setAttribute('transform', tankTf);
      }
      if (doRangePick) {
        const bestDist = this.measureRange(camera, player, terrain, destruction, ai, vehicles, 700, remotePlayer);
        this.cachedTankRange = bestDist < 699 ? `${Math.round(bestDist)}M` : '---M';
      }
      this.setText(e.tankOpticRange, `RNG: ${this.cachedTankRange}`);
    }

    // ==================== TANK / DRONE CARRIER / ICBM TEL 3P COMMANDER HUD & TELEMETRY STRIP ====================
    if (tank3pOn && v) {
      const isDroneCarrier = v.type === 'drone_carrier';
      const isIcbmCarrier = v.type === 'icbm_carrier';
      const isRuTank = v.homeTeam === 'RU' || v.name.includes('T-90');
      const shellCal = isIcbmCarrier ? 'ICBM' : isDroneCarrier ? 'PILOT FPV' : isRuTank ? '125MM' : '120MM';
      const reloadFrac = Math.max(0, Math.min(1, 1 - v.primaryCooldown / v.primaryReloadTime));
      const isReloading = v.primaryCooldown > 0;

      if (this.lastTankLmbCal !== shellCal) {
        this.lastTankLmbCal = shellCal;
        e.tank3pLmbHint.innerHTML = `<b>LMB</b> ${shellCal}`;
        e.tank3pRmbHint.innerHTML = isIcbmCarrier
          ? '<b>RMB</b> 5X MIRV'
          : isDroneCarrier
          ? '<b>RMB</b> PILOT 3X'
          : '<b>RMB</b> COAX';
      }
      this.setText(
        e.tank3pShellLbl,
        isIcbmCarrier ? 'STRATEGIC ICBM' : isDroneCarrier ? 'FPV KAMIKAZE DRONE' : `${shellCal} APFSDS-T`
      );
      this.setText(e.tank3pCoaxLbl, isIcbmCarrier ? '5X MIRV SALVO' : isDroneCarrier ? '3X FPV SWARM' : '7.62 COAX');

      const ringOff = ((1 - reloadFrac) * 175.93).toFixed(1);
      if (ringOff !== this.lastTank3pRingOff) {
        this.lastTank3pRingOff = ringOff;
        e.tank3pReloadRing.style.strokeDashoffset = ringOff;
      }
      this.setToggle(e.tank3pReloadRing, 'reloading', isReloading);
      this.setToggle(e.tank3pReloadRing, 'ready', !isReloading);
      this.setToggle(e.tank3pReticleStatus, 'reloading', isReloading);
      this.setText(
        e.tank3pReticleStatus,
        isReloading
          ? `LOAD ${v.primaryCooldown.toFixed(1)}S`
          : isIcbmCarrier
          ? 'ICBM RDY'
          : isDroneCarrier
          ? 'FPV RDY'
          : `${shellCal} RDY`
      );
      this.setToggle(e.tank3pReticleCoax, 'hidden', isDroneCarrier || isIcbmCarrier || !v.secondaryOverheated);

      const relDeg = (((v.turretYaw - v.yaw) * 180) / Math.PI + 540) % 360 - 180;
      const tank3pTf = `rotate(${relDeg.toFixed(1)} 40 40)`;
      if (tank3pTf !== this.lastTank3pTurretTf) {
        this.lastTank3pTurretTf = tank3pTf;
        e.tank3pTurretSvg.setAttribute('transform', tank3pTf);
      }
      const sign = relDeg > 1 ? '+' : relDeg < -1 ? '-' : '';
      this.setText(e.tank3pDeg, `${sign}${Math.round(Math.abs(relDeg)).toString().padStart(2, '0')}°`);

      const spdKmh = v.speedKmh;
      this.setText(e.tank3pSpeed, String(Math.round(Math.abs(spdKmh))).padStart(2, '0'));
      const isRev = spdKmh < -1.5 || (Math.abs(spdKmh) < 2 && v.throttleInput < -0.15);
      const isFwd = !isRev && (spdKmh > 1.5 || v.throttleInput > 0.15);
      const tankDrifting = Math.abs(v.slipAngleDeg) > 12 && Math.abs(spdKmh) > 14;
      this.setText(
        e.tank3pGear,
        tankDrifting ? `DRIFT ${Math.round(Math.abs(v.slipAngleDeg))}°` : isRev ? 'REV' : isFwd ? 'FWD' : 'NEUT'
      );
      this.setClass(
        e.tank3pGear,
        tankDrifting ? 'gear-pill turbo' : isRev ? 'gear-pill rev' : isFwd ? 'gear-pill fwd' : 'gear-pill neut'
      );
      const tank3pSmokeReady = v.cmCooldown <= 0;
      this.setText(e.tank3pSmoke, tank3pSmokeReady ? '[X] SMOKE' : `SMK ${Math.ceil(v.cmCooldown)}S`);
      this.setClass(e.tank3pSmoke, tank3pSmokeReady ? 'smoke-pill ready' : 'smoke-pill cooling');
      this.setToggle(e.tank3pWater, 'hidden', !v.inDeepWater);

      const reloadW = `${Math.round(reloadFrac * 100)}%`;
      if (reloadW !== this.lastTank3pReloadW) {
        this.lastTank3pReloadW = reloadW;
        e.tank3pReloadFill.style.width = reloadW;
      }
      this.setToggle(e.tank3pReloadFill, 'reloading', isReloading);
      this.setText(e.tank3pShellStatus, isReloading ? `LOAD ${v.primaryCooldown.toFixed(1)}S` : 'READY');
      this.setClass(e.tank3pShellStatus, isReloading ? 't3p-val reloading' : 't3p-val ready');

      if (isDroneCarrier || isIcbmCarrier) {
        const secDur = isIcbmCarrier ? 8.5 : 4.2;
        const salvoFrac = Math.max(0, Math.min(1, 1 - v.secondaryCooldown / secDur));
        const salvoW = `${Math.round(salvoFrac * 100)}%`;
        if (salvoW !== this.lastTank3pCoaxW) {
          this.lastTank3pCoaxW = salvoW;
          e.tank3pCoaxFill.style.width = salvoW;
        }
        const salvoCooling = v.secondaryCooldown > 0;
        this.setToggle(e.tank3pCoaxFill, 'warm', salvoCooling);
        this.setToggle(e.tank3pCoaxFill, 'overheat', false);
        this.setText(e.tank3pCoaxStatus, salvoCooling ? `${v.secondaryCooldown.toFixed(1)}S` : 'READY');
        this.setClass(e.tank3pCoaxStatus, salvoCooling ? 't3p-val warm' : 't3p-val ready');
      } else {
        const coaxHeat = Math.max(0, Math.min(1, v.secondaryHeat));
        const coaxW = `${Math.round(coaxHeat * 100)}%`;
        if (coaxW !== this.lastTank3pCoaxW) {
          this.lastTank3pCoaxW = coaxW;
          e.tank3pCoaxFill.style.width = coaxW;
        }
        const coaxWarm = !v.secondaryOverheated && coaxHeat >= 0.55;
        this.setToggle(e.tank3pCoaxFill, 'warm', coaxWarm);
        this.setToggle(e.tank3pCoaxFill, 'overheat', v.secondaryOverheated);
        this.setText(e.tank3pCoaxStatus, v.secondaryOverheated ? 'OVERHEAT' : coaxHeat >= 0.15 ? `${Math.round(coaxHeat * 100)}%` : 'COOL');
        this.setClass(e.tank3pCoaxStatus, v.secondaryOverheated ? 't3p-val overheat' : coaxWarm ? 't3p-val warm' : 't3p-val');
      }
    }

    // ==================== TACTICAL SCOUT HUMVEE / GAZ TIGR HUD (3P & 1P) ====================
    if (jeepHudOn && v) {
      if (v.isFirstPersonCam) {
        this.setText(e.jeep1pBadge, `${v.name} // 1P .50 CAL GUNNER SIGHT`);
      }

      const hmgHeat = Math.max(0, Math.min(1, v.secondaryHeat));
      const hmgW = `${Math.round(hmgHeat * 100)}%`;
      const hmgWarm = !v.secondaryOverheated && hmgHeat >= 0.55;
      if (hmgW !== this.lastJeepHeatW) {
        this.lastJeepHeatW = hmgW;
        e.jeepReticleHeatFill.style.width = hmgW;
        e.jeepHeatFill.style.width = hmgW;
      }
      this.setToggle(e.jeepReticleHeatFill, 'warm', hmgWarm);
      this.setToggle(e.jeepReticleHeatFill, 'overheat', v.secondaryOverheated);
      this.setToggle(e.jeepReticleHeatLabel, 'warm', hmgWarm);
      this.setToggle(e.jeepReticleHeatLabel, 'overheat', v.secondaryOverheated);
      this.setText(
        e.jeepReticleHeatLabel,
        v.secondaryOverheated ? 'OVERHEAT!' : hmgWarm ? `HOT ${Math.round(hmgHeat * 100)}%` : hmgHeat >= 0.12 ? `.50 CAL ${Math.round(hmgHeat * 100)}%` : '.50 CAL COOL'
      );
      this.setToggle(e.jeepHeatFill, 'warm', hmgWarm);
      this.setToggle(e.jeepHeatFill, 'overheat', v.secondaryOverheated);
      this.setText(e.jeepHeatStatus, v.secondaryOverheated ? 'OVERHEAT' : hmgHeat >= 0.15 ? `${Math.round(hmgHeat * 100)}%` : 'COOL');
      this.setClass(e.jeepHeatStatus, v.secondaryOverheated ? 't3p-val overheat' : hmgWarm ? 't3p-val warm' : 't3p-val');

      const relDeg = (((v.turretYaw - v.yaw) * 180) / Math.PI + 540) % 360 - 180;
      const jeepTf = `rotate(${relDeg.toFixed(1)} 40 40)`;
      if (jeepTf !== this.lastJeepTurretTf) {
        this.lastJeepTurretTf = jeepTf;
        e.jeepTurretSvg.setAttribute('transform', jeepTf);
      }
      const sign = relDeg > 1 ? '+' : relDeg < -1 ? '-' : '';
      this.setText(e.jeepTurretDeg, `${sign}${Math.round(Math.abs(relDeg)).toString().padStart(2, '0')}°`);

      const spdKmh = v.speedKmh;
      this.setText(e.jeepSpeed, String(Math.round(Math.abs(spdKmh))).padStart(2, '0'));
      const jeepDrifting = Math.abs(v.slipAngleDeg) > 12 && Math.abs(spdKmh) > 14;
      if (jeepDrifting) {
        this.setText(e.jeepGear, `DRIFT ${Math.round(Math.abs(v.slipAngleDeg))}°`);
        this.setClass(e.jeepGear, 'gear-pill turbo');
      } else if (v.isBoosting) {
        this.setText(e.jeepGear, 'TURBO');
        this.setClass(e.jeepGear, 'gear-pill turbo');
      } else {
        const isRev = spdKmh < -1.5 || (Math.abs(spdKmh) < 2 && v.throttleInput < -0.15);
        const isFwd = !isRev && (spdKmh > 1.5 || v.throttleInput > 0.15);
        this.setText(e.jeepGear, isRev ? 'R' : isFwd ? 'D' : 'N');
        this.setClass(e.jeepGear, isRev ? 'gear-pill rev' : isFwd ? 'gear-pill fwd' : 'gear-pill neut');
      }

      const smokeReady = v.cmCooldown <= 0;
      this.setText(e.jeepSmokeStatus, smokeReady ? '[X] SMOKE' : `SMK ${Math.ceil(v.cmCooldown)}S`);
      this.setClass(e.jeepSmokeStatus, smokeReady ? 'smoke-pill ready' : 'smoke-pill cooling');

      const boost = Math.max(0, Math.min(1, v.boostEnergy));
      const boostW = `${Math.round(boost * 100)}%`;
      if (boostW !== this.lastJeepBoostW) {
        this.lastJeepBoostW = boostW;
        e.jeepBoostFill.style.width = boostW;
      }
      this.setToggle(e.jeepBoostFill, 'boosting', v.isBoosting);
      this.setToggle(e.jeepBoostFill, 'low', !v.isBoosting && boost < 0.25);
      this.setText(e.jeepBoostStatus, v.isBoosting ? 'BOOST!' : boost >= 0.99 ? 'READY' : `${Math.round(boost * 100)}%`);
      this.setClass(e.jeepBoostStatus, v.isBoosting ? 't3p-val boosting' : 't3p-val boost');
    }

    // ==================== NAVAL FLEET COMMAND HUD (PATROL BOAT, WARSHIP, MOTHERSHIP & SUBMARINE) ====================
    if (navalHudOn && v) {
      const isBoat = v.type === 'patrol_boat';
      const isSub = v.type === 'submarine';
      const isMothership = v.type === 'drone_mothership';
      const isRu = v.homeTeam === 'RU';

      const navalCtrlKey = `${v.type}_${isRu ? 'ru' : 'us'}`;
      if (this.lastNavalCtrlMode !== navalCtrlKey) {
        this.lastNavalCtrlMode = navalCtrlKey;
        if (isBoat) {
          e.navalCtrlBar.innerHTML =
            '<span><b>WASD</b> HELM</span><span><b>SHIFT</b> WATERJET</span><span><b>LMB</b> 25MM</span><span><b>RMB</b> TWIN .50</span><span><b>C</b> 1P/3P</span><span><b>T</b> FLIR</span><span><b>X</b> SMOKE</span><span><b>E</b> EXIT</span>';
        } else if (isSub) {
          e.navalCtrlBar.innerHTML =
            '<span><b>WASD</b> HELM</span><span><b>SHIFT/CTRL</b> DIVE</span><span><b>LMB</b> TORP</span><span><b>RMB</b> VLS</span><span><b>C</b> SCOPE</span><span><b>T</b> FLIR</span><span><b>X</b> DECOY</span><span><b>E</b> EXIT</span>';
        } else if (isMothership) {
          e.navalCtrlBar.innerHTML =
            '<span><b>WASD</b> HELM</span><span><b>LMB</b> PILOT 18X</span><span><b>RMB</b> PILOT 30X MEGA</span><span><b>C</b> 1P/3P</span><span><b>T</b> FLIR</span><span><b>ALT</b> 360°</span><span><b>X</b> SMOKE</span><span><b>E</b> EXIT</span>';
        } else {
          e.navalCtrlBar.innerHTML = `<span><b>WASD</b> HELM</span><span><b>LMB</b> ${isRu ? '100MM' : '127MM'}</span><span><b>RMB</b> CIWS</span><span><b>C</b> 1P/3P</span><span><b>T</b> FLIR</span><span><b>ALT</b> 360°</span><span><b>SCROLL</b> ZOOM</span><span><b>X</b> SMOKE</span><span><b>E</b> EXIT</span>`;
        }
      }

      // Vessel Header Tag (context-aware for 1P Periscope / Deep Sonar / FLIR!)
      const opticSuffix = v.isFirstPersonCam
        ? isSub
          ? v.subDepth <= 6.2
            ? v.isThermalOptic
              ? `PERISCOPE FLIR ${player.vehicleOpticZoom.toFixed(1)}X`
              : `PERISCOPE OPTIC ${player.vehicleOpticZoom.toFixed(1)}X`
            : 'DEEP SONAR VIEWPORT'
          : isMothership
          ? v.isThermalOptic
            ? `FLIR SWARM FCS ${player.vehicleOpticZoom.toFixed(1)}X`
            : `1P SWARM FCS ${player.vehicleOpticZoom.toFixed(1)}X`
          : v.isThermalOptic
          ? `FLIR FCS ${player.vehicleOpticZoom.toFixed(1)}X`
          : `1P NAVAL FCS ${player.vehicleOpticZoom.toFixed(1)}X`
        : isBoat
        ? 'FAST ATTACK CRAFT'
        : isSub
        ? 'ATTACK SUBMARINE'
        : isMothership
        ? 'DRONE MOTHERSHIP // CLUSTER SWARM'
        : isRu
        ? 'GUIDED MISSILE CORVETTE'
        : 'AEGIS DESTROYER';
      this.setText(e.navalVesselTag, `${v.name} // ${opticSuffix}`);

      // Live Naval 1P Optical Laser Rangefinder (Warship FCS & Submarine Periscope!)
      const showNavalRange = naval1pOn && !subSonar1p;
      this.setToggle(e.navalRangePill, 'hidden', !showNavalRange);
      if (showNavalRange) {
        if (doRangePick) {
          const bestDist = this.measureRange(camera, player, terrain, destruction, ai, vehicles, 850, remotePlayer);
          this.cachedNavalRange = bestDist < 849 ? `${Math.round(bestDist)}M` : '---M';
        }
        this.setText(e.navalRangePill, `RNG ${this.cachedNavalRange}`);
      }

      // Bearing SVG & Speed in Knots
      const relDeg = (((v.turretYaw - v.yaw) * 180) / Math.PI + 540) % 360 - 180;
      const navalTf = `rotate(${relDeg.toFixed(1)} 40 40)`;
      if (navalTf !== this.lastNavalTurretTf) {
        this.lastNavalTurretTf = navalTf;
        e.navalTurretSvg.setAttribute('transform', navalTf);
      }
      const sign = relDeg > 1 ? '+' : relDeg < -1 ? '-' : '';
      this.setText(e.navalAzTitle, isSub ? 'SCOPE AZ' : isMothership ? 'SWARM AZ' : 'TURRET AZ');
      this.setText(e.navalTurretDeg, `${sign}${Math.round(Math.abs(relDeg)).toString().padStart(2, '0')}°`);

      const kts = Math.round(Math.abs(v.speedKmh) * 0.54);
      this.setText(e.navalSpeed, String(kts).padStart(2, '0'));
      const isRev = v.speedKmh < -1.5 || (Math.abs(v.speedKmh) < 2 && v.throttleInput < -0.15);
      const isFwd = !isRev && (v.speedKmh > 1.5 || v.throttleInput > 0.15);
      if (v.isBoosting) {
        this.setText(e.navalGear, 'FLANK');
        this.setClass(e.navalGear, 'gear-pill turbo');
      } else {
        this.setText(e.navalGear, isRev ? 'ASTERN' : isFwd ? 'AHEAD' : 'STOP');
        this.setClass(e.navalGear, isRev ? 'gear-pill rev' : isFwd ? 'gear-pill fwd' : 'gear-pill neut');
      }

      const navalCmReady = v.cmCooldown <= 0;
      this.setText(
        e.navalSmokeStatus,
        navalCmReady ? (isSub ? '[X] DECOY' : '[X] SMOKE') : `${isSub ? 'DCY' : 'SMK'} ${Math.ceil(v.cmCooldown)}S`
      );
      this.setClass(e.navalSmokeStatus, navalCmReady ? 'smoke-pill ready' : 'smoke-pill cooling');

      // Submarine Live Depth Readout & Vertical Depth Ladder (0m Surface -> -6m VLS Envelope -> -20m Abyss)
      this.setToggle(e.navalDepthPill, 'hidden', !isSub);
      this.setToggle(e.navalDepthBadge, 'hidden', !isSub);
      this.setToggle(e.subDepthLadder, 'hidden', !isSub);
      if (isSub) {
        const dStr =
          v.subDepth < 0.8
            ? 'SURFACE 0.0M'
            : v.subDepth <= 6.2
            ? `PERISCOPE -${v.subDepth.toFixed(1)}M`
            : `SUBMERGED -${v.subDepth.toFixed(1)}M`;
        this.setText(e.navalDepthPill, dStr);
        this.setToggle(e.navalDepthPill, 'deep', v.subDepth > 6.2);
        this.setText(
          e.navalDepthBadge,
          v.subDepth < 0.8 ? 'SURF' : v.subDepth <= 6.2 ? `-${v.subDepth.toFixed(0)}M` : `DEEP -${v.subDepth.toFixed(0)}M`
        );
        const cursorTop = `${Math.max(0, Math.min(100, (v.subDepth / 20) * 100)).toFixed(1)}%`;
        if (cursorTop !== this.lastSubCursorTop) {
          this.lastSubCursorTop = cursorTop;
          e.subDepthCursor.style.top = cursorTop;
        }
        this.setText(e.subDepthCursorVal, `${v.subDepth > 0.05 ? '-' : ''}${v.subDepth.toFixed(1)}M`);
        const vlsOk = v.subDepth <= 6.0;
        this.setText(e.subVlsZonePill, vlsOk ? 'VLS READY' : 'VLS LOCKED');
        this.setClass(e.subVlsZonePill, vlsOk ? 'vls-ok' : 'vls-locked');
      }

      // Primary & Secondary Naval Weapons Telemetry
      if (isBoat) {
        const heat = Math.max(0, Math.min(1, v.secondaryHeat));
        const heatW = `${Math.round(heat * 100)}%`;
        if (heatW !== this.lastNavalPriW) {
          this.lastNavalPriW = heatW;
          e.navalPriFill.style.width = heatW;
        }
        this.setText(e.navalPriLbl, '25MM BARREL HEAT');
        this.setText(e.navalPriStatus, v.secondaryOverheated ? 'OVERHEAT' : heat > 0.15 ? `${Math.round(heat * 100)}%` : 'COOL');
        this.setClass(e.navalPriStatus, v.secondaryOverheated ? 't3p-val overheat' : 't3p-val ready');
        this.setToggle(e.navalPriFill, 'reloading', v.secondaryOverheated);
        this.setText(e.navalReticleStatus, v.secondaryOverheated ? '25MM OVERHEAT' : '25MM / .50 RDY');
        this.setToggle(e.navalReticleStatus, 'reloading', v.secondaryOverheated);

        const boost = Math.max(0, Math.min(1, v.boostEnergy));
        const boostW = `${Math.round(boost * 100)}%`;
        if (boostW !== this.lastNavalSecW) {
          this.lastNavalSecW = boostW;
          e.navalSecFill.style.width = boostW;
        }
        this.setText(e.navalSecLbl, 'WATERJET [SHIFT]');
        this.setText(e.navalSecStatus, v.isBoosting ? 'FLANK!' : `${Math.round(boost * 100)}%`);
        this.setClass(e.navalSecStatus, v.isBoosting ? 't3p-val boosting' : 't3p-val boost');
        this.setToggle(e.navalSecFill, 'warm', false);
        this.setToggle(e.navalSecFill, 'overheat', false);
      } else if (isSub) {
        const torpFrac = Math.max(0, Math.min(1, 1 - v.primaryCooldown / v.primaryReloadTime));
        const torpW = `${Math.round(torpFrac * 100)}%`;
        if (torpW !== this.lastNavalPriW) {
          this.lastNavalPriW = torpW;
          e.navalPriFill.style.width = torpW;
        }
        const reloading = v.primaryCooldown > 0;
        const torpName = isRu ? 'UGST TORPEDO' : 'MK-48 TORPEDO';
        this.setText(e.navalPriLbl, torpName);
        this.setText(e.navalPriStatus, reloading ? `TUBE ${v.primaryCooldown.toFixed(1)}S` : 'READY');
        this.setClass(e.navalPriStatus, reloading ? 't3p-val reloading' : 't3p-val ready');
        this.setToggle(e.navalPriFill, 'reloading', reloading);
        this.setText(e.navalReticleStatus, reloading ? `TORP ${v.primaryCooldown.toFixed(1)}S` : `${isRu ? 'UGST' : 'MK-48'} RDY`);
        this.setToggle(e.navalReticleStatus, 'reloading', reloading);

        const vlsPct = Math.round((v.rocketsAmmo / Math.max(1, v.maxRockets)) * 100);
        const vlsW = `${vlsPct}%`;
        if (vlsW !== this.lastNavalSecW) {
          this.lastNavalSecW = vlsW;
          e.navalSecFill.style.width = vlsW;
        }
        const canVls = v.subDepth <= 6.0;
        this.setText(e.navalSecLbl, isRu ? 'KALIBR VLS' : 'TOMAHAWK VLS');
        this.setText(e.navalSecStatus, !canVls ? 'TOO DEEP' : `${v.rocketsAmmo}/${v.maxRockets}`);
        this.setClass(e.navalSecStatus, !canVls ? 't3p-val warm' : 't3p-val boost');
        this.setToggle(e.navalSecFill, 'warm', !canVls);
        this.setToggle(e.navalSecFill, 'overheat', false);
      } else if (isMothership) {
        // Drone Mothership (18x FPV Cluster-Bomb Swarm & 30x Mega Saturation Cluster Swarm)
        const swarmFrac = Math.max(0, Math.min(1, 1 - v.primaryCooldown / v.primaryReloadTime));
        const swarmW = `${Math.round(swarmFrac * 100)}%`;
        if (swarmW !== this.lastNavalPriW) {
          this.lastNavalPriW = swarmW;
          e.navalPriFill.style.width = swarmW;
        }
        const reloading = v.primaryCooldown > 0;
        this.setText(e.navalPriLbl, '18X FPV CLUSTER SWARM');
        this.setText(e.navalPriStatus, reloading ? `LOAD ${v.primaryCooldown.toFixed(1)}S` : 'READY');
        this.setClass(e.navalPriStatus, reloading ? 't3p-val reloading' : 't3p-val ready');
        this.setToggle(e.navalPriFill, 'reloading', reloading);
        this.setText(e.navalReticleStatus, reloading ? `SWARM ${v.primaryCooldown.toFixed(1)}S` : '18X SWARM RDY');
        this.setToggle(e.navalReticleStatus, 'reloading', reloading);

        const megaFrac = Math.max(0, Math.min(1, 1 - v.secondaryCooldown / 5.5));
        const megaW = `${Math.round(megaFrac * 100)}%`;
        if (megaW !== this.lastNavalSecW) {
          this.lastNavalSecW = megaW;
          e.navalSecFill.style.width = megaW;
        }
        const megaCooling = v.secondaryCooldown > 0;
        this.setText(e.navalSecLbl, '30X MEGA CLUSTER');
        this.setText(e.navalSecStatus, megaCooling ? `LOAD ${v.secondaryCooldown.toFixed(1)}S` : 'READY');
        this.setClass(e.navalSecStatus, megaCooling ? 't3p-val warm' : 't3p-val boost');
        this.setToggle(e.navalSecFill, 'warm', megaCooling);
        this.setToggle(e.navalSecFill, 'overheat', false);
      } else {
        // Warship (Arleigh Burke DDG / Steregushchiy DDG)
        const gunCal = isRu ? '100MM' : '127MM';
        const gunFrac = Math.max(0, Math.min(1, 1 - v.primaryCooldown / v.primaryReloadTime));
        const gunW = `${Math.round(gunFrac * 100)}%`;
        if (gunW !== this.lastNavalPriW) {
          this.lastNavalPriW = gunW;
          e.navalPriFill.style.width = gunW;
        }
        const reloading = v.primaryCooldown > 0;
        this.setText(e.navalPriLbl, `${gunCal} DECK GUN`);
        this.setText(e.navalPriStatus, reloading ? `LOAD ${v.primaryCooldown.toFixed(1)}S` : 'READY');
        this.setClass(e.navalPriStatus, reloading ? 't3p-val reloading' : 't3p-val ready');
        this.setToggle(e.navalPriFill, 'reloading', reloading);
        this.setText(e.navalReticleStatus, reloading ? `LOAD ${v.primaryCooldown.toFixed(1)}S` : `${gunCal} RDY`);
        this.setToggle(e.navalReticleStatus, 'reloading', reloading);

        const ciwsHeat = Math.max(0, Math.min(1, v.secondaryHeat));
        const ciwsW = `${Math.round(ciwsHeat * 100)}%`;
        if (ciwsW !== this.lastNavalSecW) {
          this.lastNavalSecW = ciwsW;
          e.navalSecFill.style.width = ciwsW;
        }
        const warm = !v.secondaryOverheated && ciwsHeat >= 0.55;
        this.setText(e.navalSecLbl, isRu ? '30MM AK-630 CIWS' : '20MM PHALANX CIWS');
        this.setText(e.navalSecStatus, v.secondaryOverheated ? 'OVERHEAT' : ciwsHeat >= 0.15 ? `${Math.round(ciwsHeat * 100)}%` : 'COOL');
        this.setClass(e.navalSecStatus, v.secondaryOverheated ? 't3p-val overheat' : warm ? 't3p-val warm' : 't3p-val');
        this.setToggle(e.navalSecFill, 'warm', warm);
        this.setToggle(e.navalSecFill, 'overheat', v.secondaryOverheated);
      }
    } else {
      this.setToggle(e.subDepthLadder, 'hidden', true);
      this.setToggle(e.navalRangePill, 'hidden', true);
    }

    // ==================== DIRECT-STEERED FPV DRONE GOGGLES OSD (UTG STYLE — ZERO PITCH LOCK!) ====================
    if (fpvDroneOn && v) {
      const t = player.fpvDroneTelemetry;
      if (player.fpvHoldCamTimer > 0) {
        this.setText(
          e.fpvLinkTag,
          player.fpvHoldCamIsCluster
            ? 'SIGNAL LOST // CLUSTER SWARM IMPACT'
            : 'SIGNAL LOST // IMPACT CONFIRMED'
        );
        this.setText(e.fpvModePill, `DETONATED — [RMB] RETURN (${player.fpvHoldCamTimer.toFixed(1)}S)`);
        this.setText(e.fpvSpd, '0 KM/H');
        this.setText(e.fpvAlt, 'IMPACT');
        this.setText(e.fpvExtraLbl, 'LINK');
        this.setText(e.fpvExtraVal, 'LOST');
        if (this.lastFpvHorizonTf !== 'rotate(0deg)') {
          this.lastFpvHorizonTf = 'rotate(0deg)';
          e.fpvHorizonLine.style.transform = 'rotate(0deg)';
        }
      } else if (t) {
        const totalDrones = Math.max(1, t.swarmRemaining);
        const linkLabel =
          t.isClusterSwarm && totalDrones >= 19
            ? `MEGA CLUSTER SWARM (${totalDrones}X) // LIVE LINK`
            : t.isClusterSwarm
            ? `FPV CLUSTER SWARM (${totalDrones}X) // LIVE LINK`
            : totalDrones > 1
            ? `${totalDrones}X FPV STRIKE FORMATION // LIVE LINK`
            : 'FPV KAMIKAZE // LIVE LINK';
        this.setText(e.fpvLinkTag, linkLabel);
        const camTag = player.fpvThirdPerson ? '3P CHASE [C]' : '1P FPV [C]';
        const flirTag = player.fpvThermalOn ? ` • ${player.thermalPolarity.toUpperCase()} [T]` : ' • [T] FLIR';
        this.setText(
          e.fpvModePill,
          player.isFreeLooking
            ? '360° ORBIT [ALT]'
            : t.phase === 'launch'
            ? 'LAUNCHING // CLIMB'
            : totalDrones > 1
            ? `${camTag}${flirTag} • DRONES: ${totalDrones} — [LMB] DETONATE`
            : `${camTag}${flirTag} — [LMB] DETONATE`
        );
        this.setText(e.fpvSpd, `${Math.round(t.speedKmh)} KM/H`);
        this.setText(e.fpvAlt, `${Math.max(0, Math.round(t.altM))} M`);
        const rngM = Math.round(Vector3.Distance(v.position, t.pos));
        this.setText(e.fpvRng, `${rngM} M`);
        if (t.isClusterSwarm || totalDrones > 1) {
          this.setText(e.fpvExtraLbl, 'SWARM');
          this.setText(e.fpvExtraVal, `${totalDrones} LEFT`);
        } else {
          this.setText(e.fpvExtraLbl, 'BATT');
          this.setText(e.fpvExtraVal, `${Math.max(0, Math.ceil(t.batterySec))}S`);
        }
        const pitchPx = Math.max(-10, Math.min(10, t.pitch * 12));
        const fpvHorizonTf = `rotate(${((t.roll * 180) / Math.PI).toFixed(1)}deg) translateY(${pitchPx.toFixed(1)}px)`;
        if (fpvHorizonTf !== this.lastFpvHorizonTf) {
          this.lastFpvHorizonTf = fpvHorizonTf;
          e.fpvHorizonLine.style.transform = fpvHorizonTf;
        }
      }
    }

    // ==================== ATTACK HELICOPTER & FIGHTER JET AVIONICS HUD ====================
    if (heliHudOn && v) {
      const isJet = v.type === 'jet';
      const isRuAir = v.homeTeam === 'RU' || v.name.includes('SU-35') || v.name.includes('MI-28');
      if (isJet) {
        this.setText(e.heliAirframeTag, isRuAir ? 'SU-35S FLANKER // IRBIS-E' : 'F-16C FIGHTING FALCON // APG-68');
        this.setText(e.heliCollLabel, 'THR');
        this.setText(e.heliWpnSecondaryTag, isRuAir ? 'KH-29' : 'AGM-65');
        this.setText(e.heliWpnPrimaryTag, isRuAir ? '30MM' : '20MM');
      } else {
        this.setText(e.heliAirframeTag, isRuAir ? 'MI-28N HAVOC // OPS-28' : 'AH-64D APACHE // IHADSS');
        this.setText(e.heliCollLabel, 'COLL');
        this.setText(e.heliWpnSecondaryTag, isRuAir ? 'S-8' : 'HYDRA');
        this.setText(e.heliWpnPrimaryTag, '30MM');
      }

      const desiredAirMode = `${isJet ? 'jet' : 'heli'}_${isRuAir ? 'ru' : 'us'}`;
      if (this.lastAirCtrlMode !== desiredAirMode) {
        this.lastAirCtrlMode = desiredAirMode;
        e.heliCtrlBar.innerHTML = isJet
          ? `<span><b>W/S</b> THR</span><span><b>A/D</b> ROLL</span><span><b>SHIFT</b> HI-A</span><span><b>ALT</b> 360°</span><span><b>LMB</b> ${isRuAir ? '30MM' : '20MM'}</span><span><b>RMB</b> LOCK/FIRE</span><span><b>C</b> CAM</span><span><b>E</b> EJECT</span>`
          : `<span><b>SHIFT/CTRL</b> COLL</span><span><b>WASD</b> CYC</span><span><b>ALT</b> 360°</span><span><b>LMB</b> 30MM</span><span><b>RMB</b> LOCK/FIRE</span><span><b>H</b> HVR</span><span><b>C</b> CAM</span><span><b>E</b> BAIL</span>`;
      }

      const spdKmh = Math.round(Math.abs(v.speedKmh));
      this.setText(e.heliSpd, String(spdKmh).padStart(3, '0'));
      const altAglRaw = v.position.y - Math.max(terrain.waterLevel, terrain.getHeightAt(v.position.x, v.position.z));
      const collTotal = Math.max(0, Math.min(1, v.flightThrottle));
      const collH = `${Math.round(collTotal * 100)}%`;
      if (collH !== this.lastHeliCollH) {
        this.lastHeliCollH = collH;
        e.heliCollFill.style.height = collH;
      }
      if (this.lastHeliCollB !== '0%') {
        this.lastHeliCollB = '0%';
        e.heliCollFill.style.bottom = '0%';
      }
      this.setToggle(e.heliCollFill, 'descend', altAglRaw > 1.8 && collTotal < 0.35);
      this.setText(e.heliCollVal, `${Math.round(collTotal * 100)}%`);

      const alt = Math.max(0, Math.round(altAglRaw));
      this.setText(e.heliAlt, String(alt).padStart(2, '0'));
      const vsi = v.verticalSpeed;
      this.setText(e.heliVsi, `${vsi >= 0 ? '+' : ''}${vsi.toFixed(1)}`);
      this.setToggle(e.heliVsi, 'sink', vsi < -1.5 && vsi >= -4.0);
      this.setToggle(e.heliVsi, 'danger', vsi < -4.0);
      const lowAltWarn = alt > 1.2 && alt < (isJet ? 18 : 12) && vsi < (isJet ? -4.5 : -2.5);
      this.setToggle(e.heliLowAltWarn, 'hidden', !lowAltWarn);

      const pitchShiftPx = Math.max(-34, Math.min(34, v.pitch * 68));
      const horizonTf = `rotate(${((-v.roll * 180) / Math.PI).toFixed(1)}deg) translateY(${pitchShiftPx.toFixed(1)}px)`;
      if (horizonTf !== this.lastHeliHorizonTf) {
        this.lastHeliHorizonTf = horizonTf;
        e.heliHorizon.style.transform = horizonTf;
      }

      if (v.rocketsAmmo !== this.lastHeliRocketsCount || v.maxRockets !== this.lastAirMaxRockets) {
        if (v.maxRockets !== this.lastAirMaxRockets) {
          e.heliRocketRack.style.gridTemplateColumns = `repeat(${Math.max(1, v.maxRockets)}, 1fr)`;
        }
        this.lastHeliRocketsCount = v.rocketsAmmo;
        this.lastAirMaxRockets = v.maxRockets;
        this.setText(e.heliRockets, `${v.rocketsAmmo}/${v.maxRockets}`);
        for (let i = 0; i < e.heliRocketPips.length; i++) {
          const pip = e.heliRocketPips[i];
          const vis = i < v.maxRockets;
          pip.style.display = vis ? '' : 'none';
          if (vis) this.setToggle(pip, 'loaded', i < v.rocketsAmmo);
        }
      }

      const canHeat = Math.max(0, Math.min(1, v.secondaryHeat));
      const canW = `${Math.round(canHeat * 100)}%`;
      if (canW !== this.lastHeliCannonHeatW) {
        this.lastHeliCannonHeatW = canW;
        e.heliCannonHeatFill.style.width = canW;
      }
      const canWarm = !v.secondaryOverheated && canHeat >= 0.55;
      this.setToggle(e.heliCannonHeatFill, 'warm', canWarm);
      this.setToggle(e.heliCannonHeatFill, 'overheat', v.secondaryOverheated);
      this.setToggle(e.heliCannonHeatStatus, 'warm', canWarm);
      this.setToggle(e.heliCannonHeatStatus, 'overheat', v.secondaryOverheated);
      this.setText(e.heliCannonHeatStatus, v.secondaryOverheated ? 'HOT!' : canWarm ? `${Math.round(canHeat * 100)}%` : 'RDY');

      this.setText(e.heliCam, v.isFirstPersonCam ? '1P COCKPIT [C]' : '3P CHASE [C]');
      this.setToggle(e.heliCam, 'active-mode', v.isFirstPersonCam);
      if (isJet) {
        this.setText(e.heliHover, v.highAlphaActive ? 'HIGH-ALPHA: ON' : 'HIGH-ALPHA [SHIFT]');
        this.setToggle(e.heliHover, 'active-mode', v.highAlphaActive);
        this.setToggle(e.heliHover, 'warn', false);
      } else {
        this.setText(e.heliHover, `HOVER: ${v.hoverAssist ? 'ON' : 'OFF'} [H]`);
        this.setToggle(e.heliHover, 'active-mode', v.hoverAssist);
        this.setToggle(e.heliHover, 'warn', !v.hoverAssist);
      }
      const flaresReady = v.cmCooldown <= 0;
      this.setText(e.heliFlare, flaresReady ? 'FLARES: RDY [X]' : `FLARES: ${Math.ceil(v.cmCooldown)}S`);
      this.setToggle(e.heliFlare, 'warn', !flaresReady);
    }

    // Bottom Right Tactical Infantry Callout Badges (Airstrike Ready & Armed C4)
    this.setToggle(e.airstrikeReadyBadge, 'hidden', Boolean(v) || !player.airstrikeReady);
    const armedC4 = !v ? player.armedC4Count : 0;
    this.setToggle(e.c4ArmedBadge, 'hidden', armedC4 <= 0);
    if (armedC4 > 0) {
      this.setText(e.c4ArmedText, `DETONATE C4 (x${armedC4})`);
    }

    // Bottom Right Vitals & Weapon
    this.setToggle(e.vehVitals, 'hidden', !v);
    this.setToggle(e.infVitals, 'hidden', Boolean(v));

    if (v) {
      const isRuVeh = v.homeTeam === 'RU' || v.name.includes('T-90');
      const tankCal = isRuVeh ? '125MM' : '120MM';
      this.setText(e.vehName, v.name);
      this.setText(
        e.vehSeat,
        v.type === 'jet'
          ? v.isFirstPersonCam
            ? '1P COCKPIT'
            : '3P PILOT'
          : v.type === 'helicopter'
          ? v.isFirstPersonCam
            ? '1P COCKPIT'
            : '3P PILOT / GUNNER'
          : v.type === 'submarine'
          ? v.isFirstPersonCam
            ? v.subDepth <= 6.2
              ? '1P PERISCOPE OPTIC'
              : '1P BOW SONAR'
            : 'SUB COMMANDER'
          : v.type === 'drone_mothership'
          ? fpvDroneOn
            ? 'FPV SWARM LEAD'
            : v.isFirstPersonCam
            ? v.isThermalOptic
              ? '1P FLIR SWARM FCS'
              : '1P SWARM FCS'
            : 'MOTHERSHIP CAPTAIN'
          : v.type === 'warship'
          ? v.isFirstPersonCam
            ? v.isThermalOptic
              ? isRuVeh
                ? '1P FLIR NAVAL FCS'
                : '1P FLIR AEGIS FCS'
              : '1P BRIDGE FCS'
            : isRuVeh
            ? 'CORVETTE CAPTAIN'
            : 'DESTROYER CAPTAIN'
          : v.type === 'patrol_boat'
          ? v.isFirstPersonCam
            ? '1P MK-38 GUNNER'
            : 'PATROL HELMSMAN'
          : v.type === 'jeep'
          ? v.isFirstPersonCam
            ? '1P .50 CAL GUNNER'
            : '3P SCOUT CREW'
          : v.type === 'icbm_carrier'
          ? v.isFirstPersonCam
            ? v.isThermalOptic
              ? '1P FLIR LAUNCH FCS'
              : '1P ICBM LAUNCH FCS'
            : '3P ICBM COMMANDER'
          : v.type === 'drone_carrier'
          ? fpvDroneOn
            ? 'FPV DRONE PILOT'
            : v.isFirstPersonCam
            ? v.isThermalOptic
              ? '1P FLIR DRONE FCS'
              : '1P DRONE FCS'
            : '3P FPV OPERATOR'
          : v.isFirstPersonCam
          ? v.isThermalOptic
            ? '1P FLIR OPTIC'
            : '1P GUNNER OPTIC'
          : '3P COMMANDER'
      );
      const pct = Math.max(0, Math.min(100, Math.round((v.hp / v.maxHp) * 100)));
      const vehArmorW = `${pct}%`;
      if (vehArmorW !== this.lastVehArmorW) {
        const snapArmor = pct <= 0 || this.lastVehArmorPct <= 0 || Math.abs(pct - this.lastVehArmorPct) >= 45;
        this.lastVehArmorW = vehArmorW;
        this.lastVehArmorPct = pct;
        if (snapArmor) {
          e.vehArmorFill.style.transition = 'none';
          e.vehArmorFill.style.width = vehArmorW;
          requestAnimationFrame(() => {
            e.vehArmorFill.style.transition = '';
          });
        } else {
          e.vehArmorFill.style.width = vehArmorW;
        }
      }
      this.setToggle(e.vehArmorFill, 'damaged', pct < 50 && pct >= 25);
      this.setToggle(e.vehArmorFill, 'critical', pct < 25);
      this.setText(e.vehArmorVal, vehArmorW);

      const hasDedicatedVehHud = tankOpticOn || tank3pOn || jeepHudOn || navalHudOn || heliHudOn || fpvDroneOn;
      this.setToggle(e.vehExtraRow, 'hidden', hasDedicatedVehHud);
      if (!hasDedicatedVehHud) {
        this.setText(
          e.vehAmmoPri,
          v.type === 'tank'
            ? v.primaryCooldown <= 0
              ? `${tankCal} READY`
              : `${tankCal} ${v.primaryCooldown.toFixed(1)}S`
            : '.50 CAL HMG RDY'
        );
        this.setText(
          e.vehCm,
          v.cmCooldown <= 0 ? '[X] SMOKE RDY' : `[X] ${Math.ceil(v.cmCooldown)}S`
        );
      }
    } else {
      const slot = player.getActiveSlot();
      const gDef = GADGET_DEFS[player.activeLoadout.gadgetId] ?? CLASSES[player.stats.classId].gadget;
      const isMelee = slot.def.category === 'melee';
      let hasLauncher = false;
      for (let si = 0; si < player.slots.length; si++) {
        if (player.slots[si].def.category === 'launcher') {
          hasLauncher = true;
          break;
        }
      }
      this.setText(e.weaponName, slot.def.name);
      const fireTag = isMelee
        ? 'SLASH [LMB] • STAB [RMB]'
        : player.isAdsToggled
        ? `${slot.def.fireMode} • ADS LOCK [V]`
        : slot.def.fireMode;
      this.setText(e.fireMode, fireTag);

      this.setToggle(e.hudReloadWrap, 'hidden', !player.isReloading || isMelee);
      if (player.isReloading && !isMelee) {
        const relPct = Math.max(0, Math.min(100, (1 - player.reloadTimer / Math.max(0.1, slot.def.reloadTime)) * 100));
        const relW = `${Math.round(relPct)}%`;
        if (relW !== this.lastReloadW) {
          this.lastReloadW = relW;
          e.hudReloadFill.style.width = relW;
        }
        this.setText(e.hudReloadTime, `${Math.max(0, player.reloadTimer).toFixed(1)}s`);
      }

      if (isMelee) {
        this.setText(e.ammoMag, '∞');
        this.setToggle(e.ammoMag, 'low', false);
        this.setText(e.ammoReserve, 'BLADE');
      } else {
        this.setText(e.ammoMag, String(slot.mag));
        const isLowAmmo = slot.def.magSize <= 1 ? slot.mag === 0 : slot.mag <= Math.ceil(slot.def.magSize * 0.25);
        this.setToggle(e.ammoMag, 'low', isLowAmmo);
        this.setText(e.ammoReserve, String(slot.reserve));
      }

      this.setToggle(e.hudSlots, 'has-launcher', hasLauncher);
      this.setToggle(e.slotGadgetItem, 'hidden', !hasLauncher);
      this.setText(e.slotNames[0], player.slots[0]?.def.shortName ?? '');
      this.setText(e.slotNames[1], player.slots[1]?.def.shortName ?? '');
      const gadgetCooling = player.gadgetCooldown > 0.05;
      const cdPct = gadgetCooling
        ? `${Math.max(0, Math.min(100, (player.gadgetCooldown / Math.max(1, gDef.cooldown)) * 100)).toFixed(0)}%`
        : '0%';
      const gadgetText = gadgetCooling
        ? `${Math.ceil(player.gadgetCooldown)}S`
        : hasLauncher
        ? `${gDef.shortName}×${player.gadgetCharges}`
        : `${gDef.shortName} x${player.gadgetCharges}`;
      if (hasLauncher) {
        this.setText(e.slotNames[2], player.slots[2]?.def.shortName ?? '');
        this.setText(e.slot4Name, gadgetText);
        if (this.lastSlot2CdH !== '0%') {
          this.lastSlot2CdH = '0%';
          e.slot2Cd.style.height = '0%';
        }
        if (this.lastSlot4CdH !== cdPct) {
          this.lastSlot4CdH = cdPct;
          e.slot4Cd.style.height = cdPct;
        }
        this.setToggle(e.slotItems[2], 'cooling', false);
        this.setToggle(e.slotGadgetItem, 'cooling', gadgetCooling);
      } else {
        this.setText(e.slotNames[2], gadgetText);
        if (this.lastSlot2CdH !== cdPct) {
          this.lastSlot2CdH = cdPct;
          e.slot2Cd.style.height = cdPct;
        }
        if (this.lastSlot4CdH !== '0%') {
          this.lastSlot4CdH = '0%';
          e.slot4Cd.style.height = '0%';
        }
        this.setToggle(e.slotItems[2], 'cooling', gadgetCooling);
        this.setToggle(e.slotGadgetItem, 'cooling', false);
      }
      this.setText(e.slotNames[3], `FRAG x${player.grenades}`);
      for (let idx = 0; idx < e.slotItems.length; idx++) {
        this.setToggle(e.slotItems[idx], 'active', idx === player.activeSlot);
      }

      const stanceKey: 'stand' | 'crouch' | 'swim' | 'chute' = player.isParachuting
        ? 'chute'
        : player.isSwimming
        ? 'swim'
        : player.isCrouching
        ? 'crouch'
        : 'stand';
      if (stanceKey !== this.lastStanceKey) {
        this.lastStanceKey = stanceKey;
        e.hudStanceSvg.innerHTML = STANCE_SVG_PATHS[stanceKey];
        this.setClass(e.hudStanceWrap, stanceKey);
        e.hudStanceWrap.title =
          stanceKey === 'chute'
            ? 'Parachuting'
            : stanceKey === 'swim'
            ? 'Swimming'
            : stanceKey === 'crouch'
            ? 'Crouching'
            : 'Standing';
      }

      const hpInt = Math.max(0, Math.min(100, Math.ceil(player.hp)));
      this.setText(e.healthVal, String(hpInt));
      const healthW = `${hpInt}%`;
      if (healthW !== this.lastHealthW) {
        const snapHp = hpInt <= 0 || this.lastHealthHp <= 0 || Math.abs(hpInt - this.lastHealthHp) >= 45;
        this.lastHealthW = healthW;
        this.lastHealthHp = hpInt;
        if (snapHp) {
          e.healthFill.style.transition = 'none';
          e.healthFill.style.width = healthW;
          requestAnimationFrame(() => {
            e.healthFill.style.transition = '';
          });
        } else {
          e.healthFill.style.width = healthW;
        }
      }
      this.setToggle(e.healthFill, 'critical', hpInt <= 30);
    }

    // Vehicle Interaction Prompt (HIJACK / CAPTURE / ENTER / BOARD) & Swimmer Pier Mantle Prompt!
    if (!v && !sniper3dScoped && !(showAirborneBadge && player.vehicleToggleCooldown > 0.05)) {
      const nearV = vehicles.getNearestEnterable(player.position);
      if (nearV) {
        this.setToggle(e.interactPrompt, 'hidden', false);
        if (e.interactKey) this.setText(e.interactKey, 'E');
        const enemyTeam: Team = player.stats.team === 'US' ? 'RU' : 'US';
        const verb =
          nearV.driverId && nearV.driverId !== 'player' && nearV.team === enemyTeam
            ? 'HIJACK'
            : nearV.team === enemyTeam
            ? 'CAPTURE'
            : isNavalVehicle(nearV.type)
            ? 'BOARD'
            : 'ENTER';
        const cdSuffix = player.vehicleToggleCooldown > 0.05 ? ` (${player.vehicleToggleCooldown.toFixed(1)}S)` : '';
        this.setText(e.interactText, `${verb} ${nearV.name}${cdSuffix}`);
      } else if (player.isSwimming && terrain.getNearPierClimbPoint(player.position.x, player.position.z)) {
        this.setToggle(e.interactPrompt, 'hidden', false);
        if (e.interactKey) this.setText(e.interactKey, 'SPACE');
        this.setText(e.interactText, 'CLIMB PIER');
      } else {
        this.setToggle(e.interactPrompt, 'hidden', true);
      }
    } else {
      this.setToggle(e.interactPrompt, 'hidden', true);
    }

    this.minimapTimer -= dt;
    if (this.minimapTimer <= 0 && !ranRangePick) {
      this.minimapTimer = 0.084;
      this.renderMinimap(player, camYaw, conquest, terrain, ai, vehicles, remotePlayer, gameMode);
    }
    this.renderWorldMarkers(
      camera,
      player,
      conquest,
      terrain,
      destruction,
      ai,
      vehicles,
      capBannerVisible,
      remotePlayer,
      gameMode
    );
  }

  private drawVehicleIcon(ctx: CanvasRenderingContext2D, x: number, y: number, type: VehicleType, color: string): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.strokeStyle = '#060c14';
    ctx.lineWidth = 1;
    if (type === 'tank') {
      ctx.fillRect(-5, -4, 10, 8);
      ctx.strokeRect(-5, -4, 10, 8);
      ctx.fillRect(-1.2, -9, 2.4, 6);
    } else if (type === 'icbm_carrier') {
      // Heavy 16x16 Topol-M ICBM TEL chassis + pointed ballistic missile canister
      ctx.fillRect(-4.2, -7.5, 8.4, 15);
      ctx.strokeRect(-4.2, -7.5, 8.4, 15);
      ctx.fillStyle = '#fca5a5';
      ctx.beginPath();
      ctx.moveTo(0, -10.5);
      ctx.lineTo(2.4, -4.5);
      ctx.lineTo(2.4, 5.5);
      ctx.lineTo(-2.4, 5.5);
      ctx.lineTo(-2.4, -4.5);
      ctx.closePath();
      ctx.fill();
    } else if (type === 'drone_carrier') {
      // Armored 6x6 drone carrier chassis + quadcopter launch pod diamond
      ctx.fillRect(-4.5, -5.5, 9, 11);
      ctx.strokeRect(-4.5, -5.5, 9, 11);
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.moveTo(0, -3.5);
      ctx.lineTo(3.2, 0);
      ctx.lineTo(0, 3.5);
      ctx.lineTo(-3.2, 0);
      ctx.closePath();
      ctx.fill();
    } else if (type === 'helicopter') {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-6, -6); ctx.lineTo(6, 6);
      ctx.moveTo(6, -6); ctx.lineTo(-6, 6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'jet') {
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.lineTo(2, -2);
      ctx.lineTo(8, 2);
      ctx.lineTo(8, 4);
      ctx.lineTo(2, 2.5);
      ctx.lineTo(3.5, 6.5);
      ctx.lineTo(0, 5.2);
      ctx.lineTo(-3.5, 6.5);
      ctx.lineTo(-2, 2.5);
      ctx.lineTo(-8, 4);
      ctx.lineTo(-8, 2);
      ctx.lineTo(-2, -2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (type === 'patrol_boat') {
      // Sleek fast-attack boat chevron hull
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(4.2, 2);
      ctx.lineTo(3.2, 6);
      ctx.lineTo(-3.2, 6);
      ctx.lineTo(-4.2, 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (type === 'drone_mothership') {
      // Wide flat-top amphibious drone carrier deck + starboard bridge island + flight centerline
      ctx.fillRect(-5.2, -9.5, 10.4, 19);
      ctx.strokeRect(-5.2, -9.5, 10.4, 19);
      ctx.fillStyle = '#0b141f';
      ctx.fillRect(1.8, -3.5, 2.6, 7);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(-2.0, -7.2, 1.4, 14.4);
    } else if (type === 'warship') {
      // Long stepped guided-missile destroyer hull + superstructure diamond
      ctx.beginPath();
      ctx.moveTo(0, -9);
      ctx.lineTo(4.2, -3);
      ctx.lineTo(4.2, 7.5);
      ctx.lineTo(-4.2, 7.5);
      ctx.lineTo(-4.2, -3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0b141f';
      ctx.fillRect(-1.8, -2.5, 3.6, 5);
    } else if (type === 'submarine') {
      // Elongated nuclear attack submarine hull + central conning sail
      ctx.beginPath();
      ctx.ellipse(0, 0, 3.4, 8.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(-1.3, -2.5, 2.6, 4.5);
    } else {
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.lineTo(4.5, 4);
      ctx.lineTo(-4.5, 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private minimapGlyphCanvas: HTMLCanvasElement | null = null;

  private ensureMinimapGlyphs(): HTMLCanvasElement {
    if (this.minimapGlyphCanvas) return this.minimapGlyphCanvas;
    const c = document.createElement('canvas');
    c.width = 160; // 8 cols x 20px (A, B, C, D, E, F, G, N)
    c.height = 60; // 3 rows x 20px (neutral, US, RU)
    const g = c.getContext('2d')!;
    const colors = ['#cbd5e1', '#38bdf8', '#ff5a36'];
    const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'bold 11px JetBrains Mono, monospace';
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 7; col++) {
        const cx = col * 20 + 10;
        const cy = row * 20 + 10;
        g.fillStyle = 'rgba(7, 12, 18, 0.86)';
        g.beginPath();
        g.arc(cx, cy, 8, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = colors[row];
        g.fillText(letters[col], cx, cy + 0.5);
      }
    }
    g.fillStyle = 'rgba(7, 12, 18, 0.90)';
    g.fillRect(7 * 20 + 3, 3, 14, 14);
    g.fillStyle = '#fbbf24';
    g.font = 'bold 10px JetBrains Mono, monospace';
    g.fillText('N', 7 * 20 + 10, 10.5);
    this.minimapGlyphCanvas = c;
    return c;
  }

  public forceMinimapRefresh(): void {
    this.minimapTimer = 0;
  }

  private renderMinimap(
    player: PlayerController,
    headingYaw: number,
    conquest: ConquestMode,
    terrain: TerrainSystem,
    ai: AISystem,
    vehicles: VehicleSystem,
    remotePlayer?: RemotePlayer | null,
    gameMode: GameMode = 'conquest'
  ): void {
    const ctx = this.minimapCtx;
    const S = this.minimapCanvas.width;
    const half = S * 0.5;
    const curV = player.currentVehicle;
    const fpvActive = Boolean(player.isFpvDroneActive && player.fpvDroneTelemetry);
    const refPos = fpvActive ? player.fpvDroneTelemetry!.pos : player.position;
    const myTeam = player.stats.team;
    const enemyTeam: Team = myTeam === 'US' ? 'RU' : 'US';
    const isDuel = gameMode === 'duel_1v1';
    const rangeMeters = fpvActive
      ? 320
      : curV && isAirVehicle(curV.type)
      ? 460
      : curV && isNavalVehicle(curV.type)
      ? 340
      : 220;
    const scale = half / rangeMeters;

    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = '#071c30';
    ctx.fillRect(0, 0, S, S);

    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(-headingYaw);

    // Draw real rotated 1760m bathymetric terrain, islands, shoals & bridges!
    const topo = this.ensureTopoCanvas(terrain);
    const mapPxSize = MAP_SIZE * scale;
    const oxMap = (-MAP_HALF - refPos.x) * scale;
    const oyMap = -(MAP_HALF - refPos.z) * scale;
    ctx.globalAlpha = 0.88;
    ctx.drawImage(topo, oxMap, oyMap, mapPxSize, mapPxSize);
    ctx.globalAlpha = 1.0;

    // Tactical range rings
    ctx.strokeStyle = 'rgba(180, 210, 238, 0.16)';
    ctx.lineWidth = 1;
    for (const r of [80, 160, 240]) {
      ctx.beginPath();
      ctx.arc(0, 0, r * scale, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Capture Objectives A–G (shown in Conquest; hidden in 1v1 Duel to keep radar razor-clean)
    const glyphs = this.ensureMinimapGlyphs();
    if (!isDuel) {
      for (const obj of conquest.objectives) {
        const ox = (obj.def.x - refPos.x) * scale;
        const oy = -(obj.def.z - refPos.z) * scale;
        ctx.strokeStyle = obj.owner === 'US' ? '#38bdf8' : obj.owner === 'RU' ? '#ff5a36' : '#cbd5e1';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(ox, oy, obj.def.radius * scale, 0, Math.PI * 2);
        ctx.stroke();

        const colIdx = obj.owner === 'US' ? 1 : obj.owner === 'RU' ? 2 : 0;
        const letterIdx = obj.def.id.charCodeAt(0) - 65; // 0..6 for A..G
        ctx.drawImage(glyphs, letterIdx * 20, colIdx * 20, 20, 20, ox - 10, oy - 10, 20, 20);
      }
    }

    const now = performance.now() * 0.001;

    if (!isDuel) {
      for (const bot of ai.bots) {
        if (!bot.alive || bot.vehicle) continue;
        const isSpotted = bot.spottedUntil > now || bot.muzzleTimer > 0;
        if (bot.stats.team === enemyTeam && !isSpotted) continue;
        const bx = (bot.position.x - refPos.x) * scale;
        const by = -(bot.position.z - refPos.z) * scale;
        if (Math.hypot(bx, by) > half * 1.35) continue;

        ctx.fillStyle = bot.stats.team === myTeam ? '#38bdf8' : '#ff5a36';
        ctx.beginPath();
        if (bot.stats.team === myTeam) {
          ctx.arc(bx, by, 3, 0, Math.PI * 2);
        } else {
          ctx.moveTo(bx, by - 4);
          ctx.lineTo(bx + 4, by + 3);
          ctx.lineTo(bx - 4, by + 3);
          ctx.closePath();
        }
        ctx.fill();
      }
    }

    // Live 1v1 P2P Rival radar contact (clamped to radar edge if farther away so 1v1 duels across 1760m always have bearing)
    if (isDuel && remotePlayer && remotePlayer.active && remotePlayer.alive && !remotePlayer.vehicle) {
      let rx = (remotePlayer.position.x - refPos.x) * scale;
      let ry = -(remotePlayer.position.z - refPos.z) * scale;
      const rLen = Math.hypot(rx, ry);
      const maxR = half - 8;
      if (rLen > maxR && rLen > 0.01) {
        rx = (rx / rLen) * maxR;
        ry = (ry / rLen) * maxR;
      }
      ctx.fillStyle = '#ff3b2f';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(rx, ry - 5.5);
      ctx.lineTo(rx + 5, ry);
      ctx.lineTo(rx, ry + 5.5);
      ctx.lineTo(rx - 5, ry);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    for (const veh of vehicles.vehicles) {
      if (!veh.alive) continue;
      const isRivalVeh = isDuel && veh.driverId === 'remote_peer';
      const detectR = isRivalVeh ? 9999 : isNavalVehicle(veh.type) ? 185 : 125;
      if (!isRivalVeh && veh.team === enemyTeam && veh.spottedUntil < now && Vector3.Distance(veh.position, refPos) > detectR) continue;
      let vx = (veh.position.x - refPos.x) * scale;
      let vy = -(veh.position.z - refPos.z) * scale;
      if (isRivalVeh) {
        const vLen = Math.hypot(vx, vy);
        const maxR = half - 8;
        if (vLen > maxR && vLen > 0.01) {
          vx = (vx / vLen) * maxR;
          vy = (vy / vLen) * maxR;
        }
      } else if (Math.hypot(vx, vy) > half * 1.35) {
        continue;
      }
      const vCol =
        isRivalVeh || veh.team === enemyTeam
          ? '#ff5a36'
          : veh.team === myTeam
          ? isNavalVehicle(veh.type)
            ? '#22d3ee'
            : '#7dd3fc'
          : '#cbd5e1';
      this.drawVehicleIcon(ctx, vx, vy, veh.type, vCol);
    }

    ctx.restore();

    // Dynamic Rotating North ('N') Indicator orbiting the radar perimeter (pre-baked sprite!)
    const northAngle = -headingYaw - Math.PI * 0.5;
    const nx = half + Math.cos(northAngle) * (half - 11);
    const ny = half + Math.sin(northAngle) * (half - 11);
    ctx.drawImage(glyphs, 7 * 20, 0, 20, 20, nx - 10, ny - 10, 20, 20);

    // Player / Live FPV Drone center FOV cone + chevron
    ctx.fillStyle = fpvActive ? 'rgba(74, 222, 128, 0.20)' : 'rgba(56, 189, 248, 0.16)';
    ctx.beginPath();
    ctx.moveTo(half, half);
    ctx.arc(half, half, 52, -Math.PI * 0.72, -Math.PI * 0.28);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = fpvActive ? '#4ade80' : '#ffffff';
    ctx.beginPath();
    ctx.moveTo(half, half - 6);
    ctx.lineTo(half + 5, half + 5);
    ctx.lineTo(half, half + 2);
    ctx.lineTo(half - 5, half + 5);
    ctx.closePath();
    ctx.fill();
  }

  /** Fast terrain elevation + solid building/hangar/bunker OBB line-of-sight check so enemies/vehicles NEVER wall-hack! */
  private hasTerrainLOS(from: Vector3, to: Vector3, terrain: TerrainSystem, destruction: DestructionSystem): boolean {
    const steps = 7;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      const z = from.z + (to.z - from.z) * t;
      if (terrain.getGroundHeightOnly(x, z) > y + 0.65) {
        return false;
      }
    }
    const wallT = destruction.raycastColliders(from, to);
    if (wallT >= 0 && wallT < 0.96) {
      return false;
    }
    return true;
  }

  /** Projects 3D Flag Diamonds, Spotted Enemy Red Doritos, Friendly Chevrons, 1v1 Rival Marker & Vehicle Tags with strict AABB deconfliction! */
  private renderWorldMarkers(
    camera: Camera,
    player: PlayerController,
    conquest: ConquestMode,
    terrain: TerrainSystem,
    destruction: DestructionSystem,
    ai: AISystem,
    vehicles: VehicleSystem,
    capBannerVisible: boolean,
    remotePlayer?: RemotePlayer | null,
    gameMode: GameMode = 'conquest'
  ): void {
    const cssW = this.viewportW;
    const cssH = this.viewportH;
    camera.viewport.toGlobalToRef(cssW, cssH, this.tmpViewport);
    const vp = this.tmpViewport;

    camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), this.tmpWmTransform);
    const camPos = camera.globalPosition;
    camera.getForwardRayToRef(this.tmpRay, 1);
    const camFwd = this.tmpRay.direction;
    const cx = cssW * 0.5;
    const cy = cssH * 0.5;
    const myTeam = player.stats.team;
    const enemyTeam: Team = myTeam === 'US' ? 'RU' : 'US';
    const isDuel = gameMode === 'duel_1v1';
    const v = player.currentVehicle;
    const fpvDroneOn = Boolean(v && (player.isFpvDroneActive || player.fpvHoldCamTimer > 0));
    const heliHudOn = Boolean(v && !fpvDroneOn && isAirVehicle(v.type));
    const isHeavyGround = Boolean(
      v && !fpvDroneOn && (v.type === 'tank' || v.type === 'drone_carrier' || v.type === 'icbm_carrier')
    );
    const tankOpticOn = Boolean(isHeavyGround && v?.isFirstPersonCam);
    const tank3pOn = Boolean(isHeavyGround && !v?.isFirstPersonCam);
    const jeepHudOn = Boolean(v && !fpvDroneOn && v.type === 'jeep');
    const jeep1pOn = Boolean(jeepHudOn && v?.isFirstPersonCam);
    const navalHudOn = Boolean(v && !fpvDroneOn && isNavalVehicle(v.type));
    const naval1pOn = Boolean(navalHudOn && v?.isFirstPersonCam);
    const isSniper3dScoped = !v && player.isAds && Boolean(player.getActiveWeapon().isScoped);
    const aimBannerVisible = !player.pointerLocked && this.bannerTimer <= 0;
    const centerBannerActive = this.bannerTimer > 0 && !tankOpticOn && !heliHudOn && !jeep1pOn && !naval1pOn && !fpvDroneOn;

    const isInsideSafeViewport = (px: number, py: number, padX = 28): boolean => {
      if (isSniper3dScoped && Math.hypot(px - cx, py - cy) > cssH * 0.28) return false;
      if (px < padX || px > cssW - padX) return false;
      const bottomPad = heliHudOn ? 108 : tankOpticOn ? 124 : tank3pOn || jeepHudOn || navalHudOn || fpvDroneOn ? 70 : 46;
      if (py > cssH - bottomPad) return false;

      if (heliHudOn) {
        if (px > cx - 332 && px < cx - 138 && py > cy - 122 && py < cy + 122) return false;
        if (px > cx + 138 && px < cx + 332 && py > cy - 122 && py < cy + 122) return false;
        if (px > cssW * 0.28 && px < cssW * 0.72 && py > cssH - 204) return false;
      }

      const inTopBar = px > cssW * 0.22 && px < cssW * 0.78;
      let minY = 64;
      if (inTopBar) {
        if (tankOpticOn) {
          minY = capBannerVisible ? 228 : 198;
        } else if (centerBannerActive || capBannerVisible) {
          minY = aimBannerVisible ? 216 : 194;
        } else if (heliHudOn || jeep1pOn || navalHudOn || fpvDroneOn) {
          minY = 176;
        } else if (aimBannerVisible) {
          minY = 148;
        } else {
          minY = 116;
        }
      } else if (tankOpticOn) {
        minY = 132;
      }
      if (py < minY) return false;

      if (px < 248 && py > cssH - 278) return false;
      const rightPanelH = tank3pOn || jeepHudOn || navalHudOn ? 278 : 168;
      if (px > cssW - 368 && py > cssH - rightPanelH) return false;
      return true;
    };

    const visibleFlags = this.visibleFlagsBuf;
    visibleFlags.length = 0;

    for (const obj of conquest.objectives) {
      let el = this.flagMarkers.get(obj.def.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'wm-flag';
        el.innerHTML = `<div class="wm-flag-diamond"><span>${obj.def.id}</span></div><div class="wm-flag-dist"></div>`;
        this.worldMarkersEl.appendChild(el);
        this.flagMarkers.set(obj.def.id, el);
      }
      if (isDuel) {
        this.setMarkerDisplay(el, 'none');
        continue;
      }

      this.tmpWmPos.set(obj.def.x, obj.poleBaseY + 14.2, obj.def.z);
      this.tmpWmDelta.set(this.tmpWmPos.x - camPos.x, this.tmpWmPos.y - camPos.y, this.tmpWmPos.z - camPos.z);
      const invLen = 1 / (this.tmpWmDelta.length() || 1);
      const forwardDot =
        (this.tmpWmDelta.x * camFwd.x + this.tmpWmDelta.y * camFwd.y + this.tmpWmDelta.z * camFwd.z) * invLen;
      Vector3.ProjectToRef(this.tmpWmPos, Matrix.IdentityReadOnly, this.tmpWmTransform, vp, this.tmpWmProj);
      if (forwardDot > 0.12 && this.tmpWmProj.z >= 0 && this.tmpWmProj.z <= 1 && isInsideSafeViewport(this.tmpWmProj.x, this.tmpWmProj.y, 34)) {
        const dist = Math.round(Vector3.Distance(player.position, obj.position));
        const centerDist = Math.hypot(this.tmpWmProj.x - cx, this.tmpWmProj.y - cy);
        let baseOp = dist > 420 ? 0.78 : dist > 260 ? 0.88 : 0.96;
        if (heliHudOn) {
          baseOp = centerDist < 205 ? 0.08 : Math.min(baseOp, 0.84);
        } else if (tankOpticOn) {
          baseOp = centerDist < 175 ? 0.16 : Math.min(baseOp, 0.84);
        } else if (tank3pOn || jeepHudOn || navalHudOn) {
          baseOp = centerDist < 120 ? 0.18 : Math.min(baseOp, 0.88);
        } else if (centerDist < 90) {
          baseOp = 0.28;
        } else if (player.isAds) {
          baseOp = Math.min(baseOp, 0.58);
        }
        const scale = dist > 420 ? 0.82 : dist > 260 ? 0.90 : 1.0;
        const cls = `wm-flag ${obj.owner === 'US' ? 'us' : obj.owner === 'RU' ? 'ru' : ''} ${obj.contested ? 'contested' : ''}`;
        if (el.className !== cls) el.className = cls;
        this.setText(el.children[1] as HTMLElement, `${dist}m`);
        visibleFlags.push({ el, x: this.tmpWmProj.x, y: this.tmpWmProj.y, dist, baseOp, scale });
      } else {
        this.setMarkerDisplay(el, 'none');
      }
    }

    const placedBoxes = this.placedBoxesBuf;
    placedBoxes.length = 0;

    visibleFlags.sort(HUDController.COMPARE_DIST_ASC);
    for (let i = 0; i < visibleFlags.length; i++) {
      const f = visibleFlags[i];
      let op = f.baseOp;
      let fy = f.y;
      const hw = 27;
      const hh = 26;

      for (let pass = 0; pass < 4; pass++) {
        let pushed = false;
        for (let j = 0; j < placedBoxes.length; j++) {
          const b = placedBoxes[j];
          if (Math.abs(f.x - b.cx) < hw + b.hw && Math.abs(fy - b.cy) < hh + b.hh) {
            const upY = b.cy - (hh + b.hh);
            const downY = b.cy + (hh + b.hh);
            fy = isInsideSafeViewport(f.x, upY, 34) ? upY : downY;
            op = Math.min(op, 0.68);
            pushed = true;
          }
        }
        if (!pushed) break;
      }

      const el = f.el;
      if (!isInsideSafeViewport(f.x, fy, 34)) {
        this.setMarkerDisplay(el, 'none');
        continue;
      }
      f.y = fy;
      placedBoxes.push({ cx: f.x, cy: fy, hw, hh });
      this.setMarkerDisplay(el, 'flex');
      this.setFlagTransform(el, `translate3d(${Math.round(f.x)}px, ${Math.round(fy)}px, 0px) translate(-50%, -50%) scale(${f.scale})`);
      this.setMarkerOpacity(el, op.toFixed(2));
      this.setMarkerZ(el, String(10 - i));
    }

    let spotUsed = 0;
    let friendUsed = 0;
    let vehUsed = 0;
    let rivalVisible = false;

    const now = performance.now() * 0.001;
    const losNow = this.losSimTimeSec;
    const deepSubmerged = Boolean(v && v.type === 'submarine' && v.subDepth > 6.2);
    if (Vector3.DistanceSquared(camPos, this.lastLosCamPos) > 100 || this.losCache.size > 160) {
      this.losCache.clear();
    }
    this.lastLosCamPos.copyFrom(camPos);

    if (!deepSubmerged && !isDuel) {
      for (let bi = 0; bi < ai.bots.length; bi++) {
        const bot = ai.bots[bi];
        if (!bot.alive || bot.vehicle) continue;
        const bdx = bot.position.x - player.position.x;
        const bdy = bot.position.y - player.position.y;
        const bdz = bot.position.z - player.position.z;
        const distSq = bdx * bdx + bdy * bdy + bdz * bdz;
        if (distSq > 155 * 155) continue;

        const explicitlySpotted = bot.spottedUntil > now;
        const maybeEnemy = bot.stats.team === enemyTeam && (explicitlySpotted || distSq < 48 * 48);
        const maybeFriend = bot.stats.team === myTeam && distSq < 85 * 85;
        if (!maybeEnemy && !maybeFriend) continue;

        this.tmpWmPos.set(bot.position.x, bot.position.y + 2.2, bot.position.z);
        this.tmpWmDelta.set(this.tmpWmPos.x - camPos.x, this.tmpWmPos.y - camPos.y, this.tmpWmPos.z - camPos.z);
        const invLen = 1 / (this.tmpWmDelta.length() || 1);
        const forwardDot =
          (this.tmpWmDelta.x * camFwd.x + this.tmpWmDelta.y * camFwd.y + this.tmpWmDelta.z * camFwd.z) * invLen;
        if (forwardDot <= 0.14) continue;

        Vector3.ProjectToRef(this.tmpWmPos, Matrix.IdentityReadOnly, this.tmpWmTransform, vp, this.tmpWmProj);
        if (this.tmpWmProj.z < 0 || this.tmpWmProj.z > 1 || !isInsideSafeViewport(this.tmpWmProj.x, this.tmpWmProj.y, 16)) continue;

        if (!this.getCachedTerrainLOS(bot.id, losNow, camPos, this.tmpWmPos, terrain, destruction)) continue;

        if (maybeEnemy) {
          let m = this.spotMarkers[spotUsed];
          if (!m) {
            m = document.createElement('div');
            m.className = 'wm-spot';
            const span = document.createElement('span');
            span.className = 'wm-spot-dorito';
            m.appendChild(span);
            this.worldMarkersEl.appendChild(m);
            this.spotMarkers.push(m);
          }
          spotUsed++;
          this.setMarkerDisplay(m, 'flex');
          this.setMarkerPos(m, this.tmpWmProj.x, this.tmpWmProj.y);
          this.setMarkerOpacity(m, '1');
        } else {
          let m = this.friendlyMarkers[friendUsed];
          if (!m) {
            m = document.createElement('div');
            m.className = 'wm-friendly';
            this.worldMarkersEl.appendChild(m);
            this.friendlyMarkers.push(m);
          }
          friendUsed++;
          this.setMarkerDisplay(m, 'flex');
          this.setMarkerPos(m, this.tmpWmProj.x, this.tmpWmProj.y);
          const cDist = Math.hypot(this.tmpWmProj.x - cx, this.tmpWmProj.y - cy);
          const fOp = player.isAds && cDist < 120 ? '0.18' : cDist < 65 ? '0.35' : '0.92';
          this.setMarkerOpacity(m, fOp);
        }
      }
    }

    if (!deepSubmerged && isDuel && remotePlayer && remotePlayer.active && remotePlayer.alive && !remotePlayer.vehicle) {
      const dist = Vector3.Distance(player.position, remotePlayer.position);
      if (dist <= 260) {
        this.tmpWmPos.set(remotePlayer.position.x, remotePlayer.position.y + 2.45, remotePlayer.position.z);
        this.tmpWmDelta.set(this.tmpWmPos.x - camPos.x, this.tmpWmPos.y - camPos.y, this.tmpWmPos.z - camPos.z);
        const invLen = 1 / (this.tmpWmDelta.length() || 1);
        const forwardDot =
          (this.tmpWmDelta.x * camFwd.x + this.tmpWmDelta.y * camFwd.y + this.tmpWmDelta.z * camFwd.z) * invLen;
        if (forwardDot > 0.12) {
          Vector3.ProjectToRef(this.tmpWmPos, Matrix.IdentityReadOnly, this.tmpWmTransform, vp, this.tmpWmProj);
          if (
            this.tmpWmProj.z >= 0 &&
            this.tmpWmProj.z <= 1 &&
            isInsideSafeViewport(this.tmpWmProj.x, this.tmpWmProj.y, 48) &&
            this.getCachedTerrainLOS('remote_rival', losNow, camPos, this.tmpWmPos, terrain, destruction)
          ) {
            if (!this.rivalMarker) {
              const rm = document.createElement('div');
              rm.className = 'wm-rival';
              const rTag = document.createElement('span');
              rTag.className = 'wm-rival-tag';
              const rBar = document.createElement('div');
              rBar.className = 'wm-rival-bar';
              const rFill = document.createElement('div');
              rFill.className = 'wm-rival-fill';
              rBar.appendChild(rFill);
              rm.appendChild(rTag);
              rm.appendChild(rBar);
              this.worldMarkersEl.appendChild(rm);
              const rst = this.getMarkerStyle(rm);
              rst.rTag = rTag;
              rst.rFill = rFill;
              this.rivalMarker = rm;
            }
            const m = this.rivalMarker;
            rivalVisible = true;
            this.setMarkerDisplay(m, 'flex');
            this.setMarkerPos(m, this.tmpWmProj.x, this.tmpWmProj.y);
            const rCenterDist = Math.hypot(this.tmpWmProj.x - cx, this.tmpWmProj.y - cy);
            const rOp = rCenterDist < 55 || (player.isAds && rCenterDist < 110) ? '0.20' : '0.92';
            this.setMarkerOpacity(m, rOp);
            const distInt = Math.round(dist);
            const hpPct = Math.max(0, Math.min(100, Math.round(remotePlayer.hp)));
            const st = this.getMarkerStyle(m);
            if (st.vdist !== distInt && st.rTag) {
              st.vdist = distInt;
              st.rTag.textContent = `RIVAL ${distInt}M`;
            }
            const hpKey = String(hpPct);
            if (st.vid !== hpKey && st.rFill) {
              st.vid = hpKey;
              st.rFill.style.width = `${hpPct}%`;
            }
          }
        }
      }
    }

    const vehCandidates = this.vehCandidatesBuf;
    vehCandidates.length = 0;

    for (let vi = 0; vi < vehicles.vehicles.length; vi++) {
      const veh = vehicles.vehicles[vi];
      if (!veh.alive || veh === player.currentVehicle) continue;
      if (deepSubmerged && !isNavalVehicle(veh.type)) continue;
      const isRivalVeh = isDuel && veh.driverId === 'remote_peer';
      if (veh.type === 'submarine' && veh.subDepth > 2.5 && veh.team === enemyTeam && veh.spottedUntil < now && !isRivalVeh) continue;
      const vdx = veh.position.x - player.position.x;
      const vdy = veh.position.y - player.position.y;
      const vdz = veh.position.z - player.position.z;
      const distSq = vdx * vdx + vdy * vdy + vdz * vdz;
      const maxTagDist = isRivalVeh
        ? 340
        : !veh.driverId && veh.team === myTeam
        ? 65
        : isNavalVehicle(veh.type)
        ? 260
        : 185;
      if (distSq > maxTagDist * maxTagDist) continue;

      const dist = Math.sqrt(distSq);
      const spotted = veh.spottedUntil > now || isRivalVeh;
      if (veh.team === enemyTeam && !spotted && dist > (isNavalVehicle(veh.type) ? 145 : 95)) continue;

      this.tmpWmPos.set(veh.position.x, veh.position.y + veh.height + 1.6, veh.position.z);
      this.tmpWmDelta.set(this.tmpWmPos.x - camPos.x, this.tmpWmPos.y - camPos.y, this.tmpWmPos.z - camPos.z);
      const invLen = 1 / (this.tmpWmDelta.length() || 1);
      const forwardDot =
        (this.tmpWmDelta.x * camFwd.x + this.tmpWmDelta.y * camFwd.y + this.tmpWmDelta.z * camFwd.z) * invLen;
      if (forwardDot <= 0.14) continue;

      Vector3.ProjectToRef(this.tmpWmPos, Matrix.IdentityReadOnly, this.tmpWmTransform, vp, this.tmpWmProj);
      if (this.tmpWmProj.z < 0 || this.tmpWmProj.z > 1 || !isInsideSafeViewport(this.tmpWmProj.x, this.tmpWmProj.y, 96)) continue;

      const centerDist = Math.hypot(this.tmpWmProj.x - cx, this.tmpWmProj.y - cy);
      if (!isRivalVeh && player.isAds && centerDist < 120) continue;

      if (!this.getCachedTerrainLOS(veh.id, losNow, camPos, this.tmpWmPos, terrain, destruction)) continue;

      vehCandidates.push({ veh, x: this.tmpWmProj.x, y: this.tmpWmProj.y, dist, centerDist });
    }

    vehCandidates.sort(HUDController.COMPARE_DIST_ASC);
    const labeledPadPositions = this.labeledPadPositions;
    labeledPadPositions.clear();
    for (let i = 0; i < vehCandidates.length; i++) {
      const c = vehCandidates[i];
      if (!c.veh.driverId && c.veh.team !== enemyTeam) {
        const prevPos = labeledPadPositions.get(c.veh.padId);
        if (prevPos && Vector3.DistanceSquared(prevPos, c.veh.position) < 65 * 65) {
          continue;
        }
      }
      const vhw = 74;
      const vhh = 13;
      let vy = c.y;
      let clear = true;

      for (let pass = 0; pass < 4; pass++) {
        let hitBox = false;
        const vcy = vy - 11;
        for (let j = 0; j < placedBoxes.length; j++) {
          const b = placedBoxes[j];
          if (Math.abs(c.x - b.cx) < vhw + b.hw && Math.abs(vcy - b.cy) < vhh + b.hh) {
            const tryUp = b.cy - (vhh + b.hh) + 11;
            const tryDown = b.cy + (vhh + b.hh) + 11;
            if (isInsideSafeViewport(c.x, tryUp, 96)) {
              vy = tryUp;
            } else if (isInsideSafeViewport(c.x, tryDown, 96)) {
              vy = tryDown;
            } else {
              clear = false;
            }
            hitBox = true;
            break;
          }
        }
        if (!hitBox || !clear) break;
      }

      if (!clear || !isInsideSafeViewport(c.x, vy, 96)) continue;
      let finalConflict = false;
      for (let j = 0; j < placedBoxes.length; j++) {
        const b = placedBoxes[j];
        if (Math.abs(c.x - b.cx) < vhw + b.hw && Math.abs(vy - 11 - b.cy) < vhh + b.hh) {
          finalConflict = true;
          break;
        }
      }
      if (finalConflict) continue;

      placedBoxes.push({ cx: c.x, cy: vy - 11, hw: vhw, hh: vhh });
      if (!labeledPadPositions.has(c.veh.padId)) {
        labeledPadPositions.set(c.veh.padId, c.veh.position);
      }

      let m = this.vehicleMarkers[vehUsed];
      if (!m) {
        m = document.createElement('div');
        m.className = 'wm-vehicle';
        this.worldMarkersEl.appendChild(m);
        this.vehicleMarkers.push(m);
      }
      vehUsed++;
      this.setMarkerDisplay(m, 'flex');

      const veh = c.veh;
      const isRivalVeh = isDuel && veh.driverId === 'remote_peer';
      let vOp = '0.92';
      if (player.isAds) {
        vOp = isRivalVeh && c.centerDist < 120 ? '0.28' : c.centerDist < 210 ? '0.16' : '0.62';
      } else if (tankOpticOn || heliHudOn) {
        vOp = c.centerDist < 175 ? '0.16' : '0.84';
      } else if (c.centerDist < 105) {
        vOp = '0.18';
      }
      this.setMarkerOpacity(m, vOp);

      const cls =
        isRivalVeh || veh.team === enemyTeam
          ? 'wm-vehicle ru'
          : veh.team === myTeam
          ? 'wm-vehicle us'
          : 'wm-vehicle';
      const distInt = Math.round(c.dist);
      this.setMarkerPos(m, c.x, vy);
      if (m.className !== cls) m.className = cls;
      const st = this.getMarkerStyle(m);
      const tagKey = isRivalVeh ? 'veh-rival' : 'veh';
      if (st.sk !== tagKey || st.vid !== veh.id || st.vdist !== distInt) {
        st.sk = tagKey;
        st.vid = veh.id;
        st.vdist = distInt;
        m.textContent = isRivalVeh ? `RIVAL ${veh.name} ${distInt}m` : `${veh.name} ${distInt}m`;
      }
    }

    for (let i = spotUsed; i < this.spotMarkers.length; i++) {
      this.setMarkerDisplay(this.spotMarkers[i], 'none');
    }
    for (let i = friendUsed; i < this.friendlyMarkers.length; i++) {
      this.setMarkerDisplay(this.friendlyMarkers[i], 'none');
    }
    for (let i = vehUsed; i < this.vehicleMarkers.length; i++) {
      this.setMarkerDisplay(this.vehicleMarkers[i], 'none');
    }
    if (this.rivalMarker && !rivalVisible) {
      this.setMarkerDisplay(this.rivalMarker, 'none');
    }
  }

  private getCachedTerrainLOS(
    key: string,
    nowSec: number,
    camPos: Vector3,
    targetPos: Vector3,
    terrain: TerrainSystem,
    destruction: DestructionSystem
  ): boolean {
    const cached = this.losCache.get(key);
    if (cached && nowSec < cached.exp) {
      return cached.ok;
    }
    const ok = this.hasTerrainLOS(camPos, targetPos, terrain, destruction);
    if (cached) {
      cached.ok = ok;
      cached.exp = nowSec + 0.12;
    } else {
      this.losCache.set(key, { ok, exp: nowSec + 0.12 });
    }
    return ok;
  }

  private jupHudEls: {
    root: HTMLElement | null;
    kicker: HTMLElement | null;
    title: HTMLElement | null;
    barFill: HTMLElement | null;
    meta: HTMLElement | null;
    transmission: HTMLElement | null;
  } | null = null;

  public updateJupiterAnomaly(snap: {
    visible: boolean;
    phase: string;
    approachPct: number;
    distanceKm: number;
    transmission: string;
    keisAlive: number;
    keisDefeated: number;
    bossName: string;
    bossHp: number;
    bossMaxHp: number;
    glitchIntensity: number;
    inShipInterior?: boolean;
    inOpenSpace?: boolean;
    fadeAlpha?: number;
  }): void {
    // Cinematic blackout fade veil (Space -> Odyssey 9 EVA Suit & Escape Pod Return)
    const fadeVal = Math.max(0, Math.min(1, snap.fadeAlpha ?? 0));
    const fadeVisible = fadeVal > 0.005;
    this.setToggle(this.el.jupiterFadeOverlay, 'hidden', !fadeVisible);
    if (fadeVisible) {
      this.el.jupiterFadeOverlay.style.opacity = fadeVal.toFixed(3);
    }

    if (!this.jupHudEls) {
      this.jupHudEls = {
        root: document.getElementById('jupiter-anomaly-hud'),
        kicker: document.getElementById('jup-hud-kicker'),
        title: document.getElementById('jup-hud-title'),
        barFill: document.getElementById('jup-hud-bar-fill'),
        meta: document.getElementById('jup-hud-meta'),
        transmission: document.getElementById('jup-hud-transmission'),
      };
    }
    const j = this.jupHudEls;
    if (!j.root) return;
    this.setToggle(j.root, 'hidden', !snap.visible);
    if (!snap.visible) return;
    if (this.bannerTimer > 0) {
      this.bannerTimer = 0;
      this.setToggle(this.el.centerBanner, 'hidden', true);
    }

    const isBoss = snap.phase === 'boss';
    const isVictory = snap.phase === 'victory';
    this.setToggle(j.root, 'jup-boss-mode', isBoss || snap.phase === 'wave1');
    this.setToggle(j.root, 'jup-victory-mode', isVictory);
    this.setToggle(j.root, 'jup-glitch', snap.glitchIntensity > 0.35);

    if (j.kicker) {
      this.setText(
        j.kicker,
        isBoss
          ? snap.inOpenSpace
            ? 'ODYSSEY 9 // OPEN OUTER SPACE EVA — ALPHA ENTITY'
            : 'ODYSSEY 9 [2011-07-23] // ALPHA ENTITY BREACH'
          : snap.phase === 'wave1'
          ? snap.inOpenSpace
            ? 'ODYSSEY 9 // OPEN OUTER SPACE EVA'
            : 'ODYSSEY 9 [2011-07-23] // EXPOSED HANGAR BREACH'
          : isVictory
          ? 'ODYSSEY 9 // JUPITER 2011 INCIDENT RESOLVED'
          : 'DEEP SPACE ANOMALY // JUPITER SKY SHADOW'
      );
    }

    if (j.title) {
      this.setText(
        j.title,
        isBoss && snap.bossName
          ? `${snap.bossName}  (${snap.bossHp} / ${snap.bossMaxHp} HP)`
          : snap.phase === 'wave1'
          ? snap.inOpenSpace
            ? `OPEN SPACE EVA — ${snap.keisAlive} KEIS`
            : `THE KEIS — ${snap.keisAlive} HOSTILES IN STATION`
          : isVictory
          ? 'THE KEIS ELIMINATED — [B] ESCAPE POD'
          : `APPROACHING JUPITER (${snap.approachPct}%)`
      );
    }

    if (j.barFill) {
      const pct =
        isBoss && snap.bossMaxHp > 0
          ? Math.max(0, Math.min(100, Math.round((snap.bossHp / snap.bossMaxHp) * 100)))
          : snap.phase === 'wave1'
          ? Math.max(0, Math.min(100, Math.round((snap.keisAlive / Math.max(1, snap.keisAlive + snap.keisDefeated)) * 100)))
          : isVictory
          ? 100
          : snap.approachPct;
      const w = `${pct}%`;
      if (this.lastJupBarW !== w) {
        this.lastJupBarW = w;
        j.barFill.style.width = w;
      }
    }

    if (j.meta) {
      this.setText(
        j.meta,
        snap.phase === 'approaching'
          ? `JUPITER SHADOW RANGE: ${snap.distanceKm.toLocaleString()} KM  •  CLIMB TO ENTER ODYSSEY 9`
          : `KEIS REMAINING: ${snap.keisAlive}  •  ELIMINATED: ${snap.keisDefeated}  •  [B] ESCAPE POD`
      );
    }

    if (j.transmission && snap.transmission) {
      this.setText(j.transmission, snap.transmission);
    }
  }

  /** Invalidates cached tactical topo canvas so minimap & deploy map immediately reflect obliterated islands! */
  public invalidateTopoCache(): void {
    this.topoCanvas = null;
  }

  /** Updates the top-center live strategic 475kt nuclear ICBM inbound flight countdown pill. */
  public updateNukeInboundBanner(
    telemetry: { islandId: IslandId; distM: number; etaSec: number; altM: number; phase: 'cold' | 'boost' | 'dive' } | null
  ): void {
    const show = Boolean(telemetry);
    this.setToggle(this.el.nukeInboundBanner, 'hidden', !show);
    if (!telemetry) return;
    const isl = ACTIVE_MAP.islands.find((i) => i.id === telemetry.islandId);
    const name = isl ? `${isl.id} — ${isl.name}` : telemetry.islandId;
    const stage = telemetry.phase === 'dive' ? 'TERMINAL DIVE' : telemetry.phase === 'boost' ? 'BOOST PHASE' : 'COLD LAUNCH';
    this.setText(this.el.nukeInboundText, `475KT NUCLEAR ICBM INBOUND -> ${name}`);
    this.setText(
      this.el.nukeInboundEta,
      `${stage} • T-${telemetry.etaSec.toFixed(1)}S • ALT ${Math.round(telemetry.altM)}M`
    );
  }

  // ==================== TACTICAL NUCLEAR STRIKE COMMAND CONSOLE ====================
  private nukeTargetingOpen = false;
  private nukeSelectedIslandId: IslandId | null = null;
  private nukeLauncherPos: { x: number; z: number } | null = null;
  private nukeTerrainRef: TerrainSystem | null = null;
  private nukeOnLaunchCb?: (isl: IslandDef) => void;
  private nukeOnAbortCb?: () => void;
  private nukeUiWired = false;
  private nukeCanvasCssW = 440;
  private nukeCanvasCssH = 440;

  public isNukeTargetingOpen(): boolean {
    return this.nukeTargetingOpen;
  }

  private wireNukeUiEvents(): void {
    if (this.nukeUiWired) return;
    this.nukeUiWired = true;

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.contentRect.width > 1 && entry.contentRect.height > 1) {
            this.nukeCanvasCssW = entry.contentRect.width;
            this.nukeCanvasCssH = entry.contentRect.height;
          }
        }
      });
      ro.observe(this.el.nukeMapCanvas);
    }

    const handleAbort = () => {
      const cb = this.nukeOnAbortCb;
      this.closeNukeTargetingUI();
      cb?.();
    };
    this.el.btnNukeClose.addEventListener('click', handleAbort);
    this.el.btnNukeAbort.addEventListener('click', handleAbort);

    this.el.btnNukeLaunch.addEventListener('click', () => {
      if (!this.nukeTargetingOpen || !this.nukeSelectedIslandId || !this.nukeTerrainRef) return;
      if (this.nukeTerrainRef.nukedIslandIds.has(this.nukeSelectedIslandId)) return;
      const isl = ACTIVE_MAP.islands.find((i) => i.id === this.nukeSelectedIslandId);
      if (!isl) return;
      const cb = this.nukeOnLaunchCb;
      this.closeNukeTargetingUI();
      cb?.(isl);
    });

    this.el.nukeMapCanvas.addEventListener('click', (ev) => {
      if (!this.nukeTargetingOpen || !this.nukeTerrainRef) return;
      const w = Math.max(1, this.nukeCanvasCssW || this.el.nukeMapCanvas.width);
      const h = Math.max(1, this.nukeCanvasCssH || this.el.nukeMapCanvas.height);
      const nx = ev.offsetX / w;
      const ny = ev.offsetY / h;
      const wx = (nx - 0.5) * MAP_SIZE;
      const wz = (0.5 - ny) * MAP_SIZE;
      let bestIsl: IslandDef | null = null;
      let bestDist = Infinity;
      for (const isl of ACTIVE_MAP.islands) {
        if (this.nukeTerrainRef.nukedIslandIds.has(isl.id)) continue;
        const d = Math.hypot(wx - isl.x, wz - isl.z);
        if (d < bestDist) {
          bestDist = d;
          bestIsl = isl;
        }
      }
      if (bestIsl) {
        this.nukeSelectedIslandId = bestIsl.id;
        this.refreshNukeTargetingUI();
      }
    });
  }

  public openNukeTargetingUI(
    terrain: TerrainSystem,
    launcherPos: Vector3,
    onLaunch: (isl: IslandDef) => void,
    onAbort: () => void
  ): void {
    this.wireNukeUiEvents();
    this.nukeTerrainRef = terrain;
    this.nukeLauncherPos = { x: launcherPos.x, z: launcherPos.z };
    this.nukeOnLaunchCb = onLaunch;
    this.nukeOnAbortCb = onAbort;
    this.nukeTargetingOpen = true;

    // Default to first intact objective island (preferring non-HQ combat island like C / B / D / E!)
    const intact = ACTIVE_MAP.islands.filter((isl) => !terrain.nukedIslandIds.has(isl.id));
    if (!this.nukeSelectedIslandId || terrain.nukedIslandIds.has(this.nukeSelectedIslandId)) {
      const preferred =
        intact.find((isl) => isl.id === 'C') ??
        intact.find((isl) => isl.id !== 'US_HQ' && isl.id !== 'RU_HQ') ??
        intact[0] ??
        null;
      this.nukeSelectedIslandId = preferred ? preferred.id : null;
    }

    this.el.nukeTargetingOverlay.classList.remove('hidden');
    this.refreshNukeTargetingUI();
  }

  public closeNukeTargetingUI(): void {
    this.nukeTargetingOpen = false;
    this.el.nukeTargetingOverlay.classList.add('hidden');
  }

  public renderNukeTargetingFrame(): void {
    if (!this.nukeTargetingOpen || !this.nukeTerrainRef) return;
    this.renderNukeMapCanvas(this.nukeTerrainRef);
  }

  private refreshNukeTargetingUI(): void {
    const terrain = this.nukeTerrainRef;
    if (!terrain) return;
    const listEl = this.el.nukeIslandList;
    listEl.innerHTML = '';

    for (const isl of ACTIVE_MAP.islands) {
      const isNuked = terrain.nukedIslandIds.has(isl.id);
      const isSel = isl.id === this.nukeSelectedIslandId && !isNuked;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nuke-island-btn${isSel ? ' selected' : ''}${isNuked ? ' obliterated' : ''}`;
      btn.disabled = isNuked;
      btn.dataset.islandId = isl.id;
      const tag = isNuked ? 'GONE' : isl.id;
      btn.innerHTML = `<span>${isl.name}</span><span class="nuke-island-tag">${tag}</span>`;
      if (!isNuked) {
        btn.addEventListener('click', () => {
          this.nukeSelectedIslandId = isl.id;
          this.refreshNukeTargetingUI();
        });
      }
      listEl.appendChild(btn);
    }

    const sel = ACTIVE_MAP.islands.find(
      (i) => i.id === this.nukeSelectedIslandId && !terrain.nukedIslandIds.has(i.id)
    );
    if (sel) {
      const bridgesHit = ARCHIPELAGO_BRIDGES.filter((b) => b.from === sel.id || b.to === sel.id).length;
      this.el.nukeSelName.textContent = `${sel.id} — ${sel.name}`;
      this.el.nukeSelEffect.textContent =
        bridgesHit > 0
          ? `SINKS ISLAND + SEVERS ${bridgesHit} BRIDGE${bridgesHit > 1 ? 'S' : ''}`
          : 'PERMANENT FLOODED CALDERA';
      this.el.nukeSelStatus.textContent = 'ARMED & LOCKED';
      this.el.btnNukeLaunch.disabled = false;
    } else {
      this.el.nukeSelName.textContent = 'NO INTACT TARGETS';
      this.el.nukeSelEffect.textContent = 'ALL ISLANDS OBLITERATED';
      this.el.nukeSelStatus.textContent = 'STANDBY';
      this.el.btnNukeLaunch.disabled = true;
    }

    this.renderNukeMapCanvas(terrain);
  }

  private renderNukeMapCanvas(terrain: TerrainSystem): void {
    const canvas = this.el.nukeMapCanvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    const toPx = (wx: number, wz: number): [number, number] => [
      ((wx + MAP_HALF) / MAP_SIZE) * W,
      (1 - (wz + MAP_HALF) / MAP_SIZE) * H,
    ];
    const pxPerM = W / MAP_SIZE;

    ctx.clearRect(0, 0, W, H);
    const topo = this.ensureTopoCanvas(terrain);
    ctx.drawImage(topo, 0, 0, W, H);

    // Subtle red tactical nuclear command grid
    ctx.strokeStyle = 'rgba(248, 113, 113, 0.16)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      const p = (i / 8) * W;
      ctx.beginPath();
      ctx.moveTo(p, 0); ctx.lineTo(p, H);
      ctx.moveTo(0, p); ctx.lineTo(W, p);
      ctx.stroke();
    }

    // Draw trajectory arc from ICBM TEL launch site to selected target island
    const sel = ACTIVE_MAP.islands.find(
      (i) => i.id === this.nukeSelectedIslandId && !terrain.nukedIslandIds.has(i.id)
    );
    if (this.nukeLauncherPos && sel) {
      const [lx, ly] = toPx(this.nukeLauncherPos.x, this.nukeLauncherPos.z);
      const [tx, ty] = toPx(sel.x, sel.z);
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 146, 60, 0.85)';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#4ade80';
      ctx.beginPath();
      ctx.arc(lx, ly, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.008);

    // Draw every archipelago island marker
    for (const isl of ACTIVE_MAP.islands) {
      const [ix, iy] = toPx(isl.x, isl.z);
      const isNuked = terrain.nukedIslandIds.has(isl.id);
      const isSel = sel?.id === isl.id;
      const rad = Math.max(14, Math.max(isl.rx, isl.rz) * pxPerM);

      if (isSel) {
        ctx.save();
        ctx.fillStyle = `rgba(239, 68, 68, ${(0.22 + pulse * 0.14).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(ix, iy, rad * (1.14 + pulse * 0.1), 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(ix, iy, rad * (1.12 + pulse * 0.08), 0, Math.PI * 2);
        ctx.stroke();
        // Crosshair ticks
        ctx.beginPath();
        ctx.moveTo(ix - rad - 8, iy); ctx.lineTo(ix - rad + 4, iy);
        ctx.moveTo(ix + rad - 4, iy); ctx.lineTo(ix + rad + 8, iy);
        ctx.moveTo(ix, iy - rad - 8); ctx.lineTo(ix, iy - rad + 4);
        ctx.moveTo(ix, iy + rad - 4); ctx.lineTo(ix, iy + rad + 8);
        ctx.stroke();
        ctx.restore();
      }

      ctx.fillStyle = isNuked
        ? 'rgba(127, 29, 29, 0.85)'
        : isSel
        ? 'rgba(234, 88, 12, 0.95)'
        : 'rgba(12, 34, 56, 0.90)';
      ctx.strokeStyle = isNuked ? '#ef4444' : isSel ? '#fde047' : '#38bdf8';
      ctx.lineWidth = isSel ? 2.2 : 1.5;
      ctx.beginPath();
      ctx.arc(ix, iy, isSel ? 12 : 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 9.5px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(isNuked ? '✕' : isl.id === 'US_HQ' ? 'US' : isl.id === 'RU_HQ' ? 'RU' : isl.id, ix, iy + 0.5);
    }
  }
}
