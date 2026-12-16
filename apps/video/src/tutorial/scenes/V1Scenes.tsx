/**
 * V1 專屬的動畫鏡頭：
 * - S01：左邊火柴人車友騎山路；右邊在家（沙發）與上班（辦公桌）的親友傳訊息「你們騎到哪裡了？」
 * - StickRidingPhone：車友騎車、車把手機亮起（S05b 片段佔位）
 * 2026-12-04 起這些都只當外部火柴人片段（clips/*.mp4）還沒到位時的佔位。
 */
import type { ReactNode } from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { DeskScene, RidingScene, SofaPhoneScene } from '../stickman/Scenes.js';
import { ACCENT, FONT_FAMILY, INK, RIDER_JERSEYS } from '../theme.js';
import type { TimedShot } from '../timing.js';

export interface SceneProps {
  shot: TimedShot;
  available: ReadonlySet<string>;
}

function lineAt(shot: TimedShot, i: number): number {
  return shot.lines[Math.min(i, shot.lines.length - 1)]?.startFrame ?? 0;
}

function usePop(at: number): number {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (frame < at) return 0;
  return spring({ frame: frame - at, fps, config: { damping: 11, stiffness: 170, mass: 0.7 } });
}

function Chip({ children, color }: { children: ReactNode; color: string }) {
  return (
    <div
      style={{
        position: 'absolute',
        left: 22,
        top: 20,
        background: color,
        color: '#fff',
        fontFamily: FONT_FAMILY,
        fontSize: 34,
        fontWeight: 900,
        padding: '6px 20px',
        borderRadius: 14,
        boxShadow: '0 4px 14px rgba(0,0,0,0.25)',
      }}
    >
      {children}
    </div>
  );
}

/** 手機訊息泡泡（藍底白字，像通訊軟體） */
function MessageBubble({ text, at, style }: { text: string; at: number; style: React.CSSProperties }) {
  const pop = usePop(at);
  if (pop <= 0.001) return null;
  return (
    <div
      style={{
        position: 'absolute',
        transform: `scale(${pop})`,
        transformOrigin: 'bottom left',
        background: '#2563eb',
        color: '#fff',
        fontFamily: FONT_FAMILY,
        fontSize: 40,
        fontWeight: 800,
        padding: '12px 26px',
        borderRadius: '28px 28px 28px 6px',
        boxShadow: '0 10px 26px rgba(0,0,0,0.3)',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {text}
    </div>
  );
}

export function V1S01Split({ shot }: SceneProps) {
  const frame = useCurrentFrame();
  const slideL = interpolate(frame, [0, 16], [-960, 0], { extrapolateRight: 'clamp' });
  const slideR = interpolate(frame, [4, 20], [960, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const askAt = lineAt(shot, 2);
  const buzz = frame >= askAt + 14 ? Math.sin((frame - askAt) * 1.6) * 4 * Math.max(0, 1 - (frame - askAt - 14) / 40) : 0;
  const ding = usePop(askAt + 14);
  return (
    <AbsoluteFill style={{ background: '#fff' }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: 954, height: 1080, overflow: 'hidden', transform: `translateX(${slideL}px)` }}>
        <RidingScene shirt={RIDER_JERSEYS.a} scale={1.45} x={0.5} />
        <Chip color={ACCENT.red}>🚴 車友：專心騎車</Chip>
        <MessageBubble
          text={`📳 叮咚！`}
          at={askAt + 14}
          style={{ left: 520, top: 300, background: '#f8fafc', color: INK, border: `4px solid ${INK}`, transform: `translateX(${buzz}px) scale(${ding})` }}
        />
      </div>
      <div style={{ position: 'absolute', left: 966, top: 0, width: 954, height: 534, overflow: 'hidden', transform: `translateX(${slideR}px)` }}>
        <SofaPhoneScene shirt="#f59e0b" />
        <Chip color={ACCENT.amber}>🏠 在家</Chip>
        <MessageBubble text="你們騎到哪裡了？" at={askAt} style={{ left: 470, top: 70 }} />
      </div>
      <div style={{ position: 'absolute', left: 966, top: 546, width: 954, height: 534, overflow: 'hidden', transform: `translateX(${slideR}px)` }}>
        <DeskScene shirt="#6366f1" />
        <Chip color={ACCENT.purple}>🏢 上班</Chip>
        <MessageBubble text="騎到哪了？" at={askAt + 8} style={{ left: 360, top: 70 }} />
      </div>
    </AbsoluteFill>
  );
}

/** 片段佔位：火柴人車友騎車中，車把上的手機亮起、頭上冒「加油！」 */
export function StickRidingPhone(_: SceneProps) {
  const frame = useCurrentFrame();
  const glow = frame > 20 ? 0.5 + 0.5 * Math.sin(frame / 3) : 0;
  return <RidingScene shirt={RIDER_JERSEYS.a} device="phone" deviceGlow={glow} scale={2.1} x={0.55} bubble={{ text: '💬 加油！', at: 18 }} />;
}
