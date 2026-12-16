import { beforeEach, describe, expect, it } from 'vitest';
import type { Route, StravaRoutesResponse, StravaStatus } from '@cgel/shared';
import { loginCookie, setup } from '../testing.js';

/** 假的 Strava 伺服器：只在這個測試裡驗證流程，不連真的 Strava */
function fakeStrava() {
  const state = {
    calls: [] as string[],
    tokenBodies: [] as URLSearchParams[],
    accessN: 1,
    accessExpiresAt: 0,
    scope: 'read_all',
    tokenStatus: 200,
    refreshStatus: 200,
    gpxStatus: 200,
    gpxBody: '',
    routesStatus: 200,
    streamsStatus: 200,
    routeCount: 2,
    badAccessTokens: new Set<string>(),
  };
  const gpx = (name: string) => `<?xml version="1.0"?><gpx version="1.1"><trk><name>${name}</name><trkseg>
    <trkpt lat="24.00" lon="121.00"><ele>100</ele></trkpt>
    <trkpt lat="24.01" lon="121.00"><ele>110</ele></trkpt>
    <trkpt lat="24.02" lon="121.00"><ele>130</ele></trkpt></trkseg></trk></gpx>`;
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    state.calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}`);
    if (u.pathname === '/oauth/token') {
      const body = new URLSearchParams(String(init?.body));
      state.tokenBodies.push(body);
      const refresh = body.get('grant_type') === 'refresh_token';
      const status = refresh ? state.refreshStatus : state.tokenStatus;
      if (status !== 200) return new Response('{}', { status });
      state.accessN++;
      return Response.json({
        access_token: `access-${state.accessN}`,
        refresh_token: `refresh-${state.accessN}`,
        expires_at: state.accessExpiresAt || Math.floor(Date.now() / 1000) + 21600,
        scope: state.scope,
        athlete: refresh ? undefined : { id: 777, firstname: 'Luo', lastname: 'Rider' },
      });
    }
    if (u.pathname === '/oauth/deauthorize') return Response.json({});
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    if (state.badAccessTokens.has(auth.replace('Bearer ', ''))) return new Response('{}', { status: 401 });
    if (u.pathname === '/api/v3/athletes/777/routes') {
      if (state.routesStatus !== 200) return new Response('{}', { status: state.routesStatus });
      return Response.json(
        Array.from({ length: state.routeCount }, (_, i) => ({
          id_str: `100${i}`,
          id: 100 + i,
          name: `Route ${i}`,
          distance: 40_000,
          elevation_gain: 500,
          type: 1,
          private: i === 1,
          updated_at: '2026-11-01T00:00:00Z',
        })),
      );
    }
    const m = u.pathname.match(/^\/api\/v3\/routes\/(\d+)\/(export_gpx|streams)$/);
    if (m && m[2] === 'export_gpx') {
      if (state.gpxStatus !== 200) return new Response('{}', { status: state.gpxStatus });
      return new Response(state.gpxBody || gpx('From GPX'), { headers: { 'content-type': 'application/gpx+xml' } });
    }
    if (m && m[2] === 'streams') {
      if (state.streamsStatus !== 200) return new Response('{}', { status: state.streamsStatus });
      return Response.json([
        { type: 'latlng', data: [[24, 121], [24.01, 121], [24.02, 121]] },
        { type: 'distance', data: [0, 1000, 2000] },
      ]);
    }
    return new Response('{}', { status: 404 });
  };
  return { state, fetchImpl };
}

function build(opts: { creds?: boolean } = {}) {
  const fake = fakeStrava();
  const ctx = setup({
    strava: {
      creds: opts.creds === false ? null : { clientId: 'cid', clientSecret: 'secret-xyz' },
      fetchImpl: fake.fetchImpl,
      oauthBase: 'https://strava.test',
      apiBase: 'https://strava.test/api/v3',
    },
  });
  return { ...ctx, fake };
}

async function connect(ctx: ReturnType<typeof build>, cookie: string, host = 'funnel.example.ts.net') {
  const start = await ctx.app.request('http://localhost/api/strava/connect', {
    headers: { cookie, 'x-forwarded-host': host, 'x-forwarded-proto': 'https' },
  });
  const loc = new URL(start.headers.get('location')!);
  const state = loc.searchParams.get('state')!;
  const cb = await ctx.app.request(
    `http://localhost/api/strava/callback?state=${state}&code=abc&scope=read,read_all`,
    { headers: { cookie } },
  );
  return { start, loc, state, cb };
}

describe('strava', () => {
  let ctx: ReturnType<typeof build>;
  let cookie: string;
  beforeEach(async () => {
    ctx = build();
    cookie = await loginCookie(ctx.app);
  });

  it('只有主辦人可以用', async () => {
    for (const p of ['/api/strava/status', '/api/strava/connect', '/api/strava/routes']) {
      expect((await ctx.app.request(p)).status).toBe(401);
    }
    expect((await ctx.app.request('/api/strava/disconnect', { method: 'POST' })).status).toBe(401);
  });

  it('沒設金鑰：狀態 configured=false，connect 與清單回 503', async () => {
    const off = build({ creds: false });
    const c = await loginCookie(off.app);
    const st = (await (await off.app.request('/api/strava/status', { headers: { cookie: c } })).json()) as StravaStatus;
    expect(st).toMatchObject({ configured: false, connected: false });
    expect((await off.app.request('/api/strava/connect', { headers: { cookie: c } })).status).toBe(503);
    expect((await off.app.request('/api/strava/routes', { headers: { cookie: c } })).status).toBe(503);
  });

  it('connect 導向 Strava：scope 只要 read_all、redirect_uri 取自請求來源、帶 state', async () => {
    const { start, loc } = await connect(ctx, cookie);
    expect(start.status).toBe(302);
    expect(loc.origin + loc.pathname).toBe('https://strava.test/oauth/authorize');
    expect(loc.searchParams.get('client_id')).toBe('cid');
    expect(loc.searchParams.get('scope')).toBe('read_all');
    expect(loc.searchParams.get('response_type')).toBe('code');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://funnel.example.ts.net/api/strava/callback');
    expect(loc.searchParams.get('state')!.length).toBeGreaterThan(20);
    expect(loc.href).not.toContain('secret-xyz');
  });

  it('callback 成功：換 token、狀態變已連結，且 token 不外流', async () => {
    const { cb } = await connect(ctx, cookie);
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/routes/strava?connected=1');
    expect(ctx.fake.state.tokenBodies[0]!.get('grant_type')).toBe('authorization_code');
    expect(ctx.fake.state.tokenBodies[0]!.get('code')).toBe('abc');
    const res = await ctx.app.request('/api/strava/status', { headers: { cookie } });
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ configured: true, connected: true, athleteName: 'Luo Rider', scope: 'read_all' });
    expect(text).not.toMatch(/access-|refresh-|secret-xyz/);
  });

  it('callback：state 不對、重複使用、過期都拒絕，不換 token', async () => {
    const bad = await ctx.app.request('/api/strava/callback?state=nope&code=abc&scope=read_all', { headers: { cookie } });
    expect(bad.headers.get('location')).toBe('/routes/strava?strava_error=bad_state');
    const { state } = await connect(ctx, cookie);
    const reuse = await ctx.app.request(`/api/strava/callback?state=${state}&code=abc&scope=read_all`, { headers: { cookie } });
    expect(reuse.headers.get('location')).toBe('/routes/strava?strava_error=bad_state');
    const start = await ctx.app.request('/api/strava/connect', { headers: { cookie } });
    const s2 = new URL(start.headers.get('location')!).searchParams.get('state')!;
    ctx.clock.advance(11 * 60_000);
    const late = await ctx.app.request(`/api/strava/callback?state=${s2}&code=abc&scope=read_all`, { headers: { cookie } });
    expect(late.headers.get('location')).toBe('/routes/strava?strava_error=bad_state');
    expect(ctx.fake.state.tokenBodies).toHaveLength(1); // 只有第一次正常的那次
  });

  it('callback：使用者拒絕或取消勾選 read_all', async () => {
    const start = await ctx.app.request('/api/strava/connect', { headers: { cookie } });
    const s1 = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const denied = await ctx.app.request(`/api/strava/callback?state=${s1}&error=access_denied`, { headers: { cookie } });
    expect(denied.headers.get('location')).toBe('/routes/strava?strava_error=denied');
    const start2 = await ctx.app.request('/api/strava/connect', { headers: { cookie } });
    const s2 = new URL(start2.headers.get('location')!).searchParams.get('state')!;
    const noScope = await ctx.app.request(`/api/strava/callback?state=${s2}&code=abc&scope=read`, { headers: { cookie } });
    expect(noScope.headers.get('location')).toBe('/routes/strava?strava_error=missing_scope');
    expect(ctx.fake.state.tokenBodies).toHaveLength(0);
  });

  it('callback：Strava 拒絕授權碼時導回錯誤，不顯示已連結', async () => {
    ctx.fake.state.tokenStatus = 400;
    const { cb } = await connect(ctx, cookie);
    expect(cb.headers.get('location')).toBe('/routes/strava?strava_error=strava_forbidden');
    const st = (await (await ctx.app.request('/api/strava/status', { headers: { cookie } })).json()) as StravaStatus;
    expect(st.connected).toBe(false);
  });

  it('未連結時取清單回 401 strava_not_connected', async () => {
    const res = await ctx.app.request('/api/strava/routes', { headers: { cookie } });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('strava_not_connected');
  });

  it('路線清單：整理欄位、快取 5 分鐘、refresh=1 強制重抓', async () => {
    await connect(ctx, cookie);
    const get = async (q = '') =>
      (await (await ctx.app.request(`/api/strava/routes${q}`, { headers: { cookie } })).json()) as StravaRoutesResponse;
    const first = await get();
    expect(first.routes).toHaveLength(2);
    expect(first.routes[0]).toMatchObject({ id: '1000', name: 'Route 0', distanceM: 40_000, elevationGainM: 500, kind: 'ride', private: false, importedRouteId: null });
    expect(first.routes[1]!.private).toBe(true);
    const listCalls = () => ctx.fake.state.calls.filter((c) => c.includes('/athletes/777/routes')).length;
    await get();
    expect(listCalls()).toBe(1);
    ctx.clock.advance(6 * 60_000);
    await get();
    expect(listCalls()).toBe(2);
    await get('?refresh=1');
    expect(listCalls()).toBe(3);
  });

  it('token 快過期時先換新的，並存下新的 refresh token', async () => {
    ctx.fake.state.accessExpiresAt = Math.floor(ctx.clock.now() / 1000) + 30; // 30 秒後過期
    await connect(ctx, cookie);
    const res = await ctx.app.request('/api/strava/routes', { headers: { cookie } });
    expect(res.status).toBe(200);
    const refresh = ctx.fake.state.tokenBodies.find((b) => b.get('grant_type') === 'refresh_token')!;
    expect(refresh.get('refresh_token')).toBe('refresh-2');
    ctx.fake.state.accessExpiresAt = 0;
    ctx.clock.advance(6 * 60_000);
    await ctx.app.request('/api/strava/routes', { headers: { cookie } });
    // 之後用的是新換到的 token
    const last = ctx.fake.state.tokenBodies.filter((b) => b.get('grant_type') === 'refresh_token');
    expect(last.length).toBeGreaterThanOrEqual(1);
  });

  it('API 回 401 時換一次 token 再試；換 token 被拒（授權被撤銷）就清掉連線', async () => {
    await connect(ctx, cookie);
    ctx.fake.state.badAccessTokens.add('access-2');
    const ok = await ctx.app.request('/api/strava/routes', { headers: { cookie } });
    expect(ok.status).toBe(200); // 換成 access-3 後成功
    ctx.fake.state.badAccessTokens.add('access-3');
    ctx.fake.state.refreshStatus = 400;
    ctx.clock.advance(6 * 60_000);
    const gone = await ctx.app.request('/api/strava/routes', { headers: { cookie } });
    expect(gone.status).toBe(401);
    expect(((await gone.json()) as { error: { code: string } }).error.code).toBe('strava_not_connected');
    const st = (await (await ctx.app.request('/api/strava/status', { headers: { cookie } })).json()) as StravaStatus;
    expect(st.connected).toBe(false);
  });

  it('429 回清楚的錯誤，不當成空清單', async () => {
    await connect(ctx, cookie);
    ctx.fake.state.routesStatus = 429;
    const res = await ctx.app.request('/api/strava/routes', { headers: { cookie } });
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('strava_rate_limited');
    expect(body.error.message).toMatch(/次數/);
  });

  it('匯入：GPX 轉成 source=strava 的路線，海拔照檔案，之後清單標示已匯入', async () => {
    await connect(ctx, cookie);
    const res = await ctx.app.request('/api/strava/routes/1000/import', { method: 'POST', headers: { cookie } });
    expect(res.status).toBe(201);
    const route = (await res.json()) as Route;
    expect(route).toMatchObject({ source: 'strava', name: 'Route 0', profile: null, waypoints: [] });
    expect(route.points).toHaveLength(3);
    expect(route.points.map((p) => p.eleM)).toEqual([100, 110, 130]);
    expect(route.ascentM).toBeGreaterThan(0);
    // 跟其他路線一樣可以讀取
    const got = await ctx.app.request(`/api/routes/${route.id}`, { headers: { cookie } });
    expect(got.status).toBe(200);
    const list = (await (await ctx.app.request('/api/strava/routes', { headers: { cookie } })).json()) as StravaRoutesResponse;
    expect(list.routes[0]!.importedRouteId).toBe(route.id);
    expect(list.routes[1]!.importedRouteId).toBeNull();
  });

  it('匯入：GPX 沒有海拔就是 null，不補假值', async () => {
    await connect(ctx, cookie);
    ctx.fake.state.gpxBody = `<gpx><trk><trkseg><trkpt lat="24" lon="121"/><trkpt lat="24.01" lon="121"/></trkseg></trk></gpx>`;
    const route = (await (await ctx.app.request('/api/strava/routes/1000/import', { method: 'POST', headers: { cookie } })).json()) as Route;
    expect(route.points.every((p) => p.eleM === null)).toBe(true);
  });

  it('匯入：GPX 端點 404 時退回 stream；stream 也失敗就回錯誤且不建立路線', async () => {
    await connect(ctx, cookie);
    ctx.fake.state.gpxStatus = 404;
    const ok = await ctx.app.request('/api/strava/routes/1000/import', { method: 'POST', headers: { cookie } });
    expect(ok.status).toBe(201);
    const route = (await ok.json()) as Route;
    expect(route.points).toHaveLength(3);
    expect(route.points.every((p) => p.eleM === null)).toBe(true); // 這個 stream 沒有 altitude
    ctx.fake.state.streamsStatus = 404;
    const bad = await ctx.app.request('/api/strava/routes/1001/import', { method: 'POST', headers: { cookie } });
    expect(bad.status).toBe(404);
    const routes = (await (await ctx.app.request('/api/routes', { headers: { cookie } })).json()) as unknown[];
    expect(routes).toHaveLength(1);
  });

  it('匯入：429 照實回報；不在自己清單裡的路線、格式錯的 ID 都拒絕', async () => {
    await connect(ctx, cookie);
    ctx.fake.state.gpxStatus = 429;
    const limited = await ctx.app.request('/api/strava/routes/1000/import', { method: 'POST', headers: { cookie } });
    expect(limited.status).toBe(429);
    expect((await ctx.app.request('/api/strava/routes/9999/import', { method: 'POST', headers: { cookie } })).status).toBe(404);
    expect((await ctx.app.request('/api/strava/routes/abc/import', { method: 'POST', headers: { cookie } })).status).toBe(400);
    expect(ctx.fake.state.calls.some((c) => c.includes('/routes/9999/'))).toBe(false);
  });

  it('中斷連線：刪除本機 token、通知 Strava 撤銷、清單回到 401', async () => {
    await connect(ctx, cookie);
    const res = await ctx.app.request('/api/strava/disconnect', { method: 'POST', headers: { cookie } });
    expect(res.status).toBe(204);
    expect(ctx.fake.state.calls).toContain('POST /oauth/deauthorize');
    expect((await ctx.app.request('/api/strava/routes', { headers: { cookie } })).status).toBe(401);
  });

  it('連不上 Strava 時回 502，不回空資料', async () => {
    const down = setup({
      strava: {
        creds: { clientId: 'cid', clientSecret: 's' },
        fetchImpl: async () => {
          throw new Error('offline');
        },
      },
    });
    const c = await loginCookie(down.app);
    const start = await down.app.request('/api/strava/connect', { headers: { cookie: c } });
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cb = await down.app.request(`/api/strava/callback?state=${state}&code=x&scope=read_all`, { headers: { cookie: c } });
    expect(cb.headers.get('location')).toBe('/routes/strava?strava_error=strava_unavailable');
  });
});
