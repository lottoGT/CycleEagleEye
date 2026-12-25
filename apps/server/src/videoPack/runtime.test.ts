import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { VIDEO_TOOLS_VERSION } from '@cgel/shared';
import { config } from '../config.js';
import { extractZip } from '../packCore/zip.js';
import { buildZip, fixturePackFiles } from './testFixtures.js';
import { activeVideoPack, activeVideoPackInfo, invalidateVideoPackCache, isRecapVideoAvailable, videoRuntime } from './runtime.js';

const mutable = config as unknown as {
  videoPackDir: string | null;
  videoPackBundledDir: string | null;
  recapVideoEnabled: boolean;
  packaged: boolean;
};
const orig = {
  dir: mutable.videoPackDir,
  bundledDir: mutable.videoPackBundledDir,
  enabled: mutable.recapVideoEnabled,
  packaged: mutable.packaged,
};
const tmpDirs: string[] = [];
afterEach(() => {
  mutable.videoPackDir = orig.dir;
  mutable.videoPackBundledDir = orig.bundledDir;
  mutable.recapVideoEnabled = orig.enabled;
  mutable.packaged = orig.packaged;
  invalidateVideoPackCache();
});
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

async function installedPackDir(packVersion = '2.0.0'): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-vrt-'));
  tmpDirs.push(root);
  const zip = path.join(root, 'p.zip');
  fs.writeFileSync(zip, buildZip(fixturePackFiles({ packVersion })));
  const dir = path.join(root, 'video-pack');
  await extractZip(zip, dir);
  return dir;
}

describe('video runtime selection', () => {
  it('without VIDEO_PACK_DIR: local environment, exactly the pre-pack behaviour', () => {
    mutable.videoPackDir = null;
    mutable.recapVideoEnabled = false;
    invalidateVideoPackCache();
    expect(activeVideoPack()).toBeNull();
    expect(isRecapVideoAvailable()).toBe(false);
    expect(videoRuntime()).toEqual({
      chromePath: config.recapChromePath,
      ffmpegPath: config.ffmpegPath,
      binariesDirectory: null,
      workerFile: null,
      packDir: null,
    });
    mutable.recapVideoEnabled = true;
    expect(isRecapVideoAvailable()).toBe(true);
  });

  it('with a valid pack: pack paths, feature on even though RECAP_VIDEO_ENABLED is off', async () => {
    const dir = await installedPackDir();
    mutable.videoPackDir = dir;
    mutable.recapVideoEnabled = false;
    invalidateVideoPackCache();
    expect(isRecapVideoAvailable()).toBe(true);
    const rt = videoRuntime()!;
    expect(rt.packDir).toBe(dir);
    expect(rt.chromePath).toBe(path.join(dir, 'chrome-headless-shell/chrome-headless-shell'));
    // 套件不含 ffmpeg：用下載來的影片工具資料夾
    expect(rt.binariesDirectory).toBe(path.join(config.dataDir, 'video-tools', VIDEO_TOOLS_VERSION));
    expect(rt.ffmpegPath).toBe(path.join(rt.binariesDirectory!, 'ffmpeg'));
    expect(rt.workerFile).toBe(path.join(dir, 'worker/compose-worker.mjs'));
  });

  it('VIDEO_PACK_DIR set but pack missing: feature off and no silent fallback to local tools', () => {
    mutable.videoPackDir = path.join(os.tmpdir(), 'cgel-no-such-pack');
    mutable.recapVideoEnabled = false;
    invalidateVideoPackCache();
    expect(isRecapVideoAvailable()).toBe(false);
    expect(videoRuntime()).toBeNull();
  });

  it('pack missing but RECAP_VIDEO_ENABLED=1 (developer override): local environment', () => {
    mutable.videoPackDir = path.join(os.tmpdir(), 'cgel-no-such-pack');
    mutable.recapVideoEnabled = true;
    invalidateVideoPackCache();
    expect(videoRuntime()?.packDir).toBeNull();
  });

  it('a pack that stops being valid is noticed after the cache is invalidated', async () => {
    const dir = await installedPackDir();
    mutable.videoPackDir = dir;
    invalidateVideoPackCache();
    expect(activeVideoPack()).not.toBeNull();
    fs.rmSync(path.join(dir, 'site/index.html'));
    invalidateVideoPackCache();
    expect(activeVideoPack()).toBeNull();
  });

  it('uses bundled pack when user pack is missing', async () => {
    const bundled = await installedPackDir('2.0.0');
    mutable.videoPackDir = path.join(os.tmpdir(), 'cgel-no-user-pack');
    mutable.videoPackBundledDir = bundled;
    mutable.recapVideoEnabled = false;
    mutable.packaged = true;
    invalidateVideoPackCache();
    expect(isRecapVideoAvailable()).toBe(true);
    const info = activeVideoPackInfo()!;
    expect(info.source).toBe('bundled');
    expect(info.paths.packDir).toBe(bundled);
    expect(videoRuntime()?.packDir).toBe(bundled);
  });

  it('prefers newer user-downloaded pack over bundled pack', async () => {
    const bundled = await installedPackDir('2.0.0');
    const user = await installedPackDir('2.1.0');
    mutable.videoPackBundledDir = bundled;
    mutable.videoPackDir = user;
    invalidateVideoPackCache();
    const info = activeVideoPackInfo()!;
    expect(info.source).toBe('user');
    expect(info.manifest.packVersion).toBe('2.1.0');
    expect(videoRuntime()?.packDir).toBe(user);
  });

  it('prefers newer bundled pack when user-downloaded pack is older', async () => {
    const bundled = await installedPackDir('2.2.0');
    const user = await installedPackDir('2.0.0');
    mutable.videoPackBundledDir = bundled;
    mutable.videoPackDir = user;
    invalidateVideoPackCache();
    const info = activeVideoPackInfo()!;
    expect(info.source).toBe('bundled');
    expect(info.manifest.packVersion).toBe('2.2.0');
    expect(videoRuntime()?.packDir).toBe(bundled);
  });

  it('falls back to bundled pack if user pack is broken', async () => {
    const bundled = await installedPackDir('2.0.0');
    const user = await installedPackDir('2.1.0');
    fs.rmSync(path.join(user, 'site/index.html'));
    mutable.videoPackBundledDir = bundled;
    mutable.videoPackDir = user;
    invalidateVideoPackCache();
    const info = activeVideoPackInfo()!;
    expect(info.source).toBe('bundled');
    expect(info.paths.packDir).toBe(bundled);
  });

  it('packaged mode disables video when both user and bundled packs are invalid', () => {
    mutable.videoPackDir = path.join(os.tmpdir(), 'cgel-missing-user');
    mutable.videoPackBundledDir = path.join(os.tmpdir(), 'cgel-missing-bundled');
    mutable.packaged = true;
    mutable.recapVideoEnabled = true;
    invalidateVideoPackCache();
    expect(isRecapVideoAvailable()).toBe(false);
    expect(videoRuntime()).toBeNull();
  });
});
