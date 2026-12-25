import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertNoForbiddenFiles, findForbiddenFiles } from './check-forbidden-files.js';

let root = '';
beforeEach(() => (root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-forbid-'))));
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (rel: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), 'x');
};

/** 最小的 asar：pickle 表頭＋JSON 目錄 */
function writeAsar(rel: string, files: Record<string, unknown>) {
  const json = Buffer.from(JSON.stringify({ files }));
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), Buffer.concat([head, json, Buffer.alloc(padded - json.length)]));
}

describe('打包擋關：不可帶 FFmpeg', () => {
  it.each([
    'Contents/Resources/video-pack/node_modules/@remotion/compositor-darwin-arm64/package.json',
    'Contents/Resources/x/node_modules/a/node_modules/@remotion/compositor-linux-x64-gnu/index.js',
    'Contents/Resources/x/ffmpeg',
    'Contents/Resources/x/ffprobe',
    'Contents/Resources/x/libavcodec.dylib',
    'Contents/Resources/x/libavutil.59.dylib',
    'Contents/Resources/x/libswscale.dylib',
    'Contents/Resources/x/libx264.164.dylib',
    'Contents/Resources/x/libfdk-aac.dylib',
    'Contents/Resources/x/remotion',
  ])('擋下 %s', (rel) => {
    put(rel);
    expect(findForbiddenFiles(root)).toEqual([rel]);
    expect(() => assertNoForbiddenFiles(root)).toThrow(/FFmpeg/);
  });

  it('Electron 與 Chrome 自帶的 libffmpeg.dylib、renderer 的 JS 與 remotion 套件資料夾可以留', () => {
    put('Contents/Frameworks/Electron Framework.framework/Libraries/libffmpeg.dylib');
    put('Contents/Resources/video-pack/chrome-headless-shell/libffmpeg.dylib');
    put('Contents/Resources/video-pack/node_modules/@remotion/renderer/dist/compositor/compositor.js');
    put('Contents/Resources/video-pack/node_modules/@remotion/renderer/dist/ffmpeg-args.js');
    put('Contents/Resources/video-pack/node_modules/remotion/package.json');
    expect(findForbiddenFiles(root)).toEqual([]);
  });

  it('app.asar 裡面的也掃得到', () => {
    writeAsar('Contents/Resources/app.asar', {
      'main.mjs': { size: 1, offset: '0' },
      node_modules: { files: { '@remotion': { files: { 'compositor-darwin-arm64': { files: { ffmpeg: { size: 1, offset: '1' } } } } } } },
    });
    expect(findForbiddenFiles(root).some((f) => f.startsWith('Contents/Resources/app.asar/') && f.endsWith('/ffmpeg'))).toBe(true);
  });
});
