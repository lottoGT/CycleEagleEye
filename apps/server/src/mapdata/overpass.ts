/**
 * 沿線補給點：向 Overpass 查超商、加油站、飲水、廁所、單車店。
 *
 * - 依固定的經緯度格子（corridorTiles）查詢與快取，長路線自然切段；不同路線經過同一區共用快取。
 * - 一次請求合併幾個格子，請求之間排隊並間隔，遇到滿載（429 / 502 / 504）換下一台並退避。
 * - 所有查詢（補給點、路名、紀念影片的場景與地圖）共用同一個 request()：HTTP 錯誤、回網頁（HTML 錯誤頁）、空白、
 *   截斷的 JSON、remark 說 runtime error / rate limited，都算「暫時失敗」：換下一台、退避，不快取。
 * - 格子快取 7 天（店家很少變動）。過期的格子重新查失敗時，仍回傳舊資料並標出取得時間。
 * - 一次路線查詢有時間預算，超過預算還沒查到的格子標成失敗、在背景繼續查，下次就有了。
 *
 * 本機模式：有 data/osm/taiwan.sqlite（npm run osm:setup）時，fetchJson／fetchText 改由本機 OSM 資料庫回答
 * （同一份 Overpass QL、同形的 JSON），不再連公用站；沒有資料庫就照舊走公用站。
 *
 * 寫法參考上游 gods-eye-view 的 server/providers/overpass/（MIT，見 LICENSE.gods-eye-view）：
 * 把「HTTP 200 但 remark 是 runtime error / rate limited」當成失敗、不快取。
 */
import { corridorTiles, type CorridorTile, type LatLng, type MapDataSourceStatus, type PoiCategory } from '@cgel/shared';
import type { OsmLocalQuery } from './osmLocal/index.js';
import { QlError } from './osmLocal/index.js';
import { downloadText, InFlight, Throttle, UpstreamError, type FetchLike, type KvCache, type ThrottleDeps } from './http.js';

/**
 * 預設的公用站（依序嘗試，記住上次成功的那台）。出處：OSM wiki「Overpass API」的 Public Overpass API instances 表。
 * - overpass-api.de：FOSSGIS 主站，對網站與 app 的使用政策偏嚴，只當第一順位的慣例；滿載時馬上換下一台。
 * - overpass.private.coffee：表上寫「Previously known as overpass.kumi.systems」，任何專案都可以用、沒有速率限制。
 * - ovp.dresel.systems（亞洲區 api-as）：免費、不需金鑰，每個 IP 最多 4 個並行查詢，要求帶可辨識 app 的 User-Agent（http.ts 已帶）。
 * 要換站台用環境變數 OVERPASS_ENDPOINTS（逗號分隔，config.ts 讀）。
 */
export const OVERPASS_ENDPOINTS = [
  // private.coffee 寫明任何專案可用；overpass-api.de 的使用政策不鼓勵 app 大量使用，排第二
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://ovp.dresel.systems/api-as/interpreter',
];

const TILE_DEG = 0.05;
const TILES_PER_REQUEST = 6;
const TILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 過期太久的格子就不再拿來頂替 */
const TILE_MAX_STALE_MS = 60 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 65_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MIN_INTERVAL_MS = 1500;
const DEFAULT_BUDGET_MS = 45_000;

/** 從 OSM 查到、還沒對應到路線的地點（快取裡存的就是這個） */
export interface OsmPlace {
  id: string;
  category: Exclude<PoiCategory, 'favorite'>;
  name: string;
  brand: string | null;
  lat: number;
  lng: number;
  note: string | null;
}

// ───────────────────────── 解析 ─────────────────────────

const CATEGORY_LABEL: Record<OsmPlace['category'], string> = {
  convenience: '超商',
  fuel: '加油站',
  water: '飲水',
  toilet: '廁所',
  bike_shop: '單車店',
  police: '警察局',
  train_station: '火車站',
};

function categoryOf(tags: Record<string, string>): OsmPlace['category'] | null {
  if (tags.shop === 'convenience') return 'convenience';
  if (tags.amenity === 'fuel') return 'fuel';
  if (tags.amenity === 'drinking_water') return 'water';
  if (tags.amenity === 'toilets') return 'toilet';
  if (tags.shop === 'bicycle') return 'bike_shop';
  if (tags.amenity === 'police') return 'police';
  if ((tags.railway === 'station' || tags.railway === 'halt') && !/subway|light_rail|monorail/.test(tags.station ?? '')) {
    return 'train_station';
  }
  return null;
}

const BRANDS: { brand: string; re: RegExp; category: OsmPlace['category'] }[] = [
  { brand: '7-ELEVEN', re: /7-?eleven|7-11|統一超商|セブン/i, category: 'convenience' },
  { brand: '全家', re: /全家|family\s?mart/i, category: 'convenience' },
  { brand: '萊爾富', re: /萊爾富|hi-?life/i, category: 'convenience' },
  { brand: 'OK', re: /^ok\b|ok\s?mart|ok超商|來來超商/i, category: 'convenience' },
  { brand: '美廉社', re: /美廉社|simple\s?mart/i, category: 'convenience' },
  { brand: '中油', re: /中油|cpc|台灣中油/i, category: 'fuel' },
  { brand: '台塑', re: /台塑|formosa|台亞|福懋/i, category: 'fuel' },
  { brand: '全國', re: /全國加油|npc/i, category: 'fuel' },
];

/** 把 OSM 的 brand / name 統一成畫面用的品牌名稱；認不得就回原本的 brand（或 null） */
export function normalizeBrand(category: OsmPlace['category'], tags: Record<string, string>): string | null {
  const candidates = [tags['brand:zh'], tags.brand, tags['brand:en'], tags.name, tags['name:zh'], tags['name:en'], tags.operator];
  for (const text of candidates) {
    if (!text) continue;
    for (const b of BRANDS) if (b.category === category && b.re.test(text)) return b.brand;
  }
  const raw = tags['brand:zh'] ?? tags.brand;
  return raw ? raw.slice(0, 40) : null;
}

/** 依 OSM tags 與正規化品牌產生顯示名稱（優先帶出分店名） */
export function placeName(
  category: OsmPlace['category'],
  brand: string | null,
  tags: Record<string, string>,
): string {
  const rawName = tags['name:zh']?.trim() || tags.name?.trim() || '';
  const rawBranch = tags['branch:zh']?.trim() || tags.branch?.trim() || '';
  if (rawBranch) {
    const branch =
      category === 'convenience' && !/(?:門市|店)$/.test(rawBranch)
        ? `${rawBranch}門市`
        : rawBranch;
    if (!brand && rawName && rawName.includes(rawBranch)) {
      return (category === 'convenience' && !/(?:門市|店)$/.test(rawName) ? `${rawName}門市` : rawName).slice(0, 80);
    }
    const base = brand || rawName || CATEGORY_LABEL[category];
    return `${base} ${branch}`.slice(0, 80);
  }
  if (rawName) {
    if (brand && rawName.toLowerCase() === brand.toLowerCase()) return brand.slice(0, 80);
    return rawName.slice(0, 80);
  }
  return (brand || CATEGORY_LABEL[category]).slice(0, 80);
}

function noteOf(tags: Record<string, string>): string | null {
  const oh = tags.opening_hours?.trim();
  if (!oh) return null;
  return oh === '24/7' ? '24 小時營業' : `營業時間 ${oh.slice(0, 120)}`;
}

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** HTTP 200 但 remark 說查詢逾時或滿載：丟錯，不可快取成「這裡什麼都沒有」 */
export function assertRemarkOk(remark: unknown): void {
  if (/runtime error|timed out|out of memory|rate_limited|too many requests/.test(String(remark ?? '').toLowerCase())) {
    throw new UpstreamError('Overpass 查詢逾時或滿載');
  }
}

/** 解析 Overpass JSON。remark 是 runtime error 之類的就丟錯（不可快取成「這裡什麼都沒有」） */
export function parseOverpass(text: string): OsmPlace[] {
  let data: { elements?: OverpassElement[]; remark?: string };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new UpstreamError('Overpass 回應不是 JSON');
  }
  assertRemarkOk(data.remark);
  if (!Array.isArray(data.elements)) throw new UpstreamError('Overpass 回應格式不正確');
  return parsePlaces(data.elements);
}

/** 已解析、檢查過的 Overpass elements → 補給點 */
export function parsePlaces(elements: readonly OverpassElement[]): OsmPlace[] {
  const out: OsmPlace[] = [];
  for (const e of elements) {
    const tags = e.tags ?? {};
    const category = categoryOf(tags);
    if (!category) continue;
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;
    const brand = normalizeBrand(category, tags);
    const name = placeName(category, brand, tags);
    out.push({ id: `osm-${e.type[0]}${e.id}`, category, name, brand, lat, lng, note: noteOf(tags) });
  }
  return out;
}

const SELECTORS = [
  'nwr["shop"="convenience"]',
  'nwr["amenity"="fuel"]',
  'nwr["amenity"="drinking_water"]',
  'nwr["amenity"="toilets"]',
  'nwr["shop"="bicycle"]',
  'nwr["amenity"="police"]',
  'nwr["railway"~"^(station|halt)$"]["station"!~"subway|light_rail|monorail"]',
];

export function buildQuery(tiles: readonly CorridorTile[]): string {
  const parts: string[] = [];
  for (const t of tiles) {
    const bbox = `(${t.south},${t.west},${t.north},${t.east})`;
    for (const s of SELECTORS) parts.push(`${s}${bbox};`);
  }
  return `[out:json][timeout:60];(${parts.join('')});out center tags qt;`;
}

const inTile = (t: CorridorTile, p: LatLng) => p.lat >= t.south && p.lat < t.north && p.lng >= t.west && p.lng < t.east;

// ───────────────────────── 服務 ─────────────────────────

export interface OverpassDeps extends ThrottleDeps {
  fetchImpl?: FetchLike;
  cache: KvCache;
  endpoints?: readonly string[];
  /** 一次路線查詢最多等多久（之後在背景繼續） */
  budgetMs?: number;
  /** 本機 OSM 資料；有就不連公用 Overpass */
  local?: OsmLocalQuery | null;
}

/** 公用 Overpass 失敗的原因分類（記錄與統計用） */
export type OverpassFailureReason = 'timeout' | 'rate_limited' | 'server_busy' | 'remark' | 'network' | 'http_error' | 'bad_response' | 'budget';

export function classifyFailure(err: unknown): OverpassFailureReason {
  if (!(err instanceof UpstreamError)) return 'network';
  const m = err.message;
  if (/超過時間預算/.test(m)) return 'budget';
  if (err.status === 429) return 'rate_limited';
  if (err.status === 502 || err.status === 503 || err.status === 504) return 'server_busy';
  if (/逾時或滿載/.test(m)) return 'remark';
  if (/逾時/.test(m)) return 'timeout';
  if (/連不上|中斷/.test(m)) return 'network';
  if (err.status >= 400) return 'http_error';
  return 'bad_response';
}

const FAILURE_LABEL: Record<OverpassFailureReason, string> = {
  timeout: '逾時',
  rate_limited: '429 請求過多',
  server_busy: '502/503/504 伺服器忙碌',
  remark: '查詢逾時或滿載（HTTP 200 附 remark）',
  network: '連線失敗',
  http_error: '其他 HTTP 錯誤',
  bad_response: '回應格式錯誤（網頁、空白或不完整的 JSON）',
  budget: '超過時間預算（沒送出）',
};

export interface CorridorPlaces {
  places: OsmPlace[];
  status: MapDataSourceStatus;
}

export class OverpassService {
  private readonly fetchImpl: FetchLike;
  private readonly throttle: Throttle;
  private readonly inflight = new InFlight<void>();
  private readonly endpoints: readonly string[];
  private readonly now: () => number;
  private readonly budgetMs: number;
  private healthyEndpoint = 0;
  /** 統計：實際送出的請求數（回報用） */
  requests = 0;
  /** 統計：本機 OSM 查詢數 */
  localQueries = 0;
  /** 統計：公用站每次嘗試失敗的原因次數（逐段失敗原因：逾時、429、504…） */
  readonly failures: Record<OverpassFailureReason, number> = {
    timeout: 0, rate_limited: 0, server_busy: 0, remark: 0, network: 0, http_error: 0, bad_response: 0, budget: 0,
  };

  constructor(private readonly deps: OverpassDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.throttle = new Throttle(MIN_INTERVAL_MS, deps);
    this.endpoints = deps.endpoints ?? OVERPASS_ENDPOINTS;
    this.now = deps.now ?? Date.now;
    this.budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  }

  /** 資料來源說明：本機（含資料日期）或公用 Overpass */
  get sourceLabel(): string {
    const local = this.deps.local;
    if (!local) return '公用 Overpass';
    const day = local.meta.dataTimestamp?.slice(0, 10) ?? '日期不明';
    return `本機 OSM（Geofabrik 台灣，資料日期 ${day}）`;
  }

  /** MapDataSourceStatus.source：用本機 OSM 時是 'osm-local'，否則 'overpass' */
  get sourceId(): 'osm-local' | 'overpass' {
    return this.deps.local ? 'osm-local' : 'overpass';
  }

  /**
   * MapDataSourceStatus.fetchedAt：本機資料是「快照日期」（Geofabrik 的資料時間），不是快取寫入時間；
   * 公用站是各查詢實際取得的時間。沒有任何資料（取不到）時一律 null。
   */
  statusTime(fetchedAt: number | null): number | null {
    if (fetchedAt === null) return null;
    const ts = this.deps.local?.meta.dataTimestamp;
    const snapshot = ts ? Date.parse(ts) : NaN;
    return Number.isFinite(snapshot) ? snapshot : fetchedAt;
  }

  /** 失敗原因統計的一行文字（沒有失敗為 null）；since 傳先前的 snapshot 就只算之後新增的 */
  failureSummary(since?: Record<OverpassFailureReason, number>): string | null {
    const parts: string[] = [];
    for (const k of Object.keys(this.failures) as OverpassFailureReason[]) {
      const n = this.failures[k] - (since?.[k] ?? 0);
      if (n > 0) parts.push(`${FAILURE_LABEL[k]} ${n} 次`);
    }
    return parts.length ? parts.join('、') : null;
  }

  failureSnapshot(): Record<OverpassFailureReason, number> {
    return { ...this.failures };
  }

  private runLocal(query: string): string {
    this.localQueries++;
    try {
      return JSON.stringify(this.deps.local!.query(query));
    } catch (err) {
      if (err instanceof QlError) throw new UpstreamError(`本機 OSM 不支援這個查詢：${err.message}`);
      throw err;
    }
  }

  private tileKey(t: CorridorTile) {
    return `overpass:v3:${t.key}`;
  }

  /** 走廊經過的所有格子的地點（還沒篩走廊，呼叫端自己篩） */
  async placesAlong(points: readonly LatLng[], bufferM: number): Promise<CorridorPlaces> {
    const tiles = corridorTiles(points, bufferM, TILE_DEG);
    const now = this.now();
    const fresh = (t: CorridorTile) => {
      const hit = this.deps.cache.get<OsmPlace[]>(this.tileKey(t));
      return hit && now - hit.fetchedAt < TILE_TTL_MS;
    };
    const missing = tiles.filter((t) => !fresh(t));
    let lastError: string | null = null;
    if (missing.length > 0) {
      const batches: CorridorTile[][] = [];
      for (let i = 0; i < missing.length; i += TILES_PER_REQUEST) batches.push(missing.slice(i, i + TILES_PER_REQUEST));
      lastError = await this.runJobs(batches.map((b) => ({ key: b.map((t) => t.key).join('|'), run: () => this.fetchBatch(b) })));
    }

    const places = new Map<string, OsmPlace>();
    let failed = 0;
    let staleUsed = false;
    let oldest: number | null = null;
    for (const t of tiles) {
      const hit = this.deps.cache.get<OsmPlace[]>(this.tileKey(t));
      if (!hit || now - hit.fetchedAt > TILE_MAX_STALE_MS) {
        failed++;
        continue;
      }
      if (now - hit.fetchedAt >= TILE_TTL_MS) staleUsed = true;
      oldest = oldest === null ? hit.fetchedAt : Math.min(oldest, hit.fetchedAt);
      for (const p of hit.value) places.set(p.id, p);
    }
    const state: MapDataSourceStatus['state'] =
      tiles.length === 0 ? 'ok' : failed === tiles.length ? 'error' : failed > 0 || staleUsed ? 'partial' : 'ok';
    let error: string | null = null;
    if (state === 'error') error = lastError ?? 'Overpass 查詢失敗';
    else if (failed > 0) error = `${lastError ?? 'Overpass 查詢失敗'}（${failed}/${tiles.length} 段沒有資料）`;
    else if (staleUsed) error = `${lastError ?? 'Overpass 暫時無法更新'}，部分路段使用較舊的快取`;
    return { places: [...places.values()], status: { source: this.sourceId, state, fetchedAt: this.statusTime(oldest), error } };
  }

  /** 只讀既有快取的沿線地點，絕不發起外部 Overpass 請求 */
  placesAlongCached(points: readonly LatLng[], bufferM: number): CorridorPlaces {
    const tiles = corridorTiles(points, bufferM, TILE_DEG);
    const now = this.now();
    const places = new Map<string, OsmPlace>();
    let missing = 0;
    let staleUsed = false;
    let oldest: number | null = null;
    for (const t of tiles) {
      const hit = this.deps.cache.get<OsmPlace[]>(this.tileKey(t));
      if (!hit || now - hit.fetchedAt > TILE_MAX_STALE_MS) {
        missing++;
        continue;
      }
      if (now - hit.fetchedAt >= TILE_TTL_MS) staleUsed = true;
      oldest = oldest === null ? hit.fetchedAt : Math.min(oldest, hit.fetchedAt);
      for (const p of hit.value) places.set(p.id, p);
    }
    const state: MapDataSourceStatus['state'] =
      tiles.length === 0 ? 'ok' : missing === tiles.length ? 'error' : missing > 0 || staleUsed ? 'partial' : 'ok';
    return {
      places: [...places.values()],
      status: {
        source: this.sourceId,
        state,
        fetchedAt: this.statusTime(oldest),
        error: missing > 0 ? '尚無快取資料' : null,
      },
    };
  }

  /**
   * 同時排隊幾個查詢工作，最多等 budgetMs（超過的在背景繼續）。
   * 回傳最後一個失敗原因（沒有失敗為 null），給呼叫端放進 sources 的 error。
   */
  async runJobs(jobs: readonly { key: string; run: () => Promise<void> }[]): Promise<string | null> {
    let lastError: string | null = null;
    const all = Promise.allSettled(jobs.map((j) => this.inflight.run(j.key, j.run))).then((results) => {
      for (const r of results) if (r.status === 'rejected') lastError = errorText(r.reason);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.budgetMs);
    });
    const outcome = await Promise.race([all.then(() => 'done' as const), budget]);
    clearTimeout(timer);
    if (outcome === 'timeout') return 'Overpass 回應太慢，部分路段還在查詢，稍後重新整理';
    return lastError;
  }

  private async fetchBatch(tiles: CorridorTile[]): Promise<void> {
    const data = await this.fetchJson<{ elements?: OverpassElement[]; remark?: string }>(buildQuery(tiles), { retries: 2 });
    const places = parsePlaces(data.elements ?? []);
    const at = this.now();
    for (const t of tiles) this.deps.cache.set(this.tileKey(t), places.filter((p) => inTile(t, p)), at);
  }

  /**
   * 送一個 Overpass QL 查詢，回傳（已確認是完整 JSON、remark 沒有錯誤的）JSON 文字。
   * 與 fetchJson 同一套重試與換站；給需要原始文字的呼叫端（路名解析）。
   */
  async fetchText(query: string): Promise<string> {
    if (this.deps.local) return this.runLocal(query);
    return (await this.request(query, { retries: 2, timeoutMs: REQUEST_TIMEOUT_MS })).text;
  }

  /**
   * 送出 Overpass QL 查詢並解析 JSON。retries 是每台伺服器最多試幾輪；deadlineAt 是總時間預算。
   * 暫時失敗（見 request）會換站退避，全部站台都失敗才丟 UpstreamError。
   */
  async fetchJson<T extends { remark?: string } = { elements?: unknown[]; remark?: string }>(
    query: string,
    opts: number | { retries?: number; timeoutMs?: number; deadlineAt?: number } = 2,
  ): Promise<T> {
    if (this.deps.local) return JSON.parse(this.runLocal(query)) as T;
    const o = typeof opts === 'number' ? { retries: opts } : opts;
    const { data } = await this.request(query, {
      retries: o.retries ?? 2,
      timeoutMs: o.timeoutMs ?? REQUEST_TIMEOUT_MS,
      deadlineAt: o.deadlineAt,
    });
    return data as T;
  }

  /**
   * 所有公用站查詢的共同核心。每一次嘗試依序換下一台（從上次成功的那台開始），以下都算「暫時失敗」：
   * 連線失敗、逾時、HTTP 非 2xx、回應不是 JSON（網頁錯誤頁、空白、被截斷）、JSON 沒有 elements、
   * remark 說 runtime error / rate limited。暫時失敗一律退避後換站、不快取（呼叫端拿到錯誤就不會寫快取）。
   * HTTP 400（查詢本身有問題）換站也沒用，直接放棄。
   */
  private async request(
    query: string,
    opts: { retries: number; timeoutMs: number; deadlineAt?: number },
  ): Promise<{ text: string; data: { remark?: string; elements?: unknown[] } }> {
    const { retries, timeoutMs: baseTimeoutMs, deadlineAt } = opts;
    let lastErr: unknown = null;
    const totalAttempts = Math.max(1, retries) * this.endpoints.length;
    const startIdx = this.healthyEndpoint % this.endpoints.length;
    for (let attempt = 0; attempt < totalAttempts; attempt++) {
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
        this.failures.budget++;
        throw new UpstreamError('Overpass 查詢超過時間預算');
      }
      const idx = (startIdx + attempt) % this.endpoints.length;
      const endpoint = this.endpoints[idx]!;
      const timeoutMs = deadlineAt !== undefined ? Math.max(2000, Math.min(baseTimeoutMs, deadlineAt - Date.now())) : baseTimeoutMs;
      try {
        const text = await this.throttle.run(() => {
          if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
            throw new UpstreamError('Overpass 查詢超過時間預算');
          }
          this.requests++;
          return downloadText(this.fetchImpl, endpoint, {
            label: 'Overpass',
            timeoutMs,
            maxBytes: MAX_RESPONSE_BYTES,
            init: {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
              body: new URLSearchParams({ data: query }).toString(),
            },
          });
        });
        const data = validateOverpassBody(text);
        this.healthyEndpoint = idx;
        return { text, data };
      } catch (err) {
        lastErr = err;
        this.failures[classifyFailure(err)]++;
        const status = err instanceof UpstreamError ? err.status : 0;
        if (status === 400) break;
        if (deadlineAt !== undefined && Date.now() >= deadlineAt) break;
        this.throttle.backoff(status === 429 ? 10_000 : 2_000 * Math.min(attempt + 1, 3));
      }
    }
    throw lastErr instanceof Error ? lastErr : new UpstreamError('Overpass 查詢失敗');
  }
}

/**
 * HTTP 200 的內容也要驗：公用站滿載時常回 HTML 頁面、空白或斷在一半的 JSON，這些都不能當成「這裡什麼都沒有」。
 * 通過才回傳解析後的物件；否則丟 UpstreamError（呼叫端換站退避）。
 */
export function validateOverpassBody(text: string): { remark?: string; elements?: unknown[] } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    const head = text.trimStart().slice(0, 64).toLowerCase();
    if (head === '') throw new UpstreamError('Overpass 回應是空的');
    if (head.startsWith('<')) throw new UpstreamError('Overpass 回應是網頁（錯誤或滿載頁面），不是 JSON');
    throw new UpstreamError('Overpass 回應不是完整的 JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new UpstreamError('Overpass 回應格式不正確');
  const body = data as { remark?: string; elements?: unknown[] };
  assertRemarkOk(body.remark);
  if (!Array.isArray(body.elements)) throw new UpstreamError('Overpass 回應格式不正確');
  return body;
}

const errorText = (err: unknown) => (err instanceof UpstreamError ? err.message : 'Overpass 查詢失敗');
