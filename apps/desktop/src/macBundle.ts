import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 開發版（npm run app）的 Electron.app 複本。名稱與 bundle id 和安裝包版（packageConfig.ts 的 MAC_APP_ID
 * com.cycleeagleeye.desktop）不同，兩個可以同時開，macOS 的偏好設定、快取也分開。
 */
export const MAC_APP_NAME = "CycleEagleEye Dev";
export const MAC_BUNDLE_ID = 'com.cycleeagleeye.desktop.dev';
export const MAC_BUNDLE_DIR_NAME = `${MAC_APP_NAME}.app`;
/** 改名前（2026-12-05 以前與 2026-12-07 改名前）的開發版複本名稱；建新複本時順手刪掉 dist/ 裡的舊複本 */
export const LEGACY_MAC_BUNDLE_DIR_NAMES = ["Cycle God's Eye.app", "Cycle God's Eye (Dev).app"];
const STAMP_FILENAME = '.cgel-bundle-stamp';

export interface MacBundleDeps {
  cloneDir: (src: string, dest: string) => void;
  setPlistString: (plistPath: string, key: string, value: string) => void;
}

const defaultDeps: MacBundleDeps = {
  cloneDir: (src, dest) => {
    try {
      // APFS 上 cp -c 只做 copy-on-write clone，幾乎不佔額外硬碟空間也很快
      execFileSync('cp', ['-Rc', src, dest], { stdio: 'ignore' });
    } catch {
      execFileSync('cp', ['-R', src, dest], { stdio: 'ignore' });
    }
  },
  setPlistString: (plistPath, key, value) => {
    execFileSync('plutil', ['-replace', key, '-string', value, plistPath], { stdio: 'ignore' });
  },
};

/**
 * 從 Electron 執行檔路徑推回外層的 `Electron.app` 資料夾；不是標準 macOS bundle 結構時回傳 null。
 */
export function electronAppBundleDir(electronBinary: string): string | null {
  const macosDir = path.dirname(electronBinary);
  const contentsDir = path.dirname(macosDir);
  const appDir = path.dirname(contentsDir);
  if (
    path.basename(macosDir) !== 'MacOS' ||
    path.basename(contentsDir) !== 'Contents' ||
    path.basename(appDir) !== 'Electron.app'
  ) {
    return null;
  }
  return appDir;
}

export function buildBundleStamp(opts: {
  sourceApp: string;
  electronVersion: string;
  iconMtimeMs: number | null;
}): string {
  return JSON.stringify({
    name: MAC_APP_NAME,
    bundleId: MAC_BUNDLE_ID,
    sourceApp: opts.sourceApp,
    electronVersion: opts.electronVersion,
    iconMtimeMs: opts.iconMtimeMs,
  });
}

function readElectronVersion(sourceApp: string): string {
  const versionFile = path.join(path.dirname(sourceApp), 'version');
  try {
    return fs.readFileSync(versionFile, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * 在 macOS 建立帶有「CycleEagleEye Dev」名稱與 AppIcon.icns 的 Electron.app 複本（放在 dist/，不改 node_modules），
 * 讓 Dock 與 Cmd-Tab 顯示正確名稱與圖示。失敗時印出警告並退回原始 electronBinary。
 */
export function ensureMacAppBundle(
  opts: {
    electronBinary: string;
    distDir: string;
    iconIcnsPath: string;
    electronVersion?: string;
  },
  deps: MacBundleDeps = defaultDeps,
): string {
  const sourceApp = electronAppBundleDir(opts.electronBinary);
  if (!sourceApp || !fs.existsSync(sourceApp)) {
    return opts.electronBinary;
  }

  const targetApp = path.join(opts.distDir, MAC_BUNDLE_DIR_NAME);
  const targetBinary = path.join(targetApp, 'Contents', 'MacOS', 'Electron');
  const stampPath = path.join(targetApp, 'Contents', STAMP_FILENAME);
  const hasIcon = fs.existsSync(opts.iconIcnsPath);
  const iconMtimeMs = hasIcon ? fs.statSync(opts.iconIcnsPath).mtimeMs : null;
  const electronVersion = opts.electronVersion ?? readElectronVersion(sourceApp);
  const expectedStamp = buildBundleStamp({ sourceApp, electronVersion, iconMtimeMs });

  try {
    if (fs.existsSync(targetBinary) && fs.existsSync(stampPath)) {
      if (fs.readFileSync(stampPath, 'utf8') === expectedStamp) {
        return targetBinary;
      }
    }
  } catch {
    // 讀不到 stamp 就重建
  }

  fs.mkdirSync(opts.distDir, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(opts.distDir, '.cgel-mac-app-'));
  const stagedApp = path.join(stageDir, MAC_BUNDLE_DIR_NAME);

  try {
    deps.cloneDir(sourceApp, stagedApp);
    const plistPath = path.join(stagedApp, 'Contents', 'Info.plist');
    deps.setPlistString(plistPath, 'CFBundleName', MAC_APP_NAME);
    deps.setPlistString(plistPath, 'CFBundleDisplayName', MAC_APP_NAME);
    deps.setPlistString(plistPath, 'CFBundleIdentifier', MAC_BUNDLE_ID);
    if (hasIcon) {
      const resourcesDir = path.join(stagedApp, 'Contents', 'Resources');
      fs.mkdirSync(resourcesDir, { recursive: true });
      fs.copyFileSync(opts.iconIcnsPath, path.join(resourcesDir, 'AppIcon.icns'));
      deps.setPlistString(plistPath, 'CFBundleIconFile', 'AppIcon');
    }
    fs.writeFileSync(path.join(stagedApp, 'Contents', STAMP_FILENAME), expectedStamp, 'utf8');

    fs.rmSync(targetApp, { recursive: true, force: true });
    fs.renameSync(stagedApp, targetApp);
    // 只刪 dist/ 裡自己建的舊複本（有 stamp 檔的才算），不碰 /Applications
    for (const legacyName of LEGACY_MAC_BUNDLE_DIR_NAMES) {
      const legacyApp = path.join(opts.distDir, legacyName);
      if (fs.existsSync(path.join(legacyApp, 'Contents', STAMP_FILENAME))) {
        fs.rmSync(legacyApp, { recursive: true, force: true });
      }
    }
    return targetBinary;
  } catch (err) {
    console.warn(`[desktop] 無法建立 macOS App 複本，改用預設 Electron：${err instanceof Error ? err.message : String(err)}`);
    return opts.electronBinary;
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
