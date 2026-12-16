/**
 * 沿線資料的純邏輯（不依賴 DOM，皆有 vitest 測試）：
 * - 順逆風與降雨沿線分段
 * - 目前位置的預報與附近測站觀測摘要
 * - 觀戰室追蹤目標的路線里程計算
 * - 2D 編輯器熱門補給點與路線走廊的對應
 */
import {
  windDirectionName,
  type FavoritePoi,
  type Poi,
  type RoomSnapshot,
  type RoutePoint,
  type WeatherSample,
} from '@cgel/shared';
import {
  forecastAt,
  observationNear,
  rainLevel,
  relativeWindArrowDeg,
  windColor,
  windOnRoute,
  type RainLevel,
  type WindOnRoute,
} from './present.js';

export interface WeatherSegment {
  startDistM: number;
  endDistM: number;
  sample: WeatherSample;
  wind: WindOnRoute | null;
  rain: RainLevel;
  color: string;
  /** 相對於前進方向（→ 為 0°）的風箭頭角度；無風或無風向資料時為 null */
  arrowDeg: number | null;
}

/**
 * 依預報樣本把路線切分成連續的區段，每段算出順逆風與降雨狀態，供剖面色帶與摘要使用。
 * 沒有預報樣本或路線總長 <= 0 時回空陣列。
 */
export function weatherSegments(
  points: readonly RoutePoint[],
  samples: readonly WeatherSample[],
  totalDistM?: number,
): WeatherSegment[] {
  const forecasts = samples.filter((s) => s.kind === 'forecast').sort((a, b) => a.routeDistM - b.routeDistM);
  const routeEnd = totalDistM ?? points.at(-1)?.distM ?? 0;
  if (forecasts.length === 0 || routeEnd <= 0) return [];

  return forecasts.map((sample, i) => {
    const prev = forecasts[i - 1];
    const next = forecasts[i + 1];
    const startDistM = i === 0 ? 0 : (prev!.routeDistM + sample.routeDistM) / 2;
    const endDistM = i === forecasts.length - 1 ? routeEnd : (sample.routeDistM + next!.routeDistM) / 2;
    const wind = points.length >= 2 ? windOnRoute(points, sample) : null;
    const rain = rainLevel(sample);
    const arrowDeg =
      wind && wind.feel !== 'calm' ? relativeWindArrowDeg(wind.routeBearingDeg, sample.windFromDeg) : null;
    return {
      startDistM: Math.max(0, startDistM),
      endDistM: Math.min(routeEnd, Math.max(startDistM, endDistM)),
      sample,
      wind,
      rain,
      color: windColor(wind),
      arrowDeg,
    };
  });
}

export interface StripMarker {
  /** 區段群組中心在總里程中的比例 0..1 */
  positionRatio: number;
  startDistM: number;
  endDistM: number;
  wind: WindOnRoute | null;
  color: string;
  arrowDeg: number | null;
  rain: RainLevel;
}

const RAIN_RANK: Record<RainLevel, number> = {
  unknown: 0,
  none: 1,
  possible: 2,
  rain: 3,
};

function segmentWindPriority(s: WeatherSegment): number {
  if (!s.wind) return -1;
  if (s.wind.feel === 'calm') return 0;
  return 1 + Math.hypot(s.wind.components.headwindMps, s.wind.components.crosswindMps);
}

/**
 * 挑選色帶上方的風向箭頭與降雨標記：相鄰過窄的區段合併為一組，避免圖示重疊，
 * 同時保留組內風力最強的箭頭與最明顯的降雨等級。
 */
export function selectStripMarkers(
  segs: readonly WeatherSegment[],
  totalDistM: number,
  minGapRatio = 0.065,
): StripMarker[] {
  if (segs.length === 0 || totalDistM <= 0) return [];
  const clusters: WeatherSegment[][] = [];
  let current: WeatherSegment[] = [];
  let clusterAnchorRatio = 0;

  for (const seg of segs) {
    const midRatio = (seg.startDistM + seg.endDistM) / 2 / totalDistM;
    if (current.length === 0) {
      current = [seg];
      clusterAnchorRatio = midRatio;
      continue;
    }
    if (midRatio - clusterAnchorRatio < minGapRatio) {
      current.push(seg);
    } else {
      clusters.push(current);
      current = [seg];
      clusterAnchorRatio = midRatio;
    }
  }
  if (current.length > 0) clusters.push(current);

  return clusters.map((group) => {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    let bestWindSeg = first;
    let bestRain: RainLevel = first.rain;
    for (const s of group) {
      if (segmentWindPriority(s) > segmentWindPriority(bestWindSeg)) bestWindSeg = s;
      if (RAIN_RANK[s.rain] > RAIN_RANK[bestRain]) bestRain = s.rain;
    }
    return {
      positionRatio: (first.startDistM + last.endDistM) / 2 / totalDistM,
      startDistM: first.startDistM,
      endDistM: last.endDistM,
      wind: bestWindSeg.wind,
      color: bestWindSeg.color,
      arrowDeg: bestWindSeg.arrowDeg,
      rain: bestRain,
    };
  });
}

/** 色帶是否有可用的風向／風速預報；全空或全缺風資料時應顯示無資料提示而非灰條 */
export function hasWindForecast(segs: readonly WeatherSegment[]): boolean {
  return segs.some((s) => s.wind !== null);
}

/**
 * 在 distM 附近找最近的測站觀測。優先取有風速的測站；若範圍內只有純雨量站（windSpeedMps 為 null），也取最近的雨量站。
 */
export function nearestObservation(
  samples: readonly WeatherSample[],
  distM: number,
  lookAheadM = 5000,
  lookBehindM = 2000,
): WeatherSample | null {
  const withWind = observationNear(samples, distM, lookAheadM, lookBehindM);
  if (withWind) return withWind;
  let best: WeatherSample | null = null;
  for (const s of samples) {
    if (s.kind !== 'observation') continue;
    if (s.routeDistM < distM - lookBehindM || s.routeDistM > distM + lookAheadM) continue;
    if (!best || Math.abs(s.routeDistM - distM) < Math.abs(best.routeDistM - distM)) best = s;
  }
  return best;
}

export interface WeatherDetail {
  sample: WeatherSample;
  wind: WindOnRoute | null;
  windDirText: string | null;
  rain: RainLevel;
}

export interface WeatherSummary {
  forecast: WeatherDetail | null;
  observation: WeatherDetail | null;
}

function enrichSample(points: readonly RoutePoint[], sample: WeatherSample | null): WeatherDetail | null {
  if (!sample) return null;
  const wind = points.length >= 2 ? windOnRoute(points, sample) : null;
  const windDirText = sample.windFromDeg !== null ? windDirectionName(sample.windFromDeg) : null;
  return {
    sample,
    wind,
    windDirText,
    rain: rainLevel(sample),
  };
}

/** 取得 distM 位置的預報與附近測站觀測摘要 */
export function weatherSummaryAt(
  points: readonly RoutePoint[],
  samples: readonly WeatherSample[],
  distM: number,
): WeatherSummary {
  return {
    forecast: enrichSample(points, forecastAt(samples, distM)),
    observation: enrichSample(points, nearestObservation(samples, distM)),
  };
}

/**
 * 觀戰室鏡頭目前追蹤對象的路線里程：取 followIds 裡在路線上的最前方車手里程。
 * 自由視角（followIds 空）或沒有車手在路線上時回 null。
 */
export function followedRouteDistM(followIds: readonly string[], snapshot: RoomSnapshot | null): number | null {
  if (!snapshot || followIds.length === 0) return null;
  const wanted = new Set(followIds);
  let lead: number | null = null;
  for (const st of snapshot.states) {
    if (!wanted.has(st.riderId) || st.routeDistM === null) continue;
    if (lead === null || st.routeDistM > lead) lead = st.routeDistM;
  }
  return lead;
}

export interface EditorFavoriteItem {
  favorite: FavoritePoi;
  /** 若這筆熱門補給點在目前路線 1 km 走廊內，附上路線里程與偏移距離；否則為 null */
  corridor: { routeDistM: number; offRouteM: number } | null;
}

/** 把主辦人全部的熱門補給點與目前路線走廊結果配對，不遺漏走廊外或還沒規劃路線時新增的點 */
export function mergeEditorFavorites(
  favorites: readonly FavoritePoi[],
  corridorPois: readonly Poi[],
): EditorFavoriteItem[] {
  const hitById = new Map<string, { routeDistM: number; offRouteM: number }>();
  for (const p of corridorPois) {
    if (p.origin === 'favorite') {
      hitById.set(p.id, { routeDistM: p.routeDistM, offRouteM: p.offRouteM });
    }
  }
  return favorites.map((favorite) => ({
    favorite,
    corridor: hitById.get(favorite.id) ?? null,
  }));
}
