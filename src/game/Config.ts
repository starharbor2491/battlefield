export type Team = 'US' | 'RU';
export type ClassId = 'assault' | 'engineer' | 'support' | 'recon';
export type VehicleType =
  | 'tank'
  | 'jeep'
  | 'drone_carrier'
  | 'icbm_carrier'
  | 'helicopter'
  | 'jet'
  | 'patrol_boat'
  | 'warship'
  | 'drone_mothership'
  | 'submarine';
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
      droneMothership: { x: number; z: number; yaw: number };
      submarine: { x: number; z: number; yaw: number };
    }
  >;
  harborBasins: { x: number; z: number; r: number }[];
  objectives: ObjectiveDef[];
  dAirfieldRot: number;
  ruAirfield: { x: number; z: number; rotY: number };
  levolutionObjIdx: number;
  navalWaypoints: [number, number][];
  atmosphere: MapAtmosphere;
}

export function isNavalVehicle(type: VehicleType): boolean {
  return type === 'patrol_boat' || type === 'warship' || type === 'drone_mothership' || type === 'submarine';
}

export function isAirVehicle(type: VehicleType): boolean {
  return type === 'helicopter' || type === 'jet';
}

export function isGroundVehicle(type: VehicleType): boolean {
  return type === 'tank' || type === 'jeep' || type === 'drone_carrier' || type === 'icbm_carrier';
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

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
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
  killerPos: Vec3Like | null;
}

export interface WeaponDef {
  id: string;
  name: string;
  shortName: string;
  modelKey: string;
  opticModelKey?: string;
  category: 'rifle' | 'smg' | 'lmg' | 'sniper' | 'pistol' | 'launcher' | 'melee';
  fireMode: 'AUTO' | 'SEMI' | 'BOLT' | 'ROCKET' | 'LOCK-AA' | 'TOP-ATK' | 'MELEE';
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
  soundType: 'rifle' | 'smg' | 'lmg' | 'sniper' | 'pistol' | 'rpg' | 'melee';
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
  id: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
  name: string;
  shortName: string;
  x: number;
  z: number;
  radius: number;
  initialOwner: Team | null;
}

export type IslandId = string;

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

export const MAP_SIZE = 1760;
export const MAP_HALF = MAP_SIZE / 2;
export const STARTING_TICKETS = 450;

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
      crownLift: 8.6, // Crown at +12.8m -> clear headroom above waterline for Warships, Boats & Subs!
    };
  });
}

export const MAP_ORDER: MapId[] = ['iron_archipelago', 'frostbite_fjord', 'crimson_canyon'];

export const MAPS: Record<MapId, MapDef> = {
  iron_archipelago: {
    id: 'iron_archipelago',
    name: 'IRON ARCHIPELAGO',
    subtitle: '1760M PACIFIC ISLAND CHAIN • 11 ISLANDS • 14 BRIDGES',
    tagline: 'Sweeping Pacific volcanic chain, 7 fortified sectors, drydocks, coastal batteries & deep shipping lanes.',
    biome: 'temperate',
    accentHex: '#38bdf8',
    seaLabel: 'IRON ARCHIPELAGO SEA',
    islands: [
      { id: 'US_HQ', name: 'US NAVAL BASE', x: -640, z: -630, rx: 108, rz: 96, rot: 0.25, plateauY: 6.8 },
      { id: 'F', name: 'NAVAL DRYDOCK', x: -320, z: -490, rx: 98, rz: 86, rot: 0.14, plateauY: 6.0 },
      { id: 'A', name: 'RADAR RIDGE', x: -490, z: -260, rx: 94, rz: 84, rot: -0.15, plateauY: 10.6 },
      { id: 'FLANK_W', name: 'CORAL OUTPOST', x: -530, z: 120, rx: 86, rz: 76, rot: 0.30, plateauY: 6.4 },
      { id: 'B', name: 'SUNKEN PLAZA', x: -270, z: 360, rx: 100, rz: 88, rot: 0.20, plateauY: 6.5 },
      { id: 'C', name: 'IRON CITADEL', x: -40, z: -30, rx: 106, rz: 94, rot: 0.12, plateauY: 7.4 },
      { id: 'D', name: 'AIRFIELD ATOLL', x: 290, z: -340, rx: 104, rz: 140, rot: 0.28, plateauY: 5.8 },
      { id: 'G', name: 'COASTAL BATTERY', x: 540, z: -20, rx: 96, rz: 84, rot: -0.28, plateauY: 10.4 },
      { id: 'E', name: 'TOWER RIDGE', x: 260, z: 310, rx: 98, rz: 86, rot: -0.22, plateauY: 19.2 },
      { id: 'FLANK_N', name: 'NORTH SHOAL KEY', x: 140, z: 590, rx: 86, rz: 76, rot: -0.18, plateauY: 6.4 },
      { id: 'RU_HQ', name: 'RU NAVAL BASE', x: 640, z: 620, rx: 108, rz: 96, rot: 0.25, plateauY: 6.8 },
    ],
    bridgePairs: [
      ['bridge_us_f', 'US_HQ', 'F'],
      ['bridge_us_a', 'US_HQ', 'A'],
      ['bridge_f_a', 'F', 'A'],
      ['bridge_a_fw', 'A', 'FLANK_W'],
      ['bridge_fw_b', 'FLANK_W', 'B'],
      ['bridge_a_c', 'A', 'C'],
      ['bridge_b_c', 'B', 'C'],
      ['bridge_c_d', 'C', 'D'],
      ['bridge_d_g', 'D', 'G'],
      ['bridge_g_e', 'G', 'E'],
      ['bridge_c_e', 'C', 'E'],
      ['bridge_b_fn', 'B', 'FLANK_N'],
      ['bridge_fn_ru', 'FLANK_N', 'RU_HQ'],
      ['bridge_e_ru', 'E', 'RU_HQ'],
    ],
    hqSpawns: {
      US: { x: -648, z: -638, yaw: Math.PI * 0.25 },
      RU: { x: 648, z: 628, yaw: -Math.PI * 0.75 },
    },
    navalBerths: {
      US: {
        pier: { x: -512, z: -664, rotY: 0.08 },
        patrolBoat: { x: -468, z: -684, yaw: 0.68 },
        warship: { x: -420, z: -724, yaw: 0.62 },
        droneMothership: { x: -365, z: -750, yaw: 0.58 },
        submarine: { x: -486, z: -604, yaw: 0.34 },
      },
      RU: {
        pier: { x: 512, z: 654, rotY: 0.08 },
        patrolBoat: { x: 468, z: 674, yaw: -2.44 },
        warship: { x: 420, z: 714, yaw: -2.52 },
        droneMothership: { x: 365, z: 740, yaw: -2.56 },
        submarine: { x: 486, z: 594, yaw: -2.80 },
      },
    },
    harborBasins: [
      { x: -465, z: -675, r: 95 },
      { x: 465, z: 665, r: 95 },
    ],
    objectives: [
      { id: 'A', name: 'RADAR RIDGE', shortName: 'RADAR', x: -490, z: -260, radius: 34, initialOwner: 'US' },
      { id: 'B', name: 'SUNKEN PLAZA', shortName: 'PLAZA', x: -270, z: 360, radius: 36, initialOwner: null },
      { id: 'C', name: 'IRON CITADEL', shortName: 'CITADEL', x: -40, z: -30, radius: 36, initialOwner: null },
      { id: 'D', name: 'AIRFIELD ATOLL', shortName: 'AIRFIELD', x: 290, z: -340, radius: 38, initialOwner: null },
      { id: 'E', name: 'TOWER RIDGE', shortName: 'TOWER', x: 260, z: 310, radius: 34, initialOwner: 'RU' },
      { id: 'F', name: 'NAVAL DRYDOCK', shortName: 'DRYDOCK', x: -320, z: -490, radius: 34, initialOwner: null },
      { id: 'G', name: 'COASTAL BATTERY', shortName: 'BATTERY', x: 540, z: -20, radius: 34, initialOwner: null },
    ],
    dAirfieldRot: 0.28,
    ruAirfield: { x: 644, z: 718, rotY: -1.52 },
    levolutionObjIdx: 4,
    navalWaypoints: [
      [-430, -680],
      [-50, -580],
      [620, -280],
      [440, 680],
      [-60, 660],
      [-680, 260],
      [-260, -250],
      [250, 120],
    ],
    atmosphere: {
      sunDir: [0.56, 0.24, 0.79],
      sunDiffuse: [1.0, 0.85, 0.64],
      sunSpecular: [1.0, 0.89, 0.70],
      sunIntensity: 4.15,
      hemiDiffuse: [0.48, 0.66, 0.92],
      hemiGround: [0.32, 0.28, 0.21],
      hemiIntensity: 0.60,
      fogColor: [0.68, 0.75, 0.81],
      fogDensity: 0.00044,
      skyZenith: [0.035, 0.155, 0.42],
      skyMidCool: [0.16, 0.42, 0.72],
      skyMidWarm: [0.28, 0.52, 0.78],
      skyAntiHorizon: [0.56, 0.68, 0.80],
      skySunHorizon: [0.98, 0.80, 0.58],
      skyGlowTint: [0.42, 0.23, 0.09],
      skyCloudLit: [0.96, 0.89, 0.78],
      skyCloudShadow: [0.24, 0.34, 0.50],
      skyFogMatch: [0.68, 0.75, 0.81],
      waterDeep: [0.008, 0.036, 0.074],
      waterMid: [0.020, 0.105, 0.148],
      waterShallow: [0.088, 0.215, 0.205],
      waterFogMatch: [0.68, 0.75, 0.81],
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
    subtitle: '1760M GLACIAL BASIN • SUB PEN • ICE SHELF',
    tagline: 'Twin towering glacial walls, ultra-slick central ice-shelf drift arena, geothermal spires & sub pens.',
    biome: 'arctic',
    accentHex: '#7dd3fc',
    seaLabel: 'FROSTBITE GLACIAL STRAIT',
    islands: [
      // West-East Arctic Fjord corridor: massive Northern & Southern glacial cliff ridges framing central ice-shelf basin!
      { id: 'US_HQ', name: 'US POLAR STATION', x: -690, z: 30, rx: 108, rz: 96, rot: 0.06, plateauY: 6.8 },
      { id: 'A', name: 'POLAR RADOME', x: -340, z: -20, rx: 94, rz: 82, rot: -0.14, plateauY: 9.2 },
      { id: 'C', name: 'GEOTHERMAL PLANT', x: 10, z: 10, rx: 128, rz: 98, rot: 0.04, plateauY: 4.8 },
      { id: 'FLANK_E', name: 'ICEBREAKER KEY', x: 350, z: 20, rx: 92, rz: 80, rot: -0.12, plateauY: 6.4 },
      { id: 'RU_HQ', name: 'RU ARCTIC BASE', x: 690, z: -30, rx: 108, rz: 96, rot: -0.06, plateauY: 6.8 },
      // Northern Glacial Cliff Wall
      { id: 'G', name: 'FJORD LIGHTHOUSE', x: -500, z: 430, rx: 108, rz: 86, rot: 0.10, plateauY: 9.6 },
      { id: 'B', name: 'GLACIER RADAR', x: -120, z: 490, rx: 132, rz: 88, rot: -0.08, plateauY: 11.4 },
      { id: 'E', name: 'SUBMARINE PEN', x: 340, z: 430, rx: 126, rz: 88, rot: 0.14, plateauY: 19.6 },
      // Southern Glacial Cliff Wall & Frozen Glacier Airbase
      { id: 'D', name: 'FROZEN AIRBASE', x: -320, z: -430, rx: 136, rz: 102, rot: -1.32, plateauY: 5.8 },
      { id: 'F', name: 'CRYO RESEARCH LAB', x: 130, z: -480, rx: 118, rz: 88, rot: 0.08, plateauY: 7.8 },
      { id: 'FLANK_S', name: 'EAST GLACIER BLUFF', x: 500, z: -400, rx: 98, rz: 82, rot: -0.22, plateauY: 9.0 },
    ],
    bridgePairs: [
      ['bridge_us_a', 'US_HQ', 'A'],
      ['bridge_us_g', 'US_HQ', 'G'],
      ['bridge_g_b', 'G', 'B'],
      ['bridge_b_e', 'B', 'E'],
      ['bridge_b_c', 'B', 'C'],
      ['bridge_a_c', 'A', 'C'],
      ['bridge_c_fe', 'C', 'FLANK_E'],
      ['bridge_fe_ru', 'FLANK_E', 'RU_HQ'],
      ['bridge_e_fe', 'E', 'FLANK_E'],
      ['bridge_a_d', 'A', 'D'],
      ['bridge_d_f', 'D', 'F'],
      ['bridge_f_c', 'F', 'C'],
      ['bridge_f_fs', 'F', 'FLANK_S'],
      ['bridge_fs_ru', 'FLANK_S', 'RU_HQ'],
    ],
    hqSpawns: {
      US: { x: -700, z: 30, yaw: Math.PI * 0.5 },
      RU: { x: 700, z: -30, yaw: -Math.PI * 0.5 },
    },
    navalBerths: {
      US: {
        pier: { x: -572, z: -60, rotY: 0.72 },
        patrolBoat: { x: -545, z: -130, yaw: 1.55 },
        warship: { x: -535, z: -200, yaw: 1.48 },
        droneMothership: { x: -525, z: -265, yaw: 1.42 },
        submarine: { x: -495, z: 165, yaw: 1.72 },
      },
      RU: {
        pier: { x: 572, z: 60, rotY: 0.72 },
        patrolBoat: { x: 545, z: 130, yaw: -1.58 },
        warship: { x: 535, z: 200, yaw: -1.66 },
        droneMothership: { x: 525, z: 265, yaw: -1.72 },
        submarine: { x: 495, z: -165, yaw: -1.42 },
      },
    },
    harborBasins: [
      { x: -545, z: -165, r: 95 },
      { x: 545, z: 165, r: 95 },
      { x: -495, z: 165, r: 85 },
      { x: 495, z: -165, r: 85 },
    ],
    objectives: [
      { id: 'A', name: 'POLAR RADOME', shortName: 'RADOME', x: -340, z: -20, radius: 34, initialOwner: 'US' },
      { id: 'B', name: 'GLACIER RADAR', shortName: 'GLACIER', x: -120, z: 490, radius: 36, initialOwner: null },
      { id: 'C', name: 'GEOTHERMAL PLANT', shortName: 'PLANT', x: 10, z: 10, radius: 38, initialOwner: null },
      { id: 'D', name: 'FROZEN AIRBASE', shortName: 'AIRBASE', x: -320, z: -430, radius: 38, initialOwner: null },
      { id: 'E', name: 'SUBMARINE PEN', shortName: 'SUB PEN', x: 340, z: 430, radius: 36, initialOwner: 'RU' },
      { id: 'F', name: 'CRYO RESEARCH LAB', shortName: 'CRYO LAB', x: 130, z: -480, radius: 34, initialOwner: null },
      { id: 'G', name: 'FJORD LIGHTHOUSE', shortName: 'LIGHTHSE', x: -500, z: 430, radius: 34, initialOwner: null },
    ],
    dAirfieldRot: 0.25,
    ruAirfield: { x: 702, z: -128, rotY: -1.52 },
    levolutionObjIdx: 4,
    navalWaypoints: [
      [-540, -210],
      [0, -240],
      [540, -170],
      [540, 210],
      [0, 240],
      [-510, 210],
      [-170, -220],
      [180, 220],
    ],
    atmosphere: {
      sunDir: [-0.48, 0.28, 0.83],
      sunDiffuse: [0.92, 0.96, 1.0],
      sunSpecular: [0.95, 0.98, 1.0],
      sunIntensity: 3.70,
      hemiDiffuse: [0.62, 0.78, 0.98],
      hemiGround: [0.46, 0.54, 0.64],
      hemiIntensity: 0.72,
      fogColor: [0.74, 0.83, 0.91],
      fogDensity: 0.00048,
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
    subtitle: '1760M RED-ROCK MESA GORGE • DAM & OIL DELTA',
    tagline: 'Stratified sandstone mesas, massive hydro dam, solar mirror array & sweeping central oil refinery delta.',
    biome: 'desert',
    accentHex: '#f59e0b',
    seaLabel: 'CRIMSON GULF DELTA',
    islands: [
      // South-North Terraced Mesa Canyon: flanking canyon ridges surrounding a wide navigable flooded river delta!
      { id: 'US_HQ', name: 'US MESA FOB', x: -30, z: -670, rx: 114, rz: 96, rot: 0.04, plateauY: 6.8 },
      { id: 'A', name: 'MESA SOLAR ARRAY', x: -400, z: -460, rx: 104, rz: 88, rot: -0.18, plateauY: 10.6 },
      { id: 'G', name: 'QUARRY FORTRESS', x: 370, z: -470, rx: 104, rz: 88, rot: 0.22, plateauY: 11.8 },
      { id: 'B', name: 'CANYON HYDRO DAM', x: -490, z: -30, rx: 102, rz: 90, rot: 0.08, plateauY: 8.6 },
      { id: 'C', name: 'CRIMSON REFINERY', x: 0, z: 0, rx: 118, rz: 102, rot: 0.06, plateauY: 18.8 },
      { id: 'D', name: 'DESERT AIRBASE', x: 490, z: 20, rx: 104, rz: 142, rot: 0.06, plateauY: 5.8 },
      { id: 'E', name: 'OASIS VILLAGE', x: -390, z: 450, rx: 102, rz: 90, rot: 0.24, plateauY: 6.4 },
      { id: 'F', name: 'PIPELINE YARD', x: 390, z: 440, rx: 104, rz: 90, rot: -0.20, plateauY: 7.8 },
      { id: 'FLANK_W', name: 'RED ROCK BLUFF', x: -640, z: 220, rx: 88, rz: 80, rot: -0.24, plateauY: 12.2 },
      { id: 'FLANK_E', name: 'SALT FLAT KEY', x: 630, z: -230, rx: 88, rz: 80, rot: 0.18, plateauY: 6.6 },
      { id: 'RU_HQ', name: 'RU REFINERY HQ', x: 30, z: 670, rx: 114, rz: 96, rot: -0.04, plateauY: 6.8 },
    ],
    bridgePairs: [
      ['bridge_us_a', 'US_HQ', 'A'],
      ['bridge_us_g', 'US_HQ', 'G'],
      ['bridge_a_b', 'A', 'B'],
      ['bridge_b_fw', 'B', 'FLANK_W'],
      ['bridge_fw_e', 'FLANK_W', 'E'],
      ['bridge_b_c', 'B', 'C'],
      ['bridge_c_d', 'C', 'D'],
      ['bridge_g_fe', 'G', 'FLANK_E'],
      ['bridge_fe_d', 'FLANK_E', 'D'],
      ['bridge_d_f', 'D', 'F'],
      ['bridge_e_ru', 'E', 'RU_HQ'],
      ['bridge_f_ru', 'F', 'RU_HQ'],
    ],
    hqSpawns: {
      US: { x: -30, z: -678, yaw: 0 },
      RU: { x: 30, z: 678, yaw: Math.PI },
    },
    navalBerths: {
      US: {
        pier: { x: -30, z: -560, rotY: Math.PI * 0.5 },
        patrolBoat: { x: -24, z: -508, yaw: 0.05 },
        warship: { x: -56, z: -450, yaw: 0.02 },
        droneMothership: { x: 95, z: -435, yaw: -0.14 },
        submarine: { x: 44, z: -475, yaw: -0.08 },
      },
      RU: {
        pier: { x: 30, z: 560, rotY: Math.PI * 0.5 },
        patrolBoat: { x: 24, z: 508, yaw: Math.PI + 0.05 },
        warship: { x: 56, z: 450, yaw: Math.PI + 0.02 },
        droneMothership: { x: -95, z: 435, yaw: Math.PI - 0.14 },
        submarine: { x: -44, z: 475, yaw: Math.PI - 0.08 },
      },
    },
    harborBasins: [
      { x: 0, z: -475, r: 105 },
      { x: 0, z: 475, r: 105 },
    ],
    objectives: [
      { id: 'A', name: 'MESA SOLAR ARRAY', shortName: 'SOLAR', x: -400, z: -460, radius: 34, initialOwner: 'US' },
      { id: 'B', name: 'CANYON HYDRO DAM', shortName: 'DAM', x: -490, z: -30, radius: 36, initialOwner: null },
      { id: 'C', name: 'CRIMSON REFINERY', shortName: 'REFINERY', x: 0, z: 0, radius: 38, initialOwner: null },
      { id: 'D', name: 'DESERT AIRBASE', shortName: 'AIRBASE', x: 490, z: 20, radius: 38, initialOwner: null },
      { id: 'E', name: 'OASIS VILLAGE', shortName: 'OASIS', x: -390, z: 450, radius: 34, initialOwner: 'RU' },
      { id: 'F', name: 'PIPELINE YARD', shortName: 'PIPELINE', x: 390, z: 440, radius: 34, initialOwner: null },
      { id: 'G', name: 'QUARRY FORTRESS', shortName: 'QUARRY', x: 370, z: -470, radius: 34, initialOwner: null },
    ],
    dAirfieldRot: 0.06,
    ruAirfield: { x: 142, z: 682, rotY: 0.08 },
    levolutionObjIdx: 2,
    navalWaypoints: [
      [-10, -490],
      [-230, -240],
      [-220, 240],
      [10, 490],
      [230, 240],
      [230, -240],
      [-190, 0],
      [190, 0],
    ],
    atmosphere: {
      sunDir: [0.76, 0.21, -0.62],
      sunDiffuse: [1.0, 0.74, 0.46],
      sunSpecular: [1.0, 0.80, 0.54],
      sunIntensity: 4.30,
      hemiDiffuse: [0.68, 0.64, 0.76],
      hemiGround: [0.52, 0.34, 0.20],
      hemiIntensity: 0.62,
      fogColor: [0.84, 0.69, 0.56],
      fogDensity: 0.00046,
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

/** High-clearance armored bridges connecting all 11 landmasses per theatre (drive over top, sail warships/subs underneath!) */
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
    droneMothership: { x: number; z: number; yaw: number };
    submarine: { x: number; z: number; yaw: number };
  }
> = {
  US: {
    pier: { ...MAPS.iron_archipelago.navalBerths.US.pier },
    patrolBoat: { ...MAPS.iron_archipelago.navalBerths.US.patrolBoat },
    warship: { ...MAPS.iron_archipelago.navalBerths.US.warship },
    droneMothership: { ...MAPS.iron_archipelago.navalBerths.US.droneMothership },
    submarine: { ...MAPS.iron_archipelago.navalBerths.US.submarine },
  },
  RU: {
    pier: { ...MAPS.iron_archipelago.navalBerths.RU.pier },
    patrolBoat: { ...MAPS.iron_archipelago.navalBerths.RU.patrolBoat },
    warship: { ...MAPS.iron_archipelago.navalBerths.RU.warship },
    droneMothership: { ...MAPS.iron_archipelago.navalBerths.RU.droneMothership },
    submarine: { ...MAPS.iron_archipelago.navalBerths.RU.submarine },
  },
};

export const OBJECTIVES: ObjectiveDef[] = MAPS.iron_archipelago.objectives.map((o) => ({ ...o }));

export const LEVOLUTION_TOWER_POS: { x: number; y: number; z: number } = {
  x: MAPS.iron_archipelago.objectives[MAPS.iron_archipelago.levolutionObjIdx].x,
  y: 0,
  z: MAPS.iron_archipelago.objectives[MAPS.iron_archipelago.levolutionObjIdx].z,
};

/**
 * Switches the active theatre in-place so every system reading ISLAND_DEFS, ARCHIPELAGO_BRIDGES,
 * HQ_SPAWNS, NAVAL_BERTHS, OBJECTIVES, LEVOLUTION_TOWER_POS, or ACTIVE_MAP sees the new map immediately.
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
    droneMothership: { ...def.navalBerths.US.droneMothership },
    submarine: { ...def.navalBerths.US.submarine },
  };
  NAVAL_BERTHS.RU = {
    pier: { ...def.navalBerths.RU.pier },
    patrolBoat: { ...def.navalBerths.RU.patrolBoat },
    warship: { ...def.navalBerths.RU.warship },
    droneMothership: { ...def.navalBerths.RU.droneMothership },
    submarine: { ...def.navalBerths.RU.submarine },
  };

  OBJECTIVES.length = 0;
  for (const obj of def.objectives) OBJECTIVES.push({ ...obj });

  const levObj = def.objectives[def.levolutionObjIdx] ?? def.objectives[4];
  LEVOLUTION_TOWER_POS.x = levObj.x;
  LEVOLUTION_TOWER_POS.y = 0;
  LEVOLUTION_TOWER_POS.z = levObj.z;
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
    reloadTime: 1.05,
    muzzleVelocity: 260,
    gravityScale: 0.45,
    hipSpread: 0.026,
    adsSpread: 0.0042,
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
    reloadTime: 0.925,
    muzzleVelocity: 225,
    gravityScale: 0.55,
    hipSpread: 0.018,
    adsSpread: 0.0065,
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
    reloadTime: 1.7,
    muzzleVelocity: 265,
    gravityScale: 0.48,
    hipSpread: 0.036,
    adsSpread: 0.0052,
    recoilPitch: 0.0155,
    recoilYaw: 0.009,
    adsFov: 60,
    isScoped: false,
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
    reloadTime: 1.4,
    muzzleVelocity: 380,
    gravityScale: 0.36,
    hipSpread: 0.055,
    adsSpread: 0.0004,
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
    reloadTime: 0.75,
    muzzleVelocity: 195,
    gravityScale: 0.65,
    hipSpread: 0.022,
    adsSpread: 0.0072,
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
    reloadTime: 1.25,
    muzzleVelocity: 78,
    gravityScale: 0.42,
    hipSpread: 0.016,
    adsSpread: 0.0038,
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
    reloadTime: 1.375,
    muzzleVelocity: 64,
    gravityScale: 0.54,
    hipSpread: 0.018,
    adsSpread: 0.0042,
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
    lockTime: 0.95,
    lockRange: 750,
    damage: 160,
    headshotMult: 1.0,
    rpm: 24,
    magSize: 1,
    reserveAmmo: 4,
    reloadTime: 1.425,
    muzzleVelocity: 120,
    gravityScale: 0.04,
    hipSpread: 0.012,
    adsSpread: 0.002,
    recoilPitch: 0.052,
    recoilYaw: 0.008,
    adsFov: 52,
    splashRadius: 13.0,
    splashDamage: 205,
    vehicleDamageMult: 2.6,
    soundType: 'rpg',
    statBars: { dmg: 90, rpm: 16, rng: 98, ctrl: 86 },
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
    lockTime: 1.15,
    lockRange: 650,
    damage: 245,
    headshotMult: 1.0,
    rpm: 20,
    magSize: 1,
    reserveAmmo: 3,
    reloadTime: 1.55,
    muzzleVelocity: 52,
    gravityScale: 0.12,
    hipSpread: 0.014,
    adsSpread: 0.0015,
    recoilPitch: 0.048,
    recoilYaw: 0.006,
    adsFov: 50,
    isScoped: false,
    splashRadius: 16.5,
    splashDamage: 260,
    vehicleDamageMult: 3.0,
    soundType: 'rpg',
    statBars: { dmg: 100, rpm: 12, rng: 96, ctrl: 90 },
  },
  knife: {
    id: 'knife',
    name: 'M9 BAYONET',
    shortName: 'KNIFE',
    modelKey: 'weapon_knife',
    category: 'melee',
    fireMode: 'MELEE',
    damage: 100,
    headshotMult: 1.5,
    rpm: 125,
    magSize: 1,
    reserveAmmo: 0,
    reloadTime: 0.18,
    muzzleVelocity: 15,
    gravityScale: 0,
    hipSpread: 0,
    adsSpread: 0,
    recoilPitch: 0,
    recoilYaw: 0,
    adsFov: 68,
    soundType: 'melee',
    statBars: { dmg: 100, rpm: 76, rng: 8, ctrl: 100 },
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
    summary: 'Variable-optic .338 bolt-action sharpshooter with authentic 3D scope & tactical radar.',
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
  'SGT. ZAITSEV', 'CPL. VORONOV', 'PVT. MELNIKOV', 'LT. KARPOV', 'SPC. FEDOROV',
  'SGT. KISELEV', 'CPL. DENISOV', 'PVT. TITOV', 'SPC. EGOROV', 'SGT. KRYLOV',
  'CPL. ZHUKOV', 'PVT. SOLOVIEV', 'SPC. BOGDANOV', 'LT. MIKHAILOV', 'SGT. CHERNOV', 'CPL. MEDVEDEV',
];

/** Quadrupled Stratosphere-to-Space Zeno's Paradox (Gojo Infinity) Altitude Ceilings */
export const HELI_CEILING_START = 2240;
export const HELI_CEILING_LIMIT = 2880;
export const JET_CEILING_START = 3200;
export const JET_CEILING_LIMIT = 4160;
export const AI_HELI_CEILING_START = 320;
export const AI_HELI_CEILING_LIMIT = 420;

/**
 * Smoothly reduces gravity as altitude climbs toward the 4,160m edge-of-space ceiling:
 * - Below 350m: full 1.00g gravity
 * - Stratosphere (~2,200m): ~0.55g reduced gravity
 * - Near-space (~4,000m+): 0.14g low-gravity space float!
 */
export function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function smoothstep01(v: number): number {
  const t = v <= 0 ? 0 : v >= 1 ? 1 : v;
  return t * t * (3 - 2 * t);
}

export function getAltitudeGravityScale(y: number): number {
  const smooth = smoothstep01((y - 350) / (JET_CEILING_LIMIT - 350));
  return 1.0 - smooth * 0.86;
}

export function getSpaceSkyFactor(y: number): number {
  return smoothstep01((y - 380) / (JET_CEILING_START - 380));
}

export function wrapAnglePi(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

export interface ZenoStepResult {
  next: number;
  vel: number;
  factor: number;
}

export function stepZenoBorderCoordToRef(
  coord: number,
  vel: number,
  dt: number,
  startDist: number,
  limitDist: number,
  out: ZenoStepResult
): ZenoStepResult {
  const absC = Math.abs(coord);
  const sign = coord >= 0 ? 1 : -1;
  if (absC <= startDist || vel * sign <= 0) {
    const raw = coord + vel * dt;
    if (Math.abs(raw) > startDist && raw * vel > 0) {
      const s = raw >= 0 ? 1 : -1;
      const overshoot = Math.abs(raw) - startDist;
      const span = Math.max(1, limitDist - startDist);
      const dampedOvershoot = span * (1 - Math.exp(-overshoot / span));
      out.next = s * (startDist + dampedOvershoot);
      out.vel = vel;
      out.factor = 1;
      return out;
    }
    out.next = raw;
    out.vel = vel;
    out.factor = 1;
    return out;
  }

  const span = Math.max(1, limitDist - startDist);
  const remaining = Math.max(0.01, limitDist - absC);
  const ratio = Math.min(1, remaining / span);
  const factor = Math.pow(ratio, 1.35);
  const dampedVel = vel * factor;
  let next = coord + dampedVel * dt;
  if (Math.abs(next) >= limitDist - 0.01) {
    next = coord + (sign * (limitDist - 0.005) - coord) * Math.min(0.45, Math.abs(vel) * dt * 0.25);
  }
  out.next = next;
  out.vel = dampedVel;
  out.factor = factor;
  return out;
}

export function stepZenoBorderCoord(
  coord: number,
  vel: number,
  dt: number,
  startDist: number,
  limitDist: number
): ZenoStepResult {
  return stepZenoBorderCoordToRef(coord, vel, dt, startDist, limitDist, { next: 0, vel: 0, factor: 1 });
}

export function stepZenoCeilingToRef(
  y: number,
  vel: number,
  dt: number,
  startAlt: number,
  limitAlt: number,
  out: ZenoStepResult
): ZenoStepResult {
  if (y <= startAlt || vel <= 0) {
    const raw = y + vel * dt;
    if (raw > startAlt && vel > 0) {
      const overshoot = raw - startAlt;
      const span = Math.max(1, limitAlt - startAlt);
      const dampedOvershoot = span * (1 - Math.exp(-overshoot / span));
      out.next = startAlt + dampedOvershoot;
      out.vel = vel;
      out.factor = 1;
      return out;
    }
    out.next = raw;
    out.vel = vel;
    out.factor = 1;
    return out;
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
  out.next = next;
  out.vel = dampedVel;
  out.factor = factor;
  return out;
}

export function stepZenoCeiling(
  y: number,
  vel: number,
  dt: number,
  startAlt: number,
  limitAlt: number
): ZenoStepResult {
  return stepZenoCeilingToRef(y, vel, dt, startAlt, limitAlt, { next: 0, vel: 0, factor: 1 });
}

