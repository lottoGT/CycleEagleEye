/**
 * map-data 對外部服務的共用工具：有上限的下載、節流佇列、SQLite 快取。
 * 金鑰只會出現在請求本身，錯誤訊息與日誌一律不帶網址查詢參數。
 */
import type { DatabaseSync } from 'node:sqlite';
import { migrate } from '../db.js';

/** 對外部服務一律用通用的應用程式名稱，不帶個人資訊 */
export const USER_AGENT = 'CycleGodEyeLive/0.1 (self-hosted cycling event viewer)';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** 外部服務失敗。message 給人看，不含網址或金鑰 */
export class UpstreamError extends Error {
  constructor(
    message: string,
    /** 0 = 連線失敗或逾時 */
    readonly status = 0,
  ) {
    super(message);
  }
}

export interface DownloadOptions {
  timeoutMs: number;
  maxBytes: number;
  init?: RequestInit;
  /** 錯誤訊息裡的來源名稱，例如「Overpass」 */
  label: string;
}

/** 下載整個內容（超過 maxBytes 就中止）。非 2xx、轉址、逾時都丟 UpstreamError */
export async function download(fetchImpl: FetchLike, url: string, opts: DownloadOptions): Promise<{ res: Response; body: Uint8Array }> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      redirect: 'manual',
      ...opts.init,
      headers: { 'User-Agent': USER_AGENT, ...(opts.init?.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new UpstreamError(timeout ? `${opts.label} 逾時` : `連不上 ${opts.label}`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new UpstreamError(`${opts.label} 回應錯誤（HTTP ${res.status}）`, res.status);
  }
  const body = await readCapped(res, opts.maxBytes, opts.label);
  return { res, body };
}

export async function downloadText(fetchImpl: FetchLike, url: string, opts: DownloadOptions): Promise<string> {
  const { body } = await download(fetchImpl, url, opts);
  return new TextDecoder().decode(body);
}

async function readCapped(res: Response, maxBytes: number, label: string): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new UpstreamError(`${label} 回應太大`);
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(`${label} 下載中斷`);
  }
  return concat(chunks, total);
}

export function concat(chunks: readonly Uint8Array[], total = chunks.reduce((n, c) => n + c.byteLength, 0)): Uint8Array {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

// ───────────────────────── 節流 ─────────────────────────

export interface ThrottleDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 一次只跑一個，前後兩次開始至少相隔 minIntervalMs（對公益服務客氣一點） */
export class Throttle {
  private queue: Promise<unknown> = Promise.resolve();
  private last = -Infinity;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly minIntervalMs: number,
    deps: ThrottleDeps = {},
  ) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? realSleep;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.last + this.minIntervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.last = this.now();
      return task();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** 遇到 429 之類的回應時，讓下一個請求多等一段時間 */
  backoff(ms: number) {
    this.last = Math.max(this.last, this.now() + ms - this.minIntervalMs);
  }
}

/** 同一個 key 同時只有一個請求在跑，其他人等同一個結果 */
export class InFlight<T> {
  private readonly pending = new Map<string, Promise<T>>();
  run(key: string, task: () => Promise<T>): Promise<T> {
    const hit = this.pending.get(key);
    if (hit) return hit;
    const p = task().finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }
}

/** 同時最多 limit 個 */
export class Semaphore {
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  constructor(private readonly limit: number) {}
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }
}

// ───────────────────────── SQLite 快取 ─────────────────────────

export interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

/** 以 key 存 JSON 與取得時間。TTL 由呼叫端判斷（過期的資料在來源失敗時仍可能要用，並標出時間） */
export class KvCache {
  /** keyPrefix：換資料來源（例如本機 OSM 更新日期）時讓舊快取自然失效 */
  constructor(
    private readonly db: DatabaseSync,
    private readonly keyPrefix = '',
  ) {
    migrate(
      db,
      'mapdata/001_cache',
      `CREATE TABLE mapdata_cache (
         key TEXT PRIMARY KEY,
         value TEXT NOT NULL,
         fetched_at INTEGER NOT NULL
       );`,
    );
  }

  get<T>(key: string): CacheEntry<T> | null {
    const row = this.db.prepare('SELECT value, fetched_at FROM mapdata_cache WHERE key = ?').get(this.keyPrefix + key) as
      | { value: string; fetched_at: number }
      | undefined;
    if (!row) return null;
    return { value: JSON.parse(row.value) as T, fetchedAt: row.fetched_at };
  }

  set<T>(key: string, value: T, fetchedAt: number): void {
    this.db
      .prepare('INSERT INTO mapdata_cache (key, value, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at')
      .run(this.keyPrefix + key, JSON.stringify(value), fetchedAt);
  }

  /** 刪掉比 olderThan 還舊的（啟動時清理） */
  prune(prefix: string, olderThan: number): void {
    this.db.prepare('DELETE FROM mapdata_cache WHERE key LIKE ? AND fetched_at < ?').run(`${this.keyPrefix}${prefix}%`, olderThan);
  }
}
