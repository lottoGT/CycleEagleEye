/**
 * 小動物素材庫預覽模板（composition id: `asset-gallery-animals`）。
 * 1080×1920、30 fps、21 秒（7 種小動物 × 每種 3 秒＝90 格）：
 * - 每種動物前 35 格為閒置動作，第 35 格起由 `PaintedRider` 沿右側車道經過觸發反應；
 * - 共用紀念片晴天光線、手繪天空／草地／柏油路與 Kuwahara 油彩後製濾鏡；
 * - 畫面下方標示中文名、適用地區與目前狀態（閒置／反應）。
 */
import { useThree } from '@react-three/fiber';
import { ThreeCanvas } from '@remotion/three';
import { useEffect, useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { PainterlyPostProcess } from '../../../toon/PainterlyPostProcess.js';
import { getWeatherPalette } from '../../../toon/weatherMath.js';
import { PaintedRider } from '../../PaintedRider.js';
import type { PaintedRiderState } from '../../sceneAdapter.js';
import type { AssetZone } from '../types.js';
import {
  dogPose,
  lerp,
  mynaFlockPose,
  pigeonFlockPose,
  smoothstep01,
  type Vec3,
} from './behaviors.js';
import { ANIMAL_ASSETS } from './index.js';

export const COMPOSITION_ASSET_GALLERY_ANIMALS = 'asset-gallery-animals';
export const ANIMAL_GALLERY_FRAMES_PER_SLOT = 90;
export const ANIMAL_GALLERY_REACT_LOCAL_FRAME = 35;
export const ANIMAL_GALLERY_TOTAL_FRAMES =
  ANIMAL_ASSETS.length * ANIMAL_GALLERY_FRAMES_PER_SLOT;

export interface AnimalGallerySlotSpec {
  id: string;
  nameZh: string;
  seed: number;
  startFrame: number;
  reactLocalFrame: number;
  idleSampleLocalFrame: number;
  reactSampleLocalFrame: number;
}

const SLOT_CONFIG_BY_ID: Record<
  string,
  { seed: number; idleSampleLocalFrame: number; reactSampleLocalFrame: number }
> = {
  'red-bellied-squirrel': { seed: 1, idleSampleLocalFrame: 15, reactSampleLocalFrame: 72 },
  'formosan-macaque': { seed: 2, idleSampleLocalFrame: 18, reactSampleLocalFrame: 56 },
  'masked-palm-civet': { seed: 4, idleSampleLocalFrame: 15, reactSampleLocalFrame: 53 },
  'stray-cat': { seed: 3, idleSampleLocalFrame: 15, reactSampleLocalFrame: 42 },
  'stray-dog': { seed: 3, idleSampleLocalFrame: 15, reactSampleLocalFrame: 51 },
  'pigeon-flock': { seed: 5, idleSampleLocalFrame: 15, reactSampleLocalFrame: 62 },
  'myna-flock': { seed: 2, idleSampleLocalFrame: 15, reactSampleLocalFrame: 62 },
};

export const ANIMAL_GALLERY_SLOTS: readonly AnimalGallerySlotSpec[] = ANIMAL_ASSETS.map(
  (asset, idx) => {
    const cfg = SLOT_CONFIG_BY_ID[asset.id] ?? {
      seed: idx + 1,
      idleSampleLocalFrame: 15,
      reactSampleLocalFrame: 55,
    };
    return {
      id: asset.id,
      nameZh: asset.nameZh,
      seed: cfg.seed,
      startFrame: idx * ANIMAL_GALLERY_FRAMES_PER_SLOT,
      reactLocalFrame: ANIMAL_GALLERY_REACT_LOCAL_FRAME,
      idleSampleLocalFrame: cfg.idleSampleLocalFrame,
      reactSampleLocalFrame: cfg.reactSampleLocalFrame,
    };
  },
);

const ZONE_LABEL_ZH: Record<AssetZone, string> = {
  mountain: '山區',
  urban: '市區',
  plain: '平原',
};

const GALLERY_SUN_DIR: [number, number, number] = [0.28, 0.52, 0.8];

function GalleryCamera({
  position,
  target,
  fov = 44,
}: {
  position: Vec3;
  target: Vec3;
  fov?: number;
}) {
  const { camera } = useThree();
  camera.position.set(position[0], position[1], position[2]);
  camera.lookAt(target[0], target[1], target[2]);
  if (camera instanceof THREE.PerspectiveCamera && Math.abs(camera.fov - fov) > 1e-4) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld();

  useEffect(() => {
    camera.near = 0.25;
    camera.far = 400;
    camera.updateProjectionMatrix();
  }, [camera]);

  return null;
}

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
  varying vec3 vDir;
  void main() {
    float h = clamp(normalize(vDir).y, 0.0, 1.0);
    vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.26, h));
    col = mix(col, uZenith, smoothstep(0.22, 0.78, h));
    gl_FragColor = vec4(col, 1.0);
  }
`;

/** 簡潔的手繪公路與草地展示舞台（含遠山、積雲、柏油車道與邊線） */
function GalleryStage({ frame, fps }: { frame: number; fps: number }) {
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
        },
      }),
    [palette.skyHorizon, palette.skyMid, palette.skyZenith],
  );

  useEffect(() => () => skyMat.dispose(), [skyMat]);

  const cloudDrift = (frame / fps) * 0.6;

  return (
    <group>
      {/* 晴朗漸層天空穹頂 */}
      <mesh material={skyMat} renderOrder={-10}>
        <sphereGeometry args={[180, 24, 16]} />
      </mesh>

      {/* 柔和遠山與蓬鬆積雲 */}
      <mesh position={[-38, -2, -72]} scale={[34, 16, 22]}>
        <sphereGeometry args={[1, 16, 12]} />
        <meshToonMaterial color="#7bb08c" />
      </mesh>
      <mesh position={[28, -3, -84]} scale={[42, 20, 24]}>
        <sphereGeometry args={[1, 16, 12]} />
        <meshToonMaterial color="#87b8a2" />
      </mesh>
      <mesh position={[-8, -2, -62]} scale={[26, 11, 18]}>
        <sphereGeometry args={[1, 16, 12]} />
        <meshToonMaterial color="#67a069" />
      </mesh>

      {/* 幾朵暖白手繪積雲 */}
      {[
        [-22 + cloudDrift, 26, -68, 7.5],
        [-15 + cloudDrift, 28, -68, 5.5],
        [-29 + cloudDrift, 25, -69, 5.0],
        [20 + cloudDrift * 0.7, 32, -74, 8.2],
        [27 + cloudDrift * 0.7, 30, -75, 5.8],
      ].map(([cx, cy, cz, r], i) => (
        <mesh key={i} position={[cx!, cy!, cz!]} scale={[1.25, 0.85, 0.9]}>
          <sphereGeometry args={[r!, 14, 10]} />
          <meshBasicMaterial color="#fffdf7" />
        </mesh>
      ))}

      {/* 柔和草地平面 */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
        <planeGeometry args={[240, 240]} />
        <meshToonMaterial color="#6eb052" />
      </mesh>
      {/* 路緣嫩綠草帶 */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-1.4, 0.004, 0]}>
        <planeGeometry args={[5.5, 160]} />
        <meshToonMaterial color="#7cc058" />
      </mesh>

      {/* 右側柏油車道（x ∈ [2.2, 6.8]，沿 +Z 延伸，供示意車手騎過且不擋住前景鏡頭） */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[4.5, 0.012, 0]}>
        <planeGeometry args={[4.6, 160]} />
        <meshToonMaterial color="#596470" />
      </mesh>
      {/* 路肩白線 */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[2.45, 0.018, 0]}>
        <planeGeometry args={[0.14, 160]} />
        <meshBasicMaterial color="#f5f3ea" />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[6.55, 0.018, 0]}>
        <planeGeometry args={[0.14, 160]} />
        <meshBasicMaterial color="#f5f3ea" />
      </mesh>
      {/* 黃色虛線中線 */}
      {Array.from({ length: 18 }, (_, i) => (
        <mesh
          key={`dash-${i}`}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[4.5, 0.019, -32 + i * 4.5]}
        >
          <planeGeometry args={[0.12, 2.2]} />
          <meshBasicMaterial color="#f4cd57" />
        </mesh>
      ))}
    </group>
  );
}

function buildDemoRiderPose(localFrame: number, fps: number): PaintedRiderState {
  // 在 90 格內沿 x = 4.6 車道從 z = -22 騎到 z = +24，經過動物右側車道且絕不穿過鏡頭
  const u = localFrame / Math.max(1, ANIMAL_GALLERY_FRAMES_PER_SLOT - 1);
  const riderX = 4.6;
  const riderZ = lerp(-22, 24, u);
  const distM = u * 46;
  return {
    id: 'demo-rider',
    name: '示範車友',
    color: '#e5534b',
    active: true,
    opacity: 1,
    distM,
    totalGainM: 0,
    eleM: 0,
    speedKmh: 28,
    powerW: null,
    powerEstimated: false,
    lateralOffsetM: 0,
    cadenceRpm: 84,
    phaseOffsetRad: (localFrame / fps) * 0.2,
    sample: {
      x: riderX,
      y: 0.02,
      z: riderZ,
      tx: 0,
      ty: 0,
      tz: 1,
      rx: -1,
      rz: 0,
      yaw: 0,
      pitch: 0,
      gradePct: 0,
      segmentDistM: distM,
      totalDistM: distM,
      totalGainM: 0,
      eleM: 0,
    },
    worldX: riderX,
    worldY: 0.02,
    worldZ: riderZ,
  };
}

function computeSlotCamera(
  animalId: string,
  localFrame: number,
  reactLocalFrame: number,
  fps: number,
  seed: number,
): { position: Vec3; target: Vec3 } {
  const reactBlend = smoothstep01((localFrame - reactLocalFrame) / 18);

  switch (animalId) {
    case 'red-bellied-squirrel':
      return {
        position: [
          lerp(2.2, 2.7, reactBlend),
          lerp(1.45, 2.95, reactBlend),
          lerp(4.4, 6.6, reactBlend),
        ],
        target: [
          lerp(-0.22, -0.58, reactBlend),
          lerp(0.68, 2.05, reactBlend),
          lerp(0.2, 0.45, reactBlend),
        ],
      };

    case 'formosan-macaque':
      return {
        position: [lerp(2.1, 2.4, reactBlend), 2.1, lerp(4.2, 4.6, reactBlend)],
        target: [0.08, 1.38, 0.08],
      };

    case 'masked-palm-civet':
      return {
        position: [lerp(2.3, 2.5, reactBlend), 2.15, lerp(5.6, 6.2, reactBlend)],
        target: [lerp(-0.42, -0.82, reactBlend), 0.56, 0.3],
      };

    case 'stray-cat': {
      const fleePan = smoothstep01((localFrame - (reactLocalFrame + 10)) / 24);
      return {
        position: [
          lerp(2.1, 2.4, fleePan),
          lerp(1.45, 2.15, fleePan),
          lerp(4.4, 6.5, fleePan),
        ],
        target: [lerp(-0.08, -1.65, fleePan), lerp(0.55, 0.78, fleePan), 0.0],
      };
    }

    case 'stray-dog': {
      const dPose = dogPose(localFrame, reactLocalFrame, fps, seed);
      const dogZ = dPose.position[2];
      // 鏡頭固定在路肩內側 x = 2.0，完全避開 x = 4.6 車道的車友且順便讓車友出現在右側背景
      return {
        position: [2.05, 1.85, dogZ + 5.2],
        target: [0.25, 0.8, dogZ + 0.3],
      };
    }

    case 'pigeon-flock': {
      const pf = pigeonFlockPose(localFrame, reactLocalFrame, fps, seed);
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const b of pf.birds) {
        cx += b.position[0];
        cy += b.position[1];
        cz += b.position[2];
      }
      const n = Math.max(1, pf.birds.length);
      cx /= n;
      cy /= n;
      cz /= n;
      // 鏡頭放在左側草地高處仰拍天空鴿群，絕不與右側車道車手重疊
      return {
        position: [-2.2, 3.6, cz + 7.8],
        target: [cx, cy - 0.1, cz],
      };
    }

    case 'myna-flock': {
      const mf = mynaFlockPose(localFrame, reactLocalFrame, fps, seed);
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const b of mf.birds) {
        cx += b.position[0];
        cy += b.position[1];
        cz += b.position[2];
      }
      const n = Math.max(1, mf.birds.length);
      cx /= n;
      cy /= n;
      cz /= n;
      return {
        position: [
          lerp(2.4, 2.2, reactBlend),
          lerp(3.6, 4.3, reactBlend),
          lerp(5.2, 7.6, reactBlend),
        ],
        target: [lerp(-0.35, cx, reactBlend), lerp(3.45, cy, reactBlend), lerp(0.0, cz, reactBlend)],
      };
    }

    default:
      return {
        position: [2.2, 2.0, 5.2],
        target: [0, 0.8, 0],
      };
  }
}

export function AnimalGalleryPreview() {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();

  const slotIndex = Math.min(
    ANIMAL_ASSETS.length - 1,
    Math.floor(frame / ANIMAL_GALLERY_FRAMES_PER_SLOT),
  );
  const localFrame = frame - slotIndex * ANIMAL_GALLERY_FRAMES_PER_SLOT;
  const asset = ANIMAL_ASSETS[slotIndex]!;
  const slot = ANIMAL_GALLERY_SLOTS[slotIndex]!;
  const AnimalComponent = asset.Component;

  const isReacting = localFrame >= slot.reactLocalFrame;
  const riderPose = buildDemoRiderPose(localFrame, fps);
  const cam = computeSlotCamera(asset.id, localFrame, slot.reactLocalFrame, fps, slot.seed);
  const palette = getWeatherPalette('sunny');
  const zoneText = asset.zones.map((z) => ZONE_LABEL_ZH[z]).join('・');

  return (
    <AbsoluteFill style={{ background: palette.skyMid }}>
      <ThreeCanvas
        width={width}
        height={height}
        dpr={1}
        camera={{ fov: 44, near: 0.25, far: 400 }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.NoToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <GalleryCamera position={cam.position} target={cam.target} />

        {/* 與紀念片一致的晴天手繪光線 */}
        <hemisphereLight args={[palette.skyHorizon, '#467042', palette.ambientIntensity * 1.15]} />
        <ambientLight color={palette.ambientColor} intensity={palette.ambientIntensity * 0.58} />
        <directionalLight
          position={[GALLERY_SUN_DIR[0] * 60, GALLERY_SUN_DIR[1] * 60, GALLERY_SUN_DIR[2] * 60]}
          color={palette.sunLightColor}
          intensity={palette.sunLightIntensity}
        />
        <directionalLight
          position={[-30, 45, 45]}
          color="#e6f2ff"
          intensity={palette.sunLightIntensity * 0.35}
        />

        <GalleryStage frame={frame} fps={fps} />

        {/* 目標小動物素材 */}
        <AnimalComponent
          frame={localFrame}
          fps={fps}
          seed={slot.seed}
          reactFrame={slot.reactLocalFrame}
        />

        {/* 經過的示意車手（直接重用 PaintedRider） */}
        <PaintedRider pose={riderPose} frame={frame} fps={fps} />

        <PainterlyPostProcess />
      </ThreeCanvas>

      {/* 畫面下方中文名與狀態卡片 */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 72,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          pointerEvents: 'none',
          fontFamily: '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif',
        }}
      >
        <div
          style={{
            background: 'rgba(255, 252, 244, 0.9)',
            borderRadius: 28,
            padding: '22px 46px',
            boxShadow: '0 10px 30px rgba(24, 48, 66, 0.22)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            minWidth: 460,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              fontSize: 28,
              fontWeight: 600,
              color: '#3f5a4a',
              letterSpacing: '0.06em',
            }}
          >
            <span>
              {slotIndex + 1} / {ANIMAL_ASSETS.length}
            </span>
            <span>·</span>
            <span>{zoneText}</span>
            <span>·</span>
            <span
              style={{
                background: isReacting ? '#f59e0b' : '#4e9141',
                color: '#fffdf7',
                padding: '4px 16px',
                borderRadius: 999,
                fontSize: 24,
              }}
            >
              {isReacting ? '車友經過・反應' : '閒置'}
            </span>
          </div>
          <div
            style={{
              fontSize: 66,
              fontWeight: 800,
              color: '#1f3342',
              letterSpacing: '0.08em',
              lineHeight: 1.12,
            }}
          >
            {asset.nameZh}
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}
