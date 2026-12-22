import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseWav, encodeWav, trimSilence, durationSec, concatWithGaps, type PcmAudio } from '../src/tutorial/wav.js';
import { baseLengths, shots, total, english, type Subtitles } from '../src/tutorial/v31/plan.js';
import {
  DEFAULT_VOICE_PRESET_ID,
  LEAD_IN_SEC,
  MIN_TAIL_SEC,
  SENTENCE_GAP_SEC,
  VOICE_PRESETS,
  VOICE_SAMPLE_RATE,
  alignShotCues,
  assertNoSpeedup,
  detectPauseValleys,
  estimateSpokenWeight,
  recommendShotSeconds,
  type AlignedSentenceInput,
  type SentenceJob,
} from '../src/tutorial/v31/narration.js';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const dir = process.argv[2]!;
const presetId = getArg('--preset') ?? DEFAULT_VOICE_PRESET_ID;
const preset = VOICE_PRESETS[presetId];
if (!preset) throw Error(`Unknown preset "${presetId}". Available: ${Object.keys(VOICE_PRESETS).join(', ')}`);

const voiceSubdir = getArg('--voice-dir');
const auditionOut = getArg('--audition');
const shotsArg = getArg('--shots');
const onlyShots = shotsArg ? new Set(shotsArg.split(',').map((s) => s.trim())) : null;
const preview = process.argv.includes('--preview');
const measure = process.argv.includes('--measure');

const jobs = JSON.parse(readFileSync(join(dir, 'jobs.json'), 'utf8')) as SentenceJob[];
const rate = VOICE_SAMPLE_RATE;
const filterChain = preset.buildFilterChain(rate);
assertNoSpeedup(filterChain);

const workDir = join(dir, 'work', `preset-${preset.id}`);
mkdirSync(workDir, { recursive: true });

function findSentenceWav(jobId: string): string | undefined {
  const folders = voiceSubdir ? [voiceSubdir] : ['voice', 'voice0', 'voice1'];
  return folders.map((folder) => join(dir, folder, `${jobId}.wav`)).find(existsSync);
}

function processSentenceWav(rawFile: string, outFile: string): PcmAudio {
  const raw = trimSilence(parseWav(readFileSync(rawFile)), 230, 0.055);
  if (raw.channels !== 1 || raw.sampleRate !== rate) {
    throw Error(`Expected mono ${rate} Hz WAV: ${rawFile}`);
  }
  // Narration spec v2: do NOT call shortenPauses; keep natural internal comma pauses.
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-i', 'pipe:0', '-af', filterChain.join(','), '-ar', String(rate), '-ac', '1', outFile],
    { input: encodeWav(raw) },
  );
  return trimSilence(parseWav(readFileSync(outFile)), 180, 0.04);
}

const captions: Subtitles = {};
const mix = !preview && !measure && !auditionOut ? new Int16Array(Math.round(total * rate)) : null;
const auditionParts: PcmAudio[] = [];
const recommendedLengths: number[] = [];

console.log(`[v31-audio] preset=${preset.id} (${preset.label}) speed=${preset.speed} gap=${SENTENCE_GAP_SEC}s`);

for (const [i, { id, start, seconds }] of shots.entries()) {
  if (onlyShots && !onlyShots.has(id)) {
    recommendedLengths.push(seconds);
    continue;
  }
  const shotJobs = jobs.filter((j) => j.shotId === id);
  if (!shotJobs.length) throw Error(`No sentence jobs found for ${id}`);

  const files = shotJobs.map((j) => findSentenceWav(j.id));
  const ready = files.every(Boolean);
  if (!preview && !ready) throw Error(`Missing sentence audio for ${id}`);

  if (!ready) {
    const allCues = shotJobs.flatMap((j) => j.cues);
    const estWeights = allCues.map((c, idx) => estimateSpokenWeight(c.spoken, idx === allCues.length - 1));
    const zhCues = alignShotCues(
      [{ cues: allCues.map((c) => c.zh), weights: estWeights, startSec: LEAD_IN_SEC, durationSec: seconds - LEAD_IN_SEC - MIN_TAIL_SEC }],
      seconds,
    );
    const enTexts = english[i]!;
    captions[id] = {
      zh: zhCues,
      en: zhCues.map((c, idx) => ({ ...c, text: enTexts[idx]! })),
    };
    recommendedLengths.push(seconds);
    continue;
  }

  const processed = shotJobs.map((j, idx) =>
    processSentenceWav(files[idx]!, join(workDir, `${j.id}.wav`)),
  );
  const { audio: shotAudio, spans } = concatWithGaps(processed, SENTENCE_GAP_SEC);
  const voiceSec = durationSec(shotAudio);
  const recSec = recommendShotSeconds(voiceSec, baseLengths[i]!);
  recommendedLengths.push(recSec);

  if (auditionOut) {
    auditionParts.push(shotAudio);
    console.log(`${id}  voice=${voiceSec.toFixed(2)}s  rec=${recSec}s  sentences=${shotJobs.length}`);
    continue;
  }

  const effectiveSec = measure ? recSec : seconds;
  const spare = effectiveSec - voiceSec;
  if (!measure && spare < 0.15) {
    throw Error(
      `Narration overrun in ${id}: voice=${voiceSec.toFixed(2)}s exceeds shot=${seconds}s (recommended ${recSec}s). ` +
        `Lengthen ${id} in plan.ts instead of speeding up audio.`,
    );
  }
  const leadIn = Math.min(Math.max(LEAD_IN_SEC, spare * 0.42), Math.max(0.1, spare - MIN_TAIL_SEC * 0.5));
  const tail = effectiveSec - leadIn - voiceSec;

  const sentenceInputs: AlignedSentenceInput[] = shotJobs.map((job, sIdx) => {
    const audio = processed[sIdx]!;
    const span = spans[sIdx]!;
    const valleys = detectPauseValleys(audio.samples, rate);
    return {
      cues: job.cues.map((c) => c.zh),
      weights: job.cues.map((c, cIdx) => estimateSpokenWeight(c.spoken, cIdx === job.cues.length - 1)),
      startSec: leadIn + span.startSec,
      durationSec: span.endSec - span.startSec,
      valleys,
    };
  });

  const zhCues = alignShotCues(sentenceInputs, effectiveSec);
  const enTexts = english[i]!;
  if (zhCues.length !== enTexts.length) {
    throw Error(`Cue count mismatch in ${id}: zh=${zhCues.length}, en=${enTexts.length}`);
  }
  captions[id] = {
    zh: zhCues,
    en: zhCues.map((c, idx) => ({ ...c, text: enTexts[idx]! })),
  };

  writeFileSync(join(workDir, `${id}.wav`), encodeWav(shotAudio));
  if (mix) {
    const offset = Math.round(leadIn * rate);
    if (offset + shotAudio.samples.length > Math.round(rate * seconds)) {
      throw Error(`Narration sample overrun in ${id}`);
    }
    mix.set(shotAudio.samples, Math.round(start * rate) + offset);
  }

  console.log(
    `${id}  base=${String(baseLengths[i]).padStart(2)}s  plan=${String(seconds).padStart(2)}s  ` +
      `voice=${voiceSec.toFixed(2).padStart(5)}s  rec=${String(recSec).padStart(2)}s  ` +
      `lead=${leadIn.toFixed(2)}s  tail=${tail.toFixed(2)}s`,
  );
}

if (auditionOut) {
  if (!auditionParts.length) throw Error('No audition parts generated');
  mkdirSync(dirname(auditionOut), { recursive: true });
  const { audio } = concatWithGaps(auditionParts, 0.75);
  writeFileSync(auditionOut, encodeWav(audio));
  console.log(`[v31-audio] audition saved (${durationSec(audio).toFixed(2)}s) -> ${auditionOut}`);
  process.exit(0);
}

writeFileSync(
  join(dir, 'work', 'shot-lengths.json'),
  JSON.stringify(
    {
      preset: preset.id,
      recommendedLengths,
      recommendedTotal: recommendedLengths.reduce((a, b) => a + b, 0),
    },
    null,
    2,
  ),
);
console.log(
  `[v31-audio] recommended lengths: [${recommendedLengths.join(', ')}] (total ${recommendedLengths.reduce((a, b) => a + b, 0)}s)`,
);

if (measure) {
  process.exit(0);
}

writeFileSync(join(dir, 'captions.json'), JSON.stringify(captions, null, 2));
if (mix) {
  const voicePath = join(dir, 'narration.wav');
  writeFileSync(voicePath, encodeWav({ samples: mix, sampleRate: rate, channels: 1 }));
  const fadeOutStart = Math.max(0, total - 3);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-i',
    voicePath,
    '-i',
    'apps/video/public/local-assets/tutorial/music/kevin-macleod-limit-70.ogg',
    '-filter_complex',
    `[0:a]aresample=48000,pan=stereo|c0=c0|c1=c0[v];[1:a]aresample=48000,volume=0.115,afade=t=in:d=0.7,afade=t=out:st=${fadeOutStart}:d=3[m];[v][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.93:level=0:latency=1`,
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    join(dir, 'mix.m4a'),
  ]);
  console.log(`[v31-audio] mixed ${total}s soundtrack -> ${join(dir, 'mix.m4a')}`);
}
