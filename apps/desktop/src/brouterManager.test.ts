import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BrouterSetupFile } from '@cgel/shared';
import { bannerText, retryLabel, TAIWAN_SEGMENTS, type BrouterSetupState, type DownloadSegmentsOptions } from './brouterDownload.js';
import { PackagedBrouter } from './brouterManager.js';
import { resolvePackagedPaths } from './packaged.js';
import { isPortListening } from './probe.js';

const tempDirs: string[] = [];
const managers: PackagedBrouter[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) await m.stop();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/** 假的 Java：用 node 在 RouteServer 參數裡的埠號上聽（倒數第三個參數） */
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-brouter-mgr-'));
  tempDirs.push(root);
  const resources = path.join(root, 'Resources');
  const userData = path.join(root, 'userData');
  fs.mkdirSync(path.join(resources, 'jre', 'bin'), { recursive: true });
  const fakeJava = path.join(resources, 'jre', 'bin', 'java');
  fs.writeFileSync(
    fakeJava,
    `#!/bin/sh\nexec "${process.execPath}" -e "require('http').createServer((q,s)=>s.end('ok')).listen(Number(process.argv[1]),'127.0.0.1')" "$(eval echo \\"\\\${$(($# - 2))}\\")"\n`,
  );
  fs.chmodSync(fakeJava, 0o755);
  return resolvePackagedPaths(resources, userData, {}, {});
}

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待逾時');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function serveFixture(handler: http.RequestListener): Promise<http.Server> {
  for (let port = 3960; port <= 3999; port++) {
    const server = http.createServer(handler);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      return server;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error('沒有可用的測試埠');
}

describe('PackagedBrouter', () => {
  it('其他 HTTP 服務不沿用、不下載，重試仍提示埠號衝突，不關閉外部程序', async () => {
    const srv = await serveFixture((_req, res) => res.end('ok'));
    const port = (srv.address() as net.AddressInfo).port;
    try {
      const mgr = new PackagedBrouter({ paths: setup(), port, onState: () => {},
        download: async () => { throw new Error('不應該下載'); } });
      managers.push(mgr);
      await mgr.start();
      expect(mgr.state).toEqual({ kind: 'conflict', port });
      expect(bannerText(mgr.state)).toContain('路由引擎的埠被其他程式佔用');
      expect(retryLabel(mgr.state)).toContain('修改');
      expect(await mgr.requestRetry()).toMatchObject({ ok: false });
      await mgr.retry();
      expect(mgr.state.kind).toBe('conflict');
      await mgr.stop();
      expect(srv.listening).toBe(true);
    } finally {
      srv.close();
    }
  });

  it('沒有路網：下載進度寫進進度檔（埠上不開暫時服務）；失敗後重試成功就啟動 Java 並刪掉進度檔', async () => {
    const paths = setup();
    const port = await freePort();
    const states: BrouterSetupState[] = [];
    let attempt = 0;
    let release: () => void = () => {};
    const download = async (opts: DownloadSegmentsOptions) => {
      attempt += 1;
      opts.onProgress?.({ doneBytes: 1, totalBytes: 4, fileIndex: 1, fileCount: 4, fileName: 'E120_N20.rd5' });
      await new Promise<void>((r) => (release = r));
      if (attempt === 1) throw new Error('HTTP 503');
      fs.mkdirSync(opts.finalDir, { recursive: true });
      for (const s of TAIWAN_SEGMENTS) fs.writeFileSync(path.join(opts.finalDir, `${s}.rd5`), 'x');
    };
    // 上次當掉留下的舊進度檔：start() 會先清掉
    fs.mkdirSync(path.dirname(paths.brouterSetupFile), { recursive: true });
    fs.writeFileSync(paths.brouterSetupFile, '{"stale":true}');
    const mgr = new PackagedBrouter({ paths, port, download, onState: (s) => states.push(s), pid: 4242 });
    managers.push(mgr);
    const started = mgr.start();

    await waitFor(() => mgr.state.kind === 'downloading' && mgr.state.progress !== null);
    const file = (): BrouterSetupFile => BrouterSetupFile.parse(JSON.parse(fs.readFileSync(paths.brouterSetupFile, 'utf8')));
    expect(file()).toMatchObject({ kind: 'downloading', percent: 25, message: null, pid: 4242 });
    expect(await isPortListening(port)).toBe(false);

    release();
    await started;
    expect(mgr.state).toEqual({ kind: 'failed', stage: 'download', message: 'HTTP 503' });
    expect(file()).toMatchObject({ kind: 'download_failed', percent: null, message: 'HTTP 503' });
    expect(fs.existsSync(paths.brouterDir)).toBe(false);

    const retried = mgr.retry();
    await waitFor(() => attempt === 2);
    expect(file().kind).toBe('downloading');
    release();
    await retried;
    expect(mgr.state.kind).toBe('running');
    expect(fs.existsSync(paths.brouterSetupFile)).toBe(false);
    expect(await isPortListening(port)).toBe(true);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('ok');
    expect(states.map((s) => s.kind)).toContain('starting');

    await mgr.stop();
    expect(await isPortListening(port)).toBe(false);
  });

  it('程式結束時刪掉下載中的進度檔', async () => {
    const paths = setup();
    const port = await freePort();
    const mgr = new PackagedBrouter({
      paths,
      port,
      onState: () => {},
      download: (opts) =>
        new Promise<void>((_resolve, reject) => {
          opts.onProgress?.({ doneBytes: 0, totalBytes: null, fileIndex: 1, fileCount: 4, fileName: 'a' });
          opts.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    managers.push(mgr);
    const started = mgr.start();
    await waitFor(() => fs.existsSync(paths.brouterSetupFile));
    expect(JSON.parse(fs.readFileSync(paths.brouterSetupFile, 'utf8'))).toMatchObject({ kind: 'downloading', percent: 0 });
    await mgr.stop();
    await started;
    expect(fs.existsSync(paths.brouterSetupFile)).toBe(false);
  });

  it('Java 結束：failed（stage=engine），retry() 重新啟動 Java 而不是重新下載', async () => {
    const paths = setup();
    fs.mkdirSync(paths.brouterSegmentsDir, { recursive: true });
    for (const s of TAIWAN_SEGMENTS) fs.writeFileSync(path.join(paths.brouterSegmentsDir, `${s}.rd5`), 'x');
    // 第一次的假 Java 立刻結束，之後換回會聽埠的版本
    const goodJava = fs.readFileSync(paths.javaBinary, 'utf8');
    fs.writeFileSync(paths.javaBinary, '#!/bin/sh\nexit 3\n');
    const port = await freePort();
    let downloads = 0;
    const mgr = new PackagedBrouter({
      paths,
      port,
      onState: () => {},
      download: async () => {
        downloads += 1;
      },
    });
    managers.push(mgr);
    await mgr.start();
    await waitFor(() => mgr.state.kind === 'failed');
    expect(mgr.state).toMatchObject({ kind: 'failed', stage: 'engine' });
    fs.writeFileSync(paths.javaBinary, goodJava);
    await mgr.retry();
    expect(mgr.state.kind).toBe('running');
    expect(downloads).toBe(0);
  });

  it('路網已裝好：不下載，直接啟動 Java', async () => {
    const paths = setup();
    fs.mkdirSync(paths.brouterSegmentsDir, { recursive: true });
    for (const s of TAIWAN_SEGMENTS) fs.writeFileSync(path.join(paths.brouterSegmentsDir, `${s}.rd5`), 'x');
    const port = await freePort();
    let downloads = 0;
    const mgr = new PackagedBrouter({
      paths,
      port,
      download: async () => {
        downloads += 1;
      },
      onState: () => {},
    });
    managers.push(mgr);
    await mgr.start();
    expect(downloads).toBe(0);
    expect(mgr.state.kind).toBe('running');
    expect(fs.existsSync(paths.brouterCustomProfilesDir)).toBe(true);
  });

  it('埠上已經有別的 BRouter：沿用，不下載也不啟動；外部結束後 requestRetry() 可補下載並啟動', async () => {
    const paths = setup();
    const srv = await serveFixture((req, res) => {
      if (req.method === 'OPTIONS' && req.url === '/brouter/profile') {
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': 'Content-Type',
        });
      } else res.statusCode = 404;
      res.end();
    });
    const port = (srv.address() as net.AddressInfo).port;
    let downloads = 0;
    let releaseDownload: () => void = () => {};
    try {
      const mgr = new PackagedBrouter({
        paths,
        port,
        onState: () => {},
        download: async (opts) => {
          downloads += 1;
          opts.onProgress?.({ doneBytes: 1, totalBytes: 2, fileIndex: 1, fileCount: 4, fileName: 'E120_N20.rd5' });
          await new Promise<void>((r) => (releaseDownload = r));
          fs.mkdirSync(opts.finalDir, { recursive: true });
          for (const s of TAIWAN_SEGMENTS) fs.writeFileSync(path.join(opts.finalDir, `${s}.rd5`), 'x');
        },
      });
      managers.push(mgr);
      await mgr.start();
      expect(mgr.state.kind).toBe('external');

      // 外部還在聽時 requestRetry 不下載
      expect(await mgr.requestRetry()).toEqual({ ok: true });
      expect(downloads).toBe(0);

      // 外部關掉後 requestRetry 立刻開始背景下載（不阻塞 IPC），重複呼叫不會開第二次下載
      await new Promise<void>((r) => srv.close(() => r()));
      const res1 = await mgr.requestRetry();
      const res2 = await mgr.requestRetry();
      expect(res1).toEqual({ ok: true });
      expect(res2).toEqual({ ok: true });
      await waitFor(() => mgr.state.kind === 'downloading');
      expect(downloads).toBe(1);
      expect(fs.existsSync(paths.brouterSetupFile)).toBe(true);

      releaseDownload();
      await waitFor(() => mgr.state.kind === 'running');
      expect(await isPortListening(port)).toBe(true);
    } finally {
      srv.close();
    }
  });
});
