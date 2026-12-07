import {
  AbstractMesh,
  Color3,
  DynamicTexture,
  Material,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  Texture,
  TransformNode,
  Vector3,
  VertexData,
} from '@babylonjs/core';
import { AssetManager } from './AssetManager';
import { Team } from './Config';

export interface NavalBuildResult {
  turretNode: TransformNode | null;
  radarNode: TransformNode | null;
  periscopeNode: TransformNode | null;
  wakeMesh: Mesh;
  allMeshes: AbstractMesh[];
  savedMaterials: Map<AbstractMesh, Material | null>;
  thermalMaterials: Set<PBRMaterial>;
}

interface HullStation {
  z: number;
  halfDeck: number;
  halfChine: number;
  halfKeel: number;
  deckY: number;
  chineY: number;
  keelY: number;
}

/**
 * High-Detail Procedural Military Naval Vessel Builder (3 merged draw calls per craft!):
 * - Continuous multi-station lofted VertexData clipper & teardrop hulls (zero box+wedge seams!)
 * - Angled tumblehome stealth superstructures, SPY-1D octagonal Aegis arrays, angled Harpoon tubes,
 *   VLS cell decks, RHIB rescue boats, painted Helipad H flight decks, and airfoil-contoured submarine sails!
 */
export class NavalMeshBuilder {
  private sharedHullTex: Partial<Record<string, DynamicTexture>> = {};
  private sharedHelipadTex: DynamicTexture | null = null;
  private sharedSubTex: DynamicTexture | null = null;

  constructor(private scene: Scene, private assets: AssetManager) {}

  /** Riveted weathered Naval Haze Gray / Baltic Slate steel hull & superstructure plate texture */
  private getNavalHullTexture(team: Team): DynamicTexture {
    const key = `hull_${team}`;
    if (this.sharedHullTex[key]) return this.sharedHullTex[key]!;
    const tex = new DynamicTexture(`naval_plate_tex_${team}`, 512, this.scene, true);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;

    // Base sunlit military naval steel paint
    ctx.fillStyle = team === 'US' ? '#7a8694' : '#687682';
    ctx.fillRect(0, 0, 512, 512);

    // Subtle welded steel plate grid variation
    let s = team === 'US' ? 7193 : 9341;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let py = 0; py < 512; py += 64) {
      for (let px = 0; px < 512; px += 128) {
        const shade = (rnd() - 0.5) * 16;
        ctx.fillStyle = shade > 0 ? `rgba(220,232,244,${(shade / 255).toFixed(3)})` : `rgba(20,28,36,${(-shade / 255).toFixed(3)})`;
        ctx.fillRect(px, py, 128, 64);
      }
    }
    // Crisp welded plate seams, horizontal strake shading & rivet dots
    for (let y = 0; y < 512; y += 64) {
      // Subtle top bevel sheen & bottom shadow bevel per horizontal armor strake
      ctx.fillStyle = 'rgba(230, 240, 250, 0.12)';
      ctx.fillRect(0, y + 1, 512, 3);
      ctx.fillStyle = 'rgba(14, 20, 28, 0.24)';
      ctx.fillRect(0, y + 61, 512, 3);
    }
    ctx.strokeStyle = 'rgba(22, 30, 38, 0.42)';
    ctx.lineWidth = 1.5;
    for (let y = 0; y <= 512; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(512, y);
      ctx.stroke();
    }
    for (let x = 0; x <= 512; x += 128) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 512);
      ctx.stroke();
      // Subtle twin vertical weld rivets along butt seams
      ctx.fillStyle = 'rgba(28, 36, 44, 0.36)';
      for (let ry = 8; ry < 512; ry += 16) {
        ctx.fillRect(x + 4, ry, 2, 2);
        ctx.fillRect((x + 122) % 512, ry, 2, 2);
      }
    }
    // Recessed military hull access hatches & engine-room intake louvres for authentic mechanical detail
    for (let lx = 26; lx < 512; lx += 128) {
      const ly = ((lx * 3) % 4) * 64 + 18;
      ctx.fillStyle = 'rgba(24, 32, 42, 0.46)';
      ctx.fillRect(lx, ly, 24, 16);
      ctx.strokeStyle = 'rgba(200, 214, 228, 0.28)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly, 24, 16);
      ctx.fillStyle = 'rgba(12, 16, 22, 0.55)';
      for (let slat = 3; slat < 14; slat += 4) {
        ctx.fillRect(lx + 2, ly + slat, 20, 2);
      }
    }
    // Authentic saltwater & rust scupper weathering streaks
    for (let i = 0; i < 52; i++) {
      const rx = rnd() * 512;
      const ry = rnd() * 380;
      const rh = 38 + rnd() * 110;
      const rg = ctx.createLinearGradient(rx, ry, rx, ry + rh);
      rg.addColorStop(0, i % 3 === 0 ? 'rgba(122, 64, 34, 0.30)' : 'rgba(30, 38, 46, 0.24)');
      rg.addColorStop(1, 'rgba(30, 38, 46, 0)');
      ctx.fillStyle = rg;
      ctx.fillRect(rx, ry, 2 + rnd() * 4, rh);
    }
    // Subtle dark oil/salt grit stipple
    for (let i = 0; i < 950; i++) {
      const gx = rnd() * 512;
      const gy = rnd() * 512;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(22,30,38,0.16)' : 'rgba(222,232,240,0.14)';
      ctx.fillRect(gx, gy, 2.5, 2.5);
    }

    tex.update();
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.uScale = 2.0;
    tex.vScale = 2.0;
    this.sharedHullTex[key] = tex;
    return tex;
  }

  /** Crisp non-skid flight deck Helipad 'H' landing circle & safety markings for Destroyer stern */
  private getHelipadDeckTexture(): DynamicTexture {
    if (this.sharedHelipadTex) return this.sharedHelipadTex;
    const tex = new DynamicTexture('naval_helipad_tex', 256, this.scene, true);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.fillStyle = '#333b44';
    ctx.fillRect(0, 0, 256, 256);
    // Subtle non-skid deck grit
    for (let i = 0; i < 600; i++) {
      const x = (i * 73) % 256;
      const y = (i * 139) % 256;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(18,22,26,0.22)' : 'rgba(92,102,114,0.18)';
      ctx.fillRect(x, y, 2, 2);
    }
    // Outer yellow foul-line border
    ctx.strokeStyle = '#e5a920';
    ctx.lineWidth = 5;
    ctx.strokeRect(14, 14, 228, 228);
    // White NATO landing circle
    ctx.strokeStyle = '#e6edf4';
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.arc(128, 128, 82, 0, Math.PI * 2);
    ctx.stroke();
    // Bold white 'H'
    ctx.fillStyle = '#eef4fa';
    ctx.fillRect(86, 76, 16, 104);
    ctx.fillRect(154, 76, 16, 104);
    ctx.fillRect(86, 120, 84, 16);
    // Lineup centerline dashed strip
    ctx.fillStyle = '#e5a920';
    ctx.fillRect(124, 16, 8, 24);
    ctx.fillRect(124, 216, 8, 24);
    tex.update();
    this.sharedHelipadTex = tex;
    return tex;
  }

  /** Anechoic acoustic rubber hull tile texture for Nuclear Attack Submarines */
  private getSubmarineAnechoicTexture(): DynamicTexture {
    if (this.sharedSubTex) return this.sharedSubTex;
    const tex = new DynamicTexture('naval_sub_anechoic_tex', 512, this.scene, true);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.fillStyle = '#2d353d';
    ctx.fillRect(0, 0, 512, 512);
    let s = 31337;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    // Crisp matte anechoic acoustic rubber tile array
    const tw = 32;
    const th = 24;
    for (let y = 0; y < 512; y += th) {
      for (let x = 0; x < 512; x += tw) {
        const delta = Math.round((rnd() - 0.5) * 18);
        const r = 44 + delta;
        const g = 52 + delta;
        const b = 60 + delta;
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(x + 1, y + 1, tw - 2, th - 2);
      }
    }
    // Subtle marine bio-salt streaks along waterline
    for (let i = 0; i < 420; i++) {
      ctx.fillStyle = i % 3 === 0 ? 'rgba(130,152,164,0.10)' : 'rgba(14,18,22,0.18)';
      ctx.fillRect(rnd() * 512, rnd() * 512, 6 + rnd() * 14, 2);
    }
    tex.update();
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.uScale = 3.0;
    tex.vScale = 2.0;
    this.sharedSubTex = tex;
    return tex;
  }

  /** Builds a continuous smooth lofted military ship hull from longitudinal cross-section stations (ZERO box+wedge seams!) */
  private buildLoftedShipHull(name: string, stations: HullStation[]): Mesh {
    // 7 points per closed cross-section ring (clockwise looking forward +Z):
    // 0: deck port, 1: chine port, 2: keel port, 3: keel starboard, 4: chine starboard, 5: deck starboard, 6: deck center
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];

    const ringSize = 6; // 0:deckP, 1:chineP, 2:keelP, 3:keelS, 4:chineS, 5:deckS
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const u = i / Math.max(1, stations.length - 1);
      const pts: [number, number, number][] = [
        [-st.halfDeck, st.deckY, st.z],
        [-st.halfChine, st.chineY, st.z],
        [-st.halfKeel, st.keelY, st.z],
        [st.halfKeel, st.keelY, st.z],
        [st.halfChine, st.chineY, st.z],
        [st.halfDeck, st.deckY, st.z],
      ];
      for (let j = 0; j < ringSize; j++) {
        pos.push(pts[j][0], pts[j][1], pts[j][2]);
        uvs.push(u * 4.0, (j / (ringSize - 1)) * 2.0);
      }
    }

    // Side & bottom lofted quads
    for (let i = 0; i < stations.length - 1; i++) {
      const r0 = i * ringSize;
      const r1 = (i + 1) * ringSize;
      for (let j = 0; j < ringSize - 1; j++) {
        const a = r0 + j;
        const b = r0 + j + 1;
        const c = r1 + j;
        const d = r1 + j + 1;
        idx.push(a, c, b);
        idx.push(b, c, d);
      }
      // Flat top weather deck bridging deckP (0) -> deckS (5)
      const dp0 = r0 + 0;
      const ds0 = r0 + 5;
      const dp1 = r1 + 0;
      const ds1 = r1 + 5;
      idx.push(dp0, ds0, dp1);
      idx.push(ds0, ds1, dp1);
    }

    // Cap stern transom (station 0) and bow stem (last station) cleanly
    const capRing = (baseIdx: number, reverse: boolean) => {
      const tris = [
        [0, 1, 5],
        [1, 4, 5],
        [1, 2, 4],
        [2, 3, 4],
      ];
      for (const [a, b, c] of tris) {
        if (reverse) idx.push(baseIdx + a, baseIdx + c, baseIdx + b);
        else idx.push(baseIdx + a, baseIdx + b, baseIdx + c);
      }
    };
    capRing(0, false);
    capRing((stations.length - 1) * ringSize, true);

    const nrm: number[] = [];
    VertexData.ComputeNormals(pos, idx, nrm);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.normals = nrm;
    vd.uvs = uvs;
    const mesh = new Mesh(name, this.scene);
    vd.applyToMesh(mesh, false);
    return mesh;
  }

  /** Builds a faceted stealth tumblehome trapezoid prism (sloped inward walls -> modern Aegis/stealth military silhouette!) */
  private buildSlopedPrism(
    name: string,
    wBot: number,
    dBot: number,
    wTop: number,
    dTop: number,
    h: number,
    foreRakeOffsetZ = 0
  ): Mesh {
    const hwB = wBot * 0.5;
    const hdB = dBot * 0.5;
    const hwT = wTop * 0.5;
    const hdT = dTop * 0.5;
    const hh = h * 0.5;
    const c: [number, number, number][] = [
      [-hwB, -hh, -hdB], // 0: BL back
      [hwB, -hh, -hdB],  // 1: BR back
      [hwB, -hh, hdB],   // 2: BR front
      [-hwB, -hh, hdB],  // 3: BL front
      [-hwT, hh, -hdT + foreRakeOffsetZ], // 4: TL back
      [hwT, hh, -hdT + foreRakeOffsetZ],  // 5: TR back
      [hwT, hh, hdT + foreRakeOffsetZ],   // 6: TR front
      [-hwT, hh, hdT + foreRakeOffsetZ],  // 7: TL front
    ];
    // Flat-shaded faceted quads for crisp military stealth bevel highlights!
    const faces: [number, number, number, number][] = [
      [3, 2, 6, 7], // front
      [1, 0, 4, 5], // back
      [0, 3, 7, 4], // port
      [2, 1, 5, 6], // starboard
      [4, 7, 6, 5], // roof
      [0, 1, 2, 3], // bottom
    ];
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    for (let f = 0; f < faces.length; f++) {
      const [i0, i1, i2, i3] = faces[f];
      const b = pos.length / 3;
      for (const ci of [i0, i1, i2, i3]) pos.push(c[ci][0], c[ci][1], c[ci][2]);
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
    }
    const nrm: number[] = [];
    VertexData.ComputeNormals(pos, idx, nrm);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.normals = nrm;
    vd.uvs = uvs;
    const m = new Mesh(name, this.scene);
    vd.applyToMesh(m, false);
    return m;
  }

  /** Builds a smooth hydrodynamic teardrop submarine pressure hull via 16-station lofted body of revolution! */
  private buildSubmarineTeardropHull(name: string): Mesh {
    const stations: { z: number; rx: number; ry: number; cy: number }[] = [
      { z: -15.6, rx: 0.28, ry: 0.28, cy: -0.35 },
      { z: -14.4, rx: 0.68, ry: 0.68, cy: -0.35 },
      { z: -12.6, rx: 1.24, ry: 1.22, cy: -0.35 },
      { z: -10.4, rx: 1.66, ry: 1.62, cy: -0.35 },
      { z: -8.0, rx: 1.92, ry: 1.88, cy: -0.35 },
      { z: -4.5, rx: 2.02, ry: 1.96, cy: -0.35 },
      { z: 0.0, rx: 2.04, ry: 1.98, cy: -0.35 },
      { z: 4.5, rx: 2.02, ry: 1.96, cy: -0.35 },
      { z: 7.4, rx: 1.94, ry: 1.88, cy: -0.35 },
      { z: 9.2, rx: 1.72, ry: 1.66, cy: -0.36 },
      { z: 10.6, rx: 1.38, ry: 1.32, cy: -0.38 },
      { z: 11.7, rx: 0.92, ry: 0.88, cy: -0.40 },
      { z: 12.4, rx: 0.42, ry: 0.40, cy: -0.42 },
      { z: 12.75, rx: 0.04, ry: 0.04, cy: -0.42 },
    ];
    const segs = 20;
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const u = i / (stations.length - 1);
      for (let j = 0; j <= segs; j++) {
        const v = j / segs;
        const ang = v * Math.PI * 2;
        pos.push(Math.cos(ang) * st.rx, st.cy + Math.sin(ang) * st.ry, st.z);
        uvs.push(u * 3.5, v * 2.0);
      }
    }
    const stride = segs + 1;
    for (let i = 0; i < stations.length - 1; i++) {
      for (let j = 0; j < segs; j++) {
        const a = i * stride + j;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const nrm: number[] = [];
    VertexData.ComputeNormals(pos, idx, nrm);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.normals = nrm;
    vd.uvs = uvs;
    const m = new Mesh(name, this.scene);
    vd.applyToMesh(m, false);
    return m;
  }

  /** Builds a smooth hydrodynamic airfoil-section Conning Tower (Sail) for submarines (ZERO shoebox!) */
  private buildAirfoilSail(name: string, length: number, maxWidth: number, height: number): Mesh {
    const segs = 20;
    const levels = [
      { y: 0, sx: 1.04, sz: 1.04 },
      { y: height * 0.45, sx: 0.96, sz: 0.97 },
      { y: height, sx: 0.86, sz: 0.90 },
    ];
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    for (let l = 0; l < levels.length; l++) {
      const lv = levels[l];
      const v = l / (levels.length - 1);
      for (let j = 0; j <= segs; j++) {
        const t = (j / segs) * Math.PI * 2;
        // Symmetrical hydrofoil cross-section: rounded bow (+Z), sleek tapered trailing edge (-Z)
        const cz = Math.cos(t); // +1 nose -> -1 tail
        const sz = Math.sin(t);
        const taper = 0.72 + 0.28 * cz; // thicker forward, sleek aft!
        const x = sz * (maxWidth * 0.5) * taper * lv.sx;
        const z = cz * (length * 0.5) * lv.sz;
        pos.push(x, lv.y, z);
        uvs.push(j / segs, v);
      }
    }
    const stride = segs + 1;
    for (let l = 0; l < levels.length - 1; l++) {
      for (let j = 0; j < segs; j++) {
        const a = l * stride + j;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    // Cap roof cleanly
    const topBase = (levels.length - 1) * stride;
    const centerIdx = pos.length / 3;
    pos.push(0, height, 0);
    uvs.push(0.5, 0.5);
    for (let j = 0; j < segs; j++) {
      idx.push(topBase + j, centerIdx, topBase + j + 1);
    }
    const nrm: number[] = [];
    VertexData.ComputeNormals(pos, idx, nrm);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.normals = nrm;
    vd.uvs = uvs;
    const m = new Mesh(name, this.scene);
    vd.applyToMesh(m, false);
    return m;
  }

  public buildNavalVessel(
    id: string,
    type: 'patrol_boat' | 'warship' | 'submarine',
    homeTeam: Team,
    root: TransformNode,
    navalWakeMat: Material
  ): NavalBuildResult {
    const savedMaterials = new Map<AbstractMesh, Material | null>();
    const thermalMaterials = new Set<PBRMaterial>();
    const allMeshes: AbstractMesh[] = [];

    // Primary military naval steel / anechoic rubber hull PBR
    const hullMat = new PBRMaterial(`naval_hull_${id}`, this.scene);
    if (type === 'submarine') {
      hullMat.albedoTexture = this.getSubmarineAnechoicTexture();
      hullMat.bumpTexture = this.assets.textures.armorNor;
      hullMat.bumpTexture.level = 0.45;
      hullMat.albedoColor = homeTeam === 'US' ? new Color3(0.86, 0.90, 0.96) : new Color3(0.92, 0.88, 0.88);
      hullMat.metallic = 0.26;
      hullMat.roughness = 0.62;
    } else {
      hullMat.albedoTexture = this.getNavalHullTexture(homeTeam);
      hullMat.bumpTexture = this.assets.textures.armorNor;
      hullMat.bumpTexture.level = 0.52;
      hullMat.albedoColor = homeTeam === 'US' ? new Color3(1.0, 1.0, 1.0) : new Color3(0.92, 0.96, 1.0);
      hullMat.metallic = 0.24;
      hullMat.roughness = 0.50;
    }
    hullMat.environmentIntensity = 1.0;
    hullMat.backFaceCulling = false;
    thermalMaterials.add(hullMat);

    // Contrasting deck / anti-fouling boot-top / equipment / mast dark steel PBR
    const accentMat = new PBRMaterial(`naval_accent_${id}`, this.scene);
    accentMat.albedoTexture = this.assets.textures.steelDiff;
    accentMat.bumpTexture = this.assets.textures.steelNor;
    accentMat.bumpTexture.level = 0.48;
    accentMat.metallic = 0.30;
    accentMat.roughness = 0.58;
    accentMat.environmentIntensity = 0.92;
    accentMat.backFaceCulling = false;
    accentMat.albedoColor =
      type === 'submarine'
        ? homeTeam === 'US'
          ? new Color3(0.62, 0.68, 0.74)
          : new Color3(0.88, 0.34, 0.26)
        : homeTeam === 'US'
        ? new Color3(0.46, 0.52, 0.58)
        : new Color3(0.88, 0.36, 0.26);
    thermalMaterials.add(accentMat);

    // Reflective armored bridge glass / SPY-1D phased-array panels PBR
    const glassMat = new PBRMaterial(`naval_glass_${id}`, this.scene);
    glassMat.albedoColor = new Color3(0.10, 0.24, 0.34);
    glassMat.emissiveColor = new Color3(0.05, 0.14, 0.18);
    glassMat.metallic = 0.86;
    glassMat.roughness = 0.12;
    glassMat.environmentIntensity = 1.3;
    glassMat.backFaceCulling = false;
    thermalMaterials.add(glassMat);

    const hullParts: Mesh[] = [];
    const accentParts: Mesh[] = [];
    const glassParts: Mesh[] = [];
    let turretNode: TransformNode | null = null;
    let radarNode: TransformNode | null = null;
    let periscopeNode: TransformNode | null = null;
    let wakeMesh: Mesh;

    if (type === 'patrol_boat') {
      // === RCB-90 / RAPTOR FAST ATTACK PATROL CRAFT (13.2m long, 3.6m beam): Lofted V-Planing Stealth Hull ===
      const boatHull = this.buildLoftedShipHull(`${id}_loft_hull`, [
        { z: -6.0, halfDeck: 1.56, halfChine: 1.44, halfKeel: 0.68, deckY: 1.05, chineY: 0.22, keelY: -0.42 },
        { z: -3.2, halfDeck: 1.72, halfChine: 1.58, halfKeel: 0.72, deckY: 1.12, chineY: 0.24, keelY: -0.45 },
        { z: 0.4, halfDeck: 1.76, halfChine: 1.56, halfKeel: 0.62, deckY: 1.18, chineY: 0.28, keelY: -0.45 },
        { z: 3.2, halfDeck: 1.48, halfChine: 1.20, halfKeel: 0.38, deckY: 1.32, chineY: 0.38, keelY: -0.40 },
        { z: 5.2, halfDeck: 0.88, halfChine: 0.62, halfKeel: 0.14, deckY: 1.52, chineY: 0.56, keelY: -0.24 },
        { z: 6.8, halfDeck: 0.12, halfChine: 0.08, halfKeel: 0.04, deckY: 1.72, chineY: 0.78, keelY: -0.05 },
      ]);
      hullParts.push(boatHull);

      // Protective heavy black D-fender gunwale rub-rail collar along port/starboard sheer
      for (const sx of [-1, 1]) {
        const rail = MeshBuilder.CreateBox(`${id}_rub_${sx}`, { width: 0.18, height: 0.24, depth: 5.6 }, this.scene);
        rail.position.set(sx * 1.68, 0.96, -2.5);
        accentParts.push(rail);
        // Side bulwark gunwale shields flanking aft troop/weapon deck
        const bulwark = MeshBuilder.CreateBox(`${id}_bul_${sx}`, { width: 0.14, height: 0.56, depth: 3.8 }, this.scene);
        bulwark.position.set(sx * 1.48, 1.36, -3.9);
        hullParts.push(bulwark);
        // Flush recessed transom waterjet exhaust deflectors (strictly seated inside transom!)
        const jet = MeshBuilder.CreateCylinder(`${id}_wjet_${sx}`, { diameter: 0.38, height: 0.52, tessellation: 10 }, this.scene);
        jet.rotation.x = Math.PI * 0.5;
        jet.position.set(sx * 0.68, 0.28, -5.95);
        accentParts.push(jet);
      }

      // Faceted tumblehome stealth armored wheelhouse cabin (sloped walls & angled nose!)
      const cabin = this.buildSlopedPrism(`${id}_cabin`, 2.68, 4.9, 2.12, 3.85, 1.48, -0.22);
      cabin.position.set(0, 1.84, -0.35);
      hullParts.push(cabin);

      // Sloped forward stealth bridge brow & roof equipment rack
      const brow = this.buildSlopedPrism(`${id}_brow`, 2.08, 3.6, 1.88, 3.1, 0.22, -0.08);
      brow.position.set(0, 2.66, -0.52);
      accentParts.push(brow);

      // Wrap-around raked armored bridge windows (forward + port/starboard)
      const fwdWin = MeshBuilder.CreateBox(`${id}_fwin`, { width: 1.86, height: 0.54, depth: 0.14 }, this.scene);
      fwdWin.position.set(0, 2.08, 1.62);
      fwdWin.rotation.x = -0.38;
      glassParts.push(fwdWin);
      for (const sx of [-1, 1]) {
        const sWin = MeshBuilder.CreateBox(`${id}_swin_${sx}`, { width: 0.10, height: 0.44, depth: 2.3 }, this.scene);
        sWin.position.set(sx * 1.18, 2.06, -0.15);
        sWin.rotation.z = sx * 0.19;
        glassParts.push(sWin);
      }

      // Aft sloped tactical mast arch, X-band spinning scanner bar & satcom radome
      for (const sx of [-0.72, 0.72]) {
        const strut = MeshBuilder.CreateBox(`${id}_mstrut_${sx}`, { width: 0.14, height: 1.18, depth: 0.22 }, this.scene);
        strut.position.set(sx, 3.15, -1.75);
        strut.rotation.x = -0.26;
        strut.rotation.z = -sx * 0.16;
        accentParts.push(strut);
      }
      const crossBar = MeshBuilder.CreateBox(`${id}_mcross`, { width: 1.65, height: 0.16, depth: 0.34 }, this.scene);
      crossBar.position.set(0, 3.62, -1.92);
      accentParts.push(crossBar);
      const radome = MeshBuilder.CreateSphere(`${id}_radome`, { diameterX: 0.56, diameterY: 0.42, diameterZ: 0.56, segments: 10 }, this.scene);
      radome.position.set(0, 3.88, -1.92);
      hullParts.push(radome);
      const whip = MeshBuilder.CreateCylinder(`${id}_whip`, { diameter: 0.04, height: 1.6, tessellation: 6 }, this.scene);
      whip.position.set(0.68, 4.35, -1.92);
      accentParts.push(whip);

      // Rotating Faceted Stealth Bow Mk-38 25mm Autocannon Turret!
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 1.32, 3.15);
      turretNode.parent = root;
      const tPed = MeshBuilder.CreateCylinder(`${id}_tped`, { diameterTop: 0.86, diameterBottom: 1.04, height: 0.28, tessellation: 10 }, this.scene);
      tPed.position.set(0, 0.14, 0);
      const tHood = this.buildSlopedPrism(`${id}_thood`, 1.08, 1.38, 0.74, 0.92, 0.56, -0.06);
      tHood.position.set(0, 0.52, -0.05);
      const tGun = MeshBuilder.CreateCylinder(`${id}_tgun`, { diameterTop: 0.09, diameterBottom: 0.16, height: 2.35, tessellation: 8 }, this.scene);
      tGun.rotation.x = Math.PI * 0.5;
      tGun.position.set(0, 0.56, 1.32);
      const tMerged = Mesh.MergeMeshes([tPed, tHood, tGun], true, true, undefined, false, false)!;
      tMerged.name = `${id}_turret_merged`;
      tMerged.material = accentMat;
      tMerged.parent = turretNode;
      tMerged.receiveShadows = true;
      savedMaterials.set(tMerged, accentMat);
      allMeshes.push(tMerged);

      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 5.8, height: 15.0 }, this.scene);
      wakeMesh.position.set(0, 0.11, -12.6);
      wakeMesh.material = navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allMeshes.push(wakeMesh);
    } else if (type === 'warship') {
      // === ARLEIGH BURKE DDG / STEREGUSHCHIY GUIDED-MISSILE DESTROYER (31.0m long, 6.6m beam, 8.4m mast) ===
      // 1. Continuous 10-station flared destroyer clipper hull (raked bulbous bow -> tumblehome waist -> stepped helipad stern!)
      const shipHull = this.buildLoftedShipHull(`${id}_loft_dhull`, [
        { z: -14.8, halfDeck: 2.65, halfChine: 2.48, halfKeel: 1.45, deckY: 2.25, chineY: 0.55, keelY: -1.10 },
        { z: -10.5, halfDeck: 3.12, halfChine: 2.95, halfKeel: 1.72, deckY: 2.35, chineY: 0.52, keelY: -1.25 },
        { z: -5.0, halfDeck: 3.30, halfChine: 3.15, halfKeel: 1.85, deckY: 2.52, chineY: 0.48, keelY: -1.30 },
        { z: 1.5, halfDeck: 3.28, halfChine: 3.05, halfKeel: 1.70, deckY: 2.65, chineY: 0.52, keelY: -1.30 },
        { z: 6.5, halfDeck: 2.86, halfChine: 2.42, halfKeel: 1.15, deckY: 2.88, chineY: 0.65, keelY: -1.22 },
        { z: 10.5, halfDeck: 2.02, halfChine: 1.44, halfKeel: 0.56, deckY: 3.18, chineY: 0.85, keelY: -1.05 },
        { z: 13.8, halfDeck: 0.96, halfChine: 0.58, halfKeel: 0.18, deckY: 3.48, chineY: 1.12, keelY: -0.75 },
        { z: 16.2, halfDeck: 0.14, halfChine: 0.08, halfKeel: 0.04, deckY: 3.76, chineY: 1.45, keelY: -0.35 },
      ]);
      hullParts.push(shipHull);

      // Raised forward bow breakwater wave shield & foredeck anchor hawse fittings
      const breakwater = this.buildSlopedPrism(`${id}_breakw`, 2.95, 0.62, 2.55, 0.24, 0.68, -0.15);
      breakwater.position.set(0, 3.30, 11.1);
      accentParts.push(breakwater);

      // Forward Mk-41 32-Cell VLS Missile Deck Module
      const vlsPad = this.buildSlopedPrism(`${id}_vls`, 3.4, 3.5, 3.2, 3.3, 0.42);
      vlsPad.position.set(0, 2.96, 6.2);
      accentParts.push(vlsPad);

      // 2. Multi-Tier Angled Tumblehome Aegis Stealth Superstructure (ZERO vertical cubes!)
      const mainDeckhouse = this.buildSlopedPrism(`${id}_deckh1`, 5.35, 13.6, 4.55, 12.2, 2.15, -0.25);
      mainDeckhouse.position.set(0, 3.55, -1.6);
      hullParts.push(mainDeckhouse);

      // Forward Octagonal-Faceted Aegis Bridge Tower
      const bridgeTower = this.buildSlopedPrism(`${id}_bridge`, 4.45, 5.8, 3.55, 4.5, 2.05, -0.32);
      bridgeTower.position.set(0, 5.52, 1.35);
      hullParts.push(bridgeTower);

      // Cantilevered Port & Starboard Navigation Bridge Wings + Tinted Wrap-Around Bridge Windows
      const bridgeWings = this.buildSlopedPrism(`${id}_bwings`, 5.45, 1.65, 5.2, 1.45, 0.65);
      bridgeWings.position.set(0, 5.82, 2.55);
      hullParts.push(bridgeWings);

      const bridgeWin = MeshBuilder.CreateBox(`${id}_bwin`, { width: 3.45, height: 0.56, depth: 0.16 }, this.scene);
      bridgeWin.position.set(0, 5.95, 3.62);
      bridgeWin.rotation.x = -0.22;
      glassParts.push(bridgeWin);

      // Four signature angled AN/SPY-1D Octagonal Phased-Array Radar Faces mounted on bridge bulkheads!
      const spyOffsets: [number, number, number, number][] = [
        [-1.42, 5.05, 3.72, -0.45],
        [1.42, 5.05, 3.72, 0.45],
        [-2.08, 4.75, -0.8, -1.57],
        [2.08, 4.75, -0.8, 1.57],
      ];
      for (let si = 0; si < spyOffsets.length; si++) {
        const [sx, sy, sz, ry] = spyOffsets[si];
        const spy = MeshBuilder.CreateCylinder(`${id}_spy_${si}`, { diameter: 1.25, height: 0.16, tessellation: 8 }, this.scene);
        spy.rotation.set(Math.PI * 0.5 - 0.18, ry, 0);
        spy.position.set(sx, sy, sz);
        glassParts.push(spy);
      }

      // Twin Raked Stealth Exhaust Funnels with dark heat vents
      for (const fz of [-1.8, -5.2]) {
        const funnel = this.buildSlopedPrism(`${id}_fun_${fz}`, 2.95, 2.4, 2.15, 1.75, 1.75, -0.24);
        funnel.position.set(0, 5.38, fz);
        hullParts.push(funnel);
        const cap = this.buildSlopedPrism(`${id}_fcap_${fz}`, 2.12, 1.72, 1.85, 1.45, 0.34, -0.06);
        cap.position.set(0, 6.36, fz - 0.24);
        accentParts.push(cap);
      }

      // Midships Quad Harpoon / Uran Angled Anti-Ship Missile Canister Launchers (2 banks × 3 tubes!)
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const tube = MeshBuilder.CreateCylinder(`${id}_hpn_${side}_${k}`, { diameter: 0.26, height: 2.15, tessellation: 8 }, this.scene);
          tube.position.set(side * 1.95, 4.72, -3.2 - k * 0.38);
          tube.rotation.set(0, 0, -side * 0.85);
          accentParts.push(tube);
        }
        // Port & Starboard RHIB Inflatable Rescue Boats stowed along superstructure waist
        const rhib = MeshBuilder.CreateCylinder(`${id}_rhib_${side}`, { diameter: 0.72, height: 2.8, tessellation: 8 }, this.scene);
        rhib.rotation.x = Math.PI * 0.5;
        rhib.scaling.set(1.0, 0.65, 1.0);
        rhib.position.set(side * 2.55, 3.15, -4.6);
        accentParts.push(rhib);
      }

      // Forward Phalanx / AK-630 CIWS Sensor Dome & Aft Helicopter Hangar Door
      const ciwsBase = MeshBuilder.CreateCylinder(`${id}_ciws_b`, { diameter: 0.96, height: 0.65, tessellation: 10 }, this.scene);
      ciwsBase.position.set(0, 4.92, 4.45);
      accentParts.push(ciwsBase);
      const ciwsDome = MeshBuilder.CreateSphere(`${id}_ciws_d`, { diameterX: 0.86, diameterY: 1.05, diameterZ: 0.86, segments: 10 }, this.scene);
      ciwsDome.position.set(0, 5.42, 4.45);
      hullParts.push(ciwsDome);

      const hangarDoor = MeshBuilder.CreateBox(`${id}_hdoor`, { width: 3.1, height: 1.75, depth: 0.16 }, this.scene);
      hangarDoor.position.set(0, 3.45, -8.35);
      glassParts.push(hangarDoor);

      // 3. Crisp Painted Helipad 'H' Stern Flight Deck (dedicated textured plate, zero extra clutter!)
      const hpadMat = new PBRMaterial(`naval_hpad_mat_${id}`, this.scene);
      hpadMat.albedoTexture = this.getHelipadDeckTexture();
      hpadMat.metallic = 0.08;
      hpadMat.roughness = 0.86;
      hpadMat.backFaceCulling = false;
      thermalMaterials.add(hpadMat);

      const hpadMesh = MeshBuilder.CreateGround(`${id}_hpad_deck`, { width: 4.9, height: 5.5 }, this.scene);
      hpadMesh.position.set(0, 2.38, -11.5);
      hpadMesh.material = hpadMat;
      hpadMesh.parent = root;
      hpadMesh.receiveShadows = true;
      savedMaterials.set(hpadMesh, hpadMat);
      allMeshes.push(hpadMesh);

      // 4. Raked Lattice Mainmast + Yardarm + Spinning S-Band Air-Search Radar Array (max height 8.4m -> clears +11.2m bridges!)
      const mastBase = this.buildSlopedPrism(`${id}_mbase`, 1.25, 1.35, 0.58, 0.68, 1.55, -0.22);
      mastBase.position.set(0, 7.02, 0.72);
      hullParts.push(mastBase);
      const yardarm = MeshBuilder.CreateBox(`${id}_yard`, { width: 3.2, height: 0.14, depth: 0.18 }, this.scene);
      yardarm.position.set(0, 7.42, 0.62);
      accentParts.push(yardarm);

      radarNode = new TransformNode(`${id}_radar_mast`, this.scene);
      radarNode.position.set(0, 7.75, 0.52);
      radarNode.parent = root;
      const rPost = MeshBuilder.CreateCylinder(`${id}_rpost`, { diameter: 0.24, height: 0.52, tessellation: 8 }, this.scene);
      rPost.position.set(0, 0.24, 0);
      const rBar = MeshBuilder.CreateBox(`${id}_rbar`, { width: 3.15, height: 0.30, depth: 0.34 }, this.scene);
      rBar.position.set(0, 0.56, 0);
      const rMerged = Mesh.MergeMeshes([rPost, rBar], true, true, undefined, false, false)!;
      rMerged.name = `${id}_radar_merged`;
      rMerged.material = accentMat;
      rMerged.parent = radarNode;
      savedMaterials.set(rMerged, accentMat);
      allMeshes.push(rMerged);

      // 5. Rotating Stealth-Faceted Bow Mk-45 127mm / A-190 100mm Naval Deck Gun Turret!
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 3.05, 9.65);
      turretNode.parent = root;
      const gHouse = this.buildSlopedPrism(`${id}_ghouse`, 2.25, 2.85, 1.48, 1.95, 1.38, -0.18);
      gHouse.position.set(0, 0.68, -0.1);
      const gMantlet = MeshBuilder.CreateBox(`${id}_gmant`, { width: 0.72, height: 0.56, depth: 0.68 }, this.scene);
      gMantlet.position.set(0, 0.86, 1.25);
      const gBarrel = MeshBuilder.CreateCylinder(`${id}_gbarrel`, { diameterTop: 0.16, diameterBottom: 0.28, height: 5.4, tessellation: 10 }, this.scene);
      gBarrel.rotation.x = Math.PI * 0.5 - 0.08;
      gBarrel.position.set(0, 1.05, 3.55);
      const gMerged = Mesh.MergeMeshes([gHouse, gMantlet, gBarrel], true, true, undefined, false, false)!;
      gMerged.name = `${id}_gun_merged`;
      gMerged.material = hullMat;
      gMerged.parent = turretNode;
      gMerged.receiveShadows = true;
      savedMaterials.set(gMerged, hullMat);
      allMeshes.push(gMerged);

      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 10.8, height: 24.0 }, this.scene);
      wakeMesh.position.set(0, 0.11, -24.5);
      wakeMesh.material = navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allMeshes.push(wakeMesh);
    } else {
      // === VIRGINIA-CLASS / YASEN-CLASS NUCLEAR ATTACK SUBMARINE (28.3m long, 4.1m beam): Smooth Lofted Teardrop Hull ===
      const tearHull = this.buildSubmarineTeardropHull(`${id}_tear_hull`);
      hullParts.push(tearHull);

      // Upper streamlined turtleback casing deck with flush VLS missile hatch discs & red rescue trunk ring
      const casing = this.buildSlopedPrism(`${id}_casing`, 2.38, 16.8, 1.82, 15.2, 0.58, 0.3);
      casing.position.set(0, 1.46, -0.4);
      hullParts.push(casing);

      // Flush VLS vertical launch tube hatches on forward casing deck
      for (let hi = 0; hi < 4; hi++) {
        const hatch = MeshBuilder.CreateCylinder(`${id}_vls_h_${hi}`, { diameter: 0.72, height: 0.10, tessellation: 10 }, this.scene);
        hatch.position.set((hi % 2 === 0 ? -0.44 : 0.44), 1.78, 7.6 - Math.floor(hi / 2) * 1.15);
        accentParts.push(hatch);
      }

      // Smooth Hydrodynamic Airfoil-Section Conning Tower (Sail) — ZERO shoebox!
      const sail = this.buildAirfoilSail(`${id}_airfoil_sail`, 5.8, 1.82, 3.35);
      sail.position.set(0, 1.48, 2.8);
      hullParts.push(sail);

      // Forward recessed navigation bridge visor slit atop sail + fairwater hydroplanes
      const sailBridge = MeshBuilder.CreateBox(`${id}_sbridge`, { width: 1.02, height: 0.34, depth: 0.52 }, this.scene);
      sailBridge.position.set(0, 4.28, 5.12);
      glassParts.push(sailBridge);

      const sailPlanes = this.buildSlopedPrism(`${id}_splanes`, 5.1, 1.35, 4.6, 0.95, 0.16, -0.12);
      sailPlanes.position.set(0, 3.35, 3.45);
      accentParts.push(sailPlanes);

      // Retracted forward bow hydroplanes + swept cruciform stern rudder & diving planes
      const sternH = this.buildSlopedPrism(`${id}_sth`, 4.6, 1.85, 3.9, 1.35, 0.18, -0.18);
      sternH.position.set(0, -0.35, -13.4);
      accentParts.push(sternH);
      const sternV = this.buildSlopedPrism(`${id}_stv`, 0.22, 2.15, 0.18, 1.45, 4.1, -0.24);
      sternV.position.set(0, -0.15, -13.4);
      accentParts.push(sternV);

      // Shrouded Pump-Jet Propulsor Ring & Tapered Cone Hub (oriented vertically concentric around stern drive shaft!)
      const propShroud = MeshBuilder.CreateTorus(`${id}_pshroud`, { diameter: 1.48, thickness: 0.22, tessellation: 16 }, this.scene);
      propShroud.rotation.x = Math.PI * 0.5;
      propShroud.position.set(0, -0.35, -15.4);
      accentParts.push(propShroud);

      // Retractable Multi-Mast Photonic Periscope & Communications Mast atop Airfoil Sail!
      periscopeNode = new TransformNode(`${id}_periscope`, this.scene);
      periscopeNode.position.set(0, 4.72, 3.6);
      periscopeNode.parent = root;
      const pTube = MeshBuilder.CreateCylinder(`${id}_ptube`, { diameter: 0.22, height: 2.45, tessellation: 10 }, this.scene);
      pTube.position.set(0, 1.18, 0);
      const pHead = this.buildSlopedPrism(`${id}_phead`, 0.40, 0.64, 0.32, 0.52, 0.34, 0.04);
      pHead.position.set(0, 2.38, 0.12);
      const pSnorkel = MeshBuilder.CreateCylinder(`${id}_psnork`, { diameter: 0.14, height: 1.9, tessellation: 8 }, this.scene);
      pSnorkel.position.set(0, 0.92, -0.85);
      const pMerged = Mesh.MergeMeshes([pTube, pHead, pSnorkel], true, true, undefined, false, false)!;
      pMerged.name = `${id}_periscope_merged`;
      pMerged.material = accentMat;
      pMerged.parent = periscopeNode;
      savedMaterials.set(pMerged, accentMat);
      allMeshes.push(pMerged);

      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 6.4, height: 18.0 }, this.scene);
      wakeMesh.position.set(0, 0.10, -21.0);
      wakeMesh.material = navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allMeshes.push(wakeMesh);
    }

    const finishGroup = (parts: Mesh[], mName: string, mat: PBRMaterial) => {
      if (parts.length === 0) return;
      const merged = parts.length === 1 ? parts[0] : Mesh.MergeMeshes(parts, true, true, undefined, false, false);
      if (!merged) return;
      merged.name = mName;
      merged.material = mat;
      merged.parent = root;
      merged.receiveShadows = true;
      merged.isPickable = true;
      savedMaterials.set(merged, mat);
      allMeshes.push(merged);
    };
    finishGroup(hullParts, `${id}_hull_merged`, hullMat);
    finishGroup(accentParts, `${id}_accent_merged`, accentMat);
    finishGroup(glassParts, `${id}_glass_merged`, glassMat);

    return {
      turretNode,
      radarNode,
      periscopeNode,
      wakeMesh,
      allMeshes,
      savedMaterials,
      thermalMaterials,
    };
  }
}
