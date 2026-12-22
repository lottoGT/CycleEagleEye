/**
 * 紀念影片手繪風：山區特色（茶園一排排圓弧茶樹、路旁檳榔樹）純函式與幾何。
 *
 * 原則：
 * - 僅在 `adapted.zones` 為 `mountain` 的路段路旁生成裝飾，不需要 OSM 位置；
 * - 沒有 mountain 區段時回傳空陣列；
 * - 固定種子可重現，並嚴格避開道路中心與過陡峭壁，不遮擋車手。
 */
import * as THREE from 'three';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance, sampleTerrainHeight, sampleTerrainNormal } from '../toon/routeMath.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import { mergeColoredParts, type ColoredPart } from './streetFurniture.js';
import { buildPaintedDenseRoute } from './terrainMesh.js';

export interface TeaRowPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  lengthScale: number;
  heightScale: number;
  colorHex: string;
}

export interface BetelPalmPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  leanX: number;
  leanZ: number;
  scale: number;
}

export interface MountainDecorPlacements {
  teaRows: TeaRowPlacement[];
  betelPalms: BetelPalmPlacement[];
}

export const TEA_ROW_GREENS = ['#58a639', '#6ab843', '#4d9233', '#78c24b', '#60ad3c'] as const;

const MAX_TEA_ROWS = 420;
const MAX_BETEL_PALMS = 320;
const ROAD_CLEARANCE_TEA_M = PAINTED_ROAD_HALF_WIDTH_M + 7.5;
const ROAD_CLEARANCE_PALM_M = PAINTED_ROAD_HALF_WIDTH_M + 5.6;

function minDistToDenseSq(dense: ReadonlyArray<{ x: number; z: number }>, x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i]!;
    const dSq = (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z);
    if (dSq < best) best = dSq;
  }
  return best;
}

/**
 * 依 `adapted.zones` 的 `mountain` 區段生成路旁茶園（一排排圓弧茶樹）與檳榔樹群（固定種子可重現）。
 */
export function generateMountainDecorPlacements(
  adapted: Pick<AdaptedPaintedScene, 'route' | 'totalRouteDistM' | 'zones' | 'nearTerrain'>,
  seed = 202612222,
): MountainDecorPlacements {
  const mountainSpans = adapted.zones.filter((z) => z.zone === 'mountain');
  if (mountainSpans.length === 0 || adapted.route.length < 2) {
    return { teaRows: [], betelPalms: [] };
  }

  const rng = createRng(seed);
  const terrain = adapted.nearTerrain;
  const dense = buildPaintedDenseRoute(adapted.route, 8);
  const teaRows: TeaRowPlacement[] = [];
  const betelPalms: BetelPalmPlacement[] = [];

  const inTerrain = (x: number, z: number) =>
    x >= terrain.minX + 18 &&
    x <= terrain.maxX - 18 &&
    z >= terrain.minZ + 18 &&
    z <= terrain.maxZ - 18;

  const teaClearSq = ROAD_CLEARANCE_TEA_M * ROAD_CLEARANCE_TEA_M;
  const palmClearSq = ROAD_CLEARANCE_PALM_M * ROAD_CLEARANCE_PALM_M;

  // 計算山區總長度，長路線適度拉大步距避免前段吃滿上限
  const totalMountainM = mountainSpans.reduce((acc, s) => acc + Math.max(0, s.toDistM - s.fromDistM), 0);
  const teaPatchStepM = Math.max(85, totalMountainM / 45);
  const palmClusterStepM = Math.max(55, totalMountainM / 65);

  // 1. 山坡茶園：成片 5–7 排圓弧茶樹沿等高線／路旁展開
  for (const span of mountainSpans) {
    const startD = Math.max(30, span.fromDistM + 20);
    const endD = Math.min(adapted.totalRouteDistM - 30, span.toDistM - 20);
    for (let d = startD; d <= endD && teaRows.length < MAX_TEA_ROWS; d += teaPatchStepM) {
      const sample = sampleRouteAtDistance(adapted.route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
      const sideSign = rng() < 0.5 ? 1 : -1;
      const baseOff = 20 + rng() * 26;
      const cx = sample.x + sample.rx * sideSign * baseOff;
      const cz = sample.z + sample.rz * sideSign * baseOff;
      if (!inTerrain(cx, cz)) continue;

      const [nx, ny, nz] = sampleTerrainNormal(terrain, cx, cz, 8);
      if (ny < 0.64) continue;

      const rowCount = 6 + Math.floor(rng() * 3); // 6–8 排成片茶園
      const rowYaw = sample.yaw + (rng() - 0.5) * 0.45;
      const cosR = Math.cos(rowYaw);
      const sinR = Math.sin(rowYaw);
      // 垂直於茶樹排的方向（排列間距約 3.0 m，呈現飽滿綿密茶壟）
      const perpX = cosR;
      const perpZ = -sinR;
      const colorHex = TEA_ROW_GREENS[Math.floor(rng() * TEA_ROW_GREENS.length)]!;

      for (let r = 0; r < rowCount && teaRows.length < MAX_TEA_ROWS; r++) {
        const offset = (r - (rowCount - 1) / 2) * 3.05;
        const rx = cx + perpX * offset;
        const rz = cz + perpZ * offset;
        if (!inTerrain(rx, rz)) continue;
        if (minDistToDenseSq(dense, rx, rz) < teaClearSq) continue;

        const [rnx, rny, rnz] = sampleTerrainNormal(terrain, rx, rz, 6);
        if (rny < 0.62) continue;

        const ry = sampleTerrainHeight(terrain, rx, rz);
        // 微微貼合山坡傾斜
        const slopeAlong = rnx * sinR + rnz * cosR;
        const slopeAcross = rnx * cosR - rnz * sinR;
        teaRows.push({
          x: rx,
          y: ry - 0.2,
          z: rz,
          yaw: rowYaw,
          pitch: Math.max(-0.35, Math.min(0.35, slopeAlong * 0.65)),
          roll: Math.max(-0.35, Math.min(0.35, -slopeAcross * 0.65)),
          lengthScale: 1.15 + rng() * 0.45,
          heightScale: 1.05 + rng() * 0.25,
          colorHex: r % 2 === 0 ? colorHex : TEA_ROW_GREENS[(r + Math.floor(rng() * 3)) % TEA_ROW_GREENS.length]!,
        });
      }
    }
  }

  // 2. 山路兩旁檳榔樹小群落（3–5 棵成簇，台灣山區公路典型剪影）
  for (const span of mountainSpans) {
    const startD = Math.max(20, span.fromDistM + 15);
    const endD = Math.min(adapted.totalRouteDistM - 20, span.toDistM - 15);
    for (let d = startD; d <= endD && betelPalms.length < MAX_BETEL_PALMS; d += palmClusterStepM) {
      const sample = sampleRouteAtDistance(adapted.route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
      const sideSign = rng() < 0.5 ? 1 : -1;
      const clusterSize = 3 + Math.floor(rng() * 3);
      const baseOff = 12 + rng() * 18;
      const cx = sample.x + sample.rx * sideSign * baseOff;
      const cz = sample.z + sample.rz * sideSign * baseOff;

      for (let k = 0; k < clusterSize && betelPalms.length < MAX_BETEL_PALMS; k++) {
        const px = cx + (rng() - 0.5) * 11;
        const pz = cz + (rng() - 0.5) * 11;
        if (!inTerrain(px, pz)) continue;
        if (minDistToDenseSq(dense, px, pz) < palmClearSq) continue;

        const [, pny] = sampleTerrainNormal(terrain, px, pz, 5);
        if (pny < 0.6) continue;

        const py = sampleTerrainHeight(terrain, px, pz);
        betelPalms.push({
          x: px,
          y: py - 0.3,
          z: pz,
          yaw: rng() * Math.PI * 2,
          leanX: (rng() - 0.5) * 0.14,
          leanZ: (rng() - 0.5) * 0.14,
          scale: 1.15 + rng() * 0.45,
        });
      }
    }
  }

  return { teaRows, betelPalms };
}

// ───────────────────────── 低多邊形山區特色幾何 ─────────────────────────

/**
 * 單排圓弧茶樹幾何（長約 16 m、寬 2.2 m、高 1.55 m，沿 Z 軸延展）。
 * 上層葉冠為白色頂點色，搭配 InstancedMesh.setColorAt 呈現不同嫩綠層次；底座為深土壟色。
 */
export function createTeaRowGeometry(): {
  soilGeo: THREE.BufferGeometry;
  bushGeo: THREE.BufferGeometry;
} {
  const soilGeo = mergeColoredParts([
    { geo: new THREE.BoxGeometry(2.5, 0.42, 16.4), color: '#4d6338', position: [0, 0.2, 0] },
  ]);

  // 圓弧拱形茶樹叢（由 6 顆扁圓低多邊形球體接續成蓬鬆波浪茶壟）
  const bushParts: ColoredPart[] = [
    {
      geo: new THREE.CylinderGeometry(1.12, 1.24, 15.2, 7),
      color: '#ffffff',
      position: [0, 0.92, 0],
      rotation: [Math.PI / 2, 0, 0],
      scale: [1.1, 1.0, 0.78],
    },
  ];
  for (let i = 0; i < 6; i++) {
    const z = -6.5 + i * 2.6;
    const hVar = i % 2 === 0 ? 1 : 0.95;
    bushParts.push({
      geo: new THREE.SphereGeometry(1.32, 7, 5),
      color: '#ffffff',
      position: [0, 1.02 * hVar, z],
      scale: [1.08, 0.78 * hVar, 1.28],
    });
  }
  const bushGeo = mergeColoredParts(bushParts);
  return { soilGeo, bushGeo };
}

/** 台灣山區檳榔樹（極細長環紋灰白樹幹＋高頂翠綠羽狀椰葉＋樹冠下檳榔果串，參考高約 10.5 m） */
export function createBetelPalmGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [
    // 細長微彎淺灰褐樹幹（分三節形成微弧與環紋感）
    { geo: new THREE.CylinderGeometry(0.16, 0.26, 3.4, 6), color: '#a89c86', position: [0, 1.7, 0] },
    { geo: new THREE.CylinderGeometry(0.13, 0.16, 3.4, 6), color: '#b5aa95', position: [0.08, 5.0, 0], rotation: [0, 0, -0.04] },
    { geo: new THREE.CylinderGeometry(0.11, 0.13, 2.8, 6), color: '#9f947e', position: [0.2, 8.0, 0], rotation: [0, 0, -0.05] },
    // 翠綠葉鞘（crownshaft）
    { geo: new THREE.CylinderGeometry(0.15, 0.12, 1.15, 6), color: '#4d8a38', position: [0.27, 9.75, 0] },
    // 葉鞘下小串青綠色檳榔果
    { geo: new THREE.SphereGeometry(0.22, 5, 4), color: '#8ab835', position: [0.48, 9.25, 0.14] },
    { geo: new THREE.SphereGeometry(0.19, 5, 4), color: '#7da62e', position: [0.1, 9.2, -0.18] },
  ];

  // 7 片放射狀彎垂羽葉
  const frondCount = 7;
  for (let i = 0; i < frondCount; i++) {
    const ang = (i * Math.PI * 2) / frondCount;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    // 內段微揚
    parts.push({
      geo: new THREE.BoxGeometry(0.56, 0.1, 1.85),
      color: i % 2 === 0 ? '#5aa33c' : '#4b8f34',
      position: [0.28 + sin * 0.88, 10.52, cos * 0.88],
      rotation: [0.22, ang, 0],
    });
    // 外段自然弧垂
    parts.push({
      geo: new THREE.BoxGeometry(0.42, 0.08, 1.65),
      color: i % 2 === 0 ? '#6cb545' : '#589c3b',
      position: [0.28 + sin * 2.25, 10.1, cos * 2.25],
      rotation: [-0.45, ang, 0],
    });
  }

  return mergeColoredParts(parts);
}
