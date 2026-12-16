/**
 * 自動導播：決定鏡頭現在要看哪個集團。純函式，不依賴 Cesium 或時鐘，呼叫端傳入 now。
 *
 * 節奏：跟領先集團 LEAD_DWELL_MS，再切到其他集團之一 OTHER_DWELL_MS，然後回領先集團；
 * 其他集團輪流（第 2、3、…、最後一組，再從第 2 組開始）。只有一個集團時一直跟它。
 *
 * 集團的 id（g1、g2…）每份快照都可能重排，所以「正在看的那個非領先集團」以成員比對：
 * 取與上一次成員重疊最多的集團；完全找不到（併回領先集團或散掉）就提早回到領先集團。
 */
import type { RiderGroup } from '@cgel/shared';

/** 跟領先集團的時間；之後使用者會調整 */
export const LEAD_DWELL_MS = 25_000;
/** 每次切到其他集團的時間 */
export const OTHER_DWELL_MS = 10_000;

export interface DirectorTiming {
  leadDwellMs: number;
  otherDwellMs: number;
}

export const DEFAULT_TIMING: DirectorTiming = { leadDwellMs: LEAD_DWELL_MS, otherDwellMs: OTHER_DWELL_MS };

export interface DirectorState {
  phase: 'lead' | 'other';
  phaseStartedAt: number;
  /** 下一次要切去的非領先集團序號（從 0 起算，對應 groups[1 + n]） */
  nextOther: number;
  /** phase 為 other 時，正在看的集團成員 */
  watching: readonly string[];
}

export interface DirectorShot {
  /** 鏡頭要框住的車手 */
  riderIds: string[];
  /** 畫面上的標示，例如「領先集團」 */
  label: string;
  /** 這一刻看的是第幾個集團（0 = 最前面） */
  groupIndex: number;
}

export function initialDirector(now: number): DirectorState {
  return { phase: 'lead', phaseStartedAt: now, nextOther: 0, watching: [] };
}

function overlap(a: readonly string[], b: readonly string[]): number {
  const set = new Set(a);
  let n = 0;
  for (const id of b) if (set.has(id)) n++;
  return n;
}

function bestMatch(groups: readonly RiderGroup[], watching: readonly string[]): number {
  let best = -1;
  let bestN = 0;
  // 不考慮第 0 組：若那群人已經併進領先集團，就等於回到領先集團
  for (let i = 1; i < groups.length; i++) {
    const n = overlap(watching, (groups[i] as RiderGroup).riderIds);
    if (n > bestN) {
      best = i;
      bestN = n;
    }
  }
  return best;
}

const shotOf = (groups: readonly RiderGroup[], i: number): DirectorShot => {
  const g = groups[i] as RiderGroup;
  return { riderIds: [...g.riderIds], label: g.label, groupIndex: i };
};

/**
 * 推進一步。回傳新狀態與這一刻的鏡頭；沒有任何集團時鏡頭為 null（呼叫端改看整條路線或所有光點）。
 */
export function stepDirector(
  state: DirectorState,
  groups: readonly RiderGroup[],
  now: number,
  timing: DirectorTiming = DEFAULT_TIMING,
): { state: DirectorState; shot: DirectorShot | null } {
  if (groups.length === 0) return { state: { ...state, phase: 'lead', phaseStartedAt: now, watching: [] }, shot: null };
  if (groups.length === 1) {
    const s = state.phase === 'lead' ? state : { ...state, phase: 'lead' as const, phaseStartedAt: now, watching: [] };
    return { state: s, shot: shotOf(groups, 0) };
  }

  const others = groups.length - 1;
  if (state.phase === 'other') {
    const i = bestMatch(groups, state.watching);
    const expired = now - state.phaseStartedAt >= timing.otherDwellMs;
    if (i < 0 || expired) {
      return { state: { ...state, phase: 'lead', phaseStartedAt: now, watching: [] }, shot: shotOf(groups, 0) };
    }
    const g = groups[i] as RiderGroup;
    return { state: { ...state, watching: [...g.riderIds] }, shot: shotOf(groups, i) };
  }

  if (now - state.phaseStartedAt < timing.leadDwellMs) return { state, shot: shotOf(groups, 0) };
  const i = 1 + (state.nextOther % others);
  const g = groups[i] as RiderGroup;
  return {
    state: { phase: 'other', phaseStartedAt: now, nextOther: (state.nextOther + 1) % others, watching: [...g.riderIds] },
    shot: shotOf(groups, i),
  };
}
