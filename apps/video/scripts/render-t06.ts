// node --import tsx --import ./apps/video/scripts/t06-ports.mjs apps/video/scripts/render-t06.ts OUT D still|preview|full|no-map|no-landmarks|no-elevation|f=1,2 [DEST]
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { RecapScene, RecapMapLayer } from '@cgel/shared';
import { bundleTemplate, sourceHash } from '../../server/src/recap/video/templateBundle.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';

const [out, key, mode, destArg] = process.argv.slice(2) as [string, string, string, string | undefined];
const dest = destArg ?? out;
const work = path.join(out, 'work');
const dir = path.join(work, key);
const destWorkDir = destArg ? path.join(dest, 'work', key) : dir;
fs.mkdirSync(destWorkDir, { recursive: true });
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
const scene = RecapScene.parse(
  read(mode === 'no-map' && !fs.existsSync(path.join(dir, 'scene.json')) ? 'base' : 'scene'),
);
const map = mode === 'no-map' ? null : RecapMapLayer.parse(read('map'));
if (mode === 'no-elevation') {
  scene.route!.forEach((p) => (p.eleM = null));
  scene.terrain = null;
  scene.places = [];
  scene.features?.forEach((p) => (p.eleM = null));
}
if (mode === 'no-landmarks') {
  scene.places = [];
  scene.features = scene.features?.filter((f) => !f.assetId && f.kind !== 'peak');
  if (map) map.labels = [];
}
const tl = buildPaintedTimeline(scene, 30);
const peaks = tl.summitSpotlights ?? [];
console.log(
  key,
  mode,
  tl.totalFrames,
  peaks.map((p) => [p.anchorDistM, p.outputStartFrame, p.outputEndFrame, p.slots.map((s) => s.riders.length)]),
);
const serveUrl = path.join(work, 'bundle-' + sourceHash(process.cwd()));
if (!fs.existsSync(path.join(serveUrl, 'index.html'))) {
  const empty = path.join(work, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  await bundleTemplate(process.cwd(), serveUrl, empty);
}
const browser = await openBrowser('chrome', { chromeMode: 'chrome-for-testing', chromiumOptions: { gl: 'angle' } });
try {
  const common = {
    serveUrl,
    port: 3972,
    puppeteerInstance: browser,
    inputProps: { scene, map },
    logLevel: 'warn' as const,
    timeoutInMilliseconds: 120000,
  };
  const composition = await selectComposition({ ...common, id: 'recap-painted' });
  if (composition.durationInFrames !== tl.totalFrames) throw Error('Timeline mismatch');
  const opts = { ...common, composition };
  const peak = peaks[0];
  if (mode === 'full' || mode === 'preview') {
    const full = mode === 'full';
    const start = peak ? peak.outputStartFrame + 8 : 225;
    const t0 = performance.now();
    await renderMedia({
      ...opts,
      outputLocation: full ? path.join(dest, key + '.mp4') : path.join(destWorkDir, 'preview.mp4'),
      frameRange: full ? undefined : [start, start + 59],
      codec: 'h264',
      concurrency: 2,
      crf: 19,
      scale: full ? 1 : 1 / 3,
      overwrite: true,
      onProgress: ({ renderedFrames: f }) => {
        if (f % 300 === 0) console.log(key, f, Math.round(performance.now() - t0));
      },
    });
    const ms = performance.now() - t0;
    if (full) {
      const ascend = tl.segments.find((s) => s.kind === 'ascend');
      const finish = tl.segments.find((s) => s.kind === 'finish');
      fs.writeFileSync(
        path.join(destWorkDir, 'timing.json'),
        JSON.stringify({
          frames: tl.totalFrames,
          ms,
          peaks,
          ascend: ascend ? [ascend.startFrame, ascend.endFrame] : null,
          finish: finish ? [finish.startFrame, finish.endFrame] : null,
        }),
      );
    }
    console.log('elapsed', ms);
  } else {
    const frames = mode.startsWith('f=')
      ? mode.slice(2).split(',').map(Number)
      : mode === 'still'
        ? [
            120,
            250,
            545,
            Math.floor(tl.finishEndFrame * 0.7),
            tl.finishEndFrame - 65,
            ...peaks.flatMap((p) =>
              p.slots
                .slice(0, 2)
                .flatMap((s) => [s.startFrame + 8, Math.floor((s.startFrame + s.endFrame) / 2), s.endFrame - 4]),
            ),
          ]
        : [250, peak ? peak.outputStartFrame + 26 : 525];
    for (const frame of frames) {
      console.log('still', frame);
      await renderStill({
        ...opts,
        frame,
        scale: 0.5,
        output: path.join(destWorkDir, mode.replace(/[^a-z0-9_-]/gi, '_') + '-' + frame + '.png'),
      });
    }
  }
} finally {
  await browser.close({ silent: true });
}
