/**
 * S03 雛形：阿傑在辦公室偷瞄螢幕 → 螢幕亮起觀戰室 → 鏡頭從他肩膀後方推進螢幕 →
 * 螢幕填滿畫面時切成全螢幕錄影，亮出標題「CycleEagleEye — 公路車約騎 3D 觀戰室」。
 *
 * 螢幕材質是觀戰室實錄逐格 JPG（`render-v1proto.ts assets` 從 V1 舊預覽裁出，無 Google 圖磚）；
 * 逐格圖不在時改用分鏡參考截圖 `refs/spectator-live.jpg`（靜態）。
 */
import { ThreeCanvas } from '@remotion/three';
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { TUTORIAL_ASSET_PREFIX } from '../assets.js';
import { AJieAtDesk } from '../characters/Characters.js';
import { smoothstep } from '../characters/motion.js';
import { Box, flatMat } from '../characters/parts.js';
import { Floor, FrameCamera, GL_OPTIONS, WarmLights } from '../characters/Stage.js';
import { useImageTexture } from '../characters/useImageTexture.js';
import { CopyrightCorner } from '../components/Basics.js';
import { FONT_FAMILY } from '../theme.js';
import { s03Camera, s03Plan, s03PushProgress, S03_SCREEN } from './camera.js';
import { SPECTATOR_COPYRIGHT, SPECTATOR_FRAME_COUNT, SPECTATOR_FRAMES_DIR } from './constants.js';
import { S03_FULLSCREEN_SEC } from './timeline.js';

/** 鏡頭內第 `frame` 格要顯示錄影的第幾格（1 起）：整段錄影慢放鋪滿整個鏡頭 */
export function spectatorFrameIndex(frame: number, shotFrames: number, count = SPECTATOR_FRAME_COUNT): number {
  if (shotFrames <= 1) return 1;
  return Math.min(count, Math.max(1, 1 + Math.floor((frame / (shotFrames - 1)) * (count - 1))));
}

export function spectatorFrameUrl(index: number, useFrames: boolean): string {
  if (!useFrames) return staticFile(`${TUTORIAL_ASSET_PREFIX}/refs/spectator-live.jpg`);
  return staticFile(`${TUTORIAL_ASSET_PREFIX}/${SPECTATOR_FRAMES_DIR}/f${String(index).padStart(3, '0')}.jpg`);
}

function Office() {
  return (
    <group>
      <Floor color="#e2c39a" />
      {/* 後牆、窗戶、時鐘、盆栽 */}
      <Box pos={[0, 1.6, -2.1]} size={[8, 3.2, 0.1]} color="#f6e6cf" />
      <Box pos={[-1.5, 1.75, -2.04]} size={[1.3, 0.9, 0.04]} color="#ffffff" />
      <Box pos={[-1.5, 1.75, -2.02]} size={[1.18, 0.78, 0.03]} color="#bfe3f2" />
      <Box pos={[-1.5, 1.75, -2.0]} size={[0.04, 0.78, 0.02]} color="#ffffff" />
      <mesh position={[1.55, 2.05, -2.03]} rotation={[Math.PI / 2, 0, 0]} material={flatMat('#ffffff')}>
        <cylinderGeometry args={[0.18, 0.18, 0.04, 16]} />
      </mesh>
      <Box pos={[1.55, 2.08, -2.0]} size={[0.02, 0.1, 0.01]} color="#3a3a3a" />
      <Box pos={[1.6, 2.05, -2.0]} size={[0.1, 0.02, 0.01]} color="#3a3a3a" />
      <group position={[1.1, 0, -1.6]}>
        <mesh position={[0, 0.18, 0]} castShadow material={flatMat('#c4795a')}>
          <cylinderGeometry args={[0.16, 0.12, 0.36, 8]} />
        </mesh>
        {[0, 1, 2, 3, 4].map((i) => (
          <mesh key={i} position={[Math.cos(i * 1.3) * 0.12, 0.55 + (i % 2) * 0.12, Math.sin(i * 1.3) * 0.12]} rotation={[Math.sin(i) * 0.4, 0, Math.cos(i) * 0.4]} castShadow material={flatMat('#6fa86a')}>
            <coneGeometry args={[0.1, 0.5, 5]} />
          </mesh>
        ))}
      </group>
      {/* 隔板 */}
      <Box pos={[-1.15, 0.62, -0.7]} size={[0.06, 1.24, 1.6]} color="#c9cfd8" />
    </group>
  );
}

export function S03Scene({ frame, fps, durationInFrames, useFrames }: { frame: number; fps: number; durationInFrames: number; useFrames: boolean }) {
  const { width, height } = useVideoConfig();
  const t = frame / fps;
  const plan = s03Plan(durationInFrames / fps, S03_FULLSCREEN_SEC);
  const push = s03PushProgress(plan, t);
  const cam = s03Camera(plan, t, width / height);
  const tex = useImageTexture(spectatorFrameUrl(spectatorFrameIndex(frame, durationInFrames), useFrames));
  // 開場螢幕暗著（阿傑還在偷瞄），停留結束前「點開連結」螢幕亮起
  const glow = 0.35 + 0.65 * smoothstep(plan.holdSec - 0.6, plan.holdSec, t);
  return (
    <ThreeCanvas width={width} height={height} dpr={1} shadows camera={{ fov: cam.fov, near: 0.02, far: 100 }} gl={GL_OPTIONS}>
      <FrameCamera position={cam.position} target={cam.target} fov={cam.fov} />
      <WarmLights focus={[0, 0.6, -0.6]} shadowSpan={3} intensity={0.95} />
      <Office />
      <AJieAtDesk frame={frame} fps={fps} screen={S03_SCREEN} screenTexture={tex} screenGlow={glow} lockOn={smoothstep(0, 0.25, push) + smoothstep(plan.holdSec - 0.6, plan.holdSec, t)} />
    </ThreeCanvas>
  );
}

function BroadcastTitle({ from }: { from: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const o = interpolate(frame, [from + 0.2 * fps, from + 0.7 * fps], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', fontFamily: FONT_FAMILY, pointerEvents: 'none' }}>
      <div
        style={{
          opacity: o,
          transform: `scale(${0.92 + 0.08 * o})`,
          background: 'rgba(15,23,42,0.62)',
          borderRadius: 28,
          padding: '26px 56px 30px',
          textAlign: 'center',
          marginTop: -160,
        }}
      >
        <div style={{ fontSize: 92, fontWeight: 900, color: '#ffffff', letterSpacing: 1 }}>CycleEagleEye</div>
        <div style={{ fontSize: 50, fontWeight: 800, color: '#fde047', marginTop: 8 }}>公路車約騎 3D 觀戰室</div>
      </div>
    </AbsoluteFill>
  );
}

export function S03Shot({ durationInFrames, useFrames }: { durationInFrames: number; useFrames: boolean }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const plan = s03Plan(durationInFrames / fps, S03_FULLSCREEN_SEC);
  const cutFrame = Math.round(plan.cutSec * fps);
  if (frame < cutFrame) {
    const labelOpacity = 1 - smoothstep(0.2, 0.5, s03PushProgress(plan, frame / fps));
    return (
      <AbsoluteFill style={{ background: '#f6e6cf' }}>
        <S03Scene frame={frame} fps={fps} durationInFrames={durationInFrames} useFrames={useFrames} />
        <CopyrightCorner text={SPECTATOR_COPYRIGHT} />
        <div style={{ position: 'absolute', right: 24, top: 20, fontFamily: FONT_FAMILY, fontSize: 32, color: 'rgba(80,50,30,0.75)', opacity: labelOpacity }}>
          螢幕畫面：觀戰室實錄
        </div>
      </AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill style={{ background: '#000' }}>
      <Img src={spectatorFrameUrl(spectatorFrameIndex(frame, durationInFrames), useFrames)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      <BroadcastTitle from={cutFrame} />
      <CopyrightCorner text={SPECTATOR_COPYRIGHT} />
    </AbsoluteFill>
  );
}
