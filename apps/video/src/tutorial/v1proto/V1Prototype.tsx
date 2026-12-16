/**
 * V1 雛形預覽（composition id: `v1-proto`）：S01 小光騎車 → S03 阿傑肩後推進螢幕、切全螢幕觀戰室 → 角色一覽。
 * 旁白用 BreezyVoice 試配（`v1proto/narration.json`，由 `scripts/v1proto-voice.ts assemble` 產生）；
 * 沒有旁白時用字數估算時間、不出聲。這支只給使用者看雛形，不是 V1 成片。
 */
import { ThreeCanvas } from '@remotion/three';
import { AbsoluteFill, Html5Audio, Sequence, staticFile, useCurrentFrame, useVideoConfig, type CalculateMetadataFunction } from 'remotion';
import { TUTORIAL_ASSET_PREFIX, tutorialAssetUrl } from '../assets.js';
import { LineupLabels, LineupScene } from '../characters/CharacterLineup.js';
import { WARM_BG } from '../characters/palette.js';
import { GL_OPTIONS } from '../characters/Stage.js';
import { Subtitles } from '../components/Basics.js';
import { TUTORIAL_FPS } from '../timing.js';
import type { NarrationManifest } from '../types.js';
import { SPECTATOR_FRAMES_DIR } from './constants.js';
import { S01Shot } from './ShotS01.js';
import { S03Shot } from './ShotS03.js';
import { buildV1ProtoTimeline, PROTO_VIDEO_ID } from './timeline.js';

export interface V1PrototypeProps extends Record<string, unknown> {
  narration: NarrationManifest | null;
  /** 觀戰室逐格圖在不在（不在就用靜態參考截圖） */
  spectatorFrames: boolean;
}

export const defaultV1PrototypeProps: V1PrototypeProps = { narration: null, spectatorFrames: false };

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

async function exists(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { method: 'HEAD' })).ok;
  } catch {
    return false;
  }
}

export const calculateV1PrototypeMetadata: CalculateMetadataFunction<V1PrototypeProps> = async ({ props }) => {
  const narration = props.narration ?? (await fetchJson<NarrationManifest>(staticFile(`${TUTORIAL_ASSET_PREFIX}/${PROTO_VIDEO_ID}/narration.json`)));
  const spectatorFrames = props.spectatorFrames || (await exists(staticFile(`${TUTORIAL_ASSET_PREFIX}/${SPECTATOR_FRAMES_DIR}/f001.jpg`)));
  const tl = buildV1ProtoTimeline(narration, TUTORIAL_FPS);
  return { durationInFrames: tl.totalFrames, props: { ...props, narration, spectatorFrames } };
};

function LineupEnd() {
  const { width, height } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: `linear-gradient(180deg, ${WARM_BG.top} 0%, ${WARM_BG.bottom} 100%)` }}>
      <ThreeCanvas width={width} height={height} dpr={1} shadows camera={{ fov: 27, near: 0.05, far: 200 }} gl={GL_OPTIONS}>
        <LineupNow />
      </ThreeCanvas>
      <LineupLabels />
    </AbsoluteFill>
  );
}

/** Sequence 裡的 useCurrentFrame 從 0 起算 */
function LineupNow() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return <LineupScene frame={frame} fps={fps} />;
}

export function V1Prototype({ narration, spectatorFrames }: V1PrototypeProps) {
  const { fps } = useVideoConfig();
  const tl = buildV1ProtoTimeline(narration, fps);
  const [s01, s03] = tl.shots;
  return (
    <AbsoluteFill style={{ background: '#000' }}>
      {s01 ? (
        <Sequence name="S01 小光騎車" from={s01.startFrame} durationInFrames={s01.durationInFrames}>
          <S01Shot durationInFrames={s01.durationInFrames} />
        </Sequence>
      ) : null}
      {s03 ? (
        <Sequence name="S03 阿傑推進螢幕" from={s03.startFrame} durationInFrames={s03.durationInFrames}>
          <S03Shot durationInFrames={s03.durationInFrames} useFrames={spectatorFrames} />
        </Sequence>
      ) : null}
      <Sequence name="角色一覽" from={tl.lineup.startFrame} durationInFrames={tl.lineup.durationInFrames}>
        <LineupEnd />
      </Sequence>
      {tl.shots.map((shot) => (
        <Sequence key={`sub-${shot.id}`} name={`字幕 ${shot.id}`} from={shot.startFrame} durationInFrames={shot.durationInFrames}>
          <Subtitles lines={shot.lines} />
        </Sequence>
      ))}
      {tl.shots.map((shot) =>
        shot.audio ? (
          <Sequence key={`vo-${shot.id}`} name={`旁白 ${shot.id}`} from={shot.startFrame + shot.audio.fromFrame}>
            <Html5Audio src={tutorialAssetUrl(shot.audio.file)} />
          </Sequence>
        ) : null,
      )}
      <div
        style={{
          position: 'absolute',
          right: 20,
          bottom: 16,
          background: 'rgba(15,23,42,0.6)',
          color: '#fff',
          fontSize: 20,
          padding: '4px 12px',
          borderRadius: 8,
          fontFamily: 'system-ui',
          opacity: 0.85,
        }}
      >
        V1 雛形 · 旁白 BreezyVoice 試配
      </div>
    </AbsoluteFill>
  );
}
