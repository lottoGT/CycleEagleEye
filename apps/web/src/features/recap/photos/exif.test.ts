import { describe, expect, it } from 'vitest';
import { DEFAULT_EXIF_OFFSET_MINUTES, parseExifDateTime, parseExifFromJpeg, parseExifOffsetMinutes } from './exif.js';

interface BuildJpegOptions {
  littleEndian?: boolean;
  orientation?: number;
  dateTimeOriginal?: string;
  offsetTimeOriginal?: string;
  gps?: { lat: number; latRef: 'N' | 'S'; lng: number; lngRef: 'E' | 'W' };
}

function toDmsRationals(degDecimal: number): [number, number][] {
  const abs = Math.abs(degDecimal);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const secScaled = Math.round((minFloat - min) * 60 * 1000);
  return [
    [deg, 1],
    [min, 1],
    [secScaled, 1000],
  ];
}

/** 自行組裝測試用最小 JPEG（含可選的 EXIF APP1、SOF0 與 EOI） */
export function buildTestJpeg(opts: BuildJpegOptions = {}): Uint8Array {
  const chunks: number[] = [0xff, 0xd8]; // SOI

  if (
    opts.orientation !== undefined ||
    opts.dateTimeOriginal !== undefined ||
    opts.offsetTimeOriginal !== undefined ||
    opts.gps !== undefined
  ) {
    const le = opts.littleEndian ?? true;
    const tiff: number[] = [];
    const writeU16 = (v: number, at?: number) => {
      const b = le ? [v & 0xff, (v >> 8) & 0xff] : [(v >> 8) & 0xff, v & 0xff];
      if (at === undefined) tiff.push(...b);
      else {
        tiff[at] = b[0]!;
        tiff[at + 1] = b[1]!;
      }
    };
    const writeU32 = (v: number, at?: number) => {
      const b = le
        ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]
        : [(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
      if (at === undefined) tiff.push(...b);
      else {
        tiff[at] = b[0]!;
        tiff[at + 1] = b[1]!;
        tiff[at + 2] = b[2]!;
        tiff[at + 3] = b[3]!;
      }
    };
    const pushAscii = (str: string) => {
      const bytes: number[] = [];
      for (let i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i));
      bytes.push(0);
      return bytes;
    };

    // TIFF Header
    if (le) tiff.push(0x49, 0x49);
    else tiff.push(0x4d, 0x4d);
    writeU16(0x002a);
    writeU32(8); // IFD0 offset

    type Entry = { tag: number; type: number; count: number; inline?: number[]; extra?: number[]; patchTarget?: string };
    const ifd0: Entry[] = [];
    if (opts.orientation !== undefined) {
      ifd0.push({ tag: 0x0112, type: 3, count: 1, inline: le ? [opts.orientation & 0xff, 0, 0, 0] : [0, opts.orientation & 0xff, 0, 0] });
    }
    const hasExifSub = opts.dateTimeOriginal !== undefined || opts.offsetTimeOriginal !== undefined;
    if (hasExifSub) ifd0.push({ tag: 0x8769, type: 4, count: 1, patchTarget: 'exif' });
    if (opts.gps) ifd0.push({ tag: 0x8825, type: 4, count: 1, patchTarget: 'gps' });

    const writeIfd = (entries: Entry[]) => {
      const start = tiff.length;
      writeU16(entries.length);
      const patchSpots = new Map<string, number>();
      const extraPatches: { spot: number; data: number[] }[] = [];
      for (const e of entries) {
        writeU16(e.tag);
        writeU16(e.type);
        writeU32(e.count);
        const fieldPos = tiff.length;
        if (e.patchTarget) {
          patchSpots.set(e.patchTarget, fieldPos);
          writeU32(0);
        } else if (e.inline) {
          tiff.push(...e.inline);
        } else if (e.extra) {
          if (e.extra.length <= 4) {
            const padded = [...e.extra, 0, 0, 0, 0].slice(0, 4);
            tiff.push(...padded);
          } else {
            extraPatches.push({ spot: fieldPos, data: e.extra });
            writeU32(0);
          }
        }
      }
      writeU32(0); // next IFD
      for (const ep of extraPatches) {
        writeU32(tiff.length, ep.spot);
        tiff.push(...ep.data);
      }
      return { start, patchSpots };
    };

    const ifd0Written = writeIfd(ifd0);

    if (hasExifSub) {
      const exifEntries: Entry[] = [];
      if (opts.dateTimeOriginal !== undefined) {
        const bytes = pushAscii(opts.dateTimeOriginal);
        exifEntries.push({ tag: 0x9003, type: 2, count: bytes.length, extra: bytes });
      }
      if (opts.offsetTimeOriginal !== undefined) {
        const bytes = pushAscii(opts.offsetTimeOriginal);
        exifEntries.push({ tag: 0x9011, type: 2, count: bytes.length, extra: bytes });
      }
      const sub = writeIfd(exifEntries);
      writeU32(sub.start, ifd0Written.patchSpots.get('exif')!);
    }

    if (opts.gps) {
      const encodeDms = (dms: [number, number][]) => {
        const out: number[] = [];
        for (const [num, den] of dms) {
          const nb = le
            ? [num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, (num >> 24) & 0xff]
            : [(num >> 24) & 0xff, (num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff];
          const db = le
            ? [den & 0xff, (den >> 8) & 0xff, (den >> 16) & 0xff, (den >> 24) & 0xff]
            : [(den >> 24) & 0xff, (den >> 16) & 0xff, (den >> 8) & 0xff, den & 0xff];
          out.push(...nb, ...db);
        }
        return out;
      };
      const latRefBytes = pushAscii(opts.gps.latRef);
      const lngRefBytes = pushAscii(opts.gps.lngRef);
      const gpsEntries: Entry[] = [
        { tag: 0x0001, type: 2, count: latRefBytes.length, extra: latRefBytes },
        { tag: 0x0002, type: 5, count: 3, extra: encodeDms(toDmsRationals(opts.gps.lat)) },
        { tag: 0x0003, type: 2, count: lngRefBytes.length, extra: lngRefBytes },
        { tag: 0x0004, type: 5, count: 3, extra: encodeDms(toDmsRationals(opts.gps.lng)) },
      ];
      const gpsIfd = writeIfd(gpsEntries);
      writeU32(gpsIfd.start, ifd0Written.patchSpots.get('gps')!);
    }

    const app1Payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
    const segLen = app1Payload.length + 2;
    chunks.push(0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff, ...app1Payload);
  }

  // 最小 SOF0（16x12）與 EOI
  chunks.push(0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x0c, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00);
  chunks.push(0xff, 0xd9);
  return new Uint8Array(chunks);
}

describe('parseExifFromJpeg', () => {
  it('從含 GPS、拍攝時間與 Orientation 6 的自製 JPEG 讀出正確數值（大端序與小端序）', () => {
    for (const littleEndian of [true, false]) {
      const jpeg = buildTestJpeg({
        littleEndian,
        orientation: 6,
        dateTimeOriginal: '2026:11:25 08:30:15',
        offsetTimeOriginal: '+08:00',
        gps: { lat: 25.033964, latRef: 'N', lng: 121.564468, lngRef: 'E' },
      });
      const exif = parseExifFromJpeg(jpeg);
      expect(exif.orientation).toBe(6);
      expect(exif.takenAt).toBe(Date.UTC(2026, 10, 25, 0, 30, 15));
      expect(exif.gps).not.toBeNull();
      expect(exif.gps!.lat).toBeCloseTo(25.033964, 4);
      expect(exif.gps!.lng).toBeCloseTo(121.564468, 4);
    }
  });

  it('支援南緯與西經負號，以及無 OffsetTimeOriginal 時預設為台灣時間 +08:00', () => {
    expect(DEFAULT_EXIF_OFFSET_MINUTES).toBe(480);
    const jpeg = buildTestJpeg({
      orientation: 3,
      dateTimeOriginal: '2026:11:25 14:00:00',
      gps: { lat: 33.8688, latRef: 'S', lng: 122.4194, lngRef: 'W' },
    });
    const exif = parseExifFromJpeg(jpeg);
    expect(exif.orientation).toBe(3);
    expect(exif.takenAt).toBe(Date.UTC(2026, 10, 25, 6, 0, 0));
    expect(exif.gps!.lat).toBeCloseTo(-33.8688, 4);
    expect(exif.gps!.lng).toBeCloseTo(-122.4194, 4);
  });

  it('有 OffsetTimeOriginal 時依該時區換算成 epoch ms', () => {
    const jpeg = buildTestJpeg({
      dateTimeOriginal: '2026:11:25 09:00:00',
      offsetTimeOriginal: '+09:00',
    });
    const exif = parseExifFromJpeg(jpeg);
    expect(exif.takenAt).toBe(Date.UTC(2026, 10, 25, 0, 0, 0));
  });

  it('完全沒有 EXIF 的 JPEG 回傳 null 與預設方向 1', () => {
    const plainJpeg = buildTestJpeg();
    expect(parseExifFromJpeg(plainJpeg)).toEqual({
      gps: null,
      takenAt: null,
      orientation: 1,
    });
  });

  it('HEIC、PNG 或截斷損毀的檔案不拋錯，回傳空值', () => {
    const heic = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    expect(parseExifFromJpeg(heic)).toEqual({ gps: null, takenAt: null, orientation: 1 });

    const valid = buildTestJpeg({ orientation: 6, dateTimeOriginal: '2026:11:25 08:30:15' });
    const truncated = valid.slice(0, 24);
    expect(() => parseExifFromJpeg(truncated)).not.toThrow();
    expect(parseExifFromJpeg(truncated)).toEqual({ gps: null, takenAt: null, orientation: 1 });
  });
});

describe('EXIF 時間與時區輔助函式', () => {
  it('正確解析各種時區格式並拒絕無效日期', () => {
    expect(parseExifOffsetMinutes('+08:00')).toBe(480);
    expect(parseExifOffsetMinutes('-05:30')).toBe(-330);
    expect(parseExifOffsetMinutes('Z')).toBe(0);
    expect(parseExifOffsetMinutes('invalid')).toBeNull();
    expect(parseExifDateTime('2026:02:31 12:00:00')).toBeNull();
    expect(parseExifDateTime('0000:00:00 00:00:00')).toBeNull();
  });
});
