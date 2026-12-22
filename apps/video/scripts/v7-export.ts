import { execFileSync } from 'node:child_process';
import { renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { shots, total } from '../src/tutorial/v7/plan.js';

const dir = resolve(process.argv[2]!);
const outFlagIdx = process.argv.indexOf('--out');
const outName =
  outFlagIdx >= 0 && process.argv[outFlagIdx + 1] ? process.argv[outFlagIdx + 1]! : 'CycleEagleEye-V7-v3.mp4';
const work = join(dir, 'work');
const master = join(work, 'masters');
const out = join(work, 'encoded.mp4');
// Spec: <= 15 MB per minute.
const limit = Math.round((total * 15_000_000) / 60);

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
    Math.abs(+v.duration - seconds) > 0.01
  ) {
    throw Error(`Unexpected video format (${seconds}s expected): ${file}`);
  }
  return info;
}

for (const { id, seconds } of shots) {
  checkVideo(join(master, `${id}.mp4`), seconds);
  const png = probe(join(dir, 'shots', `${id}.png`)).streams[0];
  if (png.width !== 1920 || png.height !== 1080) throw Error(`Invalid still ${id}`);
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
      '6',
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
  console.log('[v7-export] CRF', crf, size, 'bytes (limit', limit, 'bytes)');
  if (size <= limit) break;
}

const info = checkVideo(out, total);
const audio = info.streams[1];
if (
  +info.format.size > limit ||
  audio.codec_name !== 'aac' ||
  Math.abs(+audio.duration - total) > 0.05 ||
  audio.channels !== 2
) {
  throw Error('Check output size or soundtrack');
}

execFileSync('ffmpeg', ['-loglevel', 'error', '-xerror', '-i', out, '-f', 'null', '-'], { stdio: 'inherit' });
writeFileSync(join(work, 'probe.json'), JSON.stringify(info, null, 2));
renameSync(out, join(dir, outName));
console.log(`[v7-export] Exported ${total}s video (${(+info.format.size / 1_000_000).toFixed(2)} MB) -> ${join(dir, outName)}`);
