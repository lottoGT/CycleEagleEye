/**
 * 3D 地圖版紀念影片的地圖圖層（契約見 shared/recapMap3d.ts）：Overpass 回應解析、建物高度推算、
 * 依路線走廊裁切與建物上限截斷。全部是純函式（不連網路、不讀檔），方便單元測試。
 *
 * 規則：
 * - 高度：有 height 標籤用標籤；有 building:levels 乘每層樓高；都沒有用預設值並標 `default`。
 * - 地面（區域、道路）只收離路線地面走廊以內的、建物只收建物走廊以內的（走廊依路線長度加寬，見 shared 的 recapMapGroundCorridorM／recapMapBuildingCorridorM；
 *   輸出的 corridorM 記錄實際用的值）；建物超過上限時保留離路線近的，truncated 為 true。
 * - 區域：multipolygon 的 inner 環當成洞（holes），只保留落在外環內的洞。
 * - 隧道（tunnel=yes）不畫在地面。
 * - 地名標籤（labels）：只收有 `name` 標籤的（原文，不自己編）；離路線 RECAP_MAP_LABEL_CORRIDOR_M 以內；
 *   同名只留離路線最近的一個；上限 RECAP_MAP_MAX_LABELS。大區域（機場、國家公園、自然保留區）
 *   不抓整個幾何，只取外框（`out bb`），代表點用「外框裡離路線最近的點」估算。
 */
import {
  RECAP_MAP_CORRIDOR_M,
  RECAP_MAP_DEFAULT_BUILDING_HEIGHT_M,
  RECAP_MAP_LABEL_CORRIDOR_M,
  RECAP_MAP_LEVEL_HEIGHT_M,
  RECAP_MAP_MAX_BUILDINGS,
  RECAP_MAP_MAX_LABELS,
  RECAP_MAP_SCENIC_LABEL_CORRIDOR_M,
  RouteCorridor,
  type CorridorVertex,
  type RecapMapAreaKind,
  type RecapMapLabel,
  type RecapMapLabelKind,
  type RecapMapLayer,
  type RecapMapRoadKind,
} from '@cgel/shared';
import { bridgeCenterline, bridgeLabelOf, bridgeOnRoute, bridgeRouteContext, type BridgeSource } from './bridges.js';

/** [lat, lng] */
export type LatLngTuple = [number, number];

export interface RawMapBuilding {
  id: string;
  ring: LatLngTuple[];
  heightM: number;
  heightSource: 'tag' | 'levels' | 'default';
}
export interface RawMapArea {
  id: string;
  kind: RecapMapAreaKind;
  ring: LatLngTuple[];
  holes?: LatLngTuple[][];
}
export interface RawMapRoad {
  id: string;
  kind: RecapMapRoadKind;
  points: LatLngTuple[];
  /** OSM 有 bridge 標籤（且不是 no）：橋上的道路。判斷路線是走在橋上還是橋下的平面道路時用（T-20261202-01） */
  bridge?: true;
}
/**
 * 地名標籤候選（還沒篩走廊）。形狀只留算「離路線最近的代表點」需要的：
 * 點、線（綠園道）、外環（一般區域）、外框（大區域，不抓整個幾何）。
 */
export interface RawMapLabelCandidate {
  id: string;
  name: string;
  kind: RecapMapLabelKind;
  /** 橋的名字來源（kind 為 bridge 才有）：man_made=bridge 區域、bridge:name、name 以「橋」結尾 */
  bridgeSource?: BridgeSource;
  shape:
    | { type: 'point'; point: LatLngTuple }
    | { type: 'line'; points: LatLngTuple[] }
    | { type: 'ring'; ring: LatLngTuple[] }
    | { type: 'bbox'; south: number; west: number; north: number; east: number };
}

/** Overpass 一塊路線區段的解析結果（快取的就是這個） */
export interface RawMapChunk {
  buildings: RawMapBuilding[];
  areas: RawMapArea[];
  roads: RawMapRoad[];
  /** 地名標籤候選；舊快取沒有 */
  labels?: RawMapLabelCandidate[];
}

export interface OverpassMapMember {
  type?: string;
  ref?: number;
  role?: string;
  geometry?: ({ lat: number; lon: number } | null)[];
}
export interface OverpassMapElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  /** node 的座標 */
  lat?: number;
  lon?: number;
  geometry?: ({ lat: number; lon: number } | null)[];
  members?: OverpassMapMember[];
  tags?: Record<string, string>;
  /** `out bb` 的外框 */
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  /** `out center` 的中心 */
  center?: { lat: number; lon: number };
}

const M_PER_DEG_LAT = 111_320;

// ───────────────────────── 高度推算 ─────────────────────────

/** 解析 OSM 長度標籤：「12」「12.5 m」「40ft」「30'」 */
export function parseOsmLengthM(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = raw.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|meter|meters|ft|feet|')?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2];
  return unit === 'ft' || unit === 'feet' || unit === "'" ? n * 0.3048 : n;
}

function parseLevels(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** 建物高度：height 標籤 → 樓層推算 → 預設值（誠實標示來源，畫面上不可把 default 當成真實高度） */
export function inferBuildingHeight(tags: Record<string, string>): {
  heightM: number;
  heightSource: 'tag' | 'levels' | 'default';
} {
  const tagH = parseOsmLengthM(tags.height ?? tags['building:height']);
  if (tagH !== null && tagH > 0 && tagH <= 600) return { heightM: round1(tagH), heightSource: 'tag' };
  const levels = parseLevels(tags['building:levels']);
  if (levels !== null && levels > 0 && levels <= 200) {
    return { heightM: round1(levels * RECAP_MAP_LEVEL_HEIGHT_M), heightSource: 'levels' };
  }
  return { heightM: RECAP_MAP_DEFAULT_BUILDING_HEIGHT_M, heightSource: 'default' };
}

// ───────────────────────── 標籤分類 ─────────────────────────

const SKIP_BUILDINGS = new Set(['no', 'bridge', 'ruins', 'construction', 'collapsed', 'demolished', 'proposed']);

export function isMappableBuilding(tags: Record<string, string>): boolean {
  const b = tags.building;
  if (!b || SKIP_BUILDINGS.has(b)) return false;
  return true;
}

/** 土地利用分類；同一物件有多個標籤時，水域 > 森林 > 公園 > 草地 > 農地 > 住宅 > 工業 */
export function classifyArea(tags: Record<string, string>): RecapMapAreaKind | null {
  const { landuse, natural, leisure, waterway } = tags;
  if (natural === 'water' || waterway === 'riverbank' || landuse === 'reservoir' || landuse === 'basin') return 'water';
  if (landuse === 'forest' || natural === 'wood') return 'forest';
  if (
    leisure === 'park' ||
    leisure === 'garden' ||
    leisure === 'playground' ||
    leisure === 'recreation_ground' ||
    leisure === 'golf_course' ||
    leisure === 'nature_reserve' ||
    leisure === 'pitch' ||
    landuse === 'village_green' ||
    landuse === 'recreation_ground' ||
    landuse === 'cemetery'
  ) {
    return 'park';
  }
  if (
    landuse === 'grass' ||
    landuse === 'meadow' ||
    landuse === 'greenfield' ||
    natural === 'grassland' ||
    natural === 'scrub' ||
    natural === 'heath' ||
    natural === 'wetland'
  ) {
    return 'grass';
  }
  if (
    landuse === 'farmland' ||
    landuse === 'orchard' ||
    landuse === 'vineyard' ||
    landuse === 'farmyard' ||
    landuse === 'plant_nursery' ||
    landuse === 'greenhouse_horticulture'
  ) {
    return 'farmland';
  }
  if (landuse === 'residential' || landuse === 'commercial' || landuse === 'retail' || landuse === 'village') return 'residential';
  if (landuse === 'industrial' || landuse === 'quarry' || landuse === 'construction') return 'industrial';
  return null;
}

const ROAD_KIND: Record<string, RecapMapRoadKind> = {
  motorway: 'motorway',
  motorway_link: 'motorway',
  trunk: 'trunk',
  trunk_link: 'trunk',
  primary: 'primary',
  primary_link: 'primary',
  secondary: 'secondary',
  secondary_link: 'secondary',
  tertiary: 'tertiary',
  tertiary_link: 'tertiary',
  residential: 'residential',
  unclassified: 'residential',
  service: 'residential',
  living_street: 'residential',
  road: 'residential',
  cycleway: 'cycleway',
  path: 'path',
  footway: 'path',
  track: 'path',
  pedestrian: 'path',
  bridleway: 'path',
  steps: 'path',
};

export function classifyRoad(tags: Record<string, string>): RecapMapRoadKind | null {
  const hw = tags.highway;
  if (!hw) return null;
  if (tags.tunnel === 'yes' || tags.tunnel === 'building_passage') return null;
  return ROAD_KIND[hw] ?? null;
}

// ───────────────────────── 地名標籤分類 ─────────────────────────

const GOVERNMENT_AMENITIES = new Set(['townhall', 'police', 'fire_station', 'courthouse']);
const SCHOOL_AMENITIES = new Set(['school', 'college', 'university']);
const SCENIC_TOURISM = new Set(['attraction', 'viewpoint', 'museum', 'theme_park']);

/**
 * 有名字的地點分類（契約：shared/recapMap3d.ts 的 RecapMapLabelKind）。沒有 `name` 回 null（不自己編名字）。
 * 同一個物件有多種標籤時，依下面的順序取第一個符合的。
 */
export function classifyLabel(tags: Record<string, string>): { name: string; kind: RecapMapLabelKind } | null {
  // 橋（T-20261202-01）：名字可能在 bridge:name，沒有 name 也成立，所以先判斷；橋上的自行車道也算橋，不算綠園道
  const bridge = bridgeLabelOf(tags);
  if (bridge) return { name: bridge.name, kind: 'bridge' };
  const name = tags.name?.trim();
  if (!name) return null;
  const { amenity, aeroway, leisure, boundary, natural, highway, railway, office, tourism } = tags;
  let kind: RecapMapLabelKind | null = null;
  if (aeroway === 'aerodrome') kind = 'airport';
  else if (amenity && SCHOOL_AMENITIES.has(amenity)) kind = 'school';
  else if ((amenity && GOVERNMENT_AMENITIES.has(amenity)) || office === 'government') kind = 'government';
  else if (leisure === 'park' || leisure === 'nature_reserve' || boundary === 'national_park') kind = 'park';
  else if (natural === 'peak') kind = 'peak';
  else if (highway === 'cycleway') kind = 'greenway';
  // 景點三類排在車站、醫院、寺廟之前：同時是寺廟又是景點的（常見）要當景點，才吃得到 2 km 走廊與較高的優先序
  else if (natural === 'beach' || leisure === 'beach_resort') kind = 'beach';
  else if (natural === 'bay' || natural === 'cape') kind = 'bay';
  else if (tourism && SCENIC_TOURISM.has(tourism)) kind = 'attraction';
  else if (railway === 'station') kind = 'station';
  else if (amenity === 'hospital') kind = 'hospital';
  else if (amenity === 'place_of_worship') kind = 'temple';
  return kind ? { name, kind } : null;
}

/** 大區域：不抓整個幾何（查詢用 `out bb`），解析時也只看外框 */
export function isBigLabelArea(tags: Record<string, string>): boolean {
  return tags.aeroway === 'aerodrome' || tags.boundary === 'national_park' || tags.leisure === 'nature_reserve';
}

function labelShapeOf(e: OverpassMapElement): RawMapLabelCandidate['shape'] | null {
  if (e.type === 'node') {
    if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon)) return null;
    return { type: 'point', point: [round6(e.lat!), round6(e.lon!)] };
  }
  if (e.bounds) {
    const b = e.bounds;
    if (![b.minlat, b.minlon, b.maxlat, b.maxlon].every(Number.isFinite)) return null;
    return { type: 'bbox', south: round6(b.minlat), west: round6(b.minlon), north: round6(b.maxlat), east: round6(b.maxlon) };
  }
  const tags = e.tags ?? {};
  if (e.type === 'way' && e.geometry) {
    const pts = toTuples(e.geometry);
    if (pts.length < 2) return null;
    const ring = closeRing(pts);
    if (ring && tags.highway === undefined) return { type: 'ring', ring: simplifyRing(ring, AREA_TOLERANCE_M) };
    return { type: 'line', points: simplifyLine(pts, ROAD_TOLERANCE_M) };
  }
  if (e.type === 'relation') {
    const rings = outerRingsOf(e);
    if (rings.length > 0) {
      // 多個外環：取最大的
      let best = rings[0]!;
      let bestArea = ringAreaM2(best);
      for (const r of rings.slice(1)) {
        const a = ringAreaM2(r);
        if (a > bestArea) {
          best = r;
          bestArea = a;
        }
      }
      return { type: 'ring', ring: simplifyRing(best, AREA_TOLERANCE_M) };
    }
  }
  if (e.center && Number.isFinite(e.center.lat) && Number.isFinite(e.center.lon)) return { type: 'point', point: [round6(e.center.lat), round6(e.center.lon)] };
  return null;
}

/** 橋的形狀：道路是線；man_made=bridge 的封閉 way 或 multipolygon relation 是環（外環取最大的）；沒有幾何回 null */
function bridgeShapeOf(e: OverpassMapElement): RawMapLabelCandidate['shape'] | null {
  if (e.type === 'node') return null;
  if (e.type === 'way') {
    const pts = toTuples(e.geometry);
    if (pts.length < 2) return null;
    const ring = e.tags?.highway === undefined ? closeRing(pts) : null;
    if (ring) return { type: 'ring', ring: simplifyRing(ring, AREA_TOLERANCE_M) };
    return { type: 'line', points: simplifyLine(pts, ROAD_TOLERANCE_M) };
  }
  const rings = outerRingsOf(e);
  if (rings.length === 0) return null;
  let best = rings[0]!;
  let bestArea = ringAreaM2(best);
  for (const r of rings.slice(1)) {
    const a = ringAreaM2(r);
    if (a > bestArea) {
      best = r;
      bestArea = a;
    }
  }
  return { type: 'ring', ring: simplifyRing(best, AREA_TOLERANCE_M) };
}

/** 一個 Overpass 元素 → 地名標籤候選（沒有 name 或不是關心的種類回 null） */
export function parseLabelElement(e: OverpassMapElement): RawMapLabelCandidate | null {
  const tags = e.tags ?? {};
  const c = classifyLabel(tags);
  if (!c) return null;
  if (c.kind === 'bridge') {
    // 橋要真正的幾何（要判斷路線是否沿著橋走），不能用外框；有幾何才收
    const shape = bridgeShapeOf(e);
    const src = bridgeLabelOf(tags);
    if (!shape || !src) return null;
    return { id: `${e.type === 'relation' ? 'r' : 'w'}${e.id}`, name: c.name, kind: 'bridge', bridgeSource: src.source, shape };
  }
  const shape = labelShapeOf(e);
  if (!shape) return null;
  const prefix = e.type === 'relation' ? 'r' : e.type === 'node' ? 'n' : 'w';
  return { id: `${prefix}${e.id}`, name: c.name, kind: c.kind, shape };
}

// ───────────────────────── 幾何 ─────────────────────────

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

export function toTuples(geometry: ({ lat: number; lon: number } | null)[] | undefined): LatLngTuple[] {
  const out: LatLngTuple[] = [];
  for (const g of geometry ?? []) {
    if (!g || !Number.isFinite(g.lat) || !Number.isFinite(g.lon)) continue;
    out.push([round6(g.lat), round6(g.lon)]);
  }
  return out;
}

/** 封閉外環：首尾重複的去掉最後一點；沒有封閉或少於 3 點回 null */
export function closeRing(points: LatLngTuple[]): LatLngTuple[] | null {
  if (points.length < 4) return null;
  const a = points[0]!;
  const b = points[points.length - 1]!;
  if (a[0] !== b[0] || a[1] !== b[1]) return null;
  const ring = points.slice(0, -1);
  return ring.length >= 3 ? ring : null;
}

/** Douglas-Peucker 簡化（公尺為單位的容許誤差），保留首尾 */
export function simplifyLine(points: LatLngTuple[], toleranceM: number): LatLngTuple[] {
  if (points.length <= 2 || toleranceM <= 0) return points;
  const lat0 = points[0]![0];
  const kx = Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG_LAT;
  const xs = points.map((p) => p[1] * kx);
  const ys = points.map((p) => p[0] * M_PER_DEG_LAT);
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    let maxD = -1;
    let idx = -1;
    const ax = xs[lo]!;
    const ay = ys[lo]!;
    const dx = xs[hi]! - ax;
    const dy = ys[hi]! - ay;
    const len2 = dx * dx + dy * dy;
    for (let i = lo + 1; i < hi; i++) {
      let d: number;
      if (len2 === 0) d = Math.hypot(xs[i]! - ax, ys[i]! - ay);
      else {
        const t = Math.max(0, Math.min(1, ((xs[i]! - ax) * dx + (ys[i]! - ay) * dy) / len2));
        d = Math.hypot(xs[i]! - (ax + dx * t), ys[i]! - (ay + dy * t));
      }
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > toleranceM && idx > 0) {
      keep[idx] = 1;
      stack.push([lo, idx], [idx, hi]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/** 簡化封閉外環；簡化後少於 3 點就保留原樣 */
export function simplifyRing(ring: LatLngTuple[], toleranceM: number): LatLngTuple[] {
  if (ring.length <= 4) return ring;
  const closed = [...ring, ring[0]!];
  const simple = simplifyLine(closed, toleranceM).slice(0, -1);
  return simple.length >= 3 ? simple : ring;
}

/** 把 multipolygon 的 outer way 端點相接成封閉環（每個封閉環一個外環）。接不起來的 way 丟掉 */
export function assembleOuterRings(wayLines: LatLngTuple[][]): LatLngTuple[][] {
  const lines = wayLines.filter((l) => l.length >= 2).map((l) => [...l]);
  const rings: LatLngTuple[][] = [];
  const same = (a: LatLngTuple, b: LatLngTuple) => a[0] === b[0] && a[1] === b[1];
  while (lines.length > 0) {
    let cur = lines.pop()!;
    // 每次接合都移除一條 way，無法接合就 break，不能用縮小中的剩餘條數當上限。
    while (!same(cur[0]!, cur[cur.length - 1]!)) {
      const tail = cur[cur.length - 1]!;
      const head = cur[0]!;
      let joined = false;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        if (same(l[0]!, tail)) cur = cur.concat(l.slice(1));
        else if (same(l[l.length - 1]!, tail)) cur = cur.concat(l.slice(0, -1).reverse());
        else if (same(l[l.length - 1]!, head)) cur = l.concat(cur.slice(1));
        else if (same(l[0]!, head)) cur = l.slice(1).reverse().concat(cur);
        else continue;
        lines.splice(i, 1);
        joined = true;
        break;
      }
      if (!joined) break;
    }
    const ring = closeRing(cur);
    if (ring) rings.push(ring);
  }
  return rings;
}

export function ringCentroid(ring: readonly LatLngTuple[]): { lat: number; lng: number } {
  let la = 0;
  let ln = 0;
  for (const p of ring) {
    la += p[0];
    ln += p[1];
  }
  return { lat: la / ring.length, lng: ln / ring.length };
}

/** 環的面積（平方公尺，鞋帶公式，以環的第一點緯度換算） */
export function ringAreaM2(ring: readonly LatLngTuple[]): number {
  if (ring.length < 3) return 0;
  const kx = Math.cos((ring[0]![0] * Math.PI) / 180) * M_PER_DEG_LAT;
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![1] * kx;
    const yi = ring[i]![0] * M_PER_DEG_LAT;
    const xj = ring[j]![1] * kx;
    const yj = ring[j]![0] * M_PER_DEG_LAT;
    sum += xj * yi - xi * yj;
  }
  return Math.abs(sum) / 2;
}

/** 偶奇規則：點是否在環內（經緯度平面） */
export function pointInRing(lat: number, lng: number, ring: readonly LatLngTuple[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i]!;
    const [yj, xj] = ring[j]!;
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ───────────────────────── Overpass 回應解析 ─────────────────────────

/** 一個 Overpass 元素 → 外環（way 直接用；multipolygon relation 把 outer 接起來，可能多個） */
export function outerRingsOf(e: OverpassMapElement): LatLngTuple[][] {
  if (e.type === 'way') {
    const ring = closeRing(toTuples(e.geometry));
    return ring ? [ring] : [];
  }
  if (e.type === 'relation') {
    const outers = (e.members ?? [])
      .filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '' || m.role === undefined))
      .map((m) => toTuples(m.geometry));
    return assembleOuterRings(outers);
  }
  return [];
}

/** multipolygon relation 的 inner 環（way 沒有洞） */
export function innerRingsOf(e: OverpassMapElement): LatLngTuple[][] {
  if (e.type !== 'relation') return [];
  const inners = (e.members ?? [])
    .filter((m) => m.type === 'way' && m.role === 'inner')
    .map((m) => toTuples(m.geometry));
  return assembleOuterRings(inners);
}

export const AREA_TOLERANCE_M = 2.5;
export const ROAD_TOLERANCE_M = 2;

/** 解析一塊 Overpass 回應（`out geom`）為建物、區域、道路 */
export function parseMapElements(elements: readonly OverpassMapElement[]): RawMapChunk {
  const buildings: RawMapBuilding[] = [];
  const areas: RawMapArea[] = [];
  const roads: RawMapRoad[] = [];
  const labelById = new Map<string, RawMapLabelCandidate>();
  const prefix = (e: OverpassMapElement) => (e.type === 'relation' ? 'r' : 'w') + e.id;
  for (const e of elements) {
    const tags = e.tags ?? {};
    // 地名標籤：同一個物件可能同時在 `out geom` 與 `out bb` 裡出現，有實際幾何的優先於外框
    const label = parseLabelElement(e);
    if (label) {
      const prev = labelById.get(label.id);
      if (!prev || (prev.shape.type === 'bbox' && label.shape.type !== 'bbox')) labelById.set(label.id, label);
    }
    if (e.type === 'node') continue;
    if (isMappableBuilding(tags)) {
      const h = inferBuildingHeight(tags);
      outerRingsOf(e).forEach((ring, i) => {
        buildings.push({ id: `${prefix(e)}:${i}`, ring, ...h });
      });
      continue;
    }
    const kind = classifyArea(tags);
    if (kind) {
      const inners = innerRingsOf(e).map((r) => simplifyRing(r, AREA_TOLERANCE_M));
      outerRingsOf(e).forEach((ring, i) => {
        const outer = simplifyRing(ring, AREA_TOLERANCE_M);
        const holes = inners.filter((h) => pointInRing(h[0]![0], h[0]![1], outer));
        areas.push(holes.length > 0 ? { id: `${prefix(e)}:${i}`, kind, ring: outer, holes } : { id: `${prefix(e)}:${i}`, kind, ring: outer });
      });
    }
    if (e.type === 'way') {
      const road = classifyRoad(tags);
      if (road) {
        const pts = simplifyLine(toTuples(e.geometry), ROAD_TOLERANCE_M);
        const onBridge = tags.bridge !== undefined && tags.bridge !== 'no';
        if (pts.length >= 2) roads.push(onBridge ? { id: prefix(e), kind: road, points: pts, bridge: true } : { id: prefix(e), kind: road, points: pts });
      }
    }
  }
  return { buildings, areas, roads, labels: [...labelById.values()] };
}

// ───────────────────────── 地名標籤選取 ─────────────────────────

const LABEL_SAMPLE_STEP_M = 30;
/** 標籤太多要裁掉時的種類優先序（越小越先留） */
const LABEL_KIND_RANK: Record<RecapMapLabelKind, number> = {
  airport: 0,
  peak: 1,
  // 景點三類（T-30-05）：使用者要沿途有「小南灣、白沙灣」這類名字，優先於學校、醫院這些
  beach: 2,
  bay: 3,
  attraction: 4,
  // 橋（T-20261202-01）：路線真的走過的、有名字的橋。數量不多（每座都是使用者「有路過」的證據），排在景點之後、學校之前
  bridge: 5,
  school: 6,
  government: 7,
  park: 8,
  greenway: 9,
  station: 10,
  hospital: 11,
  temple: 12,
};

/**
 * 超過上限時各種類的名額權重（T-20261201-01）：景點三類與山峰權重 2（使用者要沿途有「白沙灣」這類名字），其餘 1。
 * 長途 589 km 時 attraction 原本佔 7 成（217／300），學校、公園、車站、機關擠不進來；改成依權重分配名額，
 * 某個種類不夠用完名額，剩下的讓給其他種類（不浪費上限）。
 */
const LABEL_KIND_WEIGHT: Record<RecapMapLabelKind, number> = {
  airport: 1,
  peak: 2,
  beach: 2,
  bay: 2,
  attraction: 2,
  school: 1,
  government: 1,
  park: 1,
  greenway: 1,
  station: 1,
  hospital: 1,
  temple: 1,
  // 橋：不算在標籤上限內、不參與配額（T-20261202-02，見 selectMapLabels）；這個權重只在直接呼叫 allocateLabelQuotas 時用到
  bridge: 2,
};

/**
 * 依權重把 maxLabels 分給各種類：先按比例，某種類候選不足名額就全收並把剩下的重新分給其他種類（反覆到穩定）；
 * 整數餘數依 LABEL_KIND_RANK 由前面的種類先拿。回傳每個種類分到的名額（總和 = min(maxLabels, 全部候選數)）。
 */
export function allocateLabelQuotas(counts: Partial<Record<RecapMapLabelKind, number>>, maxLabels: number): Partial<Record<RecapMapLabelKind, number>> {
  const kinds = (Object.keys(counts) as RecapMapLabelKind[]).filter((k) => (counts[k] ?? 0) > 0).sort((a, b) => LABEL_KIND_RANK[a] - LABEL_KIND_RANK[b]);
  const out: Partial<Record<RecapMapLabelKind, number>> = {};
  let remaining = maxLabels;
  let open = kinds;
  for (;;) {
    const sumW = open.reduce((a, k) => a + LABEL_KIND_WEIGHT[k], 0);
    const full = open.filter((k) => counts[k]! <= Math.floor((remaining * LABEL_KIND_WEIGHT[k]) / sumW));
    if (full.length === 0) break;
    for (const k of full) {
      out[k] = counts[k]!;
      remaining -= counts[k]!;
    }
    open = open.filter((k) => !full.includes(k));
    if (open.length === 0) return out;
  }
  const sumW = open.reduce((a, k) => a + LABEL_KIND_WEIGHT[k], 0);
  let left = remaining;
  for (const k of open) {
    out[k] = Math.floor((remaining * LABEL_KIND_WEIGHT[k]) / sumW);
    left -= out[k]!;
  }
  for (let i = 0; left > 0; i++) {
    const k = open[i % open.length]!;
    if (out[k]! < counts[k]!) {
      out[k]!++;
      left--;
    }
    if (i > open.length * (maxLabels + 1)) break;
  }
  return out;
}

/** 這個種類的標籤要離路線多近才收：景點三類用較寬的走廊（海灣、海灘常在路線外一兩公里） */
export function labelCorridorM(kind: RecapMapLabelKind, baseM: number = RECAP_MAP_LABEL_CORRIDOR_M): number {
  return kind === 'attraction' || kind === 'beach' || kind === 'bay' ? Math.max(baseM, RECAP_MAP_SCENIC_LABEL_CORRIDOR_M) : baseM;
}

/** 折線上每隔約 stepM 取一點（含端點） */
function densifyLine(points: readonly LatLngTuple[], stepM: number): LatLngTuple[] {
  if (points.length === 0) return [];
  const kx = Math.cos((points[0]![0] * Math.PI) / 180) * M_PER_DEG_LAT;
  const out: LatLngTuple[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = Math.hypot((b[1] - a[1]) * kx, (b[0] - a[0]) * M_PER_DEG_LAT);
    const n = Math.max(1, Math.ceil(len / stepM));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** 路線每隔約 stepM 取一點（含端點，帶里程） */
function routeSamplesEvery(route: readonly CorridorVertex[], stepM: number): CorridorVertex[] {
  const out: CorridorVertex[] = [];
  for (let i = 0; i < route.length; i++) {
    const p = route[i]!;
    out.push(p);
    const q = route[i + 1];
    if (!q) break;
    const kx = Math.cos((p.lat * Math.PI) / 180) * M_PER_DEG_LAT;
    const len = Math.hypot((q.lng - p.lng) * kx, (q.lat - p.lat) * M_PER_DEG_LAT);
    const n = Math.floor(len / stepM);
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1);
      out.push({ lat: p.lat + (q.lat - p.lat) * t, lng: p.lng + (q.lng - p.lng) * t, distM: p.distM + (q.distM - p.distM) * t });
    }
  }
  return out;
}

interface LabelRep {
  lat: number;
  lng: number;
}

/**
 * 候選的「代表點」：區域用區域內離路線最近的點（路線穿過區域時就在路線上，取穿過那一段的中間）；
 * 線用離路線最近的點；外框（大區域）用外框內離路線最近的點估算。找不到回 null。
 */
function labelRepresentative(c: RawMapLabelCandidate, samples: readonly CorridorVertex[], corridor: RouteCorridor, corridorM: number): LabelRep | null {
  const nearestOf = (pts: readonly LatLngTuple[]): LabelRep | null => {
    let best: { p: LatLngTuple; off: number; dist: number } | null = null;
    for (const p of pts) {
      const hit = corridor.locate({ lat: p[0], lng: p[1] }, corridorM);
      if (!hit) continue;
      if (!best || hit.offRouteM < best.off - 1 || (Math.abs(hit.offRouteM - best.off) <= 1 && hit.routeDistM < best.dist)) best = { p, off: hit.offRouteM, dist: hit.routeDistM };
    }
    return best ? { lat: best.p[0], lng: best.p[1] } : null;
  };
  const shape = c.shape;
  if (shape.type === 'point') return corridor.locate({ lat: shape.point[0], lng: shape.point[1] }, corridorM) ? { lat: shape.point[0], lng: shape.point[1] } : null;
  if (shape.type === 'line') return nearestOf(densifyLine(shape.points, LABEL_SAMPLE_STEP_M));
  if (shape.type === 'ring') {
    const inside = samples.filter((s) => pointInRing(s.lat, s.lng, shape.ring));
    if (inside.length > 0) {
      const mid = inside[Math.floor(inside.length / 2)]!;
      return { lat: mid.lat, lng: mid.lng };
    }
    return nearestOf(densifyLine([...shape.ring, shape.ring[0]!], LABEL_SAMPLE_STEP_M));
  }
  // bbox：路線有穿過外框就取穿過那一段的中間，否則取外框內離路線最近的點
  const inBox = samples.filter((s) => s.lat >= shape.south && s.lat <= shape.north && s.lng >= shape.west && s.lng <= shape.east);
  if (inBox.length > 0) {
    const mid = inBox[Math.floor(inBox.length / 2)]!;
    return { lat: mid.lat, lng: mid.lng };
  }
  const kx = Math.cos((samples[0]?.lat ?? shape.south) * Math.PI / 180) * M_PER_DEG_LAT;
  let best: { lat: number; lng: number; d: number } | null = null;
  for (const s of samples) {
    const cl = Math.min(shape.north, Math.max(shape.south, s.lat));
    const cg = Math.min(shape.east, Math.max(shape.west, s.lng));
    const d = Math.hypot((s.lng - cg) * kx, (s.lat - cl) * M_PER_DEG_LAT);
    if (d > corridorM + 200) continue;
    if (!best || d < best.d) best = { lat: cl, lng: cg, d };
  }
  return best ? { lat: best.lat, lng: best.lng } : null;
}

/** 候選的面積（平方公尺）：外環用鞋帶公式；外框用外框面積（高估，只拿來排優先順序）；點與線為 null */
function labelAreaM2(c: RawMapLabelCandidate): number | null {
  if (c.shape.type === 'ring') return Math.round(ringAreaM2(c.shape.ring));
  if (c.shape.type === 'bbox') {
    const kx = Math.cos(((c.shape.south + c.shape.north) / 2) * Math.PI / 180) * M_PER_DEG_LAT;
    return Math.round(Math.abs(c.shape.east - c.shape.west) * kx * Math.abs(c.shape.north - c.shape.south) * M_PER_DEG_LAT);
  }
  return null;
}

/**
 * 地名標籤：依路線走廊（RECAP_MAP_LABEL_CORRIDOR_M）篩選，同名只留離路線最近的一個，超過上限依種類與距離裁掉。
 * 橋不算在 maxLabels 內（T-20261202-02），另有 RECAP_MAP_MAX_BRIDGE_LABELS。
 * 輸出依路線里程排序。名字只用 OSM 的 name 原文。
 */
export function selectMapLabels(
  candidates: readonly RawMapLabelCandidate[],
  route: readonly CorridorVertex[],
  opts: {
    corridorM?: number;
    maxLabels?: number;
    /** 橋的上限（不算在 maxLabels 內）；預設 RECAP_MAP_MAX_BRIDGE_LABELS */
    maxBridgeLabels?: number;
    /** 這條路線附近的所有道路（含橋、平面道路）：判斷路線是走在橋上還是橋下的平面道路；沒給就不做這個排除 */
    roads?: readonly RawMapRoad[];
  } = {},
): RecapMapLabel[] {
  const baseCorridorM = opts.corridorM ?? RECAP_MAP_LABEL_CORRIDOR_M;
  const maxLabels = opts.maxLabels ?? RECAP_MAP_MAX_LABELS;
  if (candidates.length === 0 || route.length < 2) return [];
  const corridor = new RouteCorridor(route, 300);
  const samples = routeSamplesEvery(route, LABEL_SAMPLE_STEP_M);

  const byName = new Map<string, RecapMapLabel & { id: string }>();
  const hasBridge = candidates.some((c) => c.kind === 'bridge');
  const bridgeCtx = hasBridge ? bridgeRouteContext(route, corridor, opts.roads) : null;
  for (const c of candidates) {
    if (!c.name.trim()) continue; // 沒有名字的不收（契約：name 至少 1 字）
    if (c.kind === 'bridge') {
      // 橋：路線要真的走在橋上（距離、方向、不是橋下的平面道路，見 bridges.ts）；標籤放在橋上被路線走過的位置
      const centerline = bridgeCenterline(c.shape);
      const on = centerline && bridgeCtx ? bridgeOnRoute(centerline, bridgeCtx) : null;
      if (!on) continue;
      const label = { id: c.id, name: c.name, kind: c.kind, lat: round6(on.lat), lng: round6(on.lng), distM: Math.round(on.distM), offRouteM: Math.round(on.offRouteM), areaM2: null };
      const prev = byName.get(label.name);
      if (!prev || label.offRouteM < prev.offRouteM || (label.offRouteM === prev.offRouteM && (label.distM < prev.distM || (label.distM === prev.distM && label.id < prev.id)))) byName.set(label.name, label);
      continue;
    }
    const corridorM = labelCorridorM(c.kind, baseCorridorM);
    const rep = labelRepresentative(c, samples, corridor, corridorM);
    if (!rep) continue;
    const hit = corridor.locate(rep, corridorM);
    if (!hit) continue;
    const label = {
      id: c.id,
      name: c.name,
      kind: c.kind,
      lat: round6(rep.lat),
      lng: round6(rep.lng),
      distM: Math.round(hit.routeDistM),
      offRouteM: Math.round(hit.offRouteM),
      areaM2: labelAreaM2(c),
    };
    const prev = byName.get(label.name);
    if (!prev || label.offRouteM < prev.offRouteM || (label.offRouteM === prev.offRouteM && (label.distM < prev.distM || (label.distM === prev.distM && label.id < prev.id)))) byName.set(label.name, label);
  }
  // 橋不算在上限內（T-20261202-02 B）：影片用獨立的過橋名牌顯示，不和世界地名搶名額，所以每一座都送到影片端；
  // 橋另有自己的上限 RECAP_MAP_MAX_BRIDGE_LABELS（超過才沿里程均勻挑）。其他種類照舊在 maxLabels 內依配額裁切。
  const all = [...byName.values()];
  const bridgeList = evenlyByDistance(all.filter((l) => l.kind === 'bridge'), opts.maxBridgeLabels ?? RECAP_MAP_MAX_BRIDGE_LABELS, route);
  let list = all.filter((l) => l.kind !== 'bridge');
  if (list.length > maxLabels) {
    const byPriority = (a: (typeof list)[number], b: (typeof list)[number]) =>
      LABEL_KIND_RANK[a.kind] - LABEL_KIND_RANK[b.kind] || a.offRouteM - b.offRouteM || (a.id < b.id ? -1 : 1);
    list.sort(byPriority);
    // 依種類配額（景點權重較高，其餘種類也留得下），每個種類內再沿里程均勻挑，沿路才分布得開
    const routeLenM = Math.max(1, route[route.length - 1]?.distM ?? 0);
    const counts: Partial<Record<RecapMapLabelKind, number>> = {};
    for (const l of list) counts[l.kind] = (counts[l.kind] ?? 0) + 1;
    const quotas = allocateLabelQuotas(counts, maxLabels);
    const taken = new Set<(typeof list)[number]>();
    for (const kind of Object.keys(quotas) as RecapMapLabelKind[]) {
      const quota = quotas[kind]!;
      if (quota <= 0) continue;
      const ofKind = list.filter((l) => l.kind === kind); // 已依優先序（離路線近的在前）
      if (ofKind.length <= quota) {
        for (const l of ofKind) taken.add(l);
        continue;
      }
      const chosen = new Set<(typeof list)[number]>();
      const seenBucket = new Set<number>();
      for (const l of ofKind) {
        const b = Math.min(quota - 1, Math.floor((l.distM / routeLenM) * quota));
        if (seenBucket.has(b)) continue;
        seenBucket.add(b);
        chosen.add(l);
      }
      for (const l of ofKind) {
        if (chosen.size >= quota) break;
        chosen.add(l);
      }
      for (const l of chosen) taken.add(l);
    }
    list = list.filter((l) => taken.has(l));
  }
  list = [...list, ...bridgeList];
  list.sort((a, b) => a.distM - b.distM || (a.name < b.name ? -1 : 1));
  return list.map(({ id: _id, ...rest }) => rest);
}

/** 橋的上限（不算在 RECAP_MAP_MAX_LABELS 內；589 km 的西部海岸約 220 座）：超過才沿里程均勻挑 */
export const RECAP_MAP_MAX_BRIDGE_LABELS = 400;

/** 超過 max 時沿里程均勻挑（每個里程區間取離路線最近的一個），不超過就原樣 */
function evenlyByDistance<T extends { distM: number; offRouteM: number; id: string }>(items: T[], max: number, route: readonly CorridorVertex[]): T[] {
  if (items.length <= max) return items;
  const routeLenM = Math.max(1, route[route.length - 1]?.distM ?? 0);
  const sorted = [...items].sort((a, b) => a.offRouteM - b.offRouteM || (a.id < b.id ? -1 : 1));
  const chosen = new Set<T>();
  const seen = new Set<number>();
  for (const l of sorted) {
    const b = Math.min(max - 1, Math.floor((l.distM / routeLenM) * max));
    if (seen.has(b)) continue;
    seen.add(b);
    chosen.add(l);
  }
  for (const l of sorted) {
    if (chosen.size >= max) break;
    chosen.add(l);
  }
  return items.filter((l) => chosen.has(l));
}

// ───────────────────────── 走廊裁切與截斷 ─────────────────────────

export interface SelectMapLayerOptions {
  /** 地面（區域、道路）走廊（公尺）；沒給用 RECAP_MAP_CORRIDOR_M */
  groundCorridorM?: number;
  /** 建物走廊（公尺）；沒給用 RECAP_MAP_CORRIDOR_M */
  buildingCorridorM?: number;
  /** 細節走廊（公尺）；沒給用 MAP_DETAIL_CORRIDOR_M。地面走廊不超過它時不做任何縮減 */
  detailCorridorM?: number;
  maxBuildings?: number;
  attributions?: string[];
}

/**
 * 細節走廊（公尺）：地面走廊超過這個寬度時（約 > 120 km 的長途），外圈只留看得見的東西，免得 589 km 的圖層膨脹到 36 MB、
 * 影片渲染記憶體超標（T-20261201-02 實測 3.7 GB）。走廊 ≤ 這個值（短途、89 km）完全不受影響。
 * - 小路（residential、cycleway、path）只收細節走廊內的片段：高空鏡頭看外圈的小路只是雜訊；主要道路（motorway…tertiary）仍收滿走廊。
 * - 外圈的區域（所有頂點都離路線 > 細節走廊）只收外框 ≥ MAP_FAR_AREA_MIN_EXTENT_M 的：魚塭、小池塘、小塊綠地丟掉。
 */
export const MAP_DETAIL_CORRIDOR_M = 1000;
export const MAP_FAR_AREA_MIN_EXTENT_M = 150;
const MINOR_ROAD_KINDS: ReadonlySet<RecapMapRoadKind> = new Set<RecapMapRoadKind>(['residential', 'cycleway', 'path']);

export const MAP_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';

/** 路線上每隔約 stepM 取一點（區域是否包住路線用） */
function routeSamples(route: readonly CorridorVertex[], stepM: number): CorridorVertex[] {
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

/** 道路沿線取出走廊內的連續片段（片段兩端各多留 1 點，線條才不會在走廊邊界突然斷掉） */
export function clipPolylineToCorridor(
  points: readonly LatLngTuple[],
  inside: (lat: number, lng: number) => boolean,
): LatLngTuple[][] {
  const runs: LatLngTuple[][] = [];
  let cur: LatLngTuple[] = [];
  let lastOutside: LatLngTuple | null = null;
  for (const p of points) {
    if (inside(p[0], p[1])) {
      if (cur.length === 0 && lastOutside) cur.push(lastOutside);
      cur.push(p);
      lastOutside = null;
    } else {
      if (cur.length > 0) {
        cur.push(p);
        runs.push(cur);
        cur = [];
      }
      lastOutside = p;
    }
  }
  if (cur.length > 0) runs.push(cur);
  return runs.filter((r) => r.length >= 2);
}

/**
 * 合併各路線區段的解析結果，依路線走廊裁切，建物超過上限保留離路線近的。
 * 相同 OSM id 只留一個（相鄰區段重疊處會取到同一個物件）。
 */
export function selectMapLayer(
  chunks: readonly RawMapChunk[],
  route: readonly CorridorVertex[],
  opts: SelectMapLayerOptions = {},
): RecapMapLayer {
  const groundCorridorM = opts.groundCorridorM ?? RECAP_MAP_CORRIDOR_M;
  const buildingCorridorM = opts.buildingCorridorM ?? RECAP_MAP_CORRIDOR_M;
  const maxBuildings = opts.maxBuildings ?? RECAP_MAP_MAX_BUILDINGS;
  const corridor = new RouteCorridor(route, 300);
  const insideCorridor = (lat: number, lng: number) => corridor.locate({ lat, lng }, groundCorridorM) !== null;
  const detailM = Math.min(groundCorridorM, opts.detailCorridorM ?? MAP_DETAIL_CORRIDOR_M);
  const insideDetail = (lat: number, lng: number) => corridor.locate({ lat, lng }, detailM) !== null;
  const thin = detailM < groundCorridorM;

  const buildingById = new Map<string, RawMapBuilding>();
  const areaById = new Map<string, RawMapArea>();
  const roadById = new Map<string, RawMapRoad>();
  const labelById = new Map<string, RawMapLabelCandidate>();
  for (const c of chunks) {
    for (const b of c.buildings) buildingById.set(b.id, b);
    for (const a of c.areas) areaById.set(a.id, a);
    for (const r of c.roads) roadById.set(r.id, r);
    for (const l of c.labels ?? []) {
      const prev = labelById.get(l.id);
      if (!prev || (prev.shape.type === 'bbox' && l.shape.type !== 'bbox')) labelById.set(l.id, l);
    }
  }

  // 建物：以中心點離路線的距離裁切與排序
  const scoredBuildings: Array<{ b: RawMapBuilding; off: number }> = [];
  for (const b of buildingById.values()) {
    const c = ringCentroid(b.ring);
    const hit = corridor.locate(c, buildingCorridorM);
    if (hit) scoredBuildings.push({ b, off: hit.offRouteM });
  }
  scoredBuildings.sort((x, y) => x.off - y.off || (x.b.id < y.b.id ? -1 : 1));
  const truncated = scoredBuildings.length > maxBuildings;
  const kept = truncated ? scoredBuildings.slice(0, maxBuildings) : scoredBuildings;
  kept.sort((x, y) => (x.b.id < y.b.id ? -1 : 1));

  // 區域：有任一頂點在走廊內，或路線穿過區域內部才收
  const samples = routeSamples(route, 150);
  const areas: RawMapArea[] = [];
  for (const a of [...areaById.values()].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    let touches = a.ring.some((p) => insideCorridor(p[0], p[1]));
    if (!touches) touches = samples.some((s) => pointInRing(s.lat, s.lng, a.ring));
    if (touches && thin && !a.ring.some((p) => insideDetail(p[0], p[1]))) {
      // 外圈的區域：小塊的丟掉（路線穿過內部的大區域外框一定夠大，不受影響）
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLng = Infinity;
      let maxLng = -Infinity;
      for (const p of a.ring) {
        minLat = Math.min(minLat, p[0]);
        maxLat = Math.max(maxLat, p[0]);
        minLng = Math.min(minLng, p[1]);
        maxLng = Math.max(maxLng, p[1]);
      }
      const extentM = Math.max((maxLat - minLat) * M_PER_DEG_LAT, (maxLng - minLng) * M_PER_DEG_LAT * Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180));
      if (extentM < MAP_FAR_AREA_MIN_EXTENT_M) touches = false;
    }
    if (touches) areas.push(a);
  }

  // 道路：只留走廊內的片段
  const roads: RawMapRoad[] = [];
  for (const r of [...roadById.values()].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    const runs = clipPolylineToCorridor(r.points, thin && MINOR_ROAD_KINDS.has(r.kind) ? insideDetail : insideCorridor);
    runs.forEach((points, i) => roads.push({ id: `${r.id}:${i}`, kind: r.kind, points }));
  }

  return {
    buildings: kept.map(({ b }) => ({ ring: b.ring, heightM: b.heightM, heightSource: b.heightSource })),
    areas: areas.map((a) => (a.holes && a.holes.length > 0 ? { kind: a.kind, ring: a.ring, holes: a.holes } : { kind: a.kind, ring: a.ring })),
    roads: roads.map((r) => ({ kind: r.kind, points: r.points })),
    labels: selectMapLabels([...labelById.values()].sort((x, y) => (x.id < y.id ? -1 : 1)), route, { roads: [...roadById.values()] }),
    corridorM: { ground: groundCorridorM, buildings: buildingCorridorM },
    truncated,
    attributions: opts.attributions ?? [MAP_ATTRIBUTION],
  };
}
