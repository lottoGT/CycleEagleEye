/**
 * README 紀念手繪影片展示圖專用 Remotion 預覽入口（僅供 render-readme-showcase.ts 使用，不進正式打包）。
 * - 9:16 直式：完整掛載正式 `PaintedOverlays`（上方坡度進度條、車手標籤、小地圖）。
 * - 16:9 橫式主圖：使用精簡橫式角落標題列＋同款 2D 投影車手姓名與功率標籤，避免直式大頂欄遮住遠景風車與雲層。
 */
import { ThreeCanvas } from '@remotion/three';
import { AbsoluteFill, registerRoot, Still, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import type { RecapScene } from '@cgel/shared';
import { evaluateMap3dRidersAtVideoMs } from '../src/map3d/riderStates.js';
import {
  FONT_SANS,
  PAINTED_RIDER_LABEL_HEAD_OFFSET_M,
  paintedRiderDistanceScale,
  RECAP_VIDEO_FPS,
} from '../src/painted/constants.js';
import {
  buildReadmeShowcaseSceneFixture,
  README_SHOWCASE_FOCUS_DIST_M,
} from '../src/painted/fixtures/readmeShowcaseScene.js';
import { PaintedOverlays, projectWorldPointToScreen } from '../src/painted/PaintedOverlays.js';
import { PaintedScene3D } from '../src/painted/PaintedScene3D.js';
import { computePaintedCameraTrack, type PaintedCameraFrame } from '../src/painted/paintedDirector.js';
import {
  adaptRecapScene,
  computeLeaderProgress,
  formatRiderPowerLabel,
  type AdaptedPaintedScene,
} from '../src/painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import type { PaintedTimeline } from '../src/painted/types.js';
import { sampleRouteAtDistance } from '../src/toon/routeMath.js';
import { ToonWeatherOverlay } from '../src/toon/ToonWeatherOverlay.js';
import { getWeatherPalette } from '../src/toon/weatherMath.js';

export interface ShowcaseViewProps {
  scene: RecapScene;
  frame: number;
  /** 鏡頭基準里程（公尺） */
  anchorDistM: number;
  /** 相機相對基準點：[沿路線縱距, 橫向偏移, 相對路面高度] */
  camOffset: [number, number, number];
  /** 注視點相對基準點：[沿路線縱距, 橫向偏移, 相對路面高度] */
  targetOffset: [number, number, number];
  fov: number;
}

/** 16:9 橫式展示圖專用輕量疊層：維持正式影片同款車手頭上姓名＋功率標籤與柔和圓角標題膠囊 */
function LandscapeShowcaseOverlays({
  scene,
  adapted,
  timeline,
  camPose,
  frame,
  fps,
  width,
  height,
}: {
  scene: RecapScene;
  adapted: AdaptedPaintedScene;
  timeline: PaintedTimeline;
  camPose: PaintedCameraFrame;
  frame: number;
  fps: number;
  width: number;
  height: number;
}) {
  const videoMs = (frame / fps) * 1000;
  const riders = evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, 1);
  const leader = computeLeaderProgress(adapted, riders);

  const projected = riders
    .filter((r) => r.active && r.opacity > 0.05)
    .map((r) => {
      const camDist0 = Math.hypot(
        camPose.position[0] - r.worldX,
        camPose.position[1] - r.worldY,
        camPose.position[2] - r.worldZ,
      );
      const proj = projectWorldPointToScreen(
        [r.worldX, r.worldY + PAINTED_RIDER_LABEL_HEAD_OFFSET_M * paintedRiderDistanceScale(camDist0), r.worldZ],
        camPose,
        width,
        height,
      );
      const scale = Math.max(0.56, Math.min(0.76, 0.82 - proj.camDist * 0.0022));
      return {
        rider: r,
        x: proj.x,
        y: proj.y,
        camDist: proj.camDist,
        visible: proj.x >= 40 && proj.x <= width - 40 && proj.y >= 110 && proj.y <= height - 40,
        scale,
        powerText: formatRiderPowerLabel(r.powerW, r.powerEstimated),
      };
    })
    .filter((p) => p.visible)
    .sort((a, b) => b.camDist - a.camDist);

  // 簡單垂直避讓避免前後車手標籤重疊
  const placed: typeof projected = [];
  for (const item of [...projected].reverse()) {
    let y = item.y;
    const minDx = 155 * item.scale;
    const minDy = 108 * item.scale;
    for (let s = 0; s < 3; s++) {
      if (!placed.some((p) => Math.abs(p.x - item.x) < minDx && Math.abs(p.y - y) < minDy)) break;
      y -= minDy + 6;
    }
    placed.push({ ...item, y });
  }
  placed.sort((a, b) => b.camDist - a.camDist);

  const distKm = (Math.max(0, leader.distM) / 1000).toFixed(2);
  const totalKm = (Math.max(0, leader.totalDistM) / 1000).toFixed(2);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', fontFamily: FONT_SANS }}>
      {/* 左上角精簡示範標題膠囊，不遮擋天空、雲層與遠景風車 */}
      <div
        style={{
          position: 'absolute',
          top: 26,
          left: 30,
          right: 30,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
        }}
      >
        <div
          style={{
            padding: '8px 22px',
            borderRadius: 999,
            background: 'rgba(255, 252, 244, 0.88)',
            border: '1.5px solid rgba(44, 72, 92, 0.16)',
            boxShadow: '0 6px 18px rgba(16, 38, 58, 0.16)',
            color: '#1f374b',
            fontSize: 30,
            fontWeight: 700,
            letterSpacing: 1,
          }}
        >
          {scene.event.title}
        </div>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 14,
            padding: '8px 20px',
            borderRadius: 999,
            background: 'rgba(24, 44, 64, 0.64)',
            border: '1.5px solid rgba(255, 255, 255, 0.24)',
            color: '#f8fbff',
            fontSize: 28,
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <span>
            {distKm} / {totalKm} km
          </span>
          {leader.eleM !== null && (
            <>
              <span style={{ opacity: 0.45 }}>·</span>
              <span>海拔 {Math.round(leader.eleM)} m</span>
            </>
          )}
        </div>
      </div>

      {/* 與正式手繪影片同款的車手頭上姓名＋⚡ 即時功率標籤 */}
      {placed.map((item) => {
        const wattsOnly = item.rider.powerW !== null ? Math.max(0, Math.round(item.rider.powerW)) : null;
        return (
          <div
            key={item.rider.id}
            style={{
              position: 'absolute',
              left: item.x,
              top: item.y,
              transform: `translate(-50%, -100%) scale(${item.scale.toFixed(3)})`,
              transformOrigin: '50% 100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              whiteSpace: 'nowrap',
            }}
          >
            {item.powerText !== null && wattsOnly !== null && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 16px',
                  borderRadius: 999,
                  background: 'rgba(18, 34, 52, 0.8)',
                  border: '1.5px solid rgba(255, 251, 235, 0.34)',
                  boxShadow: '0 4px 12px rgba(10, 24, 38, 0.28)',
                  fontSize: 38,
                  fontWeight: 800,
                  color: '#fef08a',
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.15,
                }}
              >
                <span>⚡</span>
                <span style={{ color: '#fffef9' }}>{wattsOnly} W</span>
                {item.rider.powerEstimated && (
                  <span
                    style={{
                      marginLeft: 2,
                      padding: '1px 8px',
                      borderRadius: 8,
                      background: '#f59e0b',
                      color: '#1e293b',
                      fontSize: 34,
                      fontWeight: 800,
                      lineHeight: 1.05,
                    }}
                  >
                    估
                  </span>
                )}
              </div>
            )}

            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 10,
                padding: '6px 20px 6px 14px',
                borderRadius: 999,
                background: 'rgba(255, 253, 247, 0.94)',
                border: `3px solid ${item.rider.color}`,
                boxShadow: '0 5px 14px rgba(14, 34, 52, 0.24)',
                lineHeight: 1.15,
              }}
            >
              <span
                style={{
                  width: 15,
                  height: 15,
                  borderRadius: 8,
                  background: item.rider.color,
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: 44,
                  fontWeight: 800,
                  color: item.rider.color,
                  letterSpacing: 1,
                }}
              >
                {item.rider.name}
              </span>
            </div>

            <div
              style={{
                width: 0,
                height: 0,
                borderLeft: '8px solid transparent',
                borderRight: '8px solid transparent',
                borderTop: `10px solid ${item.rider.color}`,
                marginTop: -2,
              }}
            />
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

function ShowcaseFrame({
  scene,
  frame,
  anchorDistM,
  camOffset,
  targetOffset,
  fov,
}: ShowcaseViewProps) {
  const { width, height } = useVideoConfig();
  const palette = getWeatherPalette('sunny');
  const adapted = adaptRecapScene(scene);
  const timeline = buildPaintedTimeline(scene, RECAP_VIDEO_FPS, adapted);
  const track = computePaintedCameraTrack(adapted, timeline);
  const p = sampleRouteAtDistance(adapted.route, anchorDistM);

  const point = ([along, side, up]: [number, number, number]): [number, number, number] => [
    p.x + along * p.tx + side * p.rx,
    p.y + up,
    p.z + along * p.tz + side * p.rz,
  ];

  const clampedFrame = Math.max(0, Math.min(track.length - 1, frame));
  const baseFrame = track[clampedFrame]!;
  const customPose: PaintedCameraFrame = {
    ...baseFrame, trackingRiders: undefined,
    clock: { ...baseFrame.clock, cloud: 0, tracking: false },
    position: point(camOffset),
    target: point(targetOffset),
    fov,
  };
  track[clampedFrame] = customPose;

  const isLandscape = width > height;

  return (
    <AbsoluteFill style={{ background: palette.skyMid }}>
      <ThreeCanvas
        width={width}
        height={height}
        dpr={1}
        camera={{ fov, near: 0.6, far: 35000 }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.NoToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <PaintedScene3D
          adapted={adapted}
          timeline={timeline}
          cameraTrack={track}
          frame={clampedFrame}
          fps={RECAP_VIDEO_FPS}
          weather="sunny"
        />
      </ThreeCanvas>

      <ToonWeatherOverlay
        weather="sunny"
        frame={clampedFrame}
        fps={RECAP_VIDEO_FPS}
        width={width}
        height={height}
      />

      {isLandscape ? (
        <LandscapeShowcaseOverlays
          scene={scene}
          adapted={adapted}
          timeline={timeline}
          camPose={customPose}
          frame={clampedFrame}
          fps={RECAP_VIDEO_FPS}
          width={width}
          height={height}
        />
      ) : (
        <PaintedOverlays
          scene={scene}
          adapted={adapted}
          timeline={timeline}
          cameraTrack={track}
          frame={clampedFrame}
          fps={RECAP_VIDEO_FPS}
          width={width}
          height={height}
        />
      )}
    </AbsoluteFill>
  );
}

const defaultScene = buildReadmeShowcaseSceneFixture();

registerRoot(() => (
  <>
    <Still
      id="readme-showcase-16x9"
      component={ShowcaseFrame}
      width={1920}
      height={1080}
      defaultProps={{
        scene: defaultScene,
        frame: 298,
        anchorDistM: README_SHOWCASE_FOCUS_DIST_M,
        camOffset: [-37, -7.2, 9.6],
        targetOffset: [18, 6.0, 4.6],
        fov: 41,
      }}
    />
    <Still
      id="readme-showcase-9x16"
      component={ShowcaseFrame}
      width={1080}
      height={1920}
      defaultProps={{
        scene: defaultScene,
        frame: 298,
        anchorDistM: README_SHOWCASE_FOCUS_DIST_M,
        camOffset: [-48, -3.2, 14.2],
        targetOffset: [20, 4.0, 4.4],
        fov: 50,
      }}
    />
  </>
));
