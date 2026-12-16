/**
 * 主辦人後台活動頁的「聊天」管理區塊：
 * - 讀取全部聊天歷史並透過 WebSocket（role: 'host'）即時接收新訊息與刪訊
 * - 以「主辦人」身分發言
 * - 每則訊息皆可刪除
 * - 觀戰者訊息可依 clientId 禁言／解除禁言，已禁言裝置醒目標示（含訊息列標章與上方已禁言裝置列）
 * - 機械故障訊息（quickId === 'mechanical'）醒目標示
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WS_PATH, type ChatMessage, type RideEvent } from '@cgel/shared';
import { Panel, toast } from '../../ui/index.js';
import {
  ChatComposer,
  ChatMessageList,
  formatChatTime,
  isChatWindowOpen,
  useEventChat,
  type ChatWsEvent,
} from '../chat/index.js';
import { ApiRequestError, errorMessage, hostApi } from './api.js';
import {
  applyMuteClient,
  applyUnmuteClient,
  collectMechanicalMessages,
  HostChatLink,
  loadMutedClients,
  saveMutedClients,
  shortClientId,
  syncMutedNicknames,
  type HostSocketLike,
  type MutedClientRecord,
} from './hostChatLogic.js';
import { redirectIfUnauthorized } from './session.js';

function wsUrl(): string {
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${WS_PATH}`;
}

const HOST_CRED = { kind: 'host' as const };

export function HostChatPanel({ event }: { event: RideEvent }) {
  const eventId = event.id;
  const [now, setNow] = useState(() => Date.now());
  const [wsOpenSeq, setWsOpenSeq] = useState(0);
  const [riderColors, setRiderColors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [mutedRecords, setMutedRecords] = useState<MutedClientRecord[]>(() => loadMutedClients(eventId));
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);

  const chatListenersRef = useRef(new Set<(ev: ChatWsEvent) => void>());

  useEffect(() => {
    setMutedRecords(loadMutedClients(eventId));
  }, [eventId]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (typeof WebSocket === 'undefined') return;
    const link = new HostChatLink({
      eventId,
      openSocket: () => new WebSocket(wsUrl()) as unknown as HostSocketLike,
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
    });
    const unsubStatus = link.subscribe((st) => {
      setWsOpenSeq(st.openSeq);
      if (st.snapshot) {
        const colors = new Map<string, string>();
        for (const r of st.snapshot.riders) colors.set(r.id, r.color);
        setRiderColors(colors);
      }
    });
    const unsubChat = link.subscribeChat((ev) => {
      for (const fn of chatListenersRef.current) fn(ev);
    });
    link.start();
    const onVisible = () => {
      if (document.visibilityState === 'visible') link.nudge();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      unsubChat();
      unsubStatus();
      link.dispose();
    };
  }, [eventId]);

  const subscribeWs = useCallback((listener: (ev: ChatWsEvent) => void) => {
    chatListenersRef.current.add(listener);
    return () => {
      chatListenersRef.current.delete(listener);
    };
  }, []);

  const chat = useEventChat({
    eventId,
    cred: HOST_CRED,
    subscribeWs,
    reconnectSeq: wsOpenSeq,
  });

  // 訊息載入或更新時，若已禁言 clientId 改過暱稱則同步更新顯示並寫回 localStorage
  useEffect(() => {
    setMutedRecords((prev) => {
      const synced = syncMutedNicknames(prev, chat.messages);
      if (synced !== prev) saveMutedClients(eventId, synced);
      return synced;
    });
  }, [eventId, chat.messages]);

  const mutedSet = useMemo(() => new Set(mutedRecords.map((r) => r.clientId)), [mutedRecords]);
  const mechanicalMessages = useMemo(() => collectMechanicalMessages(chat.messages), [chat.messages]);
  const latestMechanical = mechanicalMessages.length > 0 ? mechanicalMessages[mechanicalMessages.length - 1]! : null;
  const windowOpen = isChatWindowOpen(event.startsAt, event.endsAt, now);

  const handleDelete = async (msg: ChatMessage) => {
    const actionKey = `del:${msg.id}`;
    setBusyActionKey(actionKey);
    try {
      await hostApi.deleteChatMessage(eventId, msg.id);
      chat.removeLocal(msg.id);
      toast('已刪除訊息', 'ok');
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) {
        chat.removeLocal(msg.id);
      } else if (!redirectIfUnauthorized(err)) {
        toast(`刪除失敗：${errorMessage(err)}`, 'error');
      }
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleMute = async (clientId: string, nickname: string) => {
    const actionKey = `mute:${clientId}`;
    setBusyActionKey(actionKey);
    try {
      await hostApi.muteChatClient(eventId, { clientId });
      setMutedRecords((prev) => {
        const next = applyMuteClient(prev, clientId, nickname, Date.now());
        saveMutedClients(eventId, next);
        return next;
      });
      toast(`已禁言「${nickname}」（#${shortClientId(clientId)}）`, 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) {
        toast(`禁言失敗：${errorMessage(err)}`, 'error');
      }
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleUnmute = async (clientId: string, nickname: string) => {
    const actionKey = `unmute:${clientId}`;
    setBusyActionKey(actionKey);
    try {
      await hostApi.unmuteChatClient(eventId, { clientId });
      setMutedRecords((prev) => {
        const next = applyUnmuteClient(prev, clientId);
        saveMutedClients(eventId, next);
        return next;
      });
      toast(`已解除禁言「${nickname}」（#${shortClientId(clientId)}）`, 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) {
        toast(`解除禁言失敗：${errorMessage(err)}`, 'error');
      }
    } finally {
      setBusyActionKey(null);
    }
  };

  const renderMessageActions = (msg: ChatMessage) => {
    const canMute = msg.kind === 'spectator' && msg.clientId !== null;
    const cid = msg.clientId;
    const isMuted = cid ? mutedSet.has(cid) : false;

    return (
      <>
        {canMute && cid ? (
          <>
            <code className="host-chat-cid" title={`觀戰裝置 clientId：${cid}`}>
              #{shortClientId(cid)}
            </code>
            {isMuted ? <span className="host-chat-muted-badge">已禁言</span> : null}
            {isMuted ? (
              <button
                type="button"
                className="host-chat-act-btn host-chat-act-unmute"
                disabled={busyActionKey !== null}
                aria-label={`解除禁言 ${msg.nickname}`}
                onClick={() => void handleUnmute(cid, msg.nickname)}
              >
                解除禁言
              </button>
            ) : (
              <button
                type="button"
                className="host-chat-act-btn host-chat-act-mute"
                disabled={busyActionKey !== null}
                aria-label={`禁言 ${msg.nickname}`}
                onClick={() => void handleMute(cid, msg.nickname)}
              >
                禁言
              </button>
            )}
          </>
        ) : null}
        <button
          type="button"
          className="host-chat-act-btn host-chat-act-del"
          disabled={busyActionKey !== null}
          aria-label={`刪除 ${msg.nickname} 的訊息`}
          onClick={() => void handleDelete(msg)}
        >
          刪除
        </button>
      </>
    );
  };

  return (
    <Panel
      className="host-chat-panel"
      title={
        <>
          聊天室
          <span className="host-muted host-title-extra">・{chat.messages.length} 則</span>
          {mutedRecords.length > 0 ? (
            <span className="host-chat-muted-pill">已禁言 {mutedRecords.length}</span>
          ) : null}
        </>
      }
    >
      <div className="host-chat-stack">
        {latestMechanical ? (
          <div className="host-chat-mech-banner" role="status">
            <span className="host-chat-mech-icon" aria-hidden="true">
              ⚠
            </span>
            <span>
              機械故障通報：<strong>{latestMechanical.nickname}</strong>（
              {formatChatTime(latestMechanical.sentAt)}）
              {mechanicalMessages.length > 1 ? ` 等共 ${mechanicalMessages.length} 則` : ''}
            </span>
          </div>
        ) : null}

        {mutedRecords.length > 0 ? (
          <div className="host-chat-muted-bar" aria-label="已禁言裝置清單">
            <span className="host-chat-muted-title">已禁言裝置：</span>
            <div className="host-chat-muted-chips">
              {mutedRecords.map((rec) => (
                <span
                  key={rec.clientId}
                  className="host-chat-muted-chip"
                  title={`裝置 clientId：${rec.clientId}`}
                >
                  <span className="host-chat-muted-badge">已禁言</span>
                  <span className="host-chat-muted-name">{rec.nickname}</span>
                  <code className="host-chat-cid">#{shortClientId(rec.clientId)}</code>
                  <button
                    type="button"
                    className="host-chat-act-btn host-chat-act-unmute"
                    disabled={busyActionKey !== null}
                    onClick={() => void handleUnmute(rec.clientId, rec.nickname)}
                  >
                    解除禁言
                  </button>
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <div className="host-chat-list-box">
          <ChatMessageList
            messages={chat.messages}
            riderColors={riderColors}
            variant="panel"
            loadError={chat.loadError}
            onRetryLoad={chat.reload}
            renderActions={renderMessageActions}
            emptyText="目前還沒有聊天訊息"
          />
        </div>

        <div className="host-chat-composer-area">
          <div className="host-chat-sender-hint">
            <span className="ch-badge-host">主辦</span>
            <span>以「主辦人」身分發言</span>
          </div>
          <ChatComposer
            onSend={chat.send}
            requireNickname={false}
            windowClosed={!windowOpen}
            placeholder="輸入主辦人公告或回覆訊息…"
          />
        </div>
      </div>
    </Panel>
  );
}
