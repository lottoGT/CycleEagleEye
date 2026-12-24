/**
 * 手繪版街景設施（紅綠燈與三種宗教場所造型）：
 * - 全數以合併頂點色的低多邊形 BufferGeometry + InstancedMesh 繪製，每種每個圖塊僅 1–2 次 draw call。
 * - 紅綠燈放於路口路緣（距路線中心 ≥ 5.2 m），懸臂伸向車道邊緣上方，不擋車手。
 * - 路燈（street_lamp）因台灣 OSM 覆蓋率過低，依規格 4 暫不繪製（不補假路燈）。
 */
import type { RecapStreetFurniture } from '@cgel/shared';
import * as THREE from 'three';
import { latLngToLocal, tileId, tileOf, type MapWorldIndex } from '../map3d/world.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

export interface ColoredPart {
  geo: THREE.BufferGeometry;
  color: string;
  position?: readonly [number, number, number];
  rotation?: readonly [number, number, number];
  scale?: readonly [number, number, number];
  /** 設為 true 時重算平面法線，呈現乾淨低多邊形刻面 */
  flat?: boolean;
}

/** 將多個帶色低多邊形幾何合併成單一含 vertex color 的 BufferGeometry，並立即釋放暫存零件 */
export function mergeColoredParts(parts: readonly ColoredPart[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((p) => {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
    p.geo.dispose();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler(p.rotation?.[0] ?? 0, p.rotation?.[1] ?? 0, p.rotation?.[2] ?? 0);
    q.setFromEuler(e);
    m.compose(
      new THREE.Vector3(p.position?.[0] ?? 0, p.position?.[1] ?? 0, p.position?.[2] ?? 0),
      q,
      new THREE.Vector3(p.scale?.[0] ?? 1, p.scale?.[1] ?? 1, p.scale?.[2] ?? 1),
    );
    g.applyMatrix4(m);
    if (p.flat || !g.getAttribute('normal')) g.computeVertexNormals();
    return { g, color: new THREE.Color(p.color) };
  });

  let totalVerts = 0;
  for (const { g } of nonIndexed) totalVerts += g.getAttribute('position').count;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const { g, color } of nonIndexed) {
    const pos = g.getAttribute('position');
    const norm = g.getAttribute('normal');
    const count = pos.count;
    for (let i = 0; i < count; i++) {
      const idx = (offset + i) * 3;
      positions[idx] = pos.getX(i);
      positions[idx + 1] = pos.getY(i);
      positions[idx + 2] = pos.getZ(i);
      normals[idx] = norm.getX(i);
      normals[idx + 1] = norm.getY(i);
      normals[idx + 2] = norm.getZ(i);
      colors[idx] = color.r;
      colors[idx + 1] = color.g;
      colors[idx + 2] = color.b;
    }
    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/** 卡通低多邊形紅綠燈桿（原點在桿底，懸臂朝 +X 伸出；分主體與發光三色燈兩組幾何） */
export function createTrafficSignalGeometries(): {
  bodyGeo: THREE.BufferGeometry;
  lightGeo: THREE.BufferGeometry;
} {
  const bodyGeo = mergeColoredParts([
    // 底座與主桿
    { geo: new THREE.CylinderGeometry(0.32, 0.4, 0.45, 6), color: '#8a867e', position: [0, 0.225, 0] },
    { geo: new THREE.CylinderGeometry(0.16, 0.22, 6.1, 6), color: '#475569', position: [0, 3.05, 0] },
    { geo: new THREE.SphereGeometry(0.18, 6, 4), color: '#475569', position: [0, 6.12, 0] },
    // 水平懸臂（向 +X 伸向路口邊緣）
    {
      geo: new THREE.CylinderGeometry(0.11, 0.13, 2.55, 6),
      color: '#475569',
      position: [1.25, 5.88, 0],
      rotation: [0, 0, Math.PI / 2],
    },
    // 黃色背板與深灰燈箱
    { geo: new THREE.BoxGeometry(2.65, 1.08, 0.2), color: '#e5a93c', position: [1.95, 5.72, 0] },
    { geo: new THREE.BoxGeometry(2.36, 0.82, 0.56), color: '#1f2937', position: [1.95, 5.72, 0] },
    // 遮光罩（薄片不遮住俯視角度的紅黃綠燈珠）
    { geo: new THREE.BoxGeometry(0.54, 0.1, 0.62), color: '#1f2937', position: [1.24, 6.14, 0] },
    { geo: new THREE.BoxGeometry(0.54, 0.1, 0.62), color: '#1f2937', position: [1.95, 6.14, 0] },
    { geo: new THREE.BoxGeometry(0.54, 0.1, 0.62), color: '#1f2937', position: [2.66, 6.14, 0] },
  ]);

  // 紅黃綠三色燈（前後凸出於燈箱與遮光罩外，俯視鏡頭下仍清晰可見，無需動畫）
  const lightGeo = mergeColoredParts([
    {
      geo: new THREE.SphereGeometry(0.27, 8, 6),
      color: '#ff3b30',
      position: [1.24, 5.72, 0],
      scale: [1, 1, 1.9],
    },
    {
      geo: new THREE.SphereGeometry(0.27, 8, 6),
      color: '#ffd60a',
      position: [1.95, 5.72, 0],
      scale: [1, 1, 1.9],
    },
    {
      geo: new THREE.SphereGeometry(0.27, 8, 6),
      color: '#22c55e',
      position: [2.66, 5.72, 0],
      scale: [1, 1, 1.9],
    },
  ]);

  return { bodyGeo, lightGeo };
}

/** 道教／佛教廟宇造型（朱紅牆身＋金柱＋燕尾飛簷屋脊） */
export function createTempleGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.BoxGeometry(5.2, 0.45, 4.6), color: '#d9cfc0', position: [0, 0.225, 0] },
    { geo: new THREE.BoxGeometry(4.3, 1.9, 3.7), color: '#b23b2a', position: [0, 1.4, 0] },
    { geo: new THREE.CylinderGeometry(0.16, 0.18, 1.9, 6), color: '#e6b34d', position: [-1.6, 1.4, 1.9] },
    { geo: new THREE.CylinderGeometry(0.16, 0.18, 1.9, 6), color: '#e6b34d', position: [1.6, 1.4, 1.9] },
    { geo: new THREE.BoxGeometry(5.4, 0.36, 4.6), color: '#8c2d19', position: [0, 2.52, 0] },
    {
      geo: new THREE.ConeGeometry(3.3, 1.5, 4),
      color: '#a13522',
      position: [0, 3.4, 0],
      rotation: [0, Math.PI / 4, 0],
      scale: [1.08, 1, 0.88],
    },
    { geo: new THREE.BoxGeometry(4.4, 0.28, 0.34), color: '#f5c451', position: [0, 4.05, 0] },
    {
      geo: new THREE.ConeGeometry(0.26, 0.9, 4),
      color: '#f5c451',
      position: [-2.35, 4.25, 0],
      rotation: [0, 0, 0.58],
    },
    {
      geo: new THREE.ConeGeometry(0.26, 0.9, 4),
      color: '#f5c451',
      position: [2.35, 4.25, 0],
      rotation: [0, 0, -0.58],
    },
    { geo: new THREE.SphereGeometry(0.26, 6, 5), color: '#fbbf24', position: [0, 4.35, 0] },
  ]);
}

/** 基督教教堂造型（米白石牆＋灰藍斜頂＋鐘樓尖塔與十字架） */
export function createChurchGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.BoxGeometry(4.6, 0.4, 5.4), color: '#d8d2c7', position: [0, 0.2, 0] },
    { geo: new THREE.BoxGeometry(3.8, 2.3, 4.6), color: '#f3ece0', position: [0, 1.55, 0] },
    {
      geo: new THREE.CylinderGeometry(2.35, 2.35, 4.8, 3),
      color: '#4a6b8a',
      position: [0, 3.3, 0],
      rotation: [Math.PI / 2, 0, 0],
      scale: [0.95, 1, 0.55],
    },
    { geo: new THREE.BoxGeometry(1.75, 4.2, 1.75), color: '#ede5d5', position: [0, 2.3, 1.55] },
    {
      geo: new THREE.ConeGeometry(1.38, 2.1, 4),
      color: '#3b5773',
      position: [0, 5.45, 1.55],
      rotation: [0, Math.PI / 4, 0],
    },
    // 十字架
    { geo: new THREE.BoxGeometry(0.18, 1.1, 0.18), color: '#f5c451', position: [0, 6.75, 1.55] },
    { geo: new THREE.BoxGeometry(0.7, 0.18, 0.18), color: '#f5c451', position: [0, 6.95, 1.55] },
  ]);
}

/** 其他／無 religion 宗教場所（中性溫暖石亭＋鼠尾草綠圓頂＋琥珀色頂燈） */
export function createNeutralWorshipGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.CylinderGeometry(2.2, 2.4, 0.45, 8), color: '#dfd5c3', position: [0, 0.225, 0] },
    { geo: new THREE.CylinderGeometry(1.75, 1.85, 1.9, 8), color: '#efe7d6', position: [0, 1.4, 0] },
    { geo: new THREE.ConeGeometry(2.35, 1.35, 8), color: '#6d8f82', position: [0, 3.0, 0] },
    { geo: new THREE.CylinderGeometry(0.32, 0.32, 0.55, 6), color: '#f5c451', position: [0, 3.95, 0] },
    { geo: new THREE.ConeGeometry(0.45, 0.35, 6), color: '#5a786d', position: [0, 4.35, 0] },
  ]);
}

export interface PlacedTrafficSignal {
  x: number;
  z: number;
  y: number;
  rotY: number;
}

const TRAFFIC_SIGNAL_MIN_CURB_M = 5.2;
const TRAFFIC_SIGNAL_DEDUP_M = 8;

/**
 * 依圖塊索引紅綠燈擺放位置：若 OSM 節點在車道中心線上（|sideM| < 4.9 m），
 * 沿路線法線移到路緣外（5.2 m），並將懸臂朝向道路，避免擋到車手。
 */
export function indexTrafficSignals(
  world: MapWorldIndex,
  adapted: AdaptedPaintedScene,
  furniture: readonly RecapStreetFurniture[],
  heightAt: (x: number, z: number) => number,
): Map<string, PlacedTrafficSignal[]> {
  const byTile = new Map<string, PlacedTrafficSignal[]>();
  const placed: PlacedTrafficSignal[] = [];

  for (const item of furniture) {
    if (item.kind !== 'traffic_signal') continue;
    const rawPos = latLngToLocal(world.frame, item.lat, item.lng);
    const sample = sampleRouteAtDistance(adapted.route, item.distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const len = Math.hypot(sample.tx, sample.tz) || 1;
    // sampleRouteAtDistance 的右側法線：(rx, rz) = (-tz, tx) / len
    const rx = -sample.tz / len;
    const rz = sample.tx / len;

    const sideSign = item.sideM < -0.5 ? -1 : 1;
    let x = rawPos.x;
    let z = rawPos.z;
    if (Math.abs(item.sideM) < 4.9) {
      const shift = TRAFFIC_SIGNAL_MIN_CURB_M - Math.abs(item.sideM);
      x += rx * sideSign * shift;
      z += rz * sideSign * shift;
    }

    if (placed.some((p) => Math.hypot(p.x - x, p.z - z) < TRAFFIC_SIGNAL_DEDUP_M)) continue;

    // 懸臂（+X）朝向道路中心：(-sideSign * rx, -sideSign * rz)
    const dirX = -sideSign * rx;
    const dirZ = -sideSign * rz;
    const rotY = Math.atan2(-dirZ, dirX);
    const entry: PlacedTrafficSignal = { x, z, y: heightAt(x, z), rotY };
    placed.push(entry);

    const { ix, iz } = tileOf(x, z, world.tileSize);
    const key = tileId(ix, iz);
    const list = byTile.get(key);
    if (list) list.push(entry);
    else byTile.set(key, [entry]);
  }
  return byTile;
}
