/**
 * 渲染 T-20261224-03 低多邊形卡通街景靜態圖、12 秒三鏡頭樣片與並排比較圖。
 * 用法：
 *   node --import tsx apps/video/scripts/render-lowpoly-sample.ts /Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-03 --stills
 *   node --import tsx apps/video/scripts/render-lowpoly-sample.ts /Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-03 --sample
 * 嚴格使用 port 3973（3950–3999 範圍內）、concurrency 2，不碰 repo data/ 與 .env。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { buildMapWorldIndex } from '../src/map3d/world.js';
import { COMPOSITION_RECAP_PAINTED } from '../src/painted/constants.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import {
  SAMPLE_HUD_SETTLE_FRAMES,
  SAMPLE_SHOT1_FRAMES,
  SAMPLE_SHOT2_FRAMES,
  SAMPLE_TOTAL_FRAMES,
} from '../src/painted/sampleReel.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';

const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Specify an absolute output directory');
}
const doStills = process.argv.includes('--stills');
const doSample = process.argv.includes('--sample');
const startDistArg = process.argv.find((a) => a.startsWith('--start-dist='));
const startDistM = startDistArg ? Number(startDistArg.split('=')[1]) : 1380;

const T02_DIR = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-02';
const T02_WORK = path.join(T02_DIR, 'work-v3');
const TARGET_IMG = path.join(outDir, 'ref', 'target-style.png');
const BEFORE_MP4 = path.join(T02_DIR, 'recap-painted-v3.mp4');

fs.mkdirSync(outDir, { recursive: true });
const workDir = path.join(outDir, 'work');
fs.mkdirSync(workDir, { recursive: true });

const scene = RecapScene.parse(JSON.parse(fs.readFileSync(path.join(T02_WORK, 'scene.json'), 'utf8')));
const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(path.join(T02_WORK, 'map.json'), 'utf8')));

const adapted = adaptMap3dScene(scene, null, false);
const timeline = buildPaintedTimeline(scene, 30, adapted);
const heightAt = makeHeightAt({
  near: adapted.nearTerrain,
  mid: adapted.midTerrain,
  far: adapted.farTerrain,
});
const mapIndex = buildMapWorldIndex(map, adapted);
const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
const sampleStartFrame = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
const sampleEndFrame = sampleStartFrame + SAMPLE_TOTAL_FRAMES - 1;

// 尋找改版前正式版（recap-painted-v3）中，車手最接近 1653 m（鄰近建物密集處）的特寫格號，做完全同里程同鏡頭改版前後對照
const normalTrack = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex });
let compareFrame = rideSeg.startFrame + 120;
let bestDiff = Infinity;
let compareDistM = 0;
for (const pose of normalTrack) {
  if (!pose.closeup || !pose.trackingRiders) continue;
  const r = pose.trackingRiders.find((x) => x.id === pose.subjectId);
  if (!r) continue;
  const diff = Math.abs(r.distM - 1653);
  if (diff < bestDiff) {
    bestDiff = diff;
    compareFrame = pose.frame;
    compareDistM = r.distM;
  }
}
console.log({
  sampleStartFrame,
  sampleEndFrame,
  startDistM,
  compareFrame,
  compareDistM: Number(compareDistM.toFixed(1)),
});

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

function makeSideBySide(leftPath: string, rightPath: string, outPath: string) {
  // 兩張圖統一縮放至高度 1200 px，中間加 14 px 深藍灰分隔線並排
  const filter = [
    '[0:v]scale=-2:1200,pad=iw+14:ih:0:0:color=0x16202c[l]',
    '[1:v]scale=-2:1200[r]',
    '[l][r]hstack=inputs=2,pad=iw+24:ih+24:12:12:color=0x16202c',
  ].join(';');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', leftPath, '-i', rightPath, '-filter_complex', filter, '-frames:v', '1', outPath]);
}

try {
  const sampleProps = { scene, map, sampleReel: { startDistM } };
  const sampleCommon = {
    serveUrl,
    port: 3973,
    puppeteerInstance: browser,
    inputProps: sampleProps,
    logLevel: 'warn' as const,
  };
  const sampleComp = await selectComposition({ ...sampleCommon, id: COMPOSITION_RECAP_PAINTED });

  const shot1Frame = sampleStartFrame + 55;
  const shot2Frame = sampleStartFrame + SAMPLE_SHOT1_FRAMES + 55;
  const shot3Frame = sampleStartFrame + SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES + 45;

  const shot1Path = path.join(outDir, 'shot1-low-rear.png');
  const shot2Path = path.join(outDir, 'shot2-side-pan.png');
  const shot3Path = path.join(outDir, 'shot3-oblique.png');

  if (doStills || !doSample) {
    const t0 = performance.now();
    await renderStill({ ...sampleCommon, composition: sampleComp, frame: shot1Frame, output: shot1Path });
    await renderStill({ ...sampleCommon, composition: sampleComp, frame: shot2Frame, output: shot2Path });
    await renderStill({ ...sampleCommon, composition: sampleComp, frame: shot3Frame, output: shot3Path });
    console.log('Rendered 3 sample stills in', Math.round(performance.now() - t0), 'ms');
  }

  if (doSample) {
    const mp4Path = path.join(outDir, 'sample-v1.mp4');
    const tStart = performance.now();
    let lastBucket = -1;
    await renderMedia({
      ...sampleCommon,
      composition: sampleComp,
      outputLocation: mp4Path,
      frameRange: [sampleStartFrame, sampleEndFrame],
      codec: 'h264',
      crf: 19,
      concurrency: 2,
      overwrite: true,
      onProgress: ({ renderedFrames }) => {
        const b = Math.floor(renderedFrames / 60);
        if (b > lastBucket) {
          lastBucket = b;
          console.log('sample-v1', renderedFrames, '/', SAMPLE_TOTAL_FRAMES, Math.round(performance.now() - tStart), 'ms');
        }
      },
    });
    const elapsedMs = performance.now() - tStart;
    const msPerFrame = elapsedMs / SAMPLE_TOTAL_FRAMES;
    console.log('sample-v1 total ms:', Math.round(elapsedMs), 'ms/frame:', msPerFrame.toFixed(2));
    fs.writeFileSync(
      path.join(workDir, 'timing.json'),
      JSON.stringify({ totalMs: Math.round(elapsedMs), frames: SAMPLE_TOTAL_FRAMES, msPerFrame: Number(msPerFrame.toFixed(2)), startDistM }, null, 2),
    );

    // 從 sample-v1.mp4 抽 3 張鏡頭代表圖與 3x3 抽幀檢核表（驗證無陰影閃爍、破面或物件彈跳）
    const extractFrame = (n: number, outPng: string) =>
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4Path, '-vf', `trim=start_frame=${n},setpts=PTS-STARTPTS`, '-frames:v', '1', outPng]);
    extractFrame(55, shot1Path);
    extractFrame(SAMPLE_SHOT1_FRAMES + 55, shot2Path);
    extractFrame(SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES + 45, shot3Path);

    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-i', mp4Path,
      '-vf', `select='not(mod(n,40))',scale=450:800,tile=3x3:padding=6:color=0x1b2633`,
      '-frames:v', '1', path.join(outDir, 'sample-check-grid.png'),
    ]);
  }

  // 1. 與目標風格圖並排
  if (fs.existsSync(TARGET_IMG)) {
    makeSideBySide(TARGET_IMG, shot1Path, path.join(outDir, 'compare-target.png'));
  }

  // 2. 改版前後同里程並排圖（使用正式版 RecapPainted 完全同格號）
  const afterNormalPath = path.join(workDir, 'after-normal-compare.png');
  const normalCommon = {
    serveUrl,
    port: 3973,
    puppeteerInstance: browser,
    inputProps: { scene, map },
    logLevel: 'warn' as const,
  };
  const normalComp = await selectComposition({ ...normalCommon, id: COMPOSITION_RECAP_PAINTED });
  await renderStill({ ...normalCommon, composition: normalComp, frame: compareFrame, output: afterNormalPath });

  if (fs.existsSync(BEFORE_MP4)) {
    const beforeNormalPath = path.join(workDir, 'before-normal-compare.png');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-i', BEFORE_MP4,
      '-vf', `trim=start_frame=${compareFrame},setpts=PTS-STARTPTS`,
      '-frames:v', '1', beforeNormalPath,
    ]);
    makeSideBySide(beforeNormalPath, afterNormalPath, path.join(outDir, 'compare-before-after.png'));
  }

  // 3. 無地圖圖層降級驗證
  const noMapCommon = {
    serveUrl,
    port: 3973,
    puppeteerInstance: browser,
    inputProps: { scene },
    logLevel: 'warn' as const,
  };
  const noMapComp = await selectComposition({ ...noMapCommon, id: COMPOSITION_RECAP_PAINTED });
  await renderStill({
    ...noMapCommon,
    composition: noMapComp,
    frame: compareFrame,
    output: path.join(outDir, 'still-no-map.png'),
  });
} finally {
  await browser.close({ silent: true });
  fs.rmSync(serveUrl, { recursive: true, force: true });
}
