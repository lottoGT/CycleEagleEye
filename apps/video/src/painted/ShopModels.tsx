import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { box, DetailInstances } from './DetailInstances.js';
import { SCOOTER_COLORS, SHOP_COLORS, type ShopWord } from './housingDetails.js';
import { mergeColoredParts, type ColoredPart } from './streetFurniture.js';

const scooterShapes = SCOOTER_COLORS.map(paint => () => {
  const rubber = '#293138';
  const parts: ColoredPart[] = [
    box(rubber, [0, 0.27, 0], [0.38, 0.1, 1.08]),
    // 後整流罩、雙人座、尾燈
    { geo: new THREE.SphereGeometry(1, 8, 6), scale: [0.31, 0.27, 0.5], position: [0, 0.52, -0.31], color: paint },
    box(rubber, [0, 0.77, -0.32], [0.51, 0.14, 0.83]),
    box('#fd6d45', [0, 0.62, -0.78], [0.36, 0.12, 0.06]),
    // 踏板前的斜擋風板、把手、頭燈
    { ...box(paint, [0, 0.64, 0.42], [0.46, 0.78, 0.17]), rotation: [-0.23, 0, 0] },
    box(rubber, [0, 1, 0.33], [0.79, 0.07, 0.09]),
    box(paint, [0, 1, 0.39], [0.48, 0.22, 0.24]),
    box('#fff1ba', [0, 1, 0.52], [0.31, 0.14, 0.04]),
    box(paint, [0, 0.49, 0.65], [0.2, 0.09, 0.42]),
  ];
  for (const side of [-1, 1]) {
    for (const [r, w, color] of [[0.23, 0.16, rubber], [0.115, 0.175, '#b8c3c4']] as const) {
      parts.push({ geo: new THREE.CylinderGeometry(r, r, w, 10), color,
        position: [0, 0.23, side * 0.58], rotation: [0, 0, Math.PI / 2] });
    }
    parts.push(box(rubber, [0.32 * side, 1.13, 0.33], [0.028, 0.24, 0.028]),
      box('#91abb7', [0.32 * side, 1.26, 0.33], [0.15, 0.09, 0.06]));
  }
  return mergeColoredParts(parts);
});

function makeBrackets() {
  return mergeColoredParts([
    box('#e4dbc1', [0, 0, -0.012], [1.17, 2.38, 0.35]),
    ...[-0.74, 0.74].map(y => box('#505a64', [0, y, -0.62], [0.1, 0.1, 1.21])),
  ]);
}

function SignFaces({ word, transforms }: { word: ShopWord; transforms: THREE.Matrix4[] }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 256;
    const c = canvas.getContext('2d')!;
    c.fillStyle = SHOP_COLORS[word];
    c.fillRect(0, 0, 128, 256);
    c.strokeStyle = c.fillStyle = '#fff6d9';
    c.lineWidth = 4;
    c.strokeRect(7, 7, 114, 242);
    c.font = '900 100px "PingFang TC", "Noto Sans CJK TC", sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(word, 64, 132);
    for (const y of [36, 220]) c.fillRect(38, y, 52, 6);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
  }, [word]);
  useEffect(() => () => texture.dispose(), [texture]);
  useLayoutEffect(() => {
    const face = new THREE.Matrix4().makeTranslation(0, 0, 0.17);
    transforms.forEach((matrix, i) => mesh.current!.setMatrixAt(i, matrix.clone().multiply(face)));
    mesh.current!.instanceMatrix.needsUpdate = true;
    mesh.current!.boundingSphere = null;
  }, [transforms]);
  return <instancedMesh ref={mesh} args={[undefined, undefined, transforms.length]}>
    <planeGeometry args={[1.14, 2.35]} />
    <meshBasicMaterial map={texture} toneMapped={false} />
  </instancedMesh>;
}

export function ShopModels({ scooters, signs }: {
  scooters: THREE.Matrix4[][];
  signs: Map<ShopWord, THREE.Matrix4[]>;
}) {
  return <>
    {scooters.map((list, i) => list.length > 0 &&
      <DetailInstances key={i} gain={2.2} make={scooterShapes[i]!} transforms={list} />)}
    {signs.size > 0 && <DetailInstances make={makeBrackets} transforms={Array.from(signs.values()).flat()} />}
    {Array.from(signs, ([word, list]) => <SignFaces key={word} word={word} transforms={list} />)}
  </>;
}
