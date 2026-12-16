/**
 * 出框車手的方向箭頭（T-20261202-02 C；純函式，沒有 React、沒有 three）。
 *
 * 全隊入鏡把鏡頭拉到上限（DronePreset.teamFit.maxM）仍放不下的人（例如掉隊十分鐘、遠遠領先的突圍），
 * 在畫面邊緣顯示一個指向他的箭頭與名字，觀眾知道他在哪個方向。被跟拍對象一定在畫面內，不會有箭頭。
 *
 * 位置：從畫面中心朝車手投影點的方向，與「箭頭範圍」的邊界相交的地方。箭頭範圍避開上方數據列、排行榜與小地圖、
 * 下方地名大字、過橋名牌（含移到大字上方時）與海拔剖面。車手在鏡頭後面（深度 ≤ 0）時投影方向相反，先鏡射再算。
 * 好幾個人擠在同一邊時沿著那條邊錯開（放不下就往內側排第二排），不重疊，也不壓被跟拍對象的名牌。
 */
import type { PaintedRiderState } from '../painted/sceneAdapter.js';
import { projectToScreen, type DroneCameraFrame } from '../shared/droneCamera.js';
import { miniMapRect, PROFILE_BOTTOM_PX, PROFILE_PANEL_HEIGHT_PX, STATS_HEIGHT_PX, STATS_TOP_PX, type Rect } from '../shared/hudLayout.js';
import { layoutRiderLabels, textWidthPx, truncateTextToWidth } from './labels.js';
import { bridgePlateRect } from './bridgePlates.js';

export const OFFSCREEN_NAME_FONT_PX = 48;
export const OFFSCREEN_NAME_MAX_TEXT_WIDTH_PX = 260;
const ARROW_PX = 52;
const PAD_X = 18;
const BOX_H = OFFSCREEN_NAME_FONT_PX + 24;
/** 同一條邊上兩個名牌至少相隔這麼多 px */
const STACK_GAP_PX = 8;

export interface OffscreenIndicator {
  id: string;
  name: string;
  color: string;
  /** 箭頭尖端（畫面 px） */
  x: number;
  y: number;
  /** 箭頭方向（弧度，畫面座標：0 朝右、π/2 朝下） */
  angle: number;
  edge: 'top' | 'bottom' | 'left' | 'right';
  /** 名字方塊（箭頭內側） */
  box: Rect;
}

/** 算「在畫面內」的範圍：數據列以下、海拔剖面以上（排行榜與小地圖後面的仍算看得到光點） */
export function visibleRect(width: number, height: number): Rect {
  return { x0: 0, x1: width, y0: STATS_TOP_PX + STATS_HEIGHT_PX, y1: height - PROFILE_BOTTOM_PX - PROFILE_PANEL_HEIGHT_PX };
}

/** 箭頭可以放的範圍（避開排行榜、小地圖與行政區條；下緣在「移到地名大字上方的過橋名牌」之上，也就避開地名大字與平時的過橋名牌） */
export function arrowRect(width: number, height: number): Rect {
  return { x0: 40, x1: width - 40, y0: miniMapRect(width).y1 + 10, y1: bridgePlateRect('', width, height, true).y0 - 12 };
}

export function layoutOffscreenRiders(
  riders: readonly PaintedRiderState[],
  cam: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  subjectId: string | null,
  width: number,
  height: number,
): OffscreenIndicator[] {
  const vis = visibleRect(width, height);
  const zone = arrowRect(width, height);
  const cx = width / 2;
  const cy = (zone.y0 + zone.y1) / 2;
  const out: OffscreenIndicator[] = [];
  for (const r of riders) {
    if (!r.active || r.opacity < 0.05 || r.id === subjectId) continue;
    const p = projectToScreen(cam, [r.worldX, r.worldY + 2.35, r.worldZ], width, height);
    if (p.depth > 0 && p.x >= vis.x0 && p.x <= vis.x1 && p.y >= vis.y0 && p.y <= vis.y1) continue;
    // 方向：深度 ≤ 0（在鏡頭後面）時投影會翻到另一邊，鏡射回來
    let dx = p.x - cx;
    let dy = p.y - cy;
    if (p.depth <= 0) {
      dx = -dx;
      dy = -dy;
    }
    if (Math.hypot(dx, dy) < 1e-6) dy = 1;
    // 與箭頭範圍邊界的交點
    const tx = dx > 0 ? (zone.x1 - cx) / dx : dx < 0 ? (zone.x0 - cx) / dx : Infinity;
    const ty = dy > 0 ? (zone.y1 - cy) / dy : dy < 0 ? (zone.y0 - cy) / dy : Infinity;
    const t = Math.min(tx, ty);
    const x = cx + dx * t;
    const y = cy + dy * t;
    const edge: OffscreenIndicator['edge'] = tx < ty ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top';
    const displayName = truncateTextToWidth(r.name, OFFSCREEN_NAME_FONT_PX, OFFSCREEN_NAME_MAX_TEXT_WIDTH_PX);
    const w = textWidthPx(displayName, OFFSCREEN_NAME_FONT_PX) + PAD_X * 2;
    out.push({ id: r.id, name: displayName, color: r.color, x, y, angle: Math.atan2(dy, dx), edge, box: boxFor(edge, x, y, w, zone) });
  }
  // 被跟拍對象的名牌一定會畫（不避讓），箭頭要避開它
  const subjectTag = layoutRiderLabels(riders.filter((r) => r.id === subjectId), cam, subjectId, { width, height }).map((l) => l.box);
  return placeIndicators(out, zone, subjectTag);
}

/** 名字方塊放在箭頭內側：左右邊時在箭頭旁邊，上下邊時在箭頭上下 */
function boxFor(edge: OffscreenIndicator['edge'], x: number, y: number, w: number, zone: Rect): Rect {
  const clampX = (x0: number) => Math.max(zone.x0, Math.min(zone.x1 - w, x0));
  switch (edge) {
    case 'left':
      return { x0: x + ARROW_PX, x1: x + ARROW_PX + w, y0: y - BOX_H / 2, y1: y + BOX_H / 2 };
    case 'right':
      return { x0: x - ARROW_PX - w, x1: x - ARROW_PX, y0: y - BOX_H / 2, y1: y + BOX_H / 2 };
    case 'top': {
      const x0 = clampX(x - w / 2);
      return { x0, x1: x0 + w, y0: y + ARROW_PX, y1: y + ARROW_PX + BOX_H };
    }
    default: {
      const x0 = clampX(x - w / 2);
      return { x0, x1: x0 + w, y0: y - ARROW_PX - BOX_H, y1: y - ARROW_PX };
    }
  }
}

/** 箭頭與名字合起來的範圍（車手名牌避開它；箭頭彼此也不可重疊） */
export function indicatorBounds(it: Pick<OffscreenIndicator, 'x' | 'y' | 'box'>): Rect {
  const h = ARROW_PX / 2 + 4;
  return { x0: Math.min(it.box.x0, it.x - h), x1: Math.max(it.box.x1, it.x + h), y0: Math.min(it.box.y0, it.y - h), y1: Math.max(it.box.y1, it.y + h) };
}

const overlapRect = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * 擺位：依邊、沿邊位置的順序，每個箭頭在「沿著自己的邊錯開 0、±12、±24… px」與「往畫面內側第 0–2 排」裡，
 * 挑離原位最近、整個在箭頭範圍內、不碰已擺好的箭頭與被跟拍對象名牌的位置。都放不下就不畫（8 人時量不到這種情況）。
 */
function placeIndicators(items: OffscreenIndicator[], zone: Rect, fixed: readonly Rect[]): OffscreenIndicator[] {
  const edgeOrder = { top: 0, bottom: 1, left: 2, right: 3 } as const;
  const sorted = [...items].sort((a, b) => edgeOrder[a.edge] - edgeOrder[b.edge] || (a.edge === 'left' || a.edge === 'right' ? a.y - b.y : a.x - b.x) || (a.id < b.id ? -1 : 1));
  const accepted: OffscreenIndicator[] = [];
  const inZone = (c: OffscreenIndicator) =>
    c.box.x0 >= zone.x0 && c.box.x1 <= zone.x1 && c.box.y0 >= zone.y0 && c.box.y1 <= zone.y1 && c.x >= zone.x0 && c.x <= zone.x1 && c.y >= zone.y0 && c.y <= zone.y1;
  for (const it of sorted) {
    const vertical = it.edge === 'left' || it.edge === 'right';
    const b0 = indicatorBounds(it);
    const thick = (vertical ? b0.x1 - b0.x0 : b0.y1 - b0.y0) + STACK_GAP_PX;
    const inwardSign = it.edge === 'bottom' || it.edge === 'right' ? -1 : 1;
    const blockers = [...fixed, ...accepted.map(indicatorBounds)];
    let best: OffscreenIndicator | null = null;
    let bestCost = Infinity;
    for (let row = 0; row < 3; row++) {
      for (let k = -60; k <= 60; k++) {
        const along = k * 12;
        const cost = Math.abs(along) + row * 500;
        if (cost >= bestCost) continue;
        const across = inwardSign * row * thick;
        const dx = vertical ? across : along;
        const dy = vertical ? along : across;
        const c = { ...it, x: it.x + dx, y: it.y + dy, box: { x0: it.box.x0 + dx, x1: it.box.x1 + dx, y0: it.box.y0 + dy, y1: it.box.y1 + dy } };
        if (!inZone(c)) continue;
        const cb = indicatorBounds(c);
        if (blockers.some((o) => overlapRect(o, cb))) continue;
        best = c;
        bestCost = cost;
      }
    }
    if (best) accepted.push(best);
  }
  return accepted;
}
