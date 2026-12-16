import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRotatingLogWriter, readLastLogLines, rotateLogIfNeeded } from './logRotator.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-desktop-log-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('rotateLogIfNeeded', () => {
  it('檔案小於上限時不輪替，達到上限時改名為 .1', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'server.log');
    fs.writeFileSync(logPath, '12345');

    expect(rotateLogIfNeeded(logPath, 10)).toBe(false);
    expect(fs.existsSync(`${logPath}.1`)).toBe(false);

    fs.writeFileSync(logPath, '1234567890');
    expect(rotateLogIfNeeded(logPath, 10)).toBe(true);
    expect(fs.existsSync(logPath)).toBe(false);
    expect(fs.readFileSync(`${logPath}.1`, 'utf8')).toBe('1234567890');
  });
});

describe('createRotatingLogWriter', () => {
  it('持續寫入超過上限時自動輪替為 .1 並寫入新檔', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'logs', 'server.log');
    const writer = createRotatingLogWriter(logPath, 20);
    writer.write('123456789012345\n'); // 16 bytes
    writer.write('abcdefghij\n'); // 11 bytes → 超過 20，觸發輪替
    writer.close();

    expect(fs.readFileSync(`${logPath}.1`, 'utf8')).toBe('123456789012345\n');
    expect(fs.readFileSync(logPath, 'utf8')).toBe('abcdefghij\n');
  });
});

describe('readLastLogLines', () => {
  it('讀回最後 50 行，檔案不存在時回空字串', () => {
    const dir = makeTempDir();
    const missing = path.join(dir, 'missing.log');
    expect(readLastLogLines(missing, 50)).toBe('');

    const logPath = path.join(dir, 'server.log');
    const lines = Array.from({ length: 120 }, (_, i) => `log-${i + 1}`).join('\n') + '\n';
    fs.writeFileSync(logPath, lines);

    const tail = readLastLogLines(logPath, 50).split('\n');
    expect(tail).toHaveLength(50);
    expect(tail[0]).toBe('log-71');
    expect(tail[49]).toBe('log-120');
  });
});
