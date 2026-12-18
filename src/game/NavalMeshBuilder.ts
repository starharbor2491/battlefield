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
  getCanvas2DContext,
} from './babylon';
import { AssetManager, VERIFIED_MODEL_ROTY } from './AssetManager';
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
 * AAA Military Naval Vessel Builder (Arleigh Burke DDG-51 / Steregushchiy 531 / RCB-90 / Raptor / Virginia & Yasen SSN):
 * - Split multi-material lofted clipper hulls: sharp raked stem + bulbous bow, oxide-red anti-fouling lower hull
 *   with black boot-top stripe, weathered Haze Gray / Baltic Slate freeboard & dark non-skid weather decks!
 * - Recessed dark smoked armored bridge glass with 3D vertical mullions & clearcoat sheen (zero neon cyan!)
 * - Cleanly offset matte-composite AN/SPY-1D Aegis arrays with beveled bezels, 32-cell Mk-41 VLS hatch deck,
 *   detailed Phalanx CIWS, lattice mast cross-bracing, deck stanchions, bow anchor, life-rafts, stenciled hull numbers!
 * - Wet clearcoat hydrodynamic submarines with sculpted airfoil sail root fillet, dark bridge slot & pump-jet blades!
 */
export class NavalMeshBuilder {
  private sharedHullTex: Partial<Record<string, DynamicTexture>> = {};
  private sharedDeckTex: DynamicTexture | null = null;
  private sharedLowerTex: DynamicTexture | null = null;
  private sharedVlsTex: DynamicTexture | null = null;
  private sharedHelipadTex: DynamicTexture | null = null;
  private sharedSubTex: DynamicTexture | null = null;
  private sharedPennantTex: Partial<Record<string, DynamicTexture>> = {};

  constructor(private scene: Scene, private assets: AssetManager) {}

  /** Weathered military Haze Gray (US) / Baltic Slate (RU) naval steel freeboard texture (subtle strakes, salt streaks, zero graph paper!) */
  private getNavalHullTexture(team: Team): DynamicTexture {
    const key = `hull_${team}`;
    if (this.sharedHullTex[key]) return this.sharedHullTex[key]!;
    const tex = new DynamicTexture(`naval_plate_tex_${team}`, 512, this.scene, true);
    const ctx = getCanvas2DContext(tex);

    // Authentic sunlit military naval paint (slightly cooler deeper slate for RU Steregushchiy)
    ctx.fillStyle = team === 'US' ? '#7b8792' : '#5e6b78';
    ctx.fillRect(0, 0, 512, 512);

    let s = team === 'US' ? 7193 : 9341;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    // Organic large-scale paint tonal blotches (sun bleaching & sea-spray patina)
    for (let i = 0; i < 65; i++) {
      const gx = rnd() * 512;
      const gy = rnd() * 512;
      const r = 30 + rnd() * 75;
      const gr = ctx.createRadialGradient(gx, gy, 2, gx, gy, r);
      const light = i % 2 === 0;
      gr.addColorStop(0, light ? 'rgba(218,228,238,0.06)' : 'rgba(26,34,42,0.08)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gr;
      ctx.fillRect(gx - r, gy - r, r * 2, r * 2);
    }

    // Subtle horizontal welded armor strakes (no heavy graph-paper gridlines!)
    for (let y = 0; y < 512; y += 85) {
      const delta = (rnd() - 0.5) * 10;
      ctx.fillStyle = delta > 0 ? `rgba(225,235,244,${(delta / 255).toFixed(3)})` : `rgba(18,24,32,${(-delta / 255).toFixed(3)})`;
      ctx.fillRect(0, y, 512, 85);
      ctx.fillStyle = 'rgba(22, 30, 38, 0.16)';
      ctx.fillRect(0, y, 512, 1.5);
      ctx.fillStyle = 'rgba(228, 238, 248, 0.08)';
      ctx.fillRect(0, y + 2, 512, 1.5);
    }

    // Subtle staggered vertical panel weld joints & scupper drainage streaks
    for (let i = 0; i < 44; i++) {
      const rx = rnd() * 512;
      const ry = rnd() * 340;
      const rh = 45 + rnd() * 140;
      const isRust = i % 3 === 0;
      const rg = ctx.createLinearGradient(rx, ry, rx, ry + rh);
      rg.addColorStop(0, isRust ? 'rgba(118, 60, 30, 0.28)' : 'rgba(24, 32, 40, 0.20)');
      rg.addColorStop(0.55, isRust ? 'rgba(104, 54, 28, 0.10)' : 'rgba(24, 32, 40, 0.07)');
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(rx, ry, 2 + rnd() * 4.5, rh);
    }

    // Fine saltwater spray chalking along lower hull band
    const saltG = ctx.createLinearGradient(0, 410, 0, 512);
    saltG.addColorStop(0, 'rgba(226, 236, 244, 0)');
    saltG.addColorStop(1, 'rgba(226, 236, 244, 0.14)');
    ctx.fillStyle = saltG;
    ctx.fillRect(0, 410, 512, 102);

    // Subtle recessed access louvers / watertight scuttle hatches
    for (let lx = 40; lx < 512; lx += 170) {
      const ly = ((lx * 5) % 3) * 110 + 42;
      ctx.fillStyle = 'rgba(20, 26, 34, 0.34)';
      ctx.fillRect(lx, ly, 18, 12);
      ctx.strokeStyle = 'rgba(204, 216, 228, 0.22)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly, 18, 12);
    }

    // Fine metallic paint micro-grain
    for (let i = 0; i < 700; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(18,24,30,0.09)' : 'rgba(232,240,248,0.08)';
      ctx.fillRect(rnd() * 512, rnd() * 512, 2, 2);
    }

    tex.update();
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.uScale = 1.6;
    tex.vScale = 1.2;
    this.sharedHullTex[key] = tex;
    return tex;
  }

  /** Charcoal-slate non-skid military weather deck texture with crisp painted yellow/white walkway safety lines */
  private getNonSkidDeckTexture(): DynamicTexture {
    if (this.sharedDeckTex) return this.sharedDeckTex;
    const tex = new DynamicTexture('naval_nonskid_deck_tex', 256, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = '#313840';
    ctx.fillRect(0, 0, 256, 256);

    let s = 48271;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    // Textured non-skid epoxy deck grit & worn foot-traffic sheen variation
    for (let i = 0; i < 1600; i++) {
      const v = 34 + Math.floor(rnd() * 32);
      ctx.fillStyle = `rgb(${v},${v + 5},${v + 10})`;
      ctx.fillRect(rnd() * 256, rnd() * 256, 2 + rnd() * 3, 2 + rnd() * 3);
    }
    // Welded deck plate seams
    ctx.strokeStyle = 'rgba(16, 20, 26, 0.35)';
    ctx.lineWidth = 1.2;
    for (let g = 0; g < 256; g += 64) {
      ctx.beginPath(); ctx.moveTo(0, g); ctx.lineTo(256, g); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(g, 0); ctx.lineTo(g, 256); ctx.stroke();
    }
    // Crisp weathered yellow edge safety line along port & starboard deck margins
    ctx.fillStyle = 'rgba(222, 168, 42, 0.72)';
    ctx.fillRect(10, 0, 4, 256);
    ctx.fillRect(242, 0, 4, 256);
    // Subtle white tie-down pad-eye markings
    ctx.fillStyle = 'rgba(218, 226, 234, 0.36)';
    for (let y = 24; y < 256; y += 64) {
      ctx.fillRect(36, y, 5, 5);
      ctx.fillRect(215, y, 5, 5);
    }

    tex.update();
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.uScale = 1.0;
    tex.vScale = 2.5;
    this.sharedDeckTex = tex;
    return tex;
  }

  /** Classic Oxide-Red Anti-Fouling lower hull with crisp satin-black waterline boot-top stripe */
  private getAntiFoulingLowerTexture(): DynamicTexture {
    if (this.sharedLowerTex) return this.sharedLowerTex;
    const tex = new DynamicTexture('naval_antifoul_tex', 256, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    // Upper 34% = black waterline boot-top band, lower 66% = weathered red-oxide anti-fouling paint
    ctx.fillStyle = '#1b2026';
    ctx.fillRect(0, 0, 256, 86);
    ctx.fillStyle = '#6e2822';
    ctx.fillRect(0, 86, 256, 170);
    // Subtle white draft separation pin-stripe between black boot-top & oxide red
    ctx.fillStyle = 'rgba(220, 228, 236, 0.35)';
    ctx.fillRect(0, 84, 256, 3);
    // Saltwater mineral waterline grime
    let s = 12917;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 420; i++) {
      const y = rnd() * 256;
      ctx.fillStyle = y < 95 ? 'rgba(180,196,204,0.10)' : 'rgba(32,12,10,0.18)';
      ctx.fillRect(rnd() * 256, y, 4 + rnd() * 14, 2);
    }
    tex.update();
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.sharedLowerTex = tex;
    return tex;
  }

  /** Detailed 32-Cell Mk-41 Vertical Launch System (VLS) missile hatch relief texture */
  private getVlsHatchTexture(): DynamicTexture {
    if (this.sharedVlsTex) return this.sharedVlsTex;
    const tex = new DynamicTexture('naval_vls_cells_tex', 256, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = '#38404a';
    ctx.fillRect(0, 0, 256, 256);
    // Outer yellow blast-hazard border
    ctx.strokeStyle = 'rgba(228, 172, 36, 0.78)';
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 6, 244, 244);
    // 4 cols × 8 rows = 32 armored VLS missile hatches + central exhaust plenum
    const cols = 4;
    const rows = 8;
    const padX = 16;
    const padY = 14;
    const cw = (256 - padX * 2) / cols;
    const ch = (256 - padY * 2) / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = padX + c * cw + 3;
        const y = padY + r * ch + 2;
        const w = cw - 6;
        const h = ch - 4;
        ctx.fillStyle = '#4e5864';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#181e24';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);
        // Subtle inner blast-hinge bevel
        ctx.fillStyle = 'rgba(216, 228, 240, 0.20)';
        ctx.fillRect(x + 2, y + 2, w - 4, 2);
        ctx.fillStyle = 'rgba(18, 22, 28, 0.45)';
        ctx.fillRect(x + w * 0.42, y + h * 0.35, w * 0.16, h * 0.30);
      }
    }
    tex.update();
    this.sharedVlsTex = tex;
    return tex;
  }

  /** Crisp naval stenciled bow hull pennant number decal (`51` US DDG / `531` RU Steregushchiy / `90` RCB-90) */
  private getHullPennantTexture(label: string, team: Team): DynamicTexture {
    const key = `${team}_${label}`;
    if (this.sharedPennantTex[key]) return this.sharedPennantTex[key]!;
    const tex = new DynamicTexture(`naval_pennant_${key}`, { width: 256, height: 128 }, this.scene, true);
    tex.hasAlpha = true;
    const ctx = getCanvas2DContext(tex);
    ctx.clearRect(0, 0, 256, 128);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 84px "Arial Narrow", "Oswald", sans-serif';
    // Crisp dark military drop shadow for US Navy high-vis shadowed block numerals
    ctx.fillStyle = 'rgba(14, 20, 26, 0.88)';
    ctx.fillText(label, 132, 68);
    ctx.fillStyle = team === 'US' ? '#edf3f8' : '#e6eef5';
    ctx.fillText(label, 126, 62);
    tex.update();
    return tex;
  }

  /** Crisp non-skid flight deck Helipad 'H' landing circle & safety markings for Destroyer stern */
  private getHelipadDeckTexture(): DynamicTexture {
    if (this.sharedHelipadTex) return this.sharedHelipadTex;
    const tex = new DynamicTexture('naval_helipad_tex', 256, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = '#2d343d';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 600; i++) {
      const x = (i * 73) % 256;
      const y = (i * 139) % 256;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(16,20,24,0.24)' : 'rgba(86,96,108,0.18)';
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
    ctx.arc(128, 128, 80, 0, Math.PI * 2);
    ctx.stroke();
    // Bold white 'H'
    ctx.fillStyle = '#eef4fa';
    ctx.fillRect(88, 76, 16, 104);
    ctx.fillRect(152, 76, 16, 104);
    ctx.fillRect(88, 120, 80, 16);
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
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = '#242b32';
    ctx.fillRect(0, 0, 512, 512);
    let s = 31337;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const tw = 32;
    const th = 24;
    for (let y = 0; y < 512; y += th) {
      for (let x = 0; x < 512; x += tw) {
        const delta = Math.round((rnd() - 0.5) * 14);
        const r = 34 + delta;
        const g = 41 + delta;
        const b = 48 + delta;
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(x + 1, y + 1, tw - 2, th - 2);
      }
    }
    // Subtle flood-drain louver bands & sea-salt patina
    for (let i = 0; i < 420; i++) {
      ctx.fillStyle = i % 3 === 0 ? 'rgba(130,152,164,0.09)' : 'rgba(10,14,18,0.20)';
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

  /**
   * Builds a split multi-material lofted naval hull from longitudinal cross-section stations:
   * - `freeboard`: Upper flared naval steel hull sides (deck -> chine) + stern upper transom
   * - `lower`: Oxide-red anti-fouling lower hull + black boot-top stripe (chine -> keel) + stern lower transom
   * - `deck`: Crisp dark non-skid top weather deck (zero Z-fighting, razor-sharp raked bow stem!)
   */
  private buildSplitShipHull(
    name: string,
    stations: HullStation[]
  ): { freeboard: Mesh; lower: Mesh; deck: Mesh } {
    // 1. Upper Freeboard Sides (port & starboard: deck -> chine)
    const fbPos: number[] = [];
    const fbUv: number[] = [];
    const fbIdx: number[] = [];
    // 2. Lower Anti-Fouling + Boot-Top Hull (port chine -> keel -> stbd chine)
    const lwPos: number[] = [];
    const lwUv: number[] = [];
    const lwIdx: number[] = [];
    // 3. Flat Top Weather Deck (port deck -> stbd deck)
    const dkPos: number[] = [];
    const dkUv: number[] = [];
    const dkIdx: number[] = [];

    const addQuad = (
      pos: number[],
      uvs: number[],
      idx: number[],
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
      uv0: [number, number],
      uv1: [number, number],
      uv2: [number, number],
      uv3: [number, number]
    ) => {
      const b = pos.length / 3;
      pos.push(...p0, ...p1, ...p2, ...p3);
      uvs.push(...uv0, ...uv1, ...uv2, ...uv3);
      idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    };

    const nSt = stations.length;
    for (let i = 0; i < nSt - 1; i++) {
      const a = stations[i];
      const b = stations[i + 1];
      const u0 = (i / (nSt - 1)) * 3.0;
      const u1 = ((i + 1) / (nSt - 1)) * 3.0;

      // Port upper freeboard (deckP -> chineP)
      addQuad(
        fbPos, fbUv, fbIdx,
        [-a.halfDeck, a.deckY, a.z], [-a.halfChine, a.chineY, a.z],
        [-b.halfDeck, b.deckY, b.z], [-b.halfChine, b.chineY, b.z],
        [u0, 0.0], [u0, 1.0], [u1, 0.0], [u1, 1.0]
      );
      // Starboard upper freeboard (chineS -> deckS)
      addQuad(
        fbPos, fbUv, fbIdx,
        [a.halfChine, a.chineY, a.z], [a.halfDeck, a.deckY, a.z],
        [b.halfChine, b.chineY, b.z], [b.halfDeck, b.deckY, b.z],
        [u0, 1.0], [u0, 0.0], [u1, 1.0], [u1, 0.0]
      );

      // Lower hull: port chine -> port keel -> stbd keel -> stbd chine (v=0 at chine boot-top -> v=1 at keel!)
      addQuad(
        lwPos, lwUv, lwIdx,
        [-a.halfChine, a.chineY, a.z], [-a.halfKeel, a.keelY, a.z],
        [-b.halfChine, b.chineY, b.z], [-b.halfKeel, b.keelY, b.z],
        [u0, 0.0], [u0, 0.92], [u1, 0.0], [u1, 0.92]
      );
      addQuad(
        lwPos, lwUv, lwIdx,
        [-a.halfKeel, a.keelY, a.z], [a.halfKeel, a.keelY, a.z],
        [-b.halfKeel, b.keelY, b.z], [b.halfKeel, b.keelY, b.z],
        [u0, 0.92], [u0, 1.0], [u1, 0.92], [u1, 1.0]
      );
      addQuad(
        lwPos, lwUv, lwIdx,
        [a.halfKeel, a.keelY, a.z], [a.halfChine, a.chineY, a.z],
        [b.halfKeel, b.keelY, b.z], [b.halfChine, b.chineY, b.z],
        [u0, 0.92], [u0, 0.0], [u1, 0.92], [u1, 0.0]
      );

      // Weather deck (facing +Y!)
      const dkBase = dkPos.length / 3;
      dkPos.push(
        -a.halfDeck, a.deckY, a.z,
        a.halfDeck, a.deckY, a.z,
        -b.halfDeck, b.deckY, b.z,
        b.halfDeck, b.deckY, b.z
      );
      dkUv.push(0, u0 * 0.5, 1, u0 * 0.5, 0, u1 * 0.5, 1, u1 * 0.5);
      dkIdx.push(dkBase, dkBase + 1, dkBase + 2, dkBase + 1, dkBase + 3, dkBase + 2);
    }

    // Cap stern transom (station 0) cleanly on both upper freeboard & lower hull
    const st0 = stations[0];
    addQuad(
      fbPos, fbUv, fbIdx,
      [-st0.halfChine, st0.chineY, st0.z], [-st0.halfDeck, st0.deckY, st0.z],
      [st0.halfChine, st0.chineY, st0.z], [st0.halfDeck, st0.deckY, st0.z],
      [0, 1], [0, 0], [1, 1], [1, 0]
    );
    addQuad(
      lwPos, lwUv, lwIdx,
      [-st0.halfKeel, st0.keelY, st0.z], [-st0.halfChine, st0.chineY, st0.z],
      [st0.halfKeel, st0.keelY, st0.z], [st0.halfChine, st0.chineY, st0.z],
      [0, 0.92], [0, 0], [1, 0.92], [1, 0]
    );

    const buildMesh = (mName: string, p: number[], u: number[], ix: number[]): Mesh => {
      const nrm: number[] = [];
      VertexData.ComputeNormals(p, ix, nrm);
      const vd = new VertexData();
      vd.positions = p;
      vd.indices = ix;
      vd.normals = nrm;
      vd.uvs = u;
      const m = new Mesh(mName, this.scene);
      vd.applyToMesh(m, false);
      return m;
    };

    return {
      freeboard: buildMesh(`${name}_fb`, fbPos, fbUv, fbIdx),
      lower: buildMesh(`${name}_lw`, lwPos, lwUv, lwIdx),
      deck: buildMesh(`${name}_dk`, dkPos, dkUv, dkIdx),
    };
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
      [-hwB, -hh, -hdB],
      [hwB, -hh, -hdB],
      [hwB, -hh, hdB],
      [-hwB, -hh, hdB],
      [-hwT, hh, -hdT + foreRakeOffsetZ],
      [hwT, hh, -hdT + foreRakeOffsetZ],
      [hwT, hh, hdT + foreRakeOffsetZ],
      [-hwT, hh, hdT + foreRakeOffsetZ],
    ];
    const faces: [number, number, number, number][] = [
      [3, 2, 6, 7],
      [1, 0, 4, 5],
      [0, 3, 7, 4],
      [2, 1, 5, 6],
      [4, 7, 6, 5],
      [0, 1, 2, 3],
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

  /** Builds a smooth hydrodynamic teardrop submarine pressure hull via 14-station lofted body of revolution! */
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

  /** Builds a smooth hydrodynamic airfoil-section Conning Tower (Sail) with sculpted leading-edge root fillet! */
  private buildAirfoilSail(name: string, length: number, maxWidth: number, height: number): Mesh {
    const segs = 20;
    const levels = [
      { y: -0.18, sx: 1.24, sz: 1.18, zOff: 0.34 }, // Flared hydrodynamic leading-edge root fillet!
      { y: height * 0.14, sx: 1.05, sz: 1.04, zOff: 0.10 },
      { y: height * 0.50, sx: 0.96, sz: 0.96, zOff: 0.0 },
      { y: height, sx: 0.85, sz: 0.88, zOff: -0.06 },
    ];
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    for (let l = 0; l < levels.length; l++) {
      const lv = levels[l];
      const v = l / (levels.length - 1);
      for (let j = 0; j <= segs; j++) {
        const t = (j / segs) * Math.PI * 2;
        const cz = Math.cos(t);
        const sz = Math.sin(t);
        const taper = 0.72 + 0.28 * cz;
        const x = sz * (maxWidth * 0.5) * taper * lv.sx;
        const z = cz * (length * 0.5) * lv.sz + lv.zOff;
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
    const topBase = (levels.length - 1) * stride;
    const centerIdx = pos.length / 3;
    pos.push(0, height, -0.06);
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

  /** Measures max Y & centroid XZ of vertices matching a predicate inside an instantiated asset's root-local space. */
  private sampleAssetVertices(
    root: TransformNode,
    filter: (x: number, y: number, z: number) => boolean
  ): { count: number; maxY: number; minY: number; avgX: number; avgZ: number } {
    this.assets.forceUpdateHierarchy(root);
    const invRoot = root.getWorldMatrix().clone().invert();
    let count = 0;
    let maxY = -Infinity;
    let minY = Infinity;
    let sumX = 0;
    let sumZ = 0;
    const tmp = new Vector3();
    for (const m of root.getChildMeshes(false)) {
      if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
      const pos = m.getVerticesData('position');
      if (!pos) continue;
      m.computeWorldMatrix(true);
      const toRoot = m.getWorldMatrix().multiply(invRoot);
      for (let i = 0; i < pos.length; i += 3) {
        Vector3.TransformCoordinatesFromFloatsToRef(pos[i], pos[i + 1], pos[i + 2], toRoot, tmp);
        if (filter(tmp.x, tmp.y, tmp.z)) {
          count++;
          if (tmp.y > maxY) maxY = tmp.y;
          if (tmp.y < minY) minY = tmp.y;
          sumX += tmp.x;
          sumZ += tmp.z;
        }
      }
    }
    return {
      count,
      maxY: count > 0 ? maxY : 0,
      minY: count > 0 ? minY : 0,
      avgX: count > 0 ? sumX / count : 0,
      avgZ: count > 0 ? sumZ / count : 0,
    };
  }

  private buildVesselFromGLB(
    modelKey: 'boat_patrol' | 'warship' | 'drone_mothership' | 'submarine',
    id: string,
    type: 'patrol_boat' | 'warship' | 'drone_mothership' | 'submarine',
    homeTeam: Team,
    root: TransformNode,
    navalWakeMat: Material
  ): NavalBuildResult | null {
    const inst = this.assets.instantiate(modelKey, `${id}_glb`, true);
    if (!inst) return null;

    const targetLength =
      type === 'drone_mothership' ? 35.0 : type === 'warship' ? 32.0 : type === 'submarine' ? 24.0 : 12.6;
    const norm = this.assets.normalizeTransform(inst.root, {
      targetLength,
      rotY: VERIFIED_MODEL_ROTY[modelKey] ?? 0,
      groundAtZero: true,
    });
    inst.root.parent = root;

    // Position waterline draft cleanly at keel/chine depth so patrol boats, warships, carriers & surfaced subs float proudly above ocean swells!
    // (Avoid using raw beamVerts.maxY, which hits patrol boat bridge rails & submarine sail diving planes and sinks the hull underwater!)
    const halfBeam = norm.size.x * 0.5;
    const halfLen = norm.size.z * 0.5;
    const draftOffset =
      type === 'submarine'
        ? -Math.min(2.15, norm.size.y * 0.22)
        : type === 'drone_mothership'
        ? -Math.min(1.05, norm.size.y * 0.14)
        : type === 'warship'
        ? -Math.min(1.10, norm.size.y * 0.11)
        : -Math.min(0.58, norm.size.y * 0.11);
    inst.root.position.set(0, draftOffset, 0);
    this.assets.forceUpdateHierarchy(root);

    const savedMaterials = new Map<AbstractMesh, Material | null>();
    const thermalMaterials = new Set<PBRMaterial>();
    const allMeshes: AbstractMesh[] = [];

    // Subtle faction military hull grading (US Haze Gray vs darker RU Baltic Slate)
    const teamTint =
      type === 'submarine'
        ? homeTeam === 'US'
          ? new Color3(0.76, 0.80, 0.85)
          : new Color3(0.62, 0.66, 0.72)
        : homeTeam === 'US'
        ? new Color3(0.92, 0.95, 0.98)
        : new Color3(0.72, 0.76, 0.82);

    let hullIdx = 0;
    const mothershipTex = type === 'drone_mothership' ? this.getNavalHullTexture(homeTeam) : null;
    for (const m of inst.meshes) {
      if (m.getTotalVertices() === 0) continue;
      const origName = m.name.toLowerCase();
      m.name = `${id}_glb_hull_${hullIdx++}`;
      m.receiveShadows = true;
      m.isPickable = true;
      if (m.material instanceof PBRMaterial) {
        const pm = m.material;
        const base = pm.albedoColor ?? Color3.White();
        if (type === 'drone_mothership' && !pm.albedoTexture) {
          if (origName.includes('mark')) {
            pm.albedoColor = new Color3(0.88, 0.84, 0.68);
            pm.metallic = 0.08;
            pm.roughness = 0.72;
          } else {
            if (mothershipTex) pm.albedoTexture = mothershipTex;
            pm.albedoColor =
              homeTeam === 'US' ? new Color3(0.46, 0.50, 0.55) : new Color3(0.32, 0.37, 0.44);
            pm.metallic = 0.24;
            pm.roughness = 0.68;
          }
        } else {
          pm.albedoColor = new Color3(base.r * teamTint.r, base.g * teamTint.g, base.b * teamTint.b);
          pm.metallic = Math.min(pm.metallic ?? 0.28, 0.44);
          pm.roughness = Math.max(pm.roughness ?? 0.54, 0.44);
        }
        pm.environmentIntensity = 0.88;
        pm.backFaceCulling = false;
        if (type === 'submarine') {
          pm.clearCoat.isEnabled = true;
          pm.clearCoat.intensity = 0.62;
          pm.clearCoat.roughness = 0.22;
        }
        thermalMaterials.add(pm);
      }
      savedMaterials.set(m, m.material);
      allMeshes.push(m);
    }

    // Accent material for rotating turret / radar / periscope attachments
    const accentMat = new PBRMaterial(`naval_glb_acc_${id}`, this.scene);
    accentMat.albedoTexture = this.assets.textures.steelDiff;
    accentMat.bumpTexture = this.assets.textures.steelNor;
    accentMat.bumpTexture.level = 0.45;
    accentMat.metallic = 0.36;
    accentMat.roughness = 0.50;
    accentMat.albedoColor =
      homeTeam === 'US' ? new Color3(0.42, 0.47, 0.52) : new Color3(0.28, 0.33, 0.39);
    accentMat.environmentIntensity = 0.82;
    accentMat.backFaceCulling = false;
    thermalMaterials.add(accentMat);

    // Measure foredeck / masthead / sail top directly in root space for flush interactive attachments
    const rootDeckFore = this.sampleAssetVertices(
      inst.root,
      (x, _y, z) => Math.abs(x) < halfBeam * 0.35 && z > halfLen * 0.44 && z < halfLen * 0.72
    );
    const mastTop = this.sampleAssetVertices(
      inst.root,
      (x, y) => (type === 'drone_mothership' || Math.abs(x) < halfBeam * 0.45) && y > norm.size.y * 0.84
    );
    const sailTop = this.sampleAssetVertices(
      inst.root,
      (x, y) => Math.abs(x) < halfBeam * 0.40 && y > norm.size.y * 0.78
    );

    let turretNode: TransformNode | null = null;
    let radarNode: TransformNode | null = null;
    let periscopeNode: TransformNode | null = null;

    if (type === 'patrol_boat') {
      const turY = rootDeckFore.count > 0 ? rootDeckFore.maxY + draftOffset + 0.04 : 1.18;
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, turY, halfLen * 0.54);
      turretNode.parent = root;
      const tPed = MeshBuilder.CreateCylinder(`${id}_tped`, { diameterTop: 0.78, diameterBottom: 0.94, height: 0.24, tessellation: 10 }, this.scene);
      tPed.position.set(0, 0.12, 0);
      const tHood = this.buildSlopedPrism(`${id}_thood`, 1.02, 1.28, 0.72, 0.88, 0.48, -0.05);
      tHood.position.set(0, 0.44, -0.04);
      const tGun = MeshBuilder.CreateCylinder(`${id}_tgun`, { diameterTop: 0.08, diameterBottom: 0.14, height: 2.15, tessellation: 8 }, this.scene);
      tGun.rotation.x = Math.PI * 0.5;
      tGun.position.set(0, 0.48, 1.20);
      const tMerged = Mesh.MergeMeshes([tPed, tHood, tGun], true, true, undefined, false, false)!;
      tMerged.name = `${id}_turret_merged`;
      tMerged.material = accentMat;
      tMerged.parent = turretNode;
      tMerged.receiveShadows = true;
      savedMaterials.set(tMerged, accentMat);
      allMeshes.push(tMerged);

      const radY = mastTop.count > 0 ? mastTop.maxY + draftOffset + 0.02 : norm.size.y + draftOffset;
      radarNode = new TransformNode(`${id}_radar_mast`, this.scene);
      radarNode.position.set(mastTop.avgX, radY, mastTop.avgZ);
      radarNode.parent = root;
      const rPost = MeshBuilder.CreateCylinder(`${id}_rpost`, { diameter: 0.12, height: 0.34, tessellation: 8 }, this.scene);
      rPost.position.set(0, 0.16, 0);
      const rBar = MeshBuilder.CreateBox(`${id}_rbar`, { width: 1.48, height: 0.14, depth: 0.18 }, this.scene);
      rBar.position.set(0, 0.36, 0);
      const rMerged = Mesh.MergeMeshes([rPost, rBar], true, true, undefined, false, false)!;
      rMerged.name = `${id}_radar_merged`;
      rMerged.material = accentMat;
      rMerged.parent = radarNode;
      savedMaterials.set(rMerged, accentMat);
      allMeshes.push(rMerged);
    } else if (type === 'warship' || type === 'drone_mothership') {
      const radY = mastTop.count > 0 ? mastTop.maxY + draftOffset + 0.02 : norm.size.y + draftOffset;
      radarNode = new TransformNode(`${id}_radar_mast`, this.scene);
      radarNode.position.set(mastTop.avgX, radY, mastTop.avgZ);
      radarNode.parent = root;
      const rPost = MeshBuilder.CreateCylinder(`${id}_rpost`, { diameter: 0.22, height: 0.48, tessellation: 8 }, this.scene);
      rPost.position.set(0, 0.22, 0);
      const rBar = MeshBuilder.CreateBox(`${id}_rbar`, { width: 2.95, height: 0.24, depth: 0.28 }, this.scene);
      rBar.position.set(0, 0.52, 0);
      const rMerged = Mesh.MergeMeshes([rPost, rBar], true, true, undefined, false, false)!;
      rMerged.name = `${id}_radar_merged`;
      rMerged.material = accentMat;
      rMerged.parent = radarNode;
      savedMaterials.set(rMerged, accentMat);
      allMeshes.push(rMerged);
    } else {
      const periY = sailTop.count > 0 ? sailTop.maxY + draftOffset - 0.25 : 4.2;
      periscopeNode = new TransformNode(`${id}_periscope`, this.scene);
      periscopeNode.position.set(sailTop.avgX, periY, sailTop.avgZ);
      periscopeNode.parent = root;
      const pTube = MeshBuilder.CreateCylinder(`${id}_ptube`, { diameter: 0.20, height: 2.4, tessellation: 10 }, this.scene);
      pTube.position.set(0, 1.15, 0);
      const pHead = this.buildSlopedPrism(`${id}_phead`, 0.36, 0.58, 0.28, 0.48, 0.30, 0.04);
      pHead.position.set(0, 2.34, 0.10);
      const pSnorkel = MeshBuilder.CreateCylinder(`${id}_psnork`, { diameter: 0.13, height: 1.85, tessellation: 8 }, this.scene);
      pSnorkel.position.set(0, 0.90, -0.78);
      const pMerged = Mesh.MergeMeshes([pTube, pHead, pSnorkel], true, true, undefined, false, false)!;
      pMerged.name = `${id}_periscope_merged`;
      pMerged.material = accentMat;
      pMerged.parent = periscopeNode;
      savedMaterials.set(pMerged, accentMat);
      allMeshes.push(pMerged);
    }

    const wakeMesh = MeshBuilder.CreateGround(
      `${id}_wake`,
      type === 'drone_mothership'
        ? { width: 14.5, height: 30.0 }
        : type === 'warship'
        ? { width: 13.0, height: 28.0 }
        : type === 'submarine'
        ? { width: 6.8, height: 18.0 }
        : { width: 5.8, height: 15.0 },
      this.scene
    );
    wakeMesh.position.set(
      0,
      0.10,
      type === 'drone_mothership'
        ? -halfLen - 10.5
        : type === 'warship'
        ? -halfLen - 9.5
        : type === 'submarine'
        ? -halfLen - 6.8
        : -halfLen - 5.2
    );
    wakeMesh.material = navalWakeMat;
    wakeMesh.parent = root;
    wakeMesh.isPickable = false;
    allMeshes.push(wakeMesh);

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

  public buildNavalVessel(
    id: string,
    type: 'patrol_boat' | 'warship' | 'drone_mothership' | 'submarine',
    homeTeam: Team,
    root: TransformNode,
    navalWakeMat: Material
  ): NavalBuildResult {
    const modelKey =
      type === 'patrol_boat'
        ? 'boat_patrol'
        : type === 'warship'
        ? 'warship'
        : type === 'drone_mothership'
        ? 'drone_mothership'
        : 'submarine';
    if (this.assets.has(modelKey)) {
      const glbResult = this.buildVesselFromGLB(modelKey, id, type, homeTeam, root, navalWakeMat);
      if (glbResult) return glbResult;
    }

    const savedMaterials = new Map<AbstractMesh, Material | null>();
    const thermalMaterials = new Set<PBRMaterial>();
    const allMeshes: AbstractMesh[] = [];

    // 1. Primary military naval steel / wet anechoic rubber hull PBR
    const hullMat = new PBRMaterial(`naval_hull_${id}`, this.scene);
    if (type === 'submarine') {
      hullMat.albedoTexture = this.getSubmarineAnechoicTexture();
      hullMat.bumpTexture = this.assets.textures.armorNor;
      hullMat.bumpTexture.level = 0.42;
      hullMat.albedoColor = homeTeam === 'US' ? new Color3(0.84, 0.90, 0.96) : new Color3(0.86, 0.88, 0.92);
      hullMat.metallic = 0.22;
      hullMat.roughness = 0.58;
      // Wet hydrodynamic ocean sheen on surfaced/submerged attack subs!
      hullMat.clearCoat.isEnabled = true;
      hullMat.clearCoat.intensity = 0.68;
      hullMat.clearCoat.roughness = 0.18;
    } else {
      hullMat.albedoTexture = this.getNavalHullTexture(homeTeam);
      hullMat.bumpTexture = this.assets.textures.armorNor;
      hullMat.bumpTexture.level = 0.40;
      hullMat.albedoColor = homeTeam === 'US' ? new Color3(0.98, 0.99, 1.0) : new Color3(0.90, 0.95, 1.0);
      hullMat.metallic = 0.26;
      hullMat.roughness = 0.48;
    }
    hullMat.environmentIntensity = 0.95;
    hullMat.backFaceCulling = false;
    thermalMaterials.add(hullMat);

    // 2. Dark Non-Skid Weather Deck PBR (charcoal epoxy grit + safety lines)
    const deckMat = new PBRMaterial(`naval_deck_${id}`, this.scene);
    deckMat.albedoTexture = this.getNonSkidDeckTexture();
    deckMat.bumpTexture = this.assets.textures.asphaltNor;
    deckMat.bumpTexture.level = 0.36;
    deckMat.albedoColor = new Color3(0.92, 0.94, 0.98);
    deckMat.metallic = 0.06;
    deckMat.roughness = 0.88;
    deckMat.environmentIntensity = 0.72;
    deckMat.backFaceCulling = false;
    thermalMaterials.add(deckMat);

    // 3. Oxide-Red Anti-Fouling Lower Hull + Black Boot-Top Waterline Band PBR
    const lowerMat = new PBRMaterial(`naval_lower_${id}`, this.scene);
    lowerMat.albedoTexture = this.getAntiFoulingLowerTexture();
    lowerMat.bumpTexture = this.assets.textures.armorNor;
    lowerMat.bumpTexture.level = 0.32;
    lowerMat.metallic = 0.16;
    lowerMat.roughness = 0.42;
    lowerMat.environmentIntensity = 0.85;
    lowerMat.backFaceCulling = false;
    thermalMaterials.add(lowerMat);

    // 4. Contrasting dark gunmetal / Baltic naval equipment, mast, railing & turret PBR (kills brick-brown RU look!)
    const accentMat = new PBRMaterial(`naval_accent_${id}`, this.scene);
    accentMat.albedoTexture = this.assets.textures.steelDiff;
    accentMat.bumpTexture = this.assets.textures.steelNor;
    accentMat.bumpTexture.level = 0.44;
    accentMat.metallic = 0.38;
    accentMat.roughness = 0.48;
    accentMat.environmentIntensity = 0.88;
    accentMat.backFaceCulling = false;
    accentMat.albedoColor =
      homeTeam === 'US'
        ? new Color3(0.34, 0.39, 0.45)
        : new Color3(0.24, 0.30, 0.37); // Sinister Baltic dark gunmetal-slate for RU!
    thermalMaterials.add(accentMat);

    // 5. Realistic Recessed Dark Smoked Armored Bridge Glass PBR (ZERO glowing cyan!)
    const glassMat = new PBRMaterial(`naval_glass_${id}`, this.scene);
    glassMat.albedoColor = new Color3(0.035, 0.06, 0.085);
    glassMat.emissiveColor = Color3.Black();
    glassMat.metallic = 0.20;
    glassMat.roughness = 0.07;
    glassMat.clearCoat.isEnabled = true;
    glassMat.clearCoat.intensity = 0.92;
    glassMat.clearCoat.roughness = 0.06;
    glassMat.environmentIntensity = 1.45;
    glassMat.backFaceCulling = false;
    thermalMaterials.add(glassMat);

    // 6. Matte Composite Phased-Array Radar / Radome / Equipment trim PBR (matte olive-slate so panels never clip white!)
    const spyMat = new PBRMaterial(`naval_spy_${id}`, this.scene);
    spyMat.albedoColor = new Color3(0.35, 0.38, 0.40);
    spyMat.metallic = 0.12;
    spyMat.roughness = 0.74;
    spyMat.environmentIntensity = 0.52;
    spyMat.backFaceCulling = false;
    thermalMaterials.add(spyMat);

    const hullParts: Mesh[] = [];
    const deckParts: Mesh[] = [];
    const lowerParts: Mesh[] = [];
    const accentParts: Mesh[] = [];
    const glassParts: Mesh[] = [];
    const spyParts: Mesh[] = [];
    let turretNode: TransformNode | null = null;
    let radarNode: TransformNode | null = null;
    let periscopeNode: TransformNode | null = null;
    let wakeMesh: Mesh;

    if (type === 'patrol_boat') {
      // === RCB-90 / RAPTOR FAST ATTACK PATROL CRAFT (13.4m long, 3.6m beam): Grounded Waterline Draft + Raked Stealth Hull ===
      const split = this.buildSplitShipHull(`${id}_loft_hull`, [
        { z: -6.0, halfDeck: 1.56, halfChine: 1.44, halfKeel: 0.64, deckY: 0.88, chineY: 0.08, keelY: -0.62 },
        { z: -3.2, halfDeck: 1.72, halfChine: 1.58, halfKeel: 0.68, deckY: 0.94, chineY: 0.10, keelY: -0.66 },
        { z: 0.4, halfDeck: 1.76, halfChine: 1.54, halfKeel: 0.56, deckY: 1.00, chineY: 0.14, keelY: -0.66 },
        { z: 3.2, halfDeck: 1.44, halfChine: 1.14, halfKeel: 0.32, deckY: 1.16, chineY: 0.22, keelY: -0.58 },
        { z: 5.3, halfDeck: 0.78, halfChine: 0.52, halfKeel: 0.10, deckY: 1.38, chineY: 0.34, keelY: -0.44 },
        { z: 6.95, halfDeck: 0.02, halfChine: 0.015, halfKeel: 0.01, deckY: 1.62, chineY: 0.46, keelY: -0.24 },
      ]);
      hullParts.push(split.freeboard);
      lowerParts.push(split.lower);
      deckParts.push(split.deck);

      // Heavy black D-fender gunwale rub-rails, aft bulwark shields, troop deck rails & recessed twin waterjets
      for (const sx of [-1, 1]) {
        const rail = MeshBuilder.CreateBox(`${id}_rub_${sx}`, { width: 0.18, height: 0.22, depth: 8.6 }, this.scene);
        rail.position.set(sx * 1.68, 0.80, -1.4);
        accentParts.push(rail);
        const bulwark = MeshBuilder.CreateBox(`${id}_bul_${sx}`, { width: 0.14, height: 0.56, depth: 3.8 }, this.scene);
        bulwark.position.set(sx * 1.48, 1.20, -3.9);
        hullParts.push(bulwark);
        const aftHandrail = MeshBuilder.CreateBox(`${id}_ahrail_${sx}`, { width: 0.06, height: 0.06, depth: 3.7 }, this.scene);
        aftHandrail.position.set(sx * 1.48, 1.54, -3.9);
        accentParts.push(aftHandrail);
        const jet = MeshBuilder.CreateCylinder(`${id}_wjet_${sx}`, { diameter: 0.38, height: 0.52, tessellation: 10 }, this.scene);
        jet.rotation.x = Math.PI * 0.5;
        jet.position.set(sx * 0.68, 0.14, -5.95);
        accentParts.push(jet);
        // Side safety railing stanchions + handrail along forward gunwale
        for (const rz of [1.8, 3.3, 4.6]) {
          const rx = rz > 4 ? 0.95 : rz > 3 ? 1.35 : 1.58;
          const post = MeshBuilder.CreateCylinder(`${id}_st_${sx}_${rz}`, { diameter: 0.045, height: 0.62, tessellation: 6 }, this.scene);
          post.position.set(sx * rx, 1.38, rz);
          accentParts.push(post);
        }
      }

      // Faceted tumblehome armored stealth wheelhouse cabin + overhanging sun-visor roof canopy
      const cabin = this.buildSlopedPrism(`${id}_cabin`, 2.68, 4.9, 2.12, 3.85, 1.48, -0.22);
      cabin.position.set(0, 1.68, -0.35);
      hullParts.push(cabin);

      const brow = this.buildSlopedPrism(`${id}_brow`, 2.34, 4.15, 2.02, 3.55, 0.18, 0.14);
      brow.position.set(0, 2.50, -0.38);
      accentParts.push(brow);

      // Recessed dark smoked armored bridge windows + 3D steel window mullions!
      const fwdWin = MeshBuilder.CreateBox(`${id}_fwin`, { width: 1.84, height: 0.52, depth: 0.14 }, this.scene);
      fwdWin.position.set(0, 1.92, 1.62);
      fwdWin.rotation.x = -0.38;
      glassParts.push(fwdWin);
      for (const mx of [-0.56, 0, 0.56]) {
        const mull = MeshBuilder.CreateBox(`${id}_fmul_${mx}`, { width: 0.07, height: 0.56, depth: 0.18 }, this.scene);
        mull.position.set(mx, 1.92, 1.64);
        mull.rotation.x = -0.38;
        accentParts.push(mull);
      }
      for (const sx of [-1, 1]) {
        const sWin = MeshBuilder.CreateBox(`${id}_swin_${sx}`, { width: 0.10, height: 0.42, depth: 2.25 }, this.scene);
        sWin.position.set(sx * 1.18, 1.90, -0.15);
        sWin.rotation.z = sx * 0.19;
        glassParts.push(sWin);
        const sMul = MeshBuilder.CreateBox(`${id}_smul_${sx}`, { width: 0.14, height: 0.46, depth: 0.08 }, this.scene);
        sMul.position.set(sx * 1.19, 1.90, -0.15);
        sMul.rotation.z = sx * 0.19;
        accentParts.push(sMul);
      }

      // Aft sloped tactical mast arch, radar bar & composite radome
      for (const sx of [-0.72, 0.72]) {
        const strut = MeshBuilder.CreateBox(`${id}_mstrut_${sx}`, { width: 0.13, height: 1.18, depth: 0.20 }, this.scene);
        strut.position.set(sx, 2.98, -1.75);
        strut.rotation.x = -0.26;
        strut.rotation.z = -sx * 0.16;
        accentParts.push(strut);
      }
      const crossBar = MeshBuilder.CreateBox(`${id}_mcross`, { width: 1.65, height: 0.15, depth: 0.30 }, this.scene);
      crossBar.position.set(0, 3.46, -1.92);
      accentParts.push(crossBar);
      const radome = MeshBuilder.CreateSphere(`${id}_radome`, { diameterX: 0.52, diameterY: 0.38, diameterZ: 0.52, segments: 10 }, this.scene);
      radome.position.set(0, 3.70, -1.92);
      spyParts.push(radome);
      const whip = MeshBuilder.CreateCylinder(`${id}_whip`, { diameter: 0.035, height: 1.65, tessellation: 6 }, this.scene);
      whip.position.set(0.68, 4.18, -1.92);
      accentParts.push(whip);

      // Rotating Faceted Stealth Bow Mk-38 25mm Autocannon Turret + armored side gun shields
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 1.18, 3.15);
      turretNode.parent = root;
      const tPed = MeshBuilder.CreateCylinder(`${id}_tped`, { diameterTop: 0.86, diameterBottom: 1.04, height: 0.28, tessellation: 10 }, this.scene);
      tPed.position.set(0, 0.14, 0);
      const tHood = this.buildSlopedPrism(`${id}_thood`, 1.14, 1.44, 0.78, 0.96, 0.58, -0.06);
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

      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 7.4, height: 17.5 }, this.scene);
      wakeMesh.position.set(0, 0.11, -13.5);
      wakeMesh.material = navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allMeshes.push(wakeMesh);
    } else if (type === 'warship') {
      // === ARLEIGH BURKE DDG-51 (US) vs STEREGUSHCHIY 531 CORVETTE (RU): Grounded Real Waterline Draft! ===
      // Chine sits right at +0.26..+0.42m so ONLY a crisp black boot-top & narrow oxide-red anti-fouling rim shows above the waves!
      const split = this.buildSplitShipHull(`${id}_loft_dhull`, [
        { z: -14.8, halfDeck: 2.62, halfChine: 2.46, halfKeel: 1.40, deckY: 1.88, chineY: 0.24, keelY: -1.55 },
        { z: -10.5, halfDeck: 3.12, halfChine: 2.94, halfKeel: 1.68, deckY: 1.98, chineY: 0.22, keelY: -1.70 },
        { z: -5.0, halfDeck: 3.30, halfChine: 3.14, halfKeel: 1.82, deckY: 2.15, chineY: 0.18, keelY: -1.75 },
        { z: 1.5, halfDeck: 3.26, halfChine: 3.02, halfKeel: 1.65, deckY: 2.28, chineY: 0.22, keelY: -1.75 },
        { z: 6.5, halfDeck: 2.82, halfChine: 2.36, halfKeel: 1.08, deckY: 2.52, chineY: 0.28, keelY: -1.65 },
        { z: 10.6, halfDeck: 1.94, halfChine: 1.36, halfKeel: 0.48, deckY: 2.84, chineY: 0.34, keelY: -1.48 },
        { z: 14.0, halfDeck: 0.84, halfChine: 0.48, halfKeel: 0.14, deckY: 3.16, chineY: 0.40, keelY: -1.18 },
        { z: 16.45, halfDeck: 0.02, halfChine: 0.015, halfKeel: 0.01, deckY: 3.48, chineY: 0.48, keelY: -0.78 },
      ]);
      hullParts.push(split.freeboard);
      lowerParts.push(split.lower);
      deckParts.push(split.deck);

      // Submerged bulbous sonar bow dome cleanly below waterline
      const bulb = MeshBuilder.CreateSphere(`${id}_bulb`, { diameterX: 1.05, diameterY: 0.92, diameterZ: 2.8, segments: 10 }, this.scene);
      bulb.position.set(0, -1.05, 15.1);
      lowerParts.push(bulb);

      // Forward bow breakwater shield, anchor hawsepipes & windlass capstans
      const breakwater = this.buildSlopedPrism(`${id}_breakw`, 2.85, 0.58, 2.45, 0.22, 0.66, -0.15);
      breakwater.position.set(0, 2.98, 11.2);
      hullParts.push(breakwater);
      for (const sx of [-1, 1]) {
        const capstan = MeshBuilder.CreateCylinder(`${id}_cap_${sx}`, { diameter: 0.42, height: 0.52, tessellation: 8 }, this.scene);
        capstan.position.set(sx * 0.82, 3.18, 12.6);
        accentParts.push(capstan);
        const anchor = MeshBuilder.CreateBox(`${id}_anc_${sx}`, { width: 0.16, height: 0.68, depth: 0.44 }, this.scene);
        anchor.position.set(sx * 1.16, 2.24, 13.0);
        anchor.rotation.y = sx * 0.34;
        accentParts.push(anchor);
      }

      // Forward 32-Cell Mk-41 / Redut VLS Missile Deck Module with dedicated crisp hatch relief texture!
      const vlsBase = this.buildSlopedPrism(`${id}_vls`, 3.45, 3.6, 3.25, 3.4, 0.40);
      vlsBase.position.set(0, 2.58, 6.25);
      accentParts.push(vlsBase);

      const vlsMat = new PBRMaterial(`naval_vls_mat_${id}`, this.scene);
      vlsMat.albedoTexture = this.getVlsHatchTexture();
      vlsMat.metallic = 0.22;
      vlsMat.roughness = 0.68;
      vlsMat.backFaceCulling = false;
      thermalMaterials.add(vlsMat);
      const vlsTop = MeshBuilder.CreateGround(`${id}_vls_top`, { width: 3.16, height: 3.32 }, this.scene);
      vlsTop.position.set(0, 2.80, 6.25);
      vlsTop.material = vlsMat;
      vlsTop.parent = root;
      vlsTop.receiveShadows = true;
      savedMaterials.set(vlsTop, vlsMat);
      allMeshes.push(vlsTop);

      // Multi-Tier Angled Tumblehome Superstructure
      const mainDeckhouse = this.buildSlopedPrism(`${id}_deckh1`, 5.35, 13.6, 4.55, 12.2, 2.15, -0.25);
      mainDeckhouse.position.set(0, 3.18, -1.6);
      hullParts.push(mainDeckhouse);

      if (homeTeam === 'US') {
        // === US ARLEIGH BURKE DDG-51: Octagonal Aegis Bridge, Matte SPY-1D Arrays, Twin Funnels, White Phalanx CIWS & Lattice Mast ===
        const bridgeTower = this.buildSlopedPrism(`${id}_bridge`, 4.45, 5.8, 3.55, 4.5, 2.05, -0.32);
        bridgeTower.position.set(0, 5.15, 1.35);
        hullParts.push(bridgeTower);

        const bridgeWings = this.buildSlopedPrism(`${id}_bwings`, 5.45, 1.65, 5.2, 1.45, 0.65);
        bridgeWings.position.set(0, 5.45, 2.55);
        hullParts.push(bridgeWings);

        const bridgeWin = MeshBuilder.CreateBox(`${id}_bwin`, { width: 3.45, height: 0.54, depth: 0.14 }, this.scene);
        bridgeWin.position.set(0, 5.58, 3.56);
        bridgeWin.rotation.x = -0.22;
        glassParts.push(bridgeWin);
        for (const mx of [-1.2, -0.4, 0.4, 1.2]) {
          const bm = MeshBuilder.CreateBox(`${id}_bmul_${mx}`, { width: 0.08, height: 0.58, depth: 0.18 }, this.scene);
          bm.position.set(mx, 5.58, 3.58);
          bm.rotation.x = -0.22;
          accentParts.push(bm);
        }

        // Four Matte Olive-Slate AN/SPY-1D Octagonal Phased-Array Panels with dark bezels
        const spyOffsets: [number, number, number, number][] = [
          [-1.56, 4.68, 3.86, -0.44],
          [1.56, 4.68, 3.86, 0.44],
          [-2.24, 4.45, -0.65, -1.57],
          [2.24, 4.45, -0.65, 1.57],
        ];
        for (let si = 0; si < spyOffsets.length; si++) {
          const [sx, sy, sz, ry] = spyOffsets[si];
          const bezel = MeshBuilder.CreateCylinder(`${id}_spyb_${si}`, { diameter: 1.34, height: 0.12, tessellation: 8 }, this.scene);
          bezel.rotation.set(Math.PI * 0.5 - 0.18, ry, 0);
          bezel.position.set(sx, sy, sz);
          accentParts.push(bezel);
          const spy = MeshBuilder.CreateCylinder(`${id}_spy_${si}`, { diameter: 1.16, height: 0.16, tessellation: 8 }, this.scene);
          spy.rotation.set(Math.PI * 0.5 - 0.18, ry, 0);
          spy.position.set(sx, sy, sz);
          spyParts.push(spy);
        }

        // Twin Raked US Gas-Turbine Funnels
        for (const fz of [-1.8, -5.2]) {
          const funnel = this.buildSlopedPrism(`${id}_fun_${fz}`, 2.95, 2.4, 2.15, 1.75, 1.75, -0.24);
          funnel.position.set(0, 5.02, fz);
          hullParts.push(funnel);
          const cap = this.buildSlopedPrism(`${id}_fcap_${fz}`, 2.12, 1.72, 1.85, 1.45, 0.34, -0.06);
          cap.position.set(0, 5.98, fz - 0.24);
          accentParts.push(cap);
        }

        // Forward US Phalanx CIWS (matte composite radome + Vulcan barrel)
        const ciwsBase = MeshBuilder.CreateCylinder(`${id}_ciws_b`, { diameter: 0.96, height: 0.65, tessellation: 10 }, this.scene);
        ciwsBase.position.set(0, 4.56, 4.45);
        accentParts.push(ciwsBase);
        const ciwsDome = MeshBuilder.CreateSphere(`${id}_ciws_d`, { diameterX: 0.84, diameterY: 1.04, diameterZ: 0.84, segments: 10 }, this.scene);
        ciwsDome.position.set(0, 5.08, 4.45);
        spyParts.push(ciwsDome);
        const ciwsBarrel = MeshBuilder.CreateCylinder(`${id}_ciws_gun`, { diameter: 0.14, height: 1.25, tessellation: 8 }, this.scene);
        ciwsBarrel.rotation.x = Math.PI * 0.5 - 0.15;
        ciwsBarrel.position.set(0, 4.70, 5.15);
        accentParts.push(ciwsBarrel);

        // US Lattice Mainmast w/ Cross-Bracing
        const mastBase = this.buildSlopedPrism(`${id}_mbase`, 1.32, 1.42, 0.56, 0.66, 1.60, -0.22);
        mastBase.position.set(0, 6.68, 0.72);
        hullParts.push(mastBase);
        for (const sx of [-0.55, 0.55]) {
          const brace = MeshBuilder.CreateCylinder(`${id}_mbrace_${sx}`, { diameter: 0.08, height: 1.65, tessellation: 6 }, this.scene);
          brace.position.set(sx, 6.66, 0.72);
          brace.rotation.z = sx * 0.34;
          accentParts.push(brace);
        }
      } else {
        // === RU STEREGUSHCHIY 531 STEALTH CORVETTE: Integrated Pyramid Superstructure, Dark AK-630 CIWS & Prominent Quad Kh-35 Uran Launchers! ===
        // Swept stealth tumblehome main citadel (longer, sleeker forward rake — unmistakably Russian Baltic Fleet!)
        const ruBridge = this.buildSlopedPrism(`${id}_ru_bridge`, 4.65, 7.2, 3.10, 4.4, 2.35, -0.65);
        ruBridge.position.set(0, 5.24, 0.85);
        hullParts.push(ruBridge);

        // Sleek recessed angled wrap-around stealth bridge visor + dark mullions
        const bridgeWin = MeshBuilder.CreateBox(`${id}_bwin`, { width: 3.15, height: 0.46, depth: 0.14 }, this.scene);
        bridgeWin.position.set(0, 5.56, 3.55);
        bridgeWin.rotation.x = -0.32;
        glassParts.push(bridgeWin);
        for (const mx of [-0.95, 0, 0.95]) {
          const bm = MeshBuilder.CreateBox(`${id}_bmul_${mx}`, { width: 0.08, height: 0.50, depth: 0.18 }, this.scene);
          bm.position.set(mx, 5.56, 3.57);
          bm.rotation.x = -0.32;
          accentParts.push(bm);
        }

        // Iconic Steregushchiy Towering Monolithic Integrated Stealth Pyramid Tower (with dark recessed Zaslon radar strips!)
        const ruPyr = this.buildSlopedPrism(`${id}_ru_pyr`, 3.05, 3.65, 0.86, 1.05, 2.55, -0.22);
        ruPyr.position.set(0, 7.55, 0.45);
        hullParts.push(ruPyr);
        // Dark radar sensor fascia bands flush along the stealth pyramid
        for (const side of [-1, 1]) {
          const strip = MeshBuilder.CreateBox(`${id}_ru_zband_${side}`, { width: 0.12, height: 0.64, depth: 1.55 }, this.scene);
          strip.position.set(side * 1.12, 7.12, 0.45);
          strip.rotation.z = side * 0.36;
          accentParts.push(strip);
        }
        const fBand = MeshBuilder.CreateBox(`${id}_ru_zfband`, { width: 1.35, height: 0.64, depth: 0.14 }, this.scene);
        fBand.position.set(0, 7.12, 1.72);
        fBand.rotation.x = -0.36;
        accentParts.push(fBand);

        // Twin low-profile dark aft stealth exhaust boxes (instead of US tall twin funnels!)
        const aftBox = this.buildSlopedPrism(`${id}_ru_aftb`, 3.6, 4.2, 2.9, 3.4, 1.35, -0.18);
        aftBox.position.set(0, 4.78, -5.2);
        hullParts.push(aftBox);
        for (const sx of [-1.05, 1.05]) {
          const vent = MeshBuilder.CreateBox(`${id}_ru_exh_${sx}`, { width: 0.62, height: 0.55, depth: 1.35 }, this.scene);
          vent.position.set(sx, 5.42, -5.4);
          accentParts.push(vent);
        }

        // Forward Dark Gunmetal Kashtan / AK-630M Twin-Drum Stealth CIWS (NO white US Phalanx dome!)
        const akBase = this.buildSlopedPrism(`${id}_ru_akb`, 1.45, 1.45, 1.15, 1.15, 0.72);
        akBase.position.set(0, 4.56, 4.55);
        accentParts.push(akBase);
        for (const sx of [-0.54, 0.54]) {
          const pod = MeshBuilder.CreateCylinder(`${id}_ru_akp_${sx}`, { diameter: 0.36, height: 1.05, tessellation: 8 }, this.scene);
          pod.rotation.x = Math.PI * 0.5 - 0.18;
          pod.position.set(sx, 4.96, 4.75);
          accentParts.push(pod);
        }
        const akRadar = MeshBuilder.CreateCylinder(`${id}_ru_akrad`, { diameter: 0.62, height: 0.34, tessellation: 10 }, this.scene);
        akRadar.position.set(0, 5.08, 4.48);
        spyParts.push(akRadar);

        // Prominent Amidships Angled 2x4 Kh-35 Uran Anti-Ship Cruise Missile Launch Canisters (45° firing elevation!)
        for (const side of [-1, 1]) {
          for (let k = 0; k < 4; k++) {
            const uran = MeshBuilder.CreateCylinder(`${id}_uran_${side}_${k}`, { diameter: 0.34, height: 2.85, tessellation: 8 }, this.scene);
            uran.position.set(side * 1.45, 4.88, -2.1 - k * 0.44);
            uran.rotation.set(0, 0, -side * 0.78);
            accentParts.push(uran);
          }
        }
      }

      // Midships Equipment: US Harpoon canisters, RHIBs, Life-Raft Pods & Perimeter Deck Stanchions
      for (const side of [-1, 1]) {
        if (homeTeam === 'US') {
          for (let k = 0; k < 3; k++) {
            const tube = MeshBuilder.CreateCylinder(`${id}_hpn_${side}_${k}`, { diameter: 0.26, height: 2.15, tessellation: 8 }, this.scene);
            tube.position.set(side * 1.95, 4.35, -3.2 - k * 0.38);
            tube.rotation.set(0, 0, -side * 0.85);
            accentParts.push(tube);
          }
        }
        const rhib = MeshBuilder.CreateCylinder(`${id}_rhib_${side}`, { diameter: 0.72, height: 2.8, tessellation: 8 }, this.scene);
        rhib.rotation.x = Math.PI * 0.5;
        rhib.scaling.set(1.0, 0.65, 1.0);
        rhib.position.set(side * 2.55, 2.78, -4.6);
        accentParts.push(rhib);

        for (let lf = 0; lf < 2; lf++) {
          const raft = MeshBuilder.CreateCylinder(`${id}_raft_${side}_${lf}`, { diameter: 0.34, height: 0.76, tessellation: 8 }, this.scene);
          raft.rotation.x = Math.PI * 0.5;
          raft.position.set(side * 2.68, 2.68, 0.6 + lf * 1.05);
          spyParts.push(raft);
        }

        for (let rz = -8.0; rz <= 9.0; rz += 3.4) {
          const rx = rz > 5 ? 2.65 : 3.05;
          const ry = rz > 5 ? 2.86 : 2.56;
          const st = MeshBuilder.CreateCylinder(`${id}_wst_${side}_${rz}`, { diameter: 0.05, height: 0.78, tessellation: 6 }, this.scene);
          st.position.set(side * rx, ry, rz);
          accentParts.push(st);
        }
        const hRail = MeshBuilder.CreateBox(`${id}_hrail_${side}`, { width: 0.05, height: 0.05, depth: 14.2 }, this.scene);
        hRail.position.set(side * 3.05, 2.92, -1.5);
        accentParts.push(hRail);
      }

      // Recessed dark steel helicopter hangar roll-up door
      const hangarDoor = MeshBuilder.CreateBox(`${id}_hdoor`, { width: 3.1, height: 1.75, depth: 0.16 }, this.scene);
      hangarDoor.position.set(0, 3.08, -8.35);
      accentParts.push(hangarDoor);

      // Port (Red) & Starboard (Green) Bridge Wing Navigation Running Lights
      const portNavMat = new PBRMaterial(`naval_nav_p_${id}`, this.scene);
      portNavMat.albedoColor = new Color3(0.95, 0.15, 0.10);
      portNavMat.emissiveColor = new Color3(1.1, 0.14, 0.08);
      portNavMat.roughness = 0.2;
      const stbdNavMat = new PBRMaterial(`naval_nav_s_${id}`, this.scene);
      stbdNavMat.albedoColor = new Color3(0.10, 0.95, 0.35);
      stbdNavMat.emissiveColor = new Color3(0.10, 1.1, 0.35);
      stbdNavMat.roughness = 0.2;
      const pNav = MeshBuilder.CreateSphere(`${id}_nav_p`, { diameter: 0.22, segments: 6 }, this.scene);
      pNav.position.set(homeTeam === 'US' ? -2.72 : -2.15, 5.80, 2.85);
      pNav.material = portNavMat;
      pNav.parent = root;
      savedMaterials.set(pNav, portNavMat);
      allMeshes.push(pNav);
      const sNav = MeshBuilder.CreateSphere(`${id}_nav_s`, { diameter: 0.22, segments: 6 }, this.scene);
      sNav.position.set(homeTeam === 'US' ? 2.72 : 2.15, 5.80, 2.85);
      sNav.material = stbdNavMat;
      sNav.parent = root;
      savedMaterials.set(sNav, stbdNavMat);
      allMeshes.push(sNav);

      // Stenciled Hull Pennant Number Plates (`51` US DDG-51 / `531` RU Steregushchiy)
      const penMat = new PBRMaterial(`naval_pennant_mat_${id}`, this.scene);
      penMat.albedoTexture = this.getHullPennantTexture(homeTeam === 'US' ? '51' : '531', homeTeam);
      penMat.useAlphaFromAlbedoTexture = true;
      penMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
      penMat.alphaCutOff = 0.28;
      penMat.metallic = 0.05;
      penMat.roughness = 0.72;
      penMat.backFaceCulling = false;
      thermalMaterials.add(penMat);
      const penParts: Mesh[] = [];
      for (const sx of [-1, 1]) {
        const pl = MeshBuilder.CreatePlane(`${id}_pen_${sx}`, { width: 2.3, height: 1.15 }, this.scene);
        pl.position.set(sx * 2.15, 2.00, 10.1);
        pl.rotation.y = sx === 1 ? -Math.PI * 0.5 + 0.23 : Math.PI * 0.5 - 0.23;
        pl.rotation.z = sx * 0.14;
        penParts.push(pl);
      }
      const penMerged = Mesh.MergeMeshes(penParts, true, true, undefined, false, false)!;
      penMerged.name = `${id}_pennant_merged`;
      penMerged.material = penMat;
      penMerged.parent = root;
      savedMaterials.set(penMerged, penMat);
      allMeshes.push(penMerged);

      // Crisp Painted Helipad 'H' Stern Flight Deck
      const hpadMat = new PBRMaterial(`naval_hpad_mat_${id}`, this.scene);
      hpadMat.albedoTexture = this.getHelipadDeckTexture();
      hpadMat.metallic = 0.08;
      hpadMat.roughness = 0.86;
      hpadMat.backFaceCulling = false;
      thermalMaterials.add(hpadMat);
      const hpadMesh = MeshBuilder.CreateGround(`${id}_hpad_deck`, { width: 4.9, height: 5.5 }, this.scene);
      hpadMesh.position.set(0, 2.02, -11.5);
      hpadMesh.material = hpadMat;
      hpadMesh.parent = root;
      hpadMesh.receiveShadows = true;
      savedMaterials.set(hpadMesh, hpadMat);
      allMeshes.push(hpadMesh);

      const yardY = homeTeam === 'RU' ? 8.15 : 7.05;
      const yardarm = MeshBuilder.CreateBox(`${id}_yard`, { width: homeTeam === 'RU' ? 2.4 : 3.3, height: 0.13, depth: 0.16 }, this.scene);
      yardarm.position.set(0, yardY, 0.52);
      accentParts.push(yardarm);

      radarNode = new TransformNode(`${id}_radar_mast`, this.scene);
      radarNode.position.set(0, homeTeam === 'RU' ? 8.78 : 7.38, 0.45);
      radarNode.parent = root;
      const rPost = MeshBuilder.CreateCylinder(`${id}_rpost`, { diameter: 0.24, height: 0.52, tessellation: 8 }, this.scene);
      rPost.position.set(0, 0.24, 0);
      const rBar = MeshBuilder.CreateBox(`${id}_rbar`, { width: homeTeam === 'RU' ? 2.6 : 3.15, height: 0.28, depth: 0.32 }, this.scene);
      rBar.position.set(0, 0.56, 0);
      const rMerged = Mesh.MergeMeshes([rPost, rBar], true, true, undefined, false, false)!;
      rMerged.name = `${id}_radar_merged`;
      rMerged.material = accentMat;
      rMerged.parent = radarNode;
      savedMaterials.set(rMerged, accentMat);
      allMeshes.push(rMerged);

      // Rotating Bow Naval Deck Gun Turret: US Angular Mk-45 127mm vs RU Stealth-Cupola A-190 100mm!
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 2.68, 9.65);
      turretNode.parent = root;
      const gHouse =
        homeTeam === 'US'
          ? this.buildSlopedPrism(`${id}_ghouse`, 2.25, 2.85, 1.48, 1.95, 1.38, -0.18)
          : this.buildSlopedPrism(`${id}_ghouse`, 2.45, 2.55, 1.18, 1.35, 1.48, 0.22);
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

      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 13.5, height: 28.0 }, this.scene);
      wakeMesh.position.set(0, 0.11, -26.0);
      wakeMesh.material = navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allMeshes.push(wakeMesh);
    } else if (type === 'drone_mothership') {
      // === SCULPTED FLAT-TOP NAVAL DRONE MOTHERSHIP (USS SWARM CARRIER / ADMIRAL ORLAN) ===
      // Wide-beam amphibious flat-top carrier hull (~31.5m LOA, 9.2m flight deck beam, starboard command island!)
      const stations: HullStation[] = [
        { z: -15.5, halfDeck: 3.85, halfChine: 3.25, halfKeel: 1.85, deckY: 3.05, chineY: 0.26, keelY: -1.45 },
        { z: -12.5, halfDeck: 4.30, halfChine: 3.70, halfKeel: 2.15, deckY: 3.05, chineY: 0.24, keelY: -1.85 },
        { z: -5.5, halfDeck: 4.55, halfChine: 3.95, halfKeel: 2.35, deckY: 3.05, chineY: 0.22, keelY: -2.05 },
        { z: 2.0, halfDeck: 4.55, halfChine: 3.95, halfKeel: 2.35, deckY: 3.05, chineY: 0.24, keelY: -2.05 },
        { z: 8.5, halfDeck: 4.35, halfChine: 3.55, halfKeel: 1.90, deckY: 3.08, chineY: 0.28, keelY: -1.95 },
        { z: 13.0, halfDeck: 3.35, halfChine: 2.25, halfKeel: 0.95, deckY: 3.12, chineY: 0.34, keelY: -1.65 },
        { z: 15.8, halfDeck: 1.15, halfChine: 0.45, halfKeel: 0.12, deckY: 3.18, chineY: 0.44, keelY: -1.15 },
      ];
      const lofted = this.buildSplitShipHull(`${id}_loft_mship`, stations);
      hullParts.push(lofted.freeboard);
      lowerParts.push(lofted.lower);
      deckParts.push(lofted.deck);

      // Extended cantilevered flight-deck sponsons expanding carrier deck width
      const portSponson = this.buildSlopedPrism(`${id}_spon_p`, 1.15, 22.5, 0.72, 21.0, 0.85, 0);
      portSponson.position.set(-4.35, 2.75, -1.2);
      hullParts.push(portSponson);
      const stbdSponson = this.buildSlopedPrism(`${id}_spon_s`, 1.15, 22.5, 0.72, 21.0, 0.85, 0);
      stbdSponson.position.set(4.35, 2.75, -1.2);
      hullParts.push(stbdSponson);

      // Wide non-skid carrier flight deck surface & stern drone recovery pad
      const flightDeck = MeshBuilder.CreateBox(`${id}_fdeck`, { width: 8.8, height: 0.16, depth: 27.6 }, this.scene);
      flightDeck.position.set(0, 3.12, -0.5);
      deckParts.push(flightDeck);

      const hpad = MeshBuilder.CreateGround(`${id}_hpad_deck`, { width: 6.4, height: 7.4 }, this.scene);
      hpad.position.set(-0.95, 3.22, -10.2);
      const hpadMat = new PBRMaterial(`mship_hpad_${id}`, this.scene);
      hpadMat.albedoTexture = this.getHelipadDeckTexture();
      hpadMat.metallic = 0.05;
      hpadMat.roughness = 0.88;
      hpad.material = hpadMat;
      hpad.parent = root;
      hpad.isPickable = false;
      savedMaterials.set(hpad, hpadMat);
      thermalMaterials.add(hpadMat);
      allMeshes.push(hpad);

      // Starboard-offset Carrier Command Island Superstructure (distinct asymmetric carrier silhouette!)
      const islandBase = this.buildSlopedPrism(`${id}_isl_base`, 2.35, 9.6, 2.05, 8.6, 2.4, 0.12);
      islandBase.position.set(2.95, 4.35, -1.8);
      hullParts.push(islandBase);
      const islandBridge = this.buildSlopedPrism(`${id}_isl_brg`, 2.15, 5.2, 1.85, 4.4, 1.65, 0.08);
      islandBridge.position.set(2.95, 6.35, -0.4);
      hullParts.push(islandBridge);
      const bridgeGlass = MeshBuilder.CreateBox(`${id}_isl_glass`, { width: 2.04, height: 0.56, depth: 3.8 }, this.scene);
      bridgeGlass.position.set(2.85, 6.55, 0.05);
      glassParts.push(bridgeGlass);

      // Dual drone-control phased-array datalink panels on island sides
      const spyFwd = MeshBuilder.CreateBox(`${id}_spy_f`, { width: 1.55, height: 1.15, depth: 0.16 }, this.scene);
      spyFwd.position.set(2.95, 5.15, 2.55);
      spyParts.push(spyFwd);
      const spyPort = MeshBuilder.CreateBox(`${id}_spy_p`, { width: 0.16, height: 1.15, depth: 2.65 }, this.scene);
      spyPort.position.set(1.86, 5.15, -1.2);
      spyParts.push(spyPort);

      // Aft exhaust stack & communication mast atop island
      const funnel = this.buildSlopedPrism(`${id}_funnel`, 1.45, 2.4, 1.10, 1.85, 2.1, -0.15);
      funnel.position.set(3.05, 6.55, -4.4);
      accentParts.push(funnel);
      const mastPole = MeshBuilder.CreateCylinder(`${id}_mast`, { diameterTop: 0.22, diameterBottom: 0.44, height: 3.8, tessellation: 8 }, this.scene);
      mastPole.position.set(2.95, 8.85, -0.9);
      accentParts.push(mastPole);

      // Rotating Dual-Bar Telemetry & Swarm Guidance Radar Mast
      radarNode = new TransformNode(`${id}_radar`, this.scene);
      radarNode.position.set(2.95, 10.65, -0.9);
      radarNode.parent = root;
      const rBar1 = MeshBuilder.CreateBox(`${id}_rbar1`, { width: 3.1, height: 0.28, depth: 0.22 }, this.scene);
      const rBar2 = MeshBuilder.CreateBox(`${id}_rbar2`, { width: 1.6, height: 0.18, depth: 0.16 }, this.scene);
      rBar2.position.y = -0.65;
      rBar2.rotation.y = Math.PI * 0.5;
      const rMerged = Mesh.MergeMeshes([rBar1, rBar2], true, true, undefined, false, false)!;
      rMerged.name = `${id}_radar_merged`;
      rMerged.material = accentMat;
      rMerged.parent = radarNode;
      savedMaterials.set(rMerged, accentMat);
      allMeshes.push(rMerged);

      // Forward Multi-Cell Drone Swarm Vertical/Angled Launch Deck + 3 Catapult Launch Rails!
      const vlsPad = MeshBuilder.CreateBox(`${id}_vls_top`, { width: 3.4, height: 0.22, depth: 5.4 }, this.scene);
      vlsPad.position.set(-1.35, 3.24, 7.6);
      const vlsMat = new PBRMaterial(`mship_vls_${id}`, this.scene);
      vlsMat.albedoTexture = this.getVlsHatchTexture();
      vlsMat.metallic = 0.28;
      vlsMat.roughness = 0.54;
      vlsPad.material = vlsMat;
      vlsPad.parent = root;
      vlsPad.isPickable = false;
      savedMaterials.set(vlsPad, vlsMat);
      thermalMaterials.add(vlsMat);
      allMeshes.push(vlsPad);

      for (const rx of [-3.15, -1.35, 0.45]) {
        const rail = MeshBuilder.CreateBox(`${id}_rail_${rx}`, { width: 0.34, height: 0.22, depth: 7.2 }, this.scene);
        rail.position.set(rx, 3.58, 9.6);
        rail.rotation.x = -0.14;
        accentParts.push(rail);
      }

      // 6 Staged Miniature FPV Quadcopters parked visibly along the flight deck!
      const stagedCoords: [number, number][] = [
        [-3.0, 2.8],
        [-3.0, -0.4],
        [-3.0, -3.6],
        [-1.0, 2.8],
        [-1.0, -0.4],
        [-1.0, -3.6],
      ];
      for (let di = 0; di < stagedCoords.length; di++) {
        const [dx, dz] = stagedCoords[di];
        const dBody = MeshBuilder.CreateBox(`${id}_stgd_${di}`, { width: 0.45, height: 0.18, depth: 0.65 }, this.scene);
        dBody.position.set(dx, 3.34, dz);
        const dArm1 = MeshBuilder.CreateBox(`${id}_stga1_${di}`, { width: 1.25, height: 0.06, depth: 0.12 }, this.scene);
        dArm1.position.set(dx, 3.38, dz);
        dArm1.rotation.y = Math.PI * 0.25;
        const dArm2 = MeshBuilder.CreateBox(`${id}_stga2_${di}`, { width: 1.25, height: 0.06, depth: 0.12 }, this.scene);
        dArm2.position.set(dx, 3.38, dz);
        dArm2.rotation.y = -Math.PI * 0.25;
        accentParts.push(dBody, dArm1, dArm2);
      }

      // Rotating 8-Tube Angled FPV Swarm Pod Turret on Forward Flight Deck (`turretNode`)
      turretNode = new TransformNode(`${id}_turret`, this.scene);
      turretNode.position.set(-1.35, 3.22, 4.6);
      turretNode.parent = root;
      const tBase = MeshBuilder.CreateCylinder(`${id}_tbase`, { diameter: 2.1, height: 0.68, tessellation: 12 }, this.scene);
      tBase.position.y = 0.34;
      const tRack = MeshBuilder.CreateBox(`${id}_track`, { width: 2.35, height: 1.15, depth: 2.25 }, this.scene);
      tRack.position.set(0, 1.18, -0.1);
      tRack.rotation.x = -0.32;
      const tParts: Mesh[] = [tBase, tRack];
      for (let ti = 0; ti < 4; ti++) {
        const tube = MeshBuilder.CreateCylinder(`${id}_ttube_${ti}`, { diameter: 0.34, height: 2.4, tessellation: 8 }, this.scene);
        tube.rotation.x = Math.PI * 0.5 - 0.32;
        tube.position.set(-0.78 + ti * 0.52, 1.38, 0.25);
        tParts.push(tube);
      }
      const tMerged = Mesh.MergeMeshes(tParts, true, true, undefined, false, false)!;
      tMerged.name = `${id}_turret_merged`;
      tMerged.material = accentMat;
      tMerged.parent = turretNode;
      savedMaterials.set(tMerged, accentMat);
      allMeshes.push(tMerged);

      // Stenciled Bow Hull Pennant Numbers (`77` US / `88` RU)
      const penMat = new PBRMaterial(`mship_pen_${id}`, this.scene);
      penMat.albedoTexture = this.getHullPennantTexture(homeTeam === 'US' ? '77' : '88', homeTeam);
      penMat.useAlphaFromAlbedoTexture = true;
      penMat.metallic = 0.05;
      penMat.roughness = 0.72;
      for (const side of [-1, 1]) {
        const dec = MeshBuilder.CreatePlane(`${id}_pennant_${side}`, { width: 3.1, height: 1.55 }, this.scene);
        dec.position.set(side * 3.85, 2.02, 9.8);
        dec.rotation.y = side > 0 ? -Math.PI * 0.5 + 0.14 : Math.PI * 0.5 - 0.14;
        dec.material = penMat;
        dec.parent = root;
        dec.isPickable = false;
        savedMaterials.set(dec, penMat);
        allMeshes.push(dec);
      }

      wakeMesh = MeshBuilder.CreateGround(`${id}_wake`, { width: 11.8, height: 24.0 }, this.scene);
      wakeMesh.position.set(0, 0.12, -26.5);
      wakeMesh.material = navalWakeMat;
      wakeMesh.parent = root;
      wakeMesh.isPickable = false;
      allMeshes.push(wakeMesh);
    } else {
      // === VIRGINIA-CLASS / YASEN-CLASS NUCLEAR ATTACK SUBMARINE (28.3m long, 4.1m beam): Wet Clearcoat Teardrop Hull ===
      const tearHull = this.buildSubmarineTeardropHull(`${id}_tear_hull`);
      hullParts.push(tearHull);

      // Upper streamlined turtleback casing deck with flush VLS missile hatches & flood-vent slots
      const casing = this.buildSlopedPrism(`${id}_casing`, 2.38, 16.8, 1.82, 15.2, 0.58, 0.3);
      casing.position.set(0, 1.46, -0.4);
      hullParts.push(casing);

      for (let hi = 0; hi < 4; hi++) {
        const hatch = MeshBuilder.CreateCylinder(`${id}_vls_h_${hi}`, { diameter: 0.72, height: 0.09, tessellation: 10 }, this.scene);
        hatch.position.set(hi % 2 === 0 ? -0.44 : 0.44, 1.77, 7.6 - Math.floor(hi / 2) * 1.15);
        accentParts.push(hatch);
      }
      // Subtle dark flood-vent louver strips along port & starboard casing
      for (const sx of [-1, 1]) {
        for (let vi = 0; vi < 5; vi++) {
          const vent = MeshBuilder.CreateBox(`${id}_fvent_${sx}_${vi}`, { width: 0.08, height: 0.16, depth: 0.95 }, this.scene);
          vent.position.set(sx * 1.08, 1.48, -5.2 + vi * 2.2);
          accentParts.push(vent);
        }
      }

      // Smooth Hydrodynamic Airfoil-Section Conning Tower (Sail) with flared root fillet!
      const sail = this.buildAirfoilSail(`${id}_airfoil_sail`, 5.8, 1.82, 3.35);
      sail.position.set(0, 1.48, 2.8);
      hullParts.push(sail);

      // Recessed dark smoked sail bridge visor slit (ZERO bright cyan box!)
      const sailBridge = MeshBuilder.CreateBox(`${id}_sbridge`, { width: 0.88, height: 0.24, depth: 0.44 }, this.scene);
      sailBridge.position.set(0, 4.30, 5.02);
      glassParts.push(sailBridge);

      const sailPlanes = this.buildSlopedPrism(`${id}_splanes`, 5.1, 1.35, 4.6, 0.95, 0.16, -0.12);
      sailPlanes.position.set(0, 3.35, 3.45);
      accentParts.push(sailPlanes);

      // Swept cruciform stern rudder & diving planes
      const sternH = this.buildSlopedPrism(`${id}_sth`, 4.6, 1.85, 3.9, 1.35, 0.18, -0.18);
      sternH.position.set(0, -0.35, -13.4);
      accentParts.push(sternH);
      const sternV = this.buildSlopedPrism(`${id}_stv`, 0.22, 2.15, 0.18, 1.45, 4.1, -0.24);
      sternV.position.set(0, -0.15, -13.4);
      accentParts.push(sternV);

      // Shrouded Pump-Jet Propulsor Ring + Internal Stator/Rotor Blades & Hub Cone!
      const propShroud = MeshBuilder.CreateTorus(`${id}_pshroud`, { diameter: 1.48, thickness: 0.22, tessellation: 16 }, this.scene);
      propShroud.rotation.x = Math.PI * 0.5;
      propShroud.position.set(0, -0.35, -15.4);
      accentParts.push(propShroud);
      const propHub = MeshBuilder.CreateCylinder(`${id}_phub`, { diameterTop: 0.12, diameterBottom: 0.44, height: 0.86, tessellation: 10 }, this.scene);
      propHub.rotation.x = -Math.PI * 0.5;
      propHub.position.set(0, -0.35, -15.6);
      accentParts.push(propHub);
      for (let bi = 0; bi < 6; bi++) {
        const ang = (bi / 6) * Math.PI * 2;
        const blade = MeshBuilder.CreateBox(`${id}_pblade_${bi}`, { width: 0.08, height: 0.62, depth: 0.26 }, this.scene);
        blade.position.set(Math.sin(ang) * 0.36, -0.35 + Math.cos(ang) * 0.36, -15.42);
        blade.rotation.z = -ang;
        blade.rotation.y = 0.42;
        accentParts.push(blade);
      }

      // Retractable Multi-Mast Photonic Periscope & Communications Mast atop Airfoil Sail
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
    finishGroup(deckParts, `${id}_deck_merged`, deckMat);
    finishGroup(lowerParts, `${id}_lower_merged`, lowerMat);
    finishGroup(accentParts, `${id}_accent_merged`, accentMat);
    finishGroup(glassParts, `${id}_glass_merged`, glassMat);
    finishGroup(spyParts, `${id}_spy_merged`, spyMat);

    // Dispose unused materials (e.g., deckMat/lowerMat/spyMat on submarine!) so orphanMaterials === 0!
    const usedMats = new Set<Material>();
    for (const m of allMeshes) if (m.material) usedMats.add(m.material);
    for (const cand of [hullMat, deckMat, lowerMat, accentMat, glassMat, spyMat]) {
      if (!usedMats.has(cand)) {
        thermalMaterials.delete(cand);
        cand.dispose(false, false);
      }
    }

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
