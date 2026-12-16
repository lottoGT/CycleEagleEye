import { describe, expect, it } from 'vitest';
import { replayFrameFromSnapshot, replayRankingModeAt } from './replay.js';
import type { RiderState, RoomSnapshot } from './schemas.js';

function riderState(overrides: Partial<RiderState>): RiderState {
  return {
    riderId: 'r1',
    lat: 24,
    lng: 121,
    eleM: null,
    headingDeg: null,
    speedKph: 30,
    routeDistM: 1000,
    riddenM: 1000,
    hrBpm: 150,
    powerW: 200,
    powerEstimated: false,
    wPerKg: 3,
    rank: 1,
    gapToLeaderM: 0,
    gapToLeaderS: 0,
    groupId: 'g1',
    source: 'karoo',
    lastSeenAt: 1000,
    online: true,
    ...overrides,
  };
}

function makeSnapshot(states: RiderState[], serverTime = 10_000): RoomSnapshot {
  return {
    eventId: 'e1',
    status: 'live',
    serverTime,
    endsAt: 100_000,
    riders: [],
    states,
    groups: [],
    rankingMode: 'route',
  };
}

describe('replayFrameFromSnapshot', () => {
  it('keeps only online riders', () => {
    const snap = makeSnapshot([
      riderState({ riderId: 'on', online: true }),
      riderState({ riderId: 'off', online: false }),
    ]);
    const frame = replayFrameFromSnapshot(snap);
    expect(frame).not.toBeNull();
    expect(frame!.t).toBe(10_000);
    expect(frame!.p.map((pt) => pt[0])).toEqual(['on']);
  });

  it('rounds coordinates to 6 decimals and routeDistM to integer (keeping null)', () => {
    const snap = makeSnapshot([
      riderState({ riderId: 'a', lat: 24.1234567, lng: 121.7654321, routeDistM: 1234.6 }),
      riderState({ riderId: 'b', lat: 24.5, lng: 121.5, routeDistM: null }),
    ]);
    const frame = replayFrameFromSnapshot(snap);
    expect(frame!.p).toEqual([
      ['a', 24.123457, 121.765432, 1235],
      ['b', 24.5, 121.5, null],
    ]);
  });

  it('returns null when all riders are offline', () => {
    const snap = makeSnapshot([
      riderState({ riderId: 'a', online: false }),
      riderState({ riderId: 'b', online: false }),
    ]);
    expect(replayFrameFromSnapshot(snap)).toBeNull();
    expect(replayFrameFromSnapshot(makeSnapshot([]))).toBeNull();
  });
});

describe('replayRankingModeAt', () => {
  it('returns free when strictly more than half of positioned riders are off-route', () => {
    expect(replayRankingModeAt([{ routeDistM: null }, { routeDistM: null }])).toBe('free');
    expect(replayRankingModeAt([{ routeDistM: null }, { routeDistM: null }, { routeDistM: 100 }])).toBe('free');
    expect(replayRankingModeAt([{ routeDistM: null }, { routeDistM: 100 }])).toBe('route');
    expect(replayRankingModeAt([{ routeDistM: 100 }, { routeDistM: 200 }])).toBe('route');
  });

  it('falls back when no riders are present', () => {
    expect(replayRankingModeAt([], 'route')).toBe('route');
    expect(replayRankingModeAt([], 'free')).toBe('free');
  });
});
