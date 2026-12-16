/**
 * 等速時間軸對整個場景的整合測試（陽明山 fixture，6 位車手）：
 * 領騎人中途停等 60 秒，其他車手照常前進，確認跟拍對象等速、靜止被跳過、其他車手跳過靜止時沒有瞬移。
 */
import { describe, expect, it } from 'vitest';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { adaptRecapScene, evaluateSceneRidersAtVideoMs, sampleRiderTrackAtTime, type AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import { computeSubjectStepStats } from './timelineMetrics.js';
import { buildMap3dTimeline } from './uniformTimeline.js';

const FPS = 30;
const scene = YANGMINGSHAN_SCENE_FIXTURE;
const base = adaptRecapScene(scene, { leaderRiderId: scene.riders[0]!.id });

/** 領騎人（第 1 位）在活動中段停住 stopMs，其他人不受影響 */
function withLeaderStop(stopMs: number): { adapted: AdaptedPaintedScene; stopFrom: number; stopTo: number } {
  const leader = base.riders[0]!;
  const pts = leader.points;
  const mid = pts[Math.floor(pts.length / 2)]!;
  const stopFrom = mid.t;
  const stopTo = mid.t + stopMs;
  const held = pts.filter((p) => p.t < stopFrom);
  held.push({ ...mid, t: stopFrom });
  held.push({ ...mid, t: stopTo });
  for (const p of pts) if (p.t > stopTo) held.push(p);
  // 停等期間領騎人的點不動，之後的點仍在原本的時刻（等於他在 stopTo 以後才從 mid 位置出發，需要補一段合理的追趕：直接接原點）
  const adapted = { ...base, riders: base.riders.map((r, i) => (i === 0 ? { ...r, points: held } : r)) } as AdaptedPaintedScene;
  return { adapted, stopFrom, stopTo };
}

describe('等速時間軸：fixture 場景', () => {
  const { adapted, stopFrom, stopTo } = withLeaderStop(60_000);
  const tl = buildMap3dTimeline(scene, FPS, adapted, { leaderRiderId: scene.riders[0]!.id });
  const ride = tl.segments.find((s) => s.kind === 'ride')!;
  const leader = adapted.riders[0]!;

  it('領騎人到達前每格前進距離的變異係數 < 5%，沒有倒退', () => {
    const ds: number[] = [];
    const reached = leader.points.find(p => p.distM >= adapted.totalRouteDistM)!;
    const lastMovingFrame = Math.floor(tl.videoMsAtActivityTime(reached.t) * FPS / 1000);
    expect(lastMovingFrame).toBeLessThan(tl.arrivalFrame);
    for (let f = ride.startFrame; f <= lastMovingFrame; f++) ds.push(sampleRiderTrackAtTime(leader, tl.activityTimeAtVideoMs((f / FPS) * 1000)).distM);
    const steps = ds.slice(1).map((d, i) => d - ds[i]!);
    const st = computeSubjectStepStats(steps);
    expect(st.cv).toBeLessThan(0.05);
    expect(st.negative).toBe(0);
  });

  it('領騎人停等的 60 秒沒有任何一格落在其中（時間軸直接跳過）', () => {
    let inside = 0;
    for (let f = ride.startFrame; f <= tl.arrivalFrame; f++) {
      const t = tl.activityTimeAtVideoMs((f / FPS) * 1000);
      if (t > stopFrom + 500 && t < stopTo - 500) inside++;
    }
    expect(inside).toBe(0);
  });

  it('其他車手跳過那段時只在自己真實的前後兩點之間移動：不倒退、單格位移有上限（平滑核把一次跳攤在約 1 秒內）', () => {
    const others = base.riders.slice(1).map((r) => r.riderId);
    const prev = new Map<string, number>();
    let maxStep = 0;
    let maxBack = 0;
    let subjectMean = 0;
    let n = 0;
    for (let f = ride.startFrame; f <= tl.arrivalFrame; f++) {
      const rs = evaluateSceneRidersAtVideoMs(adapted, tl, (f / FPS) * 1000, 1);
      const sid = rs[0]!;
      if (f > ride.startFrame + 1) {
        subjectMean += Math.abs(sid.distM - (prev.get(sid.id) ?? sid.distM));
        n++;
      }
      for (const r of rs) {
        if (!others.includes(r.id) || !r.active) continue;
        const p = prev.get(r.id);
        if (p !== undefined) {
          maxStep = Math.max(maxStep, r.distM - p);
          maxBack = Math.max(maxBack, p - r.distM);
        }
      }
      for (const r of rs) prev.set(r.id, r.distM);
    }
    const mean = subjectMean / Math.max(1, n);
    // 其他車手在領騎人停的 60 秒裡真實前進的距離：沒有平滑會在一格內跳完；有平滑核（13 個取樣點）時分成約 30 格的階梯，單格最多約 15%
    const skipped = Math.max(
      ...adapted.riders.slice(1).map((r) => sampleRiderTrackAtTime(r, stopTo).distM - sampleRiderTrackAtTime(r, stopFrom).distM),
    );
    console.info(`fixture 領騎人停 60 秒：其他車手這段真實前進 ${skipped.toFixed(0)} m，單格最大位移 ${maxStep.toFixed(1)} m（領騎人平均單格 ${mean.toFixed(2)} m）`);
    // 第 6 位車手在途中截斷。即使短片壓縮倍率高，淡出時也不能因平滑取樣減少而倒退。
    expect(maxBack).toBeLessThan(1e-6);
    expect(skipped).toBeGreaterThan(100);
    expect(maxStep).toBeLessThan(skipped * 0.2);
  });
});
