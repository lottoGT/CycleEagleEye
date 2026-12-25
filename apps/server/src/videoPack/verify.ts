/**
 * 套件的檢查：讀 manifest、比對相容性與檔案。
 * - inspectPackQuick：同步，只看 manifest 與入口檔案的存在、大小與執行權限（每次判斷功能開關都會用，要便宜）
 * - verifyPackDeep：安裝時用，逐檔算 SHA256 並確認套件裡沒有清單以外的檔案
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  isAppVersionCompatible,
  VIDEO_PACK_MANIFEST_FILE,
  VIDEO_TOOLS_VERSION,
  VideoPackManifest,
} from '@cgel/shared';
import { listFilesRel, sha256File } from '../packCore/files.js';

export interface VideoPackPaths {
  packDir: string;
  siteDir: string;
  workerFile: string;
  timelineFile: string;
  nodeModulesDir: string;
  chromePath: string;
}

export function packPaths(packDir: string, manifest: VideoPackManifest): VideoPackPaths {
  const e = manifest.entries;
  return {
    packDir,
    siteDir: path.join(packDir, e.site),
    workerFile: path.join(packDir, e.worker),
    timelineFile: path.join(packDir, e.timeline),
    nodeModulesDir: path.join(packDir, e.nodeModules),
    chromePath: path.join(packDir, e.chrome),
  };
}

export type PackInspection =
  | { kind: 'missing' }
  | { kind: 'invalid'; packVersion: string | null; reason: string }
  | { kind: 'incompatible'; packVersion: string; reason: string }
  | { kind: 'ok'; manifest: VideoPackManifest; paths: VideoPackPaths; installedBytes: number };

/** manifest 的內部一致性：入口都在清單裡 */
function requiredFiles(m: VideoPackManifest): string[] {
  const e = m.entries;
  return [`${e.site}/index.html`, e.worker, e.timeline, `${e.nodeModules}/@remotion/renderer/package.json`, e.chrome];
}

export function readManifest(packDir: string): { ok: true; manifest: VideoPackManifest } | { ok: false; missing: boolean; reason: string; packVersion: string | null } {
  const file = path.join(packDir, VIDEO_PACK_MANIFEST_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, missing: !fs.existsSync(packDir), reason: '找不到套件的 manifest.json', packVersion: null };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, missing: false, reason: 'manifest.json 不是有效的 JSON', packVersion: null };
  }
  const parsed = VideoPackManifest.safeParse(raw);
  if (!parsed.success) {
    const v = (raw as { packVersion?: unknown } | null)?.packVersion;
    return { ok: false, missing: false, reason: `manifest.json 格式不符（${parsed.error.issues[0]?.path.join('.') || '欄位'}）`, packVersion: typeof v === 'string' ? v : null };
  }
  const manifest = parsed.data;
  for (const rel of requiredFiles(manifest)) {
    if (!manifest.files[rel]) {
      return { ok: false, missing: false, reason: `manifest.json 缺少必要檔案 ${rel}`, packVersion: manifest.packVersion };
    }
  }
  return { ok: true, manifest };
}

export function inspectPackQuick(packDir: string, appVersion: string): PackInspection {
  const m = readManifest(packDir);
  if (!m.ok) return m.missing ? { kind: 'missing' } : { kind: 'invalid', packVersion: m.packVersion, reason: m.reason };
  const { manifest } = m;
  if (!isAppVersionCompatible(manifest, appVersion)) {
    const hi = manifest.appVersionMax ? `～${manifest.appVersionMax}` : ' 以上';
    return {
      kind: 'incompatible',
      packVersion: manifest.packVersion,
      reason: `套件 ${manifest.packVersion} 支援 App ${manifest.appVersionMin}${hi}，目前是 ${appVersion}`,
    };
  }
  if (manifest.videoToolsVersion !== VIDEO_TOOLS_VERSION) {
    return {
      kind: 'incompatible',
      packVersion: manifest.packVersion,
      reason: `套件 ${manifest.packVersion} 需要影片工具 ${manifest.videoToolsVersion}，這個 App 用的是 ${VIDEO_TOOLS_VERSION}`,
    };
  }
  let installedBytes = 0;
  for (const rel of requiredFiles(manifest)) {
    const expect = manifest.files[rel]!;
    let st: fs.Stats;
    try {
      st = fs.statSync(path.join(packDir, rel));
    } catch {
      return { kind: 'invalid', packVersion: manifest.packVersion, reason: `套件缺少檔案 ${rel}` };
    }
    if (!st.isFile() || st.size !== expect.size) {
      return { kind: 'invalid', packVersion: manifest.packVersion, reason: `套件檔案不完整：${rel}` };
    }
  }
  for (const rel of [manifest.entries.chrome]) {
    try {
      fs.accessSync(path.join(packDir, rel), fs.constants.X_OK);
    } catch {
      return { kind: 'invalid', packVersion: manifest.packVersion, reason: `套件的執行檔沒有執行權限：${rel}` };
    }
  }
  for (const f of Object.values(manifest.files)) installedBytes += f.size;
  return { kind: 'ok', manifest, paths: packPaths(packDir, manifest), installedBytes };
}

/**
 * 安裝前的完整驗證：manifest 通過 inspectPackQuick，清單上每個檔案的 SHA256 與大小都相符，
 * 而且套件裡沒有清單以外的檔案（manifest.json 本身除外）。
 */
export async function verifyPackDeep(
  packDir: string,
  appVersion: string,
  signal?: AbortSignal,
): Promise<{ ok: true; inspection: Extract<PackInspection, { kind: 'ok' }> } | { ok: false; reason: string; incompatible: boolean }> {
  const quick = inspectPackQuick(packDir, appVersion);
  if (quick.kind === 'missing') return { ok: false, reason: '套件裡沒有 manifest.json', incompatible: false };
  if (quick.kind === 'invalid') return { ok: false, reason: quick.reason, incompatible: false };
  if (quick.kind === 'incompatible') return { ok: false, reason: quick.reason, incompatible: true };
  const { manifest } = quick;
  let actual: string[];
  try {
    actual = listFilesRel(packDir);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), incompatible: false };
  }
  const expected = new Set(Object.keys(manifest.files));
  for (const rel of actual) {
    if (rel === VIDEO_PACK_MANIFEST_FILE) continue;
    if (!expected.has(rel)) return { ok: false, reason: `套件裡有清單以外的檔案：${rel}`, incompatible: false };
  }
  const have = new Set(actual);
  for (const [rel, info] of Object.entries(manifest.files)) {
    signal?.throwIfAborted();
    if (!have.has(rel)) return { ok: false, reason: `套件缺少檔案 ${rel}`, incompatible: false };
    const abs = path.join(packDir, rel);
    if (fs.statSync(abs).size !== info.size) return { ok: false, reason: `檔案大小不符：${rel}`, incompatible: false };
    if ((await sha256File(abs)) !== info.sha256) return { ok: false, reason: `檔案 SHA256 不符：${rel}`, incompatible: false };
  }
  return { ok: true, inspection: quick };
}
