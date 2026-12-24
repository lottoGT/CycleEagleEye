import * as THREE from 'three';
import type { Vec3 } from './buildingOcclusion.js';
import { box, DetailInstances } from './DetailInstances.js';
import { INSULATORS, WIRE_HEIGHT, type Pole, type PowerSpan } from './powerLines.js';
import { mergeColoredParts, type ColoredPart } from './streetFurniture.js';

function makePole() {
  const parts: ColoredPart[] = [
    { geo: new THREE.CylinderGeometry(0.105, 0.2, 9.6, 8), color: '#b9b5a9', position: [0, 4.4, 0] },
    box('#525a60', [0, WIRE_HEIGHT - 0.36, 0], [1.6, 0.13, 0.16]),
    box('#517286', [0, 2.3, 0.17], [0.19, 0.35, 0.04]),
  ];
  for (const x of INSULATORS) {
    parts.push({ geo: new THREE.CylinderGeometry(0.085, 0.09, 0.3, 6), color: '#abcac1', position: [x, WIRE_HEIGHT - 0.15, 0] });
  }
  for (let i = 0; i < 6; i++) {
    parts.push({
      geo: new THREE.CylinderGeometry(0.21, 0.21, 0.22, 8),
      color: i % 2 ? '#f6c448' : '#303538', position: [0, 0.42 + i * 0.22, 0],
    });
  }
  return mergeColoredParts(parts);
}

function makeCable() {
  return mergeColoredParts([{ geo: new THREE.CylinderGeometry(0.024, 0.024, 1, 5, 1, true), color: '#30353c' }]);
}

const up = new THREE.Vector3(0, 1, 0);
export function prepareSpan(span: PowerSpan) {
  const cables: THREE.Matrix4[] = [];
  for (const wire of span.wires) {
    for (let i = 1; i < wire.length; i++) {
      const a = new THREE.Vector3().copy(wire[i - 1]!);
      const dir = new THREE.Vector3().copy(wire[i]!).sub(a);
      const scale = new THREE.Vector3(1, dir.length() + 0.01, 1);
      const center = a.addScaledVector(dir, 0.5);
      cables.push(new THREE.Matrix4().compose(center, new THREE.Quaternion().setFromUnitVectors(up, dir.normalize()), scale));
    }
  }
  return { a: span.a, b: span.b, cables };
}

export function PowerModels({ spans, camera, subject }: {
  spans: ReturnType<typeof prepareSpan>[]; camera: Vec3; subject: Vec3 | null;
}) {
  const poles = new Set<Pole>();
  const cables: THREE.Matrix4[] = [];
  const eye = new THREE.Vector3(...camera);
  const direction = subject && new THREE.Vector3(...subject).sub(eye);
  const length = direction?.length() ?? 0;
  const ray = direction && new THREE.Ray(eye, direction.normalize());
  const hit = new THREE.Vector3();
  const segA = new THREE.Vector3();
  const segB = new THREE.Vector3();
  function obscures(p: Pole) {
    const base = new THREE.Vector3(p.x, p.y, p.z);
    if (base.distanceToSquared(eye) < 12 ** 2) return true;
    return ray && ray.distanceSqToSegment(base, base.clone().setY(p.y + 9.6), hit) < 1.8 ** 2
      && hit.distanceTo(eye) <= length + 2;
  }
  function wireNearCameraOrSubject(a: Pole, b: Pole) {
    segA.set(a.x, a.y + WIRE_HEIGHT - 0.6, a.z);
    segB.set(b.x, b.y + WIRE_HEIGHT - 0.6, b.z);
    if (ray) {
      const dSq = ray.distanceSqToSegment(segA, segB, hit);
      if (dSq < 2.2 ** 2 && hit.distanceTo(eye) <= length + 4) return true;
    }
    // 避免電線橫跨鏡頭正前方 12 m 內擋住天空
    const ab = segB.clone().sub(segA);
    const lenSq = ab.lengthSq();
    if (lenSq > 1e-4) {
      const t = Math.max(0, Math.min(1, eye.clone().sub(segA).dot(ab) / lenSq));
      const closest = segA.clone().addScaledVector(ab, t);
      if (closest.distanceToSquared(eye) < 12 ** 2) return true;
    }
    return false;
  }
  for (const { a, b, cables: wire } of spans) {
    if (obscures(a) || obscures(b) || wireNearCameraOrSubject(a, b)) continue;
    poles.add(a);
    poles.add(b);
    cables.push(...wire);
  }
  if (!poles.size) return null;
  const transforms = Array.from(poles, p => new THREE.Matrix4().makeRotationY(p.yaw).setPosition(p.x, p.y, p.z));
  return <>
    <DetailInstances make={makePole} transforms={transforms} />
    <DetailInstances make={makeCable} transforms={cables} />
  </>;
}
