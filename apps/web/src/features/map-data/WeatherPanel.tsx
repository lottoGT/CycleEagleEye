/**
 * 沿線天氣面板：以風羅盤、溫度計（冷雪花／熱火球）與降雨圖示呈現目前位置的預報與附近 CWA 測站觀測。
 */
import { useMemo } from 'react';
import type { RoutePoint, RouteWeatherResponse } from '@cgel/shared';
import { weatherSummaryAt, type WeatherDetail } from './logic.js';
import { formatTime, km } from './present.js';
import { SourceNotes } from './SourceNotes.js';
import type { Slot } from './useMapData.js';
import { RainIndicator, Thermometer, WindCompass } from './WeatherGlyphs.js';

interface Props {
  slot: Slot<RouteWeatherResponse>;
  points: readonly RoutePoint[];
  currentDistM: number | null;
}

export function WeatherDetailCard({
  title,
  detail,
  sourceName,
}: {
  title: string;
  detail: WeatherDetail;
  sourceName: string;
}) {
  const { sample, wind, windDirText, rain } = detail;
  const summaryParts: string[] = [];
  if (wind) summaryParts.push(wind.text);
  else if (sample.windSpeedMps !== null) summaryParts.push(`風速 ${sample.windSpeedMps.toFixed(1)} m/s`);
  else summaryParts.push('無風速資料');
  if (windDirText) summaryParts.push(windDirText);
  if (sample.kind === 'observation' && sample.offRouteM != null) {
    summaryParts.push(`離路線 ${km(sample.offRouteM)}`);
  }

  return (
    <div className="md-wx-card">
      <div className="md-wx-card-head">
        <strong>{title}</strong>
        <span className="md-wx-card-src">
          {sourceName} · {formatTime(sample.time)}
        </span>
      </div>
      <div className="md-wx-visuals">
        <WindCompass sample={sample} wind={wind} />
        <Thermometer tempC={sample.tempC} />
        <RainIndicator sample={sample} rain={rain} />
      </div>
      <div className="md-wx-summary">{summaryParts.join(' · ')}</div>
    </div>
  );
}

export function WeatherPanel({ slot, points, currentDistM }: Props) {
  const distM = currentDistM ?? 0;
  const samples = slot.data?.samples ?? [];
  const summary = useMemo(() => weatherSummaryAt(points, samples, distM), [points, samples, distM]);

  if (!slot.data) {
    return (
      <div className="md-wx-panel">
        <p className="md-muted">{slot.error ? `天氣載入失敗：${slot.error}` : '載入沿線天氣…'}</p>
      </div>
    );
  }

  return (
    <div className="md-wx-panel">
      {summary.forecast ? (
        <WeatherDetailCard
          title={`預報（${km(summary.forecast.sample.routeDistM)}）`}
          detail={summary.forecast}
          sourceName="Open-Meteo 預報"
        />
      ) : (
        <p className="md-muted">沒有這段路線的天氣預報</p>
      )}
      {summary.observation ? (
        <WeatherDetailCard
          title={`測站：${summary.observation.sample.stationName ?? '中央氣象署'}`}
          detail={summary.observation}
          sourceName="中央氣象署觀測"
        />
      ) : null}
      <SourceNotes sources={slot.data.sources} />
    </div>
  );
}
