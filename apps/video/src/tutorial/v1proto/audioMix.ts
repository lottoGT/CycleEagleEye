/**
 * 旁白試配用的音訊小工具（純函式）：重新取樣、峰值對齊、比較音檔排列。
 * BreezyVoice 輸出 22050 Hz、macOS `say` 輸出 24000 Hz，比較前要轉成同一個取樣率。
 */
import { concatWithGaps, type PcmAudio } from '../wav.js';

/** 線性內插重新取樣（單聲道或多聲道交錯） */
export function resampleLinear(audio: PcmAudio, targetRate: number): PcmAudio {
  if (audio.sampleRate === targetRate) return audio;
  const { channels, samples, sampleRate } = audio;
  const inFrames = samples.length / channels;
  const outFrames = Math.max(0, Math.round((inFrames * targetRate) / sampleRate));
  const out = new Int16Array(outFrames * channels);
  const ratio = sampleRate / targetRate;
  for (let f = 0; f < outFrames; f++) {
    const src = f * ratio;
    const i0 = Math.min(inFrames - 1, Math.floor(src));
    const i1 = Math.min(inFrames - 1, i0 + 1);
    const frac = src - i0;
    for (let c = 0; c < channels; c++) {
      const a = samples[i0 * channels + c] ?? 0;
      const b = samples[i1 * channels + c] ?? 0;
      out[f * channels + c] = Math.round(a + (b - a) * frac);
    }
  }
  return { sampleRate: targetRate, channels, samples: out };
}

export function peakOf(audio: PcmAudio): number {
  let p = 0;
  for (const s of audio.samples) p = Math.max(p, Math.abs(s));
  return p;
}

/** 把峰值調到 `targetPeak`（0..32767），比較時兩種聲音音量才公平 */
export function normalizePeak(audio: PcmAudio, targetPeak = 26000): PcmAudio {
  const p = peakOf(audio);
  if (p === 0) return audio;
  const g = targetPeak / p;
  const out = new Int16Array(audio.samples.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(audio.samples[i]! * g)));
  return { ...audio, samples: out };
}

export interface ComparePair {
  a: PcmAudio;
  b: PcmAudio;
}

/**
 * 比較音檔：第一句 A、第一句 B、第二句 A、第二句 B…；同一句兩個版本之間停 `pairGapSec`，
 * 換下一句前停 `lineGapSec`。全部轉成 `sampleRate` 並對齊峰值。回傳音檔與每段的起訖秒數（依排列順序）。
 */
export function buildComparison(pairs: readonly ComparePair[], sampleRate: number, pairGapSec = 0.6, lineGapSec = 1.4) {
  const prep = (x: PcmAudio) => normalizePeak(resampleLinear(x, sampleRate));
  const silence = (sec: number): PcmAudio => ({ sampleRate, channels: 1, samples: new Int16Array(Math.round(sec * sampleRate)) });
  const parts: PcmAudio[] = [];
  const labels: ('a' | 'b' | 'gap')[] = [];
  pairs.forEach((p, i) => {
    if (i > 0) {
      // concatWithGaps 會在靜音段前後各補一次 pairGapSec，這裡扣掉，句與句之間總共停 lineGapSec
      parts.push(silence(Math.max(0, lineGapSec - 2 * pairGapSec)));
      labels.push('gap');
    }
    parts.push(prep(p.a));
    labels.push('a');
    parts.push(prep(p.b));
    labels.push('b');
  });
  for (const p of parts) if (p.channels !== 1) throw new Error('比較音檔只支援單聲道');
  const { audio, spans } = concatWithGaps(parts, pairGapSec);
  const segments = spans
    .map((s, i) => ({ ...s, kind: labels[i]! }))
    .filter((s) => s.kind !== 'gap') as { startSec: number; endSec: number; kind: 'a' | 'b' }[];
  return { audio, segments };
}
