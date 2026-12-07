import {
  AbstractMesh,
  Camera,
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  PointLight,
  Quaternion,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexData,
} from '@babylonjs/core';
import { AssetManager } from './AssetManager';
import { WEAPONS, WeaponDef } from './Config';

interface LoadedWeaponRig {
  root: TransformNode;
  boltNode: TransformNode | null;
  magNode: TransformNode | null;
  muzzleOffset: Vector3;
  hipPos: Vector3;
  adsPos: Vector3;
  leftGrip: Vector3;
  rightGrip: Vector3;
  meshes: AbstractMesh[];
}

/**
 * First-Person 3D Weapon Viewmodel Rig using REAL downloaded GLB weapons + EOTech Holo Sight!
 * - Preloads ALL 6 weapons + optic and forces synchronous WebGL shader compilation during init()
 *   so every weapon renders crisply on Frame 1 with zero async compile invisibility!
 * - Mathematically verifies muzzle forward axis (+Z) via AssetManager.detectWeaponForwardRotY()
 * - Seamless math-bridged anatomical multicam forearms + dark matte Nomex tactical gloves
 *   dynamically seated onto every weapon's exact under-rail & pistol grip (zero floating thumbs or seams!)
 * - Depth-cleared renderingGroupId = 2 so weapons NEVER clip into walls or terrain
 * - Feathered radial alpha-masked multi-spike muzzle flash + dynamic muzzle point light!
 */
export class ViewModelSystem {
  private rigAnchor: TransformNode;
  private weaponPivot: TransformNode;
  private weapons = new Map<string, LoadedWeaponRig>();
  private currentWeaponId: string | null = null;

  private muzzleFlashMesh: Mesh;
  private muzzleLight: PointLight;
  private muzzleFlashTimer = 0;

  private recoilZ = 0;
  private recoilVelZ = 0;
  private recoilPitch = 0;
  private recoilPitchVel = 0;
  private swayX = 0;
  private swayY = 0;
  private bobPhase = 0;
  private adsBlend = 0;
  private sprintBlend = 0;
  private reloadAnim = 0;
  private visible = true;

  private armsRoot: TransformNode;
  private armMeshes: AbstractMesh[] = [];
  private lHandNode!: TransformNode;
  private lWristMesh!: Mesh;
  private lForearmMesh!: Mesh;
  private lElbowJoint!: Mesh;
  private lUpperArmMesh!: Mesh;
  private lWatchMesh!: Mesh;
  private rHandNode!: TransformNode;
  private rWristMesh!: Mesh;
  private rForearmMesh!: Mesh;
  private holoReticleMat: StandardMaterial;

  constructor(private scene: Scene, private camera: Camera, private assets: AssetManager) {
    this.rigAnchor = new TransformNode('fp_viewmodel_anchor', this.scene);
    this.rigAnchor.parent = this.camera;

    this.weaponPivot = new TransformNode('fp_weapon_pivot', this.scene);
    this.weaponPivot.parent = this.rigAnchor;

    this.holoReticleMat = this.createHoloReticleMaterial();

    this.armsRoot = this.buildTacticalArms();
    this.armsRoot.parent = this.weaponPivot;

    this.muzzleFlashMesh = this.buildMuzzleFlashMesh();
    this.muzzleFlashMesh.parent = this.weaponPivot;
    this.muzzleFlashMesh.setEnabled(false);

    // Muzzle light illuminates nearby world environment ONLY (viewmodel meshes are excluded so holo glass & gloves NEVER wash out!)
    this.muzzleLight = new PointLight('fp_muzzle_light', Vector3.Zero(), this.scene);
    this.muzzleLight.parent = this.weaponPivot;
    this.muzzleLight.diffuse = new Color3(1.0, 0.68, 0.24);
    this.muzzleLight.specular = new Color3(1.0, 0.78, 0.42);
    this.muzzleLight.range = 14;
    this.muzzleLight.intensity = 0;
    this.muzzleLight.excludedMeshes = [...this.armMeshes, this.muzzleFlashMesh];
  }

  /** Creates a crisp illuminated crimson EOTech 65-MOA segmented ring + 1-MOA dot reticle texture */
  private createHoloReticleMaterial(): StandardMaterial {
    const tex = new DynamicTexture('fp_eotech_reticle_tex', 256, this.scene, false);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 256, 256);
    const cx = 128;
    const cy = 128;

    // Subtle crimson holographic laser bloom halo (bright & clean, never clouds the glass window!)
    const glow = ctx.createRadialGradient(cx, cy, 3, cx, cy, 78);
    glow.addColorStop(0.0, 'rgba(255, 56, 26, 0.42)');
    glow.addColorStop(0.55, 'rgba(255, 28, 12, 0.14)');
    glow.addColorStop(1.0, 'rgba(255, 16, 8, 0.0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 256, 256);

    // Bold, unmistakable 65-MOA outer holographic crimson ring
    ctx.strokeStyle = 'rgba(255, 36, 16, 1.0)';
    ctx.lineWidth = 5.4;
    ctx.beginPath();
    ctx.arc(cx, cy, 62, 0, Math.PI * 2);
    ctx.stroke();

    // 4 crisp cardinal hash ticks (12/3/6/9 o'clock)
    ctx.lineWidth = 5.0;
    for (const [x1, y1, x2, y2] of [
      [cx, cy - 82, cx, cy - 52],
      [cx, cy + 52, cx, cy + 82],
      [cx - 82, cy, cx - 52, cy],
      [cx + 52, cy, cx + 82, cy],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Bright precision 1-MOA center laser dot with hot core
    ctx.fillStyle = '#ff381c';
    ctx.beginPath();
    ctx.arc(cx, cy, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffbb99';
    ctx.beginPath();
    ctx.arc(cx, cy, 2.6, 0, Math.PI * 2);
    ctx.fill();
    tex.update();

    const mat = new StandardMaterial('fp_eotech_reticle_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.opacityTexture = null; // Avoid RGB-luminance double-attenuation; use diffuseTexture alpha directly!
    mat.emissiveColor = new Color3(1.0, 0.18, 0.06);
    mat.diffuseColor = Color3.Black();
    mat.useAlphaFromDiffuseTexture = true;
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.zOffset = -4;
    mat.alphaMode = 1; // Additive glowing laser hologram!
    return mat;
  }

  /** Preload ALL weapon rigs + optics and synchronously precompile all shaders before game starts! */
  public async preloadAll(): Promise<void> {
    const allMeshes: AbstractMesh[] = [...this.armMeshes, this.muzzleFlashMesh];
    let firstRig: LoadedWeaponRig | null = null;
    for (const def of Object.values(WEAPONS)) {
      const rig = this.ensureWeaponLoaded(def);
      if (rig) {
        if (!firstRig) firstRig = rig;
        for (const m of rig.meshes) allMeshes.push(m);
      }
    }
    // Pose arms BEFORE shader precompilation so non-uniformly scaled sleeves & wrists compile #define NONUNIFORMSCALING synchronously!
    if (firstRig) {
      this.positionArmsForWeapon(firstRig);
    }
    await this.assets.precompileMeshes(allMeshes);
  }

  private createMulticamTexture(): DynamicTexture {
    const tex = new DynamicTexture('fp_multicam_tex', 512, this.scene, true);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.fillStyle = '#363b2b';
    ctx.fillRect(0, 0, 512, 512);
    // Authentic Crye Multicam organic layered blotches + fabric crease shading (512x512 crisp close-up detail!)
    const palette = ['#252b1e', '#464a35', '#5b533d', '#1e2219', '#4d4430', '#38402e', '#655c44'];
    let s = 91827;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 420; i++) {
      ctx.fillStyle = palette[Math.floor(rnd() * palette.length)];
      ctx.beginPath();
      ctx.ellipse(rnd() * 512, rnd() * 512, 10 + rnd() * 34, 6 + rnd() * 20, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    // Subtle organic forearm sleeve fold creases (diagonal cloth tension near bent elbow!)
    for (let f = 0; f < 16; f++) {
      const fy = 20 + f * 31;
      const g = ctx.createLinearGradient(0, fy - 7, 0, fy + 9);
      g.addColorStop(0, 'rgba(0,0,0,0.0)');
      g.addColorStop(0.45, 'rgba(0,0,0,0.24)');
      g.addColorStop(1, 'rgba(255,255,255,0.08)');
      ctx.fillStyle = g;
      ctx.fillRect(0, fy - 7, 512, 16);
    }
    // Fine Crye NYCO ripstop micro-grid weave
    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.lineWidth = 1;
    for (let p = 0; p < 512; p += 8) {
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, 512); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(512, p); ctx.stroke();
    }
    tex.update();
    return tex;
  }

  private createMuzzleFlashTexture(): DynamicTexture {
    const tex = new DynamicTexture('fp_muzzle_star_tex', 256, this.scene, false);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 256, 256);
    const cx = 128;
    const cy = 128;

    // Soft outer fiery orange-amber bloom
    const outer = ctx.createRadialGradient(cx, cy, 4, cx, cy, 118);
    outer.addColorStop(0.0, 'rgba(255,248,220,0.96)');
    outer.addColorStop(0.20, 'rgba(255,198,86,0.85)');
    outer.addColorStop(0.48, 'rgba(255,112,24,0.40)');
    outer.addColorStop(1.0, 'rgba(255,50,0,0.0)');
    ctx.fillStyle = outer;
    ctx.fillRect(0, 0, 256, 256);

    // Sharp realistic flash-hider gas spikes (6 asymmetric rays)
    ctx.save();
    ctx.translate(cx, cy);
    for (let i = 0; i < 6; i++) {
      ctx.save();
      ctx.rotate((i * Math.PI) / 3 + (i % 2) * 0.12);
      const len = i % 2 === 0 ? 116 : 86;
      const g = ctx.createLinearGradient(0, 0, len, 0);
      g.addColorStop(0, 'rgba(255,250,220,0.94)');
      g.addColorStop(0.4, 'rgba(255,175,55,0.72)');
      g.addColorStop(1, 'rgba(255,80,10,0.0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(len, 0);
      ctx.lineTo(0, 10);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    tex.update();
    return tex;
  }

  /** Aligns a unit-height (+Y) anatomical limb segment seamlessly from `from` to `to` with elliptical muscle width */
  private alignLimbBetween(mesh: Mesh, from: Vector3, to: Vector3, scaleX = 1.0, scaleZ = 1.0): void {
    const diff = to.subtract(from);
    const len = Math.max(0.01, diff.length());
    const dir = diff.scale(1 / len);
    mesh.position.copyFrom(from).addInPlace(diff.scale(0.5));
    mesh.scaling.set(scaleX, len, scaleZ);

    const up = Vector3.Up();
    const dot = Math.max(-1, Math.min(1, Vector3.Dot(up, dir)));
    if (dot > 0.9999) {
      mesh.rotationQuaternion = Quaternion.Identity();
    } else if (dot < -0.9999) {
      mesh.rotationQuaternion = Quaternion.RotationAxis(Vector3.Right(), Math.PI);
    } else {
      const axis = Vector3.Cross(up, dir).normalize();
      mesh.rotationQuaternion = Quaternion.RotationAxis(axis, Math.acos(dot));
    }
  }

  /** Dynamically seats curved 2-segment left support arm & right trigger arm flush onto the weapon's measured grip anchors */
  private positionArmsForWeapon(rig: LoadedWeaponRig): void {
    // Natural anatomical BF4 2-segment left support arm: off-screen shoulder -> visible bent elbow -> sculpted forearm -> Mechanix glove!
    const lGrip = rig.leftGrip;
    const lElbow = new Vector3(-0.185, -0.155, 0.04);
    const lShoulder = new Vector3(-0.46, -0.32, -0.24);
    const lDir = lGrip.subtract(lElbow).normalize();
    const lWristStart = lGrip.subtract(lDir.scale(0.082));
    const lSleeveEnd = lGrip.subtract(lDir.scale(0.056)); // Folded Crye sleeve cuff overlaps cleanly onto Nomex Velcro gauntlet!

    this.lHandNode.position.copyFrom(lGrip);
    this.lHandNode.rotation.set(0.08, 0.16, -0.18);
    this.lElbowJoint.position.copyFrom(lElbow);
    this.alignLimbBetween(this.lUpperArmMesh, lShoulder, lElbow, 1.16, 1.04);
    this.alignLimbBetween(this.lForearmMesh, lElbow, lSleeveEnd, 1.14, 1.02);
    this.alignLimbBetween(this.lWristMesh, lWristStart, lGrip.subtract(lDir.scale(0.008)), 1.08, 0.96);

    // Matte black tactical field watch & band seated flush on left Velcro wrist cuff
    const watchPos = lGrip.subtract(lDir.scale(0.068));
    this.lWatchMesh.position.copyFrom(watchPos).addInPlace(new Vector3(-0.014, 0.015, -0.004));
    this.lWatchMesh.rotation.set(0.26, 0.36, -0.22);

    // Right trigger hand wrapped tightly around the pistol grip -> exiting smoothly lower-right!
    const rGrip = rig.rightGrip;
    const rElbow = new Vector3(0.26, -0.26, -0.38);
    const rDir = rGrip.subtract(rElbow).normalize();
    const rWristStart = rGrip.subtract(rDir.scale(0.082));
    const rSleeveEnd = rGrip.subtract(rDir.scale(0.052));

    this.rHandNode.position.copyFrom(rGrip);
    this.rHandNode.rotation.set(0.16, -0.18, 0.14);
    this.alignLimbBetween(this.rForearmMesh, rElbow, rSleeveEnd, 1.14, 1.00);
    this.alignLimbBetween(this.rWristMesh, rWristStart, rGrip.subtract(rDir.scale(0.008)), 1.06, 0.94);
  }

  /** Creates a detailed charcoal-coyote Mechanix Nomex suede + double-stitching texture (zero Vantablack crush!) */
  private createGloveTexture(): DynamicTexture {
    const tex = new DynamicTexture('fp_mechanix_glove_tex', 256, this.scene, false);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.fillStyle = '#5a5247'; // Readable warm charcoal-coyote Nomex suede base (properly exposed in linear PBR!)
    ctx.fillRect(0, 0, 256, 256);
    // Reinforced suede grip panels & fine Nomex fabric weave grain
    let s = 51337;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 480; i++) {
      const shade = 74 + Math.floor(rnd() * 36);
      ctx.fillStyle = `rgb(${shade + 9},${shade + 2},${shade - 6})`;
      ctx.fillRect(rnd() * 256, rnd() * 256, 4 + rnd() * 12, 2 + rnd() * 6);
    }
    // Soft knuckle crease shading for 3D sculpted readability
    for (let y = 20; y < 256; y += 36) {
      const g = ctx.createLinearGradient(0, y - 5, 0, y + 7);
      g.addColorStop(0, 'rgba(20, 18, 16, 0.0)');
      g.addColorStop(0.45, 'rgba(20, 18, 16, 0.52)');
      g.addColorStop(1, 'rgba(150, 138, 118, 0.16)');
      ctx.fillStyle = g;
      ctx.fillRect(0, y - 5, 256, 12);
    }
    // Crisp tan Mechanix double-stitched seams
    ctx.strokeStyle = 'rgba(156, 140, 112, 0.72)';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.8;
    for (let y = 26; y < 256; y += 36) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(256, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    tex.update();
    return tex;
  }

  /** Builds a sculpted unit-height (+Y) anatomical Crye combat sleeve with smooth natural forearm taper (zero wrist bulb!) */
  private createSculptedSleeveMesh(name: string, baseR: number, midR: number, wristR: number): Mesh {
    const path = [
      new Vector3(0.0, -0.50, 0.0),
      new Vector3(0.005, -0.30, -0.004),
      new Vector3(0.006, -0.05, -0.006),
      new Vector3(0.002, 0.22, -0.003),
      new Vector3(-0.001, 0.40, 0.001),
      new Vector3(0.0, 0.46, 0.0),
      new Vector3(0.0, 0.50, 0.0),
    ];
    // Natural brachioradialis taper flowing smoothly into the Velcro cuff without any doorknob collar bulge!
    const radii = [baseR * 1.0, midR * 1.04, midR * 0.96, wristR * 0.98, wristR * 0.95, wristR * 0.96, wristR * 0.88];
    return MeshBuilder.CreateTube(
      name,
      {
        path,
        radiusFunction: (i) => radii[i] ?? wristR,
        tessellation: 18,
        cap: Mesh.CAP_ALL,
      },
      this.scene
    );
  }

  /**
   * Sculpted Battlefield 4 Crye Multicam combat sleeves + merged organic Mechanix Nomex tactical gloves:
   * - Curved 2-segment bent elbow + anatomical lofted brachioradialis sleeve with folded cuff (ZERO straight broomsticks!)
   * - Linear-calibrated readable charcoal-coyote textured Nomex gloves + articulated fingers & carbon knuckle armor!
   */
  private buildTacticalArms(): TransformNode {
    const root = new TransformNode('fp_tactical_arms', this.scene);

    const sleeveMat = new PBRMaterial('fp_sleeve_pbr', this.scene);
    sleeveMat.albedoTexture = this.createMulticamTexture();
    if (this.assets.textures?.fabricNor) {
      sleeveMat.bumpTexture = this.assets.textures.fabricNor;
      sleeveMat.bumpTexture.level = 0.85;
    }
    sleeveMat.metallic = 0.02;
    sleeveMat.roughness = 0.94;
    sleeveMat.environmentIntensity = 0.48;

    const gloveMat = new PBRMaterial('fp_glove_pbr', this.scene);
    gloveMat.albedoTexture = this.createGloveTexture();
    gloveMat.albedoColor = new Color3(0.86, 0.82, 0.76); // Readable matte charcoal-coyote suede (ZERO crushed Vantablack!)
    if (this.assets.textures?.fabricNor) {
      gloveMat.bumpTexture = this.assets.textures.fabricNor;
      gloveMat.bumpTexture.level = 0.90;
    }
    gloveMat.metallic = 0.04;
    gloveMat.roughness = 0.78;
    gloveMat.environmentIntensity = 0.68;

    const cuffMat = new PBRMaterial('fp_cuff_pbr', this.scene);
    cuffMat.albedoTexture = gloveMat.albedoTexture;
    cuffMat.albedoColor = new Color3(0.58, 0.54, 0.49); // Contrasting darker Velcro wrist gauntlet
    if (this.assets.textures?.fabricNor) {
      cuffMat.bumpTexture = this.assets.textures.fabricNor;
      cuffMat.bumpTexture.level = 0.80;
    }
    cuffMat.metallic = 0.05;
    cuffMat.roughness = 0.82;
    cuffMat.environmentIntensity = 0.62;

    const knuckleMat = new PBRMaterial('fp_knuckle_pbr', this.scene);
    knuckleMat.albedoColor = new Color3(0.18, 0.17, 0.16); // Sculpted carbon-polymer impact knuckle shell
    knuckleMat.metallic = 0.30;
    knuckleMat.roughness = 0.44;
    knuckleMat.environmentIntensity = 0.75;

    const watchMat = new PBRMaterial('fp_watch_pbr', this.scene);
    watchMat.albedoColor = new Color3(0.14, 0.16, 0.17); // Matte G-Shock tactical bezel
    watchMat.metallic = 0.42;
    watchMat.roughness = 0.38;
    watchMat.environmentIntensity = 0.75;

    const parts: Mesh[] = [];

    // --- LEFT SUPPORT GLOVE & 2-SEGMENT CURVED ARM (cradling under-rail handguard & sniper forend!) ---
    this.lHandNode = new TransformNode('fp_lhand_node', this.scene);
    this.lHandNode.parent = root;

    const lGloveParts: Mesh[] = [];
    const lPalm = MeshBuilder.CreateSphere(
      'fp_lpalm',
      { diameterX: 0.070, diameterY: 0.038, diameterZ: 0.080, segments: 12 },
      this.scene
    );
    lPalm.position.set(0.002, -0.006, 0.004);
    lGloveParts.push(lPalm);

    // 4 segmented curled fingers wrapping firmly underneath and up the right side of the rifle handguard/stock
    for (let f = 0; f < 4; f++) {
      const fz = -0.022 + f * 0.0165;
      const prox = MeshBuilder.CreateCapsule(`fp_lfing_p_${f}`, { radius: 0.0085, height: 0.035, tessellation: 10 }, this.scene);
      prox.position.set(0.025, 0.006, fz);
      prox.rotation.set(0.06, 0, -0.45);
      lGloveParts.push(prox);

      const dist = MeshBuilder.CreateCapsule(`fp_lfing_d_${f}`, { radius: 0.0075, height: 0.026, tessellation: 10 }, this.scene);
      dist.position.set(0.030, 0.023, fz + 0.003);
      dist.rotation.set(0.04, 0, 0.12);
      lGloveParts.push(dist);
    }

    // Tight C-clamp tactical thumb tucked flush along the left handguard rail edge (zero silhouette bump!)
    const lThumbBase = MeshBuilder.CreateCapsule('fp_lthumb_b', { radius: 0.0086, height: 0.032, tessellation: 10 }, this.scene);
    lThumbBase.position.set(-0.017, 0.002, 0.008);
    lThumbBase.rotation.set(Math.PI * 0.47, 0.10, -0.14);
    lGloveParts.push(lThumbBase);

    const lThumbTip = MeshBuilder.CreateCapsule('fp_lthumb_t', { radius: 0.0076, height: 0.028, tessellation: 10 }, this.scene);
    lThumbTip.position.set(-0.016, 0.009, 0.030);
    lThumbTip.rotation.set(Math.PI * 0.49, 0.02, -0.04);
    lGloveParts.push(lThumbTip);

    const lGloveMerged = Mesh.MergeMeshes(lGloveParts, true, true, undefined, false, false)!;
    lGloveMerged.name = 'fp_lglove_merged';
    lGloveMerged.material = gloveMat;
    lGloveMerged.parent = this.lHandNode;
    parts.push(lGloveMerged);

    // Molded dark carbon-fiber Mechanix knuckle protector on outer back of glove (wrist gauntlet is aligned cleanly along lDir!)
    const lKnuckle = MeshBuilder.CreateCapsule('fp_lknuckle', { radius: 0.010, height: 0.052, tessellation: 10 }, this.scene);
    lKnuckle.position.set(-0.020, -0.006, 0.006);
    lKnuckle.rotation.set(Math.PI * 0.5, 0, 0);
    lKnuckle.material = knuckleMat;
    lKnuckle.parent = this.lHandNode;
    parts.push(lKnuckle);

    // Tapered Nomex wrist gauntlet tucked seamlessly inside sculpted Crye Multicam forearm sleeve!
    this.lWristMesh = MeshBuilder.CreateCylinder('fp_lwrist', { diameterTop: 0.060, diameterBottom: 0.070, height: 1.0, tessellation: 16 }, this.scene);
    this.lWristMesh.material = cuffMat;
    this.lWristMesh.parent = root;
    parts.push(this.lWristMesh);

    this.lForearmMesh = this.createSculptedSleeveMesh('fp_lforearm', 0.052, 0.048, 0.038);
    this.lForearmMesh.material = sleeveMat;
    this.lForearmMesh.parent = root;
    parts.push(this.lForearmMesh);

    this.lElbowJoint = MeshBuilder.CreateSphere('fp_lelbow', { diameter: 0.106, segments: 12 }, this.scene);
    this.lElbowJoint.material = sleeveMat;
    this.lElbowJoint.parent = root;
    parts.push(this.lElbowJoint);

    this.lUpperArmMesh = this.createSculptedSleeveMesh('fp_lupper', 0.060, 0.056, 0.052);
    this.lUpperArmMesh.material = sleeveMat;
    this.lUpperArmMesh.parent = root;
    parts.push(this.lUpperArmMesh);

    this.lWatchMesh = MeshBuilder.CreateCylinder('fp_lwatch', { diameter: 0.030, height: 0.011, tessellation: 12 }, this.scene);
    this.lWatchMesh.material = watchMat;
    this.lWatchMesh.parent = root;
    parts.push(this.lWatchMesh);

    // --- RIGHT TRIGGER GLOVE & SCULPTED ARM (sleek anatomical wrist & glove wrapped tightly around grip!) ---
    this.rHandNode = new TransformNode('fp_rhand_node', this.scene);
    this.rHandNode.parent = root;

    const rGloveParts: Mesh[] = [];
    const rPalm = MeshBuilder.CreateSphere(
      'fp_rpalm',
      { diameterX: 0.052, diameterY: 0.050, diameterZ: 0.066, segments: 12 },
      this.scene
    );
    rGloveParts.push(rPalm);

    for (let f = 0; f < 3; f++) {
      const fy = -0.018 + f * 0.0145;
      const rfing = MeshBuilder.CreateCapsule(`fp_rfing_${f}`, { radius: 0.0082, height: 0.044, tessellation: 10 }, this.scene);
      rfing.position.set(-0.008, fy, 0.024);
      rfing.rotation.set(0, 0, Math.PI * 0.5);
      rGloveParts.push(rfing);
    }

    const rIndex = MeshBuilder.CreateCapsule('fp_rindex', { radius: 0.0076, height: 0.052, tessellation: 10 }, this.scene);
    rIndex.position.set(0.012, 0.015, 0.034);
    rIndex.rotation.set(Math.PI * 0.48, -0.14, 0);
    rGloveParts.push(rIndex);

    const rThumb = MeshBuilder.CreateCapsule('fp_rthumb', { radius: 0.0088, height: 0.044, tessellation: 10 }, this.scene);
    rThumb.position.set(-0.022, 0.016, 0.012);
    rThumb.rotation.set(Math.PI * 0.44, 0.24, -0.14);
    rGloveParts.push(rThumb);

    const rGloveMerged = Mesh.MergeMeshes(rGloveParts, true, true, undefined, false, false)!;
    rGloveMerged.name = 'fp_rglove_merged';
    rGloveMerged.material = gloveMat;
    rGloveMerged.parent = this.rHandNode;
    parts.push(rGloveMerged);

    const rKnuckle = MeshBuilder.CreateCapsule('fp_rknuckle', { radius: 0.0088, height: 0.044, tessellation: 10 }, this.scene);
    rKnuckle.position.set(0.021, 0.005, 0.010);
    rKnuckle.rotation.set(0.14, 0, 0);
    rKnuckle.material = knuckleMat;
    rKnuckle.parent = this.rHandNode;
    parts.push(rKnuckle);

    this.rWristMesh = MeshBuilder.CreateCylinder('fp_rwrist', { diameterTop: 0.050, diameterBottom: 0.060, height: 1.0, tessellation: 16 }, this.scene);
    this.rWristMesh.material = cuffMat;
    this.rWristMesh.parent = root;
    parts.push(this.rWristMesh);

    this.rForearmMesh = this.createSculptedSleeveMesh('fp_rforearm', 0.048, 0.044, 0.034);
    this.rForearmMesh.material = sleeveMat;
    this.rForearmMesh.parent = root;
    parts.push(this.rForearmMesh);

    for (const m of parts) {
      m.renderingGroupId = 2;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = true;
      this.armMeshes.push(m);
    }

    return root;
  }

  private buildMuzzleFlashMesh(): Mesh {
    const tex = this.createMuzzleFlashTexture();
    const planeA = MeshBuilder.CreatePlane('fp_muzzle_flash_a', { size: 0.26 }, this.scene);
    const planeB = MeshBuilder.CreatePlane('fp_muzzle_flash_b', { size: 0.22 }, this.scene);
    planeB.rotation.y = Math.PI * 0.42;
    planeB.rotation.z = Math.PI * 0.25;

    const mat = new StandardMaterial('fp_muzzle_flash_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.opacityTexture = tex;
    mat.emissiveColor = new Color3(1.0, 0.84, 0.46);
    mat.diffuseColor = Color3.Black();
    mat.useAlphaFromDiffuseTexture = true;
    mat.backFaceCulling = false;
    mat.disableLighting = true;
    mat.alphaMode = 1; // Additive glow!

    planeA.material = mat;
    planeB.material = mat;
    const merged = Mesh.MergeMeshes([planeA, planeB], true, true, undefined, false, false) ?? planeA;
    merged.name = 'fp_muzzle_flash';
    merged.material = mat;
    merged.renderingGroupId = 2;
    merged.isPickable = false;
    return merged;
  }

  /**
   * Measures the weapon GLB's EXACT barrel bore tip (maxZ cluster), top Picatinny rail height (z in [-0.06, 0.04]),
   * and underside forend height in weapon-root local space so muzzle flashes sit dead-center inside the flash hider,
   * EOTech holo sights sit flush on top of the rail, and hands press 100% flush!
   */
  private measureWeaponAnchors(
    root: TransformNode,
    targetLen: number,
    handguardZ: number
  ): { muzzle: Vector3; forendMinY: number; railTopY: number } {
    this.assets.forceUpdateHierarchy(root);
    const invRoot = root.getWorldMatrix().clone().invert();
    const tmp = new Vector3();

    let maxZ = -Infinity;
    const pts: Vector3[] = [];
    for (const m of root.getChildMeshes(false)) {
      if (m.getTotalVertices() === 0) continue;
      const pos = m.getVerticesData('position');
      if (!pos) continue;
      const toLocal = m.getWorldMatrix().multiply(invRoot);
      const step = Math.max(1, Math.floor(pos.length / 3 / 900));
      for (let i = 0; i < pos.length; i += 3 * step) {
        Vector3.TransformCoordinatesFromFloatsToRef(pos[i], pos[i + 1], pos[i + 2], toLocal, tmp);
        if (tmp.z > maxZ) maxZ = tmp.z;
        pts.push(tmp.clone());
      }
    }

    let sumX = 0;
    let sumY = 0;
    let cnt = 0;
    let forendMinY = -0.028;
    let foundForend = false;
    let railTopY = -Infinity;
    for (const p of pts) {
      if (p.z >= maxZ - 0.038) {
        sumX += p.x;
        sumY += p.y;
        cnt++;
      }
      if (Math.abs(p.z - handguardZ) < 0.055 && p.y < 0.065 && p.y > -0.12) {
        if (!foundForend || p.y < forendMinY) {
          forendMinY = p.y;
          foundForend = true;
        }
      }
      if (p.z >= -0.055 && p.z <= 0.045 && Math.abs(p.x) < 0.024) {
        if (p.y > railTopY) railTopY = p.y;
      }
    }

    const muzzle =
      cnt > 0
        ? new Vector3(sumX / cnt, sumY / cnt, maxZ + 0.025)
        : new Vector3(0, 0.028, targetLen * 0.51);
    return {
      muzzle,
      forendMinY: foundForend ? forendMinY : -0.028,
      railTopY: Number.isFinite(railTopY) ? railTopY : 0.065,
    };
  }

  /**
   * Sculpted multi-material PBR first-person rigs for M9A1 Bazooka, FIM-92 Stinger MANPADS, and FGM-148 Javelin CLU.
   * Merged cleanly by material (3–4 draw calls when equipped), depth-cleared on renderingGroupId = 2, and precompiled!
   */
  private buildCustomLauncherRig(def: WeaponDef): LoadedWeaponRig {
    const root = new TransformNode(`fp_${def.id}_root`, this.scene);
    const collectedMeshes: AbstractMesh[] = [];

    const oliveMat = new PBRMaterial(`fp_${def.id}_olive`, this.scene);
    oliveMat.albedoTexture = this.assets.textures.armorDiff;
    oliveMat.bumpTexture = this.assets.textures.armorNor;
    oliveMat.bumpTexture.level = 0.55;
    oliveMat.albedoColor = def.id === 'javelin' ? new Color3(0.32, 0.34, 0.24) : new Color3(0.23, 0.29, 0.19);
    oliveMat.metallic = 0.08;
    oliveMat.roughness = 0.86;
    oliveMat.environmentIntensity = 0.42;

    const darkMat = new PBRMaterial(`fp_${def.id}_dark`, this.scene);
    darkMat.albedoTexture = this.assets.textures.steelDiff;
    darkMat.bumpTexture = this.assets.textures.steelNor;
    darkMat.bumpTexture.level = 0.5;
    darkMat.albedoColor = new Color3(0.11, 0.12, 0.13);
    darkMat.metallic = 0.34;
    darkMat.roughness = 0.64;
    darkMat.environmentIntensity = 0.55;

    const accentMat = new PBRMaterial(`fp_${def.id}_accent`, this.scene);
    if (def.id === 'bazooka') {
      accentMat.albedoTexture = this.assets.textures.barkDiff;
      accentMat.albedoColor = new Color3(0.46, 0.28, 0.14); // Walnut shoulder stock & grip
      accentMat.metallic = 0.05;
      accentMat.roughness = 0.76;
    } else {
      accentMat.albedoColor = new Color3(0.86, 0.68, 0.14); // Military yellow-amber hazard band
      accentMat.metallic = 0.12;
      accentMat.roughness = 0.58;
    }

    const lensMat = new PBRMaterial(`fp_${def.id}_lens`, this.scene);
    lensMat.albedoColor = def.id === 'javelin' ? new Color3(0.08, 0.36, 0.24) : new Color3(0.10, 0.26, 0.42);
    lensMat.emissiveColor = def.id === 'javelin' ? new Color3(0.05, 0.22, 0.14) : new Color3(0.06, 0.18, 0.28);
    lensMat.metallic = 0.75;
    lensMat.roughness = 0.14;

    const oliveParts: Mesh[] = [];
    const darkParts: Mesh[] = [];
    const accentParts: Mesh[] = [];
    const lensParts: Mesh[] = [];

    const addCyl = (
      arr: Mesh[],
      name: string,
      opts: { diameter?: number; diameterTop?: number; diameterBottom?: number; height: number; tessellation?: number },
      x: number,
      y: number,
      z: number,
      rx = Math.PI * 0.5,
      ry = 0,
      rz = 0
    ) => {
      const m = MeshBuilder.CreateCylinder(name, { tessellation: 14, ...opts }, this.scene);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      arr.push(m);
    };
    const addBox = (
      arr: Mesh[],
      name: string,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0
    ) => {
      const m = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, this.scene);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      arr.push(m);
    };

    let muzzleOffset = new Vector3(0, 0.02, 0.68);
    let hipPos = new Vector3(0.23, -0.185, 0.44);
    let adsPos = new Vector3(0.118, -0.092, 0.48);
    let leftGrip = new Vector3(-0.006, -0.052, 0.28);
    let rightGrip = new Vector3(0.005, -0.072, 0.06);

    if (def.id === 'bazooka') {
      // Classic M9A1 Bazooka: matte olive steel barrel, sleek venturi exhaust collar, muzzle blast shield, walnut stock & open ladder sight!
      // All vertices sit at z_local >= -0.10 so z_cam >= +0.38 in ADS (+0.28 at peak recoil >> camera.minZ 0.08) with ZERO near-plane clip or looming rear disc!
      addCyl(oliveParts, 'baz_tube', { diameter: 0.064, height: 0.72 }, 0, 0.02, 0.30);
      addCyl(oliveParts, 'baz_bell', { diameterTop: 0.064, diameterBottom: 0.084, height: 0.06 }, 0, 0.02, -0.07);
      addCyl(darkParts, 'baz_muzzle_lip', { diameter: 0.074, height: 0.036 }, 0, 0.02, 0.65);
      addCyl(darkParts, 'baz_band_f', { diameter: 0.072, height: 0.032 }, 0, 0.02, 0.40);
      addCyl(darkParts, 'baz_band_m', { diameter: 0.072, height: 0.036 }, 0, 0.02, 0.16);
      addCyl(darkParts, 'baz_band_r', { diameter: 0.074, height: 0.024 }, 0, 0.02, -0.03);
      // Iconic flared muzzle blast shield collar & flip-up open ladder sight on left side
      addCyl(darkParts, 'baz_shield', { diameterTop: 0.118, diameterBottom: 0.078, height: 0.044 }, 0, 0.02, 0.57);
      addBox(darkParts, 'baz_sight_arm', 0.088, 0.010, 0.012, -0.074, 0.044, 0.24);
      addBox(darkParts, 'baz_sight_stem', 0.006, 0.032, 0.008, -0.118, 0.060, 0.24);
      addBox(darkParts, 'baz_sight_l', 0.004, 0.034, 0.008, -0.137, 0.092, 0.24);
      addBox(darkParts, 'baz_sight_r', 0.004, 0.034, 0.008, -0.099, 0.092, 0.24);
      addBox(darkParts, 'baz_sight_top', 0.042, 0.004, 0.008, -0.118, 0.109, 0.24);
      addBox(darkParts, 'baz_sight_bot', 0.042, 0.004, 0.008, -0.118, 0.075, 0.24);
      addBox(darkParts, 'baz_sight_pip', 0.003, 0.011, 0.006, -0.118, 0.082, 0.24);
      // Walnut wooden shoulder stock, foregrip & angled trigger grip
      addBox(accentParts, 'baz_stock', 0.036, 0.052, 0.14, 0, -0.034, -0.01);
      addBox(accentParts, 'baz_pgrip', 0.030, 0.088, 0.040, 0, -0.060, 0.08, -0.24);
      addBox(darkParts, 'baz_tguard', 0.014, 0.034, 0.052, 0, -0.044, 0.13);
      addBox(accentParts, 'baz_foregrip', 0.032, 0.040, 0.11, 0, -0.028, 0.30);
      muzzleOffset = new Vector3(0, 0.02, 0.70);
      hipPos = new Vector3(0.23, -0.185, 0.44);
      adsPos = new Vector3(0.118, -0.092, 0.48);
      leftGrip = new Vector3(-0.004, -0.050, 0.30);
      rightGrip = new Vector3(0.006, -0.070, 0.08);
    } else if (def.id === 'stinger') {
      // Authentic FIM-92 Stinger MANPADS: matte olive launch tube, folding IFF antenna grid, BCU coolant cylinder & HOLLOW open optical sight frame!
      // All vertices sit at z_local >= -0.095 so z_cam >= +0.385 in ADS (+0.285 at peak recoil >> camera.minZ 0.08) with sleek right-shoulder framing!
      addCyl(oliveParts, 'stg_tube', { diameter: 0.070, height: 0.72 }, 0, 0.018, 0.30);
      addCyl(darkParts, 'stg_bumper_f', { diameter: 0.088, height: 0.062 }, 0, 0.018, 0.65);
      addCyl(darkParts, 'stg_bumper_r', { diameter: 0.082, height: 0.048 }, 0, 0.018, -0.07);
      addCyl(accentParts, 'stg_band', { diameter: 0.074, height: 0.040 }, 0, 0.018, 0.46);
      // Iconic rectangular folding IFF Interrogator Antenna frame on front-left (cleanly below center sightline in ADS!)
      addBox(darkParts, 'stg_iff_mount', 0.044, 0.022, 0.034, -0.052, 0.018, 0.48);
      addBox(darkParts, 'stg_iff_top', 0.102, 0.008, 0.009, -0.116, 0.048, 0.48);
      addBox(darkParts, 'stg_iff_bot', 0.102, 0.008, 0.009, -0.116, -0.012, 0.48);
      addBox(darkParts, 'stg_iff_l', 0.008, 0.068, 0.009, -0.164, 0.018, 0.48);
      addBox(darkParts, 'stg_iff_mid', 0.007, 0.064, 0.009, -0.116, 0.018, 0.48);
      addBox(darkParts, 'stg_iff_r', 0.008, 0.068, 0.009, -0.068, 0.018, 0.48);
      // Gripstock assembly + angled BCU Battery Coolant Unit cylinder underneath!
      addBox(darkParts, 'stg_gripstock', 0.044, 0.048, 0.24, 0, -0.036, 0.22);
      addBox(darkParts, 'stg_pgrip', 0.030, 0.088, 0.040, 0, -0.070, 0.10, -0.22);
      addCyl(darkParts, 'stg_bcu', { diameter: 0.044, height: 0.14 }, 0.028, -0.064, 0.32, Math.PI * 0.5 + 0.34, 0, -0.22);
      // Authentic HOLLOW open rectangular optical rangefinder sight frame on left side (crystal-clear dead-center sightline!)
      addBox(darkParts, 'stg_sight_arm', 0.088, 0.010, 0.016, -0.074, 0.046, 0.22);
      addBox(darkParts, 'stg_sight_stem', 0.008, 0.024, 0.016, -0.118, 0.058, 0.22);
      addBox(darkParts, 'stg_sight_l', 0.006, 0.048, 0.018, -0.146, 0.092, 0.22);
      addBox(darkParts, 'stg_sight_r', 0.006, 0.048, 0.018, -0.090, 0.092, 0.22);
      addBox(darkParts, 'stg_sight_top', 0.062, 0.006, 0.018, -0.118, 0.114, 0.22);
      addBox(darkParts, 'stg_sight_bot', 0.062, 0.006, 0.018, -0.118, 0.070, 0.22);
      addBox(darkParts, 'stg_sight_tick_l', 0.007, 0.0025, 0.004, -0.139, 0.092, 0.22);
      addBox(darkParts, 'stg_sight_tick_r', 0.007, 0.0025, 0.004, -0.097, 0.092, 0.22);
      addBox(lensParts, 'stg_sight_led', 0.006, 0.006, 0.006, -0.138, 0.077, 0.22);
      muzzleOffset = new Vector3(0, 0.018, 0.72);
      hipPos = new Vector3(0.235, -0.185, 0.44);
      adsPos = new Vector3(0.118, -0.092, 0.48);
      leftGrip = new Vector3(-0.010, -0.056, 0.30);
      rightGrip = new Vector3(0.006, -0.076, 0.10);
    } else {
      // Authentic FGM-148 Javelin: chunky composite tube, foam shock end-caps, yellow band, and side CLU Thermal Command Launch Unit!
      addCyl(oliveParts, 'jav_tube', { diameter: 0.114, height: 0.74 }, 0.028, 0.022, 0.15);
      addCyl(darkParts, 'jav_cap_f', { diameterTop: 0.148, diameterBottom: 0.142, height: 0.095 }, 0.028, 0.022, 0.54);
      addCyl(darkParts, 'jav_cap_r', { diameterTop: 0.142, diameterBottom: 0.148, height: 0.09 }, 0.028, 0.022, -0.22);
      addCyl(accentParts, 'jav_band', { diameter: 0.120, height: 0.052 }, 0.028, 0.022, 0.36);
      // Iconic bulky CLU (Command Launch Unit) housing on the left side with dual thermal/daylight lenses & twin grips!
      addBox(darkParts, 'jav_clu_main', 0.115, 0.125, 0.24, -0.072, -0.005, 0.14);
      addBox(darkParts, 'jav_clu_hood', 0.095, 0.058, 0.11, -0.072, 0.056, 0.17);
      addCyl(lensParts, 'jav_clu_lens_main', { diameter: 0.048, height: 0.024 }, -0.082, 0.004, 0.27);
      addCyl(lensParts, 'jav_clu_lens_day', { diameter: 0.026, height: 0.024 }, -0.042, 0.036, 0.27);
      addBox(darkParts, 'jav_grip_l', 0.030, 0.095, 0.038, -0.118, -0.074, 0.14, -0.12, 0, 0.14);
      addBox(darkParts, 'jav_grip_r', 0.030, 0.095, 0.038, 0.022, -0.074, 0.10, -0.12, 0, -0.12);
      muzzleOffset = new Vector3(0.028, 0.022, 0.62);
      hipPos = new Vector3(0.22, -0.190, 0.48);
      adsPos = new Vector3(0.072, -0.015, 0.46);
      leftGrip = new Vector3(-0.115, -0.078, 0.14);
      rightGrip = new Vector3(0.022, -0.078, 0.10);
    }

    const commitGroup = (parts: Mesh[], mat: PBRMaterial, suffix: string) => {
      if (parts.length === 0) return;
      const mrg = parts.length === 1 ? parts[0] : Mesh.MergeMeshes(parts, true, true, undefined, false, false)!;
      mrg.name = `fp_${def.id}_${suffix}`;
      mrg.material = mat;
      mrg.parent = root;
      mrg.renderingGroupId = 2;
      mrg.isPickable = false;
      mrg.alwaysSelectAsActiveMesh = true;
      collectedMeshes.push(mrg);
      this.muzzleLight.excludedMeshes.push(mrg);
    };

    commitGroup(oliveParts, oliveMat, 'olive');
    commitGroup(darkParts, darkMat, 'dark');
    commitGroup(accentParts, accentMat, 'accent');
    commitGroup(lensParts, lensMat, 'lens');

    root.parent = this.weaponPivot;
    root.setEnabled(false);

    const rig: LoadedWeaponRig = {
      root,
      boltNode: null,
      magNode: null,
      muzzleOffset,
      hipPos,
      adsPos,
      leftGrip,
      rightGrip,
      meshes: collectedMeshes,
    };
    this.weapons.set(def.id, rig);
    return rig;
  }

  private ensureWeaponLoaded(def: WeaponDef): LoadedWeaponRig | null {
    const existing = this.weapons.get(def.id);
    if (existing) return existing;

    if (def.id === 'bazooka' || def.id === 'stinger' || def.id === 'javelin') {
      return this.buildCustomLauncherRig(def);
    }

    const inst = this.assets.instantiate(def.modelKey, `fp_${def.id}`, true);
    if (!inst) return null;

    const targetLen =
      def.category === 'pistol'
        ? 0.26
        : def.category === 'smg'
        ? 0.56
        : def.category === 'sniper'
        ? 0.94
        : def.category === 'launcher'
        ? 1.04
        : def.category === 'lmg'
        ? 0.84
        : 0.72;

    // Use verified modelKey forward rotation (+Z muzzle downrange; Beretta M9 verified -PI/2 in Babylon LH!)
    const detectedRotY = this.assets.detectWeaponForwardRotY(inst.root, def.modelKey);
    const rotY = def.modelKey === 'weapon_pistol' ? -Math.PI * 0.5 : detectedRotY;
    const norm = this.assets.normalizeTransform(inst.root, { targetLength: targetLen, rotY, groundAtZero: false });

    // Measure true barrel muzzle tip, top Picatinny rail height & handguard underside before mounting optic!
    const targetHandguardZ =
      def.category === 'pistol'
        ? -0.045
        : def.category === 'smg'
        ? 0.095
        : def.category === 'sniper'
        ? 0.135
        : def.category === 'lmg'
        ? 0.160
        : def.category === 'launcher'
        ? 0.140
        : 0.145;
    const measured = this.measureWeaponAnchors(inst.root, targetLen, targetHandguardZ);

    const collectedMeshes: AbstractMesh[] = [];
    // Merge static weapon GLB submeshes by material while PRESERVING genuine Sketchfab PBR textures & UVs!
    this.assets.forceUpdateHierarchy(inst.root);
    const invWepRoot = inst.root.getWorldMatrix().clone().invert();
    const byMat = new Map<any, Mesh[]>();
    let wepPartIdx = 0;
    for (const m of inst.meshes) {
      if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
      if (m.skeleton) {
        m.renderingGroupId = 2;
        m.isPickable = false;
        m.alwaysSelectAsActiveMesh = true;
        collectedMeshes.push(m);
        continue;
      }
      m.computeWorldMatrix(true);
      const relMat = m.getWorldMatrix().multiply(invWepRoot);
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
      const uvs =
        srcVd.uvs && srcVd.uvs.length === vCount * 2
          ? new Float32Array(srcVd.uvs)
          : new Float32Array(vCount * 2);
      const cleanVd = new VertexData();
      cleanVd.positions = pos;
      cleanVd.indices = idx;
      cleanVd.normals = nrm;
      cleanVd.uvs = uvs;
      cleanVd.transform(relMat);
      // Re-normalize transformed normals after uniform scaling so Sketchfab PBR/bump maps shade accurately!
      const tNrm = cleanVd.normals as Float32Array;
      for (let ni = 0; ni < tNrm.length; ni += 3) {
        const nx = tNrm[ni];
        const ny = tNrm[ni + 1];
        const nz = tNrm[ni + 2];
        const nl = Math.hypot(nx, ny, nz);
        if (nl > 1e-6) {
          const inv = 1 / nl;
          tNrm[ni] = nx * inv;
          tNrm[ni + 1] = ny * inv;
          tNrm[ni + 2] = nz * inv;
        }
      }
      const part = new Mesh(`fp_wep_part_${def.id}_${wepPartIdx++}`, this.scene);
      cleanVd.applyToMesh(part, false);
      const matKey = m.material ?? null;
      if (!byMat.has(matKey)) byMat.set(matKey, []);
      byMat.get(matKey)!.push(part);
      m.setEnabled(false);
    }
    let grpIdx = 0;
    for (const [mat, parts] of byMat.entries()) {
      const mrg = parts.length === 1 ? parts[0] : Mesh.MergeMeshes(parts, true, true, undefined, false, false);
      if (mrg) {
        mrg.name = `fp_wep_mrg_${def.id}_${grpIdx++}`;
        if (def.modelKey === 'weapon_smg') {
          // Grounded matte Parkerized gunmetal & tactical polymer finish for Engineer MP5SD (eliminates neon arcade stripes!)
          const smgMat = new PBRMaterial(`fp_mp5sd_tactical_pbr_${grpIdx}`, this.scene);
          smgMat.albedoTexture = this.assets.textures.steelDiff;
          smgMat.bumpTexture = this.assets.textures.steelNor;
          smgMat.bumpTexture.level = 0.65;
          smgMat.albedoColor = new Color3(0.20, 0.215, 0.23);
          smgMat.metallic = 0.58;
          smgMat.roughness = 0.44;
          smgMat.environmentIntensity = 0.85;
          mrg.material = smgMat;
        } else if (mat) {
          mrg.material = mat;
        }
        mrg.parent = inst.root;
        mrg.renderingGroupId = 2;
        mrg.isPickable = false;
        mrg.alwaysSelectAsActiveMesh = true;
        collectedMeshes.push(mrg);
      }
    }

    // Mount real EOTech holographic sight GLB flush on measured top Picatinny rail for HK416 & MP5SD!
    let opticReticleLocalY: number | null = null;
    if (def.opticModelKey && this.assets.has(def.opticModelKey)) {
      const optic = this.assets.instantiate(def.opticModelKey, `fp_opt_${def.id}`, true);
      if (optic) {
        const optRotY = this.assets.detectWeaponForwardRotY(optic.root, def.opticModelKey);
        const optNorm = this.assets.normalizeTransform(optic.root, { targetLength: 0.092, rotY: optRotY, groundAtZero: true });
        this.assets.forceUpdateHierarchy(optic.root);

        const railSeatY = Math.max(norm.size.y * 0.25, measured.railTopY - 0.004);
        const holoMount = new TransformNode(`fp_opt_mount_${def.id}`, this.scene);
        holoMount.parent = inst.root;
        holoMount.position.set(0, railSeatY, -0.015);
        // Sleek compact 3D EOTech EXPS3 / BF4 Coyote holo hood (crisp low-profile silhouette!)
        holoMount.scaling.set(1.06, 0.84, 0.50);

        const invOptRoot = optic.root.getWorldMatrix().clone().invert();
        const opaqueParts: Mesh[] = [];
        for (let oi = 0; oi < optic.meshes.length; oi++) {
          const om = optic.meshes[oi];
          if (!(om instanceof Mesh) || om.getTotalVertices() === 0) continue;
          const meshName = om.name.toLowerCase();
          const matName = (om.material?.name ?? '').toLowerCase();
          if (meshName.includes('reticle') || matName.includes('reticle')) {
            continue;
          }
          if (meshName.includes('glass') || matName.includes('lens') || matName.includes('glass')) {
            om.computeWorldMatrix(true);
            const relMat = om.getWorldMatrix().multiply(invOptRoot);
            const srcVd = VertexData.ExtractFromMesh(om, true, true);
            if (!srcVd.positions || srcVd.positions.length === 0) continue;
            const pos = new Float32Array(srcVd.positions);
            const vCount = pos.length / 3;
            const idx = srcVd.indices && srcVd.indices.length > 0 ? Array.from(srcVd.indices) : Array.from({ length: vCount }, (_, i) => i);
            const gVd = new VertexData();
            gVd.positions = pos;
            gVd.indices = idx;
            gVd.normals = srcVd.normals && srcVd.normals.length === pos.length ? new Float32Array(srcVd.normals) : null;
            gVd.transform(relMat);
            const glassMesh = new Mesh(`fp_opt_lens_${def.id}_${oi}`, this.scene);
            gVd.applyToMesh(glassMesh, false);
            glassMesh.material = om.material;
            glassMesh.parent = holoMount;
            glassMesh.renderingGroupId = 2;
            glassMesh.alphaIndex = 2;
            glassMesh.isPickable = false;
            glassMesh.alwaysSelectAsActiveMesh = true;
            collectedMeshes.push(glassMesh);
          } else {
            om.computeWorldMatrix(true);
            const relMat = om.getWorldMatrix().multiply(invOptRoot);
            const srcVd = VertexData.ExtractFromMesh(om, true, true);
            if (!srcVd.positions || srcVd.positions.length === 0) continue;
            const pos = new Float32Array(srcVd.positions);
            const vCount = pos.length / 3;
            const idx = srcVd.indices && srcVd.indices.length > 0 ? Array.from(srcVd.indices) : Array.from({ length: vCount }, (_, i) => i);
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
            cleanVd.transform(relMat);
            const part = new Mesh(`fp_opt_part_${def.id}_${oi}`, this.scene);
            cleanVd.applyToMesh(part, false);
            opaqueParts.push(part);
          }
        }
        optic.root.dispose(false, false);

        if (opaqueParts.length > 0) {
          const holoMerged = Mesh.MergeMeshes(opaqueParts, true, true, undefined, false, false);
          if (holoMerged) {
            holoMerged.name = `fp_opt_body_${def.id}`;
            const holoBodyMat = new PBRMaterial(`fp_opt_mat_${def.id}`, this.scene);
            holoBodyMat.albedoColor = new Color3(0.045, 0.048, 0.052);
            holoBodyMat.metallic = 0.24;
            holoBodyMat.roughness = 0.72;
            holoBodyMat.specularIntensity = 0.22;
            holoBodyMat.environmentIntensity = 0.35;
            holoBodyMat.backFaceCulling = false;
            holoMerged.material = holoBodyMat;
            holoMerged.parent = holoMount;
            holoMerged.renderingGroupId = 2;
            holoMerged.isPickable = false;
            holoMerged.alwaysSelectAsActiveMesh = true;
            collectedMeshes.push(holoMerged);
          }
        }

        // Razor-sharp glowing 65-MOA crimson EOTech reticle suspended inside the crystal-clear lens window!
        const retPlane = MeshBuilder.CreatePlane(`fp_holo_reticle_${def.id}`, { size: 0.024 }, this.scene);
        retPlane.parent = holoMount;
        retPlane.position.set(0, optNorm.size.y * 0.62, -0.004);
        retPlane.scaling.set(1 / 1.06, 1 / 0.84, 1);
        retPlane.material = this.holoReticleMat;
        retPlane.renderingGroupId = 2;
        retPlane.alphaIndex = 12;
        retPlane.isPickable = false;
        retPlane.alwaysSelectAsActiveMesh = true;
        collectedMeshes.push(retPlane);

        opticReticleLocalY = railSeatY + optNorm.size.y * 0.62 * 0.84;
      }
    }

    // Exclude ALL viewmodel weapon & optic meshes from muzzleLight so firing NEVER blasts the EOTech white!
    for (const m of collectedMeshes) {
      this.muzzleLight.excludedMeshes.push(m);
    }

    let boltNode: TransformNode | null = null;
    let magNode: TransformNode | null = null;
    for (const n of inst.root.getChildTransformNodes(false)) {
      const ln = n.name.toLowerCase();
      if (!boltNode && ln.includes('bolt')) boltNode = n;
      if (!magNode && ln.includes('mag')) magNode = n;
    }

    inst.root.parent = this.weaponPivot;
    inst.root.setEnabled(false);

    // Classic Battlefield 4 crisp right-shoulder framing (zero near-plane clipping across all 6 Sketchfab weapons!)
    const hipPos =
      def.category === 'pistol'
        ? new Vector3(0.175, -0.155, 0.39)
        : def.category === 'launcher'
        ? new Vector3(0.220, -0.180, 0.46)
        : def.category === 'lmg'
        ? new Vector3(0.205, -0.215, 0.47)
        : def.category === 'sniper'
        ? new Vector3(0.195, -0.165, 0.46)
        : new Vector3(0.190, -0.170, 0.44);

    // Exact ADS alignment: EOTech 1-MOA red dot lands dead-center (0, 0) on HK416 & MP5SD; clean iron-sight alignment on others!
    const adsPos =
      opticReticleLocalY !== null
        ? new Vector3(0.0, -opticReticleLocalY, 0.34)
        : def.category === 'pistol'
        ? new Vector3(0.0, -0.090, 0.34)
        : def.category === 'launcher'
        ? new Vector3(0.035, -0.120, 0.38)
        : def.category === 'lmg'
        ? new Vector3(0.0, -Math.min(0.195, Math.max(0.11, measured.railTopY + 0.004)), 0.40)
        : new Vector3(0.0, -0.096, 0.34);

    // Press left support glove FLUSH into each Sketchfab weapon's measured handguard underside (zero floating air gap!)
    const leftGrip = new Vector3(
      def.category === 'pistol' ? -0.008 : -0.002,
      Math.max(-0.068, Math.min(0.042, measured.forendMinY - 0.008)),
      targetHandguardZ
    );

    const rightGrip =
      def.category === 'pistol'
        ? new Vector3(0.006, -0.056, -0.068)
        : def.category === 'sniper'
        ? new Vector3(0.006, -0.052, -0.135)
        : def.category === 'smg'
        ? new Vector3(0.006, -0.056, -0.085)
        : def.category === 'lmg'
        ? new Vector3(0.006, -0.052, -0.145)
        : new Vector3(0.005, -0.060, -0.115);

    const rig: LoadedWeaponRig = {
      root: inst.root,
      boltNode,
      magNode,
      muzzleOffset: measured.muzzle,
      hipPos,
      adsPos,
      leftGrip,
      rightGrip,
      meshes: collectedMeshes,
    };
    this.weapons.set(def.id, rig);
    return rig;
  }

  public equip(def: WeaponDef): void {
    const rig = this.ensureWeaponLoaded(def);
    this.currentWeaponId = def.id;
    for (const [id, w] of this.weapons) {
      w.root.setEnabled(this.visible && id === def.id);
    }
    if (rig) {
      this.positionArmsForWeapon(rig);
      this.muzzleFlashMesh.position.copyFrom(rig.muzzleOffset);
      this.muzzleLight.position.set(rig.muzzleOffset.x, rig.muzzleOffset.y, rig.muzzleOffset.z + 0.32);
      // Snap weaponPivot immediately so frame-1 screenshots show exact weapon framing
      this.weaponPivot.position.copyFrom(rig.hipPos);
    }
    this.recoilPitch = -0.12;
  }

  public setVisible(v: boolean): void {
    this.visible = v;
    this.armsRoot.setEnabled(v);
    for (const [id, w] of this.weapons) {
      w.root.setEnabled(v && id === this.currentWeaponId);
    }
    if (!v) {
      this.muzzleFlashMesh.setEnabled(false);
      this.muzzleLight.intensity = 0;
    }
  }

  public triggerFireKick(recoilStrength = 1.0): void {
    this.recoilVelZ -= 1.3 * recoilStrength;
    this.recoilPitchVel += 2.0 * recoilStrength;
    this.muzzleFlashTimer = 0.065;
    if (this.visible) {
      this.muzzleFlashMesh.setEnabled(true);
      this.muzzleFlashMesh.rotation.z = Math.random() * Math.PI * 2;
      const s = 0.86 + Math.random() * 0.38;
      this.muzzleFlashMesh.scaling.set(s, s, 1);
      this.muzzleLight.intensity = 1.8;
    }
  }

  public addLookSway(dx: number, dy: number): void {
    this.swayX = Math.max(-0.04, Math.min(0.04, this.swayX - dx * 0.00018));
    this.swayY = Math.max(-0.035, Math.min(0.035, this.swayY + dy * 0.00018));
  }

  private tmpBasePos = new Vector3();

  public update(
    dt: number,
    moveSpeed: number,
    isSprinting: boolean,
    isAds: boolean,
    isReloading: boolean,
    reloadProgress: number
  ): void {
    if (!this.visible || !this.currentWeaponId) return;
    const rig = this.weapons.get(this.currentWeaponId);
    if (!rig) return;

    const targetAds = isAds && !isReloading ? 1 : 0;
    this.adsBlend += (targetAds - this.adsBlend) * Math.min(1, dt * 15);
    const targetSprint = isSprinting && !isAds && !isReloading ? 1 : 0;
    this.sprintBlend += (targetSprint - this.sprintBlend) * Math.min(1, dt * 10);

    const k = 195;
    const damp = 19;
    this.recoilVelZ += (-k * this.recoilZ - damp * this.recoilVelZ) * dt;
    this.recoilZ = Math.max(-0.10, Math.min(0.04, this.recoilZ + this.recoilVelZ * dt));

    this.recoilPitchVel += (-k * this.recoilPitch - damp * this.recoilPitchVel) * dt;
    this.recoilPitch = Math.max(-0.24, Math.min(0.22, this.recoilPitch + this.recoilPitchVel * dt));

    this.swayX *= Math.pow(0.0008, dt);
    this.swayY *= Math.pow(0.0008, dt);

    if (moveSpeed > 0.4) {
      this.bobPhase += dt * (isSprinting ? 12.5 : 8.5);
    } else {
      this.bobPhase += dt * 1.6;
    }
    const bobScale = (moveSpeed > 0.4 ? (isSprinting ? 0.015 : 0.007) : 0.0018) * (1 - this.adsBlend * 0.85);
    const bobX = Math.cos(this.bobPhase) * bobScale;
    const bobY = Math.abs(Math.sin(this.bobPhase)) * bobScale * 1.15;

    this.reloadAnim = isReloading ? Math.sin(reloadProgress * Math.PI) : 0;
    if (rig.magNode) {
      rig.magNode.position.y = isReloading ? -Math.sin(reloadProgress * Math.PI) * 0.14 : 0;
    }
    if (rig.boltNode) {
      rig.boltNode.position.z = this.recoilZ * 0.55;
    }

    Vector3.LerpToRef(rig.hipPos, rig.adsPos, this.adsBlend, this.tmpBasePos);
    this.weaponPivot.position.set(
      this.tmpBasePos.x + bobX + this.swayX * (1 - this.adsBlend * 0.7) - this.sprintBlend * 0.05,
      this.tmpBasePos.y - bobY + this.swayY * (1 - this.adsBlend * 0.7) - this.sprintBlend * 0.055 - this.reloadAnim * 0.09,
      this.tmpBasePos.z + this.recoilZ - this.sprintBlend * 0.04
    );

    // Classic Battlefield inward hipfire cant (straightens dead-center on ADS!)
    const hipCantYaw = -0.075 * (1 - this.adsBlend);
    this.weaponPivot.rotation.set(
      -this.recoilPitch + this.sprintBlend * 0.18 + this.reloadAnim * 0.35,
      hipCantYaw + this.swayX * 1.4 - this.sprintBlend * 0.52 - this.reloadAnim * 0.25,
      -this.swayX * 1.8 + this.sprintBlend * 0.26 + this.reloadAnim * 0.42
    );

    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleFlashMesh.setEnabled(false);
        this.muzzleLight.intensity = 0;
      }
    }
  }
}
