import { describe, expect, it } from 'vitest';
import {
  buildRecapMapRiderTrails,
  DERIVED_ROUTE_MIN_LENGTH_M,
  deriveVideoRoute,
  type DerivedRouteTrackPoint,
} from './recapDerivedRoute.js';
import { RecapMapLayer } from './recapMap3d.js';

/** 沿緯度 25.0 往東產生均勻間距軌跡點（1 度經度在 25°N 約 100.9 km，0.001 度 ≈ 100.9 m） */
function makeEastTrack(count: number, stepDeg = 0.001, startT = 1_000_000, stepMs = 5_000, lat = 25.0): DerivedRouteTrackPoint[] {
  return Array.from({ length: count }, (_, i) => ({
    t: startT + i * stepMs,
    lat,
    lng: 121.5 + i * stepDeg,
  }));
}

describe('deriveVideoRoute', () => {
  it('group mode picks leader track when leaderRiderId has a valid track', () => {
    const res = deriveVideoRoute({
      riderId: null,
      leaderRiderId: 'leader',
      tracks: [
        { riderId: 'far', points: makeEastTrack(20) }, // ~1.9 km
        { riderId: 'leader', points: makeEastTrack(6, 0.001, 1_000_000, 5_000, 25.01) }, // ~500 m
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.sourceRiderId).toBe('leader');
    expect(res.sourceReason).toBe('leader');
    expect(res.points.length).toBe(6);
    expect(res.points[0]!.distM).toBe(0);
    expect(res.points[0]!.lat).toBe(25.01);
    expect(res.totalLengthM).toBeGreaterThan(450);
  });

  it('group mode falls back to the farthest rider when leaderRiderId is null or leader track is insufficient', () => {
    const noLeader = deriveVideoRoute({
      riderId: null,
      leaderRiderId: null,
      tracks: [
        { riderId: 'short', points: makeEastTrack(4) },
        { riderId: 'long', points: makeEastTrack(15) },
        { riderId: 'mid', points: makeEastTrack(8) },
      ],
    });
    expect(noLeader.ok).toBe(true);
    if (noLeader.ok) {
      expect(noLeader.sourceRiderId).toBe('long');
      expect(noLeader.sourceReason).toBe('farthest');
    }

    // 領騎人只有 1 點（無效）→ 退回騎最遠的人
    const weakLeader = deriveVideoRoute({
      riderId: null,
      leaderRiderId: 'leader',
      tracks: [
        { riderId: 'leader', points: makeEastTrack(1) },
        { riderId: 'r2', points: makeEastTrack(10) },
      ],
    });
    expect(weakLeader.ok).toBe(true);
    if (weakLeader.ok) {
      expect(weakLeader.sourceRiderId).toBe('r2');
      expect(weakLeader.sourceReason).toBe('farthest');
    }
  });

  it('personal mode uses only the requested rider track and fails cleanly when missing or too short', () => {
    const okRes = deriveVideoRoute({
      riderId: 'r2',
      leaderRiderId: 'r1',
      tracks: [
        { riderId: 'r1', points: makeEastTrack(20, 0.001, 1_000_000, 5_000, 25.0) },
        { riderId: 'r2', points: makeEastTrack(8, 0.001, 1_000_000, 5_000, 25.02) },
      ],
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.sourceRiderId).toBe('r2');
      expect(okRes.sourceReason).toBe('personal');
      expect(okRes.points[0]!.lat).toBe(25.02);
    }

    const missing = deriveVideoRoute({
      riderId: 'ghost',
      leaderRiderId: 'r1',
      tracks: [{ riderId: 'r1', points: makeEastTrack(20) }],
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe('rider_track_missing');
      expect(missing.message).toContain('軌跡');
    }
  });

  it('returns clear error when points are fewer than 2 or total length is shorter than minimum', () => {
    const singlePoint = deriveVideoRoute({
      riderId: null,
      leaderRiderId: null,
      tracks: [{ riderId: 'r1', points: makeEastTrack(1) }],
    });
    expect(singlePoint.ok).toBe(false);
    if (!singlePoint.ok) expect(singlePoint.code).toBe('insufficient_track');

    // 總長約 20 m < DERIVED_ROUTE_MIN_LENGTH_M (100 m)
    const tooShort = deriveVideoRoute({
      riderId: 'r1',
      leaderRiderId: null,
      tracks: [{ riderId: 'r1', points: makeEastTrack(3, 0.0001) }],
    });
    expect(tooShort.ok).toBe(false);
    if (!tooShort.ok) {
      expect(tooShort.code).toBe('insufficient_track');
      expect(DERIVED_ROUTE_MIN_LENGTH_M).toBe(100);
    }
  });
});

describe('buildRecapMapRiderTrails', () => {
  it('splits segments across time and distance gaps without adding jump distance, and enforces maxPointsPerRider', () => {
    const seg1 = makeEastTrack(6, 0.001, 1_000_000, 5_000);
    // 5 分鐘斷訊 + 2 km 隱私跳距
    const seg2 = makeEastTrack(6, 0.001, 1_400_000, 5_000, 25.03);
    const trails = buildRecapMapRiderTrails([{ riderId: 'r1', points: [...seg1, ...seg2] }], {
      maxPointsPerRider: 8,
    });
    expect(trails).toHaveLength(1);
    const r1 = trails[0]!;
    expect(r1.segments).toHaveLength(2);
    const totalPts = r1.segments.reduce((s, seg) => s + seg.length, 0);
    expect(totalPts).toBeLessThanOrEqual(8);
    // 跨缺口不計入跳躍距離：seg2 起點 distM 等於 seg1 尾端 distM
    const seg1End = r1.segments[0]![r1.segments[0]!.length - 1]!;
    const seg2Start = r1.segments[1]![0]!;
    expect(seg2Start.distM).toBe(seg1End.distM);

    // 驗證新欄位符合 RecapMapLayer Zod schema（且舊格式省略 riderTrails 仍通過）
    expect(
      RecapMapLayer.safeParse({
        buildings: [],
        areas: [],
        roads: [],
        truncated: false,
        attributions: [],
        riderTrails: trails,
      }).success,
    ).toBe(true);
    expect(
      RecapMapLayer.safeParse({
        buildings: [],
        areas: [],
        roads: [],
        truncated: false,
        attributions: [],
      }).success,
    ).toBe(true);
  });
});
