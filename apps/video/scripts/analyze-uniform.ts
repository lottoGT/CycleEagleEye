/**
 * 3D 地圖版時間軸量測（T-30-03）：跟拍對象每格前進距離、靜止段是否被跳過、其他車手單格瞬移。
 *   node --import tsx apps/video/scripts/analyze-uniform.ts --scene=<RecapScene.json> --timeline=painted|uniform [--rider=<id>] [--leader=<id>] [--json=<輸出>]
 * `--timeline=painted` 量舊的（手繪版）時間軸，`--timeline=uniform` 量 map3d 自己的等速時間軸；兩者用同一組量測，才能前後對照。
 * 場景 JSON 含軌跡座標，不可 commit。
 */
import fs from 'node:fs';
import { RecapScene } from '@cgel/shared';
import { adaptRecapScene, evaluateSceneRidersAtVideoMs, sampleRiderTrackAtTime } from '../src/painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';
import { selectGlowSubject } from '../src/shared/subject.js';
import { computeSubjectStepStats } from '../src/map3d/timelineMetrics.js';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};

const fps = 30;
const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
const kind = arg('timeline', 'uniform')!;
const riderId = arg('rider', '') || null;
const leaderRiderId = riderId ?? (arg('leader', '') || null);
const adapted = adaptRecapScene(scene, { leaderRiderId });
const timeline = kind === 'painted' ? buildPaintedTimeline(scene, fps, adapted, { leaderRiderId }) : buildMap3dTimeline(scene, fps, adapted, { leaderRiderId, riderId });

const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
const ascendSeg = timeline.segments.find((s) => s.kind === 'ascend')!;
const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;
// 與 droneCamera 相同的選人規則逐格走一遍（含 hysteresis）
const from = rideSeg.startFrame;
const to = finishSeg.startFrame; // 騎乘＋接近終點（跟拍到抵達）
const perFrame = [] as Array<ReturnType<typeof evaluateSceneRidersAtVideoMs>>;
const subjectIds: Array<string | null> = [];
let prev: string | null = null;
for (let f = 0; f <= to; f++) {
  const rs = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1);
  const ch = selectGlowSubject({ riderId, leaderRiderId: adapted.leaderRiderId, riders: rs.map((r) => ({ id: r.id, active: r.active, distM: r.distM })), previousId: prev });
  prev = ch.riderId;
  perFrame.push(rs);
  subjectIds.push(ch.riderId);
}

// 1. 跟拍對象每格前進距離（只看騎乘段內相鄰兩格都是同一人的）
const steps: number[] = [];
let switches = 0;
for (let f = from + 1; f < to; f++) {
  const a = subjectIds[f - 1];
  const b = subjectIds[f];
  if (a !== b) {
    switches++;
    continue;
  }
  const da = perFrame[f - 1]!.find((r) => r.id === a)?.distM;
  const db = perFrame[f]!.find((r) => r.id === b)?.distM;
  if (da === undefined || db === undefined) continue;
  steps.push(db - da);
}
const st = computeSubjectStepStats(steps);
console.log(`時間軸 ${kind}｜騎乘 ${from}-${rideSeg.endFrame}、接近 ${ascendSeg.startFrame}-${ascendSeg.endFrame}、終點慶祝 ${finishSeg.startFrame}-${finishSeg.endFrame}；跟拍對象換人 ${switches} 次`);
console.log(`跟拍對象每格前進（m，${steps.length} 格）：平均 ${st.mean.toFixed(2)}、標準差 ${st.std.toFixed(2)}、變異係數 ${(st.cv * 100).toFixed(1)}%、最小 ${st.min.toFixed(2)}、最大 ${st.max.toFixed(2)}、p1 ${st.p1.toFixed(2)}、p99 ${st.p99.toFixed(2)}`);
console.log(`  倒退格數（< 0）${st.negative}、停住格數（< 0.5 m）${st.stalled}、> 2 倍平均 ${st.over2x}、> 3 倍平均 ${st.over3x}`);

// 起訖各 20 格是車手位置平滑核（±0.6 s）在騎乘段邊界的緩入緩出，另外列出不含它們的統計
const inner = computeSubjectStepStats(steps.slice(20, Math.max(20, steps.length - 20)));
console.log(`  不含起訖各 20 格的緩動（${inner.count} 格）：平均 ${inner.mean.toFixed(2)}、標準差 ${inner.std.toFixed(3)}、變異係數 ${(inner.cv * 100).toFixed(2)}%、最小 ${inner.min.toFixed(2)}、最大 ${inner.max.toFixed(2)}`);

const jsonPath = arg('json');
if (jsonPath) {
  fs.writeFileSync(jsonPath, JSON.stringify({ switches, frames: steps.length, meanStepM: +st.mean.toFixed(3), stdStepM: +st.std.toFixed(3), cvPct: +(st.cv * 100).toFixed(2), innerCvPct: +(inner.cv * 100).toFixed(3), minStepM: +st.min.toFixed(2), maxStepM: +st.max.toFixed(2), negative: st.negative, stalled: st.stalled, over2x: st.over2x }, null, 2));
}

// 2. 靜止段：用跟拍對象（主要的領騎人）真實軌跡，連續 ≥ 3 s、速度 < 1 km/h 當靜止
const subjCounts = new Map<string, number>();
for (const id of subjectIds) if (id) subjCounts.set(id, (subjCounts.get(id) ?? 0) + 1);
const mainId = [...subjCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
const mainTrack = adapted.riders.find((r) => r.riderId === mainId);
if (mainTrack) {
  const t0 = timeline.activityTimeAtVideoMs(rideSeg.startMs);
  const t1 = timeline.activityTimeAtVideoMs(ascendSeg.endMs);
  const stationary: boolean[] = [];
  const binMs = 1000;
  const bins = Math.floor((t1 - t0) / binMs);
  for (let i = 0; i < bins; i++) {
    const a = sampleRiderTrackAtTime(mainTrack, t0 + i * binMs);
    const b = sampleRiderTrackAtTime(mainTrack, t0 + (i + 1) * binMs);
    stationary.push(a.active && b.active && Math.abs(b.distM - a.distM) / (binMs / 1000) < 1 / 3.6);
  }
  // 連續 ≥ 3 s 才算
  const isStop = new Array<boolean>(bins).fill(false);
  for (let i = 0; i < bins; ) {
    if (!stationary[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < bins && stationary[j]) j++;
    if (j - i >= 3) for (let k = i; k < j; k++) isStop[k] = true;
    i = j;
  }
  const stopSeconds = isStop.filter(Boolean).length;
  let framesInStop = 0;
  let framesTotal = 0;
  const visited = new Set<number>();
  for (let f = from; f < to; f++) {
    framesTotal++;
    const t = timeline.activityTimeAtVideoMs((f / fps) * 1000);
    const bin = Math.floor((t - t0) / binMs);
    if (bin >= 0 && bin < bins && isStop[bin]) {
      framesInStop++;
      visited.add(bin);
    }
  }
  // 時間軸上相鄰兩格之間跨過的活動秒數，若整段都是靜止就算「被跳過」
  let skipped = 0;
  for (let f = from + 1; f < to; f++) {
    const ta = timeline.activityTimeAtVideoMs(((f - 1) / fps) * 1000);
    const tb = timeline.activityTimeAtVideoMs((f / fps) * 1000);
    for (let i = Math.max(0, Math.floor((ta - t0) / binMs) + 1); i < Math.min(bins, Math.floor((tb - t0) / binMs)); i++) if (isStop[i]) skipped++;
  }
  console.log(`靜止（≥ 3 s 連續、< 1 km/h，${mainTrack.name}）：共 ${stopSeconds} 秒；時間軸直接跳過 ${skipped} 秒；落在靜止秒上的格 ${framesInStop}／${framesTotal}（${((framesInStop / framesTotal) * 100).toFixed(1)}%）`);
}

// 3. 其他車手（不是跟拍對象的）單格位移
const others: number[] = [];
const othersVsSubject: number[] = [];
for (let f = from + 1; f < to; f++) {
  const sid = subjectIds[f];
  const subjStep = Math.abs((perFrame[f]!.find((r) => r.id === sid)?.distM ?? 0) - (perFrame[f - 1]!.find((r) => r.id === sid)?.distM ?? 0));
  for (const r of perFrame[f]!) {
    if (r.id === sid) continue;
    const p = perFrame[f - 1]!.find((x) => x.id === r.id);
    if (!p || !p.active || !r.active) continue;
    const d = Math.abs(r.distM - p.distM);
    others.push(d);
    othersVsSubject.push(d - subjStep);
  }
}
if (others.length > 0) {
  const sorted = [...others].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
  const big = others.filter((d) => d > 30).length;
  console.log(`其他車手單格位移（m，${others.length} 格）：中位 ${q(0.5).toFixed(2)}、p99 ${q(0.99).toFixed(2)}、最大 ${sorted[sorted.length - 1]!.toFixed(2)}；> 30 m 的格 ${big}、> 100 m 的格 ${others.filter((d) => d > 100).length}、> 300 m 的格 ${others.filter((d) => d > 300).length}`);
}
