/**
 * 最小的 16-bit PCM WAV 讀寫（純函式，只用 Uint8Array / DataView）。
 * `tutorial-tts.ts` 用來把每句旁白去掉頭尾靜音、接成每鏡一個音檔，並算出每句的起訖時間。
 */

export interface PcmAudio {
  sampleRate: number;
  channels: number;
  /** 交錯排列的 16-bit 樣本 */
  samples: Int16Array;
}

function ascii(view: DataView, offset: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

export function parseWav(bytes: Uint8Array): PcmAudio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(view, 0, 4) !== 'RIFF' || ascii(view, 8, 4) !== 'WAVE') throw new Error('不是 WAV 檔');
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  let format = 0;
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      if (format !== 1 || bits !== 16) throw new Error(`只支援 16-bit PCM（format ${format}, ${bits} bits）`);
      const count = Math.floor(Math.min(size, bytes.byteLength - body) / 2);
      const samples = new Int16Array(count);
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(body + i * 2, true);
      return { sampleRate, channels, samples };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('WAV 檔沒有 data 區塊');
}

export function encodeWav(audio: PcmAudio): Uint8Array {
  const dataBytes = audio.samples.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const write = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, audio.channels, true);
  view.setUint32(24, audio.sampleRate, true);
  view.setUint32(28, audio.sampleRate * audio.channels * 2, true);
  view.setUint16(32, audio.channels * 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < audio.samples.length; i++) view.setInt16(44 + i * 2, audio.samples[i] ?? 0, true);
  return out;
}

export function durationSec(audio: PcmAudio): number {
  return audio.samples.length / audio.channels / audio.sampleRate;
}

/** 去掉頭尾低於門檻的靜音，前後各保留 marginSec */
export function trimSilence(audio: PcmAudio, threshold = 400, marginSec = 0.04): PcmAudio {
  const { samples, channels, sampleRate } = audio;
  const frames = samples.length / channels;
  const loud = (f: number) => {
    for (let c = 0; c < channels; c++) if (Math.abs(samples[f * channels + c] ?? 0) > threshold) return true;
    return false;
  };
  let first = 0;
  while (first < frames && !loud(first)) first++;
  if (first >= frames) return { ...audio, samples: new Int16Array(0) };
  let last = frames - 1;
  while (last > first && !loud(last)) last--;
  const margin = Math.round(marginSec * sampleRate);
  const from = Math.max(0, first - margin);
  const to = Math.min(frames, last + 1 + margin);
  return { ...audio, samples: samples.slice(from * channels, to * channels) };
}

/** 依序接起來，中間插入 gapSec 靜音；回傳合併音檔與每段起訖秒數 */
export function concatWithGaps(parts: PcmAudio[], gapSec: number): { audio: PcmAudio; spans: { startSec: number; endSec: number }[] } {
  const first = parts[0];
  if (!first) throw new Error('沒有音檔可以接');
  const { sampleRate, channels } = first;
  for (const p of parts) {
    if (p.sampleRate !== sampleRate || p.channels !== channels) throw new Error('取樣率或聲道數不一致');
  }
  const gap = Math.round(gapSec * sampleRate) * channels;
  const total = parts.reduce((n, p) => n + p.samples.length, 0) + gap * (parts.length - 1);
  const samples = new Int16Array(total);
  const spans: { startSec: number; endSec: number }[] = [];
  let pos = 0;
  parts.forEach((p, i) => {
    if (i > 0) pos += gap;
    samples.set(p.samples, pos);
    const startSec = pos / channels / sampleRate;
    pos += p.samples.length;
    spans.push({ startSec, endSec: pos / channels / sampleRate });
  });
  return { audio: { sampleRate, channels, samples }, spans };
}
