/**
 * 夜景天空量測（T-20261202-01 A，不渲染畫面）：每隔幾格列出太陽高度、月亮方位／高度／月相，
 * 並用與影片相同的鏡頭與天球地平線下移（sky.ts），算月亮會不會落在畫面內（與是否被上方 HUD 蓋住）。
 *   node --import tsx apps/video/scripts/analyze-night.ts --scene=<scene.json> --map=<map.json> [--step=150] [--frames=3649,5000]
 * 輸出統計：夜景格數（星星可見度 > 0.5）、月亮在地平線上的格數、月亮在畫面內的格數。場景含座標，只放暫存；輸出只有時間與天體角度。
 */
import fs from 'node:fs';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { adaptRecapScene } from '../src/painted/sceneAdapter.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { computeDroneCameraTrack, DRONE_PRESET_MAP3D, projectToScreen } from '../src/shared/droneCamera.js';
import { RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '../src/painted/constants.js';
import { map3dLoadRadiusMaxM } from '../src/map3d/constants.js';
import { moonPhaseName, moonPosition, moonRiseSet, skyDirection } from '../src/map3d/moon.js';
import { nightSkyVisibility, skyHorizonDipDeg } from '../src/map3d/sky.js';
import { evaluateLook, localToLatLng, sunPosition } from '../src/map3d/sun.js';
import { planMap3dViewRegion } from '../src/map3d/viewRegion.js';

const arg = (name: string, def?: string) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const fps = 30;
const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(arg('map')!, 'utf8')));
const adapted = adaptRecapScene(scene, { leaderRiderId: null });
const timeline = buildMap3dTimeline(scene, fps, adapted, { leaderRiderId: null, riderId: null });
const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
const frames = computeDroneCameraTrack(adapted, timeline, { riderId: null, heightAt, preset: DRONE_PRESET_MAP3D });
const step = Number(arg('step', '150'));
const pick = (arg('frames', '') ?? '').split(',').filter(Boolean).map(Number);
const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
const groundCorridorM = map.corridorM?.ground ?? 400;

const HUD_TOP_PX = 150;
let nightFrames = 0;
let moonUp = 0;
let moonInFrame = 0;
let moonInSky = 0;
let total = 0;
const list: number[] = pick.length > 0 ? pick : [];
// --all：整條時間軸（片頭、騎乘、拉升、終點）都掃；--only-visible：只印月亮在畫面內的格
const all = process.argv.includes('--all');
const onlyVisible = process.argv.includes('--only-visible');
if (list.length === 0) for (let f = all ? 0 : rideSeg.startFrame; f < (all ? timeline.finishEndFrame : rideSeg.endFrame); f += step) list.push(f);
const kindAt = (f: number) => timeline.segments.find((s) => f >= s.startFrame && f < s.endFrame)?.kind ?? '-';
// 統計用：每 step 格取樣一次（與列表同一批）
const sample = (f: number) => {
  const cam = frames[Math.min(frames.length - 1, Math.max(0, f))]!;
  const actT = timeline.activityTimeAtVideoMs((f / fps) * 1000);
  const ll = localToLatLng(cam.base[0], cam.base[2], adapted);
  const sun = sunPosition(ll.lat, ll.lng, actT);
  const moon = moonPosition(ll.lat, ll.lng, actT);
  const look = evaluateLook(sun.altDeg, sun.azDeg, moon);
  const aboveGround = Math.max(20, cam.position[1] - heightAt(cam.position[0], cam.position[2]));
  const region = planMap3dViewRegion({
    camPos: cam.position,
    camTarget: cam.target,
    yaw: cam.yaw,
    pitchDeg: cam.pitchDeg,
    subjectPos: cam.base,
    aboveGroundM: aboveGround,
    radiusMaxM: map3dLoadRadiusMaxM(groundCorridorM),
    overview: cam.overview ?? 0,
  });
  const dip = skyHorizonDipDeg(aboveGround, region.frontEdgeFromCameraM, cam.overview ?? 0);
  // 月亮畫在真實方向（T-20261202-02，sky.ts moonShaderDirs 抵銷星空的 dip）
  const dir = skyDirection(moon.altDeg, moon.azDeg);
  const p = projectToScreen(cam, [cam.position[0] + dir[0] * 1000, cam.position[1] + dir[1] * 1000, cam.position[2] + dir[2] * 1000], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
  const inFrame = p.depth > 0 && p.x >= 0 && p.x <= RECAP_VIDEO_WIDTH && p.y >= 0 && p.y <= RECAP_VIDEO_HEIGHT;
  return { f, cam, actT, sun, moon, look, dip, p, inFrame, vis: nightSkyVisibility(look.night) };
};
for (const f of list) {
  const r = sample(f);
  total++;
  if (r.vis > 0.5) nightFrames++;
  if (r.vis > 0.5 && r.moon.altDeg > 0) moonUp++;
  if (r.vis > 0.5 && r.moon.altDeg > 0 && r.inFrame) moonInFrame++;
  if (r.vis > 0.5 && r.moon.altDeg > 0 && r.inFrame && r.p.y > HUD_TOP_PX) moonInSky++;
  if (onlyVisible ? r.vis > 0.5 && r.moon.altDeg > 0 && r.inFrame : pick.length > 0 || list.length <= 80) {
    const t = new Date(r.actT + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
    console.log(
      `f${r.f}\t${kindAt(r.f)}\t台灣時間 ${t}\t太陽高度 ${r.sun.altDeg.toFixed(1)}°\t星星可見度 ${r.vis.toFixed(2)}\t月亮 方位 ${r.moon.azDeg.toFixed(1)}° 高度 ${r.moon.altDeg.toFixed(1)}°\t月相 ${r.moon.phase.toFixed(3)}（${moonPhaseName(r.moon.phase)}，月齡 ${r.moon.ageDays.toFixed(1)} 日，亮面 ${(r.moon.illumination * 100).toFixed(0)}%）\tdip ${r.dip.toFixed(1)}°\t月亮畫面位置 ${r.inFrame ? `(${r.p.x.toFixed(0)}, ${r.p.y.toFixed(0)})` : '畫面外'}`,
    );
  }
}
console.log(`取樣 ${total} 格：夜景（星星可見度 > 0.5）${nightFrames}；月亮在地平線上 ${moonUp}；月亮在畫面內 ${moonInFrame}；在畫面內且不在上方數據列 ${moonInSky}`);

// 活動期間（前後各 12 小時）在起點的月出月沒與月相（T-20261202-02；只印時刻與方位，不印座標）
{
  const startT = timeline.activityTimeAtVideoMs((rideSeg.startFrame / fps) * 1000);
  const endT = timeline.activityTimeAtVideoMs((rideSeg.endFrame / fps) * 1000);
  const cam0 = frames[rideSeg.startFrame]!;
  const ll0 = localToLatLng(cam0.base[0], cam0.base[2], adapted);
  const hm = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  for (const e of moonRiseSet(ll0.lat, ll0.lng, startT - 12 * 3600_000, endT + 12 * 3600_000)) {
    console.log(`${e.kind === 'rise' ? '月出' : '月沒'} ${hm(e.epochMs)} 方位 ${e.azDeg.toFixed(1)}°`);
  }
  const mid = moonPosition(ll0.lat, ll0.lng, (startT + endT) / 2);
  console.log(`活動 ${hm(startT)} – ${hm(endT)}；月相 ${moonPhaseName(mid.phase)}（月齡 ${mid.ageDays.toFixed(1)} 日，亮面 ${(mid.illumination * 100).toFixed(0)}%）`);
}

// --search-shift=<±小時>：驗證用。找把整份活動的時間平移幾小時，可以讓「月亮在地平線上、夜景、且落在畫面內」的格數最多
// （真實時間下月亮常在畫面外：鏡頭光軸朝下約 24°、垂直視角 48°，上緣剛好是地平線，月亮畫在真實方向，幾乎看不到）。
// 只用來挑「驗證渲染月亮繪製」的測試畫面，平移後的場景是測試資料，不是正式影片。
const searchHours = Number(arg('search-shift', '0'));
if (searchHours > 0) {
  const pre: Array<{ f: number; cam: (typeof frames)[number]; ll: { lat: number; lng: number }; dip: number; actT: number }> = [];
  for (let f = rideSeg.startFrame; f < rideSeg.endFrame; f += 10) {
    const cam = frames[Math.min(frames.length - 1, f)]!;
    const aboveGround = Math.max(20, cam.position[1] - heightAt(cam.position[0], cam.position[2]));
    const region = planMap3dViewRegion({ camPos: cam.position, camTarget: cam.target, yaw: cam.yaw, pitchDeg: cam.pitchDeg, subjectPos: cam.base, aboveGroundM: aboveGround, radiusMaxM: map3dLoadRadiusMaxM(groundCorridorM), overview: cam.overview ?? 0 });
    pre.push({ f, cam, ll: localToLatLng(cam.base[0], cam.base[2], adapted), dip: skyHorizonDipDeg(aboveGround, region.frontEdgeFromCameraM, cam.overview ?? 0), actT: timeline.activityTimeAtVideoMs((f / fps) * 1000) });
  }
  const results: Array<{ shiftH: number; count: number; frames: number[] }> = [];
  for (let h = -searchHours; h <= searchHours; h += 0.25) {
    const hits: number[] = [];
    for (const r of pre) {
      const t = r.actT + h * 3600_000;
      const sun = sunPosition(r.ll.lat, r.ll.lng, t);
      if (nightSkyVisibility(evaluateLook(sun.altDeg, sun.azDeg).night) < 0.9) continue;
      const moon = moonPosition(r.ll.lat, r.ll.lng, t);
      if (moon.altDeg <= 0) continue;
      const dir = skyDirection(moon.altDeg, moon.azDeg);
      const p = projectToScreen(r.cam, [r.cam.position[0] + dir[0] * 1000, r.cam.position[1] + dir[1] * 1000, r.cam.position[2] + dir[2] * 1000], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
      if (p.depth > 0 && p.x > 80 && p.x < RECAP_VIDEO_WIDTH - 80 && p.y > HUD_TOP_PX + 60 && p.y < 560) hits.push(r.f);
    }
    if (hits.length > 0) results.push({ shiftH: h, count: hits.length, frames: hits });
  }
  results.sort((a, b) => b.count - a.count);
  for (const r of results.slice(0, 8)) console.log(`平移 ${r.shiftH} 小時：${r.count} 格（取樣每 10 格）；格 ${r.frames.slice(0, 6).join(',')}…`);
  console.log(`有月亮入鏡的平移：${results.length} / ${(searchHours * 8 + 1) | 0}`);
}
