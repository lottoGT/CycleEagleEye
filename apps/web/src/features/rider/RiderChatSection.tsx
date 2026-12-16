/**
 * 車手騎乘頁聊天區（手機直式／全螢幕半透明疊在地圖下緣；桌機一般模式維持面板）：
 * - 展開時由上到下：標題與收合鈕、訊息清單（至少顯示四行字，不可被擠掉）、單排快速訊息（>= 44px）、打字框
 * - 收合時只剩一條摘要列（最新一則訊息與未讀數＋展開鈕）加上單排快速訊息
 * - 「機械故障了」採警示色，點擊後進入 3 秒可取消倒數，滿 3 秒才實際送出
 * - 打字框受速度門檻保護：騎乘中或速度不明時停用並顯示「騎乘中只能用快速訊息，停車後可打字」
 * - 收到其他車手的即時 mechanical 訊息時通知外層顯示醒目提示，點一下跳至該車友
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import {
  QUICK_CHAT_TEXT,
  type ChatMessage,
  type QuickChatId,
  type RideEvent,
  type Rider,
  type RiderState,
} from '@cgel/shared';
import {
  ChatComposer,
  ChatMessageList,
  ChatSenderBadge,
  classifyChatSendError,
  isChatWindowOpen,
  useChatBgTone,
  useEventChat,
  type ChatCredential,
  type ChatWsEvent,
} from '../chat/index.js';
import {
  buildCollapsedChatSummary,
  cancelMechanicalCountdown,
  computeChatListMinHeightPx,
  mechanicalRemainingMs,
  mechanicalRemainingSeconds,
  pruneCollapsedUnreadOnDelete,
  recordCollapsedUnread,
  resolveRiderTypingState,
  shouldAlertRiderMechanical,
  startMechanicalCountdown,
  toggleRiderChatCollapsed,
  type PendingMechanicalState,
} from './riderChatLogic.js';
import type { RidePhase } from './rideWindow.js';

export const RIDER_QUICK_CHAT_ORDER: readonly QuickChatId[] = [
  'ok',
  'wait',
  'bonk',
  'mechanical',
  'cheer',
  'turn_wait',
  'left',
  'right',
  'look',
  'pull',
];

export interface RiderChatSectionProps {
  eventId: string;
  cred: ChatCredential;
  event: Pick<RideEvent, 'startsAt' | 'endsAt'>;
  now: number;
  selfRiderId: string;
  riders: readonly Rider[];
  phase: RidePhase;
  selfState: RiderState | null;
  subscribeWs: (listener: (ev: ChatWsEvent) => void) => () => void;
  reconnectSeq: number;
  onFocusRider: (riderId: string) => void;
  onMechanicalAlert: (message: ChatMessage) => void;
  /** 手機直式（≤ 600px）或全螢幕時為 true，改用半透明疊層樣式 */
  overlay?: boolean;
  /** 供外層量測聊天疊層高度以抬升地圖底部控制按鈕 */
  containerRef?: Ref<HTMLElement>;
}

export function RiderChatSection({
  eventId,
  cred,
  event,
  now,
  selfRiderId,
  riders,
  phase,
  selfState,
  subscribeWs,
  reconnectSeq,
  onFocusRider,
  onMechanicalAlert,
  overlay = false,
  containerRef,
}: RiderChatSectionProps) {
  const [collapsed, setCollapsed] = useState(false);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  const [unreadIds, setUnreadIds] = useState<ReadonlySet<string>>(() => new Set());
  const [quickSending, setQuickSending] = useState<QuickChatId | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [pendingMech, setPendingMech] = useState<PendingMechanicalState | null>(null);
  const [mechTickNow, setMechTickNow] = useState(() => Date.now());

  const listMinHeightPx = useMemo(() => computeChatListMinHeightPx(), []);
  const bg = useChatBgTone(overlay);
  const bgInteractRef = useRef(bg.onInteract);
  bgInteractRef.current = bg.onInteract;

  const riderColors = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of riders) map.set(r.id, r.color);
    return map;
  }, [riders]);

  // 訂閱刪除事件以同步清除收合狀態下的未讀計數
  useEffect(() => {
    return subscribeWs((ev) => {
      if (ev.type === 'chat_deleted') {
        setUnreadIds((prev) => pruneCollapsedUnreadOnDelete(prev, ev.messageId));
      }
    });
  }, [subscribeWs]);

  const handleLiveMessage = useCallback(
    (msg: ChatMessage) => {
      bgInteractRef.current();
      setUnreadIds((prev) => recordCollapsedUnread(prev, msg, selfRiderId, collapsedRef.current));
      if (shouldAlertRiderMechanical(msg, selfRiderId)) {
        onMechanicalAlert(msg);
      }
    },
    [selfRiderId, onMechanicalAlert],
  );

  const chat = useEventChat({
    eventId,
    cred,
    subscribeWs,
    reconnectSeq,
    onLiveMessage: handleLiveMessage,
  });

  useEffect(() => {
    if (!quickError) return;
    const id = window.setTimeout(() => setQuickError(null), 4000);
    return () => window.clearTimeout(id);
  }, [quickError]);

  const windowOpen = isChatWindowOpen(event.startsAt, event.endsAt, now);

  const typingState = useMemo(
    () => resolveRiderTypingState({ phase, selfState }),
    [phase, selfState],
  );

  const sendQuick = useCallback(
    async (quickId: QuickChatId) => {
      if (!windowOpen || quickSending !== null) return;
      setQuickSending(quickId);
      setQuickError(null);
      try {
        await chat.send({ quickId });
      } catch (err: unknown) {
        const info = classifyChatSendError(err);
        setQuickError(info.message);
      } finally {
        setQuickSending(null);
      }
    },
    [windowOpen, quickSending, chat],
  );

  const sendQuickRef = useRef(sendQuick);
  sendQuickRef.current = sendQuick;

  // 「機械故障了」3 秒送出前可取消計時：取消或卸載即清除計時器，絕不誤送
  useEffect(() => {
    if (!pendingMech) return;
    if (!windowOpen) {
      setPendingMech(cancelMechanicalCountdown());
      return;
    }
    setMechTickNow(Date.now());
    const tickId = window.setInterval(() => {
      setMechTickNow(Date.now());
    }, 200);
    const delay = mechanicalRemainingMs(pendingMech, Date.now());
    const sendId = window.setTimeout(() => {
      setPendingMech(cancelMechanicalCountdown());
      void sendQuickRef.current('mechanical');
    }, delay);
    return () => {
      window.clearInterval(tickId);
      window.clearTimeout(sendId);
    };
  }, [pendingMech, windowOpen]);

  const handleQuickClick = (qid: QuickChatId) => {
    if (!windowOpen || quickSending !== null) return;
    if (qid === 'mechanical') {
      const ts = Date.now();
      setMechTickNow(ts);
      setPendingMech(startMechanicalCountdown(ts));
      return;
    }
    void sendQuick(qid);
  };

  const handleCancelMechanical = () => {
    setPendingMech(cancelMechanicalCountdown());
  };

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const res = toggleRiderChatCollapsed(prev, unreadIds);
      if (!res.collapsed) {
        setUnreadIds(res.unreadIds);
      }
      return res.collapsed;
    });
  };

  const latest = chat.messages.at(-1);
  const collapsedSummary = useMemo(
    () => buildCollapsedChatSummary(chat.messages, unreadIds),
    [chat.messages, unreadIds],
  );
  const mechRemainingSec = mechanicalRemainingSeconds(pendingMech, mechTickNow);

  return (
    <section
      ref={containerRef}
      className="rd-chat"
      data-overlay={overlay ? 'true' : undefined}
      data-bg={overlay ? bg.tone : undefined}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-can-type={typingState.canType ? 'true' : 'false'}
      aria-label="車友聊天與快速訊息"
      onPointerEnter={(e) => bg.onPointerEnter(e.pointerType)}
      onPointerLeave={(e) => bg.onPointerLeave(e.pointerType)}
      onPointerDown={() => bg.onInteract()}
      onTouchStart={() => bg.onInteract()}
      onWheel={() => bg.onInteract()}
      onFocusCapture={() => bg.onInteract()}
      onKeyDownCapture={() => bg.onInteract()}
    >
      {collapsed ? (
        <button
          type="button"
          className="rd-chat-collapsed-bar"
          aria-expanded={false}
          onClick={toggleCollapsed}
        >
          <span className="rd-chat-latest ch-sender" data-kind={latest?.kind}>
            {collapsedSummary.hasLatest ? (
              <>
                {collapsedSummary.isMechanical ? (
                  <span className="rd-chat-latest-warn" aria-hidden="true">
                    ⚠{' '}
                  </span>
                ) : null}
                {latest && <ChatSenderBadge message={latest} riderColors={riderColors} />}
                <strong className="rd-chat-latest-sender">{collapsedSummary.senderName}：</strong>
                <span className="rd-chat-latest-text">{collapsedSummary.previewText}</span>
              </>
            ) : (
              <span className="rd-chat-latest-empty">{collapsedSummary.previewText}</span>
            )}
          </span>
          <span
            className="rd-chat-unread-badge"
            data-has-unread={collapsedSummary.unreadCount > 0 ? 'true' : 'false'}
          >
            {collapsedSummary.unreadCount > 0 ? `${collapsedSummary.unreadCount} 則未讀` : '0 未讀'}
          </span>
          <span className="rd-chat-expand-hint">展開 ▴</span>
        </button>
      ) : (
        <>
          <div className="rd-chat-header">
            <div className="rd-chat-title-group">
              <h2 className="rd-chat-title">聊天室</h2>
              <span className="rd-muted rd-chat-count">{chat.messages.length} 則</span>
            </div>
            <button
              type="button"
              className="rd-chat-toggle"
              aria-expanded={true}
              onClick={toggleCollapsed}
            >
              收合 ▾
            </button>
          </div>

          <div className="rd-chat-list-box" style={{ minHeight: `${listMinHeightPx}px` }}>
            <ChatMessageList
              messages={chat.messages}
              riderColors={riderColors}
              variant={overlay ? 'overlay' : 'panel'}
              toneOverride={overlay ? bg.tone : undefined}
              onBgInteract={overlay ? bg.onInteract : undefined}
              loadError={chat.loadError}
              onRetryLoad={chat.reload}
              onPickRider={onFocusRider}
              emptyText="還沒有訊息，可用下方快速訊息向車友打招呼"
            />
          </div>
        </>
      )}

      <div className="rd-quick-bar" role="group" aria-label="快速訊息">
        {RIDER_QUICK_CHAT_ORDER.map((qid) => {
          const isMechanical = qid === 'mechanical';
          const isMechCounting = isMechanical && pendingMech !== null;
          return (
            <button
              key={qid}
              type="button"
              className={isMechanical ? 'rd-quick-btn rd-quick-btn-mech' : 'rd-quick-btn'}
              data-quick={qid}
              disabled={!windowOpen || quickSending !== null || isMechCounting}
              onClick={() => handleQuickClick(qid)}
            >
              {isMechanical ? (
                <>
                  <span aria-hidden="true">⚠</span>
                  <span>
                    {isMechCounting ? `機械故障了（${mechRemainingSec}s）` : QUICK_CHAT_TEXT[qid]}
                  </span>
                </>
              ) : (
                QUICK_CHAT_TEXT[qid]
              )}
            </button>
          );
        })}
      </div>

      {pendingMech !== null ? (
        <div className="rd-mech-pending" role="alert" aria-live="assertive">
          <span className="rd-mech-pending-text">
            ⚠ 將在 {Math.max(1, mechRemainingSec)} 秒後送出「機械故障了」
          </span>
          <button
            type="button"
            className="rd-mech-cancel-btn"
            onClick={handleCancelMechanical}
          >
            取消
          </button>
        </div>
      ) : null}

      {quickError ? (
        <p className="rd-chat-quick-err" role="alert">
          {quickError}
        </p>
      ) : null}

      {!collapsed ? (
        <div className="rd-chat-composer-slot">
          <ChatComposer
            onSend={chat.send}
            requireNickname={false}
            windowClosed={!windowOpen}
            lockedMessage={typingState.lockedReason}
            placeholder="停車時可在此輸入訊息…"
          />
        </div>
      ) : null}
    </section>
  );
}
