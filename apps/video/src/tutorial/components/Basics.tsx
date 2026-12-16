/**
 * 教學影片基本元件：雙語字幕、素材缺少時的佔位框、版權標示角落文字。
 */
import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import type { TimedLine } from '../timing.js';
import { FONT_FAMILY } from '../theme.js';

const captionStyle = {
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  textWrap: 'balance',
  WebkitTextStroke: '2px #17202a',
  paintOrder: 'stroke fill',
} as const;

/** 字幕：上中文、下英文，大字、半透明底；一次只顯示一句（每個語言最多兩行） */
export function Subtitles({ lines }: { lines: TimedLine[] }) {
  const frame = useCurrentFrame();
  const line = lines.find((l) => frame >= l.startFrame && frame < l.endFrame);
  if (!line) return null;
  const fade = 4;
  const opacity = Math.min(
    interpolate(frame, [line.startFrame, line.startFrame + fade], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }),
    interpolate(frame, [line.endFrame - fade, line.endFrame], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }),
  );
  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 90, pointerEvents: 'none' }}>
      <div
        style={{
          opacity,
          maxWidth: 1770,
          background: 'rgba(15, 23, 42, 0.72)',
          borderRadius: 22,
          padding: '14px 40px 16px',
          textAlign: 'center',
          fontFamily: FONT_FAMILY,
          boxShadow: '0 8px 30px rgba(0,0,0,0.25)',
        }}
      >
        <div style={{ ...captionStyle, color: '#ffffff', fontSize: 76, fontWeight: 800, lineHeight: 1.25, letterSpacing: 1 }}>
          {line.zh}
        </div>
        <div style={{ ...captionStyle, color: '#fde68a', fontSize: 46, fontWeight: 700, lineHeight: 1.3, marginTop: 4 }}>{line.en}</div>
      </div>
    </AbsoluteFill>
  );
}

/** 素材缺少時的灰色佔位框（渲染不會失敗） */
export function Placeholder({ pending, compact = false, prefix = '待錄' }: { pending: string; compact?: boolean; prefix?: string }) {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'repeating-linear-gradient(45deg, #cbd5e1 0 26px, #d6dee8 26px 52px)',
        border: '4px dashed #64748b',
        boxSizing: 'border-box',
        fontFamily: FONT_FAMILY,
      }}
    >
      <div
        style={{
          background: 'rgba(255,255,255,0.88)',
          color: '#334155',
          fontSize: compact ? 32 : 44,
          fontWeight: 800,
          padding: compact ? '8px 14px' : '18px 36px',
          borderRadius: 14,
          textAlign: 'center',
          maxWidth: '86%',
        }}
      >
        {prefix}：{pending}
      </div>
    </div>
  );
}

/** 版權標示：左下角小字，燒入畫面 */
export function CopyrightCorner({ text }: { text: string }) {
  return (
    <div
      style={{
        position: 'absolute',
        left: 18,
        bottom: 8,
        maxWidth: 1884,
        lineHeight: 1.08,
        fontFamily: FONT_FAMILY,
        fontSize: 32,
        color: 'rgba(255,255,255,0.95)',
        background: 'rgba(15,23,42,0.55)',
        padding: '3px 10px',
        borderRadius: 6,
      }}
    >
      {text}
    </div>
  );
}

/** 角落的小標籤（「示意畫面」等） */
export function CornerTag({ text, color = '#f59e0b', side = 'right' }: { text: string; color?: string; side?: 'left' | 'right' }) {
  return (
    <div
      style={{
        position: 'absolute',
        [side]: 22,
        top: 20,
        fontFamily: FONT_FAMILY,
        fontSize: 32,
        fontWeight: 800,
        color: '#fff',
        background: color,
        padding: '6px 16px',
        borderRadius: 10,
      }}
    >
      {text}
    </div>
  );
}
