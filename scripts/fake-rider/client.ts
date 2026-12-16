import { readFileSync } from 'node:fs';
import {
  API, EventByTokenResponse, JoinEventResponse, LETTER_AVATAR_ID, TelemetryBatchResponse,
  type JoinEventRequest, type TelemetryBatchRequest, type TelemetryReport,
} from '@cgel/shared';

export function parseInvite(raw: string) {
  const url = URL.parse(raw);
  const match = url?.pathname.match(/^\/join\/([\w-]+)\/?$/);
  if (!url || !match || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('請提供完整的車手邀請連結（/join/…）');
  }
  return { origin: url.origin, token: match[1]! };
}

/** 從 cookie 檔（含 curl Netscape 格式）、Set-Cookie 或 key=value 字串擷取 cgel_host cookie。 */
export function parseHostCookie(raw: string): string | null {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const netscape = trimmed.split('\t');
    if (netscape.length >= 7 && netscape[5]?.trim() === 'cgel_host' && netscape[6]?.trim()) {
      return `cgel_host=${netscape[6].trim()}`;
    }
    if (trimmed.startsWith('#')) continue;
    const kv = /(?:^|[;\s])cgel_host=([^;\s]+)/.exec(trimmed);
    if (kv?.[1]) return `cgel_host=${kv[1]}`;
    if (!/[=\s;]/.test(trimmed)) return `cgel_host=${trimmed}`;
  }
  return null;
}

// Never include URLs, response bodies, credentials or filesystem paths in diagnostics.
export class RequestError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`HTTP ${status}（${code}）`);
  }
}

export class RiderClient {
  constructor(readonly invite: ReturnType<typeof parseInvite>, private fetcher = fetch) {}

  private async send(path: string, method = 'GET', body?: unknown, bearer?: string, cookie?: string): Promise<Response> {
    const url = new URL(path, this.invite.origin);
    if (url.origin !== this.invite.origin) throw new Error('請求目的地與邀請來源不同');
    const headers = new Headers();
    if (bearer) headers.set('authorization', `Bearer ${bearer}`);
    if (cookie) headers.set('cookie', cookie);
    if (body !== undefined && !(body instanceof URLSearchParams)) headers.set('content-type', 'application/json');
    const response = await this.fetcher(url, {
      method, headers, redirect: 'error', signal: AbortSignal.timeout(8000),
      body: body instanceof URLSearchParams ? body : JSON.stringify(body),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const code = error?.error?.code;
      const known = ['ride_ended', 'rider_finished', 'ride_not_live', 'link_expired', 'unauthorized',
        'event_not_found', 'route_not_found', 'name_taken', 'link_not_found', 'unknown_device', 'rate_limited',
        'invalid_passcode', 'login_disabled', 'too_many_attempts', 'invalid_leader', 'bad_request'];
      throw new RequestError(response.status, known.includes(code) ? code : 'request_failed');
    }
    return response;
  }

  async request(path: string, method = 'GET', body?: unknown, bearer?: string, cookie?: string): Promise<unknown> {
    const response = await this.send(path, method, body, bearer, cookie);
    return response.status === 204 ? undefined : response.json();
  }

  async event() {
    const info = EventByTokenResponse.parse(await this.request(API.eventByToken(this.invite.token)));
    if (info.role !== 'rider') throw new Error('需要車手邀請連結');
    return info.event;
  }

  async join(eventId: string, name: string, shareMetrics: boolean) {
    const body: JoinEventRequest = { inviteToken: this.invite.token, name, shareMetrics, avatarId: LETTER_AVATAR_ID, acceptedRules: true };
    return JoinEventResponse.parse(await this.request(API.joinEvent(eventId), 'POST', body));
  }

  async upload(eventId: string, bearer: string, reports: TelemetryReport[]) {
    const body: TelemetryBatchRequest = { reports };
    return TelemetryBatchResponse.parse(await this.request(API.telemetry(eventId), 'POST', body, bearer));
  }

  async loginHost(passcode: string): Promise<string> {
    const response = await this.send(API.login, 'POST', { passcode });
    const setCookies = response.headers.getSetCookie?.() ?? (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')!] : []);
    for (const raw of setCookies) {
      const parsed = parseHostCookie(raw);
      if (parsed) return parsed;
    }
    throw new Error('主辦人登入未取得 session cookie');
  }

  async setLeader(eventId: string, riderId: string, cookie: string): Promise<void> {
    await this.request(API.event(eventId), 'PATCH', { leaderRiderId: riderId }, undefined, cookie);
  }
}

export async function resolveHostCookie(
  client: RiderClient,
  opts: { hostCookieFile?: string },
  env: Record<string, string | undefined> = process.env,
): Promise<string | null> {
  const cookieFile = opts.hostCookieFile ?? env.HOST_COOKIE_FILE?.trim();
  if (cookieFile) {
    let raw: string;
    try { raw = readFileSync(cookieFile, 'utf8'); }
    catch { throw new Error('無法讀取主辦人 cookie 檔'); }
    const parsed = parseHostCookie(raw);
    if (!parsed) throw new Error('主辦人 cookie 檔格式無效或找不到 cgel_host');
    return parsed;
  }
  const envCookie = env.HOST_COOKIE?.trim();
  if (envCookie) {
    const parsed = parseHostCookie(envCookie);
    if (!parsed) throw new Error('環境變數 HOST_COOKIE 格式無效');
    return parsed;
  }
  const passcode = env.ADMIN_PASSCODE?.trim();
  if (passcode) {
    return client.loginHost(passcode);
  }
  return null;
}
