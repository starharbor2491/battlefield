import { Camera, Matrix, Ray, Scene, Vector3, Viewport } from '@babylonjs/core';
import { AISystem } from './AISystem';
import {
  CLASSES,
  ClassId,
  CombatantStats,
  GamePhase,
  GameSettings,
  HQ_SPAWNS,
  MAP_HALF,
  MAP_SIZE,
  STARTING_TICKETS,
  Team,
  VehicleType,
  WEAPONS,
} from './Config';
import { ConquestMode, ObjectiveState } from './ConquestMode';
import { DestructionSystem } from './DestructionSystem';
import { PlayerController } from './PlayerController';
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

/**
 * Complete Battlefield UI / Frontend UX Controller:
 * Drives Loading, Live Main Menu, Interactive Tactical Deploy Map,
 * Combat HUD, Rotating Minimap, 3D World-Space Markers (Flags + Red Doritos),
 * Variable-Zoom Sniper & See-Through LMG Scopes, Tank Gunner Optic, Heli & Fighter Jet Avionics, Scoreboard, Pause & End-of-Round.
 */
export class HUDController {
  // Selected deployment state (purely in-memory; zero persistent storage!)
  public selectedClass: ClassId = 'assault';
  public selectedSpawnId = 'HQ_US';

  // DOM References
  private loadingScreen = document.getElementById('loading-screen')!;
  private loadingBar = document.getElementById('loading-bar-fill')!;
  private loadingStatus = document.getElementById('loading-status')!;
  private loadingPct = document.getElementById('loading-pct')!;

  private mainMenu = document.getElementById('main-menu')!;
  private deployScreen = document.getElementById('deploy-screen')!;
  private combatHud = document.getElementById('combat-hud')!;
  private scoreboardEl = document.getElementById('scoreboard')!;
  private pauseMenu = document.getElementById('pause-menu')!;
  private gameoverScreen = document.getElementById('gameover-screen')!;

  private worldMarkersEl = document.getElementById('world-markers')!;
  private sniperScopeEl = document.getElementById('sniper-scope')!;
  private lmgScopeEl = document.getElementById('lmg-scope')!;
  private tankOpticEl = document.getElementById('tank-optic')!;
  private tank3pHudEl = document.getElementById('tank-3p-hud')!;
  private jeepHudEl = document.getElementById('jeep-hud')!;
  private heliHudEl = document.getElementById('heli-hud')!;

  private damageVig = document.getElementById('damage-vignette')!;
  private suppressVig = document.getElementById('suppression-vignette')!;

  private minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  private minimapCtx = this.minimapCanvas.getContext('2d')!;
  private deployRadarCanvas = document.getElementById('deploy-radar-overlay') as HTMLCanvasElement;
  private deployRadarCtx = this.deployRadarCanvas.getContext('2d')!;

  private hitmarkerEl = document.getElementById('hitmarker')!;
  private hitmarkerTimer = 0;
  private bannerTimer = 0;
  private bannerPriorityActive = false;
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
    quickControls: document.querySelector('.quick-controls-strip') as HTMLElement | null,
    crosshair: document.getElementById('crosshair')!,
    scopeZoom: document.getElementById('scope-zoom')!,
    scopeRange: document.getElementById('scope-range')!,
    scopeBreath: document.getElementById('scope-breath-status')!,
    lmgScopeZoom: document.getElementById('lmg-scope-zoom')!,
    lmgScopeRange: document.getElementById('lmg-scope-range')!,
    // Tank 1P Gunner Optic
    tankOpticTitle: document.getElementById('tank-optic-title')!,
    tankOpticMode: document.getElementById('tank-optic-mode')!,
    tankOpticZoom: document.getElementById('tank-optic-zoom')!,
    tankOpticRange: document.getElementById('tank-optic-range')!,
    tankReloadFill: document.getElementById('tank-reload-fill') as HTMLElement,
    tankShellReady: document.getElementById('tank-shell-ready')!,
    tankOpticCoaxFill: document.getElementById('tank-optic-coax-fill') as HTMLElement,
    tankOpticCoaxStatus: document.getElementById('tank-optic-coax-status')!,
    tankOpticSpeed: document.getElementById('tank-optic-speed')!,
    tankOpticGear: document.getElementById('tank-optic-gear')!,
    tankTurretSvg: document.getElementById('tank-turret-svg')!,
    // Tank 3P Commander HUD & Telemetry Strip
    tank3pReloadRing: document.getElementById('tank-3p-reload-ring') as unknown as SVGCircleElement,
    tank3pReticleStatus: document.getElementById('tank-3p-reticle-status')!,
    tank3pReticleCoax: document.getElementById('tank-3p-reticle-coax')!,
    tank3pCompass: document.getElementById('tank-3p-compass')!,
    tank3pTurretSvg: document.getElementById('tank-3p-turret-svg')!,
    tank3pDeg: document.getElementById('tank-3p-deg')!,
    tank3pSpeed: document.getElementById('tank-3p-speed')!,
    tank3pGear: document.getElementById('tank-3p-gear')!,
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
    heliRocketPips: Array.from(document.querySelectorAll('#heli-rocket-rack .hydra-pip')) as HTMLElement[],
    heliRockets: document.getElementById('heli-rockets')!,
    heliCannonHeatFill: document.getElementById('heli-cannon-heat-fill') as HTMLElement,
    heliCannonHeatStatus: document.getElementById('heli-cannon-heat-status')!,
    heliCam: document.getElementById('heli-cam-badge')!,
    heliHover: document.getElementById('heli-hover-badge')!,
    heliFlare: document.getElementById('heli-flare-badge')!,
    heliHorizon: document.getElementById('heli-horizon-bar') as HTMLElement,
    heliCtrlBar: document.getElementById('heli-ctrl-bar')!,
    // Vitals & Loadout
    vehVitals: document.getElementById('vehicle-vitals-panel')!,
    infVitals: document.getElementById('infantry-vitals-panel')!,
    vehName: document.getElementById('veh-hud-name')!,
    vehSeat: document.getElementById('veh-hud-seat')!,
    vehArmorFill: document.getElementById('veh-armor-fill') as HTMLElement,
    vehArmorVal: document.getElementById('veh-armor-val')!,
    vehAmmoPri: document.getElementById('veh-ammo-primary')!,
    vehCm: document.getElementById('veh-cm-status')!,
    weaponName: document.getElementById('hud-weapon-name')!,
    fireMode: document.getElementById('hud-fire-mode')!,
    ammoMag: document.getElementById('hud-ammo-mag')!,
    ammoReserve: document.getElementById('hud-ammo-reserve')!,
    slotNames: [
      document.getElementById('slot-0-name')!,
      document.getElementById('slot-1-name')!,
      document.getElementById('slot-2-name')!,
      document.getElementById('slot-3-name')!,
    ],
    slotItems: Array.from(document.querySelectorAll('#hud-slots .slot-item')) as HTMLElement[],
    healthVal: document.getElementById('hud-health-val')!,
    healthFill: document.getElementById('hud-health-fill') as HTMLElement,
    interactPrompt: document.getElementById('interact-prompt')!,
    interactText: document.getElementById('interact-text')!,
    deployTicketsUs: document.getElementById('deploy-tickets-us')!,
    deployTicketsRu: document.getElementById('deploy-tickets-ru')!,
    deploySelectedLabel: document.getElementById('deploy-selected-label')!,
    deploySpawnNodes: document.getElementById('deploy-spawn-nodes')!,
    vehBtnTank: document.getElementById('veh-btn-tank') as HTMLButtonElement,
    vehBtnJeep: document.getElementById('veh-btn-jeep') as HTMLButtonElement,
    vehBtnHeli: document.getElementById('veh-btn-heli') as HTMLButtonElement,
    vehBtnJet: document.getElementById('veh-btn-jet') as HTMLButtonElement,
    vehCntTank: document.getElementById('veh-cnt-tank')!,
    vehCntJeep: document.getElementById('veh-cnt-jeep')!,
    vehCntHeli: document.getElementById('veh-cnt-heli')!,
    vehCntJet: document.getElementById('veh-cnt-jet')!,
    scoreFeed: document.getElementById('score-feed')!,
    killFeed: document.getElementById('kill-feed')!,
  };

  private lastAirCtrlMode: 'heli' | 'jet' | '' = '';
  private lastAirMaxRockets = -1;

  // Dirty-checking helpers for textContent, class toggles & CSSOM writes (ZERO redundant mutations at 120-240 FPS!)
  private setText(node: HTMLElement, text: string): void {
    if (node.textContent !== text) node.textContent = text;
  }

  private setToggle(node: Element, cls: string, on: boolean): void {
    if (node.classList.contains(cls) !== on) node.classList.toggle(cls, on);
  }

  private setClass(node: HTMLElement, cls: string): void {
    if (node.className !== cls) node.className = cls;
  }

  private lastDmgVigOp = '';
  private lastSupVigOp = '';
  private lastDmgRingOp = '';
  private lastDmgRingTf = '';
  private lastCompassTx = '';
  private lastBarUsW = '';
  private lastBarRuW = '';
  private lastCapFillW = '';
  private lastCapFillBg = '';
  private lastSpreadPx = -1;
  private lastCrosshairOp = '';
  private lastVehArmorW = '';
  private lastHealthW = '';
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
  private lastHeliHorizonTf = '';
  private lastHeliCollH = '';
  private lastHeliCollB = '';
  private lastHeliCannonHeatW = '';
  private lastHeliRocketsCount = -1;

  // Pooled 3D world marker elements for zero DOM thrashing
  private flagMarkers = new Map<string, HTMLDivElement>();
  private dynamicMarkers: HTMLDivElement[] = [];
  private markerPosCache = new WeakMap<HTMLElement, { x: number; y: number }>();
  private topoCanvas: HTMLCanvasElement | null = null;
  private rangefinderTimer = 0;
  private minimapTimer = 0;
  private deployTimer = 0;
  private cachedScopeRange = '250m';
  private cachedTankRange = '---M';

  // Resize-cached CSS viewport size -> ZERO per-frame canvas.clientWidth forced synchronous DOM layout reflows!
  private viewportW = window.innerWidth || 1280;
  private viewportH = window.innerHeight || 720;
  private readonly tmpRay = new Ray(Vector3.Zero(), Vector3.Forward(), 1);
  private readonly tmpViewport = new Viewport(0, 0, 1280, 720);

  private callbacks: {
    onEnterDeploy: () => void;
    onDeployNow: (classId: ClassId, spawnId: string) => void;
    onResume: () => void;
    onRedeploy: () => void;
    onReturnMenu: () => void;
    onPlayAgain: () => void;
    onSettingsChanged: () => void;
  };

  constructor(
    private scene: Scene,
    private settings: GameSettings,
    callbacks: HUDController['callbacks']
  ) {
    this.callbacks = callbacks;
    const syncViewport = () => {
      const c = this.scene.getEngine().getRenderingCanvas();
      this.viewportW = c?.clientWidth || window.innerWidth || 1280;
      this.viewportH = c?.clientHeight || window.innerHeight || 720;
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    this.initCompassTape();
    this.buildClassCards();
    this.bindUIEvents();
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

  /** Pre-renders a crisp cached Caspian Valley topographic elevation + road + river tactical map! */
  private ensureTopoCanvas(terrain: TerrainSystem): HTMLCanvasElement {
    if (this.topoCanvas) return this.topoCanvas;
    const S = 320;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(S, S);

    for (let py = 0; py < S; py++) {
      const wz = (1 - py / (S - 1) - 0.5) * MAP_SIZE;
      for (let px = 0; px < S; px++) {
        const wx = (px / (S - 1) - 0.5) * MAP_SIZE;
        const h = terrain.getGroundHeightOnly(wx, wz);
        const road = terrain.getRoadMask(wx, wz);
        const idx = (py * S + px) * 4;

        let r: number;
        let g: number;
        let b: number;

        if (h < 0.0) {
          // Caspian River channel
          r = 18; g = 68; b = 96;
        } else {
          // Subtle topographic elevation relief + 3m contour lines
          const elev = Math.max(0, Math.min(1, h / 24));
          r = 16 + elev * 28;
          g = 32 + elev * 42;
          b = 34 + elev * 26;
          const contour = Math.abs((h % 3.5) - 1.75);
          if (contour < 0.14) {
            r += 16; g += 20; b += 18;
          }
          if (road > 0.35) {
            r = r * 0.35 + 88 * 0.65;
            g = g * 0.35 + 94 * 0.65;
            b = b * 0.35 + 102 * 0.65;
          }
        }
        img.data[idx] = Math.min(255, r);
        img.data[idx + 1] = Math.min(255, g);
        img.data[idx + 2] = Math.min(255, b);
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Draw Armored Bridge & Airfield Runway crisp tactical icons onto cached topo map
    const toPx = (wx: number, wz: number): [number, number] => [
      ((wx + MAP_HALF) / MAP_SIZE) * S,
      (1 - (wz + MAP_HALF) / MAP_SIZE) * S,
    ];
    const [bx, by] = toPx(4, -4);
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(0.22); // Matches 3D Armored Bridge rotY=+0.22 axis (West (-26,3) -> East (34,-11))!
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(-20, -4, 40, 8);
    ctx.restore();

    const [dx, dy] = toPx(84, -80);
    ctx.save();
    ctx.translate(dx, dy);
    ctx.rotate(0.28);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(-6, -28, 12, 56);
    ctx.restore();

    this.topoCanvas = c;
    return c;
  }

  private buildClassCards(): void {
    const container = document.getElementById('deploy-class-cards')!;
    container.innerHTML = '';

    (Object.keys(CLASSES) as ClassId[]).forEach((cid) => {
      const c = CLASSES[cid];
      const w = WEAPONS[c.primaryWeaponId];
      const btn = document.createElement('button');
      btn.className = `class-card ${cid === this.selectedClass ? 'selected' : ''}`;
      btn.dataset.classId = cid;
      btn.innerHTML = `
        <div class="cc-head">
          <span class="cc-name">${c.name}</span>
          <span class="cc-role">${c.role}</span>
        </div>
        <div class="cc-weapon">${w.name}</div>
        <div class="cc-gadget">${c.gadget.name} • ${c.grenades}x FRAG</div>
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
  }

  public selectClass(cid: ClassId): void {
    this.selectedClass = cid;
    document.querySelectorAll('.class-card').forEach((el) => {
      el.classList.toggle('selected', (el as HTMLElement).dataset.classId === cid);
    });
    this.refreshLoadoutSummary();
  }

  private refreshLoadoutSummary(): void {
    const c = CLASSES[this.selectedClass];
    const el = document.getElementById('deploy-loadout-summary')!;
    el.innerHTML = `<strong>${c.name}</strong> — ${c.summary}`;
  }

  private bindUIEvents(): void {
    document.getElementById('btn-enter-battle')!.addEventListener('click', () => this.callbacks.onEnterDeploy());
    document.getElementById('btn-deploy-now')!.addEventListener('click', () =>
      this.callbacks.onDeployNow(this.selectedClass, this.selectedSpawnId)
    );
    document.getElementById('btn-resume')!.addEventListener('click', () => this.callbacks.onResume());
    document.getElementById('btn-redeploy')!.addEventListener('click', () => this.callbacks.onRedeploy());
    document.getElementById('btn-back-menu')!.addEventListener('click', () => this.callbacks.onReturnMenu());
    document.getElementById('btn-play-again')!.addEventListener('click', () => this.callbacks.onPlayAgain());

    // Direct HQ/Airfield Vehicle Deploy buttons (M1A2 Abrams, M1151 Humvee, AH-64D Apache, F-15E Strike Eagle)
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
    bindVehDeploy(this.el.vehBtnHeli, 'VEH_HELI');
    bindVehDeploy(this.el.vehBtnJet, 'VEH_JET');

    // Bind sliders & quality selectors cleanly (session-only state, no storage!)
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
    bindRange('menu-vol', (v) => (this.settings.volume = v / 100));
    bindRange('pause-vol', (v) => (this.settings.volume = v / 100));
    bindRange('pause-fov', (v) => (this.settings.fov = v));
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

    const volPct = Math.round(this.settings.volume * 100);
    (document.getElementById('menu-vol') as HTMLInputElement).value = String(volPct);
    (document.getElementById('pause-vol') as HTMLInputElement).value = String(volPct);
    document.getElementById('menu-vol-val')!.textContent = `${volPct}%`;
    document.getElementById('pause-vol-val')!.textContent = `${volPct}%`;

    (document.getElementById('pause-fov') as HTMLInputElement).value = String(this.settings.fov);
    document.getElementById('pause-fov-val')!.textContent = `${this.settings.fov}°`;
  }

  public setLoadingProgress(pct: number, status: string): void {
    this.loadingBar.style.width = `${Math.max(4, Math.min(100, pct))}%`;
    this.loadingStatus.textContent = status;
    this.loadingPct.textContent = `${Math.round(pct)}%`;
  }

  public setPhase(phase: GamePhase): void {
    this.deployTimer = 0;
    this.minimapTimer = 0;
    this.loadingScreen.classList.toggle('hidden', phase !== 'LOADING');
    this.mainMenu.classList.toggle('hidden', phase !== 'MENU');
    this.deployScreen.classList.toggle('hidden', phase !== 'DEPLOY');
    this.combatHud.classList.toggle('hidden', phase !== 'PLAYING');
    this.pauseMenu.classList.toggle('hidden', phase !== 'PAUSED');
    this.gameoverScreen.classList.toggle('hidden', phase !== 'GAMEOVER');
    this.worldMarkersEl.classList.toggle('hidden', phase !== 'PLAYING');
    if (phase !== 'PLAYING') {
      this.sniperScopeEl.classList.add('hidden');
      this.lmgScopeEl.classList.add('hidden');
      this.tankOpticEl.classList.add('hidden');
      this.tankOpticEl.classList.remove('flir-active');
      this.tank3pHudEl.classList.add('hidden');
      this.el.tank3pCompass.classList.add('hidden');
      this.jeepHudEl.classList.add('hidden');
      this.jeepHudEl.classList.remove('jeep-1p');
      this.el.jeepDash.classList.add('hidden');
      this.el.jeep1pBadge.classList.add('hidden');
      this.heliHudEl.classList.add('hidden');
      this.heliHudEl.classList.remove('heli-1p');
      this.el.heliAirframeTag.classList.add('hidden');
      this.el.vehVitals.classList.add('hidden');
      this.el.infVitals.classList.remove('hidden');
      this.el.capBanner.classList.add('hidden');
      this.el.interactPrompt.classList.add('hidden');
      this.el.aimLockBanner.classList.add('hidden');
      this.el.aimLockBanner.classList.remove('in-optic');
      this.scoreboardEl.classList.add('hidden');
    }
  }

  public setScoreboardVisible(show: boolean, conquest: ConquestMode, player: PlayerController, ai: AISystem): void {
    this.scoreboardEl.classList.toggle('hidden', !show);
    if (!show) return;

    document.getElementById('sb-us-tickets')!.textContent = String(Math.round(conquest.tickets.US));
    document.getElementById('sb-ru-tickets')!.textContent = String(Math.round(conquest.tickets.RU));

    const classTag: Record<ClassId, string> = {
      assault: 'AST',
      engineer: 'ENG',
      support: 'SUP',
      recon: 'RCN',
    };

    const allStats: CombatantStats[] = [player.stats, ...ai.bots.map((b) => b.stats)];
    const renderCol = (team: Team, containerId: string) => {
      const list = allStats.filter((s) => s.team === team).sort((a, b) => b.score - a.score);
      const el = document.getElementById(containerId)!;
      el.innerHTML = list
        .map(
          (s) => `
          <div class="sb-row ${s.isPlayer ? 'is-player' : ''}">
            <span>${s.name}</span>
            <span>${classTag[s.classId]}</span>
            <span>${s.kills}</span>
            <span>${s.deaths}</span>
            <span>${s.captures}</span>
            <span>${s.score}</span>
          </div>`
        )
        .join('');
    };
    renderCol('US', 'sb-rows-us');
    renderCol('RU', 'sb-rows-ru');
  }

  public showHitmarker(headshot: boolean, kill: boolean): void {
    this.hitmarkerEl.classList.remove('hidden', 'headshot', 'kill');
    if (kill) this.hitmarkerEl.classList.add('kill');
    else if (headshot) this.hitmarkerEl.classList.add('headshot');
    this.hitmarkerTimer = kill ? 0.28 : 0.16;
  }

  public pushScoreEvent(label: string, points: number, isKill = false): void {
    const feed = this.el.scoreFeed;
    const row = document.createElement('div');
    row.className = `sf-row ${isKill ? 'sf-kill' : ''}`;
    row.innerHTML = `<span>${label}</span><span class="sf-pts">+${points}</span>`;
    feed.appendChild(row);
    while (feed.children.length > 5) feed.removeChild(feed.firstChild!);
    setTimeout(() => row.remove(), 3200);
  }

  public pushKillFeed(killer: string, killerTeam: Team, victim: string, victimTeam: Team, weapon: string, headshot: boolean): void {
    const kf = this.el.killFeed;
    const row = document.createElement('div');
    row.className = 'kf-entry';
    row.innerHTML = `
      <span class="${killerTeam === 'US' ? 'kf-us' : 'kf-ru'}">${killer}</span>
      <span class="kf-weapon">${weapon}${headshot ? ' <b class="kf-hs">⌖HS</b>' : ''}</span>
      <span class="${victimTeam === 'US' ? 'kf-us' : 'kf-ru'}">${victim}</span>
    `;
    kf.prepend(row);
    while (kf.children.length > 5) kf.removeChild(kf.lastChild!);
    setTimeout(() => row.remove(), 5500);
  }

  public showCenterBanner(kicker: string, title: string, alert = false, priority = false): void {
    // Protect high-priority banners (like LEVOLUTION EVENT) from being overwritten by lower-priority streak callouts!
    if (this.bannerTimer > 0 && this.bannerPriorityActive && !priority) return;
    this.setText(this.el.cbKicker, kicker);
    this.setText(this.el.cbTitle, title);
    this.el.centerBanner.classList.remove('hidden', 'alert');
    if (alert) this.el.centerBanner.classList.add('alert');
    this.bannerTimer = priority ? 3.2 : 2.2;
    this.bannerPriorityActive = priority;
  }

  public showGameOver(winner: Team, conquest: ConquestMode, player: PlayerController): void {
    const titleEl = document.getElementById('go-title')!;
    const isWin = winner === 'US';
    titleEl.textContent = isWin ? 'VICTORY' : 'DEFEAT';
    titleEl.className = isWin ? 'victory' : 'defeat';
    document.getElementById('go-us-tickets')!.textContent = String(Math.round(conquest.tickets.US));
    document.getElementById('go-ru-tickets')!.textContent = String(Math.round(conquest.tickets.RU));

    const kd = player.stats.deaths > 0 ? (player.stats.kills / player.stats.deaths).toFixed(2) : player.stats.kills.toFixed(2);
    document.getElementById('go-stats-grid')!.innerHTML = `
      <div class="go-stat-card"><div class="go-stat-val">${player.stats.score}</div><div class="go-stat-lbl">COMBAT SCORE</div></div>
      <div class="go-stat-card"><div class="go-stat-val">${player.stats.kills}</div><div class="go-stat-lbl">ELIMINATIONS</div></div>
      <div class="go-stat-card"><div class="go-stat-val">${kd}</div><div class="go-stat-lbl">K / D RATIO</div></div>
      <div class="go-stat-card"><div class="go-stat-val">${player.stats.captures}</div><div class="go-stat-lbl">FLAGS CAPTURED</div></div>
    `;
  }

  /** Renders live Topographic Tactical Deploy Map, Direct HQ/Airfield Vehicle Deploy & clickable objective/HQ spawn nodes (throttled to 15 Hz!) */
  public updateDeployScreen(conquest: ConquestMode, terrain: TerrainSystem, ai: AISystem, vehicles: VehicleSystem, dt = 0.066): void {
    this.deployTimer -= dt;
    if (this.deployTimer > 0) return;
    this.deployTimer = 0.066;

    this.setText(this.el.deployTicketsUs, String(Math.round(conquest.tickets.US)));
    this.setText(this.el.deployTicketsRu, String(Math.round(conquest.tickets.RU)));

    // Live US vehicle availability counts (unmanned OR AI-crewed vehicles can be commanded immediately by the player!)
    const countAvail = (type: VehicleType) =>
      vehicles.vehicles.filter(
        (v) => v.alive && v.homeTeam === 'US' && v.type === type && v.driverId !== 'player'
      ).length;
    const availTank = countAvail('tank');
    const availJeep = countAvail('jeep');
    const availHeli = countAvail('helicopter');
    const availJet = countAvail('jet');

    this.setText(this.el.vehCntTank, String(availTank));
    this.setText(this.el.vehCntJeep, String(availJeep));
    this.setText(this.el.vehCntHeli, String(availHeli));
    this.setText(this.el.vehCntJet, String(availJet));
    this.el.vehBtnTank.disabled = availTank === 0;
    this.el.vehBtnJeep.disabled = availJeep === 0;
    this.el.vehBtnHeli.disabled = availHeli === 0;
    this.el.vehBtnJet.disabled = availJet === 0;

    const options: SpawnPointOption[] = [
      { id: 'HQ_US', label: 'US MAIN HQ', shortTag: 'HQ', x: HQ_SPAWNS.US.x, z: HQ_SPAWNS.US.z, available: true, owner: 'US' },
      ...conquest.objectives.map((o) => ({
        id: `OBJ_${o.def.id}`,
        label: `${o.def.id} — ${o.def.name}`,
        shortTag: o.def.id,
        x: o.def.x,
        z: o.def.z,
        available: o.owner === 'US',
        owner: o.owner,
      })),
    ];

    const vehLabels: Record<string, { label: string; avail: boolean }> = {
      VEH_TANK: { label: 'US HQ — M1A2 ABRAMS', avail: availTank > 0 },
      VEH_JEEP: { label: 'US HQ — M1151 HUMVEE', avail: availJeep > 0 },
      VEH_HELI: { label: 'US HQ — AH-64D APACHE', avail: availHeli > 0 },
      VEH_JET: { label: 'AIRFIELD D — F-15E STRIKE EAGLE', avail: availJet > 0 },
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
    this.el.vehBtnHeli.classList.toggle('selected', this.selectedSpawnId === 'VEH_HELI');
    this.el.vehBtnJet.classList.toggle('selected', this.selectedSpawnId === 'VEH_JET');

    const ctx = this.deployRadarCtx;
    const W = this.deployRadarCanvas.width;
    const H = this.deployRadarCanvas.height;
    ctx.clearRect(0, 0, W, H);

    // Draw real Caspian Valley topographic relief, roads, river, bridge & runway!
    const topo = this.ensureTopoCanvas(terrain);
    ctx.globalAlpha = 0.88;
    ctx.drawImage(topo, 0, 0, W, H);
    ctx.globalAlpha = 1.0;

    // Subtle military sector grid
    ctx.strokeStyle = 'rgba(180, 210, 238, 0.10)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 68) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 55) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    const toPx = (wx: number, wz: number): [number, number] => [
      ((wx + MAP_HALF) / MAP_SIZE) * W,
      (1 - (wz + MAP_HALF) / MAP_SIZE) * H,
    ];

    // Draw live AI soldiers & distinct Tank/Heli/Jeep silhouettes on the deploy map!
    for (const bot of ai.bots) {
      if (!bot.alive || bot.vehicle) continue;
      const [px, py] = toPx(bot.position.x, bot.position.z);
      ctx.fillStyle = bot.stats.team === 'US' ? '#38bdf8' : 'rgba(255, 90, 54, 0.8)';
      ctx.beginPath();
      ctx.arc(px, py, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const v of vehicles.vehicles) {
      if (!v.alive) continue;
      let [px, py] = toPx(v.position.x, v.position.z);
      // Offset parked HQ aircraft & Objective A tank cleanly away from map badges so icons never overlap!
      if (v.type === 'helicopter' && Math.hypot(v.position.x - HQ_SPAWNS.US.x, v.position.z - HQ_SPAWNS.US.z) < 26) {
        px += 18;
        py -= 14;
      } else if (v.type === 'helicopter' && Math.hypot(v.position.x - HQ_SPAWNS.RU.x, v.position.z - HQ_SPAWNS.RU.z) < 28) {
        px -= 26;
        py -= 10;
      } else if (v.type === 'tank' && Math.hypot(v.position.x - conquest.objectives[0].def.x, v.position.z - conquest.objectives[0].def.z) < 26) {
        px += 18;
        py -= 14;
      }
      this.drawVehicleIcon(ctx, px, py, v.type, v.team === 'US' ? '#7dd3fc' : '#ff7744');
    }

    // Draw RU MAIN HQ non-spawnable stronghold indicator at top-right of tactical map!
    const [ruX, ruY] = toPx(HQ_SPAWNS.RU.x, HQ_SPAWNS.RU.z);
    ctx.fillStyle = 'rgba(104, 24, 15, 0.90)';
    ctx.strokeStyle = '#ff5a36';
    ctx.lineWidth = 2;
    ctx.fillRect(ruX - 16, ruY - 14, 32, 28);
    ctx.strokeRect(ruX - 16, ruY - 14, 32, 28);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px Barlow Condensed, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('RU', ruX, ruY + 0.5);
    ctx.fillStyle = 'rgba(8, 13, 20, 0.86)';
    ctx.fillRect(ruX - 36, ruY + 18, 72, 14);
    ctx.fillStyle = '#fca5a5';
    ctx.font = 'bold 9px JetBrains Mono, monospace';
    ctx.fillText('RU MAIN HQ', ruX, ruY + 25.5);

    // Sync clickable spawn buttons (label-top on B & D so B never overlaps C, and D stays above runway!)
    const nodesEl = this.el.deploySpawnNodes;
    if (nodesEl.children.length !== options.length) {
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
      btn.style.left = `${(px / W) * 100}%`;
      btn.style.top = `${(py / H) * 100}%`;
      const labelTop = opt.id === 'OBJ_B' || opt.id === 'OBJ_D' ? 'label-top' : '';
      btn.className = `spawn-node ${labelTop} ${opt.owner === 'US' ? 'us' : opt.owner === 'RU' ? 'ru' : ''} ${
        opt.id === this.selectedSpawnId ? 'selected' : ''
      } ${!opt.available ? 'disabled' : ''}`;
    });
  }

  private readonly rangePickPredicate = (m: any) => m.isPickable && m.isEnabled();
  private tmpWmPos = new Vector3();
  private tmpWmDelta = new Vector3();
  private tmpWmProj = new Vector3();
  private tmpWmTransform = new Matrix();

  /** GPU-composited zero-reflow marker placement with numeric 0.5px dirty check (ZERO string allocs when steady!) */
  private setMarkerPos(el: HTMLElement, x: number, y: number): void {
    const rx = Math.round(x * 2) * 0.5;
    const ry = Math.round(y * 2) * 0.5;
    const prev = this.markerPosCache.get(el);
    if (!prev) {
      this.markerPosCache.set(el, { x: rx, y: ry });
      el.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -100%)`;
    } else if (prev.x !== rx || prev.y !== ry) {
      prev.x = rx;
      prev.y = ry;
      el.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -100%)`;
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
    camera: Camera
  ): void {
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
        e.centerBanner.classList.add('hidden');
      }
    }

    // Screen Damage & Suppression Vignettes (dirty-checked for zero redundant CSSOM mutations at 240 FPS!)
    const lowHpFactor = player.hp < 35 ? (1 - player.hp / 35) * 0.65 : 0;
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

    // Directional Damage Ring (dirty-checked!)
    if (player.lastDamageTimer > 0) {
      const drOp = Math.min(1, player.lastDamageTimer).toFixed(2);
      if (drOp !== this.lastDmgRingOp) {
        this.lastDmgRingOp = drOp;
        e.dmgRing.style.opacity = drOp;
      }
      const drTf = `rotate(${((player.lastDamageAngle * 180) / Math.PI).toFixed(1)}deg)`;
      if (drTf !== this.lastDmgRingTf) {
        this.lastDmgRingTf = drTf;
        e.dmgRing.style.transform = drTf;
      }
    } else if (this.lastDmgRingOp !== '0') {
      this.lastDmgRingOp = '0';
      e.dmgRing.style.opacity = '0';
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

    // Match Timer & FPS
    const mins = Math.floor(conquest.timeRemaining / 60);
    const secs = Math.floor(conquest.timeRemaining % 60);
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

    // Active Vehicle & Mode Classification
    const v = player.currentVehicle;
    const activeWep = player.getActiveWeapon();
    const sniperScoped = !v && player.isAds && Boolean(activeWep.isScoped) && activeWep.scopeType !== 'lmg';
    const lmgScoped = !v && player.isAds && Boolean(activeWep.isScoped) && activeWep.scopeType === 'lmg';
    const anyScoped = sniperScoped || lmgScoped;
    const tankOpticOn = Boolean(v && v.type === 'tank' && v.isFirstPersonCam);
    const tank3pOn = Boolean(v && v.type === 'tank' && !v.isFirstPersonCam);
    const jeepHudOn = Boolean(v && v.type === 'jeep');
    const jeep1pOn = Boolean(jeepHudOn && v?.isFirstPersonCam);
    const heliHudOn = Boolean(v && (v.type === 'helicopter' || v.type === 'jet'));

    // Pointer-Lock Tactical Pill (context-aware for infantry vs vehicles, cleanly above Tank 1P FCS!)
    const showAimLock = !player.pointerLocked && this.bannerTimer <= 0;
    this.setToggle(e.aimLockBanner, 'hidden', !showAimLock);
    this.setToggle(e.aimLockBanner, 'in-optic', tankOpticOn);
    if (showAimLock) {
      const aimHint =
        v?.type === 'tank'
          ? 'CLICK SCREEN TO LOCK AIM  •  [C] 1P/3P  •  [T] FLIR  •  [ALT] 360°  •  [SCROLL] ZOOM'
          : v?.type === 'jet'
          ? 'CLICK TO LOCK AIM  •  [W/S] THR  •  [SHIFT] HIGH-ALPHA  •  [ALT] 360°  •  [C] CAM'
          : v?.type === 'helicopter'
          ? 'CLICK TO LOCK AIM  •  [SHIFT/CTRL] COLL  •  [W/S/A/D] CYCLIC  •  [H] HOVER  •  [ALT] 360°'
          : v
          ? 'CLICK SCREEN TO LOCK AIM  •  [C] 1P/3P  •  [ALT] 360°  •  [SCROLL] ZOOM'
          : 'CLICK SCREEN TO LOCK MOUSE AIM  •  [V] TOGGLE ADS  •  [SCROLL] SCOPE ZOOM  •  [P] PAUSE';
      this.setText(e.aimLockText, aimHint);
    }

    // Objective Capture Banner when standing inside a flag zone (auto-shifts below #aim-lock-banner or Tank Optic header!)
    const capBannerVisible = Boolean(playerObj && this.bannerTimer <= 0);
    if (capBannerVisible && playerObj) {
      this.setToggle(e.capBanner, 'hidden', false);
      this.setToggle(e.capBanner, 'below-aim-banner', showAimLock && !tankOpticOn);
      this.setToggle(e.capBanner, 'in-optic', tankOpticOn);
      this.setText(e.capFlagId, playerObj.def.id);
      this.setText(e.capFlagName, playerObj.def.name);
      this.setText(
        e.capStatus,
        playerObj.contested ? 'CONTESTED' : playerObj.owner === 'US' && playerObj.progress >= 99 ? 'SECURED' : 'CAPTURING'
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

    // Minimap Sector Label (Zeno Border -> Swimming -> Objective -> Parachute -> Free-Look -> Caspian Valley)
    if (player.borderSlowFactor < 0.92) {
      this.setText(e.hudSector, `BORDER DAMPING ${Math.round(player.borderSlowFactor * 100)}%`);
    } else if (!v && player.isSwimming) {
      this.setText(e.hudSector, 'SWIMMING — CASPIAN RIVER');
    } else if (v && player.isFreeLooking) {
      this.setText(e.hudSector, '360° FREE-LOOK ORBIT');
    } else if (playerObj && this.bannerTimer <= 0) {
      this.setText(e.hudSector, `${playerObj.def.id} // ${playerObj.def.shortName}`);
    } else if (player.isParachuting) {
      this.setText(e.hudSector, 'PARACHUTE DESCENT');
    } else {
      this.setText(e.hudSector, 'CASPIAN VALLEY');
    }

    // Class Badge
    this.setText(e.hudClass, CLASSES[player.stats.classId].name);

    // Vehicle & Scope Overlay Visibility Toggles (100% dirty-checked!)
    this.setToggle(this.sniperScopeEl, 'hidden', !sniperScoped);
    this.setToggle(this.lmgScopeEl, 'hidden', !lmgScoped);
    this.setToggle(this.tankOpticEl, 'hidden', !tankOpticOn);
    this.setToggle(this.tankOpticEl, 'flir-active', Boolean(tankOpticOn && v?.isThermalOptic));
    this.setToggle(this.tank3pHudEl, 'hidden', !tank3pOn);
    this.setToggle(e.tank3pCompass, 'hidden', !tank3pOn);
    this.setToggle(this.jeepHudEl, 'hidden', !jeepHudOn);
    this.setToggle(this.jeepHudEl, 'jeep-1p', jeep1pOn);
    this.setToggle(e.jeepDash, 'hidden', !jeepHudOn);
    this.setToggle(this.heliHudEl, 'hidden', !heliHudOn);
    this.setToggle(this.heliHudEl, 'heli-1p', Boolean(heliHudOn && v?.isFirstPersonCam));

    // Suppress static top-center vehicle badges whenever #capture-banner or #center-banner occupies that slot (ZERO overlap!)
    const topSlotBusy = capBannerVisible || this.bannerTimer > 0;
    this.setToggle(e.jeep1pBadge, 'hidden', !jeep1pOn || topSlotBusy);
    this.setToggle(e.heliAirframeTag, 'hidden', !heliHudOn || topSlotBusy);

    // Hide infantry quick-controls strip whenever in ANY vehicle OR looking through Sniper/LMG Scope!
    if (e.quickControls) this.setToggle(e.quickControls, 'hidden', Boolean(v) || anyScoped);

    // Never allow center alert banner to obstruct Sniper/LMG Scope, Tank 1P Gunner Optic, Jeep 1P, or Air Avionics!
    if (anyScoped || tankOpticOn || heliHudOn || (jeepHudOn && v?.isFirstPersonCam)) {
      this.setToggle(e.centerBanner, 'hidden', true);
    }

    // Generic Infantry Crosshair visibility & spread: hidden in ALL vehicles (each has bespoke reticle!), ADS, scoped, and swimming!
    const hideCrosshair = Boolean(v) || anyScoped || player.isAds || player.isSwimming;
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
    if (doRangePick && (anyScoped || tankOpticOn)) {
      this.rangefinderTimer = 0.12;
    }

    if (anyScoped) {
      if (doRangePick) {
        const pick = this.scene.pick(this.viewportW * 0.5, this.viewportH * 0.5, this.rangePickPredicate);
        const dist = pick?.hit && pick.pickedPoint ? Math.round(Vector3.Distance(camera.position, pick.pickedPoint)) : 250;
        this.cachedScopeRange = `${dist}m`;
      }
      const zoomTxt = `${player.scopeZoom.toFixed(1)}x`;
      if (sniperScoped) {
        this.setText(e.scopeZoom, zoomTxt);
        this.setText(e.scopeRange, this.cachedScopeRange);
        this.setText(e.scopeBreath, player.isHoldingBreath ? 'BREATH STEADY ●' : 'HOLD [SHIFT] STEADY');
      } else {
        this.setText(e.lmgScopeZoom, zoomTxt);
        this.setText(e.lmgScopeRange, this.cachedScopeRange);
      }
    }

    // ==================== TANK 1P GUNNER OPTIC (DAYLIGHT & WHITE-HOT FLIR) ====================
    if (tankOpticOn && v) {
      const isRuTank = v.homeTeam === 'RU' || v.name.includes('T-90');
      this.setText(e.tankOpticTitle, isRuTank ? 'T-90AM // FCS' : 'M1A2 ABRAMS // FCS');
      this.setText(e.tankOpticZoom, `ZOOM: ${player.vehicleOpticZoom.toFixed(1)}X`);

      const reloadFrac = Math.max(0, Math.min(1, 1 - v.primaryCooldown / v.primaryReloadTime));
      const reloadW = `${Math.round(reloadFrac * 100)}%`;
      if (reloadW !== this.lastTankReloadW) {
        this.lastTankReloadW = reloadW;
        e.tankReloadFill.style.width = reloadW;
      }
      this.setToggle(e.tankReloadFill, 'reloading', v.primaryCooldown > 0);
      this.setText(e.tankShellReady, v.primaryCooldown <= 0 ? 'READY' : `RELOAD ${v.primaryCooldown.toFixed(1)}S`);
      this.setText(e.tankOpticMode, v.isThermalOptic ? 'FLIR THERMAL // WHITE-HOT' : 'DAYLIGHT TELEMETRY');

      // 7.62 Coax Heat Bar inside 1P Optic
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

      // Speedometer + Gear Readout inside 1P Optic
      const spdKmh = v.speedKmh;
      this.setText(e.tankOpticSpeed, String(Math.round(Math.abs(spdKmh))).padStart(2, '0'));
      const isRev = spdKmh < -1.5 || (Math.abs(spdKmh) < 2 && v.throttleInput < -0.15);
      const isFwd = !isRev && (spdKmh > 1.5 || v.throttleInput > 0.15);
      this.setText(e.tankOpticGear, isRev ? 'REV' : isFwd ? 'FWD' : 'NEUT');
      this.setClass(e.tankOpticGear, isRev ? 'gear-pill rev' : isFwd ? 'gear-pill fwd' : 'gear-pill neut');

      // Hull / Turret Azimuth SVG
      const relDeg = ((v.turretYaw - v.yaw) * 180) / Math.PI;
      const tankTf = `rotate(${relDeg.toFixed(1)} 40 40)`;
      if (tankTf !== this.lastTankTurretTf) {
        this.lastTankTurretTf = tankTf;
        e.tankTurretSvg.setAttribute('transform', tankTf);
      }
      if (doRangePick) {
        const pick = this.scene.pick(this.viewportW * 0.5, this.viewportH * 0.5, this.rangePickPredicate);
        this.cachedTankRange = pick?.hit && pick.pickedPoint ? `${Math.round(Vector3.Distance(camera.position, pick.pickedPoint))}M` : '---M';
      }
      this.setText(e.tankOpticRange, `RNG: ${this.cachedTankRange}`);
    }

    // ==================== TANK 3P COMMANDER HUD & TELEMETRY STRIP ====================
    if (tank3pOn && v) {
      const reloadFrac = Math.max(0, Math.min(1, 1 - v.primaryCooldown / v.primaryReloadTime));
      const isReloading = v.primaryCooldown > 0;

      // Live SVG circular 120mm reload progress ring around center ballistic pipper (r=28 -> C=175.93)
      const ringOff = ((1 - reloadFrac) * 175.93).toFixed(1);
      if (ringOff !== this.lastTank3pRingOff) {
        this.lastTank3pRingOff = ringOff;
        e.tank3pReloadRing.style.strokeDashoffset = ringOff;
      }
      this.setToggle(e.tank3pReloadRing, 'reloading', isReloading);
      this.setToggle(e.tank3pReloadRing, 'ready', !isReloading);
      this.setToggle(e.tank3pReticleStatus, 'reloading', isReloading);
      this.setText(e.tank3pReticleStatus, isReloading ? `LOAD ${v.primaryCooldown.toFixed(1)}S` : '120MM RDY');
      this.setToggle(e.tank3pReticleCoax, 'hidden', !v.secondaryOverheated);

      // Hull-vs-Turret Azimuth SVG & signed offset degrees
      const relDeg = (((v.turretYaw - v.yaw) * 180) / Math.PI + 540) % 360 - 180;
      const tank3pTf = `rotate(${relDeg.toFixed(1)} 40 40)`;
      if (tank3pTf !== this.lastTank3pTurretTf) {
        this.lastTank3pTurretTf = tank3pTf;
        e.tank3pTurretSvg.setAttribute('transform', tank3pTf);
      }
      const sign = relDeg > 1 ? '+' : relDeg < -1 ? '-' : '';
      this.setText(e.tank3pDeg, `${sign}${Math.round(Math.abs(relDeg)).toString().padStart(2, '0')}°`);

      // Digital KM/H Speedometer + Gear + Deep Water Alert
      const spdKmh = v.speedKmh;
      this.setText(e.tank3pSpeed, String(Math.round(Math.abs(spdKmh))).padStart(2, '0'));
      const isRev = spdKmh < -1.5 || (Math.abs(spdKmh) < 2 && v.throttleInput < -0.15);
      const isFwd = !isRev && (spdKmh > 1.5 || v.throttleInput > 0.15);
      this.setText(e.tank3pGear, isRev ? 'REV' : isFwd ? 'FWD' : 'NEUT');
      this.setClass(e.tank3pGear, isRev ? 'gear-pill rev' : isFwd ? 'gear-pill fwd' : 'gear-pill neut');
      this.setToggle(e.tank3pWater, 'hidden', !v.inDeepWater);

      // 120MM APFSDS-T Reload Bar
      const reloadW = `${Math.round(reloadFrac * 100)}%`;
      if (reloadW !== this.lastTank3pReloadW) {
        this.lastTank3pReloadW = reloadW;
        e.tank3pReloadFill.style.width = reloadW;
      }
      this.setToggle(e.tank3pReloadFill, 'reloading', isReloading);
      this.setText(e.tank3pShellStatus, isReloading ? `RELOAD ${v.primaryCooldown.toFixed(1)}S` : 'READY');
      this.setClass(e.tank3pShellStatus, isReloading ? 't3p-val reloading' : 't3p-val ready');

      // 7.62 COAX Heat Bar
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

    // ==================== TACTICAL SCOUT HUMVEE / GAZ TIGR HUD (3P & 1P) ====================
    if (jeepHudOn && v) {
      // 1P .50 Cal Gunner Sight Header Badge (visibility strictly governed above by !jeep1pOn || topSlotBusy!)
      if (v.isFirstPersonCam) {
        this.setText(e.jeep1pBadge, `${v.name} // 1P .50 CAL GUNNER SIGHT`);
      }

      // .50 Cal HMG Barrel Heat (Reticle + Dash synced cleanly!)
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

      // Chassis vs Roof .50 Cal Turret Azimuth SVG
      const relDeg = (((v.turretYaw - v.yaw) * 180) / Math.PI + 540) % 360 - 180;
      const jeepTf = `rotate(${relDeg.toFixed(1)} 40 40)`;
      if (jeepTf !== this.lastJeepTurretTf) {
        this.lastJeepTurretTf = jeepTf;
        e.jeepTurretSvg.setAttribute('transform', jeepTf);
      }
      const sign = relDeg > 1 ? '+' : relDeg < -1 ? '-' : '';
      this.setText(e.jeepTurretDeg, `${sign}${Math.round(Math.abs(relDeg)).toString().padStart(2, '0')}°`);

      // Digital KM/H Speedometer + Gear / TURBO Badge + IR Smoke Pill
      const spdKmh = v.speedKmh;
      this.setText(e.jeepSpeed, String(Math.round(Math.abs(spdKmh))).padStart(2, '0'));
      if (v.isBoosting) {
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

      // TURBO BOOST [SHIFT] Energy Bar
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

    // ==================== ATTACK HELICOPTER & FIGHTER JET AVIONICS HUD ====================
    if (heliHudOn && v) {
      const isJet = v.type === 'jet';
      if (isJet) {
        const isRuJet = v.homeTeam === 'RU' || v.name.includes('SU-35');
        this.setText(e.heliAirframeTag, isRuJet ? 'SU-35S FLANKER // IRBIS-E' : 'F-15E STRIKE EAGLE // APG-70');
        this.setText(e.heliCollLabel, 'THR');
        this.setText(e.heliWpnSecondaryTag, 'AGM-65');
        this.setText(e.heliWpnPrimaryTag, '20MM');
      } else {
        const isRuHeli = v.homeTeam === 'RU' || v.name.includes('MI-28');
        this.setText(e.heliAirframeTag, isRuHeli ? 'MI-28N HAVOC // OPS-28' : 'AH-64D APACHE // IHADSS');
        this.setText(e.heliCollLabel, 'COLL');
        this.setText(e.heliWpnSecondaryTag, 'HYDRA');
        this.setText(e.heliWpnPrimaryTag, '30MM');
      }

      const desiredAirMode = isJet ? 'jet' : 'heli';
      if (this.lastAirCtrlMode !== desiredAirMode) {
        this.lastAirCtrlMode = desiredAirMode;
        e.heliCtrlBar.innerHTML = isJet
          ? '<span><b>W/S</b> THR</span><span><b>A/D</b> ROLL</span><span><b>SHIFT</b> HI-ALPHA</span><span><b>R+MOUSE</b> ROLL</span><span><b>ALT</b> 360°</span><span><b>LMB</b> 20MM</span><span><b>RMB</b> AGM-65</span><span><b>C</b> CAM</span><span><b>E</b> EJECT</span>'
          : '<span><b>SHIFT/CTRL</b> COLL</span><span><b>WASD</b> CYCLIC</span><span><b>R+MOUSE</b> ROLL</span><span><b>ALT</b> 360°</span><span><b>LMB/RMB</b> WPN</span><span><b>H</b> HOVER</span><span><b>C</b> CAM</span><span><b>E</b> BAIL</span>';
      }

      // Airspeed (KM/H) & Persistent UTG Collective / Afterburner Throttle Gauge
      const spdKmh = Math.round(Math.abs(v.speedKmh));
      this.setText(e.heliSpd, String(spdKmh).padStart(3, '0'));
      const altAglRaw = v.position.y - terrain.getHeightAt(v.position.x, v.position.z);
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

      // Radar Altitude AGL + Live VSI + Flashing LOW ALT // PULL UP Warning
      const alt = Math.max(0, Math.round(altAglRaw));
      this.setText(e.heliAlt, String(alt).padStart(2, '0'));
      const vsi = v.verticalSpeed;
      this.setText(e.heliVsi, `${vsi >= 0 ? '+' : ''}${vsi.toFixed(1)}`);
      this.setToggle(e.heliVsi, 'sink', vsi < -1.5 && vsi >= -4.0);
      this.setToggle(e.heliVsi, 'danger', vsi < -4.0);
      const lowAltWarn = alt > 1.2 && alt < (isJet ? 18 : 12) && vsi < (isJet ? -4.5 : -2.5);
      this.setToggle(e.heliLowAltWarn, 'hidden', !lowAltWarn);

      // Dynamic Artificial Horizon & Pitch Ladder
      const horizonTf = `rotate(${((-v.roll * 180) / Math.PI).toFixed(1)}deg) translateY(${(v.pitch * 110).toFixed(1)}px)`;
      if (horizonTf !== this.lastHeliHorizonTf) {
        this.lastHeliHorizonTf = horizonTf;
        e.heliHorizon.style.transform = horizonTf;
      }

      // Rocket / AGM-65 Missile Pod Rack (dirty-checked on ammo & pod size!)
      if (v.rocketsAmmo !== this.lastHeliRocketsCount || v.maxRockets !== this.lastAirMaxRockets) {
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

      // 30MM / 20MM Cannon Heat Bar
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

      // Avionics Mode Pills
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

    // Bottom Right Vitals & Weapon
    this.setToggle(e.vehVitals, 'hidden', !v);
    this.setToggle(e.infVitals, 'hidden', Boolean(v));

    if (v) {
      this.setText(e.vehName, v.name);
      this.setText(
        e.vehSeat,
        v.type === 'jet'
          ? v.isFirstPersonCam
            ? '1P FIGHTER COCKPIT'
            : '3P STRIKE PILOT'
          : v.type === 'helicopter'
          ? v.isFirstPersonCam
            ? '1P COCKPIT'
            : '3P PILOT / GUNNER'
          : v.type === 'jeep'
          ? v.isFirstPersonCam
            ? '1P .50 CAL GUNNER'
            : '3P SCOUT CREW'
          : v.isFirstPersonCam
          ? v.isThermalOptic
            ? '1P FLIR OPTIC'
            : '1P GUNNER OPTIC'
          : '3P COMMANDER'
      );
      const pct = Math.max(0, Math.round((v.hp / v.maxHp) * 100));
      const vehArmorW = `${pct}%`;
      if (vehArmorW !== this.lastVehArmorW) {
        this.lastVehArmorW = vehArmorW;
        e.vehArmorFill.style.width = vehArmorW;
      }
      this.setToggle(e.vehArmorFill, 'damaged', pct < 50 && pct >= 25);
      this.setToggle(e.vehArmorFill, 'critical', pct < 25);
      this.setText(e.vehArmorVal, vehArmorW);
      this.setText(
        e.vehAmmoPri,
        v.type === 'tank'
          ? v.primaryCooldown <= 0
            ? '120MM READY'
            : `120MM ${v.primaryCooldown.toFixed(1)}S`
          : v.type === 'jet'
          ? v.secondaryOverheated
            ? '20MM OVERHEAT'
            : v.highAlphaActive
            ? 'HIGH-ALPHA ACTIVE'
            : `AGM-65 ${v.rocketsAmmo}/${v.maxRockets}`
          : v.type === 'helicopter'
          ? v.secondaryOverheated
            ? '30MM OVERHEAT'
            : `HYDRA ${v.rocketsAmmo}/${v.maxRockets}`
          : v.secondaryOverheated
          ? '.50 CAL OVERHEAT'
          : v.isBoosting
          ? 'TURBO ENGAGED'
          : '.50 CAL HMG RDY'
      );
      this.setText(
        e.vehCm,
        v.cmCooldown <= 0
          ? v.type === 'helicopter' || v.type === 'jet'
            ? '[X] FLARES RDY'
            : '[X] IR SMOKE RDY'
          : `[X] ${Math.ceil(v.cmCooldown)}S`
      );
    } else {
      const slot = player.getActiveSlot();
      const cdef = CLASSES[player.stats.classId];
      this.setText(e.weaponName, player.isReloading ? 'RELOADING...' : slot.def.name);
      const fireTag = player.airstrikeReady
        ? `${slot.def.fireMode} • [5] F-15 STRIKE`
        : player.isAdsToggled
        ? `${slot.def.fireMode} • ADS LOCK [V]`
        : slot.def.fireMode;
      this.setText(e.fireMode, fireTag);
      this.setText(e.ammoMag, String(slot.mag));
      this.setToggle(e.ammoMag, 'low', slot.mag <= Math.ceil(slot.def.magSize * 0.25));
      this.setText(e.ammoReserve, String(slot.reserve));

      this.setText(e.slotNames[0], player.slots[0]?.def.shortName ?? '');
      this.setText(e.slotNames[1], player.slots[1]?.def.shortName ?? '');
      this.setText(e.slotNames[2], cdef.gadget.shortName);
      this.setText(e.slotNames[3], `FRAG x${player.grenades}`);
      for (let idx = 0; idx < e.slotItems.length; idx++) {
        this.setToggle(e.slotItems[idx], 'active', idx === player.activeSlot);
      }

      const hpInt = Math.ceil(player.hp);
      this.setText(e.healthVal, String(hpInt));
      const healthW = `${hpInt}%`;
      if (healthW !== this.lastHealthW) {
        this.lastHealthW = healthW;
        e.healthFill.style.width = healthW;
      }
      this.setToggle(e.healthFill, 'critical', hpInt <= 30);
    }

    // Vehicle Interaction Prompt (including enemy RU vehicles: HIJACK if AI-driven, CAPTURE if unmanned!)
    if (!v && !anyScoped) {
      const nearV = vehicles.getNearestEnterable(player.position);
      if (nearV) {
        this.setToggle(e.interactPrompt, 'hidden', false);
        const verb =
          nearV.driverId && nearV.driverId !== 'player' && nearV.team === 'RU'
            ? 'HIJACK'
            : nearV.homeTeam === 'RU'
            ? 'CAPTURE'
            : 'ENTER';
        this.setText(e.interactText, `${verb} ${nearV.name}`);
      } else {
        this.setToggle(e.interactPrompt, 'hidden', true);
      }
    } else {
      this.setToggle(e.interactPrompt, 'hidden', true);
    }

    // Throttle 2D Canvas minimap rasterization to 30 Hz (8x less main-thread overhead at 240 FPS!)
    this.minimapTimer -= dt;
    if (this.minimapTimer <= 0) {
      this.minimapTimer = 0.033;
      this.renderMinimap(player, camYaw, conquest, terrain, ai, vehicles);
    }
    this.renderWorldMarkers(camera, player, conquest, terrain, destruction, ai, vehicles, capBannerVisible);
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
      // Crisp swept-wing Fighter Jet silhouette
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

  private renderMinimap(
    player: PlayerController,
    headingYaw: number,
    conquest: ConquestMode,
    terrain: TerrainSystem,
    ai: AISystem,
    vehicles: VehicleSystem
  ): void {
    const ctx = this.minimapCtx;
    const S = this.minimapCanvas.width;
    const half = S * 0.5;
    const rangeMeters = 135;
    const scale = half / rangeMeters;

    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = '#0b141f';
    ctx.fillRect(0, 0, S, S);

    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(-headingYaw);

    // Draw real rotated Topographic Terrain, River, Roads & Bridge underneath radar!
    const topo = this.ensureTopoCanvas(terrain);
    const mapPxSize = MAP_SIZE * scale;
    const oxMap = (-MAP_HALF - player.position.x) * scale;
    const oyMap = -(MAP_HALF - player.position.z) * scale;
    ctx.globalAlpha = 0.85;
    ctx.drawImage(topo, oxMap, oyMap, mapPxSize, mapPxSize);
    ctx.globalAlpha = 1.0;

    // Tactical range rings
    ctx.strokeStyle = 'rgba(180, 210, 238, 0.16)';
    ctx.lineWidth = 1;
    for (const r of [40, 80, 120]) {
      ctx.beginPath();
      ctx.arc(0, 0, r * scale, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Capture Objectives A–E
    for (const obj of conquest.objectives) {
      const ox = (obj.def.x - player.position.x) * scale;
      const oy = -(obj.def.z - player.position.z) * scale;
      ctx.strokeStyle = obj.owner === 'US' ? '#38bdf8' : obj.owner === 'RU' ? '#ff5a36' : '#cbd5e1';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(ox, oy, obj.def.radius * scale, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(7, 12, 18, 0.82)';
      ctx.beginPath();
      ctx.arc(ox, oy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.font = 'bold 11px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(obj.def.id, ox, oy + 0.5);
    }

    const now = performance.now() * 0.001;

    for (const bot of ai.bots) {
      if (!bot.alive || bot.vehicle) continue;
      const isSpotted = bot.spottedUntil > now || bot.muzzleTimer > 0;
      if (bot.stats.team === 'RU' && !isSpotted) continue;
      const bx = (bot.position.x - player.position.x) * scale;
      const by = -(bot.position.z - player.position.z) * scale;
      if (Math.hypot(bx, by) > half * 1.35) continue;

      ctx.fillStyle = bot.stats.team === 'US' ? '#38bdf8' : '#ff5a36';
      ctx.beginPath();
      if (bot.stats.team === 'US') {
        ctx.arc(bx, by, 3, 0, Math.PI * 2);
      } else {
        ctx.moveTo(bx, by - 4);
        ctx.lineTo(bx + 4, by + 3);
        ctx.lineTo(bx - 4, by + 3);
        ctx.closePath();
      }
      ctx.fill();
    }

    for (const veh of vehicles.vehicles) {
      if (!veh.alive) continue;
      if (veh.team === 'RU' && veh.spottedUntil < now && Vector3.Distance(veh.position, player.position) > 95) continue;
      const vx = (veh.position.x - player.position.x) * scale;
      const vy = -(veh.position.z - player.position.z) * scale;
      if (Math.hypot(vx, vy) > half * 1.35) continue;
      this.drawVehicleIcon(ctx, vx, vy, veh.type, veh.team === 'US' ? '#7dd3fc' : veh.team === 'RU' ? '#ff5a36' : '#cbd5e1');
    }

    ctx.restore();

    // Dynamic Rotating North ('N') Indicator orbiting the radar perimeter!
    const northAngle = -headingYaw - Math.PI * 0.5;
    const nx = half + Math.cos(northAngle) * (half - 11);
    const ny = half + Math.sin(northAngle) * (half - 11);
    ctx.fillStyle = 'rgba(7, 12, 18, 0.88)';
    ctx.fillRect(nx - 7, ny - 7, 14, 14);
    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 10px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);

    // Player center FOV cone + chevron
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.beginPath();
    ctx.moveTo(half, half);
    ctx.arc(half, half, 52, -Math.PI * 0.72, -Math.PI * 0.28);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ffffff';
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

  /** Projects 3D Flag Diamonds, Iconic Spotted Enemy Red Doritos, Friendly Chevrons & Vehicle Tags (ZERO-GC, ZERO-reflow GPU translate3d!) */
  private renderWorldMarkers(
    camera: Camera,
    player: PlayerController,
    conquest: ConquestMode,
    terrain: TerrainSystem,
    destruction: DestructionSystem,
    ai: AISystem,
    vehicles: VehicleSystem,
    capBannerVisible: boolean
  ): void {
    // Use resize-cached CSS layout dimensions (ZERO per-frame canvas.clientWidth forced synchronous DOM layout reflows!)
    const cssW = this.viewportW;
    const cssH = this.viewportH;
    camera.viewport.toGlobalToRef(cssW, cssH, this.tmpViewport);
    const vp = this.tmpViewport;

    // ALWAYS compute fresh camera transform into scratch matrix (eliminates 1-frame stale Deploy-camera leakage & GC!)
    camera.getViewMatrix(true).multiplyToRef(camera.getProjectionMatrix(true), this.tmpWmTransform);
    const camPos = camera.globalPosition;
    camera.getForwardRayToRef(this.tmpRay, 1);
    const camFwd = this.tmpRay.direction;
    const cx = cssW * 0.5;
    const cy = cssH * 0.5;
    const v = player.currentVehicle;
    const isScoped = !v && player.isAds && Boolean(player.getActiveWeapon().isScoped);
    const heliHudOn = Boolean(v && (v.type === 'helicopter' || v.type === 'jet'));
    const tankOpticOn = Boolean(v && v.type === 'tank' && v.isFirstPersonCam);
    const tank3pOn = Boolean(v && v.type === 'tank' && !v.isFirstPersonCam);
    const jeepHudOn = Boolean(v && v.type === 'jeep');
    const jeep1pOn = Boolean(jeepHudOn && v?.isFirstPersonCam);
    const aimBannerVisible = !player.pointerLocked && this.bannerTimer <= 0;
    const centerBannerActive = this.bannerTimer > 0 && !isScoped && !tankOpticOn && !heliHudOn && !jeep1pOn;

    const isInsideSafeViewport = (px: number, py: number, padX = 28): boolean => {
      if (px < padX || px > cssW - padX) return false;
      const bottomPad = heliHudOn ? 102 : tankOpticOn ? 124 : tank3pOn || jeepHudOn ? 64 : 44;
      if (py > cssH - bottomPad) return false;
      // Protect bottom-center Apache Hydra/30mm gunship weapons rack so world markers NEVER bleed over it!
      if (heliHudOn && px > cssW * 0.30 && px < cssW * 0.70 && py > cssH - 196) return false;
      // Protect top-center Compass + Conquest Bar + active Center/Capture Banners + Aim-Lock Pill + Vehicle 1P/Avionics headers!
      const inTopBar = px > cssW * 0.22 && px < cssW * 0.78;
      let minY = 62;
      if (inTopBar) {
        if (tankOpticOn) {
          minY = capBannerVisible ? 228 : 198;
        } else if (centerBannerActive || capBannerVisible) {
          minY = aimBannerVisible ? 216 : 194;
        } else if (heliHudOn || jeep1pOn) {
          minY = 172;
        } else if (aimBannerVisible) {
          minY = 144;
        } else {
          minY = 114;
        }
      } else if (tankOpticOn) {
        minY = 132;
      }
      if (py < minY) return false;
      // Protect bottom-left Minimap & bottom-right Vitals + Tank 3P Telemetry / Jeep Dash Cluster
      if (px < 245 && py > cssH - 275) return false;
      const rightPanelH = tank3pOn || jeepHudOn ? 268 : 165;
      if (px > cssW - 335 && py > cssH - rightPanelH) return false;
      return true;
    };

    // 1. Objective Flag Markers A–E (zero-GC, GPU translate3d + collinear depth deconfliction!)
    const visibleFlags: {
      el: HTMLDivElement;
      x: number;
      y: number;
      dist: number;
      baseOp: number;
      scale: number;
    }[] = [];

    for (const obj of conquest.objectives) {
      let el = this.flagMarkers.get(obj.def.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'wm-flag';
        el.innerHTML = `<div class="wm-flag-diamond"><span>${obj.def.id}</span></div><div class="wm-flag-dist"></div>`;
        this.worldMarkersEl.appendChild(el);
        this.flagMarkers.set(obj.def.id, el);
      }

      this.tmpWmPos.set(obj.def.x, obj.poleBaseY + 14.2, obj.def.z);
      this.tmpWmDelta.set(this.tmpWmPos.x - camPos.x, this.tmpWmPos.y - camPos.y, this.tmpWmPos.z - camPos.z);
      const invLen = 1 / (this.tmpWmDelta.length() || 1);
      const forwardDot =
        (this.tmpWmDelta.x * camFwd.x + this.tmpWmDelta.y * camFwd.y + this.tmpWmDelta.z * camFwd.z) * invLen;
      Vector3.ProjectToRef(this.tmpWmPos, Matrix.IdentityReadOnly, this.tmpWmTransform, vp, this.tmpWmProj);
      if (forwardDot > 0.12 && this.tmpWmProj.z >= 0 && this.tmpWmProj.z <= 1 && isInsideSafeViewport(this.tmpWmProj.x, this.tmpWmProj.y, 32)) {
        const dist = Math.round(Vector3.Distance(player.position, obj.position));
        const centerDist = Math.hypot(this.tmpWmProj.x - cx, this.tmpWmProj.y - cy);
        let baseOp = dist > 260 ? 0.78 : dist > 180 ? 0.88 : 0.96;
        if (isScoped) {
          baseOp = centerDist < 135 ? 0.14 : Math.min(baseOp, 0.68);
        } else if (heliHudOn) {
          baseOp = centerDist < 205 ? 0.08 : Math.min(baseOp, 0.84);
        } else if (tankOpticOn) {
          baseOp = centerDist < 175 ? 0.16 : Math.min(baseOp, 0.84);
        } else if (tank3pOn || jeepHudOn) {
          baseOp = centerDist < 120 ? 0.18 : Math.min(baseOp, 0.88);
        } else if (centerDist < 90) {
          baseOp = 0.28;
        } else if (player.isAds) {
          baseOp = Math.min(baseOp, 0.58);
        }
        const scale = dist > 260 ? 0.82 : dist > 180 ? 0.90 : 1.0;
        const cls = `wm-flag ${obj.owner === 'US' ? 'us' : obj.owner === 'RU' ? 'ru' : ''} ${obj.contested ? 'contested' : ''}`;
        if (el.className !== cls) el.className = cls;
        this.setText(el.children[1] as HTMLElement, `${dist}m`);
        visibleFlags.push({ el, x: this.tmpWmProj.x, y: this.tmpWmProj.y, dist, baseOp, scale });
      } else if (el.style.display !== 'none') {
        el.style.display = 'none';
      }
    }

    // Sort nearest-first so nearer objectives keep exact anchor & priority; farther collinear diamonds step cleanly aside
    visibleFlags.sort((a, b) => a.dist - b.dist);
    for (let i = 0; i < visibleFlags.length; i++) {
      const f = visibleFlags[i];
      let op = f.baseOp;
      let yOff = 0;
      for (let j = 0; j < i; j++) {
        const near = visibleFlags[j];
        const dx = f.x - near.x;
        const dy = f.y + yOff - near.y;
        if (Math.abs(dx) < 38 && Math.abs(dy) < 42) {
          // Farther flag sits cleanly above the nearer flag with subtle depth transparency so both letters read crisply
          yOff -= 34 - Math.max(0, Math.abs(dy) - 8);
          op = Math.min(op, 0.62);
        }
      }
      const el = f.el;
      if (el.style.display !== 'flex') el.style.display = 'flex';
      const finalY = Math.max(106, f.y + yOff);
      const tf = `translate3d(${Math.round(f.x)}px, ${Math.round(finalY)}px, 0) translate(-50%, -50%) scale(${f.scale})`;
      if (el.style.transform !== tf) el.style.transform = tf;
      const opStr = op.toFixed(2);
      if (el.style.opacity !== opStr) el.style.opacity = opStr;
      const zStr = String(10 - i);
      if (el.style.zIndex !== zStr) el.style.zIndex = zStr;
    }

    // 2. Dynamic markers (LOS-verified / Spotted RU Doritos + nearby US Friendlies + Vehicles — ZERO-GC GPU translate3d!)
    let used = 0;
    const allocMarker = (): HTMLDivElement => {
      if (used < this.dynamicMarkers.length) {
        const m = this.dynamicMarkers[used++];
        if (m.style.display !== 'flex') m.style.display = 'flex';
        if (m.style.opacity !== '1') m.style.opacity = '1';
        return m;
      }
      const m = document.createElement('div');
      this.worldMarkersEl.appendChild(m);
      this.dynamicMarkers.push(m);
      used++;
      return m;
    };

    const now = performance.now() * 0.001;

    for (let bi = 0; bi < ai.bots.length; bi++) {
      const bot = ai.bots[bi];
      if (!bot.alive || bot.vehicle) continue;
      const dist = Vector3.Distance(player.position, bot.position);
      if (dist > 145) continue;

      this.tmpWmPos.set(bot.position.x, bot.position.y + 2.2, bot.position.z);
      this.tmpWmDelta.set(this.tmpWmPos.x - camPos.x, this.tmpWmPos.y - camPos.y, this.tmpWmPos.z - camPos.z);
      const invLen = 1 / (this.tmpWmDelta.length() || 1);
      const forwardDot =
        (this.tmpWmDelta.x * camFwd.x + this.tmpWmDelta.y * camFwd.y + this.tmpWmDelta.z * camFwd.z) * invLen;
      if (forwardDot <= 0.14) continue;

      const explicitlySpotted = bot.spottedUntil > now;
      const hasLos = this.hasTerrainLOS(camPos, this.tmpWmPos, terrain, destruction);
      const isVisibleRu = bot.stats.team === 'RU' && hasLos && (explicitlySpotted || dist < 48);
      const isNearbyUs = bot.stats.team === 'US' && dist < 85 && hasLos;
      if (!isVisibleRu && !isNearbyUs) continue;

      Vector3.ProjectToRef(this.tmpWmPos, Matrix.IdentityReadOnly, this.tmpWmTransform, vp, this.tmpWmProj);
      if (this.tmpWmProj.z < 0 || this.tmpWmProj.z > 1 || !isInsideSafeViewport(this.tmpWmProj.x, this.tmpWmProj.y, 16)) continue;

      const m = allocMarker();
      this.setMarkerPos(m, this.tmpWmProj.x, this.tmpWmProj.y);
      const cDist = Math.hypot(this.tmpWmProj.x - cx, this.tmpWmProj.y - cy);
      if (isNearbyUs) {
        const fOp = player.isAds && cDist < 120 ? '0.18' : cDist < 65 ? '0.35' : '0.92';
        if (m.style.opacity !== fOp) m.style.opacity = fOp;
      }
      const stateKey = isVisibleRu ? 'ru-spot' : 'us-fr';
      if (m.dataset.stateKey !== stateKey) {
        m.dataset.stateKey = stateKey;
        if (isVisibleRu) {
          m.className = 'wm-spot';
          m.innerHTML = `<span class="wm-spot-dorito"></span>`;
        } else {
          m.className = 'wm-friendly';
          m.innerHTML = '';
        }
      }
    }

    for (let vi = 0; vi < vehicles.vehicles.length; vi++) {
      const veh = vehicles.vehicles[vi];
      if (!veh.alive || veh === player.currentVehicle) continue;
      const dist = Vector3.Distance(player.position, veh.position);
      if (dist > 165) continue;

      this.tmpWmPos.set(veh.position.x, veh.position.y + veh.height + 1.5, veh.position.z);
      this.tmpWmDelta.set(this.tmpWmPos.x - camPos.x, this.tmpWmPos.y - camPos.y, this.tmpWmPos.z - camPos.z);
      const invLen = 1 / (this.tmpWmDelta.length() || 1);
      const forwardDot =
        (this.tmpWmDelta.x * camFwd.x + this.tmpWmDelta.y * camFwd.y + this.tmpWmDelta.z * camFwd.z) * invLen;
      if (forwardDot <= 0.14) continue;

      const spotted = veh.spottedUntil > now;
      if (!this.hasTerrainLOS(camPos, this.tmpWmPos, terrain, destruction)) continue;
      if (veh.team === 'RU' && !spotted && dist > 90) continue;

      Vector3.ProjectToRef(this.tmpWmPos, Matrix.IdentityReadOnly, this.tmpWmTransform, vp, this.tmpWmProj);
      if (this.tmpWmProj.z < 0 || this.tmpWmProj.z > 1 || !isInsideSafeViewport(this.tmpWmProj.x, this.tmpWmProj.y, 44)) continue;

      // Never allow floating vehicle tags to block the center EOTech reticle, 6x Sniper Scope, or Tank/Heli crosshair!
      const centerDist = Math.hypot(this.tmpWmProj.x - cx, this.tmpWmProj.y - cy);
      if (isScoped && centerDist < 240) continue;
      if (player.isAds && centerDist < 120) continue;

      const m = allocMarker();
      let vOp = '0.92';
      if (player.isAds) {
        vOp = centerDist < 210 ? '0.16' : '0.62';
      } else if (tankOpticOn || heliHudOn) {
        vOp = centerDist < 175 ? '0.16' : '0.84';
      } else if (centerDist < 105) {
        vOp = '0.18';
      }
      if (m.style.opacity !== vOp) m.style.opacity = vOp;

      const cls = veh.team === 'US' ? 'wm-vehicle us' : veh.team === 'RU' ? 'wm-vehicle ru' : 'wm-vehicle';
      const distInt = Math.round(dist);
      this.setMarkerPos(m, this.tmpWmProj.x, this.tmpWmProj.y);
      if (m.className !== cls) m.className = cls;
      if (m.dataset.stateKey !== 'veh' || m.dataset.vehId !== veh.id || m.dataset.vehDist !== String(distInt)) {
        m.dataset.vehId = veh.id;
        m.dataset.vehDist = String(distInt);
        m.dataset.stateKey = 'veh';
        m.textContent = `${veh.name} ${distInt}m`;
      }
    }

    for (let i = used; i < this.dynamicMarkers.length; i++) {
      if (this.dynamicMarkers[i].style.display !== 'none') {
        this.dynamicMarkers[i].style.display = 'none';
      }
    }
  }
}
