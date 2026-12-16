import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
  API,
  CHAT_MIN_INTERVAL_MS,
  DASH_CHAT_LIMIT,
  DASH_CHAT_TEXT_MAX,
  RiderDashResponse,
  type TelemetryReport,
  type WeatherSample,
} from '@cgel/shared';
import { createApp } from '../app.js';
import { openDb } from '../db.js';
import { fakeFetch, fixture, jsonResponse, puliWuling } from '../mapdata/testing.js';
import { createServices } from '../services.js';
import { staticRoutes } from './routeProvider.js';
import { eastboundRoute, hostWithEvent, joinRider, json, makeClock, offset, PASSCODE, setup } from '../testing.js';
import { selectWind } from './dash.js';

function report(dxM: number, ts: number, extra: Partial<TelemetryReport> = {}): TelemetryReport {
  return { ts, ...offset(dxM, 0), speedMps: 8, source: 'garmin', ...extra };
}

async function createLiveScenario(overrides = {}) {
  const ctx = setup();
  const host = await hostWithEvent(ctx, overrides);
  ctx.clock.set(host.event.startsAt + 60_000);
  const a = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'LeaderA', ftpW: 260 });
  const b = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'RiderB', ftpW: 210 });
  const c = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'RiderC', ftpW: 190 });
  const send = (token: string, reports: TelemetryReport[]) =>
    ctx.app.request(API.telemetry(host.event.id), json({ reports }, { authorization: `Bearer ${token}` }));
  const dash = (token: string, query = '') =>
    ctx.app.request(API.riderDash(host.event.id) + query, { headers: { authorization: `Bearer ${token}` } });
  return { ...ctx, ...host, a: a.data, b: b.data, c: c.data, send, dash };
}

describe('GET API.riderDash - auth, status, rank & gap', () => {
  it('returns 401 for missing/bad/spectator/host/cross-event credentials and 404 for missing event', async () => {
    const r = await createLiveScenario();
    const other = await hostWithEvent(r);
    const otherRider = await joinRider(r.app, other.event.id, other.links.riderInviteToken, { name: 'Other' });

    // Missing or invalid token
    expect((await r.app.request(API.riderDash(r.event.id))).status).toBe(401);
    expect((await r.dash('invalid-token')).status).toBe(401);
    // Spectator ?t= and host cookie are not accepted
    expect((await r.app.request(`${API.riderDash(r.event.id)}?t=${r.links.spectatorToken}`)).status).toBe(401);
    expect((await r.app.request(API.riderDash(r.event.id), { headers: { cookie: r.cookie } })).status).toBe(401);
    // Token from another event
    expect((await r.dash(otherRider.data.riderToken)).status).toBe(401);
    // Non-existent event
    expect(
      (await r.app.request(API.riderDash('missing-event'), { headers: { authorization: `Bearer ${r.a.riderToken}` } })).status,
    ).toBe(404);
  });

  it('computes rank, rankedCount, and gap for leader, chasers, solo rider, and unranked rider', async () => {
    const r = await createLiveScenario();
    const now = r.clock.now();

    // Unranked before any telemetry
    const unrankedRes = await r.dash(r.a.riderToken);
    expect(unrankedRes.status).toBe(200);
    const unrankedBody = RiderDashResponse.parse(await unrankedRes.json());
    expect(unrankedBody).toMatchObject({
      serverTime: now,
      status: 'live',
      startsAt: r.event.startsAt,
      endsAt: r.event.endsAt,
      finished: false,
      ftpW: 260,
      rankingMode: 'route',
      rank: null,
      rankedCount: 0,
      gap: null,
    });

    // Solo rider with telemetry: rank 1, rankedCount 1, gap null
    await r.send(r.a.riderToken, [report(1000, now)]);
    const soloBody = RiderDashResponse.parse(await (await r.dash(r.a.riderToken)).json());
    expect(soloBody.rank).toBe(1);
    expect(soloBody.rankedCount).toBe(1);
    expect(soloBody.gap).toBeNull();

    // Add second and third riders
    await r.send(r.b.riderToken, [report(750, now)]);
    await r.send(r.c.riderToken, [report(400, now)]);

    const leaderBody = RiderDashResponse.parse(await (await r.dash(r.a.riderToken)).json());
    expect(leaderBody.rank).toBe(1);
    expect(leaderBody.rankedCount).toBe(3);
    expect(leaderBody.gap).not.toBeNull();
    expect(leaderBody.gap!.to).toBe('second');
    expect(leaderBody.gap!.name).toBe('RiderB');
    expect(leaderBody.gap!.meters).toBeCloseTo(250, -1);

    const secondBody = RiderDashResponse.parse(await (await r.dash(r.b.riderToken)).json());
    expect(secondBody.rank).toBe(2);
    expect(secondBody.rankedCount).toBe(3);
    expect(secondBody.gap).not.toBeNull();
    expect(secondBody.gap!.to).toBe('leader');
    expect(secondBody.gap!.name).toBe('LeaderA');
    expect(secondBody.gap!.meters).toBeCloseTo(250, -1);

    const thirdBody = RiderDashResponse.parse(await (await r.dash(r.c.riderToken)).json());
    expect(thirdBody.rank).toBe(3);
    expect(thirdBody.gap!.to).toBe('leader');
    expect(thirdBody.gap!.name).toBe('LeaderA');
    expect(thirdBody.gap!.meters).toBeCloseTo(600, -1);
  });

  it('returns 200 with finished: true for finished rider and reflects updated startsAt', async () => {
    const r = await createLiveScenario();
    const now = r.clock.now();
    await r.send(r.a.riderToken, [report(1000, now)]);
    expect((await r.app.request(API.riderFinish(r.event.id), { method: 'POST', headers: { authorization: `Bearer ${r.a.riderToken}` } })).status).toBe(200);

    const finishedBody = RiderDashResponse.parse(await (await r.dash(r.a.riderToken)).json());
    expect(finishedBody.finished).toBe(true);
    expect(finishedBody.rank).toBe(1);

    // Host updates startsAt & endsAt
    const newStartsAt = now + 30 * 60_000;
    const newEndsAt = now + 4 * 60 * 60_000;
    const patchRes = await r.app.request(
      API.event(r.event.id),
      json({ startsAt: newStartsAt, endsAt: newEndsAt }, { cookie: r.cookie }, 'PATCH'),
    );
    expect(patchRes.status).toBe(200);

    const updatedBody = RiderDashResponse.parse(await (await r.dash(r.a.riderToken)).json());
    expect(updatedBody.startsAt).toBe(newStartsAt);
    expect(updatedBody.endsAt).toBe(newEndsAt);
    expect(updatedBody.status).toBe('scheduled');
  });
});

describe('GET API.riderDash - wind', () => {
  const OBS_NOW = Date.parse('2026-11-16T20:00:00+08:00'); // CWA fixture 觀測時間 19:00（差 60 分鐘）

  function weatherHarness(opts: { cwa?: boolean } = {}) {
    const route = puliWuling();
    const fake = fakeFetch({
      'https://api.open-meteo.com/': (req) => {
        const lats = new URL(req.url).searchParams.get('latitude')!.split(',');
        const t0 = Math.floor(OBS_NOW / 3_600_000) * 3600 - 24 * 3600;
        const time = Array.from({ length: 48 }, (_, i) => t0 + i * 3600);
        const list = lats.map((latStr) => {
          // 用緯度區分不同路段的風速與風向，方便驗證「取最近的那筆」
          const highAltitude = Number(latStr) > 24.08;
          return {
            hourly: {
              time,
              temperature_2m: time.map(() => (highAltitude ? 8 : 22)),
              wind_speed_10m: time.map(() => (highAltitude ? 11.5 : 3.2)),
              wind_direction_10m: time.map(() => (highAltitude ? 270 : 90)),
              wind_gusts_10m: time.map(() => (highAltitude ? 16 : null)),
              precipitation: time.map(() => 0),
              precipitation_probability: time.map(() => 10),
            },
          };
        });
        return jsonResponse(JSON.stringify(lats.length === 1 ? list[0] : list));
      },
      'https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0001-001': () => jsonResponse(fixture('cwa-O-A0001-001.json')),
      'https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0003-001': () => jsonResponse(fixture('cwa-O-A0003-001.json')),
      'https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0002-001': () => jsonResponse(fixture('cwa-O-A0002-001.json')),
    });
    const ctx = setup({
      routes: staticRoutes([route]),
      mapData: {
        fetchImpl: fake.fetchImpl,
        cwaApiKey: opts.cwa ? 'cwa-test-key' : '',
        sleep: async () => undefined,
      },
    });
    ctx.clock.set(OBS_NOW);
    return { ...ctx, route, fake };
  }

  it('reads only weather cache without triggering extra external fetches and picks closest sample', async () => {
    const h = weatherHarness();
    const { cookie, event, links } = await hostWithEvent(h, {
      routeId: h.route.id,
      startsAt: OBS_NOW - 60_000,
      endsAt: OBS_NOW + 4 * 3600_000,
    });
    const rider = (await joinRider(h.app, event.id, links.riderInviteToken, { name: 'Climber' })).data;

    // 沒有位置且尚未快取天氣時：wind 为 null，外部 fetch 次數為 0
    const beforePos = RiderDashResponse.parse(
      await (await h.app.request(API.riderDash(event.id), { headers: { authorization: `Bearer ${rider.riderToken}` } })).json(),
    );
    expect(beforePos.wind).toBeNull();
    expect(h.fake.requests.length).toBe(0);

    // 傳送車手位置到路線起點（低海拔段），快取仍是空的 → wind: null，外部 fetch 仍為 0
    const pStart = h.route.points[0]!;
    await h.app.request(
      API.telemetry(event.id),
      json(
        { reports: [{ ts: OBS_NOW, lat: pStart.lat, lng: pStart.lng, speedMps: 6, source: 'garmin' }] },
        { authorization: `Bearer ${rider.riderToken}` },
      ),
    );
    const coldCache = RiderDashResponse.parse(
      await (await h.app.request(API.riderDash(event.id), { headers: { authorization: `Bearer ${rider.riderToken}` } })).json(),
    );
    expect(coldCache.wind).toBeNull();
    expect(h.fake.requests.length).toBe(0);

    // 主辦人呼叫 API.eventWeather 預熱快取
    const wxRes = await h.app.request(API.eventWeather(event.id), { headers: { cookie } });
    expect(wxRes.status).toBe(200);
    const fetchCountAfterWarmup = h.fake.requests.length;
    expect(fetchCountAfterWarmup).toBeGreaterThan(0);

    // 車手在起點拿到低海拔的預報風，且外部 fetch 次數完全不增加
    const warmStart = RiderDashResponse.parse(
      await (await h.app.request(API.riderDash(event.id), { headers: { authorization: `Bearer ${rider.riderToken}` } })).json(),
    );
    expect(warmStart.wind).toMatchObject({
      kind: 'forecast',
      speedMps: 3.2,
      gustMps: null, // 缺的欄位維持 null，不填 0
      fromDeg: 90,
    });
    expect(h.fake.requests.length).toBe(fetchCountAfterWarmup);

    // 車手移動到路線終點（高海拔段），拿到高海拔的風，且不增加外部請求
    const pEnd = h.route.points.at(-1)!;
    await h.app.request(
      API.telemetry(event.id),
      json(
        { reports: [{ ts: OBS_NOW + 5000, lat: pEnd.lat, lng: pEnd.lng, speedMps: 4, source: 'garmin' }] },
        { authorization: `Bearer ${rider.riderToken}` },
      ),
    );
    const warmEnd = RiderDashResponse.parse(
      await (await h.app.request(API.riderDash(event.id), { headers: { authorization: `Bearer ${rider.riderToken}` } })).json(),
    );
    expect(warmEnd.wind).toMatchObject({
      kind: 'forecast',
      speedMps: 11.5,
      gustMps: 16,
      fromDeg: 270,
    });
    expect(h.fake.requests.length).toBe(fetchCountAfterWarmup);
  });

  it('prefers fresh CWA observation over forecast when present and returns null without route', async () => {
    // 無路線活動 → wind 為 null
    const noRouteCtx = setup();
    const noRouteHost = await hostWithEvent(noRouteCtx, { routeId: null });
    noRouteCtx.clock.set(noRouteHost.event.startsAt + 60_000);
    const nrRider = (await joinRider(noRouteCtx.app, noRouteHost.event.id, noRouteHost.links.riderInviteToken, { name: 'Free' })).data;
    await noRouteCtx.app.request(
      API.telemetry(noRouteHost.event.id),
      json({ reports: [report(100, noRouteCtx.clock.now())] }, { authorization: `Bearer ${nrRider.riderToken}` }),
    );
    const noRouteDash = RiderDashResponse.parse(
      await (
        await noRouteCtx.app.request(API.riderDash(noRouteHost.event.id), {
          headers: { authorization: `Bearer ${nrRider.riderToken}` },
        })
      ).json(),
    );
    expect(noRouteDash.wind).toBeNull();

    // 有 CWA 觀測站（昆陽 24.121322, 121.273642，19:00 觀測，距離 OBS_NOW 60 分鐘 <= 90 分鐘）
    const h = weatherHarness({ cwa: true });
    const { cookie, event, links } = await hostWithEvent(h, {
      routeId: h.route.id,
      startsAt: OBS_NOW - 60_000,
      endsAt: OBS_NOW + 4 * 3600_000,
    });
    await h.app.request(API.eventWeather(event.id), { headers: { cookie } });
    const fetchAfterWarmup = h.fake.requests.length;

    const rider = (await joinRider(h.app, event.id, links.riderInviteToken, { name: 'KunyangRider' })).data;
    // 移動到昆陽測站附近
    await h.app.request(
      API.telemetry(event.id),
      json(
        { reports: [{ ts: OBS_NOW, lat: 24.121322, lng: 121.273642, speedMps: 5, source: 'garmin' }] },
        { authorization: `Bearer ${rider.riderToken}` },
      ),
    );
    const obsDash = RiderDashResponse.parse(
      await (await h.app.request(API.riderDash(event.id), { headers: { authorization: `Bearer ${rider.riderToken}` } })).json(),
    );
    expect(obsDash.wind).toMatchObject({
      kind: 'observation',
      speedMps: 7.9,
      gustMps: 13.7,
      fromDeg: 219,
    });
    expect(h.fake.requests.length).toBe(fetchAfterWarmup);

    // 時鐘推進到觀測時間 91 分鐘後（超過 90 分鐘），改用預報且不觸發外部請求
    h.clock.set(Date.parse('2026-11-16T20:31:00+08:00'));
    const fallbackDash = RiderDashResponse.parse(
      await (await h.app.request(API.riderDash(event.id), { headers: { authorization: `Bearer ${rider.riderToken}` } })).json(),
    );
    expect(fallbackDash.wind).toMatchObject({
      kind: 'forecast',
      speedMps: 11.5,
      fromDeg: 270,
    });
    expect(h.fake.requests.length).toBe(fetchAfterWarmup);
  });

  it('handles same-point observation tie-breaking, >90m expiry, and free-mode haversine distance', () => {
    const base = (over: Partial<WeatherSample>): WeatherSample => ({
      routeDistM: 1000,
      lat: 25.03,
      lng: 121.56,
      time: OBS_NOW,
      kind: 'forecast',
      tempC: 20,
      windSpeedMps: 4,
      windFromDeg: 90,
      windGustMps: null,
      precipMm: 0,
      precipProbabilityPct: 0,
      provider: 'open-meteo',
      stationName: null,
      offRouteM: 0,
      ...over,
    });

    const samples: WeatherSample[] = [
      base({ kind: 'forecast', windSpeedMps: 4, time: OBS_NOW }),
      base({ kind: 'observation', windSpeedMps: 6, time: OBS_NOW - 40 * 60_000, provider: 'cwa', stationName: 'Older' }),
      base({ kind: 'observation', windSpeedMps: 7, time: OBS_NOW - 10 * 60_000, provider: 'cwa', stationName: 'Newer' }),
    ];

    // 同一點優先選 time 離現在最近的觀測
    expect(selectWind(samples, { lat: 25.03, lng: 121.56, routeDistM: 1200 }, OBS_NOW)).toMatchObject({
      kind: 'observation',
      speedMps: 7,
    });

    // 沒有 routeDistM（free 模式）用直線距離最近的那筆
    const freeSamples: WeatherSample[] = [
      base({ routeDistM: 0, ...offset(0, 0), windSpeedMps: 2 }),
      base({ routeDistM: 5000, ...offset(3000, 0), windSpeedMps: 9 }),
    ];
    expect(selectWind(freeSamples, { ...offset(2800, 0), routeDistM: null }, OBS_NOW)).toMatchObject({
      kind: 'forecast',
      speedMps: 9,
    });

    // 超過 90 分鐘的觀測改用預報
    const expiredSamples: WeatherSample[] = [
      base({ kind: 'forecast', windSpeedMps: 4 }),
      base({ kind: 'observation', windSpeedMps: 8, time: OBS_NOW - 91 * 60_000, provider: 'cwa' }),
    ];
    expect(selectWind(expiredSamples, { lat: 25.03, lng: 121.56, routeDistM: 1000 }, OBS_NOW)).toMatchObject({
      kind: 'forecast',
      speedMps: 4,
    });
  });
});

describe('GET API.riderDash - chat', () => {
  it('returns latest DASH_CHAT_LIMIT messages oldest-to-newest, supports afterChatId and fallback', async () => {
    const r = await createLiveScenario();
    const sentIds: string[] = [];

    for (let i = 1; i <= 7; i++) {
      r.clock.advance(CHAT_MIN_INTERVAL_MS);
      const res = await r.app.request(API.eventChat(r.event.id), json({ text: `msg-${i}` }, { cookie: r.cookie }));
      expect(res.status).toBe(201);
      sentIds.push(((await res.json()) as { id: string }).id);
    }

    // 未帶 afterChatId：最新 5 則，由舊到新
    const latest = RiderDashResponse.parse(await (await r.dash(r.a.riderToken)).json());
    expect(latest.chat.map((m) => m.text)).toEqual(['msg-3', 'msg-4', 'msg-5', 'msg-6', 'msg-7']);
    expect(latest.chat.length).toBe(DASH_CHAT_LIMIT);

    // afterChatId 指向第 5 則 → 只回第 6、7 則
    const after5 = RiderDashResponse.parse(await (await r.dash(r.a.riderToken, `?afterChatId=${sentIds[4]}`)).json());
    expect(after5.chat.map((m) => m.text)).toEqual(['msg-6', 'msg-7']);

    // afterChatId 指向最新一則 → 空陣列
    const after7 = RiderDashResponse.parse(await (await r.dash(r.a.riderToken, `?afterChatId=${sentIds[6]}`)).json());
    expect(after7.chat).toEqual([]);

    // afterChatId 找不到 → 當作沒帶，回最新 5 則
    const missing = RiderDashResponse.parse(await (await r.dash(r.a.riderToken, '?afterChatId=no-such-id')).json());
    expect(missing.chat.map((m) => m.text)).toEqual(['msg-3', 'msg-4', 'msg-5', 'msg-6', 'msg-7']);
  });

  it('truncates by Unicode code points (with emoji), omits deleted messages, keeps muted user prior messages', async () => {
    const r = await createLiveScenario();

    // 剛好 60 個 Unicode 字元（含 15 個 emoji，UTF-16 長度 = 75 > 60）不應截斷
    const exact60 = 'a'.repeat(45) + '🚴'.repeat(15);
    expect(exact60.length).toBe(75);
    expect(Array.from(exact60).length).toBe(DASH_CHAT_TEXT_MAX);

    // 65 個 Unicode 字元（50 ASCII + 15 emoji，UTF-16 長度 = 80 <= SendChatRequest max 80）應截斷
    const over60 = 'b'.repeat(50) + '🔥'.repeat(15);
    expect(over60.length).toBe(80);
    expect(Array.from(over60).length).toBe(65);

    const mExact = (await (
      await r.app.request(API.eventChat(r.event.id), json({ text: exact60 }, { cookie: r.cookie }))
    ).json()) as { id: string };
    r.clock.advance(CHAT_MIN_INTERVAL_MS);
    const mOver = (await (
      await r.app.request(API.eventChat(r.event.id), json({ text: over60 }, { cookie: r.cookie }))
    ).json()) as { id: string };
    r.clock.advance(CHAT_MIN_INTERVAL_MS);

    // 快速訊息 quickId
    await r.app.request(
      API.eventChat(r.event.id),
      json({ quickId: 'mechanical' }, { authorization: `Bearer ${r.b.riderToken}` }),
    );
    r.clock.advance(CHAT_MIN_INTERVAL_MS);

    // 觀戰者發言後被禁言，先前的訊息仍保留
    const specClient = 'spectator-dash-01';
    const specMsg = (await (
      await r.app.request(
        `${API.eventChat(r.event.id)}?t=${r.links.spectatorToken}`,
        json({ text: '加油', nickname: '親友', clientId: specClient }),
      )
    ).json()) as { id: string };
    await r.app.request(API.eventChatMute(r.event.id), json({ clientId: specClient }, { cookie: r.cookie }));

    // 刪除一則訊息（mExact）
    expect((await r.app.request(API.eventChatMessage(r.event.id, mExact.id), { method: 'DELETE', headers: { cookie: r.cookie } })).status).toBe(204);

    // 先測未刪前：把 exact60 用另外一筆測（或先檢查 mOver 截斷、deleted、muted、quickId）
    const body = RiderDashResponse.parse(await (await r.dash(r.a.riderToken)).json());
    expect(body.chat.some((m) => m.id === mExact.id)).toBe(false);
    expect(body.chat.some((m) => m.id === specMsg.id)).toBe(true);

    const overItem = body.chat.find((m) => m.id === mOver.id)!;
    expect(overItem.text.endsWith('…')).toBe(true);
    expect(Array.from(overItem.text).length).toBe(DASH_CHAT_TEXT_MAX);
    // 截斷處不會切壞 surrogate pair
    expect(overItem.text).toBe(`${'b'.repeat(50)}${'🔥'.repeat(9)}…`);

    const mechItem = body.chat.find((m) => m.quickId === 'mechanical')!;
    expect(mechItem).toMatchObject({ kind: 'rider', nickname: 'RiderB', quickId: 'mechanical' });

    // 再送一則剛好 60 個 Unicode 字元（含 emoji），確認不會被誤截斷
    r.clock.advance(CHAT_MIN_INTERVAL_MS);
    await r.app.request(API.eventChat(r.event.id), json({ text: exact60 }, { cookie: r.cookie }));
    const afterExact = RiderDashResponse.parse(await (await r.dash(r.a.riderToken)).json());
    expect(afterExact.chat.at(-1)!.text).toBe(exact60);
  });
});

describe('GET API.riderDash - privacy, free mode, read-only DB & performance', () => {
  it('never leaks other riders HR, power, or coordinates and supports free mode gap', async () => {
    const r = await createLiveScenario({ routeId: null });
    const now = r.clock.now();

    // Free 模式用 riddenM 算差距：需要至少兩筆位置才有移動距離（速度須在合理騎乘範圍內）
    await r.send(r.a.riderToken, [
      report(0, now - 60_000, { hrBpm: 165, powerW: 280 }),
      report(500, now, { hrBpm: 170, powerW: 300 }),
    ]);
    await r.send(r.b.riderToken, [
      report(0, now - 60_000, { hrBpm: 150, powerW: 220 }),
      report(300, now, { hrBpm: 155, powerW: 230 }),
    ]);

    const res = await r.dash(r.a.riderToken);
    expect(res.status).toBe(200);
    const rawText = await res.text();
    const parsed = RiderDashResponse.parse(JSON.parse(rawText));

    expect(parsed.rankingMode).toBe('free');
    expect(parsed.rank).toBe(1);
    expect(parsed.gap).toMatchObject({ to: 'second', name: 'RiderB' });
    expect(parsed.gap!.meters).toBeCloseTo(200, -1);
    expect(parsed.wind).toBeNull();

    // 回應 JSON 不可包含其他車手的心率、功率、位置欄位
    expect(rawText).not.toContain('hrBpm');
    expect(rawText).not.toContain('powerW');
    expect(rawText).not.toContain('"lat"');
    expect(rawText).not.toContain('"lng"');
    expect(rawText).not.toContain('"states"');
    expect(rawText).not.toContain('"riders"');
  });

  it('does not write to database and responds in < 20ms with 50 riders and 1000 chat messages', async () => {
    const db = openDb(':memory:');
    const clock = makeClock();
    const services = createServices({
      db,
      clock: clock.now,
      routes: staticRoutes([eastboundRoute()]),
      adminPasscode: PASSCODE,
      minBroadcastIntervalMs: 0,
    });
    const app = createApp(services);
    const { event, links } = await hostWithEvent({ clock, services, app });
    clock.set(event.startsAt + 60_000);
    const now = clock.now();

    // 建立 50 位車手並各送一筆遙測
    let targetToken = '';
    for (let i = 0; i < 50; i++) {
      const joined = await joinRider(app, event.id, links.riderInviteToken, { name: `R${i}` });
      if (i === 25) targetToken = joined.data.riderToken;
      services.room.ingest(joined.data.rider, [report(i * 50, now)]);
    }

    // 寫入 1000 則聊天訊息
    let midChatId = '';
    for (let i = 0; i < 1000; i++) {
      clock.advance(10);
      const msg = services.chat.append({
        eventId: event.id,
        kind: 'host',
        riderId: null,
        clientId: null,
        nickname: '主辦人',
        text: `訊息 #${i}`,
        quickId: null,
      });
      if (i === 995) midChatId = msg.id;
    }

    // 開啟 SQLite query_only：若 API.riderDash 嘗試寫資料庫會直接拋錯
    db.exec('PRAGMA query_only = ON;');
    try {
      // 暖機 1 次後量測多次請求的中位數，避免並行測試下單次排程／GC 抖動造成誤報
      const warmup = await app.request(API.riderDash(event.id), {
        headers: { authorization: `Bearer ${targetToken}` },
      });
      expect(warmup.status).toBe(200);

      const samplesMs: number[] = [];
      let parsedBody: RiderDashResponse | null = null;
      for (let i = 0; i < 11; i++) {
        const t0 = performance.now();
        const res = await app.request(`${API.riderDash(event.id)}?afterChatId=${midChatId}`, {
          headers: { authorization: `Bearer ${targetToken}` },
        });
        samplesMs.push(performance.now() - t0);

        expect(res.status).toBe(200);
        if (i === 0) parsedBody = RiderDashResponse.parse(await res.json());
      }
      expect(parsedBody!.rankedCount).toBe(50);
      expect(parsedBody!.chat.length).toBe(4);
      const sorted = [...samplesMs].sort((a, b) => a - b);
      const medianMs = sorted[Math.floor(sorted.length / 2)]!;
      expect(medianMs).toBeLessThan(20);
    } finally {
      db.exec('PRAGMA query_only = OFF;');
      services.dispose();
    }
  });
});
