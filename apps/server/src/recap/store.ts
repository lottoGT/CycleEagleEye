import type { DatabaseSync } from 'node:sqlite';
import type { RecapPhotoPlacement } from '@cgel/shared';
import { migrate } from '../db.js';
import type { EffortSample } from './effort.js';

const MIGRATION_001 = `
CREATE TABLE recap_samples (
  event_id TEXT NOT NULL,
  rider_id TEXT NOT NULL,
  t INTEGER NOT NULL,
  power_w REAL,
  power_estimated INTEGER NOT NULL,
  speed_kph REAL,
  route_dist_m REAL,
  ridden_m REAL NOT NULL,
  ele_m REAL,
  PRIMARY KEY (event_id, rider_id, t)
);
CREATE INDEX recap_samples_t ON recap_samples(t);
CREATE TABLE recap_photos (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  uploader_kind TEXT NOT NULL,
  uploader_rider_id TEXT,
  uploader_name TEXT NOT NULL,
  taken_at INTEGER,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  route_dist_m REAL,
  placement TEXT NOT NULL,
  caption TEXT,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX recap_photos_event ON recap_photos(event_id, created_at);
CREATE TABLE recap_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export interface SampleRow extends EffortSample {
  eventId: string;
  riderId: string;
}

export interface PhotoRow {
  id: string;
  eventId: string;
  uploaderKind: 'rider' | 'host';
  uploaderRiderId: string | null;
  uploaderName: string;
  takenAt: number | null;
  lat: number;
  lng: number;
  routeDistM: number | null;
  placement: RecapPhotoPlacement;
  caption: string | null;
  width: number;
  height: number;
  createdAt: number;
}

interface PhotoDb {
  id: string;
  event_id: string;
  uploader_kind: 'rider' | 'host';
  uploader_rider_id: string | null;
  uploader_name: string;
  taken_at: number | null;
  lat: number;
  lng: number;
  route_dist_m: number | null;
  placement: RecapPhotoPlacement;
  caption: string | null;
  width: number;
  height: number;
  created_at: number;
}

const toPhoto = (r: PhotoDb): PhotoRow => ({
  id: r.id,
  eventId: r.event_id,
  uploaderKind: r.uploader_kind,
  uploaderRiderId: r.uploader_rider_id,
  uploaderName: r.uploader_name,
  takenAt: r.taken_at,
  lat: r.lat,
  lng: r.lng,
  routeDistM: r.route_dist_m,
  placement: r.placement,
  caption: r.caption,
  width: r.width,
  height: r.height,
  createdAt: r.created_at,
});

export class RecapStore {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, 'recap/001_init', MIGRATION_001);
    migrate(
      db,
      'recap/002_sample_coords',
      `ALTER TABLE recap_samples ADD COLUMN lat REAL;
ALTER TABLE recap_samples ADD COLUMN lng REAL;`,
    );
  }

  appendSamples(rows: readonly SampleRow[]): void {
    if (rows.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO recap_samples
       (event_id, rider_id, t, power_w, power_estimated, speed_kph, route_dist_m, ridden_m, ele_m, lat, lng)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.exec('BEGIN');
    try {
      for (const r of rows) {
        stmt.run(
          r.eventId,
          r.riderId,
          r.t,
          r.powerW,
          r.powerEstimated ? 1 : 0,
          r.speedKph,
          r.routeDistM,
          r.riddenM,
          r.eleM,
          r.lat ?? null,
          r.lng ?? null,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  loadSamples(eventId: string, riderId: string): EffortSample[] {
    const rows = this.db
      .prepare(
        `SELECT t, power_w, power_estimated, speed_kph, route_dist_m, ridden_m, ele_m, lat, lng
         FROM recap_samples WHERE event_id = ? AND rider_id = ? ORDER BY t`,
      )
      .all(eventId, riderId) as {
      t: number;
      power_w: number | null;
      power_estimated: number;
      speed_kph: number | null;
      route_dist_m: number | null;
      ridden_m: number;
      ele_m: number | null;
      lat: number | null;
      lng: number | null;
    }[];
    return rows.map((r) => ({
      t: r.t,
      powerW: r.power_w,
      powerEstimated: r.power_estimated === 1,
      speedKph: r.speed_kph,
      routeDistM: r.route_dist_m,
      riddenM: r.ridden_m,
      eleM: r.ele_m,
      lat: r.lat,
      lng: r.lng,
    }));
  }

  /** 每位車手第一次到達 minDistM 的時間 */
  finishTimes(eventId: string, minDistM: number): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT rider_id, MIN(t) AS t FROM recap_samples
         WHERE event_id = ? AND route_dist_m >= ? GROUP BY rider_id`,
      )
      .all(eventId, minDistM) as { rider_id: string; t: number }[];
    return new Map(rows.map((r) => [r.rider_id, r.t]));
  }

  insertPhoto(p: PhotoRow): void {
    this.db
      .prepare(
        `INSERT INTO recap_photos
         (id, event_id, uploader_kind, uploader_rider_id, uploader_name, taken_at, lat, lng, route_dist_m, placement, caption, width, height, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.id,
        p.eventId,
        p.uploaderKind,
        p.uploaderRiderId,
        p.uploaderName,
        p.takenAt,
        p.lat,
        p.lng,
        p.routeDistM,
        p.placement,
        p.caption,
        p.width,
        p.height,
        p.createdAt,
      );
  }

  getPhoto(id: string): PhotoRow | null {
    const r = this.db.prepare('SELECT * FROM recap_photos WHERE id = ?').get(id) as PhotoDb | undefined;
    return r ? toPhoto(r) : null;
  }

  listPhotos(eventId: string): PhotoRow[] {
    const rows = this.db
      .prepare('SELECT * FROM recap_photos WHERE event_id = ? ORDER BY created_at, rowid')
      .all(eventId) as unknown as PhotoDb[];
    return rows.map(toPhoto);
  }

  countPhotos(eventId: string, riderId?: string): number {
    const row = riderId
      ? this.db
          .prepare('SELECT COUNT(*) AS n FROM recap_photos WHERE event_id = ? AND uploader_rider_id = ?')
          .get(eventId, riderId)
      : this.db.prepare('SELECT COUNT(*) AS n FROM recap_photos WHERE event_id = ?').get(eventId);
    return Number((row as { n: number }).n);
  }

  updatePhoto(id: string, patch: Partial<Pick<PhotoRow, 'lat' | 'lng' | 'routeDistM' | 'placement' | 'caption'>>): void {
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    if (patch.lat !== undefined) (sets.push('lat = ?'), vals.push(patch.lat));
    if (patch.lng !== undefined) (sets.push('lng = ?'), vals.push(patch.lng));
    if (patch.routeDistM !== undefined) (sets.push('route_dist_m = ?'), vals.push(patch.routeDistM));
    if (patch.placement !== undefined) (sets.push('placement = ?'), vals.push(patch.placement));
    if (patch.caption !== undefined) (sets.push('caption = ?'), vals.push(patch.caption));
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE recap_photos SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }

  deletePhoto(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM recap_photos WHERE id = ?').run(id).changes) > 0;
  }

  /** 刪掉這場活動的成績序列與照片紀錄，回傳被刪的照片（呼叫端負責刪檔） */
  deleteEvent(eventId: string): PhotoRow[] {
    const photos = this.listPhotos(eventId);
    this.db.prepare('DELETE FROM recap_samples WHERE event_id = ?').run(eventId);
    this.db.prepare('DELETE FROM recap_photos WHERE event_id = ?').run(eventId);
    return photos;
  }

  /** 刪掉 beforeMs 以前的成績序列與照片，回傳被刪的照片（呼叫端負責刪檔） */
  prune(beforeMs: number): PhotoRow[] {
    this.db.prepare('DELETE FROM recap_samples WHERE t < ?').run(beforeMs);
    const rows = this.db.prepare('SELECT * FROM recap_photos WHERE created_at < ?').all(beforeMs) as unknown as PhotoDb[];
    this.db.prepare('DELETE FROM recap_photos WHERE created_at < ?').run(beforeMs);
    return rows.map(toPhoto);
  }

  kvGet(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM recap_kv WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  kvSet(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO recap_kv (key, value) VALUES (?, ?)').run(key, value);
  }
}
