/**
 * 角色一覽（composition id: `v1-characters`）：四個角色並排，下方寫名字與身分。
 * 1920×1080；做成會動的短片（3 秒），一覽 PNG 取其中一格，V1 雛形預覽片尾也用這個畫面。
 */
import { ThreeCanvas } from '@remotion/three';
import { AbsoluteFill, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { TUTORIAL_ASSET_PREFIX } from '../assets.js';
import { FONT_FAMILY } from '../theme.js';
import { S03_SCREEN } from '../v1proto/camera.js';
import { AJieAtDesk, Grandma, XiaoLuoAtLaptop, Xiaoguang } from './Characters.js';
import { CharacterDetail } from './detail.js';
import { WARM_BG } from './palette.js';
import { Floor, FrameCamera, GL_OPTIONS, WarmLights } from './Stage.js';
import { useImageTexture } from './useImageTexture.js';

export const COMPOSITION_V1_CHARACTERS = 'v1-characters';
export const LINEUP_FRAMES = 90;

export const LINEUP_CAST = [
  { name: '小光', role: '車手', desc: '橘色車衣・白安全帽・公路車', color: '#f28a2e' },
  { name: '阿嬤', role: '在家的親友', desc: '淺綠上衣・灰髮包頭・手機', color: '#5fae5a' },
  { name: '阿傑', role: '上班的親友', desc: '藍襯衫・識別證・桌機螢幕', color: '#4f86d9' },
  { name: '小騾', role: '主辦人', desc: '黃色帽 T・Mac 筆電', color: '#d9a317' },
] as const;

/** 四欄中心的 x（場景單位），配合鏡頭讓四人落在畫面 1/8、3/8、5/8、7/8 */
const COLUMN_X = [-3.45, -1.15, 1.1, 3.2];

const refUrl = (name: string) => staticFile(`${TUTORIAL_ASSET_PREFIX}/refs/${name}`);

export function LineupScene({ frame, fps }: { frame: number; fps: number }) {
  const monitorTex = useImageTexture(refUrl('spectator-live.jpg'));
  const phoneTex = useImageTexture(refUrl('spectator-phone.jpg'));
  const laptopTex = useImageTexture(refUrl('host-dashboard.jpg'));
  return (
    <CharacterDetail distant>
      <FrameCamera position={[0, 2.35, 10.6]} target={[0, 0.72, 0]} fov={27} />
      <WarmLights focus={[0, 0.5, 0]} shadowSpan={6} />
      <Floor />
      {/* 小光：原地踩踏（輪子照轉），車頭朝畫面右前方 */}
      <group position={[COLUMN_X[0]!, 0, 0.1]} rotation={[0, -0.38, 0]}>
        <Xiaoguang frame={frame} fps={fps} />
      </group>
      <group position={[COLUMN_X[1]!, 0, 0]} rotation={[0, 0.12, 0]} scale={0.95}>
        <Grandma frame={frame} fps={fps} phoneTexture={phoneTex} />
      </group>
      {/* 阿傑整組面向 -z，轉到側面才看得到臉和螢幕 */}
      <group position={[COLUMN_X[2]!, 0, 0.1]} rotation={[0, Math.PI - 1.05, 0]} scale={0.9}>
        <AJieAtDesk
          frame={frame + 60}
          fps={fps}
          screenTexture={monitorTex}
          screen={S03_SCREEN}
        />
      </group>
      <group position={[COLUMN_X[3]!, 0, 0.35]} rotation={[0, Math.PI + 0.75, 0]} scale={0.9}>
        <XiaoLuoAtLaptop frame={frame} fps={fps} laptopTexture={laptopTex} />
      </group>
    </CharacterDetail>
  );
}

export function LineupLabels() {
  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY, pointerEvents: 'none' }}>
      <div style={{ position: 'absolute', top: 52, width: '100%', textAlign: 'center' }}>
        <div style={{ fontSize: 64, fontWeight: 900, color: '#5b3a1e' }}>V1 角色</div>
        <div style={{ fontSize: 30, fontWeight: 700, color: '#9a6a3f', marginTop: 4 }}>The cast · three.js 低多邊形雛形</div>
      </div>
      {LINEUP_CAST.map((c, i) => (
        <div
          key={c.name}
          style={{ position: 'absolute', left: 240 + i * 480 - 210, width: 420, bottom: 70, textAlign: 'center' }}
        >
          <div
            style={{
              display: 'inline-block',
              background: c.color,
              color: '#ffffff',
              fontSize: 50,
              fontWeight: 900,
              padding: '6px 30px',
              borderRadius: 999,
              boxShadow: '0 6px 18px rgba(120,70,20,0.25)',
            }}
          >
            {c.name}
          </div>
          <div style={{ fontSize: 32, fontWeight: 800, color: '#5b3a1e', marginTop: 12 }}>{c.role}</div>
          <div style={{ fontSize: 24, fontWeight: 600, color: '#8a6440', marginTop: 4 }}>{c.desc}</div>
        </div>
      ))}
    </AbsoluteFill>
  );
}

export function CharacterLineup() {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: `linear-gradient(180deg, ${WARM_BG.top} 0%, ${WARM_BG.bottom} 100%)` }}>
      <ThreeCanvas width={width} height={height} dpr={1} shadows camera={{ fov: 27, near: 0.05, far: 200 }} gl={GL_OPTIONS}>
        <LineupScene frame={frame} fps={fps} />
      </ThreeCanvas>
      <LineupLabels />
    </AbsoluteFill>
  );
}
