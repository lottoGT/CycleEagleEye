import { ChildProcess } from 'node:child_process';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { API, type BrouterRecoveryStatus, type RuntimeMode } from '@cgel/shared';
import { startHostSession } from '../auth/hostSession.js';
import { BrouterController, brouterRoutes } from './brouterSetup.js';

function fixture(state: BrouterRecoveryStatus['state'] = 'stopped', mode: RuntimeMode = 'dev') {
  const child = new ChildProcess();
  Object.defineProperty(child, 'pid', { value: 456 });
  const kill = vi.spyOn(child, 'kill').mockImplementation(() => {
    child.emit('exit', null, 'SIGTERM');
    child.emit('close', null, 'SIGTERM');
    return true;
  });
  const run = {
    mode,
    probe: vi.fn(async (): Promise<'running' | 'offline' | 'unavailable'> => 'offline'),
    check: vi.fn(async () => state),
    launch: vi.fn(() => child),
    setup: () => null,
  };
  const controller = new BrouterController(run);
  return { child, kill, run, controller };
}

async function login(controller: BrouterController) {
  const app = brouterRoutes(controller);
  const login = new Hono();
  login.get('/', (c) => {
    startHostSession(c);
    return c.text('ok');
  });
  const cookie = (await login.request('/')).headers.get('set-cookie')!.split(';')[0]!;
  return { app, cookie };
}

describe('BRouter 主辦人 API', () => {
  it('拒絕未登入、跨來源、轉送後無來源的請求及任何參數', async () => {
    const { run, controller } = fixture();
    const { app, cookie } = await login(controller);
    for (const path of [API.brouterStart, API.brouterDownload]) {
      for (const headers of [
        {}, { cookie, origin: 'null' }, { cookie, origin: 'https://elsewhere.example' },
        { cookie, origin: 'http://localhost:3966' }, { cookie, 'sec-fetch-site': 'cross-site' },
        { cookie, 'x-forwarded-for': '203.0.113.7' },
      ]) {
        expect((await app.request(path, { method: 'POST', headers })).status).toBe(403);
      }
      const init = { method: 'POST', headers: { cookie } };
      expect((await app.request(path + '?path=/tmp', init)).status).toBe(400);
      expect((await app.request(path, { ...init, body: '{}' })).status).toBe(400);
      expect((await app.request(path, { ...init, body: 'port=3968' })).status).toBe(400);
    }
    expect((await app.request(API.brouterStatus)).status).toBe(403);
    expect(run.probe).not.toHaveBeenCalled();
    expect(run.launch).not.toHaveBeenCalled();
  });

  it('同源主辦人可操作，外部引擎已經在線就不啟動、不停止', async () => {
    const { run, kill, controller } = fixture();
    run.probe.mockResolvedValue('running');
    const { app, cookie } = await login(controller);
    const res = await app.request('https://ride.example' + API.brouterStart, {
      method: 'POST', headers: { cookie, origin: 'https://ride.example' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: 'running' });
    await controller.shutdown();
    expect(run.launch).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it.each(['missing', 'java_missing', 'external'] as const)('啟動前檢查 %s，不啟動也不自動下載', async (state) => {
    const { run, controller } = fixture(state);
    const { app, cookie } = await login(controller);
    for (const [method, path] of [['GET', API.brouterStatus], ['POST', API.brouterStart]] as const) {
      const res = await app.request(path, { method, headers: { cookie } });
      expect(await res.json()).toEqual({ mode: 'dev', state, percent: null });
    }
    expect(run.launch).not.toHaveBeenCalled();
  });

  it('同時請求只啟動一次，確認在線後才成功，結束時只停該 PID', async () => {
    const { run, kill, controller } = fixture();
    run.probe.mockResolvedValueOnce('offline').mockResolvedValue('running');
    const requests = [controller.start(), controller.start()];
    expect(await controller.status()).toMatchObject({ state: 'starting' });
    for (const res of await Promise.all(requests)) expect(res.state).toBe('running');
    await controller.start();
    expect(run.launch).toHaveBeenCalledExactlyOnceWith('start');
    await controller.shutdown();
    expect(kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
  });

  it('埠無回應或服務錯誤時不當成空埠，也不宣告成功', async () => {
    const { controller, run } = fixture();
    run.probe.mockResolvedValue('unavailable');
    expect((await controller.start()).state).toBe('failed');
    expect(run.launch).not.toHaveBeenCalled();
  });

  it('啟動逾時只停止自己啟動的子程序', async () => {
    vi.useFakeTimers();
    try {
      const { controller, kill } = fixture();
      const pending = controller.start();
      await vi.advanceTimersByTimeAsync(21_000);
      expect((await pending).state).toBe('failed');
      expect(kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    } finally {
      vi.useRealTimers();
    }
  });

  it('關機時尚未完成檢查，不得再 spawn', async () => {
    const { run, controller } = fixture();
    const pending = controller.start();
    await controller.shutdown();
    expect((await pending).state).toBe('failed');
    expect(run.launch).not.toHaveBeenCalled();
  });

  it('Java 提早退出後不再保留 PID', async () => {
    const { child, controller, kill, run } = fixture();
    run.probe.mockResolvedValueOnce('offline').mockImplementation(async () => {
      child.emit('exit', 1, null);
      return 'offline';
    });
    expect((await controller.start()).state).toBe('failed');
    await controller.shutdown();
    expect(kill).not.toHaveBeenCalled();
  });

  it('只在點下載時跑一次 setup，完成後才啟動', async () => {
    const { run, child, controller } = fixture('missing');
    const { app, cookie } = await login(controller);
    const res = await app.request(API.brouterDownload, { method: 'POST', headers: { cookie } });
    expect(await res.json()).toMatchObject({ state: 'downloading' });
    expect((await controller.start(true)).state).toBe('downloading');
    expect(run.launch).toHaveBeenCalledExactlyOnceWith('download');
    run.check.mockResolvedValue('stopped');
    run.probe.mockResolvedValueOnce('offline').mockResolvedValue('running');
    child.emit('exit', 0, null);
    await vi.waitFor(() => expect(run.launch).toHaveBeenLastCalledWith('start'));
    await controller.shutdown();
  });

  it.each(['desktop', 'packaged'] as const)('桌面模式 %s 由 App 管理', async (mode) => {
    const { controller, run } = fixture('stopped', mode);
    await controller.start();
    run.check.mockResolvedValue('missing');
    await controller.start(true);
    expect(run.launch).not.toHaveBeenCalled();
  });
});
