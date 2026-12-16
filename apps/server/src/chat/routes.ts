import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  API,
  CHAT_MIN_INTERVAL_MS,
  CHAT_OPEN_AFTER_END_MS,
  ChatMuteRequest,
  QUICK_CHAT_TEXT,
  SendChatRequest,
  TELEMETRY_OPENS_BEFORE_START_MS,
  type ChatHistoryResponse,
  type QuickChatId,
} from '@cgel/shared';
import { eventAccessError, resolveEventAccess } from '../auth/eventAccess.js';
import { requireHost } from '../auth/hostSession.js';
import { apiError, pathParam, readJson } from '../errors.js';
import { supportAccess } from '../support/access.js';
import type { Services } from '../services.js';

/** 聊天一次請求最多 8 KB（80 字的訊息加暱稱與識別碼遠小於這個值） */
export const CHAT_MAX_BODY_BYTES = 8 * 1024;
/** 同一場活動所有觀戰者合計：每 CHAT_SPECTATOR_WINDOW_MS 最多幾則（換識別碼也洗不了版） */
export const CHAT_SPECTATOR_BURST = 20;
export const CHAT_SPECTATOR_WINDOW_MS = 10_000;
/** 每個字後面最多保留幾個組合符號（重音、變體選擇符等），避免疊字符號往上下長出去蓋住其他訊息 */
const MAX_COMBINING_MARKS = 2;

/**
 * 清理聊天文字：
 * - 去掉控制字元（\u0000-\u001f、\u007f）與零寬字元
 * - 去掉方向控制字元（\u200e、\u200f、\u202a-\u202e、\u2066-\u2069），避免把文字倒過來顯示冒充別的內容
 * - 連續的組合符號只留前 MAX_COMBINING_MARKS 個
 * - 去掉前後空白
 */
export function sanitizeChatText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\p{M}+/gu, (marks) => Array.from(marks).slice(0, MAX_COMBINING_MARKS).join(''))
    .trim();
}

export function chatRoutes(s: Services) {
  const app = new Hono();
  const lastSentAt = new Map<string, number>();
  /** 每場活動觀戰者最近的發言時間（只留視窗內的） */
  const spectatorBursts = new Map<string, number[]>();
  const chatBodyLimit = bodyLimit({
    maxSize: CHAT_MAX_BODY_BYTES,
    onError: (c) => apiError(c, 413, 'payload_too_large', '訊息內容太大'),
  });

  app.get(API.eventChat(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const access = supportAccess(c, s, eventId) ?? resolveEventAccess(c, s, eventId);
    if (!access.ok) return eventAccessError(c, access.code, '需要車手、補給車、觀戰或主辦人憑證');
    return c.json({ messages: s.chat.list(eventId) } satisfies ChatHistoryResponse);
  });

  app.post(API.eventChat(':eventId'), chatBodyLimit, async (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');

    const sender = supportAccess(c, s, eventId) ?? resolveEventAccess(c, s, eventId);
    if (!sender.ok) return eventAccessError(c, sender.code, '需要車手、補給車、觀戰或主辦人憑證');

    const body = await readJson(c, SendChatRequest);
    if (!body.ok) return body.response;

    let quickId: QuickChatId | null = null;
    let text: string;
    if (body.data.quickId !== undefined) {
      if (sender.kind === 'spectator') {
        return apiError(c, 400, 'bad_request', '觀戰者不能使用快速訊息');
      }
      if (sender.kind === 'support') {
        return apiError(c, 400, 'bad_request', '補給車只能發送文字訊息');
      }
      quickId = body.data.quickId;
      text = QUICK_CHAT_TEXT[quickId];
    } else {
      text = sanitizeChatText(body.data.text ?? '');
      if (!text) return apiError(c, 400, 'bad_request', '訊息內容不能為空');
    }

    let nickname: string;
    let riderId: string | null = null;
    let clientId: string | null = null;
    let rateKey: string;

    if (sender.kind === 'spectator') {
      nickname = body.data.nickname ? sanitizeChatText(body.data.nickname) : '';
      if (!nickname) return apiError(c, 400, 'bad_request', '觀戰者必須填寫暱稱');
      if (!body.data.clientId) return apiError(c, 400, 'bad_request', '觀戰者必須提供 clientId');
      clientId = body.data.clientId;
      rateKey = `${eventId}:client:${clientId}`;
    } else if (sender.kind === 'rider') {
      nickname = sender.rider.name;
      riderId = sender.rider.id;
      rateKey = `${eventId}:rider:${sender.rider.id}`;
    } else if (sender.kind === 'support') {
      nickname = sender.vehicle.name;
      rateKey = `${eventId}:support:${sender.vehicle.id}`;
    } else {
      nickname = '主辦人';
      rateKey = `${eventId}:host`;
    }

    const now = s.clock();
    const closed = sender.kind === 'support' ? now >= event.endsAt : now > event.endsAt + CHAT_OPEN_AFTER_END_MS;
    if (now < event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS || closed) {
      return apiError(c, 409, 'chat_closed', '目前不在聊天室開放時段');
    }

    if (clientId && s.chat.isMuted(eventId, clientId)) {
      return apiError(c, 403, 'chat_muted', '你已被主辦人禁言');
    }

    const prevSentAt = lastSentAt.get(rateKey);
    if (prevSentAt !== undefined && now - prevSentAt < CHAT_MIN_INTERVAL_MS) {
      return apiError(c, 429, 'chat_too_fast', '發言太快，請稍後再試');
    }

    if (sender.kind === 'spectator') {
      const recent = (spectatorBursts.get(eventId) ?? []).filter((t) => now - t < CHAT_SPECTATOR_WINDOW_MS);
      if (recent.length >= CHAT_SPECTATOR_BURST) {
        spectatorBursts.set(eventId, recent);
        return apiError(c, 429, 'chat_too_fast', '聊天室太熱絡，請稍後再試');
      }
      recent.push(now);
      spectatorBursts.set(eventId, recent);
    }

    lastSentAt.set(rateKey, now);
    const message = s.chat.append({ eventId, kind: sender.kind, riderId, clientId, nickname, text, quickId });
    s.room.publish(eventId, { type: 'chat', message });
    return c.json(message, 201);
  });

  // 必須註冊在 eventChatMessage 之前，避免 'mute' 被當成 :messageId
  const mutePath = API.eventChatMute(':eventId');
  app.post(mutePath, requireHost, async (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const body = await readJson(c, ChatMuteRequest);
    if (!body.ok) return body.response;
    s.chat.mute(eventId, body.data.clientId);
    return c.body(null, 204);
  });

  app.delete(mutePath, requireHost, async (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const body = await readJson(c, ChatMuteRequest);
    if (!body.ok) return body.response;
    s.chat.unmute(eventId, body.data.clientId);
    return c.body(null, 204);
  });

  app.delete(API.eventChatMessage(':eventId', ':messageId'), requireHost, (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const messageId = pathParam(c, 'messageId');
    if (!s.chat.deleteMessage(eventId, messageId)) {
      return apiError(c, 404, 'message_not_found', '找不到這則訊息');
    }
    s.room.publish(eventId, { type: 'chat_deleted', messageId });
    return c.body(null, 204);
  });

  return app;
}
