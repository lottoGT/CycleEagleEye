/**
 * 本機 OSM 資料庫的幾何編碼：把一個物件的所有座標壓成一個 BLOB（int32，1e-7 度），
 * 跟 OSM 本身的座標精度相同，不損失任何資訊。
 *
 * 版面（全部 little-endian int32）：
 *   [部分數] 然後每個部分 [角色碼][點數][lat×1e7, lon×1e7]…
 * 角色碼：0 = 線或點、1 = multipolygon 外環、2 = multipolygon 內環（洞）
 */

export type Pt = [lat: number, lon: number];
export type PartRole = 'line' | 'outer' | 'inner';

export interface GeomPart {
  role: PartRole;
  pts: Pt[];
}

const SCALE = 1e7;
const ROLE_CODE: Record<PartRole, number> = { line: 0, outer: 1, inner: 2 };
const CODE_ROLE: PartRole[] = ['line', 'outer', 'inner'];

export function encodeGeom(parts: readonly GeomPart[]): Buffer {
  let ints = 1;
  for (const p of parts) ints += 2 + p.pts.length * 2;
  const buf = Buffer.alloc(ints * 4);
  let o = 0;
  buf.writeInt32LE(parts.length, o);
  o += 4;
  for (const p of parts) {
    buf.writeInt32LE(ROLE_CODE[p.role], o);
    buf.writeInt32LE(p.pts.length, o + 4);
    o += 8;
    for (const [lat, lon] of p.pts) {
      buf.writeInt32LE(Math.round(lat * SCALE), o);
      buf.writeInt32LE(Math.round(lon * SCALE), o + 4);
      o += 8;
    }
  }
  return buf;
}

export function decodeGeom(bytes: Uint8Array): GeomPart[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const n = dv.getInt32(o, true);
  o += 4;
  const parts: GeomPart[] = [];
  for (let i = 0; i < n; i++) {
    const role = CODE_ROLE[dv.getInt32(o, true)] ?? 'line';
    const count = dv.getInt32(o + 4, true);
    o += 8;
    const pts: Pt[] = new Array<Pt>(count);
    for (let k = 0; k < count; k++) {
      pts[k] = [dv.getInt32(o, true) / SCALE, dv.getInt32(o + 4, true) / SCALE];
      o += 8;
    }
    parts.push({ role, pts });
  }
  return parts;
}

export interface Bounds {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

export function boundsOf(parts: readonly GeomPart[]): Bounds | null {
  let b: Bounds | null = null;
  for (const p of parts) {
    for (const [lat, lon] of p.pts) {
      if (!b) b = { minLat: lat, maxLat: lat, minLon: lon, maxLon: lon };
      else {
        if (lat < b.minLat) b.minLat = lat;
        if (lat > b.maxLat) b.maxLat = lat;
        if (lon < b.minLon) b.minLon = lon;
        if (lon > b.maxLon) b.maxLon = lon;
      }
    }
  }
  return b;
}
