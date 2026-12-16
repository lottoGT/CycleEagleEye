import { describe, expect, it } from 'vitest';
import {
  formatDistanceKm,
  formatDurationHms,
  formatElevationM,
  formatMarkerDistKm,
  formatMarkerGap,
  formatPowerW,
  formatRecapDate,
  groupRouteSummary,
  isPowerEstimated,
  statsCardMotion,
} from './statsFormat.js';

describe('statsFormat', () => {
  it('所有 null 值一律顯示 —，不造假', () => {
    expect(formatDistanceKm(null)).toBe('—');
    expect(formatElevationM(null)).toBe('—');
    expect(formatDurationHms(null)).toBe('—');
    expect(formatPowerW(null)).toBe('—');
  });

  it('正確格式化距離、爬升、時間、日期與功率', () => {
    expect(formatDistanceKm(42_560)).toBe('42.6');
    expect(formatElevationM(1285.4)).toBe('1,285');
    expect(formatDurationHms(5_535_000)).toBe('1:32:15');
    expect(formatDurationHms(185_000)).toBe('3:05');
    expect(formatPowerW(248.6)).toBe('249');
    expect(formatRecapDate(new Date(2026, 10, 25, 8, 0).getTime())).toBe('2026.11.25');
  });

  it('只有 estimated 與 mixed 才標記估算功率', () => {
    expect(isPowerEstimated('estimated')).toBe(true);
    expect(isPowerEstimated('mixed')).toBe(true);
    expect(isPowerEstimated('meter')).toBe(false);
    expect(isPowerEstimated('none')).toBe(false);
  });

  it('團體版路線摘要在無路線或無海拔時回 null', () => {
    expect(groupRouteSummary(null)).toEqual({ distanceM: null, elevationGainM: null });
    expect(
      groupRouteSummary([
        { lat: 25.0, lng: 121.5, eleM: null, distM: 0 },
        { lat: 25.01, lng: 121.5, eleM: null, distM: 1200 },
      ]),
    ).toEqual({ distanceM: 1200, elevationGainM: null });
    expect(
      groupRouteSummary([
        { lat: 25.0, lng: 121.5, eleM: 100, distM: 0 },
        { lat: 25.01, lng: 121.5, eleM: 250, distM: 1200 },
      ]),
    ).toEqual({ distanceM: 1200, elevationGainM: 150 });
  });

  it('reducedMotion 時成績卡直接完整顯示無位移', () => {
    expect(statsCardMotion(0, true)).toEqual({ opacity: 1, translateY: 0 });
    expect(statsCardMotion(0.5, false)).toEqual({ opacity: 1, translateY: 0 });
    expect(statsCardMotion(0, false).opacity).toBe(0);
  });

  it('站點榜里程與秒差格式', () => {
    expect(formatMarkerDistKm(5230)).toBe('5.23 km');
    expect(formatMarkerDistKm(16_450)).toBe('16.5 km');
    expect(formatMarkerGap(0, 'kom')).toBe('首位登頂');
    expect(formatMarkerGap(0, 'sprint')).toBe('首位衝線');
    expect(formatMarkerGap(14_200, 'kom')).toBe('+14s');
    expect(formatMarkerGap(125_000, 'sprint')).toBe('+2:05');
  });
});
