import {
  Color3,
  DynamicTexture,
  FresnelParameters,
  getCanvas2DContext,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from './babylon';
import { AudioManager } from './AudioManager';
import { Team } from './Config';
import { VFXSystem } from './VFXSystem';
import { CompoundHitboxPart, HitTargetVehicle, WeaponBallistics } from './WeaponBallistics';

export type JupiterPhase = 'dormant' | 'approaching' | 'wave1' | 'boss' | 'victory';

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
  summonedEscorts: boolean;
  root: TransformNode;
  parts: CompoundHitboxPart[];
  hitTarget: HitTargetVehicle;
}

const SPACE_TRIGGER_ALT = 920;
const SPACE_RESET_ALT = 740;
const ENCOUNTER_APPROACH_THRESHOLD = 0.52;

const SWARM_TRANSMISSIONS = [
  'RECOVERED AUDIO [2011-07-23]: "WE WEREN\'T ALONE OUT THERE..."',
  'COMMS INTERCEPT [M. ALGO]: "KEIS! KEIS! KEIS! O ALGO..."',
  'PROXIMITY ALERT: HOSTILE JOVIAN ENTITIES CLOSING ON INTERCEPT VECTOR',
  'TELEMETRY CORRUPTED: "I DON\'T... I DON\'T REMEMBER. HELLO? HELLO?"',
  'MISSION ARCHIVE: "THEY LOOK LIKE KEYS — OPEN FIRE WITH ALL WEAPONS!"',
];

/**
 * Secret Deep-Space Easter Egg: **The Jupiter 2011 Incident — The Keis**.
 *
 * - Completely dormant (0 draw calls, 0 CPU cost) below `y = 920m`.
 * - Flying high into space slowly brings a rotating procedural gas-giant **Jupiter**
 *   (with turbulent bands, the Great Red Spot, glowing atmospheric limb, faint rings,
 *   and orbiting icy moon **Europa**) looming closer across the starfield.
 * - Plays recovered July 23, 2011 analog-horror comms intercepts & eerie formant chants,
 *   then unleashes waves of sculpted 3D sentient metallic-key **Keis** culminating in
 *   **THE PRIME KEI** boss fight!
 * - All Keis register as real `HitTargetVehicle` targets so every weapon — jet cannons,
 *   500 m/s instant-turn missiles, Stingers, Javelins, and space Rendezook rifles — can lock,
 *   damage, and shatter them!
 */
export class JupiterKeisEasterEgg {
  private root: TransformNode;
  private jupiterNode: TransformNode;
  private jupiterMesh: Mesh;
  private jupiterHaloMesh: Mesh;
  private jupiterRingMesh: Mesh;
  private europaMesh: Mesh;

  private keiMetalMat: PBRMaterial;
  private keiBossMat: PBRMaterial;
  private keiFaceMat: StandardMaterial;
  private keiBossFaceMat: StandardMaterial;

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

  private onKeiKilledCb?: (
    keiName: string,
    isBoss: boolean,
    attackerId: string,
    weaponName: string,
    scoreBonus: number
  ) => void;
  private onKeiDamagedCb?: (keiName: string, dmg: number, isBoss: boolean, attackerId: string) => void;

  private tmpToPlayer = new Vector3();
  private tmpFireOrigin = new Vector3();
  private tmpFireDir = new Vector3();

  constructor(
    private scene: Scene,
    private ballistics: WeaponBallistics,
    private vfx: VFXSystem,
    private audio: AudioManager
  ) {
    this.root = new TransformNode('jupiter_easter_egg_root', this.scene);

    // 1. Procedural Gas Giant Jupiter + Atmospheric Limb + Ring + Europa
    this.jupiterNode = new TransformNode('jupiter_planet_node', this.scene);
    this.jupiterNode.parent = this.root;

    const jupTex = this.createJupiterTexture();
    const jupMat = new StandardMaterial('jupiter_surface_mat', this.scene);
    jupMat.diffuseTexture = jupTex;
    jupMat.emissiveTexture = jupTex;
    jupMat.emissiveColor = new Color3(0.88, 0.78, 0.66);
    jupMat.specularColor = new Color3(0.06, 0.05, 0.04);
    jupMat.backFaceCulling = true;
    jupMat.fogEnabled = false;

    this.jupiterMesh = MeshBuilder.CreateSphere(
      'jupiter_planet_sphere',
      { diameter: 2, segments: 28 },
      this.scene
    );
    this.jupiterMesh.material = jupMat;
    this.jupiterMesh.parent = this.jupiterNode;
    this.jupiterMesh.isPickable = false;
    this.jupiterMesh.alwaysSelectAsActiveMesh = true;

    // Warm golden-ochre Jovian atmospheric Fresnel rim halo
    const haloMat = new StandardMaterial('jupiter_halo_mat', this.scene);
    haloMat.diffuseColor = Color3.Black();
    haloMat.specularColor = Color3.Black();
    haloMat.emissiveColor = new Color3(1.0, 0.68, 0.34);
    haloMat.alpha = 0.62;
    haloMat.backFaceCulling = true;
    haloMat.disableDepthWrite = true;
    haloMat.fogEnabled = false;
    haloMat.emissiveFresnelParameters = new FresnelParameters();
    haloMat.emissiveFresnelParameters.bias = 0.15;
    haloMat.emissiveFresnelParameters.power = 3.0;
    haloMat.emissiveFresnelParameters.leftColor = new Color3(1.0, 0.75, 0.42);
    haloMat.emissiveFresnelParameters.rightColor = Color3.Black();
    haloMat.opacityFresnelParameters = new FresnelParameters();
    haloMat.opacityFresnelParameters.bias = 0.08;
    haloMat.opacityFresnelParameters.power = 2.6;
    haloMat.opacityFresnelParameters.leftColor = Color3.White();
    haloMat.opacityFresnelParameters.rightColor = Color3.Black();

    this.jupiterHaloMesh = MeshBuilder.CreateSphere(
      'jupiter_halo_sphere',
      { diameter: 2.13, segments: 20 },
      this.scene
    );
    this.jupiterHaloMesh.material = haloMat;
    this.jupiterHaloMesh.parent = this.jupiterNode;
    this.jupiterHaloMesh.isPickable = false;
    this.jupiterHaloMesh.alwaysSelectAsActiveMesh = true;

    // Subtle dusty Jovian gossamer ring (very faint — unmistakably Jupiter, not Saturn!)
    const ringMat = new StandardMaterial('jupiter_ring_mat', this.scene);
    ringMat.diffuseColor = Color3.Black();
    ringMat.specularColor = Color3.Black();
    ringMat.emissiveColor = new Color3(0.86, 0.66, 0.42);
    ringMat.alpha = 0.12;
    ringMat.backFaceCulling = false;
    ringMat.disableDepthWrite = true;
    ringMat.fogEnabled = false;

    this.jupiterRingMesh = MeshBuilder.CreateTorus(
      'jupiter_gossamer_ring',
      { diameter: 2.95, thickness: 0.12, tessellation: 40 },
      this.scene
    );
    this.jupiterRingMesh.scaling.set(1, 0.03, 1);
    this.jupiterRingMesh.rotation.set(0.28, 0.12, -0.22);
    this.jupiterRingMesh.material = ringMat;
    this.jupiterRingMesh.parent = this.jupiterNode;
    this.jupiterRingMesh.isPickable = false;
    this.jupiterRingMesh.alwaysSelectAsActiveMesh = true;

    // Icy moon Europa (2010 Keis origin moon!) orbiting Jupiter
    const europaMat = new StandardMaterial('jupiter_europa_mat', this.scene);
    europaMat.diffuseColor = new Color3(0.86, 0.82, 0.74);
    europaMat.emissiveColor = new Color3(0.55, 0.50, 0.44);
    europaMat.specularColor = new Color3(0.15, 0.15, 0.16);
    europaMat.fogEnabled = false;
    this.europaMesh = MeshBuilder.CreateSphere(
      'jupiter_europa_moon',
      { diameter: 0.22, segments: 12 },
      this.scene
    );
    this.europaMesh.material = europaMat;
    this.europaMesh.parent = this.jupiterNode;
    this.europaMesh.isPickable = false;
    this.europaMesh.alwaysSelectAsActiveMesh = true;

    // 2. Shared Keis Materials (tarnished gleaming brass key bodies + eerie glowing eyes/teeth faces!)
    this.keiMetalMat = new PBRMaterial('kei_metal_mat', this.scene);
    this.keiMetalMat.albedoColor = new Color3(0.78, 0.62, 0.28);
    this.keiMetalMat.emissiveColor = new Color3(0.42, 0.26, 0.08);
    this.keiMetalMat.metallic = 0.85;
    this.keiMetalMat.roughness = 0.30;
    this.keiMetalMat.fogEnabled = false;

    this.keiBossMat = new PBRMaterial('kei_boss_mat', this.scene);
    this.keiBossMat.albedoColor = new Color3(0.95, 0.74, 0.24);
    this.keiBossMat.emissiveColor = new Color3(0.72, 0.34, 0.08);
    this.keiBossMat.metallic = 0.90;
    this.keiBossMat.roughness = 0.24;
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
    this.keiBossFaceMat.emissiveColor = new Color3(1.0, 0.82, 0.68);
    this.keiBossFaceMat.specularColor = Color3.Black();
    this.keiBossFaceMat.backFaceCulling = false;
    this.keiBossFaceMat.fogEnabled = false;

    this.setPlanetVisible(false);
  }

  public setCallbacks(
    onKilled: (keiName: string, isBoss: boolean, attackerId: string, weaponName: string, scoreBonus: number) => void,
    onDamaged: (keiName: string, dmg: number, isBoss: boolean, attackerId: string) => void
  ): void {
    this.onKeiKilledCb = onKilled;
    this.onKeiDamagedCb = onDamaged;
  }

  private setPlanetVisible(visible: boolean): void {
    this.jupiterMesh.setEnabled(visible);
    this.jupiterHaloMesh.setEnabled(visible);
    this.jupiterRingMesh.setEnabled(visible);
    this.europaMesh.setEnabled(visible);
  }

  /** Paints an authentic turbulent Jovian band map + Great Red Spot storm onto a 512x256 DynamicTexture. */
  private createJupiterTexture(): DynamicTexture {
    const tex = new DynamicTexture('jupiter_surface_tex', { width: 512, height: 256 }, this.scene, true);
    const ctx = getCanvas2DContext(tex);

    // Base cream-ochre atmosphere gradient
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#6a5b4c');
    grad.addColorStop(0.14, '#b89b78');
    grad.addColorStop(0.24, '#e3ceb0');
    grad.addColorStop(0.35, '#a8603a');
    grad.addColorStop(0.47, '#ebd8bc');
    grad.addColorStop(0.56, '#c26e41');
    grad.addColorStop(0.68, '#d9ba93');
    grad.addColorStop(0.79, '#8b573b');
    grad.addColorStop(0.90, '#b59978');
    grad.addColorStop(1.0, '#5a4d42');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    // Turbulent wavy zonal storm belts
    const bands: Array<{ y: number; h: number; color: string; amp: number; freq: number; phase: number }> = [
      { y: 34, h: 11, color: 'rgba(128, 86, 56, 0.55)', amp: 3.5, freq: 0.04, phase: 0.3 },
      { y: 66, h: 16, color: 'rgba(246, 232, 206, 0.62)', amp: 4.0, freq: 0.032, phase: 1.4 },
      { y: 92, h: 20, color: 'rgba(156, 72, 38, 0.72)', amp: 5.5, freq: 0.05, phase: 2.2 },
      { y: 122, h: 14, color: 'rgba(242, 224, 194, 0.68)', amp: 3.0, freq: 0.044, phase: 0.8 },
      { y: 148, h: 22, color: 'rgba(178, 86, 44, 0.74)', amp: 6.0, freq: 0.036, phase: 3.1 },
      { y: 178, h: 14, color: 'rgba(225, 202, 168, 0.58)', amp: 4.0, freq: 0.048, phase: 1.9 },
      { y: 204, h: 15, color: 'rgba(116, 68, 44, 0.60)', amp: 3.2, freq: 0.038, phase: 4.2 },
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

    // Fine cloud-streak eddies
    for (let i = 0; i < 65; i++) {
      const ex = (i * 79) % 512;
      const ey = 26 + ((i * 53) % 204);
      const ew = 18 + (i % 5) * 14;
      const eh = 2 + (i % 3) * 1.6;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 244, 222, 0.28)' : 'rgba(92, 42, 22, 0.26)';
      ctx.beginPath();
      ctx.ellipse(ex, ey, ew, eh, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Iconic Great Red Spot anticyclone storm!
    const grsX = 284;
    const grsY = 160;
    const grsGrad = ctx.createRadialGradient(grsX - 5, grsY - 2, 4, grsX, grsY, 34);
    grsGrad.addColorStop(0.0, '#f08b5a');
    grsGrad.addColorStop(0.35, '#c94326');
    grsGrad.addColorStop(0.72, '#9e2c1a');
    grsGrad.addColorStop(0.92, '#e2b793');
    grsGrad.addColorStop(1.0, 'rgba(178, 86, 44, 0)');
    ctx.fillStyle = grsGrad;
    ctx.beginPath();
    ctx.ellipse(grsX, grsY, 35, 20, -0.06, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 218, 178, 0.55)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(grsX, grsY, 22, 11, -0.06, 0.2, Math.PI * 1.8);
    ctx.stroke();

    tex.update(false);
    return tex;
  }

  /** Eerie redacted-footage "Keis" circular void face with glowing eyes & gritted teeth! */
  private createKeiFaceTexture(isBoss: boolean): DynamicTexture {
    const tex = new DynamicTexture(isBoss ? 'kei_boss_face_tex' : 'kei_face_tex', { width: 128, height: 128 }, this.scene, true);
    const ctx = getCanvas2DContext(tex);

    ctx.fillStyle = isBoss ? '#120304' : '#090707';
    ctx.fillRect(0, 0, 128, 128);

    // Subtle sinister inner vignette ring
    const rg = ctx.createRadialGradient(64, 64, 18, 64, 64, 62);
    rg.addColorStop(0, isBoss ? 'rgba(120, 16, 10, 0.35)' : 'rgba(52, 26, 12, 0.28)');
    rg.addColorStop(1, 'rgba(0, 0, 0, 0.95)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, 128, 128);

    // Glowing menacing eyes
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

    // Jagged gritted-teeth grin (inspired by redacted 2011 Keis footage!)
    ctx.fillStyle = '#040202';
    ctx.beginPath();
    ctx.ellipse(64, 86, 34, 16, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isBoss ? '#ffd8a8' : '#e6dcc8';
    const teeth = 7;
    for (let i = 0; i < teeth; i++) {
      const tx = 36 + i * 9;
      // Top jagged teeth
      ctx.beginPath();
      ctx.moveTo(tx, 74);
      ctx.lineTo(tx + 4, 85);
      ctx.lineTo(tx + 8, 74);
      ctx.closePath();
      ctx.fill();
      // Bottom jagged teeth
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

  /** Builds a merged 2-draw-call sculpted 3D sentient house-key Kei entity! */
  private buildKeiMesh(id: string, isBoss: boolean): TransformNode {
    const scale = isBoss ? 3.2 : 1.35;
    const keiRoot = new TransformNode(`kei_root_${id}`, this.scene);
    keiRoot.parent = this.root;

    const metalParts: Mesh[] = [];
    // Circular key-bow outer ring
    const bow = MeshBuilder.CreateTorus(
      `${id}_bow`,
      { diameter: 4.8 * scale, thickness: 0.92 * scale, tessellation: 18 },
      this.scene
    );
    bow.rotation.x = Math.PI * 0.5;
    bow.position.y = 3.2 * scale;
    metalParts.push(bow);

    // Ornate crown ridge on Boss Prime Kei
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

    // Key collar ring + long metallic shaft blade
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

    // 5 jagged key-blade bitting teeth protruding along +X edge!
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

    // Glowing creepy face disc embedded in the key bow (double-sided so it stares at you from any angle!)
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
    const scale = isBoss ? 3.2 : 1.35;
    const maxHp = isBoss ? 1800 : 260;
    const baseHeading = Math.atan2(this.approachDirX, this.approachDirZ);
    const angle = isBoss
      ? baseHeading
      : baseHeading + ((orbitIdx / Math.max(1, totalInWave)) - 0.5) * Math.PI * 1.4 + (Math.random() - 0.5) * 0.3;
    const spawnDist = isBoss ? 145 : 135 + Math.random() * 85;
    const hOff = isBoss ? 16 : -18 + Math.random() * 52;
    const pos = new Vector3(
      anchorPos.x + Math.sin(angle) * spawnDist,
      Math.max(1150, anchorPos.y + hOff),
      anchorPos.z + Math.cos(angle) * spawnDist
    );

    const root = this.buildKeiMesh(id, isBoss);
    root.position.copyFrom(pos);

    const parts: CompoundHitboxPart[] = [
      {
        name: 'kei_bow',
        zone: 'cockpit',
        cx: 0,
        cy: 3.2 * scale,
        cz: 0,
        hx: 2.8 * scale,
        hy: 2.8 * scale,
        hz: 1.8 * scale,
        attach: 'hull',
        dmgMult: 1.35,
        critical: true,
        label: isBoss ? 'PRIME KEI EYE' : 'KEI BOW CRIT',
      },
      {
        name: 'kei_blade',
        zone: 'hull_side',
        cx: 0.4 * scale,
        cy: -2.4 * scale,
        cz: 0,
        hx: 1.85 * scale,
        hy: 3.6 * scale,
        hz: 1.2 * scale,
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
      radius: isBoss ? 14.5 : 5.4,
      height: isBoss ? 26.0 : 9.0,
      position: pos,
      velocity: new Vector3(),
      forward: new Vector3(0, 0, 1),
      yaw: 0,
      pitch: 0,
      roll: 0,
      orbitAngle: angle,
      orbitRadius: isBoss ? 155 : 82 + Math.random() * 65,
      orbitHeightOffset: hOff,
      orbitSpeed: (isBoss ? 0.42 : 0.72 + Math.random() * 0.42) * (orbitIdx % 2 === 0 ? 1 : -1),
      fireCooldown: isBoss ? 1.2 : 1.5 + Math.random() * 2.2,
      chargeCooldown: isBoss ? 5.5 : 4.0 + Math.random() * 4.5,
      chantCooldown: 2.0 + Math.random() * 4.5,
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
      halfWidth: 2.8 * scale,
      halfLength: 2.8 * scale,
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
          this.vfx.spawnExplosion(kei.position, kei.isBoss ? 4.2 : 1.75, false, kei.isBoss);
          this.audio.playExplosion(0, kei.isBoss ? 1.8 : 0.95);
          this.audio.playKeisChant(kei.isBoss);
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
    this.setPlanetVisible(false);
  }

  /** Returns live Kei targets to append into `WeaponBallistics.update` vehicle targets (0 items when dormant!). */
  public getHitTargets(): HitTargetVehicle[] {
    this.activeTargets.length = 0;
    if (this.phase === 'dormant') return this.activeTargets;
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

    const alt = Math.max(playerPos.y, cameraPos.y);

    // Below space threshold -> stay dormant or cleanly recede if player dives back to Earth
    if (alt < SPACE_RESET_ALT) {
      if (this.phase !== 'dormant') {
        this.reset();
      }
      return;
    }

    const fwdX = Math.sin(playerYaw);
    const fwdZ = Math.cos(playerYaw);

    if (this.phase === 'dormant') {
      if (alt < SPACE_TRIGGER_ALT) return;
      this.phase = 'approaching';
      this.approach = 0.06;
      this.approachDirX = fwdX;
      this.approachDirZ = fwdZ;
      this.currentTransmission = 'DEEP SPACE GRAVITY WELL DETECTED — APPROACHING JUPITER';
      this.transmissionTimer = 4.5;
      this.setPlanetVisible(true);
      this.audio.playJupiterPulse(0.65);
    }

    // 1. Slowly approach Jupiter as altitude climbs AND steadily over time while cruising in space!
    const altProgress = Math.max(0, Math.min(1, (alt - SPACE_TRIGGER_ALT) / 2100));
    const timeDrift = alt >= 1350 ? dt * 0.038 : dt * 0.012;
    const targetApproach = Math.min(1, Math.max(this.approach + timeDrift, altProgress * 0.85));
    this.approach = Math.min(1, this.approach + (targetApproach - this.approach) * Math.min(1, dt * 1.6));

    // Smoothly keep Jupiter framed ahead of the pilot's heading during space ascent & orbital combat
    const trackRate = this.phase === 'approaching' ? 2.4 : 0.65;
    const t = 1 - Math.exp(-trackRate * dt);
    this.approachDirX += (fwdX - this.approachDirX) * t;
    this.approachDirZ += (fwdZ - this.approachDirZ) * t;
    const nLen = Math.hypot(this.approachDirX, this.approachDirZ) || 1;
    this.approachDirX /= nLen;
    this.approachDirZ /= nLen;

    // Position Jupiter looming majestically ahead in deep space, growing steadily larger as you approach!
    const distFromCam = 1280 - this.approach * 560; // 1280m -> 720m
    const planetRadius = 110 + this.approach * 200; // 110m -> 310m radius (620m colossal gas giant!)
    this.jupiterNode.position.set(
      cameraPos.x + this.approachDirX * distFromCam,
      cameraPos.y + 42 + (1 - this.approach) * 95,
      cameraPos.z + this.approachDirZ * distFromCam
    );
    this.jupiterNode.scaling.set(planetRadius, planetRadius, planetRadius);
    // Keep the Great Red Spot & equatorial storm bands prominently facing the player while rotating slowly
    this.jupiterMesh.rotation.y = Math.atan2(this.approachDirX, this.approachDirZ) + 1.15 + this.elapsed * 0.035;
    this.jupiterRingMesh.rotation.y -= dt * 0.018;
    this.jupiterNode.computeWorldMatrix(true);

    // Orbit Europa cleanly around Jupiter
    const europaAngle = this.elapsed * 0.24 + 0.8;
    this.europaMesh.position.set(Math.cos(europaAngle) * 1.62, Math.sin(europaAngle * 0.5) * 0.14, Math.sin(europaAngle) * 1.62);

    // Periodic eerie Jovian electromagnetic drone pulse
    this.droneTimer -= dt;
    if (this.droneTimer <= 0) {
      this.droneTimer = 4.2;
      this.audio.playJupiterPulse(0.35 + this.approach * 0.55);
    }

    // 2. Encounter State Progression
    if (this.phase === 'approaching') {
      this.transmissionTimer -= dt;
      if (this.approach >= 0.24 && this.approach < 0.42 && this.transmissionTimer <= 0) {
        this.currentTransmission = 'RECOVERED LOG [2011-07-23]: "WE WEREN\'T ALONE OUT THERE..."';
        this.transmissionTimer = 4.2;
        this.glitchIntensity = 0.45;
      } else if (this.approach >= 0.42 && this.approach < ENCOUNTER_APPROACH_THRESHOLD && this.transmissionTimer <= 0) {
        this.currentTransmission = 'COMMS INTERCEPT [M. ALGO]: "KEIS! KEIS! KEIS! O ALGO..."';
        this.transmissionTimer = 4.0;
        this.glitchIntensity = 0.65;
        this.audio.playKeisChant(false);
      }

      if ((this.approach >= ENCOUNTER_APPROACH_THRESHOLD || alt >= 1950) && playerAlive) {
        this.phase = 'wave1';
        this.waveNumber++;
        this.currentTransmission = 'HULL BREACH ALERT — HOSTILE JOVIAN SWARM DETECTED: THE KEIS!';
        this.transmissionTimer = 5.0;
        this.glitchIntensity = 0.9;
        this.audio.playKeisChant(true);
        const count = 7 + Math.min(4, (this.waveNumber - 1) * 2);
        for (let i = 0; i < count; i++) {
          this.spawnKei(playerPos, false, i, count);
        }
      }
    } else if (this.phase === 'wave1') {
      const aliveCount = this.countAliveKeis();
      if (aliveCount === 0 && playerAlive) {
        this.phase = 'boss';
        this.currentTransmission = 'WARNING: ALPHA ENTITY DETECTED — "WHO OPENED THE HATCH?!"';
        this.transmissionTimer = 6.0;
        this.glitchIntensity = 1.0;
        this.audio.playKeisChant(true);
        this.spawnKei(playerPos, true, 0, 1);
        for (let i = 0; i < 4; i++) {
          this.spawnKei(playerPos, false, i, 4);
        }
      }
    } else if (this.phase === 'boss') {
      const boss = this.getBossKei();
      if (boss && !boss.summonedEscorts && boss.hp <= boss.maxHp * 0.5) {
        boss.summonedEscorts = true;
        this.currentTransmission = 'THE PRIME KEI SUMMONS REINFORCEMENTS — "KEIS! KEIS! KEIS!"';
        this.transmissionTimer = 5.0;
        this.glitchIntensity = 0.85;
        this.audio.playKeisChant(true);
        for (let i = 0; i < 4; i++) {
          this.spawnKei(playerPos, false, i, 4);
        }
      }
      if (this.countAliveKeis() === 0) {
        this.phase = 'victory';
        this.victoryCooldown = 14.0;
        this.currentTransmission = 'JUPITER 2011 INCIDENT RESOLVED — ALL KEIS ELIMINATED!';
        this.transmissionTimer = 10.0;
      }
    } else if (this.phase === 'victory') {
      this.victoryCooldown -= dt;
      if (this.victoryCooldown <= 0 && playerAlive && alt >= 1600) {
        // Endless deep-space escalation if player stays in Jupiter orbit!
        this.phase = 'wave1';
        this.waveNumber++;
        this.currentTransmission = `JUPITER ORBITAL WAVE ${this.waveNumber} — "O ALGO... KEIS!"`;
        this.transmissionTimer = 5.0;
        this.audio.playKeisChant(true);
        const count = 8;
        for (let i = 0; i < count; i++) {
          this.spawnKei(playerPos, false, i, count);
        }
      }
    }

    // Rotate atmospheric radio intercepts during active Keis combat
    if ((this.phase === 'wave1' || this.phase === 'boss') && this.transmissionTimer > 0) {
      this.transmissionTimer -= dt;
    } else if (this.phase === 'wave1' || this.phase === 'boss') {
      this.currentTransmission = SWARM_TRANSMISSIONS[Math.floor(Math.random() * SWARM_TRANSMISSIONS.length)];
      this.transmissionTimer = 5.5;
    }

    // 3. Update live Keis Swarm AI & Jovian Key-Bolt Attacks!
    const arenaCenterX = playerPos.x + this.approachDirX * 90;
    const arenaCenterZ = playerPos.z + this.approachDirZ * 90;
    for (let i = this.keis.length - 1; i >= 0; i--) {
      const k = this.keis[i];
      if (!k.alive) {
        this.keis.splice(i, 1);
        continue;
      }

      k.orbitAngle += k.orbitSpeed * dt;
      k.chargeCooldown -= dt;
      const isCharging = k.chargeCooldown < 0 && k.chargeCooldown > -2.4;
      if (k.chargeCooldown <= -2.4) {
        k.chargeCooldown = k.isBoss ? 5.2 : 4.2 + Math.random() * 4.0;
      }

      const targetRadius = k.isBoss ? (isCharging ? 45 : 75) : isCharging ? 28 : k.orbitRadius;
      const desiredX = arenaCenterX + Math.sin(k.orbitAngle) * targetRadius;
      const desiredY = Math.max(1050, playerPos.y + k.orbitHeightOffset * (isCharging ? 0.25 : 0.85) + Math.sin(this.elapsed * 2.2 + i) * 12);
      const desiredZ = arenaCenterZ + Math.cos(k.orbitAngle) * targetRadius;

      const maxSpd = k.isBoss ? 68 : isCharging ? 92 : 76;
      const dx = desiredX - k.position.x;
      const dy = desiredY - k.position.y;
      const dz = desiredZ - k.position.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > 0.5) {
        const inv = 1 / d;
        const steer = 1 - Math.exp(-(isCharging ? 3.8 : 2.6) * dt);
        k.velocity.x += (dx * inv * maxSpd - k.velocity.x) * steer;
        k.velocity.y += (dy * inv * maxSpd - k.velocity.y) * steer;
        k.velocity.z += (dz * inv * maxSpd - k.velocity.z) * steer;
      }

      k.position.x += k.velocity.x * dt;
      k.position.y += k.velocity.y * dt;
      k.position.z += k.velocity.z * dt;
      k.root.position.copyFrom(k.position);

      // Face player eerily while spinning/tilting key-blade!
      this.tmpToPlayer.set(
        playerPos.x - k.position.x,
        playerPos.y - k.position.y,
        playerPos.z - k.position.z
      );
      const distToPlayer = this.tmpToPlayer.length();
      k.yaw = Math.atan2(this.tmpToPlayer.x, this.tmpToPlayer.z);
      k.pitch = Math.sin(this.elapsed * 3.1 + i) * 0.22;
      k.roll = Math.cos(this.elapsed * 2.4 + i) * 0.32;
      k.root.rotation.set(k.pitch, k.yaw, k.roll);
      k.forward.set(Math.sin(k.yaw), 0, Math.cos(k.yaw));

      // Periodic eerie chant
      k.chantCooldown -= dt;
      if (k.chantCooldown <= 0 && distToPlayer < 420) {
        k.chantCooldown = k.isBoss ? 5.5 : 8.0 + Math.random() * 6.0;
        this.audio.playKeisChant(k.isBoss);
      }

      // Close-range Keis disorientation / power-grid flicker
      if (distToPlayer < (k.isBoss ? 32 : 18) && playerAlive) {
        this.glitchIntensity = Math.max(this.glitchIntensity, 0.72);
      }

      // Fire Jovian Key-Bolt projectiles at player
      k.fireCooldown -= dt;
      if (k.fireCooldown <= 0 && playerAlive && distToPlayer < 520 && distToPlayer > 14) {
        k.fireCooldown = k.isBoss ? 1.05 : 1.75 + Math.random() * 1.1;
        const volleyCount = k.isBoss ? 3 : 1;
        for (let vi = 0; vi < volleyCount; vi++) {
          const spread = k.isBoss ? (vi - 1) * 0.08 : (Math.random() - 0.5) * 0.07;
          const inv = 1 / distToPlayer;
          this.tmpFireDir
            .set(
              this.tmpToPlayer.x * inv + spread,
              this.tmpToPlayer.y * inv + (Math.random() - 0.5) * 0.04,
              this.tmpToPlayer.z * inv - spread
            )
            .normalize();
          this.tmpFireOrigin.set(
            k.position.x + this.tmpFireDir.x * (k.radius + 2.5),
            k.position.y + 3.0 + this.tmpFireDir.y * (k.radius + 2.5),
            k.position.z + this.tmpFireDir.z * (k.radius + 2.5)
          );
          this.ballistics.spawn({
            origin: this.tmpFireOrigin,
            direction: this.tmpFireDir,
            speed: k.isBoss ? 185 : 155,
            gravityScale: 0,
            damage: k.isBoss ? 65 : 38,
            headshotMult: 1.0,
            team: this.activeEnemyTeam,
            ownerId: k.id,
            weaponName: k.isBoss ? 'PRIME KEI KEY-BOLT' : 'KEI ENERGY BOLT',
            kind: 'bullet',
            splashRadius: k.isBoss ? 6.0 : 3.5,
            splashDamage: k.isBoss ? 55 : 30,
            vehicleDamageMult: 1.25,
            isPlayerOwned: false,
            tracerLengthScale: k.isBoss ? 2.8 : 2.1,
            maxAgeOverride: 3.5,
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
  };

  public getHudSnapshot(): JupiterHudSnapshot {
    if (this.phase === 'dormant') {
      return JupiterKeisEasterEgg.DORMANT_HUD_SNAPSHOT;
    }
    const boss = this.getBossKei();
    const s = this.liveHudSnapshot;
    s.visible = true;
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
    return s;
  }

  /** Debug / verification helper to immediately advance approach to encounter phase. */
  public debugForceApproach(targetApproach: number): void {
    this.approach = Math.max(0, Math.min(1, targetApproach));
    if (this.phase === 'dormant' && targetApproach > 0) {
      this.phase = 'approaching';
      this.setPlanetVisible(true);
    }
  }
}
