import { describe, expect, it } from 'vitest';
import {
  emptyLog,
  loadReplay,
  positionsAt,
  recordSnapshot,
  REPLAY_MAX_FRAMES,
  replayKey,
  replayRange,
  replaySnapshot,
  saveReplay,
} from './replay.js';
import { rider, snapshot, state } from './fixtures.js';

const snapAt = (t: number, dists: Record<string, number | null>, over: Partial<ReturnType<typeof state>> = {}) =>
  snapshot({
    serverTime: t,
    riders: Object.keys(dists).map((id) => rider(id)),
    states: Object.entries(dists).map(([id, d]) => state(id, { routeDistM: d, lat: 24 + (d ?? 0) / 111_320, lng: 121, ...over })),
  });

describe('recording', () => {
  it('downsamples, skips offline riders and other events', () => {
    const log = emptyLog('e1');
    expect(recordSnapshot(log, snapAt(0, { a: 0, b: 0 }))).toBe(true);
    expect(recordSnapshot(log, snapAt(2000, { a: 10, b: 10 }))).toBe(false);
    expect(recordSnapshot(log, snapAt(5000, { a: 50, b: 40 }, { online: false }))).toBe(false);
    expect(recordSnapshot(log, snapAt(6000, { a: 60, b: 50 }))).toBe(true);
    expect(recordSnapshot(log, { ...snapAt(20_000, { a: 1 }), eventId: 'other' })).toBe(false);
    expect(log.frames.map((f) => f.t)).toEqual([0, 6000]);
    expect(replayRange(log)).toEqual({ start: 0, end: 6000 });
  });

  it('halves resolution instead of growing without bound', () => {
    const log = emptyLog('e1');
    for (let i = 0; i <= REPLAY_MAX_FRAMES; i++) recordSnapshot(log, snapAt(i * 5000, { a: i }));
    expect(log.frames.length).toBeLessThanOrEqual(REPLAY_MAX_FRAMES / 2 + 1);
    expect(log.frames.at(-1)!.t).toBe(REPLAY_MAX_FRAMES * 5000);
  });
});

describe('playback', () => {
  const log = emptyLog('e1');
  recordSnapshot(log, snapAt(0, { a: 100, b: 0 }));
  recordSnapshot(log, snapAt(10_000, { a: 200, b: 50 }));

  it('interpolates positions and derives speed from distance', () => {
    const [a, b] = positionsAt(log, 5000);
    expect(a).toMatchObject({ riderId: 'a', routeDistM: 150, speedKph: 36 });
    expect(b!.routeDistM).toBe(25);
    expect(positionsAt(log, -1)).toEqual([]);
    expect(positionsAt(log, 99_999)[0]).toMatchObject({ routeDistM: 200, speedKph: null });
  });

  it('builds a ranked snapshot with no invented heart rate or power', () => {
    const s = replaySnapshot(snapAt(10_000, { a: 0, b: 0 }), log, 5000);
    expect(s.states.map((x) => [x.riderId, x.rank, x.gapToLeaderM])).toEqual([
      ['a', 1, 0],
      ['b', 2, 125],
    ]);
    expect(s.states.every((x) => x.hrBpm === null && x.powerW === null)).toBe(true);
    // 125 m > 100 m：兩個集團
    expect(s.groups).toHaveLength(2);
  });

  it('does not interpolate across a long hole', () => {
    const holey = emptyLog('e1');
    recordSnapshot(holey, snapAt(0, { a: 0 }));
    recordSnapshot(holey, snapAt(600_000, { a: 9000 }));
    expect(positionsAt(holey, 300_000)[0]!.routeDistM).toBe(0);
  });

  it('switches replay snapshot to free mode with geo groups and null ranks/riddenM when riders are off-route', () => {
    const mPerDegLng = 111_195 * Math.cos((24 * Math.PI) / 180);
    const lngAt = (dxM: number) => 121 + dxM / mPerDegLng;
    const freeLog = emptyLog('e1');
    const base = snapshot({
      serverTime: 0,
      riders: [rider('a'), rider('b'), rider('c')],
      states: [
        state('a', { routeDistM: null, lat: 24, lng: lngAt(0) }),
        state('b', { routeDistM: null, lat: 24, lng: lngAt(40) }),
        state('c', { routeDistM: null, lat: 24, lng: lngAt(400) }),
      ],
    });
    recordSnapshot(freeLog, base);
    recordSnapshot(freeLog, { ...base, serverTime: 10_000 });
    const replayed = replaySnapshot(base, freeLog, 5000);
    expect(replayed.rankingMode).toBe('free');
    expect(replayed.states.every((s) => s.riddenM === null && s.rank === null)).toBe(true);
    expect(replayed.groups).toHaveLength(2);
    expect(replayed.groups.map((g) => g.riderIds)).toEqual([['a', 'b'], ['c']]);
  });
});

describe('storage', () => {
  it('saves and loads; rejects foreign or broken data', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(saveReplay(log2(), store)).toBe(true);
    expect(loadReplay('e1', store).frames).toHaveLength(2);
    m.set(replayKey('e1'), '{bad');
    expect(loadReplay('e1', store).frames).toEqual([]);
    expect(saveReplay(log2(), { getItem: () => null, setItem: () => { throw new Error('quota'); } })).toBe(false);
  });
});

function log2() {
  const l = emptyLog('e1');
  recordSnapshot(l, snapAt(0, { a: 0 }));
  recordSnapshot(l, snapAt(5000, { a: 10 }));
  return l;
}
