/**
 * 山路風格判斷與地形邊坡分析（純函式，不可寫死路線名稱）：
 * - 依 OSM 建築密度、土地分區（zones）與地形坡度／橫向落差自動計算每段路的 mountainWeight (0..1)，平順過渡；
 * - 依實際地形高度判定上坡側（擋土牆＋牆頂垂掛植物）與下坡側（金屬護欄＋反光片），絕不擺反；
 * - 生成山坡圓團樹叢、灌木、芒草、小花與擋土牆／護欄分段資料（全為固定種子確定性計算）。
 */
import type { MapWorldIndex } from '../map3d/world.js';
import { hash2D } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonRoutePoint } from '../toon/types.js';
import {
  PAINTED_ALPINE_ELEVATION_M,
  PAINTED_ROAD_ELEVATION_OFFSET_M,
  PAINTED_ROAD_HALF_WIDTH_M,
  PAINTED_ROUTE_TANGENT_WINDOW_M,
} from './constants.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import type { SightlineIndex } from './visibilityCheck.js';

export const ALPINE_ELEVATION_M = PAINTED_ALPINE_ELEVATION_M;

export interface MountainSideClassification {
  /** 地勢較高的一側（+1 右側、-1 左側）：放擋土牆與垂掛植物 */
  uphillSide: 1 | -1;
  /** 地勢較低的一側（+1 右側、-1 左側）：放金屬護欄與反光片 */
  downhillSide: 1 | -1;
  /** 左右兩側地形高度差絕對值（公尺） */
  crossDropM: number;
  /** 上坡側高出路面的平均高度（公尺，供決定擋土牆高度） */
  uphillBankM: number;
}

export interface MountainSegmentSample {
  distM: number;
  x: number;
  y: number;
  z: number;
  eleM: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  yaw: number;
  pitch: number;
  mountainWeight: number;
  uphillSide: 1 | -1;
  downhillSide: 1 | -1;
  uphillBankM: number;
  stoneStyle: boolean;
}

export interface MountainDecorItem {
  kind: 'bush_mound' | 'miscanthus' | 'wildflower' | 'hill_tree' | 'wall_vine';
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  tint: number;
  /** 高山林線以上玉山箭竹草坡（改用橄欖黃綠箭竹色調） */
  alpine?: boolean;
}

export interface MountainRoadPlan {
  hasMountain: boolean;
  /** 路線是否進入高海拔（>= 2800 m）高山箭竹帶 */
  isAlpine: boolean;
  /** 每 3.2 m 取樣點，供建置護欄、擋土牆與垂掛植物 */
  samples: MountainSegmentSample[];
  /** 查詢任一里程的山路權重 0..1（供路面黃色中線與水溝蓋板平滑過渡） */
  weightAtDist: (distM: number) => number;
  /** 山路靠下坡谷側 20 m 內不放高大 OSM 林地樹，留出看遠山與天空的視野 */
  clearForMountainSky: (x: number, z: number) => boolean;
  /** 山坡圓團樹叢、芒草、小花、牆頂垂掛植物 */
  decor: MountainDecorItem[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * 依地形左右高度判定上坡側與下坡側（不可擺反）：
 * 在路中心左右 9 m 與 15 m 處取樣地形高度，較高側為上坡（擋土牆），較低側為下坡（護欄）。
 */
export function classifyRoadSides(
  route: readonly ToonRoutePoint[],
  distM: number,
  heightAt: (x: number, z: number) => number,
): MountainSideClassification {
  const s = sampleRouteAtDistance(route, distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
  const hRight =
    0.5 *
    (heightAt(s.x + s.rx * 9, s.z + s.rz * 9) + heightAt(s.x + s.rx * 15, s.z + s.rz * 15));
  const hLeft =
    0.5 *
    (heightAt(s.x - s.rx * 9, s.z - s.rz * 9) + heightAt(s.x - s.rx * 15, s.z - s.rz * 15));
  const uphillSide: 1 | -1 = hRight >= hLeft ? 1 : -1;
  const downhillSide: 1 | -1 = uphillSide === 1 ? -1 : 1;
  const highY = Math.max(hRight, hLeft);
  const crossDropM = Math.abs(hRight - hLeft);
  const uphillBankM = Math.max(0, highY - s.y);
  return { uphillSide, downhillSide, crossDropM, uphillBankM };
}

/**
 * 計算沿路線每段屬於「山路風格」的權重（0 = 市區／平地，1 = 山路），
 * 綜合土地分區（zones）、OSM 建築密度與地形坡度／橫向落差，並做約 80 m 平滑濾波。
 */
export function buildMountainRoadPlan(
  adapted: AdaptedPaintedScene,
  mapIndex: MapWorldIndex | null,
  heightAt: (x: number, z: number) => number,
  inShot?: (x: number, z: number) => boolean,
  sightline?: SightlineIndex,
): MountainRoadPlan {
  const totalDist = adapted.totalRouteDistM;
  if (totalDist < 10 || adapted.route.length < 2) {
    return { hasMountain: false, isAlpine: false, samples: [], weightAtDist: () => 0, clearForMountainSky: () => false, decor: [] };
  }

  const forestAreas = mapIndex?.areas.filter((a) => a.kind === 'forest') ?? [];

  const stepM = 3.2;
  const count = Math.max(2, Math.floor(totalDist / stepM) + 1);
  const rawWeights = new Float32Array(count);
  const sidesList: MountainSideClassification[] = [];
  const routeSamples: ReturnType<typeof sampleRouteAtDistance>[] = [];
  let maxEleM = -Infinity;

  for (let i = 0; i < count; i++) {
    const d = Math.min(totalDist, i * stepM);
    const s = sampleRouteAtDistance(adapted.route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
    routeSamples.push(s);
    if (s.eleM > maxEleM) maxEleM = s.eleM;
    const sides = classifyRoadSides(adapted.route, d, heightAt);
    sidesList.push(sides);

    // 1. 土地分區訊號
    const zone = adapted.zones.find((z) => z.fromDistM <= d && d < z.toDistM)?.zone;
    let score = zone === 'mountain' ? 0.85 : zone === 'urban' ? -0.4 : 0;

    // 2. 周邊 OSM 建築密度與林地覆蓋訊號（避免山路起點或小聚落因 zones 標 plain 而誤判為平地市區）
    let nearBuildings = 0;
    if (mapIndex?.buildings.length) {
      for (const b of mapIndex.buildings) {
        if (Math.abs(b.cx - s.x) < 90 && Math.abs(b.cz - s.z) < 90) {
          nearBuildings++;
          if (nearBuildings >= 14) break;
        }
      }
      if (nearBuildings >= 10) score -= 0.75;
      else if (nearBuildings >= 6 && s.eleM < 180) score -= 0.75;
      else if (nearBuildings >= 3 && s.eleM < 180) score -= 0.25;
      else if (nearBuildings <= 2) score += 0.22;
    }
    let nearForest = false;
    if (forestAreas.length > 0 && nearBuildings < 12) {
      for (const fa of forestAreas) {
        if (s.x >= fa.minX - 75 && s.x <= fa.maxX + 75 && s.z >= fa.minZ - 75 && s.z <= fa.maxZ + 75) {
          nearForest = true;
          break;
        }
      }
      if (nearForest) score += nearBuildings <= 3 ? 0.55 : 0.35;
    }

    // 3. 道路坡度、海拔與地形橫向落差訊號（山腰爬坡與高山稜線特徵）
    const gradeAbs = Math.abs(s.gradePct);
    if (gradeAbs >= 2.6) score += clamp((gradeAbs - 2.0) * 0.17, 0, 0.55);
    if (sides.crossDropM >= 1.2) score += clamp((sides.crossDropM - 1.0) * 0.16, 0, 0.55);
    if (nearBuildings < 10 && s.eleM >= 180) score += 0.42;
    if (s.eleM >= 2400) score += 0.65;

    // 低海拔市區建物密集時強制壓低山路權重，避免在平地住宅街冒出山路護欄或擋土牆
    if (nearBuildings >= 12 || (nearBuildings >= 6 && s.eleM < 180 && gradeAbs < 3.5)) {
      score = Math.min(score, 0.15);
    }

    rawWeights[i] = clamp(score, 0, 1);
  }

  // 約 80 m 滑動平均，確保市區 ⇄ 山路過渡平順無突變
  const halfWin = Math.max(1, Math.round(40 / stepM));
  const smoothWeights = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - halfWin); j <= Math.min(count - 1, i + halfWin); j++) {
      sum += rawWeights[j]!;
      n++;
    }
    smoothWeights[i] = sum / Math.max(1, n);
  }

  // 對上下坡側使用寬視窗（約 76 m）多數決，避免山路小鞍部造成護欄與擋土牆突然左右互換
  const sideHalfWin = Math.max(1, Math.round(38 / stepM));
  const samples: MountainSegmentSample[] = [];
  let maxW = 0;

  for (let i = 0; i < count; i++) {
    const w = smoothWeights[i]!;
    if (w > maxW) maxW = w;
    let sideVotes = 0;
    for (let j = Math.max(0, i - sideHalfWin); j <= Math.min(count - 1, i + sideHalfWin); j++) {
      const sd = sidesList[j]!;
      sideVotes += sd.uphillSide * (0.5 + sd.crossDropM);
    }
    const uphillSide: 1 | -1 = sideVotes >= 0 ? 1 : -1;
    const downhillSide: 1 | -1 = uphillSide === 1 ? -1 : 1;
    const s = routeSamples[i]!;
    const sides = sidesList[i]!;
    // 每 55 m 交錯混凝土擋土牆與石砌擋土牆風格（呼應 target-climb.png 右側雙質感擋土牆）
    const stoneStyle = Math.floor((i * stepM) / 55) % 3 === 1;
    let uphillBankM = Math.max(2.4, Math.min(4.4, 2.6 + sides.uphillBankM * 0.42));
    // 若該段擋土牆剛好位於鏡頭與車手之間（例如髮夾彎或側面鏡頭反側），自動降低牆高至低路緣（0.42 m），絕不遮擋車輪
    if (sightline && w >= 0.42) {
      const wallOff = PAINTED_ROAD_HALF_WIDTH_M + 1.55;
      const wx = s.x + s.rx * uphillSide * wallOff;
      const wz = s.z + s.rz * uphillSide * wallOff;
      if (s.eleM >= ALPINE_ELEVATION_M || sightline.occludes(wx, s.y + PAINTED_ROAD_ELEVATION_OFFSET_M, wz, 1.5, uphillBankM + 0.4)) {
        uphillBankM = 0.42;
      }
    }
    samples.push({
      distM: Math.min(totalDist, i * stepM),
      x: s.x,
      y: s.y,
      z: s.z,
      eleM: s.eleM,
      tx: s.tx,
      tz: s.tz,
      rx: s.rx,
      rz: s.rz,
      yaw: s.yaw,
      pitch: s.pitch,
      mountainWeight: w,
      uphillSide,
      downhillSide,
      uphillBankM,
      stoneStyle,
    });
  }

  const weightAtDist = (distM: number): number => {
    const f = clamp(distM / stepM, 0, count - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(count - 1, i0 + 1);
    const u = f - i0;
    return smoothWeights[i0]! * (1 - u) + smoothWeights[i1]! * u;
  };

  const hasMountain = maxW >= 0.35;
  const isAlpine = maxEleM >= ALPINE_ELEVATION_M;
  const decor: MountainDecorItem[] = [];

  if (hasMountain) {
    // 依山路總段數自動計算均勻步距，確保整條爬坡從起點到終點都有垂掛植物、圓團灌木、芒草與小花，同時控制實例上限維持高速渲染
    const mountainCount = samples.reduce((acc, s) => acc + (s.mountainWeight >= 0.45 ? 1 : 0), 0);
    const maxDecor = 1800;
    const stride = Math.max(1, Math.ceil((mountainCount * 5) / maxDecor));
    for (let i = 0; i < samples.length && decor.length < maxDecor; i += stride) {
      const seg = samples[i]!;
      if (seg.mountainWeight < 0.45) continue;
      const segAlpine = seg.eleM >= ALPINE_ELEVATION_M;

      // 1. 擋土牆頂垂掛植物（低矮降低牆段與高海拔林線以上不放熱帶藤蔓，受 3D 鏡頭視線淨空檢查）
      const wallOff = PAINTED_ROAD_HALF_WIDTH_M + 1.2;
      const vx = seg.x + seg.rx * seg.uphillSide * wallOff;
      const vz = seg.z + seg.rz * seg.uphillSide * wallOff;
      const vy = seg.y + seg.uphillBankM + 0.35;
      const vScale = 0.95 + 0.45 * hash2D(i, 11);
      if (!segAlpine && seg.uphillBankM > 1.2 && !sightline?.occludes(vx, vy - 1.1 * vScale, vz, 1.6 * vScale, 2.4 * vScale)) {
        const inwardYaw = Math.atan2(-seg.rx * seg.uphillSide, -seg.rz * seg.uphillSide);
        decor.push({
          kind: 'wall_vine',
          x: vx,
          y: vy,
          z: vz,
          rotY: inwardYaw,
          scale: vScale,
          tint: hash2D(i, 17),
        });
      }

      // 2. 下坡護欄外側：低矮圓團灌木（高海拔改玉山箭竹草坡）、台灣芒草與零星小花（受 3D 視線檢查）
      for (let k = 0; k < 3; k++) {
        const distOff = PAINTED_ROAD_HALF_WIDTH_M + 1.9 + k * 3.2 + hash2D(i * 3 + k, 23) * 3.4;
        const jitterAlong = (hash2D(i * 3 + k, 29) - 0.5) * 3.0;
        const px = seg.x + seg.rx * seg.downhillSide * distOff + seg.tx * jitterAlong;
        const pz = seg.z + seg.rz * seg.downhillSide * distOff + seg.tz * jitterAlong;
        const py = heightAt(px, pz) - 0.08;
        const roll = hash2D(i * 5 + k, 37);
        const kind: MountainDecorItem['kind'] = segAlpine
          ? roll < 0.55 ? 'bush_mound' : roll < 0.88 ? 'miscanthus' : 'wildflower'
          : roll < 0.46 ? 'bush_mound' : roll < 0.78 ? 'miscanthus' : 'wildflower';
        const dScale = segAlpine
          ? kind === 'bush_mound'
            ? 0.52 + 0.32 * hash2D(i, 47 + k)
            : 0.68 + 0.30 * hash2D(i, 47 + k)
          : kind === 'wildflower'
            ? 1.05 + 0.45 * hash2D(i, 47 + k)
            : 0.85 + 0.45 * hash2D(i, 47 + k);
        if (kind === 'bush_mound' && sightline?.occludes(px, py, pz, 1.95 * dScale, 1.8 * dScale)) continue;
        decor.push({
          kind,
          x: px,
          y: py,
          z: pz,
          rotY: hash2D(i, 41 + k) * Math.PI * 2,
          scale: dScale,
          tint: hash2D(i, 53 + k),
          alpine: segAlpine,
        });
      }

      // 3. 上坡擋土牆上方山坡：中低海拔放圓團大樹叢＋灌木＋芒草；高海拔林線以上只放玉山箭竹草坡與低矮灌叢（絕無闊葉大樹）
      if (i % (stride * 2) === 0) {
        for (let k = 0; k < 2; k++) {
          const distOff = PAINTED_ROAD_HALF_WIDTH_M + 3.4 + k * 5.6 + hash2D(i * 7 + k, 61) * 6.5;
          const jitterAlong = (hash2D(i * 7 + k, 67) - 0.5) * 3.5;
          const px = seg.x + seg.rx * seg.uphillSide * distOff + seg.tx * jitterAlong;
          const pz = seg.z + seg.rz * seg.uphillSide * distOff + seg.tz * jitterAlong;
          const roll = hash2D(i * 11 + k, 73);
          const kind: MountainDecorItem['kind'] = segAlpine
            ? roll < 0.62 ? 'bush_mound' : 'miscanthus'
            : roll < 0.45 ? 'hill_tree' : roll < 0.78 ? 'bush_mound' : 'miscanthus';
          const py = Math.max(heightAt(px, pz), seg.y + seg.uphillBankM - 0.2) - 0.15;
          const dScale = segAlpine
            ? kind === 'bush_mound'
              ? 0.58 + 0.34 * hash2D(i, 89 + k)
              : 0.72 + 0.32 * hash2D(i, 89 + k)
            : kind === 'hill_tree'
              ? 0.85 + 0.45 * hash2D(i, 83 + k)
              : 0.90 + 0.40 * hash2D(i, 89 + k);
          if (kind === 'hill_tree') {
            if (sightline ? sightline.occludes(px, py, pz, 4.3 * dScale, 8.5 * dScale) : inShot?.(px, pz)) continue;
          } else if (kind === 'bush_mound' && sightline?.occludes(px, py, pz, 1.95 * dScale, 1.8 * dScale)) {
            continue;
          }
          decor.push({
            kind,
            x: px,
            y: py,
            z: pz,
            rotY: hash2D(i, 79 + k) * Math.PI * 2,
            scale: dScale,
            tint: hash2D(i, 97 + k),
            alpine: segAlpine,
          });
        }
      }

      // 4. 下坡較遠山腰偶爾加一棵圓團樹（高海拔林線以上不放闊葉大樹，改放遠處箭竹灌叢）
      if (i % 5 === 0) {
        const distOff = PAINTED_ROAD_HALF_WIDTH_M + 16.5 + hash2D(i, 101) * 14;
        const px = seg.x + seg.rx * seg.downhillSide * distOff;
        const pz = seg.z + seg.rz * seg.downhillSide * distOff;
        const py = heightAt(px, pz) - 0.25;
        if (segAlpine) {
          const dScale = 0.65 + 0.35 * hash2D(i, 113);
          if (!sightline?.occludes(px, py, pz, 1.95 * dScale, 1.8 * dScale)) {
            decor.push({
              kind: 'bush_mound',
              x: px,
              y: py,
              z: pz,
              rotY: hash2D(i, 107) * Math.PI * 2,
              scale: dScale,
              tint: hash2D(i, 127),
              alpine: true,
            });
          }
        } else {
          const dScale = 0.85 + 0.45 * hash2D(i, 113);
          const blocked = sightline ? sightline.occludes(px, py, pz, 4.3 * dScale, 8.5 * dScale) : inShot?.(px, pz);
          if (!blocked) {
            decor.push({
              kind: 'hill_tree',
              x: px,
              y: py,
              z: pz,
              rotY: hash2D(i, 107) * Math.PI * 2,
              scale: dScale,
              tint: hash2D(i, 127),
            });
          }
        }
      }
    }
  }

  // 建立 32 m 空間格網索引，快速判斷 (x, z) 是否落在山路下坡側 20 m 視野保留帶（留給低矮灌木、芒草與遠山天空）
  const skyCells = new Map<string, MountainSegmentSample[]>();
  const bucket = (v: number) => Math.floor(v / 32);
  if (hasMountain) {
    for (let i = 0; i < samples.length; i += 2) {
      const seg = samples[i]!;
      if (seg.mountainWeight < 0.42) continue;
      for (let gx = bucket(seg.x - 24); gx <= bucket(seg.x + 24); gx++) {
        for (let gz = bucket(seg.z - 24); gz <= bucket(seg.z + 24); gz++) {
          const k = `${gx},${gz}`;
          const list = skyCells.get(k) ?? [];
          list.push(seg);
          skyCells.set(k, list);
        }
      }
    }
  }
  const clearForMountainSky = (x: number, z: number): boolean => {
    const list = skyCells.get(`${bucket(x)},${bucket(z)}`);
    if (!list) return false;
    for (const seg of list) {
      const dx = x - seg.x;
      const dz = z - seg.z;
      const along = Math.abs(dx * seg.tx + dz * seg.tz);
      if (along > 7.5) continue;
      const lateral = (dx * seg.rx + dz * seg.rz) * seg.downhillSide;
      if (lateral > 4 && lateral < 21) return true;
    }
    return false;
  };

  return { hasMountain, isAlpine, samples, weightAtDist, clearForMountainSky, decor };
}
