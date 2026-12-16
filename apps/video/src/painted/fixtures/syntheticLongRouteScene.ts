/**
 * 合成長路線 Fixture（全假資料，僅用於時間軸片長公式與依內容時間流速自動化測試，不渲染影片）。
 *
 * 【假資料聲明】
 * 本檔產生的所有經緯度、海拔、車手軌跡、地名、山峰、燈塔與地區分類皆為純數學確定性合成之假資料，
 * 目的為驗證 100 km / 300 km / 600 km 等長距離混合路段（市區平路、山路爬下坡、海岸線與燈塔）之
 * 片長公式、變速權重與 `videoMsAtRouteDist` 嚴格單調遞增性。
 */
import { RecapScene, type RecapSceneFeature, type RecapZoneSpan } from '@cgel/shared';

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * 建置指定總公里數（預設 300 km，可傳入 600 km）的混合地形合成長路線 RecapScene（純假資料）。
 * 分段比例：
 * - 0%–25%：市區與平路（urban → plain，海拔 ~15 m）
 * - 25%–55%：山路爬坡與陡下坡（mountain，爬升至 1180 m 再下坡，含主峰 peak 與地標）
 * - 55%–80%：海岸公路（coast，海拔 ~20 m，含燈塔 lighthouse 與海岸地名）
 * - 80%–100%：平路市區返程（plain → urban，海拔 ~15 m）
 */
export function buildSyntheticLongRouteSceneFixture(totalKm = 300): RecapScene {
  const totalDistM = Math.max(10_000, totalKm * 1000);
  const routeSamples = 300;
  const baseLat = 24.15;
  const baseLng = 120.65;
  const metersPerDegLat = 111_195;
  const metersPerDegLng = metersPerDegLat * Math.cos((baseLat * Math.PI) / 180);

  const route: Array<{ lat: number; lng: number; eleM: number; distM: number }> = [];
  for (let i = 0; i <= routeSamples; i++) {
    const frac = i / routeSamples;
    const distM = round1(frac * totalDistM);
    // 大致朝北推進並帶溫和東西擺幅
    const northM = frac * totalDistM * 0.92;
    const eastM = Math.sin(frac * Math.PI * 2.5) * totalDistM * 0.06;
    const lat = round6(baseLat + northM / metersPerDegLat);
    const lng = round6(baseLng + eastM / metersPerDegLng);

    // 25%..55% 為明顯爬坡＋陡下坡山路段（高差 > 1100 m），其餘為平緩路段
    let eleM = 18;
    if (frac >= 0.25 && frac <= 0.55) {
      const mFrac = Math.max(0, Math.min(1, (frac - 0.25) / 0.3));
      const mountainWave = Math.max(0, Math.sin(mFrac * Math.PI));
      eleM = 18 + Math.pow(mountainWave, 1.15) * 1160;
    } else if (frac > 0.55 && frac <= 0.8) {
      // 海岸微緩波
      eleM = 16 + Math.sin((frac - 0.55) * Math.PI * 8) * 8;
    }
    route.push({ lat, lng, eleM: round1(eleM), distM });
  }

  const sampleAtFrac = (frac: number) => {
    const idx = Math.max(0, Math.min(routeSamples, Math.round(frac * routeSamples)));
    return route[idx]!;
  };

  // 以均速 25 km/h 換算總活動時間（300 km = 12 小時；600 km = 24 小時）
  const startsAt = Date.UTC(2026, 10, 20, 22, 0, 0);
  const activityDurationMs = Math.round((totalKm / 25) * 3600_000);
  const endsAt = startsAt + activityDurationMs;

  const riders = [
    { id: 'lr1', name: '長途阿明', color: '#2563eb' },
    { id: 'lr2', name: '長途小瑜', color: '#d97706' },
    { id: 'lr3', name: '長途大凱', color: '#dc2626' },
  ];

  // 每段採樣 180 個軌跡點（確定性）
  const trackSteps = 180;
  const tracks = riders.map((r, rIdx) => {
    const finishFactor = 0.96 + rIdx * 0.02;
    const points = Array.from({ length: trackSteps + 1 }, (_, i) => {
      const timeFrac = i / trackSteps;
      const t = startsAt + Math.round(timeFrac * activityDurationMs);
      const distFrac = Math.min(1, timeFrac / finishFactor);
      const pt = sampleAtFrac(distFrac);
      return {
        t,
        lat: pt.lat,
        lng: pt.lng,
        distM: round1(distFrac * totalDistM),
        powerW: rIdx === 2 ? null : Math.round(215 - rIdx * 15 + Math.sin(distFrac * 18) * 30),
        powerEstimated: rIdx === 1,
      };
    });
    return { riderId: r.id, points };
  });

  const cuts = riders.map((r) => ({ riderId: r.id, trackEndsAt: null }));

  const zones: RecapZoneSpan[] = [
    { fromDistM: 0, toDistM: round1(totalDistM * 0.14), zone: 'urban' },
    { fromDistM: round1(totalDistM * 0.14), toDistM: round1(totalDistM * 0.25), zone: 'plain' },
    { fromDistM: round1(totalDistM * 0.25), toDistM: round1(totalDistM * 0.55), zone: 'mountain' },
    { fromDistM: round1(totalDistM * 0.55), toDistM: round1(totalDistM * 0.8), zone: 'coast' },
    { fromDistM: round1(totalDistM * 0.8), toDistM: round1(totalDistM * 0.9), zone: 'plain' },
    { fromDistM: round1(totalDistM * 0.9), toDistM: totalDistM, zone: 'urban' },
  ];

  const placeSpecs: ReadonlyArray<{
    name: string;
    kind: 'landmark' | 'township';
    frac: number;
    priority: number;
  }> = [
    { name: '沙鹿', kind: 'township', frac: 0.07, priority: 10 },
    { name: '霧社', kind: 'landmark', frac: 0.34, priority: 32 },
    { name: '武嶺', kind: 'landmark', frac: 0.4, priority: 45 },
    { name: '白沙岬', kind: 'landmark', frac: 0.68, priority: 34 },
    { name: '大甲', kind: 'township', frac: 0.88, priority: 11 },
  ];

  const places = placeSpecs.map((p) => {
    const pt = sampleAtFrac(p.frac);
    return {
      name: p.name,
      kind: p.kind,
      distM: pt.distM,
      lat: pt.lat,
      lng: pt.lng,
      priority: p.priority,
    };
  });

  const peakBase = sampleAtFrac(0.41);
  const lighthouseBase = sampleAtFrac(0.66);
  const features: RecapSceneFeature[] = [
    {
      kind: 'peak',
      lat: round6(peakBase.lat + 2200 / metersPerDegLat),
      lng: round6(peakBase.lng + 600 / metersPerDegLng),
      distM: peakBase.distM,
      sideM: 600,
      name: '合成合歡主峰',
      heightM: null,
      eleM: 3417,
      assetId: null,
    },
    {
      kind: 'lighthouse',
      lat: round6(lighthouseBase.lat + 80 / metersPerDegLat),
      lng: round6(lighthouseBase.lng - 140 / metersPerDegLng),
      distM: lighthouseBase.distM,
      sideM: -140,
      name: '合成海岸燈塔',
      heightM: 28,
      eleM: 24,
      assetId: null,
    },
  ];

  const summitPt = sampleAtFrac(0.4);
  const scene: RecapScene = {
    version: 1,
    event: {
      id: `fixture-synthetic-${totalKm}km`,
      title: `合成長途測試 ${totalKm}K（假資料）`,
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
          reachedAt: startsAt + Math.round(activityDurationMs * (0.4 + i * 0.015)),
        })),
      },
      power: [1200, 600, 300, 60].map((windowS) => ({
        windowS,
        entries: [
          { riderId: 'lr1', watts: 230 + Math.round(12000 / windowS), estimated: false },
          { riderId: 'lr2', watts: 210 + Math.round(11000 / windowS), estimated: true },
        ],
      })),
      endurance: {
        entries: [
          { riderId: 'lr1', durationMs: 32 * 60_000, estimated: false },
          { riderId: 'lr2', durationMs: 25 * 60_000, estimated: true },
        ],
      },
    },
    weather: {
      kind: 'sunny',
      capturedAt: startsAt + 60_000,
      attribution: '合成測試資料（非真實天氣）',
    },
    terrain: null,
    features,
    zones,
    attributions: ['本場景為自動化測試用合成假資料，非真實地理或活動數據'],
  };

  return RecapScene.parse(scene);
}

export const SYNTHETIC_300KM_SCENE_FIXTURE: RecapScene = buildSyntheticLongRouteSceneFixture(300);
export const SYNTHETIC_600KM_SCENE_FIXTURE: RecapScene = buildSyntheticLongRouteSceneFixture(600);
