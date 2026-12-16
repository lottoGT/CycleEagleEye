import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { startHostSession } from '../auth/hostSession.js';
import { hasForwardedHeaders, isLocalHost, isLocalRequest, localOnly, requireSetupAuth } from './localOnly.js';

describe('localOnly helpers', () => {
  it('accepts localhost, 127.0.0.1, and [::1] with or without port', () => {
    expect(isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('LOCALHOST')).toBe(true);
    expect(isLocalHost('localhost:3300')).toBe(true);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('127.0.0.1:3640')).toBe(true);
    expect(isLocalHost('[::1]')).toBe(true);
    expect(isLocalHost('[::1]:3300')).toBe(true);
  });

  it('rejects non-local hosts, Funnel ts.net hosts, malformed IPv6, and invalid ports', () => {
    expect(isLocalHost('')).toBe(false);
    expect(isLocalHost(null)).toBe(false);
    expect(isLocalHost(undefined)).toBe(false);
    expect(isLocalHost('my-mac.tail1234.ts.net')).toBe(false);
    expect(isLocalHost('my-mac.tail1234.ts.net:443')).toBe(false);
    expect(isLocalHost('localhost.ts.net')).toBe(false);
    expect(isLocalHost('127.0.0.1.evil.test')).toBe(false);
    expect(isLocalHost('127.0.0.2:3300')).toBe(false);
    expect(isLocalHost('192.168.1.5:3300')).toBe(false);
    expect(isLocalHost('0.0.0.0:3300')).toBe(false);
    expect(isLocalHost('::1')).toBe(false);
    expect(isLocalHost('localhost:0')).toBe(false);
    expect(isLocalHost('localhost:70000')).toBe(false);
    expect(isLocalHost('localhost:abc')).toBe(false);
  });

  it('detects forwarding headers regardless of case', () => {
    expect(hasForwardedHeaders(new Headers())).toBe(false);
    expect(hasForwardedHeaders(new Headers({ 'X-Forwarded-For': '203.0.113.10' }))).toBe(true);
    expect(hasForwardedHeaders(new Headers({ Forwarded: 'for=203.0.113.10' }))).toBe(true);
    expect(hasForwardedHeaders(new Headers({ 'X-Forwarded-Host': 'my-mac.ts.net' }))).toBe(true);
    expect(hasForwardedHeaders({ 'X-Forwarded-For': '1.2.3.4' })).toBe(true);
  });

  it('rejects local Host when any forwarding header is present', () => {
    expect(isLocalRequest({ headers: new Headers({ host: 'localhost:3300' }) })).toBe(true);
    expect(isLocalRequest({ headers: new Headers({ host: '[::1]:3300' }) })).toBe(true);
    expect(isLocalRequest({ headers: new Headers({ host: 'localhost:3300', 'x-forwarded-for': '1.2.3.4' }) })).toBe(
      false,
    );
    expect(isLocalRequest({ headers: new Headers({ host: '127.0.0.1:3300', forwarded: 'for=1.2.3.4' }) })).toBe(false);
    expect(
      isLocalRequest({ headers: new Headers({ host: '[::1]:3300', 'x-forwarded-host': 'box.ts.net' }) }),
    ).toBe(false);
    expect(isLocalRequest({ headers: new Headers() })).toBe(false);
  });
});

describe('localOnly & requireSetupAuth middlewares', () => {
  function makeApp(firstRun: () => boolean) {
    const app = new Hono();
    app.post('/_test/login', (c) => {
      startHostSession(c);
      return c.json({ ok: true });
    });
    app.get('/first-run-ok', localOnly, requireSetupAuth(firstRun, { allowFirstRun: true }), (c) =>
      c.json({ ok: true }),
    );
    app.post('/always-host', localOnly, requireSetupAuth(firstRun), (c) => c.json({ ok: true }));
    return app;
  }

  it('blocks ts.net and forwarded requests with 403 setup_local_only', async () => {
    const app = makeApp(() => true);

    const tsRes = await app.request('/first-run-ok', { headers: { host: 'rider.tail99.ts.net' } });
    expect(tsRes.status).toBe(403);
    expect(await tsRes.json()).toMatchObject({ error: { code: 'setup_local_only' } });

    const fwdRes = await app.request('/first-run-ok', {
      headers: { host: 'localhost:3300', 'x-forwarded-for': '203.0.113.5' },
    });
    expect(fwdRes.status).toBe(403);
    expect(await fwdRes.json()).toMatchObject({ error: { code: 'setup_local_only' } });

    const ipv6Res = await app.request('/first-run-ok', { headers: { host: '[::1]:3300' } });
    expect(ipv6Res.status).toBe(200);
  });

  it('allows first-run without login on allowed routes, and requires host cookie afterwards', async () => {
    let first = true;
    const app = makeApp(() => first);

    expect((await app.request('/first-run-ok', { headers: { host: '127.0.0.1:3300' } })).status).toBe(200);
    // 非首次放行的路由（例如 restart / funnel）仍需主辦人登入
    expect((await app.request('/always-host', { method: 'POST', headers: { host: '127.0.0.1:3300' } })).status).toBe(
      401,
    );

    first = false;
    expect((await app.request('/first-run-ok', { headers: { host: '127.0.0.1:3300' } })).status).toBe(401);

    const loginRes = await app.request('/_test/login', { method: 'POST' });
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    expect((await app.request('/first-run-ok', { headers: { host: 'localhost:3300', cookie } })).status).toBe(200);
    expect(
      (await app.request('/always-host', { method: 'POST', headers: { host: 'localhost:3300', cookie } })).status,
    ).toBe(200);
    // 即使帶著主辦人 cookie，從 Funnel 進來還是 403
    const funnelWithCookie = await app.request('/first-run-ok', {
      headers: { host: 'box.ts.net', cookie },
    });
    expect(funnelWithCookie.status).toBe(403);
    expect(await funnelWithCookie.json()).toMatchObject({ error: { code: 'setup_local_only' } });
  });
});
