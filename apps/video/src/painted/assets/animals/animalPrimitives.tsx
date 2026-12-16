/**
 * 手繪動畫風小動物共用 3D 元件與材質工具：
 * - 全部使用 THREE.MeshToonMaterial + getPainterlyGradientMap()，完全無粗黑描邊；
 * - 提供圓潤關節管段、帶高光眼神、柔和接地陰影、手繪灌木叢與路邊電線等共用元件；
 * - 所有貼圖與造型皆為純程式幾何，不下載任何外部檔案。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { getPainterlyGradientMap } from '../../../toon/toonMaterial.js';
import type { AssetLicense } from '../types.js';

export function makeProceduralAnimalLicense(references: string[] = []): AssetLicense {
  return {
    source: 'procedural',
    url: null,
    license: 'MIT（本專案程式產生）',
    references,
  };
}

/** 建立並自動 dispose 一組手繪水彩階調 MeshToonMaterial */
export function usePainterlyMaterials<K extends string>(
  palette: Record<K, string>,
): Record<K, THREE.MeshToonMaterial> {
  const paletteKey = JSON.stringify(palette);
  const mats = useMemo(() => {
    const gradientMap = getPainterlyGradientMap();
    const out = {} as Record<K, THREE.MeshToonMaterial>;
    for (const [k, hex] of Object.entries(palette) as [K, string][]) {
      out[k] = new THREE.MeshToonMaterial({ color: hex, gradientMap });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paletteKey]);

  useEffect(
    () => () => {
      for (const m of Object.values(mats) as THREE.Material[]) {
        m.dispose();
      }
    },
    [mats],
  );

  return mats;
}

/** 柔和接地陰影圓片（隨離地高度微幅縮小並淡化，無粗硬邊） */
export function GroundShadow({
  radiusX = 0.45,
  radiusZ = 0.6,
  heightAboveGround = 0,
  position = [0, 0.015, 0],
  opacityScale = 1,
}: {
  radiusX?: number;
  radiusZ?: number;
  heightAboveGround?: number;
  position?: [number, number, number];
  opacityScale?: number;
}) {
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#203846',
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    [],
  );

  const heightFade = Math.max(0.18, 1 - Math.max(0, heightAboveGround) * 0.22);
  mat.opacity = 0.24 * heightFade * Math.max(0, opacityScale);

  useEffect(() => () => mat.dispose(), [mat]);

  const shrink = Math.max(0.45, 1 - Math.max(0, heightAboveGround) * 0.12);

  return (
    <mesh
      position={position}
      rotation={[-Math.PI / 2, 0, 0]}
      scale={[radiusX * shrink, radiusZ * shrink, 1]}
      material={mat}
    >
      <circleGeometry args={[1, 18]} />
    </mesh>
  );
}

/** 帶白色高光點的手繪風可愛眼睛（無生硬純黑） */
export function CuteEye({
  position,
  radius = 0.042,
  irisColor = '#252a32',
}: {
  position: [number, number, number];
  radius?: number;
  irisColor?: string;
}) {
  return (
    <group position={position}>
      <mesh>
        <sphereGeometry args={[radius, 10, 8]} />
        <meshToonMaterial color={irisColor} />
      </mesh>
      <mesh position={[radius * 0.28, radius * 0.32, radius * 0.78]}>
        <sphereGeometry args={[radius * 0.34, 8, 6]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
    </group>
  );
}

/** 圓潤關節四肢／尾巴管段（以膠囊連接兩點，呈現柔和手繪動物線條） */
export function RoundedLimb({
  from,
  to,
  radius,
  material,
}: {
  from: [number, number, number];
  to: [number, number, number];
  radius: number;
  material: THREE.Material;
}) {
  const { mid, quat, innerLen } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = Math.max(1e-4, dir.length());
    const midpoint = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.normalize(),
    );
    return {
      mid: [midpoint.x, midpoint.y, midpoint.z] as [number, number, number],
      quat: q,
      innerLen: Math.max(0.01, len - radius * 0.6),
    };
  }, [from[0], from[1], from[2], to[0], to[1], to[2], radius]);

  return (
    <group position={mid} quaternion={quat}>
      <mesh material={material}>
        <capsuleGeometry args={[radius, innerLen, 6, 10]} />
      </mesh>
    </group>
  );
}

/** 手繪筆觸感灌木草叢（多團圓潤葉球重疊，供白鼻心躲藏或樹冠點綴，無黑描邊） */
export function PainterlyBush({
  position = [0, 0, 0],
  scale = 1,
  rustle = 0,
}: {
  position?: [number, number, number];
  scale?: number;
  rustle?: number;
}) {
  const mats = usePainterlyMaterials({
    deep: '#387237',
    mid: '#4e9141',
    bright: '#6fb34c',
    flower: '#fae994',
  });

  const puffs: ReadonlyArray<{
    pos: [number, number, number];
    r: number;
    sx: number;
    sy: number;
    sz: number;
    mat: THREE.Material;
  }> = [
    { pos: [0, 0.42, 0], r: 0.62, sx: 1.25, sy: 0.92, sz: 1.15, mat: mats.mid },
    { pos: [-0.46, 0.34, 0.18], r: 0.48, sx: 1.1, sy: 0.85, sz: 1.05, mat: mats.deep },
    { pos: [0.48, 0.32, -0.16], r: 0.46, sx: 1.12, sy: 0.86, sz: 1.0, mat: mats.deep },
    { pos: [-0.15, 0.66, -0.22], r: 0.44, sx: 1.15, sy: 0.88, sz: 1.08, mat: mats.bright },
    { pos: [0.24, 0.58, 0.28], r: 0.4, sx: 1.05, sy: 0.85, sz: 1.02, mat: mats.bright },
    { pos: [0.05, 0.3, 0.48], r: 0.36, sx: 1.18, sy: 0.8, sz: 0.95, mat: mats.mid },
  ];

  return (
    <group
      position={position}
      scale={scale}
      rotation={[rustle * 0.22, 0, -rustle * 0.38]}
    >
      <GroundShadow radiusX={0.95} radiusZ={0.9} position={[0, 0.015, 0]} />
      {puffs.map((p, i) => (
        <mesh
          key={i}
          position={p.pos}
          scale={[p.sx, p.sy, p.sz]}
          material={p.mat}
        >
          <sphereGeometry args={[p.r, 12, 10]} />
        </mesh>
      ))}
      {/* 幾點柔和野花點綴 */}
      <mesh position={[0.36, 0.72, 0.38]} material={mats.flower}>
        <sphereGeometry args={[0.065, 8, 6]} />
      </mesh>
      <mesh position={[-0.38, 0.62, 0.35]} material={mats.flower}>
        <sphereGeometry args={[0.055, 8, 6]} />
      </mesh>
      <mesh position={[0.04, 0.92, -0.1]} material={mats.flower}>
        <sphereGeometry args={[0.06, 8, 6]} />
      </mesh>
    </group>
  );
}

/** 路邊細電線與兩側木／水泥電桿（供電線松鼠與停電線八哥使用） */
export function RoadsideUtilityWire({
  x = -0.35,
  height = 3.1,
  halfSpanZ = 2.9,
}: {
  x?: number;
  height?: number;
  halfSpanZ?: number;
}) {
  const mats = usePainterlyMaterials({
    pole: '#9b968e',
    crossarm: '#7e7870',
    insulator: '#dce4ec',
    wire: '#4a535e',
  });

  return (
    <group>
      {([-halfSpanZ, halfSpanZ] as const).map((zPos, i) => (
        <group key={i} position={[x, 0, zPos]}>
          <GroundShadow radiusX={0.22} radiusZ={0.22} />
          <mesh position={[0, (height + 0.45) / 2, 0]} material={mats.pole}>
            <cylinderGeometry args={[0.075, 0.11, height + 0.45, 10]} />
          </mesh>
          <mesh position={[0, height + 0.18, 0]} material={mats.crossarm}>
            <boxGeometry args={[0.68, 0.08, 0.09]} />
          </mesh>
          <mesh position={[0, height + 0.06, 0]} material={mats.insulator}>
            <cylinderGeometry args={[0.045, 0.055, 0.12, 8]} />
          </mesh>
        </group>
      ))}
      {/* 主電線（沿 Z 軸） */}
      <mesh position={[x, height, 0]} rotation={[Math.PI / 2, 0, 0]} material={mats.wire}>
        <cylinderGeometry args={[0.022, 0.022, halfSpanZ * 2, 8]} />
      </mesh>
      {/* 平行副線增添路邊電線感 */}
      <mesh
        position={[x - 0.24, height + 0.18, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        material={mats.wire}
      >
        <cylinderGeometry args={[0.016, 0.016, halfSpanZ * 2, 8]} />
      </mesh>
    </group>
  );
}
