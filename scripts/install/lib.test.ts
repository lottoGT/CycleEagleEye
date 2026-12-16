// scripts/install/lib.sh 的判斷邏輯測試：用 bash 直接呼叫函式（不引入 bats）。
// 只測「只讀」的檢查函式，不會安裝任何東西。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const LIB = path.join(import.meta.dirname, 'lib.sh');
// 新的 Mac 只有內建的 bash 3.2，安裝精靈必須在它上面跑；測試也用它（Linux 用 PATH 上的 bash）
const BASH = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash';

/** 在 bash 裡 source lib.sh 後執行 script，回傳結束碼與輸出。 */
function sh(script: string, args: string[] = [], env: Record<string, string> = {}) {
  const r = spawnSync(BASH, ['-c', `set -u; source "$CGEL_LIB_UNDER_TEST"; ${script}`, '_', ...args], {
    encoding: 'utf8',
    // 終端機是 UTF-8：bash 3.2 會把緊接在 $變數 後面的中文當成變數名稱的一部分，測試要用同樣的語系
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.tmpdir(), LC_ALL: 'en_US.UTF-8', ...env, CGEL_LIB_UNDER_TEST: LIB },
  });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-install-lib-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function touch(p: string, content = 'x', mtime?: Date) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  if (mtime) fs.utimesSync(p, mtime, mtime);
}

/** 寫一個假的執行檔（印出固定文字）。 */
function fakeBin(p: string, script: string) {
  touch(p, `#!/bin/bash\n${script}\n`);
  fs.chmodSync(p, 0o755);
  return p;
}

describe('版本比較', () => {
  it.each([
    ['v24.3.1', '24'],
    ['21.0.5', '21'],
    ['26', '26'],
    ['v8', '8'],
    ['24.0.0-nightly', '24'],
    ['abc', ''],
    ['', ''],
  ])('cgel_version_major %s → %s', (input, expected) => {
    expect(sh('cgel_version_major "$1"', [input]).out).toBe(expected);
  });

  it.each([
    ['24.0.0', '24', 0],
    ['v24.11.2', '24.11.1', 0],
    ['24.9', '24.10', 1],
    ['23.99.99', '24', 1],
    ['26.12.1', '24', 0],
    ['24', '24.0.0', 0],
    ['24.0.1-rc.1', '24.0.1', 0],
    ['10.0', '9.9', 0],
  ])('cgel_version_ge %s >= %s → %i', (a, b, status) => {
    expect(sh('cgel_version_ge "$1" "$2"', [a, b]).status).toBe(status);
  });

  it('看不懂的版本不算成立', () => {
    expect(sh('cgel_version_ge "$1" "$2"', ['', '24']).status).not.toBe(0);
  });
});

describe('Java 版本解析', () => {
  it.each([
    ['openjdk version "21.0.5" 2024-10-15\nOpenJDK Runtime Environment Homebrew (build 21.0.5)', '21'],
    ['java version "1.8.0_292"\nJava(TM) SE Runtime Environment', '8'],
    ['openjdk version "17" 2021-09-14', '17'],
    ['openjdk version "25-ea" 2025-09-16', '25'],
    ['The operation couldn’t be completed. Unable to locate a Java Runtime.', ''],
  ])('%#', (output, expected) => {
    expect(sh('cgel_java_major "$1"', [output]).out).toBe(expected);
  });
});

describe('磁碟空間', () => {
  it('門檻預設 6 GB', () => {
    expect(sh('cgel_disk_enough 6').status).toBe(0);
    expect(sh('cgel_disk_enough 5').status).toBe(1);
    expect(sh('cgel_disk_enough 120').status).toBe(0);
  });
  it('可以指定門檻', () => {
    expect(sh('cgel_disk_enough 9 10').status).toBe(1);
    expect(sh('cgel_disk_enough 10 10').status).toBe(0);
  });
  it('讀不到剩餘空間時不擋', () => {
    expect(sh('cgel_disk_enough ""').status).toBe(0);
  });
  it('cgel_disk_free_gb 回傳整數', () => {
    expect(sh('cgel_disk_free_gb "$1"', [tmp]).out).toMatch(/^\d+$/);
  });
});

describe('macOS 與晶片', () => {
  it.each([
    ['15.0', 0],
    ['15.6.1', 0],
    ['26.1', 0],
    ['27.0.1', 0],
    ['14.7', 1],
    ['', 1],
  ])('cgel_macos_supported %s → %i', (v, status) => {
    expect(sh('cgel_macos_supported "$1"', [v]).status).toBe(status);
  });
  it('Homebrew 位置依晶片', () => {
    expect(sh('cgel_brew_prefix_for_arch arm64').out).toBe('/opt/homebrew');
    expect(sh('cgel_brew_prefix_for_arch x86_64').out).toBe('/usr/local');
  });
});

describe('已安裝偵測', () => {
  it('cgel_find_brew 依序找候選路徑', () => {
    const brew = fakeBin(path.join(tmp, 'brewdir/brew'), 'echo brew');
    expect(sh('cgel_find_brew', [], { CGEL_BREW_CANDIDATES: `${tmp}/none/brew ${brew}` }).out).toBe(brew);
    expect(sh('cgel_find_brew', [], { CGEL_BREW_CANDIDATES: `${tmp}/none/brew` }).status).toBe(1);
  });

  it('cgel_check_node：夠新 0、太舊 1、沒有 2', () => {
    const newNode = fakeBin(path.join(tmp, 'node-new/node'), 'echo v24.1.0');
    const oldNode = fakeBin(path.join(tmp, 'node-old/node'), 'echo v22.12.0');
    const ok = sh('cgel_check_node "$1"', [newNode]);
    expect(ok.status).toBe(0);
    expect(ok.out).toBe(`${newNode} v24.1.0`);
    expect(sh('cgel_check_node "$1"', [oldNode]).status).toBe(1);
    expect(sh('cgel_check_node "$1"', [path.join(tmp, 'nope/node')]).status).toBe(2);
  });

  it('cgel_find_java 跳過太舊與壞掉的 java', () => {
    const broken = fakeBin(path.join(tmp, 'java-broken/java'), 'echo "Unable to locate a Java Runtime." >&2; exit 1');
    const old = fakeBin(path.join(tmp, 'java-old/java'), 'echo \'java version "1.8.0_292"\' >&2');
    const good = fakeBin(path.join(tmp, 'java-21/java'), 'echo \'openjdk version "21.0.5" 2024-10-15\' >&2');
    const r = sh('cgel_find_java', [], { CGEL_JAVA_CANDIDATES: `${broken} ${old} ${good}` });
    expect(r.status).toBe(0);
    expect(r.out).toBe(`${good} 21`);
    expect(sh('cgel_find_java', [], { CGEL_JAVA_CANDIDATES: `${broken} ${old}` }).status).toBe(1);
  });

  it('cgel_find_tailscale_app 與版本別', () => {
    const app = path.join(tmp, 'Tailscale.app');
    touch(
      path.join(app, 'Contents/Info.plist'),
      '<plist><dict>\n<key>CFBundleIdentifier</key>\n<string>io.tailscale.ipn.macsys</string>\n</dict></plist>\n',
    );
    expect(sh('cgel_find_tailscale_app', [], { CGEL_TAILSCALE_APP_CANDIDATES: `${tmp}/x.app ${app}` }).out).toBe(app);
    expect(sh('cgel_find_tailscale_app', [], { CGEL_TAILSCALE_APP_CANDIDATES: `${tmp}/x.app` }).status).toBe(1);
    expect(sh('cgel_tailscale_variant "$1"', [app]).out).toBe('standalone');
    expect(sh('cgel_tailscale_variant "$1"', [path.join(tmp, 'x.app')]).out).toBe('unknown');
  });

  it('cgel_brouter_ready 要 jar 與四塊路網', () => {
    const root = path.join(tmp, 'repo-brouter');
    expect(sh('cgel_brouter_ready "$1"', [root]).status).toBe(1);
    touch(path.join(root, 'data/brouter/brouter.jar'));
    for (const seg of ['E120_N20', 'E120_N25', 'E115_N20']) touch(path.join(root, `data/brouter/segments4/${seg}.rd5`));
    expect(sh('cgel_brouter_ready "$1"', [root]).status).toBe(1);
    touch(path.join(root, 'data/brouter/segments4/E115_N25.rd5'));
    expect(sh('cgel_brouter_ready "$1"', [root]).status).toBe(0);
  });

  it('cgel_osm_ready', () => {
    const root = path.join(tmp, 'repo-osm');
    expect(sh('cgel_osm_ready "$1"', [root]).status).toBe(1);
    touch(path.join(root, 'data/osm/taiwan.sqlite'));
    expect(sh('cgel_osm_ready "$1"', [root]).status).toBe(0);
  });

  it('cgel_deps_ready：lock 比 node_modules 新就要重裝；Electron 沒下載也算沒好', () => {
    const root = path.join(tmp, 'repo-deps');
    const old = new Date(Date.now() - 60_000);
    const now = new Date();
    touch(path.join(root, 'package-lock.json'), '{}', old);
    expect(sh('cgel_deps_ready "$1"', [root]).status).toBe(1);
    touch(path.join(root, 'node_modules/.package-lock.json'), '{}', now);
    touch(path.join(root, 'node_modules/electron/path.txt'), 'Electron.app/Contents/MacOS/Electron');
    expect(sh('cgel_deps_ready "$1"', [root]).status).toBe(1);
    touch(path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'));
    expect(sh('cgel_deps_ready "$1"', [root]).status).toBe(0);
    // git pull 帶來新的 package-lock.json
    touch(path.join(root, 'package-lock.json'), '{"v":2}', new Date(Date.now() + 60_000));
    expect(sh('cgel_deps_ready "$1"', [root]).status).toBe(1);
  });

  it('cgel_web_fresh：原始碼比 dist 新就要重新建置', () => {
    const root = path.join(tmp, 'repo-web');
    const t0 = new Date(Date.now() - 120_000);
    touch(path.join(root, 'apps/web/src/main.tsx'), 'x', t0);
    touch(path.join(root, 'apps/web/index.html'), 'x', t0);
    touch(path.join(root, 'packages/shared/src/index.ts'), 'x', t0);
    expect(sh('cgel_web_fresh "$1"', [root]).status).toBe(1);
    touch(path.join(root, 'apps/web/dist/index.html'), 'built', new Date(Date.now() - 60_000));
    expect(sh('cgel_web_fresh "$1"', [root]).status).toBe(0);
    touch(path.join(root, 'packages/shared/src/index.ts'), 'changed', new Date());
    expect(sh('cgel_web_fresh "$1"', [root]).status).toBe(1);
  });

  it('cgel_app_ready 要指向同一個專案且啟動器版本相同', () => {
    const root = path.join(tmp, "repo with 'quote'");
    const app = path.join(tmp, 'Test.app');
    const launcher = path.join(app, 'Contents/MacOS/cycle-gods-eye');
    const quoted = sh('cgel_shell_quote "$1"', [root]).out;
    const version = sh('echo "$CGEL_APP_LAUNCHER_VERSION"').out;
    expect(sh('cgel_app_ready "$1" "$2"', [app, root]).status).toBe(1);
    fakeBin(launcher, `CGEL_REPO=${quoted}\nCGEL_LAUNCHER_VERSION=${version}`);
    expect(sh('cgel_app_ready "$1" "$2"', [app, root]).status).toBe(0);
    expect(sh('cgel_app_ready "$1" "$2"', [app, path.join(tmp, 'other')]).status).toBe(1);
    fakeBin(launcher, `CGEL_REPO=${quoted}\nCGEL_LAUNCHER_VERSION=0`);
    expect(sh('cgel_app_ready "$1" "$2"', [app, root]).status).toBe(1);
  });
});

describe('指令格式', () => {
  it('cgel_shell_quote 的結果貼回 bash 會得到原字串', () => {
    for (const s of ["it's", 'a b', '$HOME', 'Cycle God\'s Eye.app', '']) {
      const quoted = sh('cgel_shell_quote "$1"', [s]).out;
      expect(execFileSync(BASH, ['-c', `printf %s ${quoted}`], { encoding: 'utf8' })).toBe(s);
    }
  });
  it('cgel_format_cmd 只在需要時加引號', () => {
    expect(sh('cgel_format_cmd brew install --cask tailscale-app').out).toBe('brew install --cask tailscale-app');
    expect(sh('cgel_format_cmd bash "$1" --dest "$2"', ['scripts/install/make-mac-app.sh', '/Users/a/Applications']).out).toBe(
      'bash scripts/install/make-mac-app.sh --dest /Users/a/Applications',
    );
    expect(sh('cgel_format_cmd open "$1"', ["/x/Cycle God's Eye.app"]).out).toBe(`open '/x/Cycle God'\\''s Eye.app'`);
  });
});

describe('預覽模式', () => {
  it('cgel_run 在 --dry-run 只印出指令，不執行', () => {
    const marker = path.join(tmp, 'should-not-exist');
    const r = sh('cgel_run touch "$1"', [marker], { CGEL_DRY_RUN: '1' });
    expect(r.status).toBe(0);
    expect(r.out).toContain('[預覽] 會執行：touch');
    expect(fs.existsSync(marker)).toBe(false);
  });
  it('cgel_run 實際執行時回傳指令的結束碼並寫 log', () => {
    const log = path.join(tmp, 'run.log');
    expect(sh('cgel_run bash -c "echo hi; exit 3"', [], { CGEL_LOG: log }).status).toBe(3);
    const text = fs.readFileSync(log, 'utf8');
    expect(text).toContain('hi');
    expect(text).toContain('結束碼：3');
  });
  it('cgel_step：已完成就略過，不執行', () => {
    const r = sh(
      'explain(){ echo EXPLAIN; }; done_check(){ CGEL_CHECK_DETAIL=v1; return 0; }; act(){ echo ACT; }; cgel_step 1 標題 explain done_check act; cgel_print_results',
    );
    expect(r.out).toContain('已完成：v1，略過');
    expect(r.out).not.toContain('ACT');
    expect(r.out).not.toContain('EXPLAIN');
  });
  it('cgel_step：選用步驟在 --yes 時預設跳過', () => {
    const r = sh('explain(){ echo EXPLAIN; }; no(){ return 1; }; act(){ echo ACT; }; cgel_step 8 選用 explain no act optional; cgel_print_results', [], {
      CGEL_ASSUME_YES: '1',
    });
    expect(r.out).toContain('EXPLAIN');
    expect(r.out).not.toContain('ACT');
    expect(r.out).toContain('– 選用（跳過）');
  });
  it('cgel_step：失敗後依回答重試或跳過', () => {
    // 第一次失敗、第二次成功；--yes 時失敗預設 r（重試）
    const r = sh(
      'n=0; explain(){ :; }; no(){ return 1; }; act(){ n=$((n+1)); echo "TRY $n"; [ $n -ge 2 ]; }; cgel_step 3 會重試 explain no act; cgel_print_results',
      [],
      { CGEL_ASSUME_YES: '1' },
    );
    expect(r.out).toContain('TRY 1');
    expect(r.out).toContain('TRY 2');
    expect(r.out).toContain('✓ 會重試');
  });
  it('CGEL_ASSUME_MISSING 讓檢查一律視為沒裝（預覽完整流程用）', () => {
    const r = sh('explain(){ echo EXPLAIN; }; yes_(){ return 0; }; act(){ :; }; cgel_step 2 都沒裝 explain yes_ act', [], {
      CGEL_ASSUME_MISSING: '1',
      CGEL_DRY_RUN: '1',
    });
    expect(r.out).toContain('EXPLAIN');
  });
});

describe('腳本寫法', () => {
  it('$變數 後面緊接中文時一定要加大括號（bash 3.2 在 UTF-8 語系會讀錯變數名稱）', () => {
    const dir = import.meta.dirname;
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.sh'))) {
      const bad = fs
        .readFileSync(path.join(dir, f), 'utf8')
        .split('\n')
        .map((line, i) => [i + 1, line] as const)
        .filter(([, line]) => /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/.test(line));
      expect(bad, f).toEqual([]);
    }
  });
});

describe('Linux 偵測', () => {
  const osRelease = (name: string, content: string) => {
    const p = path.join(tmp, `os-release-${name}`);
    fs.writeFileSync(p, content);
    return p;
  };
  it('cgel_os_release_field 去掉引號', () => {
    const f = osRelease('ubuntu', 'NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\n');
    expect(sh('cgel_os_release_field NAME "$1"', [f]).out).toBe('Ubuntu');
    expect(sh('cgel_os_release_field VERSION_ID "$1"', [f]).out).toBe('24.04');
    expect(sh('cgel_os_release_field ID "$1"', [f]).out).toBe('ubuntu');
  });
  it.each([
    ['ubuntu', 'ID=ubuntu\nID_LIKE=debian\n', 0],
    ['debian', 'ID=debian\n', 0],
    ['mint', 'ID=linuxmint\nID_LIKE="ubuntu debian"\n', 0],
    ['fedora', 'ID=fedora\n', 1],
    ['arch', 'ID=arch\n', 1],
  ])('cgel_is_debian_like %s → %i', (name, content, status) => {
    expect(sh('cgel_is_debian_like "$1"', [osRelease(name, content)]).status).toBe(status);
  });
  it('沒有 os-release 不算 Debian 系', () => {
    expect(sh('cgel_is_debian_like "$1"', [path.join(tmp, 'nope')]).status).toBe(1);
  });
  it('cgel_is_wsl 看 /proc/version', () => {
    const wsl = osRelease('procver-wsl', 'Linux version 5.15.167.4-microsoft-standard-WSL2 (gcc)\n');
    const plain = osRelease('procver-plain', 'Linux version 6.8.0-49-generic (buildd@lcy02)\n');
    expect(sh('cgel_is_wsl "$1"', [wsl]).status).toBe(0);
    expect(sh('cgel_is_wsl "$1"', [plain]).status).toBe(1);
  });
  it('cgel_desktop_entry 依規格引號與跳脫 Exec', () => {
    const r = sh('cgel_desktop_entry "$1" "$2"', ['/home/a b/$x"y/launch.sh', '/repo/assets/app-icon/icon-1024.png']);
    expect(r.out).toContain('[Desktop Entry]');
    expect(r.out).toContain("Name=CycleEagleEye");
    expect(r.out).toContain('Exec="/home/a b/\\$x\\"y/launch.sh"');
    expect(r.out).toContain('Icon=/repo/assets/app-icon/icon-1024.png');
    expect(r.out).toContain('Terminal=false');
  });
});
