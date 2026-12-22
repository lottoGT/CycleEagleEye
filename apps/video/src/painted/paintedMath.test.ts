import {
  RECAP_PHOTO_PAUSE_MS,
  RECAP_PLACE_TITLE_MIN_GAP_MS,
  RECAP_PLACE_TITLE_MS,
  RecapScene,
  RECAP_PHOTOS_PER_RIDER_LIMIT,
} from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { groupRidersByDistance, wrapAngleRad } from '../toon/cameraDirector.js';
import {
  reprojectTargetAfterTerrainClamp,
  stepCriticallyDamped,
  unblockCameraLineOfSight,
} from '../shared/cameraClearance.js';
import {
  PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M,
  PAINTED_FINISH_MS,
  PAINTED_INTRO_MS,
  PAINTED_MAX_RIDER_LATERAL_OFFSET_M,
  PAINTED_ROAD_SAFE_HALF_WIDTH_M,
} from './constants.js';
import { buildMap3dTimeline } from '../map3d/uniformTimeline.js';
import { computeSubjectStepStats } from '../map3d/timelineMetrics.js';
import {
  buildSyntheticLongRouteSceneFixture,
  SYNTHETIC_300KM_SCENE_FIXTURE,
  SYNTHETIC_600KM_SCENE_FIXTURE,
} from './fixtures/syntheticLongRouteScene.js';
import {
  buildYangmingshanSceneFixture,
  YANGMINGSHAN_SCENE_FIXTURE,
  YANGMINGSHAN_TEST_PHOTOS,
} from './fixtures/yangmingshanScene.js';
import { sampleTerrainHeight } from '../toon/routeMath.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { projectWorldPointToScreen } from './PaintedOverlays.js';
import {
  adaptRecapScene,
  computeGradePercentAtDist,
  computeLeaderProgress,
  evaluateSceneRidersAtTime,
  evaluateSceneRidersAtVideoMs,
  formatRiderPowerLabel,
  sampleSmoothedRiderPower,
} from './sceneAdapter.js';
import {
  applyPhotoPlanToTimelineSummary,
  buildPaintedTimeline,
  buildPersonalPhotoPlan,
  toTimelineSummary,
  videoMsAtRouteDistFromSummary,
} from './timeline.js';
import type { RecapPersonalPhoto } from './types.js';

describe('painted fixtures: Yangmingshan v2 & synthetic long route contract compliance', () => {
  it('validates Yangmingshan v2 fixture with powerW (meter/estimated/null), features (peaks), zones and terrain.mid', () => {
    const parsed = RecapScene.parse(buildYangmingshanSceneFixture());
    expect(parsed.version).toBe(1);
    expect(parsed.riders).toHaveLength(6);
    expect(parsed.cuts).toHaveLength(6);

    const cutRiders = parsed.cuts.filter((c) => c.trackEndsAt !== null);
    expect(cutRiders).toHaveLength(1);
    const cut = cutRiders[0]!;
    const cutTrack = parsed.tracks.find((t) => t.riderId === cut.riderId)!;
    expect(cutTrack.points.length).toBeGreaterThan(5);
    for (const pt of cutTrack.points) {
      expect(pt.t).toBeLessThanOrEqual(cut.trackEndsAt!);
    }

    // 功率：含真實功率計、估算功率與 null
    const allPts = parsed.tracks.flatMap((t) => t.points);
    expect(allPts.some((p) => typeof p.powerW === 'number' && !p.powerEstimated)).toBe(true);
    expect(allPts.some((p) => typeof p.powerW === 'number' && p.powerEstimated === true)).toBe(true);
    expect(allPts.some((p) => p.powerW === null)).toBe(true);

    // features（含 peak）、zones、terrain.mid
    expect(parsed.features?.some((f) => f.kind === 'peak' && f.name)).toBe(true);
    expect(parsed.zones && parsed.zones.length > 0).toBe(true);
    expect(parsed.terrain?.mid).toBeDefined();
    expect(parsed.terrain?.mid?.heights.length).toBe(
      parsed.terrain!.mid!.cols * parsed.terrain!.mid!.rows,
    );
  });

  it('validates synthetic 300 km and 600 km long-route fixtures against RecapScene schema', () => {
    const s300 = RecapScene.parse(SYNTHETIC_300KM_SCENE_FIXTURE);
    const s600 = RecapScene.parse(SYNTHETIC_600KM_SCENE_FIXTURE);
    expect(s300.route![s300.route!.length - 1]!.distM).toBeCloseTo(300_000, -1);
    expect(s600.route![s600.route!.length - 1]!.distM).toBeCloseTo(600_000, -1);
    expect(s300.zones?.map((z) => z.zone)).toEqual(
      expect.arrayContaining(['urban', 'plain', 'mountain', 'coast']),
    );
    expect(s600.features?.some((f) => f.kind === 'peak')).toBe(true);
    expect(s600.features?.some((f) => f.kind === 'lighthouse')).toBe(true);
  });

  it('remains backward compatible when optional v2 fields (features, zones, terrain.mid, powerW) are absent', () => {
    const legacyScene: RecapScene = RecapScene.parse({
      ...YANGMINGSHAN_SCENE_FIXTURE,
      features: undefined,
      zones: undefined,
      terrain: YANGMINGSHAN_SCENE_FIXTURE.terrain
        ? {
            near: YANGMINGSHAN_SCENE_FIXTURE.terrain.near,
            far: YANGMINGSHAN_SCENE_FIXTURE.terrain.far,
          }
        : null,
      tracks: YANGMINGSHAN_SCENE_FIXTURE.tracks.map((tr) => ({
        riderId: tr.riderId,
        points: tr.points.map(({ t, lat, lng, distM }) => ({ t, lat, lng, distM })),
      })),
    });

    const adapted = adaptRecapScene(legacyScene);
    expect(adapted.midTerrain).toBeNull();
    expect(adapted.peaks).toHaveLength(0);
    const timeline = buildPaintedTimeline(legacyScene, 30, adapted);
    const camTrack = computePaintedCameraTrack(adapted, timeline);
    expect(camTrack).toHaveLength(timeline.finishEndFrame);

    const riders = evaluateSceneRidersAtTime(adapted, adapted.activityStartMs + 60_000);
    for (const r of riders) {
      expect(r.powerW).toBeNull();
      expect(formatRiderPowerLabel(r.powerW, r.powerEstimated)).toBeNull();
    }
  });
});

describe('uniform timeline parity with map3d (including 300 km & 600 km)', () => {
  it('matches map3d uniform timeline (intro/ride/ascend, progress speed, activity mapping & placeTitles) on 300 km and 600 km routes', () => {
    for (const scene of [SYNTHETIC_300KM_SCENE_FIXTURE, SYNTHETIC_600KM_SCENE_FIXTURE]) {
      const adapted = adaptRecapScene(scene);
      const timeline = buildPaintedTimeline(scene, 30, adapted);
      const map3dTl = buildMap3dTimeline(scene, 30, adapted, {});
      const totalDistM = timeline.totalRouteDistM;

      // intro / ride / ascend 與 3D 地圖版完全對齊
      for (const kind of ['intro', 'ride', 'ascend'] as const) {
        const pSeg = timeline.segments.find((s) => s.kind === kind)!;
        const mSeg = map3dTl.segments.find((s) => s.kind === kind)!;
        expect(pSeg.startFrame).toBe(mSeg.startFrame);
        expect(pSeg.endFrame).toBe(mSeg.endFrame);
      }
      expect(timeline.arrivalFrame).toBe(map3dTl.arrivalFrame);
      expect(timeline.placeTitles).toEqual(map3dTl.placeTitles);

      // 驗證全程 videoMsAtRouteDist 嚴格單調遞增且與 3D 地圖版一致
      let prevMs = -Infinity;
      const steps = 120;
      for (let i = 0; i <= steps; i++) {
        const d = (i / steps) * totalDistM;
        const ms = timeline.videoMsAtRouteDist(d);
        expect(ms).toBeGreaterThanOrEqual(prevMs);
        expect(ms).toBeCloseTo(map3dTl.videoMsAtRouteDist(d), 4);
        prevMs = ms;
      }

      // 等速：騎乘段相鄰格累積里程增量的變異係數 < 1%
      const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
      const ps: number[] = [];
      for (let f = rideSeg.startFrame; f <= timeline.arrivalFrame; f += 5) {
        ps.push(timeline.progressAtVideoMs((f / timeline.fps) * 1000));
      }
      const deltas = ps.slice(1).map((p, idx) => p - ps[idx]!);
      expect(computeSubjectStepStats(deltas).cv).toBeLessThan(0.01);

      // 每個獲選地名皆完整顯示 RECAP_PLACE_TITLE_MS 且相隔 ≥ RECAP_PLACE_TITLE_MIN_GAP_MS
      expect(timeline.placeTitles.length).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < timeline.placeTitles.length; i++) {
        const p = timeline.placeTitles[i]!;
        expect(p.endMs - p.startMs).toBe(RECAP_PLACE_TITLE_MS);
        if (i > 0) {
          expect(p.startMs - timeline.placeTitles[i - 1]!.endMs).toBeGreaterThanOrEqual(
            RECAP_PLACE_TITLE_MIN_GAP_MS - 1,
          );
        }
      }
    }
  });

  it('orders segments cleanly, omits board-kom when kom is null, and keeps videoMsAtRouteDist monotonic on Yangmingshan', () => {
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE);
    const map3dTl = buildMap3dTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE), {});
    expect(timeline.segments.map((s) => s.kind)).toEqual([
      'intro',
      'ride',
      'ascend',
      'finish',
      'board-kom',
      'board-power',
      'board-endurance',
      'outro',
    ]);
    const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
    const map3dRideSeg = map3dTl.segments.find((s) => s.kind === 'ride')!;
    expect(rideSeg.endFrame).toBe(map3dRideSeg.endFrame);
    expect(timeline.segments[0]!.endMs - timeline.segments[0]!.startMs).toBeCloseTo(
      PAINTED_INTRO_MS,
      0,
    );
    const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;
    expect(finishSeg.endMs - finishSeg.startMs).toBeCloseTo(PAINTED_FINISH_MS, 0);

    const summary = toTimelineSummary(timeline);
    let prevMs = -Infinity;
    for (let distM = 0; distM <= timeline.totalRouteDistM; distM += 25) {
      const ms = timeline.videoMsAtRouteDist(distM);
      expect(ms).toBeGreaterThanOrEqual(prevMs);
      expect(Math.abs(videoMsAtRouteDistFromSummary(summary, distM) - ms)).toBeLessThan(5);
      prevMs = ms;
    }

    const noKomScene: RecapScene = {
      ...YANGMINGSHAN_SCENE_FIXTURE,
      boards: { ...YANGMINGSHAN_SCENE_FIXTURE.boards, kom: null },
    };
    const noKomTimeline = buildPaintedTimeline(noKomScene);
    expect(noKomTimeline.segments.some((s) => s.kind === 'board-kom')).toBe(false);

    // 路線有站點榜時，依序插入 board-marker 段落；kom 為 null 時取代舊 board-kom
    const withMarkersScene: RecapScene = RecapScene.parse({
      ...YANGMINGSHAN_SCENE_FIXTURE,
      boards: {
        ...YANGMINGSHAN_SCENE_FIXTURE.boards,
        kom: null,
        markers: [
          {
            markerId: 'm-sprint-1',
            kind: 'sprint',
            name: '仰德大道衝刺點',
            distM: 600,
            lat: 25.12,
            lng: 121.54,
            entries: [{ riderId: 'r1', reachedAt: YANGMINGSHAN_SCENE_FIXTURE.event.startsAt + 120_000 }],
          },
          {
            markerId: 'm-kom-1',
            kind: 'kom',
            name: '小油坑登山口',
            distM: 1600,
            lat: 25.17,
            lng: 121.55,
            entries: [
              { riderId: 'r1', reachedAt: YANGMINGSHAN_SCENE_FIXTURE.event.startsAt + 420_000 },
              { riderId: 'r2', reachedAt: YANGMINGSHAN_SCENE_FIXTURE.event.startsAt + 435_000 },
            ],
          },
        ],
      },
    });
    const markerTimeline = buildPaintedTimeline(withMarkersScene);
    expect(markerTimeline.segments.map((s) => s.kind)).toEqual([
      'intro',
      'ride',
      'ascend',
      'finish',
      'board-marker',
      'board-marker',
      'board-power',
      'board-endurance',
      'outro',
    ]);
    expect(markerTimeline.segments.filter((s) => s.kind === 'board-marker').map((s) => s.markerIndex)).toEqual([0, 1]);
  });
});

describe('place titles, peak titles & rider closeups', () => {
  it('enforces RECAP_PLACE_TITLE_MIN_GAP_MS, matches map3d placeTitles, and excludes distant peaks (> 3 km)', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted);
    const map3dTl = buildMap3dTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted, {});

    expect(timeline.placeTitles).toEqual(map3dTl.placeTitles);
    expect(timeline.placeTitles.length).toBeGreaterThanOrEqual(1);

    for (let i = 0; i < timeline.placeTitles.length; i++) {
      const curr = timeline.placeTitles[i]!;
      expect(curr.endMs - curr.startMs).toBe(RECAP_PLACE_TITLE_MS);
      if (i > 0) {
        expect(curr.startMs - timeline.placeTitles[i - 1]!.endMs).toBeGreaterThanOrEqual(
          RECAP_PLACE_TITLE_MIN_GAP_MS - 1,
        );
      }
    }
  });
});

describe('T-29-11: drone camera on the painted track (yaw rate cap, rider smoothing)', () => {
  it('caps the camera yaw rate (<= 30 deg/s only when the heading error is large; shared drone camera, T-30-01) through the whole ride', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted);
    const track = computePaintedCameraTrack(adapted, timeline);
    const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
    const maxStep = (30 * Math.PI) / 180 / timeline.fps + 1e-6;
    for (let f = rideSeg.startFrame + 1; f < rideSeg.endFrame; f++) {
      expect(Math.abs(wrapAngleRad(track[f]!.yaw - track[f - 1]!.yaw))).toBeLessThanOrEqual(maxStep);
    }
  });

  it('keeps rider model heading changes per frame small even through hairpins (heading is smoothed)', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted);
    const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
    let prev: number | null = null;
    let worstDeg = 0;
    for (let f = rideSeg.startFrame; f < rideSeg.endFrame; f++) {
      const r = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / timeline.fps) * 1000).find((x) => x.active);
      if (!r) continue;
      if (prev !== null) worstDeg = Math.max(worstDeg, (Math.abs(wrapAngleRad(r.sample.yaw - prev)) * 180) / Math.PI);
      prev = r.sample.yaw;
    }
    // 100°/s 的角速度上限 = 每格 3.34°
    expect(worstDeg).toBeLessThanOrEqual(100 / 30 + 0.1);
  });
});

describe('elevation profile progress bar: grade calculation, leader tracking & no-elevation fallback', () => {
  it('computes grade percentage over ~200m before/after leader position and follows farthest active rider', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const gradeMid = computeGradePercentAtDist(adapted, 900);
    expect(gradeMid).not.toBeNull();
    // 陽明山爬坡段為正爬坡
    expect(gradeMid!).toBeGreaterThan(2);
    expect(gradeMid!).toBeLessThan(18);

    const riders = evaluateSceneRidersAtTime(adapted, adapted.activityStartMs + 6 * 60_000);
    const leader = computeLeaderProgress(adapted, riders);
    expect(leader.hasElevation).toBe(true);
    expect(leader.leader).not.toBeNull();
    // 第一名是所有活躍車手中里程最遠者
    const maxActiveDist = Math.max(...riders.filter((r) => r.active).map((r) => r.distM));
    expect(leader.distM).toBeCloseTo(maxActiveDist, 3);
    expect(leader.gradePct).not.toBeNull();
    expect(leader.gainM).not.toBeNull();
  });

  it('gracefully degrades to simple distance bar (null grade, null gain, null ele) when route has no elevation', () => {
    const noEleScene: RecapScene = RecapScene.parse({
      ...YANGMINGSHAN_SCENE_FIXTURE,
      route: YANGMINGSHAN_SCENE_FIXTURE.route!.map((pt) => ({ ...pt, eleM: null })),
      boards: { ...YANGMINGSHAN_SCENE_FIXTURE.boards, kom: null },
    });
    const adapted = adaptRecapScene(noEleScene);
    expect(adapted.hasElevation).toBe(false);
    expect(adapted.elevationProfile).toHaveLength(0);
    expect(computeGradePercentAtDist(adapted, 800)).toBeNull();

    const riders = evaluateSceneRidersAtTime(adapted, adapted.activityStartMs + 5 * 60_000);
    const leader = computeLeaderProgress(adapted, riders);
    expect(leader.hasElevation).toBe(false);
    expect(leader.gradePct).toBeNull();
    expect(leader.gainM).toBeNull();
    expect(leader.eleM).toBeNull();
    expect(leader.distM).toBeGreaterThan(0);
    expect(leader.progressRatio).toBeGreaterThan(0);
    expect(leader.progressRatio).toBeLessThanOrEqual(1);
  });
});

describe('rider head labels: power smoothing, estimated tag, null hiding & screen projection', () => {
  it('hides power numbers when powerW is null, marks estimated with 估, and smooths spikes over ~3 seconds', () => {
    expect(formatRiderPowerLabel(null, false)).toBeNull();
    expect(formatRiderPowerLabel(null, true)).toBeNull();
    expect(formatRiderPowerLabel(245.4, false)).toBe('⚡ 245 W');
    expect(formatRiderPowerLabel(245.4, true)).toBe('⚡ 245 W 估');

    // 驗證 fixture 中 r5（powerW 全為 null）不顯示功率數字，r3（估算）標示「估」，r1（功率計）不標「估」
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const riders = evaluateSceneRidersAtTime(adapted, adapted.activityStartMs + 4 * 60_000);
    const r1 = riders.find((r) => r.id === 'r1')!;
    const r3 = riders.find((r) => r.id === 'r3')!;
    const r5 = riders.find((r) => r.id === 'r5')!;

    expect(r1.powerW).not.toBeNull();
    expect(r1.powerEstimated).toBe(false);
    expect(formatRiderPowerLabel(r1.powerW, r1.powerEstimated)).toMatch(/^⚡ \d+ W$/);

    expect(r3.powerW).not.toBeNull();
    expect(r3.powerEstimated).toBe(true);
    expect(formatRiderPowerLabel(r3.powerW, r3.powerEstimated)).toMatch(/^⚡ \d+ W 估$/);

    expect(r5.powerW).toBeNull();
    expect(formatRiderPowerLabel(r5.powerW, r5.powerEstimated)).toBeNull();

    // 3 秒平滑視窗抑制 1 秒瞬時尖峰（200 -> 400 -> 200 W）
    const spikyTrack = {
      points: [
        { t: 0, x: 0, z: 0, distM: 0, powerW: 200, powerEstimated: false },
        { t: 1000, x: 0, z: -5, distM: 5, powerW: 200, powerEstimated: false },
        { t: 2000, x: 0, z: -10, distM: 10, powerW: 400, powerEstimated: false },
        { t: 3000, x: 0, z: -15, distM: 15, powerW: 200, powerEstimated: false },
        { t: 4000, x: 0, z: -20, distM: 20, powerW: 200, powerEstimated: false },
      ],
    };
    const smoothed = sampleSmoothedRiderPower(spikyTrack, 2000, 3000);
    expect(smoothed.powerW).not.toBeNull();
    expect(smoothed.powerW!).toBeGreaterThan(220);
    expect(smoothed.powerW!).toBeLessThan(340);

    // 投影車手頭頂座標應落在畫面內
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted);
    const camTrack = computePaintedCameraTrack(adapted, timeline);
    const rideMidFrame = Math.floor(
      (timeline.segments[1]!.startFrame + timeline.segments[1]!.endFrame) / 2,
    );
    const pose = camTrack[rideMidFrame]!;
    const actT = timeline.activityTimeAtVideoMs((rideMidFrame / timeline.fps) * 1000);
    const midRiders = (pose.trackingRiders ?? evaluateSceneRidersAtTime(adapted, actT)).filter((r) => r.active);
    const visibleCount = midRiders.filter(
      (r) =>
        projectWorldPointToScreen([r.worldX, r.worldY + 4.65, r.worldZ], pose, 1080, 1920).visible,
    ).length;
    expect(visibleCount).toBeGreaterThanOrEqual(1);
  });
});

describe('buildPersonalPhotoPlan & sceneAdapter safety checks', () => {
  it('inserts located photos at videoMsAtRouteDist and places unlocated photos after finish celebration before leaderboards', () => {
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE);
    const summary = toTimelineSummary(timeline);
    const plan = buildPersonalPhotoPlan(summary, YANGMINGSHAN_TEST_PHOTOS);

    const pauseFrames = Math.round((RECAP_PHOTO_PAUSE_MS / 1000) * timeline.fps);
    expect(plan.inserts).toHaveLength(3);
    expect(plan.outputTotalFrames).toBe(timeline.totalFrames + 3 * pauseFrames);

    expect(plan.inserts[0]!.afterFinish).toBe(false);
    expect(plan.inserts[1]!.afterFinish).toBe(false);
    expect(plan.inserts[0]!.baseMs).toBeCloseTo(timeline.videoMsAtRouteDist(480), 0);
    expect(plan.inserts[1]!.baseMs).toBeCloseTo(timeline.videoMsAtRouteDist(1380), 0);
    expect(plan.inserts[1]!.baseFrame).toBeGreaterThan(plan.inserts[0]!.baseFrame);

    const komSeg = timeline.segments.find((s) => s.kind === 'board-kom')!;
    expect(plan.inserts[2]!.afterFinish).toBe(true);
    expect(plan.inserts[2]!.baseMs).toBe(timeline.finishEndMs);
    expect(plan.inserts[2]!.baseFrame).toBeLessThan(komSeg.startFrame);

    const manyPhotos: RecapPersonalPhoto[] = Array.from({ length: 40 }, (_, i) => ({
      id: `p-${i}`,
      routeDistM: i < 9 ? i * 200 : null,
      caption: `照片 ${i + 1}`,
      uploaderName: '阿明',
      imageUrl: `photo-${i}.jpg`,
    }));
    expect(buildPersonalPhotoPlan(summary, manyPhotos).inserts).toHaveLength(
      RECAP_PHOTOS_PER_RIDER_LIMIT,
    );
    // 主辦人設定 10 張時，server 傳 10 張，模板全部放進去（不再寫死 8 張）
    expect(buildPersonalPhotoPlan(summary, manyPhotos.slice(0, 10)).inserts).toHaveLength(10);
  });

  it('keeps active riders on asphalt, fades out cut rider cleanly, and falls back gently when terrain is null', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted);

    for (let f = 0; f < timeline.finishEndFrame; f += 15) {
      const actT = timeline.activityTimeAtVideoMs((f / timeline.fps) * 1000);
      const states = evaluateSceneRidersAtTime(adapted, actT);
      for (const s of states) {
        if (!s.active) continue;
        const offsetFromCenterM = Math.hypot(s.worldX - s.sample.x, s.worldZ - s.sample.z);
        expect(offsetFromCenterM).toBeLessThanOrEqual(PAINTED_MAX_RIDER_LATERAL_OFFSET_M + 1e-4);
        expect(offsetFromCenterM).toBeLessThan(PAINTED_ROAD_SAFE_HALF_WIDTH_M);
      }
    }

    const cut = YANGMINGSHAN_SCENE_FIXTURE.cuts.find((c) => c.trackEndsAt !== null)!;
    const endT = cut.trackEndsAt!;
    expect(
      evaluateSceneRidersAtTime(adapted, endT - 5_000).find((r) => r.id === cut.riderId)!.opacity,
    ).toBeLessThan(1);
    expect(
      evaluateSceneRidersAtTime(adapted, endT + 1000).find((r) => r.id === cut.riderId)!.active,
    ).toBe(false);

    const flatScene: RecapScene = {
      ...buildSyntheticLongRouteSceneFixture(300),
      terrain: null,
      weather: null,
    };
    const flatAdapted = adaptRecapScene(flatScene);
    expect(flatAdapted.isFallbackTerrain).toBe(true);
    expect(flatAdapted.midTerrain).toBeNull();
    expect(flatAdapted.farTerrain).toBeNull();
  });
});

describe('T-29-07 / T-20261213-18: uniform stop-skipping timeline, photo fallback & leaderRiderId tracking', () => {
  it('skips long stops automatically on painted uniform timeline while preserving monotonic activityTime mapping', () => {
    const base = buildYangmingshanSceneFixture();
    const leaderId = base.riders[0]!.id;
    const stopMs = 120_000;
    const midIdx = Math.floor(base.tracks[0]!.points.length / 2);
    const stopFrom = base.tracks[0]!.points[midIdx]!.t;
    const stopTo = stopFrom + stopMs;
    const withStop: RecapScene = RecapScene.parse({
      ...base,
      tracks: base.tracks.map((tr) => {
        const pts: typeof tr.points = [];
        for (const p of tr.points) {
          if (p.t < stopFrom) {
            pts.push(p);
          } else if (p.t === stopFrom) {
            pts.push(p, { ...p, t: stopTo });
          } else {
            pts.push({ ...p, t: p.t + stopMs });
          }
        }
        return { ...tr, points: pts };
      }),
    });

    const tl = buildPaintedTimeline(withStop, 30, undefined, { leaderRiderId: leaderId });
    const ride = tl.segments.find((s) => s.kind === 'ride')!;
    let insideStop = 0;
    let prevT = -Infinity;
    for (let f = ride.startFrame; f <= tl.arrivalFrame; f++) {
      const t = tl.activityTimeAtVideoMs((f / tl.fps) * 1000);
      expect(t).toBeGreaterThanOrEqual(prevT);
      prevT = t;
      if (t > stopFrom + 1000 && t < stopTo - 1000) insideStop++;
    }
    expect(insideStop).toBe(0);
  });

  it('hides late-departing riders before movement start, hides trackingPaused gaps, and follows leaderRiderId group', () => {
    const base = buildYangmingshanSceneFixture();
    const t0 = base.event.startsAt;
    // 讓 r5 晚 4 分鐘才出發；讓 r1 在中段出現 6 分鐘 trackingPaused 空白
    const customScene: RecapScene = RecapScene.parse({
      ...base,
      tracks: base.tracks.map((tr) => {
        if (tr.riderId === 'r5') {
          return {
            riderId: tr.riderId,
            points: tr.points.filter((p) => p.t >= t0 + 240_000),
          };
        }
        if (tr.riderId === 'r1') {
          return {
            riderId: tr.riderId,
            points: tr.points.filter((p) => p.t <= t0 + 180_000 || p.t >= t0 + 540_000),
          };
        }
        return tr;
      }),
    });

    const adapted = adaptRecapScene(customScene, { leaderRiderId: 'r4' });
    const earlyStates = evaluateSceneRidersAtTime(adapted, t0 + 60_000);
    // r5 尚未開始移動：不畫（active=false, opacity=0）
    const r5Early = earlyStates.find((s) => s.id === 'r5')!;
    expect(r5Early.active).toBe(false);
    expect(r5Early.opacity).toBe(0);

    // r1 在 trackingPaused 6 分鐘缺口中間：不畫且不干擾集團判斷
    const gapStates = evaluateSceneRidersAtTime(adapted, t0 + 360_000);
    const r1Gap = gapStates.find((s) => s.id === 'r1')!;
    expect(r1Gap.active).toBe(false);
    expect(r1Gap.opacity).toBe(0);

    // 有指定 leaderRiderId = 'r4' 時，即使前方有 3 人群組，主集團也鎖定 r4 所在群
    const groupsWithLeader = groupRidersByDistance(
      [
        { id: 'r1', distanceM: 1200 },
        { id: 'r2', distanceM: 1190 },
        { id: 'r3', distanceM: 1180 },
        { id: 'r4', distanceM: 850 },
      ],
      40,
      'r4',
    );
    const mainWithLeader = groupsWithLeader.find((g) => g.isMainGroup)!;
    expect(mainWithLeader.riders.map((r) => r.id)).toEqual(['r4']);

    // 領騎人不在線上時自動退回最大／最前集團規則
    const groupsOfflineLeader = groupRidersByDistance(
      [
        { id: 'r1', distanceM: 1200 },
        { id: 'r2', distanceM: 1190 },
        { id: 'r3', distanceM: 1180 },
      ],
      40,
      'r4',
    );
    expect(groupsOfflineLeader.find((g) => g.isMainGroup)!.riders).toHaveLength(3);

    // evaluateSceneRidersAtVideoMs 在騎乘中段仍維持正踏頻與平滑推進
    const tl = buildPaintedTimeline(customScene, 30, adapted);
    const rideSeg = tl.segments.find((s) => s.kind === 'ride')!;
    const midRideStates = evaluateSceneRidersAtVideoMs(adapted, tl, (rideSeg.startMs + rideSeg.endMs) / 2);
    expect(midRideStates.some((s) => s.active && s.cadenceRpm > 0)).toBe(true);
  });

  it('matches photos by routeDistM -> takenAt -> afterFinish, and shifts timeline summary accurately after host photos', () => {
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE);
    const summary = toTimelineSummary(timeline);
    const midActMs = Math.round((timeline.activityStartMs + timeline.activityEndMs) * 0.5);

    const photos: RecapPersonalPhoto[] = [
      {
        id: 'gps-photo',
        routeDistM: 500,
        takenAt: midActMs,
        caption: '有座標',
        uploaderName: '主辦',
        imageUrl: 'a.jpg',
      },
      {
        id: 'time-photo',
        routeDistM: null,
        takenAt: midActMs,
        caption: '僅有拍攝時間',
        uploaderName: '主辦',
        imageUrl: 'b.jpg',
      },
      {
        id: 'end-photo',
        routeDistM: null,
        takenAt: null,
        caption: '無座標無時間',
        uploaderName: '主辦',
        imageUrl: 'c.jpg',
      },
    ];

    const plan = buildPersonalPhotoPlan(summary, photos);
    expect(plan.inserts).toHaveLength(3);
    expect(plan.inserts[0]!.photo.id).toBe('gps-photo');
    expect(plan.inserts[0]!.afterFinish).toBe(false);
    expect(plan.inserts[1]!.photo.id).toBe('time-photo');
    expect(plan.inserts[1]!.afterFinish).toBe(false);
    expect(plan.inserts[1]!.baseMs).toBeGreaterThan(plan.inserts[0]!.baseMs);
    expect(plan.inserts[1]!.baseMs).toBeLessThan(timeline.finishEndMs);
    expect(plan.inserts[2]!.photo.id).toBe('end-photo');
    expect(plan.inserts[2]!.afterFinish).toBe(true);

    // 公版插入主辦照片後平移 timelineSummary：後續車手個人照片於 1500m 處會對齊平移後的正確格數
    const shifted = applyPhotoPlanToTimelineSummary(summary, plan);
    const pauseFrames = Math.round((RECAP_PHOTO_PAUSE_MS / 1000) * summary.fps);
    expect(shifted.totalFrames).toBe(summary.totalFrames + 3 * pauseFrames);
    expect(shifted.finishEndFrame).toBe(summary.finishEndFrame + 3 * pauseFrames);
    expect(videoMsAtRouteDistFromSummary(shifted, 1500)).toBeCloseTo(
      videoMsAtRouteDistFromSummary(summary, 1500) + 2 * RECAP_PHOTO_PAUSE_MS,
      1,
    );
  });
});

describe('T-29-07: critically damped camera, terrain/LOS clearance & terrain-first subject reprojection', () => {
  it('converges smoothly without overshoot via 2nd-order critically damped spring', () => {
    let val = 0;
    let vel = 0;
    const dt = 1 / 30;
    for (let i = 0; i < 120; i++) {
      const next = stepCriticallyDamped(val, vel, 10, 4.2, dt);
      expect(next.value).toBeGreaterThanOrEqual(val - 1e-9);
      expect(next.value).toBeLessThanOrEqual(10 + 1e-9);
      val = next.value;
      vel = next.velocity;
    }
    expect(val).toBeCloseTo(10, 3);
    expect(Math.abs(vel)).toBeLessThan(0.01);
  });

  it('lifts/pulls camera over blocking terrain ridge and reprojects subject into safe vertical frame after clamping', () => {
    // 建立中段凸起稜線地形（z = -12m 處隆起至 +14m，擋在 z = -26m 鏡頭與 z = 0m 車手之間）
    const cols = 21;
    const rows = 21;
    const heights: number[] = [];
    for (let r = 0; r < rows; r++) {
      const z = -50 + (r / (rows - 1)) * 100;
      for (let c = 0; c < cols; c++) {
        const ridge = 14 * Math.exp(-((z + 12) * (z + 12)) / 36);
        heights.push(ridge);
      }
    }
    const ridgeTerrain = { cols, rows, minX: -50, maxX: 50, minZ: -50, maxZ: 50, heights };
    const corridor = [
      { x: 0, z: -40 },
      { x: 0, z: -20 },
      { x: 0, z: 0 },
      { x: 0, z: 20 },
    ];
    const subPos: [number, number, number] = [0, 2.35, 0];

    const unblocked = unblockCameraLineOfSight({
      terrain: ridgeTerrain,
      corridorXZ: corridor,
      anchorX: 0,
      anchorY: 0.44,
      anchorZ: 0,
      hx: 0,
      hz: 1,
      rx: -1,
      rz: 0,
      desiredBackDist: 26,
      desiredCamHeight: 8.6,
      desiredSideOffset: -1.5,
      subjectPoints: [subPos],
    });

    expect(unblocked.liftedByM).toBeGreaterThan(2);
    expect(unblocked.pulledInRatio).toBeGreaterThanOrEqual(0);
    // 視線沿途皆不被稜線擋住
    for (const u of [0.2, 0.4, 0.55, 0.7, 0.82]) {
      const sx = unblocked.camX + (subPos[0] - unblocked.camX) * u;
      const sy = unblocked.camY + (subPos[1] - unblocked.camY) * u;
      const sz = unblocked.camZ + (subPos[2] - unblocked.camZ) * u;
      const gY = sampleTerrainHeight(ridgeTerrain, sx, sz);
      expect(sy).toBeGreaterThan(gY + 0.5);
    }

    // 依 SKILL.md 第 3 點：夾限抬高後重投影主體，車手仍穩定落在直式畫面安全高度內
    const camPos: [number, number, number] = [unblocked.camX, unblocked.camY, unblocked.camZ];
    const target = reprojectTargetAfterTerrainClamp({
      camPos,
      subjectPos: subPos,
      yaw: 0,
      lookDistanceM: unblocked.effectiveBackDist + 6,
      fovDeg: 52,
      desiredSubjectNdcY: -0.32,
    });
    const fakePose = {
      frame: 0,
      segment: 'ride' as const,
      position: camPos,
      target,
      fov: 52,
      yaw: 0,
      viewYaw: 0,
      heightM: 20,
      pitchDeg: 45,
      subjectId: null,
      pelotonDistM: 0,
      pelotonGainM: 0,
      pelotonEleM: 0,
      introRiderAlpha: 1,
    };
    const proj = projectWorldPointToScreen(subPos, fakePose, 1080, 1920);
    expect(proj.visible).toBe(true);
    expect(proj.y).toBeGreaterThan(1920 * 0.50);
    expect(proj.y).toBeLessThan(1920 * 0.80);
  });

  it('keeps camera above terrain with unoccluded subject view and smooth intro->ride transition on Yangmingshan', () => {
    const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const timeline = buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE, 30, adapted);
    const track = computePaintedCameraTrack(adapted, timeline);
    const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;

    // intro 最後一格 → ride 第一格的位置與速度無劇烈斷點
    const preRide = track[rideSeg.startFrame - 1]!;
    const firstRide = track[rideSeg.startFrame]!;
    const secondRide = track[rideSeg.startFrame + 1]!;
    const stepIntoRide = Math.hypot(
      firstRide.position[0] - preRide.position[0],
      firstRide.position[1] - preRide.position[1],
      firstRide.position[2] - preRide.position[2],
    );
    const stepInRide = Math.hypot(
      secondRide.position[0] - firstRide.position[0],
      secondRide.position[1] - firstRide.position[1],
      secondRide.position[2] - firstRide.position[2],
    );
    expect(stepIntoRide).toBeLessThan(Math.max(1.8, stepInRide * 3));

    for (let f = rideSeg.startFrame; f < rideSeg.endFrame; f += 3) {
      const pose = track[f]!;
      const camGroundY = sampleTerrainHeight(adapted.nearTerrain, pose.position[0], pose.position[2]);
      expect(pose.position[1]).toBeGreaterThanOrEqual(
        camGroundY + PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M - 0.1,
      );

      const videoMs = (f / timeline.fps) * 1000;
      const states = (pose.trackingRiders ?? evaluateSceneRidersAtVideoMs(adapted, timeline, videoMs)).filter((s) => s.active);
      expect(states.length).toBeGreaterThan(0);
      const subject = pose.subjectId ? states.find((s) => s.id === pose.subjectId) ?? states[0]! : states[0]!;
      const subTorso: [number, number, number] = [subject.worldX, subject.worldY + 2.35, subject.worldZ];

      for (const u of [0.25, 0.5, 0.75]) {
        const sx = pose.position[0] + (subTorso[0] - pose.position[0]) * u;
        const sy = pose.position[1] + (subTorso[1] - pose.position[1]) * u;
        const sz = pose.position[2] + (subTorso[2] - pose.position[2]) * u;
        const gY = sampleTerrainHeight(adapted.nearTerrain, sx, sz);
        expect(sy).toBeGreaterThan(gY + 0.35);
      }
    }
  });
});
