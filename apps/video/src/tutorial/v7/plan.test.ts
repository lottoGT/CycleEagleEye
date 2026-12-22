import { describe, expect, it } from 'vitest';
import { DEFAULT_VOICE_PRESET_ID, VOICE_PRESETS, assertNoSpeedup } from '../v31/narration.js';
import { baseLengths, buildV7SentenceJobs, english, lengths, rawCueGroups, shots, toV7SpokenText, total } from './plan.js';

describe('V7 tutorial plan', () => {
  it('defines 9 shots with half-second precision and matching cue counts', () => {
    expect(shots).toHaveLength(9);
    expect(baseLengths).toHaveLength(9);
    expect(lengths).toHaveLength(9);
    expect(rawCueGroups).toHaveLength(9);
    expect(english).toHaveLength(9);

    for (let i = 0; i < shots.length; i++) {
      expect(shots[i]!.id).toBe('S' + String(i + 1).padStart(2, '0'));
      expect(lengths[i]! * 2).toBe(Math.round(lengths[i]! * 2));
      expect(lengths[i]!).toBeGreaterThanOrEqual(baseLengths[i]!);
      expect(english[i]!).toHaveLength(rawCueGroups[i]!.length);
    }
    expect(total).toBe(lengths.reduce((a, b) => a + b, 0));
  });

  it('keeps each subtitle cue concise enough for 1920px 76px/46px single-line rendering', () => {
    const visualWidth = (s: string) =>
      Array.from(s).reduce((w, ch) => w + (/[\u0000-\u007f]/.test(ch) ? 0.55 : 1), 0);
    for (let i = 0; i < rawCueGroups.length; i++) {
      for (const zh of rawCueGroups[i]!) {
        const display = zh.trim().replace(/[，：；、]$/, '');
        expect(display.length).toBeGreaterThan(0);
        expect(visualWidth(display)).toBeLessThanOrEqual(22.5);
      }
      for (const en of english[i]!) {
        expect(en.length).toBeGreaterThan(0);
        expect(en.length).toBeLessThanOrEqual(62);
      }
    }
  });

  it('builds whole-sentence TTS jobs with V7 pronunciation overrides and no speedup', () => {
    const jobs = buildV7SentenceJobs();
    expect(jobs.length).toBeGreaterThanOrEqual(9);
    for (const job of jobs) {
      expect(job.text.endsWith('；')).toBe(false);
      expect(job.cues.length).toBeGreaterThan(0);
    }
    expect(toV7SpokenText('重試、重按、重算 3D')).toContain('重[:ㄔㄨㄥ2]試');
    expect(toV7SpokenText('重試、重按、重算 3D')).toContain('重[:ㄔㄨㄥ2]按');
    expect(toV7SpokenText('重試、重按、重算 3D')).toContain('重[:ㄔㄨㄥ2]算');
    expect(toV7SpokenText('歡迎到 GitHub')).toContain('Git Hub');

    const preset = VOICE_PRESETS[DEFAULT_VOICE_PRESET_ID]!;
    expect(preset.id).toBe('soft-ref-natural');
    expect(preset.speed).toBe(1.0);
    expect(preset.semitones).toBe(0);
    expect(() => assertNoSpeedup(preset.buildFilterChain())).not.toThrow();
  });

  it('rejects storyboard markdown whose narration diverges from plan cues', () => {
    const fakeBook = Array.from(
      { length: 9 },
      (_, i) => `| **S0${i + 1}** | 10 秒 | 畫面 | 不相符旁白 | en | src |`,
    ).join('\n');
    expect(() => buildV7SentenceJobs(fakeBook)).toThrow(/mismatch/i);
    expect(() => buildV7SentenceJobs('| **S01** | 10 秒 | a | b | c | d |')).toThrow(/Expected 9 shots/);
  });
});
