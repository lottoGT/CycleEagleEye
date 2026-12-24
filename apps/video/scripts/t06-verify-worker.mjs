// Verify the encoded frames, not just the timelines returned by the worker.
// node apps/video/scripts/t06-verify-worker.mjs OUT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
assert(path.isAbsolute(out));
const size = 72 * 128;
function decode(key) {
  const result = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-xerror',
      '-i',
      path.join(out, key + '.mp4'),
      '-vf',
      'scale=72:128:flags=area',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 96 * 1024 * 1024 },
  );
  assert.equal(result.length % size, 0);
  return result;
}
function error(a, b, i, j) {
  let sum = 0;
  for (let x = 0; x < size; x++) sum += Math.abs(a[i * size + x] - b[j * size + x]);
  return sum / size;
}
let input = decode('D');
for (const key of ['base', 'personal']) {
  const movie = path.join(out, key + '.mp4');
  const actual = decode(key);
  const { peaks, plan } = JSON.parse(fs.readFileSync(path.join(out, 'work', key, 'timing.json'), 'utf8'));
  const { outputStartFrame: start, outputEndFrame: end } = peaks[0];
  assert.equal(end - start, 480);
  assert.equal(input.length / size, plan.baseTotalFrames);
  assert.equal(actual.length / size, plan.outputTotalFrames);
  const play = [],
    summit = [],
    photos = [];
  for (const s of plan.slices) {
    if (s.kind === 'play') {
      for (let i = 0; i < s.durationFrames; i++) {
        const f = i + s.outputStartFrame;
        const mae = error(actual, input, f, i + s.baseFrame);
        play.push(mae);
        if (f >= start && f < end) summit.push(mae);
      }
    } else {
      const a = s.outputStartFrame,
        b = a + s.durationFrames;
      assert.equal(b - a, 60);
      const centerMae = error(actual, input, a + 30, s.baseFrame);
      assert(centerMae > 8, 'photo must change the picture');
      photos.push({ id: s.photo.id, start: a, end: b, centerMae });
      const expr = [a - 1, a, a + 30, b - 1, b].map((n) => 'eq(n,' + n + ')').join('+');
      execFileSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-i',
        movie,
        '-vf',
        "select='" + expr + "',scale=270:-2,tile=5x1:padding=2",
        '-frames:v',
        '1',
        path.join(out, key + '-' + s.photo.id + '.png'),
      ]);
    }
  }
  assert.equal(play.length, plan.baseTotalFrames);
  assert.equal(summit.length, 480);
  const stats = (arr) => ({
    frames: arr.length,
    max: Math.max(...arr),
    mean: arr.reduce((x, y) => x + y, 0) / arr.length,
  });
  const report = { key, play: stats(play), summit: { start, end, ...stats(summit) }, photos };
  fs.writeFileSync(path.join(out, key + '-alignment.json'), JSON.stringify(report, null, 2));
  console.log(report);
  assert(report.play.max < 5 && report.summit.max < 5, 'unexpected source frame or damaged picture');
  input = actual;
}
