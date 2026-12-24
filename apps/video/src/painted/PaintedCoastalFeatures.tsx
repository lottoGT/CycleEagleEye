/**
 * 手繪風沿海特色 3D 元件（風力發電機轉動葉片、魚塭水面＋旋轉打氣水車、七股鹽山）。
 * 全數採 InstancedMesh 與合併低多邊形幾何，由 frame 決定動畫，無對應 OSM 資料時不渲染任何物件。
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { ToonWeather } from '../toon/types.js';
import { getWeatherPalette } from '../toon/weatherMath.js';
import {
  createAeratorBodyGeometry,
  createAeratorSplashGeometry,
  createAeratorWheelGeometry,
  createAquaculturePondGeometry,
  createSaltPileGeometry,
  createWindTurbineRotorGeometry,
  createWindTurbineTowerGeometry,
  extractCoastalFeaturePlacements,
} from './coastalFeatures.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

interface PaintedCoastalFeaturesProps {
  adapted: AdaptedPaintedScene;
  frame: number;
  fps: number;
  weather: ToonWeather;
  sunDirection: readonly [number, number, number];
}

export function PaintedCoastalFeatures({
  adapted,
  frame,
  fps,
  weather,
}: PaintedCoastalFeaturesProps) {
  const palette = getWeatherPalette(weather);
  const { windTurbines, aquacultures, saltPiles } = useMemo(
    () => extractCoastalFeaturePlacements(adapted),
    [adapted],
  );
  const allAerators = useMemo(
    () => aquacultures.flatMap((pond) => pond.aerators),
    [aquacultures],
  );

  const hasAny = windTurbines.length > 0 || aquacultures.length > 0 || saltPiles.length > 0;

  const towerRef = useRef<THREE.InstancedMesh>(null);
  const rotorRef = useRef<THREE.InstancedMesh>(null);
  const pondRef = useRef<THREE.InstancedMesh>(null);
  const aeratorBodyRef = useRef<THREE.InstancedMesh>(null);
  const aeratorWheelRef = useRef<THREE.InstancedMesh>(null);
  const aeratorSplashRef = useRef<THREE.InstancedMesh>(null);
  const saltRef = useRef<THREE.InstancedMesh>(null);

  const geoms = useMemo(() => {
    if (!hasAny) return null;
    return {
      tower: windTurbines.length > 0 ? createWindTurbineTowerGeometry() : null,
      rotor: windTurbines.length > 0 ? createWindTurbineRotorGeometry() : null,
      pond: aquacultures.length > 0 ? createAquaculturePondGeometry() : null,
      aeratorBody: allAerators.length > 0 ? createAeratorBodyGeometry() : null,
      aeratorWheel: allAerators.length > 0 ? createAeratorWheelGeometry() : null,
      aeratorSplash: allAerators.length > 0 ? createAeratorSplashGeometry() : null,
      salt: saltPiles.length > 0 ? createSaltPileGeometry() : null,
    };
  }, [hasAny, windTurbines.length, aquacultures.length, allAerators.length, saltPiles.length]);

  const mats = useMemo(() => {
    return {
      toon: new THREE.MeshLambertMaterial({ vertexColors: true, color: '#ffffff', flatShading: true }),
      splash: new THREE.MeshBasicMaterial({
        vertexColors: true,
        color: '#ffffff',
        transparent: true,
        opacity: 0.78,
      }),
    };
  }, []);

  useEffect(
    () => () => {
      if (geoms) {
        Object.values(geoms).forEach((g) => g?.dispose());
      }
      mats.toon.dispose();
      mats.splash.dispose();
    },
    [geoms, mats],
  );

  // 靜態物件矩陣（塔柱、魚塭池、水車機座、七股鹽山）
  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();

    if (towerRef.current) {
      windTurbines.forEach((wt, i) => {
        const s = wt.hubHeightM / 60;
        dummy.position.set(wt.x, wt.y - 0.5, wt.z);
        dummy.rotation.set(0, wt.yaw, 0);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        towerRef.current!.setMatrixAt(i, dummy.matrix);
      });
      towerRef.current.instanceMatrix.needsUpdate = true;
    }

    if (pondRef.current) {
      aquacultures.forEach((p, i) => {
        dummy.position.set(p.x, p.y - 0.05, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.widthM, 1, p.depthM);
        dummy.updateMatrix();
        pondRef.current!.setMatrixAt(i, dummy.matrix);
      });
      pondRef.current.instanceMatrix.needsUpdate = true;
    }

    if (aeratorBodyRef.current) {
      allAerators.forEach((a, i) => {
        dummy.position.set(a.x, a.y, a.z);
        dummy.rotation.set(0, a.yaw, 0);
        dummy.scale.setScalar(1.35);
        dummy.updateMatrix();
        aeratorBodyRef.current!.setMatrixAt(i, dummy.matrix);
      });
      aeratorBodyRef.current.instanceMatrix.needsUpdate = true;
    }

    if (saltRef.current) {
      saltPiles.forEach((sp, i) => {
        dummy.position.set(sp.x, sp.y - 0.4, sp.z);
        dummy.rotation.set(0, sp.yaw, 0);
        dummy.scale.set(sp.radiusM / 38, sp.heightM / 20, sp.radiusM / 38);
        dummy.updateMatrix();
        saltRef.current!.setMatrixAt(i, dummy.matrix);
      });
      saltRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [windTurbines, aquacultures, allAerators, saltPiles]);

  // 動態物件（風車葉片旋轉、水車拍水葉輪轉動與水花脈動）
  const timeSec = frame / Math.max(1, fps);
  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();

    if (rotorRef.current && windTurbines.length > 0) {
      windTurbines.forEach((wt, i) => {
        const s = wt.hubHeightM / 60;
        const hubForward = 3.2 * s;
        const hubX = wt.x + Math.sin(wt.yaw) * hubForward;
        const hubZ = wt.z + Math.cos(wt.yaw) * hubForward;
        const hubY = wt.y - 0.5 + 60.2 * s;
        const spin = wt.spinPhase + timeSec * wt.spinSpeed * palette.windSpeed;

        dummy.position.set(hubX, hubY, hubZ);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(0, wt.yaw, -spin);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        rotorRef.current!.setMatrixAt(i, dummy.matrix);
      });
      rotorRef.current.instanceMatrix.needsUpdate = true;
    }

    if (aeratorWheelRef.current && allAerators.length > 0) {
      allAerators.forEach((a, i) => {
        const spin = a.phase + timeSec * 7.5;
        dummy.position.set(a.x, a.y + 0.35, a.z);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(spin, a.yaw, 0);
        dummy.scale.setScalar(1.35);
        dummy.updateMatrix();
        aeratorWheelRef.current!.setMatrixAt(i, dummy.matrix);

        if (aeratorSplashRef.current) {
          const pulse = 1.0 + Math.sin(timeSec * 9.0 + a.phase) * 0.16;
          dummy.position.set(a.x, a.y + 0.08, a.z);
          dummy.rotation.order = 'XYZ';
          dummy.rotation.set(0, a.yaw, 0);
          dummy.scale.set(1.35 * pulse, 1.15 + (pulse - 1) * 1.4, 1.35 * pulse);
          dummy.updateMatrix();
          aeratorSplashRef.current.setMatrixAt(i, dummy.matrix);
        }
      });
      aeratorWheelRef.current.instanceMatrix.needsUpdate = true;
      if (aeratorSplashRef.current) aeratorSplashRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [windTurbines, allAerators, timeSec, palette.windSpeed]);

  if (!hasAny || !geoms) return null;

  return (
    <group>
      {geoms.tower && geoms.rotor && windTurbines.length > 0 && (
        <>
          <instancedMesh
            ref={towerRef}
            args={[geoms.tower, mats.toon, windTurbines.length]}
            castShadow
            receiveShadow
            frustumCulled={false}
          />
          <instancedMesh
            ref={rotorRef}
            args={[geoms.rotor, mats.toon, windTurbines.length]}
            castShadow
            receiveShadow
            frustumCulled={false}
          />
        </>
      )}
      {geoms.pond && aquacultures.length > 0 && (
        <instancedMesh
          ref={pondRef}
          args={[geoms.pond, mats.toon, aquacultures.length]}
          receiveShadow
          frustumCulled={false}
        />
      )}
      {geoms.aeratorBody && geoms.aeratorWheel && geoms.aeratorSplash && allAerators.length > 0 && (
        <>
          <instancedMesh
            ref={aeratorBodyRef}
            args={[geoms.aeratorBody, mats.toon, allAerators.length]}
            castShadow
            receiveShadow
            frustumCulled={false}
          />
          <instancedMesh
            ref={aeratorWheelRef}
            args={[geoms.aeratorWheel, mats.toon, allAerators.length]}
            castShadow
            receiveShadow
            frustumCulled={false}
          />
          <instancedMesh
            ref={aeratorSplashRef}
            args={[geoms.aeratorSplash, mats.splash, allAerators.length]}
            frustumCulled={false}
          />
        </>
      )}
      {geoms.salt && saltPiles.length > 0 && (
        <instancedMesh
          ref={saltRef}
          args={[geoms.salt, mats.toon, saltPiles.length]}
          castShadow
          receiveShadow
          frustumCulled={false}
        />
      )}
    </group>
  );
}
