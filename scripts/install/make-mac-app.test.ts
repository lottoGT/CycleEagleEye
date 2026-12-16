// make-mac-app.sh：在暫存目錄建立 .app，檢查結構、啟動器內容與錯誤處理（不碰 ~/Applications）。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = path.join(import.meta.dirname, 'make-mac-app.sh');
const LIB = path.join(import.meta.dirname, 'lib.sh');
const BASH = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash';
const APP_NAME = "CycleEagleEye Dev.app";
/** 2026-12-07 改名前的啟動器名稱，也是當時安裝包版的名稱 */
const OLD_NAME = "Cycle God's Eye.app";

let tmp: string;
let repo: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-make-app-'));
  // 假專案：資料夾名稱刻意含空白與單引號，確認啟動器的引號處理
  repo = path.join(tmp, "my rides 'repo'");
  fs.mkdirSync(path.join(repo, 'assets/app-icon'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), '{\n  "name": "x",\n  "version": "1.2.3",\n  "workspaces": []\n}\n');
  fs.copyFileSync(
    path.join(import.meta.dirname, '../../assets/app-icon/AppIcon.icns'),
    path.join(repo, 'assets/app-icon/AppIcon.icns'),
  );
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function make(dest: string) {
  return spawnSync(BASH, [SCRIPT, '--dest', dest, '--repo', repo], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: tmp, LC_ALL: 'en_US.UTF-8', CGEL_OSASCRIPT: '' },
  });
}

describe('make-mac-app.sh', () => {
  it('沒給 --dest：/Applications 可寫入就建在那裡，不可寫入退回 ~/Applications（不用 sudo）', () => {
    const sys = path.join(tmp, 'sys-Applications');
    const user = path.join(tmp, 'home-Applications');
    fs.mkdirSync(sys, { recursive: true });
    const run = () =>
      spawnSync(BASH, [SCRIPT, '--repo', repo], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: tmp, LC_ALL: 'en_US.UTF-8', CGEL_SYSTEM_APPS_DIR: sys, CGEL_USER_APPS_DIR: user, CGEL_OSASCRIPT: '' },
      });
    const r1 = run();
    expect(r1.status).toBe(0);
    expect(r1.stdout).toContain(`已建立：${path.join(sys, APP_NAME)}`);
    expect(r1.stdout).toContain('Spotlight');
    fs.chmodSync(sys, 0o555);
    try {
      const r2 = run();
      expect(r2.status).toBe(0);
      expect(r2.stdout).toContain(`已建立：${path.join(user, APP_NAME)}`);
      expect(fs.existsSync(path.join(user, APP_NAME, 'Contents/Info.plist'))).toBe(true);
    } finally {
      fs.chmodSync(sys, 0o755);
    }
  });

  it('沒給 --dest：舊名稱的啟動器移到垃圾桶並告知，安裝包版與別人的同名 App 不動', () => {
    const base = path.join(tmp, 'legacy');
    const home = path.join(base, 'home');
    const sys = path.join(base, 'sys');
    const user = path.join(home, 'Applications');
    const plist = (bundleId: string) => `<plist><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>\n`;
    const put = (app: string, bundleId: string) => {
      fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
      fs.writeFileSync(path.join(app, 'Contents/Info.plist'), plist(bundleId));
    };
    put(path.join(sys, OLD_NAME), 'com.cyclegodseye.launcher'); // 舊名稱的啟動器 → 垃圾桶
    put(path.join(user, OLD_NAME), 'com.cyclegodseye.desktop'); // 安裝包版 → 不動
    const r = spawnSync(BASH, [SCRIPT, '--repo', repo], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: home,
        LC_ALL: 'en_US.UTF-8',
        CGEL_SYSTEM_APPS_DIR: sys,
        CGEL_USER_APPS_DIR: user,
        CGEL_OSASCRIPT: '',
      },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`已建立：${path.join(sys, APP_NAME)}`);
    expect(r.stdout).toContain(`舊的程式圖示還在 ${path.join(sys, OLD_NAME)}`);
    expect(fs.existsSync(path.join(sys, OLD_NAME))).toBe(false);
    expect(fs.readFileSync(path.join(home, '.Trash', OLD_NAME, 'Contents/Info.plist'), 'utf8')).toContain('launcher');
    expect(fs.readFileSync(path.join(user, OLD_NAME, 'Contents/Info.plist'), 'utf8')).toContain('com.cyclegodseye.desktop');
    expect(fs.readdirSync(sys).sort()).toEqual([APP_NAME]);

    // 給了 --dest 時不清：再放一個舊啟動器，跑 --dest 不會動它
    put(path.join(sys, OLD_NAME), 'com.cyclegodseye.launcher');
    const r2 = spawnSync(BASH, [SCRIPT, '--dest', path.join(base, 'elsewhere'), '--repo', repo], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, LC_ALL: 'en_US.UTF-8', CGEL_SYSTEM_APPS_DIR: sys, CGEL_USER_APPS_DIR: user, CGEL_OSASCRIPT: '' },
    });
    expect(r2.status).toBe(0);
    expect(fs.existsSync(path.join(sys, OLD_NAME))).toBe(true);
  });

  it('建立完整的 .app 結構', () => {
    const dest = path.join(tmp, 'apps1');
    const r = make(dest);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const app = path.join(dest, APP_NAME);
    const plist = fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8');
    expect(plist).toContain('<string>com.cycleeagleeye.launcher</string>');
    expect(plist).toContain('<string>CycleEagleEye Dev</string>');
    expect(plist).not.toContain('<string>CycleEagleEye</string>');
    expect(plist).toContain('<string>cycle-gods-eye</string>');
    expect(plist).toContain('<string>1.2.3</string>');
    expect(plist).toMatch(/<key>LSUIElement<\/key>\s*<true\/>/);
    const launcher = path.join(app, 'Contents/MacOS/cycle-gods-eye');
    expect(fs.statSync(launcher).mode & 0o111).not.toBe(0);
    expect(fs.existsSync(path.join(app, 'Contents/Resources/AppIcon.icns'))).toBe(true);
    // 沒有留下暫存資料夾
    expect(fs.readdirSync(dest)).toEqual([APP_NAME]);
    // 啟動器語法正確
    expect(spawnSync(BASH, ['-n', launcher]).status).toBe(0);
    // 安裝精靈的「已完成」偵測認得它
    const ready = spawnSync(BASH, ['-c', `source "${LIB}"; cgel_app_ready "$1" "$2"`, '_', app, repo]);
    expect(ready.status).toBe(0);
  });

  if (process.platform === 'darwin') {
    it('plutil 認得 Info.plist', () => {
      const dest = path.join(tmp, 'apps-plutil');
      expect(make(dest).status).toBe(0);
      const plist = path.join(dest, APP_NAME, 'Contents/Info.plist');
      expect(spawnSync('plutil', ['-lint', plist], { encoding: 'utf8' }).status).toBe(0);
    });
  }

  it('重跑會取代自己建的 .app', () => {
    const dest = path.join(tmp, 'apps-rerun');
    expect(make(dest).status).toBe(0);
    const marker = path.join(dest, APP_NAME, 'Contents/Resources/old-marker');
    fs.writeFileSync(marker, 'x');
    expect(make(dest).status).toBe(0);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('不覆蓋別人的同名 App', () => {
    const dest = path.join(tmp, 'apps2');
    const foreign = path.join(dest, APP_NAME, 'Contents');
    fs.mkdirSync(foreign, { recursive: true });
    fs.writeFileSync(path.join(foreign, 'Info.plist'), '<string>com.example.other</string>');
    const r = make(dest);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('不會覆蓋');
    expect(fs.readFileSync(path.join(foreign, 'Info.plist'), 'utf8')).toContain('com.example.other');
  });

  it('啟動器：專案沒裝套件時說明要重跑安裝精靈，不啟動', () => {
    const dest = path.join(tmp, 'apps-no-deps');
    expect(make(dest).status).toBe(0);
    const launcher = path.join(dest, APP_NAME, 'Contents/MacOS/cycle-gods-eye');
    const r = spawnSync(launcher, [], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: tmp, CGEL_LAUNCHER_NO_DIALOG: '1', LC_ALL: 'en_US.UTF-8' },
    });
    expect(r.status).toBe(1);
    // 測試環境可能沒有 Homebrew 的 npm（例如 Linux CI），兩種錯誤都算正確
    expect(r.stderr).toMatch(/程式套件還沒安裝|找不到 Node\.js/);
  });

  it('啟動器：專案資料夾不見了要說明', () => {
    const dest = path.join(tmp, 'apps3');
    expect(make(dest).status).toBe(0);
    const launcher = path.join(dest, APP_NAME, 'Contents/MacOS/cycle-gods-eye');
    const moved = fs.readFileSync(launcher, 'utf8').replace(/^CGEL_REPO=.*$/m, `CGEL_REPO='${tmp}/gone'`);
    fs.writeFileSync(launcher, moved);
    const r = spawnSync(launcher, [], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', CGEL_LAUNCHER_NO_DIALOG: '1' } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('找不到');
    expect(r.stderr).toContain(`${tmp}/gone`);
  });
});
