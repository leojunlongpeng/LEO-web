export type { VehiclePresetId } from '../store/gameStore';

export const WORLD_HALF = 480; // 960m x 960m city island
export const WORLD_SIZE = WORLD_HALF * 2;
export const ROAD_WIDTH = 22;
export const SIDEWALK_WIDTH = 4;

// Major arterial roads (center coordinates). Spacing gives rich, compact city blocks.
export const ROAD_X = [-320, -160, 0, 160, 320];
export const ROAD_Z = [-320, -160, 0, 160, 320];

// Ocean starts east of beachfront boardwalk
export const BEACH_START_X = 344;
export const OCEAN_START_X = 408;

export type DistrictId = 'cbd' | 'beach' | 'harbor' | 'plaza';

export interface DistrictMeta {
  id: DistrictId;
  name: string;
  en: string;
  accent: string;
}

export const DISTRICTS: Record<DistrictId, DistrictMeta> = {
  cbd: { id: 'cbd', name: '金融中心区', en: 'DOWNTOWN CBD', accent: '#00e5ff' },
  beach: { id: 'beach', name: '日落霓虹海滨', en: 'NEON BEACHFRONT', accent: '#ff4fa3' },
  harbor: { id: 'harbor', name: '工业港区与特技场', en: 'HARBOR & DOCKS', accent: '#ffb020' },
  plaza: { id: 'plaza', name: '中心广场与喷漆区', en: 'CENTRAL PLAZA', accent: '#39e58c' },
};

export function getDistrictAt(x: number, z: number): DistrictMeta {
  if (x >= 175) return DISTRICTS.beach;
  if (z >= 145) return DISTRICTS.harbor;
  if (z <= -135 && x < 175) return DISTRICTS.cbd;
  return DISTRICTS.plaza;
}

export interface BuildingDef {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  style: 'glass' | 'deco' | 'warehouse' | 'tower' | 'plaza';
  tint: string;
  neonColor?: string;
  hasRoofTop?: boolean;
  hasBillboard?: boolean;
}

export interface StuntRampDef {
  id: string;
  name: string;
  x: number;
  z: number;
  w: number;
  length: number;
  height: number;
  yaw: number; // radians; direction vehicle drives UP the ramp (local +Z or -Z -> we define +Z climbs? Actually forward in Three.js is -Z!)
}

export interface PayNSprayDef {
  id: string;
  name: string;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
}

export interface DestructibleSpawn {
  kind: 'streetlight' | 'hydrant' | 'cone' | 'crate' | 'barrel';
  x: number;
  z: number;
  yaw?: number;
}

// Deterministic pseudo-random helper so visuals, colliders, and minimap match 100%
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function buildBuildings(): BuildingDef[] {
  const rand = seeded(202607);
  const list: BuildingDef[] = [];
  let idx = 0;

  const glassTints = ['#1b2a44', '#1f3556', '#213a5e', '#16243a', '#263956'];
  const decoTints = ['#f7c6d4', '#ffd8be', '#b8f2e6', '#fce1e4', '#d8e2dc', '#ffe5b4'];
  const neonColors = ['#ff2e93', '#00e5ff', '#a855f7', '#ffb020', '#2de2e6'];
  const warehouseTints = ['#3b4252', '#4c566a', '#524b45', '#3d4f5c'];

  // Blocks between consecutive roads: (-320..-160), (-160..0), (0..160), (160..320)
  const bxRanges: [number, number][] = [
    [-440, -342],
    [-298, -182],
    [-138, -22],
    [22, 138],
    [182, 298],
  ];
  const bzRanges: [number, number][] = [
    [-440, -342],
    [-298, -182],
    [-138, -22],
    [22, 138],
    [182, 298],
    [342, 435],
  ];

  for (const [x0, x1] of bxRanges) {
    for (const [z0, z1] of bzRanges) {
      const cx = (x0 + x1) * 0.5;
      const cz = (z0 + z1) * 0.5;
      const bw = x1 - x0;
      const bd = z1 - z0;

      // Reserve Central Plaza block (cx in -138..-22, cz in -138..-22) for fountain & open showcase
      if (Math.abs(cx + 80) < 20 && Math.abs(cz + 80) < 20) continue;
      // Reserve Pay 'n' Spray #1 block (cx ~ 80, cz ~ -80)
      if (Math.abs(cx - 80) < 20 && Math.abs(cz + 80) < 20) continue;
      // Reserve Pay 'n' Spray #2 block (cx ~ 80, cz ~ 240)
      if (Math.abs(cx - 80) < 20 && Math.abs(cz - 240) < 20) continue;
      // Reserve Harbor Stunt Arena open yard (cx ~ -80, cz ~ 240)
      if (Math.abs(cx + 80) < 20 && Math.abs(cz - 240) < 20) continue;
      // Reserve spawn plaza open apron (cx ~ -80, cz ~ 80)
      if (Math.abs(cx + 80) < 20 && Math.abs(cz - 80) < 20) continue;

      const dist = getDistrictAt(cx, cz).id;

      // Subdivide block into 2x2 or 1x2 sleek buildings with alleys
      const splitX = bw > 95 ? 2 : 1;
      const splitZ = bd > 95 ? 2 : 1;
      const cellW = (bw - (splitX - 1) * 14) / splitX;
      const cellD = (bd - (splitZ - 1) * 14) / splitZ;

      for (let ix = 0; ix < splitX; ix++) {
        for (let iz = 0; iz < splitZ; iz++) {
          const px = x0 + cellW * 0.5 + ix * (cellW + 14);
          const pz = z0 + cellD * 0.5 + iz * (cellD + 14);

          // Leave alleys/courtyards around outer rim slightly airy
          if (dist === 'harbor' && rand() < 0.28) continue;

          const pad = dist === 'beach' ? 8 : 6;
          const w = Math.max(22, cellW - pad * 2 - rand() * 8);
          const d = Math.max(22, cellD - pad * 2 - rand() * 8);

          let h = 28;
          let style: BuildingDef['style'] = 'glass';
          let tint = glassTints[0];

          if (dist === 'cbd') {
            style = rand() < 0.35 ? 'tower' : 'glass';
            h = style === 'tower' ? 75 + rand() * 88 : 44 + rand() * 58;
            tint = glassTints[Math.floor(rand() * glassTints.length)];
          } else if (dist === 'beach') {
            style = 'deco';
            h = 18 + rand() * 34;
            tint = decoTints[Math.floor(rand() * decoTints.length)];
          } else if (dist === 'harbor') {
            style = 'warehouse';
            h = 12 + rand() * 14;
            tint = warehouseTints[Math.floor(rand() * warehouseTints.length)];
          } else {
            style = rand() < 0.5 ? 'glass' : 'plaza';
            h = 26 + rand() * 44;
            tint = style === 'glass'
              ? glassTints[Math.floor(rand() * glassTints.length)]
              : '#2b3345';
          }

          list.push({
            id: `b_${idx++}`,
            x: px,
            z: pz,
            w,
            d,
            h,
            style,
            tint,
            neonColor: neonColors[Math.floor(rand() * neonColors.length)],
            hasRoofTop: style === 'tower' || (style === 'glass' && rand() > 0.4),
            hasBillboard: (dist === 'cbd' || dist === 'plaza') && rand() > 0.62,
          });
        }
      }
    }
  }

  return list;
}

export const BUILDINGS: BuildingDef[] = buildBuildings();

// 6 high-visibility yellow stunt ramps distributed around Harbor, Beach, Plaza & Highway approaches
export const STUNT_RAMPS: StuntRampDef[] = [
  { id: 'r_harbor_1', name: '港区巨型飞跃 #1', x: -80, z: 256, w: 14, length: 24, height: 6.2, yaw: 0 },
  { id: 'r_harbor_2', name: '港区双联跳台 #2', x: -56, z: 222, w: 12, length: 20, height: 5.0, yaw: Math.PI },
  { id: 'r_harbor_3', name: '码头海面跃迁 #3', x: -115, z: 280, w: 11, length: 18, height: 4.8, yaw: Math.PI * 0.5 },
  { id: 'r_beach_1', name: '日落海滨跳台 #4', x: 356, z: 60, w: 11, length: 18, height: 4.5, yaw: 0 },
  { id: 'r_beach_2', name: '棕榈沙滩飞跃 #5', x: 356, z: -100, w: 11, length: 18, height: 4.5, yaw: Math.PI },
  { id: 'r_plaza_1', name: '中心大道飞跃 #6', x: 0, z: 92, w: 10, length: 17, height: 3.9, yaw: 0 },
];

export const PAY_N_SPRAYS: PayNSprayDef[] = [
  { id: 'pns_plaza', name: '中心喷漆改车行 (Pay \'n\' Spray)', x: 80, z: -80, w: 24, d: 18, h: 10 },
  { id: 'pns_harbor', name: '港区维修喷漆站 (Pay \'n\' Spray)', x: 80, z: 240, w: 24, d: 18, h: 10 },
];

// Spawn point: facing north along clean Central Avenue near Plaza & Pay 'n' Spray
export const PLAYER_SPAWN = {
  x: 0,
  y: 0.92,
  z: 140,
  yaw: 0, // facing -Z (north) straight toward Plaza jump ramp & CBD skyline!
};

export interface OverpassDeckDef {
  x: number;
  z: number;
  w: number;
  d: number;
  yTop: number;
  thickness: number;
}

// Elevated east-west expressway viaduct framing the Downtown CBD skyline at z = -160
export const OVERPASS_DECKS: OverpassDeckDef[] = [
  { x: -160, z: -160, w: 220, d: 12, yTop: 11, thickness: 1.4 },
];

export const OVERPASS_PILLARS: { x: number; z: number; h: number }[] = [
  { x: -248, z: -160, h: 11 },
  { x: -200, z: -160, h: 11 },
  { x: -120, z: -160, h: 11 },
  { x: -72, z: -160, h: 11 },
];

export function buildDestructibleSpawns(): DestructibleSpawn[] {
  const spawns: DestructibleSpawn[] = [];

  // Streetlights along main avenues (clean spacing, never inside road lanes)
  const lightSpotsZ = [-260, -200, -100, -40, 40, 100, 200, 260];
  for (const rx of [-160, 0, 160, 320]) {
    for (const lz of lightSpotsZ) {
      if (rx === 0 && lz === 100) continue; // clear sightline at spawn
      spawns.push({ kind: 'streetlight', x: rx + ROAD_WIDTH * 0.5 + 2.2, z: lz, yaw: Math.PI });
      if (rx !== 320) {
        spawns.push({ kind: 'streetlight', x: rx - ROAD_WIDTH * 0.5 - 2.2, z: lz, yaw: 0 });
      }
    }
  }

  // Fire hydrants on key street corners (pressurized water jets when knocked over!)
  const hydrantSpots: [number, number][] = [
    [-13, 122], [13, 122], [-13, 42], [13, 42],
    [-13, -18], [13, -18], [147, -18], [173, -18],
    [307, 42], [307, -38], [-147, -38], [147, 138],
    [-13, 218], [13, 218],
  ];
  for (const [x, z] of hydrantSpots) {
    spawns.push({ kind: 'hydrant', x, z });
  }

  // Explosive red oil barrels in Harbor stunt yard & alleyways
  const barrelClusters: [number, number][] = [
    [-92, 224], [-95, 225], [-93, 227],
    [-40, 250], [-38, 252], [-42, 253],
    [-108, 264], [-105, 262],
    [102, 218], [104, 219],
    [-106, -98], [-103, -98],
  ];
  for (const [x, z] of barrelClusters) {
    spawns.push({ kind: 'barrel', x, z });
  }

  // Traffic cones & wooden crates near stunt ramp #6 and harbor yard
  const cones: [number, number][] = [
    [-8, 108], [8, 108], [-9, 102], [9, 102],
    [-88, 272], [-72, 272], [-90, 266], [-70, 266],
    [348, 76], [364, 76],
  ];
  for (const [x, z] of cones) {
    spawns.push({ kind: 'cone', x, z });
  }

  const crates: [number, number][] = [
    [-112, 232], [-112, 234.5], [-109.5, 233],
    [-64, 276], [-62, 276], [-63, 278.5],
    [54, 238], [56, 238],
    [98, -68], [100, -68],
  ];
  for (const [x, z] of crates) {
    spawns.push({ kind: 'crate', x, z });
  }

  return spawns;
}

export const DESTRUCTIBLE_SPAWNS: DestructibleSpawn[] = buildDestructibleSpawns();

export const CAR_PRESETS = {
  supercar: {
    id: 'supercar' as const,
    name: '霓虹超跑 V12',
    en: 'VALKYRIE GT',
    mass: 1380,
    maxEngineForce: 15800,
    maxSpeedKmh: 285,
    brakeForce: 16500,
    suspensionRest: 0.42,
    suspensionStiff: 42000,
    suspensionDamp: 4600,
    gripLat: 11.2,
    gripDrift: 4.4,
    defaultColor: '#ff2e93',
    chassisW: 2.02,
    chassisH: 0.56,
    chassisL: 4.55,
    wheelRadius: 0.36,
    wheelBase: 2.75,
    trackWidth: 1.72,
  },
  muscle: {
    id: 'muscle' as const,
    name: '美式肌肉 V8',
    en: 'DIABLO RT',
    mass: 1620,
    maxEngineForce: 16800,
    maxSpeedKmh: 245,
    brakeForce: 17000,
    suspensionRest: 0.48,
    suspensionStiff: 37000,
    suspensionDamp: 4200,
    gripLat: 9.8,
    gripDrift: 3.6,
    defaultColor: '#ff6b00',
    chassisW: 2.06,
    chassisH: 0.68,
    chassisL: 4.82,
    wheelRadius: 0.38,
    wheelBase: 2.86,
    trackWidth: 1.74,
  },
  police: {
    id: 'police' as const,
    name: '拦截警车 NBPD',
    en: 'INTERCEPTOR',
    mass: 1740,
    maxEngineForce: 17600,
    maxSpeedKmh: 262,
    brakeForce: 19500,
    suspensionRest: 0.48,
    suspensionStiff: 40000,
    suspensionDamp: 4600,
    gripLat: 10.6,
    gripDrift: 4.1,
    defaultColor: '#f8fafc',
    chassisW: 2.02,
    chassisH: 0.68,
    chassisL: 4.86,
    wheelRadius: 0.38,
    wheelBase: 2.88,
    trackWidth: 1.74,
  },
  suv: {
    id: 'suv' as const,
    name: '重装越野 SUV',
    en: 'TITAN 4X4',
    mass: 2350,
    maxEngineForce: 21500,
    maxSpeedKmh: 215,
    brakeForce: 23000,
    suspensionRest: 0.62,
    suspensionStiff: 46000,
    suspensionDamp: 5800,
    gripLat: 9.2,
    gripDrift: 4.0,
    defaultColor: '#00b4d8',
    chassisW: 2.18,
    chassisH: 0.92,
    chassisL: 4.92,
    wheelRadius: 0.45,
    wheelBase: 2.94,
    trackWidth: 1.84,
  },
  taxi: {
    id: 'taxi' as const,
    name: '霓虹湾出租车',
    en: 'BAY CAB CO.',
    mass: 1580,
    maxEngineForce: 13800,
    maxSpeedKmh: 210,
    brakeForce: 16000,
    suspensionRest: 0.46,
    suspensionStiff: 35000,
    suspensionDamp: 4000,
    gripLat: 9.6,
    gripDrift: 3.9,
    defaultColor: '#facc15',
    chassisW: 1.96,
    chassisH: 0.66,
    chassisL: 4.62,
    wheelRadius: 0.36,
    wheelBase: 2.74,
    trackWidth: 1.66,
  },
};

export const PAINT_SWATCHES = [
  '#ff2e93',
  '#00e5ff',
  '#ff6b00',
  '#facc15',
  '#a855f7',
  '#10b981',
  '#f8fafc',
  '#ef4444',
];
