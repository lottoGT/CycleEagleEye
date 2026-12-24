/**
 * 逐格量測台灣味違規情境（像素寬度、停留時間、OSM 機動車道合規性）與路旁動物（像素高度、停留時間）腳本：
 * - 輸出 `recap-city-v6-violations.csv` 與 `recap-climb-v6-violations.csv`；
 * - 輸出 `v6-inshot-frames.json` 記錄每個情境與動物在完整影片裡最清楚的實際畫格編號，供 ffmpeg 直接從完整影片抽取
 *   `violations-in-shot-v6.png` 與 `animals-in-shot-v6.png`（絕不使用轉盤獨立擺拍）。
 *
 * 用法：
 *   node --import tsx apps/video/scripts/measure-violations-and-animals.ts /Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-04
 */
import fs from 'node:fs';
import path from 'node:path';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { buildMapWorldIndex } from '../src/map3d/world.js';
import { projectToScreen } from '../src/shared/droneCamera.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import {
  buildRoadsidePlan,
  extractAnimalCameraHints,
  measureAnimalAtFrame,
} from '../src/painted/roadsideAssets.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { buildTrafficPlan } from '../src/painted/traffic.js';
import {
  buildShotVignettes,
  evaluateVignettesAtFrame,
  isPointOnCyclewayOnly,
  isPointOnMotorRoad,
  lateralRiderGap,
  measureVehicleScreenBounds,
  SCENARIO_META,
} from '../src/painted/trafficVignettes.js';
import { buildSightlineIndex } from '../src/painted/visibilityCheck.js';

const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Specify an absolute output directory');
}

interface ShotSummary {
  video: string;
  shotIndex: number;
  scenario: string;
  titleZh: string;
  heroKind: string;
  minRequiredPx: number;
  visibleFrames: number;
  visibleSec: number;
  passFrames: number;
  passSec: number;
  maxWidthPx: number;
  bestFrame: number;
  bestTimeSec: number;
  bestWidthPx: number;
  bestCenterX: number;
  bestCenterY: number;
  bubbleText: string;
  offMotorRoadCount: number;
  cyclewayCount: number;
}

interface AnimalSummary {
  video: string;
  animalId: string;
  distM: number;
  scale: number;
  visibleFrames: number;
  pass60Frames: number;
  pass60Sec: number;
  maxHeightPx: number;
  bestFrame: number;
  bestTimeSec: number;
  bestHeightPx: number;
  bestScreenX: number;
  bestScreenY: number;
}

function analyzeScene(videoLabel: string, workDir: string, csvPath: string) {
  const scene = RecapScene.parse(JSON.parse(fs.readFileSync(path.join(workDir, 'scene.json'), 'utf8')));
  const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(path.join(workDir, 'map.json'), 'utf8')));
  const adapted = adaptMap3dScene(scene, null, false);
  const fps = 30;
  const timeline = buildPaintedTimeline(scene, fps, adapted);
  const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const mapIndex = buildMapWorldIndex(map, adapted);
  const track = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex });
  const animalHints = extractAnimalCameraHints(adapted, track);
  const sightline = buildSightlineIndex(adapted, timeline, track, fps);
  const roadside = buildRoadsidePlan(adapted, !!mapIndex.roads.length, mapIndex, animalHints, sightline);
  const mountainRoad = roadside.mountainRoad!;
  const trafficPlan = buildTrafficPlan(mapIndex, adapted);
  const vignettes = buildShotVignettes(
    adapted,
    track,
    fps,
    mountainRoad.hasMountain,
    mapIndex,
    roadside.heights.carvedAt,
  );

  const csvRows: string[] = [
    'shotIndex,scenario,frame,timeSec,heroKind,minRequiredPx,visible,widthPx,heightPx,centerX,centerY,camDistM,vehicleCount,onMotorRoad,onCycleway,truckLateralGapM,centerDistanceM,bubbleText',
  ];
  const shotSummaries: ShotSummary[] = [];

  for (const v of vignettes) {
    const meta = SCENARIO_META[v.scenario];
    let visibleFrames = 0;
    let passFrames = 0;
    let lastPass = -2;
    let consecutive = 0;
    let maxWidthPx = 0;
    let offMotorRoadCount = 0;
    let cyclewayCount = 0;
    let bestScore = -1;
    let bestFrame = v.startFrame;
    let bestWidthPx = 0;
    let bestCenterX = 0;
    let bestCenterY = 0;
    let bestBubble = '';

    for (let f = v.startFrame; f <= v.endFrame; f++) {
      const cam = track[f]!;
      const riders = (cam.trackingRiders ?? []).filter((r) => r.active && r.opacity > 0.05);
      const sub = riders.find((r) => r.id === cam.subjectId) ?? riders[0];
      const { vehicles, bubble } = evaluateVignettesAtFrame(
        [v],
        adapted,
        roadside.heights.carvedAt,
        f,
        fps,
        riders.map((r) => ({ x: r.worldX, z: r.worldZ })),
        {
          mapIndex,
          waterBlocked: trafficPlan.waterBlocked,
          cameraPos: cam.position,
          subjectPos: sub ? [sub.worldX, sub.worldY + 2, sub.worldZ] : null,
        },
      );

      let frameAllMotor = true;
      let frameAnyCycleway = false;
      for (const veh of vehicles) {
        if (!isPointOnMotorRoad(veh.x, veh.z, mapIndex, 0.55)) {
          offMotorRoadCount++;
          frameAllMotor = false;
        }
        if (isPointOnCyclewayOnly(veh.x, veh.z, mapIndex)) {
          cyclewayCount++;
          frameAnyCycleway = true;
        }
      }

      const hero = vehicles.find((x) => x.isHero) ?? vehicles[0];
      if (!hero) continue;
      const gap = sub && hero.kind === 'truck' ? lateralRiderGap(sub, hero) : null;
      const distance = sub ? Math.hypot(sub.worldX - hero.x, sub.worldZ - hero.z) : Infinity;
      if (gap != null && gap < 1.5 && distance < 10) throw new Error(`Truck clearance ${gap}m at ${videoLabel} frame ${f}`);
      const b = measureVehicleScreenBounds(cam, hero.x, hero.y, hero.z, hero.rotY, hero.kind, hero.visualScale);
      csvRows.push(
        [
          v.shotIndex,
          v.scenario,
          f,
          (f / fps).toFixed(2),
          hero.kind,
          meta.minHeroWidthPx,
          b.visible ? 1 : 0,
          b.widthPx.toFixed(1),
          b.heightPx.toFixed(1),
          b.centerX.toFixed(1),
          b.centerY.toFixed(1),
          b.camDistM.toFixed(1),
          vehicles.length,
          frameAllMotor ? 1 : 0,
          frameAnyCycleway ? 1 : 0,
          gap?.toFixed(3) ?? '', distance.toFixed(3),
          `"${bubble?.text ?? ''}"`,
        ].join(','),
      );

      if (b.visible) {
        visibleFrames++;
        if (b.widthPx >= meta.minHeroWidthPx) {
          consecutive = lastPass === f - 1 ? consecutive + 1 : 1;
          lastPass = f;
          passFrames = Math.max(passFrames, consecutive);
        }
        if (b.widthPx > maxWidthPx) maxWidthPx = b.widthPx;
        const meetsMin = b.widthPx >= meta.minHeroWidthPx ? 1 : 0;
        const fullyInside = b.minX >= 12 && b.maxX <= 1068 ? 1 : 0;
        const hasBubble = bubble && bubble.opacity > 0.6 ? 1 : 0;
        // 山路後視角優先選狗頭離後貨架最遠、且車手沒有擋住的角度。
        let dogScore = 0;
        if (hero.dogLooksBack) {
          const projectX = (x: number, z: number) => projectToScreen(cam, [
            hero.x + hero.visualScale * (x * Math.cos(hero.rotY) + z * Math.sin(hero.rotY)),
            hero.y + hero.visualScale * 1.28,
            hero.z + hero.visualScale * (z * Math.cos(hero.rotY) - x * Math.sin(hero.rotY)),
          ], 1080, 1920).x;
          const dogX = projectX(0.40, 0.35);
          const cargoX = projectX(0, -0.76);
          if (Math.abs(dogX - 540) > 165) dogScore = Math.min(900, Math.abs(dogX - cargoX) * 8);
        }
        const sc = dogScore + meetsMin * 2500 + fullyInside * 1500 + hasBubble * 600 + b.widthPx - Math.abs(b.centerX - 540) * 0.4;
        if (sc > bestScore) {
          bestScore = sc;
          bestFrame = f;
          bestWidthPx = b.widthPx;
          bestCenterX = b.centerX;
          bestCenterY = b.centerY;
          bestBubble = bubble?.text ?? '';
        }
      }
    }

    shotSummaries.push({
      video: videoLabel,
      shotIndex: v.shotIndex,
      scenario: v.scenario,
      titleZh: meta.titleZh,
      heroKind: meta.heroKind,
      minRequiredPx: meta.minHeroWidthPx,
      visibleFrames,
      visibleSec: Number((visibleFrames / fps).toFixed(2)),
      passFrames,
      passSec: Number((passFrames / fps).toFixed(2)),
      maxWidthPx: Number(maxWidthPx.toFixed(1)),
      bestFrame,
      bestTimeSec: Number((bestFrame / fps).toFixed(2)),
      bestWidthPx: Number(bestWidthPx.toFixed(1)),
      bestCenterX: Number(bestCenterX.toFixed(0)),
      bestCenterY: Number(bestCenterY.toFixed(0)),
      bubbleText: bestBubble,
      offMotorRoadCount,
      cyclewayCount,
    });
  }

  fs.writeFileSync(csvPath, csvRows.join('\n') + '\n', 'utf8');

  const animalSummaries: AnimalSummary[] = [];
  for (const a of roadside.animals) {
    if (!a.perched && sightline.occludes(a.x, a.y, a.z, 1.4, 2.2)) continue;
    let visibleFrames = 0;
    let pass60Frames = 0, run = 0, lastFrame = -2;
    let maxHeightPx = 0;
    let bestScore = -1;
    let bestFrame = 0;
    let bestHeightPx = 0;
    let bestScreenX = 0;
    let bestScreenY = 0;
    for (let f = 0; f < track.length; f++) {
      const cam = track[f]!;
      if (cam.clock.cloud > 0.15 || (cam.overview ?? 0) > 0.15) continue;
      const m = measureAnimalAtFrame(cam, a, f, fps);
      if (m.visible) {
        visibleFrames++;
        if (m.heightPx >= 60) {
          run = lastFrame === f-1 ? run + 1 : 1;
          lastFrame = f;
          pass60Frames = Math.max(pass60Frames, run);
          if (m.heightPx > maxHeightPx) maxHeightPx = m.heightPx;
          // 挑選位於畫面中央附近（不貼邊）且尺寸清楚的最佳畫格
          const centered = m.screenX >= 150 && m.screenX <= 930 &&
            (!a.perched || Math.abs(m.screenX - 540) > 210) ? 1 : 0;
          const sc = centered * 1200 + Math.min(240, m.heightPx) -
            Math.abs(m.screenX - 540) * (a.id === 'pigeon-flock' ? 0.05 : 0.45);
          if (sc > bestScore) {
            bestScore = sc;
            bestFrame = f;
            bestHeightPx = m.heightPx;
            bestScreenX = m.screenX;
            bestScreenY = m.screenY;
          }
        }
      }
    }
    if (process.argv.includes('--debug')) console.log(a.id, a.distM, pass60Frames, bestFrame, maxHeightPx);
    if (pass60Frames >= 30) {
      animalSummaries.push({
        video: videoLabel,
        animalId: a.id,
        distM: Math.round(a.distM),
        scale: a.scale,
        visibleFrames,
        pass60Frames,
        pass60Sec: Number((pass60Frames / fps).toFixed(2)),
        maxHeightPx: Number(maxHeightPx.toFixed(1)),
        bestFrame,
        bestTimeSec: Number((bestFrame / fps).toFixed(2)),
        bestHeightPx: Number(bestHeightPx.toFixed(1)),
        bestScreenX: Number(bestScreenX.toFixed(0)),
        bestScreenY: Number(bestScreenY.toFixed(0)),
      });
    }
  }

  return { shotSummaries, animalSummaries };
}

const city = analyzeScene(
  'recap-city-full-v6',
  path.join(outDir, 'work-city-v3'),
  path.join(outDir, 'recap-city-v6-violations.csv'),
);
const climb = analyzeScene(
  'recap-climb-full-v6',
  path.join(outDir, 'work-climb-v3'),
  path.join(outDir, 'recap-climb-v6-violations.csv'),
);

const report = {
  city,
  climb,
};
const jsonPath = path.join(outDir, 'v6-inshot-frames.json');
fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');

console.log('=== VIOLATIONS SUMMARY ===');
for (const s of [...city.shotSummaries, ...climb.shotSummaries]) {
  console.log(
    `  ${s.video} shot#${s.shotIndex} [${s.scenario}]: longestRun>=${s.minRequiredPx}px=${s.passFrames}f (${s.passSec}s) maxW=${s.maxWidthPx}px best=@f=${s.bestFrame}(${s.bestTimeSec}s) w=${s.bestWidthPx}px (${s.bestCenterX},${s.bestCenterY}) bubble="${s.bubbleText}" offRoad=${s.offMotorRoadCount} cycleway=${s.cyclewayCount}`,
  );
}
console.log('=== ANIMALS SUMMARY (>=60px & >=1.0s) ===');
for (const a of [...city.animalSummaries, ...climb.animalSummaries]) {
  console.log(
    `  ${a.video} ${a.animalId}@${a.distM}m: >=60px=${a.pass60Frames}f (${a.pass60Sec}s) maxH=${a.maxHeightPx}px best=@f=${a.bestFrame}(${a.bestTimeSec}s) h=${a.bestHeightPx}px (${a.bestScreenX},${a.bestScreenY})`,
  );
}

const badViolations = [...city.shotSummaries, ...climb.shotSummaries].filter(
  (s) => s.passFrames < 45 || s.offMotorRoadCount > 0 || s.cyclewayCount > 0,
);
if (city.shotSummaries.length !== 3 || climb.shotSummaries.length !== 3 || badViolations.length > 0 || city.animalSummaries.length < 2 || climb.animalSummaries.length < 2) {
  console.error('FAILED thresholds!', {
    badViolations: badViolations.length,
    cityAnimals: city.animalSummaries.length,
    climbAnimals: climb.animalSummaries.length,
  });
  process.exit(1);
}
console.log(`ALL THRESHOLDS PASSED! Report saved to ${jsonPath}`);
