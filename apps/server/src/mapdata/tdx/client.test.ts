import { describe, expect, it } from 'vitest';
import { openDb } from '../../db.js';
import { fakeFetch, jsonResponse } from '../testing.js';
import { TDX_MIN_INTERVAL_MS, TdxClient, TdxQuotaExceededError, buildTdxUrl } from './client.js';

const NOW = Date.parse('2026-12-07T10:00:00+08:00');

function makeClient(opts: {
  db?: ReturnType<typeof openDb>;
  tdx?: { clientId: string; clientSecret: string } | null;
  quota?: Partial<{ monthlyCallLimit: number; monthlyByteLimit: number; warnRatio: number; pauseRatio: number }>;
  minIntervalMs?: number;
  handler?: (url: string, headers: Record<string, string>) => Response;
  tokenExpiresIn?: number;
} = {}) {
  let now = NOW;
  const sleeps: number[] = [];
  const warnings: string[] = [];
  let tokenCount = 0;
  const fake = fakeFetch({
    'https://tdx.transportdata.tw/auth/': () => {
      tokenCount++;
      return jsonResponse(JSON.stringify({ access_token: `tok-${tokenCount}`, expires_in: opts.tokenExpiresIn ?? 86400 }));
    },
    'https://tdx.transportdata.tw/api/basic/': (req) =>
      opts.handler ? opts.handler(req.url, req.headers) : jsonResponse('{"ok":true}'),
  });
  const db = opts.db ?? openDb(':memory:');
  const client = new TdxClient({
    db,
    tdx: opts.tdx === undefined ? { clientId: 'secret-id', clientSecret: 'secret-val' } : opts.tdx,
    quota: opts.quota,
    minIntervalMs: opts.minIntervalMs,
    fetchImpl: fake.fetchImpl,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    onWarn: (m) => warnings.push(m),
  });
  return {
    client,
    db,
    fake,
    sleeps,
    warnings,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('TdxClient', () => {
  it('重用 Token 直到到期前 5 分鐘，且併發取得只打一次登入端點', async () => {
    const h = makeClient({ tokenExpiresIn: 3600 });
    const [t1, t2] = await Promise.all([h.client.accessToken(), h.client.accessToken()]);
    expect(t1).toBe('tok-1');
    expect(t2).toBe('tok-1');
    expect(h.client.stats.tokenRequests).toBe(1);

    // 過了 54 分鐘（距離到期還有 6 分鐘 > 5 分鐘）仍重用
    h.advance(54 * 60_000);
    expect(await h.client.accessToken()).toBe('tok-1');
    expect(h.client.stats.tokenRequests).toBe(1);

    // 再過 2 分鐘（進入到期前 5 分鐘內）重新取得
    h.advance(2 * 60_000);
    expect(await h.client.accessToken()).toBe('tok-2');
    expect(h.client.stats.tokenRequests).toBe(2);
  });

  it('全域節流為 5 次／分鐘（間隔 12.5 秒以上）並依高／中／低優先序排隊', async () => {
    const order: string[] = [];
    const h = makeClient({
      handler: (url) => {
        order.push(new URL(url).pathname.split('/').pop()!);
        return jsonResponse('[]');
      },
    });

    // 第一個低優先立即開始並觸發後續排隊
    const p1 = h.client.getJson('/v2/Road/Traffic/CCTV/City/Taipei', { category: 'cctv' });
    const p2 = h.client.getJson('/v2/Road/Traffic/Live/Highway', { category: 'traffic', priority: 'normal' });
    const p3 = h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts', priority: 'high' });

    await Promise.all([p1, p2, p3]);
    expect(order[0]).toBe('Taipei');
    // 排隊中的高優先道路管制先於中優先車流執行
    expect(order.slice(1)).toEqual(['Highway', 'Highway']);
    expect(h.sleeps).toEqual([TDX_MIN_INTERVAL_MS, TDX_MIN_INTERVAL_MS]);
  });

  it('請求帶 Accept-Encoding: gzip 與 $select/$filter 參數', async () => {
    const h = makeClient();
    await h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', {
      select: ['EventID', 'EventTitle'],
      filter: "Road eq '台21線'",
    });
    const req = h.fake.requests.find((r) => r.url.includes('/LiveEvent/Highway'))!;
    expect(req.headers['accept-encoding']).toBe('gzip');
    expect(req.url).toContain('$select=EventID%2CEventTitle');
    expect(req.url).toContain('$filter=');
    expect(buildTdxUrl('/v2/Test', { select: ['A', 'B'] })).toBe(
      'https://tdx.transportdata.tw/api/basic/v2/Test?$format=JSON&$select=A%2CB',
    );
  });

  it('月配額記錄於 SQLite：超過 80% 警告並寫 log（不含金鑰），超過 95% 暫停非必要查詢並保留 CCTV 與管制', async () => {
    const db = openDb(':memory:');
    const h = makeClient({
      db,
      minIntervalMs: 0,
      quota: { monthlyCallLimit: 10, monthlyByteLimit: 100_000, warnRatio: 0.8, pauseRatio: 0.95 },
    });

    // 打 7 次（70%）無警告
    for (let i = 0; i < 7; i++) {
      await h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts' });
    }
    expect(h.client.quotaStatus()).toMatchObject({ calls: 7, warning: false, paused: false, warningMessage: null });
    expect(h.warnings).toHaveLength(0);

    // 第 8 次達 80% -> 警告並寫一次 log，且不洩漏金鑰
    await h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts' });
    const q8 = h.client.quotaStatus();
    expect(q8).toMatchObject({ calls: 8, warning: true, paused: false });
    expect(q8.warningMessage).toContain('80%');
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).not.toContain('secret-id');
    expect(h.warnings[0]).not.toContain('secret-val');
    expect(h.warnings[0]).not.toContain('tok-1');

    // 第 9 次（90%）不重複刷 log
    await h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts' });
    expect(h.warnings).toHaveLength(1);

    // 第 10 次達 100%（>= 95%）：非必要車流呼叫被暫停，但 CCTV 與管制仍優先保留
    await h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts' });
    expect(h.client.quotaStatus().paused).toBe(true);

    await expect(
      h.client.getJson('/v2/Road/Traffic/Live/Highway', { category: 'traffic', essential: false }),
    ).rejects.toBeInstanceOf(TdxQuotaExceededError);
    expect(h.client.stats.quotaBlocked).toBe(1);

    // CCTV 與 road_alerts 在 >= 95% 仍可使用
    await expect(h.client.getJson('/v2/Road/Traffic/CCTV/City/Taipei', { category: 'cctv' })).resolves.toBeDefined();
    await expect(h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts' })).resolves.toBeDefined();

    // 重新建立 TdxClient 共用同一個 SQLite DB 仍保留當月累計次數
    const h2 = makeClient({
      db,
      minIntervalMs: 0,
      quota: { monthlyCallLimit: 10, monthlyByteLimit: 100_000, warnRatio: 0.8, pauseRatio: 0.95 },
    });
    expect(h2.client.quotaStatus().calls).toBe(12);
    expect(h2.client.quotaStatus().paused).toBe(true);
  });

  it('位元組配額達 80%／95% 同樣觸發警告與暫停', async () => {
    const payload = JSON.stringify({ data: 'x'.repeat(850) }); // ~862 bytes
    const h = makeClient({
      minIntervalMs: 0,
      quota: { monthlyCallLimit: 1000, monthlyByteLimit: 1000, warnRatio: 0.8, pauseRatio: 0.95 },
      handler: () => jsonResponse(payload),
    });

    await h.client.getJson('/v2/Road/Traffic/Live/Highway', { category: 'traffic', essential: false });
    expect(h.client.quotaStatus()).toMatchObject({ warning: true, paused: false });
    expect(h.warnings).toHaveLength(1);

    // 再打一次突破 95% 位元組上限
    await h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts' });
    expect(h.client.quotaStatus().paused).toBe(true);
    await expect(
      h.client.getJson('/v2/Road/Traffic/Live/Highway', { category: 'traffic', essential: false }),
    ).rejects.toBeInstanceOf(TdxQuotaExceededError);
  });

  it('HTTP 401 清除 token 快取、429 觸發退避等待', async () => {
    let call = 0;
    const h = makeClient({
      minIntervalMs: 1000,
      handler: () => {
        call++;
        if (call === 1) return new Response('unauthorized', { status: 401 });
        if (call === 2) return new Response('rate limit', { status: 429 });
        return jsonResponse('{"ok":true}');
      },
    });

    await expect(h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway')).rejects.toThrow(/401/);
    await expect(h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway')).rejects.toThrow(/429/);
    // 401 後應重取 token
    expect(h.client.stats.tokenRequests).toBe(2);
    // 429 後下一次請求應退避 >= 30 秒
    await h.client.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway');
    expect(h.sleeps.some((ms) => ms >= 30_000)).toBe(true);
  });
});
