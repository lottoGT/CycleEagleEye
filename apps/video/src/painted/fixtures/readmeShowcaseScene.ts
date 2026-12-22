/**
 * README 紀念手繪影片展示圖專用 Fixture（純合成示範資料）。
 *
 * 【示範資料聲明】
 * 本檔用於產出 README 公開展示圖（T-20261222-06），所有座標（原點 0, 0）、車手名稱、
 * 軌跡、活動標題與地名均為純數學合成之示範資料，不含任何真實車手姓名、真實位置座標、
 * 伺服器網址、token 或金鑰。
 *
 * 設計目標（讓單一低角度中近景同時自然呈現手繪紀念片主要特色）：
 * - 0–860 m（urban）：海風小鎮街景段，含透天厝（鐵皮加蓋、水塔、鐵窗、冷氣、單字招牌、機車）、
 *   電線桿與架空電線、霓虹檳榔攤、路邊加油團舉牌（「轉個彎就到了」「齁～」與車手名牌）、
 *   路旁小動物（641 m 流浪狗），左側平地配置魚塭＋打氣水車與濱海風力發電機群。
 * - 860–2000 m（mountain）：遠景緩坡爬升（6 → 112 m），自動長出圓弧茶園與檳榔樹群。
 */
import { RecapScene, type RecapSceneFeature, type RecapTerrainGrid, type RecapZoneSpan } from '@cgel/shared';

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** 展示圖主要取景里程（公尺）：車手群正騎近 641 m 流浪狗與 651 m 加油團 */
export const README_SHOWCASE_FOCUS_DIST_M = 642;

export function buildReadmeShowcaseSceneFixture(): RecapScene {
  const totalDistM = 2000;
  const samples = 200;
  // 使用虛擬原點 (0, 0)，確保不含任何真實地理座標
  const originLat = 0;
  const originLng = 0;
  const mPerDegLat = 111_195;
  const mPerDegLng = mPerDegLat;

  const route: Array<{ lat: number; lng: number; eleM: number; distM: number }> = [];

  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const distM = round1(frac * totalDistM);
    // 560 m 後微微向左柔和彎曲，讓車手落在畫面偏左、右側街屋與左側風車／魚塭同時展開
    const bendT = Math.max(0, (distM - 560) / (totalDistM - 560));
    const eastM = -Math.sin(bendT * Math.PI * 0.62) * 52;
    const northM = distM * 0.992;

    // 0..860 m 平坦小鎮與魚塭帶（~6 m），860..2000 m 遠景緩坡茶山（6 -> 112 m）
    let eleM = 6;
    if (distM > 860) {
      const mFrac = (distM - 860) / (totalDistM - 860);
      eleM = 6 + mFrac * mFrac * (3 - 2 * mFrac) * 106;
    }

    route.push({
      lat: round6(originLat + northM / mPerDegLat),
      lng: round6(originLng + eastM / mPerDegLng),
      eleM: round1(eleM),
      distM,
    });
  }

  const sampleAtDist = (d: number) => {
    const clamped = Math.max(0, Math.min(totalDistM, d));
    const exact = (clamped / totalDistM) * samples;
    const i0 = Math.min(samples - 1, Math.floor(exact));
    const t = exact - i0;
    const a = route[i0]!;
    const b = route[i0 + 1]!;
    return {
      lat: round6(a.lat + (b.lat - a.lat) * t),
      lng: round6(a.lng + (b.lng - a.lng) * t),
      eleM: round1(a.eleM + (b.eleM - a.eleM) * t),
      distM: round1(clamped),
    };
  };

  const evalTerrainEleM = (x: number, z: number): number => {
    const northM = -z;
    if (northM <= 850) {
      return round1(5.8 + Math.sin(x * 0.008) * Math.cos(z * 0.006) * 0.35);
    }
    const t = Math.max(0, Math.min(1, (northM - 850) / 1150));
    const smooth = t * t * (3 - 2 * t);
    const hill = 5.8 + smooth * 108;
    const sideSlope = Math.sin(x * 0.009) * 10 * smooth + Math.abs(x) * 0.035 * smooth;
    return round1(hill + sideSlope);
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

  const near = makeGrid(-1060, 1060, -2560, 660, 81, 101);
  const far = makeGrid(-5000, 5000, -6000, 3000, 65, 65);

  const startsAt = Date.UTC(2026, 11, 22, 0, 0, 0);
  // 活動 20 分鐘：包含 651 m 與 735 m 兩處真實 4 分鐘停留點，觸發加油團舉牌
  const activityDurationMs = 20 * 60_000;
  const endsAt = startsAt + activityDurationMs;

  const riders = [
    { id: 'd1', name: '示範車友', color: '#dc2626' },
    { id: 'd2', name: '阿明', color: '#2563eb' },
    { id: 'd3', name: '小瑜', color: '#d97706' },
  ];

  // 兩處停留點相距 ~89 m（> 80 m 合併門檻）；3 位車手每點產出左右各 1 面舉牌，彼此不重疊且避開電線桿：
  // - 偵測平均約 656 m：左側 651 m「轉個彎就到了」、右側 646 m 車手加油牌
  // - 偵測平均約 745 m：左側 740 m「Allez!」、右側 735 m 車手加油牌
  const stop0DistM = 654.8;
  const stop1DistM = 746.5;
  const stepMs = 15_000;
  const totalSteps = Math.floor(activityDurationMs / stepMs);

  const tracks = riders.map((r, rIdx) => {
    const points = [];
    // 車手間距約 10 m，讓 3 位車手與頭上功率標籤在畫面裡清楚分開、互不遮擋
    const lagOffsetM = rIdx * 10.5;
    for (let s = 0; s <= totalSteps; s++) {
      const elapsedMs = s * stepMs;
      const t = startsAt + elapsedMs;
      let distM: number;
      if (elapsedMs < 240_000) {
        // 0–4 分鐘：出發騎向第一處補給點
        distM = (elapsedMs / 240_000) * stop0DistM - lagOffsetM;
      } else if (elapsedMs <= 480_000) {
        // 4–8 分鐘：在第一處停留 4 分鐘（觸發「轉個彎就到了」加油團）
        distM = stop0DistM + ((s + rIdx) % 2 === 0 ? 0.5 : -0.5);
      } else if (elapsedMs < 540_000) {
        // 8–9 分鐘：騎向第二處補給點
        const segFrac = (elapsedMs - 480_000) / 60_000;
        distM = stop0DistM + segFrac * (stop1DistM - stop0DistM) - lagOffsetM * 0.4;
      } else if (elapsedMs <= 780_000) {
        // 9–13 分鐘：在第二處停留 4 分鐘（觸發「齁～」加油團）
        distM = stop1DistM + ((s + rIdx) % 2 === 0 ? 0.5 : -0.5);
      } else {
        // 13–20 分鐘：續騎上坡至終點 2000 m
        const postFrac = (elapsedMs - 780_000) / (activityDurationMs - 780_000);
        distM = stop1DistM + Math.min(1, postFrac * (1.02 - rIdx * 0.01)) * (totalDistM - stop1DistM);
      }
      distM = Math.max(0, Math.min(totalDistM, round1(distM)));
      const pt = sampleAtDist(distM);
      points.push({
        t,
        lat: pt.lat,
        lng: pt.lng,
        distM,
        powerW: Math.round(244 - rIdx * 20 + Math.sin(s * 0.4 + rIdx) * 12),
        powerEstimated: rIdx === 1,
      });
    }
    return { riderId: r.id, points };
  });

  const cuts = riders.map((r) => ({ riderId: r.id, trackEndsAt: null }));

  const zones: RecapZoneSpan[] = [
    { fromDistM: 0, toDistM: 860, zone: 'urban' },
    { fromDistM: 860, toDistM: totalDistM, zone: 'mountain' },
  ];

  const featureAt = (
    kind: RecapSceneFeature['kind'],
    distM: number,
    sideM: number,
    name: string | null,
    heightM: number | null,
    assetId: string | null = null,
  ): RecapSceneFeature => {
    const a = sampleAtDist(Math.max(0, distM - 10));
    const b = sampleAtDist(Math.min(totalDistM, distM + 10));
    const c = sampleAtDist(distM);
    const tx = (b.lng - a.lng) * mPerDegLng;
    const tz = -(b.lat - a.lat) * mPerDegLat;
    const len = Math.hypot(tx, tz) || 1;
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
    // 右側台灣街屋列（透天厝、鐵皮加蓋、水塔、鐵窗、冷氣、單字招牌、機車）
    featureAt('house', 624.5, 17.8, null, 7.4),
    // 霓虹檳榔攤：獨立置於 624.5 m 與 648 m 街屋之間的前景開闊口袋，粉綠霓虹與玻璃亭完全無遮擋
    featureAt('betel_nut_stand', 634.5, 12.2, null, 3.4),
    featureAt('house', 648.0, 18.2, null, 7.4),
    featureAt('house', 658.0, 16.6, null, 7.4),
    featureAt('house', 670.0, 17.8, null, 7.4),
    featureAt('house', 681.0, 17.2, null, 9.4),
    featureAt('house', 693.0, 18.0, null, 7.4),
    featureAt('apartment', 696.0, 27.0, null, 15.5),

    // 左側沿海魚塭群（藍綠水面＋旋轉打氣水車＋白水花，置於前景草叢半徑外讓水面乾淨無雜草）
    featureAt('aquaculture', 680, -42, '示範魚塭一', null),
    featureAt('aquaculture', 728, -46, '示範魚塭二', null),
    featureAt('aquaculture', 780, -50, '示範魚塭三', null),

    // 左前方與遠景風力發電機群（白塔紅條＋三葉轉子完整露出於藍天白雲下、不碰標題膠囊）
    featureAt('wind_turbine', 875, -62, '示範風車一', 52),
    featureAt('wind_turbine', 930, -38, '示範風車二', 56),
    featureAt('wind_turbine', 995, -76, '示範風車三', 58),
    featureAt('wind_turbine', 1050, -18, '示範風車四', 54),
  ];

  const places = [
    { name: '海風小鎮', kind: 'township' as const, ...sampleAtDist(320), priority: 12 },
    { name: '示範茶坡', kind: 'landmark' as const, ...sampleAtDist(1380), priority: 26 },
  ];

  const summitPt = sampleAtDist(totalDistM);
  const scene: RecapScene = {
    version: 1,
    event: {
      id: 'fixture-readme-painted-showcase',
      title: '海風小鎮示範團騎（示範）',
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
          { riderId: 'd1', watts: 230 + Math.round(8000 / windowS), estimated: false },
          { riderId: 'd2', watts: 212 + Math.round(7000 / windowS), estimated: true },
        ],
      })),
      endurance: {
        entries: [
          { riderId: 'd1', durationMs: 14 * 60_000, estimated: false },
          { riderId: 'd2', durationMs: 12 * 60_000, estimated: true },
        ],
      },
    },
    weather: {
      kind: 'sunny',
      capturedAt: startsAt + 60_000,
      attribution: '純合成示範資料（非真實天氣）',
    },
    terrain: { near, far },
    features,
    zones,
    attributions: ['本場景為 README 展示用純合成示範資料，非真實活動或地理座標'],
  };

  return RecapScene.parse(scene);
}

export const README_SHOWCASE_SCENE_FIXTURE: RecapScene = buildReadmeShowcaseSceneFixture();
