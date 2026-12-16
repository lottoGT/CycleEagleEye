/**
 * 觀戰者的 WebSocket 連線：送 hello（role: spectator），收 snapshot 與 ride_ended，斷線自動重連（指數退避）。
 * 連結無效（unauthorized / event_not_found）時不重連，回報 fatal。
 * 瀏覽器相依（WebSocket、計時器）由呼叫端注入，方便測試。
 */
import { type ChatMessage, type RouteTrafficResponse, type WsErrorCode } from '@cgel/shared';
import { LiveServerMessage, type LiveRoomSnapshot } from '../../../../../packages/shared/src/liveSnapshot.js';

export type SpectatorChatEvent =
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat_deleted'; messageId: string };

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface SpectatorLinkDeps {
  eventId: string;
  token: string;
  /** 預設 spectator；主辦人重播頁改用 host（靠瀏覽器 httpOnly cookie 驗證） */
  role?: 'spectator' | 'host';
  openSocket: () => SocketLike;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export type LinkState = 'connecting' | 'open' | 'reconnecting';

export interface LinkStatus {
  link: LinkState;
  snapshot: LiveRoomSnapshot | null;
  /** 收到 ride_ended 的時間（活動結束時間）；沒收到為 null */
  endedAt: number | null;
  /** 連結失效或過期，不會再重連 */
  fatal: Extract<WsErrorCode, 'unauthorized' | 'event_not_found'> | 'link_expired' | null;
  /** 最後一次收到快照的本機時間 */
  lastSnapshotAt: number | null;
  /** 連線建立次數（首次收到快照為 1，斷線重連成功為 2、3…，供聊天重讀歷史補漏） */
  openSeq: number;
}

export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 15_000;

export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
}

export class SpectatorLink {
  private status: LinkStatus = {
    link: 'connecting',
    snapshot: null,
    endedAt: null,
    fatal: null,
    lastSnapshotAt: null,
    openSeq: 0,
  };
  private listeners = new Set<(s: LinkStatus) => void>();
  private chatListeners = new Set<(ev: SpectatorChatEvent) => void>();
  private trafficListeners = new Set<(traffic: RouteTrafficResponse) => void>();
  private socket: SocketLike | null = null;
  private retryTimer: unknown = null;
  private attempt = 0;
  private disposed = false;

  constructor(private readonly deps: SpectatorLinkDeps) {}

  subscribe(fn: (s: LinkStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  subscribeChat(fn: (ev: SpectatorChatEvent) => void): () => void {
    this.chatListeners.add(fn);
    return () => this.chatListeners.delete(fn);
  }

  subscribeTraffic(fn: (traffic: RouteTrafficResponse) => void): () => void {
    this.trafficListeners.add(fn);
    return () => this.trafficListeners.delete(fn);
  }

  get current(): LinkStatus {
    return this.status;
  }

  start(): void {
    this.connect();
  }

  /** 頁面回到前景或網路恢復時立刻重試，不等退避 */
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
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onclose = null;
      s.onmessage = null;
      s.onerror = null;
      s.onopen = null;
      try {
        s.close(1000, 'bye');
      } catch {
        /* 已關閉 */
      }
    }
    this.listeners.clear();
    this.chatListeners.clear();
    this.trafficListeners.clear();
  }

  private set(patch: Partial<LinkStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn(this.status);
  }

  private connect(): void {
    if (this.disposed) return;
    let ws: SocketLike;
    try {
      ws = this.deps.openSocket();
    } catch {
      this.scheduleRetry();
      return;
    }
    this.socket = ws;
    this.set({ link: this.attempt === 0 && !this.status.snapshot ? 'connecting' : 'reconnecting' });
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'hello',
          role: this.deps.role ?? 'spectator',
          eventId: this.deps.eventId,
          token: this.deps.token,
        }),
      );
    };
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onerror = () => {
      /* 之後一定會收到 close */
    };
    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      if (this.disposed || this.status.fatal) return;
      this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    if (this.disposed || this.status.fatal) return;
    const delay = reconnectDelay(this.attempt);
    this.attempt++;
    this.set({ link: 'reconnecting' });
    this.retryTimer = this.deps.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private onMessage(data: unknown): void {
    let raw: unknown;
    try {
      raw = JSON.parse(String(data));
    } catch {
      return;
    }
    if (
      typeof raw === 'object' &&
      raw !== null &&
      (raw as { type?: unknown }).type === 'error' &&
      (raw as { code?: unknown }).code === 'link_expired'
    ) {
      this.set({ fatal: 'link_expired' });
      const s = this.socket;
      this.socket = null;
      try {
        s?.close();
      } catch {
        /* 已關閉 */
      }
      return;
    }
    const parsed = LiveServerMessage.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    if (msg.type === 'snapshot') {
      this.attempt = 0;
      const snap = msg.snapshot;
      let ended = this.status.endedAt;
      if (snap.status === 'ended') ended = ended ?? snap.endsAt;
      // 主辦人把結束時間往後延：重新開放
      else if (ended !== null && snap.endsAt > ended) ended = null;
      const openSeq = this.status.link !== 'open' ? this.status.openSeq + 1 : this.status.openSeq;
      this.set({ link: 'open', snapshot: snap, lastSnapshotAt: this.deps.now(), endedAt: ended, openSeq });
    } else if (msg.type === 'chat') {
      for (const fn of this.chatListeners) fn({ type: 'chat', message: msg.message });
    } else if (msg.type === 'chat_deleted') {
      for (const fn of this.chatListeners) fn({ type: 'chat_deleted', messageId: msg.messageId });
    } else if (msg.type === 'traffic') {
      for (const fn of this.trafficListeners) fn(msg.traffic);
    } else if (msg.type === 'ride_ended') {
      this.set({ endedAt: msg.endedAt });
    } else if (msg.type === 'error' && (msg.code === 'unauthorized' || msg.code === 'event_not_found')) {
      this.set({ fatal: msg.code });
      const s = this.socket;
      this.socket = null;
      try {
        s?.close();
      } catch {
        /* 已關閉 */
      }
    }
  }
}
