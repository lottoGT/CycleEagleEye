/**
 * 共用聊天訊息清單元件（供觀戰室、車手頁、主辦人後台共用）：
 * - 新訊息在下方，保留全部訊息可捲動看舊訊息，文字不會淡掉
 * - 使用者往上捲時不強行跳到底，改顯示「↓ N 則新訊息」，點擊跳回最新
 * - variant="overlay"（觀戰室）：平時淡半透明面板＋身分底色；觸碰／捲動／滑鼠移入時 ~150ms 變深，
 *   最後一次互動約 3 秒後慢慢變回淡
 * - 發言者樣式：車手色點、主辦徽章、補給車圖示、親友「觀」字
 * - quickId = mechanical：警示色＋圖示醒目標示
 * - 一律純文字呈現，不使用 dangerouslySetInnerHTML
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage } from '@cgel/shared';
import {
  CHAT_BG_DIM_DELAY_MS,
  countUnreadIncoming,
  formatChatTime,
  initialChatBgState,
  isNearBottom,
  nextChatBgDimDelay,
  onChatPointerEnter,
  onChatPointerLeave,
  onChatTouchOrScroll,
  resolveChatBgTone,
  type ChatBgState,
  type ChatBgTone,
} from './logic.js';
import './chat.css';

export function ChatSenderBadge({ message, riderColors }: {
  message: ChatMessage;
  riderColors?: ReadonlyMap<string, string>;
}) {
  switch (message.kind) {
    case 'host': return <span className="ch-badge-host">主辦</span>;
    case 'support': return <span className="ch-badge-support" role="img" aria-label="補給車">🚐</span>;
    case 'spectator': return <span className="ch-badge-spectator" aria-label="觀戰親友">觀</span>;
    case 'rider': {
      const color = message.riderId ? riderColors?.get(message.riderId) : undefined;
      return <span className="ch-rider-dot" role="img" aria-label="車手" style={{ backgroundColor: color ?? DEFAULT_RIDER_COLOR }} />;
    }
  }
}

export interface ChatMessageListProps {
  messages: readonly ChatMessage[];
  /** riderId -> 車手代表色（來自 RoomSnapshot.riders） */
  riderColors?: ReadonlyMap<string, string>;
  /** overlay：觀戰室半透明深淺背景；panel：車手／主辦人實色面板 */
  variant?: 'overlay' | 'panel';
  /** 由外層容器統一管理半透明深淺時傳入（觀戰室不傳，維持內建狀態） */
  toneOverride?: ChatBgTone;
  /** 內層捲動或互動時通知外層容器延長深色背景時間 */
  onBgInteract?: () => void;
  emptyText?: string;
  loadError?: string | null;
  onRetryLoad?: () => void;
  /** 點擊車手（例如機械故障訊息）時關注該車手 */
  onPickRider?: (riderId: string) => void;
  /** 供主辦人後台插入刪除／禁言等操作按鈕 */
  renderActions?: (message: ChatMessage) => ReactNode;
  /** 手機直式 1/4 緊湊單行樣式 */
  compact?: boolean;
  className?: string;
}

const DEFAULT_RIDER_COLOR = '#38bdf8';

export interface UseChatBgToneResult {
  tone: ChatBgTone;
  onPointerEnter: (pointerType: string) => void;
  onPointerLeave: (pointerType: string) => void;
  onInteract: () => void;
}

export function useChatBgTone(enabled: boolean): UseChatBgToneResult {
  const [bgState, setBgState] = useState<ChatBgState>(() => initialChatBgState());
  const [now, setNow] = useState(() => Date.now());

  const bump = useCallback((updater: (prev: ChatBgState, ts: number) => ChatBgState) => {
    const ts = Date.now();
    setNow(ts);
    setBgState((prev) => updater(prev, ts));
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const delay = nextChatBgDimDelay(bgState, Date.now(), CHAT_BG_DIM_DELAY_MS);
    if (delay === null) return;
    const id = window.setTimeout(() => setNow(Date.now()), delay + 20);
    return () => window.clearTimeout(id);
  }, [enabled, bgState, now]);

  const tone = enabled ? resolveChatBgTone(bgState, now, CHAT_BG_DIM_DELAY_MS) : 'active';

  return {
    tone,
    onPointerEnter: (pointerType: string) => {
      if (!enabled) return;
      if (pointerType === 'mouse') bump(onChatPointerEnter);
      else bump(onChatTouchOrScroll);
    },
    onPointerLeave: (pointerType: string) => {
      if (!enabled) return;
      if (pointerType === 'mouse') bump(onChatPointerLeave);
    },
    onInteract: () => {
      if (!enabled) return;
      bump(onChatTouchOrScroll);
    },
  };
}

export function ChatMessageList({
  messages,
  riderColors,
  variant = 'overlay',
  toneOverride,
  onBgInteract,
  emptyText = '還沒有聊天訊息',
  loadError = null,
  onRetryLoad,
  onPickRider,
  renderActions,
  compact = false,
  className,
}: ChatMessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  const initialScrolledRef = useRef(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const bg = useChatBgTone(variant === 'overlay' && toneOverride === undefined);
  const effectiveTone = toneOverride ?? bg.tone;

  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    atBottomRef.current = true;
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  const scrollToBottom = useCallback(() => {
    jumpToBottom();
    setUnreadCount(0);
    bg.onInteract();
    onBgInteract?.();
  }, [jumpToBottom, bg, onBgInteract]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const near = isNearBottom(el.scrollTop, el.clientHeight, el.scrollHeight);
    atBottomRef.current = near;
    if (near) {
      setUnreadCount(0);
    }
    if (programmaticScrollRef.current) {
      programmaticScrollRef.current = false;
      return;
    }
    bg.onInteract();
    onBgInteract?.();
  }, [bg, onBgInteract]);

  // 視窗尺寸或直橫切換改變容器高度時，若原本貼底則維持貼在最新訊息
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (atBottomRef.current) {
        jumpToBottom();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [jumpToBottom]);

  useLayoutEffect(() => {
    const prevIds = prevIdsRef.current;
    const nextIds = new Set(messages.map((m) => m.id));
    prevIdsRef.current = nextIds;

    if (messages.length === 0) {
      setUnreadCount(0);
      return;
    }

    // 有人說話：背景先變深讓新訊息看得清楚，沒人說話後照原本的計時慢慢變回半透明（第一次載入歷史不算）
    if (prevIds.size > 0 && messages.some((m) => !prevIds.has(m.id))) {
      bg.onInteract();
      onBgInteract?.();
    }

    if (!initialScrolledRef.current || atBottomRef.current) {
      initialScrolledRef.current = true;
      jumpToBottom();
      setUnreadCount(0);
      return;
    }

    setUnreadCount((prev) => countUnreadIncoming(prevIds, messages, false, prev));
  }, [messages, jumpToBottom]);

  const wrapClass = ['ch-list-wrap', compact ? 'ch-list-compact' : '', className ?? ''].filter(Boolean).join(' ');

  return (
    <section
      className={wrapClass}
      data-variant={variant}
      data-bg={effectiveTone}
      aria-label="聊天室訊息"
      onPointerEnter={(e) => bg.onPointerEnter(e.pointerType)}
      onPointerLeave={(e) => bg.onPointerLeave(e.pointerType)}
      onPointerDown={() => bg.onInteract()}
      onTouchStart={() => bg.onInteract()}
      onWheel={() => bg.onInteract()}
    >
      <div
        ref={scrollRef}
        className="ch-scroll"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        onScroll={handleScroll}
      >
        {loadError && messages.length === 0 ? (
          <div className="ch-empty ch-empty-err">
            <span>{loadError}</span>
            {onRetryLoad ? (
              <button type="button" className="ch-retry-btn" onClick={onRetryLoad}>
                重試
              </button>
            ) : null}
          </div>
        ) : messages.length === 0 ? (
          <p className="ch-empty">{emptyText}</p>
        ) : (
          <ol className="ch-items">
            {messages.map((m) => {
              const isMechanical = m.quickId === 'mechanical';
              const canFocusRider = Boolean(m.riderId && onPickRider);

              return (
                <li
                  key={m.id}
                  className="ch-item ch-sender"
                  data-kind={m.kind}
                  data-mechanical={isMechanical ? 'true' : undefined}
                >
                  <div className="ch-item-line">
                    {isMechanical ? (
                      <span className="ch-mech-icon" aria-label="機械故障警示">
                        ⚠
                      </span>
                    ) : null}
                    <ChatSenderBadge message={m} riderColors={riderColors} />
                    {canFocusRider ? (
                      <button
                        type="button"
                        className="ch-name ch-name-btn"
                        onClick={() => onPickRider!(m.riderId!)}
                        title={`關注 ${m.nickname}`}
                      >
                        {m.nickname}
                      </button>
                    ) : (
                      <span className="ch-name">{m.nickname}</span>
                    )}
                    <span className="ch-colon" aria-hidden="true">
                      ：
                    </span>
                    <span className="ch-text">{m.text}</span>
                    <time className="ch-time" dateTime={new Date(m.sentAt).toISOString()}>
                      {formatChatTime(m.sentAt)}
                    </time>
                    {renderActions ? <span className="ch-item-actions">{renderActions(m)}</span> : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {unreadCount > 0 ? (
        <button
          type="button"
          className="ch-unread-pill"
          onClick={scrollToBottom}
          aria-label={`跳至最新的 ${unreadCount} 則新訊息`}
        >
          ↓ {unreadCount} 則新訊息
        </button>
      ) : null}
    </section>
  );
}
