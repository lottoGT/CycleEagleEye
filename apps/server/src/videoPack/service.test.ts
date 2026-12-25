import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VIDEO_PACK_VERSION } from '@cgel/shared';
import { VideoPackService, type VideoPackServiceOptions } from './service.js';
import { inspectPackQuick } from './verify.js';
import { buildZip, fixturePackFiles, sha256, startFakeDownloadServer, type FakeDownloadServer } from './testFixtures.js';
import { extractZip } from '../packCore/zip.js';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-vp-'));
  tmpDirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

let server: FakeDownloadServer;
beforeEach(async () => {
  server = await startFakeDownloadServer();
});
afterEach(async () => {
  await server.close();
});

function makeService(extra: Partial<VideoPackServiceOptions> = {}) {
  const root = tmp();
  const packDir = path.join(root, 'video-pack');
  const svc = new VideoPackService({
    packDir,
    appVersion: '0.1.0',
    githubRepo: null,
    urlOverride: server.url,
    platformSupported: true,
    ...extra,
  });
  return { svc, packDir, root };
}

async function install(svc: VideoPackService): Promise<void> {
  const r = svc.start();
  expect(r.ok).toBe(true);
  await svc.whenIdle();
}

/** 已經裝好的舊套件（版本 2.0.0，內容可辨識） */
async function installOld(svc: VideoPackService): Promise<void> {
  server.serve(buildZip(fixturePackFiles()));
  await install(svc);
  expect(svc.getStatus().status.state).toBe('installed');
}

const goodZip = () => buildZip(fixturePackFiles());
const indexOf = (packDir: string) => fs.readFileSync(path.join(packDir, 'site/index.html'), 'utf8');

describe('VideoPackService status', () => {
  it('local mode when no packDir is configured', () => {
    const svc = new VideoPackService({ packDir: null, appVersion: '0.1.0', githubRepo: null, urlOverride: null });
    const s = svc.getStatus();
    expect(s.mode).toBe('local');
    expect(s.downloadAvailable).toBe(false);
    expect(s.status.state).toBe('not_installed');
    const start = svc.start();
    expect(start).toMatchObject({ ok: false, code: 'local_mode' });
    expect(svc.remove()).toMatchObject({ ok: false, code: 'local_mode' });
  });

  it('not_installed with a packDir but nothing downloaded; builds the GitHub URL from the repo and fixed pack version', () => {
    const { svc } = makeService({ urlOverride: null, githubRepo: 'owner/repo' });
    expect(svc.getStatus()).toMatchObject({ mode: 'pack', downloadAvailable: true, installedPackVersion: null, status: { state: 'not_installed' } });
    expect(svc.resolveDownloadUrl()).toBe(
      `https://github.com/owner/repo/releases/download/video-pack-v${VIDEO_PACK_VERSION}/CycleEagleEye-video-pack-${VIDEO_PACK_VERSION}-arm64.zip`,
    );
  });

  it('refuses to build a URL from a malformed repo name and reports no source', () => {
    const { svc } = makeService({ urlOverride: null, githubRepo: 'evil.com/../x y' });
    expect(svc.resolveDownloadUrl()).toBeNull();
    expect(svc.getStatus().downloadAvailable).toBe(false);
    expect(svc.start()).toMatchObject({ ok: false, code: 'no_source' });
  });

  it('refuses on unsupported platforms', () => {
    const { svc } = makeService({ platformSupported: false });
    expect(svc.start()).toMatchObject({ ok: false, code: 'unsupported' });
  });
});

describe('VideoPackService install', () => {
  it('downloads, verifies, extracts and swaps in a valid pack', async () => {
    const { svc, packDir, root } = makeService();
    server.serve(goodZip());
    await install(svc);
    const s = svc.getStatus();
    expect(s.status).toMatchObject({ state: 'installed', packVersion: '2.0.0', remotionVersion: '4.0.547' });
    expect(s.installedPackVersion).toBe('2.0.0');
    expect(inspectPackQuick(packDir, '0.1.0').kind).toBe('ok');
    expect(fs.statSync(path.join(packDir, 'chrome-headless-shell/chrome-headless-shell')).mode & 0o111).not.toBe(0);
    // 暫存檔都清掉
    expect(fs.readdirSync(root)).toEqual(['video-pack']);
    expect(server.requests).toEqual(['/pack.zip.sha256', '/pack.zip']);
  });

  it('reports download progress with percent and bytes while downloading', async () => {
    const { svc } = makeService();
    const zip = goodZip();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.serve(zip, { waitForRelease: gate });
    expect(svc.start().ok).toBe(true);
    await expect
      .poll(() => {
        const s = svc.getStatus().status;
        return s.state === 'downloading' && s.receivedBytes > 0;
      })
      .toBe(true);
    const mid = svc.getStatus().status;
    expect(mid.state).toBe('downloading');
    if (mid.state === 'downloading') {
      expect(mid.totalBytes).toBe(zip.length);
      expect(mid.receivedBytes).toBeGreaterThan(0);
      expect(mid.receivedBytes).toBeLessThanOrEqual(zip.length);
      expect(mid.percent).not.toBeNull();
    }
    expect(svc.start()).toMatchObject({ ok: false, code: 'busy' });
    release();
    await svc.whenIdle();
    expect(svc.getStatus().status.state).toBe('installed');
  });

  it('cancel stops the download, removes temp files and returns to the previous state', async () => {
    const { svc, packDir, root } = makeService();
    server.serve(goodZip(), { slowMs: 5000 });
    expect(svc.start().ok).toBe(true);
    await expect.poll(() => svc.getStatus().status.state).toBe('downloading');
    expect(svc.cancel()).toBe(true);
    await svc.whenIdle();
    expect(svc.getStatus().status.state).toBe('not_installed');
    expect(fs.existsSync(packDir)).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('SHA256 mismatch: keeps the old pack untouched and reports the error', async () => {
    const { svc, packDir, root } = makeService();
    await installOld(svc);
    const newFiles = fixturePackFiles({}, []).map((f) => (f.name === 'site/index.html' ? { ...f, data: 'NEW TEMPLATE' } : f));
    server.serve(buildZip(newFiles), { sha: sha256('something else') });
    await install(svc);
    const s = svc.getStatus();
    expect(s.status).toMatchObject({ state: 'error' });
    expect(s.status.state === 'error' && s.status.message).toMatch(/SHA256/);
    expect(s.installedPackVersion).toBe('2.0.0');
    expect(indexOf(packDir)).toBe('<html>template</html>');
    expect(fs.readdirSync(root)).toEqual(['video-pack']);
  });

  it('zip slip: rejects the archive, nothing escapes and the old pack is untouched', async () => {
    const { svc, packDir, root } = makeService();
    await installOld(svc);
    server.serve(buildZip([...fixturePackFiles(), { name: '../pwned.txt', data: 'evil' }]));
    await install(svc);
    expect(svc.getStatus().status).toMatchObject({ state: 'error' });
    expect(fs.existsSync(path.join(root, 'pwned.txt'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(root), 'pwned.txt'))).toBe(false);
    expect(indexOf(packDir)).toBe('<html>template</html>');
    expect(fs.readdirSync(root)).toEqual(['video-pack']);
  });

  it('symlink entry: rejects the archive and keeps the old pack', async () => {
    const { svc, packDir } = makeService();
    await installOld(svc);
    server.serve(buildZip([...fixturePackFiles(), { name: 'node_modules/evil', data: '/etc', mode: 0o120755 }]));
    await install(svc);
    const st = svc.getStatus().status;
    expect(st.state).toBe('error');
    expect(indexOf(packDir)).toBe('<html>template</html>');
  });

  it('incompatible manifest (app version out of range): rejected, old pack stays', async () => {
    const { svc, packDir } = makeService({ appVersion: '0.1.0' });
    await installOld(svc);
    server.serve(buildZip(fixturePackFiles({ appVersionMin: '9.0.0' })));
    await install(svc);
    const st = svc.getStatus();
    expect(st.status).toMatchObject({ state: 'error' });
    expect(st.status.state === 'error' && st.status.message).toMatch(/支援 App/);
    expect(st.installedPackVersion).toBe('2.0.0');
    expect(indexOf(packDir)).toBe('<html>template</html>');
  });

  it('manifest checksum mismatch inside the archive (tampered file): rejected, old pack stays', async () => {
    const { svc, packDir } = makeService();
    await installOld(svc);
    const files = fixturePackFiles().map((f) => (f.name === 'site/bundle.js' ? { ...f, data: 'console.log("tampered")' } : f));
    server.serve(buildZip(files));
    await install(svc);
    expect(svc.getStatus().status).toMatchObject({ state: 'error' });
    expect(indexOf(packDir)).toBe('<html>template</html>');
  });

  it('extra file that is not in the manifest: rejected', async () => {
    const { svc } = makeService();
    server.serve(buildZip([...fixturePackFiles(), { name: 'site/extra.js', data: 'x' }]));
    await install(svc);
    const st = svc.getStatus().status;
    expect(st.state === 'error' && st.message).toMatch(/清單以外/);
  });

  it('pack version different from what the app expects: rejected', async () => {
    const { svc } = makeService({ expectedPackVersion: '2.5.0' });
    server.serve(buildZip(fixturePackFiles()));
    await install(svc);
    const st = svc.getStatus().status;
    expect(st.state === 'error' && st.message).toMatch(/2\.5\.0/);
  });

  it('interrupted download (connection dropped mid-body): old pack stays, temp files removed', async () => {
    const { svc, packDir, root } = makeService();
    await installOld(svc);
    const zip = buildZip([...fixturePackFiles(), { name: 'site/big.bin', data: Buffer.alloc(200_000, 7), method: 0 }]);
    server.serve(zip, { truncateAt: 5000 });
    await install(svc);
    const st = svc.getStatus();
    expect(st.status).toMatchObject({ state: 'error' });
    expect(st.status.state === 'error' && st.status.next).toMatch(/網路/);
    expect(indexOf(packDir)).toBe('<html>template</html>');
    expect(fs.readdirSync(root)).toEqual(['video-pack']);
  });

  it('HTTP 404 gives a plain explanation and keeps state', async () => {
    const { svc, root } = makeService();
    server.serve(goodZip(), { status: 404 });
    await install(svc);
    const st = svc.getStatus().status;
    expect(st.state === 'error' && st.message).toMatch(/404/);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('a failed download followed by a good one clears the error and installs', async () => {
    const { svc } = makeService();
    server.serve(goodZip(), { sha: sha256('wrong') });
    await install(svc);
    expect(svc.getStatus().status.state).toBe('error');
    server.serve(goodZip());
    await install(svc);
    expect(svc.getStatus().status.state).toBe('installed');
  });

  it('re-download replaces an installed pack atomically', async () => {
    const { svc, packDir, root } = makeService();
    await installOld(svc);
    const files = fixturePackFiles().map((f) => (f.name === 'site/index.html' ? { ...f, data: '<html>v2</html>' } : f));
    // 更新 manifest 裡 index.html 的雜湊
    const manifestEntry = files.find((f) => f.name === 'manifest.json')!;
    const m = JSON.parse(String(manifestEntry.data));
    m.files['site/index.html'] = { sha256: sha256('<html>v2</html>'), size: Buffer.byteLength('<html>v2</html>') };
    manifestEntry.data = JSON.stringify(m);
    server.serve(buildZip(files));
    await install(svc);
    expect(svc.getStatus().status.state).toBe('installed');
    expect(indexOf(packDir)).toBe('<html>v2</html>');
    expect(fs.readdirSync(root)).toEqual(['video-pack']);
  });

  it('refuses to start or remove while a video is rendering', async () => {
    let busy = true;
    const { svc } = makeService({ isBusy: () => busy });
    server.serve(goodZip());
    expect(svc.start()).toMatchObject({ ok: false, code: 'render_busy' });
    expect(svc.remove()).toMatchObject({ ok: false, code: 'render_busy' });
    busy = false;
    await install(svc);
    busy = true;
    expect(svc.remove()).toMatchObject({ ok: false, code: 'render_busy' });
    expect(svc.getStatus().status.state).toBe('installed');
  });
});

describe('VideoPackService remove and recovery', () => {
  it('remove deletes the pack and clears an error state', async () => {
    const { svc, packDir } = makeService();
    await installOld(svc);
    expect(svc.remove()).toEqual({ ok: true });
    expect(fs.existsSync(packDir)).toBe(false);
    expect(svc.getStatus().status.state).toBe('not_installed');
    server.serve(goodZip(), { sha: sha256('wrong') });
    await install(svc);
    expect(svc.getStatus().status.state).toBe('error');
    svc.remove();
    expect(svc.getStatus().status.state).toBe('not_installed');
  });

  it('a pack broken after install is reported as incompatible with a next step', async () => {
    const { svc, packDir } = makeService();
    await installOld(svc);
    fs.rmSync(path.join(packDir, 'worker/compose-worker.mjs'));
    const st = svc.getStatus();
    expect(st.status).toMatchObject({ state: 'incompatible' });
    expect(st.installedPackVersion).toBeNull();
  });

  it('a pack for another app version is reported as incompatible', async () => {
    const { svc, packDir } = makeService();
    await installOld(svc);
    const upgraded = new VideoPackService({ packDir, appVersion: '0.0.1', githubRepo: null, urlOverride: null });
    expect(upgraded.getStatus().status).toMatchObject({ state: 'incompatible', packVersion: '2.0.0' });
  });

  it('startup recovers a pack left half-swapped (.old without packDir) and removes stale temp files', async () => {
    const { svc, packDir, root } = makeService();
    await installOld(svc);
    fs.renameSync(packDir, `${packDir}.old`);
    fs.mkdirSync(`${packDir}.tmp`);
    fs.writeFileSync(`${packDir}.zip.part`, 'junk');
    const again = new VideoPackService({ packDir, appVersion: '0.1.0', githubRepo: null, urlOverride: null });
    expect(again.getStatus().status.state).toBe('installed');
    expect(fs.readdirSync(root)).toEqual(['video-pack']);
  });
});

describe('VideoPackService bundled pack support', () => {
  async function makeBundled(packVersion = '2.0.0'): Promise<string> {
    const root = tmp();
    const zip = path.join(root, 'b.zip');
    fs.writeFileSync(zip, buildZip(fixturePackFiles({ packVersion })));
    const dir = path.join(root, 'bundled-video-pack');
    await extractZip(zip, dir);
    return dir;
  }

  it('uses bundled pack out of the box when user packDir is empty', async () => {
    const bundledPackDir = await makeBundled('2.0.0');
    const { svc } = makeService({ bundledPackDir });
    const s = svc.getStatus();
    expect(s.mode).toBe('pack');
    expect(s.installedPackVersion).toBe('2.0.0');
    expect(s.status).toMatchObject({ state: 'installed', packVersion: '2.0.0' });
    expect(svc.resolveActive()?.source).toBe('bundled');
  });

  it('refuses to remove when only bundled pack is present, never deleting bundledPackDir', async () => {
    const bundledPackDir = await makeBundled('2.0.0');
    const { svc } = makeService({ bundledPackDir });
    expect(svc.remove()).toMatchObject({ ok: false, code: 'bundled_only' });
    expect(fs.existsSync(path.join(bundledPackDir, 'manifest.json'))).toBe(true);
  });

  it('when no Release exists (HTTP 404), shows clear error while keeping bundled pack usable', async () => {
    const bundledPackDir = await makeBundled('2.0.0');
    const { svc } = makeService({ bundledPackDir });
    server.serve(goodZip(), { status: 404 });
    await install(svc);
    const s = svc.getStatus();
    expect(s.installedPackVersion).toBe('2.0.0');
    expect(s.status.state).toBe('error');
    if (s.status.state === 'error') {
      expect(s.status.message).toMatch(/404/);
      expect(s.status.next).toMatch(/內建/);
    }
    // 清除錯誤回到內建套件狀態
    expect(svc.remove()).toEqual({ ok: true });
    expect(svc.getStatus().status).toMatchObject({ state: 'installed', packVersion: '2.0.0' });
    expect(fs.existsSync(path.join(bundledPackDir, 'manifest.json'))).toBe(true);
  });

  it('prefers newer user-downloaded pack and reverts to bundled pack on remove', async () => {
    const bundledPackDir = await makeBundled('2.0.0');
    const { svc, packDir } = makeService({ bundledPackDir, expectedPackVersion: '2.1.0' });
    server.serve(buildZip(fixturePackFiles({ packVersion: '2.1.0' })));
    await install(svc);
    expect(svc.resolveActive()?.source).toBe('user');
    expect(svc.getStatus().status).toMatchObject({ state: 'installed', packVersion: '2.1.0' });
    expect(svc.remove()).toEqual({ ok: true });
    expect(fs.existsSync(packDir)).toBe(false);
    expect(svc.resolveActive()?.source).toBe('bundled');
    expect(svc.getStatus().status).toMatchObject({ state: 'installed', packVersion: '2.0.0' });
  });
});
