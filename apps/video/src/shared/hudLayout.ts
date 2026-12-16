/**
 * 3D 地圖版 HUD 的版面幾何（1080×1920 直式，純常數與函式，沒有 React、沒有 three）。
 * 疊層（Map3dOverlays）、世界地名避讓（labels.ts）與鏡頭安全框（droneCamera.ts）共用同一份，
 * 疊層改尺寸時鏡頭與地名自動跟著走，不會各寫一份座標。
 *
 * 版面（由上往下）：
 *   數據列（2 列 × 3 格）
 *   左：車手排行榜（最多 4 列）　右：小地圖＋其下的所在行政區
 *   …畫面中間留給 3D…
 *   下：海拔剖面
 */

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 左右安全邊：所有 HUD 面板離畫面左右緣的距離 */
export const HUD_SIDE_PX = 32;

// ───────────────────────── 上方數據列 ─────────────────────────

export const STATS_TOP_PX = 34;
/** 數據列面板高度（固定，2 列 × 3 格，排行榜與小地圖接在它下面） */
export const STATS_HEIGHT_PX = 290;
/** 數字與單位、標籤相對基準字級的預設放大倍率 */
export const STATS_SCALE = 1.35;

// ───────────────────────── 排行榜（左上） ─────────────────────────

export const BOARD_LEFT_PX = HUD_SIDE_PX;
export const BOARD_TOP_PX = STATS_TOP_PX + STATS_HEIGHT_PX + 12;
export const BOARD_WIDTH_PX = 684;
export const BOARD_ROW_PITCH_PX = 53;
export const BOARD_ROW_HEIGHT_PX = 48;
/** 每頁最多列數：6 人一頁就能全數列出，超過 6 人時換頁輪播 */
export const BOARD_MAX_ROWS = 6;
/** 頁碼與總人數列（超過 1 頁或超過 30 人時顯示在排行榜列下方） */
export const BOARD_FOOTER_GAP_PX = 6;
export const BOARD_FOOTER_HEIGHT_PX = 30;
/** 個人版主角不在目前這一頁時，固定顯示在頁碼列下方 */
export const BOARD_PINNED_GAP_PX = 6;

// ───────────────────────── 小地圖（右上） ─────────────────────────

export const MINI_MAP_SIZE_PX = 288;
export const MINI_MAP_TOP_PX = BOARD_TOP_PX;
export const DISTRICT_STRIP_GAP_PX = 6;
export const DISTRICT_STRIP_HEIGHT_PX = 62;
export const DISTRICT_STRIP_FONT_PX = 42;
export const DISTRICT_STRIP_MIN_FONT_PX = 30;
export const DISTRICT_STRIP_FONT_STEP_PX = 2;
export const DISTRICT_STRIP_PAD_X_PX = 12;
export const DISTRICT_STRIP_PAD_Y_PX = 6;
export const DISTRICT_STRIP_LINE_HEIGHT = 1.1;
/** 粗體（800）中文字實際字寬略大於 1 em，排版估算保留安全餘裕避免意外換成第 3 行 */
const DISTRICT_BOLD_EM_SAFETY = 1.08;

/** 文字寬度估計（em）：數字等寬約 0.6、冒號與小數點窄、全形 1、其他拉丁字母約 0.56 */
export function estimateEm(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') w += 0.6;
    else if (ch === ':' || ch === '.' || ch === ' ') w += 0.3;
    else if (ch.charCodeAt(0) > 0x2e80 || ch === '—') w += 1;
    else w += 0.56;
  }
  return w;
}

export interface DistrictStripLayout {
  lines: string[];
  fontPx: number;
  heightPx: number;
}

function districtHeightFor(lineCount: number, fontPx: number): number {
  if (lineCount <= 1) return DISTRICT_STRIP_HEIGHT_PX;
  return Math.max(DISTRICT_STRIP_HEIGHT_PX, Math.ceil(fontPx * lineCount * DISTRICT_STRIP_LINE_HEIGHT) + DISTRICT_STRIP_PAD_Y_PX * 2 + 2);
}

/** 兩行時，最大高度對應 42 px 的 2 行 */
export const DISTRICT_STRIP_MAX_HEIGHT_PX = districtHeightFor(2, DISTRICT_STRIP_FONT_PX);

function districtTextWidthPx(text: string, fontPx: number): number {
  return estimateEm(text) * fontPx * DISTRICT_BOLD_EM_SAFETY;
}

function bestTwoLineSpaceSplit(words: readonly string[], maxTextW: number, fontPx: number): [string, string] | null {
  if (words.length < 2) return null;
  let best: { lines: [string, string]; maxW: number; diff: number } | null = null;
  for (let k = 1; k < words.length; k++) {
    const l1 = words.slice(0, k).join(' ');
    const l2 = words.slice(k).join(' ');
    const w1 = districtTextWidthPx(l1, fontPx);
    const w2 = districtTextWidthPx(l2, fontPx);
    if (w1 > maxTextW || w2 > maxTextW) continue;
    const maxW = Math.max(w1, w2);
    const diff = Math.abs(w1 - w2);
    if (!best || maxW < best.maxW - 1e-6 || (Math.abs(maxW - best.maxW) <= 1e-6 && diff < best.diff)) {
      best = { lines: [l1, l2], maxW, diff };
    }
  }
  return best ? best.lines : null;
}

function bestTwoLineCharSplit(text: string, fontPx: number): [string, string] {
  const chars = Array.from(text);
  if (chars.length <= 1) return [text, ''];
  let best: { lines: [string, string]; maxW: number; diff: number } | null = null;
  for (let k = 1; k < chars.length; k++) {
    const l1 = chars.slice(0, k).join('').trimEnd();
    const l2 = chars.slice(k).join('').trimStart();
    if (!l1 || !l2) continue;
    const w1 = districtTextWidthPx(l1, fontPx);
    const w2 = districtTextWidthPx(l2, fontPx);
    const maxW = Math.max(w1, w2);
    const diff = Math.abs(w1 - w2);
    if (!best || maxW < best.maxW - 1e-6 || (Math.abs(maxW - best.maxW) <= 1e-6 && diff < best.diff)) {
      best = { lines: [l1, l2], maxW, diff };
    }
  }
  return best ? best.lines : [text, ''];
}

/**
 * 小地圖下方行政區地名條的純函式排版：
 * - 寬度固定為小地圖寬（MINI_MAP_SIZE_PX），不截斷、不加「…」；
 * - 單行放得下維持 1 行（42 px、高 62 px）；
 * - 放不下時換成最多 2 行，優先在空白處斷行；
 * - 2 行仍放不下時逐步縮小字級（最小 DISTRICT_STRIP_MIN_FONT_PX = 30 px）。
 */
export function districtStripLayout(text: string, stripWidthPx = MINI_MAP_SIZE_PX): DistrictStripLayout {
  const trimmed = text.trim();
  const maxTextW = Math.max(60, stripWidthPx - DISTRICT_STRIP_PAD_X_PX * 2 - 2);
  if (!trimmed) return { lines: [''], fontPx: DISTRICT_STRIP_FONT_PX, heightPx: DISTRICT_STRIP_HEIGHT_PX };

  if (districtTextWidthPx(trimmed, DISTRICT_STRIP_FONT_PX) <= maxTextW) {
    return { lines: [trimmed], fontPx: DISTRICT_STRIP_FONT_PX, heightPx: DISTRICT_STRIP_HEIGHT_PX };
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  for (let fontPx = DISTRICT_STRIP_FONT_PX; fontPx >= DISTRICT_STRIP_MIN_FONT_PX; fontPx -= DISTRICT_STRIP_FONT_STEP_PX) {
    const spaceSplit = bestTwoLineSpaceSplit(words, maxTextW, fontPx);
    if (spaceSplit) {
      return { lines: spaceSplit, fontPx, heightPx: districtHeightFor(2, fontPx) };
    }
    if (words.length <= 1) {
      const charSplit = bestTwoLineCharSplit(trimmed, fontPx);
      if (Math.max(districtTextWidthPx(charSplit[0], fontPx), districtTextWidthPx(charSplit[1], fontPx)) <= maxTextW) {
        return { lines: charSplit, fontPx, heightPx: districtHeightFor(2, fontPx) };
      }
    }
  }

  if (words.length >= 2) {
    for (let fontPx = DISTRICT_STRIP_FONT_PX; fontPx >= DISTRICT_STRIP_MIN_FONT_PX; fontPx -= DISTRICT_STRIP_FONT_STEP_PX) {
      const charSplit = bestTwoLineCharSplit(trimmed, fontPx);
      if (Math.max(districtTextWidthPx(charSplit[0], fontPx), districtTextWidthPx(charSplit[1], fontPx)) <= maxTextW) {
        return { lines: charSplit, fontPx, heightPx: districtHeightFor(2, fontPx) };
      }
    }
  }

  const fallbackLines =
    words.length >= 2
      ? (() => {
          let bestIdx = 1;
          let bestMax = Infinity;
          for (let k = 1; k < words.length; k++) {
            const m = Math.max(estimateEm(words.slice(0, k).join(' ')), estimateEm(words.slice(k).join(' ')));
            if (m < bestMax) {
              bestMax = m;
              bestIdx = k;
            }
          }
          const bySpace: [string, string] = [words.slice(0, bestIdx).join(' '), words.slice(bestIdx).join(' ')];
          const byChar = bestTwoLineCharSplit(trimmed, DISTRICT_STRIP_MIN_FONT_PX);
          const charMax = Math.max(estimateEm(byChar[0]), estimateEm(byChar[1]));
          return bestMax <= charMax * 1.15 ? bySpace : byChar;
        })()
      : bestTwoLineCharSplit(trimmed, DISTRICT_STRIP_MIN_FONT_PX);

  return {
    lines: fallbackLines.filter(Boolean),
    fontPx: DISTRICT_STRIP_MIN_FONT_PX,
    heightPx: districtHeightFor(2, DISTRICT_STRIP_MIN_FONT_PX),
  };
}

// ───────────────────────── 下方海拔剖面 ─────────────────────────

export const PROFILE_BOTTOM_PX = 44;
export const PROFILE_PANEL_HEIGHT_PX = 298;

export interface BoardRectOptions {
  /** 是否顯示頁碼／總人數列（超過每頁上限時為 true） */
  hasFooter?: boolean;
  /** 個人版超過 1 頁時底部是否保留主角固定列 */
  hasPinned?: boolean;
}

/** 排行榜佔的範圍；沒有列（rows ≤ 0）回 null */
export function boardRect(rows: number, opts: BoardRectOptions = {}): Rect | null {
  const n = Math.min(BOARD_MAX_ROWS, Math.floor(rows));
  if (n <= 0) return null;
  let h = (n - 1) * BOARD_ROW_PITCH_PX + BOARD_ROW_HEIGHT_PX;
  if (opts.hasFooter) h += BOARD_FOOTER_GAP_PX + BOARD_FOOTER_HEIGHT_PX;
  if (opts.hasPinned) h += BOARD_PINNED_GAP_PX + BOARD_ROW_HEIGHT_PX;
  return { x0: BOARD_LEFT_PX, y0: BOARD_TOP_PX, x1: BOARD_LEFT_PX + BOARD_WIDTH_PX, y1: BOARD_TOP_PX + h };
}

/** 小地圖（含它下方的行政區條）佔的範圍；`withDistrict` 可傳 boolean 或行政區條實際高度（px） */
export function miniMapRect(width: number, withDistrict: boolean | number = true): Rect {
  const x1 = width - HUD_SIDE_PX;
  const y1 = MINI_MAP_TOP_PX + MINI_MAP_SIZE_PX;
  const stripH = typeof withDistrict === 'number' ? withDistrict : withDistrict ? DISTRICT_STRIP_MAX_HEIGHT_PX : 0;
  return { x0: x1 - MINI_MAP_SIZE_PX, y0: MINI_MAP_TOP_PX, x1, y1: stripH > 0 ? y1 + DISTRICT_STRIP_GAP_PX + stripH : y1 };
}

export function statsRect(width: number): Rect {
  return { x0: HUD_SIDE_PX, y0: STATS_TOP_PX, x1: width - HUD_SIDE_PX, y1: STATS_TOP_PX + STATS_HEIGHT_PX };
}

export function profileRect(width: number, height: number): Rect {
  return { x0: HUD_SIDE_PX, y0: height - PROFILE_BOTTOM_PX - PROFILE_PANEL_HEIGHT_PX, x1: width - HUD_SIDE_PX, y1: height - PROFILE_BOTTOM_PX };
}

/**
 * 不能被地名、車手蓋住的 HUD 範圍。`boardRows` 是排行榜實際的列數（0 = 不顯示排行榜，例如單人活動）。
 * 單人時左上用一顆小膠囊（「領騎 · 名字」），也算一列的高度。
 * `districtHeightPx` 預設為兩行行政區條的最大高度，傳入 0 代表該格沒有行政區條。
 */
export function hudRects(
  width: number,
  height: number,
  boardRows: number = BOARD_MAX_ROWS,
  districtHeightPx: number = DISTRICT_STRIP_MAX_HEIGHT_PX,
  boardOpts?: BoardRectOptions,
): Rect[] {
  const rects: Rect[] = [statsRect(width), miniMapRect(width, districtHeightPx), profileRect(width, height)];
  const board = boardRect(boardRows, boardOpts);
  if (board) rects.push(board);
  return rects;
}

export const rectsOverlap = (a: Rect, b: Rect): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

export function inflateRect(r: Rect, px: number): Rect {
  return { x0: r.x0 - px, y0: r.y0 - px, x1: r.x1 + px, y1: r.y1 + px };
}

/**
 * 車手頭上的名牌占的範圍（鏡頭安全框用）：被跟拍對象有名字＋瓦數（高約 184 px）、隊友只有名字（約 120 px）；
 * 寬度取左右各 halfW（名字不長時綽綽有餘；太長的名字會被截斷與 layoutRiderLabels 讓位）。
 */
export const RIDER_LABEL_HEADROOM_SUBJECT_PX = 200;
export const RIDER_LABEL_HEADROOM_MATE_PX = 140;
export const RIDER_LABEL_HALF_WIDTH_PX = 155;

/** 車手頭頂點（px）加上名牌後的範圍 */
export function riderLabelRect(x: number, y: number, headroomPx: number, halfW = RIDER_LABEL_HALF_WIDTH_PX): Rect {
  return { x0: x - halfW, y0: y - headroomPx, x1: x + halfW, y1: y + 8 };
}

/**
 * 「抵達終點」橫幅占的畫面範圍：在小地圖與兩行行政區條（到 y ≈ 738）之下、終點構圖的車手名牌（頭頂約 y 1152，名牌往上約 200 px）之上。
 * Map3dOverlays 的 FinishBanner、世界地名避讓與終點鏡頭的安全框共用。
 */
export const FINISH_BANNER_RECT: Rect = { x0: 140, y0: 742, x1: 940, y1: 942 };
