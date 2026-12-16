/**
 * 觀戰室的鏡頭模式與「鏡頭要跟誰」的解析，以及快照 → 3D 光點的轉換。純函式，不依賴 Cesium。
 *
 * 模式：
 * - auto：自動導播（director.ts 決定看哪個集團）
 * - rider：跟隨一位車手（點排名列）
 * - group：跟隨一個集團（點集團標題）；集團 id 每份快照會重排，以成員比對追蹤
 * - free：使用者拖動或縮放後，鏡頭不再自動移動
 */
import { smoothedHeadingAt, type RiderGroup, type RoomSnapshot, type RoutePoint } from '@cgel/shared';
import { liveMarkerState } from '../../../../../packages/shared/src/liveSnapshot.js';
import type { FollowOptions } from '../god-eye/cameraPose.js';
import type { ViewerRider } from '../god-eye/riderMotion.js';
import { formatRiderLabel } from './board.js';
import type { DirectorShot } from './director.js';

export type CameraMode =
  | { kind: 'auto' }
  | { kind: 'all' }
  | { kind: 'rider'; riderId: string }
  | { kind: 'group'; riderIds: readonly string[]; label: string }
  | { kind: 'free' };

export interface CameraTarget {
  /** 交給檢視器的 followIds；空陣列 = 不追蹤 */
  followIds: string[];
  /** 畫面上方的標示，例如「自動導播・領先集團」 */
  caption: string;
  /** 鏡頭焦點：跟隨一位時是他，跟集團時是集團最前面那位 */
  highlightIds: string[];
}

/** 在新快照裡找與 watching 成員重疊最多的集團；完全沒有重疊回 null */
export function matchGroup(groups: readonly RiderGroup[], watching: readonly string[]): RiderGroup | null {
  const set = new Set(watching);
  let best: RiderGroup | null = null;
  let bestN = 0;
  for (const g of groups) {
    let n = 0;
    for (const id of g.riderIds) if (set.has(id)) n++;
    if (n > bestN) {
      best = g;
      bestN = n;
    }
  }
  return best;
}

/** 快照裡有位置的車手 id（依排名） */
export function positionedIds(snapshot: RoomSnapshot | null): string[] {
  return snapshot ? snapshot.states.map((s) => s.riderId) : [];
}

export function resolveCamera(
  mode: CameraMode,
  snapshot: RoomSnapshot | null,
  autoShot: DirectorShot | null,
): CameraTarget {
  const located = new Set(positionedIds(snapshot));
  const keep = (ids: readonly string[]) => ids.filter((id) => located.has(id));

  if (mode.kind === 'rider') {
    const name = snapshot?.riders.find((r) => r.id === mode.riderId)?.name ?? '車手';
    const ids = keep([mode.riderId]);
    return { followIds: ids, caption: `跟隨・${name}`, highlightIds: ids };
  }
  if (mode.kind === 'group') {
    const g = snapshot ? matchGroup(snapshot.groups, mode.riderIds) : null;
    const ids = keep(g ? g.riderIds : mode.riderIds);
    return { followIds: ids, caption: `跟隨・${g?.label ?? mode.label}`, highlightIds: ids.slice(0, 1) };
  }
  if (mode.kind === 'free') {
    return { followIds: [], caption: '自由視角', highlightIds: [] };
  }
  if (mode.kind === 'all') {
    const ids = [...located];
    return {
      followIds: ids,
      caption: '看全部・全場',
      highlightIds: ids.slice(0, 1),
    };
  }
  if (autoShot) {
    const ids = keep(autoShot.riderIds);
    // 集團最前面那位是焦點，標籤另由 toViewerRiders 選取。
    return { followIds: ids, caption: `自動導播・${autoShot.label}`, highlightIds: ids.slice(0, 1) };
  }
  // 沒有集團（例如都離線或還沒上路線）：框住所有有位置的車手
  const ids = [...located];
  return { followIds: ids, caption: ids.length > 0 ? '自動導播・全體' : '自動導播', highlightIds: [] };
}

export interface SpectatorCameraInput {
  mode: CameraMode;
  snapshot: RoomSnapshot | null;
  directorShot: DirectorShot | null;
  replaying: boolean;
  ended: boolean;
  finish: { lat: number; lng: number } | null;
}

export interface SpectatorCameraPlan extends CameraTarget {
  /** 結束後（非重播）的終點環繞中心；非環繞時為 null */
  orbit: { lat: number; lng: number } | null;
  /**
   * 是否在 followIds 變更時走 2.4 秒高空弧線轉場。
   * 重播時關閉：從終點環繞進入重播、拖動進度條或新車手上線時都要立刻對準車手，
   * 不然在 10× 以上倍速會花好幾十秒重播時間在空中看無路線的山區。
   */
  smoothRetarget: boolean;
}

/**
 * 觀戰室要交給 3D 檢視器的完整鏡頭計畫（含終點環繞與重播全場）。
 * followIds 依 id 排序穩定順序，避免名次互換讓檢視器誤判成換目標而重設方位平滑；
 * highlightIds 仍保留名次最前面那位車手。
 */
export function resolveSpectatorCamera({
  mode,
  snapshot,
  directorShot,
  replaying,
  ended,
  finish,
}: SpectatorCameraInput): SpectatorCameraPlan {
  const orbit = ended && !replaying && mode.kind === 'auto' && finish ? { lat: finish.lat, lng: finish.lng } : null;
  if (orbit) {
    return { followIds: [], caption: '終點・空拍環繞', highlightIds: [], orbit, smoothRetarget: true };
  }
  const replayShot: DirectorShot | null =
    replaying && snapshot ? { riderIds: positionedIds(snapshot), label: '全場', groupIndex: 0 } : null;
  const base = resolveCamera(mode, snapshot, replaying ? replayShot : directorShot);
  const stableFollowIds = [...base.followIds].sort();
  if (replaying && mode.kind === 'auto') {
    return {
      followIds: stableFollowIds,
      caption: '重播・全場',
      highlightIds: base.highlightIds.slice(0, 1),
      orbit: null,
      smoothRetarget: false,
    };
  }
  return {
    followIds: stableFollowIds,
    caption: base.caption,
    highlightIds: base.highlightIds,
    orbit: null,
    smoothRetarget: !replaying,
  };
}

/**
 * 快照 → 2D／3D 共用光點。顏色就是 Rider.color（排名面板頭像框同色），離線的變暗。
 * 有路線里程時用路線的平滑方位（手機 GPS 的方向會亂跳），否則用回報的方向。
 * 只用伺服器核准到快照時間的外推位置，不在客戶端延伸到未知的隱私區。
 */
export function toViewerRiders(
  snapshot: RoomSnapshot | null,
  routePoints: readonly RoutePoint[] | null,
  labelIds: ReadonlySet<string> = new Set(),
  ended = snapshot?.status === 'ended',
): ViewerRider[] {
  if (!snapshot) return [];
  const riders = new Map(snapshot.riders.map((r) => [r.id, r]));
  const out: ViewerRider[] = [];
  for (const s of snapshot.states) {
    const r = riders.get(s.riderId);
    if (!r) continue;
    const pos = liveMarkerState(s, ended);
    const routeHeading =
      routePoints && routePoints.length >= 2 && pos.routeDistM !== null ? smoothedHeadingAt(routePoints, pos.routeDistM) : null;
    const label = formatRiderLabel(r, s, ended, snapshot.serverTime);
    // 原先只傳鏡頭焦點（集團第一位）和星號。現在 ≤ 6 個光點全標；
    // 人多時取焦點、星號和前三名。2D／3D 共用 labelProjection，優先排焦點，再往兩側避讓。
    const show = snapshot.states.length <= 6 || labelIds.has(r.id) || (s.rank !== null && s.rank <= 3);
    const spectatorLabel = show ? label : undefined;
    out.push({
      id: r.id,
      color: r.color,
      lat: pos.lat,
      lng: pos.lng,
      eleM: s.eleM,
      headingDeg: routeHeading ?? s.headingDeg,
      label: spectatorLabel?.text ?? '',
      spectatorLabel,
      online: s.online && !s.trackingPaused,
    });
  }
  return out;
}

/** 點同一位車手第二次 = 回到自動導播 */
export function toggleRider(mode: CameraMode, riderId: string): CameraMode {
  return mode.kind === 'rider' && mode.riderId === riderId ? { kind: 'auto' } : { kind: 'rider', riderId };
}

/** 點同一個集團第二次 = 回到自動導播 */
export function toggleGroup(mode: CameraMode, group: RiderGroup): CameraMode {
  if (mode.kind === 'group' && matchGroup([group], mode.riderIds)) return { kind: 'auto' };
  return { kind: 'group', riderIds: [...group.riderIds], label: group.label };
}

/** 點「看全部」第二次 = 回到自動導播 */
export function toggleAll(mode: CameraMode): CameraMode {
  return mode.kind === 'all' ? { kind: 'auto' } : { kind: 'all' };
}

/** 2D 俯視時 range 是高度，3D 為與目標的斜距。保留短邊約 500–1000 m 的前後路況。 */
export function groupFollowOptions(
  base: FollowOptions, mode: CameraMode, followIds: readonly string[], snapshot: RoomSnapshot | null,
): FollowOptions {
  if (!snapshot || !followIds.length || (mode.kind !== 'auto' && mode.kind !== 'group')) return base;
  const ids = new Set(followIds);
  let fastest = 0;
  for (const s of snapshot.states) {
    if (ids.has(s.riderId) && s.online && !s.trackingPaused) fastest = Math.max(fastest, s.speedKph ?? 0);
  }
  return { ...base, rangeM: Math.max(900, base.rangeM) + Math.min(1, fastest / 45) * 500 };
}
