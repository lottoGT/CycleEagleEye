/**
 * 手繪風山區特色 3D 元件（茶園一排排圓弧茶樹、路旁檳榔樹）。
 * 僅在 `adapted.zones` 含 `mountain` 時渲染，使用 InstancedMesh，僅 3 次 draw call。
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { getPainterlyGradientMap } from '../toon/toonMaterial.js';
import type { ToonWeather } from '../toon/types.js';
import {
  createBetelPalmGeometry,
  createTeaRowGeometry,
  generateMountainDecorPlacements,
} from './mountainFeatures.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

interface PaintedMountainFeaturesProps {
  adapted: AdaptedPaintedScene;
  weather: ToonWeather;
  inShot: (x: number, z: number) => boolean;
}

export function PaintedMountainFeatures({ adapted, inShot }: PaintedMountainFeaturesProps) {
  const { teaRows, betelPalms } = useMemo(
    () => {
      const { teaRows, betelPalms } = generateMountainDecorPlacements(adapted);
      return { teaRows, betelPalms: betelPalms.filter(p => !inShot(p.x, p.z)) };
    },
    [adapted, inShot],
  );

  const hasAny = teaRows.length > 0 || betelPalms.length > 0;

  const teaSoilRef = useRef<THREE.InstancedMesh>(null);
  const teaBushRef = useRef<THREE.InstancedMesh>(null);
  const palmRef = useRef<THREE.InstancedMesh>(null);

  const geoms = useMemo(() => {
    if (!hasAny) return null;
    const tea = teaRows.length > 0 ? createTeaRowGeometry() : null;
    const palm = betelPalms.length > 0 ? createBetelPalmGeometry() : null;
    return {
      teaSoil: tea?.soilGeo ?? null,
      teaBush: tea?.bushGeo ?? null,
      palm,
    };
  }, [hasAny, teaRows.length, betelPalms.length]);

  const mats = useMemo(() => {
    const gradientMap = getPainterlyGradientMap();
    return {
      vertexToon: new THREE.MeshToonMaterial({ vertexColors: true, color: '#ffffff', gradientMap }),
      tintedToon: new THREE.MeshToonMaterial({ color: '#ffffff', gradientMap }),
    };
  }, []);

  useEffect(
    () => () => {
      if (geoms) {
        geoms.teaSoil?.dispose();
        geoms.teaBush?.dispose();
        geoms.palm?.dispose();
      }
      mats.vertexToon.dispose();
      mats.tintedToon.dispose();
    },
    [geoms, mats],
  );

  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    if (teaSoilRef.current && teaBushRef.current && teaRows.length > 0) {
      teaRows.forEach((row, i) => {
        dummy.position.set(row.x, row.y, row.z);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(row.pitch, row.yaw, row.roll);
        dummy.scale.set(1.0, row.heightScale, row.lengthScale);
        dummy.updateMatrix();
        teaSoilRef.current!.setMatrixAt(i, dummy.matrix);
        teaBushRef.current!.setMatrixAt(i, dummy.matrix);
        color.set(row.colorHex);
        teaBushRef.current!.setColorAt(i, color);
      });
      teaSoilRef.current.instanceMatrix.needsUpdate = true;
      teaBushRef.current.instanceMatrix.needsUpdate = true;
      if (teaBushRef.current.instanceColor) teaBushRef.current.instanceColor.needsUpdate = true;
    }

    if (palmRef.current && betelPalms.length > 0) {
      betelPalms.forEach((p, i) => {
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(p.leanX, p.yaw, p.leanZ);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        palmRef.current!.setMatrixAt(i, dummy.matrix);
      });
      palmRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [teaRows, betelPalms]);

  if (!hasAny || !geoms) return null;

  return (
    <group>
      {geoms.teaSoil && geoms.teaBush && teaRows.length > 0 && (
        <>
          <instancedMesh
            ref={teaSoilRef}
            args={[geoms.teaSoil, mats.vertexToon, teaRows.length]}
            frustumCulled={false}
          />
          <instancedMesh
            ref={teaBushRef}
            args={[geoms.teaBush, mats.tintedToon, teaRows.length]}
            frustumCulled={false}
          />
        </>
      )}
      {geoms.palm && betelPalms.length > 0 && (
        <instancedMesh
          ref={palmRef}
          args={[geoms.palm, mats.vertexToon, betelPalms.length]}
          frustumCulled={false}
        />
      )}
    </group>
  );
}
