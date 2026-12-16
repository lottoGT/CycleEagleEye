import { describe, expect, it } from 'vitest';
import type { RideEvent } from '@cgel/shared';
import { formatEventTime, fromTaipeiInput, groupEvents, toTaipeiInput } from './time.js';

const at = (iso: string) => Date.parse(iso);

describe('Taipei time inputs', () => {
  it('round-trips through the datetime-local value in UTC+8', () => {
    const ms = at('2026-11-20T23:30:00Z'); // 台灣 11/21 07:30
    expect(toTaipeiInput(ms)).toBe('2026-11-21T07:30');
    expect(fromTaipeiInput('2026-11-21T07:30')).toBe(ms);
  });

  it('rejects malformed or impossible dates', () => {
    expect(fromTaipeiInput('')).toBeNull();
    expect(fromTaipeiInput('2026-11-21 07:30')).toBeNull();
    expect(fromTaipeiInput('2026-02-30T07:00')).toBeNull();
  });
});

describe('formatEventTime', () => {
  const now = at('2026-11-16T00:00:00Z');
  it('shows one date for a same-day ride', () => {
    expect(formatEventTime(at('2026-11-20T23:00:00Z'), at('2026-11-21T04:30:00Z'), now)).toBe('11/21（六）07:00–12:30');
  });
  it('shows both dates across midnight and the year when it differs', () => {
    expect(formatEventTime(at('2027-01-01T14:00:00Z'), at('2027-01-02T02:00:00Z'), now)).toBe(
      '2027/1/1（五）22:00 – 1/2（六）10:00',
    );
  });
});

describe('groupEvents', () => {
  const ev = (id: string, status: RideEvent['status'], startsAt: number) =>
    ({ id, status, startsAt }) as RideEvent;
  it('splits by status and orders each group', () => {
    const groups = groupEvents([ev('a', 'ended', 1), ev('b', 'scheduled', 5), ev('c', 'scheduled', 3), ev('d', 'ended', 2), ev('e', 'live', 4)]);
    expect(groups.map((g) => [g.status, g.events.map((e) => e.id)])).toEqual([
      ['live', ['e']],
      ['scheduled', ['c', 'b']],
      ['ended', ['d', 'a']],
    ]);
  });
});
