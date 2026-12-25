import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DesktopUpdateStatus, UpdateStatusResponse } from '@cgel/shared';
import { updateView } from './update.js';
import { UpdateBannerView } from './UpdateUI.js';

const status: DesktopUpdateStatus = {
  currentVersion: '0.1.0',
  autoCheck: true,
  phase: 'idle',
  available: { version: '0.1.1', notes: '<img src=x onerror=alert(1)>', publishedAt: '2026-12-25T00:00:00.000Z', size: 1 },
  lastCheckedAt: 1,
  progress: null,
  error: null,
  manualInstall: null,
};
const actions = { check: async () => {}, install: async () => {}, cancel: async () => {}, setAutoCheck: async () => {} };
const render = (blocked: UpdateStatusResponse['installBlocked'], patch: Partial<DesktopUpdateStatus> = {}, dismissed: string | null = null) =>
  renderToStaticMarkup(
    <UpdateBannerView
      view={updateView({ supported: true, status: { ...status, ...patch }, installBlocked: blocked })!}
      actions={actions}
      dismissed={dismissed}
      onDismiss={() => {}}
    />,
  );

describe('UpdateBannerView', () => {
  it('更新說明只當純文字', () => {
    const html = render(null);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('立即更新');
    expect(html).not.toContain('disabled');
  });
  it('有進行中的活動：按鈕停用並說明', () => {
    const html = render('live_event');
    expect(html).toContain('disabled=""');
    expect(html).toContain('活動結束後才能安裝更新');
  });
  it('按過稍後就收起；沒有新版也沒有錯誤就不顯示', () => {
    expect(render(null, {}, '0.1.1|')).toBe('');
    expect(render(null, { available: null })).toBe('');
  });
});
