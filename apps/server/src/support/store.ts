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
type Sharing = { since: number; position: SupportVehicle | null };
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

/** SQLite 只保留邀請、Traccar 識別碼、憑證雜湊及最後回報時間。定位和分享開關只留在記憶體。 */
export class SupportStore {
  private readonly db: DatabaseSync;
  // 沒有 key 表示下線，position 為 null 表示已開啟但尚無有效定位。
  private active = new Map<string, Map<string, Sharing>>();

  constructor(events: EventStore) {
    // 與活動共用連線，包含測試注入的 :memory: 資料庫。
    this.db = events.db;
    migrate(this.db, 'support/001_vehicles', SCHEMA);
    migrate(this.db, 'support/002_tracker_id', `
      ALTER TABLE support_vehicles ADD COLUMN tracker_id TEXT;
      CREATE UNIQUE INDEX support_tracker_id ON support_vehicles(tracker_id);
    `);
  }

  list(eventId: string, now: number): SupportInvite[] {
    const rows = this.db.prepare(`SELECT id, name, color, invite_token AS inviteToken,
      last_report_at AS lastReportAt FROM support_vehicles WHERE event_id = ? ORDER BY rowid`)
      .all(eventId) as Omit<SupportInvite, 'sharing'>[];
    const visible = new Set(this.visible(eventId, now).map(v => v.id));
    return rows.map(row => ({ ...row, sharing: visible.has(row.id) }));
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
    const live = this.active.get(eventId)?.get(id);
    if (live?.position) live.position = { ...live.position, name };
    return !!result.changes;
  }

  remove(eventId: string, id: string): boolean {
    const result = this.db.prepare('DELETE FROM support_vehicles WHERE event_id = ? AND id = ?').run(eventId, id);
    this.active.get(eventId)?.delete(id);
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
    const row = this.db.prepare(`UPDATE support_vehicles SET token_hash = ?, tracker_id = COALESCE(tracker_id, ?)
      WHERE id = ? RETURNING tracker_id AS trackerId`)
      .get(digest(supportToken), nextId, vehicle.id) as { trackerId: string };
    this.active.get(vehicle.eventId)?.delete(vehicle.id);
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
    const vehicles = this.active.get(eventId) ?? new Map<string, Sharing>();
    if (!sharing) vehicles.delete(id);
    else if (!vehicles.has(id)) vehicles.set(id, { since: now, position: null });
    this.active.set(eventId, vehicles);
  }

  report({ eventId, id, name, color }: Identity, pos: SupportPosition, now: number) {
    const sharing = this.active.get(eventId)?.get(id);
    if (!sharing) return 'offline';
    const ts = Math.min(pos.ts, now);
    // Traccar 可能補送下線期間緩存的座標，重新分享後也不能公開。
    if (ts < sharing.since) return 'stale';
    const previous = sharing.position?.ts;
    if (now - ts > POSITION_MAX_AGE_MS || (previous != null && ts < previous)) return 'stale';
    sharing.position = {
      id, name, color, sharing: true, ts, lat: pos.lat, lng: pos.lng,
      speedMps: pos.speedMps ?? null, headingDeg: pos.headingDeg ?? null,
    };
    this.db.prepare('UPDATE support_vehicles SET last_report_at = ? WHERE id = ?').run(now, id);
    return 'ok';
  }

  visible(eventId: string, now: number): SupportVehicle[] {
    const result: SupportVehicle[] = [];
    for (const { position: v } of this.active.get(eventId)?.values() ?? []) {
      if (v?.sharing && v.ts !== null && now - v.ts <= POSITION_MAX_AGE_MS) result.push(v);
    }
    return result;
  }

  /** 即使沒人移動也要觸發一次廣播，讓收看端移除過期標記。 */
  expire(eventId: string, now: number): boolean {
    const vehicles = this.active.get(eventId);
    if (!vehicles) return false;
    let changed = false;
    for (const sharing of vehicles.values()) {
      const v = sharing.position;
      if (v && v.ts !== null && now - v.ts > POSITION_MAX_AGE_MS) {
        sharing.position = null;
        changed = true;
      }
    }
    return changed;
  }

  clear(eventId: string): void {
    this.active.delete(eventId);
  }
}
