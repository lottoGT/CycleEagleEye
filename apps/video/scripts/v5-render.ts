import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Shot } from '../src/tutorial/common/narration.js';

if (!process.execArgv.some((s) => s.endsWith('v4-ports.cjs'))) {
  throw Error('Use --require ./scripts/tutorial-capture/v4-ports.cjs');
}

const dir = resolve(process.argv[2]!);
const mode = process.argv[3];
const shots: Shot[] = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8'));
const assets = join(dir, 'assets');

const serveUrl = await bundle({
  entryPoint: resolve('apps/video/src/tutorial/v5/index.tsx'),
  publicDir: assets,
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});

const browser = await openBrowser('chrome');
const options = {
  serveUrl,
  puppeteerInstance: browser,
  port: 3940,
  inputProps: {
    shots,
    karooPair: existsSync(join(assets, 'karoo-pair.png')),
    karooMap: existsSync(join(assets, 'karoo-map.png')),
    karooChat: existsSync(join(assets, 'karoo-chat.png')),
  },
  timeoutInMilliseconds: 120000,
};

// Representative cue index and progress inside each of the 10 shots for shots/S01..S10.png
const stillCueIdx = [1, 3, 2, 2, 1, 1, 2, 3, 2, 1];
const stillProgress = [0.6, 0.55, 0.5, 0.55, 0.55, 0.5, 0.5, 0.65, 0.55, 0.55];

try {
  const composition = await selectComposition({ ...options, id: 'V5-RiderConnect' });
  const dest = join(dir, 'work', 'masters');
  mkdirSync(dest, { recursive: true });
  mkdirSync(join(dir, 'shots'), { recursive: true });
  let frame = 0;
  for (const [i, s] of shots.entries()) {
    const start = frame;
    frame += Math.round(s.seconds * 30);
    if (process.argv.length > 4 && !process.argv.slice(4).includes(s.id)) continue;
    console.log(s.id, new Date().toISOString());
    if (mode === 'render') {
      await renderMedia({
        ...options,
        composition,
        frameRange: [start, frame - 1],
        outputLocation: join(dest, s.id + '.mp4'),
        codec: 'h264',
        crf: 16,
        concurrency: 2,
        muted: true,
        offthreadVideoThreads: 1,
        jpegQuality: 96,
        x264Preset: 'veryfast',
      });
    } else if (mode === 'stills' || mode === 'proof') {
      const indices =
        mode === 'proof'
          ? s.cues.map((_, j) => j)
          : [Math.min(stillCueIdx[i] ?? 0, s.cues.length - 1)];
      for (const j of indices) {
        const cue = s.cues[j]!;
        const progress = mode === 'proof' ? 0.55 : (stillProgress[i] ?? 0.55);
        const ms = cue.startMs + (cue.endMs - cue.startMs) * progress;
        const output =
          mode === 'proof'
            ? join(dir, 'work', `${s.id}-${j}.png`)
            : join(dir, 'shots', `${s.id}.png`);
        await renderStill({
          ...options,
          composition,
          frame: start + Math.round(ms * 0.03),
          output,
          imageFormat: 'png',
        });
      }
    } else {
      throw Error('Specify proof, stills or render');
    }
  }
} finally {
  await browser.close({ silent: true });
  rmSync(serveUrl, { recursive: true, force: true });
}
