import {
  Color3,
  Color4,
  DynamicTexture,
  Matrix,
  Mesh,
  MeshBuilder,
  ParticleSystem,
  PBRMaterial,
  PointLight,
  Quaternion,
  Scene,
  StandardMaterial,
  Vector3,
  getCanvas2DContext,
} from './babylon';
import { VolumetricExplosionSystem } from './VolumetricExplosionSystem';

interface PooledLightFlash {
  light: PointLight;
  age: number;
  maxAge: number;
  initialIntensity: number;
  active: boolean;
}

export type DebrisMaterialKind = 'brick' | 'sandbag' | 'concrete' | 'wood' | 'metal' | 'dirt';

interface PooledDebris {
  pos: Vector3;
  rot: Vector3;
  sx: number;
  sy: number;
  sz: number;
  r: number;
  g: number;
  b: number;
  vel: Vector3;
  rotVel: Vector3;
  bounces: number;
  age: number;
  maxAge: number;
  smoking: boolean;
  smokeTimer: number;
  active: boolean;
}

interface PooledShockwave {
  ring: Mesh;
  ringMat: StandardMaterial;
  age: number;
  maxAge: number;
  maxRadius: number;
  isWater: boolean;
  active: boolean;
}

interface ActiveExplosionSeq {
  x: number;
  y: number;
  z: number;
  scale: number;
  isWater: boolean;
  isMega: boolean;
  age: number;
  stageMask: number;
  cookOffTimes: [number, number, number, number];
  active: boolean;
}

interface WreckSmokeEmitter {
  x: number;
  y: number;
  z: number;
  scale: number;
  timer: number;
  active: boolean;
}

interface PersistentRubble {
  pos: Vector3;
  rotY: number;
  rotX: number;
  rotZ: number;
  sx: number;
  sy: number;
  sz: number;
  r: number;
  g: number;
  b: number;
  active: boolean;
}

interface BurstQueueEntry {
  x: number;
  y: number;
  z: number;
  remaining: number;
  boxX: number;
  boxY: number;
  boxZ: number;
}

const DEBRIS_POOL_SIZE = 160;
const RUBBLE_POOL_SIZE = 48;
const SKID_POOL_SIZE = 240;

export type DriftSurfaceType = 'road' | 'ice' | 'snow' | 'sand' | 'grass' | 'rock' | 'water';

/**
 * Hyperrealistic Zero-GC Frostbite-Calibrated Battlefield VFX & Destruction Physics Pipeline:
 * - Procedural turbulent fBM cloud-billow particle texture, Mach shock-ring texture & soft 2D Gaussian-feathered spark texture!
 * - Pooled Sedov-Taylor supersonic blast shockwave domes & ground Mach-stem pressure rings (0 draw calls when idle!)
 * - Multi-stage timed detonation sequencer: flash & overpressure -> ground dust skirt -> buoyant mushroom cap -> secondary ammo-rack cook-offs!
 * - Burning arcing shrapnel/steel chunks trailing dark smoke & glowing rising thermal embers!
 * - Pre-allocated pooled ParticleSystems & PointLights -> ZERO mid-combat GPU VBO churn or shader recompiles!
 */
export class VFXSystem {
  private cloudTex: DynamicTexture;
  private pyroTex: DynamicTexture;
  private sparkTex: DynamicTexture;
  private shockRingTex: DynamicTexture;
  private lightPool: PooledLightFlash[] = [];
  private lightCursor = 0;
  private shockPool: PooledShockwave[] = [];
  private shockCursor = 0;
  private blastSeqs: ActiveExplosionSeq[] = [];
  private blastSeqCursor = 0;
  private burstQueues = new Map<ParticleSystem, BurstQueueEntry[]>();

  // Single Thin-Instanced colored rigid-body debris pool (160 slabs/bricks/planks/shrapnel = 1 draw call!)
  private debrisMaster: Mesh;
  private debrisMatrices = new Float32Array(DEBRIS_POOL_SIZE * 16);
  private debrisColors = new Float32Array(DEBRIS_POOL_SIZE * 4);
  private debrisPool: PooledDebris[] = [];
  private debrisCursor = 0;
  private debrisLastCount = -1;
  private debrisMat: PBRMaterial;

  // Single Thin-Instanced persistent grounded rubble pile pool (only enabled when >= 1 structure destroyed!)
  private rubbleMaster: Mesh;
  private rubbleMatrices = new Float32Array(RUBBLE_POOL_SIZE * 16);
  private rubbleColors = new Float32Array(RUBBLE_POOL_SIZE * 4);
  private rubblePool: PersistentRubble[] = [];
  private rubbleCursor = 0;
  private rubbleDirty = false;
  private rubbleLastCount = 0;
  private rubbleMat: PBRMaterial;

  // Single Thin-Instanced vehicle drift tire skid / snow-trench / sand-rut decal pool (1 draw call max, 0 when idle!)
  private skidMaster: Mesh;
  private skidMat: StandardMaterial;
  private skidMatrices = new Float32Array(SKID_POOL_SIZE * 16);
  private skidColors = new Float32Array(SKID_POOL_SIZE * 4);
  private skidCursor = 0;
  private skidActiveCount = 0;
  private driftDustPS: ParticleSystem;

  // Scratch transform objects (zero per-frame GC!)
  private tmpScale = new Vector3();
  private tmpQuat = new Quaternion();
  private tmpMat = new Matrix();
  private tmpSeqPos = new Vector3();

  // Persistent Zero-GC pooled ParticleSystems (allocated once at init, driven via manualEmitCount!)
  private impactDirtPS: ParticleSystem;
  private impactConcretePS: ParticleSystem;
  private impactMetalPS: ParticleSystem;
  private impactBloodPS: ParticleSystem;
  private expDustPS: ParticleSystem;
  private expEmbersPS: ParticleSystem;
  private megaShockDustPS: ParticleSystem;
  private levoFirePS: ParticleSystem;
  private levoFlameCorePS: ParticleSystem;
  private levoSmokePS: ParticleSystem;
  private levoSparksPS: ParticleSystem;
  private flaresPS: ParticleSystem;
  private rocketTrailPS: ParticleSystem;
  private waterSplashPS: ParticleSystem;
  private wreckEmitters: WreckSmokeEmitter[] = [];

  // True 3D raymarched volumetric fireball / mushroom plume / Wilson shockwave / crater scorch engine
  public volumetric: VolumetricExplosionSystem;
  public onBlastFlash?: (pos: Vector3, scale: number) => void;
  private lastGroundQuery: ((x: number, z: number) => number) | null = null;

  // Scratch vectors to avoid per-impact allocations
  private tmpDir1 = new Vector3();
  private tmpDir2 = new Vector3();

  constructor(private scene: Scene) {
    this.volumetric = new VolumetricExplosionSystem(this.scene, 6, 12);
    this.cloudTex = this.createTurbulentCloudTexture();
    this.pyroTex = this.createPyroclasticTexture();
    this.sparkTex = this.createSparkStreakTexture();
    this.shockRingTex = this.createShockwaveRingTexture();
    const rubbleTex = this.createRubbleGrainTexture();

    // Fractured matte PBR concrete/masonry grain so per-instance RGBA colors render realistic bricks, concrete slabs, timber & charred shrapnel!
    this.debrisMat = new PBRMaterial('debris_phys_pbr', this.scene);
    this.debrisMat.albedoTexture = rubbleTex;
    this.debrisMat.albedoColor = new Color3(0.95, 0.93, 0.90);
    this.debrisMat.metallic = 0.06;
    this.debrisMat.roughness = 0.95;
    this.debrisMat.specularIntensity = 0.10;
    this.debrisMat.environmentIntensity = 0.45;

    // Single Thin-Instanced Master Mesh for all 128 fractured masonry/brick/plank/shrapnel blocks (1 WebGL draw call total!)
    this.debrisMaster = MeshBuilder.CreateBox(
      'debris_thin_master',
      { width: 0.105, height: 0.062, depth: 0.088 },
      this.scene
    );
    this.debrisMaster.material = this.debrisMat;
    this.debrisMaster.isPickable = false;
    this.debrisMaster.alwaysSelectAsActiveMesh = true;
    this.debrisMaster.doNotSyncBoundingInfo = true;
    this.debrisMaster.thinInstanceSetBuffer('matrix', this.debrisMatrices, 16, false);
    this.debrisMaster.thinInstanceSetBuffer('color', this.debrisColors, 4, false);
    this.debrisMaster.thinInstanceCount = 0;
    this.debrisMaster.setEnabled(false);

    for (let i = 0; i < DEBRIS_POOL_SIZE; i++) {
      this.debrisPool.push({
        pos: Vector3.Zero(),
        rot: Vector3.Zero(),
        sx: 1,
        sy: 1,
        sz: 1,
        r: 0.35,
        g: 0.33,
        b: 0.30,
        vel: Vector3.Zero(),
        rotVel: Vector3.Zero(),
        bounces: 0,
        age: 0,
        maxAge: 1,
        smoking: false,
        smokeTimer: 0,
        active: false,
      });
    }

    // Persistent Grounded Rubble Mound Pool (0 draw calls until destruction occurs, max 1 draw call total!)
    this.rubbleMat = new PBRMaterial('rubble_mound_pbr', this.scene);
    this.rubbleMat.albedoTexture = rubbleTex;
    this.rubbleMat.albedoColor = new Color3(0.92, 0.89, 0.86);
    this.rubbleMat.metallic = 0.03;
    this.rubbleMat.roughness = 0.97;
    this.rubbleMat.specularIntensity = 0.08;
    this.rubbleMat.environmentIntensity = 0.44;

    this.rubbleMaster = MeshBuilder.CreateIcoSphere(
      'rubble_mound_thin_master',
      { radius: 0.34, radiusX: 0.52, radiusY: 0.28, radiusZ: 0.44, subdivisions: 1, flat: true },
      this.scene
    );
    this.rubbleMaster.material = this.rubbleMat;
    this.rubbleMaster.isPickable = false;
    this.rubbleMaster.receiveShadows = true;
    this.rubbleMaster.alwaysSelectAsActiveMesh = true;
    this.rubbleMaster.doNotSyncBoundingInfo = true;
    this.rubbleMaster.thinInstanceSetBuffer('matrix', this.rubbleMatrices, 16, false);
    this.rubbleMaster.thinInstanceSetBuffer('color', this.rubbleColors, 4, false);
    this.rubbleMaster.thinInstanceCount = 0;
    this.rubbleMaster.setEnabled(false);

    for (let i = 0; i < RUBBLE_POOL_SIZE; i++) {
      this.rubblePool.push({
        pos: Vector3.Zero(),
        rotY: 0,
        rotX: 0,
        rotZ: 0,
        sx: 1,
        sy: 1,
        sz: 1,
        r: 0.38,
        g: 0.35,
        b: 0.31,
        active: false,
      });
    }

    // Pre-allocate 1 pooled explosion PointLight held at intensity=0 (ZERO mid-combat shader recompile + cuts PBR light count!)
    for (let i = 0; i < 1; i++) {
      const light = new PointLight(`exp_pool_light_${i}`, new Vector3(0, -100, 0), this.scene);
      light.diffuse = new Color3(1.0, 0.52, 0.14);
      light.specular = new Color3(1.0, 0.65, 0.25);
      light.range = 36;
      light.intensity = 0;
      this.lightPool.push({ light, age: 0, maxAge: 0.34, initialIntensity: 0, active: false });
    }

    for (let i = 0; i < 4; i++) {
      const ringMat = new StandardMaterial(`vfx_shock_ring_mat_${i}`, this.scene);
      ringMat.disableLighting = true;
      ringMat.emissiveTexture = this.shockRingTex;
      ringMat.opacityTexture = this.shockRingTex;
      ringMat.emissiveColor = new Color3(0.92, 0.78, 0.56);
      ringMat.diffuseColor = Color3.Black();
      ringMat.alpha = 0;
      ringMat.backFaceCulling = false;
      ringMat.disableDepthWrite = true;
      const ring = MeshBuilder.CreateGround(`vfx_shock_ring_${i}`, { width: 2.0, height: 2.0, subdivisions: 1 }, this.scene);
      ring.material = ringMat;
      ring.isPickable = false;
      ring.renderingGroupId = 1;
      ring.setEnabled(false);

      this.shockPool.push({
        ring,
        ringMat,
        age: 0,
        maxAge: 0.28,
        maxRadius: 12,
        isWater: false,
        active: false,
      });
    }

    for (let i = 0; i < 8; i++) {
      this.blastSeqs.push({
        x: 0,
        y: 0,
        z: 0,
        scale: 1,
        isWater: false,
        isMega: false,
        age: 0,
        stageMask: 0,
        cookOffTimes: [0.55, 1.45, 2.85, 4.55],
        active: false,
      });
    }

    // Pre-allocate persistent pooled ParticleSystems (ZERO runtime GPU buffer allocation/disposal!)
    this.impactDirtPS = this.createPooledImpactPS('imp_dirt', new Color4(0.36, 0.30, 0.22, 0.78), new Color4(0.28, 0.24, 0.19, 0.52), 0.34, 0.92, ParticleSystem.BLENDMODE_STANDARD, this.cloudTex);
    this.impactConcretePS = this.createPooledImpactPS('imp_conc', new Color4(0.54, 0.52, 0.48, 0.76), new Color4(0.34, 0.32, 0.29, 0.50), 0.34, 0.90, ParticleSystem.BLENDMODE_STANDARD, this.cloudTex);
    this.impactMetalPS = this.createPooledImpactPS('imp_metal', new Color4(1.0, 0.88, 0.46, 0.90), new Color4(1.0, 0.46, 0.10, 0.72), 0.032, 0.092, ParticleSystem.BLENDMODE_ADD, this.sparkTex, true);
    this.impactBloodPS = this.createPooledImpactPS('imp_blood', new Color4(0.62, 0.05, 0.04, 0.88), new Color4(0.40, 0.03, 0.02, 0.72), 0.22, 0.46, ParticleSystem.BLENDMODE_STANDARD, this.cloudTex);

    // Render order matters in WebGL alpha blending: dust FIRST, then embers & sparks ON TOP!
    this.expDustPS = this.createPooledExplosionDustPS();
    this.megaShockDustPS = this.createPooledMegaShockDustPS();
    this.expEmbersPS = this.createPooledExplosionEmbersPS();
    this.levoSmokePS = this.createPooledLevoSmokePS();
    this.levoFirePS = this.createPooledLevoFirePS();
    this.levoFlameCorePS = this.createPooledLevoFlameCorePS();
    this.levoSparksPS = this.createPooledLevoSparksPS();
    this.flaresPS = this.createPooledFlaresPS();
    this.rocketTrailPS = this.createPooledRocketTrailPS();
    this.waterSplashPS = this.createPooledWaterSplashPS();

    this.skidMat = new StandardMaterial('vfx_skid_mat', this.scene);
    this.skidMat.diffuseColor = Color3.White();
    this.skidMat.emissiveColor = Color3.White();
    this.skidMat.disableLighting = true;
    this.skidMat.alpha = 0.72;
    this.skidMat.zOffset = -1;
    this.skidMat.backFaceCulling = false;

    this.skidMaster = MeshBuilder.CreateGround('vfx_skid_master', { width: 0.42, height: 1.35 }, this.scene);
    this.skidMaster.material = this.skidMat;
    this.skidMaster.isPickable = false;
    this.skidMaster.alwaysSelectAsActiveMesh = true;
    this.skidMaster.doNotSyncBoundingInfo = true;
    this.skidMaster.thinInstanceSetBuffer('matrix', this.skidMatrices, 16, false);
    this.skidMaster.thinInstanceSetBuffer('color', this.skidColors, 4, false);
    this.skidMaster.thinInstanceCount = 0;
    this.skidMaster.setEnabled(false);

    this.driftDustPS = this.createPooledDriftDustPS();

    // Render particles & shockwaves AFTER Group 0 transparent ocean water while preserving Group 0 opaque depth testing
    // (Group 2 FPS viewmodels still keep default auto-clear depth so weapons never clip!)
    this.scene.setRenderingAutoClearDepthStencil(1, false, false, false);
    for (const ps of [
      this.impactDirtPS,
      this.impactConcretePS,
      this.impactMetalPS,
      this.impactBloodPS,
      this.expDustPS,
      this.megaShockDustPS,
      this.expEmbersPS,
      this.levoSmokePS,
      this.levoFirePS,
      this.levoFlameCorePS,
      this.levoSparksPS,
      this.flaresPS,
      this.rocketTrailPS,
      this.waterSplashPS,
      this.driftDustPS,
    ]) {
      ps.renderingGroupId = 1;
    }
  }

  /** Procedural irregular turbulent dusty ground blast skirt (kills smooth white doily circle!) */
  private createShockwaveRingTexture(): DynamicTexture {
    const S = 128;
    const tex = new DynamicTexture('vfx_shock_ring', S, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    const img = ctx.createImageData(S, S);
    const data = img.data;
    const hash = (x: number, y: number) => {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };
    const vnoise = (x: number, y: number) => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const a = hash(ix, iy);
      const b = hash(ix + 1, iy);
      const c = hash(ix, iy + 1);
      const d = hash(ix + 1, iy + 1);
      return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
    };
    for (let y = 0; y < S; y++) {
      const ny = (y / (S - 1)) * 2 - 1;
      for (let x = 0; x < S; x++) {
        const nx = (x / (S - 1)) * 2 - 1;
        const r = Math.hypot(nx, ny);
        const u = x / S;
        const v = y / S;
        const n1 = vnoise(u * 6.5 + 1.3, v * 6.5 + 2.7);
        const n2 = vnoise(u * 14.0 + n1 * 2.1, v * 14.0 + 4.1);
        const turb = n1 * 0.65 + n2 * 0.35;
        // Domain-warped jagged dusty shock skirt with patchy wispy tendrils (zero geometric circle!)
        const rr = r + (turb - 0.5) * 0.26;
        const outer = Math.max(0, 1 - Math.max(0, rr - 0.72) / 0.24);
        const inner = Math.max(0, Math.min(1, (rr - 0.36) / 0.34));
        const skirt = outer * inner * (0.35 + turb * 0.95);
        const alpha = Math.max(0, Math.min(0.85, skirt * 0.78));
        const idx = (y * S + x) * 4;
        // Warm earthen dust-cloud shading (light backlit dust edges, darker gritty crevices)
        data[idx] = Math.round(138 + turb * 64);
        data[idx + 1] = Math.round(124 + turb * 54);
        data[idx + 2] = Math.round(104 + turb * 44);
        data[idx + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
  }

  /**
   * Procedural Frostbite Pyroclastic Fire + Curling Diesel-Soot Texture:
   * - Outer irregular cauliflower rim = dense dark charcoal soot (occludes & sculpts overlapping fireballs!)
   * - Mid turbulent folds = deep molten crimson-orange combustion
   * - Inner turbulent crevices = searing amber-gold incandescent heat
   * Rendered with BLENDMODE_STANDARD to eliminate banana-yellow additive blobs AND FLIR white-square blowouts!
   */
  private createPyroclasticTexture(): DynamicTexture {
    const S = 128;
    const tex = new DynamicTexture('vfx_pyroclastic_fire', S, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    const img = ctx.createImageData(S, S);
    const data = img.data;
    const hash = (x: number, y: number) => {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };
    const vnoise = (x: number, y: number) => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const a = hash(ix, iy);
      const b = hash(ix + 1, iy);
      const c = hash(ix, iy + 1);
      const d = hash(ix + 1, iy + 1);
      return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
    };
    const fbm = (x: number, y: number) => {
      let val = 0;
      let amp = 0.5;
      let freq = 1;
      for (let i = 0; i < 4; i++) {
        val += amp * vnoise(x * freq, y * freq);
        freq *= 2.08;
        amp *= 0.5;
      }
      return val;
    };

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const v = y / S;
        const nx = u * 2 - 1;
        const ny = v * 2 - 1;
        const r = Math.hypot(nx, ny);
        const w1 = fbm(u * 4.2 + 2.1, v * 4.2 + 0.9);
        const w2 = fbm(u * 8.4 + w1 * 1.6 + 1.4, v * 8.4 + w1 * 1.6 + 3.1);
        const rw = r + (w1 - 0.5) * 0.52 + (w2 - 0.5) * 0.24;
        const radial = Math.max(0, 1 - rw / 0.88);
        const density = Math.max(0, Math.min(1, Math.pow(radial, 1.35) * (0.62 + w2 * 0.85)));

        // Heat map: high near center + turbulent hot fissures, cools sharply to black curling diesel soot on outer cauliflower lobes!
        const heat = Math.max(0, Math.min(1, Math.pow(radial, 1.25) * 1.28 + (w2 - 0.46) * 0.68 - 0.14));
        let cr = 26;
        let cg = 22;
        let cb = 20;
        if (heat > 0.72) {
          const t = (heat - 0.72) / 0.28;
          cr = 255;
          cg = Math.round(145 + t * 92);
          cb = Math.round(28 + t * 124);
        } else if (heat > 0.36) {
          const t = (heat - 0.36) / 0.36;
          cr = Math.round(145 + t * 110);
          cg = Math.round(34 + t * 111);
          cb = Math.round(10 + t * 18);
        } else if (heat > 0.14) {
          const t = (heat - 0.14) / 0.22;
          cr = Math.round(26 + t * 119);
          cg = Math.round(22 + t * 12);
          cb = Math.round(20 - t * 10);
        }

        const idx = (y * S + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = Math.round(density * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
  }

  /** Buoyant drifting orange-gold glowing cinders & embers rising inside thermal blast plumes! */
  private createPooledExplosionEmbersPS(): ParticleSystem {
    const ps = new ParticleSystem('exp_embers_pool', 160, this.scene);
    ps.particleTexture = this.sparkTex;
    ps.emitter = new Vector3(0, -100, 0);
    ps.minEmitBox = new Vector3(-2.4, 0.3, -2.4);
    ps.maxEmitBox = new Vector3(2.4, 3.0, 2.4);
    ps.addColorGradient(0.0, new Color4(1.0, 0.94, 0.62, 1.0));
    ps.addColorGradient(0.42, new Color4(1.0, 0.48, 0.08, 0.92));
    ps.addColorGradient(0.80, new Color4(0.82, 0.16, 0.02, 0.55));
    ps.addColorGradient(1.0, new Color4(0.25, 0.04, 0.0, 0.0));
    ps.minSize = 0.12;
    ps.maxSize = 0.34;
    ps.minScaleX = 0.45;
    ps.maxScaleX = 0.85;
    ps.minScaleY = 0.75;
    ps.maxScaleY = 1.45;
    ps.minLifeTime = 1.8;
    ps.maxLifeTime = 3.8;
    ps.emitRate = 0;
    ps.minEmitPower = 4.5;
    ps.maxEmitPower = 13.5;
    ps.minAngularSpeed = -4.5;
    ps.maxAngularSpeed = 4.5;
    ps.direction1 = new Vector3(-1.3, 1.4, -1.3);
    ps.direction2 = new Vector3(1.8, 3.6, 1.5);
    ps.gravity = new Vector3(2.4, 1.6, 0.7);
    ps.blendMode = ParticleSystem.BLENDMODE_ADD;
    ps.start();
    return ps;
  }

  /** Generates a gritty fractured concrete/brick/stone rubble albedo grain texture (ZERO untextured flat polygons!) */
  private createRubbleGrainTexture(): DynamicTexture {
    const S = 128;
    const tex = new DynamicTexture('vfx_rubble_grain', S, this.scene, false);
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = '#c8c4be';
    ctx.fillRect(0, 0, S, S);
    let seed = 41927;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 420; i++) {
      const x = rnd() * S;
      const y = rnd() * S;
      const w = 3 + rnd() * 14;
      const h = 3 + rnd() * 11;
      const v = Math.round(118 + rnd() * 98);
      ctx.fillStyle = `rgb(${v},${v - 2},${v - 5})`;
      ctx.fillRect(x, y, w, h);
    }
    // Fine hairline fractures & scorched soot crevices
    ctx.strokeStyle = 'rgba(42, 38, 34, 0.55)';
    ctx.lineWidth = 1.4;
    for (let c = 0; c < 18; c++) {
      let cx = rnd() * S;
      let cy = rnd() * S;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      for (let s = 0; s < 4; s++) {
        cx += (rnd() - 0.5) * 26;
        cy += (rnd() - 0.5) * 26;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }
    tex.update();
    return tex;
  }

  /**
   * Generates a domain-warped multi-lobed cauliflower cumulus smoke/fire puff alpha texture
   * so explosions & plumes read as jagged organic billows (ZERO circular orbs or hollow rings!).
   */
  private createTurbulentCloudTexture(): DynamicTexture {
    const S = 128;
    const tex = new DynamicTexture('vfx_turbulent_cloud', S, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    const img = ctx.createImageData(S, S);
    const data = img.data;

    const hash = (x: number, y: number) => {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };
    const vnoise = (x: number, y: number) => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const a = hash(ix, iy);
      const b = hash(ix + 1, iy);
      const c = hash(ix, iy + 1);
      const d = hash(ix + 1, iy + 1);
      return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
    };
    const fbm = (x: number, y: number) => {
      let v = 0;
      let amp = 0.5;
      let freq = 1;
      for (let i = 0; i < 4; i++) {
        v += amp * vnoise(x * freq, y * freq);
        freq *= 2.05;
        amp *= 0.5;
      }
      return v;
    };

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const v = y / S;
        const nx = u * 2 - 1;
        const ny = v * 2 - 1;
        const r = Math.hypot(nx, ny);
        const w1 = fbm(u * 3.8 + 1.1, v * 3.8 + 2.4);
        const w2 = fbm(u * 7.6 + w1 * 1.4 + 3.2, v * 7.6 + w1 * 1.4 + 0.8);
        // Domain-warped irregular billow perimeter erodes circular silhouette into jagged turbulent lobes
        const rw = r + (w1 - 0.50) * 0.56 + (w2 - 0.50) * 0.26;
        const radial = Math.max(0, 1 - rw / 0.86);
        const density = Math.max(0, Math.min(1, Math.pow(radial, 1.55) * (0.58 + w2 * 0.95)));
        // Self-shadowed internal cumulus relief (bright sunlit upper-left folds, deeper lower-right creases)
        const lightBias = Math.max(-0.15, Math.min(0.18, (-nx * 0.12 - ny * 0.14)));
        const shade = Math.max(135, Math.min(255, Math.round((172 + w2 * 76) * (1 + lightBias))));
        const idx = (y * S + x) * 4;
        data[idx] = shade;
        data[idx + 1] = shade;
        data[idx + 2] = shade;
        data[idx + 3] = Math.round(density * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
  }

  /** Generates a soft 2D Gaussian-feathered incandescent spark streak (ZERO hard-edged polygon blades!) */
  private createSparkStreakTexture(): DynamicTexture {
    const W = 32;
    const H = 96;
    const tex = new DynamicTexture('vfx_spark_streak', { width: W, height: H }, this.scene, false);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    const img = ctx.createImageData(W, H);
    const data = img.data;
    for (let y = 0; y < H; y++) {
      const ny = (y / (H - 1)) * 2 - 1;
      for (let x = 0; x < W; x++) {
        const nx = (x / (W - 1)) * 2 - 1;
        // Soft tapered Gaussian glow across BOTH X and Y, smoothly decaying to 0 well before quad borders
        const xSpread = 0.28 * (1 - 0.55 * Math.abs(ny));
        const gx = nx / Math.max(0.08, xSpread);
        const gy = (ny + 0.14) / 0.62;
        const core = Math.exp(-(gx * gx + gy * gy));
        const halo = Math.exp(-((nx / 0.58) * (nx / 0.58) + (ny / 0.84) * (ny / 0.84))) * 0.36;
        const edgeFade = Math.max(0, 1 - Math.max(Math.abs(nx), Math.abs(ny)) * 1.06);
        const alpha = Math.max(0, Math.min(1, (core + halo) * edgeFade));
        const hot = Math.min(1, core * 1.35);
        const idx = (y * W + x) * 4;
        data[idx] = 255;
        data[idx + 1] = Math.round(145 + hot * 110);
        data[idx + 2] = Math.round(32 + hot * 208);
        data[idx + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
  }

  private createPooledImpactPS(
    name: string,
    c1: Color4,
    c2: Color4,
    minSize: number,
    maxSize: number,
    blendMode: number,
    tex: DynamicTexture,
    stretched = false
  ): ParticleSystem {
    const ps = new ParticleSystem(name, 96, this.scene);
    ps.particleTexture = tex;
    ps.emitter = new Vector3(0, -100, 0);
    ps.color1 = c1;
    ps.color2 = c2;
    ps.colorDead = new Color4(c2.r * 0.5, c2.g * 0.5, c2.b * 0.5, 0);
    ps.minSize = minSize;
    ps.maxSize = maxSize;
    if (stretched) {
      ps.minScaleX = 0.16;
      ps.maxScaleX = 0.28;
      ps.minScaleY = 0.80;
      ps.maxScaleY = 1.45;
      ps.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
      ps.minLifeTime = 0.10;
      ps.maxLifeTime = 0.24;
    } else {
      ps.minLifeTime = 0.16;
      ps.maxLifeTime = 0.38;
    }
    ps.emitRate = 0; // Purely on-demand via manualEmitCount -> 0 draw overhead when idle!
    ps.minEmitPower = 2.6;
    ps.maxEmitPower = 6.8;
    ps.minAngularSpeed = -1.2;
    ps.maxAngularSpeed = 1.2;
    ps.gravity = new Vector3(0, -11, 0);
    ps.blendMode = blendMode;
    ps.start();
    return ps;
  }

  private createPooledExplosionDustPS(): ParticleSystem {
    const dust = new ParticleSystem('exp_dust_pool', 64, this.scene);
    dust.particleTexture = this.cloudTex;
    dust.emitter = new Vector3(0, -100, 0);
    dust.color1 = new Color4(0.34, 0.30, 0.24, 0.54);
    dust.color2 = new Color4(0.25, 0.23, 0.19, 0.40);
    dust.colorDead = new Color4(0.22, 0.21, 0.19, 0.0);
    dust.minSize = 2.6;
    dust.maxSize = 5.8;
    dust.minLifeTime = 0.55;
    dust.maxLifeTime = 1.15;
    dust.emitRate = 0;
    dust.minEmitPower = 11;
    dust.maxEmitPower = 20;
    dust.minAngularSpeed = -1.2;
    dust.maxAngularSpeed = 1.2;
    dust.direction1 = new Vector3(-1, 0.05, -1);
    dust.direction2 = new Vector3(1, 0.28, 1);
    dust.gravity = new Vector3(0, -2.4, 0);
    dust.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    dust.start();
    return dust;
  }

  /** Colossal ground-hugging supersonic dust & pressure shockwave ring for vehicle deaths & heavy ordnance! */
  private createPooledMegaShockDustPS(): ParticleSystem {
    const shock = new ParticleSystem('mega_shock_dust_pool', 72, this.scene);
    shock.particleTexture = this.cloudTex;
    shock.emitter = new Vector3(0, -100, 0);
    shock.minEmitBox = new Vector3(-2.6, 0.15, -2.6);
    shock.maxEmitBox = new Vector3(2.6, 1.5, 2.6);
    shock.addColorGradient(0.0, new Color4(0.56, 0.46, 0.35, 0.65));
    shock.addColorGradient(0.35, new Color4(0.34, 0.30, 0.25, 0.48));
    shock.addColorGradient(1.0, new Color4(0.24, 0.22, 0.20, 0.0));
    shock.addSizeGradient(0.0, 5.2, 8.2);
    shock.addSizeGradient(1.0, 13.5, 19.0);
    shock.minLifeTime = 0.80;
    shock.maxLifeTime = 1.55;
    shock.emitRate = 0;
    shock.minEmitPower = 24;
    shock.maxEmitPower = 46;
    shock.minAngularSpeed = -1.4;
    shock.maxAngularSpeed = 1.4;
    shock.direction1 = new Vector3(-1.0, 0.04, -1.0);
    shock.direction2 = new Vector3(1.0, 0.28, 1.0);
    shock.gravity = new Vector3(0, -4.5, 0);
    shock.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    shock.start();
    return shock;
  }

  private createPooledLevoFirePS(): ParticleSystem {
    const fire = new ParticleSystem('levo_fire_pool', 180, this.scene);
    fire.particleTexture = this.pyroTex;
    fire.emitter = new Vector3(0, -100, 0);
    fire.minEmitBox = new Vector3(-2.6, -0.4, -2.6);
    fire.maxEmitBox = new Vector3(2.6, 2.2, 2.6);
    // Pyroclastic wind-sheared structural fire streaks with cohesive billowing soot rims (zero repeating dots!)
    fire.addColorGradient(0.0, new Color4(1.0, 0.94, 0.80, 0.88));
    fire.addColorGradient(0.30, new Color4(0.88, 0.56, 0.36, 0.78));
    fire.addColorGradient(0.64, new Color4(0.22, 0.16, 0.14, 0.52));
    fire.addColorGradient(1.0, new Color4(0.10, 0.10, 0.10, 0.0));
    fire.addSizeGradient(0.0, 1.85, 3.20);
    fire.addSizeGradient(0.45, 3.40, 5.40);
    fire.addSizeGradient(1.0, 4.80, 7.20);
    fire.minInitialRotation = 0;
    fire.maxInitialRotation = Math.PI * 2;
    fire.minScaleX = 0.78;
    fire.maxScaleX = 1.24;
    fire.minScaleY = 1.08;
    fire.maxScaleY = 1.65;
    fire.minLifeTime = 0.36;
    fire.maxLifeTime = 0.74;
    fire.emitRate = 0;
    fire.minEmitPower = 3.2;
    fire.maxEmitPower = 8.4;
    fire.minAngularSpeed = -3.4;
    fire.maxAngularSpeed = 3.4;
    fire.direction1 = new Vector3(-0.6, 0.6, -0.9);
    fire.direction2 = new Vector3(2.4, 2.4, 1.3);
    fire.gravity = new Vector3(3.0, 2.4, 0.9);
    fire.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    fire.start();
    return fire;
  }

  /** Compact bright incandescent core flash inside wind-sheared Levolution smoke */
  private createPooledLevoFlameCorePS(): ParticleSystem {
    const core = new ParticleSystem('levo_flame_core_pool', 96, this.scene);
    core.particleTexture = this.cloudTex;
    core.emitter = new Vector3(0, -100, 0);
    core.minEmitBox = new Vector3(-1.8, -0.2, -1.8);
    core.maxEmitBox = new Vector3(1.8, 1.4, 1.8);
    core.addColorGradient(0.0, new Color4(1.0, 0.72, 0.24, 0.34));
    core.addColorGradient(0.38, new Color4(0.86, 0.24, 0.02, 0.18));
    core.addColorGradient(0.75, new Color4(0.32, 0.04, 0.0, 0.05));
    core.addColorGradient(1.0, new Color4(0.08, 0.01, 0.0, 0.0));
    core.addSizeGradient(0.0, 1.25, 2.25);
    core.addSizeGradient(0.55, 2.40, 3.80);
    core.addSizeGradient(1.0, 3.20, 4.80);
    core.minInitialRotation = 0;
    core.maxInitialRotation = Math.PI * 2;
    core.minLifeTime = 0.24;
    core.maxLifeTime = 0.50;
    core.emitRate = 0;
    core.minEmitPower = 2.4;
    core.maxEmitPower = 6.2;
    core.minAngularSpeed = -3.2;
    core.maxAngularSpeed = 3.2;
    core.direction1 = new Vector3(-0.9, 0.5, -0.9);
    core.direction2 = new Vector3(1.4, 2.2, 1.1);
    core.gravity = new Vector3(1.8, 2.2, 0.5);
    core.blendMode = ParticleSystem.BLENDMODE_ADD;
    core.start();
    return core;
  }

  private createPooledLevoSmokePS(): ParticleSystem {
    const cloud = new ParticleSystem('levo_smoke_pool', 180, this.scene);
    cloud.particleTexture = this.cloudTex;
    cloud.emitter = new Vector3(0, -100, 0);
    cloud.minEmitBox = new Vector3(-3.2, -0.8, -3.2);
    cloud.maxEmitBox = new Vector3(3.2, 3.2, 3.2);
    // Strongly wind-sheared turbulent pyroclastic plume trailing diagonally off the collapsing steel mast (ZERO round orb!)
    cloud.addColorGradient(0.0, new Color4(0.11, 0.11, 0.11, 0.66));
    cloud.addColorGradient(0.42, new Color4(0.22, 0.23, 0.24, 0.48));
    cloud.addColorGradient(1.0, new Color4(0.36, 0.38, 0.40, 0.0));
    cloud.addSizeGradient(0.0, 2.4, 4.2);
    cloud.addSizeGradient(1.0, 7.2, 10.6);
    cloud.minLifeTime = 2.2;
    cloud.maxLifeTime = 4.2;
    cloud.emitRate = 0;
    cloud.minEmitPower = 4.2;
    cloud.maxEmitPower = 10.2;
    cloud.minAngularSpeed = -1.0;
    cloud.maxAngularSpeed = 1.0;
    cloud.direction1 = new Vector3(0.8, 0.5, -0.6);
    cloud.direction2 = new Vector3(3.4, 2.2, 1.4);
    cloud.gravity = new Vector3(4.4, 1.2, 1.0);
    cloud.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    cloud.start();
    return cloud;
  }

  private createPooledLevoSparksPS(): ParticleSystem {
    const sparks = new ParticleSystem('levo_sparks_pool', 280, this.scene);
    sparks.particleTexture = this.sparkTex;
    sparks.emitter = new Vector3(0, -100, 0);
    sparks.color1 = new Color4(1.0, 0.86, 0.42, 0.92);
    sparks.color2 = new Color4(1.0, 0.44, 0.08, 0.82);
    sparks.colorDead = new Color4(0.55, 0.10, 0.02, 0.0);
    // Compact feathered metallic ember streaks (0.06–0.24m, ZERO oversized razor blades!)
    sparks.minSize = 0.065;
    sparks.maxSize = 0.155;
    sparks.minScaleX = 0.14;
    sparks.maxScaleX = 0.25;
    sparks.minScaleY = 1.05;
    sparks.maxScaleY = 2.05;
    sparks.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
    sparks.minLifeTime = 0.28;
    sparks.maxLifeTime = 0.72;
    sparks.emitRate = 0;
    sparks.minEmitPower = 9.5;
    sparks.maxEmitPower = 24.0;
    sparks.direction1 = new Vector3(-1, -0.05, -1);
    sparks.direction2 = new Vector3(1, 1.5, 1);
    sparks.gravity = new Vector3(0, -21, 0);
    sparks.blendMode = ParticleSystem.BLENDMODE_ADD;
    sparks.start();
    return sparks;
  }

  private createPooledFlaresPS(): ParticleSystem {
    const ps = new ParticleSystem('heli_flares_pool', 64, this.scene);
    ps.particleTexture = this.sparkTex;
    ps.emitter = new Vector3(0, -100, 0);
    ps.color1 = new Color4(1.0, 0.88, 0.48, 0.94);
    ps.color2 = new Color4(1.0, 0.48, 0.12, 0.84);
    ps.colorDead = new Color4(0.45, 0.45, 0.45, 0);
    ps.minSize = 0.45;
    ps.maxSize = 1.1;
    ps.minLifeTime = 1.2;
    ps.maxLifeTime = 2.4;
    ps.emitRate = 0;
    ps.minEmitPower = 7;
    ps.maxEmitPower = 14;
    ps.direction1 = new Vector3(-1, -0.5, -1);
    ps.direction2 = new Vector3(1, 0.2, 1);
    ps.gravity = new Vector3(0, -9.5, 0);
    ps.blendMode = ParticleSystem.BLENDMODE_ADD;
    ps.start();
    return ps;
  }

  /** Caps queued manual particle emissions strictly to the pool's capacity (prevents stacked spark/smoke bloat!) */
  private emitCapped(ps: ParticleSystem, count: number): void {
    const cap = ps.getCapacity();
    ps.manualEmitCount = Math.min(cap, Math.max(0, ps.manualEmitCount) + count);
  }

  /**
   * Queues an exact 3D world burst origin per particle so simultaneous multi-vehicle chain detonations
   * on the exact same frame EACH erupt at their own exact 3D hull position (NEVER overwriting earlier bursts!).
   */
  private emitBurstAt(
    ps: ParticleSystem,
    x: number,
    y: number,
    z: number,
    count: number,
    boxX: number,
    boxY: number,
    boxZ: number
  ): void {
    const cap = ps.getCapacity();
    const cur = Math.max(0, ps.manualEmitCount);
    const add = Math.min(cap - cur, Math.max(0, count));
    if (add <= 0) return;

    let q = this.burstQueues.get(ps);
    if (!q) {
      q = [];
      this.burstQueues.set(ps, q);
      ps.startPositionFunction = (_wm, posOut) => {
        while (q!.length > 0 && q![0].remaining <= 0) q!.shift();
        if (q!.length > 0) {
          const b = q![0];
          b.remaining--;
          posOut.set(
            b.x + (Math.random() * 2 - 1) * b.boxX,
            b.y + Math.random() * b.boxY,
            b.z + (Math.random() * 2 - 1) * b.boxZ
          );
          if (b.remaining <= 0) q!.shift();
        } else {
          const em = ps.emitter as Vector3;
          posOut.set(
            em.x + (Math.random() * 2 - 1) * boxX,
            em.y + Math.random() * boxY,
            em.z + (Math.random() * 2 - 1) * boxZ
          );
        }
      };
    }

    q.push({ x, y, z, remaining: add, boxX, boxY, boxZ });
    (ps.emitter as Vector3).set(x, y, z);
    ps.manualEmitCount = cur + add;
  }

  /** Clears all currently flying debris shards (used on respawn/camera cuts so shards never photobomb 1P optics!) */
  public clearActiveDebris(): void {
    for (let i = 0; i < this.debrisPool.length; i++) {
      this.debrisPool[i].active = false;
    }
    this.debrisMaster.thinInstanceCount = 0;
    this.debrisMaster.setEnabled(false);
    this.debrisLastCount = 0;
  }

  /** Clears persistent grounded rubble piles on match reset. */
  public clearRubble(): void {
    for (let i = 0; i < this.rubblePool.length; i++) {
      this.rubblePool[i].active = false;
    }
    this.rubbleCursor = 0;
    this.rubbleDirty = false;
    this.rubbleLastCount = 0;
    this.rubbleMaster.thinInstanceCount = 0;
    this.rubbleMaster.setEnabled(false);
  }

  public setEnvironmentLighting(sunDirection: Vector3, dustColor: Color3): void {
    this.volumetric.setEnvironmentLighting(sunDirection, dustColor);
  }

  public getWarmupMeshes(): Mesh[] {
    return this.volumetric.getWarmupMeshes();
  }

  /** Full match-reset cleanup: kills all active blast sequences, shockwaves, pooled lights, burst queues & debris (ZERO cross-match leaks!) */
  public reset(): void {
    this.volumetric.reset();
    this.clearActiveDebris();
    this.clearRubble();
    for (let i = 0; i < this.blastSeqs.length; i++) {
      this.blastSeqs[i].active = false;
      this.blastSeqs[i].age = 0;
      this.blastSeqs[i].stageMask = 0;
    }
    this.blastSeqCursor = 0;
    for (let i = 0; i < this.shockPool.length; i++) {
      const s = this.shockPool[i];
      s.active = false;
      s.age = 0;
      s.ringMat.alpha = 0;
      s.ring.setEnabled(false);
    }
    this.shockCursor = 0;
    for (let i = 0; i < this.lightPool.length; i++) {
      const lf = this.lightPool[i];
      lf.active = false;
      lf.age = 0;
      lf.light.intensity = 0;
      lf.light.position.set(0, -100, 0);
    }
    this.lightCursor = 0;
    for (const q of this.burstQueues.values()) {
      q.length = 0;
    }
    this.wreckEmitters.length = 0;
    const allPs = [
      this.impactDirtPS, this.impactConcretePS, this.impactMetalPS, this.impactBloodPS,
      this.expDustPS, this.expEmbersPS, this.megaShockDustPS,
      this.levoFirePS, this.levoFlameCorePS, this.levoSmokePS, this.levoSparksPS,
      this.flaresPS, this.rocketTrailPS, this.waterSplashPS,
    ];
    for (let i = 0; i < allPs.length; i++) {
      allPs[i].manualEmitCount = 0;
      allPs[i].reset();
    }
    this.driftDustPS.manualEmitCount = 0;
    this.driftDustPS.reset();
    this.skidCursor = 0;
    this.skidActiveCount = 0;
    this.skidMaster.thinInstanceCount = 0;
    this.skidMaster.setEnabled(false);
  }

  public getActiveDebrisCount(): number {
    return Math.max(0, this.debrisLastCount);
  }

  public getActiveRubbleCount(): number {
    return this.rubbleLastCount;
  }

  public getActiveSkidCount(): number {
    return this.skidActiveCount;
  }

  /** Makes ALL smoke, dust, dirt & missile contrails 100% invisible in 8-14µm LWIR thermal vision + subtle masonry glow! */
  public setThermalMode(active: boolean): void {
    if (active) {
      this.debrisMat.emissiveColor.set(0.22, 0.25, 0.23);
      this.rubbleMat.emissiveColor.set(0.18, 0.21, 0.19);
    } else {
      this.debrisMat.emissiveColor.set(0, 0, 0);
      this.rubbleMat.emissiveColor.set(0, 0, 0);
    }
    this.volumetric.setThermalMode(active);
    const mask = active ? 0 : 0x0fffffff;
    this.expDustPS.layerMask = mask;
    this.megaShockDustPS.layerMask = mask;
    this.levoSmokePS.layerMask = mask;
    this.driftDustPS.layerMask = mask;
    this.rocketTrailPS.layerMask = mask;
    this.waterSplashPS.layerMask = mask;
  }

  public flushPendingVolumetric(): void {
    this.volumetric.flushPending();
  }

  /**
   * Zero-GC Frostbite Multi-Stage Armored & Mega-Catastrophe Explosion:
   * - Light/medium ordnance (scale 0.6–2.4): punchy crisp HE blast with lingering smoke drift
   * - FPV drones (3.8–4.4), Vehicle deaths, and Strategic ICBMs (6.2): colossal towering inferno + Mach shockwave + cook-offs!
   */
  public spawnExplosion(pos: Vector3, scale = 1.0, isWaterSurface = false, isDeath = false): void {
    const s = isDeath
      ? Math.max(2.8, Math.min(6.4, scale * 1.28))
      : Math.max(0.55, Math.min(6.4, scale));
    const groundY = isWaterSurface
      ? pos.y
      : this.lastGroundQuery
      ? this.lastGroundQuery(pos.x, pos.z)
      : pos.y;
    const isAirburst = !isWaterSurface && pos.y - groundY > 7.5;
    const isMega = (isDeath || s >= 2.85) && !isWaterSurface && !isAirburst;
    const fxY = isAirburst ? pos.y : groundY;

    // 1. Primary 1-draw-call normal-mapped pyroclastic fireball / dirt ejecta / black diesel smoke / water geyser + molten crater!
    this.volumetric.spawn(pos, s, isWaterSurface, groundY, isDeath || s >= 2.85);
    this.onBlastFlash?.(pos, isMega ? Math.max(2.6, s) : s * 0.78);

    // 2. Crisp water surface ring on water impacts
    if (isWaterSurface && (isDeath || s >= 0.85)) {
      const sw = this.shockPool[this.shockCursor % this.shockPool.length];
      this.shockCursor++;
      sw.age = 0;
      sw.maxAge = isDeath ? 0.45 : 0.22;
      sw.maxRadius = Math.min(78, (isDeath ? 15.5 : 6.2) * s);
      sw.isWater = true;
      sw.ring.position.set(pos.x, pos.y + 0.18, pos.z);
      sw.ring.rotation.y = Math.random() * Math.PI * 2;
      sw.ring.scaling.set(0.8, 1.0, 0.8);
      sw.ringMat.emissiveColor.set(0.84, 0.92, 0.98);
      sw.ringMat.alpha = isDeath ? 0.46 : 0.28;
      sw.ring.setEnabled(true);
      sw.active = true;
    }

    // 3. Complementary ballistic micro-detail (glowing embers, supersonic sparks, outer dust wisps)
    if (isWaterSurface) {
      this.spawnWaterSplash(pos, Math.min(3.4, s * (isDeath ? 1.15 : 0.72)));
    } else if (isAirburst) {
      const airScale = isDeath ? Math.min(3.2, s * 0.85) : Math.min(1.1, s * 0.52);
      this.emitBurstAt(this.expEmbersPS, pos.x, pos.y, pos.z, Math.round(38 * airScale), 3.6, 3.6, 3.6);
      this.emitBurstAt(this.levoSparksPS, pos.x, pos.y, pos.z, Math.min(64, Math.round(20 * airScale)), 2.8, 2.8, 2.8);
    } else {
      const dustScale = isMega ? Math.min(3.0, s * 0.82) : Math.min(1.05, s * 0.55);
      if (isMega) {
        this.emitBurstAt(this.megaShockDustPS, pos.x, groundY + 0.55, pos.z, Math.round(16 * dustScale), 5.6, 1.4, 5.6);
        this.emitBurstAt(this.expEmbersPS, pos.x, groundY + 1.8, pos.z, Math.round(52 * dustScale), 5.2, 5.0, 5.2);
      } else {
        this.emitBurstAt(this.expDustPS, pos.x, groundY + 0.35, pos.z, Math.round(7 * dustScale), 1.6, 0.6, 1.6);
        this.emitBurstAt(this.expEmbersPS, pos.x, groundY + 0.8, pos.z, Math.min(22, Math.round(12 * dustScale)), 1.4, 1.4, 1.4);
      }
      this.emitBurstAt(this.levoSparksPS, pos.x, groundY + 0.8, pos.z, Math.min(72, Math.round((isMega ? 24 : 11) * s)), 2.2, 2.4, 2.2);
    }

    // 4. Queue timed multi-stage ballistic follow-ups & prolonged ammo-rack cook-off eruptions on deaths!
    if ((isDeath || s >= 1.15) && !isAirburst) {
      const seq = this.blastSeqs[this.blastSeqCursor % this.blastSeqs.length];
      this.blastSeqCursor++;
      seq.x = pos.x;
      seq.y = groundY;
      seq.z = pos.z;
      seq.scale = s;
      seq.isWater = isWaterSurface;
      seq.isMega = isMega;
      seq.age = 0;
      seq.stageMask = 0;
      seq.cookOffTimes[0] = 0.52 + Math.random() * 0.28;
      seq.cookOffTimes[1] = 1.38 + Math.random() * 0.45;
      seq.cookOffTimes[2] = 2.70 + Math.random() * 0.65;
      seq.cookOffTimes[3] = 4.35 + Math.random() * 0.85;
      seq.active = true;
    }

    // 5. High-intensity dynamic PointLight illuminating nearby ground, terrain ridges, smoke & armor!
    const slot = this.lightPool[this.lightCursor % this.lightPool.length];
    this.lightCursor++;
    slot.light.position.set(pos.x, fxY + (isAirburst ? 0 : isMega ? 7.5 : 2.2), pos.z);
    slot.light.range = Math.min(320, (isMega ? 72 : 28) * s);
    slot.initialIntensity = Math.min(42, (isMega ? 11.5 : 5.2) * s);
    slot.light.intensity = slot.initialIntensity;
    slot.age = 0;
    slot.maxAge = isMega ? 2.1 : 0.42;
    slot.active = true;

    // 6. High-velocity arcing dirt clods + SMOKING flaming steel shrapnel streaks!
    if (!isWaterSurface) {
      const dirtCount = isAirburst ? 0 : Math.min(28, Math.round((isMega ? 9 : 6) * s));
      const metalCount = Math.min(28, Math.round((isMega ? 8 : 3) * s));
      if (dirtCount > 0) {
        this.spawnDirectionalDebrisBurst(pos, null, dirtCount, 'dirt', Math.min(48, (isMega ? 18 : 12) * s), isMega ? 1.55 : 0.88, 1.0, false);
      }
      if (metalCount > 0) {
        this.spawnDirectionalDebrisBurst(pos, null, metalCount, 'metal', Math.min(58, (isMega ? 22 : 14) * s), isMega ? 1.52 : 0.85, 1.1, isMega);
      }
    }
  }

  /** High-velocity directional orange-white spark shower along a deflected sloped-armor ricochet vector! */
  public spawnRicochetSparks(pos: Vector3, reflectDir: Vector3): void {
    (this.impactMetalPS.emitter as Vector3).copyFrom(pos);
    this.tmpDir1.set(reflectDir.x * 6.5 - 1.1, reflectDir.y * 6.5 - 0.6, reflectDir.z * 6.5 - 1.1);
    this.tmpDir2.set(reflectDir.x * 11.5 + 1.1, reflectDir.y * 11.5 + 1.4, reflectDir.z * 11.5 + 1.1);
    this.impactMetalPS.direction1.copyFrom(this.tmpDir1);
    this.impactMetalPS.direction2.copyFrom(this.tmpDir2);
    this.emitCapped(this.impactMetalPS, 14);
    this.emitBurstAt(this.levoSparksPS, pos.x, pos.y, pos.z, 8, 0.15, 0.15, 0.15);
  }

  /** Continuous high-intensity pyroclastic flame, charcoal smoke & shearing spark pulse during Levolution collapse! */
  public spawnLevolutionFirePulse(pos: Vector3, scale = 1.0): void {
    (this.levoSmokePS.emitter as Vector3).set(pos.x, pos.y + 0.8, pos.z);
    this.emitCapped(this.levoSmokePS, Math.round(11 * scale));

    (this.levoFirePS.emitter as Vector3).copyFrom(pos);
    this.emitCapped(this.levoFirePS, Math.round(6 * scale));

    (this.levoFlameCorePS.emitter as Vector3).copyFrom(pos);
    this.emitCapped(this.levoFlameCorePS, Math.round(4 * scale));

    (this.levoSparksPS.emitter as Vector3).copyFrom(pos);
    this.emitCapped(this.levoSparksPS, Math.round(12 * scale));
  }

  /** Catastrophic pooled Levolution detonation with blazing flame core, ember streaks, billowing smoke & physical steel/concrete debris! */
  public spawnLevolutionCatastrophe(pos: Vector3, scale = 1.0): void {
    this.spawnExplosion(pos, Math.max(3.2, scale * 2.8), false, true);
    this.spawnDirectionalDebrisBurst(pos, null, Math.round(12 * scale), 'metal', 14 * scale, 1.35);
    this.spawnDirectionalDebrisBurst(pos, null, Math.round(10 * scale), 'concrete', 11 * scale, 1.45);
  }

  /** Zero-GC pooled bullet impact burst! */
  public spawnImpact(pos: Vector3, normal: Vector3, kind: 'dirt' | 'metal' | 'blood' | 'concrete'): void {
    const ps =
      kind === 'blood'
        ? this.impactBloodPS
        : kind === 'metal'
        ? this.impactMetalPS
        : kind === 'concrete'
        ? this.impactConcretePS
        : this.impactDirtPS;
    (ps.emitter as Vector3).copyFrom(pos);
    this.tmpDir1.set(normal.x * 1.2 - 0.7, normal.y * 1.2 + 0.3, normal.z * 1.2 - 0.7);
    this.tmpDir2.set(normal.x * 1.8 + 0.7, normal.y * 1.8 + 1.2, normal.z * 1.8 + 0.7);
    ps.direction1.copyFrom(this.tmpDir1);
    ps.direction2.copyFrom(this.tmpDir2);
    this.emitCapped(ps, kind === 'metal' ? 6 : 6);
  }

  public spawnSmokeScreen(pos: Vector3): void {
    const groundY = this.lastGroundQuery ? this.lastGroundQuery(pos.x, pos.z) : pos.y;
    this.volumetric.spawnSmokeScreen(pos, groundY);
  }

  /**
   * 0-extra-draw-call volumetric burning wreck smoke emitter:
   * Emits into the depth-pulled VolumetricExplosionSystem pool so vehicles NEVER draw in front of wreck smoke,
   * and calling dispose() stops emitting so existing smoke smoothly fades out instead of abruptly vanishing!
   */
  public spawnWreckSmokePlume(pos: Vector3, scale = 1.0): { dispose: () => void } {
    const emitter: WreckSmokeEmitter = {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      scale,
      timer: 0,
      active: true,
    };
    this.wreckEmitters.push(emitter);
    return {
      dispose: () => {
        emitter.active = false;
      },
    };
  }

  public spawnFlares(pos: Vector3): void {
    (this.flaresPS.emitter as Vector3).copyFrom(pos);
    this.emitCapped(this.flaresPS, 34);
  }

  private createPooledRocketTrailPS(): ParticleSystem {
    const ps = new ParticleSystem('vfx_rocket_trail', 320, this.scene);
    ps.particleTexture = this.cloudTex;
    ps.emitter = new Vector3(0, -100, 0);
    ps.minEmitBox = new Vector3(-0.08, -0.08, -0.08);
    ps.maxEmitBox = new Vector3(0.08, 0.08, 0.08);
    ps.addColorGradient(0.0, new Color4(0.95, 0.92, 0.86, 0.62));
    ps.addColorGradient(0.28, new Color4(0.76, 0.78, 0.80, 0.42));
    ps.addColorGradient(0.72, new Color4(0.62, 0.65, 0.69, 0.16));
    ps.addColorGradient(1.0, new Color4(0.55, 0.58, 0.62, 0.0));
    ps.addSizeGradient(0.0, 0.24, 0.38);
    ps.addSizeGradient(0.45, 0.88, 1.35);
    ps.addSizeGradient(1.0, 1.55, 2.25);
    ps.minLifeTime = 0.55;
    ps.maxLifeTime = 1.25;
    ps.emitRate = 0;
    ps.minEmitPower = 0.6;
    ps.maxEmitPower = 2.0;
    ps.minAngularSpeed = -1.6;
    ps.maxAngularSpeed = 1.6;
    ps.direction1 = new Vector3(-0.6, -0.2, -0.6);
    ps.direction2 = new Vector3(0.6, 0.8, 0.6);
    ps.gravity = new Vector3(0.35, 0.55, 0.15);
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.start();
    return ps;
  }

  private createPooledWaterSplashPS(): ParticleSystem {
    const ps = new ParticleSystem('vfx_water_splash', 160, this.scene);
    ps.particleTexture = this.cloudTex;
    ps.emitter = new Vector3(0, -100, 0);
    ps.minEmitBox = new Vector3(-0.22, 0, -0.22);
    ps.maxEmitBox = new Vector3(0.22, 0.15, 0.22);
    ps.addColorGradient(0.0, new Color4(0.94, 0.98, 1.0, 0.82));
    ps.addColorGradient(0.50, new Color4(0.78, 0.90, 0.96, 0.48));
    ps.addColorGradient(1.0, new Color4(0.65, 0.82, 0.92, 0.0));
    ps.minSize = 0.55;
    ps.maxSize = 1.45;
    ps.minLifeTime = 0.38;
    ps.maxLifeTime = 0.85;
    ps.emitRate = 0;
    ps.minEmitPower = 4.2;
    ps.maxEmitPower = 11.5;
    ps.direction1 = new Vector3(-1.4, 2.8, -1.4);
    ps.direction2 = new Vector3(1.4, 5.2, 1.4);
    ps.gravity = new Vector3(0, -16.5, 0);
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.start();
    return ps;
  }

  /** Zero-GC curling exhaust smoke / torpedo bubble contrail along flying rockets, missiles, shells & torpedoes! */
  public spawnProjectileTrail(pos: Vector3, backDir: Vector3, count = 2, scale = 1.0): void {
    (this.rocketTrailPS.emitter as Vector3).copyFrom(pos);
    const spread = 0.45 * scale;
    this.rocketTrailPS.direction1.set(
      backDir.x * 2.2 - spread,
      backDir.y * 2.2 - spread * 0.5,
      backDir.z * 2.2 - spread
    );
    this.rocketTrailPS.direction2.set(
      backDir.x * 3.8 + spread,
      backDir.y * 3.8 + spread + 0.35,
      backDir.z * 3.8 + spread
    );
    this.emitCapped(this.rocketTrailPS, count);
  }

  /** Towering sea-spray water geyser for ocean bullet/shell/missile/torpedo impacts & high-speed splashdowns! */
  public spawnWaterSplash(pos: Vector3, scale = 1.0): void {
    (this.waterSplashPS.emitter as Vector3).set(pos.x, pos.y + 0.15, pos.z);
    const s = Math.max(0.5, Math.min(2.6, scale));
    this.waterSplashPS.minEmitPower = 3.6 * s;
    this.waterSplashPS.maxEmitPower = 9.5 * s;
    this.emitCapped(this.waterSplashPS, Math.round(8 * s));
  }

  private createPooledDriftDustPS(): ParticleSystem {
    const ps = new ParticleSystem('vfx_drift_dust', 110, this.scene);
    ps.particleTexture = this.cloudTex;
    ps.emitter = new Vector3(0, -100, 0);
    ps.minEmitBox = new Vector3(-0.35, 0.05, -0.35);
    ps.maxEmitBox = new Vector3(0.35, 0.25, 0.35);
    ps.color1 = new Color4(0.68, 0.64, 0.56, 0.44);
    ps.color2 = new Color4(0.56, 0.52, 0.46, 0.30);
    ps.colorDead = new Color4(0.52, 0.50, 0.48, 0.0);
    ps.minSize = 0.75;
    ps.maxSize = 1.95;
    ps.minLifeTime = 0.42;
    ps.maxLifeTime = 0.92;
    ps.emitRate = 0;
    ps.minEmitPower = 1.8;
    ps.maxEmitPower = 4.6;
    ps.minAngularSpeed = -1.6;
    ps.maxAngularSpeed = 1.6;
    ps.direction1 = new Vector3(-1.2, 0.45, -1.2);
    ps.direction2 = new Vector3(1.2, 1.4, 1.2);
    ps.gravity = new Vector3(0, -1.6, 0);
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.start();
    return ps;
  }

  /** Places a thin-instanced tire skid mark, snow trench, or sand rut at wheel contact! */
  public spawnDriftSkid(x: number, y: number, z: number, yaw: number, surface: DriftSurfaceType): void {
    const slot = this.skidCursor;
    this.skidCursor = (this.skidCursor + 1) % SKID_POOL_SIZE;
    if (this.skidActiveCount < SKID_POOL_SIZE) this.skidActiveCount++;

    this.tmpScale.set(1, 1, 1);
    Quaternion.RotationYawPitchRollToRef(yaw, 0, 0, this.tmpQuat);
    this.tmpSeqPos.set(x, y + 0.05, z);
    Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, this.tmpSeqPos, this.tmpMat);
    this.tmpMat.copyToArray(this.skidMatrices, slot * 16);

    const ci = slot * 4;
    if (surface === 'ice' || surface === 'snow') {
      this.skidColors[ci] = 0.74;
      this.skidColors[ci + 1] = 0.85;
      this.skidColors[ci + 2] = 0.94;
      this.skidColors[ci + 3] = 0.56;
    } else if (surface === 'sand') {
      this.skidColors[ci] = 0.42;
      this.skidColors[ci + 1] = 0.30;
      this.skidColors[ci + 2] = 0.18;
      this.skidColors[ci + 3] = 0.62;
    } else if (surface === 'grass' || surface === 'rock') {
      this.skidColors[ci] = 0.22;
      this.skidColors[ci + 1] = 0.17;
      this.skidColors[ci + 2] = 0.12;
      this.skidColors[ci + 3] = 0.60;
    } else {
      this.skidColors[ci] = 0.08;
      this.skidColors[ci + 1] = 0.08;
      this.skidColors[ci + 2] = 0.09;
      this.skidColors[ci + 3] = 0.70;
    }

    if (!this.skidMaster.isEnabled()) this.skidMaster.setEnabled(true);
    this.skidMaster.thinInstanceCount = this.skidActiveCount;
    this.skidMaster.thinInstanceBufferUpdated('matrix');
    this.skidMaster.thinInstanceBufferUpdated('color');
  }

  /** Emits biome-tinted tire smoke, snow spray, or canyon dust kickup during high-angle vehicle slides! */
  public spawnDriftDust(pos: Vector3, velDir: Vector3, surface: DriftSurfaceType): void {
    (this.driftDustPS.emitter as Vector3).set(pos.x, pos.y + 0.22, pos.z);
    if (surface === 'ice' || surface === 'snow') {
      this.driftDustPS.color1.set(0.92, 0.96, 1.0, 0.56);
      this.driftDustPS.color2.set(0.76, 0.88, 0.96, 0.36);
      this.driftDustPS.colorDead.set(0.84, 0.92, 1.0, 0.0);
    } else if (surface === 'sand') {
      this.driftDustPS.color1.set(0.82, 0.56, 0.36, 0.52);
      this.driftDustPS.color2.set(0.68, 0.44, 0.28, 0.36);
      this.driftDustPS.colorDead.set(0.62, 0.42, 0.28, 0.0);
    } else if (surface === 'road') {
      this.driftDustPS.color1.set(0.76, 0.78, 0.80, 0.42);
      this.driftDustPS.color2.set(0.60, 0.62, 0.65, 0.28);
      this.driftDustPS.colorDead.set(0.55, 0.57, 0.60, 0.0);
    } else {
      this.driftDustPS.color1.set(0.50, 0.44, 0.32, 0.48);
      this.driftDustPS.color2.set(0.38, 0.34, 0.24, 0.34);
      this.driftDustPS.colorDead.set(0.34, 0.30, 0.24, 0.0);
    }
    this.driftDustPS.direction1.set(-velDir.x * 1.4 - 0.8, 0.4, -velDir.z * 1.4 - 0.8);
    this.driftDustPS.direction2.set(-velDir.x * 2.2 + 0.8, 1.3, -velDir.z * 2.2 + 0.8);
    this.emitCapped(this.driftDustPS, 2);
  }

  /** Wind-sheared continuous billowing warzone oil-fire smoke plume grounded directly over charred wrecks (zero leak handle!) */
  public spawnPersistentSmokePlume(pos: Vector3, scale = 1.0): { smoke: ParticleSystem; fire: ParticleSystem; dispose: () => void } {
    const ps = new ParticleSystem('bg_plume', 145, this.scene);
    ps.particleTexture = this.cloudTex;
    ps.emitter = pos.clone();
    ps.minEmitBox = new Vector3(-1.0 * scale, 0.15, -1.0 * scale);
    ps.maxEmitBox = new Vector3(1.0 * scale, 0.70, 1.0 * scale);
    // Smooth continuous wind-swept diesel column with gentle upper-altitude alpha dissipation (zero discrete puff beading!)
    ps.addColorGradient(0.0, new Color4(0.09, 0.088, 0.086, 0.72));
    ps.addColorGradient(0.35, new Color4(0.18, 0.185, 0.19, 0.38));
    ps.addColorGradient(0.68, new Color4(0.32, 0.34, 0.37, 0.14));
    ps.addColorGradient(1.0, new Color4(0.48, 0.51, 0.55, 0.0));
    ps.addSizeGradient(0.0, 2.1 * scale, 3.0 * scale);
    ps.addSizeGradient(0.45, 4.5 * scale, 6.2 * scale);
    ps.addSizeGradient(1.0, 6.8 * scale, 9.2 * scale);
    ps.minLifeTime = 3.8;
    ps.maxLifeTime = 5.2;
    ps.emitRate = 25.0;
    ps.minEmitPower = 2.0;
    ps.maxEmitPower = 3.4;
    ps.minAngularSpeed = -0.65;
    ps.maxAngularSpeed = 0.65;
    ps.direction1 = new Vector3(1.35, 2.25, 0.45);
    ps.direction2 = new Vector3(2.45, 3.45, 0.95);
    ps.gravity = new Vector3(1.75, 0.55, 0.55);
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.preWarmCycles = 76;
    ps.preWarmStepOffset = 4;
    ps.renderingGroupId = 1;
    ps.start();

    const fire = new ParticleSystem('bg_fire_base', 18, this.scene);
    fire.particleTexture = this.cloudTex;
    fire.emitter = pos.clone();
    fire.minEmitBox = new Vector3(-0.70 * scale, 0.05, -0.70 * scale);
    fire.maxEmitBox = new Vector3(0.70 * scale, 0.45, 0.70 * scale);
    // Ragged wind-whipped engine-bay flame tongues with hot golden-white core
    fire.addColorGradient(0.0, new Color4(1.0, 0.82, 0.34, 0.86));
    fire.addColorGradient(0.36, new Color4(0.92, 0.28, 0.03, 0.74));
    fire.addColorGradient(1.0, new Color4(0.14, 0.04, 0.01, 0.0));
    fire.minSize = 0.62 * scale;
    fire.maxSize = 1.42 * scale;
    fire.minScaleX = 0.56;
    fire.maxScaleX = 0.88;
    fire.minScaleY = 1.25;
    fire.maxScaleY = 1.85;
    fire.minLifeTime = 0.32;
    fire.maxLifeTime = 0.64;
    fire.emitRate = 13;
    fire.minEmitPower = 1.6;
    fire.maxEmitPower = 3.2;
    fire.minAngularSpeed = -1.6;
    fire.maxAngularSpeed = 1.6;
    fire.direction1 = new Vector3(0.25, 1.6, -0.25);
    fire.direction2 = new Vector3(1.15, 3.0, 0.45);
    fire.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    fire.preWarmCycles = 12;
    fire.preWarmStepOffset = 2;
    fire.renderingGroupId = 1;
    fire.start();

    return {
      smoke: ps,
      fire,
      dispose: () => {
        ps.stop();
        ps.dispose(false);
        fire.stop();
        fire.dispose(false);
      },
    };
  }

  private getMaterialRGB(kind: DebrisMaterialKind): [number, number, number] {
    const jitter = (Math.random() - 0.5) * 0.09;
    switch (kind) {
      case 'brick':
        return [
          Math.max(0.15, Math.min(0.82, 0.46 + jitter)),
          Math.max(0.10, Math.min(0.45, 0.21 + jitter * 0.6)),
          Math.max(0.08, Math.min(0.38, 0.16 + jitter * 0.5)),
        ];
      case 'sandbag':
        return [
          Math.max(0.25, Math.min(0.76, 0.54 + jitter)),
          Math.max(0.22, Math.min(0.68, 0.47 + jitter)),
          Math.max(0.16, Math.min(0.54, 0.35 + jitter)),
        ];
      case 'concrete':
        return [
          Math.max(0.22, Math.min(0.70, 0.46 + jitter)),
          Math.max(0.22, Math.min(0.68, 0.45 + jitter)),
          Math.max(0.20, Math.min(0.65, 0.42 + jitter)),
        ];
      case 'wood':
        return [
          Math.max(0.18, Math.min(0.64, 0.42 + jitter)),
          Math.max(0.12, Math.min(0.48, 0.29 + jitter * 0.8)),
          Math.max(0.07, Math.min(0.32, 0.17 + jitter * 0.6)),
        ];
      case 'metal':
        return [
          Math.max(0.07, Math.min(0.30, 0.16 + jitter * 0.5)),
          Math.max(0.07, Math.min(0.30, 0.16 + jitter * 0.5)),
          Math.max(0.08, Math.min(0.32, 0.18 + jitter * 0.5)),
        ];
      case 'dirt':
      default:
        return [
          Math.max(0.09, Math.min(0.36, 0.22 + jitter * 0.7)),
          Math.max(0.08, Math.min(0.32, 0.18 + jitter * 0.6)),
          Math.max(0.06, Math.min(0.24, 0.13 + jitter * 0.5)),
        ];
    }
  }

  /**
   * Launches directional, material-colored, non-uniform 3D rigid-body destruction chunks
   * (masonry slabs, bricks, splintered timber planks, sandbag clods, jagged steel shrapnel)
   * with realistic parabolic arcs, tumbling spin, multi-bounce ground physics, and impact dust puffs!
   */
  public spawnDirectionalDebrisBurst(
    pos: Vector3,
    dir: Vector3 | null,
    count: number,
    kind: DebrisMaterialKind,
    speed: number,
    sizeScale = 1.0,
    spawnSpread = 0.65,
    smoking = false
  ): void {
    for (let i = 0; i < count; i++) {
      const slot = this.debrisPool[this.debrisCursor % this.debrisPool.length];
      this.debrisCursor++;

      slot.pos.set(
        pos.x + (Math.random() - 0.5) * spawnSpread,
        pos.y + 0.18 + Math.random() * 0.55,
        pos.z + (Math.random() - 0.5) * spawnSpread
      );

      // Material-authentic compact 3D masonry/brick/plank/shrapnel proportions (ZERO oversized sky kites!)
      const base = Math.min(1.25, sizeScale) * (0.52 + Math.random() * 0.56);
      if (kind === 'wood') {
        slot.sx = base * (1.75 + Math.random() * 0.95);
        slot.sy = base * (0.28 + Math.random() * 0.16);
        slot.sz = base * (0.45 + Math.random() * 0.28);
      } else if (kind === 'concrete' || kind === 'brick') {
        slot.sx = base * (0.88 + Math.random() * 0.58);
        slot.sy = base * (0.58 + Math.random() * 0.42);
        slot.sz = base * (0.75 + Math.random() * 0.52);
      } else if (kind === 'metal') {
        slot.sx = base * (1.15 + Math.random() * 0.55);
        slot.sy = base * (0.24 + Math.random() * 0.16);
        slot.sz = base * (0.82 + Math.random() * 0.45);
      } else {
        slot.sx = base * (0.78 + Math.random() * 0.48);
        slot.sy = base * (0.62 + Math.random() * 0.38);
        slot.sz = base * (0.75 + Math.random() * 0.46);
      }

      const [r, g, b] = this.getMaterialRGB(kind);
      slot.r = r;
      slot.g = g;
      slot.b = b;

      slot.rot.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);

      const angle = Math.random() * Math.PI * 2;
      const horiz = speed * (0.28 + Math.random() * 0.65);
      let vx = Math.cos(angle) * horiz;
      let vz = Math.sin(angle) * horiz;
      let vy = Math.min(smoking ? 13.5 : 7.6, speed * (0.28 + Math.random() * 0.42));

      if (dir) {
        const push = speed * (0.42 + Math.random() * 0.48);
        vx = vx * 0.55 + dir.x * push;
        vz = vz * 0.55 + dir.z * push;
        vy = Math.max(1.8, Math.min(9.2, vy + Math.max(0, dir.y) * push * 0.35));
      }

      slot.vel.set(vx, vy, vz);
      slot.rotVel.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      slot.bounces = 0;
      slot.age = 0;
      slot.maxAge = 2.4 + Math.random() * 1.8;
      slot.smoking = smoking && i % 2 === 0;
      slot.smokeTimer = 0.03 + Math.random() * 0.04;
      slot.active = true;
    }
  }

  /**
   * Lays down grounded, irregular persistent rubble mounds at the footprint of destroyed walls, barriers, crates, or Comm Tower!
   * Uses the single thin-instanced `rubbleMaster` (0–1 draw call across the entire map!).
   */
  public spawnRubblePile(
    pos: Vector3,
    radius: number,
    kind: DebrisMaterialKind,
    getTerrainHeight: (x: number, z: number) => number,
    chunks = 3
  ): void {
    const clampedChunks = Math.max(1, Math.min(5, chunks));
    for (let i = 0; i < clampedChunks; i++) {
      const slot = this.rubblePool[this.rubbleCursor % this.rubblePool.length];
      this.rubbleCursor++;

      const ang = (i / clampedChunks) * Math.PI * 2 + Math.random() * 0.8;
      const dist = i === 0 ? radius * 0.12 : radius * (0.25 + Math.random() * 0.45);
      const rx = pos.x + Math.cos(ang) * dist;
      const rz = pos.z + Math.sin(ang) * dist;
      const ry = getTerrainHeight(rx, rz);

      const scale = Math.max(0.45, Math.min(1.65, radius * (0.28 + Math.random() * 0.22)));
      slot.pos.set(rx, ry + 0.08 * scale, rz);
      slot.rotY = Math.random() * Math.PI * 2;
      slot.rotX = (Math.random() - 0.5) * 0.65;
      slot.rotZ = (Math.random() - 0.5) * 0.65;
      slot.sx = scale * (0.85 + Math.random() * 0.55);
      slot.sy = scale * (0.65 + Math.random() * 0.50);
      slot.sz = scale * (0.75 + Math.random() * 0.55);

      const [r, g, b] = this.getMaterialRGB(kind);
      // Darken grounded collapsed rubble chunks into charred concrete/soot debris
      slot.r = r * 0.54;
      slot.g = g * 0.53;
      slot.b = b * 0.51;
      slot.active = true;
    }
    this.rubbleDirty = true;
  }

  public update(dt: number, getTerrainHeight: (x: number, z: number) => number): void {
    this.lastGroundQuery = getTerrainHeight;

    // 0. Tick 0-draw-call volumetric burning wreck smoke emitters (distance-culled >420m, smoothly fades when stopped!)
    if (this.wreckEmitters.length > 0) {
      const camPos = this.scene.activeCamera?.globalPosition;
      for (let i = this.wreckEmitters.length - 1; i >= 0; i--) {
        const w = this.wreckEmitters[i];
        if (!w.active) {
          this.wreckEmitters[i] = this.wreckEmitters[this.wreckEmitters.length - 1];
          this.wreckEmitters.pop();
          continue;
        }
        w.timer -= dt;
        if (w.timer <= 0) {
          w.timer = 0.34 + Math.random() * 0.16;
          if (camPos) {
            const dx = w.x - camPos.x;
            const dy = w.y - camPos.y;
            const dz = w.z - camPos.z;
            if (dx * dx + dy * dy + dz * dz > 420 * 420) continue;
          }
          const gY = getTerrainHeight(w.x, w.z);
          this.volumetric.emitWreckSmokePuff(w.x, w.y, w.z, w.scale, gY);
        }
      }
    }

    this.volumetric.update(dt, getTerrainHeight);

    // 1. Pooled explosion PointLights with turbulent combustion flicker
    for (let i = 0; i < this.lightPool.length; i++) {
      const f = this.lightPool[i];
      if (!f.active) continue;
      f.age += dt;
      if (f.age >= f.maxAge) {
        f.active = false;
        f.light.intensity = 0;
      } else {
        const t = 1 - f.age / f.maxAge;
        const flicker = 0.84 + 0.16 * Math.sin(f.age * 52 + i * 2.1);
        f.light.intensity = f.initialIntensity * t * t * flicker;
      }
    }

    // 2. Pooled water surface shockwave rings
    for (let i = 0; i < this.shockPool.length; i++) {
      const sw = this.shockPool[i];
      if (!sw.active) continue;
      sw.age += dt;
      if (sw.age >= sw.maxAge) {
        sw.active = false;
        sw.ring.setEnabled(false);
        continue;
      }
      const p = sw.age / sw.maxAge;
      const r = Math.max(0.5, sw.maxRadius * Math.pow(p, 0.42));
      if (sw.isWater) {
        const ringAlpha = Math.pow(1 - p, 1.75) * 0.40;
        sw.ring.scaling.set(r, 1.0, r);
        sw.ringMat.alpha = ringAlpha;
      }
    }

    // 3. Timed Multi-Stage Detonation Sequencer (embers, dust scour & volumetric ammo-rack cook-offs!)
    for (let i = 0; i < this.blastSeqs.length; i++) {
      const seq = this.blastSeqs[i];
      if (!seq.active) continue;
      seq.age += dt;
      const s = seq.scale;

      if ((seq.stageMask & 1) === 0 && seq.age >= 0.11) {
        seq.stageMask |= 1;
        if (seq.isWater) {
          this.tmpSeqPos.set(seq.x, seq.y + 0.2, seq.z);
          this.spawnWaterSplash(this.tmpSeqPos, Math.min(3.2, s * 0.85));
        } else if (seq.isMega) {
          this.emitBurstAt(this.megaShockDustPS, seq.x, seq.y + 0.5, seq.z, 14, 7.2, 1.8, 7.2);
          this.emitBurstAt(this.expEmbersPS, seq.x, seq.y + 3.6, seq.z, 38, 5.6, 4.8, 5.6);
        } else {
          this.emitBurstAt(this.expDustPS, seq.x, seq.y + 0.35, seq.z, Math.round(5 * s), 2.2, 0.7, 2.2);
        }
      }

      if ((seq.stageMask & 2) === 0 && seq.age >= 0.28) {
        seq.stageMask |= 2;
        if (!seq.isWater) {
          this.emitBurstAt(
            this.expEmbersPS,
            seq.x,
            seq.y + (seq.isMega ? 7.5 : 2.0),
            seq.z,
            seq.isMega ? 42 : Math.round(8 * s),
            seq.isMega ? 6.8 : 1.8,
            seq.isMega ? 5.6 : 1.6,
            seq.isMega ? 6.8 : 1.8
          );
        }
      }

      // Stage 3 (Vehicle / Mega Deaths): 4 staggered secondary fuel-tank & ammo-rack cook-off eruptions over 0.5s..5.2s!
      if (seq.isMega && !seq.isWater) {
        for (let k = 0; k < 4; k++) {
          const bit = 4 << k;
          if ((seq.stageMask & bit) === 0 && seq.age >= seq.cookOffTimes[k]) {
            seq.stageMask |= bit;
            this.volumetric.pulseCookoffNear(seq.x, seq.z, seq.y);
            const ox = (Math.random() - 0.5) * 6.8;
            const oz = (Math.random() - 0.5) * 6.8;
            const cx = seq.x + ox;
            const cy = seq.y + 1.0 + k * 0.65;
            const cz = seq.z + oz;
            this.emitBurstAt(this.levoSparksPS, cx, cy + 0.8, cz, 38, 1.4, 2.4, 1.4);
            this.emitBurstAt(this.expEmbersPS, cx, cy + 1.4, cz, 30, 2.4, 3.0, 2.4);
            this.tmpSeqPos.set(cx, cy, cz);
            this.spawnDirectionalDebrisBurst(this.tmpSeqPos, null, 7, 'metal', 26 + Math.random() * 14, 1.1, 0.9, true);
          }
        }
      }

      if (seq.age >= (seq.isMega ? 5.4 : 0.45)) {
        seq.active = false;
      }
    }

    let activeCount = 0;
    for (let i = 0; i < this.debrisPool.length; i++) {
      const d = this.debrisPool[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.maxAge) {
        d.active = false;
        continue;
      }

      d.vel.y -= 25.5 * dt;
      d.pos.x += d.vel.x * dt;
      d.pos.y += d.vel.y * dt;
      d.pos.z += d.vel.z * dt;
      d.rot.x += d.rotVel.x * dt;
      d.rot.y += d.rotVel.y * dt;
      d.rot.z += d.rotVel.z * dt;

      // Trailing smoke & ember wisps along arcing hot shrapnel chunks while airborne!
      if (d.smoking && d.bounces === 0 && d.age < 1.35) {
        d.smokeTimer -= dt;
        if (d.smokeTimer <= 0) {
          d.smokeTimer = 0.065;
          (this.rocketTrailPS.emitter as Vector3).copyFrom(d.pos);
          this.rocketTrailPS.direction1.set(-0.5, 0.2, -0.5);
          this.rocketTrailPS.direction2.set(0.5, 1.0, 0.5);
          this.emitCapped(this.rocketTrailPS, 1);
        }
      }

      const halfH = Math.max(0.05, d.sy * 0.085);
      const floor = getTerrainHeight(d.pos.x, d.pos.z) + halfH;
      if (d.pos.y < floor) {
        d.pos.y = floor;
        if (d.vel.y < -4.8 && d.bounces === 0) {
          // Ground dust puff when a heavy destroyed slab slams into the earth!
          (this.impactDirtPS.emitter as Vector3).set(d.pos.x, floor + 0.05, d.pos.z);
          this.emitCapped(this.impactDirtPS, 2);
        }
        d.bounces++;
        if (Math.abs(d.vel.y) > 1.35) {
          d.vel.y = -d.vel.y * 0.34;
          d.vel.x *= 0.62;
          d.vel.z *= 0.62;
          d.rotVel.x = d.rotVel.x * 0.55 + (Math.random() - 0.5) * 4.5;
          d.rotVel.y = d.rotVel.y * 0.55 + (Math.random() - 0.5) * 4.5;
          d.rotVel.z = d.rotVel.z * 0.55 + (Math.random() - 0.5) * 4.5;
        } else {
          d.vel.y = 0;
          d.vel.x *= Math.pow(0.06, dt);
          d.vel.z *= Math.pow(0.06, dt);
          d.rotVel.scaleInPlace(Math.pow(0.04, dt));
        }
      }

      // Smooth fade-out shrink over final 0.45s so settled debris disappears cleanly instead of popping!
      const rem = d.maxAge - d.age;
      const fade = rem < 0.45 ? Math.max(0.02, rem / 0.45) : 1.0;

      this.tmpScale.set(d.sx * fade, d.sy * fade, d.sz * fade);
      Quaternion.FromEulerAnglesToRef(d.rot.x, d.rot.y, d.rot.z, this.tmpQuat);
      Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, d.pos, this.tmpMat);
      this.tmpMat.copyToArray(this.debrisMatrices, activeCount * 16);
      const ci = activeCount * 4;
      this.debrisColors[ci] = d.r;
      this.debrisColors[ci + 1] = d.g;
      this.debrisColors[ci + 2] = d.b;
      this.debrisColors[ci + 3] = 1.0;
      activeCount++;
    }

    if (activeCount > 0) {
      if (!this.debrisMaster.isEnabled()) this.debrisMaster.setEnabled(true);
      this.debrisMaster.thinInstanceCount = activeCount;
      this.debrisMaster.thinInstanceBufferUpdated('matrix');
      this.debrisMaster.thinInstanceBufferUpdated('color');
      this.debrisLastCount = activeCount;
    } else if (this.debrisLastCount !== 0) {
      this.debrisMaster.thinInstanceCount = 0;
      this.debrisMaster.setEnabled(false);
      this.debrisLastCount = 0;
    }

    // Upload persistent grounded rubble mounds ONLY on frames when a new structure collapses (0 per-frame overhead!)
    if (this.rubbleDirty) {
      this.rubbleDirty = false;
      let rCount = 0;
      for (let i = 0; i < this.rubblePool.length; i++) {
        const rb = this.rubblePool[i];
        if (!rb.active) continue;
        this.tmpScale.set(rb.sx, rb.sy, rb.sz);
        Quaternion.RotationYawPitchRollToRef(rb.rotY, rb.rotX, rb.rotZ, this.tmpQuat);
        Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, rb.pos, this.tmpMat);
        this.tmpMat.copyToArray(this.rubbleMatrices, rCount * 16);
        const ci = rCount * 4;
        this.rubbleColors[ci] = rb.r;
        this.rubbleColors[ci + 1] = rb.g;
        this.rubbleColors[ci + 2] = rb.b;
        this.rubbleColors[ci + 3] = 1.0;
        rCount++;
      }
      this.rubbleLastCount = rCount;
      if (rCount > 0) {
        if (!this.rubbleMaster.isEnabled()) this.rubbleMaster.setEnabled(true);
        this.rubbleMaster.thinInstanceCount = rCount;
        this.rubbleMaster.thinInstanceBufferUpdated('matrix');
        this.rubbleMaster.thinInstanceBufferUpdated('color');
      } else {
        this.rubbleMaster.thinInstanceCount = 0;
        this.rubbleMaster.setEnabled(false);
      }
    }
  }

  /** Triggers a colossal 475 kt island-annihilating thermonuclear explosion! */
  public spawnNuclearExplosion(pos: Vector3, groundY: number): void {
    this.volumetric.spawnNuclearExplosion(pos, groundY);
    this.onBlastFlash?.(pos, 9.5);
    const fl = this.lightPool[this.lightCursor % this.lightPool.length];
    this.lightCursor++;
    fl.active = true;
    fl.age = 0;
    fl.maxAge = 3.2;
    fl.initialIntensity = 18.0;
    fl.light.position.set(pos.x, Math.max(pos.y, groundY) + 32, pos.z);
    fl.light.range = 420;
    fl.light.intensity = fl.initialIntensity;
    fl.light.setEnabled(true);

    // Expanding ground Mach-stem pressure rings across the entire island!
    const sw = this.shockPool[this.shockCursor % this.shockPool.length];
    this.shockCursor++;
    sw.active = true;
    sw.age = 0;
    sw.maxAge = 1.9;
    sw.maxRadius = 210;
    sw.isWater = false;
    sw.ring.position.set(pos.x, Math.max(groundY, 0) + 1.4, pos.z);
    sw.ring.scaling.set(3.5, 1, 3.5);
    sw.ring.setEnabled(true);

    // Massive glowing ember shower + scorched debris hurling outward!
    (this.expEmbersPS.emitter as Vector3).set(pos.x, Math.max(groundY, 0) + 12, pos.z);
    this.emitCapped(this.expEmbersPS, 55);
    this.spawnDirectionalDebrisBurst(pos, null, 28, 'concrete', 42, 1.25, 14.0, true);
  }
}
