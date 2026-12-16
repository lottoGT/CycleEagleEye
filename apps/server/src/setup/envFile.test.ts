import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEnvUpdates,
  formatEnvValue,
  parseEnvContent,
  parseEnvValue,
  readEnvFile,
  updateEnvFile,
  validateSetupValues,
  type EnvFsOps,
} from './envFile.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-env-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('envFile parsing & formatting', () => {
  it('escapes and round-trips values containing spaces, #, quotes, and backslashes', () => {
    const samples = [
      'simple-token_123',
      'hello world',
      'pass#with#hash',
      'say "hi" \\ bye',
      "it's quoted",
    ];
    for (const s of samples) {
      const formatted = formatEnvValue(s);
      expect(parseEnvValue(formatted)).toBe(s);
    }
    expect(formatEnvValue('plain123')).toBe('plain123');
    expect(formatEnvValue('a b')).toBe('"a b"');
    expect(formatEnvValue('a#b')).toBe('"a#b"');
    expect(formatEnvValue('a"b\\c')).toBe('"a\\"b\\\\c"');
  });

  it('preserves comments, blank lines, order, and unknown keys while replacing in-place, clearing, and appending', () => {
    const base = [
      '# 頂部註解',
      '',
      'PORT=3300',
      'CUSTOM_UNKNOWN=keep-me',
      '# 密碼說明',
      'ADMIN_PASSCODE=',
      'CWA_API_KEY=old-key',
      '# 尾註解',
      '',
    ].join('\n');

    const next = applyEnvUpdates(base, {
      ADMIN_PASSCODE: 'my pass #1',
      CWA_API_KEY: null,
      GARMIN_STORE_URL: 'https://apps.garmin.com/apps/abc',
    });

    expect(next).toBe(
      [
        '# 頂部註解',
        '',
        'PORT=3300',
        'CUSTOM_UNKNOWN=keep-me',
        '# 密碼說明',
        'ADMIN_PASSCODE="my pass #1"',
        '# 尾註解',
        'GARMIN_STORE_URL=https://apps.garmin.com/apps/abc',
        '',
      ].join('\n'),
    );

    const parsed = parseEnvContent(next);
    expect(parsed.get('PORT')).toBe('3300');
    expect(parsed.get('CUSTOM_UNKNOWN')).toBe('keep-me');
    expect(parsed.get('ADMIN_PASSCODE')).toBe('my pass #1');
    expect(parsed.has('CWA_API_KEY')).toBe(false);
    expect(parsed.get('GARMIN_STORE_URL')).toBe('https://apps.garmin.com/apps/abc');
  });
});

describe('updateEnvFile disk behavior', () => {
  it('initializes from .env.example when .env does not exist, comments out template defaults, and sets 0600 permissions', () => {
    const dir = makeTempDir();
    const envPath = path.join(dir, '.env');
    const examplePath = path.join(dir, '.env.example');
    fs.writeFileSync(
      examplePath,
      '# 範本\nPORT=3300\nHOST=0.0.0.0\nBROUTER_URL=http://127.0.0.1:17777\nADMIN_PASSCODE=\n',
      'utf8',
    );

    expect(readEnvFile(envPath).size).toBe(0);
    expect(fs.existsSync(envPath)).toBe(false);

    const map = updateEnvFile({
      envPath,
      examplePath,
      updates: { ADMIN_PASSCODE: 'secret1234', CESIUM_ION_TOKEN: 'cesium-tok' },
    });

    expect(map.has('PORT')).toBe(false);
    expect(map.has('HOST')).toBe(false);
    expect(map.has('BROUTER_URL')).toBe(false);
    expect(map.get('ADMIN_PASSCODE')).toBe('secret1234');
    expect(map.get('CESIUM_ION_TOKEN')).toBe('cesium-tok');

    const content = fs.readFileSync(envPath, 'utf8');
    expect(content).toContain('# 範本');
    expect(content).toContain('# PORT=3300');
    expect(content).toContain('# HOST=0.0.0.0');
    expect(content).toContain('# BROUTER_URL=http://127.0.0.1:17777');
    expect(content).toContain('ADMIN_PASSCODE=secret1234');
    expect(content).toContain('CESIUM_ION_TOKEN=cesium-tok');

    const mode = fs.statSync(envPath).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('keeps existing .env values intact on subsequent updates and allows setting PORT explicitly on first run', () => {
    const dir = makeTempDir();
    const envPath = path.join(dir, '.env');
    const examplePath = path.join(dir, '.env.example');
    fs.writeFileSync(examplePath, '# 範本\nPORT=3300\nHOST=0.0.0.0\nADMIN_PASSCODE=\n', 'utf8');

    // 首次設定時明確指定 PORT：範本預設改註解，指定值仍寫入
    const first = updateEnvFile({
      envPath,
      examplePath,
      updates: { ADMIN_PASSCODE: 'secret1234', PORT: '3690' },
    });
    expect(first.get('PORT')).toBe('3690');
    expect(first.has('HOST')).toBe(false);

    // 已存在的 .env 不動既有的 PORT=3300
    const existingPath = path.join(dir, 'existing.env');
    fs.writeFileSync(existingPath, 'PORT=3300\nADMIN_PASSCODE=secret1234\n', { mode: 0o600 });
    const second = updateEnvFile({
      envPath: existingPath,
      examplePath,
      updates: { CWA_API_KEY: 'cwa-key' },
    });
    expect(second.get('PORT')).toBe('3300');
    expect(second.get('CWA_API_KEY')).toBe('cwa-key');
  });

  it('cleans up temporary file and leaves original .env intact when atomic rename fails', () => {
    const dir = makeTempDir();
    const envPath = path.join(dir, '.env');
    fs.writeFileSync(envPath, 'PORT=3300\nADMIN_PASSCODE=oldsecret1\n', { mode: 0o600 });

    const failingFs: EnvFsOps = {
      existsSync: fs.existsSync,
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      mkdirSync: fs.mkdirSync,
      writeFileSync: fs.writeFileSync,
      chmodSync: fs.chmodSync,
      renameSync: () => {
        throw new Error('simulated rename failure');
      },
      unlinkSync: fs.unlinkSync,
    };

    expect(() =>
      updateEnvFile({
        envPath,
        updates: { ADMIN_PASSCODE: 'newsecret2' },
        fsOps: failingFs,
      }),
    ).toThrow('simulated rename failure');

    // 原檔案未被破壞，且沒有遺留暫存檔
    expect(fs.readFileSync(envPath, 'utf8')).toBe('PORT=3300\nADMIN_PASSCODE=oldsecret1\n');
    expect(fs.readdirSync(dir)).toEqual(['.env']);
  });
});

describe('validateSetupValues', () => {
  it('rejects unknown keys with setup_unknown_key', () => {
    const res = validateSetupValues({ UNKNOWN_KEY: 'abc' }, { firstRun: false });
    expect(res).toMatchObject({ ok: false, code: 'setup_unknown_key' });
  });

  it('validates ADMIN_PASSCODE, PORT, GARMIN_STORE_URL, and firstRun requirement', () => {
    expect(validateSetupValues({ PORT: '3400' }, { firstRun: true })).toMatchObject({
      ok: false,
      code: 'setup_invalid_value',
    });
    expect(validateSetupValues({ ADMIN_PASSCODE: '' }, { firstRun: false })).toMatchObject({
      ok: false,
      code: 'setup_invalid_value',
    });
    expect(validateSetupValues({ ADMIN_PASSCODE: 'short' }, { firstRun: true })).toMatchObject({
      ok: false,
      code: 'setup_invalid_value',
    });
    expect(validateSetupValues({ PORT: '80' }, { firstRun: false })).toMatchObject({
      ok: false,
      code: 'setup_invalid_value',
    });
    expect(validateSetupValues({ PORT: '70000' }, { firstRun: false })).toMatchObject({
      ok: false,
      code: 'setup_invalid_value',
    });
    expect(validateSetupValues({ PORT: '3300.5' }, { firstRun: false })).toMatchObject({
      ok: false,
      code: 'setup_invalid_value',
    });
    expect(validateSetupValues({ GARMIN_STORE_URL: 'http://apps.garmin.com/x' }, { firstRun: false })).toMatchObject({
      ok: false,
      code: 'setup_invalid_value',
    });

    const ok = validateSetupValues(
      {
        ADMIN_PASSCODE: '  secret1234  ',
        PORT: ' 3640 ',
        GARMIN_STORE_URL: 'https://apps.garmin.com/apps/123',
        CWA_API_KEY: '   ',
      },
      { firstRun: true },
    );
    expect(ok).toEqual({
      ok: true,
      normalized: {
        ADMIN_PASSCODE: 'secret1234',
        PORT: '3640',
        GARMIN_STORE_URL: 'https://apps.garmin.com/apps/123',
        CWA_API_KEY: null,
      },
    });
  });
});

describe('validateSetupValues 拒收雙引號與反斜線', () => {
  it('含 " 或 \\ 回 setup_invalid_value', async () => {
    const { validateSetupValues } = await import('./envFile.js');
    expect(validateSetupValues({ ADMIN_PASSCODE: 'abc"defgh' }, { firstRun: false })).toMatchObject({ ok: false, code: 'setup_invalid_value' });
    expect(validateSetupValues({ CWA_API_KEY: 'a\\b' }, { firstRun: false })).toMatchObject({ ok: false, code: 'setup_invalid_value' });
  });
});
