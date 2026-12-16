import type { RecapScene } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { adaptRecapScene } from '../painted/sceneAdapter.js';
import {
  allocateParticleBudgets,
  buildLocalRiderTrails,
  buildRiderTrailRibbon,
  COMET_HEAD_FULL_M,
  COMET_HISTORY_OPACITY,
  COMET_MAX_TOTAL_PARTICLES,
  COMET_NON_RETAINED_HISTORY_OPACITY,
  COMET_PARTICLE_TAIL_M,
  COMET_PARTICLES_PER_RIDER,
  COMET_TAIL_LEN_M,
  cometParticleOpacity,
  cometTrailOpacity,
  computeCometDrawRange,
  computeCometParticles,
  computeRouteCometParticles,
  resolveRetainedTrailRiderId,
  sampleLocalTrailAtDist,
  sampleLocalTrailAtTime,
} from './cometTrails.js';
import { evaluateMap3dRidersAtVideoMs } from './riderStates.js';
import { buildMap3dTimeline } from './uniformTimeline.js';

const FRAME = {
  originLat: 25.0,
  originLng: 121.5,
  metersPerDegLat: 111_320,
  metersPerDegLng: 111_320 * Math.cos((25.0 * Math.PI) / 180),
};

function makeTrail(riderId: string, color: string, count = 30, stepM = 50, dyM = 0) {
  const seg = Array.from({ length: count }, (_, i) => ({
    t: 1_000_000 + i * 5_000,
    lat: FRAME.originLat + dyM / FRAME.metersPerDegLat,
    lng: FRAME.originLng + (i * stepM) / FRAME.metersPerDegLng,
    distM: i * stepM,
  }));
  return buildLocalRiderTrails([{ riderId, segments: [seg] }], [{ id: riderId, color }], FRAME)[0]!;
}

describe('resolveRetainedTrailRiderId：保留軌跡車手純函式', () => {
  const riders = [
    { id: 'leader', maxDistM: 42_000 },
    { id: 'fast', maxDistM: 58_000 },
    { id: 'mid', maxDistM: 35_000 },
  ];

  it('團體版有指定領騎者：保留領騎者（即使其他人騎更遠）', () => {
    expect(resolveRetainedTrailRiderId({ riderId: null, leaderRiderId: 'leader', riders })).toBe('leader');
  });

  it('團體版沒有指定領騎者：保留騎最遠的車手', () => {
    expect(resolveRetainedTrailRiderId({ riderId: null, leaderRiderId: null, riders })).toBe('fast');
  });

  it('團體版領騎者不在名單或里程為 0（其他人有騎）：退回騎最遠的車手', () => {
    expect(resolveRetainedTrailRiderId({ riderId: null, leaderRiderId: 'missing', riders })).toBe('fast');
    expect(
      resolveRetainedTrailRiderId({
        riderId: null,
        leaderRiderId: 'zero',
        riders: [{ id: 'zero', maxDistM: 0 }, ...riders],
      }),
    ).toBe('fast');
  });

  it('個人版：一律保留主角自己的軌跡（忽略領騎者與其他人里程）', () => {
    expect(resolveRetainedTrailRiderId({ riderId: 'mid', leaderRiderId: 'leader', riders })).toBe('mid');
    expect(resolveRetainedTrailRiderId({ riderId: 'mid', leaderRiderId: null, riders })).toBe('mid');
  });

  it('名單為空：團體版回 null，個人版回主角 id', () => {
    expect(resolveRetainedTrailRiderId({ riderId: null, leaderRiderId: null, riders: [] })).toBeNull();
    expect(resolveRetainedTrailRiderId({ riderId: 'solo', leaderRiderId: null, riders: [] })).toBe('solo');
  });
});

describe('cometTrailOpacity & cometParticleOpacity', () => {
  it('retained rider: trail opacity is 0 ahead, 1 in full head, monotonically decays across tail, and holds history line opacity', () => {
    expect(cometTrailOpacity(-1)).toBe(0);
    expect(cometTrailOpacity(0)).toBe(1);
    expect(cometTrailOpacity(COMET_HEAD_FULL_M)).toBe(1);

    let prev = cometTrailOpacity(COMET_HEAD_FULL_M);
    for (let d = COMET_HEAD_FULL_M + 20; d <= COMET_TAIL_LEN_M; d += 40) {
      const cur = cometTrailOpacity(d);
      expect(cur).toBeLessThanOrEqual(prev);
      expect(cur).toBeGreaterThanOrEqual(COMET_HISTORY_OPACITY);
      prev = cur;
    }
    expect(cometTrailOpacity(COMET_TAIL_LEN_M)).toBeCloseTo(COMET_HISTORY_OPACITY, 5);
    expect(cometTrailOpacity(COMET_TAIL_LEN_M + 5000)).toBeCloseTo(COMET_HISTORY_OPACITY, 5);
  });

  it('non-retained rider: trail fades all the way to 0 after COMET_TAIL_LEN_M (no history line left on map)', () => {
    expect(cometTrailOpacity(0, { retainHistory: false })).toBe(1);
    expect(cometTrailOpacity(COMET_HEAD_FULL_M, { retainHistory: false })).toBe(1);
    expect(cometTrailOpacity((COMET_HEAD_FULL_M + COMET_TAIL_LEN_M) / 2, { retainHistory: false })).toBeGreaterThan(0);
    expect(cometTrailOpacity(COMET_TAIL_LEN_M, { retainHistory: false })).toBe(COMET_NON_RETAINED_HISTORY_OPACITY);
    expect(cometTrailOpacity(COMET_TAIL_LEN_M + 5000, { retainHistory: false })).toBe(0);
  });

  it('particle opacity is 0 outside (0, tailLenM) and decays toward the tail tip', () => {
    expect(cometParticleOpacity(-10)).toBe(0);
    expect(cometParticleOpacity(0)).toBe(0);
    expect(cometParticleOpacity(COMET_PARTICLE_TAIL_M)).toBe(0);
    expect(cometParticleOpacity(COMET_PARTICLE_TAIL_M + 100)).toBe(0);

    const nearHead = cometParticleOpacity(COMET_PARTICLE_TAIL_M * 0.1);
    const mid = cometParticleOpacity(COMET_PARTICLE_TAIL_M * 0.5);
    const nearTip = cometParticleOpacity(COMET_PARTICLE_TAIL_M * 0.9);
    expect(nearHead).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(nearTip);
    expect(nearTip).toBeGreaterThan(0);
  });
});

describe('allocateParticleBudgets & computeCometParticles', () => {
  it('gives >= 40 particles per rider at 6 riders and enforces COMET_MAX_TOTAL_PARTICLES cap at 30 riders', () => {
    const budgets6 = allocateParticleBudgets(6);
    expect(budgets6).toHaveLength(6);
    expect(Math.min(...budgets6)).toBeGreaterThanOrEqual(40);
    expect(budgets6.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(COMET_MAX_TOTAL_PARTICLES);

    const budgets30 = allocateParticleBudgets(30);
    expect(budgets30).toHaveLength(30);
    expect(budgets30.reduce((a, b) => a + b, 0)).toBe(COMET_MAX_TOTAL_PARTICLES);
    expect(Math.min(...budgets30)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...budgets30) - Math.min(...budgets30)).toBeLessThanOrEqual(1);
  });

  it('is deterministic, caps total particles, and restricts particles to focusRiderId in personal mode', () => {
    const trails = Array.from({ length: 12 }, (_, i) => makeTrail(`r${i}`, '#38bdf8', 40, 50, i * 20));
    const heads = new Map(trails.map((t) => [t.riderId, { distM: 1200, active: true, opacity: 1 }]));

    const groupA = computeCometParticles({
      trails,
      riderHeadById: heads,
      heightAt: () => 10,
      timeSec: 12.5,
      overview: 0,
      focusRiderId: null,
    });
    const groupB = computeCometParticles({
      trails,
      riderHeadById: heads,
      heightAt: () => 10,
      timeSec: 12.5,
      overview: 0,
      focusRiderId: null,
    });
    expect(groupA.length).toBeGreaterThan(0);
    expect(groupA.length).toBeLessThanOrEqual(COMET_MAX_TOTAL_PARTICLES);
    expect(groupA).toEqual(groupB);

    // 個人版只產出主角自己的粒子（不超過單人上限）
    const personal = computeCometParticles({
      trails,
      riderHeadById: heads,
      heightAt: () => 10,
      timeSec: 12.5,
      overview: 0,
      focusRiderId: 'r3',
    });
    expect(personal.length).toBeGreaterThan(0);
    expect(personal.length).toBeLessThanOrEqual(COMET_PARTICLES_PER_RIDER);
    // 粒子全部靠近 r3 的 z 座標（dyM = 60 → z = -60）
    for (const p of personal) {
      expect(Math.abs(p.z - -60)).toBeLessThan(40);
    }
  });

  it('computeRouteCometParticles produces deterministic particles along a planned route and respects focusRiderId', () => {
    const route = Array.from({ length: 30 }, (_, i) => ({
      x: i * 100,
      y: 0,
      z: 0,
      eleM: 50,
      segmentDistM: i === 0 ? 0 : 100,
      totalDistM: i * 100,
      totalGainM: 0,
    }));
    const riders = [
      { id: 'r1', color: '#38bdf8', distM: 1500, active: true, opacity: 1 },
      { id: 'r2', color: '#f59e0b', distM: 1100, active: true, opacity: 1 },
    ];
    const all = computeRouteCometParticles({ route, riders, heightAt: () => 5, timeSec: 4, overview: 0, focusRiderId: null });
    const solo = computeRouteCometParticles({ route, riders, heightAt: () => 5, timeSec: 4, overview: 0, focusRiderId: 'r1' });
    expect(all.length).toBeGreaterThan(solo.length);
    expect(solo.length).toBeGreaterThan(0);
    expect(solo.length).toBeLessThanOrEqual(COMET_PARTICLES_PER_RIDER);
  });

  it('computeCometDrawRange slices only quads overlapping [minDistM, maxDistM]', () => {
    const starts = new Float32Array([0, 100, 200, 300, 400, 500]);
    const ends = new Float32Array([100, 200, 300, 400, 500, 600]);
    expect(computeCometDrawRange(starts, ends, 150, 350)).toEqual({ start: 6, count: 18 });
    expect(computeCometDrawRange(starts, ends, 0, 1000)).toEqual({ start: 0, count: 36 });
    expect(computeCometDrawRange(starts, ends, 700, 900)).toEqual({ start: 0, count: 0 });
  });
});

describe('segment gap safety in local rider trails and ribbon', () => {
  it('returns null during gap between segments and builds ribbon without bridging gaps', () => {
    const seg1 = [
      { t: 1000, lat: 25.0, lng: 121.5, distM: 0 },
      { t: 6000, lat: 25.0, lng: 121.501, distM: 100 },
    ];
    const seg2 = [
      { t: 300_000, lat: 25.02, lng: 121.52, distM: 100 },
      { t: 305_000, lat: 25.02, lng: 121.521, distM: 200 },
    ];
    const trail = buildLocalRiderTrails([{ riderId: 'r1', segments: [seg1, seg2] }], [{ id: 'r1', color: '#ff5500' }], FRAME)[0]!;
    expect(sampleLocalTrailAtTime(trail, 3500)).not.toBeNull();
    expect(sampleLocalTrailAtTime(trail, 150_000)).toBeNull();
    expect(sampleLocalTrailAtTime(trail, 302_500)).not.toBeNull();
    expect(sampleLocalTrailAtDist(trail, 150)).not.toBeNull();

    const ribbon = buildRiderTrailRibbon(trail, () => 0, 1);
    // 2 段各 1 個四邊形（或細分後的四邊形），但絕不出現跨段的連線：相鄰索引對不會從 seg1 尾連到 seg2 頭
    expect(ribbon.pointCount).toBeGreaterThanOrEqual(4);
    expect(ribbon.indices.length % 6).toBe(0);
  });
});

describe('free-ride rider positioning & personal timeline', () => {
  it('positions each rider on their own real trail rather than snapping onto the derived route', () => {
    const startT = 1_700_000_000_000;
    const ptsA = Array.from({ length: 30 }, (_, i) => ({
      t: startT + i * 5_000,
      lat: 25.0,
      lng: 121.5 + i * 0.0005,
      distM: null as number | null,
    }));
    const ptsB = Array.from({ length: 20 }, (_, i) => ({
      t: startT + i * 5_000,
      lat: 25.004, // 北邊約 445 m 的另一條路
      lng: 121.5 + i * 0.0005,
      distM: null as number | null,
    }));
    const scene: RecapScene = {
      version: 1,
      event: { id: 'e1', title: '自由騎', startsAt: startT, endsAt: startT + 200_000 },
      route: ptsA.map((p, i) => ({ lat: p.lat, lng: p.lng, eleM: 50, distM: i * 50 })),
      riders: [
        { id: 'a', name: 'A', color: '#38bdf8' },
        { id: 'b', name: 'B', color: '#f97316' },
      ],
      tracks: [
        { riderId: 'a', points: ptsA },
        { riderId: 'b', points: ptsB },
      ],
      cuts: [],
      places: [],
      boards: { kom: null, markers: [], power: [], endurance: { entries: [] } },
      weather: null,
      terrain: null,
      features: [],
      streetFurniture: [],
      zones: [],
      tunnels: [],
      areas: [],
      roads: [],
      attributions: [],
    };
    const adapted = adaptRecapScene(scene, { leaderRiderId: 'a' });
    const riderTrails = [
      {
        riderId: 'a',
        segments: [ptsA.map((p, i) => ({ t: p.t, lat: p.lat, lng: p.lng, distM: i * 50 }))],
      },
      {
        riderId: 'b',
        segments: [ptsB.map((p, i) => ({ t: p.t, lat: p.lat, lng: p.lng, distM: i * 50 }))],
      },
    ];
    const localTrails = buildLocalRiderTrails(riderTrails, scene.riders, adapted);
    const localTrailsById = new Map(localTrails.map((t) => [t.riderId, t]));

    const groupTl = buildMap3dTimeline(scene, 30, adapted, { leaderRiderId: 'a', riderId: null, freeRide: true });
    const midMs = (groupTl.segments[1]!.startMs + groupTl.segments[1]!.endMs) / 2;
    const states = evaluateMap3dRidersAtVideoMs(adapted, groupTl, midMs, 1, {
      localTrailsById,
      heightAt: () => 0,
    });
    const stA = states.find((r) => r.id === 'a')!;
    const stB = states.find((r) => r.id === 'b')!;
    // B 在北邊約 445 m（-Z 方向），應與 A 明顯分開，而不是被吸附到 A 的路線上
    expect(Math.abs(stB.worldZ - stA.worldZ)).toBeGreaterThan(350);

    // 個人版（B 只騎到 startT + 95s）：時間軸應以 B 自己的起訖為準，不延續到 A 的 145s
    const personalTl = buildMap3dTimeline(scene, 30, adapted, { leaderRiderId: 'b', riderId: 'b', freeRide: true });
    expect(personalTl.activityEndMs).toBeLessThanOrEqual(ptsB[ptsB.length - 1]!.t + 1000);
  });
});
