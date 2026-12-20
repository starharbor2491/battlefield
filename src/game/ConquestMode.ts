import {
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  Vector3,
  VertexBuffer,
  getCanvas2DContext,
} from './babylon';
import { islandEllipseNormSq } from './CombatInvariants';
import { IslandDef, OBJECTIVES, ObjectiveDef, STARTING_TICKETS, Team } from './Config';
import { DestructionSystem } from './DestructionSystem';
import { stepObjectiveCapture, stepTicketBleed } from './GamePhaseMachine';
import { TerrainSystem } from './TerrainSystem';

export interface ObjectiveState {
  def: ObjectiveDef;
  position: Vector3;
  owner: Team | null;
  progress: number; // +100 = full US, 0 = neutral, -100 = full RU
  usCount: number;
  ruCount: number;
  contested: boolean;
  obliterated?: boolean;
  flagMesh: Mesh;
  flagMat: PBRMaterial;
  flagFactionVisual: 'US' | 'RU' | 'NEUTRAL';
  beaconMat: StandardMaterial;
  poleBaseY: number;
}

export interface CombatantPosition {
  team: Team;
  position: Vector3;
  alive: boolean;
  isPlayer: boolean;
}

/**
 * Battlefield Conquest Large Mode (Endless):
 * - Physical animated flagpoles across all map objectives (A–G)
 * - Continuous ticket tracking, capture/neutralization scoring, and never-ending combat.
 */
export class ConquestMode {
  public objectives: ObjectiveState[] = [];
  public tickets: Record<Team, number> = { US: STARTING_TICKETS, RU: STARTING_TICKETS };
  public timeRemaining = 0;
  public winner: Team | null = null;
  private bleedTimer = 0;

  private flagTexUS!: DynamicTexture;
  private flagTexRU!: DynamicTexture;
  private flagTexNeutral!: DynamicTexture;
  private ownedMeshes: Mesh[] = [];
  private ownedMaterials: { dispose: (forceDisposeEffect?: boolean, forceDisposeTextures?: boolean) => void }[] = [];

  constructor(
    private scene: Scene,
    private terrain: TerrainSystem,
    shadowCasters: Mesh[],
    private destruction?: DestructionSystem
  ) {
    this.flagTexUS = this.createClothBannerTexture('US');
    this.flagTexRU = this.createClothBannerTexture('RU');
    this.flagTexNeutral = this.createClothBannerTexture('NEUTRAL');
    this.buildObjectiveFlagpoles(shadowCasters);
  }

  /** Disposes prior flagpoles/banners and rebuilds them on the active map's objectives. */
  public rebuildForActiveMap(shadowCasters: Mesh[]): void {
    for (const m of this.ownedMeshes) {
      if (m && !m.isDisposed()) m.dispose(false, false);
    }
    this.ownedMeshes.length = 0;
    for (const mat of this.ownedMaterials) {
      try {
        mat.dispose(false, false);
      } catch {
        // ignore
      }
    }
    this.ownedMaterials.length = 0;
    this.objectives.length = 0;
    this.tickets = { US: STARTING_TICKETS, RU: STARTING_TICKETS };
    this.timeRemaining = 0;
    this.winner = null;
    this.bleedTimer = 0;
    this.buildObjectiveFlagpoles(shadowCasters);
  }

  private createClothBannerTexture(faction: 'US' | 'RU' | 'NEUTRAL'): DynamicTexture {
    const W = 256;
    const H = 160;
    const tex = new DynamicTexture(`flag_cloth_tex_${faction}`, { width: W, height: H }, this.scene, true);
    const ctx = getCanvas2DContext(tex);

    if (faction === 'US') {
      // Tactical US Coalition Navy/Slate Blue banner with crisp stripes & white military star
      ctx.fillStyle = '#1b496e';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#256696';
      ctx.fillRect(0, 26, W, 24);
      ctx.fillRect(0, 110, W, 24);
      ctx.fillStyle = '#12314c';
      ctx.fillRect(0, 0, 22, H); // Reinforced canvas hoist sleeve
      // Tactical white 5-point star + chevron
      ctx.fillStyle = '#d8e8f5';
      this.drawStar(ctx, 134, 80, 5, 34, 14);
      ctx.strokeStyle = 'rgba(216, 232, 245, 0.72)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(134, 80, 44, 0, Math.PI * 2);
      ctx.stroke();
    } else if (faction === 'RU') {
      // Weathered RU Spetsnaz Crimson-Maroon banner with tactical dark bars & ochre-red star
      ctx.fillStyle = '#6e211b';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#471512';
      ctx.fillRect(0, 0, W, 28);
      ctx.fillRect(0, 132, W, 28);
      ctx.fillStyle = '#2b1210';
      ctx.fillRect(0, 0, 22, H);
      ctx.fillStyle = '#e2b878';
      this.drawStar(ctx, 134, 80, 5, 36, 15);
      ctx.fillStyle = '#8b241c';
      this.drawStar(ctx, 134, 80, 5, 25, 10);
    } else {
      // Neutral Contested Objective banner — matte tactical slate-charcoal with weathered white diamond crest
      ctx.fillStyle = '#47505a';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#363e47';
      ctx.fillRect(0, 0, 22, H);
      ctx.fillRect(0, 0, W, 18);
      ctx.fillRect(0, 142, W, 18);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(134, 34);
      ctx.lineTo(180, 80);
      ctx.lineTo(134, 126);
      ctx.lineTo(88, 80);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = 'rgba(203, 213, 225, 0.24)';
      ctx.fill();
    }

    // Subtle wind-ripple cloth folds & battlefield grime shading
    for (let x = 0; x < W; x += 2) {
      const wave = Math.sin((x / W) * Math.PI * 5.0 + 0.6) * 0.5 + 0.5;
      ctx.fillStyle = wave > 0.5 ? `rgba(255,255,255,${(wave - 0.5) * 0.14})` : `rgba(0,0,0,${(0.5 - wave) * 0.26})`;
      ctx.fillRect(x, 0, 2, H);
    }
    // Fine ripstop weave crosshatch
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 8) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 8) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    // Weathered darkened fly-edge
    const grime = ctx.createLinearGradient(0, 0, W, 0);
    grime.addColorStop(0.0, 'rgba(0,0,0,0.22)');
    grime.addColorStop(0.15, 'rgba(0,0,0,0.0)');
    grime.addColorStop(0.82, 'rgba(0,0,0,0.04)');
    grime.addColorStop(1.0, 'rgba(18,16,14,0.34)');
    ctx.fillStyle = grime;
    ctx.fillRect(0, 0, W, H);

    tex.update();
    return tex;
  }

  private drawStar(ctx: CanvasRenderingContext2D, cx: number, cy: number, spikes: number, outerR: number, innerR: number): void {
    let rot = -Math.PI * 0.5;
    const step = Math.PI / spikes;
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerR);
    for (let i = 0; i < spikes; i++) {
      ctx.lineTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
      rot += step;
      ctx.lineTo(cx + Math.cos(rot) * innerR, cy + Math.sin(rot) * innerR);
      rot += step;
    }
    ctx.closePath();
    ctx.fill();
  }

  private buildObjectiveFlagpoles(shadowCasters: Mesh[]): void {
    void shadowCasters;
    const poleMat = new PBRMaterial('flagpole_steel', this.scene);
    poleMat.albedoColor = new Color3(0.42, 0.45, 0.48);
    poleMat.metallic = 0.72;
    poleMat.roughness = 0.44;
    poleMat.environmentIntensity = 0.85;
    this.ownedMaterials.push(poleMat);

    const plinthMat = new PBRMaterial('flagpole_plinth', this.scene);
    plinthMat.albedoColor = new Color3(0.24, 0.235, 0.225);
    plinthMat.metallic = 0.04;
    plinthMat.roughness = 0.94;
    plinthMat.environmentIntensity = 0.54;
    plinthMat.maxSimultaneousLights = 2;
    this.ownedMaterials.push(plinthMat);

    const plinthParts: Mesh[] = [];
    const poleParts: Mesh[] = [];

    for (const def of OBJECTIVES) {
      // Side-mount Sector C flagpole neatly off the central roadway so tanks roar straight through!
      const px = def.id === 'C' ? def.x + Math.sin(0.22) * 5.05 : def.x;
      const pz = def.id === 'C' ? def.z + Math.cos(0.22) * 5.05 : def.z;
      const y = this.terrain.getHeightAt(px, pz);

      // Grounded military concrete pedestal embedded 1m into ground
      const isBridge = def.id === 'C';
      const plinth = MeshBuilder.CreateCylinder(
        `flag_plinth_${def.id}`,
        { diameterTop: isBridge ? 1.15 : 2.0, diameterBottom: isBridge ? 1.45 : 2.6, height: 1.5, tessellation: 8 },
        this.scene
      );
      plinth.position.set(px, y - 0.15, pz);
      plinth.material = plinthMat;
      plinthParts.push(plinth);

      this.destruction?.addCylinderCollider(
        `flag_plinth_col_${def.id}`,
        px,
        pz,
        isBridge ? 0.72 : 1.18,
        y - 0.5,
        y + 1.15
      );
      this.destruction?.addCylinderCollider(
        `flag_pole_col_${def.id}`,
        px,
        pz,
        0.22,
        y + 1.15,
        y + 13.0
      );

      // 13-meter brushed steel military flagpole
      const pole = MeshBuilder.CreateCylinder(
        `flag_pole_${def.id}`,
        { diameterTop: 0.14, diameterBottom: 0.24, height: 13.2, tessellation: 10 },
        this.scene
      );
      pole.position.set(px, y + 6.4, pz);
      pole.material = poleMat;
      poleParts.push(pole);

      // Subtle low-profile painted steel tactical collar on top of concrete plinth (zero glowing neon Tron disc!)
      const beacon = MeshBuilder.CreateTorus(
        `flag_beacon_${def.id}`,
        { diameter: isBridge ? 0.96 : 1.72, thickness: 0.065, tessellation: 16 },
        this.scene
      );
      beacon.position.set(px, y + 0.60, pz);
      const beaconMat = new StandardMaterial(`flag_beacon_mat_${def.id}`, this.scene);
      beaconMat.diffuseColor = new Color3(0.20, 0.22, 0.24);
      beaconMat.specularColor = Color3.Black();
      beacon.material = beaconMat;
      beacon.isPickable = false;
      beacon.freezeWorldMatrix();
      this.ownedMeshes.push(beacon);
      this.ownedMaterials.push(beaconMat);

      // PBR Sculpted Wind-Rippled Cloth Flag Banner anchored cleanly on the flagpole hoist edge (0 extra draw calls!)
      const flagW = 3.6;
      const flagH = 2.1;
      const segX = 8;
      const topRow: Vector3[] = [];
      const midRow: Vector3[] = [];
      const botRow: Vector3[] = [];
      for (let s = 0; s <= segX; s++) {
        const t = s / segX;
        const fx = t * flagW;
        const amp = Math.pow(t, 1.15) * 0.26;
        const zWave = Math.sin(t * Math.PI * 2.3) * amp;
        const droop = -t * t * 0.14;
        topRow.push(new Vector3(fx, flagH * 0.5 + droop, zWave));
        midRow.push(new Vector3(fx, droop * 1.15, zWave * 1.18 + Math.sin(t * Math.PI * 3.1) * amp * 0.25));
        botRow.push(new Vector3(fx, -flagH * 0.5 + droop * 1.35, zWave * 0.95));
      }
      const flag = MeshBuilder.CreateRibbon(
        `flag_cloth_${def.id}`,
        { pathArray: [topRow, midRow, botRow], sideOrientation: Mesh.DOUBLESIDE },
        this.scene
      );
      const flagMat = new PBRMaterial(`flag_pbr_${def.id}`, this.scene);
      flagMat.albedoTexture = this.flagTexNeutral;
      flagMat.albedoColor = new Color3(0.86, 0.86, 0.86);
      flagMat.metallic = 0.0;
      flagMat.roughness = 0.94;
      flagMat.environmentIntensity = 0.58;
      flagMat.backFaceCulling = false;
      flag.material = flagMat;
      flag.position.set(px + 0.08, y + 11.4, pz);
      flag.isPickable = false;
      this.ownedMeshes.push(flag);
      this.ownedMaterials.push(flagMat);

      const initProg = def.initialOwner === 'US' ? 100 : def.initialOwner === 'RU' ? -100 : 0;
      const state: ObjectiveState = {
        def,
        position: new Vector3(def.x, y, def.z),
        owner: def.initialOwner,
        progress: initProg,
        usCount: 0,
        ruCount: 0,
        contested: false,
        flagMesh: flag,
        flagMat,
        flagFactionVisual: 'NEUTRAL',
        beaconMat,
        poleBaseY: y,
      };
      this.syncFlagVisual(state, 0);
      this.objectives.push(state);
    }

    const mergedPlinths = Mesh.MergeMeshes(plinthParts, true, true, undefined, false, false);
    if (mergedPlinths) {
      mergedPlinths.name = 'objective_plinths_merged';
      mergedPlinths.material = plinthMat;
      mergedPlinths.receiveShadows = true;
      mergedPlinths.freezeWorldMatrix();
      this.ownedMeshes.push(mergedPlinths);
    }
    const mergedPoles = Mesh.MergeMeshes(poleParts, true, true, undefined, false, false);
    if (mergedPoles) {
      mergedPoles.name = 'objective_poles_merged';
      mergedPoles.material = poleMat;
      mergedPoles.freezeWorldMatrix();
      this.ownedMeshes.push(mergedPoles);
    }
  }

  public reset(): void {
    this.tickets = { US: STARTING_TICKETS, RU: STARTING_TICKETS };
    this.timeRemaining = 0;
    this.winner = null;
    this.bleedTimer = 0;
    for (const obj of this.objectives) {
      obj.owner = obj.def.initialOwner;
      obj.progress = obj.owner === 'US' ? 100 : obj.owner === 'RU' ? -100 : 0;
      obj.usCount = 0;
      obj.ruCount = 0;
      obj.contested = false;
      obj.obliterated = false;
      obj.flagMesh.setEnabled(true);
      this.syncFlagVisual(obj, 0);
    }
    for (let i = 0; i < this.ownedMeshes.length; i++) {
      this.ownedMeshes[i].setEnabled(true);
    }
  }

  /** Permanently destroys objective flagpoles, plinths, and beacons standing on a nuked island. */
  public obliterateIsland(isl: IslandDef): void {
    for (let i = 0; i < this.objectives.length; i++) {
      const obj = this.objectives[i];
      if (islandEllipseNormSq(obj.def.x, obj.def.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
        obj.obliterated = true;
        obj.owner = null;
        obj.progress = 0;
        obj.usCount = 0;
        obj.ruCount = 0;
        obj.contested = false;
        obj.flagMesh.setEnabled(false);
      }
    }
    // Collapse vertices of merged flagpoles/plinths/beacons inside the obliterated island so nothing floats over the caldera!
    for (let i = 0; i < this.ownedMeshes.length; i++) {
      const m = this.ownedMeshes[i];
      if (!m || m.isDisposed()) continue;
      if (m.name.startsWith('flag_beacon_')) {
        if (islandEllipseNormSq(m.position.x, m.position.z, isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
          m.setEnabled(false);
        }
        continue;
      }
      if (m.name === 'objective_poles_merged' || m.name === 'objective_plinths_merged') {
        const rawPos = m.getVerticesData(VertexBuffer.PositionKind);
        if (!rawPos || rawPos.length < 9) continue;
        const pos = new Float32Array(rawPos);
        let changed = false;
        for (let vi = 0; vi < pos.length; vi += 3) {
          if (islandEllipseNormSq(pos[vi], pos[vi + 2], isl.x, isl.z, isl.rx, isl.rz, isl.rot, 1.2) < 1.0) {
            pos[vi + 1] = -999;
            changed = true;
          }
        }
        if (changed) {
          m.setVerticesData(VertexBuffer.PositionKind, pos, true);
        }
      }
    }
  }

  public deductTicket(team: Team, amount = 1): void {
    this.tickets[team] = Math.max(0, this.tickets[team] - amount);
  }

  public update(
    dt: number,
    elapsedSec: number,
    combatants: CombatantPosition[],
    onCaptured: (obj: ObjectiveState, newOwner: Team, playerInside: boolean) => void
  ): ObjectiveState | null {
    // Endless Conquest match: clock counts up continuously and match never terminates!
    this.timeRemaining += dt;

    let playerObjective: ObjectiveState | null = null;
    let usFlags = 0;
    let ruFlags = 0;

    for (let oi = 0; oi < this.objectives.length; oi++) {
      const obj = this.objectives[oi];
      if (obj.obliterated) continue;
      let us = 0;
      let ru = 0;
      let playerInside = false;
      const ox = obj.def.x;
      const oz = obj.def.z;
      const radSq = obj.def.radius * obj.def.radius;

      for (let ci = 0; ci < combatants.length; ci++) {
        const c = combatants[ci];
        if (!c.alive) continue;
        const dy = c.position.y - obj.position.y;
        if (dy < -5.5 || dy > 26.0) continue;
        const dx = c.position.x - ox;
        const dz = c.position.z - oz;
        if (dx * dx + dz * dz <= radSq) {
          if (c.team === 'US') us++;
          else ru++;
          if (c.isPlayer) playerInside = true;
        }
      }

      obj.usCount = us;
      obj.ruCount = ru;
      if (playerInside) playerObjective = obj;

      const cap = stepObjectiveCapture(obj.progress, obj.owner, us, ru, dt);
      obj.contested = cap.contested;
      obj.progress = cap.progress;
      obj.owner = cap.owner;
      if (cap.capturedBy) {
        onCaptured(obj, cap.capturedBy, playerInside);
      }

      if (obj.owner === 'US') usFlags++;
      else if (obj.owner === 'RU') ruFlags++;

      this.syncFlagVisual(obj, elapsedSec);
    }

    const bleed = stepTicketBleed(this.bleedTimer, usFlags, ruFlags, dt);
    this.bleedTimer = bleed.bleedTimer;
    if (bleed.loserTeam && bleed.ticketsLost > 0) {
      this.deductTicket(bleed.loserTeam, bleed.ticketsLost);
    }

    return playerObjective;
  }

  private static readonly BEACON_US = Color3.FromHexString('#38bdf8').scale(0.18);
  private static readonly BEACON_RU = Color3.FromHexString('#ff5a36').scale(0.18);
  private static readonly BEACON_NEUTRAL = Color3.FromHexString('#94a3b8').scale(0.14);
  private static readonly BEACON_CONTEST_A = Color3.FromHexString('#fbbf24').scale(0.32);
  private static readonly BEACON_CONTEST_B = Color3.FromHexString('#ff5a36').scale(0.32);

  private syncFlagVisual(obj: ObjectiveState, elapsedSec: number): void {
    // Flag slides smoothly up/down the 12.5m pole based on |progress|
    const heightFrac = Math.abs(obj.progress) / 100;
    obj.flagMesh.position.y = obj.poleBaseY + 3.2 + heightFrac * 8.2;
    // Natural wind flutter anchored at the flagpole hoist edge
    obj.flagMesh.rotation.y = 0.25 + Math.sin(elapsedSec * 3.2 + obj.def.x) * 0.18;

    const targetFaction: 'US' | 'RU' | 'NEUTRAL' =
      obj.progress > 15 ? 'US' : obj.progress < -15 ? 'RU' : 'NEUTRAL';
    if (obj.flagFactionVisual !== targetFaction) {
      obj.flagFactionVisual = targetFaction;
      obj.flagMat.albedoTexture =
        targetFaction === 'US'
          ? this.flagTexUS
          : targetFaction === 'RU'
          ? this.flagTexRU
          : this.flagTexNeutral;
    }

    if (obj.contested) {
      obj.beaconMat.emissiveColor.copyFrom(
        Math.sin(elapsedSec * 9) > 0 ? ConquestMode.BEACON_CONTEST_A : ConquestMode.BEACON_CONTEST_B
      );
    } else {
      obj.beaconMat.emissiveColor.copyFrom(
        targetFaction === 'US'
          ? ConquestMode.BEACON_US
          : targetFaction === 'RU'
          ? ConquestMode.BEACON_RU
          : ConquestMode.BEACON_NEUTRAL
      );
    }
  }
}
