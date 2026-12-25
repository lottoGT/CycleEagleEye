import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { API, type VideoPackStatusResponse } from '@cgel/shared';
import { json, loginCookie, setup } from '../testing.js';
import { buildZip, fixturePackFiles, startFakeDownloadServer, type FakeDownloadServer } from './testFixtures.js';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
let server: FakeDownloadServer;
beforeEach(async () => {
  server = await startFakeDownloadServer();
});
afterEach(async () => {
  await server.close();
});

function makeCtx() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-vpr-'));
  tmpDirs.push(root);
  return setup({
    videoPack: { packDir: path.join(root, 'video-pack'), appVersion: '0.1.0', urlOverride: server.url, platformSupported: true },
  });
}

describe('video pack routes', () => {
  it('requires host authentication', async () => {
    const ctx = makeCtx();
    expect((await ctx.app.request(API.videoPack)).status).toBe(401);
    expect((await ctx.app.request(API.videoPack, json({ acceptLicense: true }))).status).toBe(401);
    expect((await ctx.app.request(API.videoPack, { method: 'DELETE' })).status).toBe(401);
    expect((await ctx.app.request(API.videoPackCancel, { method: 'POST' })).status).toBe(401);
  });

  it('is local only: requests that came through a proxy (Funnel) get 403', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    const res = await ctx.app.request(API.videoPack, { headers: { cookie, 'x-forwarded-for': '203.0.113.5' } });
    expect(res.status).toBe(403);
    const res2 = await ctx.app.request('http://example.test/api/video-pack', { headers: { cookie, host: 'example.test' } });
    expect(res2.status).toBe(403);
    const post = await ctx.app.request(API.videoPack, json({ acceptLicense: true }, { cookie, 'x-forwarded-for': '203.0.113.5' }));
    expect(post.status).toBe(403);
    expect(server.requests).toEqual([]);
  });

  it('requires acceptLicense: true and ignores any URL the client tries to send', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    expect((await ctx.app.request(API.videoPack, json({}, { cookie }))).status).toBe(400);
    expect((await ctx.app.request(API.videoPack, json({ acceptLicense: false }, { cookie }))).status).toBe(400);
    server.serve(buildZip(fixturePackFiles()));
    const res = await ctx.app.request(API.videoPack, json({ acceptLicense: true, url: 'http://evil.test/x.zip' }, { cookie }));
    expect(res.status).toBe(202);
    await ctx.services.videoPack.whenIdle();
    expect(server.requests.every((r) => r.startsWith('/pack.zip'))).toBe(true);
  });

  it('full flow: GET not_installed → POST → GET installed → public config flips on → DELETE', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    const get = async () => (await (await ctx.app.request(API.videoPack, { headers: { cookie } })).json()) as VideoPackStatusResponse;
    expect((await get()).status.state).toBe('not_installed');
    server.serve(buildZip(fixturePackFiles()));
    const post = await ctx.app.request(API.videoPack, json({ acceptLicense: true }, { cookie }));
    expect(post.status).toBe(202);
    await ctx.services.videoPack.whenIdle();
    const after = await get();
    expect(after.status).toMatchObject({ state: 'installed', packVersion: '2.0.0' });
    expect(after.mode).toBe('pack');
    const del = await ctx.app.request(API.videoPack, { method: 'DELETE', headers: { cookie } });
    expect(del.status).toBe(200);
    expect((await get()).status.state).toBe('not_installed');
  });

  it('second POST while downloading returns 409; cancel returns to the previous state', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    server.serve(buildZip(fixturePackFiles()), { slowMs: 1500 });
    expect((await ctx.app.request(API.videoPack, json({ acceptLicense: true }, { cookie }))).status).toBe(202);
    expect((await ctx.app.request(API.videoPack, json({ acceptLicense: true }, { cookie }))).status).toBe(409);
    expect((await ctx.app.request(API.videoPack, { method: 'DELETE', headers: { cookie } })).status).toBe(409);
    const cancel = await ctx.app.request(API.videoPackCancel, { method: 'POST', headers: { cookie } });
    expect(cancel.status).toBe(200);
    await ctx.services.videoPack.whenIdle();
    const st = (await (await ctx.app.request(API.videoPack, { headers: { cookie } })).json()) as VideoPackStatusResponse;
    expect(st.status.state).toBe('not_installed');
  });
});
