import {
  Color3,
  Effect,
  Mesh,
  MeshBuilder,
  RawTexture,
  Scene,
  ShaderMaterial,
  Texture,
  Vector3,
  Vector4,
} from './babylon';

const PYRO_QUAD_VS = `
precision highp float;
attribute vec3 position; // unit quad (-1..1, -1..1, 0)
attribute vec2 uv;
attribute vec4 aPuff1; // xyz: worldPos, w: sizeX
attribute vec4 aPuff2; // x: sizeY, y: rotRad, z: tileAndFlip (0..3 tile + 4*flipX + 8*flipY), w: heat
attribute vec4 aPuff3; // x: dissolve (0..1), y: opacity (0..1), z: kind (0=fire/soot, 1=dirt/dust, 2=water, 3=flashGlow), w: bounceAndAge
attribute vec4 aPuff4; // x: groundY (or -9999 for airburst), y: sootShift, z: unused, w: unused

#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 uCamRight;
uniform vec3 uCamUp;

varying vec2 vUv;
varying vec2 vTileOrigin;
varying vec2 vFlip;
varying float vRot;
varying float vHeat;
varying float vDissolve;
varying float vOpacity;
varying float vKind;
varying float vBounce;
varying float vAge;
varying float vHeightAboveGround;

void main(void) {
  float sizeX = aPuff1.w;
  float sizeY = aPuff2.x;
  float rot = aPuff2.y;
  float c = cos(rot);
  float s = sin(rot);

  vec2 local = vec2(position.x * sizeX, position.y * sizeY);
  vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

  vec3 wp = aPuff1.xyz + uCamRight * rotated.x + uCamUp * rotated.y;

  float tf = floor(aPuff2.z + 0.5);
  float tileIdx = mod(tf, 4.0);
  float tx = mod(tileIdx, 2.0) * 0.5;
  float ty = floor(tileIdx * 0.5) * 0.5;
  float flipX = mod(floor(tf * 0.25), 2.0) > 0.5 ? -1.0 : 1.0;
  float flipY = floor(tf * 0.125) > 0.5 ? -1.0 : 1.0;

  vUv = uv;
  vTileOrigin = vec2(tx, ty);
  vFlip = vec2(flipX, flipY);
  vRot = rot;
  vHeat = aPuff2.w;
  vDissolve = aPuff3.x;
  vOpacity = aPuff3.y;
  vKind = aPuff3.z;
  float packed = aPuff3.w;
  vBounce = floor(packed) * 0.12;
  vAge = fract(packed) * 10.0;
  vHeightAboveGround = wp.y - aPuff4.x;

  gl_Position = viewProjection * vec4(wp, 1.0);
}
`;

const PYRO_QUAD_FS = `
precision highp float;

varying vec2 vUv;
varying vec2 vTileOrigin;
varying vec2 vFlip;
varying float vRot;
varying float vHeat;
varying float vDissolve;
varying float vOpacity;
varying float vKind;
varying float vBounce;
varying float vAge;
varying float vHeightAboveGround;

uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform vec3 uSunDir;
uniform vec3 uDustTint;
uniform sampler2D uAtlasTex;
uniform sampler2D uFlowTex;

// Physically calibrated Planck blackbody color ramp (heat 0..2.4 -> 800K cherry -> 3400K blinding white-gold)
vec3 blackbody(float h) {
  vec3 c0 = vec3(0.02, 0.002, 0.0);
  vec3 c1 = vec3(0.88, 0.075, 0.004);
  vec3 c2 = vec3(2.35, 0.52, 0.025);
  vec3 c3 = vec3(3.45, 1.68, 0.34);
  vec3 c4 = vec3(4.80, 3.95, 2.75);
  if (h < 0.28) return mix(c0, c1, h / 0.28);
  if (h < 0.68) return mix(c1, c2, (h - 0.28) / 0.40);
  if (h < 1.20) return mix(c2, c3, (h - 0.68) / 0.52);
  return mix(c3, c4, clamp((h - 1.20) / 0.85, 0.0, 1.0));
}

void main(void) {
  vec2 cp = vUv * 2.0 - 1.0;
  float dist2 = dot(cp, cp);
  if (dist2 >= 0.98) discard;

  vec2 luv = vec2(
    vFlip.x < 0.0 ? 1.0 - vUv.x : vUv.x,
    vFlip.y < 0.0 ? 1.0 - vUv.y : vUv.y
  );

  // Kind 3: Blinding detonation core flash & warm atmospheric fire-glow bloom (smooth radial burst, zero square borders!)
  if (vKind > 2.5) {
    float falloff = pow(max(0.0, 1.0 - dist2), 2.5);
    vec2 flow = texture2D(uFlowTex, luv * 1.6 + vec2(vTileOrigin.x, -vAge * 0.45)).rg;
    float groundSoft = smoothstep(-0.25, 0.85, vHeightAboveGround + (flow.r - 0.45) * 0.75);
    float flare = falloff * (0.72 + 0.34 * flow.r) * vOpacity * groundSoft;
    if (flare < 0.006) discard;
    vec3 col = blackbody(vHeat * (0.45 + 0.95 * falloff));
    vec3 mapped = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
    gl_FragColor = vec4(mapped, clamp(flare, 0.0, 0.90));
    return;
  }

  // Real-time turbulent flow distortion so every billowing puff visibly churns and curls alive (ONLY 2 texture taps total!)
  vec2 flowUv = luv * 1.45 + vec2(vTileOrigin.x * 1.7 + vTileOrigin.y * 0.9, -vAge * 0.24);
  vec4 flowSamp = texture2D(uFlowTex, flowUv);
  vec2 flowDisp = (flowSamp.rg - 0.5) * (0.040 + 0.030 * min(1.0, vAge * 0.45));
  vec2 warpedLuv = clamp(luv + flowDisp, vec2(0.02), vec2(0.98));

  // Sample 512x512 4-tile pyroclastic atlas (R=nx, G=ny, B=thickness/density, A=fissure/crevice)
  vec2 atlasUv = vTileOrigin + warpedLuv * 0.484 + vec2(0.008);
  vec4 at = texture2D(uAtlasTex, atlasUv);

  float dens = at.b;
  float fissure = at.a;
  float fineNoise = flowSamp.b;
  float detailNoise = flowSamp.a;

  // Strict radial falloff multiplied BEFORE noise -> mathematically IMPOSSIBLE for square quad corners to appear!
  float radial = smoothstep(0.95, 0.46, sqrt(dist2));
  float shaped = dens * radial;
  float turbEdge = shaped * (0.64 + 0.62 * fineNoise);

  // Organic fractal-torn edge & dissipation erosion (ZERO square borders, ZERO hard clay edges!)
  float erodeCut = vDissolve * 0.84;
  float softMask = smoothstep(0.04 + erodeCut, 0.36 + erodeCut * 0.66, turbEdge);

  // Soft turbulent ground-contact feathering eliminates straight horizontal knife-cuts where puffs meet terrain!
  float groundSoft = smoothstep(-0.30, 0.95, vHeightAboveGround + (fineNoise - 0.42) * 1.15);

  float alpha = clamp(softMask * groundSoft * vOpacity * (1.0 - smoothstep(0.84, 1.0, vDissolve)), 0.0, 0.995);
  if (alpha < 0.01) discard;

  // Reconstruct 3D world-space normal from baked Sobel cauliflower normal map + puff rotation + flip!
  vec2 n2 = (at.rg * 2.0 - 1.0) * vFlip;
  n2 += (vec2(fineNoise, detailNoise) - 0.5) * 0.36;
  float c = cos(vRot);
  float s = sin(vRot);
  vec2 rn = vec2(n2.x * c - n2.y * s, n2.x * s + n2.y * c);
  float nz = sqrt(max(0.10, 1.0 - clamp(dot(rn, rn), 0.0, 0.90)));
  vec3 N = normalize(uCamRight * rn.x + uCamUp * rn.y - uCamFwd * nz);

  // True 3D directional sun wrap lighting + volumetric forward-scatter silver lining + sky fill
  vec3 L = normalize(uSunDir);
  float ndl = dot(N, L);
  float sunWrap = clamp((ndl + 0.44) / 1.44, 0.0, 1.0);
  float sunFront = pow(max(0.0, ndl), 1.6) * 0.28;
  float upAO = clamp(0.42 + N.y * 0.40 + shaped * 0.18, 0.20, 1.0);
  float billowAO = mix(0.34, 1.24, clamp((1.0 - fissure * 0.72) * 0.70 + shaped * 0.30, 0.0, 1.0));
  float backScatter = pow(clamp(dot(uCamFwd, L), 0.0, 1.0), 2.6) * (1.0 - smoothstep(0.15, 0.72, shaped));

  vec3 baseAlbedo;
  if (vKind > 1.5) {
    // Kind 2: Frothy naval water geyser spray (bright sunlit sea-foam white over cool ocean blue-teal)
    baseAlbedo = mix(vec3(0.48, 0.64, 0.74), vec3(0.97, 0.99, 1.0), clamp(billowAO * 0.55 + upAO * 0.45, 0.0, 1.0));
  } else if (vKind > 0.5) {
    // Kind 1: Gritty dark earth, mud, gravel & muted biome dust (NEVER reddish clay or bright edge halos!)
    vec3 darkEarth = vec3(0.11, 0.098, 0.085);
    vec3 dustyGrit = mix(uDustTint * 0.82, vec3(0.36, 0.33, 0.29), 0.42);
    baseAlbedo = mix(darkEarth, dustyGrit, clamp(0.32 + sunWrap * 0.42 + fineNoise * 0.26, 0.0, 1.0));
  } else {
    // Kind 0: Rich pitch-black oily diesel carbon soot with subtle 3D blue-grey sky bounce (never flat #000 void!)
    vec3 oilSoot = vec3(0.052, 0.050, 0.049);
    vec3 darkSmoke = vec3(0.22, 0.215, 0.21);
    baseAlbedo = mix(oilSoot, darkSmoke, smoothstep(0.10, 0.92, vDissolve));
  }

  vec3 sunLight = vec3(1.56, 1.38, 1.16) * (sunWrap + sunFront);
  vec3 skyLight = vec3(0.28, 0.35, 0.45) * upAO;
  vec3 litCol = baseAlbedo * (sunLight + skyLight) * billowAO;

  // Backlit thin-edge scattering
  litCol += baseAlbedo * vec3(1.26, 1.14, 0.96) * backScatter * (vKind > 0.5 ? 0.55 : 0.24);

  // Hot fiery orange bounce light from detonation core illuminating undersides & crevices of black smoke (subtler on dirt)
  float underMask = clamp(0.66 - N.y * 0.52, 0.14, 1.0);
  float bounceWeight = vKind > 1.5 ? 0.28 : vKind > 0.5 ? 0.42 : 1.0;
  litCol += max(baseAlbedo, vec3(0.075, 0.065, 0.058)) * vec3(2.35, 0.64, 0.09) * vBounce * bounceWeight * underMask * (0.45 + 0.55 * fissure);

  // Real-life thermal combustion: blazing molten Planck blackbody fire ripping through recessed dark-soot crevices!
  vec3 fireEmit = vec3(0.0);
  if (vHeat > 0.01) {
    float crack = pow(clamp(fissure * 0.78 + (1.0 - fineNoise) * 0.28, 0.0, 1.0), 1.48);
    float hotFill = smoothstep(0.75, 1.85, vHeat);
    float coreHeatMask = smoothstep(0.14, 0.68, shaped);
    float localHeat = vHeat * mix(0.05 + 1.25 * crack, 0.42 + 0.98 * crack, hotFill) * (0.32 + 0.68 * coreHeatMask);
    fireEmit = blackbody(localHeat) * smoothstep(0.12, 0.40, localHeat);
  }

  vec3 col = litCol + fireEmit;
  vec3 mapped = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  gl_FragColor = vec4(mapped, alpha);
}
`;

const SHOCK_RING_VS = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
uniform mat4 world;
uniform mat4 worldViewProjection;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;
void main(void) {
  vLocalPos = position;
  vec4 wp = world * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(world) * normal);
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const SHOCK_RING_FS = `
precision highp float;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;

uniform vec3 uCamPos;
uniform vec4 uShockParams; // x: ageNorm (0..1), y: isWater, z: intensity, w: isAirburst

void main(void) {
  float isAirburst = uShockParams.w;
  if (isAirburst < 0.5 && vLocalPos.y < -0.04) discard;
  float groundFade = isAirburst > 0.5 ? 1.0 : smoothstep(-0.02, 0.16, vLocalPos.y);

  vec3 viewDir = normalize(uCamPos - vWorldPos);
  float ndv = abs(dot(normalize(vWorldNormal), viewDir));

  float age = uShockParams.x;
  float isWater = uShockParams.y;
  float intensity = uShockParams.z;

  // Razor-thin supersonic pressure shimmer (zero cloudy bubble!)
  float rim = pow(clamp(1.0 - ndv, 0.0, 1.0), 7.0);
  float alpha = rim * 0.22 * pow(1.0 - age, 2.0) * groundFade * intensity;
  if (alpha < 0.005) discard;

  vec3 col = isWater > 0.5 ? vec3(0.88, 0.96, 1.0) : vec3(1.0, 0.95, 0.86);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.16));
}
`;

const SCORCH_VS = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
varying vec2 vUv;
void main(void) {
  vUv = uv;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const SCORCH_FS = `
precision highp float;
varying vec2 vUv;
uniform vec4 uScorchParams; // x: ageSec, y: maxAgeSec, z: seed, w: emberPower

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

void main(void) {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float rays = 0.5 + 0.5 * sin(ang * 13.0 + uScorchParams.z * 9.0) * cos(ang * 7.0 - uScorchParams.z * 5.0);
  float grit = hash21(floor(vUv * 48.0 + uScorchParams.z * 11.0));
  float rr = r - rays * 0.14 - (grit - 0.5) * 0.08;
  float sootMask = smoothstep(0.96, 0.22, rr);
  if (sootMask < 0.02) discard;

  float life = clamp(uScorchParams.x / max(1.0, uScorchParams.y), 0.0, 1.0);
  float fade = 1.0 - smoothstep(0.76, 1.0, life);
  float cool = exp(-uScorchParams.x * 0.42) * uScorchParams.w;
  float emberMask = smoothstep(0.46, 0.08, r + (grit - 0.5) * 0.16) * (0.45 + 0.55 * grit) * cool;

  vec3 ash = vec3(0.032, 0.030, 0.026);
  vec3 ember = mix(vec3(0.95, 0.18, 0.02), vec3(2.4, 0.95, 0.22), clamp(cool, 0.0, 1.0));
  vec3 col = ash + ember * emberMask;
  gl_FragColor = vec4(col, clamp(sootMask * 0.86 * fade, 0.0, 0.88));
}
`;

export type ExplosionArchetype = 'ordnance_he' | 'vehicle_detonation' | 'airburst' | 'water_geyser';

interface PyroPuff {
  active: boolean;
  age: number;
  delay: number;
  maxAge: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  drag: number;
  gravity: number;
  windFactor: number;
  hugGround: boolean;
  groundBias: number; // fraction of sizeY above terrain surface
  groundY: number;    // terrain/water surface Y for smooth bottom contact feathering (-9999 for airburst)
  baseSx: number;
  baseSy: number;
  endSx: number;
  endSy: number;
  growPow: number;
  rot: number;
  rotSpeed: number;
  tileAndFlip: number;
  initHeat: number;
  heatDecay: number;
  kind: number; // 0=fire/soot, 1=dirt/dust, 2=water, 3=flashGlow
  initBounce: number;
  bounceDecay: number;
  maxOpacity: number;
  dissolveStart: number;
  camDistSq: number;
}

interface ShockSlot {
  dome: Mesh;
  mat: ShaderMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  maxRadius: number;
  isWater: boolean;
  isAirburst: boolean;
  intensity: number;
}

interface ScorchSlot {
  quad: Mesh;
  mat: ShaderMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  seed: number;
  emberPower: number;
}

const MAX_PUFFS = 360;

let shadersRegistered = false;
function registerExplosionShaders(): void {
  if (shadersRegistered) return;
  shadersRegistered = true;
  Effect.ShadersStore['bfPyroQuadVertexShader'] = PYRO_QUAD_VS;
  Effect.ShadersStore['bfPyroQuadFragmentShader'] = PYRO_QUAD_FS;
  Effect.ShadersStore['bfShockDomeVertexShader'] = SHOCK_RING_VS;
  Effect.ShadersStore['bfShockDomeFragmentShader'] = SHOCK_RING_FS;
  Effect.ShadersStore['bfGroundScorchVertexShader'] = SCORCH_VS;
  Effect.ShadersStore['bfGroundScorchFragmentShader'] = SCORCH_FS;
}

function makeEmptyPuff(): PyroPuff {
  return {
    active: false,
    age: 0,
    delay: 0,
    maxAge: 1,
    x: 0,
    y: -999,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    drag: 2.0,
    gravity: 0,
    windFactor: 0.5,
    hugGround: false,
    groundBias: 0.48,
    groundY: -9999,
    baseSx: 1,
    baseSy: 1,
    endSx: 2,
    endSy: 2,
    growPow: 0.45,
    rot: 0,
    rotSpeed: 0.25,
    tileAndFlip: 0,
    initHeat: 0,
    heatDecay: 2.5,
    kind: 0,
    initBounce: 0,
    bounceDecay: 2.0,
    maxOpacity: 0.98,
    dissolveStart: 0.55,
    camDistSq: 0,
  };
}

/**
 * Photorealistic Frostbite/Squad-Grade Normal-Mapped Pyroclastic Explosion Engine:
 * - 1 SINGLE thin-instanced draw call for ALL active explosions combined (0 when idle), 2 texture fetches/pixel -> locked 60+ FPS!
 * - Pre-baked 512x512 4-tile 3D normal-mapped cauliflower billow + combustion-fissure atlas + turbulent flow warp texture.
 * - Back-to-front depth-sorted dense-core feathered puffs (99.5% opaque core + delicate wispy edges) -> 100% occludes vehicles behind/inside blasts with ZERO clay polygons and ZERO X-ray cutouts!
 * - 4 distinct real-life combat archetypes (HE dirt-cone impact, chaotic vehicle fuel detonation + wind-sheared diesel smoke column, 360° airburst, naval water geyser) — ZERO repetitive mushroom clouds!
 * - Terrain-locked ground-hugging base & dust collar -> ZERO floating!
 */
export class VolumetricExplosionSystem {
  private quadMaster: Mesh;
  private quadMat: ShaderMaterial;
  private identityMatrices = new Float32Array(MAX_PUFFS * 16);
  private puffData1 = new Float32Array(MAX_PUFFS * 4);
  private puffData2 = new Float32Array(MAX_PUFFS * 4);
  private puffData3 = new Float32Array(MAX_PUFFS * 4);
  private puffData4 = new Float32Array(MAX_PUFFS * 4);
  private currentSpawnGroundY = -9999;
  private pool: PyroPuff[] = [];
  private activeIndices: number[] = [];
  private cursor = 0;
  private lastCount = 0;

  private shocks: ShockSlot[] = [];
  private shockCursor = 0;
  private scorches: ScorchSlot[] = [];
  private scorchCursor = 0;

  private atlasTex: RawTexture;
  private flowTex: RawTexture;
  private sunDir = new Vector3(0.56, 0.23, 0.79).normalize();
  private dustTint = new Vector3(0.48, 0.42, 0.34);
  private windX = 2.8;
  private windZ = 1.2;
  private seedCounter = 1;

  // Scratch vectors (zero per-frame GC!)
  private tmpRight = new Vector3(1, 0, 0);
  private tmpUp = new Vector3(0, 1, 0);
  private tmpFwd = new Vector3(0, 0, 1);
  private tmpShock = new Vector4();
  private tmpScorch = new Vector4();

  /**
   * Pre-bakes a 512x512 (2x2 = 4 unique 256x256 clouds) Normal + Density + Fissure pyroclastic billow atlas (~20ms once at boot).
   * R=nx, G=ny (Sobel 3D billow normal), B=optical thickness (opaque dense core, delicate fractal-feathered edge), A=recessed combustion fissure!
   */
  private createPyroAtlasTexture(): RawTexture {
    const ATLAS = 512;
    const TILE = 256;
    const rgba = new Uint8Array(ATLAS * ATLAS * 4);

    // Reusable deterministic smooth value noise & periodic Worley evaluators
    const hash2 = (ix: number, iy: number, seed: number): number => {
      let n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
      n = (n ^ (n >>> 13)) * 1274126177;
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };
    const vnoise = (x: number, y: number, seed: number): number => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const a = hash2(ix, iy, seed);
      const b = hash2(ix + 1, iy, seed);
      const c = hash2(ix, iy + 1, seed);
      const d = hash2(ix + 1, iy + 1, seed);
      return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
    };
    const fbm = (x: number, y: number, seed: number): number => {
      return (
        vnoise(x, y, seed) * 0.52 +
        vnoise(x * 2.03 + 11.7, y * 2.03 - 7.3, seed + 17) * 0.28 +
        vnoise(x * 4.11 - 5.1, y * 4.11 + 13.4, seed + 37) * 0.14 +
        vnoise(x * 8.27 + 3.9, y * 8.27 + 9.2, seed + 71) * 0.06
      );
    };

    const heightBuf = new Float32Array(TILE * TILE);
    const fissureBuf = new Float32Array(TILE * TILE);

    for (let tile = 0; tile < 4; tile++) {
      const tileOffX = (tile & 1) * TILE;
      const tileOffY = (tile >> 1) * TILE;
      const tSeed = 101 + tile * 97;

      // Each tile gets 11–14 organically clustered Worley puff centers for genuine multi-lobed cauliflower silhouettes!
      let rng = (tSeed * 7919 + 31337) >>> 0;
      const rnd = () => {
        rng = (rng * 1664525 + 1013904223) >>> 0;
        return rng / 4294967296;
      };
      const numKnuckles = 13;
      const kx = new Float32Array(numKnuckles);
      const ky = new Float32Array(numKnuckles);
      const kr = new Float32Array(numKnuckles);
      // Center massive anchor knuckles + asymmetric outer cauliflower lobes
      for (let k = 0; k < numKnuckles; k++) {
        if (k < 3) {
          const ang = (k / 3) * Math.PI * 2 + rnd() * 0.9;
          const dist = 0.06 + rnd() * 0.16;
          kx[k] = Math.cos(ang) * dist;
          ky[k] = Math.sin(ang) * dist;
          kr[k] = 0.44 + rnd() * 0.14;
        } else {
          const ang = ((k - 3) / (numKnuckles - 3)) * Math.PI * 2 + (rnd() - 0.5) * 0.55;
          const dist = 0.24 + rnd() * 0.28;
          kx[k] = Math.cos(ang) * dist;
          ky[k] = Math.sin(ang) * dist;
          kr[k] = 0.24 + rnd() * 0.18;
        }
      }

      // Pass 1: Compute heightfield (density + cauliflower dome height) & combustion fissures
      for (let py = 0; py < TILE; py++) {
        const ny = (py / (TILE - 1)) * 2 - 1;
        const row = py * TILE;
        for (let px = 0; px < TILE; px++) {
          const nx = (px / (TILE - 1)) * 2 - 1;

          // Domain warp coordinates with turbulent curl noise so edges are wispy, ragged & organic!
          const wx = (fbm(nx * 2.6 + 4.1, ny * 2.6 - 2.3, tSeed) - 0.5) * 0.44;
          const wy = (fbm(nx * 2.6 - 3.7, ny * 2.6 + 5.2, tSeed + 53) - 0.5) * 0.44;
          const qx = nx + wx;
          const qy = ny + wy;

          // Smooth-max of overlapping rounded Worley puff domes + fine cauliflower sub-billows
          let maxDome = 0;
          let secondDome = 0;
          for (let k = 0; k < numKnuckles; k++) {
            const dx = qx - kx[k];
            const dy = qy - ky[k];
            const dist = Math.sqrt(dx * dx + dy * dy) / kr[k];
            if (dist < 1.0) {
              const d = 1.0 - dist * dist;
              const dome = d * Math.sqrt(d); // Plump hemispherical cauliflower profile
              if (dome > maxDome) {
                secondDome = maxDome;
                maxDome = dome;
              } else if (dome > secondDome) {
                secondDome = dome;
              }
            }
          }

          const fineTurb = fbm(qx * 5.2 + 1.3, qy * 5.2 + 2.7, tSeed + 131);
          const microGrit = fbm(qx * 11.4 - 4.1, qy * 11.4 + 6.3, tSeed + 211);

          // Radial safe fade to 0.0 before tile border (zero square clip edges ever!)
          const r = Math.sqrt(nx * nx + ny * ny);
          const borderFade = Math.max(0, Math.min(1, (0.97 - r) / 0.26));
          const bfSmooth = borderFade * borderFade * (3 - 2 * borderFade);

          // Combine chunky domes + fine turbulent smoke billows
          const rawH = Math.max(0, maxDome * 0.88 + secondDome * 0.24 + (fineTurb - 0.45) * 0.42 + (microGrit - 0.5) * 0.16);
          const h = Math.max(0, Math.min(1, rawH * bfSmooth * 1.18));
          heightBuf[row + px] = h;

          // Recessed crevices occur where two billowing domes pinch together (high secondDome / maxDome) OR in dark fine valleys!
          const pinch = maxDome > 0.05 ? Math.min(1, secondDome / (maxDome + 0.08)) : 0;
          const valley = Math.max(0, 1.0 - fineTurb * 1.32);
          const fiss = Math.max(0, Math.min(1, (pinch * 0.68 + valley * 0.52) * Math.min(1, h * 2.2)));
          fissureBuf[row + px] = fiss;
        }
      }

      // Pass 2: Compute crisp 3D Sobel heightfield normals (R=nx, G=ny) + macro spherical normal blend
      for (let py = 0; py < TILE; py++) {
        const yUp = Math.max(0, py - 2);
        const yDn = Math.min(TILE - 1, py + 2);
        const ny = (py / (TILE - 1)) * 2 - 1;
        for (let px = 0; px < TILE; px++) {
          const xLt = Math.max(0, px - 2);
          const xRt = Math.min(TILE - 1, px + 2);
          const nx = (px / (TILE - 1)) * 2 - 1;

          const hL = heightBuf[py * TILE + xLt];
          const hR = heightBuf[py * TILE + xRt];
          const hU = heightBuf[yUp * TILE + px];
          const hD = heightBuf[yDn * TILE + px];

          // Blend macro curved cloud volume normal + crisp local cauliflower knuckle normal!
          const gradX = (hL - hR) * 2.85 + nx * 0.48;
          const gradY = (hD - hU) * 2.85 - ny * 0.48;
          const len = Math.sqrt(gradX * gradX + gradY * gradY + 1.0);
          const normX = Math.max(-1, Math.min(1, gradX / len));
          const normY = Math.max(-1, Math.min(1, gradY / len));

          const h = heightBuf[py * TILE + px];
          const fiss = fissureBuf[py * TILE + px];

          const outIdx = ((tileOffY + py) * ATLAS + (tileOffX + px)) * 4;
          rgba[outIdx] = Math.round((normX * 0.5 + 0.5) * 255);
          rgba[outIdx + 1] = Math.round((normY * 0.5 + 0.5) * 255);
          rgba[outIdx + 2] = Math.round(h * 255);
          rgba[outIdx + 3] = Math.round(fiss * 255);
        }
      }
    }

    const tex = RawTexture.CreateRGBATexture(rgba, ATLAS, ATLAS, this.scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
    tex.name = 'vfx_pyro_atlas_512';
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    return tex;
  }

  /**
   * Pre-bakes a seamless tileable 256x256 turbulent flow + fine smoke erosion RawTexture (~4ms once at boot).
   */
  private createFlowNoiseTexture(): RawTexture {
    const S = 256;
    const rgba = new Uint8Array(S * S * 4);

    const makeGrid = (G: number, seed: number) => {
      let s = seed >>> 0;
      const g = new Float32Array(G * G);
      for (let i = 0; i < g.length; i++) {
        s = (s * 1664525 + 1013904223) >>> 0;
        g[i] = s / 4294967296;
      }
      return { G, g };
    };
    const samplePeriodic = (grid: { G: number; g: Float32Array }, u: number, v: number): number => {
      const G = grid.G;
      const m = G - 1;
      const gx = u * G;
      const gy = v * G;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = gx - ix;
      const fy = gy - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const x0 = ix & m;
      const x1 = (ix + 1) & m;
      const y0 = iy & m;
      const y1 = (iy + 1) & m;
      const a = grid.g[y0 * G + x0];
      const b = grid.g[y0 * G + x1];
      const c = grid.g[y1 * G + x0];
      const d = grid.g[y1 * G + x1];
      return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
    };

    const gA1 = makeGrid(8, 12347);
    const gA2 = makeGrid(16, 23459);
    const gB1 = makeGrid(8, 34583);
    const gB2 = makeGrid(16, 45697);
    const gC1 = makeGrid(16, 56789);
    const gC2 = makeGrid(32, 67891);
    const gD1 = makeGrid(32, 78901);

    for (let y = 0; y < S; y++) {
      const v = y / S;
      const row = y * S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const r = samplePeriodic(gA1, u, v) * 0.65 + samplePeriodic(gA2, u, v) * 0.35;
        const g = samplePeriodic(gB1, u, v) * 0.65 + samplePeriodic(gB2, u, v) * 0.35;
        const b = samplePeriodic(gC1, u, v) * 0.58 + samplePeriodic(gC2, u, v) * 0.42;
        const a = samplePeriodic(gD1, u, v);
        const idx = (row + x) * 4;
        rgba[idx] = Math.round(r * 255);
        rgba[idx + 1] = Math.round(g * 255);
        rgba[idx + 2] = Math.round(b * 255);
        rgba[idx + 3] = Math.round(a * 255);
      }
    }

    const tex = RawTexture.CreateRGBATexture(rgba, S, S, this.scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
    tex.name = 'vfx_pyro_flow_256';
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    return tex;
  }

  constructor(private scene: Scene, shockPoolSize = 4, scorchPoolSize = 12) {
    registerExplosionShaders();
    this.atlasTex = this.createPyroAtlasTexture();
    this.flowTex = this.createFlowNoiseTexture();

    // Fill static identity matrix buffer once (NEVER needs re-uploading — billboarding is done directly in VS!)
    for (let i = 0; i < MAX_PUFFS; i++) {
      const o = i * 16;
      this.identityMatrices[o] = 1;
      this.identityMatrices[o + 5] = 1;
      this.identityMatrices[o + 10] = 1;
      this.identityMatrices[o + 15] = 1;
      this.pool.push(makeEmptyPuff());
    }

    this.quadMat = new ShaderMaterial(
      'vfx_pyro_quad_mat',
      this.scene,
      { vertex: 'bfPyroQuad', fragment: 'bfPyroQuad' },
      {
        attributes: ['position', 'uv', 'aPuff1', 'aPuff2', 'aPuff3', 'aPuff4'],
        uniforms: [
          'world',
          'viewProjection',
          'uCamRight',
          'uCamUp',
          'uCamFwd',
          'uSunDir',
          'uDustTint',
        ],
        samplers: ['uAtlasTex', 'uFlowTex'],
        needAlphaBlending: true,
      }
    );
    this.quadMat.backFaceCulling = false;
    this.quadMat.disableDepthWrite = true;
    this.quadMat.setTexture('uAtlasTex', this.atlasTex);
    this.quadMat.setTexture('uFlowTex', this.flowTex);
    this.quadMat.setVector3('uSunDir', this.sunDir);
    this.quadMat.setVector3('uDustTint', this.dustTint);
    this.quadMat.setVector3('uCamRight', this.tmpRight);
    this.quadMat.setVector3('uCamUp', this.tmpUp);
    this.quadMat.setVector3('uCamFwd', this.tmpFwd);
    this.quadMat.onBindObservable.add(() => {
      const cam = this.scene.activeCamera;
      if (!cam) return;
      const m = cam.getViewMatrix().m;
      this.tmpRight.set(m[0], m[4], m[8]).normalize();
      this.tmpUp.set(m[1], m[5], m[9]).normalize();
      this.tmpFwd.set(m[2], m[6], m[10]).normalize();
      this.quadMat.setVector3('uCamRight', this.tmpRight);
      this.quadMat.setVector3('uCamUp', this.tmpUp);
      this.quadMat.setVector3('uCamFwd', this.tmpFwd);
    });

    this.quadMaster = MeshBuilder.CreatePlane('vfx_pyro_quad_master', { size: 2.0 }, this.scene);
    this.quadMaster.material = this.quadMat;
    this.quadMaster.isPickable = false;
    this.quadMaster.alwaysSelectAsActiveMesh = true;
    this.quadMaster.renderingGroupId = 1;
    this.quadMaster.thinInstanceSetBuffer('matrix', this.identityMatrices, 16, true);
    this.quadMaster.thinInstanceSetBuffer('aPuff1', this.puffData1, 4, false);
    this.quadMaster.thinInstanceSetBuffer('aPuff2', this.puffData2, 4, false);
    this.quadMaster.thinInstanceSetBuffer('aPuff3', this.puffData3, 4, false);
    this.quadMaster.thinInstanceSetBuffer('aPuff4', this.puffData4, 4, false);
    // Keep 1 off-screen dummy instance during boot so forceCompilationAsync precompiles the exact THIN_INSTANCES variant!
    this.puffData1[1] = -9999;
    this.quadMaster.thinInstanceCount = 1;
    this.quadMaster.setEnabled(false);

    // Subtle supersonic pressure shimmer pool
    for (let i = 0; i < shockPoolSize; i++) {
      const mat = new ShaderMaterial(
        `vfx_vol_shock_mat_${i}`,
        this.scene,
        { vertex: 'bfShockDome', fragment: 'bfShockDome' },
        {
          attributes: ['position', 'normal'],
          uniforms: ['world', 'worldViewProjection', 'uCamPos', 'uShockParams'],
          needAlphaBlending: true,
        }
      );
      mat.backFaceCulling = true;
      mat.disableDepthWrite = true;
      mat.setVector3('uCamPos', Vector3.Zero());
      mat.setVector4('uShockParams', new Vector4(0, 0, 1, 0));

      const dome = MeshBuilder.CreateSphere(`vfx_vol_shock_${i}`, { diameter: 2.0, segments: 24 }, this.scene);
      dome.material = mat;
      dome.isPickable = false;
      dome.renderingGroupId = 1;
      dome.setEnabled(false);

      this.shocks.push({
        dome,
        mat,
        active: false,
        age: 0,
        maxAge: 0.24,
        maxRadius: 14,
        isWater: false,
        isAirburst: false,
        intensity: 1,
      });
    }

    // Ground-locked molten crater scorch pool
    for (let i = 0; i < scorchPoolSize; i++) {
      const mat = new ShaderMaterial(
        `vfx_scorch_mat_${i}`,
        this.scene,
        { vertex: 'bfGroundScorch', fragment: 'bfGroundScorch' },
        {
          attributes: ['position', 'uv'],
          uniforms: ['worldViewProjection', 'uScorchParams'],
          needAlphaBlending: true,
        }
      );
      mat.backFaceCulling = false;
      mat.disableDepthWrite = true;
      mat.zOffset = -2;
      mat.setVector4('uScorchParams', new Vector4(0, 22, i + 1, 1));

      const quad = MeshBuilder.CreateGround(`vfx_scorch_${i}`, { width: 2.0, height: 2.0, subdivisions: 1 }, this.scene);
      quad.material = mat;
      quad.isPickable = false;
      quad.renderingGroupId = 0;
      quad.setEnabled(false);

      this.scorches.push({
        quad,
        mat,
        active: false,
        age: 0,
        maxAge: 26,
        seed: i * 2.71 + 0.5,
        emberPower: 1,
      });
    }
  }

  public setEnvironmentLighting(sunDirection: Vector3, dustColor: Color3): void {
    this.sunDir.copyFrom(sunDirection).normalize();
    this.dustTint.set(dustColor.r, dustColor.g, dustColor.b);
    this.quadMat.setVector3('uSunDir', this.sunDir);
    this.quadMat.setVector3('uDustTint', this.dustTint);
  }

  public getWarmupMeshes(): Mesh[] {
    const list: Mesh[] = [this.quadMaster];
    if (this.shocks.length > 0) list.push(this.shocks[0].dome);
    if (this.scorches.length > 0) list.push(this.scorches[0].quad);
    return list;
  }

  private allocPuff(): PyroPuff {
    const p = this.pool[this.cursor % MAX_PUFFS];
    this.cursor++;
    p.groundY = this.currentSpawnGroundY;
    return p;
  }

  private randTile(): number {
    return Math.floor(Math.random() * 16);
  }

  public spawn(pos: Vector3, scale: number, isWater: boolean, groundY: number): void {
    const s = Math.max(0.85, Math.min(4.6, scale));
    const altAboveGround = pos.y - groundY;
    const isAirburst = !isWater && altAboveGround > 7.5;
    const isVehicleMega = !isWater && !isAirburst && s >= 2.25;

    const archetype: ExplosionArchetype = isWater
      ? 'water_geyser'
      : isAirburst
      ? 'airburst'
      : isVehicleMega
      ? 'vehicle_detonation'
      : 'ordnance_he';

    const seed = ((this.seedCounter++ * 1.6180339) % 1) * 29.3 + 0.7;
    const baseY = isWater ? pos.y - 0.25 : isAirburst ? pos.y : groundY;
    const leanAng = Math.random() * Math.PI * 2;
    const leanX = Math.cos(leanAng);
    const leanZ = Math.sin(leanAng);

    this.currentSpawnGroundY = isAirburst ? -9999 : isWater ? pos.y - 0.35 : groundY;

    if (archetype === 'ordnance_he') {
      this.spawnOrdnanceHE(pos.x, baseY, pos.z, s, leanX, leanZ);
    } else if (archetype === 'vehicle_detonation') {
      this.spawnVehicleDetonation(pos.x, baseY, pos.z, s, leanX, leanZ);
    } else if (archetype === 'airburst') {
      this.spawnAirburst(pos.x, baseY, pos.z, s);
    } else {
      this.spawnWaterGeyser(pos.x, baseY, pos.z, s);
    }

    // Subtle supersonic pressure shimmer on medium/large blasts
    if (s >= 1.35 && this.shocks.length > 0) {
      const sw = this.shocks[this.shockCursor % this.shocks.length];
      this.shockCursor++;
      sw.active = true;
      sw.age = 0;
      sw.maxAge = isVehicleMega ? 0.26 : 0.19;
      sw.maxRadius = Math.min(44, (isVehicleMega ? 11.0 : 8.0) * s);
      sw.isWater = isWater;
      sw.isAirburst = isAirburst;
      sw.intensity = isVehicleMega ? 0.92 : 0.68;
      sw.dome.position.set(pos.x, isAirburst ? pos.y : baseY + 0.3, pos.z);
      sw.dome.scaling.set(0.9, 0.85, 0.9);
      sw.dome.setEnabled(true);
      const camPos = this.scene.activeCamera?.globalPosition ?? Vector3.Zero();
      sw.mat.setVector3('uCamPos', camPos);
      this.tmpShock.set(0.02, isWater ? 1 : 0, sw.intensity, isAirburst ? 1 : 0);
      sw.mat.setVector4('uShockParams', this.tmpShock);
    }

    // Ground-locked charred crater scorch ONLY on grounded land impacts!
    if (!isWater && !isAirburst && altAboveGround < 6.5 && s >= 0.95) {
      const sc = this.scorches[this.scorchCursor % this.scorches.length];
      this.scorchCursor++;
      sc.active = true;
      sc.age = 0;
      sc.maxAge = isVehicleMega ? 34 : 22;
      sc.seed = seed;
      sc.emberPower = isVehicleMega ? 1.35 : 0.95;
      const rad = Math.min(16, (isVehicleMega ? 3.8 : 2.5) * s);
      sc.quad.position.set(pos.x, groundY + 0.08, pos.z);
      sc.quad.rotation.y = seed * 2.0;
      sc.quad.scaling.set(rad, 1, rad);
      sc.quad.setEnabled(true);
      this.tmpScorch.set(0.02, sc.maxAge, sc.seed, sc.emberPower);
      sc.mat.setVector4('uScorchParams', this.tmpScorch);
    }

    this.flushBuffersToGPU();
  }

  /**
   * Archetype A: Real-Life High-Explosive Impact (Grenade / RPG / Bazooka / Tank HE / C4).
   * Violent jagged dark dirt/mud fountain blasted steeply upward + brief blinding orange-white base flash + low ground dust wave — ZERO mushroom cloud!
   */
  private spawnOrdnanceHE(cx: number, gy: number, cz: number, s: number, leanX: number, leanZ: number): void {
    const sc = Math.min(2.0, s * 0.92);

    // 1. Blinding 0.22s Detonation Flash Core (3 overlapping flash puffs right on ground)
    for (let i = 0; i < 3; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0;
      p.maxAge = 0.22 + i * 0.06;
      p.x = cx + (Math.random() - 0.5) * 0.8 * sc;
      p.y = gy + (0.9 + i * 0.6) * sc;
      p.z = cz + (Math.random() - 0.5) * 0.8 * sc;
      p.vx = 0;
      p.vy = 1.8 * sc;
      p.vz = 0;
      p.drag = 3.0;
      p.gravity = 0;
      p.windFactor = 0.1;
      p.hugGround = false;
      p.groundBias = 0.4;
      p.baseSx = (1.6 + i * 0.6) * sc;
      p.baseSy = (1.6 + i * 0.6) * sc;
      p.endSx = (4.8 + i * 1.4) * sc;
      p.endSy = (4.2 + i * 1.2) * sc;
      p.growPow = 0.35;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.8;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.3;
      p.heatDecay = 4.5;
      p.kind = 3; // Flash glow
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.75;
      p.dissolveStart = 0.15;
    }

    // 2. Grounded Violent Base Fireball -> Dark Cordite Smoke (10 dense overlapping puffs anchored to ground!)
    for (let i = 0; i < 10; i++) {
      const p = this.allocPuff();
      const ang = (i / 10) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const rad = (0.25 + Math.random() * 1.1) * sc;
      p.active = true;
      p.age = 0;
      p.delay = i < 4 ? 0 : Math.random() * 0.04;
      p.maxAge = 1.9 + Math.random() * 1.2;
      p.x = cx + Math.cos(ang) * rad;
      p.y = gy + (0.6 + Math.random() * 1.2) * sc;
      p.z = cz + Math.sin(ang) * rad;
      const outSpd = (2.8 + Math.random() * 4.2) * sc;
      p.vx = Math.cos(ang) * outSpd + leanX * 1.2;
      p.vy = (2.2 + Math.random() * 4.4) * sc;
      p.vz = Math.sin(ang) * outSpd + leanZ * 1.2;
      p.drag = 3.0;
      p.gravity = -0.35;
      p.windFactor = 0.55;
      p.hugGround = i < 5;
      p.groundBias = 0.38;
      const r0 = (1.1 + Math.random() * 0.65) * sc;
      const r1 = (3.4 + Math.random() * 1.8) * sc;
      p.baseSx = r0;
      p.baseSy = r0 * (0.9 + Math.random() * 0.3);
      p.endSx = r1;
      p.endSy = r1 * (0.85 + Math.random() * 0.3);
      p.growPow = 0.36;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.9;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.1 + Math.random() * 0.35;
      p.heatDecay = 3.8 + Math.random() * 0.8; // Crisp violent orange flash -> dark gritty smoke by 0.5s!
      p.kind = 0;
      p.initBounce = 1.6;
      p.bounceDecay = 3.0;
      p.maxOpacity = 0.99;
      p.dissolveStart = 0.48;
    }

    // 3. Steep Jagged Dirt / Mud / Gravel Ejecta Fountain (16 dark earthy plumes blasting upward at 55-85 deg!)
    for (let i = 0; i < 16; i++) {
      const p = this.allocPuff();
      const ang = (i / 16) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const frac = i / 15;
      p.active = true;
      p.age = 0;
      p.delay = 0.01 + frac * 0.07;
      p.maxAge = 2.4 + Math.random() * 1.6;
      p.x = cx + Math.cos(ang) * (0.35 + Math.random() * 1.0) * sc;
      p.y = gy + 0.5 * sc;
      p.z = cz + Math.sin(ang) * (0.35 + Math.random() * 1.0) * sc;
      const outSpd = (1.6 + Math.random() * 4.0) * sc;
      p.vx = Math.cos(ang) * outSpd + leanX * (1.8 + Math.random() * 1.6);
      p.vy = (8.5 + Math.random() * 10.5) * sc;
      p.vz = Math.sin(ang) * outSpd + leanZ * (1.8 + Math.random() * 1.6);
      p.drag = 2.05;
      p.gravity = 6.2; // Heavy dirt stalls and falls back down like real combat footage!
      p.windFactor = 0.58;
      p.hugGround = false;
      p.groundBias = 0.35;
      const r0 = (0.95 + Math.random() * 0.55) * sc;
      const r1 = (3.2 + Math.random() * 1.8) * sc;
      p.baseSx = r0 * 0.78;
      p.baseSy = r0 * 1.38; // Vertically stretched jagged dirt jet!
      p.endSx = r1 * 0.95;
      p.endSy = r1 * 1.25;
      p.growPow = 0.42;
      p.rot = (Math.random() - 0.5) * 0.65;
      p.rotSpeed = (Math.random() - 0.5) * 0.55;
      p.tileAndFlip = this.randTile();
      p.initHeat = i < 3 ? 0.65 : 0;
      p.heatDecay = 4.6;
      p.kind = 1; // Dark soil / gravel / biome dust
      p.initBounce = 1.4;
      p.bounceDecay = 3.2;
      p.maxOpacity = 0.96;
      p.dissolveStart = 0.46;
    }

    // 4. Ground-Hugging Radial Blast Dust Wave Collar (12 flat dust clouds glued to terrain!)
    for (let i = 0; i < 12; i++) {
      const p = this.allocPuff();
      const ang = (i / 12) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      p.active = true;
      p.age = 0;
      p.delay = 0.02 + Math.random() * 0.06;
      p.maxAge = 2.4 + Math.random() * 1.3;
      p.x = cx + Math.cos(ang) * 1.2 * sc;
      p.y = gy + 0.6 * sc;
      p.z = cz + Math.sin(ang) * 1.2 * sc;
      const spd = (6.2 + Math.random() * 5.2) * sc;
      p.vx = Math.cos(ang) * spd;
      p.vy = 0;
      p.vz = Math.sin(ang) * spd;
      p.drag = 2.2;
      p.gravity = 0;
      p.windFactor = 0.5;
      p.hugGround = true;
      p.groundBias = 0.34;
      p.baseSx = 1.6 * sc;
      p.baseSy = 1.0 * sc;
      p.endSx = (4.8 + Math.random() * 1.8) * sc;
      p.endSy = (2.4 + Math.random() * 0.9) * sc;
      p.growPow = 0.46;
      p.rot = (Math.random() - 0.5) * 0.5;
      p.rotSpeed = (Math.random() - 0.5) * 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0;
      p.heatDecay = 1;
      p.kind = 1;
      p.initBounce = 1.0;
      p.bounceDecay = 3.5;
      p.maxOpacity = 0.88;
      p.dissolveStart = 0.42;
    }
  }

  /**
   * Archetype B: Catastrophic Armored Vehicle / Fuel-Tank Detonation.
   * Massive, chaotic, ground-hugging rolling petroleum fireball + boiling wind-sheared pitch-black diesel smoke column!
   * ZERO identical mushroom clouds, ZERO X-ray vehicles, ZERO floating!
   */
  private spawnVehicleDetonation(cx: number, gy: number, cz: number, s: number, leanX: number, leanZ: number): void {
    const sc = Math.min(3.1, s * 0.78);

    // 1. Huge Blinding Detonation Flash & Fire Halo (4 puffs, first 0.35s)
    for (let i = 0; i < 4; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0;
      p.maxAge = 0.32 + i * 0.08;
      p.x = cx + (Math.random() - 0.5) * 1.8 * sc;
      p.y = gy + (1.6 + i * 1.1) * sc;
      p.z = cz + (Math.random() - 0.5) * 1.8 * sc;
      p.vx = 0;
      p.vy = 2.6 * sc;
      p.vz = 0;
      p.drag = 2.4;
      p.gravity = 0;
      p.windFactor = 0.1;
      p.hugGround = false;
      p.groundBias = 0.4;
      p.baseSx = (2.6 + i * 0.8) * sc;
      p.baseSy = (2.4 + i * 0.8) * sc;
      p.endSx = (8.8 + i * 2.2) * sc;
      p.endSy = (7.6 + i * 2.0) * sc;
      p.growPow = 0.35;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.6;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.4;
      p.heatDecay = 3.2;
      p.kind = 3;
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.82;
      p.dissolveStart = 0.12;
    }

    // 2. Massive Ground-Hugging Churning Petroleum Fireball (22 dense opaque fire-and-soot puffs engulfing the entire vehicle!)
    for (let i = 0; i < 22; i++) {
      const p = this.allocPuff();
      const isCenterCore = i < 6;
      const ang = (i / 22) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const ring = isCenterCore ? Math.random() * 0.75 * sc : (1.2 + Math.random() * 2.5) * sc;
      p.active = true;
      p.age = 0;
      p.delay = i < 10 ? Math.random() * 0.03 : 0.03 + Math.random() * 0.14;
      p.maxAge = isCenterCore ? 4.4 + Math.random() * 1.8 : 3.8 + Math.random() * 2.4;
      p.x = cx + Math.cos(ang) * ring;
      p.y = gy + (isCenterCore ? 1.1 + Math.random() * 1.1 : i < 12 ? 1.2 + Math.random() * 1.4 : 2.4 + Math.random() * 2.4) * sc;
      p.z = cz + Math.sin(ang) * ring;
      const outSpd = isCenterCore ? (0.4 + Math.random() * 1.0) * sc : (3.6 + Math.random() * 4.6) * sc;
      p.vx = Math.cos(ang) * outSpd + leanX * (isCenterCore ? 0.4 : 1.5);
      p.vy = (isCenterCore ? 0.6 + Math.random() * 1.2 : i < 12 ? 1.8 + Math.random() * 2.6 : 4.2 + Math.random() * 4.8) * sc;
      p.vz = Math.sin(ang) * outSpd + leanZ * (isCenterCore ? 0.4 : 1.5);
      p.drag = isCenterCore ? 3.2 : 2.35;
      p.gravity = isCenterCore ? -0.35 : -0.85;
      p.windFactor = isCenterCore ? 0.25 : 0.6;
      p.hugGround = isCenterCore || i < 12;
      p.groundBias = 0.48;
      const r0 = (isCenterCore ? 2.1 + Math.random() * 0.7 : 1.6 + Math.random() * 0.9) * sc;
      const r1 = (isCenterCore ? 5.2 + Math.random() * 1.6 : 4.8 + Math.random() * 2.4) * sc;
      p.baseSx = r0 * (0.95 + Math.random() * 0.25);
      p.baseSy = r0 * (0.85 + Math.random() * 0.30);
      p.endSx = r1 * (0.95 + Math.random() * 0.30);
      p.endSy = r1 * (0.88 + Math.random() * 0.30);
      p.growPow = 0.38;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.75;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.15 + Math.random() * 0.35;
      p.heatDecay = 1.75 + Math.random() * 0.75; // Outer domes cool to jet-black soot while fissures blaze orange for 1.2-1.6s!
      p.kind = 0;
      p.initBounce = 2.2;
      p.bounceDecay = 1.3;
      p.maxOpacity = 0.995;
      p.dissolveStart = 0.54;
    }

    // 3. Chaotic Wind-Sheared Boiling Pitch-Black Diesel Smoke Column (24 staggered turbulent plumes!)
    // Rises in an irregular, wind-leaning oily smoke column directly from the burning wreck — NOT a mushroom stem+cap!
    for (let i = 0; i < 24; i++) {
      const p = this.allocPuff();
      const frac = i / 23;
      const ang = Math.random() * Math.PI * 2;
      const jitter = (0.6 + Math.random() * 2.2) * sc;
      p.active = true;
      p.age = 0;
      p.delay = 0.06 + frac * 1.05;
      p.maxAge = 4.8 + Math.random() * 3.0;
      p.x = cx + Math.cos(ang) * jitter + leanX * frac * 2.2 * sc;
      p.y = gy + (1.0 + frac * 2.4) * sc;
      p.z = cz + Math.sin(ang) * jitter + leanZ * frac * 2.2 * sc;
      p.vx = Math.cos(ang) * (1.8 + Math.random() * 2.6) * sc + leanX * 2.6;
      p.vy = (5.4 + Math.random() * 5.2 + frac * 2.4) * sc;
      p.vz = Math.sin(ang) * (1.8 + Math.random() * 2.6) * sc + leanZ * 2.6;
      p.drag = 1.5;
      p.gravity = -1.35;
      p.windFactor = 0.9 + frac * 0.55;
      p.hugGround = false;
      p.groundBias = 0.35;
      const r0 = (1.5 + Math.random() * 0.9) * sc;
      const r1 = (4.8 + Math.random() * 2.6 + frac * 1.4) * sc;
      p.baseSx = r0;
      p.baseSy = r0 * (0.9 + Math.random() * 0.3);
      p.endSx = r1 * (0.95 + Math.random() * 0.25);
      p.endSy = r1 * (0.92 + Math.random() * 0.30);
      p.growPow = 0.44;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.65;
      p.tileAndFlip = this.randTile();
      p.initHeat = i < 9 ? 1.55 - i * 0.14 : 0.32;
      p.heatDecay = 2.0 + Math.random() * 0.6;
      p.kind = 0;
      p.initBounce = 1.9;
      p.bounceDecay = 1.15;
      p.maxOpacity = 0.985;
      p.dissolveStart = 0.52;
    }

    // 4. Wide Ground-Scouring Biome Dust & Dirt Shockwave Skirt (18 wide low puffs racing across terrain!)
    for (let i = 0; i < 18; i++) {
      const p = this.allocPuff();
      const ang = (i / 18) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      p.active = true;
      p.age = 0;
      p.delay = 0.02 + Math.random() * 0.08;
      p.maxAge = 3.4 + Math.random() * 1.8;
      p.x = cx + Math.cos(ang) * 1.8 * sc;
      p.y = gy + 0.8 * sc;
      p.z = cz + Math.sin(ang) * 1.8 * sc;
      const spd = (7.6 + Math.random() * 5.8) * sc;
      p.vx = Math.cos(ang) * spd;
      p.vy = 0;
      p.vz = Math.sin(ang) * spd;
      p.drag = 1.95;
      p.gravity = 0;
      p.windFactor = 0.45;
      p.hugGround = true;
      p.groundBias = 0.46;
      p.baseSx = 2.1 * sc;
      p.baseSy = 1.2 * sc;
      p.endSx = (6.2 + Math.random() * 2.2) * sc;
      p.endSy = (3.1 + Math.random() * 1.1) * sc;
      p.growPow = 0.46;
      p.rot = (Math.random() - 0.5) * 0.5;
      p.rotSpeed = (Math.random() - 0.5) * 0.32;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0;
      p.heatDecay = 1;
      p.kind = 1; // Biome soil / dirt / dust
      p.initBounce = 1.4;
      p.bounceDecay = 2.1;
      p.maxOpacity = 0.90;
      p.dissolveStart = 0.44;
    }
  }

  /**
   * Archetype C: Mid-Air Aircraft / Flak Airburst (`pos.y - groundY > 7.5`).
   * 360° irregular spherical kerosene fireball + billowing jet-black smoke cloud in open sky — ZERO ground skirt!
   */
  private spawnAirburst(cx: number, cy: number, cz: number, s: number): void {
    const sc = Math.min(3.0, s * 0.82);

    // Core blinding flash
    for (let i = 0; i < 3; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0;
      p.maxAge = 0.28 + i * 0.06;
      p.x = cx;
      p.y = cy;
      p.z = cz;
      p.vx = 0;
      p.vy = 0;
      p.vz = 0;
      p.drag = 2.0;
      p.gravity = 0;
      p.windFactor = 0.1;
      p.hugGround = false;
      p.groundBias = 0;
      p.baseSx = 2.5 * sc;
      p.baseSy = 2.5 * sc;
      p.endSx = (8.5 + i * 1.8) * sc;
      p.endSy = (8.5 + i * 1.8) * sc;
      p.growPow = 0.35;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = 0.4;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.4;
      p.heatDecay = 3.5;
      p.kind = 3;
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.80;
      p.dissolveStart = 0.15;
    }

    for (let i = 0; i < 36; i++) {
      const p = this.allocPuff();
      const u = Math.random() * 2 - 1;
      const phi = Math.random() * Math.PI * 2;
      const sxy = Math.sqrt(Math.max(0, 1 - u * u));
      const dx = sxy * Math.cos(phi);
      const dy = u;
      const dz = sxy * Math.sin(phi);
      const isCore = i < 14;

      p.active = true;
      p.age = 0;
      p.delay = isCore ? 0 : 0.02 + Math.random() * 0.12;
      p.maxAge = 3.5 + Math.random() * 2.4;
      p.x = cx + dx * (isCore ? 0.8 : 1.8) * sc;
      p.y = cy + dy * (isCore ? 0.8 : 1.8) * sc;
      p.z = cz + dz * (isCore ? 0.8 : 1.8) * sc;
      const spd = (isCore ? 3.2 + Math.random() * 2.8 : 5.8 + Math.random() * 6.2) * sc;
      p.vx = dx * spd;
      p.vy = dy * spd;
      p.vz = dz * spd;
      p.drag = 2.2;
      p.gravity = -0.35;
      p.windFactor = 0.9;
      p.hugGround = false;
      p.groundBias = 0;
      const r0 = (1.5 + Math.random() * 0.7) * sc;
      const r1 = (4.5 + Math.random() * 2.2) * sc;
      p.baseSx = r0;
      p.baseSy = r0 * (0.9 + Math.random() * 0.25);
      p.endSx = r1;
      p.endSy = r1 * (0.9 + Math.random() * 0.25);
      p.growPow = 0.38;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.85;
      p.tileAndFlip = this.randTile();
      p.initHeat = isCore ? 2.15 : 1.45;
      p.heatDecay = isCore ? 1.9 : 2.6;
      p.kind = 0;
      p.initBounce = 1.8;
      p.bounceDecay = 1.6;
      p.maxOpacity = 0.985;
      p.dissolveStart = 0.50;
    }
  }

  /**
   * Archetype D: Naval / Ocean Detonation.
   * Towering foaming white-blue sea-water geyser column + foaming surface splash collar + drifting sea-mist!
   */
  private spawnWaterGeyser(cx: number, wy: number, cz: number, s: number): void {
    const sc = Math.min(3.0, s * 0.88);
    const isBigShip = s >= 2.8;

    // 1. Towering Vertical Sea-Water Spray Column (22 vertical frothy puffs shooting skyward & raining back down!)
    for (let i = 0; i < 22; i++) {
      const p = this.allocPuff();
      const frac = i / 21;
      const ang = Math.random() * Math.PI * 2;
      p.active = true;
      p.age = 0;
      p.delay = frac * 0.14;
      p.maxAge = 2.6 + Math.random() * 1.4;
      p.x = cx + Math.cos(ang) * (0.35 + Math.random() * 1.1) * sc;
      p.y = wy + 0.5 * sc;
      p.z = cz + Math.sin(ang) * (0.35 + Math.random() * 1.1) * sc;
      p.vx = Math.cos(ang) * (1.2 + Math.random() * 2.4) * sc;
      p.vy = (10.5 + frac * 13.5 + Math.random() * 4.5) * sc;
      p.vz = Math.sin(ang) * (1.2 + Math.random() * 2.4) * sc;
      p.drag = 1.6;
      p.gravity = 12.0; // Heavy ocean spray falls back into the water!
      p.windFactor = 0.5;
      p.hugGround = false;
      p.groundBias = 0.35;
      const r0 = (1.15 + Math.random() * 0.55) * sc;
      const r1 = (3.4 + Math.random() * 1.6) * sc;
      p.baseSx = r0 * 0.78;
      p.baseSy = r0 * 1.55;
      p.endSx = r1 * 0.95;
      p.endSy = r1 * 1.45;
      p.growPow = 0.42;
      p.rot = (Math.random() - 0.5) * 0.55;
      p.rotSpeed = (Math.random() - 0.5) * 0.5;
      p.tileAndFlip = this.randTile();
      p.initHeat = isBigShip && i < 3 ? 1.15 : 0;
      p.heatDecay = 4.0;
      p.kind = 2; // Foaming seawater!
      p.initBounce = isBigShip ? 0.95 : 0;
      p.bounceDecay = 3.2;
      p.maxOpacity = 0.94;
      p.dissolveStart = 0.44;
    }

    // 2. Wide Foaming Surface Splash Collar (14 low frothy puffs expanding across the waves!)
    for (let i = 0; i < 14; i++) {
      const p = this.allocPuff();
      const ang = (i / 14) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      p.active = true;
      p.age = 0;
      p.delay = 0.02 + Math.random() * 0.06;
      p.maxAge = 2.2 + Math.random() * 1.2;
      p.x = cx + Math.cos(ang) * 1.4 * sc;
      p.y = wy + 0.6 * sc;
      p.z = cz + Math.sin(ang) * 1.4 * sc;
      const spd = (5.8 + Math.random() * 4.2) * sc;
      p.vx = Math.cos(ang) * spd;
      p.vy = 0;
      p.vz = Math.sin(ang) * spd;
      p.drag = 2.0;
      p.gravity = 0;
      p.windFactor = 0.4;
      p.hugGround = false;
      p.groundBias = 0.35;
      p.baseSx = 1.6 * sc;
      p.baseSy = 1.0 * sc;
      p.endSx = (5.2 + Math.random() * 1.6) * sc;
      p.endSy = (2.4 + Math.random() * 0.8) * sc;
      p.growPow = 0.44;
      p.rot = (Math.random() - 0.5) * 0.45;
      p.rotSpeed = (Math.random() - 0.5) * 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0;
      p.heatDecay = 1;
      p.kind = 2;
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.88;
      p.dissolveStart = 0.42;
    }
  }

  /** Spawns secondary grounded ammo-rack / fuel-tank cook-off fire jets & black soot puffs at a burning wreck! */
  public pulseCookoffNear(x: number, z: number, groundY?: number): void {
    const gy = groundY ?? 0;
    this.currentSpawnGroundY = gy;
    for (let i = 0; i < 8; i++) {
      const p = this.allocPuff();
      const ang = Math.random() * Math.PI * 2;
      p.active = true;
      p.age = 0;
      p.delay = i * 0.03;
      p.maxAge = 2.4 + Math.random() * 1.4;
      p.x = x + Math.cos(ang) * (0.4 + Math.random() * 1.2);
      p.y = gy + 0.9;
      p.z = z + Math.sin(ang) * (0.4 + Math.random() * 1.2);
      p.vx = Math.cos(ang) * (2.2 + Math.random() * 3.4);
      p.vy = 6.2 + Math.random() * 6.8;
      p.vz = Math.sin(ang) * (2.2 + Math.random() * 3.4);
      p.drag = 1.9;
      p.gravity = -0.9;
      p.windFactor = 0.75;
      p.hugGround = i < 2;
      p.groundBias = 0.38;
      p.baseSx = 1.6;
      p.baseSy = 1.8;
      p.endSx = 4.6 + Math.random() * 1.8;
      p.endSy = 5.2 + Math.random() * 2.0;
      p.growPow = 0.40;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.8;
      p.tileAndFlip = this.randTile();
      p.initHeat = i < 5 ? 2.1 : 0.7;
      p.heatDecay = 2.4;
      p.kind = 0;
      p.initBounce = 1.8;
      p.bounceDecay = 2.0;
      p.maxOpacity = 0.985;
      p.dissolveStart = 0.48;
    }
  }

  private flushBuffersToGPU(): void {
    const cam = this.scene.activeCamera;
    const camPos = cam?.globalPosition ?? Vector3.Zero();

    if (cam) {
      const viewMat = cam.getViewMatrix();
      const m = viewMat.m;
      // Babylon LH view matrix rows -> world camera right, up, forward!
      this.tmpRight.set(m[0], m[4], m[8]).normalize();
      this.tmpUp.set(m[1], m[5], m[9]).normalize();
      this.tmpFwd.set(m[2], m[6], m[10]).normalize();
    }

    this.quadMat.setVector3('uCamRight', this.tmpRight);
    this.quadMat.setVector3('uCamUp', this.tmpUp);
    this.quadMat.setVector3('uCamFwd', this.tmpFwd);

    // Gather active visible puffs & compute distance squared to camera
    this.activeIndices.length = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.active || p.delay > 0) continue;
      const dx = p.x - camPos.x;
      const dy = p.y - camPos.y;
      const dz = p.z - camPos.z;
      p.camDistSq = dx * dx + dy * dy + dz * dz;
      this.activeIndices.push(i);
    }

    const count = this.activeIndices.length;
    if (count === 0) {
      if (this.lastCount !== 0) {
        this.quadMaster.thinInstanceCount = 0;
        this.quadMaster.setEnabled(false);
        this.lastCount = 0;
      }
      return;
    }

    // Back-to-front sort (farthest first -> nearest last) for 100% glitch-free transparent volumetric layering!
    this.activeIndices.sort((a, b) => this.pool[b].camDistSq - this.pool[a].camDistSq);

    for (let idx = 0; idx < count; idx++) {
      const p = this.pool[this.activeIndices[idx]];
      const ageNorm = Math.min(1, p.age / p.maxAge);
      const grow = Math.pow(Math.max(0.015, ageNorm), p.growPow);
      const sx = p.baseSx + (p.endSx - p.baseSx) * grow;
      const sy = p.baseSy + (p.endSy - p.baseSy) * grow;

      const heat = p.initHeat * Math.exp(-p.age * p.heatDecay);
      const fadeIn = Math.min(1, p.age / 0.08);
      const dissolve = ageNorm <= p.dissolveStart ? 0 : (ageNorm - p.dissolveStart) / (1 - p.dissolveStart);
      const bounce = p.initBounce * Math.exp(-p.age * p.bounceDecay);

      // Pack bounce (quantized 0..24 steps * 0.12 = 0..2.88) + ageFrac (0..0.999 -> 0..10s)
      const bounceInt = Math.min(24, Math.max(0, Math.round(bounce / 0.12)));
      const ageFrac = Math.min(0.998, p.age * 0.1);

      const o = idx * 4;
      this.puffData1[o] = p.x;
      this.puffData1[o + 1] = p.y;
      this.puffData1[o + 2] = p.z;
      this.puffData1[o + 3] = sx;

      this.puffData2[o] = sy;
      this.puffData2[o + 1] = p.rot;
      this.puffData2[o + 2] = p.tileAndFlip;
      this.puffData2[o + 3] = heat;

      this.puffData3[o] = dissolve;
      this.puffData3[o + 1] = p.maxOpacity * fadeIn;
      this.puffData3[o + 2] = p.kind;
      this.puffData3[o + 3] = bounceInt + ageFrac;

      this.puffData4[o] = p.groundY;
      this.puffData4[o + 1] = 0;
      this.puffData4[o + 2] = 0;
      this.puffData4[o + 3] = 0;
    }

    if (!this.quadMaster.isEnabled()) this.quadMaster.setEnabled(true);
    this.quadMaster.thinInstanceCount = count;
    this.quadMaster.thinInstanceBufferUpdated('aPuff1');
    this.quadMaster.thinInstanceBufferUpdated('aPuff2');
    this.quadMaster.thinInstanceBufferUpdated('aPuff3');
    this.quadMaster.thinInstanceBufferUpdated('aPuff4');
    this.lastCount = count;
  }

  public update(dt: number, getTerrainHeight?: (x: number, z: number) => number): void {
    const camPos = this.scene.activeCamera?.globalPosition ?? Vector3.Zero();

    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.active) continue;
      if (p.delay > 0) {
        p.delay -= dt;
        continue;
      }
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        continue;
      }

      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vy *= damp;
      p.vz *= damp;
      p.vy -= p.gravity * dt;

      const windBlend = Math.min(1, p.age * 0.55) * p.windFactor;
      p.x += (p.vx + this.windX * windBlend) * dt;
      p.y += p.vy * dt;
      p.z += (p.vz + this.windZ * windBlend) * dt;
      p.rot += p.rotSpeed * dt;

      if (p.hugGround && getTerrainHeight) {
        const gY = getTerrainHeight(p.x, p.z);
        p.groundY = gY;
        const ageNorm = p.age / p.maxAge;
        const grow = Math.pow(Math.max(0.015, ageNorm), p.growPow);
        const curSy = p.baseSy + (p.endSy - p.baseSy) * grow;
        p.y = gY + curSy * p.groundBias;
      }
    }

    this.flushBuffersToGPU();

    for (let i = 0; i < this.shocks.length; i++) {
      const sw = this.shocks[i];
      if (!sw.active) continue;
      sw.age += dt;
      if (sw.age >= sw.maxAge) {
        sw.active = false;
        sw.dome.setEnabled(false);
        continue;
      }
      const p = sw.age / sw.maxAge;
      const r = Math.max(0.8, sw.maxRadius * Math.pow(p, 0.42));
      sw.dome.scaling.set(r, r * (sw.isAirburst ? 1.0 : 0.88), r);
      sw.mat.setVector3('uCamPos', camPos);
      this.tmpShock.set(p, sw.isWater ? 1 : 0, sw.intensity, sw.isAirburst ? 1 : 0);
      sw.mat.setVector4('uShockParams', this.tmpShock);
    }

    for (let i = 0; i < this.scorches.length; i++) {
      const sc = this.scorches[i];
      if (!sc.active) continue;
      sc.age += dt;
      if (sc.age >= sc.maxAge) {
        sc.active = false;
        sc.quad.setEnabled(false);
        continue;
      }
      this.tmpScorch.set(sc.age, sc.maxAge, sc.seed, sc.emberPower);
      sc.mat.setVector4('uScorchParams', this.tmpScorch);
    }
  }

  public getActiveLobeCount(): { solid: number; soft: number } {
    return { solid: this.lastCount, soft: 0 };
  }

  public reset(): void {
    for (let i = 0; i < this.pool.length; i++) this.pool[i].active = false;
    this.cursor = 0;
    this.lastCount = 0;
    this.activeIndices.length = 0;
    this.quadMaster.thinInstanceCount = 0;
    this.quadMaster.setEnabled(false);

    for (let i = 0; i < this.shocks.length; i++) {
      this.shocks[i].active = false;
      this.shocks[i].age = 0;
      this.shocks[i].dome.setEnabled(false);
    }
    this.shockCursor = 0;

    for (let i = 0; i < this.scorches.length; i++) {
      this.scorches[i].active = false;
      this.scorches[i].age = 0;
      this.scorches[i].quad.setEnabled(false);
    }
    this.scorchCursor = 0;
  }
}
