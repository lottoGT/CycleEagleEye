import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_MAX_RIDERS,
  EXTERNAL_LINK_TTL_AFTER_END_MS,
  eventStatusAt,
  EventRegion,
  type CreateEventRequest,
  type EventLinks,
  type RideEvent,
  type UpdateEventRequest,
} from '@cgel/shared';
import { migrate } from '../db.js';

const SCHEMA = `
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  rules_json TEXT NOT NULL,
  meeting_point TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  route_id TEXT,
  rider_invite_token TEXT NOT NULL UNIQUE,
  spectator_token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

interface EventRow {
  id: string;
  title: string;
  description: string;
  rules_json: string;
  meeting_point: string;
  starts_at: number;
  ends_at: number;
  route_id: string | null;
  region: string;
  max_riders: number;
  recap_photos_per_rider: number | null;
  external_links_expire_at: number | null;
  trashed_at: number | null;
  leader_rider_id: string | null;
  leader_tracking_radius_km: number | null;
  privacy_endpoint_m: number | null;
  rider_invite_token: string;
  spectator_token: string;
  created_at: number;
}

/** 連結 token：24 bytes（192 bits）crypto 隨機值。主辦人要能再次取得連結，所以存原值（不是雜湊）。 */
export function newLinkToken(): string {
  return randomBytes(24).toString('base64url');
}

export type Clock = () => number;

export class EventStore {
  constructor(
    readonly db: DatabaseSync,
    private readonly clock: Clock,
  ) {
    migrate(db, 'events/001_init', SCHEMA);
    migrate(db, 'events/002_region', `ALTER TABLE events ADD COLUMN region TEXT NOT NULL DEFAULT 'TW';`);
    migrate(
      db,
      'events/003_recap_photos_per_rider',
      `ALTER TABLE events ADD COLUMN recap_photos_per_rider INTEGER;`,
    );
    migrate(
      db,
      'events/004_external_links_expire_at',
      `ALTER TABLE events ADD COLUMN external_links_expire_at INTEGER;`,
    );
    migrate(
      db,
      'events/005_trashed_at',
      `ALTER TABLE events ADD COLUMN trashed_at INTEGER;`,
    );
    migrate(
      db,
      'events/006_leader_tracking',
      `ALTER TABLE events ADD COLUMN leader_rider_id TEXT;
ALTER TABLE events ADD COLUMN leader_tracking_radius_km REAL;`,
    );
    migrate(
      db,
      'events/007_privacy_endpoint',
      `ALTER TABLE events ADD COLUMN privacy_endpoint_m INTEGER;`,
    );
    migrate(
      db,
      'events/008_max_riders',
      `ALTER TABLE events ADD COLUMN max_riders INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_RIDERS};`,
    );
  }

  private toEvent(row: EventRow): RideEvent {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      rules: JSON.parse(row.rules_json) as string[],
      meetingPoint: row.meeting_point,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      routeId: row.route_id,
      // 資料庫裡若有認不得的值（例如之後拿掉的國家），退回台灣
      region: EventRegion.catch('TW').parse(row.region),
      maxRiders: row.max_riders,
      ...(row.recap_photos_per_rider !== null && row.recap_photos_per_rider !== undefined
        ? { recapPhotosPerRider: row.recap_photos_per_rider }
        : {}),
      ...(row.privacy_endpoint_m !== null && row.privacy_endpoint_m !== undefined
        ? { privacyEndpointM: row.privacy_endpoint_m }
        : {}),
      status: eventStatusAt(row.starts_at, row.ends_at, this.clock()),
      createdAt: row.created_at,
      leaderRiderId: row.leader_rider_id ?? null,
      leaderTrackingRadiusKm: row.leader_tracking_radius_km ?? null,
      trashedAt: row.trashed_at ?? null,
    };
  }

  private row(id: string): EventRow | undefined {
    return this.db.prepare('SELECT * FROM events WHERE id = ?').get(id) as EventRow | undefined;
  }

  create(req: CreateEventRequest): RideEvent {
    const id = randomUUID();
    const now = this.clock();
    this.db
      .prepare(
        `INSERT INTO events (id, title, description, rules_json, meeting_point, starts_at, ends_at,
           route_id, region, max_riders, recap_photos_per_rider, leader_rider_id, leader_tracking_radius_km,
           privacy_endpoint_m, rider_invite_token, spectator_token, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        req.title,
        req.description,
        JSON.stringify(req.rules),
        req.meetingPoint,
        req.startsAt,
        req.endsAt,
        req.routeId,
        req.region ?? 'TW',
        req.maxRiders ?? DEFAULT_MAX_RIDERS,
        req.recapPhotosPerRider ?? null,
        req.leaderRiderId ?? null,
        req.leaderTrackingRadiusKm ?? null,
        req.privacyEndpointM ?? null,
        newLinkToken(),
        newLinkToken(),
        now,
        now,
      );
    return this.get(id) as RideEvent;
  }

  get(id: string): RideEvent | null {
    const row = this.row(id);
    return row ? this.toEvent(row) : null;
  }

  /** 依開始時間由新到舊（預設排除垃圾桶裡的活動） */
  list(): RideEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE trashed_at IS NULL ORDER BY starts_at DESC')
      .all() as unknown as EventRow[];
    return rows.map((r) => this.toEvent(r));
  }

  /** 垃圾桶裡的活動：依移入時間由新到舊 */
  listTrashed(): RideEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC, starts_at DESC')
      .all() as unknown as EventRow[];
    return rows.map((r) => this.toEvent(r));
  }

  isTrashed(id: string): boolean {
    const row = this.row(id);
    return row !== undefined && row.trashed_at !== null;
  }

  /**
   * 提早完成活動（規則見 @cgel/shared rideLog.ts FinishEvent 註解）：
   * - 進行中：endsAt 改為 now
   * - 未開始：event_not_started
   * - 已結束：冪等回傳原活動，不改 endsAt
   */
  finish(
    id: string,
  ): { ok: true; event: RideEvent; changed: boolean } | { ok: false; code: 'event_not_found' | 'event_not_started' } {
    const row = this.row(id);
    if (!row) return { ok: false, code: 'event_not_found' };
    const now = this.clock();
    const status = eventStatusAt(row.starts_at, row.ends_at, now);
    if (status === 'scheduled') return { ok: false, code: 'event_not_started' };
    if (status === 'ended') return { ok: true, event: this.toEvent(row), changed: false };
    this.db.prepare('UPDATE events SET ends_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
    return { ok: true, event: this.get(id) as RideEvent, changed: true };
  }

  /**
   * 移到垃圾桶（冪等，不刪任何資料）：進行中的活動回 event_live。
   */
  trash(
    id: string,
  ): { ok: true; event: RideEvent; changed: boolean } | { ok: false; code: 'event_not_found' | 'event_live' } {
    const row = this.row(id);
    if (!row) return { ok: false, code: 'event_not_found' };
    if (row.trashed_at !== null) return { ok: true, event: this.toEvent(row), changed: false };
    const now = this.clock();
    if (eventStatusAt(row.starts_at, row.ends_at, now) === 'live') return { ok: false, code: 'event_live' };
    this.db.prepare('UPDATE events SET trashed_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
    return { ok: true, event: this.get(id) as RideEvent, changed: true };
  }

  /** 從垃圾桶還原（冪等） */
  restore(id: string): { ok: true; event: RideEvent; changed: boolean } | { ok: false; code: 'event_not_found' } {
    const row = this.row(id);
    if (!row) return { ok: false, code: 'event_not_found' };
    if (row.trashed_at === null) return { ok: true, event: this.toEvent(row), changed: false };
    this.db.prepare('UPDATE events SET trashed_at = NULL, updated_at = ? WHERE id = ?').run(this.clock(), id);
    return { ok: true, event: this.get(id) as RideEvent, changed: true };
  }

  update(id: string, patch: UpdateEventRequest): RideEvent | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next = { ...cur, ...patch };
    const nextMeetingPoint = patch.meetingPoint !== undefined ? patch.meetingPoint : cur.meetingPoint;
    const nextPhotosPerRider =
      patch.recapPhotosPerRider !== undefined ? patch.recapPhotosPerRider : cur.recapPhotosPerRider;
    const nextLeaderRiderId = patch.leaderRiderId !== undefined ? patch.leaderRiderId : (cur.leaderRiderId ?? null);
    const nextLeaderTrackingRadiusKm =
      patch.leaderTrackingRadiusKm !== undefined
        ? patch.leaderTrackingRadiusKm
        : (cur.leaderTrackingRadiusKm ?? null);
    const nextPrivacyEndpointM =
      patch.privacyEndpointM !== undefined ? patch.privacyEndpointM : cur.privacyEndpointM;
    const nextMaxRiders = patch.maxRiders !== undefined ? patch.maxRiders : cur.maxRiders;
    this.db
      .prepare(
        `UPDATE events SET title = ?, description = ?, rules_json = ?, meeting_point = ?,
           starts_at = ?, ends_at = ?, route_id = ?, region = ?, max_riders = ?, recap_photos_per_rider = ?,
           leader_rider_id = ?, leader_tracking_radius_km = ?, privacy_endpoint_m = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        next.title,
        next.description,
        JSON.stringify(next.rules),
        nextMeetingPoint,
        next.startsAt,
        next.endsAt,
        next.routeId,
        next.region,
        nextMaxRiders,
        nextPhotosPerRider ?? null,
        nextLeaderRiderId ?? null,
        nextLeaderTrackingRadiusKm ?? null,
        nextPrivacyEndpointM ?? null,
        this.clock(),
        id,
      );
    return this.get(id);
  }

  /** 車手被移除或退出時，若他是領騎人則自動清空為 null */
  clearLeaderIf(eventId: string, riderIds: readonly string[]): boolean {
    if (riderIds.length === 0) return false;
    const row = this.row(eventId);
    if (!row || row.leader_rider_id === null || !riderIds.includes(row.leader_rider_id)) return false;
    const res = this.db
      .prepare('UPDATE events SET leader_rider_id = NULL, updated_at = ? WHERE id = ?')
      .run(this.clock(), eventId);
    return Number(res.changes) > 0;
  }

  delete(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM events WHERE id = ?').run(id).changes) > 0;
  }

  links(id: string): EventLinks | null {
    const row = this.row(id);
    return row ? { riderInviteToken: row.rider_invite_token, spectatorToken: row.spectator_token } : null;
  }

  /** 對外連結失效時間：沒手動重新開放過（含舊活動）時為 endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS */
  externalLinksExpireAt(id: string): number | null {
    const row = this.row(id);
    if (!row) return null;
    return row.external_links_expire_at ?? row.ends_at + EXTERNAL_LINK_TTL_AFTER_END_MS;
  }

  /** 對外連結是否已過期或因活動在垃圾桶中而暫停（server 端判斷；主辦人 cookie 不受影響） */
  isExternalLinkExpired(id: string, now = this.clock()): boolean {
    const row = this.row(id);
    if (!row) return false;
    if (row.trashed_at !== null) return true;
    const expireAt = row.external_links_expire_at ?? row.ends_at + EXTERNAL_LINK_TTL_AFTER_END_MS;
    return now >= expireAt;
  }

  /** 主辦人重新開放對外連結：失效時間改成「max(現在, endsAt) + EXTERNAL_LINK_TTL_AFTER_END_MS」 */
  reopenLinks(id: string): number | null {
    const now = this.clock();
    const row = this.row(id);
    if (!row) return null;
    // 活動還沒結束就按重新開放時，不可比原本的 endsAt + 7 天更早失效
    const expireAt = Math.max(now, row.ends_at) + EXTERNAL_LINK_TTL_AFTER_END_MS;
    const res = this.db
      .prepare('UPDATE events SET external_links_expire_at = ?, updated_at = ? WHERE id = ?')
      .run(expireAt, now, id);
    return Number(res.changes) > 0 ? expireAt : null;
  }

  /** 兩個 token 都換新，舊連結立即失效 */
  regenerateLinks(id: string): EventLinks | null {
    const res = this.db
      .prepare('UPDATE events SET rider_invite_token = ?, spectator_token = ?, updated_at = ? WHERE id = ?')
      .run(newLinkToken(), newLinkToken(), this.clock(), id);
    return Number(res.changes) > 0 ? this.links(id) : null;
  }

  findByToken(token: string): { role: 'rider' | 'spectator'; event: RideEvent } | null {
    const invite = this.db.prepare('SELECT * FROM events WHERE rider_invite_token = ?').get(token) as
      | EventRow
      | undefined;
    if (invite) return { role: 'rider', event: this.toEvent(invite) };
    const spec = this.db.prepare('SELECT * FROM events WHERE spectator_token = ?').get(token) as
      | EventRow
      | undefined;
    if (spec) return { role: 'spectator', event: this.toEvent(spec) };
    return null;
  }
}
