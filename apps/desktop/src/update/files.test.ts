import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appPathFromExecPath, backupDatabases, checkReplaceable, downloadDmg } from './files.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-upd-'));
});
afterEach(() => {
  fs.chmodSync(dir, 0o755);
  fs.rmSync(dir, { recursive: true, force: true });
});

const body = Buffer.alloc(5000, 7);
const sha = createHash('sha256').update(body).digest('hex');
const okFetch = async () => new Response(body);
const base = () => ({
  url: 'http://x/y.dmg',
  dest: path.join(dir, 'y.dmg'),
  size: body.length,
  sha256: sha,
  fetch: okFetch,
  signal: new AbortController().signal,
  freeBytes: () => 10 * 1024 ** 3,
  onProgress: () => {},
});
const leftovers = () => fs.readdirSync(dir);

describe('downloadDmg', () => {
  it('大小與 SHA-256 正確就留下檔案並回報進度', async () => {
    let last = 0;
    await downloadDmg({ ...base(), onProgress: (n) => (last = n) });
    expect(fs.readFileSync(path.join(dir, 'y.dmg'))).toEqual(body);
    expect(last).toBe(body.length);
  });
  it('SHA 不符：拒絕並清掉半成品', async () => {
    await expect(downloadDmg({ ...base(), sha256: 'b'.repeat(64) })).rejects.toThrow(/校驗/);
    expect(leftovers()).toEqual([]);
  });
  it('比宣告的大就中途停止；比宣告的小也拒絕', async () => {
    await expect(downloadDmg({ ...base(), size: 100 })).rejects.toThrow(/大小/);
    await expect(downloadDmg({ ...base(), size: body.length + 1 })).rejects.toThrow(/大小/);
    expect(leftovers()).toEqual([]);
  });
  it('空間不足：連下載都不開始', async () => {
    let fetched = false;
    await expect(
      downloadDmg({ ...base(), freeBytes: () => 1000, fetch: async () => ((fetched = true), new Response(body)) }),
    ).rejects.toThrow(/空間不足/);
    expect(fetched).toBe(false);
  });
  it('取消：丟出並清掉半成品', async () => {
    const ac = new AbortController();
    const fetch = async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(body.subarray(0, 10));
          },
        }),
      );
    const p = downloadDmg({ ...base(), fetch, signal: ac.signal, onProgress: () => ac.abort() });
    await expect(p).rejects.toThrow();
    expect(leftovers()).toEqual([]);
  });
  it('HTTP 404：拒絕', async () => {
    await expect(downloadDmg({ ...base(), fetch: async () => new Response('', { status: 404 }) })).rejects.toThrow(/404/);
  });
});

describe('可否就地替換', () => {
  const app = () => {
    const p = path.join(dir, 'CycleEagleEye.app');
    fs.mkdirSync(path.join(p, 'Contents/MacOS'), { recursive: true });
    return p;
  };
  it('從執行檔路徑找出 .app', () => {
    expect(appPathFromExecPath('/Applications/CycleEagleEye.app/Contents/MacOS/CycleEagleEye')).toBe('/Applications/CycleEagleEye.app');
    expect(appPathFromExecPath('/usr/local/bin/node')).toBeNull();
  });
  it('一般資料夾可以', () => expect(checkReplaceable(app()).ok).toBe(true));
  it('App Translocation 不行', () => {
    expect(checkReplaceable('/private/var/folders/x/AppTranslocation/abc/d/CycleEagleEye.app').ok).toBe(false);
  });
  it('資料夾不可寫不行', () => {
    const p = app();
    fs.chmodSync(dir, 0o555);
    expect(checkReplaceable(p).ok).toBe(false);
  });
});

describe('backupDatabases', () => {
  it('只備份資料夾根層的 sqlite 與 -wal、-shm，且只保留最近 2 份', async () => {
    const data = path.join(dir, 'data');
    const root = path.join(dir, 'update-backups');
    fs.mkdirSync(path.join(data, 'osm'), { recursive: true });
    for (const f of ['cgel.sqlite', 'cgel.sqlite-wal', 'cgel.sqlite-shm', 'note.txt', 'osm/taiwan.sqlite'])
      fs.writeFileSync(path.join(data, f), f);
    fs.mkdirSync(path.join(root, 'keep-me'), { recursive: true });
    const made: string[] = [];
    for (let i = 1; i <= 3; i++) made.push(backupDatabases(data, root, 1000 + i));
    expect(fs.readdirSync(made[2]!).sort()).toEqual(['cgel.sqlite', 'cgel.sqlite-shm', 'cgel.sqlite-wal']);
    expect(fs.readdirSync(root).sort()).toEqual(['db-1002', 'db-1003', 'keep-me']);
  });
});
