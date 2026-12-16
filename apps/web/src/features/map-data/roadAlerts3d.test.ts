import { describe, expect, it } from 'vitest';
import type { RoadAlert, RoutePoint } from '@cgel/shared';
import {
  buildRoadAlerts3dPlan,
  formatRoadAlertShortLabel,
  roadAlertColor,
  roadAlertPointSymbol,
  roadAlertVisualStyle,
  shouldDrawRoadAlertOnMap,
} from './roadAlerts3d.js';

const taipei = (iso: string) => Date.parse(`${iso}+08:00`);

function makeRoutePoints(): RoutePoint[] {
  // 0 km -> 10 km -> 20 km，海拔 1000m -> 2000m -> 3000m
  return [
    { lat: 23.50, lng: 120.85, eleM: 1000, distM: 0, gradePct: 10 },
    { lat: 23.55, lng: 120.87, eleM: 2000, distM: 10_000, gradePct: 10 },
    { lat: 23.60, lng: 120.89, eleM: 3000, distM: 20_000, gradePct: 0 },
  ];
}

function makeAlert(overrides: Partial<RoadAlert> = {}): RoadAlert {
  return {
    id: 'alert-1',
    kind: 'fixed',
    road: '台21線',
    mileageRange: '110K–144K',
    title: '台21線新中橫常態夜間封閉',
    description: '夜間封閉',
    schedule: {
      kind: 'daily_window',
      dailyWindows: [{ start: '17:30', end: '07:00' }],
      summary: '每日 17:30–07:00',
    },
    affectsBicycle: true,
    bicycleImpact: 'prohibited',
    bicycleNote: '禁止通行',
    officialUrl: 'https://168.thb.gov.tw/',
    source: 'fixed_table',
    lastVerified: '2026-12-07',
    routeKm: 5,
    routeEndKm: 15,
    matchConfidence: 'exact',
    matchNote: null,
    lat: 23.55,
    lng: 120.87,
    eventCategory: '固定管制',
    ...overrides,
  };
}

describe('roadAlerts3d 顏色與符號', () => {
  it('依單車影響決定顏色：禁止單車為紅色、受限與注意安全為琥珀色、不受限為藍色', () => {
    expect(roadAlertColor('prohibited')).toBe('#ef4444');
    expect(roadAlertColor('restricted')).toBe('#f59e0b');
    expect(roadAlertColor('caution')).toBe('#f59e0b');
    expect(roadAlertColor('unaffected')).toBe('#3b82f6');

    expect(roadAlertVisualStyle('prohibited').priority).toBeGreaterThan(
      roadAlertVisualStyle('restricted').priority,
    );
    expect(roadAlertVisualStyle('restricted').priority).toBeGreaterThan(
      roadAlertVisualStyle('unaffected').priority,
    );
  });

  it('點狀事件依影響與類型選取圖示與精簡短標籤', () => {
    expect(roadAlertPointSymbol(makeAlert({ bicycleImpact: 'prohibited' }))).toBe('⛔');
    expect(
      roadAlertPointSymbol(makeAlert({ bicycleImpact: 'restricted', eventCategory: '施工', title: '邊坡施工' })),
    ).toBe('🚧');
    expect(
      roadAlertPointSymbol(makeAlert({ bicycleImpact: 'caution', eventCategory: '落石', title: '零星落石' })),
    ).toBe('⚠');

    expect(
      formatRoadAlertShortLabel(
        makeAlert({
          bicycleImpact: 'restricted',
          mileageRange: '132K+300（和社二號明隧道）',
          eventCategory: '固定管制',
          title: '台21線 132K+300 和社二號明隧道日間整點放行施工',
        }),
      ),
    ).toBe('132K+300 施工');
  });
});

describe('shouldDrawRoadAlertOnMap 過濾規則', () => {
  it('過濾「可能相關新聞」、AI relevantProb < 0.2、onRouteProb < 0.2 與無位置項目', () => {
    // 新聞即使有座標也不畫在地圖上
    expect(
      shouldDrawRoadAlertOnMap(
        makeAlert({ id: 'tdx-news-1', kind: 'live', routeKm: 5, routeEndKm: null, lat: 23.5, lng: 120.8 }),
      ),
    ).toBe(false);

    // AI 低相關 / 不在路線上不畫
    expect(
      shouldDrawRoadAlertOnMap(
        makeAlert({
          id: 'tdx-event-low-rel',
          kind: 'live',
          routeKm: 5,
          routeEndKm: null,
          aiAssessment: { onRouteProb: 0.9, affectsCyclingProb: 0.8, relevantProb: 0.19, model: 'gemini-decision-1' },
        }),
      ),
    ).toBe(false);
    expect(
      shouldDrawRoadAlertOnMap(
        makeAlert({
          id: 'tdx-event-low-route',
          kind: 'live',
          routeKm: 5,
          routeEndKm: null,
          aiAssessment: { onRouteProb: 0.15, affectsCyclingProb: 0.8, model: 'gemini-decision-1' },
        }),
      ),
    ).toBe(false);

    // 門檻邊界 0.2 應保留
    expect(
      shouldDrawRoadAlertOnMap(
        makeAlert({
          id: 'tdx-event-ok',
          kind: 'live',
          routeKm: 5,
          routeEndKm: null,
          aiAssessment: { onRouteProb: 0.2, affectsCyclingProb: 0.5, model: 'gemini-decision-1' },
        }),
      ),
    ).toBe(true);

    // 無里程且無座標不畫
    expect(
      shouldDrawRoadAlertOnMap(makeAlert({ routeKm: null, routeEndKm: null, lat: null, lng: null })),
    ).toBe(false);
  });
});

describe('buildRoadAlerts3dPlan 走廊與點位規劃', () => {
  it('同時規劃走廊路段與點狀事件，點位高度由路線點內插，並標出活動時段衝突', () => {
    const pts = makeRoutePoints();
    const corridorAlert = makeAlert({
      id: 'fixed-t21-night-closure',
      routeKm: 5,
      routeEndKm: 15,
      bicycleImpact: 'prohibited',
    });
    const pointAlert = makeAlert({
      id: 'fixed-t21-heshe-construction',
      mileageRange: '132K+300（和社二號明隧道）',
      title: '台21線 132K+300 施工',
      schedule: {
        kind: 'daytime_window',
        dailyWindows: [{ start: '08:00', end: '17:00' }],
        summary: '每日 08:00–17:00',
      },
      bicycleImpact: 'restricted',
      routeKm: 12,
      routeEndKm: null,
    });
    const newsAlert = makeAlert({
      id: 'tdx-news-1',
      kind: 'live',
      routeKm: null,
      routeEndKm: null,
      lat: null,
      lng: null,
    });
    const lowAiAlert = makeAlert({
      id: 'tdx-event-off',
      kind: 'live',
      routeKm: 8,
      routeEndKm: null,
      aiAssessment: { onRouteProb: 0.1, affectsCyclingProb: 0.5, model: 'gemini-decision-1' },
    });

    // 活動時間 09:00–12:00：落在日間施工時段內，不落在夜間封閉時段內
    const plan = buildRoadAlerts3dPlan(
      [corridorAlert, pointAlert, newsAlert, lowAiAlert],
      pts,
      { startsAt: taipei('2026-12-08T09:00:00'), endsAt: taipei('2026-12-08T12:00:00') },
    );

    expect(plan.drawableCount).toBe(2);
    expect(plan.corridors).toHaveLength(1);
    expect(plan.corridors[0]!.alert.id).toBe('fixed-t21-night-closure');
    expect(plan.corridors[0]!.points[0]!.distM).toBe(5000);
    expect(plan.corridors[0]!.points.at(-1)!.distM).toBe(15_000);
    expect(plan.corridors[0]!.style.color).toBe('#ef4444');
    expect(plan.corridors[0]!.inEventWindow).toBe(false);

    expect(plan.points).toHaveLength(1);
    const p = plan.points[0]!;
    expect(p.alert.id).toBe('fixed-t21-heshe-construction');
    expect(p.eleM).toBeCloseTo(2200, 3); // 12 km 在 10..20 km（2000..3000 m）的 20% 處
    expect(p.symbol).toBe('🚧');
    expect(p.shortLabel).toBe('132K+300 施工');
    expect(p.style.color).toBe('#f59e0b');
    expect(p.inEventWindow).toBe(true);
  });

  it('將較低優先序走廊排在前面，確保高風險紅色走廊疊在上層', () => {
    const pts = makeRoutePoints();
    const hov = makeAlert({ id: 'hov', bicycleImpact: 'unaffected', routeKm: 2, routeEndKm: 18 });
    const snow = makeAlert({ id: 'snow', bicycleImpact: 'prohibited', routeKm: 2, routeEndKm: 18 });
    const plan = buildRoadAlerts3dPlan([snow, hov], pts);
    expect(plan.corridors.map((c) => c.alert.id)).toEqual(['hov', 'snow']);
  });
});
