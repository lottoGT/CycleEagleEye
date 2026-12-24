import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Shot } from '../src/tutorial/common/narration.js';
import { V2_SHOTS } from '../src/tutorial/v2/plan.js';

const dir = resolve(process.argv[2]!);
const outName = process.argv[3] ?? 'CycleEagleEye-V2-v1.mp4';
const shots: Shot[] = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8'));
if (shots.length !== V2_SHOTS.length) {
  throw Error(`Incomplete V2 shot list: got ${shots.length}, expected ${V2_SHOTS.length}`);
}

const total = shots.reduce((a, s) => a + s.seconds, 0);
const work = join(dir, 'work');
const master = join(work, 'masters');
const out = join(work, 'encoded.mp4');
// 規格：每分鐘 <= 15 MB
const limit = Math.floor((total * 15_000_000) / 60);

function probe(file: string) {
  return JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {
      encoding: 'utf8',
    }),
  );
}

function checkVideo(file: string, seconds: number) {
  const info = probe(file);
  const v = info.streams[0];
  if (
    v.width !== 1920 ||
    v.height !== 1080 ||
    v.codec_name !== 'h264' ||
    v.r_frame_rate !== '30/1' ||
    Number(v.nb_frames) !== Math.round(30 * seconds) ||
    Math.abs(+v.duration - seconds) > 0.03
  ) {
    throw Error(
      `Unexpected video format: ${file} (${v.width}x${v.height}, ${v.codec_name}, ${v.r_frame_rate}, ${v.nb_frames}f vs ${Math.round(30 * seconds)}f, ${v.duration}s vs ${seconds}s)`,
    );
  }
  return info;
}

for (const { id, seconds } of shots) {
  checkVideo(join(master, `${id}.mp4`), seconds);
  const png = probe(join(dir, 'shots', `${id}.png`)).streams[0];
  if (png.width !== 1920 || png.height !== 1080) throw Error(`Invalid still: ${id}`);
}

const concat = join(master, 'cuts.txt');
writeFileSync(concat, shots.map(({ id }) => `file '${id}.mp4'`).join('\n') + '\n');

for (const crf of [17, 19, 21, 23, 25]) {
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      concat,
      '-i',
      join(dir, 'mix.m4a'),
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-map_metadata',
      '-1',
      '-c:v',
      'libx264',
      '-threads',
      '4',
      '-preset',
      'medium',
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'copy',
      '-movflags',
      '+faststart',
      out,
    ],
    { stdio: 'inherit' },
  );
  const size = statSync(out).size;
  console.log(`[v2-export] CRF ${crf}: ${(size / 1024 / 1024).toFixed(2)} MB (limit ${(limit / 1024 / 1024).toFixed(2)} MB)`);
  if (size <= limit) break;
}

const info = checkVideo(out, total);
const audio = info.streams[1];
if (
  +info.format.size > limit ||
  audio.codec_name !== 'aac' ||
  Math.abs(+audio.duration - total) > 0.08 ||
  audio.channels !== 2
) {
  throw Error(
    `Output check failed: size=${info.format.size}/${limit}, audio=${audio.codec_name} ${audio.duration}s ch=${audio.channels}`,
  );
}

// 完整解碼確認無壞幀
execFileSync('ffmpeg', ['-loglevel', 'error', '-xerror', '-i', out, '-f', 'null', '-'], { stdio: 'inherit' });

// 靜音檢測（乾聲與成片均不可有 >= 1.5s 無故靜音）
for (const [name, file] of [
  ['voice', join(dir, 'narration.wav')],
  ['movie', out],
] as const) {
  const log = execFileSync(
    'ffmpeg',
    ['-nostats', '-i', file, '-vn', '-af', 'silencedetect=noise=-35dB:d=1.5,ametadata=mode=print:file=-', '-f', 'null', '-'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  writeFileSync(join(work, `silencedetect-${name}.txt`), log || 'No silence >= 1.5s at -35 dB\n');
  if (log.includes('lavfi.silence_start')) {
    throw Error(`Long silence detected in ${name}:\n${log}`);
  }
}

writeFileSync(join(work, 'probe.json'), JSON.stringify(info, null, 2));
const finalPath = join(dir, outName);
renameSync(out, finalPath);
console.log(
  `[v2-export] OK -> ${finalPath} (${(+info.format.size / 1024 / 1024).toFixed(2)} MB, ${total.toFixed(2)}s, ${Math.round(total * 30)} frames)`,
);
