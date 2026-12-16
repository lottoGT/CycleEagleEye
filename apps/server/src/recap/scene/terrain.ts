/**
 * 地形格點：AWS Terrain Tiles（Terrarium 編碼）→ 等距經緯度高程格點。
 * - 圖磚由 server 下載並存在 DATA_DIR/recap/terrain/{z}/{x}/{y}.png（地形不會變，永久快取）。
 * - PNG 解碼用 node:zlib 自己解 IDAT，不新增套件。
 * - 授權與標示見 TERRAIN_ATTRIBUTION（依 tilezen/joerd 的 attribution.md）。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { RECAP_TERRAIN_MAX_CELLS, type RecapTerrainGrid } from '@cgel/shared';
import { USER_AGENT, type FetchLike } from '../../mapdata/http.js';

export const TERRAIN_TILE_URL = (z: number, x: number, y: number) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

/** 台灣一帶的資料來源是 SRTM 與 GMTED2010（USGS），海面是 ETOPO1（NOAA）；圖磚由 AWS Open Data 提供（原 Mapzen） */
export const TERRAIN_ATTRIBUTION =
  '地形資料：AWS Terrain Tiles（Tilezen／Mapzen）；SRTM 與 GMTED2010 courtesy of the U.S. Geological Survey；ETOPO1 U.S. National Oceanic and Atmospheric Administration';

export const TILE_SIZE = 256;
const MAX_ZOOM = 14;
const MAX_TILES = 64;
const DOWNLOAD_CONCURRENCY = 4;
const TILE_TIMEOUT_MS = 20_000;

// ───────────────────────── PNG 解碼 ─────────────────────────

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface DecodedPng {
  width: number;
  height: number;
  channels: 3 | 4;
  /** width × height × channels */
  pixels: Uint8Array;
}

/** 解 8 位元、非交錯的 RGB（2）或 RGBA（6）PNG；其他格式丟錯 */
export function decodePng(buf: Uint8Array): DecodedPng {
  const data = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (data.length < 33 || !data.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('不是 PNG 檔');
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  let pos = 8;
  while (pos + 8 <= data.length) {
    const len = data.readUInt32BE(pos);
    const type = data.toString('latin1', pos + 4, pos + 8);
    const body = data.subarray(pos + 8, pos + 8 + len);
    if (body.length < len) throw new Error('PNG 區塊不完整');
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8]!;
      colorType = body[9]!;
      interlace = body[12]!;
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (width <= 0 || height <= 0 || width > 4096 || height > 4096) throw new Error('PNG 尺寸不合理');
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
    throw new Error(`不支援的 PNG 格式（bitDepth ${bitDepth}、colorType ${colorType}、interlace ${interlace}）`);
  }
  const channels = colorType === 2 ? 3 : 4;
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('PNG 資料不足');
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i]!;
      const a = i >= channels ? pixels[dst + i - channels]! : 0;
      const b = y > 0 ? pixels[dst - stride + i]! : 0;
      const c = y > 0 && i >= channels ? pixels[dst - stride + i - channels]! : 0;
      let v: number;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error(`未知的 PNG 濾鏡 ${filter}`);
      }
      pixels[dst + i] = v & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** Terrarium：高度（公尺）= R × 256 + G + B / 256 − 32768 */
export function terrariumHeights(png: DecodedPng): Float32Array {
  const out = new Float32Array(png.width * png.height);
  for (let i = 0; i < out.length; i++) {
    const o = i * png.channels;
    out[i] = png.pixels[o]! * 256 + png.pixels[o + 1]! + png.pixels[o + 2]! / 256 - 32768;
  }
  return out;
}

// ───────────────────────── 座標與格點 ─────────────────────────

export interface TerrainBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

const M_PER_DEG_LAT = 111_320;
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

/** 路線外框往四周擴 marginM 公尺 */
export function expandBounds(b: TerrainBounds, marginM: number): TerrainBounds {
  const midLat = (b.south + b.north) / 2;
  const dLat = marginM / M_PER_DEG_LAT;
  const dLng = marginM / (M_PER_DEG_LAT * Math.cos((midLat * Math.PI) / 180));
  return {
    west: Math.max(-180, b.west - dLng),
    east: Math.min(180, b.east + dLng),
    south: Math.max(-85, b.south - dLat),
    north: Math.min(85, b.north + dLat),
  };
}

/** 全球像素座標（zoom z、每圖磚 256 px，web mercator） */
export function lngLatToPixel(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = TILE_SIZE * 2 ** z;
  const sin = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n };
}

/** zoom z 在緯度 lat 的地面解析度（公尺／像素） */
export const metersPerPixel = (lat: number, z: number) =>
  (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (TILE_SIZE * 2 ** z);

export interface GridPlan {
  cols: number;
  rows: number;
  zoom: number;
  cellM: number;
}

/** 依範圍決定格數與 zoom：格數 ≤ maxCells；zoom 讓圖磚解析度約等於格距，且圖磚數 ≤ MAX_TILES */
export function planGrid(b: TerrainBounds, maxCells = RECAP_TERRAIN_MAX_CELLS): GridPlan {
  const midLat = (b.south + b.north) / 2;
  const widthM = Math.max(1, (b.east - b.west) * M_PER_DEG_LAT * Math.cos((midLat * Math.PI) / 180));
  const heightM = Math.max(1, (b.north - b.south) * M_PER_DEG_LAT);
  let cellM = Math.max(Math.sqrt((widthM * heightM) / maxCells), metersPerPixel(midLat, MAX_ZOOM));
  let cols = 2;
  let rows = 2;
  for (let guard = 0; guard < 200; guard++) {
    cols = Math.max(2, Math.ceil(widthM / cellM) + 1);
    rows = Math.max(2, Math.ceil(heightM / cellM) + 1);
    if (cols * rows <= maxCells) break;
    cellM *= 1.02;
  }
  let zoom = Math.min(MAX_ZOOM, Math.max(0, Math.round(Math.log2(metersPerPixel(midLat, 0) / cellM))));
  while (zoom > 0 && tileRange(b, zoom).count > MAX_TILES) zoom--;
  return { cols, rows, zoom, cellM };
}

export function tileRange(b: TerrainBounds, z: number) {
  const nw = lngLatToPixel(b.west, b.north, z);
  const se = lngLatToPixel(b.east, b.south, z);
  const max = 2 ** z - 1;
  const x0 = Math.max(0, Math.floor((nw.x - 1) / TILE_SIZE));
  const x1 = Math.min(max, Math.floor((se.x + 1) / TILE_SIZE));
  const y0 = Math.max(0, Math.floor((nw.y - 1) / TILE_SIZE));
  const y1 = Math.min(max, Math.floor((se.y + 1) / TILE_SIZE));
  return { x0, x1, y0, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1) };
}

export type TileLoader = (z: number, x: number, y: number) => Promise<Float32Array>;

/** 取樣所有格點（雙線性）。heights 由西北角開始、逐列往南，取到 0.1 公尺 */
export async function buildTerrainGrid(b: TerrainBounds, loadTile: TileLoader, plan = planGrid(b)): Promise<RecapTerrainGrid> {
  const { cols, rows, zoom } = plan;
  const range = tileRange(b, zoom);
  const tiles = new Map<string, Float32Array>();
  const jobs: { x: number; y: number }[] = [];
  for (let y = range.y0; y <= range.y1; y++) for (let x = range.x0; x <= range.x1; x++) jobs.push({ x, y });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, jobs.length) }, async () => {
      while (next < jobs.length) {
        const j = jobs[next++]!;
        tiles.set(`${j.x}/${j.y}`, await loadTile(zoom, j.x, j.y));
      }
    }),
  );
  const maxPx = TILE_SIZE * 2 ** zoom - 1;
  const at = (px: number, py: number): number => {
    const cx = Math.min(maxPx, Math.max(0, px));
    const cy = Math.min(maxPx, Math.max(0, py));
    const tile = tiles.get(`${Math.floor(cx / TILE_SIZE)}/${Math.floor(cy / TILE_SIZE)}`);
    if (!tile) throw new Error('缺少圖磚');
    return tile[(cy % TILE_SIZE) * TILE_SIZE + (cx % TILE_SIZE)]!;
  };
  const heights: number[] = new Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const lat = b.north + ((b.south - b.north) * r) / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const lng = b.west + ((b.east - b.west) * c) / (cols - 1);
      const p = lngLatToPixel(lng, lat, zoom);
      // 像素中心在 +0.5
      const fx = p.x - 0.5;
      const fy = p.y - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const v =
        at(x0, y0) * (1 - tx) * (1 - ty) + at(x0 + 1, y0) * tx * (1 - ty) + at(x0, y0 + 1) * (1 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty;
      heights[r * cols + c] = Math.round(v * 10) / 10;
    }
  }
  return { west: b.west, south: b.south, east: b.east, north: b.north, cols, rows, heights };
}

// ───────────────────────── 下載與快取 ─────────────────────────

export class TerrainTileSource {
  stats = { downloaded: 0, fromDisk: 0 };
  private memo = new Map<string, Promise<Float32Array>>();

  constructor(
    private readonly dir: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  private file(z: number, x: number, y: number) {
    return path.join(this.dir, String(z), String(x), `${y}.png`);
  }

  readonly load: TileLoader = (z, x, y) => {
    const key = `${z}/${x}/${y}`;
    let p = this.memo.get(key);
    if (!p) {
      p = this.read(z, x, y).finally(() => this.memo.delete(key));
      this.memo.set(key, p);
    }
    return p;
  };

  private async read(z: number, x: number, y: number): Promise<Float32Array> {
    const file = this.file(z, x, y);
    if (fs.existsSync(file)) {
      try {
        const heights = terrariumHeights(decodePng(fs.readFileSync(file)));
        this.stats.fromDisk++;
        return heights;
      } catch {
        fs.rmSync(file, { force: true }); // 壞掉的快取檔重抓
      }
    }
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.fetchImpl(TERRAIN_TILE_URL(z, x, y), {
          headers: { 'user-agent': USER_AGENT },
          signal: AbortSignal.timeout(TILE_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`圖磚 ${z}/${x}/${y} HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const heights = terrariumHeights(decodePng(bytes)); // 先驗證能解，才存檔
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, bytes);
        fs.renameSync(tmp, file);
        this.stats.downloaded++;
        return heights;
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(`地形圖磚取得失敗：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
  }
}
