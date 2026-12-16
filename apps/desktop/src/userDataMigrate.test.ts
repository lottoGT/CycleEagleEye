import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEGACY_USER_DATA_NAMES, migrateLegacyUserData } from './userDataMigrate.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-userdata-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.chmodSync(dir, 0o755);
    } catch {
      // 已經可寫或不存在
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('LEGACY_USER_DATA_NAMES', () => {
  it('舊名稱就是改名前的 app 名稱（userData 資料夾名稱）', () => {
    expect(LEGACY_USER_DATA_NAMES.packaged).toBe("Cycle God's Eye Live");
    expect(LEGACY_USER_DATA_NAMES.dev).toBe("Cycle God's Eye Live (Dev)");
  });
});

describe('migrateLegacyUserData', () => {
  it('舊資料夾存在、新資料夾不存在：整個搬過去，內容保留', () => {
    const dir = makeTempDir();
    const legacy = path.join(dir, "Cycle God's Eye Live");
    fs.mkdirSync(path.join(legacy, 'data'), { recursive: true });
    fs.writeFileSync(path.join(legacy, '.env'), 'ADMIN_PASSCODE=x');
    fs.writeFileSync(path.join(legacy, 'data', 'cgel.sqlite'), 'db');

    const messages: string[] = [];
    const result = migrateLegacyUserData(dir, "Cycle God's Eye Live", 'CycleEagleEye', (m) => messages.push(m));

    expect(result).toBe('migrated');
    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'CycleEagleEye', '.env'), 'utf8')).toBe('ADMIN_PASSCODE=x');
    expect(fs.readFileSync(path.join(dir, 'CycleEagleEye', 'data', 'cgel.sqlite'), 'utf8')).toBe('db');
    expect(messages).toHaveLength(1);
  });

  it('新資料夾已存在：兩邊都不動', () => {
    const dir = makeTempDir();
    const legacy = path.join(dir, "Cycle God's Eye Live (Dev)");
    const fresh = path.join(dir, 'CycleEagleEye Dev');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'window-state.json'), '{}');
    fs.mkdirSync(fresh, { recursive: true });
    fs.writeFileSync(path.join(fresh, 'window-state.json'), '{"x":1}');

    const messages: string[] = [];
    const result = migrateLegacyUserData(dir, "Cycle God's Eye Live (Dev)", 'CycleEagleEye Dev', (m) => messages.push(m));

    expect(result).toBe('already-there');
    expect(fs.existsSync(legacy)).toBe(true);
    expect(fs.readFileSync(path.join(fresh, 'window-state.json'), 'utf8')).toBe('{"x":1}');
    expect(messages.join('\n')).toContain('手動刪除');
  });

  it('新資料夾已存在、舊資料夾不存在：什麼都不做，不記錄', () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, 'CycleEagleEye'), { recursive: true });
    const messages: string[] = [];
    const result = migrateLegacyUserData(dir, "Cycle God's Eye Live", 'CycleEagleEye', (m) => messages.push(m));
    expect(result).toBe('already-there');
    expect(messages).toHaveLength(0);
  });

  it('兩邊都不存在：nothing-to-migrate', () => {
    const dir = makeTempDir();
    const result = migrateLegacyUserData(dir, "Cycle God's Eye Live", 'CycleEagleEye');
    expect(result).toBe('nothing-to-migrate');
  });

  it('搬移失敗：保留舊資料夾，回傳 failed 並記錄', () => {
    const dir = makeTempDir();
    const legacy = path.join(dir, "Cycle God's Eye Live");
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, '.env'), 'x');
    // 把上層目錄改成唯讀，renameSync 會失敗
    fs.chmodSync(dir, 0o555);

    const messages: string[] = [];
    const result = migrateLegacyUserData(dir, "Cycle God's Eye Live", 'CycleEagleEye', (m) => messages.push(m));

    expect(result).toBe('failed');
    expect(fs.existsSync(legacy)).toBe(true);
    expect(messages.join('\n')).toContain('失敗');
  });
});
