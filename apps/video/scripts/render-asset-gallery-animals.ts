/**
 * 渲染小動物素材庫預覽影片（`asset-gallery-animals`）與拼貼圖 PNG：
 * 1. 使用主機既有 Google Chrome（`concurrency: 1`，同時最多開一個 headless Chrome）
 *    輸出 `apps/video/out/asset-gallery-animals.mp4`（1080×1920、30 fps、21 秒）；
 * 2. 以 `ffmpeg` 為每種動物抽出閒置與反應各 1 格到 `apps/video/out/frames/`；
 * 3. 合成一張 7×2 拼貼圖 `apps/video/out/asset-gallery-animals-collage.png`（上排閒置、下排反應）；
 * 4. 以 `ffprobe` 驗證輸出規格並印出渲染耗時。
 *
 * 用法（repo 根目錄）：npx tsx apps/video/scripts/render-asset-gallery-animals.ts [--gl=angle]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANIMAL_GALLERY_SLOTS,
  ANIMAL_GALLERY_TOTAL_FRAMES,
  COMPOSITION_ASSET_GALLERY_ANIMALS,
} from '../src/painted/assets/animals/AnimalGalleryPreview.js';

const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUTPUT_MP4_NAME = 'asset-gallery-animals.mp4';
const OUTPUT_COLLAGE_NAME = 'asset-gallery-animals-collage.png';

type GlBackend = 'angle' | 'egl' | 'swiftshader' | 'swangle' | 'vulkan' | 'angle-egl';

function parseArgs(argv: string[]): { gl: GlBackend } {
  let gl: GlBackend = 'angle';
  for (const arg of argv) {
    if (arg.startsWith('--gl=')) {
      gl = arg.slice('--gl='.length) as GlBackend;
    }
  }
  return { gl };
}

function extractFramePng(mp4Path: string, frameIndex: number, outPngPath: string): void {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `select=eq(n\\,${frameIndex})`,
      '-vframes',
      '1',
      outPngPath,
    ],
    { stdio: 'inherit' },
  );
}

function buildCollagePng(
  idlePaths: readonly string[],
  reactPaths: readonly string[],
  outCollagePath: string,
): void {
  const inputs: string[] = [];
  const ordered = [...idlePaths, ...reactPaths];
  for (const p of ordered) {
    inputs.push('-i', p);
  }
  const n = idlePaths.length;
  const scaleFilters = ordered
    .map((_, idx) => `[${idx}:v]scale=360:640[v${idx}]`)
    .join(';');
  const stackInputs = ordered.map((_, idx) => `[v${idx}]`).join('');
  const filterComplex = `${scaleFilters};${stackInputs}xstack=inputs=${ordered.length}:layout=${ordered
    .map((_, idx) => {
      const col = idx % n;
      const row = Math.floor(idx / n);
      return `${col * 360}_${row * 640}`;
    })
    .join('|')}[out]`;

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      ...inputs,
      '-filter_complex',
      filterComplex,
      '-map',
      '[out]',
      outCollagePath,
    ],
    { stdio: 'inherit' },
  );
}

async function main(): Promise<void> {
  const { gl } = parseArgs(process.argv.slice(2));
  const chromePath = process.env.RECAP_CHROME_PATH || DEFAULT_CHROME_PATH;
  if (!fs.existsSync(chromePath)) {
    throw new Error(`Google Chrome not found at ${chromePath}`);
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const videoRoot = path.resolve(scriptDir, '..');
  const entryPoint = path.join(videoRoot, 'src/index.ts');
  const outDir = path.join(videoRoot, 'out');
  const framesDir = path.join(outDir, 'frames');
  fs.mkdirSync(framesDir, { recursive: true });

  const mp4Path = path.join(outDir, OUTPUT_MP4_NAME);
  const collagePath = path.join(outDir, OUTPUT_COLLAGE_NAME);

  const { bundle } = await import('@remotion/bundler');
  const { renderMedia, selectComposition } = await import('@remotion/renderer');

  const tmpBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-animals-bundle-'));
  const tmpPublicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-animals-pub-'));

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

    const common = {
      serveUrl: tmpBundleDir,
      browserExecutable: chromePath,
      chromeMode: 'chrome-for-testing' as const,
      chromiumOptions: { gl },
      logLevel: 'warn' as const,
    };

    const tRender0 = Date.now();
    console.log(
      `[render] Starting ${OUTPUT_MP4_NAME} (${ANIMAL_GALLERY_TOTAL_FRAMES} frames, gl=${gl}, concurrency=1) ...`,
    );
    const comp = await selectComposition({
      ...common,
      id: COMPOSITION_ASSET_GALLERY_ANIMALS,
    });

    let lastPct = -1;
    await renderMedia({
      ...common,
      composition: comp,
      codec: 'h264',
      crf: 19,
      concurrency: 1,
      outputLocation: mp4Path,
      overwrite: true,
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 10) * 10;
        if (pct > lastPct) {
          lastPct = pct;
          console.log(`  [animals] ${pct}%`);
        }
      },
    });
    const renderSec = ((Date.now() - tRender0) / 1000).toFixed(1);
    const mp4Mb = (fs.statSync(mp4Path).size / (1024 * 1024)).toFixed(2);
    console.log(`[render] Finished ${mp4Path} in ${renderSec}s (${mp4Mb} MB)`);

    // 抽出每種動物閒置與反應各 1 格並合成拼貼圖 PNG
    const idlePaths: string[] = [];
    const reactPaths: string[] = [];
    console.log('\n[frames] Extracting idle & react keyframes ...');
    ANIMAL_GALLERY_SLOTS.forEach((slot, idx) => {
      const prefix = String(idx + 1).padStart(2, '0');
      const idleGlobal = slot.startFrame + slot.idleSampleLocalFrame;
      const reactGlobal = slot.startFrame + slot.reactSampleLocalFrame;
      const idleOut = path.join(framesDir, `${prefix}-${slot.id}-idle.png`);
      const reactOut = path.join(framesDir, `${prefix}-${slot.id}-react.png`);
      extractFramePng(mp4Path, idleGlobal, idleOut);
      extractFramePng(mp4Path, reactGlobal, reactOut);
      idlePaths.push(idleOut);
      reactPaths.push(reactOut);
      console.log(`  - ${slot.nameZh} (${slot.id}): idle=#${idleGlobal}, react=#${reactGlobal}`);
    });

    buildCollagePng(idlePaths, reactPaths, collagePath);
    const collageKb = (fs.statSync(collagePath).size / 1024).toFixed(0);
    console.log(`[collage] Generated ${collagePath} (${collageKb} KB)`);

    // ffprobe 規格驗證
    const probeOut = execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height,r_frame_rate,nb_frames:format=duration,size',
        '-of',
        'default=noprint_wrappers=1',
        mp4Path,
      ],
      { encoding: 'utf8' },
    );
    console.log('\n=== ffprobe ===');
    console.log(probeOut.trim());
    console.log('\n=== Render Summary ===');
    console.log(`Bundle: ${bundleSec}s | Render: ${renderSec}s | MP4: ${mp4Path} | Collage: ${collagePath}`);
  } finally {
    fs.rmSync(tmpBundleDir, { recursive: true, force: true });
    fs.rmSync(tmpPublicDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
