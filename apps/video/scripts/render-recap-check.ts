/**
 * 用真實的 RecapScene 與 RecapMapLayer（從 server 的 recap/scene 與 recap/map 取得，含軌跡座標，不可 commit）
 * 渲染手繪版或 3D 地圖版的靜態畫格或整支影片，驗證鏡頭與環境建模。
 * 用法（repo 根目錄）：
 *   npx tsx apps/video/scripts/render-recap-check.ts --scene=<scene.json> --map=<map.json> --template=painted|map3d --frames=100,500 --out=<資料夾>
 *   npx tsx apps/video/scripts/render-recap-check.ts --scene=... --map=... --template=painted --video --out=<資料夾>
 *   map3d 可加 --pitch=<度> --pitch-min=<度> --pitch-max=<度> --ndc=<車手畫面垂直位置> 覆蓋鏡頭俯角（對照截圖用）。
 *   加 --crf=<數字>（map3d 預設 28＝與 server 相同，手繪版 26）調整位元率；--scale=<倍率> 輸出縮放（map3d 預設 2/3＝720×1280，與 server 影片工作相同；手繪版預設 1）；--range=<起>-<迄> 只渲染該段格數、--name=<檔名> 指定輸出檔名（量測 crf 與耗時用）；加 --list 只印時間軸。只開一個 headless Chrome（concurrency 預設 2，與 server 相同）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { COMPOSITION_RECAP_MAP3D, MAP3D_RENDER_CRF, MAP3D_RENDER_SCALE } from '../src/map3d/constants.js';
import { COMPOSITION_RECAP_PAINTED } from '../src/painted/constants.js';
import { adaptRecapScene } from '../src/painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const flag = (name: string) => process.argv.slice(2).includes(`--${name}`);

async function main() {
  const chromePath = process.env.RECAP_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const template = arg('template', 'painted')!;
  const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
  const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(arg('map')!, 'utf8')));
  const leaderRiderId = arg('leader', '') || null;
  const adapted = adaptRecapScene(scene, { leaderRiderId });
  const tl = template === 'map3d' ? buildMap3dTimeline(scene, 30, adapted, { leaderRiderId, riderId: null }) : buildPaintedTimeline(scene, 30, adapted, { leaderRiderId });
  console.log(
    tl.segments.map((x) => `${x.kind} ${x.startFrame}-${x.endFrame}`).join(' | '),
    'finishEnd',
    tl.finishEndFrame,
    `map: ${map.buildings.length} 建物 / ${map.areas.length} 區域 / ${map.roads.length} 道路`,
  );
  if (flag('list')) return;
  const outDir = arg('out')!;
  const scale = Number(arg('scale', template === 'map3d' ? String(MAP3D_RENDER_SCALE) : '1'));
  fs.mkdirSync(outDir, { recursive: true });
  const id = template === 'map3d' ? COMPOSITION_RECAP_MAP3D : COMPOSITION_RECAP_PAINTED;
  // 對照俯角（只有 map3d）：--pitch=<度> [--pitch-min=<度>] [--pitch-max=<度>] [--ndc=<車手畫面位置>]
  const numArg = (name: string) => (arg(name) !== undefined ? Number(arg(name)) : undefined);
  const cameraOverride = Object.fromEntries(
    Object.entries({ pitchDeg: numArg('pitch'), pitchMinDeg: numArg('pitch-min'), pitchMaxDeg: numArg('pitch-max'), subjectNdcY: numArg('ndc') }).filter(([, v]) => v !== undefined),
  );
  const inputProps = (template === 'map3d' ? { scene, map, leaderRiderId, riderId: null, ...(Object.keys(cameraOverride).length > 0 ? { cameraOverride } : {}) } : { scene, map, leaderRiderId }) as unknown as Record<string, unknown>;

  const serveUrl = await bundle({
    entryPoint: path.join(root, 'src/index.ts'),
    webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
  });
  const browser = await openBrowser('chrome', { browserExecutable: chromePath, chromeMode: 'chrome-for-testing', chromiumOptions: { gl: 'angle' } });
  try {
    const composition = await selectComposition({ serveUrl, puppeteerInstance: browser, id, inputProps, logLevel: 'warn' });
    console.log(`總格數 ${composition.durationInFrames}（${(composition.durationInFrames / composition.fps).toFixed(1)} 秒）`);
    if (flag('video')) {
      const file = path.join(outDir, arg('name', `recap-${template}.mp4`)!);
      const range = arg('range')?.split('-').map(Number);
      const t0 = Date.now();
      await renderMedia({
        serveUrl,
        puppeteerInstance: browser,
        composition,
        inputProps,
        codec: 'h264',
        crf: Number(arg('crf', template === 'map3d' ? String(MAP3D_RENDER_CRF) : '26')),
        scale,
        ...(range && range.length === 2 ? { frameRange: [range[0]!, range[1]!] as [number, number] } : {}),
        concurrency: Math.max(1, Math.min(2, Number(arg('concurrency', '2')))),
        outputLocation: file,
        overwrite: true,
        logLevel: 'warn',
        onProgress: ({ progress }) => {
          if (Math.round(progress * 100) % 10 === 0) process.stdout.write(`\r${Math.round(progress * 100)}%`);
        },
      });
      console.log(`\n完成 ${file}，耗時 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
      return;
    }
    const frames = (arg('frames', '30,200,420') ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
    for (const f of frames) {
      const file = path.join(outDir, `${template}-${String(f).padStart(5, '0')}.png`);
      const t0 = Date.now();
      await renderStill({ serveUrl, puppeteerInstance: browser, composition, inputProps, frame: Math.min(f, composition.durationInFrames - 1), output: file, scale, logLevel: 'warn' });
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
