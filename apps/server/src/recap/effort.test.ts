import { describe, expect, it } from 'vitest';
import { routeStats, type RoutePoint } from '@cgel/shared';
import {
  RECAP_MAX_SAMPLE_GAP_MS,
  bestPowers,
  computeEffort,
  deviceGain,
  movingTimeMs,
  powerSegments,
  powerSourceOfBestWindows,
  powerSourceOf,
  routeGainTo,
  type EffortSample,
} from './effort.js';

const sec = (n: number) => n * 1000;
const p = (t: number, powerW: number | null) => ({ t, powerW });
const run = (from: number, to: number, w: number) => Array.from({ length: to - from + 1 }, (_, i) => p(sec(from + i), w));

describe('bestPowers', () => {
  it('constant power gives the same value for every window that fits', () => {
    const best = bestPowers(run(0, 1300, 200));
    expect(best).toEqual({ '60': 200, '180': 200, '300': 200, '1200': 200 });
  });

  it('finds the max sliding average, not the overall average', () => {
    // 前 300 秒 100 W，後 100 秒 300 W
    const samples = [...run(0, 299, 100), ...run(300, 399, 300)];
    const best = bestPowers(samples);
    expect(best['60']).toBe(300);
    expect(best['180']).toBe(Math.round((100 * 80 + 300 * 100) / 180));
    expect(best['300']).toBe(Math.round((100 * 200 + 300 * 100) / 300));
    expect(best['1200']).toBeNull();
  });

  it('resamples to 1 Hz holding the previous value (sparse samples)', () => {
    // 每 10 秒一筆：0 秒 100 W、10 秒 200 W …，到 120 秒共 13 筆；60 秒視窗落在 200 W 的區段
    const samples = Array.from({ length: 13 }, (_, i) => p(sec(i * 10), i === 0 ? 100 : 200));
    const best = bestPowers(samples);
    expect(best['60']).toBe(200);
    expect(best['180']).toBeNull();
  });

  it('does not bridge a gap longer than 30 s: windows never span the gap', () => {
    // 兩段各 40 秒，中間空 60 秒；總長超過 60 秒但沒有單一連續段達 60 秒
    const samples = [...run(0, 39, 400), ...run(100, 139, 400)];
    expect(bestPowers(samples)['60']).toBeNull();
    // 同樣的資料沒有空檔就算得出來
    expect(bestPowers(run(0, 139, 400))['60']).toBe(400);
  });

  it('a gap of exactly 30 s is still bridged, 31 s is not', () => {
    const near = [...run(0, 40, 100), ...run(40 + RECAP_MAX_SAMPLE_GAP_MS / 1000, 100, 100)];
    expect(powerSegments(near)).toHaveLength(1);
    const far = [...run(0, 40, 100), ...run(40 + RECAP_MAX_SAMPLE_GAP_MS / 1000 + 1, 100, 100)];
    expect(powerSegments(far)).toHaveLength(2);
  });

  it('is null when the data is shorter than the window, and for no data', () => {
    expect(bestPowers(run(0, 58, 300))['60']).toBeNull();
    expect(bestPowers(run(0, 59, 300))['60']).toBe(300);
    expect(bestPowers([])).toEqual({ '60': null, '180': null, '300': null, '1200': null });
    expect(bestPowers([p(0, null), p(sec(1), null)])['60']).toBeNull();
  });
});

describe('powerSourceOfBestWindows（T-29-11：看實際列出的最佳視窗）', () => {
  const sec = (n: number) => 1_800_000_000_000 + n * 1000;
  it('整場只有幾秒估算值、不在最佳視窗裡 → meter；在最佳視窗裡 → mixed；全估算 → estimated', () => {
    const base = Array.from({ length: 1300 }, (_, i) => ({ t: sec(i), powerW: 300 as number | null, powerEstimated: false }));
    const early = base.map((x, i) => (i < 5 ? { ...x, powerW: 50, powerEstimated: true } : x));
    expect(powerSourceOfBestWindows(early)).toBe('meter');
    const inside = base.map((x, i) => (i === 600 ? { ...x, powerEstimated: true } : x));
    expect(powerSourceOfBestWindows(inside)).toBe('mixed');
    expect(powerSourceOfBestWindows(base.map((x) => ({ ...x, powerEstimated: true })))).toBe('estimated');
    expect(powerSourceOfBestWindows([])).toBe('none');
  });
});

describe('powerSourceOf', () => {
  const s = (powerW: number | null, powerEstimated: boolean) => ({ powerW, powerEstimated });
  it('classifies meter / estimated / mixed / none', () => {
    expect(powerSourceOf([s(200, false), s(210, false)])).toBe('meter');
    expect(powerSourceOf([s(200, true), s(null, false)])).toBe('estimated');
    expect(powerSourceOf([s(200, false), s(150, true)])).toBe('mixed');
    expect(powerSourceOf([s(null, false)])).toBe('none');
    expect(powerSourceOf([])).toBe('none');
  });
});

describe('movingTimeMs', () => {
  const v = (t: number, speedKph: number | null) => ({ t: sec(t), speedKph });
  it('counts only intervals at or above the moving threshold', () => {
    // 0→10 騎 10 秒、10→20 停 10 秒（速度 0）、20→30 騎 10 秒
    expect(movingTimeMs([v(0, 20), v(10, 20), v(20, 0), v(30, 25)])).toBe(sec(20));
  });
  it('skips intervals over the gap limit (signal loss)', () => {
    expect(movingTimeMs([v(0, 20), v(10, 20), v(100, 20), v(110, 20)])).toBe(sec(20));
  });
  it('is null without speeds or with fewer than two samples', () => {
    expect(movingTimeMs([v(0, null), v(10, null)])).toBeNull();
    expect(movingTimeMs([v(0, 20)])).toBeNull();
  });
});

describe('elevation gain', () => {
  const pts = (eles: (number | null)[]): RoutePoint[] =>
    eles.map((eleM, i) => ({ lat: 25, lng: 121, eleM, distM: i * 100, gradePct: 0 }));
  it('sums route profile climbs with 10 m hysteresis matching routeStats and interpolates between points', () => {
    const route = pts([0, 20, 5, 35]); // 爬 20、降 15（超過 10 m 遲滯）、爬 30
    expect(routeGainTo(route, 100)).toBe(20);
    expect(routeGainTo(route, 200)).toBe(20);
    expect(routeGainTo(route, 250)).toBe(35); // 20 → 50 內插一半
    expect(routeGainTo(route, 9999)).toBe(routeStats(route).ascentM);
    expect(routeGainTo(route, 9999)).toBe(50);

    // 小於 10 m 遲滯的微幅抖動（10 → 5）不重複累加，與 routeStats 一致
    const noisy = pts([0, 10, 5, 25]);
    expect(routeGainTo(noisy, 9999)).toBe(routeStats(noisy).ascentM);
    expect(routeGainTo(noisy, 9999)).toBe(25);
  });
  it('is null when the profile has no elevation', () => {
    expect(routeGainTo(pts([null, null, null]), 200)).toBeNull();
  });
  it('device elevation ignores noise below the hysteresis', () => {
    const e = (eleM: number | null) => ({ eleM });
    expect(deviceGain([e(100), e(101), e(100.5), e(102), e(100)])).toBe(0);
    expect(deviceGain([e(100), e(110), e(105), e(120)])).toBe(25);
    expect(deviceGain([e(null), e(null)])).toBeNull();
  });
});

describe('computeEffort', () => {
  const route: RoutePoint[] = [
    { lat: 25, lng: 121, eleM: 0, distM: 0, gradePct: 0 },
    { lat: 25, lng: 121.01, eleM: 50, distM: 1000, gradePct: 5 },
  ];
  const sample = (t: number, over: Partial<EffortSample> = {}): EffortSample => ({
    t: sec(t),
    powerW: null,
    powerEstimated: false,
    speedKph: 30,
    routeDistM: null,
    riddenM: 0,
    eleM: null,
    ...over,
  });

  it('route ride: farthest route distance, profile gain, ridden-distance speed', () => {
    const samples = [
      sample(0, { routeDistM: 0, riddenM: 0 }),
      sample(15, { routeDistM: 500, riddenM: 150 }),
      sample(30, { routeDistM: 400, riddenM: 170 }), // 掉頭，最遠仍是 500
    ];
    const e = computeEffort({ riderId: 'r', samples, route, finishedAt: null, finishRank: null });
    expect(e.distanceM).toBe(500);
    expect(e.elevationGainM).toBe(25);
    expect(e.elapsedMs).toBe(sec(30));
    expect(e.movingMs).toBe(sec(30));
    expect(e.avgMovingSpeedKph).toBe(20.4); // 170 m / 30 s
    expect(e.powerSource).toBe('none');
  });

  it('free ride: cumulative ridden distance and device elevation; no data stays null', () => {
    const samples = [
      sample(0, { riddenM: 0, eleM: 10 }),
      sample(30, { riddenM: 300, eleM: 30 }),
    ];
    const e = computeEffort({ riderId: 'r', samples, route: null, finishedAt: null, finishRank: null });
    expect(e.distanceM).toBe(300);
    expect(e.elevationGainM).toBe(20);

    const none = computeEffort({
      riderId: 'r',
      samples: [sample(0, { speedKph: null }), sample(30, { speedKph: null })],
      route: null,
      finishedAt: null,
      finishRank: null,
    });
    expect(none.elevationGainM).toBeNull();
    expect(none.movingMs).toBeNull();
    expect(none.avgMovingSpeedKph).toBeNull();
  });

  it('falls back to the route distance for average speed when no ridden distance was accumulated', () => {
    const samples = [sample(0, { routeDistM: 0 }), sample(20, { routeDistM: 200 })];
    const e = computeEffort({ riderId: 'r', samples, route, finishedAt: null, finishRank: null });
    expect(e.avgMovingSpeedKph).toBe(36); // 200 m / 20 s
  });

  it('no samples at all gives nulls and powerSource none', () => {
    const e = computeEffort({ riderId: 'r', samples: [], route, finishedAt: null, finishRank: null });
    expect(e).toMatchObject({ distanceM: null, elapsedMs: null, powerSource: 'none' });
  });
});
