import {
  Color3,
  Effect,
  MaterialPluginBase,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  RawTexture,
  Scene,
  ShaderMaterial,
  Texture,
  UniformBuffer,
  Vector3,
  VertexBuffer,
  VertexData,
} from './babylon';
import { AssetManager } from './AssetManager';
import { islandEllipseNormSq } from './CombatInvariants';
import {
  ACTIVE_MAP,
  ARCHIPELAGO_BRIDGES,
  BridgeDef,
  getSpaceSkyFactor,
  HQ_SPAWNS,
  ISLAND_DEFS,
  IslandDef,
  IslandId,
  MAP_HALF,
  MAP_SIZE,
  NAVAL_BERTHS,
  OBJECTIVES,
} from './Config';

/**
 * Babylon 7 PBR MaterialPlugin for Hyperrealistic Multi-Layer Battlefield Terrain:
 * - World-space dual-scale anti-tiling blending (Poly Haven Grass + Wet Mud + Cracked Asphalt + Cliff Rock)
 * - Biome-adaptive color & snow-pack uniforms (Temperate Archipelago / Arctic Glacier Fjord / Desert Red-Rock Canyon)
 * - Proper sRGB -> Linear conversion so all splat layers match Babylon's PBR tone curve
 * - Slope-based cliff rock strata & elevation moisture transition
 * - Real-time dynamic explosion scorch craters (up to 16 live blast marks)
 * - Preserves 100% native Babylon.js PBR lighting, HDRI IBL, Cascaded Shadow Maps, and Fog!
 */
class BattlefieldTerrainPlugin extends MaterialPluginBase {
  public mudTex: Texture;
  public asphaltTex: Texture;
  public rockTex: Texture;
  public splatMaskTex: Texture;
  public causticsTex: Texture;
  public timeSec = 0;
  public craters = new Float32Array(16 * 4); // x, z, radius, intensity
  private craterIdx = 0;
  public grassLow = new Color3(0.84, 0.94, 0.72);
  public grassHigh = new Color3(1.02, 0.88, 0.62);
  public rockTint = new Color3(0.58, 0.60, 0.64);
  public beachTint = new Color3(0.56, 0.49, 0.37);
  public seabedTint = new Color3(0.055, 0.145, 0.185);
  public snowWeight = 0.0;

  constructor(
    material: PBRMaterial,
    mudTex: Texture,
    asphaltTex: Texture,
    rockTex: Texture,
    splatMaskTex: Texture,
    causticsTex: Texture
  ) {
    super(material, 'BattlefieldTerrainSplat', 200, { BF_TERRAIN_SPLAT: true });
    this.mudTex = mudTex;
    this.asphaltTex = asphaltTex;
    this.rockTex = rockTex;
    this.splatMaskTex = splatMaskTex;
    this.causticsTex = causticsTex;
    this.syncBiomeFromActiveMap();
    this._enable(true);
  }

  public syncBiomeFromActiveMap(): void {
    const a = ACTIVE_MAP.atmosphere;
    this.grassLow.set(a.terrainGrassLow[0], a.terrainGrassLow[1], a.terrainGrassLow[2]);
    this.grassHigh.set(a.terrainGrassHigh[0], a.terrainGrassHigh[1], a.terrainGrassHigh[2]);
    this.rockTint.set(a.terrainRockTint[0], a.terrainRockTint[1], a.terrainRockTint[2]);
    this.beachTint.set(a.terrainBeachTint[0], a.terrainBeachTint[1], a.terrainBeachTint[2]);
    this.seabedTint.set(a.terrainSeabedTint[0], a.terrainSeabedTint[1], a.terrainSeabedTint[2]);
    this.snowWeight = a.terrainSnowWeight;
  }

  public addScorchCrater(x: number, z: number, radius: number): void {
    const i = (this.craterIdx % 16) * 4;
    this.craters[i] = x;
    this.craters[i + 1] = z;
    this.craters[i + 2] = radius;
    this.craters[i + 3] = 0.92;
    this.craterIdx++;
  }

  public resetCraters(): void {
    this.craters.fill(0);
    this.craterIdx = 0;
  }

  public override getClassName(): string {
    return 'BattlefieldTerrainPlugin';
  }

  public override getSamplers(samplers: string[]): void {
    samplers.push('bfMudSampler', 'bfAsphaltSampler', 'bfRockSampler', 'bfSplatMaskSampler', 'bfCausticsSampler');
  }

  public override getUniforms(): {
    ubo: { name: string; size: number; type: string; arraySize?: number }[];
    fragment?: string;
  } {
    return {
      ubo: [
        { name: 'bfMapSize', size: 1, type: 'float' },
        { name: 'bfCraterCount', size: 1, type: 'float' },
        { name: 'bfTime', size: 1, type: 'float' },
        { name: 'bfSnowWeight', size: 1, type: 'float' },
        { name: 'bfGrassLow', size: 3, type: 'vec3' },
        { name: 'bfGrassHigh', size: 3, type: 'vec3' },
        { name: 'bfRockTint', size: 3, type: 'vec3' },
        { name: 'bfBeachTint', size: 3, type: 'vec3' },
        { name: 'bfSeabedTint', size: 3, type: 'vec3' },
        { name: 'bfCraters', size: 4, type: 'vec4', arraySize: 16 },
      ],
      fragment: `
        #ifdef BF_TERRAIN_SPLAT
          uniform float bfMapSize;
          uniform float bfCraterCount;
          uniform float bfTime;
          uniform float bfSnowWeight;
          uniform vec3 bfGrassLow;
          uniform vec3 bfGrassHigh;
          uniform vec3 bfRockTint;
          uniform vec3 bfBeachTint;
          uniform vec3 bfSeabedTint;
          uniform vec4 bfCraters[16];
        #endif
      `,
    };
  }

  public override bindForSubMesh(uniformBuffer: UniformBuffer, _scene: Scene, _engine: unknown): void {
    uniformBuffer.updateFloat('bfMapSize', MAP_SIZE);
    uniformBuffer.updateFloat('bfCraterCount', Math.min(16, this.craterIdx));
    uniformBuffer.updateFloat('bfTime', this.timeSec);
    uniformBuffer.updateFloat('bfSnowWeight', this.snowWeight);
    uniformBuffer.updateColor3('bfGrassLow', this.grassLow);
    uniformBuffer.updateColor3('bfGrassHigh', this.grassHigh);
    uniformBuffer.updateColor3('bfRockTint', this.rockTint);
    uniformBuffer.updateColor3('bfBeachTint', this.beachTint);
    uniformBuffer.updateColor3('bfSeabedTint', this.seabedTint);
    if (uniformBuffer.useUbo) {
      uniformBuffer.updateFloatArray('bfCraters', this.craters);
    }
    const eff = this._material.getEffect();
    if (eff) {
      eff.setTexture('bfMudSampler', this.mudTex);
      eff.setTexture('bfAsphaltSampler', this.asphaltTex);
      eff.setTexture('bfRockSampler', this.rockTex);
      eff.setTexture('bfSplatMaskSampler', this.splatMaskTex);
      eff.setTexture('bfCausticsSampler', this.causticsTex);
      if (!uniformBuffer.useUbo) {
        eff.setFloatArray4('bfCraters', this.craters);
      }
    }
  }

  public override getCustomCode(shaderType: string): { [pointName: string]: string } | null {
    if (shaderType === 'vertex') {
      return {
        CUSTOM_VERTEX_DEFINITIONS: `
          varying vec3 vBfWorldPos;
          varying vec3 vBfWorldNorm;
        `,
        CUSTOM_VERTEX_MAIN_END: `
          vBfWorldPos = worldPos.xyz;
          vBfWorldNorm = normalize((world * vec4(normal, 0.0)).xyz);
        `,
      };
    }
    if (shaderType === 'fragment') {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `
          varying vec3 vBfWorldPos;
          varying vec3 vBfWorldNorm;
          uniform sampler2D bfMudSampler;
          uniform sampler2D bfAsphaltSampler;
          uniform sampler2D bfRockSampler;
          uniform sampler2D bfSplatMaskSampler;
          uniform sampler2D bfCausticsSampler;

          vec3 bfToLinear(vec3 srgb) {
            vec3 c = max(srgb, vec3(0.0));
            return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878);
          }

          float bfHash2(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
          }

          float bfValueNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            float a = bfHash2(i);
            float b = bfHash2(i + vec2(1.0, 0.0));
            float c = bfHash2(i + vec2(0.0, 1.0));
            float d = bfHash2(i + vec2(1.0, 1.0));
            return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
          }
        `,
        CUSTOM_FRAGMENT_UPDATE_ALBEDO: `
          vec2 bfMapUv = (vBfWorldPos.xz / bfMapSize) + 0.5;
          vec4 bfMask = texture2D(bfSplatMaskSampler, bfMapUv);

          // Anti-tiling dual-scale world UV sampling (zero checkerboard from helicopter altitude!)
          vec2 uvNear = vBfWorldPos.xz * 0.082;
          vec2 uvFar  = vBfWorldPos.xz * 0.017 + vec2(0.37, 0.71);
          float macroWave = sin(vBfWorldPos.x * 0.029) * cos(vBfWorldPos.z * 0.024)
                          + 0.5 * sin(vBfWorldPos.x * 0.071 + vBfWorldPos.z * 0.063);
          float macroVar = 0.82 + 0.22 * macroWave;
          // Aperiodic 2-octave value-noise micro-grain for ground-level sharpness without sand/snow grid tiling
          float mgN1 = bfValueNoise(vBfWorldPos.xz * 1.15);
          float mgN2 = bfValueNoise(vBfWorldPos.xz * 3.45 + vec2(19.3, 47.1));
          float microGrain = 0.94 + 0.11 * ((mgN1 * 0.65 + mgN2 * 0.35) - 0.5) * 2.0;

          // Compute all splat weights FIRST so flat meadow/water fragments branch-skip unused mud/asphalt/rock texture fetches!
          float slopeFactor = 1.0 - smoothstep(0.72, 0.95, clamp(vBfWorldNorm.y, 0.0, 1.0));
          float highPeakRock = smoothstep(16.0, 26.0, vBfWorldPos.y) * (0.62 + 0.38 * clamp(macroWave, 0.0, 1.0));
          float rockWeight = clamp(slopeFactor * 1.52 + highPeakRock * 0.72, 0.0, 0.96);
          float beachBand = (1.0 - smoothstep(0.6, 3.1, vBfWorldPos.y)) * smoothstep(-3.2, -0.1, vBfWorldPos.y);
          float seabedMask = 1.0 - smoothstep(-6.5, -0.8, vBfWorldPos.y);
          float mudWeight = clamp(bfMask.g * 0.72, 0.0, 1.0);
          float roadWeight = smoothstep(0.28, 0.82, bfMask.r) * smoothstep(1.2, 2.6, vBfWorldPos.y);
          float shoulderWeight = smoothstep(0.04, 0.30, bfMask.r) * (1.0 - roadWeight) * smoothstep(1.0, 2.4, vBfWorldPos.y);
          float concreteWeight = bfMask.b * smoothstep(1.5, 3.0, vBfWorldPos.y);

          // Biome-adaptive plateau surface: temperate meadow / crisp polar snowpack / red-rock desert sands!
          float dryHill = smoothstep(7.5, 16.5, vBfWorldPos.y);
          vec3 baseSurface = mix(surfaceAlbedo.rgb, vec3(0.62, 0.67, 0.74) * (0.88 + 0.18 * microGrain), bfSnowWeight);
          vec3 grassCol = baseSurface * mix(bfGrassLow, bfGrassHigh, dryHill) * mix(macroVar, 0.94 + 0.08 * macroWave, bfSnowWeight);

          vec3 mudCol = vec3(0.22, 0.19, 0.15);
          if (mudWeight + beachBand + shoulderWeight + roadWeight > 0.005) {
            vec3 mudNear = bfToLinear(texture2D(bfMudSampler, uvNear * 1.15).rgb);
            vec3 mudFar  = bfToLinear(texture2D(bfMudSampler, uvFar).rgb);
            mudCol = mix(mudNear, mudFar, 0.36) * mix(vec3(0.70, 0.62, 0.52), bfBeachTint * 1.12, 0.55);
          }

          vec3 roadNear = vec3(0.22);
          vec3 roadCol = vec3(0.15, 0.155, 0.16);
          if (roadWeight + concreteWeight > 0.005) {
            roadNear = bfToLinear(texture2D(bfAsphaltSampler, vBfWorldPos.xz * 0.16).rgb);
            if (roadWeight > 0.005) {
              vec3 roadFar = bfToLinear(texture2D(bfAsphaltSampler, vBfWorldPos.xz * 0.045 + vec2(0.19, 0.43)).rgb);
              roadCol = mix(roadNear, roadFar, 0.35) * vec3(0.68, 0.69, 0.71) * (0.93 + 0.14 * sin(vBfWorldPos.x * 0.38 + vBfWorldPos.z * 0.31)) * microGrain;
            }
          }

          // True Triplanar Poly Haven cliff strata (volcanic basalt / glacial slate / red sandstone mesas — ZERO vertical stretching!)
          vec3 rockNear = vec3(0.25);
          vec3 rockCol = vec3(0.18, 0.19, 0.21);
          if (rockWeight + seabedMask + shoulderWeight + roadWeight + concreteWeight > 0.005) {
            vec3 rockTop = bfToLinear(texture2D(bfRockSampler, vBfWorldPos.xz * 0.055).rgb);
            rockNear = rockTop;
            if (slopeFactor > 0.08) {
              vec3 triW = abs(vBfWorldNorm);
              triW = triW * triW;
              triW = triW * triW;
              triW /= max(triW.x + triW.y + triW.z, 0.0001);
              vec3 rockXY = bfToLinear(texture2D(bfRockSampler, vBfWorldPos.xy * vec2(0.055, 0.072)).rgb);
              vec3 rockZY = bfToLinear(texture2D(bfRockSampler, vBfWorldPos.zy * vec2(0.055, 0.072)).rgb);
              rockNear = rockXY * triW.z + rockZY * triW.x + rockTop * triW.y;
            }
            if (rockWeight + seabedMask + shoulderWeight + roadWeight > 0.005) {
              vec3 rockFar = bfToLinear(texture2D(bfRockSampler, vBfWorldPos.xz * 0.016 + vec2(0.21, vBfWorldPos.y * 0.015)).rgb);
              float strataBand = 0.80 + 0.24 * sin(vBfWorldPos.y * 1.65 + macroWave * 2.2);
              vec3 rockBase = mix(rockNear, rockFar, 0.34);
              float rockLum = dot(rockBase, vec3(0.299, 0.587, 0.114));
              vec3 slateRock = mix(rockBase * bfRockTint, vec3(rockLum) * bfRockTint, 0.55);
              rockCol = slateRock * strataBand * microGrain;
              // Snow-dusted ledges on Arctic cliffs
              if (bfSnowWeight > 0.1) {
                float ledgeSnow = smoothstep(0.68, 0.88, clamp(vBfWorldNorm.y, 0.0, 1.0)) * bfSnowWeight;
                rockCol = mix(rockCol, vec3(0.68, 0.75, 0.83), ledgeSnow * 0.72);
              }
              float highScree = smoothstep(28.0, 44.0, vBfWorldPos.y) * smoothstep(0.62, 0.90, clamp(vBfWorldNorm.y, 0.0, 1.0));
              rockCol = mix(rockCol, mix(vec3(0.46, 0.49, 0.52), vec3(0.75, 0.82, 0.88), bfSnowWeight), highScree * 0.35);
            }
          }

          vec3 col = mix(grassCol, mudCol, mudWeight * (1.0 - bfSnowWeight * 0.45));
          if (beachBand > 0.005) {
            vec3 beachSandCol = mix(mudCol, bfBeachTint, 0.64) * (0.92 + 0.14 * macroWave) * microGrain;
            col = mix(col, beachSandCol, beachBand * 0.92);
          }
          if (rockWeight > 0.005) {
            col = mix(col, rockCol, rockWeight);
          }
          if (seabedMask > 0.005) {
            vec3 seabedCol = mix(rockCol, bfSeabedTint, 0.56);
            col = mix(col, seabedCol, seabedMask * 0.88);
          }
          if (shoulderWeight + roadWeight > 0.005) {
            vec3 gravelCol = mix(mudCol, rockCol, 0.52) * vec3(0.96, 0.92, 0.84);
            if (shoulderWeight > 0.005) {
              col = mix(col, gravelCol, shoulderWeight * 0.82);
            }
            if (roadWeight > 0.005) {
              float roadWear = 0.86 + 0.24 * smoothstep(0.42, 0.92, bfMask.r);
              vec3 weatheredRoad = mix(gravelCol, roadCol * roadWear, smoothstep(0.26, 0.66, bfMask.r));
              // Light polar snow drift dusting across road edges on Arctic map
              if (bfSnowWeight > 0.1) {
                weatheredRoad = mix(weatheredRoad, vec3(0.56, 0.62, 0.69), (1.0 - smoothstep(0.45, 0.92, bfMask.r)) * bfSnowWeight * 0.42);
              }
              col = mix(col, weatheredRoad, roadWeight);
            }
          }
          if (concreteWeight > 0.005) {
            vec3 tarmacCol = roadNear * vec3(0.66, 0.65, 0.62) * (0.85 + 0.25 * rockNear.r);
            col = mix(col, tarmacCol, concreteWeight * 0.86);
          }

          // Darken wet surf-washed shoreline sand right along the waterline
          float wetBand = (1.0 - smoothstep(-0.25, 0.85, vBfWorldPos.y)) * smoothstep(-4.0, -0.4, vBfWorldPos.y);
          col *= mix(1.0, 0.58, wetBand);

          // Dual-scrolling sunlit Voronoi underwater caustics across submerged beaches, shoals & submarine seabeds!
          if (vBfWorldPos.y < -0.02) {
            float subDepth = max(0.0, -vBfWorldPos.y - 0.02);
            float c1 = texture2D(bfCausticsSampler, vBfWorldPos.xz * 0.088 + vec2(bfTime * 0.042, bfTime * 0.028)).r;
            float c2 = texture2D(bfCausticsSampler, vBfWorldPos.xz * 0.132 - vec2(bfTime * 0.034, -bfTime * 0.048)).r;
            float causticNet = pow(clamp(min(c1, c2) * 1.45 + (c1 * c2) * 1.9, 0.0, 1.0), 1.35);
            float upSlope = pow(max(vBfWorldNorm.y, 0.0), 1.45);
            float depthAtten = exp(-subDepth * 0.105) * smoothstep(0.02, 0.45, subDepth) * upSlope;
            col += vec3(0.32, 0.68, 0.72) * causticNet * depthAtten * 0.55;
          }

          // Dynamic blast scorch craters from tanks, RPGs, C4, grenades & Levolution (skips loop when 0 craters exist!)
          if (bfCraterCount > 0.5) {
            float scorch = 0.0;
            for (int ci = 0; ci < 16; ci++) {
              if (float(ci) >= bfCraterCount) break;
              vec4 cr = bfCraters[ci];
              if (cr.w > 0.01) {
                float d = length(vBfWorldPos.xz - cr.xy);
                float s = (1.0 - smoothstep(cr.z * 0.15, cr.z, d)) * cr.w;
                scorch = max(scorch, s);
              }
            }
            col = mix(col, vec3(0.022, 0.020, 0.018), scorch * 0.92);
          }
          surfaceAlbedo.rgb = col;
        `,
        CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS: `
          // Per-layer PBR roughness: glossy wet coastal surf band only (0.34), worn asphalt (0.80), snowpack (0.86), matte meadow/seabed/rock (0.96)
          vec2 bfMrUv = (vBfWorldPos.xz / bfMapSize) + 0.5;
          vec4 bfMrMask = texture2D(bfSplatMaskSampler, bfMrUv);
          float bfMrRoad = smoothstep(0.28, 0.82, bfMrMask.r);
          float bfMrWet = (1.0 - smoothstep(-0.2, 0.95, vBfWorldPos.y)) * smoothstep(-3.0, -0.35, vBfWorldPos.y);
          float bfMrBase = mix(0.96, 0.86, bfSnowWeight);
          metallicRoughness.g = mix(mix(bfMrBase, 0.80, bfMrRoad), 0.34, bfMrWet);
        `,
      };
    }
    return null;
  }
}

export class TerrainSystem {
  public terrainMesh!: Mesh;
  public horizonSkirtMesh!: Mesh;
  public waterMesh!: Mesh;
  public skyMesh!: Mesh;
  public splatPlugin!: BattlefieldTerrainPlugin;
  public skyMat!: ShaderMaterial;
  public waterMat!: ShaderMaterial;
  public sunDirection = new Vector3(0.56, 0.23, 0.79).normalize();
  public readonly nukedIslandIds = new Set<IslandId>();

  public oceanTime = 0;
  private readonly gridRes = 320;
  private readonly islandGridRes = 128;
  private nearestIslandGrid = new Uint8Array(128 * 128);
  private ellipseIslandGrid = new Uint8Array(128 * 128);
  private heightGrid: Float32Array;
  private terrainPositions: Float32Array;
  private terrainNormals: Float32Array;
  private terrainUvs: Float32Array;
  private terrainIndices: Uint32Array;
  private terrainMat: PBRMaterial | null = null;
  private horizonSkirtMat: PBRMaterial | null = null;
  private splatTex: RawTexture | null = null;
  private splatBytes = new Uint8Array(512 * 512 * 4);
  private roadRasterBuf = new Uint8Array(512 * 512);
  private causticsTex: Texture | null = null;
  private rippleNorTex: RawTexture | null = null;
  private roadMaskData = new Uint8Array(512 * 512);
  private roadSegments: [number, number, number, number, number][] = [];

  constructor(private scene: Scene, private assets: AssetManager) {
    const stride = this.gridRes + 1;
    const vertCount = stride * stride;
    this.heightGrid = new Float32Array(vertCount);
    this.terrainPositions = new Float32Array(vertCount * 3);
    this.terrainNormals = new Float32Array(vertCount * 3);
    this.terrainUvs = new Float32Array(vertCount * 2);
    this.terrainIndices = new Uint32Array(this.gridRes * this.gridRes * 6);

    const step = MAP_SIZE / this.gridRes;
    let pOff = 0;
    let uvOff = 0;
    for (let iz = 0; iz <= this.gridRes; iz++) {
      const z = -MAP_HALF + iz * step;
      for (let ix = 0; ix <= this.gridRes; ix++) {
        const x = -MAP_HALF + ix * step;
        this.terrainPositions[pOff] = x;
        this.terrainPositions[pOff + 2] = z;
        pOff += 3;
        this.terrainUvs[uvOff++] = (x + MAP_HALF) * 0.082;
        this.terrainUvs[uvOff++] = (z + MAP_HALF) * 0.082;
      }
    }
    let idxOff = 0;
    for (let iz = 0; iz < this.gridRes; iz++) {
      for (let ix = 0; ix < this.gridRes; ix++) {
        const a = iz * stride + ix;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        this.terrainIndices[idxOff++] = a;
        this.terrainIndices[idxOff++] = b;
        this.terrainIndices[idxOff++] = c;
        this.terrainIndices[idxOff++] = b;
        this.terrainIndices[idxOff++] = d;
        this.terrainIndices[idxOff++] = c;
      }
    }

    this.causticsTex = this.createCausticsTexture();
    this.rippleNorTex = this.createWaterRippleNormalMap();
    this.createSkyDome();
    this.rebuildForActiveMap();
  }

  /** Returns live terrain surface classification for drift physics, tire screech & dust VFX! */
  public getSurfaceTypeAt(x: number, z: number): 'road' | 'ice' | 'snow' | 'sand' | 'grass' | 'rock' | 'water' {
    const gy = this.getGroundHeightOnly(x, z);
    if (gy < this.waterLevel - 0.15) return 'water';
    if (this.getBridgeDeckHeight(x, z) > gy + 0.05) return 'road';
    if (this.getRoadMask(x, z) > 0.35 && gy > 1.2) return 'road';
    const biome = ACTIVE_MAP.biome;
    if (biome === 'arctic') {
      const slope = this.getNormalAt(x, z).y;
      if (slope < 0.78) return 'rock';
      // Low central shelf basins act as glassy frozen sea-ice drift flats!
      return gy < 6.0 ? 'ice' : 'snow';
    }
    if (biome === 'desert') {
      const slope = this.getNormalAt(x, z).y;
      if (slope < 0.78 || gy > 14.5) return 'rock';
      return 'sand';
    }
    if (gy < 2.2) return 'sand';
    if (this.getNormalAt(x, z).y < 0.76) return 'rock';
    return 'grass';
  }

  /**
   * Exact CPU replica of the live ocean Gerstner wave shader at world (x, z, timeSec).
   * Used for multi-point bow/stern/port/starboard naval buoyancy and wave-synced swimmer bob!
   */
  public getOceanWaveHeightAt(x: number, z: number, timeSec = this.oceanTime): number {
    const groundY =
      Math.abs(x) <= MAP_HALF && Math.abs(z) <= MAP_HALF ? this.getGroundHeightOnly(x, z) : -21.5;
    const depth = Math.max(0, this.waterLevel - groundY);
    if (depth <= 0.01) return this.waterLevel;
    const edge = Math.max(Math.abs(x), Math.abs(z));
    const b0 = MAP_HALF - 24;
    const b1 = MAP_HALF + 6;
    const bt = Math.max(0, Math.min(1, (edge - b0) / (b1 - b0)));
    const borderDamp = 1.0 - bt * bt * (3 - 2 * bt);
    const dt = Math.max(0, Math.min(1, depth / 2.4));
    const swellMask = dt * dt * (3 - 2 * dt) * borderDamp;

    const ph1 = x * 0.072 + z * 0.054 + timeSec * 1.38;
    const ph2 = x * -0.108 + z * 0.092 + timeSec * 1.82;
    const ph3 = x * 0.165 - z * 0.128 + timeSec * 2.25;
    const ph4 = x * -0.046 - z * 0.068 + timeSec * 1.05;
    const h =
      (Math.sin(ph1) * 0.18 + Math.sin(ph2) * 0.11 + Math.sin(ph3) * 0.058 + Math.sin(ph4) * 0.13) * swellMask;
    return this.waterLevel + h;
  }

  /** Rebuilds terrain heightfield, splat mask & ocean cutouts while reusing compiled shaders, materials & horizon skirt! */
  public rebuildForActiveMap(): void {
    this.nukedIslandIds.clear();
    const a = ACTIVE_MAP.atmosphere;
    this.sunDirection.set(a.sunDir[0], a.sunDir[1], a.sunDir[2]).normalize();

    if (this.waterMesh) {
      this.waterMesh.dispose(false, false);
    }

    this.roadSegments = this.buildRoadSegments();
    this.buildIslandLookupGrids();
    this.buildHeightGrid();
    this.syncSkyAtmosphere();
    this.createTerrainMesh();
    this.createHorizonSkirt();
    this.createOceanWater();
  }

  /**
   * Permanently obliterates an island from the battlefield via strategic thermonuclear detonation:
   * - Collapses the entire island landmass below sea level into a jagged flooded -12.5m caldera
   * - Updates terrain GPU positions & normals in-place and floods ocean waves across ground zero
   * - Disables all bridge decks connected to the annihilated island!
   */
  public obliterateIsland(isl: IslandDef): boolean {
    if (this.nukedIslandIds.has(isl.id)) return false;
    this.nukedIslandIds.add(isl.id);

    const N = this.gridRes;
    const stride = N + 1;
    for (let iz = 0; iz <= N; iz++) {
      const wz = (iz / N - 0.5) * MAP_SIZE;
      const rowOff = iz * stride;
      for (let ix = 0; ix <= N; ix++) {
        const wx = (ix / N - 0.5) * MAP_SIZE;
        const normSq = islandEllipseNormSq(wx, wz, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.18);
        if (normSq >= 1.0) continue;
        const idx = rowOff + ix;
        const normR = Math.sqrt(normSq);
        // Smooth flooded blast caldera plunging to -12.5m at ground zero and tapering to submerged reef edge (-2.4m)
        const craterDepth = -12.5 + normR * normR * 9.8 + Math.sin(wx * 0.14) * Math.cos(wz * 0.14) * 0.9;
        const blend = 1.0 - Math.pow(normR, 4.0);
        const curH = this.heightGrid[idx];
        const nextH = curH + (Math.min(curH, craterDepth) - curH) * blend;
        this.heightGrid[idx] = Math.min(curH, nextH, -2.2 * blend + curH * (1 - blend));
        this.terrainPositions[idx * 3 + 1] = this.heightGrid[idx];
      }
    }

    VertexData.ComputeNormals(this.terrainPositions, this.terrainIndices, this.terrainNormals);
    if (this.terrainMesh) {
      this.terrainMesh.updateVerticesData(VertexBuffer.PositionKind, this.terrainPositions);
      this.terrainMesh.updateVerticesData(VertexBuffer.NormalKind, this.terrainNormals);
      this.terrainMesh.refreshBoundingInfo();
    }
    this.splatPlugin.addScorchCrater(isl.x, isl.z, Math.max(isl.rx, isl.rz) * 1.18);
    if (this.waterMesh) {
      this.waterMesh.dispose(false, false);
    }
    this.createOceanWater();
    return true;
  }

  public resetNukedIslands(): void {
    if (this.nukedIslandIds.size === 0) return;
    this.rebuildForActiveMap();
  }

  private buildIslandLookupGrids(): void {
    const res = this.islandGridRes;
    const count = ISLAND_DEFS.length;
    const cosRot = new Float64Array(count);
    const sinRot = new Float64Array(count);
    const invRx = new Float64Array(count);
    const invRz = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      cosRot[i] = Math.cos(ISLAND_DEFS[i].rot);
      sinRot[i] = Math.sin(ISLAND_DEFS[i].rot);
      invRx[i] = 1 / ISLAND_DEFS[i].rx;
      invRz[i] = 1 / ISLAND_DEFS[i].rz;
    }
    const step = MAP_SIZE / res;
    for (let gz = 0; gz < res; gz++) {
      const z = -MAP_HALF + (gz + 0.5) * step;
      const row = gz * res;
      for (let gx = 0; gx < res; gx++) {
        const x = -MAP_HALF + (gx + 0.5) * step;
        let bestNear = 0;
        let bestNearSq = Infinity;
        let bestEll = 0;
        let bestEllSq = Infinity;
        for (let i = 0; i < count; i++) {
          const isl = ISLAND_DEFS[i];
          const dx = x - isl.x;
          const dz = z - isl.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestNearSq) {
            bestNearSq = dSq;
            bestNear = i;
          }
          const lx = (dx * cosRot[i] - dz * sinRot[i]) * invRx[i];
          const lz = (dx * sinRot[i] + dz * cosRot[i]) * invRz[i];
          const rSq = lx * lx + lz * lz;
          if (rSq < bestEllSq) {
            bestEllSq = rSq;
            bestEll = i;
          }
        }
        this.nearestIslandGrid[row + gx] = bestNear;
        this.ellipseIslandGrid[row + gx] = bestEll;
      }
    }
  }

  private buildRoadSegments(): [number, number, number, number, number][] {
    const byId: Record<IslandId, IslandDef> = Object.fromEntries(
      ISLAND_DEFS.map((i) => [i.id, i])
    ) as Record<IslandId, IslandDef>;
    const segs: [number, number, number, number, number][] = [];
    for (const b of ARCHIPELAGO_BRIDGES) {
      const a = byId[b.from];
      const c = byId[b.to];
      if (!a || !c) continue;
      segs.push([a.x, a.z, b.x1, b.z1, 5.4]);
      segs.push([b.x1, b.z1, b.x2, b.z2, 5.8]);
      segs.push([b.x2, b.z2, c.x, c.z, 5.4]);
    }
    const usPier = NAVAL_BERTHS.US.pier;
    const ruPier = NAVAL_BERTHS.RU.pier;
    const usShoreX = usPier.x - Math.cos(usPier.rotY) * 16;
    const usShoreZ = usPier.z + Math.sin(usPier.rotY) * 16;
    const ruShoreX = ruPier.x + Math.cos(ruPier.rotY) * 16;
    const ruShoreZ = ruPier.z - Math.sin(ruPier.rotY) * 16;
    segs.push([HQ_SPAWNS.US.x, HQ_SPAWNS.US.z, usShoreX, usShoreZ, 5.0]);
    segs.push([HQ_SPAWNS.RU.x, HQ_SPAWNS.RU.z, ruShoreX, ruShoreZ, 5.0]);
    return segs;
  }

  public getNearestIsland(x: number, z: number): IslandDef {
    const res = this.islandGridRes;
    const gx = Math.max(0, Math.min(res - 1, (((x + MAP_HALF) / MAP_SIZE) * res) | 0));
    const gz = Math.max(0, Math.min(res - 1, (((z + MAP_HALF) / MAP_SIZE) * res) | 0));
    return ISLAND_DEFS[this.nearestIslandGrid[gz * res + gx]] ?? ISLAND_DEFS[0];
  }

  public getIslandIdAt(x: number, z: number): IslandId {
    const res = this.islandGridRes;
    const gx = Math.max(0, Math.min(res - 1, (((x + MAP_HALF) / MAP_SIZE) * res) | 0));
    const gz = Math.max(0, Math.min(res - 1, (((z + MAP_HALF) / MAP_SIZE) * res) | 0));
    return (ISLAND_DEFS[this.ellipseIslandGrid[gz * res + gx]] ?? ISLAND_DEFS[0]).id;
  }

  /** Returns true if open water at (x, z) is at least `minDepth` meters deep (clear of islands & shoals). */
  public isNavigableWater(x: number, z: number, minDepth = 3.5): boolean {
    return this.waterLevel - this.getGroundHeightOnly(x, z) >= minDepth;
  }

  /** Distance from point (x, z) to the nearest paved archipelago island road segment. */
  public getRoadMask(x: number, z: number): number {
    let best = 0;
    for (let i = 0; i < this.roadSegments.length; i++) {
      const [x1, z1, x2, z2, width] = this.roadSegments[i];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const lenSq = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / lenSq));
      const px = x1 + dx * t;
      const pz = z1 + dz * t;
      const dist = Math.hypot(x - px, z - pz);
      if (dist < width + 2.6) {
        const w = 1 - Math.max(0, Math.min(1, (dist - width * 0.65) / 2.6));
        if (w > best) best = w;
      }
    }
    return best;
  }

  /** O(1) baked road mask lookup from the 512x512 terrain splat grid (nanosecond query for WorldBuilder scatter!) */
  public getRoadMaskFast(x: number, z: number): number {
    const px = Math.max(0, Math.min(511, Math.round(((x + MAP_HALF) / MAP_SIZE) * 511)));
    const py = Math.max(0, Math.min(511, Math.round((1 - (z + MAP_HALF) / MAP_SIZE) * 511)));
    return this.roadMaskData[py * 512 + px] / 255;
  }

  /** Evaluates a single bridge's analytical arch deck height at local |lx|, or -999 if outside its footprint. */
  private evalBridgeAtLocal(b: BridgeDef, alx: number, abz: number): number {
    const halfW = b.deckWidth * 0.5 - 0.15;
    if (abz > halfW) return -999;
    if (alx <= b.halfSpan) {
      const arch = Math.cos((alx / b.halfSpan) * Math.PI * 0.5);
      return b.abutY + arch * b.crownLift;
    }
    if (alx <= b.halfSpan + 7.5) {
      const t = (alx - b.halfSpan) / 7.5;
      return b.abutY * (1 - t) + (b.abutY - 0.16) * t;
    }
    return -999;
  }

  /**
   * 1760m x 1760m Combined-Arms Theatre Heightfield:
   * - Biome-distinct geological shaping: volcanic islands (temperate), glacial fjords & flat ice shelves (arctic),
   *   and terraced red-rock sandstone mesas (desert)!
   * - Guaranteed navigable -21.5m sea channels under all bridges and inside harbors!
   * - Precomputes all island/airfield/bridge trig & squared-radius bounds once per map rebuild (zero per-vertex allocs!).
   */
  private buildHeightGrid(): void {
    const biome = ACTIVE_MAP.biome;
    const isArctic = biome === 'arctic';
    const isDesert = biome === 'desert';
    const wobbleAmp = isDesert ? 0.032 : isArctic ? 0.040 : 0.048;
    const hillScale = isArctic ? 0.28 : isDesert ? 0.30 : 0.45;

    // Precompute island rotation trig & squared bounding radii ONCE (instead of 103,041 * 11 times!)
    const nIsl = ISLAND_DEFS.length;
    const islCos = new Float64Array(nIsl);
    const islSin = new Float64Array(nIsl);
    const islInvRx = new Float64Array(nIsl);
    const islInvRz = new Float64Array(nIsl);
    const islMaxRSq = new Float64Array(nIsl);
    const islById: Record<string, IslandDef> = {};
    for (let i = 0; i < nIsl; i++) {
      const isl = ISLAND_DEFS[i];
      islById[isl.id] = isl;
      islCos[i] = Math.cos(isl.rot);
      islSin[i] = Math.sin(isl.rot);
      islInvRx[i] = 1 / isl.rx;
      islInvRz[i] = 1 / isl.rz;
      const maxAxis = Math.max(isl.rx, isl.rz) * 1.40;
      islMaxRSq[i] = maxAxis * maxAxis;
    }

    // Precompute flattened objective tables ONCE
    const objFlatten: { x: number; z: number; plat: number; rad: number; radSq: number }[] = [];
    for (let oi = 0; oi < OBJECTIVES.length; oi++) {
      const obj = OBJECTIVES[oi];
      if (obj.id === 'D') continue;
      const rad = obj.id === 'C' ? 54 : 48;
      objFlatten.push({ x: obj.x, z: obj.z, plat: islById[obj.id]?.plateauY ?? 7.0, rad, radSq: rad * rad });
    }
    const afObj = OBJECTIVES[3];
    const cosD = Math.cos(ACTIVE_MAP.dAirfieldRot);
    const sinD = Math.sin(ACTIVE_MAP.dAirfieldRot);
    const afX = afObj ? afObj.x - 2 : 0;
    const afZ = afObj ? afObj.z - 4 : 0;

    const hqList = [HQ_SPAWNS.US, HQ_SPAWNS.RU];
    const ruAf = ACTIVE_MAP.ruAirfield;
    const cosRuStrip = Math.cos(ruAf.rotY);
    const sinRuStrip = Math.sin(ruAf.rotY);
    const harbors = ACTIVE_MAP.harborBasins;
    const harborRSq = harbors.map((hb) => hb.r * hb.r);
    const bridges = ARCHIPELAGO_BRIDGES;
    const bridgeBound = bridges.map((b) => b.halfSpan + 30);

    const N = this.gridRes;
    const stride = N + 1;
    const step = MAP_SIZE / N;

    for (let iz = 0; iz <= N; iz++) {
      const z = -MAP_HALF + iz * step;
      const rowOff = iz * stride;
      for (let ix = 0; ix <= N; ix++) {
        const x = -MAP_HALF + ix * step;

        let h =
          -21.5 +
          Math.sin(x * 0.013) * Math.cos(z * 0.011) * 1.9 +
          Math.sin(x * 0.031 - z * 0.027) * 0.85;

        let hillNoiseComputed = false;
        let hillNoise = 0;

        for (let i = 0; i < nIsl; i++) {
          const isl = ISLAND_DEFS[i];
          const dx = x - isl.x;
          const dz = z - isl.z;
          if (dx * dx + dz * dz > islMaxRSq[i]) continue;
          const c = islCos[i];
          const s = islSin[i];
          const lx = dx * c - dz * s;
          const lz = dx * s + dz * c;
          const ux = lx * islInvRx[i];
          const uz = lz * islInvRz[i];
          const rBaseSq = ux * ux + uz * uz;
          if (rBaseSq > 1.9044) continue; // 1.38^2

          const rBase = Math.sqrt(rBaseSq);
          const ang = Math.atan2(lz, lx);
          const wobble =
            wobbleAmp * Math.sin(ang * 3 + isl.x * 0.031) +
            wobbleAmp * 0.62 * Math.cos(ang * 5 - isl.z * 0.027);
          const r = Math.max(0, rBase + wobble * Math.min(1, rBase));

          if (r < 1.24) {
            if (!hillNoiseComputed) {
              hillNoiseComputed = true;
              hillNoise = isArctic
                ? Math.sin(x * 0.020) * Math.cos(z * 0.019) * 1.8 + Math.cos(x * 0.065 - z * 0.052) * 0.65
                : isDesert
                ? Math.sin(x * 0.018 + z * 0.016) * 2.1 + Math.sin(x * 0.048 - z * 0.042) * 0.85
                : Math.sin(x * 0.024) * Math.cos(z * 0.022) * 2.4 +
                  Math.sin(x * 0.055 + z * 0.047) * 0.95 +
                  Math.cos(x * 0.11 - z * 0.09) * 0.32;
            }
            let islandH: number;
            if (r <= 0.68) {
              const interiorBlend = 1 - r / 0.68;
              islandH = isl.plateauY + hillNoise * (hillScale + 0.30 * (1 - interiorBlend));
            } else if (r <= 0.93) {
              const t = (r - 0.68) / 0.25;
              let st = t * t * (3 - 2 * t);
              if (isDesert) {
                const step3 = Math.floor(st * 3.0) / 3.0;
                const frac = (st * 3.0) % 1.0;
                const smoothFrac = frac * frac * (3 - 2 * frac);
                st = step3 + smoothFrac / 3.0;
              } else if (isArctic) {
                st = Math.pow(st, 0.78);
              }
              const shoulderY = isl.plateauY + hillNoise * 0.34;
              islandH = shoulderY * (1 - st) + -0.25 * st;
            } else {
              const t = Math.min(1, (r - 0.93) / 0.31);
              const st = t * t * (3 - 2 * t);
              islandH = -0.25 * (1 - st) + -21.5 * st;
            }
            if (islandH > h) h = islandH;
          }
        }

        // Smooth flat battlegrounds around Objectives A-G
        for (let oi = 0; oi < objFlatten.length; oi++) {
          const ob = objFlatten[oi];
          const dx = x - ob.x;
          const dz = z - ob.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < ob.radSq) {
            const t = 1 - Math.sqrt(dSq) / ob.rad;
            const p = t * t * (3 - 2 * t);
            h = h * (1 - p * 0.92) + ob.plat * (p * 0.92);
          }
        }

        // Objective D Airfield flat tarmac plateau (+5.8m)
        if (afObj) {
          const dxD = x - afX;
          const dzD = z - afZ;
          if (Math.abs(dxD) < 110 && Math.abs(dzD) < 110) {
            const dlx = dxD * cosD - dzD * sinD;
            const dlz = dxD * sinD + dzD * cosD;
            const dOutX = Math.max(0, Math.abs(dlx) - 36);
            const dOutZ = Math.max(0, Math.abs(dlz) - 68);
            const dAirSq = dOutX * dOutX + dOutZ * dOutZ;
            if (dAirSq < 676) { // 26^2
              const t = 1 - Math.sqrt(dAirSq) / 26;
              const p = t * t * (3 - 2 * t);
              h = h * (1 - p) + 5.8 * p;
            }
          }
        }

        // US & RU Naval Base wide flat staging islands (+6.8m)
        for (let hi = 0; hi < 2; hi++) {
          const hq = hqList[hi];
          const dxH = x - hq.x;
          const dzH = z - hq.z;
          const dHqSq = dxH * dxH + dzH * dzH;
          if (dHqSq < 3364) { // 58^2
            const dHq = Math.sqrt(dHqSq);
            const t = dHq < 32 ? 1.0 : 1 - (dHq - 32) / 26;
            const p = t * t * (3 - 2 * t);
            h = h * (1 - p) + 6.8 * p;
          }
        }

        // RU Forward Fighter Airstrip (+6.8m flat 96m tarmac terrace)
        const dxRuStrip = x - ruAf.x;
        const dzRuStrip = z - ruAf.z;
        if (Math.abs(dxRuStrip) < 82 && Math.abs(dzRuStrip) < 82) {
          const ruLx = dxRuStrip * cosRuStrip - dzRuStrip * sinRuStrip;
          const ruLz = dxRuStrip * sinRuStrip + dzRuStrip * cosRuStrip;
          const rox = Math.max(0, Math.abs(ruLx) - 10);
          const roz = Math.max(0, Math.abs(ruLz) - 48);
          const dRuSq = rox * rox + roz * roz;
          if (dRuSq < 324) { // 18^2
            const t = 1 - Math.sqrt(dRuSq) / 18;
            const p = t * t * (3 - 2 * t);
            h = h * (1 - p) + 6.8 * p;
          }
        }

        // Carve deep-water harbor basins directly off US & RU Naval Piers
        for (let hi = 0; hi < harbors.length; hi++) {
          const harbor = harbors[hi];
          const dx = x - harbor.x;
          const dz = z - harbor.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < harborRSq[hi]) {
            const t = Math.min(1, (harbor.r - Math.sqrt(dSq)) / 26);
            const st = t * t * (3 - 2 * t);
            h = Math.min(h, h * (1 - st) + -16.5 * st);
          }
        }

        // Connected Archipelago Bridges: flush +4.2m approach embankments + carved deep-water ship channel below spans!
        for (let bi = 0; bi < bridges.length; bi++) {
          const b = bridges[bi];
          const dxB = x - b.cx;
          const dzB = z - b.cz;
          const lim = bridgeBound[bi];
          if (Math.abs(dxB) > lim || Math.abs(dzB) > lim) continue;
          const blx = dxB * b.cos - dzB * b.sin;
          const blz = dxB * b.sin + dzB * b.cos;
          const abx = Math.abs(blx);
          const abz = Math.abs(blz);
          if (abz > 28 || abx > b.halfSpan + 28) continue;

          if (abx >= b.halfSpan - 3 && abx <= b.halfSpan + 26) {
            const acrossRaw = abz <= 10.5 ? 1.0 : Math.max(0, 1 - (abz - 10.5) / 17.5);
            let alongRaw = 1.0;
            if (abx < b.halfSpan + 1) alongRaw = Math.max(0, (abx - (b.halfSpan - 3)) / 4);
            else if (abx > b.halfSpan + 11) alongRaw = Math.max(0, 1 - (abx - (b.halfSpan + 11)) / 15);
            const across = acrossRaw * acrossRaw * (3 - 2 * acrossRaw);
            const along = alongRaw * alongRaw * (3 - 2 * alongRaw);
            const p = across * along;
            if (p > 0) {
              h = h * (1 - p) + (b.abutY - 0.08) * p;
            }
          }

          if (abx < b.halfSpan - 1.5 && abz < 24) {
            const acrossCarve = abz <= 13.0 ? 1.0 : Math.max(0, 1 - (abz - 13.0) / 11.0);
            const ac = acrossCarve * acrossCarve * (3 - 2 * acrossCarve);
            const distFromAbut = b.halfSpan - 1.5 - abx;
            const alongCarve = Math.min(1, distFromAbut / 11.0);
            const alc = alongCarve * alongCarve * (3 - 2 * alongCarve);
            const targetSeabed = -16.5;
            const carved = h * (1 - ac * alc) + targetSeabed * (ac * alc);
            h = Math.min(h, carved);

            if (abz <= 11.0 && abx < b.halfSpan - 2.0) {
              const deckY = b.abutY + Math.cos((abx / b.halfSpan) * Math.PI * 0.5) * b.crownLift;
              const capBlend = Math.min(1, (b.halfSpan - 2.0 - abx) / 5.0);
              h = Math.min(h, deckY - 0.6 - 2.2 * capBlend);
            }
          }
        }

        this.heightGrid[rowOff + ix] = h;
      }
    }
  }

  public readonly waterLevel = -0.06;

  private evalPierDeckAt(x: number, z: number, groundH: number, currentY: number | null): number {
    const PIER_HALF_W = 16.0;
    const PIER_HALF_D = 4.25;
    const PIER_DECK_Y = 1.45;
    const RAMP_EXT = 2.4;
    const piers = [NAVAL_BERTHS.US.pier, NAVAL_BERTHS.RU.pier];
    for (let pi = 0; pi < piers.length; pi++) {
      const p = piers[pi];
      const dx = x - p.x;
      const dz = z - p.z;
      if (Math.abs(dx) > 22 || Math.abs(dz) > 22) continue;
      // Local pier coordinates matching Babylon root.rotation.y = p.rotY (world = R_y(rotY) * local)
      const cosR = Math.cos(p.rotY);
      const sinR = Math.sin(p.rotY);
      const lx = dx * cosR - dz * sinR;
      const lz = dx * sinR + dz * cosR;
      const alx = Math.abs(lx);
      const alz = Math.abs(lz);
      if (alz > PIER_HALF_D) continue;
      if (alx <= PIER_HALF_W) {
        // On main pier deck: allow entry from shore end (ground near deck) OR when walking/jumping near deck height
        if (currentY === null || groundH >= PIER_DECK_Y - 2.1 || currentY >= PIER_DECK_Y - 1.75) {
          return PIER_DECK_Y;
        }
      } else if (alx <= PIER_HALF_W + RAMP_EXT && groundH > -0.35) {
        // Gentle beach-end transition ramp onto the +1.45m concrete pier deck
        const t = 1 - (alx - PIER_HALF_W) / RAMP_EXT;
        const rampH = groundH + (PIER_DECK_Y - groundH) * t;
        if (currentY === null || currentY >= rampH - 1.75) {
          return rampH;
        }
      }
    }
    return -999;
  }

  /**
   * Returns a safe deck landing coordinate when a swimming soldier is adjacent to a US or RU naval pier,
   * allowing effortless [SPACE] water-to-pier climbing/mantling onto the +1.45m concrete deck!
   */
  public getNearPierClimbPoint(x: number, z: number): { x: number; y: number; z: number } | null {
    const PIER_HALF_W = 16.0;
    const PIER_HALF_D = 4.25;
    const PIER_DECK_Y = 1.45;
    const REACH = 2.4;
    const piers = [NAVAL_BERTHS.US.pier, NAVAL_BERTHS.RU.pier];
    for (let pi = 0; pi < piers.length; pi++) {
      const p = piers[pi];
      const dx = x - p.x;
      const dz = z - p.z;
      if (Math.abs(dx) > 22 || Math.abs(dz) > 22) continue;
      const cosR = Math.cos(p.rotY);
      const sinR = Math.sin(p.rotY);
      const lx = dx * cosR - dz * sinR;
      const lz = dx * sinR + dz * cosR;
      if (Math.abs(lx) <= PIER_HALF_W + REACH && Math.abs(lz) <= PIER_HALF_D + REACH) {
        const clampedLx = Math.max(-(PIER_HALF_W - 1.1), Math.min(PIER_HALF_W - 1.1, lx));
        const clampedLz = Math.max(-(PIER_HALF_D - 1.1), Math.min(PIER_HALF_D - 1.1, lz));
        const wx = p.x + clampedLx * cosR + clampedLz * sinR;
        const wz = p.z - clampedLx * sinR + clampedLz * cosR;
        return { x: wx, y: PIER_DECK_Y + 0.04, z: wz };
      }
    }
    return null;
  }

  /** Fast bilinear terrain height query at any world (x, z), accounting for all archipelago bridge decks & naval piers! */
  public getHeightAt(x: number, z: number): number {
    const bridgeH = this.getBridgeDeckHeight(x, z);
    const groundH = this.getGroundHeightOnly(x, z);
    const pierH = this.evalPierDeckAt(x, z, groundH, null);
    return Math.max(groundH, bridgeH, pierH);
  }

  private readonly tmpWaterSurf = { y: 0, onBridge: false };

  /**
   * Zero-GC context-aware walkable surface height:
   * - Ships, submarines & swimmers underneath ANY archipelago bridge or pier stay cleanly beneath the span (`onBridge: false`)!
   * - Infantry, tanks & Humvees driving onto or across ANY bridge or walking onto naval piers follow the solid deck (`onBridge: true`)!
   */
  public getWalkableHeightToRef(
    x: number,
    currentY: number,
    z: number,
    out: { y: number; onBridge: boolean }
  ): { y: number; onBridge: boolean } {
    const groundH = this.getGroundHeightOnly(x, z);
    for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
      const b = ARCHIPELAGO_BRIDGES[bi];
      if (this.nukedIslandIds.size > 0 && (this.nukedIslandIds.has(b.from) || this.nukedIslandIds.has(b.to))) continue;
      const dx = x - b.cx;
      const dz = z - b.cz;
      const maxR = b.halfSpan + 10;
      if (Math.abs(dx) > maxR || Math.abs(dz) > maxR) continue;
      const blx = dx * b.cos - dz * b.sin;
      const blz = dx * b.sin + dz * b.cos;
      const alx = Math.abs(blx);
      const bridgeH = this.evalBridgeAtLocal(b, alx, Math.abs(blz));
      if (bridgeH > -500) {
        // Join bridge at approach ramps (|lx| >= halfSpan - 3.5) OR remain on deck when near/above deck elevation
        if (alx >= b.halfSpan - 3.5 || currentY >= bridgeH - 2.0) {
          const y = Math.max(groundH, bridgeH);
          out.y = y;
          out.onBridge = y === bridgeH && bridgeH > groundH + 0.05;
          return out;
        }
      }
    }
    const pierH = this.evalPierDeckAt(x, z, groundH, currentY);
    if (pierH > -500) {
      const y = Math.max(groundH, pierH);
      out.y = y;
      out.onBridge = y === pierH && pierH > groundH + 0.02;
      return out;
    }
    out.y = groundH;
    out.onBridge = false;
    return out;
  }

  public getWalkableHeightAt(x: number, currentY: number, z: number): { y: number; onBridge: boolean } {
    return this.getWalkableHeightToRef(x, currentY, z, { y: 0, onBridge: false });
  }

  /** Fast scalar walkable Y (zero allocation). */
  public getWalkableY(x: number, currentY: number, z: number): number {
    return this.getWalkableHeightToRef(x, currentY, z, this.tmpWaterSurf).y;
  }

  /** Returns water depth (> 0 if submerged in ocean below waterLevel, 0 if dry land or on bridge deck). Zero-GC. */
  public getWaterDepthAt(x: number, currentY: number, z: number): number {
    const surf = this.getWalkableHeightToRef(x, currentY, z, this.tmpWaterSurf);
    if (surf.onBridge) return 0;
    return Math.max(0, this.waterLevel - surf.y);
  }

  public getGroundHeightOnly(x: number, z: number): number {
    const fx = ((x + MAP_HALF) / MAP_SIZE) * this.gridRes;
    const fz = ((z + MAP_HALF) / MAP_SIZE) * this.gridRes;
    const ix = Math.max(0, Math.min(this.gridRes - 1, Math.floor(fx)));
    const iz = Math.max(0, Math.min(this.gridRes - 1, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - ix));
    const tz = Math.max(0, Math.min(1, fz - iz));
    const stride = this.gridRes + 1;
    const h00 = this.heightGrid[iz * stride + ix];
    const h10 = this.heightGrid[iz * stride + ix + 1];
    const h01 = this.heightGrid[(iz + 1) * stride + ix];
    const h11 = this.heightGrid[(iz + 1) * stride + ix + 1];
    const h0 = h00 + (h10 - h00) * tx;
    const h1 = h01 + (h11 - h01) * tx;
    return h0 + (h1 - h0) * tz;
  }

  /** Smooth arched Armored Bridge deck + flush approach aprons across all 6 archipelago bridges! */
  public getBridgeDeckHeight(x: number, z: number): number {
    let best = -999;
    for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
      const b = ARCHIPELAGO_BRIDGES[bi];
      if (this.nukedIslandIds.size > 0 && (this.nukedIslandIds.has(b.from) || this.nukedIslandIds.has(b.to))) continue;
      const dx = x - b.cx;
      const dz = z - b.cz;
      const maxR = b.halfSpan + 10;
      if (Math.abs(dx) > maxR || Math.abs(dz) > maxR) continue;
      const lx = dx * b.cos - dz * b.sin;
      const lz = dx * b.sin + dz * b.cos;
      const h = this.evalBridgeAtLocal(b, Math.abs(lx), Math.abs(lz));
      if (h > best) best = h;
    }
    return best;
  }

  public getNormalAtToRef(x: number, z: number, out: Vector3, refY?: number): Vector3 {
    const groundH = this.getGroundHeightOnly(x, z);
    for (let bi = 0; bi < ARCHIPELAGO_BRIDGES.length; bi++) {
      const b = ARCHIPELAGO_BRIDGES[bi];
      if (this.nukedIslandIds.size > 0 && (this.nukedIslandIds.has(b.from) || this.nukedIslandIds.has(b.to))) continue;
      const dx = x - b.cx;
      const dz = z - b.cz;
      const maxR = b.halfSpan + 10;
      if (Math.abs(dx) > maxR || Math.abs(dz) > maxR) continue;
      const lx = dx * b.cos - dz * b.sin;
      const lz = dx * b.sin + dz * b.cos;
      const alx = Math.abs(lx);
      const bridgeH = this.evalBridgeAtLocal(b, alx, Math.abs(lz));
      if (bridgeH > -500 && bridgeH > groundH + 0.05) {
        const onThisBridge = refY === undefined || alx >= b.halfSpan - 3.5 || refY >= bridgeH - 2.0;
        if (onThisBridge) {
          let dhDlx = 0;
          const sign = lx >= 0 ? 1 : -1;
          if (alx <= b.halfSpan) {
            dhDlx = -sign * b.crownLift * ((Math.PI * 0.5) / b.halfSpan) * Math.sin((alx / b.halfSpan) * Math.PI * 0.5);
          } else {
            dhDlx = -sign * (0.16 / 7.5);
          }
          const nx = -dhDlx * b.cos;
          const nz = dhDlx * b.sin;
          return out.set(nx, 1, nz).normalize();
        }
      }
    }

    const eps = 1.4;
    const hL = this.getGroundHeightOnly(x - eps, z);
    const hR = this.getGroundHeightOnly(x + eps, z);
    const hD = this.getGroundHeightOnly(x, z - eps);
    const hU = this.getGroundHeightOnly(x, z + eps);
    return out.set(hL - hR, 2 * eps, hD - hU).normalize();
  }

  public getNormalAt(x: number, z: number): Vector3 {
    return this.getNormalAtToRef(x, z, new Vector3());
  }

  private createTerrainMesh(): void {
    const vertCount = this.heightGrid.length;
    for (let i = 0; i < vertCount; i++) {
      this.terrainPositions[i * 3 + 1] = this.heightGrid[i];
    }

    VertexData.ComputeNormals(this.terrainPositions, this.terrainIndices, this.terrainNormals);
    if (this.terrainNormals[1] < 0) {
      throw new Error('Terrain winding inverted: normal.y must be positive!');
    }

    // Rasterize island road segments directly into a 512x512 Uint8Array (zero Canvas2D / zero Skia getImageData GPU readback stall)
    const roadBuf = this.roadRasterBuf;
    roadBuf.fill(0);
    const pxPerM = 511 / MAP_SIZE;
    const mPerPx = MAP_SIZE / 511;
    for (let i = 0; i < this.roadSegments.length; i++) {
      const [x1, z1, x2, z2, width] = this.roadSegments[i];
      const sx1 = ((x1 + MAP_HALF) / MAP_SIZE) * 511;
      const sy1 = (1 - (z1 + MAP_HALF) / MAP_SIZE) * 511;
      const sx2 = ((x2 + MAP_HALF) / MAP_SIZE) * 511;
      const sy2 = (1 - (z2 + MAP_HALF) / MAP_SIZE) * 511;
      const coreM = width * 0.65;
      const featherM = 3.2;
      const outerM = coreM + featherM;
      const padPx = outerM * pxPerM + 1.5;
      const minX = Math.max(0, Math.floor(Math.min(sx1, sx2) - padPx));
      const maxX = Math.min(511, Math.ceil(Math.max(sx1, sx2) + padPx));
      const minY = Math.max(0, Math.floor(Math.min(sy1, sy2) - padPx));
      const maxY = Math.min(511, Math.ceil(Math.max(sy1, sy2) + padPx));
      const sdx = sx2 - sx1;
      const sdy = sy2 - sy1;
      const segLenSq = sdx * sdx + sdy * sdy;
      const invSegLenSq = segLenSq > 1e-6 ? 1 / segLenSq : 0;
      const invFeather = 1 / featherM;

      for (let py = minY; py <= maxY; py++) {
        const row = py * 512;
        const dy1 = py - sy1;
        for (let px = minX; px <= maxX; px++) {
          const dx1 = px - sx1;
          let t = (dx1 * sdx + dy1 * sdy) * invSegLenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dpx = dx1 - sdx * t;
          const dpy = dy1 - sdy * t;
          const distM = Math.hypot(dpx, dpy) * mPerPx;
          if (distM < outerM) {
            const lin = distM <= coreM ? 1 : 1 - (distM - coreM) * invFeather;
            const sw = lin * lin * (3 - 2 * lin);
            const val = (sw * 255 + 0.5) | 0;
            if (val > roadBuf[row + px]) {
              roadBuf[row + px] = val;
            }
          }
        }
      }
    }

    const splatBytes = this.splatBytes;
    const ruAf = ACTIVE_MAP.ruAirfield;
    const cosRu = Math.cos(ruAf.rotY);
    const sinRu = Math.sin(ruAf.rotY);
    const hqList = [HQ_SPAWNS.US, HQ_SPAWNS.RU];
    const objConc = OBJECTIVES.map((o) => {
      const rLim = o.id === 'D' ? 54 : 30;
      const rCore = o.id === 'D' ? 38 : 18;
      return { x: o.x, z: o.z, rLim, rLimSq: rLim * rLim, rCore, invBand: 1 / (rLim - rCore), weight: o.id === 'D' ? 1.0 : 0.65 };
    });

    for (let py = 0; py < 512; py++) {
      const vz = (1 - py / 511 - 0.5) * MAP_SIZE;
      const rowOff = py * 512;
      for (let px = 0; px < 512; px++) {
        const vx = (px / 511 - 0.5) * MAP_SIZE;
        const gy = this.getGroundHeightOnly(vx, vz);
        const flatIdx = rowOff + px;
        const idx = flatIdx * 4;
        const roadByte = gy > 1.2 ? roadBuf[flatIdx] : 0;
        const mud = gy > -1.0 && gy < 2.8 ? Math.max(0, Math.min(1, 1 - Math.abs(gy - 0.8) / 2.2)) : 0;
        let conc = 0;
        if (gy > 2.5) {
          for (let oi = 0; oi < objConc.length; oi++) {
            const o = objConc[oi];
            const dx = vx - o.x;
            const dz = vz - o.z;
            const dSq = dx * dx + dz * dz;
            if (dSq < o.rLimSq) {
              const distO = Math.sqrt(dSq);
              const w = (1 - Math.max(0, (distO - o.rCore) * o.invBand)) * o.weight;
              if (w > conc) conc = w;
            }
          }
          for (let hi = 0; hi < 2; hi++) {
            const hq = hqList[hi];
            const dx = vx - hq.x;
            const dz = vz - hq.z;
            const dSq = dx * dx + dz * dz;
            if (dSq < 1296) {
              const w = (1 - Math.max(0, (Math.sqrt(dSq) - 22) / 14)) * 0.82;
              if (w > conc) conc = w;
            }
          }
          const dxR = vx - ruAf.x;
          const dzR = vz - ruAf.z;
          if (Math.abs(dxR) < 72 && Math.abs(dzR) < 72) {
            const rlx = dxR * cosRu - dzR * sinRu;
            const rlz = dxR * sinRu + dzR * cosRu;
            const rox = Math.max(0, Math.abs(rlx) - 10);
            const roz = Math.max(0, Math.abs(rlz) - 48);
            const dRuSq = rox * rox + roz * roz;
            if (dRuSq < 100) {
              const w = (1 - Math.sqrt(dRuSq) / 10) * 0.86;
              if (w > conc) conc = w;
            }
          }
        }

        this.roadMaskData[flatIdx] = roadByte;
        splatBytes[idx] = roadByte;
        splatBytes[idx + 1] = Math.round(mud * 255);
        splatBytes[idx + 2] = Math.round(conc * 255);
        splatBytes[idx + 3] = 255;
      }
    }

    const ta = ACTIVE_MAP.atmosphere.terrainAlbedo;
    if (this.terrainMesh && this.terrainMat && this.splatTex) {
      this.terrainMesh.updateVerticesData(VertexBuffer.PositionKind, this.terrainPositions);
      this.terrainMesh.updateVerticesData(VertexBuffer.NormalKind, this.terrainNormals);
      this.terrainMesh.unfreezeWorldMatrix();
      this.terrainMesh.refreshBoundingInfo();
      this.terrainMesh.freezeWorldMatrix();
      this.splatTex.update(splatBytes);
      this.terrainMat.albedoColor.set(ta[0], ta[1], ta[2]);
      this.splatPlugin.syncBiomeFromActiveMap();
      this.splatPlugin.resetCraters();
      return;
    }

    const vd = new VertexData();
    vd.positions = this.terrainPositions;
    vd.indices = this.terrainIndices;
    vd.normals = this.terrainNormals;
    vd.uvs = this.terrainUvs;

    const mesh = new Mesh('archipelago_terrain', this.scene);
    vd.applyToMesh(mesh, true);
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();

    const splatTex = RawTexture.CreateRGBATexture(splatBytes, 512, 512, this.scene, false, true, Texture.BILINEAR_SAMPLINGMODE);
    splatTex.name = 'terrain_splat_mask';
    splatTex.wrapU = Texture.CLAMP_ADDRESSMODE;
    splatTex.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.splatTex = splatTex;

    const mat = new PBRMaterial('caspian_terrain_pbr', this.scene);
    mat.albedoTexture = this.assets.textures.grassDiff;
    mat.bumpTexture = this.assets.textures.grassNor;
    mat.bumpTexture.level = 0.86;
    mat.metallic = 0.0;
    mat.roughness = 0.96;
    mat.specularIntensity = 0.12;
    mat.environmentIntensity = 0.56;
    mat.albedoColor = new Color3(ta[0], ta[1], ta[2]);
    mat.maxSimultaneousLights = 2;

    const causticsTex = this.causticsTex ?? (this.causticsTex = this.createCausticsTexture());

    this.splatPlugin = new BattlefieldTerrainPlugin(
      mat,
      this.assets.textures.mudDiff,
      this.assets.textures.asphaltDiff,
      this.assets.textures.cliffDiff,
      splatTex,
      causticsTex
    );

    mesh.material = mat;
    this.terrainMat = mat;
    this.terrainMesh = mesh;
  }

  /** Pre-bakes a 128x128 seamless periodic Worley/Voronoi underwater caustic web texture in ~1ms! */
  private createCausticsTexture(): RawTexture {
    const S = 128;
    const data = new Uint8Array(S * S * 4);

    // 8x8 periodic jittered Voronoi feature grid -> 100% seamless tileable caustic filaments!
    const G = 8;
    const ptsX = new Float32Array(G * G);
    const ptsY = new Float32Array(G * G);
    let seed = 49157;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let cy = 0; cy < G; cy++) {
      for (let cx = 0; cx < G; cx++) {
        ptsX[cy * G + cx] = cx + 0.14 + rnd() * 0.72;
        ptsY[cy * G + cx] = cy + 0.14 + rnd() * 0.72;
      }
    }

    for (let py = 0; py < S; py++) {
      const gy = (py / S) * G;
      const iy = Math.floor(gy);
      for (let px = 0; px < S; px++) {
        const gx = (px / S) * G;
        const ix = Math.floor(gx);
        let d1Sq = 99;
        let d2Sq = 99;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = (iy + oy + G) & (G - 1);
          const wrapY = iy + oy < 0 ? -G : iy + oy >= G ? G : 0;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = (ix + ox + G) & (G - 1);
            const wrapX = ix + ox < 0 ? -G : ix + ox >= G ? G : 0;
            const dx = gx - (ptsX[ny * G + nx] + wrapX);
            const dy = gy - (ptsY[ny * G + nx] + wrapY);
            const dSq = dx * dx + dy * dy;
            if (dSq < d1Sq) {
              d2Sq = d1Sq;
              d1Sq = dSq;
            } else if (dSq < d2Sq) {
              d2Sq = dSq;
            }
          }
        }
        // Sharp luminous ridge along Voronoi cell boundaries (F2 - F1 -> 0)
        const edge = Math.max(0, 1 - (Math.sqrt(d2Sq) - Math.sqrt(d1Sq)) / 0.24);
        const ridge = Math.pow(edge, 2.1);
        const v = Math.min(255, Math.round(ridge * 255));
        const idx = (py * S + px) * 4;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
        data[idx + 3] = 255;
      }
    }
    const tex = RawTexture.CreateRGBATexture(data, S, S, this.scene, true, true, Texture.TRILINEAR_SAMPLINGMODE);
    tex.name = 'bf_caustics_tex';
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    return tex;
  }

  /** Pre-bakes a 256x256 seamless periodic Sobel ocean ripple normal map + wave foam crest height in alpha (~5ms)! */
  private createWaterRippleNormalMap(): RawTexture {
    const S = 256;
    const h = new Float32Array(S * S);
    const twoPi = Math.PI * 2;
    // 10 periodic directional capillary & chop wave octaves (integer cycles -> exact seamless wrap!)
    const waves: [number, number, number, number][] = [
      [2, 1, 0.32, 0.4],
      [-1, 3, 0.26, 1.7],
      [3, -2, 0.22, 2.9],
      [4, 3, 0.16, 0.8],
      [-5, 2, 0.14, 4.1],
      [3, 6, 0.12, 2.2],
      [-6, -4, 0.10, 5.3],
      [8, -5, 0.08, 1.1],
      [-9, 7, 0.065, 3.6],
      [11, 9, 0.05, 0.2],
    ];
    for (let py = 0; py < S; py++) {
      const v = (py / S) * twoPi;
      for (let px = 0; px < S; px++) {
        const u = (px / S) * twoPi;
        let val = 0;
        for (let k = 0; k < waves.length; k++) {
          const [fx, fy, amp, ph] = waves[k];
          val += Math.sin(u * fx + v * fy + ph) * amp;
        }
        h[py * S + px] = val;
      }
    }

    const data = new Uint8Array(S * S * 4);
    const strength = 0.56;
    for (let py = 0; py < S; py++) {
      const ym = (py - 1 + S) & (S - 1);
      const yp = (py + 1) & (S - 1);
      for (let px = 0; px < S; px++) {
        const xm = (px - 1 + S) & (S - 1);
        const xp = (px + 1) & (S - 1);
        const dx =
          (h[ym * S + xp] + 2 * h[py * S + xp] + h[yp * S + xp]) -
          (h[ym * S + xm] + 2 * h[py * S + xm] + h[yp * S + xm]);
        const dy =
          (h[yp * S + xm] + 2 * h[yp * S + px] + h[yp * S + xp]) -
          (h[ym * S + xm] + 2 * h[ym * S + px] + h[ym * S + xp]);
        const nx = -dx * strength;
        const ny = -dy * strength;
        const nz = 1.0;
        const inv = 1.0 / Math.hypot(nx, ny, nz);
        const idx = (py * S + px) * 4;
        data[idx] = Math.round((nx * inv * 0.5 + 0.5) * 255);
        data[idx + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
        data[idx + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
        const hNorm = Math.max(0, Math.min(1, h[py * S + px] * 0.36 + 0.5));
        data[idx + 3] = Math.round(hNorm * 255);
      }
    }
    // RawTexture uploads straight RGBA bytes with ZERO HTML5 2D-canvas alpha premultiplication
    // (eliminates wave-trough zeroed RGB normal blotches across the ocean!).
    const tex = RawTexture.CreateRGBATexture(data, S, S, this.scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
    tex.name = 'bf_water_ripple_nor';
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.anisotropicFilteringLevel = 4;
    return tex;
  }

  /**
   * Distant Outer-Archipelago Volcanic Silhouette Islets ringing the far open ocean (1250m–2250m out):
   * Deeply grounded at -16.0m below sea level so zero islets ever appear to float above the ocean horizon!
   * Renders in 1 single merged draw call with frozen matrix!
   */
  private createHorizonSkirt(): void {
    const ht = ACTIVE_MAP.atmosphere.horizonIsletTint;
    if (this.horizonSkirtMesh && this.horizonSkirtMat) {
      this.horizonSkirtMat.unfreeze();
      this.horizonSkirtMat.albedoColor.set(ht[0], ht[1], ht[2]);
      return;
    }

    const outerIslets: { x: number; z: number; rx: number; rz: number; h: number; rot: number }[] = [
      { x: -1620, z: -1240, rx: 460, rz: 265, h: 68, rot: 0.42 },
      { x: -1760, z: 260, rx: 430, rz: 295, h: 58, rot: -0.35 },
      { x: -1320, z: 1540, rx: 490, rz: 275, h: 76, rot: 0.18 },
      { x: 300, z: 1740, rx: 500, rz: 280, h: 72, rot: -0.22 },
      { x: 1580, z: 1380, rx: 450, rz: 285, h: 80, rot: 0.55 },
      { x: 1790, z: -190, rx: 435, rz: 300, h: 62, rot: -0.48 },
      { x: 1410, z: -1540, rx: 470, rz: 270, h: 74, rot: 0.28 },
      { x: -240, z: -1720, rx: 520, rz: 265, h: 60, rot: -0.15 },
    ];

    const parts: Mesh[] = [];
    const segU = 32;
    const segV = 12;
    for (let k = 0; k < outerIslets.length; k++) {
      const isl = outerIslets[k];
      const cosR = Math.cos(isl.rot);
      const sinR = Math.sin(isl.rot);
      const pos: number[] = [];
      const uvs: number[] = [];
      const idx: number[] = [];
      for (let iv = 0; iv <= segV; iv++) {
        const ringT = iv / segV;
        for (let iu = 0; iu <= segU; iu++) {
          const ang = (iu / segU) * Math.PI * 2;
          const coastWobble =
            0.84 +
            0.14 * Math.sin(ang * 2 + k * 1.4) +
            0.10 * Math.cos(ang * 3 - k * 2.1) +
            0.05 * Math.sin(ang * 5 + k * 0.9);
          const localX = Math.cos(ang) * isl.rx * ringT * coastWobble;
          const localZ = Math.sin(ang) * isl.rz * ringT * coastWobble;
          const falloff = Math.pow(Math.max(0, 1 - ringT * ringT), 1.45);
          const nx = localX / isl.rx;
          const nz = localZ / isl.rz;
          const ridgeA = Math.exp(-((nx + 0.28) * (nx + 0.28) * 5.6 + (nz - 0.10) * (nz - 0.10) * 9.5));
          const ridgeB = 0.72 * Math.exp(-((nx - 0.30) * (nx - 0.30) * 6.8 + (nz + 0.14) * (nz + 0.14) * 8.2));
          const ridgeC = 0.54 * Math.exp(-((nx - 0.02) * (nx - 0.02) * 9.5 + (nz + 0.26) * (nz + 0.26) * 10.5));
          const cragNoise =
            0.16 * Math.abs(Math.sin(nx * 6.4 + nz * 4.2 + k * 1.9)) +
            0.09 * Math.sin(nx * 13.0 - nz * 11.0 + k * 3.1) +
            0.05 * Math.cos(nx * 21.0 + nz * 17.0 - k * 1.3);
          const profile = (0.22 * falloff + (ridgeA + ridgeB + ridgeC) * 0.68 + cragNoise * falloff) * (1 - Math.pow(ringT, 3.2));
          // Deeply anchored at -16.0m below sea level so distant silhouettes stay firmly rooted in the ocean!
          const ly = -16.0 + (isl.h + 7.5) * 1.30 * Math.max(0, profile);
          const wx = isl.x + localX * cosR - localZ * sinR;
          const wz = isl.z + localX * sinR + localZ * cosR;
          pos.push(wx, ly, wz);
          uvs.push(localX * 0.014, localZ * 0.014);
        }
      }
      for (let iv = 0; iv < segV; iv++) {
        for (let iu = 0; iu < segU; iu++) {
          const a = iv * (segU + 1) + iu;
          const b = a + 1;
          const c = a + (segU + 1);
          const d = c + 1;
          idx.push(a, b, c);
          idx.push(b, d, c);
        }
      }
      const nrm: number[] = [];
      VertexData.ComputeNormals(pos, idx, nrm);
      const vd = new VertexData();
      vd.positions = pos;
      vd.indices = idx;
      vd.normals = nrm;
      vd.uvs = uvs;
      const m = new Mesh(`horizon_islet_${k}`, this.scene);
      vd.applyToMesh(m, false);
      parts.push(m);
    }

    const skirt = Mesh.MergeMeshes(parts, true, true, undefined, false, false)!;
    skirt.name = 'archipelago_horizon_islets';

    const skirtMat = new PBRMaterial('caspian_horizon_pbr', this.scene);
    skirtMat.albedoTexture = this.assets.textures.cliffDiff;
    skirtMat.bumpTexture = this.assets.textures.cliffNor;
    skirtMat.bumpTexture.level = 0.72;
    skirtMat.albedoColor = new Color3(ht[0], ht[1], ht[2]);
    skirtMat.metallic = 0.0;
    skirtMat.roughness = 0.97;
    skirtMat.specularIntensity = 0.06;
    skirtMat.environmentIntensity = 0.44;
    skirtMat.maxSimultaneousLights = 2;
    skirt.material = skirtMat;
    skirt.receiveShadows = false;
    skirt.isPickable = false;
    skirt.freezeWorldMatrix();
    this.horizonSkirtMat = skirtMat;
    this.horizonSkirtMesh = skirt;
  }

  /**
   * Physically-inspired Rayleigh + Directional Mie Atmospheric Sky Dome:
   * - Biome-adaptive palette (Golden-Hour Volcanic / Crisp Arctic Polar / Crimson Desert Sunset)
   * - Fast 3-octave sun-marching volumetric self-shadowed cumulus clouds with silver lining + wispy cirrus streaks
   * - Crisp optical solar disk & cold-sky FLIR thermal override (uThermal)
   */
  private createSkyDome(): void {
    Effect.ShadersStore['bfSkyVertexShader'] = `
      precision highp float;
      attribute vec3 position;
      uniform mat4 worldViewProjection;
      varying vec3 vDir;
      void main(void) {
        vDir = normalize(position);
        gl_Position = worldViewProjection * vec4(position, 1.0);
      }
    `;

    Effect.ShadersStore['bfSkyFragmentShader'] = `
      precision highp float;
      varying vec3 vDir;
      uniform vec3 sunDir;
      uniform float time;
      uniform float uThermal;
      uniform float uUnderwater;
      uniform float uSpaceFactor;
      uniform float uJupiterApproach;
      uniform vec3 uJupiterDir;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMidCool;
      uniform vec3 uSkyMidWarm;
      uniform vec3 uSkyAntiHorizon;
      uniform vec3 uSkySunHorizon;
      uniform vec3 uSkyGlowTint;
      uniform vec3 uSkyCloudLit;
      uniform vec3 uSkyCloudShadow;
      uniform vec3 uSkyFogMatch;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 3; i++) {
          v += a * noise(p);
          p = m * p * 2.04;
          a *= 0.5;
        }
        return v;
      }

      vec3 starLayer(vec2 uv, float densityThresh, float sizeRad, float t) {
        vec2 cell = floor(uv);
        vec2 f = fract(uv);
        float h = hash(cell);
        if (h < densityThresh) return vec3(0.0);
        vec2 pos = vec2(hash(cell + vec2(13.7, 29.1)), hash(cell + vec2(71.3, 5.9))) * 0.72 + 0.14;
        float d = length(f - pos);
        float core = smoothstep(sizeRad, sizeRad * 0.12, d);
        float twinkle = 0.72 + 0.28 * sin(t * (1.8 + h * 4.5) + h * 62.8);
        float bright = pow((h - densityThresh) / max(0.001, 1.0 - densityThresh), 1.45) * twinkle;
        vec3 tint = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.90, 0.74), hash(cell + vec2(41.2, 17.8)));
        return tint * core * bright;
      }

      void main(void) {
        vec3 dir = normalize(vDir);
        float y = clamp(dir.y, 0.0, 1.0);
        float sf = clamp(uSpaceFactor, 0.0, 1.0);

        if (uThermal > 0.5) {
          vec3 flirHorizon = vec3(0.20, 0.205, 0.21);
          vec3 flirMidSky  = vec3(0.075, 0.078, 0.082);
          vec3 flirZenith  = vec3(0.022, 0.023, 0.025);
          vec3 flirSky = mix(flirHorizon, flirMidSky, smoothstep(0.0, 0.14, y));
          flirSky = mix(flirSky, flirZenith, smoothstep(0.10, 0.58, y));
          if (dir.y > 0.02) {
            vec2 cloudUv = dir.xz / (dir.y + 0.15) * 1.35 + vec2(time * 0.007, time * 0.003);
            float c1 = fbm(cloudUv);
            float cloudBand = smoothstep(0.45, 0.80, c1) * smoothstep(0.02, 0.18, dir.y);
            flirSky = mix(flirSky, vec3(0.21, 0.215, 0.22), cloudBand * 0.48);
          }
          gl_FragColor = vec4(flirSky, 1.0);
          return;
        }

        // Seamless deep cerulean pelagic water backdrop when camera is submerged (exact linear match to underwater fog!)
        if (uUnderwater > 0.5) {
          vec3 abyssCol = vec3(0.010, 0.068, 0.118);
          vec3 midCol   = vec3(0.018, 0.118, 0.190);
          vec3 snellCol = vec3(0.14, 0.44, 0.54);
          vec3 uCol = mix(abyssCol, midCol, smoothstep(-0.28, 0.05, dir.y));
          uCol = mix(uCol, snellCol, smoothstep(0.18, 0.78, dir.y));
          gl_FragColor = vec4(uCol, 1.0);
          return;
        }

        vec3 L = normalize(sunDir);
        float sunDot = max(dot(dir, L), 0.0);
        float sunAz = clamp(dot(normalize(vec3(dir.x, 0.0, dir.z) + vec3(0.0001)), normalize(vec3(L.x, 0.0, L.z))), -1.0, 1.0);
        float sunSide = sunAz * 0.5 + 0.5;

        // Biome-driven Sun-coupled Rayleigh + directional Mie horizon, darkening seamlessly into deep outer space!
        vec3 spaceBlack    = vec3(0.002, 0.004, 0.012);
        vec3 spaceDeepBlue = vec3(0.009, 0.022, 0.058);
        vec3 spaceLimbCol  = vec3(0.13, 0.38, 0.82);

        vec3 zenithCol     = mix(uSkyZenith, spaceBlack, smoothstep(0.0, 0.72, sf));
        vec3 midSkyCol     = mix(mix(uSkyMidCool, uSkyMidWarm, sunSide), mix(spaceDeepBlue, spaceBlack, smoothstep(0.35, 0.95, sf)), smoothstep(0.05, 0.88, sf));
        vec3 horizonCol    = mix(mix(uSkyAntiHorizon, uSkySunHorizon, pow(sunSide, 1.45)), spaceLimbCol, smoothstep(0.15, 0.95, sf));

        vec3 sky = mix(horizonCol, midSkyCol, smoothstep(0.0, mix(0.26, 0.14, sf), y));
        sky = mix(sky, zenithCol, smoothstep(mix(0.18, 0.07, sf), mix(0.82, 0.36, sf), y));

        // Thin glowing electric-blue Earth atmospheric limb when viewing from high near-space altitude!
        // Fade out once deep in Jupiter's orbit (inside Odyssey 9 at uJupiterApproach -> 1.0).
        float deepJupOrbit = smoothstep(0.84, 0.99, uJupiterApproach);
        if (sf > 0.05 && deepJupOrbit < 0.99) {
          float limbBand = exp(-abs(dir.y + 0.015) * mix(10.0, 22.0, sf)) * sf * (1.0 - deepJupOrbit);
          sky += vec3(0.16, 0.46, 0.92) * limbBand * 0.42;
        }

        float atmosMult = (1.0 - sf * 0.78) * (1.0 - deepJupOrbit);
        float horizonGlow = exp(-y * 5.2) * pow(sunSide, 2.2) * atmosMult;
        sky += uSkyGlowTint * horizonGlow * 0.34;
        vec3 sunHalo = uSkySunHorizon * pow(sunDot, 7.0) * 0.17 * atmosMult;
        vec3 sunGlow = uSkyCloudLit * pow(sunDot, 34.0) * 0.32 * (1.0 - sf * 0.45) * (1.0 - deepJupOrbit * 0.85);
        vec3 sunCore = vec3(1.0, 0.98, 0.94) * smoothstep(0.99982, 0.99995, sunDot) * (2.2 + sf * 1.4) * (1.0 - deepJupOrbit * 0.65);
        sky += sunHalo + sunGlow + sunCore;

        // Crisp multi-layer twinkling starfield emerging as the sky darkens into outer space!
        float starHorizMask = mix(smoothstep(-0.02, 0.16, dir.y), 1.0, deepJupOrbit);
        if (sf > 0.10 && starHorizMask > 0.01) {
          float starVis = smoothstep(0.10, 0.76, sf) * starHorizMask * (1.0 - smoothstep(0.985, 0.999, sunDot));
          if (starVis > 0.01) {
            float phi = atan(dir.x, dir.z);
            float theta = asin(clamp(dir.y, -1.0, 1.0));
            vec2 sUv1 = vec2(phi * 28.0, theta * 28.0);
            vec2 sUv2 = vec2(phi * 58.0 + 19.3, theta * 58.0 + 7.1);
            vec3 stars = starLayer(sUv1, 0.945, 0.14, time) * 1.35 + starLayer(sUv2, 0.925, 0.12, time) * 0.85;
            sky += stars * starVis;
          }
        }

        // Fade clouds out above the troposphere and branch-skip the entire fbm cloud loop in space!
        float cloudFade = (1.0 - smoothstep(0.16, 0.62, sf)) * (1.0 - deepJupOrbit);
        if (dir.y > 0.015 && cloudFade > 0.01) {
          // 1. Lightweight high-altitude wispy cirrus streaks (1 noise eval!)
          vec2 cirrusUv = dir.xz / (dir.y + 0.26) * vec2(0.95, 2.2) + vec2(time * 0.004, time * 0.002);
          float cir = noise(cirrusUv * 1.4) * noise(cirrusUv * 3.1 + vec2(2.4, -1.3));
          float cirMask = smoothstep(0.32, 0.66, cir) * smoothstep(0.04, 0.28, dir.y) * 0.32 * cloudFade;
          vec3 cirCol = mix(uSkyAntiHorizon * 1.18, uSkyCloudLit, pow(sunSide, 1.6));
          sky = mix(sky, cirCol, cirMask);

          // 2. Volumetric cumulus layer with sun-marching self-shadowing & silver lining!
          vec2 cloudUv = dir.xz / (dir.y + 0.15) * 1.32 + vec2(time * 0.007, time * 0.003);
          float c1 = fbm(cloudUv);
          float c2 = noise(cloudUv * 3.2 - vec2(time * 0.005, 0.0));
          float rawDens = c1 * 0.74 + c2 * 0.28;
          float cloudDensity = smoothstep(0.42, 0.76, rawDens);

          float cSun = fbm(cloudUv + L.xz * 0.072);
          float selfShadow = clamp(1.0 - smoothstep(0.36, 0.78, cSun) * 0.84, 0.14, 1.0);
          float silverLining = pow(sunDot, 6.0) * (1.0 - cloudDensity * 0.65) * 0.55;

          float horizonFade = smoothstep(0.015, 0.17, dir.y);
          vec3 cloudShadow = mix(uSkyCloudShadow, uSkyCloudShadow * 1.18 + uSkyGlowTint * 0.18, sunSide * 0.55);
          vec3 cloudLit    = uSkyCloudLit + uSkyGlowTint * (pow(sunDot, 4.0) + silverLining);
          vec3 cloudCol    = mix(cloudShadow, cloudLit, clamp(selfShadow * 0.78 + c2 * 0.24, 0.0, 1.0));
          sky = mix(sky, cloudCol, cloudDensity * horizonFade * 0.84 * cloudFade);
        }

        // Apply Earth-ocean horizon fog blend BEFORE Jupiter (and fade it out in deep Jupiter orbit!)
        if (deepJupOrbit < 0.99) {
          vec3 fogMatchBase = mix(uSkyFogMatch * 0.94, uSkyFogMatch * 1.05, sunSide * 0.55);
          vec3 fogMatch = mix(fogMatchBase, vec3(0.025, 0.075, 0.17), smoothstep(0.15, 0.92, sf));
          float earthHorizBlend = (1.0 - smoothstep(-0.04, 0.11, dir.y)) * (1.0 - deepJupOrbit);
          sky = mix(sky, fogMatch, earthHorizBlend);
        } else {
          // Pure abyssal outer-space backdrop everywhere outside Odyssey 9's panoramic viewport
          sky = mix(sky, spaceBlack, (1.0 - smoothstep(-0.18, 0.05, dir.y)) * 0.75);
        }

        // Giant Looming Shadowed Jupiter directly inside the celestial sky dome (ZERO floating 3D ball!)
        if (uJupiterApproach > 0.005) {
          vec3 jDir = normalize(uJupiterDir);
          float jDot = dot(dir, jDir);
          float jAngR = mix(0.26, 0.72, uJupiterApproach);
          float jCosEdge = cos(jAngR);
          // Brooding eclipse shadow penumbra darkens the surrounding sky dome!
          float penumbra = smoothstep(cos(jAngR * 1.65), jCosEdge, jDot) * (0.48 + 0.44 * uJupiterApproach);
          sky *= (1.0 - penumbra * 0.72);
          if (jDot > jCosEdge - 0.05) {
            vec3 refUp = abs(jDir.y) > 0.92 ? vec3(0.0, 0.0, 1.0) : vec3(0.14, 1.0, 0.04);
            vec3 jUp = normalize(refUp - jDir * dot(refUp, jDir));
            vec3 jRight = normalize(cross(jUp, jDir));
            vec3 rel = dir - jDir * jDot;
            float sinR = max(0.001, sin(jAngR));
            vec2 disc = vec2(dot(rel, jRight), dot(rel, jUp)) / sinR;
            float r2 = dot(disc, disc);
            float discMask = 1.0 - smoothstep(0.955, 1.005, r2);
            float rimRing = smoothstep(0.74, 0.975, r2) * (1.0 - smoothstep(0.975, 1.065, r2));
            vec3 sunTang = normalize(L - jDir * dot(L, jDir) + vec3(0.0, 0.35, 0.0));
            float sunCrescent = clamp(dot(normalize(rel + vec3(1e-5)), sunTang) * 0.55 + 0.58, 0.22, 1.0);
            if (discMask > 0.001) {
              float zSph = sqrt(max(0.0, 1.0 - min(1.0, r2)));
              float lat = asin(clamp(disc.y, -1.0, 1.0));
              float lon = atan(disc.x, max(0.05, zSph)) + time * 0.012;
              float turb = fbm(vec2(lon * 2.4, lat * 4.2)) * 0.14;
              float bandWave = sin((lat + turb) * 19.0) * 0.5 + 0.5;
              float fineBand = sin(lat * 38.0 - turb * 2.2) * 0.5 + 0.5;
              vec3 shadowDark = vec3(0.015, 0.014, 0.022);
              vec3 shadowUmber = vec3(0.15, 0.082, 0.055);
              vec3 shadowOchre = vec3(0.31, 0.19, 0.125);
              vec3 jCol = mix(shadowDark, shadowUmber, bandWave * 0.78);
              jCol = mix(jCol, shadowOchre, fineBand * 0.46 * (0.35 + 0.65 * sunCrescent));
              // Brooding Great Red Spot storm vortex peering through the dark eclipse!
              vec2 grsD = (disc - vec2(0.22, -0.18)) * vec2(1.0, 1.75);
              float grs = exp(-dot(grsD, grsD) * 24.0);
              jCol = mix(jCol, vec3(0.46, 0.125, 0.052), grs * 0.88);
              float limbLit = pow(1.0 - zSph, 2.2) * sunCrescent;
              jCol *= (0.44 + 0.56 * (0.28 + 0.72 * limbLit));
              jCol += vec3(0.68, 0.30, 0.11) * pow(1.0 - zSph, 3.3) * sunCrescent * 0.76;
              float aboveHoriz = mix(smoothstep(-0.04, 0.08, dir.y), 1.0, deepJupOrbit);
              float skyOpaque = clamp(0.76 + uJupiterApproach * 0.24, 0.0, 1.0) * aboveHoriz;
              sky = mix(sky, jCol, discMask * skyOpaque);
            }
            float rimHoriz = mix(smoothstep(-0.04, 0.08, dir.y), 1.0, deepJupOrbit);
            vec3 coronaCol = vec3(0.95, 0.48, 0.19) * rimRing * sunCrescent * (0.52 + 0.44 * uJupiterApproach) * rimHoriz;
            sky += coronaCol;
          }
        }

        gl_FragColor = vec4(sky, 1.0);
      }
    `;

    const sky = MeshBuilder.CreateSphere('bf_sky_dome', { diameter: 24000, segments: 24 }, this.scene);
    const mat = new ShaderMaterial(
      'bf_sky_mat',
      this.scene,
      { vertex: 'bfSky', fragment: 'bfSky' },
      {
        attributes: ['position'],
        uniforms: [
          'worldViewProjection',
          'sunDir',
          'time',
          'uThermal',
          'uUnderwater',
          'uSpaceFactor',
          'uJupiterApproach',
          'uJupiterDir',
          'uSkyZenith',
          'uSkyMidCool',
          'uSkyMidWarm',
          'uSkyAntiHorizon',
          'uSkySunHorizon',
          'uSkyGlowTint',
          'uSkyCloudLit',
          'uSkyCloudShadow',
          'uSkyFogMatch',
        ],
      }
    );
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.setFloat('time', 0);
    mat.setFloat('uThermal', 0);
    mat.setFloat('uUnderwater', 0);
    mat.setFloat('uSpaceFactor', 0);
    mat.setFloat('uJupiterApproach', 0);
    mat.setVector3('uJupiterDir', new Vector3(0, 0.3, 1));
    sky.material = mat;
    sky.infiniteDistance = true;
    sky.isPickable = false;
    sky.applyFog = false;

    this.skyMat = mat;
    this.skyMesh = sky;
    this.syncSkyAtmosphere();
  }

  private syncSkyAtmosphere(): void {
    if (!this.skyMat) return;
    const a = ACTIVE_MAP.atmosphere;
    this.skyMat.setVector3('sunDir', this.sunDirection);
    this.skyMat.setColor3('uSkyZenith', Color3.FromArray(a.skyZenith));
    this.skyMat.setColor3('uSkyMidCool', Color3.FromArray(a.skyMidCool));
    this.skyMat.setColor3('uSkyMidWarm', Color3.FromArray(a.skyMidWarm));
    this.skyMat.setColor3('uSkyAntiHorizon', Color3.FromArray(a.skyAntiHorizon));
    this.skyMat.setColor3('uSkySunHorizon', Color3.FromArray(a.skySunHorizon));
    this.skyMat.setColor3('uSkyGlowTint', Color3.FromArray(a.skyGlowTint));
    this.skyMat.setColor3('uSkyCloudLit', Color3.FromArray(a.skyCloudLit));
    this.skyMat.setColor3('uSkyCloudShadow', Color3.FromArray(a.skyCloudShadow));
    this.skyMat.setColor3('uSkyFogMatch', Color3.FromArray(a.skyFogMatch));
  }

  /**
   * Next-Gen Archipelago Ocean Surface (1 single GPU draw call spanning ±3800m!):
   * - 4 directional Gerstner/trochoidal vertex swells damped smoothly along sandy beaches & outer apron
   * - Pre-baked 256x256 seamless Sobel ripple normal map sampled in 2 counter-scrolling octaves (faster AND sharper!)
   * - Physical Beer-Lambert depth absorption, true Schlick Fresnel all the way to the shoreline (zero neon cyan band!),
   *   backlit emerald wave-crest subsurface scattering, lacy breaking coastal surf, and true 48.6° Snell's Window underwater!
   */
  private syncWaterAtmosphere(): void {
    if (!this.waterMat) return;
    const a = ACTIVE_MAP.atmosphere;
    this.waterMat.setVector3('sunDir', this.sunDirection);
    this.waterMat.setFloat('uFogDensity', a.fogDensity);
    this.waterMat.setColor3('uWaterDeep', Color3.FromArray(a.waterDeep));
    this.waterMat.setColor3('uWaterMid', Color3.FromArray(a.waterMid));
    this.waterMat.setColor3('uWaterShallow', Color3.FromArray(a.waterShallow));
    this.waterMat.setColor3('uWaterFogMatch', Color3.FromArray(a.waterFogMatch));
    this.waterMat.setColor3('uWaterSkyReflLo', Color3.FromArray(a.waterSkyReflLo));
    this.waterMat.setColor3('uWaterSkyReflHi', Color3.FromArray(a.waterSkyReflHi));
    this.waterMat.setColor3('uWaterSunRefl', Color3.FromArray(a.waterSunRefl));
  }

  private createOceanWater(): void {
    if (!this.waterMat) {
      const rippleNorTex = this.rippleNorTex ?? (this.rippleNorTex = this.createWaterRippleNormalMap());

      Effect.ShadersStore['bfWaterVertexShader'] = `
      precision highp float;
      attribute vec3 position;
      attribute vec2 uv;
      uniform mat4 worldViewProjection;
      uniform mat4 world;
      uniform float time;
      varying vec3 vWorldPos;
      varying float vWaterDepth;
      varying vec2 vSwellSlope;
      varying float vSwellCrest;
      void main(void) {
        vec3 p = position;
        vWaterDepth = uv.x;
        // Damped smoothly along sandy island beaches AND outer apron boundary (zero T-junction seam!)
        float borderDamp = 1.0 - smoothstep(${(MAP_HALF - 24).toFixed(1)}, ${(MAP_HALF + 6).toFixed(1)}, max(abs(p.x), abs(p.z)));
        float swellMask = smoothstep(0.0, 2.4, vWaterDepth) * borderDamp;

        // 4 Directional Gerstner-inspired open-ocean swells with analytical slope & crest height (1.45x ocean swell)
        float ph1 = p.x * 0.072 + p.z * 0.054 + time * 1.38;
        float ph2 = p.x * -0.108 + p.z * 0.092 + time * 1.82;
        float ph3 = p.x * 0.165 - p.z * 0.128 + time * 2.25;
        float ph4 = p.x * -0.046 - p.z * 0.068 + time * 1.05;

        float h = (sin(ph1) * 0.18 + sin(ph2) * 0.11 + sin(ph3) * 0.058 + sin(ph4) * 0.13) * swellMask;
        float dHx = (cos(ph1) * 0.0130 - cos(ph2) * 0.0119 + cos(ph3) * 0.0096 - cos(ph4) * 0.0060) * swellMask;
        float dHz = (cos(ph1) * 0.0097 + cos(ph2) * 0.0101 - cos(ph3) * 0.0074 - cos(ph4) * 0.0088) * swellMask;

        // Subtle horizontal trochoidal chop displacement in open ocean
        p.x += (cos(ph1) * 0.145 - cos(ph2) * 0.087) * swellMask;
        p.z += (cos(ph1) * 0.102 + cos(ph2) * 0.072) * swellMask;
        p.y += h;

        vSwellSlope = vec2(dHx, dHz);
        vSwellCrest = clamp(h * 1.35 + 0.40, 0.0, 1.0);
        vec4 wp = world * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = worldViewProjection * vec4(p, 1.0);
      }
    `;

      Effect.ShadersStore['bfWaterFragmentShader'] = `
      precision highp float;
      varying vec3 vWorldPos;
      varying float vWaterDepth;
      varying vec2 vSwellSlope;
      varying float vSwellCrest;
      uniform vec3 cameraPos;
      uniform vec3 sunDir;
      uniform float time;
      uniform float uThermal;
      uniform float uFogDensity;
      uniform vec3 uWaterDeep;
      uniform vec3 uWaterMid;
      uniform vec3 uWaterShallow;
      uniform vec3 uWaterFogMatch;
      uniform vec3 uWaterSkyReflLo;
      uniform vec3 uWaterSkyReflHi;
      uniform vec3 uWaterSunRefl;
      uniform sampler2D uRippleTex;

      void main(void) {
        // Strictly discard dry island interior fragments -> zero water bleed under beaches or bridges!
        if (vWaterDepth < 0.04) discard;

        vec2 p = vWorldPos.xz;
        float dist = length(cameraPos - vWorldPos);
        float macroFade = 1.0 / (1.0 + dist * 0.0038);
        float microFade = 1.0 / (1.0 + dist * 0.032);

        // Smooth counter-scrolling mipmapped Sobel ripple normal octaves + near-field capillary wind chop (crisp eye-level swimming!)
        float nearCapFade = 1.0 / (1.0 + dist * 0.085);
        vec2 p2 = mat2(0.80, 0.60, -0.60, 0.80) * p;
        vec2 p3 = mat2(-0.50, 0.866, -0.866, -0.50) * p;
        vec4 r1 = texture2D(uRippleTex, p * 0.023 + vec2(time * 0.017, time * 0.024));
        vec4 r2 = texture2D(uRippleTex, p2 * 0.059 - vec2(time * 0.024, -time * 0.019));
        vec4 r3 = texture2D(uRippleTex, p3 * 0.137 + vec2(-time * 0.031, time * 0.027));
        vec4 r4 = texture2D(uRippleTex, p * 0.43 + vec2(time * 0.068, -time * 0.054));

        vec2 n1 = (r1.xy * 2.0 - 1.0) * 0.32 * macroFade;
        vec2 n2r = (r2.xy * 2.0 - 1.0) * 0.24 * macroFade;
        vec2 n2 = vec2(0.80 * n2r.x - 0.60 * n2r.y, 0.60 * n2r.x + 0.80 * n2r.y);
        vec2 n3r = (r3.xy * 2.0 - 1.0) * 0.13 * microFade;
        vec2 n3 = vec2(-0.50 * n3r.x - 0.866 * n3r.y, 0.866 * n3r.x - 0.50 * n3r.y);
        vec2 n4 = (r4.xy * 2.0 - 1.0) * 0.18 * nearCapFade;
        vec3 N = normalize(vec3(
          n1.x + n2.x + n3.x + n4.x - vSwellSlope.x * 5.2,
          1.0,
          n1.y + n2.y + n3.y + n4.y - vSwellSlope.y * 5.2
        ));
        float foamNoise = r2.a * 0.45 + r3.a * 0.35 + r4.a * 0.20;

        vec3 V = normalize(cameraPos - vWorldPos);
        vec3 L = normalize(sunDir);

        // Underwater upward view: TRUE 48.6-degree Snell's Window critical refraction cone + harmonized abyssal fog!
        if (cameraPos.y < -0.10) {
          float cosTheta = clamp(abs(V.y) + (n1.x + n2.y) * 0.20, 0.0, 1.0);
          float snellWin = smoothstep(0.56, 0.74, cosTheta);
          float sunRefr = pow(max(dot(-V, L), 0.0), 12.0) * snellWin;
          vec3 tirCol = mix(vec3(0.012, 0.078, 0.132), vec3(0.032, 0.155, 0.235), clamp(r1.a * 0.6 + r2.a * 0.4, 0.0, 1.0));
          vec3 skyWinCol = mix(vec3(0.14, 0.46, 0.58), vec3(0.72, 0.88, 0.92), smoothstep(0.68, 0.94, cosTheta));
          skyWinCol += uWaterSunRefl * sunRefr * 0.85;
          vec3 underCol = mix(tirCol, skyWinCol, snellWin);
          float uFog = clamp(1.0 - exp(-dist * 0.0145), 0.0, 1.0);
          underCol = mix(underCol, vec3(0.018, 0.118, 0.190), uFog);
          // Stay opaque out to the abyssal fog horizon so ZERO bright sky-slit ever leaks under distant islands!
          gl_FragColor = vec4(underCol, mix(0.98, 0.88, snellWin * (1.0 - uFog)));
          return;
        }

        // Physical Beer-Lambert optical alpha: crystal-translucent sandy shallows -> deep opaque pelagic ocean!
        float beerAlpha = 1.0 - exp(-vWaterDepth * 0.78);
        float edgeAlpha = smoothstep(0.04, 0.38, vWaterDepth) * mix(0.42, 0.99, beerAlpha);

        // Cold thermal FLIR signature for ocean water with crisp wave-slope contrast & marine horizon separation!
        if (uThermal > 0.5) {
          float ndvT = max(dot(N, V), 0.001);
          float fresT = pow(1.0 - ndvT, 3.2);
          float waveSlope = clamp(dot(N, normalize(vec3(L.x, 0.55, L.z))) * 0.5 + 0.5, 0.0, 1.0);
          float swellHi = smoothstep(0.45, 0.92, vSwellCrest) * 0.068 * macroFade;
          float ripple = ((r1.a * 0.55 + r2.a * 0.45) - 0.5) * 0.085 * (0.35 + 0.65 * macroFade);
          vec3 coldWater = vec3(0.042, 0.044, 0.046)
            + vec3(0.058, 0.060, 0.062) * (waveSlope - 0.35) * (0.40 + 0.60 * macroFade)
            + vec3(ripple + swellHi);
          coldWater += vec3(0.048, 0.050, 0.052) * fresT * 0.52;
          float shoreT = (1.0 - smoothstep(0.05, 1.5, vWaterDepth)) * (0.45 + 0.55 * foamNoise);
          coldWater += vec3(0.095, 0.098, 0.10) * shoreT;
          float fogT = clamp(1.0 - exp(-pow(dist * 0.00075, 2.0)), 0.0, 0.62);
          coldWater = mix(coldWater, vec3(0.082, 0.085, 0.088), fogT);
          float horizonFadeT = 1.0 - smoothstep(4650.0, 5500.0, length(vWorldPos.xz));
          gl_FragColor = vec4(coldWater, clamp(edgeAlpha + 0.45, 0.0, 1.0) * horizonFadeT);
          return;
        }

        // Physical Beer-Lambert spectral depth transmittance
        vec3 transmit = exp(-vWaterDepth * vec3(0.52, 0.155, 0.062));
        vec3 baseWater = mix(uWaterDeep, uWaterMid, clamp(transmit.g * 1.08, 0.0, 1.0));
        baseWater = mix(baseWater, uWaterShallow, clamp(transmit.r * 0.78, 0.0, 1.0));

        // Wave-crest backlit emerald subsurface scattering (SSS) when looking toward the sun!
        float sssView = pow(clamp(dot(V, -L + N * 0.45), 0.0, 1.0), 3.0);
        float sssCrest = smoothstep(0.35, 0.92, vSwellCrest) * smoothstep(1.2, 6.0, vWaterDepth);
        baseWater += vec3(0.02, 0.20, 0.17) * sssView * sssCrest * 0.55;

        // TRUE Schlick Fresnel active ALL the way to the beach (F0 = 0.02 -> eliminates flat neon-cyan shoreline band!)
        float ndv = max(dot(N, V), 0.001);
        float schlick = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
        float reflWeight = clamp(schlick * 0.88, 0.02, 0.86);

        vec3 R = reflect(-V, N);
        float sunRefl = pow(max(dot(R, L), 0.0), 12.0);
        float sunSideRefl = max(dot(normalize(vec3(R.x, 0.0, R.z) + vec3(0.0001)), normalize(vec3(L.x, 0.0, L.z))), 0.0);
        vec3 skyRefl   = mix(uWaterSkyReflLo, uWaterSkyReflHi, smoothstep(0.0, 0.55, max(R.y, 0.0)));
        vec3 reflCol   = mix(skyRefl, uWaterSunRefl, clamp(sunRefl * 0.64 + sunSideRefl * 0.14, 0.0, 0.76));
        vec3 color     = mix(baseWater, reflCol, reflWeight);

        // Smooth silky sun sparkles & shimmer path across ocean ripples
        vec3 H = normalize(L + V);
        float ndh = max(dot(N, H), 0.0);
        float specPin   = pow(ndh, 110.0) * 1.15 * macroFade;
        float specGlint = pow(ndh, 32.0) * 0.24 * (0.40 + 0.60 * macroFade);
        color += mix(uWaterSunRefl, vec3(1.0, 0.96, 0.88), 0.45) * (specPin + specGlint);

        // Domain-warped lacy breaking shoreline surf foam + delicate razor-crest spindrift (ZERO 25m cow-print blobs!)
        float surfPhase = sin(vWaterDepth * 5.2 - time * 2.3 + r1.a * 4.2);
        float surfLace = smoothstep(0.32, 0.78, (0.5 + 0.5 * surfPhase) * (0.58 + foamNoise * 0.72));
        float shallowFoam = (1.0 - smoothstep(0.05, 1.45, vWaterDepth)) * surfLace * 0.58;
        float kissFoam = (1.0 - smoothstep(0.04, 0.28, vWaterDepth)) * (0.45 + 0.55 * foamNoise) * 0.48;
        float crestPeak = smoothstep(0.78, 0.96, vSwellCrest);
        float laceBreak = smoothstep(0.66, 0.90, r2.a * 0.45 + r3.a * 0.65);
        float whitecap = crestPeak * laceBreak * smoothstep(4.0, 12.0, vWaterDepth) * 0.16 * macroFade;
        float totalFoam = clamp(shallowFoam + kissFoam + whitecap, 0.0, 0.70);
        vec3 foamCol = mix(vec3(0.54, 0.59, 0.63), vec3(0.82, 0.86, 0.88), clamp((shallowFoam + kissFoam) * 1.6, 0.0, 1.0));
        color = mix(color, foamCol, totalFoam);
        edgeAlpha = clamp(edgeAlpha + totalFoam * 0.45, 0.0, 1.0);

        // Match live scene exponential aerial perspective fog cleanly from sea level up to 4160m near-space!
        float fogFactor = clamp(1.0 - exp(-pow(dist * uFogDensity, 2.0)), 0.0, 1.0);
        float horizDist = length(vWorldPos.xz - cameraPos.xz);
        float distFog = smoothstep(3500.0, 5150.0, horizDist);
        fogFactor = max(fogFactor, distFog);
        color = mix(color, uWaterFogMatch, fogFactor);
        float horizonFade = 1.0 - smoothstep(4650.0, 5500.0, length(vWorldPos.xz));

        gl_FragColor = vec4(color, edgeAlpha * horizonFade);
      }
    `;

      const wMat = new ShaderMaterial(
        'bf_water_mat',
        this.scene,
        { vertex: 'bfWater', fragment: 'bfWater' },
        {
          attributes: ['position', 'uv'],
          uniforms: [
            'worldViewProjection',
            'world',
            'cameraPos',
            'sunDir',
            'time',
            'uThermal',
            'uFogDensity',
            'uWaterDeep',
            'uWaterMid',
            'uWaterShallow',
            'uWaterFogMatch',
            'uWaterSkyReflLo',
            'uWaterSkyReflHi',
            'uWaterSunRefl',
          ],
          samplers: ['uRippleTex'],
          needAlphaBlending: true,
        }
      );
      wMat.setTexture('uRippleTex', rippleNorTex);
      wMat.setFloat('time', 0);
      wMat.setFloat('uThermal', 0);
      wMat.backFaceCulling = false;
      this.waterMat = wMat;
    }

    // Inner high-res archipelago ocean mesh (208 x 208 across ±892m) + outer infinite horizon apron to ±5600m!
    const innerHalf = MAP_HALF + 12;
    const outerHalf = 5600;
    const waterY = this.waterLevel;
    const N = 208;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iz = 0; iz <= N; iz++) {
      const v = iz / N;
      const z = -innerHalf + v * (innerHalf * 2);
      for (let ix = 0; ix <= N; ix++) {
        const u = ix / N;
        const x = -innerHalf + u * (innerHalf * 2);
        const groundY =
          Math.abs(x) <= MAP_HALF && Math.abs(z) <= MAP_HALF ? this.getGroundHeightOnly(x, z) : -21.5;
        const depth = groundY < waterY - 0.04 ? Math.max(0, waterY - groundY) : 0;
        positions.push(x, waterY, z);
        uvs.push(depth, u);
      }
    }

    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const a = iz * (N + 1) + ix;
        const b = a + 1;
        const c = a + (N + 1);
        const d = c + 1;
        if (uvs[a * 2] <= 0 && uvs[b * 2] <= 0 && uvs[c * 2] <= 0 && uvs[d * 2] <= 0) continue;
        indices.push(a, b, c);
        indices.push(b, d, c);
      }
    }

    const addOceanQuad = (x0: number, z0: number, x1: number, z1: number) => {
      const base = positions.length / 3;
      positions.push(x0, waterY, z0, x1, waterY, z0, x0, waterY, z1, x1, waterY, z1);
      uvs.push(21.5, 0, 21.5, 1, 21.5, 0, 21.5, 1);
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    };
    addOceanQuad(-outerHalf, -outerHalf, outerHalf, -innerHalf);
    addOceanQuad(-outerHalf, innerHalf, outerHalf, outerHalf);
    addOceanQuad(-outerHalf, -innerHalf, -innerHalf, innerHalf);
    addOceanQuad(innerHalf, -innerHalf, outerHalf, innerHalf);

    const normals = new Float32Array(positions.length);
    for (let i = 0; i < normals.length; i += 3) {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }

    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.uvs = uvs;

    const water = new Mesh('archipelago_ocean_water', this.scene);
    vd.applyToMesh(water, false);
    this.syncWaterAtmosphere();
    water.material = this.waterMat;
    water.isPickable = false;
    water.freezeWorldMatrix();
    this.waterMesh = water;
  }

  public setThermalMode(active: boolean): void {
    const val = active ? 1.0 : 0.0;
    this.skyMat.setFloat('uThermal', val);
    this.waterMat.setFloat('uThermal', val);
  }

  private readonly tmpJupiterDir = new Vector3(0, 0.3, 1);

  public setJupiterSkyShadow(approach: number, dirX: number, dirY: number, dirZ: number): void {
    if (!this.skyMat) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(approach) ? approach : 0));
    this.skyMat.setFloat('uJupiterApproach', clamped);
    if (clamped > 0.001) {
      this.tmpJupiterDir.set(dirX, dirY, dirZ);
      this.skyMat.setVector3('uJupiterDir', this.tmpJupiterDir);
    }
  }

  public addBlastScorch(x: number, z: number, radius: number): void {
    this.splatPlugin.addScorchCrater(x, z, radius);
  }

  public resetCraters(): void {
    this.splatPlugin.resetCraters();
  }

  private tmpSpaceWaterFog = new Color3();

  public update(elapsedSec: number, cameraPos: Vector3, fogDensity = 0.00044): void {
    this.oceanTime = elapsedSec;
    const submerged = cameraPos.y < this.waterLevel - 0.08;
    if (this.horizonSkirtMesh && this.horizonSkirtMesh.isEnabled() === submerged) {
      this.horizonSkirtMesh.setEnabled(!submerged);
    }
    const spaceF = getSpaceSkyFactor(cameraPos.y);
    const spaceBlend = Math.max(0, Math.min(1, (spaceF - 0.15) / 0.77));
    const sb = spaceBlend * spaceBlend * (3 - 2 * spaceBlend);
    const wf = ACTIVE_MAP.atmosphere.waterFogMatch;
    this.tmpSpaceWaterFog.set(
      wf[0] + (0.025 - wf[0]) * sb,
      wf[1] + (0.075 - wf[1]) * sb,
      wf[2] + (0.17 - wf[2]) * sb
    );
    this.splatPlugin.timeSec = elapsedSec;
    this.skyMat.setFloat('time', elapsedSec);
    this.skyMat.setFloat('uUnderwater', submerged ? 1.0 : 0.0);
    this.skyMat.setFloat('uSpaceFactor', spaceF);
    this.waterMat.setFloat('time', elapsedSec);
    this.waterMat.setFloat('uFogDensity', fogDensity);
    this.waterMat.setColor3('uWaterFogMatch', this.tmpSpaceWaterFog);
    this.waterMat.setVector3('cameraPos', cameraPos);
  }

  public getRoadMaskData(): Uint8Array {
    return this.roadMaskData;
  }
}
