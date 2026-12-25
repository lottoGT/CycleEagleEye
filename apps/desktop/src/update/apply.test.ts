/** 真的用 /bin/sh 跑替換小程式；「.app」是只有一支 shell 腳本的假程式 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launchApplyHelper, readApplyResult, type ApplyArgs } from './apply.js';

let dir: string;
let work: string;
let data: string;
let dbBackup: string;

beforeEach(() => {
  // 路徑刻意帶空白與引號：參數不可被當成指令解讀
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgel apply ' $x-"));
  work = path.join(dir, 'updates');
  data = path.join(dir, 'data');
  dbBackup = path.join(dir, 'db-1');
  for (const d of [work, data, dbBackup, path.join(dir, 'Applications')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dbBackup, 'cgel.sqlite'), 'old-db');
  fs.writeFileSync(path.join(data, 'cgel.sqlite'), 'new-db');
  fs.writeFileSync(path.join(data, 'cgel.sqlite-wal'), 'new-wal');
});
afterEach(() => {
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith('pid-')) continue;
    try {
      process.kill(Number(fs.readFileSync(path.join(dir, f), 'utf8')));
    } catch {
      // 已經結束
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function fakeApp(app: string, name: string, script: string): void {
  const exe = path.join(app, 'Contents/MacOS/CycleEagleEye');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(path.join(app, 'name'), name);
  fs.writeFileSync(exe, `#!/bin/sh\necho $$ > ${q(path.join(dir, `pid-${name}`))}\n${script}\n`, { mode: 0o755 });
}

async function apply(newScript: string, patch: Partial<ApplyArgs> = {}): Promise<ApplyArgs> {
  const app = path.join(dir, 'Applications/CycleEagleEye.app');
  const staged = path.join(dir, 'Applications/.cgel-update-abc.app');
  const backup = path.join(dir, 'Applications/.cgel-backup-abc.app');
  fakeApp(app, 'old', 'exec sleep 20');
  fakeApp(staged, 'new', newScript);
  const oldProc = spawn('/bin/sleep', ['1']);
  const args: ApplyArgs = {
    oldPid: oldProc.pid!,
    appPath: app,
    stagedPath: staged,
    backupPath: backup,
    newExecutable: 'CycleEagleEye',
    oldExecutable: 'CycleEagleEye',
    workDir: work,
    dataDir: data,
    dbBackupDir: dbBackup,
    exitTimeoutS: 10,
    startTimeoutS: 5,
    ...patch,
  };
  const child = launchApplyHelper(args, process.env);
  await new Promise((resolve) => child.once('exit', resolve));
  return args;
}

const installed = (a: ApplyArgs) => fs.readFileSync(path.join(a.appPath, 'name'), 'utf8');
const waitFor = async (file: string) => {
  for (let i = 0; i < 50 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
  return fs.existsSync(file);
};

describe('替換小程式', () => {
  it('新版回報啟動成功就保留新版', async () => {
    const a = await apply(`: > ${q(path.join(work, 'started-ok'))}\nexec sleep 20`);
    expect(installed(a)).toBe('new');
    expect(fs.existsSync(a.backupPath)).toBe(false);
    expect(fs.readFileSync(path.join(data, 'cgel.sqlite'), 'utf8')).toBe('new-db');
    expect(readApplyResult(work)).toEqual({ ok: true });
  });

  it.each([
    ['新版馬上結束', 'exit 3', 'new_exited'],
    ['新版卡住沒回報', 'exec sleep 30', 'new_timeout'],
    ['新版回報失敗', `: > "WORK/start-failed"\nexec sleep 30`, 'new_reported_failure'],
  ])('%s：換回舊版與資料庫並重新開啟', async (_name, script, reason) => {
    const a = await apply(script.replace('"WORK/start-failed"', q(path.join(work, 'start-failed'))));
    expect(installed(a)).toBe('old');
    expect(fs.existsSync(a.stagedPath)).toBe(false);
    expect(fs.existsSync(a.backupPath)).toBe(false);
    expect(fs.readFileSync(path.join(data, 'cgel.sqlite'), 'utf8')).toBe('old-db');
    expect(fs.existsSync(path.join(data, 'cgel.sqlite-wal'))).toBe(false);
    expect(readApplyResult(work)).toEqual({ ok: false, reason });
    expect(await waitFor(path.join(dir, 'pid-old'))).toBe(true);
  }, 30_000);

  it('換回舊版時，等新版留下的 server 真的結束才還原資料庫', async () => {
    // 子行程收到 TERM 後過一秒才寫檔結束；先還原的話，還原好的資料庫會被它蓋掉
    const late = path.join(data, 'app.sqlite');
    fs.writeFileSync(path.join(dbBackup, 'app.sqlite'), 'backup');
    const server = path.join(dir, 'fake-server.sh');
    fs.writeFileSync(server, `trap 'trap "" TERM; sleep 1; echo late > "$1"; exit 0' TERM\nwhile :; do sleep 0.1; done\n`);
    const a = await apply(`/bin/sh ${q(server)} ${q(late)} &\nexec sleep 30`);
    expect(installed(a)).toBe('old');
    await new Promise((r) => setTimeout(r, 1500));
    expect(fs.readFileSync(late, 'utf8')).toBe('backup');
  }, 30_000);

  it('換不上去（找不到新版）：舊版留在原位並重新開啟', async () => {
    const a = await apply('exit 0', { stagedPath: path.join(dir, 'Applications/.cgel-update-missing.app') });
    expect(installed(a)).toBe('old');
    expect(readApplyResult(work)).toEqual({ ok: false, reason: 'swap_failed' });
    expect(fs.readFileSync(path.join(data, 'cgel.sqlite'), 'utf8')).toBe('new-db');
  });

  it('舊程式一直不結束：什麼都不動', async () => {
    const a = await apply('exit 0', { oldPid: process.pid, exitTimeoutS: 1 });
    expect(installed(a)).toBe('old');
    expect(readApplyResult(work)).toEqual({ ok: false, reason: 'old_still_running' });
    expect(fs.existsSync(path.join(dir, 'pid-old'))).toBe(false);
  });

  it('路徑不在預期範圍：拒絕執行，不刪任何東西', async () => {
    const outside = path.join(dir, 'precious');
    fs.mkdirSync(outside);
    const a = await apply('exit 0', { stagedPath: outside });
    expect(fs.existsSync(outside)).toBe(true);
    expect(installed(a)).toBe('old');
    expect(readApplyResult(work)).toEqual({ ok: false, reason: 'bad_path' });
  });
});
