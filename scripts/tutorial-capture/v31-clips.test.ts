import { it, expect } from 'vitest';
import { clips } from './v31-clips.js';
import { wrapZh, cards, taps } from '../../apps/video/src/tutorial/v31/cards.js';
import {
  baseLengths,
  lengths,
  shots,
  total,
  timeCues,
  english,
  shortenPauses,
} from '../../apps/video/src/tutorial/v31/plan.js';

it('fits every CDP cut to the base capture lengths and keeps v3.2 shot timeline consistent', () => {
  expect(baseLengths.reduce((a, b) => a + b, 0)).toBe(171);
  expect(total).toBe(lengths.reduce((a, b) => a + b, 0));
  expect(total).toBe(222.5);
  shots.forEach((shot, i) => {
    expect(shot.seconds).toBeGreaterThanOrEqual(shot.baseSeconds);
    if (i > 0) expect(shot.start).toBeCloseTo(shots[i - 1]!.start + shots[i - 1]!.seconds, 5);
  });
  for (const [id, parts] of Object.entries(clips)) {
    expect(parts.reduce((t, [, , d]) => t + d, 0)).toBe(shots.find((s) => s.id === id)?.baseSeconds);
  }
});
it('aligns bilingual cue boundaries without clipping long narration', () => {
  expect(english.flat()).toHaveLength(63);
  shots.forEach(({ seconds }, i) => {
    const text = english[i]!;
    const { cues, gap, pace } = timeCues(
      text,
      text.map(() => 6),
      seconds,
    );
    expect(cues[0]?.startMs).toBe(0);
    expect(cues.at(-1)?.endMs).toBe(seconds * 1000);
    expect((6 * text.length) / pace + gap * (text.length + 1)).toBeCloseTo(seconds);
    for (const [j, cue] of cues.entries()) if (j) expect(cue.startMs).toBe(cues[j - 1]?.endMs);
  });
  expect(() => timeCues(['test'], [0], 5)).toThrow();
});

it('preserves speech and short pauses but limits long silences', () => {
  const samples = Int16Array.from([260, -600, ...Array(1000).fill(0), -280, 80, 50, 790]);
  const cut = shortenPauses(samples, 1000);
  expect(cut.length).toBe(246);
  expect([...cut.slice(-4)]).toEqual([-280, 80, 50, 790]);
  expect([...cut.slice(0, 2)]).toEqual([260, -600]);
  expect(samples.length).toBe(1006);
});
it('keeps cues inside the phone and breaks only at phrase boundaries', () => {
  expect(cards).toHaveLength(shots.length);
  expect(wrapZh('S04-0', '打開手機觀戰室，就像在看自行車轉播！')).toBe('打開手機觀戰室，\n就像在看自行車轉播！');
  for (const [n, cues] of Object.entries(taps))
    for (const [at, x, y] of cues) {
      expect(at).toBeLessThan(shots[Number(n) - 1]!.seconds);
      expect(x).toBeLessThan(390);
      expect(y).toBeLessThan(844);
    }
});
