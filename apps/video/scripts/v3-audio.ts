/**
 * 旁白處理、對時與混音。用法：node --import tsx apps/video/scripts/v3-audio.ts <D>
 * 讀 <D>/voice/<job>.wav 與 <D>/voice/strava.wav（V4 確認過的單次發音），
 * 寫 <D>/captions.json、narration.wav、mix.m4a。鏡長依旁白長度決定。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { concatWithGaps, durationSec, encodeWav, parseWav, trimSilence, type PcmAudio } from '../src/tutorial/wav.js';
import {
  alignSentenceCues,
  assertNoSpeedup,
  detectPauseValleys,
  estimateSpokenWeight,
  VOICE_PRESETS,
  VOICE_SAMPLE_RATE as rate,
} from '../src/tutorial/v31/narration.js';
import { FPS, SHOTS } from '../src/tutorial/v3/plan.js';
import { speak, splitAtStrava } from '../src/tutorial/v3/speech.js';

const LEAD_SEC = 0.2;
const TAIL_SEC = 0.9;
const SENTENCE_GAP_SEC = 0.5;

/**
 * 自動對時切錯的字幕起點（鏡內毫秒），依本次錄音用靜音偵測與切段轉寫核定。
 * 重新合成這幾鏡的旁白後要重新核對。
 */
const CUE_STARTS: Record<string, Record<number, number>> = {
  S04: { 1: 2033, 2: 3333 },
  S08: { 2: 7100 },
  S16: { 2: 6333 },
};

const dir = resolve(process.argv[2]!);
mkdirSync(join(dir, 'work'), { recursive: true });
const filters = VOICE_PRESETS['soft-ref-natural']!.buildFilterChain(rate);
assertNoSpeedup(filters);

const load = (name: string) => parseWav(readFileSync(join(dir, 'voice', name + '.wav')));

function processed(id: string): PcmAudio {
  const raw = trimSilence(load(id), 230, 0.055);
  if (raw.channels !== 1 || raw.sampleRate !== rate) throw Error('Unexpected WAV format ' + id);
  const file = join(dir, 'work', id + '.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', 'pipe:0', '-af', filters.join(','), '-ar', String(rate), '-ac', '1', file], {
    input: encodeWav(raw),
  });
  return trimSilence(parseWav(readFileSync(file)), 180, 0.04);
}

const rms = (audio: PcmAudio) => {
  let sum = 0,
    n = 0;
  for (const s of audio.samples)
    if (Math.abs(s) > 300) {
      sum += s * s;
      n++;
    }
  return Math.sqrt(sum / Math.max(1, n));
};

function strava(reference: number): PcmAudio {
  const clip = trimSilence(load('strava'), 180, 0.02);
  const gain = reference / rms(clip);
  return { ...clip, samples: clip.samples.map((s) => Math.max(-32768, Math.min(32767, Math.round(s * gain)))) };
}

function sentenceAudio(shotId: string, index: number, spoken: string): PcmAudio {
  const pieces = splitAtStrava(spoken);
  const voices = pieces.map((piece, p) => ('text' in piece ? processed(`${shotId}-s${index}-p${p}`) : null));
  const level = voices.filter((v): v is PcmAudio => v !== null).map(rms);
  const reference = level.reduce((a, b) => a + b, 0) / level.length;
  const parts = voices.map((v) => v ?? strava(reference));
  const silence = (sec: number) => ({ ...parts[0]!, samples: new Int16Array(Math.round(sec * rate)) });
  // 句首的「Strava：」後面要停一下，句中的插入只留很短的銜接
  return concatWithGaps(
    parts.flatMap((part, i) => (i === 0 ? [part] : [silence(i === 1 && 'strava' in pieces[0]! ? 0.3 : 0.08), part])),
    0,
  ).audio;
}

const shots = [];
const tracks: PcmAudio[] = [];
for (const shot of SHOTS) {
  const lines = shot.sentences.map((sentence, i) => sentenceAudio(shot.id, i, speak(sentence.cues.map(([zh]) => zh).join(''))));
  const { audio, spans } = concatWithGaps(lines, SENTENCE_GAP_SEC);
  const frames = Math.ceil((LEAD_SEC + durationSec(audio) + TAIL_SEC) * FPS);
  const seconds = frames / FPS;
  const cues = shot.sentences.flatMap((sentence, i) =>
    alignSentenceCues({
      cues: sentence.cues.map(([zh]) => zh.replace(/[，：；、]$/, '')),
      weights: sentence.cues.map(([zh], c) => estimateSpokenWeight(speak(zh), c === sentence.cues.length - 1)),
      startSec: LEAD_SEC + spans[i]!.startSec,
      durationSec: durationSec(lines[i]!),
      valleys: detectPauseValleys(lines[i]!.samples, rate),
    }).map((cue, c) => ({ ...cue, en: sentence.cues[c]![1] })),
  );
  // 字幕不閃黑：相鄰 cue 首尾相接
  cues.forEach((cue, i) => {
    cue.startMs = i === 0 ? 0 : cues[i - 1]!.endMs;
    cue.endMs = i === cues.length - 1 ? Math.round(seconds * 1000) : Math.round((cue.endMs + cues[i + 1]!.startMs) / 2);
  });
  for (const [i, ms] of Object.entries(CUE_STARTS[shot.id] ?? {})) {
    cues[Number(i)]!.startMs = ms;
    cues[Number(i) - 1]!.endMs = ms;
  }
  const samples = new Int16Array(frames * (rate / FPS));
  samples.set(audio.samples, Math.round(LEAD_SEC * rate));
  tracks.push({ ...audio, samples });
  shots.push({ id: shot.id, seconds, cues });
  console.log(shot.id, seconds.toFixed(2), 'speech', durationSec(audio).toFixed(2), cues.map((c) => c.startMs).join(' '));
}
writeFileSync(join(dir, 'captions.json'), JSON.stringify(shots, null, 2));

const { audio } = concatWithGaps(tracks, 0);
const total = durationSec(audio);
const voicePath = join(dir, 'narration.wav');
writeFileSync(voicePath, encodeWav(audio));
execFileSync('ffmpeg', [
  '-v', 'error', '-y', '-i', voicePath,
  '-stream_loop', '-1', '-i', join(dir, 'work', 'limit-70.ogg'),
  '-filter_complex',
  `[0:a]aresample=48000,pan=stereo|c0=c0|c1=c0[v];[1:a]aresample=48000,volume=0.115,afade=t=in:d=0.7,afade=t=out:st=${Math.max(0, total - 3)}:d=3[m];[v][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.93:level=0:latency=1`,
  '-c:a', 'aac', '-b:a', '128k', join(dir, 'mix.m4a'),
]);
console.log(`[v3-audio] ${total.toFixed(2)}s -> ${join(dir, 'mix.m4a')}`);
