/**
 * 寫實黃昏風 10 秒紀念片雛形 Remotion Composition（`realistic3d-prototype`）：
 * - 規格：1080×1920、30 fps、10 秒（300 格）；
 * - 場景資料使用陽明山 fixture（唯讀 import，不改 `apps/video/src/painted/**`）；
 * - 支援 `useLocalAssets`（預設 true）：載入本機 Poly Haven CC0 素材，若未下載或設為 false
 *   則自動退回程式化 PBR 貼圖與幾何模型版本。
 */
import type { RecapScene } from '@cgel/shared';
import { ThreeCanvas } from '@remotion/three';
import { useMemo } from 'react';
import { AbsoluteFill, Composition, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { adaptRecapScene } from '../painted/sceneAdapter.js';
import { useRealisticAssets } from './assets.js';
import {
  COMPOSITION_REALISTIC3D_PROTOTYPE,
  REALISTIC_TOTAL_FRAMES,
  RECAP_VIDEO_FPS,
  RECAP_VIDEO_HEIGHT,
  RECAP_VIDEO_WIDTH,
} from './constants.js';
import { RealisticScene3D } from './RealisticScene3D.js';

export interface Realistic3DPrototypeProps {
  scene?: RecapScene;
  /** 是否嘗試載入 `public/local-assets/polyhaven/` 內的 CC0 素材；false 時強制走程式化退回版 */
  useLocalAssets?: boolean;
}

export const defaultRealistic3DProps: Realistic3DPrototypeProps = {
  scene: YANGMINGSHAN_SCENE_FIXTURE,
  useLocalAssets: true,
};

export function Realistic3DPrototype(props: Realistic3DPrototypeProps) {
  const scene = props.scene ?? YANGMINGSHAN_SCENE_FIXTURE;
  const useLocalAssets = props.useLocalAssets ?? true;
  const frame = useCurrentFrame();
  const { width, height, fps, durationInFrames } = useVideoConfig();

  const adapted = useMemo(() => adaptRecapScene(scene), [scene]);
  const assets = useRealisticAssets(useLocalAssets);

  return (
    <AbsoluteFill style={{ background: '#090f20' }}>
      <ThreeCanvas
        width={width}
        height={height}
        dpr={1}
        camera={{ fov: 48, near: 0.8, far: 36000 }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          // ACES Tone Mapping 與 Linear->sRGB 統一由 RealisticPostProcess HDR 管線執行，避免二次壓縮
          toneMapping: THREE.NoToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <RealisticScene3D
          adapted={adapted}
          assets={assets}
          frame={frame}
          totalFrames={durationInFrames}
          fps={fps}
        />
      </ThreeCanvas>
    </AbsoluteFill>
  );
}

/** 供 Root.tsx 單行掛載的 Composition 定義（避免跨任務修改 Root.tsx 多處） */
export function Realistic3DComposition() {
  return (
    <Composition
      id={COMPOSITION_REALISTIC3D_PROTOTYPE}
      component={Realistic3DPrototype as never}
      durationInFrames={REALISTIC_TOTAL_FRAMES}
      fps={RECAP_VIDEO_FPS}
      width={RECAP_VIDEO_WIDTH}
      height={RECAP_VIDEO_HEIGHT}
      defaultProps={defaultRealistic3DProps as unknown as Record<string, unknown>}
    />
  );
}
