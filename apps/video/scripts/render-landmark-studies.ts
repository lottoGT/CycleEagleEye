// 參考照片僅由本機 ffmpeg 拼入驗收圖，不進 bundle。
import { bundle } from '@remotion/bundler';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ASSET_SHEET_ENTRIES, COMPOSITION_PAINTED_ASSET_SHEET } from '../src/painted/LowpolyAssetSheet.js';

const root = process.argv[2]!;
const dir = path.join(root, 'work', 'studies');
fs.mkdirSync(dir, { recursive: true });
const serveUrl = await bundle({
  entryPoint: path.resolve('apps/video/src/index.ts'),
  webpackOverride: c => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
});
const browser = await openBrowser('chrome', { chromeMode: 'chrome-for-testing', chromiumOptions: { gl: 'angle' } });
const common = { serveUrl, port: 3975, puppeteerInstance: browser, logLevel: 'warn' as const };
const photos = ['wuling', 'geographic-center', 'betel-1-night-row', 'betel-2-glass-booth', 'betel-3-neon-booth'];
try {
  const composition = await selectComposition({ ...common, id: COMPOSITION_PAINTED_ASSET_SHEET });
  for (const [i, photo] of photos.entries()) {
    const id = ['wuling-monument', 'geographic-center-monument'][i] ?? 'betel-nut-stand';
    const frame = ASSET_SHEET_ENTRIES.findIndex(a => a.id === id);
    const output = (column: number) => path.join(dir, String(3*i+column)+'.png');
    execFileSync('ffmpeg', ['-loglevel','error','-y','-i',path.join(root,'ref',photo+'.jpg'),'-vf',
      'scale=720:720:force_original_aspect_ratio=decrease,pad=720:720:(ow-iw)/2:(oh-ih)/2:color=0x16202c', output(0)]);
    for (const medium of [false,true]) {
      await renderStill({ ...common, composition, frame, scale: 1.5, output: output(medium ? 2 : 1),
        inputProps: { landmarkStudy: true, medium, variant: i-2 } });
    }
  }
  execFileSync('ffmpeg', ['-loglevel','error','-y','-i',path.join(dir,'%d.png'),'-vf',
    'tile=3x5:padding=8:color=0x16202c','-frames:v','1',path.join(root,'landmarks-v4.png')]);
} finally {
  await browser.close({ silent: true });
  fs.rmSync(serveUrl, {recursive:true,force:true});
}
