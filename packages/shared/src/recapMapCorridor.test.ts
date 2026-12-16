import { describe, expect, it } from 'vitest';
import { RECAP_MAP_CORRIDOR_M, recapMapBuildingCorridorM, recapMapGroundCorridorM } from './recapMap3d.js';

describe('依路線長度加寬的地圖走廊', () => {
  it('短程從基準值起跳，長途到上限為止', () => {
    expect(recapMapGroundCorridorM(0)).toBe(RECAP_MAP_CORRIDOR_M);
    expect(recapMapBuildingCorridorM(0)).toBe(RECAP_MAP_CORRIDOR_M);
    expect(recapMapGroundCorridorM(36_600)).toBe(583);
    expect(recapMapGroundCorridorM(357_000)).toBe(2185);
    expect(recapMapGroundCorridorM(589_000)).toBe(3000);
    expect(recapMapBuildingCorridorM(89_000)).toBe(578);
    expect(recapMapBuildingCorridorM(589_000)).toBe(1200);
  });
  it('建物走廊不寬於地面走廊', () => {
    for (const d of [0, 10_000, 100_000, 300_000, 1_000_000]) {
      expect(recapMapBuildingCorridorM(d)).toBeLessThanOrEqual(recapMapGroundCorridorM(d));
    }
  });
});
