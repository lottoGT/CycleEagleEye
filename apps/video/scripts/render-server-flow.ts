/**
 * 用 server 影片工作的實際渲染流程（RemotionMap3dRenderer → nice 子行程 compose-worker → 快取打包 → renderMedia）
 * 把一份 scene.json＋map.json 渲染成 3D 地圖版公版 MP4（T-20261201-01：驗證 720×1280 輸出）。
 *   node --import tsx apps/video/scripts/render-server-flow.ts --scene=<scene.json> --map=<map.json> --out=<mp4> --data-dir=<暫存資料夾> [--rider=<riderId>]
 * 不連 3300、不開 port；--data-dir 放打包快取（<data-dir>/recap/video-bundle），場景與地圖含座標，只放暫存，不可 commit。
 * 會印出檔案大小、片長、MB/分鐘、渲染耗時。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RecapMapLayer, RecapScene } from '@cgel/shared';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};

const { RemotionMap3dRenderer } = await import('../../server/src/recap/video/compose.js');
const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(arg('map')!, 'utf8')));
const out = path.resolve(arg('out')!);
const dataDir = path.resolve(arg('data-dir')!);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
const riderId = arg('rider') ?? null;

const t0 = Date.now();
let last = -1;
const renderer = new RemotionMap3dRenderer({ dataDir });
await renderer.render({
  jobId: 'server-flow-check',
  eventId: 'server-flow-check',
  riderId,
  template: 'map3d',
  scene,
  map,
  leaderRiderId: null,
  outFile: out,
  signal: new AbortController().signal,
  onProgress: (f) => {
    const pct = Math.floor(f * 10) * 10;
    if (pct !== last) {
      last = pct;
      process.stdout.write(`\r${pct}%`);
    }
  },
});
const sec = Math.round((Date.now() - t0) / 1000);
const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height:format=duration,size', '-of', 'json', out], { encoding: 'utf8' });
const info = JSON.parse(probe.stdout) as { streams: Array<{ width?: number; height?: number }>; format: { duration: string; size: string } };
const mb = Number(info.format.size) / 1024 / 1024;
const dur = Number(info.format.duration);
console.log(`\n完成 ${out}\n  尺寸 ${info.streams[0]?.width}×${info.streams[0]?.height}｜片長 ${dur.toFixed(1)} s｜${mb.toFixed(1)} MB｜${(mb / (dur / 60)).toFixed(1)} MB/分鐘｜渲染耗時 ${sec} s`);
