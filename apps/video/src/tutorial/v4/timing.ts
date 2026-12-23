import { concatWithGaps, durationSec, trimSilence, type PcmAudio } from '../wav.js';
import { rate, type Cue } from '../common/narration.js';

export type Line = { audio: PcmAudio; cues: Cue[] };
export type Phrase = [text: string, en: string, audio: PcmAudio, pauseMs?: number];

// Cut at verified quiet points in the original v3 takes. Pad the trimmed
// phrases in PCM so the caption and highlight clocks use the same samples.
export function phrases(parts: Phrase[]): Line {
  const cues: Cue[] = [];
  let cursor = 0;
  const clips = parts.map(([text, en, input, pauseMs = 400], i) => {
    if (input.channels !== 1 || input.sampleRate !== rate) throw Error('Expected mono 22050 Hz');
    const clip = trimSilence(input, 180, 0.015);
    if (!clip.samples.length) throw Error('Empty phrase: ' + text);
    const startMs = Math.round(cursor * 1000 / rate);
    cursor += clip.samples.length;
    cues.push({ text, en, startMs, endMs: Math.round(cursor * 1000 / rate), timestampMs: null, confidence: null });
    const gap = i === parts.length - 1 ? 0 : Math.round(rate * pauseMs / 1000);
    cursor += gap;
    const samples = new Int16Array(clip.samples.length + gap);
    samples.set(clip.samples);
    return { ...clip, samples };
  });
  return { audio: concatWithGaps(clips, 0).audio, cues };
}

export function timeV4(id: string, lines: Line[]) {
  const { audio, spans } = concatWithGaps(lines.map((l) => l.audio), 0.6);
  const lead = 0.16;
  const frames = Math.ceil((lead + durationSec(audio) + 0.9) * 30);
  const samples = new Int16Array(frames * (rate / 30));
  samples.set(audio.samples, Math.round(rate * lead));
  const cues = lines.flatMap((l, i) => {
    const offset = Math.round((lead + spans[i]!.startSec) * 1000);
    return l.cues.map((c) => ({ ...c, startMs: c.startMs + offset, endMs: c.endMs + offset }));
  });
  return { shot: { id, seconds: frames / 30, cues }, audio: { ...audio, samples } };
}

// Original, untouched v3 voice files. Offsets measured against raw WAVs
// (word timestamps checked against the waveform), before trimming.
export function fieldCues(id: string, input: PcmAudio): Line | undefined {
  const marks: [number, string, string][] = id === 'S07-1' ? [
    [0, '按「新增活動」', 'Click New Event.'],
    [2780, '填標題', 'Enter a title,'],
    [4100, '集合點', 'a meeting point,'],
    [5220, '時間', 'and start and end times.'],
    [6300, '選路線', 'Pick a route.'],
    [7370, '加幾條安全規則', 'Add safety rules.'],
    [9630, '按「建立活動」！', 'Click Create Event!'],
  ] : id === 'S08-0' ? [
    [0, '建好後會看到車手邀請連結', 'Find the rider invitation link'],
    [3750, '和觀戰連結', 'and the spectator link.'],
    [5400, '已經自動換成對外網址', 'Both use your public URL.'],
    [7780, '記得分享這兩個', 'Share these two links,'],
    [9700, '不要直接傳主機網址！', 'never the bare server address!'],
  ] : [];
  if (!marks.length) return;
  const audio = trimSilence(input, 180, 0.025);
  const removed = Math.max(0, input.samples.findIndex((s) => Math.abs(s) > 180) - Math.round(rate * 0.025));
  const start = (i: number) => {
    const mark = marks[i];
    return mark ? Math.max(0, mark[0] - Math.round(removed * 1000 / rate)) : Math.round(durationSec(audio) * 1000);
  };
  const cues = marks.map(([, text, en], i) => {
    if (start(i + 1) <= start(i)) throw Error('Check V4 v3 cue offsets: ' + id);
    return { text, en, startMs: start(i), endMs: start(i + 1), timestampMs: null, confidence: null };
  });
  return { audio, cues };
}
