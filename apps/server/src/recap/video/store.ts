import type { DatabaseSync } from 'node:sqlite';
import type { RecapVideoStatus, RecapVideoTemplate } from '@cgel/shared';
import { migrate } from '../../db.js';

const MIGRATION_001 = `
CREATE TABLE recap_video_jobs (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  rider_id TEXT,
  template TEXT NOT NULL,
  photos_key TEXT NOT NULL,
  status TEXT NOT NULL,
  progress REAL,
  error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  duration_ms INTEGER,
  size_bytes INTEGER
);
CREATE INDEX recap_video_jobs_event ON recap_video_jobs(event_id, created_at);
CREATE INDEX recap_video_jobs_status ON recap_video_jobs(status, created_at);
`;

const MIGRATION_002 = `
ALTER TABLE recap_video_jobs ADD COLUMN file_path TEXT;
`;

/** 等待地圖資料：已排定第 wait_attempt 次重試、下次時間 wait_next_at；wait_since 是第一次進入等待的時間（用來決定何時放棄） */
const MIGRATION_003 = `
ALTER TABLE recap_video_jobs ADD COLUMN wait_attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recap_video_jobs ADD COLUMN wait_next_at INTEGER;
ALTER TABLE recap_video_jobs ADD COLUMN wait_since INTEGER;
`;

export interface VideoJobRow {
  id: string;
  eventId: string;
  riderId: string | null;
  template: RecapVideoTemplate;
  photosKey: string;
  status: RecapVideoStatus;
  progress: number | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  sizeBytes: number | null;
  filePath: string | null;
  /** 已排定的地圖資料重試次數；0 = 沒有在等 */
  waitAttempt: number;
  /** waiting_map 時的下次重試時間（epoch ms） */
  waitNextAt: number | null;
  /** 第一次進入等待的時間 */
  waitSince: number | null;
}

interface JobDb {
  id: string;
  event_id: string;
  rider_id: string | null;
  template: RecapVideoTemplate;
  photos_key: string;
  status: RecapVideoStatus;
  progress: number | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  duration_ms: number | null;
  size_bytes: number | null;
  file_path: string | null;
  wait_attempt: number | null;
  wait_next_at: number | null;
  wait_since: number | null;
}

const toRow = (r: JobDb): VideoJobRow => ({
  id: r.id,
  eventId: r.event_id,
  riderId: r.rider_id,
  template: r.template,
  photosKey: r.photos_key,
  status: r.status,
  progress: r.progress,
  error: r.error,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  durationMs: r.duration_ms,
  sizeBytes: r.size_bytes,
  filePath: r.file_path ?? null,
  waitAttempt: Number(r.wait_attempt ?? 0),
  waitNextAt: r.wait_next_at ?? null,
  waitSince: r.wait_since ?? null,
});

export class VideoStore {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, 'recap/video/001_jobs', MIGRATION_001);
    migrate(db, 'recap/video/002_file_path', MIGRATION_002);
    migrate(db, 'recap/video/003_map_wait', MIGRATION_003);
  }

  insert(j: Omit<VideoJobRow, 'filePath' | 'waitAttempt' | 'waitNextAt' | 'waitSince'> & { filePath?: string | null }): void {
    this.db
      .prepare(
        `INSERT INTO recap_video_jobs (id, event_id, rider_id, template, photos_key, status, progress, error, created_at, file_path)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      )
      .run(j.id, j.eventId, j.riderId, j.template, j.photosKey, j.status, j.createdAt, j.filePath ?? null);
  }

  get(id: string): VideoJobRow | null {
    const r = this.db.prepare('SELECT * FROM recap_video_jobs WHERE id = ?').get(id) as JobDb | undefined;
    return r ? toRow(r) : null;
  }

  listByEvent(eventId: string, riderId?: string): VideoJobRow[] {
    const rows = riderId
      ? this.db
          .prepare('SELECT * FROM recap_video_jobs WHERE event_id = ? AND rider_id = ? ORDER BY created_at DESC, rowid DESC')
          .all(eventId, riderId)
      : this.db
          .prepare('SELECT * FROM recap_video_jobs WHERE event_id = ? ORDER BY created_at DESC, rowid DESC')
          .all(eventId);
    return (rows as unknown as JobDb[]).map(toRow);
  }

  /** 車手看到的列表：自己的所有工作，加上該活動的公版（rider_id IS NULL：3D 地圖版、手繪版與舊的衛星空拍版） */
  listByEventForRider(eventId: string, riderId: string): VideoJobRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM recap_video_jobs
         WHERE event_id = ? AND (rider_id = ? OR rider_id IS NULL)
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(eventId, riderId);
    return (rows as unknown as JobDb[]).map(toRow);
  }

  /** 該場活動最新已完成的手繪風公版工作 */
  findLatestDoneCuteBase(eventId: string): VideoJobRow | null {
    const r = this.db
      .prepare(
        `SELECT * FROM recap_video_jobs
         WHERE event_id = ? AND rider_id IS NULL AND template = 'cute' AND status = 'done'
         ORDER BY finished_at DESC, created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(eventId) as JobDb | undefined;
    return r ? toRow(r) : null;
  }

  /** 同一個人、風格、照片組且還有效（queued、rendering、done）的工作 */
  findActive(eventId: string, riderId: string | null, template: RecapVideoTemplate, photosKey: string): VideoJobRow | null {
    const r = this.db
      .prepare(
        `SELECT * FROM recap_video_jobs
         WHERE event_id = ? AND rider_id IS ? AND template = ? AND photos_key = ?
           AND status IN ('queued','waiting_map','rendering','done')
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(eventId, riderId, template, photosKey) as JobDb | undefined;
    return r ? toRow(r) : null;
  }

  /** 依建立順序，狀態為 queued 的工作 */
  queued(): VideoJobRow[] {
    const rows = this.db
      .prepare("SELECT * FROM recap_video_jobs WHERE status = 'queued' ORDER BY created_at, rowid")
      .all() as unknown as JobDb[];
    return rows.map(toRow);
  }

  /** 等待地圖資料的工作，下次重試時間早的在前 */
  waiting(): VideoJobRow[] {
    const rows = this.db
      .prepare("SELECT * FROM recap_video_jobs WHERE status = 'waiting_map' ORDER BY wait_next_at, rowid")
      .all() as unknown as JobDb[];
    return rows.map(toRow);
  }

  /** 地圖資料沒取齊：排定第 attempt 次重試。不佔渲染佇列 */
  markWaitingMap(id: string, attempt: number, nextAt: number, since: number): void {
    this.db
      .prepare(
        "UPDATE recap_video_jobs SET status = 'waiting_map', progress = NULL, started_at = NULL, wait_attempt = ?, wait_next_at = ?, wait_since = ? WHERE id = ?",
      )
      .run(attempt, nextAt, since, id);
  }

  /** 重試時間到：回到排隊（保留重試次數，畫面顯示「正在重試」） */
  requeueWaiting(id: string): void {
    this.db
      .prepare("UPDATE recap_video_jobs SET status = 'queued', wait_next_at = NULL WHERE id = ? AND status = 'waiting_map'")
      .run(id);
  }

  /** 地圖資料取齊了，清掉等待紀錄 */
  clearWait(id: string): void {
    this.db.prepare('UPDATE recap_video_jobs SET wait_attempt = 0, wait_next_at = NULL, wait_since = NULL WHERE id = ?').run(id);
  }

  countRendering(): number {
    const r = this.db.prepare("SELECT COUNT(*) AS n FROM recap_video_jobs WHERE status = 'rendering'").get() as { n: number };
    return Number(r.n);
  }

  /** server 重啟：原本 rendering 的工作回到 queued 重錄 */
  requeueRendering(): number {
    const r = this.db
      .prepare("UPDATE recap_video_jobs SET status = 'queued', progress = NULL, started_at = NULL WHERE status = 'rendering'")
      .run();
    return Number(r.changes);
  }

  markRendering(id: string, now: number): void {
    this.db
      .prepare("UPDATE recap_video_jobs SET status = 'rendering', progress = 0, started_at = ? WHERE id = ?")
      .run(now, id);
  }

  setProgress(id: string, progress: number): void {
    this.db.prepare("UPDATE recap_video_jobs SET progress = ? WHERE id = ? AND status = 'rendering'").run(progress, id);
  }

  markDone(id: string, now: number, durationMs: number, sizeBytes: number, filePath: string | null = null): void {
    this.db
      .prepare(
        "UPDATE recap_video_jobs SET status = 'done', progress = 1, error = NULL, wait_attempt = 0, wait_next_at = NULL, wait_since = NULL, finished_at = ?, duration_ms = ?, size_bytes = ?, file_path = ? WHERE id = ?",
      )
      .run(now, durationMs, sizeBytes, filePath, id);
  }

  markFailed(id: string, now: number, error: string): void {
    this.db
      .prepare(
        "UPDATE recap_video_jobs SET status = 'failed', progress = NULL, error = ?, finished_at = ?, wait_attempt = 0, wait_next_at = NULL, wait_since = NULL WHERE id = ?",
      )
      .run(error, now, id);
  }

  deleteJob(id: string): void {
    this.db.prepare('DELETE FROM recap_video_jobs WHERE id = ?').run(id);
  }

  /** 刪除活動：回傳被刪的工作（呼叫端負責刪檔） */
  deleteEvent(eventId: string): VideoJobRow[] {
    const rows = this.listByEvent(eventId);
    this.db.prepare('DELETE FROM recap_video_jobs WHERE event_id = ?').run(eventId);
    return rows;
  }

  /** 結束時間早於 beforeMs 的 done／failed 工作 */
  expired(beforeMs: number): VideoJobRow[] {
    const rows = this.db
      .prepare("SELECT * FROM recap_video_jobs WHERE status IN ('done','failed') AND finished_at < ?")
      .all(beforeMs) as unknown as JobDb[];
    return rows.map(toRow);
  }
}
