/**
 * TDX 共用客戶端：單一記憶體 Token 快取、全域 5 次／分鐘優先序節流、gzip 與 $select/$filter、
 * 以及 SQLite 月配額保護（80% 警告、95% 暫停非必要動態呼叫並保留 CCTV 與道路管制）。
 *
 * 金鑰與 Token 絕對不寫進日誌、錯誤訊息或回應內容。
 */
import type { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../db.js';
import { download, InFlight, realSleep, UpstreamError, type FetchLike } from '../http.js';

export const TDX_TOKEN_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
export const TDX_API_BASE = 'https://tdx.transportdata.tw/api/basic';

/** 免費方案每分鐘 5 次；保留餘裕設為 12.5 秒 */
export const TDX_MIN_INTERVAL_MS = 12_500;
const TOKEN_REFRESH_MARGIN_S = 300;
const TOKEN_TIMEOUT_MS = 15_000;
const TOKEN_MAX_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_429_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 120_000;

export type TdxPriority = 'high' | 'normal' | 'low';
export type TdxRequestCategory = 'road_alerts' | 'cctv' | 'traffic' | 'other';

const PRIORITY_RANK: Record<TdxPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

export interface TdxQuotaConfig {
  monthlyCallLimit: number;
  monthlyByteLimit: number;
  warnRatio: number;
  pauseRatio: number;
}

export const DEFAULT_TDX_QUOTA_CONFIG: TdxQuotaConfig = {
  monthlyCallLimit: 4500,
  monthlyByteLimit: 450 * 1024 * 1024,
  warnRatio: 0.8,
  pauseRatio: 0.95,
};

export interface TdxQuotaStatus {
  enabled: boolean;
  month: string;
  calls: number;
  bytes: number;
  callLimit: number;
  byteLimit: number;
  callRatio: number;
  byteRatio: number;
  warnRatio: number;
  pauseRatio: number;
  warning: boolean;
  paused: boolean;
  warningMessage: string | null;
}

export interface TdxClientOptions {
  db?: DatabaseSync;
  tdx: { clientId: string; clientSecret: string } | null;
  quota?: Partial<TdxQuotaConfig>;
  minIntervalMs?: number;
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onWarn?: (message: string) => void;
}

export interface TdxRequestOptions {
  label?: string;
  select?: readonly string[];
  filter?: string;
  priority?: TdxPriority;
  category?: TdxRequestCategory;
  /** true 時即使超過 95% 暫停門檻仍優先保留（CCTV 與道路管制預設為 true） */
  essential?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface TdxTextResponse {
  text: string;
  bytes: number;
  fetchedAt: number;
}

export interface TdxJsonResponse<T> {
  data: T;
  bytes: number;
  fetchedAt: number;
}

export class TdxQuotaExceededError extends UpstreamError {
  constructor(message = 'TDX 本月配額已達保護上限，暫停非必要查詢') {
    super(message, 429);
  }
}

/** 依 UTC+8（台灣時間）計算月份鍵 YYYY-MM */
export function taiwanMonthKey(nowMs: number): string {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 7);
}

/** 組裝 TDX API 網址並加上 $format=JSON 與選填的 $select、$filter */
export function buildTdxUrl(pathOrUrl: string, opts: { select?: readonly string[]; filter?: string } = {}): string {
  const base = pathOrUrl.startsWith('https://') || pathOrUrl.startsWith('http://')
    ? pathOrUrl
    : `${TDX_API_BASE}${pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`}`;
  const u = new URL(base);
  if (!u.searchParams.has('$format')) u.searchParams.set('$format', 'JSON');
  if (opts.select && opts.select.length > 0) u.searchParams.set('$select', opts.select.join(','));
  if (opts.filter) u.searchParams.set('$filter', opts.filter);
  return u.toString().replace(/%24(format|select|filter)=/gi, '$$$1=');
}

interface QueuedTask {
  priority: TdxPriority;
  seq: number;
  task: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

export class TdxClient {
  private readonly db: DatabaseSync | null;
  private readonly creds: { clientId: string; clientSecret: string } | null;
  private readonly quotaConfig: TdxQuotaConfig;
  private readonly minIntervalMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onWarn: (message: string) => void;

  private tokenCache: { token: string; expiresAt: number } | null = null;
  private readonly tokenFlight = new InFlight<string>();

  private readonly queue: QueuedTask[] = [];
  private seqCounter = 0;
  private draining = false;
  private lastStartedAt = -Infinity;
  private backoffUntil = 0;

  private readonly memoryUsage = new Map<string, { calls: number; bytes: number }>();
  private warnedMonth: string | null = null;

  stats = {
    tokenRequests: 0,
    apiRequests: 0,
    throttledWaits: 0,
    quotaBlocked: 0,
    totalBytes: 0,
  };

  constructor(opts: TdxClientOptions) {
    this.db = opts.db ?? null;
    this.creds = opts.tdx?.clientId && opts.tdx.clientSecret ? opts.tdx : null;
    this.quotaConfig = {
      monthlyCallLimit: opts.quota?.monthlyCallLimit ?? DEFAULT_TDX_QUOTA_CONFIG.monthlyCallLimit,
      monthlyByteLimit: opts.quota?.monthlyByteLimit ?? DEFAULT_TDX_QUOTA_CONFIG.monthlyByteLimit,
      warnRatio: opts.quota?.warnRatio ?? DEFAULT_TDX_QUOTA_CONFIG.warnRatio,
      pauseRatio: opts.quota?.pauseRatio ?? DEFAULT_TDX_QUOTA_CONFIG.pauseRatio,
    };
    this.minIntervalMs = opts.minIntervalMs ?? TDX_MIN_INTERVAL_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
    this.onWarn = opts.onWarn ?? ((msg) => console.warn(msg));

    if (this.db) {
      migrate(
        this.db,
        'mapdata/002_tdx_quota',
        `CREATE TABLE tdx_monthly_usage (
           month TEXT PRIMARY KEY,
           calls INTEGER NOT NULL DEFAULT 0,
           bytes INTEGER NOT NULL DEFAULT 0,
           updated_at INTEGER NOT NULL
         );`,
      );
    }
  }

  get enabled(): boolean {
    return this.creds !== null;
  }

  /** 取得當月配額與警告／暫停狀態（供主辦人系統狀態與告警使用） */
  quotaStatus(): TdxQuotaStatus {
    const month = taiwanMonthKey(this.now());
    const { calls, bytes } = this.readUsage(month);
    const { monthlyCallLimit: callLimit, monthlyByteLimit: byteLimit, warnRatio, pauseRatio } = this.quotaConfig;
    const callRatio = callLimit > 0 ? calls / callLimit : 0;
    const byteRatio = byteLimit > 0 ? bytes / byteLimit : 0;
    const maxRatio = Math.max(callRatio, byteRatio);
    const warning = maxRatio >= warnRatio;
    const paused = maxRatio >= pauseRatio;
    const pct = Math.round(maxRatio * 100);
    const mbUsed = (bytes / (1024 * 1024)).toFixed(1);
    const mbLimit = Math.round(byteLimit / (1024 * 1024));
    let warningMessage: string | null = null;
    if (paused) {
      warningMessage = `TDX 本月用量已達 ${pct}%（${calls}/${callLimit} 次、${mbUsed}/${mbLimit} MB），已暫停非必要動態查詢並保留 CCTV 與道路管制`;
    } else if (warning) {
      warningMessage = `TDX 本月用量已達 ${pct}%（${calls}/${callLimit} 次、${mbUsed}/${mbLimit} MB），接近免費方案上限`;
    }
    return {
      enabled: this.enabled,
      month,
      calls,
      bytes,
      callLimit,
      byteLimit,
      callRatio,
      byteRatio,
      warnRatio,
      pauseRatio,
      warning,
      paused,
      warningMessage,
    };
  }

  /** 取得 OAuth access_token，快取至過期前 5 分鐘 */
  async accessToken(): Promise<string> {
    if (!this.creds) throw new UpstreamError('尚未設定 TDX 金鑰');
    const now = this.now();
    if (this.tokenCache && now < this.tokenCache.expiresAt) return this.tokenCache.token;
    return this.tokenFlight.run('token', async () => {
      const latestNow = this.now();
      if (this.tokenCache && latestNow < this.tokenCache.expiresAt) return this.tokenCache.token;
      this.stats.tokenRequests++;
      const { body } = await download(this.fetchImpl, TDX_TOKEN_URL, {
        label: 'TDX 登入',
        timeoutMs: TOKEN_TIMEOUT_MS,
        maxBytes: TOKEN_MAX_BYTES,
        init: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept-Encoding': 'gzip',
          },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: this.creds!.clientId,
            client_secret: this.creds!.clientSecret,
          }).toString(),
        },
      });
      let parsed: { access_token?: string; expires_in?: number };
      try {
        parsed = JSON.parse(new TextDecoder().decode(body)) as typeof parsed;
      } catch {
        throw new UpstreamError('TDX 登入回應格式不正確');
      }
      if (!parsed.access_token) throw new UpstreamError('TDX 登入失敗');
      const ttlS = Math.max(60, Number(parsed.expires_in) || 3600);
      const refreshMarginMs = Math.min(TOKEN_REFRESH_MARGIN_S, Math.floor(ttlS / 2)) * 1000;
      this.tokenCache = {
        token: parsed.access_token,
        expiresAt: this.now() + ttlS * 1000 - refreshMarginMs,
      };
      return parsed.access_token;
    });
  }

  /** 呼叫 TDX API 並回傳純文字內容（經過全域節流與配額紀錄） */
  async getText(pathOrUrl: string, opts: TdxRequestOptions = {}): Promise<TdxTextResponse> {
    if (!this.creds) throw new UpstreamError('尚未設定 TDX 金鑰');
    const category = opts.category ?? 'other';
    const essential = opts.essential ?? (category === 'cctv' || category === 'road_alerts');
    const priority: TdxPriority = opts.priority ?? (category === 'road_alerts' ? 'high' : category === 'cctv' ? 'low' : 'normal');

    const preQuota = this.quotaStatus();
    if (preQuota.warning) this.maybeWarn(preQuota);
    if (preQuota.paused && !essential) {
      this.stats.quotaBlocked++;
      throw new TdxQuotaExceededError();
    }

    const url = buildTdxUrl(pathOrUrl, { select: opts.select, filter: opts.filter });
    return this.enqueue(priority, async () => {
      // 排隊等待後再確認一次配額（非必要呼叫可能在排隊期間被別的請求推過 95%）
      const currentQuota = this.quotaStatus();
      if (currentQuota.paused && !essential) {
        this.stats.quotaBlocked++;
        throw new TdxQuotaExceededError();
      }
      const token = await this.accessToken();
      this.stats.apiRequests++;
      const label = opts.label ?? 'TDX';
      try {
        const { res, body } = await download(this.fetchImpl, url, {
          label,
          timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBytes: opts.maxBytes ?? DEFAULT_MAX_BYTES,
          init: {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              'Accept-Encoding': 'gzip',
            },
          },
        });
        this.inspectRateLimitHeaders(res);
        const wireBytes = measureResponseBytes(res, body);
        const fetchedAt = this.now();
        this.recordUsage(taiwanMonthKey(fetchedAt), wireBytes, fetchedAt);
        this.stats.totalBytes += wireBytes;
        const afterQuota = this.quotaStatus();
        if (afterQuota.warning) this.maybeWarn(afterQuota);
        return { text: new TextDecoder().decode(body), bytes: wireBytes, fetchedAt };
      } catch (err) {
        if (err instanceof UpstreamError && err.status === 429) {
          this.backoff(DEFAULT_429_BACKOFF_MS);
        }
        if (err instanceof UpstreamError && err.status === 401) {
          this.tokenCache = null;
        }
        throw err;
      }
    });
  }

  /** 呼叫 TDX API 並解析為 JSON */
  async getJson<T>(pathOrUrl: string, opts: TdxRequestOptions = {}): Promise<TdxJsonResponse<T>> {
    const res = await this.getText(pathOrUrl, opts);
    try {
      return { data: JSON.parse(res.text) as T, bytes: res.bytes, fetchedAt: res.fetchedAt };
    } catch {
      throw new UpstreamError(`${opts.label ?? 'TDX'} 回應格式不正確`);
    }
  }

  private enqueue<T>(priority: TdxPriority, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        priority,
        seq: this.seqCounter++,
        task: task as () => Promise<unknown>,
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      if (!this.draining) void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const readyAt = Math.max(this.lastStartedAt + this.minIntervalMs, this.backoffUntil);
        const wait = readyAt - this.now();
        if (wait > 0) {
          this.stats.throttledWaits++;
          await this.sleep(wait);
        }
        this.backoffUntil = 0;
        this.queue.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.seq - b.seq);
        const item = this.queue.shift()!;
        this.lastStartedAt = this.now();
        try {
          item.resolve(await item.task());
        } catch (err) {
          item.reject(err);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private backoff(ms: number): void {
    const clamped = Math.max(0, Math.min(MAX_BACKOFF_MS, ms));
    this.backoffUntil = Math.max(this.backoffUntil, this.now() + clamped);
  }

  private inspectRateLimitHeaders(res: Response): void {
    const remaining = res.headers.get('ratelimit-remaining');
    const resetSec = Number(res.headers.get('ratelimit-reset'));
    if (remaining !== null && Number(remaining) <= 0 && Number.isFinite(resetSec) && resetSec > 0) {
      this.backoff(resetSec * 1000);
    }
  }

  private readUsage(month: string): { calls: number; bytes: number } {
    if (this.db) {
      const row = this.db
        .prepare('SELECT calls, bytes FROM tdx_monthly_usage WHERE month = ?')
        .get(month) as { calls: number; bytes: number } | undefined;
      return row ? { calls: row.calls, bytes: row.bytes } : { calls: 0, bytes: 0 };
    }
    return this.memoryUsage.get(month) ?? { calls: 0, bytes: 0 };
  }

  private recordUsage(month: string, bytes: number, now: number): void {
    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO tdx_monthly_usage (month, calls, bytes, updated_at)
           VALUES (?, 1, ?, ?)
           ON CONFLICT(month) DO UPDATE SET
             calls = calls + 1,
             bytes = bytes + excluded.bytes,
             updated_at = excluded.updated_at`,
        )
        .run(month, bytes, now);
      return;
    }
    const prev = this.memoryUsage.get(month) ?? { calls: 0, bytes: 0 };
    this.memoryUsage.set(month, { calls: prev.calls + 1, bytes: prev.bytes + bytes });
  }

  private maybeWarn(status: TdxQuotaStatus): void {
    if (!status.warningMessage || this.warnedMonth === status.month) return;
    this.warnedMonth = status.month;
    this.onWarn(`[tdx] ${status.warningMessage}`);
  }
}

function measureResponseBytes(res: Response, body: Uint8Array): number {
  const enc = (res.headers.get('content-encoding') ?? '').toLowerCase();
  if (enc.includes('gzip') || enc.includes('deflate') || enc.includes('br')) {
    const cl = Number(res.headers.get('content-length'));
    if (Number.isFinite(cl) && cl > 0) return Math.floor(cl);
  }
  return body.byteLength;
}
