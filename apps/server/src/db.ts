import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

let db: DatabaseSync | undefined;

/**
 * 整個 server 共用的 SQLite 連線。測試時設 DATA_DIR 指到暫存目錄，
 * 或呼叫 openDb(':memory:') 取得獨立的資料庫。
 */
export function getDb(): DatabaseSync {
  if (!db) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    db = openDb(path.join(config.dataDir, 'cgel.sqlite'));
  }
  return db;
}

export function openDb(file: string): DatabaseSync {
  const conn = new DatabaseSync(file);
  conn.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  conn.exec(
    'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)',
  );
  return conn;
}

/**
 * 各模組用自己的前綴註冊 schema（例如 'events/001_init'）。同名只會執行一次。
 * 已套用的 migration 不可修改內容，要改 schema 就新增一筆。
 */
export function migrate(conn: DatabaseSync, name: string, sql: string): void {
  const done = conn.prepare('SELECT 1 FROM _migrations WHERE name = ?').get(name);
  if (done) return;
  conn.exec('BEGIN');
  try {
    conn.exec(sql);
    conn.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, Date.now());
    conn.exec('COMMIT');
  } catch (err) {
    conn.exec('ROLLBACK');
    throw err;
  }
}
