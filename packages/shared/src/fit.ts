/**
 * 最小的 FIT 編解碼器，只處理路線需要的部分：
 * - 編碼：Course 檔（file_id、course、lap、event、record、course_point），Karoo 與 Garmin 可匯入。
 * - 解碼：讀出名稱與 record 的座標、海拔，可吃 Course 檔與一般活動檔。
 * 格式依 Garmin FIT SDK 的 Protocol 文件。純 Uint8Array / DataView，不依賴 Node。
 */
import type { RawPoint } from './routeStats.js';
import { utf8Decode, utf8Encode } from './text.js';

export class FitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FitError';
  }
}

/** FIT 的時間起點 1989-12-31T00:00:00Z，與 Unix epoch 相差的秒數 */
const FIT_EPOCH_S = 631_065_600;
const SEMICIRCLE = 2 ** 31 / 180;

const Base = {
  enum: 0x00,
  uint8: 0x02,
  sint16: 0x83,
  uint16: 0x84,
  sint32: 0x85,
  uint32: 0x86,
  string: 0x07,
  uint32z: 0x8c,
} as const;
type Base = (typeof Base)[keyof typeof Base];

const BASE_SIZE: Record<number, number> = {
  [Base.enum]: 1,
  [Base.uint8]: 1,
  [Base.sint16]: 2,
  [Base.uint16]: 2,
  [Base.sint32]: 4,
  [Base.uint32]: 4,
  [Base.uint32z]: 4,
};

const INVALID: Record<number, number> = {
  [Base.enum]: 0xff,
  [Base.uint8]: 0xff,
  [Base.sint16]: 0x7fff,
  [Base.uint16]: 0xffff,
  [Base.sint32]: 0x7fffffff,
  [Base.uint32]: 0xffffffff,
  [Base.uint32z]: 0,
};

const MESG = { fileId: 0, lap: 19, record: 20, event: 21, course: 31, coursePoint: 32 } as const;

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000,
  0x9c01, 0x8801, 0x4400,
];

export function fitCrc(bytes: Uint8Array, start = 0, end = bytes.length, crc = 0): number {
  for (let i = start; i < end; i++) {
    const byte = bytes[i] as number;
    let tmp = CRC_TABLE[crc & 0xf] as number;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ (CRC_TABLE[byte & 0xf] as number);
    tmp = CRC_TABLE[crc & 0xf] as number;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ (CRC_TABLE[(byte >> 4) & 0xf] as number);
  }
  return crc;
}

export const toSemicircles = (deg: number) => Math.round(deg * SEMICIRCLE);
export const fromSemicircles = (sc: number) => sc / SEMICIRCLE;
const toFitTime = (ms: number) => Math.max(0, Math.round(ms / 1000) - FIT_EPOCH_S);

// ───────────────────────── 編碼 ─────────────────────────

/** 欄位：[欄位編號, base type, 值]；字串的值是已編碼的位元組（含結尾 0） */
type FieldValue = [num: number, base: Base, value: number | Uint8Array | null];

class FitWriter {
  private chunks: Uint8Array[] = [];
  private size = 0;
  /** local message type → 上次的定義簽名，相同就不重送定義 */
  private defs = new Map<number, string>();

  private push(bytes: Uint8Array) {
    this.chunks.push(bytes);
    this.size += bytes.length;
  }

  message(local: number, global: number, fields: FieldValue[]) {
    const sizes = fields.map(([, base, v]) => (base === Base.string ? (v as Uint8Array).length : (BASE_SIZE[base] as number)));
    const signature = `${global}:${fields.map(([n, b], i) => `${n}/${b}/${sizes[i]}`).join(',')}`;
    if (this.defs.get(local) !== signature) {
      const def = new Uint8Array(6 + fields.length * 3);
      const dv = new DataView(def.buffer);
      def[0] = 0x40 | local;
      def[1] = 0; // reserved
      def[2] = 0; // little-endian
      dv.setUint16(3, global, true);
      def[5] = fields.length;
      fields.forEach(([num, base], i) => {
        def[6 + i * 3] = num;
        def[7 + i * 3] = sizes[i] as number;
        def[8 + i * 3] = base;
      });
      this.push(def);
      this.defs.set(local, signature);
    }
    const total = 1 + sizes.reduce((a, b) => a + b, 0);
    const data = new Uint8Array(total);
    const dv = new DataView(data.buffer);
    data[0] = local;
    let o = 1;
    fields.forEach(([, base, v], i) => {
      const size = sizes[i] as number;
      if (base === Base.string) {
        data.set(v as Uint8Array, o);
      } else {
        const n = v == null || !Number.isFinite(v as number) ? (INVALID[base] as number) : (v as number);
        switch (base) {
          case Base.enum:
          case Base.uint8:
            dv.setUint8(o, n);
            break;
          case Base.sint16:
            dv.setInt16(o, n, true);
            break;
          case Base.uint16:
            dv.setUint16(o, n, true);
            break;
          case Base.sint32:
            dv.setInt32(o, n, true);
            break;
          case Base.uint32:
          case Base.uint32z:
            dv.setUint32(o, n, true);
            break;
        }
      }
      o += size;
    });
    this.push(data);
  }

  finish(): Uint8Array {
    const header = new Uint8Array(14);
    const hv = new DataView(header.buffer);
    header[0] = 14;
    header[1] = 0x20; // protocol 2.0
    hv.setUint16(2, 2132, true); // profile 21.32
    hv.setUint32(4, this.size, true);
    header.set([0x2e, 0x46, 0x49, 0x54], 8); // ".FIT"
    hv.setUint16(12, fitCrc(header, 0, 12), true);

    const out = new Uint8Array(14 + this.size + 2);
    out.set(header, 0);
    let o = 14;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    new DataView(out.buffer).setUint16(o, fitCrc(out, 0, o), true);
    return out;
  }
}

/** UTF-8 編碼並截到 maxBytes（含結尾 0），不切斷多位元組字元 */
function fitString(text: string, maxBytes: number): Uint8Array {
  const enc = { encode: utf8Encode };
  let s = text;
  let bytes = enc.encode(s);
  while (bytes.length + 1 > maxBytes && s.length > 0) {
    s = Array.from(s).slice(0, -1).join('');
    bytes = enc.encode(s);
  }
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes, 0);
  return out;
}

/**
 * 官方 Garmin FIT SDK（@garmin/fitsdk v21.223.0 profile.js）的 course_point enum 數值。
 * 只列出本專案會用到的標準類型；沒有對應的地點一律用 generic (0)。
 */
export const FIT_COURSE_POINT_TYPE = {
  generic: 0,
  water: 3,
  food: 4,
  first_aid: 9,
  aid_station: 28,
  rest_area: 29,
  service: 31,
  toilet: 39,
  store: 48,
  transport: 51,
} as const;
export type FitCoursePointTypeName = keyof typeof FIT_COURSE_POINT_TYPE;

/** course_point.name 欄位寫入 FIT 時的 UTF-8 位元組上限（含結尾 0，不切斷多位元組字元） */
export const FIT_COURSE_POINT_NAME_MAX_BYTES = 32;

export interface FitCoursePoint {
  lat: number;
  lng: number;
  eleM: number | null;
  distM: number;
}

export interface FitCourseMark {
  lat: number;
  lng: number;
  distM: number;
  name: string;
  /** FIT course_point enum 數值；省略時為 0 (generic) */
  type?: number;
}

export interface FitCourseInput {
  name: string;
  points: readonly FitCoursePoint[];
  /** 起點、途經點、終點與沿線地點標記，會寫成 course_point */
  marks: readonly FitCourseMark[];
  ascentM: number;
  descentM: number;
  /** 檔案建立時間（epoch 毫秒），也是第一個點的時間 */
  startTime: number;
  /** 虛擬配速（公尺/秒），只用來產生 FIT 要求的時間欄位 */
  paceMps: number;
}

/** 產生 FIT Course 檔。沒有海拔的點寫成 FIT 的「無效值」，不寫假海拔。 */
export function encodeFitCourse(input: FitCourseInput): Uint8Array {
  const pts = input.points;
  if (pts.length < 2) throw new FitError('路線至少需要兩個點');
  const first = pts[0] as FitCoursePoint;
  const last = pts[pts.length - 1] as FitCoursePoint;
  const t0 = toFitTime(input.startTime);
  const timeAt = (distM: number) => t0 + Math.round(distM / input.paceMps);
  const totalS = timeAt(last.distM) - t0;
  const eleRaw = (e: number | null) => (e == null ? null : Math.round((e + 500) * 5));

  const w = new FitWriter();
  w.message(0, MESG.fileId, [
    [0, Base.enum, 6], // type = course
    [1, Base.uint16, 255], // manufacturer = development
    [2, Base.uint16, 0], // product
    [3, Base.uint32z, (t0 % 0xfffffffe) + 1], // serial_number
    [4, Base.uint32, t0], // time_created
  ]);
  w.message(1, MESG.course, [
    [4, Base.enum, 2], // sport = cycling
    [5, Base.string, fitString(input.name || 'Route', 64)],
  ]);
  w.message(2, MESG.lap, [
    [253, Base.uint32, t0 + totalS],
    [2, Base.uint32, t0],
    [3, Base.sint32, toSemicircles(first.lat)],
    [4, Base.sint32, toSemicircles(first.lng)],
    [5, Base.sint32, toSemicircles(last.lat)],
    [6, Base.sint32, toSemicircles(last.lng)],
    [7, Base.uint32, totalS * 1000],
    [8, Base.uint32, totalS * 1000],
    [9, Base.uint32, Math.round(last.distM * 100)],
    [21, Base.uint16, Math.min(0xfffe, Math.round(input.ascentM))],
    [22, Base.uint16, Math.min(0xfffe, Math.round(input.descentM))],
  ]);
  w.message(3, MESG.event, [
    [253, Base.uint32, t0],
    [0, Base.enum, 0], // event = timer
    [1, Base.enum, 0], // event_type = start
    [4, Base.uint8, 0], // event_group
  ]);
  for (const p of pts) {
    w.message(4, MESG.record, [
      [253, Base.uint32, timeAt(p.distM)],
      [0, Base.sint32, toSemicircles(p.lat)],
      [1, Base.sint32, toSemicircles(p.lng)],
      [2, Base.uint16, eleRaw(p.eleM)],
      [5, Base.uint32, Math.round(p.distM * 100)],
    ]);
  }
  w.message(3, MESG.event, [
    [253, Base.uint32, t0 + totalS],
    [0, Base.enum, 0],
    [1, Base.enum, 9], // event_type = stop_disable_all
    [4, Base.uint8, 0],
  ]);
  input.marks.forEach((m, i) => {
    const distM = Math.max(0, m.distM);
    w.message(5, MESG.coursePoint, [
      [254, Base.uint16, i], // message_index
      [1, Base.uint32, timeAt(distM)],
      [2, Base.sint32, toSemicircles(m.lat)],
      [3, Base.sint32, toSemicircles(m.lng)],
      [4, Base.uint32, Math.round(distM * 100)],
      [5, Base.enum, m.type ?? FIT_COURSE_POINT_TYPE.generic],
      [6, Base.string, fitString(m.name, FIT_COURSE_POINT_NAME_MAX_BYTES)],
    ]);
  });
  return w.finish();
}

// ───────────────────────── 解碼 ─────────────────────────

interface FieldDef {
  num: number;
  size: number;
  base: number;
}
interface MesgDef {
  global: number;
  little: boolean;
  fields: FieldDef[];
  devSize: number;
  total: number;
}

export interface DecodedFitCoursePoint {
  lat: number;
  lng: number;
  distM: number | null;
  type: number;
  name: string;
}

export interface DecodedFit {
  name: string | null;
  points: RawPoint[];
  coursePoints: DecodedFitCoursePoint[];
}

function readField(dv: DataView, o: number, f: FieldDef, little: boolean): number | string | null {
  const t = f.base & 0x1f;
  // 只解析需要的型別；陣列欄位（size 大於型別大小）取第一個值
  switch (t) {
    case 0x00: // enum
    case 0x02: // uint8
    case 0x0a: {
      const v = dv.getUint8(o);
      return v === 0xff || (t === 0x0a && v === 0) ? null : v;
    }
    case 0x01: {
      const v = dv.getInt8(o);
      return v === 0x7f ? null : v;
    }
    case 0x03: {
      if (f.size < 2) return null;
      const v = dv.getInt16(o, little);
      return v === 0x7fff ? null : v;
    }
    case 0x04:
    case 0x0b: {
      if (f.size < 2) return null;
      const v = dv.getUint16(o, little);
      return v === 0xffff || (t === 0x0b && v === 0) ? null : v;
    }
    case 0x05: {
      if (f.size < 4) return null;
      const v = dv.getInt32(o, little);
      return v === 0x7fffffff ? null : v;
    }
    case 0x06:
    case 0x0c: {
      if (f.size < 4) return null;
      const v = dv.getUint32(o, little);
      return v === 0xffffffff || (t === 0x0c && v === 0) ? null : v;
    }
    case 0x07: {
      const bytes = new Uint8Array(dv.buffer, dv.byteOffset + o, f.size);
      const end = bytes.indexOf(0);
      const s = utf8Decode(end >= 0 ? bytes.subarray(0, end) : bytes);
      return s || null;
    }
    default:
      return null;
  }
}

/** 解碼 FIT 檔，取出 course 名稱與所有帶座標的 record。CRC 不符時丟錯。 */
export function decodeFit(bytes: Uint8Array): DecodedFit {
  if (bytes.length < 14) throw new FitError('檔案太短，不是 FIT 檔');
  const headerSize = bytes[0] as number;
  const sig = String.fromCharCode(...bytes.subarray(8, 12));
  if ((headerSize !== 12 && headerSize !== 14) || sig !== '.FIT') throw new FitError('不是 FIT 檔');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataSize = dv.getUint32(4, true);
  const end = headerSize + dataSize;
  if (end + 2 > bytes.length) throw new FitError('FIT 檔不完整');
  const crc = dv.getUint16(end, true);
  if (crc !== 0 && fitCrc(bytes, 0, end) !== crc) throw new FitError('FIT 檔的 CRC 不符，檔案可能已損毀');

  const defs = new Map<number, MesgDef>();
  const points: RawPoint[] = [];
  const coursePoints: DecodedFitCoursePoint[] = [];
  let name: string | null = null;
  let o = headerSize;

  while (o < end) {
    const h = bytes[o] as number;
    o += 1;
    let local: number;
    if (h & 0x80) {
      // 壓縮時間戳的資料訊息
      local = (h >> 5) & 0x03;
    } else if (h & 0x40) {
      local = h & 0x0f;
      const little = bytes[o + 1] === 0;
      const global = dv.getUint16(o + 2, little);
      const n = bytes[o + 4] as number;
      o += 5;
      const fields: FieldDef[] = [];
      for (let i = 0; i < n; i++) {
        fields.push({ num: bytes[o] as number, size: bytes[o + 1] as number, base: bytes[o + 2] as number });
        o += 3;
      }
      let devSize = 0;
      if (h & 0x20) {
        const dn = bytes[o] as number;
        o += 1;
        for (let i = 0; i < dn; i++) {
          devSize += bytes[o + 1] as number;
          o += 3;
        }
      }
      const total = fields.reduce((a, f) => a + f.size, 0) + devSize;
      defs.set(local, { global, little, fields, devSize, total });
      continue;
    } else {
      local = h & 0x0f;
    }

    const def = defs.get(local);
    if (!def) throw new FitError('FIT 檔格式錯誤：資料訊息缺少定義');
    if (o + def.total > end) throw new FitError('FIT 檔不完整');

    if (def.global === MESG.record || def.global === MESG.course || def.global === MESG.coursePoint) {
      const values = new Map<number, number | string | null>();
      let fo = o;
      for (const f of def.fields) {
        values.set(f.num, readField(dv, fo, f, def.little));
        fo += f.size;
      }
      if (def.global === MESG.course) {
        const n = values.get(5);
        if (typeof n === 'string') name = n;
      } else if (def.global === MESG.coursePoint) {
        const lat = values.get(2);
        const lng = values.get(3);
        if (typeof lat === 'number' && typeof lng === 'number') {
          const distRaw = values.get(4);
          const typeRaw = values.get(5);
          const nameRaw = values.get(6);
          coursePoints.push({
            lat: fromSemicircles(lat),
            lng: fromSemicircles(lng),
            distM: typeof distRaw === 'number' ? distRaw / 100 : null,
            type: typeof typeRaw === 'number' ? typeRaw : 0,
            name: typeof nameRaw === 'string' ? nameRaw : '',
          });
        }
      } else {
        const lat = values.get(0);
        const lng = values.get(1);
        if (typeof lat === 'number' && typeof lng === 'number') {
          const enh = values.get(78);
          const alt = values.get(2);
          const raw = typeof enh === 'number' ? enh : typeof alt === 'number' ? alt : null;
          points.push({
            lat: fromSemicircles(lat),
            lng: fromSemicircles(lng),
            eleM: raw == null ? null : raw / 5 - 500,
          });
        }
      }
    }
    o += def.total;
  }
  return { name, points, coursePoints };
}
