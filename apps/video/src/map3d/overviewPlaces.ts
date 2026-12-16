/**
 * 終點拉遠看全程時，底圖上的縣市鄉鎮名（T-30-05）。
 * 一份名單從拉遠到收尾都固定（不閃、不換）：用幾個代表畫格（剛進入俯瞰、中間、最後）的鏡頭一起檢查，
 * 只留「每個代表畫格都放得進安全範圍、不蓋 HUD、不蓋軌跡、彼此不重疊」的名字，直轄市／縣市優先，數量有上限。
 * 逐格顯示時名字跟著它在地面上的位置走（同一份鏡頭投影），透明度由進出場淡入淡出決定。
 */
import { projectToScreen, type DroneCameraFrame } from '../shared/droneCamera.js';
import { FINISH_BANNER_RECT, hudRects, inflateRect, rectsOverlap, type Rect } from '../shared/hudLayout.js';
import { textWidthPx } from './labels.js';

export interface OverviewPlaceCandidate {
  key: string;
  name: string;
  kind: 'city' | 'town';
  /** 場景局部座標（公尺） */
  x: number;
  z: number;
}

/** 字級（px，1080×1920）：縣市 86、鄉鎮 68，遠看也讀得出來 */
export const OVERVIEW_PLACE_FONT_PX: Record<OverviewPlaceCandidate['kind'], number> = { city: 86, town: 68 };
/** 名字最多同時顯示幾個 */
export const OVERVIEW_PLACE_MAX = 7;
/** 名字在俯瞰權重 ≥ 這個值時才出現（鏡頭夠高、行政區範圍才看得出來） */
export const OVERVIEW_PLACE_MIN_WEIGHT = 0.85;
/** 淡入淡出各 0.4 秒（12 格 @30 fps） */
export const OVERVIEW_PLACE_FADE_FRAMES = 12;
/** 名字方塊離軌跡取樣點至少這麼遠（px），不蓋住發光軌跡 */
const TRACK_CLEARANCE_PX = 26;
/** 名字方塊與別的名字至少這麼遠（px） */
const PLACE_GAP_PX = 18;
/** 名字必須落在這個畫面範圍內（避開邊緣與下方剖面圖） */
const SAFE_X0 = 70;
const SAFE_Y0 = 360;
const SAFE_Y1_FROM_BOTTOM = 340;

export interface OverviewPlacePlacement {
  anchorX: number;
  anchorY: number;
  /** 文字方塊（含左右留白）：在地面點上方 */
  box: Rect;
}

export type OverviewPlaceSide = 'up' | 'down' | 'left' | 'right';
/** 名字相對地面點的位置：先試上方，被軌跡或別的名字擋住再試右、左、下 */
const SIDES: readonly OverviewPlaceSide[] = ['up', 'right', 'left', 'down'];

/** 名字在這一格鏡頭下的位置；在鏡頭後面回 null */
export function placeOverviewPlace(
  c: OverviewPlaceCandidate,
  groundY: number,
  cam: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  width: number,
  height: number,
  side: OverviewPlaceSide = 'up',
): OverviewPlacePlacement | null {
  const p = projectToScreen(cam, [c.x, groundY, c.z], width, height);
  if (p.depth <= 20) return null;
  const font = OVERVIEW_PLACE_FONT_PX[c.kind];
  const w = textWidthPx(c.name, font) + 28;
  const h = font + 14;
  // 圓點在地面點，名字在它的上／右／左／下方
  let x0 = p.x - w / 2;
  let y0 = p.y - 14 - h;
  if (side === 'down') y0 = p.y + 14;
  else if (side === 'right') {
    x0 = p.x + 16;
    y0 = p.y - h / 2;
  } else if (side === 'left') {
    x0 = p.x - 16 - w;
    y0 = p.y - h / 2;
  }
  return { anchorX: p.x, anchorY: p.y, box: { x0, x1: x0 + w, y0, y1: y0 + h } };
}

export interface PlanOverviewPlacesInput {
  candidates: readonly OverviewPlaceCandidate[];
  /** 代表畫格的鏡頭（建議：剛進入俯瞰、中間、最後） */
  cameras: readonly Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>[];
  heightAt: (x: number, z: number) => number;
  /** 軌跡上的取樣點（局部座標） */
  track: ReadonlyArray<{ x: number; y: number; z: number }>;
  width: number;
  height: number;
  boardRows?: number;
  max?: number;
}

export interface ChosenOverviewPlace {
  index: number;
  side: OverviewPlaceSide;
}

/** 回傳選上的候選索引與名字位置（依優先順序：縣市 > 鄉鎮，同類保持輸入順序） */
export function planOverviewPlaces(input: PlanOverviewPlacesInput): ChosenOverviewPlace[] {
  const { candidates, cameras, heightAt, track, width, height } = input;
  const max = input.max ?? OVERVIEW_PLACE_MAX;
  const hud = [...hudRects(width, height, input.boardRows), FINISH_BANNER_RECT].map((r) => inflateRect(r, 14));
  const safe: Rect = { x0: SAFE_X0, x1: width - SAFE_X0, y0: SAFE_Y0, y1: height - SAFE_Y1_FROM_BOTTOM };
  const order = candidates.map((_, i) => i).sort((a, b) => (candidates[a]!.kind === candidates[b]!.kind ? a - b : candidates[a]!.kind === 'city' ? -1 : 1));
  const chosen: ChosenOverviewPlace[] = [];
  const chosenBoxes: Rect[][] = []; // 每個選上的在每個代表畫格的方塊
  const trackPx = cameras.map((cam) =>
    track.map((t) => projectToScreen(cam, [t.x, t.y, t.z], width, height)).filter((q) => q.depth > 20),
  );
  for (const i of order) {
    if (chosen.length >= max) break;
    const c = candidates[i]!;
    const gy = heightAt(c.x, c.z);
    for (const side of SIDES) {
      const boxes: Rect[] = [];
      let ok = true;
      for (const [k, cam] of cameras.entries()) {
        const pl = placeOverviewPlace(c, gy, cam, width, height, side);
        if (!pl) {
          ok = false;
          break;
        }
        const b = pl.box;
        const anchorInside = pl.anchorX >= safe.x0 && pl.anchorX <= safe.x1 && pl.anchorY >= safe.y0 && pl.anchorY <= safe.y1;
        if (!anchorInside || b.x0 < safe.x0 || b.x1 > safe.x1 || b.y0 < safe.y0 || b.y1 > safe.y1) {
          ok = false;
          break;
        }
        if (hud.some((r) => rectsOverlap(r, b))) {
          ok = false;
          break;
        }
        const tb = inflateRect(b, TRACK_CLEARANCE_PX);
        if (trackPx[k]!.some((q) => q.x >= tb.x0 && q.x <= tb.x1 && q.y >= tb.y0 && q.y <= tb.y1)) {
          ok = false;
          break;
        }
        if (chosenBoxes.some((bs) => rectsOverlap(inflateRect(bs[k]!, PLACE_GAP_PX), b))) {
          ok = false;
          break;
        }
        boxes.push(b);
      }
      if (!ok) continue;
      chosen.push({ index: i, side });
      chosenBoxes.push(boxes);
      break;
    }
  }
  return chosen;
}

/** 這一格每個名字的透明度：俯瞰權重達標後淡入 0.4 秒，到最後 0.4 秒淡出；沒有達標回 0 */
export function overviewPlaceAlpha(frame: number, startFrame: number, endFrame: number, fade = OVERVIEW_PLACE_FADE_FRAMES): number {
  if (startFrame < 0 || frame < startFrame || frame >= endFrame) return 0;
  const a = Math.min(1, (frame - startFrame + 1) / fade);
  const b = Math.min(1, (endFrame - frame) / fade);
  return Math.max(0, Math.min(a, b));
}

/** 名字出現的時機：鏡頭升到最終高度的這個比例以上（之後只剩緩慢收尾，名字的位置才穩得住） */
export const OVERVIEW_PLACE_MIN_HEIGHT_RATIO = 0.85;

/**
 * 第一個「俯瞰權重達標、且高度已升到最終高度 85%」的畫格（區間 [from, to)，最終高度取最後一格）；沒有回 -1。
 * heightM 是鏡頭離地高度。
 */
export function overviewStartFrame(
  frames: ReadonlyArray<{ overview?: number; heightM: number }>,
  from: number,
  to: number,
  minWeight = OVERVIEW_PLACE_MIN_WEIGHT,
  heightRatio = OVERVIEW_PLACE_MIN_HEIGHT_RATIO,
): number {
  const end = Math.min(frames.length, to);
  if (end <= 0) return -1;
  const finalH = frames[end - 1]!.heightM;
  for (let f = Math.max(0, from); f < end; f++) if ((frames[f]!.overview ?? 0) >= minWeight && frames[f]!.heightM >= finalH * heightRatio) return f;
  return -1;
}

/** 名字要完整可讀 ≥ 2.5 秒再加淡入淡出各 0.4 秒：顯示區間至少這麼多格才顯示（@30 fps = 99 格） */
export function overviewPlaceMinFrames(fps: number): number {
  return Math.ceil(2.5 * fps) + 2 * Math.round(0.4 * fps) + 0;
}
