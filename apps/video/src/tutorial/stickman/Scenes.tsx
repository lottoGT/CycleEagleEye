/**
 * 火柴人動作場景（參數化：顏色、位置、大小、速度）。每個場景是一張自帶 viewBox 的 SVG，
 * 放進任何大小的容器都會等比縮放（slice 填滿）。時間由 Remotion 的目前幀驅動，可用 `frameOffset` 錯開。
 *
 * - `RidingScene`：騎公路車，踏板與腳一起繞圈、輪子轉、山樹路往後捲
 * - `SofaPhoneScene`：坐沙發滑手機（可冒聊天泡泡）
 * - `DeskScene`：辦公桌前看電腦（螢幕可放圖或影片）
 * - `MacHostScene`：主辦人坐在 Mac 前開團畫路線
 * - `CheerScene`：揮手加油、頭上冒聊天泡泡
 */
import type { ReactNode } from 'react';
import { spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { INK } from '../theme.js';
import { Bicycle, type HandlebarDevice } from './Bicycle.js';
import { LivingRoom, Office, ScrollingLandscape } from './Backdrops.js';
import { ChatBubble } from './ChatBubble.js';
import { BIKE, cheeringSkeleton, ridingSkeleton, seatedSkeleton } from './kinematics.js';
import { StickFigure, type StickFigureProps } from './StickFigure.js';

export const SCENE_W = 800;
export const SCENE_H = 600;

function useSceneTime(frameOffset = 0) {
  const frame = useCurrentFrame() - frameOffset;
  const { fps } = useVideoConfig();
  return { frame, fps, t: frame / fps };
}

function SceneSvg({ children, label }: { children: ReactNode; label: string }) {
  return (
    <svg
      viewBox={`0 0 ${SCENE_W} ${SCENE_H}`}
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label={label}
      style={{ display: 'block' }}
    >
      {children}
    </svg>
  );
}

/** 泡泡彈出量：在第 `at` 幀出現 */
export function usePop(at: number | undefined, frameOffset = 0): number {
  const frame = useCurrentFrame() - frameOffset;
  const { fps } = useVideoConfig();
  if (at === undefined || frame < at) return 0;
  return spring({ frame: frame - at, fps, config: { damping: 11, stiffness: 160, mass: 0.6 } });
}

export interface BubbleSpec {
  text: string;
  /** 第幾幀出現（相對於場景開始） */
  at: number;
}

// ───────────────────────────── 騎車 ─────────────────────────────

export interface RiderProps {
  shirt: string;
  /** 踏頻（每分鐘轉數） */
  rpm?: number;
  /** 腳踏車在 SVG 的位置（五通）與縮放 */
  x: number;
  y: number;
  scale: number;
  device?: HandlebarDevice;
  deviceGlow?: number;
  /** 已經過的距離（決定輪子轉角）；不給就用時間 × 速度 */
  distance: number;
  t: number;
  expression?: StickFigureProps['expression'];
  frameColor?: string;
}

/** 一位火柴人騎在公路車上（不含背景），可以在同一張 SVG 放好幾位 */
export function Rider({ shirt, rpm = 85, x, y, scale, device = null, deviceGlow = 0, distance, t, expression = 'smile', frameColor }: RiderProps) {
  const theta = t * (rpm / 60) * Math.PI * 2;
  const skeleton = ridingSkeleton(theta);
  const wheelAngle = distance / (BIKE.wheelR * scale);
  return (
    <g transform={`translate(${x}, ${y}) scale(${scale})`}>
      <StickFigure skeleton={skeleton} shirt={shirt} helmet layer="far" expression={expression} />
      <Bicycle theta={theta} wheelAngle={wheelAngle} frameColor={frameColor ?? '#f8fafc'} layer="far" />
      <Bicycle theta={theta} wheelAngle={wheelAngle} frameColor={frameColor ?? '#f8fafc'} layer="near" device={device} deviceGlow={deviceGlow} />
      <StickFigure skeleton={skeleton} shirt={shirt} helmet layer="near" expression={expression} />
    </g>
  );
}

export interface RidingSceneProps {
  shirt: string;
  rpm?: number;
  /** 背景捲動速度（SVG 單位／秒） */
  speed?: number;
  /** 車手位置（0–1，畫面比例）與大小 */
  x?: number;
  scale?: number;
  device?: HandlebarDevice;
  deviceGlow?: number;
  frameOffset?: number;
  /** 後面跟騎的隊友（衣服顏色），會排在後方 */
  teammates?: string[];
  bubble?: BubbleSpec;
}

export function RidingScene({
  shirt,
  rpm = 85,
  speed = 260,
  x = 0.62,
  scale = 1.9,
  device = null,
  deviceGlow = 0,
  frameOffset = 0,
  teammates = [],
  bubble,
}: RidingSceneProps) {
  const { t } = useSceneTime(frameOffset);
  const pop = usePop(bubble?.at, frameOffset);
  const roadY = SCENE_H * 0.72;
  const distance = t * speed;
  // 輪子著地：輪軸在五通上方 8 單位，輪徑 34 → 輪底在五通下方 26 單位；輪底落在路面上緣往下 12
  const groundBB = roadY + 12 - (BIKE.wheelR - 8) * scale;
  const riderX = SCENE_W * x;
  return (
    <SceneSvg label="火柴人騎公路車">
      <ScrollingLandscape width={SCENE_W} height={SCENE_H} distance={distance} roadY={roadY} />
      {teammates.map((c, i) => (
        <Rider
          key={i}
          shirt={c}
          rpm={rpm * (0.94 + 0.04 * i)}
          x={riderX - (i + 1) * 300 * (scale / 1.9)}
          y={groundBB - 6 * (i + 1)}
          scale={scale * (0.82 - i * 0.06)}
          distance={distance}
          t={t + 0.13 * (i + 1)}
        />
      ))}
      <Rider shirt={shirt} rpm={rpm} x={riderX} y={groundBB} scale={scale} device={device} deviceGlow={deviceGlow} distance={distance} t={t} />
      {bubble && (
        <ChatBubble tailX={riderX + 30 * scale} tailY={groundBB - 150 * scale} text={bubble.text} pop={pop} />
      )}
    </SceneSvg>
  );
}

// ───────────────────────────── 沙發滑手機 ─────────────────────────────

export interface SofaPhoneSceneProps {
  shirt: string;
  pants?: string;
  hair?: StickFigureProps['hair'];
  /** 人物位置（0–1）與大小 */
  x?: number;
  scale?: number;
  bubble?: BubbleSpec;
  frameOffset?: number;
}

export function SofaPhoneScene({ shirt, pants = '#475569', hair = 'bun', x = 0.42, scale = 2.4, bubble, frameOffset = 0 }: SofaPhoneSceneProps) {
  const { t } = useSceneTime(frameOffset);
  const pop = usePop(bubble?.at, frameOffset);
  const floorY = SCENE_H * 0.8;
  const hipX = SCENE_W * x;
  const hipY = floorY - 60 * scale;
  // 大拇指點螢幕：近側手每 0.6 秒點一下
  const tap = Math.max(0, Math.sin(t * Math.PI * 2 / 0.6)) * 2.2;
  const phone = { x: 40, y: -32 };
  const skeleton = seatedSkeleton({
    seat: { x: 0, y: 0 },
    floorY: 60,
    lean: 0.12,
    handNearTarget: { x: phone.x + 2, y: phone.y + 4 - tap },
    handFarTarget: { x: phone.x - 2, y: phone.y + 8 },
    breath: t / 3.5,
    headTilt: 0.32,
  });
  const glow = 0.75 + 0.25 * Math.sin(t * 2);
  return (
    <SceneSvg label="火柴人坐沙發看手機">
      <LivingRoom width={SCENE_W} height={SCENE_H} floorY={floorY} />
      <g transform={`translate(${hipX}, ${hipY}) scale(${scale})`}>
        {/* 沙發（側面）：椅背在後、坐墊前緣在膝蓋下方 */}
        <rect x={-50} y={-50} width={26} height={96} rx={12} fill="#ea580c" />
        <rect x={-50} y={4} width={78} height={34} rx={10} fill="#f97316" />
        <rect x={-44} y={38} width={8} height={22} fill="#9a3412" />
        <rect x={14} y={38} width={8} height={22} fill="#9a3412" />
        <StickFigure skeleton={skeleton} shirt={shirt} pants={pants} hair={hair} expression="calm" />
        {/* 手機 */}
        <g transform={`translate(${phone.x}, ${phone.y}) rotate(-20)`}>
          <rect x={-6} y={-11} width={12} height={20} rx={2.5} fill={INK} />
          <rect x={-4.5} y={-9} width={9} height={16} rx={1.5} fill="#38bdf8" opacity={glow} />
        </g>
      </g>
      {bubble && (
        <ChatBubble tailX={hipX + 40 * scale} tailY={hipY - 95 * scale} text={bubble.text} pop={pop} side="right" />
      )}
    </SceneSvg>
  );
}

// ───────────────────────────── 桌前看電腦（辦公室、主辦人 Mac） ─────────────────────────────

interface WorkstationProps {
  shirt: string;
  pants?: string;
  hair?: StickFigureProps['hair'];
  variant: 'office' | 'mac';
  /** 螢幕內容（圖、影片或任何元件），會縮放塞進螢幕 */
  screen?: ReactNode;
  bubble?: BubbleSpec;
  frameOffset?: number;
  /** 打字中（主辦人） */
  typing?: boolean;
}

function Workstation({ shirt, pants = '#334155', hair = 'short', variant, screen, bubble, frameOffset = 0, typing = false }: WorkstationProps) {
  const { t } = useSceneTime(frameOffset);
  const pop = usePop(bubble?.at, frameOffset);
  const floorY = SCENE_H * 0.86;
  const scale = 2.2;
  const hipX = SCENE_W * 0.24;
  const hipY = floorY - 62 * scale;
  const tapA = typing ? Math.max(0, Math.sin(t * Math.PI * 2 * 2.6)) * 2.5 : 0;
  const tapB = typing ? Math.max(0, Math.sin(t * Math.PI * 2 * 2.6 + Math.PI)) * 2.5 : 0;
  const keyboard = { x: 56, y: -16 };
  const skeleton = seatedSkeleton({
    seat: { x: 0, y: 0 },
    floorY: 62,
    lean: 0.26,
    handNearTarget: { x: keyboard.x + 3, y: keyboard.y - tapA },
    handFarTarget: { x: keyboard.x - 6, y: keyboard.y - tapB },
    breath: t / 3.8,
    headTilt: -0.05,
  });
  // 螢幕（卡通畫法：正面朝觀眾，才看得到內容）
  const scr = variant === 'mac' ? { x: 405, y: 150, w: 330, h: 196 } : { x: 420, y: 170, w: 300, h: 180 };
  const deskY = hipY - 14 * scale;
  return (
    <SceneSvg label={variant === 'mac' ? '火柴人主辦人坐在 Mac 前' : '火柴人在辦公桌前看電腦'}>
      {variant === 'office' ? (
        <Office width={SCENE_W} height={SCENE_H} floorY={floorY} />
      ) : (
        <LivingRoom width={SCENE_W} height={SCENE_H} floorY={floorY} />
      )}
      {/* 桌子 */}
      <rect x={SCENE_W * 0.34} y={deskY} width={SCENE_W * 0.62} height={14} rx={4} fill="#a16207" />
      <rect x={SCENE_W * 0.37} y={deskY + 14} width={12} height={floorY - deskY - 14} fill="#854d0e" />
      <rect x={SCENE_W * 0.9} y={deskY + 14} width={12} height={floorY - deskY - 14} fill="#854d0e" />
      {/* 螢幕與支架 */}
      {variant === 'mac' ? (
        <g>
          <rect x={scr.x - 12} y={scr.y - 12} width={scr.w + 24} height={scr.h + 48} rx={14} fill="#e2e8f0" stroke="#94a3b8" strokeWidth={3} />
          <rect x={scr.x - 12} y={scr.y + scr.h + 4} width={scr.w + 24} height={32} rx={0} fill="#cbd5e1" />
          <path d={`M ${scr.x + scr.w / 2 - 30} ${scr.y + scr.h + 36} L ${scr.x + scr.w / 2 + 30} ${scr.y + scr.h + 36} L ${scr.x + scr.w / 2 + 44} ${deskY} L ${scr.x + scr.w / 2 - 44} ${deskY} Z`} fill="#cbd5e1" stroke="#94a3b8" strokeWidth={2} />
        </g>
      ) : (
        <g>
          <rect x={scr.x - 10} y={scr.y - 10} width={scr.w + 20} height={scr.h + 20} rx={8} fill={INK} />
          <rect x={scr.x + scr.w / 2 - 8} y={scr.y + scr.h + 10} width={16} height={deskY - scr.y - scr.h - 10} fill="#475569" />
          <rect x={scr.x + scr.w / 2 - 50} y={deskY - 6} width={100} height={6} rx={3} fill="#475569" />
        </g>
      )}
      <foreignObject x={scr.x} y={scr.y} width={scr.w} height={scr.h}>
        <div style={{ width: '100%', height: '100%', overflow: 'hidden', background: '#0f172a', borderRadius: 4 }}>
          {screen ?? <DefaultScreen variant={variant} t={t} />}
        </div>
      </foreignObject>
      {/* 椅子 */}
      <g transform={`translate(${hipX}, ${hipY}) scale(${scale})`}>
        <rect x={-30} y={-58} width={9} height={64} rx={4} fill="#334155" />
        <rect x={-30} y={2} width={52} height={9} rx={4} fill="#334155" />
        <line x1={-4} y1={11} x2={-4} y2={50} stroke="#334155" strokeWidth={6} />
        <line x1={-24} y1={56} x2={18} y2={56} stroke="#334155" strokeWidth={6} strokeLinecap="round" />
        {/* 鍵盤 */}
        <rect x={keyboard.x - 16} y={keyboard.y + 2} width={36} height={5} rx={2} fill="#cbd5e1" stroke="#64748b" strokeWidth={1.2} />
        <StickFigure skeleton={skeleton} shirt={shirt} pants={pants} hair={hair} expression={typing ? 'focus' : 'smile'} />
      </g>
      {bubble && <ChatBubble tailX={hipX + 30} tailY={hipY - 100 * scale} text={bubble.text} pop={pop} />}
    </SceneSvg>
  );
}

/** 螢幕沒指定內容時：辦公室是試算表、主辦人是正在畫的路線 */
function DefaultScreen({ variant, t }: { variant: 'office' | 'mac'; t: number }) {
  if (variant === 'office') {
    return (
      <svg viewBox="0 0 300 180" width="100%" height="100%">
        <rect width={300} height={180} fill="#f8fafc" />
        {Array.from({ length: 8 }, (_, r) => (
          <rect key={r} x={12} y={14 + r * 20} width={276} height={12} fill={r === 0 ? '#93c5fd' : '#e2e8f0'} />
        ))}
      </svg>
    );
  }
  // 路線一段一段畫出來（4 秒畫完後停住）
  const progress = Math.min(1, t / 4);
  const route = 'M 30 150 C 70 120 80 70 130 80 S 190 140 220 90 S 260 30 300 40';
  return (
    <svg viewBox="0 0 330 196" width="100%" height="100%">
      <rect width={330} height={196} fill="#dcfce7" />
      <path d="M 0 120 Q 120 90 330 140" stroke="#bfdbfe" strokeWidth={14} fill="none" />
      {[40, 120, 200, 280].map((x) => (
        <path key={x} d={`M ${x} 30 l 14 26 l -28 0 z`} fill="#a3a3a3" opacity={0.5} />
      ))}
      <path d={route} stroke="#ef4444" strokeWidth={6} fill="none" strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - progress} />
      <circle cx={30} cy={150} r={8} fill="#22c55e" stroke="#fff" strokeWidth={3} />
      {progress >= 1 && <circle cx={300} cy={40} r={8} fill="#ef4444" stroke="#fff" strokeWidth={3} />}
      <rect x={8} y={8} width={86} height={22} rx={6} fill="#fff" />
      <text x={51} y={24} fontSize={13} textAnchor="middle" fontWeight={700} fill={INK}>
        開團・畫路線
      </text>
    </svg>
  );
}

export function DeskScene(props: Omit<WorkstationProps, 'variant' | 'typing'>) {
  return <Workstation {...props} variant="office" />;
}

export function MacHostScene(props: Omit<WorkstationProps, 'variant'>) {
  return <Workstation typing {...props} variant="mac" />;
}

// ───────────────────────────── 揮手加油 ─────────────────────────────

export interface CheerSceneProps {
  shirt: string;
  pants?: string;
  hair?: StickFigureProps['hair'];
  x?: number;
  scale?: number;
  /** 每秒揮手次數 */
  waveHz?: number;
  bothHands?: boolean;
  bubble?: BubbleSpec;
  frameOffset?: number;
  background?: 'room' | 'plain';
}

export function CheerScene({
  shirt,
  pants = '#334155',
  hair = 'short',
  x = 0.4,
  scale = 2.3,
  waveHz = 1.6,
  bothHands = false,
  bubble,
  frameOffset = 0,
  background = 'room',
}: CheerSceneProps) {
  const { t } = useSceneTime(frameOffset);
  const pop = usePop(bubble?.at, frameOffset);
  const floorY = SCENE_H * 0.88;
  const skeleton = cheeringSkeleton({ feetY: 0, x: 0, wave: t * waveHz * Math.PI * 2, bothHands });
  const cx = SCENE_W * x;
  return (
    <SceneSvg label="火柴人揮手加油">
      {background === 'room' ? (
        <LivingRoom width={SCENE_W} height={SCENE_H} floorY={floorY} />
      ) : (
        <rect width={SCENE_W} height={SCENE_H} fill="#f1f5f9" />
      )}
      <ellipse cx={cx} cy={floorY + 4} rx={30 * scale} ry={5 * scale} fill="#000" opacity={0.12} />
      <g transform={`translate(${cx}, ${floorY}) scale(${scale})`}>
        <StickFigure skeleton={skeleton} shirt={shirt} pants={pants} hair={hair} expression="open" />
      </g>
      {bubble && <ChatBubble tailX={cx + 24 * scale} tailY={floorY - 196 * scale} text={bubble.text} pop={pop} />}
    </SceneSvg>
  );
}
