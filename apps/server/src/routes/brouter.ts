/**
 * 自架 BRouter 的用戶端（由舊版 server/services/routing/brouterClient.js 轉成 TS）。
 *
 * 鐵則：失敗就丟 RoutingError，絕不產生直線或曲線的假路線。
 * 海拔來自 BRouter 的 SRTM 資料；個別缺值保持 null。
 */
import {
  haversineM,
  type BrouterSetupFile,
  type LatLng,
  type RoutingErrorCode,
  type RoutingProfile,
  type RuntimeMode,
} from '@cgel/shared';
import { config } from '../config.js';
import { downloadFailedMessage, downloadingMessage, engineOfflineMessage, readBrouterSetup } from './brouterSetup.js';

export const BROUTER_PROFILES: Record<RoutingProfile, string> = {
  fastbike: 'fastbike',
  fastbike_fewsignals_low: 'fastbike-fewsignals',
  fastbike_fewsignals: 'fastbike-fewsignals',
  fastbike_fewsignals_high: 'fastbike-fewsignals',
  trekking: 'trekking',
  moto: 'car-fast',
  hiking: 'hiking-mountain',
};

// Calibrated on four Taiwan routes with BRouter 1.7.10 and the offline OSM signal counts.
const SIGNAL_COST: Partial<Record<RoutingProfile, number>> = {
  fastbike_fewsignals_low: 150,
  fastbike_fewsignals: 200,
  fastbike_fewsignals_high: 300,
};

/** 圖釘與實際貼上道路的位置，容許的最大距離 */
export const MAX_SNAP_M = 300;
const DEFAULT_TIMEOUT_MS = 60_000;

export class RoutingError extends Error {
  constructor(
    public readonly code: RoutingErrorCode,
    message: string,
    public readonly detail = '',
  ) {
    super(message);
    this.name = 'RoutingError';
  }
}

/** 開發模式（終端機）的離線訊息；桌面程式與安裝包見 engineOfflineMessage() */
export const ENGINE_OFFLINE_MESSAGE = engineOfflineMessage('dev');
const TIMEOUT_MESSAGE = '路線計算逾時，請把兩根圖釘的距離縮短一些。';

export interface LegPoint {
  lat: number;
  lng: number;
  eleM: number | null;
}

export type LegRouter = (from: LatLng, to: LatLng, profile: RoutingProfile) => Promise<LegPoint[]>;

export function describeBrouterFailure(text: string): { code: RoutingErrorCode; message: string } {
  const t = text.trim();
  if (/from-position not mapped/i.test(t)) {
    return { code: 'from_not_on_road', message: '起點附近找不到可通行的道路，請把圖釘移到道路上。' };
  }
  if (/to-position not mapped/i.test(t)) {
    return { code: 'to_not_on_road', message: '終點附近找不到可通行的道路，請把圖釘移到道路上。' };
  }
  if (/via\d*-position not mapped/i.test(t)) {
    return { code: 'to_not_on_road', message: '途經點附近找不到可通行的道路，請把圖釘移到道路上。' };
  }
  if (/datafile .* not found|not found in segments/i.test(t)) {
    return { code: 'no_map_data', message: '這個區域沒有路網資料（目前只安裝了台灣）。' };
  }
  if (/no track found|target island/i.test(t)) {
    return { code: 'no_route', message: '這個模式下兩根圖釘之間沒有連通的道路，可以換模式或移動圖釘。' };
  }
  if (/timeout|timed out|operation killed/i.test(t)) {
    return { code: 'timeout', message: TIMEOUT_MESSAGE };
  }
  return { code: 'routing_failed', message: `路由引擎回報錯誤：${t.slice(0, 160) || '未知錯誤'}` };
}

/** 呼叫 BRouter 規劃一段路線，回傳沿道路的點（含 SRTM 海拔） */
export interface BrouterClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** 執行方式，決定連不上時的說明（預設 config.runtimeMode） */
  mode?: RuntimeMode;
  /** 安裝包的路網下載進度（預設讀 config.brouterSetupFile） */
  readSetup?: () => BrouterSetupFile | null;
}

/** 連不上引擎時：路網還在下載 → engine_downloading；下載失敗 → 叫使用者重試；否則依執行方式的離線說明 */
export function offlineError(mode: RuntimeMode, setup: BrouterSetupFile | null, detail = ''): RoutingError {
  if (setup?.kind === 'downloading') return new RoutingError('engine_downloading', downloadingMessage(setup.percent), detail);
  if (setup?.kind === 'download_failed') return new RoutingError('engine_offline', downloadFailedMessage(setup.message), detail);
  return new RoutingError('engine_offline', engineOfflineMessage(mode), detail);
}

export function createBrouterClient(options: BrouterClientOptions = {}): LegRouter {
  const baseUrl = (options.baseUrl ?? config.brouterUrl).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? fetch;
  const mode = options.mode ?? config.runtimeMode;
  const readSetup = options.readSetup ?? (() => readBrouterSetup(config.brouterSetupFile));

  return async (from, to, profile) => {
    const lonlats = `${from.lng},${from.lat}|${to.lng},${to.lat}`;
    const params = new URLSearchParams({ lonlats, profile: BROUTER_PROFILES[profile], alternativeidx: '0', format: 'geojson' });
    const cost = SIGNAL_COST[profile];
    if (cost !== undefined) params.set('profile:signal_cost', String(cost));
    const url = `${baseUrl}/brouter?${params}`;

    let res: Response;
    let text: string;
    try {
      res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      text = await res.text();
    } catch (err) {
      const e = err as { name?: string; message?: string; cause?: { code?: string } };
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new RoutingError('timeout', TIMEOUT_MESSAGE);
      throw offlineError(mode, readSetup(), String(e?.cause?.code ?? e?.message ?? ''));
    }

    let coords: unknown = null;
    if (res.ok) {
      try {
        const data = JSON.parse(text) as { features?: { geometry?: { coordinates?: unknown } }[] };
        coords = data.features?.[0]?.geometry?.coordinates;
      } catch {
        coords = null;
      }
    }
    if (!Array.isArray(coords) || coords.length < 2) {
      const f = describeBrouterFailure(text);
      throw new RoutingError(f.code, f.message, text.slice(0, 300));
    }

    const points: LegPoint[] = [];
    for (const c of coords as unknown[]) {
      if (!Array.isArray(c)) continue;
      const lng = Number(c[0]);
      const lat = Number(c[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const ele = c[2] == null ? NaN : Number(c[2]);
      points.push({ lat, lng, eleM: Number.isFinite(ele) ? ele : null });
    }
    if (points.length < 2) throw new RoutingError('routing_failed', '路由引擎回傳的路線沒有座標。');

    // 圖釘離道路太遠時，BRouter 會把它貼到很遠的地方；視為失敗
    const fromGap = haversineM(from, points[0] as LegPoint);
    const toGap = haversineM(to, points[points.length - 1] as LegPoint);
    if (fromGap > MAX_SNAP_M) {
      throw new RoutingError(
        'from_not_on_road',
        `起點離最近的道路約 ${Math.round(fromGap)} m，超過 ${MAX_SNAP_M} m。請把圖釘移到道路上。`,
      );
    }
    if (toGap > MAX_SNAP_M) {
      throw new RoutingError(
        'to_not_on_road',
        `圖釘離最近的道路約 ${Math.round(toGap)} m，超過 ${MAX_SNAP_M} m。請把圖釘移到道路上。`,
      );
    }
    return points;
  };
}
