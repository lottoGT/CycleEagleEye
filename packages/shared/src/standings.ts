/**
 * 房間快照的純計算：活動狀態、排名、與領先者差距、上下線、分組、隱私遮蔽。
 * server 每次廣播前呼叫，前端也可以用同一套規則（例如本機補算 online）。
 */
import type { EventStatus, RankingMode, Rider, RiderGroup, RiderState, RoomSnapshot, TelemetrySource } from './schemas.js';
import { RIDER_OFFLINE_AFTER_MS } from './api.js';
import { computeGeoGroups, computeGroups } from './groups.js';

/** startsAt 前是 scheduled，之間是 live，endsAt（含）之後是 ended */
export function eventStatusAt(startsAt: number, endsAt: number, now: number): EventStatus {
  if (now >= endsAt) return 'ended';
  if (now >= startsAt) return 'live';
  return 'scheduled';
}

/** 低於這個速度不換算時間差（停車時算出來的秒數沒有意義） */
export const MIN_SPEED_FOR_TIME_GAP_MPS = 2;

/** 一位車手最新一筆處理過的定位；rank、差距、分組、online 由 computeStandings 補上 */
export interface LatestRiderState {
  riderId: string;
  lat: number;
  lng: number;
  eleM: number | null;
  headingDeg: number | null;
  speedKph: number | null;
  routeDistM: number | null;
  riddenM: number | null;
  hrBpm: number | null;
  powerW: number | null;
  powerEstimated: boolean;
  wPerKg: number | null;
  source: TelemetrySource;
  lastSeenAt: number;
  /** 最後一次心跳的時間；只用來判斷在線，不代表位置更新 */
  aliveAt?: number;
}

export interface Standings {
  states: RiderState[];
  groups: RiderGroup[];
}

/**
 * 排名：
 * - route 模式：有路線里程的車手（含離線者的最後位置）依 routeDistM 由大到小，1 起算；沒有里程的排名為 null。
 * - free 模式：有累計里程的車手依 riddenM 由大到小，1 起算；riddenM 為 null 的不排名。
 * 分組：
 * - 只算在線的車手，離線車手 groupId 為 null，避免停在路邊的人變成一個「落後集團」。
 * - route 模式依路線里程分組（computeGroups）；free 模式依彼此直線距離分組（computeGeoGroups）。
 * states 依排名排序，沒有排名的排在最後。
 */
export function computeStandings(
  latest: readonly LatestRiderState[],
  now: number,
  mode: RankingMode = 'route',
): Standings {
  const withOnline = latest.map(({ aliveAt, ...s }) => ({
    ...s,
    online: now - Math.max(s.lastSeenAt, aliveAt ?? 0) <= RIDER_OFFLINE_AFTER_MS,
  }));

  const metricOf = (s: { routeDistM: number | null; riddenM: number | null }) =>
    mode === 'free' ? s.riddenM : s.routeDistM;

  const ranked = withOnline
    .filter((s) => metricOf(s) !== null)
    .sort((a, b) => (metricOf(b) as number) - (metricOf(a) as number) || a.riderId.localeCompare(b.riderId));
  const unranked = withOnline.filter((s) => metricOf(s) === null);
  const leaderDist = ranked[0] ? (metricOf(ranked[0]) as number) : null;

  const groups =
    mode === 'free'
      ? computeGeoGroups(
          withOnline
            .filter((s) => s.online)
            .map((s) => ({ riderId: s.riderId, lat: s.lat, lng: s.lng, riddenM: s.riddenM })),
        )
      : computeGroups(
          ranked
            .filter((s) => s.online)
            .map((s) => ({ riderId: s.riderId, routeDistM: s.routeDistM as number })),
        );

  const groupOf = new Map<string, string>();
  for (const g of groups) for (const id of g.riderIds) groupOf.set(id, g.id);

  const states: RiderState[] = [];
  ranked.forEach((s, i) => {
    const gapM = Math.max(0, (leaderDist as number) - (metricOf(s) as number));
    const speedMps = s.speedKph === null ? 0 : s.speedKph / 3.6;
    states.push({
      ...s,
      rank: i + 1,
      gapToLeaderM: Math.round(gapM * 10) / 10,
      gapToLeaderS:
        gapM === 0 ? 0 : speedMps >= MIN_SPEED_FOR_TIME_GAP_MPS ? Math.round(gapM / speedMps) : null,
      groupId: groupOf.get(s.riderId) ?? null,
    });
  });
  for (const s of unranked) {
    states.push({
      ...s,
      rank: null,
      gapToLeaderM: null,
      gapToLeaderS: null,
      groupId: groupOf.get(s.riderId) ?? null,
    });
  }
  return { states, groups };
}

/**
 * 隱私：依 shareHeartRate 與 sharePower 分開遮蔽；不公開的項目對其他連線（含觀戰者、其他車手、主辦人）都是 null。
 * viewerRiderId 是這條連線的車手本人（觀戰者與主辦人傳 null），本人看得到自己的數據。
 */
export function redactSnapshotFor(snapshot: RoomSnapshot, viewerRiderId: string | null): RoomSnapshot {
  const rules = new Map<string, { hideHr: boolean; hidePower: boolean }>();
  for (const r of snapshot.riders) {
    if (r.id === viewerRiderId) continue;
    const hideHr = !r.shareHeartRate;
    const hidePower = !r.sharePower;
    if (hideHr || hidePower) rules.set(r.id, { hideHr, hidePower });
  }
  if (rules.size === 0) return snapshot;
  return {
    ...snapshot,
    states: snapshot.states.map((s) => {
      const rule = rules.get(s.riderId);
      if (!rule) return s;
      return {
        ...s,
        ...(rule.hideHr ? { hrBpm: null } : {}),
        ...(rule.hidePower ? { powerW: null, wPerKg: null, powerEstimated: false } : {}),
        // 迴轉跟著心率、功率：兩者任一不公開就不送（等同舊的 shareMetrics false）
        ...(rule.hideHr || rule.hidePower ? { cadenceRpm: null } : {}),
      };
    }),
  };
}

export function buildSnapshot(args: {
  eventId: string;
  startsAt: number;
  endsAt: number;
  riders: readonly Rider[];
  latest: readonly LatestRiderState[];
  now: number;
  rankingMode?: RankingMode;
}): RoomSnapshot {
  const rankingMode = args.rankingMode ?? 'route';
  const { states, groups } = computeStandings(args.latest, args.now, rankingMode);
  return {
    eventId: args.eventId,
    status: eventStatusAt(args.startsAt, args.endsAt, args.now),
    serverTime: args.now,
    endsAt: args.endsAt,
    riders: [...args.riders],
    supportVehicles: [],
    states,
    groups,
    rankingMode,
  };
}
