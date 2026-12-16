/**
 * 火柴人本體：圓頭、線條四肢、簡單表情；上衣（軀幹＋上臂）用指定顏色。
 * 只負責畫，姿勢由 `kinematics.ts` 算好的骨架決定。`layer` 可以只畫遠側或近側，
 * 讓腳踏車夾在兩層中間（遠側的腳在車架後面）。
 */
import type { ReactNode } from 'react';
import { INK } from '../theme.js';
import { BODY, type Pt, type Skeleton } from './kinematics.js';

export type Expression = 'smile' | 'open' | 'focus' | 'calm';

export interface StickFigureProps {
  skeleton: Skeleton;
  /** 上衣顏色（車手用車手色） */
  shirt: string;
  /** 褲子顏色 */
  pants?: string;
  expression?: Expression;
  /** 戴安全帽（車手） */
  helmet?: boolean;
  layer?: 'far' | 'near' | 'all';
  /** 頭髮（不戴安全帽時） */
  hair?: 'short' | 'bun' | 'none';
}

const LIMB = 7;
const TORSO = 13;

function line(a: Pt, b: Pt, color: string, width: number, key: string, opacity = 1): ReactNode {
  return (
    <line
      key={key}
      x1={a.x}
      y1={a.y}
      x2={b.x}
      y2={b.y}
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      opacity={opacity}
    />
  );
}

function shoe(foot: Pt, color: string, key: string, opacity = 1): ReactNode {
  return (
    <line
      key={key}
      x1={foot.x - 3}
      y1={foot.y}
      x2={foot.x + 9}
      y2={foot.y}
      stroke={color}
      strokeWidth={LIMB + 1}
      strokeLinecap="round"
      opacity={opacity}
    />
  );
}

function Face({ head, expression }: { head: Pt; expression: Expression }) {
  const ex = head.x + 4;
  const ey = head.y - 3;
  const eyes =
    expression === 'focus' ? (
      <>
        <line x1={ex - 2} y1={ey} x2={ex + 2} y2={ey} stroke={INK} strokeWidth={2.4} strokeLinecap="round" />
        <line x1={ex + 6} y1={ey} x2={ex + 10} y2={ey} stroke={INK} strokeWidth={2.4} strokeLinecap="round" />
      </>
    ) : (
      <>
        <circle cx={ex} cy={ey} r={1.9} fill={INK} />
        <circle cx={ex + 8} cy={ey} r={1.9} fill={INK} />
      </>
    );
  const mx = head.x + 7;
  const my = head.y + 5;
  let mouth: ReactNode;
  if (expression === 'open') {
    mouth = <ellipse cx={mx} cy={my + 1} rx={3.6} ry={3.2} fill="#be123c" stroke={INK} strokeWidth={1.6} />;
  } else if (expression === 'smile') {
    mouth = <path d={`M ${mx - 5} ${my - 1} Q ${mx} ${my + 5} ${mx + 4} ${my - 2}`} fill="none" stroke={INK} strokeWidth={2.2} strokeLinecap="round" />;
  } else if (expression === 'focus') {
    mouth = <line x1={mx - 3} y1={my + 1} x2={mx + 3} y2={my + 1} stroke={INK} strokeWidth={2.2} strokeLinecap="round" />;
  } else {
    mouth = <path d={`M ${mx - 4} ${my} Q ${mx} ${my + 3} ${mx + 3} ${my}`} fill="none" stroke={INK} strokeWidth={2} strokeLinecap="round" />;
  }
  return (
    <>
      {eyes}
      {mouth}
      {/* 臉頰 */}
      <circle cx={head.x + 12} cy={head.y + 3} r={2.6} fill="#fda4af" opacity={0.7} />
    </>
  );
}

export function StickFigure({
  skeleton: s,
  shirt,
  pants = INK,
  expression = 'smile',
  helmet = false,
  layer = 'all',
  hair = 'short',
}: StickFigureProps) {
  const far: ReactNode[] = [
    line(s.hip, s.kneeFar, pants, LIMB, 'tf', 0.75),
    line(s.kneeFar, s.footFar, INK, LIMB, 'sf', 0.75),
    shoe(s.footFar, INK, 'shf', 0.75),
    line(s.shoulder, s.elbowFar, shirt, LIMB + 1, 'uaf', 0.75),
    line(s.elbowFar, s.handFar, INK, LIMB - 1, 'faf', 0.75),
    <circle key="hf" cx={s.handFar.x} cy={s.handFar.y} r={4} fill={INK} opacity={0.75} />,
  ];

  const r = BODY.headR;
  const near: ReactNode[] = [
    line(s.hip, s.kneeNear, pants, LIMB, 'tn'),
    line(s.kneeNear, s.footNear, INK, LIMB, 'sn'),
    shoe(s.footNear, INK, 'shn'),
    // 軀幹（上衣）
    line(s.hip, s.shoulder, shirt, TORSO, 'torso'),
    // 脖子
    line(s.shoulder, s.head, INK, 5, 'neck'),
    <g key="head">
      <circle cx={s.head.x} cy={s.head.y} r={r} fill="#fff7ed" stroke={INK} strokeWidth={3.5} />
      {!helmet && hair === 'short' && (
        <path
          d={`M ${s.head.x - r} ${s.head.y - 1} A ${r} ${r} 0 0 1 ${s.head.x + r * 0.7} ${s.head.y - r * 0.75} L ${s.head.x - 2} ${s.head.y - 6} Z`}
          fill={INK}
        />
      )}
      {!helmet && hair === 'bun' && (
        <>
          <circle cx={s.head.x - r * 0.9} cy={s.head.y - r * 0.55} r={6} fill={INK} />
          <path
            d={`M ${s.head.x - r} ${s.head.y} A ${r} ${r} 0 0 1 ${s.head.x + r * 0.8} ${s.head.y - r * 0.6} L ${s.head.x} ${s.head.y - 5} Z`}
            fill={INK}
          />
        </>
      )}
      {helmet && (
        <>
          <path
            d={`M ${s.head.x - r - 2} ${s.head.y - 6} Q ${s.head.x - r + 2} ${s.head.y - r - 9} ${s.head.x + 2} ${s.head.y - r - 6} Q ${s.head.x + r + 4} ${s.head.y - r - 2} ${s.head.x + r + 3} ${s.head.y - 7} Z`}
            fill={shirt}
            stroke={INK}
            strokeWidth={3}
            strokeLinejoin="round"
          />
          <line x1={s.head.x - 6} y1={s.head.y - r - 3} x2={s.head.x + 4} y2={s.head.y - r - 4} stroke="#fff" strokeWidth={2} opacity={0.7} />
        </>
      )}
      <Face head={s.head} expression={expression} />
    </g>,
    line(s.shoulder, s.elbowNear, shirt, LIMB + 1, 'uan'),
    line(s.elbowNear, s.handNear, INK, LIMB - 1, 'fan'),
    <circle key="hn" cx={s.handNear.x} cy={s.handNear.y} r={4.5} fill={INK} />,
  ];

  return (
    <g>
      {layer !== 'near' && far}
      {layer !== 'far' && near}
    </g>
  );
}
