/**
 * 紀念影片手繪風：沿海特色（風力發電機、魚塭＋打氣水車、七股鹽山、木麻黃防風林）純函式與幾何。
 *
 * 原則：
 * - 風車（wind_turbine）、魚塭（aquaculture）、鹽山（salt_pile）嚴格依 `adapted.features` 真實位置擺放；
 *   沒有對應 feature 時回傳空陣列，絕不造假。
 * - 防風林木麻黃（casuarina）依 `adapted.zones` 為 `coast` 時替換路旁樹種，不需要新 feature kind。
 */
import type { RecapZoneKind, RecapZoneSpan } from '@cgel/shared';
import * as THREE from 'three';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance, sampleTerrainHeight } from '../toon/routeMath.js';
import type { ToonTerrainGrid } from '../toon/types.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import { mergeColoredParts, type ColoredPart } from './streetFurniture.js';

export interface WindTurbinePlacement {
  id: string;
  x: number;
  y: number;
  z: number;
  hubHeightM: number;
  yaw: number;
  spinPhase: number;
  spinSpeed: number;
}

export interface AeratorPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  phase: number;
}

export interface AquaculturePlacement {
  id: string;
  x: number;
  y: number;
  z: number;
  widthM: number;
  depthM: number;
  yaw: number;
  aerators: AeratorPlacement[];
}

export interface SaltPilePlacement {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  heightM: number;
  radiusM: number;
  yaw: number;
}

export interface CoastalFeaturePlacements {
  windTurbines: WindTurbinePlacement[];
  aquacultures: AquaculturePlacement[];
  saltPiles: SaltPilePlacement[];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function sampleBestTerrainY(
  adapted: Pick<AdaptedPaintedScene, 'nearTerrain' | 'midTerrain' | 'farTerrain'>,
  x: number,
  z: number,
): number {
  const inside = (g: ToonTerrainGrid | null) =>
    g !== null && x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ;
  if (inside(adapted.nearTerrain)) return sampleTerrainHeight(adapted.nearTerrain, x, z);
  if (inside(adapted.midTerrain)) return sampleTerrainHeight(adapted.midTerrain!, x, z);
  if (inside(adapted.farTerrain)) return sampleTerrainHeight(adapted.farTerrain!, x, z);
  return sampleTerrainHeight(adapted.nearTerrain, x, z);
}

/** 依里程查詢該處所屬地區分類（mountain / urban / plain / coast），查不到回 null */
export function zoneAtRouteDist(zones: readonly RecapZoneSpan[], distM: number): RecapZoneKind | null {
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i]!;
    if (distM >= z.fromDistM && distM <= z.toDistM) return z.zone;
  }
  return null;
}

/**
 * 查詢局部 (x, z) 座標最鄰近路線段的地區分類（供樹木判斷是否在海岸防風林帶）。
 */
export function zoneAtLocalXZ(
  denseRoute: ReadonlyArray<{ x: number; z: number; distM: number }>,
  zones: readonly RecapZoneSpan[],
  x: number,
  z: number,
  maxDistM = 400,
): RecapZoneKind | null {
  if (zones.length === 0 || denseRoute.length === 0) return null;
  let bestSq = maxDistM * maxDistM;
  let bestDistM = -1;
  for (let i = 0; i < denseRoute.length; i++) {
    const p = denseRoute[i]!;
    const dSq = (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z);
    if (dSq < bestSq) {
      bestSq = dSq;
      bestDistM = p.distM;
    }
  }
  return bestDistM >= 0 ? zoneAtRouteDist(zones, bestDistM) : null;
}

/**
 * 從 `adapted.features` 抽取沿海真實物件擺放位置（固定種子可重現）。
 * 若場景中沒有對應 kind 的 OSM／地標資料，回傳空陣列，不補假物件。
 */
export function extractCoastalFeaturePlacements(
  adapted: Pick<
    AdaptedPaintedScene,
    | 'features'
    | 'route'
    | 'totalRouteDistM'
    | 'originLat'
    | 'originLng'
    | 'metersPerDegLat'
    | 'metersPerDegLng'
    | 'nearTerrain'
    | 'midTerrain'
    | 'farTerrain'
  >,
  seed = 202612221,
): CoastalFeaturePlacements {
  const windTurbines: WindTurbinePlacement[] = [];
  const aquacultures: AquaculturePlacement[] = [];
  const saltPiles: SaltPilePlacement[] = [];
  const rng = createRng(seed);

  for (let i = 0; i < adapted.features.length; i++) {
    const feat = adapted.features[i]!;
    if (feat.kind !== 'wind_turbine' && feat.kind !== 'aquaculture' && feat.kind !== 'salt_pile') {
      continue;
    }

    const rawX = (feat.lng - adapted.originLng) * adapted.metersPerDegLng;
    const rawZ = -(feat.lat - adapted.originLat) * adapted.metersPerDegLat;
    const distM = clamp(feat.distM, 0, adapted.totalRouteDistM);
    const routeSample =
      adapted.route.length >= 2
        ? sampleRouteAtDistance(adapted.route, distM, PAINTED_ROUTE_TANGENT_WINDOW_M)
        : null;

    if (feat.kind === 'wind_turbine') {
      const y = sampleBestTerrainY(adapted, rawX, rawZ);
      const hubHeightM = clamp(feat.heightM ?? 64, 36, 96);
      // 迎著海風略帶一致性朝向，加些許微偏更自然
      const yaw = (routeSample ? routeSample.yaw + Math.PI * 0.35 : 0.6) + (rng() - 0.5) * 0.35;
      windTurbines.push({
        id: `wt-${i}`,
        x: rawX,
        y,
        z: rawZ,
        hubHeightM,
        yaw,
        spinPhase: rng() * Math.PI * 2,
        spinSpeed: 1.15 + rng() * 0.45,
      });
    } else if (feat.kind === 'aquaculture') {
      const widthM = 34 + rng() * 20;
      const depthM = 24 + rng() * 14;
      let x = rawX;
      let z = rawZ;

      // 避免魚塭池岸壓到路面：中心至少離路線半池寬 + 路半寬 + 5 m
      const minClear = PAINTED_ROAD_HALF_WIDTH_M + Math.max(widthM, depthM) * 0.52 + 5;
      if (routeSample && Math.abs(feat.sideM) < minClear) {
        const sideSign = feat.sideM < 0 ? -1 : 1;
        const push = minClear - Math.abs(feat.sideM);
        x += routeSample.rx * sideSign * push;
        z += routeSample.rz * sideSign * push;
      }

      const y = sampleBestTerrainY(adapted, x, z);
      const yaw = (routeSample ? routeSample.yaw : 0) + (rng() - 0.5) * 0.14;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      // 每口魚塭放 1–2 台打氣水車（偏向靠近路線側，鏡頭容易看到白浪與橘黃水輪）
      const aeratorCount = widthM > 42 ? 2 : 1;
      const aerators: AeratorPlacement[] = [];
      for (let a = 0; a < aeratorCount; a++) {
        const localX = aeratorCount === 2 ? (a === 0 ? -widthM * 0.22 : widthM * 0.22) : (rng() - 0.5) * 6;
        const localZ = (rng() - 0.5) * depthM * 0.34;
        const wx = x + localX * cosY + localZ * sinY;
        const wz = z - localX * sinY + localZ * cosY;
        aerators.push({
          x: wx,
          y: y + 0.62,
          z: wz,
          yaw: yaw + (a % 2 === 0 ? 0.35 : -0.35),
          phase: rng() * Math.PI * 2,
        });
      }

      aquacultures.push({
        id: `aqua-${i}`,
        x,
        y,
        z,
        widthM,
        depthM,
        yaw,
        aerators,
      });
    } else if (feat.kind === 'salt_pile') {
      const y = sampleBestTerrainY(adapted, rawX, rawZ);
      const heightM = clamp(feat.heightM ?? 20, 14, 34);
      const radiusM = heightM * 1.95;
      // 讓鹽山木棧階梯大致面向路線方向
      const yaw = routeSample
        ? Math.atan2(routeSample.x - rawX, routeSample.z - rawZ)
        : 0;
      saltPiles.push({
        id: `salt-${i}`,
        name: feat.name?.trim() || '七股鹽山',
        x: rawX,
        y,
        z: rawZ,
        heightM,
        radiusM,
        yaw,
      });
    }
  }

  return { windTurbines, aquacultures, saltPiles };
}

// ───────────────────────── 低多邊形手繪幾何建構 ─────────────────────────

/** 風力發電機塔架＋機艙（參考輪轂高度 60 m，原點在塔底） */
export function createWindTurbineTowerGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // 水泥基礎座
    { geo: new THREE.CylinderGeometry(3.4, 4.2, 2.2, 8), color: '#c8c3b8', position: [0, 1.1, 0] },
    // 錐形白色塔柱
    { geo: new THREE.CylinderGeometry(1.15, 2.45, 58, 10), color: '#f5f4ef', position: [0, 31, 0] },
    // 沿海警示橘紅環帶（讓白色塔柱在晴空或薄霧中更有層次）
    { geo: new THREE.CylinderGeometry(1.48, 1.56, 3.2, 10), color: '#e05a47', position: [0, 46, 0] },
    // 機艙（朝 +Z 方向裝葉片）
    { geo: new THREE.BoxGeometry(3.2, 3.4, 7.6), color: '#f2f0ea', position: [0, 60.2, -0.8] },
    { geo: new THREE.CylinderGeometry(1.65, 1.65, 3.4, 8), color: '#e5e2d9', position: [0, 60.2, -4.4], rotation: [Math.PI / 2, 0, 0] },
    // 輪轂鼻錐
    { geo: new THREE.ConeGeometry(1.55, 3.6, 8), color: '#ffffff', position: [0, 60.2, 4.6], rotation: [Math.PI / 2, 0, 0] },
  ]);
}

/** 風力發電機三葉轉子（原點在輪轂中心，繞 Z 軸旋轉，參考葉片長 25 m） */
export function createWindTurbineRotorGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  for (let b = 0; b < 3; b++) {
    const ang = (b * Math.PI * 2) / 3;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    // 主葉片（由輪轂向外漸細）
    const midR = 11.5;
    parts.push({
      geo: new THREE.BoxGeometry(1.45, 21.5, 0.42),
      color: '#f8f8f5',
      position: [-sin * midR, cos * midR, 0],
      rotation: [0, 0, ang],
    });
    // 葉尖橘紅警示塗裝
    const tipR = 23.6;
    parts.push({
      geo: new THREE.BoxGeometry(0.92, 4.2, 0.36),
      color: '#e05a47',
      position: [-sin * tipR, cos * tipR, 0],
      rotation: [0, 0, ang],
    });
  }
  return mergeColoredParts(parts);
}

/** 魚塭池體＋泥岸＋水面（標準化 1×1 佔地，以 instance scale `[widthM, 1, depthM]` 縮放） */
export function createAquaculturePondGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // 淺土色魚塭泥堤底座
    { geo: new THREE.BoxGeometry(1.06, 0.8, 1.06), color: '#8f7d63', position: [0, 0.15, 0] },
    // 四週泥岸邊堤（凸出水面形成魚塭格）
    { geo: new THREE.BoxGeometry(1.06, 0.55, 0.08), color: '#9c8a6e', position: [0, 0.62, 0.49] },
    { geo: new THREE.BoxGeometry(1.06, 0.55, 0.08), color: '#9c8a6e', position: [0, 0.62, -0.49] },
    { geo: new THREE.BoxGeometry(0.08, 0.55, 0.94), color: '#9c8a6e', position: [0.49, 0.62, 0] },
    { geo: new THREE.BoxGeometry(0.08, 0.55, 0.94), color: '#9c8a6e', position: [-0.49, 0.62, 0] },
    // 藍綠水面主體（外圈稍深、中央微亮帶水光層次）
    { geo: new THREE.BoxGeometry(0.92, 0.18, 0.92), color: '#2d7f9d', position: [0, 0.54, 0] },
    { geo: new THREE.BoxGeometry(0.76, 0.06, 0.76), color: '#45a2bd', position: [0, 0.62, 0] },
  ]);
}

/** 打氣水車浮筒與馬達座（靜止主體，尺寸約 3.4 × 2.8 m，空拍清晰可辨） */
export function createAeratorBodyGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // 左右黃色浮筒
    { geo: new THREE.CylinderGeometry(0.32, 0.32, 3.2, 7), color: '#f59e0b', position: [-1.15, 0.12, 0], rotation: [Math.PI / 2, 0, 0] },
    { geo: new THREE.CylinderGeometry(0.32, 0.32, 3.2, 7), color: '#f59e0b', position: [1.15, 0.12, 0], rotation: [Math.PI / 2, 0, 0] },
    // 中央支架與馬達罩
    { geo: new THREE.BoxGeometry(2.6, 0.16, 0.48), color: '#cbd5e1', position: [0, 0.42, 0] },
    { geo: new THREE.BoxGeometry(0.95, 0.65, 1.05), color: '#334155', position: [0, 0.75, 0] },
    { geo: new THREE.BoxGeometry(0.7, 0.14, 0.7), color: '#f8fafc', position: [0, 1.12, 0] },
  ]);
}

/** 打氣水車旋轉葉輪（繞 X 軸轉動） */
export function createAeratorWheelGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  for (const sideX of [-1.75, 1.75]) {
    // 傳動軸
    parts.push({
      geo: new THREE.CylinderGeometry(0.1, 0.1, 0.95, 6),
      color: '#94a3b8',
      position: [sideX * 0.75, 0, 0],
      rotation: [0, 0, Math.PI / 2],
    });
    // 6 片橘黃色拍水葉板
    for (let k = 0; k < 6; k++) {
      const ang = (k * Math.PI) / 3;
      parts.push({
        geo: new THREE.BoxGeometry(0.55, 1.45, 0.12),
        color: k % 2 === 0 ? '#fb923c' : '#facc15',
        position: [sideX, 0, 0],
        rotation: [ang, 0, 0],
      });
    }
  }
  return mergeColoredParts(parts);
}

/** 打氣水車激起的白色水花圈（隨時間脈動縮放） */
export function createAeratorSplashGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.TorusGeometry(1.55, 0.24, 5, 14), color: '#e6f7ff', position: [-1.75, 0.05, 0], rotation: [Math.PI / 2, 0, 0] },
    { geo: new THREE.TorusGeometry(1.55, 0.24, 5, 14), color: '#e6f7ff', position: [1.75, 0.05, 0], rotation: [Math.PI / 2, 0, 0] },
    { geo: new THREE.SphereGeometry(0.45, 6, 5), color: '#ffffff', position: [-1.75, 0.35, 0.65] },
    { geo: new THREE.SphereGeometry(0.42, 6, 5), color: '#ffffff', position: [1.75, 0.38, -0.55] },
  ]);
}

/**
 * 七股鹽山低多邊形手繪造型（參考高 20 m、底半徑 38 m；以 `[radiusM/38, heightM/20, radiusM/38]` 縮放）。
 * 雪白鹽晶階梯山體＋溫暖木棧步道＋山頂小觀景台，無任何品牌字樣。
 */
export function createSaltPileGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // 鹽灘淺白底盤
    { geo: new THREE.CylinderGeometry(36, 40, 1.4, 12), color: '#dce8f2', position: [0, 0.7, 0] },
    // 下層主鹽堆（略帶淡海藍陰影面）
    { geo: new THREE.CylinderGeometry(18, 35, 9.5, 9), color: '#eef5fb', position: [0, 5.8, 0] },
    // 中層鹽峰
    { geo: new THREE.CylinderGeometry(8.5, 19, 7.2, 8), color: '#f8fbff', position: [0.8, 13.6, -0.6] },
    // 頂部雪白結晶尖頂（雙峰感更貼近七股鹽山剪影）
    { geo: new THREE.ConeGeometry(9.2, 5.6, 7), color: '#ffffff', position: [0.8, 19.6, -0.6] },
    { geo: new THREE.ConeGeometry(11.5, 9.5, 7), color: '#f3f8fd', position: [-11, 10.5, 6] },
    { geo: new THREE.ConeGeometry(10.0, 8.2, 7), color: '#edf4fa', position: [12, 9.8, 5] },
    // 面向道路（+Z）的暖木色登山階梯（分段鋪上山坡）
    { geo: new THREE.BoxGeometry(3.2, 0.55, 12), color: '#a07148', position: [0, 3.6, 26], rotation: [-0.36, 0, 0] },
    { geo: new THREE.BoxGeometry(3.0, 0.55, 13), color: '#a07148', position: [0.3, 9.8, 16.5], rotation: [-0.48, 0, 0] },
    { geo: new THREE.BoxGeometry(2.6, 0.55, 10), color: '#a07148', position: [0.6, 15.8, 8.2], rotation: [-0.52, 0, 0] },
    // 山頂小木觀景平台與紅白小旗標（純裝飾無商標）
    { geo: new THREE.BoxGeometry(5.2, 0.6, 4.4), color: '#8f603a', position: [0.8, 21.8, -0.6] },
    { geo: new THREE.CylinderGeometry(0.16, 0.2, 4.2, 5), color: '#785032', position: [2.6, 24.0, -0.6] },
    { geo: new THREE.ConeGeometry(0.95, 2.2, 3), color: '#ef4444', position: [3.6, 25.3, -0.6], rotation: [0, 0, -Math.PI / 2] },
  ]);
}

/** 沿海防風林：木麻黃（Casuarina）瘦高微傾樹幹＋分層針葉羽冠，和山區圓葉樹清楚區隔 */
export function createCasuarinaGeometries(): {
  trunkGeo: THREE.BufferGeometry;
  foliageGeo: THREE.BufferGeometry;
} {
  const trunkGeo = mergeColoredParts([
    // 略微迎風傾斜的瘦高灰褐樹幹
    { geo: new THREE.CylinderGeometry(0.18, 0.36, 7.6, 6), color: '#6f5e4e', position: [0.22, 3.8, 0], rotation: [0, 0, -0.06] },
    { geo: new THREE.CylinderGeometry(0.1, 0.16, 2.8, 5), color: '#6f5e4e', position: [-0.45, 5.2, 0.15], rotation: [0.1, 0, 0.35] },
    { geo: new THREE.CylinderGeometry(0.1, 0.15, 2.5, 5), color: '#6f5e4e', position: [0.85, 6.0, -0.1], rotation: [-0.08, 0, -0.32] },
  ]);

  // 針葉羽狀分層樹冠（白色頂點色，搭配 instanceColor 呈現帶灰綠的海濱松針色系）
  const foliageGeo = mergeColoredParts([
    { geo: new THREE.ConeGeometry(2.15, 3.6, 7), color: '#ffffff', position: [0.15, 5.2, 0] },
    { geo: new THREE.ConeGeometry(1.85, 3.8, 7), color: '#ffffff', position: [0.32, 7.4, 0.08] },
    { geo: new THREE.ConeGeometry(1.35, 3.4, 6), color: '#ffffff', position: [0.46, 9.6, -0.05] },
    { geo: new THREE.ConeGeometry(1.15, 2.2, 6), color: '#ffffff', position: [-0.95, 6.1, 0.25], rotation: [0, 0, 0.22] },
    { geo: new THREE.ConeGeometry(1.05, 2.1, 6), color: '#ffffff', position: [1.2, 6.9, -0.18], rotation: [0, 0, -0.2] },
  ]);

  return { trunkGeo, foliageGeo };
}

/** 沿海木麻黃葉色盤（偏海風灰綠／深松針綠） */
export const CASUARINA_GREENS = ['#456b50', '#3b5c47', '#567a5c', '#335241', '#5f8262'] as const;
