import { concatWithGaps, durationSec, trimSilence, type PcmAudio } from '../wav.js';

export interface Cue {
  text: string;
  en: string;
  startMs: number;
  endMs: number;
  timestampMs: null;
  confidence: null;
}
export type Shot = { id: string; seconds: number; cues: Cue[] };
export const rate = 22050;

// Use the spoken length of acronyms, not the number of Latin characters.
function weight(text: string) {
  return text
    .replaceAll('CycleEagleEye', '一二三四五')
    .replaceAll('Strava', '一二三')
    .replace('code', '一')
    .replace(/[。！「」，、：；\s]/g, '').length;
}

// Find real inter-phrase rests near punctuation. Never cut a vowel to force a pause.
export function alignSentence(input: PcmAudio, zh: string, translations: string[]) {
  if (input.channels !== 1 || input.sampleRate !== rate) throw Error('Expected mono 22050 Hz');
  const audio = trimSilence(input, 180, 0.025);
  const samples = audio.samples;
  if (!samples.length) throw Error('Silent sentence');
  const rests: { mid: number; length: number }[] = [];
  let from = 0;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]!) < 210) continue;
    if (from > 0 && i - from >= 0.045 * rate) rests.push({ mid: Math.floor((from + i) / 2), length: i - from });
    from = i + 1;
  }
  const parts = zh.split(/(?<=[，：；])/);
  if (parts.length !== translations.length) throw Error('Translation mismatch: ' + zh);
  const total = weight(zh);
  let done = 0,
    previous = 0;
  const splits = parts.slice(0, -1).map((part, i) => {
    done += weight(part);
    const target = (samples.length * done) / total;
    const radius = Math.min(
      1.05 * rate,
      (samples.length / total) * Math.min(weight(part), weight(parts[i + 1]!)) * 0.48,
    );
    const score = (r: (typeof rests)[number]) =>
      Math.min(0.4 * rate, r.length) - Math.abs(r.mid - target) * 0.21;
    const rest = rests
      .filter((r) => Math.abs(r.mid - target) < radius && r.mid > previous)
      .sort((a, b) => score(b) - score(a))[0];
    previous = rest?.mid ?? Math.round(target);
    return { pos: previous, pad: rest ? Math.max(0, Math.round(0.2 * rate) - rest.length) : 0 };
  });
  const out = new Int16Array(samples.length + splits.reduce((n, s) => n + s.pad, 0));
  let src = 0,
    dst = 0;
  const cues = parts.map((part, i) => {
    const startMs = Math.round((dst * 1000) / rate);
    const { pos, pad } = splits[i] ?? { pos: samples.length, pad: 0 };
    out.set(samples.subarray(src, pos), dst);
    dst += pos - src + pad;
    src = pos;
    return {
      startMs,
      endMs: Math.round((dst * 1000) / rate),
      text: part.replace(/[，：；]$/, ''),
      en: translations[i]!,
      timestampMs: null,
      confidence: null,
    };
  });
  return { audio: { ...audio, samples: out }, cues };
}

export function timeShot(id: string, minSeconds: number, lines: ReturnType<typeof alignSentence>[]) {
  const { audio, spans } = concatWithGaps(
    lines.map((l) => l.audio),
    0.4,
  );
  const seconds = Math.max(minSeconds, Math.ceil(durationSec(audio) + 0.9));
  const lead = Math.min(1.4, (seconds - durationSec(audio)) / 2);
  const cues = lines.flatMap((l, i) =>
    l.cues.map((c) => {
      const offset = Math.round((spans[i]!.startSec + lead) * 1000);
      return { ...c, startMs: c.startMs + offset, endMs: c.endMs + offset };
    }),
  );
  const samples = new Int16Array(seconds * rate);
  samples.set(audio.samples, Math.round(lead * rate));
  return { shot: { id, seconds, cues }, audio: { ...audio, samples } };
}
