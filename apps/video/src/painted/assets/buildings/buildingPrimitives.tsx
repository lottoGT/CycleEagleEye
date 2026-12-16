/**
 * 建築與地標素材共用的圓潤手繪幾何元件：
 * - 所有原點、座標皆配合素材規範（底面中心 y = 0、+Y 向上、正面朝 +Z）；
 * - 以微導角方體、弧形燕尾屋脊、曲面百合花牆體呈現柔和手繪雕塑感，避免尖銳硬邊或粗黑描邊。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';

/** 建立帶圓潤倒角的長方體幾何（中心在原點，方便擺放） */
export function createBeveledBoxGeometry(
  width: number,
  height: number,
  depth: number,
  bevel = 0.08,
): THREE.ExtrudeGeometry {
  const r = Math.min(bevel, width * 0.22, height * 0.22, depth * 0.22);
  const hw = Math.max(0.01, width * 0.5 - r);
  const hh = Math.max(0.01, height * 0.5 - r);

  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh - r);
  shape.lineTo(hw, -hh - r);
  shape.quadraticCurveTo(hw + r, -hh - r, hw + r, -hh);
  shape.lineTo(hw + r, hh);
  shape.quadraticCurveTo(hw + r, hh + r, hw, hh + r);
  shape.lineTo(-hw, hh + r);
  shape.quadraticCurveTo(-hw - r, hh + r, -hw - r, hh);
  shape.lineTo(-hw - r, -hh);
  shape.quadraticCurveTo(-hw - r, -hh - r, -hw, -hh - r);

  const extrudeDepth = Math.max(0.02, depth - r * 2);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: r,
    bevelThickness: r,
    curveSegments: 4,
  });
  geom.center();
  geom.computeVertexNormals();
  return geom;
}

/** 圓潤微導角長方體元件 */
export function BeveledBlock({
  size,
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  bevel = 0.08,
  material,
}: {
  size: [number, number, number];
  position?: [number, number, number];
  rotation?: [number, number, number];
  bevel?: number;
  material: THREE.Material;
}) {
  const [w, h, d] = size;
  const geom = useMemo(() => createBeveledBoxGeometry(w, h, d, bevel), [w, h, d, bevel]);
  useEffect(() => () => geom.dispose(), [geom]);
  return <mesh position={position} rotation={rotation} geometry={geom} material={material} />;
}

/** 柔和接觸影：貼地放置，讓建築自然融入草地與道路 */
export function SoftGroundShadow({
  width,
  depth,
  opacity = 0.22,
}: {
  width: number;
  depth: number;
  opacity?: number;
}) {
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#203846',
        transparent: true,
        opacity,
        depthWrite: false,
      }),
    [opacity],
  );
  useEffect(() => () => mat.dispose(), [mat]);

  return (
    <mesh
      position={[0, 0.015, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      scale={[width * 0.56, depth * 0.56, 1]}
      material={mat}
    >
      <circleGeometry args={[1, 24]} />
    </mesh>
  );
}

/** 雙坡屋頂（屋脊沿 X 軸或 Z 軸，底面在 y = 0） */
export function GableRoof({
  width,
  depth,
  ridgeHeight,
  position = [0, 0, 0],
  rotationY = 0,
  roofMat,
  gableMat,
}: {
  width: number;
  depth: number;
  ridgeHeight: number;
  position?: [number, number, number];
  rotationY?: number;
  roofMat: THREE.Material;
  gableMat: THREE.Material;
}) {
  const gableGeom = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(-width / 2, 0);
    s.lineTo(width / 2, 0);
    s.lineTo(0, ridgeHeight);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, {
      depth: Math.max(0.05, depth - 0.28),
      bevelEnabled: false,
    });
    g.translate(0, 0, -(depth - 0.28) / 2);
    g.computeVertexNormals();
    return g;
  }, [width, depth, ridgeHeight]);

  useEffect(() => () => gableGeom.dispose(), [gableGeom]);

  const halfW = width * 0.5 + 0.22;
  const slopeLen = Math.hypot(halfW, ridgeHeight);
  const slopeAngle = Math.atan2(ridgeHeight, halfW);
  const slabThick = 0.14;

  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <mesh geometry={gableGeom} material={gableMat} />
      {/* 左坡板 */}
      <mesh
        position={[-halfW * 0.5, ridgeHeight * 0.5 + 0.05, 0]}
        rotation={[0, 0, slopeAngle]}
        material={roofMat}
      >
        <boxGeometry args={[slopeLen, slabThick, depth + 0.36]} />
      </mesh>
      {/* 右坡板 */}
      <mesh
        position={[halfW * 0.5, ridgeHeight * 0.5 + 0.05, 0]}
        rotation={[0, 0, -slopeAngle]}
        material={roofMat}
      >
        <boxGeometry args={[slopeLen, slabThick, depth + 0.36]} />
      </mesh>
      {/* 柔和屋脊圓管 */}
      <mesh
        position={[0, ridgeHeight + 0.09, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        material={roofMat}
      >
        <cylinderGeometry args={[0.11, 0.11, depth + 0.42, 8]} />
      </mesh>
    </group>
  );
}

/** 台灣常見不鏽鋼圓柱水塔（含腳架與錐頂） */
export function RooftopWaterTank({
  position,
  scale = 1,
  tankMat,
  legMat,
}: {
  position: [number, number, number];
  scale?: number;
  tankMat: THREE.Material;
  legMat: THREE.Material;
}) {
  return (
    <group position={position} scale={scale}>
      {/* 四支腳架 */}
      {([
        [-0.22, -0.22],
        [0.22, -0.22],
        [-0.22, 0.22],
        [0.22, 0.22],
      ] as const).map(([lx, lz], i) => (
        <mesh key={i} position={[lx, 0.22, lz]} material={legMat}>
          <cylinderGeometry args={[0.032, 0.038, 0.44, 6]} />
        </mesh>
      ))}
      {/* 不鏽鋼圓桶身 */}
      <mesh position={[0, 0.78, 0]} material={tankMat}>
        <cylinderGeometry args={[0.36, 0.36, 0.86, 14]} />
      </mesh>
      {/* 圓頂蓋 */}
      <mesh position={[0, 1.28, 0]} material={tankMat}>
        <coneGeometry args={[0.36, 0.18, 14]} />
      </mesh>
    </group>
  );
}

/** 外牆冷氣室外機 */
export function AcUnit({
  position,
  rotationY = 0,
  bodyMat,
  grilleMat,
}: {
  position: [number, number, number];
  rotationY?: number;
  bodyMat: THREE.Material;
  grilleMat: THREE.Material;
}) {
  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <BeveledBlock size={[0.56, 0.4, 0.24]} bevel={0.03} material={bodyMat} />
      <mesh position={[-0.08, 0, 0.125]} rotation={[Math.PI / 2, 0, 0]} material={grilleMat}>
        <cylinderGeometry args={[0.13, 0.13, 0.02, 12]} />
      </mesh>
    </group>
  );
}

/** 條紋無字雨遮（絕不放任何文字或商標） */
export function StripedAwning({
  width,
  depth,
  height,
  position,
  stripeColors,
  stripeMats,
}: {
  width: number;
  depth: number;
  height: number;
  position: [number, number, number];
  stripeColors?: readonly string[];
  stripeMats: readonly THREE.Material[];
}) {
  const count = Math.max(4, Math.round(width / 0.55));
  const segW = width / count;
  const slopeAng = Math.atan2(height, depth);
  const slopeLen = Math.hypot(height, depth);

  return (
    <group position={position}>
      {Array.from({ length: count }, (_, i) => {
        const x = -width * 0.5 + (i + 0.5) * segW;
        const mat = stripeMats[i % stripeMats.length]!;
        return (
          <group key={i} position={[x, 0, 0]}>
            <mesh
              position={[0, 0, depth * 0.5]}
              rotation={[slopeAng, 0, 0]}
              material={mat}
            >
              <boxGeometry args={[segW + 0.004, 0.06, slopeLen]} />
            </mesh>
            {/* 前緣柔和波浪垂簾 */}
            <mesh position={[0, -height * 0.5 - 0.09, depth]} material={mat}>
              <boxGeometry args={[segW + 0.004, 0.18, 0.05]} />
            </mesh>
          </group>
        );
      })}
      {/* 標記未用參數避免 linter 警告 */}
      {stripeColors && stripeColors.length === -1 ? null : null}
    </group>
  );
}

/**
 * 台灣傳統小廟的弧形上翹「燕尾屋脊」網格：
 * 透過分段曲率讓屋坡呈柔和凹弧（反宇），並於主脊兩端向上優雅彎翹出燕尾分叉造型。
 */
export function SwallowtailRoof({
  width,
  depth,
  height,
  position = [0, 0, 0],
  tileMat,
  ridgeMat,
  trimMat,
}: {
  width: number;
  depth: number;
  height: number;
  position?: [number, number, number];
  tileMat: THREE.Material;
  ridgeMat: THREE.Material;
  trimMat: THREE.Material;
}) {
  // 建立帶凹弧曲線（反宇）與四角上翹的屋面幾何
  const roofGeom = useMemo(() => {
    const segX = 16;
    const segZ = 10;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iz = 0; iz <= segZ; iz++) {
      const vz = iz / segZ; // 0 = 後簷, 0.5 = 屋脊, 1 = 前簷
      const zNorm = (vz - 0.5) * 2; // -1..1
      const z = zNorm * (depth * 0.5);
      // 凹弧屋坡：越靠近屋簷越平緩
      const slopeFrac = Math.abs(zNorm);
      const baseY = height * Math.pow(1 - slopeFrac, 1.38);

      for (let ix = 0; ix <= segX; ix++) {
        const vx = ix / segX;
        const xNorm = (vx - 0.5) * 2; // -1..1
        const x = xNorm * (width * 0.5);
        // 屋簷兩側起翹＋四角飛簷翹起
        const cornerLift = Math.pow(Math.abs(xNorm), 2.4) * (0.28 + slopeFrac * 0.34);
        const y = baseY + cornerLift;
        positions.push(x, y, z);
        uvs.push(vx * 2, vz * 2);
      }
    }

    const rowLen = segX + 1;
    for (let iz = 0; iz < segZ; iz++) {
      for (let ix = 0; ix < segX; ix++) {
        const a = iz * rowLen + ix;
        const b = a + 1;
        const c = a + rowLen;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  }, [width, depth, height]);

  // 主脊＋兩端上揚的燕尾脊曲線（TubeGeometry）
  const { mainRidgeGeom, tailLeftTop, tailLeftBot, tailRightTop, tailRightBot } = useMemo(() => {
    const hw = width * 0.5;
    const ridgeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-hw - 0.25, height + 0.56, 0),
      new THREE.Vector3(-hw * 0.65, height + 0.14, 0),
      new THREE.Vector3(0, height + 0.08, 0),
      new THREE.Vector3(hw * 0.65, height + 0.14, 0),
      new THREE.Vector3(hw + 0.25, height + 0.56, 0),
    ]);
    const makeTail = (dir: -1 | 1, zOff: number, yBoost: number) =>
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(dir * (hw - 0.1), height + 0.32, 0),
          new THREE.Vector3(dir * (hw + 0.35), height + 0.68 + yBoost * 0.4, zOff * 0.45),
          new THREE.Vector3(dir * (hw + 0.68), height + 1.05 + yBoost, zOff),
        ]),
        10,
        0.065,
        6,
        false,
      );

    return {
      mainRidgeGeom: new THREE.TubeGeometry(ridgeCurve, 22, 0.13, 8, false),
      tailLeftTop: makeTail(-1, 0.14, 0.12),
      tailLeftBot: makeTail(-1, -0.14, -0.06),
      tailRightTop: makeTail(1, 0.14, 0.12),
      tailRightBot: makeTail(1, -0.14, -0.06),
    };
  }, [width, height]);

  useEffect(
    () => () => {
      roofGeom.dispose();
      mainRidgeGeom.dispose();
      tailLeftTop.dispose();
      tailLeftBot.dispose();
      tailRightTop.dispose();
      tailRightBot.dispose();
    },
    [roofGeom, mainRidgeGeom, tailLeftTop, tailLeftBot, tailRightTop, tailRightBot],
  );

  return (
    <group position={position}>
      {/* 屋頂底墊厚度，避免從下方仰視時穿透 */}
      <mesh position={[0, -0.1, 0]} geometry={roofGeom} material={trimMat} />
      <mesh geometry={roofGeom} material={tileMat} />
      {/* 燕尾主脊與左右雙叉起翹尾尖 */}
      <mesh geometry={mainRidgeGeom} material={ridgeMat} />
      <mesh geometry={tailLeftTop} material={ridgeMat} />
      <mesh geometry={tailLeftBot} material={ridgeMat} />
      <mesh geometry={tailRightTop} material={ridgeMat} />
      <mesh geometry={tailRightBot} material={ridgeMat} />
      {/* 屋脊中央金葫蘆寶頂 */}
      <mesh position={[0, height + 0.34, 0]} material={trimMat}>
        <sphereGeometry args={[0.16, 10, 10]} />
      </mesh>
      <mesh position={[0, height + 0.54, 0]} material={trimMat}>
        <coneGeometry args={[0.1, 0.24, 8]} />
      </mesh>
    </group>
  );
}
