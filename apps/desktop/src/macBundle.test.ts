import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  electronAppBundleDir,
  ensureMacAppBundle,
  LEGACY_MAC_BUNDLE_DIR_NAMES,
  MAC_APP_NAME,
  MAC_BUNDLE_DIR_NAME,
  MAC_BUNDLE_ID,
  type MacBundleDeps,
} from './macBundle.js';
import { MAC_APP_ID, MAC_PRODUCT_NAME } from './packageConfig.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-mac-bundle-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createFakeElectronDist(root: string): { electronBinary: string; sourceApp: string } {
  const distDir = path.join(root, 'node_modules', 'electron', 'dist');
  const sourceApp = path.join(distDir, 'Electron.app');
  const electronBinary = path.join(sourceApp, 'Contents', 'MacOS', 'Electron');
  fs.mkdirSync(path.dirname(electronBinary), { recursive: true });
  fs.mkdirSync(path.join(sourceApp, 'Contents', 'Resources'), { recursive: true });
  fs.writeFileSync(electronBinary, 'fake-electron-bin');
  fs.writeFileSync(path.join(sourceApp, 'Contents', 'Info.plist'), '<plist><dict></dict></plist>');
  fs.writeFileSync(path.join(distDir, 'version'), 'v45.6.1\n');
  return { electronBinary, sourceApp };
}

describe('electronAppBundleDir', () => {
  it('從 macOS Electron 二進位路徑反推 Electron.app，非 macOS 結構回傳 null', () => {
    expect(electronAppBundleDir('/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')).toBe(
      '/repo/node_modules/electron/dist/Electron.app',
    );
    expect(electronAppBundleDir('/repo/node_modules/electron/dist/electron')).toBeNull();
    expect(electronAppBundleDir('/tmp/Other.app/Contents/MacOS/Electron')).toBeNull();
  });
});

describe('ensureMacAppBundle', () => {
  it('建立含名稱與圖示的複本，第二次執行命中快取不重複複製', () => {
    const dir = makeTempDir();
    const { electronBinary } = createFakeElectronDist(dir);
    const distDir = path.join(dir, 'apps', 'desktop', 'dist');
    const iconIcnsPath = path.join(dir, 'AppIcon.icns');
    fs.writeFileSync(iconIcnsPath, 'fake-icns');

    let cloneCount = 0;
    const plistUpdates: Array<{ key: string; value: string }> = [];
    const deps: MacBundleDeps = {
      cloneDir: (src, dest) => {
        cloneCount++;
        fs.cpSync(src, dest, { recursive: true });
      },
      setPlistString: (_plistPath, key, value) => {
        plistUpdates.push({ key, value });
      },
    };

    const first = ensureMacAppBundle({ electronBinary, distDir, iconIcnsPath }, deps);
    const expectedBinary = path.join(distDir, MAC_BUNDLE_DIR_NAME, 'Contents', 'MacOS', 'Electron');
    expect(first).toBe(expectedBinary);
    expect(cloneCount).toBe(1);
    expect(plistUpdates).toEqual([
      { key: 'CFBundleName', value: MAC_APP_NAME },
      { key: 'CFBundleDisplayName', value: MAC_APP_NAME },
      { key: 'CFBundleIdentifier', value: MAC_BUNDLE_ID },
      { key: 'CFBundleIconFile', value: 'AppIcon' },
    ]);
    expect(
      fs.readFileSync(path.join(distDir, MAC_BUNDLE_DIR_NAME, 'Contents', 'Resources', 'AppIcon.icns'), 'utf8'),
    ).toBe('fake-icns');

    // 第二次應直接命中快取
    const second = ensureMacAppBundle({ electronBinary, distDir, iconIcnsPath }, deps);
    expect(second).toBe(expectedBinary);
    expect(cloneCount).toBe(1);
  });

  it('開發版的名稱與 bundle id 和安裝包版不同（兩個可以同時存在）', () => {
    expect(MAC_BUNDLE_ID).toBe('com.cycleeagleeye.desktop.dev');
    expect(MAC_BUNDLE_ID).not.toBe(MAC_APP_ID);
    expect(MAC_APP_NAME).toBe("CycleEagleEye Dev");
    expect(MAC_BUNDLE_DIR_NAME).not.toBe(`${MAC_PRODUCT_NAME}.app`);
  });

  it('建新複本後刪掉 dist/ 裡舊名稱的複本（只刪有 stamp 檔的）', () => {
    const dir = makeTempDir();
    const { electronBinary } = createFakeElectronDist(dir);
    const distDir = path.join(dir, 'apps', 'desktop', 'dist');
    const legacy = path.join(distDir, LEGACY_MAC_BUNDLE_DIR_NAMES[0]!);
    const legacyDev = path.join(distDir, LEGACY_MAC_BUNDLE_DIR_NAMES[1]!);
    for (const l of [legacy, legacyDev]) {
      fs.mkdirSync(path.join(l, 'Contents'), { recursive: true });
      fs.writeFileSync(path.join(l, 'Contents', '.cgel-bundle-stamp'), '{}');
    }
    const deps: MacBundleDeps = {
      cloneDir: (src, dest) => fs.cpSync(src, dest, { recursive: true }),
      setPlistString: () => {},
    };
    ensureMacAppBundle({ electronBinary, distDir, iconIcnsPath: path.join(dir, 'missing.icns') }, deps);
    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.existsSync(legacyDev)).toBe(false);
    expect(fs.existsSync(path.join(distDir, MAC_BUNDLE_DIR_NAME))).toBe(true);

    // 沒有 stamp 的同名資料夾不是我們建的，不動
    fs.mkdirSync(legacy, { recursive: true });
    fs.rmSync(path.join(distDir, MAC_BUNDLE_DIR_NAME), { recursive: true, force: true });
    ensureMacAppBundle({ electronBinary, distDir, iconIcnsPath: path.join(dir, 'missing.icns') }, deps);
    expect(fs.existsSync(legacy)).toBe(true);
  });

  it('建置失敗時清除暫存並退回原始 electronBinary', () => {
    const dir = makeTempDir();
    const { electronBinary } = createFakeElectronDist(dir);
    const distDir = path.join(dir, 'apps', 'desktop', 'dist');

    const failingDeps: MacBundleDeps = {
      cloneDir: () => {
        throw new Error('clone failed');
      },
      setPlistString: () => {},
    };

    const result = ensureMacAppBundle(
      { electronBinary, distDir, iconIcnsPath: path.join(dir, 'missing.icns') },
      failingDeps,
    );
    expect(result).toBe(electronBinary);
    expect(fs.readdirSync(distDir)).toEqual([]);
  });
});
