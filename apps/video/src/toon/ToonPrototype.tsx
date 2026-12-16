/**
 * 手繪動畫風紀念片雛形主模板（composition id: `toon-prototype`）。
 * 1080×1920、30 fps，所有動畫完全由 useCurrentFrame() 決定。
 */
import { ThreeCanvas } from '@remotion/three';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import fixtureJson from './fixtures/yangmingshan.json';
import { FULL_PROTOTYPE_FRAMES } from './routeMath.js';
import { ToonHudOverlay } from './ToonHudOverlay.js';
import { ToonScene3D } from './ToonScene3D.js';
import { ToonWeatherOverlay } from './ToonWeatherOverlay.js';
import type { ToonFixture, ToonPrototypeProps } from './types.js';
import { getWeatherPalette } from './weatherMath.js';

const FIXTURE = fixtureJson as unknown as ToonFixture;

export const defaultToonProps: ToonPrototypeProps = {
  weather: 'sunny',
  durationInFrames: FULL_PROTOTYPE_FRAMES,
};

export function ToonPrototype(props: ToonPrototypeProps) {
  const weather = props.weather ?? 'sunny';
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const palette = getWeatherPalette(weather);

  return (
    <AbsoluteFill style={{ background: palette.skyMid }}>
      <ThreeCanvas
        width={width}
        height={height}
        dpr={1}
        camera={{ fov: 52, near: 0.6, far: 35000 }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.NoToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <ToonScene3D fixture={FIXTURE} frame={frame} fps={fps} weather={weather} />
      </ThreeCanvas>

      <ToonWeatherOverlay weather={weather} frame={frame} fps={fps} width={width} height={height} />
      <ToonHudOverlay fixture={FIXTURE} frame={frame} fps={fps} weather={weather} />
    </AbsoluteFill>
  );
}
