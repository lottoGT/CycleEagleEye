/**
 * 教學影片旁白（macOS 內建 `say`，台灣華語聲音）。
 *
 * 1. 依劇本逐句產生語音（先套讀音修正表），去掉頭尾靜音，
 * 2. 每鏡接成一個 WAV（句與句之間插入固定靜音），
 * 3. 寫出 `<影片>/narration.json`：每鏡音檔、長度、每句起訖時間與唸稿雜湊，模板據此決定鏡頭秒數。
 *
 * 輸出：apps/video/public/local-assets/tutorial/<影片>/（gitignore，不進 git）
 *
 * 用法（repo 根目錄，只能在 macOS 跑）：
 *   npx tsx apps/video/scripts/tutorial-tts.ts v1 [--voice=Meijia] [--rate=0]
 *   npx tsx apps/video/scripts/tutorial-tts.ts --samples=<資料夾>    # 產生聲音試聽檔
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toSpokenText } from '../src/tutorial/pronunciation.js';
import { TUTORIAL_SCRIPTS } from '../src/tutorial/scripts/index.js';
import { LINE_GAP_SEC, narrationHash } from '../src/tutorial/timing.js';
import type { NarrationManifest } from '../src/tutorial/types.js';
import { concatWithGaps, durationSec, encodeWav, parseWav, trimSilence, type PcmAudio } from '../src/tutorial/wav.js';
import { TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

/** 預設聲音：Meijia 是 macOS 台灣華語聲音裡最自然的（其餘是 Eloquence 合成聲） */
export const DEFAULT_VOICE = 'Meijia';
/** 0 = 用聲音的預設語速 */
export const DEFAULT_RATE = 0;
const SAMPLE_RATE = 24000;

/** 試聽用的聲音（`say -v '?'` 列出的 zh_TW 聲音） */
const SAMPLE_VOICES = ['Meijia', 'Flo (中文（台灣）)', 'Sandy (中文（台灣）)', 'Eddy (中文（台灣）)'];
const SAMPLE_TEXT =
  "用 CycleEagleEye，車友輕鬆上傳位置，親友打開網頁就像看轉播！手機、Karoo 和 Garmin 車錶都會跳出加油訊息。";

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function sayToPcm(text: string, voice: string, rate: number, tmpDir: string): PcmAudio {
  const file = path.join(tmpDir, `line-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  const args = ['-v', voice, '-o', file, `--data-format=LEI16@${SAMPLE_RATE}`];
  if (rate > 0) args.push('-r', String(rate));
  args.push(text);
  execFileSync('say', args);
  const pcm = parseWav(new Uint8Array(fs.readFileSync(file)));
  fs.rmSync(file, { force: true });
  if (pcm.samples.length === 0) {
    throw new Error(`say 沒有產生聲音（${voice}）。在沙盒裡執行時語音引擎會被擋，請在一般終端機執行。`);
  }
  return pcm;
}

function slug(voice: string): string {
  return voice.split(' ')[0]!.toLowerCase();
}

function makeSamples(outDir: string, rate: number, tmpDir: string): void {
  fs.mkdirSync(outDir, { recursive: true });
  const spoken = toSpokenText(SAMPLE_TEXT);
  for (const voice of SAMPLE_VOICES) {
    const pcm = trimSilence(sayToPcm(spoken, voice, rate, tmpDir));
    const wav = path.join(outDir, `旁白試聽-${slug(voice)}.wav`);
    fs.writeFileSync(wav, encodeWav(pcm));
    const m4a = wav.replace(/\.wav$/, '.m4a');
    try {
      execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', wav, m4a]);
      fs.rmSync(wav);
      console.log(`[sample] ${voice} → ${m4a}（${durationSec(pcm).toFixed(1)} 秒）`);
    } catch {
      console.log(`[sample] ${voice} → ${wav}（${durationSec(pcm).toFixed(1)} 秒）`);
    }
  }
  console.log(`唸稿：${spoken}`);
}

function main(): void {
  const voice = arg('voice') ?? DEFAULT_VOICE;
  const rate = Number(arg('rate') ?? DEFAULT_RATE);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-tts-'));
  try {
    const samples = arg('samples');
    if (samples) {
      makeSamples(samples, rate, tmpDir);
      return;
    }
    const videoId = process.argv[2];
    const script = videoId ? TUTORIAL_SCRIPTS[videoId] : undefined;
    if (!script) {
      console.error(`用法：tutorial-tts.ts <${Object.keys(TUTORIAL_SCRIPTS).join('|')}> [--voice=…] [--rate=…]`);
      process.exit(1);
    }
    const outDir = path.join(TUTORIAL_ASSET_DIR, script.id);
    fs.mkdirSync(outDir, { recursive: true });
    const manifest: NarrationManifest = { videoId: script.id, voice, rate, shots: {} };
    let total = 0;
    for (const shot of script.shots) {
      const parts = shot.lines.map((line) => trimSilence(sayToPcm(toSpokenText(line.zh), voice, rate, tmpDir)));
      const { audio, spans } = concatWithGaps(parts, LINE_GAP_SEC);
      const rel = `${script.id}/${shot.id}.wav`;
      fs.writeFileSync(path.join(TUTORIAL_ASSET_DIR, rel), encodeWav(audio));
      const sec = durationSec(audio);
      total += sec;
      manifest.shots[shot.id] = {
        file: rel,
        textHash: narrationHash(shot.lines, voice, rate),
        durationSec: Number(sec.toFixed(3)),
        lines: spans.map((s) => ({ startSec: Number(s.startSec.toFixed(3)), endSec: Number(s.endSec.toFixed(3)) })),
      };
      console.log(`[tts] ${shot.id.padEnd(5)} ${sec.toFixed(2)}s  ${shot.lines.map((l) => l.zh).join('')}`);
    }
    fs.writeFileSync(path.join(outDir, 'narration.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`[tts] 旁白合計 ${total.toFixed(1)} 秒，聲音 ${voice}${rate > 0 ? `，語速 ${rate}` : ''} → ${outDir}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
