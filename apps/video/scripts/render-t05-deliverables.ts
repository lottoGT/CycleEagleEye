/**
 * T-20261224-05 驗收渲染與抽幀腳本：
 *   --stills   先出半解析度靜態拼圖（風櫃嘴坡頂 3 人、武嶺坡頂 3 人、T-04 三項瑕疵對照）確認構圖
 *   --full     輸出三支 1080×1920 @ 30fps 完整影片（風櫃嘴 3 人、昆陽→武嶺 3 人、市區完整版），
 *              各附 1 fps 抽幀拼圖，風櫃嘴與武嶺的坡頂段落另附 4 fps 抽幀拼圖
 *   --city / --climb / --wuling  單獨渲染指定影片（搭配 --full）
 *
 * 嚴格使用 port 3975（3950–3999）、concurrency 2，不碰 data/ 與 .env。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { COMPOSITION_RECAP_PAINTED } from '../src/painted/constants.js';
import { SAMPLE_HUD_SETTLE_FRAMES, SAMPLE_TOTAL_FRAMES } from '../src/painted/sampleReel.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';

const T04_DIR = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-04';
const OUT_DIR = process.argv[2] && path.isAbsolute(process.argv[2])
  ? process.argv[2]
  : '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-05';

const isStills = process.argv.includes('--stills');
const isT05b = process.argv.includes('--t05b');
const isT05c = process.argv.includes('--t05c');
const isFull = process.argv.includes('--full') || isT05b || isT05c || !isStills;
const onlyCity = process.argv.includes('--city');
const onlyClimb = process.argv.includes('--climb');
const onlyWuling = process.argv.includes('--wuling');
const onlyLandmarkShort = process.argv.includes('--landmark-short');
const runAll = !onlyCity && !onlyClimb && !onlyWuling && !onlyLandmarkShort;
const runCity = (runAll && !isT05b && !isT05c) || onlyCity;
const runClimb = runAll || onlyClimb;
const runWuling = (runAll && !isT05c) || onlyWuling;
const runLandmarkShort = (runAll && isT05b) || onlyLandmarkShort;
const tag = isT05c ? 't05c' : isT05b ? 't05b' : 't05';

const WORK_DIR = path.join(OUT_DIR, 'work');
const STILLS_DIR = path.join(WORK_DIR, 'stills');
fs.mkdirSync(STILLS_DIR, { recursive: true });

function loadPair(subDir: string) {
  const dir = path.join(T04_DIR, subDir);
  return {
    scene: RecapScene.parse(JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8'))),
    map: RecapMapLayer.parse(JSON.parse(fs.readFileSync(path.join(dir, 'map.json'), 'utf8'))),
  };
}

function tileImages(dir: string, pattern: string, cols: number, rows: number, outPng: string) {
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-framerate', '1',
    '-i', path.join(dir, pattern),
    '-vf', `tile=${cols}x${rows}:padding=6:color=0x16202c`,
    '-frames:v', '1', outPng,
  ]);
}

const cityPair = loadPair('work-city-v3');
const climbPair = loadPair('work-climb-v3');
const wulingPair = loadPair('work-landmark');

const summarize = (label: string, pair: { scene: RecapScene }) => {
  const adapted = adaptMap3dScene(pair.scene, null, false);
  const tl = buildPaintedTimeline(pair.scene, 30, adapted);
  console.log(`[${label}] totalFrames=${tl.totalFrames} (base=${tl.baseTotalFrames ?? tl.totalFrames}) finishEnd=${tl.finishEndFrame} summits=${tl.summitSpotlights?.length ?? 0}`);
  for (const sp of tl.summitSpotlights ?? []) {
    console.log(
      `  summit#${sp.index} name=${sp.name ?? '(none)'} ele=${sp.eleM?.toFixed(1)}m anchor=${Math.round(sp.anchorDistM)}m landmark=${sp.landmarkAssetId ?? '-'} frames=[${sp.outputStartFrame}..${sp.outputEndFrame}) (${(sp.durationFrames / 30).toFixed(2)}s)`,
    );
    for (const sl of sp.slots) {
      console.log(
        `    slot#${sl.index} [${sl.startFrame}..${sl.endFrame}) ${sl.mode}:`,
        sl.riders.map((r) => `${r.name}@${Math.round((r.passMs - tl.activityStartMs) / 1000)}s`).join(', '),
      );
    }
  }
  return tl;
};

const cityTl = summarize('city', cityPair);
const climbTl = summarize('climb', climbPair);
const wulingTl = summarize('wuling', wulingPair);

const serveUrl = await bundle({
  entryPoint: path.resolve('apps/video/src/index.ts'),
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});

const browser = await openBrowser('chrome', {
  chromeMode: 'chrome-for-testing',
  chromiumOptions: { gl: 'angle' },
});

const timings: Record<string, { frames: number; totalMs: number; msPerFrame: number }> = {};

try {
  if (isStills) {
    // 1. 昆陽→武嶺 坡頂特寫（3 人各 3 張 = 9 張，3x3）
    {
      const sp = wulingTl.summitSpotlights![0]!;
      const dir = path.join(STILLS_DIR, 'wuling-summit');
      fs.mkdirSync(dir, { recursive: true });
      const common = {
        serveUrl,
        port: 3975,
        puppeteerInstance: browser,
        inputProps: { scene: wulingPair.scene, map: wulingPair.map },
        logLevel: 'warn' as const,
      };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      let idx = 0;
      for (const sl of sp.slots) {
        // 含第 0 格（槽位開頭，檢查是否空景）、中段與尾聲（檢查壓線與是否碰字卡）
        const fsList = [
          sl.startFrame + (sl.index === 0 ? 7 : 0),
          sl.startFrame + Math.round(sl.durationFrames * 0.5),
          sl.endFrame - 2,
        ];
        for (const f of fsList) {
          await renderStill({
            ...common,
            composition: comp,
            frame: f,
            scale: 0.5,
            output: path.join(dir, `f_${String(idx++).padStart(2, '0')}.png`),
          });
        }
      }
      tileImages(dir, 'f_%02d.png', 3, sp.slots.length, path.join(STILLS_DIR, 'stills-wuling-summit.png'));
      console.log('Wrote stills-wuling-summit.png');
    }

    // 2. 風櫃嘴 坡頂特寫（3 人各 3 張 = 9 張，3x3）
    {
      const sp = climbTl.summitSpotlights![0]!;
      const dir = path.join(STILLS_DIR, 'climb-summit');
      fs.mkdirSync(dir, { recursive: true });
      const common = {
        serveUrl,
        port: 3975,
        puppeteerInstance: browser,
        inputProps: { scene: climbPair.scene, map: climbPair.map },
        logLevel: 'warn' as const,
      };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      let idx = 0;
      for (const sl of sp.slots) {
        const fsList = [
          sl.startFrame + (sl.index === 0 ? 7 : 0),
          sl.startFrame + Math.round(sl.durationFrames * 0.5),
          sl.endFrame - 2,
        ];
        for (const f of fsList) {
          await renderStill({
            ...common,
            composition: comp,
            frame: f,
            scale: 0.5,
            output: path.join(dir, `f_${String(idx++).padStart(2, '0')}.png`),
          });
        }
      }
      tileImages(dir, 'f_%02d.png', 3, sp.slots.length, path.join(STILLS_DIR, 'stills-climb-summit.png'));
      console.log('Wrote stills-climb-summit.png');
    }

    // 3. T-04 三項小瑕疵靜態確認（市區 14–18s 人行道、爬坡 10.3s 彎道 & 15s 計程車、武嶺短片前 5s）
    {
      const dir = path.join(STILLS_DIR, 't04-fixes');
      fs.mkdirSync(dir, { recursive: true });
      let idx = 0;

      // 市區 14.5s, 16.0s, 17.5s
      const cityCommon = {
        serveUrl,
        port: 3975,
        puppeteerInstance: browser,
        inputProps: { scene: cityPair.scene, map: cityPair.map },
        logLevel: 'warn' as const,
      };
      const cityComp = await selectComposition({ ...cityCommon, id: COMPOSITION_RECAP_PAINTED });
      for (const f of [435, 480, 525]) {
        await renderStill({
          ...cityCommon,
          composition: cityComp,
          frame: f,
          scale: 0.5,
          output: path.join(dir, `f_${String(idx++).padStart(2, '0')}.png`),
        });
      }

      // 爬坡 10.3s（確認仍無深灰多邊形）+ 15.0s + 16.0s（計程車距離）
      const climbCommon = {
        serveUrl,
        port: 3975,
        puppeteerInstance: browser,
        inputProps: { scene: climbPair.scene, map: climbPair.map },
        logLevel: 'warn' as const,
      };
      const climbComp = await selectComposition({ ...climbCommon, id: COMPOSITION_RECAP_PAINTED });
      for (const f of [309, 450, 480]) {
        await renderStill({
          ...climbCommon,
          composition: climbComp,
          frame: f,
          scale: 0.5,
          output: path.join(dir, `f_${String(idx++).padStart(2, '0')}.png`),
        });
      }

      // 武嶺短片（sampleReel）前 5 秒：1s, 2.5s, 4.2s（確認車手不擋牌樓）
      const rideSeg = wulingTl.segments.find((s) => s.kind === 'ride')!;
      const sampleStart = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
      const sampleCommon = {
        serveUrl,
        port: 3975,
        puppeteerInstance: browser,
        inputProps: {
          scene: wulingPair.scene,
          map: wulingPair.map,
          sampleReel: { startDistM: 2120, closeupSpeed: 1.3 },
        },
        logLevel: 'warn' as const,
      };
      const sampleComp = await selectComposition({ ...sampleCommon, id: COMPOSITION_RECAP_PAINTED });
      for (const offset of [30, 75, 126]) {
        await renderStill({
          ...sampleCommon,
          composition: sampleComp,
          frame: sampleStart + offset,
          scale: 0.5,
          output: path.join(dir, `f_${String(idx++).padStart(2, '0')}.png`),
        });
      }

      tileImages(dir, 'f_%02d.png', 3, 3, path.join(STILLS_DIR, 'stills-t04-fixes.png'));
      console.log('Wrote stills-t04-fixes.png');
    }
  }

  if (isFull) {
    const renderFull = async (
      key: string,
      pair: { scene: RecapScene; map: RecapMapLayer },
      tl: ReturnType<typeof buildPaintedTimeline>,
      mp4Name: string,
      grid1sName: string,
      summit4fpsName?: string,
    ) => {
      const common = {
        serveUrl,
        port: 3975,
        puppeteerInstance: browser,
        inputProps: { scene: pair.scene, map: pair.map },
        logLevel: 'warn' as const,
      };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      const mp4Path = path.join(OUT_DIR, mp4Name);
      const t0 = performance.now();
      let lastBucket = -1;
      await renderMedia({
        ...common,
        composition: comp,
        outputLocation: mp4Path,
        codec: 'h264',
        crf: 19,
        concurrency: 2,
        overwrite: true,
        onProgress: ({ renderedFrames }) => {
          const b = Math.floor(renderedFrames / 120);
          if (b > lastBucket) {
            lastBucket = b;
            console.log(key, renderedFrames, '/', comp.durationInFrames, Math.round(performance.now() - t0), 'ms');
          }
        },
      });
      const elapsed = performance.now() - t0;
      timings[key] = {
        frames: comp.durationInFrames,
        totalMs: Math.round(elapsed),
        msPerFrame: Number((elapsed / comp.durationInFrames).toFixed(2)),
      };
      console.log(key, timings[key]);

      // 每 1 秒抽幀拼圖
      const samples1s = Math.ceil(comp.durationInFrames / 30);
      const cols = 8;
      const rows = Math.ceil(samples1s / cols);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4Path,
        '-vf', `select='not(mod(n,30))',scale=216:384,tile=${cols}x${rows}:padding=4:color=0x16202c`,
        '-frames:v', '1', path.join(OUT_DIR, grid1sName),
      ]);

      // 坡頂段落另附每秒 4 格（每 7–8 格取 1 格）高解析抽幀
      if (summit4fpsName && tl.summitSpotlights?.length) {
        const sp = tl.summitSpotlights[0]!;
        const startF = Math.max(0, sp.outputStartFrame - 8);
        const endF = Math.min(comp.durationInFrames - 1, sp.outputEndFrame + 8);
        const stepExpr = `between(n,${startF},${endF})*not(mod(n-${startF},7))`;
        const estCount = Math.floor((endF - startF) / 7) + 1;
        const sCols = 6;
        const sRows = Math.ceil(estCount / sCols);
        execFileSync('ffmpeg', [
          '-v', 'error', '-y', '-i', mp4Path,
          '-vf', `select='${stepExpr}',scale=270:480,tile=${sCols}x${sRows}:padding=4:color=0x16202c`,
          '-frames:v', '1', path.join(OUT_DIR, summit4fpsName),
        ]);
      }
    };

    if (runClimb) {
      await renderFull(
        `climbFull_${tag}`,
        climbPair,
        climbTl,
        `recap-climb-full-${tag}.mp4`,
        `recap-climb-${tag}-grid-1s.png`,
        `recap-climb-${tag}-summit-4fps.png`,
      );
    }
    if (runWuling) {
      await renderFull(
        `wulingFull_${tag}`,
        wulingPair,
        wulingTl,
        `recap-wuling-full-${tag}.mp4`,
        `recap-wuling-${tag}-grid-1s.png`,
        `recap-wuling-${tag}-summit-4fps.png`,
      );
    }
    if (runCity) {
      await renderFull(
        `cityFull_${tag}`,
        cityPair,
        cityTl,
        `recap-city-full-${tag}.mp4`,
        `recap-city-${tag}-grid-1s.png`,
      );
    }
    if (runLandmarkShort) {
      const rideSeg = wulingTl.segments.find((s) => s.kind === 'ride')!;
      const startFrame = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
      const endFrame = startFrame + SAMPLE_TOTAL_FRAMES - 1;
      const common = {
        serveUrl,
        port: 3975,
        puppeteerInstance: browser,
        inputProps: {
          scene: wulingPair.scene,
          map: wulingPair.map,
          sampleReel: { startDistM: 2120, closeupSpeed: 1.3 },
        },
        logLevel: 'warn' as const,
      };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      const mp4Path = path.join(OUT_DIR, 'landmark-demo-t05.mp4');
      const t0 = performance.now();
      await renderMedia({
        ...common,
        composition: comp,
        outputLocation: mp4Path,
        frameRange: [startFrame, endFrame],
        codec: 'h264',
        crf: 19,
        concurrency: 2,
        overwrite: true,
      });
      const elapsed = performance.now() - t0;
      timings.landmarkDemoT05 = {
        frames: SAMPLE_TOTAL_FRAMES,
        totalMs: Math.round(elapsed),
        msPerFrame: Number((elapsed / SAMPLE_TOTAL_FRAMES).toFixed(2)),
      };
      console.log('landmarkDemoT05', timings.landmarkDemoT05);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4Path,
        '-vf', `select='not(mod(n,40))',scale=360:640,tile=3x3:padding=6:color=0x16202c`,
        '-frames:v', '1', path.join(OUT_DIR, 'landmark-demo-t05-grid.png'),
      ]);
      // 另附前 5 秒每秒 2 格（10 格，5x2）方便確認前 5 秒車手絕不擋牌樓
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4Path,
        '-vf', `select='between(n,0,149)*not(mod(n,15))',scale=270:480,tile=5x2:padding=4:color=0x16202c`,
        '-frames:v', '1', path.join(OUT_DIR, 'landmark-demo-t05-first5s.png'),
      ]);
    }
  }
} finally {
  await browser.close({ silent: true });
  fs.rmSync(serveUrl, { recursive: true, force: true });
}

if (Object.keys(timings).length > 0) {
  const timingFile = path.join(WORK_DIR, 'timings.json');
  const prev = fs.existsSync(timingFile) ? JSON.parse(fs.readFileSync(timingFile, 'utf8')) : {};
  fs.writeFileSync(timingFile, JSON.stringify({ ...prev, ...timings }, null, 2));
}
