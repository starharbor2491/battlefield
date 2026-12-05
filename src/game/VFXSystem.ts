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

interface PooledDebris {
  pos: Vector3;
  rot: Vector3;
  scale: number;
  vel: Vector3;
  rotVel: Vector3;
  age: number;
  maxAge: number;
  active: boolean;
}

const DEBRIS_POOL_SIZE = 48;

/**
 * Hyperrealistic Zero-GC Frostbite-Calibrated Battlefield VFX Pipeline:
 * - Procedural turbulent fBM cloud-billow particle texture + sharp directional spark-streak texture!
 * - Pre-allocated pooled ParticleSystems (impacts, explosions, smoke screen, flares, Levolution fire/smoke/sparks) ->
 *   ZERO mid-combat GPU VBO churn and capped Levolution draw calls well below 155!
 * - Pre-allocated pooled PointLights (intensity=0 at rest) -> ZERO mid-combat PBR shader recompilations!
 * - Single Thin-Instanced Master Mesh for ALL 48 charred rubble shards (1 draw call instead of 48!)
 */
export class VFXSystem {
  private cloudTex: DynamicTexture;
  private sparkTex: DynamicTexture;
  private lightPool: PooledLightFlash[] = [];
  private lightCursor = 0;

  // Single Thin-Instanced charred rubble pool (slashes up to 47 draw calls in combat & Levolution!)
  private debrisMaster: Mesh;
  private debrisMatrices = new Float32Array(DEBRIS_POOL_SIZE * 16);
  private debrisPool: PooledDebris[] = [];
  private debrisCursor = 0;
  private debrisLastCount = -1;
  private debrisMat: PBRMaterial;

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
  private levoFirePS: ParticleSystem;
  private levoFlameCorePS: ParticleSystem;
  private levoSmokePS: ParticleSystem;
  private levoSparksPS: ParticleSystem;
  private smokeScreenPS: ParticleSystem;
  private flaresPS: ParticleSystem;

  // Scratch vectors to avoid per-impact allocations
  private tmpDir1 = new Vector3();
  private tmpDir2 = new Vector3();

  constructor(private scene: Scene) {
    this.cloudTex = this.createTurbulentCloudTexture();
    this.sparkTex = this.createSparkStreakTexture();

    // Dark charred PBR concrete/steel rubble (properly calibrated for golden-hour PBR sun!)
    this.debrisMat = new PBRMaterial('debris_char_pbr', this.scene);
    this.debrisMat.albedoColor = new Color3(0.085, 0.080, 0.075);
    this.debrisMat.metallic = 0.14;
    this.debrisMat.roughness = 0.95;
    this.debrisMat.specularIntensity = 0.14;
    this.debrisMat.environmentIntensity = 0.42;

    // Single Thin-Instanced Master Mesh for all 48 charred debris shards (1 WebGL draw call total!)
    this.debrisMaster = MeshBuilder.CreatePolyhedron(
      'debris_thin_master',
      { type: 1, size: 0.065, sizeX: 0.08, sizeY: 0.045, sizeZ: 0.07 },
      this.scene
    );
    this.debrisMaster.material = this.debrisMat;
    this.debrisMaster.isPickable = false;
    this.debrisMaster.alwaysSelectAsActiveMesh = true;
    this.debrisMaster.thinInstanceSetBuffer('matrix', this.debrisMatrices, 16, false);
    this.debrisMaster.thinInstanceCount = 0;
    this.debrisMaster.setEnabled(false);

    for (let i = 0; i < DEBRIS_POOL_SIZE; i++) {
      this.debrisPool.push({
        pos: Vector3.Zero(),
        rot: Vector3.Zero(),
        scale: 1,
        vel: Vector3.Zero(),
        rotVel: Vector3.Zero(),
        age: 0,
        maxAge: 1,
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
    this.impactMetalPS = this.createPooledImpactPS('imp_metal', new Color4(1.0, 0.84, 0.36, 0.92), new Color4(1.0, 0.44, 0.08, 0.80), 0.12, 0.36, ParticleSystem.BLENDMODE_ADD, this.sparkTex, true);
    this.impactBloodPS = this.createPooledImpactPS('imp_blood', new Color4(0.62, 0.05, 0.04, 0.88), new Color4(0.40, 0.03, 0.02, 0.72), 0.22, 0.46, ParticleSystem.BLENDMODE_STANDARD, this.cloudTex);

    // Render order matters in WebGL alpha blending: dust & billowing smoke FIRST (background),
    // then jagged pyroclastic fire & incandescent flame cores / sparks ON TOP (kills hollow black-center fire rings!)
    this.expDustPS = this.createPooledExplosionDustPS();
    this.expSmokePS = this.createPooledExplosionSmokePS();
    this.expFirePS = this.createPooledExplosionFirePS();
    this.levoSmokePS = this.createPooledLevoSmokePS();
    this.levoFirePS = this.createPooledLevoFirePS();
    this.levoFlameCorePS = this.createPooledLevoFlameCorePS();
    this.levoSparksPS = this.createPooledLevoSparksPS();
    this.smokeScreenPS = this.createPooledSmokeScreenPS();
    this.flaresPS = this.createPooledFlaresPS();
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

  /** Generates a razor-sharp elongated incandescent metallic spark streak texture (ZERO round bubble dots!) */
  private createSparkStreakTexture(): DynamicTexture {
    const tex = new DynamicTexture('vfx_spark_streak', { width: 32, height: 128 }, this.scene, false);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 32, 128);
    const grad = ctx.createLinearGradient(16, 4, 16, 124);
    grad.addColorStop(0.0, 'rgba(255, 255, 235, 0.0)');
    grad.addColorStop(0.22, 'rgba(255, 248, 210, 1.0)');
    grad.addColorStop(0.55, 'rgba(255, 185, 65, 0.85)');
    grad.addColorStop(1.0, 'rgba(255, 80, 10, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(16, 64, 5.5, 58, 0, 0, Math.PI * 2);
    ctx.fill();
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
      ps.minScaleX = 0.25;
      ps.maxScaleX = 0.45;
      ps.minScaleY = 1.6;
      ps.maxScaleY = 3.2;
      ps.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
    }
    ps.minLifeTime = 0.16;
    ps.maxLifeTime = 0.38;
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
    const fire = new ParticleSystem('exp_fire_pool', 120, this.scene);
    fire.particleTexture = this.cloudTex;
    fire.emitter = new Vector3(0, -100, 0);
    fire.minEmitBox = new Vector3(-0.55, 0.05, -0.55);
    fire.maxEmitBox = new Vector3(0.55, 0.72, 0.55);
    // Additive HDR Frostbite blackbody detonation: cohesive blazing golden-amber core -> molten crimson over dark smoke!
    fire.addColorGradient(0.0, new Color4(1.0, 0.60, 0.12, 0.92));
    fire.addColorGradient(0.24, new Color4(0.98, 0.24, 0.02, 0.76));
    fire.addColorGradient(0.58, new Color4(0.46, 0.05, 0.004, 0.34));
    fire.addColorGradient(1.0, new Color4(0.0, 0.0, 0.0, 0.0));
    fire.addSizeGradient(0.0, 0.85, 1.60);
    fire.addSizeGradient(0.45, 1.60, 2.55);
    fire.addSizeGradient(1.0, 2.00, 2.85);
    fire.minScaleX = 0.72;
    fire.maxScaleX = 1.05;
    fire.minScaleY = 0.98;
    fire.maxScaleY = 1.48;
    fire.minLifeTime = 0.22;
    fire.maxLifeTime = 0.44;
    fire.emitRate = 0;
    fire.minEmitPower = 2.0;
    fire.maxEmitPower = 5.2;
    fire.minAngularSpeed = -2.4;
    fire.maxAngularSpeed = 2.4;
    fire.direction1 = new Vector3(-0.75, 0.75, -0.75);
    fire.direction2 = new Vector3(0.95, 2.1, 0.75);
    fire.gravity = new Vector3(1.2, 2.4, 0.35);
    fire.blendMode = ParticleSystem.BLENDMODE_ADD;
    fire.start();
    return fire;
  }

  private createPooledExplosionSmokePS(): ParticleSystem {
    const smoke = new ParticleSystem('exp_smoke_pool', 160, this.scene);
    smoke.particleTexture = this.cloudTex;
    smoke.emitter = new Vector3(0, -100, 0);
    smoke.minEmitBox = new Vector3(-1.7, 0.4, -1.7);
    smoke.maxEmitBox = new Vector3(1.7, 2.2, 1.7);
    // Dense dark-charcoal billowing blast smoke visible immediately BEHIND & ABOVE the sharp fire core with strong downwind shear!
    smoke.addColorGradient(0.0, new Color4(0.11, 0.105, 0.10, 0.56));
    smoke.addColorGradient(0.14, new Color4(0.13, 0.128, 0.126, 0.72));
    smoke.addColorGradient(0.55, new Color4(0.24, 0.245, 0.255, 0.48));
    smoke.addColorGradient(1.0, new Color4(0.38, 0.40, 0.42, 0.0));
    smoke.addSizeGradient(0.0, 2.2, 3.8);
    smoke.addSizeGradient(1.0, 7.6, 11.6);
    smoke.minLifeTime = 2.0;
    smoke.maxLifeTime = 3.8;
    smoke.emitRate = 0;
    smoke.minEmitPower = 3.4;
    smoke.maxEmitPower = 8.6;
    smoke.minAngularSpeed = -1.1;
    smoke.maxAngularSpeed = 1.1;
    smoke.direction1 = new Vector3(-0.6, 1.2, -0.7);
    smoke.direction2 = new Vector3(1.8, 2.9, 1.1);
    smoke.gravity = new Vector3(2.8, 1.7, 0.8);
    smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    smoke.start();
    return smoke;
  }

  private createPooledExplosionDustPS(): ParticleSystem {
    const dust = new ParticleSystem('exp_dust_pool', 80, this.scene);
    dust.particleTexture = this.cloudTex;
    dust.emitter = new Vector3(0, -100, 0);
    dust.color1 = new Color4(0.32, 0.28, 0.22, 0.48);
    dust.color2 = new Color4(0.24, 0.22, 0.18, 0.36);
    dust.colorDead = new Color4(0.22, 0.21, 0.19, 0.0);
    dust.minSize = 1.8;
    dust.maxSize = 4.2;
    dust.minLifeTime = 0.45;
    dust.maxLifeTime = 0.95;
    dust.emitRate = 0;
    dust.minEmitPower = 8;
    dust.maxEmitPower = 14;
    dust.minAngularSpeed = -1.2;
    dust.maxAngularSpeed = 1.2;
    dust.direction1 = new Vector3(-1, 0.05, -1);
    dust.direction2 = new Vector3(1, 0.25, 1);
    dust.gravity = new Vector3(0, -2.5, 0);
    dust.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    dust.start();
    return dust;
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
    const sparks = new ParticleSystem('levo_sparks_pool', 220, this.scene);
    sparks.particleTexture = this.sparkTex;
    sparks.emitter = new Vector3(0, -100, 0);
    sparks.color1 = new Color4(1.0, 0.84, 0.36, 0.95);
    sparks.color2 = new Color4(1.0, 0.42, 0.06, 0.88);
    sparks.colorDead = new Color4(0.55, 0.10, 0.02, 0.0);
    // Crisp realistic metallic ember streaks (0.10-0.40m, ZERO 3.9m spiky sea-urchin straws!)
    sparks.minSize = 0.08;
    sparks.maxSize = 0.17;
    sparks.minScaleX = 0.16;
    sparks.maxScaleX = 0.26;
    sparks.minScaleY = 1.3;
    sparks.maxScaleY = 2.4;
    sparks.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
    sparks.minLifeTime = 0.32;
    sparks.maxLifeTime = 0.78;
    sparks.emitRate = 0;
    sparks.minEmitPower = 8.5;
    sparks.maxEmitPower = 19;
    sparks.direction1 = new Vector3(-1, -0.05, -1);
    sparks.direction2 = new Vector3(1, 1.6, 1);
    sparks.gravity = new Vector3(0, -20, 0);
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

  /** Clears all currently flying debris shards (used on respawn/camera cuts so shards never photobomb 1P optics!) */
  public clearActiveDebris(): void {
    for (let i = 0; i < this.debrisPool.length; i++) {
      this.debrisPool[i].active = false;
    }
    this.debrisMaster.thinInstanceCount = 0;
    this.debrisMaster.setEnabled(false);
    this.debrisLastCount = 0;
  }

  /** Subtle lukewarm masonry glow on debris shards in FLIR (avoids both pitch-black cutouts and glaring white origami polygons!) */
  public setThermalMode(active: boolean): void {
    if (active) {
      this.debrisMat.emissiveColor.set(0.22, 0.25, 0.23);
    } else {
      this.debrisMat.emissiveColor.set(0, 0, 0);
    }
  }

  /**
   * Zero-GC Frostbite Multi-Stage Armored Explosion:
   * Emits into persistent pooled fire, smoke, dust, spark & PointLight systems!
   */
  public spawnExplosion(pos: Vector3, scale = 1.0): void {
    (this.expSmokePS.emitter as Vector3).set(pos.x, pos.y + 0.85 * scale, pos.z);
    this.expSmokePS.manualEmitCount += Math.round(28 * scale);

    (this.expFirePS.emitter as Vector3).copyFrom(pos);
    this.expFirePS.manualEmitCount += Math.round(18 * scale);

    (this.expDustPS.emitter as Vector3).set(pos.x, pos.y + 0.35, pos.z);
    this.expDustPS.manualEmitCount += Math.round(12 * scale);

    (this.levoSparksPS.emitter as Vector3).set(pos.x, pos.y + 0.5, pos.z);
    this.levoSparksPS.manualEmitCount += Math.round(16 * scale);

    // Activate pooled PointLight (ZERO shader recompile!)
    const slot = this.lightPool[this.lightCursor % this.lightPool.length];
    this.lightCursor++;
    slot.light.position.set(pos.x, pos.y + 1.8, pos.z);
    slot.light.range = 32 * scale;
    slot.initialIntensity = 5.5 * scale;
    slot.light.intensity = slot.initialIntensity;
    slot.age = 0;
    slot.maxAge = 0.32;
    slot.active = true;

    this.spawnDebrisBurst(pos, Math.min(8, Math.round(5 * scale)), Math.min(0.18, 0.12 * scale), 10 * scale);
  }

  /** Continuous high-intensity pyroclastic flame, charcoal smoke & shearing spark pulse during Levolution collapse! */
  public spawnLevolutionFirePulse(pos: Vector3, scale = 1.0): void {
    (this.levoSmokePS.emitter as Vector3).set(pos.x, pos.y + 0.8, pos.z);
    this.levoSmokePS.manualEmitCount += Math.round(11 * scale);

    (this.levoFirePS.emitter as Vector3).copyFrom(pos);
    this.levoFirePS.manualEmitCount += Math.round(6 * scale);

    (this.levoFlameCorePS.emitter as Vector3).copyFrom(pos);
    this.levoFlameCorePS.manualEmitCount += Math.round(4 * scale);

    (this.levoSparksPS.emitter as Vector3).copyFrom(pos);
    this.levoSparksPS.manualEmitCount += Math.round(16 * scale);
  }

  /** Catastrophic pooled Levolution detonation with blazing flame core, stretched ember streaks & billowing smoke! */
  public spawnLevolutionCatastrophe(pos: Vector3, scale = 1.0): void {
    (this.levoSmokePS.emitter as Vector3).set(pos.x, pos.y + 1.4, pos.z);
    this.levoSmokePS.manualEmitCount += Math.round(30 * scale);

    (this.levoFirePS.emitter as Vector3).copyFrom(pos);
    this.levoFirePS.manualEmitCount += Math.round(16 * scale);

    (this.levoFlameCorePS.emitter as Vector3).copyFrom(pos);
    this.levoFlameCorePS.manualEmitCount += Math.round(10 * scale);

    (this.levoSparksPS.emitter as Vector3).copyFrom(pos);
    this.levoSparksPS.manualEmitCount += Math.round(34 * scale);

    const slot = this.lightPool[this.lightCursor % this.lightPool.length];
    this.lightCursor++;
    slot.light.position.set(pos.x, pos.y + 3.0, pos.z);
    slot.light.range = 52 * scale;
    slot.initialIntensity = 8.5 * scale;
    slot.light.intensity = slot.initialIntensity;
    slot.age = 0;
    slot.maxAge = 0.45;
    slot.active = true;

    this.spawnDebrisBurst(pos, 8, 0.16, 12 * scale);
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
    ps.manualEmitCount += kind === 'metal' ? 8 : 6;
  }

  public spawnSmokeScreen(pos: Vector3): void {
    (this.smokeScreenPS.emitter as Vector3).set(pos.x, pos.y + 1.2, pos.z);
    this.smokeScreenPS.manualEmitCount += 44;
  }

  public spawnFlares(pos: Vector3): void {
    (this.flaresPS.emitter as Vector3).copyFrom(pos);
    this.flaresPS.manualEmitCount += 34;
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

  public spawnDebrisBurst(pos: Vector3, count: number, size: number, speed: number): void {
    const scaleFactor = Math.min(1.0, Math.max(0.55, size / 0.14));
    for (let i = 0; i < count; i++) {
      const slot = this.debrisPool[this.debrisCursor % this.debrisPool.length];
      this.debrisCursor++;

      slot.pos.set(pos.x, pos.y + 0.25 + Math.random() * 0.45, pos.z);
      slot.scale = scaleFactor * (0.60 + Math.random() * 0.45);
      slot.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);

      const angle = Math.random() * Math.PI * 2;
      const horiz = speed * (0.30 + Math.random() * 0.65);
      // Low parabolic arc with strong gravity so shards never float unnaturally high around trees!
      slot.vel.set(Math.cos(angle) * horiz, Math.min(9.5, speed * (0.32 + Math.random() * 0.42)), Math.sin(angle) * horiz);
      slot.rotVel.set((Math.random() - 0.5) * 11, (Math.random() - 0.5) * 11, (Math.random() - 0.5) * 11);
      slot.age = 0;
      slot.maxAge = 1.4 + Math.random() * 0.7;
      slot.active = true;
    }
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
      d.vel.y -= 28 * dt;
      d.pos.x += d.vel.x * dt;
      d.pos.y += d.vel.y * dt;
      d.pos.z += d.vel.z * dt;
      d.rot.x += d.rotVel.x * dt;
      d.rot.y += d.rotVel.y * dt;
      d.rot.z += d.rotVel.z * dt;
      const floor = getTerrainHeight(d.pos.x, d.pos.z) + 0.08;
      if (d.pos.y < floor) {
        d.pos.y = floor;
        d.vel.y *= -0.22;
        d.vel.x *= 0.48;
        d.vel.z *= 0.48;
        d.rotVel.scaleInPlace(0.45);
      }

      this.tmpScale.set(d.scale, d.scale, d.scale);
      Quaternion.FromEulerAnglesToRef(d.rot.x, d.rot.y, d.rot.z, this.tmpQuat);
      Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, d.pos, this.tmpMat);
      this.tmpMat.copyToArray(this.debrisMatrices, activeCount * 16);
      activeCount++;
    }

    if (activeCount > 0) {
      if (!this.debrisMaster.isEnabled()) this.debrisMaster.setEnabled(true);
      this.debrisMaster.thinInstanceCount = activeCount;
      this.debrisMaster.thinInstanceBufferUpdated('matrix');
      this.debrisLastCount = activeCount;
    } else if (this.debrisLastCount !== 0) {
      this.debrisMaster.thinInstanceCount = 0;
      this.debrisMaster.setEnabled(false);
      this.debrisLastCount = 0;
    }
  }
}
