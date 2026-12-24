import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import type { Shot } from '../src/tutorial/common/narration.js';
import { V2_SLOTS_REPO_REL_DIR } from '../src/tutorial/v2/slots.js';
import { buildDefaultV2Shots, COMPOSITION_V2_ARCH, COMPOSITION_V2_INSTALL } from '../src/tutorial/v2/V2Video.js';
import { stageV2SlotsToPublicDir } from './v2-slots-fs.js';

if (!process.execArgv.some((s) => s.endsWith('v2-ports.cjs'))) {
  throw Error('Use --require ./scripts/tutorial-capture/v2-ports.cjs (ports restricted to 3920-3929)');
}

const dir = resolve(process.argv[2]!);
const mode = process.argv[3];
const targetShotIds = process.argv.slice(4);

if (!['stills', 'proof', 'render', 'arch', 'replace'].includes(mode ?? '')) {
  throw Error('Usage: v2-render.ts <outputDir> <stills|proof|render|arch|replace> [S01 S02 ...]');
}
if (mode === 'replace' && targetShotIds.length === 0) {
  throw Error('replace mode requires at least one shotId, e.g.: replace S03');
}

const captionsPath = join(dir, 'captions.json');
const shots: Shot[] = existsSync(captionsPath)
  ? (JSON.parse(readFileSync(captionsPath, 'utf8')) as Shot[])
  : buildDefaultV2Shots();

const slotsDir = resolve(process.env.V2_SLOTS_DIR ?? V2_SLOTS_REPO_REL_DIR);
mkdirSync(slotsDir, { recursive: true });
const publicDir = join(dir, 'work', 'public');
const { slots, entries } = stageV2SlotsToPublicDir(publicDir, slotsDir);
console.log(
  `[v2-render] slotsDir=${slotsDir} activeSlots=${
    entries.length ? entries.map((e) => `${e.slotId}(${e.kind})`).join(', ') : '(none - using placeholders)'
  }`,
);

const serveUrl = await bundle({
  entryPoint: resolve('apps/video/src/tutorial/v2/index.tsx'),
  publicDir,
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});

const browser = await openBrowser('chrome');
const baseOptions = {
  serveUrl,
  puppeteerInstance: browser,
  port: 3920,
  inputProps: { shots, slots },
  timeoutInMilliseconds: 120000,
};

// 每鏡代表靜態圖的 cue 索引與進度（讓截圖落在最具代表性的紅框／動畫畫面）
const stillCueIdx = [1, 2, 1, 1, 4, 1, 3, 2, 2, 1, 2, 1];
const stillProgress = [0.6, 0.55, 0.55, 0.55, 0.65, 0.55, 0.6, 0.6, 0.6, 0.55, 0.55, 0.6];

try {
  if (mode === 'arch') {
    const archComp = await selectComposition({ ...baseOptions, id: COMPOSITION_V2_ARCH });
    mkdirSync(dir, { recursive: true });
    const outArch = join(dir, 'v2-architecture.png');
    await renderStill({
      ...baseOptions,
      composition: archComp,
      frame: 0,
      output: outArch,
      imageFormat: 'png',
    });
    console.log(`[v2-render] architecture PNG -> ${outArch}`);
  } else {
    const composition = await selectComposition({ ...baseOptions, id: COMPOSITION_V2_INSTALL });
    const mastersDir = join(dir, 'work', 'masters');
    const proofDir = join(dir, 'work', 'proof');
    const shotsDir = join(dir, 'shots');
    mkdirSync(mastersDir, { recursive: true });
    mkdirSync(proofDir, { recursive: true });
    mkdirSync(shotsDir, { recursive: true });

    let frame = 0;
    for (const [i, s] of shots.entries()) {
      const start = frame;
      const durFrames = Math.round(s.seconds * 30);
      frame += durFrames;
      if (targetShotIds.length > 0 && !targetShotIds.includes(s.id)) continue;
      console.log(`[v2-render] ${mode} ${s.id} (frames ${start}..${frame - 1}) ${new Date().toISOString()}`);

      const doStill = mode === 'stills' || mode === 'replace';
      const doProof = mode === 'proof';
      const doRender = mode === 'render' || mode === 'replace';

      if (doStill) {
        const j = Math.min(stillCueIdx[i] ?? 0, s.cues.length - 1);
        const cue = s.cues[j]!;
        const ms = cue.startMs + (cue.endMs - cue.startMs) * (stillProgress[i] ?? 0.55);
        await renderStill({
          ...baseOptions,
          composition,
          frame: Math.min(frame - 1, start + Math.round(ms * 0.03)),
          output: join(shotsDir, `${s.id}.png`),
          imageFormat: 'png',
        });
      }

      if (doProof) {
        for (const [j, cue] of s.cues.entries()) {
          const ms = cue.startMs + (cue.endMs - cue.startMs) * 0.55;
          await renderStill({
            ...baseOptions,
            composition,
            frame: Math.min(frame - 1, start + Math.round(ms * 0.03)),
            output: join(proofDir, `${s.id}-${j}.png`),
            imageFormat: 'png',
          });
        }
      }

      if (doRender) {
        await renderMedia({
          ...baseOptions,
          composition,
          frameRange: [start, frame - 1],
          outputLocation: join(mastersDir, `${s.id}.mp4`),
          codec: 'h264',
          crf: 16,
          concurrency: 2,
          muted: true,
          offthreadVideoThreads: 1,
          jpegQuality: 96,
          x264Preset: 'veryfast',
        });
      }
    }
  }
} finally {
  await browser.close({ silent: true });
  rmSync(serveUrl, { recursive: true, force: true });
}

if (mode === 'replace') {
  console.log(`[v2-render] re-exporting full video after replacing ${targetShotIds.join(', ')}...`);
  execFileSync('node', ['--import', 'tsx', resolve('apps/video/scripts/v2-export.ts'), dir], {
    stdio: 'inherit',
  });
}
