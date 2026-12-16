import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API, RoomSnapshot } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { hostWithEvent, PASSCODE, setup } from '../../apps/server/src/testing.js';
import { parseHostCookie, parseInvite, resolveHostCookie, RiderClient } from './client.js';

describe('車手公開 API', () => {
  it('從邀請連結只取原站與路徑憑證', () => {
    expect(parseInvite('https://race.invalid/join/A_1-2/?ref=x')).toEqual({ origin: 'https://race.invalid', token: 'A_1-2' });
    for (const url of ['abcd', 'https://race.invalid/watch/x', 'file:///join/x', 'https://u:p@race.invalid/join/x']) {
      expect(() => parseInvite(url)).toThrow();
    }
  });

  it('加入、取得身分，以手機備援格式上傳', async () => {
    const ctx = setup();
    const { links } = await hostWithEvent(ctx, { startsAt: ctx.clock.now() });
    const client = new RiderClient({ origin: 'http://race.invalid', token: links.riderInviteToken },
      (url, init) => Promise.resolve(ctx.app.request(String(url), init)));
    const event = await client.event();
    const joined = await client.join(event.id, '測試車手', false);
    expect(joined.rider.shareMetrics).toBe(false);
    const ack = await client.upload(event.id, joined.riderToken, [{ ts: ctx.clock.now(), lat: 24, lng: 121, source: 'phone' }]);
    expect(ack).toMatchObject({ accepted: 1, status: 'live' });
  });

  it('無路線活動（routeId: null）可正常上傳遙測、讀取快照與設定領騎者', async () => {
    const ctx = setup();
    const { links, cookie } = await hostWithEvent(ctx, { routeId: null, startsAt: ctx.clock.now() });
    const client = new RiderClient({ origin: 'http://race.invalid', token: links.riderInviteToken },
      (url, init) => Promise.resolve(ctx.app.request(String(url), init)));
    const event = await client.event();
    expect(event.routeId).toBeNull();

    const joined = await client.join(event.id, '領騎車手', true);
    const loggedInCookie = await resolveHostCookie(client, {}, { ADMIN_PASSCODE: PASSCODE });
    expect(loggedInCookie).toMatch(/^cgel_host=/);
    await client.setLeader(event.id, joined.rider.id, loggedInCookie!);

    const evRes = await ctx.app.request(API.event(event.id), { headers: { cookie } });
    expect((await evRes.json()).leaderRiderId).toBe(joined.rider.id);

    const ack = await client.upload(event.id, joined.riderToken, [
      { ts: ctx.clock.now(), lat: 25.03, lng: 121.56, speedMps: 0, source: 'phone' },
    ]);
    expect(ack).toMatchObject({ accepted: 1, status: 'live' });

    const snap = RoomSnapshot.parse(await client.request(API.snapshot(event.id), 'GET', undefined, joined.riderToken));
    expect(snap.rankingMode).toBe('free');
    expect(snap.states[0]).toMatchObject({ riderId: joined.rider.id, speedKph: 0, online: true });
  });

  it('支援解析 curl cookie 檔與環境變數 HOST_COOKIE', async () => {
    expect(parseHostCookie('#HttpOnly_127.0.0.1\tFALSE\t/\tFALSE\t0\tcgel_host\tabc123\n')).toBe('cgel_host=abc123');
    expect(parseHostCookie('cgel_host=xyz789; Path=/; HttpOnly')).toBe('cgel_host=xyz789');

    const dir = mkdtempSync(join(tmpdir(), 'fake-rider-cookie-'));
    try {
      const cookiePath = join(dir, 'cookies.txt');
      writeFileSync(cookiePath, '# Netscape HTTP Cookie File\n#HttpOnly_127.0.0.1\tFALSE\t/\tFALSE\t0\tcgel_host\ttoken_from_file\n');
      const dummyClient = new RiderClient({ origin: 'http://race.invalid', token: 't' });
      expect(await resolveHostCookie(dummyClient, { hostCookieFile: cookiePath }, {})).toBe('cgel_host=token_from_file');
      expect(await resolveHostCookie(dummyClient, {}, { HOST_COOKIE: 'cgel_host=from_env' })).toBe('cgel_host=from_env');
      expect(await resolveHostCookie(dummyClient, {}, {})).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
