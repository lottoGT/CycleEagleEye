import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { writePortEnvFile } from './envPasscode.js';
import { findFreePort, isValidPort } from './ports.js';

describe('改埠', () => {
  it('從 3301 起依序找第一個空埠，找不到也不超出上限', async () => {
    const free = vi.fn(async (port: number) => port === 3303);
    expect(await findFreePort(free)).toBe(3303);
    expect(free.mock.calls).toEqual([[3301], [3302], [3303]]);
    expect(await findFreePort(free, 65535)).toBeNull();
    expect(free.mock.calls.at(-1)).toEqual([65535]);
  });

  it('只接受 1024 至 65535 的整數', () => {
    expect([1024, 3901, 65535].every(isValidPort)).toBe(true);
    expect([null, '3901', {}, NaN, Infinity, 3901.5, 1023, 65536].some(isValidPort)).toBe(false);
  });

  it('只更新指定的埠，保留 CRLF、空行、註解及其他設定', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-port-'));
    const file = path.join(dir, '.env');
    try {
      const before = '# PORT=3901\r\n\r\nexport PORT = "3902"  # old\r\nADMIN_PASSCODE="keep # this"\r\nBROUTER_PORT=3903';
      fs.writeFileSync(file, before);
      writePortEnvFile(file, 'PORT', 3904);
      const after = before.replace('"3902"', '3904');
      expect(fs.readFileSync(file, 'utf8')).toBe(after);
      writePortEnvFile(file, 'BROUTER_PORT', 3905);
      expect(fs.readFileSync(file, 'utf8')).toBe(after.replace('3903', '3905'));
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      fs.unlinkSync(file);
      writePortEnvFile(file, 'BROUTER_PORT', 3905);
      writePortEnvFile(file, 'PORT', 3904);
      expect(fs.readFileSync(file, 'utf8')).toBe('BROUTER_PORT=3905\nPORT=3904\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
