/**
 * Mac 安裝包最低系統版本檢查：確認打進 .app 的主程式、Electron Framework、java、Chrome
 * 的 Mach-O minos 都不高於 Contents/Info.plist 的 LSMinimumSystemVersion，不符即中止打包。
 *
 * （註：video-pack 內的 ffmpeg / ffprobe minos 為 15.0，屬紀念影片選用工具，於文件另行標示 macOS 15+，不列入此擋關。）
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface BinaryMinosCheck {
  label: string;
  relPath: string;
  minos: string;
}

export interface MacosMinCheckResult {
  plistMinVersion: string;
  checked: BinaryMinosCheck[];
}

export interface CheckAppMacosMinOptions {
  /** 覆寫讀取 Info.plist 欄位（測試用） */
  readPlistValue?: (plistPath: string, key: string) => string | null;
  /** 覆寫讀取二進位 minos（測試用） */
  readBinaryMinos?: (binaryPath: string) => string | null;
}

/** 比較點分隔的 macOS 版本號（例如 "13.0" vs "12.0" -> > 0，"13.0" vs "13.0.0" -> 0） */
export function compareMacosVersions(a: string, b: string): number {
  const pa = a.trim().split('.').map((n) => Number.parseInt(n, 10));
  const pb = b.trim().split('.').map((n) => Number.parseInt(n, 10));
  if (pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
    throw new Error(`無法比較的 macOS 版本號：${a} vs ${b}`);
  }
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

/** 從 `vtool -show-build <binary>` 的輸出取出 minos（LC_BUILD_VERSION 的 minos 或 LC_VERSION_MIN_MACOSX 的 version） */
export function parseVtoolMinos(output: string): string | null {
  const minosMatch = /^\s*minos\s+(\d+(?:\.\d+)*)\s*$/m.exec(output);
  if (minosMatch) return minosMatch[1]!;
  // 舊版 Mach-O 用 LC_VERSION_MIN_MACOSX，欄位叫 version（位於 cmd LC_VERSION_MIN_MACOSX 之後）
  const legacyBlock = /cmd\s+LC_VERSION_MIN_MACOSX[\s\S]*?^\s*version\s+(\d+(?:\.\d+)*)\s*$/m.exec(output);
  return legacyBlock ? legacyBlock[1]! : null;
}

function defaultReadPlistValue(plistPath: string, key: string): string | null {
  if (!fs.existsSync(plistPath)) return null;
  try {
    const val = execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plistPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return val || null;
  } catch {
    return null;
  }
}

function defaultReadBinaryMinos(binaryPath: string): string | null {
  if (!fs.existsSync(binaryPath)) return null;
  const out = execFileSync('/usr/bin/vtool', ['-show-build', binaryPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return parseVtoolMinos(out);
}

/** 找出 .app 內需要對齊 Info.plist 最低系統版本的四個二進位檔相對路徑 */
export function resolveCheckedBinaries(appPath: string, executableName: string): { label: string; relPath: string }[] {
  let chromeRel = 'chrome-headless-shell/chrome-headless-shell';
  const manifestPath = path.join(appPath, 'Contents/Resources/video-pack/manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { entries?: { chrome?: string } };
    if (manifest.entries?.chrome) chromeRel = manifest.entries.chrome;
  }
  return [
    { label: '主程式', relPath: `Contents/MacOS/${executableName}` },
    { label: 'Electron Framework', relPath: 'Contents/Frameworks/Electron Framework.framework/Electron Framework' },
    { label: 'java', relPath: 'Contents/Resources/jre/bin/java' },
    { label: 'Chrome', relPath: `Contents/Resources/video-pack/${chromeRel}` },
  ];
}

/**
 * 檢查 .app 的 Info.plist `LSMinimumSystemVersion` 不低於主程式、Electron Framework、java、Chrome 的 minos。
 * 有任何缺檔、讀不到 minos 或 minos 高於 Info.plist 時丟出錯誤中止打包。
 */
export function checkAppMacosMinVersions(appPath: string, opts: CheckAppMacosMinOptions = {}): MacosMinCheckResult {
  const readPlistValue = opts.readPlistValue ?? defaultReadPlistValue;
  const readBinaryMinos = opts.readBinaryMinos ?? defaultReadBinaryMinos;

  const plistPath = path.join(appPath, 'Contents/Info.plist');
  const plistMinVersion = readPlistValue(plistPath, 'LSMinimumSystemVersion');
  if (!plistMinVersion) {
    throw new Error(`無法從 ${plistPath} 讀出 LSMinimumSystemVersion`);
  }
  const executableName = readPlistValue(plistPath, 'CFBundleExecutable') ?? 'CycleEagleEye';
  const targets = resolveCheckedBinaries(appPath, executableName);

  const checked: BinaryMinosCheck[] = [];
  const errors: string[] = [];

  for (const target of targets) {
    const absPath = path.join(appPath, target.relPath);
    const minos = readBinaryMinos(absPath);
    if (!minos) {
      errors.push(`${target.label}（${target.relPath}）：找不到檔案或讀不到 minos`);
      continue;
    }
    checked.push({ label: target.label, relPath: target.relPath, minos });
    if (compareMacosVersions(minos, plistMinVersion) > 0) {
      errors.push(
        `${target.label}（${target.relPath}）的 minos 為 ${minos}，高於 Info.plist 的 LSMinimumSystemVersion（${plistMinVersion}）`,
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(`最低 macOS 版本檢查失敗：\n- ${errors.join('\n- ')}`);
  }

  return { plistMinVersion, checked };
}
