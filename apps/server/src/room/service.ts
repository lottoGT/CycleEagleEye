/**
 * 即時房間：每個活動一間，保存每位車手最新的狀態（只在記憶體，server 重啟後要等車手再回報），
 * 處理遙測、組快照、節流廣播、到結束時間通知 ride_ended。
 * HTTP 遙測、WebSocket 遙測與模擬器都走 ingest()，處理規則只有一份。
 */
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_BIKE_KG,
  FREE_RIDE_ENTER_RATIO,
  FREE_RIDE_EXIT_RATIO,
  FREE_RIDE_HYSTERESIS_MS,
  MAX_PLAUSIBLE_SPEED_MPS,
  RIDER_OFFLINE_AFTER_MS,
  SNAPSHOT_MIN_INTERVAL_MS,
  TELEMETRY_OPENS_BEFORE_START_MS,
  bearingDeg,
  buildSnapshot,
  eventStatusAt,
  getAvatar,
  haversineM,
  pointAtDistance,
  redactSnapshotFor,
  type EventStatus,
  type LatestRiderState,
  type PrivacyZone,
  type ProjectionAnchor,
  type RankingMode,
  type RideEvent,
  type Rider,
  type RoomSnapshot,
  type RoutePoint,
  type ServerMessage,
  type TelemetryReport,
  type WsRole,
} from '@cgel/shared';
import { freshMetrics, type LiveRiderState, type LiveRoomSnapshot } from '../../../../packages/shared/src/liveSnapshot.js';
import type { Clock, EventStore } from '../events/store.js';
import { distanceStep, effectivePrivacyEndpointM, evaluateLivePrivacy, type DistanceAnchor } from '../privacy/filter.js';
import type { PrivacyZoneStore } from '../privacy/store.js';
import type { ReplayStore } from '../replay/store.js';
import type { RiderStore } from '../riders/store.js';
import { SupportStore } from '../support/store.js';
import { displayPosition } from './displayPosition.js';
import { LiveGroups } from './liveGroups.js';
import { loopProgress, projectRide } from './loopFinish.js';
import { evaluateTrackingPaused, type TrackingPosition } from './leaderTracking.js';
import { roadHoodsCdA, stepRiderPower, type RiderPowerState } from './powerEstimator.js';
import { ReplayRecorder, replayFix } from './replayRecorder.js';
import type { RouteProvider } from './routeProvider.js';

export interface RoomSubscriber {
  role: WsRole;
  supportId?: string;
  /** 車手連線為本人 id，觀戰者與主辦人為 null（決定隱私遮蔽） */
  riderId: string | null;
  send(msg: ServerMessage): void;
  /** 若提供，廣播同組訊息時會先 JSON.stringify 一次再傳入已序列化字串，避免每個連線重複序列化 */
  sendRaw?(serialized: string): void;
  close(): void;
}

function sendToSubscribers(subs: Iterable<RoomSubscriber>, msg: ServerMessage): void {
  let serialized: string | null = null;
  for (const sub of subs) {
    if (sub.sendRaw) {
      serialized ??= JSON.stringify(msg);
      sub.sendRaw(serialized);
    } else {
      sub.send(msg);
    }
  }
}

export type IngestResult =
  | { ok: true; accepted: number; status: EventStatus }
  | { ok: false; code: 'event_not_found' | 'ride_not_live' | 'ride_ended' | 'rider_finished' };

export type TelemetryWindow = 'open' | 'ride_not_live' | 'ride_ended';

/** 開始前 30 分鐘到結束時間之間接受定位 */
export function telemetryWindow(event: Pick<RideEvent, 'startsAt' | 'endsAt'>, now: number): TelemetryWindow {
  if (now >= event.endsAt) return 'ride_ended';
  if (now < event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS) return 'ride_not_live';
  return 'open';
}

/** 時間戳比 server 時間晚超過這麼多的回報不採用（裝置時鐘錯亂） */
const MAX_FUTURE_SKEW_MS = 2 * 60_000;
/** 用前後兩點推算速度時，兩點間隔的上限 */
const MAX_DERIVE_GAP_MS = 30_000;
/** 路線快取時間：路線在活動中被改時，最多這麼久後生效 */
const ROUTE_CACHE_MS = 15_000;

interface RiderTrack {
  latest: LatestRiderState;
  /** 最後一筆遙測的迴轉（rpm）；未回報為 null */
  cadenceRpm: number | null;
  /** 套用起點距離與自訂隱私區凍結後、可送給其他人的狀態；null 表示起點未滿距離或從未離開隱私區 */
  publicLatest: LatestRiderState | null;
  /** 與 publicLatest 對應的迴轉 */
  publicCadenceRpm: number | null;
  /** 目前是否因落在自訂隱私區內而被凍結（僅伺服器內部使用，不可標示給任何人） */
  privacyFrozen: boolean;
  zones: readonly PrivacyZone[];
  anchor: ProjectionAnchor | null;
  loopArmed: boolean;
  // 不能把隱私區內或出發遮罩內更新過的 anchor 送給其他人。
  publicRouteDistM: number | null;
  lastReportTs: number;
  /** 最後一次實際寫入 latest 的遙測時間戳 */
  lastActiveReportTs: number;
  /** 真實最新位置（暫停追蹤期間仍持續更新，用來判斷何時回到領騎人範圍內） */
  livePos: TrackingPosition;
  /** 是否偏離領騎人過遠而暫停追蹤 */
  trackingPaused: boolean;
  /** 從暫停恢復後的下一筆遙測，避免把暫停期間的位移誤算成速度或騎乘距離 */
  resumedFromPause: boolean;
  /** 累計騎乘距離（公尺，保留浮點精度避免小段累加誤差） */
  riddenM: number;
  distanceAnchor: DistanceAnchor;
  powerState: RiderPowerState;
}

interface Room {
  tracks: Map<string, RiderTrack>;
  groups: LiveGroups;
  firstPublicAt: number | null;
  subscribers: Set<RoomSubscriber>;
  replay?: ReplayRecorder;
  lastBroadcastAt: number;
  pending: NodeJS.Timeout | null;
  /** 已經對哪個 endsAt 發過 ride_ended；主辦人延後結束時間時會重置 */
  endedNotifiedFor: number | null;
  rankingMode: RankingMode;
  /** 觸發模式切換的條件從什麼時候開始連續成立（clock ms）；未成立為 null */
  modeCandidateSince: number | null;
}

function* currentReplayFixes(room: Room) {
  for (const [id, track] of room.tracks) {
    const aliveAt = Math.max(track.lastReportTs, track.latest.aliveAt ?? 0);
    yield replayFix(id, track.lastReportTs, track.trackingPaused ? null : track.latest, aliveAt);
  }
}

export class RoomService {
  readonly support: SupportStore;
  private rooms = new Map<string, Room>();
  private routeCache = new Map<string, { points: RoutePoint[] | null; fetchedAt: number }>();
  private ticker: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      events: EventStore;
      riders: RiderStore;
      routes: RouteProvider;
      clock: Clock;
      minBroadcastIntervalMs?: number;
      replay?: ReplayStore;
      privacy?: PrivacyZoneStore;
      /** 每筆被採用的遙測處理完後呼叫（活動回顧記錄成績序列）；只能做 O(1) 的事 */
      onSample?: (rider: Rider, state: LatestRiderState, ts: number) => void;
      /** 觀戰者或車手 WebSocket 連線數變動時呼叫（用來開關每 3 分鐘即時車流輪詢） */
      onWatchersChanged?: (eventId: string, watcherCount: number) => void;
    },
  ) {
    this.support = new SupportStore(deps.events);
  }

  private room(eventId: string): Room {
    let room = this.rooms.get(eventId);
    if (!room) {
      room = {
        tracks: new Map(),
        groups: new LiveGroups(),
        firstPublicAt: null,
        subscribers: new Set(),
        lastBroadcastAt: -Infinity,
        pending: null,
        endedNotifiedFor: null,
        rankingMode: 'route',
        modeCandidateSince: null,
      };
      this.rooms.set(eventId, room);
    }
    return room;
  }

  private routePoints(routeId: string | null): RoutePoint[] | null {
    if (!routeId) return null;
    const now = performance.now();
    const cached = this.routeCache.get(routeId);
    if (cached && now - cached.fetchedAt < ROUTE_CACHE_MS) return cached.points;
    const route = this.deps.routes.getRoute(routeId);
    const points = route && route.points.length >= 2 ? route.points : null;
    this.routeCache.set(routeId, { points, fetchedAt: now });
    return points;
  }

  private projectLivePos(
    report: TelemetryReport,
    points: RoutePoint[] | null,
    anchor: ProjectionAnchor | null,
    protectFinish = true,
  ): TrackingPosition {
    if (!points) return { lat: report.lat, lng: report.lng, routeDistM: null };
    const p = projectRide(points, report, anchor, { protectFinish });
    return {
      lat: report.lat,
      lng: report.lng,
      routeDistM: p ? Math.round(p.routeDistM * 10) / 10 : null,
    };
  }

  /** 依目前活動的領騎人與半徑設定，重算房間內所有非完成車手的 trackingPaused 狀態 */
  private reconcileTrackingPaused(event: RideEvent, room: Room): void {
    const leaderId = event.leaderRiderId ?? null;
    const radiusKm = event.leaderTrackingRadiusKm ?? null;
    const leaderPos = leaderId ? (room.tracks.get(leaderId)?.livePos ?? null) : null;
    const finishedIds = new Set(
      this.deps.riders
        .listByEvent(event.id)
        .filter((r) => r.finishedAt != null)
        .map((r) => r.id),
    );
    for (const [riderId, track] of room.tracks) {
      if (finishedIds.has(riderId)) {
        if (track.trackingPaused) {
          track.trackingPaused = false;
          track.resumedFromPause = true;
        }
        continue;
      }
      const nextPaused = evaluateTrackingPaused({
        riderId,
        leaderRiderId: leaderId,
        radiusKm,
        riderPos: track.livePos,
        leaderPos,
        currentlyPaused: track.trackingPaused,
      });
      if (track.trackingPaused && !nextPaused) {
        track.trackingPaused = false;
        track.resumedFromPause = true;
      } else {
        track.trackingPaused = nextPaused;
      }
    }
  }

  /** 處理一位車手的一批遙測。呼叫端負責驗證身分（rider 屬於這個活動）。 */
  ingest(rider: Rider, reports: readonly TelemetryReport[]): IngestResult {
    const event = this.deps.events.get(rider.eventId);
    if (!event) return { ok: false, code: 'event_not_found' };
    const now = this.deps.clock();
    const window = telemetryWindow(event, now);
    if (window !== 'open') return { ok: false, code: window };
    if (rider.finishedAt != null) return { ok: false, code: 'rider_finished' };

    const room = this.room(event.id);
    const points = this.routePoints(event.routeId);
    const heightCm = rider.heightCm ?? getAvatar(rider.avatarId)?.heightCm ?? null;
    const cdaM2 = roadHoodsCdA(heightCm, rider.weightKg);
    const leaderId = event.leaderRiderId ?? null;
    const radiusKm = event.leaderTrackingRadiusKm ?? null;
    const endpointM = effectivePrivacyEndpointM(event);
    const privacy = this.deps.privacy?.getSettings(rider.id);
    const zones = privacy?.zones ?? [];
    const hideStart = privacy?.hideStart ?? true;
    if (this.deps.replay) room.replay ??= new ReplayRecorder(this.deps.replay, event.id);
    const replay = room.replay;
    const record = (ts: number, pos: TrackingPosition | null) => {
      if (!replay || telemetryWindow(event, ts) !== 'open') return false;
      return replay.record(replayFix(rider.id, ts, pos), () => currentReplayFixes(room));
    };
    let accepted = 0;
    let liveChanged = false;

    for (const report of [...reports].sort((a, b) => a.ts - b.ts)) {
      const prev = room.tracks.get(rider.id);
      if (report.ts > now + MAX_FUTURE_SKEW_MS) continue;
      if (prev && report.ts <= prev.lastReportTs) {
        if (!replay) continue;
        if (report.ts === prev.lastReportTs) {
          if (record(report.ts, prev.trackingPaused ? null : prev.latest)) accepted++;
          continue;
        }
        const prior = replay.fixAt(rider.id, report.ts);
        const anchorDist = prior?.point?.[3];
        const anchor = prior && anchorDist != null ? { ts: prior.ts, routeDistM: anchorDist } : null;
        const pos = this.projectLivePos(report, points, anchor);
        const leader = leaderId && replay.fixAt(leaderId, report.ts)?.point;
        const paused = evaluateTrackingPaused({
          riderId: rider.id, leaderRiderId: leaderId, radiusKm, riderPos: pos,
          leaderPos: leader ? { lat: leader[1], lng: leader[2], routeDistM: leader[3] } : null,
          currentlyPaused: prior?.point === null,
        });
        if (record(report.ts, paused ? null : pos)) accepted++;
        continue;
      }
      liveChanged = true;

      const leaderPos = leaderId ? (room.tracks.get(leaderId)?.livePos ?? null) : null;
      const livePos = this.projectLivePos(
        report, points, prev?.trackingPaused ? null : (prev?.anchor ?? null), Boolean(prev?.loopArmed),
      );
      const nextPaused = evaluateTrackingPaused({
        riderId: rider.id,
        leaderRiderId: leaderId,
        radiusKm,
        riderPos: livePos,
        leaderPos,
        currentlyPaused: prev?.trackingPaused ?? false,
      });

      if (nextPaused) {
        if (prev) {
          // 暫停期間：只更新真實位置以判斷何時回來，快照位置與里程維持凍結，不寫進重播與回顧
          prev.lastReportTs = report.ts;
          prev.livePos = livePos;
          prev.trackingPaused = true;
          prev.resumedFromPause = false;
        } else {
          // 第一筆定位就超出領騎人半徑：建立凍結狀態標記暫停追蹤，不寫進回顧與重播
          const initial = this.process(rider, report, undefined, points, cdaM2, now, false);
          const priv = evaluateLivePrivacy({
            riddenM: initial.riddenM,
            current: initial.latest,
            lastPublic: null,
            endpointM,
            hideStart,
            zones,
          });
          room.tracks.set(rider.id, {
            ...initial,
            zones,
            publicLatest: priv.publicState,
            publicCadenceRpm: priv.visible ? initial.cadenceRpm : null,
            privacyFrozen: priv.frozen,
            livePos,
            trackingPaused: true,
            resumedFromPause: false,
          });
        }
        record(report.ts, null);
        accepted++;
        continue;
      }

      const resuming = Boolean(prev?.trackingPaused || prev?.resumedFromPause);
      const next = this.process(rider, report, prev, points, cdaM2, now, resuming);
      const priv = evaluateLivePrivacy({
        riddenM: next.riddenM,
        current: next.latest,
        lastPublic: prev?.publicLatest ?? null,
        endpointM,
        hideStart,
        zones,
      });
      next.zones = zones;
      next.publicLatest = priv.publicState;
      // 只從可公開的定位起算，晚加入的觀眾也看到相同的時間。禁止用私有軌跡回推。
      if (priv.visible && !priv.frozen) {
        room.firstPublicAt = Math.min(room.firstPublicAt ?? Infinity, next.latest.lastSeenAt);
      }
      next.publicRouteDistM = priv.publicState
        ? priv.publicState.routeDistM ?? prev?.publicRouteDistM ?? null : null;
      next.publicCadenceRpm = priv.frozen ? (prev?.publicCadenceRpm ?? null) : priv.visible ? next.cadenceRpm : null;
      next.privacyFrozen = priv.frozen;
      room.tracks.set(rider.id, next);
      if (rider.id === leaderId) this.reconcileTrackingPaused(event, room);
      record(report.ts, next.latest);
      this.deps.onSample?.(rider, next.latest, report.ts);
      accepted++;

      if (points && next.latest.routeDistM !== null && report.ts >= event.startsAt && event.status === 'live') {
        const progress = loopProgress(points, report, prev?.anchor ?? null, next.latest.routeDistM, next.loopArmed);
        next.loopArmed = progress.armed;
        if (progress.finish) {
          this.deps.riders.finish(rider.id);
          break; // 同批後續定位也不再收，避免把騎回家的路寫進重播。
        }
      }
    }

    if (liveChanged) this.notifyChanged(event.id);
    return { ok: true, accepted, status: event.status };
  }

  private process(
    rider: Rider,
    report: TelemetryReport,
    prev: RiderTrack | undefined,
    points: RoutePoint[] | null,
    cdaM2: number,
    now: number,
    resuming: boolean,
  ): RiderTrack {
    const prevLatest = prev?.latest;
    const dtMs = prev && !resuming ? report.ts - prev.lastActiveReportTs : 0;
    const movedM = prevLatest && !resuming ? haversineM(prevLatest, report) : 0;

    // 跳點或暫停恢復時另設基準，避免把中斷期間的位移補算回來。
    const gpsJumped = dtMs > 0 && movedM >= 3 && movedM > MAX_PLAUSIBLE_SPEED_MPS * dtMs / 1000;
    const step = distanceStep(dtMs > 0 && !gpsJumped ? prev?.distanceAnchor : undefined, report, movedM);
    const riddenM = (prev?.riddenM ?? 0) + step.deltaM;

    // 速度：裝置有給就用；手機沒給時由前一點推算；都沒有就是未知
    let speedMps: number | null = report.speedMps ?? null;
    if (speedMps === null && prevLatest && !resuming && dtMs > 0 && dtMs <= MAX_DERIVE_GAP_MS) {
      speedMps = movedM / (dtMs / 1000);
    }
    if (speedMps !== null && speedMps > MAX_PLAUSIBLE_SPEED_MPS) speedMps = null;

    let headingDeg: number | null = report.headingDeg ?? null;
    if (headingDeg === null && prevLatest && !resuming && movedM >= 3) headingDeg = bearingDeg(prevLatest, report);
    if (headingDeg === null) headingDeg = prevLatest?.headingDeg ?? null;

    let anchor = resuming ? null : (prev?.anchor ?? null);
    let routeDistM: number | null = null;
    let routeEleM: number | null = null;
    if (points) {
      const p = projectRide(points, report, anchor, {
        speedMps, headingDeg, protectFinish: Boolean(prev?.loopArmed),
      });
      if (p) {
        routeDistM = Math.round(p.routeDistM * 10) / 10;
        anchor = { routeDistM: p.routeDistM, ts: report.ts };
        routeEleM = pointAtDistance(points, p.routeDistM)?.eleM ?? null;
      }
    }

    const { power, state: powerState } = stepRiderPower({
      prevState: resuming ? undefined : prev?.powerState,
      ts: report.ts,
      speedMps,
      movedM,
      riddenM,
      gpsJumped,
      deviceEleM: report.eleM ?? null,
      routePoints: points,
      routeDistM,
      measuredW: report.powerW ?? null,
      riderKg: rider.weightKg,
      bikeKg: DEFAULT_BIKE_KG,
      cdaM2,
    });

    return {
      anchor,
      loopArmed: !resuming && Boolean(prev?.loopArmed),
      lastReportTs: report.ts,
      lastActiveReportTs: report.ts,
      livePos: { lat: report.lat, lng: report.lng, routeDistM },
      trackingPaused: false,
      resumedFromPause: false,
      riddenM,
      distanceAnchor: step.anchor,
      cadenceRpm: report.cadenceRpm ?? null,
      publicLatest: null,
      publicRouteDistM: null,
      publicCadenceRpm: null,
      privacyFrozen: false,
      zones: [],
      powerState,
      latest: {
        riderId: rider.id,
        lat: report.lat,
        lng: report.lng,
        // 裝置沒有海拔時用路線在該里程的海拔（BRouter/匯入檔的真實資料），都沒有就是 null
        eleM: report.eleM ?? routeEleM,
        headingDeg: headingDeg === null ? null : Math.round(headingDeg),
        speedKph: speedMps === null ? null : Math.round(speedMps * 3.6 * 10) / 10,
        routeDistM,
        riddenM: Math.round(riddenM * 10) / 10,
        hrBpm: report.hrBpm ?? null,
        powerW: power.powerW,
        powerEstimated: power.powerEstimated,
        wPerKg: power.wPerKg,
        source: report.source,
        lastSeenAt: Math.min(report.ts, now),
      },
    };
  }

  /** 車手的 WebSocket 心跳：只延長在線狀態。已完成、暫停追蹤或還沒有定位的車手忽略 */
  heartbeat(rider: Rider): void {
    if (rider.finishedAt != null) return;
    const track = this.room(rider.eventId).tracks.get(rider.id);
    if (!track || track.trackingPaused) return;
    const now = this.deps.clock();
    const wasOnline = now - Math.max(track.latest.lastSeenAt, track.latest.aliveAt ?? 0) <= RIDER_OFFLINE_AFTER_MS;
    const updatedLatest = { ...track.latest, aliveAt: now };
    track.latest = updatedLatest;
    if (track.publicLatest && !track.privacyFrozen) {
      track.publicLatest = updatedLatest;
    }
    if (!wasOnline) this.notifyChanged(rider.eventId);
  }

  /**
   * 依線上且有位置的車手比例自動切換 route / free 模式，並套用遲滯計時避免來回跳動。
   * 活動沒有路線時一律 free；線上有位置不到 2 人時維持原模式。
   */
  private resolveRankingMode(
    room: Room,
    hasRoute: boolean,
    latest: readonly LatestRiderState[],
    now: number,
  ): RankingMode {
    if (!hasRoute) {
      room.rankingMode = 'free';
      room.modeCandidateSince = null;
      return 'free';
    }
    const online = latest.filter((s) => now - Math.max(s.lastSeenAt, s.aliveAt ?? 0) <= RIDER_OFFLINE_AFTER_MS);
    if (online.length < 2) {
      room.modeCandidateSince = null;
      return room.rankingMode;
    }
    const offCount = online.filter((s) => s.routeDistM === null).length;
    const shouldSwitch =
      room.rankingMode === 'route'
        ? offCount / online.length > FREE_RIDE_ENTER_RATIO
        : (online.length - offCount) / online.length >= FREE_RIDE_EXIT_RATIO;

    if (!shouldSwitch) {
      room.modeCandidateSince = null;
      return room.rankingMode;
    }
    if (room.modeCandidateSince === null) room.modeCandidateSince = now;
    if (now - room.modeCandidateSince >= FREE_RIDE_HYSTERESIS_MS) {
      room.rankingMode = room.rankingMode === 'route' ? 'free' : 'route';
      room.modeCandidateSince = null;
    }
    return room.rankingMode;
  }

  /** 重算房間內（或單一車手）即時位置隱私狀態，讓起點距離或自訂隱私區異動立即生效 */
  private reconcilePrivacy(event: RideEvent, room: Room, onlyRiderId?: string): void {
    const endpointM = effectivePrivacyEndpointM(event);
    const settingsByRider = onlyRiderId
      ? new Map([[onlyRiderId, this.deps.privacy?.getSettings(onlyRiderId)]])
      : (this.deps.privacy?.getSettingsByEvent(event.id) ?? new Map());
    for (const [riderId, track] of room.tracks) {
      if (onlyRiderId && riderId !== onlyRiderId) continue;
      const settings = settingsByRider.get(riderId);
      const priv = evaluateLivePrivacy({
        riddenM: track.riddenM,
        current: track.latest,
        lastPublic: track.publicLatest,
        endpointM,
        hideStart: settings?.hideStart ?? true,
        zones: settings?.zones ?? [],
      });
      track.zones = settings?.zones ?? [];
      track.publicLatest = priv.publicState;
      if (priv.visible && !priv.frozen && !track.trackingPaused) room.firstPublicAt ??= this.deps.clock();
      // 變更隱私設定時，舊里程可能已不適合公開。
      track.publicRouteDistM = priv.publicState?.routeDistM ?? null;
      track.publicCadenceRpm = priv.frozen ? track.publicCadenceRpm : priv.visible ? track.cadenceRpm : null;
      track.privacyFrozen = priv.frozen;
    }
  }

  /**
   * 依觀看者組出快照（心率功率仍須由 redactSnapshotFor 遮蔽）：
   * - viewerRiderId：該車手本人看得到自己的完整即時位置，但其他車手仍套用隱私過濾。
   * - viewerRiderId=null（觀戰者與主辦人）：全部車手都套用起點隱藏與隱私區凍結（不標示 trackingPaused）。
   */
  private buildEventSnapshot(
    event: RideEvent,
    opts: { viewerRiderId: string | null; fixedRankingMode?: RankingMode },
  ): LiveRoomSnapshot {
    const room = this.room(event.id);
    const riders = this.deps.riders.listByEvent(event.id);
    const ids = new Set(riders.map((r) => r.id));
    const finishedIds = new Set(riders.filter((r) => r.finishedAt != null).map((r) => r.id));
    const pausedIds = new Set<string>();
    const excludedFromGroupIds = new Set<string>();
    const now = this.deps.clock();
    const points = this.routePoints(event.routeId);
    const leaderPos = event.leaderRiderId ? room.tracks.get(event.leaderRiderId)?.livePos : null;
    const originals = new Map<string, LatestRiderState>();
    const lastRoute = new Map<string, number>();
    const latest: LatestRiderState[] = [];
    const activeLatest: LatestRiderState[] = [];
    const cadenceOf = new Map<string, number | null>();

    for (const track of room.tracks.values()) {
      const riderId = track.latest.riderId;
      if (!ids.has(riderId)) continue;
      const showOwn = riderId === opts.viewerRiderId;
      const state = showOwn ? track.latest : track.publicLatest;
      if (!state) continue;
      // 只有排名採用最後里程。回顧、重播、功率、領騎距離都保留實際投影。
      const last = showOwn ? track.anchor?.routeDistM : track.publicRouteDistM;
      let ranked = state;
      if (event.status === 'live' && !finishedIds.has(riderId) && !track.trackingPaused &&
          !track.privacyFrozen && track.publicLatest === state) {
        const pos = displayPosition(state, points, now, track.zones);
        if (pos && !evaluateTrackingPaused({
          riderId, leaderRiderId: event.leaderRiderId, radiusKm: event.leaderTrackingRadiusKm,
          leaderPos: leaderPos ?? null, riderPos: pos, currentlyPaused: false,
        })) {
          originals.set(riderId, state);
          ranked = { ...state, ...pos };
        }
      }
      if (state.routeDistM === null && last != null && event.routeId) {
        const dist = Math.round(last * 10) / 10;
        lastRoute.set(riderId, dist);
        ranked = { ...ranked, routeDistM: dist };
      }
      latest.push(ranked);
      cadenceOf.set(riderId, showOwn ? track.cadenceRpm : track.publicCadenceRpm);

      const leaderPaused = track.trackingPaused && !finishedIds.has(riderId);
      const frozenByPrivacy = !showOwn && track.privacyFrozen;
      if (leaderPaused) pausedIds.add(riderId);
      if (leaderPaused || frozenByPrivacy) {
        excludedFromGroupIds.add(riderId);
      } else {
        activeLatest.push(ranked);
      }
    }

    const hasRoute = points !== null;
    const rankingMode =
      opts.fixedRankingMode ?? this.resolveRankingMode(room, hasRoute, activeLatest, now);
    const snap = buildSnapshot({
      eventId: event.id,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      riders,
      latest,
      now,
      rankingMode,
    });
    // 暫停追蹤或隱私區凍結的車手不參與分組（但隱私區凍結不設 trackingPaused，避免透露原因）
    const viewer = opts.viewerRiderId ? room.tracks.get(opts.viewerRiderId) : null;
    const privateView = viewer && (viewer.privacyFrozen || viewer.publicLatest !== viewer.latest);
    const groups = room.groups.update(
      snap.states.filter(s => !excludedFromGroupIds.has(s.riderId))
        .map(s => lastRoute.has(s.riderId) ? { ...s, routeDistM: null } : s),
      rankingMode, now, !privateView,
    );
    const groupOf = new Map<string, string>();
    for (const g of groups) for (const id of g.riderIds) groupOf.set(id, g.id);
    return {
      ...snap,
      supportVehicles: now >= event.endsAt ? [] : this.support.visible(event.id, now),
      firstPublicAt: room.firstPublicAt,
      groups,
      states: snap.states.map((s): LiveRiderState => {
        const paused = pausedIds.has(s.riderId);
        const excluded = excludedFromGroupIds.has(s.riderId);
        // 快照原欄位也會被瀏覽器重播取樣，必須保留原始位置與里程。
        const raw = originals.get(s.riderId);
        return freshMetrics({
          ...s,
          ...(raw && {
            lat: raw.lat, lng: raw.lng, routeDistM: raw.routeDistM, riddenM: raw.riddenM,
            displayPosition: { lat: s.lat, lng: s.lng, routeDistM: raw.routeDistM === null ? null : s.routeDistM },
          }),
          ...(lastRoute.has(s.riderId) ? { routeDistM: null, lastRouteDistM: lastRoute.get(s.riderId) } : {}),
          groupId: excluded ? null : (groupOf.get(s.riderId) ?? null),
          cadenceRpm: cadenceOf.get(s.riderId) ?? null,
          trackingPaused: paused,
        }, now);
      }),
    };
  }

  /** 給某個身分看的快照：viewerRiderId 是車手本人（看得到自己的完整位置與心率功率），其他人傳 null */
  snapshotFor(eventId: string, viewerRiderId: string | null): RoomSnapshot | null {
    const event = this.deps.events.get(eventId);
    if (!event) return null;
    return redactSnapshotFor(this.buildEventSnapshot(event, { viewerRiderId }), viewerRiderId);
  }

  private watcherCount(room: Room): number {
    let count = 0;
    for (const sub of room.subscribers) {
      if (sub.role === 'spectator' || sub.role === 'rider') count++;
    }
    return count;
  }

  private notifyWatchersChanged(eventId: string, count: number): void {
    this.deps.onWatchersChanged?.(eventId, count);
  }

  subscribe(eventId: string, sub: RoomSubscriber): () => void {
    const room = this.room(eventId);
    const prevCount = this.watcherCount(room);
    room.subscribers.add(sub);
    const nextCount = this.watcherCount(room);
    if (nextCount !== prevCount) this.notifyWatchersChanged(eventId, nextCount);
    return () => {
      const before = this.watcherCount(room);
      room.subscribers.delete(sub);
      const after = this.watcherCount(room);
      if (after !== before) this.notifyWatchersChanged(eventId, after);
    };
  }

  /** 立即送一則訊息給該活動的所有 WebSocket 訂閱者（聊天訊息、刪除通知等） */
  publish(eventId: string, msg: ServerMessage): void {
    const room = this.rooms.get(eventId);
    if (!room) return;
    sendToSubscribers(room.subscribers, msg);
  }

  /** 狀態有變：每個房間最多每秒廣播一次，多的合併成下一次 */
  notifyChanged(eventId: string): void {
    const room = this.room(eventId);
    if (room.pending || room.subscribers.size === 0) return;
    const interval = this.deps.minBroadcastIntervalMs ?? SNAPSHOT_MIN_INTERVAL_MS;
    const wait = room.lastBroadcastAt + interval - performance.now();
    if (wait <= 0) {
      this.broadcast(eventId);
    } else {
      room.pending = setTimeout(() => {
        room.pending = null;
        this.broadcast(eventId);
      }, wait);
    }
  }

  private broadcast(eventId: string): void {
    const room = this.room(eventId);
    if (room.pending) {
      clearTimeout(room.pending);
      room.pending = null;
    }
    room.lastBroadcastAt = performance.now();
    const event = this.deps.events.get(eventId);
    if (!event || room.subscribers.size === 0) return;

    const publicFull = this.buildEventSnapshot(event, { viewerRiderId: null });
    const shared = redactSnapshotFor(publicFull, null);
    const ridersById = new Map(publicFull.riders.map((r) => [r.id, r]));

    // 依觀看權限分組：所有觀戰者、主辦人，以及本身沒有私密數據或隱藏位置的車手共用同一份序列化結果
    const sharedSubs: RoomSubscriber[] = [];
    const riderGroups = new Map<string, { needsOwnPos: boolean; subs: RoomSubscriber[] }>();

    for (const sub of room.subscribers) {
      if (!sub.riderId) {
        sharedSubs.push(sub);
        continue;
      }
      const selfTrack = room.tracks.get(sub.riderId);
      const needsOwnPos = Boolean(
        selfTrack &&
          (selfTrack.publicLatest !== selfTrack.latest ||
            selfTrack.publicCadenceRpm !== selfTrack.cadenceRpm ||
            selfTrack.privacyFrozen ||
            (selfTrack.latest.routeDistM === null && selfTrack.anchor != null &&
              Math.round(selfTrack.anchor.routeDistM * 10) / 10 !== selfTrack.publicRouteDistM)),
      );
      const selfMeta = ridersById.get(sub.riderId);
      const needsOwnMetrics = Boolean(selfMeta && (!selfMeta.shareHeartRate || !selfMeta.sharePower));
      if (!needsOwnPos && !needsOwnMetrics) {
        sharedSubs.push(sub);
        continue;
      }
      let group = riderGroups.get(sub.riderId);
      if (!group) {
        group = { needsOwnPos, subs: [] };
        riderGroups.set(sub.riderId, group);
      }
      group.subs.push(sub);
    }

    if (sharedSubs.length > 0) {
      sendToSubscribers(sharedSubs, { type: 'snapshot', snapshot: shared });
    }
    for (const [riderId, group] of riderGroups) {
      const base = group.needsOwnPos
        ? this.buildEventSnapshot(event, { viewerRiderId: riderId, fixedRankingMode: publicFull.rankingMode })
        : publicFull;
      const snapshot = redactSnapshotFor(base, riderId);
      sendToSubscribers(group.subs, { type: 'snapshot', snapshot });
    }
  }

  private tickRoom(eventId: string, room: Room, now: number): void {
    const event = this.deps.events.get(eventId);
    if (!event) {
      this.closeRoom(eventId);
      return;
    }
    if (eventStatusAt(event.startsAt, event.endsAt, now) !== 'ended') {
      room.endedNotifiedFor = null;
      if (this.support.expire(eventId, now)) this.notifyChanged(eventId);
      if (room.modeCandidateSince !== null && now - room.modeCandidateSince >= FREE_RIDE_HYSTERESIS_MS) {
        this.notifyChanged(eventId);
      }
      return;
    }
    if (room.endedNotifiedFor === event.endsAt) return;
    room.endedNotifiedFor = event.endsAt;
    this.support.clear(eventId);
    room.replay = undefined;
    this.broadcast(eventId);
    sendToSubscribers(room.subscribers, { type: 'ride_ended', endedAt: event.endsAt });
  }

  /**
   * 檢查各房間是否到了結束時間；到了就送最後一份快照與 ride_ended。
   * start() 每秒呼叫一次，測試可直接呼叫。
   */
  tick(): void {
    const now = this.deps.clock();
    for (const [eventId, room] of this.rooms) this.tickRoom(eventId, room, now);
  }

  /** 主辦人提早完成活動後，立即走與自然到 endsAt 相同的結束通知路徑 */
  syncEventStatus(eventId: string): void {
    const room = this.rooms.get(eventId);
    if (!room) return;
    this.tickRoom(eventId, room, this.deps.clock());
  }

  /** 已結束且已通知過；新連線用來決定要不要立刻補送 ride_ended */
  isEnded(eventId: string): RideEvent | null {
    const event = this.deps.events.get(eventId);
    return event && event.status === 'ended' ? event : null;
  }

  /** 觀戰連結重新產生後，踢掉用舊連結進來的觀戰者 */
  closeSpectators(eventId: string): void {
    const room = this.rooms.get(eventId);
    if (!room) return;
    for (const sub of [...room.subscribers]) if (sub.role === 'spectator') sub.close();
  }

  /** 邀請被撤銷或重新兌換，立即中斷舊連線。 */
  closeSupport(eventId: string, id: string): void {
    const room = this.rooms.get(eventId);
    if (!room) return;
    for (const sub of room.subscribers) {
      if (sub.supportId === id) {
        room.subscribers.delete(sub);
        sub.close();
      }
    }
    this.notifyChanged(eventId);
  }

  /** 活動被刪除 */
  closeRoom(eventId: string): void {
    this.support.clear(eventId);
    const room = this.rooms.get(eventId);
    if (!room) return;
    if (room.pending) clearTimeout(room.pending);
    const hadWatchers = this.watcherCount(room) > 0;
    for (const sub of [...room.subscribers]) sub.close();
    room.subscribers.clear();
    this.rooms.delete(eventId);
    if (hadWatchers) this.notifyWatchersChanged(eventId, 0);
  }

  /** 路線、時間、領騎或隱私距離被主辦人改了：清掉路線快取、重算暫停追蹤與隱私狀態並重新廣播 */
  eventUpdated(eventId: string): void {
    this.routeCache.clear();
    const event = this.deps.events.get(eventId);
    const room = this.rooms.get(eventId);
    if (event && room) {
      this.reconcileTrackingPaused(event, room);
      this.reconcilePrivacy(event, room);
      const watchers = this.watcherCount(room);
      if (watchers > 0) this.notifyWatchersChanged(eventId, watchers);
    }
    this.notifyChanged(eventId);
  }

  /** 車手更新自訂隱私區：立即重算這位車手的對外公開狀態並廣播 */
  privacyZonesUpdated(eventId: string, riderId: string): void {
    const event = this.deps.events.get(eventId);
    const room = this.rooms.get(eventId);
    if (event && room) this.reconcilePrivacy(event, room, riderId);
    this.notifyChanged(eventId);
  }

  /** 車手按「完成約騎」後清除其暫停追蹤標記 */
  clearTrackingPaused(eventId: string, riderId: string): void {
    const track = this.rooms.get(eventId)?.tracks.get(riderId);
    if (track && track.trackingPaused) {
      track.trackingPaused = false;
      track.resumedFromPause = true;
    }
  }

  forgetRiders(eventId: string, riderIds: readonly string[]): void {
    const room = this.rooms.get(eventId);
    if (!room) return;
    const removed = new Set(riderIds);
    for (const id of removed) room.tracks.delete(id);
    const prevCount = this.watcherCount(room);
    for (const sub of [...room.subscribers]) {
      if (sub.riderId && removed.has(sub.riderId)) {
        room.subscribers.delete(sub);
        sub.close();
      }
    }
    const nextCount = this.watcherCount(room);
    if (nextCount !== prevCount) this.notifyWatchersChanged(eventId, nextCount);
    const event = this.deps.events.get(eventId);
    if (event) this.reconcileTrackingPaused(event, room);
    this.notifyChanged(eventId);
  }

  start(): void {
    if (!this.ticker) {
      this.ticker = setInterval(() => this.tick(), 1000);
      this.ticker.unref();
    }
  }

  stop(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    for (const room of this.rooms.values()) if (room.pending) clearTimeout(room.pending);
  }
}
