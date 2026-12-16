/**
 * 世界地名與路名牌的停留時間量測（T-30-05，不渲染畫面）：用與影片相同的排程（map3d/overlayPlan.ts），輸出
 * 每份影片顯示的標籤數、每個標籤的停留秒數（總顯示與完整可讀）的中位數與最小值、不到 2.5 秒的個數（規格要 0）。
 *   npx tsx apps/video/scripts/analyze-labels.ts --scene=<scene.json> --map=<map.json> [--old]
 * --old：改用 T-30-01 的舊規則（逐格貪婪、淡入淡出各 10 格、最短連續 20 格）量同一份資料，當對照。
 * 場景含座標，只放暫存，不可 commit；輸出只有統計與景點名字。
 */
import fs from 'node:fs';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '../src/painted/constants.js';
import { adaptRecapScene } from '../src/painted/sceneAdapter.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { computeDroneCameraTrack, DRONE_PRESET_MAP3D } from '../src/shared/droneCamera.js';
import { evaluateMap3dRidersAtVideoMs } from '../src/map3d/riderStates.js';
import { buildOverlayPlan } from '../src/map3d/overlayPlan.js';
import { bridgePlateAt, bridgePlateStats } from '../src/map3d/bridgePlates.js';
import { labelDwellStats } from '../src/map3d/labels.js';
import { projectToScreen } from '../src/shared/droneCamera.js';

const arg = (name: string, def?: string) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const fps = 30;
const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(arg('map')!, 'utf8')));
const adapted = adaptRecapScene(scene, { leaderRiderId: null });
const timeline = buildMap3dTimeline(scene, fps, adapted, { leaderRiderId: null, riderId: null });
const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
// 候選俯角對照：--pitch=<度> --pitch-min=<度> --pitch-max=<度> --ndc=<車手畫面位置>
const num = (name: string) => (arg(name) !== undefined ? Number(arg(name)) : undefined);
const override = Object.fromEntries(
  Object.entries({ pitchDeg: num('pitch'), pitchMinDeg: num('pitch-min'), pitchMaxDeg: num('pitch-max'), subjectNdcY: num('ndc') }).filter(([, v]) => v !== undefined),
);
const frames = computeDroneCameraTrack(adapted, timeline, { riderId: null, heightAt, preset: { ...DRONE_PRESET_MAP3D, ...override } });
const cache = new Map<number, ReturnType<typeof evaluateMap3dRidersAtVideoMs>>();
const ridersAt = (f: number) => {
  let rs = cache.get(f);
  if (!rs) {
    rs = evaluateMap3dRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1);
    cache.set(f, rs);
  }
  return rs;
};
const t0 = Date.now();
const plan = buildOverlayPlan({
  scene,
  map,
  adapted,
  timeline,
  frames,
  heightAt,
  ridersAt,
  subjectIdAt: (f) => frames[Math.min(frames.length - 1, Math.max(0, f))]!.subjectId,
  fps,
  width: RECAP_VIDEO_WIDTH,
  height: RECAP_VIDEO_HEIGHT,
});
const planSec = (Date.now() - t0) / 1000;
const round = (v: number) => Math.round(v * 100) / 100;
// T-20261201-03：畫面上同時顯示的標籤（地名＋路名牌）數與錨點離鏡頭的深度（公尺）；俯角平時遠處的標籤會多、會擠
const depths: number[] = [];
const simult: number[] = [];
for (let i = 0; i < plan.labels.length; i++) {
  const f = i + plan.fromFrame;
  const cam = frames[Math.min(frames.length - 1, f)]!;
  const shown = plan.labels[i]!.filter((l) => l.alpha > 0.5);
  const roads = (plan.roads[i] ?? []).filter((l) => l.alpha > 0.5);
  simult.push(shown.length + roads.length);
  for (const l of shown) {
    const c = plan.labelCandidates[l.index]!;
    depths.push(projectToScreen(cam, [c.x, heightAt(c.x, c.z) + 4, c.z], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT).depth);
  }
}
const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] ?? 0;
const crowd = { simultaneousMax: Math.max(0, ...simult), simultaneousMean: round(simult.reduce((x, y) => x + y, 0) / Math.max(1, simult.length)), labelDepthM: { median: Math.round(q(depths, 0.5)), p95: Math.round(q(depths, 0.95)), max: Math.round(Math.max(0, ...depths)) } };
const fmt = (s: ReturnType<typeof labelDwellStats>) => ({ ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === 'number' ? round(v) : v])) });
const kinds = new Map<string, number>();
const seen = new Set<number>();
for (const f of plan.labels) for (const l of f) if (!seen.has(l.index)) {
  seen.add(l.index);
  const k = plan.labelCandidates[l.index]!.kind;
  kinds.set(k, (kinds.get(k) ?? 0) + 1);
}
const scenic = [...seen].map((i) => plan.labelCandidates[i]!).filter((c) => ['attraction', 'beach', 'bay'].includes(c.kind)).map((c) => `${c.kind}:${c.name}`);
console.log(
  JSON.stringify({
    overviewPlaces: { candidates: plan.overviewPlaces.candidates.length, chosen: plan.overviewPlaces.chosen.map((c) => `${plan.overviewPlaces.candidates[c.index]!.name}:${c.side}`), startFrame: plan.overviewPlaces.startFrame, endFrame: plan.overviewPlaces.endFrame, shownS: plan.overviewPlaces.startFrame >= 0 ? round((plan.overviewPlaces.endFrame - plan.overviewPlaces.startFrame) / fps) : 0 },
    totalFrames: timeline.finishEndFrame,
    rideSeconds: round((timeline.segments.find((s) => s.kind === 'ride')!.endFrame - timeline.segments.find((s) => s.kind === 'ride')!.startFrame) / fps),
    candidates: plan.labelCandidates.length,
    roadSignCandidates: plan.roadSigns.length,
    labels: fmt(labelDwellStats(plan.labels, fps)),
    roadSigns: fmt(labelDwellStats(plan.roads, fps)),
    labelKinds: Object.fromEntries(kinds),
    planSec: round(planSec),
    crowd,
  }),
);
// 截圖用：每個景點標籤與路名牌「完整可讀」區間的中間那一格（影片格號，從 0 起算）
const mid = (list: typeof plan.labels, idx: number) => {
  const fr = list.flatMap((f, i) => (f.some((l) => l.index === idx && l.alpha >= 0.95) ? [i] : []));
  return fr.length ? fr[fr.length >> 1]! + plan.fromFrame : -1;
};
const scenicFrames = [...seen].filter((i) => ['attraction', 'beach', 'bay'].includes(plan.labelCandidates[i]!.kind)).map((i) => ({ name: plan.labelCandidates[i]!.name, frame: mid(plan.labels, i) }));
// 過橋名牌（T-20261202-02 B）：橋不再是世界地名，改看 plan.bridgePlates；frame 是過橋那一格（截圖用）
const bridgeFrames = plan.bridgePlates.windows.map((w) => ({ name: w.name, frame: w.crossFrame, readableS: round(w.readableFrames / fps), yielded: w.yielded, lifted: w.lifted }));
// 過橋那一格名牌的透明度（< 1 表示在淡入淡出中：讓位給下一座、或騎乘段快結束）
const crossAlphas = plan.bridgePlates.windows.map((w) => ({ name: w.name, alpha: bridgePlateAt(plan.bridgePlates, w.crossFrame, fps)?.alpha ?? 0 }));
const fading = crossAlphas.filter((c) => c.alpha < 0.999);
console.log(
  JSON.stringify({
    bridgePlates: bridgePlateStats(plan.bridgePlates, plan.bridgesFound, fps),
    crossFading: fading.length,
    crossAlphaMin: Math.min(1, ...crossAlphas.map((c) => c.alpha)),
    crossFadingNames: fading.map((c) => `${c.name}:${c.alpha.toFixed(2)}`),
    dropped: plan.bridgePlates.dropped.map((d) => d.name),
  }),
);
const roadFrames = plan.roadSigns.map((c, i) => ({ name: `${c.shield ?? ''}${c.name ?? ''}`, frame: mid(plan.roads, i) })).filter((r) => r.frame >= 0);
console.log(JSON.stringify({ scenicFrames, bridgeFrames, roadFrames: roadFrames.slice(0, 6) }));
if (process.argv.includes('--names')) console.log(scenic.join(' | '));
