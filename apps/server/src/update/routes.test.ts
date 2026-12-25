import { describe, expect, it } from 'vitest';
import { API, type DesktopUpdateStatus, type UpdateServerMessage, type UpdateStatusResponse } from '@cgel/shared';
import { json, loginCookie, setup, hostWithEvent } from '../testing.js';
import { blocksUpdate, type UpdateChannel } from './bridge.js';

const status: DesktopUpdateStatus = {
  currentVersion: '0.1.0',
  autoCheck: true,
  phase: 'idle',
  available: { version: '0.1.1', notes: '<b>x</b>', publishedAt: '2026-12-25T00:00:00.000Z', size: 5 },
  lastCheckedAt: 1,
  progress: null,
  error: null,
  manualInstall: null,
};

function fakeChannel() {
  const sent: UpdateServerMessage[] = [];
  let listener: (m: unknown) => void = () => {};
  const channel: UpdateChannel = { send: (m) => sent.push(m), onMessage: (cb) => (listener = cb) };
  return { channel, sent, receive: (m: unknown) => listener(m), commands: () => sent.filter((m) => m.type === 'cgel-update:command') };
}

function ctxWithDesktop() {
  const fake = fakeChannel();
  const ctx = setup({ update: { channel: fake.channel } });
  fake.receive({ type: 'cgel-update:status', status });
  return { ...ctx, fake };
}

const get = async (ctx: ReturnType<typeof ctxWithDesktop>, cookie: string) =>
  (await (await ctx.app.request(API.update, { headers: { cookie } })).json()) as UpdateStatusResponse;

describe('更新 API', () => {
  it('沒有桌面程式時 supported=false，指令回 409', async () => {
    const ctx = setup({ update: { channel: null } });
    const cookie = await loginCookie(ctx.app);
    const res = await ctx.app.request(API.update, { headers: { cookie } });
    expect(await res.json()).toEqual({ supported: false, status: null, installBlocked: null });
    expect((await ctx.app.request(API.updateCheck, json({}, { cookie }))).status).toBe(409);
  });

  it('要主辦人登入', async () => {
    const ctx = ctxWithDesktop();
    expect((await ctx.app.request(API.update)).status).toBe(401);
    for (const p of [API.updateCheck, API.updateInstall, API.updateCancel]) {
      expect((await ctx.app.request(p, json({ version: '0.1.1' }))).status).toBe(401);
    }
    expect((await ctx.app.request(API.updateSettings, json({ autoCheck: false }, {}, 'PUT'))).status).toBe(401);
    expect(ctx.fake.commands()).toEqual([]);
  });

  it('經對外網址（Funnel／代理）進來的主辦人一律 403', async () => {
    const ctx = ctxWithDesktop();
    const cookie = await loginCookie(ctx.app);
    const proxied = { cookie, 'x-forwarded-for': '203.0.113.5' };
    expect((await ctx.app.request(API.update, { headers: proxied })).status).toBe(403);
    expect((await ctx.app.request(API.updateInstall, json({ version: '0.1.1' }, proxied))).status).toBe(403);
    expect((await ctx.app.request('http://x.ts.net/api/update', { headers: { cookie, host: 'x.ts.net' } })).status).toBe(403);
    expect(ctx.fake.commands()).toEqual([]);
  });

  it('不是 JSON 的 POST（跨站表單送得出來的那種）不收', async () => {
    const ctx = ctxWithDesktop();
    const cookie = await loginCookie(ctx.app);
    for (const p of [API.updateCheck, API.updateInstall, API.updateCancel]) {
      const res = await ctx.app.request(p, {
        method: 'POST',
        headers: { cookie, 'content-type': 'text/plain' },
        body: '{"version":"0.1.1"}',
      });
      expect(res.status).toBe(415);
    }
    expect(ctx.fake.commands()).toEqual([]);
  });

  it('回傳桌面程式的狀態；指令轉給桌面程式', async () => {
    const ctx = ctxWithDesktop();
    const cookie = await loginCookie(ctx.app);
    expect(await get(ctx, cookie)).toEqual({ supported: true, status, installBlocked: null });
    expect((await ctx.app.request(API.updateCheck, json({}, { cookie }))).status).toBe(202);
    expect((await ctx.app.request(API.updateInstall, json({ version: '0.1.1' }, { cookie }))).status).toBe(202);
    expect((await ctx.app.request(API.updateCancel, json({}, { cookie }))).status).toBe(202);
    expect((await ctx.app.request(API.updateSettings, json({ autoCheck: false }, { cookie }, 'PUT'))).status).toBe(202);
    expect(ctx.fake.commands().map((m) => m.type === 'cgel-update:command' && m.command)).toEqual([
      { kind: 'check' },
      { kind: 'install', version: '0.1.1' },
      { kind: 'cancel' },
      { kind: 'autoCheck', enabled: false },
    ]);
  });

  it('要裝的版本不是目前提供的版本：409', async () => {
    const ctx = ctxWithDesktop();
    const cookie = await loginCookie(ctx.app);
    expect((await ctx.app.request(API.updateInstall, json({ version: '9.0.0' }, { cookie }))).status).toBe(409);
    expect(ctx.fake.commands()).toEqual([]);
  });

  it('進行中的活動：狀態帶 installBlocked，直接打安裝 API 也被拒；桌面程式詢問也回同樣答案', async () => {
    const ctx = ctxWithDesktop();
    const { cookie, event } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt + 60_000);
    expect((await get(ctx, cookie)).installBlocked).toBe('live_event');
    const res = await ctx.app.request(API.updateInstall, json({ version: '0.1.1' }, { cookie }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('update_blocked');
    expect(ctx.fake.commands()).toEqual([]);
    ctx.fake.receive({ type: 'cgel-update:blockers-query', id: 7 });
    expect(ctx.fake.sent.at(-1)).toEqual({ type: 'cgel-update:blockers', id: 7, blocker: 'live_event' });
    ctx.clock.set(event.endsAt + 1);
    expect((await get(ctx, cookie)).installBlocked).toBeNull();
  });

  it('正在產生紀念影片：同樣擋下', async () => {
    const ctx = ctxWithDesktop();
    const cookie = await loginCookie(ctx.app);
    ctx.services.video.isRendering = () => true;
    expect((await get(ctx, cookie)).installBlocked).toBe('video_rendering');
    expect((await ctx.app.request(API.updateInstall, json({ version: '0.1.1' }, { cookie }))).status).toBe(409);
  });

  it('格式不對的 IPC 訊息忽略', async () => {
    const ctx = ctxWithDesktop();
    const cookie = await loginCookie(ctx.app);
    ctx.fake.receive({ type: 'cgel-update:status', status: { nope: true } });
    ctx.fake.receive('garbage');
    expect((await get(ctx, cookie)).status).toEqual(status);
  });
});

describe('什麼時候不能安裝更新', () => {
  const min = 60_000;
  const e = { status: 'scheduled', startsAt: 100 * min, endsAt: 200 * min };
  it('開跑前 30 分鐘起到結束前都擋', () => {
    expect(blocksUpdate(e, 69 * min)).toBe(false);
    expect(blocksUpdate(e, 70 * min)).toBe(true);
    expect(blocksUpdate(e, 199 * min)).toBe(true);
    expect(blocksUpdate(e, 200 * min)).toBe(false);
  });
  it('進行中一律擋；提早結束的不擋', () => {
    expect(blocksUpdate({ ...e, status: 'live' }, 0)).toBe(true);
    expect(blocksUpdate({ ...e, status: 'ended' }, 150 * min)).toBe(false);
  });
});
