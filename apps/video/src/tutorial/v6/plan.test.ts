import { expect, it } from 'vitest';
import { captionText, english, lengths } from './plan.js';

it('keeps eight shots and fourteen complete takes', () => {
  expect(lengths).toHaveLength(8);
  expect(lengths.reduce((a, b) => a + b)).toBe(126);
  expect(english.map((row) => row.length)).toEqual([1, 2, 5, 1, 4, 3, 2, 4, 6, 3, 2, 2, 2, 1]);
});

it('splits the long intel list without separating the watch room and phone', () => {
  const cues = captionText('排好、聊天室，還有沿線 CCTV、天氣風向和即時路況！').split(/(?<=[，：；])/);
  expect(cues).toHaveLength(4);
  expect(captionText('觀戰室、車手')).toBe('觀戰室、車手');
});

import { groupCuesIntoSentences, SENTENCE_GAP_SEC, VOICE_PRESETS } from '../v31/narration.js';

it('uses V1 soft-reference natural voice without retiming', () => {
  const preset = VOICE_PRESETS['soft-ref-natural']!;
  expect(SENTENCE_GAP_SEC).toBe(0.42);
  expect(preset.speed).toBe(1);
  expect(preset.semitones).toBe(0);
  expect(preset.buildFilterChain().join(',')).not.toMatch(/atempo|asetrate/);
});

it('keeps all six intel captions in one voice take', () => {
  const zh=captionText('往上拉開下方情報欄，五個分頁一次搞定：車手依距離由近到遠排好、聊天室會用藍色 🚐 補給車底色發言，還有沿線 CCTV、天氣風向和即時路況！');
  const jobs=groupCuesIntoSentences('S06',zh.split(/(?<=[。！？，：；])/));
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.cues).toHaveLength(english[8]!.length);
});
