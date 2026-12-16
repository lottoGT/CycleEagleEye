import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { API, type LatLng } from '@cgel/shared';
import { startHostSession } from '../auth/hostSession.js';
import { openDb } from '../db.js';
import { createBrouterClient } from './brouter.js';
import { engineOfflineMessage, isProcessAlive, readBrouterSetup } from './brouterSetup.js';
import { createRoutesApp } from './index.js';
import { createPlanner } from './planner.js';
import { RouteStore } from './store.js';

const A: LatLng = { lat: 24.0, lng: 121.0 };
const B: LatLng = { lat: 24.01, lng: 121.0 };
const refused = async (): Promise<Response> => {
  throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
};
const setupFile = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ kind: 'downloading', percent: 37, message: null, pid: 4242, updatedAt: 1, ...over });

describe('readBrouterSetup', () => {
  it('讀到下載中的進度', () => {
    const r = readBrouterSetup('/x.json', { readFile: () => setupFile(), isAlive: () => true });
    expect(r).toMatchObject({ kind: 'downloading', percent: 37 });
  });

  it('沒設路徑、讀不到、不是 JSON、格式不對 → null', () => {
    expect(readBrouterSetup(null)).toBeNull();
    expect(
      readBrouterSetup('/x.json', {
        readFile: () => {
          throw new Error('ENOENT');
        },
      }),
    ).toBeNull();
    expect(readBrouterSetup('/x.json', { readFile: () => '{', isAlive: () => true })).toBeNull();
    expect(readBrouterSetup('/x.json', { readFile: () => setupFile({ kind: 'x' }), isAlive: () => true })).toBeNull();
  });

  it('寫檔的桌面程式已經不在（當掉沒刪檔）→ null', () => {
    expect(readBrouterSetup('/x.json', { readFile: () => setupFile(), isAlive: () => false })).toBeNull();
  });

  it('真的檔案＋目前程序的 PID', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-brsetup-'));
    try {
      const file = path.join(dir, 'brouter-setup.json');
      fs.writeFileSync(file, setupFile({ pid: process.pid }));
      expect(readBrouterSetup(file)?.percent).toBe(37);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('isProcessAlive：自己在、不存在的 PID 不在', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(2 ** 22 + 12345)).toBe(false);
  });
});

describe('連不上路線引擎的訊息依執行方式', () => {
  it('開發模式保留終端機指令', () => {
    expect(engineOfflineMessage('dev')).toContain('npm run brouter:start');
  });

  it('桌面程式與安裝包叫使用者用選單列，不提終端機', () => {
    for (const mode of ['desktop', 'packaged'] as const) {
      const m = engineOfflineMessage(mode);
      expect(m).toBe('路線引擎沒有在執行，請點螢幕右上角選單列的 CycleEagleEye 圖示重新啟動，或結束後再打開程式。');
      expect(m).not.toContain('npm');
    }
  });

  it('brouter client：安裝包模式連不上', async () => {
    const leg = createBrouterClient({ fetchImpl: refused, mode: 'packaged', readSetup: () => null });
    await expect(leg(A, B, 'fastbike')).rejects.toMatchObject({
      code: 'engine_offline',
      message: engineOfflineMessage('packaged'),
    });
  });

  it('brouter client：路網下載中 → engine_downloading（帶百分比）', async () => {
    const leg = createBrouterClient({
      fetchImpl: refused,
      mode: 'packaged',
      readSetup: () => ({ kind: 'downloading', percent: 37, message: null, pid: 1, updatedAt: 1 }),
    });
    await expect(leg(A, B, 'fastbike')).rejects.toMatchObject({
      code: 'engine_downloading',
      message: '台灣路網下載中（37%），下載完成後就能規劃路線。',
    });
  });

  it('brouter client：下載失敗 → 叫使用者重試下載', async () => {
    const leg = createBrouterClient({
      fetchImpl: refused,
      mode: 'packaged',
      readSetup: () => ({ kind: 'download_failed', percent: null, message: 'HTTP 503', pid: 1, updatedAt: 1 }),
    });
    await expect(leg(A, B, 'fastbike')).rejects.toMatchObject({
      code: 'engine_offline',
      message: expect.stringContaining('下載台灣路網'),
    });
  });

  it('API：下載中規劃路線回 503 engine_downloading，不是「路由引擎回報錯誤」', async () => {
    const leg = createBrouterClient({
      fetchImpl: refused,
      mode: 'packaged',
      readSetup: () => ({ kind: 'downloading', percent: null, message: null, pid: 1, updatedAt: 1 }),
    });
    const store = new RouteStore(openDb(':memory:'));
    const app = createRoutesApp({ planner: createPlanner(leg), store: () => store });
    const login = new Hono();
    login.get('/login', (c) => {
      startHostSession(c);
      return c.text('ok');
    });
    const cookie = ((await login.request('/login')).headers.get('set-cookie') ?? '').split(';')[0] as string;
    const res = await app.request(API.planRoute, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ waypoints: [A, B] }),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('engine_downloading');
    expect(body.error.message).toBe('台灣路網下載中，下載完成後就能規劃路線。');
    expect(body.error.message).not.toContain('路由引擎回報錯誤');
  });
});
