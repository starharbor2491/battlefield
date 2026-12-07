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
  Vector3,
} from '@babylonjs/core';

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

/**
 * Hyperrealistic Zero-GC Frostbite-Calibrated Battlefield VFX & Destruction Physics Pipeline:
 * - Procedural turbulent fBM cloud-billow particle texture + soft 2D Gaussian-feathered spark texture!
 * - Pre-allocated pooled ParticleSystems (impacts, explosions, mega-blasts, smoke screen, flares, Levolution fire/smoke/sparks) ->
 *   ZERO mid-combat GPU VBO churn and capped draw calls well below 165!
 * - Per-particle 3D burst-origin queue so simultaneous multi-vehicle chain detonations each erupt at their exact 3D hull position!
 * - Pre-allocated pooled PointLights (intensity=0 at rest) -> ZERO mid-combat PBR shader recompilations!
 * - Single Thin-Instanced Master Mesh for ALL 160 colored non-uniform rigid-body debris slabs/planks/bricks (1 draw call!)
 * - Single Thin-Instanced Master Mesh for up to 48 persistent grounded rubble mounds (0–1 draw call!)
 */
export class VFXSystem {
  private cloudTex: DynamicTexture;
  private sparkTex: DynamicTexture;
  private lightPool: PooledLightFlash[] = [];
  private lightCursor = 0;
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

  // Scratch transform objects (zero per-frame GC!)
  private tmpScale = new Vector3();
  private tmpQuat = new Quaternion();
  private tmpMat = new Matrix();

  // Persistent Zero-GC pooled ParticleSystems (allocated once at init, driven via manualEmitCount!)
  private impactDirtPS: ParticleSystem;
  private impactConcretePS: ParticleSystem;
  private impactMetalPS: ParticleSystem;
  private impactBloodPS: ParticleSystem;
  private expFirePS: ParticleSystem;
  private expSmokePS: ParticleSystem;
  private expDustPS: ParticleSystem;
  private megaShockDustPS: ParticleSystem;
  private megaSmokePS: ParticleSystem;
  private megaFirePS: ParticleSystem;
  private megaCorePS: ParticleSystem;
  private levoFirePS: ParticleSystem;
  private levoFlameCorePS: ParticleSystem;
  private levoSmokePS: ParticleSystem;
  private levoSparksPS: ParticleSystem;
  private smokeScreenPS: ParticleSystem;
  private flaresPS: ParticleSystem;
  private rocketTrailPS: ParticleSystem;
  private waterSplashPS: ParticleSystem;

  // Scratch vectors to avoid per-impact allocations
  private tmpDir1 = new Vector3();
  private tmpDir2 = new Vector3();

  constructor(private scene: Scene) {
    this.cloudTex = this.createTurbulentCloudTexture();
    this.sparkTex = this.createSparkStreakTexture();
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
      { radius: 0.55, radiusX: 0.92, radiusY: 0.25, radiusZ: 0.78, subdivisions: 2, flat: true },
      this.scene
    );
    this.rubbleMaster.material = this.rubbleMat;
    this.rubbleMaster.isPickable = false;
    this.rubbleMaster.receiveShadows = true;
    this.rubbleMaster.alwaysSelectAsActiveMesh = true;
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

    // Pre-allocate 2 pooled explosion PointLights held at intensity=0 (ZERO shader recompiles mid-combat!)
    for (let i = 0; i < 2; i++) {
      const light = new PointLight(`exp_pool_light_${i}`, new Vector3(0, -100, 0), this.scene);
      light.diffuse = new Color3(1.0, 0.52, 0.14);
      light.specular = new Color3(1.0, 0.65, 0.25);
      light.range = 34;
      light.intensity = 0;
      this.lightPool.push({ light, age: 0, maxAge: 0.32, initialIntensity: 0, active: false });
    }

    // Pre-allocate persistent pooled ParticleSystems (ZERO runtime GPU buffer allocation/disposal!)
    this.impactDirtPS = this.createPooledImpactPS('imp_dirt', new Color4(0.36, 0.30, 0.22, 0.78), new Color4(0.28, 0.24, 0.19, 0.52), 0.34, 0.92, ParticleSystem.BLENDMODE_STANDARD, this.cloudTex);
    this.impactConcretePS = this.createPooledImpactPS('imp_conc', new Color4(0.54, 0.52, 0.48, 0.76), new Color4(0.34, 0.32, 0.29, 0.50), 0.34, 0.90, ParticleSystem.BLENDMODE_STANDARD, this.cloudTex);
    this.impactMetalPS = this.createPooledImpactPS('imp_metal', new Color4(1.0, 0.88, 0.46, 0.90), new Color4(1.0, 0.46, 0.10, 0.72), 0.032, 0.092, ParticleSystem.BLENDMODE_ADD, this.sparkTex, true);
    this.impactBloodPS = this.createPooledImpactPS('imp_blood', new Color4(0.62, 0.05, 0.04, 0.88), new Color4(0.40, 0.03, 0.02, 0.72), 0.22, 0.46, ParticleSystem.BLENDMODE_STANDARD, this.cloudTex);

    // Render order matters in WebGL alpha blending: dust & billowing smoke FIRST (background),
    // then jagged pyroclastic fire & incandescent flame cores / sparks ON TOP (kills hollow black-center fire rings!)
    this.expDustPS = this.createPooledExplosionDustPS();
    this.expSmokePS = this.createPooledExplosionSmokePS();
    this.expFirePS = this.createPooledExplosionFirePS();
    this.megaShockDustPS = this.createPooledMegaShockDustPS();
    this.megaSmokePS = this.createPooledMegaSmokePS();
    this.megaFirePS = this.createPooledMegaFirePS();
    this.megaCorePS = this.createPooledMegaCorePS();
    this.levoSmokePS = this.createPooledLevoSmokePS();
    this.levoFirePS = this.createPooledLevoFirePS();
    this.levoFlameCorePS = this.createPooledLevoFlameCorePS();
    this.levoSparksPS = this.createPooledLevoSparksPS();
    this.smokeScreenPS = this.createPooledSmokeScreenPS();
    this.flaresPS = this.createPooledFlaresPS();
    this.rocketTrailPS = this.createPooledRocketTrailPS();
    this.waterSplashPS = this.createPooledWaterSplashPS();
  }

  /** Generates a gritty fractured concrete/brick/stone rubble albedo grain texture (ZERO untextured flat polygons!) */
  private createRubbleGrainTexture(): DynamicTexture {
    const S = 128;
    const tex = new DynamicTexture('vfx_rubble_grain', S, this.scene, false);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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

  private createPooledExplosionFirePS(): ParticleSystem {
    const fire = new ParticleSystem('exp_fire_pool', 96, this.scene);
    fire.particleTexture = this.cloudTex;
    fire.emitter = new Vector3(0, -100, 0);
    fire.minEmitBox = new Vector3(-0.95, 0.08, -0.95);
    fire.maxEmitBox = new Vector3(0.95, 1.35, 0.95);
    // Additive HDR Frostbite blackbody detonation: cohesive blazing golden-amber core -> molten crimson over dark smoke!
    fire.addColorGradient(0.0, new Color4(1.0, 0.72, 0.22, 0.96));
    fire.addColorGradient(0.24, new Color4(1.0, 0.30, 0.03, 0.82));
    fire.addColorGradient(0.58, new Color4(0.52, 0.06, 0.005, 0.38));
    fire.addColorGradient(1.0, new Color4(0.0, 0.0, 0.0, 0.0));
    fire.addSizeGradient(0.0, 1.35, 2.55);
    fire.addSizeGradient(0.45, 2.75, 4.35);
    fire.addSizeGradient(1.0, 3.45, 5.10);
    fire.minScaleX = 0.76;
    fire.maxScaleX = 1.12;
    fire.minScaleY = 1.02;
    fire.maxScaleY = 1.56;
    fire.minLifeTime = 0.28;
    fire.maxLifeTime = 0.56;
    fire.emitRate = 0;
    fire.minEmitPower = 3.6;
    fire.maxEmitPower = 9.2;
    fire.minAngularSpeed = -2.4;
    fire.maxAngularSpeed = 2.4;
    fire.direction1 = new Vector3(-0.9, 0.75, -0.9);
    fire.direction2 = new Vector3(1.1, 2.3, 0.9);
    fire.gravity = new Vector3(1.4, 3.0, 0.4);
    fire.blendMode = ParticleSystem.BLENDMODE_ADD;
    fire.start();
    return fire;
  }

  private createPooledExplosionSmokePS(): ParticleSystem {
    const smoke = new ParticleSystem('exp_smoke_pool', 110, this.scene);
    smoke.particleTexture = this.cloudTex;
    smoke.emitter = new Vector3(0, -100, 0);
    smoke.minEmitBox = new Vector3(-2.4, 0.5, -2.4);
    smoke.maxEmitBox = new Vector3(2.4, 3.2, 2.4);
    // Dense dark-charcoal billowing blast smoke visible immediately BEHIND & ABOVE the sharp fire core with strong downwind shear!
    smoke.addColorGradient(0.0, new Color4(0.11, 0.105, 0.10, 0.62));
    smoke.addColorGradient(0.14, new Color4(0.13, 0.128, 0.126, 0.78));
    smoke.addColorGradient(0.55, new Color4(0.24, 0.245, 0.255, 0.52));
    smoke.addColorGradient(1.0, new Color4(0.38, 0.40, 0.42, 0.0));
    smoke.addSizeGradient(0.0, 3.1, 5.2);
    smoke.addSizeGradient(1.0, 10.5, 16.0);
    smoke.minLifeTime = 2.4;
    smoke.maxLifeTime = 4.4;
    smoke.emitRate = 0;
    smoke.minEmitPower = 4.8;
    smoke.maxEmitPower = 12.2;
    smoke.minAngularSpeed = -1.1;
    smoke.maxAngularSpeed = 1.1;
    smoke.direction1 = new Vector3(-0.7, 1.2, -0.8);
    smoke.direction2 = new Vector3(1.9, 3.2, 1.2);
    smoke.gravity = new Vector3(2.9, 2.1, 0.8);
    smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    smoke.start();
    return smoke;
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

  /** Towering dark-charcoal mushroom smoke column visible across the entire archipelago when armor/aircraft/warships detonate! */
  private createPooledMegaSmokePS(): ParticleSystem {
    const smoke = new ParticleSystem('mega_smoke_pool', 112, this.scene);
    smoke.particleTexture = this.cloudTex;
    smoke.emitter = new Vector3(0, -100, 0);
    smoke.minEmitBox = new Vector3(-3.8, 0.8, -3.8);
    smoke.maxEmitBox = new Vector3(3.8, 5.5, 3.8);
    smoke.addColorGradient(0.0, new Color4(0.18, 0.10, 0.06, 0.78));
    smoke.addColorGradient(0.12, new Color4(0.08, 0.076, 0.074, 0.90));
    smoke.addColorGradient(0.52, new Color4(0.16, 0.165, 0.175, 0.68));
    smoke.addColorGradient(1.0, new Color4(0.34, 0.36, 0.39, 0.0));
    smoke.addSizeGradient(0.0, 7.2, 11.2);
    smoke.addSizeGradient(0.45, 15.5, 22.5);
    smoke.addSizeGradient(1.0, 22.0, 32.0);
    smoke.minLifeTime = 3.8;
    smoke.maxLifeTime = 6.6;
    smoke.emitRate = 0;
    smoke.minEmitPower = 11.5;
    smoke.maxEmitPower = 27.0;
    smoke.minAngularSpeed = -0.85;
    smoke.maxAngularSpeed = 0.85;
    smoke.direction1 = new Vector3(-0.75, 1.55, -0.75);
    smoke.direction2 = new Vector3(1.35, 3.8, 0.95);
    smoke.gravity = new Vector3(3.0, 4.4, 0.85);
    smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    smoke.start();
    return smoke;
  }

  /** Massive billowing HDR orange-gold-crimson fireball erupting on vehicle ammo-rack & fuel-tank cook-offs! */
  private createPooledMegaFirePS(): ParticleSystem {
    const fire = new ParticleSystem('mega_fire_pool', 96, this.scene);
    fire.particleTexture = this.cloudTex;
    fire.emitter = new Vector3(0, -100, 0);
    fire.minEmitBox = new Vector3(-3.2, 0.2, -3.2);
    fire.maxEmitBox = new Vector3(3.2, 4.8, 3.2);
    // Calibrated blackbody HDR gradient: rich molten orange-gold billows -> deep crimson embers without white-out wash!
    fire.addColorGradient(0.0, new Color4(1.0, 0.68, 0.16, 0.82));
    fire.addColorGradient(0.26, new Color4(1.0, 0.28, 0.02, 0.74));
    fire.addColorGradient(0.58, new Color4(0.58, 0.07, 0.006, 0.42));
    fire.addColorGradient(1.0, new Color4(0.0, 0.0, 0.0, 0.0));
    fire.addSizeGradient(0.0, 5.2, 8.4);
    fire.addSizeGradient(0.40, 9.6, 15.0);
    fire.addSizeGradient(1.0, 13.0, 19.0);
    fire.minScaleX = 0.80;
    fire.maxScaleX = 1.15;
    fire.minScaleY = 1.08;
    fire.maxScaleY = 1.65;
    fire.minLifeTime = 0.60;
    fire.maxLifeTime = 1.28;
    fire.emitRate = 0;
    fire.minEmitPower = 9.5;
    fire.maxEmitPower = 24.0;
    fire.minAngularSpeed = -1.8;
    fire.maxAngularSpeed = 1.8;
    fire.direction1 = new Vector3(-0.95, 0.85, -0.95);
    fire.direction2 = new Vector3(1.1, 2.85, 0.95);
    fire.gravity = new Vector3(1.6, 5.6, 0.45);
    fire.blendMode = ParticleSystem.BLENDMODE_ADD;
    fire.start();
    return fire;
  }

  /** Blinding white-gold initial detonation core flash for catastrophic vehicle & airstrike blasts! */
  private createPooledMegaCorePS(): ParticleSystem {
    const core = new ParticleSystem('mega_core_pool', 36, this.scene);
    core.particleTexture = this.cloudTex;
    core.emitter = new Vector3(0, -100, 0);
    core.minEmitBox = new Vector3(-1.4, 0.2, -1.4);
    core.maxEmitBox = new Vector3(1.4, 2.2, 1.4);
    core.addColorGradient(0.0, new Color4(1.0, 0.92, 0.62, 0.78));
    core.addColorGradient(0.35, new Color4(1.0, 0.46, 0.08, 0.62));
    core.addColorGradient(0.75, new Color4(0.55, 0.09, 0.008, 0.22));
    core.addColorGradient(1.0, new Color4(0.0, 0.0, 0.0, 0.0));
    core.addSizeGradient(0.0, 4.2, 6.8);
    core.addSizeGradient(0.45, 7.0, 10.4);
    core.addSizeGradient(1.0, 8.8, 12.2);
    core.minLifeTime = 0.20;
    core.maxLifeTime = 0.42;
    core.emitRate = 0;
    core.minEmitPower = 3.5;
    core.maxEmitPower = 10.0;
    core.minAngularSpeed = -1.8;
    core.maxAngularSpeed = 1.8;
    core.direction1 = new Vector3(-0.8, 0.4, -0.8);
    core.direction2 = new Vector3(0.8, 1.8, 0.8);
    core.gravity = new Vector3(0.6, 3.2, 0.2);
    core.blendMode = ParticleSystem.BLENDMODE_ADD;
    core.start();
    return core;
  }

  private createPooledLevoFirePS(): ParticleSystem {
    const fire = new ParticleSystem('levo_fire_pool', 180, this.scene);
    fire.particleTexture = this.cloudTex;
    fire.emitter = new Vector3(0, -100, 0);
    fire.minEmitBox = new Vector3(-2.1, -0.4, -2.1);
    fire.maxEmitBox = new Vector3(2.1, 1.8, 2.1);
    // Additive HDR wind-sheared structural fire streaks blazing crimson-gold through billowing mast smoke!
    fire.addColorGradient(0.0, new Color4(1.0, 0.58, 0.10, 0.90));
    fire.addColorGradient(0.24, new Color4(0.96, 0.22, 0.02, 0.74));
    fire.addColorGradient(0.56, new Color4(0.42, 0.05, 0.005, 0.32));
    fire.addColorGradient(1.0, new Color4(0.0, 0.0, 0.0, 0.0));
    fire.addSizeGradient(0.0, 0.80, 1.55);
    fire.addSizeGradient(0.45, 1.55, 2.45);
    fire.addSizeGradient(1.0, 1.95, 2.80);
    fire.minScaleX = 0.54;
    fire.maxScaleX = 0.92;
    fire.minScaleY = 1.12;
    fire.maxScaleY = 1.82;
    fire.minLifeTime = 0.26;
    fire.maxLifeTime = 0.52;
    fire.emitRate = 0;
    fire.minEmitPower = 4.2;
    fire.maxEmitPower = 11.0;
    fire.minAngularSpeed = -2.2;
    fire.maxAngularSpeed = 2.2;
    fire.direction1 = new Vector3(-0.3, 0.6, -0.8);
    fire.direction2 = new Vector3(2.4, 2.4, 1.2);
    fire.gravity = new Vector3(3.4, 2.2, 0.9);
    fire.blendMode = ParticleSystem.BLENDMODE_ADD;
    fire.start();
    return fire;
  }

  /** Compact bright incandescent core flash inside wind-sheared Levolution smoke */
  private createPooledLevoFlameCorePS(): ParticleSystem {
    const core = new ParticleSystem('levo_flame_core_pool', 96, this.scene);
    core.particleTexture = this.cloudTex;
    core.emitter = new Vector3(0, -100, 0);
    core.minEmitBox = new Vector3(-1.4, -0.2, -1.4);
    core.maxEmitBox = new Vector3(1.4, 1.2, 1.4);
    core.addColorGradient(0.0, new Color4(1.0, 0.72, 0.24, 0.42));
    core.addColorGradient(0.38, new Color4(0.86, 0.22, 0.02, 0.22));
    core.addColorGradient(0.75, new Color4(0.32, 0.04, 0.0, 0.06));
    core.addColorGradient(1.0, new Color4(0.08, 0.01, 0.0, 0.0));
    core.addSizeGradient(0.0, 0.65, 1.25);
    core.addSizeGradient(0.55, 1.25, 2.0);
    core.addSizeGradient(1.0, 1.6, 2.4);
    core.minLifeTime = 0.22;
    core.maxLifeTime = 0.44;
    core.emitRate = 0;
    core.minEmitPower = 2.8;
    core.maxEmitPower = 7.4;
    core.minAngularSpeed = -2.0;
    core.maxAngularSpeed = 2.0;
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

  private createPooledSmokeScreenPS(): ParticleSystem {
    const ps = new ParticleSystem('ir_smoke_pool', 72, this.scene);
    ps.particleTexture = this.cloudTex;
    ps.emitter = new Vector3(0, -100, 0);
    ps.minEmitBox = new Vector3(-3.5, 0, -3.5);
    ps.maxEmitBox = new Vector3(3.5, 2.2, 3.5);
    ps.color1 = new Color4(0.62, 0.65, 0.68, 0.84);
    ps.color2 = new Color4(0.46, 0.50, 0.54, 0.70);
    ps.colorDead = new Color4(0.44, 0.47, 0.50, 0);
    ps.minSize = 4.2;
    ps.maxSize = 8.4;
    ps.minLifeTime = 3.5;
    ps.maxLifeTime = 5.5;
    ps.emitRate = 0;
    ps.minEmitPower = 1.2;
    ps.maxEmitPower = 3.4;
    ps.minAngularSpeed = -0.6;
    ps.maxAngularSpeed = 0.6;
    ps.gravity = new Vector3(0.4, 0.5, 0.2);
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.start();
    return ps;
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

  public getActiveDebrisCount(): number {
    return Math.max(0, this.debrisLastCount);
  }

  public getActiveRubbleCount(): number {
    return this.rubbleLastCount;
  }

  /** Subtle lukewarm masonry glow on debris & rubble in FLIR */
  public setThermalMode(active: boolean): void {
    if (active) {
      this.debrisMat.emissiveColor.set(0.22, 0.25, 0.23);
      this.rubbleMat.emissiveColor.set(0.18, 0.21, 0.19);
    } else {
      this.debrisMat.emissiveColor.set(0, 0, 0);
      this.rubbleMat.emissiveColor.set(0, 0, 0);
    }
  }

  /**
   * Zero-GC Frostbite Multi-Stage Armored & Mega-Catastrophe Explosion:
   * Emits into persistent pooled fire, smoke, dust, spark & PointLight systems + flying dirt & shrapnel slabs.
   * For heavy ordnance & ALL vehicle death detonations (scale >= 2.0), unleashes towering multi-stage
   * Mega-Blast fireball, blazing core flash, 35m mushroom cloud & supersonic shockwave dust ring at exact 3D origin!
   */
  public spawnExplosion(pos: Vector3, scale = 1.0, isWaterSurface = false): void {
    const s = Math.max(0.65, scale);
    const isMega = s >= 2.0;

    if (isMega) {
      const megaMul = Math.min(1.45, 0.72 + (s - 2.0) * 0.24);
      if (!isWaterSurface) {
        this.emitBurstAt(this.megaShockDustPS, pos.x, pos.y + 0.55, pos.z, Math.round(18 * megaMul), 2.8, 1.4, 2.8);
      }
      this.emitBurstAt(this.megaSmokePS, pos.x, pos.y + 1.8, pos.z, Math.round((isWaterSurface ? 16 : 26) * megaMul), 3.8, 5.2, 3.8);
      this.emitBurstAt(this.megaFirePS, pos.x, pos.y + 0.8, pos.z, Math.round((isWaterSurface ? 16 : 24) * megaMul), 3.2, 4.8, 3.2);
      this.emitBurstAt(this.megaCorePS, pos.x, pos.y + 0.8, pos.z, Math.round(9 * megaMul), 1.4, 2.2, 1.4);
    } else {
      this.emitBurstAt(this.expSmokePS, pos.x, pos.y + 0.9 * s, pos.z, Math.round((isWaterSurface ? 10 : 22) * s), 2.2, 2.8, 2.2);
      this.emitBurstAt(this.expFirePS, pos.x, pos.y + 0.2, pos.z, Math.round((isWaterSurface ? 10 : 16) * s), 1.0, 1.4, 1.0);
      if (!isWaterSurface) {
        this.emitBurstAt(this.expDustPS, pos.x, pos.y + 0.35, pos.z, Math.round(12 * s), 1.2, 0.6, 1.2);
      }
    }

    if (!isWaterSurface) {
      this.emitBurstAt(this.levoSparksPS, pos.x, pos.y + 0.65, pos.z, Math.min(48, Math.round(14 * s)), 1.5, 1.8, 1.5);
    }

    // Activate pooled PointLight (ZERO shader recompile!)
    const slot = this.lightPool[this.lightCursor % this.lightPool.length];
    this.lightCursor++;
    slot.light.position.set(pos.x, pos.y + (isMega ? 4.2 : 1.8), pos.z);
    slot.light.range = Math.min(180, (isMega ? 44 : 34) * s);
    slot.initialIntensity = Math.min(24, (isMega ? 6.5 : 5.8) * s);
    slot.light.intensity = slot.initialIntensity;
    slot.age = 0;
    slot.maxAge = isMega ? 0.64 : 0.36;
    slot.active = true;

    if (!isWaterSurface) {
      const dirtCount = Math.min(24, Math.round((isMega ? 6 : 8) * s));
      const metalCount = Math.min(22, Math.round((isMega ? 5 : 4) * s));
      this.spawnDirectionalDebrisBurst(pos, null, dirtCount, 'dirt', Math.min(34, 13 * s), isMega ? 1.45 : 1.05);
      this.spawnDirectionalDebrisBurst(pos, null, metalCount, 'metal', Math.min(38, 15 * s), isMega ? 1.35 : 0.95);
    }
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
    (this.levoSmokePS.emitter as Vector3).set(pos.x, pos.y + 1.4, pos.z);
    this.emitCapped(this.levoSmokePS, Math.round(28 * scale));

    (this.levoFirePS.emitter as Vector3).copyFrom(pos);
    this.emitCapped(this.levoFirePS, Math.round(16 * scale));

    (this.levoFlameCorePS.emitter as Vector3).copyFrom(pos);
    this.emitCapped(this.levoFlameCorePS, Math.round(10 * scale));

    (this.levoSparksPS.emitter as Vector3).copyFrom(pos);
    this.emitCapped(this.levoSparksPS, Math.round(24 * scale));

    const slot = this.lightPool[this.lightCursor % this.lightPool.length];
    this.lightCursor++;
    slot.light.position.set(pos.x, pos.y + 3.0, pos.z);
    slot.light.range = 52 * scale;
    slot.initialIntensity = 8.5 * scale;
    slot.light.intensity = slot.initialIntensity;
    slot.age = 0;
    slot.maxAge = 0.45;
    slot.active = true;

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
    (this.smokeScreenPS.emitter as Vector3).set(pos.x, pos.y + 1.2, pos.z);
    this.emitCapped(this.smokeScreenPS, 44);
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
    fire.start();

    return {
      smoke: ps,
      fire,
      dispose: () => {
        ps.stop();
        ps.dispose();
        fire.stop();
        fire.dispose();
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
    spawnSpread = 0.65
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
      let vy = Math.min(7.2, speed * (0.26 + Math.random() * 0.36));

      if (dir) {
        const push = speed * (0.42 + Math.random() * 0.48);
        vx = vx * 0.55 + dir.x * push;
        vz = vz * 0.55 + dir.z * push;
        vy = Math.max(1.8, Math.min(7.6, vy + Math.max(0, dir.y) * push * 0.35));
      }

      slot.vel.set(vx, vy, vz);
      slot.rotVel.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      slot.bounces = 0;
      slot.age = 0;
      slot.maxAge = 2.4 + Math.random() * 1.8;
      slot.active = true;
    }
  }

  /** Backward-compatible debris burst helper */
  public spawnDebrisBurst(
    pos: Vector3,
    count: number,
    size: number,
    speed: number,
    kind: DebrisMaterialKind = 'concrete'
  ): void {
    const scaleFactor = Math.min(1.6, Math.max(0.55, size / 0.20));
    this.spawnDirectionalDebrisBurst(pos, null, count, kind, speed, scaleFactor);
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

      const scale = Math.max(0.55, Math.min(2.4, radius * (0.42 + Math.random() * 0.28)));
      slot.pos.set(rx, ry + 0.04 * scale, rz);
      slot.rotY = Math.random() * Math.PI * 2;
      slot.rotX = (Math.random() - 0.5) * 0.24;
      slot.rotZ = (Math.random() - 0.5) * 0.24;
      slot.sx = scale * (0.95 + Math.random() * 0.45);
      slot.sy = scale * (0.55 + Math.random() * 0.35);
      slot.sz = scale * (0.85 + Math.random() * 0.45);

      const [r, g, b] = this.getMaterialRGB(kind);
      // Slightly darken grounded collapsed rubble for scorched/dusty realism
      slot.r = r * 0.78;
      slot.g = g * 0.78;
      slot.b = b * 0.78;
      slot.active = true;
    }
    this.rubbleDirty = true;
  }

  public update(dt: number, getTerrainHeight: (x: number, z: number) => number): void {
    for (let i = 0; i < this.lightPool.length; i++) {
      const f = this.lightPool[i];
      if (!f.active) continue;
      f.age += dt;
      if (f.age >= f.maxAge) {
        f.active = false;
        f.light.intensity = 0;
      } else {
        const t = 1 - f.age / f.maxAge;
        f.light.intensity = f.initialIntensity * t * t;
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
}
