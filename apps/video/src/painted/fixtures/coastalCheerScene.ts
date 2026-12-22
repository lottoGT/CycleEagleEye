/**
 * 沿海＋山區手繪風紀念片驗收用 Fixture（純合成假資料，參考 syntheticLongRouteScene.ts）。
 *
 * 【假資料聲明】
 * 本檔用於驗證 T-20261222-04 路人加油團（起點／3 分鐘以上停留點／終點）、沿海特色（風車、魚塭＋打氣水車、
 * 七股鹽山、木麻黃防風林）與山區特色（茶園、檳榔樹）之 3D 渲染效果與自動化測試，非真實活動數據。
 *
 * 路線分段（總長 4.2 km，朝北推進並微彎）：
 * - 0–2400 m（coast）：平坦台17線沿海段（海拔 ~4 m），含木麻黃防風林、魚塭群（450–900 m）、
 *   車手 4 分鐘真實停留點（1050 m，觸發中途加油團與車手名字牌）、風力發電機群（1250–1700 m）、
 *   七股鹽山（2000 m，salt_pile / assetId: 'qigu-salt-mountain'）。
 * - 2400–4200 m（mountain）：緩坡上山段（海拔 4 → 155 m），兩旁自動長出圓弧茶園與檳榔樹群。
 */
import { RecapScene, type RecapSceneFeature, type RecapTerrainGrid, type RecapZoneSpan } from '@cgel/shared';

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function buildCoastalCheerSceneFixture(): RecapScene {
  const totalDistM = 4200;
  const samples = 210;
  // 以臺南七股一帶為參考座標
  const originLat = 23.14;
  const originLng = 120.11;
  const mPerDegLat = 111_195;
  const mPerDegLng = mPerDegLat * Math.cos((originLat * Math.PI) / 180);

  const route: Array<{ lat: number; lng: number; eleM: number; distM: number }> = [];
  const routeXZ: Array<{ x: number; z: number; eleM: number; distM: number }> = [];

  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const distM = round1(frac * totalDistM);
    const northM = distM * 0.96;
    const eastM = Math.sin(frac * Math.PI * 2.2) * 140;

    // 0..2400 m 沿海平地（~4 m），2400..4200 m 平緩山坡（4 -> 155 m）
    let eleM = 4;
    if (distM > 2400) {
      const mFrac = (distM - 2400) / (totalDistM - 2400);
      eleM = 4 + mFrac * mFrac * (3 - 2 * mFrac) * 150;
    }
    const lat = round6(originLat + northM / mPerDegLat);
    const lng = round6(originLng + eastM / mPerDegLng);
    route.push({ lat, lng, eleM: round1(eleM), distM });
    routeXZ.push({ x: eastM, z: -northM, eleM, distM });
  }

  const sampleAtDist = (d: number) => {
    const idx = Math.max(0, Math.min(samples, Math.round((d / totalDistM) * samples)));
    return route[idx]!;
  };

  // 依局部地形高度函式產生 near 與 far 地形格點：北側（z < -2300）為柔和山坡，南側為平緩沿海
  const evalTerrainEleM = (x: number, z: number): number => {
    const northM = -z;
    let base = 3.5;
    if (northM > 2300) {
      const t = Math.max(0, Math.min(1, (northM - 2300) / 1750));
      const smooth = t * t * (3 - 2 * t);
      base = 3.5 + smooth * 150;
      // 路線左右兩側保留和緩山坡方便茶園與檳榔樹生長
      const sideSlope = Math.sin(x * 0.008) * 14 * smooth + Math.abs(x) * 0.04 * smooth;
      base += sideSlope;
    } else {
      // 沿海平地微起伏
      base = 3.5 + Math.sin(x * 0.005) * Math.cos(z * 0.004) * 1.1;
    }
    return round1(base);
  };

  const makeGrid = (
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    cols: number,
    rows: number,
  ): RecapTerrainGrid => {
    const heights = new Array<number>(cols * rows);
    for (let r = 0; r < rows; r++) {
      // grid heights 由西北角（north = -minZ）逐列往南（south = -maxZ）
      const z = minZ + (r / (rows - 1)) * (maxZ - minZ);
      for (let c = 0; c < cols; c++) {
        const x = minX + (c / (cols - 1)) * (maxX - minX);
        heights[r * cols + c] = evalTerrainEleM(x, z);
      }
    }
    return {
      west: round6(originLng + minX / mPerDegLng),
      east: round6(originLng + maxX / mPerDegLng),
      north: round6(originLat - minZ / mPerDegLat),
      south: round6(originLat - maxZ / mPerDegLat),
      cols,
      rows,
      heights,
    };
  };

  const near = makeGrid(-1200, 1200, -5200, 1000, 81, 101);
  const far = makeGrid(-8000, 8000, -10000, 5000, 65, 65);

  const startsAt = Date.UTC(2026, 11, 22, 0, 0, 0);
  // 活動 20 分鐘（含 1050 m 處 4 分鐘真實停留補給，讓加油團偵測穩定命中）
  const activityDurationMs = 20 * 60_000;
  const endsAt = startsAt + activityDurationMs;

  const riders = [
    { id: 'c1', name: '阿明', color: '#2563eb' },
    { id: 'c2', name: '小瑜', color: '#d97706' },
    { id: 'c3', name: '大凱', color: '#dc2626' },
    { id: 'c4', name: '曉嵐', color: '#059669' },
    { id: 'c5', name: '阿傑', color: '#9333ea' },
  ];

  // 每 15 秒一筆軌跡點；在 1050 m 附近停滿 4 分鐘（t = 240s..480s）
  const stopDistM = 1050;
  const stepMs = 15_000;
  const totalSteps = Math.floor(activityDurationMs / stepMs);

  const tracks = riders.map((r, rIdx) => {
    const points = [];
    const lagOffsetM = rIdx * 12;
    for (let s = 0; s <= totalSteps; s++) {
      const elapsedMs = s * stepMs;
      const t = startsAt + elapsedMs;
      let distM: number;
      if (elapsedMs < 240_000) {
        // 起點騎到 1050 m 補給點
        distM = (elapsedMs / 240_000) * stopDistM - lagOffsetM * 0.3;
      } else if (elapsedMs <= 480_000) {
        // 在 1050 m 停留 4 分鐘（> 3 分鐘門檻），僅極小 GPS 漂移（< 3 m）
        distM = stopDistM + Math.sin(s + rIdx) * 1.5;
      } else {
        // 繼續騎到終點 4200 m
        const postFrac = (elapsedMs - 480_000) / (activityDurationMs - 480_000);
        distM = stopDistM + Math.min(1, postFrac * (1.02 - rIdx * 0.012)) * (totalDistM - stopDistM);
      }
      distM = Math.max(0, Math.min(totalDistM, round1(distM)));
      const pt = sampleAtDist(distM);
      points.push({
        t,
        lat: pt.lat,
        lng: pt.lng,
        distM,
        powerW: rIdx === 3 ? null : Math.round(205 - rIdx * 8 + Math.sin(s * 0.4) * 24),
        powerEstimated: rIdx === 1,
      });
    }
    return { riderId: r.id, points };
  });

  const cuts = riders.map((r) => ({ riderId: r.id, trackEndsAt: null }));

  const zones: RecapZoneSpan[] = [
    { fromDistM: 0, toDistM: 2400, zone: 'coast' },
    { fromDistM: 2400, toDistM: totalDistM, zone: 'mountain' },
  ];

  // 計算沿線指定里程＋橫向偏移的經緯度
  const featureAt = (
    kind: RecapSceneFeature['kind'],
    distM: number,
    sideM: number,
    name: string | null,
    heightM: number | null,
    assetId: string | null = null,
  ): RecapSceneFeature => {
    const a = sampleAtDist(Math.max(0, distM - 15));
    const b = sampleAtDist(Math.min(totalDistM, distM + 15));
    const c = sampleAtDist(distM);
    const tx = (b.lng - a.lng) * mPerDegLng;
    const tz = -(b.lat - a.lat) * mPerDegLat;
    const len = Math.hypot(tx, tz) || 1;
    // 右側法線 (rx, rz) = (-tz, tx) / len
    const rx = -tz / len;
    const rz = tx / len;
    const dx = rx * sideM;
    const dz = rz * sideM;
    return {
      kind,
      lat: round6(c.lat - dz / mPerDegLat),
      lng: round6(c.lng + dx / mPerDegLng),
      distM,
      sideM,
      name,
      heightM,
      eleM: c.eleM,
      assetId,
    };
  };

  const features: RecapSceneFeature[] = [
    // 魚塭群（沿台17線兩側，水面＋打氣水車）
    featureAt('aquaculture', 460, -48, '七股魚塭一號', null),
    featureAt('aquaculture', 560, 52, '七股魚塭二號', null),
    featureAt('aquaculture', 660, -54, '七股魚塭三號', null),
    featureAt('aquaculture', 760, 48, '七股魚塭四號', null),
    featureAt('aquaculture', 860, -50, '七股魚塭五號', null),
    // 沿海風力發電機群
    featureAt('wind_turbine', 1280, -60, '濱海風車一號', 54),
    featureAt('wind_turbine', 1420, 48, '濱海風車二號', 58),
    featureAt('wind_turbine', 1540, -56, '濱海風車三號', 60),
    featureAt('wind_turbine', 1660, 58, '濱海風車四號', 64),
    featureAt('wind_turbine', 1780, -54, '濱海風車五號', 56),
    // 七股鹽山（置於彎道內側 +52 m，讓直式鏡頭完整拍到雪白鹽山與木棧階梯）
    featureAt('salt_pile', 2020, 52, '七股鹽山', 24, 'qigu-salt-mountain'),
  ];

  const places = [
    { name: '七股', kind: 'township' as const, ...sampleAtDist(350), priority: 12 },
    { name: '七股鹽山', kind: 'landmark' as const, ...sampleAtDist(2020), priority: 35 },
    { name: '竹林茶坡', kind: 'landmark' as const, ...sampleAtDist(3100), priority: 28 },
  ];

  const summitPt = sampleAtDist(totalDistM);
  const scene: RecapScene = {
    version: 1,
    event: {
      id: 'fixture-coastal-cheer-showcase',
      title: '台17沿海風車鹽山團騎（測試假資料）',
      startsAt,
      endsAt,
    },
    route,
    riders,
    tracks,
    cuts,
    places,
    boards: {
      kom: {
        summit: {
          lat: summitPt.lat,
          lng: summitPt.lng,
          eleM: summitPt.eleM,
          distM: summitPt.distM,
        },
        entries: riders.map((r, i) => ({
          riderId: r.id,
          reachedAt: startsAt + activityDurationMs - (riders.length - i) * 15_000,
        })),
      },
      power: [1200, 600, 300, 60].map((windowS) => ({
        windowS,
        entries: [
          { riderId: 'c1', watts: 220 + Math.round(9000 / windowS), estimated: false },
          { riderId: 'c2', watts: 205 + Math.round(8000 / windowS), estimated: true },
        ],
      })),
      endurance: {
        entries: [
          { riderId: 'c1', durationMs: 14 * 60_000, estimated: false },
          { riderId: 'c2', durationMs: 11 * 60_000, estimated: true },
        ],
      },
    },
    weather: {
      kind: 'sunny',
      capturedAt: startsAt + 60_000,
      attribution: '合成測試資料（非真實天氣）',
    },
    terrain: { near, far },
    features,
    zones,
    attributions: ['本場景為 T-20261222-04 驗收用合成假資料，非真實地理或活動數據'],
  };

  return RecapScene.parse(scene);
}

export const COASTAL_CHEER_SCENE_FIXTURE: RecapScene = buildCoastalCheerSceneFixture();
