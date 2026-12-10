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
} from './babylon';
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;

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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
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

    // 6. Matte Composite Phased-Array Radar / White Radome / Equipment trim PBR
    const spyMat = new PBRMaterial(`naval_spy_${id}`, this.scene);
    spyMat.albedoColor = new Color3(0.46, 0.50, 0.54);
    spyMat.metallic = 0.14;
    spyMat.roughness = 0.62;
    spyMat.environmentIntensity = 0.82;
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
      // === RCB-90 / RAPTOR FAST ATTACK PATROL CRAFT (13.4m long, 3.6m beam): Sharp Raked V-Planing Stealth Hull ===
      const split = this.buildSplitShipHull(`${id}_loft_hull`, [
        { z: -6.0, halfDeck: 1.56, halfChine: 1.44, halfKeel: 0.64, deckY: 1.05, chineY: 0.24, keelY: -0.42 },
        { z: -3.2, halfDeck: 1.72, halfChine: 1.58, halfKeel: 0.68, deckY: 1.12, chineY: 0.26, keelY: -0.45 },
        { z: 0.4, halfDeck: 1.76, halfChine: 1.54, halfKeel: 0.56, deckY: 1.18, chineY: 0.30, keelY: -0.45 },
        { z: 3.2, halfDeck: 1.44, halfChine: 1.14, halfKeel: 0.32, deckY: 1.32, chineY: 0.40, keelY: -0.38 },
        { z: 5.3, halfDeck: 0.78, halfChine: 0.52, halfKeel: 0.10, deckY: 1.54, chineY: 0.58, keelY: -0.22 },
        { z: 6.95, halfDeck: 0.02, halfChine: 0.015, halfKeel: 0.01, deckY: 1.78, chineY: 0.82, keelY: -0.02 },
      ]);
      hullParts.push(split.freeboard);
      lowerParts.push(split.lower);
      deckParts.push(split.deck);

      // Heavy black D-fender gunwale rub-rails, aft bulwark shields, deck bollards & recessed twin waterjets
      for (const sx of [-1, 1]) {
        const rail = MeshBuilder.CreateBox(`${id}_rub_${sx}`, { width: 0.18, height: 0.22, depth: 8.6 }, this.scene);
        rail.position.set(sx * 1.68, 0.96, -1.4);
        accentParts.push(rail);
        const bulwark = MeshBuilder.CreateBox(`${id}_bul_${sx}`, { width: 0.14, height: 0.56, depth: 3.8 }, this.scene);
        bulwark.position.set(sx * 1.48, 1.36, -3.9);
        hullParts.push(bulwark);
        const jet = MeshBuilder.CreateCylinder(`${id}_wjet_${sx}`, { diameter: 0.38, height: 0.52, tessellation: 10 }, this.scene);
        jet.rotation.x = Math.PI * 0.5;
        jet.position.set(sx * 0.68, 0.28, -5.95);
        accentParts.push(jet);
        // Side safety railing stanchions along forward gunwale
        for (const rz of [1.8, 3.3, 4.6]) {
          const rx = rz > 4 ? 0.95 : rz > 3 ? 1.35 : 1.58;
          const post = MeshBuilder.CreateCylinder(`${id}_st_${sx}_${rz}`, { diameter: 0.045, height: 0.62, tessellation: 6 }, this.scene);
          post.position.set(sx * rx, 1.55, rz);
          accentParts.push(post);
        }
      }

      // Faceted tumblehome armored stealth wheelhouse cabin
      const cabin = this.buildSlopedPrism(`${id}_cabin`, 2.68, 4.9, 2.12, 3.85, 1.48, -0.22);
      cabin.position.set(0, 1.84, -0.35);
      hullParts.push(cabin);

      const brow = this.buildSlopedPrism(`${id}_brow`, 2.08, 3.6, 1.88, 3.1, 0.20, -0.08);
      brow.position.set(0, 2.66, -0.52);
      accentParts.push(brow);

      // Recessed dark smoked armored bridge windows + 3D steel window mullions!
      const fwdWin = MeshBuilder.CreateBox(`${id}_fwin`, { width: 1.84, height: 0.52, depth: 0.14 }, this.scene);
      fwdWin.position.set(0, 2.08, 1.62);
      fwdWin.rotation.x = -0.38;
      glassParts.push(fwdWin);
      for (const mx of [-0.56, 0, 0.56]) {
        const mull = MeshBuilder.CreateBox(`${id}_fmul_${mx}`, { width: 0.07, height: 0.56, depth: 0.18 }, this.scene);
        mull.position.set(mx, 2.08, 1.64);
        mull.rotation.x = -0.38;
        accentParts.push(mull);
      }
      for (const sx of [-1, 1]) {
        const sWin = MeshBuilder.CreateBox(`${id}_swin_${sx}`, { width: 0.10, height: 0.42, depth: 2.25 }, this.scene);
        sWin.position.set(sx * 1.18, 2.06, -0.15);
        sWin.rotation.z = sx * 0.19;
        glassParts.push(sWin);
        const sMul = MeshBuilder.CreateBox(`${id}_smul_${sx}`, { width: 0.14, height: 0.46, depth: 0.08 }, this.scene);
        sMul.position.set(sx * 1.19, 2.06, -0.15);
        sMul.rotation.z = sx * 0.19;
        accentParts.push(sMul);
      }

      // Aft sloped tactical mast arch, radar bar & composite radome
      for (const sx of [-0.72, 0.72]) {
        const strut = MeshBuilder.CreateBox(`${id}_mstrut_${sx}`, { width: 0.13, height: 1.18, depth: 0.20 }, this.scene);
        strut.position.set(sx, 3.15, -1.75);
        strut.rotation.x = -0.26;
        strut.rotation.z = -sx * 0.16;
        accentParts.push(strut);
      }
      const crossBar = MeshBuilder.CreateBox(`${id}_mcross`, { width: 1.65, height: 0.15, depth: 0.30 }, this.scene);
      crossBar.position.set(0, 3.62, -1.92);
      accentParts.push(crossBar);
      const radome = MeshBuilder.CreateSphere(`${id}_radome`, { diameterX: 0.52, diameterY: 0.38, diameterZ: 0.52, segments: 10 }, this.scene);
      radome.position.set(0, 3.86, -1.92);
      spyParts.push(radome);
      const whip = MeshBuilder.CreateCylinder(`${id}_whip`, { diameter: 0.035, height: 1.65, tessellation: 6 }, this.scene);
      whip.position.set(0.68, 4.35, -1.92);
      accentParts.push(whip);

      // Rotating Faceted Stealth Bow Mk-38 25mm Autocannon Turret
      turretNode = new TransformNode(`${id}_turret_pivot`, this.scene);
      turretNode.position.set(0, 1.34, 3.15);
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
      // === ARLEIGH BURKE DDG-51 / STEREGUSHCHIY 531 GUIDED-MISSILE DESTROYER (31.4m long, 6.6m beam, 8.4m mast) ===
      const split = this.buildSplitShipHull(`${id}_loft_dhull`, [
        { z: -14.8, halfDeck: 2.62, halfChine: 2.46, halfKeel: 1.40, deckY: 2.25, chineY: 0.56, keelY: -1.10 },
        { z: -10.5, halfDeck: 3.12, halfChine: 2.94, halfKeel: 1.68, deckY: 2.35, chineY: 0.54, keelY: -1.25 },
        { z: -5.0, halfDeck: 3.30, halfChine: 3.14, halfKeel: 1.82, deckY: 2.52, chineY: 0.50, keelY: -1.30 },
        { z: 1.5, halfDeck: 3.26, halfChine: 3.02, halfKeel: 1.65, deckY: 2.65, chineY: 0.54, keelY: -1.30 },
        { z: 6.5, halfDeck: 2.82, halfChine: 2.36, halfKeel: 1.08, deckY: 2.88, chineY: 0.66, keelY: -1.22 },
        { z: 10.6, halfDeck: 1.94, halfChine: 1.36, halfKeel: 0.48, deckY: 3.20, chineY: 0.86, keelY: -1.04 },
        { z: 14.0, halfDeck: 0.84, halfChine: 0.48, halfKeel: 0.14, deckY: 3.52, chineY: 1.14, keelY: -0.72 },
        { z: 16.45, halfDeck: 0.02, halfChine: 0.015, halfKeel: 0.01, deckY: 3.84, chineY: 1.48, keelY: -0.32 },
      ]);
      hullParts.push(split.freeboard);
      lowerParts.push(split.lower);
      deckParts.push(split.deck);

      // Subtle hydrodynamic bulbous sonar bow dome below waterline!
      const bulb = MeshBuilder.CreateSphere(`${id}_bulb`, { diameterX: 1.05, diameterY: 0.92, diameterZ: 2.8, segments: 10 }, this.scene);
      bulb.position.set(0, -0.62, 15.1);
      lowerParts.push(bulb);

      // Forward bow breakwater shield, anchor hawsepipes & windlass capstans
      const breakwater = this.buildSlopedPrism(`${id}_breakw`, 2.85, 0.58, 2.45, 0.22, 0.66, -0.15);
      breakwater.position.set(0, 3.34, 11.2);
      hullParts.push(breakwater);
      for (const sx of [-1, 1]) {
        const capstan = MeshBuilder.CreateCylinder(`${id}_cap_${sx}`, { diameter: 0.42, height: 0.52, tessellation: 8 }, this.scene);
        capstan.position.set(sx * 0.82, 3.54, 12.6);
        accentParts.push(capstan);
        // Side hull hawsepipe anchor recess
        const anchor = MeshBuilder.CreateBox(`${id}_anc_${sx}`, { width: 0.16, height: 0.68, depth: 0.44 }, this.scene);
        anchor.position.set(sx * 1.16, 2.62, 13.0);
        anchor.rotation.y = sx * 0.34;
        accentParts.push(anchor);
      }

      // Forward 32-Cell Mk-41 VLS Missile Deck Module with dedicated crisp hatch relief texture!
      const vlsBase = this.buildSlopedPrism(`${id}_vls`, 3.45, 3.6, 3.25, 3.4, 0.40);
      vlsBase.position.set(0, 2.94, 6.25);
      accentParts.push(vlsBase);

      const vlsMat = new PBRMaterial(`naval_vls_mat_${id}`, this.scene);
      vlsMat.albedoTexture = this.getVlsHatchTexture();
      vlsMat.metallic = 0.22;
      vlsMat.roughness = 0.68;
      vlsMat.backFaceCulling = false;
      thermalMaterials.add(vlsMat);
      const vlsTop = MeshBuilder.CreateGround(`${id}_vls_top`, { width: 3.16, height: 3.32 }, this.scene);
      vlsTop.position.set(0, 3.16, 6.25);
      vlsTop.material = vlsMat;
      vlsTop.parent = root;
      vlsTop.receiveShadows = true;
      savedMaterials.set(vlsTop, vlsMat);
      allMeshes.push(vlsTop);

      // Multi-Tier Angled Tumblehome Aegis Stealth Superstructure
      const mainDeckhouse = this.buildSlopedPrism(`${id}_deckh1`, 5.35, 13.6, 4.55, 12.2, 2.15, -0.25);
      mainDeckhouse.position.set(0, 3.55, -1.6);
      hullParts.push(mainDeckhouse);

      // Forward Octagonal-Faceted Aegis Bridge Tower
      const bridgeTower = this.buildSlopedPrism(`${id}_bridge`, 4.45, 5.8, 3.55, 4.5, 2.05, -0.32);
      bridgeTower.position.set(0, 5.52, 1.35);
      hullParts.push(bridgeTower);

      // Cantilevered Port & Starboard Navigation Bridge Wings + Dark Smoked Wrap-Around Windows + 3D Mullions
      const bridgeWings = this.buildSlopedPrism(`${id}_bwings`, 5.45, 1.65, 5.2, 1.45, 0.65);
      bridgeWings.position.set(0, 5.82, 2.55);
      hullParts.push(bridgeWings);

      const bridgeWin = MeshBuilder.CreateBox(`${id}_bwin`, { width: 3.45, height: 0.54, depth: 0.14 }, this.scene);
      bridgeWin.position.set(0, 5.95, 3.56);
      bridgeWin.rotation.x = -0.22;
      glassParts.push(bridgeWin);
      for (const mx of [-1.2, -0.4, 0.4, 1.2]) {
        const bm = MeshBuilder.CreateBox(`${id}_bmul_${mx}`, { width: 0.08, height: 0.58, depth: 0.18 }, this.scene);
        bm.position.set(mx, 5.95, 3.58);
        bm.rotation.x = -0.22;
        accentParts.push(bm);
      }

      // Four AN/SPY-1D Octagonal Phased-Array Panels cleanly proud (+0.10m) of bridge bulkheads with dark bezels (ZERO clipping!)
      const spyOffsets: [number, number, number, number][] = [
        [-1.56, 5.05, 3.86, -0.44],
        [1.56, 5.05, 3.86, 0.44],
        [-2.24, 4.82, -0.65, -1.57],
        [2.24, 4.82, -0.65, 1.57],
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

      // Twin Raked Stealth Exhaust Funnels with dark heat louvers
      for (const fz of [-1.8, -5.2]) {
        const funnel = this.buildSlopedPrism(`${id}_fun_${fz}`, 2.95, 2.4, 2.15, 1.75, 1.75, -0.24);
        funnel.position.set(0, 5.38, fz);
        hullParts.push(funnel);
        const cap = this.buildSlopedPrism(`${id}_fcap_${fz}`, 2.12, 1.72, 1.85, 1.45, 0.34, -0.06);
        cap.position.set(0, 6.36, fz - 0.24);
        accentParts.push(cap);
      }

      // Midships Quad Harpoon / Uran Angled Anti-Ship Missile Canisters, RHIBs, Life-Raft Pods & Deck Stanchions
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const tube = MeshBuilder.CreateCylinder(`${id}_hpn_${side}_${k}`, { diameter: 0.26, height: 2.15, tessellation: 8 }, this.scene);
          tube.position.set(side * 1.95, 4.72, -3.2 - k * 0.38);
          tube.rotation.set(0, 0, -side * 0.85);
          accentParts.push(tube);
        }
        const rhib = MeshBuilder.CreateCylinder(`${id}_rhib_${side}`, { diameter: 0.72, height: 2.8, tessellation: 8 }, this.scene);
        rhib.rotation.x = Math.PI * 0.5;
        rhib.scaling.set(1.0, 0.65, 1.0);
        rhib.position.set(side * 2.55, 3.15, -4.6);
        accentParts.push(rhib);

        // Twin white canister life-raft pods along superstructure waist
        for (let lf = 0; lf < 2; lf++) {
          const raft = MeshBuilder.CreateCylinder(`${id}_raft_${side}_${lf}`, { diameter: 0.34, height: 0.76, tessellation: 8 }, this.scene);
          raft.rotation.x = Math.PI * 0.5;
          raft.position.set(side * 2.68, 3.05, 0.6 + lf * 1.05);
          spyParts.push(raft);
        }

        // Perimeter weather-deck safety railing stanchions + top handrail along port & starboard sheer
        for (let rz = -8.0; rz <= 9.0; rz += 3.4) {
          const rx = rz > 5 ? 2.65 : 3.05;
          const ry = rz > 5 ? 3.22 : 2.92;
          const st = MeshBuilder.CreateCylinder(`${id}_wst_${side}_${rz}`, { diameter: 0.05, height: 0.78, tessellation: 6 }, this.scene);
          st.position.set(side * rx, ry, rz);
          accentParts.push(st);
        }
        const hRail = MeshBuilder.CreateBox(`${id}_hrail_${side}`, { width: 0.05, height: 0.05, depth: 14.2 }, this.scene);
        hRail.position.set(side * 3.05, 3.28, -1.5);
        accentParts.push(hRail);
      }

      // Forward Phalanx / AK-630 CIWS: Dark turret mount + crisp white radome + 20mm Vulcan barrel!
      const ciwsBase = MeshBuilder.CreateCylinder(`${id}_ciws_b`, { diameter: 0.96, height: 0.65, tessellation: 10 }, this.scene);
      ciwsBase.position.set(0, 4.92, 4.45);
      accentParts.push(ciwsBase);
      const ciwsDome = MeshBuilder.CreateSphere(`${id}_ciws_d`, { diameterX: 0.84, diameterY: 1.04, diameterZ: 0.84, segments: 10 }, this.scene);
      ciwsDome.position.set(0, 5.44, 4.45);
      spyParts.push(ciwsDome);
      const ciwsBarrel = MeshBuilder.CreateCylinder(`${id}_ciws_gun`, { diameter: 0.14, height: 1.25, tessellation: 8 }, this.scene);
      ciwsBarrel.rotation.x = Math.PI * 0.5 - 0.15;
      ciwsBarrel.position.set(0, 5.06, 5.15);
      accentParts.push(ciwsBarrel);

      // Recessed dark steel helicopter hangar roll-up door
      const hangarDoor = MeshBuilder.CreateBox(`${id}_hdoor`, { width: 3.1, height: 1.75, depth: 0.16 }, this.scene);
      hangarDoor.position.set(0, 3.45, -8.35);
      accentParts.push(hangarDoor);

      // Port (Red) & Starboard (Green) Bridge Wing Navigation Running Lights (crisp tiny emissive beacons)
      const portNavMat = new PBRMaterial(`naval_nav_p_${id}`, this.scene);
      portNavMat.albedoColor = new Color3(0.95, 0.15, 0.10);
      portNavMat.emissiveColor = new Color3(1.1, 0.14, 0.08);
      portNavMat.roughness = 0.2;
      const stbdNavMat = new PBRMaterial(`naval_nav_s_${id}`, this.scene);
      stbdNavMat.albedoColor = new Color3(0.10, 0.95, 0.35);
      stbdNavMat.emissiveColor = new Color3(0.10, 1.1, 0.35);
      stbdNavMat.roughness = 0.2;
      const pNav = MeshBuilder.CreateSphere(`${id}_nav_p`, { diameter: 0.22, segments: 6 }, this.scene);
      pNav.position.set(-2.72, 6.18, 2.85);
      pNav.material = portNavMat;
      pNav.parent = root;
      savedMaterials.set(pNav, portNavMat);
      allMeshes.push(pNav);
      const sNav = MeshBuilder.CreateSphere(`${id}_nav_s`, { diameter: 0.22, segments: 6 }, this.scene);
      sNav.position.set(2.72, 6.18, 2.85);
      sNav.material = stbdNavMat;
      sNav.parent = root;
      savedMaterials.set(sNav, stbdNavMat);
      allMeshes.push(sNav);

      // Stenciled Hull Pennant Number Plates (`51` US DDG-51 / `531` RU Steregushchiy) flush along flared forward bow!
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
        pl.position.set(sx * 2.15, 2.38, 10.1);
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
      hpadMesh.position.set(0, 2.38, -11.5);
      hpadMesh.material = hpadMat;
      hpadMesh.parent = root;
      hpadMesh.receiveShadows = true;
      savedMaterials.set(hpadMesh, hpadMat);
      allMeshes.push(hpadMesh);

      // Faction-Distinct Mainmast: US Lattice Mast w/ Cross-Bracing vs RU Steregushchiy Integrated Stealth Pyramid Mast!
      if (homeTeam === 'RU') {
        const pyrMast = this.buildSlopedPrism(`${id}_ru_pyr`, 2.25, 2.45, 0.52, 0.58, 1.95, -0.18);
        pyrMast.position.set(0, 7.15, 0.82);
        hullParts.push(pyrMast);
      } else {
        const mastBase = this.buildSlopedPrism(`${id}_mbase`, 1.32, 1.42, 0.56, 0.66, 1.60, -0.22);
        mastBase.position.set(0, 7.04, 0.72);
        hullParts.push(mastBase);
        for (const sx of [-0.55, 0.55]) {
          const brace = MeshBuilder.CreateCylinder(`${id}_mbrace_${sx}`, { diameter: 0.08, height: 1.65, tessellation: 6 }, this.scene);
          brace.position.set(sx, 7.02, 0.72);
          brace.rotation.z = sx * 0.34;
          accentParts.push(brace);
        }
      }
      const yardarm = MeshBuilder.CreateBox(`${id}_yard`, { width: 3.3, height: 0.13, depth: 0.16 }, this.scene);
      yardarm.position.set(0, 7.42, 0.62);
      accentParts.push(yardarm);

      radarNode = new TransformNode(`${id}_radar_mast`, this.scene);
      radarNode.position.set(0, 7.75, 0.52);
      radarNode.parent = root;
      const rPost = MeshBuilder.CreateCylinder(`${id}_rpost`, { diameter: 0.24, height: 0.52, tessellation: 8 }, this.scene);
      rPost.position.set(0, 0.24, 0);
      const rBar = MeshBuilder.CreateBox(`${id}_rbar`, { width: 3.15, height: 0.28, depth: 0.32 }, this.scene);
      rBar.position.set(0, 0.56, 0);
      const rMerged = Mesh.MergeMeshes([rPost, rBar], true, true, undefined, false, false)!;
      rMerged.name = `${id}_radar_merged`;
      rMerged.material = accentMat;
      rMerged.parent = radarNode;
      savedMaterials.set(rMerged, accentMat);
      allMeshes.push(rMerged);

      // Rotating Stealth-Faceted Bow Mk-45 127mm / A-190 100mm Naval Deck Gun Turret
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
