import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SystemStatusResponse } from '@cgel/shared';
import { externalHostLoginUrl, localHostLoginUrl } from './copy.js';
import { FunnelGuideCard } from './FunnelGuideCard.js';
import { SystemStatusStripView } from './SystemStatusPanel.js';

function makeStatus(overrides: Partial<SystemStatusResponse> = {}): SystemStatusResponse {
  return {
    server: { version: '0.1.0', commit: 'abc1234', port: 3300, startedAt: 1_000_000, mode: 'desktop' },
    brouter: 'ok',
    brouterDownloadPercent: null,
    osmLocal: 'missing',
    tailscale: {
      state: 'ok',
      funnelOn: true,
      publicUrl: 'https://your-mac.example.ts.net',
      backendState: 'Running',
      funnelAllowed: true,
    },
    tdxQuota: null,
    ...overrides,
  };
}

describe('對外網址提醒與主辦人登入網址', () => {
  it('組出本機與外部的主辦人登入網址', () => {
    expect(localHostLoginUrl(3300)).toBe('http://127.0.0.1:3300/host');
    expect(externalHostLoginUrl('https://your-mac.example.ts.net')).toBe('https://your-mac.example.ts.net/host');
    expect(externalHostLoginUrl('https://your-mac.example.ts.net/')).toBe('https://your-mac.example.ts.net/host');
  });

  it('活動頁狀態列顯示不要直接分享提示與本機／外部主辦人登入網址', () => {
    const html = renderToStaticMarkup(
      <SystemStatusStripView
        data={makeStatus()}
        guideOpen={false}
        onToggleGuide={() => undefined}
        onChange={() => undefined}
        refresh={async () => undefined}
      />,
    );
    expect(html).toContain('https://your-mac.example.ts.net');
    expect(html).toContain('這是你主機的網址');
    expect(html).toContain('不要直接分享');
    expect(html).toContain('邀請連結');
    expect(html).toContain('觀戰連結');
    expect(html).toContain('主辦人登入網址');
    expect(html).toContain('http://127.0.0.1:3300/host');
    expect(html).toContain('https://your-mac.example.ts.net/host');
    expect(html).toContain('複製主辦人登入網址');
  });

  it('Funnel 尚未開啟時狀態列仍顯示本機主辦人登入網址', () => {
    const html = renderToStaticMarkup(
      <SystemStatusStripView
        data={makeStatus({
          tailscale: {
            state: 'ok',
            funnelOn: false,
            publicUrl: null,
            backendState: 'Running',
            funnelAllowed: true,
          },
        })}
        guideOpen={false}
        onToggleGuide={() => undefined}
        onChange={() => undefined}
        refresh={async () => undefined}
      />,
    );
    expect(html).toContain('主辦人登入網址');
    expect(html).toContain('http://127.0.0.1:3300/host');
    expect(html).toContain('複製主辦人登入網址');
    expect(html).not.toContain('這是你主機的網址');
  });

  it('Funnel 四步引導完成畫面顯示不要直接分享提示與主辦人登入網址', () => {
    const html = renderToStaticMarkup(
      <FunnelGuideCard
        data={makeStatus()}
        onChange={() => undefined}
        refresh={async () => undefined}
      />,
    );
    expect(html).toContain('https://your-mac.example.ts.net');
    expect(html).toContain('這是你主機的網址');
    expect(html).toContain('不要直接分享');
    expect(html).toContain('https://your-mac.example.ts.net/host');
    expect(html).toContain('複製主辦人登入網址');
    expect(html).not.toContain('車友和親友可以用下面的網址連進來');
  });
});
