/**
 * 小地圖下方的「所在行政區」（純函式）。
 * 資料來自 RecapScene.areas（沿線行政區區段，依 startDistM 排序，同一區可能出現多段）。
 * 舊場景沒有 areas、或查不到的路段沒有區段時，一律不顯示：不可用 places 的 township 去猜。
 * 換區時淡出舊名字、再淡入新名字（逐格獨立渲染，所以只用「過去幾格的里程」判斷，不靠上一格的狀態）。
 */
import type { RouteArea } from '@cgel/shared';
export { districtStripLayout, type DistrictStripLayout } from '../shared/hudLayout.js';

/** 換區淡出＋淡入的總格數（約 0.67 秒） */
export const DISTRICT_FADE_FRAMES = 20;

/**
 * 里程落在哪一個區段。區段 [startDistM, endDistM)，最後一段含終點；
 * 有重疊時取起點最靠近（最後開始）的那一段；落在空隙或範圍外為 null。
 */
export function areaAtDist(areas: readonly RouteArea[] | undefined, distM: number): RouteArea | null {
  if (!areas || areas.length === 0 || !Number.isFinite(distM)) return null;
  const lastEnd = Math.max(...areas.map((a) => a.endDistM));
  let best: RouteArea | null = null;
  for (const a of areas) {
    const inside = distM >= a.startDistM && (distM < a.endDistM || (distM === a.endDistM && a.endDistM === lastEnd));
    if (inside && (best === null || a.startDistM >= best.startDistM)) best = a;
  }
  return best;
}

/** 顯示文字：「臺中市 沙鹿區」；縣市查不到只顯示區名 */
export function districtText(a: RouteArea | null): string | null {
  if (!a) return null;
  return a.county ? `${a.county} ${a.name}` : a.name;
}

export interface DistrictDisplay {
  text: string;
  /** 文字透明度 */
  textOpacity: number;
  /** 底框透明度：兩個區之間換區時底框不閃；從無到有、從有到無時跟著文字 */
  boxOpacity: number;
}

/**
 * 這一格要顯示的行政區。distAt(frame) 回傳被跟拍對象在該格的里程。
 * - 沒有任何區段涵蓋：回 null（不留空框）；
 * - 最近 fadeFrames 格內換過區：前半淡出舊的、後半淡入新的；
 * - 否則穩定顯示。
 */
export function districtAtFrame(opts: {
  areas: readonly RouteArea[] | undefined;
  distAt: (frame: number) => number;
  frame: number;
  fadeFrames?: number;
}): DistrictDisplay | null {
  const n = opts.fadeFrames ?? DISTRICT_FADE_FRAMES;
  const textAt = (f: number) => districtText(areaAtDist(opts.areas, opts.distAt(Math.max(0, f))));
  const cur = textAt(opts.frame);
  // 最近一次換區：往回找第一個和現在不同的格
  let oldText: string | null = cur;
  let changedAt: number | null = null;
  for (let j = 1; j <= n; j++) {
    const t = textAt(opts.frame - j);
    if (t !== cur) {
      oldText = t;
      changedAt = opts.frame - j + 1;
      break;
    }
    if (opts.frame - j <= 0) break;
  }
  if (changedAt === null) return cur === null ? null : { text: cur, textOpacity: 1, boxOpacity: 1 };
  const q = Math.min(1, (opts.frame - changedAt + 1) / n);
  const bothNamed = cur !== null && oldText !== null;
  if (q < 0.5) {
    if (oldText === null) return null;
    const o = 1 - q * 2;
    return { text: oldText, textOpacity: o, boxOpacity: bothNamed ? 1 : o };
  }
  if (cur === null) return null;
  const o = q * 2 - 1;
  return { text: cur, textOpacity: o, boxOpacity: bothNamed ? 1 : o };
}
