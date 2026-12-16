import { setup } from '../testing.js';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { API, type ResolveMapLinkResponse } from '@cgel/shared';
import { startHostSession } from '../auth/hostSession.js';
import { createPlacesApp, createPlaceSearch } from './index.js';
import { createMapLinkResolver, MapLinkError, parseGoogleMapsUrl, validateGoogleMapsUrl } from './mapLink.js';

function expectMapError(fn: () => unknown, status: number, code: string) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(MapLinkError);
  expect((caught as MapLinkError).status).toBe(status);
  expect((caught as MapLinkError).code).toBe(code);
  return caught as MapLinkError;
}

describe('validateGoogleMapsUrl (allowlist & SSRF protection)', () => {
  it('accepts allowlisted Google Maps hosts over https', () => {
    const okUrls = [
      'https://maps.app.goo.gl/AbCdEf123',
      'https://goo.gl/maps/XyZ789',
      'https://google.com/maps/place/Wuling/@24.1371,121.2758,17z',
      'https://www.google.com/maps/dir/A/B',
      'https://www.google.com.tw/maps/place/7-ELEVEN/@24.23,120.56,17z',
      'https://www.google.co.jp/maps/place/Tokyo/@35.68,139.76,17z',
      'https://www.google.de/maps?q=24.1,121.2',
      'https://maps.google.com/?q=24.1371,121.2758',
      'https://maps.google.com.tw/maps?q=24.1371,121.2758',
    ];
    for (const u of okUrls) {
      expect(validateGoogleMapsUrl(u).href).toMatch(/^https:\/\//);
    }
  });

  it('rejects non-https protocols', () => {
    for (const u of [
      'http://maps.app.goo.gl/AbCdEf123',
      'http://www.google.com/maps/place/Foo/@24.1,121.2,17z',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ]) {
      expectMapError(() => validateGoogleMapsUrl(u), 400, 'unsupported_link');
    }
  });

  it('rejects credentials and explicit ports', () => {
    for (const u of [
      'https://user:pass@www.google.com/maps/place/Foo/@24.1,121.2,17z',
      'https://user@maps.app.goo.gl/abc',
      'https://www.google.com:8443/maps/place/Foo/@24.1,121.2,17z',
      'https://www.google.com:443/maps/place/Foo/@24.1,121.2,17z',
      'https://maps.google.com:8080/?q=24.1,121.2',
    ]) {
      expectMapError(() => validateGoogleMapsUrl(u), 400, 'unsupported_link');
    }
  });

  it('rejects hosts outside allowlist and disallowed paths', () => {
    for (const u of [
      'https://evil.com/maps/place/Foo',
      'https://maps.app.goo.gl.evil.com/abc',
      'https://www.google.com.evil.com/maps/place/Foo',
      'https://127.0.0.1/maps/place/Foo',
      'https://localhost/maps/place/Foo',
      'https://[::1]/maps/place/Foo',
      'https://goo.gl/not-maps',
      'https://goo.gl/maps/',
      'https://maps.app.goo.gl/',
      'https://www.google.com/search?q=7-eleven',
      'https://www.google.com/mapsfoo/bar',
      'https://www.google.com/maps/../search?q=1',
      'https://www.google.com./maps/place/Foo',
      'not a url',
    ]) {
      const err = expectMapError(() => validateGoogleMapsUrl(u), 400, 'unsupported_link');
      expect(err.message).toBe('請貼 Google 地圖的分享連結');
    }
  });
});

describe('parseGoogleMapsUrl', () => {
  it('parses /maps/place preferring !3d!4d over @lat,lng and decodes name', () => {
    const url =
      'https://www.google.com/maps/place/7-ELEVEN+%E6%B2%99%E7%94%B0%E9%96%80%E5%B8%82/@24.2300,120.5600,17z/data=!3m1!4b1!4m6!3m5!1s0x346915a123456789:0xabcdef!8m2!3d24.23689!4d120.56312!16s%2Fg%2F11abc';
    expect(parseGoogleMapsUrl(url)).toEqual({
      kind: 'place',
      places: [{ name: '7-ELEVEN 沙田門市', address: '', lat: 24.23689, lng: 120.56312, kind: 'google_link' }],
      skipped: [],
    });
  });

  it('falls back to @lat,lng when /maps/place has no !3d!4d', () => {
    const url = 'https://www.google.com.tw/maps/place/%E6%AD%A6%E5%B6%BA/@24.1371,121.2758,15z';
    expect(parseGoogleMapsUrl(url)).toEqual({
      kind: 'place',
      places: [{ name: '武嶺', address: '', lat: 24.1371, lng: 121.2758, kind: 'google_link' }],
      skipped: [],
    });
  });

  it('parses ?q=lat,lng, ?ll=lat,lng, and api=1 ?query=lat,lng', () => {
    expect(parseGoogleMapsUrl('https://maps.google.com/?q=24.1371,121.2758')).toEqual({
      kind: 'place',
      places: [{ name: '24.13710, 121.27580', address: '', lat: 24.1371, lng: 121.2758, kind: 'google_link' }],
      skipped: [],
    });

    expect(parseGoogleMapsUrl('https://maps.google.com/?q=24.1371,121.2758(%E6%AD%A6%E5%B6%BA)')).toEqual({
      kind: 'place',
      places: [{ name: '武嶺', address: '', lat: 24.1371, lng: 121.2758, kind: 'google_link' }],
      skipped: [],
    });

    expect(parseGoogleMapsUrl('https://maps.google.com/?ll=24.1371,121.2758')).toEqual({
      kind: 'place',
      places: [{ name: '24.13710, 121.27580', address: '', lat: 24.1371, lng: 121.2758, kind: 'google_link' }],
      skipped: [],
    });

    expect(parseGoogleMapsUrl('https://www.google.com/maps/search/?api=1&query=24.23689,120.56312')).toEqual({
      kind: 'place',
      places: [{ name: '24.23689, 120.56312', address: '', lat: 24.23689, lng: 120.56312, kind: 'google_link' }],
      skipped: [],
    });
  });

  it('rejects ?q= with text only as 422 no_coordinates', () => {
    const err = expectMapError(
      () => parseGoogleMapsUrl('https://maps.google.com/?q=7-ELEVEN+%E6%B2%99%E7%94%B0%E9%96%80%E5%B8%82'),
      422,
      'no_coordinates',
    );
    expect(err.message).toBe('這個連結沒有座標，請在 Google 地圖按『分享』複製連結');
  });

  it('parses /maps/dir with 3 segments including "我的位置" skipped via protobuf !1m alignment', () => {
    const url =
      'https://www.google.com/maps/dir/%E6%88%91%E7%9A%84%E4%BD%8D%E7%BD%AE/%E5%8F%B0%E4%B8%AD%E8%BB%8A%E7%AB%99/%E9%AB%98%E7%BE%8E%E6%BF%95%E5%9C%B0/@24.22,120.61,12z/data=!3m1!4b1!4m15!4m14!1m0!1m5!1m1!1s0x34693d68cf62e061:0x7091dd73273f6236!2m2!1d120.6868!2d24.1368!1m5!1m1!1s0x3469103f11111111:0x22222222!2m2!1d120.5448!2d24.3119!3e0';
    expect(parseGoogleMapsUrl(url)).toEqual({
      kind: 'directions',
      places: [
        { name: '台中車站', address: '', lat: 24.1368, lng: 120.6868, kind: 'google_link' },
        { name: '高美濕地', address: '', lat: 24.3119, lng: 120.5448, kind: 'google_link' },
      ],
      skipped: ['我的位置'],
    });
  });

  it('parses /maps/dir with mixed lat,lng and named segments, plus empty segment skipped', () => {
    const url =
      'https://www.google.com/maps/dir//24.1368,120.6868/%E6%B8%85%E6%B0%B4%E7%B4%AB%E9%9B%B2%E5%B7%96/%E9%AB%98%E7%BE%8E%E6%BF%95%E5%9C%B0/data=!1d120.5792!2d24.2704!1d120.5448!2d24.3119';
    expect(parseGoogleMapsUrl(url)).toEqual({
      kind: 'directions',
      places: [
        { name: '24.13680, 120.68680', address: '', lat: 24.1368, lng: 120.6868, kind: 'google_link' },
        { name: '清水紫雲巖', address: '', lat: 24.2704, lng: 120.5792, kind: 'google_link' },
        { name: '高美濕地', address: '', lat: 24.3119, lng: 120.5448, kind: 'google_link' },
      ],
      skipped: ['未指定地點'],
    });
  });

  it('parses api=1 directions keeping lat,lng and skipping text stops', () => {
    const url =
      'https://www.google.com/maps/dir/?api=1&origin=24.1368,120.6868&waypoints=24.2704,120.5792|%E6%B8%85%E6%B0%B4%E7%81%AB%E8%BB%8A%E7%AB%99&destination=24.3119,120.5448';
    expect(parseGoogleMapsUrl(url)).toEqual({
      kind: 'directions',
      places: [
        { name: '24.13680, 120.68680', address: '', lat: 24.1368, lng: 120.6868, kind: 'google_link' },
        { name: '24.27040, 120.57920', address: '', lat: 24.2704, lng: 120.5792, kind: 'google_link' },
        { name: '24.31190, 120.54480', address: '', lat: 24.3119, lng: 120.5448, kind: 'google_link' },
      ],
      skipped: ['清水火車站'],
    });
  });

  it('drops out-of-range coordinates and enforces min 2 / max 30 direction points', () => {
    // Place with out-of-range !3d!4d and no valid @ -> 422
    expectMapError(
      () => parseGoogleMapsUrl('https://www.google.com/maps/place/Bad/data=!3d95.0!4d120.0'),
      422,
      'no_coordinates',
    );
    // Query with out-of-range lng -> 422
    expectMapError(() => parseGoogleMapsUrl('https://maps.google.com/?q=24.1,190.0'), 422, 'no_coordinates');

    // Directions with only 1 valid point -> 422 no_coordinates
    expectMapError(
      () => parseGoogleMapsUrl('https://www.google.com/maps/dir/?api=1&origin=24.1,120.6&destination=%E5%8F%B0%E4%B8%AD'),
      422,
      'no_coordinates',
    );

    // Directions with 31 valid points -> 422 too_many_points
    const pts = Array.from({ length: 31 }, (_, i) => `24.${String(i).padStart(2, '0')},120.6`);
    expectMapError(
      () => parseGoogleMapsUrl(`https://www.google.com/maps/dir/${pts.join('/')}`),
      422,
      'too_many_points',
    );
  });
});

async function hostCookie(): Promise<string> {
  const app = new Hono();
  app.get('/login', (c) => {
    startHostSession(c);
    return c.text('ok');
  });
  const res = await app.request('/login');
  return (res.headers.get('set-cookie') ?? '').split(';')[0] as string;
}

function makeResponse(status: number, headers: Record<string, string> = {}, onCancel?: () => void): Response {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('ignored body'));
    },
    cancel() {
      onCancel?.();
    },
  });
  return new Response(status === 204 ? null : stream, { status, headers });
}

describe('createMapLinkResolver (short URL expansion, SSRF redirect checks & cache)', () => {
  it('expands a 2-hop short URL with manual redirect, generic UA, body.cancel, and 24h cache', async () => {
    let clock = 1_000;
    let cancels = 0;
    const calls: { url: string; redirect?: RequestInit['redirect']; ua?: string }[] = [];
    const finalUrl =
      'https://www.google.com/maps/place/7-ELEVEN+%E6%B2%99%E7%94%B0%E9%96%80%E5%B8%82/@24.2300,120.5600,17z/data=!3m1!4b1!4m6!3m5!1s0x1:0x2!8m2!3d24.23689!4d120.56312';

    const resolver = createMapLinkResolver({
      now: () => clock,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url, redirect: init?.redirect, ua: headers['User-Agent'] });
        if (url === 'https://maps.app.goo.gl/hop0') {
          return makeResponse(302, { location: 'https://goo.gl/maps/hop1' }, () => cancels++);
        }
        if (url === 'https://goo.gl/maps/hop1') {
          return makeResponse(302, { location: finalUrl }, () => cancels++);
        }
        throw new Error(`unexpected fetch: ${url}`);
      },
    });

    const first = await resolver('https://maps.app.goo.gl/hop0');
    expect(first).toEqual({
      kind: 'place',
      places: [{ name: '7-ELEVEN 沙田門市', address: '', lat: 24.23689, lng: 120.56312, kind: 'google_link' }],
      skipped: [],
    });
    // 展開到完整的 Google 地圖網址就停，不再打開那一頁
    expect(calls).toHaveLength(2);
    expect(cancels).toBe(2);
    for (const c of calls) {
      expect(c.redirect).toBe('manual');
      expect(c.ua).toMatch(/^CycleGodEyeLive\//);
      expect(c.ua).not.toMatch(/@|github|http/i);
    }

    // 24 小時內命中快取，不再重打上游
    clock += 23 * 60 * 60 * 1000;
    const cached = await resolver('https://maps.app.goo.gl/hop0');
    expect(cached).toEqual(first);
    expect(calls).toHaveLength(2);

    // 超過 24 小時重新展開
    clock += 2 * 60 * 60 * 1000;
    await resolver('https://maps.app.goo.gl/hop0');
    expect(calls).toHaveLength(4);
  });

  it('blocks redirects to hosts or paths outside allowlist without fetching them', async () => {
    const badTargets = [
      'https://evil.example/steal',
      'http://www.google.com/maps/place/Foo/@24.1,121.2,17z',
      'https://127.0.0.1/maps/place/Foo',
      'https://www.google.com/search?q=not-maps',
      'https://www.google.com:8443/maps/place/Foo',
      '//evil.example/maps',
    ];

    for (const target of badTargets) {
      const fetched: string[] = [];
      const resolver = createMapLinkResolver({
        fetchImpl: async (input) => {
          const url = String(input);
          fetched.push(url);
          if (url === 'https://maps.app.goo.gl/bad') {
            return makeResponse(302, { location: target });
          }
          throw new Error(`SSRF! should never fetch ${url}`);
        },
      });

      await expect(resolver('https://maps.app.goo.gl/bad')).rejects.toMatchObject({
        status: 400,
        code: 'unsupported_link',
      });
      expect(fetched).toEqual(['https://maps.app.goo.gl/bad']);
    }

    // 相對轉址跳出 /maps 路徑（goo.gl/maps/... -> /sorry/index）也要擋掉
    const relFetched: string[] = [];
    const relResolver = createMapLinkResolver({
      fetchImpl: async (input) => {
        const url = String(input);
        relFetched.push(url);
        if (url === 'https://goo.gl/maps/hop') {
          return makeResponse(302, { location: '/sorry/index' });
        }
        throw new Error(`SSRF! should never fetch ${url}`);
      },
    });
    await expect(relResolver('https://goo.gl/maps/hop')).rejects.toMatchObject({
      status: 400,
      code: 'unsupported_link',
    });
    expect(relFetched).toEqual(['https://goo.gl/maps/hop']);
  });

  it('rejects redirect chains exceeding 5 hops and allows exactly 5 hops', async () => {
    const finalUrl = 'https://www.google.com/maps/place/Wuling/@24.1371,121.2758,15z';

    // 5 跳成功
    const okResolver = createMapLinkResolver({
      fetchImpl: async (input) => {
        const url = String(input);
        const m = /hop(\d+)$/.exec(url);
        if (m) {
          const n = Number(m[1]);
          const next = n < 4 ? `https://maps.app.goo.gl/hop${n + 1}` : finalUrl;
          return makeResponse(302, { location: next });
        }
        return makeResponse(200);
      },
    });
    const res = await okResolver('https://maps.app.goo.gl/hop0');
    expect(res.kind).toBe('place');

    // 超過 5 跳失敗（6 次 302）
    const tooManyResolver = createMapLinkResolver({
      fetchImpl: async (input) => {
        const url = String(input);
        const m = /loop(\d+)$/.exec(url);
        const n = m ? Number(m[1]) : 0;
        return makeResponse(302, { location: `https://maps.app.goo.gl/loop${n + 1}` });
      },
    });
    await expect(tooManyResolver('https://maps.app.goo.gl/loop0')).rejects.toMatchObject({
      status: 502,
      code: 'link_unavailable',
    });
  });

  it('returns 502 link_unavailable when upstream fetch fails or returns error status', async () => {
    const netFail = createMapLinkResolver({
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await expect(netFail('https://maps.app.goo.gl/down')).rejects.toMatchObject({
      status: 502,
      code: 'link_unavailable',
    });

    const httpFail = createMapLinkResolver({
      fetchImpl: async () => makeResponse(503),
    });
    await expect(httpFail('https://maps.app.goo.gl/err503')).rejects.toMatchObject({
      status: 502,
      code: 'link_unavailable',
    });
  });

  it('parses full Google Maps URLs directly without calling fetch', async () => {
    let called = 0;
    const resolver = createMapLinkResolver({
      fetchImpl: async () => {
        called++;
        return makeResponse(200);
      },
    });
    const res = await resolver('https://www.google.com/maps/place/Wuling/@24.1371,121.2758,15z');
    expect(res.places[0]).toMatchObject({ name: 'Wuling', lat: 24.1371, lng: 121.2758, kind: 'google_link' });
    expect(called).toBe(0);
  });
});

describe('POST API.resolveMapLink route', () => {
  it('requires host authentication', async () => {
    const app = createPlacesApp(setup().services, createPlaceSearch(), createMapLinkResolver());
    const res = await app.request(API.resolveMapLink, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.google.com/maps/place/Wuling/@24.1371,121.2758,15z' }),
    });
    expect(res.status).toBe(401);
  });

  it('resolves valid links and maps errors to proper HTTP statuses', async () => {
    const cookie = await hostCookie();
    const resolver = createMapLinkResolver({
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === 'https://maps.app.goo.gl/ok') {
          return makeResponse(302, {
            location: 'https://www.google.com/maps/place/Wuling/@24.1371,121.2758,15z/data=!8m2!3d24.1372!4d121.2759',
          });
        }
        if (url.startsWith('https://www.google.com/maps/place/Wuling')) {
          return makeResponse(200);
        }
        throw new Error('network error');
      },
    });
    const app = createPlacesApp(setup().services, createPlaceSearch(), resolver);
    const post = (body: unknown) =>
      app.request(API.resolveMapLink, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(body),
      });

    const okRes = await post({ url: 'https://maps.app.goo.gl/ok' });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as ResolveMapLinkResponse;
    expect(okJson).toEqual({
      kind: 'place',
      places: [{ name: 'Wuling', address: '', lat: 24.1372, lng: 121.2759, kind: 'google_link' }],
      skipped: [],
    });

    const badHost = await post({ url: 'https://example.com/maps' });
    expect(badHost.status).toBe(400);
    expect((await badHost.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'unsupported_link', message: '請貼 Google 地圖的分享連結' },
    });

    const noCoords = await post({ url: 'https://maps.google.com/?q=7-ELEVEN' });
    expect(noCoords.status).toBe(422);
    expect((await noCoords.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'no_coordinates' },
    });

    const upstreamFail = await post({ url: 'https://maps.app.goo.gl/fail' });
    expect(upstreamFail.status).toBe(502);
    expect((await upstreamFail.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'link_unavailable' },
    });

    const invalidBody = await post({ url: '' });
    expect(invalidBody.status).toBe(400);
  });
});

