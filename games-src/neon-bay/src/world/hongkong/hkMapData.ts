export const HK_WORLD_HALF_X = 480; // ~960m East-West (Central -> Admiralty)
export const HK_HARBOUR_EDGE_Z = -168; // North shore seawall of Victoria Harbour
export const HK_PEAK_START_Z = 278; // South foothill of Victoria Peak (太平山)
export const HK_ROAD_WIDTH = 20;
export const HK_LANE_OFFSET = 4.2; // Hong Kong LEFT-HAND TRAFFIC lane offset from road center

// 4 iconic parallel East-West streets of Central (North -> South)
export const HK_ROAD_Z = [-102, 0, 110, 220];
export const HK_TRAM_Z = 110; // Des Voeux Rd Central (德輔道中) carries the classic Ding-Ding Tram!

export const HK_EW_NAMES: Record<number, { zh: string; en: string }> = {
  [-102]: { zh: '民光街', en: 'MAN KWONG ST' },
  [0]:    { zh: '干諾道中', en: 'CONNAUGHT RD CENTRAL' },
  [110]:  { zh: '德輔道中', en: 'DES VOEUX RD CENTRAL' },
  [220]:  { zh: '皇后大道中', en: "QUEEN'S RD CENTRAL" },
};

// 5 North-South cross streets (West -> East)
export const HK_ROAD_X = [-300, -150, 0, 150, 300];
export const HK_NS_NAMES: Record<number, { zh: string; en: string }> = {
  [-300]: { zh: '租庇利街', en: 'JUBILEE ST' },
  [-150]: { zh: '畢打街', en: 'PEDDER ST' },
  [0]:    { zh: '康樂廣場', en: 'CONNAUGHT PLACE' },
  [150]:  { zh: '雪廠街', en: 'ICE HOUSE ST' },
  [300]:  { zh: '美利道', en: 'MURRAY RD' },
};

export interface HkBoxDef {
  id: string;
  name?: string;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  kind: 'hero_ifc' | 'hero_jardine' | 'hero_hsbc' | 'hero_boc' | 'hero_center' | 'office' | 'commercial' | 'pier';
}

// Curated Hong Kong Central skyline (accurate relative positions & silhouettes!)
export const HK_HERO_LANDMARKS: HkBoxDef[] = [
  { id: 'two_ifc', name: '國際金融中心二期 Two IFC', x: -75, z: -52, w: 46, d: 44, h: 192, kind: 'hero_ifc' },
  { id: 'jardine_house', name: '怡和大廈 Jardine House', x: 75, z: -52, w: 44, d: 34, h: 98, kind: 'hero_jardine' },
  { id: 'hsbc_main', name: '滙豐總行大廈 HSBC', x: 75, z: 165, w: 48, d: 42, h: 96, kind: 'hero_hsbc' },
  { id: 'boc_tower', name: '中銀大廈 Bank of China Tower', x: 225, z: 165, w: 46, d: 46, h: 176, kind: 'hero_boc' },
  { id: 'the_center', name: '中環中心 The Center', x: -225, z: 165, w: 46, d: 46, h: 164, kind: 'hero_center' },
  { id: 'star_ferry_pier', name: '天星碼頭 Star Ferry Pier 7', x: 0, z: -150, w: 58, d: 24, h: 14, kind: 'pier' },
];

export const HK_WHEEL_POS = { x: 102, z: -144, radius: 28 };

export interface HkPayNSprayDef {
  id: string;
  name: string;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
}

// 2 spacious open drive-through luxury detailing / respray bays clearing all Wanted Stars!
export const HK_PAY_N_SPRAYS: HkPayNSprayDef[] = [
  { id: 'pns_ifc', name: '中環海濱改車噴漆站', x: -195, z: -55, w: 22, d: 18, h: 9 },
  { id: 'pns_admiralty', name: '金鐘維港改車行', x: 225, z: -55, w: 22, d: 18, h: 9 },
];

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface HkOsmOverride {
  buildings?: Array<{ id: string; name?: string; x: number; z: number; w: number; d: number; h: number }>;
}

export function buildHkInfillBuildings(osm?: HkOsmOverride | null): HkBoxDef[] {
  const list: HkBoxDef[] = [];
  const rnd = seeded(852001);

  const heroRects = HK_HERO_LANDMARKS.map((h) => ({ x: h.x, z: h.z, w: h.w + 26, d: h.d + 26 }));
  const overlapsRoad = (x: number, z: number, w: number, d: number) => {
    for (const rx of HK_ROAD_X) {
      if (Math.abs(x - rx) < w * 0.5 + HK_ROAD_WIDTH * 0.5 + 4) return true;
    }
    for (const rz of HK_ROAD_Z) {
      if (Math.abs(z - rz) < d * 0.5 + HK_ROAD_WIDTH * 0.5 + 4) return true;
    }
    return false;
  };
  const overlapsHero = (x: number, z: number, w: number, d: number) =>
    heroRects.some((hr) => Math.abs(x - hr.x) < (w + hr.w) * 0.5 && Math.abs(z - hr.z) < (d + hr.d) * 0.5);

  if (osm?.buildings && osm.buildings.length > 0) {
    for (const b of osm.buildings.slice(0, 90)) {
      if (b.z < -118 || b.z > 258 || Math.abs(b.x) > 420) continue;
      if (overlapsRoad(b.x, b.z, b.w, b.d) || overlapsHero(b.x, b.z, b.w, b.d)) continue;
      list.push({ id: b.id, name: b.name, x: b.x, z: b.z, w: b.w, d: b.d, h: b.h, kind: 'office' });
    }
    if (list.length > 10) return list;
  }

  // Deterministic Central city blocks between cross streets
  const xBlocks: [number, number][] = [
    [-420, -320],
    [-280, -170],
    [-130, -20],
    [20, 130],
    [170, 280],
    [320, 420],
  ];
  const zBlocks: [number, number][] = [
    [-82, -20],
    [20, 90],
    [130, 200],
  ];

  let idx = 0;
  for (const [x0, x1] of xBlocks) {
    for (const [z0, z1] of zBlocks) {
      const cx = (x0 + x1) * 0.5;
      const cz = (z0 + z1) * 0.5;
      // Keep hero landmark plazas clear!
      if (Math.abs(cx + 75) < 40 && Math.abs(cz + 52) < 40) continue;
      if (Math.abs(cx - 75) < 40 && Math.abs(cz + 52) < 40) continue;
      if (Math.abs(cx - 75) < 40 && Math.abs(cz - 165) < 40) continue;
      if (Math.abs(cx - 225) < 40 && Math.abs(cz - 165) < 40) continue;
      if (Math.abs(cx + 225) < 40 && Math.abs(cz - 165) < 40) continue;
      // Keep Statue Square open view toward HSBC & BOC Tower
      if (Math.abs(cx - 75) < 45 && Math.abs(cz - 55) < 45) continue;
      // Keep both Pay 'n' Spray drive-in bays 100% open and easy to enter!
      if (HK_PAY_N_SPRAYS.some((pns) => Math.abs(cx - pns.x) < 42 && Math.abs(cz - pns.z) < 40)) continue;

      const splitX = x1 - x0 > 90 ? 2 : 1;
      const cw = (x1 - x0 - (splitX - 1) * 12) / splitX;
      for (let ix = 0; ix < splitX; ix++) {
        const bx = x0 + cw * 0.5 + ix * (cw + 12);
        const w = Math.max(24, cw - 8 - rnd() * 6);
        const d = Math.max(24, z1 - z0 - 10 - rnd() * 6);
        // Natural Central density: taller inland towers, mid-rise waterfront buildings
        const h = cz > 100 ? 64 + rnd() * 68 : cz > 0 ? 48 + rnd() * 54 : 38 + rnd() * 44;
        list.push({
          id: `hk_b_${idx++}`,
          x: bx,
          z: cz,
          w,
          d,
          h,
          kind: rnd() > 0.35 ? 'office' : 'commercial',
        });
      }
    }
  }
  return list;
}

export function getHkStreetAt(x: number, z: number): { zh: string; en: string } {
  if (z < -120) return { zh: '中環海濱長廊', en: 'CENTRAL WATERFRONT PROMENADE' };
  let bestDist = Infinity;
  let best = { zh: '干諾道中', en: 'CONNAUGHT RD CENTRAL' };
  for (const rz of HK_ROAD_Z) {
    const d = Math.abs(z - rz);
    if (d < bestDist && d < 28) {
      bestDist = d;
      best = HK_EW_NAMES[rz];
    }
  }
  for (const rx of HK_ROAD_X) {
    const d = Math.abs(x - rx);
    if (d < bestDist && d < 22) {
      bestDist = d;
      best = HK_NS_NAMES[rx];
    }
  }
  return best;
}

// Hero Opening Vista Spawn: Rolls-Royce Phantom VIII parked directly on the open granite waterfront promenade
// between Star Ferry Pier and the Hong Kong Observation Wheel — 100% UNOBSTRUCTED view of shimmering Victoria Harbour!
export const HK_PLAYER_SPAWN = {
  x: -102,
  y: 1.05,
  z: -136, // open waterfront promenade west of Star Ferry Pier 7!
  yaw: -Math.PI * 0.5, // facing East (+X) toward Observation Wheel, Pier 7 & Harbour!
};
