import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildZip, fixturePackFiles, sha256 } from '../../apps/server/src/videoPack/testFixtures.js';
import { stageVideoPack } from './stage-video-pack.js';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-stage-vp-'));
  tmpDirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('stageVideoPack', () => {
  it('解壓並通過 manifest 深度驗證', async () => {
    const dir = tmp();
    const zipBuf = buildZip(fixturePackFiles());
    const zipPath = path.join(dir, 'pack.zip');
    fs.writeFileSync(zipPath, zipBuf);
    fs.writeFileSync(`${zipPath}.sha256`, `${sha256(zipBuf)}  pack.zip\n`);
    const destDir = path.join(dir, 'resources/video-pack');

    const res = await stageVideoPack({ zipPath, destDir, appVersion: '0.1.0' });
    expect(res.packVersion).toBe('1.0.0');
    expect(res.fileCount).toBe(7);
    expect(fs.existsSync(path.join(destDir, 'manifest.json'))).toBe(true);
    expect(fs.statSync(path.join(destDir, 'chrome-headless-shell/chrome-headless-shell')).mode & 0o111).not.toBe(0);
  });

  it('SHA256 不符時拒絕解壓', async () => {
    const dir = tmp();
    const zipBuf = buildZip(fixturePackFiles());
    const zipPath = path.join(dir, 'pack.zip');
    fs.writeFileSync(zipPath, zipBuf);
    fs.writeFileSync(`${zipPath}.sha256`, `${sha256('wrong')}  pack.zip\n`);
    const destDir = path.join(dir, 'resources/video-pack');

    await expect(stageVideoPack({ zipPath, destDir, appVersion: '0.1.0' })).rejects.toThrow(/SHA256/);
    expect(fs.existsSync(destDir)).toBe(false);
  });

  it('manifest 與 App 版本不相容時失敗並清除目標資料夾', async () => {
    const dir = tmp();
    const zipBuf = buildZip(fixturePackFiles({ appVersionMin: '9.0.0' }));
    const zipPath = path.join(dir, 'pack.zip');
    fs.writeFileSync(zipPath, zipBuf);
    fs.writeFileSync(`${zipPath}.sha256`, `${sha256(zipBuf)}  pack.zip\n`);
    const destDir = path.join(dir, 'resources/video-pack');

    await expect(stageVideoPack({ zipPath, destDir, appVersion: '0.1.0' })).rejects.toThrow(/驗證失敗/);
    expect(fs.existsSync(destDir)).toBe(false);
  });
});
