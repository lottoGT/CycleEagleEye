import type { Context } from 'hono';
import { API, type TrackerInfoResponse } from '@cgel/shared';

/** Traccar Client 的建議設定（依 SDK 原始碼：accuracy=highest 會被強制成每個定位點都送，太耗電） */
export const RECOMMENDED_SETTINGS = {
  accuracy: 'high',
  interval: '5',
  distance: '0',
  angle: '30',
  buffer: 'true',
  stop_detection: 'false',
} as const;

/** 請求的對外網址（Tailscale Funnel / 反向代理會帶 X-Forwarded-*） */
function publicOrigin(c: Context): string {
  const u = new URL(c.req.url);
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || u.protocol.replace(':', '');
  const host = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host') || u.host;
  return `${proto}://${host}`;
}

export function trackerSettings(c: Context, trackerId: string): TrackerInfoResponse {
  const serverUrl = `${publicOrigin(c)}${API.traccar}`;
  const params = new URLSearchParams({ url: serverUrl, id: trackerId, ...RECOMMENDED_SETTINGS });
  // Traccar Client 註冊的自訂 scheme；非 http 網址從 url 參數取伺服器網址（configuration_service.dart）
  const setupUrl = `org.traccar.client://config?${params.toString()}`;
  return { trackerId, serverUrl, setupUrl };
}
