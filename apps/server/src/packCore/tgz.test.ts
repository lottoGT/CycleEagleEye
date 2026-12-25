import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTgz, type TarEntry } from './testFixtures.js';
import { extractTgz } from './tgz.js';

let root = '';
beforeEach(() => (root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-tgz-'))));
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

async function extract(entries: TarEntry[] | Buffer, maxBytes = 1024 * 1024) {
  const file = path.join(root, 'a.tgz');
  fs.writeFileSync(file, Buffer.isBuffer(entries) ? entries : buildTgz(entries));
  return extractTgz(file, path.join(root, 'out'), { prefix: 'package/', maxBytes });
}

describe('extractTgz', () => {
  it('解出 prefix 底下的檔案', async () => {
    const files = await extract([{ name: 'package/a', data: 'hello' }, { name: 'package/d/', type: '5' }, { name: 'package/d/b', data: 'x'.repeat(1000) }]);
    expect(files).toEqual(['a', 'd/b']);
    expect(fs.readFileSync(path.join(root, 'out/a'), 'utf8')).toBe('hello');
    expect(fs.statSync(path.join(root, 'out/d/b')).size).toBe(1000);
  });

  it.each([
    ['路徑穿越', [{ name: 'package/../evil', data: 'x' }]],
    ['絕對路徑', [{ name: '/etc/evil', data: 'x' }]],
    ['prefix 以外的項目', [{ name: 'other/a', data: 'x' }]],
    ['符號連結', [{ name: 'package/l', type: '2', linkName: '/etc/passwd' }]],
    ['硬連結', [{ name: 'package/l', type: '1', linkName: 'package/a' }]],
    ['pax 擴充標頭', [{ name: 'package/x', type: 'x', data: '20 path=../evil\n' }]],
    ['重複的檔案', [{ name: 'package/a', data: '1' }, { name: 'package/a', data: '2' }]],
  ] as [string, TarEntry[]][])('拒絕%s，什麼都不留在目的地以外', async (_label, entries) => {
    await expect(extract(entries)).rejects.toThrow();
    expect(fs.existsSync(path.join(root, 'evil'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'out/l'))).toBe(false);
  });

  it('解開後超過上限就拒絕', async () => {
    await expect(extract([{ name: 'package/a', data: Buffer.alloc(5000) }], 2000)).rejects.toThrow(/太大|大小/);
  });

  it('截斷的壓縮檔與截斷的 tar 都拒絕', async () => {
    const full = buildTgz([{ name: 'package/a', data: 'y'.repeat(4000) }]);
    await expect(extract(full.subarray(0, full.length - 8))).rejects.toThrow();
    const zlib = await import('node:zlib');
    await expect(extract(zlib.gzipSync(zlib.gunzipSync(full).subarray(0, 1024)))).rejects.toThrow(/不完整/);
  });
});
