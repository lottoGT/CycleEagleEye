/**
 * 教學影片模板（composition `tutorial-<影片代號>`）。
 * 劇本資料 → 時間軸（秒數由旁白音檔決定）→ 每個鏡頭的畫面、字幕、旁白，加上會自動壓低的背景音樂。
 * 素材在 calculateMetadata 檢查，缺的畫佔位框；沒有旁白音檔時用估算時間、不出聲。
 */
import type { CalculateMetadataFunction } from 'remotion';
import { AbsoluteFill, Html5Audio, interpolate, Sequence, useCurrentFrame } from 'remotion';
import { EMPTY_ASSET_STATE, loadTutorialAssetState, SCENE_ASSETS, tutorialAssetUrl } from './assets.js';
import { CatalogCard, ChapterCard, PrivacyCards, RolesCard, TitleCard } from './components/Cards.js';
import { Placeholder, Subtitles } from './components/Basics.js';
import { ClipShot } from './components/ClipShot.js';
import { ScreenShot } from './components/ScreenShot.js';
import { MUSIC_TRACK } from './music.js';
import { Broadcast, Chat, Devices, Family, RideRoles, Riding, Spectator, TrafficPreview } from './scenes/FinalScenes.js';
import { StickRidingPhone, V1S01Split, type SceneProps } from './scenes/V1Scenes.js';
import { TUTORIAL_SCRIPTS } from './scripts/index.js';
import { FONT_FAMILY } from './theme.js';
import { buildTutorialTimeline, musicVolumeAt, TUTORIAL_FPS, type TimedShot } from './timing.js';
import type { ShotVisual, TutorialAssetState, TutorialSceneId } from './types.js';

export type TutorialVideoProps = {
  videoId: string;
  assets: TutorialAssetState;
  /** 關掉背景音樂（試聽旁白用） */
  muteMusic?: boolean;
};

/** 鏡頭之間交叉淡化的幀數 */
const CROSSFADE = 8;

const SCENES: Record<TutorialSceneId, (p: SceneProps) => React.ReactElement> = {
  riding: Riding, family: Family, broadcast: Broadcast, spectator: Spectator,
  'traffic-preview': TrafficPreview, chat: Chat, devices: Devices, 'ride-roles': RideRoles,
  'v1-s01-split': V1S01Split,
  'stick-riding-phone': StickRidingPhone,
};

function ShotVisualView({
  shot,
  visual,
  available,
  clipDurations,
}: {
  shot: TimedShot;
  visual: ShotVisual;
  available: ReadonlySet<string>;
  clipDurations: Record<string, number>;
}) {
  const v = visual;
  switch (v.kind) {
    case 'clip':
      return (
        <ClipShot
          clip={v.clip}
          available={available}
          durationSec={clipDurations[v.clip.src]}
          lineStarts={shot.lines.map((l) => l.startFrame)}
          fallback={v.fallback ? <ShotVisualView shot={shot} visual={v.fallback} available={available} clipDurations={clipDurations} /> : undefined}
        />
      );
    case 'screen':
      return <ScreenShot visual={v} available={available.has(v.src)} durationInFrames={shot.durationInFrames} />;
    case 'scene': {
      if (SCENE_ASSETS[v.scene]?.some((file) => !available.has(file))) {
        return <Placeholder pending={shot.spec.label} prefix="待載入素材" />;
      }
      const Scene = SCENES[v.scene];
      return <Scene shot={shot} available={available} />;
    }
    case 'roles':
      return <RolesCard visual={v} shot={shot} />;
    case 'privacy':
      return <PrivacyCards visual={v} shot={shot} />;
    case 'catalog':
      return <CatalogCard visual={v} shot={shot} />;
    case 'chapter':
      return <ChapterCard index={v.index} title={v.title} titleEn={v.titleEn} />;
    case 'title':
      return <TitleCard title={v.title} sub={v.sub} />;
  }
}

function FadeIn({ children, enabled }: { children: React.ReactNode; enabled: boolean }) {
  const frame = useCurrentFrame();
  const opacity = enabled ? interpolate(frame, [0, CROSSFADE], [0, 1], { extrapolateRight: 'clamp' }) : 1;
  return <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>;
}

export function TutorialVideo({ videoId, assets, muteMusic = false }: TutorialVideoProps) {
  const script = TUTORIAL_SCRIPTS[videoId];
  if (!script) {
    return (
      <AbsoluteFill style={{ background: '#7f1d1d', color: '#fff', fontSize: 60, fontFamily: FONT_FAMILY, alignItems: 'center', justifyContent: 'center' }}>
        沒有這支影片的劇本：{videoId}
      </AbsoluteFill>
    );
  }
  const available = new Set(assets.available);
  const timeline = buildTutorialTimeline(script, assets.narration, TUTORIAL_FPS);
  const musicOk = !muteMusic && available.has(MUSIC_TRACK.file);
  const last = timeline.shots.length - 1;
  return (
    <AbsoluteFill style={{ background: '#0f172a', fontFamily: FONT_FAMILY }}>
      {/* 畫面：前一鏡多留 CROSSFADE 幀墊在下面，下一鏡淡入蓋上去，時間不會位移 */}
      {timeline.shots.map((shot, i) => (
        <Sequence
          key={shot.spec.id}
          name={`${shot.spec.id} ${shot.spec.label}`}
          from={shot.startFrame}
          durationInFrames={shot.durationInFrames + (i < last ? CROSSFADE : 0)}
        >
          <FadeIn enabled={i > 0}>
            <ShotVisualView shot={shot} visual={shot.spec.visual} available={available} clipDurations={assets.clipDurations ?? {}} />
          </FadeIn>
        </Sequence>
      ))}
      {/* 字幕在最上層 */}
      {timeline.shots.map((shot) => (
        <Sequence key={`sub-${shot.spec.id}`} name={`字幕 ${shot.spec.id}`} from={shot.startFrame} durationInFrames={shot.durationInFrames}>
          <Subtitles lines={shot.lines} />
        </Sequence>
      ))}
      {/* 旁白 */}
      {timeline.shots.map((shot) =>
        shot.audio && available.has(shot.audio.file) ? (
          <Sequence
            key={`vo-${shot.spec.id}`}
            name={`旁白 ${shot.spec.id}`}
            from={shot.startFrame + shot.audio.fromFrame}
            durationInFrames={shot.audio.durationInFrames + 2}
          >
            <Html5Audio src={tutorialAssetUrl(shot.audio.file)} />
          </Sequence>
        ) : null,
      )}
      {/* 背景音樂：有旁白時自動壓低，片頭淡入、片尾淡出 */}
      {musicOk && (
        <Sequence name="背景音樂" from={0} durationInFrames={timeline.totalFrames}>
          <Html5Audio src={tutorialAssetUrl(MUSIC_TRACK.file)} volume={(f) => musicVolumeAt(f, timeline)} />
        </Sequence>
      )}
    </AbsoluteFill>
  );
}

export const calculateTutorialMetadata: CalculateMetadataFunction<TutorialVideoProps> = async ({ props }) => {
  const script = TUTORIAL_SCRIPTS[props.videoId];
  if (!script) return { durationInFrames: TUTORIAL_FPS * 3 };
  const assets = props.assets && props.assets.available.length > 0 ? props.assets : await loadTutorialAssetState(script);
  const timeline = buildTutorialTimeline(script, assets.narration, TUTORIAL_FPS);
  return { durationInFrames: timeline.totalFrames, props: { ...props, assets } };
};

export function defaultTutorialProps(videoId: string): TutorialVideoProps {
  return { videoId, assets: EMPTY_ASSET_STATE };
}
