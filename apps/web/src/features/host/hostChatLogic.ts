/**
 * 主辦人後台聊天管理的純邏輯與即時房間連線：
 * - 觀戰者裝置 clientId 禁言清單的增刪、最新暱稱同步與短識別碼格式化
 * - 機械故障訊息篩選
 * - 主辦人 WebSocket 連線（role: 'host'，由同源 httpOnly cookie 驗證），即時接收 snapshot / chat / chat_deleted
 */
import {
  ServerMessage,
  type ChatMessage,
  type ClientMessage,
  type RoomSnapshot,
  type WsErrorCode,
} from '@cgel/shared';

export interface MutedClientRecord {
  clientId: string;
  nickname: string;
  mutedAt: number;
}

const MUTE_STORAGE_PREFIX = 'cgel.host.chatMutes.';

/** 取觀戰者裝置 clientId 後 4 碼供主辦人辨識同裝置（即使改過暱稱） */
export function shortClientId(clientId: string): string {
  const clean = clientId.trim();
  return clean.length <= 4 ? clean : clean.slice(-4);
}

/** 新增或更新某個已禁言裝置紀錄 */
export function applyMuteClient(
  records: readonly MutedClientRecord[],
  clientId: string,
  nickname: string,
  now: number,
): MutedClientRecord[] {
  const nextNick = nickname.trim() || '觀戰者';
  const idx = records.findIndex((r) => r.clientId === clientId);
  if (idx < 0) {
    return [...records, { clientId, nickname: nextNick, mutedAt: now }];
  }
  const updated = [...records];
  updated[idx] = { ...updated[idx]!, nickname: nextNick, mutedAt: now };
  return updated;
}

/** 解除某個裝置的禁言紀錄 */
export function applyUnmuteClient(
  records: readonly MutedClientRecord[],
  clientId: string,
): MutedClientRecord[] {
  return records.filter((r) => r.clientId !== clientId);
}

/** 若訊息歷史中有已禁言 clientId 的較新暱稱，同步更新顯示名稱 */
export function syncMutedNicknames(
  records: readonly MutedClientRecord[],
  messages: readonly ChatMessage[],
): MutedClientRecord[] {
  if (records.length === 0 || messages.length === 0) return records as MutedClientRecord[];
  const latestNick = new Map<string, string>();
  for (const m of messages) {
    if (m.kind === 'spectator' && m.clientId && m.nickname.trim()) {
      latestNick.set(m.clientId, m.nickname.trim());
    }
  }
  let changed = false;
  const next = records.map((r) => {
    const found = latestNick.get(r.clientId);
    if (found && found !== r.nickname) {
      changed = true;
      return { ...r, nickname: found };
    }
    return r;
  });
  return changed ? next : (records as MutedClientRecord[]);
}

/** 篩選出所有機械故障（quickId === 'mechanical'）訊息，由舊到新 */
export function collectMechanicalMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.filter((m) => m.quickId === 'mechanical');
}

export function loadMutedClients(eventId: string): MutedClientRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(MUTE_STORAGE_PREFIX + eventId);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is MutedClientRecord =>
        Boolean(
          x &&
            typeof x === 'object' &&
            typeof (x as MutedClientRecord).clientId === 'string' &&
            typeof (x as MutedClientRecord).nickname === 'string' &&
            typeof (x as MutedClientRecord).mutedAt === 'number',
        ),
    );
  } catch {
    return [];
  }
}

export function saveMutedClients(eventId: string, records: readonly MutedClientRecord[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const key = MUTE_STORAGE_PREFIX + eventId;
    if (records.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(records));
    }
  } catch {
    /* localStorage 不可用時僅維持記憶體狀態 */
  }
}

// ───────────────────────── 主辦人聊天 WebSocket 連線 ─────────────────────────

export type HostChatWsEvent =
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat_deleted'; messageId: string };

export interface HostSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface HostChatLinkDeps {
  eventId: string;
  openSocket: () => HostSocketLike;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface HostChatLinkStatus {
  connected: boolean;
  openSeq: number;
  snapshot: RoomSnapshot | null;
  fatal: Extract<WsErrorCode, 'unauthorized' | 'event_not_found'> | null;
}

export class HostChatLink {
  private status: HostChatLinkStatus = {
    connected: false,
    openSeq: 0,
    snapshot: null,
    fatal: null,
  };
  private listeners = new Set<(s: HostChatLinkStatus) => void>();
  private chatListeners = new Set<(ev: HostChatWsEvent) => void>();
  private socket: HostSocketLike | null = null;
  private retryTimer: unknown = null;
  private attempt = 0;
  private disposed = false;

  constructor(private readonly deps: HostChatLinkDeps) {}

  subscribe(fn: (s: HostChatLinkStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  subscribeChat(fn: (ev: HostChatWsEvent) => void): () => void {
    this.chatListeners.add(fn);
    return () => this.chatListeners.delete(fn);
  }

  start(): void {
    this.connect();
  }

  nudge(): void {
    if (this.disposed || this.status.fatal || this.socket) return;
    if (this.retryTimer !== null) this.deps.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.connect();
  }

  dispose(): void {
    this.disposed = true;
    if (this.retryTimer !== null) this.deps.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.socket;
    this.socket = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close(1000, 'bye');
      } catch {
        /* 已關閉 */
      }
    }
    this.listeners.clear();
    this.chatListeners.clear();
  }

  private set(patch: Partial<HostChatLinkStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn(this.status);
  }

  private connect(): void {
    if (this.disposed || this.status.fatal) return;
    let ws: HostSocketLike;
    try {
      ws = this.deps.openSocket();
    } catch {
      this.scheduleRetry();
      return;
    }
    this.socket = ws;
    ws.onopen = () => {
      if (this.socket !== ws) return;
      const hello: ClientMessage = {
        type: 'hello',
        role: 'host',
        eventId: this.deps.eventId,
        token: '',
      };
      ws.send(JSON.stringify(hello));
    };
    ws.onmessage = (ev) => {
      if (this.socket !== ws) return;
      this.onMessage(ev.data);
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      if (this.disposed || this.status.fatal) return;
      this.set({ connected: false });
      this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    if (this.disposed || this.status.fatal || this.retryTimer !== null) return;
    const delay = Math.min(15_000, 1000 * 2 ** Math.max(0, this.attempt));
    this.attempt += 1;
    this.retryTimer = this.deps.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private onMessage(raw: unknown): void {
    let msg: ServerMessage;
    try {
      const parsed = ServerMessage.safeParse(JSON.parse(String(raw)));
      if (!parsed.success) return;
      msg = parsed.data;
    } catch {
      return;
    }
    if (msg.type === 'snapshot') {
      this.attempt = 0;
      const openSeq = !this.status.connected ? this.status.openSeq + 1 : this.status.openSeq;
      this.set({ connected: true, snapshot: msg.snapshot, openSeq });
    } else if (msg.type === 'chat') {
      for (const fn of this.chatListeners) fn({ type: 'chat', message: msg.message });
    } else if (msg.type === 'chat_deleted') {
      for (const fn of this.chatListeners) fn({ type: 'chat_deleted', messageId: msg.messageId });
    } else if (msg.type === 'error' && (msg.code === 'unauthorized' || msg.code === 'event_not_found')) {
      this.set({ fatal: msg.code, connected: false });
      const ws = this.socket;
      this.socket = null;
      try {
        ws?.close();
      } catch {
        /* 已關閉 */
      }
    }
  }
}
