/**
 * 渲染手繪動畫風雛形（T-20261125-09）四支示範影片：
 * - sunny：12 秒（360 格，含明顯大彎道展示平穩鏡頭與集團取景）
 * - cloudy / rain / windy：各 4 秒（120 格）
 *
 * 使用主機既有的 Google Chrome（chromeMode: 'chrome-for-testing'），不下載其他執行檔。
 * 用法（repo 根目錄）：npx tsx apps/video/scripts/render-toon-prototype.ts [--only=sunny] [--gl=angle]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToonWeather } from '../src/toon/types.js';

const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const COMPOSITION_ID = 'toon-prototype';

interface RenderJob {
  weather: ToonWeather;
  durationInFrames: number;
  filename: string;
}

const ALL_JOBS: readonly RenderJob[] = [
  { weather: 'sunny', durationInFrames: 360, filename: 'toon-sunny-12s.mp4' },
  { weather: 'cloudy', durationInFrames: 120, filename: 'toon-cloudy-4s.mp4' },
  { weather: 'rain', durationInFrames: 120, filename: 'toon-rain-4s.mp4' },
  { weather: 'windy', durationInFrames: 120, filename: 'toon-windy-4s.mp4' },
];

type GlBackend = 'angle' | 'egl' | 'swiftshader' | 'swangle' | 'vulkan' | 'angle-egl';

function parseArgs(argv: string[]): { only: ToonWeather | null; gl: GlBackend; concurrency: number } {
  let only: ToonWeather | null = null;
  let gl: GlBackend = 'angle';
  let concurrency = 2;

  for (const arg of argv) {
    if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length) as ToonWeather;
    } else if (arg.startsWith('--gl=')) {
      gl = arg.slice('--gl='.length) as GlBackend;
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Number(arg.slice('--concurrency='.length)) || 2);
    }
  }
  return { only, gl, concurrency };
}

async function main(): Promise<void> {
  const { only, gl, concurrency } = parseArgs(process.argv.slice(2));
  const jobs = only ? ALL_JOBS.filter((j) => j.weather === only) : ALL_JOBS;
  if (jobs.length === 0) {
    throw new Error(`Unknown weather filter: ${String(only)}`);
  }

  const chromePath = process.env.RECAP_CHROME_PATH || DEFAULT_CHROME_PATH;
  if (!fs.existsSync(chromePath)) {
    throw new Error(`Google Chrome not found at ${chromePath}`);
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const videoRoot = path.resolve(scriptDir, '..');
  const entryPoint = path.join(videoRoot, 'src/index.ts');
  const outDir = path.join(videoRoot, 'out');
  fs.mkdirSync(outDir, { recursive: true });

  const { bundle } = await import('@remotion/bundler');
  const { renderMedia, selectComposition } = await import('@remotion/renderer');

  const tmpBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-toon-bundle-'));
  const tmpPublicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-toon-pub-'));

  try {
    const tBundle0 = Date.now();
    console.log(`[bundle] Bundling ${entryPoint} ...`);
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

    const summary: Array<{ filename: string; weather: ToonWeather; frames: number; seconds: number; sizeMb: string }> = [];

    for (const job of jobs) {
      const outPath = path.join(outDir, job.filename);
      const inputProps = { weather: job.weather, durationInFrames: job.durationInFrames };
      const common = {
        serveUrl: tmpBundleDir,
        browserExecutable: chromePath,
        chromeMode: 'chrome-for-testing' as const,
        chromiumOptions: { gl },
        logLevel: 'warn' as const,
      };

      const t0 = Date.now();
      console.log(`[render] Starting ${job.filename} (weather=${job.weather}, frames=${job.durationInFrames}, gl=${gl}) ...`);
      const composition = await selectComposition({ ...common, id: COMPOSITION_ID, inputProps });

      let lastPct = -1;
      await renderMedia({
        ...common,
        composition,
        inputProps,
        codec: 'h264',
        crf: 18,
        concurrency,
        outputLocation: outPath,
        overwrite: true,
        onProgress: ({ progress }) => {
          const pct = Math.floor(progress * 10) * 10;
          if (pct > lastPct) {
            lastPct = pct;
            console.log(`  [${job.weather}] ${pct}%`);
          }
        },
      });

      const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(1));
      const sizeMb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
      console.log(`[render] Finished ${outPath} in ${elapsedSec}s (${sizeMb} MB)`);
      summary.push({ filename: job.filename, weather: job.weather, frames: job.durationInFrames, seconds: elapsedSec, sizeMb });
    }

    console.log('\n=== Render Summary ===');
    console.log(`Bundle: ${bundleSec}s (gl=${gl}, concurrency=${concurrency})`);
    for (const row of summary) {
      console.log(`- ${row.filename}: ${row.seconds}s (${row.frames} frames, ${row.sizeMb} MB)`);
    }
  } finally {
    fs.rmSync(tmpBundleDir, { recursive: true, force: true });
    fs.rmSync(tmpPublicDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
