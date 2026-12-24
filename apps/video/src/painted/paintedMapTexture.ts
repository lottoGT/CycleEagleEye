/**
 * 低多邊形街景的地面貼圖：每塊 512 m 畫一張透明底 canvas，呈現乾淨的淺色人行道石磚鋪面、
 * 路緣石、乾淨灰色柏油與白色標線；公園／草地／森林維持清爽綠色，水域為清澈藍綠色。
 * 不用 Math.random（種子來自塊座標）。
 */
import type { RecapMapAreaKind, RecapMapRoadKind } from '@cgel/shared';
import { createRng } from '../toon/prng.js';
import { AREA_DRAW_ORDER, ROAD_WIDTH_M, tileId, type MapWorldIndex } from '../map3d/world.js';
import { residentialHillsideMix } from './terrainStyle.js';

const AREA_FILL: Record<RecapMapAreaKind, string> = {
  residential: 'rgba(226, 220, 210, 0.92)',
  industrial: 'rgba(212, 216, 222, 0.92)',
  farmland: 'rgba(184, 204, 120, 0.92)',
  grass: 'rgba(124, 192, 98, 0.95)',
  park: 'rgba(104, 178, 86, 0.95)',
  forest: 'rgba(68, 146, 74, 0.96)',
  water: 'rgb(72, 168, 218)',
};
const AREA_EDGE: Record<RecapMapAreaKind, string> = {
  residential: 'rgba(186, 180, 170, 0.7)',
  industrial: 'rgba(168, 174, 184, 0.7)',
  farmland: 'rgba(148, 168, 92, 0.6)',
  grass: 'rgba(90, 152, 72, 0.7)',
  park: 'rgba(78, 144, 68, 0.75)',
  forest: 'rgba(46, 110, 56, 0.8)',
  water: 'rgb(198, 196, 188)', // 河堤淺灰護岸邊
};

/** 朝北全覽圖專用淺色調陸地（山路林地與市區皆維持明亮淺綠，讓金色路線清楚可辨） */
const OVERVIEW_AREA_FILL: Record<RecapMapAreaKind, string> = {
  residential: 'rgba(232, 228, 218, 0.92)',
  industrial: 'rgba(222, 226, 232, 0.92)',
  farmland: 'rgba(202, 222, 148, 0.92)',
  grass: 'rgba(180, 220, 150, 0.92)',
  park: 'rgba(170, 214, 142, 0.92)',
  forest: 'rgba(162, 206, 138, 0.90)',
  water: 'rgb(112, 194, 234)',
};

const ROAD_FILL: Record<RecapMapRoadKind, string> = {
  motorway: '#666f7a',
  trunk: '#69727d',
  primary: '#6d7681',
  secondary: '#727b86',
  tertiary: '#77808b',
  residential: '#7e8792',
  cycleway: '#8a9199',
  path: '#cfc9be',
};
const ROAD_CURB = '#d8d3c9';
const ROAD_ORDER: readonly RecapMapRoadKind[] = ['path', 'cycleway', 'residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];

const tileSeed = (ix: number, iz: number) => (Math.imul(ix, 83_492_791) ^ Math.imul(iz, 297_121_507) ^ 20_261_129) >>> 0;

/** 在鋪面區域內繪製乾淨的人行道方磚格線（呼應目標圖淺色石磚鋪面） */
function drawPavingGrid(
  ctx: CanvasRenderingContext2D,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  originX: number,
  originZ: number,
  k: number,
) {
  const stepM = 3.2;
  ctx.strokeStyle = 'rgba(166, 160, 150, 0.42)';
  ctx.lineWidth = Math.max(0.6, 0.14 * k);
  ctx.beginPath();
  const startX = Math.floor(x0 / stepM) * stepM;
  for (let gx = startX; gx <= x1; gx += stepM) {
    const px = (gx - originX) * k;
    ctx.moveTo(px, (z0 - originZ) * k);
    ctx.lineTo(px, (z1 - originZ) * k);
  }
  const startZ = Math.floor(z0 / stepM) * stepM;
  for (let gz = startZ; gz <= z1; gz += stepM) {
    const pz = (gz - originZ) * k;
    ctx.moveTo((x0 - originX) * k, pz);
    ctx.lineTo((x1 - originX) * k, pz);
  }
  ctx.stroke();
}

export interface PaintedTileTextureOptions {
  slopeAt?: (x: number, z: number) => number;
  isSeaAt?: (x: number, z: number) => boolean;
}

/** 畫一塊的貼圖；這塊沒有任何地圖資料回 false（呼叫端就不用建貼圖） */
export function drawPaintedTileTexture(
  ctx: CanvasRenderingContext2D,
  index: MapWorldIndex,
  ix: number,
  iz: number,
  px: number,
  opts?: PaintedTileTextureOptions,
): boolean {
  const refs = index.tiles.get(tileId(ix, iz));
  ctx.clearRect(0, 0, px, px);
  if (!refs || (refs.areas.length === 0 && refs.roads.length === 0)) return false;
  const size = index.tileSize;
  const originX = ix * size;
  const originZ = iz * size;
  const k = px / size;
  const X = (x: number) => (x - originX) * k;
  const Z = (z: number) => (z - originZ) * k;
  const rng = createRng(tileSeed(ix, iz));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const tileBuildings = refs.buildings.map((bi) => index.buildings[bi]!);
  const slopeAt = opts?.slopeAt;
  const isSeaAt = opts?.isSeaAt;

  // 估算此圖塊是否屬平地都市：坡地山城不主動鋪大片米色人行道帶與廣場磚
  let tileSlope = 0;
  if (slopeAt) {
    let sum = 0;
    for (const u of [0.25, 0.5, 0.75]) {
      for (const v of [0.25, 0.5, 0.75]) {
        sum += slopeAt(originX + size * u, originZ + size * v);
      }
    }
    tileSlope = sum / 9;
  }

  const traceArea = (a: { ring: Float32Array; holes: Float32Array[] }) => {
    ctx.beginPath();
    for (const r of [a.ring, ...a.holes]) {
      ctx.moveTo(X(r[0]!), Z(r[1]!));
      for (let i = 2; i < r.length; i += 2) ctx.lineTo(X(r[i]!), Z(r[i + 1]!));
      ctx.closePath();
    }
  };

  // 市區未標記 OSM 土地分區的空地（靠路 30 m 內）：先鋪淺色人行道石磚帶與袖珍草皮塊，
  // 接著由真實 OSM areas 與 roads 覆蓋在上層，絕不蓋到道路、水域或既有公園。
  const hasForestArea = refs.areas.some((ai) => index.areas[ai]?.kind === 'forest');
  const isUrbanTile = !hasForestArea && tileSlope < 0.065 && (refs.buildings.length >= 2 || refs.roads.length >= 3);
  if (isUrbanTile) {
    // 1. 沿路 28 m 內的袖珍草皮與石磚庭院塊（打破大片空白米白色）
    for (const ri of refs.roads) {
      const road = index.roads[ri]!;
      if (road.kind === 'path' || road.pts.length < 4) continue;
      const p = road.pts;
      for (let i = 2; i < p.length; i += 2) {
        const ax = p[i - 2]!, az = p[i - 1]!;
        const bx = p[i]!, bz = p[i + 1]!;
        const dx = bx - ax, dz = bz - az;
        const len = Math.hypot(dx, dz);
        if (len < 10) continue;
        const nx = -dz / len, nz = dx / len;
        const steps = Math.min(6, Math.floor(len / 22));
        for (let s = 0; s < steps; s++) {
          const u = (s + 0.5) / Math.max(1, steps);
          const mx = ax + dx * u, mz = az + dz * u;
          for (const side of [-1, 1]) {
            for (const band of [0, 1]) {
              const roll = rng();
              if (roll < (band === 0 ? 0.28 : 0.45)) continue;
              const off = ROAD_WIDTH_M[road.kind] * 0.5 + (band === 0 ? 8 + rng() * 16 : 24 + rng() * 20);
              const cx = mx + nx * side * off;
              const cz = mz + nz * side * off;
              if (isSeaAt?.(cx, cz)) continue;
              const pw = 6.5 + rng() * 9.5;
              const ph = 5.0 + rng() * 7.5;
              const ang = Math.atan2(dz, dx);
              ctx.save();
              ctx.translate(X(cx), Z(cz));
              ctx.rotate(ang);
              if (roll < 0.80) {
                // 袖珍綠地草坪＋淺石花台邊框
                ctx.fillStyle = roll < 0.58 ? 'rgba(128, 192, 98, 0.88)' : 'rgba(110, 178, 86, 0.88)';
                ctx.strokeStyle = 'rgba(196, 190, 178, 0.82)';
                ctx.lineWidth = Math.max(0.8, 0.55 * k);
                ctx.beginPath();
                ctx.roundRect((-pw * 0.5) * k, (-ph * 0.5) * k, pw * k, ph * k, 1.4 * k);
                ctx.fill();
                ctx.stroke();
              } else {
                // 淺暖灰人行廣場鋪磚塊
                ctx.fillStyle = 'rgba(214, 208, 196, 0.82)';
                ctx.strokeStyle = 'rgba(178, 172, 160, 0.65)';
                ctx.lineWidth = Math.max(0.7, 0.35 * k);
                ctx.fillRect((-pw * 0.5) * k, (-ph * 0.5) * k, pw * k, ph * k);
                ctx.strokeRect((-pw * 0.5) * k, (-ph * 0.5) * k, pw * k, ph * k);
              }
              ctx.restore();
            }
          }
        }
      }
    }

    // 2. 沿道路兩側鋪設寬敞石磚人行道帶（視覺銜接柏油路與空地）
    ctx.strokeStyle = 'rgba(222, 216, 205, 0.85)';
    for (const ri of refs.roads) {
      const road = index.roads[ri]!;
      if (road.kind === 'path' || road.pts.length < 4) continue;
      const p = road.pts;
      ctx.lineWidth = (ROAD_WIDTH_M[road.kind] + 8.0) * k;
      ctx.beginPath();
      ctx.moveTo(X(p[0]!), Z(p[1]!));
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]!), Z(p[i + 1]!));
      ctx.stroke();
    }
  }

  for (const kind of AREA_DRAW_ORDER) {
    for (const ai of refs.areas) {
      const a = index.areas[ai]!;
      if (a.kind !== kind || a.ring.length < 6) continue;

      if (kind === 'residential') {
        const hillside = residentialHillsideMix(a, tileBuildings, slopeAt);
        if (hillside >= 0.2) {
          // 坡地或低密度住宅用地：混入草地與樹木色，避免整片鋪磚像沙漠；僅在建物周圍留小型庭院鋪面
          ctx.save();
          traceArea(a);
          ctx.clip('evenodd');
          const x0 = Math.max(a.minX, originX);
          const x1 = Math.min(a.maxX, originX + size);
          const z0 = Math.max(a.minZ, originZ);
          const z1 = Math.min(a.maxZ, originZ + size);
          const grassAlpha = 0.72 + 0.22 * hillside;
          ctx.fillStyle = `rgba(128, 184, 96, ${grassAlpha.toFixed(2)})`;
          ctx.fillRect(X(x0), Z(z0), (x1 - x0) * k, (z1 - z0) * k);

          // 柔和深淺草地與樹叢色塊筆觸
          const patchCount = Math.min(180, Math.max(12, Math.floor(((x1 - x0) * (z1 - z0)) / 950)));
          for (let p = 0; p < patchCount; p++) {
            const pxW = x0 + rng() * (x1 - x0);
            const pzW = z0 + rng() * (z1 - z0);
            const rx = (8 + rng() * 20) * k;
            const rz = (6 + rng() * 16) * k;
            const roll = rng();
            ctx.fillStyle =
              roll < 0.42
                ? 'rgba(84, 148, 72, 0.56)'
                : roll < 0.78
                  ? 'rgba(112, 174, 86, 0.52)'
                  : 'rgba(156, 194, 110, 0.45)';
            ctx.beginPath();
            ctx.ellipse(X(pxW), Z(pzW), rx, rz, rng() * Math.PI, 0, Math.PI * 2);
            ctx.fill();
          }

          // 只在實際建物外圍 9 m 內保留溫潤米色庭院鋪面，讓山坡聚落自然融入綠意
          const padM = 9 * (1.15 - 0.35 * hillside);
          for (const b of tileBuildings) {
            if (b.maxX + padM < x0 || b.minX - padM > x1 || b.maxZ + padM < z0 || b.minZ - padM > z1) continue;
            ctx.fillStyle = 'rgba(218, 212, 198, 0.78)';
            ctx.beginPath();
            ctx.roundRect(
              X(b.minX - padM),
              Z(b.minZ - padM),
              (b.maxX - b.minX + padM * 2) * k,
              (b.maxZ - b.minZ + padM * 2) * k,
              3.5 * k,
            );
            ctx.fill();
          }
          ctx.restore();

          traceArea(a);
          ctx.strokeStyle = 'rgba(104, 152, 84, 0.45)';
          ctx.lineWidth = 1.0 * k;
          ctx.stroke();
          continue;
        }
      }

      traceArea(a);
      ctx.fillStyle = AREA_FILL[kind];
      ctx.fill('evenodd');

      if (kind === 'residential' || kind === 'industrial') {
        ctx.save();
        traceArea(a);
        ctx.clip('evenodd');
        const x0 = Math.max(a.minX, originX);
        const x1 = Math.min(a.maxX, originX + size);
        const z0 = Math.max(a.minZ, originZ);
        const z1 = Math.min(a.maxZ, originZ + size);
        drawPavingGrid(ctx, x0, z0, x1, z1, originX, originZ, k);
        ctx.restore();
      } else if (kind === 'water') {
        ctx.save();
        traceArea(a);
        ctx.clip('evenodd');
        const x0 = Math.max(a.minX, originX);
        const x1 = Math.min(a.maxX, originX + size);
        const z0 = Math.max(a.minZ, originZ);
        const z1 = Math.min(a.maxZ, originZ + size);
        const count = Math.min(420, Math.floor(((x1 - x0) * (z1 - z0)) / 260));
        ctx.strokeStyle = 'rgba(204, 240, 255, 0.55)';
        ctx.lineWidth = Math.max(0.7, 0.65 * k);
        for (let i = 0; i < count; i++) {
          const cx = X(x0 + rng() * (x1 - x0));
          const cz = Z(z0 + rng() * (z1 - z0));
          const len = (2.0 + rng() * 3.2) * k;
          ctx.beginPath();
          ctx.moveTo(cx - len * 0.5, cz);
          ctx.lineTo(cx + len * 0.5, cz);
          ctx.stroke();
        }
        ctx.restore();
      }

      traceArea(a);
      ctx.strokeStyle = AREA_EDGE[kind];
      ctx.lineWidth = (kind === 'water' ? 2.2 : 1.0) * k;
      ctx.stroke();
    }
  }

  // 乾淨的灰色柏油路、淺石色路緣石與清楚的白色車道虛線
  const strokeRoads = (pass: 'curb' | 'edge' | 'fill' | 'line') => {
    ctx.setLineDash(pass === 'line' ? [3.2 * k, 4.2 * k] : []);
    for (const kind of ROAD_ORDER) {
      for (const ri of refs.roads) {
        const road = index.roads[ri]!;
        if (road.kind !== kind || road.pts.length < 4) continue;
        const p = road.pts;
        const major = ROAD_WIDTH_M[kind] >= 9;
        if (pass === 'line' && !major && kind !== 'residential') continue;
        if (pass === 'edge' && kind === 'path') continue;
        const w = ROAD_WIDTH_M[kind] * (major ? 0.8 : 1);
        ctx.lineWidth =
          pass === 'curb'
            ? (w + 1.5) * k
            : pass === 'edge'
              ? (w + 0.36) * k
              : pass === 'line'
                ? 0.24 * k
                : w * k;
        ctx.strokeStyle =
          pass === 'curb'
            ? ROAD_CURB
            : pass === 'edge'
              ? '#b4aea3'
              : pass === 'line'
                ? 'rgba(244, 247, 250, 0.88)'
                : ROAD_FILL[kind];
        ctx.beginPath();
        ctx.moveTo(X(p[0]!), Z(p[1]!));
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]!), Z(p[i + 1]!));
        ctx.stroke();
      }
    }
  };
  strokeRoads('curb');
  strokeRoads('edge');
  strokeRoads('fill');
  strokeRoads('line');
  ctx.setLineDash([]);
  return true;
}

/** Fit the complete map to the same UV bounds as the near terrain. The moving
 * high-detail tile budget only covers ~2 km and would cut rivers at its edge. */
export function drawOverviewGround(ctx: CanvasRenderingContext2D, index: MapWorldIndex,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number }) {
  const sx = ctx.canvas.width / (bounds.maxX - bounds.minX);
  const sz = ctx.canvas.height / (bounds.maxZ - bounds.minZ);
  const trace = (pts: Float32Array) => {
    ctx.moveTo((pts[0]! - bounds.minX) * sx, (pts[1]! - bounds.minZ) * sz);
    for (let i = 2; i < pts.length; i += 2) {
      ctx.lineTo((pts[i]! - bounds.minX) * sx, (pts[i + 1]! - bounds.minZ) * sz);
    }
  };
  for (const kind of AREA_DRAW_ORDER) {
    ctx.fillStyle = OVERVIEW_AREA_FILL[kind];
    for (const a of index.areas) {
      if (a.kind !== kind) continue;
      ctx.beginPath();
      for (const ring of [a.ring, ...a.holes]) {
        trace(ring);
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
  }
  for (const building of index.buildings) {
    ctx.beginPath();
    trace(building.ring);
    ctx.closePath();
    ctx.fillStyle = building.id % 3 === 0 ? '#e3ddd2' : '#d6d1c7';
    ctx.fill();
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const road of index.roads) {
    ctx.beginPath();
    trace(road.pts);
    ctx.lineWidth = Math.max(1.2, road.widthM * (sx + sz) / 2);
    ctx.strokeStyle = 'rgba(136, 146, 156, 0.72)';
    ctx.stroke();
  }
}
