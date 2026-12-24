/**
 * T-20261224-04 第四至六輪驗收：加 --v6 使用第六輪檔名，--stills 只出靜態圖，--probe 只輸出低解析度短片。
 *   --landmark-v4   輸出 landmark-demo-v4.mp4（廣角完整武嶺碑＋高山箭竹無大樹公寓＋HUD 同步）與 9 格抽幀
 *   --city-v4       輸出 recap-city-full-v4.mp4（違規嚴格在 OSM 機動車道、>=220/130px、38px 字泡、>=60px 動物）與每 1 秒抽幀
 *   --climb-v4      輸出 recap-climb-full-v4.mp4（無電線擋空、無山坡市區道具、全程黃線、違規與動物清楚入鏡）與每 1 秒抽幀
 *   --inshot        依 v4-inshot-frames.json 直接從實際 v4 完整影片抽取 violations-in-shot.png 與 animals-in-shot-v4.png
 * 嚴格使用 port 3974（3950–3999）、concurrency 2，保留所有舊版檔案。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { COMPOSITION_RECAP_PAINTED } from '../src/painted/constants.js';
import {
  SAMPLE_HUD_SETTLE_FRAMES,
  SAMPLE_TOTAL_FRAMES,
} from '../src/painted/sampleReel.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';

const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Specify an absolute output directory');
}

// --v5 重用 v4 的場景與抽幀流程，--probe 只輸出指定段落的低解析度驗收片。
const v6 = process.argv.includes('--v6');
const v5 = v6 || process.argv.includes('--v5');
const stills = process.argv.includes('--stills');
const probe = stills || process.argv.includes('--probe');
const version = v6 ? 'v6' : v5 ? 'v5' : 'v4';
const runAll =
  !process.argv.includes('--landmark-v4') &&
  !process.argv.includes('--city-v4') &&
  !process.argv.includes('--climb-v4') &&
  !process.argv.includes('--inshot');
const runLandmark = runAll || process.argv.includes('--landmark-v4');
const runCity = runAll || process.argv.includes('--city-v4');
const runClimb = runAll || process.argv.includes('--climb-v4');
const runInshot = (!v5 && runAll) || process.argv.includes('--inshot');

const workDir = path.join(outDir, 'work', version);
fs.mkdirSync(workDir, { recursive: true });

function loadScenePair(subDir: string) {
  const dir = path.join(outDir, subDir);
  return {
    scene: RecapScene.parse(JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8'))),
    map: RecapMapLayer.parse(JSON.parse(fs.readFileSync(path.join(dir, 'map.json'), 'utf8'))),
  };
}

const needBrowser = runLandmark || runCity || runClimb;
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
    chromeMode: 'chrome-for-testing',
    chromiumOptions: { gl: 'angle' },
  });

  try {
    if (runLandmark) {
      const { scene, map } = loadScenePair('work-landmark');
      const adapted = adaptMap3dScene(scene, null, false);
      const timeline = buildPaintedTimeline(scene, 30, adapted);
      const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
      const startFrame = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
      const endFrame = startFrame + SAMPLE_TOTAL_FRAMES - 1;
      const sampleProps = { scene, map, sampleReel: v5 ? { startDistM: 2120, closeupSpeed: 1.3 } : { startDistM: 2065, closeupSpeed: 2.8 } };
      const common = {
        serveUrl,
        port: 3974,
        puppeteerInstance: browser,
        inputProps: sampleProps,
        logLevel: 'warn' as const,
      };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      const mp4 = path.join(probe ? workDir : outDir, `landmark-demo-${version}.mp4`);
      if (probe) await renderStill({...common,composition:comp,frame:startFrame+210,scale:0.5,output:path.join(workDir,'pass.png')});
      const t0 = performance.now();
      if (!stills) await renderMedia({
        ...common,
        composition: comp,
        outputLocation: mp4,
        frameRange: probe ? [startFrame+150, startFrame+269] : [startFrame, endFrame],
        scale: probe ? 1/3 : 1,
        codec: 'h264',
        crf: 19,
        concurrency: 2,
        overwrite: true,
      });
      const elapsed = performance.now() - t0;
      if (!probe) {
        timings['landmarkDemo'+version.toUpperCase()] = {
          frames: SAMPLE_TOTAL_FRAMES,
          totalMs: Math.round(elapsed),
          msPerFrame: Number((elapsed / SAMPLE_TOTAL_FRAMES).toFixed(2)),
        };
        console.log(timings);
        execFileSync('ffmpeg', [
          '-v', 'error', '-y', '-i', mp4,
          '-vf', `select='not(mod(n,40))',scale=360:640,tile=3x3:padding=6:color=0x16202c`,
          '-frames:v', '1', path.join(outDir, `landmark-demo-${version}-grid.png`),
        ]);
      }
    }

    const renderFullV4 = async (label: string, subDir: string, outMp4: string, outGrid: string) => {
      const { scene, map } = loadScenePair(subDir);
      const common = {
        serveUrl,
        port: 3974,
        puppeteerInstance: browser,
        inputProps: { scene, map },
        logLevel: 'warn' as const,
      };
      const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      const mp4 = path.join(probe ? workDir : outDir, outMp4.replace('v4', version));
      if (probe) {
        const frames = label.startsWith('city') ? [225,350,365,378,390,406,501] : [105,125,227,247,309,315,365,420,507];
        for (const frame of frames) await renderStill({...common,composition:comp,frame,scale:0.5,
          output:path.join(workDir, label.slice(0,3)+frame+'.png')});
      }
      if (stills) return;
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
        ...(probe ? { scale: 1/3, frameRange: (label.startsWith('city') ? [334,421] : [206,385]) as [number,number] } : {}),
        onProgress: ({ renderedFrames }) => {
          const b = Math.floor(renderedFrames / 120);
          if (b > last) {
            last = b;
            console.log(label, renderedFrames, '/', comp.durationInFrames, Math.round(performance.now() - t0), 'ms');
          }
        },
      });
      const elapsed = performance.now() - t0;
      if (probe) return;
      label = label.replace('V4',version.toUpperCase());
      timings[label] = {
        frames: comp.durationInFrames,
        totalMs: Math.round(elapsed),
        msPerFrame: Number((elapsed / comp.durationInFrames).toFixed(2)),
      };
      console.log(label, timings[label]);

      const samples = Math.ceil(comp.durationInFrames / 30);
      const cols = 8;
      const rows = Math.ceil(samples / cols);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4,
        '-vf', `select='not(mod(n,30))',scale=216:384,tile=${cols}x${rows}:padding=4:color=0x16202c`,
        '-frames:v', '1', path.join(outDir, outGrid.replace('v4',version)),
      ]);
    };

    if (runCity) {
      await renderFullV4('cityFullV4', 'work-city-v3', 'recap-city-full-v4.mp4', 'recap-city-v4-grid-1s.png');
    }
    if (runClimb) {
      await renderFullV4('climbFullV4', 'work-climb-v3', 'recap-climb-full-v4.mp4', 'recap-climb-v4-grid-1s.png');
    }
  } finally {
    await browser.close({ silent: true });
    fs.rmSync(serveUrl, { recursive: true, force: true });
  }
}

if (runInshot) {
  const jsonPath = path.join(outDir, `${version}-inshot-frames.json`);
  const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
    city: {
      shotSummaries: Array<{ video: string; bestFrame: number; scenario: string; bestWidthPx: number; passSec: number }>;
      animalSummaries: Array<{ video: string; bestFrame: number; animalId: string; bestHeightPx: number; pass60Sec: number }>;
    };
    climb: {
      shotSummaries: Array<{ video: string; bestFrame: number; scenario: string; bestWidthPx: number; passSec: number }>;
      animalSummaries: Array<{ video: string; bestFrame: number; animalId: string; bestHeightPx: number; pass60Sec: number }>;
    };
  };

  // 1. 從實際完整 v4 影片抽取 6 張違規特寫實拍畫面 -> violations-in-shot.png（3×2）
  const violDir = path.join(workDir, 'violations-inshot');
  fs.mkdirSync(violDir, { recursive: true });
  const violShots = [...report.city.shotSummaries, ...report.climb.shotSummaries];
  for (let i = 0; i < violShots.length; i++) {
    const s = violShots[i]!;
    const mp4 = path.join(outDir, `${s.video}.mp4`);
    const outPng = path.join(violDir, `v_${String(i).padStart(2, '0')}.png`);
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-i', mp4,
      '-vf', `select='eq(n,${s.bestFrame})',scale=540:960`,
      '-frames:v', '1', outPng,
    ]);
  }
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-framerate', '1',
    '-i', path.join(violDir, 'v_%02d.png'),
    '-vf', `tile=3x2:padding=8:color=0x16202c`,
    '-frames:v', '1', path.join(outDir, v5 ? `violations-in-shot-${version}.png` : 'violations-in-shot.png'),
  ]);
  console.log('Violations',version,violShots.length);

  // 2. 從完整影片抽取動物入鏡畫面，每支最多三張。
  const animDir = path.join(workDir, 'animals-inshot-' + version);
  fs.mkdirSync(animDir, { recursive: true });
  const animShots = [...report.city.animalSummaries.slice(0, 3), ...report.climb.animalSummaries.slice(0, 3)];
  for (let i = 0; i < animShots.length; i++) {
    const a = animShots[i]!;
    const mp4 = path.join(outDir, `${a.video}.mp4`);
    const outPng = path.join(animDir, `a_${String(i).padStart(2, '0')}.png`);
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-i', mp4,
      '-vf', `select='eq(n,${a.bestFrame})',scale=540:960`,
      '-frames:v', '1', outPng,
    ]);
  }
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-framerate', '1',
    '-i', path.join(animDir, 'a_%02d.png'),
    '-vf', `tile=${Math.ceil(animShots.length / 2)}x2:padding=8:color=0x16202c`,
    '-frames:v', '1', path.join(outDir, `animals-in-shot-${version}.png`),
  ]);
  console.log('Animals',version,animShots.length);
}

const timingFile = path.join(outDir, 'work', 'timings.json');
const prev = fs.existsSync(timingFile) ? JSON.parse(fs.readFileSync(timingFile, 'utf8')) : {};
fs.writeFileSync(timingFile, JSON.stringify({ ...prev, ...timings }, null, 2));
