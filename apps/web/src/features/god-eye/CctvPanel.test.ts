import { describe, expect, it } from 'vitest';
import type { CctvCamera } from '@cgel/shared';
import { nearestCameraAhead, withCacheBust } from './CctvPanel.js';

const cam = (id: string, routeDistM: number): CctvCamera => ({
  id,
  name: id,
  road: null,
  lat: 24,
  lng: 121,
  routeDistM,
  offRouteM: 10,
  snapshotUrl: `/api/cctv/${id}/snapshot`,
  streamUrl: null,
  provider: 'thb',
});

describe('nearestCameraAhead', () => {
  const cams = [cam('a', 1000), cam('b', 5000), cam('c', 3000)];
  it('取前方最近的一支', () => {
    expect(nearestCameraAhead(cams, 1500)?.id).toBe('c');
    expect(nearestCameraAhead(cams, 950)?.id).toBe('a');
    expect(nearestCameraAhead(cams, 6000)).toBeNull();
    expect(nearestCameraAhead([], 0)).toBeNull();
  });
});

describe('withCacheBust', () => {
  it('保留原有查詢參數', () => {
    expect(withCacheBust('/x', 1)).toBe('/x?_=1');
    expect(withCacheBust('/x?a=b', 1)).toBe('/x?a=b&_=1');
  });
});
