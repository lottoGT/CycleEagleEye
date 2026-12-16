import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '@cgel/shared';
import { openDb } from '../db.js';
import { loginCookie, setup } from '../testing.js';
import {
  CctvService,
  MjpegParser,
  STREAM_BOUNDARY,
  STREAM_IDLE_CLOSE_MS,
  STREAM_MAX_UPSTREAMS,
  STREAM_MAX_VIEWERS_PER_CAMERA,
  STREAM_STALL_TIMEOUT_MS,
  STREAM_VIEWER_MAX_MS,
  trimJpeg,
} from './cctv.js';
import type { CameraSource } from './cctvSources.js';
import { concat, KvCache, type FetchLike } from './http.js';

const enc = (s: string) => new TextEncoder().encode(s);

/** 產生可分辨內容的小 JPEG（帶序號 byte） */
function makeJpeg(tag: number, extraBytes = 0): Uint8Array {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, tag & 0xff];
  const out = new Uint8Array(head.length + extraBytes + 2);
  out.set(head, 0);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

function mjpegPart(jpeg: Uint8Array, boundary = 'up-frame', withLength = true): Uint8Array {
  const hdr = withLength
    ? `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.byteLength}\r\n\r\n`
    : `--${boundary}\r\nContent-Type: image/jpeg\r\n\r\n`;
  return concat([enc(hdr), jpeg, enc('\r\n')]);
}

interface MockUpstream {
  url: string;
  signal: AbortSignal | undefined;
  redirect: RequestInit['redirect'];
  push: (chunk: Uint8Array) => void;
  close: () => void;
  error: (err: Error) => void;
}

/** 建立含 N 支國道串流攝影機 + 1 支僅有單張圖的公路局攝影機的 XML */
function makeCatalogXmls(freewayCount: number) {
  const fwyEntries = Array.from({ length: freewayCount }, (_, i) => {
    const camNo = 10001 + i;
    return `<CCTV>
      <CCTVID>CCTV-N1-${i}</CCTVID>
      <VideoStreamURL>https://cctvn.freeway.gov.tw/abs2mjpg/bmjpg?camera=${camNo}</VideoStreamURL>
      <PositionLon>121.5</PositionLon>
      <PositionLat>25.0</PositionLat>
      <RoadName>國道1號</RoadName>
      <LocationMile>${i}K</LocationMile>
    </CCTV>`;
  }).join('');
  const thbXml = `<CCTVList><CCTVs>
    <CCTV>
      <CCTVID>CCTV-SNAPSHOT-ONLY</CCTVID>
      <VideoStreamURL></VideoStreamURL>
      <VideoImageURL>https://cctv-ss04.thb.gov.tw:443/T9-10K/snapshot</VideoImageURL>
      <PositionLon>121.5</PositionLon>
      <PositionLat>25.0</PositionLat>
      <SurveillanceDescription>僅單張攝影機</SurveillanceDescription>
      <RoadName>台9線</RoadName>
    </CCTV>
  </CCTVs></CCTVList>`;
  return { fwyXml: `<CCTVList><CCTVs>${fwyEntries}</CCTVs></CCTVList>`, thbXml };
}

function makeStreamingFetch(opts: { freewayCount?: number; statusForStream?: number } = {}) {
  const { fwyXml, thbXml } = makeCatalogXmls(opts.freewayCount ?? 8);
  const upstreams: MockUpstream[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (url.startsWith('https://tisvcloud.freeway.gov.tw/')) return new Response(fwyXml);
    if (url.startsWith('https://cctv-maintain.thb.gov.tw/')) return new Response(thbXml);
    if (url.includes('/abs2mjpg/bmjpg')) {
      if (opts.statusForStream && opts.statusForStream !== 200) {
        return new Response('redirect or error', { status: opts.statusForStream });
      }
      let ctrl!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          ctrl = c;
        },
      });
      const mock: MockUpstream = {
        url,
        signal: init?.signal ?? undefined,
        redirect: init?.redirect,
        push: (chunk) => ctrl.enqueue(chunk),
        close: () => {
          try {
            ctrl.close();
          } catch {
            // 已關閉
          }
        },
        error: (err) => {
          try {
            ctrl.error(err);
          } catch {
            // 已關閉
          }
        },
      };
      init?.signal?.addEventListener('abort', () => mock.close(), { once: true });
      upstreams.push(mock);
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'multipart/x-mixed-replace; boundary=up-frame' },
      });
    }
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, upstreams };
}

const flush = async (times = 4) => {
  for (let i = 0; i < times; i++) await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('MjpegParser 切畫面', () => {
  it('一個 chunk 裡有多張 JPEG 時全部切出（有與沒有 Content-Length）', () => {
    const f1 = makeJpeg(1);
    const f2 = makeJpeg(2);
    const f3 = makeJpeg(3);
    const p1 = new MjpegParser();
    const got1 = p1.push(concat([mjpegPart(f1, 'b', true), mjpegPart(f2, 'b', true), mjpegPart(f3, 'b', true)]));
    expect(got1).toEqual([f1, f2, f3]);

    const p2 = new MjpegParser();
    const got2 = p2.push(concat([mjpegPart(f1, 'b', false), mjpegPart(f2, 'b', false)]));
    expect(got2).toEqual([f1, f2]);
  });

  it('一張 JPEG 跨兩個 chunk（包含標頭、SOI 或 EOI 被切開）也能正確拼回', () => {
    const f1 = makeJpeg(11);
    const f2 = makeJpeg(22);
    const full = concat([mjpegPart(f1), mjpegPart(f2)]);

    // 在各種切點拆成兩個 chunk
    for (const splitAt of [5, 18, full.length - 1, Math.floor(full.length / 2)]) {
      const parser = new MjpegParser();
      const a = parser.push(full.subarray(0, splitAt));
      const b = parser.push(full.subarray(splitAt));
      expect([...a, ...b]).toEqual([f1, f2]);
    }
  });

  it('單張超過上限（maxBytes）的畫面會被丟棄，不影響後續畫面', () => {
    const parser = new MjpegParser(64);
    const huge = makeJpeg(9, 100);
    const ok = makeJpeg(10, 4);
    const got = parser.push(concat([mjpegPart(huge, 'b', true), mjpegPart(ok, 'b', true)]));
    expect(got).toEqual([ok]);

    // 沒有 Content-Length 也一樣丟棄過大的畫面
    const parser2 = new MjpegParser(64);
    const got2 = parser2.push(concat([mjpegPart(huge, 'b', false), mjpegPart(ok, 'b', false)]));
    expect(got2).toEqual([ok]);
  });

  it('trimJpeg 接受結尾多帶 CRLF 的國道單張 JPEG，並拒絕不完整的內容', () => {
    const f = makeJpeg(7);
    expect(trimJpeg(concat([f, enc('\r\n')]))).toEqual(f);
    expect(trimJpeg(f)).toEqual(f);
    expect(trimJpeg(enc('<html>down</html>'))).toBeNull();
    expect(trimJpeg(f.subarray(0, f.length - 2))).toBeNull();
  });
});

describe('CctvService.toPublic', () => {
  it('有 stream 才給簽過名的 streamUrl，沒有給 null', () => {
    const cache = new KvCache(openDb(':memory:'));
    const svc = new CctvService({ cache, now: () => 1_700_000_000_000 });
    const base: Omit<CameraSource, 'stream'> = {
      id: 'fwy-cctvn-10001',
      name: '國道1號',
      road: '國道1號 1K',
      lat: 25.0,
      lng: 121.5,
      provider: 'freeway',
      frame: { kind: 'jpeg', url: 'https://cctvn.freeway.gov.tw/abs2mjpg/jpg?camera=10001' },
    };
    const hit = { routeDistM: 1200, offRouteM: 25 };

    const withStream = svc.toPublic({ ...base, stream: { url: 'https://cctvn.freeway.gov.tw/abs2mjpg/bmjpg?camera=10001' } }, hit);
    expect(withStream.streamUrl).toMatch(/^\/api\/cctv\/fwy-cctvn-10001\/stream\?exp=\d+&sig=[\w-]+$/);

    const withoutStream = svc.toPublic(base, hit);
    expect(withoutStream.streamUrl).toBeNull();
  });
});

describe('CCTV 即時串流 fan-out、節流與逾時', () => {
  it('兩位觀眾只開一條上游、用自己的 boundary 重包；新觀眾從下一張開始；最後一位離開 10 秒後關上游', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const { fetchImpl, upstreams } = makeStreamingFetch();
    const svc = new CctvService({ fetchImpl, cache: new KvCache(openDb(':memory:')) });

    const h1 = await svc.openStream('fwy-cctvn-10001');
    const h2 = await svc.openStream('fwy-cctvn-10001');
    await flush();

    expect(upstreams).toHaveLength(1);
    expect(upstreams[0]!.redirect).toBe('manual');
    expect(h1.contentType).toBe(`multipart/x-mixed-replace; boundary=${STREAM_BOUNDARY}`);

    const r1 = h1.stream.getReader();
    const r2 = h2.stream.getReader();

    const f1 = makeJpeg(1);
    upstreams[0]!.push(mjpegPart(f1, 'upstream-old-boundary'));

    const c1 = await r1.read();
    const c2 = await r2.read();
    expect(c1.done).toBe(false);
    expect(c2.done).toBe(false);
    // 轉送出來的是我們自己的 boundary，不含上游 boundary
    const text1 = new TextDecoder('latin1').decode(c1.value!);
    expect(text1).toContain(`--${STREAM_BOUNDARY}\r\n`);
    expect(text1).not.toContain('upstream-old-boundary');
    expect(new MjpegParser().push(c1.value!)).toEqual([f1]);
    expect(new MjpegParser().push(c2.value!)).toEqual([f1]);

    // 收到的畫面會順便更新 frames 快取，讓 snapshot 直接命中而不重打上游
    const snap = await svc.frame('fwy-cctvn-10001');
    expect(snap.bytes).toEqual(f1);
    expect(svc.stats.frameCacheHits).toBe(1);

    // 第 3 位觀眾加入：只會從下一張完整畫面開始，不會收到舊的 f1
    vi.advanceTimersByTime(600);
    const h3 = await svc.openStream('fwy-cctvn-10001');
    const r3 = h3.stream.getReader();
    const f2 = makeJpeg(2);
    upstreams[0]!.push(mjpegPart(f2));
    expect(new MjpegParser().push((await r3.read()).value!)).toEqual([f2]);
    expect(new MjpegParser().push((await r1.read()).value!)).toEqual([f2]);
    expect(new MjpegParser().push((await r2.read()).value!)).toEqual([f2]);

    // 全部觀眾離開
    await r1.cancel();
    await r2.cancel();
    await r3.cancel();

    // 9 秒時上游仍活著（給下一個馬上進來的人沿用）
    vi.advanceTimersByTime(STREAM_IDLE_CLOSE_MS - 1000);
    expect(upstreams[0]!.signal?.aborted).toBe(false);
    expect(svc.activeStreamCount()).toBe(1);

    // 滿 10 秒關閉上游
    vi.advanceTimersByTime(1000);
    expect(upstreams[0]!.signal?.aborted).toBe(true);
    expect(svc.activeStreamCount()).toBe(0);
  });

  it('每秒最多送 2 張給同一位觀眾，多出來的丟掉', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const { fetchImpl, upstreams } = makeStreamingFetch();
    const svc = new CctvService({ fetchImpl, cache: new KvCache(openDb(':memory:')) });

    const h = await svc.openStream('fwy-cctvn-10001');
    await flush();
    const reader = h.stream.getReader();

    // 同時消費（模擬正常觀眾），避免 backpressure 干擾節流驗證
    const received: Uint8Array[] = [];
    const parser = new MjpegParser();
    const consume = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received.push(...parser.push(value));
      }
    })();

    // 0, 100, 200, 300, 400, 500, 600, 999 ms 共送 8 張（都在 1 秒內）
    for (const [i, dt] of [0, 100, 200, 300, 400, 500, 600, 999].entries()) {
      vi.setSystemTime(1_700_000_000_000 + dt);
      upstreams[0]!.push(mjpegPart(makeJpeg(i + 1)));
      await flush();
    }
    upstreams[0]!.close();
    await consume;

    // 只有 t=0（第 1 張）與 t=500（第 6 張）通過 500ms 門檻
    expect(received).toHaveLength(2);
    expect(received[0]).toEqual(makeJpeg(1));
    expect(received[1]).toEqual(makeJpeg(6));
  });

  it('上游 15 秒沒有新畫面或回 302 轉址時，結束所有觀眾的回應', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const { fetchImpl, upstreams } = makeStreamingFetch();
    const svc = new CctvService({ fetchImpl, cache: new KvCache(openDb(':memory:')) });

    const h = await svc.openStream('fwy-cctvn-10001');
    await flush();
    const reader = h.stream.getReader();

    // 15 秒沒送畫面 -> 結束回應
    vi.advanceTimersByTime(STREAM_STALL_TIMEOUT_MS);
    expect((await reader.read()).done).toBe(true);
    expect(upstreams[0]!.signal?.aborted).toBe(true);
    expect(svc.activeStreamCount()).toBe(0);

    // 上游回 302 轉址（redirect: 'manual'）-> 不跟隨、直接結束回應
    const redirectMock = makeStreamingFetch({ statusForStream: 302 });
    const svc2 = new CctvService({ fetchImpl: redirectMock.fetchImpl, cache: new KvCache(openDb(':memory:')) });
    const h2 = await svc2.openStream('fwy-cctvn-10001');
    const r2 = h2.stream.getReader();
    expect((await r2.read()).done).toBe(true);
  });

  it('每位觀眾連線最長 10 分鐘，時間到伺服器結束該觀眾回應', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const { fetchImpl, upstreams } = makeStreamingFetch();
    const svc = new CctvService({ fetchImpl, cache: new KvCache(openDb(':memory:')) });

    const h = await svc.openStream('fwy-cctvn-10001');
    await flush();
    const reader = h.stream.getReader();
    let streamDone = false;
    const consume = (async () => {
      for (;;) {
        const { done } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
      }
    })();

    // 過程中每 10 秒送一次畫面避免觸發 15 秒停滯逾時
    for (let s = 0; s < 59; s++) {
      vi.advanceTimersByTime(10_000);
      upstreams[0]!.push(mjpegPart(makeJpeg(s % 250)));
      await flush();
    }
    expect(streamDone).toBe(false);

    // 滿 10 分鐘（STREAM_VIEWER_MAX_MS）-> 伺服器主動結束回應
    vi.advanceTimersByTime(10_000);
    await consume;
    expect(streamDone).toBe(true);
    expect(STREAM_VIEWER_MAX_MS).toBe(10 * 60 * 1000);
    svc.closeAllStreams();
  });
});

describe('GET API.cctvStream 路由權限與上限', () => {
  it('簽名錯誤回 403；沒有串流或不存在的攝影機回 404；第 7 條上游回 503 cctv_busy', async () => {
    const { fetchImpl } = makeStreamingFetch({ freewayCount: 8 });
    const ctx = setup({ mapData: { fetchImpl, sleep: async () => undefined } });
    const cookie = await loginCookie(ctx.app);

    // 沒簽章、簽章錯誤回 403
    expect((await ctx.app.request(API.cctvStream('fwy-cctvn-10001'))).status).toBe(403);
    expect((await ctx.app.request(`${API.cctvStream('fwy-cctvn-10001')}?exp=9999999999&sig=bad`)).status).toBe(403);

    // 簽章有效可以開
    const signedUrl = ctx.services.mapData.cctv.signedStreamUrl('fwy-cctvn-10001');
    const rSigned = await ctx.app.request(signedUrl);
    expect(rSigned.status).toBe(200);
    expect(rSigned.headers.get('content-type')).toBe(`multipart/x-mixed-replace; boundary=${STREAM_BOUNDARY}`);

    // 沒有串流的攝影機（僅 snapshot）回 404；不存在的 id 也回 404
    expect((await ctx.app.request(API.cctvStream('thb-cctv-snapshot-only'), { headers: { cookie } })).status).toBe(404);
    expect((await ctx.app.request(API.cctvStream('fwy-cctvn-99999'), { headers: { cookie } })).status).toBe(404);

    // 再開第 2..6 條上游都成功（共 6 條 = STREAM_MAX_UPSTREAMS）
    const readers = [rSigned.body!.getReader()];
    for (let i = 1; i < STREAM_MAX_UPSTREAMS; i++) {
      const id = `fwy-cctvn-${10001 + i}`;
      const res = await ctx.app.request(API.cctvStream(id), { headers: { cookie } });
      expect(res.status).toBe(200);
      readers.push(res.body!.getReader());
    }

    // 第 7 條上游回 503 cctv_busy
    const res7 = await ctx.app.request(API.cctvStream(`fwy-cctvn-${10001 + STREAM_MAX_UPSTREAMS}`), { headers: { cookie } });
    expect(res7.status).toBe(503);
    const err7 = (await res7.json()) as { error: { code: string } };
    expect(err7.error.code).toBe('cctv_busy');

    for (const r of readers) await r.cancel();
    ctx.services.mapData.cctv.closeAllStreams();
  });

  it('同一支攝影機超過 30 位觀眾時第 31 位回 503 cctv_busy', async () => {
    const { fetchImpl } = makeStreamingFetch({ freewayCount: 2 });
    const ctx = setup({ mapData: { fetchImpl, sleep: async () => undefined } });
    const cookie = await loginCookie(ctx.app);

    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    for (let i = 0; i < STREAM_MAX_VIEWERS_PER_CAMERA; i++) {
      const res = await ctx.app.request(API.cctvStream('fwy-cctvn-10001'), { headers: { cookie } });
      expect(res.status).toBe(200);
      readers.push(res.body!.getReader());
    }
    const over = await ctx.app.request(API.cctvStream('fwy-cctvn-10001'), { headers: { cookie } });
    expect(over.status).toBe(503);
    const body = (await over.json()) as { error: { code: string } };
    expect(body.error.code).toBe('cctv_busy');

    for (const r of readers) await r.cancel();
    ctx.services.mapData.cctv.closeAllStreams();
  });
});
