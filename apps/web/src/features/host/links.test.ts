import { describe, expect, it } from 'vitest';
import { linkReachability, shareOrigin, shareUrls } from './links.js';

describe('share links', () => {
  it('builds rider and spectator URLs from the origin', () => {
    expect(shareUrls('https://mac.tail1.ts.net', { riderInviteToken: 'r1', spectatorToken: 's1' })).toEqual({
      rider: 'https://mac.tail1.ts.net/join/r1',
      spectator: 'https://mac.tail1.ts.net/watch/s1',
    });
  });

  it('flags origins that outsiders cannot reach', () => {
    for (const o of ['http://localhost:5173', 'http://127.0.0.1:3300', 'http://192.168.1.20:3300', 'http://my-mac.local:3300', 'http://100.101.1.2:3300', 'http://[::1]:3300']) {
      expect(linkReachability(o)).toBe('local');
    }
    expect(linkReachability('http://example.com')).toBe('insecure');
    expect(linkReachability('https://my-mac.tail1234.ts.net')).toBe('ok');
  });

  it('本機開啟且 Funnel 有對外網址時，分享連結改用對外網址', () => {
    expect(shareOrigin('http://localhost:3300', 'https://mac.tail1.ts.net/')).toBe('https://mac.tail1.ts.net');
    expect(shareOrigin('http://localhost:3300', null)).toBe('http://localhost:3300');
    expect(shareOrigin('https://mac.tail1.ts.net', 'https://other.ts.net')).toBe('https://mac.tail1.ts.net');
    expect(shareOrigin('http://localhost:3300', 'http://192.168.1.2:3300')).toBe('http://localhost:3300');
  });
});
