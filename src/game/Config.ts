import { Vector3 } from './babylon';

export type Team = 'US' | 'RU';
export type ClassId = 'assault' | 'engineer' | 'support' | 'recon';
export type VehicleType = 'tank' | 'jeep' | 'helicopter' | 'jet' | 'patrol_boat' | 'warship' | 'submarine';
export type GraphicsQuality = 'low' | 'medium' | 'high';
export type GamePhase = 'LOADING' | 'MENU' | 'DEPLOY' | 'PLAYING' | 'PAUSED' | 'GAMEOVER';
export type MapId = 'iron_archipelago' | 'frostbite_fjord' | 'crimson_canyon';
export type MapBiome = 'temperate' | 'arctic' | 'desert';
export type GameMode = 'conquest' | 'duel_1v1';

export interface MapAtmosphere {
  sunDir: [number, number, number];
  sunDiffuse: [number, number, number];
  sunSpecular: [number, number, number];
  sunIntensity: number;
  hemiDiffuse: [number, number, number];
  hemiGround: [number, number, number];
  hemiIntensity: number;
  fogColor: [number, number, number];
  fogDensity: number;
  skyZenith: [number, number, number];
  skyMidCool: [number, number, number];
  skyMidWarm: [number, number, number];
  skyAntiHorizon: [number, number, number];
  skySunHorizon: [number, number, number];
  skyGlowTint: [number, number, number];
  skyCloudLit: [number, number, number];
  skyCloudShadow: [number, number, number];
  skyFogMatch: [number, number, number];
  waterDeep: [number, number, number];
  waterMid: [number, number, number];
  waterShallow: [number, number, number];
  waterFogMatch: [number, number, number];
  waterSkyReflLo: [number, number, number];
  waterSkyReflHi: [number, number, number];
  waterSunRefl: [number, number, number];
  horizonIsletTint: [number, number, number];
  terrainGrassLow: [number, number, number];
  terrainGrassHigh: [number, number, number];
  terrainRockTint: [number, number, number];
  terrainBeachTint: [number, number, number];
  terrainSeabedTint: [number, number, number];
  terrainAlbedo: [number, number, number];
  terrainSnowWeight: number;
  topoSeaDeep: [number, number, number];
  topoSeaMid: [number, number, number];
  topoSeaShallow: [number, number, number];
  topoLandLow: [number, number, number];
  topoLandMid: [number, number, number];
  topoLandHigh: [number, number, number];
  curvesShadowsHue: number;
  curvesHighlightsHue: number;
  curvesSaturation: number;
}

export interface MapDef {
  id: MapId;
  name: string;
  subtitle: string;
  tagline: string;
  biome: MapBiome;
  accentHex: string;
  seaLabel: string;
  islands: IslandDef[];
  bridgePairs: [string, IslandId, IslandId][];
  hqSpawns: Record<Team, { x: number; z: number; yaw: number }>;
  navalBerths: Record<
    Team,
    {
      pier: { x: number; z: number; rotY: number };
      patrolBoat: { x: number; z: number; yaw: number };
      warship: { x: number; z: number; yaw: number };
      submarine: { x: number; z: number; yaw: number };
    }
  >;
  harborBasins: { x: number; z: number; r: number }[];
  objectives: ObjectiveDef[];
  dAirfieldRot: number;
  ruAirfield: { x: number; z: number; rotY: number };
  navalWaypoints: [number, number][];
  atmosphere: MapAtmosphere;
}

export function isNavalVehicle(type: VehicleType): boolean {
  return type === 'patrol_boat' || type === 'warship' || type === 'submarine';
}

export function isAirVehicle(type: VehicleType): boolean {
  return type === 'helicopter' || type === 'jet';
}

export interface GameSettings {
  quality: GraphicsQuality;
  sensitivity: number;
  adsSensMult: number;
  fov: number;
  volume: number;
  invertY: boolean;
  invertFlightY: boolean;
}

export interface DeathRecapInfo {
  killerName: string;
  killerTeam: Team;
  weaponName: string;
  distanceMeters: number;
  killerHp: number;
  killerMaxHp: number;
  headshot: boolean;
  isVehicleKill: boolean;
  isSelfKill: boolean;
  killerPos: Vector3 | null;
}

export interface WeaponDef {
  id: string;
  name: string;
  shortName: string;
  modelKey: string;
  opticModelKey?: string;
  category: 'rifle' | 'smg' | 'lmg' | 'sniper' | 'pistol' | 'launcher';
  fireMode: 'AUTO' | 'SEMI' | 'BOLT' | 'ROCKET' | 'LOCK-AA' | 'TOP-ATK';
  launcherKind?: 'rpg7' | 'bazooka' | 'stinger' | 'javelin';
  lockTargets?: 'air' | 'ground_naval';
  lockTime?: number;
  lockRange?: number;
  damage: number;
  headshotMult: number;
  rpm: number;
  magSize: number;
  reserveAmmo: number;
  reloadTime: number;
  muzzleVelocity: number; // m/s
  gravityScale: number;
  hipSpread: number; // radians
  adsSpread: number;
  recoilPitch: number;
  recoilYaw: number;
  adsFov: number;
  isScoped?: boolean;
  scopeType?: 'sniper' | 'lmg' | 'javelin';
  scopeMinZoom?: number;
  scopeMaxZoom?: number;
  scopeDefaultZoom?: number;
  splashRadius?: number;
  splashDamage?: number;
  vehicleDamageMult?: number;
  soundType: 'rifle' | 'smg' | 'lmg' | 'sniper' | 'pistol' | 'rpg';
  statBars: { dmg: number; rpm: number; rng: number; ctrl: number };
}

export interface GadgetDef {
  id: 'medkit' | 'rpg' | 'ammo' | 'beacon' | 'c4' | 'repair';
  name: string;
  shortName: string;
  cooldown: number;
  maxCharges: number;
  description: string;
}

export interface PlayerLoadout {
  primaryWeaponId: string;
  secondaryWeaponId: string;
  launcherWeaponId: string | null; // null | 'rpg7' | 'bazooka' | 'stinger' | 'javelin'
  gadgetId: 'medkit' | 'c4' | 'beacon' | 'ammo' | 'repair';
}

export interface ClassDef {
  id: ClassId;
  name: string;
  role: string;
  primaryWeaponId: string;
  secondaryWeaponId: string;
  defaultLauncherId: string | null;
  gadget: GadgetDef;
  grenades: number;
  summary: string;
}

export interface ObjectiveDef {
  id: 'A' | 'B' | 'C' | 'D' | 'E';
  name: string;
  shortName: string;
  x: number;
  z: number;
  radius: number;
  initialOwner: Team | null;
}

export type IslandId = 'US_HQ' | 'A' | 'B' | 'C' | 'D' | 'E' | 'RU_HQ';

export interface IslandDef {
  id: IslandId;
  name: string;
  x: number;
  z: number;
  rx: number;
  rz: number;
  rot: number;
  plateauY: number;
}

export interface BridgeDef {
  id: string;
  from: IslandId;
  to: IslandId;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  cx: number;
  cz: number;
  rotY: number;
  cos: number;
  sin: number;
  halfSpan: number;
  deckWidth: number;
  abutY: number;
  crownLift: number;
}

export interface CombatantStats {
  id: string;
  name: string;
  team: Team;
  classId: ClassId;
  isPlayer: boolean;
  kills: number;
  deaths: number;
  captures: number;
  score: number;
  alive: boolean;
}

export const MAP_SIZE = 880; // 880m x 880m Archipelago Theatres (4x area vs 440m Caspian Valley!)
export const MAP_HALF = MAP_SIZE / 2;
export const STARTING_TICKETS = 250;
export const MATCH_DURATION_SEC = 20 * 60;

export const TEAM_COLORS = {
  US: '#38bdf8',
  RU: '#ff5a36',
  NEUTRAL: '#94a3b8',
};

function islandEdgeRadius(isl: IslandDef, ux: number, uz: number): number {
  const c = Math.cos(isl.rot);
  const s = Math.sin(isl.rot);
  const lx = ux * c - uz * s;
  const lz = ux * s + uz * c;
  return 1 / Math.hypot(lx / isl.rx, lz / isl.rz);
}

function buildBridgesForMap(islands: IslandDef[], pairs: [string, IslandId, IslandId][]): BridgeDef[] {
  const byId: Record<IslandId, IslandDef> = Object.fromEntries(islands.map((i) => [i.id, i])) as Record<
    IslandId,
    IslandDef
  >;
  return pairs.map(([id, from, to]) => {
    const a = byId[from];
    const b = byId[to];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dz);
    const ux = dx / dist;
    const uz = dz / dist;
    const ra = islandEdgeRadius(a, ux, uz);
    const rb = islandEdgeRadius(b, -ux, -uz);
    // Embed abutments solidly onto each island shoreline (0.83 of island radius) -> 100% flush with graded +4.2m road embankment!
    const x1 = a.x + ux * (ra * 0.83);
    const z1 = a.z + uz * (ra * 0.83);
    const x2 = b.x - ux * (rb * 0.83);
    const z2 = b.z - uz * (rb * 0.83);
    const span = Math.hypot(x2 - x1, z2 - z1);
    const rotY = Math.atan2(-(z2 - z1), x2 - x1);
    return {
      id,
      from,
      to,
      x1,
      z1,
      x2,
      z2,
      cx: (x1 + x2) * 0.5,
      cz: (z1 + z2) * 0.5,
      rotY,
      cos: Math.cos(rotY),
      sin: Math.sin(rotY),
      halfSpan: span * 0.5,
      deckWidth: 14.0,
      abutY: 4.2,
      crownLift: 8.2, // Crown at +12.4m -> ~11.2m clear headroom above waterline for Warships, Boats & Subs!
    };
  });
}

export const MAP_ORDER: MapId[] = ['iron_archipelago', 'frostbite_fjord', 'crimson_canyon'];

export const MAPS: Record<MapId, MapDef> = {
  iron_archipelago: {
    id: 'iron_archipelago',
    name: 'IRON ARCHIPELAGO',
    subtitle: 'VOLCANIC ISLAND CHAIN • 6 BRIDGES',
    tagline: 'Temperate coastal islands, high-arch naval straits & Comm Tower Ridge.',
    biome: 'temperate',
    accentHex: '#38bdf8',
    seaLabel: 'IRON ARCHIPELAGO SEA',
    islands: [
      { id: 'US_HQ', name: 'US NAVAL BASE', x: -296, z: -282, rx: 86, rz: 78, rot: 0.25, plateauY: 6.8 },
      { id: 'A', name: 'RADAR ATOLL', x: -206, z: -74, rx: 72, rz: 66, rot: -0.15, plateauY: 9.2 },
      { id: 'B', name: 'HARBOR PLAZA', x: -128, z: 170, rx: 82, rz: 74, rot: 0.20, plateauY: 6.5 },
      { id: 'C', name: 'CITADEL CROSSING', x: 4, z: -6, rx: 76, rz: 70, rot: 0.12, plateauY: 7.2 },
      { id: 'D', name: 'AIRFIELD ATOLL', x: 190, z: -162, rx: 78, rz: 104, rot: 0.28, plateauY: 5.8 },
      { id: 'E', name: 'TOWER RIDGE', x: 146, z: 136, rx: 82, rz: 74, rot: -0.22, plateauY: 18.5 },
      { id: 'RU_HQ', name: 'RU NAVAL BASE', x: 304, z: 292, rx: 86, rz: 78, rot: 0.25, plateauY: 6.8 },
    ],
    bridgePairs: [
      ['bridge_us_a', 'US_HQ', 'A'],
      ['bridge_a_c', 'A', 'C'],
      ['bridge_b_c', 'B', 'C'],
      ['bridge_c_d', 'C', 'D'],
      ['bridge_c_e', 'C', 'E'],
      ['bridge_e_ru', 'E', 'RU_HQ'],
    ],
    hqSpawns: {
      US: { x: -304, z: -292, yaw: Math.PI * 0.25 },
      RU: { x: 312, z: 300, yaw: -Math.PI * 0.75 },
    },
    navalBerths: {
      US: {
        pier: { x: -222, z: -288, rotY: 0.08 },
        patrolBoat: { x: -188, z: -294, yaw: 0.72 },
        warship: { x: -146, z: -316, yaw: 0.65 },
        submarine: { x: -178, z: -234, yaw: 0.52 },
      },
      RU: {
        pier: { x: 230, z: 298, rotY: 0.08 },
        patrolBoat: { x: 196, z: 304, yaw: -2.42 },
        warship: { x: 154, z: 326, yaw: -2.50 },
        submarine: { x: 186, z: 244, yaw: -2.62 },
      },
    },
    harborBasins: [
      { x: -178, z: -286, r: 62 },
      { x: 186, z: 296, r: 62 },
    ],
    objectives: [
      { id: 'A', name: 'RADAR ATOLL', shortName: 'RADAR', x: -206, z: -74, radius: 28, initialOwner: 'US' },
      { id: 'B', name: 'HARBOR PLAZA', shortName: 'PLAZA', x: -128, z: 170, radius: 30, initialOwner: null },
      { id: 'C', name: 'CITADEL CROSSING', shortName: 'CITADEL', x: 4, z: -6, radius: 30, initialOwner: null },
      { id: 'D', name: 'AIRFIELD ATOLL', shortName: 'AIRFIELD', x: 190, z: -162, radius: 32, initialOwner: null },
      { id: 'E', name: 'TOWER RIDGE', shortName: 'TOWER', x: 146, z: 136, radius: 29, initialOwner: 'RU' },
    ],
    dAirfieldRot: 0.28,
    ruAirfield: { x: 306, z: 340, rotY: -1.52 },
    navalWaypoints: [
      [-150, -295],
      [25, -240],
      [260, -10],
      [180, 295],
      [-20, 290],
      [-285, 80],
      [-120, -195],
      [120, 200],
    ],
    atmosphere: {
      sunDir: [0.56, 0.23, 0.79],
      sunDiffuse: [1.0, 0.84, 0.62],
      sunSpecular: [1.0, 0.88, 0.68],
      sunIntensity: 4.1,
      hemiDiffuse: [0.48, 0.66, 0.92],
      hemiGround: [0.32, 0.28, 0.21],
      hemiIntensity: 0.58,
      fogColor: [0.68, 0.74, 0.79],
      fogDensity: 0.00078,
      skyZenith: [0.035, 0.155, 0.42],
      skyMidCool: [0.16, 0.42, 0.72],
      skyMidWarm: [0.28, 0.52, 0.78],
      skyAntiHorizon: [0.56, 0.68, 0.80],
      skySunHorizon: [0.98, 0.80, 0.58],
      skyGlowTint: [0.42, 0.23, 0.09],
      skyCloudLit: [0.96, 0.89, 0.78],
      skyCloudShadow: [0.24, 0.34, 0.50],
      skyFogMatch: [0.68, 0.74, 0.79],
      waterDeep: [0.008, 0.036, 0.074],
      waterMid: [0.020, 0.105, 0.148],
      waterShallow: [0.088, 0.215, 0.205],
      waterFogMatch: [0.68, 0.74, 0.79],
      waterSkyReflLo: [0.10, 0.26, 0.46],
      waterSkyReflHi: [0.44, 0.60, 0.76],
      waterSunRefl: [1.0, 0.76, 0.46],
      horizonIsletTint: [0.42, 0.49, 0.53],
      terrainGrassLow: [0.84, 0.94, 0.72],
      terrainGrassHigh: [1.02, 0.88, 0.62],
      terrainRockTint: [0.58, 0.60, 0.64],
      terrainBeachTint: [0.56, 0.49, 0.37],
      terrainSeabedTint: [0.055, 0.145, 0.185],
      terrainAlbedo: [0.95, 0.96, 0.90],
      terrainSnowWeight: 0.0,
      topoSeaDeep: [10, 34, 52],
      topoSeaMid: [18, 60, 82],
      topoSeaShallow: [34, 96, 114],
      topoLandLow: [64, 88, 56],
      topoLandMid: [86, 102, 62],
      topoLandHigh: [122, 118, 98],
      curvesShadowsHue: 216,
      curvesHighlightsHue: 34,
      curvesSaturation: 12,
    },
  },

  frostbite_fjord: {
    id: 'frostbite_fjord',
    name: 'FROSTBITE FJORD',
    subtitle: 'ARCTIC GLACIER BAY • ICEBERG STRAITS',
    tagline: 'Snow-swept polar crags, crystalline sea-ice straits & sub-zero dogfights.',
    biome: 'arctic',
    accentHex: '#7dd3fc',
    seaLabel: 'FROSTBITE GLACIAL STRAIT',
    islands: [
      { id: 'US_HQ', name: 'US POLAR STATION', x: -302, z: 240, rx: 86, rz: 78, rot: -0.22, plateauY: 6.8 },
      { id: 'A', name: 'POLAR RADOME', x: -218, z: 28, rx: 72, rz: 66, rot: 0.18, plateauY: 9.6 },
      { id: 'B', name: 'ICEBREAKER PORT', x: -168, z: -218, rx: 80, rz: 72, rot: -0.15, plateauY: 6.5 },
      { id: 'C', name: 'GLACIER BASTION', x: 0, z: 12, rx: 76, rz: 70, rot: -0.18, plateauY: 7.4 },
      { id: 'D', name: 'FROZEN AIRBASE', x: 198, z: 204, rx: 78, rz: 104, rot: -0.24, plateauY: 5.8 },
      { id: 'E', name: 'GLACIER SPIRE', x: 182, z: -78, rx: 80, rz: 72, rot: 0.20, plateauY: 20.5 },
      { id: 'RU_HQ', name: 'RU ARCTIC BASE', x: 302, z: -258, rx: 86, rz: 78, rot: -0.22, plateauY: 6.8 },
    ],
    bridgePairs: [
      ['bridge_us_a', 'US_HQ', 'A'],
      ['bridge_a_b', 'A', 'B'],
      ['bridge_a_c', 'A', 'C'],
      ['bridge_c_d', 'C', 'D'],
      ['bridge_c_e', 'C', 'E'],
      ['bridge_e_ru', 'E', 'RU_HQ'],
    ],
    hqSpawns: {
      US: { x: -310, z: 248, yaw: Math.PI * 0.75 },
      RU: { x: 310, z: -266, yaw: -Math.PI * 0.25 },
    },
    navalBerths: {
      US: {
        pier: { x: -214, z: 240, rotY: -0.06 },
        patrolBoat: { x: -180, z: 234, yaw: 2.35 },
        warship: { x: -142, z: 258, yaw: 2.42 },
        submarine: { x: -166, z: 188, yaw: 2.62 },
      },
      RU: {
        pier: { x: 214, z: -258, rotY: -0.06 },
        patrolBoat: { x: 180, z: -252, yaw: -0.78 },
        warship: { x: 142, z: -276, yaw: -0.72 },
        submarine: { x: 166, z: -206, yaw: -0.52 },
      },
    },
    harborBasins: [
      { x: -168, z: 240, r: 64 },
      { x: 168, z: -258, r: 64 },
    ],
    objectives: [
      { id: 'A', name: 'POLAR RADOME', shortName: 'RADOME', x: -218, z: 28, radius: 28, initialOwner: 'US' },
      { id: 'B', name: 'ICEBREAKER PORT', shortName: 'PORT', x: -168, z: -218, radius: 30, initialOwner: null },
      { id: 'C', name: 'GLACIER BASTION', shortName: 'BASTION', x: 0, z: 12, radius: 30, initialOwner: null },
      { id: 'D', name: 'FROZEN AIRBASE', shortName: 'AIRBASE', x: 198, z: 204, radius: 32, initialOwner: null },
      { id: 'E', name: 'GLACIER SPIRE', shortName: 'SPIRE', x: 182, z: -78, radius: 29, initialOwner: 'RU' },
    ],
    dAirfieldRot: -0.24,
    ruAirfield: { x: 304, z: -326, rotY: -1.52 },
    navalWaypoints: [
      [-150, 240],
      [28, 250],
      [270, 56],
      [168, -260],
      [8, -246],
      [-288, -110],
      [-104, 152],
      [112, -168],
    ],
    atmosphere: {
      sunDir: [-0.48, 0.28, 0.83],
      sunDiffuse: [0.92, 0.96, 1.0],
      sunSpecular: [0.95, 0.98, 1.0],
      sunIntensity: 3.65,
      hemiDiffuse: [0.62, 0.78, 0.98],
      hemiGround: [0.46, 0.54, 0.64],
      hemiIntensity: 0.72,
      fogColor: [0.74, 0.83, 0.91],
      fogDensity: 0.00086,
      skyZenith: [0.055, 0.16, 0.36],
      skyMidCool: [0.24, 0.45, 0.68],
      skyMidWarm: [0.40, 0.58, 0.78],
      skyAntiHorizon: [0.66, 0.78, 0.88],
      skySunHorizon: [0.88, 0.93, 0.98],
      skyGlowTint: [0.20, 0.28, 0.38],
      skyCloudLit: [0.94, 0.96, 1.0],
      skyCloudShadow: [0.34, 0.45, 0.60],
      skyFogMatch: [0.74, 0.83, 0.91],
      waterDeep: [0.006, 0.028, 0.062],
      waterMid: [0.018, 0.088, 0.145],
      waterShallow: [0.075, 0.210, 0.245],
      waterFogMatch: [0.74, 0.83, 0.91],
      waterSkyReflLo: [0.16, 0.32, 0.52],
      waterSkyReflHi: [0.58, 0.72, 0.86],
      waterSunRefl: [0.90, 0.96, 1.0],
      horizonIsletTint: [0.72, 0.80, 0.88],
      terrainGrassLow: [0.88, 0.93, 0.98],
      terrainGrassHigh: [0.95, 0.97, 1.0],
      terrainRockTint: [0.36, 0.42, 0.50],
      terrainBeachTint: [0.48, 0.54, 0.60],
      terrainSeabedTint: [0.04, 0.12, 0.19],
      terrainAlbedo: [0.92, 0.95, 1.0],
      terrainSnowWeight: 0.88,
      topoSeaDeep: [8, 28, 50],
      topoSeaMid: [18, 52, 84],
      topoSeaShallow: [42, 94, 124],
      topoLandLow: [164, 184, 200],
      topoLandMid: [198, 214, 226],
      topoLandHigh: [228, 238, 246],
      curvesShadowsHue: 212,
      curvesHighlightsHue: 200,
      curvesSaturation: 6,
    },
  },

  crimson_canyon: {
    id: 'crimson_canyon',
    name: 'CRIMSON CANYON',
    subtitle: 'RED-ROCK MESAS • 8-BRIDGE REFINERY',
    tagline: 'Sun-baked sandstone mesas, twin flanking highways & coastal oil refinery.',
    biome: 'desert',
    accentHex: '#f59e0b',
    seaLabel: 'CRIMSON GULF STRAITS',
    islands: [
      { id: 'US_HQ', name: 'US DESERT FOB', x: -322, z: 18, rx: 84, rz: 76, rot: 0.08, plateauY: 6.8 },
      { id: 'A', name: 'CANYON PORT', x: -146, z: -214, rx: 74, rz: 66, rot: -0.18, plateauY: 8.6 },
      { id: 'B', name: 'SUNKEN OASIS', x: -136, z: 214, rx: 78, rz: 70, rot: 0.22, plateauY: 6.4 },
      { id: 'C', name: 'IRON REFINERY', x: 0, z: 0, rx: 76, rz: 70, rot: 0.05, plateauY: 7.4 },
      { id: 'D', name: 'MESA AIRBASE', x: 158, z: -206, rx: 78, rz: 102, rot: 0.20, plateauY: 5.8 },
      { id: 'E', name: 'FLARE MESA', x: 148, z: 204, rx: 80, rz: 72, rot: -0.18, plateauY: 20.5 },
      { id: 'RU_HQ', name: 'RU REFINERY HQ', x: 322, z: -18, rx: 84, rz: 76, rot: 0.08, plateauY: 6.8 },
    ],
    bridgePairs: [
      ['bridge_us_a', 'US_HQ', 'A'],
      ['bridge_us_b', 'US_HQ', 'B'],
      ['bridge_a_c', 'A', 'C'],
      ['bridge_b_c', 'B', 'C'],
      ['bridge_c_d', 'C', 'D'],
      ['bridge_c_e', 'C', 'E'],
      ['bridge_d_ru', 'D', 'RU_HQ'],
      ['bridge_e_ru', 'E', 'RU_HQ'],
    ],
    hqSpawns: {
      US: { x: -330, z: 18, yaw: Math.PI * 0.5 },
      RU: { x: 330, z: -18, yaw: -Math.PI * 0.5 },
    },
    navalBerths: {
      US: {
        pier: { x: -234, z: 18, rotY: 0.0 },
        patrolBoat: { x: -198, z: 12, yaw: 1.55 },
        warship: { x: -158, z: 36, yaw: 1.48 },
        submarine: { x: -184, z: -28, yaw: 1.72 },
      },
      RU: {
        pier: { x: 234, z: -18, rotY: 0.0 },
        patrolBoat: { x: 198, z: -12, yaw: -1.58 },
        warship: { x: 158, z: -36, yaw: -1.66 },
        submarine: { x: 184, z: 28, yaw: -1.42 },
      },
    },
    harborBasins: [
      { x: -188, z: 18, r: 62 },
      { x: 188, z: -18, r: 62 },
    ],
    objectives: [
      { id: 'A', name: 'CANYON PORT', shortName: 'PORT', x: -146, z: -214, radius: 28, initialOwner: 'US' },
      { id: 'B', name: 'SUNKEN OASIS', shortName: 'OASIS', x: -136, z: 214, radius: 30, initialOwner: null },
      { id: 'C', name: 'IRON REFINERY', shortName: 'REFINERY', x: 0, z: 0, radius: 30, initialOwner: null },
      { id: 'D', name: 'MESA AIRBASE', shortName: 'AIRBASE', x: 158, z: -206, radius: 32, initialOwner: null },
      { id: 'E', name: 'FLARE MESA', shortName: 'MESA', x: 148, z: 204, radius: 29, initialOwner: 'RU' },
    ],
    dAirfieldRot: 0.20,
    ruAirfield: { x: 322, z: -84, rotY: -1.52 },
    navalWaypoints: [
      [-170, 12],
      [6, -242],
      [182, -16],
      [6, 240],
      [-280, -170],
      [290, 175],
      [-125, -80],
      [125, 80],
    ],
    atmosphere: {
      sunDir: [0.76, 0.19, -0.62],
      sunDiffuse: [1.0, 0.72, 0.44],
      sunSpecular: [1.0, 0.78, 0.52],
      sunIntensity: 4.35,
      hemiDiffuse: [0.68, 0.64, 0.76],
      hemiGround: [0.52, 0.34, 0.20],
      hemiIntensity: 0.60,
      fogColor: [0.84, 0.69, 0.56],
      fogDensity: 0.00080,
      skyZenith: [0.06, 0.14, 0.34],
      skyMidCool: [0.24, 0.36, 0.56],
      skyMidWarm: [0.56, 0.44, 0.42],
      skyAntiHorizon: [0.64, 0.58, 0.62],
      skySunHorizon: [1.0, 0.64, 0.34],
      skyGlowTint: [0.58, 0.26, 0.08],
      skyCloudLit: [1.0, 0.78, 0.56],
      skyCloudShadow: [0.36, 0.28, 0.36],
      skyFogMatch: [0.84, 0.69, 0.56],
      waterDeep: [0.009, 0.044, 0.068],
      waterMid: [0.025, 0.132, 0.156],
      waterShallow: [0.118, 0.258, 0.232],
      waterFogMatch: [0.84, 0.69, 0.56],
      waterSkyReflLo: [0.18, 0.26, 0.38],
      waterSkyReflHi: [0.66, 0.52, 0.44],
      waterSunRefl: [1.0, 0.68, 0.34],
      horizonIsletTint: [0.66, 0.42, 0.30],
      terrainGrassLow: [1.14, 0.80, 0.48],
      terrainGrassHigh: [1.08, 0.56, 0.34],
      terrainRockTint: [0.76, 0.38, 0.24],
      terrainBeachTint: [0.78, 0.60, 0.40],
      terrainSeabedTint: [0.07, 0.16, 0.17],
      terrainAlbedo: [1.0, 0.86, 0.72],
      terrainSnowWeight: 0.0,
      topoSeaDeep: [10, 40, 52],
      topoSeaMid: [18, 72, 86],
      topoSeaShallow: [42, 118, 122],
      topoLandLow: [164, 118, 78],
      topoLandMid: [152, 92, 58],
      topoLandHigh: [132, 68, 46],
      curvesShadowsHue: 28,
      curvesHighlightsHue: 24,
      curvesSaturation: 18,
    },
  },
};

export let ACTIVE_MAP: MapDef = MAPS.iron_archipelago;

export const ISLAND_DEFS: IslandDef[] = MAPS.iron_archipelago.islands.map((i) => ({ ...i }));

/** High-clearance armored bridges connecting all 7 islands (drive over top, sail warships/subs underneath!) */
export const ARCHIPELAGO_BRIDGES: BridgeDef[] = buildBridgesForMap(
  ISLAND_DEFS,
  MAPS.iron_archipelago.bridgePairs
);

export const HQ_SPAWNS: Record<Team, { x: number; z: number; yaw: number }> = {
  US: { ...MAPS.iron_archipelago.hqSpawns.US },
  RU: { ...MAPS.iron_archipelago.hqSpawns.RU },
};

/** Sheltered deep-water naval berths adjacent to US & RU Naval Base piers (seabed <= -14m!) */
export const NAVAL_BERTHS: Record<
  Team,
  {
    pier: { x: number; z: number; rotY: number };
    patrolBoat: { x: number; z: number; yaw: number };
    warship: { x: number; z: number; yaw: number };
    submarine: { x: number; z: number; yaw: number };
  }
> = {
  US: {
    pier: { ...MAPS.iron_archipelago.navalBerths.US.pier },
    patrolBoat: { ...MAPS.iron_archipelago.navalBerths.US.patrolBoat },
    warship: { ...MAPS.iron_archipelago.navalBerths.US.warship },
    submarine: { ...MAPS.iron_archipelago.navalBerths.US.submarine },
  },
  RU: {
    pier: { ...MAPS.iron_archipelago.navalBerths.RU.pier },
    patrolBoat: { ...MAPS.iron_archipelago.navalBerths.RU.patrolBoat },
    warship: { ...MAPS.iron_archipelago.navalBerths.RU.warship },
    submarine: { ...MAPS.iron_archipelago.navalBerths.RU.submarine },
  },
};

export const OBJECTIVES: ObjectiveDef[] = MAPS.iron_archipelago.objectives.map((o) => ({ ...o }));

export const LEVOLUTION_TOWER_POS = new Vector3(
  MAPS.iron_archipelago.objectives[4].x,
  0,
  MAPS.iron_archipelago.objectives[4].z
);

/**
 * Switches the active theatre in-place so every system reading ISLAND_DEFS, ARCHIPELAGO_BRIDGES,
 * HQ_SPAWNS, NAVAL_BERTHS, OBJECTIVES, LEVOLUTION_TOWER_POS, or ACTIVE_MAP sees the new map immediately!
 */
export function setActiveMap(mapId: MapId): MapDef {
  const def = MAPS[mapId] ?? MAPS.iron_archipelago;
  ACTIVE_MAP = def;

  ISLAND_DEFS.length = 0;
  for (const isl of def.islands) ISLAND_DEFS.push({ ...isl });

  const newBridges = buildBridgesForMap(ISLAND_DEFS, def.bridgePairs);
  ARCHIPELAGO_BRIDGES.length = 0;
  for (const b of newBridges) ARCHIPELAGO_BRIDGES.push(b);

  HQ_SPAWNS.US = { ...def.hqSpawns.US };
  HQ_SPAWNS.RU = { ...def.hqSpawns.RU };

  NAVAL_BERTHS.US = {
    pier: { ...def.navalBerths.US.pier },
    patrolBoat: { ...def.navalBerths.US.patrolBoat },
    warship: { ...def.navalBerths.US.warship },
    submarine: { ...def.navalBerths.US.submarine },
  };
  NAVAL_BERTHS.RU = {
    pier: { ...def.navalBerths.RU.pier },
    patrolBoat: { ...def.navalBerths.RU.patrolBoat },
    warship: { ...def.navalBerths.RU.warship },
    submarine: { ...def.navalBerths.RU.submarine },
  };

  OBJECTIVES.length = 0;
  for (const obj of def.objectives) OBJECTIVES.push({ ...obj });

  LEVOLUTION_TOWER_POS.set(def.objectives[4].x, 0, def.objectives[4].z);
  return def;
}

export const WEAPONS: Record<string, WeaponDef> = {
  m416: {
    id: 'm416',
    name: 'M416 CARBINE',
    shortName: 'M416',
    modelKey: 'weapon_ar',
    opticModelKey: 'weapon_holo',
    category: 'rifle',
    fireMode: 'AUTO',
    damage: 28,
    headshotMult: 2.2,
    rpm: 750,
    magSize: 30,
    reserveAmmo: 150,
    reloadTime: 2.1,
    muzzleVelocity: 260,
    gravityScale: 0.45,
    hipSpread: 0.026,
    adsSpread: 0.0045,
    recoilPitch: 0.0135,
    recoilYaw: 0.006,
    adsFov: 56,
    soundType: 'rifle',
    statBars: { dmg: 68, rpm: 76, rng: 72, ctrl: 78 },
  },
  mp7: {
    id: 'mp7',
    name: 'MP5SD TACTICAL',
    shortName: 'MP5',
    modelKey: 'weapon_smg',
    opticModelKey: 'weapon_holo',
    category: 'smg',
    fireMode: 'AUTO',
    damage: 23,
    headshotMult: 2.0,
    rpm: 900,
    magSize: 40,
    reserveAmmo: 160,
    reloadTime: 1.85,
    muzzleVelocity: 225,
    gravityScale: 0.55,
    hipSpread: 0.018,
    adsSpread: 0.007,
    recoilPitch: 0.011,
    recoilYaw: 0.0075,
    adsFov: 60,
    soundType: 'smg',
    statBars: { dmg: 52, rpm: 92, rng: 50, ctrl: 84 },
  },
  m249: {
    id: 'm249',
    name: 'M249 SAW LMG',
    shortName: 'M249',
    modelKey: 'weapon_lmg',
    category: 'lmg',
    fireMode: 'AUTO',
    damage: 30,
    headshotMult: 2.1,
    rpm: 780,
    magSize: 100,
    reserveAmmo: 200,
    reloadTime: 3.4,
    muzzleVelocity: 265,
    gravityScale: 0.48,
    hipSpread: 0.036,
    adsSpread: 0.0055,
    recoilPitch: 0.0155,
    recoilYaw: 0.009,
    adsFov: 24,
    isScoped: true,
    scopeType: 'lmg',
    scopeMinZoom: 1.8,
    scopeMaxZoom: 6.0,
    scopeDefaultZoom: 3.2,
    soundType: 'lmg',
    statBars: { dmg: 74, rpm: 80, rng: 74, ctrl: 58 },
  },
  m98b: {
    id: 'm98b',
    name: 'M98B .338 SNIPER',
    shortName: 'M98B',
    modelKey: 'weapon_sniper',
    category: 'sniper',
    fireMode: 'BOLT',
    damage: 88,
    headshotMult: 2.6,
    rpm: 46,
    magSize: 5,
    reserveAmmo: 30,
    reloadTime: 2.8,
    muzzleVelocity: 380,
    gravityScale: 0.36,
    hipSpread: 0.055,
    adsSpread: 0.0005,
    recoilPitch: 0.048,
    recoilYaw: 0.01,
    adsFov: 13,
    isScoped: true,
    scopeType: 'sniper',
    scopeMinZoom: 3.0,
    scopeMaxZoom: 16.0,
    scopeDefaultZoom: 6.0,
    soundType: 'sniper',
    statBars: { dmg: 98, rpm: 22, rng: 100, ctrl: 66 },
  },
  m9: {
    id: 'm9',
    name: 'M9 TACTICAL',
    shortName: 'M9',
    modelKey: 'weapon_pistol',
    category: 'pistol',
    fireMode: 'SEMI',
    damage: 25,
    headshotMult: 2.1,
    rpm: 420,
    magSize: 15,
    reserveAmmo: 60,
    reloadTime: 1.5,
    muzzleVelocity: 195,
    gravityScale: 0.65,
    hipSpread: 0.022,
    adsSpread: 0.0075,
    recoilPitch: 0.018,
    recoilYaw: 0.005,
    adsFov: 64,
    soundType: 'pistol',
    statBars: { dmg: 55, rpm: 55, rng: 42, ctrl: 88 },
  },
  rpg7: {
    id: 'rpg7',
    name: 'RPG-7V2 LAUNCHER',
    shortName: 'RPG-7',
    modelKey: 'weapon_rpg',
    category: 'launcher',
    fireMode: 'ROCKET',
    launcherKind: 'rpg7',
    damage: 140,
    headshotMult: 1.0,
    rpm: 28,
    magSize: 1,
    reserveAmmo: 4,
    reloadTime: 2.5,
    muzzleVelocity: 78,
    gravityScale: 0.42,
    hipSpread: 0.016,
    adsSpread: 0.004,
    recoilPitch: 0.06,
    recoilYaw: 0.01,
    adsFov: 56,
    splashRadius: 13.5,
    splashDamage: 175,
    vehicleDamageMult: 2.35,
    soundType: 'rpg',
    statBars: { dmg: 92, rpm: 18, rng: 68, ctrl: 52 },
  },
  bazooka: {
    id: 'bazooka',
    name: 'M9A1 BAZOOKA',
    shortName: 'BAZOOKA',
    modelKey: 'weapon_bazooka',
    category: 'launcher',
    fireMode: 'ROCKET',
    launcherKind: 'bazooka',
    damage: 195,
    headshotMult: 1.0,
    rpm: 24,
    magSize: 1,
    reserveAmmo: 4,
    reloadTime: 2.75,
    muzzleVelocity: 64,
    gravityScale: 0.54,
    hipSpread: 0.018,
    adsSpread: 0.0045,
    recoilPitch: 0.068,
    recoilYaw: 0.012,
    adsFov: 56,
    splashRadius: 16.0,
    splashDamage: 225,
    vehicleDamageMult: 2.6,
    soundType: 'rpg',
    statBars: { dmg: 100, rpm: 14, rng: 58, ctrl: 46 },
  },
  stinger: {
    id: 'stinger',
    name: 'FIM-92 STINGER',
    shortName: 'STINGER',
    modelKey: 'weapon_stinger',
    category: 'launcher',
    fireMode: 'LOCK-AA',
    launcherKind: 'stinger',
    lockTargets: 'air',
    lockTime: 1.35,
    lockRange: 480,
    damage: 155,
    headshotMult: 1.0,
    rpm: 24,
    magSize: 1,
    reserveAmmo: 4,
    reloadTime: 2.85,
    muzzleVelocity: 115,
    gravityScale: 0.06,
    hipSpread: 0.012,
    adsSpread: 0.002,
    recoilPitch: 0.052,
    recoilYaw: 0.008,
    adsFov: 44,
    splashRadius: 12.5,
    splashDamage: 195,
    vehicleDamageMult: 2.55,
    soundType: 'rpg',
    statBars: { dmg: 88, rpm: 16, rng: 98, ctrl: 84 },
  },
  javelin: {
    id: 'javelin',
    name: 'FGM-148 JAVELIN',
    shortName: 'JAVELIN',
    modelKey: 'weapon_javelin',
    category: 'launcher',
    fireMode: 'TOP-ATK',
    launcherKind: 'javelin',
    lockTargets: 'ground_naval',
    lockTime: 1.45,
    lockRange: 450,
    damage: 245,
    headshotMult: 1.0,
    rpm: 20,
    magSize: 1,
    reserveAmmo: 3,
    reloadTime: 3.1,
    muzzleVelocity: 46,
    gravityScale: 0.14,
    hipSpread: 0.014,
    adsSpread: 0.0015,
    recoilPitch: 0.048,
    recoilYaw: 0.006,
    adsFov: 26,
    isScoped: true,
    scopeType: 'javelin',
    scopeMinZoom: 2.0,
    scopeMaxZoom: 6.0,
    scopeDefaultZoom: 3.0,
    splashRadius: 16.5,
    splashDamage: 260,
    vehicleDamageMult: 3.0,
    soundType: 'rpg',
    statBars: { dmg: 100, rpm: 12, rng: 96, ctrl: 90 },
  },
};

export const PRIMARY_WEAPON_IDS = ['m416', 'mp7', 'm249', 'm98b'] as const;
export const LAUNCHER_WEAPON_IDS = ['rpg7', 'bazooka', 'stinger', 'javelin'] as const;
export const CUSTOM_GADGET_IDS = ['medkit', 'c4', 'beacon', 'ammo', 'repair'] as const;

export const GADGET_DEFS: Record<'medkit' | 'c4' | 'beacon' | 'ammo' | 'repair', GadgetDef> = {
  medkit: {
    id: 'medkit',
    name: 'MEDIC BAG',
    shortName: 'MEDKIT',
    cooldown: 10,
    maxCharges: 3,
    description: 'Deploys a physical field medic crate healing nearby friendlies (+22 HP/s).',
  },
  c4: {
    id: 'c4',
    name: 'C4 PACKS',
    shortName: 'C4',
    cooldown: 6,
    maxCharges: 4,
    description: 'Tosses sticky C4 demolition charges ([F] to detonate!) onto armor or cover.',
  },
  beacon: {
    id: 'beacon',
    name: 'T-UGS RADAR',
    shortName: 'T-UGS',
    cooldown: 12,
    maxCharges: 2,
    description: 'Deploys a motion sensor pulsing enemies within 75m onto the minimap and 3D HUD.',
  },
  ammo: {
    id: 'ammo',
    name: 'AMMO BOX',
    shortName: 'AMMO',
    cooldown: 10,
    maxCharges: 3,
    description: 'Drops a physical munitions crate resupplying rifle, launcher & grenade reserves.',
  },
  repair: {
    id: 'repair',
    name: 'REPAIR TORCH',
    shortName: 'REPAIR',
    cooldown: 5,
    maxCharges: 5,
    description: 'Repairs nearby friendly Armor, Aircraft & Naval Vessels (+220 HP per burst).',
  },
};

export const CLASSES: Record<ClassId, ClassDef> = {
  assault: {
    id: 'assault',
    name: 'ASSAULT',
    role: 'FRONTLINE MEDIC',
    primaryWeaponId: 'm416',
    secondaryWeaponId: 'm9',
    defaultLauncherId: null,
    gadget: GADGET_DEFS.medkit,
    grenades: 2,
    summary: 'Versatile mid-range rifleman equipped with field medical crates and frag grenades.',
  },
  engineer: {
    id: 'engineer',
    name: 'ENGINEER',
    role: 'ANTI-ARMOR',
    primaryWeaponId: 'mp7',
    secondaryWeaponId: 'm9',
    defaultLauncherId: 'rpg7',
    gadget: GADGET_DEFS.repair,
    grenades: 2,
    summary: 'Anti-vehicle specialist armed with launchers (RPG-7, Bazooka, Stinger, Javelin) & repair torch.',
  },
  support: {
    id: 'support',
    name: 'SUPPORT',
    role: 'HEAVY SUPPORT',
    primaryWeaponId: 'm249',
    secondaryWeaponId: 'm9',
    defaultLauncherId: null,
    gadget: GADGET_DEFS.c4,
    grenades: 3,
    summary: '100-round LMG suppressive fire specialist with remote C4 demolition charges and extra frags.',
  },
  recon: {
    id: 'recon',
    name: 'RECON',
    role: 'LONG-RANGE SNIPER',
    primaryWeaponId: 'm98b',
    secondaryWeaponId: 'm9',
    defaultLauncherId: null,
    gadget: GADGET_DEFS.beacon,
    grenades: 2,
    summary: '6x variable-optic .338 bolt-action sharpshooter with ballistic drop ticks and tactical radar.',
  },
};

export function getDefaultLoadout(classId: ClassId): PlayerLoadout {
  const c = CLASSES[classId];
  return {
    primaryWeaponId: c.primaryWeaponId,
    secondaryWeaponId: c.secondaryWeaponId,
    launcherWeaponId: c.defaultLauncherId,
    gadgetId: c.gadget.id as PlayerLoadout['gadgetId'],
  };
}

export const US_CALLSIGNS = [
  'SGT. MILLER', 'CPL. REYES', 'PFC. VANCE', 'LT. HAWKINS', 'SPC. CARTER',
  'SGT. MONROE', 'CPL. DIAZ', 'PFC. BROOKS', 'SPC. KIM', 'SGT. WALKER',
  'CPL. HAYES', 'PFC. TORRES', 'SPC. NGUYEN', 'LT. CHEN', 'SGT. FOSTER',
];

export const RU_CALLSIGNS = [
  'SGT. VOLKOV', 'CPL. SOKOLOV', 'PVT. MOROZOV', 'LT. PETROV', 'SPC. KUZNETSOV',
  'SGT. NOVIKOV', 'CPL. ORLOV', 'PVT. LEBEDEV', 'SPC. KOZLOV', 'SGT. PAVLOV',
  'CPL. STEPANOV', 'PVT. TARASOV', 'SPC. BELOV', 'LT. ANTONOV', 'SGT. GROMOV', 'CPL. MAKAROV',
];

/** Quadrupled Zeno's Paradox Altitude Ceilings (4x original 180m Helicopter / 260m Fighter Jet / 105m AI ceilings) */
export const HELI_CEILING_START = 560;
export const HELI_CEILING_LIMIT = 720;
export const JET_CEILING_START = 800;
export const JET_CEILING_LIMIT = 1040;
export const AI_HELI_CEILING_START = 320;
export const AI_HELI_CEILING_LIMIT = 420;

/** Wraps an angle in radians cleanly into [-PI, PI] for unclamped 360-degree aircraft & orbital cameras. */
export function wrapAnglePi(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

/**
 * Zeno's Paradox Asymptotic Map Border:
 * - Inside `startDist` from map center: 100% full speed.
 * - Moving inward back toward the battlefield: 100% full speed.
 * - Moving outward beyond `startDist`: speed smoothly decays asymptotically as remaining distance -> 0
 *   (halving remaining distance continuously halves outward velocity instead of slamming into an invisible wall!).
 */
export function stepZenoBorderCoord(
  coord: number,
  vel: number,
  dt: number,
  startDist: number,
  limitDist: number
): { next: number; vel: number; factor: number } {
  const absC = Math.abs(coord);
  const sign = coord >= 0 ? 1 : -1;
  if (absC <= startDist || vel * sign <= 0) {
    const raw = coord + vel * dt;
    if (Math.abs(raw) > startDist && raw * vel > 0) {
      // Smoothly bend entry into the Zeno zone without a single-frame overshoot
      const s = raw >= 0 ? 1 : -1;
      const overshoot = Math.abs(raw) - startDist;
      const span = Math.max(1, limitDist - startDist);
      const dampedOvershoot = span * (1 - Math.exp(-overshoot / span));
      return { next: s * (startDist + dampedOvershoot), vel, factor: 1 };
    }
    return { next: raw, vel, factor: 1 };
  }

  const span = Math.max(1, limitDist - startDist);
  const remaining = Math.max(0.01, limitDist - absC);
  const ratio = Math.min(1, remaining / span);
  const factor = Math.pow(ratio, 1.35);
  const dampedVel = vel * factor;
  let next = coord + dampedVel * dt;
  // True Zeno asymptote: even at supersonic speed, step fractionally toward limitDist without ever crossing or bouncing!
  if (Math.abs(next) >= limitDist - 0.01) {
    next = coord + (sign * (limitDist - 0.005) - coord) * Math.min(0.45, Math.abs(vel) * dt * 0.25);
  }
  return { next, vel: dampedVel, factor };
}

/**
 * Zeno's Paradox Asymptotic Altitude Ceiling:
 * - Below `startAlt` OR descending (`vel <= 0`): 100% full speed!
 * - Climbing above `startAlt`: upward velocity progressively halves as remaining headroom -> 0,
 *   smoothly approaching `limitAlt` without ever slamming into an invisible sky wall or snapping!
 */
export function stepZenoCeiling(
  y: number,
  vel: number,
  dt: number,
  startAlt: number,
  limitAlt: number
): { next: number; vel: number; factor: number } {
  if (y <= startAlt || vel <= 0) {
    const raw = y + vel * dt;
    if (raw > startAlt && vel > 0) {
      const overshoot = raw - startAlt;
      const span = Math.max(1, limitAlt - startAlt);
      const dampedOvershoot = span * (1 - Math.exp(-overshoot / span));
      return { next: startAlt + dampedOvershoot, vel, factor: 1 };
    }
    return { next: raw, vel, factor: 1 };
  }

  const span = Math.max(1, limitAlt - startAlt);
  const remaining = Math.max(0.01, limitAlt - y);
  const ratio = Math.min(1, remaining / span);
  const factor = Math.pow(ratio, 1.35);
  const dampedVel = vel * factor;
  let next = y + dampedVel * dt;
  if (next >= limitAlt - 0.01) {
    next = y + (limitAlt - 0.005 - y) * Math.min(0.45, Math.abs(vel) * dt * 0.25);
  }
  return { next, vel: dampedVel, factor };
}

