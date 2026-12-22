/**
 * 手繪風路人加油團 3D 元件（InstancedMesh 繪製身體、手臂、彩旗，加上面向鏡頭／路線的手繪舉牌）。
 * 所有動作（揮手、舉牌、搖旗、跳一下）嚴格由 frame 與固定種子決定，不隨機跳動。
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { getPainterlyGradientMap } from '../toon/toonMaterial.js';
import type { ToonWeather } from '../toon/types.js';
import { getWeatherPalette } from '../toon/weatherMath.js';
import {
  buildCheerCrowdPlacements,
  cheerVisibility,
  createCheerFlagPennantGeometry,
  createCheerFlagPoleGeometry,
  createCheerSignTexture,
  createSpectatorArmGeometry,
  createSpectatorBaseGeometry,
  createSpectatorShirtGeometry,
  type CheerSpectatorPlacement,
} from './cheerCrowds.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

interface PaintedCheerCrowdsProps {
  adapted: AdaptedPaintedScene;
  frame: number;
  fps: number;
  cameraPosition: readonly [number, number, number];
  subjectPosition: readonly [number, number, number] | null;
  weather: ToonWeather;
}

const SIGN_VISIBLE_MAX_DIST_M = 420;

export function PaintedCheerCrowds({
  adapted,
  frame,
  fps,
  cameraPosition,
  subjectPosition,
  weather,
}: PaintedCheerCrowdsProps) {
  const palette = getWeatherPalette(weather);
  const { spectators } = useMemo(() => buildCheerCrowdPlacements(adapted), [adapted]);

  const flagBearers = useMemo(() => spectators.filter((s) => s.action === 'flag'), [spectators]);
  const signBearers = useMemo(
    () => spectators.filter((s) => s.action === 'sign' && s.signText !== null),
    [spectators],
  );

  const baseRef = useRef<THREE.InstancedMesh>(null);
  const shirtRef = useRef<THREE.InstancedMesh>(null);
  const armRef = useRef<THREE.InstancedMesh>(null);
  const flagPoleRef = useRef<THREE.InstancedMesh>(null);
  const flagPennantRef = useRef<THREE.InstancedMesh>(null);

  const geoms = useMemo(
    () => ({
      base: createSpectatorBaseGeometry(),
      shirt: createSpectatorShirtGeometry(),
      arm: createSpectatorArmGeometry(),
      flagPole: createCheerFlagPoleGeometry(),
      flagPennant: createCheerFlagPennantGeometry(),
      signPlane: new THREE.PlaneGeometry(4.4, 2.2),
      signPole: new THREE.CylinderGeometry(0.06, 0.07, 1.6, 5),
    }),
    [],
  );

  const mats = useMemo(() => {
    const gradientMap = getPainterlyGradientMap();
    return {
      vertexToon: new THREE.MeshToonMaterial({ vertexColors: true, color: '#ffffff', gradientMap }),
      tintedToon: new THREE.MeshToonMaterial({ color: '#ffffff', gradientMap }),
      flagMat: new THREE.MeshToonMaterial({ color: '#ffffff', side: THREE.DoubleSide, gradientMap }),
      poleMat: new THREE.MeshToonMaterial({ color: '#8c5a3c', gradientMap }),
    };
  }, []);

  // 每組 (signText, styleIdx) 只建立一次 CanvasTexture 與 Material
  const signMaterials = useMemo(() => {
    const map = new Map<string, { tex: THREE.CanvasTexture; mat: THREE.MeshBasicMaterial }>();
    for (const s of signBearers) {
      const key = `${s.signText}|${s.signStyleIdx}`;
      if (map.has(key)) continue;
      const tex = createCheerSignTexture(s.signText!, s.signStyleIdx);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        side: THREE.DoubleSide,
      });
      map.set(key, { tex, mat });
    }
    return map;
  }, [signBearers]);

  useEffect(
    () => () => {
      Object.values(geoms).forEach((g) => g.dispose());
      Object.values(mats).forEach((m) => m.dispose());
    },
    [geoms, mats],
  );

  useEffect(
    () => () => {
      for (const entry of signMaterials.values()) {
        entry.tex.dispose();
        entry.mat.dispose();
      }
    },
    [signMaterials],
  );

  // 初始化靜態顏色（衣服、彩旗）
  useLayoutEffect(() => {
    const color = new THREE.Color();
    if (shirtRef.current) {
      spectators.forEach((s, i) => {
        color.set(s.shirtColor);
        shirtRef.current!.setColorAt(i, color);
      });
      if (shirtRef.current.instanceColor) shirtRef.current.instanceColor.needsUpdate = true;
    }
    if (flagPennantRef.current) {
      flagBearers.forEach((s, i) => {
        color.set(s.flagColor);
        flagPennantRef.current!.setColorAt(i, color);
      });
      if (flagPennantRef.current.instanceColor) flagPennantRef.current.instanceColor.needsUpdate = true;
    }
  }, [spectators, flagBearers]);

  // 逐格更新路人動作（揮手、舉牌、搖旗、跳一下），完全由 frame 決定
  const timeSec = frame / Math.max(1, fps);
  useLayoutEffect(() => {
    if (spectators.length === 0) return;

    const dummy = new THREE.Object3D();
    const armDummy = new THREE.Object3D();
    const flagDummy = new THREE.Object3D();
    const windMult = palette.windSpeed;

    let armIdx = 0;
    let flagIdx = 0;

    for (let i = 0; i < spectators.length; i++) {
      const s = spectators[i]!;
      const scale = s.scale * cheerVisibility(s, cameraPosition, subjectPosition);
      const bob =
        s.action === 'jump'
          ? Math.abs(Math.sin(timeSec * 4.4 + s.phase)) * 0.58 * scale
          : Math.abs(Math.sin(timeSec * 2.4 + s.phase)) * 0.08 * scale;
      const swayZ = Math.sin(timeSec * 2.8 + s.phase) * 0.05;

      dummy.position.set(s.x, s.y + bob, s.z);
      dummy.rotation.set(0, s.facingYaw, swayZ);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      baseRef.current?.setMatrixAt(i, dummy.matrix);
      shirtRef.current?.setMatrixAt(i, dummy.matrix);

      // 左右雙臂（每個人 2 隻手臂）
      const cosY = Math.cos(s.facingYaw);
      const sinY = Math.sin(s.facingYaw);
      for (const side of [-1, 1] as const) {
        const localX = side * 0.25 * scale;
        const shX = s.x + localX * cosY;
        const shZ = s.z - localX * sinY;
        const shY = s.y + bob + 1.28 * scale;

        let roll = side * 0.35;
        let pitch = 0;
        if (s.action === 'wave') {
          roll = side * (0.28 + Math.sin(timeSec * 6.5 + s.phase + (side > 0 ? 0.5 : 0)) * 0.42);
        } else if (s.action === 'jump') {
          roll = side * (0.18 + Math.sin(timeSec * 5.2 + s.phase) * 0.28);
        } else if (s.action === 'sign') {
          roll = side * 0.14;
          pitch = 0.22;
        } else if (s.action === 'flag') {
          roll =
            side > 0
              ? 0.24 + Math.sin(timeSec * 5.4 * windMult + s.phase) * 0.36
              : -2.45; // 左手自然下垂，右手高舉搖旗
        }

        armDummy.position.set(shX, shY, shZ);
        armDummy.rotation.set(pitch, s.facingYaw, roll);
        armDummy.scale.setScalar(scale);
        armDummy.updateMatrix();
        armRef.current?.setMatrixAt(armIdx++, armDummy.matrix);
      }

      if (s.action === 'flag') {
        const handOffX = 0.32 * scale;
        const fx = s.x + handOffX * cosY;
        const fz = s.z - handOffX * sinY;
        const fy = s.y + bob + 1.62 * scale;
        const wave = Math.sin(timeSec * 5.4 * windMult + s.phase) * 0.42;

        flagDummy.position.set(fx, fy, fz);
        flagDummy.rotation.set(0.12, s.facingYaw, wave);
        flagDummy.scale.setScalar(scale * 1.15);
        flagDummy.updateMatrix();
        flagPoleRef.current?.setMatrixAt(flagIdx, flagDummy.matrix);

        // 旗面多一點迎風擺動
        flagDummy.rotation.set(0.12, s.facingYaw + Math.sin(timeSec * 8 * windMult + s.phase) * 0.25, wave);
        flagDummy.updateMatrix();
        flagPennantRef.current?.setMatrixAt(flagIdx, flagDummy.matrix);
        flagIdx++;
      }
    }

    for (const ref of [baseRef, shirtRef, armRef, flagPoleRef, flagPennantRef]) {
      if (ref.current) ref.current.instanceMatrix.needsUpdate = true;
    }
  }, [spectators, timeSec, palette.windSpeed, cameraPosition, subjectPosition]);

  if (spectators.length === 0) return null;

  // 只渲染距離鏡頭 SIGN_VISIBLE_MAX_DIST_M 內的舉牌，面向鏡頭微仰讓空拍視角清楚可讀
  const visibleSigns: Array<{
    s: CheerSpectatorPlacement;
    yaw: number;
    pitch: number;
    bobY: number;
    distBoost: number;
  }> = [];
  for (const s of signBearers) {
    const dx = cameraPosition[0] - s.x;
    const dz = cameraPosition[2] - s.z;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist > SIGN_VISIBLE_MAX_DIST_M) continue;
    const dy = cameraPosition[1] - (s.y + 2.35 * s.scale);
    const yaw = Math.atan2(dx, dz);
    // 略微仰起面向空拍鏡頭（限制仰角在 -0.45..0 rad，讓看板自然不躺平）
    const pitch = -Math.min(0.42, Math.max(0.08, Math.atan2(Math.max(0, dy), Math.max(10, horizDist)) * 0.55));
    const bobY = Math.sin(timeSec * 3.8 + s.phase) * 0.22;
    const distBoost = Math.max(1.0, Math.min(1.85, horizDist / 95));
    visibleSigns.push({ s, yaw, pitch, bobY, distBoost });
  }

  return (
    <group>
      <instancedMesh
        ref={baseRef}
        args={[geoms.base, mats.vertexToon, spectators.length]}
        frustumCulled={false}
      />
      <instancedMesh
        ref={shirtRef}
        args={[geoms.shirt, mats.tintedToon, spectators.length]}
        frustumCulled={false}
      />
      <instancedMesh
        ref={armRef}
        args={[geoms.arm, mats.vertexToon, spectators.length * 2]}
        frustumCulled={false}
      />
      {flagBearers.length > 0 && (
        <>
          <instancedMesh
            ref={flagPoleRef}
            args={[geoms.flagPole, mats.vertexToon, flagBearers.length]}
            frustumCulled={false}
          />
          <instancedMesh
            ref={flagPennantRef}
            args={[geoms.flagPennant, mats.flagMat, flagBearers.length]}
            frustumCulled={false}
          />
        </>
      )}
      {visibleSigns.map(({ s, yaw, pitch, bobY, distBoost }) => {
        const entry = signMaterials.get(`${s.signText}|${s.signStyleIdx}`);
        if (!entry) return null;
        const visibility = cheerVisibility(s, cameraPosition, subjectPosition);
        if (visibility < 0.01) return null;
        const boardScale = Math.max(1.05, s.scale * 0.52) * distBoost * visibility;
        const boardY = s.y + (2.1 * s.scale + bobY) * visibility + 0.9 * boardScale;
        return (
          <group key={s.id} position={[s.x, boardY, s.z]} rotation={[0, yaw, 0]}>
            <mesh
              position={[-0.85 * boardScale, -1.05 * boardScale, -0.05]}
              geometry={geoms.signPole}
              material={mats.poleMat}
              scale={boardScale}
            />
            <mesh
              position={[0.85 * boardScale, -1.05 * boardScale, -0.05]}
              geometry={geoms.signPole}
              material={mats.poleMat}
              scale={boardScale}
            />
            <mesh
              rotation={[pitch, 0, 0]}
              scale={boardScale}
              geometry={geoms.signPlane}
              material={entry.mat}
            />
          </group>
        );
      })}
    </group>
  );
}
