/**
 * 手繪版的地面貼圖：每塊 512 m 畫一張透明底的 canvas，只畫地圖上有的東西（水、林、公園、農田、道路），
 * 沒有資料的地方保持透明，露出下面的手繪地形。畫法模仿水彩手繪：底色＋深一點的邊線＋固定種子的筆觸點，
 * 水面有淺色的波紋短弧。不用 Math.random（種子來自塊座標）。
 */
import type { RecapMapAreaKind, RecapMapRoadKind } from '@cgel/shared';
import { createRng } from '../toon/prng.js';
import { AREA_DRAW_ORDER, ROAD_WIDTH_M, tileId, type MapWorldIndex } from '../map3d/world.js';

const AREA_FILL: Record<RecapMapAreaKind, string> = {
  residential: 'rgba(236, 214, 178, 0.5)',
  industrial: 'rgba(206, 200, 214, 0.55)',
  farmland: 'rgba(214, 224, 140, 0.8)',
  grass: 'rgba(158, 208, 116, 0.8)',
  park: 'rgba(128, 196, 104, 0.85)',
  forest: 'rgba(70, 150, 82, 0.9)',
  water: 'rgb(96, 176, 218)',
};
const AREA_EDGE: Record<RecapMapAreaKind, string> = {
  residential: 'rgba(190, 160, 120, 0.5)',
  industrial: 'rgba(150, 144, 168, 0.5)',
  farmland: 'rgba(160, 172, 80, 0.6)',
  grass: 'rgba(100, 160, 70, 0.6)',
  park: 'rgba(80, 148, 66, 0.7)',
  forest: 'rgba(40, 104, 58, 0.8)',
  water: 'rgb(52, 126, 176)',
};
const AREA_DAB: Partial<Record<RecapMapAreaKind, { light: string; dark: string }>> = {
  forest: { light: 'rgba(120, 190, 100, 0.55)', dark: 'rgba(34, 98, 54, 0.55)' },
  park: { light: 'rgba(170, 224, 128, 0.5)', dark: 'rgba(70, 140, 70, 0.4)' },
  grass: { light: 'rgba(196, 232, 150, 0.5)', dark: 'rgba(110, 170, 80, 0.4)' },
  farmland: { light: 'rgba(238, 240, 170, 0.5)', dark: 'rgba(170, 184, 90, 0.4)' },
};

const ROAD_FILL: Record<RecapMapRoadKind, string> = {
  motorway: '#f6ecd8',
  trunk: '#f6ecd8',
  primary: '#f6ecd8',
  secondary: '#f6ecd8',
  tertiary: '#f4e9d4',
  residential: '#f1e6d2',
  cycleway: '#e9c4a0',
  path: '#d9bf98',
};
const ROAD_CASING = 'rgba(120, 98, 76, 0.85)';
const ROAD_ORDER: readonly RecapMapRoadKind[] = ['path', 'cycleway', 'residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];

const tileSeed = (ix: number, iz: number) => (Math.imul(ix, 83_492_791) ^ Math.imul(iz, 297_121_507) ^ 20_261_129) >>> 0;

/** 畫一塊的貼圖；這塊沒有任何地圖資料回 false（呼叫端就不用建貼圖） */
export function drawPaintedTileTexture(ctx: CanvasRenderingContext2D, index: MapWorldIndex, ix: number, iz: number, px: number): boolean {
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

  const traceArea = (a: { ring: Float32Array; holes: Float32Array[] }) => {
    ctx.beginPath();
    for (const r of [a.ring, ...a.holes]) {
      ctx.moveTo(X(r[0]!), Z(r[1]!));
      for (let i = 2; i < r.length; i += 2) ctx.lineTo(X(r[i]!), Z(r[i + 1]!));
      ctx.closePath();
    }
  };

  for (const kind of AREA_DRAW_ORDER) {
    const dab = AREA_DAB[kind];
    for (const ai of refs.areas) {
      const a = index.areas[ai]!;
      if (a.kind !== kind || a.ring.length < 6) continue;
      traceArea(a);
      ctx.fillStyle = AREA_FILL[kind];
      ctx.fill('evenodd');
      if (dab) {
        // 筆觸點：在這個多邊形的外框範圍內撒短筆觸，只畫在多邊形裡面
        ctx.save();
        traceArea(a);
        ctx.clip('evenodd');
        const area = Math.max(0, (Math.min(a.maxX, originX + size) - Math.max(a.minX, originX)) * (Math.min(a.maxZ, originZ + size) - Math.max(a.minZ, originZ)));
        const count = Math.min(900, Math.floor(area / 160));
        for (let i = 0; i < count; i++) {
          const x = Math.max(a.minX, originX) + rng() * (Math.min(a.maxX, originX + size) - Math.max(a.minX, originX));
          const z = Math.max(a.minZ, originZ) + rng() * (Math.min(a.maxZ, originZ + size) - Math.max(a.minZ, originZ));
          const len = (2 + rng() * 4) * k;
          const ang = -0.6 + rng() * 0.5;
          ctx.strokeStyle = rng() < 0.5 ? dab.light : dab.dark;
          ctx.lineWidth = (0.9 + rng() * 1.2) * k;
          ctx.beginPath();
          ctx.moveTo(X(x), Z(z));
          ctx.lineTo(X(x) + Math.cos(ang) * len, Z(z) + Math.sin(ang) * len);
          ctx.stroke();
        }
        ctx.restore();
      } else if (kind === 'water') {
        ctx.save();
        traceArea(a);
        ctx.clip('evenodd');
        const x0 = Math.max(a.minX, originX);
        const x1 = Math.min(a.maxX, originX + size);
        const z0 = Math.max(a.minZ, originZ);
        const z1 = Math.min(a.maxZ, originZ + size);
        const count = Math.min(500, Math.floor(((x1 - x0) * (z1 - z0)) / 220));
        ctx.strokeStyle = 'rgba(214, 240, 250, 0.75)';
        ctx.lineWidth = 0.9 * k;
        for (let i = 0; i < count; i++) {
          const cx = X(x0 + rng() * (x1 - x0));
          const cz = Z(z0 + rng() * (z1 - z0));
          const r = (1.2 + rng() * 2.2) * k;
          ctx.beginPath();
          ctx.arc(cx, cz, r, Math.PI * 1.1, Math.PI * 1.9);
          ctx.stroke();
        }
        ctx.restore();
      }
      traceArea(a);
      ctx.strokeStyle = AREA_EDGE[kind];
      ctx.lineWidth = (kind === 'water' ? 1.6 : 1.1) * k;
      ctx.stroke();
    }
  }

  const strokeRoads = (casing: boolean) => {
    for (const kind of ROAD_ORDER) {
      for (const ri of refs.roads) {
        const road = index.roads[ri]!;
        if (road.kind !== kind || road.pts.length < 4) continue;
        const p = road.pts;
        const w = ROAD_WIDTH_M[kind] * k;
        ctx.lineWidth = casing ? w + 2.4 * k : w;
        ctx.strokeStyle = casing ? ROAD_CASING : ROAD_FILL[kind];
        ctx.beginPath();
        ctx.moveTo(X(p[0]!), Z(p[1]!));
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]!), Z(p[i + 1]!));
        ctx.stroke();
      }
    }
  };
  strokeRoads(true);
  strokeRoads(false);
  return true;
}
