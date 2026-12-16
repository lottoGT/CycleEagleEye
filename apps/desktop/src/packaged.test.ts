import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { BROUTER_SETUP_FILE_ENV, PACKAGED_ENV, SUPERVISED_ENV, VIDEO_PACK_MANIFEST_FILE, type VideoPackManifest } from '@cgel/shared';
import {
  buildBrouterLaunch,
  buildPackagedServerEnv,
  buildPackagedServerLaunch,
  desktopAppName,
  inspectBundledVideoPack,
  resolvePackagedDataDir,
  resolvePackagedEnvFile,
  resolvePackagedPaths,
} from './packaged.js';

// 不能用真的 /Applications 路徑：主機若已安裝 App，內建影片套件檢查會讀到實體檔案
const RES = '/nonexistent-cgel-test/CycleEagleEye.app/Contents/Resources';
const UD = '/Users/u/Library/Application Support/CycleEagleEye';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function createFakePackagedApp(opts: { appVersion?: string; manifestOverrides?: Partial<VideoPackManifest>; skipExec?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-pkg-vp-'));
  tmpDirs.push(root);
  const res = path.join(root, 'Resources');
  const ud = path.join(root, 'userData');
  fs.mkdirSync(path.join(res, 'server'), { recursive: true });
  fs.writeFileSync(path.join(res, 'server', 'package.json'), JSON.stringify({ version: opts.appVersion ?? '0.1.0' }));
  const vp = path.join(res, 'video-pack');
  const entries: Record<string, { data: string; mode?: number }> = {
    'site/index.html': { data: '<html>ok</html>' },
    'worker/compose-worker.mjs': { data: 'export {}' },
    'worker/timeline.mjs': { data: 'export {}' },
    'node_modules/@remotion/renderer/package.json': { data: '{}' },
    'chrome-headless-shell/chrome-headless-shell': { data: '#!/bin/sh\n', mode: opts.skipExec ? 0o644 : 0o755 },
    'node_modules/@remotion/compositor-darwin-arm64/ffmpeg': { data: '#!/bin/sh\n', mode: opts.skipExec ? 0o644 : 0o755 },
  };
  const files: VideoPackManifest['files'] = {};
  for (const [rel, item] of Object.entries(entries)) {
    const abs = path.join(vp, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, item.data);
    if (item.mode !== undefined) fs.chmodSync(abs, item.mode);
    files[rel] = { sha256: createHash('sha256').update(item.data).digest('hex'), size: Buffer.byteLength(item.data) };
  }
  const manifest: VideoPackManifest = {
    schemaVersion: 1,
    packVersion: '1.0.0',
    appVersionMin: '0.1.0',
    appVersionMax: null,
    platform: 'darwin',
    arch: 'arm64',
    templateHash: 'abcdef0123456789',
    remotionVersion: '4.0.547',
    chromeVersion: '140.0.0.0',
    builtAt: '2026-12-09T00:00:00.000Z',
    entries: {
      site: 'site',
      worker: 'worker/compose-worker.mjs',
      timeline: 'worker/timeline.mjs',
      nodeModules: 'node_modules',
      chrome: 'chrome-headless-shell/chrome-headless-shell',
      ffmpeg: 'node_modules/@remotion/compositor-darwin-arm64/ffmpeg',
    },
    files,
    license: { summary: 'Remotion', url: 'https://www.remotion.dev/license' },
    ...opts.manifestOverrides,
  };
  fs.writeFileSync(path.join(vp, VIDEO_PACK_MANIFEST_FILE), JSON.stringify(manifest));
  return { res, ud, vp };
}

describe('resolvePackagedPaths', () => {
  it('程式放 Resources，資料全部放 userData', () => {
    const p = resolvePackagedPaths(RES, UD, {}, {});
    expect(p.repoRoot).toBe(path.join(RES, 'server'));
    expect(p.serverEntry).toBe(path.join(RES, 'server', 'index.mjs'));
    expect(p.webDistDir).toBe(path.join(RES, 'web'));
    expect(p.webDistIndex).toBe(path.join(RES, 'web', 'index.html'));
    expect(p.envExampleFile).toBe(path.join(RES, '.env.example'));
    expect(p.javaBinary).toBe(path.join(RES, 'jre', 'bin', 'java'));
    expect(p.brouterJar).toBe(path.join(RES, 'brouter', 'brouter.jar'));
    expect(p.brouterProfilesDir).toBe(path.join(RES, 'brouter', 'profiles2'));
    expect(p.envFile).toBe(path.join(UD, '.env'));
    expect(p.dataDir).toBe(path.join(UD, 'data'));
    expect(p.logsDir).toBe(path.join(UD, 'data', 'logs'));
    expect(p.serverLogFile).toBe(path.join(UD, 'data', 'logs', 'server.log'));
    expect(p.brouterDir).toBe(path.join(UD, 'data', 'brouter'));
    expect(p.brouterSegmentsDir).toBe(path.join(UD, 'data', 'brouter', 'segments4'));
    expect(p.brouterCustomProfilesDir).toBe(path.join(UD, 'data', 'brouter', 'customprofiles'));
    expect(p.brouterDownloadDir).toBe(path.join(UD, 'data', 'brouter-download'));
    expect(p.brouterSetupFile).toBe(path.join(UD, 'data', 'brouter-setup.json'));
    expect(p.videoPackDir).toBe(path.join(UD, 'video-pack'));
    expect(p.bundledVideoPackDir).toBe(path.join(RES, 'video-pack'));
  });

  it('沒有任何路徑寫進 Resources 以外的程式資料夾，也沒有資料寫進 Resources', () => {
    const p = resolvePackagedPaths(RES, UD, {}, {});
    for (const writable of [p.envFile, p.dataDir, p.logsDir, p.brouterDir, p.brouterDownloadDir, p.brouterCustomProfilesDir]) {
      expect(writable.startsWith(UD)).toBe(true);
    }
  });
});

describe('resolvePackagedDataDir／resolvePackagedEnvFile', () => {
  it('環境變數 DATA_DIR 優先於 .env，相對路徑以 userData 為準', () => {
    expect(resolvePackagedDataDir(UD, { DATA_DIR: '/tmp/x' }, { DATA_DIR: 'y' })).toBe('/tmp/x');
    expect(resolvePackagedDataDir(UD, {}, { DATA_DIR: 'y' })).toBe(path.join(UD, 'y'));
    expect(resolvePackagedDataDir(UD, { DATA_DIR: '  ' }, {})).toBe(path.join(UD, 'data'));
  });

  it('CGEL_ENV_FILE 可指到別的檔（測試用），否則 <userData>/.env', () => {
    expect(resolvePackagedEnvFile(UD, {})).toBe(path.join(UD, '.env'));
    expect(resolvePackagedEnvFile(UD, { CGEL_ENV_FILE: '/tmp/t/test.env' })).toBe('/tmp/t/test.env');
    expect(resolvePackagedEnvFile(UD, { CGEL_ENV_FILE: 'other.env' })).toBe(path.join(UD, 'other.env'));
  });
});

describe('buildPackagedServerEnv', () => {
  const paths = resolvePackagedPaths(RES, UD, {}, {});

  it('等效 --env-file-if-exists：.env 的值會帶進去，但不覆寫已存在的環境變數', () => {
    const env = buildPackagedServerEnv(
      { HOME: '/Users/u', ADMIN_PASSCODE: 'from-env' },
      { ADMIN_PASSCODE: 'from-dotenv', CWA_API_KEY: 'k' },
      paths,
      3300,
      17777,
    );
    expect(env.ADMIN_PASSCODE).toBe('from-env');
    expect(env.CWA_API_KEY).toBe('k');
    expect(env.HOME).toBe('/Users/u');
  });

  it('安裝包固定值最後蓋上：無有效內建套件時降級為關閉影片並發出提示', () => {
    const warn = vi.fn();
    const env = buildPackagedServerEnv(
      {},
      { RECAP_VIDEO_ENABLED: '1', VIDEO_PACK_DIR: '/elsewhere', VIDEO_PACK_BUNDLED_DIR: '/spoofed' },
      paths,
      3700,
      17790,
      { onBundledVideoPackWarning: warn },
    );
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(env[SUPERVISED_ENV]).toBe('1');
    expect(env.PORT).toBe('3700');
    expect(env.DATA_DIR).toBe(paths.dataDir);
    expect(env.CGEL_ENV_FILE).toBe(paths.envFile);
    expect(env.CGEL_APP_ROOT).toBe(path.join(RES, 'server'));
    expect(env.CGEL_WEB_DIST).toBe(path.join(RES, 'web'));
    expect(env.CGEL_ENV_EXAMPLE).toBe(path.join(RES, '.env.example'));
    expect(env.BROUTER_URL).toBe('http://127.0.0.1:17790');
    expect(env.RECAP_VIDEO_ENABLED).toBe('0');
    expect(env.VIDEO_PACK_DIR).toBe(path.join(UD, 'video-pack'));
    expect(env.VIDEO_PACK_BUNDLED_DIR).toBeUndefined();
    expect(env[PACKAGED_ENV]).toBe('1');
    expect(env[BROUTER_SETUP_FILE_ENV]).toBe(path.join(UD, 'data', 'brouter-setup.json'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/降級為關閉紀念影片/);
  });

  it('有有效的內建影片製作套件時：預設開啟紀念影片並傳入唯讀內建路徑與可寫使用者路徑', () => {
    const { res, ud, vp } = createFakePackagedApp();
    const realPaths = resolvePackagedPaths(res, ud, {}, {});
    const warn = vi.fn();
    const env = buildPackagedServerEnv({}, { RECAP_VIDEO_ENABLED: '0' }, realPaths, 3700, 17790, {
      onBundledVideoPackWarning: warn,
    });
    expect(env.RECAP_VIDEO_ENABLED).toBe('1');
    expect(env.VIDEO_PACK_DIR).toBe(path.join(ud, 'video-pack'));
    expect(env.VIDEO_PACK_BUNDLED_DIR).toBe(vp);
    expect(warn).not.toHaveBeenCalled();
  });

  it('內建套件損壞或版本不相容時：降級為關閉影片並給出原因提示', () => {
    const incompatible = createFakePackagedApp({ appVersion: '0.1.0', manifestOverrides: { appVersionMin: '2.0.0' } });
    const warn1 = vi.fn();
    const env1 = buildPackagedServerEnv({}, {}, resolvePackagedPaths(incompatible.res, incompatible.ud, {}, {}), 3700, 17790, {
      onBundledVideoPackWarning: warn1,
    });
    expect(env1.RECAP_VIDEO_ENABLED).toBe('0');
    expect(env1.VIDEO_PACK_BUNDLED_DIR).toBeUndefined();
    expect(warn1).toHaveBeenCalledWith(expect.stringContaining('支援 App 2.0.0'));

    const noExec = createFakePackagedApp({ skipExec: true });
    const check = inspectBundledVideoPack(noExec.vp, '0.1.0');
    expect(check.valid).toBe(false);
    if (!check.valid) expect(check.reason).toMatch(/執行權限/);
  });

  it('預設只聽 127.0.0.1（避免防火牆提示）；.env 或環境變數寫了 HOST 才照寫的', () => {
    expect(buildPackagedServerEnv({}, {}, paths, 3300, 17777).HOST).toBe('127.0.0.1');
    expect(buildPackagedServerEnv({}, { HOST: '0.0.0.0' }, paths, 3300, 17777).HOST).toBe('0.0.0.0');
    expect(buildPackagedServerEnv({ HOST: '::1' }, { HOST: '0.0.0.0' }, paths, 3300, 17777).HOST).toBe('::1');
    expect(buildPackagedServerEnv({}, { HOST: ' ' }, paths, 3300, 17777).HOST).toBe('127.0.0.1');
  });

  it('使用者自己設的 BROUTER_URL 保留', () => {
    const env = buildPackagedServerEnv({}, { BROUTER_URL: 'http://10.0.0.2:17777' }, paths, 3300, 17777);
    expect(env.BROUTER_URL).toBe('http://10.0.0.2:17777');
  });
});

describe('buildPackagedServerLaunch', () => {
  it('用 Electron 執行檔跑 Resources/server/index.mjs，不需要 node 或 tsx', () => {
    const paths = resolvePackagedPaths(RES, UD, {}, {});
    const spec = buildPackagedServerLaunch(paths, `${RES}/../MacOS/CycleEagleEye`, {}, {}, 3300, 17777);
    expect(spec.command).toBe(`${RES}/../MacOS/CycleEagleEye`);
    expect(spec.args).toEqual([path.join(RES, 'server', 'index.mjs')]);
    expect(spec.cwd).toBe(path.join(RES, 'server'));
    expect(spec.port).toBe(3300);
    expect(spec.args.join(' ')).not.toMatch(/tsx/);
  });
});

describe('buildBrouterLaunch', () => {
  it('參數與 scripts/brouter-start.sh 相同，Java 用安裝包裡的 jre', () => {
    const paths = resolvePackagedPaths(RES, UD, {}, {});
    const launch = buildBrouterLaunch(paths, 17790);
    expect(launch.command).toBe(path.join(RES, 'jre', 'bin', 'java'));
    expect(launch.args).toEqual([
      '-Xmx512M',
      '-Xms512M',
      '-Xmn8M',
      '-DmaxRunningTime=300',
      '-DuseRFCMimeType=false',
      '-cp',
      path.join(RES, 'brouter', 'brouter.jar'),
      'btools.server.RouteServer',
      path.join(UD, 'data', 'brouter', 'segments4'),
      path.join(RES, 'brouter', 'profiles2'),
      path.join(UD, 'data', 'brouter', 'customprofiles'),
      '17790',
      '8',
      '127.0.0.1',
    ]);
  });
});

describe('desktopAppName', () => {
  it('安裝包版與開發版的 userData 名稱不同', () => {
    expect(desktopAppName(true)).toBe("CycleEagleEye");
    expect(desktopAppName(false)).toBe("CycleEagleEye Dev");
  });
});

it('BROUTER_PORT 會更新傳給 server 的本機網址，保留遠端網址', () => {
  const paths = resolvePackagedPaths(RES, UD, {}, {});
  for (const [url, expected] of [
    ['http://127.0.0.1:3900', 'http://127.0.0.1:3901'],
    ['http://localhost:3900', 'http://localhost:3901'],
    ['https://example.org:3900', 'https://example.org:3900'],
  ]) {
    const env = buildPackagedServerEnv({}, { BROUTER_PORT: '3901', BROUTER_URL: url! }, paths, 3902, 3901);
    expect(env.BROUTER_URL).toBe(expected);
  }
});
