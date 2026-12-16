/**
 * 觀戰室轉播圖卡的純計算函式：
 * - 標題條里程（路線模式「距終點 N km」、自由騎「已騎 N km」，無資料回 null）
 * - 名次圖卡差距（第 1 名「領先」，其餘一律顯示公尺／公里，不換算假秒數）與前 N＋關注車手篩選
 */
import { routeProgress } from '../../../../../packages/shared/src/liveSnapshot.js';
import type { RiderGroup, RiderState, RoomSnapshot, Route, RoutePoint } from '@cgel/shared';
import type { ProfileRiderMarker } from '../god-eye/ElevationProfile.js';
import { formatDistance, type Board, type BoardRow } from './board.js';

export interface TitleDistanceInfo {
  kind: 'remaining' | 'ridden';
  prefix: '距終點' | '已騎';
  kmText: string;
  fullText: string;
}

/**
 * 計算標題條右側的里程資訊：
 * - 路線模式（有 route 且 rankingMode !== 'free'）：以領先者的 routeDistM 算「距終點 N km」；尚未有人上路線時顯示路線全長。
 * - 自由騎（無 route 或 rankingMode === 'free'）：以領先者的 riddenM 算「已騎 N km」；尚無人回報 riddenM 時回 null（不填假 0）。
 */
export function computeTitleDistance(
  route: Pick<Route, 'distanceM' | 'points'> | null,
  snapshot: RoomSnapshot | null,
): TitleDistanceInfo | null {
  const isFree = !route || snapshot?.rankingMode === 'free';
  if (isFree) {
    if (!snapshot) return null;
    const rankedWithRidden = snapshot.states
      .filter((s) => s.riddenM !== null)
      .sort((a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY));
    const lead = rankedWithRidden[0];
    if (!lead || lead.riddenM === null) return null;
    const kmText = `${(Math.max(0, lead.riddenM) / 1000).toFixed(1)} km`;
    return { kind: 'ridden', prefix: '已騎', kmText, fullText: `已騎 ${kmText}` };
  }

  const totalM = route.distanceM || route.points.at(-1)?.distM || 0;
  if (totalM <= 0) return null;
  const onRoute = snapshot?.states
    .filter((s) => routeProgress(s) !== null)
    .sort((a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY));
  const leadDistM = onRoute && onRoute.length > 0 ? (routeProgress(onRoute[0]!) ?? 0) : 0;
  const remainM = Math.max(0, totalM - leadDistM);
  const kmText = `${(remainM / 1000).toFixed(1)} km`;
  return { kind: 'remaining', prefix: '距終點', kmText, fullText: `距終點 ${kmText}` };
}

/**
 * 轉播名次圖卡右側差距：
 * - 第 1 名顯示「領先」
 * - 同團者顯示「同團」，其餘沿用 board.ts 的 formatDistance(gapToLeaderM) 顯示公尺或公里（不換算成秒數）
 */
export function broadcastRowGap(row: BoardRow): string | null {
  return row.gap === '同團' ? row.gap : formatBroadcastGap(row.state);
}

export function formatBroadcastGap(state: RiderState | null): string | null {
  if (!state || state.rank === null) return null;
  if (state.rank === 1) return '領先';
  if (state.gapToLeaderM !== null) return `+${formatDistance(state.gapToLeaderM)}`;
  return null;
}

function compareBroadcastRows(a: BoardRow, b: BoardRow): number {
  const ra = a.rank ?? Number.POSITIVE_INFINITY;
  const rb = b.rank ?? Number.POSITIVE_INFINITY;
  if (ra !== rb) return ra - rb;
  const sa = a.state ? 0 : 1;
  const sb = b.state ? 0 : 1;
  if (sa !== sb) return sa - sb;
  return a.rider.name.localeCompare(b.rider.name, 'zh-Hant');
}

/** 將 Board 各分段攤平成單一名次序列表（避免離線但有名次者排到無名次後面） */
export function flattenBoardRows(board: Board): BoardRow[] {
  const seen = new Set<string>();
  const out: BoardRow[] = [];
  for (const sec of board.sections) {
    for (const row of sec.rows) {
      if (seen.has(row.rider.id)) continue;
      seen.add(row.rider.id);
      out.push(row);
    }
  }
  return out.sort(compareBroadcastRows);
}

export interface CompactRankingItem {
  row: BoardRow;
  gapText: string | null;
  /** 與上一列之間是否跳過了其他名次（用於顯示分隔提示） */
  pinnedAfterGap: boolean;
}

export interface CompactRankingSelection {
  items: CompactRankingItem[];
  total: number;
  hiddenCount: number;
}

/**
 * 篩選轉播名次圖卡收合時要顯示的列：
 * - 橫式預設前 5 名、直式預設前 3 名（由 limit 傳入）
 * - 若正在跟隨／關注的車手（selectedRiderId 或 row.favorite）不在前 limit 名，附加在下方
 */
export function selectCompactRankingRows(
  board: Board,
  opts: { limit: number; selectedRiderId: string | null },
): CompactRankingSelection {
  const all = flattenBoardRows(board);
  const limit = Math.max(1, opts.limit);
  const top = all.slice(0, limit);
  const included = new Set(top.map((r) => r.rider.id));

  const items: CompactRankingItem[] = top.map((row) => ({
    row,
    gapText: broadcastRowGap(row),
    pinnedAfterGap: false,
  }));

  let prevIndex = top.length - 1;
  all.forEach((row, idx) => {
    if (included.has(row.rider.id)) return;
    if (row.rider.id === opts.selectedRiderId || row.favorite) {
      included.add(row.rider.id);
      items.push({
        row,
        gapText: broadcastRowGap(row),
        pinnedAfterGap: idx > prevIndex + 1,
      });
      prevIndex = idx;
    }
  });

  return {
    items,
    total: all.length,
    hiddenCount: Math.max(0, all.length - items.length),
  };
}

// ───────────────────────── 下方資訊條（剖面車手點／右側里程／集團差距條） ─────────────────────────

export interface PositionedProfileRider extends ProfileRiderMarker {
  /** 在剖面水平方向的百分比（0..100） */
  xPct: number;
  /** 在剖面垂直方向的百分比（0..100，數值越小海拔越高；無海拔時為 55） */
  yPct: number;
}

const PROFILE_H = 120;
const PROFILE_PAD_TOP = 8;
const PROFILE_PAD_BOTTOM = 4;

/**
 * 計算路線模式下所有在路線上車手在坡度剖面上的位置點：
 * - 只納入 routeDistM !== null 的車手（不在路線上不捏造里程）
 * - 正在關注的車手（focusedRiderId）標記 focused: true 並排在陣列最後（繪在最上層放大顯示）
 */
export function computeProfileRiderDots(
  points: readonly RoutePoint[],
  snapshot: RoomSnapshot | null,
  focusedRiderId: string | null,
): PositionedProfileRider[] {
  if (!snapshot || points.length < 2) return [];
  const start = points[0]!.distM;
  const total = Math.max(1, points.at(-1)!.distM - start);
  const withEle = points.filter((p): p is RoutePoint & { eleM: number } => p.eleM !== null);
  let minEle = Infinity;
  let maxEle = -Infinity;
  for (const p of withEle) {
    if (p.eleM < minEle) minEle = p.eleM;
    if (p.eleM > maxEle) maxEle = p.eleM;
  }
  const hasEle = withEle.length >= 2;
  const eleSpan = hasEle ? Math.max(50, maxEle - minEle) : 50;

  const yPctAtDist = (d: number): number => {
    if (!hasEle) return 55;
    let ele = withEle[0]!.eleM;
    if (d >= withEle.at(-1)!.distM) {
      ele = withEle.at(-1)!.eleM;
    } else if (d > withEle[0]!.distM) {
      let lo = 0;
      let hi = withEle.length - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (withEle[mid]!.distM <= d) lo = mid;
        else hi = mid;
      }
      const a = withEle[lo]!;
      const b = withEle[hi]!;
      const seg = b.distM - a.distM;
      ele = seg > 0 ? a.eleM + ((d - a.distM) / seg) * (b.eleM - a.eleM) : a.eleM;
    }
    const ySvg =
      PROFILE_PAD_TOP + (1 - (ele - minEle) / eleSpan) * (PROFILE_H - PROFILE_PAD_TOP - PROFILE_PAD_BOTTOM);
    return (ySvg / PROFILE_H) * 100;
  };

  const riderMap = new Map(snapshot.riders.map((r) => [r.id, r]));
  const dots: { rank: number; dot: PositionedProfileRider }[] = [];
  for (const st of snapshot.states) {
    const progress = routeProgress(st);
    if (progress === null) continue;
    const rider = riderMap.get(st.riderId);
    if (!rider) continue;
    const clamped = Math.min(start + total, Math.max(start, progress));
    const xPct = ((clamped - start) / total) * 100;
    const focused = rider.id === focusedRiderId;
    dots.push({
      rank: st.rank ?? Number.POSITIVE_INFINITY,
      dot: {
        id: rider.id,
        name: rider.name,
        color: rider.color,
        distM: clamped,
        xPct,
        yPct: yPctAtDist(clamped),
        focused,
        online: st.online,
      },
    });
  }

  // 非關注且名次較後面的先畫，名次前面與正在關注的後畫（疊在最上層）
  dots.sort((a, b) => {
    if (a.dot.focused !== b.dot.focused) return a.dot.focused ? 1 : -1;
    return b.rank - a.rank;
  });

  return dots.map((x) => x.dot);
}

export interface ProfileDistanceReadout {
  /** 關注車手（無則領先者）的名字；尚無人上路線為 null */
  subjectName: string | null;
  subjectColor: string | null;
  isFocused: boolean;
  /** 例如 "12.3"，尚無人上路線為 null */
  currentKmText: string | null;
  currentM: number | null;
  offRoute?: boolean;
  /** 例如 "45.0" */
  totalKmText: string;
}

/**
 * 計算剖面條右側的「關注車手（沒有就領先者）的里程 / 總長」。
 */
export function computeProfileDistanceReadout(
  route: Pick<Route, 'distanceM' | 'points'>,
  snapshot: RoomSnapshot | null,
  focusedRiderId: string | null,
): ProfileDistanceReadout {
  const totalM = route.distanceM || route.points.at(-1)?.distM || 0;
  const totalKmText = (Math.max(0, totalM) / 1000).toFixed(1);
  if (!snapshot) {
    return { subjectName: null, subjectColor: null, isFocused: false, currentKmText: null, currentM: null, totalKmText };
  }

  const ranked = snapshot.states.filter(s => routeProgress(s) !== null);
  const focus = ranked.find(s => s.riderId === focusedRiderId);
  const subject = focus ?? ranked.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity))[0];
  if (subject) {
    const rider = snapshot.riders.find(r => r.id === subject.riderId);
    const currentM = routeProgress(subject)!;
    return {
      subjectName: rider?.name ?? null,
      subjectColor: rider?.color ?? null,
      isFocused: Boolean(focus),
      ...(subject.routeDistM === null ? { offRoute: true } : {}),
      currentM,
      currentKmText: (Math.max(0, currentM) / 1000).toFixed(1),
      totalKmText,
    };
  }

  return { subjectName: null, subjectColor: null, isFocused: false, currentKmText: null, currentM: null, totalKmText };
}

export interface GroupGapEntry {
  group: RiderGroup;
  id: string;
  label: string;
  count: number;
  names: string[];
  overflowCount: number;
  leadColor: string | null;
  /** 與前一個集團的距離（例如 "350 m"、"1.2 km"）；第一個集團為 null */
  gapToAheadText: string | null;
}

export type GroupGapBarModel =
  | { kind: 'empty' }
  | { kind: 'single'; message: '全員同一集團'; entry: GroupGapEntry }
  | { kind: 'multi'; entries: GroupGapEntry[] };

/**
 * 建立自由騎（或無路線）底部的集團差距條資料：
 * - 只有 1 個集團時回傳 kind: 'single' 與 message: '全員同一集團'
 * - 2 個以上集團時回傳各集團名稱、人數、前幾位名字與距離差距（絕不換算成時間）
 */
export function buildGroupGapBar(snapshot: RoomSnapshot | null, maxNames = 2): GroupGapBarModel {
  if (!snapshot || snapshot.groups.length === 0) return { kind: 'empty' };

  const riderMap = new Map(snapshot.riders.map((r) => [r.id, r]));
  const rankMap = new Map(snapshot.states.map((s) => [s.riderId, s.rank ?? Number.POSITIVE_INFINITY]));

  const entries: GroupGapEntry[] = snapshot.groups.map((g, idx) => {
    const sortedIds = [...g.riderIds]
      .filter((id) => riderMap.has(id))
      .sort((a, b) => (rankMap.get(a) ?? Infinity) - (rankMap.get(b) ?? Infinity));
    const names = sortedIds.slice(0, maxNames).map((id) => riderMap.get(id)!.name);
    const leadColor = sortedIds[0] ? (riderMap.get(sortedIds[0])?.color ?? null) : null;
    return {
      group: g,
      id: g.id,
      label: g.label,
      count: sortedIds.length || g.riderIds.length,
      names,
      overflowCount: Math.max(0, (sortedIds.length || g.riderIds.length) - names.length),
      leadColor,
      gapToAheadText: idx === 0 ? null : formatDistance(g.gapToAheadM),
    };
  });

  if (entries.length === 1) {
    return { kind: 'single', message: '全員同一集團', entry: entries[0]! };
  }
  return { kind: 'multi', entries };
}

export type ProfileZoom = '全程' | '50 km' | '10 km';

export function nextProfileZoom(zoom: ProfileZoom): ProfileZoom {
  if (zoom === '全程') return '50 km';
  return zoom === '50 km' ? '10 km' : '全程';
}

export function profileWindow(zoom: ProfileZoom, firstM: number, lastM: number, centerM: number | null) {
  const length = zoom === '50 km' ? 50_000 : 10_000;
  if (zoom === '全程' || lastM - firstM <= length) return { start: firstM, end: lastM };
  const start = Math.max(firstM, Math.min((centerM ?? firstM) - length / 2, lastM - length));
  return { start, end: start + length };
}
