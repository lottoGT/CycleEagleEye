/**
 * 3D 地圖版（recap-map3d）本機看畫面：用 fixture 場景與合成地圖，渲染幾張靜態畫格（或整支影片）。
 * 用法（repo 根目錄）：
 *   --scene-file=<scene.json> --map-file=<map.json> 可改用真實場景（暫存資料夾，不可 commit）
 *   npx tsx apps/video/scripts/render-map3d.ts --frames=10,200,420 [--scene=yms|long] [--shift-hours=10] [--rider=r1] [--out=<資料夾>]
 *   npx tsx apps/video/scripts/render-map3d.ts --video [--out=<資料夾>]
 * 注意：只開一個 headless Chrome（concurrency 1）；輸出預設在系統暫存資料夾，不寫進 repo。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { COMPOSITION_RECAP_MAP3D } from '../src/map3d/constants.js';
import { adaptRecapScene } from '../src/painted/sceneAdapter.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';
import { buildSyntheticMapLayer } from '../src/map3d/fixtures/syntheticMapLayer.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../src/painted/fixtures/yangmingshanScene.js';
import { SYNTHETIC_300KM_SCENE_FIXTURE } from '../src/painted/fixtures/syntheticLongRouteScene.js';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const flag = (name: string) => process.argv.slice(2).includes(`--${name}`);

function shiftScene(scene: RecapScene, hours: number): RecapScene {
  const d = hours * 3600_000;
  return {
    ...scene,
    event: { ...scene.event, startsAt: scene.event.startsAt + d, endsAt: scene.event.endsAt + d },
    tracks: scene.tracks.map((t) => ({ ...t, points: t.points.map((p) => ({ ...p, t: p.t + d })) })),
    cuts: scene.cuts.map((c) => ({ ...c, trackEndsAt: c.trackEndsAt === null ? null : c.trackEndsAt + d })),
  };
}

async function main() {
  const chromePath = process.env.RECAP_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = arg('out', path.join(os.tmpdir(), 'map3d-stills'))!;
  fs.mkdirSync(outDir, { recursive: true });
  let scene = arg('scene', 'yms') === 'long' ? SYNTHETIC_300KM_SCENE_FIXTURE : YANGMINGSHAN_SCENE_FIXTURE;
  const riderId = arg('rider', '') || null;
  // --scene-file / --map-file：用真實的場景與地圖 JSON（RecapScene、RecapMapLayer；含座標，只放暫存資料夾，不可 commit）
  const sceneFile = arg('scene-file', '');
  const mapFile = arg('map-file', '');
  if (sceneFile) scene = RecapScene.parse(JSON.parse(fs.readFileSync(sceneFile, 'utf8')));
  const shift = Number(arg('shift-hours', '0'));
  if (shift) scene = shiftScene(scene, shift);
  const map = mapFile ? RecapMapLayer.parse(JSON.parse(fs.readFileSync(mapFile, 'utf8'))) : buildSyntheticMapLayer(scene);
  const tl = buildMap3dTimeline(scene, 30, adaptRecapScene(scene, { leaderRiderId: riderId }), { leaderRiderId: riderId, riderId });
  console.log(tl.segments.filter((x) => ['intro', 'ride', 'ascend', 'finish'].includes(x.kind)).map((x) => `${x.kind} ${x.startFrame}-${x.endFrame}`).join(' | '), 'finishEnd', tl.finishEndFrame);
  const inputProps = { scene, map, leaderRiderId: null, riderId } as unknown as Record<string, unknown>;

  const serveUrl = await bundle({
    entryPoint: path.join(root, 'src/index.ts'),
    webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
  });
  const browser = await openBrowser('chrome', { browserExecutable: chromePath, chromeMode: 'chrome-for-testing', chromiumOptions: { gl: 'angle' } });
  try {
    const composition = await selectComposition({ serveUrl, puppeteerInstance: browser, id: COMPOSITION_RECAP_MAP3D, inputProps, logLevel: 'warn' });
    console.log(`總格數 ${composition.durationInFrames}（${(composition.durationInFrames / composition.fps).toFixed(1)} 秒）`);
    if (flag('video')) {
      const file = path.join(outDir, 'recap-map3d.mp4');
      const t0 = Date.now();
      await renderMedia({ serveUrl, puppeteerInstance: browser, composition, inputProps, codec: 'h264', crf: 19, concurrency: 1, outputLocation: file, overwrite: true, logLevel: 'warn' });
      console.log(`完成 ${file}，耗時 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
      return;
    }
    const frames = (arg('frames', '30,200,420') ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
    for (const f of frames) {
      const file = path.join(outDir, `frame-${String(f).padStart(5, '0')}.png`);
      const t0 = Date.now();
      await renderStill({ serveUrl, puppeteerInstance: browser, composition, inputProps, frame: Math.min(f, composition.durationInFrames - 1), output: file, logLevel: 'warn' });
      console.log(`${file}  ${Date.now() - t0} ms`);
    }
  } finally {
    await browser.close({ silent: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
