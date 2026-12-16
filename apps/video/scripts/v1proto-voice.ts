/**
 * V1 旁白試配（T-20261205-04）：BreezyVoice 全片旁白＋與 macOS 美佳（現有 `tutorial-tts.ts` 流程）比較。
 *
 * 用法（repo 根目錄）：
 *   npx tsx apps/video/scripts/v1proto-voice.ts jobs        # 寫出 BreezyVoice 工作清單（套用注音修正）
 *   ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
 *       --jobs apps/video/public/local-assets/tutorial/v1proto/breezy/jobs.json \
 *       --out  apps/video/public/local-assets/tutorial/v1proto/breezy
 *   npx tsx apps/video/scripts/v1proto-voice.ts assemble    # 每鏡接成一個 WAV、全片旁白 WAV、narration.json
 *   npx tsx apps/video/scripts/v1proto-voice.ts compare     # 同三句用美佳合成並計時，排成比較音檔
 *
 * 輸出都在 `apps/video/public/local-assets/tutorial/v1proto/`（gitignore）；`--copy-to=<資料夾>` 另外複製成品。
 * `compare` 要呼叫 macOS `say`，沙盒裡會被擋，請在一般終端機執行。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toSpokenText } from '../src/tutorial/pronunciation.js';
import { LINE_GAP_SEC, narrationHash } from '../src/tutorial/timing.js';
import type { NarrationManifest } from '../src/tutorial/types.js';
import { buildComparison, normalizePeak } from '../src/tutorial/v1proto/audioMix.js';
import { breezyJobLines, BREEZY_RULES, COMPARE_LINES, findNarrationLine, V1_V2_NARRATION } from '../src/tutorial/v1proto/narration.js';
import { PROTO_VIDEO_ID, PROTO_VOICE } from '../src/tutorial/v1proto/timeline.js';
import { concatWithGaps, durationSec, encodeWav, parseWav, trimSilence, type PcmAudio } from '../src/tutorial/wav.js';
import { TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

const PROTO_DIR = path.join(TUTORIAL_ASSET_DIR, PROTO_VIDEO_ID);
const BREEZY_DIR = path.join(PROTO_DIR, 'breezy');
/** 鏡與鏡之間（全片旁白 WAV）停多久 */
const SHOT_GAP_SEC = 0.8;
/** 現有流程的預設聲音（`tutorial-tts.ts` 的 DEFAULT_VOICE） */
const MEIJIA = 'Meijia';
const SAY_RATE = 24000;

interface BreezyResults {
  engine: string;
  promptAudio: string;
  promptText: string;
  loadSec: number;
  device: string;
  lines: { id: string; text: string; modelInput: string; synthSec: number; audioSec: number; file: string }[];
}

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function readPcm(file: string): PcmAudio {
  return parseWav(new Uint8Array(fs.readFileSync(file)));
}

function readResults(): BreezyResults {
  const p = path.join(BREEZY_DIR, 'results.json');
  if (!fs.existsSync(p)) throw new Error(`還沒有 BreezyVoice 結果：${p}（先跑 synth_v1.py）`);
  return JSON.parse(fs.readFileSync(p, 'utf8')) as BreezyResults;
}

function writeJobs(): void {
  fs.mkdirSync(BREEZY_DIR, { recursive: true });
  const jobs = breezyJobLines();
  fs.writeFileSync(path.join(BREEZY_DIR, 'jobs.json'), `${JSON.stringify(jobs, null, 2)}\n`);
  for (const j of jobs) console.log(`[jobs] ${j.id.padEnd(16)} ${j.text}`);
  console.log(`[jobs] ${jobs.length} 句 → ${path.join(BREEZY_DIR, 'jobs.json')}`);
}

function assemble(): void {
  const results = readResults();
  const byId = new Map(results.lines.map((l) => [l.id, l]));
  const manifest: NarrationManifest = { videoId: PROTO_VIDEO_ID, voice: PROTO_VOICE, rate: 0, shots: {} };
  const shotAudios: PcmAudio[] = [];
  for (const shot of V1_V2_NARRATION) {
    const parts = shot.lines.map((_, i) => {
      const id = `${shot.id}-${i + 1}`;
      const r = byId.get(id);
      if (!r) throw new Error(`BreezyVoice 結果缺 ${id}`);
      return trimSilence(readPcm(path.join(BREEZY_DIR, r.file)));
    });
    const { audio, spans } = concatWithGaps(parts, LINE_GAP_SEC);
    const rel = `${PROTO_VIDEO_ID}/${shot.id}.wav`;
    fs.writeFileSync(path.join(TUTORIAL_ASSET_DIR, rel), encodeWav(audio));
    manifest.shots[shot.id] = {
      file: rel,
      textHash: narrationHash(shot.lines, PROTO_VOICE, 0),
      durationSec: Number(durationSec(audio).toFixed(3)),
      lines: spans.map((s) => ({ startSec: Number(s.startSec.toFixed(3)), endSec: Number(s.endSec.toFixed(3)) })),
    };
    shotAudios.push(audio);
    console.log(`[assemble] ${shot.id.padEnd(5)} ${durationSec(audio).toFixed(2)}s`);
  }
  fs.writeFileSync(path.join(PROTO_DIR, 'narration.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const full = concatWithGaps(shotAudios.map((a) => normalizePeak(a)), SHOT_GAP_SEC).audio;
  const fullFile = path.join(PROTO_DIR, 'V1-旁白-BreezyVoice-全片.wav');
  fs.writeFileSync(fullFile, encodeWav(full));
  console.log(`[assemble] 全片旁白 ${durationSec(full).toFixed(1)} 秒 → ${fullFile}`);
  const test = byId.get('test-connectiq');
  if (test) fs.copyFileSync(path.join(BREEZY_DIR, test.file), path.join(PROTO_DIR, 'V1-唸法測試-ConnectIQ-BreezyVoice.wav'));
}

function sayToPcm(text: string, tmpDir: string): { pcm: PcmAudio; synthSec: number } {
  const file = path.join(tmpDir, `say-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  const t0 = performance.now();
  execFileSync('say', ['-v', MEIJIA, '-o', file, `--data-format=LEI16@${SAY_RATE}`, text]);
  const synthSec = (performance.now() - t0) / 1000;
  const pcm = parseWav(new Uint8Array(fs.readFileSync(file)));
  fs.rmSync(file, { force: true });
  if (pcm.samples.length === 0) throw new Error('say 沒有產生聲音（沙盒會擋語音引擎，請在一般終端機執行）');
  return { pcm, synthSec };
}

function compare(): void {
  const results = readResults();
  const byId = new Map(results.lines.map((l) => [l.id, l]));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-v1proto-say-'));
  const rows: { line: string; breezySynth: number; breezyAudio: number; meijiaSynth: number; meijiaAudio: number; breezyInput: string; meijiaInput: string }[] = [];
  const pairs: { a: PcmAudio; b: PcmAudio }[] = [];
  try {
    for (const c of COMPARE_LINES) {
      const line = findNarrationLine(c.shot, c.line);
      const id = `${c.shot}-${c.line + 1}`;
      const r = byId.get(id);
      if (!r) throw new Error(`BreezyVoice 結果缺 ${id}`);
      const breezy = trimSilence(readPcm(path.join(BREEZY_DIR, r.file)));
      const spoken = toSpokenText(line.zh);
      const say = sayToPcm(spoken, tmpDir);
      const meijia = trimSilence(say.pcm);
      fs.writeFileSync(path.join(PROTO_DIR, `compare-${id}-meijia.wav`), encodeWav(meijia));
      pairs.push({ a: breezy, b: meijia });
      rows.push({
        line: line.zh,
        breezySynth: r.synthSec,
        breezyAudio: Number(durationSec(breezy).toFixed(2)),
        meijiaSynth: Number(say.synthSec.toFixed(2)),
        meijiaAudio: Number(durationSec(meijia).toFixed(2)),
        breezyInput: r.modelInput,
        meijiaInput: spoken,
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const { audio, segments } = buildComparison(pairs, SAY_RATE);
  const file = path.join(PROTO_DIR, 'V1-旁白比較-BreezyVoice-vs-美佳.wav');
  fs.writeFileSync(file, encodeWav(audio));

  const md: string[] = [
    '# V1 旁白比較：BreezyVoice vs macOS 美佳（現有 tutorial-tts 流程）',
    '',
    `比較音檔：\`${path.basename(file)}\`（每句先 BreezyVoice、再美佳；兩者峰值對齊、都轉成 ${SAY_RATE} Hz）`,
    '',
    `- BreezyVoice：${results.engine}，${results.device === 'cpu' ? 'CPU' : results.device} 推論，模型載入 ${results.loadSec} 秒（不計入每句）`,
    `- 參考人聲：BreezyVoice 內附範例 \`${results.promptAudio}\`（README 與 run_single_inference.sh 用的同一段），逐字稿「${results.promptText}」`,
    `- 美佳：macOS \`say -v ${MEIJIA}\`，24 kHz；唸稿套用 \`src/tutorial/pronunciation.ts\``,
    '',
    '| # | 句子 | BreezyVoice 合成秒數 | BreezyVoice 音檔秒數 | 美佳合成秒數 | 美佳音檔秒數 | 在比較音檔的位置 |',
    '|---:|---|---:|---:|---:|---:|---|',
  ];
  rows.forEach((r, i) => {
    const a = segments[i * 2]!;
    const b = segments[i * 2 + 1]!;
    md.push(
      `| ${i + 1} | ${r.line} | ${r.breezySynth.toFixed(2)} | ${r.breezyAudio.toFixed(2)} | ${r.meijiaSynth.toFixed(2)} | ${r.meijiaAudio.toFixed(2)} | B ${a.startSec.toFixed(1)}–${a.endSec.toFixed(1)} 秒、美佳 ${b.startSec.toFixed(1)}–${b.endSec.toFixed(1)} 秒 |`,
    );
  });
  md.push('', '## 實際送進引擎的唸稿', '');
  rows.forEach((r, i) => md.push(`${i + 1}. BreezyVoice：\`${r.breezyInput}\`｜美佳：\`${r.meijiaInput}\``));
  md.push('', '## BreezyVoice 注音修正表', '', '| 原文 | 唸稿 | 說明 |', '|---|---|---|');
  for (const rule of BREEZY_RULES) md.push(`| ${rule.match} | \`${rule.say}\` | ${rule.note} |`);
  md.push('', '## 全片每句合成秒數（BreezyVoice）', '', '| 句 | 合成秒數 | 音檔秒數 | 送進模型的唸稿 |', '|---|---:|---:|---|');
  for (const l of results.lines) md.push(`| ${l.id} | ${l.synthSec.toFixed(2)} | ${l.audioSec.toFixed(2)} | \`${l.modelInput}\` |`);
  const synthTotal = results.lines.reduce((n, l) => n + l.synthSec, 0);
  const audioTotal = results.lines.reduce((n, l) => n + l.audioSec, 0);
  md.push('', `合計：合成 ${synthTotal.toFixed(1)} 秒、音檔 ${audioTotal.toFixed(1)} 秒（即時率 ${(synthTotal / audioTotal).toFixed(2)}×）`);
  fs.writeFileSync(path.join(PROTO_DIR, 'V1-旁白比較.md'), `${md.join('\n')}\n`);
  for (const r of rows) {
    console.log(`[compare] B ${r.breezySynth.toFixed(2)}s/${r.breezyAudio.toFixed(2)}s  美佳 ${r.meijiaSynth.toFixed(2)}s/${r.meijiaAudio.toFixed(2)}s  ${r.line}`);
  }
  console.log(`[compare] → ${file}`);
}

function copyTo(dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  const names = fs.readdirSync(PROTO_DIR).filter((n) => /^(V1-|compare-).*\.(wav|md)$/.test(n));
  for (const n of names) fs.copyFileSync(path.join(PROTO_DIR, n), path.join(dest, n));
  const lines = path.join(dest, 'BreezyVoice-逐句');
  fs.mkdirSync(lines, { recursive: true });
  for (const n of fs.readdirSync(BREEZY_DIR)) fs.copyFileSync(path.join(BREEZY_DIR, n), path.join(lines, n));
  console.log(`[copy] ${names.length} 個檔案＋逐句音檔 → ${dest}`);
}

const cmd = process.argv[2];
if (cmd === 'jobs') writeJobs();
else if (cmd === 'assemble') assemble();
else if (cmd === 'compare') compare();
else if (cmd !== 'copy') {
  console.error('用法：v1proto-voice.ts <jobs|assemble|compare|copy> [--copy-to=<資料夾>]');
  process.exit(1);
}
const dest = arg('copy-to');
if (dest) copyTo(dest);
