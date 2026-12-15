import {
  AbstractMesh,
  Camera,
  Color3,
  DynamicTexture,
  Material,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Quaternion,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexData,
  getCanvas2DContext,
} from './babylon';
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
  adsOnlyShroud?: AbstractMesh | null;
  shadersReady?: boolean;
}

/**
 * First-Person 3D Weapon Viewmodel Rig using REAL downloaded GLB weapons + EOTech Holo Sight + Tactical M9 Bayonet!
 * - Streams weapon rigs cleanly without blocking MENU boot and compiles shaders incrementally.
 * - Depth-cleared renderingGroupId = 2 so weapons & combat knife NEVER clip into walls or terrain.
 */
export class ViewModelSystem {
  private rigAnchor: TransformNode;
  private weaponPivot: TransformNode;
  private weapons = new Map<string, LoadedWeaponRig>();
  private currentWeaponId: string | null = null;
  private savedWeaponBeforeQuickKnife: string | null = null;

  private muzzleFlashMesh: Mesh;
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

  // Tactical Combat Knife swing & quick-knife animation state
  private knifeSwingTimer = 0;
  private knifeSwingDuration = 0.34;
  private knifeSwingHeavy = false;
  private knifeSwingCombo = 0;
  private quickKnifeActive = false;
  private hitstopTimer = 0;

  private armsRoot: TransformNode;
  private armMeshes: AbstractMesh[] = [];
  private armsShadersReady = false;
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
  private sniperReticleMat: StandardMaterial;

  constructor(private scene: Scene, private camera: Camera, private assets: AssetManager) {
    this.rigAnchor = new TransformNode('fp_viewmodel_anchor', this.scene);
    this.rigAnchor.parent = this.camera;

    this.weaponPivot = new TransformNode('fp_weapon_pivot', this.scene);
    this.weaponPivot.parent = this.rigAnchor;

    this.holoReticleMat = this.createHoloReticleMaterial();
    this.sniperReticleMat = this.createSniperReticleMaterial();

    this.armsRoot = this.buildTacticalArms();
    this.armsRoot.parent = this.weaponPivot;

    this.muzzleFlashMesh = this.buildMuzzleFlashMesh();
    this.muzzleFlashMesh.parent = this.weaponPivot;
    this.muzzleFlashMesh.setEnabled(false);

    // Pre-build the procedural M9 Bayonet combat knife (<1ms, zero GLB wait) & warm arm + knife PBR shaders during MENU
    const knifeRig = this.buildCombatKnifeRig(WEAPONS.knife);
    const warmedMats = new Set<Material>();
    const armWarmups: Promise<void>[] = [];
    for (const m of this.armMeshes) {
      if (m instanceof Mesh && m.material && !warmedMats.has(m.material)) {
        warmedMats.add(m.material);
        armWarmups.push(m.material.forceCompilationAsync(m).catch(() => {}));
      }
    }
    void Promise.all(armWarmups).then(() => {
      this.armsShadersReady = true;
    });
    const knifeWarmups: Promise<void>[] = [];
    for (const m of knifeRig.meshes) {
      if (m instanceof Mesh && m.material && !warmedMats.has(m.material)) {
        warmedMats.add(m.material);
        knifeWarmups.push(m.material.forceCompilationAsync(m).catch(() => {}));
      }
    }
    void Promise.all(knifeWarmups).then(() => {
      knifeRig.shadersReady = true;
    });
  }

  /** Creates a crisp illuminated 3D mil-dot crosshair reticle for the hollowed M98B 3D sniper scope tube */
  private createSniperReticleMaterial(): StandardMaterial {
    const tex = new DynamicTexture('fp_sniper_mil_reticle_tex', 512, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    ctx.clearRect(0, 0, 512, 512);
    const cx = 256;
    const cy = 256;

    // Outer heavy duplex black stadia posts fading smoothly into crystal-clear glass core
    ctx.strokeStyle = 'rgba(10, 14, 20, 0.94)';
    ctx.lineWidth = 6;
    for (const [x1, y1, x2, y2] of [
      [12, cy, cx - 108, cy],
      [cx + 108, cy, 500, cy],
      [cx, 12, cx, cy - 108],
      [cx, cy + 108, cx, 500],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Fine internal precision crosshairs
    ctx.strokeStyle = 'rgba(12, 16, 24, 0.88)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx - 108, cy);
    ctx.lineTo(cx + 108, cy);
    ctx.moveTo(cx, cy - 108);
    ctx.lineTo(cx, cy + 108);
    ctx.stroke();

    // Evenly spaced mil-dot holdover & windage dots
    ctx.fillStyle = 'rgba(12, 16, 24, 0.92)';
    for (let k = 1; k <= 4; k++) {
      const off = k * 24;
      for (const [dx, dy] of [
        [cx - off, cy],
        [cx + off, cy],
        [cx, cy - off],
        [cx, cy + off],
      ]) {
        ctx.beginPath();
        ctx.arc(dx, dy, 3.0, 0, Math.PI * 2);
        ctx.fill();
      }
      // Subtly wider BDC elevation hash ticks below center
      ctx.fillRect(cx - (6 + k), cy + off - 1, 12 + k * 2, 2);
    }

    // Crisp red illuminated center aiming pip
    ctx.fillStyle = '#ff3618';
    ctx.beginPath();
    ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffd5c2';
    ctx.beginPath();
    ctx.arc(cx, cy, 1.8, 0, Math.PI * 2);
    ctx.fill();
    tex.update();

    const mat = new StandardMaterial('fp_sniper_reticle_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.diffuseColor = Color3.Black();
    mat.emissiveColor = new Color3(0.95, 0.95, 0.95);
    mat.useAlphaFromDiffuseTexture = true;
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.zOffset = -4;
    return mat;
  }

  /** Creates a razor-sharp illuminated crimson EOTech 65-MOA segmented ring + 1-MOA laser dot reticle */
  private createHoloReticleMaterial(): StandardMaterial {
    const tex = new DynamicTexture('fp_eotech_reticle_tex', 256, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    ctx.clearRect(0, 0, 256, 256);
    const cx = 128;
    const cy = 128;

    // Subtle micro laser bloom ONLY around center dot (crystal-clear unobstructed glass window!)
    const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, 24);
    glow.addColorStop(0.0, 'rgba(255, 72, 36, 0.34)');
    glow.addColorStop(0.45, 'rgba(255, 32, 14, 0.10)');
    glow.addColorStop(1.0, 'rgba(255, 16, 8, 0.0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 256, 256);

    // Crisp razor-thin 65-MOA outer holographic crimson ring
    ctx.strokeStyle = 'rgba(255, 44, 20, 0.96)';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(cx, cy, 60, 0, Math.PI * 2);
    ctx.stroke();

    // 4 razor-sharp cardinal hash ticks (12/3/6/9 o'clock)
    ctx.lineWidth = 2.6;
    for (const [x1, y1, x2, y2] of [
      [cx, cy - 74, cx, cy - 52],
      [cx, cy + 52, cx, cy + 74],
      [cx - 74, cy, cx - 52, cy],
      [cx + 52, cy, cx + 74, cy],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Razor-sharp precision 1-MOA center laser dot with incandescent white-orange core
    ctx.fillStyle = '#ff3618';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffe0cc';
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
    ctx.fill();
    tex.update();

    const mat = new StandardMaterial('fp_eotech_reticle_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.opacityTexture = null;
    mat.emissiveColor = new Color3(1.35, 0.22, 0.08);
    mat.diffuseColor = Color3.Black();
    mat.useAlphaFromDiffuseTexture = true;
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.zOffset = -4;
    mat.alphaMode = 1; // Additive glowing laser hologram!
    return mat;
  }

  public async preloadAll(): Promise<void> {
    let firstRig: LoadedWeaponRig | null = null;
    for (const def of Object.values(WEAPONS)) {
      const rig = this.ensureWeaponLoaded(def);
      if (rig && !firstRig) {
        firstRig = rig;
      }
      await new Promise<void>((r) => setTimeout(r, 0));
    }
    if (firstRig) {
      this.positionArmsForWeapon(firstRig);
    }
  }

  private createMulticamTexture(): DynamicTexture {
    const tex = new DynamicTexture('fp_multicam_tex', 512, this.scene, true);
    const ctx = getCanvas2DContext(tex);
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
    const ctx = getCanvas2DContext(tex);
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
    const showLeftArm = this.currentWeaponId !== 'knife';
    this.lHandNode.setEnabled(showLeftArm);
    this.lElbowJoint.setEnabled(showLeftArm);
    this.lUpperArmMesh.setEnabled(showLeftArm);
    this.lForearmMesh.setEnabled(showLeftArm);
    this.lWristMesh.setEnabled(showLeftArm);
    this.lWatchMesh.setEnabled(showLeftArm);

    if (showLeftArm) {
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
    }

    // Right trigger hand wrapped tightly around the grip -> exiting smoothly lower-right!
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
    const ctx = getCanvas2DContext(tex);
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
    // Natural athletic brachioradialis taper flowing smoothly from broad elbow cuff into compact Nomex wrist gauntlet
    const radii = [baseR * 1.18, midR * 1.24, midR * 1.14, wristR * 1.08, wristR * 1.02, wristR * 1.04, wristR * 0.92];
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
    // Crossed 3D volumetric muzzle blast: radial front star + forward-jetting horizontal & vertical gas plumes!
    const planeFront = MeshBuilder.CreatePlane('fp_muzzle_flash_f', { size: 0.26 }, this.scene);
    const planeDiag = MeshBuilder.CreatePlane('fp_muzzle_flash_d', { size: 0.21 }, this.scene);
    planeDiag.rotation.z = Math.PI * 0.25;
    planeDiag.position.z = 0.04;
    const planeAxialH = MeshBuilder.CreatePlane('fp_muzzle_flash_h', { width: 0.34, height: 0.16 }, this.scene);
    planeAxialH.rotation.y = Math.PI * 0.5;
    planeAxialH.position.z = 0.14;
    const planeAxialV = MeshBuilder.CreatePlane('fp_muzzle_flash_v', { width: 0.34, height: 0.16 }, this.scene);
    planeAxialV.rotation.y = Math.PI * 0.5;
    planeAxialV.rotation.z = Math.PI * 0.5;
    planeAxialV.position.z = 0.14;

    const mat = new StandardMaterial('fp_muzzle_flash_mat', this.scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.opacityTexture = tex;
    mat.emissiveColor = new Color3(1.55, 1.12, 0.52);
    mat.diffuseColor = Color3.Black();
    mat.useAlphaFromDiffuseTexture = true;
    mat.backFaceCulling = false;
    mat.disableLighting = true;
    mat.disableDepthWrite = true;
    mat.alphaMode = 1; // Additive HDR flash glow!

    for (const p of [planeFront, planeDiag, planeAxialH, planeAxialV]) {
      p.material = mat;
      p.bakeCurrentTransformIntoVertices();
    }
    const merged = Mesh.MergeMeshes([planeFront, planeDiag, planeAxialH, planeAxialV], true, true, undefined, false, false) ?? planeFront;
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

  /** Procedural weathered NATO military olive-drab & stenciled ordnance tube texture for Bazooka / Stinger / Javelin */
  private createLauncherTubeTexture(id: string): DynamicTexture {
    const tex = new DynamicTexture(`fp_${id}_stencil_tex`, 512, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = id === 'javelin' ? '#4f553c' : id === 'stinger' ? '#3d4a34' : '#3a4630';
    ctx.fillRect(0, 0, 512, 512);

    let s = id === 'javelin' ? 51209 : id === 'stinger' ? 67411 : 33821;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    // Weathered fiberglass/painted-steel tonal grime & field handling scuffs
    for (let i = 0; i < 650; i++) {
      const dark = i % 2 === 0;
      ctx.fillStyle = dark ? 'rgba(20, 24, 16, 0.14)' : 'rgba(176, 178, 146, 0.10)';
      ctx.fillRect(rnd() * 512, rnd() * 512, 6 + rnd() * 28, 2 + rnd() * 9);
    }
    // Fine bare-metal edge scratches along tube circumference
    ctx.strokeStyle = 'rgba(182, 188, 192, 0.22)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 32; i++) {
      const y = rnd() * 512;
      ctx.beginPath();
      ctx.moveTo(rnd() * 440, y);
      ctx.lineTo(rnd() * 512, y + (rnd() - 0.5) * 6);
      ctx.stroke();
    }
    // Crisp NATO yellow/white military ordnance stencil bands & lettering
    ctx.fillStyle = 'rgba(218, 178, 42, 0.86)';
    ctx.fillRect(0, 92, 512, 18);
    ctx.fillStyle = 'rgba(232, 226, 204, 0.78)';
    ctx.font = '700 22px monospace';
    const label =
      id === 'javelin'
        ? 'FGM-148A // HEAT-MP-T // LOT 04-88'
        : id === 'stinger'
        ? 'FIM-92C STINGER // IR-MANPADS'
        : 'M9A1 2.36 IN // LAUNCHER AT';
    ctx.fillText(label, 22, 220);
    ctx.fillText('DANGER — BACKBLAST AREA CLEAR', 22, 256);
    ctx.fillRect(22, 272, 220, 4);
    tex.update();
    return tex;
  }

  /**
   * Sculpted multi-material PBR first-person rigs for M9A1 Bazooka, FIM-92 Stinger MANPADS, and FGM-148 Javelin CLU.
   * Merged cleanly by material (3–4 draw calls when equipped), depth-cleared on renderingGroupId = 2, and precompiled!
   */
  private buildCustomLauncherRig(def: WeaponDef): LoadedWeaponRig {
    const root = new TransformNode(`fp_${def.id}_root`, this.scene);
    const collectedMeshes: AbstractMesh[] = [];

    const oliveMat = new PBRMaterial(`fp_${def.id}_olive`, this.scene);
    oliveMat.albedoTexture = this.createLauncherTubeTexture(def.id);
    oliveMat.bumpTexture = this.assets.textures.armorNor;
    oliveMat.bumpTexture.level = 0.62;
    oliveMat.albedoColor = new Color3(0.95, 0.94, 0.90);
    oliveMat.metallic = 0.14;
    oliveMat.roughness = 0.78;
    oliveMat.environmentIntensity = 0.62;

    // Weathered matte Parkerized gunmetal / tactical polymer (sunlit readable edge contrast — ZERO Vantablack brick!)
    const darkMat = new PBRMaterial(`fp_${def.id}_dark`, this.scene);
    darkMat.albedoTexture = this.assets.textures.steelDiff;
    darkMat.bumpTexture = this.assets.textures.steelNor;
    darkMat.bumpTexture.level = 0.58;
    darkMat.albedoColor = def.id === 'javelin' ? new Color3(0.28, 0.30, 0.27) : new Color3(0.22, 0.24, 0.26);
    darkMat.metallic = def.id === 'javelin' ? 0.24 : 0.42;
    darkMat.roughness = def.id === 'javelin' ? 0.66 : 0.54;
    darkMat.environmentIntensity = 0.68;

    const accentMat = new PBRMaterial(`fp_${def.id}_accent`, this.scene);
    if (def.id === 'bazooka') {
      accentMat.albedoTexture = this.assets.textures.barkDiff;
      accentMat.albedoColor = new Color3(0.52, 0.32, 0.16); // Oiled walnut shoulder stock & grip
      accentMat.metallic = 0.05;
      accentMat.roughness = 0.72;
    } else {
      accentMat.albedoColor = new Color3(0.90, 0.72, 0.16); // Military yellow-amber hazard band
      accentMat.metallic = 0.12;
      accentMat.roughness = 0.54;
    }

    // Coated germanium IR/optical glass with glossy clearcoat anti-reflective sheen
    const lensMat = new PBRMaterial(`fp_${def.id}_lens`, this.scene);
    lensMat.albedoColor = def.id === 'javelin' ? new Color3(0.10, 0.42, 0.30) : new Color3(0.12, 0.32, 0.48);
    lensMat.emissiveColor = def.id === 'javelin' ? new Color3(0.06, 0.26, 0.18) : new Color3(0.06, 0.18, 0.30);
    lensMat.metallic = 0.68;
    lensMat.roughness = 0.10;
    lensMat.clearCoat.isEnabled = true;
    lensMat.clearCoat.intensity = 1.0;
    lensMat.clearCoat.roughness = 0.05;

    const oliveParts: Mesh[] = [];
    const darkParts: Mesh[] = [];
    const cluParts: Mesh[] = [];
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
      addCyl(oliveParts, 'baz_tube', { diameter: 0.064, height: 0.72 }, 0, 0.02, 0.30);
      const bazBell = MeshBuilder.CreateLathe(
        'baz_bell',
        {
          shape: [
            new Vector3(0.0, 0.008, 0),
            new Vector3(0.027, 0.008, 0),
            new Vector3(0.037, -0.030, 0),
            new Vector3(0.044, -0.030, 0),
            new Vector3(0.032, 0.030, 0),
            new Vector3(0.0, 0.030, 0),
          ],
          tessellation: 18,
          sideOrientation: Mesh.DOUBLESIDE,
        },
        this.scene
      );
      bazBell.position.set(0, 0.02, -0.07);
      bazBell.rotation.set(Math.PI * 0.5, 0, 0);
      darkParts.push(bazBell);
      addCyl(darkParts, 'baz_muzzle_lip', { diameter: 0.074, height: 0.036 }, 0, 0.02, 0.65);
      addCyl(darkParts, 'baz_band_f', { diameter: 0.072, height: 0.032 }, 0, 0.02, 0.40);
      addCyl(darkParts, 'baz_band_m', { diameter: 0.072, height: 0.036 }, 0, 0.02, 0.16);
      addCyl(darkParts, 'baz_band_r', { diameter: 0.074, height: 0.024 }, 0, 0.02, -0.03);
      addCyl(darkParts, 'baz_shield', { diameterTop: 0.118, diameterBottom: 0.078, height: 0.044 }, 0, 0.02, 0.57);
      addBox(darkParts, 'baz_sight_arm', 0.088, 0.010, 0.012, -0.074, 0.044, 0.24);
      addBox(darkParts, 'baz_sight_stem', 0.006, 0.032, 0.008, -0.118, 0.060, 0.24);
      addBox(darkParts, 'baz_sight_l', 0.004, 0.034, 0.008, -0.137, 0.092, 0.24);
      addBox(darkParts, 'baz_sight_r', 0.004, 0.034, 0.008, -0.099, 0.092, 0.24);
      addBox(darkParts, 'baz_sight_top', 0.042, 0.004, 0.008, -0.118, 0.109, 0.24);
      addBox(darkParts, 'baz_sight_bot', 0.042, 0.004, 0.008, -0.118, 0.075, 0.24);
      addBox(darkParts, 'baz_sight_pip', 0.003, 0.011, 0.006, -0.118, 0.082, 0.24);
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
      addCyl(oliveParts, 'stg_tube', { diameter: 0.070, height: 0.72 }, 0, 0.018, 0.30);
      addCyl(darkParts, 'stg_bumper_f', { diameter: 0.088, height: 0.062 }, 0, 0.018, 0.65);
      addCyl(darkParts, 'stg_bumper_r', { diameter: 0.082, height: 0.048 }, 0, 0.018, -0.07);
      addCyl(accentParts, 'stg_band', { diameter: 0.074, height: 0.040 }, 0, 0.018, 0.46);
      addBox(darkParts, 'stg_iff_mount', 0.044, 0.022, 0.034, -0.052, 0.018, 0.48);
      addBox(darkParts, 'stg_iff_top', 0.102, 0.008, 0.009, -0.116, 0.048, 0.48);
      addBox(darkParts, 'stg_iff_bot', 0.102, 0.008, 0.009, -0.116, -0.012, 0.48);
      addBox(darkParts, 'stg_iff_l', 0.008, 0.068, 0.009, -0.164, 0.018, 0.48);
      addBox(darkParts, 'stg_iff_mid', 0.007, 0.064, 0.009, -0.116, 0.018, 0.48);
      addBox(darkParts, 'stg_iff_r', 0.008, 0.068, 0.009, -0.068, 0.018, 0.48);
      addBox(darkParts, 'stg_gripstock', 0.044, 0.048, 0.24, 0, -0.036, 0.22);
      addBox(darkParts, 'stg_pgrip', 0.030, 0.088, 0.040, 0, -0.070, 0.10, -0.22);
      addCyl(darkParts, 'stg_bcu', { diameter: 0.044, height: 0.14 }, 0.028, -0.064, 0.32, Math.PI * 0.5 + 0.34, 0, -0.22);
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
      // Authentic FGM-148 Javelin: weathered olive launch tube, sculpted foam shock caps, yellow band & sculpted matte-polymer CLU with hollowed eyepiece + integral hooded day-sight!
      addCyl(oliveParts, 'jav_tube', { diameter: 0.114, height: 0.74 }, 0.028, 0.022, 0.15);
      addCyl(darkParts, 'jav_cap_f', { diameterTop: 0.148, diameterBottom: 0.142, height: 0.095 }, 0.028, 0.022, 0.54);
      addCyl(darkParts, 'jav_cap_r', { diameterTop: 0.142, diameterBottom: 0.148, height: 0.09 }, 0.028, 0.022, -0.22);
      addCyl(accentParts, 'jav_band', { diameter: 0.120, height: 0.052 }, 0.028, 0.022, 0.36);
      // Sculpted two-tone CLU chassis & contoured rear cheek housings
      addBox(cluParts, 'jav_clu_body', 0.106, 0.106, 0.20, -0.072, -0.004, 0.15);
      addBox(cluParts, 'jav_clu_hood', 0.092, 0.044, 0.14, -0.072, 0.056, 0.15, -0.10);
      addBox(cluParts, 'jav_clu_cheek_l', 0.022, 0.088, 0.16, -0.124, -0.008, 0.14, 0, 0, 0.14);
      addBox(cluParts, 'jav_clu_cheek_r', 0.022, 0.088, 0.16, -0.020, -0.008, 0.14, 0, 0, -0.14);
      addBox(cluParts, 'jav_clu_bevel', 0.084, 0.086, 0.028, -0.072, 0.004, 0.042);
      // Integral Picatinny saddle + rugged side-armored hooded open day-sight centered at (-0.072, 0.104, 0.17)
      addBox(cluParts, 'jav_sight_saddle', 0.068, 0.024, 0.058, -0.072, 0.074, 0.17);
      addBox(darkParts, 'jav_sight_base', 0.066, 0.008, 0.046, -0.072, 0.084, 0.17);
      addBox(darkParts, 'jav_sight_wing_l', 0.009, 0.042, 0.046, -0.101, 0.104, 0.17, 0, 0, -0.14);
      addBox(darkParts, 'jav_sight_wing_r', 0.009, 0.042, 0.046, -0.043, 0.104, 0.17, 0, 0, 0.14);
      addBox(darkParts, 'jav_sight_arch', 0.056, 0.007, 0.044, -0.072, 0.123, 0.17);
      addBox(lensParts, 'jav_sight_tick_l', 0.009, 0.0024, 0.004, -0.092, 0.104, 0.17);
      addBox(lensParts, 'jav_sight_tick_r', 0.009, 0.0024, 0.004, -0.052, 0.104, 0.17);
      addBox(lensParts, 'jav_sight_post_b', 0.0024, 0.007, 0.004, -0.072, 0.091, 0.17);
      // Protective ribbed rubber front corner bumpers & side thermal battery pack
      addBox(darkParts, 'jav_clu_bump_l', 0.020, 0.118, 0.050, -0.127, -0.002, 0.22);
      addBox(darkParts, 'jav_clu_bump_r', 0.020, 0.118, 0.050, -0.017, -0.002, 0.22);
      addBox(darkParts, 'jav_clu_bump_top', 0.120, 0.018, 0.046, -0.072, 0.066, 0.22);
      // Hollowed flexible rubber optical eye-relief cup + recessed coated lens glass facing -Z
      const javEyecup = MeshBuilder.CreateLathe(
        'jav_clu_eyecup_cup',
        {
          shape: [
            new Vector3(0.016, 0.016, 0),
            new Vector3(0.020, -0.016, 0),
            new Vector3(0.029, -0.022, 0),
            new Vector3(0.032, -0.012, 0),
            new Vector3(0.027, 0.022, 0),
            new Vector3(0.016, 0.022, 0),
          ],
          tessellation: 20,
          sideOrientation: Mesh.DOUBLESIDE,
        },
        this.scene
      );
      javEyecup.position.set(-0.072, 0.014, 0.018);
      javEyecup.rotation.set(Math.PI * 0.5, 0, 0);
      darkParts.push(javEyecup);
      addCyl(lensParts, 'jav_clu_eyepiece_glass', { diameter: 0.033, height: 0.006, tessellation: 18 }, -0.072, 0.014, 0.032);
      addCyl(darkParts, 'jav_clu_batt', { diameter: 0.042, height: 0.13 }, -0.130, -0.028, 0.13);
      addBox(accentParts, 'jav_clu_switch_strip', 0.044, 0.009, 0.014, -0.078, 0.048, 0.036);
      addBox(lensParts, 'jav_clu_status_led', 0.010, 0.005, 0.008, -0.046, 0.048, 0.038);
      addBox(darkParts, 'jav_clu_rotary_knob', 0.014, 0.016, 0.016, -0.038, -0.032, 0.036);
      addCyl(darkParts, 'jav_clu_lens_bezel', { diameter: 0.062, height: 0.026 }, -0.082, 0.004, 0.262);
      addCyl(lensParts, 'jav_clu_lens_main', { diameter: 0.048, height: 0.024 }, -0.082, 0.004, 0.27);
      addCyl(lensParts, 'jav_clu_lens_day', { diameter: 0.026, height: 0.024 }, -0.042, 0.036, 0.27);
      addBox(darkParts, 'jav_grip_l', 0.030, 0.095, 0.038, -0.118, -0.074, 0.14, -0.12, 0, 0.14);
      addBox(darkParts, 'jav_grip_r', 0.030, 0.095, 0.038, 0.022, -0.074, 0.10, -0.12, 0, -0.12);
      muzzleOffset = new Vector3(0.028, 0.022, 0.62);
      hipPos = new Vector3(0.22, -0.190, 0.48);
      adsPos = new Vector3(0.072, -0.104, 0.45);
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
    };

    commitGroup(oliveParts, oliveMat, 'olive');
    if (cluParts.length > 0) {
      const cluMat = new PBRMaterial(`fp_${def.id}_clu_mat`, this.scene);
      cluMat.albedoColor = new Color3(0.30, 0.34, 0.25);
      cluMat.bumpTexture = this.assets.textures.armorNor;
      cluMat.bumpTexture.level = 0.55;
      cluMat.metallic = 0.12;
      cluMat.roughness = 0.74;
      cluMat.environmentIntensity = 0.62;
      commitGroup(cluParts, cluMat, 'clu');
    }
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

  /**
   * High-detail procedural 3D M9 Bayonet Tactical Combat Knife:
   * - Parkerized carbon-steel clip-point Bowie blade + razor-honed bright steel edge bevel
   * - Recessed blood-groove fuller + serrated dorsal sawback teeth
   * - Steel tactical crossguard with M9 bayonet lug ring, ribbed OD/charcoal polymer grip & machined skull-crusher pommel!
   */
  private buildCombatKnifeRig(def: WeaponDef): LoadedWeaponRig {
    const root = new TransformNode(`fp_${def.id}_root`, this.scene);
    const collectedMeshes: AbstractMesh[] = [];

    const bladeDarkMat = new PBRMaterial('fp_knife_blade_dark', this.scene);
    bladeDarkMat.albedoColor = new Color3(0.16, 0.17, 0.19);
    bladeDarkMat.metallic = 0.88;
    bladeDarkMat.roughness = 0.34;
    bladeDarkMat.environmentIntensity = 1.15;

    const edgeSteelMat = new PBRMaterial('fp_knife_edge_steel', this.scene);
    edgeSteelMat.albedoColor = new Color3(0.76, 0.79, 0.83);
    edgeSteelMat.metallic = 0.96;
    edgeSteelMat.roughness = 0.18;
    edgeSteelMat.environmentIntensity = 1.35;

    const guardMat = new PBRMaterial('fp_knife_guard', this.scene);
    guardMat.albedoColor = new Color3(0.11, 0.12, 0.13);
    guardMat.metallic = 0.76;
    guardMat.roughness = 0.44;
    guardMat.environmentIntensity = 0.95;

    const gripMat = new PBRMaterial('fp_knife_grip', this.scene);
    gripMat.albedoColor = new Color3(0.13, 0.15, 0.11);
    gripMat.metallic = 0.04;
    gripMat.roughness = 0.88;
    gripMat.environmentIntensity = 0.55;

    const addPart = (m: Mesh, mat: PBRMaterial, px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0) => {
      m.material = mat;
      m.parent = root;
      m.position.set(px, py, pz);
      m.rotation.set(rx, ry, rz);
      m.renderingGroupId = 2;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = true;
      collectedMeshes.push(m);
      return m;
    };

    // Main grip body & 6 ergonomic tactical grip ribs
    addPart(MeshBuilder.CreateCylinder('fp_knife_handle', { diameterTop: 0.032, diameterBottom: 0.036, height: 0.135, tessellation: 14 }, this.scene), gripMat, 0, -0.005, -0.068, Math.PI * 0.5, 0, 0);
    for (let i = 0; i < 6; i++) {
      addPart(
        MeshBuilder.CreateCylinder(`fp_knife_rib_${i}`, { diameter: 0.0375, height: 0.008, tessellation: 14 }, this.scene),
        guardMat,
        0,
        -0.005,
        -0.022 - i * 0.019,
        Math.PI * 0.5,
        0,
        0
      );
    }
    // Machined steel pommel & lanyard cap
    addPart(MeshBuilder.CreateCylinder('fp_knife_pommel', { diameterTop: 0.038, diameterBottom: 0.030, height: 0.022, tessellation: 12 }, this.scene), guardMat, 0, -0.005, -0.145, Math.PI * 0.5, 0, 0);

    // Tactical crossguard + M9 bayonet barrel ring
    addPart(MeshBuilder.CreateBox('fp_knife_guard', { width: 0.020, height: 0.072, depth: 0.012 }, this.scene), guardMat, 0, 0.002, 0.004);
    addPart(MeshBuilder.CreateTorus('fp_knife_ring', { diameter: 0.026, thickness: 0.0055, tessellation: 14 }, this.scene), guardMat, 0, 0.038, 0.004, Math.PI * 0.5, 0, 0);

    // Sculpted flush M9 Bayonet clip-point Bowie blade (seamless spine -> clipped drop-point -> curved belly!)
    addPart(MeshBuilder.CreateBox('fp_knife_blade_body', { width: 0.0062, height: 0.026, depth: 0.145 }, this.scene), bladeDarkMat, 0, 0.006, 0.082);
    // Razor-honed bright brushed-steel primary bevel edge flush along underside
    addPart(MeshBuilder.CreateBox('fp_knife_blade_edge', { width: 0.0028, height: 0.0095, depth: 0.148 }, this.scene), edgeSteelMat, 0, -0.0115, 0.083);

    // Custom VertexData seamless tapered Bowie clip-point tip (zero misaligned side wedge!)
    const buildBowieTip = (name: string, z0: number, zTip: number, yTop0: number, yBot0: number, yTip: number, halfW0: number): Mesh => {
      // Cross-section at z0 (4 verts: top, right-mid, bot, left-mid) tapering cleanly to razor tip at (0, yTip, zTip)
      const yMid0 = (yTop0 + yBot0) * 0.5;
      const positions = [
        // Base ring (0..3)
        0, yTop0, z0,
        halfW0, yMid0, z0,
        0, yBot0, z0,
        -halfW0, yMid0, z0,
        // Sharp tip (4)
        0, yTip, zTip,
      ];
      const indices = [
        // 4 tapered blade tip faces (outward normals)
        0, 1, 4,
        1, 2, 4,
        2, 3, 4,
        3, 0, 4,
        // Base cap
        0, 3, 2,
        0, 2, 1,
      ];
      const normals: number[] = [];
      VertexData.ComputeNormals(positions, indices, normals);
      const vd = new VertexData();
      vd.positions = positions;
      vd.indices = indices;
      vd.normals = normals;
      const m = new Mesh(name, this.scene);
      vd.applyToMesh(m, false);
      return m;
    };
    // Parkerized clip-point upper tip + bright honed belly edge tip seamlessly joined at z = 0.154 -> 0.242!
    addPart(buildBowieTip('fp_knife_tip_body', 0.153, 0.240, 0.019, -0.007, 0.004, 0.0034), bladeDarkMat, 0, 0, 0);
    addPart(buildBowieTip('fp_knife_tip_edge', 0.154, 0.244, -0.006, -0.0165, 0.003, 0.0018), edgeSteelMat, 0, 0, 0);

    // Recessed blood-groove fuller on both sides of the blade
    addPart(MeshBuilder.CreateBox('fp_knife_fuller', { width: 0.0072, height: 0.0068, depth: 0.108 }, this.scene), guardMat, 0, 0.009, 0.078);

    // 7 crisp serrated sawback spine teeth
    for (let i = 0; i < 7; i++) {
      addPart(
        MeshBuilder.CreateBox(`fp_knife_tooth_${i}`, { width: 0.0045, height: 0.0055, depth: 0.0075 }, this.scene),
        edgeSteelMat,
        0,
        0.021,
        0.030 + i * 0.014,
        0.55,
        0,
        0
      );
    }

    // Heroic upright-forward one-handed tactical knife ready stance (negative X pitches blade UPWARD in Babylon LH!)
    root.rotation.set(-0.34, -0.42, 0.24);
    root.parent = this.weaponPivot;
    root.setEnabled(false);

    const rig: LoadedWeaponRig = {
      root,
      boltNode: null,
      magNode: null,
      muzzleOffset: new Vector3(0, 0, 0.25),
      hipPos: new Vector3(0.18, -0.10, 0.36),
      adsPos: new Vector3(0.13, -0.08, 0.40),
      leftGrip: new Vector3(-0.48, -0.38, -0.14),
      rightGrip: new Vector3(0.02, -0.03, -0.055),
      meshes: collectedMeshes,
    };
    this.weapons.set(def.id, rig);
    return rig;
  }

  private ensureWeaponLoaded(def: WeaponDef): LoadedWeaponRig | null {
    const existing = this.weapons.get(def.id);
    if (existing) return existing;

    if (def.id === 'knife') {
      return this.buildCombatKnifeRig(def);
    }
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
    const byMat = new Map<Material | null, Mesh[]>();
    let wepPartIdx = 0;
    let scopeOpticsInfo: { cx: number; cy: number; minZ: number; maxZ: number; boreR: number; rearMinR: number; rearMaxR: number } | null = null;
    let adsOnlyShroud: AbstractMesh | null = null;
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
      if (def.id === 'm98b' && m.name.toLowerCase().includes('scope') && cleanVd.positions) {
        const tp = cleanVd.positions;
        for (let vi = 1; vi < tp.length; vi += 3) {
          tp[vi] += 0.0075;
        }
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let vi = 2; vi < tp.length; vi += 3) {
          if (tp[vi] < minZ) minZ = tp[vi];
          if (tp[vi] > maxZ) maxZ = tp[vi];
        }
        if (Number.isFinite(minZ) && maxZ > minZ + 0.04) {
          let rSumX = 0;
          let rSumY = 0;
          let rCount = 0;
          let fSumX = 0;
          let fSumY = 0;
          let fCount = 0;
          for (let vi = 0; vi < tp.length; vi += 3) {
            const x = tp[vi];
            const y = tp[vi + 1];
            const z = tp[vi + 2];
            if (z <= minZ + 0.024) {
              rSumX += x;
              rSumY += y;
              rCount++;
            } else if (z >= maxZ - 0.024) {
              fSumX += x;
              fSumY += y;
              fCount++;
            }
          }
          const rCx = rCount > 0 ? rSumX / rCount : 0;
          const rCy = rCount > 0 ? rSumY / rCount : 0;
          const fCx = fCount > 0 ? fSumX / fCount : rCx;
          const fCy = fCount > 0 ? fSumY / fCount : rCy;
          const cx = (rCx + fCx) * 0.5;
          const cy = (rCy + fCy) * 0.5;
          let sumDist = 0;
          let dCount = 0;
          let minRearDist = Infinity;
          let maxRearDist = 0;
          for (let vi = 0; vi < tp.length; vi += 3) {
            const z = tp[vi + 2];
            const d = Math.hypot(tp[vi] - cx, tp[vi + 1] - cy);
            if (z <= minZ + 0.024 && d > 0.004 && d < 0.045) {
              sumDist += d;
              dCount++;
            }
            if (z <= minZ + 0.010 && d > 0.004 && d < 0.045) {
              if (d < minRearDist) minRearDist = d;
              if (d > maxRearDist) maxRearDist = d;
            }
          }
          const boreR = dCount > 0 ? Math.max(0.010, Math.min(0.022, (sumDist / dCount) * 0.82)) : 0.015;
          const rearMinR = Number.isFinite(minRearDist) ? Math.max(0.010, Math.min(0.0138, minRearDist)) : boreR;
          const rearMaxR = maxRearDist > 0 ? Math.max(rearMinR + 0.003, Math.min(0.0175, maxRearDist)) : rearMinR + 0.005;
          scopeOpticsInfo = { cx, cy, minZ, maxZ, boreR, rearMinR, rearMaxR };
        }
      }
      // glTF meshes are raw CCW under __root__.scaling.z = -1 (det < 0): scaling mirrors CCW -> CW (Babylon LH front),
      // while VertexData.transform() also calls _FlipFaces() turning CW back into inside-out CCW! Restore front-face winding!
      if (relMat.determinant() < 0 && cleanVd.indices) {
        const fIdx = cleanVd.indices as number[];
        for (let ti = 0; ti + 2 < fIdx.length; ti += 3) {
          const tmp = fIdx[ti + 1];
          fIdx[ti + 1] = fIdx[ti + 2];
          fIdx[ti + 2] = tmp;
        }
      }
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
      m.dispose(false, false);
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
          smgMat.backFaceCulling = false;
          mrg.material = smgMat;
          if (mat) mat.dispose(false, false);
        } else if (mat) {
          mat.backFaceCulling = false;
          mrg.material = mat;
        }
        mrg.parent = inst.root;
        mrg.renderingGroupId = 2;
        mrg.isPickable = false;
        mrg.alwaysSelectAsActiveMesh = true;
        collectedMeshes.push(mrg);
      }
    }

    if (scopeOpticsInfo) {
      const glassMat = new StandardMaterial(`fp_sniper_glass_mat_${def.id}`, this.scene);
      glassMat.diffuseColor = new Color3(0.35, 0.68, 0.88);
      glassMat.emissiveColor = new Color3(0.05, 0.14, 0.20);
      glassMat.specularColor = new Color3(0.04, 0.07, 0.09);
      glassMat.alpha = 0.06;
      glassMat.backFaceCulling = false;

      const lensDisc = MeshBuilder.CreateDisc(
        `fp_sniper_glass_${def.id}`,
        { radius: 0.0091, tessellation: 32 },
        this.scene
      );
      lensDisc.parent = inst.root;
      lensDisc.position.set(
        scopeOpticsInfo.cx,
        scopeOpticsInfo.cy,
        scopeOpticsInfo.minZ + 0.175
      );
      lensDisc.material = glassMat;
      lensDisc.renderingGroupId = 2;
      lensDisc.alphaIndex = 2;
      lensDisc.isPickable = false;
      lensDisc.alwaysSelectAsActiveMesh = true;
      collectedMeshes.push(lensDisc);

      const retDisc = MeshBuilder.CreatePlane(
        `fp_sniper_reticle_${def.id}`,
        { size: 0.0093 * 1.98 },
        this.scene
      );
      retDisc.parent = inst.root;
      retDisc.position.set(
        scopeOpticsInfo.cx,
        scopeOpticsInfo.cy,
        scopeOpticsInfo.minZ + 0.188
      );
      retDisc.material = this.sniperReticleMat;
      retDisc.renderingGroupId = 2;
      retDisc.alphaIndex = 12;
      retDisc.isPickable = false;
      retDisc.alwaysSelectAsActiveMesh = true;
      collectedMeshes.push(retDisc);

      const baffleMat = new StandardMaterial(`fp_sniper_baffle_mat_${def.id}`, this.scene);
      baffleMat.diffuseColor = new Color3(0.014, 0.015, 0.018);
      baffleMat.specularColor = Color3.Black();
      baffleMat.emissiveColor = new Color3(0.007, 0.008, 0.010);
      baffleMat.backFaceCulling = false;

      const L = Math.max(0.18, scopeOpticsInfo.maxZ - scopeOpticsInfo.minZ);
      const rRearOut = Math.min(0.0142, scopeOpticsInfo.rearMaxR * 0.98);
      const rRearIn = 0.0088;
      const rMidOut = 0.0104;
      const rMidIn = 0.0092;
      const rFrontOut = 0.0174;
      const rFrontIn = 0.0164;
      const zMidEnd = Math.min(L * 0.68, 0.195);
      const zBellStart = Math.min(L * 0.84, 0.255);

      const baffle = MeshBuilder.CreateLathe(
        `fp_sniper_baffle_${def.id}`,
        {
          shape: [
            new Vector3(rRearIn, 0, 0),
            new Vector3(rRearOut, 0, 0),
            new Vector3(rRearOut, 0.028, 0),
            new Vector3(rMidOut, 0.068, 0),
            new Vector3(rMidOut, zMidEnd, 0),
            new Vector3(rFrontOut, zBellStart, 0),
            new Vector3(rFrontOut, L - 0.002, 0),
            new Vector3(rFrontIn, L - 0.002, 0),
            new Vector3(rFrontIn, zBellStart, 0),
            new Vector3(rMidIn, zMidEnd, 0),
            new Vector3(rMidIn, 0.068, 0),
            new Vector3(rRearIn, 0.024, 0),
            new Vector3(rRearIn, 0, 0),
          ],
          tessellation: 64,
          sideOrientation: Mesh.DOUBLESIDE,
        },
        this.scene
      );
      baffle.parent = inst.root;
      baffle.position.set(scopeOpticsInfo.cx, scopeOpticsInfo.cy, scopeOpticsInfo.minZ);
      baffle.rotation.x = Math.PI / 2;
      baffle.material = baffleMat;
      baffle.renderingGroupId = 2;
      baffle.isPickable = false;
      baffle.alwaysSelectAsActiveMesh = true;
      collectedMeshes.push(baffle);

      adsOnlyShroud = MeshBuilder.CreateLathe(
        `fp_sniper_ads_shroud_${def.id}`,
        {
          shape: [
            new Vector3(rRearIn, 0, 0),
            new Vector3(0.065, 0, 0),
            new Vector3(0.065, 0.002, 0),
            new Vector3(rRearIn, 0.002, 0),
            new Vector3(rRearIn, 0, 0),
          ],
          tessellation: 64,
          sideOrientation: Mesh.DOUBLESIDE,
        },
        this.scene
      );
      adsOnlyShroud.parent = inst.root;
      adsOnlyShroud.position.set(scopeOpticsInfo.cx, scopeOpticsInfo.cy, scopeOpticsInfo.minZ + 0.0005);
      adsOnlyShroud.rotation.x = Math.PI / 2;
      adsOnlyShroud.material = baffleMat;
      adsOnlyShroud.renderingGroupId = 2;
      adsOnlyShroud.isPickable = false;
      adsOnlyShroud.alwaysSelectAsActiveMesh = true;
      adsOnlyShroud.setEnabled(false);
      collectedMeshes.push(adsOnlyShroud);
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
            holoBodyMat.albedoTexture = this.assets.textures.steelDiff;
            holoBodyMat.bumpTexture = this.assets.textures.steelNor;
            holoBodyMat.bumpTexture.level = 0.55;
            holoBodyMat.albedoColor = new Color3(0.24, 0.26, 0.28);
            holoBodyMat.metallic = 0.42;
            holoBodyMat.roughness = 0.54;
            holoBodyMat.specularIntensity = 0.32;
            holoBodyMat.environmentIntensity = 0.65;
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

    // Exact ADS alignment: hollowed M98B 3D scope tube, EOTech 1-MOA red dot on HK416 & MP5SD, and iron sights on others!
    const adsPos =
      scopeOpticsInfo
        ? new Vector3(-scopeOpticsInfo.cx, -scopeOpticsInfo.cy, -scopeOpticsInfo.minZ + 0.040)
        : opticReticleLocalY !== null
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
      adsOnlyShroud,
      shadersReady: false,
    };
    const warmedMats = new Set<Material>();
    const warmups: Promise<void>[] = [];
    for (const m of collectedMeshes) {
      if (m instanceof Mesh && m.material && !warmedMats.has(m.material)) {
        warmedMats.add(m.material);
        warmups.push(m.material.forceCompilationAsync(m).catch(() => {}));
      }
    }
    if (warmups.length === 0) {
      rig.shadersReady = true;
    } else {
      void Promise.all(warmups).then(() => {
        rig.shadersReady = true;
      });
    }
    this.weapons.set(def.id, rig);
    return rig;
  }

  private isRigDisplayReady(rig: LoadedWeaponRig | undefined): boolean {
    if (!rig) return false;
    if (rig.shadersReady && this.armsShadersReady) return true;
    for (let i = 0; i < rig.meshes.length; i++) {
      const m = rig.meshes[i];
      if (m.material && m.subMeshes && m.subMeshes.length > 0 && !m.material.isReadyForSubMesh(m, m.subMeshes[0], false)) {
        return false;
      }
    }
    rig.shadersReady = true;
    for (let i = 0; i < this.armMeshes.length; i++) {
      const m = this.armMeshes[i];
      if (m.material && m.subMeshes && m.subMeshes.length > 0 && !m.material.isReadyForSubMesh(m, m.subMeshes[0], false)) {
        return false;
      }
    }
    this.armsShadersReady = true;
    return true;
  }

  public equip(def: WeaponDef): void {
    this.quickKnifeActive = false;
    this.savedWeaponBeforeQuickKnife = null;
    this.knifeSwingTimer = 0;
    const rig = this.ensureWeaponLoaded(def);
    this.currentWeaponId = def.id;
    for (const [id, w] of this.weapons) {
      w.root.setEnabled(this.visible && id === def.id);
      if (w.adsOnlyShroud) w.adsOnlyShroud.setEnabled(false);
    }
    if (rig) {
      this.positionArmsForWeapon(rig);
      this.muzzleFlashMesh.position.copyFrom(rig.muzzleOffset);
      this.weaponPivot.position.copyFrom(rig.hipPos);
      this.armsRoot.setEnabled(this.visible && this.isRigDisplayReady(rig));
    } else {
      this.armsRoot.setEnabled(false);
    }
    this.recoilPitch = -0.12;
  }

  public setVisible(v: boolean): void {
    this.visible = v;
    const activeRig = this.currentWeaponId ? this.weapons.get(this.currentWeaponId) : undefined;
    this.armsRoot.setEnabled(v && this.isRigDisplayReady(activeRig));
    for (const [id, w] of this.weapons) {
      w.root.setEnabled(v && id === this.currentWeaponId);
      if (!v && w.adsOnlyShroud) w.adsOnlyShroud.setEnabled(false);
    }
    if (!v) {
      this.muzzleFlashMesh.setEnabled(false);
      this.quickKnifeActive = false;
      this.knifeSwingTimer = 0;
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
    }
  }

  /** Plays a visceral first-person diagonal slash, reverse backhand slash, heavy lunge stab, or quick-knife swap! */
  public triggerKnifeSwing(heavy = false, quickKnife = false): void {
    const knifeDef = WEAPONS.knife;
    const knifeRig = this.ensureWeaponLoaded(knifeDef);
    if (!knifeRig) return;

    if (quickKnife && this.currentWeaponId !== 'knife') {
      if (!this.quickKnifeActive) {
        this.savedWeaponBeforeQuickKnife = this.currentWeaponId;
      }
      this.quickKnifeActive = true;
      this.currentWeaponId = 'knife';
      for (const [id, w] of this.weapons) {
        w.root.setEnabled(this.visible && id === 'knife');
        if (w.adsOnlyShroud) w.adsOnlyShroud.setEnabled(false);
      }
      this.positionArmsForWeapon(knifeRig);
      this.armsRoot.setEnabled(this.visible && this.isRigDisplayReady(knifeRig));
      this.muzzleFlashMesh.setEnabled(false);
    }

    this.knifeSwingHeavy = heavy;
    this.knifeSwingDuration = heavy ? 0.42 : quickKnife ? 0.38 : 0.30;
    this.knifeSwingTimer = this.knifeSwingDuration;
    this.knifeSwingCombo = (this.knifeSwingCombo + 1) % 2;
  }

  public addLookSway(dx: number, dy: number): void {
    this.swayX = Math.max(-0.04, Math.min(0.04, this.swayX - dx * 0.00018));
    this.swayY = Math.max(-0.035, Math.min(0.035, this.swayY + dy * 0.00018));
  }

  private tmpBasePos = new Vector3();

  public triggerHitstop(durationSec: number): void {
    if (durationSec > 0) {
      this.hitstopTimer = Math.max(this.hitstopTimer, Math.min(0.12, durationSec));
    }
  }

  public update(
    dt: number,
    moveSpeed: number,
    isSprinting: boolean,
    isAds: boolean,
    isReloading: boolean,
    reloadProgress: number
  ): void {
    if (!this.visible || !this.currentWeaponId) return;
    let rig = this.weapons.get(this.currentWeaponId);
    if (!rig) {
      const def = WEAPONS[this.currentWeaponId];
      if (def) {
        rig = this.ensureWeaponLoaded(def) ?? undefined;
        if (rig) {
          rig.root.setEnabled(this.visible);
          this.positionArmsForWeapon(rig);
          this.muzzleFlashMesh.position.copyFrom(rig.muzzleOffset);
          this.weaponPivot.position.copyFrom(rig.hipPos);
        }
      }
      if (!rig) {
        if (this.armsRoot.isEnabled()) this.armsRoot.setEnabled(false);
        return;
      }
    }
    const wantArms = this.visible && this.isRigDisplayReady(rig);
    if (this.armsRoot.isEnabled() !== wantArms) {
      this.armsRoot.setEnabled(wantArms);
    }

    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
      return;
    }

    const isKnife = this.currentWeaponId === 'knife';
    const targetAds = isAds && !isReloading && !isKnife ? 1 : 0;
    this.adsBlend += (targetAds - this.adsBlend) * Math.min(1, dt * 15);
    if (rig.adsOnlyShroud) {
      const wantShroud = this.visible && this.adsBlend > 0.80 && !isReloading;
      if (rig.adsOnlyShroud.isEnabled() !== wantShroud) {
        rig.adsOnlyShroud.setEnabled(wantShroud);
      }
    }
    const targetSprint = isSprinting && !isAds && !isReloading && this.knifeSwingTimer <= 0 ? 1 : 0;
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

    this.reloadAnim = isReloading && !isKnife ? Math.sin(reloadProgress * Math.PI) : 0;
    if (rig.magNode) {
      rig.magNode.position.y = isReloading ? -Math.sin(reloadProgress * Math.PI) * 0.14 : 0;
    }
    if (rig.boltNode) {
      rig.boltNode.position.z = this.recoilZ * 0.55;
    }

    // Knife slash / heavy stab kinematic arc
    let slashX = 0;
    let slashY = 0;
    let slashZ = 0;
    let slashPitch = 0;
    let slashYaw = 0;
    let slashRoll = 0;

    if (this.knifeSwingTimer > 0) {
      this.knifeSwingTimer = Math.max(0, this.knifeSwingTimer - dt);
      const u = 1 - this.knifeSwingTimer / Math.max(0.05, this.knifeSwingDuration);
      if (this.knifeSwingHeavy) {
        // Heavy forward bayonet lunge thrust
        const windup = u < 0.22 ? u / 0.22 : 1;
        const thrust = u < 0.22 ? -0.08 * windup : u < 0.55 ? Math.sin(((u - 0.22) / 0.33) * Math.PI) * 0.28 : 0;
        const rec = u >= 0.55 ? (1 - (u - 0.55) / 0.45) : 1;
        slashX = -0.14 * Math.sin(u * Math.PI);
        slashY = 0.04 * Math.sin(u * Math.PI);
        slashZ = thrust - 0.05 * (1 - rec);
        slashPitch = -0.25 * Math.sin(u * Math.PI);
        slashYaw = 0.42 * Math.sin(u * Math.PI);
        slashRoll = -0.95 * Math.sin(u * Math.PI);
      } else {
        // Rapid Battlefield diagonal slash across screen (alternating forehand/backhand combo!)
        const dir = this.knifeSwingCombo === 0 ? 1 : -1;
        const sweep = Math.sin(u * Math.PI);
        const cross = Math.cos(u * Math.PI);
        slashX = -0.18 * sweep - 0.16 * dir * (1 - cross) * 0.5;
        slashY = (0.09 - 0.20 * u) * sweep;
        slashZ = 0.18 * sweep;
        slashPitch = -0.35 * sweep;
        slashYaw = (0.85 * dir) * sweep;
        slashRoll = (-1.15 * dir) * sweep;
      }

      if (this.knifeSwingTimer <= 0 && this.quickKnifeActive) {
        this.quickKnifeActive = false;
        const restoreId = this.savedWeaponBeforeQuickKnife;
        this.savedWeaponBeforeQuickKnife = null;
        if (restoreId && WEAPONS[restoreId]) {
          this.equip(WEAPONS[restoreId]);
          return;
        }
      }
    }

    Vector3.LerpToRef(rig.hipPos, rig.adsPos, this.adsBlend, this.tmpBasePos);
    this.weaponPivot.position.set(
      this.tmpBasePos.x + bobX + this.swayX * (1 - this.adsBlend * 0.7) - this.sprintBlend * 0.05 + slashX,
      this.tmpBasePos.y - bobY + this.swayY * (1 - this.adsBlend * 0.7) - this.sprintBlend * 0.055 - this.reloadAnim * 0.09 + slashY,
      this.tmpBasePos.z + this.recoilZ - this.sprintBlend * 0.04 + slashZ
    );

    // Classic Battlefield inward hipfire cant (straightens dead-center on ADS!)
    const hipCantYaw = -0.075 * (1 - this.adsBlend);
    this.weaponPivot.rotation.set(
      -this.recoilPitch + this.sprintBlend * 0.18 + this.reloadAnim * 0.35 + slashPitch,
      hipCantYaw + this.swayX * 1.4 - this.sprintBlend * 0.52 - this.reloadAnim * 0.25 + slashYaw,
      -this.swayX * 1.8 + this.sprintBlend * 0.26 + this.reloadAnim * 0.42 + slashRoll
    );

    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleFlashMesh.setEnabled(false);
      }
    }
  }
}
