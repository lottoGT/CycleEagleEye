import { describe, expect, it } from 'vitest';
import { TRACKER_TEST_TURN_OFF_AFTER_MS, type RoomSnapshot, type RiderState } from '@cgel/shared';
import {
  receiptFor,
  shouldRemindTurnOffTraccar,
  sourceLabel,
  traccarGuideReceiptState,
} from './traccarView.js';

const state = (lastSeenAt: number): RiderState => ({
  riderId: 'r1', lat: 25, lng: 121, eleM: null, headingDeg: null, speedKph: null, routeDistM: null, riddenM: null,
  hrBpm: null, powerW: null, powerEstimated: false, wPerKg: null, rank: null, gapToLeaderM: null,
  gapToLeaderS: null, groupId: null, source: 'phone', lastSeenAt, online: true,
});
const snap = (states: RiderState[], serverTime = 100_000): RoomSnapshot => ({
  eventId: 'e', status: 'live', serverTime, endsAt: 1e12, riders: [], states, groups: [], rankingMode: 'route',
});

describe('receiptFor', () => {
  it('is none before any position, receiving when fresh, stale when old', () => {
    expect(receiptFor(null, 'r1').state).toBe('none');
    expect(receiptFor(snap([]), 'r1').state).toBe('none');
    expect(receiptFor(snap([state(95_000)]), 'r1')).toMatchObject({ state: 'receiving', lastSeenAt: 95_000, source: 'phone' });
    expect(receiptFor(snap([state(20_000)]), 'r1').state).toBe('stale');
    expect(receiptFor(snap([state(95_000)]), 'someone-else').state).toBe('none');
  });

  it('formats receipt source labels', () => {
    expect(sourceLabel('phone')).toBe('手機定位');
    expect(sourceLabel('karoo')).toBe('Karoo 車錶');
    expect(sourceLabel('simulator')).toBe('模擬器');
    expect(sourceLabel(null)).toBe('手機定位');
  });
});

describe('shouldRemindTurnOffTraccar & traccarGuideReceiptState', () => {
  it('reminds to turn off Traccar 3 minutes after a pre-ride test ping while waiting', () => {
    const pingAt = 1_000_000;
    expect(shouldRemindTurnOffTraccar({ phase: 'waiting', lastPingAt: null, now: pingAt })).toBe(false);
    expect(
      shouldRemindTurnOffTraccar({ phase: 'waiting', lastPingAt: pingAt, now: pingAt + TRACKER_TEST_TURN_OFF_AFTER_MS - 1 }),
    ).toBe(false);
    expect(
      shouldRemindTurnOffTraccar({ phase: 'waiting', lastPingAt: pingAt, now: pingAt + TRACKER_TEST_TURN_OFF_AFTER_MS }),
    ).toBe(true);
    expect(
      shouldRemindTurnOffTraccar({ phase: 'open', lastPingAt: pingAt, now: pingAt + TRACKER_TEST_TURN_OFF_AFTER_MS }),
    ).toBe(false);
  });

  it('derives guide receipt states for pre-ride test and open window', () => {
    const pingAt = 10_000;
    expect(
      traccarGuideReceiptState({
        phase: 'waiting',
        receipt: { state: 'none', lastSeenAt: null, source: null },
        lastPingAt: null,
        now: pingAt,
      }),
    ).toEqual({ kind: 'waiting', phase: 'waiting' });

    expect(
      traccarGuideReceiptState({
        phase: 'waiting',
        receipt: { state: 'none', lastSeenAt: null, source: null },
        lastPingAt: pingAt,
        now: pingAt + 60_000,
      }),
    ).toEqual({ kind: 'ping_ok', lastPingAt: pingAt, turnOffReminder: false, openedWithoutLiveData: false });

    expect(
      traccarGuideReceiptState({
        phase: 'waiting',
        receipt: { state: 'none', lastSeenAt: null, source: null },
        lastPingAt: pingAt,
        now: pingAt + TRACKER_TEST_TURN_OFF_AFTER_MS,
      }),
    ).toEqual({ kind: 'ping_ok', lastPingAt: pingAt, turnOffReminder: true, openedWithoutLiveData: false });

    expect(
      traccarGuideReceiptState({
        phase: 'open',
        receipt: { state: 'none', lastSeenAt: null, source: null },
        lastPingAt: pingAt,
        now: pingAt + TRACKER_TEST_TURN_OFF_AFTER_MS,
      }),
    ).toEqual({ kind: 'ping_ok', lastPingAt: pingAt, turnOffReminder: false, openedWithoutLiveData: true });

    expect(
      traccarGuideReceiptState({
        phase: 'open',
        receipt: { state: 'receiving', lastSeenAt: 95_000, source: 'phone' },
        lastPingAt: 95_000,
        now: 100_000,
      }),
    ).toEqual({ kind: 'receiving', lastSeenAt: 95_000, source: 'phone' });
  });
});
