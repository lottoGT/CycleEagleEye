/**
 * 純函式解析 JPEG 的 EXIF 資訊（GPS、拍攝時間、Orientation）。
 * 不依賴外部套件或 DOM；格式不符、非 JPEG（如 HEIC）或讀取失敗時回傳空值與預設方向 1，絕不造假或拋錯。
 */

/** EXIF 的 DateTimeOriginal 沒有內建時區時，預設視為台灣時間 UTC+08:00 */
export const DEFAULT_EXIF_OFFSET_MINUTES = 8 * 60;

export interface ExifData {
  gps: { lat: number; lng: number } | null;
  /** 拍攝時間（epoch ms）；讀不到或格式無效為 null */
  takenAt: number | null;
  /** EXIF Orientation（1..8），讀不到或無效時預設為 1 */
  orientation: number;
}

const TIFF_TYPE_SIZE: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
};

const TAG_ORIENTATION = 0x0112;
const TAG_EXIF_IFD = 0x8769;
const TAG_GPS_IFD = 0x8825;
const TAG_DATE_TIME_ORIGINAL = 0x9003;
const TAG_OFFSET_TIME_ORIGINAL = 0x9011;

const GPS_LAT_REF = 0x0001;
const GPS_LAT = 0x0002;
const GPS_LNG_REF = 0x0003;
const GPS_LNG = 0x0004;

interface IfdEntry {
  tag: number;
  type: number;
  count: number;
  valueFieldOff: number;
}

class TiffReader {
  private readonly view: DataView;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly start: number,
    private readonly length: number,
    private readonly littleEndian: boolean,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset + start, length);
  }

  has(relOff: number, size: number): boolean {
    return relOff >= 0 && size >= 0 && relOff + size <= this.length;
  }

  u16(relOff: number): number | null {
    if (!this.has(relOff, 2)) return null;
    return this.view.getUint16(relOff, this.littleEndian);
  }

  u32(relOff: number): number | null {
    if (!this.has(relOff, 4)) return null;
    return this.view.getUint32(relOff, this.littleEndian);
  }

  i32(relOff: number): number | null {
    if (!this.has(relOff, 4)) return null;
    return this.view.getInt32(relOff, this.littleEndian);
  }

  readEntries(ifdRelOff: number): IfdEntry[] {
    const count = this.u16(ifdRelOff);
    if (count === null || count > 512) return [];
    const entries: IfdEntry[] = [];
    for (let i = 0; i < count; i++) {
      const entryOff = ifdRelOff + 2 + i * 12;
      if (!this.has(entryOff, 12)) break;
      const tag = this.view.getUint16(entryOff, this.littleEndian);
      const type = this.view.getUint16(entryOff + 2, this.littleEndian);
      const valCount = this.view.getUint32(entryOff + 4, this.littleEndian);
      entries.push({ tag, type, count: valCount, valueFieldOff: entryOff + 8 });
    }
    return entries;
  }

  private valueOffset(entry: IfdEntry): number | null {
    const unit = TIFF_TYPE_SIZE[entry.type];
    if (!unit || entry.count === 0) return null;
    const byteLen = unit * entry.count;
    if (!Number.isFinite(byteLen) || byteLen > this.length) return null;
    if (byteLen <= 4) {
      return this.has(entry.valueFieldOff, byteLen) ? entry.valueFieldOff : null;
    }
    const ptr = this.u32(entry.valueFieldOff);
    if (ptr === null || !this.has(ptr, byteLen)) return null;
    return ptr;
  }

  readUint(entry: IfdEntry): number | null {
    if (entry.count < 1) return null;
    const off = this.valueOffset(entry);
    if (off === null) return null;
    if (entry.type === 3) return this.u16(off);
    if (entry.type === 4) return this.u32(off);
    return null;
  }

  readAscii(entry: IfdEntry): string | null {
    if (entry.type !== 2 && entry.type !== 7) return null;
    const off = this.valueOffset(entry);
    if (off === null) return null;
    let end = off;
    const limit = off + entry.count;
    while (end < limit && this.bytes[this.start + end] !== 0) end++;
    let out = '';
    for (let i = off; i < end; i++) {
      out += String.fromCharCode(this.bytes[this.start + i]!);
    }
    return out.trim();
  }

  readRationals(entry: IfdEntry, expectedCount: number): number[] | null {
    if ((entry.type !== 5 && entry.type !== 10) || entry.count < expectedCount) return null;
    const off = this.valueOffset(entry);
    if (off === null) return null;
    const signed = entry.type === 10;
    const vals: number[] = [];
    for (let i = 0; i < expectedCount; i++) {
      const pairOff = off + i * 8;
      const num = signed ? this.i32(pairOff) : this.u32(pairOff);
      const den = signed ? this.i32(pairOff + 4) : this.u32(pairOff + 4);
      if (num === null || den === null || den === 0) return null;
      const v = num / den;
      if (!Number.isFinite(v)) return null;
      vals.push(v);
    }
    return vals;
  }
}

/** 解析 EXIF 時區字串（如 "+08:00"、"-05:00"、"Z"）；無效或空白回傳 null */
export function parseExifOffsetMinutes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim().toUpperCase();
  if (s === 'Z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(s);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (hh > 14 || mm >= 60) return null;
  return sign * (hh * 60 + mm);
}

/**
 * 解析 EXIF DateTimeOriginal（"YYYY:MM:DD HH:MM:SS"）搭配 OffsetTimeOriginal 換算 epoch ms。
 * 若無 OffsetTimeOriginal 或無效，使用 DEFAULT_EXIF_OFFSET_MINUTES（+08:00）。
 */
export function parseExifDateTime(
  dateTimeRaw: string | null | undefined,
  offsetRaw?: string | null,
): number | null {
  if (!dateTimeRaw) return null;
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(dateTimeRaw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const utc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  const offsetMin = parseExifOffsetMinutes(offsetRaw) ?? DEFAULT_EXIF_OFFSET_MINUTES;
  return utc - offsetMin * 60_000;
}

function dmsToDecimal(dms: number[], ref: string | null): number | null {
  if (dms.length < 3 || !ref) return null;
  const [deg, min, sec] = dms as [number, number, number];
  if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  if (deg < 0 || min < 0 || sec < 0) return null;
  const r = ref.trim().toUpperCase();
  if (r !== 'N' && r !== 'S' && r !== 'E' && r !== 'W') return null;
  const sign = r === 'S' || r === 'W' ? -1 : 1;
  return sign * (deg + min / 60 + sec / 3600);
}

function findExifTiffSlice(bytes: Uint8Array): { start: number; length: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let pos = 2;
  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) break;
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++]!;
    if (marker === 0xd9 || marker === 0xda || marker === 0x00) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > bytes.length) break;
    const segLen = (bytes[pos]! << 8) | bytes[pos + 1]!;
    if (segLen < 2 || pos + segLen > bytes.length) break;

    if (
      marker === 0xe1 &&
      segLen >= 8 &&
      bytes[pos + 2] === 0x45 && // E
      bytes[pos + 3] === 0x78 && // x
      bytes[pos + 4] === 0x69 && // i
      bytes[pos + 5] === 0x66 && // f
      bytes[pos + 6] === 0x00 &&
      bytes[pos + 7] === 0x00
    ) {
      return { start: pos + 8, length: segLen - 8 };
    }
    pos += segLen;
  }
  return null;
}

/** 從 JPEG 原始位元組讀取 EXIF（GPS、DateTimeOriginal + OffsetTimeOriginal、Orientation） */
export function parseExifFromJpeg(input: Uint8Array | ArrayBuffer): ExifData {
  const empty: ExifData = { gps: null, takenAt: null, orientation: 1 };
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const slice = findExifTiffSlice(bytes);
  if (!slice || slice.length < 8) return empty;

  const b0 = bytes[slice.start];
  const b1 = bytes[slice.start + 1];
  let littleEndian: boolean;
  if (b0 === 0x49 && b1 === 0x49) littleEndian = true;
  else if (b0 === 0x4d && b1 === 0x4d) littleEndian = false;
  else return empty;

  const reader = new TiffReader(bytes, slice.start, slice.length, littleEndian);
  if (reader.u16(2) !== 0x002a) return empty;
  const ifd0Off = reader.u32(4);
  if (ifd0Off === null) return empty;

  let orientation = 1;
  let exifIfdOff: number | null = null;
  let gpsIfdOff: number | null = null;

  for (const entry of reader.readEntries(ifd0Off)) {
    if (entry.tag === TAG_ORIENTATION) {
      const val = reader.readUint(entry);
      if (val !== null && val >= 1 && val <= 8) orientation = val;
    } else if (entry.tag === TAG_EXIF_IFD) {
      exifIfdOff = reader.readUint(entry);
    } else if (entry.tag === TAG_GPS_IFD) {
      gpsIfdOff = reader.readUint(entry);
    }
  }

  let takenAt: number | null = null;
  if (exifIfdOff !== null) {
    let dtRaw: string | null = null;
    let offRaw: string | null = null;
    for (const entry of reader.readEntries(exifIfdOff)) {
      if (entry.tag === TAG_DATE_TIME_ORIGINAL) dtRaw = reader.readAscii(entry);
      else if (entry.tag === TAG_OFFSET_TIME_ORIGINAL) offRaw = reader.readAscii(entry);
    }
    takenAt = parseExifDateTime(dtRaw, offRaw);
  }

  let gps: { lat: number; lng: number } | null = null;
  if (gpsIfdOff !== null) {
    let latRef: string | null = null;
    let lngRef: string | null = null;
    let latDms: number[] | null = null;
    let lngDms: number[] | null = null;
    for (const entry of reader.readEntries(gpsIfdOff)) {
      if (entry.tag === GPS_LAT_REF) latRef = reader.readAscii(entry);
      else if (entry.tag === GPS_LAT) latDms = reader.readRationals(entry, 3);
      else if (entry.tag === GPS_LNG_REF) lngRef = reader.readAscii(entry);
      else if (entry.tag === GPS_LNG) lngDms = reader.readRationals(entry, 3);
    }
    if (latDms && lngDms) {
      const lat = dmsToDecimal(latDms, latRef);
      const lng = dmsToDecimal(lngDms, lngRef);
      if (
        lat !== null &&
        lng !== null &&
        (latRef?.toUpperCase() === 'N' || latRef?.toUpperCase() === 'S') &&
        (lngRef?.toUpperCase() === 'E' || lngRef?.toUpperCase() === 'W') &&
        lat >= -90 &&
        lat <= 90 &&
        lng >= -180 &&
        lng <= 180
      ) {
        gps = { lat, lng };
      }
    }
  }

  return { gps, takenAt, orientation };
}
