/**
 * T-20261224-04 第三輪（E → F → G）驗收產出腳本：
 *   --sheets      輸出 asset-sheet.png（24 素材 6×4）與 violations-sheet.png（8 違規情境 4×2）
 *   --landmark    輸出 landmark-demo.mp4（約 12 秒，台14甲線昆陽→武嶺真實道路經過武嶺碑）與 9 格抽幀
 *   --city-v3     輸出 recap-city-full-v3.mp4（含真實 OSM features/zones/動物/台灣味違規）與每 1 秒抽幀拼圖
 *   --climb-v3    輸出 recap-climb-full-v3.mp4（含真實 OSM features/zones/動物/台灣味違規）與每 1 秒抽幀拼圖
 *   --animals     從實際渲染好的 v3／landmark 影片中抽取動物入鏡畫格，拼成 animals-in-shot.png
 * 嚴格使用 port 3974（3950–3999）、concurrency 2，不碰 repo data/ 與 .env，保留全部舊檔。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { buildMapWorldIndex } from '../src/map3d/world.js';
import { COMPOSITION_RECAP_PAINTED } from '../src/painted/constants.js';
import {
  ASSET_SHEET_TOTAL_FRAMES,
  COMPOSITION_PAINTED_ASSET_SHEET,
} from '../src/painted/LowpolyAssetSheet.js';
import {
  COMPOSITION_PAINTED_VIOLATIONS_SHEET,
  VIOLATIONS_SHEET_TOTAL_FRAMES,
} from '../src/painted/LowpolyViolationsSheet.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import { buildRoadsidePlan, extractAnimalCameraHints } from '../src/painted/roadsideAssets.js';
import {
  computeSampleReelTrack,
  SAMPLE_HUD_SETTLE_FRAMES,
  SAMPLE_TOTAL_FRAMES,
} from '../src/painted/sampleReel.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { projectToScreen } from '../src/shared/droneCamera.js';

const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Specify an absolute output directory');
}

const runSheets = process.argv.includes('--sheets');
const runLandmark = process.argv.includes('--landmark');
const runCityV3 = process.argv.includes('--city-v3');
const runClimbV3 = process.argv.includes('--climb-v3');
const runAnimals = process.argv.includes('--animals');

const workDir = path.join(outDir, 'work', 'v3');
fs.mkdirSync(workDir, { recursive: true });

function loadScenePair(subDir: string) {
  const dir = path.join(outDir, subDir);
  return {
    scene: RecapScene.parse(JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8'))),
    map: RecapMapLayer.parse(JSON.parse(fs.readFileSync(path.join(dir, 'map.json'), 'utf8'))),
  };
}

const needBrowser = runSheets || runLandmark || runCityV3 || runClimbV3;
const timings: Record<string, { frames: number; totalMs: number; msPerFrame: number }> = {};

if (needBrowser) {
  const serveUrl = await bundle({
    entryPoint: path.resolve('apps/video/src/index.ts'),
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
    }),
  });

  const browser = await openBrowser('chrome', {
    browserExecutable: process.env.RECAP_CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    chromeMode: 'chrome-for-testing',
    chromiumOptions: { gl: 'angle' },
  });

  try {
    if (runSheets) {
      // 1. 全素材低多邊形總覽圖 asset-sheet.png（24 格 6×4）
      const assetDir = path.join(workDir, 'asset-frames');
      fs.mkdirSync(assetDir, { recursive: true });
      const assetCommon = { serveUrl, port: 3974, puppeteerInstance: browser, logLevel: 'warn' as const };
      const assetComp = await selectComposition({ ...assetCommon, id: COMPOSITION_PAINTED_ASSET_SHEET });
      for (let f = 0; f < ASSET_SHEET_TOTAL_FRAMES; f++) {
        await renderStill({
          ...assetCommon,
          composition: assetComp,
          frame: f,
          output: path.join(assetDir, `f_${String(f).padStart(2, '0')}.png`),
        });
      }
      execFileSync('ffmpeg', [
        '-v', 'error', '-y',
        '-framerate', '1',
        '-i', path.join(assetDir, 'f_%02d.png'),
        '-vf', 'scale=360:360,tile=6x4:padding=6:color=0x16202c',
        '-frames:v', '1',
        path.join(outDir, 'asset-sheet.png'),
      ]);
      console.log('Generated asset-sheet.png (24 assets, 6x4)');

      // 2. 台灣味 8 種違規情境一覽圖 violations-sheet.png（8 格 4×2）
      const violDir = path.join(workDir, 'violation-frames');
      fs.mkdirSync(violDir, { recursive: true });
      const violComp = await selectComposition({ ...assetCommon, id: COMPOSITION_PAINTED_VIOLATIONS_SHEET });
      for (let f = 0; f < VIOLATIONS_SHEET_TOTAL_FRAMES; f++) {
        await renderStill({
          ...assetCommon,
          composition: violComp,
          frame: f,
          output: path.join(violDir, `v_${String(f).padStart(2, '0')}.png`),
        });
      }
      execFileSync('ffmpeg', [
        '-v', 'error', '-y',
        '-framerate', '1',
        '-i', path.join(violDir, 'v_%02d.png'),
        '-vf', 'scale=520:390,tile=4x2:padding=8:color=0x16202c',
        '-frames:v', '1',
        path.join(outDir, 'violations-sheet.png'),
      ]);
      console.log('Generated violations-sheet.png (8 scenarios, 4x2)');
    }

    if (runLandmark) {
      const { scene, map } = loadScenePair('work-landmark');
      const adapted = adaptMap3dScene(scene, null, false);
      const timeline = buildPaintedTimeline(scene, 30, adapted);
      const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
      const startFrame = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
      const endFrame = startFrame + SAMPLE_TOTAL_FRAMES - 1;
      // 昆陽→武嶺全長 2,241 m，武嶺碑位於真實座標 2,149 m：從 2,065 m 起拍，12 秒內正好沿真實山路騎過武嶺碑！
      const sampleProps = { scene, map, sampleReel: { startDistM: 2065 } };
      const common = { serveUrl, port: 3974, puppeteerInstance: browser, inputProps: sampleProps, logLevel: 'warn' as const };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      const mp4 = path.join(outDir, 'landmark-demo.mp4');
      const t0 = performance.now();
      await renderMedia({
        ...common,
        composition: comp,
        outputLocation: mp4,
        frameRange: [startFrame, endFrame],
        codec: 'h264',
        crf: 19,
        concurrency: 2,
        overwrite: true,
      });
      const elapsed = performance.now() - t0;
      timings.landmarkDemo = {
        frames: SAMPLE_TOTAL_FRAMES,
        totalMs: Math.round(elapsed),
        msPerFrame: Number((elapsed / SAMPLE_TOTAL_FRAMES).toFixed(2)),
      };
      console.log('landmarkDemo:', timings.landmarkDemo);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4,
        '-vf', `select='not(mod(n,40))',scale=360:640,tile=3x3:padding=6:color=0x16202c`,
        '-frames:v', '1', path.join(outDir, 'landmark-demo-grid.png'),
      ]);
    }

    const renderFullV3 = async (label: string, subDir: string, outMp4: string, outGrid: string) => {
      const { scene, map } = loadScenePair(subDir);
      const common = { serveUrl, port: 3974, puppeteerInstance: browser, inputProps: { scene, map }, logLevel: 'warn' as const };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      const mp4 = path.join(outDir, outMp4);
      const t0 = performance.now();
      let last = -1;
      await renderMedia({
        ...common,
        composition: comp,
        outputLocation: mp4,
        codec: 'h264',
        crf: 19,
        concurrency: 2,
        overwrite: true,
        onProgress: ({ renderedFrames }) => {
          const b = Math.floor(renderedFrames / 120);
          if (b > last) {
            last = b;
            console.log(label, renderedFrames, '/', comp.durationInFrames, Math.round(performance.now() - t0), 'ms');
          }
        },
      });
      const elapsed = performance.now() - t0;
      timings[label] = {
        frames: comp.durationInFrames,
        totalMs: Math.round(elapsed),
        msPerFrame: Number((elapsed / comp.durationInFrames).toFixed(2)),
      };
      console.log(label, timings[label]);

      // 每 1 秒抽 1 幀拼圖
      const samples = Math.ceil(comp.durationInFrames / 30);
      const cols = 8;
      const rows = Math.ceil(samples / cols);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4,
        '-vf', `select='not(mod(n,30))',scale=216:384,tile=${cols}x${rows}:padding=4:color=0x16202c`,
        '-frames:v', '1', path.join(outDir, outGrid),
      ]);
    };

    if (runCityV3) {
      await renderFullV3('cityFullV3', 'work-city-v3', 'recap-city-full-v3.mp4', 'recap-city-v3-grid-1s.png');
    }
    if (runClimbV3) {
      await renderFullV3('climbFullV3', 'work-climb-v3', 'recap-climb-full-v3.mp4', 'recap-climb-v3-grid-1s.png');
    }
  } finally {
    await browser.close({ silent: true });
    fs.rmSync(serveUrl, { recursive: true, force: true });
  }
}

if (runAnimals) {
  // 從實際渲染好的 v3 與 landmark 影片中抽取動物入鏡畫格，拼成 animals-in-shot.png
  const animalDir = path.join(workDir, 'animals-frames');
  fs.mkdirSync(animalDir, { recursive: true });
  const extracted: Array<{ file: string; label: string }> = [];

  const scanVideo = (
    videoName: string,
    subDir: string,
    sampleStartDistM?: number,
  ) => {
    const mp4Path = path.join(outDir, videoName);
    if (!fs.existsSync(mp4Path)) return;
    const { scene, map } = loadScenePair(subDir);
    const adapted = adaptMap3dScene(scene, null, false);
    const tl = buildPaintedTimeline(scene, 30, adapted);
    const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
    const mapIndex = buildMapWorldIndex(map, adapted);
    const baseTrack = computePaintedCameraTrack(adapted, tl, { heightAt, mapIndex });
    let track = baseTrack;
    let frameOffset = 0;
    let startF = 90;
    let endF = tl.finishEndFrame - 1;
    if (sampleStartDistM !== undefined) {
      const rideSeg = tl.segments.find((s) => s.kind === 'ride')!;
      startF = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
      endF = startF + SAMPLE_TOTAL_FRAMES - 1;
      frameOffset = startF;
      track = computeSampleReelTrack(adapted, tl, baseTrack, heightAt, mapIndex, { startDistM: sampleStartDistM }).track;
    }
    const hints = extractAnimalCameraHints(adapted, track);
    const rs = buildRoadsidePlan(adapted, true, mapIndex, hints);

    for (const an of rs.animals) {
      let best: { f: number; d: number } | null = null;
      for (let f = startF; f <= endF; f++) {
        const c = track[f]!;
        if (!c || c.clock.cloud > 0.1 || (c.overview ?? 0) > 0.1) continue;
        const d = Math.hypot(c.position[0] - an.x, c.position[2] - an.z);
        if (d > 62) continue;
        const p = projectToScreen(c, [an.x, an.y + 1, an.z], 1080, 1920);
        if (p.depth > 2 && p.x > 60 && p.x < 1020 && p.y > 260 && p.y < 1680) {
          if (!best || d < best.d) best = { f, d };
        }
      }
      if (best) {
        const localFrame = best.f - frameOffset;
        const outPng = path.join(animalDir, `a_${String(extracted.length).padStart(2, '0')}.png`);
        execFileSync('ffmpeg', [
          '-v', 'error', '-y',
          '-i', mp4Path,
          '-vf', `select='eq(n,${localFrame})',scale=420:746`,
          '-frames:v', '1',
          outPng,
        ]);
        extracted.push({
          file: outPng,
          label: `${videoName} f=${localFrame} (${(localFrame / 30).toFixed(1)}s) ${an.id} d=${Math.round(best.d)}m`,
        });
      }
    }
  };

  scanVideo('recap-city-full-v3.mp4', 'work-city-v3');
  scanVideo('recap-climb-full-v3.mp4', 'work-climb-v3');
  scanVideo('landmark-demo.mp4', 'work-landmark', 2065);

  console.log('Extracted in-shot animal frames:', extracted);
  if (extracted.length > 0) {
    const cols = Math.min(4, extracted.length);
    const rows = Math.ceil(extracted.length / cols);
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-framerate', '1',
      '-i', path.join(animalDir, 'a_%02d.png'),
      '-vf', `tile=${cols}x${rows}:padding=8:color=0x16202c`,
      '-frames:v', '1',
      path.join(outDir, 'animals-in-shot.png'),
    ]);
    console.log(`Generated animals-in-shot.png (${extracted.length} frames, ${cols}x${rows})`);
  }
}

const timingFile = path.join(outDir, 'work', 'timings.json');
const prev = fs.existsSync(timingFile) ? JSON.parse(fs.readFileSync(timingFile, 'utf8')) : {};
fs.writeFileSync(timingFile, JSON.stringify({ ...prev, ...timings }, null, 2));
