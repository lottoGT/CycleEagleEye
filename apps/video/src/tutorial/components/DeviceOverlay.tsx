/**
 * 裝置畫面疊層：把手機／Karoo／Garmin／圓角卡片放在片段旁邊或蓋在一側。
 * 位置與大小用畫面比例；進場、退場、強調的時間用「第幾句旁白＋延遲秒數」表示。
 */
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { resolveCue } from '../layout.js';
import { ACCENT, FONT_FAMILY } from '../theme.js';
import type { Cue, DeviceOverlaySpec } from '../types.js';
import { DeviceFrame } from './DeviceFrames.js';
import { MockScreenView } from './MockScreens.js';

const LABEL_COLORS = { red: ACCENT.red, blue: ACCENT.blue, green: ACCENT.green, amber: ACCENT.amber } as const;

export function DeviceOverlay({ spec, lineStarts, available }: { spec: DeviceOverlaySpec; lineStarts: readonly number[]; available: ReadonlySet<string> }) {
  const frame = useCurrentFrame();
  const { fps, width: frameW, height: frameH } = useVideoConfig();
  const cue = (c: Cue) => resolveCue(c, lineStarts, fps);
  const enterAt = cue(spec.enter ?? {});
  const exitAt = spec.exit ? cue(spec.exit) : Number.MAX_SAFE_INTEGER;
  if (frame < enterAt || frame >= exitAt + 10) return null;

  const dur = Math.max(1, Math.round((spec.enter?.durationSec ?? 0.6) * fps));
  const p = spring({ frame: frame - enterAt, fps, durationInFrames: dur, config: { damping: 14, stiffness: 140 } });
  const out = interpolate(frame, [exitAt, exitAt + 10], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const from = spec.enter?.from ?? 'bottom';
  const dist = 0.35 * frameW;
  let transform = '';
  let opacity = Math.min(1, p * 1.4) * out;
  if (from === 'left') transform = `translateX(${(p - 1) * dist}px)`;
  else if (from === 'right') transform = `translateX(${(1 - p) * dist}px)`;
  else if (from === 'top') transform = `translateY(${(p - 1) * dist}px)`;
  else if (from === 'bottom') transform = `translateY(${(1 - p) * dist * 0.6}px)`;
  else if (from === 'zoom') transform = `scale(${0.6 + 0.4 * p})`;
  else opacity = interpolate(frame - enterAt, [0, dur], [0, 1], { extrapolateRight: 'clamp' }) * out;

  let hi = 0;
  if (spec.highlight) {
    const a = cue(spec.highlight.from);
    const b = spec.highlight.to ? cue(spec.highlight.to) : Number.MAX_SAFE_INTEGER;
    if (frame >= a && frame < b) hi = spring({ frame: frame - a, fps, config: { damping: 14 } });
  }
  const screenW = spec.w * frameW;
  const srcOk = spec.src ? available.has(spec.src) : false;
  // 示意畫面只在沒有真截圖時頂替；通知（toast）一直疊在截圖上
  const showMock = !!spec.mock && (spec.mock.kind === 'toast' || !srcOk);
  const labelColor = LABEL_COLORS[spec.labelColor ?? 'blue'];
  return (
    <div
      style={{
        position: 'absolute',
        left: spec.x * frameW,
        top: spec.y * frameH,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 16,
        opacity,
        transform: `${transform} scale(${1 + 0.06 * hi})`,
        transformOrigin: 'center center',
        filter: hi > 0.1 ? `drop-shadow(0 0 ${26 * hi}px ${labelColor})` : undefined,
      }}
    >
      <DeviceFrame
        kind={spec.device}
        width={screenW}
        aspect={spec.aspect}
        src={spec.src}
        srcAvailable={srcOk}
        pending={spec.pending}
        radius={spec.radius}
        shadow={spec.shadow ?? true}
      >
        {showMock && spec.mock ? <MockScreenView mock={spec.mock} screenW={screenW} cue={cue} /> : null}
        {showMock && spec.mock && spec.mock.kind !== 'toast' ? (
          <div style={{ position: 'absolute', right: 8, top: spec.device === 'phone' ? screenW * 0.2 : 8, fontFamily: FONT_FAMILY, fontSize: Math.max(14, screenW / 16), fontWeight: 800, color: '#fff', background: 'rgba(245,158,11,0.9)', padding: '1px 8px', borderRadius: 6 }}>
            示意
          </div>
        ) : null}
      </DeviceFrame>
      {spec.label && (
        <div
          style={{
            background: labelColor,
            color: '#fff',
            fontFamily: FONT_FAMILY,
            fontSize: 24,
            fontWeight: 900,
            lineHeight: 1.3,
            padding: '8px 14px',
            borderRadius: 14,
            whiteSpace: 'pre-line',
            textAlign: 'center',
            maxWidth: screenW * 1.25,
          }}
        >
          {spec.label}
        </div>
      )}
    </div>
  );
}
