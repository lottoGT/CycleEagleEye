import { describe, expect, it } from 'vitest';
import type { VideoPackStatusResponse } from '@cgel/shared';
import {
  canStartVideoPackDownload,
  formatDownloadProgress,
  LOCAL_ENVIRONMENT_TEXT,
  shouldPollVideoPack,
  verifyStepLabel,
  videoPackNotice,
  videoPackView,
} from './videoPack.js';

const base: VideoPackStatusResponse = {
  mode: 'pack',
  platformSupported: true,
  downloadAvailable: true,
  expectedPackVersion: '1.0.0',
  approxDownloadMb: 162,
  licenseSummary: '影片產生使用 Remotion，個人與 3 人以內公司免費，其他情況請看 remotion.dev/license。',
  licenseUrl: 'https://www.remotion.dev/license',
  installedPackVersion: null,
  status: { state: 'not_installed' },
};
const withStatus = (status: VideoPackStatusResponse['status'], extra: Partial<VideoPackStatusResponse> = {}): VideoPackStatusResponse => ({
  ...base,
  ...extra,
  status,
});

describe('videoPackView', () => {
  it('loading and unavailable', () => {
    expect(videoPackView(null).kind).toBe('loading');
    expect(videoPackView(null, true).kind).toBe('unavailable');
    expect(videoPackView(null, true).videoUsable).toBe(false);
  });

  it('local mode says the local environment is used and offers no download', () => {
    const v = videoPackView({ ...base, mode: 'local' });
    expect(v.kind).toBe('local');
    expect(v.title).toBe('已使用本機環境');
    expect(v.lines).toContain(LOCAL_ENVIRONMENT_TEXT);
    expect(v.videoUsable).toBe(true);
    expect(v.actions).toEqual({ download: false, redownload: false, cancel: false, remove: false });
  });

  it('not installed: explains size, fixed style, requires license acknowledgement before download', () => {
    const v = videoPackView(base);
    expect(v.kind).toBe('not_installed');
    expect(v.lines.join('')).toContain('約 162 MB');
    expect(v.lines.join('')).toContain('只要下載一次');
    expect(v.lines.join('')).toContain('教學影片介紹的一樣');
    expect(v.showLicense).toBe(true);
    expect(v.videoUsable).toBe(false);
    expect(canStartVideoPackDownload(v, false, false)).toBe(false);
    expect(canStartVideoPackDownload(v, true, false)).toBe(true);
    expect(canStartVideoPackDownload(v, true, true)).toBe(false);
  });

  it('not installed without a download source: no download button', () => {
    const v = videoPackView({ ...base, downloadAvailable: false });
    expect(v.kind).toBe('no_source');
    expect(v.actions.download).toBe(false);
    expect(v.showLicense).toBe(false);
  });

  it('unsupported platform', () => {
    const v = videoPackView({ ...base, platformSupported: false });
    expect(v.kind).toBe('unsupported');
    expect(v.actions.download).toBe(false);
  });

  it('downloading: progress bar values, cancel only', () => {
    const v = videoPackView(withStatus({ state: 'downloading', receivedBytes: 50_000_000, totalBytes: 200_000_000, percent: 25 }));
    expect(v.kind).toBe('downloading');
    expect(v.progressPercent).toBe(25);
    expect(v.progressLabel).toBe('25%　50.0 MB / 200 MB');
    expect(v.actions).toEqual({ download: false, redownload: false, cancel: true, remove: false });
    const unknown = videoPackView(withStatus({ state: 'downloading', receivedBytes: 1_000_000, totalBytes: null, percent: null }));
    expect(unknown.progressPercent).toBeNull();
    expect(unknown.progressLabel).toBe('已下載 1.00 MB');
  });

  it('verifying shows the step', () => {
    const v = videoPackView(withStatus({ state: 'verifying', step: 'extract' }));
    expect(v.kind).toBe('verifying');
    expect(v.progressLabel).toBe('正在解壓…');
    expect(verifyStepLabel('checksum')).toContain('校驗碼');
    expect(v.actions.cancel).toBe(false);
  });

  it('installed: shows built-in version, offers remove and download update', () => {
    const v = videoPackView(
      withStatus(
        { state: 'installed', packVersion: '1.0.0', remotionVersion: '4.0.547', templateHash: 'abc', installedBytes: 535_000_000 },
        { installedPackVersion: '1.0.0' },
      ),
    );
    expect(v.kind).toBe('installed');
    expect(v.title).toBe('影片製作套件：內建版本 1.0.0');
    expect(v.downloadLabel).toBe('下載更新版套件');
    expect(v.downloadDisabledHint).toBeNull();
    expect(v.videoUsable).toBe(true);
    expect(v.actions).toEqual({ download: false, redownload: true, cancel: false, remove: true });
    expect(v.lines.join('')).toContain('remotion.dev/license');
  });

  it('installed without download source: shows disabled update hint while staying usable', () => {
    const v = videoPackView(
      withStatus(
        { state: 'installed', packVersion: '1.0.0', remotionVersion: '4.0.547', templateHash: 'abc', installedBytes: 535_000_000 },
        { installedPackVersion: '1.0.0', downloadAvailable: false },
      ),
    );
    expect(v.kind).toBe('installed');
    expect(v.title).toBe('影片製作套件：內建版本 1.0.0');
    expect(v.videoUsable).toBe(true);
    expect(v.actions.redownload).toBe(false);
    expect(v.downloadDisabledHint).toContain('內建套件仍可正常使用');
  });

  it('incompatible: red, offers re-download and remove, not usable', () => {
    const v = videoPackView(withStatus({ state: 'incompatible', packVersion: '0.9.0', reason: '套件 0.9.0 支援 App 0.1.0 以上', next: '請重新下載' }));
    expect(v.tone).toBe('error');
    expect(v.videoUsable).toBe(false);
    expect(v.actions.redownload).toBe(true);
    expect(v.lines).toContain('請重新下載');
  });

  it('error with an old pack still installed: says the old pack still works and stays usable', () => {
    const v = videoPackView(withStatus({ state: 'error', message: '校驗碼不一致', next: '請再試一次' }, { installedPackVersion: '1.0.0' }));
    expect(v.kind).toBe('error');
    expect(v.videoUsable).toBe(true);
    expect(v.lines.join('')).toContain('仍可使用');
    expect(v.actions.redownload).toBe(true);
  });

  it('error without an old pack: offers a plain download again', () => {
    const v = videoPackView(withStatus({ state: 'error', message: '連不上', next: '請檢查網路' }));
    expect(v.videoUsable).toBe(false);
    expect(v.actions.download).toBe(true);
  });
});

describe('videoPackNotice (replaces the fixed "這個版本還不能產生紀念影片" line)', () => {
  it('no notice while loading, when usable, or in local mode', () => {
    expect(videoPackNotice(videoPackView(null), false)).toBeNull();
    expect(videoPackNotice(videoPackView({ ...base, mode: 'local' }), true)).toBeNull();
    const installed = videoPackView(
      withStatus({ state: 'installed', packVersion: '1.0.0', remotionVersion: '4', templateHash: 'x', installedBytes: 1 }, { installedPackVersion: '1.0.0' }),
    );
    expect(videoPackNotice(installed, true)).toBeNull();
  });

  it('shows state-specific text and never the old "這個版本還不能產生紀念影片" wording', () => {
    const states: VideoPackStatusResponse[] = [
      base,
      withStatus({ state: 'downloading', receivedBytes: 1, totalBytes: 2, percent: 50 }),
      withStatus({ state: 'incompatible', packVersion: null, reason: 'r', next: 'n' }),
      withStatus({ state: 'error', message: 'm', next: 'n' }),
      { ...base, platformSupported: false },
      { ...base, downloadAvailable: false },
    ];
    for (const s of states) {
      const n = videoPackNotice(videoPackView(s), false);
      expect(n).not.toBeNull();
      expect(`${n!.title}${n!.text}`).not.toContain('還不能產生紀念影片');
    }
    expect(videoPackNotice(videoPackView(base), false)!.text).toContain('下載影片製作套件');
  });

  it('when the status cannot be read, falls back to the generic flag-based text', () => {
    expect(videoPackNotice(videoPackView(null, true), false)).toMatchObject({ title: '目前版本尚未開放產生紀念影片' });
    expect(videoPackNotice(videoPackView(null, true), true)).toBeNull();
  });
});

describe('shouldPollVideoPack / formatDownloadProgress', () => {
  it('polls only while downloading or verifying', () => {
    expect(shouldPollVideoPack(null)).toBe(false);
    expect(shouldPollVideoPack(base)).toBe(false);
    expect(shouldPollVideoPack(withStatus({ state: 'downloading', receivedBytes: 0, totalBytes: null, percent: null }))).toBe(true);
    expect(shouldPollVideoPack(withStatus({ state: 'verifying', step: 'swap' }))).toBe(true);
  });
  it('formats progress', () => {
    expect(formatDownloadProgress(0, null, null)).toBe('已下載 0 B');
  });
});
