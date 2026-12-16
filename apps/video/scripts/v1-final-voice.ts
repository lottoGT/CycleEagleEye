/**
 * jobs <暫存目錄>：寫出相對於選定聲線需要重錄的 jobs.json。
 * 用既有 BreezyVoice 虛擬環境執行 breezyvoice/synth_v1.py --jobs <暫存目錄>/jobs.json --out <暫存目錄>/raw。
 * assemble <暫存目錄>：保留逐句 WAV，依實際音長組鏡，同步輸出可單獨審聽的全片旁白。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { V1_SCRIPT } from '../src/tutorial/scripts/v1.js';
import { buildTutorialTimeline, LINE_GAP_SEC, narrationHash } from '../src/tutorial/timing.js';
import type { NarrationManifest } from '../src/tutorial/types.js';
import { toBreezyText } from '../src/tutorial/v1proto/narration.js';
import { concatWithGaps, durationSec, encodeWav, parseWav, trimSilence } from '../src/tutorial/wav.js';
import { SSD_OUTPUT_DIR, TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

const [mode, work] = process.argv.slice(2);
if (!work || (mode !== 'jobs' && mode !== 'assemble')) throw new Error('用法：v1-final-voice.ts jobs|assemble <暫存目錄>');
const prototype = path.join(SSD_OUTPUT_DIR, 'V1-雛形');
const delivery = path.join(SSD_OUTPUT_DIR, 'V1-定剪', '旁白');
const shotDir = path.join(TUTORIAL_ASSET_DIR, V1_SCRIPT.id);
const raw = path.join(work, 'raw');

interface Result { id: string; text: string }
function transcripts(dir: string) {
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8')) as { lines: Result[] };
  return new Map(results.lines.map((line) => [line.id, line.text]));
}
const original = transcripts(path.join(prototype, 'BreezyVoice-逐句'));
const cues = V1_SCRIPT.shots.flatMap((shot) => shot.lines.map((line, i) => ({
  id: `${shot.id}-${i + 1}`, text: toBreezyText(line.zh),
})));
const changed = cues.filter((cue) => original.get(cue.id) !== cue.text);

function brighten(input: string, dest: string) {
  const { sampleRate } = parseWav(fs.readFileSync(input));
  const pitch = 2 ** (1 / 12);
  const chain = [
    `asetrate=${sampleRate}*${pitch}`, `aresample=${sampleRate}`, `atempo=${1.06 / pitch}`,
    'highpass=f=90', 'equalizer=f=220:t=q:w=1:g=-3', 'equalizer=f=3500:t=q:w=1.2:g=3', 'equalizer=f=8000:t=q:w=1.5:g=2',
    'acompressor=threshold=-20dB:ratio=3:attack=8:release=120:makeup=2', 'loudnorm=I=-16:TP=-1.5',
  ];
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', input, '-af', chain.join(','), '-c:a', 'pcm_s16le', dest]);
}

function assemble() {
  const fresh = transcripts(raw);
  for (const cue of changed) {
    if (fresh.get(cue.id) !== cue.text) throw new Error(`缺少對應的新錄音：${cue.id}`);
  }
  const lineDir = path.join(delivery, '逐句');
  fs.mkdirSync(lineDir, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });
  const voice = 'BreezyVoice +1 semitone';
  const manifest: NarrationManifest = { videoId: V1_SCRIPT.id, voice, rate: 0, shots: {} };
  const shotAudio = V1_SCRIPT.shots.map((shot) => {
    const parts = shot.lines.map((line, i) => {
      const id = `${shot.id}-${i + 1}`;
      const name = `${id}.wav`;
      const dest = path.join(lineDir, name);
      if (original.get(id) === toBreezyText(line.zh)) {
        fs.copyFileSync(path.join(prototype, '旁白-女聲升1半音', '逐句', name), dest);
      } else {
        brighten(path.join(raw, name), dest);
      }
      // loudnorm 輸出為 192 kHz WAVE_EXTENSIBLE。逐句交付原檔，剪輯音軌轉為 48 kHz。
      const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', dest, '-ar', '48000', '-ac', '1', '-f', 's16le', 'pipe:1'], { maxBuffer: 16 * 1024 * 1024 });
      const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
      return trimSilence({ samples, channels: 1, sampleRate: 48000 });
    });
    const { audio, spans } = concatWithGaps(parts, LINE_GAP_SEC);
    fs.writeFileSync(path.join(shotDir, shot.id + '.wav'), encodeWav(audio));
    manifest.shots[shot.id] = { file: `v1/${shot.id}.wav`, textHash: narrationHash(shot.lines, voice, 0),
      durationSec: durationSec(audio), lines: spans };
    return audio;
  });
  const timeline = buildTutorialTimeline(V1_SCRIPT, manifest);
  const { sampleRate, channels } = shotAudio[0]!;
  const samples = new Int16Array(Math.round(timeline.totalFrames / timeline.fps * sampleRate) * channels);
  timeline.shots.forEach((shot, i) => {
    const start = (shot.startFrame + shot.speechFromFrame) / timeline.fps;
    samples.set(shotAudio[i]!.samples, Math.round(start * sampleRate) * channels);
  });
  fs.writeFileSync(path.join(delivery, 'V1-定剪-全片旁白.wav'), encodeWav({ sampleRate, channels, samples }));
  fs.writeFileSync(path.join(shotDir, 'narration.json'), JSON.stringify(manifest, null, 2));
  console.log(`完成 ${cues.length} 句，沿用 ${cues.length - changed.length} 句，重錄 ${changed.length} 句。`);
}

if (mode === 'jobs') {
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, 'jobs.json'), JSON.stringify(changed, null, 2));
  console.log(changed.map((line) => line.id).join('、'));
} else {
  assemble();
}
