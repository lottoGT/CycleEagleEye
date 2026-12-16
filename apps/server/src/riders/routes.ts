import { Hono } from 'hono';
import {
  API,
  JoinEventRequest,
  LETTER_AVATAR_ID,
  PairDeviceRequest,
  RecoverRiderRequest,
  RiderPrivacyZones,
  UpdateRiderSettingsRequest,
  getAvatar,
  type JoinEventResponse,
  type PairDeviceResponse,
} from '@cgel/shared';
import type { Context } from 'hono';
import { linkExpiredError } from '../auth/eventAccess.js';
import { FailureLimiter } from '../auth/failureLimiter.js';
import { requireHost } from '../auth/hostSession.js';
import { safeEqual } from '../auth/safeEqual.js';
import { apiError, pathParam, bearerToken, readJson } from '../errors.js';
import type { Services } from '../services.js';
import { hashRecoveryPassword, normalizeRiderName, verifyRecoveryPassword } from './password.js';
import { KeyedFailureLimiter } from './recoverLimiter.js';
import { EventFullError, RiderNameTakenError } from './store.js';

const RECOVER_MAX_FAILURES = 5;
const RECOVER_WINDOW_MS = 15 * 60_000;
const INVALID_CREDENTIALS_MESSAGE = '名字或取回密碼不正確';
const NAME_TAKEN_JOIN_MESSAGE = '這個名字已經有人用了；如果是你本人，請用「我已經加入過」取回';
const eventFullMessage = (maxRiders: number) => `活動人數已滿（上限 ${maxRiders} 人）`;

/** Bearer riderToken 對應的車手，且必須屬於路徑上的活動 */
export function riderFromBearer(c: Context, s: Services, eventId: string) {
  const token = bearerToken(c);
  const rider = token ? s.riders.findByToken(token) : null;
  return rider && rider.eventId === eventId ? rider : null;
}

export function riderRoutes(s: Services) {
  const app = new Hono();
  // 6 位數配對碼只有一百萬種，限制猜測速度
  const pairLimiter = new FailureLimiter(20, 60_000);
  // 同一活動同一名字 15 分鐘內錯 5 次即回 429，直到視窗過去
  const recoverLimiter = new KeyedFailureLimiter(RECOVER_MAX_FAILURES, RECOVER_WINDOW_MS, s.clock);

  app.post(API.joinEvent(':eventId'), async (c) => {
    const event = s.events.get(pathParam(c, 'eventId'));
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const body = await readJson(c, JoinEventRequest);
    if (!body.ok) return body.response;
    const links = s.events.links(event.id);
    if (!links || !safeEqual(body.data.inviteToken, links.riderInviteToken)) {
      return apiError(c, 403, 'invalid_invite', '邀請連結無效或已重新產生');
    }
    if (s.events.isTrashed(event.id) || s.events.isExternalLinkExpired(event.id)) return linkExpiredError(c);
    if (event.status === 'ended') return apiError(c, 409, 'ride_ended', '活動已結束');
    const name = body.data.name.trim();
    if (!name) return apiError(c, 400, 'bad_request', '名字不能是空白');
    const avatarId = body.data.avatarId ?? LETTER_AVATAR_ID;
    if (avatarId !== LETTER_AVATAR_ID && !getAvatar(avatarId)) {
      return apiError(c, 400, 'unknown_avatar', '沒有這個頭像');
    }
    if (s.riders.countForEvent(event.id) >= event.maxRiders) {
      return apiError(c, 409, 'event_full', eventFullMessage(event.maxRiders));
    }
    if (s.riders.isNameTaken(event.id, name)) {
      return apiError(c, 409, 'name_taken', NAME_TAKEN_JOIN_MESSAGE);
    }
    const recoveryPasswordHash =
      body.data.recoveryPassword !== undefined ? await hashRecoveryPassword(body.data.recoveryPassword) : null;
    try {
      const created = s.riders.create({
        eventId: event.id,
        name,
        avatarId,
        heightCm: body.data.heightCm,
        weightKg: body.data.weightKg,
        ftpW: body.data.ftpW,
        shareHeartRate: body.data.shareHeartRate,
        sharePower: body.data.sharePower,
        shareMetrics: body.data.shareMetrics,
        recoveryPasswordHash,
      });
      s.room.notifyChanged(event.id);
      return c.json(created satisfies JoinEventResponse, 201);
    } catch (err) {
      if (err instanceof EventFullError) {
        return apiError(c, 409, 'event_full', eventFullMessage(err.maxRiders));
      }
      if (err instanceof RiderNameTakenError) {
        return apiError(c, 409, 'name_taken', NAME_TAKEN_JOIN_MESSAGE);
      }
      throw err;
    }
  });

  // 主辦人：已加入的車手含配對碼（POST 同路徑是車手加入，不需要主辦人）
  app.get(API.joinEvent(':eventId'), requireHost, (c) => {
    const event = s.events.get(pathParam(c, 'eventId'));
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    return c.json(s.riders.listForHost(event.id));
  });

  app.post(API.pairDevice, async (c) => {
    if (pairLimiter.blocked()) return apiError(c, 429, 'too_many_attempts', '嘗試太多次，請一分鐘後再試');
    const body = await readJson(c, PairDeviceRequest);
    if (!body.ok) return body.response;
    const rider = s.riders.findByPairingCode(body.data.pairingCode);
    const event = rider ? s.events.get(rider.eventId) : null;
    if (!rider || !event) {
      pairLimiter.fail();
      return apiError(c, 404, 'pairing_not_found', '找不到這個配對碼');
    }
    if (s.events.isTrashed(event.id) || s.events.isExternalLinkExpired(event.id)) return linkExpiredError(c);
    const riderToken = s.riders.issueToken(rider.id);
    return c.json({ riderToken, eventId: event.id, rider, event } satisfies PairDeviceResponse);
  });

  // 必須註冊在 eventRider（:riderId）之前，避免 'recover' 被當成 :riderId
  app.post(API.riderRecover(':eventId'), async (c) => {
    const event = s.events.get(pathParam(c, 'eventId'));
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const body = await readJson(c, RecoverRiderRequest);
    if (!body.ok) return body.response;
    const links = s.events.links(event.id);
    if (!links || !safeEqual(body.data.inviteToken, links.riderInviteToken)) {
      return apiError(c, 403, 'invalid_invite', '邀請連結無效或已重新產生');
    }
    if (s.events.isTrashed(event.id) || s.events.isExternalLinkExpired(event.id)) return linkExpiredError(c);

    const limitKey = `${event.id}\0${normalizeRiderName(body.data.name)}`;
    if (recoverLimiter.blocked(limitKey)) {
      return apiError(c, 429, 'too_many_attempts', '嘗試太多次，請 15 分鐘後再試');
    }

    const candidates = s.riders.findForRecovery(event.id, body.data.name);
    const withPassword = candidates.filter((cand) => cand.recoveryPasswordHash !== null);
    let matched = null;
    if (withPassword.length === 0) {
      // 找不到車手或該車手未設密碼：仍執行等時雜湊運算並回傳相同 401
      await verifyRecoveryPassword(body.data.recoveryPassword, null);
    } else {
      for (const cand of withPassword) {
        if (await verifyRecoveryPassword(body.data.recoveryPassword, cand.recoveryPasswordHash)) {
          matched = cand;
          break;
        }
      }
    }

    if (!matched) {
      recoverLimiter.fail(limitKey);
      return apiError(c, 401, 'invalid_credentials', INVALID_CREDENTIALS_MESSAGE);
    }

    recoverLimiter.reset(limitKey);
    const riderToken = s.riders.issueToken(matched.rider.id);
    return c.json({
      rider: matched.rider,
      riderToken,
      pairingCode: matched.pairingCode,
    } satisfies JoinEventResponse);
  });

  app.patch(API.riderMe(':eventId'), async (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isTrashed(rider.eventId) || s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    const body = await readJson(c, UpdateRiderSettingsRequest);
    if (!body.ok) return body.response;
    const { recoveryPassword, ...rest } = body.data;
    if (rest.name !== undefined && s.riders.isNameTaken(rider.eventId, rest.name, rider.id)) {
      return apiError(c, 409, 'name_taken', '這個名字已經有人用了');
    }
    const recoveryPasswordHash =
      recoveryPassword !== undefined ? await hashRecoveryPassword(recoveryPassword) : undefined;
    try {
      const updated = s.riders.updateSettings(rider.id, {
        ...rest,
        ...(recoveryPasswordHash !== undefined ? { recoveryPasswordHash } : {}),
      });
      s.room.notifyChanged(rider.eventId);
      return c.json(updated);
    } catch (err) {
      if (err instanceof RiderNameTakenError) {
        return apiError(c, 409, 'name_taken', '這個名字已經有人用了');
      }
      throw err;
    }
  });

  // 必須註冊在 eventRider 之前，避免 'me' 被當成 :riderId
  app.post(API.riderFinish(':eventId'), (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isTrashed(rider.eventId) || s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    const result = s.riders.finish(rider.id);
    if (!result) return apiError(c, 404, 'rider_not_found', '找不到這位車手');
    s.room.clearTrackingPaused(rider.eventId, rider.id);
    if (result.changed) {
      s.scene.invalidate(rider.eventId);
      s.room.notifyChanged(rider.eventId);
    }
    return c.json(result.rider);
  });

  app.delete(API.riderFinish(':eventId'), (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isTrashed(rider.eventId) || s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    const event = s.events.get(rider.eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    if (event.status !== 'live') {
      return apiError(c, 409, 'event_not_live', '只有活動進行中才能繼續騎');
    }
    const result = s.riders.unfinish(rider.id);
    if (!result) return apiError(c, 404, 'rider_not_found', '找不到這位車手');
    if (result.changed) {
      s.scene.invalidate(rider.eventId);
      s.room.notifyChanged(rider.eventId);
    }
    return c.json(result.rider);
  });

  // 隱私區與起終點隱藏開關只有車手本人（Bearer）能讀寫；絕不出現在其他任何回應
  app.get(API.riderPrivacyZones(':eventId'), (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isTrashed(rider.eventId) || s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    return c.json(s.privacy.getSettings(rider.id) satisfies RiderPrivacyZones);
  });

  app.put(API.riderPrivacyZones(':eventId'), async (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isTrashed(rider.eventId) || s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    const body = await readJson(c, RiderPrivacyZones);
    if (!body.ok) return body.response;
    const saved = s.privacy.setSettings(rider.id, body.data);
    s.room.privacyZonesUpdated(rider.eventId, rider.id);
    s.scene.invalidate(rider.eventId);
    return c.json(saved satisfies RiderPrivacyZones);
  });

  app.delete(API.riderMe(':eventId'), (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isTrashed(rider.eventId) || s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    s.events.clearLeaderIf(rider.eventId, [rider.id]);
    s.riders.delete(rider.id);
    s.room.forgetRiders(rider.eventId, [rider.id]);
    return c.body(null, 204);
  });

  app.delete(API.eventRider(':eventId', ':riderId'), requireHost, (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const rider = s.riders.get(pathParam(c, 'riderId'));
    if (!rider || rider.eventId !== eventId) return apiError(c, 404, 'rider_not_found', '找不到這位車手');
    s.events.clearLeaderIf(eventId, [rider.id]);
    s.riders.delete(rider.id);
    s.room.forgetRiders(eventId, [rider.id]);
    return c.body(null, 204);
  });

  return app;
}
