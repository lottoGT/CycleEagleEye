import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShareLinks } from './ShareLinks.js';

function extractAnchors(html: string): Array<{ href?: string; target?: string; rel?: string; ariaLabel?: string; text: string }> {
  const anchors: Array<{ href?: string; target?: string; rel?: string; ariaLabel?: string; text: string }> = [];
  for (const match of html.matchAll(/<a\s+([^>]+)>([^<]*)<\/a>/g)) {
    const attrs = match[1]!;
    const text = match[2]!;
    const getAttr = (name: string) => attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1];
    anchors.push({
      href: getAttr('href'),
      target: getAttr('target'),
      rel: getAttr('rel'),
      ariaLabel: getAttr('aria-label'),
      text,
    });
  }
  return anchors;
}

describe('ShareLinks 分享提醒與開啟按鈕', () => {
  it('在邀請、觀戰與補給車連結旁提供「開啟」按鈕，且具備正確 href、target="_blank" 與 rel="noopener"', () => {
    const html = renderToStaticMarkup(
      <ShareLinks
        eventId="evt-1"
        endsAt={Date.now() + 3_600_000}
        originOverride="https://your-mac.example.ts.net"
        initialLinks={{
          riderInviteToken: 'invite-123',
          spectatorToken: 'watch-456',
          externalLinksExpireAt: Date.now() + 7 * 86_400_000,
        }}
        initialSupportVehicles={[
          {
            id: 'sup-1',
            name: '補給車 A',
            color: '#f59e0b',
            inviteToken: 'support-789',
            sharing: true,
            lastReportAt: null,
          },
        ]}
      />,
    );
    expect(html).toContain('把這兩個連結分享出去，不要分享主機網址。');
    expect(html).toContain('車手邀請連結');
    expect(html).toContain('觀戰連結');
    expect(html).toContain('補給車 A');

    const openLinks = extractAnchors(html).filter((a) => a.text === '開啟');
    expect(openLinks).toEqual([
      {
        href: 'https://your-mac.example.ts.net/join/invite-123',
        target: '_blank',
        rel: 'noopener',
        ariaLabel: '開啟車手邀請連結',
        text: '開啟',
      },
      {
        href: 'https://your-mac.example.ts.net/watch/watch-456',
        target: '_blank',
        rel: 'noopener',
        ariaLabel: '開啟觀戰連結',
        text: '開啟',
      },
      {
        href: 'https://your-mac.example.ts.net/support#support-789',
        target: '_blank',
        rel: 'noopener',
        ariaLabel: '開啟補給車 A',
        text: '開啟',
      },
    ]);
  });

  it('本機 127.0.0.1 來源時「開啟」按鈕同樣指向本機分享網址', () => {
    const html = renderToStaticMarkup(
      <ShareLinks
        eventId="evt-2"
        endsAt={Date.now() + 3_600_000}
        originOverride="http://127.0.0.1:3960"
        initialLinks={{
          riderInviteToken: 'r-local',
          spectatorToken: 'w-local',
          externalLinksExpireAt: Date.now() + 7 * 86_400_000,
        }}
        initialSupportVehicles={[
          {
            id: 'sup-2',
            name: '補給車 B',
            color: '#38bdf8',
            inviteToken: 's-local',
            sharing: false,
            lastReportAt: null,
          },
        ]}
      />,
    );

    const openLinks = extractAnchors(html).filter((a) => a.text === '開啟');
    expect(openLinks.map((a) => a.href)).toEqual([
      'http://127.0.0.1:3960/join/r-local',
      'http://127.0.0.1:3960/watch/w-local',
      'http://127.0.0.1:3960/support#s-local',
    ]);
    for (const link of openLinks) {
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener');
    }
  });
});
