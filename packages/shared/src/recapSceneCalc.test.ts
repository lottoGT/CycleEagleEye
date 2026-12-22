import { describe, expect, it } from 'vitest';
import {
  RECAP_CUT_STEP_MS,
  RouteSideIndex,
  attachAndThinTrack,
  buildPlaces,
  classifyRouteZones,
  computeKomBoard,
  computeTrackCuts,
  detectRouteTunnels,
  gradeLookup,
  matchLinearLandmark,
  nearestOnRoute,
  projectFeatureOntoRoute,
  routeSummit,
  selectSceneFeatures,
  selectStreetFurniture,
  stripTownshipSuffix,
  type CutSample,
  type FeatureCandidate,
} from './recapSceneCalc.js';
import { RECAP_FEATURE_MAX_COUNT, RECAP_STREET_FURNITURE_MAX_COUNT, type RecapStreetFurniture } from './recapScene.js';
import type { RouteArea, RoutePoint } from './schemas.js';

const T0 = 1_800_000_000_000;

/** phases: [秒數, 時速]；從 startDist 出發，每秒一筆 */
function ride(startDist: number, phases: [number, number][], t0 = T0): CutSample[] {
  const out: CutSample[] = [];
  let d = startDist;
  let t = t0;
  for (const [sec, kph] of phases) {
    for (let i = 0; i < sec; i++) {
      out.push({ t, distM: d, speedKph: kph });
      d += kph / 3.6;
      t += 1000;
    }
  }
  return out;
}

const flat = () => 0;
const mainGroup = [
  { riderId: 'a', samples: ride(0, [[2400, 27]]) },
  { riderId: 'b', samples: ride(10, [[2400, 27]]) },
  { riderId: 'c', samples: ride(20, [[2400, 27]]) },
];

describe('computeTrackCuts', () => {
  it('落後但速度合理：不截斷', () => {
    const slow = { riderId: 'x', samples: ride(0, [[2400, 12]]) }; // 12 km/h，很快就落後 > 2 km
    const cuts = computeTrackCuts([...mainGroup, slow], flat);
    expect(cuts.find((c) => c.riderId === 'x')!.trackEndsAt).toBeNull();
    expect(cuts.filter((c) => c.trackEndsAt !== null)).toHaveLength(0);
  });

  it('跟著主集團的高速（沒有落後）不截斷', () => {
    const fast = ['a', 'b', 'c'].map((id, i) => ({ riderId: id, samples: ride(i * 5, [[300, 65]]) }));
    const cuts = computeTrackCuts(fast, flat);
    expect(cuts.every((c) => c.trackEndsAt === null)).toBe(true);
  });

  it('落後 + 持續超速：從異常之前最後一段靜止開始處截斷', () => {
    // 先騎 15 km/h 20 分鐘，靜止 5 分鐘，再 70 km/h
    const car = { riderId: 'x', samples: ride(0, [[1200, 12], [300, 0], [300, 70]]) };
    const cuts = computeTrackCuts([...mainGroup, car], flat);
    const stillStart = T0 + 1200 * 1000;
    expect(cuts.find((c) => c.riderId === 'x')!.trackEndsAt).toBe(stillStart);
  });

  it('找不到靜止段：從異常開始處截斷', () => {
    const car = { riderId: 'x', samples: ride(0, [[1200, 12], [600, 70]]) };
    const cuts = computeTrackCuts([...mainGroup, car], flat);
    const at = cuts.find((c) => c.riderId === 'x')!.trackEndsAt!;
    expect(Math.abs(at - (T0 + 1200 * 1000))).toBeLessThanOrEqual(RECAP_CUT_STEP_MS);
  });

  it('靜止不到 3 分鐘不算等車：從異常開始處截斷', () => {
    const car = { riderId: 'x', samples: ride(0, [[1200, 12], [120, 0], [300, 70]]) };
    const at = computeTrackCuts([...mainGroup, car], flat).find((c) => c.riderId === 'x')!.trackEndsAt!;
    expect(Math.abs(at - (T0 + 1320 * 1000))).toBeLessThanOrEqual(RECAP_CUT_STEP_MS);
  });

  it('起點前的等待不算靜止段', () => {
    const car = { riderId: 'x', samples: ride(0, [[400, 0], [800, 12], [300, 70]]) };
    const at = computeTrackCuts([...mainGroup, car], flat).find((c) => c.riderId === 'x')!.trackEndsAt!;
    expect(at).toBeGreaterThan(T0 + 400 * 1000);
  });

  it('爬坡路段 > 35 km/h 且落後 > 2 km 算異常；平路同樣速度不算', () => {
    const car = { riderId: 'x', samples: ride(0, [[1200, 12], [300, 45]]) };
    expect(computeTrackCuts([...mainGroup, car], flat).find((c) => c.riderId === 'x')!.trackEndsAt).toBeNull();
    const climb = computeTrackCuts([...mainGroup, car], () => 6).find((c) => c.riderId === 'x')!.trackEndsAt;
    expect(climb).not.toBeNull();
  });

  it('單點 GPS 跳動（只有幾秒超速）不截斷', () => {
    const car = { riderId: 'x', samples: ride(0, [[1200, 12], [8, 80], [600, 12]]) };
    expect(computeTrackCuts([...mainGroup, car], flat).find((c) => c.riderId === 'x')!.trackEndsAt).toBeNull();
  });

  it('沒有里程的樣本不參與判定', () => {
    const car = { riderId: 'x', samples: ride(0, [[600, 70]]).map((s) => ({ ...s, distM: null })) };
    expect(computeTrackCuts([...mainGroup, car], flat).find((c) => c.riderId === 'x')!.trackEndsAt).toBeNull();
  });
});

const route = (n: number, eleOf: (i: number) => number | null): RoutePoint[] =>
  Array.from({ length: n }, (_, i) => ({ lat: 24 + i * 0.001, lng: 121, eleM: eleOf(i), distM: i * 111.2, gradePct: 0 }));

describe('routeSummit / computeKomBoard', () => {
  it('最高點比起點高不到 100 m 為 null；沒有海拔為 null', () => {
    expect(routeSummit(route(50, (i) => 100 + i))).toBeNull();
    expect(routeSummit(route(50, () => null))).toBeNull();
    expect(computeKomBoard(route(50, (i) => 100 + i), [], 5)).toBeNull();
  });

  it('依先到達最高點的順序排名；截斷後（軌跡已移除）才到的不列入', () => {
    const r = route(101, (i) => 100 + i * 3); // 最高點在最後一點，高 300 m
    const end = r[100]!;
    const mk = (id: string, t: number, dist: number) => ({
      riderId: id,
      points: [{ t, lat: end.lat, lng: end.lng, distM: dist }],
    });
    const board = computeKomBoard(r, [mk('slow', T0 + 9000, end.distM), mk('fast', T0 + 1000, end.distM), { riderId: 'cut', points: [] }, mk('off', T0 + 500, end.distM - 400)], 5)!;
    expect(board.summit.eleM).toBe(400);
    expect(board.entries.map((e) => e.riderId)).toEqual(['fast', 'slow']);
  });
});

describe('登山王：取樣格內的先後', () => {
  it('同一個取樣格抵達時，用內插分出先後', () => {
    const r = route(101, (i) => 100 + i * 3);
    const end = r[100]!;
    const th = end.distM - 50;
    // 兩人都在 t=10000 的格點才首次達到門檻，但 slow 在格點前較遠、fast 較近
    const mk = (id: string, prevDist: number) => ({
      riderId: id,
      points: [
        { t: T0, lat: end.lat, lng: end.lng, distM: prevDist },
        { t: T0 + 5000, lat: end.lat, lng: end.lng, distM: th + 10 },
      ],
    });
    const board = computeKomBoard(r, [mk('slow', th - 40), mk('fast', th - 5)], 5)!;
    expect(board.entries.map((e) => e.riderId)).toEqual(['fast', 'slow']);
  });
});

describe('gradeLookup', () => {
  it('依里程取坡度', () => {
    const g = gradeLookup([{ distM: 0, gradePct: 1 }, { distM: 100, gradePct: 5 }, { distM: 200, gradePct: 9 }]);
    expect(g(0)).toBe(1);
    expect(g(150)).toBe(5);
    expect(g(999)).toBe(9);
  });
});

describe('地名', () => {
  const areas: RouteArea[] = [
    { startDistM: 0, endDistM: 2000, name: '沙鹿區', county: '臺中市' },
    { startDistM: 2000, endDistM: 4000, name: '獅潭鄉', county: '苗栗縣' },
    { startDistM: 4000, endDistM: 6000, name: '埔里鎮', county: '南投縣' },
  ];
  const pts = route(60, () => 10);

  it('去掉區鄉鎮市字尾', () => {
    expect(stripTownshipSuffix('沙鹿區')).toBe('沙鹿');
    expect(stripTownshipSuffix('獅潭鄉')).toBe('獅潭');
    expect(stripTownshipSuffix('埔里鎮')).toBe('埔里');
    expect(stripTownshipSuffix('中市')).toBe('中');
    expect(stripTownshipSuffix('區')).toBe('區');
  });

  it('landmark 在半徑內才加入；半徑外不加；distM 用最近點的里程', () => {
    const near = { name: '近', lat: pts[30]!.lat, lng: 121.0005, radiusM: 100, priority: 100 };
    const far = { name: '遠', lat: pts[30]!.lat, lng: 121.01, radiusM: 100, priority: 100 };
    const places = buildPlaces(pts, [], [near, far]);
    expect(places.map((p) => p.name)).toEqual(['近']);
    expect(Math.abs(places[0]!.distM - pts[30]!.distM)).toBeLessThan(2);
  });

  it('同名時只留 landmark；township 低優先；依里程排序', () => {
    const lm = { name: '獅潭', lat: pts[20]!.lat, lng: 121, radiusM: 300, priority: 100 };
    const places = buildPlaces(pts, areas, [lm]);
    expect(places.map((p) => `${p.name}:${p.kind}`)).toEqual(['沙鹿:township', '獅潭:landmark', '埔里:township']);
    const tw = places.find((p) => p.kind === 'township')!;
    expect(tw.priority).toBeLessThan(lm.priority);
    expect(places.find((p) => p.name === '埔里')!.distM).toBe(4000);
  });

  it('同名的多筆 landmark 只留里程最前的', () => {
    const a = { name: '鯉魚潭', lat: pts[40]!.lat, lng: 121, radiusM: 200, priority: 80 };
    const b = { name: '鯉魚潭', lat: pts[10]!.lat, lng: 121, radiusM: 200, priority: 80 };
    const places = buildPlaces(pts, [], [a, b]);
    expect(places).toHaveLength(1);
    expect(places[0]!.distM).toBeLessThan(pts[20]!.distM);
  });

  it('nearestOnRoute', () => {
    const r = nearestOnRoute(pts, { lat: pts[10]!.lat, lng: 121.001 })!;
    expect(r.offM).toBeGreaterThan(90);
    expect(r.offM).toBeLessThan(110);
    expect(Math.abs(r.distM - pts[10]!.distM)).toBeLessThan(2);
  });
});

describe('attachAndThinTrack：軌跡功率與抽稀平均', () => {
  const raw = Array.from({ length: 7 }, (_, i) => ({
    t: T0 + i * 5000, // 0, 5, 10, 15, 20, 25, 30 秒
    lat: 24 + i * 0.0001,
    lng: 121,
    distM: i * 40,
  }));

  it('抽稀時取該區間平均值（不只取單點），估算標 powerEstimated: true', () => {
    // 保留點為 t=0, 10, 20, 30 秒：
    // t=10 的區間為 [5, 15) 秒；在 t=10 放極端值 500 W，其餘放 100 W
    const samples = Array.from({ length: 31 }, (_, sec) => ({
      t: T0 + sec * 1000,
      powerW: sec === 10 ? 500 : sec >= 5 && sec < 15 ? 100 : sec >= 15 && sec < 25 ? 250 : 180,
      powerEstimated: sec >= 15 && sec < 25,
    }));
    const pts = attachAndThinTrack(raw, samples, { minStepMs: 10_000, shareMetrics: true });
    expect(pts.map((p) => (p.t - T0) / 1000)).toEqual([0, 10, 20, 30]);
    // [5, 15) 共 10 筆：9 × 100 + 500 = 1400 → 平均 140（不是單點 500）
    expect(pts[1]!.powerW).toBe(140);
    expect(pts[1]!.powerEstimated).toBe(false);
    // [15, 25) 全為估算 250 W
    expect(pts[2]!.powerW).toBe(250);
    expect(pts[2]!.powerEstimated).toBe(true);
    // [0, 5) 與 [25, 30]
    expect(pts[0]!.powerW).toBe(180);
    expect(pts[3]!.powerW).toBe(180);
  });

  it('shareMetrics 為 false 時全部為 null，不洩漏功率', () => {
    const samples = Array.from({ length: 31 }, (_, sec) => ({
      t: T0 + sec * 1000,
      powerW: 320,
      powerEstimated: false,
    }));
    const pts = attachAndThinTrack(raw, samples, { minStepMs: 10_000, shareMetrics: false });
    expect(pts.length).toBeGreaterThan(0);
    for (const p of pts) {
      expect(p.powerW).toBeNull();
      expect(p.powerEstimated).toBe(false);
    }
  });

  it('沒有功率資料或超出單側視窗上限時為 null，不造假', () => {
    const pts = attachAndThinTrack(raw, [], { minStepMs: 10_000, shareMetrics: true });
    expect(pts.every((p) => p.powerW === null && p.powerEstimated === false)).toBe(true);
    // 兩點間隔 120 秒，只在 t=0 有樣本 → t=120 秒應為 null
    const sparse = [
      { t: T0, lat: 24, lng: 121, distM: 0 },
      { t: T0 + 120_000, lat: 24.01, lng: 121, distM: 1000 },
    ];
    const out = attachAndThinTrack(sparse, [{ t: T0, powerW: 220, powerEstimated: false }], { minStepMs: 10_000, shareMetrics: true });
    expect(out[0]!.powerW).toBe(220);
    expect(out[1]!.powerW).toBeNull();
  });
});

describe('projectFeatureOntoRoute / RouteSideIndex：sideM 左右正負', () => {
  const mLng = 111_320 * Math.cos((24 * Math.PI) / 180);

  it('往北行進：東側為正、西側為負；往南相反', () => {
    const north = [
      { lat: 24.0, lng: 121.0, distM: 0 },
      { lat: 24.01, lng: 121.0, distM: 1113.2 },
    ];
    const eastPt = { lat: 24.005, lng: 121.0 + 80 / mLng };
    const westPt = { lat: 24.005, lng: 121.0 - 60 / mLng };
    const hE = projectFeatureOntoRoute(north, eastPt)!;
    const hW = projectFeatureOntoRoute(north, westPt)!;
    expect(hE.sideM).toBeGreaterThan(75);
    expect(hE.sideM).toBeLessThan(85);
    expect(hW.sideM).toBeLessThan(-55);
    expect(hW.sideM).toBeGreaterThan(-65);

    // 反方向往南：東側變左側（負）、西側變右側（正）
    const south = [
      { lat: 24.01, lng: 121.0, distM: 0 },
      { lat: 24.0, lng: 121.0, distM: 1113.2 },
    ];
    expect(projectFeatureOntoRoute(south, eastPt)!.sideM).toBeLessThan(-75);
    expect(projectFeatureOntoRoute(south, westPt)!.sideM).toBeGreaterThan(55);
  });

  it('往東行進：南側為正、北側為負；RouteSideIndex 與線性結果一致', () => {
    const east = [
      { lat: 24.0, lng: 121.0, distM: 0 },
      { lat: 24.0, lng: 121.02, distM: 2034 },
    ];
    const southPt = { lat: 24.0 - 50 / 111_320, lng: 121.01 };
    const northPt = { lat: 24.0 + 40 / 111_320, lng: 121.01 };
    const idx = new RouteSideIndex(east);
    expect(idx.locate(southPt, 250)!.sideM).toBeGreaterThan(45);
    expect(idx.locate(northPt, 250)!.sideM).toBeLessThan(-35);
    expect(idx.locate({ lat: 24.01, lng: 121.01 }, 250)).toBeNull();
  });
});

describe('selectSceneFeatures：數量上限與沿線分布', () => {
  const mk = (overrides: Partial<FeatureCandidate> & { distM: number }): FeatureCandidate => ({
    kind: 'house',
    lat: 24,
    lng: 121,
    sideM: 30,
    name: null,
    heightM: 8,
    eleM: null,
    assetId: null,
    ...overrides,
  });

  it('總數不超過 RECAP_FEATURE_MAX_COUNT，專屬 assetId 必留，市區不擠掉後段物件', () => {
    const cands: FeatureCandidate[] = [];
    // 前 2 km 市區塞 600 棟 house（相距夠遠避免去重）
    for (let i = 0; i < 600; i++) {
      cands.push(mk({ distM: (i * 3) % 2000, sideM: (i % 2 === 0 ? 1 : -1) * (20 + (i % 5) * 40) }));
    }
    // 後段 2–20 km 每公里放 3 個物件（共 54 個）
    for (let km = 2; km < 20; km++) {
      cands.push(mk({ kind: 'convenience_store', distM: km * 1000 + 100, sideM: 20, name: `超商${km}` }));
      cands.push(mk({ kind: 'temple', distM: km * 1000 + 400, sideM: -30, name: `廟${km}` }));
      cands.push(mk({ kind: 'house', distM: km * 1000 + 700, sideM: 40 }));
    }
    // 專屬素材地標
    cands.push(mk({ kind: 'landmark', distM: 18_000, sideM: 10, name: '武嶺', assetId: 'wuling-monument' }));

    const picked = selectSceneFeatures(cands, 20_000, RECAP_FEATURE_MAX_COUNT);
    expect(picked.length).toBeLessThanOrEqual(RECAP_FEATURE_MAX_COUNT);
    expect(picked.some((f) => f.assetId === 'wuling-monument')).toBe(true);
    // 後段 2–20 km 的 54 個物件不該被前段市區擠掉
    const rural = picked.filter((f) => f.distM >= 2000);
    expect(rural.length).toBeGreaterThanOrEqual(50);
    // 依里程遞增排序
    for (let i = 1; i < picked.length; i++) expect(picked[i]!.distM).toBeGreaterThanOrEqual(picked[i - 1]!.distM);
  });

  it('大量山峰不會把近景店家全部擠掉', () => {
    const cands: FeatureCandidate[] = [];
    for (let i = 0; i < 300; i++) {
      cands.push(mk({ kind: 'peak', distM: (i / 300) * 50_000, sideM: 4000, name: `山${i}`, eleM: 2500 + i }));
    }
    for (let i = 0; i < 60; i++) {
      cands.push(mk({ kind: 'convenience_store', distM: i * 800, sideM: 15, name: `超商${i}` }));
    }
    const picked = selectSceneFeatures(cands, 50_000, 100);
    expect(picked).toHaveLength(100);
    expect(picked.filter((f) => f.kind === 'convenience_store').length).toBe(60);
    expect(picked.filter((f) => f.kind === 'peak').length).toBeLessThanOrEqual(40);
  });

  it('支援沿海新物件（wind_turbine、aquaculture、salt_pile），受上限約束且保留專屬鹽山地標', () => {
    const cands: FeatureCandidate[] = [
      mk({ kind: 'salt_pile', distM: 5000, sideM: -1500, name: '七股鹽山', heightM: 20, assetId: 'qigu-salt-mountain' }),
      mk({ kind: 'wind_turbine', distM: 2000, sideM: -600, name: null, heightM: 70 }),
      mk({ kind: 'aquaculture', distM: 3200, sideM: 120, name: null, heightM: null, areaM2: 4500 }),
    ];
    const picked = selectSceneFeatures(cands, 10_000, RECAP_FEATURE_MAX_COUNT);
    expect(picked.map((f) => f.kind)).toEqual(['wind_turbine', 'aquaculture', 'salt_pile']);
    expect(picked[2]!.assetId).toBe('qigu-salt-mountain');
  });
});

describe('selectStreetFurniture：去重與沿線平均分配', () => {
  it('極近重複點（< 8 m）去重，超過上限時依里程分桶平均保留', () => {
    const dup: RecapStreetFurniture[] = [
      { kind: 'traffic_signal', lat: 25.05, lng: 121.51, distM: 100, sideM: 3 },
      { kind: 'traffic_signal', lat: 25.05003, lng: 121.51, distM: 103, sideM: 4 },
      { kind: 'street_lamp', lat: 25.05003, lng: 121.51, distM: 103, sideM: 4 },
    ];
    const res = selectStreetFurniture(dup, 1000, RECAP_STREET_FURNITURE_MAX_COUNT);
    expect(res).toHaveLength(2);
    expect(res.map((x) => x.kind)).toEqual(['traffic_signal', 'street_lamp']);

    const many: RecapStreetFurniture[] = Array.from({ length: 120 }, (_, i) => ({
      kind: 'traffic_signal' as const,
      lat: 25 + i * 0.001,
      lng: 121.5,
      distM: i * 100,
      sideM: 2,
    }));
    const capped = selectStreetFurniture(many, 12_000, 30);
    expect(capped).toHaveLength(30);
    expect(capped[0]!.distM).toBe(0);
    expect(capped.at(-1)!.distM).toBeGreaterThanOrEqual(8000);
  });
});

describe('classifyRouteZones：地區分段', () => {
  const flatStep = (n: number, stepM: number, spec: (d: number) => { eleM: number; gradePct: number }): RoutePoint[] =>
    Array.from({ length: n + 1 }, (_, i) => {
      const d = i * stepM;
      const { eleM, gradePct } = spec(d);
      return { lat: 24 + d / 111_320, lng: 120.5, eleM, distM: d, gradePct };
    });

  it('涵蓋整條路線、不重疊、沒有短於 1 km 的碎段，並正確區分市區／平原／山區／海岸', () => {
    // 0–3 km 市區（海拔 20 m，建物密集）、3–6 km 平原（海拔 30 m，無建物）、6–10 km 海岸（靠海岸線）、10–16 km 山區（海拔 500→1200 m，6% 坡）
    const pts = flatStep(160, 100, (d) => {
      if (d < 10_000) return { eleM: 25, gradePct: 0.3 };
      return { eleM: 500 + ((d - 10_000) / 6000) * 700, gradePct: 6 };
    });
    const features: { distM: number; kind: 'house' | 'convenience_store' }[] = [];
    // 0–3 km 每 50 m 放一棟房（密度 20/km ≥ 15）
    for (let d = 0; d < 3000; d += 50) features.push({ distM: d, kind: 'house' });
    // 在 4.5 km 放一小撮 200 m 密集建物（不應產生 < 1 km 碎段）
    for (let d = 4400; d <= 4600; d += 25) features.push({ distM: d, kind: 'house' });
    // 海岸線放在 6–10 km 旁邊約 300 m 處
    const coast = [
      [
        { lat: 24 + 6000 / 111_320, lng: 120.5 - 0.003 },
        { lat: 24 + 10_000 / 111_320, lng: 120.5 - 0.003 },
      ],
    ];

    const zones = classifyRouteZones(pts, features, coast);
    expect(zones.length).toBeGreaterThanOrEqual(4);
    expect(zones[0]!.fromDistM).toBe(0);
    expect(zones.at(-1)!.toDistM).toBe(16_000);
    for (let i = 0; i < zones.length; i++) {
      expect(zones[i]!.toDistM - zones[i]!.fromDistM).toBeGreaterThanOrEqual(1000);
      if (i > 0) expect(zones[i]!.fromDistM).toBe(zones[i - 1]!.toDistM);
    }
    expect(zones.map((z) => z.zone)).toEqual(['urban', 'plain', 'coast', 'mountain']);
  });

  it('埔里情境：450 m 平路且建物密集歸 urban，開始爬坡進山歸 mountain', () => {
    const pts = flatStep(100, 100, (d) =>
      d < 3000 ? { eleM: 450, gradePct: 0.5 } : { eleM: 450 + (d - 3000) * 0.06, gradePct: 6 },
    );
    const features = Array.from({ length: 60 }, (_, i) => ({ distM: i * 50, kind: 'house' as const }));
    const zones = classifyRouteZones(pts, features, []);
    expect(zones[0]!.zone).toBe('urban');
    expect(zones.at(-1)!.zone).toBe('mountain');
  });
});

describe('matchLinearLandmark：華南路（藍色公路）觸發與不觸發', () => {
  const mLng = 111_320 * Math.cos((24.156 * Math.PI) / 180);
  // 假設華南路為東西向 1500 m（從 x=1000 到 x=2500）
  const huanan = [
    [
      { lat: 24.156, lng: 120.55 + 1000 / mLng },
      { lat: 24.156, lng: 120.55 + 2500 / mLng },
    ],
  ];
  const eastRoute = (fromX: number, toX: number, lat = 24.156) => {
    const pts = [];
    for (let x = fromX; x <= toX; x += 50) {
      pts.push({ lat, lng: 120.55 + x / mLng, distM: x - fromX });
    }
    return pts;
  };

  it('沿華南路行駛 ≥ 500 m：觸發並回傳進入該段的里程', () => {
    // 路線從 x=0 到 x=3000，在 distM=1000 處進入華南路，共走 1500 m
    const hit = matchLinearLandmark(eastRoute(0, 3000, 24.15605), huanan);
    expect(hit).not.toBeNull();
    expect(hit!.distM).toBeGreaterThanOrEqual(950);
    expect(hit!.distM).toBeLessThanOrEqual(1050);
  });

  it('只沿華南路走 300 m（< 500 m）：不觸發', () => {
    const hit = matchLinearLandmark(eastRoute(800, 1300), huanan);
    expect(hit).toBeNull();
  });

  it('垂直穿越華南路（非沿路行駛）：不觸發', () => {
    const cross = Array.from({ length: 41 }, (_, i) => ({
      lat: 24.146 + (i * 50) / 111_320,
      lng: 120.55 + 1750 / mLng,
      distM: i * 50,
    }));
    expect(matchLinearLandmark(cross, huanan)).toBeNull();
  });

  it('平行道路偏離 100 m：不觸發', () => {
    expect(matchLinearLandmark(eastRoute(0, 3000, 24.156 + 100 / 111_320), huanan)).toBeNull();
  });
});

describe('detectRouteTunnels：隧道區間偵測、合併、太短丟掉、平行道路不誤判', () => {
  const lat0 = 25.08;
  const mLng = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const eastRoute = (fromX: number, toX: number, lat = lat0, step = 25) => {
    const pts = [];
    for (let x = fromX; x <= toX; x += step) {
      pts.push({ lat, lng: 121.9 + x / mLng, distM: x - fromX });
    }
    return pts;
  };
  const seg = (x0: number, x1: number, lat = lat0) => [
    { lat, lng: 121.9 + x0 / mLng },
    { lat, lng: 121.9 + x1 / mLng },
  ];

  it('偵測沿線隧道與無名隧道，依里程排序、不重疊', () => {
    const route = eastRoute(0, 3000);
    const tunnels = detectRouteTunnels(route, [
      { name: null, points: seg(1800, 2000) },
      { name: '龍洞隧道', points: seg(400, 650) },
    ]);
    expect(tunnels).toHaveLength(2);
    expect(tunnels[0]!.name).toBe('龍洞隧道');
    expect(tunnels[0]!.fromDistM).toBeGreaterThanOrEqual(395);
    expect(tunnels[0]!.fromDistM).toBeLessThanOrEqual(405);
    expect(tunnels[0]!.toDistM).toBeGreaterThanOrEqual(645);
    expect(tunnels[0]!.toDistM).toBeLessThanOrEqual(655);
    expect(tunnels[1]!.name).toBeNull();
    expect(tunnels[1]!.fromDistM).toBeGreaterThanOrEqual(1795);
    expect(tunnels[1]!.toDistM).toBeLessThanOrEqual(2005);
    expect(tunnels[1]!.fromDistM).toBeGreaterThanOrEqual(tunnels[0]!.toDistM);
  });

  it('合併相鄰區間（被拆成兩段 OSM way 或短間隙 ≤ 30 m），且保留已命名段落名稱', () => {
    const route = eastRoute(0, 2000);
    // 單獨各 40 m 與 45 m 原本都小於 60 m，相距 15 m 合併後變成 ~100 m 應保留
    const tunnels = detectRouteTunnels(route, [
      { name: '鼻頭隧道', points: seg(500, 540) },
      { name: null, points: seg(555, 600) },
    ]);
    expect(tunnels).toHaveLength(1);
    expect(tunnels[0]!.name).toBe('鼻頭隧道');
    expect(tunnels[0]!.fromDistM).toBeGreaterThanOrEqual(495);
    expect(tunnels[0]!.toDistM).toBeLessThanOrEqual(605);
  });

  it('不同名稱的相鄰隧道不合併也不重疊', () => {
    const route = eastRoute(0, 2000);
    const tunnels = detectRouteTunnels(route, [
      { name: '甲隧道', points: seg(500, 620) },
      { name: '乙隧道', points: seg(620, 740) },
    ]);
    expect(tunnels).toHaveLength(2);
    expect(tunnels[0]!.name).toBe('甲隧道');
    expect(tunnels[1]!.name).toBe('乙隧道');
    expect(tunnels[0]!.toDistM).toBeLessThanOrEqual(tunnels[1]!.fromDistM);
  });

  it('長度小於 RECAP_TUNNEL_MIN_LENGTH_M (60 m) 的隧道丟掉；≥ 60 m 保留', () => {
    const route = eastRoute(0, 1500);
    const tunnels = detectRouteTunnels(route, [
      { name: '短涵洞', points: seg(300, 345) },
      { name: '剛好夠長', points: seg(800, 865) },
    ]);
    expect(tunnels).toHaveLength(1);
    expect(tunnels[0]!.name).toBe('剛好夠長');
  });

  it('平行道路的隧道（偏離 22 m）與斜穿／垂直地下道不誤判', () => {
    const route = eastRoute(0, 2000);
    const parallelLat = lat0 + 22 / 111_320;
    const tunnels = detectRouteTunnels(route, [
      { name: '平行高架隧道', points: seg(300, 900, parallelLat) },
      // 45 度斜穿（超過方向夾角門檻）
      {
        name: '斜交地下道',
        points: [
          { lat: lat0 - 150 / 111_320, lng: 121.9 + 1150 / mLng },
          { lat: lat0 + 150 / 111_320, lng: 121.9 + 1450 / mLng },
        ],
      },
    ]);
    expect(tunnels).toEqual([]);
  });

  it('折返路線正反兩趟都經過同一條隧道時，產出兩段不重疊區間', () => {
    const outPts = eastRoute(0, 1000, lat0, 50);
    const backPts = [];
    for (let i = 1; i < outPts.length; i++) {
      const src = outPts[outPts.length - 1 - i]!;
      backPts.push({ lat: src.lat, lng: src.lng, distM: 1000 + i * 50 });
    }
    const roundTrip = [...outPts, ...backPts];
    const tunnels = detectRouteTunnels(roundTrip, [{ name: '往返隧道', points: seg(300, 500) }]);
    expect(tunnels).toHaveLength(2);
    expect(tunnels[0]!.toDistM).toBeLessThanOrEqual(tunnels[1]!.fromDistM);
    expect(tunnels[0]!.fromDistM).toBeGreaterThanOrEqual(295);
    expect(tunnels[1]!.toDistM).toBeLessThanOrEqual(1705);
  });

  it('彎道多節點隧道外側微幅偏離（12 m）不中斷，且洞口前後不被拉長', () => {
    // 隧道在 x=400..550 往東微偏南、550..700 轉回正東（折角約 20°）
    const bendLat = lat0 - 50 / 111_320;
    const curvedWay = {
      name: '彎道隧道',
      points: [
        { lat: lat0, lng: 121.9 + 400 / mLng },
        { lat: bendLat, lng: 121.9 + 550 / mLng },
        { lat: bendLat, lng: 121.9 + 700 / mLng },
      ],
    };
    // 路線貼著外側（折點南側 12 m）走過
    const routePts = [
      { lat: lat0 - 12 / 111_320, lng: 121.9, distM: 0 },
      { lat: lat0 - 12 / 111_320, lng: 121.9 + 400 / mLng, distM: 400 },
      { lat: bendLat - 12 / 111_320, lng: 121.9 + 550 / mLng, distM: 558 },
      { lat: bendLat - 12 / 111_320, lng: 121.9 + 700 / mLng, distM: 708 },
      { lat: bendLat - 12 / 111_320, lng: 121.9 + 1000 / mLng, distM: 1008 },
    ];
    const tunnels = detectRouteTunnels(routePts, [curvedWay]);
    expect(tunnels).toHaveLength(1);
    expect(tunnels[0]!.name).toBe('彎道隧道');
    expect(tunnels[0]!.fromDistM).toBeGreaterThanOrEqual(395);
    expect(tunnels[0]!.fromDistM).toBeLessThanOrEqual(410);
    expect(tunnels[0]!.toDistM).toBeGreaterThanOrEqual(700);
    expect(tunnels[0]!.toDistM).toBeLessThanOrEqual(715);
  });
});
