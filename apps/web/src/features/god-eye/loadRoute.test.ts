import { describe, expect, it } from 'vitest';
import { Route } from '@cgel/shared';
import fixture from './fixtures/puli-wuling.json';
import { fetchRoute, RouteLoadError } from './loadRoute.js';

const fakeFetch = (res: Response | Error): typeof fetch =>
  (async () => {
    if (res instanceof Error) throw res;
    return res;
  }) as typeof fetch;

describe('fetchRoute', () => {
  it('404 時丟出錯誤，不改用 fixture', async () => {
    const p = fetchRoute('x', undefined, fakeFetch(new Response('{}', { status: 404 })));
    await expect(p).rejects.toBeInstanceOf(RouteLoadError);
    await expect(p).rejects.toMatchObject({ status: 404 });
  });

  it('未登入時提示主辦人登入', async () => {
    await expect(fetchRoute('x', undefined, fakeFetch(new Response('{}', { status: 401 })))).rejects.toMatchObject({
      status: 401,
    });
  });

  it('網路失敗時丟出錯誤', async () => {
    await expect(fetchRoute('x', undefined, fakeFetch(new TypeError('fetch failed')))).rejects.toMatchObject({
      status: null,
    });
  });

  it('伺服器錯誤時帶出錯誤訊息', async () => {
    const body = JSON.stringify({ error: { code: 'x', message: '壞了' } });
    await expect(fetchRoute('x', undefined, fakeFetch(new Response(body, { status: 500 })))).rejects.toThrow('壞了');
  });

  it('成功時以 schema 驗證', async () => {
    const r = await fetchRoute('x', undefined, fakeFetch(new Response(JSON.stringify(fixture))));
    expect(r.points.length).toBeGreaterThan(1000);
  });
});

describe('開發用 fixture', () => {
  it('符合 Route schema，是有爬升的山路', () => {
    const r = Route.parse(fixture);
    expect(r.distanceM).toBeGreaterThan(40_000);
    expect(r.ascentM).toBeGreaterThan(2000);
    expect(r.points.every((p) => p.eleM !== null)).toBe(true);
  });
});
