/**
 * 過橋名牌（T-20261202-02 B；純函式，沒有 React、沒有 three）。
 *
 * 使用者：「查得到橋樑名稱就標注上去」。上一輪（T-02-01）橋名和世界地名搶 3 個名額，589 km 找到 40 座只顯示 2 座。
 * 改成獨立的「過橋名牌」：被跟拍對象（鏡頭跟的人）正在過橋時，畫面下方（海拔剖面上方）一定顯示那座橋的名字，
 * 不佔世界地名的名額；橋也不再當世界地名候選（同一個名字不會同時出現兩次）。
 *
 * 時間：
 * - 過橋時刻 = 被跟拍對象的里程第一次到達橋的 distM（server 給的是橋上被路線走過的中間點，契約沒有橋長）。
 * - 名牌完整可讀（不透明）≥ BRIDGE_PLATE_READABLE_S（2.5 秒），淡入淡出各 WORLD_LABEL_FADE_S；
 *   過橋前 BRIDGE_PLATE_LEAD_S 就完整可讀，所以「正在過橋」那一格一定看得到。影片裡過橋常常不到 0.5 秒，一律延長到 2.5 秒。
 * - 兩座橋太近：前一座提早讓位給後一座（後一座照原時間出現，前一座在它出現前淡出；前一座最多再提早 1.5 秒出現，盡量保住 2.5 秒）。
 *   前一座讓位後完整可讀不到 BRIDGE_PLATE_MIN_READABLE_S（1 秒）就不顯示，寧可少一座也不要閃一下；
 *   這種多半是長途影片裡 1 秒內連過好幾座小橋（數量寫在 analyze-labels 的統計）。
 * - 太擠時主要河川橋（名字以「大橋／溪橋／河橋」結尾）先排，其他橋塞進空檔。
 * - 只排在騎乘段（片頭之後、抵達終點之前）。
 *
 * 名字只用 server 給的 OSM 原文（kind = 'bridge' 的標籤），不補、不改。
 */
import type { RecapMapLabel } from '@cgel/shared';
import { labelFrames, textWidthPx, truncateTextToWidth, WORLD_LABEL_FADE_S } from './labels.js';
import { PROFILE_BOTTOM_PX, PROFILE_PANEL_HEIGHT_PX, type Rect } from '../shared/hudLayout.js';

/** 完整可讀至少這麼久（秒） */
export const BRIDGE_PLATE_READABLE_S = 2.5;
/** 過橋前多久就完整可讀（秒） */
export const BRIDGE_PLATE_LEAD_S = 0.5;
/** 被後一座擠到時，前一座最多再提早這麼久出現（秒） */
export const BRIDGE_PLATE_EXTRA_LEAD_S = 1.5;
/** 被後一座擠掉時，前一座至少要有這麼久完整可讀才顯示（秒） */
export const BRIDGE_PLATE_MIN_READABLE_S = 1;

export const BRIDGE_PLATE_FONT_PX = 64;
export const BRIDGE_PLATE_HEIGHT_PX = 96;
/** 名牌下緣離海拔剖面上緣的距離 */
const BRIDGE_PLATE_GAP_PX = 16;
/** 名牌左側的橋圖示寬（px） */
export const BRIDGE_PLATE_ICON_PX = 70;

/** 主要河川橋（名字以「大橋」「溪橋」「河橋」結尾，只看 OSM 原文的字尾）：太擠時優先顯示 */
export function isMajorBridgeName(name: string): boolean {
  return /(大橋|溪橋|河橋)$/u.test(name.trim());
}

export interface BridgePlateCandidate {
  name: string;
  distM: number;
}

export interface BridgePlateWindow {
  name: string;
  distM: number;
  /** 被跟拍對象到達橋的那一格 */
  crossFrame: number;
  /** 顯示區間 [start, end]（含兩端） */
  start: number;
  end: number;
  /** 完整可讀的格數（不含淡入淡出） */
  readableFrames: number;
  /** 前一座是否因為後一座而提早讓位 */
  yielded: boolean;
  /** 這段期間有地名大字（PlaceTitleCaption）時，名牌移到大字上方 */
  lifted: boolean;
}

export interface BridgePlatePlan {
  windows: BridgePlateWindow[];
  /** 有過橋但沒顯示的（被後一座擠到不到 1 秒） */
  dropped: Array<{ name: string; distM: number; crossFrame: number }>;
  /** 被跟拍對象沒經過（例如影片結束前沒到）的橋 */
  notReached: number;
}

/** 地圖標籤中的橋（同名已由 server 去重；依里程排序） */
export function bridgeCandidatesOf(labels: readonly RecapMapLabel[] | undefined): BridgePlateCandidate[] {
  return (labels ?? []).filter((l) => l.kind === 'bridge').map((l) => ({ name: l.name, distM: l.distM })).sort((a, b) => a.distM - b.distM);
}

export interface PlanBridgePlatesInput {
  bridges: readonly BridgePlateCandidate[];
  /** 這一格被跟拍對象的里程（公尺） */
  subjectDistAt: (frame: number) => number;
  /** 排程範圍 [fromFrame, toFrame)：騎乘段 */
  fromFrame: number;
  toFrame: number;
  fps: number;
  /** 地名大字（PlaceTitleCaption）顯示的區間 [startFrame, endFrame)，名牌碰到就整段移到大字上方 */
  captions?: ReadonlyArray<{ startFrame: number; endFrame: number }>;
}

export function planBridgePlates(input: PlanBridgePlatesInput): BridgePlatePlan {
  const { bridges, subjectDistAt, fromFrame, toFrame, fps } = input;
  const { fade } = labelFrames(fps);
  const readable = Math.ceil(BRIDGE_PLATE_READABLE_S * fps);
  const lead = Math.round(BRIDGE_PLATE_LEAD_S * fps);
  const minReadable = Math.ceil(BRIDGE_PLATE_MIN_READABLE_S * fps);
  const extraLead = Math.round(BRIDGE_PLATE_EXTRA_LEAD_S * fps);

  // 1. 每座橋的過橋格：被跟拍對象里程第一次 ≥ 橋的 distM（里程只往前走時就是單調的；換跟拍對象往回跳也只取第一次）
  const crossings: Array<{ c: BridgePlateCandidate; f: number }> = [];
  let notReached = 0;
  const sorted = [...bridges].sort((a, b) => a.distM - b.distM);
  let f = fromFrame;
  for (const c of sorted) {
    while (f < toFrame && subjectDistAt(f) < c.distM) f++;
    if (f >= toFrame) {
      notReached++;
      continue;
    }
    crossings.push({ c, f });
  }

  // 2. 理想區間：過橋前 lead 格開始完整可讀，持續 readable 格；不能早於騎乘段開始、晚於結束
  const raw = crossings.map(({ c, f: cf }) => {
    let start = cf - lead - fade;
    let end = start + readable + 2 * fade - 1;
    if (start < fromFrame) {
      end += fromFrame - start;
      start = fromFrame;
    }
    if (end > toFrame - 1) {
      start = Math.max(fromFrame, start - (end - (toFrame - 1)));
      end = toFrame - 1;
    }
    return { c, cf, start, end, yielded: false };
  });

  // 3. 太近：後一座照原時間，前一座在它出現前淡出（從後往前處理，被讓位的那座再往前推）。
  //    先排主要河川橋（名字以「大橋／溪橋／河橋」結尾，OSM 原文），其他橋只能塞進主要橋之間的空檔：
  //    589 km 這種一秒多過一座橋的長途，不會讓一串小編號橋把烏溪橋這類主要河川橋擠掉。
  const windows: BridgePlateWindow[] = [];
  const dropped: BridgePlatePlan['dropped'] = [];
  const scheduleTier = (tier: typeof raw, blockers: readonly BridgePlateWindow[]) => {
    let nextStart = Infinity;
    const out: BridgePlateWindow[] = [];
    for (let i = tier.length - 1; i >= 0; i--) {
      const w = tier[i]!;
      if (blockers.some((b) => b.start <= w.cf && w.cf <= b.end)) {
        dropped.push({ name: w.c.name, distM: w.c.distM, crossFrame: w.cf });
        continue;
      }
      const nextB = Math.min(Infinity, ...blockers.filter((b) => b.start > w.cf).map((b) => b.start));
      const prevB = Math.max(-Infinity, ...blockers.filter((b) => b.end < w.cf).map((b) => b.end));
      const limit = Math.min(nextStart, nextB);
      if (w.end >= limit) {
        w.end = limit - 1;
        w.yielded = true;
        // 提早讓位：往前多給最多 BRIDGE_PLATE_EXTRA_LEAD_S，盡量保住 2.5 秒（不往前推到太早，免得還沒到橋就一直掛著）
        w.start = Math.max(fromFrame, Math.min(w.start, Math.max(w.end - (readable + 2 * fade) + 1, w.cf - lead - fade - extraLead)));
      }
      // 過橋那一格要完整可讀（不在淡出中）：讓位讓到過橋時已在淡出，就把後一座（同一層）的出現時間往後挪，
      // 只要後一座過橋那一格仍完整可讀、完整可讀仍 ≥ BRIDGE_PLATE_MIN_READABLE_S；挪不動（或擋住的是主要河川橋）就不顯示這一座
      const needEnd = w.cf + fade - 1;
      if (w.yielded && w.end < needEnd) {
        const nxt = out[out.length - 1];
        const newStart = needEnd + 1;
        const canDelay =
          nxt !== undefined &&
          nxt.start === nextStart &&
          nextStart <= nextB &&
          newStart < nextB &&
          newStart <= nxt.crossFrame - fade + 1 &&
          nxt.end - newStart + 1 - 2 * fade >= minReadable &&
          needEnd - Math.max(w.start, prevB + 1) + 1 - 2 * fade >= minReadable;
        if (!canDelay) {
          dropped.push({ name: w.c.name, distM: w.c.distM, crossFrame: w.cf });
          continue;
        }
        nxt.start = newStart;
        nxt.readableFrames = nxt.end - nxt.start + 1 - 2 * fade;
        nxt.yielded = true;
        w.end = needEnd;
      }
      if (w.start <= prevB) {
        w.start = prevB + 1;
        w.yielded = true;
      }
      // 被前面的主要河川橋擠到過橋後才完整可讀：不顯示（騎乘段一開始就過橋的除外）
      if (w.start > fromFrame && w.start + fade - 1 > w.cf) {
        dropped.push({ name: w.c.name, distM: w.c.distM, crossFrame: w.cf });
        continue;
      }
      const readableFrames = w.end - w.start + 1 - 2 * fade;
      if (readableFrames < (w.yielded ? minReadable : readable)) {
        dropped.push({ name: w.c.name, distM: w.c.distM, crossFrame: w.cf });
        continue;
      }
      out.push({ name: w.c.name, distM: w.c.distM, crossFrame: w.cf, start: w.start, end: w.end, readableFrames, yielded: w.yielded, lifted: false });
      nextStart = w.start;
    }
    return out;
  };
  const major = scheduleTier(raw.filter((w) => isMajorBridgeName(w.c.name)), []);
  const minor = scheduleTier(raw.filter((w) => !isMajorBridgeName(w.c.name)), major);
  windows.push(...[...major, ...minor].sort((a, b) => b.start - a.start));
  dropped.sort((a, b) => b.crossFrame - a.crossFrame);
  windows.reverse();
  dropped.reverse();
  for (const w of windows) w.lifted = (input.captions ?? []).some((c) => c.startFrame <= w.end && c.endFrame > w.start);
  return { windows, dropped, notReached };
}

/** 這一格顯示哪一塊名牌與透明度（同一格最多一塊） */
export function bridgePlateAt(plan: BridgePlatePlan, frame: number, fps: number): { window: BridgePlateWindow; alpha: number } | null {
  const fade = Math.max(1, Math.round(WORLD_LABEL_FADE_S * fps));
  for (const w of plan.windows) {
    if (frame < w.start || frame > w.end) continue;
    const alpha = Math.max(0, Math.min(1, (frame - w.start + 1) / fade, (w.end - frame + 1) / fade));
    return alpha > 0.01 ? { window: w, alpha } : null;
  }
  return null;
}

/** 地名大字（PlaceTitleCaption，bottom 358、112 px 字＋副標）的上緣約在這裡（1080×1920） */
const CAPTION_TOP_FROM_BOTTOM_PX = 358 + 190;

/** 依畫面寬度截斷過長橋名 */
export function truncateBridgePlateName(name: string, width: number): string {
  const maxTextW = Math.max(BRIDGE_PLATE_FONT_PX * 3, width - 48 - BRIDGE_PLATE_ICON_PX - 64);
  return truncateTextToWidth(name, BRIDGE_PLATE_FONT_PX, maxTextW);
}

/** 名牌的畫面範圍（置中；下緣在海拔剖面上方，有地名大字時移到大字上方） */
export function bridgePlateRect(name: string, width: number, height: number, lifted: boolean): Rect {
  const shown = truncateBridgePlateName(name, width);
  const w = Math.min(width - 48, BRIDGE_PLATE_ICON_PX + textWidthPx(shown, BRIDGE_PLATE_FONT_PX) + 64);
  const y1 = lifted ? height - CAPTION_TOP_FROM_BOTTOM_PX - 12 : height - PROFILE_BOTTOM_PX - PROFILE_PANEL_HEIGHT_PX - BRIDGE_PLATE_GAP_PX;
  const x0 = Math.round((width - w) / 2);
  return { x0, x1: x0 + w, y0: y1 - BRIDGE_PLATE_HEIGHT_PX, y1 };
}

export interface BridgePlateStats {
  /** 地圖上的橋（server 收的） */
  found: number;
  /** 有顯示名牌的 */
  shown: number;
  /** 被跟拍對象有經過、但被後一座擠掉的 */
  dropped: number;
  notReached: number;
  /** 顯示的名牌中完整可讀最短的秒數 */
  readableMinS: number;
  /** 過橋那一格名牌是不是完整可讀（每一塊都要是） */
  crossReadable: boolean;
}

export function bridgePlateStats(plan: BridgePlatePlan, found: number, fps: number): BridgePlateStats {
  return {
    found,
    shown: plan.windows.length,
    dropped: plan.dropped.length,
    notReached: plan.notReached,
    readableMinS: plan.windows.length ? Math.min(...plan.windows.map((w) => w.readableFrames)) / fps : 0,
    crossReadable: plan.windows.every((w) => (bridgePlateAt(plan, w.crossFrame, fps)?.alpha ?? 0) >= 0.999),
  };
}
