/**
 * 車手自訂隱私區的資料表存取。
 *
 * 規則（packages/shared/src/privacy.ts）：
 * - 隱私區存獨立資料表，只有車手本人透過 GET/PUT API.riderPrivacyZones 讀寫。
 * - 外鍵串聯刪除：車手退出、被移除或活動刪除時自動清除。
 * - 絕不回傳給其他車手、觀戰者或主辦人。
 */
import type { DatabaseSync } from 'node:sqlite';
import { PrivacyZone, type PrivacyZone as PrivacyZoneType } from '@cgel/shared';
import { migrate } from '../db.js';
import type { Clock } from '../events/store.js';

const MIGRATION_001 = `
CREATE TABLE rider_privacy_zones (
  rider_id TEXT PRIMARY KEY REFERENCES riders(id) ON DELETE CASCADE,
  zones_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const MIGRATION_002 = `
ALTER TABLE rider_privacy_zones ADD COLUMN hide_start INTEGER NOT NULL DEFAULT 1;
ALTER TABLE rider_privacy_zones ADD COLUMN hide_end INTEGER NOT NULL DEFAULT 1;
`;

export interface RiderPrivacySettings {
  zones: PrivacyZoneType[];
  hideStart: boolean;
  hideEnd: boolean;
}

export interface RiderPrivacyInput {
  zones: readonly PrivacyZoneType[];
  hideStart?: boolean;
  hideEnd?: boolean;
}

interface ZoneRow {
  rider_id: string;
  zones_json: string;
  hide_start: number;
  hide_end: number;
}

function parseZones(raw: string): PrivacyZoneType[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: PrivacyZoneType[] = [];
    for (const item of arr) {
      const parsed = PrivacyZone.safeParse(item);
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  } catch {
    return [];
  }
}

export function normalizePrivacyZones(zones: readonly PrivacyZoneType[]): PrivacyZoneType[] {
  return zones.map((z) => {
    const trimmed = z.label?.trim();
    return {
      lat: z.lat,
      lng: z.lng,
      radiusM: z.radiusM,
      ...(trimmed ? { label: trimmed } : {}),
    };
  });
}

export class PrivacyZoneStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: Clock,
  ) {
    migrate(db, 'privacy/001_init', MIGRATION_001);
    migrate(db, 'privacy/002_endpoint_flags', MIGRATION_002);
  }

  getSettings(riderId: string): RiderPrivacySettings {
    const row = this.db
      .prepare('SELECT zones_json, hide_start, hide_end FROM rider_privacy_zones WHERE rider_id = ?')
      .get(riderId) as { zones_json: string; hide_start: number; hide_end: number } | undefined;
    if (!row) return { zones: [], hideStart: true, hideEnd: true };
    return {
      zones: parseZones(row.zones_json),
      hideStart: row.hide_start !== 0,
      hideEnd: row.hide_end !== 0,
    };
  }

  setSettings(riderId: string, input: RiderPrivacyInput): RiderPrivacySettings {
    const cur = this.getSettings(riderId);
    const normalized = normalizePrivacyZones(input.zones);
    const hideStart = input.hideStart ?? cur.hideStart;
    const hideEnd = input.hideEnd ?? cur.hideEnd;
    this.db
      .prepare(
        `INSERT INTO rider_privacy_zones (rider_id, zones_json, hide_start, hide_end, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(rider_id) DO UPDATE SET
           zones_json = excluded.zones_json,
           hide_start = excluded.hide_start,
           hide_end = excluded.hide_end,
           updated_at = excluded.updated_at`,
      )
      .run(riderId, JSON.stringify(normalized), hideStart ? 1 : 0, hideEnd ? 1 : 0, this.clock());
    return { zones: normalized, hideStart, hideEnd };
  }

  /** 一次讀出整場活動有儲存隱私設定的車手對應表（只供 server 內部套用過濾，不可對外輸出） */
  getSettingsByEvent(eventId: string): Map<string, RiderPrivacySettings> {
    const rows = this.db
      .prepare(
        `SELECT z.rider_id, z.zones_json, z.hide_start, z.hide_end
         FROM rider_privacy_zones z
         JOIN riders r ON r.id = z.rider_id
         WHERE r.event_id = ?`,
      )
      .all(eventId) as unknown as ZoneRow[];
    const map = new Map<string, RiderPrivacySettings>();
    for (const row of rows) {
      map.set(row.rider_id, {
        zones: parseZones(row.zones_json),
        hideStart: row.hide_start !== 0,
        hideEnd: row.hide_end !== 0,
      });
    }
    return map;
  }

  get(riderId: string): PrivacyZoneType[] {
    return this.getSettings(riderId).zones;
  }

  set(riderId: string, zones: readonly PrivacyZoneType[]): PrivacyZoneType[] {
    return this.setSettings(riderId, { zones }).zones;
  }

  /** 一次讀出整場活動有設定隱私區的車手對應表（只供 server 內部套用過濾，不可對外輸出） */
  getByEvent(eventId: string): Map<string, PrivacyZoneType[]> {
    const map = new Map<string, PrivacyZoneType[]>();
    for (const [riderId, settings] of this.getSettingsByEvent(eventId)) {
      if (settings.zones.length > 0) map.set(riderId, settings.zones);
    }
    return map;
  }

  delete(riderId: string): void {
    this.db.prepare('DELETE FROM rider_privacy_zones WHERE rider_id = ?').run(riderId);
  }
}
