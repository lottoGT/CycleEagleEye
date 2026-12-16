/** 教學影片共用的配色與字型（國小生看得清楚：大字、高對比） */
import { RIDER_COLORS } from '@cgel/shared';

export const FONT_FAMILY =
  '"PingFang TC", "Noto Sans TC", "Heiti TC", "Microsoft JhengHei", system-ui, sans-serif';

export const INK = '#1e293b';
export const PAPER = '#f8fafc';

export const ACCENT = {
  red: '#ef4444',
  blue: '#0ea5e9',
  green: '#22c55e',
  amber: '#f59e0b',
  purple: '#8b5cf6',
} as const;

/** 火柴人車手衣服用車手色盤（與觀戰室一致） */
export const RIDER_JERSEYS = {
  a: RIDER_COLORS[3] as string,
  b: RIDER_COLORS[0] as string,
  c: RIDER_COLORS[2] as string,
  d: RIDER_COLORS[4] as string,
};

export const ROLE_COLORS = {
  host: ACCENT.purple,
  rider: ACCENT.blue,
  spectator: ACCENT.green,
} as const;
