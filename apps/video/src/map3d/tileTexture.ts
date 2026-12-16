/**
 * 地面貼圖：每塊 512 m 畫一張 canvas（白天配色），區域（水、林、公園…）、道路。
 * 建物是實體網格，不畫在貼圖上。夜景與黃昏由著色器從這張白天貼圖推導，所以只需要畫一次。
 * 沒有地圖資料的塊（路線走廊以外）用 1×1 的底色貼圖，不用畫。
 */
import type { RecapMapAreaKind, RecapMapRoadKind } from '@cgel/shared';
import { WATER_KEY_RGB } from './materials.js';
import { AREA_DRAW_ORDER, ROAD_WIDTH_M, type MapWorldIndex } from './world.js';

const rgb = (c: readonly [number, number, number]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

export const GROUND_DAY_RGB: readonly [number, number, number] = [232, 236, 220];

export const AREA_DAY_RGB: Record<RecapMapAreaKind, readonly [number, number, number]> = {
  residential: [234, 227, 216],
  industrial: [214, 210, 222],
  farmland: [222, 230, 168],
  grass: [188, 222, 156],
  park: [160, 212, 138],
  forest: [118, 176, 108],
  water: WATER_KEY_RGB,
};

const ROAD_FILL: Record<RecapMapRoadKind, readonly [number, number, number]> = {
  motorway: [255, 255, 255],
  trunk: [255, 255, 255],
  primary: [255, 255, 255],
  secondary: [255, 255, 255],
  tertiary: [252, 252, 250],
  residential: [248, 247, 244],
  cycleway: [232, 190, 150],
  path: [214, 196, 160],
};
const ROAD_CASING: readonly [number, number, number] = [176, 172, 184];

/** 畫道路的先後：窄的先、寬的後（寬路蓋過窄路的路口） */
const ROAD_ORDER: readonly RecapMapRoadKind[] = ['path', 'cycleway', 'residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];

export function groundSolidRgb(): string {
  return rgb(GROUND_DAY_RGB);
}

export function drawTileTexture(ctx: CanvasRenderingContext2D, index: MapWorldIndex, ix: number, iz: number, px: number): boolean {
  const refs = index.tiles.get(`${ix},${iz}`);
  ctx.fillStyle = rgb(GROUND_DAY_RGB);
  ctx.fillRect(0, 0, px, px);
  if (!refs) return false;
  const size = index.tileSize;
  const originX = ix * size;
  const originZ = iz * size;
  const k = px / size;
  const X = (x: number) => (x - originX) * k;
  const Z = (z: number) => (z - originZ) * k;

  // 區域
  for (const kind of AREA_DRAW_ORDER) {
    ctx.fillStyle = rgb(AREA_DAY_RGB[kind]);
    for (const ai of refs.areas) {
      const a = index.areas[ai]!;
      if (a.kind !== kind) continue;
      const r = a.ring;
      if (r.length < 6) continue;
      ctx.beginPath();
      ctx.moveTo(X(r[0]!), Z(r[1]!));
      for (let i = 2; i < r.length; i += 2) ctx.lineTo(X(r[i]!), Z(r[i + 1]!));
      ctx.closePath();
      for (const h of a.holes) {
        ctx.moveTo(X(h[0]!), Z(h[1]!));
        for (let i = 2; i < h.length; i += 2) ctx.lineTo(X(h[i]!), Z(h[i + 1]!));
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
  }

  // 道路：先全部畫描邊，再畫填色
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const strokeRoads = (casing: boolean) => {
    for (const kind of ROAD_ORDER) {
      for (const ri of refs.roads) {
        const road = index.roads[ri]!;
        if (road.kind !== kind) continue;
        const p = road.pts;
        if (p.length < 4) continue;
        const w = ROAD_WIDTH_M[kind] * k;
        ctx.lineWidth = casing ? w + 2.2 * k : w;
        ctx.strokeStyle = rgb(casing ? ROAD_CASING : ROAD_FILL[kind]);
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
