import { deflateSync } from 'node:zlib';

/**
 * 選單列圖示：用程式畫一個車輪（外圈＋輪轂＋輻條），輸出黑色＋透明的 PNG。
 * macOS 設為 template image，系統會依淺色／深色選單列自動反白。不用另外放二進位圖檔。
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** RGBA 像素（每像素 4 bytes）編成 PNG */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) throw new Error('像素資料長度不符');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 畫車輪：回傳 RGBA 像素（黑色、以 alpha 表示覆蓋率，邊緣用 4×4 超取樣做反鋸齒） */
export function drawWheel(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  const c = size / 2;
  const outer = size * 0.47;
  const rimWidth = Math.max(1.2, size * 0.11);
  const hub = size * 0.12;
  const spokeHalf = Math.max(0.5, size * 0.035);
  const spokes = 6;
  const inside = (x: number, y: number): boolean => {
    const dx = x - c;
    const dy = y - c;
    const r = Math.hypot(dx, dy);
    if (r <= outer && r >= outer - rimWidth) return true;
    if (r <= hub) return true;
    if (r > outer - rimWidth) return false;
    for (let i = 0; i < spokes; i++) {
      const a = (Math.PI * i) / spokes;
      const dist = Math.abs(dx * Math.sin(a) - dy * Math.cos(a));
      if (dist <= spokeHalf) return true;
    }
    return false;
  };
  const ss = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hits = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          if (inside(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss)) hits++;
        }
      }
      px[(y * size + x) * 4 + 3] = Math.round((hits / (ss * ss)) * 255);
    }
  }
  return px;
}

export function trayIconPng(size: number): Buffer {
  return encodePng(size, size, drawWheel(size));
}
