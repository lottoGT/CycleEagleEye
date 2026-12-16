/**
 * 3D 地圖版左上角的車手排行榜（純函式，沒有 React、沒有 three）。
 *
 * 排名：每一格依「目前沿路線的里程」排名；已抵達終點的依抵達先後排在最前（標 🏁）；終點段才列出
 * 確定未完成者，排在騎乘中車手之後。名次變動要平滑、不閃動：
 * - 里程差 < BOARD_HYSTERESIS_M（20 m）維持原順序，GPS 雜訊不會造成來回換位；
 * - 列的位置用 0.4 秒的緩動動畫（slot 為浮點的列索引），進出榜用淡入淡出。
 * Remotion 逐格獨立渲染，所以「哪一格誰在哪一列」要整段預先算好（planLeaderboard），不能靠上一格的狀態。
 *
 * 列數最多 BOARD_MAX_ROWS（4）。被跟拍對象一定要在榜上：排在榜外時，最後一列換成他，並保留真實名次。
 * 差距優先用時間差（第一名經過這位車手目前里程的時刻，到現在的時間差，`+1:23`）；
 * 第一名的軌跡算不出這個時刻時才用距離差（`−0.4 km`）。隱私：榜上沒有心率與功率。
 */
import { BOARD_MAX_ROWS } from '../shared/hudLayout.js';
import { MAP3D_FINISH_MS } from './constants.js';

/** 里程差小於這個值時維持原順序（公尺） */
export const BOARD_HYSTERESIS_M = 20;
/** 軌跡最後一點離路線終點在這個距離內，才算「抵達終點」（公尺）。資料常在終點前幾百公尺結束（GPS 停止、隱私區） */
export const BOARD_FINISH_TOLERANCE_M = 500;
/** 名次變動的位置動畫時間（秒） */
export const BOARD_ANIM_SECONDS = 0.4;
/** 排行榜最多列出的車手人數；超過時只列前 30 名並標示「共 N 人」 */
export const BOARD_MAX_LISTED_RIDERS = 30;
/** 終點畫面拉遠時，排行榜換頁每頁停留時間（秒） */
export const BOARD_PAGE_SECONDS = 2.0;
/** 換頁淡入淡出總時間（秒；頁尾淡出 0.15 s＋次頁淡入 0.15 s ≈ 0.3 s） */
export const BOARD_PAGE_FADE_SECONDS = 0.3;

/** 排行榜的列數：2 位以上車手才畫排行榜（最多 BOARD_MAX_ROWS 列）；單人活動左上是 1 顆膠囊（占 1 列高） */
export function boardRowCount(riderCount: number): number {
  return riderCount >= 2 ? Math.min(BOARD_MAX_ROWS, riderCount) : 1;
}

export interface BoardTrackPoint {
  /** 活動時間（epoch ms） */
  t: number;
  distM: number;
}

export interface BoardRider {
  id: string;
  /** 列入本格排名（含完賽者及終點段的未完成者） */
  active: boolean;
  /** 目前沿路線的里程（公尺） */
  distM: number;
  /** 抵達終點的活動時間（epoch ms）；還沒抵達為 null */
  finishedAtMs: number | null;
  incomplete?: boolean;
}

/** 抵達線往前留的距離（公尺），避免剛好差幾公尺到不了 */
export const BOARD_ARRIVAL_EPS_M = 5;

/**
 * 抵達線（里程）：資料會在真正的終點前幾百公尺結束（GPS 停止、隱私區），而且每個人停下的位置不同，
 * 所以取容差內、沒被截斷的車手都到得了的里程往前 5 m。自由騎可能過線後折返，採最遠投影。
 * 這樣「先抵達」就是先通過同一條線，不會因為某人停得早而排到前面。沒有人抵達回 null。
 */
export function finishLineOf(
  tracks: ReadonlyArray<{ points: readonly BoardTrackPoint[]; trackEndsAt: number | null }>,
  totalDistM: number,
  toleranceM = BOARD_FINISH_TOLERANCE_M,
  freeRide = false,
): number | null {
  let line: number | null = null;
  for (const t of tracks) {
    if (t.trackEndsAt !== null || !t.points.length) continue;
    const reach = freeRide
      ? t.points.reduce((max, p) => Math.max(max, p.distM), 0)
      : t.points.at(-1)!.distM;
    if (reach < totalDistM - toleranceM) continue;
    line = line === null ? reach : Math.min(line, reach);
  }
  return line === null ? null : Math.max(totalDistM - toleranceM, line - BOARD_ARRIVAL_EPS_M);
}

/**
 * 這位車手抵達的時間（活動時間 epoch ms）：第一次到達抵達線的時間；還沒到達、被截斷、或最終里程到不了抵達線（沒抵達）為 null。
 * 影片的活動時間常在軌跡最後一點之前就停住（結尾靜止的部分被剪掉），所以以「到達抵達線」判斷，不用最後一點的時間。
 */
export function finishedAtOf(
  track: { points: readonly BoardTrackPoint[]; trackEndsAt: number | null },
  finishLineM: number | null,
  nowMs: number,
): number | null {
  if (finishLineM === null || track.trackEndsAt !== null) return null;
  const last = track.points[track.points.length - 1];
  if (!last || last.distM < finishLineM) return null;
  const arrived = timeAtDistance(track.points, finishLineM) ?? last.t;
  return nowMs >= arrived ? arrived : null;
}

/**
 * 排名（回傳車手 id，第一名在前）。
 * - 已抵達的在最前，依抵達時間（同時間依 id）；
 * - 確定未完成者依里程排在最後；
 * - 騎乘中依里程由大到小，但沿用上一格的順序：後面的人要比前面的人多 hysteresisM 以上才會換位；
 * - 新出現的人先依里程插進去，再套用同樣的規則。
 */
export function rankBoard(riders: readonly BoardRider[], prevOrder: readonly string[], hysteresisM = BOARD_HYSTERESIS_M): string[] {
  const live = riders.filter((r) => r.active);
  const byId = new Map(live.map((r) => [r.id, r]));
  const finished = live
    .filter((r) => r.finishedAtMs !== null)
    .sort((a, b) => a.finishedAtMs! - b.finishedAtMs! || (a.id < b.id ? -1 : 1));
  const incomplete = live
    .filter(r => r.finishedAtMs === null && r.incomplete)
    .sort((a, b) => b.distM - a.distM || a.id.localeCompare(b.id));
  const running: string[] = prevOrder.filter((id) => {
    const r = byId.get(id);
    return r !== undefined && r.finishedAtMs === null && !r.incomplete;
  });
  const inRunning = new Set(running);
  const fresh = live
    .filter((r) => r.finishedAtMs === null && !r.incomplete && !inRunning.has(r.id))
    .sort((a, b) => b.distM - a.distM || (a.id < b.id ? -1 : 1));
  for (const r of fresh) {
    // 依里程插入到第一個比它短的人前面
    let at = running.length;
    for (let i = 0; i < running.length; i++) {
      if (byId.get(running[i]!)!.distM < r.distM) {
        at = i;
        break;
      }
    }
    running.splice(at, 0, r.id);
  }
  // 相鄰兩人：後面的比前面的多 hysteresisM 以上才換；反覆到穩定（上限 n 輪）
  for (let pass = 0; pass < running.length; pass++) {
    let swapped = false;
    for (let i = 0; i + 1 < running.length; i++) {
      const a = byId.get(running[i]!)!;
      const b = byId.get(running[i + 1]!)!;
      if (b.distM - a.distM > hysteresisM) {
        running[i] = b.id;
        running[i + 1] = a.id;
        swapped = true;
      }
    }
    if (!swapped) break;
  }
  return [...finished.map((r) => r.id), ...running, ...incomplete.map(r => r.id)];
}

export interface BoardRow {
  id: string;
  /** 真實名次（1 起算） */
  rank: number;
}

/**
 * 榜上要列的人（最多 maxRows）：前 maxRows 名；被跟拍對象排在 maxRows 名外時，最後一列換成他並保留真實名次。
 * 被跟拍對象不在榜上（不在場）時就是前 maxRows 名。
 */
export function pickBoardRows(order: readonly string[], subjectId: string | null, maxRows = BOARD_MAX_ROWS): BoardRow[] {
  const top = order.slice(0, maxRows).map((id, i) => ({ id, rank: i + 1 }));
  if (subjectId === null) return top;
  const at = order.indexOf(subjectId);
  if (at < 0 || at < maxRows) return top;
  return [...top.slice(0, maxRows - 1), { id: subjectId, rank: at + 1 }];
}

// ───────────────────────── 終點段換頁時間表與終點段延長（純函式） ─────────────────────────

export interface BoardPageSchedule {
  /** 目前頁索引（0 起算） */
  pageIndex: number;
  /** 目前頁碼（1 起算，顯示用） */
  pageNumber: number;
  /** 總頁數（≥ 1） */
  pageCount: number;
  /** 換頁淡入淡出透明度（0..1）；未進入終點換頁或只有 1 頁時永遠為 1 */
  opacity: number;
  /** 是否正處於終點換頁階段（videoSec >= finishStartSec 且 pageCount > 1） */
  pagingActive: boolean;
  /** 實際列入輪播的車手數（最多 BOARD_MAX_LISTED_RIDERS = 30） */
  listedCount: number;
  /** 總車手人數（超過 30 人時用來顯示「共 N 人」） */
  totalCount: number;
  /** 是否超過 BOARD_MAX_LISTED_RIDERS 而只列前 30 名 */
  truncated: boolean;
}

export interface BoardPageScheduleOptions {
  /** 每頁停留時間（秒），預設 BOARD_PAGE_SECONDS（2.0 s） */
  pageSec?: number;
  /** 換頁淡入淡出總時間（秒；前後各半），預設 BOARD_PAGE_FADE_SECONDS（0.3 s） */
  fadeSec?: number;
  /** 最多列入輪播人數，預設 BOARD_MAX_LISTED_RIDERS（30） */
  maxListed?: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * 終點段長度（毫秒）：確保至少能把所有排行榜頁翻完（頁數 × 每頁 2 秒），
 * 不足預設 MAP3D_FINISH_MS（8.5 秒）時維持 8.5 秒，超過（例如 25–30+ 人為 5 頁 × 2 秒 = 10 秒）則延長。
 */
export function computeMap3dFinishDurationMs(
  riderCount: number,
  rowsPerPage = BOARD_MAX_ROWS,
  opts: { baseFinishMs?: number; pageSec?: number; maxListed?: number } = {},
): number {
  const baseFinishMs = opts.baseFinishMs ?? MAP3D_FINISH_MS;
  const pageSec = Math.max(0.5, opts.pageSec ?? BOARD_PAGE_SECONDS);
  const maxListed = Math.max(1, Math.floor(opts.maxListed ?? BOARD_MAX_LISTED_RIDERS));
  const totalCount = Math.max(0, Math.floor(Number.isFinite(riderCount) ? riderCount : 0));
  const listedCount = Math.min(totalCount, maxListed);
  const pageCount = Math.max(1, Math.ceil(listedCount / Math.max(1, Math.floor(rowsPerPage))));
  if (pageCount <= 1) return baseFinishMs;
  return Math.max(baseFinishMs, Math.round(pageCount * pageSec * 1000));
}

/**
 * 排行榜換頁時間表（純函式）：
 * 輸入終點段開始時間（秒）、影片時間（秒）、人數、每頁列數，輸出目前頁碼與淡入淡出透明度。
 * - 騎乘途中（videoSec < finishStartSec）：不換頁（頁碼 1、opacity 恆為 1、pagingActive = false）；
 * - 人數 ≤ rowsPerPage（例如 6 人一頁放得下）：不換頁（1/1、opacity 恆為 1、pagingActive = false）；
 * - 終點畫面（videoSec >= finishStartSec）且一頁放不下時開始翻頁：
 *   每頁停留 BOARD_PAGE_SECONDS（2.0 秒），換頁處短暫淡出＋淡入共約 BOARD_PAGE_FADE_SECONDS（0.3 秒）；
 * - 超過 30 人時只列前 30 名，標記 truncated = true 並保留 totalCount 供標示「共 N 人」。
 */
export function computeBoardPageSchedule(
  finishStartSec: number,
  videoSec: number,
  riderCount: number,
  rowsPerPage = BOARD_MAX_ROWS,
  opts: BoardPageScheduleOptions = {},
): BoardPageSchedule {
  const totalCount = Math.max(0, Math.floor(Number.isFinite(riderCount) ? riderCount : 0));
  const maxListed = Math.max(1, Math.floor(opts.maxListed ?? BOARD_MAX_LISTED_RIDERS));
  const listedCount = Math.min(totalCount, maxListed);
  const truncated = totalCount > maxListed;
  const perPage = Math.max(1, Math.floor(rowsPerPage));
  const pageCount = Math.max(1, Math.ceil(listedCount / perPage));
  const inFinish = Number.isFinite(finishStartSec) && Number.isFinite(videoSec) && videoSec >= finishStartSec;

  if (!inFinish || pageCount <= 1) {
    return {
      pageIndex: 0,
      pageNumber: 1,
      pageCount,
      opacity: 1,
      pagingActive: false,
      listedCount,
      totalCount,
      truncated,
    };
  }

  const pageSec = Math.max(0.5, opts.pageSec ?? BOARD_PAGE_SECONDS);
  const fadeSec = Math.min(pageSec * 0.8, Math.max(0, opts.fadeSec ?? BOARD_PAGE_FADE_SECONDS));
  const halfFade = fadeSec * 0.5;
  const elapsed = Math.max(0, videoSec - finishStartSec);
  const slot = Math.floor(elapsed / pageSec);
  const pageIndex = slot % pageCount;
  const localT = elapsed - slot * pageSec;

  let opacity = 1;
  if (halfFade > 0) {
    if (localT < halfFade) {
      opacity = slot === 0 ? 1 : localT / halfFade;
    } else if (localT > pageSec - halfFade) {
      opacity = (pageSec - localT) / halfFade;
    }
  }

  return {
    pageIndex,
    pageNumber: pageIndex + 1,
    pageCount,
    opacity: clamp01(opacity),
    pagingActive: true,
    listedCount,
    totalCount,
    truncated,
  };
}

/** 依目前頁索引選出該頁要列的車手（從前 maxListed 名切片，保留真實名次 1 起算） */
export function pickBoardPageRows(
  order: readonly string[],
  pageIndex: number,
  rowsPerPage = BOARD_MAX_ROWS,
  maxListed = BOARD_MAX_LISTED_RIDERS,
): BoardRow[] {
  const perPage = Math.max(1, Math.floor(rowsPerPage));
  const listed = order.slice(0, Math.max(1, Math.floor(maxListed)));
  if (listed.length === 0) return [];
  const pageCount = Math.max(1, Math.ceil(listed.length / perPage));
  const safePage = ((Math.floor(pageIndex) % pageCount) + pageCount) % pageCount;
  const start = safePage * perPage;
  return listed.slice(start, start + perPage).map((id, i) => ({ id, rank: start + i + 1 }));
}

/**
 * 個人版主角若不在目前這一頁，回傳他的真實名次供底部固定位置顯示；
 * 主角已在目前這一頁、不在場、或非個人版（personalRiderId = null）時回傳 null。
 */
export function pickPinnedPersonalRow(
  order: readonly string[],
  pageRows: readonly BoardRow[],
  personalRiderId: string | null,
): BoardRow | null {
  if (personalRiderId === null) return null;
  if (pageRows.some((r) => r.id === personalRiderId)) return null;
  const idx = order.indexOf(personalRiderId);
  if (idx < 0) return null;
  return { id: personalRiderId, rank: idx + 1 };
}

// ───────────────────────── 差距 ─────────────────────────

/**
 * 這條軌跡第一次到達 distM 的時間（線性內插）。第一點就已經超過 distM（沒有經過的紀錄）或從未到達回 null。
 * 里程不一定單調（GPS 吸附），取第一次到達。
 */
export function timeAtDistance(points: readonly BoardTrackPoint[], distM: number): number | null {
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p.distM < distM) continue;
    if (i === 0) return p.distM === distM ? p.t : null;
    const a = points[i - 1]!;
    const span = p.distM - a.distM;
    if (span <= 0) return p.t;
    return a.t + ((distM - a.distM) / span) * (p.t - a.t);
  }
  return null;
}

export type BoardGap = { kind: 'leader' } | { kind: 'time'; ms: number } | { kind: 'distance'; m: number };

export interface GapSide {
  distM: number;
  finishedAtMs: number | null;
}

/**
 * 與第一名的差距。
 * - 兩人都已抵達：抵達時間差；
 * - 否則：第一名經過這位車手目前里程的時刻，到「現在」（已抵達的車手用他抵達的時刻）的時間差；
 * - 第一名的軌跡算不出那個時刻（沒有那段紀錄）：距離差。
 */
export function boardGap(opts: {
  leaderTrack: readonly BoardTrackPoint[];
  leader: GapSide;
  rider: GapSide;
  nowMs: number;
}): BoardGap {
  const { leader, rider, nowMs } = opts;
  if (leader.finishedAtMs !== null && rider.finishedAtMs !== null) {
    return { kind: 'time', ms: Math.max(0, rider.finishedAtMs - leader.finishedAtMs) };
  }
  if (rider.distM >= leader.distM) return { kind: 'time', ms: 0 };
  const ref = rider.finishedAtMs ?? nowMs;
  const passed = timeAtDistance(opts.leaderTrack, rider.distM);
  if (passed !== null) return { kind: 'time', ms: Math.max(0, ref - passed) };
  return { kind: 'distance', m: Math.max(0, leader.distM - rider.distM) };
}

/** `+1:23`；超過一小時 `+1:02:03` */
export function formatTimeGap(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `+${h}:${String(m).padStart(2, '0')}:${ss}` : `+${m}:${ss}`;
}

/** `−0.4 km`；不到 1 km 用公尺（`−85 m`），避免出現 −0.0 km */
export function formatDistanceGap(m: number): string {
  const v = Math.max(0, m);
  return v < 1000 ? `−${Math.round(v)} m` : `−${(v / 1000).toFixed(1)} km`;
}

export function formatBoardGap(g: BoardGap): string | null {
  if (g.kind === 'leader') return null;
  return g.kind === 'time' ? formatTimeGap(g.ms) : formatDistanceGap(g.m);
}

// ───────────────────────── 整段預先規劃 ─────────────────────────

export interface PlannedBoardRow {
  id: string;
  /** 真實名次（1 起算） */
  rank: number;
  /** 動畫中的列位置（浮點的列索引，0 = 第一列） */
  slot: number;
  opacity: number;
}

export interface PlannedBoardFrame {
  /** 這一格的完整排名（第一名在前，含不在榜上的） */
  order: string[];
  /** 目前要畫的列（含頁內正在淡出的），依 slot 由上而下 */
  rows: PlannedBoardRow[];
  /** 目前頁碼（1 起算） */
  pageNumber: number;
  /** 總頁數（≥ 1） */
  pageCount: number;
  /** 換頁淡入淡出透明度（0..1） */
  pageOpacity: number;
  /** 是否正處於終點換頁階段（只在終點畫面且 >1 頁時為 true） */
  pagingActive: boolean;
  /** 目前在場的總人數（超過 30 人時用來顯示「共 N 人」） */
  totalCount: number;
  /** 是否超過 30 人而被截斷只列前 30 名 */
  truncated: boolean;
  /** 終點換頁時，個人版主角不在目前這一頁則固定顯示其名次；騎乘段或非個人版為 null */
  pinnedRow: BoardRow | null;
}

export interface PlanBoardInput {
  fromFrame: number;
  toFrame: number;
  fps: number;
  ridersAt: (frame: number) => { riders: readonly BoardRider[]; subjectId: string | null };
  maxRows?: number;
  maxListed?: number;
  hysteresisM?: number;
  /** 個人版主角 riderId（終點換頁不在當前頁時固定顯示於底部）；公版為 null */
  personalRiderId?: string | null;
  /** 終點段開始格（達此格且 >1 頁才開始翻頁；省略時整段不翻頁） */
  finishStartFrame?: number;
  pageSec?: number;
  fadeSec?: number;
}

/**
 * 每一格的排名、換頁狀態與列位置。
 * - 騎乘途中（frame < finishStartFrame）：固定列數（最多 maxRows）、不換頁、被跟拍對象／主角固定可見（pickBoardRows）；
 * - 終點畫面（frame >= finishStartFrame）且超過 1 頁時開始計時換頁：每頁停留 2 秒、短淡入淡出 0.3 秒，
 *   跨頁在透明度歸零時直接對齊新頁位置，個人版主角不在當前頁時透過 pinnedRow 固定顯示。
 */
export function planLeaderboard(input: PlanBoardInput): PlannedBoardFrame[] {
  const { fromFrame, toFrame, fps } = input;
  const maxRows = input.maxRows ?? BOARD_MAX_ROWS;
  const maxListed = input.maxListed ?? BOARD_MAX_LISTED_RIDERS;
  const personalRiderId = input.personalRiderId ?? null;
  const finishStartFrame = input.finishStartFrame ?? toFrame;
  const finishStartSec = finishStartFrame / fps;
  const animFrames = Math.max(1, Math.round(BOARD_ANIM_SECONDS * fps));
  const alpha = 1 - Math.pow(0.05, 1 / animFrames);
  const state = new Map<string, { slot: number; opacity: number; rank: number }>();
  const out: PlannedBoardFrame[] = [];
  let order: string[] = [];
  let prevPageIndex = -1;
  let prevPagingActive = false;

  for (let f = fromFrame; f < toFrame; f++) {
    const { riders, subjectId } = input.ridersAt(f);
    order = rankBoard(riders, order, f >= finishStartFrame ? 0 : input.hysteresisM);
    const videoSec = f / fps;
    const schedule = computeBoardPageSchedule(finishStartSec, videoSec, order.length, maxRows, {
      pageSec: input.pageSec,
      fadeSec: input.fadeSec,
      maxListed,
    });
    const picked = schedule.pagingActive
      ? pickBoardPageRows(order, schedule.pageIndex, maxRows, maxListed)
      : pickBoardRows(order, personalRiderId ?? subjectId, maxRows);
    const pinnedRow = schedule.pagingActive ? pickPinnedPersonalRow(order, picked, personalRiderId) : null;
    const pickedIdx = new Map(picked.map((r, i) => [r.id, { slot: i, rank: r.rank }]));
    const pageChanged = prevPagingActive && schedule.pagingActive && prevPageIndex !== -1 && schedule.pageIndex !== prevPageIndex;
    prevPageIndex = schedule.pageIndex;
    prevPagingActive = schedule.pagingActive;

    if (pageChanged) {
      state.clear();
      for (const [id, target] of pickedIdx) {
        state.set(id, { slot: target.slot, opacity: 1, rank: target.rank });
      }
    } else {
      const first = f === fromFrame;
      for (const [id, target] of pickedIdx) {
        const st = state.get(id);
        if (!st) state.set(id, { slot: target.slot, opacity: first ? 1 : 0, rank: target.rank });
        else {
          if (st.opacity < 0.02) st.slot = target.slot;
          st.rank = target.rank;
        }
      }
      for (const [id, st] of state) {
        const target = pickedIdx.get(id);
        if (target) {
          const d = target.slot - st.slot;
          st.slot = Math.abs(d) < 0.004 ? target.slot : st.slot + d * alpha;
          st.opacity = st.opacity > 0.996 ? 1 : st.opacity + (1 - st.opacity) * alpha;
        } else {
          st.opacity += (0 - st.opacity) * alpha;
          if (st.opacity < 0.01) state.delete(id);
        }
      }
    }

    out.push({
      order: [...order],
      rows: [...state.entries()]
        .map(([id, st]) => ({ id, rank: st.rank, slot: st.slot, opacity: st.opacity }))
        .sort((a, b) => a.slot - b.slot || a.rank - b.rank),
      pageNumber: schedule.pageNumber,
      pageCount: schedule.pageCount,
      pageOpacity: schedule.opacity,
      pagingActive: schedule.pagingActive,
      totalCount: schedule.totalCount,
      truncated: schedule.truncated,
      pinnedRow,
    });
  }
  return out;
}
