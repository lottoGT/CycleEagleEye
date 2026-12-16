import { describe, expect, it } from 'vitest';
import { concatWithGaps, durationSec, encodeWav, parseWav, trimSilence, type PcmAudio } from './wav.js';

const RATE = 1000;

function tone(silentBefore: number, loud: number, silentAfter: number): PcmAudio {
  const samples = new Int16Array(silentBefore + loud + silentAfter);
  for (let i = 0; i < loud; i++) samples[silentBefore + i] = i % 2 === 0 ? 5000 : -5000;
  return { sampleRate: RATE, channels: 1, samples };
}

describe('WAV 讀寫', () => {
  it('編碼後再解析得到同樣的樣本', () => {
    const a = tone(10, 20, 10);
    const back = parseWav(encodeWav(a));
    expect(back.sampleRate).toBe(RATE);
    expect(back.channels).toBe(1);
    expect(Array.from(back.samples)).toEqual(Array.from(a.samples));
    expect(durationSec(back)).toBeCloseTo(0.04, 6);
  });

  it('跳過 data 前面的其他區塊（macOS say 會寫 FLLR）', () => {
    const wav = encodeWav(tone(0, 4, 0));
    const extra = new Uint8Array(8 + 6);
    extra.set([70, 76, 76, 82, 6, 0, 0, 0]); // 'FLLR' + size 6
    const merged = new Uint8Array(wav.length + extra.length);
    merged.set(wav.subarray(0, 36), 0);
    merged.set(extra, 36);
    merged.set(wav.subarray(36), 36 + extra.length);
    expect(parseWav(merged).samples.length).toBe(4);
  });

  it('不是 WAV 時丟錯誤', () => {
    expect(() => parseWav(new Uint8Array(64))).toThrow();
  });
});

describe('靜音修剪與串接', () => {
  it('去掉頭尾靜音但保留邊界', () => {
    const t = trimSilence(tone(300, 100, 300), 400, 0.05);
    expect(t.samples.length).toBe(100 + 50 + 50);
  });

  it('全靜音會變成空的', () => {
    expect(trimSilence(tone(100, 0, 0)).samples.length).toBe(0);
  });

  it('串接時插入靜音並回報每段時間', () => {
    const { audio, spans } = concatWithGaps([tone(0, 500, 0), tone(0, 250, 0)], 0.25);
    expect(audio.samples.length).toBe(500 + 250 + 250);
    expect(spans).toEqual([
      { startSec: 0, endSec: 0.5 },
      { startSec: 0.75, endSec: 1 },
    ]);
  });

  it('取樣率不同時拒絕串接', () => {
    expect(() => concatWithGaps([tone(0, 1, 0), { ...tone(0, 1, 0), sampleRate: 2000 }], 0)).toThrow();
  });
});
