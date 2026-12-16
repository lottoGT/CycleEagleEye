/** 設定頁用的簡單線條圖示（currentColor，跟著文字顏色） */
import type { Tone } from './logic.js';

const base = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export const IconCheck = () => (
  <svg {...base}>
    <circle cx="12" cy="12" r="9" />
    <path d="m8 12 3 3 5-6" />
  </svg>
);

export const IconMinus = () => (
  <svg {...base}>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 12h8" />
  </svg>
);

export const IconCross = () => (
  <svg {...base}>
    <circle cx="12" cy="12" r="9" />
    <path d="m9 9 6 6M15 9l-6 6" />
  </svg>
);

export const IconAlert = () => (
  <svg {...base}>
    <path d="M12 3 2 20h20L12 3Z" />
    <path d="M12 10v4M12 17h.01" />
  </svg>
);

export const IconExternal = () => (
  <svg {...base} width={15} height={15}>
    <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </svg>
);

export const IconCopy = () => (
  <svg {...base} width={15} height={15}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V5a1 1 0 0 1 1-1h10" />
  </svg>
);

export const IconLock = () => (
  <svg {...base} width={28} height={28}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </svg>
);

export function ToneIcon({ tone }: { tone: Tone }) {
  if (tone === 'ok') return <IconCheck />;
  if (tone === 'bad') return <IconCross />;
  if (tone === 'warn') return <IconAlert />;
  return <IconMinus />;
}
