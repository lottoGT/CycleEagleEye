/**
 * 最小的 JPEG 檢查：確認檔頭、解析 SOF 取得寬高，並把可能含位置與個資的區段（APP1 = EXIF/XMP、APP13 = IPTC、COM）拿掉。
 * 瀏覽器端縮圖時 canvas 已經去掉 EXIF，這裡是第二道防線：直接用 curl 或別的工具上傳的檔案也不會把原始座標存下來。
 */

/** 伺服器接受的單邊像素上限（只讀標頭、不解碼，所以只是防呆） */
export const JPEG_MAX_EDGE_PX = 8192;

export interface ParsedJpeg {
  width: number;
  height: number;
  /** 去掉 APP1／APP13／COM 之後的位元組 */
  bytes: Uint8Array;
}

const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

/** 不是合法的 JPEG（檔頭不對、缺 SOF 或 SOS、長度超出檔案、尺寸為 0 或過大）回 null */
export function parseJpeg(input: Uint8Array): ParsedJpeg | null {
  const n = input.length;
  if (n < 4 || input[0] !== 0xff || input[1] !== 0xd8 || input[2] !== 0xff) return null;
  const kept: Uint8Array[] = [input.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let i = 2;
  for (;;) {
    if (i + 1 >= n) return null;
    if (input[i] !== 0xff) return null;
    // 允許標記前的填充 0xFF
    while (i < n && input[i] === 0xff) i++;
    if (i >= n) return null;
    const marker = input[i]!;
    const segStart = i - 1;
    i++;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      kept.push(input.subarray(segStart, i));
      continue;
    }
    if (marker === 0xd9) return null; // 還沒看到影像資料就結束
    if (i + 2 > n) return null;
    const len = (input[i]! << 8) | input[i + 1]!;
    if (len < 2 || i + len > n) return null;
    const segEnd = i + len;
    if (isSof(marker)) {
      if (len < 8) return null;
      height = (input[i + 3]! << 8) | input[i + 4]!;
      width = (input[i + 5]! << 8) | input[i + 6]!;
    }
    if (marker === 0xda) {
      // SOS：之後是影像資料，原樣保留到檔尾
      if (width <= 0 || height <= 0 || width > JPEG_MAX_EDGE_PX || height > JPEG_MAX_EDGE_PX) return null;
      kept.push(input.subarray(segStart));
      break;
    }
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) kept.push(input.subarray(segStart, segEnd));
    i = segEnd;
  }
  const total = kept.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const part of kept) {
    out.set(part, o);
    o += part.length;
  }
  return { width, height, bytes: out };
}
