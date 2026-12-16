import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoutePoint, WeatherSample } from '@cgel/shared';
import { weatherSummaryAt } from './logic.js';
import { WeatherDetailCard } from './WeatherPanel.js';

const northRoute: RoutePoint[] = [
  { lat: 24.0, lng: 121.0, eleM: 100, distM: 0, gradePct: 0 },
  { lat: 24.05, lng: 121.0, eleM: 200, distM: 5560, gradePct: 1.8 },
  { lat: 24.1, lng: 121.0, eleM: 300, distM: 11120, gradePct: 1.8 },
];

const makeSample = (overrides: Partial<WeatherSample> = {}): WeatherSample => ({
  routeDistM: 5000,
  lat: 24.05,
  lng: 121.0,
  time: Date.UTC(2026, 10, 24, 4, 0),
  kind: 'forecast',
  tempC: 17.2,
  windSpeedMps: 9.4,
  windFromDeg: 0,
  windGustMps: 13.2,
  precipMm: 0,
  precipProbabilityPct: 10,
  provider: 'open-meteo',
  stationName: null,
  offRouteM: 0,
  ...overrides,
});

describe('WeatherDetailCard visual rendering', () => {
  it('renders strong headwind compass, cool snowflake badge (<20°C), gust and dry rain icon', () => {
    const summary = weatherSummaryAt(northRoute, [makeSample()], 5000);
    const html = renderToStaticMarkup(
      <WeatherDetailCard title="預報（5.0 km）" detail={summary.forecast!} sourceName="Open-Meteo 預報" />,
    );
    expect(html).toContain('預報（5.0 km）');
    expect(html).toContain('md-wx-compass-needle');
    expect(html).toContain('rotate(180deg)'); // 北風吹往南
    expect(html).toContain('9.4');
    expect(html).toContain('陣風 13.2');
    expect(html).toContain('17.2°');
    expect(html).toContain('偏冷');
    expect(html).toContain('不會下雨');
    expect(html).toContain('逆風 9.4 m/s · 北風');
  });

  it('renders cold (<12°C) snowflake and hot/heat (>28°C, >33°C) fireball labels', () => {
    const cold = weatherSummaryAt(northRoute, [makeSample({ tempC: 8.5 })], 5000).forecast!;
    const coldHtml = renderToStaticMarkup(<WeatherDetailCard title="冷" detail={cold} sourceName="預報" />);
    expect(coldHtml).toContain('寒冷');
    expect(coldHtml).toContain('8.5°');

    const hot = weatherSummaryAt(northRoute, [makeSample({ tempC: 30.2 })], 5000).forecast!;
    const hotHtml = renderToStaticMarkup(<WeatherDetailCard title="熱" detail={hot} sourceName="預報" />);
    expect(hotHtml).toContain('炎熱');
    expect(hotHtml).toContain('#fef08a'); // 火球內焰

    const heat = weatherSummaryAt(northRoute, [makeSample({ tempC: 35.4 })], 5000).forecast!;
    const heatHtml = renderToStaticMarkup(<WeatherDetailCard title="高溫" detail={heat} sourceName="預報" />);
    expect(heatHtml).toContain('高溫');
    expect(heatHtml).toContain('#ef4444');

    const mild = weatherSummaryAt(northRoute, [makeSample({ tempC: 24.0 })], 5000).forecast!;
    const mildHtml = renderToStaticMarkup(<WeatherDetailCard title="舒適" detail={mild} sourceName="預報" />);
    expect(mildHtml).toContain('舒適');
    expect(mildHtml).not.toContain('md-wx-temp-tag'); // 20–28°C 不加雪花或火球
  });

  it('renders calm dot without arrow, missing wind/temp/rain without faking values, and rain drops', () => {
    const calm = weatherSummaryAt(
      northRoute,
      [makeSample({ windSpeedMps: 0.4, windFromDeg: 90, windGustMps: null, precipMm: 6.2, precipProbabilityPct: 85 })],
      5000,
    ).forecast!;
    const calmHtml = renderToStaticMarkup(<WeatherDetailCard title="無風下雨" detail={calm} sourceName="預報" />);
    expect(calmHtml).not.toContain('md-wx-compass-needle');
    expect(calmHtml).toContain('無風');
    expect(calmHtml).toContain('6.2 mm');
    expect(calmHtml).toContain('85%');

    const noData = weatherSummaryAt(
      northRoute,
      [
        makeSample({
          windSpeedMps: null,
          windFromDeg: null,
          windGustMps: null,
          tempC: null,
          precipMm: null,
          precipProbabilityPct: null,
        }),
      ],
      5000,
    ).forecast!;
    const noDataHtml = renderToStaticMarkup(<WeatherDetailCard title="缺資料" detail={noData} sourceName="測站" />);
    expect(noDataHtml).not.toContain('md-wx-compass-needle');
    expect(noDataHtml).toContain('無風速');
    expect(noDataHtml).toContain('氣溫無資料');
    expect(noDataHtml).toContain('降雨無資料');

    const speedOnly = weatherSummaryAt(
      northRoute,
      [makeSample({ windSpeedMps: 5.5, windFromDeg: null, windGustMps: null })],
      5000,
    ).forecast!;
    const speedOnlyHtml = renderToStaticMarkup(<WeatherDetailCard title="缺風向" detail={speedOnly} sourceName="測站" />);
    expect(speedOnlyHtml).not.toContain('md-wx-compass-needle');
    expect(speedOnlyHtml).toContain('5.5');
    expect(speedOnlyHtml).toContain('無風向');
  });
});
