import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShareLinks } from './ShareLinks.js';

describe('ShareLinks 分享提醒', () => {
  it('在邀請與觀戰連結附近提醒不要分享主機網址', () => {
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
      />,
    );
    expect(html).toContain('把這兩個連結分享出去，不要分享主機網址。');
    expect(html).toContain('車手邀請連結');
    expect(html).toContain('觀戰連結');
    expect(html).toContain('https://your-mac.example.ts.net/join/invite-123');
    expect(html).toContain('https://your-mac.example.ts.net/watch/watch-456');
  });
});
