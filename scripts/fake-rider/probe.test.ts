import { afterEach, describe, expect, it } from 'vitest';
import { API, type EventLinks, type RideEvent } from '@cgel/shared';
import { openDb } from '../../apps/server/src/db.js';
import { staticRoutes } from '../../apps/server/src/room/routeProvider.js';
import { startServer, type RunningServer } from '../../apps/server/src/server.js';
import { eastboundRoute, eventBody, makeClock, PASSCODE } from '../../apps/server/src/testing.js';
import { RiderClient } from './client.js';
import { probeAfterEnd } from './probe.js';

let running: RunningServer | null = null;
afterEach(async () => {
  await running?.close();
  running = null;
});

async function startFixture() {
  const clock = makeClock();
  running = await startServer({
    port: 0,
    hostname: '127.0.0.1',
    serviceOptions: {
      db: openDb(':memory:'),
      clock: clock.now,
      routes: staticRoutes([eastboundRoute()]),
      adminPasscode: PASSCODE,
      minBroadcastIntervalMs: 50,
    },
  });
  const base = running.url;
  const login = await fetch(base + API.login, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: PASSCODE }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const event = (await (await fetch(base + API.events, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(eventBody({ startsAt: clock.now(), endsAt: clock.now() + 60_000 })),
  })).json()) as RideEvent;
  const links = (await (await fetch(base + API.eventLinks(event.id), {
    headers: { cookie },
  })).json()) as EventLinks;
  const client = new RiderClient({ origin: base, token: links.riderInviteToken });
  const joined = await client.join(event.id, '測試車手', true);
  return { clock, event, client, joined };
}

describe('probeAfterEnd', () => {
  it('活動結束後 HTTP 409 ride_ended 且 WebSocket 收到 error(ride_ended) 與 ride_ended 時通過', async () => {
    const { clock, event, client, joined } = await startFixture();
    clock.advance(61_000);
    const logs: string[] = [];

    const result = await probeAfterEnd({
      client,
      eventId: event.id,
      bearer: joined.riderToken,
      endsAt: event.endsAt,
      report: () => ({ ts: clock.now(), lat: 24, lng: 121, source: 'phone' }),
      log: m => logs.push(m),
      now: clock.now,
      graceMs: 0,
    });

    expect(result.httpOk).toBe(true);
    expect(result.wsOk).toBe(true);
    expect(logs.some(l => l.includes('結束後驗證通過'))).toBe(true);
  });

  it('活動尚未結束而遙測未被拒時印出「驗證失敗」並拋出錯誤', async () => {
    const { clock, event, client, joined } = await startFixture();
    const logs: string[] = [];

    await expect(probeAfterEnd({
      client,
      eventId: event.id,
      bearer: joined.riderToken,
      // 刻意傳過去時間讓 probe 立刻發送（模擬 server 沒拒收的情境）
      endsAt: clock.now() - 1000,
      report: () => ({ ts: clock.now(), lat: 24, lng: 121, source: 'phone' }),
      log: m => logs.push(m),
      now: clock.now,
      graceMs: 0,
      wsTimeoutMs: 400,
    })).rejects.toThrow(/驗證失敗/);

    expect(logs.some(l => l.includes('驗證失敗'))).toBe(true);
  });

  it('等待期間收到中斷訊號時略過探測', async () => {
    const { clock, event, client, joined } = await startFixture();
    const abort = new AbortController();
    abort.abort();
    const result = await probeAfterEnd({
      client,
      eventId: event.id,
      bearer: joined.riderToken,
      endsAt: event.endsAt,
      report: () => ({ ts: clock.now(), lat: 24, lng: 121, source: 'phone' }),
      signal: abort.signal,
      log: () => {},
      now: clock.now,
    });
    expect(result.skipped).toBe(true);
  });
});
