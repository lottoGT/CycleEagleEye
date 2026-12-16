import { RECAP_PLACE_TITLE_MIN_GAP_MS, RECAP_PLACE_TITLE_MS } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { PLACE_TITLE_PEAK_MAX_SIDE_M, scheduleUniformPlaceTitles } from './placeTitles.js';

describe('shared/placeTitles (scheduleUniformPlaceTitles)', () => {
  it('filters out distant peaks (> 3 km sideM) so they cannot crowd out real townships along the route', () => {
    // 模擬 12/13 海線 32 km 情境：沿線行政區梧棲／清水／沙鹿、沿線 2 km 內的橫山，與 11–15 km 外的遠山
    const totalM = 32_000;
    const rideStartMs = 5_500;
    const ascendStartMs = 45_500;
    const videoMsAtRouteDist = (d: number) => rideStartMs + (d / totalM) * (ascendStartMs - rideStartMs);

    const titles = scheduleUniformPlaceTitles({
      scene: {
        places: [
          { name: '梧棲', kind: 'township', distM: 0, lat: 24.26, lng: 120.53, priority: 10 },
          { name: '清水', kind: 'township', distM: 500, lat: 24.27, lng: 120.54, priority: 10 },
          { name: '沙鹿', kind: 'township', distM: 7500, lat: 24.26, lng: 120.58, priority: 10 },
        ],
      },
      adapted: {
        peaks: [
          { name: '乞食崙', distM: 8910, sideM: 11_379, eleM: 216, lat: 24.2, lng: 120.6, x: 0, y: 216, z: 0 },
          { name: '王田山', distM: 8910, sideM: 13_611, eleM: 231, lat: 24.2, lng: 120.6, x: 0, y: 231, z: 0 },
          { name: '大尖山', distM: 6390, sideM: 11_634, eleM: 134, lat: 24.2, lng: 120.6, x: 0, y: 134, z: 0 },
          { name: '橫山', distM: 12_440, sideM: -1989, eleM: 135, lat: 24.28, lng: 120.6, x: 0, y: 135, z: 0 },
        ],
      },
      rideStartMs,
      ascendStartMs,
      videoMsAtRouteDist,
      fps: 30,
    });

    const names = titles.map((t) => t.name);
    expect(names).toEqual(['梧棲', '橫山']);
    expect(names).not.toContain('乞食崙');
    expect(names).not.toContain('王田山');
    expect(names).not.toContain('大尖山');

    // 橫山應正好在騎經 12.44 km 的時刻出現，而不是滑移到其他里程
    const hengshan = titles.find((t) => t.name === '橫山')!;
    expect(hengshan.distM).toBe(12_440);
    expect(hengshan.startMs).toBeCloseTo(videoMsAtRouteDist(12_440), -1);
    expect(hengshan.endMs - hengshan.startMs).toBe(RECAP_PLACE_TITLE_MS);
  });

  it('respects PLACE_TITLE_PEAK_MAX_SIDE_M boundary and minimum gap between titles', () => {
    const rideStartMs = 5_500;
    const ascendStartMs = 65_500;
    const videoMsAtRouteDist = (d: number) => rideStartMs + (d / 60_000) * (ascendStartMs - rideStartMs);

    const titles = scheduleUniformPlaceTitles({
      scene: {
        places: [
          { name: '地標甲', kind: 'landmark', distM: 10_000, lat: 24, lng: 121, priority: 30 },
          { name: '鄉鎮甲', kind: 'township', distM: 30_000, lat: 24, lng: 121, priority: 10 },
        ],
      },
      adapted: {
        peaks: [
          { name: '邊界內山', distM: 20_000, sideM: PLACE_TITLE_PEAK_MAX_SIDE_M, eleM: 500, lat: 24, lng: 121, x: 0, y: 500, z: 0 },
          { name: '邊界外山', distM: 45_000, sideM: PLACE_TITLE_PEAK_MAX_SIDE_M + 1, eleM: 600, lat: 24, lng: 121, x: 0, y: 600, z: 0 },
        ],
      },
      rideStartMs,
      ascendStartMs,
      videoMsAtRouteDist,
      fps: 30,
    });

    expect(titles.map((t) => t.name)).toEqual(['地標甲', '邊界內山', '鄉鎮甲']);
    for (let i = 1; i < titles.length; i++) {
      expect(titles[i]!.startMs - titles[i - 1]!.endMs).toBeGreaterThanOrEqual(RECAP_PLACE_TITLE_MIN_GAP_MS);
    }
  });
});
