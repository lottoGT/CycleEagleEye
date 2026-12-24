/**
 * T-20261224-05 逐格指標量測腳本（純 CPU，不啟瀏覽器）：
 * 針對市區、風櫃嘴 3 人完整版、昆陽→武嶺 3 人完整版逐格檢核：
 * 1. 車手 20 點 3D 射線可見比例（含坡頂逐人特寫所有畫格），輸出 `*-t05-visibility.csv`；
 * 2. 雙向車道車手靠右偏移（1.03..3.26 m）與車流正確車道，輸出 `*-t05-lanes.csv`；
 * 3. 風櫃嘴計程車急停與主角最小距離及畫面像素寬度驗證。
 */
import fs from 'node:fs';
import path from 'node:path';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { buildMapWorldIndex } from '../src/map3d/world.js';
import { planLowpolyStreetProps } from '../src/painted/lowpolyProps.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import { paintedRoadScene, ridesOnTwoWayRoad } from '../src/painted/riderMotion.js';
import { buildRoadsidePlan, extractAnimalCameraHints } from '../src/painted/roadsideAssets.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { buildTrafficPlan, evaluateTrafficAtTime, signedLaneOffset } from '../src/painted/traffic.js';
import {
  buildShotVignettes,
  evaluateVignettesAtFrame,
  measureVehicleScreenBounds,
} from '../src/painted/trafficVignettes.js';
import { vergePlan } from '../src/painted/verge.js';
import { buildSightlineIndex, evaluateSceneVisibility } from '../src/painted/visibilityCheck.js';

const matrix = process.argv[3] === '--matrix';
if (matrix && (!path.isAbsolute(process.argv[2]!) || !/^[ABCD]+$/.test(process.argv[4] ?? 'ABCD'))) {
  throw new Error('Usage: measure-t05-metrics.ts /absolute/output --matrix [ABCD]');
}
const T04_DIR = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-04';
const OUT_DIR = process.argv[2] && path.isAbsolute(process.argv[2])
  ? process.argv[2]
  : '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-05';
fs.mkdirSync(OUT_DIR, { recursive: true });

const fps = 30;
let failed = false;

function runSceneCheck(label: string, subDir: string, prefix: string) {
  const dir = path.join(matrix ? path.join(OUT_DIR, 'work') : T04_DIR, subDir);
  const scene = RecapScene.parse(JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8')));
  const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(path.join(dir, 'map.json'), 'utf8')));
  const adapted = paintedRoadScene(adaptMap3dScene(scene, null, false));
  const timeline = buildPaintedTimeline(scene, fps, adapted);
  const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const mapIndex = buildMapWorldIndex(map, adapted);
  const cameraTrack = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex });
  const sightline = buildSightlineIndex(adapted, timeline, cameraTrack, fps);
  const roadside = buildRoadsidePlan(
    adapted,
    !!mapIndex.roads.length,
    mapIndex,
    extractAnimalCameraHints(adapted, cameraTrack, fps),
    sightline,
  );
  const mountainRoad = roadside.mountainRoad!;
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

  // 1. 雙向車道車手與車輛偏移檢核
  const lanes = ['frame,kind,id,rightOffsetM'];
  const plan = buildTrafficPlan(mapIndex, adapted);
  const height = roadside.heights.carvedAt;
  const vignettes = mountainRoad.isAlpine
    ? []
    : buildShotVignettes(adapted, cameraTrack, fps, mountainRoad.hasMountain, mapIndex, height);

  let riderSamples = 0;
  let minRiderOff = Infinity;
  let maxRiderOff = -Infinity;
  let badRiderLanes = 0;
  let badVehLanes = 0;
  let taxiMinDistM = Infinity;
  let taxiBestRun = 0;
  let taxiCurRun = 0;
  let taxiMaxWidthPx = 0;

  for (let f = 0; f < cameraTrack.length; f++) {
    const cam = cameraTrack[f]!;
    const riders = (cam.sceneRiders ?? []).filter((r) => r.active && r.opacity > 0.05);
    const subject = riders.find((r) => r.id === cam.subjectId) ?? riders[0];
    for (const r of riders) {
      if (!ridesOnTwoWayRoad(r.sample, mapIndex)) continue;
      const off = signedLaneOffset(r.sample, r.worldX, r.worldZ);
      lanes.push([f, 'bike', r.id, off.toFixed(3)].join(','));
      riderSamples++;
      if (off < minRiderOff) minRiderOff = off;
      if (off > maxRiderOff) maxRiderOff = off;
      if (off <= 1.03 || off >= 3.26) badRiderLanes++;
    }
    if ((cam.overview ?? 0) > 0.35 || cam.summitSpotlight) continue;
    const points = riders.map((r) => ({ x: r.worldX, z: r.worldZ }));
    const subjectPos: [number, number, number] | null = subject
      ? [subject.worldX, subject.worldY + 2, subject.worldZ]
      : null;
    const opts = { cameraPos: cam.position, subjectPos };
    const ambient = evaluateTrafficAtTime(plan, f / fps, height, points, {
      ...opts,
      focusXZ: [cam.target[0], cam.target[2]],
      maxRadiusM: 185,
      maxVehicles: 44,
    });
    const { vehicles } = evaluateVignettesAtFrame(vignettes, adapted, height, f, fps, points, {
      ...opts,
      mapIndex,
      waterBlocked: plan.waterBlocked,
    });
    for (const v of [...vehicles, ...ambient]) {
      const wrongWay = 'scenario' in v && v.scenario === 'scooter_sidewalk_wrongway' && v.kind === 'scooter';
      const overtaking = 'overtaking' in v && Boolean(v.overtaking);
      const off = signedLaneOffset(v.roadAxis!, v.x, v.z);
      lanes.push([f, 'scenario' in v ? v.scenario : v.kind, v.id, off.toFixed(3)].join(','));
      if (wrongWay ? off >= 0 : !overtaking && off <= 0) badVehLanes++;
    }

    // 追蹤計程車急停情境與車手淨距與寬度
    const taxi = vehicles.find((v) => v.scenario === 'taxi_sudden_stop' && v.isHero);
    if (taxi && subject) {
      const d = Math.hypot(taxi.x - subject.worldX, taxi.z - subject.worldZ);
      if (d < taxiMinDistM) taxiMinDistM = d;
      const b = measureVehicleScreenBounds(cam, taxi.x, taxi.y, taxi.z, taxi.rotY, taxi.kind, taxi.visualScale);
      if (b.visible && b.widthPx > taxiMaxWidthPx) taxiMaxWidthPx = b.widthPx;
      if (b.visible && b.widthPx >= 220) {
        taxiCurRun++;
        if (taxiCurRun > taxiBestRun) taxiBestRun = taxiCurRun;
      } else {
        taxiCurRun = 0;
      }
    } else {
      taxiCurRun = 0;
    }
  }
  fs.writeFileSync(path.join(OUT_DIR, `${prefix}-lanes.csv`), lanes.join('\n') + '\n');

  // 2. 車手 20 點 3D 射線可見比例（含坡頂段落）
  const report = evaluateSceneVisibility({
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
  fs.writeFileSync(path.join(OUT_DIR, `${prefix}-visibility.csv`), report.csv, 'utf8');

  const summitFrames = cameraTrack.filter((c) => c.summitSpotlight).length;
  console.log(
    `[${label}] totalFrames=${timeline.totalFrames} summitFrames=${summitFrames} visEvaluated=${report.totalEvaluated} minVis=${(report.minVisibleRatio * 100).toFixed(1)}% avgVis=${(report.avgVisibleRatio * 100).toFixed(1)}% below85=${report.below85Count} riderLanes=${riderSamples}(${minRiderOff.toFixed(2)}..${maxRiderOff.toFixed(2)}m, bad=${badRiderLanes}) badVehLanes=${badVehLanes}`,
  );
  if (label === 'climb') {
    console.log(
      `  [climb taxi_sudden_stop] minCenterDistM=${taxiMinDistM.toFixed(2)}m maxWidthPx=${taxiMaxWidthPx.toFixed(1)}px bestRunFrames=${taxiBestRun} (${(taxiBestRun / fps).toFixed(2)}s)`,
    );
  }
  if (report.below85Count > 0 || badRiderLanes > 0 || badVehLanes > 0) {
    failed = true;
    for (const r of report.worstRows.filter((x) => x.visibleRatio < 0.85).slice(0, 8)) {
      console.log(
        `  worst f=${r.frame} (${r.timeSec.toFixed(2)}s, ${r.mode}) ratio=${(r.visibleRatio * 100).toFixed(1)}% blockers=[${r.blockers.join(',')}]`,
      );
    }
  }
}

if (matrix) {
  for (const key of process.argv[4] ?? 'ABCD') runSceneCheck(key, key, key);
} else {
  runSceneCheck('city', 'work-city-v3', 'recap-city-t05');
  runSceneCheck('climb', 'work-climb-v3', 'recap-climb-t05');
  runSceneCheck('wuling', 'work-landmark', 'recap-wuling-t05');
}

if (failed) process.exit(1);
