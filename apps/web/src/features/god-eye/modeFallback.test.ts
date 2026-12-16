import { describe, expect, it } from 'vitest';
import type { MapConfig, MapMode } from './mapConfig.js';
import {
  countRecentTileFailures,
  nextMapMode,
  shouldSwitchOnTileFailures,
  TILE_FAILURE_SWITCH,
} from './modeFallback.js';

const cfg = (google: boolean, ion: boolean): MapConfig => ({
  googleMapsApiKey: google ? 'g-key' : '',
  cesiumIonToken: ion ? 'ion-token' : '',
});

describe('nextMapMode（退路鏈 google → ion → flat）', () => {
  it('兩把金鑰都有：google 退 ion、ion 退 flat、flat 沒有退路', () => {
    expect(nextMapMode('google', cfg(true, true))).toBe('ion');
    expect(nextMapMode('ion', cfg(true, true))).toBe('flat');
    expect(nextMapMode('flat', cfg(true, true))).toBeNull();
  });

  it('只有 Google：google 失敗直接退 flat', () => {
    expect(nextMapMode('google', cfg(true, false))).toBe('flat');
  });

  it('只有 ion：google 失敗仍可退 ion（token 在就退）', () => {
    expect(nextMapMode('google', cfg(false, true))).toBe('ion');
  });

  it('都沒有：google 與 ion 失敗都退 flat', () => {
    expect(nextMapMode('google', cfg(false, false))).toBe('flat');
    expect(nextMapMode('ion', cfg(false, false))).toBe('flat');
  });

  it('flat 對任何設定都回 null', () => {
    for (const c of [cfg(true, true), cfg(true, false), cfg(false, true), cfg(false, false)]) {
      expect(nextMapMode('flat' as MapMode, c)).toBeNull();
    }
  });
});

describe('shouldSwitchOnTileFailures（時間窗內累積門檻）', () => {
  const now = 60_000; // 簡化計算：now = 一筆 windowMs

  it('失敗未達門檻不切', () => {
    const { threshold } = TILE_FAILURE_SWITCH;
    const failures = Array.from({ length: threshold - 1 }, (_, i) => now - 10_000 + i);
    expect(shouldSwitchOnTileFailures(failures, now)).toBe(false);
  });

  it('剛好達到門檻就切', () => {
    const { threshold } = TILE_FAILURE_SWITCH;
    const failures = Array.from({ length: threshold }, (_, i) => now - 10_000 + i);
    expect(shouldSwitchOnTileFailures(failures, now)).toBe(true);
  });

  it('超過門檻也切', () => {
    const { threshold } = TILE_FAILURE_SWITCH;
    const failures = Array.from({ length: threshold + 3 }, (_, i) => now - 50_000 + i * 1000);
    expect(shouldSwitchOnTileFailures(failures, now)).toBe(true);
  });

  it('沒有失敗不切', () => {
    expect(shouldSwitchOnTileFailures([], now)).toBe(false);
  });

  it('舊的失敗超過時間窗後不算', () => {
    const { threshold, windowMs } = TILE_FAILURE_SWITCH;
    const failures = Array.from({ length: threshold + 2 }, (_, i) => now - windowMs - 1 - i);
    expect(countRecentTileFailures(failures, now)).toBe(0);
    expect(shouldSwitchOnTileFailures(failures, now)).toBe(false);
  });

  it('舊失敗加新失敗：只看窗內的新失敗', () => {
    const { threshold, windowMs } = TILE_FAILURE_SWITCH;
    const stale = Array.from({ length: threshold + 5 }, (_, i) => now - windowMs - 1 - i);
    const recent = Array.from({ length: threshold - 1 }, (_, i) => now - 1000 + i);
    expect(shouldSwitchOnTileFailures([...stale, ...recent], now)).toBe(false);
    const recentEnough = Array.from({ length: threshold }, (_, i) => now - 1000 + i);
    expect(shouldSwitchOnTileFailures([...stale, ...recentEnough], now)).toBe(true);
  });

  it('窗邊界的失敗（正好 now - windowMs）算在窗內', () => {
    const { windowMs } = TILE_FAILURE_SWITCH;
    expect(countRecentTileFailures([now - windowMs], now)).toBe(1);
    expect(countRecentTileFailures([now - windowMs - 1], now)).toBe(0);
  });

  it('自訂門檻與時間窗', () => {
    const failures = [10, 20, 30];
    expect(shouldSwitchOnTileFailures(failures, 30, { threshold: 3, windowMs: 25 })).toBe(true);
    expect(shouldSwitchOnTileFailures(failures, 30, { threshold: 3, windowMs: 15 })).toBe(false);
  });
});
