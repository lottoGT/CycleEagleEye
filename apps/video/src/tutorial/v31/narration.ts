import { toSpokenText } from '../pronunciation.js';
import type { Cue } from './plan.js';

/** Narration spec v2 timing constants (never shorten pauses, never speed up). */
export const SENTENCE_GAP_SEC = 0.42;
export const LEAD_IN_SEC = 0.28;
export const MIN_TAIL_SEC = 0.34;
export const VOICE_SAMPLE_RATE = 22050;
export const DEFAULT_VOICE_SPEED = 0.96;

export interface CueSpec {
  /** Matches cards.ts wrapZh key, e.g. 'S05-0'. */
  id: string;
  /** Subtitle display text (trailing weak punctuation stripped). */
  zh: string;
  /** Original phrase with punctuation preserved. */
  rawZh: string;
  /** Spoken text used for TTS & weight estimation (bopomofo allowed). */
  spoken: string;
  /** Trailing punctuation mark, if any. */
  punct: string;
}

export interface SentenceJob {
  /** Unique TTS job id, e.g. 'S05-s0'. */
  id: string;
  /** Shot id, e.g. 'S05'. */
  shotId: string;
  /** 0-based sentence index inside the shot. */
  sentenceIndex: number;
  /** Complete sentence text sent to BreezyVoice (never cut mid-sentence). */
  text: string;
  /** Complete sentence display text. */
  zh: string;
  /** Subtitle cues contained in this sentence. */
  cues: CueSpec[];
}

export interface VoicePreset {
  id: string;
  label: string;
  semitones: number;
  /** Net playback speed relative to raw TTS output. Must be <= 1.0. */
  speed: number;
  /** Optional override prompt audio path for BreezyVoice. */
  promptAudio?: string;
  /** Optional override prompt transcript for BreezyVoice. */
  promptText?: string;
  buildFilterChain: (sampleRate?: number) => string[];
}

export interface PauseValley {
  startSec: number;
  endSec: number;
  midSec: number;
  durationSec: number;
}

export interface AlignedSentenceInput {
  cues: string[];
  weights: number[];
  startSec: number;
  durationSec: number;
  valleys?: PauseValley[];
}

const SENTENCE_END_RE = /[。！？；]$/;
const WEAK_TRAILING_PUNCT_RE = /[，：；、]$/;

export const SOFT_PROMPT_TEXT =
  '只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。';

/**
 * Apply v3.1+ pronunciation overrides to a full sentence or phrase without
 * forcing mid-sentence commas into periods.
 */
export function toV31SpokenText(zh: string): string {
  return toSpokenText(
    zh
      .replace('車手加入時，最在意的隱私', '車[:ㄔㄜ1]手加入時，最在意的隱[:ㄧㄣ3]私[:ㄙ1]')
      .replace('地址設一個隱藏圓圈，', '地址，設一個隱藏圓[:ㄩㄢ2]圈[:ㄑㄩㄢ1]，')
      .replace('Karoo 3', 'Karoo 三')
      .replace('3D', '三 D')
      .replace('彈幕', '彈[:ㄉㄢ4]幕')
      .replaceAll('Traccar', 'Tracker'),
  );
}

/**
 * Group a shot's subtitle phrases into complete sentences (ending at 。！？；)
 * so BreezyVoice synthesizes natural, unbroken prosody across commas.
 */
export function groupCuesIntoSentences(shotId: string, rawPhrases: string[]): SentenceJob[] {
  if (!rawPhrases.length) throw new Error(`No phrases for shot ${shotId}`);
  const jobs: SentenceJob[] = [];
  let bucket: CueSpec[] = [];

  const flush = () => {
    if (!bucket.length) return;
    const sentenceIndex = jobs.length;
    const zh = bucket.map((c) => c.rawZh).join('');
    const text = toV31SpokenText(zh).replace(/；$/, '。');
    jobs.push({
      id: `${shotId}-s${sentenceIndex}`,
      shotId,
      sentenceIndex,
      text,
      zh,
      cues: bucket,
    });
    bucket = [];
  };

  rawPhrases.forEach((rawZh, cueIndex) => {
    const trimmed = rawZh.trim();
    if (!trimmed) throw new Error(`Empty phrase ${shotId}-${cueIndex}`);
    const punctMatch = trimmed.match(/[，！：；、？。]$/);
    const punct = punctMatch ? punctMatch[0] : '';
    bucket.push({
      id: `${shotId}-${cueIndex}`,
      zh: trimmed.replace(WEAK_TRAILING_PUNCT_RE, ''),
      rawZh: trimmed,
      spoken: toV31SpokenText(trimmed),
      punct,
    });
    if (SENTENCE_END_RE.test(trimmed)) flush();
  });
  flush();

  return jobs;
}

/**
 * Build a warm, gentle FFmpeg filter chain for narration spec v2.
 * Guarantees atempo is strictly <= 1.0 (never compresses or speeds up voice).
 */
export function buildWarmFilterChain(opts: {
  semitones: number;
  speed: number;
  sampleRate?: number;
}): string[] {
  const { semitones, speed, sampleRate = VOICE_SAMPLE_RATE } = opts;
  if (!(speed > 0 && speed <= 1.0)) {
    throw new Error(`Narration speed must be in (0, 1.0], got ${speed}`);
  }
  const pitch = 2 ** (semitones / 12);
  const atempo = speed / pitch;
  if (atempo > 1.0001 || atempo < 0.5) {
    throw new Error(`Computed atempo ${atempo.toFixed(4)} out of allowed [0.5, 1.0] range`);
  }

  const filters: string[] = [];
  if (Math.abs(semitones) > 1e-6) {
    filters.push(`asetrate=${sampleRate}*${pitch.toFixed(6)}`, `aresample=${sampleRate}`);
  }
  if (Math.abs(atempo - 1) > 1e-4) {
    filters.push(`atempo=${atempo.toFixed(5)}`);
  }
  // Warm, gentle tone: remove the harsh 3.5 kHz +3 dB & 8 kHz +2 dB boosts from v3.1,
  // gently warm low-mids (240 Hz), soften upper-mid/sibilance, and use soft 2:1 compression.
  filters.push(
    'highpass=f=80',
    'equalizer=f=240:t=q:w=1.0:g=1.5',
    'equalizer=f=3500:t=q:w=1.2:g=-1.5',
    'equalizer=f=7500:t=q:w=1.2:g=-1.5',
    'acompressor=threshold=-20dB:ratio=2:attack=15:release=180:makeup=1.5',
    'loudnorm=I=-16:TP=-1.5',
  );
  assertNoSpeedup(filters);
  return filters;
}

/** Assert that no atempo filter in the FFmpeg chain accelerates playback above 1.0x. */
export function assertNoSpeedup(filters: readonly string[]): void {
  for (const f of filters) {
    const m = /^atempo=([0-9.eE+-]+)$/.exec(f.trim());
    if (m) {
      const val = Number(m[1]);
      if (!Number.isFinite(val) || val > 1.0001) {
        throw new Error(`Disallowed atempo speedup in filter chain: ${f}`);
      }
    }
  }
}

export const VOICE_PRESETS: Record<string, VoicePreset> = {
  'orig-warm': {
    id: 'orig-warm',
    label: 'A：原參考音・不升調・溫暖柔化 0.96x',
    semitones: 0,
    speed: DEFAULT_VOICE_SPEED,
    buildFilterChain: (sampleRate = VOICE_SAMPLE_RATE) =>
      buildWarmFilterChain({ semitones: 0, speed: DEFAULT_VOICE_SPEED, sampleRate }),
  },
  'half-semi-warm': {
    id: 'half-semi-warm',
    label: 'B：原參考音・升 0.5 半音・溫暖柔化 0.96x',
    semitones: 0.5,
    speed: DEFAULT_VOICE_SPEED,
    buildFilterChain: (sampleRate = VOICE_SAMPLE_RATE) =>
      buildWarmFilterChain({ semitones: 0.5, speed: DEFAULT_VOICE_SPEED, sampleRate }),
  },
  'soft-ref-warm': {
    id: 'soft-ref-warm',
    label: 'C：較柔參考音段・不升調・溫暖柔化 0.96x',
    semitones: 0,
    speed: DEFAULT_VOICE_SPEED,
    promptText: SOFT_PROMPT_TEXT,
    buildFilterChain: (sampleRate = VOICE_SAMPLE_RATE) =>
      buildWarmFilterChain({ semitones: 0, speed: DEFAULT_VOICE_SPEED, sampleRate }),
  },
  'soft-ref-natural': {
    id: 'soft-ref-natural',
    label: 'D：較柔參考音段・不升調・原速溫暖 1.00x',
    semitones: 0,
    speed: 1.0,
    promptText: SOFT_PROMPT_TEXT,
    buildFilterChain: (sampleRate = VOICE_SAMPLE_RATE) =>
      buildWarmFilterChain({ semitones: 0, speed: 1.0, sampleRate }),
  },
};

export const DEFAULT_VOICE_PRESET_ID = 'soft-ref-natural';

/**
 * Estimate relative spoken duration weight for a cue inside a sentence.
 * Strips inline [:bopomofo] tags and accounts for CJK syllables, English tokens,
 * and internal/trailing pauses.
 */
export function estimateSpokenWeight(spokenText: string, isFinalInSentence: boolean): number {
  const clean = spokenText.replace(/\[:[^\]]+\]/g, '');
  let weight = 0;
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i]!;
    if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch)) {
      weight += 1.0;
      i++;
    } else if (/[A-Za-z0-9]/.test(ch)) {
      let j = i + 1;
      while (j < clean.length && /[A-Za-z0-9]/.test(clean[j]!)) j++;
      const token = clean.slice(i, j);
      if (token.length === 1) {
        weight += 1.0;
      } else if (/^[A-Z]+$/.test(token)) {
        // Spelled-out acronym like APP or CCTV
        weight += token.length * 0.95;
      } else {
        weight += Math.max(1.3, token.length * 0.45);
      }
      i = j;
    } else if (ch === '、') {
      weight += 0.35;
      i++;
    } else if (ch === '，' || ch === '：' || ch === '；') {
      const atEnd = i === clean.length - 1;
      weight += atEnd && isFinalInSentence ? 0 : 0.7;
      i++;
    } else {
      i++;
    }
  }
  return Math.max(0.5, weight);
}

/**
 * Detect internal low-energy pause valleys inside a synthesized sentence WAV.
 * Used to snap character-weighted subtitle boundaries to true comma/breath pauses.
 */
export function detectPauseValleys(
  samples: Int16Array,
  sampleRate: number,
  opts: {
    windowMs?: number;
    hopMs?: number;
    minPauseMs?: number;
    edgeGuardSec?: number;
    thresholdRatio?: number;
  } = {},
): PauseValley[] {
  const windowMs = opts.windowMs ?? 20;
  const hopMs = opts.hopMs ?? 10;
  const minPauseMs = opts.minPauseMs ?? 65;
  const edgeGuardSec = opts.edgeGuardSec ?? 0.16;
  const thresholdRatio = opts.thresholdRatio ?? 0.12;

  const win = Math.max(1, Math.round((windowMs / 1000) * sampleRate));
  const hop = Math.max(1, Math.round((hopMs / 1000) * sampleRate));
  if (samples.length < win) return [];

  const rms: number[] = [];
  for (let start = 0; start + win <= samples.length; start += hop) {
    let sumSq = 0;
    for (let k = 0; k < win; k++) {
      const s = samples[start + k]!;
      sumSq += s * s;
    }
    rms.push(Math.sqrt(sumSq / win));
  }

  const voiced = rms.filter((v) => v > 180).sort((a, b) => a - b);
  if (!voiced.length) return [];
  const medianVoiced = voiced[Math.floor(voiced.length * 0.5)]!;
  const threshold = Math.max(140, medianVoiced * thresholdRatio);
  const totalSec = samples.length / sampleRate;

  const valleys: PauseValley[] = [];
  let runStart = -1;
  for (let idx = 0; idx <= rms.length; idx++) {
    const quiet = idx < rms.length && rms[idx]! < threshold;
    if (quiet && runStart < 0) {
      runStart = idx;
    } else if (!quiet && runStart >= 0) {
      const startSec = (runStart * hop) / sampleRate;
      const endSec = ((idx - 1) * hop + win) / sampleRate;
      const durationSec = endSec - startSec;
      const midSec = (startSec + endSec) / 2;
      if (
        durationSec * 1000 >= minPauseMs &&
        midSec > edgeGuardSec &&
        midSec < totalSec - edgeGuardSec
      ) {
        valleys.push({ startSec, endSec, midSec, durationSec });
      }
      runStart = -1;
    }
  }
  return valleys;
}

/**
 * Align subtitle cues inside one continuous sentence, snapping predicted boundaries
 * to real acoustic pause valleys when available within a safe search window.
 */
export function alignSentenceCues(input: AlignedSentenceInput): Cue[] {
  const { cues, weights, startSec, durationSec, valleys = [] } = input;
  if (!cues.length || cues.length !== weights.length) {
    throw new Error('Invalid sentence cues/weights');
  }
  if (!(durationSec > 0) || weights.some((w) => !(w > 0))) {
    throw new Error('Invalid sentence duration or weight');
  }
  if (cues.length === 1) {
    return [
      {
        text: cues[0]!,
        startMs: Math.round(startSec * 1000),
        endMs: Math.round((startSec + durationSec) * 1000),
        timestampMs: null,
        confidence: null,
      },
    ];
  }

  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const minCueSec = Math.min(0.45, (durationSec / cues.length) * 0.45);
  const searchRadius = Math.min(0.55, Math.max(0.28, durationSec * 0.14));

  // Predict relative split points inside [0, durationSec]
  const boundaries: number[] = [0];
  let accWeight = 0;
  for (let i = 0; i < cues.length - 1; i++) {
    accWeight += weights[i]!;
    const predicted = (accWeight / totalWeight) * durationSec;
    const prevBound = boundaries[boundaries.length - 1]!;
    const remainingCues = cues.length - 1 - i;
    const minAllowed = prevBound + minCueSec;
    const maxAllowed = durationSec - remainingCues * minCueSec;

    let chosen = Math.min(maxAllowed, Math.max(minAllowed, predicted));
    let bestScore = Infinity;
    for (const v of valleys) {
      if (v.midSec < minAllowed || v.midSec > maxAllowed) continue;
      const dist = Math.abs(v.midSec - predicted);
      if (dist > searchRadius) continue;
      // Prefer valleys close to predicted time, with a slight bonus for clearer pauses.
      const score = dist - Math.min(0.12, v.durationSec * 0.35);
      if (score < bestScore) {
        bestScore = score;
        chosen = v.midSec;
      }
    }
    boundaries.push(chosen);
  }
  boundaries.push(durationSec);

  return cues.map((text, i) => ({
    text,
    startMs: Math.round((startSec + boundaries[i]!) * 1000),
    endMs: Math.round((startSec + boundaries[i + 1]!) * 1000),
    timestampMs: null,
    confidence: null,
  }));
}

/**
 * Align all cues across all sentences of a shot so:
 * - cues match real spoken spans inside each sentence,
 * - sentence gaps split cleanly at their midpoint (<= 0.21s from speech edges),
 * - first cue covers lead-in (from 0 ms) and last cue holds to shotSeconds * 1000.
 */
export function alignShotCues(sentences: AlignedSentenceInput[], shotSeconds: number): Cue[] {
  if (!sentences.length) throw new Error('Shot has no sentences');
  const perSentence = sentences.map((s) => alignSentenceCues(s));
  const flat: Cue[] = [];

  for (let sIdx = 0; sIdx < perSentence.length; sIdx++) {
    const group = perSentence[sIdx]!;
    for (const cue of group) flat.push({ ...cue });
    if (sIdx < perSentence.length - 1) {
      const prevEnd = flat[flat.length - 1]!.endMs;
      const nextStart = perSentence[sIdx + 1]![0]!.startMs;
      const mid = Math.round((prevEnd + nextStart) / 2);
      flat[flat.length - 1]!.endMs = mid;
      perSentence[sIdx + 1]![0]!.startMs = mid;
    }
  }

  flat[0]!.startMs = 0;
  flat[flat.length - 1]!.endMs = Math.round(shotSeconds * 1000);
  return flat;
}

/**
 * Compute required shot length in 0.5-second (15-frame) increments so natural
 * narration fits with comfortable, uniform lead-in and tail breathing room
 * without any speedup or excessive dead air.
 */
export function recommendShotSeconds(
  narrationDurationSec: number,
  baseSeconds: number,
  leadInSec = LEAD_IN_SEC,
  minTailSec = MIN_TAIL_SEC,
): number {
  if (!(narrationDurationSec > 0)) throw new Error('Invalid narration duration');
  return Math.max(baseSeconds, Math.ceil((leadInSec + narrationDurationSec + minTailSec) * 2) / 2);
}
