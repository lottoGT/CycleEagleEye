/**
 * 沿線順逆風與降雨色帶（對齊 0..totalDistM）：
 * - 上方一排相對於前進方向（→）的小箭頭（無風畫灰點）
 * - 中間為依風力強弱漸層的色帶與雨滴標記
 * - 下方為逆風／順風漸層與側風、無風、降雨圖例
 */
import { useMemo } from 'react';
import type { RoutePoint, WeatherSample } from '@cgel/shared';
import { hasWindForecast, selectStripMarkers, weatherSegments } from './logic.js';
import {
  CALM_WIND_COLOR,
  CROSSWIND_COLOR_STOPS,
  HEADWIND_COLOR_STOPS,
  RAIN_LABEL,
  TAILWIND_COLOR_STOPS,
  type ColorStop,
} from './present.js';
import { RelativeWindArrow } from './WeatherGlyphs.js';
import { mapPalette } from '../../mapPalette.js';

interface Props {
  points: readonly RoutePoint[];
  samples: readonly WeatherSample[];
  currentDistM?: number | null;
}

const W = 1000;
const H = 12;

function gradientCss(stops: readonly ColorStop[]): string {
  const min = stops[0]![0];
  const max = stops[stops.length - 1]![0];
  const span = Math.max(1e-6, max - min);
  const parts = stops.map(([v, hex]) => `${hex} ${Math.round(((v - min) / span) * 100)}%`);
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

const HEADWIND_GRADIENT = gradientCss(HEADWIND_COLOR_STOPS);
const TAILWIND_GRADIENT = gradientCss(TAILWIND_COLOR_STOPS);
const CROSSWIND_GRADIENT = gradientCss(CROSSWIND_COLOR_STOPS);

function clampPct(ratio: number): string {
  return `${(Math.min(0.96, Math.max(0.04, ratio)) * 100).toFixed(2)}%`;
}

export function WeatherStrip({ points, samples, currentDistM }: Props) {
  const totalDistM = points.at(-1)?.distM ?? 0;
  const segs = useMemo(() => weatherSegments(points, samples, totalDistM), [points, samples, totalDistM]);
  const markers = useMemo(() => selectStripMarkers(segs, totalDistM, 0.075), [segs, totalDistM]);

  if (totalDistM <= 0) return null;
  if (!hasWindForecast(segs)) {
    return (
      <div className="md-wx-strip-wrap">
        <p className="md-muted md-wx-empty">沒有天氣資料</p>
      </div>
    );
  }

  const cx =
    currentDistM !== null && currentDistM !== undefined
      ? (Math.min(totalDistM, Math.max(0, currentDistM)) / totalDistM) * W
      : null;

  return (
    <div className="md-wx-strip-wrap">
      {/* 相對於前進方向（→）的風向箭頭列 */}
      <div className="md-wx-strip-arrows" aria-label="沿線相對風向（右為前進方向）">
        {markers.map((m, i) => {
          const tip = `${(m.startDistM / 1000).toFixed(1)}–${(m.endDistM / 1000).toFixed(1)} km：${m.wind?.text ?? '無風資料'}，${RAIN_LABEL[m.rain]}`;
          if (m.arrowDeg !== null) {
            return (
              <span
                key={i}
                className="md-wx-strip-marker"
                style={{ left: clampPct(m.positionRatio) }}
                title={tip}
              >
                <RelativeWindArrow deg={m.arrowDeg} color={m.color} size={13} />
              </span>
            );
          }
          if (m.wind?.feel === 'calm') {
            return (
              <span
                key={i}
                className="md-wx-strip-marker"
                style={{ left: clampPct(m.positionRatio) }}
                title={tip}
              >
                <i className="md-wx-calm-dot" style={{ background: CALM_WIND_COLOR }} aria-hidden="true" />
              </span>
            );
          }
          return null;
        })}
      </div>

      {/* 強弱漸層色帶＋雨滴標記 */}
      <div className="md-wx-strip-track">
        <div className="md-wx-strip" aria-label="沿線順逆風與降雨色帶">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            {segs.map((s, i) => {
              const x1 = (s.startDistM / totalDistM) * W;
              const x2 = (s.endDistM / totalDistM) * W;
              const w = Math.max(1, x2 - x1);
              const tip = `${(s.startDistM / 1000).toFixed(1)}–${(s.endDistM / 1000).toFixed(1)} km：${s.wind?.text ?? '無風資料'}，${RAIN_LABEL[s.rain]}`;
              return (
                <rect key={i} x={x1} y={0} width={w} height={H} fill={s.color} fillOpacity={0.9}>
                  <title>{tip}</title>
                </rect>
              );
            })}
            {cx !== null ? (
              <line x1={cx} x2={cx} y1={0} y2={H} stroke={mapPalette().profileLine} strokeWidth={3} vectorEffect="non-scaling-stroke" />
            ) : null}
          </svg>
        </div>

        {/* 降雨小雨滴標記（不隨色帶比例拉扁） */}
        <div className="md-wx-strip-rain" aria-hidden="true">
          {markers.map((m, i) => {
            if (m.rain !== 'rain' && m.rain !== 'possible') return null;
            const solid = m.rain === 'rain';
            return (
              <span
                key={i}
                className={`md-wx-strip-drop${solid ? ' is-rain' : ' is-possible'}`}
                style={{ left: clampPct(m.positionRatio) }}
                title={`${(m.startDistM / 1000).toFixed(1)}–${(m.endDistM / 1000).toFixed(1)} km：${RAIN_LABEL[m.rain]}`}
              >
                <svg viewBox="0 0 12 14" width="10" height="12">
                  <path
                    d="M6 1.2C3.5 4.5 2 6.6 2 8.7a4 4 0 1 0 8 0c0-2.1-1.5-4.2-4-7.5z"
                    fill={solid ? '#38bdf8' : mapPalette().glyphFill}
                    stroke={solid ? mapPalette().accentEdge : '#0ea5e9'}
                    strokeWidth={solid ? 1.4 : 1.7}
                  />
                </svg>
              </span>
            );
          })}
        </div>
      </div>

      {/* 漸層與圖示圖例（單項不折行，390px 手機保持清楚） */}
      <div className="md-wx-legend">
        <span className="md-wx-legend-item">
          <i className="md-wx-grad" style={{ background: HEADWIND_GRADIENT }} />
          <span>逆風</span>
          <small className="md-wx-legend-scale">弱→強</small>
        </span>
        <span className="md-wx-legend-item">
          <i className="md-wx-grad" style={{ background: TAILWIND_GRADIENT }} />
          <span>順風</span>
          <small className="md-wx-legend-scale">弱→強</small>
        </span>
        <span className="md-wx-legend-item">
          <i className="md-wx-grad md-wx-grad-sm" style={{ background: CROSSWIND_GRADIENT }} />
          <span>側風</span>
        </span>
        <span className="md-wx-legend-item">
          <i className="md-wx-calm-dot" style={{ background: CALM_WIND_COLOR }} />
          <span>無風</span>
        </span>
        <span className="md-wx-legend-item">
          <svg viewBox="0 0 12 14" width="9" height="11" aria-hidden="true">
            <path d="M6 1.2C3.5 4.5 2 6.6 2 8.7a4 4 0 1 0 8 0c0-2.1-1.5-4.2-4-7.5z" fill="#38bdf8" />
          </svg>
          <span>降雨</span>
        </span>
      </div>
    </div>
  );
}
