/**
 * 渲染團騎紀念片手繪風公版（`recap-painted`）與個人照片版（`recap-personal`）：
 * 1. 使用陽明山 RecapScene fixture 渲染公版 `apps/video/out/recap-painted.mp4`；
 * 2. 除非指定 `--base-only`，否則再拿公版 MP4 加上 3 張測試照片渲染個人版 `apps/video/out/recap-personal.mp4`（不重算 3D）；
 * 3. 印出分鏡時間表、地名／山名時刻與渲染耗時。
 *
 * 使用主機既有的 Google Chrome（chromeMode: 'chrome-for-testing'），不下載其他執行檔。
 * 注意：多位實作者平行渲染時 `--concurrency` 請維持 ≤ 2。
 * 用法（repo 根目錄）：npx tsx apps/video/scripts/render-painted.ts [--gl=angle] [--concurrency=2] [--base-only] [--skip-base] [--showcase] [--speed=1|3|5|8] [--port=3971] [--out-dir=...]
 */
import { buildReadmeShowcaseSceneFixture } from '../src/painted/fixtures/readmeShowcaseScene.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMPOSITION_RECAP_PAINTED,
  COMPOSITION_RECAP_PERSONAL,
  RECAP_VIDEO_FPS,
} from '../src/painted/constants.js';
import {
  YANGMINGSHAN_SCENE_FIXTURE,
  YANGMINGSHAN_TEST_PHOTOS,
} from '../src/painted/fixtures/yangmingshanScene.js';
import {
  buildPaintedTimeline,
  buildPersonalPhotoPlan,
  toTimelineSummary,
} from '../src/painted/timeline.js';
import type { RecapPaintedProps, RecapPersonalProps } from '../src/painted/types.js';

const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE_MP4_NAME = 'recap-painted.mp4';
const PERSONAL_MP4_NAME = 'recap-personal.mp4';

type GlBackend = 'angle' | 'egl' | 'swiftshader' | 'swangle' | 'vulkan' | 'angle-egl';

function parseArgs(argv: string[]): {
  gl: GlBackend;
  concurrency: number;
  skipBase: boolean;
  baseOnly: boolean;
} {
  let gl: GlBackend = 'angle';
  let concurrency = 2;
  let skipBase = false;
  let baseOnly = false;

  for (const arg of argv) {
    if (arg.startsWith('--gl=')) {
      gl = arg.slice('--gl='.length) as GlBackend;
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Math.min(2, Number(arg.slice('--concurrency='.length)) || 2));
    } else if (arg === '--skip-base') {
      skipBase = true;
    } else if (arg === '--base-only') {
      baseOnly = true;
    }
  }
  return { gl, concurrency, skipBase, baseOnly };
}

async function main(): Promise<void> {
  const { gl, concurrency, skipBase, baseOnly } = parseArgs(process.argv.slice(2));

  const showcase = process.argv.includes('--showcase');
  const port = Number(process.argv.find(a => a.startsWith('--port='))?.slice(7) ?? 3971);
  if (!Number.isInteger(port) || port < 3950 || port > 3999) throw new Error('Expected --port=3950..3999');
  const output = process.argv.find(a => a.startsWith('--out-dir='))?.slice(10);
  const chromePath = process.env.RECAP_CHROME_PATH || DEFAULT_CHROME_PATH;
  if (!fs.existsSync(chromePath)) {
    throw new Error(`Google Chrome not found at ${chromePath}`);
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const videoRoot = path.resolve(scriptDir, '..');
  const entryPoint = path.join(videoRoot, 'src/index.ts');
  const outDir = output ? path.resolve(output) : path.join(videoRoot, 'out');
  fs.mkdirSync(outDir, { recursive: true });

  const speed = Number(process.argv.find(a => a.startsWith('--speed='))?.slice(8) ?? 0);
  if (![0, 1, 3, 5, 8].includes(speed)) throw new Error('Expected --speed=1|3|5|8');
  const baseName = speed ? `closeup-${speed}x.mp4` : showcase ? 'recap-showcase.mp4' : BASE_MP4_NAME;
  const baseOutPath = path.join(outDir, baseName);
  const personalOutPath = path.join(outDir, PERSONAL_MP4_NAME);

  const scene = showcase ? buildReadmeShowcaseSceneFixture() : YANGMINGSHAN_SCENE_FIXTURE;
  const timeline = buildPaintedTimeline(scene, RECAP_VIDEO_FPS);
  const start = timeline.segments.find(s => s.kind === 'ride')!.startFrame;
  const frames = speed ? RECAP_VIDEO_FPS * 8 : timeline.totalFrames;
  const timelineSummary = toTimelineSummary(timeline);

  console.log('=== Painted Timeline ===');
  for (const seg of timeline.segments) {
    console.log(
      `  ${seg.kind.padEnd(16)} ${(seg.startMs / 1000).toFixed(2)}s -> ${(seg.endMs / 1000).toFixed(2)}s (frames ${seg.startFrame}..${seg.endFrame - 1})`,
    );
  }
  console.log('=== Place & Peak Titles ===');
  for (const pt of timeline.placeTitles) {
    console.log(
      `  ${pt.name} (${pt.kind}, prio=${pt.priority}, dist=${pt.distM.toFixed(0)}m): ${(pt.startMs / 1000).toFixed(2)}s..${(pt.endMs / 1000).toFixed(2)}s (frames ${pt.startFrame}..${pt.endFrame})`,
    );
  }

  const { bundle } = await import('@remotion/bundler');
  const { renderMedia, selectComposition } = await import('@remotion/renderer');

  const tmpBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-painted-bundle-'));
  const tmpPublicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-painted-pub-'));

  try {
    const tBundle0 = Date.now();
    console.log(`\n[bundle] Bundling ${entryPoint} ...`);
    await bundle({
      entryPoint,
      outDir: tmpBundleDir,
      publicDir: tmpPublicDir,
      webpackOverride: (c) => ({
        ...c,
        resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
      }),
    });
    const bundleSec = ((Date.now() - tBundle0) / 1000).toFixed(1);
    console.log(`[bundle] Done in ${bundleSec}s`);

    const common = {
      serveUrl: tmpBundleDir,
      port,
      browserExecutable: chromePath,
      chromeMode: 'chrome-for-testing' as const,
      chromiumOptions: { gl },
      logLevel: 'warn' as const,
    };

    // 1. 渲染公版影片（recap-painted）
    let baseElapsedSec = 0;
    if (skipBase && fs.existsSync(baseOutPath)) {
      console.log(`[render] Reusing existing base video: ${baseOutPath}`);
    } else {
      const paintedProps: RecapPaintedProps = { scene, closeupSpeed: speed || undefined };
      const tBase0 = Date.now();
      console.log(
        `[render] Starting ${baseName} (${frames} frames, ${(frames / RECAP_VIDEO_FPS).toFixed(1)}s, gl=${gl}, concurrency=${concurrency}) ...`,
      );
      const baseComp = await selectComposition({
        ...common,
        id: COMPOSITION_RECAP_PAINTED,
        inputProps: paintedProps as unknown as Record<string, unknown>,
      });
      let lastPct = -1;
      await renderMedia({
        ...common,
        composition: baseComp,
        frameRange: [speed ? start : 0, (speed ? start : 0) + frames - 1],
        inputProps: paintedProps as unknown as Record<string, unknown>,
        codec: 'h264',
        crf: 19,
        concurrency,
        outputLocation: baseOutPath,
        overwrite: true,
        onProgress: ({ progress }) => {
          const pct = Math.floor(progress * 10) * 10;
          if (pct > lastPct) {
            lastPct = pct;
            console.log(`  [painted] ${pct}%`);
          }
        },
      });
      baseElapsedSec = Number(((Date.now() - tBase0) / 1000).toFixed(1));
      const baseMb = (fs.statSync(baseOutPath).size / (1024 * 1024)).toFixed(2);
      console.log(`[render] Finished ${baseOutPath} in ${baseElapsedSec}s (${baseMb} MB)`);
    }

    if (speed || baseOnly || showcase) {
      console.log('\n=== Painted Render Summary (base only) ===');
      console.log(`Bundle: ${bundleSec}s (gl=${gl}, concurrency=${concurrency})`);
      console.log(`- ${baseName}: ${baseElapsedSec}s (${frames} frames)`);
      return;
    }

    // 2. 個人版（不重算 3D）
    const bundlePublicDir = path.join(tmpBundleDir, 'public');
    fs.mkdirSync(bundlePublicDir, { recursive: true });
    fs.copyFileSync(baseOutPath, path.join(bundlePublicDir, BASE_MP4_NAME));

    const photoPlan = buildPersonalPhotoPlan(timelineSummary, YANGMINGSHAN_TEST_PHOTOS);
    const personalProps: RecapPersonalProps = {
      baseVideoSrc: BASE_MP4_NAME,
      photos: [...YANGMINGSHAN_TEST_PHOTOS],
      timeline: timelineSummary,
    };

    const tPers0 = Date.now();
    console.log(
      `[render] Starting ${PERSONAL_MP4_NAME} (${photoPlan.outputTotalFrames} frames, ${(photoPlan.outputDurationMs / 1000).toFixed(1)}s, 2D freeze composite only, concurrency=${concurrency}) ...`,
    );
    const personalComp = await selectComposition({
      ...common,
      id: COMPOSITION_RECAP_PERSONAL,
      inputProps: personalProps as unknown as Record<string, unknown>,
    });

    let lastPersonalPct = -1;
    await renderMedia({
      ...common,
      composition: personalComp,
      inputProps: personalProps as unknown as Record<string, unknown>,
      codec: 'h264',
      crf: 19,
      concurrency,
      outputLocation: personalOutPath,
      overwrite: true,
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 10) * 10;
        if (pct > lastPersonalPct) {
          lastPersonalPct = pct;
          console.log(`  [personal] ${pct}%`);
        }
      },
    });
    const personalElapsedSec = Number(((Date.now() - tPers0) / 1000).toFixed(1));
    const personalMb = (fs.statSync(personalOutPath).size / (1024 * 1024)).toFixed(2);
    console.log(`[render] Finished ${personalOutPath} in ${personalElapsedSec}s (${personalMb} MB)`);

    console.log('\n=== Painted Render Summary ===');
    console.log(`Bundle: ${bundleSec}s (gl=${gl}, concurrency=${concurrency})`);
    console.log(`- ${baseName}: ${baseElapsedSec}s (${frames} frames)`);
    console.log(`- ${PERSONAL_MP4_NAME}: ${personalElapsedSec}s (${photoPlan.outputTotalFrames} frames, ${personalMb} MB)`);
  } finally {
    fs.rmSync(tmpBundleDir, { recursive: true, force: true });
    fs.rmSync(tmpPublicDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
