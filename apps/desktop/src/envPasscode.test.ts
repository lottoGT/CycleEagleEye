import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_PASSCODE_MIN_LENGTH } from '@cgel/shared';
import {
  applyAdminPasscodeToEnv,
  validateNewPasscode,
  writeAdminPasscodeEnvFile,
  type EnvWriteFsOps,
} from './envPasscode.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-desktop-env-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('validateNewPasscode', () => {
  it(`拒絕短於 ${ADMIN_PASSCODE_MIN_LENGTH} 字、空白、不一致或含不合法字元的密碼`, () => {
    expect(validateNewPasscode('', '')).toMatchObject({ ok: false });
    expect(validateNewPasscode('   ', '   ')).toMatchObject({ ok: false });
    expect(validateNewPasscode('short', 'short')).toMatchObject({ ok: false });
    expect(validateNewPasscode('1234567', '1234567')).toMatchObject({ ok: false });
    expect(validateNewPasscode('validpass1', 'validpass2')).toMatchObject({ ok: false });
    expect(validateNewPasscode('abc"defgh', 'abc"defgh')).toMatchObject({ ok: false });
    expect(validateNewPasscode('abc\\defgh', 'abc\\defgh')).toMatchObject({ ok: false });
    expect(validateNewPasscode('abc\ndefgh', 'abc\ndefgh')).toMatchObject({ ok: false });
    expect(validateNewPasscode(12345678, 12345678)).toMatchObject({ ok: false });
  });

  it('接受符合長度的密碼並去掉前後空白', () => {
    expect(validateNewPasscode('  my-pass#123  ', 'my-pass#123')).toEqual({
      ok: true,
      passcode: 'my-pass#123',
    });
  });
});

describe('applyAdminPasscodeToEnv', () => {
  it('保留其他行、空行、註解與順序，原地替換既有的 ADMIN_PASSCODE', () => {
    const base = [
      '# 頂部註解',
      '',
      'PORT=3650',
      'CESIUM_ION_TOKEN=tok-123',
      '# 主辦人密碼',
      'ADMIN_PASSCODE=oldsecret1',
      'CUSTOM_FLAG=keep',
      '',
    ].join('\n');

    const next = applyAdminPasscodeToEnv(base, 'new pass #99');
    expect(next).toBe(
      [
        '# 頂部註解',
        '',
        'PORT=3650',
        'CESIUM_ION_TOKEN=tok-123',
        '# 主辦人密碼',
        'ADMIN_PASSCODE="new pass #99"',
        'CUSTOM_FLAG=keep',
        '',
      ].join('\n'),
    );
  });

  it('原本沒有 ADMIN_PASSCODE 那一行時加在檔尾，並保留其他設定', () => {
    const base = '# 設定檔\nPORT=3300\nCWA_API_KEY=abc\n';
    const next = applyAdminPasscodeToEnv(base, 'secret1234');
    expect(next).toBe('# 設定檔\nPORT=3300\nCWA_API_KEY=abc\nADMIN_PASSCODE=secret1234\n');
  });

  it('處理重複的 ADMIN_PASSCODE 或 export 前綴，保留最後一個位置', () => {
    const base = 'ADMIN_PASSCODE=first111\nPORT=3300\nexport ADMIN_PASSCODE=second22\n';
    const next = applyAdminPasscodeToEnv(base, 'final3333');
    expect(next).toBe('PORT=3300\nADMIN_PASSCODE=final3333\n');
  });
});

describe('writeAdminPasscodeEnvFile', () => {
  it('從空白或 .env.example 初始化寫入 0600 權限檔案', () => {
    const dir = makeTempDir();
    const envPath = path.join(dir, 'nested', '.env');
    const examplePath = path.join(dir, '.env.example');
    fs.writeFileSync(examplePath, '# 範本\nPORT=3300\nADMIN_PASSCODE=\n', 'utf8');

    writeAdminPasscodeEnvFile({ envPath, examplePath, passcode: 'newsecret88' });

    const written = fs.readFileSync(envPath, 'utf8');
    expect(written).toBe('# 範本\n# PORT=3300\nADMIN_PASSCODE=newsecret88\n');
    expect(fs.statSync(envPath).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(envPath))).toEqual(['.env']);
  });

  it('原子寫入失敗時清理暫存檔，不破壞原本的 .env', () => {
    const dir = makeTempDir();
    const envPath = path.join(dir, '.env');
    fs.writeFileSync(envPath, 'PORT=3300\nADMIN_PASSCODE=keepold123\n', { mode: 0o600 });

    const failingFs: EnvWriteFsOps = {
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
      writeAdminPasscodeEnvFile({
        envPath,
        passcode: 'newpass123',
        fsOps: failingFs,
      }),
    ).toThrow('simulated rename failure');

    expect(fs.readFileSync(envPath, 'utf8')).toBe('PORT=3300\nADMIN_PASSCODE=keepold123\n');
    expect(fs.readdirSync(dir)).toEqual(['.env']);
  });
});
