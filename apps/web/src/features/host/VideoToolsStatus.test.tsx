import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { VideoToolsState, VideoToolsStatusResponse } from '@cgel/shared';
import { VideoToolsBlock, videoToolsPollMs } from './VideoToolsStatus.js';

const resp = (status: VideoToolsState, required = true): VideoToolsStatusResponse => ({
  required,
  version: '4.0.551',
  downloadBytes: 7_985_188,
  sourceLabel: 'npm 官方套件庫（registry.npmjs.org）',
  packageUrl: 'https://www.npmjs.com/package/x',
  licenseUrl: 'https://ffmpeg.org/legal.html',
  status,
});
const html = (status: VideoToolsState, compact = false, required = true) =>
  renderToStaticMarkup(<VideoToolsBlock resp={resp(status, required)} compact={compact} busy={false} onRetry={() => {}} />);

describe('VideoToolsBlock', () => {
  it('下載中顯示百分比與進度條', () => {
    const out = html({ state: 'downloading', receivedBytes: 1, totalBytes: 10, percent: 37.4 });
    expect(out).toContain('影片工具下載中 37%');
    expect(out).toContain('role="progressbar"');
    expect(out).not.toContain('重試');
  });

  it('失敗顯示原因與重試', () => {
    const out = html({ state: 'error', message: '下載中斷', next: '請確認網路連線', retryAt: null });
    expect(out).toContain('下載中斷');
    expect(out).toContain('請確認網路連線');
    expect(out).toContain('重試');
  });

  it('設定頁版本一律列出大小、來源與授權連結', () => {
    const out = html({ state: 'ready' });
    expect(out).toContain('已就緒');
    expect(out).toContain('7.6 MB');
    expect(out).toContain('registry.npmjs.org');
    expect(out).toContain('https://ffmpeg.org/legal.html');
  });

  it('活動頁的精簡版就緒時不顯示；不需要工具時一律不顯示', () => {
    expect(html({ state: 'ready' }, true)).toBe('');
    expect(html({ state: 'ready' }, false, false)).toBe('');
  });

  it('還沒好才輪詢；下載中每秒一次', () => {
    expect(videoToolsPollMs(resp({ state: 'downloading', receivedBytes: 0, totalBytes: 1, percent: 0 }))).toBe(1000);
    expect(videoToolsPollMs(resp({ state: 'error', message: 'm', next: 'n', retryAt: null }))).toBe(5000);
    expect(videoToolsPollMs(resp({ state: 'ready' }))).toBeNull();
  });
});
