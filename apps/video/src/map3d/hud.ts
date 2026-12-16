/**
 * 3D 地圖版 HUD 的版面計算（純函式）：
 * 1. 上方數據列（2 列 × 3 格）放大後每格放得下（估算文字寬度，放不下才縮小倍率，不拿掉欄位）；
 * 2. 下方海拔剖面的刻度（最高、最低）與目前位置游標旁的海拔標籤位置。
 */
import { estimateEm, HUD_SIDE_PX, STATS_SCALE, type Rect } from '../shared/hudLayout.js';

export { estimateEm };

// ───────────────────────── 數據列 ─────────────────────────

/** 基準字級（px）；乘上 STATS_SCALE（1.35）得到預設字級（標籤與單位最小仍 ≥ 42 px = 720 寬下的 28 px） */
export const STATS_LABEL_BASE_PX = 31;
export const STATS_VALUE_BASE_PX = 68;
export const STATS_UNIT_BASE_PX = 31;
/** 標籤與單位的最小字級（1080 寬計，對應 720 寬的 28 px） */
export const STATS_MIN_LABEL_PX = 42;
/** 面板左右內距（px） */
export const STATS_PANEL_PAD_PX = 20;
/** 倍率最低不低於這個值（放不下時才降） */
export const STATS_MIN_SCALE = 1.1;
/** 數據列最多幾欄（超過 3 格排成兩列） */
export const STATS_MAX_COLS = 3;

export interface StatsCellText {
  label: string;
  value: string;
  unit: string;
}

// estimateEm 已移至 ../shared/hudLayout.js 並由本檔 re-export

/**
 * 一格在 scale 倍率下的寬度估計（px）。排法：標籤與單位在上一行（「時速 km/h」，單位用較淡的顏色），數字獨佔下一行，
 * 所以一格的寬度 = 「標籤＋單位」與「數字」兩行取較寬者。
 */
export function estimateStatsCellWidth(cell: StatsCellText, scale: number): number {
  const labelPx = Math.max(STATS_MIN_LABEL_PX, Math.round(STATS_LABEL_BASE_PX * scale));
  const unitPx = Math.max(STATS_MIN_LABEL_PX, Math.round(STATS_UNIT_BASE_PX * scale));
  const label =
    estimateEm(cell.label) * labelPx + Math.max(0, [...cell.label].length - 1) * 2 + (cell.unit ? 6 + estimateEm(cell.unit) * unitPx : 0);
  const value = estimateEm(cell.value) * STATS_VALUE_BASE_PX * scale;
  return Math.max(label, value);
}

/**
 * 數據列的倍率：預設 STATS_SCALE（1.35），每欄（2 列 × 3 格）最寬的那一格放不下時每次降 0.05，最低 STATS_MIN_SCALE。
 * 回傳的 fits 為 false 表示連最低倍率都放不下（呼叫端仍會用最低倍率，不拿掉欄位）。
 */
export function pickStatsScale(
  cells: readonly StatsCellText[],
  width: number,
  colGapPx = 16,
): { scale: number; fits: boolean; usedPx: number; availPx: number } {
  const cols = Math.max(1, Math.min(STATS_MAX_COLS, cells.length));
  const innerPx = width - 2 * HUD_SIDE_PX - 2 * STATS_PANEL_PAD_PX;
  const availPx = (innerPx - (cols - 1) * colGapPx) / cols;
  const need = (s: number) => Math.max(0, ...cells.map((c) => estimateStatsCellWidth(c, s)));
  let scale = STATS_SCALE;
  while (scale > STATS_MIN_SCALE + 1e-9 && need(scale) > availPx) scale = Math.round((scale - 0.05) * 100) / 100;
  return { scale, fits: need(scale) <= availPx, usedPx: need(scale), availPx };
}

// ───────────────────────── 海拔剖面 ─────────────────────────

export interface ElevationTick {
  kind: 'max' | 'min';
  /** 海拔（公尺，實際值） */
  value: number;
  label: string;
}

export interface ElevationAxis {
  /** 繪圖範圍（公尺）：lo = 最低，hi = max(最高, lo + 10)，平緩的路線也有高度可畫 */
  lo: number;
  hi: number;
  /** 最高與最低刻度；兩者標籤相同（路線幾乎平的）只留一個 */
  ticks: ElevationTick[];
}

/** 沒有海拔（min 或 max 為 null）回 null：不顯示刻度，不填假值 */
export function elevationAxis(minEle: number | null, maxEle: number | null): ElevationAxis | null {
  if (minEle === null || maxEle === null || !Number.isFinite(minEle) || !Number.isFinite(maxEle)) return null;
  const lo = Math.min(minEle, maxEle);
  const hi = Math.max(maxEle, lo + 10);
  const maxTick: ElevationTick = { kind: 'max', value: Math.max(minEle, maxEle), label: `${Math.round(Math.max(minEle, maxEle))} m` };
  const minTick: ElevationTick = { kind: 'min', value: lo, label: `${Math.round(lo)} m` };
  return { lo, hi, ticks: maxTick.label === minTick.label ? [maxTick] : [maxTick, minTick] };
}

/** 海拔 → 繪圖 y（top 對應 hi，bottom 對應 lo） */
export function elevationY(valueM: number, axis: Pick<ElevationAxis, 'lo' | 'hi'>, top: number, bottom: number): number {
  const t = (valueM - axis.lo) / (axis.hi - axis.lo);
  return bottom - Math.max(0, Math.min(1, t)) * (bottom - top);
}

/** 游標旁的海拔文字：「203 m」；沒有海拔回 null（來源與數據列的海拔一致，四捨五入到整數公尺） */
export function elevationCursorLabel(eleM: number | null | undefined, hasElevation: boolean): string | null {
  if (!hasElevation || eleM === null || eleM === undefined || !Number.isFinite(eleM)) return null;
  return `${Math.round(eleM)} m`;
}

/** 海拔剖面 SVG 幾何（1080×1920 座標系）：上方 0..64 保留給游標標籤帶，曲線與刻度在下方，兩者互不重疊 */
export const PROFILE_SVG_W = 1080 - 2 * HUD_SIDE_PX - 36;
export const PROFILE_SVG_H = 214;
export const PLOT_X0 = 152;
export const PLOT_X1 = PROFILE_SVG_W - 8;
export const PLOT_TOP = 102;
export const PLOT_BOTTOM = 194;
export const PROFILE_TICK_FONT_PX = 42;
export const CURSOR_LABEL_FONT = 44;
export const CURSOR_LABEL_HEIGHT = 62;
export const CURSOR_LABEL_BAND_Y0 = 2;

export interface CursorLabelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 細線從標籤底部連出的 x 座標（夾在膠囊圓角內側） */
  stemX: number;
  side: 'above';
}

/**
 * 游標標籤的位置（Option A）：固定在坡度圖上方的標籤帶內，水平位置跟著游標並夾在繪圖區 [x0, x1] 內，
 * 絕不蓋住坡度曲線、填色區或左側刻度字；由細線從 stemX 連到游標點。
 */
export function cursorLabelBox(opts: {
  cursorX: number;
  labelW: number;
  labelH?: number;
  bandY0?: number;
  plot?: { x0: number; x1: number };
}): CursorLabelBox {
  const labelH = opts.labelH ?? CURSOR_LABEL_HEIGHT;
  const bandY0 = opts.bandY0 ?? CURSOR_LABEL_BAND_Y0;
  const plot = opts.plot ?? { x0: PLOT_X0, x1: PLOT_X1 };
  const x0 = Math.max(plot.x0, Math.min(plot.x1 - opts.labelW, opts.cursorX - opts.labelW / 2));
  const x1 = x0 + opts.labelW;
  const inset = Math.min(opts.labelW / 2, labelH * 0.36);
  const stemX = Math.max(x0 + inset, Math.min(x1 - inset, opts.cursorX));
  return { x0, x1, y0: bandY0, y1: bandY0 + labelH, stemX, side: 'above' };
}

/** 坡度曲線與下方填色區的外框（SVG 座標） */
export function elevationCurveBounds(): Rect {
  return { x0: PLOT_X0, y0: PLOT_TOP, x1: PLOT_X1, y1: PROFILE_SVG_H - 6 };
}

/** 左側刻度文字的近似外框（SVG 座標，用於驗證游標標籤不重疊） */
export function elevationTickBoxes(axis: Pick<ElevationAxis, 'lo' | 'hi' | 'ticks'>): Array<{ kind: 'max' | 'min'; label: string; box: Rect }> {
  return axis.ticks.map((t) => {
    const y = elevationY(t.value, axis, PLOT_TOP, PLOT_BOTTOM);
    const baselineY = y + 13;
    const w = estimateEm(t.label) * PROFILE_TICK_FONT_PX;
    const x1 = PLOT_X0 - 16;
    return {
      kind: t.kind,
      label: t.label,
      box: {
        x0: x1 - w,
        x1,
        y0: baselineY - PROFILE_TICK_FONT_PX * 0.9,
        y1: baselineY + PROFILE_TICK_FONT_PX * 0.15,
      },
    };
  });
}
