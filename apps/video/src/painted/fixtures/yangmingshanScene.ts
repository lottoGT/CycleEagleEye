/**
 * 陽明山團騎紀念片開發與測試用 Fixture（第二版，嚴格符合 @cgel/shared 的 RecapScene v1 契約 c0edf0e）。
 *
 * 【真實資料與假資料說明 — 本檔僅供開發與自動化測試使用，不代表真實活動成績】
 * - 真實來源（沿用 apps/video/src/toon/fixtures/yangmingshan.json）：
 *   1. `route`：由本機 BRouter（fastbike）規劃的陽明山爬坡 2.0 km 實測路段（海拔 547.5→728.8 m）；
 *   2. `terrain.near`（121×121，約 ±1.2 km）與 `terrain.far`（129×129，±18 km）：AWS Terrain Tiles（NASA SRTM Public Domain）；
 *   3. `terrain.mid`（129×129，±6 km）：從上述實測 `near` 與 `far` SRTM 格點重採樣（無外部下載），用來驗證中景遠山層渲染。
 * - 假資料（為驗證第二版所有規格而確定性合成）：
 *   1. `event`：虛構活動標題「陽明山晨騎團練」與日期（2026-11-22 08:00 UTC+8）；
 *   2. `riders`、`tracks`、`cuts`：6 位模擬車友軌跡，包含：
 *      - `r1`（阿明）、`r2`（小瑜）、`r6`（小吳）：具真實功率計 `powerW`（`powerEstimated: false`）；
 *      - `r3`（大凱）、`r4`（阿傑）：具估算功率 `powerW`（`powerEstimated: true`）；
 *      - `r5`（曉嵐）：`powerW: null`（驗證無功率／不分享時只顯示暱稱，不造假）；
 *      - `r6`（小吳）於活動中段 42% 處截斷（`cuts.trackEndsAt`），截斷後軌跡點已完全移除；
 *   3. `places`：沿線 2 個行政區名（士林、北投）與 4 個地標（陽明山花鐘、竹子湖路口、小油坑眺望、冷水坑鞍部）；
 *   4. `features`：陽明山周邊山峰（`七星山主峰`、`大屯山`、`小觀音山`、`紗帽山`，屬開發測試用座標與示意高程）及數個沿線物件；
 *   5. `zones`：整段路線標為山區 `mountain`（測試示意）；
 *   6. `boards`：模擬登山王榜、CP20/CP10/CP5/CP1 功率榜（含 `estimated: true`）與耐力榜；
 *   7. `weather`：示意晴天快照。
 */
import { RECAP_TERRAIN_MID_MARGIN_M, RecapScene, type RecapSceneFeature } from '@cgel/shared';
import rawToonFixture from '../../toon/fixtures/yangmingshan.json' with { type: 'json' };
import { sampleTerrainHeight } from '../../toon/routeMath.js';
import type { ToonFixture, ToonTerrainGrid } from '../../toon/types.js';
import type { RecapPersonalPhoto } from '../types.js';

const TOON_FIXTURE = rawToonFixture as unknown as ToonFixture;
const EARTH_R = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** 將局部公尺網格（相對 originEleM）轉回 RecapTerrainGrid 契約格式（經緯度邊界＋絕對公尺高程） */
function convertTerrainGridToContract(
  grid: ToonTerrainGrid,
  originLat: number,
  originLng: number,
  originEleM: number,
): {
  west: number;
  south: number;
  east: number;
  north: number;
  cols: number;
  rows: number;
  heights: number[];
} {
  const metersPerDegLat = (Math.PI / 180) * EARTH_R;
  const metersPerDegLng = metersPerDegLat * Math.cos(toRad(originLat));
  const west = round6(originLng + grid.minX / metersPerDegLng);
  const east = round6(originLng + grid.maxX / metersPerDegLng);
  const north = round6(originLat - grid.minZ / metersPerDegLat);
  const south = round6(originLat - grid.maxZ / metersPerDegLat);
  const heights = grid.heights.map((h) => round1(originEleM + h));
  return { west, south, east, north, cols: grid.cols, rows: grid.rows, heights };
}

/**
 * 由既有實測 `near` 與 `far` SRTM 網格建置 ±6 km（RECAP_TERRAIN_MID_MARGIN_M）的測試用中景地形格點，
 * 讓遠方山頭（七星山、大屯山、小觀音山）以較細解析度呈現，無外部下載。
 */
function buildMidTerrainFromNearAndFar(
  near: ToonTerrainGrid,
  far: ToonTerrainGrid,
): ToonTerrainGrid {
  const halfSpan = RECAP_TERRAIN_MID_MARGIN_M; // 6000 m
  const minX = -halfSpan;
  const maxX = halfSpan;
  const minZ = -halfSpan;
  const maxZ = halfSpan;
  const cols = 129;
  const rows = 129;
  const heights = new Array<number>(cols * rows);

  for (let r = 0; r < rows; r++) {
    const z = minZ + (r / (rows - 1)) * (maxZ - minZ);
    for (let c = 0; c < cols; c++) {
      const x = minX + (c / (cols - 1)) * (maxX - minX);
      const insideNear =
        x >= near.minX && x <= near.maxX && z >= near.minZ && z <= near.maxZ;
      const hFar = sampleTerrainHeight(far, x, z);
      if (insideNear) {
        const hNear = sampleTerrainHeight(near, x, z);
        const edgeX = Math.min(x - near.minX, near.maxX - x);
        const edgeZ = Math.min(z - near.minZ, near.maxZ - z);
        const blend = Math.max(0, Math.min(1, Math.min(edgeX, edgeZ) / 140));
        heights[r * cols + c] = hFar * (1 - blend) + hNear * blend;
      } else {
        heights[r * cols + c] = hFar;
      }
    }
  }
  return { cols, rows, minX, maxX, minZ, maxZ, heights };
}

/** 依路線累積距離做線性內插取得 lat/lng/eleM */
function interpolateRouteLatLng(
  route: ReadonlyArray<{ lat: number; lng: number; eleM: number | null; distM: number }>,
  distM: number,
): { lat: number; lng: number; eleM: number; distM: number } {
  const first = route[0]!;
  const last = route[route.length - 1]!;
  const clamped = Math.max(first.distM, Math.min(last.distM, distM));
  let lo = 0;
  let hi = route.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (route[mid]!.distM <= clamped) lo = mid;
    else hi = mid;
  }
  const a = route[lo]!;
  const b = route[hi]!;
  const span = Math.max(1e-6, b.distM - a.distM);
  const t = Math.max(0, Math.min(1, (clamped - a.distM) / span));
  return {
    lat: round6(a.lat + (b.lat - a.lat) * t),
    lng: round6(a.lng + (b.lng - a.lng) * t),
    eleM: round1((a.eleM ?? 0) + ((b.eleM ?? 0) - (a.eleM ?? 0)) * t),
    distM: round1(clamped),
  };
}

/** 建置符合 RecapScene 契約第二版的陽明山開發／測試 Fixture */
export function buildYangmingshanSceneFixture(): RecapScene {
  const { originLat, originLng, originEleM } = TOON_FIXTURE.meta;
  const metersPerDegLat = (Math.PI / 180) * EARTH_R;
  const metersPerDegLng = metersPerDegLat * Math.cos(toRad(originLat));

  const route = TOON_FIXTURE.route.map((pt) => ({
    lat: round6(originLat - pt.z / metersPerDegLat),
    lng: round6(originLng + pt.x / metersPerDegLng),
    eleM: round1(pt.eleM),
    distM: round1(pt.segmentDistM),
  }));
  const totalRouteDistM = route[route.length - 1]!.distM;

  // 活動時間：2026-11-22 08:00:00 ~ 08:18:00 UTC+8（模擬 18 分鐘爬坡段）
  const startsAt = Date.UTC(2026, 10, 22, 0, 0, 0);
  const activityDurationMs = 18 * 60_000;
  const endsAt = startsAt + activityDurationMs;

  // 6 位模擬車友（假資料）
  const riders = [
    { id: 'r1', name: '阿明', color: '#2563eb' },
    { id: 'r2', name: '小瑜', color: '#d97706' },
    { id: 'r3', name: '大凱', color: '#dc2626' },
    { id: 'r4', name: '阿傑', color: '#059669' },
    { id: 'r5', name: '曉嵐', color: '#0891b2' },
    { id: 'r6', name: '小吳', color: '#9333ea' },
  ];

  // 小吳（r6）於活動進行至 42% 處截斷，之後軌跡點完全移除
  const r6TrackEndsAt = startsAt + Math.round(activityDurationMs * 0.42);

  const cuts = [
    { riderId: 'r1', trackEndsAt: null },
    { riderId: 'r2', trackEndsAt: null },
    { riderId: 'r3', trackEndsAt: null },
    { riderId: 'r4', trackEndsAt: null },
    { riderId: 'r5', trackEndsAt: null },
    { riderId: 'r6', trackEndsAt: r6TrackEndsAt },
  ];

  // 各車手速度與功率設定（假資料：包含真實功率計、估算功率、以及 powerW=null 的車手 r5）
  const riderProfiles: ReadonlyArray<{
    id: string;
    finishRatio: number;
    startOffsetM: number;
    midLagM: number;
    trackEndsAt: number | null;
    wavePhase: number;
    basePowerW: number | null;
    powerEstimated: boolean;
  }> = [
    {
      id: 'r1',
      finishRatio: 0.94,
      startOffsetM: 28,
      midLagM: 0,
      trackEndsAt: null,
      wavePhase: 0.0,
      basePowerW: 268,
      powerEstimated: false,
    },
    {
      id: 'r2',
      finishRatio: 0.955,
      startOffsetM: 22,
      midLagM: 9,
      trackEndsAt: null,
      wavePhase: 1.1,
      basePowerW: 242,
      powerEstimated: false,
    },
    {
      id: 'r3',
      finishRatio: 0.97,
      startOffsetM: 16,
      midLagM: 18,
      trackEndsAt: null,
      wavePhase: 2.3,
      basePowerW: 254,
      powerEstimated: true,
    },
    {
      id: 'r4',
      finishRatio: 1.0,
      startOffsetM: 10,
      midLagM: 48,
      trackEndsAt: null,
      wavePhase: 0.7,
      basePowerW: 226,
      powerEstimated: true,
    },
    {
      id: 'r5',
      finishRatio: 1.0,
      startOffsetM: 4,
      midLagM: 68,
      trackEndsAt: null,
      wavePhase: 3.1,
      basePowerW: null, // 不分享功率／無功率計：標籤僅顯示暱稱
      powerEstimated: false,
    },
    {
      id: 'r6',
      finishRatio: 1.18,
      startOffsetM: 0,
      midLagM: 32,
      trackEndsAt: r6TrackEndsAt,
      wavePhase: 1.8,
      basePowerW: 204,
      powerEstimated: false,
    },
  ];

  // 每 5 秒一筆軌跡點（含功率起伏以驗證 3 秒平滑；r6 於 trackEndsAt 後無任何點）
  const stepMs = 5_000;
  const computePointPower = (
    basePowerW: number | null,
    frac: number,
    phase: number,
    tIdx: number,
  ): number | null => {
    if (basePowerW === null) return null;
    const climbEffort = Math.sin(frac * Math.PI * 3.2 + phase) * 26 + Math.cos(tIdx * 0.65 + phase) * 14;
    return Math.round(Math.max(120, basePowerW + climbEffort));
  };

  const tracks = riderProfiles.map((prof) => {
    const points: Array<{
      t: number;
      lat: number;
      lng: number;
      distM: number;
      powerW: number | null;
      powerEstimated: boolean;
    }> = [];
    const lastAllowedT = prof.trackEndsAt ?? endsAt;

    let tIdx = 0;
    for (let t = startsAt; t <= lastAllowedT; t += stepMs) {
      const frac = (t - startsAt) / (activityDurationMs * prof.finishRatio);
      const clampedFrac = Math.max(0, Math.min(1, frac));
      const wave =
        Math.sin(clampedFrac * Math.PI * 2 + prof.wavePhase) * 10 * clampedFrac * (1 - clampedFrac);
      const startSpread = prof.startOffsetM * (1 - clampedFrac);
      const midLag = prof.midLagM * Math.min(1, clampedFrac * 5) * (1 - clampedFrac * 0.85);
      const rawDist = startSpread + clampedFrac * totalRouteDistM - midLag + wave;
      const prevDist = points.length > 0 ? points[points.length - 1]!.distM : 0;
      const distM = Math.max(prevDist, Math.min(totalRouteDistM, Math.max(0, rawDist)));
      const sampled = interpolateRouteLatLng(route, distM);
      points.push({
        t,
        lat: sampled.lat,
        lng: sampled.lng,
        distM: sampled.distM,
        powerW: computePointPower(prof.basePowerW, clampedFrac, prof.wavePhase, tIdx),
        powerEstimated: prof.powerEstimated,
      });
      tIdx++;
    }

    if (prof.trackEndsAt !== null && (points.length === 0 || points[points.length - 1]!.t < prof.trackEndsAt)) {
      const t = prof.trackEndsAt;
      const frac = Math.max(0, Math.min(1, (t - startsAt) / (activityDurationMs * prof.finishRatio)));
      const prevDist = points.length > 0 ? points[points.length - 1]!.distM : 0;
      const startSpread = prof.startOffsetM * (1 - frac);
      const midLag = prof.midLagM * Math.min(1, frac * 5) * (1 - frac * 0.85);
      const rawDist = startSpread + frac * totalRouteDistM - midLag;
      const distM = Math.max(prevDist, Math.min(totalRouteDistM, Math.max(0, rawDist)));
      const sampled = interpolateRouteLatLng(route, distM);
      points.push({
        t,
        lat: sampled.lat,
        lng: sampled.lng,
        distM: sampled.distM,
        powerW: computePointPower(prof.basePowerW, frac, prof.wavePhase, tIdx),
        powerEstimated: prof.powerEstimated,
      });
    }

    return { riderId: prof.id, points };
  });

  // 沿線地名（假資料；保留鄰近衝突點驗證 min-gap 與 priority，並在 950–1250 m 留出山名視窗）
  const rawPlaces: ReadonlyArray<{ name: string; kind: 'landmark' | 'township'; distM: number; priority: number }> = [
    { name: '士林', kind: 'township', distM: 120, priority: 10 },
    { name: '陽明山花鐘', kind: 'landmark', distM: 520, priority: 22 },
    { name: '竹子湖路口', kind: 'landmark', distM: 600, priority: 35 }, // 鄰近花鐘，優先度較高應保留
    { name: '小油坑眺望', kind: 'landmark', distM: 1380, priority: 40 },
    { name: '北投', kind: 'township', distM: 1460, priority: 12 }, // 鄰近小油坑眺望，優先度較低應被過濾
    { name: '冷水坑鞍部', kind: 'landmark', distM: 1850, priority: 36 },
  ];
  const places = rawPlaces.map((p) => {
    const pos = interpolateRouteLatLng(route, p.distM);
    return {
      name: p.name,
      kind: p.kind,
      distM: p.distM,
      lat: pos.lat,
      lng: pos.lng,
      priority: p.priority,
    };
  });

  // 沿線與遠方周邊物件（假資料／開發示意：包含前方可見名峰 peak，本版不擺放建築模型，僅供時間流速、鏡頭微偏與山名）
  const features: RecapSceneFeature[] = [
    {
      kind: 'peak',
      lat: 25.1708,
      lng: 121.5535,
      distM: 1020,
      sideM: -950,
      name: '七星山主峰',
      heightM: null,
      eleM: 1120,
      assetId: null,
    },
    {
      kind: 'peak',
      lat: 25.1765,
      lng: 121.5218,
      distM: 1620,
      sideM: -4100,
      name: '大屯山',
      heightM: null,
      eleM: 1092,
      assetId: null,
    },
    {
      kind: 'peak',
      lat: 25.1889,
      lng: 121.5391,
      distM: 1750,
      sideM: -2400,
      name: '小觀音山',
      heightM: null,
      eleM: 1066,
      assetId: null,
    },
    {
      kind: 'viewpoint',
      lat: interpolateRouteLatLng(route, 1280).lat,
      lng: interpolateRouteLatLng(route, 1280).lng,
      distM: 1280,
      sideM: 18,
      name: '陽金觀景台',
      heightM: null,
      eleM: 675,
      assetId: null,
    },
    {
      kind: 'convenience_store',
      lat: interpolateRouteLatLng(route, 180).lat,
      lng: interpolateRouteLatLng(route, 180).lng,
      distM: 180,
      sideM: -14,
      name: '山腳補給站',
      heightM: 4.5,
      eleM: 575,
      assetId: null,
    },
  ];

  // 地區分類（開發示意：陽明山整段為山區）
  const zones = [{ fromDistM: 0, toDistM: totalRouteDistM, zone: 'mountain' as const }];

  // 路線最高點（供登山王榜）
  let summitPt = route[0]!;
  for (const pt of route) {
    if ((pt.eleM ?? -Infinity) > (summitPt.eleM ?? -Infinity)) {
      summitPt = pt;
    }
  }

  // 團體排行榜（假資料；r6 因截斷前未抵頂故不在登山王榜）
  const boards = {
    kom: {
      summit: {
        lat: summitPt.lat,
        lng: summitPt.lng,
        eleM: summitPt.eleM ?? 728.8,
        distM: summitPt.distM,
      },
      entries: [
        { riderId: 'r1', reachedAt: startsAt + Math.round(activityDurationMs * 0.94) },
        { riderId: 'r2', reachedAt: startsAt + Math.round(activityDurationMs * 0.955) },
        { riderId: 'r3', reachedAt: startsAt + Math.round(activityDurationMs * 0.97) },
        { riderId: 'r4', reachedAt: startsAt + Math.round(activityDurationMs * 0.992) },
        { riderId: 'r5', reachedAt: startsAt + activityDurationMs },
      ],
    },
    power: [
      {
        windowS: 1200,
        entries: [
          { riderId: 'r1', watts: 268, estimated: false },
          { riderId: 'r3', watts: 254, estimated: true },
          { riderId: 'r2', watts: 242, estimated: false },
          { riderId: 'r4', watts: 226, estimated: true },
          { riderId: 'r5', watts: 205, estimated: false },
        ],
      },
      {
        windowS: 600,
        entries: [
          { riderId: 'r1', watts: 294, estimated: false },
          { riderId: 'r2', watts: 278, estimated: false },
          { riderId: 'r3', watts: 271, estimated: true },
          { riderId: 'r4', watts: 248, estimated: true },
          { riderId: 'r5', watts: 224, estimated: false },
        ],
      },
      {
        windowS: 300,
        entries: [
          { riderId: 'r1', watts: 332, estimated: false },
          { riderId: 'r3', watts: 318, estimated: true },
          { riderId: 'r2', watts: 304, estimated: false },
          { riderId: 'r4', watts: 276, estimated: true },
          { riderId: 'r5', watts: 248, estimated: false },
        ],
      },
      {
        windowS: 60,
        entries: [
          { riderId: 'r3', watts: 438, estimated: true },
          { riderId: 'r1', watts: 416, estimated: false },
          { riderId: 'r2', watts: 382, estimated: false },
          { riderId: 'r4', watts: 345, estimated: true },
          { riderId: 'r5', watts: 312, estimated: false },
        ],
      },
    ],
    endurance: {
      entries: [
        { riderId: 'r1', durationMs: 14 * 60_000 + 30_000, estimated: false },
        { riderId: 'r2', durationMs: 12 * 60_000 + 15_000, estimated: false },
        { riderId: 'r3', durationMs: 10 * 60_000 + 40_000, estimated: true },
        { riderId: 'r4', durationMs: 8 * 60_000 + 25_000, estimated: true },
        { riderId: 'r5', durationMs: 6 * 60_000 + 50_000, estimated: false },
      ],
    },
  };

  const near = convertTerrainGridToContract(TOON_FIXTURE.terrain, originLat, originLng, originEleM);
  const farSource = TOON_FIXTURE.distantTerrain ?? TOON_FIXTURE.terrain;
  const midLocal = buildMidTerrainFromNearAndFar(TOON_FIXTURE.terrain, farSource);
  const mid = convertTerrainGridToContract(midLocal, originLat, originLng, originEleM);
  const far = convertTerrainGridToContract(farSource, originLat, originLng, originEleM);

  const scene: RecapScene = {
    version: 1,
    event: {
      id: 'fixture-yangmingshan-2026',
      title: '陽明山晨騎團練',
      startsAt,
      endsAt,
    },
    route,
    riders,
    tracks,
    cuts,
    places,
    boards,
    weather: {
      kind: 'sunny',
      capturedAt: startsAt + 60_000,
      attribution: 'Open-Meteo（開發示意資料）',
    },
    terrain: { near, mid, far },
    features,
    zones,
    attributions: [
      '地形高程：AWS Terrain Tiles / Mapzen / NASA SRTM',
      '路線與地標示意：OpenStreetMap / BRouter',
      '天氣資料：Open-Meteo（開發示意資料）',
    ],
  };

  return RecapScene.parse(scene);
}

export const YANGMINGSHAN_SCENE_FIXTURE: RecapScene = buildYangmingshanSceneFixture();

/**
 * 開發測試用的 3 張合成水彩風景照片（SVG data URL，免下載外部圖片；
 * 2 張帶路線位置 `routeDistM`、1 張無位置 `null` 排於終點慶祝後、排行榜前）。
 */
function makeScenicPhotoDataUrl(opts: {
  skyTop: string;
  skyBottom: string;
  hillBack: string;
  hillFront: string;
  sunX: number;
  sunY: number;
  badgeText: string;
}): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="675" viewBox="0 0 900 675">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${opts.skyTop}"/>
        <stop offset="100%" stop-color="${opts.skyBottom}"/>
      </linearGradient>
    </defs>
    <rect width="900" height="675" fill="url(#sky)"/>
    <circle cx="${opts.sunX}" cy="${opts.sunY}" r="58" fill="#fff7d6" opacity="0.92"/>
    <circle cx="${opts.sunX}" cy="${opts.sunY}" r="102" fill="#fff3c4" opacity="0.28"/>
    <g fill="#ffffff" opacity="0.88">
      <ellipse cx="220" cy="170" rx="115" ry="52"/>
      <ellipse cx="290" cy="155" rx="88" ry="48"/>
      <ellipse cx="640" cy="195" rx="135" ry="56"/>
      <ellipse cx="715" cy="180" rx="85" ry="44"/>
    </g>
    <path d="M0 430 Q 210 270 460 370 T 900 330 L 900 675 L 0 675 Z" fill="${opts.hillBack}"/>
    <path d="M0 510 Q 260 390 540 480 T 900 440 L 900 675 L 0 675 Z" fill="${opts.hillFront}"/>
    <path d="M260 675 Q 430 560 560 475 L 620 475 Q 500 570 390 675 Z" fill="#9ea49e" opacity="0.85"/>
    <rect x="32" y="592" width="248" height="48" rx="24" fill="rgba(20,36,52,0.58)"/>
    <text x="156" y="624" text-anchor="middle" font-family="PingFang TC, sans-serif" font-size="24" font-weight="700" fill="#fffdf7">${opts.badgeText}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const YANGMINGSHAN_TEST_PHOTOS: readonly RecapPersonalPhoto[] = [
  {
    id: 'photo-1',
    routeDistM: 480,
    caption: '竹子湖前髮夾彎，大家節奏超穩！',
    uploaderName: '阿明',
    imageUrl: makeScenicPhotoDataUrl({
      skyTop: '#2a7fd4',
      skyBottom: '#bce4fb',
      hillBack: '#6fa89c',
      hillFront: '#4a8c3c',
      sunX: 730,
      sunY: 125,
      badgeText: '測試照 1 · 沿途爬坡',
    }),
  },
  {
    id: 'photo-2',
    routeDistM: 1380,
    caption: '轉角看見整片大屯山雲海',
    uploaderName: '小瑜',
    imageUrl: makeScenicPhotoDataUrl({
      skyTop: '#1f6ec4',
      skyBottom: '#d2ecfa',
      hillBack: '#7aa4bc',
      hillFront: '#539441',
      sunX: 210,
      sunY: 130,
      badgeText: '測試照 2 · 遠山雲海',
    }),
  },
  {
    id: 'photo-3',
    routeDistM: null,
    caption: '終點合照！下次再一起衝陽明山',
    uploaderName: '大凱',
    imageUrl: makeScenicPhotoDataUrl({
      skyTop: '#f59e0b',
      skyBottom: '#fde68a',
      hillBack: '#7f9b8c',
      hillFront: '#3f7c3c',
      sunX: 450,
      sunY: 165,
      badgeText: '測試照 3 · 終點合影',
    }),
  },
];
