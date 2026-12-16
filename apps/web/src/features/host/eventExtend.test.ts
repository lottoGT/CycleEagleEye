import { describe, expect, it } from 'vitest';
import type { HostRider, RiderState } from '@cgel/shared';
import { EXTEND_REMINDER_BEFORE_END_MS, RIDING_SPEED_KPH_MIN, shouldRemindExtendEvent } from './eventExtend.js';

const startsAt = 1_000_000;
const endsAt = startsAt + 2 * 3600_000;
const baseEvent = { startsAt, endsAt, trashedAt: null, status: 'live' as const };

const rider = (id: string, finishedAt: number | null = null): Pick<HostRider, 'id' | 'finishedAt'> => ({
  id,
  finishedAt,
});

const state = (riderId: string, over: Partial<RiderState> = {}): RiderState => ({
  riderId,
  lat: 25,
  lng: 121,
  eleM: null,
  headingDeg: null,
  speedKph: 25,
  routeDistM: 1000,
  riddenM: 1000,
  hrBpm: null,
  powerW: null,
  powerEstimated: false,
  wPerKg: null,
  rank: 1,
  gapToLeaderM: 0,
  gapToLeaderS: 0,
  groupId: null,
  source: 'phone',
  lastSeenAt: endsAt - 10_000,
  online: true,
  ...over,
});

describe('shouldRemindExtendEvent', () => {
  const withinWindow = endsAt - 10 * 60_000;

  it('returns true within 15 minutes of endsAt when an online non-finished rider is moving', () => {
    expect(
      shouldRemindExtendEvent({
        event: baseEvent,
        snapshot: { status: 'live', states: [state('r1', { speedKph: RIDING_SPEED_KPH_MIN })] },
        riders: [rider('r1')],
        now: withinWindow,
      }),
    ).toBe(true);

    expect(
      shouldRemindExtendEvent({
        event: baseEvent,
        snapshot: { status: 'live', states: [state('r1')] },
        riders: [rider('r1')],
        now: endsAt - EXTEND_REMINDER_BEFORE_END_MS,
      }),
    ).toBe(true);
  });

  it('returns false outside the 15-minute window or after the event ends', () => {
    expect(
      shouldRemindExtendEvent({
        event: baseEvent,
        snapshot: { status: 'live', states: [state('r1')] },
        riders: [rider('r1')],
        now: endsAt - EXTEND_REMINDER_BEFORE_END_MS - 1,
      }),
    ).toBe(false);

    expect(
      shouldRemindExtendEvent({
        event: baseEvent,
        snapshot: { status: 'live', states: [state('r1')] },
        riders: [rider('r1')],
        now: endsAt,
      }),
    ).toBe(false);

    expect(
      shouldRemindExtendEvent({
        event: { ...baseEvent, status: 'ended' },
        snapshot: { status: 'ended', states: [state('r1')] },
        riders: [rider('r1')],
        now: withinWindow,
      }),
    ).toBe(false);

    expect(
      shouldRemindExtendEvent({
        event: { ...baseEvent, trashedAt: startsAt },
        snapshot: { status: 'live', states: [state('r1')] },
        riders: [rider('r1')],
        now: withinWindow,
      }),
    ).toBe(false);
  });

  it('returns false when online riders are stopped, paused, finished, offline, or have unknown speed', () => {
    const cases: { st: RiderState; r: Pick<HostRider, 'id' | 'finishedAt'> }[] = [
      { st: state('r1', { speedKph: 0 }), r: rider('r1') },
      { st: state('r1', { speedKph: 1.5 }), r: rider('r1') },
      { st: state('r1', { speedKph: null }), r: rider('r1') },
      { st: state('r1', { online: false, speedKph: 30 }), r: rider('r1') },
      { st: state('r1', { trackingPaused: true, speedKph: 30 }), r: rider('r1') },
      { st: state('r1', { speedKph: 30 }), r: rider('r1', withinWindow - 1000) },
    ];
    for (const c of cases) {
      expect(
        shouldRemindExtendEvent({
          event: baseEvent,
          snapshot: { status: 'live', states: [c.st] },
          riders: [c.r],
          now: withinWindow,
        }),
      ).toBe(false);
    }
  });
});
