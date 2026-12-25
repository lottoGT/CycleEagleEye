/**
 * V3 靜態圖與逐鏡母檔。
 *   node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v3-render.ts <D> stills|proof|render [S05 …]
 * 素材格：apps/video/public/local-assets/tutorial/v3/slots/<slotId>.png|mp4（選附 <slotId>.json）。
 */
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Shot } from '../src/tutorial/common/narration.js';
import { FPS } from '../src/tutorial/v3/plan.js';
import { collectSlots, SLOT_DIR } from './v3-slots.js';

if (!process.execArgv.some((s) => s.endsWith('v4-ports.cjs'))) throw Error('Use --require ./scripts/tutorial-capture/v4-ports.cjs');

const [dirArg, mode, ...only] = process.argv.slice(2);
if (!dirArg || !['stills', 'proof', 'render'].includes(mode ?? '')) throw Error('用法見檔頭');
const dir = resolve(dirArg);
const assets = join(dir, 'assets');
const work = join(dir, 'work');
const shots: Shot[] = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8'));
const json = (path: string) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});

const slots = collectSlots(SLOT_DIR, (file) => {
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], { encoding: 'utf8' }));
  return info.streams[0] as { width: number; height: number };
});
rmSync(join(assets, 'slots'), { recursive: true, force: true });
mkdirSync(join(assets, 'slots'), { recursive: true });
for (const asset of Object.values(slots)) copyFileSync(join(SLOT_DIR, asset.file.slice('slots/'.length)), join(assets, asset.file));
console.log('[v3] 素材格：', Object.keys(slots).join('、') || '（全部示意畫面）');
writeFileSync(join(work, 'slots-used.json'), JSON.stringify(slots, null, 2));

const inputProps = {
  shots,
  rects: json(join(assets, 'setup-rects.json')),
  leftFocus: Object.fromEntries(['S05', 'S07', 'S09', 'S11', 'S13'].map((s) => [s, json(join(assets, `cmp-${s.toLowerCase()}-without.json`)).focus ?? []])),
  slots,
};

const serveUrl = await bundle({
  entryPoint: resolve('apps/video/src/tutorial/v3/index.tsx'),
  publicDir: assets,
  webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
});
const browser = await openBrowser('chrome');
const options = { serveUrl, puppeteerInstance: browser, port: 3940, inputProps, timeoutInMilliseconds: 120000 };

try {
  const composition = await selectComposition({ ...options, id: 'V3-HostKeys' });
  const masters = join(work, 'masters');
  for (const d of [masters, join(dir, 'shots'), join(work, 'proof')]) mkdirSync(d, { recursive: true });
  if (mode === 'stills' && !only.length) {
    const table = await selectComposition({ ...options, id: 'V3-Compare' });
    await renderStill({ ...options, composition: table, output: join(dir, 'v3-compare.png'), imageFormat: 'png' });
  }
  let frame = 0;
  for (const s of shots) {
    const start = frame;
    const length = Math.round(s.seconds * FPS);
    frame += length;
    if (only.length && !only.includes(s.id)) continue;
    console.log(s.id, new Date().toISOString());
    if (mode === 'render') {
      await renderMedia({
        ...options,
        composition,
        frameRange: [start, frame - 1],
        outputLocation: join(masters, s.id + '.mp4'),
        codec: 'h264',
        crf: 16,
        concurrency: 2,
        muted: true,
        offthreadVideoThreads: 1,
        jpegQuality: 96,
        x264Preset: 'veryfast',
      });
      continue;
    }
    // stills：每鏡一張（紅框都出現的尾段）；proof：每個字幕一張
    const times = mode === 'proof' ? s.cues.map((c, j) => [join(work, 'proof', `${s.id}-${j}.png`), c.startMs + (c.endMs - c.startMs) * 0.8] as const) : [[join(dir, 'shots', `${s.id}.png`), s.seconds * 1000 - 700] as const];
    for (const [output, ms] of times)
      await renderStill({ ...options, composition, frame: start + Math.min(length - 1, Math.round((ms * FPS) / 1000)), output, imageFormat: 'png' });
  }
} finally {
  await browser.close({ silent: true });
  rmSync(serveUrl, { recursive: true, force: true });
}
