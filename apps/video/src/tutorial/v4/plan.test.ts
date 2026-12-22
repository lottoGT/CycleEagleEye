import { describe, it, expect } from 'vitest';
import { alignSentence, rate, timeShot } from '../common/narration.js';
import { english, lengths } from './plan.js';

describe('V4 narration', () => {
  const tone = new Int16Array(rate).fill(3000);
  const line = (gap: number) => {
    const samples = new Int16Array(rate * 2 + gap);
    samples.set(tone);
    samples.set(tone, rate + gap);
    return alignSentence({ samples, channels: 1, sampleRate: rate }, '前面，後面。', ['before', 'after']);
  };
  it('matches the storyboard', () => {
    expect(lengths.reduce((a, b) => a + b)).toBe(180);
    expect(english.length).toBe(19);
  });
  it('pads short rests but preserves long pauses and speech', () => {
    const short = line(rate * 0.1);
    expect(short.audio.samples.length).toBe(Math.round(rate * 2.2));
    expect(short.cues[1]?.startMs).toBe(1150);
    expect(line(rate * 0.6).audio.samples.length).toBe(rate * 2.6);
    expect(short.audio.samples.filter((v) => v === 3000)).toHaveLength(rate * 2);
  });
  it('extends an overrun without speeding up either sentence', () => {
    const { shot, audio } = timeShot('S01', 3, [line(rate * 0.2), line(rate * 0.2)]);
    expect(shot.seconds).toBe(6);
    expect(shot.cues[2]!.startMs - shot.cues[1]!.endMs).toBe(400);
    expect(audio.samples.length).toBe(rate * 6);
  });
});
