import { describe, expect, it } from 'vitest';
import { haversineM } from './geo.js';
import {
  TRAIL_GAP_MAX_M,
  TRAIL_GAP_MAX_MS,
  appendSnapshotToTrailHistory,
  buildRiderTrails,
  createRiderTrailBuilder,
  emptyTrailHistory,
  mergeReplayIntoTrailHistory,
  thinTrailSegment,
  trailHistoryFromReplay,
} from './riderTrails.js';
import type { ReplayLog, RiderState, RoomSnapshot } from './schemas.js';

// 沿北向每 ~111 m 移動 0.001 度緯度
const ptAtM = (meters: number, lngOffsetDeg = 0) => ({
  lat: 25.0 + meters / 111_320,
  lng: 121.5 + lngOffsetDeg,
});

function makeState(overrides: Partial<RiderState> & Pick<RiderState, 'riderId' | 'lat' | 'lng' | 'lastSeenAt'>): RiderState {
  return {
    eleM: null,
    headingDeg: null,
    speedKph: 30,
    routeDistM: null,
    riddenM: 500,
    hrBpm: null,
    powerW: null,
    powerEstimated: false,
    wPerKg: null,
    rank: 1,
    gapToLeaderM: 0,
    gapToLeaderS: 0,
    groupId: null,
    source: 'phone',
    online: true,
    ...overrides,
  };
}

function makeSnapshot(states: RiderState[], serverTime: number, rankingMode: 'free' | 'route' = 'free'): RoomSnapshot {
  return {
    eventId: 'ev1',
    status: 'live',
    serverTime,
    endsAt: serverTime + 3_600_000,
    riders: [],
    states,
    groups: [],
    rankingMode,
  };
}

describe('riderTrails', () => {
  it('merges historical ReplayLog and appends live RoomSnapshot points onto the tail', () => {
    const t0 = 1_700_000_000_000;
    const replay: ReplayLog = {
      version: 1,
      eventId: 'ev1',
      frames: [
        { t: t0, p: [['r1', ptAtM(400).lat, ptAtM(400).lng, null]] },
        { t: t0 + 10_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 20_000, p: [['r1', ptAtM(600).lat, ptAtM(600).lng, null]] },
      ],
    };

    let history = trailHistoryFromReplay(replay);

    // 舊時間點不會重複加入
    const stale = appendSnapshotToTrailHistory(
      history,
      makeSnapshot([makeState({ riderId: 'r1', ...ptAtM(550), lastSeenAt: t0 + 15_000 })], t0 + 25_000),
    );
    expect(stale.changed).toBe(false);

    // 新即時快照接在尾端
    const next1 = appendSnapshotToTrailHistory(
      history,
      makeSnapshot([makeState({ riderId: 'r1', ...ptAtM(700), lastSeenAt: t0 + 30_000 })], t0 + 30_000),
    );
    expect(next1.changed).toBe(true);
    history = next1.history;

    const next2 = appendSnapshotToTrailHistory(
      history,
      makeSnapshot(
        [
          makeState({ riderId: 'r1', ...ptAtM(800), lastSeenAt: t0 + 40_000 }),
          // 離線或暫停追蹤的車手不應接入
          makeState({ riderId: 'r2', ...ptAtM(500), lastSeenAt: t0 + 40_000, online: false }),
          makeState({ riderId: 'r3', ...ptAtM(500), lastSeenAt: t0 + 40_000, trackingPaused: true }),
        ],
        t0 + 40_000,
      ),
    );
    history = next2.history;

    const trails = buildRiderTrails({ history, rankingMode: 'free' });
    expect(trails).toHaveLength(1);
    expect(trails[0]!.riderId).toBe('r1');
    expect(trails[0]!.segments).toHaveLength(1);
    expect(trails[0]!.segments[0]!).toHaveLength(5);
    expect(trails[0]!.segments[0]![0]!.lat).toBeCloseTo(ptAtM(400).lat, 6);
    expect(trails[0]!.segments[0]!.at(-1)!.lat).toBeCloseTo(ptAtM(800).lat, 6);
  });

  it('preserves live snapshots that arrived before eventReplay finished loading', () => {
    const t0 = 1_700_000_000_000;
    let live = emptyTrailHistory('ev1');
    live = appendSnapshotToTrailHistory(
      live,
      makeSnapshot([makeState({ riderId: 'r1', ...ptAtM(700), lastSeenAt: t0 + 30_000 })], t0 + 30_000),
    ).history;
    live = appendSnapshotToTrailHistory(
      live,
      makeSnapshot([makeState({ riderId: 'r1', ...ptAtM(800), lastSeenAt: t0 + 40_000 })], t0 + 40_000),
    ).history;

    const replay: ReplayLog = {
      version: 1,
      eventId: 'ev1',
      frames: [
        { t: t0, p: [['r1', ptAtM(400).lat, ptAtM(400).lng, null]] },
        { t: t0 + 10_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 20_000, p: [['r1', ptAtM(600).lat, ptAtM(600).lng, null]] },
      ],
    };

    const merged = mergeReplayIntoTrailHistory(live, replay);
    const trails = buildRiderTrails({ history: merged, rankingMode: 'free' });
    expect(trails[0]!.segments[0]!).toHaveLength(5);
    expect(trails[0]!.segments[0]![0]!.lat).toBeCloseTo(ptAtM(400).lat, 6);
    expect(trails[0]!.segments[0]!.at(-1)!.lat).toBeCloseTo(ptAtM(800).lat, 6);
  });

  it('splits segments on long disconnect (> 2 min) or large spatial jump (> 1 km), without breaking during online stops', () => {
    const t0 = 1_700_000_000_000;
    let history = trailHistoryFromReplay({
      version: 1,
      eventId: 'ev1',
      frames: [
        // 段 1
        { t: t0, p: [['r1', ptAtM(400).lat, ptAtM(400).lng, null]] },
        { t: t0 + 10_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        // 線上停紅燈 3 分鐘（每 20 秒回報同點）：不應斷開
        { t: t0 + 30_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 60_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 90_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 120_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 150_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 180_000, p: [['r1', ptAtM(500).lat, ptAtM(500).lng, null]] },
        { t: t0 + 190_000, p: [['r1', ptAtM(600).lat, ptAtM(600).lng, null]] },
        // 真的斷線超過 2 分鐘 → 切出段 2
        { t: t0 + 190_000 + TRAIL_GAP_MAX_MS + 10_000, p: [['r1', ptAtM(800).lat, ptAtM(800).lng, null]] },
        { t: t0 + 190_000 + TRAIL_GAP_MAX_MS + 20_000, p: [['r1', ptAtM(900).lat, ptAtM(900).lng, null]] },
        // 短時間跳超過 1 km → 切出段 3
        { t: t0 + 190_000 + TRAIL_GAP_MAX_MS + 30_000, p: [['r1', ptAtM(900 + TRAIL_GAP_MAX_M + 200).lat, ptAtM(900).lng, null]] },
        { t: t0 + 190_000 + TRAIL_GAP_MAX_MS + 40_000, p: [['r1', ptAtM(900 + TRAIL_GAP_MAX_M + 300).lat, ptAtM(900).lng, null]] },
      ],
    });

    const trails = buildRiderTrails({ history, rankingMode: 'free' });
    expect(trails).toHaveLength(1);
    const segs = trails[0]!.segments;
    expect(segs).toHaveLength(3);
    // 段 1 合併了靜止點（400 → 500 → 600，共 3 點）
    expect(segs[0]!).toHaveLength(3);
    expect(segs[1]!).toHaveLength(2);
    expect(segs[2]!).toHaveLength(2);
  });

  it('thins long trails to at most maxPointsPerRider while preserving endpoints and corners', () => {
    const t0 = 1_700_000_000_000;
    const frames: ReplayLog['frames'] = [];
    // 2500 個點，中間在 1250 處做一個明顯大轉彎
    for (let i = 0; i < 2500; i++) {
      const p =
        i <= 1250
          ? ptAtM(400 + i * 20, 0)
          : ptAtM(400 + 1250 * 20, (i - 1250) * 0.0002);
      frames.push({ t: t0 + i * 5_000, p: [['r1', p.lat, p.lng, null]] });
    }
    const history = trailHistoryFromReplay({ version: 1, eventId: 'ev1', frames });

    const trails = buildRiderTrails({ history, rankingMode: 'free', maxPointsPerRider: 200 });
    expect(trails).toHaveLength(1);
    const seg = trails[0]!.segments[0]!;
    expect(seg.length).toBeLessThanOrEqual(200);
    expect(seg[0]!.lat).toBeCloseTo(ptAtM(400, 0).lat, 6);
    expect(seg.at(-1)!.lng).toBeCloseTo(ptAtM(400 + 1250 * 20, 1249 * 0.0002).lng, 6);
    // 轉角點（index 1250）垂直偏差最大，必須被保留
    const corner = ptAtM(400 + 1250 * 20, 0);
    expect(seg.some((p) => haversineM(p, corner) < 1)).toBe(true);
  });

  it('validates thinTrailSegment maxPoints', () => {
    expect(() => thinTrailSegment([ptAtM(0), ptAtM(100)], 1)).toThrow(RangeError);
    expect(() => thinTrailSegment([ptAtM(0), ptAtM(100)], 2.5)).toThrow(RangeError);
  });

  it('in route rankingMode draws only the off-route tail for riders currently off-route', () => {
    const t0 = 1_700_000_000_000;
    const replay: ReplayLog = {
      version: 1,
      eventId: 'ev1',
      frames: [
        // r1 一直在路線上
        // r2 先在路線上，後來偏離路線（routeDistM = null）
        // r3 曾經偏離路線，但後來回到路線上
        {
          t: t0,
          p: [
            ['r1', ptAtM(400).lat, ptAtM(400).lng, 400],
            ['r2', ptAtM(400).lat, ptAtM(400).lng, 400],
            ['r3', ptAtM(400).lat, ptAtM(400).lng, 400],
          ],
        },
        {
          t: t0 + 10_000,
          p: [
            ['r1', ptAtM(500).lat, ptAtM(500).lng, 500],
            ['r2', ptAtM(500).lat, ptAtM(500).lng, 500],
            ['r3', ptAtM(500, 0.005).lat, ptAtM(500, 0.005).lng, null],
          ],
        },
        {
          t: t0 + 20_000,
          p: [
            ['r1', ptAtM(600).lat, ptAtM(600).lng, 600],
            ['r2', ptAtM(600, 0.004).lat, ptAtM(600, 0.004).lng, null],
            ['r3', ptAtM(600, 0.005).lat, ptAtM(600, 0.005).lng, null],
          ],
        },
        {
          t: t0 + 30_000,
          p: [
            ['r1', ptAtM(700).lat, ptAtM(700).lng, 700],
            ['r2', ptAtM(700, 0.006).lat, ptAtM(700, 0.006).lng, null],
            ['r3', ptAtM(700).lat, ptAtM(700).lng, 700],
          ],
        },
      ],
    };

    const history = trailHistoryFromReplay(replay);
    const routeModeTrails = buildRiderTrails({ history, rankingMode: 'route' });
    expect(routeModeTrails.map((t) => t.riderId)).toEqual(['r2']);
    expect(routeModeTrails[0]!.segments).toHaveLength(1);
    // 只包含偏離後的兩個點（t0+20s、t0+30s），不含前面在路線上的點
    expect(routeModeTrails[0]!.segments[0]!).toHaveLength(2);
    expect(routeModeTrails[0]!.segments[0]![0]!.lng).toBeCloseTo(ptAtM(600, 0.004).lng, 6);

    // 切到 free 模式時，所有車手的完整軌跡都會畫出來
    const freeModeTrails = buildRiderTrails({ history, rankingMode: 'free' });
    expect(freeModeTrails.map((t) => t.riderId).sort()).toEqual(['r1', 'r2', 'r3']);
  });

  it('caps recent distance on mobile (maxRecentDistM) and clips replay upToTime', () => {
    const t0 = 1_700_000_000_000;
    const frames: ReplayLog['frames'] = [];
    // 每步 100 m，共 20 km（201 點）
    for (let i = 0; i <= 200; i++) {
      const p = ptAtM(400 + i * 100);
      frames.push({ t: t0 + i * 10_000, p: [['r1', p.lat, p.lng, null]] });
    }
    const history = trailHistoryFromReplay({ version: 1, eventId: 'ev1', frames });

    const mobileTrails = buildRiderTrails({
      history,
      rankingMode: 'free',
      maxRecentDistM: 5_000,
    });
    const seg = mobileTrails[0]!.segments[0]!;
    let totalM = 0;
    for (let i = 1; i < seg.length; i++) totalM += haversineM(seg[i - 1]!, seg[i]!);
    expect(totalM).toBeLessThanOrEqual(5_000);
    expect(totalM).toBeGreaterThanOrEqual(4_800);
    expect(seg.at(-1)!.lat).toBeCloseTo(ptAtM(400 + 20_000).lat, 6);

    // 重播時間裁切到第 10 步（t0 + 100_000）
    const replayTrails = buildRiderTrails({
      history,
      rankingMode: 'free',
      upToTime: t0 + 100_000,
    });
    expect(replayTrails[0]!.segments[0]!).toHaveLength(11);
    expect(replayTrails[0]!.segments[0]!.at(-1)!.lat).toBeCloseTo(ptAtM(1_400).lat, 6);
  });

  it('respects privacy-masked inputs: points within 300m of start never appear and privacy-frozen snapshots do not emit fake segments', () => {
    const t0 = 1_700_000_000_000;
    const startOrigin = ptAtM(0);
    // 模擬 server 已經過濾起點 300 m 後的 eventReplay（只有 > 300 m 的點）
    const maskedReplay: ReplayLog = {
      version: 1,
      eventId: 'ev1',
      frames: [
        { t: t0 + 35_000, p: [['r1', ptAtM(350).lat, ptAtM(350).lng, null]] },
        { t: t0 + 45_000, p: [['r1', ptAtM(450).lat, ptAtM(450).lng, null]] },
      ],
    };

    let history = trailHistoryFromReplay(maskedReplay);

    // 模擬車手進入自訂隱私區：server 快照凍結在最後公開點與同一 lastSeenAt
    const frozenAt = t0 + 45_000;
    const frozenRes = appendSnapshotToTrailHistory(
      history,
      makeSnapshot(
        [makeState({ riderId: 'r1', ...ptAtM(450), lastSeenAt: frozenAt })],
        t0 + 120_000,
      ),
    );
    expect(frozenRes.changed).toBe(false);

    // 車手離開自訂隱私區（相距超過 1 km 或超過 2 分鐘）後恢復公開位置
    const emerged1 = appendSnapshotToTrailHistory(
      history,
      makeSnapshot([makeState({ riderId: 'r1', ...ptAtM(1_600), lastSeenAt: t0 + 200_000 })], t0 + 200_000),
    );
    history = emerged1.history;
    const emerged2 = appendSnapshotToTrailHistory(
      history,
      makeSnapshot([makeState({ riderId: 'r1', ...ptAtM(1_700), lastSeenAt: t0 + 210_000 })], t0 + 210_000),
    );
    history = emerged2.history;

    const trails = buildRiderTrails({ history, rankingMode: 'free' });
    expect(trails).toHaveLength(1);
    // 跨過隱私區不以假直線相連
    expect(trails[0]!.segments).toHaveLength(2);
    // 所有點都距起點 > 300 m
    for (const seg of trails[0]!.segments) {
      for (const p of seg) {
        expect(haversineM(startOrigin, p)).toBeGreaterThan(300);
      }
    }
  });
});

describe('incremental rider trails', () => {
  it.each(['free', 'route'] as const)('matches full %s builds across gaps, stops, trimming, rerouting and replay seeks', (rankingMode) => {
    const options = { rankingMode, maxPointsPerRider: 5, maxRecentDistM: 500 };
    const build = createRiderTrailBuilder(options);
    const history = emptyTrailHistory('ev1');
    let t = 0;
    for (const m of [0, 80, 160, 160, 240, 320, 400, 480, 560, 640, 1800, 1880, 1960, 2040, 2120, 2200, 2280]) {
      t += m === 2040 ? TRAIL_GAP_MAX_MS + 1 : 30_000;
      const sample = { ...ptAtM(m), t, routeDistM: m === 80 || m === 2120 ? m : null };
      history.byRider.r1 = [...(history.byRider.r1 ?? []), sample];
      expect(build(history)).toEqual(buildRiderTrails({ ...options, history }));
    }
    for (const upToTime of [t - 150_000, 30_000, 210_000, 270_000, t, null]) {
      expect(build(history, upToTime)).toEqual(buildRiderTrails({ ...options, history, upToTime }));
    }
  });

  it('reuses only unchanged riders and drops points removed by a privacy refresh', () => {
    const build = createRiderTrailBuilder({ rankingMode: 'free' });
    const samples = [0, 100, 200, 300].map((m) => ({ ...ptAtM(m), t: m, routeDistM: null }));
    const before = build({ eventId: 'ev1', byRider: { a: samples, b: samples } });
    const masked = samples.filter((_, i) => i !== 1);
    const after = build({ eventId: 'ev1', byRider: { a: masked, b: samples } });
    expect(after[1]).toBe(before[1]);
    expect(after[0]!.segments).toEqual([[ptAtM(0), ptAtM(200), ptAtM(300)]]);
    expect(before[0]!.segments[0]).toHaveLength(4);
    expect(build(emptyTrailHistory('ev2'))).toEqual([]);
  });
});
