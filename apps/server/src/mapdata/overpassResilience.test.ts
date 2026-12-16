/**
 * 公用 Overpass 暫時失敗的處理：HTML、空白、截斷的 JSON、remark 錯誤都要換站、不快取，
 * 補給點／路名（fetchText）與場景／地圖（fetchJson）走同一套邏輯。全部用假的 fetch，不連真的 Overpass。
 */
import { describe, expect, it } from 'vitest';
import { corridorTiles } from '@cgel/shared';
import { parseOverpassEndpoints } from '../config.js';
import { openDb } from '../db.js';
import { KvCache, UpstreamError, type FetchLike } from './http.js';
import { OVERPASS_ENDPOINTS, OverpassService, validateOverpassBody } from './overpass.js';

const A = 'https://a.test/api/interpreter';
const B = 'https://b.test/api/interpreter';
const C = 'https://c.test/api/interpreter';
const OK_BODY = JSON.stringify({
  elements: [{ type: 'node', id: 7, lat: 24.1, lon: 121.0, tags: { shop: 'convenience', name: '7-ELEVEN 測試門市' } }],
});

type Reply = () => Response;
const ok = () => new Response(OK_BODY, { status: 200, headers: { 'content-type': 'application/json' } });
const html = () => new Response('<!DOCTYPE html><html><body>The server is too busy</body></html>', { status: 200 });
const empty = () => new Response('', { status: 200 });
const truncated = () => new Response(OK_BODY.slice(0, 40), { status: 200 });
const remark = (text: string): Reply => () => new Response(JSON.stringify({ elements: [], remark: text }), { status: 200 });

/** 每個站台一串依序回應；用完就一直回最後一個 */
function service(replies: Record<string, Reply[]>, endpoints = Object.keys(replies)) {
  const hits: string[] = [];
  const counters = new Map<string, number>();
  const fetchImpl: FetchLike = async (url) => {
    hits.push(url);
    const list = replies[url]!;
    const n = counters.get(url) ?? 0;
    counters.set(url, n + 1);
    return list[Math.min(n, list.length - 1)]!();
  };
  const cache = new KvCache(openDb(':memory:'));
  const svc = new OverpassService({ fetchImpl, cache, endpoints, sleep: async () => undefined });
  return { svc, hits, cache };
}

describe('回應分類：暫時失敗換下一台', () => {
  for (const [name, bad] of [
    ['HTML 錯誤頁', html],
    ['空白回應', empty],
    ['截斷的 JSON', truncated],
    ['remark: runtime error', remark('runtime error: Query timed out in "query" at line 1')],
    ['remark: rate_limited', remark('Rate limited, too many requests')],
    ['HTTP 429', () => new Response('slow down', { status: 429 })],
  ] as const) {
    it(`fetchJson 遇到「${name}」換站，下一台正常就成功`, async () => {
      const { svc, hits } = service({ [A]: [bad], [B]: [ok] });
      const data = await svc.fetchJson<{ elements: unknown[]; remark?: string }>('q');
      expect(data.elements).toHaveLength(1);
      expect(hits).toEqual([A, B]);
    });

    it(`fetchText（補給點與路名用）遇到「${name}」也換站`, async () => {
      const { svc, hits } = service({ [A]: [bad], [B]: [ok] });
      const text = await svc.fetchText('q');
      expect(JSON.parse(text).elements).toHaveLength(1);
      expect(hits).toEqual([A, B]);
    });
  }

  it('記住上一台成功的站，下一次直接從它開始', async () => {
    const { svc, hits } = service({ [A]: [html], [B]: [ok] });
    await svc.fetchJson('q');
    hits.length = 0;
    await svc.fetchJson('q');
    expect(hits).toEqual([B]);
  });

  it('全部站台都失敗：每台各試兩輪後丟錯，錯誤訊息說明是回網頁', async () => {
    const { svc, hits } = service({ [A]: [html], [B]: [truncated], [C]: [empty] });
    await expect(svc.fetchJson('q')).rejects.toThrow(/網頁|JSON|空/);
    expect(hits).toEqual([A, B, C, A, B, C]);
    expect(svc.failureSummary()).toMatch(/回應格式錯誤/);
  });

  it('HTTP 400（查詢本身有問題）不換站', async () => {
    const { svc, hits } = service({ [A]: [() => new Response('bad query', { status: 400 })], [B]: [ok] });
    await expect(svc.fetchJson('q')).rejects.toBeInstanceOf(UpstreamError);
    expect(hits).toEqual([A]);
  });
});

describe('暫時失敗不快取', () => {
  const points = [
    { lat: 24.1, lng: 121.0 },
    { lat: 24.11, lng: 121.01 },
  ];

  it('補給點：全部站台回 HTML → 這些格子沒有快取、狀態 error；之後站台恢復就補齊', async () => {
    let healthy = false;
    const { svc, cache } = service({ [A]: [() => (healthy ? ok() : html())], [B]: [() => (healthy ? ok() : remark('runtime error')())] });
    const first = await svc.placesAlong(points, 500);
    expect(first.status.state).toBe('error');
    expect(first.places).toEqual([]);
    for (const t of corridorTiles(points, 500, 0.05)) expect(cache.get(`overpass:v3:${t.key}`)).toBeNull();

    healthy = true;
    const second = await svc.placesAlong(points, 500);
    expect(second.status.state).toBe('ok');
    expect(second.places.length).toBeGreaterThan(0);
  });
});

describe('validateOverpassBody', () => {
  it('完整的 JSON 通過', () => {
    expect(validateOverpassBody('{"elements":[]}').elements).toEqual([]);
  });
  it('沒有 elements、不是物件、remark 有錯誤都丟 UpstreamError', () => {
    expect(() => validateOverpassBody('{}')).toThrow(UpstreamError);
    expect(() => validateOverpassBody('[]')).toThrow(UpstreamError);
    expect(() => validateOverpassBody('null')).toThrow(UpstreamError);
    expect(() => validateOverpassBody('{"elements":[],"remark":"runtime error: out of memory"}')).toThrow(UpstreamError);
  });
  it('remark 只是一般說明（例如資料時間）不算失敗', () => {
    expect(() => validateOverpassBody('{"elements":[],"remark":"data is from 2026-12-01"}')).not.toThrow();
  });
});

describe('站台清單', () => {
  it('預設至少有三台公用站，都是 https，沒有重複', () => {
    expect(OVERPASS_ENDPOINTS.length).toBeGreaterThanOrEqual(3);
    expect(new Set(OVERPASS_ENDPOINTS).size).toBe(OVERPASS_ENDPOINTS.length);
    for (const u of OVERPASS_ENDPOINTS) expect(u.startsWith('https://')).toBe(true);
  });

  it('OVERPASS_ENDPOINTS 環境變數：逗號或空白分隔，只收 http(s) 網址，沒有有效網址回 null', () => {
    expect(parseOverpassEndpoints(undefined)).toBeNull();
    expect(parseOverpassEndpoints('')).toBeNull();
    expect(parseOverpassEndpoints('not a url, ftp://x.test/y')).toBeNull();
    expect(parseOverpassEndpoints('https://a.test/api/interpreter, https://b.test/api/interpreter\nhttp://127.0.0.1:9/x')).toEqual([
      'https://a.test/api/interpreter',
      'https://b.test/api/interpreter',
      'http://127.0.0.1:9/x',
    ]);
  });
});
