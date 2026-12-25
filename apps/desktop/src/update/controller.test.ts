import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UpdateBlocker } from '@cgel/shared';
import { APPLY_RESULT_FILE, STARTED_OK_FILE, type ApplyArgs } from './apply.js';
import { UpdateController, type UpdateDeps } from './controller.js';
import { manifestFor, testKeys } from './testSupport.js';

const keys = testKeys();
const BASE = 'https://github.com/o/r';
const DMG = Buffer.from('fake dmg bytes');

let root: string;
let userData: string;
let appPath: string;
let calls: string[];
let helper: ApplyArgs | null;
let blockers: (UpdateBlocker | null | Error)[];
let release: { manifest: Buffer; sig: string; dmg: Buffer };
/** 掛載出來的假 app 內容 */
let bundle: { id: string; version: string; signatureOk: boolean };
let offline: boolean;

function publish(version: string, opts: { sig?: string; dmg?: Buffer; served?: Buffer } = {}): void {
  const dmg = opts.dmg ?? DMG;
  const manifest = manifestFor(version, dmg);
  release = { manifest, sig: opts.sig ?? keys.signRaw(manifest), dmg: opts.served ?? dmg };
  bundle = { id: 'com.cycleeagleeye.desktop', version, signatureOk: true };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-ctl-'));
  userData = path.join(root, 'userData');
  appPath = path.join(root, 'Applications/CycleEagleEye.app');
  fs.mkdirSync(path.join(appPath, 'Contents/MacOS'), { recursive: true });
  fs.writeFileSync(path.join(appPath, 'old-marker'), 'old');
  fs.mkdirSync(path.join(userData, 'data'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'data/cgel.sqlite'), 'db');
  calls = [];
  helper = null;
  blockers = [];
  offline = false;
  publish('0.1.1');
});
afterEach(() => {
  fs.chmodSync(path.join(root, 'Applications'), 0o755);
  fs.rmSync(root, { recursive: true, force: true });
});

const fakeRun: UpdateDeps['run'] = async (command, args) => {
  const name = path.basename(command);
  calls.push(name === 'hdiutil' ? `hdiutil ${args[0]}` : name);
  if (name === 'hdiutil' && args[0] === 'attach') {
    const mount = args[args.indexOf('-mountpoint') + 1]!;
    const app = path.join(mount, 'CycleEagleEye.app/Contents');
    fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(app, 'MacOS/CycleEagleEye'), 'new');
    fs.writeFileSync(path.join(app, 'Info.plist'), JSON.stringify(bundle));
  }
  if (name === 'hdiutil' && args[0] === 'detach') fs.rmSync(path.join(args[1]!, 'CycleEagleEye.app'), { recursive: true });
  if (name === 'plutil') {
    const b = JSON.parse(fs.readFileSync(args.at(-1)!, 'utf8')) as typeof bundle;
    return JSON.stringify({ CFBundleIdentifier: b.id, CFBundleShortVersionString: b.version, CFBundleExecutable: 'CycleEagleEye' });
  }
  if (name === 'codesign' && !bundle.signatureOk) throw new Error('code object is not signed');
  if (name === 'ditto') fs.cpSync(args[0]!, args[1]!, { recursive: true });
  if (name === 'du') return '1024\t/x\n';
  return '';
};

function make(patch: Partial<UpdateDeps> = {}): UpdateController {
  return new UpdateController({
    currentVersion: '0.1.0',
    arch: 'arm64',
    osVersion: '15.0',
    publicKey: keys.publicKey,
    baseUrl: BASE,
    userDataDir: userData,
    execPath: path.join(appPath, 'Contents/MacOS/CycleEagleEye'),
    pid: 4242,
    dataDir: () => path.join(userData, 'data'),
    fetch: async (url) => {
      calls.push(`fetch ${url.slice(BASE.length)}`);
      if (offline) throw new Error('getaddrinfo ENOTFOUND');
      if (url.endsWith('update.json')) return new Response(release.manifest);
      if (url.endsWith('update.json.sig')) return new Response(release.sig);
      return new Response(release.dmg);
    },
    run: fakeRun,
    freeBytes: () => 100 * 1024 ** 3,
    queryBlocker: async () => {
      const next = blockers.length > 1 ? blockers.shift()! : (blockers[0] ?? null);
      if (next instanceof Error) throw next;
      return next;
    },
    stopServices: async () => void calls.push('stop'),
    restartServices: async () => void calls.push('restart'),
    launchHelper: (args) => {
      calls.push('helper');
      helper = args;
    },
    quit: () => void calls.push('quit'),
    openFile: async (p) => (calls.push(`open ${path.basename(p)}`), ''),
    onStatus: () => {},
    log: () => {},
    now: () => 1_000_000,
    ...patch,
  });
}

/** 舊版沒被動、沒有停服務、沒有殘留 */
function expectUntouched(): void {
  expect(fs.readFileSync(path.join(appPath, 'old-marker'), 'utf8')).toBe('old');
  expect(fs.readdirSync(path.join(root, 'Applications'))).toEqual(['CycleEagleEye.app']);
  expect(helper).toBeNull();
  expect(calls).not.toContain('quit');
  expect(fs.existsSync(path.join(userData, 'updates/download'))).toBe(false);
}

describe('檢查', () => {
  it('有新版就提供版本與說明', async () => {
    const c = make();
    await c.check({ manual: false });
    expect(c.status().available).toMatchObject({ version: '0.1.1', notes: '修正一些問題' });
    expect(c.status().lastCheckedAt).toBe(1_000_000);
    expect(calls).toEqual(['fetch /releases/latest/download/update.json', 'fetch /releases/latest/download/update.json.sig']);
  });
  it('離線：自動檢查安靜略過；手動檢查才顯示原因與下一步', async () => {
    offline = true;
    const c = make();
    await c.check({ manual: false });
    expect(c.status().error).toBeNull();
    await c.check({ manual: true });
    expect(c.status().error?.message).toMatch(/連不上/);
    expect(c.status().error?.next).toBeTruthy();
  });
  it('404 手動檢查顯示找不到更新資訊', async () => {
    const c = make({ fetch: async () => new Response('', { status: 404 }) });
    await c.check({ manual: true });
    expect(c.status().error?.message).toMatch(/404/);
  });
  it('簽章錯、降版、同版都不提供更新', async () => {
    publish('0.1.1', { sig: testKeys().signRaw(Buffer.from('x')) });
    const c = make();
    await c.check({ manual: true });
    expect(c.status().available).toBeNull();
    expect(c.status().error?.message).toMatch(/簽章/);
    for (const v of ['0.1.0', '0.0.9']) {
      publish(v);
      await c.check({ manual: true });
      expect(c.status()).toMatchObject({ available: null, error: null });
    }
  });
  it('新版這台裝不了：自動檢查也要說明；之後沒有新版就收掉', async () => {
    const c = make({ osVersion: '1.0' });
    await c.check({ manual: false });
    expect(c.status()).toMatchObject({ available: null, error: { message: expect.stringMatching(/需要 macOS/) } });
    publish('0.1.0');
    await c.check({ manual: false });
    expect(c.status()).toMatchObject({ available: null, error: null });
  });
  it('關閉自動檢查會記住', () => {
    make().setAutoCheck(false);
    expect(make().status().autoCheck).toBe(false);
  });
});

async function ready(patch: Partial<UpdateDeps> = {}): Promise<UpdateController> {
  const c = make(patch);
  await c.check({ manual: true });
  calls = [];
  return c;
}

describe('安裝', () => {
  it('成功路徑：下載、驗證、複製、停服務、備份、啟動替換程式、結束', async () => {
    const c = await ready();
    await c.install('0.1.1');
    expect(calls).toEqual([
      'fetch /releases/download/v0.1.1/CycleEagleEye-0.1.1-arm64.dmg',
      'hdiutil attach',
      'plutil',
      'codesign',
      'du',
      'ditto',
      'plutil',
      'codesign',
      'hdiutil detach',
      'stop',
      'helper',
      'quit',
    ]);
    expect(helper).toMatchObject({ oldPid: 4242, appPath, newExecutable: 'CycleEagleEye' });
    expect(path.dirname(helper!.stagedPath)).toBe(path.dirname(appPath));
    expect(fs.readFileSync(path.join(helper!.dbBackupDir, 'cgel.sqlite'), 'utf8')).toBe('db');
    expect(c.status().phase).toBe('installing');
    expect(fs.readFileSync(path.join(appPath, 'old-marker'), 'utf8')).toBe('old');
  });

  it.each([
    ['live 活動', 'live_event', /有進行中或 30 分鐘內要開始的活動/],
    ['產片中', 'video_rendering', /紀念影片/],
  ] as const)('%s：不下載', async (_n, blocker, text) => {
    const c = await ready();
    blockers = [blocker];
    await c.install('0.1.1');
    expect(c.status().error?.message).toMatch(text);
    expect(calls).toEqual([]);
    expectUntouched();
  });

  it('查不到 server 狀態就不安裝', async () => {
    const c = await ready();
    blockers = [new Error('timeout')];
    await c.install('0.1.1');
    expect(c.status().error?.message).toMatch(/無法確認/);
    expectUntouched();
  });

  it('下載完才開始的活動：安裝前一刻再確認，擋下來', async () => {
    const c = await ready();
    blockers = [null, 'live_event'];
    await c.install('0.1.1');
    expect(calls).not.toContain('stop');
    expect(c.status().error?.message).toMatch(/有進行中或 30 分鐘內要開始的活動/);
    expectUntouched();
  });

  it('SHA 不符', async () => {
    publish('0.1.1', { served: Buffer.from('FAKE DMG BYTES') });
    const c = await ready();
    await c.install('0.1.1');
    expect(c.status().error?.message).toMatch(/SHA-256/);
    expectUntouched();
  });

  it.each([
    ['程式簽章壞掉', { signatureOk: false }],
    ['bundle id 不對', { id: 'com.example.evil' }],
    ['版本和清單不符', { version: '0.0.1' }],
  ])('壞 dmg（%s）：拒絕', async (_n, patch) => {
    const c = await ready();
    Object.assign(bundle, patch);
    await c.install('0.1.1');
    expect(c.status().error).not.toBeNull();
    expect(calls).toContain('hdiutil detach');
    expectUntouched();
  });

  it('要裝的版本和目前提供的不同：拒絕', async () => {
    const c = await ready();
    await expect(c.install('9.9.9')).rejects.toThrow();
    expectUntouched();
  });

  it('取消下載：清掉半成品，不算錯誤', async () => {
    let c!: UpdateController;
    c = await ready({
      fetch: async (url) => {
        if (!url.endsWith('.dmg')) return new Response(url.endsWith('.sig') ? release.sig : release.manifest);
        setTimeout(() => c.cancel(), 10);
        return new Response(new ReadableStream({ start: (s) => s.enqueue(DMG.subarray(0, 3)) }));
      },
    });
    await c.install('0.1.1');
    expect(c.status()).toMatchObject({ phase: 'idle', error: null });
    expectUntouched();
  });

  it.each([
    ['資料夾不可寫', () => fs.chmodSync(path.join(root, 'Applications'), 0o555), undefined],
    ['App Translocation', () => {}, '/private/var/folders/a/AppTranslocation/b/d/CycleEagleEye.app/Contents/MacOS/CycleEagleEye'],
  ])('不能就地替換（%s）：驗證後打開 dmg', async (_n, arrange, execPath) => {
    const c = await ready(execPath ? { execPath } : {});
    arrange();
    await c.install('0.1.1');
    expect(calls).toContain('open CycleEagleEye-0.1.1-arm64.dmg');
    expect(calls).not.toContain('stop');
    expect(c.status().manualInstall).toMatch(/拖進/);
    expect(helper).toBeNull();
  });

  it('停掉服務後出錯（備份失敗）：把服務開回來', async () => {
    const c = await ready({
      launchHelper: () => {
        throw new Error('spawn failed');
      },
    });
    await c.install('0.1.1');
    expect(calls).toContain('restart');
    expect(c.status().error).not.toBeNull();
    expectUntouched();
  });
});

describe('更新後啟動', () => {
  const work = () => path.join(userData, 'updates');
  const pending = (toVersion: string, fromVersion: string) => {
    fs.mkdirSync(work(), { recursive: true });
    fs.writeFileSync(path.join(work(), 'pending.json'), JSON.stringify({ toVersion, fromVersion }));
  };
  it('新版：就緒後寫 started-ok', () => {
    pending('0.1.0', '0.0.9');
    const c = make();
    c.resume();
    expect(fs.existsSync(path.join(work(), STARTED_OK_FILE))).toBe(false);
    c.confirmStarted();
    expect(fs.existsSync(path.join(work(), STARTED_OK_FILE))).toBe(true);
  });
  it('換回舊版後顯示失敗原因，自動檢查不會把它蓋掉', async () => {
    pending('0.1.1', '0.1.0');
    fs.writeFileSync(path.join(work(), APPLY_RESULT_FILE), '{"ok":false,"reason":"new_exited"}');
    const c = make();
    c.resume();
    expect(c.status().error?.message).toMatch(/0\.1\.1.*換回/);
    await c.check({ manual: false });
    expect(c.status().error?.message).toMatch(/換回/);
    expect(c.status().available?.version).toBe('0.1.1');
    const again = make();
    again.resume();
    expect(again.status().error).toBeNull();
  });
  it('沒有更新紀錄：什麼都不做', () => {
    const c = make();
    c.resume();
    c.confirmStarted();
    expect(fs.existsSync(path.join(work(), STARTED_OK_FILE))).toBe(false);
  });
});
