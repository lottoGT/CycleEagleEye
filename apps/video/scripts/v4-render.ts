import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { join, resolve } from 'node:path';
import { existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import type { Shot } from '../src/tutorial/common/narration.js';

if (!process.execArgv.some((s) => s.endsWith('v4-ports.cjs')))
  throw Error('Use --require ./scripts/tutorial-capture/v4-ports.cjs');
const support = process.env.TUTORIAL === 'V6';
const dir = resolve(process.argv[2]!);
const mode = process.argv[3];
const shots: Shot[] = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8'));
const serveUrl = await bundle({
  entryPoint: resolve('apps/video/src/tutorial', support ? 'v6' : 'v4', 'index.tsx'),
  publicDir: join(dir, 'assets'),
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});
const browser = await openBrowser('chrome');
const capture = (name: string) => JSON.parse(readFileSync(join(dir, 'assets', name + '.json'), 'utf8'));
const options = {
  serveUrl,
  puppeteerInstance: browser,
  port: 3940,
  inputProps: support ? { shots, karoo: existsSync(join(dir, 'assets', 'karoo.png')) } : {
    shots, pages: { eventForm: capture('eventForm'), eventLinks: capture('eventLinks') },
  },
  timeoutInMilliseconds: 120000,
};
try {
  const composition = await selectComposition({ ...options, id: support ? 'V6-Support' : 'V4-Host' });
  const dest = join(dir, 'work', 'masters');
  mkdirSync(dest, { recursive: true });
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
      const indices = mode === 'proof' ? s.cues.map((_, j) => j) : [(support ? [2,2,3,2,3,3,2,3] : [3, 2, 2, 2, 2, 3, 4, 2, 2, 5, 1])[i]!];
      for (const j of indices) {
        const cue = s.cues[j]!;
        const progress = support ? 0.67 : [0.5, 0.55, 0.48, 0.78, 0.55, 0.25, 0.34, 0.46, 0.4, 0.45, 0.72][i]!;
        const ms = cue.startMs + (cue.endMs - cue.startMs) * progress;
        const output =
          mode === 'proof' ? join(dir, 'work', s.id + '-' + j + '.png') : join(dir, 'shots', s.id + '.png');
        await renderStill({
          ...options,
          composition,
          frame: start + Math.round(ms * 0.03),
          output,
          imageFormat: 'png',
        });
      }
    } else throw Error('Specify proof, stills or render');
  }
} finally {
  await browser.close({ silent: true });
  rmSync(serveUrl, { recursive: true, force: true });
}
