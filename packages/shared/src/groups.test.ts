import { describe, expect, it } from 'vitest';
import { GROUP_SPLIT_GAP_M } from './api.js';
import { computeGeoGroups, computeGroups, type GeoGroupInput } from './groups.js';

const at = (pairs: [string, number][]) => pairs.map(([riderId, routeDistM]) => ({ riderId, routeDistM }));

/** 從原點 (24, 121) 往東偏移 dxM 公尺（在此緯度 1 度經度約 101,600 m） */
const M_PER_DEG_LAT = 111_195;
const M_PER_DEG_LNG = 111_195 * Math.cos((24 * Math.PI) / 180);
const geo = (riderId: string, dxM: number, dyM: number, riddenM: number | null): GeoGroupInput => ({
  riderId,
  lat: 24 + dyM / M_PER_DEG_LAT,
  lng: 121 + dxM / M_PER_DEG_LNG,
  riddenM,
});

describe('computeGroups', () => {
  it('returns no groups for no riders', () => {
    expect(computeGroups([])).toEqual([]);
  });

  it('keeps everyone together as one main group when gaps are small', () => {
    const groups = computeGroups(at([['a', 1000], ['b', 990], ['c', 976]]));
    expect(groups).toEqual([
      { id: 'g1', label: '主集團', riderIds: ['a', 'b', 'c'], leadRouteDistM: 1000, gapToAheadM: 0 },
    ]);
  });

  it('splits on gaps larger than the threshold and labels breakaway, main and dropped groups', () => {
    const groups = computeGroups(
      at([['solo', 3000], ['p1', 2500], ['p2', 2490], ['p3', 2480], ['d1', 1800], ['d2', 1790], ['d3', 900]]),
    );
    expect(groups.map((g) => [g.label, g.riderIds, g.gapToAheadM])).toEqual([
      ['領先集團', ['solo'], 0],
      ['主集團', ['p1', 'p2', 'p3'], 500],
      ['落後集團 1', ['d1', 'd2'], 680],
      ['落後集團 2', ['d3'], 890],
    ]);
  });

  it('sorts input by distance and names chasers between the leaders and the main group', () => {
    const groups = computeGroups(
      at([['m1', 1000], ['lead', 3000], ['m2', 990], ['chase', 2000], ['m3', 980]]),
    );
    expect(groups.map((g) => g.label)).toEqual(['領先集團', '追趕集團', '主集團']);
    expect(groups[2]!.riderIds).toEqual(['m1', 'm2', 'm3']);
  });

  it('does not invent a "leading" label when the biggest group is in front', () => {
    const groups = computeGroups(at([['a', 2000], ['b', 1990], ['c', 1000]]));
    expect(groups.map((g) => g.label)).toEqual(['主集團', '落後集團']);
  });

  it('splits exactly above the threshold, not at it', () => {
    expect(computeGroups(at([['a', 1000 + GROUP_SPLIT_GAP_M], ['b', 1000]]))).toHaveLength(1);
    expect(computeGroups(at([['a', 1000.5 + GROUP_SPLIT_GAP_M], ['b', 1000]]))).toHaveLength(2);
  });
});

describe('computeGeoGroups', () => {
  it('returns empty list for no riders', () => {
    expect(computeGeoGroups([], 100)).toEqual([]);
  });

  it('labels a single rider as main group with zero gap', () => {
    expect(computeGeoGroups([geo('solo', 0, 0, 1234)], 100)).toEqual([
      { id: 'g1', label: '主集團', riderIds: ['solo'], leadRouteDistM: 1234, gapToAheadM: 0 },
    ]);
  });

  it('splits two clusters 300 m apart and computes closest-pair gapToAheadM', () => {
    const groups = computeGeoGroups(
      [
        geo('lead1', 310, 0, 5200),
        geo('lead2', 300, 0, 5150),
        geo('main1', 0, 0, 4800),
        geo('main2', -10, 0, 4780),
        geo('main3', -20, 0, 4750),
      ],
      100,
    );
    expect(groups.map((g) => [g.id, g.label, g.riderIds, g.leadRouteDistM])).toEqual([
      ['g1', '領先集團', ['lead1', 'lead2'], 5200],
      ['g2', '主集團', ['main1', 'main2', 'main3'], 4800],
    ]);
    expect(groups[0]!.gapToAheadM).toBe(0);
    // 最近兩人是 lead2 (300, 0) 與 main1 (0, 0)，相距 300 m
    expect(groups[1]!.gapToAheadM).toBeCloseTo(300, 0);
  });

  it('chains riders into one group via single-linkage when each neighbor is within threshold', () => {
    // 一條線 0 -> 80 -> 160 -> 240，首尾相距 240 m > 100 m，但相鄰都 80 m <= 100 m
    const groups = computeGeoGroups(
      [geo('d', 0, 0, 1000), geo('b', 160, 0, 1200), geo('a', 240, 0, 1300), geo('c', 80, 0, 1100)],
      100,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toEqual({
      id: 'g1',
      label: '主集團',
      riderIds: ['a', 'b', 'c', 'd'],
      leadRouteDistM: 1300,
      gapToAheadM: 0,
    });
  });

  it('applies the same lead, chase, main, behind labeling as computeGroups', () => {
    const groups = computeGeoGroups(
      [
        geo('lead', 2000, 0, 9000),
        geo('chase1', 1500, 0, 8000),
        geo('chase2', 1000, 0, 7000),
        geo('m1', 500, 0, 6000),
        geo('m2', 510, 0, 5990),
        geo('m3', 505, 5, 5980),
        geo('b1', 0, 0, 5000),
        geo('b2', -400, 0, 4000),
      ],
      100,
    );
    expect(groups.map((g) => g.label)).toEqual([
      '領先集團',
      '追趕集團 1',
      '追趕集團 2',
      '主集團',
      '落後集團 1',
      '落後集團 2',
    ]);
  });

  it('still clusters by geography when riddenM is null (e.g. replay)', () => {
    const groups = computeGeoGroups([geo('a', 0, 0, null), geo('b', 10, 0, null), geo('c', 300, 0, null)], 100);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.riderIds)).toEqual([['a', 'b'], ['c']]);
    expect(groups[0]!.leadRouteDistM).toBe(0);
    expect(groups[1]!.gapToAheadM).toBeCloseTo(290, 0);
  });
});
