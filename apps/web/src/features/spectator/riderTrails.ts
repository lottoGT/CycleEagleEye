/**
 * 觀戰室與騎乘頁共用的車手軌跡：
 * - 進入地圖時呼叫一次 API.eventReplay 取得 server 已隱私遮罩的歷史軌跡
 * - 之後每次收到即時 RoomSnapshot 把新位置接在尾端（不輪詢重抓）
 * - 活動結束時補抓一次 eventReplay 以套用終點隱私遮罩（若進入時已結束則只抓一次）
 * - 重播模式依 replayTime 裁切軌跡，並依選取／關注狀態強調對應車手
 */
import { useEffect, useMemo, useState } from 'react';
import {
  TRAIL_DEFAULT_MAX_POINTS,
  TRAIL_MOBILE_MAX_DIST_M,
  TRAIL_MOBILE_MAX_POINTS,
  appendSnapshotToTrailHistory,
  createRiderTrailBuilder,
  emptyTrailHistory,
  mergeReplayIntoTrailHistory,
  riderColorForIndex,
  trailHistoryFromReplay,
  type RankingMode,
  type ReplayLog,
  type Rider,
  type RiderTrail,
  type RiderTrailHistory,
  type RoomSnapshot,
} from '@cgel/shared';
import type { TrailEmphasis, ViewerRiderTrail } from '../god-eye/riderTrailStyle.js';
import { fetchReplay, type ReplayCredential } from './api.js';

export function trailEmphasisForRider(
  riderId: string,
  emphasizedIds: ReadonlySet<string>,
): TrailEmphasis {
  if (emphasizedIds.size === 0) return 'normal';
  return emphasizedIds.has(riderId) ? 'focused' : 'dimmed';
}

const EMPHASIS_ORDER: Record<TrailEmphasis, number> = {
  dimmed: 0,
  normal: 1,
  focused: 2,
};

/** 將組裝好的軌跡加上車手色盤顏色與強調層級，轉成 GodEyeViewer 的輸入 */
export function toViewerRiderTrails(input: {
  trails: readonly RiderTrail[];
  riders: readonly Pick<Rider, 'id' | 'color'>[];
  emphasizedIds: ReadonlySet<string>;
  enabled: boolean;
}): ViewerRiderTrail[] {
  if (!input.enabled || input.trails.length === 0) return [];
  const colorById = new Map<string, string>();
  for (let i = 0; i < input.riders.length; i++) {
    const r = input.riders[i]!;
    colorById.set(r.id, r.color || riderColorForIndex(i));
  }

  return input.trails
    .map((t, i) => ({
      riderId: t.riderId,
      color: colorById.get(t.riderId) ?? riderColorForIndex(i),
      segments: t.segments,
      emphasis: trailEmphasisForRider(t.riderId, input.emphasizedIds),
    }))
    .sort((a, b) => EMPHASIS_ORDER[a.emphasis] - EMPHASIS_ORDER[b.emphasis]);
}

export interface UseRiderTrailsOptions {
  eventId: string;
  cred: ReplayCredential;
  liveSnapshot: RoomSnapshot | null;
  replayLog?: ReplayLog;
  replayTime?: number | null;
  ended: boolean;
  rankingMode: RankingMode;
  mobile: boolean;
  riders: readonly Rider[];
  emphasizedIds: ReadonlySet<string>;
  enabled: boolean;
}

export function useRiderTrails({
  eventId,
  cred,
  liveSnapshot,
  replayLog,
  replayTime = null,
  ended,
  rankingMode,
  mobile,
  riders,
  emphasizedIds,
  enabled,
}: UseRiderTrailsOptions): {
  viewerTrails: ViewerRiderTrail[];
  trailCount: number;
} {
  const [history, setHistory] = useState<RiderTrailHistory>(() => emptyTrailHistory(eventId));
  const credKey = cred.kind === 'host' ? 'host' : `${cred.kind}:${cred.token}`;

  // 切換活動時重置軌跡歷史
  useEffect(() => {
    setHistory((prev) => (prev.eventId === eventId ? prev : emptyTrailHistory(eventId)));
  }, [eventId]);

  // 活動結束時取消尚未完成的初次載入，改以終點遮罩後的資料取代整份歷史。
  useEffect(() => {
    const ctrl = new AbortController();
    fetchReplay(eventId, cred, ctrl.signal)
      .then((log) => {
        if (ctrl.signal.aborted || log.eventId !== eventId) return;
        if (ended) setHistory(trailHistoryFromReplay(log));
        else setHistory((prev) => mergeReplayIntoTrailHistory(prev, log));
      })
      .catch(() => {
        /* 拿不到歷史時仍可用即時快照累積軌跡 */
      });
    return () => ctrl.abort();
  }, [eventId, credKey, ended]);

  // 直播快照每來一筆就接在尾端
  useEffect(() => {
    if (ended || !liveSnapshot || liveSnapshot.eventId !== eventId || liveSnapshot.status !== 'live') return;
    setHistory((prev) => {
      const base = prev.eventId === liveSnapshot.eventId ? prev : emptyTrailHistory(liveSnapshot.eventId);
      const res = appendSnapshotToTrailHistory(base, liveSnapshot);
      return res.changed ? res.history : base;
    });
  }, [liveSnapshot, eventId, ended]);

  const replayFrameCount = replayLog?.frames.length;
  const replayHistory = useMemo(
    () => (replayTime !== null && replayLog ? trailHistoryFromReplay(replayLog) : null),
    [replayTime !== null, replayLog, replayFrameCount],
  );

  const riderIdKey = riders.map((r) => r.id).join(',');
  const riderIdSet = useMemo(
    () => (riders.length > 0 ? new Set(riders.map((r) => r.id)) : null),
    [riderIdKey],
  );

  const activeHistory = replayTime !== null && replayHistory ? replayHistory : history;

  const buildTrails = useMemo(
    () =>
      createRiderTrailBuilder({
        rankingMode,
        riderIds: riderIdSet,
        maxPointsPerRider: mobile ? TRAIL_MOBILE_MAX_POINTS : TRAIL_DEFAULT_MAX_POINTS,
        maxRecentDistM: mobile ? TRAIL_MOBILE_MAX_DIST_M : null,
      }),
    [eventId, rankingMode, riderIdSet, mobile],
  );
  const builtTrails = useMemo(
    () => buildTrails(activeHistory, replayTime),
    [buildTrails, activeHistory, replayTime],
  );

  const viewerTrails = useMemo(
    () =>
      toViewerRiderTrails({
        trails: builtTrails,
        riders,
        emphasizedIds,
        enabled,
      }),
    [builtTrails, riders, emphasizedIds, enabled],
  );

  return { viewerTrails, trailCount: builtTrails.length };
}
