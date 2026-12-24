/**
 * 大範圍底圖（RecapMapOverview，契約見 shared/recapMap3d.ts）：終點拉遠、整條路線入鏡時，走廊外不再是空白。
 *
 * - 範圍：路線外擴 RECAP_MAP_OVERVIEW_CORRIDOR_M（18 km）。沿路線切成約 40 km 一塊（around 查詢，半徑 18 km），
 *   一塊一塊查、各自快取（失敗的不快取、不造假）；相鄰塊重疊處取到的同一個 OSM 物件以 id 去重。
 * - 只收大尺度要素：highway=motorway|trunk|primary（_link 併入同類）、水域（natural=water、landuse=reservoir|basin、
 *   waterway=riverbank）、都市區（landuse=residential|commercial|retail|industrial）、place=city|town 的點（要有 name）。
 * - 面積小於 RECAP_MAP_OVERVIEW_MIN_AREA_M2 的面不收；線與面用 RECAP_MAP_OVERVIEW_SIMPLIFY_M 簡化；
 *   頂點總數超過 RECAP_MAP_OVERVIEW_MAX_POINTS 時保留離路線近的（同距離面積大的），truncated 為 true。
 * - 海陸不另抓海岸線：由 terrain 的海拔 ≤ 0 判斷（契約）。
 * - 取不齊（任何一塊失敗）就整份省略：影片退回只畫地形。overview 只用在片尾拉遠，**不影響地圖圖層的 complete**。
 *
 * 全部是純函式（build/parse/select）加一個 fetcher（OverpassOverviewFetcher），不連網的部分方便單元測試。
 */
import { createHash } from 'node:crypto';
import {
  RECAP_MAP_OVERVIEW_CORRIDOR_M,
  RECAP_MAP_OVERVIEW_MAX_POINTS,
  RECAP_MAP_OVERVIEW_MIN_AREA_M2,
  RECAP_MAP_OVERVIEW_SIMPLIFY_M,
  RouteCorridor,
  type CorridorVertex,
  type LatLng,
  type RecapMapOverview,
  type RecapMapOverviewPlaceKind,
  type RecapMapOverviewRoadKind,
  type RoutePoint,
} from '@cgel/shared';
import type { KvCache } from '../../mapdata/http.js';
import type { OverpassService } from '../../mapdata/overpass.js';
import { chunkRoute } from '../scene/features.js';
import {
  clipPolylineToCorridor,
  innerRingsOf,
  outerRingsOf,
  pointInRing,
  ringAreaM2,
  ringCentroid,
  simplifyLine,
  simplifyRing,
  toTuples,
  type LatLngTuple,
  type OverpassMapElement,
} from './mapLayer.js';

// ───────────────────────── 查詢 ─────────────────────────

/** 一塊涵蓋的路線長度與取樣：around 的半徑是 18 km，取樣點放疏一點（每 3 km 一點、最多 16 點）就夠 */
const OVERVIEW_SAMPLE_STEP_M = 3000;
const OVERVIEW_CHUNK_MAX_POINTS = 14;
const OVERVIEW_CHUNK_MAX_DIST_M = 40_000;
const OVERVIEW_QUERY_TIMEOUT_MS = 90_000;
export const OVERVIEW_CACHE_VERSION = 'v2';
const OVERVIEW_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const OVERVIEW_BUDGET_VIDEO_MS = 6 * 60_000;

const OVERVIEW_URBAN = 'residential|commercial|retail|industrial';

export function buildOverviewQuery(chunk: readonly LatLng[], radiusM = RECAP_MAP_OVERVIEW_CORRIDOR_M): string {
  const coords = chunk.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(',');
  const a = `(around:${radiusM},${coords})`;
  return (
    `[out:json][timeout:90];(` +
    `way${a}["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link)$"];` +
    `way${a}["natural"="water"];` +
    `way${a}["landuse"~"^(reservoir|basin)$"];` +
    `way${a}["waterway"="riverbank"];` +
    `way${a}["landuse"~"^(${OVERVIEW_URBAN})$"];` +
    `relation${a}["type"="multipolygon"]["natural"="water"];` +
    `relation${a}["type"="multipolygon"]["waterway"="riverbank"];` +
    `relation${a}["type"="multipolygon"]["landuse"~"^(reservoir|basin|${OVERVIEW_URBAN})$"];` +
    `node${a}["name"]["place"~"^(city|town)$"];` +
    `);out geom qt;`
  );
}

// ───────────────────────── 解析 ─────────────────────────

export interface RawOverviewPolygon {
  id: string;
  ring: LatLngTuple[];
  holes?: LatLngTuple[][];
}
export interface RawOverviewRoad {
  id: string;
  kind: RecapMapOverviewRoadKind;
  points: LatLngTuple[];
}
export interface RawOverviewPlace {
  id: string;
  name: string;
  kind: RecapMapOverviewPlaceKind;
  lat: number;
  lng: number;
}
/** 一塊的解析結果（快取的就是這個） */
export interface RawOverviewChunk {
  roads: RawOverviewRoad[];
  water: RawOverviewPolygon[];
  urban: RawOverviewPolygon[];
  places: RawOverviewPlace[];
}

const OVERVIEW_ROAD_KIND: Record<string, RecapMapOverviewRoadKind> = {
  motorway: 'motorway',
  motorway_link: 'motorway',
  trunk: 'trunk',
  trunk_link: 'trunk',
  primary: 'primary',
  primary_link: 'primary',
};

export function classifyOverviewRoad(tags: Record<string, string>): RecapMapOverviewRoadKind | null {
  return tags.highway ? (OVERVIEW_ROAD_KIND[tags.highway] ?? null) : null;
}

/** 水域優先於都市區；不是大尺度要素回 null */
export function classifyOverviewArea(tags: Record<string, string>): 'water' | 'urban' | null {
  const { natural, landuse, waterway } = tags;
  if (natural === 'water' || waterway === 'riverbank' || landuse === 'reservoir' || landuse === 'basin') return 'water';
  if (landuse === 'residential' || landuse === 'commercial' || landuse === 'retail' || landuse === 'industrial') return 'urban';
  return null;
}

/** 面（外環＋洞）的簡化：外環簡化後面積不足下限就丟掉；洞只留落在外環內且面積也不太小的 */
function polygonOf(ring: LatLngTuple[], holes: LatLngTuple[][]): { ring: LatLngTuple[]; holes?: LatLngTuple[][] } | null {
  const outer = simplifyRing(ring, RECAP_MAP_OVERVIEW_SIMPLIFY_M);
  if (outer.length < 3 || ringAreaM2(outer) < RECAP_MAP_OVERVIEW_MIN_AREA_M2) return null;
  const kept = holes
    .map((h) => simplifyRing(h, RECAP_MAP_OVERVIEW_SIMPLIFY_M))
    .filter((h) => h.length >= 3 && ringAreaM2(h) >= RECAP_MAP_OVERVIEW_MIN_AREA_M2 / 4 && pointInRing(h[0]![0], h[0]![1], outer));
  return kept.length > 0 ? { ring: outer, holes: kept } : { ring: outer };
}

/** 解析一塊 `out geom` 回應。沒有 name 的 place 不收（不自己編名字）；太小的面丟掉 */
export function parseOverviewElements(elements: readonly OverpassMapElement[]): RawOverviewChunk {
  const out: RawOverviewChunk = { roads: [], water: [], urban: [], places: [] };
  for (const e of elements) {
    const tags = e.tags ?? {};
    const prefix = (e.type === 'relation' ? 'r' : e.type === 'node' ? 'n' : 'w') + e.id;
    if (e.type === 'node') {
      const name = tags.name?.trim();
      const place = tags.place;
      if (!name || (place !== 'city' && place !== 'town')) continue;
      if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
      out.places.push({ id: prefix, name, kind: place, lat: Math.round(e.lat! * 1e6) / 1e6, lng: Math.round(e.lon! * 1e6) / 1e6 });
      continue;
    }
    if (e.type === 'way') {
      const road = classifyOverviewRoad(tags);
      if (road) {
        const pts = simplifyLine(toTuples(e.geometry), RECAP_MAP_OVERVIEW_SIMPLIFY_M);
        if (pts.length >= 2) out.roads.push({ id: prefix, kind: road, points: pts });
        continue;
      }
    }
    const kind = classifyOverviewArea(tags);
    if (!kind) continue;
    const inners = innerRingsOf(e);
    outerRingsOf(e).forEach((ring, i) => {
      const poly = polygonOf(ring, inners.filter((h) => h[0] && pointInRing(h[0][0], h[0][1], ring)));
      if (poly) out[kind].push({ id: `${prefix}:${i}`, ...poly });
    });
  }
  return out;
}

// ───────────────────────── 選取 ─────────────────────────

export interface SelectOverviewOptions {
  corridorM?: number;
  maxPoints?: number;
}

/** 路線抽稀（每約 stepM 一點），讓 18 km 的走廊查詢不必掃幾萬段 */
function thinRoute(route: readonly CorridorVertex[], stepM: number): CorridorVertex[] {
  const out: CorridorVertex[] = [];
  let next = -Infinity;
  for (const p of route) {
    if (p.distM >= next) {
      out.push(p);
      next = p.distM + stepM;
    }
  }
  const last = route[route.length - 1];
  if (last && out[out.length - 1] !== last) out.push(last);
  return out;
}

const polygonPointCount = (p: { ring: readonly unknown[]; holes?: readonly (readonly unknown[])[] }) =>
  p.ring.length + (p.holes?.reduce((n, h) => n + h.length, 0) ?? 0);

/**
 * 合併各塊（相同 OSM id 只留一個）、依 18 km 走廊裁切、頂點數超過上限時保留離路線近的。
 * - 道路：只留走廊內的連續片段（兩端各多留一點）；
 * - 面：有任一頂點（取樣）在走廊內、或路線穿過面內部才收；
 * - place：離路線 ≤ 走廊；同名同種類只留離路線最近的一個。
 */
export function selectOverview(
  chunks: readonly RawOverviewChunk[],
  route: readonly CorridorVertex[],
  opts: SelectOverviewOptions = {},
): RecapMapOverview {
  const corridorM = opts.corridorM ?? RECAP_MAP_OVERVIEW_CORRIDOR_M;
  const maxPoints = opts.maxPoints ?? RECAP_MAP_OVERVIEW_MAX_POINTS;
  const thin = thinRoute(route, 1000);
  const corridor = new RouteCorridor(thin, 3000);
  const offOf = (lat: number, lng: number) => corridor.locate({ lat, lng }, corridorM)?.offRouteM ?? null;
  const inside = (lat: number, lng: number) => offOf(lat, lng) !== null;

  const roadById = new Map<string, RawOverviewRoad>();
  const waterById = new Map<string, RawOverviewPolygon>();
  const urbanById = new Map<string, RawOverviewPolygon>();
  const placeById = new Map<string, RawOverviewPlace>();
  for (const c of chunks) {
    for (const r of c.roads) roadById.set(r.id, r);
    for (const w of c.water) waterById.set(w.id, w);
    for (const u of c.urban) urbanById.set(u.id, u);
    for (const p of c.places) placeById.set(p.id, p);
  }
  const sorted = <T extends { id: string }>(m: Map<string, T>) => [...m.values()].sort((a, b) => (a.id < b.id ? -1 : 1));

  // 面：離路線的距離＝（取樣頂點、重心）裡最近的；路線穿過面內部時為 0
  const samples = thin.length > 400 ? thin.filter((_, i) => i % Math.ceil(thin.length / 400) === 0) : thin;
  const pickPolys = (list: RawOverviewPolygon[]) => {
    const out: Array<{ poly: RawOverviewPolygon; off: number; area: number }> = [];
    for (const poly of list) {
      let off: number | null = null;
      const step = Math.max(1, Math.floor(poly.ring.length / 24));
      const consider = (lat: number, lng: number) => {
        const o = offOf(lat, lng);
        if (o !== null && (off === null || o < off)) off = o;
      };
      for (let i = 0; i < poly.ring.length; i += step) consider(poly.ring[i]![0], poly.ring[i]![1]);
      const c = ringCentroid(poly.ring);
      consider(c.lat, c.lng);
      if (off === null && samples.some((s) => pointInRing(s.lat, s.lng, poly.ring))) off = 0;
      if (off !== null) out.push({ poly, off, area: ringAreaM2(poly.ring) });
    }
    return out;
  };
  const waterC = pickPolys(sorted(waterById));
  const urbanC = pickPolys(sorted(urbanById));

  const roadC: Array<{ id: string; kind: RecapMapOverviewRoadKind; points: LatLngTuple[]; off: number }> = [];
  for (const r of sorted(roadById)) {
    clipPolylineToCorridor(r.points, inside).forEach((points, i) => {
      let off = Infinity;
      for (const p of points) off = Math.min(off, offOf(p[0], p[1]) ?? corridorM);
      roadC.push({ id: `${r.id}:${i}`, kind: r.kind, points, off });
    });
  }

  const placeBest = new Map<string, RawOverviewPlace & { off: number }>();
  for (const p of sorted(placeById)) {
    const off = offOf(p.lat, p.lng);
    if (off === null) continue;
    const key = `${p.kind}:${p.name}`;
    const prev = placeBest.get(key);
    if (!prev || off < prev.off) placeBest.set(key, { ...p, off });
  }

  // 頂點上限：離路線近的、面積大的優先；放不下的跳過、繼續看更小的（小的可能放得下）
  type Item = { key: 'road' | 'water' | 'urban'; idx: number; off: number; area: number; pts: number };
  const items: Item[] = [
    ...roadC.map((r, idx): Item => ({ key: 'road', idx, off: r.off, area: 0, pts: r.points.length })),
    ...waterC.map((w, idx): Item => ({ key: 'water', idx, off: w.off, area: w.area, pts: polygonPointCount(w.poly) })),
    ...urbanC.map((u, idx): Item => ({ key: 'urban', idx, off: u.off, area: u.area, pts: polygonPointCount(u.poly) })),
  ];
  const total = items.reduce((n, it) => n + it.pts, 0);
  let truncated = false;
  const keep = { road: new Set<number>(), water: new Set<number>(), urban: new Set<number>() };
  if (total <= maxPoints) {
    for (const it of items) keep[it.key].add(it.idx);
  } else {
    truncated = true;
    // 道路先於面（拉遠時道路是辨識路線所在的主要線索），各自依離路線距離、面積排序
    const rank = (it: Item) => (it.key === 'road' ? 0 : 1);
    items.sort((a, b) => rank(a) - rank(b) || a.off - b.off || b.area - a.area || a.idx - b.idx);
    let used = 0;
    for (const it of items) {
      if (used + it.pts > maxPoints) continue;
      used += it.pts;
      keep[it.key].add(it.idx);
    }
  }

  const polyOut = (c: Array<{ poly: RawOverviewPolygon }>, set: Set<number>) =>
    c.filter((_, i) => set.has(i)).map(({ poly }) => (poly.holes && poly.holes.length > 0 ? { ring: poly.ring, holes: poly.holes } : { ring: poly.ring }));
  return {
    roads: roadC.filter((_, i) => keep.road.has(i)).map((r) => ({ kind: r.kind, points: r.points })),
    water: polyOut(waterC, keep.water),
    urban: polyOut(urbanC, keep.urban),
    places: [...placeBest.values()]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1))
      .map(({ name, kind, lat, lng }) => ({ name, kind, lat, lng })),
    truncated,
  };
}

/** 輸出的頂點總數（驗證用） */
export function overviewVertexCount(o: RecapMapOverview): number {
  return (
    o.roads.reduce((n, r) => n + r.points.length, 0) +
    o.water.reduce((n, p) => n + polygonPointCount(p), 0) +
    o.urban.reduce((n, p) => n + polygonPointCount(p), 0) +
    o.places.length
  );
}

// ───────────────────────── 取得 ─────────────────────────

export interface OverviewResult {
  /** 全部塊都取到才有；否則 null（整份省略，影片退回只畫地形） */
  overview: RecapMapOverview | null;
  chunksTotal: number;
  chunksFailed: number;
  /** 實際送出查詢的塊數（不含快取命中）與重試（含失敗後再查）次數 */
  queried: number;
  retries: number;
  error: string | null;
  elapsedMs: number;
}

export interface OverviewFetcher {
  fetch(points: readonly RoutePoint[], opts?: { deadlineAt?: number }): Promise<OverviewResult>;
}

function chunkKey(chunk: readonly LatLng[]): string {
  const raw = chunk.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(';');
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16);
  return `recap:overview:${OVERVIEW_CACHE_VERSION}:${RECAP_MAP_OVERVIEW_CORRIDOR_M}:${hash}`;
}

export class OverpassOverviewFetcher implements OverviewFetcher {
  constructor(
    private readonly overpass: OverpassService,
    private readonly cache: KvCache,
    private readonly now: () => number = Date.now,
  ) {}

  async fetch(points: readonly RoutePoint[], opts: { deadlineAt?: number } = {}): Promise<OverviewResult> {
    const startedAt = Date.now();
    const chunkLines = chunkRoute(points, OVERVIEW_SAMPLE_STEP_M, OVERVIEW_CHUNK_MAX_POINTS, OVERVIEW_CHUNK_MAX_DIST_M);
    const got: RawOverviewChunk[] = [];
    let failed = 0;
    let queried = 0;
    let retries = 0;
    let lastError: string | null = null;
    const failuresBefore = this.overpass.failureSnapshot();
    for (const chunk of chunkLines) {
      const key = chunkKey(chunk);
      const hit = this.cache.get<RawOverviewChunk>(key);
      if (hit && this.now() - hit.fetchedAt < OVERVIEW_TTL_MS) {
        got.push(hit.value);
        continue;
      }
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        lastError = 'overview 查詢超過時間預算';
        failed++;
        continue;
      }
      try {
        queried++;
        const data = await this.overpass.fetchJson<{ elements?: OverpassMapElement[]; remark?: string }>(buildOverviewQuery(chunk), {
          retries: 2,
          timeoutMs: OVERVIEW_QUERY_TIMEOUT_MS,
          deadlineAt: opts.deadlineAt,
        });
        const parsed = parseOverviewElements(data.elements ?? []);
        this.cache.set(key, parsed, this.now());
        got.push(parsed);
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        failed++;
      }
    }
    retries = Math.max(0, Object.values(this.overpass.failureSnapshot()).reduce((a, b) => a + b, 0) - Object.values(failuresBefore).reduce((a, b) => a + b, 0));
    const reasons = this.overpass.failureSummary(failuresBefore);
    const elapsedMs = Date.now() - startedAt;
    console.log(
      `[recap-overview] ${this.overpass.sourceLabel}：${chunkLines.length} 塊，查詢 ${queried} 塊，取到 ${chunkLines.length - failed} 塊，耗時 ${Math.round(elapsedMs / 100) / 10} s` +
        (reasons ? `；失敗原因：${reasons}` : ''),
    );
    if (failed > 0) {
      return { overview: null, chunksTotal: chunkLines.length, chunksFailed: failed, queried, retries, error: `${lastError ?? 'overview 查詢失敗'}${reasons ? `（${reasons}）` : ''}`, elapsedMs };
    }
    return { overview: selectOverview(got, points), chunksTotal: chunkLines.length, chunksFailed: 0, queried, retries, error: null, elapsedMs };
  }
}
