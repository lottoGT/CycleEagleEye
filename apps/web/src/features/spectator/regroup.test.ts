import { describe, expect, it } from 'vitest';
import { regroupSnapshot, SPECTATOR_GROUP_GAP_M } from './regroup.js';
import { group, snapshot, state } from './fixtures.js';

describe('regroupSnapshot', () => {
  const snap = snapshot({
    states: [
      state('a', { routeDistM: 5000 }),
      state('b', { routeDistM: 4930 }), // 70 m：同一組（15 m 時會拆開）
      state('c', { routeDistM: 4900 }),
      state('d', { routeDistM: 4600 }), // 300 m 後：新的一組
      state('e', { routeDistM: 4000, online: false }), // 離線不分組
      state('f', { routeDistM: null }),
    ],
    groups: [group('g1', ['a']), group('g2', ['b']), group('g3', ['c']), group('g4', ['d'])],
  });

  it('uses 100 m by default', () => {
    expect(SPECTATOR_GROUP_GAP_M).toBe(100);
    const out = regroupSnapshot(snap);
    expect(out.groups.map((g) => g.riderIds)).toEqual([['a', 'b', 'c'], ['d']]);
    expect(out.groups[1]!.gapToAheadM).toBe(300);
    expect(out.states.map((s) => s.groupId)).toEqual(['g1', 'g1', 'g1', 'g2', null, null]);
  });

  it('a lone leader far ahead becomes its own group', () => {
    const out = regroupSnapshot(
      snapshot({ states: [state('a', { routeDistM: 9000 }), state('b', { routeDistM: 8000 }), state('c', { routeDistM: 7990 })] }),
    );
    expect(out.groups.map((g) => [g.label, g.riderIds])).toEqual([
      ['領先集團', ['a']],
      ['主集團', ['b', 'c']],
    ]);
  });

  it('uses geographic clustering in free mode with spectator threshold', () => {
    const mPerDegLng = 111_195 * Math.cos((24 * Math.PI) / 180);
    const lngAt = (dxM: number) => 121 + dxM / mPerDegLng;
    const freeSnap = snapshot({
      rankingMode: 'free',
      states: [
        state('a', { routeDistM: null, riddenM: 5000, lat: 24, lng: lngAt(0) }),
        state('b', { routeDistM: null, riddenM: 4950, lat: 24, lng: lngAt(80) }), // 80 m <= 100 m：同組
        state('c', { routeDistM: null, riddenM: 4500, lat: 24, lng: lngAt(400) }), // 320 m > 100 m：另組
        state('off', { routeDistM: null, riddenM: 4400, lat: 24, lng: lngAt(405), online: false }),
      ],
    });
    const out = regroupSnapshot(freeSnap);
    expect(out.groups.map((g) => [g.label, g.riderIds])).toEqual([
      ['主集團', ['a', 'b']],
      ['落後集團', ['c']],
    ]);
    expect(out.groups[1]!.gapToAheadM).toBeCloseTo(320, 0);
    expect(out.states.map((s) => [s.riderId, s.groupId])).toEqual([
      ['a', 'g1'],
      ['b', 'g1'],
      ['c', 'g2'],
      ['off', null],
    ]);
  });
});
