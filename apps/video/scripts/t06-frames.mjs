// node apps/video/scripts/t06-frames.mjs OUT A [B ...]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const [out, ...keys] = process.argv.slice(2);
for (const key of keys) {
  const movie = path.join(out, key + '.mp4');
  const folder = path.join(out, 'frames', key);
  fs.mkdirSync(folder, { recursive: true });
  const { peaks, ascend, finish } = JSON.parse(fs.readFileSync(path.join(out, 'work', key, 'timing.json'), 'utf8'));
  function extract(label, expr, width, tile = '8x5') {
    const prefix = path.join(folder, label + '-');
    const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
    ffmpeg(
      '-i',
      movie,
      '-vf',
      `select='${expr}',scale=${width}:-2`,
      '-fps_mode',
      'vfr',
      '-start_number',
      '0',
      prefix + '%04d.png',
    );
    ffmpeg(
      '-start_number',
      '0',
      '-i',
      prefix + '%04d.png',
      '-vf',
      `tile=${tile}:padding=3:color=0x16202c`,
      '-fps_mode',
      'vfr',
      '-start_number',
      '1',
      path.join(out, key + '-' + label + '-%02d.png'),
    );
  }
  extract('1s', 'not(mod(n,30))', 270);
  if (ascend && finish) {
    const a0 = Math.max(0, ascend[0] - 30);
    const f1 = finish[1];
    extract('pullout', `between(n,${a0},${f1})*not(mod(n-${a0},30))`, 480, '4x4');
  }
  for (const [i, p] of peaks.entries()) {
    const a = p.outputStartFrame,
      b = p.outputEndFrame;
    extract('summit' + (i + 1), `between(n,${a},${b - 1})*(not(mod(n-${a},15))+eq(mod(n-${a},15),7))`, 360);
  }
  execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'apps/video/scripts/check-video-frames.ts',
      movie,
      '--json',
      path.join(out, key + '-check.json'),
    ],
    { stdio: 'inherit' },
  );
}
