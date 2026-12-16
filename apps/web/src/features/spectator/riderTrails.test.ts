import { describe, expect, it } from 'vitest';
import { RIDER_COLORS, type RiderTrail } from '@cgel/shared';
import { toViewerRiderTrails, trailEmphasisForRider } from './riderTrails.js';

describe('spectator riderTrails presentation', () => {
  const sampleTrails: RiderTrail[] = [
    {
      riderId: 'r1',
      segments: [[{ lat: 25.0, lng: 121.5 }, { lat: 25.001, lng: 121.5 }]],
    },
    {
      riderId: 'r2',
      segments: [[{ lat: 25.0, lng: 121.51 }, { lat: 25.001, lng: 121.51 }]],
    },
    {
      riderId: 'r3',
      segments: [[{ lat: 25.0, lng: 121.52 }, { lat: 25.001, lng: 121.52 }]],
    },
  ];
  const riders = [
    { id: 'r1', color: RIDER_COLORS[0]! },
    { id: 'r2', color: RIDER_COLORS[1]! },
    { id: 'r3', color: RIDER_COLORS[2]! },
  ];

  it('uses normal emphasis for all riders when nobody is selected or favorited', () => {
    const out = toViewerRiderTrails({
      trails: sampleTrails,
      riders,
      emphasizedIds: new Set(),
      enabled: true,
    });
    expect(out).toHaveLength(3);
    expect(out.every((t) => t.emphasis === 'normal')).toBe(true);
    expect(out.map((t) => t.color)).toEqual([RIDER_COLORS[0], RIDER_COLORS[1], RIDER_COLORS[2]]);
  });

  it('emphasizes focused/favorited riders, dims others, and orders focused last', () => {
    expect(trailEmphasisForRider('r2', new Set(['r2']))).toBe('focused');
    expect(trailEmphasisForRider('r1', new Set(['r2']))).toBe('dimmed');

    const out = toViewerRiderTrails({
      trails: sampleTrails,
      riders,
      emphasizedIds: new Set(['r1']),
      enabled: true,
    });
    expect(out.map((t) => [t.riderId, t.emphasis])).toEqual([
      ['r2', 'dimmed'],
      ['r3', 'dimmed'],
      ['r1', 'focused'],
    ]);
  });

  it('returns empty array when trails layer toggle is off', () => {
    const out = toViewerRiderTrails({
      trails: sampleTrails,
      riders,
      emphasizedIds: new Set(['r1']),
      enabled: false,
    });
    expect(out).toEqual([]);
  });
});
