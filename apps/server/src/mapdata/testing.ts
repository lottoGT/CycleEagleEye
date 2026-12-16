/** map-data 測試共用：錄下來的樣本、假的外部服務、埔里到武嶺的路線。只給 *.test.ts 用。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Route } from '@cgel/shared';
import type { FetchLike } from './http.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const fixture = (name: string) => fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');

/** 開發用路線（god-eye 工作線的 fixture，BRouter 算出的埔里 → 霧社 → 清境 → 武嶺） */
export function puliWuling(): Route {
  const file = path.resolve(here, '../../../web/src/features/god-eye/fixtures/puli-wuling.json');
  return { ...(JSON.parse(fs.readFileSync(file, 'utf8')) as Route), id: 'puli-wuling' };
}

/** 一張最小的 JPEG（SOI … EOI） */
export const TINY_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);

export interface FakeRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

type Handler = (req: FakeRequest) => Response | Promise<Response>;

/** 依網址前綴回應；沒對到的一律 404。記錄所有請求。 */
export function fakeFetch(routes: Record<string, Handler>) {
  const requests: FakeRequest[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const req: FakeRequest = { url, method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : '' };
    requests.push(req);
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => url.startsWith(k));
    if (!key) return new Response('not found', { status: 404 });
    return routes[key]!(req);
  };
  return { fetchImpl, requests };
}

export const jsonResponse = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'application/json' } });
