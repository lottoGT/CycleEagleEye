/**
 * 沿線天氣內嵌 SVG 圖示元件：風羅盤、溫度計、雪花、火球、降雨與相對風向箭頭。
 * 統一線條粗細與等寬數字，無外部套件相依。
 */
import type { WeatherSample } from '@cgel/shared';
import {
  CALM_WIND_COLOR,
  RAIN_LABEL,
  rainDropCount,
  tempLevel,
  windBlowToDeg,
  windColor,
  type RainLevel,
  type WindOnRoute,
} from './present.js';
import { readableText } from '../../mapPalette.js';

export function SnowflakeIcon({ color, size = 14 }: { color: string; size?: number }) {
  return (
    <svg
      className="md-wx-ico"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke={color}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.5v13M2.4 4.75l11.2 6.5M13.6 4.75l-11.2 6.5" />
      <path d="M6.4 3.1L8 4.4l1.6-1.3M6.4 12.9L8 11.6l1.6 1.3M3.6 7.3L4.9 6.2 4.1 4.6M12.4 8.7L11.1 9.8l.8 1.6M12.4 7.3L11.1 6.2l.8-1.6M3.6 8.7L4.9 9.8l-.8 1.6" />
    </svg>
  );
}

export function FireballIcon({ color, size = 14 }: { color: string; size?: number }) {
  return (
    <svg
      className="md-wx-ico"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <path
        d="M8.4 1.4c.5 2.4-1.3 3.7-2.2 5-.7 1-1 2.1-.6 3.2-.8-.5-1.3-1.3-1.4-2.3-1.2 1.2-1.8 2.8-1.5 4.4A5.3 5.3 0 0 0 8 15a5.2 5.2 0 0 0 5.3-5.2c0-2.6-1.5-4.9-3.2-6.5-.4-.4-1.1-1.1-1.7-1.9z"
        fill={color}
      />
      <path
        d="M8.1 7.2c.2 1.2-.8 2-.9 3a2.2 2.2 0 0 0 2.2 2.4 2.3 2.3 0 0 0 2.1-2.5c0-1.3-.9-2.3-2.2-3.4-.3-.3-.9-.1-1.2.5z"
        fill="#fef08a"
      />
    </svg>
  );
}

export function WindCompass({
  sample,
  wind,
  compact = false,
}: {
  sample: Pick<WeatherSample, 'windSpeedMps' | 'windFromDeg' | 'windGustMps'>;
  wind: WindOnRoute | null;
  compact?: boolean;
}) {
  const color = windColor(wind);
  const speed = sample.windSpeedMps;
  const hasSpeed = speed !== null;
  const isCalm = wind?.feel === 'calm';
  const blowToDeg = hasSpeed && !isCalm ? windBlowToDeg(sample.windFromDeg) : null;
  const routeBearing = wind?.routeBearingDeg ?? null;
  const dialSize = compact ? 44 : 52;

  return (
    <div className={`md-wx-cell md-wx-wind-cell${compact ? ' is-compact' : ''}`}>
      <svg
        className="md-wx-compass"
        viewBox="0 0 56 56"
        width={dialSize}
        height={dialSize}
        role="img"
        aria-label={
          speed === null
            ? '無風速資料'
            : isCalm
              ? '無風'
              : blowToDeg === null
                ? `風速 ${speed.toFixed(1)} m/s，無風向資料`
                : `風吹往 ${Math.round(blowToDeg)} 度，風速 ${speed.toFixed(1)} m/s`
        }
      >
        <circle cx={28} cy={28} r={24} className="md-wx-compass-face" stroke={hasSpeed ? color : '#334155'} strokeOpacity={hasSpeed ? 0.55 : 0.8} strokeWidth={1.6} />
        {/* 東西南細刻度 */}
        <line x1={50} y1={28} x2={47} y2={28} stroke="#475569" strokeWidth={1.2} strokeLinecap="round" />
        <line x1={28} y1={50} x2={28} y2={47} stroke="#475569" strokeWidth={1.2} strokeLinecap="round" />
        <line x1={6} y1={28} x2={9} y2={28} stroke="#475569" strokeWidth={1.2} strokeLinecap="round" />
        <text x={28} y={11.5} textAnchor="middle" className="md-wx-compass-n">
          N
        </text>
        {/* 路線行進方向（淡色虛線與前進端小箭頭） */}
        {routeBearing !== null ? (
          <g className="md-wx-compass-route" style={{ transform: `rotate(${routeBearing}deg)` }}>
            <line x1={28} y1={43} x2={28} y2={15} stroke="#94a3b8" strokeOpacity={0.42} strokeWidth={1.4} strokeDasharray="2.5 2.5" strokeLinecap="round" />
            <path d="M25.2 18.2L28 13.8l2.8 4.4" fill="none" stroke="#cbd5e1" strokeOpacity={0.62} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ) : null}
        {/* 風向箭頭（指向風吹往的方向）或無風灰點 */}
        {blowToDeg !== null ? (
          <g className="md-wx-compass-needle" style={{ transform: `rotate(${blowToDeg}deg)` }}>
            <line x1={28} y1={40} x2={28} y2={19} stroke={color} strokeWidth={2.4} strokeLinecap="round" />
            <path d="M28 12.5l5.4 10.6-5.4-2.6-5.4 2.6z" fill={color} />
          </g>
        ) : isCalm ? (
          <circle cx={28} cy={28} r={4.2} fill={CALM_WIND_COLOR} />
        ) : (
          <line x1={23} y1={28} x2={33} y2={28} stroke="#475569" strokeWidth={1.6} strokeLinecap="round" />
        )}
      </svg>
      <div className="md-wx-wind-readout">
        {speed === null ? (
          <span className="md-wx-nodata">無風速</span>
        ) : isCalm ? (
          <>
            <span className="md-wx-val" style={{ color: readableText(CALM_WIND_COLOR) }}>
              無風
            </span>
            <span className="md-wx-sub">{speed.toFixed(1)} m/s</span>
          </>
        ) : (
          <>
            <span className="md-wx-val" style={{ color: blowToDeg !== null ? readableText(color) : undefined }}>
              {speed.toFixed(1)}
              <small> m/s</small>
            </span>
            {sample.windGustMps !== null ? (
              <span className="md-wx-sub">陣風 {sample.windGustMps.toFixed(1)}</span>
            ) : blowToDeg === null ? (
              <span className="md-wx-sub">無風向</span>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

export function Thermometer({
  tempC,
  compact = false,
}: {
  tempC: number | null;
  compact?: boolean;
}) {
  const info = tempLevel(tempC);
  const ratio = info.mercuryRatio;
  // 管柱範圍 y = 6..27（總高 21），水銀柱從底端 y=27 往上長
  const colMaxH = 21;
  const colH = ratio === null ? 0 : Math.max(2, ratio * colMaxH);
  const colY = 27 - colH;
  const svgH = compact ? 36 : 42;

  return (
    <div className={`md-wx-cell md-wx-temp-cell${compact ? ' is-compact' : ''}`}>
      <div className="md-wx-temp-top">
        <svg
          className="md-wx-thermo"
          viewBox="0 0 18 40"
          width={Math.round((svgH * 18) / 40)}
          height={svgH}
          role="img"
          aria-label={tempC === null ? '氣溫無資料' : `氣溫 ${tempC.toFixed(1)} 度，${info.label}`}
        >
          {/* 外管與底球 */}
          <path
            d="M6.5 5.5a2.5 2.5 0 0 1 5 0v20.3a5.2 5.2 0 1 1-5 0z"
            fill="#0b1120"
            stroke="#475569"
            strokeWidth={1.5}
          />
          {/* 刻度小橫線 */}
          <line x1={12.8} y1={9} x2={15} y2={9} stroke="#475569" strokeWidth={1.1} strokeLinecap="round" />
          <line x1={12.8} y1={16} x2={14.6} y2={16} stroke="#475569" strokeWidth={1.1} strokeLinecap="round" />
          <line x1={12.8} y1={23} x2={15} y2={23} stroke="#475569" strokeWidth={1.1} strokeLinecap="round" />
          {/* 水銀柱與水銀球 */}
          {ratio !== null ? (
            <>
              <rect x={7.6} y={colY} width={2.8} height={colH + 2} rx={1.4} fill={info.color} />
              <circle cx={9} cy={31.2} r={3.4} fill={info.color} />
            </>
          ) : (
            <circle cx={9} cy={31.2} r={3} fill="none" stroke="#475569" strokeWidth={1.3} />
          )}
        </svg>
        <div className="md-wx-temp-readout">
          {tempC !== null ? (
            <span className="md-wx-val" style={{ color: readableText(info.color) }}>
              {tempC.toFixed(1)}°
            </span>
          ) : (
            <span className="md-wx-nodata">無資料</span>
          )}
        </div>
      </div>
      {info.icon !== 'none' ? (
        <span className="md-wx-temp-tag" style={{ color: readableText(info.color), borderColor: `${info.color}66` }}>
          {info.icon === 'snowflake' ? (
            <SnowflakeIcon color={info.color} size={11} />
          ) : (
            <FireballIcon color={info.color} size={11} />
          )}
          <span>{info.label}</span>
        </span>
      ) : tempC !== null ? (
        <span className="md-wx-sub">{info.label}</span>
      ) : null}
    </div>
  );
}

export function RainIndicator({
  sample,
  rain,
  compact = false,
}: {
  sample: Pick<WeatherSample, 'precipMm' | 'precipProbabilityPct'>;
  rain: RainLevel;
  compact?: boolean;
}) {
  const drops = rainDropCount(sample.precipMm, rain);
  const pct = sample.precipProbabilityPct !== null ? `${Math.round(sample.precipProbabilityPct)}%` : null;
  const mm = sample.precipMm !== null ? `${sample.precipMm.toFixed(1)} mm` : null;
  const iconSize = compact ? 24 : 28;

  return (
    <div className={`md-wx-cell md-wx-rain-cell${compact ? ' is-compact' : ''}`}>
      <svg
        className="md-wx-rain-svg"
        viewBox="0 0 32 26"
        width={iconSize}
        height={Math.round((iconSize * 26) / 32)}
        role="img"
        aria-label={RAIN_LABEL[rain]}
      >
        {rain === 'none' ? (
          /* 收起的傘（不會下雨） */
          <g fill="none" stroke="#64748b" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
            <path d="M16 3.5L11.5 16h9z" fill="rgb(100 116 139 / 0.14)" />
            <path d="M16 2.5v17.2a2.1 2.1 0 0 1-4.2 0" />
          </g>
        ) : rain === 'possible' ? (
          /* 外框雨滴（可能下雨） */
          <path
            d="M16 3.5c-4.2 5.4-6.4 8.7-6.4 11.7a6.4 6.4 0 1 0 12.8 0c0-3-2.2-6.3-6.4-11.7z"
            fill="rgb(125 211 252 / 0.14)"
            stroke="#7dd3fc"
            strokeWidth={1.7}
            strokeLinejoin="round"
          />
        ) : rain === 'rain' ? (
          /* 1–3 滴實心雨滴 */
          <g fill="#38bdf8">
            {drops === 1 ? (
              <path d="M16 3.5c-4 5.2-6 8.3-6 11.3a6 6 0 1 0 12 0c0-3-2-6.1-6-11.3z" />
            ) : drops === 2 ? (
              <>
                <path d="M11.2 4.5c-3 4-4.4 6.4-4.4 8.7a4.4 4.4 0 1 0 8.8 0c0-2.3-1.4-4.7-4.4-8.7z" />
                <path d="M21 8.2c-2.8 3.7-4.2 5.9-4.2 8.1a4.2 4.2 0 1 0 8.4 0c0-2.2-1.4-4.4-4.2-8.1z" />
              </>
            ) : (
              <>
                <path d="M7.5 6.5c-2.2 3-3.3 4.8-3.3 6.6a3.3 3.3 0 1 0 6.6 0c0-1.8-1.1-3.6-3.3-6.6z" />
                <path d="M16 3.5c-2.4 3.2-3.6 5.2-3.6 7.1a3.6 3.6 0 1 0 7.2 0c0-1.9-1.2-3.9-3.6-7.1z" />
                <path d="M24.5 7.5c-2.2 3-3.3 4.8-3.3 6.6a3.3 3.3 0 1 0 6.6 0c0-1.8-1.1-3.6-3.3-6.6z" />
              </>
            )}
          </g>
        ) : (
          /* 灰色外框雨滴（降雨無資料） */
          <path
            d="M16 3.5c-4.2 5.4-6.4 8.7-6.4 11.7a6.4 6.4 0 1 0 12.8 0c0-3-2.2-6.3-6.4-11.7z"
            fill="none"
            stroke="#64748b"
            strokeWidth={1.6}
            strokeDasharray="2.5 2"
            strokeLinejoin="round"
          />
        )}
      </svg>
      <div className="md-wx-rain-readout">
        {rain === 'none' ? (
          <span className="md-wx-sub">不會下雨</span>
        ) : rain === 'possible' ? (
          <>
            <span className="md-wx-val md-wx-rain-possible">{pct ?? mm ?? '可能'}</span>
            {pct && mm && sample.precipMm !== null && sample.precipMm > 0 ? (
              <span className="md-wx-sub">{mm}</span>
            ) : (
              <span className="md-wx-sub">可能下雨</span>
            )}
          </>
        ) : rain === 'rain' ? (
          <>
            <span className="md-wx-val md-wx-rain-active">{mm ?? pct ?? '有雨'}</span>
            {mm && pct ? <span className="md-wx-sub">{pct}</span> : <span className="md-wx-sub">有雨</span>}
          </>
        ) : (
          <span className="md-wx-nodata">降雨無資料</span>
        )}
      </div>
    </div>
  );
}

/** 色帶上方用的相對風向小箭頭（0° = → 前進方向順風） */
export function RelativeWindArrow({
  deg,
  color,
  size = 13,
}: {
  deg: number;
  color: string;
  size?: number;
}) {
  return (
    <svg
      className="md-wx-rel-arrow"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      style={{ transform: `rotate(${deg}deg)` }}
      aria-hidden="true"
    >
      <line x1={2.5} y1={8} x2={11} y2={8} stroke={color} strokeWidth={2.1} strokeLinecap="round" />
      <path d="M14.5 8L8.8 4.4l1.5 3.6-1.5 3.6z" fill={color} />
    </svg>
  );
}
