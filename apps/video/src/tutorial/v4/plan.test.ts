import { describe, it, expect } from 'vitest';
import { toSpokenText, V4_BREEZY_RULES } from '../pronunciation.js';
import { alignSentence, rate } from '../common/narration.js';
import { fieldCues, phrases, timeV4 } from './timing.js';
import { english, shotCount } from './plan.js';

describe('V4 narration', () => {
  const tone = new Int16Array(rate).fill(3000);
  const line = (gap: number) => {
    const samples = new Int16Array(rate * 2 + gap);
    samples.set(tone);
    samples.set(tone, rate + gap);
    return alignSentence({ samples, channels: 1, sampleRate: rate }, '前面，後面。', ['before', 'after']);
  };
  it('only opts new V4 synthesis into the auditioned spellings', () => {
    expect(toSpokenText('GPX、TCX、FIT、Strava', V4_BREEZY_RULES)).toBe('G P X、T C X、F-I-T、Strava');
    expect(toSpokenText('Strava')).toBe('斯垂瓦');
  });
  it('matches the storyboard', () => {
    expect(shotCount).toBe(11);
    expect(english.length).toBe(19);
  });
  it('pads short rests but preserves long pauses and speech', () => {
    const short = line(rate * 0.1);
    expect(short.audio.samples.length).toBe(Math.round(rate * 2.2));
    expect(short.cues[1]?.startMs).toBe(1150);
    expect(line(rate * 0.6).audio.samples.length).toBe(rate * 2.6);
    expect(short.audio.samples.filter((v) => v === 3000)).toHaveLength(rate * 2);
  });
  it('uses fixed phrase gaps even when speech contains no pause', () => {
    const clip = { samples: tone, channels: 1, sampleRate: rate };
    const { cues } = phrases([['甲', 'A', clip, 300], ['乙', 'B', clip], ['丙', 'C', clip]]);
    expect(cues.map((cue) => cue.startMs)).toEqual([0, 1300, 2700]);
  });
  it('cuts on a frame after speech, with a bounded gap to the next shot', () => {
    const { shot, audio } = timeV4('S04', [line(3700), line(4030)]);
    expect(shot.cues[2]!.startMs - shot.cues[1]!.endMs).toBe(600);
    expect(audio.samples.length).toBe(Math.round(shot.seconds * 30) * 735);
    const tail = shot.seconds - shot.cues.at(-1)!.endMs / 1000;
    expect(tail).toBeGreaterThanOrEqual(0.899);
    expect(tail + shot.cues[0]!.startMs / 1000).toBeLessThan(1.15);
  });
  it('places one cue per highlighted field on the uncut take', () => {
    const input = { channels: 1, sampleRate: rate, samples: new Int16Array(rate * 11).fill(800) };
    expect(fieldCues('S07-1', input)!.cues.slice(1).map((c) => c.text))
      .toEqual(['填標題', '集合點', '時間', '選路線', '加幾條安全規則', '按「建立活動」！']);
    expect(fieldCues('S08-0', input)!.cues[1]!.startMs).toBe(3750);
  });
});
