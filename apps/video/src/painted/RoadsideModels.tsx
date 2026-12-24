import { SCOOTER_COLORS, type ShopWord } from './housingDetails.js';
import { ShopModels } from './ShopModels.js';
import { DetailInstances, makeCompressor, makeGrille, mountMatrix } from './DetailInstances.js';
import { useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { getAsset } from './assets/registry.js';
import { buildingOcclusionFactor, type Vec3 } from './buildingOcclusion.js';
import type { PaintedTimeline } from './types.js';
import { animalModelScale, animalOrigin, type RoadsideAnimal, type RoadsideBuilding } from './roadsideAssets.js';

interface ModelProps {
  perched?: boolean;
  night?: boolean;
  id: string;
  seed: number;
  frame: number;
  fps: number;
  reactFrame?: number;
  transforms: THREE.Matrix4[];
  roof?: RoadsideBuilding['roof'];
}

/**
 * 只掛載一份素材原型。由 R3F 更新各零件的動作、貼圖與燈光，再把相同零件的
 * 所有位置放進一個 InstancedMesh。原型擁有幾何及材質，這裡只釋放 instance buffer。
 */
function ModelInstances({ id, transforms, ...props }: ModelProps) {
  const Component = getAsset(id)!.Component;
  const prototype = useRef<THREE.Group>(null);
  const output = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    const group = output.current!;
    return () => {
      for (const child of group.children) (child as THREE.InstancedMesh).dispose();
      group.clear();
    };
  }, []);

  useLayoutEffect(() => {
    const source = prototype.current!;
    const group = output.current!;
    source.updateMatrixWorld(true);
    const matrix = new THREE.Matrix4();
    let count = 0;
    // 鳥群羽毛、四肢與窗框有大量同材質的球體和方塊，尺寸差異併入實例矩陣。
    const shapes = new Map<string, THREE.Mesh[]>();
    source.traverse(part => {
      if (!(part instanceof THREE.Mesh)) return;
      const geo = part.geometry;
      const shared = geo instanceof THREE.SphereGeometry || geo instanceof THREE.BoxGeometry;
      const key = shared ? geo.type + part.material.uuid : part.uuid;
      const parts = shapes.get(key) ?? [];
      parts.push(part);
      shapes.set(key, parts);
    });
    const ratio = new THREE.Vector3();
    for (const parts of shapes.values()) {
      const part = parts[0]!;
      const size = transforms.length * parts.length;
      let batch = group.children[count++] as THREE.InstancedMesh | undefined;
      if (batch && batch.instanceMatrix.count < size) {
        // 保持 children 與原型的遍歷順序。
        batch.instanceMatrix.dispose();
        batch.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(size * 16), 16);
      }
      if (!batch) {
        const next = new THREE.InstancedMesh(part.geometry, part.material, size);
        group.add(next);
        batch = next;
      }
      batch.geometry = part.geometry;
      batch.material = part.material;
      batch.count = size;
      // 實心低多邊形零件皆投射與接收真實太陽陰影；半透明接地圓片不投射陰影
      const mat = Array.isArray(part.material) ? part.material[0] : part.material;
      const isSolid = mat ? mat.depthWrite !== false && !mat.transparent : true;
      batch.castShadow = isSolid;
      batch.receiveShadow = isSolid;
      let i = 0;
      for (const piece of parts) {
        const g = piece.geometry;
        const base = part.geometry;
        ratio.setScalar(1);
        if (g instanceof THREE.SphereGeometry && base instanceof THREE.SphereGeometry) {
          ratio.setScalar(g.parameters.radius / base.parameters.radius);
        } else if (g instanceof THREE.BoxGeometry && base instanceof THREE.BoxGeometry) {
          const a = g.parameters;
          const b = base.parameters;
          ratio.set(a.width / b.width, a.height / b.height, a.depth / b.depth);
        }
        for (const transform of transforms) {
          batch.setMatrixAt(i++, matrix.multiplyMatrices(transform, piece.matrixWorld).scale(ratio));
        }
      }
      batch.instanceMatrix.needsUpdate = true;
      batch.boundingSphere = null;
    }
    while (group.children.length > count) {
      const mesh = group.children.at(-1) as THREE.InstancedMesh;
      group.remove(mesh);
      mesh.dispose();
    }
  });

  return (
    <>
      <group ref={prototype} visible={false}><Component {...props} externalUnits /></group>
      <group ref={output} />
    </>
  );
}

export function BuildingModels({ night, buildings, camera, subject, frame, fps }: {
  night?: boolean;
  buildings: RoadsideBuilding[];
  camera: Vec3;
  subject: Vec3 | null;
  frame: number;
  fps: number;
}) {
  const batches = new Map<string, ModelProps>();
  const scooters = SCOOTER_COLORS.map(() => [] as THREE.Matrix4[]);
  const signs = new Map<ShopWord, THREE.Matrix4[]>();
  const grilles: THREE.Matrix4[] = [];
  const units: THREE.Matrix4[] = [];
  for (const item of buildings) {
    const { building: b, id } = item;
    const hidden = subject ? buildingOcclusionFactor(camera, subject, item) : 0;
    if (hidden >= 0.999) continue;
    const transform = new THREE.Matrix4().makeRotationY(item.yaw);
    transform.scale(new THREE.Vector3(1, item.scaleY * (1 - hidden), 1));
    transform.setPosition(b.cx, item.baseY, b.cz);
    for (const window of item.facade.grilles) grilles.push(mountMatrix(transform, window));
    for (const unit of item.facade.units) units.push(mountMatrix(transform, unit));
    const { sign } = item.shop;
    if (sign) {
      const list = signs.get(sign.word) ?? [];
      list.push(mountMatrix(transform, sign));
      signs.set(sign.word, list);
    }
    if (item.shop.scooters.length) {
      // 機車比例及貼地高度不受樓高影響。
      const ground = new THREE.Matrix4().makeRotationY(item.yaw).setPosition(b.cx, item.baseY, b.cz);
      for (const bike of item.shop.scooters) {
        scooters[bike.paint]!.push(mountMatrix(ground, bike).scale(new THREE.Vector3(1, 1 - hidden, 1)));
      }
    }
    // 限制同一模型的材質組數，整個近景共用（支援 3 種檳榔攤等變化）。
    const seed = 1 + (Math.abs(item.seed) % (id === 'betel-nut-stand' ? 3 : 2));
    const key = id + seed + (item.roof ? '-roof' : '');
    const batch: ModelProps = batches.get(key) ?? { id, seed, frame, fps, night, roof: item.roof, transforms: [] };
    batch.transforms.push(transform);
    batches.set(key, batch);
  }
  return <>
    {Array.from(batches, ([key, props]) => <ModelInstances key={key} {...props} />)}
    <ShopModels scooters={scooters} signs={signs} />
    {grilles.length > 0 && <DetailInstances make={makeGrille} transforms={grilles} />}
    {units.length > 0 && <DetailInstances make={makeCompressor} transforms={units} />}
  </>;
}

export function AnimalModels({ animals, frame, timeline, heightAt }: {
  heightAt: (x: number, z: number) => number;
  animals: RoadsideAnimal[];
  frame: number;
  timeline: PaintedTimeline;
}) {
  return <>{animals.map(a => {
    const distance = getAsset(a.id)!.reactDistanceM;
    const approach = distance ? Math.sqrt(Math.max(0, distance ** 2 - a.sideM ** 2)) : 0;
    const reactFrame = distance
      ? Math.ceil(timeline.videoMsAtRouteDist(Math.max(0, a.distM - approach)) * timeline.fps / 1000)
      : undefined;
    const transform = new THREE.Matrix4().makeRotationY(a.yaw);
    const scale = animalModelScale(a);
    transform.scale(new THREE.Vector3().setScalar(scale));
    const origin = animalOrigin({ ...a, scale }, frame, reactFrame, timeline.fps, heightAt);
    transform.setPosition(origin.x, origin.y + (a.perched ? 0 : 0.08), origin.z);
    return (
      <ModelInstances key={a.distM} perched={a.perched} id={a.id} seed={a.seed} fps={timeline.fps}
        frame={frame} reactFrame={reactFrame} transforms={[transform]} />
    );
  })}</>;
}
