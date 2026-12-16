import type { DatabaseSync } from 'node:sqlite';
import type { ReplayFrame, ReplayLog } from '@cgel/shared';
import { migrate } from '../db.js';

const MIGRATION_001 = `
CREATE TABLE replay_frames (
  event_id TEXT NOT NULL,
  t INTEGER NOT NULL,
  points TEXT NOT NULL,
  PRIMARY KEY (event_id, t)
);
`;

/** 重播軌跡：每 REPLAY_SAMPLE_MS 一筆，只有位置與里程。20 人騎 5 小時約 4–5 MB */
export class ReplayStore {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, 'replay/001_init', MIGRATION_001);
  }

  append(eventId: string, frame: ReplayFrame): void {
    this.db
      .prepare('INSERT OR REPLACE INTO replay_frames (event_id, t, points) VALUES (?, ?, ?)')
      .run(eventId, frame.t, JSON.stringify(frame.p));
  }

  load(eventId: string): ReplayLog {
    const rows = this.db
      .prepare('SELECT t, points FROM replay_frames WHERE event_id = ? ORDER BY t')
      .all(eventId) as { t: number; points: string }[];
    return { version: 1, eventId, frames: rows.map((r) => ({ t: r.t, p: JSON.parse(r.points) as ReplayFrame['p'] })) };
  }

  deleteEvent(eventId: string): void {
    this.db.prepare('DELETE FROM replay_frames WHERE event_id = ?').run(eventId);
  }

  /** 刪掉 beforeMs 以前的紀錄，回傳刪了幾筆 */
  prune(beforeMs: number): number {
    return Number(this.db.prepare('DELETE FROM replay_frames WHERE t < ?').run(beforeMs).changes);
  }
}
