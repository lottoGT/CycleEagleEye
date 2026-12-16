/**
 * 沿線路名與鄉鎮市區：向 Overpass 查路線走廊內的道路與行政區，配對、合併成 RouteRoadLabelsResponse。
 *
 * 道路：依固定的經緯度格子（同補給點）查 way[highway]，帶完整幾何，格子各自快取。
 *   - 只查有 name 或 ref 的道路（沒有名字沒有編號的道路無法標示，也不拿來和有名字的道路競爭）
 *   - 不查 service、track、footway、path 等：不是路名要標的對象
 * 鄉鎮市區：沿路線約每 1 km 取一點，用 Overpass 的 is_in 一次查一批點落在哪個行政區（admin_level 7 或 8），
 *   每個點的結果各自快取；admin_level 4 是直轄市或縣。
 *   台灣 OSM 實測：直轄市的「區」是 7（大安區、沙鹿區），縣轄的「鄉鎮市」是 8（埔里鎮、麥寮鄉）。
 *
 * 失敗處理：查不到的格子或點不會被當成「這裡沒有路」快取；sources 標 partial 或 error，回傳已查到的部分。
 */
import {
  corridorTiles,
  sampleAlongRoute,
  type CorridorTile,
  type CorridorVertex,
  type LatLng,
  type MapDataSourceStatus,
  type RouteArea,
  type RouteRoadLabelsResponse,
} from '@cgel/shared';
import { type KvCache, UpstreamError } from './http.js';
import { assertRemarkOk, type OverpassService } from './overpass.js';
import { matchRoute, mergeSamples, RoadIndex, ROAD_MATCH_MAX_M, type OsmRoad } from './roadMatch.js';

/** 路網很少變，格子與行政區快取 14 天 */
export const ROAD_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** 過期太久的格子就不再拿來頂替 */
const MAX_STALE_MS = 90 * 24 * 60 * 60 * 1000;
const TILE_DEG = 0.05;
/** 道路回應含完整幾何，一次請求的格子比補給點少 */
const TILES_PER_REQUEST = 3;
/** 行政區取樣間距與每次查詢的點數 */
export const AREA_SAMPLE_M = 1000;
const AREA_POINTS_PER_REQUEST = 100;
/** 單獨查行政區時每批點數較小，降低 Overpass 逾時機率 */
const AREA_ONLY_POINTS_PER_REQUEST = 25;
/** 行政區查詢結果以 0.0005 度（約 50 m）為單位快取 */
const AREA_KEY_DEG = 0.0005;

const HIGHWAYS =
  'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|cycleway';

// ───────────────────────── 道路查詢與解析 ─────────────────────────

export function buildRoadQuery(tiles: readonly CorridorTile[]): string {
  // 「有 name 或有 ref」用兩個單純的鍵存在條件聯集：比對鍵名的正規表示式便宜很多
  const parts = tiles.flatMap((t) => {
    const bbox = `(${t.south},${t.west},${t.north},${t.east})`;
    return [`way["highway"~"^(${HIGHWAYS})$"]["name"]${bbox};`, `way["highway"~"^(${HIGHWAYS})$"]["ref"]${bbox};`];
  });
  return `[out:json][timeout:60];(${parts.join('')});out geom qt;`;
}

interface WayElement {
  type: string;
  id: number;
  tags?: Record<string, string>;
  geometry?: ({ lat: number; lon: number } | null)[];
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** 解析 way 的 `out geom` 回應；remark 是 runtime error 之類的就丟錯 */
export function parseRoads(text: string): OsmRoad[] {
  let data: { elements?: WayElement[]; remark?: string };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new UpstreamError('Overpass 回應不是 JSON');
  }
  assertRemarkOk(data.remark);
  if (!Array.isArray(data.elements)) throw new UpstreamError('Overpass 回應格式不正確');
  const out: OsmRoad[] = [];
  for (const e of data.elements) {
    if (e.type !== 'way' || !e.tags?.highway || !e.geometry) continue;
    const name = (e.tags['name:zh'] ?? e.tags.name)?.trim() || null;
    const ref = e.tags.ref?.trim() || null;
    if (!name && !ref) continue;
    const geom: [number, number][] = [];
    for (const g of e.geometry) if (g) geom.push([round6(g.lat), round6(g.lon)]);
    if (geom.length < 2) continue;
    const structure = ['bridge', 'tunnel'].some((k) => e.tags![k] && e.tags![k] !== 'no');
    out.push({ id: e.id, highway: e.tags.highway, name, ref, network: e.tags.network ?? null, structure, geom });
  }
  return out;
}

const overlaps = (t: CorridorTile, r: OsmRoad) => {
  let s = Infinity;
  let n = -Infinity;
  let w = Infinity;
  let e = -Infinity;
  for (const [la, ln] of r.geom) {
    if (la < s) s = la;
    if (la > n) n = la;
    if (ln < w) w = ln;
    if (ln > e) e = ln;
  }
  return n >= t.south && s < t.north && e >= t.west && w < t.east;
};

// ───────────────────────── 行政區查詢與解析 ─────────────────────────

export interface AreaHit {
  name: string;
  county: string | null;
}

export function buildAreaQuery(points: readonly LatLng[]): string {
  const parts = points.map(
    (p, i) =>
      `is_in(${p.lat.toFixed(5)},${p.lng.toFixed(5)})->.a${i};` +
      `area.a${i}[boundary=administrative][admin_level~"^(4|7|8)$"]->.b${i};` +
      `foreach.b${i}(convert x ::id=id(),idx="${i}",al=t["admin_level"],name=t["name"];out;);`,
  );
  return `[out:json][timeout:90];${parts.join('')}`;
}

/** 解析 is_in 回應：每個點取最深的鄉鎮市區（8 優先於 7）與所屬縣市（4）。沒有鄉鎮市區的點為 null */
export function parseAreas(text: string, count: number): (AreaHit | null)[] {
  let data: { elements?: { tags?: Record<string, string> }[]; remark?: string };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new UpstreamError('Overpass 回應不是 JSON');
  }
  assertRemarkOk(data.remark);
  if (!Array.isArray(data.elements)) throw new UpstreamError('Overpass 回應格式不正確');
  const district: (AreaHit | null)[] = Array.from({ length: count }, () => null);
  const level = new Array<number>(count).fill(0);
  const county = new Array<string | null>(count).fill(null);
  for (const e of data.elements) {
    const idx = Number(e.tags?.idx);
    const al = Number(e.tags?.al);
    const name = e.tags?.name?.trim();
    if (!Number.isInteger(idx) || idx < 0 || idx >= count || !name) continue;
    if (al === 4) county[idx] = name;
    else if ((al === 7 || al === 8) && al > level[idx]!) {
      level[idx] = al;
      district[idx] = { name, county: null };
    }
  }
  return district.map((d, i) => (d ? { ...d, county: county[i] ?? null } : null));
}

/** 取樣點連續同一區（名稱與縣市都相同）合併成一段，分界取兩個取樣點的中點。沒有區的點不輸出 */
export function mergeAreas(
  samples: readonly { distM: number; area: AreaHit | null | undefined }[],
  totalM: number,
): RouteArea[] {
  const out: RouteArea[] = [];
  samples.forEach((s, i) => {
    if (!s.area) return;
    const start = i === 0 ? 0 : (samples[i - 1]!.distM + s.distM) / 2;
    const end = i === samples.length - 1 ? totalM : (s.distM + samples[i + 1]!.distM) / 2;
    const last = out.at(-1);
    if (last && last.name === s.area.name && last.county === s.area.county && Math.abs(last.endDistM - Math.round(start)) <= 1) {
      last.endDistM = Math.round(end);
    } else out.push({ startDistM: Math.round(start), endDistM: Math.round(end), name: s.area.name, county: s.area.county });
  });
  return out;
}

// ───────────────────────── 服務 ─────────────────────────

export interface RoadLabelDeps {
  overpass: OverpassService;
  cache: KvCache;
  now: () => number;
}

/** 快取裡的行政區：area 為 null 表示「查過了，這個點不在任何鄉鎮市區（例如海上）」 */
interface AreaCacheValue {
  area: AreaHit | null;
}

export class RoadLabelService {
  /** 統計：實際送出的行政區查詢數與道路格子數（回報用） */
  stats = { roadTilesFetched: 0, areaBatchesFetched: 0 };

  constructor(private readonly deps: RoadLabelDeps) {}

  private roadKey(t: CorridorTile) {
    return `roadlabels:roads:v1:${t.key}`;
  }
  private areaKey(p: LatLng) {
    return `roadlabels:area:v1:${Math.round(p.lat / AREA_KEY_DEG)}:${Math.round(p.lng / AREA_KEY_DEG)}`;
  }

  /** 只要沿線道路（路名牌用）；行政區另外由 areasOnly 查。與 labels() 共用道路格子的快取 */
  roadsOnly(points: readonly CorridorVertex[]): Promise<RouteRoadLabelsResponse> {
    return this.labels(points, { areas: false });
  }

  async labels(points: readonly CorridorVertex[], parts: { areas?: boolean } = {}): Promise<RouteRoadLabelsResponse> {
    const { cache, now: nowFn } = this.deps;
    const now = nowFn();
    const total = points.at(-1)?.distM ?? 0;

    // ── 道路格子 ──
    const tiles = corridorTiles(points, ROAD_MATCH_MAX_M, TILE_DEG);
    const freshTile = (t: CorridorTile) => {
      const hit = cache.get<OsmRoad[]>(this.roadKey(t));
      return !!hit && now - hit.fetchedAt < ROAD_TTL_MS;
    };
    const missingTiles = tiles.filter((t) => !freshTile(t));

    // ── 行政區取樣點 ──
    const areaPoints = parts.areas === false ? [] : sampleAlongRoute(points, AREA_SAMPLE_M);
    const freshArea = (p: LatLng) => {
      const hit = cache.get<AreaCacheValue>(this.areaKey(p));
      return !!hit && now - hit.fetchedAt < ROAD_TTL_MS;
    };
    const missingAreaPoints = areaPoints.filter((p) => !freshArea(p));

    const jobs: { key: string; run: () => Promise<void> }[] = [];
    for (let i = 0; i < missingTiles.length; i += TILES_PER_REQUEST) {
      const batch = missingTiles.slice(i, i + TILES_PER_REQUEST);
      jobs.push({ key: `roads:${batch.map((t) => t.key).join('|')}`, run: () => this.fetchRoadTiles(batch) });
    }
    for (let i = 0; i < missingAreaPoints.length; i += AREA_POINTS_PER_REQUEST) {
      const batch = missingAreaPoints.slice(i, i + AREA_POINTS_PER_REQUEST);
      jobs.push({ key: `areas:${batch.map((p) => this.areaKey(p)).join('|')}`, run: () => this.fetchAreas(batch) });
    }
    const lastError = jobs.length ? await this.deps.overpass.runJobs(jobs) : null;

    // ── 組裝道路 ──
    const roads = new Map<number, OsmRoad>();
    let tilesFailed = 0;
    let staleUsed = false;
    let oldest: number | null = null;
    for (const t of tiles) {
      const hit = cache.get<OsmRoad[]>(this.roadKey(t));
      if (!hit || now - hit.fetchedAt > MAX_STALE_MS) {
        tilesFailed++;
        continue;
      }
      if (now - hit.fetchedAt >= ROAD_TTL_MS) staleUsed = true;
      oldest = oldest === null ? hit.fetchedAt : Math.min(oldest, hit.fetchedAt);
      for (const r of hit.value) roads.set(r.id, r);
    }
    const index = new RoadIndex([...roads.values()], points[0]!);
    const roadSegments = tilesFailed === tiles.length ? [] : mergeSamples(matchRoute(points, index), total);

    // ── 組裝行政區 ──
    let areaFailed = 0;
    const areaSamples = areaPoints.map((p) => {
      const hit = cache.get<AreaCacheValue>(this.areaKey(p));
      if (!hit || now - hit.fetchedAt > MAX_STALE_MS) {
        areaFailed++;
        return { distM: p.routeDistM, area: null };
      }
      if (now - hit.fetchedAt >= ROAD_TTL_MS) staleUsed = true;
      oldest = oldest === null ? hit.fetchedAt : Math.min(oldest, hit.fetchedAt);
      return { distM: p.routeDistM, area: hit.value.area };
    });
    const areas = mergeAreas(areaSamples, total);

    // ── 狀態 ──
    const units = tiles.length + areaPoints.length;
    const failed = tilesFailed + areaFailed;
    const state: MapDataSourceStatus['state'] =
      units === 0 ? 'ok' : failed === units ? 'error' : failed > 0 || staleUsed ? 'partial' : 'ok';
    let error: string | null = null;
    if (state === 'error') error = lastError ?? 'Overpass 查詢失敗';
    else if (failed > 0) {
      error = `${lastError ?? 'Overpass 查詢失敗'}（道路 ${tilesFailed}/${tiles.length} 段、行政區 ${areaFailed}/${areaPoints.length} 點沒有資料）`;
    } else if (staleUsed) error = `${lastError ?? 'Overpass 暫時無法更新'}，部分資料使用較舊的快取`;
    return { roads: roadSegments, areas, sources: [{ source: this.deps.overpass.sourceId, state, fetchedAt: this.deps.overpass.statusTime(oldest), error }] };
  }

  private async fetchRoadTiles(tiles: CorridorTile[]): Promise<void> {
    const roads = parseRoads(await this.deps.overpass.fetchText(buildRoadQuery(tiles)));
    const at = this.deps.now();
    this.stats.roadTilesFetched += tiles.length;
    for (const t of tiles) this.deps.cache.set(this.roadKey(t), roads.filter((r) => overlaps(t, r)), at);
  }

  private async fetchAreas(points: LatLng[]): Promise<void> {
    const hits = parseAreas(await this.deps.overpass.fetchText(buildAreaQuery(points)), points.length);
    const at = this.deps.now();
    this.stats.areaBatchesFetched++;
    points.forEach((p, i) => this.deps.cache.set<AreaCacheValue>(this.areaKey(p), { area: hits[i] ?? null }, at));
  }

  /**
   * 只查沿線行政區（不查道路幾何），避免被大量道路格拖慢或逾時。
   * 與 labels() 共用相同的 SQLite 快取；每個小批次遇 remark 逾時會自動重試，並遵守 deadlineAt。
   */
  async areasOnly(
    points: readonly CorridorVertex[],
    opts: { deadlineAt?: number } = {},
  ): Promise<{ areas: RouteArea[]; status: MapDataSourceStatus }> {
    const { cache, now: nowFn } = this.deps;
    const now = nowFn();
    const total = points.at(-1)?.distM ?? 0;
    const areaPoints = sampleAlongRoute(points, AREA_SAMPLE_M);
    const freshArea = (p: LatLng) => {
      const hit = cache.get<AreaCacheValue>(this.areaKey(p));
      return !!hit && now - hit.fetchedAt < ROAD_TTL_MS;
    };
    const missing = areaPoints.filter((p) => !freshArea(p));
    let lastError: string | null = null;
    for (let i = 0; i < missing.length; i += AREA_ONLY_POINTS_PER_REQUEST) {
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        lastError = 'Overpass 查詢超過時間預算';
        break;
      }
      const batch = missing.slice(i, i + AREA_ONLY_POINTS_PER_REQUEST);
      try {
        const data = await this.deps.overpass.fetchJson<{ elements?: { tags?: Record<string, string> }[]; remark?: string }>(
          buildAreaQuery(batch),
          { retries: 2, timeoutMs: 25_000, deadlineAt: opts.deadlineAt },
        );
        const hits = parseAreas(JSON.stringify(data), batch.length);
        const at = this.deps.now();
        this.stats.areaBatchesFetched++;
        batch.forEach((p, idx) => cache.set<AreaCacheValue>(this.areaKey(p), { area: hits[idx] ?? null }, at));
      } catch (err) {
        lastError = err instanceof UpstreamError ? err.message : 'Overpass 行政區查詢失敗';
      }
    }

    let areaFailed = 0;
    let staleUsed = false;
    let oldest: number | null = null;
    const areaSamples = areaPoints.map((p) => {
      const hit = cache.get<AreaCacheValue>(this.areaKey(p));
      if (!hit || now - hit.fetchedAt > MAX_STALE_MS) {
        areaFailed++;
        return { distM: p.routeDistM, area: null };
      }
      if (now - hit.fetchedAt >= ROAD_TTL_MS) staleUsed = true;
      oldest = oldest === null ? hit.fetchedAt : Math.min(oldest, hit.fetchedAt);
      return { distM: p.routeDistM, area: hit.value.area };
    });
    const areas = mergeAreas(areaSamples, total);
    const state: MapDataSourceStatus['state'] =
      areaPoints.length === 0 ? 'ok' : areaFailed === areaPoints.length ? 'error' : areaFailed > 0 || staleUsed ? 'partial' : 'ok';
    let error: string | null = null;
    if (state === 'error') error = lastError ?? 'Overpass 行政區查詢失敗';
    else if (areaFailed > 0) error = `${lastError ?? 'Overpass 行政區查詢失敗'}（行政區 ${areaFailed}/${areaPoints.length} 點沒有資料）`;
    else if (staleUsed) error = `${lastError ?? 'Overpass 暫時無法更新'}，部分行政區使用較舊的快取`;
    return { areas, status: { source: this.deps.overpass.sourceId, state, fetchedAt: this.deps.overpass.statusTime(oldest), error } };
  }
}
