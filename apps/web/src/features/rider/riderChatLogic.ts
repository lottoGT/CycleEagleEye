/**
 * 車手頁聊天的純邏輯（不依賴 DOM 或計時器，供單元測試與畫面共用）：
 * - 依伺服器快照解析車手目前時速
 * - 速度門檻判定（時速嚴格低於 CHAT_RIDER_TYPING_MAX_SPEED_KMH 才開放打字；速度不明視為騎乘中）
 * - 「機械故障了」按出後 3 秒內可取消、滿 3 秒才實際送出的計時狀態計算
 * - 聊天區收合期間的未讀訊息集合維護與他人機械故障警示判定
 */
import {
  CHAT_RIDER_TYPING_MAX_SPEED_KMH,
  type ChatMessage,
  type RiderState,
} from '@cgel/shared';
import type { RidePhase } from './rideWindow.js';

export const RIDER_TYPING_LOCKED_HINT = '騎乘中只能用快速訊息，停車後可打字';
export const MECHANICAL_SEND_DELAY_MS = 3000;

export interface RiderSpeedInput {
  phase: RidePhase;
  selfState: Pick<RiderState, 'speedKph' | 'online'> | null;
}

export interface RiderTypingState {
  canType: boolean;
  speedKph: number | null;
  lockedReason: string | null;
}

function validNonNegative(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

// 僅採用伺服器快照的在線速度，無法確認時仍鎖定打字。
export function resolveRiderSpeedKph(input: RiderSpeedInput): number | null {
  if (input.selfState?.online && validNonNegative(input.selfState.speedKph)) {
    return input.selfState.speedKph;
  }
  return null;
}

/**
 * 判斷時速是否低於打字門檻（預設 CHAT_RIDER_TYPING_MAX_SPEED_KMH = 3 km/h）。
 * 速度不明（null / NaN / 負值）或 >= 門檻皆視為騎乘中（回傳 false）。
 */
export function canRiderTypeAtSpeed(
  speedKph: number | null,
  maxSpeedKph = CHAT_RIDER_TYPING_MAX_SPEED_KMH,
): boolean {
  return validNonNegative(speedKph) && speedKph < maxSpeedKph;
}

/**
 * 計算車手打字框啟用狀態與鎖定說明文字：
 * - 活動已結束（phase === 'ended'）且仍在賽後開放聊天時間內時不再騎乘，允許打字
 * - 騎乘或等待階段必須滿足時速嚴格低於門檻，否則鎖定並顯示「騎乘中只能用快速訊息，停車後可打字」
 */
export function resolveRiderTypingState(
  input: RiderSpeedInput,
  maxSpeedKph = CHAT_RIDER_TYPING_MAX_SPEED_KMH,
): RiderTypingState {
  if (input.phase === 'ended') {
    return { canType: true, speedKph: null, lockedReason: null };
  }
  const speedKph = resolveRiderSpeedKph(input);
  const canType = canRiderTypeAtSpeed(speedKph, maxSpeedKph);
  return {
    canType,
    speedKph,
    lockedReason: canType ? null : RIDER_TYPING_LOCKED_HINT,
  };
}

// ───────────────────────── 機械故障 3 秒可取消計時 ─────────────────────────

export interface PendingMechanicalState {
  startedAt: number;
  expiresAt: number;
}

/** 按下「機械故障了」時建立 3 秒緩衝倒數狀態 */
export function startMechanicalCountdown(
  now: number,
  delayMs = MECHANICAL_SEND_DELAY_MS,
): PendingMechanicalState {
  const safeDelay = Math.max(0, delayMs);
  return { startedAt: now, expiresAt: now + safeDelay };
}

/** 取消待發送的機械故障訊息 */
export function cancelMechanicalCountdown(): null {
  return null;
}

/** 距離實際送出還剩幾毫秒（已到期或無待發時回 0） */
export function mechanicalRemainingMs(pending: PendingMechanicalState | null, now: number): number {
  if (!pending) return 0;
  return Math.max(0, pending.expiresAt - now);
}

/** 畫面顯示用的剩餘秒數（無條件進位：3 → 2 → 1 → 0） */
export function mechanicalRemainingSeconds(pending: PendingMechanicalState | null, now: number): number {
  const ms = mechanicalRemainingMs(pending, now);
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
}

/** 判斷機械故障緩衝時間是否已滿、應立即送出 */
export function isMechanicalDue(pending: PendingMechanicalState | null, now: number): boolean {
  return pending !== null && now >= pending.expiresAt;
}

// ───────────────────────── 收合未讀與他人故障提示 ─────────────────────────

/** 收合聊天區時收到非本人的新訊息，將 id 記進未讀集合 */
export function recordCollapsedUnread(
  unreadIds: ReadonlySet<string>,
  message: Pick<ChatMessage, 'id' | 'riderId'>,
  selfRiderId: string,
  collapsed: boolean,
): ReadonlySet<string> {
  if (!collapsed || message.riderId === selfRiderId || unreadIds.has(message.id)) {
    return unreadIds;
  }
  const next = new Set(unreadIds);
  next.add(message.id);
  return next;
}

/** 訊息遭主辦人刪除時，從收合未讀集合扣除 */
export function pruneCollapsedUnreadOnDelete(
  unreadIds: ReadonlySet<string>,
  messageId: string,
): ReadonlySet<string> {
  if (!unreadIds.has(messageId)) return unreadIds;
  const next = new Set(unreadIds);
  next.delete(messageId);
  return next;
}

/** 僅在收到「其他車手」的 mechanical 訊息時彈出跳轉車友警示（自己送出的不重複打擾自己） */
export function shouldAlertRiderMechanical(
  message: Pick<ChatMessage, 'quickId' | 'riderId'>,
  selfRiderId: string,
): boolean {
  return message.quickId === 'mechanical' && message.riderId !== null && message.riderId !== selfRiderId;
}

// ───────────────────────── 訊息清單最小高度（至少四行字）與收合摘要 ─────────────────────────

export const RIDER_CHAT_MIN_VISIBLE_LINES = 4;

export interface ChatListMinHeightOptions {
  lines?: number;
  fontSizePx?: number;
  lineHeight?: number;
  itemPaddingYPx?: number;
  itemGapPx?: number;
  scrollPaddingYPx?: number;
  borderPx?: number;
}

/**
 * 依聊天字級與行高計算訊息清單的最小高度（px），確保展開時至少能完整看到四行字，
 * 不會被快速訊息或打字框擠掉。
 */
export function computeChatListMinHeightPx(opts: ChatListMinHeightOptions = {}): number {
  const lines = Math.max(1, Math.floor(opts.lines ?? RIDER_CHAT_MIN_VISIBLE_LINES));
  const fontSizePx = opts.fontSizePx ?? 12.5;
  const lineHeight = opts.lineHeight ?? 1.42;
  const itemPaddingYPx = opts.itemPaddingYPx ?? 5;
  const itemGapPx = opts.itemGapPx ?? 4;
  const scrollPaddingYPx = opts.scrollPaddingYPx ?? 10;
  const borderPx = opts.borderPx ?? 2;
  const singleRowPx = Math.ceil(fontSizePx * lineHeight) + itemPaddingYPx;
  return lines * singleRowPx + (lines - 1) * itemGapPx + scrollPaddingYPx + borderPx;
}

export interface CollapsedChatSummary {
  hasLatest: boolean;
  senderName: string | null;
  previewText: string;
  isMechanical: boolean;
  unreadCount: number;
}

/** 組合收合狀態下單行顯示的「最新一則訊息＋未讀數」摘要 */
export function buildCollapsedChatSummary(
  messages: readonly Pick<ChatMessage, 'nickname' | 'text' | 'quickId'>[],
  unreadIds: ReadonlySet<string>,
): CollapsedChatSummary {
  const unreadCount = unreadIds.size;
  if (messages.length === 0) {
    return {
      hasLatest: false,
      senderName: null,
      previewText: '暫無訊息',
      isMechanical: false,
      unreadCount,
    };
  }
  const latest = messages[messages.length - 1]!;
  return {
    hasLatest: true,
    senderName: latest.nickname,
    previewText: latest.text,
    isMechanical: latest.quickId === 'mechanical',
    unreadCount,
  };
}

/** 切換收合／展開狀態；展開時將收合期間累計的未讀集合歸零 */
export function toggleRiderChatCollapsed(
  collapsed: boolean,
  unreadIds: ReadonlySet<string>,
): { collapsed: boolean; unreadIds: ReadonlySet<string> } {
  const next = !collapsed;
  return {
    collapsed: next,
    unreadIds: next ? unreadIds : new Set<string>(),
  };
}
