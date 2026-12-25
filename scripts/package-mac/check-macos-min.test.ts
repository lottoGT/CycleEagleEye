import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkAppMacosMinVersions,
  compareMacosVersions,
  parseVtoolMinos,
} from './check-macos-min.js';

const tmpDirs: string[] = [];
function makeTmpApp(chromeRel = 'chrome-headless-shell/chrome-headless-shell'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-minos-test-'));
  tmpDirs.push(dir);
  const appDir = path.join(dir, 'CycleEagleEye.app');
  fs.mkdirSync(path.join(appDir, 'Contents/Resources/video-pack'), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, 'Contents/Resources/video-pack/manifest.json'),
    JSON.stringify({ entries: { chrome: chromeRel } }),
  );
  return appDir;
}

afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('compareMacosVersions', () => {
  it('正確比較版本號與補零位數', () => {
    expect(compareMacosVersions('13.0', '12.0')).toBeGreaterThan(0);
    expect(compareMacosVersions('12.0', '13.0')).toBeLessThan(0);
    expect(compareMacosVersions('13.0', '13.0.0')).toBe(0);
    expect(compareMacosVersions('15.0', '13.0')).toBeGreaterThan(0);
    expect(compareMacosVersions('11.0', '13.0')).toBeLessThan(0);
  });
});

describe('parseVtoolMinos', () => {
  it('解析 LC_BUILD_VERSION 的 minos', () => {
    const sample = `
Electron:
Load command 11
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform MACOS
    minos 13.0
      sdk 26.5
   ntools 1
     tool 4
  version 24.0
`;
    expect(parseVtoolMinos(sample)).toBe('13.0');
  });

  it('解析舊格式 LC_VERSION_MIN_MACOSX 的 version', () => {
    const sample = `
Load command 9
      cmd LC_VERSION_MIN_MACOSX
  cmdsize 16
  version 11.0
      sdk 11.3
`;
    expect(parseVtoolMinos(sample)).toBe('11.0');
  });

  it('沒有版本資訊時回傳 null', () => {
    expect(parseVtoolMinos('not a mach-o')).toBeNull();
  });
});

describe('checkAppMacosMinVersions', () => {
  it('四個二進位檔的 minos 皆不大於 Info.plist 時通過', () => {
    const appDir = makeTmpApp();
    const minosByRel: Record<string, string> = {
      'Contents/MacOS/CycleEagleEye': '13.0',
      'Contents/Frameworks/Electron Framework.framework/Electron Framework': '13.0',
      'Contents/Resources/jre/bin/java': '11.0',
      'Contents/Resources/video-pack/chrome-headless-shell/chrome-headless-shell': '13.0',
    };
    const res = checkAppMacosMinVersions(appDir, {
      readPlistValue: (_p, key) => (key === 'LSMinimumSystemVersion' ? '13.0' : 'CycleEagleEye'),
      readBinaryMinos: (bin) => minosByRel[path.relative(appDir, bin)] ?? null,
    });
    expect(res.plistMinVersion).toBe('13.0');
    expect(res.checked).toHaveLength(4);
    expect(res.checked.map((c) => [c.label, c.minos])).toEqual([
      ['主程式', '13.0'],
      ['Electron Framework', '13.0'],
      ['java', '11.0'],
      ['Chrome', '13.0'],
    ]);
  });

  it('任一二進位檔 minos 高於 Info.plist 時拋錯中止', () => {
    const appDir = makeTmpApp();
    const minosByRel: Record<string, string> = {
      'Contents/MacOS/CycleEagleEye': '13.0',
      'Contents/Frameworks/Electron Framework.framework/Electron Framework': '13.0',
      'Contents/Resources/jre/bin/java': '11.0',
      'Contents/Resources/video-pack/chrome-headless-shell/chrome-headless-shell': '14.0',
    };
    expect(() =>
      checkAppMacosMinVersions(appDir, {
        readPlistValue: (_p, key) => (key === 'LSMinimumSystemVersion' ? '12.0' : 'CycleEagleEye'),
        readBinaryMinos: (bin) => minosByRel[path.relative(appDir, bin)] ?? null,
      }),
    ).toThrow(/最低 macOS 版本檢查失敗[\s\S]*主程式[\s\S]*Electron Framework[\s\S]*Chrome/);
  });

  it('缺少二進位檔或 Info.plist 缺少 LSMinimumSystemVersion 時拋錯', () => {
    const appDir = makeTmpApp();
    expect(() =>
      checkAppMacosMinVersions(appDir, {
        readPlistValue: () => null,
        readBinaryMinos: () => '13.0',
      }),
    ).toThrow(/LSMinimumSystemVersion/);

    expect(() =>
      checkAppMacosMinVersions(appDir, {
        readPlistValue: (_p, key) => (key === 'LSMinimumSystemVersion' ? '13.0' : 'CycleEagleEye'),
        readBinaryMinos: () => null,
      }),
    ).toThrow(/找不到檔案或讀不到 minos/);
  });
});
