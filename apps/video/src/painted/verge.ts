import * as THREE from 'three';
import { buildTileClassGrid, TILE_CLASS, tileId, tileOf, type MapWorldIndex } from '../map3d/world.js';
import { hash2D } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { PaintedCameraFrame } from './paintedDirector.js';
import type { RoadsidePlan } from './roadsideAssets.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import { mergeColoredParts } from './streetFurniture.js';
import { trackingCorridor } from './closeups.js';
import type { SightlineIndex } from './visibilityCheck.js';

/** Decorative, not OSM street furniture. Only dress clear verges beside mapped roads. */
export interface VergeItem {
  kind: 'lamp' | 'shade';
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  warmth?: number;
}

export function vergePlan(index: MapWorldIndex, scene: AdaptedPaintedScene, plan: RoadsidePlan,
  cameras: readonly PaintedCameraFrame[], sightline?: SightlineIndex) {
  const grids = new Map<string, Uint8Array>();
  const n = 256;
  const cell = index.tileSize / n;
  function land(x: number, z: number) {
    const { ix, iz } = tileOf(x, z, index.tileSize);
    const key = tileId(ix, iz);
    let grid = grids.get(key);
    if (!grid) {
      grid = buildTileClassGrid(index, ix, iz, n);
      grids.set(key, grid);
    }
    return grid[Math.floor((z - iz * index.tileSize) / cell) * n + Math.floor((x - ix * index.tileSize) / cell)]!;
  }
  function blocked(x: number, z: number) {
    const c = land(x, z);
    return c === TILE_CLASS.water || c === TILE_CLASS.road || c === TILE_CLASS.building || plan.occupied(x, z);
  }
  const grassBlocked = (x: number, z: number) => blocked(x, z)
    || blocked(x + 1, z) || blocked(x - 1, z) || blocked(x, z + 1) || blocked(x, z - 1);
  const inShot = sightline?.inShot ?? trackingCorridor(cameras);
  const items = new Map<string, VergeItem[]>();
  // 加密行道樹與路燈步距（每 9 m 雙側布設，涵蓋所有特寫與團體路段），並於路旁 14–28 m 空地補種景觀樹
  const steps = new Set<number>();
  for (const camera of cameras) {
    const r = camera.trackingRiders?.find(r => r.id === camera.subjectId);
    const distM = r?.distM ?? camera.pelotonDistM;
    if (!Number.isFinite(distM)) continue;
    for (let i = Math.floor(distM / 9) - 16; i <= Math.ceil(distM / 9) + 16; i++) steps.add(i);
  }
  const nearPlaced = (x: number, z: number, minDistSq: number) => {
    const { ix, iz } = tileOf(x, z, index.tileSize);
    return items.get(tileId(ix, iz))?.some((v) => (x - v.x) ** 2 + (z - v.z) ** 2 < minDistSq) ?? false;
  };
  for (const i of steps) {
    const dist = i * 9;
    if (dist < 15 || dist > scene.totalRouteDistM - 15) continue;
    const p = sampleRouteAtDistance(scene.route, dist, 3);
    if (![0, -2, 2].some(a => land(p.x + a * p.rx, p.z + a * p.rz) === TILE_CLASS.road)) continue;
    const baseKind = i % 3 === 0 ? 'lamp' : 'shade';
    // 雙側皆嘗試擺放行道樹或路燈（避免只放單側造成另一側空曠），並嚴格避開鏡頭視線走廊
    for (const side of [1, -1] as const) {
      const kind = side === 1 ? baseKind : (i % 3 === 1 ? 'lamp' : 'shade');
      const radius = kind === 'lamp' ? 7.5 : 10 + 2.5 * hash2D(i * side, 71);
      const offsets = kind === 'lamp' ? [radius, 9.2, 16.5, 20] : [radius, 15.5, 20, 25, 29];
      for (const rOff of offsets) {
        const offset = side * rOff;
        const x = p.x + offset * p.rx, z = p.z + offset * p.rz;
        const obstructed = kind === 'lamp' ? blocked(x, z) : grassBlocked(x, z);
        const y = plan.heights.carvedAt(x, z);
        const sc = kind === 'shade' ? 0.84 + 0.28 * hash2D(i * side, 721) : 1;
        const blocksCam = sightline
          ? sightline.occludes(x, y, z, kind === 'shade' ? 4.8 * sc : 1.4, kind === 'shade' ? 11.0 * sc : 6.6)
          : inShot(x, z);
        if ((kind === 'lamp' && (inShot(x, z) || cameras.some(cam => cam.closeup &&
          Math.hypot(x - cam.position[0], z - cam.position[2]) < 14))) || obstructed || blocksCam || plan.heights.distToRouteSq(x, z) < 7 ** 2 || nearPlaced(x, z, 28)) continue;
        const { ix, iz } = tileOf(x, z, index.tileSize);
        const key = tileId(ix, iz);
        const list = items.get(key) ?? [];
        const rotY = kind === 'lamp' ? Math.atan2(-offset * p.rx, -offset * p.rz) : hash2D(i * side, 11) * 6.28;
        list.push({ kind, x, y, z, rotY,
          scale: sc,
          warmth: kind === 'shade' ? hash2D(i * side, 845) : undefined,
        });
        items.set(key, list);
        break;
      }
    }
    // 靠路 16–38 m 空地雙環補種景觀喬木（減少市區中景空地空白感，不蓋房子、不擋鏡頭）
    for (const band of [0, 1]) {
      if (band === 1 && i % 2 !== 0) continue;
      const side = hash2D(i + band * 17, 991) > 0.5 ? 1 : -1;
      const offset = side * (band === 0 ? 16.5 + hash2D(i, 997) * 10.5 : 27.5 + hash2D(i, 983) * 10.5);
      const x = p.x + offset * p.rx, z = p.z + offset * p.rz;
      const y = plan.heights.carvedAt(x, z);
      const sc = 0.84 + 0.24 * hash2D(i + band * 31, 929);
      const blocksCam = sightline ? sightline.occludes(x, y, z, 4.8 * sc, 11.0 * sc) : inShot(x, z);
      if (!grassBlocked(x, z) && !blocksCam && plan.heights.distToRouteSq(x, z) >= 12 ** 2 && !nearPlaced(x, z, 42)) {
        const { ix, iz } = tileOf(x, z, index.tileSize);
        const key = tileId(ix, iz);
        const list = items.get(key) ?? [];
        list.push({
          kind: 'shade',
          x,
          y,
          z,
          rotY: hash2D(i + band * 13, 919) * 6.28,
          scale: sc,
          warmth: hash2D(i + band * 19, 937),
        });
        items.set(key, list);
      }
    }
  }
  function clearForTree(x: number, z: number) {
    if (inShot(x, z)) return false;
    const { ix, iz } = tileOf(x, z, index.tileSize);
    return !items.get(tileId(ix, iz))?.some(v => (x - v.x) ** 2 + (z - v.z) ** 2 < 25);
  }
  return { items, blocked: grassBlocked, inShot, clearForTree };
}

export function createVergeLamp() {
  const pole = '#36424e';
  const base = '#53606d';
  return mergeColoredParts([
    // 俐落的現代深灰石材基座與細長燈柱
    { geo: new THREE.CylinderGeometry(0.24, 0.30, 0.55, 6), color: base, position: [0, 0.275, 0], flat: true },
    { geo: new THREE.CylinderGeometry(0.11, 0.16, 6.2, 6), color: pole, position: [0, 3.1, 0], flat: true },
    // 簡潔斜伸燈臂
    {
      geo: new THREE.BoxGeometry(0.14, 0.14, 1.85),
      color: pole,
      position: [0, 6.18, 0.82],
      rotation: [-0.08, 0, 0],
      flat: true,
    },
    // 扁平現代燈罩＋暖白發光面
    { geo: new THREE.BoxGeometry(0.46, 0.16, 0.88), color: '#2b3540', position: [0, 6.22, 1.62], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.08, 0.68), color: '#fff4c8', position: [0, 6.12, 1.62], flat: true },
  ]);
}

/**
 * 大塊圓潤葉團行道樹零件（分離基座樹幹與葉冠，方便 InstancedMesh 只對葉冠變色）：
 * - 圓潤平滑明暗（SphereGeometry / IcosahedronGeometry(r, 2) 非平面切碎）＋大塊飽滿團塊輪廓
 * - 體量加大以營造目標圖熱鬧飽滿的林蔭街道感
 */
export function createShadeTreeParts(): {
  baseGeo: THREE.BufferGeometry;
  canopyGeo: THREE.BufferGeometry;
} {
  const trunk = '#5d3d2e';
  const curb = '#ddd7cc';
  const baseGeo = mergeColoredParts([
    // 方形淺灰石材樹穴框與根部圓潤小灌木
    { geo: new THREE.BoxGeometry(2.6, 0.28, 2.6), color: curb, position: [0, 0.14, 0], flat: true },
    { geo: new THREE.SphereGeometry(0.82, 12, 9), color: '#539c42', position: [0.74, 0.56, 0.48], scale: [1.1, 0.76, 1.0] },
    { geo: new THREE.SphereGeometry(0.70, 12, 9), color: '#69b34a', position: [-0.70, 0.50, -0.38], scale: [1.05, 0.72, 1.1] },
    // 粗實深棕樹幹與支幹
    { geo: new THREE.CylinderGeometry(0.36, 0.58, 5.6, 8), color: trunk, position: [0, 2.8, 0] },
    { geo: new THREE.CylinderGeometry(0.19, 0.28, 2.1, 7), color: trunk, position: [0.68, 5.0, 0.22], rotation: [0.15, 0, -0.46] },
    { geo: new THREE.CylinderGeometry(0.18, 0.27, 2.0, 7), color: trunk, position: [-0.64, 4.9, -0.26], rotation: [-0.2, 0, 0.44] },
  ]);

  // 7 顆大塊圓潤葉團（平滑法線＋大球體輪廓，呼應 target-style.png 與 target-climb.png）
  const canopyGeo = mergeColoredParts([
    { geo: new THREE.SphereGeometry(3.05, 14, 10), color: '#e6ebe3', position: [0.0, 7.2, 0.0], scale: [1.08, 0.94, 1.05] },
    { geo: new THREE.SphereGeometry(2.55, 14, 10), color: '#f4f7f0', position: [1.95, 6.75, 0.72], scale: [1.02, 0.92, 1.0] },
    { geo: new THREE.SphereGeometry(2.60, 14, 10), color: '#d7dfd4', position: [-1.92, 6.45, 0.80], scale: [1.05, 0.90, 0.96] },
    { geo: new THREE.SphereGeometry(2.40, 14, 10), color: '#cdd6cb', position: [0.55, 6.3, -2.05], scale: [1.0, 0.88, 1.06] },
    { geo: new THREE.SphereGeometry(2.30, 14, 10), color: '#e2e8df', position: [-1.55, 6.7, -1.55], scale: [0.98, 0.94, 1.02] },
    { geo: new THREE.SphereGeometry(2.20, 14, 10), color: '#f9fbf5', position: [0.42, 9.0, 0.36], scale: [1.12, 0.84, 1.08] },
    { geo: new THREE.SphereGeometry(1.85, 14, 10), color: '#ffffff', position: [-1.05, 8.65, 0.92], scale: [1.0, 0.86, 1.0] },
  ]);

  return { baseGeo, canopyGeo };
}

/** 根據 warmth (0..1) 回傳目標風格樹冠色（深淺綠為主，少量金黃、暖紅、柔粉） */
export function shadeTreeCanopyColor(warmth: number): THREE.Color {
  if (warmth > 0.93) return new THREE.Color('#e286a6'); // 櫻粉點綴
  if (warmth > 0.87) return new THREE.Color('#d46052'); // 暖紅點綴
  if (warmth > 0.77) return new THREE.Color('#d8ac42'); // 金黃點綴
  if (warmth > 0.54) return new THREE.Color('#74b54a'); // 亮草綠
  if (warmth > 0.28) return new THREE.Color('#539644'); // 飽滿中綠
  return new THREE.Color('#3f7c3c'); // 深翠綠
}

/**
 * 大塊低面數卡通樹（對齊 target-style.png）：
 * - 淺灰石材樹穴框＋低面數灌木底座
 * - 粗實深棕樹幹＋微外張分枝
 * - 7 顆大塊 IcosahedronGeometry(r, 1) 平面著色葉團疊成飽滿雕塑感樹冠
 */
export function createShadeTree() {
  const trunk = '#5a3b2c';
  const curb = '#d4cfc5';
  return mergeColoredParts([
    // 方形淺灰石材樹穴框與根部小灌木
    { geo: new THREE.BoxGeometry(2.3, 0.26, 2.3), color: curb, position: [0, 0.13, 0], flat: true },
    { geo: new THREE.IcosahedronGeometry(0.68, 1), color: '#4d963f', position: [0.65, 0.48, 0.45], scale: [1.1, 0.72, 1.0], flat: true },
    { geo: new THREE.IcosahedronGeometry(0.58, 1), color: '#65ad46', position: [-0.62, 0.44, -0.35], scale: [1.0, 0.7, 1.1], flat: true },
    // 粗實深棕樹幹與支幹
    { geo: new THREE.CylinderGeometry(0.30, 0.48, 4.9, 7), color: trunk, position: [0, 2.45, 0], flat: true },
    { geo: new THREE.CylinderGeometry(0.16, 0.24, 1.8, 6), color: trunk, position: [0.55, 4.45, 0.2], rotation: [0.15, 0, -0.45], flat: true },
    { geo: new THREE.CylinderGeometry(0.15, 0.23, 1.7, 6), color: trunk, position: [-0.52, 4.35, -0.25], rotation: [-0.2, 0, 0.42], flat: true },
    // 7 顆大塊低面數葉團（平面著色，深淺分層）
    { geo: new THREE.IcosahedronGeometry(2.45, 1), color: '#589e47', position: [0.0, 6.2, 0.0], scale: [1.08, 0.94, 1.05], flat: true },
    { geo: new THREE.IcosahedronGeometry(2.05, 1), color: '#72b64d', position: [1.55, 5.85, 0.55], scale: [1.02, 0.92, 1.0], flat: true },
    { geo: new THREE.IcosahedronGeometry(2.1, 1), color: '#4c8e42', position: [-1.55, 5.55, 0.65], scale: [1.05, 0.9, 0.96], flat: true },
    { geo: new THREE.IcosahedronGeometry(1.95, 1), color: '#45833e', position: [0.45, 5.4, -1.65], scale: [1.0, 0.88, 1.06], flat: true },
    { geo: new THREE.IcosahedronGeometry(1.85, 1), color: '#64ab4a', position: [-1.25, 5.75, -1.25], scale: [0.98, 0.94, 1.02], flat: true },
    { geo: new THREE.IcosahedronGeometry(1.75, 1), color: '#82c453', position: [0.35, 7.65, 0.3], scale: [1.12, 0.84, 1.08], flat: true },
    { geo: new THREE.IcosahedronGeometry(1.45, 1), color: '#94cf5c', position: [-0.85, 7.35, 0.75], scale: [1.0, 0.86, 1.0], flat: true },
  ]);
}
