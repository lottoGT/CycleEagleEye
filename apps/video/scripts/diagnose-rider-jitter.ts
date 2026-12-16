/**
 * 車手抖動來源診斷：把「車手在畫面上的位置變化」拆成三個來源（單位：每格）。
 *   npx tsx apps/video/scripts/diagnose-rider-jitter.ts --scene=<RecapScene.json> [--rider=<id>]
 * 1. 里程每格前進量的不均勻（時間對應 × GPS 取樣間隔）：distM 的二階差。
 * 2. 車手模型朝向（路線切線 yaw）每格變化：高速壓縮 + 髮夾彎時最明顯。
 * 3. 鏡頭錨點與車手各自平滑造成的相對位移：camera.subjectDistM − rider.distM 的一階差。
 */
import fs from 'node:fs';
import { RecapScene } from '@cgel/shared';
import { adaptRecapScene, evaluateSceneRidersAtVideoMs } from '../src/painted/sceneAdapter.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { computeDroneCameraTrack, DRONE_PRESET_MAP3D } from '../src/shared/droneCamera.js';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const fps = 30;
const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
const riderId = arg('rider', '') || null;
const adapted = adaptRecapScene(scene, { leaderRiderId: riderId });
const timeline = buildMap3dTimeline(scene, fps, adapted, { leaderRiderId: riderId, riderId });
const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
const cams = computeDroneCameraTrack(adapted, timeline, { riderId, heightAt, preset: DRONE_PRESET_MAP3D });
const ride = timeline.segments.find((s) => s.kind === 'ride')!;
const ascend = timeline.segments.find((s) => s.kind === 'ascend')!;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const q = (arr: number[], p: number) => [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(p * arr.length))] ?? 0;
const sum = (arr: number[]) => ({ mean: +(arr.reduce((s, v) => s + v, 0) / Math.max(1, arr.length)).toFixed(2), p95: +q(arr, 0.95).toFixed(2), max: +Math.max(0, ...arr).toFixed(2) });

const dist: number[] = [];
const yaw: number[] = [];
const rel: number[] = [];
for (let f = ride.startFrame; f < ascend.startFrame; f++) {
  const cam = cams[f]!;
  const rs = evaluateSceneRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1);
  const r = rs.find((x) => x.id === cam.subjectId);
  if (!r) continue;
  dist.push(r.distM);
  yaw.push(r.sample.yaw);
  rel.push(cam.subjectDistM - r.distM);
}
const d2 = dist.slice(2).map((v, i) => Math.abs(v - 2 * dist[i + 1]! + dist[i]!));
const dyaw = yaw.slice(1).map((v, i) => (Math.abs(wrap(v - yaw[i]!)) * 180) / Math.PI);
const drel = rel.slice(1).map((v, i) => Math.abs(v - rel[i]!));
console.log(JSON.stringify({
  frames: dist.length,
  '1_distM每格前進量不均勻(公尺, 二階差)': sum(d2),
  '2_車手模型朝向每格變化(度)': sum(dyaw),
  '3_鏡頭錨點-車手里程 每格變化(公尺)': sum(drel),
  '3_鏡頭錨點-車手里程 絕對偏差(公尺)': sum(rel.map(Math.abs)),
  每格平均前進公尺: +((dist[dist.length - 1]! - dist[0]!) / dist.length).toFixed(1),
}, null, 1));
