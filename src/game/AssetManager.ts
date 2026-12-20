import {
  AbstractMesh,
  AnimationGroup,
  AssetContainer,
  Color3,
  DynamicTexture,
  InstancedMesh,
  Material,
  Matrix,
  Mesh,
  Node,
  PBRMaterial,
  Quaternion,
  Scene,
  SceneLoader,
  StandardMaterial,
  Texture,
  TransformNode,
  Vector3,
  VertexBuffer,
  getCanvas2DContext,
} from './babylon';
import '@babylonjs/loaders/glTF';

export interface InstantiatedAsset {
  root: TransformNode;
  meshes: AbstractMesh[];
  animationGroups: AnimationGroup[];
}

export interface LoadedPBRTextures {
  grassDiff: Texture;
  grassNor: Texture;
  mudDiff: Texture;
  mudNor: Texture;
  asphaltDiff: Texture;
  asphaltNor: Texture;
  concreteDiff: Texture;
  concreteNor: Texture;
  brickDiff: Texture;
  brickNor: Texture;
  armorDiff: Texture;
  armorNor: Texture;
  armorRough: Texture;
  steelDiff: Texture;
  steelNor: Texture;
  steelRough: Texture;
  barkDiff: Texture;
  barkNor: Texture;
  cliffDiff: Texture;
  cliffNor: Texture;
  fabricNor: Texture;
}

const BOOT_MODEL_MANIFEST: Record<string, string> = {
  soldier_us: './models/soldier_us.glb',
  tank_us: './models/tank_us.glb',
  tank_ru: './models/tank_ru.glb',
  jeep_us: './models/jeep_us.glb',
  jeep_ru: './models/jeep_ru.glb',
  truck: './models/truck.glb',
  heli_us: './models/heli_us.glb',
  heli_ru: './models/heli_ru.glb',
  jet_f15: './models/jet_f15.glb',
  boat_patrol: './models/boat_patrol.glb',
  warship: './models/warship.glb',
  submarine: './models/submarine.glb',
  icbm_carrier: './models/icbm_carrier.glb',
  drone_mothership: './models/drone_mothership.glb',
  fpv_drone: './models/fpv_drone.glb',
  weapon_rocket: './models/weapon_rocket.glb',
  weapon_grenade: './models/weapon_grenade.glb',
  ph_barrier: './models/ph/concrete_road_barrier/concrete_road_barrier_1k.gltf',
  ph_crate: './models/ph/wooden_military_crate/wooden_military_crate_1k.gltf',
  ph_barrel: './models/ph/Barrel_01/Barrel_01_1k.gltf',
  ph_boulder: './models/ph/rock_09/rock_09_1k.gltf',
  ph_rock: './models/ph/rock_07/rock_07_1k.gltf',
};

/** First-person weapon & deployable gadget GLBs (~8.8 MB) streamed in background right after MENU appears (0 quality loss!) */
const DEFERRED_MODEL_MANIFEST: Record<string, string> = {
  weapon_ar: './models/weapon_ar.glb',
  weapon_smg: './models/weapon_smg.glb',
  weapon_lmg: './models/weapon_lmg.glb',
  weapon_sniper: './models/weapon_sniper.glb',
  weapon_pistol: './models/weapon_pistol.glb',
  weapon_rpg: './models/weapon_rpg.glb',
  weapon_holo: './models/weapon_holo.glb',
  prop_ammo_box: './models/prop_ammo_box.glb',
  prop_medkit: './models/prop_medkit.glb',
  prop_radio: './models/prop_radio.glb',
};

/** Exact verified rotY aligning each Sketchfab/CC0 weapon & vehicle nose/bow cleanly down +Z */
export const VERIFIED_MODEL_ROTY: Record<string, number> = {
  tank_us: 0,
  tank_ru: Math.PI * 0.5,
  jeep_us: 0,
  jeep_ru: 0,
  heli_us: Math.PI * 0.5,
  heli_ru: 0,
  jet_f15: Math.PI,
  boat_patrol: 0,
  warship: 0,
  submarine: 0,
  icbm_carrier: 0,
  drone_mothership: Math.PI,
  fpv_drone: 0,
  truck: 0,
  weapon_ar: Math.PI,
  weapon_smg: 0,
  weapon_lmg: 0,
  weapon_sniper: 0,
  weapon_pistol: -Math.PI * 0.5,
  weapon_rpg: Math.PI,
};

export class AssetManager {
  private containers = new Map<string, AssetContainer>();
  private containerMaterials = new Set<Material>();
  private containerTextures = new Set<unknown>();
  private inFlight = new Map<string, Promise<void>>();
  private deferredPromise: Promise<void> | null = null;
  private deferredComplete = false;
  private graniteRockTex: DynamicTexture | null = null;
  public textures!: LoadedPBRTextures;
  public loadedCount = 0;
  public totalCount = Object.keys(BOOT_MODEL_MANIFEST).length + Object.keys(DEFERRED_MODEL_MANIFEST).length;

  constructor(private scene: Scene) {}

  /** Generates a single cached weathered grey-slate Caucasus granite albedo texture with subtle moss flecks. */
  private getGraniteRockTexture(): DynamicTexture {
    if (this.graniteRockTex) return this.graniteRockTex;
    const tex = new DynamicTexture('bf_caucasus_granite_diff', 256, this.scene, true);
    const ctx = getCanvas2DContext(tex);
    ctx.fillStyle = '#6f7370';
    ctx.fillRect(0, 0, 256, 256);
    let s = 88421;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 900; i++) {
      const px = rnd() * 256;
      const py = rnd() * 256;
      const w = 3 + rnd() * 16;
      const h = 3 + rnd() * 12;
      const r = rnd();
      if (r < 0.42) {
        ctx.fillStyle = `rgba(68, 72, 70, ${0.16 + rnd() * 0.22})`;
      } else if (r < 0.78) {
        ctx.fillStyle = `rgba(148, 152, 146, ${0.12 + rnd() * 0.18})`;
      } else if (r < 0.90) {
        ctx.fillStyle = `rgba(42, 45, 44, ${0.18 + rnd() * 0.24})`;
      } else {
        ctx.fillStyle = `rgba(74, 88, 62, ${0.14 + rnd() * 0.16})`;
      }
      ctx.fillRect(px, py, w, h);
    }
    ctx.strokeStyle = 'rgba(34, 37, 36, 0.28)';
    ctx.lineWidth = 1.2;
    for (let c = 0; c < 22; c++) {
      let cx = rnd() * 256;
      let cy = rnd() * 256;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      for (let k = 0; k < 5; k++) {
        cx += (rnd() - 0.3) * 26;
        cy += (rnd() - 0.5) * 14;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }
    tex.update();
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    this.graniteRockTex = tex;
    return tex;
  }

  private loadModel(key: string, url: string): Promise<void> {
    if (this.containers.has(key)) return Promise.resolve();
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const p = (async () => {
      try {
        const lastSlash = url.lastIndexOf('/');
        const rootUrl = url.slice(0, lastSlash + 1);
        const filename = url.slice(lastSlash + 1);
        const container = await SceneLoader.LoadAssetContainerAsync(rootUrl, filename, this.scene);
        for (const cam of container.cameras.slice()) cam.dispose();
        container.cameras.length = 0;
        for (const lgt of container.lights.slice()) lgt.dispose();
        container.lights.length = 0;
        this.upgradeMaterials(key, container);
        if (key === 'soldier_us') {
          const stripRe = /thumb|index|middle|ring|pinky|toe/i;
          for (const ag of container.animationGroups) {
            const toStrip = ag.targetedAnimations.filter((ta) => stripRe.test(ta.target?.name ?? ''));
            for (let ti = 0; ti < toStrip.length; ti++) {
              ag.removeTargetedAnimation(toStrip[ti].animation);
            }
          }
        }
        for (const cm of container.materials) {
          this.containerMaterials.add(cm);
        }
        for (const ct of container.textures) {
          this.containerTextures.add(ct);
        }
        this.containers.set(key, container);
        this.loadedCount++;
      } catch (err) {
        console.warn(`[AssetManager] Failed loading ${key} (${url}):`, err);
      } finally {
        this.inFlight.delete(key);
      }
    })();
    this.inFlight.set(key, p);
    return p;
  }

  public isContainerMaterial(mat: Material): boolean {
    return this.containerMaterials.has(mat);
  }

  public isContainerTexture(tex: unknown): boolean {
    return this.containerTextures.has(tex);
  }

  public async loadAll(onProgress?: (pct: number, label: string) => void): Promise<void> {
    this.textures = {
      grassDiff: this.loadTex('./textures/grass_diff.jpg'),
      grassNor: this.loadTex('./textures/grass_nor.jpg'),
      mudDiff: this.loadTex('./textures/mud_diff.jpg'),
      mudNor: this.loadTex('./textures/mud_nor.jpg'),
      asphaltDiff: this.loadTex('./textures/asphalt_diff.jpg'),
      asphaltNor: this.loadTex('./textures/asphalt_nor.jpg'),
      concreteDiff: this.loadTex('./textures/concrete_diff.jpg'),
      concreteNor: this.loadTex('./textures/concrete_nor.jpg'),
      brickDiff: this.loadTex('./textures/brick_diff.jpg'),
      brickNor: this.loadTex('./textures/brick_nor.jpg'),
      armorDiff: this.loadTex('./textures/armor_diff.jpg'),
      armorNor: this.loadTex('./textures/armor_nor.jpg'),
      armorRough: this.loadTex('./textures/armor_rough.jpg'),
      steelDiff: this.loadTex('./textures/steel_diff.jpg'),
      steelNor: this.loadTex('./textures/steel_nor.jpg'),
      steelRough: this.loadTex('./textures/steel_rough.jpg'),
      barkDiff: this.loadTex('./textures/bark_diff.jpg'),
      barkNor: this.loadTex('./textures/bark_nor.jpg'),
      cliffDiff: this.loadTex('./textures/cliff_diff.jpg'),
      cliffNor: this.loadTex('./textures/cliff_nor.jpg'),
      fabricNor: this.loadTex('./textures/fabric_nor.jpg'),
    };

    const entries = Object.entries(BOOT_MODEL_MANIFEST);
    let done = 0;
    await Promise.all(
      entries.map(async ([key, url]) => {
        await this.loadModel(key, url);
        done++;
        onProgress?.(Math.round((done / entries.length) * 75) + 10, `LOADING 3D ASSET: ${key.toUpperCase()}`);
      })
    );
  }

  /** Streams deferred weapon & gadget GLBs in background without blocking initial MENU render. */
  public startDeferredLoad(): Promise<void> {
    if (this.deferredComplete) return Promise.resolve();
    if (!this.deferredPromise) {
      const entries = Object.entries(DEFERRED_MODEL_MANIFEST);
      this.deferredPromise = Promise.all(entries.map(([key, url]) => this.loadModel(key, url))).then(() => {
        this.deferredComplete = true;
      });
    }
    return this.deferredPromise;
  }

  public ensureDeferredLoaded(): Promise<void> {
    return this.startDeferredLoad();
  }

  public isDeferredLoaded(): boolean {
    return this.deferredComplete;
  }

  /** Lazily loads an on-demand optional GLB (e.g. kei_key.glb for the Jupiter 2011 space ship easter egg). */
  public async loadOptionalModel(key: string, url: string): Promise<boolean> {
    if (this.containers.has(key)) return true;
    await this.loadModel(key, url);
    return this.containers.has(key);
  }

  private loadTex(url: string): Texture {
    const tex = new Texture(url, this.scene, false, true, Texture.TRILINEAR_SAMPLINGMODE);
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
    const maxAniso = this.scene.getEngine().getCaps().maxAnisotropy || 1;
    tex.anisotropicFilteringLevel = Math.min(8, maxAniso);
    return tex;
  }

  /**
   * Calibrates Sketchfab & Poly Haven PBR materials into cohesive, war-torn Battlefield lighting
   * while PRESERVING genuine Sketchfab PBR albedo/normal/roughness textures!
   */
  private upgradeMaterials(key: string, container: AssetContainer): void {
    const isWeapon = key.startsWith('weapon_') || key === 'prop_ammo_box';
    const isVehicle =
      key.startsWith('tank_') ||
      key.startsWith('jeep_') ||
      key.startsWith('heli_') ||
      key === 'truck' ||
      key === 'icbm_carrier' ||
      key === 'jet_f15' ||
      key === 'boat_patrol' ||
      key === 'warship' ||
      key === 'drone_mothership' ||
      key === 'submarine';
    const isBuilding = key.startsWith('env_building');

    for (const mat of container.materials) {
      if (mat instanceof PBRMaterial) {
        const mName = (mat.name ?? '').toLowerCase();
        if (key === 'weapon_holo' && mName.includes('lens')) {
          mat.unlit = true;
          mat.albedoColor = new Color3(0.05, 0.14, 0.17);
          mat.emissiveColor = Color3.Black();
          mat.alpha = 0.05;
          mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
          mat.metallic = 0.0;
          mat.roughness = 0.12;
          mat.environmentIntensity = 0.0;
          mat.backFaceCulling = false;
          mat.needDepthPrePass = false;
          mat.disableDepthWrite = true;
          continue;
        }
        if (key === 'weapon_holo' && mName.includes('reticle')) {
          mat.unlit = true;
          mat.albedoColor = new Color3(1.0, 0.14, 0.06);
          mat.emissiveColor = new Color3(1.0, 0.16, 0.06);
          mat.alpha = 0.96;
          mat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
          mat.backFaceCulling = false;
          continue;
        }

        if (isWeapon) {
          mat.unlit = false;
          mat.emissiveColor = Color3.Black();
          if (mat.albedoTexture) {
            // Preserve genuine Sketchfab PBR weapon textures! Calibrate exposure so dark steel reads crisply.
            mat.albedoColor = new Color3(1.0, 1.0, 1.0);
            mat.metallic = Math.min(mat.metallic ?? 0.35, 0.52);
            mat.roughness = Math.max(mat.roughness ?? 0.55, 0.38);
            mat.environmentIntensity = 0.72;
          } else {
            const c = mat.albedoColor ?? new Color3(0.15, 0.16, 0.18);
            const lum = c.r * 0.30 + c.g * 0.59 + c.b * 0.11;
            mat.albedoColor = new Color3(
              Math.max(0.08, Math.min(0.24, lum * 0.74 + c.r * 0.14)),
              Math.max(0.085, Math.min(0.25, lum * 0.76 + c.g * 0.14)),
              Math.max(0.095, Math.min(0.27, lum * 0.80 + c.b * 0.14))
            );
            if (!mat.bumpTexture && this.textures?.steelNor) {
              mat.bumpTexture = this.textures.steelNor;
              mat.bumpTexture.level = 0.30;
            }
            mat.metallic = 0.24;
            mat.roughness = 0.68;
            mat.specularIntensity = 0.26;
            mat.environmentIntensity = 0.48;
          }
          mat.backFaceCulling = false;
        } else if (isBuilding) {
          const c = mat.albedoColor ?? new Color3(0.56, 0.53, 0.48);
          const lum = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
          const desat = new Color3(
            lum * 0.80 + c.r * 0.20,
            lum * 0.82 + c.g * 0.18,
            lum * 0.84 + c.b * 0.16
          );
          mat.albedoColor = new Color3(desat.r * 0.64, desat.g * 0.60, desat.b * 0.54);
          if (!mat.bumpTexture && this.textures?.concreteNor) {
            mat.bumpTexture = this.textures.concreteNor;
            mat.bumpTexture.level = 0.52;
          }
          mat.metallic = 0.02;
          mat.roughness = 0.94;
          mat.environmentIntensity = 0.62;
        } else if (isVehicle) {
          // Preserve genuine Sketchfab CC-BY vehicle textures & decals with balanced CARC military PBR response!
          mat.backFaceCulling = false;
          mat.unlit = false;
          const isGlass = mName.includes('glass') || mName.includes('mirror') || mName.includes('window');
          if (isGlass) {
            mat.metallic = 0.22;
            mat.roughness = 0.18;
            mat.environmentIntensity = 0.92;
          } else {
            // Fix GLB exporters (e.g. RU GAZ-2975 Tigr) that mark solid armored hulls as alphaMode: BLEND without depth writes!
            if (mat.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHABLEND) {
              mat.transparencyMode = PBRMaterial.PBRMATERIAL_OPAQUE;
              mat.alpha = 1.0;
            }
            mat.metallic = Math.min(mat.metallic ?? 0.28, 0.48);
            mat.roughness = Math.max(mat.roughness ?? 0.64, 0.46);
            mat.environmentIntensity = key === 'heli_ru' ? 1.45 : key === 'heli_us' || key === 'truck' ? 1.18 : 0.90;
            if ((key === 'heli_ru' || key === 'heli_us' || key === 'truck') && mat.albedoColor) {
              // Lift crushed charcoal/olive hulls (Apache, Mi-28N, Supply Truck) so panel lines & camouflage read crisply!
              const boost = key === 'truck' ? 1.55 : key === 'heli_ru' ? 1.62 : 1.48;
              const floor = key === 'heli_ru' ? 0.15 : key === 'truck' ? 0.14 : 0.10;
              mat.albedoColor = new Color3(
                Math.min(1, Math.max(floor, mat.albedoColor.r * boost + 0.06)),
                Math.min(1, Math.max(floor, mat.albedoColor.g * boost + 0.07)),
                Math.min(1, Math.max(floor * 0.92, mat.albedoColor.b * boost + 0.05))
              );
              mat.roughness = Math.max(0.48, Math.min(0.68, mat.roughness));
            }
          }
        } else if (key === 'ph_boulder' || key === 'ph_rock') {
          if (mat.albedoTexture && mat.albedoTexture !== this.graniteRockTex) mat.albedoTexture.dispose();
          if (mat.metallicTexture) mat.metallicTexture.dispose();
          if (mat.microSurfaceTexture) mat.microSurfaceTexture.dispose();
          mat.metallicTexture = null;
          mat.microSurfaceTexture = null;
          mat.albedoTexture = this.getGraniteRockTexture();
          mat.albedoColor = new Color3(0.68, 0.70, 0.67);
          mat.metallic = 0.0;
          mat.roughness = 0.96;
          mat.specularIntensity = 0.05;
          mat.environmentIntensity = 0.44;
          mat.maxSimultaneousLights = 2;
        } else if (key === 'ph_barrel') {
          if (mat.albedoTexture) mat.albedoTexture.dispose();
          if (mat.metallicTexture) mat.metallicTexture.dispose();
          if (mat.microSurfaceTexture) mat.microSurfaceTexture.dispose();
          mat.albedoTexture = null;
          mat.metallicTexture = null;
          mat.microSurfaceTexture = null;
          mat.maxSimultaneousLights = 2;
        } else if (key.startsWith('env_tree')) {
          const c = mat.albedoColor ?? Color3.White();
          mat.albedoColor = new Color3(c.r * 0.72, c.g * 0.76, c.b * 0.66);
          mat.metallic = 0.0;
          mat.roughness = 0.90;
          mat.backFaceCulling = false;
        } else {
          mat.environmentIntensity = 0.88;
        }
      } else if (mat instanceof StandardMaterial) {
        mat.specularPower = 32;
      }
    }
  }

  public has(key: string): boolean {
    return this.containers.has(key);
  }

  public getContainer(key: string): AssetContainer | undefined {
    return this.containers.get(key);
  }

  /**
   * Time-sliced, browser-safe WebGL shader precompilation:
   * Compiles unique material/mesh permutations in small batches of 4 with event-loop yields
   * and a strict time budget so Chrome/ANGLE/Metal/Safari NEVER trigger GPU TDR or freeze at 98%!
   */
  public async precompileMeshes(meshes: AbstractMesh[], maxMs = 3000): Promise<void> {
    const seen = new Set<string>();
    const queue: Mesh[] = [];
    for (const raw of meshes) {
      const m = raw instanceof InstancedMesh ? raw.sourceMesh : raw;
      if (!(m instanceof Mesh) || m.getTotalVertices() === 0 || !m.material) continue;
      raw.computeWorldMatrix(true);
      m.computeWorldMatrix(true);
      const nonUniform = raw.nonUniformScaling || m.nonUniformScaling ? 1 : 0;
      const key = `${m.material.uniqueId}_${m.skeleton ? 1 : 0}_${m.hasThinInstances ? 1 : 0}_${m.receiveShadows ? 1 : 0}_${nonUniform}_${m.isVerticesDataPresent(VertexBuffer.UVKind) ? 1 : 0}_${m.isVerticesDataPresent(VertexBuffer.ColorKind) ? 1 : 0}_${m.isVerticesDataPresent(VertexBuffer.TangentKind) ? 1 : 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(m);
    }

    const start = performance.now();
    const BATCH = 4;
    for (let i = 0; i < queue.length; i += BATCH) {
      if (performance.now() - start > maxMs) break;
      const slice = queue.slice(i, i + BATCH);
      await Promise.all(
        slice.map((m) =>
          m.material!.forceCompilationAsync(m).catch(() => {
            /* Non-fatal fallback */
          })
        )
      );
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }

  /**
   * Returns the verified `rotY` aligning any loaded weapon's muzzle cleanly down +Z!
   */
  public detectWeaponForwardRotY(root: TransformNode, modelKey?: string): number {
    if (modelKey && modelKey in VERIFIED_MODEL_ROTY) {
      return VERIFIED_MODEL_ROTY[modelKey];
    }
    this.forceUpdateHierarchy(root);
    let front: TransformNode | null = null;
    let rear: TransformNode | null = null;
    for (const n of root.getChildTransformNodes(false)) {
      const ln = n.name.toLowerCase();
      if (ln.endsWith('sight_front') || ln.includes('_sight_front')) front = n;
      if (ln.endsWith('sight_rear') || ln.includes('_sight_rear')) rear = n;
    }
    if (front && rear) {
      const dir = front.getAbsolutePosition().subtract(rear.getAbsolutePosition());
      if (Math.abs(dir.x) > Math.abs(dir.z)) {
        return dir.x > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
      }
      return dir.z >= 0 ? 0 : Math.PI;
    }
    const meshes = root.getChildMeshes(false).filter((m) => m.getTotalVertices() > 0);
    let min = new Vector3(Infinity, Infinity, Infinity);
    let max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const m of meshes) {
      const bi = m.getBoundingInfo();
      min = Vector3.Minimize(min, bi.boundingBox.minimumWorld);
      max = Vector3.Maximize(max, bi.boundingBox.maximumWorld);
    }
    const ext = max.subtract(min);
    if (ext.x > ext.z) {
      return Math.abs(max.x) >= Math.abs(min.x) ? -Math.PI * 0.5 : Math.PI * 0.5;
    }
    return Math.abs(max.z) >= Math.abs(min.z) ? 0 : Math.PI;
  }

  /** Recursively forces world matrices top-down on every TransformNode & AbstractMesh */
  public forceUpdateHierarchy(node: Node): void {
    if (node instanceof TransformNode) {
      node.computeWorldMatrix(true);
    }
    if (node instanceof AbstractMesh) {
      node.computeWorldMatrix(true);
      if (node.getTotalVertices() > 0) {
        node.refreshBoundingInfo({ applySkeleton: true, applyMorph: false });
      }
    }
    for (const child of node.getChildren()) {
      this.forceUpdateHierarchy(child);
    }
  }

  /**
   * Instantiates a loaded 3D asset cleanly into the scene with independent transform/skeleton/animations.
   */
  public instantiate(
    key: string,
    namePrefix: string,
    cloneMaterials = false,
    doNotInstantiate = cloneMaterials
  ): InstantiatedAsset | null {
    const container = this.containers.get(key);
    if (!container) return null;

    const inst = container.instantiateModelsToScene(
      (sourceName) => `${namePrefix}_${sourceName}`,
      cloneMaterials,
      { doNotInstantiate }
    );

    const root = new TransformNode(`${namePrefix}_root`, this.scene);
    const allMeshes: AbstractMesh[] = [];

    for (const rNode of inst.rootNodes) {
      rNode.parent = root;
      const childMeshes = rNode.getChildMeshes(false);
      if (rNode instanceof AbstractMesh) allMeshes.push(rNode);
      for (const m of childMeshes) {
        allMeshes.push(m);
      }
    }

    for (const ag of inst.animationGroups) {
      ag.stop();
    }

    return {
      root,
      meshes: allMeshes,
      animationGroups: inst.animationGroups,
    };
  }

  /**
   * Computes exact hierarchy bounding box using recursive top-down world matrix updates
   * (fixing stale intermediate glTF/FBX node matrices!) while isolating root at world origin.
   */
  public normalizeTransform(
    root: TransformNode,
    opts: { targetHeight?: number; targetLength?: number; rotY?: number; groundAtZero?: boolean }
  ): { size: Vector3; scale: number } {
    // Temporarily detach from any parent and reset root transform so bounds are pure root-local!
    const savedParent = root.parent;
    const savedPos = root.position.clone();
    const savedRot = root.rotation.clone();
    const savedScale = root.scaling.clone();
    root.parent = null;
    root.position.set(0, 0, 0);
    root.rotation.set(0, 0, 0);
    root.scaling.set(1, 1, 1);

    const innerPivot = new TransformNode(`${root.name}_inner`, this.scene);
    const existingChildren = root.getChildren().slice();
    innerPivot.parent = root;
    for (const c of existingChildren) {
      c.parent = innerPivot;
    }

    if (opts.rotY) {
      innerPivot.rotation.y = opts.rotY;
    }

    const meshes = root.getChildMeshes(false).filter((m) => m.getTotalVertices() > 0);
    if (meshes.length === 0) {
      root.parent = savedParent;
      root.position.copyFrom(savedPos);
      root.rotation.copyFrom(savedRot);
      root.scaling.copyFrom(savedScale);
      return { size: Vector3.One(), scale: 1 };
    }

    const computeBounds = () => {
      this.forceUpdateHierarchy(root);
      let min = new Vector3(Infinity, Infinity, Infinity);
      let max = new Vector3(-Infinity, -Infinity, -Infinity);
      for (const m of meshes) {
        const bi = m.getBoundingInfo();
        min = Vector3.Minimize(min, bi.boundingBox.minimumWorld);
        max = Vector3.Maximize(max, bi.boundingBox.maximumWorld);
      }
      return { min, max };
    };

    const raw = computeBounds();
    const rawSize = raw.max.subtract(raw.min);
    let scale = 1;
    if (opts.targetHeight && rawSize.y > 0.0001) {
      scale = opts.targetHeight / rawSize.y;
    } else if (opts.targetLength) {
      const horiz = Math.max(rawSize.x, rawSize.z);
      if (horiz > 0.0001) scale = opts.targetLength / horiz;
    }

    innerPivot.scaling.set(scale, scale, scale);
    const scaled = computeBounds();
    const cx = (scaled.min.x + scaled.max.x) * 0.5;
    const cy = (scaled.min.y + scaled.max.y) * 0.5;
    const cz = (scaled.min.z + scaled.max.z) * 0.5;

    innerPivot.position.set(
      -cx,
      opts.groundAtZero !== false ? -scaled.min.y : -cy,
      -cz
    );
    this.forceUpdateHierarchy(root);

    const finalSize = scaled.max.subtract(scaled.min);

    // Restore original parent/transform cleanly
    root.parent = savedParent;
    root.position.copyFrom(savedPos);
    root.rotation.copyFrom(savedRot);
    root.scaling.copyFrom(savedScale);
    this.forceUpdateHierarchy(root);

    return { size: finalSize, scale };
  }

  /**
   * Builds a high-performance Thin-Instanced environmental prop layer (1 draw call per submesh
   * for 100+ trees/rocks/barriers!). Uses cloneMaterials=true (`doNotInstantiate: true`) so Babylon
   * returns real `Mesh` masters capable of thin-instancing!
   */
  public scatterThinInstances(
    key: string,
    transforms: { pos: Vector3; rotY: number; scale: number; pitch?: number; roll?: number }[],
    targetHeight: number,
    shadowCasters?: Mesh[],
    clusterByIslandFn?: (x: number, z: number) => string
  ): Mesh[] {
    const container = this.containers.get(key);
    if (!container || transforms.length === 0) return [];

    // Pass cloneMaterials = false, doNotInstantiate = true so Babylon creates independent Mesh (not InstancedMesh) without cloning PBR materials/textures!
    const inst = this.instantiate(key, `thin_${key}`, false, true);
    if (!inst) return [];

    this.normalizeTransform(inst.root, { targetHeight, groundAtZero: true });
    this.forceUpdateHierarchy(inst.root);

    // Group transforms by island cluster so off-screen islands are automatically frustum-culled!
    const groups = new Map<string, typeof transforms>();
    if (clusterByIslandFn) {
      for (let i = 0; i < transforms.length; i++) {
        const t = transforms[i];
        const gid = clusterByIslandFn(t.pos.x, t.pos.z);
        let arr = groups.get(gid);
        if (!arr) {
          arr = [];
          groups.set(gid, arr);
        }
        arr.push(t);
      }
    } else {
      groups.set('all', transforms);
    }

    const createdMasters: Mesh[] = [];
    const childMeshes = inst.root.getChildMeshes(false).filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
    const worldMat = new Matrix();
    const combined = new Matrix();
    const tmpScale = new Vector3();
    const tmpQuat = new Quaternion();

    for (const mesh of childMeshes) {
      mesh.computeWorldMatrix(true);
      const localToRoot = mesh.getWorldMatrix().clone();
      mesh.parent = null;
      mesh.position.set(0, 0, 0);
      mesh.rotationQuaternion = null;
      mesh.rotation.set(0, 0, 0);
      mesh.scaling.set(1, 1, 1);

      if (mesh.material) {
        mesh.material.backFaceCulling = false;
        if (mesh.material instanceof PBRMaterial || mesh.material instanceof StandardMaterial) {
          mesh.material.maxSimultaneousLights = 2;
        }
      }

      // Pre-allocate unique Geometry per island chunk BEFORE any thinInstanceSetBuffer call!
      // (Babylon stores thin-instance vertex buffers on Mesh._geometry — EVERY chunk including
      // firstGroup MUST isolate its Geometry from the AssetContainer template so map switches
      // never inherit stale thin-instance buffers or crash Geometry.copy()!)
      const chunkEntries: [string, typeof transforms, Mesh][] = [];
      let firstGroup = true;
      for (const [gid, gList] of groups) {
        let targetMesh: Mesh;
        if (firstGroup) {
          targetMesh = mesh;
          targetMesh.name = `${mesh.name}_${gid}`;
          targetMesh.makeGeometryUnique();
        } else {
          targetMesh = mesh.clone(`${mesh.name}_${gid}`, null, true)!;
          targetMesh.makeGeometryUnique();
          targetMesh.material = mesh.material;
        }
        firstGroup = false;
        chunkEntries.push([gid, gList, targetMesh]);
      }

      for (const [, gList, targetMesh] of chunkEntries) {
        const matBuffer = new Float32Array(gList.length * 16);
        for (let i = 0; i < gList.length; i++) {
          const t = gList[i];
          tmpScale.set(t.scale, t.scale, t.scale);
          Quaternion.RotationYawPitchRollToRef(t.rotY, t.pitch ?? 0, t.roll ?? 0, tmpQuat);
          Matrix.ComposeToRef(tmpScale, tmpQuat, t.pos, worldMat);
          localToRoot.multiplyToRef(worldMat, combined);
          combined.copyToArray(matBuffer, i * 16);
        }

        targetMesh.thinInstanceSetBuffer('matrix', matBuffer, 16, true);
        targetMesh.thinInstanceRefreshBoundingInfo(true);
        targetMesh.receiveShadows = true;
        targetMesh.isPickable = false;
        targetMesh.alwaysSelectAsActiveMesh = false;
        targetMesh.freezeWorldMatrix();
        if (shadowCasters) shadowCasters.push(targetMesh);
        createdMasters.push(targetMesh);
      }
    }

    inst.root.dispose();
    return createdMasters;
  }

  /**
   * Same zero-draw-call thin-instanced scatter as `scatterThinInstances`, but returns dynamic per-mesh matrix buffers
   * and original matrices so DestructionSystem can physically shatter individual barriers/crates and restore them on reset!
   */
  public scatterDestructibleThinInstances(
    key: string,
    transforms: { pos: Vector3; rotY: number; scale: number; pitch?: number; roll?: number }[],
    targetHeight: number,
    shadowCasters?: Mesh[]
  ): { meshes: Mesh[]; buffers: Float32Array[]; origBuffers: Float32Array[] } {
    const container = this.containers.get(key);
    if (!container || transforms.length === 0) return { meshes: [], buffers: [], origBuffers: [] };

    const inst = this.instantiate(key, `thin_dest_${key}`, false, true);
    if (!inst) return { meshes: [], buffers: [], origBuffers: [] };

    this.normalizeTransform(inst.root, { targetHeight, groundAtZero: true });
    this.forceUpdateHierarchy(inst.root);

    const meshes: Mesh[] = [];
    const buffers: Float32Array[] = [];
    const origBuffers: Float32Array[] = [];
    const childMeshes = inst.root.getChildMeshes(false).filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
    const worldMat = new Matrix();
    const combined = new Matrix();
    const tmpScale = new Vector3();
    const tmpQuat = new Quaternion();

    for (const mesh of childMeshes) {
      mesh.computeWorldMatrix(true);
      const localToRoot = mesh.getWorldMatrix().clone();
      mesh.parent = null;
      mesh.position.set(0, 0, 0);
      mesh.rotationQuaternion = null;
      mesh.rotation.set(0, 0, 0);
      mesh.scaling.set(1, 1, 1);
      mesh.makeGeometryUnique();

      const matBuffer = new Float32Array(transforms.length * 16);
      for (let i = 0; i < transforms.length; i++) {
        const t = transforms[i];
        tmpScale.set(t.scale, t.scale, t.scale);
        Quaternion.RotationYawPitchRollToRef(t.rotY, t.pitch ?? 0, t.roll ?? 0, tmpQuat);
        Matrix.ComposeToRef(tmpScale, tmpQuat, t.pos, worldMat);
        localToRoot.multiplyToRef(worldMat, combined);
        combined.copyToArray(matBuffer, i * 16);
      }

      if (mesh.material) {
        mesh.material.backFaceCulling = false;
        if (mesh.material instanceof PBRMaterial || mesh.material instanceof StandardMaterial) {
          mesh.material.maxSimultaneousLights = 2;
        }
      }
      mesh.thinInstanceSetBuffer('matrix', matBuffer, 16, false);
      mesh.thinInstanceRefreshBoundingInfo(true);
      mesh.receiveShadows = true;
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = false;
      mesh.freezeWorldMatrix();
      if (shadowCasters) shadowCasters.push(mesh);
      meshes.push(mesh);
      buffers.push(matBuffer);
      origBuffers.push(new Float32Array(matBuffer));
    }

    inst.root.dispose();
    return { meshes, buffers, origBuffers };
  }
}
