/**
 * 火柴人場景的背景：捲動的山、樹、路（騎車用）、客廳與辦公室。
 * 捲動用「位移 = 幀 × 速度，對圖塊寬度取餘數」，每一層速度不同做出視差；
 * 樹與山的變化用索引算出來的固定亂數，同一幀永遠畫一樣的東西。
 */
import type { ReactNode } from 'react';
import { INK } from '../theme.js';

/** 以整數索引產生 0–1 的固定亂數 */
export function seeded(i: number, salt = 0): number {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function tiles(offset: number, tileW: number, viewW: number, render: (x: number, index: number) => ReactNode): ReactNode[] {
  const shift = ((offset % tileW) + tileW) % tileW;
  const first = Math.floor(offset / tileW);
  const out: ReactNode[] = [];
  for (let k = -1; k <= Math.ceil(viewW / tileW) + 1; k++) {
    out.push(render(k * tileW - shift, first + k));
  }
  return out;
}

export interface LandscapeProps {
  width: number;
  height: number;
  /** 已經過的距離（騎車場景：幀 × 速度） */
  distance: number;
  /** 路面上緣 y */
  roadY: number;
}

/** 清晨騎車的背景：天空、遠山、近山丘、樹、路面與分隔線 */
export function ScrollingLandscape({ width, height, distance, roadY }: LandscapeProps) {
  return (
    <g>
      <defs>
        <linearGradient id="dawn-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7dd3fc" />
          <stop offset="0.7" stopColor="#e0f2fe" />
          <stop offset="1" stopColor="#fef3c7" />
        </linearGradient>
      </defs>
      <rect x={0} y={0} width={width} height={height} fill="url(#dawn-sky)" />
      <circle cx={width * 0.82} cy={roadY * 0.32} r={38} fill="#fde68a" opacity={0.9} />
      {/* 雲：很慢 */}
      {tiles(distance * 0.05, 420, width, (x, i) => (
        <g key={`cloud${i}`} transform={`translate(${x + seeded(i, 1) * 200}, ${roadY * (0.15 + seeded(i, 2) * 0.2)})`} opacity={0.9}>
          <ellipse cx={0} cy={0} rx={42} ry={14} fill="#fff" />
          <ellipse cx={22} cy={-8} rx={26} ry={13} fill="#fff" />
        </g>
      ))}
      {/* 遠山 */}
      {tiles(distance * 0.15, 360, width, (x, i) => {
        const h = 120 + seeded(i, 3) * 90;
        return (
          <path key={`mtn${i}`} d={`M ${x - 60} ${roadY - 30} L ${x + 150} ${roadY - 30 - h} L ${x + 420} ${roadY - 30} Z`} fill="#93c5fd" opacity={0.75} />
        );
      })}
      {/* 近山丘 */}
      {tiles(distance * 0.35, 300, width, (x, i) => {
        const h = 50 + seeded(i, 4) * 50;
        return (
          <path key={`hill${i}`} d={`M ${x - 80} ${roadY} Q ${x + 150} ${roadY - h * 2} ${x + 380} ${roadY} Z`} fill="#86efac" />
        );
      })}
      {/* 樹 */}
      {tiles(distance * 0.7, 170, width, (x, i) => {
        const tx = x + seeded(i, 5) * 80;
        const pine = seeded(i, 6) > 0.5;
        const s = 0.8 + seeded(i, 7) * 0.5;
        return (
          <g key={`tree${i}`} transform={`translate(${tx}, ${roadY - 2}) scale(${s})`}>
            <rect x={-3} y={-26} width={6} height={26} fill="#92400e" />
            {pine ? (
              <path d="M 0 -78 L 20 -22 L -20 -22 Z" fill="#15803d" />
            ) : (
              <circle cx={0} cy={-42} r={20} fill="#22c55e" stroke="#15803d" strokeWidth={3} />
            )}
          </g>
        );
      })}
      {/* 路面 */}
      <rect x={0} y={roadY} width={width} height={height - roadY} fill="#64748b" />
      <rect x={0} y={roadY} width={width} height={6} fill="#475569" />
      {tiles(distance, 120, width, (x, i) => (
        <rect key={`dash${i}`} x={x} y={roadY + (height - roadY) * 0.55} width={60} height={6} rx={3} fill="#f8fafc" />
      ))}
    </g>
  );
}

/** 客廳：牆、窗戶、落地燈、地板 */
export function LivingRoom({ width, height, floorY }: { width: number; height: number; floorY: number }) {
  return (
    <g>
      <rect x={0} y={0} width={width} height={floorY} fill="#fef3c7" />
      <rect x={0} y={floorY} width={width} height={height - floorY} fill="#d6a46c" />
      <line x1={0} y1={floorY} x2={width} y2={floorY} stroke="#b45309" strokeWidth={4} />
      <g transform={`translate(${width * 0.62}, ${floorY * 0.18})`}>
        <rect width={width * 0.26} height={floorY * 0.42} rx={6} fill="#bae6fd" stroke="#92400e" strokeWidth={6} />
        <line x1={width * 0.13} y1={0} x2={width * 0.13} y2={floorY * 0.42} stroke="#92400e" strokeWidth={4} />
        <circle cx={width * 0.2} cy={floorY * 0.12} r={14} fill="#fde68a" />
      </g>
      <g transform={`translate(${width * 0.08}, ${floorY})`}>
        <line x1={0} y1={0} x2={0} y2={-floorY * 0.62} stroke={INK} strokeWidth={4} />
        <path d={`M -26 ${-floorY * 0.62} L 26 ${-floorY * 0.62} L 16 ${-floorY * 0.8} L -16 ${-floorY * 0.8} Z`} fill="#fcd34d" stroke="#b45309" strokeWidth={3} />
      </g>
    </g>
  );
}

/** 辦公室：牆、窗外大樓、地板 */
export function Office({ width, height, floorY }: { width: number; height: number; floorY: number }) {
  return (
    <g>
      <rect x={0} y={0} width={width} height={floorY} fill="#e2e8f0" />
      <rect x={0} y={floorY} width={width} height={height - floorY} fill="#94a3b8" />
      <g transform={`translate(${width * 0.06}, ${floorY * 0.14})`}>
        <rect width={width * 0.3} height={floorY * 0.42} fill="#bfdbfe" stroke="#475569" strokeWidth={5} />
        {[0, 1, 2, 3].map((i) => (
          <rect
            key={i}
            x={10 + i * width * 0.07}
            y={floorY * (0.42 - 0.12 - seeded(i, 9) * 0.18)}
            width={width * 0.05}
            height={floorY * (0.12 + seeded(i, 9) * 0.18) - 3}
            fill="#64748b"
            opacity={0.55}
          />
        ))}
      </g>
    </g>
  );
}
