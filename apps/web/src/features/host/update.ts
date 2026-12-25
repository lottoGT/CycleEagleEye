/** 程式內更新的顯示邏輯（橫幅與設定頁共用） */
import { UPDATE_BLOCKER_TEXT, type DesktopUpdateStatus, type UpdateStatusResponse } from '@cgel/shared';

export interface UpdateView {
  status: DesktopUpdateStatus;
  statusText: string;
  canInstall: boolean;
  blockedText: string | null;
  progressPercent: number | null;
  canCancel: boolean;
  busy: boolean;
}

export function updateView(resp: UpdateStatusResponse | null): UpdateView | null {
  if (!resp?.supported || !resp.status) return null;
  const s = resp.status;
  const percent =
    s.progress && s.progress.totalBytes > 0 ? Math.floor((s.progress.receivedBytes / s.progress.totalBytes) * 100) : null;
  const statusText =
    s.phase === 'checking'
      ? '正在檢查更新…'
      : s.phase === 'downloading'
        ? `下載中 ${percent ?? 0}%`
        : s.phase === 'verifying'
          ? '正在驗證下載的檔案…'
          : s.phase === 'installing'
            ? '正在安裝，程式會自動重新開啟'
            : s.error
              ? s.error.message
              : s.available
                ? `有新版 ${s.available.version}`
                : s.lastCheckedAt === null
                  ? '還沒有檢查過'
                  : '目前已是最新版本';
  return {
    status: s,
    statusText,
    canInstall: s.phase === 'idle' && s.available !== null && resp.installBlocked === null,
    blockedText: s.available && resp.installBlocked ? UPDATE_BLOCKER_TEXT[resp.installBlocked] : null,
    progressPercent: s.phase === 'downloading' ? percent : null,
    canCancel: s.phase === 'downloading' || s.phase === 'verifying',
    busy: s.phase !== 'idle',
  };
}

/** 檢查結果超過這麼久就不再說「已是最新」（例如一直離線，或關掉自動檢查） */
export const UPDATE_FRESH_MS = 48 * 60 * 60_000;

export interface VersionBadge {
  kind: 'latest' | 'available' | 'unknown';
  text: string;
}

/** 頂部導覽的版本標示 */
export function versionBadge(view: UpdateView, now: number): VersionBadge {
  const { available, currentVersion, lastCheckedAt, error } = view.status;
  if (available) return { kind: 'available', text: `有新版 ${available.version}` };
  if (!error && lastCheckedAt !== null && now - lastCheckedAt < UPDATE_FRESH_MS) {
    return { kind: 'latest', text: `版本 ${currentVersion}・已是最新` };
  }
  return { kind: 'unknown', text: `版本 ${currentVersion}` };
}

/** 剛開程式時檢查過、確定是最新版，才跳一次提示 */
export const UPDATE_GREETING_MS = 10 * 60_000;
export function latestGreeting(view: UpdateView, now: number): string | null {
  const { available, currentVersion, lastCheckedAt, error, phase } = view.status;
  if (available || error || phase !== 'idle' || lastCheckedAt === null || now - lastCheckedAt > UPDATE_GREETING_MS) return null;
  return `目前版本 ${currentVersion}，已是最新版本`;
}

export function updatePollMs(resp: UpdateStatusResponse | null): number | null {
  if (resp && !resp.supported) return null;
  return resp?.status && resp.status.phase !== 'idle' ? 1000 : 5000;
}
