import {
  Color3,
  Effect,
  Material,
  Mesh,
  MeshBuilder,
  RawTexture,
  Scene,
  ShaderMaterial,
  Texture,
  Vector3,
  Vector4,
} from './babylon';

const VOL_EXPLOSION_VS = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 worldViewProjection;
varying vec3 vWorldPos;
void main(void) {
  vec4 wp = world * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const VOL_EXPLOSION_FS = `
precision highp float;
varying vec3 vWorldPos;

uniform vec3 uCamPos;
uniform vec3 uBoxCenter;
uniform vec3 uBoxHalfExtents;
uniform vec3 uSunDir;
uniform vec3 uDustTint;
uniform vec4 uParams; // x: ageNorm (0..1), y: seed, z: isWater (0|1), w: scaleFactor
uniform vec4 uExtra;  // x: timeSec, y: flashBoost, z: cookoffPulse, w: unused
uniform sampler2D uNoiseTex;

// Inigo Quilez 1-tap C1-continuous 3D Worley+Perlin cauliflower noise (R/G = Worley billows, B/A = fine smoke detail)
vec2 sampleNoise3D(vec3 p) {
  float iz = floor(p.z);
  float fz = fract(p.z);
  fz = fz * fz * (3.0 - 2.0 * fz);
  vec2 uv = (p.xy * 52.0 + vec2(37.0, 17.0) * iz + 0.5) * (1.0 / 256.0);
  vec4 tx = texture2D(uNoiseTex, uv);
  return vec2(mix(tx.r, tx.g, fz), mix(tx.b, tx.a, fz));
}

// Physically inspired Planck blackbody color ramp (normalized heat 0..1.5 -> 700K dark cherry -> 3400K white-gold)
vec3 blackbody(float h) {
  vec3 c0 = vec3(0.015, 0.002, 0.0);
  vec3 c1 = vec3(0.65, 0.065, 0.005);
  vec3 c2 = vec3(1.85, 0.42, 0.022);
  vec3 c3 = vec3(2.85, 1.32, 0.22);
  vec3 c4 = vec3(3.85, 3.05, 1.95);
  if (h < 0.25) return mix(c0, c1, h / 0.25);
  if (h < 0.58) return mix(c1, c2, (h - 0.25) / 0.33);
  if (h < 0.96) return mix(c2, c3, (h - 0.58) / 0.38);
  return mix(c3, c4, clamp((h - 0.96) / 0.54, 0.0, 1.0));
}

// Evaluates volumetric density (x), internal fissure heat (y), dust-vs-soot blend (z), and cauliflower crest (w)
vec4 sampleDetonation(vec3 p, float t, float seed, float isWater, float timeSec, float cookoff) {
  float maxAxis = max(max(abs(p.x), abs(p.z)), abs(p.y));
  if (maxAxis > 0.985) return vec4(0.0);

  // Real-time expansion (fast supersonic blast expansion over 0..1.1s, steady buoyant rise afterward)
  float grow = pow(clamp(timeSec * 1.70 + 0.06, 0.06, 1.0), 0.42);
  float rise = pow(clamp(timeSec * 0.38, 0.0, 1.0), 0.60);
  float fade = 1.0 - smoothstep(0.68, 1.0, t);
  float edgeFade = smoothstep(0.985, 0.80, maxAxis);

  float rXZ = length(p.xz);
  float headY = mix(-0.56, isWater > 0.5 ? 0.16 : 0.24, rise);
  float dyHead = p.y - headY;

  // Fast analytical empty-space reject before texture fetches
  float maxEnvR = mix(0.38, 0.94, grow);
  if (rXZ > maxEnvR + 0.14 && p.y > -0.40) return vec4(0.0);
  if (p.y > headY + mix(0.30, 0.56, grow)) return vec4(0.0);

  // Toroidal Rayleigh-Taylor vortex roll inside rising mushroom head
  vec3 adv = p;
  if (rXZ > 0.001) {
    float vRad = 0.28 * grow;
    float vortexW = exp(-((dyHead * dyHead) * 6.0 + (rXZ - vRad) * (rXZ - vRad) * 5.2));
    float swirl = min(2.4, timeSec * 1.15) * vortexW;
    vec2 radialDir = p.xz / rXZ;
    adv.xz += radialDir * (-dyHead * swirl * 0.42);
    adv.y += (vRad - rXZ) * swirl * 0.72;
  }

  // Dual-octave 3D Worley-cauliflower sampling (dozens of tightly-packed billowing pyroclastic knuckles!)
  vec3 nPos1 = adv * (isWater > 0.5 ? 2.4 : 2.55) + vec3(seed * 3.1, -timeSec * 0.85, seed * 2.3);
  vec2 n1 = sampleNoise3D(nPos1);
  vec3 nPos2 = adv.yzx * 4.8 + vec3(-seed * 2.7, -timeSec * 1.45, seed * 4.1);
  vec2 n2 = sampleNoise3D(nPos2);

  // Primary convex Worley domes + crisp high-frequency surface breakup
  float worley = n1.x * 0.64 + n2.x * 0.36;
  float fine = n1.y * 0.55 + n2.y * 0.45;
  float billow = worley * 0.72 + fine * 0.28;

  // 1. Expanding Mushroom Cap (sculptural multi-lobed cumulus crown with rolled overhanging toroidal skirt)
  float capRadXZ = mix(0.22, isWater > 0.5 ? 0.50 : 0.72, grow) * (1.0 + t * 0.12);
  float capRadY = mix(0.20, isWater > 0.5 ? 0.40 : 0.38, grow) * (1.0 + t * 0.10);
  vec3 qCap = vec3(p.xz / max(0.08, capRadXZ), dyHead / max(0.08, capRadY));
  if (dyHead < 0.0) qCap.y *= 1.40;
  float dCap = length(qCap) - 1.0;
  float capDens = smoothstep(0.18, -0.18, dCap + (0.52 - billow) * 0.92);

  // 2. Turbulent Convective Stem (dense carbon soot & earth column drawn upward from crater)
  float stemTop = headY + 0.04;
  float stemFrac = clamp((p.y + 0.94) / max(0.20, stemTop + 0.94), 0.0, 1.0);
  float stemRad = mix(0.25, isWater > 0.5 ? 0.28 : 0.22, rise) * mix(1.36, 0.72, stemFrac);
  float stemMask = smoothstep(-0.98, -0.86, p.y) * smoothstep(stemTop + 0.16, stemTop - 0.12, p.y);
  float dStem = (rXZ / max(0.08, stemRad)) - 1.0;
  float stemDens = stemMask * smoothstep(0.18, -0.18, dStem + (0.50 - billow) * 0.88);

  // 3. Ground-Scouring Base Surge Dust Skirt (rolls rapidly outward along ground/water with billowing front!)
  float skirtGrow = pow(clamp(timeSec * 1.15 + 0.05, 0.05, 1.0), 0.48);
  float skirtOuter = mix(0.22, 0.94, skirtGrow);
  float skirtInner = max(0.0, skirtOuter - mix(0.26, 0.44, clamp(timeSec * 0.45, 0.0, 1.0)));
  float skirtH = mix(0.18, 0.34, clamp(timeSec * 0.85, 0.0, 1.0));
  float skirtY = smoothstep(-0.98, -0.90, p.y) * smoothstep(-0.92 + skirtH, -0.92 + skirtH * 0.22, p.y);
  float ringBand = smoothstep(skirtOuter + 0.06, skirtOuter - 0.16, rXZ) * smoothstep(max(0.0, skirtInner - 0.16), skirtInner + 0.08, rXZ);
  float skirtFade = 1.0 - smoothstep(0.44, 0.92, t);
  float skirtDens = skirtY * ringBand * skirtFade * smoothstep(0.18, 0.60, billow);

  // 4. Initial Asymmetric High-Explosive Rupture Core (first 0.34s only!)
  float burstFade = 1.0 - smoothstep(0.05, 0.34, timeSec);
  float burstRad = mix(0.14, 0.50, pow(clamp(timeSec * 3.6, 0.02, 1.0), 0.36));
  vec3 qBurst = vec3(p.xz, (p.y + 0.66) * 1.05) / max(0.08, burstRad);
  float burstDens = burstFade * smoothstep(0.18, -0.18, length(qBurst) - 1.0 + (0.48 - billow) * 0.76);

  float totalDens = max(max(capDens, stemDens * 0.94), max(skirtDens * 0.90, burstDens * 1.15));
  totalDens *= fade * edgeFade * smoothstep(-0.98, -0.88, p.y);
  if (totalDens < 0.005) return vec4(0.0);

  // Soil/dust vs pitch-black diesel/HE carbon soot ratio
  float h01 = clamp((p.y + 0.94) * 0.52, 0.0, 1.0);
  float dustMix = clamp(skirtDens * 1.25 + (1.0 - smoothstep(0.0, 0.42, h01)) * 0.42 * stemDens, 0.0, 1.0);

  // REAL-LIFE THERMAL COOLING PHYSICS (real seconds timeSec):
  // - Exterior cauliflower Worley domes cool into dense black carbon soot within 0.22s!
  // - Blazing molten 2600K orange-gold fire tears through the recessed crevices between dark billowing knots!
  float coreY = mix(-0.66, headY - 0.10, clamp(timeSec * 0.85, 0.0, 1.0));
  float coreDist = length(vec3(p.xz * 1.22, (p.y - coreY) * 1.32));
  float coreRadius = mix(0.42, 0.60, grow);
  float radialHeat = smoothstep(coreRadius, 0.02, coreDist);

  // Sharp recessed dark-lobe crevices expose internal combustion; outer convex Worley crests stay cool black soot!
  float fissure = pow(smoothstep(0.22, 0.72, 1.0 - worley), 1.65);
  float crustCool = smoothstep(0.14, 0.72, 1.0 - billow * 0.74);

  float flashHeat = burstDens * burstFade * (0.90 + 0.65 * fissure);
  float fireballCool = exp(-timeSec * 1.48);
  float emberCool = exp(-timeSec * 0.78);
  float crackFire = radialHeat * (0.18 + 0.82 * fissure) * (fireballCool * 2.45 + emberCool * 0.52) * (0.28 + 0.72 * crustCool);
  float throatEmber = stemDens * smoothstep(0.32, 0.02, rXZ) * (1.0 - smoothstep(0.0, 0.55, h01)) * fissure * emberCool * 0.82;
  float cookHeat = cookoff * stemDens * smoothstep(0.45, 0.04, rXZ) * (0.45 + 0.85 * fissure);

  float heat = flashHeat + crackFire + throatEmber + cookHeat;
  heat *= (1.0 - clamp(skirtDens * 0.92, 0.0, 0.92));
  if (isWater > 0.5) heat *= 0.25;

  return vec4(clamp(totalDens, 0.0, 1.0), clamp(heat, 0.0, 1.50), dustMix, billow);
}

// Fast 1-tap shadow density estimate along sun ray (ONLY 1 texture2D fetch!)
float sampleShadowDensity(vec3 p, float t, float seed, float isWater, float timeSec) {
  float maxAxis = max(max(abs(p.x), abs(p.z)), abs(p.y));
  if (maxAxis > 0.96) return 0.0;
  float grow = pow(clamp(timeSec * 1.70 + 0.06, 0.06, 1.0), 0.42);
  float rise = pow(clamp(timeSec * 0.38, 0.0, 1.0), 0.60);
  float headY = mix(-0.56, isWater > 0.5 ? 0.16 : 0.24, rise);
  float dyHead = p.y - headY;
  float rXZ = length(p.xz);
  float capRadXZ = mix(0.22, isWater > 0.5 ? 0.50 : 0.72, grow);
  float capRadY = mix(0.20, isWater > 0.5 ? 0.40 : 0.38, grow);
  vec3 qCap = vec3(p.xz / max(0.08, capRadXZ), dyHead / max(0.08, capRadY));
  float n = sampleNoise3D(p * 2.55 + vec3(seed * 3.1, -timeSec * 0.85, seed * 2.3)).x;
  float capD = smoothstep(0.22, -0.20, length(qCap) - 1.0 + (0.52 - n) * 0.88);
  float stemD = smoothstep(0.32, 0.08, rXZ) * smoothstep(headY + 0.1, -0.9, p.y);
  return max(capD, stemD * 0.82) * (1.0 - smoothstep(0.68, 1.0, t));
}

void main(void) {
  float t = uParams.x;
  float seed = uParams.y;
  float isWater = uParams.z;
  float timeSec = uExtra.x;
  float flashBoost = uExtra.y;
  float cookoff = uExtra.z;

  vec3 ro = (uCamPos - uBoxCenter) / uBoxHalfExtents;
  vec3 targetLocal = (vWorldPos - uBoxCenter) / uBoxHalfExtents;
  vec3 rd = normalize(targetLocal - ro);

  vec3 invRd = 1.0 / (rd + vec3(1e-6));
  vec3 t0s = (-1.0 - ro) * invRd;
  vec3 t1s = (1.0 - ro) * invRd;
  vec3 tminV = min(t0s, t1s);
  vec3 tmaxV = max(t0s, t1s);
  float tEnter = max(max(tminV.x, tminV.y), tminV.z);
  float tExit = min(min(tmaxV.x, tmaxV.y), tmaxV.z);
  tEnter = max(0.0, tEnter);
  if (tExit <= tEnter) discard;

  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  const int STEPS = 24;
  float rayLen = tExit - tEnter;
  float stepLen = rayLen / float(STEPS);
  float marchT = tEnter + ign * stepLen;

  vec3 sunDir = normalize(uSunDir);
  float cosTheta = dot(rd, sunDir);
  float g = 0.36;
  float phase = (1.0 - g * g) / (4.0 * 3.14159 * pow(max(0.22, 1.0 + g * g - 2.0 * g * cosTheta), 1.5));
  float forwardScatter = 0.65 + phase * 1.15;

  float rise = pow(clamp(timeSec * 0.38, 0.0, 1.0), 0.60);
  vec3 corePos = vec3(0.0, mix(-0.62, 0.02, rise), 0.0);
  float coreLightPower = (exp(-timeSec * 1.35) * 1.25 + cookoff * 0.95) * (1.0 - isWater * 0.80);

  vec3 accumRGB = vec3(0.0);
  float accumA = 0.0;

  for (int i = 0; i < STEPS; i++) {
    if (accumA > 0.97) break;
    vec3 p = ro + rd * marchT;
    vec4 samp = sampleDetonation(p, t, seed, isWater, timeSec, cookoff);
    float dens = samp.x;

    if (dens > 0.02) {
      float heat = samp.y;
      float dustMix = samp.z;
      float billow = samp.w;

      float sunTrans = 0.38;
      if (dens > 0.04) {
        float sunD = sampleShadowDensity(p + sunDir * 0.13, t, seed, isWater, timeSec);
        float tau = sunD * 4.6;
        sunTrans = exp(-tau) * (1.0 - 0.32 * exp(-tau * 2.0));
      }
      float upAO = clamp(0.24 + (p.y + 0.94) * 0.46, 0.20, 1.0);
      float lobeAO = mix(0.32, 1.22, clamp(billow, 0.0, 1.0));

      vec3 sootAlbedo = mix(vec3(0.042, 0.040, 0.039), vec3(0.20, 0.195, 0.188), smoothstep(0.22, 0.92, t));
      vec3 smokeCol = isWater > 0.5
        ? mix(vec3(0.72, 0.82, 0.88), vec3(0.94, 0.97, 1.0), upAO)
        : mix(sootAlbedo, uDustTint * 0.88, dustMix * 0.86);

      vec3 sunLight = vec3(1.62, 1.40, 1.15) * sunTrans * forwardScatter;
      vec3 skyFill = vec3(0.18, 0.23, 0.30) * upAO;
      vec3 litSmoke = smokeCol * (sunLight + skyFill) * lobeAO;

      float distCore = length(p - corePos);
      float internalBounce = coreLightPower / (0.16 + distCore * distCore * 4.4);
      litSmoke += smokeCol * vec3(2.3, 0.58, 0.09) * internalBounce * (1.0 - sunTrans * 0.50);

      vec3 fireEmit = blackbody(heat) * smoothstep(0.14, 0.44, heat) * (1.0 + flashBoost * 0.50);
      vec3 stepCol = litSmoke + fireEmit;

      float sigma = dens * (isWater > 0.5 ? 5.6 : 8.6) * stepLen;
      float stepAlpha = 1.0 - exp(-sigma);

      accumRGB += (1.0 - accumA) * stepCol * stepAlpha;
      accumA += (1.0 - accumA) * stepAlpha;
    }

    marchT += stepLen;
  }

  if (accumA < 0.01) discard;
  vec3 mapped = (accumRGB * (2.51 * accumRGB + 0.03)) / (accumRGB * (2.43 * accumRGB + 0.59) + 0.14);
  gl_FragColor = vec4(mapped, clamp(accumA, 0.0, 0.99));
}
`;

const SHOCK_DOME_VS = `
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

const SHOCK_DOME_FS = `
precision highp float;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;

uniform vec3 uCamPos;
uniform vec4 uShockParams; // x: ageNorm (0..1), y: isWater, z: intensity, w: seed

void main(void) {
  // Smooth ground fade near terrain plane (zero harsh equator cut!)
  if (vLocalPos.y < -0.06) discard;
  float groundFade = smoothstep(-0.04, 0.16, vLocalPos.y);

  vec3 viewDir = normalize(uCamPos - vWorldPos);
  float ndv = abs(dot(normalize(vWorldNormal), viewDir));

  float age = uShockParams.x;
  float isWater = uShockParams.y;
  float intensity = uShockParams.z;

  // Razor-thin delicate supersonic Fresnel refraction/condensation edge (NOT a grey opaque bubble!)
  float rim = pow(clamp(1.0 - ndv, 0.0, 1.0), 5.2);
  float wilsonBand = smoothstep(0.06, 0.24, age) * (1.0 - smoothstep(0.28, 0.85, age));

  // Subtle ground-hugging Mach stem dust-kick ring right at ground contact
  float machStem = exp(-pow((vLocalPos.y - 0.04) * 9.0, 2.0)) * (1.0 - smoothstep(0.12, 0.78, age));

  float alpha = (rim * 0.34 + wilsonBand * rim * 0.26 + machStem * 0.22 * rim) * pow(1.0 - age, 1.85) * groundFade * intensity;
  if (alpha < 0.005) discard;

  vec3 vaporCol = isWater > 0.5 ? vec3(0.88, 0.95, 1.0) : vec3(0.98, 0.96, 0.92);
  vec3 stemCol = isWater > 0.5 ? vec3(0.92, 0.97, 1.0) : vec3(0.84, 0.74, 0.60);
  vec3 col = mix(vaporCol, stemCol, clamp(machStem * 0.75, 0.0, 1.0));
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.32));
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
  // Radial jagged blast rays & scorched soot ring
  float rays = 0.5 + 0.5 * sin(ang * 13.0 + uScorchParams.z * 9.0) * cos(ang * 7.0 - uScorchParams.z * 5.0);
  float grit = hash21(floor(vUv * 48.0 + uScorchParams.z * 11.0));
  float rr = r - rays * 0.14 - (grit - 0.5) * 0.08;
  float sootMask = smoothstep(0.96, 0.22, rr);
  if (sootMask < 0.02) discard;

  float life = clamp(uScorchParams.x / max(1.0, uScorchParams.y), 0.0, 1.0);
  float fade = 1.0 - smoothstep(0.76, 1.0, life);
  // Molten crater ember cracks cooling from 1800K orange -> dark ash over first 6 seconds
  float cool = exp(-uScorchParams.x * 0.42) * uScorchParams.w;
  float emberMask = smoothstep(0.46, 0.08, r + (grit - 0.5) * 0.16) * (0.45 + 0.55 * grit) * cool;

  vec3 ash = vec3(0.04, 0.036, 0.032);
  vec3 ember = mix(vec3(0.95, 0.18, 0.02), vec3(2.4, 0.95, 0.22), clamp(cool, 0.0, 1.0));
  vec3 col = ash + ember * emberMask;
  gl_FragColor = vec4(col, clamp(sootMask * 0.84 * fade, 0.0, 0.88));
}
`;

interface VolumetricSlot {
  box: Mesh;
  mat: ShaderMaterial;
  shockDome: Mesh;
  shockMat: ShaderMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  shockMaxAge: number;
  shockMaxRadius: number;
  scale: number;
  seed: number;
  isWater: boolean;
  isMega: boolean;
  cookoffPulse: number;
  baseX: number;
  baseY: number;
  baseZ: number;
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

let shadersRegistered = false;
function registerExplosionShaders(): void {
  if (shadersRegistered) return;
  shadersRegistered = true;
  Effect.ShadersStore['bfVolExplosionVertexShader'] = VOL_EXPLOSION_VS;
  Effect.ShadersStore['bfVolExplosionFragmentShader'] = VOL_EXPLOSION_FS;
  Effect.ShadersStore['bfShockDomeVertexShader'] = SHOCK_DOME_VS;
  Effect.ShadersStore['bfShockDomeFragmentShader'] = SHOCK_DOME_FS;
  Effect.ShadersStore['bfGroundScorchVertexShader'] = SCORCH_VS;
  Effect.ShadersStore['bfGroundScorchFragmentShader'] = SCORCH_FS;
}

/**
 * Photorealistic 3D Volumetric Raymarched Explosion & Supersonic Shockwave Pool:
 * - Zero runtime shader compilation (pre-pooled slots, 0 draw calls when idle).
 * - True 3D raymarched cauliflower fireball + Rayleigh-Taylor mushroom cloud + base-surge dust skirt.
 * - Real Planck blackbody emission + Beer-Lambert directional sun self-shadowing + internal core bounce light.
 * - Supersonic Wilson condensation shell + ground Mach-stem collar + cooling molten crater scorch marks.
 */
export class VolumetricExplosionSystem {
  private pool: VolumetricSlot[] = [];
  private cursor = 0;
  private scorches: ScorchSlot[] = [];
  private scorchCursor = 0;
  private noiseTex: RawTexture;
  private sunDir = new Vector3(0.56, 0.23, 0.79).normalize();
  private dustTint = new Vector3(0.48, 0.42, 0.34);
  private tmpCenter = new Vector3();
  private tmpHalf = new Vector3();
  private tmpParams = new Vector4();
  private tmpExtra = new Vector4();
  private tmpShock = new Vector4();
  private tmpScorch = new Vector4();

  /**
   * Pre-bakes a 256x256 seamless periodic Worley cellular billow + fine pyroclastic noise RawTexture (~4ms once at boot!).
   * Channels R/G store primary Worley domes (shifted by +37,+17 for 1-tap IQ 3D noise); B/A store fine billow wrinkles.
   */
  private createCauliflowerNoiseTexture(): RawTexture {
    const S = 256;
    const baseR = new Uint8Array(S * S);
    const baseB = new Uint8Array(S * S);

    // Periodic jittered Worley cell grid evaluator (returns smooth rounded cauliflower domes: 1 - F1)
    const makeGrid = (G: number, initSeed: number) => {
      let s = initSeed >>> 0;
      const rnd = () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
      };
      const px = new Float32Array(G * G);
      const py = new Float32Array(G * G);
      for (let cy = 0; cy < G; cy++) {
        for (let cx = 0; cx < G; cx++) {
          px[cy * G + cx] = cx + 0.12 + rnd() * 0.76;
          py[cy * G + cx] = cy + 0.12 + rnd() * 0.76;
        }
      }
      return { G, px, py };
    };
    const g1 = makeGrid(8, 19381);
    const g2 = makeGrid(16, 48271);
    const g3 = makeGrid(32, 91373);

    const evalWorley = (g: { G: number; px: Float32Array; py: Float32Array }, u: number, v: number): number => {
      const G = g.G;
      const mask = G - 1;
      const gx = u * G;
      const gy = v * G;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      let d1Sq = 9.0;
      for (let oy = -1; oy <= 1; oy++) {
        const ny = (iy + oy + G) & mask;
        const wy = iy + oy < 0 ? -G : iy + oy >= G ? G : 0;
        for (let ox = -1; ox <= 1; ox++) {
          const nx = (ix + ox + G) & mask;
          const wx = ix + ox < 0 ? -G : ix + ox >= G ? G : 0;
          const dx = gx - (g.px[ny * G + nx] + wx);
          const dy = gy - (g.py[ny * G + nx] + wy);
          const dSq = dx * dx + dy * dy;
          if (dSq < d1Sq) d1Sq = dSq;
        }
      }
      const d = Math.min(1.0, Math.sqrt(d1Sq));
      // Rounded convex billow puff dome (1 at puff center, sharp dark crease at cell edges!)
      const dome = 1.0 - d;
      return dome * dome * (3.0 - 2.0 * dome);
    };

    for (let y = 0; y < S; y++) {
      const v = y / S;
      const row = y * S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const w1 = evalWorley(g1, u, v);
        const w2 = evalWorley(g2, u, v);
        const w3 = evalWorley(g3, u, v);
        const primary = Math.max(0, Math.min(1, w1 * 0.68 + w2 * 0.32));
        const fine = Math.max(0, Math.min(1, w2 * 0.52 + w3 * 0.48));
        baseR[row + x] = Math.round(primary * 255);
        baseB[row + x] = Math.round(fine * 255);
      }
    }

    const rgba = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) {
      const y2 = (y + 17) & 255;
      const row1 = y * S;
      const row2 = y2 * S;
      for (let x = 0; x < S; x++) {
        const x2 = (x + 37) & 255;
        const idx = (row1 + x) * 4;
        rgba[idx] = baseR[row1 + x];
        rgba[idx + 1] = baseR[row2 + x2];
        rgba[idx + 2] = baseB[row1 + x];
        rgba[idx + 3] = baseB[row2 + x2];
      }
    }

    const tex = RawTexture.CreateRGBATexture(rgba, S, S, this.scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
    tex.name = 'vfx_vol_cauliflower_noise';
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    return tex;
  }

  constructor(private scene: Scene, poolSize = 6, scorchPoolSize = 10) {
    registerExplosionShaders();
    this.noiseTex = this.createCauliflowerNoiseTexture();

    for (let i = 0; i < poolSize; i++) {
      const mat = new ShaderMaterial(
        `vfx_vol_exp_mat_${i}`,
        this.scene,
        { vertex: 'bfVolExplosion', fragment: 'bfVolExplosion' },
        {
          attributes: ['position'],
          uniforms: [
            'world',
            'worldViewProjection',
            'uCamPos',
            'uBoxCenter',
            'uBoxHalfExtents',
            'uSunDir',
            'uDustTint',
            'uParams',
            'uExtra',
          ],
          samplers: ['uNoiseTex'],
          needAlphaBlending: true,
        }
      );
      mat.backFaceCulling = true;
      // Render back faces of bounding volume so raymarch works seamlessly even when camera is inside the fireball!
      mat.sideOrientation = Material.ClockWiseSideOrientation;
      mat.disableDepthWrite = true;
      mat.setTexture('uNoiseTex', this.noiseTex);
      mat.setVector3('uSunDir', this.sunDir);
      mat.setVector3('uDustTint', this.dustTint);
      mat.setVector3('uCamPos', Vector3.Zero());
      mat.setVector3('uBoxCenter', Vector3.Zero());
      mat.setVector3('uBoxHalfExtents', Vector3.One());
      mat.setVector4('uParams', new Vector4(0, i + 1, 0, 1));
      mat.setVector4('uExtra', new Vector4(0, 0, 0, 0));

      const box = MeshBuilder.CreateBox(`vfx_vol_exp_box_${i}`, { size: 2.0 }, this.scene);
      box.material = mat;
      box.isPickable = false;
      box.alwaysSelectAsActiveMesh = false;
      box.renderingGroupId = 1;
      box.setEnabled(false);

      const shockMat = new ShaderMaterial(
        `vfx_vol_shock_mat_${i}`,
        this.scene,
        { vertex: 'bfShockDome', fragment: 'bfShockDome' },
        {
          attributes: ['position', 'normal'],
          uniforms: ['world', 'worldViewProjection', 'uCamPos', 'uShockParams'],
          needAlphaBlending: true,
        }
      );
      shockMat.backFaceCulling = false;
      shockMat.disableDepthWrite = true;
      shockMat.setVector3('uCamPos', Vector3.Zero());
      shockMat.setVector4('uShockParams', new Vector4(0, 0, 1, i + 1));

      const shockDome = MeshBuilder.CreateSphere(`vfx_vol_shock_${i}`, { diameter: 2.0, segments: 40 }, this.scene);
      shockDome.material = shockMat;
      shockDome.isPickable = false;
      shockDome.renderingGroupId = 1;
      shockDome.setEnabled(false);

      this.pool.push({
        box,
        mat,
        shockDome,
        shockMat,
        active: false,
        age: 0,
        maxAge: 5.5,
        shockMaxAge: 0.34,
        shockMaxRadius: 18,
        scale: 1,
        seed: i * 3.17 + 1.3,
        isWater: false,
        isMega: false,
        cookoffPulse: 0,
        baseX: 0,
        baseY: 0,
        baseZ: 0,
      });
    }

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
    for (let i = 0; i < this.pool.length; i++) {
      this.pool[i].mat.setVector3('uSunDir', this.sunDir);
      this.pool[i].mat.setVector3('uDustTint', this.dustTint);
    }
  }

  public getWarmupMeshes(): Mesh[] {
    if (this.pool.length === 0) return [];
    const list: Mesh[] = [this.pool[0].box, this.pool[0].shockDome];
    if (this.scorches.length > 0) list.push(this.scorches[0].quad);
    return list;
  }

  public spawn(pos: Vector3, scale: number, isWater: boolean, groundY: number): void {
    const s = Math.max(0.85, Math.min(5.2, scale));
    const isMega = s >= 2.1;
    const slot = this.pool[this.cursor % this.pool.length];
    this.cursor++;

    slot.active = true;
    slot.age = 0;
    slot.scale = s;
    slot.isWater = isWater;
    slot.isMega = isMega;
    slot.seed = ((this.cursor * 1.6180339) % 1) * 19.7 + 0.7;
    slot.cookoffPulse = 0;
    slot.maxAge = isWater ? Math.min(5.8, 2.8 + s * 0.72) : isMega ? Math.min(11.5, 6.2 + s * 1.15) : Math.min(7.2, 3.6 + s * 1.05);
    slot.shockMaxAge = isMega ? 0.42 : 0.28;
    slot.shockMaxRadius = Math.min(68, (isMega ? 15.5 : 11.5) * s);

    // Massive photographic scale: standard HE 16–28m tall; vehicle death / mega blasts 38–62m tall!
    const halfXZ = Math.min(34, (isMega ? 9.2 : 6.4) * s);
    const halfY = Math.min(32, (isMega ? 10.8 : 7.2) * s);
    const baseY = isWater ? pos.y - 0.4 : Math.min(pos.y, groundY + 0.35);
    slot.baseX = pos.x;
    slot.baseY = baseY;
    slot.baseZ = pos.z;

    const centerY = baseY + halfY * 0.94;
    slot.box.position.set(pos.x, centerY, pos.z);
    slot.box.scaling.set(halfXZ, halfY, halfXZ);
    slot.box.setEnabled(true);

    slot.shockDome.position.set(pos.x, baseY + 0.6, pos.z);
    slot.shockDome.scaling.set(0.8, 0.7, 0.8);
    slot.shockDome.setEnabled(true);

    // Push immediate frame-0 uniforms so even a single render frame displays the blinding detonation burst!
    const camPos = this.scene.activeCamera?.globalPosition ?? Vector3.Zero();
    this.tmpCenter.set(pos.x, centerY, pos.z);
    this.tmpHalf.set(halfXZ, halfY, halfXZ);
    this.tmpParams.set(0.015, slot.seed, isWater ? 1 : 0, s);
    this.tmpExtra.set(0.02, 1.0, 0, 0);
    slot.mat.setVector3('uCamPos', camPos);
    slot.mat.setVector3('uBoxCenter', this.tmpCenter);
    slot.mat.setVector3('uBoxHalfExtents', this.tmpHalf);
    slot.mat.setVector4('uParams', this.tmpParams);
    slot.mat.setVector4('uExtra', this.tmpExtra);

    this.tmpShock.set(0.02, isWater ? 1 : 0, isMega ? 1.0 : 0.85, slot.seed);
    slot.shockMat.setVector3('uCamPos', camPos);
    slot.shockMat.setVector4('uShockParams', this.tmpShock);

    // Ground-hugging cooling molten crater scorch mark on land detonations
    if (!isWater && s >= 1.0) {
      const sc = this.scorches[this.scorchCursor % this.scorches.length];
      this.scorchCursor++;
      sc.active = true;
      sc.age = 0;
      sc.maxAge = isMega ? 34 : 22;
      sc.seed = slot.seed;
      sc.emberPower = isMega ? 1.35 : 0.95;
      const rad = Math.min(18, (isMega ? 4.4 : 2.9) * s);
      sc.quad.position.set(pos.x, groundY + 0.08, pos.z);
      sc.quad.rotation.y = slot.seed * 2.0;
      sc.quad.scaling.set(rad, 1, rad);
      sc.quad.setEnabled(true);
      this.tmpScorch.set(0.02, sc.maxAge, sc.seed, sc.emberPower);
      sc.mat.setVector4('uScorchParams', this.tmpScorch);
    }
  }

  /** Pulses internal molten re-ignition inside the active volumetric stem during secondary vehicle ammo cook-offs! */
  public pulseCookoffNear(x: number, z: number): void {
    for (let i = 0; i < this.pool.length; i++) {
      const s = this.pool[i];
      if (!s.active) continue;
      const dx = s.baseX - x;
      const dz = s.baseZ - z;
      if (dx * dx + dz * dz < 144) {
        s.cookoffPulse = Math.max(s.cookoffPulse, 1.15);
      }
    }
  }

  public update(dt: number): void {
    const camPos = this.scene.activeCamera?.globalPosition ?? Vector3.Zero();

    for (let i = 0; i < this.pool.length; i++) {
      const s = this.pool[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        s.box.setEnabled(false);
        s.shockDome.setEnabled(false);
        continue;
      }

      if (s.cookoffPulse > 0) {
        s.cookoffPulse = Math.max(0, s.cookoffPulse - dt * 1.85);
      }

      const ageNorm = Math.min(1, s.age / s.maxAge);
      // Slight gradual convective buoyancy rise of the enclosing volume as the mushroom plume towers skyward
      const halfXZ = s.box.scaling.x;
      const halfY = s.box.scaling.y;
      const buoyLift = s.isWater ? 0 : Math.pow(ageNorm, 0.72) * halfY * 0.42;
      const centerY = s.baseY + halfY * 0.94 + buoyLift;
      s.box.position.y = centerY;

      const flashBoost = Math.max(0, 1 - s.age / 0.14);
      this.tmpCenter.set(s.baseX, centerY, s.baseZ);
      this.tmpHalf.set(halfXZ, halfY, halfXZ);
      this.tmpParams.set(ageNorm, s.seed, s.isWater ? 1 : 0, s.scale);
      this.tmpExtra.set(s.age, flashBoost, s.cookoffPulse, 0);

      s.mat.setVector3('uCamPos', camPos);
      s.mat.setVector3('uBoxCenter', this.tmpCenter);
      s.mat.setVector3('uBoxHalfExtents', this.tmpHalf);
      s.mat.setVector4('uParams', this.tmpParams);
      s.mat.setVector4('uExtra', this.tmpExtra);

      if (s.age < s.shockMaxAge) {
        const sp = s.age / s.shockMaxAge;
        // Sedov-Taylor supersonic blast radius expansion: R(t) ~ t^0.38
        const rad = Math.max(0.8, s.shockMaxRadius * Math.pow(sp, 0.38));
        s.shockDome.scaling.set(rad, rad * 0.78, rad);
        this.tmpShock.set(sp, s.isWater ? 1 : 0, s.isMega ? 1.0 : 0.86, s.seed);
        s.shockMat.setVector3('uCamPos', camPos);
        s.shockMat.setVector4('uShockParams', this.tmpShock);
      } else if (s.shockDome.isEnabled()) {
        s.shockDome.setEnabled(false);
      }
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
    for (let i = 0; i < this.pool.length; i++) {
      this.pool[i].active = false;
      this.pool[i].box.setEnabled(false);
      this.pool[i].shockDome.setEnabled(false);
    }
    for (let i = 0; i < this.scorches.length; i++) {
      this.scorches[i].active = false;
      this.scorches[i].quad.setEnabled(false);
    }
  }
}
