/**
 * Traccar Client（OsmAnd 協定）請求解析。純函式，不碰資料庫。
 * 實際格式見任務 T-20261122-02 的查證：SDK 送 POST application/x-www-form-urlencoded，
 * 但 OsmAnd 協定也允許 GET 查詢字串與 JSON，三種都接。
 */
import type { TelemetryReport } from '@cgel/shared';

const KNOT_MPS = 0.514444;

export type ParsedTraccar =
  | { ok: true; id: string; report: TelemetryReport | null; alarm: string | null }
  | { ok: false; message: string };

function num(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** 秒、毫秒（含小數）或 ISO 8601 → 毫秒；看不懂回 undefined */
export function parseTimestamp(v: unknown): number | undefined {
  const n = num(v);
  if (n !== undefined) {
    if (n <= 0) return undefined;
    // 1e11 秒是西元 5138 年，1e11 毫秒是 1973 年，以此區分秒與毫秒
    return Math.round(n < 1e11 ? n * 1000 : n);
  }
  if (typeof v === 'string' && v.trim() !== '') {
    const t = Date.parse(v.trim());
    return Number.isNaN(t) ? undefined : t;
  }
  return undefined;
}

function pick(p: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (p[k] !== undefined && p[k] !== '') return p[k];
  return undefined;
}

/** 把 body（form 或 JSON）併進 query；body 的值優先 */
export function mergeParams(query: Record<string, string>, body: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { ...query };
  if (body && typeof body === 'object' && !Array.isArray(body)) Object.assign(out, body);
  return out;
}

/**
 * @param nowMs 請求沒帶時間戳時用的接收時間
 * 沒有 lat/lon（Traccar 的心跳或純警報）時 report 為 null；只有其中一個或超出範圍是錯誤。
 */
export function parseTraccarParams(p: Record<string, unknown>, nowMs: number): ParsedTraccar {
  const idRaw = pick(p, 'id', 'deviceid');
  const id = typeof idRaw === 'string' || typeof idRaw === 'number' ? String(idRaw).trim() : '';
  if (!id) return { ok: false, message: '缺少 id（裝置識別碼）' };

  const alarmRaw = pick(p, 'alarm');
  const alarm = typeof alarmRaw === 'string' ? alarmRaw : null;

  const lat = num(pick(p, 'lat', 'latitude'));
  const lng = num(pick(p, 'lon', 'lng', 'longitude'));
  if (lat === undefined && lng === undefined) return { ok: true, id, report: null, alarm };
  if (lat === undefined || lng === undefined) return { ok: false, message: 'lat 與 lon 必須同時提供' };
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return { ok: false, message: 'lat／lon 超出範圍' };

  const speedKnots = num(pick(p, 'speed'));
  const bearing = num(pick(p, 'bearing', 'heading'));
  const altitude = num(pick(p, 'altitude'));
  const accuracy = num(pick(p, 'accuracy'));
  const hasTs = pick(p, 'timestamp', 'time') !== undefined;
  const ts = parseTimestamp(pick(p, 'timestamp', 'time'));
  if (hasTs && ts === undefined) return { ok: false, message: 'timestamp 格式無法辨識' };

  // 沒有的欄位就不填；超出範圍的可選欄位視為沒有，不拿來頂替
  const report: TelemetryReport = {
    ts: ts ?? nowMs,
    lat,
    lng,
    source: 'phone',
    ...(altitude !== undefined ? { eleM: altitude } : {}),
    ...(speedKnots !== undefined && speedKnots >= 0 ? { speedMps: speedKnots * KNOT_MPS } : {}),
    ...(bearing !== undefined && bearing >= 0 && bearing <= 360 ? { headingDeg: bearing } : {}),
    ...(accuracy !== undefined && accuracy >= 0 ? { accuracyM: accuracy } : {}),
  };
  return { ok: true, id, report, alarm };
}
