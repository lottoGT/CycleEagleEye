import { describe, expect, it } from 'vitest';
import type { OsmPackState, OsmPackStatusResponse } from '@cgel/shared';
import {
  canStartOsmPackDownload,
  OSM_PACK_LICENSE_ACK_LABEL,
  osmPackVerifyStepLabel,
  osmPackView,
  shouldPollOsmPack,
  staleHintText,
  type OsmPackView,
} from './osmPack.js';

function resp(status: OsmPackState, over: Partial<OsmPackStatusResponse> = {}): OsmPackStatusResponse {
  return {
    mode: 'pack',
    downloadAvailable: true,
    approxDownloadMb: 150,
    licenseSummary: '地圖資料 © OpenStreetMap contributors，ODbL 授權',
    licenseUrl: 'https://www.openstreetmap.org/copyright',
    installedDataDate: null,
    dataStale: false,
    status,
    ...over,
  };
}

describe('osmPackView：讀取中與讀不到', () => {
  it('沒回應且沒失敗是 loading', () => {
    const v = osmPackView(null);
    expect(v.kind).toBe('loading');
    expect(v.mapUsable).toBe(false);
  });

  it('沒回應且失敗是 unavailable', () => {
    const v = osmPackView(null, true);
    expect(v.kind).toBe('unavailable');
    expect(v.lines[0]).toContain('無法讀取');
  });

  it('開發模式（local）顯示本機環境說明，地圖可用', () => {
    const v = osmPackView(resp({ state: 'not_installed' }, { mode: 'local', downloadAvailable: false }));
    expect(v.kind).toBe('local');
    expect(v.mapUsable).toBe(true);
    expect(v.actions).toEqual({ download: false, redownload: false, cancel: false, remove: false });
  });
});

describe('osmPackView：還沒下載', () => {
  it('可以下載時顯示大小與授權勾選', () => {
    const v = osmPackView(resp({ state: 'not_installed' }));
    expect(v.kind).toBe('not_installed');
    expect(v.lines.join()).toContain('約 150 MB');
    expect(v.showLicense).toBe(true);
    expect(v.actions.download).toBe(true);
    expect(v.mapUsable).toBe(false);
  });

  it('沒有下載來源時給替代說明，不能按下載', () => {
    const v = osmPackView(resp({ state: 'not_installed' }, { downloadAvailable: false }));
    expect(v.kind).toBe('no_source');
    expect(v.lines.join()).toContain('沒有記錄資料的下載位置');
    expect(v.actions.download).toBe(false);
    expect(v.showLicense).toBe(false);
  });
});

describe('osmPackView：下載與安裝中', () => {
  it('downloading 有進度、可取消；舊資料仍可用', () => {
    const v = osmPackView(resp(
      { state: 'downloading', receivedBytes: 50 * 1024 * 1024, totalBytes: 150 * 1024 * 1024, percent: 33.3 },
      { installedDataDate: '2026-06-01' },
    ));
    expect(v.kind).toBe('downloading');
    expect(v.progressPercent).toBeCloseTo(33.3);
    expect(v.progressLabel).toContain('33%');
    expect(v.mapUsable).toBe(true);
    expect(v.actions.cancel).toBe(true);
  });

  it('server 沒給總量大小時進度條是不確定的', () => {
    const v = osmPackView(resp({ state: 'downloading', receivedBytes: 1024, totalBytes: null, percent: null }));
    expect(v.progressPercent).toBeNull();
    expect(v.progressLabel).toBe('已下載 1.02 KB');
  });

  it('verifying 顯示步驟文字', () => {
    for (const [step, label] of [
      ['checksum', '校驗碼'],
      ['extract', '解壓'],
      ['manifest', '驗證資料內容'],
      ['swap', '換上新地圖'],
    ] as const) {
      const v = osmPackView(resp({ state: 'verifying', step }));
      expect(v.kind).toBe('verifying');
      expect(v.progressLabel).toContain(label);
      expect(osmPackVerifyStepLabel(step)).toBe(v.progressLabel);
    }
  });

  it('installing 是短暫狀態，仍顯示進度區塊', () => {
    const v = osmPackView(resp({ state: 'installing' }));
    expect(v.kind).toBe('installing');
    expect(v.progressLabel).toBe('正在安裝…');
  });
});

describe('osmPackView：已安裝', () => {
  const installed = { state: 'installed', dataDate: '2026-11-29', installedBytes: 400 * 1024 * 1024 } as const;

  it('正常顯示資料日期與大小，可重新下載與移除', () => {
    const v = osmPackView(resp(installed, { installedDataDate: '2026-11-29' }));
    expect(v.kind).toBe('installed');
    expect(v.title).toContain('2026-11-29');
    expect(v.lines.join()).toContain('419 MB');
    expect(v.tone).toBe('ok');
    expect(v.mapUsable).toBe(true);
    expect(v.actions.redownload).toBe(true);
    expect(v.actions.remove).toBe(true);
  });

  it('資料過舊時提示有新版，但不自動下載', () => {
    const v = osmPackView(resp(installed, { installedDataDate: '2026-11-29', dataStale: true }));
    expect(v.kind).toBe('stale');
    expect(v.tone).toBe('info');
    expect(v.lines.join()).toContain(staleHintText());
    expect(v.actions.redownload).toBe(true);
  });
});

describe('osmPackView：無法使用與失敗', () => {
  it('incompatible 顯示原因與下一步，不能再用', () => {
    const v = osmPackView(resp({ state: 'incompatible', reason: '資料庫格式版本不符', next: '請更新 App' }));
    expect(v.kind).toBe('incompatible');
    expect(v.tone).toBe('error');
    expect(v.lines).toEqual(['資料庫格式版本不符', '請更新 App']);
    expect(v.mapUsable).toBe(false);
  });

  it('error 時舊資料仍可用，按鈕視情況給重新下載', () => {
    const withOld = osmPackView(resp(
      { state: 'error', message: '下載中斷', next: '請重試' },
      { installedDataDate: '2026-06-01' },
    ));
    expect(withOld.kind).toBe('error');
    expect(withOld.mapUsable).toBe(true);
    expect(withOld.lines.join()).toContain('2026-06-01');
    expect(withOld.actions.redownload).toBe(true);
    expect(withOld.actions.download).toBe(false);

    const withoutOld = osmPackView(resp({ state: 'error', message: '下載中斷', next: '請重試' }));
    expect(withoutOld.mapUsable).toBe(false);
    expect(withoutOld.actions.download).toBe(true);
    expect(withoutOld.actions.redownload).toBe(false);
  });
});

describe('輪詢與按鈕邏輯', () => {
  it('只有下載、驗證、安裝中要輪詢', () => {
    expect(shouldPollOsmPack(null)).toBe(false);
    expect(shouldPollOsmPack(resp({ state: 'not_installed' }))).toBe(false);
    expect(shouldPollOsmPack(resp({ state: 'installed', dataDate: '2026-11-29', installedBytes: 1 }))).toBe(false);
    expect(shouldPollOsmPack(resp({ state: 'downloading', receivedBytes: 0, totalBytes: null, percent: null }))).toBe(true);
    expect(shouldPollOsmPack(resp({ state: 'verifying', step: 'checksum' }))).toBe(true);
    expect(shouldPollOsmPack(resp({ state: 'installing' }))).toBe(true);
  });

  it('下載按鈕要先勾「我了解」且不在忙碌中', () => {
    const view: OsmPackView = {
      kind: 'not_installed', title: '', lines: [], tone: 'info',
      progressPercent: null, progressLabel: null, mapUsable: false, showLicense: true,
      actions: { download: true, redownload: false, cancel: false, remove: false },
    };
    expect(canStartOsmPackDownload(view, false, false)).toBe(false);
    expect(canStartOsmPackDownload(view, true, true)).toBe(false);
    expect(canStartOsmPackDownload(view, true, false)).toBe(true);
    expect(OSM_PACK_LICENSE_ACK_LABEL).toBe('我了解地圖資料的 ODbL 授權');
  });
});
