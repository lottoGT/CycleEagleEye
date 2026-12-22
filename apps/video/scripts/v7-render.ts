import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { shots, type Subtitles } from '../src/tutorial/v7/plan.js';

if (!process.execArgv.some((s) => s.endsWith('v31-ports.cjs'))) {
  throw Error('Use --require ./scripts/tutorial-capture/v31-ports.cjs to enforce port range 3950-3999');
}

const dir = resolve(process.argv[2]!);
const mode = process.argv[3];
const rawArgs = process.argv.slice(4);
const assetsIdx = rawArgs.indexOf('--assets');
const publicDir =
  assetsIdx >= 0 && rawArgs[assetsIdx + 1] ? resolve(rawArgs[assetsIdx + 1]!) : join(dir, 'assets');
const shotFilters =
  assetsIdx >= 0 ? rawArgs.filter((_, i) => i !== assetsIdx && i !== assetsIdx + 1) : rawArgs;

if (!existsSync(publicDir)) throw Error(`Missing assets dir: ${publicDir}`);
const subs = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8')) as Subtitles;
const inputProps = { subs };

// Representative still timestamps in the baseLengths timeline; scaled proportionally per shot.
const baseFrames = [6.2, 13.6, 7.5, 8.2, 12.6, 7.0, 12.8, 8.0, 8.5];

const serveUrl = await bundle({
  entryPoint: resolve('apps/video/src/tutorial/v7/index.tsx'),
  publicDir,
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});
const browser = await openBrowser('chrome');
// Keep Remotion strictly inside 3950–3999 (enforced by v31-ports.cjs).
const options = { serveUrl, puppeteerInstance: browser, port: 3970, inputProps, timeoutInMilliseconds: 120000 };

try {
  const composition = await selectComposition({ ...options, id: 'V7-RecapVideo' });
  const dest = join(dir, 'work', 'masters');
  mkdirSync(dest, { recursive: true });
  mkdirSync(join(dir, 'shots'), { recursive: true });

  for (const [i, { id, start, seconds, baseSeconds }] of shots.entries()) {
    if (shotFilters.length > 0 && !shotFilters.includes(id)) continue;
    console.log('[v7-render]', mode, id, new Date().toISOString());
    if (mode === 'stills') {
      const scaledOffset = (baseFrames[i]! / baseSeconds) * seconds;
      await renderStill({
        ...options,
        composition,
        frame: Math.min(Math.round((start + seconds) * 30) - 1, Math.round((start + scaledOffset) * 30)),
        output: join(dir, 'shots', `${id}.png`),
        imageFormat: 'png',
      });
    } else if (mode === 'proof') {
      const pair = subs[id]!;
      for (const [j, cue] of pair.zh.entries()) {
        const ms = cue.startMs + (cue.endMs - cue.startMs) * 0.55;
        await renderStill({
          ...options,
          composition,
          frame: Math.min(Math.round((start + seconds) * 30) - 1, Math.round(start * 30 + ms * 0.03)),
          output: join(dir, 'work', `${id}-${j}.png`),
          imageFormat: 'png',
        });
      }
    } else if (mode === 'render') {
      await renderMedia({
        ...options,
        composition,
        frameRange: [Math.round(start * 30), Math.round((start + seconds) * 30) - 1],
        outputLocation: join(dest, `${id}.mp4`),
        codec: 'h264',
        crf: 15,
        concurrency: 4,
        muted: true,
        offthreadVideoThreads: 2,
        jpegQuality: 96,
        x264Preset: 'veryfast',
      });
    } else {
      throw Error('Specify stills, proof, or render');
    }
  }
} finally {
  await browser.close({ silent: true });
  rmSync(serveUrl, { recursive: true, force: true });
}
