/**
 * 長途壓力測試的批次執行（T-30-04 B）：一份一份依序跑（不並行打 Overpass、渲染並行度 ≤ 2）：
 *   場景與地圖（server 的 longride-from-gpx.ts）→ 鏡頭與時間軸量測 → 渲染公版 3D 地圖版 → ffprobe → 抽 3 張畫格 → 一列總表。
 *   npx tsx apps/video/scripts/longride-batch.ts --work=<暫存資料夾> --video-out=<影片資料夾> --still-out=<截圖資料夾> --gpx-dir=<GPX 資料夾> [--only=89,135]
 * 每份的結果寫在 <work>/<代號>/row.json，全部的總表在 <work>/table.json。GPX 與場景含座標，只放在 <work>（暫存），不可 commit。
 * 渲染要開 headless Chrome：只有一個瀏覽器、並行度 2；峰值記憶體用 ps 每 4 秒加總「渲染程序與所有子程序」的 RSS。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name: string, def?: string) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const work = path.resolve(arg('work')!);
const videoOut = arg('video-out')!;
const stillOut = arg('still-out')!;
const gpxDir = arg('gpx-dir')!;
const only = (arg('only', '') ?? '').split(',').filter(Boolean);

const CASES = [
  { code: '89', gpx: 'Ironman_Kenting70_3_單車.gpx', video: 'longride-89.mp4' },
  // 135 km 等隊友的 GPX 一起測多人，預設跳過（--only=135 才跑）
  { code: '135', gpx: '8_27_如來神掌_逆騎.gpx', video: 'longride-135.mp4', skipByDefault: true },
  { code: '3xx', gpx: '東三塔_欣功門市棄賽.gpx', video: 'longride-3xx.mp4' },
  { code: '589', gpx: '神經病西三塔.gpx', video: 'longride-589.mp4' },
].filter((c) => (only.length === 0 ? !('skipByDefault' in c) : only.includes(c.code)));

function run(cmd: string, args: string[], logFile: string): Promise<number> {
  return new Promise((resolve) => {
    const log = fs.openSync(logFile, 'a');
    const p = spawn(cmd, args, { stdio: ['ignore', log, log], cwd: process.cwd() });
    p.on('close', (code) => resolve(code ?? 1));
  });
}

/** 渲染並量峰值記憶體（程序樹 RSS 加總，MB） */
function runWithMemory(cmd: string, args: string[], logFile: string): Promise<{ code: number; peakMb: number }> {
  return new Promise((resolve) => {
    const log = fs.openSync(logFile, 'a');
    const p = spawn(cmd, args, { stdio: ['ignore', log, log], cwd: process.cwd() });
    let peakKb = 0;
    const sample = () => {
      const ps = spawnSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).stdout.trim().split('\n');
      const rows = ps.map((l) => l.trim().split(/\s+/).map(Number)) as Array<[number, number, number]>;
      const kids = new Map<number, number[]>();
      for (const [pid, ppid] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
      const rss = new Map(rows.map(([pid, , r]) => [pid, r]));
      let sum = 0;
      const stack = [p.pid!];
      while (stack.length) {
        const id = stack.pop()!;
        sum += rss.get(id) ?? 0;
        stack.push(...(kids.get(id) ?? []));
      }
      peakKb = Math.max(peakKb, sum);
    };
    const timer = setInterval(sample, 4000);
    p.on('close', (code) => {
      clearInterval(timer);
      sample();
      resolve({ code: code ?? 1, peakMb: Math.round(peakKb / 1024) });
    });
  });
}

const sh = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' });

async function main() {
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(videoOut, { recursive: true });
  fs.mkdirSync(stillOut, { recursive: true });
  const table: unknown[] = [];
  for (const c of CASES) {
    const dir = path.join(work, c.code);
    fs.mkdirSync(dir, { recursive: true });
    const log = path.join(dir, 'batch.log');
    const row: Record<string, unknown> = { code: c.code };
    try {
      // 1. 場景與地圖（已有就沿用，不重打 Overpass）
      if (!fs.existsSync(path.join(dir, 'scene.json')) || !fs.existsSync(path.join(dir, 'map.json'))) {
        const t = Date.now();
        await run('npx', ['tsx', 'apps/server/scripts/longride-from-gpx.ts', `--gpx=${path.join(gpxDir, c.gpx)}`, `--code=${c.code}`, `--out=${dir}`], log);
        row.generateWallSec = Math.round((Date.now() - t) / 1000);
      }
      const stats = JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8'));
      row.gen = stats;
      if (!fs.existsSync(path.join(dir, 'scene.json'))) throw new Error(`沒有產生場景：${stats.error ?? 'unknown'}`);

      // 2. 量測
      const scene = path.join(dir, 'scene.json');
      sh('node', ['--import', 'tsx', 'apps/video/scripts/analyze-camera.ts', `--scene=${scene}`, '--template=map3d', `--json=${path.join(dir, 'cam.json')}`]);
      sh('node', ['--import', 'tsx', 'apps/video/scripts/analyze-uniform.ts', `--scene=${scene}`, `--json=${path.join(dir, 'uni.json')}`]);
      row.cam = fs.existsSync(path.join(dir, 'cam.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'cam.json'), 'utf8')) : null;
      row.uni = fs.existsSync(path.join(dir, 'uni.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'uni.json'), 'utf8')) : null;

      // 3. 渲染
      const outDir = path.join(dir, 'render');
      fs.mkdirSync(outDir, { recursive: true });
      const t = Date.now();
      const r = await runWithMemory('npx', ['tsx', 'apps/video/scripts/render-recap-check.ts', `--scene=${scene}`, `--map=${path.join(dir, 'map.json')}`, '--template=map3d', '--video', `--out=${outDir}`], log);
      row.renderSec = Math.round((Date.now() - t) / 1000);
      row.renderPeakMemMb = r.peakMb;
      row.renderExit = r.code;
      const mp4 = path.join(outDir, 'recap-map3d.mp4');
      if (r.code === 0 && fs.existsSync(mp4)) {
        const dest = path.join(videoOut, c.video);
        fs.copyFileSync(mp4, dest);
        const probe = sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size', '-of', 'json', dest]);
        const fmt = JSON.parse(probe.stdout).format as { duration: string; size: string };
        row.videoSec = +Number(fmt.duration).toFixed(1);
        row.videoMb = +(Number(fmt.size) / 1024 / 1024).toFixed(1);
        row.mbPerMin = +((Number(fmt.size) / 1024 / 1024) / (Number(fmt.duration) / 60)).toFixed(1);
        // 4. 3 張畫格：騎乘中段、終點前 2 秒（抵達）、拉遠後（全程入鏡）
        const total = Math.round(Number(fmt.duration) * 30);
        const frames = [Math.round(total * 0.35), Math.max(0, total - 105 - 270 - 30), total - 105 - 15];
        for (const [i, f] of frames.entries()) sh('ffmpeg', ['-y', '-v', 'error', '-i', dest, '-vf', `select=eq(n\\,${f})`, '-frames:v', '1', path.join(outDir, `still-${i + 1}.png`)]);
        row.stills = frames;
      }
    } catch (err) {
      row.error = err instanceof Error ? err.message : String(err);
    }
    fs.writeFileSync(path.join(dir, 'row.json'), JSON.stringify(row, null, 2));
    table.push(row);
    console.log(`完成 ${c.code}：${JSON.stringify({ videoSec: row.videoSec, videoMb: row.videoMb, renderSec: row.renderSec, mem: row.renderPeakMemMb, error: row.error ?? null })}`);
  }
  fs.writeFileSync(path.join(work, 'table.json'), JSON.stringify(table, null, 2));
}

void main();
