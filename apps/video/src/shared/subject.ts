/**
 * 發光軌跡與鏡頭追蹤對象的選擇（純函式）。規則（recapMap3d.ts 檔頭）：
 * - 公版（riderId null）：跟領騎人（RideEvent.leaderRiderId）；沒指定就跟主集團最前面那位。
 * - 個人版：跟車手自己。
 * - 其他車手只畫光點，不畫軌跡。
 * 例外：被追蹤的人還沒出發或軌跡已截斷時，退回主集團最前面那位，畫面不會空著；沒有任何人在路上時回 null。
 */
import { GROUP_CLUSTER_GAP_M, groupRidersByDistance } from '../toon/cameraDirector.js';

/** 領騎人 hysteresis：另一位要超前目前追蹤對象這麼多公尺，鏡頭與軌跡才換人 */
export const SUBJECT_SWITCH_M = 35;

export interface SubjectCandidate {
  id: string;
  active: boolean;
  distM: number;
}

export type SubjectReason = 'personal' | 'leader' | 'main-group-front' | 'fallback-front' | 'none';

export interface SubjectChoice {
  riderId: string | null;
  reason: SubjectReason;
}

export interface SelectSubjectInput {
  /** 個人版的車手；公版為 null */
  riderId: string | null;
  /** 公版指定的領騎人（RideEvent.leaderRiderId） */
  leaderRiderId: string | null;
  riders: readonly SubjectCandidate[];
  /** 上一格選的人：主集團最前面那位在前後互換時，超前不到 SUBJECT_SWITCH_M 就不換，避免鏡頭與軌跡來回跳 */
  previousId?: string | null;
}

/** 主集團最前面的人（集團分法與鏡頭、時間軸相同：GROUP_CLUSTER_GAP_M；leaderRiderId 有在路上時以領騎人那群為主集團） */
export function mainGroupFront(
  riders: readonly SubjectCandidate[],
  leaderRiderId: string | null,
  previousId: string | null = null,
): string | null {
  const active = riders.filter((r) => r.active);
  if (active.length === 0) return null;
  const groups = groupRidersByDistance(
    active.map((r) => ({ id: r.id, distanceM: r.distM })),
    GROUP_CLUSTER_GAP_M,
    leaderRiderId && active.some((r) => r.id === leaderRiderId) ? leaderRiderId : null,
  );
  const main = groups.find((g) => g.isMainGroup) ?? groups[0]!;
  let front = main.riders[0]!;
  for (const m of main.riders) {
    if (m.distanceM > front.distanceM || (m.distanceM === front.distanceM && m.id < front.id)) front = m;
  }
  if (previousId) {
    const prev = main.riders.find((m) => m.id === previousId);
    if (prev && front.distanceM - prev.distanceM < SUBJECT_SWITCH_M) return prev.id;
  }
  return front.id;
}

export function selectGlowSubject(input: SelectSubjectInput): SubjectChoice {
  const { riderId, leaderRiderId, riders } = input;
  const previousId = input.previousId ?? null;
  const byId = new Map(riders.map((r) => [r.id, r]));

  if (riderId !== null) {
    if (byId.get(riderId)?.active) return { riderId, reason: 'personal' };
    const id = mainGroupFront(riders, leaderRiderId, previousId);
    return id ? { riderId: id, reason: 'fallback-front' } : { riderId: null, reason: 'none' };
  }

  if (leaderRiderId !== null && byId.get(leaderRiderId)?.active) return { riderId: leaderRiderId, reason: 'leader' };
  const id = mainGroupFront(riders, leaderRiderId, previousId);
  if (id) return { riderId: id, reason: leaderRiderId !== null ? 'fallback-front' : 'main-group-front' };
  return { riderId: null, reason: 'none' };
}
