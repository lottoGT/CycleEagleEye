/**
 * 沿線 CCTV：攝影機清單（國道、省道、TDX 縣市）與單張畫面代理。
 *
 * 清單：兩份公開 XML 每天更新一次，快取 24 小時；下載失敗時沿用上一份（最多 7 天），並標出取得時間。
 * TDX：OAuth client credentials 取 token，快取到過期前 5 分鐘；token 不離開 server。
 *   TDX 免費方案的速率限制很緊（實測連續請求會 429），請求排隊並間隔 3 秒。
 * 單張畫面：每支攝影機快取 4 秒、同時只抓一次，觀眾再多也不會打爆來源站；取不到就回錯誤，不給假畫面。
 * 畫面網址附 24 小時內有效的 HMAC 簽章，只有拿得到沿線清單（主辦人、車手、觀戰者）的人才有，
 * 不會變成任何人都能用來抓任意攝影機的公開代理。
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { API, type CctvCamera, type MapDataSourceStatus } from '@cgel/shared';
import {
  CAMERA_ID_RE,
  FREEWAY_CCTV_URL,
  freewayCamera,
  parseCctvXml,
  TDX_CITIES,
  tdxCamera,
  THB_CCTV_URL,
  thbCamera,
  type CameraSource,
  type TdxCctvRow,
} from './cctvSources.js';
import {
  concat,
  download,
  downloadText,
  InFlight,
  Semaphore,
  UpstreamError,
  USER_AGENT,
  type FetchLike,
  type KvCache,
  type ThrottleDeps,
} from './http.js';
import { TdxClient } from './tdx/client.js';

const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const CATALOG_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
/** 下載失敗後多久內不再重試（來源站掛掉時不要每個請求都等逾時） */
const CATALOG_RETRY_AFTER_MS = 10 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 30_000;
const CATALOG_MAX_BYTES = 8 * 1024 * 1024;

const FRAME_TTL_MS = 4000;
const FRAME_ERROR_TTL_MS = 15_000;
const FRAME_TIMEOUT_MS = 8000;
export const FRAME_MAX_BYTES = 2 * 1024 * 1024;
const FRAME_CACHE_MAX = 300;

/** MJPEG 即時轉送設定 */
export const STREAM_BOUNDARY = 'cgel-mjpeg-frame';
/** 同時最多開啟幾條攝影機上游串流 */
export const STREAM_MAX_UPSTREAMS = 6;
/** 同一支攝影機同時最多幾位觀眾共用串流 */
export const STREAM_MAX_VIEWERS_PER_CAMERA = 30;
/** 每位觀眾每秒最多收幾張畫面（家用上傳頻寬有限，多的丟掉） */
export const STREAM_MAX_FPS = 2;
const STREAM_MIN_FRAME_INTERVAL_MS = Math.floor(1000 / STREAM_MAX_FPS);
/** 最後一位觀眾離開後多久關閉上游連線 */
export const STREAM_IDLE_CLOSE_MS = 10_000;
/** 上游多久沒有送出新畫面就視為卡住並中斷所有觀眾 */
export const STREAM_STALL_TIMEOUT_MS = 15_000;
/** 每位觀眾單次連線最長多久，時間到結束回應（前端顯示「點一下繼續看」） */
export const STREAM_VIEWER_MAX_MS = 10 * 60 * 1000;

const SIGNATURE_TTL_S = 24 * 60 * 60;

type CatalogSource = 'freeway' | 'thb' | 'tdx';

interface Catalog {
  cameras: CameraSource[];
  fetchedAt: number;
}

interface CatalogState {
  catalog: Catalog | null;
  error: string | null;
  retryAfter: number;
}

export interface CctvDeps extends ThrottleDeps {
  fetchImpl?: FetchLike;
  cache: KvCache;
  tdx?: { clientId: string; clientSecret: string } | null;
  tdxClient?: TdxClient;
}

export interface Frame {
  bytes: Uint8Array;
  capturedAt: number;
}

export interface CctvStreamHandle {
  stream: ReadableStream<Uint8Array>;
  contentType: string;
}

export class CctvService {
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly states = new Map<string, CatalogState>();
  private readonly catalogFlight = new InFlight<void>();
  private readonly tdxClient: TdxClient | null;
  private readonly frames = new Map<string, { at: number; frame?: Frame; error?: string }>();
  private readonly frameFlight = new InFlight<Frame>();
  private readonly frameSlots = new Semaphore(12);
  private readonly streams = new Map<string, UpstreamRelay>();
  private readonly byId = new Map<string, CameraSource>();
  private readonly secret: Buffer;
  /** 統計（回報用） */
  stats = { catalogRequests: 0, tdxRequests: 0, frameRequests: 0, frameCacheHits: 0 };

  constructor(private readonly deps: CctvDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
    this.tdxClient =
      deps.tdxClient ??
      (deps.tdx ? new TdxClient({ tdx: deps.tdx, fetchImpl: this.fetchImpl, now: this.now, sleep: deps.sleep }) : null);
    // 簽章金鑰存在資料庫，server 重啟後已發出的網址仍有效
    let secret = deps.cache.get<string>('cctv:secret')?.value;
    if (!secret) {
      secret = randomBytes(32).toString('base64url');
      deps.cache.set('cctv:secret', secret, this.now());
    }
    this.secret = Buffer.from(secret, 'base64url');
  }

  get tdxEnabled(): boolean {
    return Boolean(this.tdxClient?.enabled);
  }

  // ───────────── 清單 ─────────────

  /** 路線範圍內要用的攝影機與各來源狀態 */
  async camerasNear(bbox: { south: number; west: number; north: number; east: number }): Promise<{
    cameras: CameraSource[];
    sources: MapDataSourceStatus[];
  }> {
    const keys: { key: string; source: CatalogSource; load: () => Promise<CameraSource[]> }[] = [
      { key: 'freeway', source: 'freeway', load: () => this.loadXml(FREEWAY_CCTV_URL, '高速公路局 CCTV', freewayCamera) },
      { key: 'thb', source: 'thb', load: () => this.loadXml(THB_CCTV_URL, '公路局 CCTV', thbCamera) },
    ];
    const tdxCities = this.tdxEnabled
      ? TDX_CITIES.filter((c) => c.south <= bbox.north && c.north >= bbox.south && c.west <= bbox.east && c.east >= bbox.west)
      : [];
    for (const c of tdxCities) keys.push({ key: `tdx:${c.city}`, source: 'tdx', load: () => this.loadTdxCity(c.city) });

    await Promise.all(keys.map((k) => this.ensureCatalog(k.key, k.load)));

    const cameras: CameraSource[] = [];
    const sources: MapDataSourceStatus[] = [];
    const bySource = new Map<CatalogSource, { fetchedAt: number | null; errors: string[]; ok: number; total: number }>();
    for (const k of keys) {
      const st = this.states.get(k.key)!;
      const agg = bySource.get(k.source) ?? { fetchedAt: null, errors: [], ok: 0, total: 0 };
      agg.total++;
      if (st.catalog) {
        agg.ok++;
        agg.fetchedAt = agg.fetchedAt === null ? st.catalog.fetchedAt : Math.min(agg.fetchedAt, st.catalog.fetchedAt);
        for (const cam of st.catalog.cameras) cameras.push(cam);
      }
      if (st.error) agg.errors.push(st.error);
      bySource.set(k.source, agg);
    }
    for (const [source, agg] of bySource) {
      const state = agg.ok === 0 ? 'error' : agg.errors.length > 0 ? 'partial' : 'ok';
      sources.push({ source, state, fetchedAt: agg.fetchedAt, error: agg.errors.length ? agg.errors.join('；') : null });
    }
    if (!this.tdxEnabled) sources.push({ source: 'tdx', state: 'disabled', fetchedAt: null, error: null });
    return { cameras, sources };
  }

  private async ensureCatalog(key: string, load: () => Promise<CameraSource[]>): Promise<void> {
    const now = this.now();
    const st = this.states.get(key) ?? this.restore(key);
    if (st.catalog && now - st.catalog.fetchedAt < CATALOG_TTL_MS) return;
    if (now < st.retryAfter) return;
    await this.catalogFlight.run(key, async () => {
      try {
        const cameras = await load();
        const catalog = { cameras, fetchedAt: this.now() };
        this.states.set(key, { catalog, error: null, retryAfter: 0 });
        this.deps.cache.set(`cctv:catalog:${key}`, cameras, catalog.fetchedAt);
        for (const c of cameras) this.byId.set(c.id, c);
      } catch (err) {
        const prev = this.states.get(key) ?? st;
        const usable = prev.catalog && this.now() - prev.catalog.fetchedAt < CATALOG_MAX_STALE_MS ? prev.catalog : null;
        const msg = err instanceof UpstreamError ? err.message : '下載失敗';
        this.states.set(key, {
          catalog: usable,
          error: usable ? `${msg}，使用上一份清單` : msg,
          retryAfter: this.now() + CATALOG_RETRY_AFTER_MS,
        });
      }
    });
  }

  /** server 重啟後先用資料庫裡的上一份清單 */
  private restore(key: string): CatalogState {
    const hit = this.deps.cache.get<CameraSource[]>(`cctv:catalog:${key}`);
    const st: CatalogState = { catalog: hit ? { cameras: hit.value, fetchedAt: hit.fetchedAt } : null, error: null, retryAfter: 0 };
    if (hit) for (const c of hit.value) this.byId.set(c.id, c);
    this.states.set(key, st);
    return st;
  }

  private async loadXml(url: string, label: string, map: (row: ReturnType<typeof parseCctvXml>[number]) => CameraSource | null) {
    this.stats.catalogRequests++;
    const xml = await downloadText(this.fetchImpl, url, {
      label,
      timeoutMs: CATALOG_TIMEOUT_MS,
      maxBytes: CATALOG_MAX_BYTES,
      init: { headers: { Accept: 'application/xml,text/xml' } },
    });
    const cams = new Map<string, CameraSource>();
    for (const row of parseCctvXml(xml)) {
      const cam = map(row);
      if (cam && !cams.has(cam.id)) cams.set(cam.id, cam);
    }
    if (cams.size === 0) throw new UpstreamError(`${label} 清單沒有可用的攝影機`);
    return [...cams.values()];
  }

  private async loadTdxCity(city: string): Promise<CameraSource[]> {
    if (!this.tdxClient?.enabled) return [];
    this.stats.tdxRequests++;
    const { data: body } = await this.tdxClient.getJson<{ CCTVs?: TdxCctvRow[] }>(
      `/v2/Road/Traffic/CCTV/City/${city}`,
      {
        label: 'TDX CCTV',
        category: 'cctv',
        priority: 'low',
        essential: true,
        timeoutMs: CATALOG_TIMEOUT_MS,
        maxBytes: CATALOG_MAX_BYTES,
      },
    );
    const cams: CameraSource[] = [];
    for (const row of body.CCTVs ?? []) {
      const cam = tdxCamera(city, row);
      if (cam) cams.push(cam);
    }
    return cams;
  }

  // ───────────── 給前端的攝影機 ─────────────

  /** 內部攝影機 → 契約上的 CctvCamera，附上簽過名的畫面網址 */
  toPublic(cam: CameraSource, hit: { routeDistM: number; offRouteM: number }): CctvCamera {
    return {
      id: cam.id,
      name: cam.name,
      road: cam.road,
      lat: cam.lat,
      lng: cam.lng,
      routeDistM: hit.routeDistM,
      offRouteM: hit.offRouteM,
      snapshotUrl: this.signedSnapshotUrl(cam.id),
      streamUrl: cam.stream ? this.signedStreamUrl(cam.id) : null,
      provider: cam.provider,
    };
  }

  /** 期限取整點，同一小時內的網址相同，瀏覽器與代理都能快取 */
  signedSnapshotUrl(id: string): string {
    const hour = 3600;
    const exp = Math.ceil((this.now() / 1000 + SIGNATURE_TTL_S) / hour) * hour;
    return `${API.cctvSnapshot(id)}?exp=${exp}&sig=${this.sign(id, exp)}`;
  }

  /** 與 snapshot 共用簽章格式，供前端大圖開啟即時串流 */
  signedStreamUrl(id: string): string {
    const hour = 3600;
    const exp = Math.ceil((this.now() / 1000 + SIGNATURE_TTL_S) / hour) * hour;
    return `${API.cctvStream(id)}?exp=${exp}&sig=${this.sign(id, exp)}`;
  }

  private sign(id: string, exp: number): string {
    return createHmac('sha256', this.secret).update(`${id}.${exp}`).digest('base64url').slice(0, 32);
  }

  verify(id: string, exp: string | undefined, sig: string | undefined): boolean {
    if (!exp || !sig || !/^\d{1,12}$/.test(exp)) return false;
    const expN = Number(exp);
    if (expN * 1000 < this.now() || expN * 1000 > this.now() + (SIGNATURE_TTL_S + 3600) * 1000) return false;
    const want = Buffer.from(this.sign(id, expN));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  // ───────────── 單張畫面與即時串流 ─────────────

  /** 依 id 找攝影機（不接受清單外的任意網址）；清單還沒載入時補載 */
  private async resolveCamera(id: string): Promise<CameraSource> {
    if (!CAMERA_ID_RE.test(id)) throw new UpstreamError('找不到這支攝影機', 404);
    let cam = this.byId.get(id);
    if (!cam) {
      // 例如 server 剛重啟：補載清單。tdx 的清單依縣市載入，只有要 tdx 攝影機時才全部載
      const all = { south: -90, west: -180, north: 90, east: 180 };
      const none = { south: 0, west: 0, north: 0, east: 0 };
      await this.camerasNear(id.startsWith('tdx-') ? all : none);
      cam = this.byId.get(id);
    }
    if (!cam) throw new UpstreamError('找不到這支攝影機', 404);
    return cam;
  }

  /** 攝影機在清單裡才抓（不接受任意網址）。清單還沒載入時先載入 */
  async frame(id: string): Promise<Frame> {
    const camera = await this.resolveCamera(id);
    const now = this.now();
    const hit = this.frames.get(id);
    if (hit && hit.frame && now - hit.at < FRAME_TTL_MS) {
      this.stats.frameCacheHits++;
      return hit.frame;
    }
    if (hit && hit.error && now - hit.at < FRAME_ERROR_TTL_MS) throw new UpstreamError(hit.error);
    return this.frameFlight.run(id, async () => {
      try {
        const frame = await this.frameSlots.run(() => this.fetchFrame(camera));
        this.remember(id, { at: this.now(), frame });
        return frame;
      } catch (err) {
        const msg = err instanceof UpstreamError ? err.message : '攝影機沒有回應';
        this.remember(id, { at: this.now(), error: msg });
        throw new UpstreamError(msg);
      }
    });
  }

  /** 開啟即時 MJPEG 轉送；同一支攝影機共用一條上游連線（fan-out） */
  async openStream(id: string, signal?: AbortSignal): Promise<CctvStreamHandle> {
    const camera = await this.resolveCamera(id);
    if (!camera.stream) throw new UpstreamError('這支攝影機不支援即時串流', 404);

    let relay = this.streams.get(id);
    if (!relay) {
      if (this.streams.size >= STREAM_MAX_UPSTREAMS) {
        throw new UpstreamError('目前同時開啟的攝影機較多，請稍後再試', 503);
      }
      relay = new UpstreamRelay({
        url: camera.stream.url,
        fetchImpl: this.fetchImpl,
        now: this.now,
        onFrame: (jpeg, at) => this.remember(id, { at, frame: { bytes: jpeg, capturedAt: at } }),
        onClose: () => {
          if (this.streams.get(id) === relay) this.streams.delete(id);
        },
      });
      this.streams.set(id, relay);
      relay.start();
    }

    if (relay.viewerCount >= STREAM_MAX_VIEWERS_PER_CAMERA) {
      throw new UpstreamError('這支攝影機觀看人數已達上限，請稍後再試', 503);
    }

    return {
      stream: relay.addViewer(signal),
      contentType: `multipart/x-mixed-replace; boundary=${STREAM_BOUNDARY}`,
    };
  }

  /** 目前作用中的上游串流數（測試與監控用） */
  activeStreamCount(): number {
    return this.streams.size;
  }

  /** 關閉所有作用中的即時串流 */
  closeAllStreams(): void {
    for (const relay of [...this.streams.values()]) relay.close();
  }

  private remember(id: string, v: { at: number; frame?: Frame; error?: string }) {
    this.frames.delete(id);
    this.frames.set(id, v);
    while (this.frames.size > FRAME_CACHE_MAX) this.frames.delete(this.frames.keys().next().value as string);
  }

  private async fetchFrame(cam: CameraSource): Promise<Frame> {
    try {
      return await this.fetchOne(cam.frame);
    } catch (err) {
      if (!cam.fallback) throw err;
      return this.fetchOne(cam.fallback);
    }
  }

  private async fetchOne(src: { kind: 'jpeg' | 'mjpeg'; url: string }): Promise<Frame> {
    this.stats.frameRequests++;
    if (src.kind === 'jpeg') {
      const { res, body } = await download(this.fetchImpl, src.url, {
        label: '攝影機',
        timeoutMs: FRAME_TIMEOUT_MS,
        maxBytes: FRAME_MAX_BYTES,
        init: { headers: { Accept: 'image/jpeg,image/*' } },
      });
      const type = res.headers.get('content-type') ?? '';
      if (type.startsWith('multipart/')) {
        const jpeg = firstJpeg(body);
        if (!jpeg) throw new UpstreamError('攝影機沒有回傳畫面');
        return { bytes: jpeg, capturedAt: this.now() };
      }
      const jpeg = trimJpeg(body);
      if (!jpeg) throw new UpstreamError('攝影機沒有回傳畫面');
      return { bytes: jpeg, capturedAt: this.now() };
    }
    return { bytes: await this.firstMjpegFrame(src.url), capturedAt: this.now() };
  }

  /** 讀 MJPEG 串流直到第一張完整的 JPEG，然後中斷連線 */
  private async firstMjpegFrame(url: string): Promise<Uint8Array> {
    let res: Response;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FRAME_TIMEOUT_MS);
    try {
      res = await this.fetchImpl(url, {
        redirect: 'manual',
        headers: { Accept: 'multipart/x-mixed-replace,image/jpeg,*/*' },
        signal: ctrl.signal,
      });
    } catch {
      clearTimeout(timer);
      throw new UpstreamError('攝影機沒有回應');
    }
    try {
      if (!res.ok || !res.body) throw new UpstreamError(`攝影機回應錯誤（HTTP ${res.status}）`, res.status);
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          total += value.byteLength;
          const buf = concat(chunks, total);
          const jpeg = firstJpeg(buf);
          if (jpeg) return jpeg;
          if (total > FRAME_MAX_BYTES) break;
        }
      } catch {
        throw new UpstreamError('攝影機串流中斷');
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      throw new UpstreamError('攝影機沒有回傳畫面');
    } finally {
      clearTimeout(timer);
      ctrl.abort();
    }
  }
}

/** 確認是完整 JPEG；允許部分政府主機（如國道 /abs2mjpg/jpg）在 EOI 後面多送 \r\n */
export function trimJpeg(b: Uint8Array): Uint8Array | null {
  if (b.length <= 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let end = b.length;
  while (end > 4 && (b[end - 1] === 0x0a || b[end - 1] === 0x0d || b[end - 1] === 0x00)) end--;
  if (b[end - 2] !== 0xff || b[end - 1] !== 0xd9) return null;
  return end === b.length ? b : b.subarray(0, end);
}

const HEADER_LOOKBACK_BYTES = 400;
const MJPEG_ENCODER = new TextEncoder();
const MJPEG_TAIL = MJPEG_ENCODER.encode('\r\n');

function unrefTimer(t: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
  if (typeof t === 'object' && t !== null && 'unref' in t && typeof t.unref === 'function') t.unref();
  return t;
}

/** 把單張 JPEG 包成使用我們自己的 boundary 的 multipart 區段 */
export function encodeMjpegPart(jpeg: Uint8Array): Uint8Array {
  const header = MJPEG_ENCODER.encode(
    `--${STREAM_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.byteLength}\r\n\r\n`,
  );
  return concat([header, jpeg, MJPEG_TAIL], header.byteLength + jpeg.byteLength + MJPEG_TAIL.byteLength);
}

/**
 * 增量式 MJPEG 拆幀器：從上游持續送來的位元組切出一張張完整的 JPEG。
 * 處理單一 chunk 含多張圖、單張圖跨多個 chunk、有或沒有 Content-Length 標頭，
 * 並以 maxBytes 上限防止單張過大或異常資料撐爆記憶體。
 */
export class MjpegParser {
  private buf: Uint8Array = new Uint8Array(0);

  constructor(private readonly maxBytes = FRAME_MAX_BYTES) {}

  push(chunk: Uint8Array): Uint8Array[] {
    if (chunk.byteLength === 0) return [];
    this.buf = this.buf.byteLength === 0 ? chunk : concat([this.buf, chunk], this.buf.byteLength + chunk.byteLength);
    const frames: Uint8Array[] = [];

    for (;;) {
      const soi = indexOf(this.buf, [0xff, 0xd8, 0xff], 0);
      if (soi < 0) {
        if (this.buf.byteLength > HEADER_LOOKBACK_BYTES) {
          this.buf = this.buf.slice(this.buf.byteLength - HEADER_LOOKBACK_BYTES);
        }
        break;
      }

      const headerStart = Math.max(0, soi - HEADER_LOOKBACK_BYTES);
      const header = new TextDecoder('latin1').decode(this.buf.subarray(headerStart, soi));
      const lenMatch = /content-length:\s*(\d+)/i.exec(header);
      if (lenMatch) {
        const len = Number(lenMatch[1]);
        if (len > this.maxBytes) {
          this.buf = this.buf.subarray(soi + 3);
          continue;
        }
        if (len > 0) {
          if (soi + len > this.buf.byteLength) {
            if (headerStart > 0) this.buf = this.buf.slice(headerStart);
            break;
          }
          if (this.buf[soi + len - 2] === 0xff && this.buf[soi + len - 1] === 0xd9) {
            frames.push(this.buf.slice(soi, soi + len));
            this.buf = this.buf.subarray(soi + len);
            continue;
          }
        }
      }

      const eoi = indexOf(this.buf, [0xff, 0xd9], soi + 2);
      if (eoi < 0) {
        if (this.buf.byteLength - soi > this.maxBytes) {
          this.buf = new Uint8Array(0);
        } else if (headerStart > 0) {
          this.buf = this.buf.slice(headerStart);
        }
        break;
      }

      const frameLen = eoi + 2 - soi;
      if (frameLen <= this.maxBytes) {
        frames.push(this.buf.slice(soi, eoi + 2));
      }
      this.buf = this.buf.subarray(eoi + 2);
    }

    if (this.buf.byteLength > this.maxBytes + 4096) {
      this.buf = new Uint8Array(0);
    } else if (this.buf.byteOffset > 0 && this.buf.byteLength > 0) {
      this.buf = this.buf.slice();
    }
    return frames;
  }
}

interface StreamViewer {
  controller: ReadableStreamDefaultController<Uint8Array>;
  lastSentAt: number;
  maxTimer: ReturnType<typeof setTimeout>;
  closed: boolean;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface UpstreamRelayOptions {
  url: string;
  fetchImpl: FetchLike;
  now: () => number;
  onFrame: (jpeg: Uint8Array, at: number) => void;
  onClose: () => void;
}

/** 單支攝影機的上游串流轉送器：一條上游連線 fan-out 給多位觀眾 */
class UpstreamRelay {
  private readonly viewers = new Set<StreamViewer>();
  private readonly abortCtrl = new AbortController();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(private readonly opts: UpstreamRelayOptions) {}

  get viewerCount(): number {
    return this.viewers.size;
  }

  start(): void {
    void this.pump();
  }

  addViewer(signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    let viewer!: StreamViewer;
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        const maxTimer = unrefTimer(setTimeout(() => this.closeViewer(viewer), STREAM_VIEWER_MAX_MS));
        viewer = { controller, lastSentAt: -Infinity, maxTimer, closed: false, signal };
        if (this.closed || signal?.aborted) {
          clearTimeout(maxTimer);
          viewer.closed = true;
          try {
            controller.close();
          } catch {
            // 已關閉
          }
          // 剛開的上游可能一位觀眾都沒有：照樣排定閒置關閉，不然上游會一直開著
          this.scheduleIdleClose();
          return;
        }
        if (signal) {
          const onAbort = () => this.closeViewer(viewer);
          viewer.onAbort = onAbort;
          signal.addEventListener('abort', onAbort, { once: true });
        }
        this.viewers.add(viewer);
      },
      cancel: () => {
        if (viewer) this.removeViewer(viewer);
      },
    }, { highWaterMark: 2 });
  }

  private closeViewer(viewer: StreamViewer): void {
    if (viewer.closed) return;
    viewer.closed = true;
    this.removeViewer(viewer);
    try {
      viewer.controller.close();
    } catch {
      // 瀏覽器可能已中斷連線
    }
  }

  private removeViewer(viewer: StreamViewer): void {
    if (!this.viewers.delete(viewer)) return;
    clearTimeout(viewer.maxTimer);
    if (viewer.signal && viewer.onAbort) viewer.signal.removeEventListener('abort', viewer.onAbort);
    this.scheduleIdleClose();
  }

  private scheduleIdleClose(): void {
    if (this.viewers.size === 0 && !this.closed && this.idleTimer === null) {
      this.idleTimer = unrefTimer(
        setTimeout(() => {
          this.idleTimer = null;
          if (this.viewers.size === 0) this.close();
        }, STREAM_IDLE_CLOSE_MS),
      );
    }
  }

  private armStallTimer(): void {
    if (this.stallTimer !== null) clearTimeout(this.stallTimer);
    if (this.closed) return;
    this.stallTimer = unrefTimer(
      setTimeout(() => {
        this.stallTimer = null;
        this.close();
      }, STREAM_STALL_TIMEOUT_MS),
    );
  }

  private fanOut(jpeg: Uint8Array): void {
    if (this.closed) return;
    this.armStallTimer();
    const now = this.opts.now();
    this.opts.onFrame(jpeg, now);
    let part: Uint8Array | null = null;
    for (const viewer of [...this.viewers]) {
      if (viewer.closed) continue;
      if (now - viewer.lastSentAt < STREAM_MIN_FRAME_INTERVAL_MS) continue;
      if (viewer.controller.desiredSize !== null && viewer.controller.desiredSize <= 0) continue;
      if (!part) part = encodeMjpegPart(jpeg);
      try {
        viewer.controller.enqueue(part);
        viewer.lastSentAt = now;
      } catch {
        viewer.closed = true;
        this.removeViewer(viewer);
      }
    }
  }

  private async pump(): Promise<void> {
    this.armStallTimer();
    try {
      const res = await this.opts.fetchImpl(this.opts.url, {
        redirect: 'manual',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'multipart/x-mixed-replace,image/jpeg,*/*',
        },
        signal: this.abortCtrl.signal,
      });
      if (this.closed || !res.ok || !res.body) {
        await res.body?.cancel().catch(() => undefined);
        return;
      }
      const reader = res.body.getReader();
      const parser = new MjpegParser(FRAME_MAX_BYTES);
      try {
        while (!this.closed) {
          const { done, value } = await reader.read();
          if (done || this.closed) break;
          if (!value || value.byteLength === 0) continue;
          for (const jpeg of parser.push(value)) this.fanOut(jpeg);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    } catch {
      // 上游連線失敗、逾時或被中斷
    } finally {
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.stallTimer !== null) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
    this.opts.onClose();
    this.abortCtrl.abort();
    for (const viewer of [...this.viewers]) {
      viewer.closed = true;
      clearTimeout(viewer.maxTimer);
      if (viewer.signal && viewer.onAbort) viewer.signal.removeEventListener('abort', viewer.onAbort);
      this.viewers.delete(viewer);
      try {
        viewer.controller.close();
      } catch {
        // 已關閉
      }
    }
  }
}

/**
 * 從 MJPEG（multipart）的位元組裡取出第一張完整 JPEG。
 * 有 Content-Length 標頭就照長度切；沒有就找 SOI（FFD8）之後的第一個 EOI（FFD9）。
 */
export function firstJpeg(buf: Uint8Array): Uint8Array | null {
  const soi = indexOf(buf, [0xff, 0xd8, 0xff], 0);
  if (soi < 0) return null;
  const header = new TextDecoder('latin1').decode(buf.subarray(Math.max(0, soi - 400), soi));
  const lenMatch = /content-length:\s*(\d+)/i.exec(header);
  if (lenMatch) {
    const len = Number(lenMatch[1]);
    if (len > 0 && soi + len <= buf.length) {
      const jpeg = buf.subarray(soi, soi + len);
      if (jpeg[len - 2] === 0xff && jpeg[len - 1] === 0xd9) return jpeg.slice();
    }
    if (soi + len > buf.length) return null;
  }
  const eoi = indexOf(buf, [0xff, 0xd9], soi + 2);
  return eoi < 0 ? null : buf.slice(soi, eoi + 2);
}

function indexOf(buf: Uint8Array, pat: number[], from: number): number {
  outer: for (let i = from; i <= buf.length - pat.length; i++) {
    for (let k = 0; k < pat.length; k++) if (buf[i + k] !== pat[k]) continue outer;
    return i;
  }
  return -1;
}
