import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

// Chrome enforces a 500px minimum window width on macOS. The actual mobile viewport
// occupies the first 390px; do not center-crop the white gutter or scale the controls.
export const clips: Record<string, [string, number, number][]> = {
  S04: [['S04', 0, 10]],
  S05: [
    ['S05', 0, 4],
    ['closer', 4, 6],
  ],
  S06: [['S06', 0, 9]],
  S07: [['S07', 0, 9]],
  S08: [
    ['layers', 0, 3.4],
    ['cam', 0, 3.6],
    ['full', 0, 5],
  ],
  S09: [['S09', 0, 12]],
  S10: [['S10', 0, 10]],
  S11: [['S11', 0, 11]],
  S12: [
    ['S12', 0, 4],
    ['van2', 0, 5],
  ],
  S16: [['S16', 0, 5]],
};
export function prepare(dir: string) {
  const dest = join(dir, 'assets', 'phone');
  mkdirSync(dest, { recursive: true });
  for (const [id, parts] of Object.entries(clips)) {
    const sources = parts.flatMap(([name]) => ['-i', join(dir, 'assets', name + '.mp4')]);
    const filters = parts.map(
      ([, start, dur], i) =>
        `[${i}:v]crop=390:844:0:0,fps=30,trim=start_frame=${start * 30}:end_frame=${(start + dur) * 30},setpts=PTS-STARTPTS[p${i}]`,
    );
    const concat = parts.map((_, i) => `[p${i}]`).join('') + `concat=n=${parts.length}:v=1:a=0`;
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      ...sources,
      '-filter_complex',
      [...filters, concat].join(';'),
      '-threads',
      '3',
      '-c:v',
      'libx264',
      '-crf',
      '15',
      '-pix_fmt',
      'yuv420p',
      join(dest, id + '.mp4'),
    ]);
  }
}
