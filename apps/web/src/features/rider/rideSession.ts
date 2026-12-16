/** 騎乘頁透過 WebSocket 看戰況和聊天，斷線時改用 HTTP 輪詢快照。 */
import {
  HEARTBEAT_INTERVAL_MS,
  ServerMessage,
  type ChatMessage,
  type ClientMessage,
  type RideEvent,
  type RoomSnapshot,
  type RouteTrafficResponse,
} from '@cgel/shared';
import { LiveServerMessage } from '../../../../../packages/shared/src/liveSnapshot.js';
import { ridePhase, type RidePhase } from './rideWindow.js';
import { Backoff } from './uplink.js';

// ───────────────────────── 注入的介面 ─────────────────────────

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

/** HTTP 結果：status 0 表示網路失敗 */
export type HttpResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string };

export interface RideSessionDeps {
  eventId: string;
  riderToken: string;
  /** 車手自己的 id（用來從快照同步完成約騎狀態） */
  riderId?: string;
  /** 載入時是否已完成約騎 */
  initialFinished?: boolean;
  event: Pick<RideEvent, 'startsAt' | 'endsAt'>;
  /** null = 不支援 WebSocket，只用 HTTP */
  openSocket: (() => SocketLike) | null;
  fetchSnapshot(): Promise<HttpResult<RoomSnapshot>>;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  random?(): number;
}

// ───────────────────────── 狀態 ─────────────────────────

/** ws = WebSocket 已連上；http = WebSocket 不通但 HTTP 可以；offline = 都不通；connecting = 剛開始 */
export type LinkState = 'connecting' | 'ws' | 'http' | 'offline';
export type FatalReason = 'unauthorized' | 'event_not_found' | 'link_expired';

export type RideChatEvent =
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat_deleted'; messageId: string };

export interface RideStatus {
  phase: RidePhase;
  endsAt: number;
  /** time = 本機時鐘到結束時間；server = 伺服器通知結束 */
  endReason: 'time' | 'server' | null;
  /** 車手已按「完成約騎」或收到 rider_finished，維持看戰況 */
  finished: boolean;
  /** 憑證失效或活動被刪，已停止一切 */
  fatal: FatalReason | null;
  link: LinkState;
  snapshot: RoomSnapshot | null;
  lastSnapshotAt?: number;
  /** WebSocket 完成握手（收到首份快照）的累計次數，供聊天重連補讀歷史 */
  wsOpenSeq?: number;
}

export const TICK_MS = 1000;
export const HTTP_INTERVAL_MS = 5000;

const WS_OPEN = 1;

export class RideSession {
  private status: RideStatus;
  private listeners = new Set<(s: RideStatus) => void>();
  private chatListeners = new Set<(ev: RideChatEvent) => void>();
  private trafficListeners = new Set<(traffic: RouteTrafficResponse) => void>();
  private readonly wsBackoff: Backoff;
  private readonly httpBackoff: Backoff;

  private started = false;
  /** 結束或致命錯誤後為 true，所有回呼都不再做事 */
  private stopped = false;
  private finished: boolean;
  /** 剛按「繼續騎」後略過尚未更新的舊快照 finishedAt，直到看到 finishedAt 為 null */
  private ignoreSnapshotFinished = false;
  private socket: SocketLike | null = null;
  private wsReady = false;
  private tickTimer: unknown = null;
  private httpTimer: unknown = null;
  private reconnectTimer: unknown = null;
  private httpBusy = false;
  private lastHeartbeatAt = -Infinity;
  private endsAt: number;

  constructor(private readonly deps: RideSessionDeps) {
    this.wsBackoff = new Backoff(1000, 30_000, deps.random);
    this.httpBackoff = new Backoff(HTTP_INTERVAL_MS, 60_000, deps.random);
    this.endsAt = deps.event.endsAt;
    this.finished = Boolean(deps.initialFinished);
    this.status = {
      phase: ridePhase(deps.event, deps.now()),
      endsAt: this.endsAt,
      endReason: null,
      finished: this.finished,
      fatal: null,
      link: 'connecting',
      snapshot: null,
      wsOpenSeq: 0,
    };
  }

  // ───────────── 對外 ─────────────

  get state(): RideStatus {
    return this.status;
  }

  subscribe(fn: (s: RideStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  /** 訂閱同一個 WebSocket 收到的聊天訊息與刪除通知，不另開連線 */
  subscribeChat(fn: (ev: RideChatEvent) => void): () => void {
    this.chatListeners.add(fn);
    return () => this.chatListeners.delete(fn);
  }

  /** 訂閱同一個 WebSocket 收到的即時車流更新 */
  subscribeTraffic(fn: (traffic: RouteTrafficResponse) => void): () => void {
    this.trafficListeners.add(fn);
    return () => this.trafficListeners.delete(fn);
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    if (this.phaseNow() === 'ended') {
      this.end('time');
      return;
    }
    this.connect();
    this.scheduleHttp(HTTP_INTERVAL_MS);
    this.tick();
  }

  /** 頁面回到前景：WebSocket 斷著就立刻重連 */
  onVisible(): void {
    if (this.stopped || !this.started) return;
    if (!this.socket && this.deps.openSocket) {
      this.clearTimer('reconnectTimer');
      this.connect();
    }
  }

  setFinished(next: boolean): void {
    if (this.stopped) return;
    this.finished = next;
    this.ignoreSnapshotFinished = !next;
    this.update({ finished: next });
  }

  /** 透過 WebSocket 更新心率／功率公開設定；若目前沒有連線回傳 false，由呼叫端改走 HTTP */
  setPrivacy(patch: { shareHeartRate?: boolean; sharePower?: boolean }): boolean {
    if (this.stopped || !this.wsReady || this.socket?.readyState !== WS_OPEN) return false;
    this.sendWs({ type: 'set_privacy', ...patch });
    return true;
  }

  /** 卸載頁面：停掉一切，但狀態不改成已結束 */
  dispose(): void {
    this.teardown();
    this.listeners.clear();
    this.chatListeners.clear();
    this.trafficListeners.clear();
  }

  // ───────────── 時間窗 ─────────────

  private phaseNow(): RidePhase {
    return ridePhase({ startsAt: this.deps.event.startsAt, endsAt: this.endsAt }, this.deps.now());
  }

  private tick = (): void => {
    this.tickTimer = null;
    if (this.stopped) return;
    const phase = this.phaseNow();
    if (phase === 'ended') {
      this.end('time');
      return;
    }
    if (phase !== this.status.phase) this.update({ phase });
    if (phase === 'open' && !this.finished) {
      const now = this.deps.now();
      if (this.wsReady && now - this.lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS) {
        this.lastHeartbeatAt = now;
        this.sendWs({ type: 'heartbeat' });
      }
    }
    this.tickTimer = this.deps.setTimeout(this.tick, TICK_MS);
  };

  // ───────────── 結束 ─────────────

  private end(reason: 'time' | 'server'): void {
    if (this.stopped) return;
    this.teardown();
    this.update({ phase: 'ended', endReason: reason, link: 'offline' });
  }

  private fail(reason: FatalReason): void {
    if (this.stopped) return;
    this.teardown();
    this.update({ fatal: reason, link: 'offline' });
  }

  private teardown(): void {
    this.stopped = true;
    this.closeSocket();
    this.clearTimer('tickTimer');
    this.clearTimer('httpTimer');
    this.clearTimer('reconnectTimer');
  }

  private clearTimer(name: 'tickTimer' | 'httpTimer' | 'reconnectTimer'): void {
    if (this[name] != null) this.deps.clearTimeout(this[name]);
    this[name] = null;
  }

  // ───────────── WebSocket ─────────────

  private connect(): void {
    if (this.stopped || !this.deps.openSocket || this.socket) return;
    let sock: SocketLike;
    try {
      sock = this.deps.openSocket();
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = sock;
    this.wsReady = false;
    sock.onopen = () => {
      if (this.socket !== sock) return;
      sock.send(
        JSON.stringify({ type: 'hello', role: 'rider', eventId: this.deps.eventId, token: this.deps.riderToken } satisfies ClientMessage),
      );
    };
    sock.onmessage = (ev) => {
      if (this.socket !== sock) return;
      this.onWsMessage(ev.data);
    };
    sock.onerror = () => {};
    sock.onclose = () => {
      if (this.socket !== sock) return;
      this.socket = null;
      this.wsReady = false;
      if (this.stopped) return;
      this.update({ link: this.status.link === 'ws' || this.status.link === 'connecting' ? 'offline' : this.status.link });
      this.scheduleReconnect();
      // 立刻改走 HTTP，不等下一輪
      if (!this.httpBusy) this.scheduleHttp(0);
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.deps.openSocket || this.reconnectTimer != null) return;
    this.reconnectTimer = this.deps.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.wsBackoff.next());
  }

  private closeSocket(): void {
    const sock = this.socket;
    this.socket = null;
    this.wsReady = false;
    if (!sock) return;
    sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
    try {
      sock.close(1000, 'bye');
    } catch {
      /* 已關閉 */
    }
  }

  private sendWs(msg: ClientMessage): void {
    try {
      this.socket?.send(JSON.stringify(msg));
    } catch {
      /* 送不出去時 onclose 會接手 */
    }
  }

  private onWsMessage(data: unknown): void {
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
      this.fail('link_expired');
      return;
    }
    const parsed = LiveServerMessage.safeParse(raw);
    if (!parsed.success) return;
    const msg: ServerMessage = parsed.data;
    if (msg.type === 'ride_ended') {
      this.end('server');
      return;
    }
    if (msg.type === 'error') {
      if (msg.code === 'ride_ended') this.end('server');
      else if (msg.code === 'rider_finished') this.setFinished(true);
      else if (msg.code === 'unauthorized' || msg.code === 'event_not_found') this.fail(msg.code);
      return;
    }
    if (msg.type === 'chat') {
      if (!this.stopped) {
        for (const fn of this.chatListeners) fn({ type: 'chat', message: msg.message });
      }
      return;
    }
    if (msg.type === 'chat_deleted') {
      if (!this.stopped) {
        for (const fn of this.chatListeners) fn({ type: 'chat_deleted', messageId: msg.messageId });
      }
      return;
    }
    if (msg.type === 'traffic') {
      if (!this.stopped) {
        for (const fn of this.trafficListeners) fn(msg.traffic);
      }
      return;
    }
    if (msg.type !== 'snapshot') return;
    // snapshot：第一份快照代表 hello 成功
    if (!this.wsReady) {
      this.wsReady = true;
      this.wsBackoff.reset();
      this.update({ link: 'ws', wsOpenSeq: (this.status.wsOpenSeq ?? 0) + 1 });
    }
    this.applySnapshot(msg.snapshot);
  }

  private applySnapshot(snapshot: RoomSnapshot): void {
    if (this.stopped) return;
    if (snapshot.endsAt !== this.endsAt) this.endsAt = snapshot.endsAt; // 主辦人改了結束時間
    this.update({ snapshot, lastSnapshotAt: this.deps.now(), endsAt: this.endsAt });
    if (snapshot.status === 'ended' || this.phaseNow() === 'ended') {
      this.end('server');
      return;
    }
    if (this.deps.riderId) {
      const self = snapshot.riders.find((r) => r.id === this.deps.riderId);
      if (self) {
        if (self.finishedAt == null) this.ignoreSnapshotFinished = false;
        else if (!this.finished && !this.ignoreSnapshotFinished) this.setFinished(true);
      }
    }
  }

  // ───────────── HTTP 備援 ─────────────

  private scheduleHttp(ms: number): void {
    if (this.stopped) return;
    this.clearTimer('httpTimer');
    this.httpTimer = this.deps.setTimeout(() => {
      this.httpTimer = null;
      void this.httpRound();
    }, ms);
  }

  /** WebSocket 不通時：輪詢快照。WebSocket 正常時什麼都不做 */
  private async httpRound(): Promise<void> {
    if (this.stopped || this.httpBusy) return;
    if (this.wsReady || !this.started) {
      this.scheduleHttp(HTTP_INTERVAL_MS);
      return;
    }
    this.httpBusy = true;
    let networkFailed = false;
    try {
      const snap = await this.deps.fetchSnapshot();
      if (this.stopped) return;
      if (snap.ok) {
        if (!this.wsReady) this.update({ link: 'http' });
        this.applySnapshot(snap.data);
      } else if (!this.handleHttpError(snap)) {
        return;
      } else if (snap.status === 0) {
        networkFailed = true;
      }
      if (networkFailed && !this.wsReady) this.update({ link: 'offline' });
    } finally {
      this.httpBusy = false;
      if (!this.stopped) {
        if (networkFailed) this.scheduleHttp(this.httpBackoff.next());
        else {
          this.httpBackoff.reset();
          this.scheduleHttp(HTTP_INTERVAL_MS);
        }
      }
    }
  }

  /** 回傳 false 表示已經停止（結束或致命錯誤） */
  private handleHttpError(res: { ok: false; status: number; code: string }): boolean {
    if (res.code === 'ride_ended') {
      this.end('server');
      return false;
    }
    if (res.code === 'rider_finished') {
      this.setFinished(true);
      return true;
    }
    if (res.status === 410 || res.code === 'link_expired') {
      this.fail('link_expired');
      return false;
    }
    if (res.status === 401 || res.code === 'unauthorized') {
      this.fail('unauthorized');
      return false;
    }
    if (res.status === 404 && res.code === 'event_not_found') {
      this.fail('event_not_found');
      return false;
    }
    return true;
  }

  // ───────────── 狀態通知 ─────────────

  private update(patch: Partial<RideStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn(this.status);
  }
}
