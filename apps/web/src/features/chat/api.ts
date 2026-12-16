/**
 * 聊天室 REST API 封裝（觀戰室、車手頁、主辦人後台共用）。
 * 憑證依角色分別以 ?t=、Authorization: Bearer、或 same-origin cookie 傳遞。
 */
import { API, ChatHistoryResponse, ChatMessage, type ChatMuteRequest, type SendChatRequest } from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';

export type ChatCredential =
  | { kind: 'spectator'; token: string }
  | { kind: 'rider'; token: string }
  | { kind: 'support'; token: string }
  | { kind: 'host' };

function buildChatUrl(eventId: string, cred: ChatCredential): string {
  const base = API.eventChat(encodeURIComponent(eventId));
  return cred.kind === 'spectator' ? `${base}?t=${encodeURIComponent(cred.token)}` : base;
}

function buildRequestInit(cred: ChatCredential, init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  if (cred.kind === 'rider' || cred.kind === 'support') {
    headers.set('authorization', `Bearer ${cred.token}`);
  }
  return {
    ...init,
    headers,
    credentials: cred.kind === 'host' ? 'same-origin' : 'omit',
  };
}

async function requestJson(path: string, init: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認網路後再試。');
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiRequestError(
      res.status,
      err?.code ?? `http_${res.status}`,
      err?.message ?? `伺服器錯誤（${res.status}）`,
      err?.details,
    );
  }
  return body;
}

/** 讀取該場活動的全部聊天歷史（由舊到新） */
export async function fetchChatHistory(
  eventId: string,
  cred: ChatCredential,
  signal?: AbortSignal,
): Promise<ChatMessage[]> {
  const body = await requestJson(buildChatUrl(eventId, cred), buildRequestInit(cred, { method: 'GET', signal }));
  const parsed = ChatHistoryResponse.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的聊天紀錄格式不正確');
  }
  return parsed.data.messages;
}

/** 發送一則聊天訊息，回傳伺服器建好的 ChatMessage */
export async function sendChatMessage(
  eventId: string,
  cred: ChatCredential,
  payload: SendChatRequest,
  signal?: AbortSignal,
): Promise<ChatMessage> {
  const body = await requestJson(
    buildChatUrl(eventId, cred),
    buildRequestInit(cred, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    }),
  );
  const parsed = ChatMessage.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的訊息格式不正確');
  }
  return parsed.data;
}

/** 主辦人刪除單則聊天訊息（204，伺服器同步廣播 chat_deleted） */
export async function deleteChatMessage(eventId: string, messageId: string): Promise<void> {
  await requestJson(
    API.eventChatMessage(encodeURIComponent(eventId), encodeURIComponent(messageId)),
    { method: 'DELETE', credentials: 'same-origin' },
  );
}

/** 主辦人依觀戰者裝置 clientId 禁言（204） */
export async function muteChatClient(eventId: string, clientId: string): Promise<void> {
  const payload: ChatMuteRequest = { clientId };
  await requestJson(API.eventChatMute(encodeURIComponent(eventId)), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** 主辦人解除觀戰者裝置 clientId 禁言（204） */
export async function unmuteChatClient(eventId: string, clientId: string): Promise<void> {
  const payload: ChatMuteRequest = { clientId };
  await requestJson(API.eventChatMute(encodeURIComponent(eventId)), {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
