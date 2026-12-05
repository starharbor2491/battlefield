import {
  AbstractMesh,
  AnimationGroup,
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
  VertexData,
} from '@babylonjs/core';
import { AssetManager } from './AssetManager';
import { AudioManager } from './AudioManager';
import { HQ_SPAWNS, MAP_HALF, OBJECTIVES, Team, VehicleType } from './Config';
import { DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';
import { VFXSystem } from './VFXSystem';
import { HitTargetSoldier, HitTargetVehicle, WeaponBallistics } from './WeaponBallistics';

export interface VehicleInstance {
  id: string;
  name: string;
  type: VehicleType;
  homeTeam: Team;
  team: Team | null;
  root: TransformNode;
  turretNode: TransformNode | null;
  barrelNode: TransformNode | null;
  rotorDisc: Mesh | null;
  tailRotorDisc: Mesh | null;
  animations: AnimationGroup[];
  forwardAnim: AnimationGroup | null;
  meshes: AbstractMesh[];
  detailMeshes: AbstractMesh[];
  position: Vector3;
  velocity: Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  turretYaw: number; // world-relative yaw for tanks/jeeps
  turretPitch: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  wreckTimer: number;
  wreckSmoke: { dispose: () => void } | null;
  respawnTimer: number;
  spawnPos: Vector3;
  spawnYaw: number;
  radius: number;
  height: number;
  driverId: string | null; // 'player' | botId | null
  primaryCooldown: number;
  primaryReloadTime: number;
  secondaryCooldown: number;
  cmCooldown: number; // IR Smoke or Flares
  rocketsAmmo: number;
  maxRockets: number;
  hoverAssist: boolean;
  spottedUntil: number;
  isFirstPersonCam: boolean;
  isThermalOptic: boolean;
  lastAttackerId: string | null;
  lastWeaponName: string;
  savedMaterials: Map<AbstractMesh, any>;
  thermalMaterials: PBRMaterial[];
}

/**
 * Combined-Arms Vehicle Fleet:
 * - M1A2 Abrams (US) & T-90A (RU) Main Battle Tanks (sculpted beveled Chobham wedge turret, weathered Poly Haven PBR armor,
 *   tactical stencil markings, true-scale 120mm L/44 bore-evacuator cannon + Coax LMG, 1P Gunner Optic w/ FLIR Thermal, IR Smoke)
 * - M1161 Growler / GAZ Tigr Armored Jeeps (solid armored chassis + 4 wheels, dark smoked ballistic glass, .50 cal HMG w/ V-shield)
 * - AH-1Z Viper / Mi-28 Havoc Attack Helicopters (narrow tandem gunship silhouette, swept stub wings w/ 19-tube Hydra rocket pods
 *   & quad AGM-114 Hellfire missiles, chin 30mm gatling cannon, high-RPM motion-blur main & tail rotor discs, Hover Assist & Flares)
 * - Smoldering blackened wrecks linger 18s after destruction before vehicle respawn!
 */
export class VehicleSystem {
  public vehicles: VehicleInstance[] = [];
  private rotorDiscMat: StandardMaterial;
  private wreckCharMat: PBRMaterial;
  private thermalActive = false;

  constructor(
    private scene: Scene,
    private assets: AssetManager,
    private terrain: TerrainSystem,
    private destruction: DestructionSystem,
    private vfx: VFXSystem,
    private audio: AudioManager,
    private ballistics: WeaponBallistics,
    private shadowCasters: Mesh[]
  ) {
    this.rotorDiscMat = this.createRotorBlurMaterial();
    this.wreckCharMat = new PBRMaterial('veh_wreck_char_pbr', this.scene);
    this.wreckCharMat.albedoColor = new Color3(0.055, 0.052, 0.048);
    this.wreckCharMat.bumpTexture = this.assets.textures.armorNor;
    this.wreckCharMat.bumpTexture.level = 0.7;
    this.wreckCharMat.metallic = 0.25;
    this.wreckCharMat.roughness = 0.92;
    this.wreckCharMat.backFaceCulling = false;

    this.spawnInitialFleet();
  }

  /** High-RPM 4-blade swept aerodynamic rotor motion-blur disc with feathered safety tip band! */
  private createRotorBlurMaterial(): StandardMaterial {
    const tex = new DynamicTexture('heli_rotor_blur_tex', 256, this.scene, false);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 256, 256);
    const cx = 128;
    const cy = 128;

    // Subtle photographic swept rotor motion-blur disc + soft restrained tip-band feathering
    const ring = ctx.createRadialGradient(cx, cy, 12, cx, cy, 126);
    ring.addColorStop(0.0, 'rgba(18,22,24,0.0)');
    ring.addColorStop(0.14, 'rgba(20,24,26,0.20)');
    ring.addColorStop(0.84, 'rgba(18,22,24,0.24)');
    ring.addColorStop(0.92, 'rgba(196,178,108,0.22)');
    ring.addColorStop(0.97, 'rgba(20,24,26,0.14)');
    ring.addColorStop(1.0, 'rgba(20,24,26,0.0)');
    ctx.fillStyle = ring;
    ctx.beginPath();
    ctx.arc(cx, cy, 126, 0, Math.PI * 2);
    ctx.fill();

    // 4 high-contrast feathered swept composite rotor blade motion arcs (clearly readable against bright sky!)
    for (let i = 0; i < 4; i++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((i * Math.PI) / 2);
      for (let s = 0; s < 5; s++) {
        const a0 = -0.30 + s * 0.09;
        const a1 = a0 + 0.16;
        const alpha = 0.58 - Math.abs(s - 2) * 0.15;
        ctx.fillStyle = `rgba(14, 18, 22, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, 124, a0, a1);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
    tex.update();

    const mat = new StandardMaterial('heli_rotor_disc_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.opacityTexture = null; // Avoid RGB-luminance double-attenuation; use diffuseTexture alpha directly!
    mat.useAlphaFromDiffuseTexture = true;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.emissiveColor = new Color3(0.06, 0.068, 0.075);
    mat.specularColor = new Color3(0.28, 0.28, 0.28);
    return mat;
  }

  /** Creates a weathered US/RU military tactical stencil decal matched seamlessly to the tank armor hue! */
  private createTankStencilMaterial(id: string, homeTeam: Team): PBRMaterial {
    const tex = new DynamicTexture(`tank_stencil_${id}`, { width: 256, height: 128 }, this.scene, false);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.fillStyle = homeTeam === 'US' ? '#7d6f55' : '#434f38';
    ctx.fillRect(0, 0, 256, 128);
    // Subtle battlefield dust & grime mottling so panel blends seamlessly into weathered armor
    for (let i = 0; i < 180; i++) {
      const gx = (i * 73) % 256;
      const gy = (i * 41) % 128;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(32,26,18,0.16)' : 'rgba(155,140,112,0.10)';
      ctx.fillRect(gx, gy, 5, 3);
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, 248, 120);
    // Iconic Battlefield US Inverted Chevron (`^`) + Callsign `A-12` or RU Tactical Guard Number `407`
    ctx.fillStyle = homeTeam === 'US' ? 'rgba(20, 18, 16, 0.84)' : 'rgba(220, 216, 202, 0.80)';
    if (homeTeam === 'US') {
      ctx.beginPath();
      ctx.moveTo(46, 94);
      ctx.lineTo(78, 30);
      ctx.lineTo(110, 94);
      ctx.lineTo(94, 94);
      ctx.lineTo(78, 58);
      ctx.lineTo(62, 94);
      ctx.closePath();
      ctx.fill();
      ctx.font = 'bold 46px monospace';
      ctx.fillText('A-12', 124, 82);
    } else {
      ctx.font = 'bold 54px monospace';
      ctx.fillText('407', 74, 84);
    }
    tex.update();

    const mat = new PBRMaterial(`tank_stencil_mat_${id}`, this.scene);
    mat.albedoTexture = tex;
    mat.albedoColor = new Color3(0.88, 0.84, 0.78);
    mat.bumpTexture = this.assets.textures.armorNor;
    mat.bumpTexture.level = 0.55;
    mat.metallic = 0.16;
    mat.roughness = 0.74;
    mat.backFaceCulling = false;
    return mat;
  }

  private spawnInitialFleet(): void {
    // US Fleet (Main HQ + near Objective A)
    this.createVehicle('us_tank_1', 'M1A2 ABRAMS', 'tank', 'US', HQ_SPAWNS.US.x + 12, HQ_SPAWNS.US.z + 6, Math.PI * 0.25);
    this.createVehicle('us_tank_2', 'M1A2 ABRAMS', 'tank', 'US', OBJECTIVES[0].x - 16, OBJECTIVES[0].z - 14, Math.PI * 0.22);
    this.createVehicle('us_jeep_1', 'M1161 GROWLER', 'jeep', 'US', HQ_SPAWNS.US.x + 6, HQ_SPAWNS.US.z + 18, Math.PI * 0.28);
    this.createVehicle('us_heli_1', 'AH-1Z VIPER', 'helicopter', 'US', HQ_SPAWNS.US.x - 14, HQ_SPAWNS.US.z + 14, Math.PI * 0.25);

    // RU Fleet (RU HQ + Objective E)
    this.createVehicle('ru_tank_1', 'T-90A MBT', 'tank', 'RU', HQ_SPAWNS.RU.x - 12, HQ_SPAWNS.RU.z - 6, -Math.PI * 0.75);
    this.createVehicle('ru_tank_2', 'T-90A MBT', 'tank', 'RU', OBJECTIVES[4].x + 18, OBJECTIVES[4].z + 14, -Math.PI * 0.75);
    this.createVehicle('ru_jeep_1', 'GAZ TIGR 4X4', 'jeep', 'RU', HQ_SPAWNS.RU.x - 6, HQ_SPAWNS.RU.z - 18, -Math.PI * 0.72);
    this.createVehicle('ru_heli_1', 'MI-28 HAVOC', 'helicopter', 'RU', HQ_SPAWNS.RU.x + 14, HQ_SPAWNS.RU.z - 14, -Math.PI * 0.75);
  }

  /**
   * Safely generates triplanar box-projected UVs on vehicle meshes WITHOUT ever disposing
   * a shared glTF binary chunk `Buffer` (which previously caused `jeep.glb` body & wheels to vanish!).
   * Clones geometry via `VertexData.ExtractFromMesh` into fresh buffers & clears stale tangents!
   */
  private applyBoxProjectedUVs(mesh: Mesh, tileScale = 0.45): void {
    const pos = mesh.getVerticesData(VertexBuffer.PositionKind);
    const norm = mesh.getVerticesData(VertexBuffer.NormalKind);
    if (!pos || !norm) return;
    const count = pos.length / 3;
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const px = pos[i * 3];
      const py = pos[i * 3 + 1];
      const pz = pos[i * 3 + 2];
      const ax = Math.abs(norm[i * 3]);
      const ay = Math.abs(norm[i * 3 + 1]);
      const az = Math.abs(norm[i * 3 + 2]);
      if (ay >= ax && ay >= az) {
        uvs[i * 2] = px * tileScale;
        uvs[i * 2 + 1] = pz * tileScale;
      } else if (ax >= az) {
        uvs[i * 2] = pz * tileScale;
        uvs[i * 2 + 1] = py * tileScale;
      } else {
        uvs[i * 2] = px * tileScale;
        uvs[i * 2 + 1] = py * tileScale;
      }
    }

    // If mesh already has an existing UV buffer (like glTF models sharing buffer 0),
    // extract a clean independent VertexData copy so replacing UVs NEVER disposes POSITION/NORMAL!
    if (mesh.isVerticesDataPresent(VertexBuffer.UVKind)) {
      const vd = VertexData.ExtractFromMesh(mesh, true, true);
      vd.uvs = uvs;
      vd.tangents = null; // Force fresh bump tangents matching our new box-projected UVs!
      mesh.makeGeometryUnique();
      vd.applyToMesh(mesh, false);
    } else {
      mesh.setVerticesData(VertexBuffer.UVKind, uvs, false);
    }
    mesh.refreshBoundingInfo(true);
  }

  /** Builds a custom beveled trapezoidal Chobham armor prism (true sloped M1A2 turret silhouette, zero flat cube!) */
  private createSlopedArmorBlock(
    name: string,
    bottomW: number,
    topW: number,
    height: number,
    bottomD: number,
    topD: number,
    frontSlantZ = 0,
    rearSlantZ = 0
  ): Mesh {
    const bw = bottomW * 0.5;
    const tw = topW * 0.5;
    const bd = bottomD * 0.5;
    const td = topD * 0.5;
    const h = height;

    // 8 vertices of a sloped trapezoidal armored turret hull
    const v = [
      [-bw, 0, -bd],                 // 0: bottom-left-rear
      [bw, 0, -bd],                  // 1: bottom-right-rear
      [bw, 0, bd],                   // 2: bottom-right-front
      [-bw, 0, bd],                  // 3: bottom-left-front
      [-tw, h, -td + rearSlantZ],    // 4: top-left-rear
      [tw, h, -td + rearSlantZ],     // 5: top-right-rear
      [tw, h, td + frontSlantZ],     // 6: top-right-front
      [-tw, h, td + frontSlantZ],    // 7: top-left-front
    ];
    // 6 quads = 12 triangles (outward facing, flat-faceted armor normals per face!)
    const faces = [
      [4, 7, 6, 5], // top
      [0, 1, 2, 3], // bottom
      [3, 2, 6, 7], // front glacis
      [1, 0, 4, 5], // rear plate
      [0, 3, 7, 4], // left sloped cheek
      [2, 1, 5, 6], // right sloped cheek
    ];
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    let idx = 0;
    for (const [a, b, c, d] of faces) {
      positions.push(...v[a], ...v[b], ...v[c], ...v[d]);
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      indices.push(idx, idx + 1, idx + 2, idx, idx + 2, idx + 3);
      idx += 4;
    }
    const normals: number[] = [];
    VertexData.ComputeNormals(positions, indices, normals);
    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.uvs = uvs;
    const mesh = new Mesh(name, this.scene);
    vd.applyToMesh(mesh, false);
    return mesh;
  }

  private createVehicle(
    id: string,
    name: string,
    type: VehicleType,
    homeTeam: Team,
    x: number,
    z: number,
    yaw: number
  ): void {
    const modelKey =
      type === 'tank' ? (homeTeam === 'US' ? 'tank_us' : 'tank_ru') : type === 'jeep' ? 'jeep' : 'helicopter';
    const inst = this.assets.instantiate(modelKey, `veh_${id}`, true);
    if (!inst) return;

    const root = new TransformNode(`veh_master_${id}`, this.scene);
    const modelWrap = inst.root;
    modelWrap.parent = root;

    // Normalize vehicle scale & forward orientation so +Z is ALWAYS nose/front!
    const targetLen = type === 'tank' ? 7.8 : type === 'jeep' ? 4.8 : 14.2;
    const rotY = type === 'tank' ? -Math.PI * 0.5 : 0;
    this.assets.normalizeTransform(modelWrap, { targetLength: targetLen, rotY, groundAtZero: true });

    // Sleek narrow tandem-cockpit attack gunship proportion for AH-1Z Viper / Mi-28 Havoc!
    if (type === 'helicopter') {
      modelWrap.scaling.x *= 0.56;
      modelWrap.scaling.y *= 0.86;
    }

    // Dedicated gritty weathered military PBR materials (double-sided so glTF handedness NEVER culls hull!)
    const hullMat = new PBRMaterial(`veh_hull_pbr_${id}`, this.scene);
    // Use bright neutral grit concreteDiff for US Desert-Tan armor so albedoColor renders true NATO Desert Tan (not muddy brown)!
    hullMat.albedoTexture =
      homeTeam === 'US' && type !== 'helicopter'
        ? this.assets.textures.concreteDiff
        : type === 'helicopter'
        ? this.assets.textures.steelDiff
        : this.assets.textures.armorDiff;
    hullMat.bumpTexture = type === 'helicopter' ? this.assets.textures.steelNor : this.assets.textures.armorNor;
    hullMat.bumpTexture.level = 0.72;
    // Matte CARC military paint on gunships & armor (kills white specular sun-glare blowout on AH-1Z stub wings!)
    hullMat.metallic = type === 'helicopter' ? 0.15 : 0.16;
    hullMat.roughness = type === 'helicopter' ? 0.80 : 0.68;
    hullMat.specularIntensity = type === 'helicopter' ? 0.24 : 0.36;
    hullMat.environmentIntensity = type === 'helicopter' ? 0.66 : 0.88;
    hullMat.backFaceCulling = false;
    if (homeTeam === 'US') {
      hullMat.albedoColor =
        type === 'tank'
          ? new Color3(0.84, 0.74, 0.55) // Authentic US M1A2 Abrams Weathered NATO Desert Tan!
          : type === 'jeep'
          ? new Color3(0.72, 0.66, 0.48) // US M1161 Growler Desert-Olive CARC Paint
          : new Color3(0.37, 0.41, 0.38); // AH-1Z Matte USMC Tactical Slate-Olive
    } else {
      hullMat.albedoColor =
        type === 'tank'
          ? new Color3(0.42, 0.50, 0.34) // Authentic RU T-90A Weathered Forest Olive
          : type === 'jeep'
          ? new Color3(0.40, 0.48, 0.34) // RU GAZ Tigr Tactical Olive
          : new Color3(0.30, 0.34, 0.31); // Mi-28 Matte Charcoal-Olive
    }

    const darkTrimMat = new PBRMaterial(`veh_trim_pbr_${id}`, this.scene);
    darkTrimMat.albedoTexture = this.assets.textures.steelDiff;
    darkTrimMat.albedoColor = new Color3(0.22, 0.24, 0.26);
    darkTrimMat.bumpTexture = this.assets.textures.steelNor;
    darkTrimMat.bumpTexture.level = 0.55;
    darkTrimMat.metallic = 0.45;
    darkTrimMat.roughness = 0.56;
    darkTrimMat.environmentIntensity = 0.82;
    darkTrimMat.backFaceCulling = false;

    const trackTireMat = new PBRMaterial(`veh_track_pbr_${id}`, this.scene);
    trackTireMat.albedoTexture = this.assets.textures.steelDiff;
    trackTireMat.albedoColor = new Color3(0.14, 0.14, 0.145);
    trackTireMat.bumpTexture = this.assets.textures.steelNor;
    trackTireMat.bumpTexture.level = 0.65;
    trackTireMat.metallic = type === 'tank' ? 0.38 : 0.08;
    trackTireMat.roughness = 0.84;
    trackTireMat.environmentIntensity = 0.78;
    trackTireMat.backFaceCulling = false;

    const glassMat = new PBRMaterial(`veh_glass_pbr_${id}`, this.scene);
    glassMat.albedoColor = new Color3(0.04, 0.055, 0.065);
    glassMat.metallic = 0.28;
    glassMat.roughness = 0.16;
    glassMat.environmentIntensity = 0.55;
    glassMat.backFaceCulling = false;

    const tailLightMat = new PBRMaterial(`veh_tail_pbr_${id}`, this.scene);
    tailLightMat.albedoColor = new Color3(0.42, 0.04, 0.02);
    tailLightMat.emissiveColor = new Color3(0.32, 0.035, 0.015);
    tailLightMat.roughness = 0.35;

    const savedMaterials = new Map<AbstractMesh, any>();

    for (const m of inst.meshes) {
      m.receiveShadows = true;
      m.isPickable = true;
      m.alwaysSelectAsActiveMesh = false;
      if (m instanceof Mesh && m.getTotalVertices() > 0) {
        const mn = m.name.toLowerCase();
        const matName = (m.material?.name ?? '').toLowerCase();
        if (type === 'tank') {
          if (mn.includes('tank_gun') || mn.includes('tank_turret')) {
            // Hide legacy stubby GLB gun & flat octagon turret in favor of our sculpted beveled Chobham turret + 120mm L/44 cannon!
            m.setEnabled(false);
            continue;
          }
          this.applyBoxProjectedUVs(m, 0.55);
          if (mn.includes('track') || matName.includes('wheel')) {
            m.material = trackTireMat;
          } else if (matName.includes('dark')) {
            m.material = darkTrimMat;
          } else {
            m.material = hullMat;
          }
        } else if (type === 'jeep') {
          this.applyBoxProjectedUVs(m, 0.65);
          if (mn.includes('wheel')) {
            m.material = trackTireMat;
          } else {
            m.material = hullMat;
          }
        } else if (type === 'helicopter') {
          if (mn.includes('propellar') || mn.includes('backrotor')) {
            // Hide frozen solid static rotor sticks — replaced by high-RPM spinning aerodynamic motion-blur rotor discs!
            m.setEnabled(false);
            continue;
          }
          if (mn.includes('window') || matName.includes('window')) {
            m.material = glassMat;
          } else {
            m.material = hullMat;
          }
        }
        if (type === 'jeep' ? !mn.includes('wheel') : type === 'helicopter' ? !mn.includes('window') : false) {
          this.shadowCasters.push(m);
        }
        savedMaterials.set(m, m.material);
      }
    }

    // Stop unused helicopter static rotor AnimationGroups once at spawn (our blur rotorDisc handles rotation!)
    if (type === 'helicopter') {
      for (const ag of inst.animationGroups) ag.stop();
    }

    let turretNode: TransformNode | null = null;
    let barrelNode: TransformNode | null = null;
    let rotorDisc: Mesh | null = null;
    let tailRotorDisc: Mesh | null = null;
    const allVehMeshes: AbstractMesh[] = [];
    const detailMeshes: AbstractMesh[] = [];

    if (type === 'jeep') {
      // Merge static jeep.glb 6 primitives cleanly into 2 draw calls (armored body + 4 tires)!
      this.assets.forceUpdateHierarchy(root);
      const invRoot = root.getWorldMatrix().clone().invert();
      const bodyParts: Mesh[] = [];
      const wheelParts: Mesh[] = [];
      for (const m of inst.meshes) {
        if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
        m.computeWorldMatrix(true);
        const relMat = m.getWorldMatrix().multiply(invRoot);
        const srcVd = VertexData.ExtractFromMesh(m, true, true);
        if (!srcVd.positions || srcVd.positions.length === 0) continue;
        const pos = new Float32Array(srcVd.positions);
        const vCount = pos.length / 3;
        const idx =
          srcVd.indices && srcVd.indices.length > 0
            ? Array.from(srcVd.indices)
            : Array.from({ length: vCount }, (_, i) => i);
        const nrm =
          srcVd.normals && srcVd.normals.length === pos.length
            ? new Float32Array(srcVd.normals)
            : (() => {
                const cn: number[] = [];
                VertexData.ComputeNormals(pos, idx, cn);
                return new Float32Array(cn);
              })();
        const cleanVd = new VertexData();
        cleanVd.positions = pos;
        cleanVd.indices = idx;
        cleanVd.normals = nrm;
        cleanVd.uvs = new Float32Array(vCount * 2);
        cleanVd.transform(relMat);
        const part = new Mesh(`${m.name}_bake`, this.scene);
        cleanVd.applyToMesh(part, false);
        const lname = m.name.toLowerCase();
        if (lname.includes('wheel')) {
          // Bold military off-road tires: widen stance (+0.20m per side) & scale radius 1.14x while grounded cleanly at Y=0!
          if (lname.includes('left') || lname.includes('right')) {
            const wPos = part.getVerticesData(VertexBuffer.PositionKind);
            if (wPos) {
              let avgX = 0;
              let avgY = 0;
              let avgZ = 0;
              let minY = Infinity;
              const nVerts = wPos.length / 3;
              for (let wi = 0; wi < wPos.length; wi += 3) {
                avgX += wPos[wi];
                avgY += wPos[wi + 1];
                avgZ += wPos[wi + 2];
                if (wPos[wi + 1] < minY) minY = wPos[wi + 1];
              }
              avgX /= nVerts;
              avgY /= nVerts;
              avgZ /= nVerts;
              const shiftX = avgX >= 0 ? 0.20 : -0.20;
              let newMinY = Infinity;
              for (let wi = 0; wi < wPos.length; wi += 3) {
                wPos[wi] = avgX + (wPos[wi] - avgX) * 1.28 + shiftX;
                wPos[wi + 1] = avgY + (wPos[wi + 1] - avgY) * 1.14;
                wPos[wi + 2] = avgZ + (wPos[wi + 2] - avgZ) * 1.14;
                if (wPos[wi + 1] < newMinY) newMinY = wPos[wi + 1];
              }
              const liftFix = minY - newMinY;
              for (let wi = 0; wi < wPos.length; wi += 3) {
                wPos[wi + 1] += liftFix;
              }
              part.setVerticesData(VertexBuffer.PositionKind, wPos, false);
            }
          }
          wheelParts.push(part);
        } else {
          // Lift military off-road suspension chassis +0.14m so chunky wheels & wheel arches clearly read!
          const bPos = part.getVerticesData(VertexBuffer.PositionKind);
          if (bPos) {
            for (let bi = 1; bi < bPos.length; bi += 3) bPos[bi] += 0.14;
            part.setVerticesData(VertexBuffer.PositionKind, bPos, false);
          }
          bodyParts.push(part);
        }
        const sIdx = this.shadowCasters.indexOf(m);
        if (sIdx >= 0) this.shadowCasters.splice(sIdx, 1);
        savedMaterials.delete(m);
      }
      modelWrap.dispose();
      for (const [parts, mat, sfx, castShadow] of [
        [bodyParts, hullMat, 'body_mrg', true],
        [wheelParts, trackTireMat, 'wheels_mrg', false],
      ] as [Mesh[], PBRMaterial, string, boolean][]) {
        const mrg = parts.length > 0 ? Mesh.MergeMeshes(parts, true, true, undefined, false, false) : null;
        if (mrg) {
          mrg.name = `${id}_${sfx}`;
          this.applyBoxProjectedUVs(mrg, 0.65);
          mrg.material = mat;
          mrg.parent = root;
          mrg.receiveShadows = true;
          mrg.isPickable = true;
          mrg.alwaysSelectAsActiveMesh = false;
          if (castShadow) this.shadowCasters.push(mrg);
          savedMaterials.set(mrg, mat);
          allVehMeshes.push(mrg);
        }
      }
    } else {
      allVehMeshes.push(...inst.meshes);
    }

    if (type === 'tank') {
      // Dedicated rotating turret pivot at turret ring center (0, 1.72, 0.10)
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 1.72, 0.10);
      turretNode.parent = root;

      // Dedicated gun-elevation trunnion pivot so the 120mm L/44 cannon dynamically elevates & depresses!
      barrelNode = new TransformNode(`${id}_barrel_pivot`, this.scene);
      barrelNode.position.set(0, 0.50, 2.02);
      barrelNode.parent = turretNode;

      // Detailed M1A2/T-90A Rear Louvered Gas-Turbine Exhaust Grille, Armored Engine Deck Louvres, Chobham Skirts & Blackout Taillights!
      const hullDark: Mesh[] = [];
      const hullArmor: Mesh[] = [];
      const hullLights: Mesh[] = [];

      // Armored top engine-deck cooling intake grilles (breaks up smooth rear hull top cleanly!)
      for (const side of [-0.76, 0.76]) {
        const deckFrame = MeshBuilder.CreateBox(`${id}_ed_f_${side}`, { width: 1.06, height: 0.08, depth: 1.15 }, this.scene);
        deckFrame.position.set(side, 1.70, -2.72);
        hullArmor.push(deckFrame);

        const deckGrid = MeshBuilder.CreateBox(`${id}_ed_g_${side}`, { width: 0.90, height: 0.09, depth: 0.96 }, this.scene);
        deckGrid.position.set(side, 1.71, -2.72);
        hullDark.push(deckGrid);
      }

      // Armor surround frame around rear turbine exhaust bay
      const exTop = MeshBuilder.CreateBox(`${id}_ex_top`, { width: 2.20, height: 0.10, depth: 0.16 }, this.scene);
      exTop.position.set(0, 1.56, -3.70);
      hullArmor.push(exTop);
      const exBot = MeshBuilder.CreateBox(`${id}_ex_bot`, { width: 2.20, height: 0.10, depth: 0.16 }, this.scene);
      exBot.position.set(0, 0.90, -3.70);
      hullArmor.push(exBot);

      // Recessed dark turbine plenum backing
      const exhaustBack = MeshBuilder.CreateBox(`${id}_ex_back`, { width: 2.04, height: 0.58, depth: 0.08 }, this.scene);
      exhaustBack.position.set(0, 1.23, -3.66);
      hullDark.push(exhaustBack);

      // 5 angled metallic exhaust louver slats + 3 vertical armored grille ribs!
      for (let lv = 0; lv < 5; lv++) {
        const slat = MeshBuilder.CreateBox(`${id}_ex_slat_${lv}`, { width: 2.02, height: 0.055, depth: 0.14 }, this.scene);
        slat.position.set(0, 0.99 + lv * 0.12, -3.73);
        slat.rotation.x = 0.44;
        hullArmor.push(slat);
      }
      for (const vx of [-0.68, 0, 0.68]) {
        const rib = MeshBuilder.CreateBox(`${id}_ex_rib_${vx}`, { width: 0.08, height: 0.62, depth: 0.15 }, this.scene);
        rib.position.set(vx, 1.23, -3.72);
        hullArmor.push(rib);
      }

      for (const side of [-1, 1]) {
        // Heavy armored side Chobham track skirts
        const skirt = MeshBuilder.CreateBox(`${id}_skirt_${side}`, { width: 0.14, height: 0.72, depth: 6.4 }, this.scene);
        skirt.position.set(side * 1.92, 1.02, -0.10);
        hullArmor.push(skirt);

        const flap = MeshBuilder.CreateBox(`${id}_flap_${side}`, { width: 0.72, height: 0.36, depth: 0.08 }, this.scene);
        flap.position.set(side * 1.48, 0.84, -3.74);
        hullDark.push(flap);

        // Heavy welded rear recovery tow shackle bracket
        const shackle = MeshBuilder.CreateTorus(`${id}_tow_${side}`, { diameter: 0.24, thickness: 0.06, tessellation: 10 }, this.scene);
        shackle.position.set(side * 1.15, 0.76, -3.78);
        hullDark.push(shackle);

        // Recessed armored blackout slit taillight housing (compact realistic slit, zero toy red blocks!)
        const housing = MeshBuilder.CreateBox(`${id}_tlh_${side}`, { width: 0.26, height: 0.11, depth: 0.08 }, this.scene);
        housing.position.set(side * 1.44, 1.42, -3.73);
        hullDark.push(housing);

        const tlight = MeshBuilder.CreateBox(`${id}_tl_${side}`, { width: 0.12, height: 0.036, depth: 0.03 }, this.scene);
        tlight.position.set(side * 1.44, 1.42, -3.765);
        hullLights.push(tlight);
      }

      // Sculpted Beveled M1A2 Abrams / T-90A Sloped Chobham Wedge Turret (ZERO boxy cubes!)
      const turretArmor: Mesh[] = [];
      const turretDark: Mesh[] = [];
      const barrelArmor: Mesh[] = [];
      const barrelDark: Mesh[] = [];

      // 1. Sloped main turret body (wider base tapering cleanly upward with angled rear bustle!)
      const mainTurret = this.createSlopedArmorBlock(`${id}_tmain`, 2.86, 2.22, 0.86, 3.45, 2.85, -0.25, 0.18);
      mainTurret.position.set(0, 0.04, -0.15);
      turretArmor.push(mainTurret);

      // 2. Angular forward Chobham wedge cheeks meeting cleanly at armored mantlet
      for (const side of [-1, 1]) {
        const cheek = this.createSlopedArmorBlock(`${id}_tcheek_${side}`, 1.02, 0.78, 0.80, 1.55, 1.15, -0.18, 0.08);
        cheek.position.set(side * 0.76, 0.06, 1.52);
        cheek.rotation.y = side * -0.38;
        turretArmor.push(cheek);

        // Side turret stowage sponson bins
        const bin = this.createSlopedArmorBlock(`${id}_tbin_${side}`, 0.34, 0.24, 0.50, 1.85, 1.65, 0, 0);
        bin.position.set(side * 1.44, 0.22, -0.68);
        turretArmor.push(bin);

        // Twin 4-tube M250 smoke grenade discharger banks
        const pod = MeshBuilder.CreateBox(`${id}_smk_${side}`, { width: 0.20, height: 0.22, depth: 0.44 }, this.scene);
        pod.position.set(side * 1.38, 0.56, 0.82);
        pod.rotation.set(-0.35, side * 0.34, 0);
        turretDark.push(pod);

        // Open-frame rear steel bustle rack side struts
        const bSide = MeshBuilder.CreateCylinder(`${id}_bside_${side}`, { diameter: 0.06, height: 0.78, tessellation: 8 }, this.scene);
        bSide.rotation.x = Math.PI * 0.5;
        bSide.position.set(side * 1.06, 0.56, -2.18);
        turretDark.push(bSide);

        // Slender twin tactical whip antennas rising cleanly from turret rear
        const ant = MeshBuilder.CreateCylinder(`${id}_ant_${side}`, { diameterTop: 0.016, diameterBottom: 0.036, height: 2.45, tessellation: 6 }, this.scene);
        ant.position.set(side * 0.96, 1.98, -1.78);
        ant.rotation.x = -0.10;
        turretDark.push(ant);
      }

      // Open bustle rack rear rails + cylindrical rolled canvas tarp stowage
      for (const by of [0.36, 0.68]) {
        const bRear = MeshBuilder.CreateCylinder(`${id}_brear_${by}`, { diameter: 0.055, height: 2.16, tessellation: 8 }, this.scene);
        bRear.rotation.z = Math.PI * 0.5;
        bRear.position.set(0, by, -2.54);
        turretDark.push(bRear);
      }
      const tarpRoll = MeshBuilder.CreateCylinder(`${id}_tarp_roll`, { diameter: 0.38, height: 1.52, tessellation: 12 }, this.scene);
      tarpRoll.rotation.z = Math.PI * 0.5;
      tarpRoll.position.set(0, 0.56, -2.14);
      turretDark.push(tarpRoll);

      // Elevating 120mm L/44 Gun Assembly in `barrelNode` local space (origin at trunnion (0, 0.50, 2.02)!)
      const mantlet = this.createSlopedArmorBlock(`${id}_mantlet`, 0.96, 0.84, 0.56, 0.76, 0.60, -0.06, 0);
      mantlet.position.set(0, -0.28, 0);
      barrelArmor.push(mantlet);

      const mainBarrel = MeshBuilder.CreateCylinder(
        `${id}_120mm_barrel`,
        { diameterTop: 0.26, diameterBottom: 0.35, height: 5.45, tessellation: 16 },
        this.scene
      );
      mainBarrel.rotation.x = Math.PI * 0.5;
      mainBarrel.position.set(0, 0.0, 2.74);
      barrelArmor.push(mainBarrel);

      // Iconic chamfered mid-barrel bore evacuator / fume extractor drum + dark thermal shroud clamp bands
      const evac = MeshBuilder.CreateCylinder(
        `${id}_bore_evac`,
        { diameter: 0.50, height: 1.24, tessellation: 16 },
        this.scene
      );
      evac.rotation.x = Math.PI * 0.5;
      evac.position.set(0, 0.0, 1.86);
      barrelArmor.push(evac);

      for (const bz of [0.93, 3.43, 4.43]) {
        const band = MeshBuilder.CreateCylinder(`${id}_bband_${bz}`, { diameter: 0.34, height: 0.14, tessellation: 14 }, this.scene);
        band.rotation.x = Math.PI * 0.5;
        band.position.set(0, 0.0, bz);
        barrelDark.push(band);
      }

      // Dark anodized muzzle reference crown
      const muzzleRing = MeshBuilder.CreateCylinder(
        `${id}_muzzle_ring`,
        { diameter: 0.31, height: 0.32, tessellation: 14 },
        this.scene
      );
      muzzleRing.rotation.x = Math.PI * 0.5;
      muzzleRing.position.set(0, 0.0, 5.40);
      barrelDark.push(muzzleRing);

      // Detailed Armored Commander Cupola & Loader Hatch with beveled rims + recessed vision periscopes (zero plain tin cans!)
      const cupolaBase = MeshBuilder.CreateCylinder(`${id}_cupola`, { diameterTop: 0.72, diameterBottom: 0.86, height: 0.14, tessellation: 14 }, this.scene);
      cupolaBase.position.set(0.56, 0.94, -0.35);
      turretArmor.push(cupolaBase);
      const cupolaRing = MeshBuilder.CreateTorus(`${id}_cupola_ring`, { diameter: 0.74, thickness: 0.065, tessellation: 16 }, this.scene);
      cupolaRing.position.set(0.56, 1.02, -0.35);
      turretDark.push(cupolaRing);
      for (let pv = 0; pv < 6; pv++) {
        const pa = (pv * Math.PI * 2) / 6;
        const peris = MeshBuilder.CreateBox(`${id}_cperis_${pv}`, { width: 0.14, height: 0.075, depth: 0.09 }, this.scene);
        peris.position.set(0.56 + Math.sin(pa) * 0.36, 0.98, -0.35 + Math.cos(pa) * 0.36);
        peris.rotation.y = pa;
        turretDark.push(peris);
      }

      const loaderHatch = MeshBuilder.CreateCylinder(`${id}_loader_hatch`, { diameterTop: 0.64, diameterBottom: 0.74, height: 0.10, tessellation: 14 }, this.scene);
      loaderHatch.position.set(-0.56, 0.92, -0.40);
      turretArmor.push(loaderHatch);
      const loaderRim = MeshBuilder.CreateTorus(`${id}_loader_rim`, { diameter: 0.66, thickness: 0.055, tessellation: 16 }, this.scene);
      loaderRim.position.set(-0.56, 0.98, -0.40);
      turretDark.push(loaderRim);
      const loaderHinge = MeshBuilder.CreateBox(`${id}_loader_hinge`, { width: 0.24, height: 0.09, depth: 0.12 }, this.scene);
      loaderHinge.position.set(-0.56, 0.98, -0.74);
      turretDark.push(loaderHinge);

      const citv = MeshBuilder.CreateCylinder(`${id}_citv`, { diameterTop: 0.30, diameterBottom: 0.38, height: 0.30, tessellation: 12 }, this.scene);
      citv.position.set(-0.64, 1.00, 0.40);
      turretDark.push(citv);

      const cmdPost = MeshBuilder.CreateCylinder(`${id}_cmd_post`, { diameter: 0.08, height: 0.32, tessellation: 8 }, this.scene);
      cmdPost.position.set(0.56, 1.18, -0.15);
      turretDark.push(cmdPost);

      const cmdHmg = MeshBuilder.CreateCylinder(`${id}_cmd_hmg`, { diameter: 0.072, height: 1.22, tessellation: 10 }, this.scene);
      cmdHmg.rotation.x = Math.PI * 0.5;
      cmdHmg.position.set(0.56, 1.32, 0.42);
      turretDark.push(cmdHmg);

      // Tactical military Combat Identification Panel (CIP) stencil (`^ A-12` or `407`) on rear bustle rack!
      const stencilMat = this.createTankStencilMaterial(id, homeTeam);
      const stencilPlate = MeshBuilder.CreatePlane(`${id}_stencil_rear`, { width: 1.08, height: 0.48 }, this.scene);
      stencilPlate.position.set(0, 0.52, -2.59);
      stencilPlate.rotation.y = 0; // Plane default front faces -Z -> reads crisp left-to-right (`^ A-12`)!
      stencilPlate.material = stencilMat;
      stencilPlate.parent = turretNode;
      stencilPlate.receiveShadows = true;
      stencilPlate.alwaysSelectAsActiveMesh = false;
      savedMaterials.set(stencilPlate, stencilMat);
      allVehMeshes.push(stencilPlate);
      detailMeshes.push(stencilPlate);

      const mergeGroups: [Mesh[], PBRMaterial, TransformNode, string][] = [
        [hullArmor, hullMat, root, `${id}_hull_armor`],
        [hullDark, darkTrimMat, root, `${id}_hull_dark`],
        [hullLights, tailLightMat, root, `${id}_hull_lights`],
        [turretArmor, hullMat, turretNode, `${id}_turret_armor`],
        [turretDark, darkTrimMat, turretNode, `${id}_turret_dark`],
        [barrelArmor, hullMat, barrelNode, `${id}_barrel_armor`],
        [barrelDark, darkTrimMat, barrelNode, `${id}_barrel_dark`],
      ];
      for (const [parts, mat, parent, mName] of mergeGroups) {
        const mrg = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
        if (mrg) {
          mrg.name = mName;
          if (mat === hullMat || mat === darkTrimMat) this.applyBoxProjectedUVs(mrg, 0.45);
          mrg.material = mat;
          mrg.parent = parent;
          mrg.receiveShadows = true;
          mrg.alwaysSelectAsActiveMesh = false;
          if (mName.endsWith('_turret_armor')) {
            this.shadowCasters.push(mrg);
          }
          if (mName.endsWith('_hull_dark') || mName.endsWith('_hull_lights') || mName.endsWith('_turret_dark') || mName.endsWith('_barrel_dark')) {
            detailMeshes.push(mrg);
          }
          savedMaterials.set(mrg, mat);
          allVehMeshes.push(mrg);
        }
      }
    } else if (type === 'jeep') {
      // Tactical Armored Jeep Kitbash lifted +0.14m on off-road suspension with tailgate trim, jerry-can, proud spare rim & sleek HMG turret!
      const jeepDark: Mesh[] = [];
      const jeepHull: Mesh[] = [];
      const jeepLights: Mesh[] = [];
      const jeepGlass: Mesh[] = [];

      const winFrame = MeshBuilder.CreateBox(`${id}_wframe`, { width: 1.62, height: 0.50, depth: 0.08 }, this.scene);
      winFrame.position.set(0, 1.86, -1.94);
      winFrame.rotation.x = -0.14;
      jeepDark.push(winFrame);

      const rearWin = MeshBuilder.CreateBox(`${id}_rwin`, { width: 1.48, height: 0.38, depth: 0.08 }, this.scene);
      rearWin.position.set(0, 1.86, -1.97);
      rearWin.rotation.x = -0.14;
      jeepGlass.push(rearWin);

      // Recessed rear tailgate door seam rails + heavy vertical door hinges + rear-left military jerry-can & bracket!
      const tgTop = MeshBuilder.CreateBox(`${id}_tg_top`, { width: 1.68, height: 0.06, depth: 0.06 }, this.scene);
      tgTop.position.set(0, 1.54, -2.18);
      jeepDark.push(tgTop);
      for (const side of [-1, 1]) {
        const tgSide = MeshBuilder.CreateBox(`${id}_tg_side_${side}`, { width: 0.06, height: 0.82, depth: 0.06 }, this.scene);
        tgSide.position.set(side * 0.82, 1.15, -2.18);
        jeepDark.push(tgSide);
      }
      for (const hy of [0.96, 1.38]) {
        const hinge = MeshBuilder.CreateBox(`${id}_tg_hinge_${hy}`, { width: 0.14, height: 0.08, depth: 0.10 }, this.scene);
        hinge.position.set(0.84, hy, -2.22);
        jeepDark.push(hinge);
      }
      // Side-rear military 20L fuel jerry-can + tie-down strap bracket on left rear quarter!
      const jerryCan = MeshBuilder.CreateBox(`${id}_jerry_can`, { width: 0.36, height: 0.48, depth: 0.18 }, this.scene);
      jerryCan.position.set(-0.62, 1.24, -2.26);
      jeepHull.push(jerryCan);
      const jerryBracket = MeshBuilder.CreateBox(`${id}_jerry_brk`, { width: 0.40, height: 0.08, depth: 0.22 }, this.scene);
      jerryBracket.position.set(-0.62, 1.02, -2.26);
      jeepDark.push(jerryBracket);
      const jerryStrap = MeshBuilder.CreateBox(`${id}_jerry_stp`, { width: 0.40, height: 0.05, depth: 0.21 }, this.scene);
      jerryStrap.position.set(-0.62, 1.32, -2.26);
      jeepDark.push(jerryStrap);

      // Tactical rear bumper + recovery shackles + front armored bullbar + whip radio antenna + roof roll-rails
      const bumper = MeshBuilder.CreateBox(`${id}_bumper`, { width: 2.04, height: 0.20, depth: 0.22 }, this.scene);
      bumper.position.set(0, 0.70, -2.26);
      jeepDark.push(bumper);

      const bullbar = MeshBuilder.CreateBox(`${id}_bullbar`, { width: 2.04, height: 0.26, depth: 0.22 }, this.scene);
      bullbar.position.set(0, 0.82, 2.34);
      jeepDark.push(bullbar);

      const ant = MeshBuilder.CreateCylinder(`${id}_jant`, { diameterTop: 0.018, diameterBottom: 0.038, height: 2.0, tessellation: 6 }, this.scene);
      ant.position.set(-0.92, 2.72, -1.95);
      ant.rotation.x = -0.14;
      jeepDark.push(ant);

      for (const side of [-1, 1]) {
        const tlBox = MeshBuilder.CreateBox(`${id}_jtlh_${side}`, { width: 0.22, height: 0.12, depth: 0.08 }, this.scene);
        tlBox.position.set(side * 0.84, 1.16, -2.25);
        jeepDark.push(tlBox);

        const tl = MeshBuilder.CreateBox(`${id}_jtl_${side}`, { width: 0.13, height: 0.05, depth: 0.04 }, this.scene);
        tl.position.set(side * 0.84, 1.16, -2.29);
        jeepLights.push(tl);

        const jTow = MeshBuilder.CreateTorus(`${id}_jtow_${side}`, { diameter: 0.18, thickness: 0.045, tessellation: 10 }, this.scene);
        jTow.position.set(side * 0.62, 0.70, -2.37);
        jeepDark.push(jTow);

        const rail = MeshBuilder.CreateCylinder(`${id}_jrail_${side}`, { diameter: 0.068, height: 1.95, tessellation: 8 }, this.scene);
        rail.rotation.x = Math.PI * 0.5;
        rail.position.set(side * 0.88, 2.38, -0.35);
        jeepDark.push(rail);

        // Rear armored wheel-arch fender flares & tubular roll-cage uprights (rugged military silhouette from behind!)
        const rearFlare = MeshBuilder.CreateBox(`${id}_jflare_${side}`, { width: 0.18, height: 0.16, depth: 0.96 }, this.scene);
        rearFlare.position.set(side * 1.03, 1.04, -1.36);
        jeepDark.push(rearFlare);

        const rackPost = MeshBuilder.CreateCylinder(`${id}_jrpost_${side}`, { diameter: 0.06, height: 0.24, tessellation: 8 }, this.scene);
        rackPost.position.set(side * 0.88, 2.28, -1.25);
        jeepDark.push(rackPost);
      }

      // Roof roll-cage crossbars + stowed olive tactical ammo/duffel pack on rear-left rack
      for (const cz of [-1.26, -0.58]) {
        const crossBar = MeshBuilder.CreateCylinder(`${id}_jcross_${cz}`, { diameter: 0.058, height: 1.76, tessellation: 8 }, this.scene);
        crossBar.rotation.z = Math.PI * 0.5;
        crossBar.position.set(0, 2.38, cz);
        jeepDark.push(crossBar);
      }
      const roofPack = MeshBuilder.CreateBox(`${id}_jrpack`, { width: 0.68, height: 0.26, depth: 0.44 }, this.scene);
      roofPack.position.set(-0.46, 2.48, -0.96);
      jeepHull.push(roofPack);
      const roofCrate = MeshBuilder.CreateBox(`${id}_jrcrate`, { width: 0.52, height: 0.22, depth: 0.38 }, this.scene);
      roofCrate.position.set(0.48, 2.46, -0.96);
      jeepDark.push(roofCrate);

      // Rear-mounted full-size spare tire (offset slightly right to balance jerry-can) with proud CARC steel wheel dish + 5 lug bolts!
      const spareX = 0.16;
      const spareTire = MeshBuilder.CreateTorus(`${id}_sparetire`, { diameter: 0.74, thickness: 0.26, tessellation: 18 }, this.scene);
      spareTire.rotation.x = Math.PI * 0.5;
      spareTire.position.set(spareX, 1.22, -2.32);
      jeepDark.push(spareTire);

      const spareRimDish = MeshBuilder.CreateCylinder(`${id}_sparerim`, { diameter: 0.48, height: 0.14, tessellation: 16 }, this.scene);
      spareRimDish.rotation.x = Math.PI * 0.5;
      spareRimDish.position.set(spareX, 1.22, -2.38);
      jeepHull.push(spareRimDish);

      const spareHubCap = MeshBuilder.CreateCylinder(`${id}_sparecap`, { diameter: 0.16, height: 0.18, tessellation: 12 }, this.scene);
      spareHubCap.rotation.x = Math.PI * 0.5;
      spareHubCap.position.set(spareX, 1.22, -2.41);
      jeepDark.push(spareHubCap);

      for (let lg = 0; lg < 5; lg++) {
        const a = (lg * Math.PI * 2) / 5;
        const lug = MeshBuilder.CreateCylinder(`${id}_slug_${lg}`, { diameter: 0.048, height: 0.08, tessellation: 6 }, this.scene);
        lug.rotation.x = Math.PI * 0.5;
        lug.position.set(spareX + Math.cos(a) * 0.16, 1.22 + Math.sin(a) * 0.16, -2.45);
        jeepDark.push(lug);
      }

      for (const [parts, mat, suffix] of [
        [jeepDark, darkTrimMat, 'dark'],
        [jeepHull, hullMat, 'hull'],
        [jeepGlass, glassMat, 'glass'],
        [jeepLights, tailLightMat, 'lights'],
      ] as [Mesh[], PBRMaterial, string][]) {
        const mrg = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
        if (mrg) {
          mrg.name = `${id}_jkit_${suffix}`;
          if (mat === hullMat) this.applyBoxProjectedUVs(mrg, 0.55);
          mrg.material = mat;
          mrg.parent = root;
          mrg.receiveShadows = true;
          mrg.alwaysSelectAsActiveMesh = false;
          savedMaterials.set(mrg, mat);
          allVehMeshes.push(mrg);
          if (suffix !== 'dark' && suffix !== 'hull') detailMeshes.push(mrg);
        }
      }

      // Prominent elevated roof M2 .50 cal Browning HMG turret with angled armored V-gunshield & turret ring!
      turretNode = new TransformNode(`${id}_hmg_turret`, this.scene);
      turretNode.position.set(0, 2.48, -0.08);
      turretNode.parent = root;

      const hmgDark: Mesh[] = [];
      const hmgHull: Mesh[] = [];
      const turretRing = MeshBuilder.CreateTorus(`${id}_hmg_ring`, { diameter: 0.96, thickness: 0.10, tessellation: 16 }, this.scene);
      turretRing.position.set(0, 0.05, 0);
      hmgDark.push(turretRing);

      const mount = MeshBuilder.CreateCylinder(`${id}_hmg_post`, { diameter: 0.14, height: 0.54, tessellation: 10 }, this.scene);
      mount.position.set(0, 0.29, 0.06);
      hmgDark.push(mount);

      // Angled armored V-gunshield wings (gives unmistakable military scout turret profile while framing M2 .50 cal!)
      const shieldApron = MeshBuilder.CreateBox(`${id}_hmg_apron`, { width: 0.52, height: 0.20, depth: 0.045 }, this.scene);
      shieldApron.position.set(0, 0.40, 0.36);
      hmgHull.push(shieldApron);

      const shieldL = MeshBuilder.CreateBox(`${id}_hmg_shield_l`, { width: 0.36, height: 0.44, depth: 0.045 }, this.scene);
      shieldL.position.set(-0.38, 0.56, 0.28);
      shieldL.rotation.y = 0.62;
      hmgHull.push(shieldL);

      const shieldR = MeshBuilder.CreateBox(`${id}_hmg_shield_r`, { width: 0.36, height: 0.44, depth: 0.045 }, this.scene);
      shieldR.position.set(0.38, 0.56, 0.28);
      shieldR.rotation.y = -0.62;
      hmgHull.push(shieldR);

      // Unmistakable M2 Browning .50 cal receiver, twin rear spade grips, ammo feed box, perforated jacket & long barrel!
      const rec = MeshBuilder.CreateBox(`${id}_hmg_rec`, { width: 0.19, height: 0.22, depth: 0.84 }, this.scene);
      rec.position.set(0, 0.62, 0.08);
      hmgDark.push(rec);

      for (const sSide of [-1, 1]) {
        const grip = MeshBuilder.CreateCylinder(`${id}_hmg_grip_${sSide}`, { diameter: 0.04, height: 0.22, tessellation: 8 }, this.scene);
        grip.position.set(sSide * 0.11, 0.60, -0.36);
        hmgDark.push(grip);
      }

      const ammoBox = MeshBuilder.CreateBox(`${id}_hmg_ammo`, { width: 0.22, height: 0.26, depth: 0.30 }, this.scene);
      ammoBox.position.set(-0.22, 0.56, 0.08);
      hmgHull.push(ammoBox);

      const jacket = MeshBuilder.CreateCylinder(`${id}_hmg_jkt`, { diameter: 0.115, height: 0.50, tessellation: 10 }, this.scene);
      jacket.rotation.x = Math.PI * 0.5;
      jacket.position.set(0, 0.64, 0.70);
      hmgDark.push(jacket);

      const brl = MeshBuilder.CreateCylinder(`${id}_hmg_brl`, { diameter: 0.072, height: 1.62, tessellation: 10 }, this.scene);
      brl.rotation.x = Math.PI * 0.5;
      brl.position.set(0, 0.64, 1.28);
      hmgDark.push(brl);

      for (const [parts, mat, sfx] of [
        [hmgDark, darkTrimMat, 'dark'],
        [hmgHull, hullMat, 'hull'],
      ] as [Mesh[], PBRMaterial, string][]) {
        const mrg = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
        if (mrg) {
          mrg.name = `${id}_hmg_${sfx}`;
          mrg.material = mat;
          mrg.parent = turretNode;
          mrg.receiveShadows = true;
          mrg.alwaysSelectAsActiveMesh = false;
          savedMaterials.set(mrg, mat);
          allVehMeshes.push(mrg);
          detailMeshes.push(mrg);
        }
      }
    } else if (type === 'helicopter') {
      // Transform into unmistakable AH-1Z Viper / Mi-28 Havoc Attack Gunship:
      // Swept armored stub wings, twin 19-tube Hydra 70mm rocket pods, quad AGM-114 Hellfire missile racks,
      // chin-mounted 30mm rotary gatling turret, FLIR sensor ball, twin IR exhaust deflectors & blurred rotors!
      const gunshipHull: Mesh[] = [];
      const gunshipDark: Mesh[] = [];

      // Rotor mast & titanium hub cap
      const mast = MeshBuilder.CreateCylinder(`${id}_mast`, { diameter: 0.34, height: 0.92, tessellation: 12 }, this.scene);
      mast.position.set(0, 3.05, 0.45);
      gunshipDark.push(mast);

      const hubCap = MeshBuilder.CreateCylinder(`${id}_hub`, { diameterTop: 0.68, diameterBottom: 0.96, height: 0.30, tessellation: 14 }, this.scene);
      hubCap.position.set(0, 3.48, 0.45);
      gunshipDark.push(hubCap);

      // Chin-mounted M197 30mm 3-barrel rotary gatling cannon + FLIR/TADS optical nose turret!
      const flirBall = MeshBuilder.CreateSphere(`${id}_flir`, { diameter: 0.62, segments: 12 }, this.scene);
      flirBall.position.set(0, 1.18, 4.95);
      gunshipDark.push(flirBall);

      const chinMount = MeshBuilder.CreateCylinder(`${id}_chin_mnt`, { diameter: 0.44, height: 0.34, tessellation: 10 }, this.scene);
      chinMount.position.set(0, 0.68, 4.10);
      gunshipDark.push(chinMount);

      const chinGun = MeshBuilder.CreateCylinder(`${id}_chin_30mm`, { diameter: 0.14, height: 1.75, tessellation: 10 }, this.scene);
      chinGun.rotation.x = Math.PI * 0.5 + 0.08;
      chinGun.position.set(0, 0.58, 5.05);
      gunshipDark.push(chinGun);

      // Swept armored stub wings + twin 19-tube Hydra 70mm rocket pods + quad Hellfire racks + IR exhausts + landing skids!
      for (const side of [-1, 1]) {
        const wing = MeshBuilder.CreateBox(`${id}_wing_${side}`, { width: 2.35, height: 0.18, depth: 1.18 }, this.scene);
        wing.position.set(side * 1.82, 1.56, 0.55);
        wing.rotation.z = side * -0.11;
        wing.rotation.y = side * -0.14;
        gunshipHull.push(wing);

        // Twin 19-tube Hydra 70mm Rocket Pods (inboard pylons)
        const pod = MeshBuilder.CreateCylinder(`${id}_hydra_pod_${side}`, { diameter: 0.52, height: 1.88, tessellation: 14 }, this.scene);
        pod.rotation.x = Math.PI * 0.5;
        pod.position.set(side * 1.72, 1.24, 0.68);
        gunshipDark.push(pod);

        // Outboard AGM-114 Hellfire Missile Rail + 2 visible Hellfire missiles per wing!
        const rail = MeshBuilder.CreateBox(`${id}_hf_rail_${side}`, { width: 0.56, height: 0.10, depth: 0.92 }, this.scene);
        rail.position.set(side * 2.58, 1.32, 0.48);
        gunshipDark.push(rail);

        for (const mOff of [-0.18, 0.18]) {
          const missile = MeshBuilder.CreateCylinder(`${id}_hf_${side}_${mOff}`, { diameter: 0.16, height: 1.72, tessellation: 10 }, this.scene);
          missile.rotation.x = Math.PI * 0.5;
          missile.position.set(side * 2.58 + mOff, 1.16, 0.64);
          gunshipDark.push(missile);
        }

        // Twin IR-suppressed turbine exhaust nacelles on upper fuselage flanks
        const exhaust = MeshBuilder.CreateCylinder(`${id}_exh_${side}`, { diameter: 0.42, height: 1.65, tessellation: 10 }, this.scene);
        exhaust.rotation.x = Math.PI * 0.5;
        exhaust.position.set(side * 0.88, 2.38, -0.45);
        gunshipDark.push(exhaust);

        // Twin armored gunship landing skids + struts
        const skid = MeshBuilder.CreateCylinder(`${id}_skid_${side}`, { diameter: 0.12, height: 4.6, tessellation: 8 }, this.scene);
        skid.rotation.x = Math.PI * 0.5;
        skid.position.set(side * 1.12, 0.16, 0.45);
        gunshipDark.push(skid);

        for (const sz of [-0.65, 1.45]) {
          const strut = MeshBuilder.CreateCylinder(`${id}_strut_${side}_${sz}`, { diameter: 0.09, height: 0.88, tessellation: 8 }, this.scene);
          strut.position.set(side * 0.95, 0.55, sz);
          strut.rotation.z = side * -0.35;
          gunshipDark.push(strut);
        }
      }

      // Canted rear horizontal stabilizer wing on tail boom
      const tailWing = MeshBuilder.CreateBox(`${id}_tail_stab`, { width: 2.6, height: 0.10, depth: 0.65 }, this.scene);
      tailWing.position.set(0, 2.15, -5.15);
      gunshipHull.push(tailWing);

      for (const [parts, mat, sfx] of [
        [gunshipHull, hullMat, 'wing'],
        [gunshipDark, darkTrimMat, 'ordnance'],
      ] as [Mesh[], PBRMaterial, string][]) {
        const mrg = Mesh.MergeMeshes(parts, true, true, undefined, false, false);
        if (mrg) {
          mrg.name = `${id}_gunship_${sfx}`;
          this.applyBoxProjectedUVs(mrg, 0.48);
          mrg.material = mat;
          mrg.parent = root;
          mrg.receiveShadows = true;
          mrg.alwaysSelectAsActiveMesh = false;
          if (sfx === 'ordnance') detailMeshes.push(mrg);
          savedMaterials.set(mrg, mat);
          allVehMeshes.push(mrg);
        }
      }

      // High-RPM spinning main rotor motion-blur disc + true in-plane spinning tail rotor pivot!
      rotorDisc = MeshBuilder.CreateDisc(`${id}_rotor_disc`, { radius: 6.2, tessellation: 36 }, this.scene);
      rotorDisc.rotation.x = Math.PI * 0.5;
      rotorDisc.position.set(0, 3.55, 0.45);
      rotorDisc.material = this.rotorDiscMat;
      rotorDisc.isPickable = false;
      rotorDisc.alwaysSelectAsActiveMesh = false;
      rotorDisc.parent = root;
      allVehMeshes.push(rotorDisc);

      const tailRotorPivot = new TransformNode(`${id}_tail_rotor_piv`, this.scene);
      tailRotorPivot.position.set(-0.42, 2.85, -6.55);
      tailRotorPivot.rotation.y = Math.PI * 0.5;
      tailRotorPivot.parent = root;

      tailRotorDisc = MeshBuilder.CreateDisc(`${id}_tail_rotor_disc`, { radius: 1.25, tessellation: 20 }, this.scene);
      tailRotorDisc.material = this.rotorDiscMat;
      tailRotorDisc.isPickable = false;
      tailRotorDisc.alwaysSelectAsActiveMesh = false;
      tailRotorDisc.parent = tailRotorPivot;
      allVehMeshes.push(tailRotorDisc);
      detailMeshes.push(tailRotorDisc);
    }

    const y = this.terrain.getHeightAt(x, z);
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    this.assets.forceUpdateHierarchy(root);

    this.vehicles.push({
      id,
      name,
      type,
      homeTeam,
      team: homeTeam,
      root,
      turretNode,
      barrelNode,
      rotorDisc,
      tailRotorDisc,
      animations: inst.animationGroups,
      forwardAnim: inst.animationGroups.find((a) => a.name.toLowerCase().includes('forward')) ?? null,
      meshes: allVehMeshes,
      detailMeshes,
      position: new Vector3(x, y, z),
      velocity: Vector3.Zero(),
      yaw,
      pitch: 0,
      roll: 0,
      turretYaw: yaw,
      turretPitch: 0,
      hp: type === 'tank' ? 650 : type === 'helicopter' ? 420 : 280,
      maxHp: type === 'tank' ? 650 : type === 'helicopter' ? 420 : 280,
      alive: true,
      wreckTimer: 0,
      wreckSmoke: null,
      respawnTimer: 0,
      spawnPos: new Vector3(x, y, z),
      spawnYaw: yaw,
      radius: type === 'tank' ? 4.2 : type === 'helicopter' ? 5.6 : 2.9,
      height: type === 'tank' ? 3.2 : type === 'helicopter' ? 4.2 : 2.6,
      driverId: null,
      primaryCooldown: 0,
      primaryReloadTime: type === 'tank' ? 3.2 : type === 'jeep' ? 0.1 : 0.11,
      secondaryCooldown: 0,
      cmCooldown: 0,
      rocketsAmmo: 12,
      maxRockets: 12,
      hoverAssist: true,
      spottedUntil: 0,
      isFirstPersonCam: false,
      isThermalOptic: false,
      lastAttackerId: null,
      lastWeaponName: '',
      savedMaterials,
      thermalMaterials: [hullMat, darkTrimMat, trackTireMat],
    });
  }

  /** Restores entire vehicle fleet cleanly on match reset and disposes any active wreck smoke plumes. */
  public reset(): void {
    this.setThermalMode(false);
    for (const v of this.vehicles) {
      if (v.wreckSmoke) {
        v.wreckSmoke.dispose();
        v.wreckSmoke = null;
      }
      for (const ag of v.animations) ag.stop();
      v.alive = true;
      v.hp = v.maxHp;
      v.team = v.homeTeam;
      v.driverId = null;
      v.wreckTimer = 0;
      v.respawnTimer = 0;
      v.primaryCooldown = 0;
      v.secondaryCooldown = 0;
      v.cmCooldown = 0;
      v.rocketsAmmo = v.maxRockets;
      v.hoverAssist = true;
      v.spottedUntil = 0;
      v.isFirstPersonCam = false;
      v.isThermalOptic = false;
      v.lastAttackerId = null;
      v.lastWeaponName = '';
      v.position.copyFrom(v.spawnPos);
      v.velocity.set(0, 0, 0);
      v.yaw = v.spawnYaw;
      v.turretYaw = v.spawnYaw;
      v.turretPitch = 0;
      v.pitch = 0;
      v.roll = 0;
      for (const [m, origMat] of v.savedMaterials) {
        m.material = origMat;
      }
      if (v.rotorDisc) v.rotorDisc.setEnabled(true);
      if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(true);
      v.root.position.copyFrom(v.position);
      v.root.rotation.set(0, v.yaw, 0);
      if (v.turretNode) v.turretNode.rotation.y = 0;
      if (v.barrelNode) v.barrelNode.rotation.x = 0;
      v.root.setEnabled(true);
    }
  }

  /** Switches live vehicle hot engines/armor into true white-hot FLIR thermal contrast! */
  public setThermalMode(active: boolean): void {
    if (this.thermalActive === active) return;
    this.thermalActive = active;
    for (const v of this.vehicles) {
      for (let i = 0; i < v.thermalMaterials.length; i++) {
        const mat = v.thermalMaterials[i];
        if (active && v.alive) {
          // Hot engine deck & metal armor glow unmistakably bright white-hot in FLIR!
          const g = i === 0 ? 1.55 : i === 1 ? 1.95 : 1.15;
          mat.emissiveColor.set(g, g * 1.03, g);
        } else {
          mat.emissiveColor.set(0, 0, 0);
        }
      }
    }
  }

  public getNearestEnterable(pos: Vector3, maxDist = 7.5): VehicleInstance | null {
    let best: VehicleInstance | null = null;
    let bestD = maxDist;
    for (const v of this.vehicles) {
      if (!v.alive) continue;
      if (v.driverId && v.driverId !== 'player' && v.team === 'RU') continue;
      const d = Vector3.Distance(pos, v.position);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  }

  private cachedHitTargets: HitTargetVehicle[] = [];
  private activeDamageCb:
    | ((veh: VehicleInstance, dmg: number, attackerId: string, weaponName: string, isRear: boolean) => void)
    | null = null;

  public getHitTargets(
    onVehicleDamaged?: (veh: VehicleInstance, dmg: number, attackerId: string, weaponName: string, isRear: boolean) => void
  ): HitTargetVehicle[] {
    if (onVehicleDamaged) this.activeDamageCb = onVehicleDamaged;
    // Zero-GC reusable hit target descriptors!
    if (this.cachedHitTargets.length !== this.vehicles.length) {
      this.cachedHitTargets = this.vehicles.map((v) => ({
        id: v.id,
        team: v.team,
        position: v.position,
        forward: new Vector3(Math.sin(v.yaw), 0, Math.cos(v.yaw)),
        radius: v.radius,
        height: v.height,
        alive: v.alive,
        onHit: (damage, attackerId, weaponName, _hitPos, isRearHit) => {
          if (!v.alive) return;
          v.hp -= damage;
          v.lastAttackerId = attackerId;
          v.lastWeaponName = weaponName;
          this.activeDamageCb?.(v, damage, attackerId, weaponName, isRearHit);
          if (v.hp <= 0) {
            this.destroyVehicle(v);
          }
        },
      }));
    } else {
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        const t = this.cachedHitTargets[i];
        t.team = v.team;
        t.alive = v.alive;
        t.forward.set(Math.sin(v.yaw), 0, Math.cos(v.yaw));
      }
    }
    return this.cachedHitTargets;
  }

  // Zero-GC scratch vectors for firing & explosion FX hot paths
  private tmpFireDir = new Vector3();
  private tmpFireMuzzle = new Vector3();
  private tmpFireSpread = new Vector3();
  private tmpFireRight = new Vector3();
  private tmpFxPos = new Vector3();

  private destroyVehicle(v: VehicleInstance): void {
    v.alive = false;
    v.hp = 0;
    v.driverId = null;
    v.isFirstPersonCam = false;
    v.isThermalOptic = false;
    v.wreckTimer = 18;
    v.respawnTimer = 34;

    // Leave charred smoldering vehicle wreck on the battlefield for 18 seconds!
    v.root.setEnabled(true);
    if (v.rotorDisc) v.rotorDisc.setEnabled(false);
    if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(false);
    for (const ag of v.animations) ag.stop();
    for (const [m] of v.savedMaterials) {
      m.material = this.wreckCharMat;
    }
    const gY = this.terrain.getHeightAt(v.position.x, v.position.z);
    v.position.y = gY;
    v.root.position.copyFrom(v.position);
    v.root.rotation.set(0.14, v.yaw, -0.11);

    this.tmpFxPos.set(v.position.x, v.position.y + 1.4, v.position.z);
    v.wreckSmoke = this.vfx.spawnPersistentSmokePlume(this.tmpFxPos, 0.72);
    this.tmpFxPos.y = v.position.y + 1.5;
    this.vfx.spawnExplosion(this.tmpFxPos, 2.4);
    this.terrain.addBlastScorch(v.position.x, v.position.z, 9.0);
    const camPos = this.scene.activeCamera?.globalPosition;
    const dist = camPos ? Vector3.Distance(v.position, camPos) : 0;
    this.audio.playExplosion(dist, 1.45);
  }

  public fireVehiclePrimary(
    v: VehicleInstance,
    attackerId: string,
    team: Team,
    isPlayer: boolean,
    aimDir?: Vector3
  ): boolean {
    if (!v.alive || v.primaryCooldown > 0) return false;

    if (v.type === 'tank') {
      v.primaryCooldown = v.primaryReloadTime;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      // Sync shell spawn & muzzle blast precisely with our 5.45m 120mm L/44 barrel crown!
      this.tmpFireMuzzle.set(
        v.position.x + this.tmpFireDir.x * 6.8,
        v.position.y + 2.42 + this.tmpFireDir.y * 6.8,
        v.position.z + this.tmpFireDir.z * 6.8
      );

      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 145,
        gravityScale: 0.48,
        damage: 210,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: `${v.name} 120MM`,
        kind: 'tank_shell',
        splashRadius: 11.5,
        splashDamage: 165,
        vehicleDamageMult: 1.5,
        isPlayerOwned: isPlayer,
      });

      this.vfx.spawnImpact(this.tmpFireMuzzle, this.tmpFireDir, 'metal');
      this.audio.playTankCannon(this.getWeaponAudioDist(v, isPlayer));
      // Physical cannon recoil rock!
      v.pitch -= 0.045;
      return true;
    }

    if (v.type === 'jeep') {
      v.primaryCooldown = 0.095;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        this.tmpFireDir.set(Math.sin(v.turretYaw), Math.sin(v.turretPitch), Math.cos(v.turretYaw)).normalize();
      }
      this.tmpFireMuzzle.set(
        v.position.x + this.tmpFireDir.x * 1.5,
        v.position.y + 2.8 + this.tmpFireDir.y * 1.5,
        v.position.z + this.tmpFireDir.z * 1.5
      );
      this.tmpFireSpread
        .set(
          this.tmpFireDir.x + (Math.random() - 0.5) * 0.025,
          this.tmpFireDir.y + (Math.random() - 0.5) * 0.025,
          this.tmpFireDir.z + (Math.random() - 0.5) * 0.025
        )
        .normalize();
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: 250,
        gravityScale: 0.42,
        damage: 34,
        headshotMult: 1.8,
        team,
        ownerId: attackerId,
        weaponName: '.50 CAL HMG',
        kind: 'bullet',
        vehicleDamageMult: 0.35,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (v.type === 'helicopter') {
      // 30mm Nose Autocannon
      v.primaryCooldown = 0.11;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.pitch);
        this.tmpFireDir.set(Math.sin(v.yaw) * cp, -Math.sin(v.pitch), Math.cos(v.yaw) * cp).normalize();
      }
      this.tmpFireMuzzle.set(
        v.position.x + this.tmpFireDir.x * 5.2,
        v.position.y + 0.8 + this.tmpFireDir.y * 5.2,
        v.position.z + this.tmpFireDir.z * 5.2
      );
      this.tmpFireSpread
        .set(
          this.tmpFireDir.x + (Math.random() - 0.5) * 0.02,
          this.tmpFireDir.y + (Math.random() - 0.5) * 0.02,
          this.tmpFireDir.z + (Math.random() - 0.5) * 0.02
        )
        .normalize();
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: 230,
        gravityScale: 0.3,
        damage: 45,
        headshotMult: 1.5,
        team,
        ownerId: attackerId,
        weaponName: '30MM AUTOCANNON',
        kind: 'bullet',
        splashRadius: 3.4,
        splashDamage: 42,
        vehicleDamageMult: 0.65,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    return false;
  }

  private getWeaponAudioDist(v: VehicleInstance, isPlayer: boolean): number {
    if (isPlayer) return 0;
    const camPos = this.scene.activeCamera?.globalPosition;
    return camPos ? Vector3.Distance(v.position, camPos) : 28;
  }

  public fireVehicleSecondary(
    v: VehicleInstance,
    attackerId: string,
    team: Team,
    isPlayer: boolean,
    aimDir?: Vector3
  ): boolean {
    if (!v.alive || v.secondaryCooldown > 0) return false;

    if (v.type === 'tank') {
      // Coaxial M240B LMG
      v.secondaryCooldown = 0.085;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.turretPitch);
        this.tmpFireDir.set(Math.sin(v.turretYaw) * cp, Math.sin(v.turretPitch), Math.cos(v.turretYaw) * cp).normalize();
      }
      this.tmpFireMuzzle.set(
        v.position.x + this.tmpFireDir.x * 3.4,
        v.position.y + 2.35 + this.tmpFireDir.y * 3.4,
        v.position.z + this.tmpFireDir.z * 3.4
      );
      this.tmpFireSpread
        .set(
          this.tmpFireDir.x + (Math.random() - 0.5) * 0.02,
          this.tmpFireDir.y + (Math.random() - 0.5) * 0.02,
          this.tmpFireDir.z + (Math.random() - 0.5) * 0.02
        )
        .normalize();
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireSpread,
        speed: 255,
        gravityScale: 0.42,
        damage: 24,
        headshotMult: 2.0,
        team,
        ownerId: attackerId,
        weaponName: 'COAXIAL LMG',
        kind: 'bullet',
        vehicleDamageMult: 0.12,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('lmg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    if (v.type === 'helicopter' && v.rocketsAmmo > 0) {
      // Unguided Hydra 70mm Rocket Pod Salvo!
      v.secondaryCooldown = 0.24;
      v.rocketsAmmo--;
      if (aimDir) {
        this.tmpFireDir.copyFrom(aimDir).normalize();
      } else {
        const cp = Math.cos(v.pitch);
        this.tmpFireDir.set(Math.sin(v.yaw) * cp, -Math.sin(v.pitch), Math.cos(v.yaw) * cp).normalize();
      }
      const side = (v.rocketsAmmo % 2 === 0 ? 1 : -1) * 2.2;
      this.tmpFireRight.set(Math.cos(v.yaw), 0, -Math.sin(v.yaw));
      this.tmpFireMuzzle.set(
        v.position.x + this.tmpFireRight.x * side + this.tmpFireDir.x * 2.8,
        v.position.y + 1.1 + this.tmpFireDir.y * 2.8,
        v.position.z + this.tmpFireRight.z * side + this.tmpFireDir.z * 2.8
      );
      this.ballistics.spawn({
        origin: this.tmpFireMuzzle,
        direction: this.tmpFireDir,
        speed: 118,
        gravityScale: 0.22,
        damage: 130,
        headshotMult: 1.0,
        team,
        ownerId: attackerId,
        weaponName: 'HYDRA ROCKETS',
        kind: 'rocket',
        splashRadius: 9.0,
        splashDamage: 120,
        vehicleDamageMult: 1.65,
        isPlayerOwned: isPlayer,
      });
      this.audio.playGunshot('rpg', this.getWeaponAudioDist(v, isPlayer));
      return true;
    }

    return false;
  }

  public triggerCountermeasure(v: VehicleInstance): boolean {
    if (!v.alive || v.cmCooldown > 0) return false;
    v.cmCooldown = 12;
    if (v.type === 'helicopter') {
      this.tmpFxPos.set(v.position.x, v.position.y + 0.5, v.position.z);
      this.vfx.spawnFlares(this.tmpFxPos);
    } else {
      this.vfx.spawnSmokeScreen(v.position);
    }
    this.audio.playSpotChirp();
    return true;
  }

  private tmpFwd = new Vector3();
  private tmpRight = new Vector3();
  private tmpNorm = new Vector3();

  public driveGroundVehicle(v: VehicleInstance, dt: number, throttle: number, steer: number, boost: boolean): void {
    const maxSpeed = v.type === 'tank' ? 14.5 : boost ? 32 : 24.5;
    const turnRate = v.type === 'tank' ? 1.15 : 1.75;
    const accel = v.type === 'tank' ? 12.5 : 22;

    if (Math.abs(steer) > 0.01) {
      const steerFactor = v.type === 'tank' ? 1.0 : Math.min(1, Math.abs(v.velocity.length()) / 5 + 0.35);
      v.yaw += steer * turnRate * steerFactor * dt * (throttle < -0.1 ? -1 : 1);
    }

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);
    this.tmpFwd.set(sinY, 0, cosY);
    const curSpeed = Vector3.Dot(v.velocity, this.tmpFwd);
    let nextSpeed = curSpeed + throttle * accel * dt;
    if (Math.abs(throttle) < 0.05) {
      nextSpeed *= Math.pow(0.08, dt);
    }
    nextSpeed = Math.max(-maxSpeed * 0.55, Math.min(maxSpeed, nextSpeed));

    v.velocity.x = sinY * nextSpeed;
    v.velocity.z = cosY * nextSpeed;

    const nextX = Math.max(-MAP_HALF + 16, Math.min(MAP_HALF - 16, v.position.x + v.velocity.x * dt));
    const nextZ = Math.max(-MAP_HALF + 16, Math.min(MAP_HALF - 16, v.position.z + v.velocity.z * dt));

    // Check building collider pushback (tanks crush destructible walls if moving fast!)
    let blocked = false;
    for (const col of this.destruction.colliders) {
      if (!col.active) continue;
      if (
        nextX + v.radius * 0.55 > col.minX &&
        nextX - v.radius * 0.55 < col.maxX &&
        nextZ + v.radius * 0.55 > col.minZ &&
        nextZ - v.radius * 0.55 < col.maxZ
      ) {
        if (v.type === 'tank' && Math.abs(nextSpeed) > 6) {
          const wall = this.destruction.items.find((it) => !it.destroyed && it.collider === col && it.kind === 'wall');
          if (wall) {
            this.destruction.applyDamage(wall.id, 999, wall.position);
            continue;
          }
        }
        blocked = true;
        break;
      }
    }

    if (!blocked) {
      v.position.x = nextX;
      v.position.z = nextZ;
    } else {
      v.velocity.scaleInPlace(-0.2);
    }

    const groundY = this.terrain.getHeightAt(v.position.x, v.position.z);
    v.position.y = groundY;

    // Align chassis pitch & roll smoothly to Caspian Valley slopes (zero-GC!)
    const norm = this.terrain.getNormalAtToRef(v.position.x, v.position.z, this.tmpNorm);
    this.tmpRight.set(cosY, 0, -sinY);
    const targetPitch = -Math.asin(Math.max(-0.5, Math.min(0.5, Vector3.Dot(norm, this.tmpFwd))));
    const targetRoll = Math.asin(Math.max(-0.5, Math.min(0.5, Vector3.Dot(norm, this.tmpRight))));
    v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 8);
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 8);

    // Animate tank tracks proportionally to speed using cached forwardAnim reference (zero per-frame array scan!)
    const fwdAnim = v.forwardAnim;
    if (v.type === 'tank' && fwdAnim) {
      if (Math.abs(nextSpeed) > 0.6) {
        if (!fwdAnim.isPlaying) fwdAnim.start(true, 1.0);
        fwdAnim.speedRatio = nextSpeed / 8;
      } else if (fwdAnim.isPlaying) {
        fwdAnim.stop();
      }
    }
  }

  public flyHelicopter(
    v: VehicleInstance,
    dt: number,
    forwardInput: number,
    yawInput: number,
    climbInput: number,
    strafeInput: number
  ): void {
    v.yaw += yawInput * 1.45 * dt;

    const sinY = Math.sin(v.yaw);
    const cosY = Math.cos(v.yaw);

    // Thrust & strafe acceleration with Battlefield helicopter banking feel!
    const accelHoriz = 30;
    v.velocity.x += (sinY * forwardInput + cosY * strafeInput * 0.75) * accelHoriz * dt;
    v.velocity.z += (cosY * forwardInput - sinY * strafeInput * 0.75) * accelHoriz * dt;

    // Collective climb/descend + hover stabilization
    if (Math.abs(climbInput) > 0.05) {
      v.velocity.y += climbInput * 22 * dt;
    } else if (v.hoverAssist) {
      v.velocity.y *= Math.pow(0.05, dt);
    } else {
      v.velocity.y -= 6.5 * dt;
    }

    // Air drag & speed clamp
    const drag = v.hoverAssist ? 0.25 : 0.6;
    v.velocity.x *= Math.pow(drag, dt);
    v.velocity.z *= Math.pow(drag, dt);
    const hSpeed = Math.hypot(v.velocity.x, v.velocity.z);
    if (hSpeed > 44) {
      v.velocity.x = (v.velocity.x / hSpeed) * 44;
      v.velocity.z = (v.velocity.z / hSpeed) * 44;
    }
    v.velocity.y = Math.max(-18, Math.min(20, v.velocity.y));

    v.position.x += v.velocity.x * dt;
    v.position.y += v.velocity.y * dt;
    v.position.z += v.velocity.z * dt;
    v.position.x = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.x));
    v.position.z = Math.max(-MAP_HALF + 20, Math.min(MAP_HALF - 20, v.position.z));

    const groundY = this.terrain.getHeightAt(v.position.x, v.position.z);
    if (v.position.y < groundY) {
      v.position.y = groundY;
      if (v.velocity.y < -12) {
        // Hard crash landing damages rotor/hull!
        v.hp -= Math.abs(v.velocity.y) * 8;
      }
      v.velocity.y = 0;
      v.velocity.x *= 0.8;
      v.velocity.z *= 0.8;
    }
    if (v.position.y > 105) {
      v.position.y = 105;
      v.velocity.y = Math.min(0, v.velocity.y);
    }

    // Visual nose pitch forward & banking roll into turns
    const targetPitch = forwardInput * 0.24;
    const targetRoll = -strafeInput * 0.26 - yawInput * 0.18;
    v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 6);
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 6);
  }

  public update(dt: number, _soldiers: HitTargetSoldier[], camPos?: Vector3): void {
    for (const v of this.vehicles) {
      if (!v.alive) {
        if (v.wreckTimer > 0) {
          v.wreckTimer -= dt;
          if (v.wreckTimer <= 0) {
            v.root.setEnabled(false);
            if (v.wreckSmoke) {
              v.wreckSmoke.dispose();
              v.wreckSmoke = null;
            }
          }
        }
        v.respawnTimer -= dt;
        if (v.respawnTimer <= 0) {
          v.alive = true;
          v.hp = v.maxHp;
          v.team = v.homeTeam;
          v.driverId = null;
          v.lastAttackerId = null;
          v.lastWeaponName = '';
          v.position.copyFrom(v.spawnPos);
          v.velocity.set(0, 0, 0);
          v.yaw = v.spawnYaw;
          v.turretYaw = v.spawnYaw;
          v.pitch = 0;
          v.roll = 0;
          v.rocketsAmmo = v.maxRockets;
          for (const [m, origMat] of v.savedMaterials) {
            m.material = origMat;
          }
          if (this.thermalActive) {
            for (let i = 0; i < v.thermalMaterials.length; i++) {
              const g = i === 0 ? 1.55 : i === 1 ? 1.95 : 1.15;
              v.thermalMaterials[i].emissiveColor.set(g, g * 1.03, g);
            }
          }
          if (v.rotorDisc) v.rotorDisc.setEnabled(true);
          if (v.tailRotorDisc) v.tailRotorDisc.setEnabled(true);
          v.root.setEnabled(true);
        }
        continue;
      }

      if (v.primaryCooldown > 0) v.primaryCooldown = Math.max(0, v.primaryCooldown - dt);
      if (v.secondaryCooldown > 0) v.secondaryCooldown = Math.max(0, v.secondaryCooldown - dt);
      if (v.cmCooldown > 0) v.cmCooldown = Math.max(0, v.cmCooldown - dt);

      // Replenish helicopter Hydra rockets slowly over time
      if (v.type === 'helicopter' && v.rocketsAmmo < v.maxRockets && v.secondaryCooldown <= 0) {
        if (Math.random() < dt * 0.35) v.rocketsAmmo++;
      }

      // Spin translucent helicopter motion-blur main & tail rotor discs cleanly in-plane at high RPM!
      if (v.rotorDisc) {
        v.rotorDisc.rotation.y += dt * 32;
      }
      if (v.tailRotorDisc) {
        v.tailRotorDisc.rotation.z += dt * 46;
      }

      // Gently settle unmanned vehicles on terrain
      if (!v.driverId) {
        const gY = this.terrain.getHeightAt(v.position.x, v.position.z);
        if (v.position.y > gY + 0.1) {
          v.velocity.y -= 14 * dt;
          v.position.y = Math.max(gY, v.position.y + v.velocity.y * dt);
        } else {
          v.position.y = gY;
          v.velocity.scaleInPlace(Math.pow(0.05, dt));
        }
      }

      // Hide player's own vehicle shell in 1P Optic/Cockpit + distance LOD for far ground vehicles & fine details!
      const isPlayer3P = v.driverId === 'player' && !v.isFirstPersonCam;
      const hideFor1P = v.driverId === 'player' && v.isFirstPersonCam;
      const distSq = camPos ? Vector3.DistanceSquared(v.position, camPos) : 0;
      const showRoot = !hideFor1P && (v.driverId === 'player' || v.type === 'helicopter' || distSq < 205 * 205);
      if (v.root.isEnabled() !== showRoot) {
        v.root.setEnabled(showRoot);
      }
      const showDetails = showRoot && (isPlayer3P || distSq < 85 * 85);
      for (const dm of v.detailMeshes) {
        if (dm.isEnabled() !== showDetails) dm.setEnabled(showDetails);
      }
      for (const m of v.meshes) {
        if (m.alwaysSelectAsActiveMesh !== isPlayer3P) {
          m.alwaysSelectAsActiveMesh = isPlayer3P;
        }
      }

      // Sync Babylon transforms & live turret yaw + 120mm gun trunnion elevation!
      v.root.position.copyFrom(v.position);
      v.root.rotation.set(v.pitch, v.yaw, v.roll);

      if (v.turretNode) {
        const relYaw = v.turretYaw - v.yaw;
        v.turretNode.rotation.y = relYaw;
      }
      if (v.barrelNode) {
        // Real gun depression (-8°) / elevation (+14°) decoupled cleanly from turret hull pitch!
        const targetElev = Math.max(-0.24, Math.min(0.14, -v.turretPitch - 0.04));
        v.barrelNode.rotation.x += (targetElev - v.barrelNode.rotation.x) * Math.min(1, dt * 12);
      }
      if (showRoot) {
        v.root.computeWorldMatrix(true);
        if (v.turretNode) v.turretNode.computeWorldMatrix(true);
        if (v.barrelNode) v.barrelNode.computeWorldMatrix(true);
      }
    }
  }
}
