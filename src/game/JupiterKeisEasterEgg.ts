import {
  Color3,
  DynamicTexture,
  FresnelParameters,
  getCanvas2DContext,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  PointLight,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from './babylon';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import {
  JUPITER_THRESHOLDS,
  JupiterPhase,
  stepJupiterEncounterPhase,
  ZeroGChamberBounds,
} from './CombatInvariants';
import { Team } from './Config';
import { VFXSystem } from './VFXSystem';
import { CompoundHitboxPart, HitTargetVehicle, WeaponBallistics } from './WeaponBallistics';

export type { JupiterPhase };

export interface JupiterHudSnapshot {
  visible: boolean;
  phase: JupiterPhase;
  approachPct: number;
  distanceKm: number;
  transmission: string;
  keisAlive: number;
  keisDefeated: number;
  bossName: string;
  bossHp: number;
  bossMaxHp: number;
  glitchIntensity: number;
  inShipInterior: boolean;
  fadeAlpha: number;
  usingRealKeiModel: boolean;
}

interface KeiEntity {
  id: string;
  name: string;
  isBoss: boolean;
  alive: boolean;
  hp: number;
  maxHp: number;
  radius: number;
  height: number;
  position: Vector3;
  velocity: Vector3;
  forward: Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  orbitAngle: number;
  orbitRadius: number;
  orbitHeightOffset: number;
  orbitSpeed: number;
  fireCooldown: number;
  chargeCooldown: number;
  chantCooldown: number;
  jingleCooldown: number;
  summonedEscorts: boolean;
  root: TransformNode;
  parts: CompoundHitboxPart[];
  hitTarget: HitTargetVehicle;
}

const SWARM_TRANSMISSIONS = [
  'RECOVERED AUDIO [2011-07-23]: "WE WEREN\'T ALONE OUT THERE..."',
  'COMMS INTERCEPT [M. ALGO]: "KEIS! KEIS! KEIS! O ALGO..."',
  'ODYSSEY 9 HULL BREACH: HOSTILE JOVIAN ENTITIES INSIDE ZERO-G BAY',
  'TELEMETRY CORRUPTED: "I DON\'T... I DON\'T REMEMBER. HELLO? HELLO?"',
  'MISSION ARCHIVE: "THEY LOOK LIKE KEYS — CLEAR THE CABIN! [B] ESCAPE POD"',
];

/** World-space anchor of the *Odyssey 9* (Jupiter 2011) zero-G research spacecraft bay. */
export const ODYSSEY_SHIP_ORIGIN = Object.freeze({ x: 0, y: 4200, z: 0 });
export const ODYSSEY_SHIP_SPAWN = Object.freeze({ x: 0, y: 4199.5, z: -15.5 });
export const ODYSSEY_SHIP_BOUNDS: Readonly<ZeroGChamberBounds> = Object.freeze({
  minX: -14.2,
  maxX: 14.2,
  minY: 4194.2,
  maxY: 4205.8,
  minZ: -19.8,
  maxZ: 24.8,
});

/**
 * Secret Deep-Space Easter Egg: **The Jupiter 2011 Incident — Odyssey 9 & The Keis**.
 *
 * - Completely dormant (0 draw calls, 0 lights, 0 CPU cost) below `y = 920m`.
 * - Climbing into deep space reveals **Jupiter as a GIANT looming shadow across the upper sky dome**
 *   with brooding dark storm bands, a faint glowing Great Red Spot, and a razor-sharp backlit
 *   eclipse-crescent atmospheric rim (never a small floating ball!).
 * - Reaching high Jovian orbit triggers a cinematic **blackout fade** and spawns the player in an
 *   **EVA Space Suit** inside the ***Odyssey 9* Zero-G Spacecraft** (full 6-DOF zero-G movement,
 *   unrestricted 360° camera with ZERO pitch lock) staring through the colossal forward observation
 *   viewport directly into Jupiter's looming shadow!
 * - Unleashes waves of real 3D Sketchfab **`kei_key.glb`** house-key Keis with authentic 2011
 *   analog-radio voice chants & key-ring jingles, culminating in **THE PRIME KEI** boss fight.
 */
export class JupiterKeisEasterEgg {
  private root: TransformNode;
  private visualsBuilt = false;
  private shipBuilt = false;
  private keiAssetRequested = false;
  private usingRealKeiModel = false;

  private jupiterNode!: TransformNode;
  private jupiterMesh!: Mesh;
  private jupiterHaloMesh!: Mesh;
  private jupiterRingMesh!: Mesh;
  private europaMesh!: Mesh;

  private shipNode!: TransformNode;
  private shipLightFront!: PointLight;
  private shipLightMid!: PointLight;
  private shipLightRed!: PointLight;

  private keiMetalMat!: PBRMaterial;
  private keiBossMat!: PBRMaterial;
  private keiFaceMat!: StandardMaterial;
  private keiBossFaceMat!: StandardMaterial;

  private keis: KeiEntity[] = [];
  private activeTargets: HitTargetVehicle[] = [];
  private keiSeq = 0;

  private phase: JupiterPhase = 'dormant';
  private approach = 0;
  private waveNumber = 0;
  private keisDefeated = 0;
  private activeEnemyTeam: Team = 'RU';
  private currentTransmission = '';
  private transmissionTimer = 0;
  private droneTimer = 0;
  private victoryCooldown = 0;
  private glitchIntensity = 0;
  private elapsed = 0;
  private approachDirX = 0;
  private approachDirZ = 1;

  // Odyssey 9 blackout transition & zero-G interior state
  private inShipInterior = false;
  private fadeAlpha = 0;
  private transitionMode: 'none' | 'fade_to_ship' | 'fade_in_ship' | 'fade_to_earth' | 'fade_in_earth' = 'none';
  private returnEarthPos = new Vector3(0, 260, 0);

  private onKeiKilledCb?: (
    keiName: string,
    isBoss: boolean,
    attackerId: string,
    weaponName: string,
    scoreBonus: number
  ) => void;
  private onKeiDamagedCb?: (keiName: string, dmg: number, isBoss: boolean, attackerId: string) => void;
  private onEnterShipCb?: (spawnPos: Vector3, bounds: ZeroGChamberBounds) => void;
  private onExitShipCb?: (returnPos: Vector3) => void;

  private tmpToPlayer = new Vector3();
  private tmpFireOrigin = new Vector3();
  private tmpFireDir = new Vector3();

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private ballistics: WeaponBallistics,
    private vfx: VFXSystem,
    private audio: AudioManager
  ) {
    this.root = new TransformNode('jupiter_easter_egg_root', this.scene);
  }

  public setCallbacks(
    onKilled: (keiName: string, isBoss: boolean, attackerId: string, weaponName: string, scoreBonus: number) => void,
    onDamaged: (keiName: string, dmg: number, isBoss: boolean, attackerId: string) => void,
    onEnterShip?: (spawnPos: Vector3, bounds: ZeroGChamberBounds) => void,
    onExitShip?: (returnPos: Vector3) => void
  ): void {
    this.onKeiKilledCb = onKilled;
    this.onKeiDamagedCb = onDamaged;
    this.onEnterShipCb = onEnterShip;
    this.onExitShipCb = onExitShip;
  }

  /** Lazily requests `kei_key.glb` & authentic Jupiter 2011 audio clips on space entry. */
  public async ensureKeiAssetLoaded(): Promise<boolean> {
    this.audio.preloadJupiterAudio();
    this.keiAssetRequested = true;
    return this.assets.loadOptionalModel('kei_key', './models/kei_key.glb');
  }

  public isInShipInterior(): boolean {
    return this.inShipInterior;
  }

  public getFadeAlpha(): number {
    return this.fadeAlpha;
  }

  public getShipBounds(): ZeroGChamberBounds {
    return ODYSSEY_SHIP_BOUNDS;
  }

  /** Lazily constructs Jupiter's giant shadowed sky-dome presence & Keis shared materials. */
  private ensureVisualsBuilt(): void {
    if (this.visualsBuilt) return;
    this.visualsBuilt = true;

    this.jupiterNode = new TransformNode('jupiter_planet_node', this.scene);
    this.jupiterNode.parent = this.root;

    const jupTex = this.createJupiterShadowTexture();
    const jupMat = new StandardMaterial('jupiter_surface_mat', this.scene);
    jupMat.diffuseTexture = jupTex;
    jupMat.emissiveTexture = jupTex;
    // Deep ominous shadowed disc so Jupiter looms as a GIANT shadow in the sky rather than a bright toy ball!
    jupMat.emissiveColor = new Color3(0.92, 0.84, 0.78);
    jupMat.diffuseColor = new Color3(0.10, 0.08, 0.07);
    jupMat.specularColor = Color3.Black();
    jupMat.backFaceCulling = true;
    jupMat.fogEnabled = false;
    jupMat.disableLighting = true;

    this.jupiterMesh = MeshBuilder.CreateSphere(
      'jupiter_planet_sphere',
      { diameter: 2, segments: 32 },
      this.scene
    );
    this.jupiterMesh.material = jupMat;
    this.jupiterMesh.parent = this.jupiterNode;
    this.jupiterMesh.isPickable = false;
    this.jupiterMesh.alwaysSelectAsActiveMesh = true;

    // Crisp backlit eclipse-crescent Fresnel limb halo outlining the giant Jovian silhouette against deep space!
    const haloMat = new StandardMaterial('jupiter_halo_mat', this.scene);
    haloMat.diffuseColor = Color3.Black();
    haloMat.specularColor = Color3.Black();
    haloMat.emissiveColor = new Color3(1.0, 0.56, 0.24);
    haloMat.alpha = 0.84;
    haloMat.backFaceCulling = true;
    haloMat.disableDepthWrite = true;
    haloMat.fogEnabled = false;
    haloMat.disableLighting = true;
    haloMat.emissiveFresnelParameters = new FresnelParameters();
    haloMat.emissiveFresnelParameters.bias = 0.06;
    haloMat.emissiveFresnelParameters.power = 3.8;
    haloMat.emissiveFresnelParameters.leftColor = new Color3(1.0, 0.66, 0.32);
    haloMat.emissiveFresnelParameters.rightColor = Color3.Black();
    haloMat.opacityFresnelParameters = new FresnelParameters();
    haloMat.opacityFresnelParameters.bias = 0.02;
    haloMat.opacityFresnelParameters.power = 3.4;
    haloMat.opacityFresnelParameters.leftColor = Color3.White();
    haloMat.opacityFresnelParameters.rightColor = Color3.Black();

    this.jupiterHaloMesh = MeshBuilder.CreateSphere(
      'jupiter_halo_sphere',
      { diameter: 2.08, segments: 26 },
      this.scene
    );
    this.jupiterHaloMesh.material = haloMat;
    this.jupiterHaloMesh.parent = this.jupiterNode;
    this.jupiterHaloMesh.isPickable = false;
    this.jupiterHaloMesh.alwaysSelectAsActiveMesh = true;

    const ringMat = new StandardMaterial('jupiter_ring_mat', this.scene);
    ringMat.diffuseColor = Color3.Black();
    ringMat.specularColor = Color3.Black();
    ringMat.emissiveColor = new Color3(0.55, 0.36, 0.20);
    ringMat.alpha = 0.14;
    ringMat.backFaceCulling = false;
    ringMat.disableDepthWrite = true;
    ringMat.fogEnabled = false;
    ringMat.disableLighting = true;

    this.jupiterRingMesh = MeshBuilder.CreateTorus(
      'jupiter_gossamer_ring',
      { diameter: 2.85, thickness: 0.09, tessellation: 44 },
      this.scene
    );
    this.jupiterRingMesh.scaling.set(1, 0.025, 1);
    this.jupiterRingMesh.rotation.set(0.24, 0.12, -0.18);
    this.jupiterRingMesh.material = ringMat;
    this.jupiterRingMesh.parent = this.jupiterNode;
    this.jupiterRingMesh.isPickable = false;
    this.jupiterRingMesh.alwaysSelectAsActiveMesh = true;

    const europaMat = new StandardMaterial('jupiter_europa_mat', this.scene);
    europaMat.diffuseColor = new Color3(0.45, 0.42, 0.38);
    europaMat.emissiveColor = new Color3(0.32, 0.28, 0.24);
    europaMat.specularColor = Color3.Black();
    europaMat.fogEnabled = false;
    europaMat.disableLighting = true;
    this.europaMesh = MeshBuilder.CreateSphere(
      'jupiter_europa_moon',
      { diameter: 0.14, segments: 12 },
      this.scene
    );
    this.europaMesh.material = europaMat;
    this.europaMesh.parent = this.jupiterNode;
    this.europaMesh.isPickable = false;
    this.europaMesh.alwaysSelectAsActiveMesh = true;

    this.keiMetalMat = new PBRMaterial('kei_metal_mat', this.scene);
    this.keiMetalMat.albedoColor = new Color3(0.84, 0.66, 0.30);
    this.keiMetalMat.emissiveColor = new Color3(0.32, 0.19, 0.05);
    this.keiMetalMat.metallic = 0.88;
    this.keiMetalMat.roughness = 0.28;
    this.keiMetalMat.fogEnabled = false;

    this.keiBossMat = new PBRMaterial('kei_boss_mat', this.scene);
    this.keiBossMat.albedoColor = new Color3(0.96, 0.72, 0.22);
    this.keiBossMat.emissiveColor = new Color3(0.62, 0.22, 0.06);
    this.keiBossMat.metallic = 0.92;
    this.keiBossMat.roughness = 0.22;
    this.keiBossMat.fogEnabled = false;

    const swarmerFaceTex = this.createKeiFaceTexture(false);
    this.keiFaceMat = new StandardMaterial('kei_face_mat', this.scene);
    this.keiFaceMat.diffuseTexture = swarmerFaceTex;
    this.keiFaceMat.emissiveTexture = swarmerFaceTex;
    this.keiFaceMat.emissiveColor = new Color3(1.0, 0.92, 0.85);
    this.keiFaceMat.specularColor = Color3.Black();
    this.keiFaceMat.backFaceCulling = false;
    this.keiFaceMat.fogEnabled = false;

    const bossFaceTex = this.createKeiFaceTexture(true);
    this.keiBossFaceMat = new StandardMaterial('kei_boss_face_mat', this.scene);
    this.keiBossFaceMat.diffuseTexture = bossFaceTex;
    this.keiBossFaceMat.emissiveTexture = bossFaceTex;
    this.keiBossFaceMat.emissiveColor = new Color3(1.0, 0.78, 0.62);
    this.keiBossFaceMat.specularColor = Color3.Black();
    this.keiBossFaceMat.backFaceCulling = false;
    this.keiBossFaceMat.fogEnabled = false;

    this.setPlanetVisible(false);
  }

  /** Lazily constructs the *Odyssey 9* Zero-G Research Vessel Interior (merged low-draw-call sci-fi hull!). */
  private ensureShipInteriorBuilt(): void {
    if (this.shipBuilt) return;
    this.shipBuilt = true;

    this.shipNode = new TransformNode('odyssey9_ship_interior', this.scene);
    this.shipNode.parent = this.root;
    this.shipNode.position.set(ODYSSEY_SHIP_ORIGIN.x, ODYSSEY_SHIP_ORIGIN.y, ODYSSEY_SHIP_ORIGIN.z);

    // Materials for Odyssey 9 spacecraft bay (dark gunmetal hull, industrial ribs, amber/red emergency strips)
    const hullMat = new PBRMaterial('odyssey9_hull_mat', this.scene);
    hullMat.albedoColor = new Color3(0.14, 0.16, 0.19);
    hullMat.emissiveColor = new Color3(0.03, 0.035, 0.045);
    hullMat.metallic = 0.62;
    hullMat.roughness = 0.56;
    hullMat.bumpTexture = this.assets.textures?.steelNor ?? null;
    hullMat.fogEnabled = false;
    hullMat.backFaceCulling = false;

    const ribMat = new PBRMaterial('odyssey9_rib_mat', this.scene);
    ribMat.albedoColor = new Color3(0.24, 0.26, 0.30);
    ribMat.emissiveColor = new Color3(0.045, 0.05, 0.06);
    ribMat.metallic = 0.74;
    ribMat.roughness = 0.42;
    ribMat.fogEnabled = false;

    const amberStripMat = new StandardMaterial('odyssey9_amber_strip_mat', this.scene);
    amberStripMat.diffuseColor = Color3.Black();
    amberStripMat.emissiveColor = new Color3(1.0, 0.62, 0.22);
    amberStripMat.disableLighting = true;
    amberStripMat.fogEnabled = false;

    const redStripMat = new StandardMaterial('odyssey9_red_strip_mat', this.scene);
    redStripMat.diffuseColor = Color3.Black();
    redStripMat.emissiveColor = new Color3(0.95, 0.16, 0.12);
    redStripMat.disableLighting = true;
    redStripMat.fogEnabled = false;

    const glassMat = new StandardMaterial('odyssey9_viewport_glass_mat', this.scene);
    glassMat.diffuseColor = new Color3(0.06, 0.10, 0.15);
    glassMat.emissiveColor = new Color3(0.02, 0.035, 0.05);
    glassMat.specularColor = Color3.Black();
    glassMat.disableLighting = true;
    glassMat.alpha = 0.08;
    glassMat.backFaceCulling = false;
    glassMat.disableDepthWrite = true;
    glassMat.fogEnabled = false;

    const hullParts: Mesh[] = [];
    const ribParts: Mesh[] = [];
    const amberParts: Mesh[] = [];
    const redParts: Mesh[] = [];

    const W = 32; // X in [-16, 16]
    const H = 15; // Y in [-7.5, +7.5]
    const L = 50; // Z in [-22, +28]
    const cz = 3;

    // Deck floor, vaulted ceiling, port/starboard walls, aft bulkhead (forward Z=+28 is colossal panoramic viewport!)
    const floor = MeshBuilder.CreateBox('od9_floor', { width: W, height: 0.6, depth: L }, this.scene);
    floor.position.set(0, -H * 0.5 - 0.3, cz);
    hullParts.push(floor);

    const ceiling = MeshBuilder.CreateBox('od9_ceiling', { width: W, height: 0.6, depth: L }, this.scene);
    ceiling.position.set(0, H * 0.5 + 0.3, cz);
    hullParts.push(ceiling);

    const wallL = MeshBuilder.CreateBox('od9_wall_l', { width: 0.6, height: H, depth: L }, this.scene);
    wallL.position.set(-W * 0.5 - 0.3, 0, cz);
    hullParts.push(wallL);

    const wallR = MeshBuilder.CreateBox('od9_wall_r', { width: 0.6, height: H, depth: L }, this.scene);
    wallR.position.set(W * 0.5 + 0.3, 0, cz);
    hullParts.push(wallR);

    const wallAft = MeshBuilder.CreateBox('od9_wall_aft', { width: W + 1.2, height: H + 1.2, depth: 0.8 }, this.scene);
    wallAft.position.set(0, 0, -22.4);
    hullParts.push(wallAft);

    // Heavy structural bulkhead ribs every 8m along the bay + forward panoramic viewport window mullions
    for (let rz = -18; rz <= 26; rz += 8) {
      const ribTop = MeshBuilder.CreateBox(`od9_rib_t_${rz}`, { width: W, height: 0.85, depth: 0.9 }, this.scene);
      ribTop.position.set(0, H * 0.5 - 0.4, rz);
      ribParts.push(ribTop);

      const ribBot = MeshBuilder.CreateBox(`od9_rib_b_${rz}`, { width: W, height: 0.65, depth: 0.9 }, this.scene);
      ribBot.position.set(0, -H * 0.5 + 0.3, rz);
      ribParts.push(ribBot);

      const ribL = MeshBuilder.CreateBox(`od9_rib_l_${rz}`, { width: 0.85, height: H, depth: 0.9 }, this.scene);
      ribL.position.set(-W * 0.5 + 0.4, 0, rz);
      ribParts.push(ribL);

      const ribR = MeshBuilder.CreateBox(`od9_rib_r_${rz}`, { width: 0.85, height: H, depth: 0.9 }, this.scene);
      ribR.position.set(W * 0.5 - 0.4, 0, rz);
      ribParts.push(ribR);
    }

    // Colossal panoramic observation viewport frame at Z = +28 framing Jupiter's looming shadow!
    const vpTop = MeshBuilder.CreateBox('od9_vp_top', { width: W + 1, height: 2.2, depth: 1.2 }, this.scene);
    vpTop.position.set(0, H * 0.5 - 1.1, 27.8);
    ribParts.push(vpTop);
    const vpBot = MeshBuilder.CreateBox('od9_vp_bot', { width: W + 1, height: 2.2, depth: 1.2 }, this.scene);
    vpBot.position.set(0, -H * 0.5 + 1.1, 27.8);
    ribParts.push(vpBot);
    for (const sx of [-15.2, -7.8, 7.8, 15.2]) {
      const mullion = MeshBuilder.CreateBox(`od9_vp_m_${sx}`, { width: 0.52, height: H - 2, depth: 0.72 }, this.scene);
      mullion.position.set(sx, 0, 27.7);
      ribParts.push(mullion);
    }

    // Zero-G grab rails along port & starboard walls + central tethered cargo crates & breached airlock ring
    for (const side of [-1, 1]) {
      const rail = MeshBuilder.CreateCylinder(
        `od9_rail_${side}`,
        { diameter: 0.14, height: 42, tessellation: 8 },
        this.scene
      );
      rail.rotation.x = Math.PI * 0.5;
      rail.position.set(side * (W * 0.5 - 1.35), -1.8, 2);
      ribParts.push(rail);

      // Glowing amber runway light strip
      const strip = MeshBuilder.CreateBox(`od9_amber_${side}`, { width: 0.18, height: 0.22, depth: 44 }, this.scene);
      strip.position.set(side * (W * 0.5 - 0.55), 2.8, 2);
      amberParts.push(strip);

      // Floor crimson emergency strip
      const rStrip = MeshBuilder.CreateBox(`od9_red_${side}`, { width: 0.18, height: 0.14, depth: 44 }, this.scene);
      rStrip.position.set(side * (W * 0.5 - 2.2), -H * 0.5 + 0.12, 2);
      redParts.push(rStrip);
    }

    // Floating zero-G cargo crates & mission console desks (gives awesome spatial depth & scale while floating!)
    const crateSpecs: Array<[number, number, number, number, number, number]> = [
      [-10.2, -3.2, -6.0, 2.2, 1.6, 2.6],
      [10.8, 2.6, -2.5, 2.0, 1.5, 2.2],
      [-9.5, 3.8, 10.5, 1.8, 1.8, 2.4],
      [11.2, -3.6, 13.0, 2.4, 1.5, 2.8],
      [-5.5, -5.6, -12.0, 3.4, 1.2, 1.6],
      [5.5, -5.6, -12.0, 3.4, 1.2, 1.6],
    ];
    for (let ci = 0; ci < crateSpecs.length; ci++) {
      const [cx, cy, czz, cw, ch, cd] = crateSpecs[ci];
      const crate = MeshBuilder.CreateBox(`od9_crate_${ci}`, { width: cw, height: ch, depth: cd }, this.scene);
      crate.position.set(cx, cy, czz);
      if (ci < 4) crate.rotation.set(0.18 * ci, 0.42 * ci, -0.15 * ci);
      ribParts.push(crate);
    }

    // Breached circular EVA airlock collar on aft wall + warning beacon ring
    const airlockRing = MeshBuilder.CreateTorus(
      'od9_airlock_ring',
      { diameter: 4.8, thickness: 0.52, tessellation: 20 },
      this.scene
    );
    airlockRing.rotation.x = Math.PI * 0.5;
    airlockRing.position.set(0, -1.2, -21.7);
    ribParts.push(airlockRing);

    const redBeacon = MeshBuilder.CreateTorus(
      'od9_airlock_beacon',
      { diameter: 5.4, thickness: 0.14, tessellation: 20 },
      this.scene
    );
    redBeacon.rotation.x = Math.PI * 0.5;
    redBeacon.position.set(0, -1.2, -21.55);
    redParts.push(redBeacon);

    const mergeGroup = (parts: Mesh[], name: string, mat: PBRMaterial | StandardMaterial): void => {
      const merged = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
      if (merged) {
        merged.name = name;
        merged.material = mat;
        merged.parent = this.shipNode;
        merged.isPickable = false;
        merged.alwaysSelectAsActiveMesh = true;
      }
    };

    mergeGroup(hullParts, 'odyssey9_hull_merged', hullMat);
    mergeGroup(ribParts, 'odyssey9_ribs_merged', ribMat);
    mergeGroup(amberParts, 'odyssey9_amber_merged', amberStripMat);
    mergeGroup(redParts, 'odyssey9_red_merged', redStripMat);

    // Subtle panoramic viewport glass pane
    const glass = MeshBuilder.CreatePlane('odyssey9_viewport_glass', { width: W - 1, height: H - 2.2 }, this.scene);
    glass.position.set(0, 0, 27.9);
    glass.material = glassMat;
    glass.parent = this.shipNode;
    glass.isPickable = false;
    glass.alwaysSelectAsActiveMesh = true;

    // Backlit mission log sign above the aft airlock
    const signTex = new DynamicTexture('odyssey9_sign_tex', { width: 512, height: 128 }, this.scene, true);
    const sctx = getCanvas2DContext(signTex);
    sctx.fillStyle = '#0a0d12';
    sctx.fillRect(0, 0, 512, 128);
    sctx.strokeStyle = '#ff6b2b';
    sctx.lineWidth = 4;
    sctx.strokeRect(6, 6, 500, 116);
    sctx.fillStyle = '#ff9a3c';
    sctx.font = 'bold 34px monospace';
    sctx.textAlign = 'center';
    sctx.fillText('ODYSSEY 9 // JUPITER ORBIT', 256, 56);
    sctx.fillStyle = '#ff3838';
    sctx.font = 'bold 24px monospace';
    sctx.fillText('2011-07-23  •  ZERO-G BREACH ALERT', 256, 98);
    signTex.update(false);
    const signMat = new StandardMaterial('odyssey9_sign_mat', this.scene);
    signMat.diffuseTexture = signTex;
    signMat.emissiveTexture = signTex;
    signMat.disableLighting = true;
    signMat.fogEnabled = false;
    const sign = MeshBuilder.CreatePlane('odyssey9_sign', { width: 9.6, height: 2.4 }, this.scene);
    sign.position.set(0, 4.6, 26.8);
    sign.rotation.y = Math.PI; // Faces inward toward the cabin!
    sign.material = signMat;
    sign.parent = this.shipNode;
    sign.isPickable = false;

    // Dedicated interior lights (disabled whenever player is back on Earth so zero GPU lighting overhead!)
    this.shipLightFront = new PointLight('odyssey9_light_front', new Vector3(0, 4202.5, 20), this.scene);
    this.shipLightFront.diffuse = new Color3(1.0, 0.76, 0.50);
    this.shipLightFront.intensity = 1.65;
    this.shipLightFront.range = 65;

    this.shipLightMid = new PointLight('odyssey9_light_mid', new Vector3(0, 4204.0, -3), this.scene);
    this.shipLightMid.diffuse = new Color3(0.84, 0.88, 1.0);
    this.shipLightMid.intensity = 1.25;
    this.shipLightMid.range = 58;

    this.shipLightRed = new PointLight('odyssey9_light_red', new Vector3(0, 4199.0, -17), this.scene);
    this.shipLightRed.diffuse = new Color3(1.0, 0.24, 0.16);
    this.shipLightRed.intensity = 0.95;
    this.shipLightRed.range = 34;

    this.setShipInteriorVisible(false);
  }

  private setPlanetVisible(visible: boolean): void {
    if (!visible && !this.visualsBuilt) return;
    if (visible) this.ensureVisualsBuilt();
    // Jupiter renders purely inside the celestial sky dome shader (never as a floating 3D ball!)
    this.jupiterMesh.setEnabled(false);
    this.jupiterHaloMesh.setEnabled(false);
    this.jupiterRingMesh.setEnabled(false);
    this.europaMesh.setEnabled(false);
  }

  private setShipInteriorVisible(visible: boolean): void {
    if (!visible && !this.shipBuilt) return;
    if (visible) this.ensureShipInteriorBuilt();
    this.shipNode.setEnabled(visible);
    this.shipLightFront.setEnabled(visible);
    this.shipLightMid.setEnabled(visible);
    this.shipLightRed.setEnabled(visible);
  }

  /** Paints Jupiter as a brooding, shadowed dark Jovian giant with faintly glowing ember bands & Great Red Spot. */
  private createJupiterShadowTexture(): DynamicTexture {
    const tex = new DynamicTexture('jupiter_surface_tex', { width: 512, height: 256 }, this.scene, true);
    const ctx = getCanvas2DContext(tex);

    // Deep nightside shadow gradient — reads unmistakably as a GIANT looming dark planetary shadow in the sky!
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#070609');
    grad.addColorStop(0.14, '#181210');
    grad.addColorStop(0.26, '#2b1e17');
    grad.addColorStop(0.38, '#1b0f0c');
    grad.addColorStop(0.49, '#33241c');
    grad.addColorStop(0.58, '#26120c');
    grad.addColorStop(0.70, '#2a1d16');
    grad.addColorStop(0.82, '#170f0c');
    grad.addColorStop(0.92, '#1c1512');
    grad.addColorStop(1.0, '#060508');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    // Subtle brooding atmospheric storm belts visible inside the shadow
    const bands: Array<{ y: number; h: number; color: string; amp: number; freq: number; phase: number }> = [
      { y: 34, h: 11, color: 'rgba(68, 42, 28, 0.52)', amp: 3.5, freq: 0.04, phase: 0.3 },
      { y: 66, h: 16, color: 'rgba(116, 86, 62, 0.44)', amp: 4.0, freq: 0.032, phase: 1.4 },
      { y: 92, h: 20, color: 'rgba(92, 34, 18, 0.62)', amp: 5.5, freq: 0.05, phase: 2.2 },
      { y: 122, h: 14, color: 'rgba(110, 82, 58, 0.42)', amp: 3.0, freq: 0.044, phase: 0.8 },
      { y: 148, h: 22, color: 'rgba(104, 42, 22, 0.64)', amp: 6.0, freq: 0.036, phase: 3.1 },
      { y: 178, h: 14, color: 'rgba(90, 68, 52, 0.40)', amp: 4.0, freq: 0.048, phase: 1.9 },
      { y: 204, h: 15, color: 'rgba(54, 28, 18, 0.56)', amp: 3.2, freq: 0.038, phase: 4.2 },
    ];
    for (const b of bands) {
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.moveTo(0, b.y);
      for (let x = 0; x <= 512; x += 8) {
        const wave = Math.sin(x * b.freq + b.phase) * b.amp + Math.cos(x * b.freq * 2.1 - b.phase) * (b.amp * 0.45);
        ctx.lineTo(x, b.y + wave);
      }
      for (let x = 512; x >= 0; x -= 8) {
        const wave = Math.sin(x * b.freq + b.phase + 0.6) * b.amp;
        ctx.lineTo(x, b.y + b.h + wave);
      }
      ctx.closePath();
      ctx.fill();
    }

    // Dim swirling cloud eddies
    for (let i = 0; i < 65; i++) {
      const ex = (i * 79) % 512;
      const ey = 26 + ((i * 53) % 204);
      const ew = 18 + (i % 5) * 14;
      const eh = 2 + (i % 3) * 1.6;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(165, 118, 84, 0.16)' : 'rgba(14, 8, 6, 0.42)';
      ctx.beginPath();
      ctx.ellipse(ex, ey, ew, eh, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Menacing dull-ember Great Red Spot peering out from the shadow!
    const grsX = 278;
    const grsY = 158;
    const grsGrad = ctx.createRadialGradient(grsX - 4, grsY - 2, 4, grsX, grsY, 36);
    grsGrad.addColorStop(0.0, 'rgba(196, 76, 36, 0.78)');
    grsGrad.addColorStop(0.40, 'rgba(132, 34, 18, 0.68)');
    grsGrad.addColorStop(0.75, 'rgba(72, 18, 10, 0.45)');
    grsGrad.addColorStop(1.0, 'rgba(32, 12, 8, 0)');
    ctx.fillStyle = grsGrad;
    ctx.beginPath();
    ctx.ellipse(grsX, grsY, 36, 21, -0.06, 0, Math.PI * 2);
    ctx.fill();

    // Heavy eclipse shadow sweep across lower hemisphere for dramatic looming depth
    const shadowGrad = ctx.createLinearGradient(0, 0, 512, 256);
    shadowGrad.addColorStop(0.0, 'rgba(0, 0, 0, 0.68)');
    shadowGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0.35)');
    shadowGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.74)');
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(0, 0, 512, 256);

    tex.update(false);
    return tex;
  }

  /** Eerie redacted-footage "Keis" circular void face with glowing eyes & gritted teeth! */
  private createKeiFaceTexture(isBoss: boolean): DynamicTexture {
    const tex = new DynamicTexture(
      isBoss ? 'kei_boss_face_tex' : 'kei_face_tex',
      { width: 128, height: 128 },
      this.scene,
      true
    );
    const ctx = getCanvas2DContext(tex);

    ctx.fillStyle = isBoss ? '#120304' : '#090707';
    ctx.fillRect(0, 0, 128, 128);

    const rg = ctx.createRadialGradient(64, 64, 18, 64, 64, 62);
    rg.addColorStop(0, isBoss ? 'rgba(120, 16, 10, 0.35)' : 'rgba(52, 26, 12, 0.28)');
    rg.addColorStop(1, 'rgba(0, 0, 0, 0.95)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, 128, 128);

    const eyeGlow = isBoss ? '#ff2a1a' : '#ff9f1c';
    const eyeCore = isBoss ? '#fff3b0' : '#fff8dc';
    ctx.fillStyle = eyeGlow;
    ctx.beginPath();
    ctx.ellipse(42, 48, 13, isBoss ? 8 : 9, 0.22, 0, Math.PI * 2);
    ctx.ellipse(86, 48, 13, isBoss ? 8 : 9, -0.22, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = eyeCore;
    ctx.beginPath();
    ctx.arc(44, 48, 4.2, 0, Math.PI * 2);
    ctx.arc(84, 48, 4.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#040202';
    ctx.beginPath();
    ctx.ellipse(64, 86, 34, 16, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isBoss ? '#ffd8a8' : '#e6dcc8';
    const teeth = 7;
    for (let i = 0; i < teeth; i++) {
      const tx = 36 + i * 9;
      ctx.beginPath();
      ctx.moveTo(tx, 74);
      ctx.lineTo(tx + 4, 85);
      ctx.lineTo(tx + 8, 74);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(tx + 1, 98);
      ctx.lineTo(tx + 4.5, 87);
      ctx.lineTo(tx + 8, 98);
      ctx.closePath();
      ctx.fill();
    }

    tex.update(false);
    return tex;
  }

  /**
   * Instantiates a real Sketchfab 3D house-key (`kei_key.glb`) with glowing Kei face & optional
   * Prime Kei crown; falls back cleanly to sculpted procedural key only if GLB hasn't loaded yet.
   */
  private buildKeiMesh(id: string, isBoss: boolean): TransformNode {
    this.ensureVisualsBuilt();
    const keiRoot = new TransformNode(`kei_root_${id}`, this.scene);
    keiRoot.parent = this.root;

    const targetH = isBoss ? 5.6 : 2.35;
    const realInst = this.assets.instantiate('kei_key', id, isBoss, false);
    if (realInst) {
      this.usingRealKeiModel = true;
      realInst.root.parent = keiRoot;
      this.assets.normalizeTransform(realInst.root, {
        targetHeight: targetH,
        groundAtZero: false,
      });
      for (let i = 0; i < realInst.meshes.length; i++) {
        const m = realInst.meshes[i];
        m.isPickable = false;
        m.alwaysSelectAsActiveMesh = true;
        if (m.material && m.material instanceof PBRMaterial) {
          m.material.emissiveColor = isBoss
            ? new Color3(0.55, 0.18, 0.05)
            : new Color3(0.24, 0.17, 0.07);
        }
      }

      // Eerie glowing redacted-footage face disc floating in the key bow!
      const faceDisc = MeshBuilder.CreateDisc(
        `${id}_face`,
        { radius: targetH * 0.155, tessellation: 18 },
        this.scene
      );
      faceDisc.position.set(0, targetH * 0.28, targetH * 0.055);
      faceDisc.material = isBoss ? this.keiBossFaceMat : this.keiFaceMat;
      faceDisc.parent = keiRoot;
      faceDisc.isPickable = false;
      faceDisc.alwaysSelectAsActiveMesh = true;

      if (isBoss) {
        const crownParts: Mesh[] = [];
        for (let s = -2; s <= 2; s++) {
          const spike = MeshBuilder.CreateCylinder(
            `${id}_crown_${s}`,
            { diameterTop: 0.04, diameterBottom: 0.36, height: 1.05, tessellation: 6 },
            this.scene
          );
          const a = s * 0.34;
          spike.position.set(Math.sin(a) * 1.45, targetH * 0.48 + Math.cos(a) * 0.55, 0);
          spike.rotation.z = -a;
          crownParts.push(spike);
        }
        const mergedCrown = Mesh.MergeMeshes(crownParts, true, true, undefined, false, false);
        if (mergedCrown) {
          mergedCrown.name = `${id}_boss_crown`;
          mergedCrown.material = this.keiBossMat;
          mergedCrown.parent = keiRoot;
          mergedCrown.isPickable = false;
          mergedCrown.alwaysSelectAsActiveMesh = true;
        }
      }
      return keiRoot;
    }

    // Procedural fallback key scaled for Odyssey 9 cabin combat
    const scale = isBoss ? 0.58 : 0.25;
    const metalParts: Mesh[] = [];
    const bow = MeshBuilder.CreateTorus(
      `${id}_bow`,
      { diameter: 4.8 * scale, thickness: 0.92 * scale, tessellation: 18 },
      this.scene
    );
    bow.rotation.x = Math.PI * 0.5;
    bow.position.y = 3.2 * scale;
    metalParts.push(bow);

    if (isBoss) {
      for (let s = -2; s <= 2; s++) {
        const spike = MeshBuilder.CreateCylinder(
          `${id}_crown_${s}`,
          { diameterTop: 0.05 * scale, diameterBottom: 0.72 * scale, height: 1.9 * scale, tessellation: 6 },
          this.scene
        );
        const a = s * 0.36;
        spike.position.set(Math.sin(a) * 3.1 * scale, 3.2 * scale + Math.cos(a) * 3.1 * scale, 0);
        spike.rotation.z = -a;
        metalParts.push(spike);
      }
    }

    const collar = MeshBuilder.CreateCylinder(
      `${id}_collar`,
      { diameter: 1.55 * scale, height: 0.75 * scale, tessellation: 10 },
      this.scene
    );
    collar.position.y = 0.65 * scale;
    metalParts.push(collar);

    const shaft = MeshBuilder.CreateBox(
      `${id}_shaft`,
      { width: 1.15 * scale, height: 6.4 * scale, depth: 0.48 * scale },
      this.scene
    );
    shaft.position.y = -2.65 * scale;
    metalParts.push(shaft);

    const toothSpecs = [
      { y: -1.1, w: 1.35, h: 0.75 },
      { y: -2.15, w: 0.85, h: 0.65 },
      { y: -3.15, w: 1.75, h: 0.82 },
      { y: -4.25, w: 1.15, h: 0.72 },
      { y: -5.25, w: 1.65, h: 0.88 },
    ];
    for (let ti = 0; ti < toothSpecs.length; ti++) {
      const ts = toothSpecs[ti];
      const tooth = MeshBuilder.CreateBox(
        `${id}_tooth_${ti}`,
        { width: ts.w * scale, height: ts.h * scale, depth: 0.42 * scale },
        this.scene
      );
      tooth.position.set((0.55 + ts.w * 0.5) * scale, ts.y * scale, 0);
      metalParts.push(tooth);
    }

    const mergedMetal = Mesh.MergeMeshes(metalParts, true, true, undefined, false, false);
    if (mergedMetal) {
      mergedMetal.name = `${id}_metal_body`;
      mergedMetal.material = isBoss ? this.keiBossMat : this.keiMetalMat;
      mergedMetal.parent = keiRoot;
      mergedMetal.isPickable = false;
      mergedMetal.alwaysSelectAsActiveMesh = true;
    }

    const faceDisc = MeshBuilder.CreateDisc(
      `${id}_face`,
      { radius: 2.05 * scale, tessellation: 18 },
      this.scene
    );
    faceDisc.position.set(0, 3.2 * scale, 0);
    faceDisc.material = isBoss ? this.keiBossFaceMat : this.keiFaceMat;
    faceDisc.parent = keiRoot;
    faceDisc.isPickable = false;
    faceDisc.alwaysSelectAsActiveMesh = true;

    return keiRoot;
  }

  private spawnKei(
    _anchorPos: Vector3,
    isBoss: boolean,
    orbitIdx: number,
    totalInWave: number
  ): void {
    const id = `kei_${++this.keiSeq}`;
    const maxHp = isBoss ? 1450 : 195;
    const frac = totalInWave > 1 ? orbitIdx / (totalInWave - 1) - 0.5 : 0;
    const spawnX = isBoss ? 0 : frac * 18.0 + (Math.random() - 0.5) * 3.0;
    const spawnY = ODYSSEY_SHIP_ORIGIN.y + (isBoss ? 1.2 : -2.6 + Math.random() * 5.2);
    const spawnZ = isBoss ? 14.5 : 4.5 + Math.random() * 14.5;
    const pos = new Vector3(
      Math.max(ODYSSEY_SHIP_BOUNDS.minX + 2.2, Math.min(ODYSSEY_SHIP_BOUNDS.maxX - 2.2, spawnX)),
      Math.max(ODYSSEY_SHIP_BOUNDS.minY + 1.8, Math.min(ODYSSEY_SHIP_BOUNDS.maxY - 1.8, spawnY)),
      Math.max(ODYSSEY_SHIP_BOUNDS.minZ + 6.0, Math.min(ODYSSEY_SHIP_BOUNDS.maxZ - 2.2, spawnZ))
    );

    const root = this.buildKeiMesh(id, isBoss);
    root.position.copyFrom(pos);

    const hScale = isBoss ? 1.0 : 0.45;
    const parts: CompoundHitboxPart[] = [
      {
        name: 'kei_bow',
        zone: 'cockpit',
        cx: 0,
        cy: 1.45 * hScale,
        cz: 0,
        hx: 1.55 * hScale,
        hy: 1.55 * hScale,
        hz: 1.1 * hScale,
        attach: 'hull',
        dmgMult: 1.45,
        critical: true,
        label: isBoss ? 'PRIME KEI EYE' : 'KEI BOW CRIT',
      },
      {
        name: 'kei_blade',
        zone: 'hull_side',
        cx: 0,
        cy: -1.1 * hScale,
        cz: 0,
        hx: 1.15 * hScale,
        hy: 1.8 * hScale,
        hz: 0.9 * hScale,
        attach: 'hull',
        dmgMult: 1.0,
        label: 'KEI BLADE',
      },
    ];

    const kei: KeiEntity = {
      id,
      name: isBoss ? 'THE PRIME KEI' : `KEI ENTITY #${this.keiSeq}`,
      isBoss,
      alive: true,
      hp: maxHp,
      maxHp,
      radius: isBoss ? 3.2 : 1.45,
      height: isBoss ? 5.8 : 2.55,
      position: pos,
      velocity: new Vector3(),
      forward: new Vector3(0, 0, -1),
      yaw: Math.PI,
      pitch: 0,
      roll: 0,
      orbitAngle: orbitIdx * 1.1 + Math.random() * 0.5,
      orbitRadius: isBoss ? 6.5 : 5.5 + Math.random() * 5.2,
      orbitHeightOffset: isBoss ? 0.5 : -2.6 + Math.random() * 5.2,
      orbitSpeed: (isBoss ? 0.52 : 0.85 + Math.random() * 0.45) * (orbitIdx % 2 === 0 ? 1 : -1),
      fireCooldown: isBoss ? 1.4 : 1.8 + Math.random() * 2.0,
      chargeCooldown: isBoss ? 4.8 : 3.8 + Math.random() * 4.2,
      chantCooldown: 2.2 + Math.random() * 4.5,
      jingleCooldown: 0.9 + Math.random() * 2.4,
      summonedEscorts: false,
      root,
      parts,
      hitTarget: null as unknown as HitTargetVehicle,
    };

    kei.hitTarget = {
      id: kei.id,
      type: 'helicopter',
      team: this.activeEnemyTeam,
      position: kei.position,
      forward: kei.forward,
      yaw: kei.yaw,
      pitch: kei.pitch,
      roll: kei.roll,
      turretYaw: kei.yaw,
      halfWidth: isBoss ? 1.65 : 0.85,
      halfLength: isBoss ? 1.65 : 0.85,
      radius: kei.radius,
      height: kei.height,
      alive: true,
      cmActive: false,
      velocity: kei.velocity,
      parts: kei.parts,
      onHit: (damage, attackerId, weaponName) => {
        if (!kei.alive) return;
        kei.hp -= damage;
        this.onKeiDamagedCb?.(kei.name, damage, kei.isBoss, attackerId);
        if (kei.hp <= 0) {
          kei.alive = false;
          kei.hp = 0;
          kei.hitTarget.alive = false;
          this.keisDefeated++;
          this.vfx.spawnExplosion(kei.position, kei.isBoss ? 2.1 : 0.85, false, kei.isBoss);
          this.audio.playExplosion(0, kei.isBoss ? 1.4 : 0.72);
          this.audio.playKeisChant(kei.isBoss);
          this.audio.playKeisJingle(0);
          const bonus = kei.isBoss ? 2500 : 250;
          this.onKeiKilledCb?.(kei.name, kei.isBoss, attackerId, weaponName, bonus);
          kei.root.dispose();
        }
      },
    };

    this.keis.push(kei);
  }

  private clearAllKeis(): void {
    for (let i = 0; i < this.keis.length; i++) {
      this.keis[i].alive = false;
      this.keis[i].hitTarget.alive = false;
      this.keis[i].root.dispose();
    }
    this.keis.length = 0;
    this.activeTargets.length = 0;
  }

  public reset(): void {
    this.clearAllKeis();
    this.phase = 'dormant';
    this.approach = 0;
    this.waveNumber = 0;
    this.keisDefeated = 0;
    this.currentTransmission = '';
    this.transmissionTimer = 0;
    this.victoryCooldown = 0;
    this.glitchIntensity = 0;
    this.inShipInterior = false;
    this.fadeAlpha = 0;
    this.transitionMode = 'none';
    this.setPlanetVisible(false);
    this.setShipInteriorVisible(false);
  }

  /** Initiates smooth blackout Escape Pod return from *Odyssey 9* back to Earth airspace (`[B]`). */
  public requestExitShip(): void {
    if (!this.inShipInterior || this.transitionMode === 'fade_to_earth') return;
    this.transitionMode = 'fade_to_earth';
    this.currentTransmission = 'ESCAPE POD EJECTING — RETURNING TO EARTH AIRSPACE...';
    this.transmissionTimer = 3.0;
    this.audio.playJupiterPulse(0.45);
  }

  /** Completes entry into *Odyssey 9* zero-G spacecraft cabin and spawns Wave 1 Keis. */
  private commitEnterShipInterior(): void {
    this.ensureVisualsBuilt();
    this.ensureShipInteriorBuilt();
    this.inShipInterior = true;
    this.setPlanetVisible(true);
    this.setShipInteriorVisible(true);
    this.approach = 1.0;

    const spawnPos = new Vector3(ODYSSEY_SHIP_SPAWN.x, ODYSSEY_SHIP_SPAWN.y, ODYSSEY_SHIP_SPAWN.z);
    this.onEnterShipCb?.(spawnPos, ODYSSEY_SHIP_BOUNDS);

    // Spawn Wave 1 of real 3D Keis inside Odyssey 9!
    this.phase = 'wave1';
    this.waveNumber = Math.max(1, this.waveNumber + 1);
    this.currentTransmission = 'ODYSSEY 9 INTERIOR [2011-07-23] — ZERO-G EVA SUIT ACTIVE • KEIS DETECTED!';
    this.transmissionTimer = 6.0;
    this.glitchIntensity = 0.85;
    this.audio.playKeisChant(true);
    this.audio.playKeisJingle(0);

    this.clearAllKeis();
    const count = 6;
    for (let i = 0; i < count; i++) {
      this.spawnKei(spawnPos, false, i, count);
    }
  }

  /** Returns live Kei targets to append into `WeaponBallistics.update` vehicle targets (0 items when dormant!). */
  public getHitTargets(): HitTargetVehicle[] {
    this.activeTargets.length = 0;
    if (this.phase === 'dormant' || !this.inShipInterior) return this.activeTargets;
    for (let i = 0; i < this.keis.length; i++) {
      const k = this.keis[i];
      if (!k.alive) continue;
      k.hitTarget.team = this.activeEnemyTeam;
      k.hitTarget.alive = true;
      k.hitTarget.yaw = k.yaw;
      k.hitTarget.pitch = k.pitch;
      k.hitTarget.roll = k.roll;
      k.hitTarget.turretYaw = k.yaw;
      this.activeTargets.push(k.hitTarget);
    }
    return this.activeTargets;
  }

  private readonly skyShadowOut = { approach: 0, dirX: 0, dirY: 0.28, dirZ: 1 };

  /** Returns live celestial sky-dome shadow parameters for `TerrainSystem.setJupiterSkyShadow(...)`. */
  public getSkyShadowState(): { approach: number; dirX: number; dirY: number; dirZ: number } {
    if (this.phase === 'dormant' && !this.inShipInterior) {
      this.skyShadowOut.approach = 0;
      return this.skyShadowOut;
    }
    if (this.inShipInterior) {
      // Colossal Jupiter looms directly outside Odyssey 9's giant forward panoramic viewport (+Z)!
      this.skyShadowOut.approach = 1.0;
      this.skyShadowOut.dirX = 0.08;
      this.skyShadowOut.dirY = 0.14;
      this.skyShadowOut.dirZ = 0.987;
      return this.skyShadowOut;
    }
    const elevSin = 0.26 - this.approach * 0.08;
    const horizCos = Math.sqrt(Math.max(0.1, 1 - elevSin * elevSin));
    this.skyShadowOut.approach = Math.max(0.08, this.approach);
    this.skyShadowOut.dirX = this.approachDirX * horizCos;
    this.skyShadowOut.dirY = elevSin;
    this.skyShadowOut.dirZ = this.approachDirZ * horizCos;
    return this.skyShadowOut;
  }

  private updateJupiterTransform(_cameraPos: Vector3, _dt: number): void {
    this.ensureVisualsBuilt();
    // Jupiter itself now renders purely inside the celestial sky dome shader (`bfSkyFragmentShader`)
    // as a giant looming shadow in the sky — NEVER a floating 3D ball in world space!
    this.jupiterMesh.setEnabled(false);
    this.jupiterHaloMesh.setEnabled(false);
    this.jupiterRingMesh.setEnabled(false);
    this.europaMesh.setEnabled(false);
  }

  public update(
    dt: number,
    playerPos: Vector3,
    cameraPos: Vector3,
    playerYaw: number,
    playerAlive: boolean,
    playerTeam: Team
  ): void {
    this.elapsed += dt;
    this.activeEnemyTeam = playerTeam === 'US' ? 'RU' : 'US';
    this.glitchIntensity = Math.max(0, this.glitchIntensity - dt * 1.45);

    // Handle smooth blackout fade transitions first
    if (this.transitionMode === 'fade_to_ship') {
      this.fadeAlpha = Math.min(1, this.fadeAlpha + dt * 1.25);
      this.updateJupiterTransform(cameraPos, dt);
      if (this.fadeAlpha >= 1) {
        this.commitEnterShipInterior();
        this.transitionMode = 'fade_in_ship';
      }
      return;
    }
    if (this.transitionMode === 'fade_in_ship') {
      this.fadeAlpha = Math.max(0, this.fadeAlpha - dt * 1.45);
      if (this.fadeAlpha <= 0) this.transitionMode = 'none';
    } else if (this.transitionMode === 'fade_to_earth') {
      this.fadeAlpha = Math.min(1, this.fadeAlpha + dt * 1.55);
      if (this.fadeAlpha >= 1) {
        const ret = this.returnEarthPos.clone();
        this.reset();
        this.fadeAlpha = 1;
        this.transitionMode = 'fade_in_earth';
        this.onExitShipCb?.(ret);
      }
      return;
    } else if (this.transitionMode === 'fade_in_earth') {
      this.fadeAlpha = Math.max(0, this.fadeAlpha - dt * 1.65);
      if (this.fadeAlpha <= 0) this.transitionMode = 'none';
      return;
    }

    const alt = this.inShipInterior ? ODYSSEY_SHIP_ORIGIN.y : Math.max(playerPos.y, cameraPos.y);
    const fwdX = Math.sin(playerYaw);
    const fwdZ = Math.cos(playerYaw);

    // Check dormant activation or descent reset through single-source-of-truth statechart
    if (!this.inShipInterior && (alt < JUPITER_THRESHOLDS.SPACE_RESET_ALT || this.phase === 'dormant')) {
      const earlyTx = stepJupiterEncounterPhase(
        this.phase,
        alt,
        this.approach,
        this.countAliveKeis(),
        playerAlive,
        this.victoryCooldown
      );
      if (earlyTx.shouldReset) {
        this.reset();
        return;
      }
      if (earlyTx.shouldActivate) {
        this.phase = earlyTx.phase;
        this.approach = 0.06;
        this.approachDirX = fwdX;
        this.approachDirZ = fwdZ;
        this.returnEarthPos.set(
          Math.max(-350, Math.min(350, playerPos.x)),
          280,
          Math.max(-350, Math.min(350, playerPos.z))
        );
        this.currentTransmission = 'DEEP SPACE GRAVITY WELL — JUPITER SHADOW LOOMING IN UPPER SKY';
        this.transmissionTimer = 4.5;
        this.setPlanetVisible(true);
        if (!this.keiAssetRequested) {
          void this.ensureKeiAssetLoaded();
        }
        this.audio.playJupiterPulse(0.65);
        this.updateJupiterTransform(cameraPos, dt);
        return;
      } else if (this.phase === 'dormant') {
        return;
      }
    }

    this.ensureVisualsBuilt();
    if (!this.keiAssetRequested) {
      void this.ensureKeiAssetLoaded();
    }

    // 1. Approach Jupiter while ascending in space; lock at 1.0 once inside Odyssey 9!
    if (!this.inShipInterior) {
      const altProgress = Math.max(0, Math.min(1, (alt - JUPITER_THRESHOLDS.SPACE_TRIGGER_ALT) / 2100));
      const timeDrift = alt >= 1350 ? dt * 0.042 : dt * 0.014;
      const targetApproach = Math.min(1, Math.max(this.approach + timeDrift, altProgress * 0.88));
      this.approach = Math.min(1, this.approach + (targetApproach - this.approach) * Math.min(1, dt * 1.6));

      const trackRate = 1.65;
      const t = 1 - Math.exp(-trackRate * dt);
      this.approachDirX += (fwdX - this.approachDirX) * t;
      this.approachDirZ += (fwdZ - this.approachDirZ) * t;
      const nLen = Math.hypot(this.approachDirX, this.approachDirZ) || 1;
      this.approachDirX /= nLen;
      this.approachDirZ /= nLen;
    }

    this.updateJupiterTransform(cameraPos, dt);

    // Periodic eerie Jovian electromagnetic drone / analog radio pulse
    this.droneTimer -= dt;
    if (this.droneTimer <= 0) {
      this.droneTimer = this.inShipInterior ? 5.8 : 4.2;
      this.audio.playJupiterPulse(0.35 + this.approach * 0.55);
    }

    // 2. Encounter State Progression
    if (this.phase === 'approaching') {
      this.transmissionTimer -= dt;
      if (this.approach >= 0.24 && this.approach < 0.42 && this.transmissionTimer <= 0) {
        this.currentTransmission = 'RECOVERED LOG [2011-07-23]: "WE WEREN\'T ALONE OUT THERE..."';
        this.transmissionTimer = 4.2;
        this.glitchIntensity = 0.45;
      } else if (
        this.approach >= 0.42 &&
        this.approach < JUPITER_THRESHOLDS.ENCOUNTER_APPROACH &&
        this.transmissionTimer <= 0
      ) {
        this.currentTransmission = 'COMMS INTERCEPT [M. ALGO]: "KEIS! KEIS! KEIS! O ALGO..."';
        this.transmissionTimer = 4.0;
        this.glitchIntensity = 0.65;
        this.audio.playKeisChant(false);
      }

      // Trigger blackout transition into Odyssey 9 spacecraft when high enough / close enough!
      const txCheck = stepJupiterEncounterPhase(
        this.phase,
        alt,
        this.approach,
        0,
        playerAlive,
        this.victoryCooldown
      );
      if (txCheck.shouldSpawnWave && !this.inShipInterior) {
        this.transitionMode = 'fade_to_ship';
        this.currentTransmission = 'SIGNAL LOCK: ODYSSEY 9 — BLACKOUT TRANSITION TO EVA ZERO-G SUIT...';
        this.transmissionTimer = 4.0;
        this.glitchIntensity = 0.95;
        this.audio.playKeisJingle(0);
        this.audio.playJupiterPulse(0.95);
        return;
      }
      return;
    }

    // Active combat inside Odyssey 9 Zero-G spacecraft!
    if (this.phase === 'boss') {
      const boss = this.getBossKei();
      if (boss && !boss.summonedEscorts && boss.hp <= boss.maxHp * 0.5) {
        boss.summonedEscorts = true;
        this.currentTransmission = 'THE PRIME KEI SUMMONS REINFORCEMENTS — "KEIS! KEIS! KEIS!"';
        this.transmissionTimer = 5.0;
        this.glitchIntensity = 0.85;
        this.audio.playKeisChant(true);
        for (let i = 0; i < 3; i++) {
          this.spawnKei(playerPos, false, i, 3);
        }
      }
    } else if (this.phase === 'victory') {
      this.victoryCooldown -= dt;
    }

    const prevPhase = this.phase;
    const tx = stepJupiterEncounterPhase(
      this.phase,
      alt,
      this.approach,
      this.countAliveKeis(),
      playerAlive,
      this.victoryCooldown
    );
    this.phase = tx.phase;
    if (tx.shouldSpawnWave) {
      this.waveNumber++;
      this.currentTransmission =
        prevPhase === 'victory'
          ? `ODYSSEY 9 BREACH WAVE ${this.waveNumber} — "O ALGO... KEIS!"`
          : 'HULL BREACH ALERT — HOSTILE JOVIAN SWARM INSIDE ODYSSEY 9!';
      this.transmissionTimer = 5.0;
      if (prevPhase !== 'victory') this.glitchIntensity = 0.9;
      this.audio.playKeisChant(true);
      const count = 6 + Math.min(3, (this.waveNumber - 1) * 2);
      for (let i = 0; i < count; i++) {
        this.spawnKei(playerPos, false, i, count);
      }
    } else if (tx.shouldSpawnBoss) {
      this.currentTransmission = 'WARNING: ALPHA ENTITY IN BAY — "WHO OPENED THE HATCH?!"';
      this.transmissionTimer = 6.0;
      this.glitchIntensity = 1.0;
      this.audio.playKeisChant(true);
      this.audio.playKeisJingle(0);
      this.spawnKei(playerPos, true, 0, 1);
      for (let i = 0; i < 3; i++) {
        this.spawnKei(playerPos, false, i, 3);
      }
    } else if (tx.shouldCelebrateVictory) {
      this.victoryCooldown = JUPITER_THRESHOLDS.VICTORY_ESCALATION_SEC;
      this.currentTransmission = 'JUPITER 2011 INCIDENT RESOLVED — PRESS [B] FOR ESCAPE POD!';
      this.transmissionTimer = 10.0;
    }

    if ((this.phase === 'wave1' || this.phase === 'boss') && this.transmissionTimer > 0) {
      this.transmissionTimer -= dt;
    } else if (this.phase === 'wave1' || this.phase === 'boss') {
      this.currentTransmission = SWARM_TRANSMISSIONS[Math.floor(Math.random() * SWARM_TRANSMISSIONS.length)];
      this.transmissionTimer = 5.5;
    }

    // Subtle pulsing emergency red airlock lighting inside Odyssey 9
    if (this.shipBuilt && this.inShipInterior) {
      this.shipLightRed.intensity = 0.65 + 0.55 * (0.5 + 0.5 * Math.sin(this.elapsed * 4.2));
    }

    // 3. Update live Zero-G Keis inside Odyssey 9 Bay!
    for (let i = this.keis.length - 1; i >= 0; i--) {
      const k = this.keis[i];
      if (!k.alive) {
        this.keis.splice(i, 1);
        continue;
      }

      k.orbitAngle += k.orbitSpeed * dt;
      k.chargeCooldown -= dt;
      const isCharging = k.chargeCooldown < 0 && k.chargeCooldown > -2.0;
      if (k.chargeCooldown <= -2.0) {
        k.chargeCooldown = k.isBoss ? 4.8 : 3.8 + Math.random() * 4.0;
      }

      const desiredX = isCharging
        ? playerPos.x + Math.sin(k.orbitAngle) * 3.5
        : Math.sin(k.orbitAngle) * Math.min(11.5, k.orbitRadius + 3.0);
      const desiredY =
        ODYSSEY_SHIP_ORIGIN.y +
        k.orbitHeightOffset * (isCharging ? 0.35 : 0.85) +
        Math.sin(this.elapsed * 2.1 + i) * 1.4;
      const desiredZ = isCharging
        ? playerPos.z + (playerPos.z < 0 ? 5.5 : -5.5)
        : 5.0 + Math.cos(k.orbitAngle * 0.85) * 12.0;

      const maxSpd = k.isBoss ? 8.2 : isCharging ? 13.5 : 9.4;
      const dx = desiredX - k.position.x;
      const dy = desiredY - k.position.y;
      const dz = desiredZ - k.position.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > 0.25) {
        const inv = 1 / d;
        const steer = 1 - Math.exp(-(isCharging ? 3.4 : 2.2) * dt);
        k.velocity.x += (dx * inv * maxSpd - k.velocity.x) * steer;
        k.velocity.y += (dy * inv * maxSpd - k.velocity.y) * steer;
        k.velocity.z += (dz * inv * maxSpd - k.velocity.z) * steer;
      }

      k.position.x = Math.max(
        ODYSSEY_SHIP_BOUNDS.minX + k.radius,
        Math.min(ODYSSEY_SHIP_BOUNDS.maxX - k.radius, k.position.x + k.velocity.x * dt)
      );
      k.position.y = Math.max(
        ODYSSEY_SHIP_BOUNDS.minY + k.radius * 0.8,
        Math.min(ODYSSEY_SHIP_BOUNDS.maxY - k.radius * 0.8, k.position.y + k.velocity.y * dt)
      );
      k.position.z = Math.max(
        ODYSSEY_SHIP_BOUNDS.minZ + k.radius,
        Math.min(ODYSSEY_SHIP_BOUNDS.maxZ - k.radius, k.position.z + k.velocity.z * dt)
      );
      k.root.position.copyFrom(k.position);

      this.tmpToPlayer.set(
        playerPos.x - k.position.x,
        playerPos.y - k.position.y,
        playerPos.z - k.position.z
      );
      const distToPlayer = this.tmpToPlayer.length();
      k.yaw = Math.atan2(this.tmpToPlayer.x, this.tmpToPlayer.z);
      k.pitch = Math.sin(this.elapsed * 2.8 + i) * 0.20;
      k.roll = Math.cos(this.elapsed * 2.1 + i) * 0.28;
      k.root.rotation.set(k.pitch, k.yaw, k.roll);
      k.forward.set(Math.sin(k.yaw), 0, Math.cos(k.yaw));

      // Authentic metallic key jingle & creepy 2011 voice chants!
      k.jingleCooldown -= dt;
      if (k.jingleCooldown <= 0 && distToPlayer < 36) {
        k.jingleCooldown = k.isBoss ? 3.2 : 4.2 + Math.random() * 4.5;
        this.audio.playKeisJingle(Math.max(-1, Math.min(1, (k.position.x - playerPos.x) / 14)));
      }
      k.chantCooldown -= dt;
      if (k.chantCooldown <= 0 && distToPlayer < 45) {
        k.chantCooldown = k.isBoss ? 5.2 : 7.5 + Math.random() * 5.5;
        this.audio.playKeisChant(k.isBoss, Math.max(-1, Math.min(1, (k.position.x - playerPos.x) / 14)));
      }

      if (distToPlayer < (k.isBoss ? 6.5 : 3.8) && playerAlive) {
        this.glitchIntensity = Math.max(this.glitchIntensity, 0.72);
      }

      // Fire dodgeable zero-G Jovian Key-Bolt projectiles inside Odyssey 9!
      k.fireCooldown -= dt;
      if (k.fireCooldown <= 0 && playerAlive && distToPlayer < 52 && distToPlayer > 3.5) {
        k.fireCooldown = k.isBoss ? 1.35 : 2.1 + Math.random() * 1.25;
        const volleyCount = k.isBoss ? 3 : 1;
        for (let vi = 0; vi < volleyCount; vi++) {
          const spread = k.isBoss ? (vi - 1) * 0.11 : (Math.random() - 0.5) * 0.08;
          const inv = 1 / distToPlayer;
          this.tmpFireDir
            .set(
              this.tmpToPlayer.x * inv + spread,
              this.tmpToPlayer.y * inv + (Math.random() - 0.5) * 0.05,
              this.tmpToPlayer.z * inv - spread
            )
            .normalize();
          this.tmpFireOrigin.set(
            k.position.x + this.tmpFireDir.x * (k.radius + 0.65),
            k.position.y + 0.4 + this.tmpFireDir.y * (k.radius + 0.65),
            k.position.z + this.tmpFireDir.z * (k.radius + 0.65)
          );
          this.ballistics.spawn({
            origin: this.tmpFireOrigin,
            direction: this.tmpFireDir,
            speed: k.isBoss ? 54 : 44,
            gravityScale: 0,
            damage: k.isBoss ? 32 : 18,
            headshotMult: 1.0,
            team: this.activeEnemyTeam,
            ownerId: k.id,
            weaponName: k.isBoss ? 'PRIME KEI KEY-BOLT' : 'KEI ENERGY BOLT',
            kind: 'bullet',
            splashRadius: k.isBoss ? 2.4 : 1.5,
            splashDamage: k.isBoss ? 24 : 14,
            vehicleDamageMult: 1.0,
            isPlayerOwned: false,
            tracerLengthScale: k.isBoss ? 1.8 : 1.35,
            maxAgeOverride: 2.0,
          });
        }
      }
    }
  }

  private countAliveKeis(): number {
    let n = 0;
    for (let i = 0; i < this.keis.length; i++) {
      if (this.keis[i].alive) n++;
    }
    return n;
  }

  private getBossKei(): KeiEntity | null {
    for (let i = 0; i < this.keis.length; i++) {
      if (this.keis[i].alive && this.keis[i].isBoss) return this.keis[i];
    }
    return null;
  }

  private static readonly DORMANT_HUD_SNAPSHOT: JupiterHudSnapshot = Object.freeze({
    visible: false,
    phase: 'dormant' as const,
    approachPct: 0,
    distanceKm: 628120,
    transmission: '',
    keisAlive: 0,
    keisDefeated: 0,
    bossName: '',
    bossHp: 0,
    bossMaxHp: 0,
    glitchIntensity: 0,
    inShipInterior: false,
    fadeAlpha: 0,
    usingRealKeiModel: false,
  });

  private readonly liveHudSnapshot: JupiterHudSnapshot = {
    visible: false,
    phase: 'dormant',
    approachPct: 0,
    distanceKm: 628120,
    transmission: '',
    keisAlive: 0,
    keisDefeated: 0,
    bossName: '',
    bossHp: 0,
    bossMaxHp: 0,
    glitchIntensity: 0,
    inShipInterior: false,
    fadeAlpha: 0,
    usingRealKeiModel: false,
  };

  public getHudSnapshot(): JupiterHudSnapshot {
    if (this.phase === 'dormant' && this.fadeAlpha <= 0.001) {
      return JupiterKeisEasterEgg.DORMANT_HUD_SNAPSHOT;
    }
    const boss = this.getBossKei();
    const s = this.liveHudSnapshot;
    s.visible = this.phase !== 'dormant';
    s.phase = this.phase;
    s.approachPct = Math.round(this.approach * 100);
    s.distanceKm = Math.max(120, Math.round((1 - this.approach) * 628000 + 120));
    s.transmission = this.currentTransmission;
    s.keisAlive = this.countAliveKeis();
    s.keisDefeated = this.keisDefeated;
    s.bossName = boss ? boss.name : '';
    s.bossHp = boss ? Math.max(0, Math.round(boss.hp)) : 0;
    s.bossMaxHp = boss ? boss.maxHp : 0;
    s.glitchIntensity = Math.round(this.glitchIntensity * 100) * 0.01;
    s.inShipInterior = this.inShipInterior;
    s.fadeAlpha = Math.round(this.fadeAlpha * 1000) * 0.001;
    s.usingRealKeiModel = this.usingRealKeiModel;
    return s;
  }

  /** Debug / verification helper to immediately advance approach or enter *Odyssey 9*. */
  public debugForceApproach(targetApproach: number, yaw?: number): void {
    this.approach = Math.max(0, Math.min(1, targetApproach));
    if (typeof yaw === 'number' && Number.isFinite(yaw)) {
      this.approachDirX = Math.sin(yaw);
      this.approachDirZ = Math.cos(yaw);
    }
    if (this.phase === 'dormant' && targetApproach > 0) {
      this.phase = 'approaching';
      this.setPlanetVisible(true);
      if (!this.keiAssetRequested) void this.ensureKeiAssetLoaded();
    }
  }

  /** Debug / verification helper to immediately load `kei_key.glb` and spawn inside *Odyssey 9* Zero-G Space Suit! */
  public async debugEnterShipNow(): Promise<void> {
    await this.ensureKeiAssetLoaded();
    this.fadeAlpha = 0;
    this.transitionMode = 'none';
    this.commitEnterShipInterior();
  }
}
