// 移除精靈（uninstall-mac.sh／移除-Mac.command）。
// 每個測試在暫存目錄建一個假的專案資料夾與假 HOME，PATH 前面放假的 brew／tailscale／curl／ps／lsof，
// 不會碰到這台 Mac 真的 ~/Applications、~/Library、~/.zprofile 或 Homebrew。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DIR = import.meta.dirname;
const REPO = path.resolve(DIR, '../..');
const BASH = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash';
/** 安裝包版目前的名稱（2026-12-07 改名） */
const APP = 'CycleEagleEye.app';
/** 原始碼版啟動器目前的名稱（2026-12-07 改名） */
const DEV_APP = 'CycleEagleEye Dev.app';
/** 2026-12-07 改名前的啟動器名稱（當時也是安裝包版的名稱） */
const OLD_APP = "Cycle God's Eye.app";
/** 2026-12-07 改名前的 (Dev) 啟動器名稱 */
const OLD_DEV_APP = "Cycle God's Eye (Dev).app";
const ZLINE = 'eval "$(/opt/homebrew/bin/brew shellenv)"';

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-uninstall-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeExe(p: string, body: string) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `#!/bin/bash\n${body}\n`);
  fs.chmodSync(p, 0o755);
  return p;
}

function write(p: string, text: string) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

function makeOurApp(appPath: string, bundleId = 'com.cycleeagleeye.launcher') {
  write(
    path.join(appPath, 'Contents/Info.plist'),
    `<plist><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>\n`,
  );
}

const PKG_UD = 'Library/Application Support/CycleEagleEye';

interface Opts {
  manifest?: boolean;
  /** 已安裝的 brew 套件 */
  brewState?: string[];
  funnelOnPort?: number | null;
  desktopRunning?: boolean;
  /** /Applications 裡的是 .dmg 安裝包版（bundle id com.cycleeagleeye.desktop），userData 裡有 .env 與 data/ */
  packaged?: boolean;
  /** 安裝包版還開著（ps 看得到 .app 裡的執行檔） */
  packagedRunning?: boolean;
}

/** 建一個完整的假環境，回傳路徑與執行函式 */
function setup(name: string, opts: Opts = {}) {
  const base = path.join(tmp, name);
  const home = path.join(base, 'home');
  const proj = path.join(base, 'projects', 'god-eye-rider');
  const bin = path.join(base, 'bin');
  const log = path.join(base, 'calls.log');
  const brewState = path.join(base, 'brew-state');
  const sysApps = path.join(base, 'SysApplications');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(log, '');
  fs.writeFileSync(brewState, (opts.brewState ?? []).map((n) => `${n}\n`).join(''));

  // 假專案：真的腳本＋假資料
  for (const f of ['lib.sh', 'uninstall-mac.sh']) {
    fs.mkdirSync(path.join(proj, 'scripts/install'), { recursive: true });
    fs.copyFileSync(path.join(DIR, f), path.join(proj, 'scripts/install', f));
  }
  fs.copyFileSync(path.join(REPO, '移除-Mac.command'), path.join(proj, '移除-Mac.command'));
  fs.chmodSync(path.join(proj, '移除-Mac.command'), 0o755);
  write(path.join(proj, 'package.json'), '{\n  "name": "cycle-eagle-eye",\n  "private": true\n}\n');
  write(path.join(proj, '.env'), 'PORT=3399\nADMIN_PASSCODE=secret\n');
  write(path.join(proj, 'data/cgel.sqlite'), 'sqlite');
  write(path.join(proj, 'data/recap/videos/ride.mp4'), 'mp4');
  write(path.join(proj, 'node_modules/x/index.js'), '');

  // 已安裝的東西
  makeOurApp(path.join(sysApps, APP), opts.packaged ? 'com.cycleeagleeye.desktop' : undefined);
  write(path.join(home, PKG_UD, 'window-state.json'), '{}');
  if (opts.packaged) {
    write(path.join(home, PKG_UD, '.env'), 'PORT=3388\nADMIN_PASSCODE=pkgsecret\n');
    write(path.join(home, PKG_UD, 'data/cgel.sqlite'), 'pkg-sqlite');
    write(path.join(home, PKG_UD, 'data/logs/server.log'), 'log');
    write(path.join(home, PKG_UD, 'data/brouter/segments4/E120_N25.rd5'), 'rd5');
    write(path.join(home, 'Library/Application Support/CycleEagleEye Dev/window-state.json'), '{}');
    write(path.join(home, 'Library/Preferences/com.cycleeagleeye.desktop.dev.plist'), 'plist');
  }
  write(path.join(home, 'Library/Logs/CycleEagleEye/main.log'), 'log');
  write(path.join(home, '.zprofile'), `export A=1\n\n${ZLINE}\nexport B=2\n`);
  write(path.join(home, 'Library/Other App/keep.txt'), 'keep');

  if (opts.manifest !== false) {
    write(
      path.join(proj, 'data/install-manifest.txt'),
      [
        '# CycleEagleEye 安裝紀錄',
        'installed_at\t2026-12-05 10:00:00',
        `project\t${proj}`,
        'homebrew\t/opt/homebrew',
        `zprofile_line\t${ZLINE}`,
        'formula\tnode',
        'formula\topenjdk@21',
        'cask\ttailscale-app',
        `app\t${path.join(sysApps, APP)}`,
        '',
      ].join('\n'),
    );
  }

  // 假指令
  const brew = writeExe(
    path.join(bin, 'brew'),
    `echo "brew $*" >> "${log}"
name="\${@: -1}"
case "$1" in
  list) grep -qxF "$name" "${brewState}" ;;
  uninstall) grep -vxF "$name" "${brewState}" > "${brewState}.new"; mv "${brewState}.new" "${brewState}" ;;
  shellenv) ;;
esac`,
  );
  const funnelJson =
    opts.funnelOnPort == null
      ? '{}'
      : JSON.stringify({
          TCP: { '443': { HTTPS: true } },
          Web: { 'mac.tail1.ts.net:443': { Handlers: { '/': { Proxy: `http://127.0.0.1:${opts.funnelOnPort}` } } } },
          AllowFunnel: { 'mac.tail1.ts.net:443': true },
        });
  const tailscale = writeExe(
    path.join(bin, 'tailscale'),
    `echo "tailscale $*" >> "${log}"
if [ "$1 $2" = "funnel status" ]; then echo '${funnelJson}'; fi`,
  );
  // Homebrew 官方移除指令會 curl 下載 uninstall.sh：假的 curl 回傳一段「刪掉假 brew」的腳本
  writeExe(path.join(bin, 'curl'), `echo "curl $*" >> "${log}"\necho 'echo HOMEBREW-UNINSTALL >> "${log}"; rm -f "${brew}"'`);
  // 真的 lsof 找不到人在聽時回傳 1
  writeExe(path.join(bin, 'lsof'), `echo "lsof $*" >> "${log}"; exit 1`);
  writeExe(
    path.join(bin, 'ps'),
    opts.desktopRunning
      ? `echo "  4242 ${proj}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron ${proj}/apps/desktop/dist/bootstrap.js"`
      : opts.packagedRunning
        ? `echo "  5151 ${sysApps}/${APP}/Contents/MacOS/CycleEagleEye"; echo "  5152 ${sysApps}/${APP}/Contents/Resources/jre/bin/java -Xmx512M"`
        : 'true',
  );
  writeExe(path.join(bin, 'osascript'), `echo "osascript $*" >> "${log}"; exit 1`);

  const env = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    TMPDIR: path.join(base, 'tmp'),
    LC_ALL: 'en_US.UTF-8',
    NO_COLOR: '1',
    CGEL_SYSTEM_APPS_DIR: sysApps,
    CGEL_USER_APPS_DIR: path.join(home, 'Applications'),
    CGEL_BREW_CANDIDATES: brew,
    CGEL_TAILSCALE_CLI: tailscale,
    CGEL_OSASCRIPT: '',
    CGEL_UNINSTALL_LOG: path.join(base, 'uninstall.log'),
  };
  fs.mkdirSync(env.TMPDIR, { recursive: true });

  function run(args: string[], answers?: string[], extraEnv: Record<string, string> = {}) {
    const r = spawnSync(BASH, [path.join(proj, '移除-Mac.command'), ...args], {
      encoding: 'utf8',
      env: { ...env, ...(answers ? { CGEL_READ_STDIN: '1' } : {}), ...extraEnv },
      input: answers ? answers.map((a) => `${a}\n`).join('') : '',
    });
    return { status: r.status, out: r.stdout + r.stderr, calls: fs.readFileSync(log, 'utf8') };
  }

  return { base, home, proj, bin, sysApps, brewState, run };
}

/** 列出資料夾底下所有檔案（相對路徑），用來確認預覽模式什麼都沒動 */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${path.relative(dir, p)}:${fs.readFileSync(p, 'utf8').length}`);
    }
  };
  walk(dir);
  return out.sort();
}

describe('移除-Mac.command --dry-run', () => {
  it('只列出會做什麼，什麼都不刪、不備份、不呼叫 brew uninstall', () => {
    const t = setup('dry', { brewState: ['node', 'openjdk@21', 'tailscale-app'], funnelOnPort: 3399 });
    const before = snapshot(t.base);
    const r = t.run(['--dry-run']);
    expect(r.status).toBe(0);
    expect(r.out).toContain('預覽模式');
    expect(r.out).toContain(`[預覽] 會執行：${t.bin}/tailscale funnel --https=443 off`);
    expect(r.out).toContain(`[預覽] 會移到垃圾桶：${t.sysApps}/${APP}`);
    expect(r.out).toContain('Library/Application Support/CycleEagleEye');
    expect(r.out).toContain(`[預覽] 輸入 y 的話會執行：${t.bin}/brew uninstall node`);
    expect(r.out).toContain(`[預覽] 輸入 y 的話會執行：${t.bin}/brew uninstall --cask tailscale-app`);
    expect(r.out).toContain('[預覽] 輸入 y 的話會執行：/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/uninstall.sh)"');
    expect(r.out).toContain(`[預覽] 輸入 y 的話會執行：從 ~/.zprofile 刪掉這一行（先備份成 ~/.zprofile.cgel-backup-<時間>）：${ZLINE}`);
    expect(r.out).toContain(`[預覽] 會移到垃圾桶：${t.proj}`);
    expect(r.out).toContain('什麼都沒有刪');
    expect(r.calls).not.toMatch(/brew uninstall|funnel --https=443 off|HOMEBREW-UNINSTALL|curl/);
    // 暫存的腳本複本結束時會清掉；其他檔案一個都不變
    const after = snapshot(t.base).filter((p) => !p.startsWith('calls.log') && !p.startsWith('uninstall.log'));
    expect(after).toEqual(before.filter((p) => !p.startsWith('calls.log')));
    expect(fs.readdirSync(path.join(t.base, 'tmp'))).toEqual([]);
  });
});

describe('有安裝紀錄的移除流程', () => {
  it('逐步移除：關 Funnel、備份、程式圖示、使用者資料、選擇的 brew 套件、Homebrew 與 .zprofile 那一行、專案資料夾移到垃圾桶', () => {
    const t = setup('full', { brewState: ['node', 'openjdk@21', 'tailscale-app'], funnelOnPort: 3399 });
    const r = t.run([], [
      '', // 1 Funnel
      '', // 2 備份
      '', // 3 程式圖示
      '', // 4 使用者資料
      'y', // 5 node
      '', // 5 openjdk@21 保留
      '', // 5 tailscale-app 保留
      'y', // 6 Homebrew
      '', // 7 專案資料夾
    ]);
    expect(r.status, r.out).toBe(0);
    // 1：只關 Funnel，不登出
    expect(r.calls).toContain('tailscale funnel --https=443 off');
    expect(r.calls).not.toMatch(/tailscale (logout|down)/);
    // 2：備份 zip 在「下載」，含 .env、sqlite、影片
    const zips = fs.readdirSync(path.join(t.home, 'Downloads'));
    expect(zips).toHaveLength(1);
    const list = spawnSync('unzip', ['-l', path.join(t.home, 'Downloads', zips[0]!)], { encoding: 'utf8' }).stdout;
    expect(list).toContain('.env');
    expect(list).toContain('data/cgel.sqlite');
    expect(list).toContain('data/recap/videos/ride.mp4');
    // 3、4：移到垃圾桶
    const trash = path.join(t.home, '.Trash');
    expect(fs.existsSync(path.join(t.sysApps, APP))).toBe(false);
    expect(fs.existsSync(path.join(trash, APP, 'Contents/Info.plist'))).toBe(true);
    expect(fs.existsSync(path.join(t.home, 'Library/Application Support/CycleEagleEye'))).toBe(false);
    expect(fs.existsSync(path.join(trash, 'CycleEagleEye'))).toBe(true);
    expect(fs.existsSync(path.join(t.home, 'Library/Other App/keep.txt'))).toBe(true);
    // 5：只移除選了 y 的
    expect(r.calls).toContain('brew uninstall node');
    expect(r.calls).not.toContain('brew uninstall openjdk@21');
    expect(r.calls).not.toMatch(/brew uninstall --cask tailscale-app/);
    // 6：官方移除指令、.zprofile 只刪那一行並備份
    expect(r.calls).toContain('curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/uninstall.sh');
    expect(r.calls).toContain('HOMEBREW-UNINSTALL');
    expect(fs.readFileSync(path.join(t.home, '.zprofile'), 'utf8')).toBe('export A=1\n\nexport B=2\n');
    const backups = fs.readdirSync(t.home).filter((f) => f.startsWith('.zprofile.cgel-backup-'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(t.home, backups[0]!), 'utf8')).toContain(ZLINE);
    // 7：專案資料夾在垃圾桶，不是被 rm 掉
    expect(fs.existsSync(t.proj)).toBe(false);
    expect(fs.readFileSync(path.join(trash, 'god-eye-rider/.env'), 'utf8')).toContain('ADMIN_PASSCODE');
    expect(fs.existsSync(path.join(trash, 'god-eye-rider/data/install-manifest.txt'))).toBe(true);
    // 結尾摘要與提醒
    expect(r.out).toContain('已移除');
    expect(r.out).toContain('保留：');
    expect(r.out).toContain('brew 套件 openjdk@21');
    expect(r.out).toContain('login.tailscale.com');
    expect(r.out).toContain('Strava');
    expect(r.out).toContain('（可以關掉這個視窗了）');
  });

  it('--yes：系統工具全部保留，Homebrew 不動，.zprofile 不動', () => {
    const t = setup('yes', { brewState: ['node', 'openjdk@21', 'tailscale-app'] });
    const r = t.run(['--yes']);
    expect(r.status, r.out).toBe(0);
    expect(r.calls).not.toMatch(/brew uninstall|curl|HOMEBREW-UNINSTALL/);
    expect(fs.readFileSync(path.join(t.home, '.zprofile'), 'utf8')).toContain(ZLINE);
    expect(fs.readdirSync(path.join(t.home, 'Downloads'))).toHaveLength(1);
    expect(fs.existsSync(t.proj)).toBe(false);
    expect(fs.existsSync(path.join(t.home, '.Trash/god-eye-rider/package.json'))).toBe(true);
  });

  it('Funnel 轉到別的埠（不是本程式開的）就不關', () => {
    const t = setup('funnel-other', { funnelOnPort: 8080 });
    const r = t.run(['--yes']);
    expect(r.calls).toContain('tailscale funnel status --json');
    expect(r.calls).not.toContain('funnel --https=443 off');
    expect(r.out).toContain('沒有開著轉到本程式（埠 3399）的對外網址');
  });

  it('跳過專案資料夾那一步就不動它', () => {
    const t = setup('skip-proj', {});
    // 2 備份、3 圖示、4 使用者資料、6 Homebrew（保留）、7 專案資料夾（s）；第 1、5 步沒東西不會問
    const r = t.run([], ['', '', '', '', 's']);
    expect(r.status, r.out).toBe(0);
    expect(fs.existsSync(path.join(t.proj, '.env'))).toBe(true);
    expect(r.out).toContain(`專案資料夾 ${t.proj}`);
  });
});

describe('沒有安裝紀錄（舊版安裝）', () => {
  it('系統工具一律保留，只提示自己移除的指令；程式圖示與專案資料夾照常移除', () => {
    const t = setup('no-manifest', { manifest: false, brewState: ['node', 'openjdk@21', 'tailscale-app'] });
    // 沒有紀錄時程式圖示要從預設位置找
    makeOurApp(path.join(t.home, 'Applications', APP));
    const r = t.run([], ['', '', '', '', '']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('沒有安裝紀錄');
    expect(r.out).toContain('brew uninstall node');
    expect(r.out).toContain('brew uninstall --cask tailscale-app');
    expect(r.out).toContain('沒有安裝紀錄，Homebrew 保留');
    expect(r.calls).not.toMatch(/brew uninstall|curl/);
    expect(fs.readFileSync(path.join(t.home, '.zprofile'), 'utf8')).toContain(ZLINE);
    expect(fs.existsSync(path.join(t.home, 'Applications', APP))).toBe(false);
    expect(fs.existsSync(path.join(t.sysApps, APP))).toBe(false);
    expect(fs.existsSync(path.join(t.home, '.Trash/god-eye-rider/.env'))).toBe(true);
  });

  it('改名後：新名稱的 Dev 啟動器、舊名稱的啟動器與安裝包版都認得，分別標示', () => {
    const t = setup('dev-name', { manifest: false });
    // setup 放在 /Applications 的是啟動器；換成安裝包版，另外放舊名稱的 (Dev) 啟動器（舊位置）
    fs.rmSync(path.join(t.sysApps, APP), { recursive: true });
    makeOurApp(path.join(t.sysApps, APP), 'com.cycleeagleeye.desktop');
    makeOurApp(path.join(t.home, 'Applications', DEV_APP));
    makeOurApp(path.join(t.home, 'Applications', OLD_DEV_APP), 'com.cyclegodseye.launcher');
    const dry = t.run(['--dry-run']);
    expect(dry.status, dry.out).toBe(0);
    expect(dry.out).toContain(`[預覽] 會移到垃圾桶：${path.join(t.home, 'Applications', DEV_APP)}`);
    expect(dry.out).toContain(`[預覽] 會移到垃圾桶：${path.join(t.home, 'Applications', OLD_DEV_APP)}`);
    expect(dry.out).toContain(`[預覽] 會移到垃圾桶：${path.join(t.sysApps, APP)}`);
    expect(dry.out).toMatch(/CycleEagleEye Dev\.app[^\n]*\n[^\n]*啟動器/);
    expect(dry.out).toMatch(/Cycle God's Eye \(Dev\)\.app[^\n]*\n[^\n]*啟動器/);
    expect(dry.out).toMatch(/SysApplications\/CycleEagleEye\.app[^\n]*\n[^\n]*安裝包版/);
    const r = t.run(['--yes']);
    expect(r.status, r.out).toBe(0);
    expect(fs.existsSync(path.join(t.home, 'Applications', DEV_APP))).toBe(false);
    expect(fs.existsSync(path.join(t.home, 'Applications', OLD_DEV_APP))).toBe(false);
    expect(fs.existsSync(path.join(t.sysApps, APP))).toBe(false);
    expect(fs.existsSync(path.join(t.home, '.Trash', DEV_APP, 'Contents/Info.plist'))).toBe(true);
    expect(fs.existsSync(path.join(t.home, '.Trash', OLD_DEV_APP, 'Contents/Info.plist'))).toBe(true);
  });

  it('找不到任何程式圖示時，訊息列出找過的名稱', () => {
    const t = setup('no-apps', { manifest: false });
    fs.rmSync(path.join(t.sysApps, APP), { recursive: true });
    const r = t.run(['--dry-run']);
    expect(r.out).toContain(`找不到「${DEV_APP}」或「${APP}」，略過`);
  });

  it('不是本程式建立的同名 App 不動', () => {
    const t = setup('foreign-app', { manifest: false });
    const foreign = path.join(t.home, 'Applications', APP);
    write(path.join(foreign, 'Contents/Info.plist'), '<string>com.example.other</string>');
    const r = t.run(['--yes']);
    expect(r.out).toContain('不是本程式建立的');
    expect(fs.existsSync(path.join(foreign, 'Contents/Info.plist'))).toBe(true);
  });
});

describe('程式還開著', () => {
  it('--yes 時說明要先從選單列結束，什麼都不刪，也不殺程序', () => {
    const t = setup('running', { desktopRunning: true });
    const r = t.run(['--yes']);
    expect(r.status).toBe(1);
    expect(r.out).toContain('PID 4242');
    expect(r.out).toContain('選單列');
    expect(r.out).toContain('什麼都沒有移除');
    expect(r.calls).not.toMatch(/kill/);
    expect(fs.existsSync(path.join(t.sysApps, APP))).toBe(true);
    expect(fs.existsSync(path.join(t.proj, '.env'))).toBe(true);
  });

  it('互動時輸入 q 離開，什麼都不刪', () => {
    const t = setup('running-q', { desktopRunning: true });
    const r = t.run([], ['q']);
    expect(r.status).toBe(1);
    expect(fs.existsSync(path.join(t.proj, '.env'))).toBe(true);
    expect(fs.existsSync(path.join(t.home, 'Downloads'))).toBe(false);
  });
});

describe('安裝包版（.dmg）', () => {
  it('認得 bundle id com.cycleeagleeye.desktop 的 App，備份 userData 的 .env 與 DB，再把 userData（含路網、log）移到垃圾桶', () => {
    const t = setup('packaged', { packaged: true });
    const r = t.run(['--yes']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('安裝包版（.dmg 裝的，程式本體');
    expect(r.out).toContain('裡面有安裝包版的設定檔 .env');
    expect(r.out).toContain('台灣路網（brouter）');
    // 備份 zip：專案的與安裝包版的都在同一個 zip，路網與 log 不備份
    const zips = fs.readdirSync(path.join(t.home, 'Downloads'));
    expect(zips).toHaveLength(1);
    const list = spawnSync('unzip', ['-l', path.join(t.home, 'Downloads', zips[0]!)], { encoding: 'utf8' }).stdout;
    expect(list).toContain('data/cgel.sqlite');
    expect(list).toContain('CycleEagleEye/.env');
    expect(list).toContain('CycleEagleEye/data/cgel.sqlite');
    expect(list).not.toContain('.rd5');
    expect(list).not.toContain('server.log');
    const unzipped = spawnSync('unzip', ['-p', path.join(t.home, 'Downloads', zips[0]!), 'CycleEagleEye/.env'], {
      encoding: 'utf8',
    }).stdout;
    expect(unzipped).toContain('pkgsecret');
    // App 與 userData（安裝包版與開發版）都在垃圾桶
    const trash = path.join(t.home, '.Trash');
    expect(fs.existsSync(path.join(t.sysApps, APP))).toBe(false);
    expect(fs.existsSync(path.join(trash, APP, 'Contents/Info.plist'))).toBe(true);
    expect(fs.existsSync(path.join(t.home, PKG_UD))).toBe(false);
    expect(fs.existsSync(path.join(trash, 'CycleEagleEye/data/brouter/segments4/E120_N25.rd5'))).toBe(true);
    expect(fs.existsSync(path.join(t.home, 'Library/Application Support/CycleEagleEye Dev'))).toBe(false);
    expect(fs.existsSync(path.join(t.home, 'Library/Preferences/com.cycleeagleeye.desktop.dev.plist'))).toBe(false);
    expect(fs.existsSync(path.join(t.home, 'Library/Other App/keep.txt'))).toBe(true);
  });

  it('預覽模式列出安裝包版的路徑，什麼都不動', () => {
    const t = setup('packaged-dry', { packaged: true });
    const before = snapshot(t.home);
    const r = t.run(['--dry-run']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`[預覽] 會移到垃圾桶：${t.sysApps}/${APP}`);
    expect(r.out).toContain(`[預覽] 會移到垃圾桶：${path.join(t.home, PKG_UD)}`);
    expect(r.out).toContain('CycleEagleEye Dev');
    expect(snapshot(t.home)).toEqual(before);
  });

  it('安裝包版還開著：說明要先結束，什麼都不刪', () => {
    const t = setup('packaged-running', { packaged: true, packagedRunning: true });
    const r = t.run(['--yes']);
    expect(r.status).toBe(1);
    expect(r.out).toContain('PID 5151 5152');
    expect(r.out).toContain('什麼都沒有移除');
    expect(fs.existsSync(path.join(t.home, PKG_UD, '.env'))).toBe(true);
    // 安裝包版的埠（userData 的 .env 寫 3388）也會檢查
    expect(r.calls).toContain('lsof -nP -t -iTCP:3388 -sTCP:LISTEN');
  });

  it('改名前裝的安裝包版：舊名稱 App、舊 bundle id 的偏好設定、舊名稱 userData 都清得掉，備份從舊名稱資料夾取', () => {
    const t = setup('legacy-pkg', { manifest: false });
    // setup 放在 /Applications 的是新名稱啟動器；換成舊名稱的安裝包版（改名前的 bundle id），userData 換成舊名稱
    fs.rmSync(path.join(t.sysApps, APP), { recursive: true });
    fs.rmSync(path.join(t.home, PKG_UD), { recursive: true, force: true });
    makeOurApp(path.join(t.sysApps, OLD_APP), 'com.cyclegodseye.desktop');
    const oldUD = path.join(t.home, "Library/Application Support/Cycle God's Eye Live");
    write(path.join(oldUD, '.env'), 'PORT=3388\nADMIN_PASSCODE=oldsecret\n');
    write(path.join(oldUD, 'data/cgel.sqlite'), 'old-sqlite');
    write(path.join(t.home, 'Library/Preferences/com.cyclegodseye.desktop.plist'), 'plist');
    const r = t.run(['--yes']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('安裝包版（.dmg 裝的，程式本體');
    // 備份 zip 從舊名稱的 userData 取
    const zips = fs.readdirSync(path.join(t.home, 'Downloads'));
    expect(zips).toHaveLength(1);
    const list = spawnSync('unzip', ['-l', path.join(t.home, 'Downloads', zips[0]!)], { encoding: 'utf8' }).stdout;
    expect(list).toContain("Cycle God's Eye Live/.env");
    expect(list).toContain("Cycle God's Eye Live/data/cgel.sqlite");
    // App、userData、偏好設定都移到垃圾桶
    const trash = path.join(t.home, '.Trash');
    expect(fs.existsSync(path.join(t.sysApps, OLD_APP))).toBe(false);
    expect(fs.existsSync(path.join(trash, OLD_APP, 'Contents/Info.plist'))).toBe(true);
    expect(fs.existsSync(oldUD)).toBe(false);
    expect(fs.existsSync(path.join(trash, "Cycle God's Eye Live/data/cgel.sqlite"))).toBe(true);
    expect(fs.existsSync(path.join(t.home, 'Library/Preferences/com.cyclegodseye.desktop.plist'))).toBe(false);
  });
});

describe('lib.sh 的移除輔助函式', () => {
  function sh(script: string, env: Record<string, string> = {}) {
    const r = spawnSync(BASH, ['-c', `set -u; source "${path.join(DIR, 'lib.sh')}"; ${script}`], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: tmp, LC_ALL: 'en_US.UTF-8', ...env },
    });
    return { status: r.status, out: r.stdout };
  }

  it('cgel_remove_line_from_file 只刪完全相同的那一行，先備份', () => {
    const f = path.join(tmp, 'zp/.zprofile');
    const text = `# mine\n${ZLINE} # 我自己加的註解\n${ZLINE}\nexport PATH=/x:$PATH\n`;
    write(f, text);
    const r = sh(`cgel_remove_line_from_file "${f}" '${ZLINE}'`);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(f, 'utf8')).toBe(`# mine\n${ZLINE} # 我自己加的註解\nexport PATH=/x:$PATH\n`);
    expect(fs.readFileSync(r.out.trim(), 'utf8')).toBe(text);
    // 沒有那一行：回傳 1、不建備份
    expect(sh(`cgel_remove_line_from_file "${f}" '${ZLINE}'`).status).toBe(1);
    expect(fs.readdirSync(path.dirname(f)).filter((n) => n.includes('cgel-backup'))).toHaveLength(1);
  });

  it('cgel_funnel_serves_port', () => {
    const on = JSON.stringify({
      Web: { 'a.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3300' } } } },
      AllowFunnel: { 'a.ts.net:443': true },
    });
    const pretty = JSON.stringify(JSON.parse(on), null, 2);
    expect(sh(`cgel_funnel_serves_port '${on}' 3300`).status).toBe(0);
    expect(sh(`cgel_funnel_serves_port '${pretty}' 3300`).status).toBe(0);
    expect(sh(`cgel_funnel_serves_port '${on}' 33000`).status).toBe(1);
    expect(sh(`cgel_funnel_serves_port '${on.replace(/,"AllowFunnel".*\}$/, '}')}' 3300`).status).toBe(1);
    expect(sh(`cgel_funnel_serves_port '' 3300`).status).toBe(1);
  });

  it('cgel_trash 不用 Finder 時 mv 到 ~/.Trash，同名不覆蓋', () => {
    const home = path.join(tmp, 'trash-home');
    const a = path.join(tmp, 'trash-src/a');
    write(path.join(a, 'f.txt'), '1');
    expect(sh(`cgel_trash "${a}"`, { HOME: home, CGEL_OSASCRIPT: '' }).status).toBe(0);
    write(path.join(a, 'f.txt'), '2');
    expect(sh(`cgel_trash "${a}"`, { HOME: home, CGEL_OSASCRIPT: '' }).status).toBe(0);
    const names = fs.readdirSync(path.join(home, '.Trash'));
    expect(names).toHaveLength(2);
    expect(fs.existsSync(a)).toBe(false);
  });
});
