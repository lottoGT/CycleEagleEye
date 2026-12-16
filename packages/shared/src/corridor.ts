/**
 * 路線走廊：找出離路線 N 公尺內的點（補給點、CCTV、測站），算出最接近的路線里程與離路線的垂直距離。
 * 也提供外部查詢用的切塊（Overpass 依格子查、依格子快取）與沿線等距取樣（天氣）。
 * 純函式，不依賴 Node 或 DOM。
 */
import { haversineM, type LatLng } from './geo.js';

/** 走廊用的路線點：只需要經緯度與累積里程（RoutePoint 相容） */
export interface CorridorVertex {
  lat: number;
  lng: number;
  distM: number;
}

export interface CorridorHit {
  /** 最接近的路線里程（公尺） */
  routeDistM: number;
  /** 離路線的垂直距離（公尺） */
  offRouteM: number;
}

const M_PER_DEG_LAT = 111_320;

/**
 * 路線走廊索引。建立時把每一段放進格子（格子大小 cellM），查詢時只看附近格子裡的路段。
 * 路線折返或繞圈時，一個點可能同時靠近好幾段：取最近的一段；距離差不到 1 m 時取里程較小的。
 */
export class RouteCorridor {
  private readonly pts: readonly CorridorVertex[];
  private readonly cells = new Map<string, number[]>();
  private readonly cellM: number;
  private readonly kx: number;

  constructor(points: readonly CorridorVertex[], cellM = 500) {
    this.pts = points;
    this.cellM = cellM;
    const lat0 = points.length ? points[0]!.lat : 0;
    this.kx = Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG_LAT;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const [x0, x1] = [this.cx(Math.min(a.lng, b.lng)), this.cx(Math.max(a.lng, b.lng))];
      const [y0, y1] = [this.cy(Math.min(a.lat, b.lat)), this.cy(Math.max(a.lat, b.lat))];
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = `${x},${y}`;
          const list = this.cells.get(key);
          if (list) list.push(i);
          else this.cells.set(key, [i]);
        }
      }
    }
  }

  private cx(lng: number) {
    return Math.floor((lng * this.kx) / this.cellM);
  }
  private cy(lat: number) {
    return Math.floor((lat * M_PER_DEG_LAT) / this.cellM);
  }

  /** 路線總長 */
  get lengthM(): number {
    return this.pts.length ? this.pts.at(-1)!.distM : 0;
  }

  /** 離路線 maxOffsetM 以內就回傳最接近的里程，否則 null */
  locate(p: LatLng, maxOffsetM: number): CorridorHit | null {
    if (this.pts.length === 0) return null;
    if (this.pts.length === 1) {
      const d = haversineM(p, this.pts[0]!);
      return d <= maxOffsetM ? { routeDistM: this.pts[0]!.distM, offRouteM: d } : null;
    }
    const r = Math.ceil(maxOffsetM / this.cellM);
    const x = this.cx(p.lng);
    const y = this.cy(p.lat);
    const seen = new Set<number>();
    let best: CorridorHit | null = null;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const list = this.cells.get(`${x + dx},${y + dy}`);
        if (!list) continue;
        for (const i of list) {
          if (seen.has(i)) continue;
          seen.add(i);
          const hit = this.projectOnSegment(p, i);
          if (hit.offRouteM > maxOffsetM) continue;
          if (
            !best ||
            hit.offRouteM < best.offRouteM - 1 ||
            (Math.abs(hit.offRouteM - best.offRouteM) <= 1 && hit.routeDistM < best.routeDistM)
          ) {
            best = hit;
          }
        }
      }
    }
    return best;
  }

  /** 每次進入點位的半徑都取一個最近里程，保留折返或繞圈後的再次經過。 */
  locatePasses(p: LatLng, maxOffsetM: number): CorridorHit[] {
    if (this.pts.length < 2) {
      const hit = this.locate(p, maxOffsetM);
      return hit ? [hit] : [];
    }
    const indices = new Set<number>();
    const r = Math.ceil(maxOffsetM / this.cellM);
    const x = this.cx(p.lng);
    const y = this.cy(p.lat);
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const list = this.cells.get(`${x + dx},${y + dy}`);
        if (list) for (const i of list) indices.add(i);
      }
    }
    const passes: CorridorHit[] = [];
    let prev = -2;
    for (const i of [...indices].sort((a, b) => a - b)) {
      const hit = this.projectOnSegment(p, i);
      if (hit.offRouteM > maxOffsetM) continue;
      // 折返點在半徑外時，即使是相鄰的兩條長線段也算兩次。
      if (i !== prev + 1 || haversineM(p, this.pts[i]!) > maxOffsetM) {
        passes.push(hit);
      } else if (hit.offRouteM < passes.at(-1)!.offRouteM) {
        passes[passes.length - 1] = hit;
      }
      prev = i;
    }
    return passes;
  }

  private projectOnSegment(p: LatLng, i: number): CorridorHit {
    const a = this.pts[i]!;
    const b = this.pts[i + 1]!;
    const k = Math.cos((p.lat * Math.PI) / 180) * M_PER_DEG_LAT;
    const ax = (a.lng - p.lng) * k;
    const ay = (a.lat - p.lat) * M_PER_DEG_LAT;
    const bx = (b.lng - p.lng) * k;
    const by = (b.lat - p.lat) * M_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    return {
      routeDistM: a.distM + (b.distM - a.distM) * t,
      offRouteM: Math.hypot(ax + dx * t, ay + dy * t),
    };
  }
}

/**
 * 把一批點篩成走廊內的，附上 routeDistM 與 offRouteM，依里程排序。
 * 同一個走廊要查很多批時，自己建一個 RouteCorridor 重複用。
 */
export function withinCorridor<T extends LatLng>(
  points: readonly CorridorVertex[] | RouteCorridor,
  items: readonly T[],
  maxOffsetM: number,
): (T & CorridorHit)[] {
  const corridor = points instanceof RouteCorridor ? points : new RouteCorridor(points);
  const out: (T & CorridorHit)[] = [];
  for (const item of items) {
    const hit = corridor.locate(item, maxOffsetM);
    if (hit) out.push({ ...item, routeDistM: hit.routeDistM, offRouteM: hit.offRouteM });
  }
  return out.sort((a, b) => a.routeDistM - b.routeDistM);
}

/** 只有經緯度的點（例如編輯中、還沒存的路線）補上累積里程 */
export function withCumulativeDistance(points: readonly LatLng[]): CorridorVertex[] {
  const out: CorridorVertex[] = [];
  let d = 0;
  for (let i = 0; i < points.length; i++) {
    if (i > 0) d += haversineM(points[i - 1]!, points[i]!);
    out.push({ lat: points[i]!.lat, lng: points[i]!.lng, distM: d });
  }
  return out;
}

// ───────────────────── 依格子查詢外部資料 ─────────────────────

export interface CorridorTile {
  /** 格子的穩定代號，例如 "0.05:479:2419"，快取用 */
  key: string;
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * 覆蓋整條走廊的經緯度格子（tileDeg 度一格）。外部查詢依格子切段，
 * 長路線不會一次查太大的範圍；格子固定，不同路線經過同一區時共用快取。
 */
export function corridorTiles(points: readonly LatLng[], bufferM: number, tileDeg = 0.05): CorridorTile[] {
  const keys = new Map<string, CorridorTile>();
  const add = (ix: number, iy: number) => {
    const key = `${tileDeg}:${ix}:${iy}`;
    if (keys.has(key)) return;
    keys.set(key, {
      key,
      south: round6(iy * tileDeg),
      west: round6(ix * tileDeg),
      north: round6((iy + 1) * tileDeg),
      east: round6((ix + 1) * tileDeg),
    });
  };
  // 沿線每隔不到半格取一點，以 buffer 擴張成小方框，標記它碰到的格子
  const stepM = Math.max(50, Math.min(bufferM, (tileDeg * M_PER_DEG_LAT) / 4));
  const visit = (p: LatLng) => {
    const dLat = bufferM / M_PER_DEG_LAT;
    const dLng = bufferM / (Math.cos((p.lat * Math.PI) / 180) * M_PER_DEG_LAT);
    const x0 = Math.floor((p.lng - dLng) / tileDeg);
    const x1 = Math.floor((p.lng + dLng) / tileDeg);
    const y0 = Math.floor((p.lat - dLat) / tileDeg);
    const y1 = Math.floor((p.lat + dLat) / tileDeg);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) add(x, y);
  };
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    visit(a);
    const b = points[i + 1];
    if (!b) continue;
    const seg = haversineM(a, b);
    const n = Math.floor(seg / stepM);
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1);
      visit({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
    }
  }
  return [...keys.values()].sort((a, b) => a.key.localeCompare(b.key));
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

// ───────────────────── 沿線等距取樣 ─────────────────────

export interface RouteSample {
  lat: number;
  lng: number;
  routeDistM: number;
}

/** 從起點每 everyM 公尺取一點，終點一定包含（最後一段太短時以終點取代前一點） */
export function sampleAlongRoute(points: readonly CorridorVertex[], everyM: number): RouteSample[] {
  if (!(everyM > 0)) throw new Error('everyM 必須大於 0');
  if (points.length === 0) return [];
  const first = points[0]!;
  const last = points.at(-1)!;
  const total = last.distM - first.distM;
  const out: RouteSample[] = [];
  let i = 0;
  for (let d = first.distM; d < last.distM; d += everyM) {
    while (i < points.length - 2 && points[i + 1]!.distM < d) i++;
    const a = points[i]!;
    const b = points[i + 1] ?? a;
    const span = b.distM - a.distM;
    const t = span > 0 ? Math.max(0, Math.min(1, (d - a.distM) / span)) : 0;
    out.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t, routeDistM: d });
  }
  const end = { lat: last.lat, lng: last.lng, routeDistM: last.distM };
  if (out.length > 1 && total > 0 && last.distM - out.at(-1)!.routeDistM < everyM / 3) out[out.length - 1] = end;
  else out.push(end);
  return out;
}
