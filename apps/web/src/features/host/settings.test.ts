import { describe, expect, it } from 'vitest';
import type { HostSettingsResponse } from '@cgel/shared';
import { formatStorageBytes, isSuggestionSelected, storageStatusText } from './settings.js';

describe('host settings helpers', () => {
  it('formats storage bytes cleanly', () => {
    expect(formatStorageBytes(null)).toBe('無法取得');
    expect(formatStorageBytes(500)).toBe('500 B');
    expect(formatStorageBytes(1_026_520_440_832)).toBe('1.03 TB');
    expect(formatStorageBytes(97_750_048_768)).toBe('97.8 GB');
  });

  it('describes storage location status and detects active suggestion', () => {
    const defLoc = {
      path: '/app/data/recap/videos',
      label: '預設（專案 data 資料夾）',
      exists: true,
      writable: true,
      freeBytes: 50_000_000_000,
    };
    const ssdLoc = {
      path: '/Volumes/我的硬碟/紀念影片',
      label: '外接硬碟 我的硬碟',
      exists: false,
      writable: true,
      freeBytes: 1_000_000_000_000,
    };
    const roLoc = {
      path: '/Volumes/ReadOnly/God-eye-rider/紀念影片',
      label: '外接硬碟 ReadOnly',
      exists: true,
      writable: false,
      freeBytes: 1000,
    };

    expect(storageStatusText(defLoc)).toBe('可寫入');
    expect(storageStatusText(ssdLoc)).toContain('尚未建立');
    expect(storageStatusText(roLoc)).toContain('唯讀');

    const dataDefault: HostSettingsResponse = {
      settings: { recapVideoDir: null },
      current: defLoc,
      suggestions: [defLoc, ssdLoc],
    };
    expect(isSuggestionSelected(defLoc, 0, dataDefault)).toBe(true);
    expect(isSuggestionSelected(ssdLoc, 1, dataDefault)).toBe(false);

    const dataSsd: HostSettingsResponse = {
      settings: { recapVideoDir: ssdLoc.path },
      current: ssdLoc,
      suggestions: [defLoc, ssdLoc],
    };
    expect(isSuggestionSelected(defLoc, 0, dataSsd)).toBe(false);
    expect(isSuggestionSelected(ssdLoc, 1, dataSsd)).toBe(true);
  });
});
