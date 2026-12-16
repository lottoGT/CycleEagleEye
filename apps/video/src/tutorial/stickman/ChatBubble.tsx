/** SVG 聊天泡泡：從 tail（尾巴尖端）往上長出來，`pop` 0→1 有彈出效果 */
import { INK } from '../theme.js';

/** 粗估文字寬度（中日韓字 1em、英數 0.58em） */
export function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += /[⺀-￿]/.test(ch) ? 1 : 0.58;
  return w * fontSize;
}

export function ChatBubble({
  tailX,
  tailY,
  text,
  pop,
  fontSize = 26,
  color = '#ffffff',
  border = INK,
  side = 'right',
}: {
  tailX: number;
  tailY: number;
  text: string;
  /** 0 = 還沒出現，1 = 完整大小（可以超過 1 做彈性） */
  pop: number;
  fontSize?: number;
  color?: string;
  border?: string;
  /** 泡泡在尾巴的哪一側 */
  side?: 'left' | 'right';
}) {
  if (pop <= 0.001) return null;
  const padX = fontSize * 0.7;
  const w = estimateTextWidth(text, fontSize) + padX * 2;
  const h = fontSize * 1.9;
  const left = side === 'right' ? tailX - 24 : tailX - w + 24;
  const top = tailY - 18 - h;
  const tail = `M ${tailX - 10} ${top + h - 2} L ${tailX} ${tailY} L ${tailX + 12} ${top + h - 2}`;
  return (
    <g transform={`translate(${tailX}, ${tailY}) scale(${pop}) translate(${-tailX}, ${-tailY})`} opacity={Math.min(1, pop * 1.5)}>
      <rect x={left} y={top} width={w} height={h} rx={h / 2.4} fill={color} stroke={border} strokeWidth={3.5} />
      <path d={tail} fill={color} stroke={border} strokeWidth={3.5} strokeLinejoin="round" />
      <rect x={tailX - 8} y={top + h - 6} width={18} height={6} fill={color} />
      <text
        x={left + w / 2}
        y={top + h / 2 + fontSize * 0.36}
        fontSize={fontSize}
        fontWeight={700}
        textAnchor="middle"
        fill={INK}
      >
        {text}
      </text>
    </g>
  );
}
