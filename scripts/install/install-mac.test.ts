// 安裝精靈的安裝紀錄（manifest）、硬碟格式檢查、程式圖示位置。
// 全部在暫存目錄用假 HOME 與假的 brew／df／mount 測，不會安裝任何東西。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DIR = import.meta.dirname;
const LIB = path.join(DIR, 'lib.sh');
const INSTALL = path.join(DIR, 'install-mac.sh');
const BASH = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash';

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-install-mac-'));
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

/** 假 brew：已安裝的清單放在 $FAKE_BREW_STATE（一行一個），每次呼叫記到 $FAKE_BREW_LOG。 */
function fakeBrew(dir: string) {
  return writeExe(
    path.join(dir, 'brew'),
    `echo "$*" >> "$FAKE_BREW_LOG"
name="\${@: -1}"
case "$1" in
  list) grep -qxF "$name" "$FAKE_BREW_STATE" 2>/dev/null ;;
  install) echo "$name" >> "$FAKE_BREW_STATE" ;;
  uninstall) grep -vxF "$name" "$FAKE_BREW_STATE" > "$FAKE_BREW_STATE.new"; mv "$FAKE_BREW_STATE.new" "$FAKE_BREW_STATE" ;;
esac`,
  );
}

function sh(script: string, env: Record<string, string> = {}) {
  const r = spawnSync(BASH, ['-c', `set -u; source "$CGEL_LIB_UNDER_TEST"; ${script}`], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: tmp, LC_ALL: 'en_US.UTF-8', ...env, CGEL_LIB_UNDER_TEST: LIB },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe('安裝紀錄（manifest）', () => {
  it('第一次寫入時加上標頭、時間，同一行不重複寫', () => {
    const file = path.join(tmp, 'm1/data/install-manifest.txt');
    const r = sh(
      'cgel_manifest_add project /x/repo; cgel_manifest_add formula node; cgel_manifest_add formula node; cgel_manifest_add app /Applications/x.app',
      { CGEL_MANIFEST: file },
    );
    expect(r.status).toBe(0);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toMatch(/^# /);
    expect(text).toMatch(/^installed_at\t\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/m);
    expect(text.match(/^formula\tnode$/gm)).toHaveLength(1);
    expect(text).toContain('project\t/x/repo\n');
  });

  it('安裝精靈裡第一次寫入時順便記下專案資料夾（ROOT）', () => {
    const file = path.join(tmp, 'm1b/install-manifest.txt');
    sh('ROOT="/x/my repo"; cgel_manifest_add formula node', { CGEL_MANIFEST: file });
    expect(sh('cgel_manifest_get project', { CGEL_MANIFEST: file }).out).toBe('/x/my repo\n');
  });

  it('值可以含空白與引號，讀回來一字不差', () => {
    const file = path.join(tmp, 'm2/install-manifest.txt');
    const line = 'eval "$(/opt/homebrew/bin/brew shellenv)"';
    const app = "/Applications/It's a Test.app";
    sh(`cgel_manifest_add zprofile_line '${line.replace(/'/g, "'\\''")}'; cgel_manifest_add app "${app}"`, { CGEL_MANIFEST: file });
    expect(sh('cgel_manifest_get zprofile_line', { CGEL_MANIFEST: file }).out).toBe(`${line}\n`);
    expect(sh('cgel_manifest_get app', { CGEL_MANIFEST: file }).out).toBe(`${app}\n`);
    expect(sh('cgel_manifest_get formula', { CGEL_MANIFEST: file }).out).toBe('');
  });

  it('沒有紀錄檔時 cgel_manifest_get 回傳 1', () => {
    expect(sh('cgel_manifest_get formula', { CGEL_MANIFEST: path.join(tmp, 'none.txt') }).status).toBe(1);
  });

  it('預覽模式不寫紀錄', () => {
    const file = path.join(tmp, 'm3/install-manifest.txt');
    sh('cgel_manifest_add formula node', { CGEL_MANIFEST: file, CGEL_DRY_RUN: '1' });
    expect(fs.existsSync(file)).toBe(false);
  });

  it('cgel_manifest_remove 只刪那一行', () => {
    const file = path.join(tmp, 'm4/install-manifest.txt');
    sh('cgel_manifest_add formula node; cgel_manifest_add formula openjdk@21; cgel_manifest_remove formula node', { CGEL_MANIFEST: file });
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('formula\tnode');
    expect(text).toContain('formula\topenjdk@21');
  });

  it('brew install：新裝的會記，原本就有的不記', () => {
    const bin = path.join(tmp, 'brew-bin');
    const brew = fakeBrew(bin);
    const state = path.join(tmp, 'brew-state');
    const log = path.join(tmp, 'brew.log');
    fs.writeFileSync(state, 'openjdk@21\n');
    const file = path.join(tmp, 'm5/install-manifest.txt');
    const env = { CGEL_MANIFEST: file, FAKE_BREW_STATE: state, FAKE_BREW_LOG: log };
    const r = sh(
      `cgel_brew_install_tracked "${brew}" formula node && cgel_brew_install_tracked "${brew}" formula openjdk@21 && cgel_brew_install_tracked "${brew}" cask tailscale-app`,
      env,
    );
    expect(r.status).toBe(0);
    expect(sh('cgel_manifest_get formula', env).out).toBe('node\n');
    expect(sh('cgel_manifest_get cask', env).out).toBe('tailscale-app\n');
    const calls = fs.readFileSync(log, 'utf8');
    expect(calls).toContain('install node');
    expect(calls).toContain('install --cask tailscale-app');
    expect(calls).toContain('list --cask --versions tailscale-app');
  });

  it('brew install 失敗時不記', () => {
    const brew = writeExe(path.join(tmp, 'brew-fail/brew'), 'case "$1" in list) exit 1 ;; *) exit 3 ;; esac');
    const file = path.join(tmp, 'm6/install-manifest.txt');
    const r = sh(`cgel_brew_install_tracked "${brew}" formula node`, { CGEL_MANIFEST: file });
    expect(r.status).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('install-mac.sh 的每個 brew install 都經過記錄函式（直接 brew install 不會被記到）', () => {
    const src = fs.readFileSync(INSTALL, 'utf8');
    expect(src).not.toMatch(/cgel_run "\$BREW" install/);
    for (const [kind, name] of [
      ['formula', 'node'],
      ['formula', 'openjdk@21'],
      ['cask', 'tailscale-app'],
      ['formula', 'osmium-tool'],
    ]) {
      expect(src).toContain(`cgel_brew_install_tracked "$BREW" ${kind} ${name}`);
    }
    expect(src).toContain('cgel_manifest_add homebrew');
    expect(src).toContain('cgel_manifest_add zprofile_line');
    expect(src).toContain('cgel_manifest_add app');
  });
});

describe('程式圖示位置', () => {
  it('/Applications 可寫入就放那裡，不行就退回 ~/Applications', () => {
    const sys = path.join(tmp, 'sys-apps');
    const user = path.join(tmp, 'home/Applications');
    fs.mkdirSync(sys, { recursive: true });
    const env = { CGEL_SYSTEM_APPS_DIR: sys, CGEL_USER_APPS_DIR: user };
    expect(sh('cgel_pick_app_dir', env).out.trim()).toBe(sys);
    fs.chmodSync(sys, 0o555);
    try {
      expect(sh('cgel_pick_app_dir', env).out.trim()).toBe(user);
    } finally {
      fs.chmodSync(sys, 0o755);
    }
    expect(sh('cgel_pick_app_dir', { ...env, CGEL_SYSTEM_APPS_DIR: path.join(tmp, 'no-such') }).out.trim()).toBe(user);
  });
});

describe('改名：舊名稱的啟動器', () => {
  const DEV = 'CycleEagleEye Dev.app';
  /** 2026-12-07 改名前的啟動器名稱（當時和安裝包版同名） */
  const OLD = "Cycle God's Eye.app";
  /** 2026-12-07 改名前的 (Dev) 啟動器名稱 */
  const OLD_DEV = "Cycle God's Eye (Dev).app";
  function put(app: string, bundleId: string) {
    fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), `<plist><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>\n`);
  }
  function layout(name: string) {
    const base = path.join(tmp, name);
    const home = path.join(base, 'home');
    const sys = path.join(base, 'sys');
    const user = path.join(home, 'Applications');
    put(path.join(sys, DEV), 'com.cycleeagleeye.launcher'); // 目前的（不列）
    put(path.join(sys, OLD), 'com.cyclegodseye.launcher'); // 改名前的啟動器
    put(path.join(user, OLD_DEV), 'com.cyclegodseye.launcher'); // 改名前的 (Dev) 啟動器（舊位置）
    put(path.join(user, OLD), 'com.cyclegodseye.desktop'); // 安裝包版（不列）
    put(path.join(user, DEV), 'com.example.other'); // 別人的同名 App（不列）
    const env = { HOME: home, CGEL_SYSTEM_APPS_DIR: sys, CGEL_USER_APPS_DIR: user, CGEL_OSASCRIPT: '' };
    return { home, sys, user, env };
  }

  it('名稱常數：啟動器加 (Dev)，產品名稱（安裝包版）為 CycleEagleEye', () => {
    expect(sh('printf "%s|%s" "$CGEL_DEV_APP_NAME" "$CGEL_APP_NAME"').out).toBe('CycleEagleEye Dev|CycleEagleEye');
  });

  it('cgel_legacy_launchers 只列出 bundle id 是啟動器（新或舊）、而且不是目前這個的 App', () => {
    const t = layout('legacy-list');
    const r = sh(`cgel_legacy_launchers "${path.join(t.sys, DEV)}"`, t.env);
    expect(r.status).toBe(0);
    expect(r.out).toBe(`${path.join(t.sys, OLD)}\n${path.join(t.user, OLD_DEV)}\n`);
    // 安裝包版（舊 bundle id com.cyclegodseye.desktop）與別人的同名 App 不列
    expect(r.out).not.toContain(path.join(t.user, OLD));
    expect(r.out).not.toContain(path.join(t.user, DEV));
  });

  it('cgel_trash_legacy_launchers 移到垃圾桶並告知；預覽模式只列出', () => {
    const t = layout('legacy-trash');
    const dry = sh(`cgel_trash_legacy_launchers "${path.join(t.sys, DEV)}"`, { ...t.env, CGEL_DRY_RUN: '1' });
    expect(dry.out).toContain(`[預覽] 會移到垃圾桶：${path.join(t.sys, OLD)}`);
    expect(dry.out).toContain(`[預覽] 會移到垃圾桶：${path.join(t.user, OLD_DEV)}`);
    expect(fs.existsSync(path.join(t.sys, OLD))).toBe(true);

    const r = sh(`cgel_trash_legacy_launchers "${path.join(t.sys, DEV)}"`, t.env);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`舊的程式圖示還在 ${path.join(t.sys, OLD)}（現在改叫「CycleEagleEye Dev」）`);
    expect(fs.existsSync(path.join(t.sys, OLD))).toBe(false);
    expect(fs.existsSync(path.join(t.home, '.Trash', OLD, 'Contents/Info.plist'))).toBe(true);
    // 其他都沒動
    expect(fs.existsSync(path.join(t.sys, DEV))).toBe(true);
    expect(fs.readFileSync(path.join(t.user, OLD, 'Contents/Info.plist'), 'utf8')).toContain('desktop');
    expect(fs.readFileSync(path.join(t.user, DEV, 'Contents/Info.plist'), 'utf8')).toContain('com.example.other');
    // 沒有舊的就什麼都不說
    expect(sh(`cgel_trash_legacy_launchers "${path.join(t.sys, DEV)}"`, t.env).out).toBe('');
  });

  it('cgel_desktop_pids 認得新舊兩個名稱的啟動器程序', () => {
    const bin = writeExe(
      path.join(tmp, 'ps-launchers/ps'),
      `echo "  111 /bin/bash /Applications/${DEV}/Contents/MacOS/cycle-gods-eye"
echo "  222 /bin/bash /Applications/${OLD}/Contents/MacOS/cycle-gods-eye"
echo "  444 /bin/bash /Applications/${OLD_DEV}/Contents/MacOS/cycle-gods-eye"
echo "  333 /Applications/${OLD}/Contents/MacOS/Cycle God's Eye"`,
    );
    const r = sh('cgel_desktop_pids /nowhere', { PATH: `${path.dirname(bin)}:/usr/bin:/bin` });
    expect(r.out.trim()).toBe('111 222 444');
  });

  it('install-mac.sh 第 10 步用 Dev 名稱、清舊啟動器，還有舊的就不算完成', () => {
    const src = fs.readFileSync(INSTALL, 'utf8');
    expect(src).toContain('APP_PATH="$APP_DIR/$CGEL_DEV_APP_NAME.app"');
    expect(src).toContain('cgel_trash_legacy_launchers "$APP_PATH"');
    expect(src).toMatch(/check_app\(\) \{[^}]*cgel_legacy_launchers "\$APP_PATH"/);
  });
});

describe('硬碟格式', () => {
  it.each([
    ['apfs', 0],
    ['hfs', 0],
    ['exfat', 1],
    ['ExFAT', 1],
    ['msdos', 1],
    ['ntfs', 1],
    ['ufsd_NTFS', 1],
  ])('cgel_fs_supported %s → %i', (t, status) => {
    expect(sh(`cgel_fs_supported "${t}"`).status).toBe(status);
  });

  it('cgel_is_external_path', () => {
    expect(sh('cgel_is_external_path /Volumes/T7/repo').status).toBe(0);
    expect(sh('cgel_is_external_path /Users/a/repo').status).toBe(1);
  });

  /** 假的 df／mount：讓專案資料夾看起來在某個格式的硬碟上 */
  function fakeDisk(name: string, fsType: string, mount: string) {
    const bin = path.join(tmp, `disk-${name}`);
    writeExe(path.join(bin, 'df'), `echo "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/disk9s1 976000000 1000 900000000 1% ${mount}"`);
    writeExe(path.join(bin, 'mount'), `echo "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)"\necho "/dev/disk9s1 on ${mount} (${fsType}, local, nodev, nosuid, noowners)"`);
    return bin;
  }

  it('cgel_fs_info 讀出格式與掛載點（掛載點可含空白）', () => {
    const bin = fakeDisk('info', 'exfat', '/Volumes/My Disk');
    const r = sh('cgel_fs_info /whatever', { PATH: `${bin}:/usr/bin:/bin` });
    expect(r.out).toBe('exfat\t/Volumes/My Disk\n');
  });

  if (process.platform === 'darwin') {
    it('cgel_fs_info 讀得到這台電腦的暫存資料夾', () => {
      expect(sh(`cgel_fs_info "${tmp}"`).out).toMatch(/^\w+\t\//);
    });
  }

  function runInstall(bin: string) {
    // 把腳本複製到內建磁碟的暫存目錄執行，避免 repo 位在 /Volumes/ 外接硬碟時讓 ROOT 被判成外接硬碟
    const baseTmp = os.tmpdir().startsWith('/Volumes/') ? '/tmp' : os.tmpdir();
    const sandbox = fs.mkdtempSync(path.join(baseTmp, 'cgel-install-run-'));
    try {
      const fakeInstallDir = path.join(sandbox, 'repo/scripts/install');
      fs.mkdirSync(fakeInstallDir, { recursive: true });
      const fakeInstall = path.join(fakeInstallDir, 'install-mac.sh');
      fs.copyFileSync(INSTALL, fakeInstall);
      fs.copyFileSync(LIB, path.join(fakeInstallDir, 'lib.sh'));
      const home = path.join(sandbox, `home-${path.basename(bin)}`);
      fs.mkdirSync(home, { recursive: true });
      return spawnSync(BASH, [fakeInstall, '--dry-run'], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          HOME: home,
          LC_ALL: 'en_US.UTF-8',
          CGEL_BREW_CANDIDATES: '',
          CGEL_INSTALL_LOG: path.join(home, 'install.log'),
          CGEL_INSTALL_MANIFEST: path.join(home, 'manifest.txt'),
          CGEL_APP_DIR: path.join(home, 'Applications'),
          CGEL_SYSTEM_APPS_DIR: path.join(home, 'SysApplications'),
          CGEL_USER_APPS_DIR: path.join(home, 'Applications'),
        },
      });
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  }

  it('專案資料夾在 exFAT：說明原因並停止', () => {
    const r = runInstall(fakeDisk('exfat', 'exfat', '/Volumes/T7'));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('這個格式不支援安裝需要的捷徑檔，請放到內建硬碟或 APFS 格式的外接硬碟');
    expect(r.stdout).not.toContain('[2/11]');
  });

  it('APFS 外接硬碟：提醒要接著，但繼續', () => {
    const r = runInstall(fakeDisk('apfs-ext', 'apfs', '/Volumes/T7'));
    expect(r.stdout).not.toContain('不支援');
    expect(r.stdout).toContain('專案資料夾在外接硬碟（/Volumes/T7，apfs）');
    expect(r.stdout).toContain('活動進行中不要拔');
    expect(r.stdout).toContain('[2/11]');
  });

  it('內建 APFS：顯示格式，不提醒', () => {
    const r = runInstall(fakeDisk('apfs-int', 'apfs', '/System/Volumes/Data'));
    expect(r.stdout).toContain('硬碟格式：apfs');
    expect(r.stdout).not.toContain('外接硬碟');
  });
});
