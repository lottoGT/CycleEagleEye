// node apps/video/scripts/t06-run.mjs /absolute/out A [compose-worker-config.json]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const [out, key, config] = process.argv.slice(2);
assert(path.isAbsolute(out));
const args = config
  ? ['apps/server/src/recap/video/compose-worker.ts', config]
  : ['apps/video/scripts/render-t06.ts', out, key, 'full'];
const start = performance.now();
const child = spawn(process.execPath, ['--import', 'tsx', '--import', './apps/video/scripts/t06-ports.mjs', ...args], {
  stdio: 'inherit',
});
let peakKiB = 0;
function sample() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((row) => row.trim().split(/\s+/).map(Number));
  const ids = new Set([child.pid]);
  for (const id of ids) for (const [pid, ppid] of rows) if (ppid === id) ids.add(pid);
  peakKiB = Math.max(
    peakKiB,
    rows.reduce((sum, [pid, , rss]) => sum + (ids.has(pid) ? rss : 0), 0),
  );
}
const timer = setInterval(sample, 500);
const code = await new Promise((resolve) => child.once('exit', resolve));
clearInterval(timer);
assert.equal(code, 0);
const wallMs = Math.round(performance.now() - start);
const movie = config ? JSON.parse(fs.readFileSync(config, 'utf8')).outFile : path.join(out, key + '.mp4');
const probe = JSON.parse(
  execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', movie]),
).streams[0];
const frames = Number(probe.nb_frames);
assert.equal(probe.width, 1080);
assert.equal(probe.height, 1920);
assert.equal(probe.r_frame_rate, '30/1');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const timing = config ? null : read(path.join(out, 'work', key, 'timing.json'));
if (config) assert.equal(read(read(config).resultFile).durationMs, Math.round((frames * 1000) / 30));
else assert.equal(frames, timing.frames);
const ms = timing?.ms ?? wallMs;
const report = { key, frames, seconds: frames / 30, ms, msPerFrame: ms / frames, wallMs, peakKiB };
console.log(report);
fs.writeFileSync(path.join(out, key + '-stats.json'), JSON.stringify(report, null, 2));
