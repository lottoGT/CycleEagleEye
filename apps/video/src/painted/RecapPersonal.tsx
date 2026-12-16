/**
 * 個人照片版紀念片模板（composition id: `recap-personal`）。
 * 直接使用已渲染好的公版 MP4，完全不重算 3D：
 * - 有路線位置（`routeDistM !== null`）的照片：在 `videoMsAtRouteDist` 處以 Remotion `<Freeze>` 停格公版畫面，
 *   疊上手繪明信片風格照片卡片 `RECAP_PHOTO_PAUSE_MS`（2 秒），接著繼續播放；
 * - 無位置（`routeDistM === null`）的照片：排在終點慶祝結束後、排行榜開始前依序停格顯示；
 * - 照片最多 `RECAP_PERSONAL_PHOTOS_MAX`（8）張。
 */
import { useMemo } from 'react';
import {
  AbsoluteFill,
  Easing,
  Freeze,
  Img,
  interpolate,
  OffthreadVideo,
  Sequence,
  staticFile,
  useCurrentFrame,
} from 'remotion';
import { FONT_SANS, FONT_SERIF } from './constants.js';
import {
  YANGMINGSHAN_SCENE_FIXTURE,
  YANGMINGSHAN_TEST_PHOTOS,
} from './fixtures/yangmingshanScene.js';
import { buildPaintedTimeline, buildPersonalPhotoPlan, toTimelineSummary } from './timeline.js';
import type { RecapPersonalPhoto, RecapPersonalProps } from './types.js';

function resolveMediaSrc(src: string): string {
  if (
    src.startsWith('http://') ||
    src.startsWith('https://') ||
    src.startsWith('data:') ||
    src.startsWith('/')
  ) {
    return src;
  }
  return staticFile(src);
}

const DEFAULT_TIMELINE_SUMMARY = toTimelineSummary(buildPaintedTimeline(YANGMINGSHAN_SCENE_FIXTURE));

export const defaultRecapPersonalProps: RecapPersonalProps = {
  baseVideoSrc: 'recap-painted-base.mp4',
  photos: [...YANGMINGSHAN_TEST_PHOTOS],
  timeline: DEFAULT_TIMELINE_SUMMARY,
};

function formatTaiwanTimeBadge(takenAt: number | null | undefined): string {
  if (takenAt === null || takenAt === undefined || !Number.isFinite(takenAt)) return '旅途留影';
  const tw = new Date(takenAt + 8 * 3600_000);
  const hh = String(tw.getUTCHours()).padStart(2, '0');
  const mm = String(tw.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} 留影`;
}

function PhotoCardOverlay({
  photo,
  durationFrames,
  afterFinish,
}: {
  photo: RecapPersonalPhoto;
  durationFrames: number;
  afterFinish: boolean;
}) {
  const localFrame = useCurrentFrame();
  const enterEnd = Math.min(10, Math.floor(durationFrames / 4));
  const exitStart = Math.max(enterEnd + 1, durationFrames - 10);

  const opacity = interpolate(localFrame, [0, enterEnd, exitStart, durationFrames], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const scale = interpolate(localFrame, [0, enterEnd + 4], [0.9, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.back(1.2)),
  });
  const tiltDeg = interpolate(localFrame, [0, durationFrames], [-1.4, 0.8], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const locationLabel = afterFinish
    ? '終點回憶'
    : photo.routeDistM !== null
      ? `路線 ${(photo.routeDistM / 1000).toFixed(2)} km`
      : formatTaiwanTimeBadge(photo.takenAt);

  return (
    <AbsoluteFill
      style={{
        background: `rgba(16, 32, 48, ${(opacity * 0.42).toFixed(3)})`,
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0 62px',
        fontFamily: FONT_SANS,
      }}
    >
      {/* 溫潤手繪拍立得明信片相框 */}
      <div
        style={{
          width: '100%',
          maxWidth: 940,
          padding: '28px 28px 36px',
          borderRadius: 30,
          background: '#fffdf7',
          border: '2px solid rgba(44, 72, 92, 0.14)',
          boxShadow: '0 28px 72px rgba(10, 24, 38, 0.45)',
          opacity,
          transform: `scale(${scale.toFixed(3)}) rotate(${tiltDeg.toFixed(2)}deg)`,
          display: 'flex',
          flexDirection: 'column',
          gap: 22,
        }}
      >
        {/* 頂部地點與上傳者標示 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '0 6px',
          }}
        >
          <span
            style={{
              flexShrink: 0,
              padding: '8px 20px',
              borderRadius: 999,
              background: afterFinish ? 'rgba(217, 119, 6, 0.14)' : 'rgba(37, 99, 235, 0.12)',
              color: afterFinish ? '#b45309' : '#1d4ed8',
              fontSize: 42,
              fontWeight: 800,
              letterSpacing: 1,
            }}
          >
            {locationLabel}
          </span>
          <span
            style={{
              fontSize: 42,
              fontWeight: 700,
              color: '#3b566e',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              minWidth: 0,
            }}
          >
            拍攝 · {photo.uploaderName}
          </span>
        </div>

        {/* 照片本體 */}
        <div
          style={{
            width: '100%',
            aspectRatio: '4 / 3',
            borderRadius: 20,
            overflow: 'hidden',
            background: '#e2ecf5',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Img
            src={resolveMediaSrc(photo.imageUrl)}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
            }}
          />
        </div>

        {/* 照片說明 */}
        {photo.caption && (
          <div
            style={{
              padding: '4px 10px 0',
              fontFamily: FONT_SERIF,
              fontSize: 50,
              fontWeight: 700,
              lineHeight: 1.4,
              color: '#1b3144',
              textAlign: 'center',
            }}
          >
            {photo.caption}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
}

export function RecapPersonal(props: RecapPersonalProps) {
  const baseVideoSrc = props.baseVideoSrc ?? defaultRecapPersonalProps.baseVideoSrc;
  const photos = props.photos ?? defaultRecapPersonalProps.photos;
  const timeline = props.timeline ?? defaultRecapPersonalProps.timeline;

  const plan = useMemo(() => buildPersonalPhotoPlan(timeline, photos), [timeline, photos]);
  const videoSrc = resolveMediaSrc(baseVideoSrc);

  return (
    <AbsoluteFill style={{ background: '#0f1f30' }}>
      {plan.slices.map((slice, idx) => {
        if (slice.kind === 'play') {
          return (
            <Sequence
              key={`play-${idx}-${slice.outputStartFrame}`}
              from={slice.outputStartFrame}
              durationInFrames={slice.durationFrames}
            >
              <OffthreadVideo
                src={videoSrc}
                startFrom={slice.baseFrame}
                muted
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            </Sequence>
          );
        }

        return (
          <Sequence
            key={`freeze-${idx}-${slice.outputStartFrame}`}
            from={slice.outputStartFrame}
            durationInFrames={slice.durationFrames}
          >
            <Freeze frame={0}>
              <OffthreadVideo
                src={videoSrc}
                startFrom={slice.baseFrame}
                muted
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            </Freeze>
            {slice.photo && (
              <PhotoCardOverlay
                photo={slice.photo}
                durationFrames={slice.durationFrames}
                afterFinish={Boolean(slice.afterFinish)}
              />
            )}
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}
