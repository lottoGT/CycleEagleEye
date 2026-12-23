// Compose the Edge 1040 full-page illustration from the approved 282×235 CIQ
// field and the existing device shell. Keep the type and icons at native size.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [dir, screenshots, shells] = process.argv.slice(2);
if (!dir || !screenshots || !shells) throw Error('Expected output directory, CIQ screenshots and v5 assets');
const width = 282;
const stride = width * 3;

for (const mode of ['light', 'dark']) {
  const src = join(screenshots, 'edge1040-b-z2-with-z4' + (mode === 'dark' ? '-dark' : '') + '.png');
  const file = `garmin-1040-${mode}.png`;
  const field = execFileSync('ffmpeg', [
    '-v', 'error', '-i', src, '-vf', 'format=rgb24,crop=282:235:59:132', '-f', 'rawvideo', '-',
  ]);
  const screen = Buffer.alloc(stride * 470);
  function row(x: number, w: number, from: number, to: number) {
    const offset = from * stride + x * 3;
    field.copy(screen, to * stride + x * 3, offset, offset + w * 3);
  }

  // CgelDashLogic.zoomDashLayout: chart above the 2×2 grid, right column
  // 26% wide. Expand the graph vertically, preserving all 90 sample columns.
  for (let y = 0; y < 470; y++) row(0, width, Math.floor(y / 2), y);

  // Expand only blank padding around the original badge, zone labels, and
  // metrics. The chart behind the power badge stays covered.
  function spread(x: number, w: number, top: number, end: number, gaps: [number, number][]) {
    let target = top * 2;
    for (let y = top; y < end; y++) {
      row(x, w, y, target++);
      const count = gaps.find(([at]) => at === y)?.[1] ?? 0;
      for (let i = 0; i < count; i++) row(x, w, y, target++);
    }
    if (target !== end * 2) throw Error('Invalid field padding');
  }
  spread(2, 95, 2, 46, [[3, 22], [44, 22]]);
  for (const [top, end] of [[2, 40], [41, 77], [78, 114]] as const) {
    const pad = (end - top) / 2;
    spread(186, 18, top, end, [[top + 1, pad], [end - 2, pad]]);
  }
  spread(0, 209, 117, 176, [[135, 29], [175, 30]]);
  spread(0, 209, 178, 235, [[198, 28], [234, 29]]);
  spread(211, 71, 0, 84, [[0, 26], [45, 30], [83, 28]]);
  spread(211, 71, 85, 159, [[105, 37], [158, 37]]);
  spread(211, 71, 160, 235, [[180, 37], [234, 38]]);

  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-i', join(shells, file),
    '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', '282x470', '-i', '-',
    '-filter_complex', '[1:v]scale=564:940:flags=lanczos[panel];[0:v][panel]overlay=100:204:format=rgb',
    '-frames:v', '1', join(dir, 'assets', file),
  ], { input: screen });
}
