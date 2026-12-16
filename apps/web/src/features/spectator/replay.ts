/**
 * 重播（類似 Relive）：把收到的房間快照降採樣存成軌跡，活動結束後可以從頭播放。
 *
 * 資料來源：伺服器目前不保存遙測歷史，所以先由「這個瀏覽器」在觀戰時自己記錄，存在 localStorage。
 * 沒在線上看過的人沒有重播；伺服器之後提供歷史軌跡 API 時，回傳同樣的 ReplayLog 格式即可直接換掉來源。
 *
 * 重播時只有位置、里程、由里程推算的平均時速；心率與功率沒有記錄，一律 null（不造假）。
 */
import { computeStandings, replayFrameFromSnapshot, replayRankingModeAt, REPLAY_SAMPLE_MS, type LatestRiderState, type ReplayFrame, type ReplayLog, type RoomSnapshot } from '@cgel/shared';
export type { ReplayPoint, ReplayFrame, ReplayLog } from '@cgel/shared';
export { REPLAY_SAMPLE_MS } from '@cgel/shared';
import { regroupSnapshot } from './regroup.js';

/** 超過就把解析度減半（每兩筆留一筆），避免 localStorage 爆掉 */
export const REPLAY_MAX_FRAMES = 3000;
/** 前後兩筆相距太久（例如中間沒在看）就不內插，避免光點橫越地圖 */
export const REPLAY_MAX_INTERP_MS = 60_000;

export function emptyLog(eventId: string): ReplayLog {
  return { version: 1, eventId, frames: [] };
}

/** 加入一份快照；太密就略過。回傳是否有新增（呼叫端據此決定要不要存檔） */
export function recordSnapshot(log: ReplayLog, snap: RoomSnapshot, minIntervalMs = REPLAY_SAMPLE_MS): boolean {
  if (snap.eventId !== log.eventId) return false;
  const last = log.frames.at(-1);
  if (last && snap.serverTime - last.t < minIntervalMs) return false;
  const frame = replayFrameFromSnapshot(snap);
  if (!frame) return false;
  log.frames.push(frame);
  if (log.frames.length > REPLAY_MAX_FRAMES) log.frames = log.frames.filter((_, i) => i % 2 === 0 || i === log.frames.length - 1);
  return true;
}

export function replayRange(log: ReplayLog): { start: number; end: number } | null {
  if (log.frames.length < 2) return null;
  return { start: log.frames[0]!.t, end: log.frames.at(-1)!.t };
}

/** 最後一筆 t <= time 的索引；time 早於第一筆時為 -1 */
function frameIndexAt(frames: readonly ReplayFrame[], time: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.t <= time) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

export interface ReplayPosition {
  riderId: string;
  lat: number;
  lng: number;
  routeDistM: number | null;
  /** 由前後兩筆的里程差推算；算不出來為 null */
  speedKph: number | null;
}

/** 某個時間點每位車手的位置（前後兩筆之間線性內插） */
export function positionsAt(log: ReplayLog, time: number): ReplayPosition[] {
  const frames = log.frames;
  const i = frameIndexAt(frames, time);
  if (i < 0) return [];
  const a = frames[i]!;
  const b = frames[i + 1];
  const nextOf = new Map((b && b.t - a.t <= REPLAY_MAX_INTERP_MS ? b.p : []).map((q) => [q[0], q]));
  return a.p.map(([id, lat, lng, dist]) => {
    const n = nextOf.get(id);
    if (!n || !b) return { riderId: id, lat, lng, routeDistM: dist, speedKph: null };
    const k = Math.min(1, Math.max(0, (time - a.t) / (b.t - a.t)));
    const nd = n[3];
    const speedKph = dist !== null && nd !== null && nd >= dist ? ((nd - dist) / ((b.t - a.t) / 1000)) * 3.6 : null;
    return {
      riderId: id,
      lat: lat + (n[1] - lat) * k,
      lng: lng + (n[2] - lng) * k,
      routeDistM: dist !== null && nd !== null ? dist + (nd - dist) * k : dist,
      speedKph: speedKph === null ? null : Math.round(speedKph * 10) / 10,
    };
  });
}

/**
 * 某個時間點的房間快照：排名、差距、集團都用和直播一樣的規則重算（集團用觀戰室的門檻）。
 * riders 取自目前的快照（名字、頭像、顏色）。
 */
export function replaySnapshot(base: RoomSnapshot, log: ReplayLog, time: number): RoomSnapshot {
  const known = new Set(base.riders.map((r) => r.id));
  const latest: LatestRiderState[] = positionsAt(log, time)
    .filter((p) => known.has(p.riderId))
    .map((p) => ({
      riderId: p.riderId,
      lat: p.lat,
      lng: p.lng,
      eleM: null,
      headingDeg: null,
      speedKph: p.speedKph,
      routeDistM: p.routeDistM,
      // 重播影格只記位置與路線里程，不記 riddenM；不可造假
      riddenM: null,
      hrBpm: null,
      powerW: null,
      powerEstimated: false,
      wPerKg: null,
      source: 'phone',
      lastSeenAt: time,
    }));
  const rankingMode = replayRankingModeAt(latest, base.rankingMode);
  const { states, groups } = computeStandings(latest, time, rankingMode);
  return regroupSnapshot({ ...base, status: 'live', serverTime: time, states, groups, rankingMode });
}

// ───────────────────────── 存檔 ─────────────────────────

export type ReplayStore = Pick<Storage, 'getItem' | 'setItem'>;
export const replayKey = (eventId: string) => `cgel.watch.replay.${eventId}`;

function defaultStore(): ReplayStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadReplay(eventId: string, store: ReplayStore | null = defaultStore()): ReplayLog {
  try {
    const raw = JSON.parse(store?.getItem(replayKey(eventId)) ?? 'null') as Partial<ReplayLog> | null;
    if (raw && raw.version === 1 && raw.eventId === eventId && Array.isArray(raw.frames)) {
      return { version: 1, eventId, frames: raw.frames.filter((f) => typeof f?.t === 'number' && Array.isArray(f.p)) };
    }
  } catch {
    /* 壞掉就重來 */
  }
  return emptyLog(eventId);
}

/** 存不下（空間滿、私密瀏覽）時回 false；重播只在這次頁面有效 */
export function saveReplay(log: ReplayLog, store: ReplayStore | null = defaultStore()): boolean {
  try {
    store?.setItem(replayKey(log.eventId), JSON.stringify(log));
    return store !== null;
  } catch {
    return false;
  }
}
