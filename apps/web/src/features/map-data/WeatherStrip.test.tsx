import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoutePoint, WeatherSample } from '@cgel/shared';
import { WeatherStrip } from './WeatherStrip.js';

const northRoute: RoutePoint[] = [
  { lat: 24.0, lng: 121.0, eleM: 100, distM: 0, gradePct: 0 },
  { lat: 24.05, lng: 121.0, eleM: 200, distM: 5560, gradePct: 1.8 },
  { lat: 24.1, lng: 121.0, eleM: 300, distM: 11120, gradePct: 1.8 },
];

const forecast = (routeDistM: number, overrides: Partial<WeatherSample> = {}): WeatherSample => ({
  routeDistM,
  lat: 24.05,
  lng: 121.0,
  time: Date.UTC(2026, 10, 24, 4, 0),
  kind: 'forecast',
  tempC: 20,
  windSpeedMps: 5,
  windFromDeg: 0,
  windGustMps: null,
  precipMm: 0,
  precipProbabilityPct: 0,
  provider: 'open-meteo',
  stationName: null,
  offRouteM: 0,
  ...overrides,
});

describe('WeatherStrip rendering', () => {
  it('renders relative arrows, calm dot, raindrop markers and gradient legend', () => {
    const samples = [
      forecast(0, { windFromDeg: 0, windSpeedMps: 12, precipMm: 2.0, precipProbabilityPct: 80 }), // 強逆風 ← 180° + rain
      forecast(5500, { windFromDeg: 180, windSpeedMps: 12, precipMm: 0, precipProbabilityPct: 40 }), // 強順風 → 0° + possible
      forecast(11000, { windFromDeg: 90, windSpeedMps: 0.4, precipMm: 0, precipProbabilityPct: 0 }), // 無風灰點
    ];
    const html = renderToStaticMarkup(<WeatherStrip points={northRoute} samples={samples} currentDistM={3000} />);
    expect(html).toContain('md-wx-strip-arrows');
    expect(html).toContain('#7e22ce'); // 強逆風紫
    expect(html).toContain('#2563eb'); // 強順風藍
    expect(html).toContain('md-wx-calm-dot');
    expect(html).toContain('md-wx-strip-drop is-rain');
    expect(html).toContain('md-wx-strip-drop is-possible');
    expect(html).toContain('弱→強');
    expect(html).toContain('側風');
    expect(html).toContain('無風');
    expect(html).toContain('降雨');
  });

  it('shows no-data message when all samples lack wind forecast', () => {
    const html = renderToStaticMarkup(
      <WeatherStrip points={northRoute} samples={[forecast(0, { windSpeedMps: null, windFromDeg: null })]} />,
    );
    expect(html).toContain('沒有天氣資料');
  });
});
