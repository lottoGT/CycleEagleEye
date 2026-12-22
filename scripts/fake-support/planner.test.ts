import { describe, expect, it } from 'vitest';
import type { Rider, RiderState } from '@cgel/shared';
import { seededRandom } from '../fake-rider/motion.js';
import {
  computeFrontTargetDistM,
  computeSweepStep,
  computeSweepTargetDistM,
  extractPackSummary,
  FRONT_AHEAD_MAX_M,
  FRONT_AHEAD_MIN_M,
  FRONT_DWELL_MAX_MS,
  FRONT_DWELL_MIN_MS,
  SupportPlanner,
  SWEEP_TRAIL_MAX_M,
  SWEEP_TRAIL_MIN_M,
} from './planner.js';

function makeRider(id: string, finishedAt: number | null = null): Rider {
  return {
    id,
    eventId: 'evt-1',
    name: `車手 ${id}`,
    color: '#ef4444',
    avatarId: 'letter',
    heightCm: 170,
    weightKg: 65,
    ftpW: 220,
    shareHeartRate: true,
    sharePower: true,
    shareMetrics: true,
    joinedAt: 0,
    ...(finishedAt !== null ? { finishedAt } : {}),
  };
}

function makeState(riderId: string, routeDistM: number | null, speedKph: number | null = 25): RiderState {
  return {
    riderId,
    lat: 25,
    lng: 121.5,
    eleM: 10,
    headingDeg: 90,
    speedKph,
    routeDistM,
    riddenM: routeDistM,
    hrBpm: null,
    powerW: null,
    powerEstimated: false,
    wPerKg: null,
    rank: 1,
    gapToLeaderM: 0,
    gapToLeaderS: 0,
    groupId: null,
    source: 'phone',
    lastSeenAt: 1000,
    online: true,
  };
}

describe('extractPackSummary', () => {
  it('從快照計算第一名與最後一名的路線距離與隊尾速度', () => {
    const snap = {
      riders: [makeRider('a'), makeRider('b'), makeRider('c')],
      states: [
        makeState('a', 12_400, 32),
        makeState('b', null, 0),
        makeState('c', 9_100, 21.6),
      ],
    };
    const pack = extractPackSummary(snap);
    expect(pack).toEqual({
      leadDistM: 12_400,
      tailDistM: 9_100,
      tailSpeedMps: 6,
      riderCount: 2,
    });
  });

  it('有尚未完成約騎的車手時，隊尾忽略已提早完成約騎的車手', () => {
    const snap = {
      riders: [makeRider('early', 1000), makeRider('active', null)],
      states: [
        makeState('early', 2_000, 0),
        makeState('active', 15_000, 27),
      ],
    };
    const pack = extractPackSummary(snap);
    expect(pack?.tailDistM).toBe(15_000);
    expect(pack?.leadDistM).toBe(15_000);
  });

  it('沒有任何車手有路線距離時回傳 null', () => {
    expect(extractPackSummary({ riders: [makeRider('a')], states: [makeState('a', null, null)] })).toBeNull();
  });
});

describe('目標距離計算', () => {
  it('前方補給車目標落在第一名加 5–15 km，且不回頭、不超過路線全長', () => {
    expect(computeFrontTargetDistM(10_000, 0, 50_000, () => 0)).toBe(10_000 + FRONT_AHEAD_MIN_M);
    expect(computeFrontTargetDistM(10_000, 0, 50_000, () => 1)).toBe(10_000 + FRONT_AHEAD_MAX_M);
    // 不回頭
    expect(computeFrontTargetDistM(2_000, 12_000, 50_000, () => 0)).toBe(12_000);
    // 不超過路線全長
    expect(computeFrontTargetDistM(45_000, 40_000, 50_000, () => 0.8)).toBe(50_000);
  });

  it('隊尾收容車目標落在最後一名減 0.5–2 km，且夾在 [0, routeLengthM]', () => {
    expect(computeSweepTargetDistM(10_000, 50_000, 500)).toBe(9_500);
    expect(computeSweepTargetDistM(10_000, 50_000, 2_000)).toBe(8_000);
    // 超過範圍的 gap 會被夾在 0.5–2 km
    expect(computeSweepTargetDistM(10_000, 50_000, 100)).toBe(10_000 - SWEEP_TRAIL_MIN_M);
    expect(computeSweepTargetDistM(10_000, 50_000, 5_000)).toBe(10_000 - SWEEP_TRAIL_MAX_M);
    // 起點附近不可小於 0
    expect(computeSweepTargetDistM(300, 50_000, 1_000)).toBe(0);
    // 不可超過路線全長
    expect(computeSweepTargetDistM(55_000, 50_000, 500)).toBe(50_000);
  });
});

describe('隊尾收容車不超越最後一名', () => {
  it('跟隨區間內車速不超過最後一名，且距離永遠不超越最後一名', () => {
    const tailSpeedMps = 20 / 3.6;
    const res = computeSweepStep({
      currentDistM: 8_500,
      tailDistM: 10_000,
      tailSpeedMps,
      trailGapM: 1_000,
      routeLengthM: 50_000,
      maxSpeedMps: 45 / 3.6,
      dtS: 5,
    });
    expect(res.speedMps).toBeLessThanOrEqual(tailSpeedMps + 1e-9);
    expect(res.nextDistM).toBeLessThanOrEqual(res.targetDistM);
    expect(res.nextDistM).toBeLessThan(10_000);
  });

  it('最後一名停下且收容車已在 2 km 內時立即停下，不超車', () => {
    const res = computeSweepStep({
      currentDistM: 8_500,
      tailDistM: 10_000,
      tailSpeedMps: 0,
      trailGapM: 1_000,
      routeLengthM: 50_000,
      maxSpeedMps: 45 / 3.6,
      dtS: 5,
    });
    expect(res.speedMps).toBe(0);
    expect(res.nextDistM).toBe(8_500);
  });

  it('收容車即使意外位於目標前方也不前進（絕不超越）', () => {
    const res = computeSweepStep({
      currentDistM: 9_800,
      tailDistM: 10_000,
      tailSpeedMps: 8,
      trailGapM: 1_000,
      routeLengthM: 50_000,
      maxSpeedMps: 45 / 3.6,
      dtS: 5,
    });
    expect(res.speedMps).toBe(0);
    expect(res.nextDistM).toBe(9_800);
  });

  it('長時間模擬（含爬坡減速、紅燈停等與 30 秒輪詢）全程保持在最後一名後方', () => {
    const routeLengthM = 25_000;
    const planner = new SupportPlanner('sweep', routeLengthM, {
      maxSpeedMps: 45 / 3.6,
      random: seededRandom(42),
    });
    expect(planner.trailGapM).toBeGreaterThanOrEqual(SWEEP_TRAIL_MIN_M);
    expect(planner.trailGapM).toBeLessThanOrEqual(SWEEP_TRAIL_MAX_M);

    let tailDistM = 0;
    let now = 1_000_000;
    for (let tick = 0; tick < 600; tick++) {
      // 模擬速度變化：平路 24 km/h、爬坡 12 km/h、每 5 分鐘停 30 秒
      const phase = tick % 60;
      const tailSpeedMps = phase < 6 ? 0 : phase < 30 ? 12 / 3.6 : 24 / 3.6;
      tailDistM = Math.min(routeLengthM, tailDistM + tailSpeedMps * 5);

      if (tick % 6 === 0) {
        planner.updatePack({
          leadDistM: Math.min(routeLengthM, tailDistM + 1_500),
          tailDistM,
          tailSpeedMps,
          riderCount: 3,
        });
      }
      now += 5_000;
      const step = planner.step(5, now);
      expect(step.distanceM).toBeLessThanOrEqual(tailDistM);
      expect(step.distanceM).toBeLessThanOrEqual(routeLengthM);
      if (tailDistM - step.distanceM <= SWEEP_TRAIL_MAX_M && tailDistM < routeLengthM) {
        expect(step.speedMps).toBeLessThanOrEqual(tailSpeedMps + 1e-6);
      }
    }
    expect(planner.distanceM).toBeGreaterThan(0);
    expect(planner.distanceM).toBeLessThanOrEqual(routeLengthM);
  });
});

describe('前方補給車停留與到終點停止', () => {
  it('抵達目標後停留 10–20 分鐘，停留結束才前往下一點，到終點就停', () => {
    const routeLengthM = 22_000;
    const planner = new SupportPlanner('front', routeLengthM, {
      maxSpeedMps: 45 / 3.6,
      random: seededRandom(7),
    });

    let now = 1_000_000;
    // 還沒看到車手前停在起點
    expect(planner.step(5, now)).toMatchObject({ distanceM: 0, speedMps: 0, phase: 'waiting_start' });

    // 第一名在 1 km，前方補給車選第一個目標（6–16 km）
    planner.updatePack({ leadDistM: 1_000, tailDistM: 500, tailSpeedMps: 7, riderCount: 3 });
    const first = planner.step(5, now);
    expect(first.phase).toBe('driving');
    expect(first.targetDistM).toBeGreaterThanOrEqual(1_000 + FRONT_AHEAD_MIN_M);
    expect(first.targetDistM).toBeLessThanOrEqual(1_000 + FRONT_AHEAD_MAX_M);
    const firstTarget = first.targetDistM;

    // 推進到抵達第一個補給點
    while (planner.phase === 'driving') {
      now += 5_000;
      planner.step(5, now);
    }
    expect(planner.phase).toBe('dwelling');
    expect(planner.distanceM).toBeCloseTo(firstTarget, 3);
    expect(planner.speedMps).toBe(0);
    expect(planner.parked).toBe(true);
    const dwellMs = (planner.dwellUntilMs ?? 0) - now;
    expect(dwellMs).toBeGreaterThanOrEqual(FRONT_DWELL_MIN_MS);
    expect(dwellMs).toBeLessThanOrEqual(FRONT_DWELL_MAX_MS);

    // 停留期間不動
    const midDwell = now + 5 * 60_000;
    const stillWaiting = planner.step(5, midDwell);
    expect(stillWaiting.phase).toBe('dwelling');
    expect(stillWaiting.distanceM).toBeCloseTo(firstTarget, 3);
    expect(stillWaiting.speedMps).toBe(0);

    // 停留結束且第一名已前進，往下一點出發，最後停在終點 22 km
    planner.updatePack({ leadDistM: 18_000, tailDistM: 15_000, tailSpeedMps: 7, riderCount: 3 });
    now = (planner.dwellUntilMs ?? midDwell) + 1_000;
    const nextLeg = planner.step(5, now);
    expect(nextLeg.phase).toBe('driving');
    expect(nextLeg.targetDistM).toBe(routeLengthM);

    for (let i = 0; i < 400; i++) {
      now += 5_000;
      const s = planner.step(5, now);
      expect(s.distanceM).toBeLessThanOrEqual(routeLengthM);
    }
    expect(planner.phase).toBe('finished');
    expect(planner.finished).toBe(true);
    expect(planner.distanceM).toBe(routeLengthM);
    expect(planner.speedMps).toBe(0);

    // 到終點後再多跑幾輪也絕不超過路線全長
    planner.updatePack({ leadDistM: 22_000, tailDistM: 21_500, tailSpeedMps: 8, riderCount: 3 });
    const afterFinish = planner.step(60, now + 60_000);
    expect(afterFinish.distanceM).toBe(routeLengthM);
    expect(afterFinish.speedMps).toBe(0);
    expect(afterFinish.finished).toBe(true);
  });
});
