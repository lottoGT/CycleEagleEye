import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { HostSettingsResponse, VideoPackStatusResponse } from '@cgel/shared';
import { videoPackView } from './videoPack.js';
import {
  BROWSER_FOLDER_PICKER_HINT,
  FOLDER_INPUT_PLACEHOLDER,
  HostSettingsPanel,
  PACKAGED_VIDEO_DISABLED_TEXT,
} from './HostSettingsPage.js';

const baseData: HostSettingsResponse = {
  settings: { recapVideoDir: null },
  current: {
    path: '/app/data/recap/videos',
    label: '預設（專案 data 資料夾）',
    exists: true,
    writable: true,
    freeBytes: 50_000_000_000,
  },
  suggestions: [
    {
      path: '/app/data/recap/videos',
      label: '預設（專案 data 資料夾）',
      exists: true,
      writable: true,
      freeBytes: 50_000_000_000,
    },
  ],
};

const packBase: VideoPackStatusResponse = {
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

function renderPanel(opts: {
  desktop?: boolean;
  recapVideoFlag?: boolean | null;
  exists?: boolean;
  pack?: VideoPackStatusResponse | null;
  accepted?: boolean;
}) {
  const data: HostSettingsResponse = {
    ...baseData,
    current: { ...baseData.current, exists: opts.exists ?? true },
  };
  return renderToStaticMarkup(
    <HostSettingsPanel
      data={data}
      customPath={data.current.path}
      onCustomPathChange={vi.fn()}
      saving={false}
      picking={false}
      saveError={null}
      savedNotice={null}
      recapVideoFlag={opts.recapVideoFlag ?? true}
      videoPack={
        opts.pack
          ? {
              view: videoPackView(opts.pack),
              licenseUrl: opts.pack.licenseUrl,
              accepted: opts.accepted ?? false,
              onAcceptedChange: vi.fn(),
              busy: false,
              onDownload: vi.fn(),
              onCancel: vi.fn(),
              onRemove: vi.fn(),
            }
          : null
      }
      desktop={
        opts.desktop
          ? {
              pickFolder: vi.fn(),
              revealInFinder: vi.fn(),
            }
          : null
      }
      onSubmit={vi.fn()}
      onApplyDir={vi.fn()}
      onPickFolder={vi.fn()}
      onRevealInFinder={vi.fn()}
    />,
  );
}

describe('HostSettingsPanel', () => {
  it('桌面程式顯示「選擇資料夾…」與「在 Finder 中顯示」，且 placeholder 不含個人硬碟名稱', () => {
    const html = renderPanel({ desktop: true, recapVideoFlag: true });
    expect(html).toContain('選擇資料夾…');
    expect(html).toContain('在 Finder 中顯示');
    expect(html).not.toContain(BROWSER_FOLDER_PICKER_HINT);
    expect(html).toContain(`placeholder="${FOLDER_INPUT_PLACEHOLDER}"`);
    expect(html).not.toContain('AI-SSD');
  });

  it('瀏覽器模式不顯示桌面按鈕，並提示可在桌面程式選資料夾', () => {
    const html = renderPanel({ desktop: false, recapVideoFlag: true });
    expect(html).not.toContain('選擇資料夾…');
    expect(html).not.toContain('在 Finder 中顯示');
    expect(html).toContain(BROWSER_FOLDER_PICKER_HINT);
  });

  it('RECAP_VIDEO_ENABLED=0（recapVideoFlag=false）時顯示安裝包說明並保留位置設定', () => {
    const html = renderPanel({ desktop: true, recapVideoFlag: false });
    expect(html).toContain(PACKAGED_VIDEO_DISABLED_TEXT);
    expect(html).toContain('紀念影片存放位置');
    expect(html).toContain('選擇資料夾…');
  });

  it('套件沒安裝：顯示下載說明、授權提醒與「我了解」，下載鈕在沒勾時是停用的', () => {
    const html = renderPanel({ desktop: true, recapVideoFlag: false, pack: packBase });
    expect(html).toContain('還沒下載影片製作套件');
    expect(html).toContain('約 162 MB');
    expect(html).toContain('只要下載一次');
    expect(html).toContain('我了解');
    expect(html).toContain('remotion.dev/license');
    expect(html).not.toContain('這個版本還不能產生紀念影片');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>下載影片製作套件/);
    const accepted = renderPanel({ desktop: true, recapVideoFlag: false, pack: packBase, accepted: true });
    expect(accepted).not.toMatch(/<button[^>]*disabled[^>]*>下載影片製作套件/);
  });

  it('下載中：進度條與取消，沒有下載鈕', () => {
    const html = renderPanel({
      pack: { ...packBase, status: { state: 'downloading', receivedBytes: 40_000_000, totalBytes: 160_000_000, percent: 25 } },
    });
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('取消下載');
    expect(html).not.toContain('>下載影片製作套件<');
  });

  it('已安裝（內建套件）：顯示「影片製作套件：內建版本 X」、移除與下載更新版套件，不再顯示未開放提示', () => {
    const html = renderPanel({
      recapVideoFlag: true,
      pack: {
        ...packBase,
        installedPackVersion: '1.0.0',
        status: { state: 'installed', packVersion: '1.0.0', remotionVersion: '4.0.547', templateHash: 'abc', installedBytes: 535_000_000 },
      },
    });
    expect(html).toContain('影片製作套件：內建版本 1.0.0');
    expect(html).toContain('移除套件');
    expect(html).toContain('下載更新版套件');
    expect(html).not.toContain('尚未開放');
  });

  it('沒有 Release 更新來源時：顯示停用的下載更新版套件與清楚提示，不影響內建套件使用', () => {
    const html = renderPanel({
      recapVideoFlag: true,
      pack: {
        ...packBase,
        downloadAvailable: false,
        installedPackVersion: '1.0.0',
        status: { state: 'installed', packVersion: '1.0.0', remotionVersion: '4.0.547', templateHash: 'abc', installedBytes: 535_000_000 },
      },
    });
    expect(html).toContain('影片製作套件：內建版本 1.0.0');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>下載更新版套件/);
    expect(html).toContain('內建套件仍可正常使用');
  });

  it('開發模式（本機環境）：顯示「已使用本機環境」，沒有下載按鈕', () => {
    const html = renderPanel({ recapVideoFlag: true, pack: { ...packBase, mode: 'local' } });
    expect(html).toContain('已使用本機環境');
    expect(html).not.toContain('>下載影片製作套件<');
    expect(html).not.toContain('type="checkbox"');
  });
});

