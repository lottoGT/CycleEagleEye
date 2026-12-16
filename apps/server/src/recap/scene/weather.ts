/**
 * 活動中的天氣快照（存進 SQLite）與四種影片天氣的對應。
 *
 * 快照時機：活動開始後 SNAPSHOT_AFTER_START_MS、以及活動中點，各取一次沿線天氣（mapdata 的 weather，
 * 以活動開始時間為出發時間，每筆是「騎到那裡時」的預報；有 CWA 金鑰時另含測站觀測）。
 * 取不到（來源失敗、沒有樣本）就不存，影片的 weather 為 null，不造假。
 *
 * 對應規則（門檻是常數，數字依 Open-Meteo 的單位：降雨 mm/h、機率 %、風速 m/s）：
 *   rain   ：任一筆降雨 ≥ RAIN_MM，或平均降雨機率 ≥ RAIN_PROB_MEAN_PCT
 *   windy  ：平均風速 ≥ WIND_MEAN_MPS，或任一筆陣風 ≥ WIND_GUST_MPS
 *   cloudy ：平均降雨機率 ≥ CLOUDY_PROB_MEAN_PCT，或任一筆降雨 > 0
 *            （沿線資料沒有雲量欄位，用降雨機率當「多雲或陰」的代理指標；見任務卡待確認事項）
 *   sunny  ：其他
 * 兩次快照取較嚴重的（rain > windy > cloudy > sunny）。
 */
import type { DatabaseSync } from 'node:sqlite';
import type { RecapWeatherKind, RecapWeatherSnapshot, WeatherSample } from '@cgel/shared';
import { migrate } from '../../db.js';

export const SNAPSHOT_AFTER_START_MS = 10 * 60_000;
/** 取不到時，同一個時段至少隔這麼久才再試 */
export const SNAPSHOT_RETRY_MS = 5 * 60_000;

export const WEATHER_RAIN_MM = 0.5;
export const WEATHER_RAIN_PROB_MEAN_PCT = 60;
export const WEATHER_WIND_MEAN_MPS = 7;
export const WEATHER_WIND_GUST_MPS = 15;
export const WEATHER_CLOUDY_PROB_MEAN_PCT = 30;

export type SnapshotSlot = 'start' | 'mid';

const SEVERITY: Record<RecapWeatherKind, number> = { sunny: 0, cloudy: 1, windy: 2, rain: 3 };

const nums = (xs: readonly (number | null | undefined)[]): number[] => xs.filter((v): v is number => typeof v === 'number');
const mean = (xs: number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);

/** 沿線天氣樣本 → 四種天氣；沒有任何可用數值回 null（不猜） */
export function weatherKindOf(samples: readonly WeatherSample[]): RecapWeatherKind | null {
  const precip = nums(samples.map((s) => s.precipMm));
  const prob = nums(samples.map((s) => s.precipProbabilityPct));
  const wind = nums(samples.map((s) => s.windSpeedMps));
  const gust = nums(samples.map((s) => s.windGustMps));
  if (precip.length + prob.length + wind.length + gust.length === 0) return null;
  const probMean = mean(prob);
  const windMean = mean(wind);
  if (Math.max(0, ...precip) >= WEATHER_RAIN_MM || (probMean !== null && probMean >= WEATHER_RAIN_PROB_MEAN_PCT)) return 'rain';
  if ((windMean !== null && windMean >= WEATHER_WIND_MEAN_MPS) || Math.max(0, ...gust) >= WEATHER_WIND_GUST_MPS) return 'windy';
  if ((probMean !== null && probMean >= WEATHER_CLOUDY_PROB_MEAN_PCT) || Math.max(0, ...precip) > 0) return 'cloudy';
  return 'sunny';
}

const PROVIDER_NAMES: Record<WeatherSample['provider'], string> = { 'open-meteo': 'Open-Meteo', cwa: '中央氣象署' };

/** 版權文字：用到哪些來源就列哪些 */
export function weatherAttribution(samples: readonly WeatherSample[]): string {
  const used = [...new Set(samples.map((s) => s.provider))].map((p) => PROVIDER_NAMES[p]);
  return `天氣資料：${used.join('、')}`;
}

/** 活動進行中，某個時段此刻該不該取快照 */
export function dueSlots(event: { startsAt: number; endsAt: number }, now: number): SnapshotSlot[] {
  if (now >= event.endsAt) return [];
  const slots: SnapshotSlot[] = [];
  if (now >= event.startsAt + SNAPSHOT_AFTER_START_MS) slots.push('start');
  if (now >= event.startsAt + (event.endsAt - event.startsAt) / 2) slots.push('mid');
  return slots;
}

const MIGRATION_001 = `
CREATE TABLE recap_weather (
  event_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  attribution TEXT NOT NULL,
  PRIMARY KEY (event_id, slot)
);
`;

export class WeatherSnapshotStore {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, 'recap/scene/001_weather', MIGRATION_001);
  }

  has(eventId: string, slot: SnapshotSlot): boolean {
    return this.db.prepare('SELECT 1 FROM recap_weather WHERE event_id = ? AND slot = ?').get(eventId, slot) !== undefined;
  }

  save(eventId: string, slot: SnapshotSlot, snap: RecapWeatherSnapshot): void {
    this.db
      .prepare('INSERT OR REPLACE INTO recap_weather (event_id, slot, captured_at, kind, attribution) VALUES (?, ?, ?, ?, ?)')
      .run(eventId, slot, snap.capturedAt, snap.kind, snap.attribution);
  }

  list(eventId: string): RecapWeatherSnapshot[] {
    return (
      this.db.prepare('SELECT captured_at, kind, attribution FROM recap_weather WHERE event_id = ? ORDER BY captured_at').all(eventId) as {
        captured_at: number;
        kind: RecapWeatherKind;
        attribution: string;
      }[]
    ).map((r) => ({ kind: r.kind, capturedAt: r.captured_at, attribution: r.attribution }));
  }

  deleteEvent(eventId: string): void {
    this.db.prepare('DELETE FROM recap_weather WHERE event_id = ?').run(eventId);
  }

  /** 整場的天氣：所有快照取較嚴重的（同樣嚴重取較晚的）；沒有快照為 null */
  resolve(eventId: string): RecapWeatherSnapshot | null {
    let best: RecapWeatherSnapshot | null = null;
    for (const s of this.list(eventId)) {
      if (!best || SEVERITY[s.kind] >= SEVERITY[best.kind]) best = s;
    }
    return best;
  }
}
