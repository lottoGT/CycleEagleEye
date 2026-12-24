/**
 * 低多邊形卡通街景街道物件（花台灌木、木長椅、停放單車架、黃色計程車與小客車）：
 * - 全數為示意裝飾物件，僅放置於合法安全位置：
 *   1. 花台、長椅、停放單車：只放在非水域、非車道、非建物、非攝影機視線走廊的路旁空地（距路線 ≥ 6.8 m）；
 *   2. 計程車與小客車：只放在鄰近的 OSM 機動車道（residential/tertiary/secondary/primary）上，
 *      絕不站在自行車道、主路線（距路線 ≥ 9.5 m）、水面或建物內，並沿道路方向擺放。
 */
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
import type { vergePlan } from './verge.js';

export type LowpolyPropKind = 'planter' | 'bench' | 'bike_rack' | 'scooter_row' | 'taxi' | 'car';

export interface LowpolyPropPlacement {
  kind: LowpolyPropKind;
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
}

/** 淺灰石材花台＋多顆圓潤大塊灌木（對齊 target-style.png 左下角花台） */
export function createPlanterShrubGeo(): THREE.BufferGeometry {
  const stoneLight = '#dcd7cd';
  const stoneMid = '#beb9af';
  const soil = '#564436';
  return mergeColoredParts([
    // 花台主體與上緣收邊
    { geo: new THREE.BoxGeometry(3.2, 0.54, 1.35), color: stoneMid, position: [0, 0.27, 0], flat: true },
    { geo: new THREE.BoxGeometry(3.42, 0.14, 1.54), color: stoneLight, position: [0, 0.59, 0], flat: true },
    { geo: new THREE.BoxGeometry(2.96, 0.08, 1.12), color: soil, position: [0, 0.64, 0], flat: true },
    // 5 顆圓潤飽滿大塊灌木球（平滑明暗、團塊輪廓清楚）
    { geo: new THREE.SphereGeometry(0.72, 12, 9), color: '#4c9640', position: [-0.98, 1.02, 0.06], scale: [1.05, 0.85, 0.96] },
    { geo: new THREE.SphereGeometry(0.82, 12, 9), color: '#61ad47', position: [-0.25, 1.12, -0.05], scale: [1.08, 0.92, 1.02] },
    { geo: new THREE.SphereGeometry(0.74, 12, 9), color: '#74bf4e', position: [0.46, 1.06, 0.08], scale: [1.04, 0.86, 0.98] },
    { geo: new THREE.SphereGeometry(0.66, 12, 9), color: '#41863a', position: [1.08, 0.98, -0.04], scale: [1.02, 0.82, 0.96] },
    { geo: new THREE.SphereGeometry(0.56, 12, 9), color: '#7fc957', position: [0.08, 1.30, 0.12], scale: [1.0, 0.78, 0.95] },
  ]);
}

/** 木條＋深灰鑄鐵架公園長椅（正面朝 +Z） */
export function createBenchGeo(): THREE.BufferGeometry {
  const wood = '#a86e42';
  const woodDark = '#8e5a34';
  const iron = '#343e48';
  return mergeColoredParts([
    // 左右鐵架腳與扶手
    { geo: new THREE.BoxGeometry(0.1, 0.5, 0.56), color: iron, position: [-0.9, 0.25, 0], flat: true },
    { geo: new THREE.BoxGeometry(0.1, 0.5, 0.56), color: iron, position: [0.9, 0.25, 0], flat: true },
    { geo: new THREE.BoxGeometry(0.08, 0.52, 0.08), color: iron, position: [-0.9, 0.72, -0.24], rotation: [-0.18, 0, 0], flat: true },
    { geo: new THREE.BoxGeometry(0.08, 0.52, 0.08), color: iron, position: [0.9, 0.72, -0.24], rotation: [-0.18, 0, 0], flat: true },
    // 座面三條木板
    { geo: new THREE.BoxGeometry(2.15, 0.07, 0.15), color: wood, position: [0, 0.50, 0.17], flat: true },
    { geo: new THREE.BoxGeometry(2.15, 0.07, 0.15), color: woodDark, position: [0, 0.50, 0.0], flat: true },
    { geo: new THREE.BoxGeometry(2.15, 0.07, 0.15), color: wood, position: [0, 0.50, -0.17], flat: true },
    // 椅背兩條木板
    { geo: new THREE.BoxGeometry(2.15, 0.15, 0.07), color: wood, position: [0, 0.76, -0.25], rotation: [-0.18, 0, 0], flat: true },
    { geo: new THREE.BoxGeometry(2.15, 0.15, 0.07), color: woodDark, position: [0, 0.96, -0.29], rotation: [-0.18, 0, 0], flat: true },
  ]);
}

/** 路旁單車停車架＋兩台停放的低多邊形單車 */
export function createParkedBikesGeo(): THREE.BufferGeometry {
  const steel = '#5f6c78';
  const tire = '#2b343d';
  const frameA = '#2a858a';
  const frameB = '#d46346';
  const parts: Parameters<typeof mergeColoredParts>[0][number][] = [
    // 底座與三組 U 型車架
    { geo: new THREE.BoxGeometry(2.4, 0.07, 1.15), color: '#cfc9be', position: [0, 0.035, 0], flat: true },
  ];
  for (const rx of [-0.75, 0, 0.75]) {
    parts.push(
      { geo: new THREE.CylinderGeometry(0.035, 0.035, 0.72, 6), color: steel, position: [rx, 0.38, -0.22], flat: true },
      { geo: new THREE.CylinderGeometry(0.035, 0.035, 0.72, 6), color: steel, position: [rx, 0.38, 0.22], flat: true },
      { geo: new THREE.BoxGeometry(0.07, 0.07, 0.5), color: steel, position: [rx, 0.74, 0], flat: true },
    );
  }
  // 兩台停放單車
  const bikeConfigs = [
    { x: -0.45, color: frameA },
    { x: 0.45, color: frameB },
  ];
  for (const b of bikeConfigs) {
    parts.push(
      // 前後輪
      { geo: new THREE.TorusGeometry(0.32, 0.045, 6, 12), color: tire, position: [b.x, 0.36, -0.52], rotation: [0, Math.PI / 2, 0], flat: true },
      { geo: new THREE.TorusGeometry(0.32, 0.045, 6, 12), color: tire, position: [b.x, 0.36, 0.52], rotation: [0, Math.PI / 2, 0], flat: true },
      // 車架與手把、座墊
      { geo: new THREE.BoxGeometry(0.06, 0.07, 0.88), color: b.color, position: [b.x, 0.68, 0], flat: true },
      { geo: new THREE.BoxGeometry(0.06, 0.42, 0.06), color: b.color, position: [b.x, 0.56, -0.24], rotation: [-0.25, 0, 0], flat: true },
      { geo: new THREE.BoxGeometry(0.06, 0.46, 0.06), color: b.color, position: [b.x, 0.58, 0.36], rotation: [0.22, 0, 0], flat: true },
      { geo: new THREE.BoxGeometry(0.42, 0.05, 0.05), color: '#2b343d', position: [b.x, 0.84, 0.40], flat: true },
      { geo: new THREE.BoxGeometry(0.14, 0.06, 0.24), color: '#333b44', position: [b.x, 0.82, -0.28], flat: true },
    );
  }
  return mergeColoredParts(parts);
}

/** 台灣黃色計程車或俐落低多邊形小客車（車頭朝 +Z，比例對齊 target-style.png 右側黃色計程車） */
function createBoxyVehicleGeo(bodyColor: string, isTaxi: boolean): THREE.BufferGeometry {
  const glass = '#33485c';
  const bumper = '#cfd5dc';
  const tire = '#262f38';
  const hub = '#d8dee4';
  const parts: Parameters<typeof mergeColoredParts>[0][number][] = [
    // 車身下層與引擎蓋／後行李廂
    { geo: new THREE.BoxGeometry(1.86, 0.62, 4.35), color: bodyColor, position: [0, 0.58, 0], flat: true },
    // 前後保桿
    { geo: new THREE.BoxGeometry(1.90, 0.22, 0.20), color: bumper, position: [0, 0.38, 2.16], flat: true },
    { geo: new THREE.BoxGeometry(1.90, 0.22, 0.20), color: bumper, position: [0, 0.38, -2.16], flat: true },
    // 車艙（上層車頂與深藍灰窗帶）
    { geo: new THREE.BoxGeometry(1.68, 0.56, 2.25), color: glass, position: [0, 1.14, -0.08], flat: true },
    { geo: new THREE.BoxGeometry(1.72, 0.14, 2.18), color: bodyColor, position: [0, 1.44, -0.08], flat: true },
    // 車頭燈與車尾燈
    { geo: new THREE.BoxGeometry(0.36, 0.18, 0.08), color: '#fff7d2', position: [-0.62, 0.62, 2.18], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.18, 0.08), color: '#fff7d2', position: [0.62, 0.62, 2.18], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.18, 0.08), color: '#e54d42', position: [-0.62, 0.62, -2.18], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.18, 0.08), color: '#e54d42', position: [0.62, 0.62, -2.18], flat: true },
  ];

  // 計程車車頂燈箱
  if (isTaxi) {
    parts.push(
      { geo: new THREE.BoxGeometry(0.58, 0.22, 0.28), color: '#fff9e0', position: [0, 1.60, 0.05], flat: true },
      { geo: new THREE.BoxGeometry(0.42, 0.06, 0.30), color: '#2b343d', position: [0, 1.60, 0.05], flat: true },
    );
  }

  // 四個車輪與輪圈
  const wheels: [number, number][] = [
    [-0.90, 1.28],
    [0.90, 1.28],
    [-0.90, -1.28],
    [0.90, -1.28],
  ];
  for (const [wx, wz] of wheels) {
    parts.push(
      { geo: new THREE.CylinderGeometry(0.34, 0.34, 0.24, 10), color: tire, position: [wx, 0.34, wz], rotation: [0, 0, Math.PI / 2], flat: true },
      { geo: new THREE.CylinderGeometry(0.18, 0.18, 0.26, 8), color: hub, position: [wx, 0.34, wz], rotation: [0, 0, Math.PI / 2], flat: true },
    );
  }

  return mergeColoredParts(parts);
}

/** 台灣街邊停放機車排（3 台不同顏色低多邊形停放機車，填補市區空地與路邊停車格） */
export function createParkedScooterRowGeo(): THREE.BufferGeometry {
  const tire = '#262f38';
  const seat = '#2e3640';
  const chrome = '#cdd5de';
  const colors = ['#d95c50', '#488cb4', '#eef1f5'];
  const parts: Parameters<typeof mergeColoredParts>[0][number][] = [
    // 淺灰停車格白線底墊
    { geo: new THREE.BoxGeometry(3.2, 0.05, 2.2), color: '#d5d0c6', position: [0, 0.025, 0], flat: true },
  ];
  for (let i = 0; i < 3; i++) {
    const sx = (i - 1) * 1.02;
    const c = colors[i]!;
    parts.push(
      { geo: new THREE.CylinderGeometry(0.22, 0.22, 0.14, 8), color: tire, position: [sx, 0.24, 0.56], rotation: [0, 0, Math.PI / 2], flat: true },
      { geo: new THREE.CylinderGeometry(0.22, 0.22, 0.14, 8), color: tire, position: [sx, 0.24, -0.52], rotation: [0, 0, Math.PI / 2], flat: true },
      { geo: new THREE.BoxGeometry(0.56, 0.34, 1.38), color: c, position: [sx, 0.50, -0.02], flat: true },
      { geo: new THREE.BoxGeometry(0.52, 0.52, 0.34), color: c, position: [sx, 0.78, 0.48], flat: true },
      { geo: new THREE.BoxGeometry(0.42, 0.14, 0.72), color: seat, position: [sx, 0.74, -0.20], flat: true },
      { geo: new THREE.BoxGeometry(0.62, 0.08, 0.10), color: chrome, position: [sx, 1.04, 0.46], flat: true },
    );
  }
  return mergeColoredParts(parts);
}

export function createTaxiGeo(): THREE.BufferGeometry {
  return createBoxyVehicleGeo('#efc02e', true);
}

export function createCompactCarGeo(): THREE.BufferGeometry {
  return createBoxyVehicleGeo('#e8edf2', false);
}

/**
 * 確定性規劃街景裝飾物件：
 * - 花台灌木、木長椅、停放單車放於乾淨人行道／路肩
 * - 黃色計程車與小客車僅放於鄰近的 OSM 機動車道上，避開主路線與水域
 */
export function planLowpolyStreetProps(
  index: MapWorldIndex,
  scene: AdaptedPaintedScene,
  plan: RoadsidePlan,
  cameras: readonly PaintedCameraFrame[],
  verge: ReturnType<typeof vergePlan> | null,
  mountainWeightAtDist?: (distM: number) => number,
  sightline?: SightlineIndex,
): Map<string, LowpolyPropPlacement[]> {
  const byTile = new Map<string, LowpolyPropPlacement[]>();
  if (!index.roads.length) return byTile;

  const grids = new Map<string, Uint8Array>();
  const n = 256;
  const cell = index.tileSize / n;
  const land = (x: number, z: number) => {
    const { ix, iz } = tileOf(x, z, index.tileSize);
    const key = tileId(ix, iz);
    let grid = grids.get(key);
    if (!grid) {
      grid = buildTileClassGrid(index, ix, iz, n);
      grids.set(key, grid);
    }
    const gx = Math.max(0, Math.min(n - 1, Math.floor((x - ix * index.tileSize) / cell)));
    const gz = Math.max(0, Math.min(n - 1, Math.floor((z - iz * index.tileSize) / cell)));
    return grid[gz * n + gx]!;
  };

  const blockedSidewalk = (x: number, z: number) => {
    const c = land(x, z);
    if (
      c === TILE_CLASS.water ||
      c === TILE_CLASS.road ||
      c === TILE_CLASS.building ||
      c === TILE_CLASS.forest ||
      plan.occupied(x, z)
    ) {
      return true;
    }
    for (const [dx, dz] of [[0.85, 0], [-0.85, 0], [0, 0.85], [0, -0.85]] as const) {
      const nc = land(x + dx, z + dz);
      if (
        nc === TILE_CLASS.water ||
        nc === TILE_CLASS.road ||
        nc === TILE_CLASS.building ||
        nc === TILE_CLASS.forest
      ) {
        return true;
      }
    }
    return false;
  };

  const inShot = verge?.inShot ?? trackingCorridor(cameras);
  const placedSidewalk: Array<{ x: number; z: number }> = [];
  const nearVerge = (x: number, z: number) => {
    const { ix, iz } = tileOf(x, z, index.tileSize);
    const list = verge?.items.get(tileId(ix, iz));
    if (list?.some((v) => (x - v.x) ** 2 + (z - v.z) ** 2 < 3.4 ** 2)) return true;
    return placedSidewalk.some((p) => (x - p.x) ** 2 + (z - p.z) ** 2 < 3.8 ** 2);
  };

  const pushItem = (item: LowpolyPropPlacement) => {
    const { ix, iz } = tileOf(item.x, item.z, index.tileSize);
    const key = tileId(ix, iz);
    const list = byTile.get(key) ?? [];
    list.push(item);
    byTile.set(key, list);
  };

  // 收集鏡頭會經過的路線里程區段
  const activeSteps = new Set<number>();
  const activeRoutePts: Array<{ x: number; z: number }> = [];
  for (const camera of cameras) {
    const r = camera.trackingRiders?.find((rd) => rd.id === camera.subjectId);
    const distM = r?.distM ?? camera.pelotonDistM;
    if (!Number.isFinite(distM)) continue;
    for (let s = Math.floor(distM / 10) - 12; s <= Math.ceil(distM / 10) + 14; s++) {
      activeSteps.add(s);
    }
  }

  // 1. 路旁花台灌木、木長椅、停放單車與台灣街邊機車排（僅市區／平地路段，絕不出現於山路草坡或高海拔）
  const sidewalkCycle: readonly LowpolyPropKind[] = ['planter', 'scooter_row', 'bench', 'planter', 'bike_rack', 'scooter_row'];
  for (const step of activeSteps) {
    const dist = step * 10 + 4;
    if (dist < 16 || dist > scene.totalRouteDistM - 16) continue;
    if (mountainWeightAtDist && mountainWeightAtDist(dist) >= 0.20) continue;
    const p = sampleRouteAtDistance(scene.route, dist, 3);
    if (p.eleM >= 2500) continue;
    activeRoutePts.push({ x: p.x, z: p.z });

    const kind = sidewalkCycle[((step % sidewalkCycle.length) + sidewalkCycle.length) % sidewalkCycle.length]!;
    const preferredSide = step % 2 === 0 ? 1 : -1;
    // 雙側皆嘗試放人行道花台／長椅／單車架／停放機車排（涵蓋 7.6–36 m 市區空地），嚴格避開鏡頭視線
    const candidateOffsets = [7.6, 9.6, 13.5, 19.0, 25.0, 31.0, 36.0];
    for (const side of [preferredSide, -preferredSide] as const) {
      const sideKind =
        side === preferredSide
          ? kind
          : sidewalkCycle[(((step + 2) % sidewalkCycle.length) + sidewalkCycle.length) % sidewalkCycle.length]!;
      for (const rOff of candidateOffsets) {
        const offset = side * rOff;
        const x = p.x + offset * p.rx;
        const z = p.z + offset * p.rz;
        const y = plan.heights.carvedAt(x, z);
        const scale = sideKind === 'planter' ? 0.78 + 0.14 * hash2D(step * side, 31) : 1.0;
        const blocksCam = sightline
          ? sightline.occludes(
              x,
              y,
              z,
              sideKind === 'planter' ? 2.15 * scale : sideKind === 'scooter_row' ? 2.0 : 1.4,
              sideKind === 'planter' ? 2.05 * scale : 1.35,
            )
          : inShot(x, z);
        if (
          plan.heights.distToRouteSq(x, z) < 7.2 ** 2 ||
          inShot(x, z) ||
          blockedSidewalk(x, z) ||
          blocksCam ||
          nearVerge(x, z)
        ) {
          continue;
        }
        // 朝向道路（長椅正面面向車道，花台與停放機車排沿道路排列）
        const rotY = Math.atan2(-offset * p.rx, -offset * p.rz);
        pushItem({ kind: sideKind, x, y, z, rotY, scale });
        placedSidewalk.push({ x, z });
        break;
      }
    }
  }

  // 車輛已改由 PaintedTraffic（動態五車種＋車輪轉動＋違規行為）統一管理，
  // 此處僅保留人行道靜態街道物件（花台灌木、木長椅、停放單車架），避免重疊。
  return byTile;
}
