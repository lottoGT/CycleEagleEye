/**
 * 離線地圖資料包 API 測試：照 videoPack/routes.test.ts 的方式，app.request() 直接打。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { API, OSM_PACK_DATA_DATE, type OsmPackStatusResponse } from '@cgel/shared';
import { json, loginCookie, setup } from '../testing.js';
import { buildZip, startFakeDownloadServer, type FakeDownloadServer } from '../packCore/testFixtures.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, '../mapdata/osmLocal/fixtures/mini.geojsonseq');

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

/** 最小的資料包 zip：manifest（正確格式、正確資料日期）＋小資料庫 */
async function miniPackZip(): Promise<Buffer> {
  const { sha256 } = await import('../packCore/testFixtures.js');
  const { OSM_PACK_DB_FILE, OSM_PACK_MANIFEST_FILE } = await import('@cgel/shared');
  const { OsmWriter } = await import('../mapdata/osmLocal/store.js');
  const { importLines } = await import('../mapdata/osmLocal/import.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-osmpr-'));
  tmpDirs.push(root);
  const dbPath = path.join(root, OSM_PACK_DB_FILE);
  const lines = fs.readFileSync(FIXTURE, 'utf8').split('\n');
  const w = new OsmWriter(dbPath);
  await importLines(lines, (f) => w.add(f));
  w.finish({ dataTimestamp: `${OSM_PACK_DATA_DATE}T00:00:00Z`, sourceFile: 'mini', sourceUrl: null, importedAt: null });
  const dbBuf = fs.readFileSync(dbPath);
  const manifest = {
    schemaVersion: 1,
    dbSchemaVersion: 1,
    dataDate: OSM_PACK_DATA_DATE,
    dbFile: OSM_PACK_DB_FILE,
    db: { sha256: sha256(dbBuf), size: dbBuf.length },
    builtAt: '2026-12-07T00:00:00.000Z',
    license: { summary: '測試用', url: 'https://example.test/license' },
  };
  return buildZip([
    { name: OSM_PACK_MANIFEST_FILE, data: JSON.stringify(manifest) },
    { name: OSM_PACK_DB_FILE, data: dbBuf },
  ]);
}

function makeCtx() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-osmpr-'));
  tmpDirs.push(root);
  return setup({
    osmPack: { dbPath: path.join(root, 'osm', 'taiwan.sqlite'), urlOverride: server.url },
  });
}

describe('osm pack routes', () => {
  it('requires host authentication', async () => {
    const ctx = makeCtx();
    expect((await ctx.app.request(API.osmPack)).status).toBe(401);
    expect((await ctx.app.request(API.osmPack, json({ acceptLicense: true }))).status).toBe(401);
    expect((await ctx.app.request(API.osmPack, { method: 'DELETE' })).status).toBe(401);
    expect((await ctx.app.request(API.osmPackCancel, { method: 'POST' })).status).toBe(401);
  });

  it('is local only: requests that came through a proxy (Funnel) get 403', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    const res = await ctx.app.request(API.osmPack, { headers: { cookie, 'x-forwarded-for': '203.0.113.5' } });
    expect(res.status).toBe(403);
    const post = await ctx.app.request(API.osmPack, json({ acceptLicense: true }, { cookie, 'x-forwarded-for': '203.0.113.5' }));
    expect(post.status).toBe(403);
    expect(server.requests).toEqual([]);
  });

  it('requires acceptLicense: true and ignores any URL the client tries to send', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    expect((await ctx.app.request(API.osmPack, json({}, { cookie }))).status).toBe(400);
    expect((await ctx.app.request(API.osmPack, json({ acceptLicense: false }, { cookie }))).status).toBe(400);
    server.serve(await miniPackZip());
    const res = await ctx.app.request(API.osmPack, json({ acceptLicense: true, url: 'http://evil.test/x.zip' }, { cookie }));
    expect(res.status).toBe(202);
    await ctx.services.osmPack.whenIdle();
    expect(server.requests.every((r) => r.startsWith('/pack.zip'))).toBe(true);
  });

  it('full flow: GET not_installed → POST → GET installed → DELETE', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    const get = async () => (await (await ctx.app.request(API.osmPack, { headers: { cookie } })).json()) as OsmPackStatusResponse;
    expect((await get()).status.state).toBe('not_installed');
    server.serve(await miniPackZip());
    const post = await ctx.app.request(API.osmPack, json({ acceptLicense: true }, { cookie }));
    expect(post.status).toBe(202);
    await ctx.services.osmPack.whenIdle();
    const after = await get();
    expect(after.status).toMatchObject({ state: 'installed', dataDate: OSM_PACK_DATA_DATE });
    expect(after.mode).toBe('pack');
    const del = await ctx.app.request(API.osmPack, { method: 'DELETE', headers: { cookie } });
    expect(del.status).toBe(200);
    expect((await get()).status.state).toBe('not_installed');
  });

  it('second POST while downloading returns 409; cancel returns to the previous state', async () => {
    const ctx = makeCtx();
    const cookie = await loginCookie(ctx.app);
    server.serve(await miniPackZip(), { slowMs: 1500 });
    expect((await ctx.app.request(API.osmPack, json({ acceptLicense: true }, { cookie }))).status).toBe(202);
    expect((await ctx.app.request(API.osmPack, json({ acceptLicense: true }, { cookie }))).status).toBe(409);
    expect((await ctx.app.request(API.osmPack, { method: 'DELETE', headers: { cookie } })).status).toBe(409);
    const cancel = await ctx.app.request(API.osmPackCancel, { method: 'POST', headers: { cookie } });
    expect(cancel.status).toBe(200);
    await ctx.services.osmPack.whenIdle();
    const st = (await (await ctx.app.request(API.osmPack, { headers: { cookie } })).json()) as OsmPackStatusResponse;
    expect(st.status.state).toBe('not_installed');
  });
});
