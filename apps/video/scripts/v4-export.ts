import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { Shot } from '../src/tutorial/common/narration.js';

const dir = resolve(process.argv[2]!);
const shots: Shot[] = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8'));
const support = process.env.TUTORIAL === 'V6';
if (shots.length !== (support ? 8 : 11)) throw Error('Incomplete shot list');
const total = shots.reduce((a, s) => a + s.seconds, 0);
const work = join(dir, 'work');
const master = join(work, 'masters');
const out = join(work, 'encoded.mp4');
const limit = Math.min(support ? 31_000_000 : 45_000_000, (total * 15_000_000) / 60);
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
    Number(v.nb_frames) !== 30 * seconds ||
    Math.abs(+v.duration - seconds) > 0.01
  )
    throw Error('Unexpected video format: ' + file);
  return info;
}
for (const { id, seconds } of shots) {
  checkVideo(join(master, id + '.mp4'), seconds);
  const png = probe(join(dir, 'shots', id + '.png')).streams[0];
  if (png.width !== 1920 || png.height !== 1080) throw Error('Invalid still ' + id);
}
const concat = join(master, 'cuts.txt');
writeFileSync(concat, shots.map(({ id }) => "file '" + id + ".mp4'").join('\n') + '\n');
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
  console.log('CRF', crf, size, 'bytes');
  if (size <= limit) break;
}
const info = checkVideo(out, total);
const audio = info.streams[1];
if (
  +info.format.size > limit ||
  audio.codec_name !== 'aac' ||
  Math.abs(+audio.duration - total) > 0.05 ||
  audio.channels !== 2
)
  throw Error('Check output size or soundtrack');
execFileSync('ffmpeg', ['-loglevel', 'error', '-xerror', '-i', out, '-f', 'null', '-'], { stdio: 'inherit' });
writeFileSync(join(work, 'probe.json'), JSON.stringify(info, null, 2));
renameSync(out, join(dir, support ? 'CycleEagleEye-V6-v3.mp4' : 'CycleEagleEye-V4-v3.mp4'));
