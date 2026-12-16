import { describe, expect, it } from 'vitest';
import { createPlaceSearch } from './index.js';

function harness() {
  let clock = 10_000;
  const sleeps: number[] = [];
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const search = createPlaceSearch({
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(
        JSON.stringify([{ lat: '24.1371', lon: '121.2758', name: '武嶺', display_name: '武嶺, 仁愛鄉, 南投縣', type: 'peak' }]),
      );
    },
  });
  return { search, sleeps, requests, tick: (ms: number) => (clock += ms) };
}

describe('place search', () => {
  it('queries Nominatim limited to Taiwan, biased to the map centre, with a generic user agent', async () => {
    const h = harness();
    const results = await h.search('武嶺', { lat: 24.05, lng: 121.17 });
    expect(results).toEqual([{ name: '武嶺', address: '武嶺, 仁愛鄉, 南投縣', lat: 24.1371, lng: 121.2758, kind: 'peak' }]);
    const url = new URL(h.requests[0]!.url);
    expect(url.searchParams.get('countrycodes')).toBe('tw');
    expect(url.searchParams.get('viewbox')).toBeTruthy();
    expect(url.searchParams.get('bounded')).toBe('0');
    const ua = h.requests[0]!.headers['User-Agent']!;
    expect(ua).toMatch(/^CycleGodEyeLive\//);
    expect(ua).not.toMatch(/@|github|http/i);
  });

  it('caches repeated queries', async () => {
    const h = harness();
    await h.search('武嶺', null);
    await h.search('  武嶺 ', null);
    expect(h.requests).toHaveLength(1);
  });

  it('spaces upstream requests at least one second apart', async () => {
    const h = harness();
    await Promise.all([h.search('a', null), h.search('b', null), h.search('c', null)]);
    expect(h.requests).toHaveLength(3);
    expect(h.sleeps).toEqual([1000, 1000]);
  });

  it('answers coordinates locally', async () => {
    const h = harness();
    const [r] = await h.search('24.1, 121.2', null);
    expect(r).toMatchObject({ lat: 24.1, lng: 121.2, kind: 'coordinate' });
    expect(h.requests).toHaveLength(0);
  });
});
