import {
  Color3,
  DynamicTexture,
  Effect,
  MaterialPluginBase,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  ShaderMaterial,
  Texture,
  UniformBuffer,
  Vector3,
  VertexData,
} from '@babylonjs/core';
import { AssetManager } from './AssetManager';
import { HQ_SPAWNS, MAP_HALF, MAP_SIZE, OBJECTIVES } from './Config';

/**
 * Babylon 7 PBR MaterialPlugin for Hyperrealistic Multi-Layer Battlefield Terrain:
 * - World-space dual-scale anti-tiling blending (Poly Haven Grass + Wet Mud + Cracked Asphalt + Cliff Rock)
 * - Proper sRGB -> Linear conversion so all splat layers match Babylon's PBR tone curve
 * - Slope-based cliff rock strata & elevation moisture transition
 * - Real-time dynamic explosion scorch craters (up to 16 live blast marks)
 * - Preserves 100% native Babylon.js PBR lighting, HDRI IBL, Cascaded Shadow Maps, and Fog!
 */
class BattlefieldTerrainPlugin extends MaterialPluginBase {
  public mudTex: Texture;
  public asphaltTex: Texture;
  public rockTex: Texture;
  public splatMaskTex: DynamicTexture;
  public craters = new Float32Array(16 * 4); // x, z, radius, intensity
  private craterIdx = 0;

  constructor(
    material: PBRMaterial,
    mudTex: Texture,
    asphaltTex: Texture,
    rockTex: Texture,
    splatMaskTex: DynamicTexture
  ) {
    super(material, 'BattlefieldTerrainSplat', 200, { BF_TERRAIN_SPLAT: true });
    this.mudTex = mudTex;
    this.asphaltTex = asphaltTex;
    this.rockTex = rockTex;
    this.splatMaskTex = splatMaskTex;
    this._enable(true);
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
    samplers.push('bfMudSampler', 'bfAsphaltSampler', 'bfRockSampler', 'bfSplatMaskSampler');
  }

  public override getUniforms(): {
    ubo: { name: string; size: number; type: string }[];
  } {
    return {
      ubo: [
        { name: 'bfMapSize', size: 1, type: 'float' },
        { name: 'bfCraterCount', size: 1, type: 'float' },
      ],
    };
  }

  public override bindForSubMesh(uniformBuffer: UniformBuffer, _scene: Scene, _engine: unknown): void {
    uniformBuffer.updateFloat('bfMapSize', MAP_SIZE);
    uniformBuffer.updateFloat('bfCraterCount', Math.min(16, this.craterIdx));
    const eff = this._material.getEffect();
    if (eff) {
      eff.setTexture('bfMudSampler', this.mudTex);
      eff.setTexture('bfAsphaltSampler', this.asphaltTex);
      eff.setTexture('bfRockSampler', this.rockTex);
      eff.setTexture('bfSplatMaskSampler', this.splatMaskTex);
      eff.setFloatArray4('bfCraters', this.craters);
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
          uniform vec4 bfCraters[16];

          vec3 bfToLinear(vec3 srgb) {
            return pow(max(srgb, vec3(0.0001)), vec3(2.2));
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
          float macroVar = 0.80 + 0.24 * macroWave;

          // Rich sunlit Caspian Valley meadow grass + dry golden highland + deep olive forest floor
          float dryHill = smoothstep(7.5, 16.5, vBfWorldPos.y);
          vec3 grassCol = surfaceAlbedo.rgb * mix(vec3(0.84, 0.94, 0.72), vec3(1.02, 0.88, 0.62), dryHill) * macroVar;

          vec3 mudNear = bfToLinear(texture2D(bfMudSampler, uvNear * 1.15).rgb);
          vec3 mudFar  = bfToLinear(texture2D(bfMudSampler, uvFar).rgb);
          vec3 mudCol  = mix(mudNear, mudFar, 0.36) * vec3(0.70, 0.62, 0.52);

          vec3 roadNear = bfToLinear(texture2D(bfAsphaltSampler, vBfWorldPos.xz * 0.16).rgb);
          vec3 roadFar  = bfToLinear(texture2D(bfAsphaltSampler, vBfWorldPos.xz * 0.045 + vec2(0.19, 0.43)).rgb);
          vec3 roadCol  = mix(roadNear, roadFar, 0.35) * vec3(0.62, 0.63, 0.64);

          // Real Poly Haven cliff_side layered rock strata + consistent weathered alpine granite scree!
          vec3 rockNear = bfToLinear(texture2D(bfRockSampler, vBfWorldPos.xz * 0.055 + vec2(0.0, vBfWorldPos.y * 0.045)).rgb);
          vec3 rockFar  = bfToLinear(texture2D(bfRockSampler, vBfWorldPos.xz * 0.016 + vec2(0.21, vBfWorldPos.y * 0.015)).rgb);
          float strataBand = 0.80 + 0.22 * sin(vBfWorldPos.y * 1.45 + macroWave * 2.3);
          vec3 rockCol  = mix(rockNear, rockFar, 0.42) * vec3(0.50, 0.50, 0.52) * strataBand;
          float highScree = smoothstep(28.0, 44.0, vBfWorldPos.y) * smoothstep(0.62, 0.90, clamp(vBfWorldNorm.y, 0.0, 1.0));
          rockCol = mix(rockCol, vec3(0.42, 0.44, 0.45), highScree * 0.35);

          // Slope-driven cliff strata + high-altitude Caucasus rocky mountain rim + wet shoreline mud + paved roads w/ gravel shoulders
          float slopeFactor = 1.0 - smoothstep(0.66, 0.92, clamp(vBfWorldNorm.y, 0.0, 1.0));
          float mountainRimRock = smoothstep(17.5, 29.0, vBfWorldPos.y) * (0.68 + 0.32 * clamp(macroWave, 0.0, 1.0));
          float rockWeight = clamp(slopeFactor * 1.55 + mountainRimRock * 0.88, 0.0, 0.96);
          float shoreMud = 1.0 - smoothstep(0.15, 2.5, vBfWorldPos.y);
          float mudWeight = clamp(bfMask.g * 0.88 + shoreMud * 0.94, 0.0, 1.0);
          float roadWeight = smoothstep(0.28, 0.82, bfMask.r);
          float shoulderWeight = smoothstep(0.04, 0.30, bfMask.r) * (1.0 - roadWeight);
          float concreteWeight = bfMask.b;

          // Weathered airfield/base tarmac concrete & dusty gravel road verges
          vec3 tarmacCol = roadNear * vec3(0.66, 0.65, 0.62) * (0.85 + 0.25 * rockNear.r);
          vec3 gravelCol = mix(mudCol, rockCol, 0.52) * vec3(0.96, 0.92, 0.84);
          // Subtle tank-tread & tire wear modulation on asphalt roads
          float roadWear = 0.86 + 0.24 * smoothstep(0.42, 0.92, bfMask.r);
          vec3 weatheredRoad = mix(gravelCol, roadCol * roadWear, smoothstep(0.26, 0.66, bfMask.r));

          vec3 col = mix(grassCol, mudCol, mudWeight);
          col = mix(col, rockCol, rockWeight);
          col = mix(col, gravelCol, shoulderWeight * 0.82);
          col = mix(col, weatheredRoad, roadWeight);
          col = mix(col, tarmacCol, concreteWeight * 0.86);

          // Darken wet reflective mud right along the waterline
          float wetBand = 1.0 - smoothstep(-0.2, 0.95, vBfWorldPos.y);
          col *= mix(1.0, 0.44, wetBand);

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
          // Per-layer PBR roughness: glossy wet shoreline mud (0.38), worn asphalt (0.82), matte meadow/rock (0.96)
          vec2 bfMrUv = (vBfWorldPos.xz / bfMapSize) + 0.5;
          vec4 bfMrMask = texture2D(bfSplatMaskSampler, bfMrUv);
          float bfMrRoad = smoothstep(0.28, 0.82, bfMrMask.r);
          float bfMrWet = 1.0 - smoothstep(-0.2, 1.05, vBfWorldPos.y);
          metallicRoughness.g = mix(mix(0.96, 0.82, bfMrRoad), 0.38, bfMrWet);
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

  private readonly gridRes = 176;
  private heightGrid: Float32Array;
  private splatCanvas!: HTMLCanvasElement;

  constructor(private scene: Scene, private assets: AssetManager) {
    this.heightGrid = new Float32Array((this.gridRes + 1) * (this.gridRes + 1));
    this.buildHeightGrid();
    this.createSkyDome();
    this.createTerrainMesh();
    this.createHorizonSkirt();
    this.createRiverWater();
  }

  /** Analytical smooth Caspian Valley river center X as a function of Z */
  public getRiverCenterX(z: number): number {
    return Math.sin(z * 0.014) * 26 - z * 0.22;
  }

  /** Distance from point (x,z) to the nearest paved road segment — EVERY river crossing routes cleanly across Armored Bridge C! */
  public getRoadMask(x: number, z: number): number {
    // Exact West (-26.3, 2.8) and East (34.3, -10.8) bridgeheads matching rotY=+0.22 bridge axis!
    const bwX = -26.3;
    const bwZ = 2.8;
    const beX = 34.3;
    const beZ = -10.8;
    const roadSegments: [number, number, number, number, number][] = [
      // West Bank Highway: US HQ -> A -> SW Approach Junction -> West Bridgehead & A -> B -> West Bridgehead
      [HQ_SPAWNS.US.x, HQ_SPAWNS.US.z, OBJECTIVES[0].x, OBJECTIVES[0].z, 5.4],
      [OBJECTIVES[0].x, OBJECTIVES[0].z, -50, -18, 5.2],
      [-50, -18, bwX, bwZ, 5.2],
      [OBJECTIVES[0].x, OBJECTIVES[0].z, OBJECTIVES[1].x, OBJECTIVES[1].z, 4.6],
      [OBJECTIVES[1].x, OBJECTIVES[1].z, bwX, bwZ, 4.6],
      // Armored Bridge C Crossing (strictly aligned with bridge deck!)
      [bwX, bwZ, beX, beZ, 5.6],
      // East Bank Highway: East Bridgehead -> D -> E -> RU HQ & East Bridgehead -> E
      [beX, beZ, OBJECTIVES[3].x, OBJECTIVES[3].z, 5.2],
      [beX, beZ, OBJECTIVES[4].x, OBJECTIVES[4].z, 4.8],
      [OBJECTIVES[3].x, OBJECTIVES[3].z, OBJECTIVES[4].x, OBJECTIVES[4].z, 5.0],
      [OBJECTIVES[4].x, OBJECTIVES[4].z, HQ_SPAWNS.RU.x, HQ_SPAWNS.RU.z, 5.4],
    ];

    let best = 0;
    for (const [x1, z1, x2, z2, width] of roadSegments) {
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

  /**
   * Caspian Valley elevation heightfield:
   * - Dry valley floor sits cleanly at +4.5m to +12m above y=0 water level
   * - ONLY the winding Caspian River channel carves down to -2.8m beneath the water!
   * - Sharply sculpted ridged-multifractal Caucasus alpine peaks frame the entire perimeter!
   */
  private computeRawHeight(x: number, z: number): number {
    let h =
      6.4 +
      Math.sin(x * 0.017) * Math.cos(z * 0.015) * 4.4 +
      Math.sin(x * 0.041 + z * 0.033) * 1.7 +
      Math.cos(x * 0.082 - z * 0.068) * 0.55;

    h = Math.max(2.6, h);

    // Jagged ridged-multifractal Caucasus mountain rim (sharp rocky alpine crags, never smooth clay domes!)
    const edgeDist = Math.max(Math.abs(x), Math.abs(z));
    if (edgeDist > MAP_HALF - 58) {
      const t = Math.min(1, (edgeDist - (MAP_HALF - 58)) / 58);
      const smoothT = t * t * (3 - 2 * t);
      const r1 = 1 - Math.abs(Math.sin(x * 0.022 + z * 0.016));
      const r2 = 1 - Math.abs(Math.sin(x * 0.049 - z * 0.043 + 1.1));
      const r3 = 1 - Math.abs(Math.sin(x * 0.105 + z * 0.092 + 2.4));
      const crags = Math.pow(r1, 1.6) * 20.0 + Math.pow(r2, 1.8) * 11.0 + r3 * 4.2;
      h += smoothT * 20.0 + smoothT * crags;
    }

    // Objective E: Iconic Comm Tower Ridge overlooking the entire valley (+18.5m!)
    const dE = Math.hypot(x - OBJECTIVES[4].x, z - OBJECTIVES[4].z);
    if (dE < 64) {
      const t = 1 - dE / 64;
      const plateau = t * t * (3 - 2 * t);
      h = h * (1 - plateau * 0.78) + 18.5 * plateau;
    }

    // Objective A: Radar Outpost elevated bluff (+9.2m)
    const dA = Math.hypot(x - OBJECTIVES[0].x, z - OBJECTIVES[0].z);
    if (dA < 42) {
      const t = 1 - dA / 42;
      const p = t * t * (3 - 2 * t);
      h = h * (1 - p * 0.88) + 9.2 * p;
    }

    // Objective B: Ruined Plaza flat village square (+6.4m)
    const dB = Math.hypot(x - OBJECTIVES[1].x, z - OBJECTIVES[1].z);
    if (dB < 46) {
      const t = 1 - dB / 46;
      const p = t * t * (3 - 2 * t);
      h = h * (1 - p * 0.94) + 6.4 * p;
    }

    // Objective D: Airfield 100% flat runway + hangar apron plateau (+5.8m) in exact rotated airfield frame (rotY = 0.28)!
    const dxD = x - (OBJECTIVES[3].x - 2);
    const dzD = z - (OBJECTIVES[3].z - 4);
    const cosD = Math.cos(0.28);
    const sinD = Math.sin(0.28);
    const dlx = dxD * cosD - dzD * sinD;
    const dlz = dxD * sinD + dzD * cosD;
    const dOutX = Math.max(0, Math.abs(dlx) - 32);
    const dOutZ = Math.max(0, Math.abs(dlz) - 48);
    const dAirEdge = Math.hypot(dOutX, dOutZ);
    if (dAirEdge < 26) {
      const t = 1 - dAirEdge / 26;
      const p = t * t * (3 - 2 * t);
      h = h * (1 - p) + 5.8 * p;
    }

    // US & RU Main HQ wide flat staging bases (+6.8m) so all vehicles & compounds sit 100% level!
    for (const hq of [HQ_SPAWNS.US, HQ_SPAWNS.RU]) {
      const dHq = Math.hypot(x - hq.x, z - hq.z);
      if (dHq < 54) {
        const t = dHq < 28 ? 1.0 : 1 - (dHq - 28) / 26;
        const p = t * t * (3 - 2 * t);
        h = h * (1 - p) + 6.8 * p;
      }
    }

    // Carve ONLY the winding Caspian River channel below water level (y = 0.0)!
    const riverX = this.getRiverCenterX(z);
    const dRiver = Math.abs(x - riverX);
    if (dRiver < 22) {
      const t = 1 - dRiver / 22;
      const bank = t * t * (3 - 2 * t);
      h = h * (1 - bank) + -2.8 * bank;
    }

    // Flat-topped graded highway embankments approaching BOTH ends of Armored Bridge C (+3.28m flush across full road + wing-walls!)
    // Bridge root has rotation.y = +0.22 (LH), so world->local uses lx = dx*cos - dz*sin, lz = dx*sin + dz*cos!
    const dxB = x - 4;
    const dzB = z + 4;
    const cosB = Math.cos(0.22);
    const sinB = Math.sin(0.22);
    const blx = dxB * cosB - dzB * sinB;
    const blz = dxB * sinB + dzB * cosB;
    const abx = Math.abs(blx);
    const abz = Math.abs(blz);
    if (abz < 30 && abx > 16 && abx < 64) {
      // Flat 1.0 plateau at 3.28m across full bridge width (|blz| <= 11.5) & abutment throat (24 <= |blx| <= 38)
      // so the 3.46->3.28m bridge approach ramp always sits cleanly flush ABOVE terrain with zero jagged pokethrough!
      const acrossRaw = abz <= 11.5 ? 1.0 : Math.max(0, 1 - (abz - 11.5) / 18.5);
      let alongRaw = 1.0;
      if (abx < 24) alongRaw = (abx - 16) / 8;
      else if (abx > 38) alongRaw = Math.max(0, 1 - (abx - 38) / 24);
      const across = acrossRaw * acrossRaw * (3 - 2 * acrossRaw);
      const along = alongRaw * alongRaw * (3 - 2 * alongRaw);
      const p = across * along;
      if (p > 0) {
        h = h * (1 - p) + 3.28 * p;
      }
    }

    return h;
  }

  private buildHeightGrid(): void {
    const step = MAP_SIZE / this.gridRes;
    for (let iz = 0; iz <= this.gridRes; iz++) {
      const z = -MAP_HALF + iz * step;
      for (let ix = 0; ix <= this.gridRes; ix++) {
        const x = -MAP_HALF + ix * step;
        this.heightGrid[iz * (this.gridRes + 1) + ix] = this.computeRawHeight(x, z);
      }
    }
  }

  public readonly waterLevel = -0.06;

  /** Fast bilinear terrain height query at any world (x, z), accounting for the Armored Bridge deck at C! */
  public getHeightAt(x: number, z: number): number {
    const bridgeH = this.getBridgeDeckHeight(x, z);
    const groundH = this.getGroundHeightOnly(x, z);
    return Math.max(groundH, bridgeH);
  }

  /**
   * Context-aware walkable surface height: entities underneath Bridge C in the riverbed stay under the bridge
   * instead of teleporting +8m onto the bridge deck!
   */
  public getWalkableHeightAt(x: number, currentY: number, z: number): { y: number; onBridge: boolean } {
    const groundH = this.getGroundHeightOnly(x, z);
    const bridgeH = this.getBridgeDeckHeight(x, z);
    if (bridgeH > -500) {
      const dx = x - 4;
      const dz = z + 4;
      const alx = Math.abs(dx * Math.cos(0.22) - dz * Math.sin(0.22));
      // Smoothly join bridge approaches (|lx| >= 27.5) or remain on deck if already near/above deck elevation
      if (alx >= 27.5 || currentY >= bridgeH - 1.75) {
        const y = Math.max(groundH, bridgeH);
        return { y, onBridge: y === bridgeH && bridgeH > groundH + 0.05 };
      }
    }
    return { y: groundH, onBridge: false };
  }

  /** Returns water depth (> 0 if submerged in Caspian River channel below waterLevel, 0 if dry or on bridge). */
  public getWaterDepthAt(x: number, currentY: number, z: number): number {
    const surf = this.getWalkableHeightAt(x, currentY, z);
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

  /** Smooth arched Armored Bridge deck + flush approach aprons spanning cleanly to inner parapet faces (±6.85m) at Objective C */
  public getBridgeDeckHeight(x: number, z: number): number {
    const dx = x - 4;
    const dz = z + 4;
    const angle = 0.22;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    const alx = Math.abs(lx);
    if (Math.abs(lz) <= 6.85) {
      if (alx <= 29.6) {
        const arch = Math.cos((alx / 30) * Math.PI * 0.5);
        return 3.4 + arch * 2.8;
      }
      if (alx <= 36.2) {
        const t = (alx - 29.6) / 6.6;
        return 3.46 * (1 - t) + 3.28 * t;
      }
    }
    return -999;
  }

  public getNormalAtToRef(x: number, z: number, out: Vector3, refY?: number): Vector3 {
    // When standing/driving on Bridge C, evaluate the smooth analytical bridge arch normal along bridge-local lx
    // so sampling near the ±6.85m parapets NEVER falls off into the riverbed (-2.8m) and triggers a fake cliff clamp!
    const onBridge =
      refY !== undefined
        ? this.getWalkableHeightAt(x, refY, z).onBridge
        : this.getBridgeDeckHeight(x, z) > this.getGroundHeightOnly(x, z) + 0.05;
    if (onBridge) {
      const dx = x - 4;
      const dz = z + 4;
      const angle = 0.22;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const lx = dx * cos - dz * sin;
      const alx = Math.abs(lx);
      let dhDlx = 0;
      if (alx <= 29.6) {
        const sign = lx >= 0 ? 1 : -1;
        dhDlx = -sign * 2.8 * (Math.PI / 60) * Math.sin((alx / 30) * Math.PI * 0.5);
      } else if (alx <= 36.2) {
        const sign = lx >= 0 ? 1 : -1;
        dhDlx = -sign * ((3.46 - 3.28) / 6.6);
      }
      // Bridge local normal is (-dh/dlx, 1, 0); transform back to world space by inverse of (dx*cos - dz*sin)
      const nx = -dhDlx * cos;
      const nz = dhDlx * sin;
      return out.set(nx, 1, nz).normalize();
    }

    const eps = 1.2;
    const hL = refY !== undefined ? this.getWalkableHeightAt(x - eps, refY, z).y : this.getHeightAt(x - eps, z);
    const hR = refY !== undefined ? this.getWalkableHeightAt(x + eps, refY, z).y : this.getHeightAt(x + eps, z);
    const hD = refY !== undefined ? this.getWalkableHeightAt(x, refY, z - eps).y : this.getHeightAt(x, z - eps);
    const hU = refY !== undefined ? this.getWalkableHeightAt(x, refY, z + eps).y : this.getHeightAt(x, z + eps);
    return out.set(hL - hR, 2 * eps, hD - hU).normalize();
  }

  public getNormalAt(x: number, z: number): Vector3 {
    return this.getNormalAtToRef(x, z, new Vector3());
  }

  private createTerrainMesh(): void {
    const N = this.gridRes;
    const step = MAP_SIZE / N;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iz = 0; iz <= N; iz++) {
      const z = -MAP_HALF + iz * step;
      for (let ix = 0; ix <= N; ix++) {
        const x = -MAP_HALF + ix * step;
        const y = this.heightGrid[iz * (N + 1) + ix];
        positions.push(x, y, z);
        uvs.push((x + MAP_HALF) * 0.082, (z + MAP_HALF) * 0.082);
      }
    }

    // Left-handed Babylon.js UPWARD-FACING (+Y normal) triangle winding!
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const a = iz * (N + 1) + ix;
        const b = a + 1;
        const c = a + (N + 1);
        const d = c + 1;
        indices.push(a, b, c);
        indices.push(b, d, c);
      }
    }

    const normals: number[] = [];
    VertexData.ComputeNormals(positions, indices, normals);
    if (normals[1] < 0) {
      throw new Error('Terrain winding inverted: normal.y must be positive!');
    }

    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.uvs = uvs;

    const mesh = new Mesh('caspian_terrain', this.scene);
    vd.applyToMesh(mesh, false);
    mesh.receiveShadows = true;
    mesh.isPickable = true;
    mesh.freezeWorldMatrix();

    // Generate 512x512 Tactical Splat Mask Texture (R=Asphalt Roads, G=Riverbank Mud, B=Airfield/Base Concrete)
    const splatTex = new DynamicTexture('terrain_splat_mask', 512, this.scene, false);
    splatTex.wrapU = Texture.CLAMP_ADDRESSMODE;
    splatTex.wrapV = Texture.CLAMP_ADDRESSMODE;
    const ctx = splatTex.getContext() as unknown as CanvasRenderingContext2D;
    this.splatCanvas = ctx.canvas;
    const img = ctx.createImageData(512, 512);
    for (let py = 0; py < 512; py++) {
      const vz = (1 - py / 511 - 0.5) * MAP_SIZE;
      for (let px = 0; px < 512; px++) {
        const vx = (px / 511 - 0.5) * MAP_SIZE;
        const road = this.getRoadMask(vx, vz);
        const dRiver = Math.abs(vx - this.getRiverCenterX(vz));
        const mud = Math.max(0, Math.min(1, 1 - (dRiver - 10) / 14));
        let conc = 0;
        const dD = Math.hypot(vx - OBJECTIVES[3].x, vz - OBJECTIVES[3].z);
        if (dD < 34) conc = Math.max(conc, 1 - Math.max(0, (dD - 24) / 10));
        const dB = Math.hypot(vx - OBJECTIVES[1].x, vz - OBJECTIVES[1].z);
        if (dB < 24) conc = Math.max(conc, (1 - Math.max(0, (dB - 14) / 10)) * 0.65);
        for (const hq of [HQ_SPAWNS.US, HQ_SPAWNS.RU]) {
          const dH = Math.hypot(vx - hq.x, vz - hq.z);
          if (dH < 30) conc = Math.max(conc, (1 - Math.max(0, (dH - 18) / 12)) * 0.8);
        }

        const idx = (py * 512 + px) * 4;
        img.data[idx] = Math.round(road * 255);
        img.data[idx + 1] = Math.round(mud * 255);
        img.data[idx + 2] = Math.round(conc * 255);
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    // MUST pass invertY = true so py=0 (+MAP_HALF) maps to WebGL v=1 (+MAP_HALF) — zero Z-flip!
    splatTex.update(true);

    // Hyperrealistic PBR Terrain Material + Custom Multi-Layer Splat Plugin
    const mat = new PBRMaterial('caspian_terrain_pbr', this.scene);
    mat.albedoTexture = this.assets.textures.grassDiff;
    mat.bumpTexture = this.assets.textures.grassNor;
    mat.bumpTexture.level = 0.86;
    mat.metallic = 0.0;
    mat.roughness = 0.96;
    mat.specularIntensity = 0.12;
    mat.environmentIntensity = 0.56;
    mat.albedoColor = new Color3(0.95, 0.96, 0.90);

    this.splatPlugin = new BattlefieldTerrainPlugin(
      mat,
      this.assets.textures.mudDiff,
      this.assets.textures.asphaltDiff,
      this.assets.textures.cliffDiff,
      splatTex
    );

    mesh.material = mat;
    this.terrainMesh = mesh;
  }

  /**
   * Seamless 1,320m x 1,320m Distant Caucasus Mountain Range Skirt surrounding the 440m playable valley:
   * Guarantees ZERO grey map-edge void from the Deploy Map overhead camera OR Helicopter ceiling (y=105m)!
   * Renders in 1 single draw call with frozen matrix & atmospheric aerial perspective fog!
   */
  private createHorizonSkirt(): void {
    const outerHalf = 660;
    const innerHalf = MAP_HALF - 4; // Slight 4m overlap underneath terrain rim -> zero crack!
    const gridN = 96; // High-res alpine ridge mesh — zero faceted triangle silhouettes!
    const step = (outerHalf * 2) / gridN;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iz = 0; iz <= gridN; iz++) {
      const z = -outerHalf + iz * step;
      for (let ix = 0; ix <= gridN; ix++) {
        const x = -outerHalf + ix * step;
        const maxC = Math.max(Math.abs(x), Math.abs(z));
        let y: number;
        if (maxC <= MAP_HALF) {
          y =
            this.computeRawHeight(
              Math.max(-MAP_HALF, Math.min(MAP_HALF, x)),
              Math.max(-MAP_HALF, Math.min(MAP_HALF, z))
            ) - 0.35;
        } else {
          // Multi-octave organic Caucasus alpine mountain range with smooth glaciated ridges!
          const cx = Math.max(-MAP_HALF, Math.min(MAP_HALF, x));
          const cz = Math.max(-MAP_HALF, Math.min(MAP_HALF, z));
          const edgeH = this.computeRawHeight(cx, cz);
          const outDist = maxC - MAP_HALF;
          const outT = Math.min(1, outDist / 380);
          const smoothOut = outT * outT * (3 - 2 * outT);
          const r1 = 1 - Math.abs(Math.sin(x * 0.0095 + z * 0.0075 + Math.cos(z * 0.006) * 0.7));
          const r2 = 1 - Math.abs(Math.sin(x * 0.021 - z * 0.018 + 1.4));
          const r3 = 1 - Math.abs(Math.sin(x * 0.044 + z * 0.039 + 2.7));
          const valleyDip = Math.sin(x * 0.0065 - z * 0.0085) * 14;
          const alpineHeight = 14 + Math.pow(r1, 1.4) * 42 + Math.pow(r2, 1.7) * 20 + r3 * 6.5 + valleyDip;
          y = edgeH * (1 - smoothOut) + alpineHeight * smoothOut + Math.sin(smoothOut * Math.PI) * 14;
        }
        positions.push(x, y, z);
        uvs.push(x * 0.016, z * 0.016);
      }
    }

    for (let iz = 0; iz < gridN; iz++) {
      for (let ix = 0; ix < gridN; ix++) {
        const midX = -outerHalf + (ix + 0.5) * step;
        const midZ = -outerHalf + (iz + 0.5) * step;
        if (Math.abs(midX) < innerHalf - step && Math.abs(midZ) < innerHalf - step) continue;
        const a = iz * (gridN + 1) + ix;
        const b = a + 1;
        const c = a + (gridN + 1);
        const d = c + 1;
        indices.push(a, b, c);
        indices.push(b, d, c);
      }
    }

    const normals: number[] = [];
    VertexData.ComputeNormals(positions, indices, normals);
    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.uvs = uvs;

    const skirt = new Mesh('caspian_horizon_mountains', this.scene);
    vd.applyToMesh(skirt, false);

    const skirtMat = new PBRMaterial('caspian_horizon_pbr', this.scene);
    skirtMat.albedoTexture = this.assets.textures.cliffDiff;
    skirtMat.bumpTexture = this.assets.textures.cliffNor;
    skirtMat.bumpTexture.level = 0.72;
    skirtMat.albedoColor = new Color3(0.46, 0.48, 0.45);
    skirtMat.metallic = 0.0;
    skirtMat.roughness = 0.96;
    skirtMat.specularIntensity = 0.10;
    skirtMat.environmentIntensity = 0.50;
    skirt.material = skirtMat;
    skirt.receiveShadows = false;
    skirt.isPickable = false;
    skirt.freezeWorldMatrix();
    this.horizonSkirtMesh = skirt;
  }

  /**
   * Physically-inspired Rayleigh + Mie Atmospheric Sky Dome with golden-hour sunlit cumulus clouds,
   * crisp optical solar disk, and authentic cold-sky FLIR thermal override (uThermal).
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
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = m * p * 2.04;
          a *= 0.5;
        }
        return v;
      }

      void main(void) {
        vec3 dir = normalize(vDir);
        float y = clamp(dir.y, 0.0, 1.0);

        // Authentic White-Hot Military FLIR Thermal Sky (cold deep-space atmosphere = dark charcoal!)
        if (uThermal > 0.5) {
          vec3 flirHorizon = vec3(0.11, 0.13, 0.12);
          vec3 flirZenith  = vec3(0.025, 0.032, 0.029);
          vec3 flirSky = mix(flirHorizon, flirZenith, smoothstep(0.0, 0.55, y));
          if (dir.y > 0.02) {
            vec2 cloudUv = dir.xz / (dir.y + 0.15) * 1.35 + vec2(time * 0.007, time * 0.003);
            float c1 = fbm(cloudUv);
            float cloudBand = smoothstep(0.46, 0.82, c1) * smoothstep(0.02, 0.20, dir.y);
            flirSky = mix(flirSky, vec3(0.16, 0.18, 0.17), cloudBand * 0.45);
          }
          gl_FragColor = vec4(flirSky, 1.0);
          return;
        }

        // Iconic Battlefield 3/4 Caspian Border deep cobalt zenith + golden-hour horizon!
        vec3 zenithCol  = vec3(0.04, 0.16, 0.42);
        vec3 midSkyCol  = vec3(0.20, 0.44, 0.72);
        vec3 horizonCol = vec3(0.92, 0.78, 0.60);

        vec3 sky = mix(horizonCol, midSkyCol, smoothstep(0.0, 0.24, y));
        sky = mix(sky, zenithCol, smoothstep(0.20, 0.80, y));

        // Crisp physically-calibrated golden-hour Mie scatter + tight optical solar disc (zero lightbulb orb!)
        float sunDot = max(dot(dir, normalize(sunDir)), 0.0);
        vec3 sunHalo = vec3(1.0, 0.58, 0.24) * pow(sunDot, 5.5) * 0.22;
        vec3 sunGlow = vec3(1.0, 0.74, 0.38) * pow(sunDot, 22.0) * 0.44;
        vec3 sunCore = vec3(1.0, 0.96, 0.88) * smoothstep(0.99982, 0.99995, sunDot) * 2.4;
        sky += sunHalo + sunGlow + sunCore;

        // Multi-octave drifting golden-rimmed cumulus & high cirrus clouds
        if (dir.y > 0.02) {
          vec2 cloudUv = dir.xz / (dir.y + 0.15) * 1.35 + vec2(time * 0.007, time * 0.003);
          float c1 = fbm(cloudUv);
          float c2 = fbm(cloudUv * 2.3 - vec2(time * 0.005, 0.0));
          float cloudDensity = smoothstep(0.44, 0.78, c1 * 0.70 + c2 * 0.34);
          float horizonFade = smoothstep(0.02, 0.18, dir.y);
          vec3 cloudShadow = vec3(0.30, 0.38, 0.52);
          vec3 cloudLit    = vec3(0.98, 0.88, 0.74) + vec3(0.54, 0.30, 0.12) * pow(sunDot, 3.2);
          vec3 cloudCol    = mix(cloudShadow, cloudLit, clamp(0.26 + c2 * 0.74, 0.0, 1.0));
          sky = mix(sky, cloudCol, cloudDensity * horizonFade * 0.82);
        }

        // Seamless horizon haze blending into scene.fogColor (cool-warm aerial perspective!)
        vec3 fogMatch = vec3(0.68, 0.73, 0.77);
        sky = mix(fogMatch, sky, smoothstep(-0.02, 0.11, dir.y));
        gl_FragColor = vec4(sky, 1.0);
      }
    `;

    const sky = MeshBuilder.CreateSphere('bf_sky_dome', { diameter: 1650, segments: 24 }, this.scene);
    const mat = new ShaderMaterial(
      'bf_sky_mat',
      this.scene,
      { vertex: 'bfSky', fragment: 'bfSky' },
      { attributes: ['position'], uniforms: ['worldViewProjection', 'sunDir', 'time', 'uThermal'] }
    );
    mat.backFaceCulling = false;
    mat.setVector3('sunDir', this.sunDirection);
    mat.setFloat('time', 0);
    mat.setFloat('uThermal', 0);
    sky.material = mat;
    sky.infiniteDistance = true;
    sky.isPickable = false;
    sky.applyFog = false;

    this.skyMat = mat;
    this.skyMesh = sky;
  }

  /**
   * Dedicated High-Res Winding River-Channel Ribbon + Crisp Fine-Ripple Caspian Water:
   * - High-density 164x36 river ribbon strictly follows `getRiverCenterX(z)` -> smooth natural shoreline banks!
   * - Fine multi-scale directional ripples, deep Caspian slate-teal water, calm Fresnel reflections,
   *   delicate shallow bank foam, and authentic cold dark FLIR thermal signature (uThermal)!
   */
  private createRiverWater(): void {
    Effect.ShadersStore['bfWaterVertexShader'] = `
      precision highp float;
      attribute vec3 position;
      attribute vec2 uv;
      uniform mat4 worldViewProjection;
      uniform mat4 world;
      uniform float time;
      varying vec3 vWorldPos;
      varying float vWaterDepth;
      void main(void) {
        vec3 p = position;
        vWaterDepth = uv.x;
        // Subtle surface chop damped smoothly to zero at shorelines
        float waveAmp = smoothstep(0.0, 0.65, vWaterDepth) * 0.022;
        p.y += sin(p.x * 0.42 + p.z * 0.34 + time * 2.0) * waveAmp;
        vec4 wp = world * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = worldViewProjection * vec4(p, 1.0);
      }
    `;

    Effect.ShadersStore['bfWaterFragmentShader'] = `
      precision highp float;
      varying vec3 vWorldPos;
      varying float vWaterDepth;
      uniform vec3 cameraPos;
      uniform vec3 sunDir;
      uniform float time;
      uniform float uThermal;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float waterFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = rot * p * 2.08 + vec2(1.7, 3.2);
          a *= 0.5;
        }
        return v;
      }

      void main(void) {
        // Strictly discard dry riverbank/embankment fragments -> ZERO water bleed through hillsides or road toes!
        if (vWaterDepth < 0.055) discard;

        // Dual-band anti-aliased directional flow waves:
        // Macro/medium ripples retain 65-100% normal relief out to 140m (river stays alive in Menu & Heli views!),
        // while high-freq micro-chop attenuates cleanly with distance to eliminate aluminum-foil shimmer!
        vec2 p = vWorldPos.xz;
        float dist = length(cameraPos - vWorldPos);
        float macroFade = 1.0 / (1.0 + dist * 0.0042);
        float microFade = 1.0 / (1.0 + dist * 0.040);

        float w1 = waterFbm(p * vec2(0.50, 0.34) + vec2(time * 0.11, time * 0.56));
        float w2 = waterFbm(p * vec2(1.32, 0.92) - vec2(time * 0.16, -time * 0.68));
        float w3 = vnoise(p * 4.2 + vec2(time * 0.34, time * 1.12));
        float flowStreak = waterFbm(p * vec2(0.55, 0.36) + vec2(0.06 * time, time * 0.72));

        float edgeAlpha = smoothstep(0.06, 0.58, vWaterDepth) * 0.96;

        // Cold thermal FLIR signature for river water (dark cool slate, subtle flow ripple)
        if (uThermal > 0.5) {
          float ripple = ((w1 - 0.5) * 0.022 + (w2 - 0.5) * 0.016) * macroFade;
          vec3 coldWater = vec3(0.028, 0.034, 0.031) + vec3(ripple);
          float fogT = clamp(1.0 - exp(-pow(dist * 0.0022, 2.0)), 0.0, 0.82);
          coldWater = mix(coldWater, vec3(0.09, 0.11, 0.10), fogT);
          gl_FragColor = vec4(coldWater, edgeAlpha);
          return;
        }

        vec3 N = normalize(vec3(
          ((w1 - 0.5) * 0.36 + (w2 - 0.5) * 0.36) * macroFade + (w3 - 0.5) * 0.06 * microFade,
          1.0,
          ((w1 - 0.5) * 0.32 + (w2 - 0.5) * 0.38) * macroFade + (w3 - 0.5) * 0.07 * microFade
        ));
        vec3 V = normalize(cameraPos - vWorldPos);
        vec3 L = normalize(sunDir);

        // Rich deep Caspian emerald-slate absorption + darkened grazing shoreline shadow + attenuated bank Fresnel (ZERO cyan sliver!)
        float ndv = max(dot(N, V), 0.0);
        float shallowFresnelMask = smoothstep(0.06, 0.72, vWaterDepth);
        float fresnel = pow(1.0 - ndv, 3.4) * shallowFresnelMask;
        float bankShadow = smoothstep(0.06, 1.15, vWaterDepth);
        vec3 shallowMudWater = vec3(0.020, 0.028, 0.024);
        vec3 midWater  = vec3(0.016, 0.056, 0.074);
        vec3 deepWater = vec3(0.008, 0.026, 0.044);
        vec3 baseWater = mix(shallowMudWater, mix(midWater, deepWater, smoothstep(0.35, 1.9, vWaterDepth)), bankShadow);
        baseWater *= 0.90 + 0.18 * flowStreak;

        vec3 R = reflect(-V, N);
        float sunRefl = pow(max(dot(R, L), 0.0), 9.0);
        vec3 skyRefl   = mix(vec3(0.09, 0.23, 0.42), vec3(0.34, 0.50, 0.66), smoothstep(0.0, 0.58, R.y));
        vec3 goldenRefl = vec3(0.92, 0.68, 0.36);
        vec3 reflCol   = mix(skyRefl, goldenRefl, clamp(sunRefl * 0.55, 0.0, 0.66));
        vec3 color     = mix(baseWater, reflCol, clamp(fresnel * 0.78 + 0.06 * shallowFresnelMask, 0.0, 0.84));

        // Crisp golden-hour wave-crest specular glints alive across the valley without shimmer aliasing!
        vec3 H = normalize(L + V);
        float ndh = max(dot(N, H), 0.0);
        float specPin   = pow(ndh, 130.0) * 1.15 * macroFade * shallowFresnelMask;
        float specGlint = pow(ndh, 34.0) * 0.22 * (0.45 + 0.55 * macroFade) * shallowFresnelMask;
        color += vec3(1.0, 0.84, 0.54) * (specPin + specGlint);

        // Delicate current foam wisps & soft shoreline mud/foam blend
        float shallowMask = 1.0 - smoothstep(0.06, 0.36, vWaterDepth);
        float shoreFoam = smoothstep(0.46, 0.84, shallowMask * (0.58 + w2 * 0.42 + w3 * 0.16 * microFade)) * 0.22 * smoothstep(0.06, 0.20, vWaterDepth);
        float currentFoam = smoothstep(0.66, 0.86, flowStreak * (0.72 + w2 * 0.48)) * smoothstep(0.32, 0.92, vWaterDepth) * 0.13 * macroFade;
        color = mix(color, vec3(0.62, 0.67, 0.68), clamp(shoreFoam + currentFoam, 0.0, 0.28));

        // Match exact scene exponential aerial perspective fog color (0.68, 0.73, 0.77)!
        float fogFactor = clamp(1.0 - exp(-pow(dist * 0.00215, 2.0)), 0.0, 0.84);
        color = mix(color, vec3(0.68, 0.73, 0.77), fogFactor);

        gl_FragColor = vec4(color, edgeAlpha);
      }
    `;

    // Build high-resolution winding river-channel ribbon mesh centered tightly on getRiverCenterX(z)!
    const lenSegs = 164;
    const widSegs = 36;
    const halfW = 21.0;
    const waterY = -0.06;
    const zMin = -MAP_HALF - 18;
    const zMax = MAP_HALF + 18;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iz = 0; iz <= lenSegs; iz++) {
      const z = zMin + (iz / lenSegs) * (zMax - zMin);
      const cx = this.getRiverCenterX(z);
      for (let ix = 0; ix <= widSegs; ix++) {
        const u = ix / widSegs;
        const x = cx + (u - 0.5) * 2 * halfW;
        const groundY = this.getGroundHeightOnly(x, z);
        // Zero out depth whenever ground is near/above bank lip so no razor-thin blue water sliver leaks beneath roads!
        const depth = groundY < -0.14 ? Math.max(0, waterY - groundY) : 0;
        positions.push(x, waterY, z);
        uvs.push(depth, u);
      }
    }

    for (let iz = 0; iz < lenSegs; iz++) {
      for (let ix = 0; ix < widSegs; ix++) {
        const a = iz * (widSegs + 1) + ix;
        const b = a + 1;
        const c = a + (widSegs + 1);
        const d = c + 1;
        indices.push(a, b, c);
        indices.push(b, d, c);
      }
    }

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

    const water = new Mesh('caspian_river_water', this.scene);
    vd.applyToMesh(water, false);

    const wMat = new ShaderMaterial(
      'bf_water_mat',
      this.scene,
      { vertex: 'bfWater', fragment: 'bfWater' },
      {
        attributes: ['position', 'uv'],
        uniforms: ['worldViewProjection', 'world', 'cameraPos', 'sunDir', 'time', 'uThermal'],
        needAlphaBlending: true,
      }
    );
    wMat.setVector3('sunDir', this.sunDirection);
    wMat.setFloat('time', 0);
    wMat.setFloat('uThermal', 0);
    wMat.backFaceCulling = false;
    water.material = wMat;
    water.isPickable = false;
    water.freezeWorldMatrix();

    this.waterMat = wMat;
    this.waterMesh = water;
  }

  public setThermalMode(active: boolean): void {
    const val = active ? 1.0 : 0.0;
    this.skyMat.setFloat('uThermal', val);
    this.waterMat.setFloat('uThermal', val);
  }

  public addBlastScorch(x: number, z: number, radius: number): void {
    this.splatPlugin.addScorchCrater(x, z, radius);
  }

  public resetCraters(): void {
    this.splatPlugin.resetCraters();
  }

  public update(elapsedSec: number, cameraPos: Vector3): void {
    this.skyMat.setFloat('time', elapsedSec);
    this.waterMat.setFloat('time', elapsedSec);
    this.waterMat.setVector3('cameraPos', cameraPos);
  }

  public getSplatCanvas(): HTMLCanvasElement {
    return this.splatCanvas;
  }
}
