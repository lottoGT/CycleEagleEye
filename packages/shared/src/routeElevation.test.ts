import { describe, expect, it } from 'vitest';
import type { RoutePoint } from './schemas.js';
import {
  buildRoutePoints,
  cumulativeElevationGain,
  despikeElevation,
  elevationGainAtDist,
  elevationGainLoss,
  interpolateElevationSpans,
  routeStats,
  sampleCumulativeGainAtDist,
  type ElevationSpan,
} from './routeStats.js';
import suhuaRoute from './fixtures/suhua-route.json' with { type: 'json' };
import suhuaTunnels from './fixtures/suhua-tunnels.json' with { type: 'json' };
import puliWuling from '../../../apps/web/src/features/god-eye/fixtures/puli-wuling.json' with { type: 'json' };
import yangmingshan from '../../../apps/video/src/toon/fixtures/yangmingshan.json' with { type: 'json' };

/** 沿經線往北，每點相距約 stepM 公尺 */
function makeLine(eles: (number | null)[], stepM = 100): RoutePoint[] {
  const dLat = stepM / 111_195;
  return buildRoutePoints(eles.map((eleM, i) => ({ lat: 24 + i * dLat, lng: 121, eleM })));
}

describe('interpolateElevationSpans', () => {
  it('linearly interpolates a single span between outside portals without mutating input', () => {
    // distM: 0, 100, 200, 300, 400
    // 隧道 [100, 300]，左右洞口為 idx 0 (100m) 與 idx 4 (140m)
    const raw = makeLine([100, 300, 450, 320, 140], 100);
    const snapshot = raw.map((p) => ({ ...p }));
    const out = interpolateElevationSpans(raw, [{ startM: 95, endM: 305 }]);

    expect(out).not.toBe(raw);
    expect(raw).toEqual(snapshot);
    expect(out.map((p) => p.eleM)).toEqual([100, 110, 120, 130, 140]);
    // 坡度應已重算（穩定 +10%）
    expect(out[2]!.gradePct).toBeCloseTo(10, 0);
  });

  it('merges adjacent and overlapping spans before interpolating', () => {
    // distM: 0, 100, 200, 300, 400, 500
    const raw = makeLine([100, 300, 400, 350, 500, 150], 100);
    // 重疊 [90, 250] + [200, 310]，相鄰 [310, 410]
    const out = interpolateElevationSpans(raw, [
      { startM: 200, endM: 310 },
      { startM: 310, endM: 410 },
      { startM: 90, endM: 250 },
    ]);

    expect(out.map((p) => p.eleM)).toEqual([100, 110, 120, 130, 140, 150]);
  });

  it('keeps the entire span unchanged when either portal is null or missing', () => {
    // 左洞口全是 null
    const leftNull = makeLine([null, 300, 400, 300, 100], 100);
    expect(interpolateElevationSpans(leftNull, [{ startM: 95, endM: 305 }]).map((p) => p.eleM)).toEqual([
      null,
      300,
      400,
      300,
      100,
    ]);

    // 右洞口全是 null
    const rightNull = makeLine([100, 300, 400, 300, null], 100);
    expect(interpolateElevationSpans(rightNull, [{ startM: 95, endM: 305 }]).map((p) => p.eleM)).toEqual([
      100,
      300,
      400,
      300,
      null,
    ]);

    // 隧道從路線起點開始（沒有左洞口）
    const atStart = makeLine([300, 400, 100, 110], 100);
    expect(interpolateElevationSpans(atStart, [{ startM: 0, endM: 105 }]).map((p) => p.eleM)).toEqual([
      300,
      400,
      100,
      110,
    ]);

    // 隧道到路線終點結束（沒有右洞口）
    const atEnd = makeLine([100, 110, 400, 300], 100);
    expect(interpolateElevationSpans(atEnd, [{ startM: 195, endM: 305 }]).map((p) => p.eleM)).toEqual([
      100,
      110,
      400,
      300,
    ]);
  });

  it('uses the nearest non-null point outside the span and preserves interior nulls', () => {
    // distM: 0(100), 100(null), 200(500), 300(null), 400(500), 500(150)
    const raw = makeLine([100, null, 500, null, 500, 150], 100);
    const out = interpolateElevationSpans(raw, [{ startM: 195, endM: 405 }]);
    expect(out.map((p) => p.eleM)).toEqual([100, null, 120, null, 140, 150]);
  });
});

describe('despikeElevation', () => {
  it('removes single-point spikes and cliff humps without mutating input', () => {
    // 每 20 m 一點，第 10–12 點突然飆上懸崖 +80 m 再掉回（>50% 假坡）
    const eles = Array.from({ length: 25 }, (_, i) => {
      const base = 100 + i * 1; // 穩定 5% 緩坡
      if (i >= 10 && i <= 12) return base + 80;
      return base;
    });
    const raw = makeLine(eles, 20);
    const snapshot = raw.map((p) => ({ ...p }));
    const out = despikeElevation(raw);

    expect(out).not.toBe(raw);
    expect(raw).toEqual(snapshot);
    expect(routeStats(out).ascentM).toBeLessThan(routeStats(raw).ascentM);
    // 原本懸崖假跳點已被平滑回接近基準高度
    expect(Math.abs(out[11]!.eleM! - 111)).toBeLessThan(5);
  });

  it('preserves null elevations and handles start/end spikes safely', () => {
    const allNull = makeLine([null, null, null, null, null], 50);
    expect(despikeElevation(allNull).every((p) => p.eleM === null && p.gradePct === 0)).toBe(true);

    // 起點異常高點不應拖垮整條路線
    const startSpike = makeLine([500, 100, 102, 104, 106, 108], 100);
    const cleaned = despikeElevation(startSpike);
    expect(cleaned[0]!.eleM).toBe(100);
    expect(cleaned[5]!.eleM).toBe(108);
  });

  it('does not flatten real steep climbs (Puli-Wuling and Yangmingshan within ±5%)', () => {
    const wuling = puliWuling as { points: RoutePoint[]; ascentM: number };
    const wulingCleaned = despikeElevation(wuling.points);
    const wulingStats = routeStats(wulingCleaned);
    const wulingErrPct = Math.abs(wulingStats.ascentM - wuling.ascentM) / wuling.ascentM;
    expect(wulingErrPct).toBeLessThanOrEqual(0.05);

    const yms = yangmingshan as { route: Array<{ eleM: number; segmentDistM: number }> };
    const ymsPoints: RoutePoint[] = yms.route.map((p) => ({
      lat: 25.15,
      lng: 121.56,
      eleM: p.eleM,
      distM: p.segmentDistM,
      gradePct: 0,
    }));
    const ymsBefore = routeStats(ymsPoints).ascentM;
    const ymsAfter = routeStats(despikeElevation(ymsPoints)).ascentM;
    const ymsErrPct = Math.abs(ymsAfter - ymsBefore) / ymsBefore;
    expect(ymsErrPct).toBeLessThanOrEqual(0.05);
  });
});

describe('Suhua fixture: tunnel interpolation + despike', () => {
  const routeFixture = suhuaRoute as { points: RoutePoint[] };
  const tunnelFixture = suhuaTunnels as { spans: Array<ElevationSpan & { name: string | null }> };

  it('reduces 0-70 km ascent significantly and makes tunnel profiles linear', () => {
    const raw = routeFixture.points;
    const afterTunnels = interpolateElevationSpans(raw, tunnelFixture.spans);
    const cleaned = despikeElevation(afterTunnels);

    const before70 = elevationGainLoss(raw.filter((p) => p.distM <= 70_000)).ascentM;
    const after70 = elevationGainLoss(cleaned.filter((p) => p.distM <= 70_000)).ascentM;
    // 0–70 km 蘇花懸崖與隧道段爬升應明顯下降（降幅 > 15%）
    expect(after70).toBeLessThan(before70 * 0.85);
    expect(routeStats(cleaned).ascentM).toBeLessThan(routeStats(raw).ascentM);

    // 隧道內插後（例如仁水隧道 60.9–63.86 km、觀音隧道 32.07–39.90 km）為平滑斜線
    for (const targetName of ['仁水隧道', '觀音隧道', '匯德隧道']) {
      const span = tunnelFixture.spans.find((s) => s.name === targetName);
      expect(span).toBeDefined();
      const inside = afterTunnels.filter((p) => p.distM >= span!.startM && p.distM <= span!.endM && p.eleM !== null);
      expect(inside.length).toBeGreaterThanOrEqual(3);
      const first = inside[0]!;
      const last = inside[inside.length - 1]!;
      const dSpan = last.distM - first.distM;
      for (const p of inside) {
        const expected = first.eleM! + ((last.eleM! - first.eleM!) * (p.distM - first.distM)) / dSpan;
        expect(Math.abs(p.eleM! - expected)).toBeLessThanOrEqual(0.2);
      }
    }
  });
});

describe('cumulativeElevationGain & elevationGainAtDist', () => {
  it('matches elevationGainLoss exactly at the end of the route and is monotonic', () => {
    const pts = (suhuaRoute as { points: RoutePoint[] }).points;
    const cum = cumulativeElevationGain(pts);
    expect(cum).toHaveLength(pts.length);
    for (let i = 1; i < cum.length; i++) {
      expect(cum[i]!).toBeGreaterThanOrEqual(cum[i - 1]!);
    }
    const total = elevationGainLoss(pts).ascentM;
    expect(Math.round(cum[cum.length - 1]!)).toBe(total);
    expect(Math.round(elevationGainAtDist(pts, pts[pts.length - 1]!.distM)!)).toBe(total);
    expect(Math.round(sampleCumulativeGainAtDist(pts, cum, pts[pts.length - 1]!.distM))).toBe(total);
  });

  it('returns null when route has no elevation and interpolates smoothly between vertices', () => {
    expect(elevationGainAtDist(makeLine([null, null, null], 100), 150)).toBeNull();
    const ramp = makeLine([0, 50], 1000);
    expect(elevationGainAtDist(ramp, 0)).toBe(0);
    expect(elevationGainAtDist(ramp, 500)).toBeCloseTo(25, 1);
    expect(elevationGainAtDist(ramp, 1000)).toBe(50);
  });
});
