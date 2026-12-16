/**
 * 教學影片腳本共用：素材路徑、輸出位置、打包 Remotion bundle。
 * 素材都放 `apps/video/public/local-assets/tutorial/`（gitignore，不進 git）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIDEO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(VIDEO_ROOT, '../..');
export const TUTORIAL_PUBLIC_PREFIX = 'local-assets/tutorial';
export const TUTORIAL_ASSET_DIR = path.join(VIDEO_ROOT, 'public', TUTORIAL_PUBLIC_PREFIX);
export const STORYBOARD_REFS_DIR = path.join(REPO_ROOT, 'docs/tutorial/storyboard/refs');

/** 成品輸出：外接 SSD 有掛載就放那裡，否則放暫存目錄 */
export const SSD_OUTPUT_DIR = '/Volumes/AI-SSD/God-eye-rider/教學影片';

export function resolveOutputDir(): { dir: string; onSsd: boolean } {
  if (fs.existsSync('/Volumes/AI-SSD')) {
    fs.mkdirSync(SSD_OUTPUT_DIR, { recursive: true });
    return { dir: SSD_OUTPUT_DIR, onSsd: true };
  }
  const dir = path.join(os.tmpdir(), 'cgel-tutorial-out');
  fs.mkdirSync(dir, { recursive: true });
  return { dir, onSsd: false };
}

export const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export function chromePath(): string {
  const p = process.env.RECAP_CHROME_PATH || DEFAULT_CHROME_PATH;
  if (!fs.existsSync(p)) throw new Error(`找不到 Google Chrome：${p}`);
  return p;
}

/** 把分鏡參考截圖複製到素材資料夾（`refs/`），劇本用 `refs/<檔名>` 引用 */
export function syncStoryboardRefs(): number {
  const dest = path.join(TUTORIAL_ASSET_DIR, 'refs');
  fs.mkdirSync(dest, { recursive: true });
  let n = 0;
  for (const name of fs.readdirSync(STORYBOARD_REFS_DIR)) {
    if (!/\.(jpe?g|png|webp)$/i.test(name)) continue;
    fs.copyFileSync(path.join(STORYBOARD_REFS_DIR, name), path.join(dest, name));
    n++;
  }
  return n;
}

/**
 * 打包 Remotion。public 只放教學素材（不把紀念影片的大型 3D 素材一起複製）。
 * 回傳 serveUrl 與清理函式。
 */
export async function bundleTutorial(): Promise<{ serveUrl: string; cleanup: () => void }> {
  const { bundle } = await import('@remotion/bundler');
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-tutorial-bundle-'));
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-tutorial-pub-'));
  const pubTutorial = path.join(publicDir, TUTORIAL_PUBLIC_PREFIX);
  fs.mkdirSync(path.dirname(pubTutorial), { recursive: true });
  if (fs.existsSync(TUTORIAL_ASSET_DIR)) {
    fs.cpSync(TUTORIAL_ASSET_DIR, pubTutorial, { recursive: true });
  } else {
    fs.mkdirSync(pubTutorial, { recursive: true });
  }
  const serveUrl = await bundle({
    entryPoint: path.join(VIDEO_ROOT, 'src/index.ts'),
    outDir,
    publicDir,
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
    }),
  });
  return {
    serveUrl,
    cleanup: () => {
      fs.rmSync(outDir, { recursive: true, force: true });
      fs.rmSync(publicDir, { recursive: true, force: true });
    },
  };
}

/**
 * Remotion 渲染時內建素材伺服器的埠（預設 3620，不碰 3300 正式 server）。
 * 可用環境變數 TUTORIAL_RENDER_PORT 改（多個 worktree 同時渲染時錯開）。
 */
export const TUTORIAL_RENDER_PORT = Number(process.env.TUTORIAL_RENDER_PORT ?? 3620);

export function rendererCommon(serveUrl: string) {
  return {
    serveUrl,
    port: TUTORIAL_RENDER_PORT,
    browserExecutable: chromePath(),
    chromeMode: 'chrome-for-testing' as const,
    logLevel: 'warn' as const,
  };
}
