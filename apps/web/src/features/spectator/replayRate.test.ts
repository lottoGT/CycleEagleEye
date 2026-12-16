import { describe, expect, it } from 'vitest';
import { defaultReplayRate } from './ReplayBar.js';

describe('defaultReplayRate', () => {
  it('aims for about a minute and a half of playback', () => {
    expect(defaultReplayRate(3 * 3600_000)).toBe(120);
    expect(defaultReplayRate(90 * 60_000)).toBe(60);
    expect(defaultReplayRate(5 * 3600_000)).toBe(300);
    expect(defaultReplayRate(90_000)).toBe(10);
  });
});
