/**
 * 本機 OSM 查詢：吃 Overpass QL（子集，見 ql.ts），回傳與 Overpass JSON 同形的結果，
 * 讓既有的解析函式（parseMapElements、parseRoads、parseNearFeatures…）完全不用改。
 */
import { boundsOf, decodeGeom, type Bounds, type GeomPart, type Pt } from './codec.js';
import { pointInRing, projFor, touchesBox, withinAround } from './geometry.js';
import { parseAreaQuery, parseQuery, QlError, type Around, type OutSpec, type Statement, type TagFilter } from './ql.js';
import type { FeatureKind, FeatureRow, OsmMeta, OsmReader } from './store.js';

export { QlError };

export interface LocalElement {
  type: 'node' | 'way' | 'relation' | 'x';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  geometry?: ({ lat: number; lon: number } | null)[];
  members?: { type: 'way'; ref: number; role: string; geometry: ({ lat: number; lon: number } | null)[] }[];
  tags?: Record<string, string>;
}

export interface LocalResponse {
  version: number;
  generator: string;
  osm3s: { timestamp_osm_base: string | null; copyright: string };
  elements: LocalElement[];
}

const COPYRIGHT = 'The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.';
/** 一個 around 查詢折線拆成幾段（每段約這麼長）各查一次空間索引，避免長直線的外框太大 */
const AROUND_GROUP_M = 600;
const M_PER_DEG = 111_320;

const KIND_OF: Record<Statement['type'], FeatureKind[]> = {
  node: ['n'],
  way: ['w'],
  relation: ['r'],
  nwr: ['n', 'w', 'r'],
};
const TYPE_NAME: Record<FeatureKind, 'node' | 'way' | 'relation'> = { n: 'node', w: 'way', r: 'relation' };
const KIND_ORDER: Record<FeatureKind, number> = { n: 0, w: 1, r: 2 };

const round7 = (v: number) => Math.round(v * 1e7) / 1e7;
const ll = (p: Pt) => ({ lat: round7(p[0]), lon: round7(p[1]) });

/** 一次 query() 內共用的暫存：同一個物件只解析一次 */
interface Memo {
  tags: Map<number, Record<string, string>>;
  parts: Map<number, GeomPart[]>;
  /** around 條件 key → 這個條件下取到的原始候選 */
  aroundRows: Map<string, FeatureRow[]>;
  aroundMatch: Map<string, Map<number, boolean>>;
}

export class OsmLocalQuery {
  /** 行政區多邊形（很大，解開後留著） */
  private readonly polyCache = new Map<number, GeomPart[]>();

  constructor(private reader: OsmReader) {}

  /** 換掉背後的資料庫（離線地圖資料包安裝後呼叫）；行政區快取留著舊資料的幾何，一併清掉 */
  swapReader(reader: OsmReader): void {
    if (reader === this.reader) return;
    const old = this.reader;
    old.close();
    this.reader = reader;
    this.polyCache.clear();
  }

  get meta(): OsmMeta {
    return this.reader.meta;
  }

  /** 執行 Overpass QL（子集）。不支援的語法丟 QlError */
  query(ql: string): LocalResponse {
    const area = parseAreaQuery(ql);
    const elements = area ? this.runArea(area) : this.runGeneral(ql);
    return {
      version: 0.6,
      generator: 'cgel-osm-local',
      osm3s: { timestamp_osm_base: this.reader.meta.dataTimestamp, copyright: COPYRIGHT },
      elements,
    };
  }

  // ───────────── 一般查詢 ─────────────

  private runGeneral(ql: string): LocalElement[] {
    const parsed = parseQuery(ql);
    const memo: Memo = { tags: new Map(), parts: new Map(), aroundRows: new Map(), aroundMatch: new Map() };
    const out: LocalElement[] = [];
    for (const spec of parsed.outs) {
      const set = new Map<string, FeatureRow>();
      for (const st of spec.statements) {
        for (const row of this.runStatement(st, memo)) set.set(`${row.kind}${row.osmId}`, row);
      }
      const rows = [...set.values()].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.osmId - b.osmId);
      for (const row of rows) out.push(this.render(row, spec, memo));
    }
    return out;
  }

  private tagsOf(row: FeatureRow, memo: Memo): Record<string, string> {
    let t = memo.tags.get(row.id);
    if (!t) {
      t = JSON.parse(row.tagsJson) as Record<string, string>;
      memo.tags.set(row.id, t);
    }
    return t;
  }

  private partsOf(row: FeatureRow, memo: Memo): GeomPart[] {
    let p = memo.parts.get(row.id);
    if (!p) {
      p = decodeGeom(row.geom);
      memo.parts.set(row.id, p);
    }
    return p;
  }

  private matchesTags(row: FeatureRow, filters: readonly TagFilter[], memo: Memo): boolean {
    // 先用字串快速排除：需要某個鍵存在但整串 JSON 裡根本沒有它
    for (const f of filters) {
      if (f.op === 'exists' || f.op === '=' || f.op === '~') {
        if (!row.tagsJson.includes(JSON.stringify(f.key))) return false;
      }
    }
    const tags = this.tagsOf(row, memo);
    for (const f of filters) {
      const v = tags[f.key];
      switch (f.op) {
        case 'exists':
          if (v === undefined) return false;
          break;
        case '=':
          if (v !== f.value) return false;
          break;
        case '!=':
          if (v === f.value) return false;
          break;
        case '~':
          if (v === undefined || !f.re.test(v)) return false;
          break;
        case '!~':
          if (v !== undefined && f.re.test(v)) return false;
          break;
      }
    }
    return true;
  }

  private aroundCandidates(around: Around, memo: Memo): FeatureRow[] {
    const hit = memo.aroundRows.get(around.key);
    if (hit) return hit;
    const seen = new Map<number, FeatureRow>();
    const pts = around.coords;
    const midLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
    const dLat = around.radiusM / M_PER_DEG;
    const dLon = around.radiusM / (M_PER_DEG * Math.cos((midLat * Math.PI) / 180));
    const flush = (b: Bounds) => {
      for (const row of this.reader.inBox({ minLat: b.minLat - dLat, maxLat: b.maxLat + dLat, minLon: b.minLon - dLon, maxLon: b.maxLon + dLon })) {
        seen.set(row.id, row);
      }
    };
    let b: Bounds = { minLat: pts[0]!.lat, maxLat: pts[0]!.lat, minLon: pts[0]!.lon, maxLon: pts[0]!.lon };
    let runM = 0;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i]!;
      const q = pts[i - 1]!;
      runM += Math.hypot((p.lat - q.lat) * M_PER_DEG, (p.lon - q.lon) * M_PER_DEG * Math.cos((p.lat * Math.PI) / 180));
      b = {
        minLat: Math.min(b.minLat, p.lat),
        maxLat: Math.max(b.maxLat, p.lat),
        minLon: Math.min(b.minLon, p.lon),
        maxLon: Math.max(b.maxLon, p.lon),
      };
      if (runM >= AROUND_GROUP_M) {
        flush(b);
        b = { minLat: p.lat, maxLat: p.lat, minLon: p.lon, maxLon: p.lon };
        runM = 0;
      }
    }
    flush(b);
    const rows = [...seen.values()];
    memo.aroundRows.set(around.key, rows);
    return rows;
  }

  private runStatement(st: Statement, memo: Memo): FeatureRow[] {
    const kinds = KIND_OF[st.type];
    let candidates: FeatureRow[];
    if (st.around) candidates = this.aroundCandidates(st.around, memo);
    else {
      const b = st.bbox!;
      candidates = this.reader.inBox({ minLat: b.south, maxLat: b.north, minLon: b.west, maxLon: b.east });
    }
    const out: FeatureRow[] = [];
    let matchMemo: Map<number, boolean> | undefined;
    let proj: ReturnType<typeof projFor> | undefined;
    if (st.around) {
      matchMemo = memo.aroundMatch.get(st.around.key);
      if (!matchMemo) memo.aroundMatch.set(st.around.key, (matchMemo = new Map()));
      proj = projFor(st.around.coords.reduce((s, p) => s + p.lat, 0) / st.around.coords.length);
    }
    for (const row of candidates) {
      if (!kinds.includes(row.kind)) continue;
      if (!this.matchesTags(row, st.tags, memo)) continue;
      const parts = this.partsOf(row, memo);
      if (st.around) {
        let ok = matchMemo!.get(row.id);
        if (ok === undefined) {
          ok = withinAround(parts.map((p) => p.pts), st.around.coords, st.around.radiusM, proj!);
          matchMemo!.set(row.id, ok);
        }
        if (!ok) continue;
      }
      if (st.bbox && !touchesBox(parts.map((p) => p.pts), st.bbox)) continue;
      out.push(row);
    }
    return out;
  }

  private render(row: FeatureRow, spec: OutSpec, memo: Memo): LocalElement {
    const tags = this.tagsOf(row, memo);
    const type = TYPE_NAME[row.kind];
    const parts = this.partsOf(row, memo);
    const clip = spec.clip;
    const inClip = (p: Pt) => !clip || (p[0] >= clip.south && p[0] <= clip.north && p[1] >= clip.west && p[1] <= clip.east);
    if (row.kind === 'n') {
      const p = parts[0]!.pts[0]!;
      return { type, id: row.osmId, lat: round7(p[0]), lon: round7(p[1]), tags };
    }
    const b = boundsOf(parts)!;
    const bounds = { minlat: round7(b.minLat), minlon: round7(b.minLon), maxlat: round7(b.maxLat), maxlon: round7(b.maxLon) };
    if (spec.mode === 'center') {
      return { type, id: row.osmId, center: { lat: round7((b.minLat + b.maxLat) / 2), lon: round7((b.minLon + b.maxLon) / 2) }, tags };
    }
    if (spec.mode === 'bb') return { type, id: row.osmId, bounds, tags };
    if (spec.mode === 'tags') return { type, id: row.osmId, tags };
    // geom
    if (row.kind === 'w') {
      const pts = parts[0]!.pts;
      return { type, id: row.osmId, bounds, geometry: pts.map((p) => (inClip(p) ? ll(p) : null)), tags };
    }
    return {
      type,
      id: row.osmId,
      bounds,
      members: parts.map((p, i) => ({
        type: 'way' as const,
        ref: -(i + 1),
        role: p.role === 'inner' ? 'inner' : 'outer',
        geometry: p.pts.map((pt) => (inClip(pt) ? ll(pt) : null)),
      })),
      tags,
    };
  }

  // ───────────── 行政區（is_in） ─────────────

  private polygonOf(row: FeatureRow): GeomPart[] {
    let p = this.polyCache.get(row.id);
    if (!p) {
      p = decodeGeom(row.geom);
      if (this.polyCache.size >= 400) this.polyCache.delete(this.polyCache.keys().next().value!);
      this.polyCache.set(row.id, p);
    }
    return p;
  }

  private runArea(area: NonNullable<ReturnType<typeof parseAreaQuery>>): LocalElement[] {
    const out: LocalElement[] = [];
    for (const pt of area.points) {
      const eps = 1e-6;
      const rows = this.reader.inBox({ minLat: pt.lat - eps, maxLat: pt.lat + eps, minLon: pt.lon - eps, maxLon: pt.lon + eps });
      for (const row of rows) {
        if (row.kind === 'n' || !row.tagsJson.includes('"boundary":"administrative"')) continue;
        const tags = JSON.parse(row.tagsJson) as Record<string, string>;
        if (tags.boundary !== 'administrative') continue;
        const al = Number(tags.admin_level);
        if (!pt.levels.has(al)) continue;
        const parts = this.polygonOf(row);
        const inOuter = parts.some((p) => p.role !== 'inner' && pointInRing(pt.lat, pt.lon, p.pts));
        if (!inOuter || parts.some((p) => p.role === 'inner' && pointInRing(pt.lat, pt.lon, p.pts))) continue;
        const outTags: Record<string, string> = { idx: String(pt.idx), al: String(tags.admin_level) };
        if (tags.name) outTags.name = tags.name;
        out.push({ type: 'x', id: row.osmId, tags: outTags });
      }
    }
    return out;
  }
}
