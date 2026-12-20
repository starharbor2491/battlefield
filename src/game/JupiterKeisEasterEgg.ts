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
  inOpenSpace: boolean;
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
  'ODYSSEY 9 STATION BREACH: HANGAR & EXTERIOR EXPOSED TO OPEN SPACE!',
  'TELEMETRY CORRUPTED: "I DON\'T... I DON\'T REMEMBER. HELLO? HELLO?"',
  'MISSION ARCHIVE: "FLY OUT INTO SPACE OR DEFEND THE BAY • [B] ESCAPE POD"',
];

/** World-space anchor of the *Odyssey 9* (Jupiter 2011) massive open-space orbital station. */
export const ODYSSEY_SHIP_ORIGIN = Object.freeze({ x: 0, y: 4200, z: 0 });
export const ODYSSEY_SHIP_SPAWN = Object.freeze({ x: 0, y: 4201.0, z: -28.0 });
/** Inner hangar bay footprint — flying outside this volume transitions into open outer space EVA! */
export const ODYSSEY_HANGAR_EXTENTS = Object.freeze({
  minX: -38,
  maxX: 38,
  minY: 4183,
  maxY: 4217,
  minZ: -50,
  maxZ: 66,
});
/** Colossal 370m × 240m × 350m outer-space EVA flight sandbox enveloping the entire station & solar wings. */
export const ODYSSEY_SHIP_BOUNDS: Readonly<ZeroGChamberBounds> = Object.freeze({
  minX: -185,
  maxX: 185,
  minY: 4090,
  maxY: 4330,
  minZ: -155,
  maxZ: 195,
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

  // Odyssey 9 blackout transition & zero-G space station state
  private inShipInterior = false;
  private playerInOpenSpace = false;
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

  /** Lazily constructs the colossal *Odyssey 9* Open-Space Orbital Station (huge exposed hangar + exterior truss, solar wings & ring!). */
  private ensureShipInteriorBuilt(): void {
    if (this.shipBuilt) return;
    this.shipBuilt = true;

    this.shipNode = new TransformNode('odyssey9_ship_interior', this.scene);
    this.shipNode.parent = this.root;
    this.shipNode.position.set(ODYSSEY_SHIP_ORIGIN.x, ODYSSEY_SHIP_ORIGIN.y, ODYSSEY_SHIP_ORIGIN.z);

    // High-contrast orbital aerospace materials (bright white-titanium thermal hull, gunmetal trusses, cobalt solar cells, amber/crimson strips)
    const hullMat = new PBRMaterial('odyssey9_hull_mat', this.scene);
    hullMat.albedoColor = new Color3(0.26, 0.29, 0.34);
    hullMat.emissiveColor = new Color3(0.055, 0.065, 0.082);
    hullMat.metallic = 0.56;
    hullMat.roughness = 0.48;
    hullMat.bumpTexture = this.assets.textures?.steelNor ?? null;
    hullMat.fogEnabled = false;
    hullMat.backFaceCulling = false;

    const ribMat = new PBRMaterial('odyssey9_rib_mat', this.scene);
    ribMat.albedoColor = new Color3(0.38, 0.41, 0.46);
    ribMat.emissiveColor = new Color3(0.075, 0.082, 0.095);
    ribMat.metallic = 0.72;
    ribMat.roughness = 0.38;
    ribMat.fogEnabled = false;

    const solarMat = new PBRMaterial('odyssey9_solar_mat', this.scene);
    solarMat.albedoColor = new Color3(0.08, 0.22, 0.48);
    solarMat.emissiveColor = new Color3(0.04, 0.14, 0.34);
    solarMat.metallic = 0.82;
    solarMat.roughness = 0.22;
    solarMat.fogEnabled = false;
    solarMat.backFaceCulling = false;

    const amberStripMat = new StandardMaterial('odyssey9_amber_strip_mat', this.scene);
    amberStripMat.diffuseColor = Color3.Black();
    amberStripMat.emissiveColor = new Color3(1.0, 0.66, 0.24);
    amberStripMat.disableLighting = true;
    amberStripMat.fogEnabled = false;

    const redStripMat = new StandardMaterial('odyssey9_red_strip_mat', this.scene);
    redStripMat.diffuseColor = Color3.Black();
    redStripMat.emissiveColor = new Color3(1.0, 0.18, 0.14);
    redStripMat.disableLighting = true;
    redStripMat.fogEnabled = false;

    const hullParts: Mesh[] = [];
    const ribParts: Mesh[] = [];
    const solarParts: Mesh[] = [];
    const amberParts: Mesh[] = [];
    const redParts: Mesh[] = [];

    // Colossal 76m wide × 34m tall × 116m long main Orbital Hangar Deck (X in [-38, 38], Y in [-17, +17], Z in [-50, +66])
    const W = 76;
    const H = 34;
    const L = 116;
    const cz = 8;

    // Main armoured flight deck floor (extends straight out into open space at Z = +66!)
    const floor = MeshBuilder.CreateBox('od9_floor', { width: W, height: 1.4, depth: L }, this.scene);
    floor.position.set(0, -H * 0.5 - 0.7, cz);
    hullParts.push(floor);

    // Aft armored ceiling roof ONLY over Z in [-50, -4] — entire forward 70m roof is ripped WIDE OPEN to deep space & stars!
    const ceilingAft = MeshBuilder.CreateBox('od9_ceiling_aft', { width: W, height: 1.4, depth: 46 }, this.scene);
    ceilingAft.position.set(0, H * 0.5 + 0.7, -27);
    hullParts.push(ceilingAft);

    // Aft bulkhead with huge central EVA docking bay cutout + twin side bulkheads
    const wallAftL = MeshBuilder.CreateBox('od9_wall_aft_l', { width: 26, height: H + 2, depth: 1.6 }, this.scene);
    wallAftL.position.set(-25, 0, -50.8);
    hullParts.push(wallAftL);
    const wallAftR = MeshBuilder.CreateBox('od9_wall_aft_r', { width: 26, height: H + 2, depth: 1.6 }, this.scene);
    wallAftR.position.set(25, 0, -50.8);
    hullParts.push(wallAftR);
    const wallAftTop = MeshBuilder.CreateBox('od9_wall_aft_top', { width: 26, height: 11, depth: 1.6 }, this.scene);
    wallAftTop.position.set(0, H * 0.5 - 4.5, -50.8);
    hullParts.push(wallAftTop);

    // Port & Starboard walls have MASSIVE 42m-wide open EVA launch gaps (Z in [4, 46]) so you can fly out sideways into space too!
    for (const side of [-1, 1]) {
      const wx = side * (W * 0.5 + 0.7);
      const wallAftSeg = MeshBuilder.CreateBox(`od9_wall_aft_${side}`, { width: 1.4, height: H, depth: 54 }, this.scene);
      wallAftSeg.position.set(wx, 0, -23);
      hullParts.push(wallAftSeg);

      const wallFwdPillar = MeshBuilder.CreateBox(`od9_wall_fwd_${side}`, { width: 1.8, height: H, depth: 18 }, this.scene);
      wallFwdPillar.position.set(wx, 0, 56);
      hullParts.push(wallFwdPillar);

      // Lower side deck coaming / safety lip along the open side EVA bays
      const sideLip = MeshBuilder.CreateBox(`od9_side_lip_${side}`, { width: 1.6, height: 3.4, depth: 44 }, this.scene);
      sideLip.position.set(wx, -H * 0.5 + 1.7, 25);
      ribParts.push(sideLip);

      // Upper gantry bridge beam spanning across the open EVA bay
      const upperBeam = MeshBuilder.CreateBox(`od9_upper_beam_${side}`, { width: 2.2, height: 2.6, depth: 72 }, this.scene);
      upperBeam.position.set(side * (W * 0.5 - 0.5), H * 0.5 - 1.0, 30);
      ribParts.push(upperBeam);
    }

    // Colossal open structural gantry arches along the hangar (huge spacing — zero glass, 100% exposed to space!)
    for (let rz = -44; rz <= 62; rz += 18) {
      const ribBot = MeshBuilder.CreateBox(`od9_rib_b_${rz}`, { width: W, height: 1.1, depth: 1.5 }, this.scene);
      ribBot.position.set(0, -H * 0.5 + 0.55, rz);
      ribParts.push(ribBot);

      // Aft ribs have full overhead arches; forward ribs are open battle-torn gantry framing!
      if (rz <= 2) {
        const ribTop = MeshBuilder.CreateBox(`od9_rib_t_${rz}`, { width: W, height: 1.6, depth: 1.6 }, this.scene);
        ribTop.position.set(0, H * 0.5 - 0.8, rz);
        ribParts.push(ribTop);
      } else {
        // Broken cantilevered gantry stub arms framing the open starry sky above!
        for (const side of [-1, 1]) {
          const stub = MeshBuilder.CreateBox(`od9_stub_${rz}_${side}`, { width: 14, height: 1.5, depth: 1.5 }, this.scene);
          stub.position.set(side * (W * 0.5 - 7.0), H * 0.5 - 0.8, rz);
          ribParts.push(stub);
        }
      }

      if (rz <= 2 || rz >= 50) {
        for (const side of [-1, 1]) {
          const ribSide = MeshBuilder.CreateBox(`od9_rib_s_${rz}_${side}`, { width: 1.5, height: H, depth: 1.6 }, this.scene);
          ribSide.position.set(side * (W * 0.5 - 0.8), 0, rz);
          ribParts.push(ribSide);
        }
      }
    }

    // Open Forward Hangar Mouth Framing (Z = +65) — NO glass pane! Wide open launch throat staring straight at Jupiter!
    const mouthLipBot = MeshBuilder.CreateBox('od9_mouth_bot', { width: W + 4, height: 2.6, depth: 2.4 }, this.scene);
    mouthLipBot.position.set(0, -H * 0.5 + 1.1, 65.5);
    ribParts.push(mouthLipBot);
    const mouthBeaconL = MeshBuilder.CreateBox('od9_mouth_b_l', { width: 0.7, height: H - 2, depth: 0.7 }, this.scene);
    mouthBeaconL.position.set(-W * 0.5 + 0.4, 0, 65.8);
    amberParts.push(mouthBeaconL);
    const mouthBeaconR = MeshBuilder.CreateBox('od9_mouth_b_r', { width: 0.7, height: H - 2, depth: 0.7 }, this.scene);
    mouthBeaconR.position.set(W * 0.5 - 0.4, 0, 65.8);
    amberParts.push(mouthBeaconR);

    // Illuminated runway launch-guide strips along the giant 112m hangar deck + side grab rails
    for (const side of [-1, 1]) {
      const deckStrip = MeshBuilder.CreateBox(`od9_deck_amber_${side}`, { width: 0.45, height: 0.22, depth: 108 }, this.scene);
      deckStrip.position.set(side * 12.5, -H * 0.5 + 0.14, 8);
      amberParts.push(deckStrip);

      const wallStrip = MeshBuilder.CreateBox(`od9_wall_amber_${side}`, { width: 0.35, height: 0.45, depth: 104 }, this.scene);
      wallStrip.position.set(side * (W * 0.5 - 1.2), 6.5, 8);
      amberParts.push(wallStrip);

      const redStrip = MeshBuilder.CreateBox(`od9_red_${side}`, { width: 0.35, height: 0.24, depth: 104 }, this.scene);
      redStrip.position.set(side * (W * 0.5 - 3.6), -H * 0.5 + 0.16, 8);
      redParts.push(redStrip);
    }

    // === COLOSSAL EXTERIOR ORBITAL STATION SUPERSTRUCTURE (visible when flying outside in open deep space!) ===
    // 1. 220m Port-Starboard Main Truss Spine atop the station (X in [-112, +112], Y = +21, Z = -20)
    const spineMain = MeshBuilder.CreateBox('od9_ext_spine', { width: 224, height: 3.4, depth: 4.2 }, this.scene);
    spineMain.position.set(0, H * 0.5 + 4.2, -20);
    ribParts.push(spineMain);

    for (let sx = -104; sx <= 104; sx += 16) {
      const collar = MeshBuilder.CreateBox(`od9_spine_col_${sx}`, { width: 2.0, height: 6.2, depth: 6.0 }, this.scene);
      collar.position.set(sx, H * 0.5 + 4.2, -20);
      ribParts.push(collar);
    }

    // 2. Twin Colossal Photovoltaic Solar Array Wings (4 huge panels per side = 8 orbital solar arrays!)
    for (const side of [-1, 1]) {
      for (const offsetX of [64, 98]) {
        for (const offsetZ of [-42, 4]) {
          const panel = MeshBuilder.CreateBox(`od9_solar_${side}_${offsetX}_${offsetZ}`, { width: 24, height: 0.45, depth: 36 }, this.scene);
          panel.position.set(side * offsetX, H * 0.5 + 4.2, offsetZ);
          solarParts.push(panel);

          const mast = MeshBuilder.CreateBox(`od9_smast_${side}_${offsetX}_${offsetZ}`, { width: 1.2, height: 1.2, depth: 42 }, this.scene);
          mast.position.set(side * offsetX, H * 0.5 + 4.2, offsetZ);
          ribParts.push(mast);

          const tipLight = MeshBuilder.CreateBox(`od9_stip_${side}_${offsetX}_${offsetZ}`, { width: 1.6, height: 1.6, depth: 1.6 }, this.scene);
          tipLight.position.set(side * offsetX, H * 0.5 + 4.4, offsetZ + (offsetZ < 0 ? -18.5 : 18.5));
          redParts.push(tipLight);
        }
      }
    }

    // 3. Upper Orbital Telemetry & Comms Spire (Y = +18 .. +54)
    const spire = MeshBuilder.CreateCylinder('od9_comms_spire', { diameterTop: 2.4, diameterBottom: 7.5, height: 34, tessellation: 10 }, this.scene);
    spire.position.set(0, H * 0.5 + 19, -24);
    ribParts.push(spire);
    const spireDish = MeshBuilder.CreateCylinder('od9_comms_dish', { diameterTop: 18, diameterBottom: 4, height: 3.2, tessellation: 16 }, this.scene);
    spireDish.position.set(0, H * 0.5 + 31, -18);
    spireDish.rotation.x = 0.65;
    hullParts.push(spireDish);
    const spireBeacon = MeshBuilder.CreateSphere('od9_spire_beacon', { diameter: 2.8, segments: 8 }, this.scene);
    spireBeacon.position.set(0, H * 0.5 + 37, -24);
    redParts.push(spireBeacon);

    // 4. Lower Centrifuge Habitation Ring (Y = -36, diameter 54m torus + 4 structural spokes!)
    const habRing = MeshBuilder.CreateTorus('od9_hab_ring', { diameter: 56, thickness: 5.6, tessellation: 28 }, this.scene);
    habRing.position.set(0, -H * 0.5 - 20, -14);
    hullParts.push(habRing);
    const habCore = MeshBuilder.CreateCylinder('od9_hab_core', { diameter: 14, height: 24, tessellation: 12 }, this.scene);
    habCore.position.set(0, -H * 0.5 - 12, -14);
    ribParts.push(habCore);
    for (let si = 0; si < 4; si++) {
      const a = (si * Math.PI) / 2;
      const spoke = MeshBuilder.CreateBox(`od9_hab_spoke_${si}`, { width: 54, height: 2.8, depth: 2.8 }, this.scene);
      spoke.position.set(0, -H * 0.5 - 20, -14);
      spoke.rotation.y = a;
      ribParts.push(spoke);
    }
    const habRingLight = MeshBuilder.CreateTorus('od9_hab_light', { diameter: 56, thickness: 0.45, tessellation: 28 }, this.scene);
    habRingLight.position.set(0, -H * 0.5 - 17, -14);
    amberParts.push(habRingLight);

    // 5. Floating zero-G cargo pods & breached exterior hull debris (both inside hangar and drifting outside!)
    const debrisSpecs: Array<[number, number, number, number, number, number]> = [
      [-24, -8, -16, 4.8, 3.2, 6.2],
      [25, 5, -8, 4.4, 3.0, 5.4],
      [-21, 9, 24, 3.8, 3.4, 5.2],
      [26, -7, 32, 5.0, 3.2, 6.0],
      [-14, -14, -32, 6.4, 2.2, 3.2],
      [14, -14, -32, 6.4, 2.2, 3.2],
      // Exterior drifting orbital debris / maintenance pods in open space!
      [-52, 18, 42, 7.2, 2.6, 8.5],
      [56, -12, 54, 6.5, 4.2, 7.0],
      [16, 36, 74, 8.0, 1.4, 9.2],
      [-28, -28, 86, 5.8, 4.4, 6.2],
    ];
    for (let ci = 0; ci < debrisSpecs.length; ci++) {
      const [cx, cy, czz, cw, ch, cd] = debrisSpecs[ci];
      const crate = MeshBuilder.CreateBox(`od9_crate_${ci}`, { width: cw, height: ch, depth: cd }, this.scene);
      crate.position.set(cx, cy, czz);
      if (ci !== 4 && ci !== 5) crate.rotation.set(0.22 * ci, 0.48 * ci, -0.18 * ci);
      ribParts.push(crate);
    }

    // Breached colossal aft EVA airlock ring (Z = -50 — also open straight out the back into space!)
    const airlockRing = MeshBuilder.CreateTorus(
      'od9_airlock_ring',
      { diameter: 15.5, thickness: 1.25, tessellation: 24 },
      this.scene
    );
    airlockRing.rotation.x = Math.PI * 0.5;
    airlockRing.position.set(0, -3.5, -50.2);
    ribParts.push(airlockRing);

    const redBeacon = MeshBuilder.CreateTorus(
      'od9_airlock_beacon',
      { diameter: 16.8, thickness: 0.34, tessellation: 24 },
      this.scene
    );
    redBeacon.rotation.x = Math.PI * 0.5;
    redBeacon.position.set(0, -3.5, -49.8);
    redParts.push(redBeacon);

    const mergeGroup = (parts: Mesh[], name: string, mat: PBRMaterial | StandardMaterial): void => {
      if (parts.length === 0) return;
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
    mergeGroup(solarParts, 'odyssey9_solar_merged', solarMat);
    mergeGroup(amberParts, 'odyssey9_amber_merged', amberStripMat);
    mergeGroup(redParts, 'odyssey9_red_merged', redStripMat);

    // Backlit orbital station gantry sign above the aft airlock
    const signTex = new DynamicTexture('odyssey9_sign_tex', { width: 512, height: 128 }, this.scene, true);
    const sctx = getCanvas2DContext(signTex);
    sctx.fillStyle = '#090c12';
    sctx.fillRect(0, 0, 512, 128);
    sctx.strokeStyle = '#ff6b2b';
    sctx.lineWidth = 4;
    sctx.strokeRect(6, 6, 500, 116);
    sctx.fillStyle = '#ffa242';
    sctx.font = 'bold 32px monospace';
    sctx.textAlign = 'center';
    sctx.fillText('ODYSSEY 9 ORBITAL STATION', 256, 54);
    sctx.fillStyle = '#ff3838';
    sctx.font = 'bold 22px monospace';
    sctx.fillText('HULL EXPOSED • OPEN SPACE EVA ACTIVE', 256, 98);
    signTex.update(false);
    const signMat = new StandardMaterial('odyssey9_sign_mat', this.scene);
    signMat.diffuseTexture = signTex;
    signMat.emissiveTexture = signTex;
    signMat.disableLighting = true;
    signMat.fogEnabled = false;
    const sign = MeshBuilder.CreatePlane('odyssey9_sign', { width: 22.0, height: 5.5 }, this.scene);
    sign.position.set(0, 11.2, -48.6);
    sign.material = signMat;
    sign.parent = this.shipNode;
    sign.isPickable = false;
    sign.alwaysSelectAsActiveMesh = true;

    // High-power wide-range orbital station floodlights illuminating both the giant hangar AND exterior superstructure!
    this.shipLightFront = new PointLight('odyssey9_light_front', new Vector3(0, 4214.0, 54), this.scene);
    this.shipLightFront.diffuse = new Color3(1.0, 0.78, 0.54);
    this.shipLightFront.intensity = 2.6;
    this.shipLightFront.range = 240;

    this.shipLightMid = new PointLight('odyssey9_light_mid', new Vector3(0, 4226.0, -14), this.scene);
    this.shipLightMid.diffuse = new Color3(0.86, 0.92, 1.0);
    this.shipLightMid.intensity = 2.2;
    this.shipLightMid.range = 260;

    this.shipLightRed = new PointLight('odyssey9_light_red', new Vector3(0, 4198.0, -42), this.scene);
    this.shipLightRed.diffuse = new Color3(1.0, 0.28, 0.18);
    this.shipLightRed.intensity = 1.4;
    this.shipLightRed.range = 120;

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
    anchorPos: Vector3,
    isBoss: boolean,
    orbitIdx: number,
    totalInWave: number
  ): void {
    const id = `kei_${++this.keiSeq}`;
    const maxHp = isBoss ? 1450 : 195;
    const frac = totalInWave > 1 ? orbitIdx / (totalInWave - 1) - 0.5 : 0;
    const anchorOut =
      anchorPos.x < ODYSSEY_HANGAR_EXTENTS.minX ||
      anchorPos.x > ODYSSEY_HANGAR_EXTENTS.maxX ||
      anchorPos.y < ODYSSEY_HANGAR_EXTENTS.minY ||
      anchorPos.y > ODYSSEY_HANGAR_EXTENTS.maxY ||
      anchorPos.z < ODYSSEY_HANGAR_EXTENTS.minZ ||
      anchorPos.z > ODYSSEY_HANGAR_EXTENTS.maxZ;
    const spawnX = anchorOut
      ? anchorPos.x + (isBoss ? 0 : frac * 38.0 + (Math.random() - 0.5) * 10.0)
      : isBoss
        ? 0
        : frac * 42.0 + (Math.random() - 0.5) * 6.0;
    const spawnY = anchorOut
      ? anchorPos.y + (isBoss ? 5.0 : -10.0 + Math.random() * 20.0)
      : ODYSSEY_SHIP_ORIGIN.y + (isBoss ? 3.5 : -7.5 + Math.random() * 15.0);
    const spawnZ = anchorOut
      ? anchorPos.z + (isBoss ? 26.0 : 18.0 + Math.random() * 26.0)
      : isBoss
        ? 28.0
        : 12.0 + Math.random() * 38.0;
    const pos = new Vector3(
      Math.max(ODYSSEY_SHIP_BOUNDS.minX + 4.0, Math.min(ODYSSEY_SHIP_BOUNDS.maxX - 4.0, spawnX)),
      Math.max(ODYSSEY_SHIP_BOUNDS.minY + 4.0, Math.min(ODYSSEY_SHIP_BOUNDS.maxY - 4.0, spawnY)),
      Math.max(ODYSSEY_SHIP_BOUNDS.minZ + 6.0, Math.min(ODYSSEY_SHIP_BOUNDS.maxZ - 4.0, spawnZ))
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
      orbitRadius: isBoss ? 15.0 : 12.0 + Math.random() * 14.0,
      orbitHeightOffset: isBoss ? 2.5 : -8.5 + Math.random() * 17.0,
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
    this.playerInOpenSpace = false;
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

    // CRITICAL FIX: Dying inside Odyssey 9 or during deep-space transition MUST immediately reset the
    // encounter so respawning back on Earth never inherits stuck space-station state, sky, or Keis!
    if (!playerAlive && (this.inShipInterior || this.phase !== 'dormant' || this.transitionMode !== 'none')) {
      this.reset();
      return;
    }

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

    if (this.inShipInterior) {
      this.playerInOpenSpace =
        playerPos.x < ODYSSEY_HANGAR_EXTENTS.minX ||
        playerPos.x > ODYSSEY_HANGAR_EXTENTS.maxX ||
        playerPos.y < ODYSSEY_HANGAR_EXTENTS.minY ||
        playerPos.y > ODYSSEY_HANGAR_EXTENTS.maxY ||
        playerPos.z < ODYSSEY_HANGAR_EXTENTS.minZ ||
        playerPos.z > ODYSSEY_HANGAR_EXTENTS.maxZ;
    } else {
      this.playerInOpenSpace = false;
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

    // 3. Update live Zero-G Keis inside Odyssey 9 Hangar & Open Outer Space!
    const anchorX = this.playerInOpenSpace ? playerPos.x : 0;
    const anchorY = this.playerInOpenSpace ? playerPos.y : ODYSSEY_SHIP_ORIGIN.y;
    const anchorZ = this.playerInOpenSpace ? playerPos.z : 14.0;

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
        ? playerPos.x + Math.sin(k.orbitAngle) * 5.5
        : anchorX + Math.sin(k.orbitAngle) * Math.min(30.0, k.orbitRadius + 6.0);
      const desiredY =
        anchorY +
        k.orbitHeightOffset * (isCharging ? 0.35 : 0.85) +
        Math.sin(this.elapsed * 2.1 + i) * 2.4;
      const desiredZ = isCharging
        ? playerPos.z + (playerPos.z < anchorZ ? 9.0 : -9.0)
        : anchorZ + Math.cos(k.orbitAngle * 0.85) * Math.min(32.0, k.orbitRadius + 8.0);

      const maxSpd = k.isBoss ? 12.5 : isCharging ? 19.0 : 13.5;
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
      if (k.jingleCooldown <= 0 && distToPlayer < 80) {
        k.jingleCooldown = k.isBoss ? 3.2 : 4.2 + Math.random() * 4.5;
        this.audio.playKeisJingle(Math.max(-1, Math.min(1, (k.position.x - playerPos.x) / 28)));
      }
      k.chantCooldown -= dt;
      if (k.chantCooldown <= 0 && distToPlayer < 95) {
        k.chantCooldown = k.isBoss ? 5.2 : 7.5 + Math.random() * 5.5;
        this.audio.playKeisChant(k.isBoss, Math.max(-1, Math.min(1, (k.position.x - playerPos.x) / 28)));
      }

      if (distToPlayer < (k.isBoss ? 8.5 : 4.8) && playerAlive) {
        this.glitchIntensity = Math.max(this.glitchIntensity, 0.72);
      }

      // Fire dodgeable zero-G Jovian Key-Bolt projectiles inside hangar OR in open outer space!
      k.fireCooldown -= dt;
      if (k.fireCooldown <= 0 && playerAlive && distToPlayer < 120 && distToPlayer > 3.5) {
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
            speed: k.isBoss ? 68 : 56,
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
            maxAgeOverride: 2.8,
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
    inOpenSpace: false,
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
    inOpenSpace: false,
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
    s.inOpenSpace = this.playerInOpenSpace;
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
