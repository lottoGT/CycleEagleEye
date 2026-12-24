/**
 * 3D 地圖版紀念影片的地圖圖層服務（RecapMapLayer）。
 *
 * - 經共用的 OverpassService（節流、雙端點切換、重試）依路線區段查詢，每段結果存進 SQLite KvCache 14 天；
 *   失敗的區段不快取、不造假。已存的區段會保留，下次重試只補缺的。
 * - 只有「所有區段都取到」的完整圖層才存成檔案（DATA_DIR/recap/map/<eventId>.json）。取不齊時回 complete: false，
 *   由呼叫端決定（HTTP 回 503 map_incomplete、影片工作失敗並提示稍後再試）。
 * - 路線改變（簽章不同）時舊檔自動作廢。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  RECAP_MAP_CORRIDOR_M,
  RECAP_MAP_SCENIC_LABEL_CORRIDOR_M,
  RecapMapLayer,
  recapMapBuildingCorridorM,
  recapMapGroundCorridorM,
  type LatLng,
  type RideEvent,
  type RoutePoint,
} from '@cgel/shared';
import type { Clock } from '../../events/store.js';
import type { KvCache } from '../../mapdata/http.js';
import type { OverpassService } from '../../mapdata/overpass.js';
import type { RouteProvider } from '../../room/routeProvider.js';
import { chunkRoute } from '../scene/features.js';
import { OVERVIEW_BUDGET_VIDEO_MS, type OverviewFetcher, type OverviewResult } from './overview.js';
import {
  parseMapElements,
  selectMapLayer,
  type OverpassMapElement,
  type RawMapChunk,
} from './mapLayer.js';

/** 圖層快取時間（14 天），過期後重查失敗時最多再沿用 90 天 */
export const MAP_OSM_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAP_OSM_MAX_STALE_MS = 90 * 24 * 60 * 60 * 1000;
/** 單段查詢長度（建物多的市區一段回應可能很大，所以切細） */
const MAP_CHUNK_STEP_M = 80;
const MAP_CHUNK_MAX_POINTS = 50;
const MAP_CHUNK_MAX_DIST_M = 4000;
/** 地面走廊超過這個寬度（公尺）時單段縮短：around 的範圍隨走廊變大，一段太長 Overpass 會逾時、本機查詢也慢 */
const MAP_WIDE_CHUNK_FROM_CORRIDOR_M = 1000;
const MAP_WIDE_CHUNK_MAX_DIST_M = 2500;
/** 查詢半徑比走廊多留一點，讓建物與區域有餘裕；精確裁切在 selectMapLayer */
const MAP_QUERY_MARGIN_M = 60;
/** 地名標籤的查詢半徑：不隨走廊加寬（標籤自己有走廊，見 mapLayer 的 labelCorridorM；加寬只會多抓用不到的候選） */
const MAP_LABEL_AROUND_M = RECAP_MAP_CORRIDOR_M + MAP_QUERY_MARGIN_M;

/** 這條路線的地圖走廊（公尺）：依路線長度加寬，見 shared 的 recapMapGroundCorridorM／recapMapBuildingCorridorM */
export interface MapCorridors {
  ground: number;
  buildings: number;
}
export function mapCorridorsFor(points: readonly RoutePoint[]): MapCorridors {
  const distM = points.length > 0 ? points[points.length - 1]!.distM : 0;
  return { ground: recapMapGroundCorridorM(distM), buildings: recapMapBuildingCorridorM(distM) };
}
const DEFAULT_MAP_CORRIDORS: MapCorridors = { ground: RECAP_MAP_CORRIDOR_M, buildings: RECAP_MAP_CORRIDOR_M };
/** 景點（景點、海灘、海灣）走較寬的走廊，查詢半徑同樣略放寬 */
const MAP_SCENIC_AROUND_M = RECAP_MAP_SCENIC_LABEL_CORRIDOR_M + 60;
const MAP_QUERY_TIMEOUT_MS = 75_000;
/** HTTP 端點與影片工作各自的 Overpass 總時間預算 */
export const MAP_BUDGET_HTTP_MS = 120_000;
export const MAP_BUDGET_VIDEO_MS = 12 * 60_000;
// v9：多段外環與內環不再提前中止。
const MAP_CACHE_VERSION = 'v9'; // v8（T-20261202-02）：橋不算在標籤上限 300 內（另有上限 400；影片用過橋名牌顯示每一座）；v7（T-20261202-01）：地名標籤新增 bridge（路線走過的橋）、道路帶 bridge 旗標、查詢加 man_made=bridge；v6（T-20261201-02）：地面與建物走廊依路線長度加寬、輸出 corridorM；v5：標籤依種類配額、本機 OSM 新增博物館與主題樂園

export interface MapChunkResult {
  chunks: RawMapChunk[];
  total: number;
  failed: number;
  error: string | null;
}

/** 測試用介面：實際會連 Overpass 的只有 OverpassMapFetcher */
export interface MapOsmFetcher {
  chunks(points: readonly RoutePoint[], opts?: { deadlineAt?: number }): Promise<MapChunkResult>;
}

/** 標籤用的 amenity：學校、政府單位、醫院、寺廟 */
const LABEL_AMENITIES = 'school|college|university|townhall|police|fire_station|courthouse|hospital|place_of_worship';

/**
 * 查詢字串。corridors 給走廊（公尺）：地面（區域、道路、水域）與建物各用自己的半徑（走廊 + 60 m）；
 * 給單一數字時當成兩者的半徑（測試用）；不給就用短途基準走廊 400 m。
 * 地名標籤固定用短途半徑、景點用 2 km 走廊，不隨走廊加寬。
 */
export function buildMapQuery(chunk: readonly LatLng[], corridors: MapCorridors | number = DEFAULT_MAP_CORRIDORS): string {
  const coords = chunk.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(',');
  const radii =
    typeof corridors === 'number' ? { ground: corridors, buildings: corridors } : { ground: corridors.ground + MAP_QUERY_MARGIN_M, buildings: corridors.buildings + MAP_QUERY_MARGIN_M };
  const aroundOf = (r: number) => `(around:${r},${coords})`;
  const ground = aroundOf(radii.ground);
  const bldg = aroundOf(radii.buildings);
  const around = typeof corridors === 'number' ? ground : aroundOf(MAP_LABEL_AROUND_M);
  const scenic = `(around:${Math.max(typeof corridors === 'number' ? corridors : MAP_LABEL_AROUND_M, MAP_SCENIC_AROUND_M)},${coords})`;
  const highways =
    'motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|' +
    'residential|unclassified|service|living_street|road|cycleway|path|footway|track|pedestrian|bridleway';
  return (
    `[out:json][timeout:60];(` +
    `way${bldg}["building"];` +
    `way${ground}["landuse"~"^(forest|grass|meadow|greenfield|farmland|orchard|vineyard|farmyard|plant_nursery|greenhouse_horticulture|residential|commercial|retail|village|industrial|quarry|construction|reservoir|basin|village_green|recreation_ground|cemetery)$"];` +
    `way${ground}["leisure"~"^(park|garden|playground|recreation_ground|golf_course|nature_reserve|pitch)$"];` +
    `way${ground}["natural"~"^(wood|water|scrub|grassland|heath|wetland)$"];` +
    `way${ground}["waterway"="riverbank"];` +
    `relation${ground}["type"="multipolygon"]["natural"~"^(water|wood)$"];` +
    `relation${ground}["type"="multipolygon"]["landuse"~"^(forest|reservoir|basin)$"];` +
    `relation${bldg}["type"="multipolygon"]["building"];` +
    `way${ground}["highway"~"^(${highways})$"];` +
    // 地名標籤（只收有 name 的）：點、小區域用 `out geom`（與上面同一次輸出）
    `node${around}["name"]["natural"="peak"];` +
    `node${around}["name"]["amenity"~"^(${LABEL_AMENITIES})$"];` +
    `node${around}["name"]["office"="government"];` +
    `node${around}["name"]["railway"="station"];` +
    `node${around}["name"]["leisure"="park"];` +
    `way${around}["name"]["amenity"~"^(${LABEL_AMENITIES})$"];` +
    `relation${around}["type"="multipolygon"]["name"]["amenity"~"^(${LABEL_AMENITIES})$"];` +
    `way${around}["name"]["office"="government"];` +
    `way${around}["name"]["leisure"="park"];` +
    `relation${around}["type"="multipolygon"]["name"]["leisure"="park"];` +
    `way${around}["name"]["highway"="cycleway"];` +
    // 橋（T-20261202-01）：man_made=bridge 區域要幾何（取主軸判斷路線是否沿著橋走）；橋上的道路在上面的 highway 查詢已經帶標籤，
    // 但「橋」的 `bridge:name` 與 name 以「橋」結尾的判斷用同一批資料，不需另外查
    `way${around}["name"]["man_made"="bridge"];` +
    `relation${around}["type"="multipolygon"]["name"]["man_made"="bridge"];` +
    `);out geom qt;` +
    // 大區域（機場、國家公園、自然保留區）只要外框，不抓整個幾何，免得拖垮查詢
    `(way${around}["name"]["aeroway"="aerodrome"];relation${around}["name"]["aeroway"="aerodrome"];` +
    `way${around}["name"]["boundary"="national_park"];relation${around}["name"]["boundary"="national_park"];` +
    `way${around}["name"]["leisure"="nature_reserve"];relation${around}["name"]["leisure"="nature_reserve"];` +
    `);out tags bb qt;` +
    // 景點三類（T-30-05）：只收有 name 的；走 2 km 走廊，只要中心點（`out center`），不抓整個幾何
    `(nwr${scenic}["name"]["tourism"~"^(attraction|viewpoint|museum|theme_park)$"];` +
    `nwr${scenic}["name"]["natural"~"^(beach|bay|cape)$"];` +
    `nwr${scenic}["name"]["leisure"="beach_resort"];` +
    `);out center tags qt;`
  );
}

function chunkKey(chunk: readonly LatLng[], corridors: MapCorridors): string {
  const raw = chunk.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(';');
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16);
  return `recap:map:${MAP_CACHE_VERSION}:${corridors.ground}:${corridors.buildings}:${hash}`;
}

/** 一段查不到（市區建物太多、Overpass 逾時）時最多對半切幾次再試 */
const MAP_CHUNK_SPLIT_DEPTH = 3;

export class OverpassMapFetcher implements MapOsmFetcher {
  constructor(
    private readonly overpass: OverpassService,
    private readonly cache: KvCache,
    private readonly now: () => number = Date.now,
  ) {}

  /** 查一段；失敗就把這段對半切（兩半重疊一個點）各查一次再合併，兩半都成功才算成功，不會用缺一半的結果冒充 */
  private async fetchChunk(chunk: readonly LatLng[], corridors: MapCorridors, deadlineAt: number | undefined, depth: number): Promise<RawMapChunk> {
    // 切開後成功的小段各自快取：下次重試只補還沒取到的那幾小段，不會每次從頭來而耗盡時間預算
    if (depth > 0) {
      const hit = this.cache.get<RawMapChunk>(chunkKey(chunk, corridors));
      if (hit && this.now() - hit.fetchedAt < MAP_OSM_TTL_MS) return hit.value;
    }
    try {
      const data = await this.overpass.fetchJson<{ elements?: OverpassMapElement[]; remark?: string }>(buildMapQuery(chunk, corridors), {
        retries: depth === 0 ? 2 : 1,
        timeoutMs: MAP_QUERY_TIMEOUT_MS,
        deadlineAt,
      });
      const parsed = parseMapElements(data.elements ?? []);
      if (depth > 0) this.cache.set(chunkKey(chunk, corridors), parsed, this.now());
      return parsed;
    } catch (err) {
      if (depth >= MAP_CHUNK_SPLIT_DEPTH || chunk.length < 4 || (deadlineAt !== undefined && Date.now() >= deadlineAt)) throw err;
      const mid = Math.floor(chunk.length / 2);
      const a = await this.fetchChunk(chunk.slice(0, mid + 1), corridors, deadlineAt, depth + 1);
      const b = await this.fetchChunk(chunk.slice(mid), corridors, deadlineAt, depth + 1);
      return {
        buildings: [...a.buildings, ...b.buildings],
        areas: [...a.areas, ...b.areas],
        roads: [...a.roads, ...b.roads],
        labels: [...(a.labels ?? []), ...(b.labels ?? [])],
      };
    }
  }

  async chunks(points: readonly RoutePoint[], opts: { deadlineAt?: number } = {}): Promise<MapChunkResult> {
    const corridors = mapCorridorsFor(points);
    const maxDistM = corridors.ground > MAP_WIDE_CHUNK_FROM_CORRIDOR_M ? MAP_WIDE_CHUNK_MAX_DIST_M : MAP_CHUNK_MAX_DIST_M;
    const chunkLines = chunkRoute(points, MAP_CHUNK_STEP_M, MAP_CHUNK_MAX_POINTS, maxDistM);
    const out: RawMapChunk[] = [];
    let failed = 0;
    let lastError: string | null = null;
    const now = this.now();
    const failuresBefore = this.overpass.failureSnapshot();
    const startedAt = Date.now();
    for (const chunk of chunkLines) {
      const key = chunkKey(chunk, corridors);
      const hit = this.cache.get<RawMapChunk>(key);
      if (hit && now - hit.fetchedAt < MAP_OSM_TTL_MS) {
        out.push(hit.value);
        continue;
      }
      const useStale = () => {
        if (hit && now - hit.fetchedAt <= MAP_OSM_MAX_STALE_MS) {
          out.push(hit.value);
          return true;
        }
        return false;
      };
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        lastError = 'Overpass 查詢超過時間預算';
        if (!useStale()) failed++;
        continue;
      }
      try {
        out.push(await this.fetchChunk(chunk, corridors, opts.deadlineAt, 0));
        this.cache.set(key, out[out.length - 1]!, this.now());
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (!useStale()) failed++;
      }
    }
    // 逐段失敗原因（逾時、429、504…）與資料來源寫進 log，也附在 error 給呼叫端看
    const reasons = this.overpass.failureSummary(failuresBefore);
    console.log(
      `[recap-map] ${this.overpass.sourceLabel}：${chunkLines.length} 段，取到 ${chunkLines.length - failed} 段，耗時 ${Math.round((Date.now() - startedAt) / 1000)} s` +
        (reasons ? `；失敗原因：${reasons}` : ''),
    );
    const error = failed > 0 ? `${lastError ?? '地圖查詢失敗'}${reasons ? `（${reasons}）` : ''}` : null;
    return { chunks: out, total: chunkLines.length, failed, error };
  }
}

export interface MapLayerDeps {
  routes: RouteProvider;
  clock: Clock;
  dataDir: string;
  fetcher: MapOsmFetcher;
  /** 大範圍底圖（終點拉遠用）；沒給就不查。失敗只讓 overview 缺席，不影響 complete */
  overview?: OverviewFetcher;
}

export interface BuiltMapLayer {
  layer: RecapMapLayer;
  /** 所有路線區段都取到才為 true；只有 true 的才存檔 */
  complete: boolean;
  chunksTotal: number;
  chunksFailed: number;
  cached: boolean;
  /** 這次有查大範圍底圖時的統計（快取命中沒有）；overview 為 null 表示沒取齊，layer.overview 缺席 */
  overviewStats?: Omit<OverviewResult, 'overview'>;
}

/** overview 取不齊後多久內不再重試（避免每次請求都重打一輪） */
const OVERVIEW_RETRY_COOLDOWN_MS = 10 * 60_000;

/** 路線簽章：路線改了（點數、起終點、長度、抽樣點）就重新取 */
export function routeSignature(points: readonly RoutePoint[]): string {
  const h = createHash('sha1');
  const corridors = mapCorridorsFor(points);
  h.update(`${MAP_CACHE_VERSION}|${corridors.ground}|${corridors.buildings}|${points.length}`);
  const step = Math.max(1, Math.floor(points.length / 40));
  for (let i = 0; i < points.length; i += step) {
    const p = points[i]!;
    h.update(`|${p.lat.toFixed(5)},${p.lng.toFixed(5)},${Math.round(p.distM)}`);
  }
  const last = points[points.length - 1]!;
  h.update(`|${last.lat.toFixed(5)},${last.lng.toFixed(5)},${Math.round(last.distM)}`);
  return h.digest('hex').slice(0, 20);
}

export interface MapLayerOptions {
  budgetMs?: number;
  /** 無路線活動由遮罩後軌跡推導出的影片路線；有路線活動不傳 */
  derivedRoute?: {
    points: RoutePoint[];
    cacheKey: string;
  };
}

export class MapLayerService {
  private inFlight = new Map<string, Promise<BuiltMapLayer>>();

  constructor(private readonly deps: MapLayerDeps) {}

  private sanitizeCacheKey(key: string): string {
    return key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'derived';
  }

  private cachePath(eventId: string, cacheKey?: string) {
    const file = cacheKey ? `${eventId}.${this.sanitizeCacheKey(cacheKey)}.json` : `${eventId}.json`;
    return path.join(this.deps.dataDir, 'recap', 'map', file);
  }

  invalidate(eventId: string): void {
    for (const key of [...this.inFlight.keys()]) {
      if (key === eventId || key.startsWith(`${eventId}:`)) this.inFlight.delete(key);
    }
    fs.rmSync(this.cachePath(eventId), { force: true });
    const dir = path.join(this.deps.dataDir, 'recap', 'map');
    if (fs.existsSync(dir)) {
      const prefix = `${eventId}.`;
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith(prefix) && name.endsWith('.json')) {
          fs.rmSync(path.join(dir, name), { force: true });
        }
      }
    }
  }

  deleteEvent(eventId: string): void {
    this.invalidate(eventId);
  }

  private readCache(eventId: string, sig: string, cacheKey?: string): RecapMapLayer | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.cachePath(eventId, cacheKey), 'utf8')) as { sig?: string; layer?: unknown };
      if (raw.sig !== sig) return null;
      const parsed = RecapMapLayer.safeParse(raw.layer);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private writeCache(eventId: string, sig: string, layer: RecapMapLayer, cacheKey?: string): void {
    const file = this.cachePath(eventId, cacheKey);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ sig, layer }));
    fs.renameSync(tmp, file);
  }

  /** 活動沒有路線且未傳 derivedRoute 時回 null；其他回圖層（complete 為 false 表示有區段取不到） */
  async layer(event: RideEvent, opts: MapLayerOptions = {}): Promise<BuiltMapLayer | null> {
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    const derived = !event.routeId ? opts.derivedRoute : undefined;
    const points = route && route.points.length >= 2 ? route.points : derived && derived.points.length >= 2 ? derived.points : null;
    if (!points) return null;
    const cacheKey = route && route.points.length >= 2 ? undefined : derived?.cacheKey;
    const sig = routeSignature(points);
    const cached = this.readCache(event.id, sig, cacheKey);
    if (cached) {
      // 舊快取、或上次 overview 沒取齊：補查 overview（只動 overview，其他不重查）；失敗照樣回原圖層
      if (cached.overview === undefined && this.deps.overview) {
        const sup = await this.supplementOverview(event.id, sig, points, cached, opts.budgetMs ?? MAP_BUDGET_HTTP_MS, cacheKey);
        return { layer: sup.layer, complete: true, chunksTotal: 0, chunksFailed: 0, cached: true, ...(sup.stats ? { overviewStats: sup.stats } : {}) };
      }
      return { layer: cached, complete: true, chunksTotal: 0, chunksFailed: 0, cached: true };
    }

    const key = cacheKey ? `${event.id}:${cacheKey}:${sig}` : `${event.id}:${sig}`;
    let p = this.inFlight.get(key);
    if (!p) {
      p = this.build(event.id, sig, points, opts.budgetMs ?? MAP_BUDGET_HTTP_MS, cacheKey).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, p);
    }
    return p;
  }

  private overviewRetryAt = new Map<string, number>();

  private async fetchOverview(points: RoutePoint[], budgetMs: number): Promise<OverviewResult | null> {
    if (!this.deps.overview) return null;
    try {
      return await this.deps.overview.fetch(points, { deadlineAt: Date.now() + Math.min(budgetMs, OVERVIEW_BUDGET_VIDEO_MS) });
    } catch (err) {
      console.log(`[recap-overview] 失敗：${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private async supplementOverview(
    eventId: string,
    sig: string,
    points: RoutePoint[],
    layer: RecapMapLayer,
    budgetMs: number,
    cacheKey?: string,
  ): Promise<{ layer: RecapMapLayer; stats?: Omit<OverviewResult, 'overview'> }> {
    const key = cacheKey ? `${eventId}:${cacheKey}:${sig}` : `${eventId}:${sig}`;
    if ((this.overviewRetryAt.get(key) ?? 0) > Date.now()) return { layer };
    const res = await this.fetchOverview(points, budgetMs);
    if (!res) return { layer };
    const { overview, ...stats } = res;
    if (!overview) {
      this.overviewRetryAt.set(key, Date.now() + OVERVIEW_RETRY_COOLDOWN_MS);
      return { layer, stats };
    }
    const next = { ...layer, overview };
    this.writeCache(eventId, sig, next, cacheKey);
    return { layer: next, stats };
  }

  private async build(eventId: string, sig: string, points: RoutePoint[], budgetMs: number, cacheKey?: string): Promise<BuiltMapLayer> {
    const res = await this.deps.fetcher.chunks(points, { deadlineAt: Date.now() + budgetMs });
    const corridors = mapCorridorsFor(points);
    let layer = selectMapLayer(res.chunks, points, { groundCorridorM: corridors.ground, buildingCorridorM: corridors.buildings });
    const complete = res.failed === 0;
    let overviewStats: Omit<OverviewResult, 'overview'> | undefined;
    if (complete) {
      // overview 只用在片尾拉遠：取不齊就整份省略（不拿殘缺資料冒充），也不讓地圖圖層變成未完成
      const ov = await this.fetchOverview(points, budgetMs);
      if (ov) {
        const { overview, ...stats } = ov;
        overviewStats = stats;
        if (overview) layer = { ...layer, overview };
        else this.overviewRetryAt.set(cacheKey ? `${eventId}:${cacheKey}:${sig}` : `${eventId}:${sig}`, Date.now() + OVERVIEW_RETRY_COOLDOWN_MS);
      }
      this.writeCache(eventId, sig, layer, cacheKey);
    }
    return { layer, complete, chunksTotal: res.total, chunksFailed: res.failed, cached: false, ...(overviewStats ? { overviewStats } : {}) };
  }
}
