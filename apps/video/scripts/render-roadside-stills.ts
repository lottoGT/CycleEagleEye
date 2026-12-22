/**
 * 三區驗收圖：npx tsx apps/video/scripts/render-roadside-stills.ts <輸出資料夾>
 * 加 --street 只拍台灣街景小物件近景。
 * 加 --benchmark 可單獨量測同一段市區 120 幀（兩個分頁、不計打包）。
 * 原合成長途 fixture 只有山峰、燈塔。以下建物為明列的假測試點，僅供本腳本使用。
 */
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { RecapScene, type RecapFeatureKind } from '@cgel/shared';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMPOSITION_RECAP_PAINTED, RECAP_VIDEO_FPS } from '../src/painted/constants.js';
import { buildSyntheticLongRouteSceneFixture } from '../src/painted/fixtures/syntheticLongRouteScene.js';
import { adaptRecapScene } from '../src/painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { sampleRouteAtDistance } from '../src/toon/routeMath.js';

const shots = [
  // 地區、空拍里程、左／右近景相對里程（公尺）
  ['urban', 641, 0, 0],          // 狗、陽台透天
  ['urban', 1186, -32, 0],       // 超商、騎樓透天
  ['plain', 1744, -2, -14],      // 貓、檳榔攤
  ['plain', 2198, 31, -9],       // 加油站、檳榔攤與鴿群
  ['mountain', 2748, 0, 32],     // 松鼠、小廟
  ['mountain', 3368, -30, 0],    // 農舍、獼猴
] as const;

function streetFixture() {
  const scene = buildSyntheticLongRouteSceneFixture(10);
  const a = adaptRecapScene(scene);
  const add = (kind: RecapFeatureKind, distM: number, sideM: number, heightM: number) => {
    const p = sampleRouteAtDistance(a.route, distM);
    scene.features!.push({
      kind, distM, sideM, heightM, name: null, eleM: null, assetId: null,
      lat: a.originLat - (p.z + p.rz * sideM) / a.metersPerDegLat,
      lng: a.originLng + (p.x + p.rx * sideM) / a.metersPerDegLng,
    });
  };
  for (const [zone, d] of shots) {
    if (zone === 'urban') {
      for (let i = 0; i < 6; i++) add('house', d - 38 + i * 10, 16, 7 + i % 3);
      add('apartment', d + 34, 19, 15);
      add('convenience_store', d - 32, -17, 4.5);
    } else if (zone === 'plain') {
      add('shed', d - 28, -18, 4.6);
      add('betel_nut_stand', d - 14, 12, 3.4);
      add('gas_station', d + 31, -20, 5.2);
    } else {
      add('shed', d - 30, -16, 4.6);
      add('temple', d + 32, 18, 5.4);
    }
  }
  return RecapScene.parse(scene);
}

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error('請指定截圖輸出資料夾');
  fs.mkdirSync(out, { recursive: true });
  const scene = streetFixture();
  const timeline = buildPaintedTimeline(scene, RECAP_VIDEO_FPS);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'painted-stills-'));
  try {
    const serveUrl = await bundle({
      entryPoint: path.resolve(import.meta.dirname, 'roadside-preview.tsx'),
      outDir: path.join(tmp, 'bundle'),
      publicDir: null,
      webpackOverride: c => ({
        ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
      }),
    });
    const chrome = {
      browserExecutable: process.env.RECAP_CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      chromeMode: 'chrome-for-testing' as const,
      chromiumOptions: { gl: 'angle' as const },
    };
    const browser = await openBrowser('chrome', chrome);
    try {
      const common = { ...chrome, serveUrl, inputProps: { scene }, puppeteerInstance: browser };
      const composition = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
      if (process.argv.includes('--benchmark')) {
        const startFrame = Math.round(timeline.videoMsAtRouteDist(641) * RECAP_VIDEO_FPS / 1000) - 20;
        const start = performance.now();
        await renderMedia({
          ...common, composition, frameRange: [startFrame, startFrame + 119],
          codec: 'h264', crf: 19, concurrency: 2, isProduction: false,
          outputLocation: path.join(tmp, 'urban.mp4'),
        });
        console.log(`urban frames ${startFrame}–${startFrame + 119}: ${((performance.now() - start) / 120).toFixed(1)} ms/frame`);
        return;
      }
      const detail = await selectComposition({ ...common, id: 'roadside-detail' });
      if (process.argv.includes('--street')) {
        // 名稱、里程、目標高度、相機縱距／側距／仰高、目標側距、視角
        for (const [name, dist, targetY, ...view] of [
          ['urban-roofs', 633, 4.4, -10, -4, 8, 14, 34],
          ['urban-tanks', 1163, 6.4, 8, 0, 9, 16, 36],
          ['urban-arcade', 1178, 3.2, -8, -1, 1.4, 13, 32],
          ['urban-poles', 1189, 4, -23, 1, 4, 10, 31],
          ['urban-apartment', 675, 6, 12, -3, 3, 16, 42],
          ['plain-neon', 1730, 1.6, -10, -5, 2.7, 12, 14],
        ] as const) {
          // 檳榔攤選在車隊抵達之前，讓避擋邏輯保留完整亭高。
          const riderDist = name === 'plain-neon' ? dist - 40 : dist;
          const frame = Math.round(timeline.videoMsAtRouteDist(riderDist) * RECAP_VIDEO_FPS / 1000) + 3;
          const inputProps = { scene, frame, dist, side: 1, targetY, view };
          const output = path.join(out, `${name}-${dist}m.png`);
          await renderStill({ ...common, composition: { ...detail, props: inputProps }, inputProps, output, isProduction: false });
          console.log(output);
        }
        return;
      }
      for (const [zone, dist] of shots) {
        const frame = Math.round(timeline.videoMsAtRouteDist(dist) * RECAP_VIDEO_FPS / 1000) + 3;
        const output = path.join(out, `${zone}-${dist}m-f${frame}.png`);
        await renderStill({ ...common, composition, frame, output, scale: 2, isProduction: false });
        console.log(output);
      }
      fs.mkdirSync(path.join(out, 'details'), { recursive: true });
      // 與空拍相同格號，僅拉近相機、移除 HUD，方便檢查建築立面與路旁動作。
      for (const [zone, d, left, right] of shots) {
        const frame = Math.round(timeline.videoMsAtRouteDist(d) * RECAP_VIDEO_FPS / 1000) + 3;
        for (const side of [-1, 1]) {
          const offset = side < 0 ? left : right;
          const inputProps = { scene, frame, dist: d + offset, side, targetY: d === 2748 && side < 0 ? 5 : 2 };
          const output = path.join(out, 'details', `${zone}-${d}m-${side < 0 ? 'left' : 'right'}.png`);
          await renderStill({ ...common, composition: { ...detail, props: inputProps }, inputProps, output, isProduction: false });
          console.log(output);
        }
      }
    } finally {
      await browser.close({ silent: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
