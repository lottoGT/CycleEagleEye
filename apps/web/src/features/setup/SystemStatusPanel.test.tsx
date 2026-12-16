import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SystemStatusResponse, TdxQuotaStatus } from '@cgel/shared';
import type { CgelDesktopBridge } from '../host/desktopBridge.js';
import { SystemStatusPanel, SystemStatusStrip } from './SystemStatusPanel.js';

function makeStatus(
  over: Partial<SystemStatusResponse> = {},
  serverOver: Partial<SystemStatusResponse['server']> = {},
): SystemStatusResponse {
  return {
    server: { version: '0.1.0', commit: 'abc1234', port: 3870, startedAt: 1_000_000, mode: 'dev', ...serverOver },
    brouter: 'ok',
    brouterDownloadPercent: null,
    brouterDownloadError: null,
    osmLocal: 'missing',
    tailscale: { state: 'missing', funnelOn: false, publicUrl: null, backendState: null, funnelAllowed: null },
    tdxQuota: null,
    ...over,
  };
}

function makeHook(data: SystemStatusResponse) {
  return {
    state: { kind: 'ready' as const, data, fetchedAt: 1_060_000 },
    refresh: async () => undefined,
    replace: () => undefined,
  };
}

const desktopBridge: CgelDesktopBridge = {
  pickFolder: vi.fn(),
  revealInFinder: vi.fn(),
  retryBrouterDownload: vi.fn().mockResolvedValue({ ok: true }),
};

describe('SystemStatusPanel TDX 用量顯示', () => {
  const makeTdxHook = (tdxQuota: TdxQuotaStatus | null) => makeHook(makeStatus({ tdxQuota }));

  it('80% 顯示黃色（warn）與百分比、次數／MB', () => {
    const html = renderToStaticMarkup(
      <SystemStatusPanel
        desktop={null}
        status={makeTdxHook({
          enabled: true,
          month: '2026-12',
          calls: 3690,
          bytes: 200 * 1024 * 1024,
          callLimit: 4500,
          byteLimit: 450 * 1024 * 1024,
          callRatio: 0.82,
          byteRatio: 200 / 450,
          warnRatio: 0.8,
          pauseRatio: 0.95,
          warning: true,
          paused: false,
          warningMessage: null,
        })}
      />,
    );
    expect(html).toContain('TDX 月用量');
    expect(html).toContain('TDX 本月用量 82%');
    expect(html).toContain('3690/4500 次');
    expect(html).toContain('data-tone="warn"');
  });

  it('95% 顯示紅色（bad）並寫明「已暫停車流更新」', () => {
    const html = renderToStaticMarkup(
      <SystemStatusPanel
        desktop={null}
        status={makeTdxHook({
          enabled: true,
          month: '2026-12',
          calls: 4320,
          bytes: 432 * 1024 * 1024,
          callLimit: 4500,
          byteLimit: 450 * 1024 * 1024,
          callRatio: 0.96,
          byteRatio: 0.96,
          warnRatio: 0.8,
          pauseRatio: 0.95,
          warning: true,
          paused: true,
          warningMessage: null,
        })}
      />,
    );
    expect(html).toContain('TDX 本月用量 96%');
    expect(html).toContain('data-tone="bad"');
    expect(html).toContain('已暫停車流更新');
  });
});

describe('路線引擎下載按鈕與各狀態顯示（設定頁卡片與活動頁狀態列）', () => {
  it('安裝包桌面 App 沒有路網：卡片顯示「下載台灣路網（約 68 MB）」按鈕在說明之前，狀態列旁邊顯示「下載」', () => {
    const data = makeStatus({ brouter: 'missing' }, { mode: 'packaged' });
    const panelHtml = renderToStaticMarkup(<SystemStatusPanel status={makeHook(data)} desktop={desktopBridge} />);
    expect(panelHtml).toContain('沒有路網');
    expect(panelHtml).toContain('下載台灣路網（約 68 MB）');
    expect(panelHtml).toContain('螢幕右上角選單列的 CycleEagleEye 圖示');
    expect(panelHtml).not.toContain('選單列車輪圖示');
    expect(panelHtml.indexOf('下載台灣路網（約 68 MB）')).toBeLessThan(
      panelHtml.indexOf('螢幕右上角選單列的 CycleEagleEye 圖示'),
    );

    const stripHtml = renderToStaticMarkup(<SystemStatusStrip statusOverride={makeHook(data)} desktop={desktopBridge} />);
    expect(stripHtml).toContain('路線引擎');
    expect(stripHtml).toContain('沒有路網');
    expect(stripHtml).toMatch(/<button[^>]*>下載<\/button>/);
  });

  it('下載失敗：卡片顯示「下載失敗」、錯誤原因與下載按鈕，狀態列也顯示「下載」', () => {
    const data = makeStatus({ brouter: 'missing', brouterDownloadError: 'HTTP 503' }, { mode: 'packaged' });
    const panelHtml = renderToStaticMarkup(<SystemStatusPanel status={makeHook(data)} desktop={desktopBridge} />);
    expect(panelHtml).toContain('下載失敗');
    expect(panelHtml).toContain('HTTP 503');
    expect(panelHtml).toContain('下載台灣路網（約 68 MB）');

    const stripHtml = renderToStaticMarkup(<SystemStatusStrip statusOverride={makeHook(data)} desktop={desktopBridge} />);
    expect(stripHtml).toContain('下載失敗');
    expect(stripHtml).toMatch(/<button[^>]*>下載<\/button>/);
  });

  it('下載中：卡片顯示進度條與百分比、沒有下載按鈕；狀態列顯示進度、沒有下載按鈕', () => {
    const data = makeStatus({ brouter: 'downloading', brouterDownloadPercent: 42 }, { mode: 'packaged' });
    const panelHtml = renderToStaticMarkup(<SystemStatusPanel status={makeHook(data)} desktop={desktopBridge} />);
    expect(panelHtml).toContain('路網下載中 42%');
    expect(panelHtml).toContain('role="progressbar"');
    expect(panelHtml).toContain('aria-valuenow="42"');
    expect(panelHtml).toContain('width:42%');
    expect(panelHtml).not.toMatch(/<button[^>]*>下載台灣路網/);

    const stripHtml = renderToStaticMarkup(<SystemStatusStrip statusOverride={makeHook(data)} desktop={desktopBridge} />);
    expect(stripHtml).toContain('路網下載中 42%');
    expect(stripHtml).not.toMatch(/<button[^>]*>下載<\/button>/);
  });

  it('不在桌面 App（npm 版瀏覽器）：按鈕改成文字說明「在終端機執行 npm run brouter:setup」', () => {
    const data = makeStatus({ brouter: 'missing' }, { mode: 'dev' });
    const panelHtml = renderToStaticMarkup(<SystemStatusPanel status={makeHook(data)} desktop={null} />);
    expect(panelHtml).not.toContain('下載台灣路網（約 68 MB）');
    expect(panelHtml).toContain('在終端機執行');
    expect(panelHtml).toContain('npm run brouter:setup');

    const stripHtml = renderToStaticMarkup(<SystemStatusStrip statusOverride={makeHook(data)} desktop={null} />);
    expect(stripHtml).not.toMatch(/<button[^>]*>下載<\/button>/);
    expect(stripHtml).toContain('在終端機執行');
    expect(stripHtml).toContain('npm run brouter:setup');
  });

  it('正常運作時不顯示下載按鈕；外部 BRouter 顯示正常且沿用外部路由引擎、不顯示沒有路網或下載按鈕', () => {
    const data = makeStatus({ brouter: 'ok', brouterExternal: false }, { mode: 'packaged' });
    const panelHtml = renderToStaticMarkup(<SystemStatusPanel status={makeHook(data)} desktop={desktopBridge} />);
    expect(panelHtml).toContain('正常');
    expect(panelHtml).not.toMatch(/<button[^>]*>下載台灣路網/);

    const stripHtml = renderToStaticMarkup(<SystemStatusStrip statusOverride={makeHook(data)} desktop={desktopBridge} />);
    expect(stripHtml).not.toMatch(/<button[^>]*>下載<\/button>/);

    const extData = makeStatus({ brouter: 'ok', brouterExternal: true }, { mode: 'packaged' });
    const extPanelHtml = renderToStaticMarkup(<SystemStatusPanel status={makeHook(extData)} desktop={desktopBridge} />);
    expect(extPanelHtml).toContain('正常');
    expect(extPanelHtml).toContain('沿用外部路由引擎');
    expect(extPanelHtml).not.toContain('沒有路網');
    expect(extPanelHtml).not.toMatch(/<button[^>]*>下載台灣路網/);

    const extStripHtml = renderToStaticMarkup(<SystemStatusStrip statusOverride={makeHook(extData)} desktop={desktopBridge} />);
    expect(extStripHtml).toContain('正常（外部）');
    expect(extStripHtml).not.toContain('沒有路網');
    expect(extStripHtml).not.toMatch(/<button[^>]*>下載<\/button>/);
  });
});
