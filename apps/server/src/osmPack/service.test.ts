/**
 * 離線地圖資料包服務測試：本機假下載 server＋暫存目錄，不碰真實網路與真實資料。
 * 重點：SHA256 不符／zip slip／格式不相容／下載中斷都不動舊資料庫；取消回到原狀態；安裝後 osmLocal 改讀新檔。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OSM_PACK_DATA_DATE, OSM_PACK_DB_FILE, OSM_PACK_MANIFEST_FILE, type OsmPackManifest } from '@cgel/shared';
import { buildMapQuery } from '../recap/map/service.js';
import { importLines, OsmLocalQuery, OsmReader, OsmWriter, reloadOsmLocal } from '../mapdata/osmLocal/index.js';
import { buildZip, sha256, startFakeDownloadServer, type FakeDownloadServer } from '../packCore/testFixtures.js';
import { OsmPackService, type OsmPackServiceOptions } from './service.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, '../mapdata/osmLocal/fixtures/mini.geojsonseq');
const chunk = [
  { lat: 24.0005, lng: 121.0 },
  { lat: 24.0005, lng: 121.0006 },
  { lat: 24.0005, lng: 121.001 },
];

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-osmpack-'));
  tmpDirs.push(d);
  return d;
}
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

/** 用 mini fixture 建一個小資料庫（內容相同，只有資料時間不同） */
async function buildDb(dbPath: string, dataTimestamp: string): Promise<void> {
  const lines = fs.readFileSync(FIXTURE, 'utf8').split('\n');
  const w = new OsmWriter(dbPath);
  await importLines(lines, (f) => w.add(f));
  w.finish({ dataTimestamp, sourceFile: 'mini', sourceUrl: null, importedAt: null });
}

interface PackOpts {
  dataDate?: string;
  /** manifest 的 db sha256 是錯的 */
  badSha?: boolean;
  /** manifest 的 dbSchemaVersion 是不相容的版號 */
  badSchema?: boolean;
}

/** 組一個資料包 zip：manifest.json＋taiwan.sqlite（資料庫內容是 mini fixture） */
async function packZip(dbDataTimestamp: string, opts: PackOpts = {}): Promise<Buffer> {
  const dataDate = opts.dataDate ?? OSM_PACK_DATA_DATE;
  const root = tmp();
  const dbPath = path.join(root, 'build', OSM_PACK_DB_FILE);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  await buildDb(dbPath, dbDataTimestamp);
  const dbBuf = fs.readFileSync(dbPath);
  const manifest: OsmPackManifest = {
    schemaVersion: 1,
    dbSchemaVersion: opts.badSchema ? 999 : 1,
    dataDate,
    dbFile: OSM_PACK_DB_FILE,
    db: { sha256: opts.badSha ? 'f'.repeat(64) : sha256(dbBuf), size: dbBuf.length },
    builtAt: '2026-12-07T00:00:00.000Z',
    license: { summary: '測試用', url: 'https://example.test/license' },
  };
  return buildZip([
    { name: OSM_PACK_MANIFEST_FILE, data: JSON.stringify(manifest) },
    { name: OSM_PACK_DB_FILE, data: dbBuf },
  ]);
}

function makeService(dbPath: string | null, extra: Partial<OsmPackServiceOptions> = {}) {
  return new OsmPackService({
    dbPath,
    githubRepo: null,
    urlOverride: server.url,
    ...extra,
  });
}

async function install(svc: OsmPackService): Promise<void> {
  const r = svc.start();
  expect(r.ok).toBe(true);
  await svc.whenIdle();
}

const OLD_TS = '2026-01-01T00:00:00Z';
const NEW_TS = `${OSM_PACK_DATA_DATE}T23:00:00Z`;

describe('OsmPackService 狀態', () => {
  it('沒設定 dbPath 是 local 模式，不提供下載', () => {
    const svc = makeService(null);
    const s = svc.getStatus();
    expect(s.mode).toBe('local');
    expect(s.downloadAvailable).toBe(false);
    expect(s.status.state).toBe('not_installed');
    expect(svc.start()).toMatchObject({ ok: false, code: 'local_mode' });
    expect(svc.remove()).toMatchObject({ ok: false, code: 'local_mode' });
  });

  it('用記錄的倉庫與釘住的資料日期組 GitHub 網址', () => {
    const svc = makeService(path.join(tmp(), 'osm', 'taiwan.sqlite'), { urlOverride: null, githubRepo: 'owner/repo' });
    expect(svc.resolveDownloadUrl()).toBe(
      `https://github.com/owner/repo/releases/download/osm-taiwan-${OSM_PACK_DATA_DATE}/CycleEagleEye-osm-taiwan-${OSM_PACK_DATA_DATE}.zip`,
    );
    expect(svc.getStatus().downloadAvailable).toBe(true);
  });

  it('倉庫名稱怪的就拒絕，開始下載回報 no_source', () => {
    const svc = makeService(path.join(tmp(), 'taiwan.sqlite'), { urlOverride: null, githubRepo: 'evil.com/../x y' });
    expect(svc.resolveDownloadUrl()).toBeNull();
    expect(svc.start()).toMatchObject({ ok: false, code: 'no_source' });
  });

  it('已安裝資料超過天数就標 dataStale', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, '2020-01-01T00:00:00Z');
    const svc = makeService(dbPath);
    const s = svc.getStatus();
    expect(s.status.state).toBe('installed');
    expect(s.installedDataDate).toBe('2020-01-01');
    expect(s.dataStale).toBe(true);
  });
});

describe('OsmPackService 安裝', () => {
  it('全新安裝：狀態 installed、資料日期正確、沒留下暫存檔', async () => {
    const dbPath = path.join(tmp(), 'osm', 'taiwan.sqlite');
    const installed: string[] = [];
    const svc = makeService(dbPath, { onInstalled: (p) => installed.push(p) });
    server.serve(await packZip(NEW_TS));
    await install(svc);
    const s = svc.getStatus();
    expect(s.status).toMatchObject({ state: 'installed', dataDate: OSM_PACK_DATA_DATE });
    expect(s.installedDataDate).toBe(OSM_PACK_DATA_DATE);
    expect(s.dataStale).toBe(false);
    expect(installed).toEqual([dbPath]);
    expect(fs.existsSync(`${dbPath}.tmp`)).toBe(false);
    expect(fs.existsSync(`${dbPath}.zip.part`)).toBe(false);
    expect(fs.existsSync(`${dbPath}.old`)).toBe(false);
  });

  it('安裝後 osmLocal 立刻改讀新資料庫（不用重啟）', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    const query = new OsmLocalQuery(new OsmReader(dbPath));
    expect(query.meta.dataTimestamp).toBe(OLD_TS);
    const svc = makeService(dbPath, {
      onInstalled: (p) => {
        if (!reloadOsmLocal(query, p)) throw new Error('改讀失敗');
      },
    });
    server.serve(await packZip(NEW_TS));
    await install(svc);
    expect(query.meta.dataTimestamp).toBe(NEW_TS);
    const r = query.query(buildMapQuery(chunk, 300));
    expect(r.osm3s.timestamp_osm_base).toBe(NEW_TS);
    expect(r.elements.length).toBeGreaterThan(0);
  });

  it('校驗碼檔不符：報錯、舊資料庫完好、暫存檔清掉', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    const before = fs.statSync(dbPath).size;
    const svc = makeService(dbPath);
    server.serve(await packZip(NEW_TS), { sha: 'a'.repeat(64) });
    await install(svc);
    const s = svc.getStatus();
    expect(s.status.state).toBe('error');
    expect(fs.statSync(dbPath).size).toBe(before);
    expect(fs.existsSync(`${dbPath}.zip.part`)).toBe(false);
    expect(fs.existsSync(`${dbPath}.tmp`)).toBe(false);
  });

  it('manifest 的 db sha256 不符：報錯、舊資料庫完好', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    const svc = makeService(dbPath);
    server.serve(await packZip(NEW_TS, { badSha: true }));
    await install(svc);
    const s = svc.getStatus();
    expect(s.status).toMatchObject({ state: 'error' });
    expect(fs.existsSync(dbPath)).toBe(true);
  });

  it('zip slip：拒绝解壓、舊資料庫完好', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    const svc = makeService(dbPath);
    server.serve(buildZip([{ name: '../../evil.txt', data: 'x' }]));
    await install(svc);
    expect(svc.getStatus().status.state).toBe('error');
    expect(fs.existsSync(dbPath)).toBe(true);
    expect(fs.existsSync(`${dbPath}.tmp`)).toBe(false);
  });

  it('資料庫格式版本不相容：報錯、舊資料庫完好', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    const svc = makeService(dbPath);
    server.serve(await packZip(NEW_TS, { badSchema: true }));
    await install(svc);
    const s = svc.getStatus();
    expect(s.status.state).toBe('error');
    expect(fs.existsSync(dbPath)).toBe(true);
  });

  it('資料日期與這個 App 預期不同：報錯、不安裝', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    const svc = makeService(dbPath);
    server.serve(await packZip('2026-06-01T00:00:00Z', { dataDate: '2026-06-01' }));
    await install(svc);
    expect(svc.getStatus().status.state).toBe('error');
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  it('下載中斷：報錯、舊資料庫完好、暫存檔清掉', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    const svc = makeService(dbPath);
    const zip = await packZip(NEW_TS);
    server.serve(zip, { truncateAt: Math.floor(zip.length / 2) });
    await install(svc);
    expect(svc.getStatus().status.state).toBe('error');
    expect(fs.existsSync(dbPath)).toBe(true);
    expect(fs.existsSync(`${dbPath}.zip.part`)).toBe(false);
  });

  it('取消：回到原本的狀態，不算錯誤', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    const svc = makeService(dbPath);
    server.serve(await packZip(NEW_TS), { slowMs: 1500 });
    expect(svc.start().ok).toBe(true);
    expect(svc.cancel()).toBe(true);
    await svc.whenIdle();
    expect(svc.getStatus().status.state).toBe('not_installed');
    expect(fs.existsSync(`${dbPath}.tmp`)).toBe(false);
    expect(fs.existsSync(`${dbPath}.zip.part`)).toBe(false);
  });

  it('onInstalled（改讀）失敗：舊資料庫換回來', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    const svc = makeService(dbPath, {
      onInstalled: () => {
        throw new Error('換檔失敗');
      },
    });
    server.serve(await packZip(NEW_TS));
    await install(svc);
    const s = svc.getStatus();
    expect(s.status.state).toBe('error');
    expect(s.installedDataDate).toBe('2026-01-01');
    const reader = new OsmReader(dbPath);
    expect(reader.meta.dataTimestamp).toBe(OLD_TS);
    reader.close();
  });

  it('移除：資料庫消失、回到 not_installed', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    const svc = makeService(dbPath);
    server.serve(await packZip(NEW_TS));
    await install(svc);
    expect(svc.remove().ok).toBe(true);
    expect(fs.existsSync(dbPath)).toBe(false);
    expect(svc.getStatus().status.state).toBe('not_installed');
  });

  it('當機留下 .old：啟動時把舊資料庫換回來', async () => {
    const dbPath = path.join(tmp(), 'taiwan.sqlite');
    await buildDb(dbPath, OLD_TS);
    fs.renameSync(dbPath, `${dbPath}.old`);
    const svc = makeService(dbPath);
    expect(svc.getStatus().status.state).toBe('installed');
    expect(fs.existsSync(dbPath)).toBe(true);
    expect(fs.existsSync(`${dbPath}.old`)).toBe(false);
  });
});
