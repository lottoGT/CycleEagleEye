/**
 * 產生卡通風雛形（T-20261125-08）場景 fixture：
 * 1. 向本機 BRouter（127.0.0.1:17777，profile=fastbike）規劃陽明山爬坡路線（約 13 km、爬升約 800 m）。
 * 2. 挑出其中約 2 km 彎道最豐富的爬坡段，重採樣並轉成局部公尺座標（+X 東、+Y 上、-Z 北）。
 * 3. 從 AWS Terrain Tiles（Terrarium PNG）下載周邊高程圖磚，純 Node 解碼 PNG 並取樣成高程格點。
 * 4. 寫出 apps/video/src/toon/fixtures/yangmingshan.json（目標 < 1 MB）。
 *
 * 地形來源與授權：
 * AWS Open Data Registry Terrain Tiles (https://registry.opendata.aws/terrain-tiles/)
 * 由 Mapzen / Nextzen 整理；台灣陸域資料來源為 NASA SRTM（Public Domain）。
 *
 * 用法（repo 根目錄）：npx tsx apps/video/scripts/build-toon-fixture.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import type { ToonFixture, ToonRoutePoint, ToonTerrainGrid } from '../src/toon/types.js';

const BROUTER_URL =
  'http://127.0.0.1:17777/brouter?lonlats=121.5345,25.1180|121.5560,25.1500|121.5735,25.1665&profile=fastbike&alternativeidx=0&format=gpx';
const TERRARIUM_BASE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const TERRAIN_ZOOM = 13;
const DISTANT_TERRAIN_ZOOM = 10;
const DISTANT_TERRAIN_RADIUS_M = 18_000;
const DISTANT_GRID_COLS = 129;
const DISTANT_GRID_ROWS = 129;
const SEGMENT_TARGET_M = 2000;
const RESAMPLE_STEP_M = 12;
const TERRAIN_MARGIN_M = 700;
const GRID_COLS = 121;
const GRID_ROWS = 121;

const EARTH_R = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

interface RawPoint {
  lat: number;
  lng: number;
  ele: number;
  cumDistM: number;
  cumGainM: number;
}

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function parseGpx(xml: string): RawPoint[] {
  const re = /<trkpt\s+([^>]+)>([\s\S]*?)<\/trkpt>/g;
  const pts: RawPoint[] = [];
  let match: RegExpExecArray | null;
  let cumDistM = 0;
  let cumGainM = 0;
  let smoothEle: number | null = null;

  while ((match = re.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    const latM = /lat="([^"]+)"/.exec(attrs);
    const lonM = /lon="([^"]+)"/.exec(attrs);
    const eleM = /<ele>([^<]+)<\/ele>/.exec(body);
    if (!latM || !lonM) continue;
    const lat = Number(latM[1]);
    const lng = Number(lonM[1]);
    const ele = eleM ? Number(eleM[1]) : 0;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(ele)) continue;

    if (pts.length > 0) {
      const prev = pts[pts.length - 1]!;
      cumDistM += haversineM(prev.lat, prev.lng, lat, lng);
    }
    if (smoothEle === null) {
      smoothEle = ele;
    } else {
      const d = ele - smoothEle;
      if (d > 1.0) {
        cumGainM += d;
        smoothEle = ele;
      } else if (d < -1.0) {
        smoothEle = ele;
      }
    }
    pts.push({ lat, lng, ele, cumDistM, cumGainM });
  }
  return pts;
}

/** 挑出約 2 km 彎道最豐富且持續爬升的路段 */
function selectCurvyClimbSegment(pts: RawPoint[], targetLenM: number): { startIdx: number; endIdx: number } {
  const headings: number[] = new Array(pts.length).fill(0);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dx = (b.lng - a.lng) * Math.cos(toRad((a.lat + b.lat) / 2));
    const dy = b.lat - a.lat;
    headings[i] = Math.atan2(dy, dx);
  }
  headings[0] = headings[1] ?? 0;

  let bestScore = -1;
  let bestRange = { startIdx: 0, endIdx: pts.length - 1 };

  let endIdx = 0;
  for (let startIdx = 0; startIdx < pts.length; startIdx++) {
    const startDist = pts[startIdx]!.cumDistM;
    while (endIdx + 1 < pts.length && pts[endIdx]!.cumDistM - startDist < targetLenM) {
      endIdx++;
    }
    const segLen = pts[endIdx]!.cumDistM - startDist;
    if (segLen < targetLenM * 0.9) break;

    const gain = pts[endIdx]!.cumGainM - pts[startIdx]!.cumGainM;
    const netEle = pts[endIdx]!.ele - pts[startIdx]!.ele;
    if (netEle < 80) continue; // 確保是明顯上坡段

    let turnSum = 0;
    for (let k = startIdx + 2; k <= endIdx; k++) {
      let diff = headings[k]! - headings[k - 1]!;
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;
      const stepDist = pts[k]!.cumDistM - pts[k - 1]!.cumDistM;
      if (stepDist >= 3) {
        turnSum += Math.abs(diff);
      }
    }

    // 偏好彎道多（turnSum 高）且爬升穩健（gain 高）、避開太接近市區起點（cumDistM > 2500m）
    const mountainBonus = startDist > 2500 ? 1.25 : 0.7;
    const score = turnSum * gain * mountainBonus;
    if (score > bestScore) {
      bestScore = score;
      bestRange = { startIdx, endIdx };
    }
  }
  return bestRange;
}

// ───────────────────────── 純 Node PNG 解碼（供 Terrarium 256×256 PNG） ─────────────────────────

interface DecodedPng {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf: Uint8Array): DecodedPng {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) throw new Error('Invalid PNG signature');
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Uint8Array[] = [];

  while (offset + 8 <= buf.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(buf[offset + 4]!, buf[offset + 5]!, buf[offset + 6]!, buf[offset + 7]!);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + length;
    if (type === 'IHDR') {
      width = view.getUint32(chunkStart);
      height = view.getUint32(chunkStart + 4);
      bitDepth = buf[chunkStart + 8]!;
      colorType = buf[chunkStart + 9]!;
      const interlace = buf[chunkStart + 12]!;
      if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
        throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`);
      }
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(chunkStart, chunkEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = chunkEnd + 4; // skip CRC
  }

  const totalLen = idatChunks.reduce((s, c) => s + c.length, 0);
  const compressed = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of idatChunks) {
    compressed.set(c, pos);
    pos += c.length;
  }

  const raw = inflateSync(compressed);
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const out = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++]!;
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[inPos++]!;
      const a = x >= channels ? out[rowStart + x - channels]! : 0;
      const b = y > 0 ? out[rowStart - stride + x]! : 0;
      const c = x >= channels && y > 0 ? out[rowStart - stride + x - channels]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error(`Unsupported PNG filter: ${filter}`);
      out[rowStart + x] = recon;
    }
  }
  return { width, height, channels, data: out };
}

// ───────────────────────── Web Mercator / Terrarium 圖磚採樣 ─────────────────────────

function latLngToTileFloat(lat: number, lng: number, z: number): { fx: number; fy: number } {
  const n = 2 ** z;
  const fx = ((lng + 180) / 360) * n;
  const latRad = toRad(lat);
  const fy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { fx, fy };
}

function terrariumElevation(png: DecodedPng, px: number, py: number): number {
  const x = Math.max(0, Math.min(png.width - 1, px));
  const y = Math.max(0, Math.min(png.height - 1, py));
  const idx = (y * png.width + x) * png.channels;
  const r = png.data[idx]!;
  const g = png.data[idx + 1]!;
  const b = png.data[idx + 2]!;
  return r * 256 + g + b / 256 - 32768;
}

class TerrariumSampler {
  private readonly tiles = new Map<string, DecodedPng>();
  readonly fetchedKeys: string[] = [];

  async preloadBounds(minLat: number, maxLat: number, minLng: number, maxLng: number, z: number): Promise<void> {
    const nw = latLngToTileFloat(maxLat, minLng, z);
    const se = latLngToTileFloat(minLat, maxLng, z);
    const xMin = Math.floor(nw.fx);
    const xMax = Math.floor(se.fx);
    const yMin = Math.floor(nw.fy);
    const yMax = Math.floor(se.fy);

    for (let tx = xMin; tx <= xMax; tx++) {
      for (let ty = yMin; ty <= yMax; ty++) {
        const key = `${z}/${tx}/${ty}`;
        const url = `${TERRARIUM_BASE}/${key}.png`;
        console.log(`Downloading terrain tile ${url} ...`);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
        const arr = new Uint8Array(await res.arrayBuffer());
        this.tiles.set(key, decodePng(arr));
        this.fetchedKeys.push(key);
      }
    }
  }

  sampleBilinear(lat: number, lng: number, z: number): number {
    const { fx, fy } = latLngToTileFloat(lat, lng, z);
    const gx = fx * 256;
    const gy = fy * 256;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const tx = gx - x0;
    const ty = gy - y0;

    const getPx = (px: number, py: number): number => {
      const tileX = Math.floor(px / 256);
      const tileY = Math.floor(py / 256);
      const key = `${z}/${tileX}/${tileY}`;
      const png = this.tiles.get(key);
      if (!png) throw new Error(`Missing preloaded tile ${key}`);
      return terrariumElevation(png, px - tileX * 256, py - tileY * 256);
    };

    const h00 = getPx(x0, y0);
    const h10 = getPx(x0 + 1, y0);
    const h01 = getPx(x0, y0 + 1);
    const h11 = getPx(x0 + 1, y0 + 1);
    const h0 = h00 * (1 - tx) + h10 * tx;
    const h1 = h01 * (1 - tx) + h11 * tx;
    return h0 * (1 - ty) + h1 * ty;
  }
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function sampleGridHeight(grid: ToonTerrainGrid, x: number, z: number): number {
  const u = ((x - grid.minX) / (grid.maxX - grid.minX)) * (grid.cols - 1);
  const v = ((z - grid.minZ) / (grid.maxZ - grid.minZ)) * (grid.rows - 1);
  const c0 = Math.max(0, Math.min(grid.cols - 2, Math.floor(u)));
  const r0 = Math.max(0, Math.min(grid.rows - 2, Math.floor(v)));
  const fx = Math.max(0, Math.min(1, u - c0));
  const fz = Math.max(0, Math.min(1, v - r0));
  const h00 = grid.heights[r0 * grid.cols + c0]!;
  const h10 = grid.heights[r0 * grid.cols + c0 + 1]!;
  const h01 = grid.heights[(r0 + 1) * grid.cols + c0]!;
  const h11 = grid.heights[(r0 + 1) * grid.cols + c0 + 1]!;
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

async function main(): Promise<void> {
  console.log('Fetching Yangmingshan route from local BRouter...');
  const gpxRes = await fetch(BROUTER_URL);
  if (!gpxRes.ok) throw new Error(`BRouter returned HTTP ${gpxRes.status}`);
  const gpxXml = await gpxRes.text();
  const rawPts = parseGpx(gpxXml);
  if (rawPts.length < 20) throw new Error(`Too few GPX points: ${rawPts.length}`);

  const fullDist = rawPts[rawPts.length - 1]!.cumDistM;
  const fullGain = rawPts[rawPts.length - 1]!.cumGainM;
  console.log(`Full route: ${rawPts.length} pts, ${(fullDist / 1000).toFixed(2)} km, +${Math.round(fullGain)} m`);

  const { startIdx, endIdx } = selectCurvyClimbSegment(rawPts, SEGMENT_TARGET_M);
  const segRaw = rawPts.slice(startIdx, endIdx + 1);
  const segStartDist = segRaw[0]!.cumDistM;
  const segLen = segRaw[segRaw.length - 1]!.cumDistM - segStartDist;
  const segGain = segRaw[segRaw.length - 1]!.cumGainM - segRaw[0]!.cumGainM;
  console.log(
    `Selected curvy climb segment: idx ${startIdx}..${endIdx}, start=${(segStartDist / 1000).toFixed(2)} km, len=${Math.round(segLen)} m, gain=+${Math.round(segGain)} m, ele=${segRaw[0]!.ele.toFixed(1)}->${segRaw[segRaw.length - 1]!.ele.toFixed(1)} m`,
  );

  // 局部座標原點取路段的幾何中心，避免大浮點偏移
  let sumLat = 0;
  let sumLng = 0;
  let minEle = Infinity;
  for (const p of segRaw) {
    sumLat += p.lat;
    sumLng += p.lng;
    if (p.ele < minEle) minEle = p.ele;
  }
  const originLat = sumLat / segRaw.length;
  const originLng = sumLng / segRaw.length;
  const originEleM = Math.floor(minEle);
  const metersPerDegLat = (Math.PI / 180) * EARTH_R;
  const metersPerDegLng = metersPerDegLat * Math.cos(toRad(originLat));

  const toLocalXZ = (lat: number, lng: number) => ({
    x: (lng - originLng) * metersPerDegLng,
    z: -(lat - originLat) * metersPerDegLat,
  });
  const toLatLng = (x: number, z: number) => ({
    lat: originLat - z / metersPerDegLat,
    lng: originLng + x / metersPerDegLng,
  });

  // 均勻重採樣路線（每 RESAMPLE_STEP_M 公尺一點）
  const resampled: Array<{
    lat: number;
    lng: number;
    x: number;
    z: number;
    eleM: number;
    segmentDistM: number;
    totalDistM: number;
    totalGainM: number;
  }> = [];

  const totalSteps = Math.max(2, Math.round(segLen / RESAMPLE_STEP_M));
  let cursor = 0;
  for (let i = 0; i <= totalSteps; i++) {
    const targetSegDist = (i / totalSteps) * segLen;
    const targetCum = segStartDist + targetSegDist;
    while (cursor + 1 < segRaw.length - 1 && segRaw[cursor + 1]!.cumDistM < targetCum) {
      cursor++;
    }
    const a = segRaw[cursor]!;
    const b = segRaw[Math.min(cursor + 1, segRaw.length - 1)]!;
    const span = Math.max(1e-6, b.cumDistM - a.cumDistM);
    const t = Math.max(0, Math.min(1, (targetCum - a.cumDistM) / span));
    const lat = a.lat + (b.lat - a.lat) * t;
    const lng = a.lng + (b.lng - a.lng) * t;
    const eleM = a.ele + (b.ele - a.ele) * t;
    const totalGainM = a.cumGainM + (b.cumGainM - a.cumGainM) * t;
    const { x, z } = toLocalXZ(lat, lng);
    resampled.push({ lat, lng, x, z, eleM, segmentDistM: targetSegDist, totalDistM: targetCum, totalGainM });
  }

  // 計算包圍盒並加上四周山坡邊界
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of resampled) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  minX = Math.floor(minX - TERRAIN_MARGIN_M);
  maxX = Math.ceil(maxX + TERRAIN_MARGIN_M);
  minZ = Math.floor(minZ - TERRAIN_MARGIN_M);
  maxZ = Math.ceil(maxZ + TERRAIN_MARGIN_M);

  const nwCorner = toLatLng(minX, minZ);
  const seCorner = toLatLng(maxX, maxZ);

  const sampler = new TerrariumSampler();
  await sampler.preloadBounds(seCorner.lat, nwCorner.lat, nwCorner.lng, seCorner.lng, TERRAIN_ZOOM);

  const heights: number[] = new Array(GRID_COLS * GRID_ROWS);
  for (let r = 0; r < GRID_ROWS; r++) {
    const z = minZ + (r / (GRID_ROWS - 1)) * (maxZ - minZ);
    for (let c = 0; c < GRID_COLS; c++) {
      const x = minX + (c / (GRID_COLS - 1)) * (maxX - minX);
      const { lat, lng } = toLatLng(x, z);
      const h = sampler.sampleBilinear(lat, lng, TERRAIN_ZOOM) - originEleM;
      heights[r * GRID_COLS + c] = round1(h);
    }
  }

  const terrain: ToonTerrainGrid = {
    cols: GRID_COLS,
    rows: GRID_ROWS,
    minX,
    maxX,
    minZ,
    maxZ,
    heights,
  };

  // 遠景大範圍低解析山巒地形（路線周圍 ±18 km，zoom=10），讓遠方呈現真實層層山巒與空氣透視
  const distMinX = -DISTANT_TERRAIN_RADIUS_M;
  const distMaxX = DISTANT_TERRAIN_RADIUS_M;
  const distMinZ = -DISTANT_TERRAIN_RADIUS_M;
  const distMaxZ = DISTANT_TERRAIN_RADIUS_M;
  const distNW = toLatLng(distMinX, distMinZ);
  const distSE = toLatLng(distMaxX, distMaxZ);
  const distantSampler = new TerrariumSampler();
  await distantSampler.preloadBounds(distSE.lat, distNW.lat, distNW.lng, distSE.lng, DISTANT_TERRAIN_ZOOM);

  const distantHeights: number[] = new Array(DISTANT_GRID_COLS * DISTANT_GRID_ROWS);
  for (let r = 0; r < DISTANT_GRID_ROWS; r++) {
    const z = distMinZ + (r / (DISTANT_GRID_ROWS - 1)) * (distMaxZ - distMinZ);
    for (let c = 0; c < DISTANT_GRID_COLS; c++) {
      const x = distMinX + (c / (DISTANT_GRID_COLS - 1)) * (distMaxX - distMinX);
      const { lat, lng } = toLatLng(x, z);
      const h = distantSampler.sampleBilinear(lat, lng, DISTANT_TERRAIN_ZOOM) - originEleM;
      // 遠山取整數公尺壓縮 JSON 體積
      distantHeights[r * DISTANT_GRID_COLS + c] = Math.round(h);
    }
  }

  const distantTerrain: ToonTerrainGrid = {
    cols: DISTANT_GRID_COLS,
    rows: DISTANT_GRID_ROWS,
    minX: distMinX,
    maxX: distMaxX,
    minZ: distMinZ,
    maxZ: distMaxZ,
    heights: distantHeights,
  };

  // 將路線高程與地形格點平滑對齊（取地形網格高度並做微小 5 點平滑，讓公路平順貼地不穿模）
  const rawRoadY = resampled.map((p) => sampleGridHeight(terrain, p.x, p.z));
  const smoothRoadY = rawRoadY.map((_, i) => {
    let sum = 0;
    let wSum = 0;
    for (let k = -2; k <= 2; k++) {
      const idx = Math.max(0, Math.min(rawRoadY.length - 1, i + k));
      const w = 3 - Math.abs(k);
      sum += rawRoadY[idx]! * w;
      wSum += w;
    }
    return sum / wSum;
  });

  // 計算 GPX 與 Terrarium 高程的最大差距供紀錄
  let maxEleDiff = 0;
  for (let i = 0; i < resampled.length; i++) {
    const diff = Math.abs(resampled[i]!.eleM - (originEleM + rawRoadY[i]!));
    if (diff > maxEleDiff) maxEleDiff = diff;
  }
  console.log(`Max elevation diff between BRouter GPX and AWS Terrarium: ${maxEleDiff.toFixed(1)} m`);

  const route: ToonRoutePoint[] = resampled.map((p, i) => ({
    x: round2(p.x),
    y: round2(smoothRoadY[i]!),
    z: round2(p.z),
    eleM: round1(p.eleM),
    segmentDistM: round1(p.segmentDistM),
    totalDistM: round1(p.totalDistM),
    totalGainM: round1(p.totalGainM),
  }));

  const fixture: ToonFixture = {
    meta: {
      name: '陽明山爬坡段（BRouter fastbike）',
      generatedAt: new Date().toISOString(),
      brouterUrl: BROUTER_URL,
      fullRouteDistM: round1(fullDist),
      fullRouteGainM: round1(fullGain),
      segmentStartDistM: round1(segStartDist),
      segmentLengthM: round1(segLen),
      segmentGainM: round1(segGain),
      originLat: Number(originLat.toFixed(6)),
      originLng: Number(originLng.toFixed(6)),
      originEleM,
      terrainSource: 'AWS Terrain Tiles (Terrarium PNG / Mapzen / SRTM Public Domain)',
      terrainZoom: TERRAIN_ZOOM,
      terrainTiles: sampler.fetchedKeys,
      distantTerrainZoom: DISTANT_TERRAIN_ZOOM,
      distantTerrainTiles: distantSampler.fetchedKeys,
    },
    route,
    terrain,
    distantTerrain,
  };

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const outPath = path.resolve(scriptDir, '../src/toon/fixtures/yangmingshan.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const json = JSON.stringify(fixture);
  fs.writeFileSync(outPath, json, 'utf8');
  const sizeKb = (Buffer.byteLength(json, 'utf8') / 1024).toFixed(1);
  console.log(`Wrote ${outPath} (${sizeKb} KB, ${route.length} route pts, ${GRID_COLS}x${GRID_ROWS} terrain grid)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
