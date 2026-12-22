/**
 * README 紀念手繪影片展示圖產生腳本：
 *   npx tsx apps/video/scripts/render-readme-showcase.ts [輸出資料夾]
 *
 * 會渲染兩張原始 PNG（全合成示範資料，不含任何真實車手名、座標、網址或金鑰）：
 * - recap-painted-showcase-16x9.png（1920×1080，供 README 主展示圖壓縮後使用）
 * - recap-painted-showcase-9x16.png（1080×1920，直式備用圖）
 *
 * 若加 --publish，額外將 16:9 主圖壓縮至 ≤1 MB 寫入 docs/tutorial/media/recap-painted-showcase.png
 * （以 ffmpeg palette / png 壓縮或縮小至 1600×900，若仍超過 1 MB 則報錯提醒）。
 */
import { bundle } from '@remotion/bundler';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RECAP_VIDEO_FPS } from '../src/painted/constants.js';
import {
  buildReadmeShowcaseSceneFixture,
  README_SHOWCASE_FOCUS_DIST_M,
} from '../src/painted/fixtures/readmeShowcaseScene.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import type { ShowcaseViewProps } from './showcase-preview.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const DEFAULT_OUT_DIR = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261222-06';
const PUBLISH_PATH = path.join(REPO_ROOT, 'docs/tutorial/media/recap-painted-showcase.png');
const MAX_PUBLISHED_BYTES = 1024 * 1024;

export interface ShowcaseShotSpec {
  id: 'readme-showcase-16x9' | 'readme-showcase-9x16';
  filename: string;
  riderDistM: number;
  anchorDistM: number;
  camOffset: [number, number, number];
  targetOffset: [number, number, number];
  fov: number;
}

export const SHOWCASE_SHOTS: readonly ShowcaseShotSpec[] = [
  {
    id: 'readme-showcase-16x9',
    filename: 'recap-painted-showcase-16x9.png',
    riderDistM: 641,
    anchorDistM: README_SHOWCASE_FOCUS_DIST_M,
    camOffset: [-37, -7.2, 9.6],
    targetOffset: [18, 6.0, 4.6],
    fov: 41,
  },
  {
    id: 'readme-showcase-9x16',
    filename: 'recap-painted-showcase-9x16.png',
    riderDistM: 641,
    anchorDistM: README_SHOWCASE_FOCUS_DIST_M,
    camOffset: [-48, -3.2, 14.2],
    targetOffset: [20, 4.0, 4.4],
    fov: 50,
  },
];

function compressPngForReadme(srcPng: string, destPng: string): void {
  fs.mkdirSync(path.dirname(destPng), { recursive: true });
  const ffmpeg = process.env.FFMPEG_PATH ?? '/opt/homebrew/bin/ffmpeg';
  // 先嘗試 1600×900 高品質無損 PNG（若仍超 1 MB 再用 256 色調色盤精壓 PNG，維持 .png 副檔名）
  const attempts: Array<{ label: string; args: string[] }> = [
    {
      label: '1600x900 lossless PNG',
      args: ['-y', '-i', srcPng, '-vf', 'scale=1600:900:flags=lanczos', '-compression_level', '9', destPng],
    },
    {
      label: '1600x900 palette PNG (256 colors)',
      args: [
        '-y', '-i', srcPng,
        '-vf', 'scale=1600:900:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=single[p];[s1][p]paletteuse=dither=sierra2_4a',
        '-compression_level', '9',
        destPng,
      ],
    },
  ];
  for (const attempt of attempts) {
    execFileSync(ffmpeg, attempt.args, { stdio: 'pipe' });
    const size = fs.statSync(destPng).size;
    console.log(`[publish] ${attempt.label}: ${(size / 1024).toFixed(1)} KB`);
    if (size <= MAX_PUBLISHED_BYTES) return;
  }
  const finalSize = fs.statSync(destPng).size;
  throw new Error(`壓縮後仍超過 1 MB（${(finalSize / 1024).toFixed(1)} KB）：${destPng}`);
}

async function main() {
  const args = process.argv.slice(2);
  const publish = args.includes('--publish');
  const outArg = args.find((a) => !a.startsWith('--'));
  const outDir = outArg ?? DEFAULT_OUT_DIR;
  fs.mkdirSync(outDir, { recursive: true });

  const scene = buildReadmeShowcaseSceneFixture();
  const timeline = buildPaintedTimeline(scene, RECAP_VIDEO_FPS);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-showcase-'));
  try {
    const serveUrl = await bundle({
      entryPoint: path.resolve(import.meta.dirname, 'showcase-preview.tsx'),
      outDir: path.join(tmp, 'bundle'),
      publicDir: null,
      webpackOverride: (c) => ({
        ...c,
        resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
      }),
    });

    const chrome = {
      browserExecutable:
        process.env.RECAP_CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      chromeMode: 'chrome-for-testing' as const,
      chromiumOptions: { gl: 'angle' as const },
    };
    const browser = await openBrowser('chrome', chrome);
    try {
      for (const shot of SHOWCASE_SHOTS) {
        const frame = Math.round((timeline.videoMsAtRouteDist(shot.riderDistM) * RECAP_VIDEO_FPS) / 1000);
        const inputProps: ShowcaseViewProps = {
          scene,
          frame,
          anchorDistM: shot.anchorDistM,
          camOffset: shot.camOffset,
          targetOffset: shot.targetOffset,
          fov: shot.fov,
        };
        const composition = await selectComposition({
          ...chrome,
          serveUrl,
          id: shot.id,
          inputProps,
          puppeteerInstance: browser,
        });
        const output = path.join(outDir, shot.filename);
        await renderStill({
          ...chrome,
          serveUrl,
          composition: { ...composition, props: inputProps },
          inputProps,
          output,
          puppeteerInstance: browser,
          isProduction: false,
        });
        const sizeKb = (fs.statSync(output).size / 1024).toFixed(1);
        console.log(`rendered: ${output} (${sizeKb} KB, frame=${frame})`);

        if (publish && shot.id === 'readme-showcase-16x9') {
          compressPngForReadme(output, PUBLISH_PATH);
          console.log(`published: ${PUBLISH_PATH}`);
        }
      }
    } finally {
      await browser.close({ silent: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
