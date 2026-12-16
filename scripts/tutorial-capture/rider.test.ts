import { describe, expect, it } from 'vitest';
import { haversineM } from '@cgel/shared';
import { inviteTokenFromUrl, pointAlong, readGpxPoints } from './rider.js';

describe('錄影用車手工具', () => {
  it('從邀請連結取出 token，不是邀請連結就丟錯', () => {
    expect(inviteTokenFromUrl('http://127.0.0.1:3630/join/abc_DEF-123')).toBe('abc_DEF-123');
    expect(inviteTokenFromUrl('http://127.0.0.1:3630/join/abc?x=1')).toBe('abc');
    expect(() => inviteTokenFromUrl('http://127.0.0.1:3630/watch/abc')).toThrow();
  });

  it('沿折線取點：起點、中段內插、超出終點停在終點', () => {
    const line = [
      { lat: 25, lng: 121.5 },
      { lat: 25.01, lng: 121.5 },
      { lat: 25.01, lng: 121.51 },
    ];
    const seg1 = haversineM(line[0]!, line[1]!);
    expect(pointAlong(line, 0)).toEqual(line[0]);
    expect(pointAlong(line, -5)).toEqual(line[0]);
    const mid = pointAlong(line, seg1 / 2);
    expect(mid.lat).toBeCloseTo(25.005, 6);
    expect(mid.lng).toBeCloseTo(121.5, 6);
    expect(pointAlong(line, 1e9)).toEqual(line[2]);
  });

  it('讀得到示範路線 GPX（大稻埕 → 淡水，約 20.8 km）', () => {
    const pts = readGpxPoints();
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += haversineM(pts[i - 1]!, pts[i]!);
    expect(total).toBeGreaterThan(20_000);
    expect(total).toBeLessThan(22_000);
  });
});
