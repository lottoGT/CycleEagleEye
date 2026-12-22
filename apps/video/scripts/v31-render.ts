import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { join, resolve } from 'node:path';
import { existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { shots } from '../src/tutorial/v31/plan.js';

const dir = resolve(process.argv[2]!);
const mode = process.argv[3];
const rawArgs = process.argv.slice(4);
const assetsIdx = rawArgs.indexOf('--assets');
const publicDir =
  assetsIdx >= 0 && rawArgs[assetsIdx + 1]
    ? resolve(rawArgs[assetsIdx + 1]!)
    : join(dir, 'assets');
const shotFilters = rawArgs.filter((_, i) => i !== assetsIdx && i !== assetsIdx + 1);

const inputProps = { subs: JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8')) };
// Representative still timestamps in the original baseLengths timeline; scaled proportionally per shot.
const baseFrames = [9.1, 4.9, 5.7, 2.5, 7, 5.1, 6, 9.2, 11.4, 8.9, 8, 7, 5, 4, 7, 2.5];
if (!existsSync(publicDir)) throw Error(`Missing assets dir: ${publicDir}`);

const serveUrl = await bundle({
  entryPoint: resolve('apps/video/src/tutorial/v31/index.tsx'),
  publicDir,
  webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
});
const browser = await openBrowser('chrome');
// Keep Remotion inside the 3950–3999 port range (also enforced by v31-ports.cjs).
const options = { serveUrl, puppeteerInstance: browser, port: 3965, inputProps };
try {
  const composition = await selectComposition({ ...options, id: 'V1-Mobile' });
  const dest = join(dir, 'work', 'masters');
  mkdirSync(dest, { recursive: true });
  mkdirSync(join(dir, 'shots'), { recursive: true });
  for (const [i, { id, start, seconds, baseSeconds }] of shots.entries()) {
    if (shotFilters.length > 0 && !shotFilters.includes(id)) continue;
    console.log(id, new Date().toISOString());
    if (mode === 'stills') {
      const scaledOffset = (baseFrames[i]! / baseSeconds) * seconds;
      await renderStill({
        ...options,
        composition,
        frame: Math.min(Math.round((start + seconds) * 30) - 1, Math.round((start + scaledOffset) * 30)),
        output: join(dir, 'shots', id + '.png'),
        imageFormat: 'png',
      });
    } else if (mode === 'render') {
      await renderMedia({
        ...options,
        composition,
        frameRange: [Math.round(start * 30), Math.round((start + seconds) * 30) - 1],
        outputLocation: join(dest, id + '.mp4'),
        codec: 'h264',
        crf: 15,
        concurrency: 4,
        muted: true,
        offthreadVideoThreads: 2,
        jpegQuality: 96,
        x264Preset: 'veryfast',
      });
    } else throw Error('Specify stills or render');
  }
} finally {
  await browser.close({ silent: true });
  rmSync(serveUrl, { recursive: true, force: true });
}
