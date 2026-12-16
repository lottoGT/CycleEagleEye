import { describe, expect, it } from 'vitest';
import { API, type RouteArea, type RoutePoint, type RouteRoadSegment } from '@cgel/shared';
import { requestFor } from './api.js';
import { ROAD_LABEL_MAX_RETRIES, shouldRetryRoadLabels } from './useMapData.js';
import {
  CESIUM_DETAIL_MAX_DISTANCE_M,
  CESIUM_DISTANCE_M,
  LEAFLET_DETAIL_MIN_ZOOM,
  LEAFLET_MIN_ZOOM,
  MIN_AREA_SEGMENT_M,
  MIN_ROAD_SEGMENT_M,
  ROAD_REPEAT_EVERY_M,
  buildRoadLabels,
  formatRoadLabelText,
  isLabelVisibleAtDistance,
  isLabelVisibleAtZoom,
  roadLabelParts,
  roadTextRotationDeg,
  sampleSegmentDistances,
  spacedAreaName,
} from './roadLabels.js';

/** 建立往正東延伸的直線測試路線（1 度經度在赤道約 111,320 m） */
function makeEastRoute(totalDistM: number, stepM = 500): RoutePoint[] {
  const mPerDeg = 111_320;
  const pts: RoutePoint[] = [];
  for (let d = 0; d <= totalDistM; d += stepM) {
    pts.push({ lat: 0, lng: d / mPerDeg, eleM: 100, distM: d, gradePct: 0 });
  }
  if (pts.at(-1)!.distM < totalDistM) {
    pts.push({ lat: 0, lng: totalDistM / mPerDeg, eleM: 100, distM: totalDistM, gradePct: 0 });
  }
  return pts;
}

describe('map-data api & partial retry for roadLabels', () => {
  it('builds route, event (spectator & rider), and draft requests for roadLabels', () => {
    const rRoute = requestFor({ kind: 'route', routeId: 'r-1' }, 'roadLabels');
    expect(rRoute.path).toBe(API.routeRoadLabels('r-1'));
    expect(rRoute.init.credentials).toBe('same-origin');

    const rSpec = requestFor(
      { kind: 'event', eventId: 'ev-1', cred: { kind: 'spectator', token: 'tok123' } },
      'roadLabels',
    );
    expect(rSpec.path).toBe(`${API.eventRoadLabels('ev-1')}?t=tok123`);
    expect(rSpec.init.credentials).toBe('omit');

    const rRider = requestFor(
      { kind: 'event', eventId: 'ev-1', cred: { kind: 'rider', token: 'rtok' } },
      'roadLabels',
    );
    expect(rRider.path).toBe(API.eventRoadLabels('ev-1'));
    expect(rRider.init.headers).toEqual({ authorization: 'Bearer rtok' });

    const rDraft = requestFor(
      {
        kind: 'draft',
        points: [
          { lat: 24, lng: 120.9 },
          { lat: 24.1, lng: 121.0 },
        ],
      },
      'roadLabels',
    );
    expect(rDraft.path).toBe(API.draftRoadLabels);
    expect(rDraft.init.method).toBe('POST');
  });

  it('retries roadLabels only when overpass state is partial and below max retry cap', () => {
    expect(shouldRetryRoadLabels([{ source: 'overpass', state: 'partial' }], 0)).toBe(true);
    expect(shouldRetryRoadLabels([{ source: 'overpass', state: 'partial' }], ROAD_LABEL_MAX_RETRIES - 1)).toBe(true);
    expect(shouldRetryRoadLabels([{ source: 'overpass', state: 'partial' }], ROAD_LABEL_MAX_RETRIES)).toBe(false);
    expect(shouldRetryRoadLabels([{ source: 'overpass', state: 'ok' }], 0)).toBe(false);
    expect(shouldRetryRoadLabels([{ source: 'overpass', state: 'error' }], 0)).toBe(false);
  });
});

describe('formatRoadLabelText & roadLabelParts（文字組合）', () => {
  it('shows ref at compact zoom and "ref name" at full zoom for national/provincial/county', () => {
    const prov: RouteRoadSegment = {
      startDistM: 0,
      endDistM: 5000,
      roadClass: 'provincial',
      ref: '台14線',
      name: '中山路一段',
    };
    expect(formatRoadLabelText(prov, 'compact')).toBe('台14線');
    expect(formatRoadLabelText(prov, 'full')).toBe('台14線 中山路一段');
    expect(roadLabelParts(prov)).toEqual({ shield: '台14線', streetName: '中山路一段' });

    const natOnlyRef: RouteRoadSegment = {
      startDistM: 0,
      endDistM: 5000,
      roadClass: 'national',
      ref: '國道3號',
      name: null,
    };
    expect(formatRoadLabelText(natOnlyRef, 'compact')).toBe('國道3號');
    expect(formatRoadLabelText(natOnlyRef, 'full')).toBe('國道3號');
    expect(roadLabelParts(natOnlyRef)).toEqual({ shield: '國道3號', streetName: null });

    const countySameName: RouteRoadSegment = {
      startDistM: 0,
      endDistM: 3000,
      roadClass: 'county',
      ref: '縣道139',
      name: '縣道139',
    };
    expect(formatRoadLabelText(countySameName, 'full')).toBe('縣道139');
    expect(roadLabelParts(countySameName)).toEqual({ shield: '縣道139', streetName: null });
  });

  it('handles local roads including township codes (如 投83、中24) and never shows at compact zoom', () => {
    const street: RouteRoadSegment = {
      startDistM: 0,
      endDistM: 1000,
      roadClass: 'local',
      ref: null,
      name: '中山路二段',
    };
    expect(formatRoadLabelText(street, 'compact')).toBeNull();
    expect(formatRoadLabelText(street, 'full')).toBe('中山路二段');
    expect(roadLabelParts(street)).toEqual({ shield: null, streetName: '中山路二段' });

    const townshipOnlyRef: RouteRoadSegment = {
      startDistM: 0,
      endDistM: 2000,
      roadClass: 'local',
      ref: '投83',
      name: null,
    };
    expect(formatRoadLabelText(townshipOnlyRef, 'compact')).toBeNull();
    expect(formatRoadLabelText(townshipOnlyRef, 'full')).toBe('投83');

    const townshipBoth: RouteRoadSegment = {
      startDistM: 0,
      endDistM: 2000,
      roadClass: 'local',
      ref: '中24',
      name: '大安港路',
    };
    expect(formatRoadLabelText(townshipBoth, 'full')).toBe('中24 大安港路');
  });

  it('returns null when both ref and name are missing or blank, and formats area names', () => {
    expect(formatRoadLabelText({ roadClass: 'local', ref: '  ', name: null }, 'full')).toBeNull();
    expect(spacedAreaName('大安區')).toBe('大\u2003安\u2003區');
    expect(spacedAreaName('埔里鎮')).toBe('埔\u2003里\u2003鎮');
  });
});

describe('等級與縮放門檻（Leaflet zoom & Cesium 相機距離）', () => {
  it('orders Leaflet zoom thresholds: national/provincial/area <= county < local', () => {
    expect(LEAFLET_MIN_ZOOM.national).toBeLessThan(LEAFLET_MIN_ZOOM.county);
    expect(LEAFLET_MIN_ZOOM.provincial).toBeLessThan(LEAFLET_MIN_ZOOM.county);
    expect(LEAFLET_MIN_ZOOM.area).toBeLessThan(LEAFLET_MIN_ZOOM.county);
    expect(LEAFLET_MIN_ZOOM.county).toBeLessThan(LEAFLET_MIN_ZOOM.local);
    expect(LEAFLET_DETAIL_MIN_ZOOM).toBe(LEAFLET_MIN_ZOOM.local);

    // 縮到最小（zoom 9）：只有國道、省道、鄉鎮市區
    expect(isLabelVisibleAtZoom('national', 9)).toBe(true);
    expect(isLabelVisibleAtZoom('provincial', 9)).toBe(true);
    expect(isLabelVisibleAtZoom('area', 9)).toBe(true);
    expect(isLabelVisibleAtZoom('county', 9)).toBe(false);
    expect(isLabelVisibleAtZoom('local', 9)).toBe(false);

    // 中間縮放（zoom 12）：多了縣道，local 仍隱藏
    expect(isLabelVisibleAtZoom('county', 12)).toBe(true);
    expect(isLabelVisibleAtZoom('local', 12)).toBe(false);

    // 放大（zoom 14）：全部道路等級可見
    expect(isLabelVisibleAtZoom('local', 14)).toBe(true);
  });

  it('orders Cesium camera distance thresholds: national/provincial/area > county > local', () => {
    expect(CESIUM_DISTANCE_M.national.far).toBeGreaterThan(CESIUM_DISTANCE_M.county.far);
    expect(CESIUM_DISTANCE_M.provincial.far).toBeGreaterThan(CESIUM_DISTANCE_M.county.far);
    expect(CESIUM_DISTANCE_M.area.far).toBeGreaterThan(CESIUM_DISTANCE_M.county.far);
    expect(CESIUM_DISTANCE_M.county.far).toBeGreaterThan(CESIUM_DISTANCE_M.local.far);
    expect(CESIUM_DETAIL_MAX_DISTANCE_M).toBe(CESIUM_DISTANCE_M.local.far);

    // 3D 縮到最小（60 km）：只有國道、省道與鄉鎮市區
    expect(isLabelVisibleAtDistance('national', 60_000)).toBe(true);
    expect(isLabelVisibleAtDistance('provincial', 60_000)).toBe(true);
    expect(isLabelVisibleAtDistance('area', 60_000)).toBe(true);
    expect(isLabelVisibleAtDistance('county', 60_000)).toBe(false);
    expect(isLabelVisibleAtDistance('local', 60_000)).toBe(false);

    // 3D 中間縮放（12 km）：多了縣道，local 仍隱藏
    expect(isLabelVisibleAtDistance('county', 12_000)).toBe(true);
    expect(isLabelVisibleAtDistance('local', 12_000)).toBe(false);

    // 3D 放大（1.5 km）：看得到 local 路名
    expect(isLabelVisibleAtDistance('local', 1_500)).toBe(true);
  });
});

describe('roadTextRotationDeg（2D 旋轉角度不倒字）', () => {
  it('aligns with road bearing and stays strictly within [-90, 90] so text is never upside down', () => {
    // 東西向皆為水平 0°
    expect(roadTextRotationDeg(90)).toBe(0);
    expect(roadTextRotationDeg(270)).toBe(0);

    // 東南 135° 與西北 315° 同軸，皆為 +45°
    expect(roadTextRotationDeg(135)).toBe(45);
    expect(roadTextRotationDeg(315)).toBe(45);

    // 東北 45° 與西南 225° 同軸，皆為 -45°
    expect(roadTextRotationDeg(45)).toBe(-45);
    expect(roadTextRotationDeg(225)).toBe(-45);

    // 南北向落在 ±90° 邊界內
    expect(Math.abs(roadTextRotationDeg(0))).toBe(90);
    expect(Math.abs(roadTextRotationDeg(180))).toBe(90);

    // 任意角度（含負值與超過 360°）皆在 [-90, 90]
    for (let b = -360; b <= 720; b += 7) {
      const rot = roadTextRotationDeg(b);
      expect(rot).toBeGreaterThanOrEqual(-90);
      expect(rot).toBeLessThanOrEqual(90);
    }
    expect(roadTextRotationDeg(Number.NaN)).toBe(0);
  });
});

describe('標籤位置內插、重複間距、讓位規則與無資料處理', () => {
  it('skips segments shorter than class minimum and repeats long segments at class-specific intervals', () => {
    expect(sampleSegmentDistances(0, MIN_ROAD_SEGMENT_M.local - 10, MIN_ROAD_SEGMENT_M.local, ROAD_REPEAT_EVERY_M.local)).toEqual([]);

    // 單一中點
    expect(sampleSegmentDistances(1000, 2000, 180, 1800)).toEqual([1500]);

    // 省道 22.5 km（7.5 km × 3）→ 3 個等距點
    const provDists = sampleSegmentDistances(0, 22_500, MIN_ROAD_SEGMENT_M.provincial, ROAD_REPEAT_EVERY_M.provincial);
    expect(provDists).toHaveLength(3);
    expect(provDists[0]).toBeCloseTo(3_750, 5);
    expect(provDists[1]).toBeCloseTo(11_250, 5);
    expect(provDists[2]).toBeCloseTo(18_750, 5);
  });

  it('interpolates coordinates & bearings along the route and places areas at segment midpoints', () => {
    const route = makeEastRoute(20_000);
    const roads: RouteRoadSegment[] = [
      { startDistM: 0, endDistM: 6_000, roadClass: 'provincial', ref: '台14線', name: '中山路' },
      // 6,000–9,000 為無名缺口，不應產生任何標籤
      { startDistM: 9_000, endDistM: 9_100, roadClass: 'local', ref: null, name: '極短巷' }, // 太短略過
      { startDistM: 10_000, endDistM: 12_000, roadClass: 'local', ref: null, name: '仁和路' },
    ];
    const areas: RouteArea[] = [
      { startDistM: 0, endDistM: 8_000, name: '埔里鎮', county: '南投縣' },
      { startDistM: 8_000, endDistM: 8_200, name: '擦邊里', county: '南投縣' }, // < MIN_AREA_SEGMENT_M 略過
      { startDistM: 8_200, endDistM: 20_000, name: '仁愛鄉', county: '南投縣' },
    ];

    const res = buildRoadLabels(route, { roads, areas });
    expect(res.roads.map((r) => [r.fullText, Math.round(r.distM), r.rotationDeg])).toEqual([
      ['台14線 中山路', 3000, 0],
      ['仁和路', 11000, 0],
    ]);
    // 6,000–9,000 缺口沒有任何標籤
    expect(res.roads.some((r) => r.distM >= 6000 && r.distM <= 9000)).toBe(false);

    expect(res.areas.map((a) => [a.name, Math.round(a.distM)])).toEqual([
      ['埔里鎮', 4000],
      ['仁愛鄉', 14100],
    ]);
    expect(MIN_AREA_SEGMENT_M).toBeGreaterThan(200);
  });

  it('enforces priority yielding: lower-class labels yield near higher-class labels (along route and across hairpins)', () => {
    const route = makeEastRoute(10_000);
    const roads: RouteRoadSegment[] = [
      // 省道中點在 2,000 m
      { startDistM: 1_500, endDistM: 2_500, roadClass: 'provincial', ref: '台3線', name: '中正路' },
      // 緊鄰省道的 local 段（中點 2,200 m，距省道標籤僅 200 m < 450 m）→ 應讓位
      { startDistM: 2_050, endDistM: 2_350, roadClass: 'local', ref: null, name: '重疊小路' },
      // 縣道中點在 2,600 m（距省道標籤 600 m < 1,200 m）→ 應讓位
      { startDistM: 2_350, endDistM: 2_850, roadClass: 'county', ref: '縣道139', name: null },
      // 遠離省道的縣道（中點 6,000 m）與 local（中點 8,500 m）→ 保留
      { startDistM: 5_000, endDistM: 7_000, roadClass: 'county', ref: '縣道131', name: '魚池街' },
      { startDistM: 8_000, endDistM: 9_000, roadClass: 'local', ref: null, name: '西安路一段' },
    ];
    const res = buildRoadLabels(route, { roads, areas: [] });
    expect(res.roads.map((r) => r.fullText)).toEqual(['台3線 中正路', '縣道131 魚池街', '西安路一段']);

    // 髮夾彎折返測試：里程差 6 km，但折返後地理座標幾乎重疊 → 低等級也必須讓位
    const outAndBack: RoutePoint[] = [
      { lat: 24.0, lng: 120.9, eleM: 0, distM: 0, gradePct: 0 },
      { lat: 24.0, lng: 120.93, eleM: 0, distM: 3300, gradePct: 0 },
      { lat: 24.0002, lng: 120.9, eleM: 0, distM: 6600, gradePct: 0 },
    ];
    const foldRes = buildRoadLabels(outAndBack, {
      roads: [
        { startDistM: 0, endDistM: 1200, roadClass: 'national', ref: '國道3號', name: null },
        { startDistM: 5400, endDistM: 6600, roadClass: 'local', ref: null, name: '橋下側車道' },
      ],
      areas: [],
    });
    expect(foldRes.roads.map((r) => r.fullText)).toEqual(['國道3號']);
  });

  it('keeps total labels well below 300 on a dense 100 km mixed route', () => {
    const route = makeEastRoute(100_000, 500);
    const roads: RouteRoadSegment[] = [];
    // 模擬密集的 100 km 混合路線（每 500 m 切一段）
    for (let d = 0; d < 100_000; d += 500) {
      const idx = d / 500;
      const roadClass = idx % 20 === 0 ? 'national' : idx % 7 === 0 ? 'provincial' : idx % 4 === 0 ? 'county' : 'local';
      roads.push({
        startDistM: d,
        endDistM: d + 500,
        roadClass,
        ref: roadClass === 'national' ? '國道3號' : roadClass === 'provincial' ? '台3線' : roadClass === 'county' ? '縣道139' : null,
        name: `測試路${idx}段`,
      });
    }
    const areas: RouteArea[] = Array.from({ length: 12 }, (_, i) => ({
      startDistM: i * 8_300,
      endDistM: (i + 1) * 8_300,
      name: `鄉鎮${i}`,
      county: '測試縣',
    }));
    const res = buildRoadLabels(route, { roads, areas });
    const total = res.roads.length + res.areas.length;
    expect(total).toBeGreaterThan(20);
    expect(total).toBeLessThan(300);
  });

  it('places no labels when data is missing, empty, or route has fewer than 2 points', () => {
    const route = makeEastRoute(5000);
    expect(buildRoadLabels(route, null)).toEqual({ roads: [], areas: [] });
    expect(buildRoadLabels(route, undefined)).toEqual({ roads: [], areas: [] });
    expect(buildRoadLabels(route, { roads: [], areas: [] })).toEqual({ roads: [], areas: [] });
    expect(
      buildRoadLabels([route[0]!], {
        roads: [{ startDistM: 0, endDistM: 5000, roadClass: 'provincial', ref: '台14線', name: null }],
        areas: [{ startDistM: 0, endDistM: 5000, name: '埔里鎮', county: '南投縣' }],
      }),
    ).toEqual({ roads: [], areas: [] });
  });
});
