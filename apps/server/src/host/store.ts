import type { DatabaseSync } from 'node:sqlite';
import type { HostSettings } from '@cgel/shared';
import { migrate } from '../db.js';

const MIGRATION_001 = `
CREATE TABLE host_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const KEY_RECAP_VIDEO_DIR = 'recapVideoDir';

export class HostSettingsStore {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, 'host/001_settings', MIGRATION_001);
  }

  getRecapVideoDir(): string | null {
    const row = this.db
      .prepare('SELECT value FROM host_settings WHERE key = ?')
      .get(KEY_RECAP_VIDEO_DIR) as { value: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as unknown;
      return typeof parsed === 'string' ? parsed : null;
    } catch {
      return row.value;
    }
  }

  setRecapVideoDir(dir: string | null, updatedAt: number): void {
    if (dir === null) {
      this.db.prepare('DELETE FROM host_settings WHERE key = ?').run(KEY_RECAP_VIDEO_DIR);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO host_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(KEY_RECAP_VIDEO_DIR, JSON.stringify(dir), updatedAt);
  }

  getSettings(): HostSettings {
    return {
      recapVideoDir: this.getRecapVideoDir(),
    };
  }
}
