import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  MAX_SUPPORT_VEHICLES, RIDER_COLORS, type SupportInvite, type SupportPosition, type SupportVehicle,
} from '@cgel/shared';
import { POSITION_MAX_AGE_MS } from '../../../../packages/shared/src/liveSnapshot.js';
import { migrate } from '../db.js';
import { newLinkToken, type EventStore } from '../events/store.js';

const SCHEMA = `
CREATE TABLE support_vehicles (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  invite_token TEXT NOT NULL UNIQUE,
  token_hash TEXT UNIQUE,
  last_report_at INTEGER
);
CREATE INDEX support_event ON support_vehicles(event_id);
`;

type Identity = Pick<SupportVehicle, 'id' | 'name' | 'color'> & { eventId: string };
// 車手的 tracker_id 固定為 16 碼十六進位。補給車使用獨立前綴與索引。
export const SUPPORT_TRACKER_PREFIX = 'sv';
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

/** sharing_since 為 NULL 表示下線，否則是本次分享的起點。座標只留在記憶體。 */
export class SupportStore {
  private readonly db: DatabaseSync;
  private readonly positions = new Map<string, Map<string, SupportVehicle>>();

  constructor(events: EventStore) {
    // 與活動共用連線，包含測試注入的 :memory: 資料庫。
    this.db = events.db;
    migrate(this.db, 'support/001_vehicles', SCHEMA);
    migrate(this.db, 'support/002_tracker_id', `
      ALTER TABLE support_vehicles ADD COLUMN tracker_id TEXT;
      CREATE UNIQUE INDEX support_tracker_id ON support_vehicles(tracker_id);
    `);
    migrate(this.db, 'support/003_sharing_since', `
      ALTER TABLE support_vehicles ADD COLUMN sharing_since INTEGER;
    `);
  }

  private isOpen(eventId: string, now: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM events WHERE id = ? AND ends_at > ?')
      .get(eventId, now);
  }

  list(eventId: string, now: number): SupportInvite[] {
    const rows = this.db.prepare(`SELECT id, name, color, invite_token AS inviteToken,
      last_report_at AS lastReportAt, sharing_since AS since
      FROM support_vehicles WHERE event_id = ? ORDER BY rowid`)
      .all(eventId) as (Omit<SupportInvite, 'sharing'> & { since: number | null })[];
    const open = this.isOpen(eventId, now);
    return rows.map(({ since, ...row }) => ({ ...row, sharing: open && since !== null }));
  }

  create(eventId: string, name: string, now: number): SupportInvite | null {
    const existing = this.list(eventId, now);
    if (existing.length >= MAX_SUPPORT_VEHICLES) return null;
    const color = RIDER_COLORS.find(c => !existing.some(v => v.color === c))!;
    const id = randomUUID();
    const inviteToken = newLinkToken();
    this.db.prepare('INSERT INTO support_vehicles (id, event_id, name, color, invite_token) VALUES (?,?,?,?,?)')
      .run(id, eventId, name, color, inviteToken);
    return { id, name, color, inviteToken, sharing: false, lastReportAt: null };
  }

  rename(eventId: string, id: string, name: string): boolean {
    const result = this.db.prepare('UPDATE support_vehicles SET name = ? WHERE event_id = ? AND id = ?')
      .run(name, eventId, id);
    const vehicles = this.positions.get(eventId);
    const position = vehicles?.get(id);
    if (vehicles && position) vehicles.set(id, { ...position, name });
    return !!result.changes;
  }

  remove(eventId: string, id: string): boolean {
    const result = this.db.prepare('DELETE FROM support_vehicles WHERE event_id = ? AND id = ?').run(eventId, id);
    this.positions.get(eventId)?.delete(id);
    return !!result.changes;
  }

  invited(token: string): Identity | undefined {
    return this.db.prepare('SELECT id, event_id AS eventId, name, color FROM support_vehicles WHERE invite_token = ?')
      .get(token) as Identity | undefined;
  }

  /** 每台車同時只有一個回報端。重開邀請先下線，舊頁面不能再回報。 */
  exchange(vehicle: Identity) {
    const supportToken = newLinkToken();
    const nextId = SUPPORT_TRACKER_PREFIX + randomBytes(10).toString('hex');
    const row = this.db.prepare(`UPDATE support_vehicles
      SET token_hash = ?, tracker_id = COALESCE(tracker_id, ?), sharing_since = NULL
      WHERE id = ? RETURNING tracker_id AS trackerId`)
      .get(digest(supportToken), nextId, vehicle.id) as { trackerId: string };
    this.positions.get(vehicle.eventId)?.delete(vehicle.id);
    return { supportToken, trackerId: row.trackerId };
  }

  findByTrackerId(id: string): Identity | undefined {
    return this.db.prepare('SELECT id, event_id AS eventId, name, color FROM support_vehicles WHERE tracker_id = ?')
      .get(id) as Identity | undefined;
  }

  authenticate(token: string | null): Identity | undefined {
    if (!token) return;
    return this.db.prepare('SELECT id, event_id AS eventId, name, color FROM support_vehicles WHERE token_hash = ?')
      .get(digest(token)) as Identity | undefined;
  }

  setSharing({ eventId, id }: Identity, sharing: boolean, now: number): void {
    if (sharing && !this.isOpen(eventId, now)) return;
    this.db.prepare(`UPDATE support_vehicles
      SET sharing_since = CASE WHEN ? THEN COALESCE(sharing_since, ?) ELSE NULL END
      WHERE event_id = ? AND id = ?`).run(Number(sharing), now, eventId, id);
    if (!sharing) this.positions.get(eventId)?.delete(id);
  }

  report({ eventId, id, name, color }: Identity, pos: SupportPosition, now: number) {
    const row = this.db.prepare('SELECT sharing_since AS since FROM support_vehicles WHERE event_id = ? AND id = ?')
      .get(eventId, id) as { since: number | null } | undefined;
    if (row?.since == null || !this.isOpen(eventId, now)) return 'offline';
    const ts = Math.min(pos.ts, now);
    // Traccar 可能補送下線期間緩存的座標，重新分享後也不能公開。
    if (ts < row.since) return 'stale';
    const vehicles = this.positions.get(eventId) ?? new Map<string, SupportVehicle>();
    const previous = vehicles.get(id)?.ts;
    if (now - ts > POSITION_MAX_AGE_MS || (previous != null && ts < previous)) return 'stale';
    this.db.prepare('UPDATE support_vehicles SET last_report_at = ? WHERE id = ?').run(now, id);
    vehicles.set(id, {
      id, name, color, sharing: true, ts, lat: pos.lat, lng: pos.lng,
      speedMps: pos.speedMps ?? null, headingDeg: pos.headingDeg ?? null,
    });
    this.positions.set(eventId, vehicles);
    return 'ok';
  }

  visible(eventId: string, now: number): SupportVehicle[] {
    const vehicles = this.positions.get(eventId);
    if (!vehicles?.size || !this.isOpen(eventId, now)) return [];
    return [...vehicles.values()].filter(v => v.ts !== null && now - v.ts <= POSITION_MAX_AGE_MS);
  }

  /** 即使沒人移動也要觸發一次廣播，讓收看端移除過期標記。 */
  expire(eventId: string, now: number): boolean {
    const vehicles = this.positions.get(eventId);
    if (!vehicles) return false;
    let changed = false;
    for (const [id, v] of vehicles) {
      if (v.ts !== null && now - v.ts > POSITION_MAX_AGE_MS) {
        vehicles.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  clear(eventId: string): void {
    this.db.prepare('UPDATE support_vehicles SET sharing_since = NULL WHERE event_id = ? AND sharing_since IS NOT NULL')
      .run(eventId);
    this.positions.delete(eventId);
  }
}
