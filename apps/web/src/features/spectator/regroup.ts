/** 重播沒有即時分組歷史，依當下影格重算。直播直接使用伺服器集團。 */
import { computeGeoGroups, computeGroups, type RoomSnapshot } from '@cgel/shared';

/** 觀戰畫面的集團分裂門檻（公尺）。使用者 2026-11-21 決定先試 100 m */
export const SPECTATOR_GROUP_GAP_M = 100;

/** 依同樣的規則以 gapM 重新分組，並更新每位車手的 groupId（route 依路線里程，free 依地理距離） */
export function regroupSnapshot(snapshot: RoomSnapshot, gapM: number = SPECTATOR_GROUP_GAP_M): RoomSnapshot {
  const groups =
    snapshot.rankingMode === 'free'
      ? computeGeoGroups(
          snapshot.states
            .filter((s) => s.online && !s.trackingPaused)
            .map((s) => ({ riderId: s.riderId, lat: s.lat, lng: s.lng, riddenM: s.riddenM })),
          gapM,
        )
      : computeGroups(
          snapshot.states
            .filter((s) => s.online && !s.trackingPaused && s.routeDistM !== null)
            .map((s) => ({ riderId: s.riderId, routeDistM: s.routeDistM as number })),
          gapM,
        );
  const groupOf = new Map<string, string>();
  for (const g of groups) for (const id of g.riderIds) groupOf.set(id, g.id);
  return {
    ...snapshot,
    groups,
    states: snapshot.states.map((s) => ({ ...s, groupId: s.trackingPaused ? null : (groupOf.get(s.riderId) ?? null) })),
  };
}
