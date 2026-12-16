/**
 * osmLocal 重新載入：離線地圖資料包安裝後，reloadOsmLocal／swapReader 不重啟就換到新資料庫。
 * 只測「開啟／重新載入」；查詢行為本身由 osmLocal.test.ts 覆蓋。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMapQuery } from '../../recap/map/service.js';
import { importLines, OsmLocalQuery, OsmReader, OsmWriter, reloadOsmLocal } from './index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OLD_TS = '2026-01-01T00:00:00Z';
const NEW_TS = '2026-11-29T23:00:00Z';
const chunk = [
  { lat: 24.0005, lng: 121.0 },
  { lat: 24.0005, lng: 121.0006 },
  { lat: 24.0005, lng: 121.001 },
];

let tmp: string;
let oldPath: string;
let newPath: string;

async function build(dbPath: string, dataTimestamp: string) {
  const lines = fs.readFileSync(path.join(here, 'fixtures/mini.geojsonseq'), 'utf8').split('\n');
  const w = new OsmWriter(dbPath);
  await importLines(lines, (f) => w.add(f));
  w.finish({ dataTimestamp, sourceFile: 'mini', sourceUrl: null, importedAt: null });
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-reload-'));
  oldPath = path.join(tmp, 'old.sqlite');
  newPath = path.join(tmp, 'new.sqlite');
  await build(oldPath, OLD_TS);
  await build(newPath, NEW_TS);
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('reloadOsmLocal', () => {
  it('換到新資料庫：meta 與查詢結果都來自新檔', () => {
    const query = new OsmLocalQuery(new OsmReader(oldPath));
    expect(query.meta.dataTimestamp).toBe(OLD_TS);
    expect(reloadOsmLocal(query, newPath)).toBe(true);
    expect(query.meta.dataTimestamp).toBe(NEW_TS);
    const r = query.query(buildMapQuery(chunk, 300));
    expect(r.osm3s.timestamp_osm_base).toBe(NEW_TS);
    expect(r.elements.length).toBeGreaterThan(0);
  });

  it('新檔不存在或開不起來就回 false，保留原本的資料庫', () => {
    const query = new OsmLocalQuery(new OsmReader(oldPath));
    expect(reloadOsmLocal(query, path.join(tmp, 'missing.sqlite'))).toBe(false);
    expect(query.meta.dataTimestamp).toBe(OLD_TS);
    const junk = path.join(tmp, 'junk.sqlite');
    fs.writeFileSync(junk, 'not a database at all');
    expect(reloadOsmLocal(query, junk)).toBe(false);
    expect(query.meta.dataTimestamp).toBe(OLD_TS);
    // 原本的查詢仍然正常
    expect(query.query(buildMapQuery(chunk, 300)).osm3s.timestamp_osm_base).toBe(OLD_TS);
  });

  it('換到同一個 reader 是 no-op', () => {
    const reader = new OsmReader(oldPath);
    const query = new OsmLocalQuery(reader);
    query.swapReader(reader);
    expect(query.meta.dataTimestamp).toBe(OLD_TS);
    reader.close();
  });
});
