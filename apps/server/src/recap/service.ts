/**
 * 活動回顧：成績序列的收集與計算、照片檔與位置判斷、簽章網址。
 * HTTP 的部分在 routes.ts；這裡不碰 Hono。
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  API,
  RECAP_BOARD_MAX_ENTRIES,
  RECAP_PHOTOS_PER_EVENT_MAX,
  RECAP_PHOTOS_PER_RIDER_MAX,
  RECAP_TIME_MATCH_MAX_GAP_MS,
  REPLAY_RETENTION_MS,
  computeTrackCuts,
  gradeLookup,
  projectOntoRoute,
  type KomTrackPoint,
  type LatestRiderState,
  type PatchRecapPhotoRequest,
  type RecapMarkerBoard,
  type RecapPhoto,
  type ReplayFrame,
  type RideEvent,
  type Rider,
  type RiderEffort,
  type RoutePoint,
  type UploadRecapPhotoMeta,
} from '@cgel/shared';
import { sanitizeChatText } from '../chat/routes.js';
import type { Clock, EventStore } from '../events/store.js';
import {
  effectivePrivacyEndpointM,
  filterPublicSequence,
  filterReplayFramesForPrivacy,
  makeSamplePosResolver,
  shouldHideEnd,
} from '../privacy/filter.js';
import type { PrivacyZoneStore } from '../privacy/store.js';
import type { ReplayStore } from '../replay/store.js';
import type { RiderStore } from '../riders/store.js';
import type { RouteProvider } from '../room/routeProvider.js';
import { FINISH_WITHIN_M, computeEffort, type EffortSample } from './effort.js';
import { parseJpeg } from './jpeg.js';
import { computeMarkerBoards } from './scene/boards.js';
import { RecapStore, type PhotoRow, type SampleRow } from './store.js';
import { findTrueRouteEntryIndex } from './trackTrim.js';

/** 照片離路線超過這麼遠，routeDistM 為 null（不貼到路線上的里程） */
export const PHOTO_MAX_ROUTE_OFFSET_M = 2000;
/** 活動結束後多久內還能上傳照片 */
export const UPLOAD_GRACE_AFTER_END_MS = 30 * 24 * 60 * 60 * 1000;
/** 同一位車手的成績序列最小間隔：遙測 1 Hz 以上也只記每秒一筆 */
const SAMPLE_MIN_INTERVAL_MS = 1000;
/** 記憶體裡累積的成績樣本多久寫進資料庫一次 */
const FLUSH_INTERVAL_MS = 5000;
const SIGNATURE_TTL_S = 24 * 60 * 60;

export type UploadError =
  | { ok: false; code: 'ride_not_started'; message: string }
  | { ok: false; code: 'recap_closed'; message: string }
  | { ok: false; code: 'photo_limit_reached'; message: string }
  | { ok: false; code: 'invalid_image'; message: string }
  | { ok: false; code: 'photo_needs_location'; message: string };

export type Uploader = { kind: 'rider'; rider: Rider } | { kind: 'host' };

export interface RecapDeps {
  db: import('node:sqlite').DatabaseSync;
  events: EventStore;
  riders: RiderStore;
  routes: RouteProvider;
  replay: ReplayStore;
  privacy?: PrivacyZoneStore;
  clock: Clock;
  dataDir: string;
}

export class RecapService {
  readonly store: RecapStore;
  private buffer: SampleRow[] = [];
  private lastSampleAt = new Map<string, number>();
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly secret: Buffer;
  private deleteHooks: ((eventId: string) => void)[] = [];

  constructor(private readonly deps: RecapDeps) {
    this.store = new RecapStore(deps.db);
    let secret = this.store.kvGet('photo-secret');
    if (!secret) {
      secret = randomBytes(32).toString('base64url');
      this.store.kvSet('photo-secret', secret);
    }
    this.secret = Buffer.from(secret, 'base64url');
  }

  private get photoRoot(): string {
    return path.join(this.deps.dataDir, 'recap', 'photos');
  }

  /** 路徑只由伺服器產生的 id 組成，不含任何使用者輸入 */
  photoPath(eventId: string, photoId: string): string {
    return path.join(this.photoRoot, eventId, `${photoId}.jpg`);
  }

  // ───────────── 成績序列 ─────────────

  /** 房間處理完一筆遙測後呼叫。只把樣本放進記憶體，由計時器批次寫入，不拖慢遙測 */
  record(rider: Rider, state: LatestRiderState, ts: number): void {
    const last = this.lastSampleAt.get(rider.id);
    if (last !== undefined && ts - last < SAMPLE_MIN_INTERVAL_MS) return;
    this.lastSampleAt.set(rider.id, ts);
    this.buffer.push({
      eventId: rider.eventId,
      riderId: rider.id,
      t: ts,
      powerW: state.powerW,
      powerEstimated: state.powerW !== null && state.powerEstimated,
      speedKph: state.speedKph,
      routeDistM: state.routeDistM,
      riddenM: state.riddenM ?? 0,
      eleM: state.eleM,
      lat: state.lat,
      lng: state.lng,
    });
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), FLUSH_INTERVAL_MS);
      this.flushTimer.unref();
    }
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.buffer.length === 0) return;
    const rows = this.buffer;
    this.buffer = [];
    this.store.appendSamples(rows);
  }

  private routePoints(event: RideEvent): RoutePoint[] | null {
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    return route && route.points.length >= 2 ? route.points : null;
  }

  /** 套用起終點與自訂隱私區過濾後的重播影格（回顧、場景、站點榜共用） */
  publicFrames(event: RideEvent): ReplayFrame[] {
    const raw = this.deps.replay.load(event.id).frames;
    const riders = this.deps.riders.listByEvent(event.id);
    const privacy = this.deps.privacy?.getSettingsByEvent(event.id) ?? new Map();
    return filterReplayFramesForPrivacy(raw, event, riders, privacy);
  }

  /** 套用起終點與自訂隱私區過濾後的每位車手成績樣本 */
  publicSamplesByRider(
    event: RideEvent,
    riders?: readonly Rider[],
    routePoints?: readonly RoutePoint[] | null,
  ): Map<string, EffortSample[]> {
    const list = riders ?? this.deps.riders.listByEvent(event.id);
    const pts = routePoints === undefined ? this.routePoints(event) : routePoints;
    const endpointM = effectivePrivacyEndpointM(event);
    const settingsByRider = this.deps.privacy?.getSettingsByEvent(event.id) ?? new Map();

    // 只有樣本缺座標且該車手有設定隱私區時，才讀取原始重播點做座標補查
    let rawFramesByRider: Map<string, Array<{ t: number; lat: number; lng: number }>> | null = null;
    const getRawRiderFrames = (riderId: string) => {
      if (!rawFramesByRider) {
        rawFramesByRider = new Map();
        for (const f of this.deps.replay.load(event.id).frames) {
          for (const [id, lat, lng] of f.p) {
            let arr = rawFramesByRider.get(id);
            if (!arr) rawFramesByRider.set(id, (arr = []));
            arr.push({ t: f.t, lat, lng });
          }
        }
      }
      return rawFramesByRider.get(riderId) ?? [];
    };

    const out = new Map<string, EffortSample[]>();
    for (const r of list) {
      const raw = this.store.loadSamples(event.id, r.id);
      const settings = settingsByRider.get(r.id);
      const zones = settings?.zones ?? [];
      const hideStart = settings?.hideStart ?? true;
      const hideEnd = shouldHideEnd(event, r, settings?.hideEnd ?? true);
      if ((endpointM <= 0 || (!hideStart && !hideEnd)) && zones.length === 0) {
        out.set(r.id, raw);
        continue;
      }
      const needsResolve = zones.length > 0 && raw.some((s) => s.lat == null || s.lng == null);
      const resolvePos = needsResolve ? makeSamplePosResolver(getRawRiderFrames(r.id), pts) : undefined;
      out.set(
        r.id,
        filterPublicSequence(raw, {
          endpointM,
          hideStart,
          hideEnd,
          zones,
          resolvePos,
        }),
      );
    }
    return out;
  }

  /**
   * 一位車手的成績。終點判斷：路線里程到達「路線全長 − FINISH_WITHIN_M」；
   * 名次依各車手第一次到達的時間排序。沒有路線時沒有終點。
   * 樣本與終點到達判定皆先套用車手位置隱私（起點＋終點＋自訂隱私區）。
   */
  effort(event: RideEvent, riderId: string): RiderEffort {
    this.flush();
    const points = this.routePoints(event);
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    const riders = this.deps.riders.listByEvent(event.id);
    const byRider = this.publicSamplesByRider(event, riders, points);
    let mySamples = byRider.get(riderId);
    if (!mySamples) {
      const rider = this.deps.riders.get(riderId);
      const raw = this.store.loadSamples(event.id, riderId);
      const endpointM = effectivePrivacyEndpointM(event);
      const settings = this.deps.privacy?.getSettings(riderId);
      const zones = settings?.zones ?? [];
      const hideStart = settings?.hideStart ?? true;
      const hideEnd = shouldHideEnd(event, rider, settings?.hideEnd ?? true);
      const resolvePos =
        zones.length > 0 && raw.some((s) => s.lat == null || s.lng == null)
          ? makeSamplePosResolver(
              this.deps.replay
                .load(event.id)
                .frames.flatMap((f) =>
                  f.p.filter(([id]) => id === riderId).map(([, lat, lng]) => ({ t: f.t, lat, lng })),
                ),
              points,
            )
          : undefined;
      mySamples = filterPublicSequence(raw, {
        endpointM,
        hideStart,
        hideEnd,
        zones,
        resolvePos,
      });
    }
    let finishedAt: number | null = null;
    let finishRank: number | null = null;
    if (points && route) {
      const threshold = Math.max(0, route.distanceM - FINISH_WITHIN_M);
      const times = new Map<string, number>();
      for (const [id, samples] of byRider) {
        for (const s of samples) {
          if (s.routeDistM !== null && s.routeDistM >= threshold) {
            times.set(id, s.t);
            break;
          }
        }
      }
      if (!byRider.has(riderId)) {
        for (const s of mySamples) {
          if (s.routeDistM !== null && s.routeDistM >= threshold) {
            times.set(riderId, s.t);
            break;
          }
        }
      }
      const mine = times.get(riderId);
      if (mine !== undefined) {
        finishedAt = mine;
        finishRank = 1 + [...times.values()].filter((t) => t < mine).length;
      }
    }
    return computeEffort({
      riderId,
      samples: mySamples,
      route: points,
      finishedAt,
      finishRank,
    });
  }

  /**
   * 路線有設定登山王／衝刺站點時，以隱私過濾且截斷前的軌跡計算各站點榜（與 RecapScene.boards.markers 完全一致）。
   * 沒有路線或沒有在路線上的站點時回 []。
   */
  markerBoards(event: RideEvent): RecapMarkerBoard[] {
    this.flush();
    const route = event.routeId ? this.deps.routes.getRoute(event.routeId) : null;
    if (!route || route.points.length < 2 || !route.markers || route.markers.length === 0) return [];
    const riders = this.deps.riders.listByEvent(event.id);
    if (riders.length === 0) return computeMarkerBoards(route.points, route.markers, [], RECAP_BOARD_MAX_ENTRIES);

    const samplesByRider = this.publicSamplesByRider(event, riders, route.points);
    const cuts = computeTrackCuts(
      riders.map((r) => ({
        riderId: r.id,
        samples: (samplesByRider.get(r.id) ?? []).map((s) => ({ t: s.t, distM: s.routeDistM, speedKph: s.speedKph })),
      })),
      gradeLookup(route.points),
    );
    const cutAt = new Map(cuts.map((c) => [c.riderId, c.trackEndsAt]));
    const beforeCut = (riderId: string, t: number) => {
      const end = cutAt.get(riderId);
      return end === null || end === undefined || t < end;
    };

    const known = new Set(riders.map((r) => r.id));
    const fullRaw = new Map<string, KomTrackPoint[]>();
    for (const f of this.publicFrames(event)) {
      for (const [riderId, lat, lng, distM] of f.p) {
        if (!known.has(riderId) || !beforeCut(riderId, f.t)) continue;
        let list = fullRaw.get(riderId);
        if (!list) fullRaw.set(riderId, (list = []));
        list.push({ t: f.t, lat, lng, distM });
      }
    }
    const routeLenM = route.points[route.points.length - 1]!.distM;
    const tracks: { riderId: string; points: KomTrackPoint[] }[] = [];
    for (const [riderId, rawPts] of fullRaw) {
      const entryIdx = findTrueRouteEntryIndex(rawPts, routeLenM);
      const points = entryIdx > 0 ? rawPts.slice(entryIdx) : rawPts;
      if (points.length > 0) tracks.push({ riderId, points });
    }
    return computeMarkerBoards(route.points, route.markers, tracks, RECAP_BOARD_MAX_ENTRIES);
  }

  // ───────────── 簽章網址 ─────────────

  private sign(photoId: string, exp: number): string {
    return createHmac('sha256', this.secret).update(`${photoId}.${exp}`).digest('base64url').slice(0, 32);
  }

  /** 期限取整點，同一小時內網址相同，瀏覽器可以快取 */
  signedImageUrl(photoId: string): string {
    const hour = 3600;
    const exp = Math.ceil((this.deps.clock() / 1000 + SIGNATURE_TTL_S) / hour) * hour;
    return `${API.recapPhotoImage(photoId)}?exp=${exp}&sig=${this.sign(photoId, exp)}`;
  }

  verifyImageSignature(photoId: string, exp: string | undefined, sig: string | undefined): 'valid' | 'expired' | 'invalid' {
    if (!exp || !sig || !/^\d{1,12}$/.test(exp)) return 'invalid';
    const expN = Number(exp);
    const want = Buffer.from(this.sign(photoId, expN));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return 'invalid';
    const now = this.deps.clock();
    if (expN * 1000 < now || expN * 1000 > now + (SIGNATURE_TTL_S + 3600) * 1000) return 'expired';
    return 'valid';
  }

  verifyImage(photoId: string, exp: string | undefined, sig: string | undefined): boolean {
    return this.verifyImageSignature(photoId, exp, sig) === 'valid';
  }

  toPhoto(row: PhotoRow): RecapPhoto {
    return {
      id: row.id,
      eventId: row.eventId,
      uploader: { kind: row.uploaderKind, riderId: row.uploaderRiderId, name: row.uploaderName },
      takenAt: row.takenAt,
      lat: row.lat,
      lng: row.lng,
      routeDistM: row.routeDistM,
      placement: row.placement,
      caption: row.caption,
      imageUrl: this.signedImageUrl(row.id),
      width: row.width,
      height: row.height,
      createdAt: row.createdAt,
    };
  }

  /** 依 routeDistM（沒有就依拍攝時間）排序 */
  listPhotos(eventId: string): RecapPhoto[] {
    return this.store
      .listPhotos(eventId)
      .sort(
        (a, b) =>
          (a.routeDistM ?? Infinity) - (b.routeDistM ?? Infinity) ||
          (a.takenAt ?? a.createdAt) - (b.takenAt ?? b.createdAt),
      )
      .map((r) => this.toPhoto(r));
  }

  // ───────────── 位置判斷 ─────────────

  private routeDistFor(event: RideEvent, lat: number, lng: number): number | null {
    const points = this.routePoints(event);
    if (!points) return null;
    const p = projectOntoRoute(points, { lat, lng }, { ts: 0, maxOffsetM: PHOTO_MAX_ROUTE_OFFSET_M });
    return p ? Math.round(p.routeDistM * 10) / 10 : null;
  }

  /** 用拍攝時間對車手的公開重播軌跡：最近一筆差距不超過上限；前後兩筆都在上限內時內插 */
  private positionAtTime(event: RideEvent, riderId: string, t: number): { lat: number; lng: number } | null {
    const frames = this.publicFrames(event);
    let prev: { t: number; lat: number; lng: number } | null = null;
    let next: { t: number; lat: number; lng: number } | null = null;
    for (const f of frames as ReplayFrame[]) {
      const pt = f.p.find((p) => p[0] === riderId);
      if (!pt) continue;
      const cur = { t: f.t, lat: pt[1], lng: pt[2] };
      if (f.t <= t) prev = cur;
      else {
        next = cur;
        break;
      }
    }
    const okPrev = prev && t - prev.t <= RECAP_TIME_MATCH_MAX_GAP_MS ? prev : null;
    const okNext = next && next.t - t <= RECAP_TIME_MATCH_MAX_GAP_MS ? next : null;
    if (okPrev && okNext) {
      const span = okNext.t - okPrev.t;
      const k = span > 0 ? (t - okPrev.t) / span : 0;
      return { lat: okPrev.lat + (okNext.lat - okPrev.lat) * k, lng: okPrev.lng + (okNext.lng - okPrev.lng) * k };
    }
    const one = okPrev ?? okNext;
    return one ? { lat: one.lat, lng: one.lng } : null;
  }

  // ───────────── 照片上傳與修改 ─────────────

  upload(
    event: RideEvent,
    uploader: Uploader,
    meta: UploadRecapPhotoMeta,
    image: Uint8Array,
  ): { ok: true; photo: RecapPhoto } | UploadError {
    const now = this.deps.clock();
    if (now < event.startsAt) return { ok: false, code: 'ride_not_started', message: '活動還沒開始，開始後才能上傳照片' };
    if (now > event.endsAt + UPLOAD_GRACE_AFTER_END_MS) {
      return { ok: false, code: 'recap_closed', message: '活動結束超過 30 天，不能再上傳照片' };
    }
    if (this.store.countPhotos(event.id) >= RECAP_PHOTOS_PER_EVENT_MAX) {
      return { ok: false, code: 'photo_limit_reached', message: `這場活動的照片已達上限（${RECAP_PHOTOS_PER_EVENT_MAX} 張）` };
    }
    const maxPerRider = event.recapPhotosPerRider ?? RECAP_PHOTOS_PER_RIDER_MAX;
    if (uploader.kind === 'rider' && this.store.countPhotos(event.id, uploader.rider.id) >= maxPerRider) {
      return {
        ok: false,
        code: 'photo_limit_reached',
        message: maxPerRider === 0 ? '這場活動不開放車手上傳照片' : `每位車手最多上傳 ${maxPerRider} 張`,
      };
    }
    const jpeg = parseJpeg(image);
    if (!jpeg) return { ok: false, code: 'invalid_image', message: '只接受 JPEG 照片' };

    // 位置判斷順序：照片內 GPS → 拍攝時間對軌跡 → 手動點位置
    let where: { lat: number; lng: number; placement: RecapPhoto['placement'] } | null = null;
    if (meta.gps) where = { ...meta.gps, placement: 'gps' };
    if (!where && meta.takenAt !== null) {
      const riderId = uploader.kind === 'rider' ? uploader.rider.id : (meta.matchRiderId ?? null);
      if (riderId && this.deps.riders.get(riderId)?.eventId === event.id) {
        const at = this.positionAtTime(event, riderId, meta.takenAt);
        if (at) where = { ...at, placement: 'time' };
      }
    }
    if (!where && meta.manual) where = { ...meta.manual, placement: 'manual' };
    if (!where) {
      return { ok: false, code: 'photo_needs_location', message: '照片沒有位置，請在地圖上點選拍攝地點' };
    }

    const id = randomUUID();
    const row: PhotoRow = {
      id,
      eventId: event.id,
      uploaderKind: uploader.kind,
      uploaderRiderId: uploader.kind === 'rider' ? uploader.rider.id : null,
      uploaderName: uploader.kind === 'rider' ? uploader.rider.name : '主辦',
      takenAt: meta.takenAt,
      lat: where.lat,
      lng: where.lng,
      routeDistM: this.routeDistFor(event, where.lat, where.lng),
      placement: where.placement,
      caption: cleanCaption(meta.caption),
      width: jpeg.width,
      height: jpeg.height,
      createdAt: now,
    };
    const file = this.photoPath(event.id, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, jpeg.bytes);
    try {
      this.store.insertPhoto(row);
    } catch (err) {
      fs.rmSync(file, { force: true });
      throw err;
    }
    return { ok: true, photo: this.toPhoto(row) };
  }

  readPhotoFile(photo: PhotoRow): Buffer {
    return fs.readFileSync(this.photoPath(photo.eventId, photo.id));
  }

  patchPhoto(event: RideEvent, photo: PhotoRow, patch: PatchRecapPhotoRequest): RecapPhoto {
    if (patch.manual) {
      this.store.updatePhoto(photo.id, {
        lat: patch.manual.lat,
        lng: patch.manual.lng,
        routeDistM: this.routeDistFor(event, patch.manual.lat, patch.manual.lng),
        placement: 'manual',
      });
    }
    if (patch.caption !== undefined) this.store.updatePhoto(photo.id, { caption: cleanCaption(patch.caption) });
    return this.toPhoto(this.store.getPhoto(photo.id)!);
  }

  deletePhoto(photo: PhotoRow): void {
    this.store.deletePhoto(photo.id);
    fs.rmSync(this.photoPath(photo.eventId, photo.id), { force: true });
  }

  /** 刪除活動時一併通知（影片工作） */
  onDeleteEvent(fn: (eventId: string) => void): void {
    this.deleteHooks.push(fn);
  }

  /** 刪除活動：成績、照片紀錄與整個照片資料夾 */
  deleteEvent(eventId: string): void {
    for (const fn of this.deleteHooks) fn(eventId);
    this.buffer = this.buffer.filter((r) => r.eventId !== eventId);
    this.store.deleteEvent(eventId);
    fs.rmSync(path.join(this.photoRoot, eventId), { recursive: true, force: true });
  }

  /** 跟重播軌跡一起清：保留 REPLAY_RETENTION_MS，過期的成績序列與照片（含檔案）一併刪除 */
  prune(now = this.deps.clock()): void {
    for (const photo of this.store.prune(now - REPLAY_RETENTION_MS)) {
      fs.rmSync(this.photoPath(photo.eventId, photo.id), { force: true });
    }
  }

  dispose(): void {
    this.flush();
  }
}

function cleanCaption(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = sanitizeChatText(raw);
  return text === '' ? null : text;
}
