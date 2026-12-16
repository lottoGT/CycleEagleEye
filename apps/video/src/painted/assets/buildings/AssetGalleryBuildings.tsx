/**
 * 建築與地標素材庫預覽影片（composition id: `asset-gallery-buildings`）：
 * - 1080×1920、30 fps，共 13 個素材 × 35 格 = 455 格（約 15.17 秒）；
 * - 每個素材放在手繪動畫風草地舞台上旋轉一圈（360°），經由 `LocalOverride` 渲染（支援 C 方案本機覆蓋）；
 * - 搭配與 `PaintedScene3D` 一致的晴天光線、積雲、隨風擺動草叢與 Kuwahara 油彩後製濾鏡；
 * - 畫面下方標示中文名稱、分類、適用地區與縮小比例尺寸。
 */
import { useThree } from '@react-three/fiber';
import { ThreeCanvas } from '@remotion/three';
import { useEffect, useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { PainterlyPostProcess } from '../../../toon/PainterlyPostProcess.js';
import { createRng } from '../../../toon/prng.js';
import { getWeatherPalette } from '../../../toon/weatherMath.js';
import { FONT_CALLIGRAPHY, FONT_SANS } from '../../constants.js';
import { LocalModelsProvider, LocalOverride, type LocalModelsMap } from '../LocalOverride.js';
import type { AssetDefinition, AssetZone } from '../types.js';
import { BUILDING_ASSETS } from './index.js';

export const COMPOSITION_ASSET_GALLERY_BUILDINGS = 'asset-gallery-buildings';
export const ASSET_GALLERY_FRAMES_PER_ITEM = 35;
export const ASSET_GALLERY_TOTAL_FRAMES = BUILDING_ASSETS.length * ASSET_GALLERY_FRAMES_PER_ITEM;

export interface AssetGalleryBuildingsProps {
  /** Node 端掃描 apps/video/public/local-models/ 後傳入的本機模型對照表 */
  localModels?: LocalModelsMap;
  /** 基礎亂數種子（每個素材以 baseSeed + idx * 17 產生確定性變化） */
  baseSeed?: number;
}

export const defaultAssetGalleryBuildingsProps: AssetGalleryBuildingsProps = {
  localModels: {},
  baseSeed: 2026,
};

const ZONE_LABELS_ZH: Record<AssetZone, string> = {
  mountain: '山區',
  urban: '市區',
  plain: '平原',
};

const SUN_DIR: [number, number, number] = [0.42, 0.62, 0.66];

// ───────────────────────── 手繪天空與草地背景（對齊 PaintedScene3D 晴天色盤） ─────────────────────────

const GALLERY_SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const GALLERY_SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uMid;
  uniform vec3 uHorizon;
  uniform vec3 uSunDir;
  varying vec3 vDir;
  void main() {
    vec3 dir = normalize(vDir);
    float h = clamp(dir.y, 0.0, 1.0);
    vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
    col = mix(col, uZenith, smoothstep(0.22, 0.80, h));
    float sunDot = max(0.0, dot(dir, normalize(uSunDir)));
    col += vec3(1.0, 0.96, 0.80) * pow(sunDot, 8.0) * 0.22;
    gl_FragColor = vec4(col, 1.0);
  }
`;

const MEADOW_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const MEADOW_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uFogColor;
  uniform float uPadRadius;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    float n1 = vnoise(vWorldPos.xz * 0.14 + vec2(2.1, 5.4));
    float n2 = vnoise(vWorldPos.xz * 0.55 + vec2(n1 * 2.0));

    vec3 sunGrass = vec3(0.52, 0.78, 0.32);
    vec3 midGrass = vec3(0.32, 0.64, 0.29);
    vec3 deepGrass = vec3(0.20, 0.49, 0.27);
    vec3 grass = mix(deepGrass, midGrass, smoothstep(0.25, 0.58, n1));
    grass = mix(grass, sunGrass, smoothstep(0.52, 0.85, n1 * 0.65 + n2 * 0.35));

    // 素材正下方保留微暖草土展台過渡
    float r = length(vWorldPos.xz);
    float padMask = 1.0 - smoothstep(uPadRadius * 0.72, uPadRadius * 1.18, r);
    vec3 warmPad = mix(vec3(0.60, 0.74, 0.38), vec3(0.68, 0.68, 0.50), 0.38);
    vec3 baseCol = mix(grass, warmPad, padMask * 0.62);

    float light = smoothstep(-0.2, 0.8, dot(N, L));
    vec3 col = mix(baseCol * vec3(0.66, 0.76, 0.86), baseCol * vec3(1.10, 1.08, 0.96), light);

    float dist = length(vWorldPos.xz);
    float fogT = smoothstep(55.0, 240.0, dist);
    col = mix(col, uFogColor, fogT * 0.86);
    gl_FragColor = vec4(col, 1.0);
  }
`;

function GallerySkyAndClouds({ frame, fps }: { frame: number; fps: number }) {
  const palette = getWeatherPalette('sunny');
  const skyMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: GALLERY_SKY_VERT,
        fragmentShader: GALLERY_SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uZenith: { value: new THREE.Color(palette.skyZenith) },
          uMid: { value: new THREE.Color(palette.skyMid) },
          uHorizon: { value: new THREE.Color(palette.skyHorizon) },
          uSunDir: { value: new THREE.Vector3(...SUN_DIR).normalize() },
        },
      }),
    [palette.skyHorizon, palette.skyMid, palette.skyZenith],
  );
  const cloudMat = useMemo(
    () =>
      new THREE.MeshToonMaterial({
        color: '#fffdf7',
      }),
    [],
  );

  useEffect(
    () => () => {
      skyMat.dispose();
      cloudMat.dispose();
    },
    [skyMat, cloudMat],
  );

  const drift = (frame / Math.max(1, fps)) * 1.4;
  const cloudClusters = useMemo(
    () => [
      { x: -42, y: 54, z: -155, s: 14 },
      { x: 26, y: 66, z: -175, s: 18 },
      { x: 64, y: 42, z: -145, s: 12 },
      { x: -72, y: 40, z: -145, s: 12 },
    ],
    [],
  );

  return (
    <group>
      <mesh material={skyMat} renderOrder={-20}>
        <sphereGeometry args={[520, 28, 18]} />
      </mesh>
      {cloudClusters.map((c, idx) => (
        <group key={idx} position={[c.x + drift, c.y, c.z]} scale={c.s}>
          <mesh position={[0, 0, 0]} material={cloudMat}>
            <sphereGeometry args={[1.05, 14, 12]} />
          </mesh>
          <mesh position={[-0.95, -0.18, 0.1]} material={cloudMat}>
            <sphereGeometry args={[0.78, 12, 10]} />
          </mesh>
          <mesh position={[0.98, -0.14, -0.08]} material={cloudMat}>
            <sphereGeometry args={[0.82, 12, 10]} />
          </mesh>
          <mesh position={[0.18, 0.56, 0.05]} material={cloudMat}>
            <sphereGeometry args={[0.68, 12, 10]} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function PainterlyMeadowStage({
  padRadius,
  frame,
  fps,
}: {
  padRadius: number;
  frame: number;
  fps: number;
}) {
  const palette = getWeatherPalette('sunny');
  const t = frame / Math.max(1, fps);

  const meadowMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: MEADOW_VERT,
        fragmentShader: MEADOW_FRAG,
        uniforms: {
          uSunDir: { value: new THREE.Vector3(...SUN_DIR).normalize() },
          uFogColor: { value: new THREE.Color(palette.skyHorizon) },
          uPadRadius: { value: padRadius },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  meadowMat.uniforms.uPadRadius!.value = padRadius;

  const tuftMats = useMemo(
    () => ({
      a: new THREE.MeshToonMaterial({ color: '#589e40', side: THREE.DoubleSide }),
      b: new THREE.MeshToonMaterial({ color: '#79bd4b', side: THREE.DoubleSide }),
      hillNear: new THREE.MeshBasicMaterial({ color: '#73b384' }),
      hillFar: new THREE.MeshBasicMaterial({ color: '#8fc5ba' }),
      flower: new THREE.MeshBasicMaterial({ color: '#fff5b8' }),
    }),
    [],
  );

  // 多葉片柔和手繪草叢幾何（取代生硬圓錐）
  const grassBladeGeom = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(-0.08, 0);
    s.quadraticCurveTo(-0.05, 0.35, 0.04, 0.68);
    s.quadraticCurveTo(0.06, 0.34, 0.08, 0);
    s.closePath();
    const g = new THREE.ShapeGeometry(s, 5);
    g.computeVertexNormals();
    return g;
  }, []);

  useEffect(
    () => () => {
      meadowMat.dispose();
      grassBladeGeom.dispose();
      Object.values(tuftMats).forEach((m) => m.dispose());
    },
    [meadowMat, grassBladeGeom, tuftMats],
  );

  // 在素材周圍環繞點綴手繪草叢與野花（完全由固定種子決定）
  const tufts = useMemo(() => {
    const rng = createRng(99412);
    const items: Array<{ ang: number; ringFrac: number; s: number; hasFlower: boolean; alt: boolean }> = [];
    for (let i = 0; i < 48; i++) {
      items.push({
        ang: (i / 48) * Math.PI * 2 + (rng() - 0.5) * 0.14,
        ringFrac: 1.08 + rng() * 1.25,
        s: 0.6 + rng() * 0.65,
        hasFlower: rng() > 0.82,
        alt: i % 2 === 0,
      });
    }
    return items;
  }, []);

  return (
    <group>
      {/* 主草地平面 */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]} material={meadowMat}>
        <circleGeometry args={[280, 48]} />
      </mesh>

      {/* 遠景柔和空氣透視低緩山丘（保留上方開闊藍天與蓬鬆積雲） */}
      {([
        [-75, -185, 68, 12, true],
        [32, -210, 82, 16, true],
        [105, -175, 58, 10, false],
        [-115, -165, 54, 9, false],
      ] as const).map(([hx, hz, hr, hh, isFar], i) => (
        <mesh
          key={i}
          position={[hx, -2.5, hz]}
          scale={[1.7, hh / hr, 0.7]}
          material={isFar ? tuftMats.hillFar : tuftMats.hillNear}
        >
          <sphereGeometry args={[hr, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.52]} />
        </mesh>
      ))}

      {/* 周邊微風搖曳多葉手繪草叢 */}
      {tufts.map((tf, i) => {
        const dist = padRadius * tf.ringFrac;
        const x = Math.cos(tf.ang) * dist;
        const z = Math.sin(tf.ang) * dist;
        const sway = Math.sin(t * 2.6 + i * 0.7) * 0.14;
        const m1 = tf.alt ? tuftMats.a : tuftMats.b;
        const m2 = tf.alt ? tuftMats.b : tuftMats.a;
        return (
          <group key={i} position={[x, 0, z]} rotation={[sway * 0.35, tf.ang, sway]} scale={tf.s}>
            <mesh geometry={grassBladeGeom} material={m1} rotation={[0.1, 0, -0.18]} />
            <mesh geometry={grassBladeGeom} material={m2} rotation={[-0.08, 1.1, 0.22]} scale={0.85} />
            <mesh geometry={grassBladeGeom} material={m1} rotation={[0.12, 2.2, -0.24]} scale={0.92} />
            {tf.hasFlower && (
              <mesh position={[0.06, 0.56, 0.04]} material={tuftMats.flower}>
                <sphereGeometry args={[0.075, 6, 6]} />
              </mesh>
            )}
          </group>
        );
      })}
    </group>
  );
}

/** 依目前展示素材的寬深高自動調整鏡頭距離與仰角，確保每個素材完整居中且不裁切 */
function AutoFramedCamera({ asset }: { asset: AssetDefinition }) {
  const { camera } = useThree();

  const diagR = Math.hypot(asset.footprintM.width, asset.footprintM.depth) * 0.5;
  const h = asset.heightM;
  const vFovDeg = 42;
  const tanHalfV = Math.tan(((vFovDeg * Math.PI) / 180) * 0.5);
  const tanHalfH = tanHalfV * (1080 / 1920);

  const distH = (diagR * 1.32) / tanHalfH;
  const distV = (h * 0.86) / (tanHalfV * 0.8);
  const camDist = Math.max(12.5, distH, distV);
  const targetY = h * 0.42;
  const camY = targetY + camDist * 0.27;

  camera.position.set(0, camY, camDist);
  camera.lookAt(0, targetY, 0);
  if (camera instanceof THREE.PerspectiveCamera) {
    if (Math.abs(camera.fov - vFovDeg) > 1e-4) {
      camera.fov = vFovDeg;
      camera.updateProjectionMatrix();
    }
  }
  camera.updateMatrixWorld();

  useEffect(() => {
    camera.near = 0.4;
    camera.far = 1200;
    camera.updateProjectionMatrix();
  }, [camera]);

  return null;
}

function GalleryScene3D({
  asset,
  localFrame,
  globalFrame,
  fps,
  seed,
  localModels,
}: {
  asset: AssetDefinition;
  localFrame: number;
  globalFrame: number;
  fps: number;
  seed: number;
  localModels?: LocalModelsMap;
}) {
  const palette = getWeatherPalette('sunny');
  // 從正面偏右 3/4 立體視角起轉（第 2 格約 -26°），於 ASSET_GALLERY_FRAMES_PER_ITEM 格內完整旋轉 360°
  const rotY = -0.82 + (localFrame / ASSET_GALLERY_FRAMES_PER_ITEM) * Math.PI * 2;
  const padRadius = Math.max(3.2, Math.hypot(asset.footprintM.width, asset.footprintM.depth) * 0.62);

  return (
    <LocalModelsProvider localModels={localModels}>
      <AutoFramedCamera asset={asset} />

      <hemisphereLight args={[palette.skyHorizon, '#467042', palette.ambientIntensity * 1.18]} />
      <ambientLight color={palette.ambientColor} intensity={palette.ambientIntensity * 0.62} />
      <directionalLight
        position={[SUN_DIR[0] * 120, SUN_DIR[1] * 120, SUN_DIR[2] * 120]}
        color={palette.sunLightColor}
        intensity={palette.sunLightIntensity}
      />
      <directionalLight position={[-65, 55, -75]} color="#dceeff" intensity={0.55} />

      <GallerySkyAndClouds frame={globalFrame} fps={fps} />
      <PainterlyMeadowStage padRadius={padRadius} frame={globalFrame} fps={fps} />

      <group rotation={[0, rotY, 0]}>
        <LocalOverride
          asset={asset}
          renderProps={{ frame: globalFrame, fps, seed }}
        />
      </group>

      <PainterlyPostProcess />
    </LocalModelsProvider>
  );
}

export function AssetGalleryBuildings(props: AssetGalleryBuildingsProps) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();

  const itemIndex = Math.min(
    BUILDING_ASSETS.length - 1,
    Math.max(0, Math.floor(frame / ASSET_GALLERY_FRAMES_PER_ITEM)),
  );
  const localFrame = frame - itemIndex * ASSET_GALLERY_FRAMES_PER_ITEM;
  const asset = BUILDING_ASSETS[itemIndex]!;
  const seed = (props.baseSeed ?? 2026) + itemIndex * 17;
  const isLandmark = asset.kind === 'landmark';
  const progressPct = ((frame + 1) / ASSET_GALLERY_TOTAL_FRAMES) * 100;

  return (
    <AbsoluteFill style={{ background: '#4ba3ec' }}>
      <ThreeCanvas
        width={width}
        height={height}
        dpr={1}
        camera={{ fov: 42, near: 0.4, far: 1200 }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.NoToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <GalleryScene3D
          asset={asset}
          localFrame={localFrame}
          globalFrame={frame}
          fps={fps}
          seed={seed}
          localModels={props.localModels}
        />
      </ThreeCanvas>

      {/* 上方柔和標題膠囊 */}
      <div
        style={{
          position: 'absolute',
          top: 56,
          left: 48,
          right: 48,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontFamily: FONT_SANS,
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            padding: '10px 24px',
            borderRadius: 999,
            background: 'rgba(255, 252, 244, 0.86)',
            border: '1.5px solid rgba(36, 62, 82, 0.14)',
            boxShadow: '0 8px 22px rgba(16, 38, 58, 0.15)',
            color: '#1e3547',
            fontSize: 26,
            fontWeight: 700,
            letterSpacing: 2,
          }}
        >
          手繪素材庫 · 建築與地標
        </div>
        <div
          style={{
            padding: '10px 20px',
            borderRadius: 999,
            background: 'rgba(24, 46, 66, 0.62)',
            border: '1.5px solid rgba(255, 255, 255, 0.25)',
            color: '#fafdff',
            fontSize: 24,
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {String(itemIndex + 1).padStart(2, '0')} / {String(BUILDING_ASSETS.length).padStart(2, '0')}
        </div>
      </div>

      {/* 畫面下方中文名牌卡 */}
      <div
        style={{
          position: 'absolute',
          left: 48,
          right: 48,
          bottom: 72,
          padding: '28px 36px 24px',
          borderRadius: 28,
          background: 'rgba(255, 252, 245, 0.90)',
          border: '2px solid rgba(36, 62, 82, 0.14)',
          boxShadow: '0 14px 36px rgba(15, 36, 56, 0.22)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          fontFamily: FONT_SANS,
          pointerEvents: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span
            style={{
              padding: '5px 16px',
              borderRadius: 999,
              background: isLandmark ? '#d96b43' : '#3d8b82',
              color: '#fffdf8',
              fontSize: 22,
              fontWeight: 700,
              letterSpacing: 2,
            }}
          >
            {isLandmark ? '台灣地標' : '一般建築'}
          </span>
          {asset.zones.map((z) => (
            <span
              key={z}
              style={{
                padding: '5px 14px',
                borderRadius: 999,
                background: 'rgba(34, 66, 88, 0.09)',
                color: '#2c4a60',
                fontSize: 21,
                fontWeight: 600,
              }}
            >
              {ZONE_LABELS_ZH[z]}
            </span>
          ))}
        </div>

        <div
          style={{
            fontFamily: FONT_CALLIGRAPHY,
            fontSize: 74,
            fontWeight: 600,
            color: '#1b3144',
            letterSpacing: 6,
            lineHeight: 1.15,
            textAlign: 'center',
          }}
        >
          {asset.nameZh}
        </div>

        <div
          style={{
            fontSize: 22,
            fontWeight: 600,
            color: '#526b7e',
            letterSpacing: 1,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {asset.id} · 寬 {asset.footprintM.width.toFixed(1)} m × 深 {asset.footprintM.depth.toFixed(1)} m × 高{' '}
          {asset.heightM.toFixed(1)} m
        </div>

        {/* 總覽進度條 */}
        <div
          style={{
            width: '100%',
            height: 7,
            marginTop: 6,
            borderRadius: 999,
            background: 'rgba(31, 56, 76, 0.12)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${progressPct.toFixed(2)}%`,
              height: '100%',
              borderRadius: 999,
              background: isLandmark ? '#d96b43' : '#3d8b82',
            }}
          />
        </div>
      </div>
    </AbsoluteFill>
  );
}
