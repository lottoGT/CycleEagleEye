import { describe, expect, it } from 'vitest';
import {
  RECAP_FINISH_ORBIT_MS,
  RECAP_PHOTO_PAUSE_MS,
  RECAP_RIDE_SEGMENT_MS,
  RECAP_STATS_CARD_MS,
  type RecapData,
  type RecapPhoto,
  type ReplayFrame,
} from '@cgel/shared';
import { buildRecapTimeline, TRAIL_MAX_POINTS } from './timeline.js';

const T0 = 1_764_000_000_000;

function makePhoto(overrides: Partial<RecapPhoto> & { id: string }): RecapPhoto {
  return {
    eventId: 'ev-1',
    uploader: { kind: 'rider', riderId: 'r1', name: '阿明' },
    takenAt: null,
    lat: 25.05,
    lng: 121.55,
    routeDistM: null,
    placement: 'gps',
    caption: '風景很棒',
    imageUrl: `/api/recap/photos/${overrides.id}.jpg?exp=999&sig=abc`,
    width: 1200,
    height: 900,
    createdAt: T0 + 10_000,
    ...overrides,
  };
}

function makeBaseData(overrides: Partial<RecapData> = {}): RecapData {
  // 一條 2 km 的直線路線（北上）
  const route = [
    { lat: 25.0, lng: 121.5, eleM: 100, distM: 0 },
    { lat: 25.009, lng: 121.5, eleM: 150, distM: 1000 },
    { lat: 25.018, lng: 121.5, eleM: 220, distM: 2000 },
  ];
  const riders = [
    { id: 'r1', name: '阿明', color: '#38bdf8', avatarId: null },
    { id: 'r2', name: '小華', color: '#f97316', avatarId: null },
  ];
  // 總長 120 秒（2 分鐘），r1 等速從 0 -> 2000m，r2 稍微落後
  const frames: ReplayFrame[] = [
    { t: T0, p: [['r1', 25.0, 121.5, 0], ['r2', 25.0, 121.5, 0]] },
    { t: T0 + 30_000, p: [['r1', 25.0045, 121.5, 500], ['r2', 25.0036, 121.5, 400]] },
    { t: T0 + 60_000, p: [['r1', 25.009, 121.5, 1000], ['r2', 25.0072, 121.5, 800]] },
    { t: T0 + 90_000, p: [['r1', 25.0135, 121.5, 1500], ['r2', 25.0117, 121.5, 1300]] },
    { t: T0 + 120_000, p: [['r1', 25.018, 121.5, 2000], ['r2', 25.0162, 121.5, 1800]] },
  ];
  return {
    event: { id: 'ev-1', title: '陽明山約騎', startsAt: T0, endsAt: T0 + 120_000 },
    route,
    riders,
    frames,
    photos: [],
    focusRiderId: 'r1',
    effort: null,
    ...overrides,
  };
}

describe('buildRecapTimeline', () => {
  it('將真實騎乘時間線性壓縮成 RECAP_RIDE_SEGMENT_MS 並正確切分各階段邊界', () => {
    const tl = buildRecapTimeline(makeBaseData());

    expect(tl.rideDurationMs).toBe(RECAP_RIDE_SEGMENT_MS);
    expect(tl.compressionRatio).toBeCloseTo(120_000 / RECAP_RIDE_SEGMENT_MS, 6);
    expect(tl.finishStartMs).toBe(RECAP_RIDE_SEGMENT_MS);
    expect(tl.statsStartMs).toBe(RECAP_RIDE_SEGMENT_MS + RECAP_FINISH_ORBIT_MS);
    expect(tl.durationMs).toBe(RECAP_RIDE_SEGMENT_MS + RECAP_FINISH_ORBIT_MS + RECAP_STATS_CARD_MS);

    // 起點
    const s0 = tl.stateAt(0);
    expect(s0.phase).toBe('ride');
    expect(s0.realTimeMs).toBe(T0);
    expect(s0.rideProgress).toBe(0);

    // 中點（30 秒 -> 真實時間 T0 + 60 秒）
    const sMid = tl.stateAt(RECAP_RIDE_SEGMENT_MS / 2);
    expect(sMid.phase).toBe('ride');
    expect(sMid.realTimeMs).toBe(T0 + 60_000);
    expect(sMid.rideProgress).toBeCloseTo(0.5, 6);

    // 終點盤旋邊界
    const sFinishStart = tl.stateAt(tl.finishStartMs);
    expect(sFinishStart.phase).toBe('finish');
    expect(sFinishStart.fireworksElapsedMs).toBe(0);
    expect(sFinishStart.camera.kind).toBe('orbit');
    expect(sFinishStart.camera.orbitProgress).toBe(0);

    const sFinishMid = tl.stateAt(tl.finishStartMs + RECAP_FINISH_ORBIT_MS / 2);
    expect(sFinishMid.phase).toBe('finish');
    expect(sFinishMid.fireworksElapsedMs).toBe(RECAP_FINISH_ORBIT_MS / 2);
    expect(sFinishMid.camera.orbitProgress).toBeCloseTo(0.5, 6);

    // 成績卡邊界
    const sStatsStart = tl.stateAt(tl.statsStartMs);
    expect(sStatsStart.phase).toBe('stats');
    expect(sStatsStart.statsProgress).toBe(0);
    expect(sStatsStart.fireworksElapsedMs).toBeNull();

    const sEnd = tl.stateAt(tl.durationMs);
    expect(sEnd.phase).toBe('stats');
    expect(sEnd.statsProgress).toBe(1);

    // 超出範圍會自動夾在 [0, durationMs]
    expect(tl.stateAt(-500).ms).toBe(0);
    expect(tl.stateAt(tl.durationMs + 9999).ms).toBe(tl.durationMs);
  });

  it('在光點經過照片里程的時刻插入停留，且停留期間光點靜止', () => {
    // 照片在 500m（r1 於 T0+30s 到達 -> 壓縮時間 15000ms）與 1500m（r1 於 T0+90s 到達 -> 壓縮時間 45000ms）
    const p1 = makePhoto({ id: 'p1', routeDistM: 500 });
    const p2 = makePhoto({ id: 'p2', routeDistM: 1500 });
    const tl = buildRecapTimeline(makeBaseData({ photos: [p1, p2] }));

    expect(tl.photoSchedule).toHaveLength(2);
    expect(tl.photoSchedule[0]).toMatchObject({
      matchedBy: 'routeDist',
      rideMs: 15_000,
      timelineStartMs: 15_000,
      timelineEndMs: 15_000 + RECAP_PHOTO_PAUSE_MS,
    });
    // 第二張照片因前一張停留了 2 秒，所以時間軸起點往後移 2 秒
    expect(tl.photoSchedule[1]).toMatchObject({
      matchedBy: 'routeDist',
      rideMs: 45_000,
      timelineStartMs: 45_000 + RECAP_PHOTO_PAUSE_MS,
      timelineEndMs: 45_000 + 2 * RECAP_PHOTO_PAUSE_MS,
    });
    expect(tl.finishStartMs).toBe(RECAP_RIDE_SEGMENT_MS + 2 * RECAP_PHOTO_PAUSE_MS);

    // 停留期間光點完全靜止
    const atPauseStart = tl.stateAt(15_000);
    const atPauseMid = tl.stateAt(15_000 + RECAP_PHOTO_PAUSE_MS / 2);
    const atPauseAlmostEnd = tl.stateAt(15_000 + RECAP_PHOTO_PAUSE_MS - 1);

    expect(atPauseStart.phase).toBe('photo');
    expect(atPauseStart.activePhoto?.photo.id).toBe('p1');
    expect(atPauseMid.activePhoto?.progress).toBeCloseTo(0.5, 5);
    expect(atPauseStart.realTimeMs).toBe(T0 + 30_000);
    expect(atPauseMid.realTimeMs).toBe(T0 + 30_000);
    expect(atPauseAlmostEnd.realTimeMs).toBe(T0 + 30_000);

    const r1Start = atPauseStart.riders.find((r) => r.id === 'r1')!;
    const r1Mid = atPauseMid.riders.find((r) => r.id === 'r1')!;
    expect(r1Start.lat).toBe(r1Mid.lat);
    expect(r1Start.lng).toBe(r1Mid.lng);

    // 停留結束後回到騎乘階段並從原處繼續
    const resumed = tl.stateAt(15_000 + RECAP_PHOTO_PAUSE_MS);
    expect(resumed.phase).toBe('ride');
    expect(resumed.activePhoto).toBeNull();
    expect(resumed.realTimeMs).toBe(T0 + 30_000);
  });

  it('團體版照片以領先者首次到達里程為準', () => {
    // 領先者 r1 在 T0+30s 到 500m；r2 在 T0+30s 只有 400m
    const p1 = makePhoto({ id: 'p-lead', routeDistM: 500 });
    const tl = buildRecapTimeline(makeBaseData({ focusRiderId: null, photos: [p1] }));

    expect(tl.photoSchedule[0]!.matchedBy).toBe('routeDist');
    expect(tl.photoSchedule[0]!.realTimeMs).toBe(T0 + 30_000);
    expect(tl.photoSchedule[0]!.timelineStartMs).toBe(15_000);
  });

  it('對不上的照片排在終點前依序顯示', () => {
    const matched = makePhoto({ id: 'p-ok', routeDistM: 1000 });
    const unreachableDist = makePhoto({ id: 'p-far', routeDistM: 9999, takenAt: null });
    const outOfWindowTime = makePhoto({ id: 'p-late', routeDistM: null, takenAt: T0 + 999_999 });
    const tl = buildRecapTimeline(makeBaseData({ photos: [unreachableDist, matched, outOfWindowTime] }));

    expect(tl.photoSchedule.map((s) => s.photo.id)).toEqual(['p-ok', 'p-far', 'p-late']);
    expect(tl.photoSchedule[1]!.matchedBy).toBe('unmatched');
    expect(tl.photoSchedule[2]!.matchedBy).toBe('unmatched');

    // 兩張對不上的照片緊貼在 finishStartMs 之前
    expect(tl.photoSchedule[1]!.timelineStartMs).toBe(RECAP_RIDE_SEGMENT_MS + RECAP_PHOTO_PAUSE_MS);
    expect(tl.photoSchedule[2]!.timelineStartMs).toBe(RECAP_RIDE_SEGMENT_MS + 2 * RECAP_PHOTO_PAUSE_MS);
    expect(tl.photoSchedule[2]!.timelineEndMs).toBe(tl.finishStartMs);
    expect(tl.stateAt(tl.photoSchedule[2]!.timelineStartMs + 100).activePhoto?.photo.id).toBe('p-late');
  });

  it('正確內插影格間的車手位置，且超過間隔上限時不跨越內插', () => {
    const tl = buildRecapTimeline(makeBaseData());
    // 7500ms 對應真實時間 T0 + 15000ms（介於 0s 與 30s 正中間）
    const st = tl.stateAt(7500);
    const r1 = st.riders.find((r) => r.id === 'r1')!;
    expect(r1.lat).toBeCloseTo(25.00225, 6);
    expect(r1.lng).toBeCloseTo(121.5, 6);
    expect(r1.routeDistM).toBeCloseTo(250, 4);
    expect(r1.isFocus).toBe(true);
    expect(r1.online).toBe(true);

    // 測試大間隔（5 分鐘）不內插
    const gapFrames: ReplayFrame[] = [
      { t: T0, p: [['r1', 25.0, 121.5, 0]] },
      { t: T0 + 300_000, p: [['r1', 25.1, 121.6, 15_000]] },
    ];
    const gapTl = buildRecapTimeline(makeBaseData({ frames: gapFrames }));
    const midGap = gapTl.stateAt(RECAP_RIDE_SEGMENT_MS / 2);
    const r1Gap = midGap.riders.find((r) => r.id === 'r1')!;
    expect(r1Gap.lat).toBe(25.0);
    expect(r1Gap.online).toBe(false);
  });

  it('支援沒有路線的活動（用 takenAt 對齊照片、由軌跡算方位、以終點位置盤旋）', () => {
    const pTime = makePhoto({ id: 'p-time', routeDistM: null, takenAt: T0 + 60_000, placement: 'time' });
    const frames: ReplayFrame[] = [
      { t: T0, p: [['r1', 25.0, 121.5, null]] },
      { t: T0 + 60_000, p: [['r1', 25.01, 121.5, null]] },
      { t: T0 + 120_000, p: [['r1', 25.02, 121.5, null]] },
    ];
    const tl = buildRecapTimeline(
      makeBaseData({
        route: null,
        frames,
        photos: [pTime],
      }),
    );

    expect(tl.photoSchedule[0]!.matchedBy).toBe('takenAt');
    expect(tl.photoSchedule[0]!.timelineStartMs).toBe(RECAP_RIDE_SEGMENT_MS / 2);
    expect(tl.finishPoint.lat).toBeCloseTo(25.02, 5);
    expect(tl.finishPoint.lng).toBeCloseTo(121.5, 5);

    const mid = tl.stateAt(10_000);
    const r1 = mid.riders[0]!;
    // 向北移動，方位應接近 0°
    expect(r1.headingDeg).not.toBeNull();
    expect(Math.min(r1.headingDeg!, 360 - r1.headingDeg!)).toBeLessThan(5);
  });

  it('支援只有一位車手（個人版與團體版皆正常運作）', () => {
    const singleFrames: ReplayFrame[] = [
      { t: T0, p: [['r1', 25.0, 121.5, 0]] },
      { t: T0 + 60_000, p: [['r1', 25.018, 121.5, 2000]] },
    ];
    const solo = makeBaseData({
      riders: [{ id: 'r1', name: '獨行俠', color: '#22c55e', avatarId: null }],
      frames: singleFrames,
    });

    const personal = buildRecapTimeline({ ...solo, focusRiderId: 'r1' });
    const group = buildRecapTimeline({ ...solo, focusRiderId: null });

    const pMid = personal.stateAt(RECAP_RIDE_SEGMENT_MS / 2);
    expect(pMid.riders).toHaveLength(1);
    expect(pMid.riders[0]!.isFocus).toBe(true);
    expect(Number.isFinite(pMid.camera.lat)).toBe(true);
    expect(Number.isFinite(pMid.camera.rangeM)).toBe(true);

    const gMid = group.stateAt(RECAP_RIDE_SEGMENT_MS / 2);
    expect(gMid.riders).toHaveLength(1);
    expect(gMid.riders[0]!.isFocus).toBe(false);
    expect(gMid.camera.lat).toBeCloseTo(pMid.camera.lat, 4);
  });

  it('長時活動（3600 影格、20 人）尾跡點數受上限控制且二分查詢快速', () => {
    const riders = Array.from({ length: 20 }, (_, i) => ({
      id: `r${i}`,
      name: `車手${i}`,
      color: '#38bdf8',
      avatarId: null,
    }));
    const frames: ReplayFrame[] = Array.from({ length: 3600 }, (_, f) => ({
      t: T0 + f * 5000,
      p: riders.map((r, i) => [r.id, 25.0 + f * 0.0001 + i * 0.00001, 121.5, f * 10 + i * 2] as const),
    }));

    const tl = buildRecapTimeline(makeBaseData({ riders, frames, focusRiderId: 'r0' }));
    const tStart = performance.now();
    for (let k = 0; k < 200; k++) {
      const st = tl.stateAt((k / 200) * tl.durationMs);
      for (const r of st.riders) {
        expect(r.trail.length).toBeLessThanOrEqual(TRAIL_MAX_POINTS);
      }
    }
    const elapsed = performance.now() - tStart;
    // 200 次查詢應該遠低於 1 秒
    expect(elapsed).toBeLessThan(1000);
  });

  it('照片里程落在兩影格之間時以線性內插算出經過時刻', () => {
    // r1 於 T0 在 0m、T0+30s 在 500m -> 250m 應在 T0+15s（壓縮時間 7500ms）
    const pMid = makePhoto({ id: 'p-mid', routeDistM: 250 });
    const tl = buildRecapTimeline(makeBaseData({ photos: [pMid] }));

    expect(tl.photoSchedule[0]!.matchedBy).toBe('routeDist');
    expect(tl.photoSchedule[0]!.realTimeMs).toBeCloseTo(T0 + 15_000, 3);
    expect(tl.photoSchedule[0]!.timelineStartMs).toBeCloseTo(7500, 3);
  });

  it('沒有任何重播影格時仍可正常進入照片、終點盤旋與成績卡階段', () => {
    const p1 = makePhoto({ id: 'p-only', lat: 25.02, lng: 121.52 });
    const tl = buildRecapTimeline(makeBaseData({ route: null, frames: [], photos: [p1] }));

    expect(tl.rideDurationMs).toBe(0);
    expect(tl.finishStartMs).toBe(RECAP_PHOTO_PAUSE_MS);
    expect(tl.statsStartMs).toBe(RECAP_PHOTO_PAUSE_MS + RECAP_FINISH_ORBIT_MS);
    expect(tl.durationMs).toBe(RECAP_PHOTO_PAUSE_MS + RECAP_FINISH_ORBIT_MS + RECAP_STATS_CARD_MS);
    expect(tl.stateAt(500).phase).toBe('photo');
    expect(tl.stateAt(500).activePhoto?.photo.id).toBe('p-only');
    expect(tl.stateAt(tl.finishStartMs + 1000).phase).toBe('finish');
    expect(tl.stateAt(tl.statsStartMs + 1000).phase).toBe('stats');
  });

  it('晚出發與環狀尾端誤投影時：從首位車手開始移動前不久起播，且照片不會在開場瞬間全部觸發', () => {
    const route = Array.from({ length: 37 }, (_, i) => ({
      lat: 24.2 + i * 0.009,
      lng: 120.6,
      eleM: 50,
      distM: i * 1000,
    }));
    const frames: ReplayFrame[] = [];
    // 前 40 分鐘（480 筆 × 5s）車手在家附近微幅飄移，且因環狀終點靠近住家被誤投影為 36,000m
    for (let i = 0; i < 480; i++) {
      const dLat = ((i % 3) - 1) * 0.00003;
      const dLng = (((i + 1) % 3) - 1) * 0.00003;
      frames.push({
        t: T0 + i * 5000,
        p: [['r1', 24.199 + dLat, 120.6 + dLng, 36_000]],
      });
    }
    // 2400s ~ 2415s 離線前往起點
    frames.push({ t: T0 + 2_405_000, p: [['r1', 24.1995, 120.6, null]] });
    frames.push({ t: T0 + 2_410_000, p: [['r1', 24.1998, 120.6, null]] });
    // 第 2415s 正式從起點（0m）順向出發騎到 10,000m
    for (let k = 0; k <= 40; k++) {
      const distM = k * 250;
      frames.push({
        t: T0 + 2_415_000 + k * 25_000,
        p: [['r1', 24.2 + (distM / 1000) * 0.009, 120.6, distM]],
      });
    }

    const p4k = makePhoto({ id: 'p-4k', routeDistM: 4000 });
    const p8k = makePhoto({ id: 'p-8k', routeDistM: 8000 });
    const tl = buildRecapTimeline(
      makeBaseData({
        event: { id: 'ev-loop', title: '環線團騎', startsAt: T0, endsAt: T0 + 3_600_000 },
        route,
        frames,
        photos: [p4k, p8k],
        focusRiderId: null,
      }),
    );

    // 不會從 T0 空等 40 分鐘，而是緊貼實際起騎時刻（T0 + 2415s）前不久開始
    expect(tl.rideStartRealMs!).toBeGreaterThanOrEqual(T0 + 2_407_000);
    expect(tl.rideStartRealMs!).toBeLessThanOrEqual(T0 + 2_415_000);

    // 4km 與 8km 的照片各自在對應里程（約 40% 與 80% 處）才觸發，絕不在第 0ms 跳出
    expect(tl.photoSchedule[0]!.rideMs).toBeGreaterThan(20_000);
    expect(tl.photoSchedule[0]!.rideMs).toBeLessThan(28_000);
    expect(tl.photoSchedule[1]!.rideMs).toBeGreaterThan(44_000);
    expect(tl.photoSchedule[1]!.rideMs).toBeLessThan(52_000);
  });

  it('剪除全體長靜止休息段，並在指定 leaderRiderId 時追蹤領騎人集團（離線時自動回退）', () => {
    const frames: ReplayFrame[] = [];
    // 0..100s：r1（前方 800m）與領騎人 r2（後方 200m）同時前進
    for (let s = 0; s <= 100; s += 10) {
      frames.push({
        t: T0 + s * 1000,
        p: [
          ['r1', 25.005 + s * 0.00004, 121.5, 600 + s * 5],
          ['r2', 25.0 + s * 0.00004, 121.5, 100 + s * 5],
        ],
      });
    }
    // 100..220s：全體超商休息 120 秒（位置不動）
    for (let s = 110; s <= 220; s += 10) {
      frames.push({
        t: T0 + s * 1000,
        p: [
          ['r1', 25.009, 121.5, 1100],
          ['r2', 25.004, 121.5, 600],
        ],
      });
    }
    // 220..320s：繼續前進
    for (let s = 230; s <= 320; s += 10) {
      const dt = s - 220;
      frames.push({
        t: T0 + s * 1000,
        p: [
          ['r1', 25.009 + dt * 0.00004, 121.5, 1100 + dt * 5],
          ['r2', 25.004 + dt * 0.00004, 121.5, 600 + dt * 5],
        ],
      });
    }

    const tl = buildRecapTimeline({
      ...makeBaseData({ frames, focusRiderId: null }),
      leaderRiderId: 'r2',
    });

    // 120 秒靜止段在 60 秒壓縮時間軸中幾乎被完全剪掉，前半 100 秒騎乘佔約一半時間軸（~30s）
    const beforeStopState = tl.stateAt(29_000);
    const afterStopState = tl.stateAt(31_000);
    expect(beforeStopState.realTimeMs!).toBeLessThanOrEqual(T0 + 105_000);
    expect(afterStopState.realTimeMs!).toBeGreaterThanOrEqual(T0 + 215_000);

    // 團體鏡頭鎖定領騎人 r2（緯度約 25.002），而非前方單飛的 r1（緯度約 25.007）
    const early = tl.stateAt(15_000);
    expect(early.camera.lat).toBeLessThan(25.0045);
  });
});
