/** 逐鏡母檔＋混音 → 成片。用法：node --import tsx apps/video/scripts/v3-export.ts <D> */
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Shot } from '../src/tutorial/common/narration.js';
import { FPS, SHOTS } from '../src/tutorial/v3/plan.js';

const dir = resolve(process.argv[2]!);
const shots: Shot[] = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8'));
if (shots.length !== SHOTS.length) throw Error(`鏡頭數不符：${shots.length}/${SHOTS.length}`);
const frames = shots.reduce((n, s) => n + Math.round(s.seconds * FPS), 0);
const total = frames / FPS;
const masters = join(dir, 'work', 'masters');
const probe = (file: string) =>
  JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }));

for (const s of shots) {
  const v = probe(join(masters, s.id + '.mp4')).streams[0];
  if (Number(v.nb_frames) !== Math.round(s.seconds * FPS)) throw Error(`${s.id} 母檔幀數與 captions.json 不符，請重新 render`);
}
const concat = join(masters, 'cuts.txt');
writeFileSync(concat, shots.map((s) => `file '${s.id}.mp4'`).join('\n') + '\n');

const out = join(dir, 'work', 'encoded.mp4');
const limit = Math.floor((total * 15_000_000) / 60);
for (const crf of [18, 20, 22, 24, 26]) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '1', '-i', concat, '-i', join(dir, 'mix.m4a'),
    '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '-1', '-c:v', 'libx264', '-threads', '4', '-preset', 'medium',
    '-crf', String(crf), '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out], { stdio: 'inherit' });
  console.log(`CRF ${crf}: ${statSync(out).size} bytes（上限 ${limit}）`);
  if (statSync(out).size <= limit) break;
}
const info = probe(out);
const [v, a] = info.streams;
if (v.width !== 1920 || v.height !== 1080 || v.r_frame_rate !== '30/1' || Number(v.nb_frames) !== frames) throw Error('畫面格式不符');
if (a.codec_name !== 'aac' || Math.abs(Number(a.duration) - total) > 0.08 || Number(info.format.size) > limit) throw Error('音軌或大小不符');
execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', out, '-f', 'null', '-'], { stdio: 'inherit' });
writeFileSync(join(dir, 'work', 'probe.json'), JSON.stringify(info, null, 2));
const final = join(dir, 'CycleEagleEye-V3-v1.mp4');
renameSync(out, final);
console.log(`[v3-export] ${final} ${(Number(info.format.size) / 1e6).toFixed(2)} MB, ${total.toFixed(2)}s，完整解碼通過`);
