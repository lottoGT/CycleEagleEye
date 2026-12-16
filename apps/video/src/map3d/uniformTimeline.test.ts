import type { RecapScene } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { sampleRiderTrackAtTime, type AdaptedPaintedScene, type AdaptedRiderTrack, type AdaptedRiderTrackPoint } from '../painted/sceneAdapter.js';
import { computeSubjectStepStats } from './timelineMetrics.js';
import { buildMap3dTimeline, buildProgressCurve, progressAtTime, timeAtProgress } from './uniformTimeline.js';

const T0 = 1_700_000_000_000;
const FPS = 30;

/** [秒, 里程 m] 折線 → 車手軌跡 */
function rider(id: string, pts: Array<[number, number]>, extra: Partial<AdaptedRiderTrack> = {}): AdaptedRiderTrack {
  const points: AdaptedRiderTrackPoint[] = pts.map(([s, d]) => ({ t: T0 + s * 1000, x: 0, z: d, distM: d, powerW: null, powerEstimated: false }));
  return {
    riderId: id,
    name: id,
    color: '#fff',
    lateralOffsetM: 0,
    baseCadenceRpm: 80,
    phaseOffsetRad: 0,
    trackEndsAt: null,
    pauseGapThresholdMs: 180_000,
    points,
    ...extra,
  };
}

function fakeScene(riders: AdaptedRiderTrack[], totalRouteDistM: number, leaderRiderId: string | null = null): { scene: RecapScene; adapted: AdaptedPaintedScene } {
  const end = Math.max(...riders.map((r) => r.points[r.points.length - 1]!.t));
  const adapted = { riders, totalRouteDistM, activityStartMs: T0, activityEndMs: end, leaderRiderId, peaks: [] } as unknown as AdaptedPaintedScene;
  return { scene: { places: [] } as unknown as RecapScene, adapted };
}

/** 一位在 8 m/s 騎、第 100–160 秒紅燈停住、之後 10 m/s 的車手（總長 ≈ 3000 m） */
function stopAndGo(id = 'A'): AdaptedRiderTrack {
  const pts: Array<[number, number]> = [];
  let d = 0;
  for (let s = 0; s <= 100; s += 5) pts.push([s, (d = s * 8)]);
  for (let s = 105; s <= 160; s += 5) pts.push([s, d]); // 停住
  for (let s = 165; s <= 400; s += 5) pts.push([s, (d += 50)]); // 10 m/s
  return rider(id, pts);
}

/** 跟拍期間每格該車手的里程（直接取軌跡，不經 evaluateSceneRidersAtVideoMs 的平滑核） */
function followFrames(tl: ReturnType<typeof buildMap3dTimeline>, r: AdaptedRiderTrack) {
  const ride = tl.segments.find((s) => s.kind === 'ride')!;
  const out: Array<{ frame: number; t: number; dist: number }> = [];
  for (let f = ride.startFrame; f <= tl.arrivalFrame; f++) {
    const t = tl.activityTimeAtVideoMs((f / FPS) * 1000);
    out.push({ frame: f, t, dist: sampleRiderTrackAtTime(r, t).distM });
  }
  return out;
}

describe('等速時間軸：跟拍對象每格前進距離', () => {
  const a = stopAndGo();
  const { scene, adapted } = fakeScene([a], 3000);
  const tl = buildMap3dTimeline(scene, FPS, adapted, {});
  const frames = followFrames(tl, a);
  const steps = frames.slice(1).map((f, i) => f.dist - frames[i]!.dist);

  it('相鄰格里程差的變異係數 < 5%（變速與停等的資料）', () => {
    const st = computeSubjectStepStats(steps);
    expect(st.cv).toBeLessThan(0.05);
    expect(st.negative).toBe(0);
    expect(st.min).toBeGreaterThan(st.mean * 0.9);
    expect(st.max).toBeLessThan(st.mean * 1.1);
  });

  it('整段從第一格到最後一格涵蓋全部里程，活動時間單調不減', () => {
    expect(frames[0]!.dist).toBeCloseTo(0, 3);
    expect(frames[frames.length - 1]!.dist).toBeCloseTo(a.points[a.points.length - 1]!.distM, 0);
    for (let i = 1; i < frames.length; i++) expect(frames[i]!.t).toBeGreaterThanOrEqual(frames[i - 1]!.t);
  });

  it('靜止段（第 100–160 秒）被跳過：沒有任何一格落在其中', () => {
    const inStop = frames.filter((f) => f.t > T0 + 101_000 && f.t < T0 + 159_000);
    expect(inStop).toHaveLength(0);
    // 跨過停等的那一格，活動時間確實跳了約 60 秒
    const maxJump = Math.max(...frames.slice(1).map((f, i) => f.t - frames[i]!.t));
    expect(maxJump).toBeGreaterThan(55_000);
  });

  it('騎乘與接近終點段之外：片頭停在起點，終點慶祝停在抵達時刻', () => {
    const intro = tl.segments.find((s) => s.kind === 'intro')!;
    const finish = tl.segments.find((s) => s.kind === 'finish')!;
    expect(tl.activityTimeAtVideoMs(0)).toBe(T0);
    expect(tl.activityTimeAtVideoMs((intro.endFrame / FPS) * 1000)).toBeCloseTo(T0, -1);
    const arrive = tl.activityTimeAtVideoMs((finish.startFrame / FPS) * 1000);
    expect(tl.activityTimeAtVideoMs((finish.endFrame / FPS) * 1000)).toBe(arrive);
    expect(sampleRiderTrackAtTime(a, arrive).distM).toBeCloseTo(a.points[a.points.length - 1]!.distM, 0);
  });
});

describe('等速時間軸：GPS 雜訊（倒退、抖動、尖峰）', () => {
  it('里程倒退與靜止時的抖動：時間軸單調、跟拍對象每格前進不變', () => {
    const pts: Array<[number, number]> = [];
    let d = 0;
    for (let s = 0; s <= 200; s += 2) {
      d += 8 * 2;
      // 每 10 秒有一次 12 m 倒退再追回；60–90 秒停等時 ±3 m 抖動
      let noisy = d;
      if (s % 10 === 4) noisy -= 12;
      if (s >= 60 && s <= 90) noisy = 480 + (s % 4 === 0 ? 3 : -3);
      pts.push([s, noisy]);
      if (s === 58) d = 480 - 16 + 16;
      if (s >= 60 && s <= 90) d = 480;
    }
    const a = rider('A', pts);
    const { scene, adapted } = fakeScene([a], 3000);
    const tl = buildMap3dTimeline(scene, FPS, adapted, {});
    const frames = followFrames(tl, a);
    for (let i = 1; i < frames.length; i++) expect(frames[i]!.t).toBeGreaterThanOrEqual(frames[i - 1]!.t);
    const steps = frames.slice(1).map((f, i) => f.dist - frames[i]!.dist);
    const st = computeSubjectStepStats(steps);
    // 倒退後追回的那一格，P 在取樣格內線性分配，位置最多差一格（250 ms × 約 10 m/s ≈ 2.5 m）；不會有整段倒退
    expect(st.min).toBeGreaterThan(-3);
    expect(steps.filter((v) => v < 0).length).toBeLessThanOrEqual(3);
    expect(st.mean).toBeGreaterThan(0);
  });

  it('累積里程不會因為倒退而變小', () => {
    const a = rider('A', [[0, 0], [10, 100], [11, 90], [12, 80], [20, 160], [30, 260]]);
    const curve = buildProgressCurve({ riders: [a], activityStartMs: T0, activityEndMs: T0 + 30_000 }, { riderId: null, leaderRiderId: null });
    for (let i = 1; i < curve.count; i++) expect(curve.progress[i]!).toBeGreaterThanOrEqual(curve.progress[i - 1]!);
    expect(curve.totalM).toBeCloseTo(260, 0);
    // 倒退的 10–15 秒（里程仍在 100 以下）累積里程不增加；追過 100 之後才繼續增加（16 秒時 120）
    expect(progressAtTime(curve, T0 + 12_000)).toBeCloseTo(100, 0);
    expect(progressAtTime(curve, T0 + 16_000)).toBeCloseTo(120, 0);
  });

  it('反推時間是「首次通過」：倒退後的追回不會讓同一段里程被播兩次', () => {
    const a = rider('A', [[0, 0], [10, 100], [14, 60], [24, 160]]);
    const curve = buildProgressCurve({ riders: [a], activityStartMs: T0, activityEndMs: T0 + 24_000 }, { riderId: null, leaderRiderId: null });
    const t = timeAtProgress(curve, 100);
    expect(Math.abs(t - (T0 + 10_000))).toBeLessThan(300);
    // 里程 130：在 14 秒後的追回段，不在倒退之前
    expect(timeAtProgress(curve, 130)).toBeGreaterThan(T0 + 14_000);
  });
});

describe('等速時間軸：跟拍對象換人', () => {
  // 沒指定領騎人時跟主集團最前面；B 在 60 秒時超前 A 超過 35 m 的遲滯門檻，鏡頭換成 B
  const A = rider('A', [[0, 0], [60, 600], [120, 1200], [180, 1800]]);
  const B = rider('B', [[0, -20], [40, 380], [60, 700], [80, 1100], [120, 1500], [180, 2100]]);
  const { scene, adapted } = fakeScene([A, B], 2200);
  const tl = buildMap3dTimeline(scene, FPS, adapted, {});

  it('換人時累積里程與活動時間連續單調：不跳格、不倒退', () => {
    const ride = tl.segments.find((s) => s.kind === 'ride')!;
    let prevT = -Infinity;
    let prevP = -Infinity;
    for (let f = ride.startFrame; f <= tl.arrivalFrame; f++) {
      const v = (f / FPS) * 1000;
      const t = tl.activityTimeAtVideoMs(v);
      const p = tl.progressAtVideoMs(v);
      expect(t).toBeGreaterThanOrEqual(prevT);
      expect(p).toBeGreaterThan(prevP - 1e-9);
      prevT = t;
      prevP = p;
    }
  });

  it('累積里程相鄰格的增量固定（等速），與換人無關', () => {
    const ride = tl.segments.find((s) => s.kind === 'ride')!;
    const ps: number[] = [];
    for (let f = ride.startFrame; f <= tl.arrivalFrame; f++) ps.push(tl.progressAtVideoMs((f / FPS) * 1000));
    const steps = ps.slice(1).map((p, i) => p - ps[i]!);
    expect(computeSubjectStepStats(steps).cv).toBeLessThan(0.001);
  });

  it('換人那一格前後，兩位車手各自的前進距離都沒有倒退', () => {
    const ride = tl.segments.find((s) => s.kind === 'ride')!;
    let prevA = -Infinity;
    let prevB = -Infinity;
    for (let f = ride.startFrame; f <= tl.arrivalFrame; f++) {
      const t = tl.activityTimeAtVideoMs((f / FPS) * 1000);
      const a = sampleRiderTrackAtTime(A, t).distM;
      const b = sampleRiderTrackAtTime(B, t).distM;
      expect(a).toBeGreaterThanOrEqual(prevA - 1e-6);
      expect(b).toBeGreaterThanOrEqual(prevB - 1e-6);
      prevA = a;
      prevB = b;
    }
  });
});

describe('等速時間軸：隊友較晚抵達與其他邊界', () => {
  it('跟拍對象先抵達、隊友還在跑：最後一段仍等速推進，終點慶祝時兩人都在終點', () => {
    const A = rider('A', [[0, 0], [100, 1000]]);
    const B = rider('B', [[0, -10], [100, 950], [160, 1000]]);
    const { scene, adapted } = fakeScene([A, B], 1000, 'A');
    const tl = buildMap3dTimeline(scene, FPS, adapted, {});
    const finish = tl.segments.find((s) => s.kind === 'finish')!;
    const t = tl.activityTimeAtVideoMs((finish.startFrame / FPS) * 1000);
    expect(sampleRiderTrackAtTime(A, t).distM).toBeCloseTo(1000, 0);
    expect(sampleRiderTrackAtTime(B, t).distM).toBeCloseTo(1000, 0);
    // 隊友抵達那段 B 每格前進與全程一致（不是最後一格瞬移 50 m）
    const ride = tl.segments.find((s) => s.kind === 'ride')!;
    let maxStepB = 0;
    let prev = sampleRiderTrackAtTime(B, tl.activityTimeAtVideoMs((ride.startFrame / FPS) * 1000)).distM;
    for (let f = ride.startFrame + 1; f <= tl.arrivalFrame; f++) {
      const d = sampleRiderTrackAtTime(B, tl.activityTimeAtVideoMs((f / FPS) * 1000)).distM;
      maxStepB = Math.max(maxStepB, d - prev);
      prev = d;
    }
    const meanStep = 1000 / (tl.arrivalFrame - ride.startFrame);
    expect(maxStepB).toBeLessThan(meanStep * 1.5);
  });

  it('完全沒有前進：不會出現 NaN，活動時間單調', () => {
    const A = rider('A', [[0, 5], [60, 5]]);
    const { scene, adapted } = fakeScene([A], 100);
    const tl = buildMap3dTimeline(scene, FPS, adapted, {});
    let prev = -Infinity;
    for (let f = 0; f < tl.finishEndFrame; f += 7) {
      const t = tl.activityTimeAtVideoMs((f / FPS) * 1000);
      expect(Number.isFinite(t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
  });

  it('里程對影片時間與活動時間對影片時間：單調且互為反函數', () => {
    const a = stopAndGo();
    const { scene, adapted } = fakeScene([a], 3000);
    const tl = buildMap3dTimeline(scene, FPS, adapted, {});
    let prev = -Infinity;
    for (let d = 0; d <= 3000; d += 100) {
      const v = tl.videoMsAtRouteDist(d);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    for (const s of [20, 80, 200, 300]) {
      const v = tl.videoMsAtActivityTime(T0 + s * 1000);
      const t = tl.activityTimeAtVideoMs(v);
      // 停等 100–160 秒內的時刻對到同一個影片時刻；其餘往返誤差小於 1 秒
      if (s < 100 || s > 160) expect(Math.abs(t - (T0 + s * 1000))).toBeLessThan(1000);
    }
    const samples = tl.distToVideoMsSamples;
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.distM).toBeGreaterThan(samples[i - 1]!.distM);
      expect(samples[i]!.videoMs).toBeGreaterThanOrEqual(samples[i - 1]!.videoMs);
    }
  });

  it.each([
    [0, 30], [5, 35], [20, 50], [130, 160], [150, 180], [300, 180],
  ])('%i km 團體版與個人版含版權片尾共 %i 秒', (km, seconds) => {
    const { scene, adapted } = fakeScene([stopAndGo()], km * 1000);
    for (const riderId of [null, 'A']) {
      const tl = buildMap3dTimeline(scene, FPS, adapted, { riderId });
      expect(tl.totalFrames).toBe(seconds * FPS);
      expect(tl.totalDurationMs).toBe(seconds * 1000);
      expect(tl.totalFrames - tl.finishEndFrame).toBe(3.5 * FPS);
    }
  });

  it.each([5, 300])('%i km 30 人保留完整換頁，最後一名在終點段前抵達', km => {
    const dist = km * 1000;
    const riders = Array.from({ length: 30 }, (_, i) =>
      rider(String(i), [[0, 0], [100 + i, dist]]));
    const { scene, adapted } = fakeScene(riders, dist, '0');
    const tl = buildMap3dTimeline(scene, FPS, adapted, { freeRide: true });
    const finish = tl.segments.find(s => s.kind === 'finish')!;
    expect(tl.totalFrames).toBe((km === 5 ? 35 : 180) * FPS);
    expect(finish.durationFrames).toBe(10 * FPS);
    expect(tl.arrivalFrame).toBeLessThan(finish.startFrame);
    expect(tl.activityTimeAtVideoMs(finish.startMs - 1000 / FPS)).toBe(T0 + 129_000);
  });

  it('終點段長度：6／12 人維持 8.5 秒；30 人（5 頁 × 2 秒）自動延長至 10 秒以完整翻頁', () => {
    const makeRiders = (n: number) =>
      Array.from({ length: n }, (_, i) => rider(`r${i + 1}`, [[0, 0], [30, 300]]));
    const s6 = fakeScene(makeRiders(6), 1000);
    const s12 = fakeScene(makeRiders(12), 1000);
    const s30 = fakeScene(makeRiders(30), 1000);
    const fin6 = buildMap3dTimeline(s6.scene, FPS, s6.adapted, {}).segments.find((s) => s.kind === 'finish')!;
    const fin12 = buildMap3dTimeline(s12.scene, FPS, s12.adapted, {}).segments.find((s) => s.kind === 'finish')!;
    const fin30 = buildMap3dTimeline(s30.scene, FPS, s30.adapted, {}).segments.find((s) => s.kind === 'finish')!;
    expect(fin6.endMs - fin6.startMs).toBeCloseTo(8500, 0);
    expect(fin12.endMs - fin12.startMs).toBeCloseTo(8500, 0);
    expect(fin30.endMs - fin30.startMs).toBeCloseTo(10_000, 0);
  });
});

describe('終點轉場涵蓋最後抵達與未完成的最後定位', () => {
  it.each([true, false])('領騎人完賽後仍持續回報，最後一名晚十分鐘抵達（freeRide=%s）', freeRide => {
    const early = rider('early', [[0, 0], [100, 2000], [1000, 2000]]);
    const late = rider('late', [[0, 0], [100, 800], [220, 1000], [340, 1200], [460, 1400], [580, 1600], [700, 2000]]);
    const lost = rider('lost', [[0, 0], [80, 300], [160, 400]], { trackEndsAt: T0 + 161_000 });
    const { scene, adapted } = fakeScene([early, late, lost], 2000, 'early');
    const tl = buildMap3dTimeline(scene, FPS, adapted, { freeRide });
    const finish = tl.segments.find(s => s.kind === 'finish')!;
    const at = (f: number) => tl.activityTimeAtVideoMs(f * 1000 / FPS);

    expect(at(finish.startFrame - 1)).toBe(T0 + 700_000);
    expect(at(finish.startFrame)).toBe(at(finish.startFrame - 1));
    expect(at(finish.endFrame)).toBe(at(finish.startFrame));
    const halfway = tl.videoMsAtActivityTime(T0 + 460_000);
    expect(sampleRiderTrackAtTime(late, tl.activityTimeAtVideoMs(halfway)).distM).toBeCloseTo(1400);
    expect(halfway).toBeLessThan(finish.startMs - 1000);
  });

  it('最後一段只有未完賽者的靜止定位，影片停在該筆，沒有等到活動排定結束時間', () => {
    const early = rider('early', [[0, 0], [100, 2000], [500, 2000]]);
    const lost = rider('lost', [[0, 0], [80, 300], [350, 300]]);
    const { scene, adapted } = fakeScene([early, lost], 2000, 'early');
    adapted.activityEndMs = T0 + 86_400_000;
    const tl = buildMap3dTimeline(scene, FPS, adapted, { freeRide: true });
    const finish = tl.segments.find(s => s.kind === 'finish')!;
    expect(tl.activityTimeAtVideoMs(finish.startMs)).toBe(T0 + 350_000);
  });
});
