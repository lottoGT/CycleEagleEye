/**
 * 低多邊形卡通動態車流 3D 元件（5 種台灣街景車型＋車輪旋轉＋紅線違停標示）：
 * - 小客車（多色）、計程車（黃色、無業者標誌）、公車（通用雙色、無真實客運名稱與車牌）、
 *   機車（含戴安全帽騎士）、小貨車（藍白發財車＋貨斗箱子）；
 * - 全部物件投射並接收真實陰影，位置與轉輪角度嚴格由 frame 決定。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { MapWorldIndex } from '../map3d/world.js';
import { mergeColoredParts, type ColoredPart } from './streetFurniture.js';
import type { AdaptedPaintedScene, PaintedRiderState } from './sceneAdapter.js';
import {
  buildTrafficPlan,
  evaluateTrafficAtTime,
  TRAFFIC_MIN_VEHICLE_GAP_M,
  VEHICLE_SPECS,
  type EvaluatedVehicle,
  type TrafficVehicleKind,
} from './traffic.js';
import {
  evaluateVignettesAtFrame,
  type ShotVignette,
  type VehicleCargoProp,
  type VehicleTurnSignal,
  type VignetteVehicle,
} from './trafficVignettes.js';

export interface VehicleGeoBundle {
  bodyBase: THREE.BufferGeometry;
  bodyPaint: THREE.BufferGeometry;
  wheel: THREE.BufferGeometry;
  axles: readonly [number, number][]; // [y, z]
  wheelHalfTrackX: number;
}

export interface TrafficPropGeos {
  overloadedBoxes: THREE.BufferGeometry;
  dogAndCargo: THREE.BufferGeometry;
  dogLookingBack: THREE.BufferGeometry;
}

/** 滿載發財車的高疊水果箱、紙箱與綁繩（在貨斗上微微搖晃） */
function createOverloadedBoxesGeo(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [
    // 第一層大紙箱與橘紅水果籃
    { geo: new THREE.BoxGeometry(1.52, 0.56, 0.96), color: '#d49a5c', position: [0, 0.28, -0.58], flat: true },
    { geo: new THREE.BoxGeometry(0.72, 0.52, 0.88), color: '#e8743b', position: [-0.38, 0.26, 0.36], flat: true },
    { geo: new THREE.BoxGeometry(0.72, 0.52, 0.88), color: '#58a653', position: [0.38, 0.26, 0.36], flat: true },
    // 第二層高疊箱子（略歪增加趣味動態）
    { geo: new THREE.BoxGeometry(1.38, 0.54, 0.92), color: '#e2b274', position: [0.04, 0.82, -0.45], rotation: [0, 0.06, 0.03], flat: true },
    { geo: new THREE.BoxGeometry(1.28, 0.50, 0.86), color: '#f0943a', position: [-0.05, 0.79, 0.42], rotation: [0, -0.05, -0.02], flat: true },
    // 第三層堆高水果箱＋頂部帆布包
    { geo: new THREE.BoxGeometry(1.16, 0.48, 0.82), color: '#c88c4b', position: [0.02, 1.32, -0.15], rotation: [0, 0.04, 0.04], flat: true },
    { geo: new THREE.BoxGeometry(0.84, 0.42, 0.72), color: '#e55c42', position: [-0.04, 1.75, -0.10], rotation: [0, -0.08, -0.03], flat: true },
    // 橘色滿箱水果小圓點綴
    { geo: new THREE.SphereGeometry(0.14, 7, 5), color: '#ff9f1c', position: [-0.22, 1.98, 0.05] },
    { geo: new THREE.SphereGeometry(0.14, 7, 5), color: '#ffbf3f', position: [0.14, 1.98, -0.06] },
    // 十字深藍尼龍綁繩
    { geo: new THREE.BoxGeometry(1.56, 0.05, 0.06), color: '#2b4d78', position: [0, 1.12, -0.18], flat: true },
    { geo: new THREE.BoxGeometry(0.06, 1.82, 0.06), color: '#2b4d78', position: [-0.74, 0.92, -0.18], flat: true },
    { geo: new THREE.BoxGeometry(0.06, 1.82, 0.06), color: '#2b4d78', position: [0.74, 0.92, -0.18], flat: true },
  ];
  return mergeColoredParts(parts);
}

/** 機車腳踏板載小黃狗＋後座疊高紙箱與中性鋼瓶（無任何商標） */
function createDogAndCargoGeo(lookBack = false): THREE.BufferGeometry {
  const fur = '#e0a94f';
  const furDark = '#b87f32';
  const parts: ColoredPart[] = [
    // 臀部貼踏板，前爪跨在踏板兩側。頭探出把手，從側面也看得見口鼻。
    { geo: new THREE.SphereGeometry(0.205, 9, 7), color: fur, position: [0, 0.59, 0.25] },
    { geo: new THREE.SphereGeometry(0.19, 9, 7), color: fur, position: [0, 0.84, 0.28], scale: [1, 1.88, 0.9] },
    { geo: new THREE.CylinderGeometry(0.18, 0.19, 0.07, 10), color: '#ce3035', position: [0, 1.075, 0.31] },
    { geo: new THREE.SphereGeometry(0.235, 10, 8), color: fur, position: [0, 1.28, 0.39] },
    { geo: new THREE.SphereGeometry(0.148, 9, 7), color: '#fff0ce', position: [0, 1.235, 0.60], scale: [1.07, 0.78, 1.16] },
    { geo: new THREE.SphereGeometry(0.063, 8, 6), color: '#292326', position: [0, 1.28, 0.745] },
    { geo: new THREE.SphereGeometry(0.053, 8, 6), color: '#ea6874', position: [0, 1.12, 0.67], scale: [1, 1.55, 0.65] },
    // 後座載貨架＋疊高紙箱＋中性灰瓦斯鋼瓶（無標誌）
    { geo: new THREE.BoxGeometry(0.56, 0.06, 0.52), color: '#47525e', position: [0, 0.86, -0.76], flat: true },
    { geo: new THREE.CylinderGeometry(0.18, 0.18, 0.62, 10), color: '#8f9ba6', position: [-0.15, 1.20, -0.78], flat: true },
    { geo: new THREE.CylinderGeometry(0.10, 0.12, 0.12, 8), color: '#6b7782', position: [-0.15, 1.54, -0.78], flat: true },
    { geo: new THREE.BoxGeometry(0.54, 0.44, 0.46), color: '#d8a566', position: [0.14, 1.12, -0.76], flat: true },
    { geo: new THREE.BoxGeometry(0.48, 0.38, 0.42), color: '#e6ba7e', position: [0.12, 1.52, -0.74], rotation: [0, 0.08, 0.04], flat: true },
  ];
  for (const side of [-1, 1]) {
    parts.push(
      { geo: new THREE.ConeGeometry(0.12, 0.29, 6), color: furDark, position: [side*0.16, 1.515, 0.34], rotation: [0,0,-side*0.28] },
      { geo: new THREE.SphereGeometry(0.041, 7, 5), color: '#201d21', position: [side*0.168, 1.34, 0.545] },
      { geo: new THREE.CapsuleGeometry(0.059, 0.315, 3, 6), color: '#fff0ce', position: [side*0.17, 0.61, 0.36] },
    );
  }
  if (lookBack) {
    // 後跟鏡頭讓狗偏身回頭，腳留在踏板；紙箱固定在另一側。
    const turn = 2.15;
    for (const part of parts) {
      if (!part.position) continue;
      const [x,y,z] = part.position;
      if (z < 0) {
        part.position = [-x,y,z];
      } else if (y > 1.1) {
        const dz = z - 0.39;
        part.position = [0.40 + x*Math.cos(turn) + dz*Math.sin(turn),y,0.35 + dz*Math.cos(turn) - x*Math.sin(turn)];
        part.rotation = [0,turn,part.rotation?.[2] ?? 0];
      } else if (y > 0.7) {
        part.position = [y > 1 ? 0.32 : 0.18,y,z];
        part.rotation = [0,0,-0.50];
      }
    }
  }
  return mergeColoredParts(parts);
}

export function createTrafficBundles(): Record<TrafficVehicleKind, VehicleGeoBundle> {
  return {
    sedan: createSedanBundle(false),
    taxi: createSedanBundle(true),
    bus: createBusBundle(),
    scooter: createScooterBundle(),
    truck: createTruckBundle(),
  };
}

export function createTrafficPropGeos(): TrafficPropGeos {
  return {
    overloadedBoxes: createOverloadedBoxesGeo(),
    dogAndCargo: createDogAndCargoGeo(),
    dogLookingBack: createDogAndCargoGeo(true),
  };
}

/** 建立可獨立旋轉的單組車輪軸（含左右輪胎、輪圈與幅條，旋轉時清楚可見轉動） */
function createAxleGeo(radius: number, width: number, halfTrackX: number, singleCenter = false): THREE.BufferGeometry {
  const tire = '#262e38';
  const hub = '#dde3ea';
  const spoke = '#6f7c8a';
  const parts: ColoredPart[] = [];
  const xs = singleCenter ? [0] : [-halfTrackX, halfTrackX];
  for (const x of xs) {
    parts.push(
      {
        geo: new THREE.CylinderGeometry(radius, radius, width, 10),
        color: tire,
        position: [x, 0, 0],
        rotation: [0, 0, Math.PI / 2],
        flat: true,
      },
      {
        geo: new THREE.CylinderGeometry(radius * 0.54, radius * 0.54, width + 0.02, 8),
        color: hub,
        position: [x, 0, 0],
        rotation: [0, 0, Math.PI / 2],
        flat: true,
      },
      // 十字幅條（車輪轉動時肉眼清楚可見）
      {
        geo: new THREE.BoxGeometry(width + 0.03, radius * 0.92, radius * 0.16),
        color: spoke,
        position: [x, 0, 0],
        flat: true,
      },
    );
  }
  return mergeColoredParts(parts);
}

function createSedanBundle(isTaxi: boolean): VehicleGeoBundle {
  const glass = '#364c61';
  const bumper = '#d2d8de';
  const baseParts: ColoredPart[] = [
    { geo: new THREE.BoxGeometry(1.88, 0.22, 0.20), color: bumper, position: [0, 0.38, 2.16], flat: true },
    { geo: new THREE.BoxGeometry(1.88, 0.22, 0.20), color: bumper, position: [0, 0.38, -2.16], flat: true },
    { geo: new THREE.BoxGeometry(1.66, 0.54, 2.22), color: glass, position: [0, 1.14, -0.08], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.16, 0.08), color: '#fff7d2', position: [-0.62, 0.62, 2.18], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.16, 0.08), color: '#fff7d2', position: [0.62, 0.62, 2.18], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.16, 0.08), color: '#e54d42', position: [-0.62, 0.62, -2.18], flat: true },
    { geo: new THREE.BoxGeometry(0.36, 0.16, 0.08), color: '#e54d42', position: [0.62, 0.62, -2.18], flat: true },
  ];
  if (isTaxi) {
    baseParts.push(
      { geo: new THREE.BoxGeometry(0.56, 0.22, 0.26), color: '#fff8db', position: [0, 1.60, 0.05], flat: true },
      { geo: new THREE.BoxGeometry(0.40, 0.06, 0.28), color: '#2b343d', position: [0, 1.60, 0.05], flat: true },
    );
  }
  const paintParts: ColoredPart[] = [
    { geo: new THREE.BoxGeometry(1.84, 0.60, 4.30), color: '#ffffff', position: [0, 0.58, 0], flat: true },
    { geo: new THREE.BoxGeometry(1.70, 0.14, 2.14), color: '#ffffff', position: [0, 1.44, -0.08], flat: true },
  ];
  const r = VEHICLE_SPECS.sedan.wheelRadiusM;
  return {
    bodyBase: mergeColoredParts(baseParts),
    bodyPaint: mergeColoredParts(paintParts),
    wheel: createAxleGeo(r, 0.24, 0.89),
    axles: [
      [r, 1.28],
      [r, -1.28],
    ],
    wheelHalfTrackX: 0.89,
  };
}

function createBusBundle(): VehicleGeoBundle {
  const cream = '#f4f1e8';
  const glass = '#334a5e';
  const roofAc = '#d2d7dc';
  const baseParts: ColoredPart[] = [
    // 奶油白主車身（無真實業者名稱、標誌或車牌）
    { geo: new THREE.BoxGeometry(2.38, 2.38, 8.55), color: cream, position: [0, 1.68, 0], flat: true },
    // 前後保桿
    { geo: new THREE.BoxGeometry(2.42, 0.34, 0.22), color: '#475461', position: [0, 0.58, 4.28], flat: true },
    { geo: new THREE.BoxGeometry(2.42, 0.34, 0.22), color: '#475461', position: [0, 0.58, -4.28], flat: true },
    // 全景深藍灰車窗帶與前擋風玻璃
    { geo: new THREE.BoxGeometry(2.42, 0.92, 7.65), color: glass, position: [0, 2.02, 0.12], flat: true },
    { geo: new THREE.BoxGeometry(2.14, 1.05, 0.14), color: glass, position: [0, 2.04, 4.26], flat: true },
    // 車頂冷氣箱
    { geo: new THREE.BoxGeometry(1.65, 0.26, 3.2), color: roofAc, position: [0, 2.98, -0.2], flat: true },
    // 頭尾燈
    { geo: new THREE.BoxGeometry(0.42, 0.20, 0.08), color: '#fff7d2', position: [-0.82, 0.92, 4.30], flat: true },
    { geo: new THREE.BoxGeometry(0.42, 0.20, 0.08), color: '#fff7d2', position: [0.82, 0.92, 4.30], flat: true },
    { geo: new THREE.BoxGeometry(0.42, 0.22, 0.08), color: '#e54d42', position: [-0.82, 0.96, -4.30], flat: true },
    { geo: new THREE.BoxGeometry(0.42, 0.22, 0.08), color: '#e54d42', position: [0.82, 0.96, -4.30], flat: true },
  ];
  // 可變色通用線條裝飾帶
  const paintParts: ColoredPart[] = [
    { geo: new THREE.BoxGeometry(2.44, 0.44, 8.58), color: '#ffffff', position: [0, 1.15, 0], flat: true },
    { geo: new THREE.BoxGeometry(2.44, 0.22, 8.58), color: '#ffffff', position: [0, 2.68, 0], flat: true },
  ];
  const r = VEHICLE_SPECS.bus.wheelRadiusM;
  return {
    bodyBase: mergeColoredParts(baseParts),
    bodyPaint: mergeColoredParts(paintParts),
    wheel: createAxleGeo(r, 0.30, 1.15),
    axles: [
      [r, 2.55],
      [r, -2.35],
    ],
    wheelHalfTrackX: 1.15,
  };
}

function createTruckBundle(): VehicleGeoBundle {
  const glass = '#344a5e';
  const bed = '#dce1e6';
  const crateA = '#c99b66';
  const crateB = '#b58452';
  const baseParts: ColoredPart[] = [
    // 車斗底盤與圍欄
    { geo: new THREE.BoxGeometry(1.82, 0.22, 2.68), color: bed, position: [0, 0.64, -0.78], flat: true },
    { geo: new THREE.BoxGeometry(1.84, 0.42, 0.10), color: bed, position: [0, 0.92, -2.08], flat: true },
    { geo: new THREE.BoxGeometry(0.10, 0.42, 2.64), color: bed, position: [-0.87, 0.92, -0.78], flat: true },
    { geo: new THREE.BoxGeometry(0.10, 0.42, 2.64), color: bed, position: [0.87, 0.92, -0.78], flat: true },
    // 貨斗紙箱與木箱（低多邊形台灣小貨車味道）
    { geo: new THREE.BoxGeometry(0.74, 0.66, 0.82), color: crateA, position: [-0.34, 1.08, -0.58], flat: true },
    { geo: new THREE.BoxGeometry(0.68, 0.56, 0.74), color: crateB, position: [0.36, 1.03, -0.72], flat: true },
    { geo: new THREE.BoxGeometry(0.72, 0.52, 0.72), color: '#e6dcc8', position: [-0.08, 1.01, -1.48], flat: true },
    // 駕駛室擋風玻璃與頭尾燈
    { geo: new THREE.BoxGeometry(1.66, 0.58, 0.14), color: glass, position: [0, 1.46, 2.02], flat: true },
    { geo: new THREE.BoxGeometry(1.76, 0.52, 0.92), color: glass, position: [0, 1.46, 1.38], flat: true },
    { geo: new THREE.BoxGeometry(1.86, 0.20, 0.18), color: '#45515e', position: [0, 0.44, 2.12], flat: true },
    { geo: new THREE.BoxGeometry(0.32, 0.18, 0.08), color: '#fff7d2', position: [-0.62, 0.78, 2.10], flat: true },
    { geo: new THREE.BoxGeometry(0.32, 0.18, 0.08), color: '#fff7d2', position: [0.62, 0.78, 2.10], flat: true },
    { geo: new THREE.BoxGeometry(0.30, 0.16, 0.08), color: '#e54d42', position: [-0.66, 0.64, -2.14], flat: true },
    { geo: new THREE.BoxGeometry(0.30, 0.16, 0.08), color: '#e54d42', position: [0.66, 0.64, -2.14], flat: true },
  ];
  // 經典發財車藍色駕駛室（由 paintColor 著色）
  const paintParts: ColoredPart[] = [
    { geo: new THREE.BoxGeometry(1.76, 1.38, 1.56), color: '#ffffff', position: [0, 1.18, 1.30], flat: true },
  ];
  const r = VEHICLE_SPECS.truck.wheelRadiusM;
  return {
    bodyBase: mergeColoredParts(baseParts),
    bodyPaint: mergeColoredParts(paintParts),
    wheel: createAxleGeo(r, 0.24, 0.88),
    axles: [
      [r, 1.35],
      [r, -1.25],
    ],
    wheelHalfTrackX: 0.88,
  };
}

function createScooterBundle(): VehicleGeoBundle {
  const dark = '#2f3944';
  const skin = '#f0be96';
  const helmet = '#f6f5ef';
  const pants = '#2c394a';
  const baseParts: ColoredPart[] = [
    // 腳踏板、坐墊、手把與頭燈
    { geo: new THREE.BoxGeometry(0.46, 0.12, 0.92), color: dark, position: [0, 0.34, -0.02], flat: true },
    { geo: new THREE.BoxGeometry(0.44, 0.16, 0.78), color: '#3b4552', position: [0, 0.76, -0.26], flat: true },
    { geo: new THREE.BoxGeometry(0.68, 0.08, 0.10), color: dark, position: [0, 1.04, 0.54], flat: true },
    { geo: new THREE.BoxGeometry(0.18, 0.14, 0.08), color: '#fff7d2', position: [0, 0.96, 0.62], flat: true },
    { geo: new THREE.BoxGeometry(0.16, 0.12, 0.08), color: '#e54d42', position: [0, 0.70, -0.82], flat: true },
    // 戴安全帽的台灣機車騎士（坐姿自然）
    { geo: new THREE.BoxGeometry(0.42, 0.44, 0.34), color: pants, position: [0, 0.88, -0.14], flat: true },
    { geo: new THREE.BoxGeometry(0.14, 0.42, 0.14), color: pants, position: [-0.14, 0.62, 0.10], flat: true },
    { geo: new THREE.BoxGeometry(0.14, 0.42, 0.14), color: pants, position: [0.14, 0.62, 0.10], flat: true },
    { geo: new THREE.SphereGeometry(0.15, 10, 8), color: skin, position: [0, 1.62, -0.14] },
    { geo: new THREE.SphereGeometry(0.19, 12, 10), color: helmet, position: [0, 1.69, -0.16], scale: [1.0, 0.94, 1.08] },
    { geo: new THREE.BoxGeometry(0.24, 0.08, 0.08), color: '#273342', position: [0, 1.64, 0.01], flat: true },
  ];
  // 機車車殼＋騎士外套同色（多色變化）
  const paintParts: ColoredPart[] = [
    { geo: new THREE.BoxGeometry(0.42, 0.66, 0.18), color: '#ffffff', position: [0, 0.72, 0.55], flat: true },
    { geo: new THREE.BoxGeometry(0.50, 0.38, 0.92), color: '#ffffff', position: [0, 0.56, -0.32], flat: true },
    { geo: new THREE.BoxGeometry(0.48, 0.52, 0.30), color: '#ffffff', position: [0, 1.26, -0.16], rotation: [0.14, 0, 0], flat: true },
    { geo: new THREE.BoxGeometry(0.12, 0.44, 0.12), color: '#ffffff', position: [-0.24, 1.22, 0.14], rotation: [0.95, 0, 0], flat: true },
    { geo: new THREE.BoxGeometry(0.12, 0.44, 0.12), color: '#ffffff', position: [0.24, 1.22, 0.14], rotation: [0.95, 0, 0], flat: true },
  ];
  const r = VEHICLE_SPECS.scooter.wheelRadiusM;
  return {
    bodyBase: mergeColoredParts(baseParts),
    bodyPaint: mergeColoredParts(paintParts),
    wheel: createAxleGeo(r, 0.14, 0, true),
    axles: [
      [r, 0.58],
      [r, -0.62],
    ],
    wheelHalfTrackX: 0,
  };
}

interface PaintedTrafficProps {
  mapIndex: MapWorldIndex | null;
  adapted: AdaptedPaintedScene;
  heightAt: (x: number, z: number) => number;
  timeSec: number;
  frame?: number;
  fps?: number;
  vignettes?: readonly ShotVignette[];
  riders: readonly PaintedRiderState[];
  cameraPosition: readonly [number, number, number];
  cameraTarget: readonly [number, number, number];
  subjectPosition: readonly [number, number, number] | null;
  overview?: number;
}

export type RenderableVehicle = EvaluatedVehicle & {
  brakeLight?: boolean;
  turnSignal?: VehicleTurnSignal;
  cargoProp?: VehicleCargoProp;
  dogLooksBack?: boolean;
  cargoSwayRad?: number;
  pitchRad?: number;
  visualScale?: number;
};

export function VehicleNode({
  vehicle,
  bundle,
  propGeos,
  baseMat,
  hazardMat,
  brakeMat,
  redCurbMat,
  stopLineMat,
}: {
  vehicle: RenderableVehicle;
  bundle: VehicleGeoBundle;
  propGeos: TrafficPropGeos;
  baseMat: THREE.MeshLambertMaterial;
  hazardMat: THREE.MeshBasicMaterial;
  brakeMat: THREE.MeshBasicMaterial;
  redCurbMat: THREE.MeshLambertMaterial;
  stopLineMat: THREE.MeshLambertMaterial;
}) {
  const paintMat = useMemo(
    () => new THREE.MeshLambertMaterial({ color: vehicle.color }),
    [vehicle.color],
  );
  useEffect(() => () => paintMat.dispose(), [paintMat]);

  const leftSignalOn = vehicle.hazardBlink || vehicle.turnSignal === 'left';
  const rightSignalOn = vehicle.hazardBlink || vehicle.turnSignal === 'right';
  const vScale = vehicle.visualScale ?? 1.25;
  const spec = VEHICLE_SPECS[vehicle.kind];
  const sigX = spec.widthM * 0.36;
  const sigZ = spec.lengthM * 0.5 + 0.04;
  const sigY = vehicle.kind === 'bus' ? 0.92 : vehicle.kind === 'scooter' ? 0.78 : 0.64;

  return (
    <group position={[vehicle.x, vehicle.y, vehicle.z]} rotation={[0, vehicle.rotY, 0]} scale={vScale}>
      <group rotation={[vehicle.pitchRad ?? 0, 0, 0]}>
        <mesh geometry={bundle.bodyBase} material={baseMat} castShadow receiveShadow />
        <mesh geometry={bundle.bodyPaint} material={paintMat} castShadow receiveShadow />
        {/* 滿載發財車的高疊水果紙箱（微微搖晃） */}
        {vehicle.cargoProp === 'overloaded_boxes' && (
          <mesh
            geometry={propGeos.overloadedBoxes}
            material={baseMat}
            position={[0, 1.02, -0.68]}
            rotation={[0, 0, vehicle.cargoSwayRad ?? 0]}
            castShadow
            receiveShadow
          />
        )}
        {/* 機車腳踏板載小黃狗＋後座疊高貨物 */}
        {vehicle.cargoProp === 'dog_and_cargo' && (
          <mesh
            geometry={vehicle.dogLooksBack ? propGeos.dogLookingBack : propGeos.dogAndCargo}
            material={baseMat}
            rotation={[0, 0, vehicle.cargoSwayRad ?? 0]}
            castShadow
            receiveShadow
          />
        )}
        {/* 煞車燈（緊急煞停或停等紅燈時鮮紅發亮） */}
        {vehicle.brakeLight && (
          <>
            <mesh position={[-sigX * 0.85, sigY + 0.04, -sigZ]} material={brakeMat}>
              <boxGeometry args={[vehicle.kind === 'scooter' ? 0.22 : 0.34, 0.16, 0.07]} />
            </mesh>
            {vehicle.kind !== 'scooter' && (
              <mesh position={[sigX * 0.85, sigY + 0.04, -sigZ]} material={brakeMat}>
                <boxGeometry args={[0.34, 0.16, 0.07]} />
              </mesh>
            )}
          </>
        )}
        {/* 左／右方向燈與雙黃警示燈（未打方向燈者不亮） */}
        {leftSignalOn && (
          <>
            <mesh position={[-sigX, sigY, sigZ]} material={hazardMat}>
              <boxGeometry args={[0.24, 0.14, 0.07]} />
            </mesh>
            <mesh position={[-sigX, sigY, -sigZ]} material={hazardMat}>
              <boxGeometry args={[0.24, 0.14, 0.07]} />
            </mesh>
          </>
        )}
        {rightSignalOn && (
          <>
            <mesh position={[sigX, sigY, sigZ]} material={hazardMat}>
              <boxGeometry args={[0.24, 0.14, 0.07]} />
            </mesh>
            <mesh position={[sigX, sigY, -sigZ]} material={hazardMat}>
              <boxGeometry args={[0.24, 0.14, 0.07]} />
            </mesh>
          </>
        )}
      </group>
      {bundle.axles.map(([ay, az], idx) => (
        <mesh
          key={idx}
          position={[0, ay, az]}
          rotation={[vehicle.wheelAngle, 0, 0]}
          geometry={bundle.wheel}
          material={baseMat}
          castShadow
        />
      ))}
      {/* 紅線違停車身旁（車身右側即路緣側 -X）畫上清楚的禁止停車紅線 */}
      {vehicle.redCurb && (
        <mesh position={[-(spec.widthM * 0.5 + 0.28), 0.04, 0]} material={redCurbMat} receiveShadow>
          <boxGeometry args={[0.24, 0.04, spec.lengthM + 2.6]} />
        </mesh>
      )}
      {/* 路口停止線（供機車群越線情境一眼辨識） */}
      {vehicle.cargoProp === 'stop_line_stripe' && (
        <mesh position={[0, 0.04, spec.lengthM * 0.5 + 0.65]} material={stopLineMat} receiveShadow>
          <boxGeometry args={[5.2, 0.04, 0.42]} />
        </mesh>
      )}
    </group>
  );
}

export function PaintedTraffic({
  mapIndex,
  adapted,
  heightAt,
  timeSec,
  frame = 0,
  fps = 30,
  vignettes,
  riders,
  cameraPosition,
  cameraTarget,
  subjectPosition,
  overview = 0,
}: PaintedTrafficProps) {
  const plan = useMemo(
    () => (mapIndex?.roads.length ? buildTrafficPlan(mapIndex, adapted) : null),
    [mapIndex, adapted],
  );

  const bundles = useMemo<Record<TrafficVehicleKind, VehicleGeoBundle>>(() => createTrafficBundles(), []);
  const propGeos = useMemo(() => createTrafficPropGeos(), []);

  const sharedMats = useMemo(
    () => ({
      base: new THREE.MeshLambertMaterial({ vertexColors: true }),
      hazard: new THREE.MeshBasicMaterial({ color: '#ffb703' }),
      brake: new THREE.MeshBasicMaterial({ color: '#ff2b2b' }),
      redCurb: new THREE.MeshLambertMaterial({ color: '#d93829' }),
      stopLine: new THREE.MeshLambertMaterial({ color: '#f7f8fa' }),
    }),
    [],
  );

  useEffect(
    () => () => {
      for (const b of Object.values(bundles)) {
        b.bodyBase.dispose();
        b.bodyPaint.dispose();
        b.wheel.dispose();
      }
      propGeos.overloadedBoxes.dispose();
      propGeos.dogAndCargo.dispose();
      propGeos.dogLookingBack.dispose();
      sharedMats.base.dispose();
      sharedMats.hazard.dispose();
      sharedMats.brake.dispose();
      sharedMats.redCurb.dispose();
      sharedMats.stopLine.dispose();
    },
    [bundles, propGeos, sharedMats],
  );

  // 高空朝北全覽時隱藏地面微小物體以節省渲染時間
  if (overview > 0.35) return null;

  const activeRiders = riders
    .filter((r) => r.active && r.opacity > 0.05)
    .map((r) => ({ x: r.worldX, z: r.worldZ }));

  // 1. 優先產生特寫鏡頭內的台灣味違規情境車輛（嚴格於真實 OSM 機動車道）
  const vignetteList: VignetteVehicle[] = vignettes?.length
    ? evaluateVignettesAtFrame(vignettes, adapted, heightAt, frame, fps, activeRiders, {
        mapIndex,
        waterBlocked: plan?.waterBlocked,
        cameraPos: cameraPosition,
        subjectPos: subjectPosition,
      }).vehicles
    : [];

  // 2. 背景 OSM 道路一般車流（避開與情境車輛重疊）
  const ambientRaw =
    plan && plan.agents.length
      ? evaluateTrafficAtTime(plan, timeSec, heightAt, activeRiders, {
          focusXZ: [cameraTarget[0], cameraTarget[2]],
          maxRadiusM: 185,
          maxVehicles: 44,
          cameraPos: cameraPosition,
          subjectPos: subjectPosition,
        })
      : [];

  const ambientFiltered = ambientRaw.filter((a) => {
    for (const v of vignetteList) {
      const minSep = (a.lengthM + v.lengthM) * 0.5 + TRAFFIC_MIN_VEHICLE_GAP_M * 0.5;
      if ((a.x - v.x) ** 2 + (a.z - v.z) ** 2 < minSep * minSep) return false;
    }
    return true;
  });

  const allVehicles: RenderableVehicle[] = [...vignetteList, ...ambientFiltered];
  if (allVehicles.length === 0) return null;

  return (
    <group>
      {allVehicles.map((v) => (
        <VehicleNode
          key={v.id}
          vehicle={v}
          bundle={bundles[v.kind]}
          propGeos={propGeos}
          baseMat={sharedMats.base}
          hazardMat={sharedMats.hazard}
          brakeMat={sharedMats.brake}
          redCurbMat={sharedMats.redCurb}
          stopLineMat={sharedMats.stopLine}
        />
      ))}
    </group>
  );
}
