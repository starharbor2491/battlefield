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
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;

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

  // True world-space pixel height BEFORE depth pull so ground-contact feathering matches terrain accurately
  vec3 centerPos = aPuff1.xyz;
  vec3 unpulledWp = centerPos + uCamRight * rotated.x + uCamUp * rotated.y;

  // Volumetric Sphere Front-Surface Perspective Depth Pull:
  // A 3D smoke puff of radius R extends R meters closer to the camera than its center. Pulling the billboard plane
  // toward uCamPos by up to 0.88*R with exact perspective scale correction preserves 100% identical screen size &
  // position while fixing hardware Z-tests so vehicles inside/behind smoke NEVER draw in front of the smoke!
  vec3 toCam = uCamPos - centerPos;
  float dist = length(toCam);
  float fwdDist = dot(centerPos - uCamPos, uCamFwd);
  vec3 dirToCam = toCam / max(0.001, dist);
  float approxRadius = max(sizeX, sizeY) * 0.88;
  float pull = fwdDist > 1.0 ? min(approxRadius, max(0.0, fwdDist - 1.0)) : 0.0;
  float perspFix = max(0.08, (dist - pull) / max(0.01, dist));
  vec3 wp = (centerPos + dirToCam * pull) + (uCamRight * rotated.x + uCamUp * rotated.y) * perspFix;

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
  vAge = fract(packed) * 24.0;
  vHeightAboveGround = unpulledWp.y - aPuff4.x;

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
uniform float uThermal;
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
  // Real 8-14um LWIR thermal sees straight through smoke, dust, tactical smoke screens & cooled soot!
  if (uThermal > 0.5 && vKind < 2.5 && (vKind > 0.5 || vHeat < 0.32)) discard;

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
    if (flare < 0.004) discard;
    vec3 col = blackbody(vHeat * (0.45 + 0.95 * falloff));
    vec3 mapped = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
    gl_FragColor = vec4(mapped, clamp(flare, 0.0, 0.90));
    return;
  }

  // Real-time turbulent flow distortion so every billowing puff visibly churns and curls alive (ONLY 2 texture taps total!)
  vec2 flowUv = luv * 1.45 + vec2(vTileOrigin.x * 1.7 + vTileOrigin.y * 0.9, -vAge * 0.18);
  vec4 flowSamp = texture2D(uFlowTex, flowUv);
  vec2 flowDisp = (flowSamp.rg - 0.5) * (0.038 + 0.030 * min(1.0, vAge * 0.35));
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

  // Smooth gradual optical thinning + gentle fractal edge erosion -> smoke FADES smoothly to 0 instead of popping out!
  float erodeCut = vDissolve * 0.52;
  float softMask = smoothstep(0.04 + erodeCut, 0.38 + erodeCut * 0.65, turbEdge);
  float smoothDissolveFade = pow(clamp(1.0 - vDissolve, 0.0, 1.0), 1.35);

  // Soft turbulent ground-contact feathering eliminates straight horizontal knife-cuts where puffs meet terrain!
  float groundSoft = smoothstep(-0.30, 0.95, vHeightAboveGround + (fineNoise - 0.42) * 1.15);

  float alpha = clamp(softMask * groundSoft * vOpacity * smoothDissolveFade, 0.0, 0.995);
  if (alpha < 0.005) discard;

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
    // Kind 1: Gritty earth dust & creamy sunlit tactical smoke screen billows (smooth cohesive shading, zero bright outline rings!)
    vec3 darkEarth = vec3(0.22, 0.215, 0.205);
    vec3 dustyGrit = mix(uDustTint * 0.88, vec3(0.48, 0.48, 0.47), 0.50);
    baseAlbedo = mix(darkEarth, dustyGrit, clamp(0.38 + sunWrap * 0.42 + fineNoise * 0.20, 0.0, 1.0));
  } else {
    // Kind 0: Rich pitch-black oily diesel carbon soot lightening smoothly into dispersing grey smoke as it fades
    vec3 oilSoot = vec3(0.052, 0.050, 0.049);
    vec3 darkSmoke = vec3(0.28, 0.285, 0.295);
    baseAlbedo = mix(oilSoot, darkSmoke, smoothstep(0.06, 0.90, vDissolve));
  }

  vec3 sunLight = vec3(1.56, 1.38, 1.16) * (sunWrap + sunFront);
  vec3 skyLight = vec3(0.28, 0.35, 0.45) * upAO;
  vec3 litCol = baseAlbedo * (sunLight + skyLight) * billowAO;

  // Gentle backlit thin-edge scattering (no bright contour rings!)
  litCol += baseAlbedo * vec3(1.18, 1.08, 0.94) * backScatter * (vKind > 1.5 ? 0.35 : 0.16);

  // Hot fiery orange bounce light from detonation core illuminating undersides & crevices of black smoke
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

  if (uThermal > 0.5) {
    // In LWIR thermal, discard cool opaque soot shells around active fireballs so ONLY blazing incandescent fire radiates
    float fireMag = max(fireEmit.r, max(fireEmit.g, fireEmit.b));
    if (fireMag < 0.22) discard;
    alpha *= smoothstep(0.22, 0.85, fireMag);
    litCol = vec3(0.0);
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

const MAX_PUFFS = 600;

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
          'uCamPos',
          'uCamRight',
          'uCamUp',
          'uCamFwd',
          'uSunDir',
          'uDustTint',
          'uThermal',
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
    this.quadMat.setFloat('uThermal', 0);
    this.quadMat.setVector3('uCamPos', Vector3.Zero());
    this.quadMat.setVector3('uCamRight', this.tmpRight);
    this.quadMat.setVector3('uCamUp', this.tmpUp);
    this.quadMat.setVector3('uCamFwd', this.tmpFwd);
    this.scene.onBeforeRenderObservable.add(() => {
      if (this.lastCount === 0) return;
      const cam = this.scene.activeCamera;
      if (!cam) return;
      const m = cam.getViewMatrix().m;
      this.tmpRight.set(m[0], m[4], m[8]).normalize();
      this.tmpUp.set(m[1], m[5], m[9]).normalize();
      this.tmpFwd.set(m[2], m[6], m[10]).normalize();
      this.quadMat.setVector3('uCamPos', cam.globalPosition);
      this.quadMat.setVector3('uCamRight', this.tmpRight);
      this.quadMat.setVector3('uCamUp', this.tmpUp);
      this.quadMat.setVector3('uCamFwd', this.tmpFwd);
    });

    this.quadMaster = MeshBuilder.CreatePlane('vfx_pyro_quad_master', { size: 2.0 }, this.scene);
    this.quadMaster.material = this.quadMat;
    this.quadMaster.isPickable = false;
    this.quadMaster.alwaysSelectAsActiveMesh = true;
    this.quadMaster.doNotSyncBoundingInfo = true;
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

  public setThermalMode(active: boolean): void {
    this.quadMat.setFloat('uThermal', active ? 1.0 : 0.0);
  }

  /**
   * Colossal 475 kt Thermonuclear Island-Annihilator Explosion:
   * Blinding thermal flash, towering superheated fireball core, billowing mushroom stem & anvil crown
   * rising 240m+ into the sky, wide ground Mach-stem surge collar, and massive 220m shockwave dome!
   */
  public spawnNuclearExplosion(pos: Vector3, groundY: number): void {
    const baseY = Math.max(groundY, 0);
    this.currentSpawnGroundY = baseY - 2.0;

    // 1. Blinding Thermonuclear Double-Flash Core
    for (let i = 0; i < 4; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = i * 0.04;
      p.maxAge = 2.8 + i * 0.6;
      p.x = pos.x + (Math.random() - 0.5) * 14;
      p.y = baseY + 26 + i * 10;
      p.z = pos.z + (Math.random() - 0.5) * 14;
      p.vx = 0;
      p.vy = 16 + i * 4;
      p.vz = 0;
      p.drag = 0.45;
      p.gravity = -1.5;
      p.windFactor = 0.05;
      p.baseSx = 32 + i * 10;
      p.baseSy = 32 + i * 10;
      p.endSx = 128 + i * 26;
      p.endSy = 120 + i * 22;
      p.growPow = 0.42;
      p.rot = Math.random() * Math.PI * 2;
      p.rotSpeed = (Math.random() - 0.5) * 0.25;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.4;
      p.heatDecay = 0.55;
      p.maxOpacity = 0.96;
      p.kind = 3;
      p.initBounce = 2.2;
      p.bounceDecay = 0.65;
      p.dissolveStart = 0.48;
      p.hugGround = false;
      p.groundBias = 0;
      p.groundY = baseY;
    }

    // 2. Superheated Rising Toroidal Nuclear Mushroom Cap (26 giant incandescent -> glowing soot billows!)
    for (let i = 0; i < 26; i++) {
      const ang = (i / 26) * Math.PI * 2 + (Math.random() - 0.5) * 0.22;
      const ringR = 14 + (i % 3) * 18 + Math.random() * 14;
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0.05 + (i % 5) * 0.06;
      p.maxAge = 24 + Math.random() * 10;
      p.x = pos.x + Math.cos(ang) * ringR;
      p.y = baseY + 24 + (i % 4) * 14;
      p.z = pos.z + Math.sin(ang) * ringR;
      p.vx = Math.cos(ang) * (16 + Math.random() * 16);
      p.vy = 26 + Math.random() * 16;
      p.vz = Math.sin(ang) * (16 + Math.random() * 16);
      p.drag = 0.22;
      p.gravity = -0.35;
      p.windFactor = 0.14;
      p.baseSx = 26 + Math.random() * 12;
      p.baseSy = 22 + Math.random() * 10;
      p.endSx = 84 + Math.random() * 34;
      p.endSy = 64 + Math.random() * 24;
      p.growPow = 0.48;
      p.rot = Math.random() * Math.PI * 2;
      p.rotSpeed = (Math.random() - 0.5) * 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.15 - (i % 3) * 0.22;
      p.heatDecay = 0.22;
      p.maxOpacity = 0.96;
      p.kind = 0;
      p.initBounce = 1.9;
      p.bounceDecay = 0.24;
      p.dissolveStart = 0.62;
      p.hugGround = false;
      p.groundBias = 0;
      p.groundY = baseY;
    }

    // 3. Towering Vertical Suction Stem Column connecting ground zero up into the anvil crown (18 puffs)
    for (let i = 0; i < 18; i++) {
      const frac = i / 17;
      const ang = Math.random() * Math.PI * 2;
      const stemR = 5 + Math.random() * 10;
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = frac * 0.45;
      p.maxAge = 22 + Math.random() * 9;
      p.x = pos.x + Math.cos(ang) * stemR;
      p.y = baseY + 8 + frac * 110;
      p.z = pos.z + Math.sin(ang) * stemR;
      p.vx = Math.cos(ang) * 2.5;
      p.vy = 11 + frac * 9;
      p.vz = Math.sin(ang) * 2.5;
      p.drag = 0.24;
      p.gravity = -0.15;
      p.windFactor = 0.16;
      p.baseSx = 18 + Math.random() * 8;
      p.baseSy = 22 + Math.random() * 10;
      p.endSx = 42 + Math.random() * 16;
      p.endSy = 48 + Math.random() * 18;
      p.growPow = 0.55;
      p.rot = Math.random() * Math.PI * 2;
      p.rotSpeed = (Math.random() - 0.5) * 0.28;
      p.tileAndFlip = this.randTile();
      p.initHeat = 1.45 - frac * 0.45;
      p.heatDecay = 0.26;
      p.maxOpacity = 0.94;
      p.kind = 0;
      p.initBounce = 1.5;
      p.bounceDecay = 0.28;
      p.dissolveStart = 0.60;
      p.hugGround = false;
      p.groundBias = 0;
      p.groundY = baseY;
    }

    // 4. Radial Base-Surge Radioactive Ash & Sea-Spray Ring (20 giant expanding skirt puffs)
    for (let i = 0; i < 20; i++) {
      const ang = (i / 20) * Math.PI * 2 + (Math.random() - 0.5) * 0.18;
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0.08 + (i % 3) * 0.05;
      p.maxAge = 16 + Math.random() * 7;
      p.x = pos.x + Math.cos(ang) * 24;
      p.y = baseY + 6;
      p.z = pos.z + Math.sin(ang) * 24;
      p.vx = Math.cos(ang) * (42 + Math.random() * 24);
      p.vy = 4 + Math.random() * 5;
      p.vz = Math.sin(ang) * (42 + Math.random() * 24);
      p.drag = 0.48;
      p.gravity = 0.25;
      p.windFactor = 0.12;
      p.baseSx = 22 + Math.random() * 10;
      p.baseSy = 14 + Math.random() * 6;
      p.endSx = 68 + Math.random() * 24;
      p.endSy = 34 + Math.random() * 12;
      p.growPow = 0.44;
      p.rot = Math.random() * Math.PI * 2;
      p.rotSpeed = (Math.random() - 0.5) * 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0.95;
      p.heatDecay = 0.42;
      p.maxOpacity = 0.90;
      p.kind = 1;
      p.initBounce = 1.3;
      p.bounceDecay = 0.36;
      p.dissolveStart = 0.56;
      p.hugGround = false;
      p.groundBias = 0;
      p.groundY = baseY;
    }

    // 5. Gigantic 225m Supersonic Wilson Condensation Shockwave Dome!
    if (this.shocks.length > 0) {
      const sw = this.shocks[this.shockCursor % this.shocks.length];
      this.shockCursor++;
      sw.active = true;
      sw.age = 0;
      sw.maxAge = 1.65;
      sw.maxRadius = 225;
      sw.isWater = false;
      sw.isAirburst = false;
      sw.intensity = 1.25;
      sw.dome.position.set(pos.x, baseY + 1.0, pos.z);
      sw.dome.scaling.set(4.0, 3.6, 4.0);
      sw.dome.setEnabled(true);
      const camPos = this.scene.activeCamera?.globalPosition ?? Vector3.Zero();
      sw.mat.setVector3('uCamPos', camPos);
      this.tmpShock.set(0.02, 0, sw.intensity, 0);
      sw.mat.setVector4('uShockParams', this.tmpShock);
    }

    this.buffersDirty = true;
  }

  public getWarmupMeshes(): Mesh[] {
    const list: Mesh[] = [this.quadMaster];
    if (this.shocks.length > 0) list.push(this.shocks[0].dome);
    if (this.scorches.length > 0) list.push(this.scorches[0].quad);
    return list;
  }

  private allocPuff(): PyroPuff {
    // Prefer any inactive slot so active lingering smoke NEVER pops out mid-fade!
    for (let k = 0; k < MAX_PUFFS; k++) {
      const idx = (this.cursor + k) % MAX_PUFFS;
      if (!this.pool[idx].active) {
        this.cursor = (idx + 1) % MAX_PUFFS;
        const p = this.pool[idx];
        p.groundY = this.currentSpawnGroundY;
        return p;
      }
    }
    // If all 600 slots are active, evict the puff closest to already-invisible (highest age/maxAge)!
    let bestIdx = this.cursor % MAX_PUFFS;
    let bestProgress = -1;
    for (let i = 0; i < MAX_PUFFS; i++) {
      const cand = this.pool[i];
      const prog = cand.delay > 0 ? 0 : cand.age / Math.max(0.1, cand.maxAge);
      if (prog > bestProgress) {
        bestProgress = prog;
        bestIdx = i;
      }
    }
    this.cursor = (bestIdx + 1) % MAX_PUFFS;
    const p = this.pool[bestIdx];
    p.groundY = this.currentSpawnGroundY;
    return p;
  }

  private randTile(): number {
    return Math.floor(Math.random() * 16);
  }

  private buffersDirty = false;
  private spawnsThisFrame = 0;

  public spawn(pos: Vector3, scale: number, isWater: boolean, groundY: number, isDeath = false): void {
    this.spawnsThisFrame++;
    const s = Math.max(0.45, Math.min(6.4, scale));
    const altAboveGround = pos.y - groundY;
    const isAirburst = !isWater && altAboveGround > 7.5;
    const isCatastrophicDeath = isDeath || s >= 2.85;

    const archetype: ExplosionArchetype = isWater
      ? 'water_geyser'
      : isAirburst
      ? 'airburst'
      : isCatastrophicDeath
      ? 'vehicle_detonation'
      : 'ordnance_he';

    const seed = ((this.seedCounter++ * 1.6180339) % 1) * 29.3 + 0.7;
    const baseY = isWater ? pos.y - 0.25 : isAirburst ? pos.y : groundY;
    const leanAng = Math.random() * Math.PI * 2;
    const leanX = Math.cos(leanAng);
    const leanZ = Math.sin(leanAng);

    this.currentSpawnGroundY = isAirburst ? -9999 : isWater ? pos.y - 0.35 : groundY;

    // Throttle puff count gracefully when 10+ simultaneous swarm bomblets detonate in the exact same frame (zero lag spikes!)
    const effScale = this.spawnsThisFrame > 8 ? Math.min(s, 1.5) : s;

    if (archetype === 'ordnance_he' || (this.spawnsThisFrame > 8 && !isWater && !isAirburst)) {
      this.spawnOrdnanceHE(pos.x, baseY, pos.z, effScale, leanX, leanZ);
    } else if (archetype === 'vehicle_detonation') {
      this.spawnVehicleDetonation(pos.x, baseY, pos.z, effScale, leanX, leanZ);
    } else if (archetype === 'airburst') {
      this.spawnAirburst(pos.x, baseY, pos.z, effScale, isCatastrophicDeath);
    } else {
      this.spawnWaterGeyser(pos.x, baseY, pos.z, effScale, isCatastrophicDeath);
    }

    // Subtle supersonic pressure shimmer on medium/large blasts (huge Mach ring on vehicle deaths, FPVs & ICBMs!)
    if ((isCatastrophicDeath || s >= 1.15) && this.shocks.length > 0 && this.spawnsThisFrame <= 6) {
      const sw = this.shocks[this.shockCursor % this.shocks.length];
      this.shockCursor++;
      sw.active = true;
      sw.age = 0;
      sw.maxAge = isCatastrophicDeath ? 0.48 : 0.19;
      sw.maxRadius = Math.min(96, (isCatastrophicDeath ? 17.5 : 6.8) * s);
      sw.isWater = isWater;
      sw.isAirburst = isAirburst;
      sw.intensity = isCatastrophicDeath ? 0.98 : 0.62;
      sw.dome.position.set(pos.x, isAirburst ? pos.y : baseY + 0.3, pos.z);
      sw.dome.scaling.set(0.9, 0.85, 0.9);
      sw.dome.setEnabled(true);
      const camPos = this.scene.activeCamera?.globalPosition ?? Vector3.Zero();
      sw.mat.setVector3('uCamPos', camPos);
      this.tmpShock.set(0.02, isWater ? 1 : 0, sw.intensity, isAirburst ? 1 : 0);
      sw.mat.setVector4('uShockParams', this.tmpShock);
    }

    // Ground-locked charred crater scorch ONLY on grounded land impacts!
    if (!isWater && !isAirburst && altAboveGround < 6.5 && (isCatastrophicDeath || s >= 0.65) && this.spawnsThisFrame <= 6) {
      const sc = this.scorches[this.scorchCursor % this.scorches.length];
      this.scorchCursor++;
      sc.active = true;
      sc.age = 0;
      sc.maxAge = isCatastrophicDeath ? 48 : 24;
      sc.seed = seed;
      sc.emberPower = isCatastrophicDeath ? 1.55 : 0.85;
      const rad = Math.min(34, (isCatastrophicDeath ? 5.8 : 2.1) * s);
      sc.quad.position.set(pos.x, groundY + 0.08, pos.z);
      sc.quad.rotation.y = seed * 2.0;
      sc.quad.scaling.set(rad, 1, rad);
      sc.quad.setEnabled(true);
      this.tmpScorch.set(0.02, sc.maxAge, sc.seed, sc.emberPower);
      sc.mat.setVector4('uScorchParams', this.tmpScorch);
    }

    this.buffersDirty = true;
  }

  /**
   * Dense, normal-mapped, smoothly fading tactical smoke screen (vehicles behind/inside are 100% occluded!).
   */
  public spawnSmokeScreen(pos: Vector3, groundY: number): void {
    this.currentSpawnGroundY = groundY;
    for (let i = 0; i < 22; i++) {
      const p = this.allocPuff();
      const ang = (i / 22) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const ring = 0.6 + Math.random() * 4.4;
      p.active = true;
      p.age = 0;
      p.delay = Math.random() * 0.35;
      p.maxAge = 11.5 + Math.random() * 5.0;
      p.x = pos.x + Math.cos(ang) * ring;
      p.y = groundY + 1.2 + Math.random() * 2.2;
      p.z = pos.z + Math.sin(ang) * ring;
      const spd = 2.6 + Math.random() * 3.4;
      p.vx = Math.cos(ang) * spd;
      p.vy = 0.9 + Math.random() * 1.4;
      p.vz = Math.sin(ang) * spd;
      p.drag = 1.65;
      p.gravity = -0.18;
      p.windFactor = 0.45;
      p.hugGround = i < 14;
      p.groundBias = 0.46;
      p.baseSx = 2.0 + Math.random() * 1.0;
      p.baseSy = 1.8 + Math.random() * 0.8;
      p.endSx = 7.2 + Math.random() * 2.8;
      p.endSy = 6.2 + Math.random() * 2.2;
      p.growPow = 0.44;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.28;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0;
      p.heatDecay = 1;
      p.kind = 1; // Sunlit dense grey-tan smoke screen
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.97;
      p.dissolveStart = 0.38;
    }
    this.buffersDirty = true;
  }

  /** Emits a single rising oil-fire smoke puff for burning vehicle wrecks (0 extra draw calls, smooth fade-out, depth-pulled!). */
  public emitWreckSmokePuff(x: number, y: number, z: number, scale: number, groundY: number): void {
    this.currentSpawnGroundY = groundY;
    const s = Math.max(0.55, Math.min(2.2, scale));
    const p = this.allocPuff();
    p.active = true;
    p.age = 0;
    p.delay = 0;
    p.maxAge = 7.2 + Math.random() * 3.8;
    p.x = x + (Math.random() - 0.5) * 1.4 * s;
    p.y = y + 0.65 + Math.random() * 0.6;
    p.z = z + (Math.random() - 0.5) * 1.4 * s;
    p.vx = (Math.random() - 0.5) * 1.1;
    p.vy = 2.6 + Math.random() * 1.8;
    p.vz = (Math.random() - 0.5) * 1.1;
    p.drag = 0.42;
    p.gravity = -0.35;
    p.windFactor = 0.72;
    p.hugGround = false;
    p.groundBias = 0.46;
    p.baseSx = (1.6 + Math.random() * 0.7) * s;
    p.baseSy = (1.5 + Math.random() * 0.7) * s;
    p.endSx = (5.8 + Math.random() * 2.6) * s;
    p.endSy = (6.2 + Math.random() * 2.8) * s;
    p.growPow = 0.46;
    p.rot = Math.random() * 6.28;
    p.rotSpeed = (Math.random() - 0.5) * 0.32;
    p.tileAndFlip = this.randTile();
    p.initHeat = Math.random() < 0.32 ? 1.15 : 0.28;
    p.heatDecay = 1.65;
    p.kind = 0;
    p.initBounce = 0.95;
    p.bounceDecay = 0.55;
    p.maxOpacity = 0.92;
    p.dissolveStart = 0.24;
    this.buffersDirty = true;
  }

  /**
   * Archetype A: High-Explosive Ordnance Impact (Grenade / RPG / Bazooka / Tank HE / Cluster Bomblets).
   * Scales cleanly from compact 6m grenade blasts up to dramatic 18m heavy ordnance eruptions!
   */
  private spawnOrdnanceHE(cx: number, gy: number, cz: number, s: number, leanX: number, leanZ: number): void {
    const sc = Math.min(2.25, Math.max(0.45, s * 0.74));

    // 1. Brief Sharp Detonation Flash Core (2 puffs, 0.18s)
    for (let i = 0; i < 2; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0;
      p.maxAge = 0.18 + i * 0.05;
      p.x = cx + (Math.random() - 0.5) * 0.5 * sc;
      p.y = gy + (0.7 + i * 0.4) * sc;
      p.z = cz + (Math.random() - 0.5) * 0.5 * sc;
      p.vx = 0;
      p.vy = 1.4 * sc;
      p.vz = 0;
      p.drag = 3.2;
      p.gravity = 0;
      p.windFactor = 0.1;
      p.hugGround = false;
      p.groundBias = 0.45;
      p.baseSx = (1.1 + i * 0.4) * sc;
      p.baseSy = (1.1 + i * 0.4) * sc;
      p.endSx = (3.4 + i * 0.9) * sc;
      p.endSy = (3.0 + i * 0.8) * sc;
      p.growPow = 0.35;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.8;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.1;
      p.heatDecay = 5.2;
      p.kind = 3;
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.68;
      p.dissolveStart = 0.12;
    }

    // 2. Compact Base Fireball -> Smoothly Fading Cordite Smoke (8 puffs, lingers 4.8-7.5s!)
    for (let i = 0; i < 8; i++) {
      const p = this.allocPuff();
      const ang = (i / 8) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const rad = (0.2 + Math.random() * 0.8) * sc;
      p.active = true;
      p.age = 0;
      p.delay = i < 4 ? 0 : Math.random() * 0.04;
      p.maxAge = 4.6 + Math.random() * 2.8;
      p.x = cx + Math.cos(ang) * rad;
      p.y = gy + (0.55 + Math.random() * 0.9) * sc;
      p.z = cz + Math.sin(ang) * rad;
      const outSpd = (2.2 + Math.random() * 3.4) * sc;
      p.vx = Math.cos(ang) * outSpd + leanX * 0.9;
      p.vy = (1.8 + Math.random() * 3.4) * sc;
      p.vz = Math.sin(ang) * outSpd + leanZ * 0.9;
      p.drag = 2.8;
      p.gravity = -0.32;
      p.windFactor = 0.55;
      p.hugGround = i < 4;
      p.groundBias = 0.46;
      const r0 = (0.9 + Math.random() * 0.5) * sc;
      const r1 = (2.8 + Math.random() * 1.4) * sc;
      p.baseSx = r0;
      p.baseSy = r0 * (0.9 + Math.random() * 0.25);
      p.endSx = r1;
      p.endSy = r1 * (0.88 + Math.random() * 0.25);
      p.growPow = 0.36;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.55;
      p.tileAndFlip = this.randTile();
      p.initHeat = 1.95 + Math.random() * 0.3;
      p.heatDecay = 4.2 + Math.random() * 0.8;
      p.kind = 0;
      p.initBounce = 1.3;
      p.bounceDecay = 3.4;
      p.maxOpacity = 0.96;
      p.dissolveStart = 0.34;
    }

    // 3. Steep Jagged Dirt / Mud Ejecta Fountain (11 puffs, compact height, lingers smoothly!)
    for (let i = 0; i < 11; i++) {
      const p = this.allocPuff();
      const ang = (i / 11) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const frac = i / 10;
      p.active = true;
      p.age = 0;
      p.delay = 0.01 + frac * 0.06;
      p.maxAge = 4.2 + Math.random() * 2.6;
      p.x = cx + Math.cos(ang) * (0.25 + Math.random() * 0.75) * sc;
      p.y = gy + 0.45 * sc;
      p.z = cz + Math.sin(ang) * (0.25 + Math.random() * 0.75) * sc;
      const outSpd = (1.4 + Math.random() * 3.0) * sc;
      p.vx = Math.cos(ang) * outSpd + leanX * (1.2 + Math.random() * 1.1);
      p.vy = (7.2 + Math.random() * 7.8) * sc;
      p.vz = Math.sin(ang) * outSpd + leanZ * (1.2 + Math.random() * 1.1);
      p.drag = 2.1;
      p.gravity = 5.4;
      p.windFactor = 0.52;
      p.hugGround = false;
      p.groundBias = 0.42;
      const r0 = (0.8 + Math.random() * 0.45) * sc;
      const r1 = (2.6 + Math.random() * 1.35) * sc;
      p.baseSx = r0 * 0.78;
      p.baseSy = r0 * 1.35;
      p.endSx = r1 * 0.95;
      p.endSy = r1 * 1.22;
      p.growPow = 0.40;
      p.rot = (Math.random() - 0.5) * 0.6;
      p.rotSpeed = (Math.random() - 0.5) * 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = i < 2 ? 0.55 : 0;
      p.heatDecay = 4.8;
      p.kind = 1;
      p.initBounce = 1.1;
      p.bounceDecay = 3.6;
      p.maxOpacity = 0.92;
      p.dissolveStart = 0.32;
    }

    // 4. Compact Ground-Hugging Dust Collar (8 puffs)
    for (let i = 0; i < 8; i++) {
      const p = this.allocPuff();
      const ang = (i / 8) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      p.active = true;
      p.age = 0;
      p.delay = 0.02 + Math.random() * 0.05;
      p.maxAge = 4.0 + Math.random() * 2.2;
      p.x = cx + Math.cos(ang) * 0.9 * sc;
      p.y = gy + 0.5 * sc;
      p.z = cz + Math.sin(ang) * 0.9 * sc;
      const spd = (4.8 + Math.random() * 4.0) * sc;
      p.vx = Math.cos(ang) * spd;
      p.vy = 0;
      p.vz = Math.sin(ang) * spd;
      p.drag = 2.2;
      p.gravity = 0;
      p.windFactor = 0.48;
      p.hugGround = true;
      p.groundBias = 0.46;
      p.baseSx = 1.3 * sc;
      p.baseSy = 0.85 * sc;
      p.endSx = (3.8 + Math.random() * 1.4) * sc;
      p.endSy = (2.0 + Math.random() * 0.7) * sc;
      p.growPow = 0.44;
      p.rot = (Math.random() - 0.5) * 0.45;
      p.rotSpeed = (Math.random() - 0.5) * 0.25;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0;
      p.heatDecay = 1;
      p.kind = 1;
      p.initBounce = 0.8;
      p.bounceDecay = 3.8;
      p.maxOpacity = 0.84;
      p.dissolveStart = 0.30;
    }
  }

  /**
   * Archetype B: COLOSSAL Catastrophic Vehicle / Structure Death Detonation!
   * WAY bigger (45m–85m towering petroleum inferno!) + lingers 14–22 seconds with silky gradual fade-out!
   */
  private spawnVehicleDetonation(cx: number, gy: number, cz: number, s: number, leanX: number, leanZ: number): void {
    // Huge cinematic death scale: jeep ~3.9, tank/jet ~5.2, warship ~5.8 (2.2x-2.8x larger than before!)
    const sc = Math.min(5.8, Math.max(3.4, s * 1.12));

    // 1. Sharp Intense Detonation Flash Core (4 puffs, crisp 0.36s burst — no wide yellow wash!)
    for (let i = 0; i < 4; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0;
      p.maxAge = 0.28 + i * 0.08;
      p.x = cx + (Math.random() - 0.5) * 2.0 * sc;
      p.y = gy + (1.6 + i * 1.2) * sc;
      p.z = cz + (Math.random() - 0.5) * 2.0 * sc;
      p.vx = 0;
      p.vy = 2.8 * sc;
      p.vz = 0;
      p.drag = 2.2;
      p.gravity = 0;
      p.windFactor = 0.1;
      p.hugGround = false;
      p.groundBias = 0.45;
      p.baseSx = (2.2 + i * 0.7) * sc;
      p.baseSy = (2.0 + i * 0.7) * sc;
      p.endSx = (6.6 + i * 1.5) * sc;
      p.endSy = (5.8 + i * 1.3) * sc;
      p.growPow = 0.34;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.45;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.35;
      p.heatDecay = 2.8;
      p.kind = 3;
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.52;
      p.dissolveStart = 0.12;
    }

    // 2. Colossal Ground-Hugging Churning Petroleum Fireball (24 huge opaque fire-and-soot puffs engulfing the wreck!)
    // Burns fiercely for 3-5s, then lingers as thick smoldering black diesel smoke for 12-17s with silky smooth fade!
    for (let i = 0; i < 24; i++) {
      const p = this.allocPuff();
      const isCenterCore = i < 7;
      const ang = (i / 24) * Math.PI * 2 + (Math.random() - 0.5) * 0.42;
      const ring = isCenterCore ? Math.random() * 0.9 * sc : (1.4 + Math.random() * 3.0) * sc;
      p.active = true;
      p.age = 0;
      p.delay = i < 10 ? Math.random() * 0.04 : 0.04 + Math.random() * 0.22;
      p.maxAge = isCenterCore ? 13.5 + Math.random() * 4.5 : 11.5 + Math.random() * 5.0;
      p.x = cx + Math.cos(ang) * ring;
      p.y = gy + (isCenterCore ? 1.2 + Math.random() * 1.3 : i < 14 ? 1.5 + Math.random() * 1.8 : 2.8 + Math.random() * 2.8) * sc;
      p.z = cz + Math.sin(ang) * ring;
      const outSpd = isCenterCore ? (0.4 + Math.random() * 1.1) * sc : (3.6 + Math.random() * 4.8) * sc;
      p.vx = Math.cos(ang) * outSpd + leanX * (isCenterCore ? 0.4 : 1.6);
      p.vy = (isCenterCore ? 0.6 + Math.random() * 1.2 : i < 14 ? 1.8 + Math.random() * 2.8 : 4.2 + Math.random() * 4.8) * sc;
      p.vz = Math.sin(ang) * outSpd + leanZ * (isCenterCore ? 0.4 : 1.6);
      p.drag = isCenterCore ? 2.8 : 2.0;
      p.gravity = isCenterCore ? -0.25 : -0.58;
      p.windFactor = isCenterCore ? 0.35 : 0.72;
      p.hugGround = isCenterCore || i < 14;
      p.groundBias = 0.48;
      const r0 = (isCenterCore ? 2.4 + Math.random() * 0.8 : 1.8 + Math.random() * 1.0) * sc;
      const r1 = (isCenterCore ? 6.6 + Math.random() * 2.0 : 6.4 + Math.random() * 2.8) * sc;
      p.baseSx = r0 * (0.95 + Math.random() * 0.25);
      p.baseSy = r0 * (0.85 + Math.random() * 0.30);
      p.endSx = r1 * (0.95 + Math.random() * 0.30);
      p.endSy = r1 * (0.88 + Math.random() * 0.30);
      p.growPow = 0.34;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.35 + Math.random() * 0.35;
      p.heatDecay = 0.72 + Math.random() * 0.38; // Blazing molten fire lingers 2.8-4.5s inside black soot billows!
      p.kind = 0;
      p.initBounce = 2.4;
      p.bounceDecay = 0.55;
      p.maxOpacity = 0.995;
      p.dissolveStart = 0.42;
    }

    // 3. Towering Boiling Pitch-Black Diesel Smoke Column (28 staggered plumes lingering 15-22 seconds!)
    // Drifts dramatically downwind across the battlefield and gradually fades to zero!
    for (let i = 0; i < 28; i++) {
      const p = this.allocPuff();
      const frac = i / 27;
      const ang = Math.random() * Math.PI * 2;
      const jitter = (0.7 + Math.random() * 2.4) * sc;
      p.active = true;
      p.age = 0;
      p.delay = 0.06 + frac * 2.6; // Continuous boiling eruption out of the burning wreck over 2.6 seconds!
      p.maxAge = 15.0 + Math.random() * 7.0;
      p.x = cx + Math.cos(ang) * jitter + leanX * frac * 2.4 * sc;
      p.y = gy + (1.2 + frac * 2.6) * sc;
      p.z = cz + Math.sin(ang) * jitter + leanZ * frac * 2.4 * sc;
      p.vx = Math.cos(ang) * (1.8 + Math.random() * 2.8) * sc + leanX * 2.8;
      p.vy = (5.4 + Math.random() * 5.6 + frac * 2.4) * sc;
      p.vz = Math.sin(ang) * (1.8 + Math.random() * 2.8) * sc + leanZ * 2.8;
      p.drag = 1.25;
      p.gravity = -0.82; // Slow majestic buoyant rise towering into the sky!
      p.windFactor = 0.95 + frac * 0.55;
      p.hugGround = false;
      p.groundBias = 0.42;
      const r0 = (1.8 + Math.random() * 1.0) * sc;
      const r1 = (6.6 + Math.random() * 3.2 + frac * 2.0) * sc;
      p.baseSx = r0;
      p.baseSy = r0 * (0.9 + Math.random() * 0.3);
      p.endSx = r1 * (0.95 + Math.random() * 0.25);
      p.endSy = r1 * (0.92 + Math.random() * 0.30);
      p.growPow = 0.40;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.28;
      p.tileAndFlip = this.randTile();
      p.initHeat = i < 12 ? 1.85 - i * 0.12 : 0.40;
      p.heatDecay = 0.85 + Math.random() * 0.40;
      p.kind = 0;
      p.initBounce = 2.1;
      p.bounceDecay = 0.48;
      p.maxOpacity = 0.99;
      p.dissolveStart = 0.38;
    }

    // 4. Massive Ground-Scouring Biome Dust & Dirt Shockwave Skirt (20 puffs lingering 9-14s!)
    for (let i = 0; i < 20; i++) {
      const p = this.allocPuff();
      const ang = (i / 20) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      p.active = true;
      p.age = 0;
      p.delay = 0.02 + Math.random() * 0.12;
      p.maxAge = 9.0 + Math.random() * 5.0;
      p.x = cx + Math.cos(ang) * 2.0 * sc;
      p.y = gy + 1.0 * sc;
      p.z = cz + Math.sin(ang) * 2.0 * sc;
      const spd = (7.2 + Math.random() * 5.8) * sc;
      p.vx = Math.cos(ang) * spd;
      p.vy = 0;
      p.vz = Math.sin(ang) * spd;
      p.drag = 1.65;
      p.gravity = 0;
      p.windFactor = 0.55;
      p.hugGround = true;
      p.groundBias = 0.46;
      p.baseSx = 2.4 * sc;
      p.baseSy = 1.4 * sc;
      p.endSx = (7.8 + Math.random() * 2.6) * sc;
      p.endSy = (3.8 + Math.random() * 1.4) * sc;
      p.growPow = 0.42;
      p.rot = (Math.random() - 0.5) * 0.5;
      p.rotSpeed = (Math.random() - 0.5) * 0.22;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0;
      p.heatDecay = 1;
      p.kind = 1;
      p.initBounce = 1.5;
      p.bounceDecay = 1.0;
      p.maxOpacity = 0.90;
      p.dissolveStart = 0.34;
    }
  }

  /**
   * Archetype C: Mid-Air Aircraft / Flak Airburst (`pos.y - groundY > 7.5`).
   * Compact flak burst for damage hits; COLOSSAL 45-60m kerosene fireball lingering 14-18s for aircraft deaths!
   */
  private spawnAirburst(cx: number, cy: number, cz: number, s: number, isDeath: boolean): void {
    const sc = isDeath ? Math.min(5.2, Math.max(3.4, s * 1.08)) : Math.min(1.25, Math.max(0.5, s * 0.6));
    const puffCount = isDeath ? 44 : 18;
    const lingerBase = isDeath ? 13.5 : 4.2;
    const lingerSpread = isDeath ? 5.5 : 2.2;

    for (let i = 0; i < (isDeath ? 4 : 2); i++) {
      const p = this.allocPuff();
      p.active = true;
      p.age = 0;
      p.delay = 0;
      p.maxAge = (isDeath ? 0.45 : 0.20) + i * 0.08;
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
      p.baseSx = 2.8 * sc;
      p.baseSy = 2.8 * sc;
      p.endSx = (10.0 + i * 2.2) * sc;
      p.endSy = (10.0 + i * 2.2) * sc;
      p.growPow = 0.34;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = 2.4;
      p.heatDecay = isDeath ? 2.4 : 4.5;
      p.kind = 3;
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.84;
      p.dissolveStart = 0.15;
    }

    for (let i = 0; i < puffCount; i++) {
      const p = this.allocPuff();
      const u = Math.random() * 2 - 1;
      const phi = Math.random() * Math.PI * 2;
      const sxy = Math.sqrt(Math.max(0, 1 - u * u));
      const dx = sxy * Math.cos(phi);
      const dy = u;
      const dz = sxy * Math.sin(phi);
      const isCore = i < Math.round(puffCount * 0.42);

      p.active = true;
      p.age = 0;
      p.delay = isCore ? 0 : 0.02 + Math.random() * (isDeath ? 0.22 : 0.08);
      p.maxAge = lingerBase + Math.random() * lingerSpread;
      p.x = cx + dx * (isCore ? 0.8 : 2.0) * sc;
      p.y = cy + dy * (isCore ? 0.8 : 2.0) * sc;
      p.z = cz + dz * (isCore ? 0.8 : 2.0) * sc;
      const spd = (isCore ? 3.2 + Math.random() * 2.8 : 5.8 + Math.random() * 6.4) * sc;
      p.vx = dx * spd;
      p.vy = dy * spd;
      p.vz = dz * spd;
      p.drag = 1.9;
      p.gravity = -0.22;
      p.windFactor = 0.85;
      p.hugGround = false;
      p.groundBias = 0;
      const r0 = (1.6 + Math.random() * 0.8) * sc;
      const r1 = (5.4 + Math.random() * 2.6) * sc;
      p.baseSx = r0;
      p.baseSy = r0 * (0.9 + Math.random() * 0.25);
      p.endSx = r1;
      p.endSy = r1 * (0.9 + Math.random() * 0.25);
      p.growPow = 0.36;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.42;
      p.tileAndFlip = this.randTile();
      p.initHeat = isCore ? 2.25 : 1.5;
      p.heatDecay = isDeath ? (isCore ? 0.85 : 1.25) : 3.2;
      p.kind = 0;
      p.initBounce = isDeath ? 2.0 : 1.2;
      p.bounceDecay = isDeath ? 0.7 : 2.2;
      p.maxOpacity = 0.99;
      p.dissolveStart = 0.38;
    }
  }

  /**
   * Archetype D: Naval / Ocean Detonation.
   * Crisp water splash for damage hits; towering 55m foaming sea-geyser + dark oil/fire plume lingering 11-16s for ship deaths!
   */
  private spawnWaterGeyser(cx: number, wy: number, cz: number, s: number, isDeath: boolean): void {
    const sc = isDeath ? Math.min(5.2, Math.max(3.2, s * 1.05)) : Math.min(1.4, Math.max(0.55, s * 0.62));
    const colCount = isDeath ? 24 : 12;
    const ringCount = isDeath ? 16 : 8;

    // 1. Towering Vertical Sea-Water Spray Column
    for (let i = 0; i < colCount; i++) {
      const p = this.allocPuff();
      const frac = i / Math.max(1, colCount - 1);
      const ang = Math.random() * Math.PI * 2;
      p.active = true;
      p.age = 0;
      p.delay = frac * (isDeath ? 0.22 : 0.10);
      p.maxAge = (isDeath ? 9.5 : 3.4) + Math.random() * (isDeath ? 5.5 : 1.6);
      p.x = cx + Math.cos(ang) * (0.4 + Math.random() * 1.2) * sc;
      p.y = wy + 0.5 * sc;
      p.z = cz + Math.sin(ang) * (0.4 + Math.random() * 1.2) * sc;
      p.vx = Math.cos(ang) * (1.2 + Math.random() * 2.5) * sc;
      p.vy = (10.0 + frac * 13.5 + Math.random() * 4.5) * sc;
      p.vz = Math.sin(ang) * (1.2 + Math.random() * 2.5) * sc;
      p.drag = 1.45;
      p.gravity = isDeath ? 6.8 : 11.0;
      p.windFactor = 0.55;
      p.hugGround = false;
      p.groundBias = 0.42;
      const r0 = (1.2 + Math.random() * 0.55) * sc;
      const r1 = (3.8 + Math.random() * 1.8) * sc;
      p.baseSx = r0 * 0.80;
      p.baseSy = r0 * 1.50;
      p.endSx = r1 * 0.95;
      p.endSy = r1 * 1.40;
      p.growPow = 0.40;
      p.rot = (Math.random() - 0.5) * 0.55;
      p.rotSpeed = (Math.random() - 0.5) * 0.35;
      p.tileAndFlip = this.randTile();
      p.initHeat = isDeath && i < 6 ? 1.55 : 0;
      p.heatDecay = 1.8;
      p.kind = isDeath && i >= colCount - 8 ? 0 : 2; // Warship/boat death adds thick black fuel smoke over white spray!
      p.initBounce = isDeath ? 1.15 : 0;
      p.bounceDecay = 1.6;
      p.maxOpacity = 0.94;
      p.dissolveStart = 0.36;
    }

    // 2. Wide Foaming Surface Splash Collar
    for (let i = 0; i < ringCount; i++) {
      const p = this.allocPuff();
      const ang = (i / ringCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      p.active = true;
      p.age = 0;
      p.delay = 0.02 + Math.random() * 0.08;
      p.maxAge = (isDeath ? 7.5 : 2.8) + Math.random() * (isDeath ? 4.0 : 1.4);
      p.x = cx + Math.cos(ang) * 1.5 * sc;
      p.y = wy + 0.65 * sc;
      p.z = cz + Math.sin(ang) * 1.5 * sc;
      const spd = (5.8 + Math.random() * 4.4) * sc;
      p.vx = Math.cos(ang) * spd;
      p.vy = 0;
      p.vz = Math.sin(ang) * spd;
      p.drag = 1.85;
      p.gravity = 0;
      p.windFactor = 0.42;
      p.hugGround = false;
      p.groundBias = 0.44;
      p.baseSx = 1.7 * sc;
      p.baseSy = 1.0 * sc;
      p.endSx = (5.6 + Math.random() * 1.8) * sc;
      p.endSy = (2.6 + Math.random() * 0.9) * sc;
      p.growPow = 0.42;
      p.rot = (Math.random() - 0.5) * 0.45;
      p.rotSpeed = (Math.random() - 0.5) * 0.25;
      p.tileAndFlip = this.randTile();
      p.initHeat = 0;
      p.heatDecay = 1;
      p.kind = 2;
      p.initBounce = 0;
      p.bounceDecay = 1;
      p.maxOpacity = 0.88;
      p.dissolveStart = 0.34;
    }
  }

  /** Spawns secondary grounded ammo-rack / fuel-tank cook-off fire jets & lingering black soot puffs at a burning wreck! */
  public pulseCookoffNear(x: number, z: number, groundY?: number): void {
    const gy = groundY ?? 0;
    this.currentSpawnGroundY = gy;
    for (let i = 0; i < 10; i++) {
      const p = this.allocPuff();
      const ang = Math.random() * Math.PI * 2;
      p.active = true;
      p.age = 0;
      p.delay = i * 0.04;
      p.maxAge = 8.5 + Math.random() * 4.5;
      p.x = x + Math.cos(ang) * (0.6 + Math.random() * 2.2);
      p.y = gy + 1.4;
      p.z = z + Math.sin(ang) * (0.6 + Math.random() * 2.2);
      p.vx = Math.cos(ang) * (3.2 + Math.random() * 4.8);
      p.vy = 8.5 + Math.random() * 9.5;
      p.vz = Math.sin(ang) * (3.2 + Math.random() * 4.8);
      p.drag = 1.5;
      p.gravity = -0.65;
      p.windFactor = 0.85;
      p.hugGround = i < 3;
      p.groundBias = 0.46;
      p.baseSx = 2.6;
      p.baseSy = 2.8;
      p.endSx = 8.8 + Math.random() * 3.4;
      p.endSy = 9.6 + Math.random() * 3.8;
      p.growPow = 0.38;
      p.rot = Math.random() * 6.28;
      p.rotSpeed = (Math.random() - 0.5) * 0.42;
      p.tileAndFlip = this.randTile();
      p.initHeat = i < 6 ? 2.25 : 0.8;
      p.heatDecay = 1.45;
      p.kind = 0;
      p.initBounce = 2.0;
      p.bounceDecay = 1.0;
      p.maxOpacity = 0.99;
      p.dissolveStart = 0.38;
    }
  }

  private readonly comparePuffFarFirst = (a: number, b: number): number =>
    this.pool[b].camDistSq - this.pool[a].camDistSq;

  private flushBuffersToGPU(hasVisiblePuff = true): void {
    if (!hasVisiblePuff) {
      if (this.lastCount !== 0) {
        this.quadMaster.thinInstanceCount = 0;
        this.quadMaster.setEnabled(false);
        this.lastCount = 0;
      }
      return;
    }

    const cam = this.scene.activeCamera;
    const camPos = cam?.globalPosition ?? Vector3.Zero();

    if (cam) {
      const viewMat = cam.getViewMatrix();
      const m = viewMat.m;
      this.tmpRight.set(m[0], m[4], m[8]).normalize();
      this.tmpUp.set(m[1], m[5], m[9]).normalize();
      this.tmpFwd.set(m[2], m[6], m[10]).normalize();
    }

    this.quadMat.setVector3('uCamPos', camPos);
    this.quadMat.setVector3('uCamRight', this.tmpRight);
    this.quadMat.setVector3('uCamUp', this.tmpUp);
    this.quadMat.setVector3('uCamFwd', this.tmpFwd);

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

    this.activeIndices.sort(this.comparePuffFarFirst);

    for (let idx = 0; idx < count; idx++) {
      const p = this.pool[this.activeIndices[idx]];
      const ageNorm = Math.min(1, p.age / p.maxAge);
      const grow = Math.pow(Math.max(0.015, ageNorm), p.growPow);
      const sx = p.baseSx + (p.endSx - p.baseSx) * grow;
      const sy = p.baseSy + (p.endSy - p.baseSy) * grow;

      const heat = p.initHeat * Math.exp(-p.age * p.heatDecay);
      const fadeIn = Math.min(1, p.age / 0.12);
      const rawDissolve = ageNorm <= p.dissolveStart ? 0 : (ageNorm - p.dissolveStart) / (1 - p.dissolveStart);
      const dissolve = rawDissolve * rawDissolve * (3 - 2 * rawDissolve);
      const bounce = p.initBounce * Math.exp(-p.age * p.bounceDecay);

      const bounceInt = Math.min(24, Math.max(0, Math.round(bounce / 0.12)));
      const ageFrac = Math.min(0.998, p.age / 24.0);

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
    this.buffersDirty = false;
  }

  /** Flushes any explosions spawned after vfx.update() once cleanly before rendering (eliminates mid-frame 40x re-uploads!). */
  public flushPending(): void {
    if (!this.buffersDirty) return;
    this.flushBuffersToGPU(true);
  }

  public update(dt: number, getTerrainHeight?: (x: number, z: number) => number): void {
    this.spawnsThisFrame = 0;
    const camPos = this.scene.activeCamera?.globalPosition ?? Vector3.Zero();
    let hasVisiblePuff = false;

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
      hasVisiblePuff = true;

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

    if (hasVisiblePuff || this.lastCount !== 0 || this.buffersDirty) {
      this.flushBuffersToGPU(hasVisiblePuff);
    }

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
