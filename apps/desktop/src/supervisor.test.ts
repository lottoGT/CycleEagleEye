import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SETUP_RESTART_EXIT_CODE } from '@cgel/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnLogged, stopChild } from './childProcess.js';
import { checkHealth, detectExistingServer, isPortListening, waitForHealth } from './probe.js';
import { ServerSupervisor, type SupervisorState } from './supervisor.js';

/**
 * 用假的 server 腳本（純 Node，不碰真正的 apps/server）測試監管流程。埠一律用系統分配的空埠。
 */
const FAKE_SERVER = `
const http = require('node:http');
const port = Number(process.env.PORT);
const mode = process.env.FAKE_MODE || 'ok';
if (mode === 'crash') { console.error('fake crash: boom'); process.exit(3); }
if (mode === 'ignore-term') process.on('SIGTERM', () => console.log('ignoring SIGTERM'));
const server = http.createServer((req, res) => {
  if (req.url === '/api/health' && mode !== 'unhealthy') { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); return; }
  if (req.url === '/restart') { res.end('bye'); setImmediate(() => process.exit(${SETUP_RESTART_EXIT_CODE})); return; }
  res.statusCode = 404; res.end();
});
server.listen(port, '127.0.0.1', () => console.log('fake listening ' + port));
if (mode !== 'ignore-term') process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-desktop-sup-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

function setup(mode: string, extra: { healthTimeoutMs?: number } = {}) {
  const dir = tempDir();
  const script = path.join(dir, 'fake-server.cjs');
  fs.writeFileSync(script, FAKE_SERVER);
  const logFile = path.join(dir, 'logs', 'server.log');
  const states: SupervisorState[] = [];
  let port = 0;
  let launches = 0;
  const sup = new ServerSupervisor({
    logFile,
    retryDelayMs: 50,
    stopGraceMs: 500,
    healthTimeoutMs: extra.healthTimeoutMs ?? 5000,
    onState: (s) => states.push(s),
    resolveLaunch: () => {
      launches++;
      return {
        command: process.execPath,
        args: [script],
        cwd: dir,
        env: { ...process.env, PORT: String(port), FAKE_MODE: mode },
        port,
      };
    },
  });
  cleanups.push(() => sup.stop());
  return {
    sup,
    states,
    logFile,
    get launches() {
      return launches;
    },
    async init() {
      port = await freePort();
      return port;
    },
  };
}

async function waitFor(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('等待逾時');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('ServerSupervisor', () => {
  it('啟動到 running，stop 後埠沒人在聽，log 有寫入', async () => {
    const t = setup('ok');
    const port = await t.init();
    await t.sup.start();
    expect(t.sup.state).toMatchObject({ kind: 'running', port });
    expect(await checkHealth(port)).toBe(true);
    await t.sup.stop();
    expect(t.sup.state.kind).toBe('idle');
    expect(await isPortListening(port)).toBe(false);
    expect(fs.readFileSync(t.logFile, 'utf8')).toContain('fake listening');
  });

  it(`結束碼 ${SETUP_RESTART_EXIT_CODE} 時立刻重新啟動`, async () => {
    const t = setup('ok');
    const port = await t.init();
    await t.sup.start();
    const firstPid = t.sup.pid;
    await fetch(`http://127.0.0.1:${port}/restart`);
    await waitFor(() => t.sup.state.kind === 'running' && t.sup.pid !== firstPid);
    expect(t.launches).toBe(2);
    expect(t.states.some((s) => s.kind === 'error')).toBe(false);
  });

  it('一直崩潰：自動重試 3 次後停下來顯示錯誤與 log', async () => {
    const t = setup('crash');
    await t.init();
    await t.sup.start();
    await waitFor(() => t.sup.state.kind === 'error');
    expect(t.launches).toBe(4); // 第一次＋重試 3 次
    const state = t.sup.state;
    expect(state.kind === 'error' && state.logTail).toContain('fake crash: boom');
  });

  it('健康檢查逾時：關掉子行程並顯示錯誤', async () => {
    const t = setup('unhealthy', { healthTimeoutMs: 800 });
    const port = await t.init();
    await t.sup.start();
    expect(t.sup.state).toMatchObject({ kind: 'error', title: '伺服器沒有回應' });
    expect(await isPortListening(port)).toBe(false);
  });

  it('手動 restart 會換新的 PID', async () => {
    const t = setup('ok');
    await t.init();
    await t.sup.start();
    const firstPid = t.sup.pid;
    await t.sup.restart();
    expect(t.sup.state.kind).toBe('running');
    expect(t.sup.pid).not.toBe(firstPid);
  });
});

describe('stopChild', () => {
  it('不理 SIGTERM 的子行程在寬限期後被 SIGKILL', async () => {
    const dir = tempDir();
    const script = path.join(dir, 'stubborn.cjs');
    fs.writeFileSync(script, `process.on('SIGTERM', () => console.log('nope')); console.log('ready'); setInterval(() => {}, 1000);`);
    let ready = false;
    const handle = spawnLogged(process.execPath, [script], {
      logFile: path.join(dir, 'x.log'),
      onOutput: (t) => {
        if (t.includes('ready')) ready = true;
      },
    });
    await waitFor(() => ready);
    const used = await stopChild(handle, 300);
    expect(used).toBe('SIGKILL');
    expect(handle.child.signalCode).toBe('SIGKILL');
  });

  it('已結束的子行程回傳 null', async () => {
    const dir = tempDir();
    const handle = spawnLogged(process.execPath, ['-e', 'process.exit(0)'], { logFile: path.join(dir, 'y.log') });
    await handle.exited;
    expect(await stopChild(handle, 300)).toBeNull();
  });
});

describe('probe', () => {
  it('detectExistingServer 分辨沒人在聽、本專案 server、其他程式', async () => {
    const port = await freePort();
    expect(await detectExistingServer(port)).toBe('free');

    const healthy = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(req.url === '/api/health' ? '{"ok":true}' : '{}');
    });
    await new Promise<void>((r) => healthy.listen(port, '127.0.0.1', () => r()));
    expect(await detectExistingServer(port)).toBe('healthy-server');
    await new Promise<void>((r) => healthy.close(() => r()));

    const other = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end('not here');
    });
    await new Promise<void>((r) => other.listen(port, '127.0.0.1', () => r()));
    expect(await detectExistingServer(port)).toBe('occupied');
    expect(await waitForHealth(port, { timeoutMs: 300, intervalMs: 50 })).toBe(false);
    await new Promise<void>((r) => other.close(() => r()));
  });
});

describe('和 server 的 IPC 通道', () => {
  it('收得到 server 的訊息、送得出訊息；沒有在跑時 send 不丟錯', async () => {
    const dir = tempDir();
    const script = path.join(dir, 'ipc-server.cjs');
    fs.writeFileSync(
      script,
      `const http = require('node:http');
process.on('message', (m) => process.send({ echo: m }));
http.createServer((req, res) => res.end('{"ok":true}')).listen(Number(process.env.PORT), '127.0.0.1');`,
    );
    const port = await freePort();
    const received: unknown[] = [];
    const sup = new ServerSupervisor({
      logFile: path.join(dir, 'server.log'),
      onState: () => {},
      onMessage: (m) => received.push(m),
      resolveLaunch: () => ({ command: process.execPath, args: [script], cwd: dir, env: { PORT: String(port) }, port }),
    });
    cleanups.push(() => sup.stop());
    sup.send({ early: true });
    await sup.start();
    sup.send({ hello: 1 });
    for (let i = 0; i < 50 && received.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(received).toEqual([{ echo: { hello: 1 } }]);
    await sup.stop();
    sup.send({ late: true });
  });
});
