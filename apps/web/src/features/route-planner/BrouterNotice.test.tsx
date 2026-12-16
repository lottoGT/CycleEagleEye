import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { API, type BrouterRecoveryStatus, type RuntimeMode } from '@cgel/shared';
import { routesApi } from './api.js';
import { BrouterNoticeView } from './BrouterNotice.js';

function notice(state: BrouterRecoveryStatus['state'], mode: RuntimeMode = 'dev', hasBridge = false, hasPlan = false) {
  return renderToStaticMarkup(
    <BrouterNoticeView
      status={{ state, mode, percent: state === 'downloading' ? 38 : null }}
      message="請點選單列圖示重新啟動"
      problem={null}
      hasBridge={hasBridge}
      hasPlan={hasPlan}
      onAction={vi.fn()}
      onRetry={vi.fn()}
      onDismiss={vi.fn()}
    />,
  );
}

describe('編輯器的路由引擎提示', () => {
  it('未啟動、沒路網、找不到 Java 分別顯示一個可執行的處理方式', () => {
    const stopped = notice('stopped');
    expect(stopped).toContain('啟動路由引擎');
    expect(stopped).not.toContain('下載台灣路網');
    expect(stopped).not.toContain('上一條成功的路線已保留');
    expect(notice('stopped', 'dev', false, true)).toContain('上一條成功的路線已保留');
    const missing = notice('missing');
    expect(missing).toContain('>下載台灣路網<');
    expect(missing).not.toContain('>啟動路由引擎<');
    const java = notice('java_missing');
    expect(java).toContain('brew install openjdk@21');
    expect(java).toContain('複製指令');
    expect(java).not.toContain('>啟動路由引擎<');
  });

  it('等待時顯示忙碌與進度，使用外部引擎時不提供本機啟動', () => {
    expect(notice('starting')).toContain('aria-busy="true"');
    expect(notice('downloading')).toContain('下載中 38%');
    expect(notice('running')).toContain('重試路線');
    expect(notice('external')).not.toContain('啟動路由引擎');
  });

  it('桌面程式保留選單列說明，僅在有 bridge 時提供相應按鈕', () => {
    expect(notice('stopped', 'packaged', true)).toContain('請點選單列圖示重新啟動');
    expect(notice('stopped', 'packaged', true)).toContain('>啟動路由引擎<');
    expect(notice('stopped', 'packaged')).not.toContain('>啟動路由引擎<');
    expect(notice('missing', 'packaged', true)).toContain('>下載台灣路網<');
    expect(notice('missing', 'packaged')).not.toContain('>下載台灣路網<');
    expect(notice('missing', 'desktop', true)).toContain('npm run brouter:setup');
  });

  it('npm 操作只送空的 POST 到固定路徑', async () => {
    const fetch = vi.fn(async () => Response.json({ state: 'running', mode: 'dev', percent: null }));
    vi.stubGlobal('fetch', fetch);
    try {
      const { signal } = new AbortController();
      await routesApi.brouterAction('start', signal);
      await routesApi.brouterAction('download', signal);
      for (const path of [API.brouterStart, API.brouterDownload]) {
        expect(fetch).toHaveBeenCalledWith(path, { method: 'POST', credentials: 'same-origin', signal });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
