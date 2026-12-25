import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoToolsService, type VideoToolsServiceOptions } from './service.js';
import { fakeSpec, fakeTgz, FAKE_FILES, respondWith } from './testFixtures.js';

let root = '';
let services: VideoToolsService[] = [];
beforeEach(() => (root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-tools-'))));
afterEach(() => {
  for (const s of services) s.dispose();
  services = [];
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

const tgz = fakeTgz();
const dir = () => path.join(root, 'video-tools');
const installed = () => path.join(dir(), '1.0.0');

function make(extra: Partial<VideoToolsServiceOptions> = {}) {
  const fetchImpl = vi.fn(async (_url: string, _init?: { signal?: AbortSignal }) => respondWith(tgz));
  const svc = new VideoToolsService({ dir: dir(), spec: fakeSpec(tgz), fetchImpl, platformSupported: true, log: () => {}, ...extra });
  services.push(svc);
  return { svc, fetchImpl: (extra.fetchImpl as typeof fetchImpl | undefined) ?? fetchImpl };
}

async function run(svc: VideoToolsService) {
  svc.ensure();
  await svc.whenIdle();
}

describe('VideoToolsService', () => {
  it('下載、驗證、解開到版本資料夾；執行權限正確，沒有暫存檔', async () => {
    const onReady = vi.fn();
    const { svc, fetchImpl } = make({ onReady });
    expect(svc.status().status.state).toBe('missing');
    await run(svc);
    expect(svc.status().status.state).toBe('ready');
    expect(svc.isReady()).toBe(true);
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://registry.example.invalid/tools-1.0.0.tgz');
    expect(fs.readdirSync(dir())).toEqual(['1.0.0']);
    expect(fs.readdirSync(installed()).sort()).toEqual(FAKE_FILES.map((f) => f.name).sort());
    expect(() => fs.accessSync(path.join(installed(), 'ffmpeg'), fs.constants.X_OK)).not.toThrow();
    expect(onReady).toHaveBeenCalled();
  });

  it('已安裝就不連網', async () => {
    await run(make().svc);
    const { svc, fetchImpl } = make();
    await run(svc);
    expect(svc.isReady()).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['integrity 不符', async () => respondWith(Buffer.concat([tgz.subarray(0, -1), Buffer.from([tgz.at(-1)! ^ 1])])), /校驗|sha512/i],
    ['截斷', async () => new Response(new Uint8Array(tgz.subarray(0, 40)), { headers: { 'content-length': String(tgz.length) } }), /中斷/],
    ['比預期大', async () => respondWith(Buffer.concat([tgz, Buffer.alloc(100)])), /大/],
    ['HTTP 錯誤', async () => respondWith(Buffer.from('no'), 503), /503/],
    ['離線', async () => Promise.reject(new TypeError('fetch failed')), /連不上|中斷/],
  ] as [string, () => Promise<Response>, RegExp][])('%s：回報錯誤並清乾淨', async (_label, respond, message) => {
    const { svc } = make({ fetchImpl: respond });
    await run(svc);
    const st = svc.status().status;
    expect(st.state).toBe('error');
    expect(st.state === 'error' && st.message).toMatch(message);
    expect(st.state === 'error' && st.retryAt).toBeTypeOf('number');
    expect(svc.isReady()).toBe(false);
    expect(fs.readdirSync(dir())).toEqual([]);
  });

  it('內容與檔案清單不符就拒絕', async () => {
    const other = fakeTgz([{ name: 'package/ffmpeg', data: 'x' }]);
    const { svc } = make({ spec: { ...fakeSpec(other), files: fakeSpec(tgz).files }, fetchImpl: async () => respondWith(other) });
    await run(svc);
    expect(svc.status().status.state).toBe('error');
    expect(fs.readdirSync(dir())).toEqual([]);
  });

  it('離線後自動重試成功', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let online = false;
    const { svc } = make({
      retryBaseMs: 1000,
      fetchImpl: async () => (online ? respondWith(tgz) : Promise.reject(new TypeError('fetch failed'))),
    });
    await run(svc);
    expect(svc.status().status.state).toBe('error');
    online = true;
    await vi.advanceTimersByTimeAsync(1000);
    await svc.whenIdle();
    expect(svc.isReady()).toBe(true);
  });

  it('手動重試立刻再下載一次', async () => {
    let online = false;
    const { svc } = make({ fetchImpl: async () => (online ? respondWith(tgz) : Promise.reject(new TypeError('fetch failed'))) });
    await run(svc);
    online = true;
    svc.ensure();
    expect(svc.status().status.state).toBe('error'); // 自動路徑要等排定的時間，不狂打
    svc.retry();
    await svc.whenIdle();
    expect(svc.isReady()).toBe(true);
  });

  it('下載中回報百分比；取消後清乾淨', async () => {
    let push!: (b: Uint8Array) => void;
    const { svc } = make({
      fetchImpl: async (_u, init) => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            push = (b) => c.enqueue(b);
            init?.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
          },
        });
        return new Response(body, { headers: { 'content-length': String(tgz.length) } });
      },
    });
    svc.ensure();
    await vi.waitFor(() => expect(push).toBeDefined());
    push(new Uint8Array(tgz.subarray(0, Math.floor(tgz.length / 2))));
    await vi.waitFor(() => expect(svc.status().status).toMatchObject({ state: 'downloading', receivedBytes: Math.floor(tgz.length / 2) }));
    svc.cancel();
    await svc.whenIdle();
    expect(svc.status().status.state).toBe('missing');
    expect(fs.readdirSync(dir())).toEqual([]);
  });

  it('太久沒收到資料就放棄', async () => {
    const { svc } = make({
      stallMs: 30,
      fetchImpl: async (_u, init) =>
        new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted')))),
    });
    await run(svc);
    expect(svc.status().status).toMatchObject({ state: 'error' });
  });

  it('磁碟空間不足：不下載', async () => {
    const { svc, fetchImpl } = make({ freeBytes: () => 10 });
    await run(svc);
    const st = svc.status().status;
    expect(st.state === 'error' && st.message).toMatch(/空間不足/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['少一個檔案', () => fs.rmSync(path.join(installed(), 'libfake.dylib'))],
    ['大小不對', () => fs.appendFileSync(path.join(installed(), 'ffmpeg'), 'x')],
    ['沒有執行權限', () => fs.chmodSync(path.join(installed(), 'ffmpeg'), 0o644)],
  ])('使用前檢查發現%s就重新下載', async (_label, damage) => {
    const { svc, fetchImpl } = make();
    await run(svc);
    damage();
    expect(svc.isReady()).toBe(false);
    await svc.whenIdle();
    expect(svc.isReady()).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('新版就位後才刪舊版；影片產生中不刪也不換', async () => {
    const old = path.join(dir(), '0.9.0');
    fs.mkdirSync(old, { recursive: true });
    let online = false;
    const offline = make({ fetchImpl: async () => (online ? respondWith(tgz) : Promise.reject(new TypeError('fetch failed'))) });
    await run(offline.svc);
    expect(fs.existsSync(old)).toBe(true);

    let busy = true;
    online = true;
    const { svc } = make({ isBusy: () => busy });
    await run(svc);
    expect(svc.isReady()).toBe(true);
    expect(fs.existsSync(old)).toBe(true);
    busy = false;
    await run(svc);
    expect(fs.existsSync(old)).toBe(false);

    fs.appendFileSync(path.join(installed(), 'ffmpeg'), 'x');
    busy = true;
    svc.retry();
    await svc.whenIdle();
    expect(fs.existsSync(path.join(installed(), 'ffmpeg'))).toBe(true);
    expect(svc.status().status).toMatchObject({ state: 'error' });
  });

  it('上次中斷留下的暫存檔在啟動時清掉', () => {
    fs.mkdirSync(path.join(dir(), '1.0.0.tmp'), { recursive: true });
    fs.writeFileSync(path.join(dir(), '1.0.0.tgz.part'), 'x');
    make();
    expect(fs.readdirSync(dir())).toEqual([]);
  });

  it('沒有要用工具（開發模式）：不下載、回 required false', async () => {
    const { svc, fetchImpl } = make({ dir: null });
    await run(svc);
    expect(svc.status()).toMatchObject({ required: false, status: { state: 'ready' } });
    expect(svc.isReady()).toBe(true);
    const later = make({ isRequired: () => false });
    await run(later.svc);
    expect(later.svc.isReady()).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(later.fetchImpl).not.toHaveBeenCalled();
  });
});
