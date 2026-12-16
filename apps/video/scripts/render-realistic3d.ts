/**
 * 渲染寫實黃昏風 10 秒雛形影片（`realistic3d-prototype`）與無素材退回版：
 * 1. 完整版（使用 Poly Haven CC0 本機素材）：`apps/video/out/realistic3d-prototype.mp4`
 * 2. 退回版（不掛載本機素材、`useLocalAssets: false`）：`apps/video/out/realistic3d-fallback.mp4`
 *
 * 規則遵守：
 * - 使用主機既有 Google Chrome（chromeMode: 'chrome-for-testing'），不下載其他執行檔；
 * - Remotion concurrency 嚴格上限 2（避免與同機其他實作者互搶 GPU）；
 * - 印出每格平均渲染耗時與 2 分鐘（3600 格）公版時間估算；
 * - 收工自動清理所有暫存 bundle 目錄。
 *
 * 用法（repo 根目錄）：
 *   npx tsx apps/video/scripts/render-realistic3d.ts [--gl=angle] [--concurrency=2] [--only=full|fallback|both]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../src/painted/fixtures/yangmingshanScene.js';
import {
  COMPOSITION_REALISTIC3D_PROTOTYPE,
  REALISTIC_TOTAL_FRAMES,
  RECAP_VIDEO_FPS,
} from '../src/realistic3d/constants.js';
import type { Realistic3DPrototypeProps } from '../src/realistic3d/Realistic3DPrototype.js';

const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FULL_MP4_NAME = 'realistic3d-prototype.mp4';
const FALLBACK_MP4_NAME = 'realistic3d-fallback.mp4';

type GlBackend = 'angle' | 'egl' | 'swiftshader' | 'swangle' | 'vulkan' | 'angle-egl';
type RenderMode = 'full' | 'fallback' | 'both';

function parseArgs(argv: string[]): {
  gl: GlBackend;
  concurrency: number;
  only: RenderMode;
} {
  let gl: GlBackend = 'angle';
  let concurrency = 2;
  let only: RenderMode = 'both';

  for (const arg of argv) {
    if (arg.startsWith('--gl=')) {
      gl = arg.slice('--gl='.length) as GlBackend;
    } else if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      // 嚴格限制 concurrency <= 2
      concurrency = Math.max(1, Math.min(2, Number.isFinite(n) ? n : 2));
    } else if (arg.startsWith('--only=')) {
      const m = arg.slice('--only='.length) as RenderMode;
      if (m === 'full' || m === 'fallback' || m === 'both') only = m;
    }
  }
  return { gl, concurrency, only };
}

async function renderOne(opts: {
  label: string;
  serveUrl: string;
  chromePath: string;
  gl: GlBackend;
  concurrency: number;
  outPath: string;
  inputProps: Realistic3DPrototypeProps;
}): Promise<{ elapsedSec: number; msPerFrame: number; sizeMb: number }> {
  const { renderMedia, selectComposition } = await import('@remotion/renderer');
  const common = {
    serveUrl: opts.serveUrl,
    browserExecutable: opts.chromePath,
    chromeMode: 'chrome-for-testing' as const,
    chromiumOptions: { gl: opts.gl },
    logLevel: 'warn' as const,
  };

  console.log(
    `\n[render:${opts.label}] Starting ${path.basename(opts.outPath)} (${REALISTIC_TOTAL_FRAMES} frames, ${REALISTIC_TOTAL_FRAMES / RECAP_VIDEO_FPS}s, gl=${opts.gl}, concurrency=${opts.concurrency}, useLocalAssets=${opts.inputProps.useLocalAssets}) ...`,
  );

  const t0 = Date.now();
  const comp = await selectComposition({
    ...common,
    id: COMPOSITION_REALISTIC3D_PROTOTYPE,
    inputProps: opts.inputProps as unknown as Record<string, unknown>,
  });

  let lastPct = -1;
  await renderMedia({
    ...common,
    composition: comp,
    inputProps: opts.inputProps as unknown as Record<string, unknown>,
    codec: 'h264',
    crf: 18,
    concurrency: opts.concurrency,
    outputLocation: opts.outPath,
    overwrite: true,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 10) * 10;
      if (pct > lastPct) {
        lastPct = pct;
        console.log(`  [${opts.label}] ${pct}%`);
      }
    },
  });

  const elapsedMs = Date.now() - t0;
  const elapsedSec = Number((elapsedMs / 1000).toFixed(2));
  const msPerFrame = Number((elapsedMs / REALISTIC_TOTAL_FRAMES).toFixed(1));
  const sizeMb = Number((fs.statSync(opts.outPath).size / (1024 * 1024)).toFixed(2));
  const est2MinMin = ((msPerFrame * (120 * RECAP_VIDEO_FPS)) / 60_000).toFixed(1);

  console.log(
    `[render:${opts.label}] Done -> ${opts.outPath} (${sizeMb} MB) in ${elapsedSec}s (${msPerFrame} ms/frame; est. 2-min 3600f = ~${est2MinMin} min)`,
  );
  return { elapsedSec, msPerFrame, sizeMb };
}

async function main(): Promise<void> {
  const { gl, concurrency, only } = parseArgs(process.argv.slice(2));
  const chromePath = process.env.RECAP_CHROME_PATH || DEFAULT_CHROME_PATH;
  if (!fs.existsSync(chromePath)) {
    throw new Error(`Google Chrome not found at ${chromePath}`);
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const videoRoot = path.resolve(scriptDir, '..');
  const entryPoint = path.join(videoRoot, 'src/index.ts');
  const localPublicDir = path.join(videoRoot, 'public');
  const outDir = path.join(videoRoot, 'out');
  fs.mkdirSync(outDir, { recursive: true });

  const { bundle } = await import('@remotion/bundler');
  const webpackOverride = (c: Record<string, unknown>) => ({
    ...c,
    resolve: {
      ...(c.resolve as Record<string, unknown> | undefined),
      extensionAlias: { '.js': ['.tsx', '.ts', '.js'] },
    },
  });

  const tmpDirs: string[] = [];

  try {
    if (only === 'full' || only === 'both') {
      const fullBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-realistic3d-full-'));
      tmpDirs.push(fullBundleDir);
      const tB0 = Date.now();
      console.log(`[bundle:full] Bundling with publicDir=${localPublicDir} ...`);
      await bundle({
        entryPoint,
        outDir: fullBundleDir,
        publicDir: fs.existsSync(localPublicDir) ? localPublicDir : undefined,
        webpackOverride,
      });
      console.log(`[bundle:full] Done in ${((Date.now() - tB0) / 1000).toFixed(1)}s`);

      await renderOne({
        label: 'full',
        serveUrl: fullBundleDir,
        chromePath,
        gl,
        concurrency,
        outPath: path.join(outDir, FULL_MP4_NAME),
        inputProps: {
          scene: YANGMINGSHAN_SCENE_FIXTURE,
          useLocalAssets: true,
        },
      });
    }

    if (only === 'fallback' || only === 'both') {
      const emptyPublicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-realistic3d-emptypub-'));
      const fbBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-realistic3d-fallback-'));
      tmpDirs.push(emptyPublicDir, fbBundleDir);

      const tB0 = Date.now();
      console.log(`\n[bundle:fallback] Bundling with empty publicDir (no local Poly Haven files) ...`);
      await bundle({
        entryPoint,
        outDir: fbBundleDir,
        publicDir: emptyPublicDir,
        webpackOverride,
      });
      console.log(`[bundle:fallback] Done in ${((Date.now() - tB0) / 1000).toFixed(1)}s`);

      await renderOne({
        label: 'fallback',
        serveUrl: fbBundleDir,
        chromePath,
        gl,
        concurrency,
        outPath: path.join(outDir, FALLBACK_MP4_NAME),
        inputProps: {
          scene: YANGMINGSHAN_SCENE_FIXTURE,
          useLocalAssets: false,
        },
      });
    }
  } finally {
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('[render:realistic3d] Failed:', err);
  process.exit(1);
});
