/**
 * 用影片工具裡那支精簡版 FFmpeg（node_modules 的 compositor，和使用者下載到的是同一版）實際拼接，
 * 再逐幀核對內容。它編譯時用了 --disable-filters，少掉很多一般 FFmpeg 有的濾鏡。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { stitchArgs } from './stitch.js';

function compositorDir(): string | null {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return null;
  try {
    return path.dirname(createRequire(import.meta.url).resolve('@remotion/compositor-darwin-arm64/package.json'));
  } catch {
    return null;
  }
}

const dir = compositorDir();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-stitch-'));
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

const FPS = 30;
const SIZE = 64;

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** 整張同一個灰階值的 PNG；灰階值用來認出是哪一幀 */
function grayPng(level: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + SIZE * 3, level);
  row[0] = 0;
  const raw = Buffer.concat(Array.from({ length: SIZE }, () => row));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** 解出第一個像素的紅色值（第一列第一個像素在任何 PNG 濾波下都等於原值） */
function firstPixel(png: Buffer): number {
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  return zlib.inflateSync(Buffer.concat(data))[1]!;
}

function ffmpeg(args: string[]): void {
  execFileSync(path.join(dir!, 'ffmpeg'), args, { cwd: dir!, stdio: ['ignore', 'ignore', 'pipe'] });
}

function clip(name: string, levels: number[]): string {
  const frames = fs.mkdtempSync(path.join(work, `${name}-`));
  levels.forEach((level, i) => fs.writeFileSync(path.join(frames, `${i}.png`), grayPng(level)));
  const out = path.join(work, `${name}.mp4`);
  ffmpeg(['-y', '-loglevel', 'error', '-framerate', String(FPS), '-start_number', '0', '-i', path.join(frames, '%d.png'), '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', out]);
  return out;
}

function decode(file: string): number[] {
  const frames = fs.mkdtempSync(path.join(work, 'out-'));
  ffmpeg(['-loglevel', 'error', '-i', file, '-start_number', '0', path.join(frames, '%d.png')]);
  return Array.from({ length: fs.readdirSync(frames).length }, (_, i) => firstPixel(fs.readFileSync(path.join(frames, `${i}.png`))));
}

describe.skipIf(!dir)('stitchArgs（用影片工具的 FFmpeg 實跑）', () => {
  it('照順序接起公版播放段與停格段，一幀不多一幀不少', () => {
    const base = Array.from({ length: 20 }, (_, i) => 20 + i * 8);
    const freezeA = [200, 200, 200, 200, 200];
    const freezeB = [230, 230, 230];
    const baseVideoFile = clip('base', base);
    const freezeClips = new Map([
      [1, clip('fa', freezeA)],
      [3, clip('fb', freezeB)],
    ]);
    const outFile = path.join(work, 'joined.mp4');

    ffmpeg(
      stitchArgs({
        baseVideoFile,
        freezeClips,
        fps: FPS,
        outFile,
        ops: [
          { kind: 'play', startFrame: 0, durationFrames: 7 },
          { kind: 'freeze', startFrame: 7, durationFrames: 5 },
          { kind: 'play', startFrame: 7, durationFrames: 6 },
          { kind: 'freeze', startFrame: 18, durationFrames: 3 },
          { kind: 'play', startFrame: 13, durationFrames: 7 },
        ],
      }),
    );

    const expected = [...base.slice(0, 7), ...freezeA, ...base.slice(7, 13), ...freezeB, ...base.slice(13, 20)];
    const actual = decode(outFile);
    expect(actual).toHaveLength(expected.length);
    actual.forEach((v, i) => expect(Math.abs(v - expected[i]!), `第 ${i} 幀 ${v} 應為 ${expected[i]}`).toBeLessThanOrEqual(3));
  });
});
