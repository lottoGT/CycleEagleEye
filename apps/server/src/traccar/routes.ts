import { Hono, type Context } from 'hono';
import { API, type TrackerInfoResponse } from '@cgel/shared';
import { linkExpiredError } from '../auth/eventAccess.js';
import { apiError, pathParam } from '../errors.js';
import { riderFromBearer } from '../riders/routes.js';
import type { Services } from '../services.js';
import { SUPPORT_TRACKER_PREFIX } from '../support/store.js';
import { trackerSettings } from './settings.js';
import { mergeParams, parseTraccarParams } from './parse.js';

/** 同一個 id 每秒最多收這麼多筆，多的丟掉 */
const MAX_PER_SECOND = 2;

export function traccarRoutes(s: Services) {
  const app = new Hono();
  const recent = new Map<string, number[]>();
  /** 最後一次收到車手 Traccar 位置的時間（epoch ms，存在記憶體，重啟歸零） */
  const lastPingByRider = new Map<string, number>();

  const rateLimited = (id: string): boolean => {
    const now = s.clock();
    const times = (recent.get(id) ?? []).filter((t) => now - t < 1000);
    if (times.length >= MAX_PER_SECOND) {
      recent.set(id, times);
      return true;
    }
    times.push(now);
    recent.set(id, times);
    if (recent.size > 5000) for (const [k, v] of recent) if (!v.some((t) => now - t < 1000)) recent.delete(k);
    return false;
  };

  app.get(API.riderTracker(':eventId'), (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    const trackerId = s.riders.ensureTrackerId(rider.id);
    if (!trackerId) return apiError(c, 404, 'rider_not_found', '找不到車手');
    const lastPingAt = lastPingByRider.get(rider.id) ?? null;
    return c.json({ ...trackerSettings(c, trackerId), lastPingAt } satisfies TrackerInfoResponse);
  });

  const receive = async (c: Context) => {
    let body: unknown = undefined;
    if (c.req.method !== 'GET') {
      const type = c.req.header('content-type') ?? '';
      try {
        if (type.includes('application/json')) {
          const text = await c.req.text();
          body = text.trim() === '' ? undefined : JSON.parse(text);
        } else {
          const text = await c.req.text();
          body = Object.fromEntries(new URLSearchParams(text));
        }
      } catch {
        return apiError(c, 400, 'bad_request', '無法解析請求內容');
      }
    }
    const parsed = parseTraccarParams(mergeParams(c.req.query(), body), s.clock());
    if (!parsed.ok) return apiError(c, 400, 'bad_request', parsed.message);

    if (parsed.id.startsWith(SUPPORT_TRACKER_PREFIX)) {
      const vehicle = s.room.support.findByTrackerId(parsed.id);
      if (!vehicle) return apiError(c, 404, 'unknown_device', '找不到這個裝置識別碼');
      // 和車手端一樣，已辨識的裝置用 200 告知丟棄原因，避免 App 持續重送。
      const event = s.events.get(vehicle.eventId);
      if (!event || event.status === 'ended') return c.json({ ok: false, accepted: 0, reason: 'ride_ended' });
      if (!parsed.report) return c.json({ ok: true, accepted: 0, reason: 'no_position' });
      if (rateLimited(parsed.id)) return c.json({ ok: true, accepted: 0, reason: 'rate_limited' });
      const result = s.room.support.report(vehicle, parsed.report, s.clock());
      if (result !== 'ok') return c.json({ ok: true, accepted: 0, reason: result });
      s.room.notifyChanged(vehicle.eventId);
      return c.json({ ok: true, accepted: 1 });
    }

    const rider = s.riders.findByTrackerId(parsed.id);
    if (!rider) return apiError(c, 404, 'unknown_device', '找不到這個裝置識別碼');

    if (parsed.alarm) console.info(`[traccar] alarm=${parsed.alarm} rider=${rider.id} event=${rider.eventId}`);
    if (rateLimited(parsed.id)) return c.json({ ok: true, accepted: 0, reason: 'rate_limited' });

    if (!parsed.report) {
      if (rider.finishedAt != null) {
        return c.json({
          ok: false,
          accepted: 0,
          reason: 'rider_finished',
          message: '你已完成約騎，請到 Traccar Client 關掉「持續追蹤」',
        });
      }
      // 心跳或純警報：沒有位置，只讓伺服器知道這位車手還在線上
      s.room.heartbeat(rider);
      return c.json({ ok: true, accepted: 0, reason: 'no_position' });
    }
    const result = s.room.ingest(rider, [parsed.report]);
    if (result.ok || result.code !== 'event_not_found') {
      lastPingByRider.set(rider.id, s.clock());
    }
    if (!result.ok) {
      // 回 200：非 2xx 時 App 會對這筆無限重送並擋住後面所有位置
      const message =
        result.code === 'ride_ended'
          ? '活動已結束，請到 Traccar Client 關掉「持續追蹤」'
          : result.code === 'rider_finished'
            ? '你已完成約騎，請到 Traccar Client 關掉「持續追蹤」'
            : result.code === 'ride_not_live'
              ? '活動還沒開始（開始前 30 分鐘才接受定位）'
              : '找不到活動';
      return c.json({ ok: false, accepted: 0, reason: result.code, message });
    }
    return c.json({ ok: true, accepted: result.accepted });
  };

  app.get(API.traccar, receive);
  app.post(API.traccar, receive);
  return app;
}
