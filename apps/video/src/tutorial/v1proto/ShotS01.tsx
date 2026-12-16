/**
 * S01 雛形：清晨山路，小光踩踏前進；側面中景跟拍，最後 2 秒慢慢推近到笑臉。
 * 右上角淡入小字卡「看完你會知道：沒出門的人怎麼一起參加約騎」。
 */
import { ThreeCanvas } from '@remotion/three';
import { useMemo } from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { riderHeadLocal, Xiaoguang } from '../characters/Characters.js';
import { chibiRiderPose } from '../characters/motion.js';
import { CharacterDetail } from '../characters/detail.js';
import { flatMat } from '../characters/parts.js';
import { FrameCamera, GL_OPTIONS, WarmLights } from '../characters/Stage.js';
import { FONT_FAMILY } from '../theme.js';
import { createRng } from '../../toon/prng.js';
import { s01Camera, S01_PUSH_SEC, type Vec3 } from './camera.js';

const ROAD_FROM = -12;
const ROAD_TO = 48;

interface Tree {
  x: number;
  z: number;
  h: number;
  tone: string;
}

function makeTrees(): Tree[] {
  const rng = createRng(20261205);
  const tones = ['#6fa86a', '#86b86b', '#5e9a64', '#9cc477'];
  const out: Tree[] = [];
  for (let x = ROAD_FROM; x < ROAD_TO; x += 1.1 + rng() * 1.4) {
    out.push({ x, z: -1.6 - rng() * 3.2, h: 0.9 + rng() * 1.1, tone: tones[Math.floor(rng() * tones.length)]! });
  }
  for (let x = ROAD_FROM; x < ROAD_TO; x += 3 + rng() * 4) {
    out.push({ x, z: 1.7 + rng() * 0.8, h: 0.35 + rng() * 0.25, tone: tones[Math.floor(rng() * tones.length)]! });
  }
  return out;
}

interface Mountain {
  x: number;
  z: number;
  r: number;
  h: number;
  color: string;
}

function makeMountains(): Mountain[] {
  const rng = createRng(77);
  const out: Mountain[] = [];
  for (let x = -20; x < 75; x += 6 + rng() * 5) out.push({ x, z: -16 - rng() * 4, r: 5 + rng() * 3, h: 3.5 + rng() * 3, color: '#86ad8f' });
  for (let x = -25; x < 85; x += 9 + rng() * 6) out.push({ x, z: -30 - rng() * 6, r: 9 + rng() * 5, h: 6 + rng() * 4, color: '#a9c4bd' });
  return out;
}

function MountainRoad() {
  const trees = useMemo(makeTrees, []);
  const mountains = useMemo(makeMountains, []);
  const len = ROAD_TO - ROAD_FROM;
  const mid = (ROAD_TO + ROAD_FROM) / 2;
  return (
    <group>
      {/* 草地與路面 */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[mid, -0.01, -10]} receiveShadow material={flatMat('#b7d088', { roughness: 1 })}>
        <planeGeometry args={[len + 80, 60]} />
      </mesh>
      <mesh position={[mid, 0.005, 0]} receiveShadow material={flatMat('#7c7774', { roughness: 0.95 })}>
        <boxGeometry args={[len, 0.02, 1.5]} />
      </mesh>
      {Array.from({ length: Math.floor(len / 1.6) }, (_, i) => (
        <mesh key={`l${i}`} position={[ROAD_FROM + i * 1.6, 0.017, -0.3]} receiveShadow material={flatMat('#f7f3e8')}>
          <boxGeometry args={[0.7, 0.004, 0.05]} />
        </mesh>
      ))}
      {/* 路肩白線 */}
      <mesh position={[mid, 0.017, 0.68]} receiveShadow material={flatMat('#f7f3e8')}>
        <boxGeometry args={[len, 0.004, 0.04]} />
      </mesh>
      {/* 護欄 */}
      <mesh position={[mid, 0.32, -0.9]} castShadow material={flatMat('#d6dbe0', { metalness: 0.2, roughness: 0.5 })}>
        <boxGeometry args={[len, 0.07, 0.03]} />
      </mesh>
      {Array.from({ length: Math.floor(len / 1.4) }, (_, i) => (
        <mesh key={`p${i}`} position={[ROAD_FROM + i * 1.4, 0.17, -0.9]} castShadow material={flatMat('#b9c0c8')}>
          <boxGeometry args={[0.04, 0.34, 0.04]} />
        </mesh>
      ))}
      {trees.map((t, i) => (
        <group key={`t${i}`} position={[t.x, 0, t.z]}>
          <mesh position={[0, t.h * 0.18, 0]} castShadow material={flatMat('#8a6446')}>
            <cylinderGeometry args={[0.05, 0.07, t.h * 0.36, 5]} />
          </mesh>
          <mesh position={[0, t.h * 0.62, 0]} castShadow material={flatMat(t.tone)}>
            <coneGeometry args={[t.h * 0.32, t.h * 0.8, 6]} />
          </mesh>
        </group>
      ))}
      {mountains.map((m, i) => (
        <mesh key={`m${i}`} position={[m.x, m.h / 2 - 0.2, m.z]} material={flatMat(m.color, { roughness: 1 })}>
          <coneGeometry args={[m.r, m.h, 6]} />
        </mesh>
      ))}
    </group>
  );
}

export function S01Scene({ frame, fps, durationInFrames }: { frame: number; fps: number; durationInFrames: number }) {
  const { width, height } = useVideoConfig();
  const pose = chibiRiderPose(frame, fps);
  const x = pose.distance;
  const head = riderHeadLocal(frame, fps);
  const headWorld: Vec3 = [head[0] + x, head[1], head[2]];
  const cam = s01Camera(frame / fps, durationInFrames / fps, x, headWorld);
  return (
    <ThreeCanvas width={width} height={height} dpr={1} shadows camera={{ fov: cam.fov, near: 0.05, far: 300 }} gl={GL_OPTIONS}>
      <fog attach="fog" args={['#f9dfc4', 18, 70]} />
      <FrameCamera position={cam.position} target={cam.target} fov={cam.fov} />
      <WarmLights focus={[x + 0.5, 0, 0]} shadowSpan={5} />
      <MountainRoad />
      <group position={[x, 0, 0]}>
        <CharacterDetail distant={frame < durationInFrames - S01_PUSH_SEC * fps}>
          <Xiaoguang frame={frame} fps={fps} />
        </CharacterDetail>
      </group>
    </ThreeCanvas>
  );
}

/** 右上角的「看完你會知道」小字卡 */
export function GoalCard() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const o = interpolate(frame, [0.8 * fps, 1.4 * fps], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <div
      style={{
        position: 'absolute',
        right: 56,
        top: 48,
        opacity: o,
        transform: `translateY(${(1 - o) * -12}px)`,
        background: 'rgba(255,250,240,0.92)',
        borderRadius: 18,
        padding: '14px 24px',
        fontFamily: FONT_FAMILY,
        boxShadow: '0 6px 20px rgba(120,70,20,0.18)',
        borderLeft: '8px solid #f28a2e',
        maxWidth: 560,
      }}
    >
      <div style={{ fontSize: 32, fontWeight: 800, color: '#b2611d' }}>看完你會知道</div>
      <div style={{ fontSize: 32, fontWeight: 800, color: '#4a2f1a', marginTop: 4, lineHeight: 1.3 }}>沒出門的人怎麼一起參加約騎</div>
    </div>
  );
}

export function S01Shot({ durationInFrames }: { durationInFrames: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: 'linear-gradient(180deg, #bfe1ee 0%, #f9e3c6 58%, #f9dfc4 100%)' }}>
      <S01Scene frame={frame} fps={fps} durationInFrames={durationInFrames} />
      <GoalCard />
    </AbsoluteFill>
  );
}
