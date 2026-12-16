/**
 * 外部影片片段鏡頭（剪輯式組合）：
 * - 片段 `clips/<鏡號>.mp4` 放在 `clip.rect`（預設全畫面），比例不同時 cover 裁切；靜音播放，
 *   聲音交給旁白與背景音樂。可設裁切起點與長度，片段不夠長時停在最後一格。
 * - 片段旁邊或上面疊裝置畫面（`clip.overlays`）。
 * - 片段檔案不存在時，在同一區域畫 fallback（SVG 火柴人版，等比縮進區域）並標「待生成」；
 *   沒有 fallback 就畫灰色佔位框。
 */
import type { ReactNode } from 'react';
import { AbsoluteFill, Freeze, OffthreadVideo, useCurrentFrame, useVideoConfig } from 'remotion';
import { tutorialAssetUrl } from '../assets.js';
import { clipPlayback } from '../clip.js';
import { rectToPixels } from '../layout.js';
import { FONT_FAMILY } from '../theme.js';
import type { ClipSpec } from '../types.js';
import { Placeholder } from './Basics.js';
import { DeviceOverlay } from './DeviceOverlay.js';

export function ClipShot({
  clip,
  available,
  durationSec,
  fallback,
  lineStarts,
}: {
  clip: ClipSpec;
  available: ReadonlySet<string>;
  durationSec: number | undefined;
  /** 片段缺少時畫的內容（以 1920×1080 版面畫，等比縮進片段區域） */
  fallback?: ReactNode;
  /** 每句旁白在鏡頭內的開始幀（裝置畫面的時間點用） */
  lineStarts: readonly number[];
}) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const box = rectToPixels(clip.rect, width, height);
  const has = available.has(clip.src);

  let content: ReactNode;
  if (has) {
    const p = clipPlayback(frame, fps, clip, durationSec);
    const video = (
      <OffthreadVideo
        src={tutorialAssetUrl(clip.src)}
        muted
        trimBefore={p.trimBefore || undefined}
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
      />
    );
    content = p.freezeAt !== null ? <Freeze frame={p.freezeAt}>{video}</Freeze> : video;
  } else if (fallback && clip.fallbackFit === 'fill') {
    content = <AbsoluteFill>{fallback}</AbsoluteFill>;
  } else if (fallback) {
    const scale = Math.min(box.width / width, box.height / height);
    content = (
      <div
        style={{
          position: 'absolute',
          left: (box.width - width * scale) / 2,
          top: (box.height - height * scale) / 2,
          width,
          height,
          transform: `scale(${scale})`,
          transformOrigin: '0 0',
        }}
      >
        {fallback}
      </div>
    );
  } else {
    content = <Placeholder pending={clip.pending} prefix="待生成" />;
  }

  return (
    <AbsoluteFill style={{ background: clip.background ?? 'linear-gradient(135deg, #0f2744, #1e3a5f)' }}>
      <div style={{ position: 'absolute', left: box.left, top: box.top, width: box.width, height: box.height, overflow: 'hidden' }}>
        {content}
        {!has && fallback && (
          <div
            style={{
              position: 'absolute',
              right: 14,
              top: 14,
              maxWidth: '70%',
              fontFamily: FONT_FAMILY,
              fontSize: 22,
              fontWeight: 800,
              color: '#fff',
              background: 'rgba(15,23,42,0.72)',
              padding: '5px 12px',
              borderRadius: 10,
            }}
          >
            佔位：待生成 {clip.src}
          </div>
        )}
      </div>
      {clip.overlays?.map((o, i) => (
        <DeviceOverlay key={i} spec={o} lineStarts={lineStarts} available={available} />
      ))}
    </AbsoluteFill>
  );
}
