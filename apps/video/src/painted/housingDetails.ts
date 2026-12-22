import { PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';
import { createRng } from '../toon/prng.js';

// 屋頂範圍包含出簷。經典款前方留給水塔，轉角款只使用左後方的梯間位置。
const roofs = {
  'townhouse-classic': { x: 0, y: 6.62, z: -1.13, width: 4.8, depth: 3.94 },
  'townhouse-balcony': { x: 0, y: 5.76, z: -0.32, width: 4.7, depth: 5.45 },
  'townhouse-corner': { x: -1.27, y: 8.4, z: -1.32, width: 3.2, depth: 3.24 },
} as const;

export function roofAddition(id: string, seed: number) {
  if (!Object.hasOwn(roofs, id) || createRng(seed ^ 0x7477)() >= 0.4) return null;
  return roofs[id as keyof typeof roofs];
}

/** 與 GeneralBuildings 的立面座標相同，正面朝 +Z。 */
export interface Mount {
  x: number;
  y: number;
  z: number;
  yaw: number;
  width: number;
  height: number;
}

export function facadeDetails(id: string, seed: number) {
  const rng = createRng(seed ^ 0xface);
  const grilles: Mount[] = [];
  const sockets: Mount[] = [];
  const window = (x: number, y: number, z: number, width: number, height: number) => {
    if (rng() < 0.58) grilles.push({ x, y, z, width, height, yaw: 0 });
  };
  const socket = (x: number, y: number, z: number, side = 0) =>
    sockets.push({ x, y, z, width: 1, height: 1, yaw: side * Math.PI / 2 });
  switch (id) {
    case 'townhouse-classic':
      for (const y of [3.4, 5.45]) {
        // 左窗已有外推窗框。
        window(1.1, y, 3.22, 1.45, 1.08);
        socket(-1.5, y - 0.63, 3.69);
        socket(2.6, y, 1.75, 1);
      }
      break;
    case 'townhouse-balcony':
      for (const y of [3.12, 4.85]) {
        window(-0.75, y, 2.82, 1.75, 1.28);
        window(1.15, y, 2.82, 1.35, 1.28);
        for (const side of [-1, 1]) socket(side * 2.425, y, 1.5, side);
      }
      break;
    case 'townhouse-corner':
      for (const y of [3.15, 5.05, 6.95]) {
        for (const x of [-1.75, 0, 1.75]) window(x, y, 3, 1.32, 1.05);
        socket(-2.95, y, 1.6, -1);
      }
      break;
    case 'apartment-building': {
      // 原型用 1 + seed % 2 分批，層數必須與原型一致。
      const floors = 6 + seed % 2;
      for (let i = 1; i < floors; i++) {
        const y = i * 2.02 + 0.95;
        for (const side of [-1, 1]) {
          for (const x of [-0.78, 0.78]) window(side * 2.95 + x, y + 0.25, 3.75, 1.15, 0.96);
          socket(side * 4, y - 0.28, 4.42);
        }
      }
    }
  }
  const count = Math.floor(rng() * 4);
  const units: Mount[] = [];
  while (units.length < count && sockets.length) {
    units.push(...sockets.splice(Math.floor(rng() * sockets.length), 1));
  }
  return { grilles, units };
}

export const SHOP_COLORS = { 麵: '#bd3d2e', 冰: '#1776a3', 藥: '#287863', 茶: '#a94666' };
export type ShopWord = keyof typeof SHOP_COLORS;
const words = Object.keys(SHOP_COLORS) as ShopWord[];
export const SCOOTER_COLORS = ['#c44742', '#428fb8', '#e7dbc1', '#499581', '#e6993f'];

export function shopFront(
  id: string, seed: number, urban: boolean,
  // 以建物本地座標查詢路線淨距及地面相對高度。
  ground: (x: number, z: number) => { distanceSq: number; y: number },
) {
  const scooters: (Mount & { paint: number })[] = [];
  let sign: (Mount & { word: ShopWord }) | null = null;
  if (urban && Object.hasOwn(roofs, id)) {
    const rng = createRng(seed ^ 0x5170);
    const count = Math.floor(rng() * 5);
    const yaw = (rng() < 0.5 ? -1 : 1) * 0.42;
    for (let i = 0; i < count; i++) {
      const x = (i - (count - 1) / 2) * 1.04;
      const z = id === 'townhouse-classic' ? 4.14 : 4;
      const { y, distanceSq } = ground(x, z);
      if (distanceSq <= (PAINTED_ROAD_HALF_WIDTH_M + 1.1) ** 2) continue;
      const paint = Math.floor(rng() * SCOOTER_COLORS.length);
      scooters.push({ x, y, z, yaw: yaw + (rng() - 0.5) * 0.1, width: 1, height: 1, paint });
    }
    if (rng() < 0.65) {
      const x = id === 'townhouse-corner' ? 2.55 : 2.15;
      const z = id === 'townhouse-corner' ? 3.38 : 3.97;
      if (ground(x, z).distanceSq > (PAINTED_ROAD_HALF_WIDTH_M + 0.8) ** 2) {
        sign = { x, y: 4.3, z, yaw: 0, width: 1, height: 1, word: words[Math.floor(rng() * words.length)]! };
      }
    }
  }
  return { scooters, sign };
}
