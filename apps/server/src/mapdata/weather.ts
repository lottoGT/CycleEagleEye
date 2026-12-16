/**
 * 沿線天氣。
 * - 預報：Open-Meteo（免金鑰）。沿線每 5 km 取一點，以出發時間加上模擬騎乘時間，取「騎到那裡時」的那一小時。
 *   每個位置（取到 0.01 度）的逐時預報快取 1 小時；缺的位置合併成一次請求。
 * - 觀測：有 CWA_API_KEY 時加上中央氣象署測站（自動站 O-A0001-001、局屬站 O-A0003-001、雨量站 O-A0002-001）
 *   路線 5 km 內的最新觀測。三份資料集快取 10 分鐘；金鑰放在 Authorization 標頭，不出現在網址。
 *   觀測的 precipMm 是「過去 1 小時雨量」（雨量站資料），與預報的「該小時雨量」同一個意思。
 */
import {
  buildTimeline,
  RouteCorridor,
  sampleAlongRoute,
  timeAtDistance,
  WEATHER_SAMPLE_EVERY_M,
  WEATHER_STATION_CORRIDOR_M,
  type MapDataSourceStatus,
  type RoutePoint,
  type WeatherSample,
} from '@cgel/shared';
import { downloadText, InFlight, UpstreamError, type FetchLike } from './http.js';

const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const FORECAST_TTL_MS = 60 * 60 * 1000;
const FORECAST_DAYS = 16;
const MAX_SAMPLES = 40;
const LOCATIONS_PER_REQUEST = 50;

const CWA_BASE = 'https://opendata.cwa.gov.tw/api/v1/rest/datastore';
const CWA_TTL_MS = 10 * 60 * 1000;
/** 失敗時沿用上一份觀測的最長時間（每筆仍帶自己的觀測時間） */
const CWA_MAX_STALE_MS = 2 * 60 * 60 * 1000;
/** 測站超過這麼久沒有新觀測就不列（停機或資料延遲） */
const OBSERVATION_MAX_AGE_MS = 3 * 60 * 60 * 1000;
/** 只有雨量的測站，離路線這麼近才列（雨量站很多） */
const RAIN_ONLY_CORRIDOR_M = 3000;

// ───────────────────────── Open-Meteo ─────────────────────────

const HOURLY = [
  'temperature_2m',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'precipitation',
  'precipitation_probability',
] as const;

/** 一個位置的逐時預報（時間是 epoch 秒） */
export interface HourlySeries {
  time: number[];
  temperature_2m: (number | null)[];
  wind_speed_10m: (number | null)[];
  wind_direction_10m: (number | null)[];
  wind_gusts_10m: (number | null)[];
  precipitation: (number | null)[];
  precipitation_probability: (number | null)[];
}

/** 解析 Open-Meteo 回應：一個位置是物件、多個位置是陣列 */
export function parseOpenMeteo(text: string): HourlySeries[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new UpstreamError('Open-Meteo 回應不是 JSON');
  }
  const list = Array.isArray(data) ? data : [data];
  return list.map((d) => {
    const h = (d as { hourly?: Record<string, unknown> }).hourly;
    if (!h || !Array.isArray(h.time)) {
      const reason = (d as { reason?: string }).reason;
      throw new UpstreamError(reason ? `Open-Meteo：${String(reason).slice(0, 120)}` : 'Open-Meteo 回應格式不正確');
    }
    const col = (k: string) => (Array.isArray(h[k]) ? (h[k] as unknown[]).map((v) => (typeof v === 'number' ? v : null)) : []);
    return {
      time: (h.time as unknown[]).map(Number),
      temperature_2m: col('temperature_2m'),
      wind_speed_10m: col('wind_speed_10m'),
      wind_direction_10m: col('wind_direction_10m'),
      wind_gusts_10m: col('wind_gusts_10m'),
      precipitation: col('precipitation'),
      precipitation_probability: col('precipitation_probability'),
    };
  });
}

/**
 * 取最接近 atMs 的整點（風、氣溫是整點的值；precipitation 是該整點前一小時的累積雨量）。
 * 超出預報範圍回 null。
 */
export function pickHour(series: HourlySeries, atMs: number): number | null {
  const t = atMs / 1000;
  const n = series.time.length;
  if (n === 0) return null;
  if (t < series.time[0]! - 1800 || t > series.time[n - 1]! + 1800) return null;
  let best = 0;
  for (let i = 1; i < n; i++) if (Math.abs(series.time[i]! - t) < Math.abs(series.time[best]! - t)) best = i;
  return best;
}

// ───────────────────────── CWA ─────────────────────────

export interface CwaStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  obsAt: number;
  tempC: number | null;
  windSpeedMps: number | null;
  windFromDeg: number | null;
  windGustMps: number | null;
  /** 過去 1 小時雨量 */
  precip1hMm: number | null;
}

/** CWA 用 -99、-999 之類表示缺值；非數字也當缺值 */
function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''));
  return Number.isFinite(n) && n > -90 ? n : null;
}

interface CwaStationRaw {
  StationId?: string;
  StationName?: string;
  ObsTime?: { DateTime?: string };
  GeoInfo?: { Coordinates?: { CoordinateName?: string; StationLatitude?: string; StationLongitude?: string }[] };
  WeatherElement?: {
    AirTemperature?: string;
    WindSpeed?: string;
    WindDirection?: string;
    GustInfo?: { PeakGustSpeed?: string };
  };
  RainfallElement?: { Past1hr?: { Precipitation?: string } };
}

function stationsOf(text: string, label: string): CwaStationRaw[] {
  let data: { success?: string; records?: { Station?: CwaStationRaw[] } };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new UpstreamError(`${label} 回應不是 JSON`);
  }
  if (String(data.success) !== 'true' || !Array.isArray(data.records?.Station)) {
    throw new UpstreamError(`${label} 回應格式不正確`);
  }
  return data.records.Station;
}

function coords(s: CwaStationRaw): { lat: number; lng: number } | null {
  const list = s.GeoInfo?.Coordinates ?? [];
  const c = list.find((x) => x.CoordinateName === 'WGS84') ?? null;
  if (!c) return null;
  const lat = Number(c.StationLatitude);
  const lng = Number(c.StationLongitude);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

/**
 * 合併氣象站（自動站、局屬站）與雨量站的觀測。同一站兩份都有時取觀測時間較新的；
 * 雨量站的過去 1 小時雨量依站號補上。
 */
export function parseCwaStations(weatherTexts: readonly string[], rainText: string | null): CwaStation[] {
  const byId = new Map<string, CwaStation>();
  for (const text of weatherTexts) {
    for (const s of stationsOf(text, '中央氣象署測站')) {
      const id = s.StationId ?? '';
      const c = coords(s);
      const obsAt = Date.parse(s.ObsTime?.DateTime ?? '');
      if (!id || !c || !Number.isFinite(obsAt)) continue;
      const w = s.WeatherElement ?? {};
      const speed = num(w.WindSpeed);
      let dir = num(w.WindDirection);
      // 無風時的風向沒有意義；990 之類的代碼表示風向不定
      if (dir !== null && (dir > 360 || speed === 0)) dir = null;
      const st: CwaStation = {
        id,
        name: s.StationName ?? id,
        lat: c.lat,
        lng: c.lng,
        obsAt,
        tempC: num(w.AirTemperature),
        windSpeedMps: speed,
        windFromDeg: dir,
        windGustMps: num(w.GustInfo?.PeakGustSpeed),
        precip1hMm: null,
      };
      const prev = byId.get(id);
      if (!prev || prev.obsAt < obsAt) byId.set(id, st);
    }
  }
  if (rainText) {
    for (const s of stationsOf(rainText, '中央氣象署雨量站')) {
      const id = s.StationId ?? '';
      const c = coords(s);
      const obsAt = Date.parse(s.ObsTime?.DateTime ?? '');
      if (!id || !c || !Number.isFinite(obsAt)) continue;
      const rain = num(s.RainfallElement?.Past1hr?.Precipitation);
      const prev = byId.get(id);
      if (prev) {
        prev.precip1hMm = rain;
      } else {
        byId.set(id, {
          id,
          name: s.StationName ?? id,
          lat: c.lat,
          lng: c.lng,
          obsAt,
          tempC: null,
          windSpeedMps: null,
          windFromDeg: null,
          windGustMps: null,
          precip1hMm: rain,
        });
      }
    }
  }
  return [...byId.values()];
}

const hasWeather = (s: CwaStation) => s.tempC !== null || s.windSpeedMps !== null;

function sortWeatherSamples(samples: WeatherSample[]): WeatherSample[] {
  return samples.sort(
    (a, b) => a.routeDistM - b.routeDistM || (a.kind === b.kind ? 0 : a.kind === 'forecast' ? -1 : 1),
  );
}

// ───────────────────────── 服務 ─────────────────────────

export interface WeatherDeps {
  fetchImpl?: FetchLike;
  now?: () => number;
  cwaApiKey?: string;
}

export interface WeatherResult {
  samples: WeatherSample[];
  sources: MapDataSourceStatus[];
}

export class WeatherService {
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly forecasts = new Map<string, { at: number; series: HourlySeries }>();
  private readonly forecastFlight = new InFlight<void>();
  private cwa: { at: number; stations: CwaStation[] } | null = null;
  private cwaError: { at: number; message: string } | null = null;
  private readonly cwaFlight = new InFlight<void>();
  stats = { openMeteoRequests: 0, cwaRequests: 0 };

  constructor(private readonly deps: WeatherDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  async along(points: readonly RoutePoint[], departAt: number): Promise<WeatherResult> {
    const [forecast, observation] = await Promise.all([this.forecastAlong(points, departAt), this.observationsAlong(points)]);
    return {
      samples: sortWeatherSamples([...forecast.samples, ...observation.samples]),
      sources: [forecast.status, observation.status],
    };
  }

  /** 只讀記憶體快取的天氣（不發任何外部請求）；沒有快取的點不會出現在 samples */
  alongCached(points: readonly RoutePoint[], departAt: number): WeatherResult {
    if (points.length < 2 || (this.forecasts.size === 0 && !this.cwa)) {
      return {
        samples: [],
        sources: [
          { source: 'open-meteo', state: 'error', fetchedAt: null, error: null },
          {
            source: 'cwa',
            state: this.deps.cwaApiKey ? 'error' : 'disabled',
            fetchedAt: null,
            error: null,
          },
        ],
      };
    }
    const now = this.now();
    const forecast =
      this.forecasts.size > 0
        ? this.buildForecastSamples(this.forecastSpots(points), points, departAt, null)
        : { samples: [] as WeatherSample[], status: { source: 'open-meteo' as const, state: 'error' as const, fetchedAt: null, error: null } };
    const observation = !this.deps.cwaApiKey
      ? { samples: [] as WeatherSample[], status: { source: 'cwa' as const, state: 'disabled' as const, fetchedAt: null, error: null } }
      : this.buildObservationSamples(points, now);
    return {
      samples: sortWeatherSamples([...forecast.samples, ...observation.samples]),
      sources: [forecast.status, observation.status],
    };
  }

  // ───────────── 預報 ─────────────

  private forecastSpots(points: readonly RoutePoint[]) {
    const total = points.at(-1)?.distM ?? 0;
    const every = Math.max(WEATHER_SAMPLE_EVERY_M, total / (MAX_SAMPLES - 1));
    return sampleAlongRoute(points, every);
  }

  private async forecastAlong(points: readonly RoutePoint[], departAt: number) {
    const spots = this.forecastSpots(points);
    const keyOf = (p: { lat: number; lng: number }) => `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;
    const now = this.now();
    const missing = [...new Set(spots.map(keyOf))].filter((k) => {
      const hit = this.forecasts.get(k);
      return !hit || now - hit.at >= FORECAST_TTL_MS;
    });
    let error: string | null = null;
    for (let i = 0; i < missing.length; i += LOCATIONS_PER_REQUEST) {
      const chunk = missing.slice(i, i + LOCATIONS_PER_REQUEST);
      try {
        await this.forecastFlight.run(chunk.join('|'), () => this.fetchForecasts(chunk));
      } catch (err) {
        error = err instanceof UpstreamError ? err.message : 'Open-Meteo 查詢失敗';
      }
    }
    return this.buildForecastSamples(spots, points, departAt, error);
  }

  private buildForecastSamples(
    spots: ReturnType<typeof sampleAlongRoute>,
    points: readonly RoutePoint[],
    departAt: number,
    fetchError: string | null,
  ) {
    const timeline = buildTimeline(points);
    const keyOf = (p: { lat: number; lng: number }) => `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;
    const samples: WeatherSample[] = [];
    let oldest: number | null = null;
    let outOfRange = 0;
    for (const s of spots) {
      const hit = this.forecasts.get(keyOf(s));
      if (!hit) continue;
      const arriveAt = departAt + timeAtDistance(timeline, s.routeDistM) * 1000;
      const i = pickHour(hit.series, arriveAt);
      if (i === null) {
        outOfRange++;
        continue;
      }
      oldest = oldest === null ? hit.at : Math.min(oldest, hit.at);
      const h = hit.series;
      samples.push({
        routeDistM: s.routeDistM,
        lat: s.lat,
        lng: s.lng,
        time: h.time[i]! * 1000,
        kind: 'forecast',
        tempC: h.temperature_2m[i] ?? null,
        windSpeedMps: h.wind_speed_10m[i] ?? null,
        windFromDeg: h.wind_direction_10m[i] ?? null,
        windGustMps: h.wind_gusts_10m[i] ?? null,
        precipMm: h.precipitation[i] ?? null,
        precipProbabilityPct: h.precipitation_probability[i] ?? null,
        provider: 'open-meteo',
        stationName: null,
        offRouteM: 0,
      });
    }
    let error = fetchError;
    if (!error && outOfRange > 0) {
      error = samples.length === 0 ? '出發時間不在預報範圍內（只有接下來 16 天的預報）' : '部分路段的抵達時間超出預報範圍';
    }
    const state: MapDataSourceStatus['state'] =
      samples.length === 0 && spots.length > 0 ? 'error' : error ? 'partial' : 'ok';
    return { samples, status: { source: 'open-meteo' as const, state, fetchedAt: oldest, error } };
  }

  private async fetchForecasts(keys: string[]): Promise<void> {
    const lats = keys.map((k) => k.split(',')[0]).join(',');
    const lngs = keys.map((k) => k.split(',')[1]).join(',');
    const params = new URLSearchParams({
      latitude: lats,
      longitude: lngs,
      hourly: HOURLY.join(','),
      wind_speed_unit: 'ms',
      timeformat: 'unixtime',
      timezone: 'GMT',
      past_days: '1',
      forecast_days: String(FORECAST_DAYS),
      cell_selection: 'nearest',
    });
    this.stats.openMeteoRequests++;
    const text = await downloadText(this.fetchImpl, `${OPEN_METEO_URL}?${params}`, {
      label: 'Open-Meteo',
      timeoutMs: 30_000,
      maxBytes: 20 * 1024 * 1024,
      init: { headers: { Accept: 'application/json' } },
    });
    const series = parseOpenMeteo(text);
    if (series.length !== keys.length) throw new UpstreamError('Open-Meteo 回傳的位置數量不對');
    const at = this.now();
    keys.forEach((k, i) => this.forecasts.set(k, { at, series: series[i]! }));
    while (this.forecasts.size > 3000) this.forecasts.delete(this.forecasts.keys().next().value as string);
  }

  // ───────────── 測站觀測 ─────────────

  private async observationsAlong(points: readonly RoutePoint[]) {
    if (!this.deps.cwaApiKey) {
      return { samples: [] as WeatherSample[], status: { source: 'cwa' as const, state: 'disabled' as const, fetchedAt: null, error: null } };
    }
    const now = this.now();
    if (!this.cwa || now - this.cwa.at >= CWA_TTL_MS) {
      // 失敗後 1 分鐘內不重試
      if (!this.cwaError || now - this.cwaError.at > 60_000) {
        await this.cwaFlight.run('cwa', async () => {
          try {
            this.cwa = { at: this.now(), stations: await this.fetchCwa() };
            this.cwaError = null;
          } catch (err) {
            this.cwaError = { at: this.now(), message: err instanceof UpstreamError ? err.message : '中央氣象署查詢失敗' };
          }
        });
      }
    }
    return this.buildObservationSamples(points, this.now());
  }

  private buildObservationSamples(points: readonly RoutePoint[], now: number) {
    const usable = this.cwa && now - this.cwa.at < CWA_MAX_STALE_MS ? this.cwa : null;
    if (!usable) {
      return {
        samples: [] as WeatherSample[],
        status: { source: 'cwa' as const, state: 'error' as const, fetchedAt: null, error: this.cwaError?.message ?? '中央氣象署查詢失敗' },
      };
    }
    const corridor = new RouteCorridor(points, 2000);
    const samples: WeatherSample[] = [];
    for (const st of usable.stations) {
      if (now - st.obsAt > OBSERVATION_MAX_AGE_MS) continue;
      const hit = corridor.locate(st, hasWeather(st) ? WEATHER_STATION_CORRIDOR_M : RAIN_ONLY_CORRIDOR_M);
      if (!hit) continue;
      if (!hasWeather(st) && st.precip1hMm === null) continue;
      samples.push({
        routeDistM: hit.routeDistM,
        lat: st.lat,
        lng: st.lng,
        time: st.obsAt,
        kind: 'observation',
        tempC: st.tempC,
        windSpeedMps: st.windSpeedMps,
        windFromDeg: st.windFromDeg,
        windGustMps: st.windGustMps,
        precipMm: st.precip1hMm,
        precipProbabilityPct: null,
        provider: 'cwa',
        stationName: st.name,
        offRouteM: hit.offRouteM,
      });
    }
    const stale = this.cwaError !== null;
    return {
      samples,
      status: {
        source: 'cwa' as const,
        state: stale ? ('partial' as const) : ('ok' as const),
        fetchedAt: usable.at,
        error: stale ? `${this.cwaError!.message}，顯示上一次取得的觀測` : null,
      },
    };
  }

  private async fetchCwa(): Promise<CwaStation[]> {
    const get = (dataset: string) => {
      this.stats.cwaRequests++;
      return downloadText(this.fetchImpl, `${CWA_BASE}/${dataset}?format=JSON`, {
        label: '中央氣象署',
        timeoutMs: 40_000,
        maxBytes: 20 * 1024 * 1024,
        init: { headers: { Authorization: this.deps.cwaApiKey!, Accept: 'application/json' } },
      });
    };
    const [auto, manned, rain] = await Promise.allSettled([get('O-A0001-001'), get('O-A0003-001'), get('O-A0002-001')]);
    const weatherTexts = [auto, manned].flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (weatherTexts.length === 0) {
      const reason = auto.status === 'rejected' ? auto.reason : null;
      throw reason instanceof UpstreamError ? reason : new UpstreamError('中央氣象署查詢失敗');
    }
    return parseCwaStations(weatherTexts, rain.status === 'fulfilled' ? rain.value : null);
  }
}
