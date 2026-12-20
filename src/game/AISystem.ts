import {
  AbstractMesh,
  AnimationGroup,
  Color3,
  DynamicTexture,
  Engine,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  Texture,
  TransformNode,
  Vector3,
  getCanvas2DContext,
} from './babylon';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import { shouldEnemyOrdnanceMiss, VEHICLE_CAPS } from './CombatInvariants';
import {
  ACTIVE_MAP,
  ARCHIPELAGO_BRIDGES,
  BridgeDef,
  ClassId,
  CombatantStats,
  HQ_SPAWNS,
  ISLAND_DEFS,
  IslandId,
  MAP_HALF,
  RU_CALLSIGNS,
  Team,
  US_CALLSIGNS,
  WEAPONS,
  isAirVehicle,
  isNavalVehicle,
  wrapAnglePi,
} from './Config';
import { ConquestMode } from './ConquestMode';
import { DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VehicleInstance, VehicleSystem } from './VehicleSystem';
import { HitTargetSoldier, WeaponBallistics } from './WeaponBallistics';

export interface BotAgent {
  id: string;
  squadId: number;
  stats: CombatantStats;
  root: TransformNode;
  meshes: AbstractMesh[];
  idleAnim: AnimationGroup | null;
  walkAnim: AnimationGroup | null;
  runAnim: AnimationGroup | null;
  visorMesh: { setEnabled: (v: boolean) => void; isEnabled: () => boolean } | null;
  gunMesh: { setEnabled: (v: boolean) => void; isEnabled: () => boolean } | null;
  muzzleMesh: { setEnabled: (v: boolean) => void };
  position: Vector3;
  yaw: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnTimer: number;
  targetObjectiveIdx: number;
  waypoint: Vector3;
  fireCooldown: number;
  rpgCooldown: number;
  strafeDir: number;
  strafeTimer: number;
  isCrouching: boolean;
  spottedUntil: number;
  vehicle: VehicleInstance | null;
  currentAnim: 'idle' | 'walk' | 'run';
  animPaused: boolean;
  muzzleTimer: number;
  scanTimer: number;
  hasCachedEnemy: boolean;
  cachedEnemyDist: number;
  cachedEnemyPos: Vector3;
  vehStuckTimer: number;
  vehRecoverTimer: number;
  vehRecoverSteer: number;
  navalWaypointIdx: number;
  avoidSide: number;
  avoidTimer: number;
  detourPos: Vector3;
  detourTimer: number;
  stuckCheckTimer: number;
  stuckCount: number;
  lastProgressPos: Vector3;
  smoothDirX: number;
  smoothDirZ: number;
  cachedSteerX: number;
  cachedSteerZ: number;
  hasCachedSteer: boolean;
  wallHitFrames: number;
  stridePhase: number;
}

export class AISystem {
  public bots: BotAgent[] = [];
  private usSquadObj = [0, 1, 2, 3];
  private ruSquadObj = [6, 5, 4, 2, 1, 0];
  private squadReassignTimer = 0;
  private aiFrameCounter = 0;
  private sepCellHeads = new Int16Array(64 * 64);
  private sepBotNext = new Int16Array(128);
  private nextBridgeTable = new Map<IslandId, Map<IslandId, BridgeDef>>();
  private muzzleMat: StandardMaterial;
  private muzzleMaster: Mesh;
  private botGunMat: PBRMaterial;
  private botGunMasters = new Map<string, Mesh>();
  private usBodyMat: PBRMaterial | null = null;
  private ruBodyMat: PBRMaterial | null = null;
  private usVisorMat: PBRMaterial | null = null;
  private ruVisorMat: PBRMaterial | null = null;
  private thermalActive = false;

  // Reusable zero-GC scratch vectors & cached hit targets
  private tmpEye = new Vector3();
  private tmpTargetEye = new Vector3();
  private tmpNearestPos = new Vector3();
  private tmpToEnemy = new Vector3();
  private tmpAim = new Vector3();
  private tmpOrigin = new Vector3();
  private tmpMove = new Vector3();
  private tmpNav = new Vector3();
  private tmpObjDest = new Vector3();
  private tmpProbeStart = new Vector3();
  private tmpProbeEnd = new Vector3();
  private tmpWalkSurfA = { y: 0, onBridge: false };
  private tmpWalkSurfB = { y: 0, onBridge: false };
  private usCentX = new Float64Array(4);
  private usCentZ = new Float64Array(4);
  private usCentCnt = new Int32Array(4);
  private ruCentX = new Float64Array(6);
  private ruCentZ = new Float64Array(6);
  private ruCentCnt = new Int32Array(6);
  public enemyShotsTotal = 0;
  public enemyShotsIntentionalMiss = 0;
  public enemyMissilesTotal = 0;
  public enemyMissilesMissed = 0;
  public enemyRespawnsTotal = 0;
  public enemyReinforcementsSpawned = 0;
  public active = true;
  private lastPlayerTeam: Team = 'US';
  private initialBotCount = 0;
  private enemyReinforceTimer = 6.5;
  private cachedHitTargets: HitTargetSoldier[] = [];
  private activeOnBotKilled:
    | ((victim: BotAgent, attackerId: string, weaponName: string, headshot: boolean) => void)
    | null = null;
  private activeOnPlayerHitBot:
    | ((bot: BotAgent, dmg: number, headshot: boolean, killed: boolean) => void)
    | null = null;

  /**
   * Deliberately deflects enemy AI shots 50% of the time (1/2 of all shots) outside the target's hitbox
   * so enemy gunfights/armor/aircraft produce thrilling near-miss tracers & splashes instead of laser aimbots!
   */
  private applyEnemyIntentionalMiss(
    botTeam: Team,
    playerTeam: Team,
    aimDir: Vector3,
    isHeavyOrdnance = false
  ): void {
    if (botTeam === playerTeam) return;
    this.enemyShotsTotal++;
    if (Math.random() >= 0.5) return;
    this.enemyShotsIntentionalMiss++;
    const side = Math.random() < 0.5 ? 1 : -1;
    const hLen = Math.hypot(aimDir.x, aimDir.z);
    const rx = hLen > 0.001 ? -aimDir.z / hLen : 1;
    const rz = hLen > 0.001 ? aimDir.x / hLen : 0;
    const missYaw = isHeavyOrdnance ? 0.13 + Math.random() * 0.08 : 0.095 + Math.random() * 0.065;
    const missPitch = (Math.random() - 0.32) * (isHeavyOrdnance ? 0.085 : 0.055);
    aimDir.x += rx * side * Math.sin(missYaw);
    aimDir.z += rz * side * Math.sin(missYaw);
    aimDir.y += missPitch;
    aimDir.normalize();
  }

  private applyEnemyMissileMiss(botTeam: Team, playerTeam: Team, aimDir: Vector3, countAsMissile = true): boolean {
    if (!shouldEnemyOrdnanceMiss(botTeam, playerTeam)) return false;
    if (countAsMissile) {
      this.enemyMissilesTotal++;
      this.enemyMissilesMissed++;
    }
    const side = Math.random() < 0.5 ? 1 : -1;
    const hLen = Math.hypot(aimDir.x, aimDir.z);
    const rx = hLen > 0.001 ? -aimDir.z / hLen : 1;
    const rz = hLen > 0.001 ? aimDir.x / hLen : 0;
    const missYaw = 0.25 + Math.random() * 0.14;
    const missPitch = 0.08 + Math.random() * 0.10;
    aimDir.x += rx * side * Math.sin(missYaw);
    aimDir.z += rz * side * Math.sin(missYaw);
    aimDir.y += missPitch;
    aimDir.normalize();
    return true;
  }

  public readonly botShadowCasters: Mesh[] = [];

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private conquest: ConquestMode,
    private vehicles: VehicleSystem,
    private ballistics: WeaponBallistics,
    private audio: AudioManager,
    private shadowCasters: Mesh[]
  ) {
    this.buildIslandBridgeGraph();
    // Crisp additive feathered star-flash texture (replaces yellow sphere chest blob!)
    const mfTex = new DynamicTexture('bot_muzzle_star_tex', 64, this.scene, false);
    mfTex.hasAlpha = true;
    const mctx = getCanvas2DContext(mfTex);
    mctx.clearRect(0, 0, 64, 64);
    const rg = mctx.createRadialGradient(32, 32, 1, 32, 32, 30);
    rg.addColorStop(0.0, 'rgba(255,252,225,1.0)');
    rg.addColorStop(0.30, 'rgba(255,195,82,0.85)');
    rg.addColorStop(0.75, 'rgba(255,120,25,0.22)');
    rg.addColorStop(1.0, 'rgba(255,90,10,0.0)');
    mctx.fillStyle = rg;
    mctx.fillRect(0, 0, 64, 64);
    // 4 sharp directional flash spikes
    mctx.fillStyle = 'rgba(255,245,200,0.92)';
    for (let k = 0; k < 4; k++) {
      mctx.save();
      mctx.translate(32, 32);
      mctx.rotate((k * Math.PI) / 4);
      mctx.beginPath();
      mctx.ellipse(0, 0, 28, 3.2, 0, 0, Math.PI * 2);
      mctx.fill();
      mctx.restore();
    }
    mfTex.update();

    this.muzzleMat = new StandardMaterial('bot_muzzle_mat', this.scene);
    this.muzzleMat.diffuseTexture = mfTex;
    this.muzzleMat.emissiveTexture = mfTex;
    this.muzzleMat.useAlphaFromDiffuseTexture = true;
    this.muzzleMat.alphaMode = Engine.ALPHA_ADD;
    this.muzzleMat.disableLighting = true;
    this.muzzleMat.backFaceCulling = false;

    const p1 = MeshBuilder.CreatePlane('bot_mf_1', { width: 0.24, height: 0.24 }, this.scene);
    const p2 = MeshBuilder.CreatePlane('bot_mf_2', { width: 0.28, height: 0.20 }, this.scene);
    p2.rotation.y = Math.PI * 0.5;
    const p3 = MeshBuilder.CreatePlane('bot_mf_3', { width: 0.28, height: 0.20 }, this.scene);
    p3.rotation.x = Math.PI * 0.5;
    this.muzzleMaster = Mesh.MergeMeshes([p1, p2, p3], true, true, undefined, false, false)!;
    this.muzzleMaster.name = 'bot_muzzle_master';
    this.muzzleMaster.material = this.muzzleMat;
    this.muzzleMaster.isPickable = false;
    this.muzzleMaster.setEnabled(false);

    this.botGunMat = new PBRMaterial('bot_gun_shared_pbr', this.scene);
    this.botGunMat.albedoColor = new Color3(0.18, 0.20, 0.22);
    this.botGunMat.bumpTexture = this.assets.textures.steelNor;
    this.botGunMat.bumpTexture.level = 0.35;
    this.botGunMat.metallic = 0.48;
    this.botGunMat.roughness = 0.48;

    this.initSharedTeamMaterials();
    this.initMergedBotWeaponMasters();
    this.spawnAllBots();
  }

  /** Precomputes zero-GC BFS shortest-bridge next-hop table between every pair of the 7 archipelago islands. */
  private buildIslandBridgeGraph(): void {
    this.nextBridgeTable.clear();
    const adj = new Map<IslandId, Array<{ next: IslandId; bridge: BridgeDef }>>();
    for (const isl of ISLAND_DEFS) adj.set(isl.id, []);
    for (const b of ARCHIPELAGO_BRIDGES) {
      adj.get(b.from)?.push({ next: b.to, bridge: b });
      adj.get(b.to)?.push({ next: b.from, bridge: b });
    }
    for (const start of ISLAND_DEFS) {
      const row = new Map<IslandId, BridgeDef>();
      this.nextBridgeTable.set(start.id, row);
      const visited = new Set<IslandId>([start.id]);
      const queue: Array<{ node: IslandId; firstBridge: BridgeDef | null }> = [{ node: start.id, firstBridge: null }];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const edge of adj.get(cur.node) ?? []) {
          if (visited.has(edge.next)) continue;
          visited.add(edge.next);
          const first = cur.firstBridge ?? edge.bridge;
          row.set(edge.next, first);
          queue.push({ node: edge.next, firstBridge: first });
        }
      }
    }
  }

  /** Rebuilds the island bridge graph and resets all bots onto the newly selected map! */
  public onMapChanged(): void {
    this.buildIslandBridgeGraph();
    this.reset();
    if (!this.active) {
      this.setActive(false);
    }
  }

  /** Enables or completely pauses/hides all 31 AI bots (disabled during 1v1 P2P duels!). */
  public setActive(enabled: boolean): void {
    this.active = enabled;
    for (let i = 0; i < this.bots.length; i++) {
      const bot = this.bots[i];
      if (!enabled) {
        if (bot.vehicle) {
          if (bot.vehicle.driverId === bot.id) bot.vehicle.driverId = null;
          bot.vehicle = null;
        }
        bot.alive = false;
        bot.stats.alive = false;
        bot.root.setEnabled(false);
        bot.idleAnim?.stop();
        bot.walkAnim?.stop();
        bot.runAnim?.stop();
        bot.animPaused = true;
      }
    }
    if (enabled) {
      this.reset();
    }
  }

  /**
   * Builds crisp ~240-vert multi-part procedural 3P class rifles (AR, SMG, LMG, Sniper) so all 31 bots render
   * realistic weapons in 4 hardware-instanced draw calls while saving ~70k active vertices/frame & zero cloned mats!
   */
  private initMergedBotWeaponMasters(): void {
    const specs: { key: string; barrelLen: number; bodyLen: number; hasScope: boolean; hasBoxMag: boolean; hasSupp: boolean }[] = [
      { key: 'weapon_ar', barrelLen: 0.36, bodyLen: 0.38, hasScope: false, hasBoxMag: false, hasSupp: false },
      { key: 'weapon_smg', barrelLen: 0.24, bodyLen: 0.30, hasScope: false, hasBoxMag: false, hasSupp: true },
      { key: 'weapon_lmg', barrelLen: 0.44, bodyLen: 0.42, hasScope: false, hasBoxMag: true, hasSupp: false },
      { key: 'weapon_sniper', barrelLen: 0.56, bodyLen: 0.44, hasScope: true, hasBoxMag: false, hasSupp: false },
    ];
    for (const sp of specs) {
      const parts: Mesh[] = [];
      const rec = MeshBuilder.CreateBox(`bw_rec_${sp.key}`, { width: 0.055, height: 0.082, depth: sp.bodyLen }, this.scene);
      rec.position.set(0, 0.01, 0.02);
      parts.push(rec);
      const stock = MeshBuilder.CreateBox(`bw_stk_${sp.key}`, { width: 0.044, height: 0.095, depth: 0.20 }, this.scene);
      stock.position.set(0, -0.008, -sp.bodyLen * 0.5 - 0.08);
      parts.push(stock);
      const barrel = MeshBuilder.CreateCylinder(
        `bw_brl_${sp.key}`,
        { diameter: sp.hasSupp ? 0.036 : 0.022, height: sp.barrelLen, tessellation: 6 },
        this.scene
      );
      barrel.rotation.x = Math.PI * 0.5;
      barrel.position.set(0, 0.024, sp.bodyLen * 0.5 + sp.barrelLen * 0.5 - 0.02);
      parts.push(barrel);
      const handguard = MeshBuilder.CreateBox(`bw_hg_${sp.key}`, { width: 0.048, height: 0.056, depth: sp.barrelLen * 0.55 }, this.scene);
      handguard.position.set(0, 0.018, sp.bodyLen * 0.5 + sp.barrelLen * 0.22);
      parts.push(handguard);
      const grip = MeshBuilder.CreateBox(`bw_grp_${sp.key}`, { width: 0.034, height: 0.10, depth: 0.045 }, this.scene);
      grip.position.set(0, -0.068, -0.06);
      grip.rotation.x = -0.25;
      parts.push(grip);
      const mag = MeshBuilder.CreateBox(
        `bw_mag_${sp.key}`,
        sp.hasBoxMag ? { width: 0.12, height: 0.12, depth: 0.11 } : { width: 0.032, height: 0.14, depth: 0.055 },
        this.scene
      );
      mag.position.set(0, -0.082, 0.075);
      if (!sp.hasBoxMag) mag.rotation.x = 0.16;
      parts.push(mag);
      if (sp.hasScope) {
        const scope = MeshBuilder.CreateCylinder(`bw_scp_${sp.key}`, { diameter: 0.040, height: 0.28, tessellation: 7 }, this.scene);
        scope.rotation.x = Math.PI * 0.5;
        scope.position.set(0, 0.080, 0.04);
        parts.push(scope);
      } else {
        const optic = MeshBuilder.CreateBox(`bw_opt_${sp.key}`, { width: 0.040, height: 0.046, depth: 0.09 }, this.scene);
        optic.position.set(0, 0.072, 0.02);
        parts.push(optic);
      }
      for (const p of parts) p.material = this.botGunMat;
      const merged = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
      if (merged) {
        merged.name = `bot_gun_master_${sp.key}`;
        merged.material = this.botGunMat;
        merged.isPickable = false;
        merged.setEnabled(false);
        this.botGunMasters.set(sp.key, merged);
      }
    }
  }

  private soldierNormCache: { scaling: Vector3; position: Vector3; rotY: number } | null = null;

  /** Generates crisp tactical Crye Multicam (US) or EMR Digital Flora (RU) BDU camo fabric texture (kills Halo Spartan look!) */
  private createTacticalCamoTexture(team: Team): DynamicTexture {
    const S = 256;
    const tex = new DynamicTexture(`bot_camo_${team}`, S, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    let s = team === 'US' ? 88421 : 31957;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    if (team === 'US') {
      // US NATO Crye Multicam: arid tan-khaki base + organic olive-sage, coyote brown & dark earth blotches + MOLLE plate carrier weave
      ctx.fillStyle = '#8b8368';
      ctx.fillRect(0, 0, S, S);
      const patches = [
        { col: '#697150', n: 68, rx: 14, ry: 9 },
        { col: '#5c4d3a', n: 54, rx: 12, ry: 8 },
        { col: '#a49b7d', n: 46, rx: 10, ry: 6 },
        { col: '#3d442e', n: 38, rx: 9, ry: 6 },
        { col: '#332c22', n: 26, rx: 6, ry: 4 },
      ];
      for (const p of patches) {
        ctx.fillStyle = p.col;
        for (let i = 0; i < p.n; i++) {
          const x = rnd() * S;
          const y = rnd() * S;
          const r1 = p.rx * (0.55 + rnd() * 0.9);
          const r2 = p.ry * (0.55 + rnd() * 0.9);
          const rot = rnd() * Math.PI;
          for (const ox of [-S, 0, S]) {
            for (const oy of [-S, 0, S]) {
              if (x + ox + r1 < 0 || x + ox - r1 > S || y + oy + r2 < 0 || y + oy - r2 > S) continue;
              ctx.save();
              ctx.translate(x + ox, y + oy);
              ctx.rotate(rot);
              ctx.beginPath();
              ctx.ellipse(0, 0, r1, r2, 0, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            }
          }
        }
      }
    } else {
      // RU Spetsnaz EMR Digital Flora ("Ratnik"): deep forest green base + crisp micro-pixel digital pine, moss & dark bark blocks
      ctx.fillStyle = '#384632';
      ctx.fillRect(0, 0, S, S);
      const cols = ['#253021', '#4b5b3c', '#5a503a', '#1d241b', '#65724c'];
      const cell = 6;
      for (let y = 0; y < S; y += cell) {
        for (let x = 0; x < S; x += cell) {
          const pick = rnd();
          if (pick < 0.78) {
            ctx.fillStyle = cols[Math.floor(rnd() * cols.length)];
            const w = cell * (rnd() > 0.65 ? 2 : 1);
            const h = cell * (rnd() > 0.72 ? 2 : 1);
            ctx.fillRect(x, y, w, h);
          }
        }
      }
      // Fine EMR pixel speckles
      for (let i = 0; i < 600; i++) {
        ctx.fillStyle = cols[Math.floor(rnd() * cols.length)];
        ctx.fillRect(Math.floor(rnd() * 64) * 4, Math.floor(rnd() * 64) * 4, 4, 4);
      }
    }

    // Subtle matte ripstop Cordura tactical fabric weave, gear straps & seam creases (breaks up uniform wrap!)
    ctx.fillStyle = team === 'US' ? 'rgba(58, 52, 40, 0.22)' : 'rgba(22, 26, 20, 0.24)';
    ctx.fillRect(0, 74, S, 18);
    ctx.fillRect(0, 178, S, 14);
    ctx.fillStyle = 'rgba(0,0,0,0.11)';
    for (let y = 0; y < S; y += 4) ctx.fillRect(0, y, S, 1);
    for (let x = 0; x < S; x += 4) ctx.fillRect(x, 0, 1, S);

    tex.update();
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.uScale = 2.6;
    tex.vScale = 2.6;
    return tex;
  }

  private initSharedTeamMaterials(): void {
    const c = this.assets.getContainer('soldier_us');
    if (!c) return;
    let srcBody: PBRMaterial | null = null;
    let srcVisor: PBRMaterial | null = null;
    for (const mat of c.materials) {
      if (mat instanceof PBRMaterial) {
        if (mat.name.toLowerCase().includes('visor')) srcVisor = mat;
        else srcBody = mat;
      }
    }
    const usCamoTex = this.createTacticalCamoTexture('US');
    const ruCamoTex = this.createTacticalCamoTexture('RU');

    if (srcBody) {
      this.usBodyMat = srcBody.clone('bot_us_body_shared');
      this.usBodyMat.albedoTexture = usCamoTex;
      this.usBodyMat.albedoColor = new Color3(0.92, 0.90, 0.86); // Crisp sunlit Crye Multicam BDU
      this.usBodyMat.bumpTexture = this.assets.textures.fabricNor;
      this.usBodyMat.bumpTexture.level = 0.72;
      this.usBodyMat.emissiveTexture = usCamoTex;
      this.usBodyMat.emissiveColor = Color3.Black();
      this.usBodyMat.metallic = 0.04;
      this.usBodyMat.roughness = 0.92;
      this.usBodyMat.specularIntensity = 0.12;
      this.usBodyMat.environmentIntensity = 0.56;
      this.usBodyMat.maxSimultaneousLights = 2;

      this.ruBodyMat = srcBody.clone('bot_ru_body_shared');
      this.ruBodyMat.albedoTexture = ruCamoTex;
      this.ruBodyMat.albedoColor = new Color3(0.84, 0.86, 0.82); // Authentic dark RU EMR Digital Flora
      this.ruBodyMat.bumpTexture = this.assets.textures.fabricNor;
      this.ruBodyMat.bumpTexture.level = 0.72;
      this.ruBodyMat.emissiveTexture = ruCamoTex;
      this.ruBodyMat.emissiveColor = Color3.Black();
      this.ruBodyMat.metallic = 0.04;
      this.ruBodyMat.roughness = 0.92;
      this.ruBodyMat.specularIntensity = 0.12;
      this.ruBodyMat.environmentIntensity = 0.52;
      this.ruBodyMat.maxSimultaneousLights = 2;
    }
    if (srcVisor) {
      // Tactical dark smoked polycarbonate ballistic goggles (subtle team-tinted polarization, ZERO shiny Spartan helmets!)
      this.usVisorMat = srcVisor.clone('bot_us_visor_shared');
      this.usVisorMat.albedoColor = new Color3(0.05, 0.08, 0.12);
      this.usVisorMat.emissiveColor = Color3.Black();
      this.usVisorMat.metallic = 0.30;
      this.usVisorMat.roughness = 0.24;
      this.usVisorMat.clearCoat.isEnabled = true;
      this.usVisorMat.clearCoat.intensity = 0.65;
      this.usVisorMat.clearCoat.roughness = 0.14;
      this.usVisorMat.maxSimultaneousLights = 2;

      this.ruVisorMat = srcVisor.clone('bot_ru_visor_shared');
      this.ruVisorMat.albedoColor = new Color3(0.12, 0.06, 0.05);
      this.ruVisorMat.emissiveColor = Color3.Black();
      this.ruVisorMat.metallic = 0.30;
      this.ruVisorMat.roughness = 0.24;
      this.ruVisorMat.clearCoat.isEnabled = true;
      this.ruVisorMat.clearCoat.intensity = 0.65;
      this.ruVisorMat.clearCoat.roughness = 0.14;
      this.ruVisorMat.maxSimultaneousLights = 2;
    }
    // Dark weathered Parkerized gunmetal on 3P soldier rifles (textured + low IBL kills white-grey sky reflection!)
    this.botGunMat.albedoTexture = this.assets.textures.steelDiff;
    this.botGunMat.albedoColor = new Color3(0.08, 0.09, 0.10);
    this.botGunMat.metallic = 0.28;
    this.botGunMat.roughness = 0.66;
    this.botGunMat.environmentIntensity = 0.24;
    this.botGunMat.specularIntensity = 0.35;
    this.botGunMat.maxSimultaneousLights = 2;
  }

  /** Switches infantry soldiers into shaded white-hot human thermal signatures (ZERO runtime shader recompiles!) */
  public setThermalMode(active: boolean): void {
    if (this.thermalActive === active) return;
    this.thermalActive = active;
    const bodyEmissive = active ? new Color3(2.65, 2.65, 2.65) : Color3.Black();
    const visorEmissive = active ? new Color3(0.42, 0.42, 0.42) : Color3.Black();
    const gunEmissive = active ? new Color3(0.26, 0.26, 0.26) : Color3.Black();
    if (this.usBodyMat) {
      this.usBodyMat.emissiveColor.copyFrom(bodyEmissive);
    }
    if (this.ruBodyMat) {
      this.ruBodyMat.emissiveColor.copyFrom(bodyEmissive);
    }
    if (this.usVisorMat) this.usVisorMat.emissiveColor.copyFrom(visorEmissive);
    if (this.ruVisorMat) this.ruVisorMat.emissiveColor.copyFrom(visorEmissive);
    this.botGunMat.emissiveColor.copyFrom(gunEmissive);
  }

  private spawnAllBots(): void {
    const classCycle: ClassId[] = ['assault', 'engineer', 'support', 'recon'];

    // 15 US Coalition AI teammates (+ Player = 16 US) — finite lives (no respawn once killed)
    US_CALLSIGNS.forEach((name, idx) => {
      this.createBot(`us_bot_${idx}`, name, 'US', classCycle[idx % 4], idx);
    });
    // 32 RU Opposition AI enemies — infinite respawns + continuous reinforcement waves!
    RU_CALLSIGNS.forEach((name, idx) => {
      this.createBot(`ru_bot_${idx}`, name, 'RU', classCycle[idx % 4], idx);
    });
    this.initialBotCount = this.bots.length;
  }

  private createBot(id: string, name: string, team: Team, classId: ClassId, idx: number): void {
    const inst = this.assets.instantiate('soldier_us', id, false, true);
    const root = new TransformNode(`${id}_master`, this.scene);

    let idleAnim: AnimationGroup | null = null;
    let walkAnim: AnimationGroup | null = null;
    let runAnim: AnimationGroup | null = null;
    let meshes: AbstractMesh[] = [];
    let visorMesh: { setEnabled: (v: boolean) => void; isEnabled: () => boolean } | null = null;

    if (inst) {
      inst.root.parent = root;
      if (!this.soldierNormCache) {
        this.assets.normalizeTransform(inst.root, { targetHeight: 1.84, rotY: Math.PI, groundAtZero: true });
        const inner = inst.root.getChildTransformNodes(true)[0];
        if (inner) {
          this.soldierNormCache = {
            scaling: inner.scaling.clone(),
            position: inner.position.clone(),
            rotY: inner.rotation.y,
          };
        }
      } else {
        const innerPivot = new TransformNode(`${inst.root.name}_inner`, this.scene);
        const existingChildren = inst.root.getChildren().slice();
        innerPivot.parent = inst.root;
        for (const c of existingChildren) {
          c.parent = innerPivot;
        }
        innerPivot.scaling.copyFrom(this.soldierNormCache.scaling);
        innerPivot.position.copyFrom(this.soldierNormCache.position);
        innerPivot.rotation.y = this.soldierNormCache.rotY;
      }
      meshes = inst.meshes;

      const bodyMat = team === 'US' ? this.usBodyMat : this.ruBodyMat;
      const visorMat = team === 'US' ? this.usVisorMat : this.ruVisorMat;

      for (const m of inst.meshes) {
        m.isPickable = false;
        m.receiveShadows = true;
        m.alwaysSelectAsActiveMesh = false;
        if (m instanceof Mesh && m.getTotalVertices() > 0) {
          const lname = m.name.toLowerCase();
          if (lname.includes('visor') && visorMat) {
            m.material = visorMat;
            visorMesh = m;
          } else {
            if (bodyMat) m.material = bodyMat;
            if (idx < 1) {
              this.shadowCasters.push(m);
              this.botShadowCasters.push(m);
            }
          }
        }
      }

      for (const ag of inst.animationGroups) {
        ag.stop();
        const ln = ag.name.toLowerCase();
        if (ln.includes('idle')) idleAnim = ag;
        else if (ln.includes('walk')) walkAnim = ag;
        else if (ln.includes('run')) runAnim = ag;
      }
    }

    // Equip soldier with a single hardware-instanced merged 3D class weapon (4 draw calls for all 31 bots!)
    const wKey =
      classId === 'recon'
        ? 'weapon_sniper'
        : classId === 'support'
        ? 'weapon_lmg'
        : classId === 'engineer'
        ? 'weapon_smg'
        : 'weapon_ar';
    let gunMesh: { setEnabled: (v: boolean) => void; isEnabled: () => boolean } | null = null;
    const gunMaster = this.botGunMasters.get(wKey);
    if (gunMaster) {
      const gunInst = gunMaster.createInstance(`${id}_gun`);
      gunInst.parent = root;
      gunInst.position.set(0.16, 1.28, 0.28);
      gunInst.rotation.set(-0.04, -0.04, 0);
      gunInst.isPickable = false;
      gunInst.alwaysSelectAsActiveMesh = false;
      gunMesh = gunInst;
    }

    // Star-flash muzzle cleanly anchored at the rifle barrel crown
    const muzzle = this.muzzleMaster.createInstance(`${id}_muzzle`);
    muzzle.position.set(0.16, 1.31, 0.84);
    muzzle.parent = root;
    muzzle.isPickable = false;
    muzzle.setEnabled(false);

    const spawn = this.pickSpawnPos(team, idx);
    root.position.copyFrom(spawn);

    const bot: BotAgent = {
      id,
      stats: {
        id,
        name,
        team,
        classId,
        isPlayer: false,
        kills: 0,
        deaths: 0,
        captures: 0,
        score: 0,
        alive: true,
      },
      squadId: idx % (team === 'US' ? 4 : 6),
      root,
      meshes,
      idleAnim,
      walkAnim,
      runAnim,
      visorMesh,
      gunMesh,
      muzzleMesh: muzzle,
      position: spawn.clone(),
      yaw: team === 'US' ? Math.PI * 0.25 : -Math.PI * 0.75,
      hp: 100,
      maxHp: 100,
      alive: true,
      respawnTimer: 0,
      targetObjectiveIdx: idx % this.conquest.objectives.length,
      waypoint: spawn.clone(),
      fireCooldown: 0.6 + Math.random() * 1.4,
      rpgCooldown: 3.0 + Math.random() * 4.0,
      strafeDir: Math.random() > 0.5 ? 1 : -1,
      strafeTimer: 1.5 + Math.random() * 2,
      isCrouching: false,
      spottedUntil: 0,
      vehicle: null,
      currentAnim: 'run',
      animPaused: true,
      muzzleTimer: 0,
      scanTimer: (idx % 7) * 0.032,
      hasCachedEnemy: false,
      cachedEnemyDist: 999,
      cachedEnemyPos: new Vector3(),
      vehStuckTimer: 0,
      vehRecoverTimer: 0,
      vehRecoverSteer: idx % 2 === 0 ? 1 : -1,
      navalWaypointIdx: idx % ACTIVE_MAP.navalWaypoints.length,
      avoidSide: idx % 2 === 0 ? 1 : -1,
      avoidTimer: 0,
      detourPos: spawn.clone(),
      detourTimer: 0,
      stuckCheckTimer: 0,
      stuckCount: 0,
      lastProgressPos: spawn.clone(),
      smoothDirX: 0,
      smoothDirZ: 1,
      cachedSteerX: 0,
      cachedSteerZ: 1,
      hasCachedSteer: false,
      wallHitFrames: 0,
      stridePhase: (idx * 0.9) % (Math.PI * 2),
    };

    this.assignInitialMidfieldPosition(bot, idx);
    this.bots.push(bot);
  }

  /** Finds a validated dry, obstacle-free walkable point (>= 0.95m clearance from ALL walls, buildings, bunkers & rocks!) */
  private pickDryPointNear(cx: number, cz: number, minR: number, maxR: number, salt = 0): Vector3 {
    for (let attempt = 0; attempt < 26; attempt++) {
      const ang = Math.random() * Math.PI * 2 + salt + attempt * 0.72;
      const rad = minR + Math.random() * Math.max(1, maxR - minR);
      const x = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, cx + Math.cos(ang) * rad));
      const z = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, cz + Math.sin(ang) * rad));
      const gy = this.terrain.getGroundHeightOnly(x, z);
      if (gy > 2.2 && this.destruction.isCircleClear(x, gy, z, 1.85, 0.95, true)) {
        return new Vector3(x, gy, z);
      }
    }
    // Deterministic radial spiral fallback if inner ring was heavily covered by structures
    for (let rad = Math.max(4, minR); rad <= maxR + 24; rad += 4) {
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2 + salt;
        const x = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, cx + Math.cos(ang) * rad));
        const z = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, cz + Math.sin(ang) * rad));
        const gy = this.terrain.getGroundHeightOnly(x, z);
        if (gy > 2.2 && this.destruction.isCircleClear(x, gy, z, 1.85, 0.85, true)) {
          return new Vector3(x, gy, z);
        }
      }
    }
    return new Vector3(cx, Math.max(2.5, this.terrain.getGroundHeightOnly(cx, cz)), cz);
  }

  private assignInitialMidfieldPosition(bot: BotAgent, idx: number): void {
    const isEnemy = bot.stats.team !== this.lastPlayerTeam;
    if (isEnemy || idx < 4) {
      const p = this.pickSpawnPos(bot.stats.team, idx);
      bot.position.copyFrom(p);
    } else {
      // Stage opening friendly midfield squads across friendly-side sectors (A/B/C/D)
      const pool = bot.stats.team === 'US' ? [0, 1, 2, 3] : [6, 5, 4, 2];
      const objIdx = pool[bot.squadId % pool.length] ?? 2;
      const obj = this.conquest.objectives[objIdx] ?? this.conquest.objectives[0];
      // For Airfield D, stage defenders on western apron so takeoff runway centerline is clear
      const anchorX = objIdx === 3 ? obj.def.x - 16 : obj.def.x;
      const anchorZ = objIdx === 3 ? obj.def.z + 6 : obj.def.z;
      const p = this.pickDryPointNear(anchorX, anchorZ, 7, 26, idx * 1.1);
      bot.position.copyFrom(p);
    }
    bot.lastProgressPos.copyFrom(bot.position);
    bot.detourTimer = 0;
    bot.avoidTimer = 0;
    bot.stuckCheckTimer = 0;
    bot.stuckCount = 0;
    bot.wallHitFrames = 0;
    bot.root.position.copyFrom(bot.position);
    this.pickNextObjective(bot);
  }

  private pickSpawnPos(team: Team, salt = 0): Vector3 {
    const isEnemy = team !== this.lastPlayerTeam;
    let cx = HQ_SPAWNS[team].x;
    let cz = HQ_SPAWNS[team].z;
    const hqIslId: IslandId = team === 'RU' ? 'RU_HQ' : 'US_HQ';
    if (this.terrain.nukedIslandIds.has(hqIslId)) {
      const intact = ACTIVE_MAP.islands.find((i) => !this.terrain.nukedIslandIds.has(i.id));
      if (intact) {
        cx = intact.x;
        cz = intact.z;
      }
    }
    if (isEnemy) {
      // All enemies ALWAYS spawn inside their main HQ base (or intact fallback if nuked!)
      return this.pickDryPointNear(cx, cz, 6, 28, salt);
    }
    const owned = this.conquest.objectives.filter((o) => !o.obliterated && o.owner === team);
    if (owned.length > 0 && Math.random() < 0.72) {
      const pick = owned[Math.floor(Math.random() * owned.length)];
      cx = pick.def.x;
      cz = pick.def.z;
    }
    return this.pickDryPointNear(cx, cz, 6, 22, salt);
  }

  /**
   * Routes infantry squads & AI ground vehicles cleanly across ALL 6 connected archipelago bridges
   * using precomputed island-graph BFS + collinear abutment lead-in/lead-out staging waypoints!
   */
  private getArchipelagoRouteTarget(pos: Vector3, dest: Vector3, out: Vector3, isVehicle = false): Vector3 {
    const curIsl = this.terrain.getNearestIsland(pos.x, pos.z);
    const dstIsl = this.terrain.getNearestIsland(dest.x, dest.z);
    if (curIsl.id === dstIsl.id) {
      return out.copyFrom(dest);
    }

    const bridge = this.nextBridgeTable.get(curIsl.id)?.get(dstIsl.id);
    if (!bridge) {
      return out.copyFrom(dest);
    }

    const forward = bridge.from === curIsl.id;
    const ax = forward ? bridge.x1 : bridge.x2;
    const az = forward ? bridge.z1 : bridge.z2;
    const bx = forward ? bridge.x2 : bridge.x1;
    const bz = forward ? bridge.z2 : bridge.z1;
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;

    // Project agent position into bridge centerline coordinates
    const lx = (pos.x - bridge.cx) * bridge.cos - (pos.z - bridge.cz) * bridge.sin;
    const lz = (pos.x - bridge.cx) * bridge.sin + (pos.z - bridge.cz) * bridge.cos;
    const onCorridor = Math.abs(lz) < 5.2 && Math.abs(lx) <= bridge.halfSpan + 5.0;

    // Far lead-out point solidly on destination island road beyond far abutment
    const farLeadX = bx + ux * 16;
    const farLeadZ = bz + uz * 16;

    if (onCorridor) {
      return out.set(farLeadX, 0, farLeadZ);
    }

    const nearLeadDist = isVehicle ? 16 : 9;
    const nearLeadX = ax - ux * nearLeadDist;
    const nearLeadZ = az - uz * nearLeadDist;
    const distNearLead = Math.hypot(pos.x - nearLeadX, pos.z - nearLeadZ);
    const distAbut = Math.hypot(pos.x - ax, pos.z - az);

    if (isVehicle) {
      const aligned = Math.abs(lz) < 4.5 && (forward ? lx < -bridge.halfSpan + 4 : lx > bridge.halfSpan - 4);
      if (!aligned && distNearLead > 9.5) {
        return out.set(nearLeadX, 0, nearLeadZ);
      }
      if (distAbut > 8.5) {
        return out.set(ax, 0, az);
      }
      return out.set(farLeadX, 0, farLeadZ);
    }

    if (distAbut > 9.0) {
      return out.set(ax, 0, az);
    }
    return out.set(farLeadX, 0, farLeadZ);
  }

  private pickNextObjective(bot: BotAgent): void {
    const objs = this.conquest.objectives;
    const squadTargetIdx =
      bot.stats.team === 'US'
        ? this.usSquadObj[bot.squadId] ?? -1
        : this.ruSquadObj[bot.squadId] ?? -1;

    let bestIdx = 0;
    let bestScore = -1e9;
    objs.forEach((o, idx) => {
      const d = Math.hypot(o.def.x - bot.position.x, o.def.z - bot.position.z);
      let s = -d * 0.35 + Math.random() * 35;
      if (o.owner !== bot.stats.team) s += 65;
      if (o.contested) s += 42;
      if (idx === squadTargetIdx) s += 135;
      if (s > bestScore) {
        bestScore = s;
        bestIdx = idx;
      }
    });
    bot.targetObjectiveIdx = bestIdx;
    const obj = objs[bestIdx];
    const clearWp = this.pickDryPointNear(obj.def.x, obj.def.z, 4, Math.max(10, obj.def.radius * 0.8), bestIdx * 1.7 + bot.squadId * 0.5);
    bot.waypoint.copyFrom(clearWp);
    bot.detourTimer = 0;
    bot.stuckCount = 0;
  }

  public getHitTargets(
    onBotKilled: (victim: BotAgent, attackerId: string, weaponName: string, headshot: boolean) => void,
    onPlayerHitBot: (bot: BotAgent, dmg: number, headshot: boolean, killed: boolean) => void
  ): HitTargetSoldier[] {
    this.activeOnBotKilled = onBotKilled;
    this.activeOnPlayerHitBot = onPlayerHitBot;
    if (this.cachedHitTargets.length !== this.bots.length) {
      this.cachedHitTargets = this.bots.map((bot) => ({
        id: bot.id,
        team: bot.stats.team,
        position: bot.position,
        yaw: bot.yaw,
        isCrouching: bot.isCrouching,
        stridePhase: bot.stridePhase,
        radius: 0.55,
        height: bot.isCrouching ? 1.38 : 1.84,
        alive: bot.alive && !bot.vehicle,
        isPlayer: false,
        onHit: (damage, headshot, attackerId, weaponName) => {
          if (!bot.alive) return;
          bot.hp -= damage;
          const killed = bot.hp <= 0;
          if (attackerId === 'player') {
            this.activeOnPlayerHitBot?.(bot, damage, headshot, killed);
          }
          if (killed && this.activeOnBotKilled) {
            this.killBot(bot, attackerId, weaponName, headshot, this.activeOnBotKilled);
          }
        },
      }));
    } else {
      for (let i = 0; i < this.bots.length; i++) {
        const bot = this.bots[i];
        const t = this.cachedHitTargets[i];
        t.yaw = bot.yaw;
        t.isCrouching = bot.isCrouching;
        t.stridePhase = bot.stridePhase;
        t.height = bot.isCrouching ? 1.38 : 1.84;
        t.alive = bot.alive && !bot.vehicle;
      }
    }
    return this.cachedHitTargets;
  }

  private killBot(
    bot: BotAgent,
    attackerId: string,
    weaponName: string,
    headshot: boolean,
    onBotKilled: (victim: BotAgent, attackerId: string, weaponName: string, headshot: boolean) => void
  ): void {
    bot.alive = false;
    bot.stats.alive = false;
    bot.stats.deaths++;
    // Enemies respawn infinitely & rapidly; friendly AI teammates do NOT respawn once killed!
    const isEnemy = bot.stats.team !== this.lastPlayerTeam;
    bot.respawnTimer = isEnemy ? 2.4 + Math.random() * 1.8 : Infinity;
    bot.isCrouching = false;
    bot.hasCachedEnemy = false;
    if (bot.vehicle) {
      bot.vehicle.driverId = null;
      bot.vehicle = null;
    }
    bot.root.setEnabled(false);
    bot.muzzleMesh.setEnabled(false);

    const killerBot = this.bots.find((b) => b.id === attackerId);
    if (killerBot) {
      killerBot.stats.kills++;
      killerBot.stats.score += 100;
    }

    this.conquest.deductTicket(bot.stats.team, 1);
    onBotKilled(bot, attackerId, weaponName, headshot);
  }

  /** Spawns a fresh enemy reinforcement soldier at enemy HQ or an enemy-held flag for endless enemy pressure! */
  private spawnEnemyReinforcement(enemyTeam: Team): void {
    const classCycle: ClassId[] = ['assault', 'engineer', 'support', 'recon'];
    const idx = this.bots.length;
    const waveNum = this.enemyReinforcementsSpawned + 1;
    const callsigns = enemyTeam === 'RU' ? RU_CALLSIGNS : US_CALLSIGNS;
    const baseName = callsigns[idx % callsigns.length] ?? 'REINF';
    const id = `${enemyTeam.toLowerCase()}_reinf_${waveNum}`;
    const name = `${baseName}-${waveNum}`;
    this.createBot(id, name, enemyTeam, classCycle[idx % 4], idx);
    const created = this.bots[this.bots.length - 1];
    if (created) {
      // Stage reinforcement directly at enemy HQ / enemy-owned objective (near fresh vehicles!)
      const spawn = this.pickSpawnPos(enemyTeam, waveNum * 1.37);
      created.position.copyFrom(spawn);
      created.lastProgressPos.copyFrom(spawn);
      created.root.position.copyFrom(spawn);
      this.pickNextObjective(created);
    }
    this.enemyReinforcementsSpawned++;
  }

  /** Returns live friendly vs enemy infantry counts & respawn telemetry. */
  public getInfantrySpawnStats(playerTeam: Team = this.lastPlayerTeam): {
    friendlyAlive: number;
    friendlyDead: number;
    enemyAlive: number;
    enemyTotal: number;
    enemyRespawnsTotal: number;
    enemyReinforcementsSpawned: number;
  } {
    let friendlyAlive = 0;
    let friendlyDead = 0;
    let enemyAlive = 0;
    let enemyTotal = 0;
    for (let i = 0; i < this.bots.length; i++) {
      const b = this.bots[i];
      if (b.stats.team === playerTeam) {
        if (b.alive) friendlyAlive++;
        else friendlyDead++;
      } else {
        enemyTotal++;
        if (b.alive) enemyAlive++;
      }
    }
    return {
      friendlyAlive,
      friendlyDead,
      enemyAlive,
      enemyTotal,
      enemyRespawnsTotal: this.enemyRespawnsTotal,
      enemyReinforcementsSpawned: this.enemyReinforcementsSpawned,
    };
  }

  public reset(): void {
    this.enemyShotsTotal = 0;
    this.enemyShotsIntentionalMiss = 0;
    this.enemyMissilesTotal = 0;
    this.enemyMissilesMissed = 0;
    this.enemyRespawnsTotal = 0;
    this.enemyReinforcementsSpawned = 0;
    this.enemyReinforceTimer = 6.5;

    // Cleanly dispose any dynamically added extra enemy reinforcement bots back to the base match roster
    if (this.initialBotCount > 0 && this.bots.length > this.initialBotCount) {
      for (let i = this.initialBotCount; i < this.bots.length; i++) {
        const extra = this.bots[i];
        if (extra.vehicle) {
          extra.vehicle.driverId = null;
          extra.vehicle = null;
        }
        extra.idleAnim?.dispose();
        extra.walkAnim?.dispose();
        extra.runAnim?.dispose();
        extra.root.dispose(false, false);
      }
      this.bots.length = this.initialBotCount;
      this.cachedHitTargets = [];
    }

    this.bots.forEach((bot, idx) => {
      bot.stats.kills = 0;
      bot.stats.deaths = 0;
      bot.stats.captures = 0;
      bot.stats.score = 0;
      bot.stats.alive = true;
      bot.alive = true;
      bot.hp = bot.maxHp;
      bot.respawnTimer = 0;
      bot.isCrouching = false;
      bot.spottedUntil = 0;
      bot.scanTimer = (idx % 7) * 0.032;
      bot.hasCachedEnemy = false;
      if (bot.vehicle) {
        bot.vehicle.driverId = null;
        bot.vehicle = null;
      }
      bot.root.setEnabled(true);
      this.assignInitialMidfieldPosition(bot, idx);
    });
  }

  private switchAnim(bot: BotAgent, state: 'idle' | 'walk' | 'run'): void {
    if (bot.currentAnim === state) return;
    bot.currentAnim = state;
    bot.idleAnim?.stop();
    bot.walkAnim?.stop();
    bot.runAnim?.stop();
    if (bot.animPaused) return;
    if (state === 'idle') bot.idleAnim?.start(true, 1.0);
    else if (state === 'walk') bot.walkAnim?.start(true, 1.15);
    else bot.runAnim?.start(true, 1.25);
  }

  public update(
    dt: number,
    elapsedSec: number,
    playerPos: Vector3,
    playerAlive: boolean,
    playerTeam: Team,
    isZoomed = false,
    camPos?: Vector3,
    isOverview = false
  ): void {
    if (!this.active) return;
    this.lastPlayerTeam = playerTeam;

    // Continuous infinite enemy reinforcement waves (never spawns extra friendlies!)
    const enemyTeam: Team = playerTeam === 'US' ? 'RU' : 'US';
    this.enemyReinforceTimer -= dt;
    if (this.enemyReinforceTimer <= 0) {
      this.enemyReinforceTimer = 6.5;
      let totalEnemies = 0;
      for (let bi = 0; bi < this.bots.length; bi++) {
        if (this.bots[bi].stats.team === enemyTeam) totalEnemies++;
      }
      if (totalEnemies < 56) {
        this.spawnEnemyReinforcement(enemyTeam);
      }
    }

    // Rotate shared squad objectives every ~5s so squadmates assault/defend together naturally
    this.squadReassignTimer -= dt;
    if (this.squadReassignTimer <= 0 && this.conquest.objectives.length > 0) {
      this.squadReassignTimer = 5.0;
      const objs = this.conquest.objectives;
      const usPrios: number[] = [];
      const ruPrios: number[] = [];
      for (let oi = 0; oi < objs.length; oi++) {
        if (objs[oi].owner !== 'US' || objs[oi].contested) usPrios.push(oi);
        if (objs[oi].owner !== 'RU' || objs[oi].contested) ruPrios.push(oi);
      }
      if (usPrios.length === 0) {
        for (let oi = 0; oi < objs.length; oi++) usPrios.push(oi);
      }
      if (ruPrios.length === 0) {
        for (let oi = 0; oi < objs.length; oi++) ruPrios.push(oi);
      }
      for (let s = 0; s < this.usSquadObj.length; s++) {
        this.usSquadObj[s] = usPrios[(s + Math.floor(elapsedSec * 0.1)) % usPrios.length] ?? 0;
      }
      for (let s = 0; s < this.ruSquadObj.length; s++) {
        this.ruSquadObj[s] = ruPrios[(s + Math.floor(elapsedSec * 0.1)) % ruPrios.length] ?? (objs.length - 1);
      }
    }

    this.aiFrameCounter++;
    const usCentX = this.usCentX;
    const usCentZ = this.usCentZ;
    const usCentCnt = this.usCentCnt;
    const ruCentX = this.ruCentX;
    const ruCentZ = this.ruCentZ;
    const ruCentCnt = this.ruCentCnt;
    usCentX.fill(0);
    usCentZ.fill(0);
    usCentCnt.fill(0);
    ruCentX.fill(0);
    ruCentZ.fill(0);
    ruCentCnt.fill(0);
    this.sepCellHeads.fill(-1);
    if (this.sepBotNext.length < this.bots.length) {
      this.sepBotNext = new Int16Array(Math.max(128, this.bots.length));
    }

    let enemyAliveCount = 0;
    let friendlyAliveCount = 0;
    let enemyAirCrewed = 0;
    let enemySeaCrewed = 0;
    let enemyGroundVehCrewed = 0;
    let friendlyAirCrewed = 0;
    let friendlySeaCrewed = 0;
    let friendlyGroundVehCrewed = 0;

    for (let bi = 0; bi < this.bots.length; bi++) {
      const b = this.bots[bi];
      if (!b.alive) continue;
      const isEn = b.stats.team === enemyTeam;
      if (isEn) enemyAliveCount++;
      else friendlyAliveCount++;
      if (b.vehicle && b.vehicle.alive) {
        const isAir = isAirVehicle(b.vehicle.type);
        const isSea = isNavalVehicle(b.vehicle.type);
        if (isEn) {
          if (isAir) enemyAirCrewed++;
          else if (isSea) enemySeaCrewed++;
          else enemyGroundVehCrewed++;
        } else {
          if (isAir) friendlyAirCrewed++;
          else if (isSea) friendlySeaCrewed++;
          else friendlyGroundVehCrewed++;
        }
      } else if (!b.vehicle) {
        if (b.stats.team === 'US') {
          const s = b.squadId % 4;
          usCentX[s] += b.position.x;
          usCentZ[s] += b.position.z;
          usCentCnt[s]++;
        } else {
          const s = b.squadId % 6;
          ruCentX[s] += b.position.x;
          ruCentZ[s] += b.position.z;
          ruCentCnt[s]++;
        }
        const cx = Math.max(0, Math.min(63, ((b.position.x + 1024) * 0.03125) | 0));
        const cz = Math.max(0, Math.min(63, ((b.position.z + 1024) * 0.03125) | 0));
        const cell = (cz << 6) | cx;
        this.sepBotNext[bi] = this.sepCellHeads[cell];
        this.sepCellHeads[cell] = bi;
      }
    }
    for (let s = 0; s < 4; s++) {
      if (usCentCnt[s] > 0) {
        usCentX[s] /= usCentCnt[s];
        usCentZ[s] /= usCentCnt[s];
      }
    }
    for (let s = 0; s < 6; s++) {
      if (ruCentCnt[s] > 0) {
        ruCentX[s] /= ruCentCnt[s];
        ruCentZ[s] /= ruCentCnt[s];
      }
    }

    const cullOrigin = camPos ?? playerPos;
    const submergedCam = cullOrigin.y < -3.5;
    const botCullDist = submergedCam ? 36 : isOverview ? 75 : isZoomed ? 205 : 108;
    const botCullDistSq = botCullDist * botCullDist;
    const maxEnemyGroundVehs = Math.max(4, Math.floor(enemyAliveCount * 0.28));
    const maxFriendlyGroundVehs = Math.max(3, Math.floor(friendlyAliveCount * 0.25));

    for (let bi = 0; bi < this.bots.length; bi++) {
      const bot = this.bots[bi];
      if (!bot.alive) {
        if (bot.stats.team === playerTeam || !Number.isFinite(bot.respawnTimer)) {
          continue;
        }
        bot.respawnTimer -= dt;
        if (bot.respawnTimer <= 0) {
          bot.alive = true;
          bot.stats.alive = true;
          bot.hp = bot.maxHp;
          bot.isCrouching = false;
          bot.hasCachedEnemy = false;
          bot.hasCachedSteer = false;
          bot.scanTimer = (bi % 7) * 0.03;
          bot.position.copyFrom(this.pickSpawnPos(bot.stats.team));
          bot.lastProgressPos.copyFrom(bot.position);
          bot.detourTimer = 0;
          bot.avoidTimer = 0;
          bot.stuckCheckTimer = 0;
          bot.stuckCount = 0;
          bot.wallHitFrames = 0;
          bot.root.position.copyFrom(bot.position);
          bot.root.setEnabled(true);
          this.enemyRespawnsTotal++;
          this.pickNextObjective(bot);
        }
        continue;
      }

      const pdx = bot.position.x - playerPos.x;
      const pdy = bot.position.y - playerPos.y;
      const pdz = bot.position.z - playerPos.z;
      const distToPlayerSq = pdx * pdx + pdy * pdy + pdz * pdz;
      const distToPlayer = Math.sqrt(distToPlayerSq);
      const cdx = bot.position.x - cullOrigin.x;
      const cdy = bot.position.y - cullOrigin.y;
      const cdz = bot.position.z - cullOrigin.z;
      const distToCamSq = cdx * cdx + cdy * cdy + cdz * cdz;
      const showBot = !bot.vehicle && distToCamSq < botCullDistSq;
      if (bot.root.isEnabled() !== showBot) bot.root.setEnabled(showBot);
      const showVisor = showBot && distToCamSq < 256;
      if (bot.visorMesh && bot.visorMesh.isEnabled() !== showVisor) bot.visorMesh.setEnabled(showVisor);
      const showGun = showBot && distToCamSq < 361;
      if (bot.gunMesh && bot.gunMesh.isEnabled() !== showGun) bot.gunMesh.setEnabled(showGun);

      const shouldPauseAnim = isOverview || distToCamSq > 5625 || !showBot;
      if (shouldPauseAnim !== bot.animPaused) {
        bot.animPaused = shouldPauseAnim;
        if (shouldPauseAnim) {
          bot.idleAnim?.stop();
          bot.walkAnim?.stop();
          bot.runAnim?.stop();
        } else {
          if (bot.currentAnim === 'idle') bot.idleAnim?.start(true, 1.0);
          else if (bot.currentAnim === 'walk') bot.walkAnim?.start(true, 1.15);
          else bot.runAnim?.start(true, 1.25);
        }
      }

      if (bot.muzzleTimer > 0) {
        bot.muzzleTimer -= dt;
        if (bot.muzzleTimer <= 0) bot.muzzleMesh.setEnabled(false);
      }

      if (bot.fireCooldown > 0) bot.fireCooldown -= dt;
      if (bot.rpgCooldown > 0) bot.rpgCooldown -= dt;

      const isEnemyBot = bot.stats.team === enemyTeam;
      const boardChance = isEnemyBot ? dt * 0.85 : dt * 0.55;
      if (!bot.vehicle && Math.random() < boardChance) {
        const vehs = this.vehicles.vehicles;
        let bestVeh: VehicleInstance | null = null;
        let bestScore = Infinity;
        const teamAirCrewed = isEnemyBot ? enemyAirCrewed : friendlyAirCrewed;
        const teamSeaCrewed = isEnemyBot ? enemySeaCrewed : friendlySeaCrewed;
        const teamGroundCrewed = isEnemyBot ? enemyGroundVehCrewed : friendlyGroundVehCrewed;
        const teamMaxGround = isEnemyBot ? maxEnemyGroundVehs : maxFriendlyGroundVehs;
        const teamAlive = isEnemyBot ? enemyAliveCount : friendlyAliveCount;

        for (let vi = 0; vi < vehs.length; vi++) {
          const v = vehs[vi];
          if (!v.alive || v.homeTeam !== bot.stats.team || v.driverId) continue;
          if (v.type === 'icbm_carrier') continue;
          if (v.lastPilotId === 'player' && v.pilotLingerTimer > 0) continue;
          if (v.homeTeam === 'US' && elapsedSec < 18) continue;

          const isAir = isAirVehicle(v.type);
          const isSea = isNavalVehicle(v.type);
          if (isAir) {
            if (teamAirCrewed >= VEHICLE_CAPS.MAX_AI_AIR_PER_TEAM || teamAlive < 8 || Math.random() > 0.10) continue;
          } else if (isSea) {
            if (teamSeaCrewed >= VEHICLE_CAPS.MAX_AI_SEA_PER_TEAM || teamAlive < 8 || Math.random() > 0.10) continue;
          } else {
            if (teamGroundCrewed >= teamMaxGround) continue;
          }

          const dist = Vector3.Distance(bot.position, v.position);
          const maxBoardRange = isAir || isSea ? 105 : 88;
          const score = isAir || isSea ? dist + 140 : dist;
          if (dist < maxBoardRange && score < bestScore) {
            bestScore = score;
            bestVeh = v;
          }
        }
        if (bestVeh) {
          bestVeh.driverId = bot.id;
          bestVeh.team = bot.stats.team;
          bot.vehicle = bestVeh;
          bot.root.setEnabled(false);
          const isAir = isAirVehicle(bestVeh.type);
          const isSea = isNavalVehicle(bestVeh.type);
          if (isEnemyBot) {
            if (isAir) enemyAirCrewed++;
            else if (isSea) enemySeaCrewed++;
            else enemyGroundVehCrewed++;
          } else {
            if (isAir) friendlyAirCrewed++;
            else if (isSea) friendlySeaCrewed++;
            else friendlyGroundVehCrewed++;
          }
          if (isSea) {
            bot.navalWaypointIdx = bestVeh.homeTeam === 'RU' ? 2 : 0;
          }
        }
      }

      this.tmpEye.set(bot.position.x, bot.position.y + (bot.vehicle ? 2.6 : 1.5), bot.position.z);
      bot.scanTimer -= dt;
      if (bot.scanTimer <= 0 && (bi & 3) === (this.aiFrameCounter & 3)) {
        bot.scanTimer = 0.24 + (bi % 5) * 0.022;
        let found = false;
        let bestDist = bot.vehicle
          ? bot.vehicle.type === 'jet'
            ? 295
            : bot.vehicle.type === 'warship' || bot.vehicle.type === 'drone_mothership'
            ? 215
            : isNavalVehicle(bot.vehicle.type) || bot.vehicle.type === 'helicopter'
            ? 180
            : 145
          : 100;
        let bestDistSq = bestDist * bestDist;

        if (playerAlive && bot.stats.team !== playerTeam) {
          if (distToPlayerSq < bestDistSq) {
            this.tmpTargetEye.set(playerPos.x, playerPos.y + 1.05, playerPos.z);
            if (this.hasLineOfSight(this.tmpEye, this.tmpTargetEye)) {
              bestDist = distToPlayer;
              bestDistSq = distToPlayerSq;
              bot.cachedEnemyPos.copyFrom(this.tmpTargetEye);
              found = true;
            }
          }
        }

        // Prefilter top-2 closest enemy bots by squared distance BEFORE issuing any LOS raycasts
        const bx = bot.position.x;
        const by = bot.position.y;
        const bz = bot.position.z;
        let c1Idx = -1;
        let c1DistSq = bestDistSq;
        let c2Idx = -1;
        let c2DistSq = bestDistSq;
        for (let oi = 0; oi < this.bots.length; oi++) {
          const other = this.bots[oi];
          if (!other.alive || other.stats.team === bot.stats.team) continue;
          const odx = other.position.x - bx;
          const ody = other.position.y - by;
          const odz = other.position.z - bz;
          const dSq = odx * odx + ody * ody + odz * odz;
          if (dSq < c1DistSq) {
            c2Idx = c1Idx;
            c2DistSq = c1DistSq;
            c1Idx = oi;
            c1DistSq = dSq;
          } else if (dSq < c2DistSq) {
            c2Idx = oi;
            c2DistSq = dSq;
          }
        }

        if (c1Idx >= 0) {
          const cand1 = this.bots[c1Idx];
          const aimY1 = cand1.vehicle ? 2.2 : cand1.isCrouching ? 0.78 : 1.05;
          this.tmpTargetEye.set(cand1.position.x, cand1.position.y + aimY1, cand1.position.z);
          if (this.hasLineOfSight(this.tmpEye, this.tmpTargetEye)) {
            bestDistSq = c1DistSq;
            bestDist = Math.sqrt(c1DistSq);
            bot.cachedEnemyPos.copyFrom(this.tmpTargetEye);
            found = true;
          } else if (c2Idx >= 0 && c2DistSq < bestDistSq) {
            const cand2 = this.bots[c2Idx];
            const aimY2 = cand2.vehicle ? 2.2 : cand2.isCrouching ? 0.78 : 1.05;
            this.tmpTargetEye.set(cand2.position.x, cand2.position.y + aimY2, cand2.position.z);
            if (this.hasLineOfSight(this.tmpEye, this.tmpTargetEye)) {
              bestDistSq = c2DistSq;
              bestDist = Math.sqrt(c2DistSq);
              bot.cachedEnemyPos.copyFrom(this.tmpTargetEye);
              found = true;
            }
          }
        }

        bot.hasCachedEnemy = found;
        bot.cachedEnemyDist = bestDist;
      }

      const hasNearestEnemy = bot.hasCachedEnemy;
      const nearestEnemyDist = bot.cachedEnemyDist;
      if (hasNearestEnemy) {
        this.tmpNearestPos.copyFrom(bot.cachedEnemyPos);
      }

      // AI Engineers engage visible CREWED enemy armor/aircraft/ships with real anti-tank RPG-7 rockets!
      if (!bot.vehicle && bot.stats.classId === 'engineer' && bot.rpgCooldown <= 0) {
        const vehs = this.vehicles.vehicles;
        for (let vi = 0; vi < vehs.length; vi++) {
          const v = vehs[vi];
          if (!v.alive || !v.driverId || v.team === bot.stats.team || !v.team) continue;
          if (v.type === 'submarine' && v.subDepth > 2.5) continue;
          const dv = Vector3.Distance(bot.position, v.position);
          if (dv > 14 && dv < 95) {
            this.tmpTargetEye.set(v.position.x, v.position.y + 1.6, v.position.z);
            if (this.hasLineOfSight(this.tmpEye, this.tmpTargetEye)) {
              this.tmpAim
                .set(
                  this.tmpTargetEye.x - this.tmpEye.x,
                  this.tmpTargetEye.y - this.tmpEye.y,
                  this.tmpTargetEye.z - this.tmpEye.z
                )
                .normalize();
              const alwaysMissRpg = this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim);
              bot.yaw = Math.atan2(this.tmpAim.x, this.tmpAim.z);
              bot.rpgCooldown = 7.5 + Math.random() * 4.5;
              this.tmpOrigin.set(
                this.tmpEye.x + this.tmpAim.x * 1.1,
                this.tmpEye.y + this.tmpAim.y * 1.1,
                this.tmpEye.z + this.tmpAim.z * 1.1
              );
              this.ballistics.spawn({
                origin: this.tmpOrigin,
                direction: this.tmpAim,
                speed: 78,
                gravityScale: 0.35,
                damage: 82.5,
                headshotMult: 1.0,
                team: bot.stats.team,
                ownerId: bot.id,
                weaponName: 'RPG-7V2',
                kind: 'rocket',
                splashRadius: 7.5,
                splashDamage: 60,
                vehicleDamageMult: 1.9,
                isPlayerOwned: false,
                alwaysMiss: alwaysMissRpg,
              });
              if (distToPlayer < 95) this.audio.playGunshot('rpg', distToPlayer);
              break;
            }
          }
        }
      }

      // AI COMBINED-ARMS VEHICLE COMMANDERS (Fighter Jets, CAS Helicopters, Naval Fleet, Tanks & Jeeps!)
      if (bot.vehicle) {
        const v = bot.vehicle;
        if (!v.alive) {
          if (this.activeOnBotKilled) {
            this.killBot(
              bot,
              v.lastAttackerId ?? 'vehicle_blast',
              v.lastWeaponName || `${v.name} WRECK`,
              false,
              this.activeOnBotKilled
            );
          } else {
            bot.alive = false;
            bot.stats.alive = false;
            bot.respawnTimer = 6.0;
            bot.vehicle = null;
          }
          continue;
        }
        if (v.driverId !== bot.id) {
          bot.vehicle = null;
          bot.root.setEnabled(true);
          continue;
        }
        bot.position.copyFrom(v.position);

        if (v.type === 'jet') {
          // AI Fighter Pilot (Su-35S Flanker / F-16C Falcon): runway takeoff, air-to-air dogfights, CAS strafing & flare defense!
          if (v.cmCooldown <= 0) {
            const incD = this.ballistics.getIncomingMissileDistance(v.id, v.position);
            if (incD > 0 && incD < 115) {
              this.vehicles.triggerCountermeasure(v);
            }
          }
          let jetTargetPos: Vector3 | null = null;
          let jetTargetVehId: string | undefined;
          let jetTargetDist = 420;
          let isAirTarget = false;
          const vehs = this.vehicles.vehicles;
          for (let vi = 0; vi < vehs.length; vi++) {
            const ev = vehs[vi];
            if (!ev.alive || !ev.driverId || ev.team === bot.stats.team) continue;
            if (ev.type === 'submarine' && ev.subDepth > 2.5) continue;
            const d = Vector3.Distance(v.position, ev.position);
            const priorityDist = isAirVehicle(ev.type) ? d * 0.62 : d;
            if (d > 55 && d < 440 && priorityDist < jetTargetDist) {
              jetTargetDist = priorityDist;
              jetTargetPos = ev.position;
              jetTargetVehId = ev.id;
              isAirTarget = isAirVehicle(ev.type);
            }
          }
          if (!jetTargetPos && hasNearestEnemy && nearestEnemyDist > 60 && nearestEnemyDist < 340) {
            jetTargetPos = this.tmpNearestPos;
            jetTargetDist = nearestEnemyDist;
          }

          const orbitAngle = elapsedSec * 0.18 + (v.homeTeam === 'RU' ? 0.4 : Math.PI + 0.4);
          const patrolX = Math.cos(orbitAngle) * 520;
          const patrolZ = Math.sin(orbitAngle) * 480;
          let desiredYaw = Math.atan2(patrolX - v.position.x, patrolZ - v.position.z);
          let desiredAlt = 135 + Math.sin(elapsedSec * 0.45 + (v.homeTeam === 'RU' ? 0 : 2)) * 32;
          let desiredSpd = 66;
          let useAfterburner = !v.hasLiftedOff;

          if (v.hasLiftedOff && jetTargetPos) {
            const realDist = Vector3.Distance(v.position, jetTargetPos);
            const toTgtYaw = Math.atan2(jetTargetPos.x - v.position.x, jetTargetPos.z - v.position.z);
            const angleToTgt = Math.abs(wrapAnglePi(toTgtYaw - v.yaw));
            if (realDist > 92) {
              desiredYaw = toTgtYaw;
              desiredAlt = isAirTarget
                ? Math.max(68, Math.min(260, jetTargetPos.y + 8))
                : Math.max(76, jetTargetPos.y + 44);
              desiredSpd = isAirTarget ? 78 : 68;
              useAfterburner = isAirTarget || realDist > 210;
            } else {
              desiredAlt = 148;
              desiredSpd = 74;
              useAfterburner = true;
            }

            if (realDist > 75 && realDist < 340 && angleToTgt < 0.38) {
              this.tmpAim
                .set(
                  jetTargetPos.x - v.position.x,
                  jetTargetPos.y + (isAirTarget ? 0.5 : 1.5) - v.position.y,
                  jetTargetPos.z - v.position.z
                )
                .normalize();
              if (v.secondaryCooldown <= 0 && v.rocketsAmmo > 0 && realDist > 115) {
                const useGuided = Boolean(jetTargetVehId && (isAirTarget || Math.random() < 0.5));
                const alwaysMissJetMsl = this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim);
                this.vehicles.fireVehicleSecondary(
                  v,
                  bot.id,
                  bot.stats.team,
                  false,
                  this.tmpAim,
                  undefined,
                  useGuided ? jetTargetVehId : undefined,
                  alwaysMissJetMsl
                );
              } else if (v.primaryCooldown <= 0) {
                const alwaysMissJetGun = this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim, false);
                this.vehicles.fireVehiclePrimary(
                  v,
                  bot.id,
                  bot.stats.team,
                  false,
                  this.tmpAim,
                  undefined,
                  alwaysMissJetGun
                );
              }
            }
          }

          this.vehicles.flyJetAI(v, dt, desiredYaw, desiredAlt, desiredSpd, useAfterburner);
          continue;
        }

        if (v.type === 'helicopter') {
          if (v.cmCooldown <= 0) {
            const incD = this.ballistics.getIncomingMissileDistance(v.id, v.position);
            if (incD > 0 && incD < 95) {
              this.vehicles.triggerCountermeasure(v);
            }
          }
          const orbitAngle = elapsedSec * 0.14 + (v.homeTeam === 'RU' ? 0 : Math.PI);
          const orbitX = Math.cos(orbitAngle) * 380;
          const orbitZ = Math.sin(orbitAngle) * 340;
          const groundBelow = Math.max(this.terrain.waterLevel, this.terrain.getGroundHeightOnly(v.position.x, v.position.z));
          const targetAlt = Math.max(36, groundBelow + 28);
          const climb = Math.max(-1, Math.min(1, (targetAlt - v.position.y) * 0.14));

          let heliTargetVehId: string | undefined;
          let heliTargetVehPos: Vector3 | null = null;
          let heliBestVehD = 260;
          const vehsH = this.vehicles.vehicles;
          for (let vi = 0; vi < vehsH.length; vi++) {
            const ev = vehsH[vi];
            if (!ev.alive || !ev.driverId || ev.team === bot.stats.team) continue;
            if (ev.type === 'submarine' && ev.subDepth > 2.5) continue;
            const d = Vector3.Distance(v.position, ev.position);
            if (d > 28 && d < heliBestVehD) {
              heliBestVehD = d;
              heliTargetVehId = ev.id;
              heliTargetVehPos = ev.position;
            }
          }

          const dxH = orbitX - v.position.x;
          const dzH = orbitZ - v.position.z;
          const desiredYaw =
            hasNearestEnemy && nearestEnemyDist < 185
              ? Math.atan2(this.tmpNearestPos.x - v.position.x, this.tmpNearestPos.z - v.position.z)
              : heliTargetVehPos
              ? Math.atan2(heliTargetVehPos.x - v.position.x, heliTargetVehPos.z - v.position.z)
              : Math.atan2(dxH, dzH);
          const diffH = wrapAnglePi(desiredYaw - v.yaw);
          const yawIn = Math.max(-1, Math.min(1, diffH * 1.4));
          this.vehicles.flyHelicopter(v, dt, 0.72, yawIn, climb, 0.12);
          if (heliTargetVehPos && heliTargetVehId && v.secondaryCooldown <= 0 && v.rocketsAmmo > 0 && Math.abs(diffH) < 0.48 && Math.random() < 0.45) {
            this.tmpAim
              .set(
                heliTargetVehPos.x - v.position.x,
                heliTargetVehPos.y + 1.4 - v.position.y,
                heliTargetVehPos.z - v.position.z
              )
              .normalize();
            const alwaysMissHeliMsl = this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim);
            this.vehicles.fireVehicleSecondary(
              v,
              bot.id,
              bot.stats.team,
              false,
              this.tmpAim,
              undefined,
              heliTargetVehId,
              alwaysMissHeliMsl
            );
          } else if (hasNearestEnemy && nearestEnemyDist < 185 && Math.abs(diffH) < 0.45 && v.primaryCooldown <= 0) {
            this.tmpAim
              .set(
                this.tmpNearestPos.x - v.position.x,
                this.tmpNearestPos.y - v.position.y,
                this.tmpNearestPos.z - v.position.z
              )
              .normalize();
            this.applyEnemyIntentionalMiss(bot.stats.team, playerTeam, this.tmpAim, true);
            this.vehicles.fireVehiclePrimary(v, bot.id, bot.stats.team, false, this.tmpAim);
          }
          continue;
        }

        if (isNavalVehicle(v.type)) {
          const mapWps = ACTIVE_MAP.navalWaypoints;
          const wp = mapWps[bot.navalWaypointIdx % mapWps.length];
          const dxW = wp[0] - v.position.x;
          const dzW = wp[1] - v.position.z;
          if (Math.hypot(dxW, dzW) < 42) {
            bot.navalWaypointIdx = (bot.navalWaypointIdx + 1) % mapWps.length;
          }
          const desiredYaw = Math.atan2(dxW, dzW);
          const diffW = wrapAnglePi(desiredYaw - v.yaw);
          let steer = Math.max(-1, Math.min(1, diffW * 1.45));
          let throttle = Math.abs(diffW) > 1.25 ? 0.35 : 0.78;

          const probeLen = v.type === 'warship' || v.type === 'drone_mothership' ? 36 : v.type === 'submarine' ? 32 : 22;
          const minDraft = v.type === 'patrol_boat' ? 2.0 : 4.2;
          const waterlineY = this.terrain.waterLevel - v.subDepth;
          const frontClear = this.isNavalPathClear(v, v.yaw, probeLen, minDraft, waterlineY);
          if (!frontClear) {
            const leftClear = this.isNavalPathClear(v, v.yaw - 0.68, probeLen, minDraft, waterlineY);
            const rightClear = this.isNavalPathClear(v, v.yaw + 0.68, probeLen, minDraft, waterlineY);
            steer = rightClear && !leftClear ? 1.0 : leftClear && !rightClear ? -1.0 : bot.vehRecoverSteer;
            throttle = !leftClear && !rightClear ? -0.55 : 0.35;
          }

          const allVehsNav = this.vehicles.vehicles;
          const sinH = Math.sin(v.yaw);
          const cosH = Math.cos(v.yaw);
          for (let oi = 0; oi < allVehsNav.length; oi++) {
            const ov = allVehsNav[oi];
            if (ov === v || !ov.alive || !isNavalVehicle(ov.type)) continue;
            const sepDx = ov.position.x - v.position.x;
            const sepDz = ov.position.z - v.position.z;
            const sepDist = Math.hypot(sepDx, sepDz);
            const safeDist = v.halfLength + ov.halfLength + 16;
            if (sepDist > 0.1 && sepDist < safeDist) {
              const fwdDot = (sepDx * sinH + sepDz * cosH) / sepDist;
              const rightDot = (sepDx * cosH - sepDz * sinH) / sepDist;
              if (fwdDot > -0.2) {
                const urgency = 1 - sepDist / safeDist;
                steer = Math.max(-1, Math.min(1, steer + (rightDot >= 0 ? -1 : 1) * (0.65 + urgency * 0.9)));
                if (fwdDot > 0.55 && sepDist < v.halfLength + ov.halfLength + 6) {
                  throttle = Math.min(throttle, -0.25);
                } else {
                  throttle = Math.min(throttle, 0.35);
                }
              }
            }
          }

          let ascendSub = false;
          let diveSub = false;
          if (v.type === 'submarine') {
            const desiredSubDepth = Math.sin(elapsedSec * 0.14 + bi) > 0.1 ? 3.6 : 9.5;
            if (v.subDepth < desiredSubDepth - 0.5) diveSub = true;
            else if (v.subDepth > desiredSubDepth + 0.5) ascendSub = true;
          }

          this.vehicles.driveNavalVessel(v, dt, throttle, steer, ascendSub, diveSub);

          let hasShipTarget = false;
          let targetDist = v.type === 'warship' || v.type === 'drone_mothership' ? 225 : 175;
          const vehs = this.vehicles.vehicles;
          for (let vi = 0; vi < vehs.length; vi++) {
            const ev = vehs[vi];
            if (!ev.alive || !ev.driverId || ev.team === bot.stats.team || !ev.team) continue;
            const d = Vector3.Distance(v.position, ev.position);
            if (d < targetDist) {
              targetDist = d;
              this.tmpToEnemy.set(
                ev.position.x - v.position.x,
                ev.position.y + 1.8 - (v.position.y + 3.0),
                ev.position.z - v.position.z
              );
              hasShipTarget = true;
            }
          }
          if (!hasShipTarget && hasNearestEnemy && nearestEnemyDist < targetDist) {
            targetDist = nearestEnemyDist;
            this.tmpToEnemy.set(
              this.tmpNearestPos.x - v.position.x,
              this.tmpNearestPos.y - (v.position.y + 3.0),
              this.tmpNearestPos.z - v.position.z
            );
            hasShipTarget = true;
          }

          if (hasShipTarget) {
            v.turretYaw = Math.atan2(this.tmpToEnemy.x, this.tmpToEnemy.z);
            v.turretPitch = Math.atan2(this.tmpToEnemy.y, Math.hypot(this.tmpToEnemy.x, this.tmpToEnemy.z));
            this.tmpAim.copyFrom(this.tmpToEnemy).normalize();
            if (v.primaryCooldown <= 0) {
              const alwaysMissFpv =
                v.type === 'drone_mothership' ? this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim) : false;
              if (!alwaysMissFpv) this.applyEnemyIntentionalMiss(bot.stats.team, playerTeam, this.tmpAim, true);
              this.vehicles.fireVehiclePrimary(v, bot.id, bot.stats.team, false, this.tmpAim, undefined, alwaysMissFpv);
            } else if (v.secondaryCooldown <= 0 && targetDist < 140) {
              if (v.type === 'submarine' || v.type === 'drone_mothership') {
                const alwaysMissSubMsl = this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim);
                this.vehicles.fireVehicleSecondary(
                  v,
                  bot.id,
                  bot.stats.team,
                  false,
                  this.tmpAim,
                  undefined,
                  undefined,
                  alwaysMissSubMsl
                );
              } else {
                this.applyEnemyIntentionalMiss(bot.stats.team, playerTeam, this.tmpAim, true);
                this.vehicles.fireVehicleSecondary(v, bot.id, bot.stats.team, false, this.tmpAim);
              }
            }
          } else {
            v.turretYaw = v.yaw;
          }
          continue;
        }

        const obj = this.conquest.objectives[bot.targetObjectiveIdx];
        this.tmpObjDest.set(obj.def.x, 0, obj.def.z);
        const distObj = Math.hypot(this.tmpObjDest.x - v.position.x, this.tmpObjDest.z - v.position.z);
        if (distObj < 20) this.pickNextObjective(bot);

        this.getArchipelagoRouteTarget(v.position, this.tmpObjDest, this.tmpNav, true);
        const walkNow = this.terrain.getWalkableHeightToRef(v.position.x, v.position.y, v.position.z, this.tmpWalkSurfA);
        if (!walkNow.onBridge) {
          const lookX = v.position.x + Math.sin(v.yaw) * 9.5;
          const lookZ = v.position.z + Math.cos(v.yaw) * 9.5;
          const lookY = this.terrain.getWalkableHeightToRef(lookX, v.position.y, lookZ, this.tmpWalkSurfB);
          if (!lookY.onBridge && this.terrain.getWaterDepthAt(lookX, lookY.y, lookZ) > 0.30) {
            const isl = this.terrain.getNearestIsland(v.position.x, v.position.z);
            this.tmpNav.set(isl.x, 0, isl.z);
          }
        }
        const navDx = this.tmpNav.x - v.position.x;
        const navDz = this.tmpNav.z - v.position.z;
        const desiredYaw = Math.atan2(navDx, navDz);
        const diff = wrapAnglePi(desiredYaw - v.yaw);
        let steer = Math.max(-1, Math.min(1, diff * 1.8));
        let throttle = distObj > 16 ? (Math.abs(diff) > 1.1 ? 0.25 : 0.85) : 0;

        // 3-Fender OBB obstacle avoidance feeler probes (left fender / center / right fender + multi-angle OBB clearance!)
        if (throttle > 0.1) {
          const probeLen = v.type === 'tank' || v.type === 'drone_carrier' ? 10.5 : 8.5;
          const sinV = Math.sin(v.yaw);
          const cosV = Math.cos(v.yaw);
          const fenderOff = v.halfWidth * 0.82;
          let minFrontT = 2.0;
          let leftBlock = 2.0;
          let rightBlock = 2.0;
          for (let fi = -1; fi <= 1; fi++) {
            const ox = cosV * fenderOff * fi;
            const oz = -sinV * fenderOff * fi;
            this.tmpProbeStart.set(v.position.x + ox, v.position.y + 1.25, v.position.z + oz);
            this.tmpProbeEnd.set(
              v.position.x + ox + sinV * probeLen,
              v.position.y + 1.25,
              v.position.z + oz + cosV * probeLen
            );
            const tf = this.destruction.raycastColliders(this.tmpProbeStart, this.tmpProbeEnd, true, false);
            if (tf >= 0 && tf < minFrontT) minFrontT = tf;
            if (fi === -1 && tf >= 0) leftBlock = tf;
            if (fi === 1 && tf >= 0) rightBlock = tf;
          }

          if (minFrontT < 0.95) {
            const leftYaw = v.yaw - 0.56;
            const rightYaw = v.yaw + 0.56;
            this.tmpProbeStart.set(v.position.x, v.position.y + 1.25, v.position.z);
            this.tmpProbeEnd.set(
              v.position.x + Math.sin(leftYaw) * probeLen,
              v.position.y + 1.25,
              v.position.z + Math.cos(leftYaw) * probeLen
            );
            const tLeft = this.destruction.raycastColliders(this.tmpProbeStart, this.tmpProbeEnd, true, false);
            this.tmpProbeEnd.set(
              v.position.x + Math.sin(rightYaw) * probeLen,
              v.position.y + 1.25,
              v.position.z + Math.cos(rightYaw) * probeLen
            );
            const tRight = this.destruction.raycastColliders(this.tmpProbeStart, this.tmpProbeEnd, true, false);

            const lx = v.position.x + Math.sin(leftYaw) * 5.2;
            const lz = v.position.z + Math.cos(leftYaw) * 5.2;
            const rx = v.position.x + Math.sin(rightYaw) * 5.2;
            const rz = v.position.z + Math.cos(rightYaw) * 5.2;
            const leftClear = this.destruction.isOBBClear(lx, v.position.y, lz, v.height, v.halfWidth + 0.3, v.halfLength + 0.3, leftYaw, true);
            const rightClear = this.destruction.isOBBClear(rx, v.position.y, rz, v.height, v.halfWidth + 0.3, v.halfLength + 0.3, rightYaw, true);

            const leftScore = (tLeft < 0 ? 2.2 : tLeft) + (leftClear ? 0.8 : 0) + (leftBlock < 2 ? -0.45 : 0);
            const rightScore = (tRight < 0 ? 2.2 : tRight) + (rightClear ? 0.8 : 0) + (rightBlock < 2 ? -0.45 : 0);
            steer = rightScore >= leftScore ? 0.98 : -0.98;
            if (minFrontT < 0.38) {
              throttle = -0.82;
              steer = -steer;
            } else {
              throttle = 0.42;
            }
          }

          if (Math.abs(v.speedKmh) < 4.5) {
            bot.vehStuckTimer += dt;
            if (bot.vehStuckTimer > 1.25) {
              bot.vehStuckTimer = 0;
              bot.vehRecoverTimer = 1.45;
              bot.vehRecoverSteer = steer >= 0 ? -1 : 1;
            }
          } else {
            bot.vehStuckTimer = Math.max(0, bot.vehStuckTimer - dt * 1.5);
          }
        } else {
          bot.vehStuckTimer = 0;
        }

        if (bot.vehRecoverTimer > 0) {
          bot.vehRecoverTimer -= dt;
          throttle = -0.85;
          steer = bot.vehRecoverSteer;
        }

        this.vehicles.driveGroundVehicle(v, dt, throttle, steer, false);

        if (hasNearestEnemy) {
          this.tmpToEnemy.set(
            this.tmpNearestPos.x - v.position.x,
            this.tmpNearestPos.y - (v.position.y + 2.2),
            this.tmpNearestPos.z - v.position.z
          );
          v.turretYaw = Math.atan2(this.tmpToEnemy.x, this.tmpToEnemy.z);
          v.turretPitch = Math.atan2(this.tmpToEnemy.y, Math.hypot(this.tmpToEnemy.x, this.tmpToEnemy.z));
          if (nearestEnemyDist < 130 && v.primaryCooldown <= 0) {
            this.tmpAim.copyFrom(this.tmpToEnemy).normalize();
            const alwaysMissOrd =
              v.type === 'drone_carrier' || v.type === 'icbm_carrier'
                ? this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim)
                : false;
            if (!alwaysMissOrd) this.applyEnemyIntentionalMiss(bot.stats.team, playerTeam, this.tmpAim, true);
            this.vehicles.fireVehiclePrimary(v, bot.id, bot.stats.team, false, this.tmpAim, undefined, alwaysMissOrd);
          } else if ((v.type === 'tank' || v.type === 'drone_carrier') && nearestEnemyDist < 110 && v.secondaryCooldown <= 0) {
            this.tmpAim.copyFrom(this.tmpToEnemy).normalize();
            const alwaysMissFpv =
              v.type === 'drone_carrier' ? this.applyEnemyMissileMiss(bot.stats.team, playerTeam, this.tmpAim) : false;
            if (!alwaysMissFpv) this.applyEnemyIntentionalMiss(bot.stats.team, playerTeam, this.tmpAim, false);
            this.vehicles.fireVehicleSecondary(
              v,
              bot.id,
              bot.stats.team,
              false,
              this.tmpAim,
              undefined,
              undefined,
              alwaysMissFpv
            );
          }
        } else {
          v.turretYaw = v.yaw;
        }
        continue;
      }

      // Half-rate throttle distant off-screen ground infantry (same real speed via infDt = dt * 2 on active frames)
      const isDistantGround = !isOverview && distToCamSq > 135 * 135;
      if (isDistantGround && ((bi + this.aiFrameCounter) & 1) !== 0) {
        continue;
      }
      const infDt = isDistantGround ? dt * 2 : dt;

      // INFANTRY BOT MOVEMENT, WALL-AVOIDANCE CONTEXT STEERING & COMBAT BEHAVIOR
      const wpDx = bot.waypoint.x - bot.position.x;
      const wpDz = bot.waypoint.z - bot.position.z;
      const distWp = Math.hypot(wpDx, wpDz);
      if (distWp < 6.5) {
        const curObj = this.conquest.objectives[bot.targetObjectiveIdx];
        if (curObj.owner === bot.stats.team && !curObj.contested) {
          this.pickNextObjective(bot);
        } else {
          const clearPatrol = this.pickDryPointNear(curObj.def.x, curObj.def.z, 5, Math.max(12, curObj.def.radius * 0.78), bi * 0.9);
          bot.waypoint.copyFrom(clearPatrol);
          bot.detourTimer = 0;
        }
      }

      if (bot.avoidTimer > 0) bot.avoidTimer = Math.max(0, bot.avoidTimer - infDt);
      if (bot.detourTimer > 0) {
        bot.detourTimer = Math.max(0, bot.detourTimer - infDt);
        if (Math.hypot(bot.detourPos.x - bot.position.x, bot.detourPos.z - bot.position.z) < 2.6) {
          bot.detourTimer = 0;
        }
      }

      this.tmpMove.set(0, 0, 0);
      let moveSpeed = 5.4;
      const inCombat = hasNearestEnemy && nearestEnemyDist < 72;

      if (inCombat) {
        // Engage target with tactical strafing & combat crouching under fire!
        this.tmpToEnemy.set(
          this.tmpNearestPos.x - bot.position.x,
          this.tmpNearestPos.y - (bot.position.y + 1.35),
          this.tmpNearestPos.z - bot.position.z
        );
        bot.yaw = Math.atan2(this.tmpToEnemy.x, this.tmpToEnemy.z);

        bot.strafeTimer -= infDt;
        if (bot.strafeTimer <= 0) {
          bot.strafeDir *= -1;
          bot.strafeTimer = 1.4 + Math.random() * 2.0;
          bot.isCrouching = nearestEnemyDist > 24 && (bot.hp < 75 || bot.stats.classId === 'recon' || Math.random() < 0.35);
        }
        const stScale = bot.strafeDir * (bot.isCrouching ? 0.35 : 0.7);
        this.tmpMove.x += Math.cos(bot.yaw) * stScale;
        this.tmpMove.z += -Math.sin(bot.yaw) * stScale;
        if (nearestEnemyDist > 34 && !bot.isCrouching) {
          this.tmpMove.x += Math.sin(bot.yaw) * 0.55;
          this.tmpMove.z += Math.cos(bot.yaw) * 0.55;
        }

        // Pre-check combat strafe direction so bots proactively bounce AWAY from nearby walls instead of grinding sideways into them!
        if (this.tmpMove.lengthSquared() > 0.01) {
          const mLen = Math.hypot(this.tmpMove.x, this.tmpMove.z);
          const probeX = bot.position.x + (this.tmpMove.x / mLen) * 1.35;
          const probeZ = bot.position.z + (this.tmpMove.z / mLen) * 1.35;
          if (!this.destruction.isCircleClear(probeX, bot.position.y, probeZ, 1.75, 0.58, true)) {
            bot.strafeDir *= -1;
            bot.strafeTimer = 1.2 + Math.random() * 1.0;
            this.tmpMove.x = -this.tmpMove.x;
            this.tmpMove.z = -this.tmpMove.z;
          }
        }

        moveSpeed = bot.isCrouching ? 1.8 : 3.2;
        this.switchAnim(bot, bot.isCrouching ? 'idle' : 'walk');

        if (bot.fireCooldown <= 0) {
          const weaponDef =
            bot.stats.classId === 'recon'
              ? WEAPONS.m98b
              : bot.stats.classId === 'support'
              ? WEAPONS.m249
              : bot.stats.classId === 'engineer'
              ? WEAPONS.mp7
              : WEAPONS.m416;

          bot.fireCooldown =
            bot.stats.classId === 'recon' ? 1.85 + Math.random() * 0.7 : 0.22 + Math.random() * 0.32;

          const spread = (0.046 + (nearestEnemyDist / 120) * 0.032) * (bot.isCrouching ? 0.75 : 1.0);
          this.tmpAim.copyFrom(this.tmpToEnemy).normalize();
          this.tmpAim.x += (Math.random() - 0.5) * spread;
          this.tmpAim.y += (Math.random() - 0.5) * spread * 0.75 + nearestEnemyDist * 0.0005;
          this.tmpAim.z += (Math.random() - 0.5) * spread;
          this.tmpAim.normalize();
          this.applyEnemyIntentionalMiss(bot.stats.team, playerTeam, this.tmpAim, false);

          this.tmpOrigin.set(
            bot.position.x + this.tmpAim.x * 0.85,
            bot.position.y + (bot.isCrouching ? 1.08 : 1.42) + this.tmpAim.y * 0.85,
            bot.position.z + this.tmpAim.z * 0.85
          );
          this.ballistics.spawn({
            origin: this.tmpOrigin,
            direction: this.tmpAim,
            speed: weaponDef.muzzleVelocity * 0.85,
            gravityScale: weaponDef.gravityScale,
            damage: weaponDef.damage * 0.24,
            headshotMult: 1.5,
            team: bot.stats.team,
            ownerId: bot.id,
            weaponName: weaponDef.shortName,
            kind: 'bullet',
            vehicleDamageMult: 0.12,
            isPlayerOwned: false,
          });

          bot.muzzleMesh.setEnabled(true);
          bot.muzzleTimer = 0.055;

          if (distToPlayer < 85 && Math.random() < 0.65) {
            this.audio.playGunshot(weaponDef.soundType, distToPlayer);
          }
        }
      } else {
        bot.isCrouching = false;
        const activeDest = bot.detourTimer > 0 ? bot.detourPos : bot.waypoint;
        this.getArchipelagoRouteTarget(bot.position, activeDest, this.tmpNav);
        if (bot.detourTimer <= 0) {
          const isUs = bot.stats.team === 'US';
          const sqIdx = bot.squadId % (isUs ? 4 : 6);
          const sqCnt = isUs ? usCentCnt[sqIdx] : ruCentCnt[sqIdx];
          if (sqCnt >= 2) {
            const cx = isUs ? usCentX[sqIdx] : ruCentX[sqIdx];
            const cz = isUs ? usCentZ[sqIdx] : ruCentZ[sqIdx];
            const curIsl = this.terrain.getNearestIsland(bot.position.x, bot.position.z);
            const centIsl = this.terrain.getNearestIsland(cx, cz);
            const dstIsl = this.terrain.getNearestIsland(activeDest.x, activeDest.z);
            if (curIsl.id === centIsl.id && curIsl.id === dstIsl.id) {
              const distC = Math.hypot(cx - bot.position.x, cz - bot.position.z);
              if (distC > 6.0) {
                const pull = distC > 26.0 ? 0.60 : 0.34;
                this.tmpNav.x += (cx - this.tmpNav.x) * pull;
                this.tmpNav.z += (cz - this.tmpNav.z) * pull;
              }
            }
          }
        }
        const walkSurfNow = this.terrain.getWalkableHeightToRef(bot.position.x, bot.position.y, bot.position.z, this.tmpWalkSurfA);
        const needFreshSteer =
          !bot.hasCachedSteer ||
          distToCamSq <= 8100 ||
          bot.avoidTimer > 0 ||
          bot.wallHitFrames > 0 ||
          walkSurfNow.onBridge ||
          ((this.aiFrameCounter + bi) % 3 === 0);
        if (needFreshSteer) {
          this.computeInfantryAvoidanceSteer(bot, this.tmpNav, walkSurfNow.onBridge, this.tmpMove);
          bot.cachedSteerX = this.tmpMove.x;
          bot.cachedSteerZ = this.tmpMove.z;
          bot.hasCachedSteer = true;
        } else {
          this.tmpMove.set(bot.cachedSteerX, 0, bot.cachedSteerZ);
        }

        const blend = Math.min(1, infDt * 10.5);
        bot.smoothDirX += (this.tmpMove.x - bot.smoothDirX) * blend;
        bot.smoothDirZ += (this.tmpMove.z - bot.smoothDirZ) * blend;
        const sLen = Math.hypot(bot.smoothDirX, bot.smoothDirZ);
        if (sLen > 0.05) {
          bot.smoothDirX /= sLen;
          bot.smoothDirZ /= sLen;
          this.tmpMove.set(bot.smoothDirX, 0, bot.smoothDirZ);
        }
        bot.yaw = Math.atan2(this.tmpMove.x, this.tmpMove.z);
        this.switchAnim(bot, 'run');
      }

      // O(1) spatial-cell squad separation repulsion (checks only 3x3 neighboring 32m cells instead of all bots!)
      let sepX = 0;
      let sepZ = 0;
      const minSep = 1.25;
      const minSepSq = minSep * minSep;
      const pushScale = Math.min(0.65, infDt * 6.0);
      const bCellX = Math.max(0, Math.min(63, ((bot.position.x + 1024) * 0.03125) | 0));
      const bCellZ = Math.max(0, Math.min(63, ((bot.position.z + 1024) * 0.03125) | 0));
      const zMin = bCellZ > 0 ? bCellZ - 1 : 0;
      const zMax = bCellZ < 63 ? bCellZ + 1 : 63;
      const xMin = bCellX > 0 ? bCellX - 1 : 0;
      const xMax = bCellX < 63 ? bCellX + 1 : 63;
      for (let cz = zMin; cz <= zMax; cz++) {
        const rowOff = cz << 6;
        for (let cx = xMin; cx <= xMax; cx++) {
          let oi = this.sepCellHeads[rowOff | cx];
          while (oi !== -1) {
            if (oi !== bi) {
              const ob = this.bots[oi];
              const sdx = bot.position.x - ob.position.x;
              const sdz = bot.position.z - ob.position.z;
              const dSq = sdx * sdx + sdz * sdz;
              if (dSq < minSepSq) {
                const d = Math.sqrt(dSq);
                const push = (minSep - d) * pushScale;
                if (d > 0.001) {
                  sepX += (sdx / d) * push;
                  sepZ += (sdz / d) * push;
                } else {
                  const ang = (bi * 2.39996) % (Math.PI * 2);
                  sepX += Math.cos(ang) * push;
                  sepZ += Math.sin(ang) * push;
                }
              }
            }
            oi = this.sepBotNext[oi];
          }
        }
      }

      const prevX = bot.position.x;
      const prevZ = bot.position.z;
      const wantsMove = this.tmpMove.lengthSquared() > 0.01;
      let candX = bot.position.x + sepX;
      let candZ = bot.position.z + sepZ;
      if (wantsMove) {
        this.tmpMove.normalize();
        candX += this.tmpMove.x * moveSpeed * infDt;
        candZ += this.tmpMove.z * moveSpeed * infDt;
      }
      candX = Math.max(-MAP_HALF + 16, Math.min(MAP_HALF - 16, candX));
      candZ = Math.max(-MAP_HALF + 16, Math.min(MAP_HALF - 16, candZ));

      const res = this.destruction.resolveCircleCollisions(
        candX,
        bot.position.y,
        candZ,
        bot.isCrouching ? 1.3 : 1.8,
        0.54,
        this.tmpBotCol,
        false,
        true
      );
      bot.position.x = Math.max(-MAP_HALF + 16, Math.min(MAP_HALF - 16, res.x));
      bot.position.z = Math.max(-MAP_HALF + 16, Math.min(MAP_HALF - 16, res.z));

      if (res.hit && wantsMove) {
        bot.wallHitFrames++;
        bot.hasCachedSteer = false;
        if (inCombat) {
          // Bounce strafe away from wall immediately
          bot.strafeDir *= -1;
          bot.strafeTimer = 1.1 + Math.random() * 0.9;
        } else {
          // Commit to tangent wall-sliding direction along surface normal so bot rounds the building cleanly!
          const tx1 = -res.normalZ;
          const tz1 = res.normalX;
          const toGoalX = this.tmpNav.x - bot.position.x;
          const toGoalZ = this.tmpNav.z - bot.position.z;
          const dot1 = tx1 * toGoalX + tz1 * toGoalZ;
          const sign = bot.avoidTimer > 0.1 ? bot.avoidSide : dot1 >= 0 ? 1 : -1;
          bot.avoidSide = sign;
          bot.avoidTimer = 0.85;
          bot.smoothDirX = tx1 * sign;
          bot.smoothDirZ = tz1 * sign;
        }
      } else {
        bot.wallHitFrames = Math.max(0, bot.wallHitFrames - 2);
      }

      const stepMoved = Math.hypot(bot.position.x - prevX, bot.position.z - prevZ);
      if (stepMoved > 0.005) {
        bot.stridePhase = (bot.stridePhase + stepMoved * 2.2) % (Math.PI * 2);
      }

      // Progress-based stuck detector (0.65s cadence): immediately generates a validated open lateral detour if blocked!
      if (!inCombat || !bot.isCrouching) {
        bot.stuckCheckTimer += infDt;
        if (bot.stuckCheckTimer >= 0.65) {
          const disp = Math.hypot(bot.position.x - bot.lastProgressPos.x, bot.position.z - bot.lastProgressPos.z);
          bot.lastProgressPos.copyFrom(bot.position);
          bot.stuckCheckTimer = 0;
          if (!inCombat && disp < 0.72) {
            bot.stuckCount++;
            bot.avoidSide *= -1;
            bot.avoidTimer = 1.25;
            if (bot.stuckCount >= 2) {
              this.pickNextObjective(bot);
            } else {
              this.pickLateralDetour(bot);
            }
          } else {
            bot.stuckCount = 0;
          }
        }
      }

      // Context-aware floor height & river swimming buoyancy (zero-GC getWalkableHeightToRef!)
      const walkSurf = this.terrain.getWalkableHeightToRef(bot.position.x, bot.position.y, bot.position.z, this.tmpWalkSurf);
      const waterDepth = walkSurf.onBridge ? 0 : Math.max(0, this.terrain.waterLevel - walkSurf.y);
      if (waterDepth > 0.95 && !walkSurf.onBridge) {
        const targetSwimY = this.terrain.waterLevel - 1.12;
        bot.position.y += (targetSwimY - bot.position.y) * Math.min(1, infDt * 8);
        bot.isCrouching = false;
      } else {
        bot.position.y = walkSurf.y;
      }
      bot.root.position.copyFrom(bot.position);
      bot.root.rotation.y = bot.yaw;
      const targetScaleY = bot.isCrouching ? 0.78 : 1.0;
      bot.root.scaling.y += (targetScaleY - bot.root.scaling.y) * Math.min(1, infDt * 10);
    }
  }

  private tmpWalkSurf = { y: 0, onBridge: false };
  private tmpBotCol = { x: 0, z: 0, hit: false, normalX: 0, normalZ: 0 };
  private static readonly STEER_ANGLES: readonly number[] = [-0.52, 0.52, -0.96, 0.96, -1.42, 1.42, -1.96, 1.96];

  /**
   * Zero-GC 5-Whisker + 8-Angle Context Steering for Infantry Navigation:
   * - Detects concrete walls, bunkers, containers, barriers, boulders & trees up to 4.8m ahead!
   * - Commits to a consistent bypass side (`bot.avoidSide`) with hysteresis so bots glide around buildings instead of running into walls!
   */
  private computeInfantryAvoidanceSteer(bot: BotAgent, target: Vector3, onBridge: boolean, out: Vector3): void {
    const ndx = target.x - bot.position.x;
    const ndz = target.z - bot.position.z;
    const nlen = Math.hypot(ndx, ndz);
    if (nlen < 0.01) {
      out.set(0, 0, 0);
      return;
    }
    const desX = ndx / nlen;
    const desZ = ndz / nlen;
    const baseYaw = Math.atan2(desX, desZ);

    // On narrow elevated bridge decks, run cleanly down the roadway without veering into parapets
    if (onBridge) {
      out.set(desX, 0, desZ);
      return;
    }

    const bx = bot.position.x;
    const by = bot.position.y;
    const bz = bot.position.z;
    const probeLen = Math.min(4.8, Math.max(2.2, nlen));
    const py = by + 0.95;

    this.tmpProbeStart.set(bx, py, bz);
    this.tmpProbeEnd.set(bx + desX * probeLen, py, bz + desZ * probeLen);
    const tCenter = this.destruction.raycastColliders(this.tmpProbeStart, this.tmpProbeEnd, true, false);
    const stepClear = this.destruction.isCircleClear(bx + desX * 1.15, by, bz + desZ * 1.15, 1.8, 0.58, true);

    // Flank whiskers (±25°) catch corners & wide pillars before shoulder contact
    const lAng = baseYaw - 0.44;
    const rAng = baseYaw + 0.44;
    const flankLen = Math.min(3.6, probeLen);
    this.tmpProbeEnd.set(bx + Math.sin(lAng) * flankLen, py, bz + Math.cos(lAng) * flankLen);
    const tFlankL = this.destruction.raycastColliders(this.tmpProbeStart, this.tmpProbeEnd, true, false);
    this.tmpProbeEnd.set(bx + Math.sin(rAng) * flankLen, py, bz + Math.cos(rAng) * flankLen);
    const tFlankR = this.destruction.raycastColliders(this.tmpProbeStart, this.tmpProbeEnd, true, false);

    const centerClear = (tCenter < 0 || tCenter > 0.85) && stepClear;
    if (centerClear && (tFlankL < 0 || tFlankL > 0.62) && (tFlankR < 0 || tFlankR > 0.62)) {
      if (bot.avoidTimer > 0.15) {
        // Gentle blend while finishing a corner wrap so we don't immediately clip the corner edge
        const sideYaw = baseYaw + bot.avoidSide * 0.28;
        out.set(Math.sin(sideYaw), 0, Math.cos(sideYaw));
      } else {
        out.set(desX, 0, desZ);
      }
      return;
    }

    // Obstacle ahead! Evaluate 8 candidate bypass rays around the obstruction with side-commitment hysteresis
    const candAngles = AISystem.STEER_ANGLES;
    const evalLen = 5.4;
    let bestScore = -1e9;
    let bestAng = baseYaw + bot.avoidSide * 1.05;
    let bestSide = bot.avoidSide;

    for (let i = 0; i < candAngles.length; i++) {
      const off = candAngles[i];
      const ang = baseYaw + off;
      const cx = Math.sin(ang);
      const cz = Math.cos(ang);
      this.tmpProbeEnd.set(bx + cx * evalLen, py, bz + cz * evalLen);
      const tHit = this.destruction.raycastColliders(this.tmpProbeStart, this.tmpProbeEnd, true, false);
      const clearDist = tHit < 0 ? 1.0 : tHit;
      let score = tHit < 0 ? 2.6 : clearDist * 1.45;
      score += Math.cos(off) * 0.95;

      // Verify immediate physical step clearance along candidate direction
      if (!this.destruction.isCircleClear(bx + cx * 1.35, by, bz + cz * 1.35, 1.8, 0.58, true)) {
        score -= 2.2;
      }

      // Avoid veering off dry shoreline into deep water
      const sampleG = this.terrain.getGroundHeightOnly(bx + cx * 3.5, bz + cz * 3.5);
      if (sampleG < this.terrain.waterLevel - 0.8) {
        score -= 1.35;
      }

      // Side-commitment hysteresis prevents left-right dithering on wide bunkers/walls
      const side = off >= 0 ? 1 : -1;
      if (side === bot.avoidSide) {
        score += bot.avoidTimer > 0 ? 0.65 : 0.25;
      }

      if (score > bestScore) {
        bestScore = score;
        bestAng = ang;
        bestSide = side;
      }
    }

    bot.avoidSide = bestSide;
    bot.avoidTimer = 0.85;
    out.set(Math.sin(bestAng), 0, Math.cos(bestAng));
  }

  /** Generates a validated obstacle-free lateral bypass detour point when a bot's direct route is blocked. */
  private pickLateralDetour(bot: BotAgent): void {
    const baseYaw = Math.atan2(bot.waypoint.x - bot.position.x, bot.waypoint.z - bot.position.z);
    const tryOffsets = [
      bot.avoidSide * 1.35,
      bot.avoidSide * 0.95,
      -bot.avoidSide * 1.35,
      bot.avoidSide * 2.1,
      Math.PI,
    ];
    for (let i = 0; i < tryOffsets.length; i++) {
      const ang = baseYaw + tryOffsets[i];
      for (const dist of [12, 18, 8]) {
        const tx = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, bot.position.x + Math.sin(ang) * dist));
        const tz = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, bot.position.z + Math.cos(ang) * dist));
        const gy = this.terrain.getGroundHeightOnly(tx, tz);
        if (gy > 2.2 && this.destruction.isCircleClear(tx, gy, tz, 1.85, 0.95, true)) {
          bot.detourPos.set(tx, gy, tz);
          bot.detourTimer = 2.6;
          return;
        }
      }
    }
    const fallback = this.pickDryPointNear(bot.position.x, bot.position.z, 10, 22, bot.avoidSide);
    bot.detourPos.copyFrom(fallback);
    bot.detourTimer = 2.4;
  }

  /** Diagnostic AI wall-avoidance & navigation health audit for automated verification. */
  public getNavAudit(): {
    totalAliveInfantry: number;
    wallGrindingInfantry: number;
    stuckInfantry: number;
    insideColliderInfantry: number;
    samples: {
      id: string;
      pos: [number, number, number];
      wallHitFrames: number;
      stuckCount: number;
      detourActive: boolean;
      clearAtPos: boolean;
    }[];
  } {
    let totalAliveInfantry = 0;
    let wallGrindingInfantry = 0;
    let stuckInfantry = 0;
    let insideColliderInfantry = 0;
    const samples: {
      id: string;
      pos: [number, number, number];
      wallHitFrames: number;
      stuckCount: number;
      detourActive: boolean;
      clearAtPos: boolean;
    }[] = [];

    for (let i = 0; i < this.bots.length; i++) {
      const b = this.bots[i];
      if (!b.alive || b.vehicle) continue;
      totalAliveInfantry++;
      const clear = this.destruction.isCircleClear(b.position.x, b.position.y, b.position.z, 1.75, 0.42, true);
      if (!clear) insideColliderInfantry++;
      if (b.wallHitFrames >= 12) wallGrindingInfantry++;
      if (b.stuckCount >= 2) stuckInfantry++;
      if (samples.length < 10 || b.wallHitFrames >= 8 || !clear) {
        samples.push({
          id: b.id,
          pos: [Number(b.position.x.toFixed(1)), Number(b.position.y.toFixed(1)), Number(b.position.z.toFixed(1))],
          wallHitFrames: b.wallHitFrames,
          stuckCount: b.stuckCount,
          detourActive: b.detourTimer > 0,
          clearAtPos: clear,
        });
      }
    }

    return {
      totalAliveInfantry,
      wallGrindingInfantry,
      stuckInfantry,
      insideColliderInfantry,
      samples,
    };
  }

  /** Zero-GC scalar terrain & exact OBB occlusion check (zero per-call array allocations!) */
  private hasLineOfSight(from: Vector3, to: Vector3): boolean {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;

    // 1. Sample 4 intermediate points along the segment against terrain hills
    for (let s = 1; s <= 4; s++) {
      const t = s * 0.2;
      if (this.terrain.getGroundHeightOnly(from.x + dx * t, from.z + dz * t) > from.y + dy * t + 0.3) {
        return false;
      }
    }

    // 2. Exact OBB raycast against all active building/wall/parapet/barrier colliders
    return this.destruction.raycastColliders(from, to) < 0;
  }

  private isNavalPathClear(
    v: VehicleInstance,
    yawProbe: number,
    probeLen: number,
    minDraft: number,
    waterlineY: number
  ): boolean {
    const sinP = Math.sin(yawProbe);
    const cosP = Math.cos(yawProbe);
    const px = v.position.x + sinP * probeLen;
    const pz = v.position.z + cosP * probeLen;
    if (!this.terrain.isNavigableWater(px, pz, minDraft)) return false;
    const midX = v.position.x + sinP * (probeLen * 0.55);
    const midZ = v.position.z + cosP * (probeLen * 0.55);
    if (!this.destruction.isOBBClear(midX, waterlineY, midZ, v.height, v.halfWidth + 2.4, v.halfLength * 0.68, yawProbe, true)) {
      return false;
    }
    return this.destruction.isOBBClear(px, waterlineY, pz, v.height, v.halfWidth + 2.4, v.halfLength * 0.68, yawProbe, true);
  }
}
