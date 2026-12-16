import { describe, expect, it } from 'vitest';
import type { FavoritePoi, Poi, RoomSnapshot, RoutePoint, WeatherSample } from '@cgel/shared';
import {
  followedRouteDistM,
  hasWindForecast,
  mergeEditorFavorites,
  nearestObservation,
  selectStripMarkers,
  weatherSegments,
  weatherSummaryAt,
} from './logic.js';

const northRoute: RoutePoint[] = [
  { lat: 24.0, lng: 121.0, eleM: 100, distM: 0, gradePct: 0 },
  { lat: 24.05, lng: 121.0, eleM: 200, distM: 5560, gradePct: 1.8 },
  { lat: 24.1, lng: 121.0, eleM: 300, distM: 11120, gradePct: 1.8 },
];

const forecast = (routeDistM: number, overrides: Partial<WeatherSample> = {}): WeatherSample => ({
  routeDistM,
  lat: 24.05,
  lng: 121.0,
  time: 1_700_000_000_000,
  kind: 'forecast',
  tempC: 20,
  windSpeedMps: 4,
  windFromDeg: 0, // 北風，往北騎 = 逆風
  windGustMps: 6,
  precipMm: 0,
  precipProbabilityPct: 10,
  provider: 'open-meteo',
  stationName: null,
  offRouteM: 0,
  ...overrides,
});

const obs = (routeDistM: number, overrides: Partial<WeatherSample> = {}): WeatherSample => ({
  routeDistM,
  lat: 24.05,
  lng: 121.0,
  time: 1_700_000_000_000,
  kind: 'observation',
  tempC: 18.5,
  windSpeedMps: 3,
  windFromDeg: 180,
  windGustMps: null,
  precipMm: 0.2,
  precipProbabilityPct: null,
  provider: 'cwa',
  stationName: '測試測站',
  offRouteM: 420,
  ...overrides,
});

describe('weatherSegments', () => {
  it('無預報或路線太短時回空陣列', () => {
    expect(weatherSegments(northRoute, [])).toEqual([]);
    expect(weatherSegments([], [forecast(0)])).toEqual([]);
  });

  it('依預報點切分連續區段並計算順逆風與降雨', () => {
    const samples = [
      forecast(0, { windFromDeg: 0, windSpeedMps: 5, precipMm: 0, precipProbabilityPct: 0 }),
      forecast(5000, { windFromDeg: 180, windSpeedMps: 4, precipMm: 1.2, precipProbabilityPct: 80 }),
      forecast(10000, { windFromDeg: 90, windSpeedMps: 3, precipMm: 0.1, precipProbabilityPct: 35 }),
      obs(4800),
    ];
    const segs = weatherSegments(northRoute, samples);
    expect(segs).toHaveLength(3);
    expect(segs[0]).toMatchObject({ startDistM: 0, endDistM: 2500, rain: 'none' });
    expect(segs[0]!.wind?.feel).toBe('headwind');
    expect(segs[1]).toMatchObject({ startDistM: 2500, endDistM: 7500, rain: 'rain' });
    expect(segs[1]!.wind?.feel).toBe('tailwind');
    expect(segs[2]).toMatchObject({ startDistM: 7500, endDistM: 11120, rain: 'possible' });
    expect(segs[2]!.wind?.feel).toBe('crosswind');
  });

  it('hasWindForecast 辨識空資料與全缺風資料', () => {
    expect(hasWindForecast([])).toBe(false);
    const noWind = weatherSegments(northRoute, [forecast(0, { windSpeedMps: null, windFromDeg: null })]);
    expect(noWind).toHaveLength(1);
    expect(hasWindForecast(noWind)).toBe(false);
    const withWind = weatherSegments(northRoute, [forecast(0, { windSpeedMps: 3, windFromDeg: 180 })]);
    expect(hasWindForecast(withWind)).toBe(true);
  });

  it('區段包含強弱漸層色與相對箭頭角度，無風不畫箭頭', () => {
    const samples = [
      forecast(0, { windFromDeg: 0, windSpeedMps: 12 }), // 強逆風 → 紫、← 180°
      forecast(5500, { windFromDeg: 180, windSpeedMps: 12 }), // 強順風 → 藍、→ 0°
      forecast(11000, { windFromDeg: 0, windSpeedMps: 0.4 }), // 無風 → 灰、arrowDeg null
    ];
    const segs = weatherSegments(northRoute, samples);
    expect(segs[0]!.color).toBe('#7e22ce');
    expect(segs[0]!.arrowDeg).toBeCloseTo(180, 0);
    expect(segs[1]!.color).toBe('#2563eb');
    expect(segs[1]!.arrowDeg).toBeCloseTo(0, 0);
    expect(segs[2]!.color).toBe('#94a3b8');
    expect(segs[2]!.arrowDeg).toBeNull();
  });

  it('selectStripMarkers 合併過窄區段並保留強風與降雨', () => {
    const dense = Array.from({ length: 20 }, (_, i) =>
      forecast(i * 550, {
        windFromDeg: 0,
        windSpeedMps: i === 2 ? 10 : 2,
        precipMm: i === 1 ? 1.5 : 0,
        precipProbabilityPct: i === 1 ? 80 : 0,
      }),
    );
    const segs = weatherSegments(northRoute, dense, 11120);
    const markers = selectStripMarkers(segs, 11120, 0.12);
    expect(markers.length).toBeLessThan(segs.length);
    expect(markers.length).toBeGreaterThan(3);
    // 第一群包含 index 0..2，應保留 index 2 的強風與 index 1 的 rain
    expect(markers[0]!.rain).toBe('rain');
    expect(markers[0]!.wind?.components.headwindMps).toBeGreaterThan(8);
  });
});

describe('nearestObservation & weatherSummaryAt', () => {
  it('優先選有風速的測站，無風速時仍可退回純雨量站', () => {
    const rainOnly = obs(2100, { stationName: '雨量站', windSpeedMps: null, windFromDeg: null, precipMm: 2.5 });
    const windStation = obs(4000, { stationName: '氣象站', windSpeedMps: 5 });
    expect(nearestObservation([rainOnly, windStation], 2000)?.stationName).toBe('氣象站');
    expect(nearestObservation([rainOnly], 2000)?.stationName).toBe('雨量站');
    expect(nearestObservation([rainOnly], 10_000)).toBeNull();
  });

  it('回傳目前里程的預報、觀測、順逆風與風向文字', () => {
    const samples = [forecast(0, { windFromDeg: 225, windSpeedMps: 4 }), obs(1500)];
    const summary = weatherSummaryAt(northRoute, samples, 1000);
    expect(summary.forecast?.windDirText).toBe('西南風');
    expect(summary.forecast?.wind?.feel).toBe('tailwind');
    expect(summary.observation?.sample.stationName).toBe('測試測站');
  });
});

describe('followedRouteDistM', () => {
  const snap: RoomSnapshot = {
    eventId: 'ev1',
    rankingMode: 'route',
    status: 'live',
    serverTime: 1000,
    endsAt: 9000,
    riders: [],
    states: [
      {
        riderId: 'r1',
        lat: 24,
        lng: 121,
        eleM: null,
        headingDeg: null,
        speedKph: 30,
        routeDistM: 1200,
        riddenM: null,
        hrBpm: null,
        powerW: null,
        powerEstimated: false,
        wPerKg: null,
        rank: 2,
        gapToLeaderM: 300,
        gapToLeaderS: 36,
        groupId: 'g1',
        source: 'simulator',
        lastSeenAt: 1000,
        online: true,
      },
      {
        riderId: 'r2',
        lat: 24,
        lng: 121,
        eleM: null,
        headingDeg: null,
        speedKph: 32,
        routeDistM: 1500,
        riddenM: null,
        hrBpm: null,
        powerW: null,
        powerEstimated: false,
        wPerKg: null,
        rank: 1,
        gapToLeaderM: 0,
        gapToLeaderS: 0,
        groupId: 'g1',
        source: 'simulator',
        lastSeenAt: 1000,
        online: true,
      },
      {
        riderId: 'r3',
        lat: 24,
        lng: 121,
        eleM: null,
        headingDeg: null,
        speedKph: null,
        routeDistM: null,
        riddenM: null,
        hrBpm: null,
        powerW: null,
        powerEstimated: false,
        wPerKg: null,
        rank: null,
        gapToLeaderM: null,
        gapToLeaderS: null,
        groupId: null,
        source: 'phone',
        lastSeenAt: 1000,
        online: true,
      },
    ],
    groups: [],
  };

  it('追蹤多車手時取最前面的路線里程，自由視角或未上路線回 null', () => {
    expect(followedRouteDistM(['r1', 'r2'], snap)).toBe(1500);
    expect(followedRouteDistM(['r1'], snap)).toBe(1200);
    expect(followedRouteDistM(['r3'], snap)).toBeNull();
    expect(followedRouteDistM([], snap)).toBeNull();
    expect(followedRouteDistM(['r1'], null)).toBeNull();
  });
});

describe('mergeEditorFavorites', () => {
  const favs: FavoritePoi[] = [
    { id: 'f1', name: '神山愛玉', lat: 22.7, lng: 120.7, note: '假日開', createdAt: 1, updatedAt: 1 },
    { id: 'f2', name: '鳳山寺咖啡', lat: 23.9, lng: 120.6, note: null, createdAt: 2, updatedAt: 2 },
  ];
  const pois: Poi[] = [
    {
      id: 'f1',
      category: 'favorite',
      name: '神山愛玉',
      brand: null,
      lat: 22.7,
      lng: 120.7,
      routeDistM: 12340,
      offRouteM: 45,
      origin: 'favorite',
      note: '假日開',
    },
  ];

  it('走廊內的熱門點附上里程，走廊外的不遺漏', () => {
    const merged = mergeEditorFavorites(favs, pois);
    expect(merged).toEqual([
      { favorite: favs[0], corridor: { routeDistM: 12340, offRouteM: 45 } },
      { favorite: favs[1], corridor: null },
    ]);
  });
});
