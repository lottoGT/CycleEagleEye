/**
 * 紀念影片鏡頭量化檢查（不渲染畫面，只算鏡頭軌跡與車手的畫面位置）：
 *   node --import tsx apps/video/scripts/analyze-camera.ts --scene=<RecapScene.json> --template=painted|map3d [--timeline=painted|uniform（map3d 預設 uniform）] [--rider=<id>] [--leader=<id>] [--json=<輸出>] [--no-team-fit]
 * 輸出：騎乘段鏡頭每秒最大轉角（鏡頭朝向）、追蹤對象出框格數、車手在畫面上相鄰格的像素跳動（一階差與二階差）。
 * 場景 JSON 由 GET /api/events/:id/recap/scene 取得，內含軌跡座標，不可 commit。
 */
import fs from 'node:fs';
import { RecapScene } from '@cgel/shared';
import { RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '../src/painted/constants.js';
import { adaptRecapScene, evaluateSceneRidersAtVideoMs } from '../src/painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';
import { MAP3D_LABEL_FADE_FRAMES } from '../src/map3d/constants.js';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { computeDroneCameraTrack, DRONE_PRESET_MAP3D, DRONE_SAFE_BOX, lookaheadBearing, projectToScreen } from '../src/shared/droneCamera.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import { backgroundJitterStats, displacementSpikes, forwardVisibleDistanceM, segmentBlockedByTerrain, yawAccelStats, yawErrorStats, yawMotionStats, type BackgroundJitterSampleFrame } from '../src/shared/cameraMetrics.js';
import { sampleRouteAtDistance } from '../src/toon/routeMath.js';
import { layoutRiderLabels } from '../src/map3d/labels.js';
import { indicatorBounds, layoutOffscreenRiders, visibleRect } from '../src/map3d/offscreenRiders.js';
import { boardRowCount } from '../src/map3d/leaderboard.js';
import { groupRidersByDistance } from '../src/toon/cameraDirector.js';
import type { DroneCameraFrame } from '../src/shared/droneCamera.js';
import { BOARD_MAX_ROWS, hudRects, inflateRect, rectsOverlap, riderLabelRect, RIDER_LABEL_HEADROOM_MATE_PX, RIDER_LABEL_HEADROOM_SUBJECT_PX, type Rect } from '../src/shared/hudLayout.js';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};

const fps = 30;
const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
const template = arg('template', 'painted')!;
const riderId = arg('rider', '') || null;
const leaderRiderId = riderId ?? (arg('leader', '') || null);
const adapted = adaptRecapScene(scene, { leaderRiderId });
const timelineKind = arg('timeline', template === 'map3d' ? 'uniform' : 'painted')!; // --timeline=painted 可量改前（手繪版時間軸）的鏡頭
const timeline = timelineKind === 'uniform' ? buildMap3dTimeline(scene, fps, adapted, { leaderRiderId, riderId }) : buildPaintedTimeline(scene, fps, adapted, { leaderRiderId });
const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });

interface Pose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}
let poses: Pose[];
let subjectIdAt: (f: number) => string | null;
if (template === 'map3d') {
  // 候選俯角對照：--pitch=<度> --pitch-min=<度> --pitch-max=<度> --ndc=<車手畫面位置>（沒給就用預設）
  const num = (name: string) => (arg(name) !== undefined ? Number(arg(name)) : undefined);
  const override = Object.fromEntries(
    Object.entries({ pitchDeg: num('pitch'), pitchMinDeg: num('pitch-min'), pitchMaxDeg: num('pitch-max'), subjectNdcY: num('ndc') }).filter(([, v]) => v !== undefined),
  );
  // --no-team-fit：量改前（T-20261202-02 之前只框 300 m 內隊友）的鏡頭
  const noTeam = process.argv.includes('--no-team-fit') ? { teamFit: undefined } : {};
  const track = computeDroneCameraTrack(adapted, timeline, { riderId, heightAt, preset: { ...DRONE_PRESET_MAP3D, ...override, ...noTeam } });
  poses = track;
  subjectIdAt = (f) => track[f]!.subjectId;
} else {
  const track = computePaintedCameraTrack(adapted, timeline);
  poses = track;
  subjectIdAt = (f) => track[f]!.subjectId;
}

const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
const ascendSeg = timeline.segments.find((s) => s.kind === 'ascend')!;
const from = rideSeg.startFrame;
const to = Math.min(poses.length, ascendSeg.startFrame);
const W = RECAP_VIDEO_WIDTH;
const H = RECAP_VIDEO_HEIGHT;

const yawOf = (p: Pose) => Math.atan2(p.target[0] - p.position[0], p.target[2] - p.position[2]);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
let maxYawRate = 0;
let maxYawRateFrame = from;
const yawRates: number[] = [];
for (let f = from + 1; f < to; f++) {
  const r = (Math.abs(wrap(yawOf(poses[f]!) - yawOf(poses[f - 1]!))) * 180) / Math.PI * fps;
  yawRates.push(r);
  if (r > maxYawRate) {
    maxYawRate = r;
    maxYawRateFrame = f;
  }
}
// 以 0.5 秒窗的平均角速度（排除單格雜訊）
const win = Math.round(fps * 0.5);
let maxYawRateWin = 0;
for (let f = from + win; f < to; f++) {
  const r = (Math.abs(wrap(yawOf(poses[f]!) - yawOf(poses[f - win]!))) * 180) / Math.PI / (win / fps);
  if (r > maxYawRateWin) maxYawRateWin = r;
}
const rideYawMotion = yawMotionStats(poses.slice(from, to).map(yawOf), fps);

// 追蹤對象：map3d 用 subjectId；painted 用「位置最前（里程最大）的在場車手」之外的主集團近似不易取得，改量每位在場車手
const margin = 0.92;
let outFrames = 0;
let noRiderFrames = 0;
const subjPx: Array<{ x: number; y: number } | null> = [];
const subjPxByRider = new Map<string, Array<{ x: number; y: number } | null>>();
for (let f = from; f < to; f++) {
  const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active);
  let anyIn = false;
  for (const r of riders) {
    const p = projectToScreen(poses[f]!, [r.worldX, r.worldY + 2.35, r.worldZ], W, H);
    const nx = (p.x / W) * 2 - 1;
    const ny = 1 - (p.y / H) * 2;
    const inside = p.depth > 0 && Math.abs(nx) < margin && Math.abs(ny) < margin;
    if (inside) anyIn = true;
    const arr = subjPxByRider.get(r.id) ?? new Array(to - from).fill(null);
    arr[f - from] = p.depth > 0 ? { x: p.x, y: p.y } : null;
    subjPxByRider.set(r.id, arr);
  }
  if (!anyIn) noRiderFrames++;
  const sid = subjectIdAt(f);
  const subject = sid ? riders.find((r) => r.id === sid) : undefined;
  if (subject) {
    const p = projectToScreen(poses[f]!, [subject.worldX, subject.worldY + 2.35, subject.worldZ], W, H);
    const nx = (p.x / W) * 2 - 1;
    const ny = 1 - (p.y / H) * 2;
    if (!(p.depth > 0 && Math.abs(nx) < margin && Math.abs(ny) < margin)) outFrames++;
    subjPx.push({ x: p.x, y: p.y });
  } else subjPx.push(null);
}

function stats(series: Array<{ x: number; y: number } | null>) {
  const d1: number[] = [];
  const d2: number[] = [];
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1];
    const b = series[i];
    if (a && b) d1.push(Math.hypot(b.x - a.x, b.y - a.y));
    const c = series[i - 2];
    if (a && b && c) d2.push(Math.hypot(b.x - 2 * a.x + c.x, b.y - 2 * a.y + c.y));
  }
  const q = (arr: number[], p: number) => {
    if (arr.length === 0) return 0;
    const s = [...arr].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  };
  return {
    n: d1.length,
    d1Mean: d1.reduce((s, v) => s + v, 0) / Math.max(1, d1.length),
    d1P95: q(d1, 0.95),
    d1Max: Math.max(0, ...d1),
    d2Mean: d2.reduce((s, v) => s + v, 0) / Math.max(1, d2.length),
    d2P95: q(d2, 0.95),
    d2Max: Math.max(0, ...d2),
  };
}

// 鏡頭朝向落後「前方 1 km 的原始方位」多少（度）：越大代表前方路線越可能偏出畫面側邊
const lag: number[] = [];
if (template === 'map3d' || template === 'painted') {
  for (let f = from; f < to; f++) {
    const fr = poses[f] as unknown as { yaw: number; subjectDistM?: number; pelotonDistM?: number };
    const dist = fr.subjectDistM ?? fr.pelotonDistM ?? 0;
    const raw = lookaheadBearing(adapted.route, adapted.totalRouteDistM, dist);
    if (raw !== null) lag.push((Math.abs(wrap(raw - fr.yaw)) * 180) / Math.PI);
  }
}
const sortedLag = [...lag].sort((a, b) => a - b);
const lagStats = {
  medianDeg: +(sortedLag[Math.floor(sortedLag.length / 2)] ?? 0).toFixed(1),
  p90Deg: +(sortedLag[Math.floor(sortedLag.length * 0.9)] ?? 0).toFixed(1),
  over45DegFramesPct: +((lag.filter((v) => v > 45).length / Math.max(1, lag.length)) * 100).toFixed(1),
};
// 殘差抖動：畫面位置減去前後各 4 格的移動平均，真實的規律移動不算，只剩忽快忽慢的晃動
function residual(series: Array<{ x: number; y: number } | null>) {
  const r: number[] = [];
  for (let i = 4; i < series.length - 4; i++) {
    const win = series.slice(i - 4, i + 5);
    if (win.some((v) => v === null) || !series[i]) continue;
    const mx = win.reduce((s, v) => s + v!.x, 0) / win.length;
    const my = win.reduce((s, v) => s + v!.y, 0) / win.length;
    r.push(Math.hypot(series[i]!.x - mx, series[i]!.y - my));
  }
  const q = (p: number) => [...r].sort((a, b) => a - b)[Math.min(r.length - 1, Math.floor(p * r.length))] ?? 0;
  return { meanPx: +(r.reduce((s, v) => s + v, 0) / Math.max(1, r.length)).toFixed(2), p95Px: +q(0.95).toFixed(2), maxPx: +Math.max(0, ...r).toFixed(2) };
}

// ── T-30-01 指標 ──
const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;
const followEnd = Math.min(poses.length, finishSeg.startFrame);
const SAFE = DRONE_SAFE_BOX;
const inSafe = (p: { x: number; y: number; depth: number }) => p.depth > 0 && p.x >= SAFE.left * W && p.x <= SAFE.right * W && p.y >= SAFE.top * H && p.y <= SAFE.bottom * H;
const inFrame = (p: { x: number; y: number; depth: number }) => p.depth > 0 && Math.abs((p.x / W) * 2 - 1) < margin && Math.abs(1 - (p.y / H) * 2) < margin;
const followFrames = poses.slice(from, followEnd) as unknown as Array<{ yaw: number; subjectDistM?: number; pelotonDistM?: number }>;
const yawVsForward = yawErrorStats(
  adapted.route,
  adapted.totalRouteDistM,
  followFrames.map((fr) => ({ yaw: fr.yaw, distM: fr.subjectDistM ?? fr.pelotonDistM ?? 0 })),
);
// 跟拍段（騎乘＋接近終點）每秒最大轉角
let followMaxYawRate = 0;
for (let f = from + 1; f < followEnd; f++) followMaxYawRate = Math.max(followMaxYawRate, (Math.abs(wrap(yawOf(poses[f]!) - yawOf(poses[f - 1]!))) * 180) / Math.PI * fps);
// 隊友入鏡：離被跟拍對象水平距離 ≤ 300 m 的車手，不在安全框內的格數（整段跟拍）
let mateFrames = 0;
let mateOutOfSafe = 0;
let mateOutOfFrame = 0;
let subjectOutOfSafe = 0;
let framedMatesSum = 0;
const heights: number[] = [];
for (let f = from; f < followEnd; f++) {
  const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
  const sid = subjectIdAt(f);
  const subj = riders.find((r) => r.id === sid);
  if (!subj) continue;
  const pose = poses[f] as unknown as { position: [number, number, number] };
  heights.push(pose.position[1] - subj.worldY);
  if (!inSafe(projectToScreen(poses[f]!, [subj.worldX, subj.worldY + 2.35, subj.worldZ], W, H))) subjectOutOfSafe++;
  const mates = riders.filter((r) => r.id !== sid && Math.hypot(r.worldX - subj.worldX, r.worldZ - subj.worldZ) <= 300);
  if (mates.length === 0) continue;
  mateFrames++;
  framedMatesSum += mates.length;
  let anyOutSafe = false;
  let anyOutFrame = false;
  for (const m of mates) {
    const p = projectToScreen(poses[f]!, [m.worldX, m.worldY + 2.35, m.worldZ], W, H);
    if (!inSafe(p)) anyOutSafe = true;
    if (!inFrame(p)) anyOutFrame = true;
  }
  if (anyOutSafe) mateOutOfSafe++;
  if (anyOutFrame) mateOutOfFrame++;
}
heights.sort((a, b) => a - b);
// ── T-20261202-02 C：全隊入鏡。每格「在畫面內（inFrame）的在場車手 ÷ 在場車手數」，與鏡高（離被跟拍對象腳下）的範圍、變化率 ──
function teamFraming() {
  const ratios: number[] = [];
  const safeRatios: number[] = [];
  const hs: number[] = [];
  let allIn = 0;
  let n = 0;
  for (let f = from; f < followEnd; f++) {
    const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
    if (riders.length === 0) continue;
    const ps = riders.map((r) => projectToScreen(poses[f]!, [r.worldX, r.worldY + 2.35, r.worldZ], W, H));
    const k = ps.filter(inFrame).length;
    ratios.push(k / riders.length);
    safeRatios.push(ps.filter(inSafe).length / riders.length);
    if (k === riders.length) allIn++;
    n++;
    const fr = poses[f] as unknown as { heightM: number };
    hs.push(fr.heightM);
  }
  const rate: number[] = [];
  for (let i = 1; i < hs.length; i++) rate.push(Math.abs(hs[i]! - hs[i - 1]!) * fps);
  // 方向翻轉次數：鏡高一秒內上升又下降（或反過來）超過 20 m 算一次「抽動」
  const perSec = hs.filter((_, i) => i % fps === 0);
  let flips = 0;
  const flipAtS: number[] = [];
  for (let i = 2; i < perSec.length; i++) {
    const a = perSec[i - 1]! - perSec[i - 2]!;
    const b = perSec[i]! - perSec[i - 1]!;
    if (Math.abs(a) > 20 && Math.abs(b) > 20 && Math.sign(a) !== Math.sign(b)) {
      flips++;
      flipAtS.push(i - 1);
    }
  }
  const q = (arr: number[], p: number) => {
    const t = [...arr].sort((x, y) => x - y);
    return t[Math.min(t.length - 1, Math.floor(p * t.length))] ?? 0;
  };
  const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  // 名牌、出框箭頭、集團（每 3 格取樣）：畫面內的人有幾成畫得出名牌，箭頭數，箭頭與名牌／箭頭彼此是否重疊，集團數
  const tagged: number[] = [];
  let arrowFrames = 0;
  let arrowMax = 0;
  let arrowTagOverlap = 0;
  let arrowMissing = 0;
  let arrowArrowOverlap = 0;
  let groupMax = 0;
  let sampled = 0;
  const hud = hudRects(W, H, boardRowCount(scene.riders.length));
  for (let f = from; f < followEnd; f += 3) {
    const cam = poses[f] as unknown as DroneCameraFrame;
    const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
    if (riders.length === 0) continue;
    sampled++;
    const vis = riders.filter((r) => inFrame(projectToScreen(cam, [r.worldX, r.worldY + 2.35, r.worldZ], W, H)));
    // 與 Map3dOverlays 相同：箭頭先排，名牌避開箭頭
    const arrows = layoutOffscreenRiders(riders, cam, cam.subjectId, W, H);
    const tags = layoutRiderLabels(riders, cam, cam.subjectId, { width: W, height: H, obstacles: [...hud, ...arrows.map(indicatorBounds)] });
    if (vis.length > 0) tagged.push(tags.filter((t) => vis.some((v) => v.id === t.id)).length / vis.length);
    if (arrows.length > 0) arrowFrames++;
    // 出框（不在 visibleRect 內）卻沒有箭頭的人：擺不下被省略的
    const vr = visibleRect(W, H);
    const outN = riders.filter((r) => {
      if (r.id === cam.subjectId) return false;
      const p = projectToScreen(cam, [r.worldX, r.worldY + 2.35, r.worldZ], W, H);
      return !(p.depth > 0 && p.x >= vr.x0 && p.x <= vr.x1 && p.y >= vr.y0 && p.y <= vr.y1);
    }).length;
    arrowMissing += Math.max(0, outN - arrows.length);
    arrowMax = Math.max(arrowMax, arrows.length);
    if (arrows.some((a) => tags.some((t) => rectsOverlap(indicatorBounds(a), t.box)))) arrowTagOverlap++;
    if (arrows.some((a, i) => arrows.some((b, j) => j > i && rectsOverlap(indicatorBounds(a), indicatorBounds(b))))) arrowArrowOverlap++;
    groupMax = Math.max(groupMax, groupRidersByDistance(riders.map((r) => ({ id: r.id, distanceM: r.distM }))).length);
  }
  return {
    frames: n,
    tagsOnVisibleMean: +mean(tagged).toFixed(3),
    tagsOnVisibleMin: +Math.min(1, ...tagged).toFixed(3),
    arrowFramePct: +((arrowFrames / Math.max(1, sampled)) * 100).toFixed(1),
    arrowMax,
    arrowMissing,
    arrowTagOverlapFrames: arrowTagOverlap,
    arrowArrowOverlapFrames: arrowArrowOverlap,
    groupsMax: groupMax,
    inFrameRatioMean: +mean(ratios).toFixed(3),
    inFrameRatioMin: +Math.min(1, ...ratios).toFixed(3),
    inSafeRatioMean: +mean(safeRatios).toFixed(3),
    allInFramePct: +((allIn / Math.max(1, n)) * 100).toFixed(1),
    heightM: { min: Math.round(Math.min(...hs)), p50: Math.round(q(hs, 0.5)), p95: Math.round(q(hs, 0.95)), max: Math.round(Math.max(...hs)) },
    heightRateMps: { p50: Math.round(q(rate, 0.5)), p95: Math.round(q(rate, 0.95)), max: Math.round(Math.max(0, ...rate)) },
    heightFlips1s: flips,
    /** 抽動發生在騎乘段開始後第幾秒，與前後各 2 秒的鏡高（看是不是來回抽） */
    heightFlipsAt: flipAtS.map((t) => ({ s: t, heightsM: perSec.slice(Math.max(0, t - 2), t + 3).map((h) => Math.round(h)) })),
  };
}
// ── T-20261201-02：地面流速 ──
// 車手腳下的那一點地面，下一格在畫面上移動了多少（同一個世界點，分別用第 f 與 f+1 格的鏡頭投影），乘 fps 除以畫面高度。
// 鏡頭跟著車手，車手本身不動，所以這個值就是「車手位置的背景地面每秒流過畫面高度的幾分之幾」；越小越穩。
// 用單格瞬時速度而不是 1 秒後的位置：長途影片每秒前進上千公尺，1 秒後的點早就出了畫面。
function groundFlow() {
  const ratios: number[] = [];
  const speeds: number[] = [];
  for (let f = from; f + 1 < followEnd; f += 3) {
    const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
    const subj = riders.find((r) => r.id === subjectIdAt(f));
    if (!subj) continue;
    const world: [number, number, number] = [subj.worldX, subj.worldY, subj.worldZ];
    const a = projectToScreen(poses[f]!, world, W, H);
    const b = projectToScreen(poses[f + 1]!, world, W, H);
    if (a.depth <= 0 || b.depth <= 0) continue;
    ratios.push((Math.hypot(b.x - a.x, b.y - a.y) * fps) / H);
    speeds.push((poses[f] as unknown as { speedMps: number }).speedMps);
  }
  const q = (arr: number[], p: number) => {
    const s = [...arr].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
  };
  return {
    samples: ratios.length,
    screenHeightPerSecMedian: +q(ratios, 0.5).toFixed(3),
    screenHeightPerSecP95: +q(ratios, 0.95).toFixed(3),
    screenHeightPerSecMean: +(ratios.reduce((s, v) => s + v, 0) / Math.max(1, ratios.length)).toFixed(3),
    videoSpeedMpsMedian: Math.round(q(speeds, 0.5)),
    videoSpeedMpsMax: Math.round(Math.max(0, ...speeds)),
  };
}
const groundFlowStats = template === 'map3d' ? groundFlow() : null;

// ── T-20261201-03：俯角與前方視野 ──
// 前方可見距離：畫面上緣往下 15% 那一列（水平置中）的視線碰到地形的點，離車手多遠（沿鏡頭朝向的水平距離）；
//   那一列看到天空（視線沒碰到地面）另外記成「天空格數」。
// 車手被地形擋住：鏡頭到車手頭頂的線段任何一點低於地面（容許值＝車手腳下地形與路線高度的落差，粗地形格點誤差不算）。
// 前方路線可見：車手前方 1 km／2 km（依里程）的路線點，落在畫面內（出框容許 0.92）、沒有被地形擋住的格數比例。
function pitchStudy() {
  if (template !== 'map3d') return null;
  const q = (arr: number[], p: number) => {
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  };
  const visible: number[] = [];
  const pitches: number[] = [];
  let sky = 0;
  let sampled = 0;
  let blockedSubject = 0;
  const aheadSeen = { km1: 0, km2: 0 };
  let aheadFrames = 0;
  for (let f = from; f < followEnd; f += 2) {
    const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
    const subj = riders.find((r) => r.id === subjectIdAt(f));
    if (!subj) continue;
    const pose = poses[f] as unknown as { position: [number, number, number]; target: [number, number, number]; fov: number; pitchDeg: number; subjectDistM: number };
    sampled++;
    pitches.push(pose.pitchDeg);
    const anchor: [number, number, number] = [subj.worldX, subj.worldY, subj.worldZ];
    const vis = forwardVisibleDistanceM(pose, anchor, heightAt, { width: W, height: H, fracFromTop: 0.15 });
    if (vis === null) sky++;
    else visible.push(vis);
    // 粗地形（長途的 1 km 網格）在車手腳下可能與路線高度差十幾公尺：把這個落差當成容許值，量的是「中間有山」而不是地形格點誤差
    const localGap = Math.max(0, heightAt(subj.worldX, subj.worldZ) - subj.worldY) + 1;
    if (segmentBlockedByTerrain(pose.position, [subj.worldX, subj.worldY + 2.35, subj.worldZ], heightAt, { toleranceM: localGap })) blockedSubject++;
    if (pose.subjectDistM + 2000 <= adapted.totalRouteDistM) {
      aheadFrames++;
      for (const [key, d] of [['km1', 1000], ['km2', 2000]] as const) {
        const s = sampleRouteAtDistance(adapted.route, pose.subjectDistM + d, 10);
        const pt: [number, number, number] = [s.x, heightAt(s.x, s.z) + 1, s.z];
        const p = projectToScreen(pose, pt, W, H);
        if (inFrame(p) && !segmentBlockedByTerrain(pose.position, pt, heightAt)) aheadSeen[key]++;
      }
    }
  }
  return {
    frames: sampled,
    pitchDeg: { p5: +q(pitches, 0.05).toFixed(1), median: +q(pitches, 0.5).toFixed(1), p95: +q(pitches, 0.95).toFixed(1) },
    forwardVisibleM: { p5: Math.round(q(visible, 0.05)), median: Math.round(q(visible, 0.5)), p95: Math.round(q(visible, 0.95)) },
    skyAtRowFrames: sky,
    skyAtRowPct: +((sky / Math.max(1, sampled)) * 100).toFixed(1),
    subjectBlockedByTerrainFrames: blockedSubject,
    aheadRouteVisiblePct: aheadFrames > 0 ? { km1: +((aheadSeen.km1 / aheadFrames) * 100).toFixed(1), km2: +((aheadSeen.km2 / aheadFrames) * 100).toFixed(1), frames: aheadFrames } : null,
  };
}
// 最後 15 秒影片（3D 段結尾往前）：被跟拍對象出框格數、鏡頭位置與視線目標的相鄰格位移尖峰
const sceneEnd = poses.length;
const lastFrom = Math.max(0, sceneEnd - Math.round(15 * fps));
let lastOut = 0;
let lastOutSafe = 0;
let lastNoSubject = 0;
const lastSubjectIds = new Set<string>();
for (let f = lastFrom; f < sceneEnd; f++) {
  const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active);
  const sid = subjectIdAt(f);
  const subj = riders.find((r) => r.id === sid);
  if (sid) lastSubjectIds.add(sid);
  if (!subj) {
    lastNoSubject++;
    continue;
  }
  const p = projectToScreen(poses[f]!, [subj.worldX, subj.worldY + 2.35, subj.worldZ], W, H);
  if (!inFrame(p)) lastOut++;
  if (!inSafe(p)) lastOutSafe++;
}
const last15 = {
  frames: sceneEnd - lastFrom,
  subjectOutOfFrameFrames: lastOut,
  subjectOutOfSafeBoxFrames: lastOutSafe,
  noSubjectFrames: lastNoSubject,
  subjectIdsChanged: lastSubjectIds.size,
  cameraPosition: displacementSpikes(poses.slice(lastFrom, sceneEnd).map((p) => p.position)),
  cameraTarget: displacementSpikes(poses.slice(lastFrom, sceneEnd).map((p) => p.target)),
};
const followYawMotion = yawMotionStats(poses.slice(from, followEnd).map(yawOf), fps);
const rideYawAccel = yawAccelStats(poses.slice(from, to).map(yawOf), fps);
const followYawAccel = yawAccelStats(poses.slice(from, followEnd).map(yawOf), fps);
const bgJitterFrames: BackgroundJitterSampleFrame[] = [];
for (let f = from; f < followEnd; f++) {
  const pose = poses[f]!;
  const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
  const subj = riders.find((r) => r.id === subjectIdAt(f));
  const cx = subj ? subj.worldX : pose.target[0];
  const cz = subj ? subj.worldZ : pose.target[2];
  const cy = heightAt(cx, cz);
  const h = Math.max(80, pose.position[1] - cy);
  const yaw = yawOf(pose);
  const hx = Math.sin(yaw);
  const hz = Math.cos(yaw);
  const rx = -hz;
  const rz = hx;
  const gPt = (gx: number, gz: number): [number, number, number] => [gx, heightAt(gx, gz), gz];
  bgJitterFrames.push({
    ...pose,
    groundPoints: [
      gPt(cx, cz),
      gPt(cx + hx * h * 0.6, cz + hz * h * 0.6),
      gPt(cx + hx * h * 1.4, cz + hz * h * 1.4),
      gPt(cx + hx * h * 0.7 - rx * h * 0.25, cz + hz * h * 0.7 - rz * h * 0.25),
      gPt(cx + hx * h * 0.7 + rx * h * 0.25, cz + hz * h * 0.7 + rz * h * 0.25),
    ],
  });
}
const backgroundJitter = backgroundJitterStats(bgJitterFrames, { width: W, height: H });
const t30 = {
  followFrames: followEnd - from,
  followSec: +((followEnd - from) / fps).toFixed(1),
  totalSceneSec: +(sceneEnd / fps).toFixed(1),
  followMaxYawRateDegPerSec: Number(followMaxYawRate.toFixed(2)),
  followYawMotion,
  yawVsForward300m: yawVsForward,
  mates300m: { frames: mateFrames, avgMates: +(framedMatesSum / Math.max(1, mateFrames)).toFixed(2), outOfSafeBoxFrames: mateOutOfSafe, outOfFrameFrames: mateOutOfFrame, subjectOutOfSafeBoxFramesAll: subjectOutOfSafe },
  cameraHeightM: { p5: +(heights[Math.floor(heights.length * 0.05)] ?? 0).toFixed(0), median: +(heights[Math.floor(heights.length * 0.5)] ?? 0).toFixed(0), p95: +(heights[Math.floor(heights.length * 0.95)] ?? 0).toFixed(0), max: +(heights[heights.length - 1] ?? 0).toFixed(0) },
  last15s: last15,
};

// ── T-30-02：疊層蓋住車手的格數（頭頂點與名牌範圍分開算；被跟拍對象與 ≤ 300 m 的隊友） ──
// T-30-01 的版面（數據列、左上「領騎」膠囊、250 px 小地圖、下方剖面）與 T-30-02 的版面（含排行榜、放大的小地圖與行政區條）各算一次
const OLD_HUD: Rect[] = [
  { x0: 36, y0: 52, x1: W - 36, y1: 176 },
  { x0: 36, y0: 190, x1: 244, y1: 242 },
  { x0: W - 36 - 250, y0: 238, x1: W - 36, y1: 488 },
  { x0: 40, y0: H - 56 - 208, x1: W - 40, y1: H - 56 },
];
const NEW_HUD = hudRects(W, H, Math.min(5, adapted.riders.length));
function coverage(hud: Rect[], fromF: number, toF: number) {
  let subjHead = 0;
  let subjLabel = 0;
  let mateHead = 0;
  let mateLabel = 0;
  let frames = 0;
  for (let f = fromF; f < toF; f++) {
    const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
    const sid = subjectIdAt(f);
    const subj = riders.find((r) => r.id === sid);
    if (!subj) continue;
    frames++;
    const proj = (r: typeof subj) => projectToScreen(poses[f]!, [r.worldX, r.worldY + 2.35, r.worldZ], W, H);
    const headHit = (p: { x: number; y: number }) => hud.some((h) => p.x >= h.x0 && p.x <= h.x1 && p.y >= h.y0 && p.y <= h.y1);
    const labelHit = (p: { x: number; y: number }, headroom: number) => hud.some((h) => rectsOverlap(h, riderLabelRect(p.x, p.y, headroom)));
    const sp = proj(subj);
    if (headHit(sp)) subjHead++;
    if (labelHit(sp, RIDER_LABEL_HEADROOM_SUBJECT_PX)) subjLabel++;
    const mates = riders.filter((r) => r.id !== sid && Math.hypot(r.worldX - subj.worldX, r.worldZ - subj.worldZ) <= 300);
    if (mates.some((m) => headHit(proj(m)))) mateHead++;
    if (mates.some((m) => labelHit(proj(m), RIDER_LABEL_HEADROOM_MATE_PX))) mateLabel++;
  }
  return { frames, subjectHeadCovered: subjHead, subjectLabelCovered: subjLabel, mateHeadCovered: mateHead, mateLabelCovered: mateLabel };
}
const coverageEnd = template === 'map3d' ? Math.min(sceneEnd, finishSeg.startFrame + MAP3D_LABEL_FADE_FRAMES) : sceneEnd; // 抵達後名牌淡出，之後拉遠看全程不畫名牌
const hudCoverage = {
  scope: `影片第 ${from}–${coverageEnd - 1} 格（騎乘、接近終點、抵達後名牌淡出前；${W}×${H}）`,
  t3001Layout: coverage(OLD_HUD, from, coverageEnd),
  t3002Layout: coverage(NEW_HUD, from, coverageEnd),
};

// ── T-30-04 C：抵達後拉遠看全程 ──
function overviewReport() {
  if (template !== 'map3d') return null;
  const fr = poses.slice(finishSeg.startFrame, finishSeg.endFrame) as unknown as Array<{ frame: number; position: [number, number, number]; target: [number, number, number]; fov: number; yaw: number; heightM: number; overview?: number; subjectId: string | null }>;
  if (fr.length === 0) return null;
  const last = fr[fr.length - 1]!;
  // 整條騎過的軌跡（場景的 tracks，已套用隱私過濾）：每一點都要落在安全框內（HUD 另外量）
  let tracksTotal = 0;
  let outOfBox = 0;
  let underHud = 0;
  const hudObs = hudRects(W, H, Math.min(BOARD_MAX_ROWS, scene.riders.length >= 2 ? scene.riders.length : 1)).map((r) => inflateRect(r, 12));
  for (const r of adapted.riders) {
    for (const p of r.points) {
      tracksTotal++;
      const sp = projectToScreen(last, [p.x, heightAt(p.x, p.z), p.z], W, H);
      if (!(sp.depth > 0 && sp.x >= DRONE_SAFE_BOX.left * W && sp.x <= DRONE_SAFE_BOX.right * W && sp.y >= DRONE_SAFE_BOX.top * H && sp.y <= DRONE_SAFE_BOX.bottom * H)) outOfBox++;
      else if (hudObs.some((o) => sp.x >= o.x0 && sp.x <= o.x1 && sp.y >= o.y0 && sp.y <= o.y1)) underHud++;
    }
  }
  let subjOut = 0;
  let maxYawRateF = 0;
  let maxHeightRatio = 0;
  for (let i = 0; i < fr.length; i++) {
    const f = fr[i]!;
    const riders = evaluateSceneRidersAtVideoMs(adapted, timeline, (f.frame / fps) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
    const subj = riders.find((r) => r.id === f.subjectId);
    if (subj && !inFrame(projectToScreen(f, [subj.worldX, subj.worldY + 2.35, subj.worldZ], W, H))) subjOut++;
    if (i > 0) {
      maxYawRateF = Math.max(maxYawRateF, (Math.abs(wrap(f.yaw - fr[i - 1]!.yaw)) * 180) / Math.PI * fps);
      maxHeightRatio = Math.max(maxHeightRatio, f.heightM / Math.max(1, fr[i - 1]!.heightM));
    }
  }
  const holdFrames = Math.round((DRONE_PRESET_MAP3D.finishOverview?.holdS ?? 0) * fps);
  return {
    finishSec: Number((fr.length / fps).toFixed(2)),
    holdSec: Number((holdFrames / fps).toFixed(2)),
    maxCameraHeightM: Math.round(Math.max(...fr.map((f) => f.heightM))),
    finalHeightM: Math.round(last.heightM),
    trackPoints: tracksTotal,
    trackPointsOutsideSafeBox: outOfBox,
    trackPointsUnderHud: underHud,
    allTracksInFrame: outOfBox === 0,
    subjectOutOfFrameFrames: subjOut,
    maxYawRateDegPerSec: Number(maxYawRateF.toFixed(1)),
    maxHeightStepRatio: Number(maxHeightRatio.toFixed(3)),
  };
}

const out = {
  teamFraming: template === 'map3d' ? teamFraming() : null,
  template,
  riderId,
  fps,
  rideFrames: to - from,
  rideSec: (to - from) / fps,
  maxYawRateDegPerSec: Number(maxYawRate.toFixed(2)),
  maxYawRateFrame,
  maxYawRateHalfSecAvgDegPerSec: Number(maxYawRateWin.toFixed(2)),
  meanYawRateDegPerSec: rideYawMotion.meanYawRateDegPerSec,
  yawReversals: rideYawMotion.yawReversals,
  yawMovingPct: rideYawMotion.movingPct,
  yawAccelDegPerSec2: rideYawAccel,
  followYawAccelDegPerSec2: followYawAccel,
  backgroundJitter,
  framesWithNoRiderInSafeArea: noRiderFrames,
  subjectOutOfFrameFrames: outFrames,
  yawLagBehindLookahead1km: lagStats,
  subjectScreen: subjPx.some(Boolean) ? stats(subjPx) : null,
  subjectResidualJitter: subjPx.some(Boolean) ? residual(subjPx) : null,
  t3001: t30,
  groundFlow: groundFlowStats,
  pitchStudy: pitchStudy(),
  hudCoverage,
  finishOverview: overviewReport(),
  ridersScreen: Object.fromEntries([...subjPxByRider.entries()].map(([id, s]) => [`${scene.riders.find((r) => r.id === id)?.name ?? '?'}-${id.slice(0, 6)}`, { ...stats(s), residualJitter: residual(s) }])),
};
console.log(JSON.stringify(out, null, 2));
const jsonOut = arg('json');
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2));
