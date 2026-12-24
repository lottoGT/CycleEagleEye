/**
 * 逐格主角可見比例量測腳本：
 * 對市區與山路做 3D 射線可見度檢核，--v6 加驗車道、武嶺樣片及牌樓同框。
 * 輸出各影片的可見度 CSV，
 * 並驗證特寫與團體段每格可見比例 >= 85%（鏡頭轉場雲層不計）。
 *
 * 用法：
 *   node --import tsx apps/video/scripts/measure-rider-visibility.ts /Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-04 --v6
 */
import fs from 'node:fs';
import path from 'node:path';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { buildMapWorldIndex } from '../src/map3d/world.js';
import { planLowpolyStreetProps } from '../src/painted/lowpolyProps.js';
import { ridesOnTwoWayRoad } from '../src/painted/riderMotion.js';
import { buildTrafficPlan, evaluateTrafficAtTime, signedLaneOffset } from '../src/painted/traffic.js';
import { buildShotVignettes, evaluateVignettesAtFrame } from '../src/painted/trafficVignettes.js';
import { computeSampleReelTrack } from '../src/painted/sampleReel.js';
import { projectToScreen } from '../src/shared/droneCamera.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import { buildRoadsidePlan, extractAnimalCameraHints } from '../src/painted/roadsideAssets.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { vergePlan } from '../src/painted/verge.js';
import { buildSightlineIndex, evaluateSceneVisibility } from '../src/painted/visibilityCheck.js';

const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Specify an absolute output directory');
}
const useV6 = process.argv.includes('--v6');
const useV5 = useV6 || process.argv.includes('--v5');
const useV4 = useV5 || process.argv.includes('--v4');
const useV3 = useV4 || process.argv.includes('--v3');
const suffix = useV6 ? '-v6' : useV5 ? '-v5' : useV4 ? '-v4' : useV3 ? '-v3' : '';

const CITY_WORK = useV3
  ? path.join(outDir, 'work-city-v3')
  : '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-02/work-v3';
const CLIMB_WORK = useV3 ? path.join(outDir, 'work-climb-v3') : path.join(outDir, 'work-climb');

function runCheck(label: string, scenePath: string, mapPath: string, csvPath: string) {
  const scene = RecapScene.parse(JSON.parse(fs.readFileSync(scenePath, 'utf8')));
  const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(mapPath, 'utf8')));
  const adapted = adaptMap3dScene(scene, null, false);
  const fps = 30;
  const timeline = buildPaintedTimeline(scene, fps, adapted);
  const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const mapIndex = buildMapWorldIndex(map, adapted);
  const base = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex });
  const reel = label === 'landmark' ? computeSampleReelTrack(adapted, timeline, base, heightAt, mapIndex,
    { startDistM: 2120, closeupSpeed: 1.3 }) : null;
  const cameraTrack = reel?.track ?? base;
  const sightline = buildSightlineIndex(adapted, timeline, cameraTrack, fps);
  const roadside = buildRoadsidePlan(adapted, !!mapIndex.roads.length, mapIndex,
    extractAnimalCameraHints(adapted, cameraTrack, fps), sightline);
  const mountainRoad = roadside.mountainRoad!;
  if (reel) {
    const gate = roadside.buildings.find((b) => b.id === 'wuling-monument');
    if (!gate) throw new Error('Missing Wuling gate in the landmark demo');
    let run = 0;
    let longest = 0;
    const rows = ['frame,riderInside,gateInside,consecutive'];
    for (let f = reel.startFrame; f <= reel.endFrame; f++) {
      const cam = cameraTrack[f]!;
      const r = cam.trackingRiders?.find((r) => r.id === cam.subjectId);
      // 檢查縮放後外接盒的八個角，預留頂端 300 px 給 HUD。遮擋另外檢查。
      const inside = (
        x: number, y: number, z: number, yaw: number, halfWidth: number, height: number, halfDepth: number,
      ) => {
        const cos = Math.cos(yaw);
        const sin = Math.sin(yaw);
        for (const u of [-halfWidth, halfWidth]) {
          for (const v of [0, height]) {
            for (const t of [-halfDepth, halfDepth]) {
              const pt = projectToScreen(cam, [x + u * cos + t * sin, y + v, z - u * sin + t * cos], 1080, 1920);
              if (pt.depth <= 0 || pt.x < 0 || pt.x > 1080 || pt.y <= 300 || pt.y > 1920) return false;
            }
          }
        }
        return true;
      };
      const rider = !!r && r.active && r.opacity > 0.25 &&
        inside(r.worldX, r.worldY, r.worldZ, r.sample.yaw, 0.7, 4.3, 2.25);
      const gateVisible = inside(gate.building.cx, gate.baseY, gate.building.cz, gate.yaw, 3.5, 4.9, 1.5);
      run = rider && gateVisible ? run + 1 : 0;
      longest = Math.max(run, longest);
      rows.push([f - reel.startFrame, Number(rider), Number(gateVisible), run].join(','));
    }
    fs.writeFileSync(path.join(outDir, `landmark-demo${suffix}-framing.csv`), rows.join('\n') + '\n');
    console.log('Longest simultaneous framing', longest, 'frames');
    if (longest < fps * 2) process.exitCode = 1;
  }
  const verge =
    mapIndex.roads.length && !mountainRoad.hasMountain
      ? vergePlan(mapIndex, adapted, roadside, cameraTrack, sightline)
      : null;
  const streetProps = planLowpolyStreetProps(
    mapIndex,
    adapted,
    roadside,
    cameraTrack,
    verge,
    mountainRoad.weightAtDist,
    sightline,
  );

  if (useV6) {
    const lanes = ['frame,kind,id,rightOffsetM'];
    const plan = buildTrafficPlan(mapIndex, adapted);
    const height = roadside.heights.carvedAt;
    const events = mountainRoad.isAlpine ? [] :
      buildShotVignettes(adapted, cameraTrack, fps, mountainRoad.hasMountain, mapIndex, height);
    const start = reel?.startFrame ?? 0;
    const end = reel?.endFrame ?? cameraTrack.length - 1;
    for (let f = start; f <= end; f++) {
      const cam = cameraTrack[f]!;
      const riders = cam.sceneRiders!.filter(r => r.active && r.opacity > 0.05);
      const subject = riders.find(r => r.id === cam.subjectId) ?? riders[0];
      for (const r of riders) {
        if (!ridesOnTwoWayRoad(r.sample, mapIndex)) continue;
        const offset = signedLaneOffset(r.sample, r.worldX, r.worldZ);
        lanes.push([f - start, 'bike', r.id, offset.toFixed(3)].join(','));
        if (offset <= 1.03 || offset >= 3.26) throw Error(`Rider outside right lane: ${lanes.at(-1)}`);
      }
      if ((cam.overview ?? 0) > 0.35) continue;
      const points = riders.map(r => ({x: r.worldX, z: r.worldZ}));
      const subjectPos: [number, number, number] | null = subject
        ? [subject.worldX, subject.worldY + 2, subject.worldZ] : null;
      const options = { cameraPos: cam.position, subjectPos };
      const ambient = evaluateTrafficAtTime(plan, f / fps, height, points, {
        ...options, focusXZ: [cam.target[0], cam.target[2]], maxRadiusM: 185, maxVehicles: 44,
      });
      const { vehicles } = evaluateVignettesAtFrame(events, adapted, height, f, fps, points, {
        ...options, mapIndex, waterBlocked: plan.waterBlocked,
      });
      for (const v of [...vehicles, ...ambient]) {
        const wrongWay = 'scenario' in v && v.scenario === 'scooter_sidewalk_wrongway' && v.kind === 'scooter';
        const overtaking = 'overtaking' in v && Boolean(v.overtaking);
        const offset = signedLaneOffset(v.roadAxis!, v.x, v.z);
        lanes.push([f - start, 'scenario' in v ? v.scenario : v.kind, v.id, offset.toFixed(3)].join(','));
        if (wrongWay ? offset >= 0 : !overtaking && offset <= 0) throw Error(`Vehicle on wrong side: ${lanes.at(-1)}`);
      }
    }
    fs.writeFileSync(csvPath.replace('-visibility.csv', '-lanes.csv'), lanes.join('\n') + '\n');
  }
  const report = evaluateSceneVisibility({
    frameRange: reel ? [reel.startFrame, reel.endFrame] : undefined,
    adapted,
    timeline,
    cameraTrack,
    fps,
    mapIndex,
    roadside,
    sightline,
    mountainRoad,
    vergeItems: verge?.items ?? null,
    vergeClearForTree: verge?.clearForTree,
    streetProps,
  });

  fs.writeFileSync(csvPath, report.csv, 'utf8');
  console.log(
    `[visibility] ${label}: evaluated=${report.totalEvaluated} min=${(report.minVisibleRatio * 100).toFixed(1)}% avg=${(report.avgVisibleRatio * 100).toFixed(1)}% below85=${report.below85Count} -> ${csvPath}`,
  );
  if (report.below85Count > 0) {
    console.log(`  worst frames for ${label}:`);
    for (const r of report.worstRows.filter((x) => x.visibleRatio < 0.85).slice(0, 12)) {
      console.log(
        `    f=${r.frame} (${r.timeSec.toFixed(2)}s, ${r.mode}) ratio=${(r.visibleRatio * 100).toFixed(1)}% (${r.visiblePoints}/${r.totalPoints}) blockers=[${r.blockers.join(',')}]`,
      );
    }
  }
  return report;
}

const cityRep = runCheck(
  `city${suffix}`,
  path.join(CITY_WORK, 'scene.json'),
  path.join(CITY_WORK, 'map.json'),
  path.join(outDir, `recap-city${suffix}-visibility.csv`),
);
const climbRep = runCheck(
  `climb${suffix}`,
  path.join(CLIMB_WORK, 'scene.json'),
  path.join(CLIMB_WORK, 'map.json'),
  path.join(outDir, `recap-climb${suffix}-visibility.csv`),
);

const landmarkRep = useV5 ? runCheck(
  'landmark',
  path.join(outDir, 'work-landmark', 'scene.json'),
  path.join(outDir, 'work-landmark', 'map.json'),
  path.join(outDir, `landmark-demo${suffix}-visibility.csv`),
) : null;
if ([cityRep, climbRep, landmarkRep].some((rep) => rep && (!rep.totalEvaluated || rep.below85Count))) {
  process.exit(1);
}
