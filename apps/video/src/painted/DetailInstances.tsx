import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeColoredParts, type ColoredPart } from './streetFurniture.js';
import type { Mount } from './housingDetails.js';

export function mountMatrix(parent: THREE.Matrix4, mount: Mount) {
  const { x, y, z, yaw, width, height } = mount;
  return new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z)
    .scale(new THREE.Vector3(width, height, 1)).premultiply(parent);
}

export function box(color: string, position: [number, number, number], size: [number, number, number]): ColoredPart {
  return { color, position, geo: new THREE.BoxGeometry(...size) };
}

export function makeGrille() {
  const iron = '#263038';
  return mergeColoredParts([
    ...[-0.5, 0.5].map(y => box(iron, [0, y, 0], [1.04, 0.04, 0.13])),
    ...[-0.5, -0.3, -0.1, 0.1, 0.3, 0.5].map(x => box(iron, [x, 0, 0.05], [0.024, 1, 0.035])),
    box(iron, [0, 0.12, 0.05], [1, 0.025, 0.04]),
  ]);
}

export function makeCompressor() {
  const fan = (radius: number, z: number, color: string): ColoredPart => ({
    geo: new THREE.CylinderGeometry(radius, radius, 0.02, 12),
    color, position: [-0.12, 0, z], rotation: [Math.PI / 2, 0, 0],
  });
  return mergeColoredParts([
    box('#f8f4de', [0, 0, 0.16], [0.84, 0.53, 0.34]),
    fan(0.216, 0.335, '#455460'), fan(0.16, 0.35, '#768992'), fan(0.058, 0.365, '#dedfd9'),
    ...[-0.13, 0, 0.13].map(y => box('#ccd1c8', [-0.12, y, 0.37], [0.4, 0.018, 0.02])),
    ...[-0.28, 0.28].map(x => box('#586471', [x, -0.28, 0.17], [0.06, 0.06, 0.42])),
    box('#91adb8', [0.275, 0.12, 0.335], [0.15, 0.055, 0.02]),
  ]);
}

/** 每類一批。相機移動時只更新實例矩陣，沿用合併的原型。 */
export function DetailInstances({ make, transforms, gain = 1 }: {
  make: () => THREE.BufferGeometry;
  gain?: number;
  transforms: THREE.Matrix4[];
}) {
  const geometry = useMemo(make, [make]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const capacity = 2 ** Math.ceil(Math.log2(Math.max(1, transforms.length)));
  useLayoutEffect(() => {
    const batch = mesh.current!;
    batch.count = transforms.length;
    transforms.forEach((matrix, i) => batch.setMatrixAt(i, matrix));
    batch.instanceMatrix.needsUpdate = true;
    batch.boundingSphere = null;
  }, [transforms]);
  return (
    <instancedMesh ref={mesh} args={[geometry, undefined, capacity]} castShadow receiveShadow>
      <meshLambertMaterial vertexColors flatShading color={[gain, gain, gain]} />
    </instancedMesh>
  );
}
