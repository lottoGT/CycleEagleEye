import type { HostSettingsResponse, StorageLocationStatus } from '@cgel/shared';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** 將位元組數轉成容易閱讀的剩餘空間字串 */
export function formatStorageBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '無法取得';
  let value = bytes;
  let idx = 0;
  while (value >= 1000 && idx < UNITS.length - 1) {
    value /= 1000;
    idx++;
  }
  const digits = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${UNITS[idx]}`;
}

export function storageStatusText(loc: StorageLocationStatus): string {
  if (!loc.writable) return loc.exists ? '唯讀，無法寫入' : '磁碟未連接或無法寫入';
  return loc.exists ? '可寫入' : '尚未建立（選擇或錄影時會自動建立）';
}

export function isSuggestionSelected(
  suggestion: StorageLocationStatus,
  index: number,
  data: HostSettingsResponse,
): boolean {
  if (data.settings.recapVideoDir === null) return index === 0;
  return data.settings.recapVideoDir === suggestion.path;
}
