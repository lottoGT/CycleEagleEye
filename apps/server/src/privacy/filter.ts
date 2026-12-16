/**
 * 車手位置隱私的純函式過濾模組（規則以 packages/shared/src/privacy.ts 檔頭註解為準）。
 *
 * - 起點：累計騎乘距離還沒超過 endpointM 前不公開（0 = 關閉）。
 * - 終點：活動結束或車手完成約騎後，拿掉最後 endpointM 的點；進行中不處理。
 * - 自訂隱私區：
 *   - 即時快照：進入區內時凍結在進區前最後一個公開位置（若從未有公開位置則隱藏），不標示原因。
 *   - 序列（重播、回顧、場景、騎乘紀錄）：拿掉落在任一區內的點。
 */
import {
  PRIVACY_ENDPOINT_DEFAULT_M,
  haversineM,
  pointAtDistance,
  type LatLng,
  type PrivacyZone,
  type ReplayFrame,
  type RideEvent,
  type Rider,
  type RoutePoint,
} from '@cgel/shared';

/**
 * 靜止時相鄰點可能反覆跳動 4–10 m，沒有速度的裝置也必須受保護。
 * 以固定參考點量淨位移，超過飄移範圍才移動參考點。範圍內只計最遠的一次，
 * 不反覆累加；慢速直行仍可逐筆更新。即時里程與無里程的重播共用。
 */
const DRIFT_SPAN_M = 25;
export interface DistanceAnchor extends LatLng {
  furthestM: number;
}

export function distanceStep(anchor: DistanceAnchor | undefined, pos: LatLng, movedM: number) {
  const next = { lat: pos.lat, lng: pos.lng, furthestM: 0 };
  if (!anchor) return { anchor: next, deltaM: 0 };
  const displacement = haversineM(anchor, pos);
  if (displacement < 3 || displacement <= anchor.furthestM) return { anchor, deltaM: 0 };
  // 上一次位移不到 3 m 的微小抖動不補算進下一個大步。
  const deltaM = displacement >= DRIFT_SPAN_M && !anchor.furthestM && movedM >= DRIFT_SPAN_M
    ? Math.min(movedM, displacement)
    : displacement - anchor.furthestM;
  return {
    anchor: displacement >= DRIFT_SPAN_M ? next : { ...anchor, furthestM: displacement },
    deltaM,
  };
}

export function effectivePrivacyEndpointM(event: Pick<RideEvent, 'privacyEndpointM'>): number {
  return event.privacyEndpointM ?? PRIVACY_ENDPOINT_DEFAULT_M;
}

export function shouldHideEnd(
  event: Pick<RideEvent, 'status'>,
  rider?: Pick<Rider, 'finishedAt'> | null,
  riderHideEnd = true,
): boolean {
  if (!riderHideEnd) return false;
  return event.status === 'ended' || rider?.finishedAt != null;
}

export interface RiderPrivacyRule {
  zones: readonly PrivacyZone[];
  hideStart: boolean;
  hideEnd: boolean;
}

export function isInPrivacyZone(pos: LatLng, zones: readonly PrivacyZone[]): boolean {
  for (const z of zones) {
    if (haversineM(pos, z) <= z.radiusM) return true;
  }
  return false;
}

export interface LivePrivacyInput<T extends LatLng> {
  /** 車手目前累計騎乘距離（公尺） */
  riddenM: number;
  /** 本次遙測對應的真實最新狀態 */
  current: T;
  /** 進區前最後一個公開狀態（還沒有公開過則為 null） */
  lastPublic: T | null;
  /** 活動起終點隱藏距離（公尺；0 = 關閉） */
  endpointM: number;
  /** 這位車手是否隱藏起點（預設 true；endpointM === 0 時無效） */
  hideStart?: boolean;
  /** 這位車手的自訂隱私區 */
  zones: readonly PrivacyZone[];
}

export interface LivePrivacyDecision<T> {
  /** 是否應該出現在給其他人看的快照 states 裡 */
  visible: boolean;
  /** 是否因位於自訂隱私區而被凍結 */
  frozen: boolean;
  /** 應送給其他人的狀態；visible 為 false 時為 null */
  publicState: T | null;
}

/**
 * 即時快照用：判斷目前這一筆位置要不要公開、若在隱私區內要凍結在哪一個公開位置。
 */
export function evaluateLivePrivacy<T extends LatLng>(input: LivePrivacyInput<T>): LivePrivacyDecision<T> {
  const { riddenM, current, lastPublic, endpointM, hideStart = true, zones } = input;
  if (hideStart && endpointM > 0 && riddenM <= endpointM) {
    return { visible: false, frozen: false, publicState: null };
  }
  if (zones.length > 0 && isInPrivacyZone(current, zones)) {
    const safeLast = lastPublic && !isInPrivacyZone(lastPublic, zones) ? lastPublic : null;
    if (safeLast) {
      return { visible: true, frozen: true, publicState: safeLast };
    }
    return { visible: false, frozen: true, publicState: null };
  }
  return { visible: true, frozen: false, publicState: current };
}

export interface PrivacySequencePoint {
  t: number;
  lat?: number | null;
  lng?: number | null;
  riddenM?: number | null;
}

export interface FilterSequencePrivacyOptions<T extends PrivacySequencePoint> {
  endpointM: number;
  /** 是否隱藏起點前 endpointM（預設 true；endpointM === 0 時無效） */
  hideStart?: boolean;
  hideEnd: boolean;
  zones: readonly PrivacyZone[];
  /** 當樣本本身沒有 lat/lng（例如舊資料庫的 recap_samples）時的座標補查 */
  resolvePos?: (item: T) => LatLng | null;
}

/**
 * 計算序列中每一筆的累計距離（公尺）：
 * - 若所有點都帶 riddenM，沿用 riddenM（扣掉第一筆基準，避免起始非 0 時偏移）。
 * - 否則用和即時里程相同的淨位移規則。
 */
function cumulativeDistances<T extends PrivacySequencePoint>(items: readonly T[]): number[] {
  const n = items.length;
  if (n === 0) return [];
  if (items.every((p) => typeof p.riddenM === 'number' && Number.isFinite(p.riddenM))) {
    const base = items[0]!.riddenM as number;
    let maxSoFar = 0;
    return items.map((p) => {
      const d = Math.max(0, (p.riddenM as number) - base);
      if (d > maxSoFar) maxSoFar = d;
      return maxSoFar;
    });
  }
  let anchor: DistanceAnchor | undefined;
  let last: LatLng | undefined;
  let distance = 0;
  return items.map(({ lat, lng }) => {
    if (lat != null && lng != null) {
      const pos = { lat, lng };
      const step = distanceStep(anchor, pos, last ? haversineM(last, pos) : 0);
      anchor = step.anchor;
      distance += step.deltaM;
      last = pos;
    }
    return distance;
  });
}

/**
 * 序列過濾（重播、回顧、場景、騎乘紀錄共用）：
 * 給一位車手的樣本序列、起終點距離與自訂隱私區，回傳「公開的樣本」。
 */
export function filterPublicSequence<T extends PrivacySequencePoint>(
  items: readonly T[],
  opts: FilterSequencePrivacyOptions<T>,
): T[] {
  if (items.length === 0) return [];
  const { endpointM, hideStart = true, hideEnd, zones, resolvePos } = opts;
  const applyEndpoint = endpointM > 0 && (hideStart || hideEnd);
  if (!applyEndpoint && zones.length === 0) return [...items];

  const cum = applyEndpoint ? cumulativeDistances(items) : null;
  const totalM = cum ? cum[cum.length - 1]! : 0;

  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (cum && applyEndpoint) {
      const fromStart = cum[i]!;
      if (hideStart && fromStart <= endpointM) continue;
      if (hideEnd && totalM - fromStart <= endpointM) continue;
    }
    if (zones.length > 0) {
      const pos: LatLng | null =
        item.lat != null && item.lng != null ? { lat: item.lat, lng: item.lng } : (resolvePos?.(item) ?? null);
      if (pos && isInPrivacyZone(pos, zones)) continue;
    }
    out.push(item);
  }
  return out;
}

/**
 * 對整場活動的重播影格套用每位車手的起點、終點與自訂隱私區過濾。
 * 過濾後沒有任何車手點位的影格會一併移除。
 */
export function filterReplayFramesForPrivacy(
  frames: readonly ReplayFrame[],
  event: Pick<RideEvent, 'status' | 'privacyEndpointM'>,
  riders: readonly Pick<Rider, 'id' | 'finishedAt'>[],
  privacyByRider: ReadonlyMap<string, RiderPrivacyRule>,
): ReplayFrame[] {
  if (frames.length === 0) return [];
  const endpointM = effectivePrivacyEndpointM(event);
  const riderById = new Map(riders.map((r) => [r.id, r]));

  // 按車手拆出完整軌跡以便計算累計距離與頭尾裁切
  const byRider = new Map<string, Array<{ frameIdx: number; t: number; lat: number; lng: number }>>();
  for (let fi = 0; fi < frames.length; fi++) {
    const f = frames[fi]!;
    for (const [riderId, lat, lng] of f.p) {
      let list = byRider.get(riderId);
      if (!list) byRider.set(riderId, (list = []));
      list.push({ frameIdx: fi, t: f.t, lat, lng });
    }
  }

  const keepByRider = new Map<string, Set<number>>();
  for (const [riderId, pts] of byRider) {
    const rule = privacyByRider.get(riderId);
    const zones = rule?.zones ?? [];
    const hideStart = rule?.hideStart ?? true;
    const hideEnd = shouldHideEnd(event, riderById.get(riderId), rule?.hideEnd ?? true);
    const kept = filterPublicSequence(pts, { endpointM, hideStart, hideEnd, zones });
    keepByRider.set(riderId, new Set(kept.map((p) => p.frameIdx)));
  }

  const out: ReplayFrame[] = [];
  for (let fi = 0; fi < frames.length; fi++) {
    const f = frames[fi]!;
    const p = f.p.filter(([riderId]) => keepByRider.get(riderId)?.has(fi) ?? false);
    if (p.length > 0) out.push({ t: f.t, p });
  }
  return out;
}

/**
 * 針對沒有自帶 lat/lng 的舊版成績樣本，建立座標查詢函式（先查該車手的原始重播點，再退回路線里程投影）。
 */
export function makeSamplePosResolver(
  riderFrames: readonly { t: number; lat: number; lng: number }[],
  routePoints: readonly RoutePoint[] | null,
): (sample: { t: number; routeDistM: number | null }) => LatLng | null {
  let cursor = 0;
  return (sample) => {
    if (riderFrames.length > 0) {
      while (cursor + 1 < riderFrames.length && riderFrames[cursor + 1]!.t <= sample.t) cursor++;
      const a = riderFrames[cursor]!;
      const b = riderFrames[cursor + 1];
      if (b && b.t >= sample.t && b.t - a.t <= 60_000 && sample.t >= a.t) {
        const k = b.t > a.t ? (sample.t - a.t) / (b.t - a.t) : 0;
        return { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k };
      }
      if (Math.abs(a.t - sample.t) <= 60_000) return { lat: a.lat, lng: a.lng };
      if (b && Math.abs(b.t - sample.t) <= 60_000) return { lat: b.lat, lng: b.lng };
    }
    if (routePoints && sample.routeDistM !== null) {
      const pt = pointAtDistance(routePoints, sample.routeDistM);
      if (pt) return { lat: pt.lat, lng: pt.lng };
    }
    return null;
  };
}
