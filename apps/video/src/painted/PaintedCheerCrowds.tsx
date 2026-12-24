/**
 * 手繪風路人加油團 3D 元件（InstancedMesh 繪製身體、手臂、彩旗，加上面向鏡頭／路線的手繪舉牌）。
 * 所有動作（揮手、舉牌、搖旗、跳一下）嚴格由 frame 與固定種子決定，不隨機跳動。
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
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
  formatRiderCheerSign,
  type CheerSpectatorPlacement,
} from './cheerCrowds.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { SummitSpotlightCameraInfo } from './paintedDirector.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

interface PaintedCheerCrowdsProps {
  adapted: AdaptedPaintedScene;
  frame: number;
  fps: number;
  cameraPosition: readonly [number, number, number];
  subjectPosition: readonly [number, number, number] | null;
  weather: ToonWeather;
  /** 坡頂逐人特寫期間：縮小並外移舉牌，且指名牌僅在本人槽位顯示，其餘改通用加油字 */
  summitSpotlight?: SummitSpotlightCameraInfo;
}

const SIGN_VISIBLE_MAX_DIST_M = 420;
const SUMMIT_GENERIC_SIGNS = ['加油！', '衝啊～'] as const;
const FINISH_ARCH_POST_HEIGHT_M = 8.4;

/**
 * 坡頂特寫段落內單一路人的固定可見度（僅 0 或 1，完全不依車手位置縮放）：
 * - 距鏡頭過近（< 12 m）→ 隱藏；
 * - 站在鏡頭與坡頂車手通道（anchorDistM - 10..+4 m、右車道 1.1..3.1 m）之間 → 隱藏；
 * - 舉牌視線會穿過終點木拱門彩旗區（避免標語被彩旗裁切一半）→ 隱藏該持牌人與其舉牌；
 * - 其餘路人整段維持完整顯示（1），絕不隨車手位置縮放。
 */
export function resolveSummitSpectatorVisibility(
  spectator: CheerSpectatorPlacement,
  adapted: Pick<AdaptedPaintedScene, 'route' | 'totalRouteDistM' | 'finishPoint'>,
  cameraPosition: readonly [number, number, number],
  summitSpotlight: Pick<SummitSpotlightCameraInfo, 'anchorDistM' | 'hasLandmark'>,
): 0 | 1 {
  const camHorizDist = Math.hypot(cameraPosition[0] - spectator.x, cameraPosition[2] - spectator.z);
  if (camHorizDist < 12) return 0;

  // 1. 檢查路人是否擋在固定坡頂鏡頭與車手通過通道之間（僅檢查鏡頭→車手前方段 0.05..0.96，背後的路人不受影響）
  for (let delta = -10; delta <= 4; delta += 2) {
    const dist = Math.max(0, Math.min(adapted.totalRouteDistM, summitSpotlight.anchorDistM + delta));
    const rp = sampleRouteAtDistance(adapted.route, dist, PAINTED_ROUTE_TANGENT_WINDOW_M);
    for (const lane of [1.1, 2.1, 3.1]) {
      const rx = rp.x + rp.rx * lane;
      const rz = rp.z + rp.rz * lane;
      const dx = rx - cameraPosition[0];
      const dz = rz - cameraPosition[2];
      const len2 = Math.max(0.01, dx * dx + dz * dz);
      const tRaw = ((spectator.x - cameraPosition[0]) * dx + (spectator.z - cameraPosition[2]) * dz) / len2;
      if (tRaw > 0.05 && tRaw < 0.96) {
        const perp = Math.hypot(
          spectator.x - cameraPosition[0] - dx * tRaw,
          spectator.z - cameraPosition[2] - dz * tRaw,
        );
        if (perp < 4.5) return 0;
      }
    }
  }

  // 2. 若為舉牌人，檢查鏡頭望向牌面的射線是否穿過終點彩旗拱門上方彩旗區（避免舉牌被彩旗遮住一半）
  if (spectator.action === 'sign' && spectator.signText) {
    const fin = adapted.finishPoint;
    const finSample = sampleRouteAtDistance(adapted.route, fin.distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const halfSpan = PAINTED_ROAD_HALF_WIDTH_M + 0.8;
    const bx = spectator.x - Math.sin(spectator.facingYaw) * 2.6;
    const bz = spectator.z - Math.cos(spectator.facingYaw) * 2.6;
    const distBoost = Math.max(1.0, Math.min(1.85, camHorizDist / 95));
    const boardScale = Math.max(0.45, Math.max(1.05, spectator.scale * 0.52) * distBoost * 0.42);
    const by = spectator.y + 2.1 * spectator.scale * 0.72 + 0.9 * boardScale;
    const rdx = bx - cameraPosition[0];
    const rdy = by - cameraPosition[1];
    const rdz = bz - cameraPosition[2];
    const denom = rdx * finSample.tx + rdz * finSample.tz;
    if (Math.abs(denom) > 1e-4) {
      const u = ((fin.x - cameraPosition[0]) * finSample.tx + (fin.z - cameraPosition[2]) * finSample.tz) / denom;
      if (u > 0.05 && u < 0.98) {
        const ix = cameraPosition[0] + rdx * u;
        const iy = cameraPosition[1] + rdy * u;
        const iz = cameraPosition[2] + rdz * u;
        const localX = (ix - fin.x) * finSample.rx + (iz - fin.z) * finSample.rz;
        const localY = iy - fin.y;
        if (
          Math.abs(localX) <= halfSpan + 0.5 &&
          localY >= FINISH_ARCH_POST_HEIGHT_M - 3.6 &&
          localY <= FINISH_ARCH_POST_HEIGHT_M + 1.2
        ) {
          return 0;
        }
      }
    }
  }

  return 1;
}

/** 計算單一路人在該格的最終縮放值（非坡頂主線不變；坡頂特寫固定為完整大小或 0，不隨車手縮放） */
export function resolveCheerSpectatorScale(
  spectator: CheerSpectatorPlacement,
  adapted: Pick<AdaptedPaintedScene, 'route' | 'totalRouteDistM' | 'finishPoint'>,
  cameraPosition: readonly [number, number, number],
  subjectPosition: readonly [number, number, number] | null,
  summitSpotlight?: Pick<SummitSpotlightCameraInfo, 'anchorDistM' | 'hasLandmark'>,
): number {
  if (!summitSpotlight) {
    return spectator.scale * cheerVisibility(spectator, cameraPosition, subjectPosition);
  }
  const vis = resolveSummitSpectatorVisibility(spectator, adapted, cameraPosition, summitSpotlight);
  if (vis === 0) return 0;
  return spectator.scale * (spectator.action === 'sign' ? 0.82 : 1);
}

/** 解析坡頂特寫槽位內實際應顯示的舉牌文字：指名牌只出現在本人的槽位，否則換通用加油字 */
export function resolveSummitCheerSignText(
  signText: string,
  riders: ReadonlyArray<{ riderId: string; name: string }>,
  summitSpotlight?: Pick<SummitSpotlightCameraInfo, 'riders'>,
  styleIdx = 0,
): string {
  if (!summitSpotlight) return signText;
  const activeIds = new Set(summitSpotlight.riders.map((r) => r.riderId));
  for (const r of riders) {
    const clean = r.name.trim();
    if (!clean) continue;
    const namedSign = formatRiderCheerSign(clean);
    if (signText === namedSign || signText.includes(clean)) {
      return activeIds.has(r.riderId) ? signText : SUMMIT_GENERIC_SIGNS[styleIdx % SUMMIT_GENERIC_SIGNS.length]!;
    }
  }
  return signText;
}

export function PaintedCheerCrowds({
  adapted,
  frame,
  fps,
  cameraPosition,
  subjectPosition,
  weather,
  summitSpotlight,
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

  // 每組 (signText, styleIdx) 只建立一次 CanvasTexture 與 Material（預含坡頂通用替換字）
  const signMaterials = useMemo(() => {
    const map = new Map<string, { tex: THREE.CanvasTexture; mat: THREE.MeshBasicMaterial }>();
    const addEntry = (text: string, styleIdx: number) => {
      const key = `${text}|${styleIdx}`;
      if (map.has(key)) return;
      const tex = createCheerSignTexture(text, styleIdx);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        side: THREE.DoubleSide,
      });
      map.set(key, { tex, mat });
    };
    for (const s of signBearers) {
      addEntry(s.signText!, s.signStyleIdx);
      for (const fallback of SUMMIT_GENERIC_SIGNS) {
        addEntry(fallback, s.signStyleIdx);
      }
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
      const scale = resolveCheerSpectatorScale(
        s,
        adapted,
        cameraPosition,
        subjectPosition,
        summitSpotlight,
      );
      const sideShiftM = summitSpotlight && s.action === 'sign' ? 2.6 : 0;
      const sx = s.x - Math.sin(s.facingYaw) * sideShiftM;
      const sz = s.z - Math.cos(s.facingYaw) * sideShiftM;
      const bob =
        s.action === 'jump'
          ? Math.abs(Math.sin(timeSec * 4.4 + s.phase)) * 0.58 * scale
          : Math.abs(Math.sin(timeSec * 2.4 + s.phase)) * 0.08 * scale;
      const swayZ = Math.sin(timeSec * 2.8 + s.phase) * 0.05;

      dummy.position.set(sx, s.y + bob, sz);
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
        const shX = sx + localX * cosY;
        const shZ = sz - localX * sinY;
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
  }, [adapted, spectators, timeSec, palette.windSpeed, cameraPosition, subjectPosition, summitSpotlight]);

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
        const displayText = resolveSummitCheerSignText(
          s.signText!,
          adapted.riders,
          summitSpotlight,
          s.signStyleIdx,
        );
        const entry = signMaterials.get(`${displayText}|${s.signStyleIdx}`);
        if (!entry) return null;
        const visibility = summitSpotlight
          ? resolveSummitSpectatorVisibility(s, adapted, cameraPosition, summitSpotlight)
          : cheerVisibility(s, cameraPosition, subjectPosition);
        if (visibility < 0.01) return null;
        const summitScale = summitSpotlight ? 0.42 : 1.0;
        const boardScale = Math.max(0.45, Math.max(1.05, s.scale * 0.52) * distBoost * visibility * summitScale);
        const sideShiftM = summitSpotlight ? 2.6 : 0;
        const outDirX = -Math.sin(s.facingYaw);
        const outDirZ = -Math.cos(s.facingYaw);
        const bx = s.x + outDirX * sideShiftM;
        const bz = s.z + outDirZ * sideShiftM;
        const boardY = s.y + (2.1 * s.scale * (summitSpotlight ? 0.72 : 1) + bobY * summitScale) * visibility + 0.9 * boardScale;
        return (
          <group key={s.id} position={[bx, boardY, bz]} rotation={[0, yaw, 0]}>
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
