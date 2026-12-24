import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { concatWithGaps, durationSec, encodeWav, parseWav, trimSilence } from '../src/tutorial/wav.js';
import {
  alignShotCues,
  assertNoSpeedup,
  detectPauseValleys,
  estimateSpokenWeight,
  SENTENCE_GAP_SEC,
  VOICE_PRESETS,
  VOICE_SAMPLE_RATE as rate,
  type SentenceJob,
} from '../src/tutorial/v31/narration.js';
import { english, V2_SHOTS } from '../src/tutorial/v2/plan.js';

const dir = resolve(process.argv[2]!);
const count = Number(process.argv[3] ?? V2_SHOTS.length);
const jobs = JSON.parse(readFileSync(join(dir, 'jobs.json'), 'utf8')) as SentenceJob[];
const preset = VOICE_PRESETS['soft-ref-natural']!;
const filters = preset.buildFilterChain(rate);
assertNoSpeedup(filters);
mkdirSync(join(dir, 'work'), { recursive: true });

// 沿用 V4 實測經驗：每鏡開頭留 160 ms，結尾留約 900 ms 並對齊 30 fps 影格，消除 > 1.5s 空白。
const SHOT_LEAD_SEC = 0.16;
const SHOT_TAIL_SEC = 0.9;

function processVoice(id: string) {
  const raw = trimSilence(parseWav(readFileSync(join(dir, 'voice', `${id}.wav`))), 220, 0.055);
  if (raw.channels !== 1 || raw.sampleRate !== rate) throw Error(`Unexpected WAV format: ${id}`);
  const file = join(dir, 'work', `${id}.wav`);
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-i', 'pipe:0', '-af', filters.join(','), '-ar', String(rate), '-ac', '1', file],
    { input: encodeWav(raw) },
  );
  return trimSilence(parseWav(readFileSync(file)), 180, 0.04);
}

const result = V2_SHOTS.slice(0, count).map((meta) => {
  const id = meta.id;
  const lines = jobs.filter((j) => j.shotId === id);
  if (!lines.length) throw Error(`No sentence jobs for ${id}`);
  const translations = lines.flatMap((j) => english[jobs.indexOf(j)]!);
  const processed = lines.map((j) => processVoice(j.id));
  const { audio, spans } = concatWithGaps(processed, SENTENCE_GAP_SEC);
  const frames = Math.ceil((SHOT_LEAD_SEC + durationSec(audio) + SHOT_TAIL_SEC) * 30);
  const seconds = frames / 30;
  const lead = SHOT_LEAD_SEC;

  const inputs = lines.map(({ cues }, k) => ({
    cues: cues.map((c) => c.zh),
    weights: cues.map((c, n) => estimateSpokenWeight(c.spoken, n === cues.length - 1)),
    valleys: detectPauseValleys(processed[k]!.samples, rate),
    startSec: lead + spans[k]!.startSec,
    durationSec: durationSec(processed[k]!),
  }));
  const cues = alignShotCues(inputs, seconds).map((c, n) => ({ ...c, en: translations[n]! }));
  if (cues.length !== translations.length) throw Error(`Missing translation: ${id}`);

  const totalSamples = Math.round(seconds * rate);
  const samples = new Int16Array(totalSamples);
  samples.set(audio.samples, Math.round(lead * rate));

  console.log(
    `${id}  ${seconds.toFixed(3)}s (${frames}f)  voice=${durationSec(audio).toFixed(2)}s  cues=${JSON.stringify(
      cues.map((c) => c.startMs),
    )}`,
  );
  return { shot: { id, seconds, cues }, audio: { ...audio, samples } };
});

writeFileSync(
  join(dir, 'captions.json'),
  JSON.stringify(
    result.map((r) => r.shot),
    null,
    2,
  ),
);
if (count < V2_SHOTS.length) process.exit(0);

const { audio } = concatWithGaps(
  result.map((r) => r.audio),
  0,
);
const total = durationSec(audio);
const voicePath = join(dir, 'narration.wav');
writeFileSync(voicePath, encodeWav(audio));

const musicCandidates = [
  process.env.V2_MUSIC,
  join(dir, 'work', 'limit-70.ogg'),
  resolve('apps/video/public/local-assets/tutorial/music/kevin-macleod-limit-70.ogg'),
  '/Volumes/AI-SSD/God-eye-rider/教學影片/V5-v6-已上架/work/limit-70.ogg',
].filter((p): p is string => Boolean(p));

const musicPath = musicCandidates.find((p) => existsSync(p));
if (!musicPath) {
  throw Error(`Background music not found. Checked: ${musicCandidates.join(', ')}`);
}

const fadeOutStart = Math.max(0, total - 3);
const endSample48k = Math.round(total * 48000);
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-i',
  voicePath,
  '-stream_loop',
  '-1',
  '-i',
  musicPath,
  '-filter_complex',
  `[0:a]aresample=48000,pan=stereo|c0=c0|c1=c0[v];` +
    `[1:a]aresample=48000,volume=0.11,afade=t=in:d=0.7,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=3[m];` +
    `[v][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.93:level=0:latency=1,apad,atrim=end_sample=${endSample48k},asetpts=N/SR/TB`,
  '-c:a',
  'aac',
  '-b:a',
  '128k',
  join(dir, 'mix.m4a'),
]);
console.log(`[v2-audio] mixed ${total.toFixed(2)}s soundtrack (music=${musicPath}) -> ${join(dir, 'mix.m4a')}`);
