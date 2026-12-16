import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { extractZip, safeEntryPath, ZipError } from './zip.js';
import { buildZip } from '../videoPack/testFixtures.js';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-zip-'));
  tmpDirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function zipFile(entries: Parameters<typeof buildZip>[0]): string {
  const f = path.join(tmp(), 'a.zip');
  fs.writeFileSync(f, buildZip(entries));
  return f;
}

describe('safeEntryPath', () => {
  it('accepts normal relative paths', () => {
    expect(safeEntryPath('a/b/c.txt')).toEqual(['a', 'b', 'c.txt']);
    expect(safeEntryPath('dir/')).toEqual(['dir']);
  });
  it.each(['../evil', 'a/../../evil', '/etc/passwd', 'a\\b', 'a//b', './a', 'a/./b', 'C:/x', 'a\0b', ''])(
    'rejects %j',
    (name) => {
      expect(() => safeEntryPath(name)).toThrow(ZipError);
    },
  );
});

describe('extractZip', () => {
  it('extracts files, directories and keeps the executable bit', async () => {
    const out = path.join(tmp(), 'out');
    const files = await extractZip(
      zipFile([
        { name: 'site/' },
        { name: 'site/index.html', data: 'hello' },
        { name: 'bin/run', data: '#!/bin/sh\n', mode: 0o100755 },
        { name: 'empty.txt', data: '', method: 0 },
        { name: 'stored.txt', data: 'stored', method: 0 },
      ]),
      out,
    );
    expect(files.sort()).toEqual(['bin/run', 'empty.txt', 'site/index.html', 'stored.txt']);
    expect(fs.readFileSync(path.join(out, 'site/index.html'), 'utf8')).toBe('hello');
    expect(fs.readFileSync(path.join(out, 'stored.txt'), 'utf8')).toBe('stored');
    expect(fs.statSync(path.join(out, 'bin/run')).mode & 0o111).not.toBe(0);
    expect(fs.statSync(path.join(out, 'site/index.html')).mode & 0o111).toBe(0);
  });

  it.each([
    ['parent traversal', '../escape.txt'],
    ['nested traversal', 'a/../../escape.txt'],
    ['absolute path', '/tmp/escape.txt'],
    ['backslash', 'a\\..\\escape.txt'],
  ])('zip slip: rejects %s and writes nothing', async (_label, name) => {
    const parent = tmp();
    const out = path.join(parent, 'out');
    await expect(extractZip(zipFile([{ name: 'ok.txt', data: 'x' }, { name, data: 'evil' }]), out)).rejects.toThrow(ZipError);
    expect(fs.readdirSync(out)).toEqual([]);
    expect(fs.existsSync(path.join(parent, 'escape.txt'))).toBe(false);
  });

  it('rejects symlink entries', async () => {
    const out = path.join(tmp(), 'out');
    await expect(
      extractZip(zipFile([{ name: 'link', data: '/etc/passwd', mode: 0o120777 }]), out),
    ).rejects.toThrow(/符號連結|不允許/);
    expect(fs.existsSync(out) ? fs.readdirSync(out) : []).toEqual([]);
  });

  it('rejects duplicate entries and file/directory name clashes', async () => {
    await expect(
      extractZip(zipFile([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }]), path.join(tmp(), 'o1')),
    ).rejects.toThrow(/重複/);
    await expect(
      extractZip(zipFile([{ name: 'a', data: '1' }, { name: 'a/b.txt', data: '2' }]), path.join(tmp(), 'o2')),
    ).rejects.toThrow(/同名/);
  });

  it('rejects a corrupted entry (CRC mismatch)', async () => {
    await expect(extractZip(zipFile([{ name: 'a.txt', data: 'hello', badCrc: true }]), path.join(tmp(), 'o'))).rejects.toThrow(/CRC/);
  });

  it('rejects when uncompressed size exceeds the limit', async () => {
    await expect(
      extractZip(zipFile([{ name: 'a.txt', data: 'x'.repeat(100) }]), path.join(tmp(), 'o'), { maxTotalBytes: 10 }),
    ).rejects.toThrow(/太大/);
  });

  it('rejects non-zip files and a non-empty destination', async () => {
    const f = path.join(tmp(), 'junk.zip');
    fs.writeFileSync(f, 'this is not a zip file at all, just text');
    await expect(extractZip(f, path.join(tmp(), 'o'))).rejects.toThrow(ZipError);
    const dest = tmp();
    fs.writeFileSync(path.join(dest, 'existing'), 'x');
    await expect(extractZip(zipFile([{ name: 'a', data: 'x' }]), dest)).rejects.toThrow(/不是空的/);
  });

  it.skipIf(!fs.existsSync('/usr/bin/zip'))('reads archives written by the system zip tool', async () => {
    const src = tmp();
    fs.mkdirSync(path.join(src, 'sub'));
    fs.writeFileSync(path.join(src, 'sub', 'a.txt'), 'system zip');
    fs.writeFileSync(path.join(src, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
    const z = path.join(tmp(), 'sys.zip');
    execFileSync('/usr/bin/zip', ['-q', '-r', '-X', z, '.'], { cwd: src });
    const out = path.join(tmp(), 'out');
    const files = await extractZip(z, out);
    expect(files.sort()).toEqual(['run.sh', 'sub/a.txt']);
    expect(fs.readFileSync(path.join(out, 'sub/a.txt'), 'utf8')).toBe('system zip');
    expect(fs.statSync(path.join(out, 'run.sh')).mode & 0o111).not.toBe(0);
  });
});
