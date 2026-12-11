import {
  Color3,
  DynamicTexture,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  Vector3,
} from './babylon';
import { MATCH_DURATION_SEC, OBJECTIVES, ObjectiveDef, STARTING_TICKETS, Team } from './Config';
import { DestructionSystem } from './DestructionSystem';
import { TerrainSystem } from './TerrainSystem';

export interface ObjectiveState {
  def: ObjectiveDef;
  position: Vector3;
  owner: Team | null;
  progress: number; // +100 = full US, 0 = neutral, -100 = full RU
  usCount: number;
  ruCount: number;
  contested: boolean;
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
 * Authentic Battlefield Conquest Large Mode:
 * - 5 Physical Animated Flagpoles (grounded concrete/steel pedestals, PBR woven cloth faction banners, zero floating hoops!)
 * - Ticket Bleed when one faction holds majority of flags (3+, 4+, or 5-cap bleed!)
 * - Capture / Neutralization score rewards & Victory/Defeat triggers.
 */
export class ConquestMode {
  public objectives: ObjectiveState[] = [];
  public tickets: Record<Team, number> = { US: STARTING_TICKETS, RU: STARTING_TICKETS };
  public timeRemaining = MATCH_DURATION_SEC;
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

  /** Disposes prior flagpoles/banners and rebuilds them on the active map's 5 objectives with zero leaks! */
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
    this.timeRemaining = MATCH_DURATION_SEC;
    this.winner = null;
    this.bleedTimer = 0;
    this.buildObjectiveFlagpoles(shadowCasters);
  }

  /** Paints weathered ripstop nylon military faction flags with fabric folds & crisp emblem insignia */
  private createClothBannerTexture(faction: 'US' | 'RU' | 'NEUTRAL'): DynamicTexture {
    const W = 256;
    const H = 160;
    const tex = new DynamicTexture(`flag_cloth_tex_${faction}`, { width: W, height: H }, this.scene, true);
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;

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
        y + 13.5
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
    this.timeRemaining = MATCH_DURATION_SEC;
    this.winner = null;
    this.bleedTimer = 0;
    for (const obj of this.objectives) {
      obj.owner = obj.def.initialOwner;
      obj.progress = obj.owner === 'US' ? 100 : obj.owner === 'RU' ? -100 : 0;
      obj.usCount = 0;
      obj.ruCount = 0;
      obj.contested = false;
      this.syncFlagVisual(obj, 0);
    }
  }

  public deductTicket(team: Team, amount = 1): void {
    if (this.winner) return;
    this.tickets[team] = Math.max(0, this.tickets[team] - amount);
    if (this.tickets[team] <= 0) {
      this.winner = team === 'US' ? 'RU' : 'US';
    }
  }

  public update(
    dt: number,
    elapsedSec: number,
    combatants: CombatantPosition[],
    onCaptured: (obj: ObjectiveState, newOwner: Team, playerInside: boolean) => void
  ): ObjectiveState | null {
    if (this.winner) return null;

    this.timeRemaining = Math.max(0, this.timeRemaining - dt);
    if (this.timeRemaining <= 0) {
      this.winner = this.tickets.US >= this.tickets.RU ? 'US' : 'RU';
      return null;
    }

    let playerObjective: ObjectiveState | null = null;
    let usFlags = 0;
    let ruFlags = 0;

    for (const obj of this.objectives) {
      let us = 0;
      let ru = 0;
      let playerInside = false;

      for (const c of combatants) {
        if (!c.alive) continue;
        const d = Math.hypot(c.position.x - obj.def.x, c.position.z - obj.def.z);
        if (d <= obj.def.radius) {
          if (c.team === 'US') us++;
          else ru++;
          if (c.isPlayer) playerInside = true;
        }
      }

      obj.usCount = us;
      obj.ruCount = ru;
      obj.contested = us > 0 && ru > 0;
      if (playerInside) playerObjective = obj;

      const diff = us - ru;
      if (diff !== 0) {
        // Authentic Conquest capture speed scaled by troop advantage (max 3x cap rate)
        const rate = Math.sign(diff) * (10 + Math.min(3, Math.abs(diff) - 1) * 5.5);
        const prevOwner = obj.owner;
        obj.progress = Math.max(-100, Math.min(100, obj.progress + rate * dt));

        if (obj.progress >= 100 && prevOwner !== 'US') {
          obj.owner = 'US';
          onCaptured(obj, 'US', playerInside);
        } else if (obj.progress <= -100 && prevOwner !== 'RU') {
          obj.owner = 'RU';
          onCaptured(obj, 'RU', playerInside);
        } else if (Math.abs(obj.progress) < 8 && prevOwner !== null) {
          obj.owner = null;
        }
      }

      if (obj.owner === 'US') usFlags++;
      else if (obj.owner === 'RU') ruFlags++;

      this.syncFlagVisual(obj, elapsedSec);
    }

    // Majority Ticket Bleed (Classic Battlefield Conquest!)
    const flagDiff = usFlags - ruFlags;
    if (flagDiff !== 0) {
      this.bleedTimer += dt * Math.abs(flagDiff) * 0.42;
      if (this.bleedTimer >= 1.0) {
        const drop = Math.floor(this.bleedTimer);
        this.bleedTimer -= drop;
        this.deductTicket(flagDiff > 0 ? 'RU' : 'US', drop);
      }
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
