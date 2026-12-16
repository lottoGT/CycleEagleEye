/**
 * 渲染建築與地標素材庫預覽影片（`asset-gallery-buildings`）：
 * 1. 在 Node 端掃描 `apps/video/public/local-models/`（C 方案本機模型覆蓋），組出 `localModels` 傳給 Remotion；
 * 2. 渲染 1080×1920、30 fps、約 15 秒的預覽 MP4 到 `apps/video/out/asset-gallery-buildings.mp4`；
 * 3. 以系統既有的 ffmpeg 從渲染好的 MP4 抽出全部 13 個素材的代表影格，拼成總覽拼貼圖
 *    `apps/video/out/asset-gallery-buildings-sheet.png`，並另存 4 個地標的獨立抽格 PNG。
 *
 * 使用主機既有的 Google Chrome（同時最多一個 headless Chrome）與 ffmpeg，不下載其他執行檔。
 * 用法（repo 根目錄）：npx tsx apps/video/scripts/render-asset-gallery-buildings.ts [--gl=angle] [--concurrency=1]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASSET_GALLERY_FRAMES_PER_ITEM,
  ASSET_GALLERY_TOTAL_FRAMES,
  COMPOSITION_ASSET_GALLERY_BUILDINGS,
  type AssetGalleryBuildingsProps,
} from '../src/painted/assets/buildings/AssetGalleryBuildings.js';
import { BUILDING_ASSETS } from '../src/painted/assets/buildings/index.js';
import {
  parseLocalModelsManifest,
  type LocalModelsMap,
} from '../src/painted/assets/LocalOverride.js';

const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEFAULT_FFMPEG_PATH = '/opt/homebrew/bin/ffmpeg';
const MP4_NAME = 'asset-gallery-buildings.mp4';
const SHEET_NAME = 'asset-gallery-buildings-sheet.png';

type GlBackend = 'angle' | 'egl' | 'swiftshader' | 'swangle' | 'vulkan' | 'angle-egl';

function parseArgs(argv: string[]): { gl: GlBackend; concurrency: number } {
  let gl: GlBackend = 'angle';
  let concurrency = 1;
  for (const arg of argv) {
    if (arg.startsWith('--gl=')) {
      gl = arg.slice('--gl='.length) as GlBackend;
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Math.min(2, Number(arg.slice('--concurrency='.length)) || 1));
    }
  }
  return { gl, concurrency };
}

/** 在 Node 端讀取 apps/video/public/local-models/，產出可供 Remotion 使用的 localModels 對照表 */
function loadLocalModels(localModelsDir: string, targetPublicDir: string): LocalModelsMap {
  if (!fs.existsSync(localModelsDir)) return {};

  const entries = fs.readdirSync(localModelsDir);
  let rawManifest: unknown = null;
  const manifestPath = path.join(localModelsDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      console.warn(`[local-models] 無法解析 manifest.json，改以檔名比對：${String(err)}`);
    }
  }

  const map = parseLocalModelsManifest(rawManifest, entries);
  const keys = Object.keys(map);
  if (keys.length > 0) {
    const destDir = path.join(targetPublicDir, 'local-models');
    fs.mkdirSync(destDir, { recursive: true });
    for (const relPath of Object.values(map)) {
      const fileName = path.basename(relPath);
      const src = path.join(localModelsDir, fileName);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(destDir, fileName));
      }
    }
  }
  return map;
}

function resolveFfmpeg(): string {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  if (fs.existsSync(DEFAULT_FFMPEG_PATH)) return DEFAULT_FFMPEG_PATH;
  return 'ffmpeg';
}

function generateContactSheetAndLandmarkStills(mp4Path: string, outDir: string): {
  sheetPath: string;
  landmarkPaths: string[];
} {
  const ffmpeg = resolveFfmpeg();
  const sheetPath = path.join(outDir, SHEET_NAME);
  const landmarkPaths: string[] = [];

  // 每個素材取第 2 格（正面偏右 3/4 視角）作為拼貼與地標檢視代表格
  const heroFrames = BUILDING_ASSETS.map((_, idx) => idx * ASSET_GALLERY_FRAMES_PER_ITEM + 2);
  const selectExpr = heroFrames.map((f) => `eq(n\\,${f})`).join('+');

  // 4 欄 × 4 列（13 個素材，寬 4*360=1440、高 4*640=2560），確保每格建築細節清晰可辨
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-i',
      mp4Path,
      '-vf',
      `select='${selectExpr}',scale=360:640,tile=4x4:padding=8:margin=8:color=0xeef3f6`,
      '-frames:v',
      '1',
      '-update',
      '1',
      sheetPath,
    ],
    { stdio: 'pipe' },
  );

  // 另外抽出每個地標的獨立大張 PNG（720×1280）供逐一檢視細節
  BUILDING_ASSETS.forEach((asset, idx) => {
    if (asset.kind !== 'landmark') return;
    const heroFrame = idx * ASSET_GALLERY_FRAMES_PER_ITEM + 2;
    const stillPath = path.join(outDir, `landmark-${asset.id}.png`);
    execFileSync(
      ffmpeg,
      [
        '-y',
        '-i',
        mp4Path,
        '-vf',
        `select='eq(n\\,${heroFrame})',scale=720:1280`,
        '-frames:v',
        '1',
        '-update',
        '1',
        stillPath,
      ],
      { stdio: 'pipe' },
    );
    landmarkPaths.push(stillPath);
  });

  return { sheetPath, landmarkPaths };
}

async function main(): Promise<void> {
  const { gl, concurrency } = parseArgs(process.argv.slice(2));
  const chromePath = process.env.RECAP_CHROME_PATH || DEFAULT_CHROME_PATH;
  if (!fs.existsSync(chromePath)) {
    throw new Error(`Google Chrome not found at ${chromePath}`);
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const videoRoot = path.resolve(scriptDir, '..');
  const entryPoint = path.join(videoRoot, 'src/index.ts');
  const localModelsDir = path.join(videoRoot, 'public/local-models');
  const outDir = path.join(videoRoot, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const mp4OutPath = path.join(outDir, MP4_NAME);

  const tmpBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-buildings-bundle-'));
  const tmpPublicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-buildings-pub-'));

  try {
    const localModels = loadLocalModels(localModelsDir, tmpPublicDir);
    const localCount = Object.keys(localModels).length;
    console.log(
      `[local-models] 掃描 ${localModelsDir}：找到 ${localCount} 個本機覆蓋模型（其餘使用程式產生版本）`,
    );

    const { bundle } = await import('@remotion/bundler');
    const { renderMedia, selectComposition } = await import('@remotion/renderer');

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

    const inputProps: AssetGalleryBuildingsProps = {
      localModels,
      baseSeed: 2026,
    };

    const common = {
      serveUrl: tmpBundleDir,
      browserExecutable: chromePath,
      chromeMode: 'chrome-for-testing' as const,
      chromiumOptions: { gl },
      logLevel: 'warn' as const,
    };

    const tRender0 = Date.now();
    console.log(
      `[render] Starting ${MP4_NAME} (${BUILDING_ASSETS.length} assets, ${ASSET_GALLERY_TOTAL_FRAMES} frames, gl=${gl}, concurrency=${concurrency}) ...`,
    );
    const comp = await selectComposition({
      ...common,
      id: COMPOSITION_ASSET_GALLERY_BUILDINGS,
      inputProps: inputProps as unknown as Record<string, unknown>,
    });

    let lastPct = -1;
    await renderMedia({
      ...common,
      composition: comp,
      inputProps: inputProps as unknown as Record<string, unknown>,
      codec: 'h264',
      crf: 19,
      concurrency,
      outputLocation: mp4OutPath,
      overwrite: true,
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 10) * 10;
        if (pct > lastPct) {
          lastPct = pct;
          console.log(`  [gallery] ${pct}%`);
        }
      },
    });
    const renderSec = ((Date.now() - tRender0) / 1000).toFixed(1);
    const mp4Mb = (fs.statSync(mp4OutPath).size / (1024 * 1024)).toFixed(2);
    console.log(`[render] Finished ${mp4OutPath} in ${renderSec}s (${mp4Mb} MB)`);

    const { sheetPath, landmarkPaths } = generateContactSheetAndLandmarkStills(mp4OutPath, outDir);
    console.log(`[sheet] Contact sheet written to ${sheetPath}`);
    for (const lp of landmarkPaths) {
      console.log(`[still] Landmark frame written to ${lp}`);
    }

    console.log('\n=== Asset Gallery Buildings Summary ===');
    console.log(`Bundle: ${bundleSec}s | Render: ${renderSec}s | Size: ${mp4Mb} MB`);
    console.log(`Video: ${mp4OutPath}`);
    console.log(`Contact Sheet: ${sheetPath}`);
  } finally {
    fs.rmSync(tmpBundleDir, { recursive: true, force: true });
    fs.rmSync(tmpPublicDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
