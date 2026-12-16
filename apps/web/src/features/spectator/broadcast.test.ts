import { describe, expect, it } from 'vitest';
import type { RoutePoint } from '@cgel/shared';
import { LiveServerMessage } from '../../../../../packages/shared/src/liveSnapshot.js';
import { offRouteText } from './liveState.js';
import { buildBoard } from './board.js';
import {
  buildGroupGapBar,
  computeProfileDistanceReadout,
  nextProfileZoom,
  profileWindow,
  computeProfileRiderDots,
  computeTitleDistance,
  formatBroadcastGap,
  selectCompactRankingRows,
} from './broadcast.js';
import { group, rider, snapshot, state } from './fixtures.js';

const samplePoints: RoutePoint[] = [
  { lat: 25.0, lng: 121.5, eleM: 20, distM: 0, gradePct: 0 },
  { lat: 25.2, lng: 121.6, eleM: 420, distM: 45_000, gradePct: 4 },
];

describe('computeTitleDistance', () => {
  it('computes remaining distance from leader in route mode', () => {
    const snap = snapshot({
      rankingMode: 'route',
      riders: [rider('a'), rider('b')],
      states: [
        state('a', { rank: 1, routeDistM: 21_600 }),
        state('b', { rank: 2, routeDistM: 18_000 }),
      ],
    });
    expect(computeTitleDistance({ distanceM: 45_000, points: samplePoints }, snap)).toEqual({
      kind: 'remaining',
      prefix: '距終點',
      kmText: '23.4 km',
      fullText: '距終點 23.4 km',
    });
  });

  it('falls back to full route length before anyone is on route', () => {
    expect(computeTitleDistance({ distanceM: 45_000, points: samplePoints }, null)?.fullText).toBe('距終點 45.0 km');
  });

  it('shows ridden distance in free mode and returns null when nobody has ridden yet', () => {
    const emptyFree = snapshot({
      rankingMode: 'free',
      riders: [rider('a')],
      states: [],
    });
    expect(computeTitleDistance(null, emptyFree)).toBeNull();

    const activeFree = snapshot({
      rankingMode: 'free',
      riders: [rider('a'), rider('b')],
      states: [
        state('a', { rank: 1, routeDistM: null, riddenM: 12_340 }),
        state('b', { rank: 2, routeDistM: null, riddenM: 11_000 }),
      ],
    });
    expect(computeTitleDistance({ distanceM: 45_000, points: samplePoints }, activeFree)).toEqual({
      kind: 'ridden',
      prefix: '已騎',
      kmText: '12.3 km',
      fullText: '已騎 12.3 km',
    });
  });
});

describe('formatBroadcastGap & selectCompactRankingRows', () => {
  it('always uses meters/kilometers and never converts to seconds', () => {
    expect(formatBroadcastGap(state('a', { rank: 1, gapToLeaderM: 0, gapToLeaderS: 0 }))).toBe('領先');
    expect(formatBroadcastGap(state('b', { rank: 2, gapToLeaderM: 50, gapToLeaderS: 6 }))).toBe('+50 m');
    expect(formatBroadcastGap(state('c', { rank: 3, gapToLeaderM: 1240, gapToLeaderS: 140 }))).toBe('+1.2 km');
    expect(formatBroadcastGap(state('d', { rank: null }))).toBeNull();
    expect(formatBroadcastGap(null)).toBeNull();
  });

  it('selects top 5 in landscape or top 3 in portrait plus followed rider outside top N', () => {
    const ids = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'];
    const snap = snapshot({
      riders: ids.map((id, i) => rider(id, { name: `車手${i + 1}` })),
      states: ids.map((id, i) =>
        state(id, { rank: i + 1, routeDistM: 10_000 - i * 100, gapToLeaderM: i * 100, gapToLeaderS: i * 12 }),
      ),
      groups: [group('g1', ids.slice(0, 3)), group('g2', ids.slice(3))],
    });
    const board = buildBoard(snap);

    const landscape = selectCompactRankingRows(board, { limit: 5, selectedRiderId: 'r7' });
    expect(landscape.items.map((x) => x.row.rider.id)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r7']);
    expect(landscape.items[0]!.gapText).toBe('領先');
    expect(landscape.items[1]!.gapText).toBe('同團');
    expect(landscape.items[5]!.pinnedAfterGap).toBe(true);
    expect(landscape.hiddenCount).toBe(1);

    const portrait = selectCompactRankingRows(board, { limit: 3, selectedRiderId: 'r2' });
    expect(portrait.items.map((x) => x.row.rider.id)).toEqual(['r1', 'r2', 'r3']);
    expect(portrait.hiddenCount).toBe(4);
  });
});

describe('computeProfileRiderDots & computeProfileDistanceReadout', () => {
  const climbPoints: RoutePoint[] = [
    { lat: 25.0, lng: 121.5, eleM: 100, distM: 0, gradePct: 0 },
    { lat: 25.1, lng: 121.55, eleM: 300, distM: 10_000, gradePct: 2 },
    { lat: 25.2, lng: 121.6, eleM: 500, distM: 20_000, gradePct: 2 },
  ];

  it('positions on-route riders accurately along distance and elevation, placing focused rider on top', () => {
    const snap = snapshot({
      riders: [
        rider('a', { name: '小騾', color: '#ff5500' }),
        rider('b', { name: '阿明', color: '#00cc88' }),
        rider('off', { name: '迷路', color: '#888888' }),
      ],
      states: [
        state('a', { rank: 1, routeDistM: 15_000, online: true }),
        state('b', { rank: 2, routeDistM: 5_000, online: true }),
        state('off', { rank: null, routeDistM: null, online: true }),
      ],
    });

    const dots = computeProfileRiderDots(climbPoints, snap, 'b');
    expect(dots).toHaveLength(2);
    // 'b' is focused so it is placed last (topmost layer)
    expect(dots.map((d) => [d.id, d.focused])).toEqual([
      ['a', false],
      ['b', true],
    ]);
    expect(dots[0]!.xPct).toBeCloseTo(75, 1);
    expect(dots[1]!.xPct).toBeCloseTo(25, 1);
    // 'a' is at higher elevation (400m) than 'b' (200m), so yPct of 'a' is smaller (higher on SVG)
    expect(dots[0]!.yPct).toBeLessThan(dots[1]!.yPct);
  });

  it('prefers focused rider distance for profile readout and falls back to leader', () => {
    const route = { distanceM: 45_000, points: samplePoints };
    const snap = snapshot({
      riders: [rider('a', { name: '小騾' }), rider('b', { name: '阿明' })],
      states: [
        state('a', { rank: 1, routeDistM: 30_000 }),
        state('b', { rank: 2, routeDistM: 12_340 }),
      ],
    });

    const focusedReadout = computeProfileDistanceReadout(route, snap, 'b');
    expect(focusedReadout).toMatchObject({
      subjectName: '阿明',
      isFocused: true,
      currentKmText: '12.3',
      currentM: 12_340,
      totalKmText: '45.0',
    });

    const leaderReadout = computeProfileDistanceReadout(route, snap, null);
    expect(leaderReadout).toMatchObject({
      subjectName: '小騾',
      isFocused: false,
      currentKmText: '30.0',
      currentM: 30_000,
      totalKmText: '45.0',
    });
  });
});

describe('buildGroupGapBar', () => {
  it('returns empty when there are no groups', () => {
    expect(buildGroupGapBar(null)).toEqual({ kind: 'empty' });
    expect(buildGroupGapBar(snapshot({ riders: [rider('a')], states: [], groups: [] }))).toEqual({
      kind: 'empty',
    });
  });

  it('shows 全員同一集團 when there is exactly one group', () => {
    const snap = snapshot({
      rankingMode: 'free',
      riders: [rider('a', { name: '小騾' }), rider('b', { name: '阿明' }), rider('c', { name: '阿華' })],
      states: [
        state('a', { rank: 1, riddenM: 5000 }),
        state('b', { rank: 2, riddenM: 4990 }),
        state('c', { rank: 3, riddenM: 4985 }),
      ],
      groups: [group('g1', ['b', 'a', 'c'], { label: '主集團' })],
    });
    const res = buildGroupGapBar(snap, 2);
    expect(res.kind).toBe('single');
    if (res.kind === 'single') {
      expect(res.message).toBe('全員同一集團');
      expect(res.entry.count).toBe(3);
      expect(res.entry.names).toEqual(['小騾', '阿明']);
      expect(res.entry.overflowCount).toBe(1);
    }
  });

  it('builds multi-group entries with distance gaps (never time)', () => {
    const snap = snapshot({
      rankingMode: 'free',
      riders: [
        rider('a', { name: '小騾', color: '#f59e0b' }),
        rider('b', { name: '阿明' }),
        rider('c', { name: '阿華' }),
      ],
      states: [
        state('a', { rank: 1, riddenM: 8000 }),
        state('b', { rank: 2, riddenM: 7650 }),
        state('c', { rank: 3, riddenM: 6200 }),
      ],
      groups: [
        group('g1', ['a'], { label: '領先集團', gapToAheadM: 0 }),
        group('g2', ['b', 'c'], { label: '追趕集團', gapToAheadM: 350 }),
      ],
    });
    const res = buildGroupGapBar(snap, 2);
    expect(res.kind).toBe('multi');
    if (res.kind === 'multi') {
      expect(res.entries.map((e) => [e.label, e.count, e.gapToAheadText, e.names])).toEqual([
        ['領先集團', 1, null, ['小騾']],
        ['追趕集團', 2, '350 m', ['阿明', '阿華']],
      ]);
    }
  });
});

it('cycles profile scales and keeps each window on the route', () => {
  expect([nextProfileZoom('全程'), nextProfileZoom('50 km'), nextProfileZoom('10 km')])
    .toEqual(['50 km', '10 km', '全程']);
  expect(profileWindow('50 km', 0, 400_000, 70_000)).toEqual({ start: 45_000, end: 95_000 });
  expect(profileWindow('10 km', 0, 400_000, 12_340)).toEqual({ start: 7_340, end: 17_340 });
  expect(profileWindow('10 km', 0, 400_000, 399_000)).toEqual({ start: 390_000, end: 400_000 });
  expect(profileWindow('10 km', 50, 400_000, null)).toEqual({ start: 50, end: 10_050 });
  expect(profileWindow('50 km', 0, 3000, 900)).toEqual({ start: 0, end: 3000 });
});

it('keeps the last visible progress on the profile and board over WebSocket', () => {
  const off = { ...state('a', { rank: 1, riddenM: 32600 }), lastRouteDistM: 30840 };
  const msg = LiveServerMessage.parse({
    type: 'snapshot',
    snapshot: snapshot({
      riders: [rider('a')],
      states: [off],
    }),
  });
  if (msg.type !== 'snapshot') throw Error('expected snapshot');
  const route = { distanceM: 45000, points: samplePoints };
  expect(offRouteText(msg.snapshot.states[0]!)).toBe('已離開路線（最後 30.8 km）');
  expect(computeProfileDistanceReadout(route, msg.snapshot, 'a')).toMatchObject({
    currentKmText: '30.8', offRoute: true, isFocused: true,
  });
  expect(computeProfileRiderDots(samplePoints, msg.snapshot, 'a')[0]?.distM).toBe(30840);
  expect(computeTitleDistance(route, msg.snapshot)?.kmText).toBe('14.2 km');
});

it('shows 同團 in both ranking layouts without 末車 despite a 546 m recorded gap', () => {
  const snap = snapshot({
    rankingMode: 'free', riders: [rider('a'), rider('b')],
    states: [
      state('a', { rank: 1, riddenM: 12000 }),
      state('b', { rank: 2, riddenM: 11454, gapToLeaderM: 546, gapToLeaderS: 65 }),
    ],
    groups: [group('g1', ['a', 'b'])],
  });
  const board = buildBoard(snap);
  expect(board.sections[0]!.rows[1]).toMatchObject({ gap: '同團', tags: [] });
  expect(selectCompactRankingRows(board, { limit: 3, selectedRiderId: null }).items[1]?.gapText).toBe('同團');
  expect(buildGroupGapBar(snap)).toMatchObject({ kind: 'single', entry: { count: 2 } });
});
