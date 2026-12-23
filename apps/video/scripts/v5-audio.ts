import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseWav, encodeWav, trimSilence, durationSec, concatWithGaps } from '../src/tutorial/wav.js';
import { english, lengths } from '../src/tutorial/v5/plan.js';
import {
  alignShotCues,
  assertNoSpeedup,
  detectPauseValleys,
  estimateSpokenWeight,
  LEAD_IN_SEC,
  recommendShotSeconds,
  SENTENCE_GAP_SEC,
  VOICE_PRESETS,
  VOICE_SAMPLE_RATE as rate,
  type SentenceJob,
} from '../src/tutorial/v31/narration.js';

const dir = process.argv[2]!;
const count = Number(process.argv[3] ?? lengths.length);
const jobs = JSON.parse(readFileSync(join(dir, 'jobs.json'), 'utf8')) as SentenceJob[];
const preset = VOICE_PRESETS['soft-ref-natural']!;
const filters = preset.buildFilterChain(rate);
assertNoSpeedup(filters);
mkdirSync(join(dir, 'work'), { recursive: true });

function processVoice(id: string) {
  const raw = trimSilence(parseWav(readFileSync(join(dir, 'voice', id + '.wav'))), 230, 0.055);
  if (raw.channels !== 1 || raw.sampleRate !== rate) throw Error('Unexpected WAV format ' + id);
  const file = join(dir, 'work', id + '.wav');
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-i', 'pipe:0', '-af', filters.join(','), '-ar', String(rate), '-ac', '1', file],
    { input: encodeWav(raw) },
  );
  return trimSilence(parseWav(readFileSync(file)), 180, 0.04);
}

const result = lengths.slice(0, count).map((base, i) => {
  const id = 'S' + String(i + 1).padStart(2, '0');
  const lines = jobs.filter((j) => j.shotId === id);
  const translations = lines.flatMap((j) => english[jobs.indexOf(j)]!);
  const processed = lines.map((j) => processVoice(j.id));
  const { audio, spans } = concatWithGaps(processed, SENTENCE_GAP_SEC);
  const seconds = recommendShotSeconds(durationSec(audio), base);
  const lead = Math.max(LEAD_IN_SEC, (seconds - durationSec(audio)) * 0.42);
  const inputs = lines.map(({ cues }, k) => ({
    cues: cues.map((c) => c.zh),
    // Measured relative phrase lengths. English names and model lists otherwise
    // pull the predicted boundaries away from the actual pauses in these takes.
    weights: k === 0 && id === 'S06' ? [3.05, 6.05, 4.3]
      : k === 0 && id === 'S07' ? [3.39, 1.52, 3.99, 3.92, 3.77]
      : cues.map((c, n) => estimateSpokenWeight(c.spoken, n === cues.length - 1)),
    valleys: k === 0 && id === 'S07' ? [] : detectPauseValleys(processed[k]!.samples, rate),
    startSec: lead + spans[k]!.startSec,
    durationSec: durationSec(processed[k]!),
  }));
  const cues = alignShotCues(inputs, seconds).map((c, n) => ({ ...c, en: translations[n]! }));
  if (cues.length !== translations.length) throw Error('Missing translation ' + id);
  const samples = new Int16Array(Math.round(seconds * rate));
  samples.set(audio.samples, Math.round(lead * rate));
  console.log(
    id,
    seconds,
    lead.toFixed(2),
    cues.map((c) => c.startMs),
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
if (count < lengths.length) process.exit(0);

const { audio } = concatWithGaps(
  result.map((r) => r.audio),
  0,
);
const total = durationSec(audio);
const voicePath = join(dir, 'narration.wav');
writeFileSync(voicePath, encodeWav(audio));
const fadeOutStart = Math.max(0, total - 3);
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-i',
  voicePath,
  '-stream_loop',
  '-1',
  '-i',
  process.env.V5_MUSIC ?? 'apps/video/public/local-assets/tutorial/music/kevin-macleod-limit-70.ogg',
  '-filter_complex',
  `[0:a]aresample=48000,pan=stereo|c0=c0|c1=c0[v];[1:a]aresample=48000,volume=0.115,afade=t=in:d=0.7,afade=t=out:st=${fadeOutStart}:d=3[m];[v][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.93:level=0:latency=1`,
  '-c:a',
  'aac',
  '-b:a',
  '128k',
  join(dir, 'mix.m4a'),
]);
console.log(`[v5-audio] mixed ${total.toFixed(1)}s soundtrack -> ${join(dir, 'mix.m4a')}`);
