import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildChildPath,
  DEFAULT_PORT,
  findNodeBinary,
  findRepoRoot,
  readDotEnvFile,
  resolveEnvFile,
  parseDotEnv,
  resolveBrouterPort,
  resolveDataDir,
  resolveDesktopPaths,
  resolvePort,
} from './config.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-desktop-config-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('findRepoRoot', () => {
  it('從深層子目錄往上找到含 workspaces 的根目錄', () => {
    const root = makeTempDir();
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'root', workspaces: ['apps/*'] }));
    const nested = path.join(root, 'apps', 'desktop', 'dist');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(root, 'apps', 'desktop', 'package.json'), JSON.stringify({ name: '@cgel/desktop' }));

    expect(findRepoRoot(nested)).toBe(root);
  });

  it('找不到 workspaces 時拋出錯誤', () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'standalone' }));
    expect(() => findRepoRoot(dir)).toThrow(/找不到專案根目錄/);
  });
});

describe('parseDotEnv', () => {
  it('解析一般鍵值、引號、跳脫、export 與註解', () => {
    const parsed = parseDotEnv(`
      # 註解行
      PORT=3456
      export DATA_DIR="./custom-data" # 行尾註解
      QUOTED_DOUBLE="hello\\nworld # not comment"
      QUOTED_SINGLE='a # b'
      PLAIN_COMMENT=foo   # comment here
      EMPTY=
    `);
    expect(parsed).toEqual({
      PORT: '3456',
      DATA_DIR: './custom-data',
      QUOTED_DOUBLE: 'hello\nworld # not comment',
      QUOTED_SINGLE: 'a # b',
      PLAIN_COMMENT: 'foo',
      EMPTY: '',
    });
  });
});

describe('resolvePort', () => {
  it('環境變數優先於 .env，其次預設 3300', () => {
    expect(resolvePort({ PORT: '3650' }, { PORT: '4000' })).toBe(3650);
    expect(resolvePort({}, { PORT: '4000' })).toBe(4000);
    expect(resolvePort({}, {})).toBe(DEFAULT_PORT);
  });

  it('無效埠號會略過並 fallback', () => {
    expect(resolvePort({ PORT: 'abc' }, { PORT: '4000' })).toBe(4000);
    expect(resolvePort({ PORT: '99999' }, { PORT: '0' })).toBe(DEFAULT_PORT);
    expect(resolvePort({ PORT: '' }, {})).toBe(DEFAULT_PORT);
  });
});

describe('resolveDataDir & resolveDesktopPaths', () => {
  it('相對路徑依 repoRoot 解析，絕對路徑保持原樣', () => {
    expect(resolveDataDir('/repo', {}, {})).toBe('/repo/data');
    expect(resolveDataDir('/repo', {}, { DATA_DIR: 'var/data' })).toBe('/repo/var/data');
    expect(resolveDataDir('/repo', { DATA_DIR: '/tmp/cgel-test' }, { DATA_DIR: 'var/data' })).toBe('/tmp/cgel-test');
  });

  it('resolveDesktopPaths 組出正確路徑', () => {
    const paths = resolveDesktopPaths('/repo', { DATA_DIR: '/tmp/d1' }, {});
    expect(paths.logsDir).toBe('/tmp/d1/logs');
    expect(paths.serverLogFile).toBe('/tmp/d1/logs/server.log');
    expect(paths.brouterLogFile).toBe('/tmp/d1/logs/brouter.log');
    expect(paths.appIconFile).toBe('/repo/assets/app-icon/icon-1024.png');
    expect(paths.webDistIndex).toBe('/repo/apps/web/dist/index.html');
    expect(paths.brouterJar).toBe('/repo/data/brouter/brouter.jar');

    const customWeb = resolveDesktopPaths('/repo', { CGEL_WEB_DIST: '/tmp/web-stub' }, {});
    expect(customWeb.webDistDir).toBe('/tmp/web-stub');
    expect(customWeb.webDistIndex).toBe('/tmp/web-stub/index.html');
  });
});

describe('resolveBrouterPort', () => {
  it('預設 17777，可用 BROUTER_PORT 或 BROUTER_URL 覆寫', () => {
    expect(resolveBrouterPort({}, {})).toBe(17777);
    expect(resolveBrouterPort({ BROUTER_PORT: '18888' }, {})).toBe(18888);
    expect(resolveBrouterPort({}, { BROUTER_URL: 'http://127.0.0.1:19999' })).toBe(19999);
  });
});

describe('.env 位置與讀取', () => {
  it('CGEL_ENV_FILE 優先（相對路徑以專案根目錄為準），否則用 <根目錄>/.env', () => {
    expect(resolveEnvFile('/repo', {})).toBe(path.join('/repo', '.env'));
    expect(resolveEnvFile('/repo', { CGEL_ENV_FILE: 'tmp/test.env' })).toBe(path.join('/repo', 'tmp', 'test.env'));
    expect(resolveEnvFile('/repo', { CGEL_ENV_FILE: '/abs/x.env' })).toBe('/abs/x.env');
    expect(resolveDesktopPaths('/repo', { CGEL_ENV_FILE: '/abs/x.env' }, {}).envFile).toBe('/abs/x.env');
  });

  it('readDotEnvFile 讀檔；不存在回空物件', () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'a.env');
    fs.writeFileSync(file, 'PORT=3650\n# x\nADMIN_PASSCODE="ab cd"\n');
    expect(readDotEnvFile(file)).toEqual({ PORT: '3650', ADMIN_PASSCODE: 'ab cd' });
    expect(readDotEnvFile(path.join(dir, 'missing.env'))).toEqual({});
  });
});

describe('找 node 與子行程 PATH', () => {
  it('CGEL_NODE_PATH 優先；否則依 PATH 再找 Homebrew', () => {
    const ok = new Set(['/custom/node', '/usr/bin/node', '/opt/homebrew/bin/node']);
    const isExec = (f: string) => ok.has(f);
    expect(findNodeBinary({ CGEL_NODE_PATH: '/custom/node' }, isExec)).toBe('/custom/node');
    expect(findNodeBinary({ CGEL_NODE_PATH: '/nope/node' }, isExec)).toBeNull();
    expect(findNodeBinary({ PATH: '/usr/bin:/bin' }, isExec)).toBe('/usr/bin/node');
    expect(findNodeBinary({ PATH: '/bin' }, isExec)).toBe('/opt/homebrew/bin/node');
    expect(findNodeBinary({ PATH: '/bin' }, () => false)).toBeNull();
  });

  it('buildChildPath 補上 node 目錄與常見目錄，不重複', () => {
    expect(buildChildPath('/usr/bin:/bin', '/opt/homebrew/bin/node', ['/opt/homebrew/bin', '/usr/local/bin'])).toBe(
      '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
    );
    expect(buildChildPath(undefined, null, ['/x'])).toBe('/x');
  });
});
