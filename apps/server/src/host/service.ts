import fs from 'node:fs';
import path from 'node:path';
import type {
  HostSettingsResponse,
  StorageLocationStatus,
  UpdateHostSettingsRequest,
} from '@cgel/shared';
import type { Clock } from '../events/store.js';
import type { HostSettingsStore } from './store.js';

const DEFAULT_LABEL = '預設（專案 data 資料夾）';
const SUGGESTED_SUBDIR = ['God-eye-rider', '紀念影片'] as const;

/** 系統與受保護目錄（比對標準化與 realpath 路徑） */
const FORBIDDEN_PREFIXES = [
  '/System',
  '/Library',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/dev',
  '/cores',
  '/Applications',
  '/proc',
  '/sys',
] as const;

const FORBIDDEN_EXACT = new Set([
  '/',
  '/Users',
  '/Home',
  '/Volumes',
  '/private',
  '/private/var',
  '/var',
  '/tmp',
  '/private/tmp',
  '/var/folders',
  '/private/var/folders',
]);

export interface HostSettingsServiceOptions {
  store: HostSettingsStore;
  dataDir: string;
  repoRoot: string;
  clock: Clock;
  /** 可覆寫，測試用（預設 /Volumes） */
  volumesDir?: string;
}

export type UpdateSettingsResult =
  | { ok: true; data: HostSettingsResponse }
  | { ok: false; code: 'invalid_storage_dir'; message: string };

/** 檢查 path 是否為 base 或在 base 之下 */
function isSameOrInside(target: string, base: string): boolean {
  const normBase = path.resolve(base);
  if (target === normBase) return true;
  if (normBase === '/') return true;
  return target.startsWith(normBase + path.sep);
}

/** 解析已存在的最大前綴的 realpath，並接回尚未建立的子路徑，防止透過 symlink 繞過 */
function resolveWithRealAncestor(target: string): string {
  const resolved = path.resolve(target);
  const parts: string[] = [];
  let cur = resolved;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  try {
    const real = fs.realpathSync(cur);
    return parts.length > 0 ? path.join(real, ...parts) : real;
  } catch {
    return resolved;
  }
}

/** 判斷路徑是否指向未掛載的外接磁碟（位於 volumesDir/<vol> 底下但該磁碟目錄不存在） */
export function isVolumePathUnmounted(targetPath: string, volumesDir = '/Volumes'): boolean {
  const resolvedVolumes = path.resolve(volumesDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedVolumes, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const volName = rel.split(path.sep)[0];
  if (!volName) return false;
  const mountPoint = path.join(resolvedVolumes, volName);
  return !fs.existsSync(mountPoint);
}

/** 不寫入任何檔案的前提下檢查資料夾是否存在、可寫與剩餘空間 */
export function inspectStorageLocation(
  targetPath: string,
  label: string,
  volumesDir = '/Volumes',
): StorageLocationStatus {
  const resolved = path.resolve(targetPath);

  if (isVolumePathUnmounted(resolved, volumesDir)) {
    return { path: resolved, label, exists: false, writable: false, freeBytes: null };
  }

  let exists = false;
  try {
    const st = fs.statSync(resolved);
    exists = st.isDirectory();
    if (!st.isDirectory()) {
      return { path: resolved, label, exists: false, writable: false, freeBytes: null };
    }
  } catch {
    exists = false;
  }

  // 往上找最接近的已存在目錄檢查權限與剩餘空間（不得跨越 volumesDir 或根目錄）
  let probe = resolved;
  const resolvedVolumes = path.resolve(volumesDir);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe || parent === resolvedVolumes) break;
    probe = parent;
  }

  if (!fs.existsSync(probe)) {
    return { path: resolved, label, exists, writable: false, freeBytes: null };
  }

  let writable = false;
  try {
    const st = fs.statSync(probe);
    if (st.isDirectory()) {
      fs.accessSync(probe, fs.constants.W_OK | fs.constants.X_OK);
      writable = true;
    }
  } catch {
    writable = false;
  }

  let freeBytes: number | null = null;
  try {
    const sf = fs.statfsSync(probe);
    const bytes = Number(sf.bavail) * Number(sf.bsize);
    if (Number.isFinite(bytes)) freeBytes = bytes;
  } catch {
    freeBytes = null;
  }

  return { path: resolved, label, exists, writable, freeBytes };
}

export class HostSettingsService {
  readonly defaultVideoDir: string;
  readonly volumesDir: string;
  private readonly repoRoot: string;
  private readonly dataDir: string;

  constructor(private readonly opts: HostSettingsServiceOptions) {
    this.dataDir = path.resolve(opts.dataDir);
    this.repoRoot = path.resolve(opts.repoRoot);
    this.defaultVideoDir = path.join(this.dataDir, 'recap', 'videos');
    this.volumesDir = path.resolve(opts.volumesDir ?? '/Volumes');
  }

  activeVideoDir(): string {
    return this.opts.store.getRecapVideoDir() ?? this.defaultVideoDir;
  }

  suggestions(): StorageLocationStatus[] {
    const list: StorageLocationStatus[] = [
      inspectStorageLocation(this.defaultVideoDir, DEFAULT_LABEL, this.volumesDir),
    ];

    if (!fs.existsSync(this.volumesDir)) return list;

    let entries: string[];
    try {
      entries = fs.readdirSync(this.volumesDir);
    } catch {
      return list;
    }

    const volumeItems: StorageLocationStatus[] = [];
    for (const name of entries) {
      if (!name || name.startsWith('.')) continue;
      if (name === 'Macintosh HD' || name === 'Recovery' || name === 'Preboot' || name === 'VM' || name === 'Update') {
        continue;
      }
      const volPath = path.join(this.volumesDir, name);
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(volPath);
      } catch {
        continue;
      }
      // 排除指向 / 的 symlink（例如系統磁碟）
      if (lstat.isSymbolicLink()) {
        try {
          if (fs.realpathSync(volPath) === '/') continue;
        } catch {
          continue;
        }
      } else if (!lstat.isDirectory()) {
        continue;
      }

      const suggestedPath = path.join(volPath, ...SUGGESTED_SUBDIR);
      volumeItems.push(inspectStorageLocation(suggestedPath, `外接硬碟 ${name}`, this.volumesDir));
    }

    // 可寫入的磁碟優先排序
    volumeItems.sort((a, b) => Number(b.writable) - Number(a.writable) || a.label.localeCompare(b.label, 'zh-Hant'));
    return [...list, ...volumeItems];
  }

  getResponse(): HostSettingsResponse {
    const settings = this.opts.store.getSettings();
    const suggestions = this.suggestions();
    let current: StorageLocationStatus;
    if (settings.recapVideoDir === null) {
      current = suggestions[0]!;
    } else {
      const matched = suggestions.find((s) => s.path === settings.recapVideoDir);
      current = inspectStorageLocation(
        settings.recapVideoDir,
        matched?.label ?? '自訂位置',
        this.volumesDir,
      );
    }
    return { settings, current, suggestions };
  }

  private validatePath(raw: string): { ok: true; resolved: string } | { ok: false; message: string } {
    if (raw.includes('\0')) return { ok: false, message: '路徑包含無效字元' };
    const trimmed = raw.trim();
    if (!trimmed) return { ok: false, message: '存放路徑不可為空' };
    if (!path.isAbsolute(trimmed)) return { ok: false, message: '存放路徑必須是絕對路徑' };
    if (trimmed.split(/[\\/]/).includes('..')) {
      return { ok: false, message: '存放路徑不可包含 ..' };
    }

    const resolved = path.resolve(trimmed);
    if (resolved.split(/[\\/]/).includes('..')) {
      return { ok: false, message: '存放路徑不可包含 ..' };
    }

    const real = resolveWithRealAncestor(resolved);
    for (const candidate of [resolved, real]) {
      const reason = this.checkForbiddenPath(candidate);
      if (reason) return { ok: false, message: reason };
    }

    return { ok: true, resolved };
  }

  private checkForbiddenPath(target: string): string | null {
    if (FORBIDDEN_EXACT.has(target)) {
      return `不可選擇系統目錄：${target}`;
    }
    for (const prefix of FORBIDDEN_PREFIXES) {
      if (isSameOrInside(target, prefix)) {
        return `不可選擇系統目錄：${target}`;
      }
    }
    // /private 底下只允許 /private/tmp/<子目錄> 與 /private/var/folders/<子目錄>（macOS 暫存目錄）
    if (isSameOrInside(target, '/private')) {
      const okTmp = isSameOrInside(target, '/private/tmp') && target !== '/private/tmp';
      const okVarFolders = isSameOrInside(target, '/private/var/folders') && target !== '/private/var/folders';
      if (!okTmp && !okVarFolders) {
        return `不可選擇系統目錄：${target}`;
      }
    }
    if (isSameOrInside(target, '/var')) {
      const okVarFolders = isSameOrInside(target, '/var/folders') && target !== '/var/folders';
      if (!okVarFolders) {
        return `不可選擇系統目錄：${target}`;
      }
    }
    // /Volumes 底下排除 Recovery 與系統磁碟
    if (isSameOrInside(target, path.join(this.volumesDir, 'Recovery'))) {
      return `不可選擇系統磁碟：${target}`;
    }
    if (target === path.join(this.volumesDir, 'Macintosh HD')) {
      return `不可選擇系統磁碟：${target}`;
    }

    // 不可放在專案原始碼目錄（但若 DATA_DIR 位於專案目錄下，DATA_DIR 本身或其子目錄除外）
    const realRepoRoot = resolveWithRealAncestor(this.repoRoot);
    const realDataDir = resolveWithRealAncestor(this.dataDir);
    const inRepo = isSameOrInside(target, this.repoRoot) || isSameOrInside(target, realRepoRoot);
    const inData = isSameOrInside(target, this.dataDir) || isSameOrInside(target, realDataDir);
    if (inRepo && !inData) {
      return `不可選擇專案原始碼目錄：${target}`;
    }

    return null;
  }

  update(req: UpdateHostSettingsRequest): UpdateSettingsResult {
    if (req.recapVideoDir === undefined) {
      return { ok: true, data: this.getResponse() };
    }
    if (req.recapVideoDir === null) {
      this.opts.store.setRecapVideoDir(null, this.opts.clock());
      return { ok: true, data: this.getResponse() };
    }

    const validated = this.validatePath(req.recapVideoDir);
    if (!validated.ok) {
      return { ok: false, code: 'invalid_storage_dir', message: validated.message };
    }
    const { resolved } = validated;

    if (isVolumePathUnmounted(resolved, this.volumesDir)) {
      const rel = path.relative(this.volumesDir, resolved);
      const volName = rel.split(path.sep)[0] ?? '';
      return {
        ok: false,
        code: 'invalid_storage_dir',
        message: `找不到磁碟「${volName}」，請確認外接硬碟已連接`,
      };
    }

    try {
      if (fs.existsSync(resolved)) {
        const st = fs.statSync(resolved);
        if (!st.isDirectory()) {
          return { ok: false, code: 'invalid_storage_dir', message: `路徑不是資料夾：${resolved}` };
        }
      } else {
        fs.mkdirSync(resolved, { recursive: true });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: 'invalid_storage_dir', message: `無法建立資料夾 ${resolved}：${msg}` };
    }

    const probe = path.join(resolved, `.cgel-write-test-${process.pid}-${Date.now()}`);
    try {
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
    } catch (err) {
      try {
        fs.rmSync(probe, { force: true });
      } catch {
        // ignore cleanup error
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: 'invalid_storage_dir', message: `存放位置無法寫入 ${resolved}：${msg}` };
    }

    this.opts.store.setRecapVideoDir(resolved, this.opts.clock());
    return { ok: true, data: this.getResponse() };
  }
}
