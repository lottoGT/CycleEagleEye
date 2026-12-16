import { describe, expect, it } from 'vitest';
import type { WeatherSample } from '@cgel/shared';
import { openDb } from '../../db.js';
import { WeatherSnapshotStore, dueSlots, weatherAttribution, weatherKindOf } from './weather.js';

const sample = (over: Partial<WeatherSample> = {}): WeatherSample => ({
  routeDistM: 0,
  lat: 24,
  lng: 121,
  time: 1,
  kind: 'forecast',
  tempC: 20,
  windSpeedMps: 2,
  windFromDeg: 90,
  windGustMps: 4,
  precipMm: 0,
  precipProbabilityPct: 5,
  provider: 'open-meteo',
  stationName: null,
  ...over,
});

describe('weatherKindOf', () => {
  it('晴、陰、雨、大風；降雨優先於大風', () => {
    expect(weatherKindOf([sample(), sample()])).toBe('sunny');
    expect(weatherKindOf([sample({ precipProbabilityPct: 40 }), sample({ precipProbabilityPct: 30 })])).toBe('cloudy');
    expect(weatherKindOf([sample({ precipMm: 0.2 })])).toBe('cloudy');
    expect(weatherKindOf([sample({ precipMm: 1.2 })])).toBe('rain');
    expect(weatherKindOf([sample({ precipProbabilityPct: 80 }), sample({ precipProbabilityPct: 70 })])).toBe('rain');
    expect(weatherKindOf([sample({ windSpeedMps: 9 }), sample({ windSpeedMps: 8 })])).toBe('windy');
    expect(weatherKindOf([sample({ windGustMps: 17 })])).toBe('windy');
    expect(weatherKindOf([sample({ windSpeedMps: 9, precipMm: 2 })])).toBe('rain');
  });
  it('沒有可用數值不猜', () => {
    expect(weatherKindOf([])).toBeNull();
    expect(weatherKindOf([sample({ windSpeedMps: null, windGustMps: null, precipMm: null, precipProbabilityPct: null })])).toBeNull();
  });
  it('版權文字依實際來源', () => {
    expect(weatherAttribution([sample()])).toBe('天氣資料：Open-Meteo');
    expect(weatherAttribution([sample(), sample({ provider: 'cwa' })])).toBe('天氣資料：Open-Meteo、中央氣象署');
  });
});

describe('快照時機與儲存', () => {
  const ev = { startsAt: 1_000_000, endsAt: 1_000_000 + 4 * 3_600_000 };
  it('開始 10 分鐘後與中點；結束後不取', () => {
    expect(dueSlots(ev, ev.startsAt + 5 * 60_000)).toEqual([]);
    expect(dueSlots(ev, ev.startsAt + 11 * 60_000)).toEqual(['start']);
    expect(dueSlots(ev, ev.startsAt + 2 * 3_600_000)).toEqual(['start', 'mid']);
    expect(dueSlots(ev, ev.endsAt)).toEqual([]);
  });
  it('整場取較嚴重的快照；沒有快照為 null', () => {
    const store = new WeatherSnapshotStore(openDb(':memory:'));
    expect(store.resolve('e')).toBeNull();
    store.save('e', 'start', { kind: 'cloudy', capturedAt: 1, attribution: 'a' });
    store.save('e', 'mid', { kind: 'rain', capturedAt: 2, attribution: 'b' });
    expect(store.resolve('e')?.kind).toBe('rain');
    expect(store.has('e', 'mid')).toBe(true);
    store.deleteEvent('e');
    expect(store.resolve('e')).toBeNull();
  });
});
