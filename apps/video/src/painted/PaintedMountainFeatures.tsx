/**
 * 手繪風山區特色 3D 元件（茶園一排排圓弧茶樹、路旁檳榔樹）。
 * 僅在 `adapted.zones` 含 `mountain` 時渲染，使用 InstancedMesh，僅 3 次 draw call。
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { buildTileClassGrid, TILE_CLASS, tileId, tileOf, type MapWorldIndex } from '../map3d/world.js';
import type { ToonWeather } from '../toon/types.js';
import {
  createBetelPalmGeometry,
  createTeaRowGeometry,
  generateMountainDecorPlacements,
} from './mountainFeatures.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import type { SightlineIndex } from './visibilityCheck.js';

interface PaintedMountainFeaturesProps {
  adapted: AdaptedPaintedScene;
  weather: ToonWeather;
  inShot: (x: number, z: number) => boolean;
  mapIndex?: MapWorldIndex | null;
  sightline?: SightlineIndex;
}

export function PaintedMountainFeatures({ adapted, inShot, mapIndex = null, sightline }: PaintedMountainFeaturesProps) {
  const { teaRows, betelPalms } = useMemo(() => {
    const raw = generateMountainDecorPlacements(adapted);
    const hasMappedRoads = !!mapIndex?.roads.length;
    const grids = new Map<string, Uint8Array>();
    const n = 128;
    const cell = mapIndex ? mapIndex.tileSize / n : 4;
    const landAt = (x: number, z: number) => {
      if (!mapIndex) return TILE_CLASS.ground;
      const { ix, iz } = tileOf(x, z, mapIndex.tileSize);
      const k = tileId(ix, iz);
      let g = grids.get(k);
      if (!g) {
        g = buildTileClassGrid(mapIndex, ix, iz, n);
        grids.set(k, g);
      }
      const gx = Math.max(0, Math.min(n - 1, Math.floor((x - ix * mapIndex.tileSize) / cell)));
      const gz = Math.max(0, Math.min(n - 1, Math.floor((z - iz * mapIndex.tileSize) / cell)));
      return g[gz * n + gx]!;
    };
    // 有真實 OSM 地圖時：茶園與檳榔樹只在 OSM 農田／茶園果園（farmland）區塊恢復，絕不壓路與擋視線；
    // 無地圖降級（如陽明山）維持既有生成並避開鏡頭視線。
    const teaRows = raw.teaRows.filter((row) => {
      if (hasMappedRoads && landAt(row.x, row.z) !== TILE_CLASS.farmland) return false;
      if (sightline?.occludes(row.x, row.y, row.z, 2.2, 1.4)) return false;
      return !inShot(row.x, row.z);
    });
    const betelPalms = raw.betelPalms.filter((p) => {
      if (hasMappedRoads && landAt(p.x, p.z) !== TILE_CLASS.farmland) return false;
      if (sightline?.occludes(p.x, p.y, p.z, 2.4 * p.scale, 11.5 * p.scale)) return false;
      return !inShot(p.x, p.z);
    });
    return { teaRows, betelPalms };
  }, [adapted, inShot, mapIndex, sightline]);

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
    return {
      vertexToon: new THREE.MeshLambertMaterial({ vertexColors: true, color: '#ffffff', flatShading: true }),
      tintedToon: new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true }),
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
            receiveShadow
            frustumCulled={false}
          />
          <instancedMesh
            ref={teaBushRef}
            args={[geoms.teaBush, mats.tintedToon, teaRows.length]}
            castShadow
            receiveShadow
            frustumCulled={false}
          />
        </>
      )}
      {geoms.palm && betelPalms.length > 0 && (
        <instancedMesh
          ref={palmRef}
          args={[geoms.palm, mats.vertexToon, betelPalms.length]}
          castShadow
          receiveShadow
          frustumCulled={false}
        />
      )}
    </group>
  );
}
