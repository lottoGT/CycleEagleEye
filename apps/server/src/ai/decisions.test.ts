import { describe, expect, it } from 'vitest';
import { openDb } from '../db.js';
import { DECISIONS_API_URL, DECISIONS_CACHE_TTL_MS, DecisionsClient } from './decisions.js';

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('DecisionsClient', () => {
  it('一次請求可帶 noul、choice、score 多題並只送一次輸入', async () => {
    const db = openDb(':memory:');
    const requests: Array<{ url: string; headers: RequestInit['headers']; body: Record<string, unknown> }> = [];
    const client = new DecisionsClient({
      apiKey: 'secret-test-key',
      db,
      fetchImpl: async (url, init) => {
        requests.push({
          url,
          headers: init?.headers,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return jsonRes({
          answers: {
            on_route: { type: 'noul', noul: 0.91, confidence: 0.91 },
            category: {
              type: 'choice',
              choice: 'roadwork',
              probabilities: { roadwork: 0.88, closure: 0.12 },
              confidence: 0.88,
            },
            severity: {
              type: 'score',
              score: 1.4,
              legend: { '0': '低', '1': '中', '2': '高' },
              probabilities: { '0': 0.1, '1': 0.4, '2': 0.5 },
              confidence: 0.5,
            },
          },
          usage: { total_input_tokens: 42, total_output_tokens: 0, total_tokens: 42 },
        });
      },
    });

    const res = await client.evaluate({
      input: '台21線 132K+300 邊坡施工單線雙向管制',
      questions: {
        on_route: { type: 'noul', instructions: '是否在路線上？' },
        category: {
          type: 'choice',
          instructions: '屬於哪一類事件？',
          criteria: { roadwork: '施工', closure: '封閉' },
        },
        severity: {
          type: 'score',
          instructions: '嚴重度？',
          criteria: ['低', '中', '高'],
        },
      },
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(DECISIONS_API_URL);
    expect((requests[0]!.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-test-key');
    expect(requests[0]!.body.model).toBe('gemini-decision-1');
    expect(Object.keys(requests[0]!.body.questions as Record<string, unknown>)).toEqual([
      'on_route',
      'category',
      'severity',
    ]);

    expect(res).not.toBeNull();
    expect(res?.cached).toBe(false);
    expect(res?.answers.on_route).toEqual({ type: 'noul', noul: 0.91, confidence: 0.91 });
    expect(res?.answers.category?.type).toBe('choice');
    expect(res?.answers.severity?.type).toBe('score');
  });

  it('KvCache 命中 24 小時內不重覆呼叫 API，過期後再打一次', async () => {
    const db = openDb(':memory:');
    let nowMs = Date.parse('2026-12-07T00:10:00+08:00');
    let calls = 0;

    const client = new DecisionsClient({
      apiKey: 'secret-test-key',
      db,
      now: () => nowMs,
      fetchImpl: async () => {
        calls++;
        return jsonRes({
          answers: {
            on_route: { type: 'noul', noul: 0.85, confidence: 0.85 },
          },
        });
      },
    });

    const req = {
      input: '台8線 114K 落石阻斷',
      questions: { on_route: { type: 'noul' as const, instructions: '是否在路線上？' } },
    };

    const first = await client.evaluate(req);
    expect(first?.cached).toBe(false);
    expect(calls).toBe(1);
    expect(client.dailyUsage().calls).toBe(1);

    // 23 小時後（同一天內）仍命中快取
    nowMs += DECISIONS_CACHE_TTL_MS - 60 * 60_000;
    const second = await client.evaluate(req);
    expect(second?.cached).toBe(true);
    expect(second?.answers.on_route).toEqual({ type: 'noul', noul: 0.85, confidence: 0.85 });
    expect(calls).toBe(1);
    expect(client.dailyUsage().calls).toBe(1);

    // 滿 24 小時過期後重打
    nowMs += 2 * 60 * 60_000;
    const third = await client.evaluate(req);
    expect(third?.cached).toBe(false);
    expect(calls).toBe(2);
    expect(client.dailyUsage().calls).toBe(1);
  });

  it('SQLite 每日上限超過就回 null、寫 log，跨日後重置', async () => {
    const db = openDb(':memory:');
    let nowMs = Date.parse('2026-12-07T23:50:00+08:00');
    let calls = 0;
    const logs: string[] = [];

    const client = new DecisionsClient({
      apiKey: 'secret-test-key',
      db,
      dailyLimit: 2,
      now: () => nowMs,
      onLog: (msg) => logs.push(msg),
      fetchImpl: async () => {
        calls++;
        return jsonRes({
          answers: { q: { type: 'noul', noul: 0.7, confidence: 0.7 } },
        });
      },
    });

    const ask = (n: number) =>
      client.evaluate({
        input: `事件 ${n}`,
        questions: { q: { type: 'noul', instructions: '影響單車嗎？' } },
      });

    expect(await ask(1)).not.toBeNull();
    expect(await ask(2)).not.toBeNull();
    expect(await ask(3)).toBeNull();
    expect(calls).toBe(2);
    expect(logs.some((l) => l.includes('每日呼叫上限') && !l.includes('secret-test-key'))).toBe(true);

    // 跨過台灣時間午夜後重置
    nowMs += 20 * 60_000;
    expect(client.dailyUsage().calls).toBe(0);
    expect(await ask(4)).not.toBeNull();
    expect(calls).toBe(3);
  });

  it('HTTP 錯誤、逾時或格式錯誤都回 null 且不拋例外、log 不含金鑰', async () => {
    const db = openDb(':memory:');
    const logs: string[] = [];
    const apiKey = 'super-secret-gemini-key';

    const failingClient = (fetchImpl: typeof fetch) =>
      new DecisionsClient({
        apiKey,
        db,
        fetchImpl,
        onLog: (m) => logs.push(m),
      });

    // HTTP 500
    const r1 = await failingClient(async () => new Response('boom', { status: 500 })).evaluate({
      input: 'a',
      questions: { q: { type: 'noul', instructions: 'q?' } },
    });
    expect(r1).toBeNull();

    // Timeout
    const r2 = await failingClient(async () => {
      const err = new Error('aborted');
      err.name = 'TimeoutError';
      throw err;
    }).evaluate({
      input: 'b',
      questions: { q: { type: 'noul', instructions: 'q?' } },
    });
    expect(r2).toBeNull();

    // Invalid JSON
    const r3 = await failingClient(async () => jsonRes({ unexpected: true })).evaluate({
      input: 'c',
      questions: { q: { type: 'noul', instructions: 'q?' } },
    });
    expect(r3).toBeNull();

    // 沒有金鑰時完全不呼叫 fetch
    let called = false;
    const r4 = await new DecisionsClient({
      apiKey: '',
      fetchImpl: async () => {
        called = true;
        return jsonRes({});
      },
    }).evaluate({
      input: 'd',
      questions: { q: { type: 'noul', instructions: 'q?' } },
    });
    expect(r4).toBeNull();
    expect(called).toBe(false);

    expect(logs.length).toBeGreaterThanOrEqual(3);
    for (const l of logs) expect(l).not.toContain(apiKey);
  });
});
