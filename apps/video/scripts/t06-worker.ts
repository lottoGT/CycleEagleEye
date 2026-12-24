// From the repository root after rendering D: node --import tsx apps/video/scripts/t06-worker.ts OUT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureBrowser } from '@remotion/renderer';
import { RecapScene } from '@cgel/shared';
import {
  buildPaintedTimeline,
  toTimelineSummary,
  buildPersonalPhotoPlan,
  applyPhotoPlanToTimelineSummary,
} from '../src/painted/timeline.js';
import type { PaintedTimelineSummary } from '../src/painted/types.js';

const out = process.argv[2]!;
assert(path.isAbsolute(out));
const work = path.join(out, 'work');
const dir = fs.mkdtempSync(path.join(work, 'worker-'));
const browser = await ensureBrowser({ chromeMode: 'chrome-for-testing' });
assert('path' in browser);
const { path: chromePath } = browser;
const ffmpegPath = execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim();
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
const sceneFile = path.join(work, 'D', 'scene.json');
const mapFile = path.join(work, 'D', 'map.json');
const tl = buildPaintedTimeline(RecapScene.parse(read(sceneFile)), 30);
assert.equal(tl.summitSpotlights?.length, 1);
const peak = tl.summitSpotlights![0]!;
assert.equal(peak.durationFrames, 480);
assert.equal(peak.slots.flatMap((s) => s.riders).length, 20);
assert.equal(read(path.join(out, 'D-stats.json')).frames, tl.totalFrames);

// Local JPEG fixtures from the fictional ride. No user photo or metadata is required.
function fixture(id: string, frame: number, routeDistM: number | null, caption: string, uploaderName: string) {
  const filePath = path.join(dir, id + '.jpg');
  execFileSync(ffmpegPath, [
    '-v',
    'error',
    '-i',
    path.join(out, 'D.mp4'),
    '-vf',
    "select='eq(n," + frame + ")',crop=1080:810:0:540",
    '-frames:v',
    '1',
    '-map_metadata',
    '-1',
    '-q:v',
    '2',
    filePath,
  ]);
  return { id, filePath, routeDistM, caption, uploaderName };
}

let start = peak.outputStartFrame;
let end = peak.outputEndFrame;
function run(key: 'base' | 'personal', timeline: PaintedTimelineSummary, photos: ReturnType<typeof fixture>[]) {
  const plan = buildPersonalPhotoPlan(
    timeline,
    photos.map((p) => ({ ...p, imageUrl: p.filePath })),
  );
  assert.equal(plan.inserts.length, photos.length);
  for (const i of plan.inserts) {
    assert.equal(i.pauseFrames, 60);
    assert(i.baseFrame <= start || i.baseFrame >= end);
  }
  const shift = plan.inserts.filter((i) => i.baseFrame <= start).reduce((sum, i) => sum + i.pauseFrames, 0);
  start += shift;
  end += shift;
  const config = path.join(dir, key + '-config.json');
  const resultFile = path.join(dir, key + '-result.json');
  const outFile = path.join(dir, key + '.mp4');
  write(config, {
    repoRoot: process.cwd(),
    cacheDir: path.join(dir, 'cache'),
    chromePath,
    ffmpegPath,
    resultFile,
    outFile,
    photos,
    ...(key === 'base'
      ? { mode: 'painted-base', sceneFile, mapFile }
      : { mode: 'painted-personal', baseVideoFile: path.join(dir, 'base.mp4'), timeline }),
  });
  console.log(
    config,
    'summit',
    start,
    end,
    'photos',
    plan.inserts.map((i) => [i.photo.id, i.outputStartFrame, i.pauseFrames]),
  );
  execFileSync(process.execPath, ['apps/video/scripts/t06-run.mjs', out, key, config], { stdio: 'inherit' });
  const result = read(resultFile);
  const stats = read(path.join(out, key + '-stats.json'));
  assert.equal(stats.frames, plan.outputTotalFrames);
  assert.equal(stats.frames, timeline.totalFrames + 60 * photos.length);
  if (key === 'base')
    assert.deepEqual(result.timeline, JSON.parse(JSON.stringify(applyPhotoPlanToTimelineSummary(timeline, plan))));
  fs.copyFileSync(outFile, path.join(out, key + '.mp4'));
  const target = path.join(work, key);
  fs.mkdirSync(target, { recursive: true });
  write(path.join(target, 'timing.json'), {
    frames: stats.frames,
    ms: stats.ms,
    peaks: [{ outputStartFrame: start, outputEndFrame: end }],
    plan,
  });
  return result.timeline as PaintedTimelineSummary;
}
const base = run('base', toTimelineSummary(tl), [fixture('host', 250, peak.anchorDistM * 0.5, '上山途中', '主辦')]);
assert.equal(start, peak.outputStartFrame + 60);
run('personal', base, [
  fixture('return', end + 120, peak.anchorDistM * 1.4, '下山回程', '小橘'),
  fixture('finish', tl.finishEndFrame - 190, null, '沿途回憶', '小橘'),
]);
assert.equal(start, peak.outputStartFrame + 60);
