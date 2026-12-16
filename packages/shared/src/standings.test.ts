import { describe, expect, it } from 'vitest';
import type { Rider } from './schemas.js';
import { buildSnapshot, computeStandings, eventStatusAt, redactSnapshotFor, type LatestRiderState } from './standings.js';

const NOW = 1_000_000;

function state(riderId: string, routeDistM: number | null, extra: Partial<LatestRiderState> = {}): LatestRiderState {
  return {
    riderId,
    lat: 25,
    lng: 121,
    eleM: null,
    headingDeg: null,
    speedKph: 36,
    routeDistM,
    riddenM: routeDistM,
    hrBpm: 150,
    powerW: 220,
    powerEstimated: false,
    wPerKg: 3.2,
    source: 'karoo',
    lastSeenAt: NOW - 1000,
    ...extra,
  };
}

function rider(id: string, shareHeartRate: boolean, sharePower = shareHeartRate): Rider {
  return {
    id,
    eventId: 'e',
    name: id,
    avatarId: 'letter',
    color: '#fff',
    heightCm: null,
    weightKg: 68,
    ftpW: 255,
    shareHeartRate,
    sharePower,
    shareMetrics: shareHeartRate && sharePower,
    joinedAt: 0,
  };
}

describe('eventStatusAt', () => {
  it('derives status from the time window', () => {
    expect(eventStatusAt(100, 200, 99)).toBe('scheduled');
    expect(eventStatusAt(100, 200, 100)).toBe('live');
    expect(eventStatusAt(100, 200, 199)).toBe('live');
    expect(eventStatusAt(100, 200, 200)).toBe('ended');
  });
});

describe('computeStandings', () => {
  it('ranks by route distance and computes gaps to the leader', () => {
    const { states } = computeStandings([state('b', 900), state('a', 1000), state('c', 400, { speedKph: 3 })], NOW);
    expect(states.map((s) => [s.riderId, s.rank, s.gapToLeaderM, s.gapToLeaderS])).toEqual([
      ['a', 1, 0, 0],
      ['b', 2, 100, 10], // 100 m ÷ 10 m/s
      ['c', 3, 600, null], // 3 km/h 太慢，不換算秒數
    ]);
  });

  it('keeps an unknown speed as null and gives no time gap for it', () => {
    const { states } = computeStandings([state('a', 1000), state('b', 600, { speedKph: null })], NOW);
    const b = states.find((s) => s.riderId === 'b');
    expect(b).toMatchObject({ speedKph: null, gapToLeaderM: 400, gapToLeaderS: null });
  });

  it('leaves riders without route distance unranked but still includes their position', () => {
    const { states, groups } = computeStandings([state('x', null), state('a', 500)], NOW);
    expect(states.map((s) => [s.riderId, s.rank, s.gapToLeaderM, s.groupId])).toEqual([
      ['a', 1, 0, 'g1'],
      ['x', null, null, null],
    ]);
    expect(groups).toHaveLength(1);
  });

  it('has no ranks or groups when nobody is on a route', () => {
    const { states, groups } = computeStandings([state('x', null), state('y', null)], NOW);
    expect(states.every((s) => s.rank === null)).toBe(true);
    expect(groups).toEqual([]);
  });

  it('marks riders offline after RIDER_OFFLINE_AFTER_MS and keeps them out of groups', () => {
    const { states, groups } = computeStandings(
      [state('a', 1000), state('gone', 200, { lastSeenAt: NOW - 31_000 })],
      NOW,
    );
    const gone = states.find((s) => s.riderId === 'gone')!;
    expect(gone.online).toBe(false);
    expect(gone.rank).toBe(2);
    expect(gone.groupId).toBeNull();
    expect(groups.map((g) => g.riderIds)).toEqual([['a']]);
    expect(states.find((s) => s.riderId === 'a')!.online).toBe(true);
  });

  it('keeps a rider online on a recent heartbeat even without a new position', () => {
    const { states } = computeStandings(
      [state('stopped', 500, { lastSeenAt: NOW - 60_000, aliveAt: NOW - 5_000 })],
      NOW,
    );
    expect(states[0]).toMatchObject({ online: true, lastSeenAt: NOW - 60_000 });
    expect(states[0]).not.toHaveProperty('aliveAt');
  });

  it('ranks by riddenM and groups by geography in free mode', () => {
    const mPerDegLng = 111_195 * Math.cos((25 * Math.PI) / 180);
    const lngAt = (dxM: number) => 121 + dxM / mPerDegLng;
    const { states, groups } = computeStandings(
      [
        state('b', null, { riddenM: 1800, lng: lngAt(10), speedKph: 36 }),
        state('a', null, { riddenM: 2000, lng: lngAt(0), speedKph: 36 }),
        state('c', null, { riddenM: 1200, lng: lngAt(300), speedKph: 3 }),
        state('off', null, { riddenM: 1500, lng: lngAt(5), lastSeenAt: NOW - 31_000 }),
        state('nullRidden', null, { riddenM: null, lng: lngAt(305) }),
      ],
      NOW,
      'free',
    );
    expect(states.map((s) => [s.riderId, s.rank, s.gapToLeaderM, s.gapToLeaderS])).toEqual([
      ['a', 1, 0, 0],
      ['b', 2, 200, 20], // 200 m / 10 m/s
      ['off', 3, 500, 50],
      ['c', 4, 800, null], // 3 km/h 太慢，不換算秒數
      ['nullRidden', null, null, null],
    ]);
    // 離線車手不分組；a/b 一組（10 m <= 15 m），c/nullRidden 另一組（5 m <= 15 m）
    expect(groups.map((g) => [g.label, g.riderIds, g.leadRouteDistM])).toEqual([
      ['主集團', ['a', 'b'], 2000],
      ['落後集團', ['c', 'nullRidden'], 1200],
    ]);
    expect(states.find((s) => s.riderId === 'off')!.groupId).toBeNull();
    expect(states.find((s) => s.riderId === 'a')!.groupId).toBe('g1');
    expect(states.find((s) => s.riderId === 'c')!.groupId).toBe('g2');
  });

  it('sets rankingMode on buildSnapshot (defaulting to route)', () => {
    const r = buildSnapshot({
      eventId: 'e',
      startsAt: 0,
      endsAt: NOW * 2,
      riders: [rider('a', true)],
      latest: [state('a', 500)],
      now: NOW,
    });
    expect(r.rankingMode).toBe('route');
    const f = buildSnapshot({
      eventId: 'e',
      startsAt: 0,
      endsAt: NOW * 2,
      riders: [rider('a', true)],
      latest: [state('a', null, { riddenM: 800 })],
      now: NOW,
      rankingMode: 'free',
    });
    expect(f.rankingMode).toBe('free');
    expect(f.states[0]).toMatchObject({ rank: 1, riddenM: 800, gapToLeaderM: 0, groupId: 'g1' });
  });
});

describe('redactSnapshotFor (privacy)', () => {
  const snapshot = buildSnapshot({
    eventId: 'e',
    startsAt: 0,
    endsAt: NOW * 2,
    riders: [
      rider('both', true, true),
      rider('hrOnly', true, false),
      rider('powerOnly', false, true),
      rider('none', false, false),
    ],
    latest: [
      state('both', 1000, { powerEstimated: true }),
      state('hrOnly', 950, { powerEstimated: true }),
      state('powerOnly', 920, { powerEstimated: true }),
      state('none', 900, { powerEstimated: true }),
    ],
    now: NOW,
  });

  const find = (snap: ReturnType<typeof redactSnapshotFor>, id: string) => snap.states.find((x) => x.riderId === id)!;

  it('enforces all four (shareHeartRate, sharePower) combinations for spectators, host and other riders', () => {
    for (const viewer of [null, 'both']) {
      const red = redactSnapshotFor(snapshot, viewer);
      expect(find(red, 'both')).toMatchObject({ hrBpm: 150, powerW: 220, wPerKg: 3.2, powerEstimated: true, rank: 1 });
      expect(find(red, 'hrOnly')).toMatchObject({ hrBpm: 150, powerW: null, wPerKg: null, powerEstimated: false, rank: 2 });
      expect(find(red, 'powerOnly')).toMatchObject({ hrBpm: null, powerW: 220, wPerKg: 3.2, powerEstimated: true, rank: 3 });
      expect(find(red, 'none')).toMatchObject({ hrBpm: null, powerW: null, wPerKg: null, powerEstimated: false, rank: 4 });
    }
  });

  it('lets every rider see their own metrics regardless of privacy toggles', () => {
    for (const selfId of ['both', 'hrOnly', 'powerOnly', 'none']) {
      const own = find(redactSnapshotFor(snapshot, selfId), selfId);
      expect(own).toMatchObject({ hrBpm: 150, powerW: 220, wPerKg: 3.2, powerEstimated: true });
    }
  });

  it('does not mutate the input snapshot', () => {
    redactSnapshotFor(snapshot, null);
    expect(find(snapshot, 'none')).toMatchObject({ hrBpm: 150, powerW: 220, wPerKg: 3.2, powerEstimated: true });
    expect(find(snapshot, 'hrOnly')).toMatchObject({ powerW: 220, wPerKg: 3.2, powerEstimated: true });
    expect(find(snapshot, 'powerOnly')).toMatchObject({ hrBpm: 150 });
  });
});
