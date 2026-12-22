/**
 * 聊天室資料流 hook（供觀戰室、車手頁、主辦人後台共用）：
 * - 掛載時以 GET 讀取歷史紀錄
 * - 透過 WebSocket 訂閱接收即時 chat / chat_deleted
 * - 斷線重連後（reconnectSeq 遞增）重讀一次歷史補漏並移除已刪訊息
 * - POST 發送後的回應與 WebSocket 廣播依 id 去重
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage, SendChatRequest } from '@cgel/shared';
import { fetchChatHistory, sendChatMessage, type ChatCredential } from './api.js';
import { appendChatMessage, reconcileChatHistory, removeChatMessage } from './logic.js';

export type ChatWsEvent =
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat_deleted'; messageId: string };

export interface UseEventChatOptions {
  eventId: string;
  cred: ChatCredential;
  /** 選填：送出訊息時改用不同憑證（例如觀眾連結已登入主辦人，以 host cookie 發言）；省略時沿用 cred */
  sendCred?: ChatCredential;
  /** 訂閱外部 WebSocket（例如 SpectatorLink.subscribeChat） */
  subscribeWs?: (listener: (ev: ChatWsEvent) => void) => () => void;
  /** WebSocket 每次（重新）連上並收到快照時遞增；>= 2 代表斷線重連，會重讀歷史補漏 */
  reconnectSeq?: number;
  /** 透過 WebSocket 即時收到新訊息時觸發（供彈幕、機械故障警示使用；不對歷史重複觸發） */
  onLiveMessage?: (message: ChatMessage) => void;
}

export interface EventChatModel {
  messages: ChatMessage[];
  loaded: boolean;
  loadError: string | null;
  send: (payload: SendChatRequest) => Promise<ChatMessage>;
  removeLocal: (messageId: string) => void;
  reload: () => void;
}

export function useEventChat({
  eventId,
  cred,
  sendCred,
  subscribeWs,
  reconnectSeq = 0,
  onLiveMessage,
}: UseEventChatOptions): EventChatModel {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const onLiveRef = useRef(onLiveMessage);
  onLiveRef.current = onLiveMessage;

  // 追蹤已出現過的即時訊息 id，避免 POST 回應＋WS 廣播重複觸發 onLiveMessage
  const seenIdsRef = useRef<Set<string>>(new Set());
  // 歷史請求進行中收到的 WS 事件暫存，請求回來時併入以免漏訊息或復活已刪訊息
  const fetchBufferRef = useRef<{
    active: boolean;
    added: ChatMessage[];
    deleted: Set<string>;
  }>({ active: false, added: [], deleted: new Set() });

  const credKey = cred.kind === 'host' ? 'host' : `${cred.kind}:${cred.token}`;
  const effectiveSendCred = sendCred ?? cred;
  const sendCredRef = useRef(effectiveSendCred);
  sendCredRef.current = effectiveSendCred;
  const sendCredKey =
    effectiveSendCred.kind === 'host' ? 'host' : `${effectiveSendCred.kind}:${effectiveSendCred.token}`;
  const lastReconnectRef = useRef(reconnectSeq);

  // 換活動時清空狀態
  useEffect(() => {
    setMessages([]);
    setLoaded(false);
    setLoadError(null);
    seenIdsRef.current = new Set();
    lastReconnectRef.current = reconnectSeq;
  }, [eventId, credKey]);

  // 初次載入與手動重載讀取歷史
  const loadHistory = useCallback(
    (signal: AbortSignal) => {
      const buf = fetchBufferRef.current;
      buf.active = true;
      buf.added = [];
      buf.deleted = new Set();

      fetchChatHistory(eventId, cred, signal)
        .then((list) => {
          if (signal.aborted) return;
          for (const m of list) seenIdsRef.current.add(m.id);
          const merged = reconcileChatHistory(list, buf.added, buf.deleted);
          for (const m of merged) seenIdsRef.current.add(m.id);
          setMessages(merged);
          setLoadError(null);
          setLoaded(true);
        })
        .catch((err: unknown) => {
          if (signal.aborted) return;
          setLoadError(err instanceof Error ? err.message : '無法讀取聊天紀錄');
          setLoaded(true);
        })
        .finally(() => {
          if (!signal.aborted) {
            buf.active = false;
            buf.added = [];
            buf.deleted = new Set();
          }
        });
    },
    [eventId, credKey],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    loadHistory(ctrl.signal);
    return () => ctrl.abort();
  }, [loadHistory, reloadNonce]);

  // 斷線重連後重讀歷史補漏（reconnectSeq >= 2 且有遞增時觸發）
  useEffect(() => {
    if (reconnectSeq >= 2 && reconnectSeq > lastReconnectRef.current) {
      lastReconnectRef.current = reconnectSeq;
      const ctrl = new AbortController();
      loadHistory(ctrl.signal);
      return () => ctrl.abort();
    }
    lastReconnectRef.current = reconnectSeq;
  }, [reconnectSeq, loadHistory]);

  // 訂閱 WebSocket 即時訊息與刪除事件
  useEffect(() => {
    if (!subscribeWs) return;
    return subscribeWs((ev) => {
      if (ev.type === 'chat') {
        const isNew = !seenIdsRef.current.has(ev.message.id);
        seenIdsRef.current.add(ev.message.id);
        if (fetchBufferRef.current.active) {
          fetchBufferRef.current.added.push(ev.message);
        }
        setMessages((prev) => appendChatMessage(prev, ev.message));
        if (isNew) {
          onLiveRef.current?.(ev.message);
        }
      } else if (ev.type === 'chat_deleted') {
        if (fetchBufferRef.current.active) {
          fetchBufferRef.current.deleted.add(ev.messageId);
        }
        setMessages((prev) => removeChatMessage(prev, ev.messageId));
      }
    });
  }, [subscribeWs]);

  const send = useCallback(
    async (payload: SendChatRequest): Promise<ChatMessage> => {
      const created = await sendChatMessage(eventId, sendCredRef.current, payload);
      seenIdsRef.current.add(created.id);
      if (fetchBufferRef.current.active) {
        fetchBufferRef.current.added.push(created);
      }
      setMessages((prev) => appendChatMessage(prev, created));
      return created;
    },
    [eventId, sendCredKey],
  );

  const removeLocal = useCallback((messageId: string) => {
    if (fetchBufferRef.current.active) {
      fetchBufferRef.current.deleted.add(messageId);
    }
    setMessages((prev) => removeChatMessage(prev, messageId));
  }, []);

  const reload = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  return { messages, loaded, loadError, send, removeLocal, reload };
}
