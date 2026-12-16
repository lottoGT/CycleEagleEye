import { describe, expect, it } from 'vitest';
import { TELEMETRY_OPENS_BEFORE_START_MS } from '@cgel/shared';
import { formatCountdown, opensAt, ridePhase } from './rideWindow.js';

const ev = { startsAt: 10_000_000, endsAt: 20_000_000 };

describe('ridePhase', () => {
  it('opens 30 minutes before the start and ends exactly at endsAt', () => {
    expect(opensAt(ev)).toBe(ev.startsAt - TELEMETRY_OPENS_BEFORE_START_MS);
    expect(ridePhase(ev, opensAt(ev) - 1)).toBe('waiting');
    expect(ridePhase(ev, opensAt(ev))).toBe('open');
    expect(ridePhase(ev, ev.endsAt - 1)).toBe('open');
    expect(ridePhase(ev, ev.endsAt)).toBe('ended');
  });
});

describe('formatCountdown', () => {
  it('formats by magnitude', () => {
    expect(formatCountdown(249_000)).toBe('4:09');
    expect(formatCountdown(3_900_000)).toBe('1 小時 05 分');
    expect(formatCountdown(2 * 86_400_000 + 3 * 3_600_000)).toBe('2 天 3 小時');
    expect(formatCountdown(-5)).toBe('0:00');
  });
});
