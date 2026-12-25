/**
 * 影片功能目前要用哪一套環境：
 * - 有 VIDEO_PACK_DIR（使用者下載）或 VIDEO_PACK_BUNDLED_DIR（安裝包內建）且至少一方有效 → 用套件
 *   （兩者皆有效時，使用者下載的版本較新或同版優先；安裝包升級帶入較新內建版時優先用內建）
 * - 其他 → 本機環境（即時打包、系統 Chrome、Homebrew ffmpeg），與沒有這個功能之前完全相同
 *   （安裝包模式 config.packaged 下沒有本機打包器，無有效套件時不退回本機環境）
 * 判斷結果快取數秒（功能開關每個請求都會問）；安裝或移除後呼叫 invalidateVideoPackCache()。
 */
import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, type VideoPackManifest } from '@cgel/shared';
import { config } from '../config.js';
import { readPackageInfo } from '../setup/status.js';
import { videoToolsVersionDir } from '../videoTools/spec.js';
import { inspectPackQuick, type PackInspection, type VideoPackPaths } from './verify.js';

export type { VideoPackPaths };

export type VideoPackSource = 'user' | 'bundled';

export interface ResolvedVideoPack {
  source: VideoPackSource;
  manifest: VideoPackManifest;
  paths: VideoPackPaths;
  installedBytes: number;
}

/**
 * 在使用者下載套件（VIDEO_PACK_DIR）與安裝包內建套件（VIDEO_PACK_BUNDLED_DIR）之間選出要用的套件：
 * - 兩者都有效：比較 semver packVersion；使用者版本 >= 內建版本時優先用使用者版本，內建版本較新（<）時用內建版本。
 * - 只有其中一方有效：用有效的那一方。
 * - 兩者都無效：回傳 null。
 */
export function selectActivePack(userInsp: PackInspection, bundledInsp: PackInspection): ResolvedVideoPack | null {
  const userOk = userInsp.kind === 'ok' ? userInsp : null;
  const bundledOk = bundledInsp.kind === 'ok' ? bundledInsp : null;
  if (userOk && bundledOk) {
    const cmp = compareVersions(userOk.manifest.packVersion, bundledOk.manifest.packVersion);
    if (cmp !== null && cmp < 0) {
      return { source: 'bundled', manifest: bundledOk.manifest, paths: bundledOk.paths, installedBytes: bundledOk.installedBytes };
    }
    return { source: 'user', manifest: userOk.manifest, paths: userOk.paths, installedBytes: userOk.installedBytes };
  }
  if (userOk) {
    return { source: 'user', manifest: userOk.manifest, paths: userOk.paths, installedBytes: userOk.installedBytes };
  }
  if (bundledOk) {
    return { source: 'bundled', manifest: bundledOk.manifest, paths: bundledOk.paths, installedBytes: bundledOk.installedBytes };
  }
  return null;
}

const CACHE_MS = 3000;
let cache: { at: number; dir: string | null; bundledDir: string | null; value: ResolvedVideoPack | null } | null = null;

export function invalidateVideoPackCache(): void {
  cache = null;
}

export function appVersion(): string {
  return readPackageInfo(config.repoRoot).version;
}

/** 目前有效的套件資訊（含來源 user／bundled）；都沒有有效套件回 null */
export function activeVideoPackInfo(now: number = Date.now()): ResolvedVideoPack | null {
  const dir = config.videoPackDir;
  const bundledDir = config.videoPackBundledDir;
  if (!dir && !bundledDir) return null;
  if (cache && cache.dir === dir && cache.bundledDir === bundledDir && now - cache.at < CACHE_MS) return cache.value;
  const ver = appVersion();
  const userInsp: PackInspection = dir ? inspectPackQuick(dir, ver) : { kind: 'missing' };
  const bundledInsp: PackInspection = bundledDir ? inspectPackQuick(bundledDir, ver) : { kind: 'missing' };
  const value = selectActivePack(userInsp, bundledInsp);
  cache = { at: now, dir, bundledDir, value };
  return value;
}

/** 目前有效的套件路徑；沒設套件目錄或套件無效回 null */
export function activeVideoPack(now: number = Date.now()): VideoPackPaths | null {
  return activeVideoPackInfo(now)?.paths ?? null;
}

/**
 * 紀念影片功能是否開放：
 * - 有有效套件（使用者下載或安裝包內建）→ 開放
 * - 安裝包模式（config.packaged）沒有有效套件 → 關閉（沒有本機打包器）
 * - 開發模式 → 看 RECAP_VIDEO_ENABLED=1
 */
export function isRecapVideoAvailable(): boolean {
  if (activeVideoPack() !== null) return true;
  if (config.packaged) return false;
  return config.recapVideoEnabled;
}

/** 影片工具要放哪裡；沒用影片套件的開發模式回 null（照舊用本機的 ffmpeg，不下載） */
export function videoToolsBaseDir(): string | null {
  if (config.videoToolsDir) return config.videoToolsDir;
  return config.videoPackDir || config.videoPackBundledDir ? path.join(config.dataDir, 'video-tools') : null;
}

/** 影片功能現在要不要靠下載來的工具：安裝包版一定要；其他情況看是否正在用影片套件 */
export function videoToolsRequired(): boolean {
  return config.packaged || activeVideoPack() !== null;
}

/** 套件模式的渲染環境；套件沒有就回 null（非安裝包模式下 RECAP_VIDEO_ENABLED=1 可退回本機環境） */
export interface VideoRuntime {
  chromePath: string;
  ffmpegPath: string;
  /** 套件模式：下載來的影片工具資料夾（Remotion 的 binariesDirectory）；本機環境是 null */
  binariesDirectory: string | null;
  /** 渲染子行程的入口（套件的 worker 單檔），null = 開發用的 compose-worker.ts */
  workerFile: string | null;
  packDir: string | null;
}

export function videoRuntime(): VideoRuntime | null {
  const pack = activeVideoPack();
  const toolsBase = videoToolsBaseDir();
  if (pack) {
    const binariesDirectory = videoToolsVersionDir(toolsBase!);
    return { chromePath: pack.chromePath, ffmpegPath: path.join(binariesDirectory, 'ffmpeg'), binariesDirectory, workerFile: pack.workerFile, packDir: pack.packDir };
  }
  if (config.packaged) return null;
  if ((config.videoPackDir || config.videoPackBundledDir) && !config.recapVideoEnabled) return null;
  return {
    chromePath: config.recapChromePath,
    ffmpegPath: config.ffmpegPath,
    binariesDirectory: null,
    workerFile: null,
    packDir: null,
  };
}

/** 供測試與狀態顯示：套件安裝位置（相對路徑已解析） */
export function videoPackDirOrNull(): string | null {
  return config.videoPackDir ? path.resolve(config.videoPackDir) : null;
}

/** 安裝包打包時（scripts/package-mac/bundle.ts）寫進 package.json 的 GitHub 倉庫 owner/repo；開發模式沒有 */
export function readGithubRepo(repoRoot: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { githubRepo?: unknown };
    return typeof pkg.githubRepo === 'string' && pkg.githubRepo ? pkg.githubRepo : null;
  } catch {
    return null;
  }
}
