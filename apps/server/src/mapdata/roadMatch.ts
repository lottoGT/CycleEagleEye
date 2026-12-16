/**
 * 沿線路名的純計算：道路編號正規化、把路線每個取樣點配對到走廊內的道路、合併成連續路段。
 * 不碰網路與資料庫（Overpass 查詢在 roadLabels.ts），方便用固定資料測試。
 *
 * 不造假：配對不到就是「沒有路」（null），絕不用猜的名字補。
 */
import { bearingDeg, type CorridorVertex, type LatLng, type RoadClass, type RouteRoadSegment } from '@cgel/shared';

/** 從 OSM 查到的一條道路（只留標籤與幾何） */
export interface OsmRoad {
  id: number;
  highway: string;
  name: string | null;
  /** 原始 ref 標籤（尚未正規化） */
  ref: string | null;
  /** 原始 network 標籤，例如 TW:freeway、TW:provincial */
  network: string | null;
  /** 橋梁或隧道（OSM 有 bridge、tunnel 標籤）。橋與隧道常有自己的名字，標在路上只會把同一條路切碎 */
  structure?: boolean;
  /** [lat, lng] 折線 */
  geom: [number, number][];
}

// ───────────────────────── 編號正規化 ─────────────────────────

const FULLWIDTH_DIGITS = /[０-９]/g;
const clean = (s: string) =>
  s
    .replace(FULLWIDTH_DIGITS, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/臺/g, '台')
    .replace(/\s+/g, '')
    .trim();

const SUFFIX = '([甲乙丙丁])?';

export interface NormalizedRoad {
  name: string | null;
  ref: string | null;
  roadClass: RoadClass;
  /** 橋梁、隧道。只在合併時用，不會輸出 */
  structure?: boolean;
}

/** 單一 ref 文字（沒有 ; 的）轉成慣用寫法。認不得就回 null，不猜 */
export function normalizeRef(raw: string, ctx: { highway?: string; network?: string | null } = {}): string | null {
  const t = clean(raw);
  if (!t) return null;
  let m: RegExpMatchArray | null;
  // 國道：國道3號、國道1甲、國3、N3
  if ((m = t.match(new RegExp(`^(?:國道|國)(\\d{1,2})${SUFFIX}號?$`)))) return m[2] ? `國道${m[1]}${m[2]}` : `國道${m[1]}號`;
  // 省道：台3線、台14甲線、台3、TW3
  if ((m = t.match(new RegExp(`^(?:台灣?省?道?|TW-?)(\\d{1,3})${SUFFIX}線?$`, 'i')))) return `台${m[1]}${m[2] ?? ''}線`;
  // 縣道、市道：縣道139、縣139、縣道137甲、市道106
  if ((m = t.match(new RegExp(`^(縣|市)道?(\\d{1,3})${SUFFIX}$`)))) return `${m[1]}道${m[2]}${m[3] ?? ''}`;
  // 只有數字（台灣 OSM 幾乎都這樣標，沒有 network）：國道看 highway=motorway；
  // 其他依公路編號慣例：省道是 1–99（台1線…台88線），縣道是三位數（縣道132…）。
  if ((m = t.match(new RegExp(`^(\\d{1,3})${SUFFIX}$`)))) {
    const n = Number(m[1]);
    const sfx = m[2] ?? '';
    const net = ctx.network ?? '';
    const hw = (ctx.highway ?? '').replace(/_link$/, '');
    if (/freeway|national/i.test(net) || hw === 'motorway') return sfx ? `國道${n}${sfx}` : `國道${n}號`;
    if (/provincial/i.test(net)) return `台${n}${sfx}線`;
    if (/county/i.test(net)) return `縣道${n}${sfx}`;
    if (/city|municipal/i.test(net)) return `市道${n}${sfx}`;
    if (!/^(trunk|primary|secondary|tertiary)$/.test(hw)) return null;
    if (n >= 1 && n <= 99) return `台${n}${sfx}線`;
    if (n >= 100) return `縣道${n}${sfx}`;
    return null;
  }
  // 鄉道、專用道路、農路的代號：中24、投83、雲154、投專10、農投仁19。照原樣保留，不替它加「線」或「道」
  if (/^[\u4e00-\u9fff]{1,4}\d{1,3}[甲乙丙丁]?$/.test(t)) return t;
  return null;
}

/** 依正規化編號判斷等級；沒有編號時 motorway 歸國道，其他有名字的歸 local */
export function roadClassOf(ref: string | null, highway: string): RoadClass {
  if (ref?.startsWith('國道')) return 'national';
  if (ref?.startsWith('台')) return 'provincial';
  if (ref?.startsWith('縣道') || ref?.startsWith('市道')) return 'county';
  if (highway === 'motorway' || highway === 'motorway_link') return 'national';
  return 'local';
}

/** OSM 道路 → 路名、編號、等級。ref 有多個（以 ; 分隔）時取第一個認得的 */
export function describeRoad(road: Pick<OsmRoad, 'highway' | 'name' | 'ref' | 'network' | 'structure'>): NormalizedRoad {
  let ref: string | null = null;
  for (const part of (road.ref ?? '').split(/[;；,]/)) {
    ref = normalizeRef(part, { highway: road.highway, network: road.network });
    if (ref) break;
  }
  const name = road.name ? clean(road.name) || null : null;
  const out: NormalizedRoad = { name, ref, roadClass: roadClassOf(ref, road.highway) };
  if (road.structure) out.structure = true;
  return out;
}

// ───────────────────────── 配對 ─────────────────────────

/** 取樣點到道路中心線的最大距離（公尺）。路線是沿路算出來的，通常在道路上 */
export const ROAD_MATCH_MAX_M = 25;
/** 路線方位與路段方位相差多少度以內視為同方向（或相反方向） */
export const ROAD_MATCH_MAX_ANGLE_DEG = 45;
/** 距離差在這個範圍內視為同樣近，改用上一個取樣點的道路、再看等級決定 */
const TIE_M = 4;
/** 沿線取樣間距 */
export const ROAD_SAMPLE_M = 50;
/** 短於這個長度的路段視為雜訊，吸收進相鄰路段 */
export const MIN_ROAD_SEGMENT_M = 100;
/** 橋梁、隧道的路段短於這個長度，且相鄰路段同一個編號時，併入相鄰路段（例如台14線上一座 200 m 的橋） */
export const MIN_STRUCTURE_SEGMENT_M = 500;

const M_PER_DEG = 111_320;
const CELL_M = 200;

interface Seg {
  road: number; // index in roads
  ax: number;
  ay: number;
  bx: number;
  by: number;
  bearing: number;
}

/** 道路線段的格子索引（平面座標，以路線起點為原點） */
export class RoadIndex {
  private readonly cells = new Map<string, Seg[]>();
  private readonly kx: number;
  private readonly lat0: number;
  private readonly lng0: number;
  readonly described: NormalizedRoad[];
  private readonly highways: string[];

  constructor(
    private readonly roads: readonly OsmRoad[],
    origin: LatLng,
  ) {
    this.lat0 = origin.lat;
    this.lng0 = origin.lng;
    this.kx = Math.cos((origin.lat * Math.PI) / 180) * M_PER_DEG;
    this.described = roads.map(describeRoad);
    this.highways = roads.map((r) => r.highway);
    roads.forEach((r, idx) => {
      for (let i = 0; i < r.geom.length - 1; i++) {
        const [la, ga] = r.geom[i]!;
        const [lb, gb] = r.geom[i + 1]!;
        const a = this.xy(la, ga);
        const b = this.xy(lb, gb);
        if (a.x === b.x && a.y === b.y) continue;
        const seg: Seg = {
          road: idx,
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          bearing: bearingDeg({ lat: la, lng: ga }, { lat: lb, lng: gb }),
        };
        const x0 = Math.floor(Math.min(a.x, b.x) / CELL_M);
        const x1 = Math.floor(Math.max(a.x, b.x) / CELL_M);
        const y0 = Math.floor(Math.min(a.y, b.y) / CELL_M);
        const y1 = Math.floor(Math.max(a.y, b.y) / CELL_M);
        for (let x = x0; x <= x1; x++) {
          for (let y = y0; y <= y1; y++) {
            const key = `${x},${y}`;
            const list = this.cells.get(key);
            if (list) list.push(seg);
            else this.cells.set(key, [seg]);
          }
        }
      }
    });
  }

  private xy(lat: number, lng: number) {
    return { x: (lng - this.lng0) * this.kx, y: (lat - this.lat0) * M_PER_DEG };
  }

  /**
   * 這個取樣點最合適的道路（index）。每條道路取距離最近且方向相符的線段，
   * 再選最近的；距離差在 TIE_M 內時偏好上一個取樣點的那條（避免在路口來回跳），再偏好等級較高、非國道的。
   */
  match(p: LatLng, routeBearing: number, prevKey: string | null): number | null {
    const { x, y } = this.xy(p.lat, p.lng);
    const r = Math.ceil(ROAD_MATCH_MAX_M / CELL_M);
    const cx = Math.floor(x / CELL_M);
    const cy = Math.floor(y / CELL_M);
    const bestPerRoad = new Map<number, number>();
    const seen = new Set<Seg>();
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const list = this.cells.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (const s of list) {
          if (seen.has(s)) continue;
          seen.add(s);
          const d = distToSegment(x, y, s);
          if (d > ROAD_MATCH_MAX_M) continue;
          if (!sameDirection(routeBearing, s.bearing)) continue;
          const prev = bestPerRoad.get(s.road);
          if (prev === undefined || d < prev) bestPerRoad.set(s.road, d);
        }
      }
    }
    if (bestPerRoad.size === 0) return null;
    let nearest = Infinity;
    for (const d of bestPerRoad.values()) nearest = Math.min(nearest, d);
    let pick: number | null = null;
    let pickScore: [number, number] = [2, Infinity]; // [0 = 延續上一個, 1 = 等級排名] 越小越好；第二項是距離
    for (const [road, d] of bestPerRoad) {
      if (d > nearest + TIE_M) continue;
      const sticky = prevKey !== null && keyOf(this.described[road]!) === prevKey ? 0 : 1;
      const score: [number, number] = [sticky, highwayRank(this.highways[road]!) * 1000 + d];
      if (pick === null || score[0] < pickScore[0] || (score[0] === pickScore[0] && score[1] < pickScore[1])) {
        pick = road;
        pickScore = score;
      }
    }
    return pick;
  }
}

function sameDirection(a: number, b: number): boolean {
  const diff = Math.abs(((a - b + 540) % 360) - 180); // 0..180，兩方位的夾角
  return diff < ROAD_MATCH_MAX_ANGLE_DEG || diff > 180 - ROAD_MATCH_MAX_ANGLE_DEG;
}

function distToSegment(px: number, py: number, s: Seg): number {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - s.ax) * dx + (py - s.ay) * dy) / len2));
  return Math.hypot(px - (s.ax + dx * t), py - (s.ay + dy * t));
}

/** 平手時的偏好順序（小的優先）。國道自行車不能上，平手時排最後，例如高架國道下面的省道 */
const HIGHWAY_RANK: Record<string, number> = {
  motorway: 20,
  trunk: 1,
  primary: 2,
  secondary: 3,
  tertiary: 4,
  unclassified: 5,
  residential: 6,
  living_street: 7,
};
/** 數字小 = 平手時優先。*_link 排在同級幹道之後 */
function highwayRank(h: string): number {
  return (HIGHWAY_RANK[h.replace(/_link$/, '')] ?? 9) + (h.endsWith('_link') ? 0.5 : 0);
}

export const keyOf = (r: NormalizedRoad) => `${r.ref ?? ''}|${r.name ?? ''}|${r.roadClass}`;

// ───────────────────────── 取樣與合併 ─────────────────────────

export interface RoadSample {
  distM: number;
  /** 配對到的道路，null = 走廊內沒有方向相符的道路 */
  road: NormalizedRoad | null;
}

/** 沿路線每 stepM 取一點，配對道路。路線方位用取樣點前後各 stepM 的點算 */
export function matchRoute(points: readonly CorridorVertex[], index: RoadIndex, stepM = ROAD_SAMPLE_M): RoadSample[] {
  const total = points.at(-1)?.distM ?? 0;
  const at = (d: number): LatLng => interpolate(points, Math.max(0, Math.min(total, d)));
  const out: RoadSample[] = [];
  let prevKey: string | null = null;
  for (let d = 0; ; d += stepM) {
    const dist = Math.min(d, total);
    const here = at(dist);
    const bearing = bearingDeg(at(dist - stepM), at(dist + stepM));
    const i = index.match(here, bearing, prevKey);
    const road = i === null ? null : index.described[i]!;
    // 沒有名字也沒有編號的道路無法標示，當作沒有路
    const usable = road && (road.name || road.ref) ? road : null;
    out.push({ distM: dist, road: usable });
    prevKey = usable ? keyOf(usable) : null;
    if (dist >= total) break;
  }
  return out;
}

function interpolate(points: readonly CorridorVertex[], d: number): LatLng {
  // 二分搜尋所在線段
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distM <= d) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  const span = b.distM - a.distM;
  const t = span > 0 ? Math.max(0, Math.min(1, (d - a.distM) / span)) : 0;
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

interface Run {
  start: number;
  end: number;
  road: NormalizedRoad | null;
}

const sameRun = (a: Run, b: Run) =>
  (a.road === null && b.road === null) || (a.road !== null && b.road !== null && keyOf(a.road) === keyOf(b.road));

const len = (r: Run) => r.end - r.start;

function coalesce(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const last = out.at(-1);
    if (last && sameRun(last, r)) last.end = r.end;
    else out.push({ ...r });
  }
  return out;
}

/**
 * 取樣結果 → 連續路段。規則：
 * 1. 相鄰同名同編號的取樣合併；分界取兩個取樣點的中點。
 * 2. 兩側是同一條路、中間夾著短於 minM 的「沒有路」或別條路，視為雜訊，併入兩側。
 * 3a. 橋梁、隧道短於 MIN_STRUCTURE_SEGMENT_M，且相鄰有同一個編號的路段：併入相鄰（較長的）那一段。
 * 3b. 其他短於 minM 的路段（路口的匝道、連絡道），併入相鄰較長的那一側。兩側都是「沒有路」的短路段保留（不憑空消失）。
 * 4. 重複 2、3 直到穩定。「沒有路」的路段不輸出。
 */
export function mergeSamples(samples: readonly RoadSample[], totalM: number, minM = MIN_ROAD_SEGMENT_M): RouteRoadSegment[] {
  if (samples.length === 0) return [];
  let runs: Run[] = samples.map((s, i) => ({
    start: i === 0 ? 0 : (samples[i - 1]!.distM + s.distM) / 2,
    end: i === samples.length - 1 ? totalM : (s.distM + samples[i + 1]!.distM) / 2,
    road: s.road,
  }));
  runs = coalesce(runs);

  for (let guard = 0; guard < 1000; guard++) {
    let changed = false;
    // 2. A (短) A
    for (let i = 1; i < runs.length - 1; i++) {
      if (len(runs[i]!) < minM && sameRun(runs[i - 1]!, runs[i + 1]!) && !sameRun(runs[i - 1]!, runs[i]!) && runs[i - 1]!.road) {
        runs[i]!.road = runs[i - 1]!.road;
        changed = true;
      }
    }
    runs = coalesce(runs);
    // 3a. 短的橋梁、隧道併入同編號的相鄰路段
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      if (!r.road?.structure || len(r) >= MIN_STRUCTURE_SEGMENT_M) continue;
      const same = (n: Run | undefined) => (n?.road && r.road!.ref !== null && n.road.ref === r.road!.ref && !n.road.structure ? n : null);
      const prev = same(runs[i - 1]);
      const next = same(runs[i + 1]);
      const target = prev && next ? (len(prev) >= len(next) ? prev : next) : (prev ?? next);
      if (!target) continue;
      r.road = target.road;
      changed = true;
      break;
    }
    runs = coalesce(runs);
    // 3b. 短的有路路段併入相鄰較長的有路路段
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      if (!r.road || len(r) >= minM) continue;
      const prev = i > 0 && runs[i - 1]!.road ? runs[i - 1]! : null;
      const next = i < runs.length - 1 && runs[i + 1]!.road ? runs[i + 1]! : null;
      const target = prev && next ? (len(prev) >= len(next) ? prev : next) : (prev ?? next);
      if (!target) continue;
      r.road = target.road;
      changed = true;
      break;
    }
    runs = coalesce(runs);
    if (!changed) break;
  }

  return runs
    .filter((r) => r.road)
    .map((r) => ({
      startDistM: Math.round(r.start),
      endDistM: Math.round(r.end),
      name: r.road!.name,
      ref: r.road!.ref,
      roadClass: r.road!.roadClass,
    }));
}
