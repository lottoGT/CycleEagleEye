/**
 * 聊天室純邏輯（不依賴 DOM 或網路，供觀戰室、車手頁、主辦人後台共用與單元測試）：
 * - 訊息合併、依 id 去重、刪除
 * - 重播時間線篩選與彈幕觸發判定（> 4× 快轉不觸發）
 * - 彈幕最多 3 條軌道分配與佇列推進
 * - 聊天背景深淺狀態機（觸碰／捲動／滑鼠移入變深，最後互動 3 秒後變淡）
 * - 捲動貼底與未讀計數
 * - 發言錯誤分類（429 / 403 / 409 / 網路錯誤）
 */
import {
  CHAT_HISTORY_MAX,
  CHAT_OPEN_AFTER_END_MS,
  TELEMETRY_OPENS_BEFORE_START_MS,
  type ChatMessage,
} from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';

// ───────────────────────── 訊息去重與合併 ─────────────────────────

function compareChatMessage(a: ChatMessage, b: ChatMessage): number {
  if (a.sentAt !== b.sentAt) return a.sentAt - b.sentAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 合併既有與新進訊息：依 id 去重（同 id 以較新傳入者為準）、依 sentAt 由舊到新排序，
 * 超過 maxMessages 時保留最新的幾則。
 */
export function mergeChatMessages(
  existing: readonly ChatMessage[],
  incoming: readonly ChatMessage[],
  maxMessages = CHAT_HISTORY_MAX,
): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  const sorted = [...byId.values()].sort(compareChatMessage);
  return sorted.length > maxMessages ? sorted.slice(sorted.length - maxMessages) : sorted;
}

/** 加入單則訊息並依 id 去重 */
export function appendChatMessage(
  existing: readonly ChatMessage[],
  message: ChatMessage,
  maxMessages = CHAT_HISTORY_MAX,
): ChatMessage[] {
  return mergeChatMessages(existing, [message], maxMessages);
}

/** 移除已被主辦人刪除的訊息 */
export function removeChatMessage(existing: readonly ChatMessage[], messageId: string): ChatMessage[] {
  const idx = existing.findIndex((m) => m.id === messageId);
  if (idx < 0) return existing as ChatMessage[];
  return [...existing.slice(0, idx), ...existing.slice(idx + 1)];
}

/**
 * 斷線重連重讀歷史後的同步：以伺服器最新清單為準（清除斷線期間被刪除的訊息），
 * 並補上請求進行中透過 WebSocket 剛收到的新訊息（扣除請求期間收到的刪除）。
 */
export function reconcileChatHistory(
  serverMessages: readonly ChatMessage[],
  bufferedIncoming: readonly ChatMessage[],
  bufferedDeletedIds: ReadonlySet<string>,
  maxMessages = CHAT_HISTORY_MAX,
): ChatMessage[] {
  const base = serverMessages.filter((m) => !bufferedDeletedIds.has(m.id));
  const extra = bufferedIncoming.filter((m) => !bufferedDeletedIds.has(m.id));
  return mergeChatMessages(base, extra, maxMessages);
}

// ───────────────────────── 重播時間線 ─────────────────────────

/** 重播速度超過這個倍率時不觸發彈幕 */
export const DANMAKU_REPLAY_MAX_RATE = 4;

/** 重播時只顯示 sentAt <= replayTimeMs 的訊息（倒退時自動收起未來訊息） */
export function filterMessagesAtTime(messages: readonly ChatMessage[], replayTimeMs: number): ChatMessage[] {
  return messages.filter((m) => m.sentAt <= replayTimeMs);
}

export interface ReplayDanmakuOptions {
  playing: boolean;
  rate: number;
  /** 使用者拖動進度條或跳轉時不觸發彈幕 */
  jumped: boolean;
}

/**
 * 找出重播從 prevTimeMs 推進到 nextTimeMs 期間剛經過的車手訊息（kind = rider）。
 * 僅在正常播放（playing、非跳轉、rate <= 4 且時間往前）時回傳。
 */
export function collectReplayDanmaku(
  messages: readonly ChatMessage[],
  prevTimeMs: number | null,
  nextTimeMs: number,
  opts: ReplayDanmakuOptions,
): ChatMessage[] {
  if (!opts.playing || opts.jumped || opts.rate > DANMAKU_REPLAY_MAX_RATE) return [];
  if (prevTimeMs === null || nextTimeMs <= prevTimeMs) return [];
  return messages.filter((m) => m.kind === 'rider' && m.sentAt > prevTimeMs && m.sentAt <= nextTimeMs);
}

// ───────────────────────── 彈幕軌道分配 ─────────────────────────

export const DANMAKU_LANE_COUNT = 3;
export const DANMAKU_DURATION_MS = 7000;
export const DANMAKU_REDUCED_DURATION_MS = 3000;
/** 同一軌道放下一則前的最短間隔，避免文字互撞 */
export const DANMAKU_MIN_HEADWAY_MS = 2200;
/** 瞬間爆量時的待播上限，避免累積過舊彈幕 */
export const DANMAKU_MAX_PENDING = 12;

export interface DanmakuItem {
  /** 每次顯示的唯一鍵（重播可能重複經過同一則訊息） */
  key: string;
  message: ChatMessage;
  lane: number;
  createdAt: number;
  expiresAt: number;
  durationMs: number;
}

export interface DanmakuState {
  active: DanmakuItem[];
  pending: ChatMessage[];
  seq: number;
}

export interface DanmakuScheduleOptions {
  laneCount?: number;
  durationMs?: number;
  headwayMs?: number;
  maxPending?: number;
}

export function initialDanmakuState(): DanmakuState {
  return { active: [], pending: [], seq: 0 };
}

/** 清掉已播完的彈幕 */
export function pruneDanmaku(items: readonly DanmakuItem[], now: number): DanmakuItem[] {
  return items.filter((item) => item.expiresAt > now);
}

/**
 * 挑選一條可用軌道（0..laneCount-1）：
 * 1. 優先選完全空著的最低編號軌道；
 * 2. 若所有軌道都有進行中的彈幕，選距離上一則發射已滿 headwayMs 且最久沒用的軌道；
 * 3. 否則回傳 null（暫存到 pending，等軌道空出再發射）。
 */
export function allocateDanmakuLane(
  active: readonly DanmakuItem[],
  now: number,
  laneCount = DANMAKU_LANE_COUNT,
  headwayMs = DANMAKU_MIN_HEADWAY_MS,
): number | null {
  const latestByLane = new Array<number | null>(laneCount).fill(null);
  for (const item of active) {
    if (item.expiresAt <= now) continue;
    if (item.lane < 0 || item.lane >= laneCount) continue;
    const prev = latestByLane[item.lane]!;
    if (prev === null || item.createdAt > prev) {
      latestByLane[item.lane] = item.createdAt;
    }
  }
  for (let lane = 0; lane < laneCount; lane++) {
    if (latestByLane[lane] === null) return lane;
  }
  let bestLane: number | null = null;
  let oldestCreated = Infinity;
  for (let lane = 0; lane < laneCount; lane++) {
    const created = latestByLane[lane]!;
    if (now - created >= headwayMs && created < oldestCreated) {
      oldestCreated = created;
      bestLane = lane;
    }
  }
  return bestLane;
}

/** 放入一則車手彈幕：有空軌就立刻上軌，否則排進待播佇列 */
export function pushDanmakuMessage(
  state: DanmakuState,
  message: ChatMessage,
  now: number,
  opts: DanmakuScheduleOptions = {},
): DanmakuState {
  if (message.kind !== 'rider') return state;
  const laneCount = opts.laneCount ?? DANMAKU_LANE_COUNT;
  const durationMs = opts.durationMs ?? DANMAKU_DURATION_MS;
  const headwayMs = opts.headwayMs ?? DANMAKU_MIN_HEADWAY_MS;
  const maxPending = opts.maxPending ?? DANMAKU_MAX_PENDING;

  const active = pruneDanmaku(state.active, now);
  const lane = state.pending.length === 0 ? allocateDanmakuLane(active, now, laneCount, headwayMs) : null;
  if (lane !== null) {
    const seq = state.seq + 1;
    return {
      active: [
        ...active,
        {
          key: `${message.id}-${seq}`,
          message,
          lane,
          createdAt: now,
          expiresAt: now + durationMs,
          durationMs,
        },
      ],
      pending: state.pending,
      seq,
    };
  }
  const pending = [...state.pending, message];
  return {
    active,
    pending: pending.length > maxPending ? pending.slice(pending.length - maxPending) : pending,
    seq: state.seq,
  };
}

/** 時間推進：清理到期彈幕，並把待播佇列依序補進空出的軌道 */
export function tickDanmaku(
  state: DanmakuState,
  now: number,
  opts: DanmakuScheduleOptions = {},
): DanmakuState {
  const laneCount = opts.laneCount ?? DANMAKU_LANE_COUNT;
  const durationMs = opts.durationMs ?? DANMAKU_DURATION_MS;
  const headwayMs = opts.headwayMs ?? DANMAKU_MIN_HEADWAY_MS;

  const active = pruneDanmaku(state.active, now);
  let pending = state.pending;
  let seq = state.seq;
  let changed = active.length !== state.active.length;

  while (pending.length > 0) {
    const lane = allocateDanmakuLane(active, now, laneCount, headwayMs);
    if (lane === null) break;
    const nextMsg = pending[0]!;
    pending = pending.slice(1);
    seq += 1;
    active.push({
      key: `${nextMsg.id}-${seq}`,
      message: nextMsg,
      lane,
      createdAt: now,
      expiresAt: now + durationMs,
      durationMs,
    });
    changed = true;
  }

  return changed ? { active, pending, seq } : state;
}

/** 計算下一次需要呼叫 tickDanmaku 的毫秒數（沒有進行中或待播時回 null） */
export function nextDanmakuWakeMs(
  state: DanmakuState,
  now: number,
  headwayMs = DANMAKU_MIN_HEADWAY_MS,
): number | null {
  let soonest = Infinity;
  for (const item of state.active) {
    const rem = item.expiresAt - now;
    if (rem < soonest) soonest = rem;
  }
  if (state.pending.length > 0) {
    for (const item of state.active) {
      const headwayRem = item.createdAt + headwayMs - now;
      if (headwayRem < soonest) soonest = headwayRem;
    }
    if (state.active.length === 0) soonest = 0;
  }
  return Number.isFinite(soonest) ? Math.max(0, soonest) : null;
}

// ───────────────────────── 背景深淺狀態機 ─────────────────────────

/** 最後一次觸碰或捲動後多久變回淡背景 */
export const CHAT_BG_DIM_DELAY_MS = 3000;

export type ChatBgTone = 'dim' | 'active';

export interface ChatBgState {
  hovered: boolean;
  lastInteractionAt: number | null;
}

export function initialChatBgState(): ChatBgState {
  return { hovered: false, lastInteractionAt: null };
}

export function onChatPointerEnter(state: ChatBgState, now: number): ChatBgState {
  return { hovered: true, lastInteractionAt: now };
}

export function onChatPointerLeave(state: ChatBgState, now: number): ChatBgState {
  if (!state.hovered && state.lastInteractionAt === null) return state;
  return { hovered: false, lastInteractionAt: now };
}

export function onChatTouchOrScroll(state: ChatBgState, now: number): ChatBgState {
  return { ...state, lastInteractionAt: now };
}

export function resolveChatBgTone(
  state: ChatBgState,
  now: number,
  delayMs = CHAT_BG_DIM_DELAY_MS,
): ChatBgTone {
  if (state.hovered) return 'active';
  if (state.lastInteractionAt !== null && now - state.lastInteractionAt < delayMs) return 'active';
  return 'dim';
}

/** 回傳還需等多久才需檢查轉淡；若已在淡背景或滑鼠停留中則回 null */
export function nextChatBgDimDelay(
  state: ChatBgState,
  now: number,
  delayMs = CHAT_BG_DIM_DELAY_MS,
): number | null {
  if (state.hovered || state.lastInteractionAt === null) return null;
  const remaining = state.lastInteractionAt + delayMs - now;
  return remaining > 0 ? remaining : null;
}

// ───────────────────────── 捲動貼底與未讀計數 ─────────────────────────

export function isNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  thresholdPx = 28,
): boolean {
  return scrollHeight - (scrollTop + clientHeight) <= thresholdPx;
}

export function countUnreadIncoming(
  prevIds: ReadonlySet<string>,
  nextMessages: readonly ChatMessage[],
  atBottom: boolean,
  prevUnread: number,
): number {
  if (atBottom || nextMessages.length === 0) return 0;
  let added = 0;
  for (const m of nextMessages) {
    if (!prevIds.has(m.id)) added += 1;
  }
  return Math.min(nextMessages.length, prevUnread + added);
}

// ───────────────────────── 發言錯誤分類與開放時段 ─────────────────────────

export type ChatDisableReason = 'muted' | 'closed';

export interface ClassifiedChatError {
  message: string;
  disableReason: ChatDisableReason | null;
  keepDraft: boolean;
}

export function classifyChatSendError(err: unknown): ClassifiedChatError {
  if (err instanceof ApiRequestError) {
    if (err.status === 429 || err.code === 'chat_too_fast') {
      return { message: '太快了，等一下再送', disableReason: null, keepDraft: true };
    }
    if (err.status === 403 || err.code === 'chat_muted') {
      return { message: '你已被主辦人禁言', disableReason: 'muted', keepDraft: false };
    }
    if (err.status === 409 || err.code === 'chat_closed') {
      return { message: '聊天室已關閉', disableReason: 'closed', keepDraft: false };
    }
    if (err.status === 0 || err.code === 'network') {
      return { message: '網路連線失敗，請稍後再試', disableReason: null, keepDraft: true };
    }
    return { message: err.message, disableReason: null, keepDraft: true };
  }
  return {
    message: err instanceof Error ? err.message : '送出失敗，請稍後再試',
    disableReason: null,
    keepDraft: true,
  };
}

/** 判斷目前時間是否在聊天室開放發言時段內（與伺服器規格一致） */
export function isChatWindowOpen(startsAt: number, endsAt: number, now: number): boolean {
  return now >= startsAt - TELEMETRY_OPENS_BEFORE_START_MS && now <= endsAt + CHAT_OPEN_AFTER_END_MS;
}

/** 格式化訊息時間（HH:MM，24 小時制） */
export function formatChatTime(sentAt: number): string {
  const d = new Date(sentAt);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
