import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { OSM_PACK_DB_FILE, OSM_PACK_LICENSE_SUMMARY, OSM_PACK_LICENSE_URL } from '@cgel/shared';
import { buildManifest, formatMb, parseArgs, readDbMeta, resolveOutDir } from './packLib.js';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('parseArgs', () => {
  it('預設值是 null；--db 與 --out 可帶值', () => {
    expect(parseArgs([])).toEqual({ db: null, out: null });
    expect(parseArgs(['--db', '/tmp/x.sqlite', '--out', '/tmp/out'])).toEqual({ db: '/tmp/x.sqlite', out: '/tmp/out' });
    expect(parseArgs(['--db=/tmp/x.sqlite', '--out=/tmp/out'])).toEqual({ db: '/tmp/x.sqlite', out: '/tmp/out' });
  });

  it('不認得的參數、缺值就丟錯', () => {
    expect(() => parseArgs(['--whatever'])).toThrow(/不認得的參數/);
    expect(() => parseArgs(['--db'])).toThrow(/資料庫檔案/);
    expect(() => parseArgs(['--out'])).toThrow(/資料夾/);
  });
});

describe('resolveOutDir', () => {
  it('--out 優先；SSD 有接放 SSD，沒接退回暫存目錄', () => {
    expect(resolveOutDir({ out: '/tmp/x', tmpDir: '/tmp' })).toBe('/tmp/x');
    expect(resolveOutDir({ tmpDir: '/tmp', exists: () => false })).toBe('/tmp/cgel-osm-pack-out');
    expect(resolveOutDir({ tmpDir: '/tmp', exists: (p) => p === '/Volumes/AI-SSD' })).toContain('/Volumes/AI-SSD/God-eye-rider/安裝包/osm-pack');
  });
});

describe('readDbMeta', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-osmpacklib-'));
  tmpDirs.push(tmp);
  const dbPath = path.join(tmp, 'fake.sqlite');
  fs.writeFileSync(dbPath, 'x');

  const fakeOpen = (meta: { dataTimestamp: string | null; schemaVersion: number }) => () => ({ meta, close: () => {} });

  it('從資料庫讀資料日期與格式版本', () => {
    const m = readDbMeta(fakeOpen({ dataTimestamp: '2026-11-29T23:00:00Z', schemaVersion: 1 }), dbPath);
    expect(m).toEqual({ dataTimestamp: '2026-11-29T23:00:00Z', dataDate: '2026-11-29', dbSchemaVersion: 1 });
  });

  it('資料庫不存在、沒有資料日期都丟錯', () => {
    expect(() => readDbMeta(fakeOpen({ dataTimestamp: '2026-11-29T23:00:00Z', schemaVersion: 1 }), path.join(tmp, 'missing.sqlite'))).toThrow(/找不到資料庫/);
    expect(() => readDbMeta(fakeOpen({ dataTimestamp: null, schemaVersion: 1 }), dbPath)).toThrow(/沒有資料日期/);
  });

  it('版號不符時（OsmReader 會丟錯）直接往外傳', () => {
    const open = () => {
      throw new Error('本機 OSM 資料庫版本不符（2，需要 1）');
    };
    expect(() => readDbMeta(open, dbPath)).toThrow(/版本不符/);
  });
});

describe('buildManifest', () => {
  it('固定 dbFile 與 ODbL 授權標示', () => {
    const m = buildManifest({ dbSchemaVersion: 1, dataDate: '2026-11-29', dbSha256: 'a'.repeat(64), dbSize: 123, builtAt: '2026-12-07T00:00:00.000Z' });
    expect(m.schemaVersion).toBe(1);
    expect(m.dbFile).toBe(OSM_PACK_DB_FILE);
    expect(m.db).toEqual({ sha256: 'a'.repeat(64), size: 123 });
    expect(m.license).toEqual({ summary: OSM_PACK_LICENSE_SUMMARY, url: OSM_PACK_LICENSE_URL });
  });
});

describe('formatMb', () => {
  it('顯示一位小數', () => {
    expect(formatMb(1024 * 1024)).toBe('1.0 MB');
    expect(formatMb(150 * 1024 * 1024 + 512 * 1024)).toBe('150.5 MB');
  });
});
