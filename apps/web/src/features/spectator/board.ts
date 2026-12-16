/**
 * 觀戰室排名面板的純邏輯：把房間快照整理成要顯示的列與集團分段，以及各種數字的格式化。
 * 不依賴 DOM，也不捏造任何值：沒有的欄位就是 null，畫面就不顯示。
 */
import { signalText } from './liveState.js';
import type { RankingMode, Rider, RiderGroup, RiderState, RoomSnapshot } from '@cgel/shared';

export interface BoardRow {
  rider: Rider;
  /** 還沒回報過位置時為 null */
  state: RiderState | null;
  rank: number | null;
  online: boolean;
  signal?: string | null;
  /** 這位車手是否已按「完成約騎」 */
  finished: boolean;
  /** 這位車手是否偏離領騎人過遠而暫停追蹤 */
  trackingPaused: boolean;
  /** 「領先」「+0:42」「+120 m」；沒有資料為 null */
  gap: string | null;
  /** free 模式下的累計騎乘距離（公尺）；沒有資料為 null */
  riddenM: number | null;
  speedKph: number | null;
  hrBpm: number | null;
  powerW: number | null;
  powerEstimated: boolean;
  wPerKg: number | null;
  cadenceRpm: number | null;
  /** 補給團隊要特別留意的標記：solo = 第一名單獨一團、last = 末車 */
  tags: RowTag[];
  /** 觀眾自己加的關注 */
  favorite: boolean;
}

export interface CompactMetricItem {
  key: 'speed' | 'power' | 'hr' | 'cadence';
  value: string;
  unit: string;
  estimated: boolean;
  /** 純文字格式，如 "32.4 km/h"、"240 W 估"、"156 bpm"、"88 rpm" */
  text: string;
}

function speedAndPower(
  row: Pick<BoardRow, 'speedKph' | 'powerW' | 'powerEstimated'>,
  display: 'map' | 'board',
): CompactMetricItem[] {
  const items: CompactMetricItem[] = [];
  if (row.speedKph !== null && Number.isFinite(row.speedKph)) {
    const speed = row.speedKph.toFixed(1);
    const value = display === 'map' ? speed.replace(/\.0$/, '') : speed;
    items.push({ key: 'speed', value, unit: 'km/h', estimated: false, text: `${value} km/h` });
  }
  if (row.powerW !== null && Number.isFinite(row.powerW)) {
    const value = String(Math.round(row.powerW));
    const estimated = Boolean(row.powerEstimated);
    items.push({
      key: 'power',
      value,
      unit: 'W',
      estimated,
      text: estimated ? `${value} W 估` : `${value} W`,
    });
  }
  return items;
}

/**
 * 名次板精簡列（車手名字下方固定一行）的指標格式化：
 * 順序固定為時速 → 功率（估算值保留「估」）→ 心率 → 迴轉。
 * 值為 null 或非有限數時省略該項，絕不填 0 或假值。
 */
export function formatCompactMetrics(
  row: Pick<BoardRow, 'speedKph' | 'powerW' | 'powerEstimated' | 'hrBpm' | 'cadenceRpm'>,
): CompactMetricItem[] {
  const items = speedAndPower(row, 'board');
  if (row.hrBpm !== null && Number.isFinite(row.hrBpm)) {
    const value = String(Math.round(row.hrBpm));
    items.push({ key: 'hr', value, unit: 'bpm', estimated: false, text: `${value} bpm` });
  }
  if (row.cadenceRpm !== null && Number.isFinite(row.cadenceRpm)) {
    const value = String(Math.round(row.cadenceRpm));
    items.push({ key: 'cadence', value, unit: 'rpm', estimated: false, text: `${value} rpm` });
  }
  return items;
}

export type RowTag = 'solo' | 'last';
export const ROW_TAG_LABELS: Record<RowTag, string> = { solo: '單飛', last: '末車' };

export interface BoardSection {
  /** 集團分段時是該集團；不分段或「其他」分段為 null */
  group: RiderGroup | null;
  /** 分段標題；不分段時為 null */
  title: string | null;
  /** 與前一個集團的距離（「+350 m」）；第一個集團與其他分段為 null */
  gapToAhead: string | null;
  rows: BoardRow[];
}

export interface Board {
  /** 排名模式：route 依路線里程；free 自由騎 */
  rankingMode: RankingMode;
  /** 有兩個以上集團時才按集團分段 */
  grouped: boolean;
  sections: BoardSection[];
  total: number;
  online: number;
  /** 活動已結束：畫面不再標「離線」（大家都停止回報了） */
  ended: boolean;
  /** 觀眾關注的車手（依名次），排名面板最上方另列一段 */
  favorites: BoardRow[];
}

/** 「其他」分段：離線、不在路線上、或還沒回報位置的車手 */
export const UNGROUPED_TITLE = '未在集團中';

/** 公尺 → 「85 m」「1.2 km」「12 km」 */
export function formatDistance(m: number): string {
  const v = Math.max(0, m);
  if (v < 1000) return `${Math.round(v)} m`;
  const km = v / 1000;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

/** 秒 → 「42 s」「1:05」「1:02:03」 */
export function formatGapSeconds(s: number): string {
  const v = Math.max(0, Math.round(s));
  if (v < 60) return `${v} s`;
  const h = Math.floor(v / 3600);
  const m = Math.floor((v % 3600) / 60);
  const sec = String(v % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** 與領先者的差距：第一名顯示「領先」；有時間差用時間，否則用距離 */
export function formatGapToLeader(state: RiderState | null): string | null {
  if (!state || state.rank === null) return null;
  if (state.rank === 1) return '領先';
  if (state.gapToLeaderS !== null && state.gapToLeaderS > 0) return `+${formatGapSeconds(state.gapToLeaderS)}`;
  if (state.gapToLeaderM !== null) return `+${formatDistance(state.gapToLeaderM)}`;
  return null;
}

/** 經過時間「1:23:45」「12:05」 */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * 離線、已完成、暫停追蹤或活動已結束時，速度、心率、功率是停在最後一筆的舊值，不再顯示（名次與差距保留）。
 */
function hasLiveMetrics(rider: Rider, state: RiderState | null, ended: boolean): boolean {
  return state !== null && state.online && !ended && rider.finishedAt == null && !state.trackingPaused;
}

/** 地圖標籤保留姓名，另起一行放即時數據；整數時速省略小數以縮短標籤。 */
export function formatRiderLabel(rider: Rider, state: RiderState, ended: boolean, now = state.lastSeenAt) {
  const name = rider.name;
  const signal = !ended && rider.finishedAt == null && !state.trackingPaused && signalText(state.lastSeenAt, now);
  if (signal) return { name, signal, metrics: [], speedKph: null, text: `${name}\n${signal}\n— km/h · — W` };
  if (!hasLiveMetrics(rider, state, ended)) return { name, metrics: [], speedKph: null, text: name };
  const metrics = speedAndPower(
    { speedKph: state.speedKph, powerW: rider.sharePower ? state.powerW : null, powerEstimated: state.powerEstimated },
    'map',
  );
  const line = metrics.map((item) => item.text).join(' · ');
  return { name, metrics, speedKph: state.speedKph, text: line ? `${name}\n${line}` : name };
}

function toRow(rider: Rider, state: RiderState | null, ended: boolean, now: number): BoardRow {
  const finished = rider.finishedAt != null;
  const trackingPaused = Boolean(state?.trackingPaused && !finished);
  const signal = state && !ended && !finished && !trackingPaused ? signalText(state.lastSeenAt, now) : null;
  if (signal || !hasLiveMetrics(rider, state, ended)) {
    return {
      rider,
      state,
      signal,
      rank: state?.rank ?? null,
      online: state?.online ?? false,
      finished,
      trackingPaused,
      gap: formatGapToLeader(state),
      riddenM: state?.riddenM ?? null,
      speedKph: null,
      hrBpm: null,
      powerW: null,
      powerEstimated: false,
      wPerKg: null,
      cadenceRpm: null,
      tags: [],
      favorite: false,
    };
  }
  return {
    rider,
    state,
    rank: state?.rank ?? null,
    online: state?.online ?? false,
    finished,
    trackingPaused,
    gap: formatGapToLeader(state),
    riddenM: state?.riddenM ?? null,
    speedKph: state?.speedKph ?? null,
    hrBpm: state?.hrBpm ?? null,
    powerW: state?.powerW ?? null,
    powerEstimated: state?.powerW != null && state.powerEstimated,
    wPerKg: state?.wPerKg ?? null,
    cadenceRpm: state?.cadenceRpm ?? null,
    tags: [],
    favorite: false,
  };
}

/** 有名次的依名次，沒有名次的：有位置的在前，再依名字 */
function compareRows(a: BoardRow, b: BoardRow): number {
  const ra = a.rank ?? Number.POSITIVE_INFINITY;
  const rb = b.rank ?? Number.POSITIVE_INFINITY;
  if (ra !== rb) return ra - rb;
  const sa = a.state ? 0 : 1;
  const sb = b.state ? 0 : 1;
  if (sa !== sb) return sa - sb;
  return a.rider.name.localeCompare(b.rider.name, 'zh-Hant');
}

export function buildBoard(
  snapshot: RoomSnapshot | null,
  opts: { ended?: boolean; favorites?: ReadonlySet<string> } = {},
): Board {
  const ended = opts.ended ?? snapshot?.status === 'ended';
  if (!snapshot) return { rankingMode: 'route', grouped: false, sections: [], total: 0, online: 0, ended: false, favorites: [] };
  const states = new Map(snapshot.states.map((s) => [s.riderId, s]));
  const riders = new Map(snapshot.riders.map((r) => [r.id, r]));
  const fav = opts.favorites ?? new Set<string>();
  const rows = snapshot.riders
    .map((r) => ({ ...toRow(r, states.get(r.id) ?? null, ended, snapshot.serverTime), favorite: fav.has(r.id) }))
    .sort(compareRows);
  const online = rows.filter((r) => r.online && !r.trackingPaused && !r.finished).length;

  // 補給留意：第一名單獨一團（領先集團只有他）、末車（在線且未完成、未暫停追蹤且有名次的最後一位）
  if (!ended) {
    const lead = snapshot.groups[0];
    // 同一份穩定集團同時驅動名次、集團戰況和導播，避免用各自起算的累積里程誤判。
    const leader = rows.find(r => r.rank === 1);
    const peers = new Set(snapshot.groups.find(g => leader && g.riderIds.includes(leader.rider.id))?.riderIds);
    for (const row of rows) {
      if (row.rank !== 1 && row.online && !row.finished && !row.trackingPaused && peers.has(row.rider.id)) {
        row.gap = '同團';
      }
    }
    if (snapshot.groups.length >= 2 && lead && lead.riderIds.length === 1) {
      const r = rows.find((x) => x.rider.id === lead.riderIds[0]);
      if (r && r.rank === 1) r.tags.push('solo');
    }
    const rankedOnline = rows.filter((r) => r.online && !r.trackingPaused && !r.finished && r.rank !== null);
    const tail = rankedOnline.at(-1);
    if (rankedOnline.length >= 2 && tail && !peers.has(tail.rider.id)) tail.tags.push('last');
  }
  const favorites = rows.filter((r) => r.favorite);

  if (snapshot.groups.length < 2) {
    return {
      rankingMode: snapshot.rankingMode,
      grouped: false,
      sections: [{ group: null, title: null, gapToAhead: null, rows }],
      total: rows.length,
      online,
      ended,
      favorites,
    };
  }

  const rowOf = new Map(rows.map((r) => [r.rider.id, r]));
  const placed = new Set<string>();
  const sections: BoardSection[] = snapshot.groups.map((g, i) => {
    const members = g.riderIds
      .filter((id) => riders.has(id))
      .map((id) => rowOf.get(id) as BoardRow)
      .sort(compareRows);
    for (const m of members) placed.add(m.rider.id);
    return {
      group: g,
      title: g.label,
      gapToAhead: i === 0 ? null : `+${formatDistance(g.gapToAheadM)}`,
      rows: members,
    };
  });
  const rest = rows.filter((r) => !placed.has(r.rider.id));
  if (rest.length > 0) sections.push({ group: null, title: UNGROUPED_TITLE, gapToAhead: null, rows: rest });
  return { rankingMode: snapshot.rankingMode, grouped: true, sections, total: rows.length, online, ended, favorites };
}
