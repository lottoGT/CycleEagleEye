import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CHAT_HISTORY_MAX, type ChatMessage, type ChatSenderKind, type QuickChatId } from '@cgel/shared';
import { migrate } from '../db.js';
import type { Clock } from '../events/store.js';

const MIGRATION_001 = `
CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  rider_id TEXT,
  client_id TEXT,
  nickname TEXT NOT NULL,
  text TEXT NOT NULL,
  quick_id TEXT
);
CREATE INDEX chat_messages_event ON chat_messages(event_id, sent_at);
CREATE TABLE chat_mutes (
  event_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, client_id)
);
`;

interface ChatRow {
  id: string;
  event_id: string;
  sent_at: number;
  kind: ChatSenderKind;
  rider_id: string | null;
  client_id: string | null;
  nickname: string;
  text: string;
  quick_id: QuickChatId | null;
}

export interface NewChatMessage {
  eventId: string;
  kind: ChatSenderKind;
  riderId: string | null;
  clientId: string | null;
  nickname: string;
  text: string;
  quickId: QuickChatId | null;
}

function toMessage(row: ChatRow): ChatMessage {
  return {
    id: row.id,
    eventId: row.event_id,
    sentAt: row.sent_at,
    kind: row.kind,
    riderId: row.rider_id,
    clientId: row.client_id,
    nickname: row.nickname,
    text: row.text,
    quickId: row.quick_id,
  };
}

/** 活動聊天訊息與觀戰者禁言儲存 */
export class ChatStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: Clock,
    private readonly maxHistory = CHAT_HISTORY_MAX,
  ) {
    migrate(db, 'chat/001_init', MIGRATION_001);
  }

  /** 寫入一則聊天訊息；資料庫保留全部訊息不自動刪除最舊的（前端讀取筆數由 list() 控制） */
  append(input: NewChatMessage): ChatMessage {
    const id = randomUUID();
    const sentAt = this.clock();
    this.db
      .prepare(
        `INSERT INTO chat_messages (id, event_id, sent_at, kind, rider_id, client_id, nickname, text, quick_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.eventId,
        sentAt,
        input.kind,
        input.riderId,
        input.clientId,
        input.nickname,
        input.text,
        input.quickId,
      );
    return {
      id,
      eventId: input.eventId,
      sentAt,
      kind: input.kind,
      riderId: input.riderId,
      clientId: input.clientId,
      nickname: input.nickname,
      text: input.text,
      quickId: input.quickId,
    };
  }

  /**
   * 讀取活動聊天訊息（由舊到新）。
   * 預設只回傳最新 maxHistory（CHAT_HISTORY_MAX）則給前端，避免單次載入過大；傳入 null 可讀資料庫內全部訊息。
   */
  list(eventId: string, limit: number | null = this.maxHistory): ChatMessage[] {
    const rows =
      limit === null
        ? (this.db
            .prepare(
              `SELECT id, event_id, sent_at, kind, rider_id, client_id, nickname, text, quick_id
               FROM chat_messages
               WHERE event_id = ?
               ORDER BY sent_at ASC, rowid ASC`,
            )
            .all(eventId) as unknown as ChatRow[])
        : (this.db
            .prepare(
              `SELECT id, event_id, sent_at, kind, rider_id, client_id, nickname, text, quick_id
               FROM (
                 SELECT rowid, id, event_id, sent_at, kind, rider_id, client_id, nickname, text, quick_id
                 FROM chat_messages
                 WHERE event_id = ?
                 ORDER BY sent_at DESC, rowid DESC
                 LIMIT ?
               )
               ORDER BY sent_at ASC, rowid ASC`,
            )
            .all(eventId, limit) as unknown as ChatRow[]);
    return rows.map(toMessage);
  }

  /**
   * 讀取某則訊息之後的最新 limit 則聊天訊息（由舊到新）。
   * 沒給 afterChatId 或找不到該 id 時，回傳該活動最新的 limit 則。
   */
  listAfter(eventId: string, afterChatId?: string | null, limit = this.maxHistory): ChatMessage[] {
    if (afterChatId) {
      const pivot = this.db
        .prepare('SELECT sent_at, rowid FROM chat_messages WHERE id = ? AND event_id = ?')
        .get(afterChatId, eventId) as { sent_at: number; rowid: number } | undefined;
      if (pivot) {
        const rows = this.db
          .prepare(
            `SELECT id, event_id, sent_at, kind, rider_id, client_id, nickname, text, quick_id
             FROM (
               SELECT rowid, id, event_id, sent_at, kind, rider_id, client_id, nickname, text, quick_id
               FROM chat_messages
               WHERE event_id = ? AND (sent_at > ? OR (sent_at = ? AND rowid > ?))
               ORDER BY sent_at DESC, rowid DESC
               LIMIT ?
             )
             ORDER BY sent_at ASC, rowid ASC`,
          )
          .all(eventId, pivot.sent_at, pivot.sent_at, pivot.rowid, limit) as unknown as ChatRow[];
        return rows.map(toMessage);
      }
    }
    return this.list(eventId, limit);
  }

  /** 資料庫內該場活動的聊天總筆數（不含已由主辦人手動刪除的） */
  count(eventId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE event_id = ?').get(eventId) as { n: number };
    return Number(row.n);
  }

  deleteMessage(eventId: string, messageId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM chat_messages WHERE id = ? AND event_id = ?')
      .run(messageId, eventId);
    return Number(res.changes) > 0;
  }

  mute(eventId: string, clientId: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO chat_mutes (event_id, client_id, created_at) VALUES (?, ?, ?)')
      .run(eventId, clientId, this.clock());
  }

  unmute(eventId: string, clientId: string): void {
    this.db
      .prepare('DELETE FROM chat_mutes WHERE event_id = ? AND client_id = ?')
      .run(eventId, clientId);
  }

  isMuted(eventId: string, clientId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM chat_mutes WHERE event_id = ? AND client_id = ?')
      .get(eventId, clientId);
    return row !== undefined;
  }

  deleteEvent(eventId: string): void {
    this.db.prepare('DELETE FROM chat_messages WHERE event_id = ?').run(eventId);
    this.db.prepare('DELETE FROM chat_mutes WHERE event_id = ?').run(eventId);
  }

  /** 刪掉 beforeMs 以前的訊息與禁言紀錄，回傳刪了幾則訊息 */
  prune(beforeMs: number): number {
    const deleted = Number(this.db.prepare('DELETE FROM chat_messages WHERE sent_at < ?').run(beforeMs).changes);
    this.db.prepare('DELETE FROM chat_mutes WHERE created_at < ?').run(beforeMs);
    return deleted;
  }
}
