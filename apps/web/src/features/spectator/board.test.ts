import { describe, expect, it } from 'vitest';
import {
  buildBoard,
  formatCompactMetrics,
  formatDistance,
  formatElapsed,
  formatGapSeconds,
  formatGapToLeader,
  formatRiderLabel,
  UNGROUPED_TITLE,
} from './board.js';
import { group, rider, snapshot, state } from './fixtures.js';

describe('formatting', () => {
  it('formats distances', () => {
    expect(formatDistance(84.6)).toBe('85 m');
    expect(formatDistance(1234)).toBe('1.2 km');
    expect(formatDistance(12_600)).toBe('13 km');
    expect(formatDistance(-5)).toBe('0 m');
  });

  it('formats second gaps', () => {
    expect(formatGapSeconds(42)).toBe('42 s');
    expect(formatGapSeconds(65)).toBe('1:05');
    expect(formatGapSeconds(3723)).toBe('1:02:03');
  });

  it('gap to leader: leader, time, distance, nothing', () => {
    expect(formatGapToLeader(state('a', { rank: 1, gapToLeaderM: 0, gapToLeaderS: 0 }))).toBe('領先');
    expect(formatGapToLeader(state('a', { rank: 2, gapToLeaderM: 300, gapToLeaderS: 42 }))).toBe('+42 s');
    // 停車時沒有時間差，改用距離
    expect(formatGapToLeader(state('a', { rank: 2, gapToLeaderM: 300, gapToLeaderS: null }))).toBe('+300 m');
    expect(formatGapToLeader(state('a', { rank: null }))).toBeNull();
    expect(formatGapToLeader(null)).toBeNull();
  });

  it('formats elapsed time', () => {
    expect(formatElapsed(65_000)).toBe('1:05');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
    expect(formatElapsed(-1)).toBe('0:00');
  });
});

describe('buildBoard', () => {
  it('is empty without a snapshot', () => {
    expect(buildBoard(null)).toEqual({ rankingMode: 'route', grouped: false, sections: [], total: 0, online: 0, ended: false, favorites: [] });
  });

  it('single group: one plain ranking, unranked and unreported riders last', () => {
    const snap = snapshot({
      riders: [rider('c'), rider('a'), rider('b'), rider('d')],
      states: [
        state('a', { rank: 1, routeDistM: 500, gapToLeaderM: 0, gapToLeaderS: 0, speedKph: 30 }),
        state('b', { rank: 2, routeDistM: 490, gapToLeaderM: 10, gapToLeaderS: 1 }),
        state('d', { rank: null, online: false }),
      ],
      groups: [group('g1', ['a', 'b'])],
    });
    const board = buildBoard(snap);
    expect(board.grouped).toBe(false);
    expect(board.sections).toHaveLength(1);
    expect(board.sections[0]!.title).toBeNull();
    expect(board.sections[0]!.rows.map((r) => r.rider.id)).toEqual(['a', 'b', 'd', 'c']);
    expect(board.total).toBe(4);
    expect(board.online).toBe(2);
    expect(board.sections[0]!.rows[0]!.gap).toBe('領先');
    expect(board.sections[0]!.rows[0]!.speedKph).toBe(30);
    expect(board.sections[0]!.rows[3]!.state).toBeNull();
  });

  it('two or more groups: sections with label, size and gap to the group ahead', () => {
    const snap = snapshot({
      riders: ['a', 'b', 'c', 'd', 'e'].map((id) => rider(id)),
      states: [
        state('a', { rank: 1, routeDistM: 1000 }),
        state('b', { rank: 2, routeDistM: 995 }),
        state('c', { rank: 3, routeDistM: 600 }),
        state('d', { rank: 4, routeDistM: 590 }),
        state('e', { rank: 5, routeDistM: 100, online: false }),
      ],
      groups: [
        group('g1', ['a', 'b'], { label: '領先集團' }),
        group('g2', ['d', 'c'], { label: '主集團', gapToAheadM: 395 }),
      ],
    });
    const board = buildBoard(snap);
    expect(board.grouped).toBe(true);
    expect(board.sections.map((s) => s.title)).toEqual(['領先集團', '主集團', UNGROUPED_TITLE]);
    expect(board.sections.map((s) => s.gapToAhead)).toEqual([null, '+395 m', null]);
    // 段內依名次
    expect(board.sections[1]!.rows.map((r) => r.rider.id)).toEqual(['c', 'd']);
    expect(board.sections[2]!.rows.map((r) => r.rider.id)).toEqual(['e']);
    expect(board.sections[1]!.group?.id).toBe('g2');
  });

  it('never invents metrics: hidden or missing values stay null, estimated power is flagged', () => {
    const snap = snapshot({
      riders: [rider('a'), rider('b', { shareMetrics: false })],
      states: [
        state('a', { rank: 1, hrBpm: 150, powerW: 240, powerEstimated: true, wPerKg: 3.5, cadenceRpm: 88 }),
        state('b', { rank: 2 }),
      ],
    });
    const [a, b] = buildBoard(snap).sections[0]!.rows;
    expect(a).toMatchObject({ hrBpm: 150, powerW: 240, powerEstimated: true, wPerKg: 3.5, cadenceRpm: 88 });
    expect(b).toMatchObject({ hrBpm: null, powerW: null, powerEstimated: false, wPerKg: null, speedKph: null, cadenceRpm: null });
  });

  it('hides stale speed and metrics for offline riders and after the ride ended, keeping rank and gap', () => {
    const snap = snapshot({
      riders: [rider('a'), rider('b')],
      states: [
        state('a', { rank: 1, speedKph: 30, hrBpm: 150, cadenceRpm: 90, gapToLeaderM: 0, gapToLeaderS: 0 }),
        state('b', { rank: 2, speedKph: 28, hrBpm: 140, powerW: 200, powerEstimated: true, cadenceRpm: 84, online: false, gapToLeaderM: 50 }),
      ],
    });
    const [a, b] = buildBoard(snap).sections[0]!.rows;
    expect(a).toMatchObject({ speedKph: 30, hrBpm: 150, cadenceRpm: 90 });
    expect(b).toMatchObject({ speedKph: null, hrBpm: null, powerW: null, powerEstimated: false, cadenceRpm: null, gap: '+50 m', rank: 2 });
    const ended = buildBoard(snap, { ended: true }).sections[0]!.rows[0]!;
    expect(ended).toMatchObject({ speedKph: null, hrBpm: null, cadenceRpm: null, gap: '領先', rank: 1 });
    expect(buildBoard({ ...snap, status: 'ended' }).sections[0]!.rows[0]!.speedKph).toBeNull();
  });

  it('tags a lone leader and the last rider for the support team', () => {
    const snap = snapshot({
      riders: ['a', 'b', 'c', 'd'].map((id) => rider(id)),
      states: [
        state('a', { rank: 1, routeDistM: 9000 }),
        state('b', { rank: 2, routeDistM: 8000 }),
        state('c', { rank: 3, routeDistM: 7990 }),
        state('d', { rank: 4, routeDistM: 100, online: false }),
      ],
      groups: [group('g1', ['a']), group('g2', ['b', 'c'])],
    });
    const rows = buildBoard(snap).sections.flatMap((s) => s.rows);
    expect(Object.fromEntries(rows.map((r) => [r.rider.id, r.tags]))).toEqual({ a: ['solo'], b: [], c: ['last'], d: [] });
    // 領先集團有兩人時不標單飛；結束後不標
    const together = { ...snap, groups: [group('g1', ['a', 'b']), group('g2', ['c'])] };
    expect(buildBoard(together).sections[0]!.rows[0]!.tags).toEqual([]);
    expect(buildBoard(snap, { ended: true }).sections.flatMap((s) => s.rows).every((r) => r.tags.length === 0)).toBe(true);
  });

  it('lists favorites in rank order', () => {
    const snap = snapshot({
      riders: [rider('a'), rider('b'), rider('c')],
      states: [state('a', { rank: 1 }), state('b', { rank: 2 }), state('c', { rank: 3 })],
    });
    const board = buildBoard(snap, { favorites: new Set(['c', 'a', 'ghost']) });
    expect(board.favorites.map((r) => r.rider.id)).toEqual(['a', 'c']);
    expect(board.sections[0]!.rows.map((r) => r.favorite)).toEqual([true, false, true]);
  });

  it('ignores group members that are not in the rider list', () => {
    const snap = snapshot({
      riders: [rider('a'), rider('b')],
      states: [state('a', { rank: 1 }), state('b', { rank: 2 })],
      groups: [group('g1', ['a', 'ghost']), group('g2', ['b'])],
    });
    expect(buildBoard(snap).sections[0]!.rows.map((r) => r.rider.id)).toEqual(['a']);
  });

  it('propagates rankingMode and riddenM in free mode', () => {
    const snap = snapshot({
      rankingMode: 'free',
      riders: [rider('a'), rider('b')],
      states: [
        state('a', { rank: 1, routeDistM: null, riddenM: 12_300, gapToLeaderM: 0, gapToLeaderS: 0 }),
        state('b', { rank: 2, routeDistM: null, riddenM: 11_900, gapToLeaderM: 400, gapToLeaderS: 45, online: false }),
      ],
      groups: [group('g1', ['a'], { label: '主集團', leadRouteDistM: 12_300 })],
    });
    const board = buildBoard(snap);
    expect(board.rankingMode).toBe('free');
    expect(board.sections[0]!.rows.map((r) => [r.rider.id, r.riddenM])).toEqual([
      ['a', 12_300],
      ['b', 11_900],
    ]);
  });

  it('marks finished and trackingPaused riders, hides their stale live metrics, and excludes them from online/last count', () => {
    const snap = snapshot({
      riders: [
        rider('a'),
        rider('b', { finishedAt: 1000 }),
        rider('c'),
      ],
      states: [
        state('a', { rank: 1, routeDistM: 3000, speedKph: 30, hrBpm: 150, online: true }),
        state('b', { rank: 2, routeDistM: 2500, speedKph: 28, hrBpm: 145, online: true }),
        state('c', { rank: 3, routeDistM: 1000, speedKph: 20, hrBpm: 120, online: true, trackingPaused: true }),
      ],
    });
    const board = buildBoard(snap);
    expect(board.online).toBe(1);
    const [a, b, c] = board.sections[0]!.rows;
    expect(a).toMatchObject({ finished: false, trackingPaused: false, speedKph: 30 });
    expect(b).toMatchObject({ finished: true, trackingPaused: false, speedKph: null, hrBpm: null, rank: 2 });
    expect(c).toMatchObject({ finished: false, trackingPaused: true, speedKph: null, hrBpm: null, rank: 3 });
  });
});

describe('formatRiderLabel', () => {
  const who = rider('a', { name: '小明' });
  const live = state('a', { speedKph: 32, powerW: 210, hrBpm: 155, cadenceRpm: 90 });

  it('只在姓名下顯示時速與功率，估算值標「估」', () => {
    expect(formatRiderLabel(who, live, false).text).toBe('小明\n32 km/h · 210 W');
    expect(formatRiderLabel(who, { ...live, speedKph: 32.4, powerEstimated: true }, false).text)
      .toBe('小明\n32.4 km/h · 210 W 估');
  });

  it('功率缺失或不公開時不留分隔符與估算標記', () => {
    const estimated = { ...live, powerEstimated: true };
    expect(formatRiderLabel(who, { ...estimated, powerW: null }, false).text).toBe('小明\n32 km/h');
    expect(formatRiderLabel(rider('a', { shareMetrics: false }), estimated, false).text).toBe('A\n32 km/h');
    expect(formatRiderLabel(rider('a', { sharePower: false }), live, false).text).toBe('A\n32 km/h');
    expect(formatRiderLabel(rider('a', { shareHeartRate: false }), live, false).text).toBe('A\n32 km/h · 210 W');
  });

  it('保留回報的零值，缺值不補零', () => {
    expect(formatRiderLabel(who, state('a', { speedKph: 0, powerW: 0 }), false).text).toBe('小明\n0 km/h · 0 W');
    expect(formatRiderLabel(who, { ...live, speedKph: null }, false).text).toBe('小明\n210 W');
    expect(formatRiderLabel(who, state('a'), false).text).toBe('小明');
    expect(formatRiderLabel(who, state('a', { speedKph: NaN, powerW: Infinity }), false).text).toBe('小明');
  });

  it('離線、暫停、完騎或活動結束後只保留姓名', () => {
    expect(formatRiderLabel(who, { ...live, online: false }, false).text).toBe('小明');
    expect(formatRiderLabel(who, { ...live, trackingPaused: true }, false).text).toBe('小明');
    expect(formatRiderLabel({ ...who, finishedAt: 10 }, live, false).text).toBe('小明');
    expect(formatRiderLabel(who, live, true).text).toBe('小明');
  });
});

describe('formatCompactMetrics', () => {
  it('formats speed, estimated power, heart rate, and cadence in fixed order', () => {
    const items = formatCompactMetrics({
      speedKph: 32.44,
      powerW: 240.4,
      powerEstimated: true,
      hrBpm: 156.2,
      cadenceRpm: 87.6,
    });
    expect(items.map((i) => i.text)).toEqual(['32.4 km/h', '240 W 估', '156 bpm', '88 rpm']);
    expect(items.find((i) => i.key === 'power')?.estimated).toBe(true);
  });

  it('does not flag measured power as estimated', () => {
    const items = formatCompactMetrics({
      speedKph: 28.5,
      powerW: 280,
      powerEstimated: false,
      hrBpm: null,
      cadenceRpm: 92,
    });
    expect(items.map((i) => i.text)).toEqual(['28.5 km/h', '280 W', '92 rpm']);
    expect(items.find((i) => i.key === 'power')?.estimated).toBe(false);
  });

  it('omits null metrics instead of inventing zeros, while keeping explicit zero values', () => {
    expect(
      formatCompactMetrics({
        speedKph: null,
        powerW: null,
        powerEstimated: true,
        hrBpm: null,
        cadenceRpm: null,
      }),
    ).toEqual([]);

    expect(
      formatCompactMetrics({
        speedKph: 0,
        powerW: null,
        powerEstimated: false,
        hrBpm: null,
        cadenceRpm: 0,
      }).map((i) => i.text),
    ).toEqual(['0.0 km/h', '0 rpm']);
  });
});
