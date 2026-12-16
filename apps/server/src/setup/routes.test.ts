import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  API,
  SETUP_FIELDS,
  SETUP_RESTART_EXIT_CODE,
  SetupFieldsResponse,
  SystemStatusResponse,
} from '@cgel/shared';
import type { ProbeFetch, SystemStatusOptions } from './status.js';
import { createApp } from '../app.js';

const offlineFetch: ProbeFetch = async () => {
  throw new Error('ECONNREFUSED');
};
import { openDb } from '../db.js';
import { createServices } from '../services.js';
import { json, loginCookie, PASSCODE } from '../testing.js';

const tempDirs: string[] = [];

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-setup-routes-'));
  tempDirs.push(dir);
  const envFile = path.join(dir, '.env');
  const envExampleFile = path.join(dir, '.env.example');
  fs.writeFileSync(
    envExampleFile,
    ['# 範本註解', 'PORT=3300', 'ADMIN_PASSCODE=', 'CESIUM_ION_TOKEN=', 'TDX_CLIENT_ID=', ''].join('\n'),
    'utf8',
  );
  return { dir, envFile, envExampleFile };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeSetupApp(opts: {
  adminPasscode?: string;
  envFile: string;
  envExampleFile: string;
  supervised?: boolean;
  onRestart?: (exitCode: number) => void;
  status?: SystemStatusOptions;
}) {
  const services = createServices({
    db: openDb(':memory:'),
    adminPasscode: opts.adminPasscode ?? '',
    minBroadcastIntervalMs: 0,
  });
  const app = createApp(services, {
    setup: {
      envFile: opts.envFile,
      envExampleFile: opts.envExampleFile,
      supervised: opts.supervised ?? false,
      onRestart: opts.onRestart,
      status: opts.status,
    },
  });
  return { app, services };
}

describe('setupFields routes', () => {
  it('blocks non-local and Funnel requests with 403 setup_local_only', async () => {
    const env = makeTempEnv();
    const { app } = makeSetupApp({ ...env, adminPasscode: '' });

    const res1 = await app.request(API.setupFields, { headers: { host: 'mac.tail123.ts.net' } });
    expect(res1.status).toBe(403);
    expect(await res1.json()).toMatchObject({ error: { code: 'setup_local_only' } });

    const res2 = await app.request(API.setupFields, {
      headers: { host: 'localhost:3640', 'x-forwarded-for': '198.51.100.1' },
    });
    expect(res2.status).toBe(403);
    expect(await res2.json()).toMatchObject({ error: { code: 'setup_local_only' } });
  });

  it('supports first-run GET/PUT without login, requires ADMIN_PASSCODE, and locks down afterwards', async () => {
    const env = makeTempEnv();
    const { app } = makeSetupApp({ ...env, adminPasscode: '', supervised: true });

    const getRes = await app.request(API.setupFields, { headers: { host: '127.0.0.1:3640' } });
    expect(getRes.status).toBe(200);
    const initial = SetupFieldsResponse.parse(await getRes.json());
    expect(initial.firstRun).toBe(true);
    expect(initial.restartPending).toBe(false);
    expect(initial.supervised).toBe(true);
    expect(initial.fields).toHaveLength(SETUP_FIELDS.length);
    expect(initial.fields.every((f) => !f.isSet && f.value === null)).toBe(true);

    // 首次設定沒帶 ADMIN_PASSCODE 會被拒絕
    const missingPass = await app.request(
      API.setupFields,
      json({ values: { CESIUM_ION_TOKEN: 'tok-1' } }, { host: '127.0.0.1:3640' }, 'PUT'),
    );
    expect(missingPass.status).toBe(400);
    expect(await missingPass.json()).toMatchObject({ error: { code: 'setup_invalid_value' } });
    expect(fs.existsSync(env.envFile)).toBe(false);

    // 首次設定帶 ADMIN_PASSCODE 與其他欄位
    const putRes = await app.request(
      API.setupFields,
      json(
        {
          values: {
            ADMIN_PASSCODE: 'first-pass-888',
            CESIUM_ION_TOKEN: 'secret-cesium-token',
            TDX_CLIENT_ID: 'my-tdx-id',
            GARMIN_STORE_URL: 'https://apps.garmin.com/apps/xyz',
          },
        },
        { host: '127.0.0.1:3640' },
        'PUT',
      ),
    );
    expect(putRes.status).toBe(200);
    const updated = SetupFieldsResponse.parse(await putRes.json());
    expect(updated.firstRun).toBe(false);
    expect(updated.restartPending).toBe(true);

    // 金鑰欄位絕不外洩值，非金鑰欄位回傳值
    const byKey = new Map(updated.fields.map((f) => [f.key, f]));
    expect(byKey.get('ADMIN_PASSCODE')).toEqual({ key: 'ADMIN_PASSCODE', isSet: true, value: null });
    expect(byKey.get('CESIUM_ION_TOKEN')).toEqual({ key: 'CESIUM_ION_TOKEN', isSet: true, value: null });
    expect(byKey.get('TDX_CLIENT_ID')).toEqual({ key: 'TDX_CLIENT_ID', isSet: true, value: 'my-tdx-id' });
    expect(byKey.get('GARMIN_STORE_URL')).toEqual({
      key: 'GARMIN_STORE_URL',
      isSet: true,
      value: 'https://apps.garmin.com/apps/xyz',
    });

    // 檔案權限為 0600 且保留範本註解
    expect(fs.statSync(env.envFile).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(env.envFile, 'utf8')).toContain('# 範本註解');

    // 沒有 cookie 的後續請求一律 401
    const unauth = await app.request(API.setupFields, { headers: { host: '127.0.0.1:3640' } });
    expect(unauth.status).toBe(401);
  });

  it('requires host login after setup, rejects unknown keys, and clears optional fields', async () => {
    const env = makeTempEnv();
    fs.writeFileSync(
      env.envFile,
      `PORT=3640\nADMIN_PASSCODE=${PASSCODE}\nCWA_API_KEY=secret-cwa\nTDX_CLIENT_ID=tdx-1\n`,
      { mode: 0o600 },
    );
    const { app } = makeSetupApp({ ...env, adminPasscode: PASSCODE });

    expect((await app.request(API.setupFields, { headers: { host: 'localhost:3640' } })).status).toBe(401);

    const cookie = await loginCookie(app);
    const getRes = await app.request(API.setupFields, { headers: { host: 'localhost:3640', cookie } });
    expect(getRes.status).toBe(200);
    const state = SetupFieldsResponse.parse(await getRes.json());
    expect(state.firstRun).toBe(false);
    const byKey = new Map(state.fields.map((f) => [f.key, f]));
    expect(byKey.get('CWA_API_KEY')).toEqual({ key: 'CWA_API_KEY', isSet: true, value: null });
    expect(byKey.get('TDX_CLIENT_ID')).toEqual({ key: 'TDX_CLIENT_ID', isSet: true, value: 'tdx-1' });
    expect(byKey.get('PORT')).toEqual({ key: 'PORT', isSet: true, value: '3640' });

    // 未知 key 400
    const badKey = await app.request(
      API.setupFields,
      json({ values: { NOT_ALLOWED: '1' } }, { host: 'localhost:3640', cookie }, 'PUT'),
    );
    expect(badKey.status).toBe(400);
    expect(await badKey.json()).toMatchObject({ error: { code: 'setup_unknown_key' } });

    // 清除選填欄位
    const clearRes = await app.request(
      API.setupFields,
      json({ values: { CWA_API_KEY: '', TDX_CLIENT_ID: '' } }, { host: 'localhost:3640', cookie }, 'PUT'),
    );
    expect(clearRes.status).toBe(200);
    const afterClear = SetupFieldsResponse.parse(await clearRes.json());
    const afterMap = new Map(afterClear.fields.map((f) => [f.key, f]));
    expect(afterMap.get('CWA_API_KEY')).toEqual({ key: 'CWA_API_KEY', isSet: false, value: null });
    expect(afterMap.get('TDX_CLIENT_ID')).toEqual({ key: 'TDX_CLIENT_ID', isSet: false, value: null });
    expect(afterClear.restartPending).toBe(true);
    expect(fs.readFileSync(env.envFile, 'utf8')).not.toContain('CWA_API_KEY');
  });
});

describe('setupRestart route', () => {
  it('returns 409 setup_not_supervised when not supervised', async () => {
    const env = makeTempEnv();
    const { app } = makeSetupApp({ ...env, adminPasscode: PASSCODE, supervised: false });
    const cookie = await loginCookie(app);

    const res = await app.request(API.setupRestart, {
      method: 'POST',
      headers: { host: 'localhost:3640', cookie },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'setup_not_supervised' } });
  });

  it('returns 202 and invokes restart handler with SETUP_RESTART_EXIT_CODE after response when supervised', async () => {
    const env = makeTempEnv();
    const calls: number[] = [];
    const { app } = makeSetupApp({
      ...env,
      adminPasscode: PASSCODE,
      supervised: true,
      onRestart: (code) => calls.push(code),
    });
    const cookie = await loginCookie(app);

    // 非本機仍 403
    const remoteRes = await app.request(API.setupRestart, {
      method: 'POST',
      headers: { host: 'box.tail.ts.net', cookie },
    });
    expect(remoteRes.status).toBe(403);
    expect(calls).toEqual([]);

    // 未登入 401
    const unauthRes = await app.request(API.setupRestart, {
      method: 'POST',
      headers: { host: 'localhost:3640' },
    });
    expect(unauthRes.status).toBe(401);
    expect(calls).toEqual([]);

    // 合法重啟請求：202，且不會在回應前同步結束
    const res = await app.request(API.setupRestart, {
      method: 'POST',
      headers: { host: 'localhost:3640', cookie },
    });
    expect(res.status).toBe(202);
    expect(calls).toEqual([]);

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual([SETUP_RESTART_EXIT_CODE]);
    expect(SETUP_RESTART_EXIT_CODE).toBe(75);
  });

  it('allows immediate restart after first-run PUT using the issued session cookie', async () => {
    const env = makeTempEnv();
    const calls: number[] = [];
    const { app } = makeSetupApp({
      ...env,
      adminPasscode: '',
      supervised: true,
      onRestart: (code) => calls.push(code),
    });

    const putRes = await app.request(
      API.setupFields,
      json({ values: { ADMIN_PASSCODE: 'initial-pass-999' } }, { host: '127.0.0.1:3640' }, 'PUT'),
    );
    expect(putRes.status).toBe(200);
    const cookie = (putRes.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie).toMatch(/^cgel_host=/);

    const restartRes = await app.request(API.setupRestart, {
      method: 'POST',
      headers: { host: '127.0.0.1:3640', cookie },
    });
    expect(restartRes.status).toBe(202);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual([75]);
  });
});

describe('systemStatus & systemFunnel routes', () => {
  it('allows status on first-run from localhost, blocks Funnel Host with 403, and toggles funnel with host auth', async () => {
    const env = makeTempEnv();
    let funnelOn = false;
    const statusOpts: SystemStatusOptions = {
      brouterDir: '/fake/brouter',
      osmLocalDb: '/fake/osm.sqlite',
      osmLocalEnabled: true,
      port: 3640,
      startedAt: 123456,
      existsSync: () => false,
      fetchImpl: offlineFetch,
      runner: async (file, args) => {
        if (file === 'git') return { stdout: 'deadbee\n', stderr: '' };
        if (args[0] === 'status') {
          return {
            stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'bike.tail.ts.net.', Online: true } }),
            stderr: '',
          };
        }
        if (args[0] === 'funnel' && args[1] === 'status') {
          return {
            stdout: funnelOn
              ? JSON.stringify({
                  Web: { 'bike.tail.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3640' } } } },
                  AllowFunnel: { 'bike.tail.ts.net:443': true },
                })
              : '{}',
            stderr: '',
          };
        }
        if (args[0] === 'funnel' && args[1] === '--bg') {
          funnelOn = true;
          return { stdout: '', stderr: '' };
        }
        if (args[0] === 'funnel' && args[1] === '--https=443' && args[2] === 'off') {
          funnelOn = false;
          return { stdout: '', stderr: '' };
        }
        throw new Error(`unexpected: ${args.join(' ')}`);
      },
      tailscale: { findCli: () => '/fake/tailscale' },
    };

    // 首次設定：本機可讀 status，外部 Host 403
    const firstRunApp = makeSetupApp({ ...env, adminPasscode: '', status: statusOpts }).app;
    expect((await firstRunApp.request(API.systemStatus, { headers: { host: 'bike.tail.ts.net' } })).status).toBe(403);
    const firstStatusRes = await firstRunApp.request(API.systemStatus, { headers: { host: '127.0.0.1:3640' } });
    expect(firstStatusRes.status).toBe(200);
    expect(SystemStatusResponse.parse(await firstStatusRes.json()).tailscale.funnelOn).toBe(false);

    // 正式模式：需要主辦人登入
    const { app } = makeSetupApp({ ...env, adminPasscode: PASSCODE, status: statusOpts });
    expect((await app.request(API.systemStatus, { headers: { host: 'localhost:3640' } })).status).toBe(401);
    expect(
      (await app.request(API.systemFunnel, json({ on: true }, { host: 'localhost:3640' }))).status,
    ).toBe(401);

    const cookie = await loginCookie(app);
    // Funnel Host 帶 cookie 還是 403
    expect(
      (await app.request(API.systemFunnel, json({ on: true }, { host: 'bike.tail.ts.net', cookie }))).status,
    ).toBe(403);

    const onRes = await app.request(API.systemFunnel, json({ on: true }, { host: 'localhost:3640', cookie }));
    expect(onRes.status).toBe(200);
    const onBody = SystemStatusResponse.parse(await onRes.json());
    expect(onBody.tailscale).toMatchObject({
      state: 'ok',
      funnelOn: true,
      publicUrl: 'https://bike.tail.ts.net',
    });

    const offRes = await app.request(API.systemFunnel, json({ on: false }, { host: 'localhost:3640', cookie }));
    expect(offRes.status).toBe(200);
    const offBody = SystemStatusResponse.parse(await offRes.json());
    expect(offBody.tailscale).toMatchObject({
      state: 'ok',
      funnelOn: false,
      publicUrl: null,
    });
  });

  it('returns 409 tailscale_missing with a next step when tailscale is missing', async () => {
    const env = makeTempEnv();
    const { app } = makeSetupApp({
      ...env,
      adminPasscode: PASSCODE,
      status: {
        existsSync: () => false,
        fetchImpl: offlineFetch,
        runner: async () => ({ stdout: '', stderr: '' }),
        tailscale: { findCli: () => null },
      },
    });
    const cookie = await loginCookie(app);
    const res = await app.request(API.systemFunnel, json({ on: true }, { host: 'localhost:3640', cookie }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: 'tailscale_missing', details: { approveUrl: null } },
    });
  });

  it('returns 409 funnel_needs_approval with details.approveUrl when the tailnet has not enabled Funnel yet', async () => {
    const env = makeTempEnv();
    const approveUrl = 'https://login.tailscale.com/f/funnel?node=nDemo123CNTRL';
    const { app } = makeSetupApp({
      ...env,
      adminPasscode: PASSCODE,
      status: {
        existsSync: () => false,
        fetchImpl: offlineFetch,
        runner: async (file, args) => {
          if (file === 'git') return { stdout: 'abc1234\n', stderr: '' };
          if (args[0] === 'status') {
            return { stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'demo.example.ts.net.' } }), stderr: '' };
          }
          return { stdout: `To enable, visit:\n\n         ${approveUrl}\n`, stderr: '' };
        },
        tailscale: { findCli: () => '/fake/tailscale' },
      },
    });
    const cookie = await loginCookie(app);
    const res = await app.request(API.systemFunnel, json({ on: true }, { host: 'localhost:3640', cookie }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: 'funnel_needs_approval', details: { approveUrl } },
    });
  });

  it('never returns an approveUrl that is not on login.tailscale.com', async () => {
    const env = makeTempEnv();
    const { app } = makeSetupApp({
      ...env,
      adminPasscode: PASSCODE,
      status: {
        existsSync: () => false,
        fetchImpl: offlineFetch,
        runner: async (file, args) => {
          if (file === 'git') return { stdout: 'abc1234\n', stderr: '' };
          if (args[0] === 'status') {
            return { stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'demo.example.ts.net.' } }), stderr: '' };
          }
          throw Object.assign(new Error('exit 1'), { stdout: 'visit https://evil.example/f/funnel', stderr: 'denied' });
        },
        tailscale: { findCli: () => '/fake/tailscale' },
      },
    });
    const cookie = await loginCookie(app);
    const res = await app.request(API.systemFunnel, json({ on: true }, { host: 'localhost:3640', cookie }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; details: { approveUrl: string | null } } };
    expect(body.error.code).toBe('funnel_failed');
    expect(body.error.details.approveUrl).toBeNull();
  });

  it('wires services.mapData.tdx.quotaStatus() into GET /api/setup/status', async () => {
    const env = makeTempEnv();
    const services = createServices({
      db: openDb(':memory:'),
      adminPasscode: PASSCODE,
      mapData: { tdx: { clientId: 'test-id', clientSecret: 'test-sec' } },
    });
    const app = createApp(services, {
      setup: {
        envFile: env.envFile,
        envExampleFile: env.envExampleFile,
        status: {
          existsSync: () => false,
          fetchImpl: offlineFetch,
          runner: async () => ({ stdout: '', stderr: '' }),
          tailscale: { findCli: () => null },
        },
      },
    });
    try {
      const cookie = await loginCookie(app);
      const res = await app.request(API.systemStatus, { headers: { host: 'localhost:3640', cookie } });
      expect(res.status).toBe(200);
      const parsed = SystemStatusResponse.parse(await res.json());
      expect(parsed.tdxQuota).toMatchObject({
        enabled: true,
        calls: 0,
        callLimit: 4500,
        warning: false,
        paused: false,
      });
    } finally {
      services.dispose();
    }
  });

  it('allows immediate login after first-run passcode setup without server restart', async () => {
    const env = makeTempEnv();
    const { app, services } = makeSetupApp({ ...env, adminPasscode: '', supervised: true });
    try {
      // 首次啟動未設密碼前，登入回 503 login_disabled
      const beforeRes = await app.request(API.login, json({ passcode: 'first-pass-888' }));
      expect(beforeRes.status).toBe(503);
      expect(await beforeRes.json()).toMatchObject({ error: { code: 'login_disabled' } });

      // 精靈存檔只改 ADMIN_PASSCODE
      const putRes = await app.request(
        API.setupFields,
        json({ values: { ADMIN_PASSCODE: 'first-pass-888' } }, { host: '127.0.0.1:3640' }, 'PUT'),
      );
      expect(putRes.status).toBe(200);
      const updated = SetupFieldsResponse.parse(await putRes.json());
      expect(updated.firstRun).toBe(false);
      expect(updated.restartPending).toBe(false);

      // 未重啟 server，另一台裝置／新瀏覽器立刻可以用新密碼登入
      const wrongRes = await app.request(API.login, json({ passcode: 'wrong-pass-000' }));
      expect(wrongRes.status).toBe(401);

      const loginRes = await app.request(API.login, json({ passcode: 'first-pass-888' }));
      expect(loginRes.status).toBe(200);
      expect(await loginRes.json()).toEqual({ host: true });
      const newCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;
      expect(newCookie).toMatch(/^cgel_host=/);
      expect(await (await app.request(API.me, { headers: { cookie: newCookie } })).json()).toEqual({ host: true });
    } finally {
      services.dispose();
    }
  });

  it('invalidates old sessions and activates new passcode immediately when updating passcode in setup', async () => {
    const env = makeTempEnv();
    fs.writeFileSync(env.envFile, `PORT=3640\nADMIN_PASSCODE=${PASSCODE}\n`, { mode: 0o600 });
    const { app, services } = makeSetupApp({ ...env, adminPasscode: PASSCODE, supervised: true });
    try {
      const oldCookie = await loginCookie(app);
      const otherCookie = await loginCookie(app);

      const putRes = await app.request(
        API.setupFields,
        json({ values: { ADMIN_PASSCODE: 'updated-pass-999' } }, { host: '127.0.0.1:3640', cookie: oldCookie }, 'PUT'),
      );
      expect(putRes.status).toBe(200);
      const updated = SetupFieldsResponse.parse(await putRes.json());
      expect(updated.restartPending).toBe(false);

      // 所有既有 session 立即失效
      expect(await (await app.request(API.me, { headers: { cookie: oldCookie } })).json()).toEqual({ host: false });
      expect(await (await app.request(API.me, { headers: { cookie: otherCookie } })).json()).toEqual({ host: false });
      expect((await app.request(API.setupFields, { headers: { host: '127.0.0.1:3640', cookie: oldCookie } })).status).toBe(401);

      // 舊密碼不能登入，新密碼立即可登入
      expect((await app.request(API.login, json({ passcode: PASSCODE }))).status).toBe(401);
      const newLoginRes = await app.request(API.login, json({ passcode: 'updated-pass-999' }));
      expect(newLoginRes.status).toBe(200);
      expect(await newLoginRes.json()).toEqual({ host: true });
    } finally {
      services.dispose();
    }
  });
});
