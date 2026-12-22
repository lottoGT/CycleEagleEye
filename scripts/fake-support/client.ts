import { readFileSync } from 'node:fs';
import {
  API, RoomSnapshot, SupportInvite, SupportJoinResponse,
  type SupportJoinRequest, type SupportNameRequest, type SupportSharingRequest,
} from '@cgel/shared';
import { parseHostCookie, RequestError } from '../fake-rider/client.js';

const KNOT_MPS = 0.514444;

export interface TraccarFix {
  lat: number;
  lng: number;
  ts: number;
  speedMps: number;
  headingDeg: number;
  accuracyM?: number;
}

export interface TraccarAck {
  ok: boolean;
  accepted: number;
  reason?: string;
  message?: string;
}

const KNOWN_CODES = [
  'ride_ended', 'link_expired', 'unauthorized', 'event_not_found', 'support_not_found',
  'support_full', 'offline', 'stale', 'unknown_device', 'rate_limited',
  'invalid_passcode', 'login_disabled', 'too_many_attempts', 'bad_request',
];

export function traccarForm(trackerId: string, fix: TraccarFix): URLSearchParams {
  return new URLSearchParams({
    id: trackerId,
    lat: String(fix.lat),
    lon: String(fix.lng),
    timestamp: String(fix.ts / 1000),
    speed: String(Math.max(0, fix.speedMps) / KNOT_MPS),
    bearing: String(Math.round(((fix.headingDeg % 360) + 360) % 360)),
    accuracy: String(fix.accuracyM ?? 8),
  });
}

export class SupportClient {
  constructor(readonly origin: string, private fetcher = fetch) {}

  private async send(
    path: string,
    method = 'GET',
    body?: unknown,
    bearer?: string,
    cookie?: string,
  ): Promise<Response> {
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin) throw new Error('請求目的地與伺服器來源不同');
    const headers = new Headers();
    if (bearer) headers.set('authorization', `Bearer ${bearer}`);
    if (cookie) headers.set('cookie', cookie);
    if (body !== undefined && !(body instanceof URLSearchParams)) {
      headers.set('content-type', 'application/json');
    }
    const response = await this.fetcher(url, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body: body instanceof URLSearchParams ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const code = error?.error?.code;
      throw new RequestError(response.status, KNOWN_CODES.includes(code) ? code : 'request_failed');
    }
    return response;
  }

  async request(path: string, method = 'GET', body?: unknown, bearer?: string, cookie?: string): Promise<unknown> {
    const response = await this.send(path, method, body, bearer, cookie);
    return response.status === 204 ? undefined : response.json();
  }

  async join(inviteToken: string): Promise<SupportJoinResponse> {
    const body: SupportJoinRequest = { inviteToken };
    return SupportJoinResponse.parse(await this.request(API.supportJoin, 'POST', body));
  }

  async setSharing(supportToken: string, sharing: boolean): Promise<void> {
    const body: SupportSharingRequest = { sharing };
    await this.request(API.supportSharing, 'POST', body, supportToken);
  }

  async sendTraccar(trackerId: string, fix: TraccarFix): Promise<TraccarAck> {
    const form = traccarForm(trackerId, fix);
    const data = await this.request(API.traccar, 'POST', form) as TraccarAck;
    return {
      ok: Boolean(data?.ok),
      accepted: typeof data?.accepted === 'number' ? data.accepted : 0,
      ...(typeof data?.reason === 'string' ? { reason: data.reason } : {}),
      ...(typeof data?.message === 'string' ? { message: data.message } : {}),
    };
  }

  async snapshot(eventId: string, hostCookie: string): Promise<RoomSnapshot> {
    return RoomSnapshot.parse(await this.request(API.snapshot(eventId), 'GET', undefined, undefined, hostCookie));
  }

  async listVehicles(eventId: string, hostCookie: string): Promise<SupportInvite[]> {
    const raw = await this.request(API.supportVehicles(eventId), 'GET', undefined, undefined, hostCookie);
    return SupportInvite.array().parse(raw);
  }

  async createVehicle(eventId: string, name: string, hostCookie: string): Promise<SupportInvite> {
    const body: SupportNameRequest = { name };
    return SupportInvite.parse(await this.request(API.supportVehicles(eventId), 'POST', body, undefined, hostCookie));
  }

  async ensureInviteToken(eventId: string, name: string, hostCookie: string): Promise<string> {
    const existing = await this.listVehicles(eventId, hostCookie);
    const matched = existing.find(v => v.name === name);
    if (matched) return matched.inviteToken;
    const created = await this.createVehicle(eventId, name, hostCookie);
    return created.inviteToken;
  }

  async loginHost(passcode: string): Promise<string> {
    const response = await this.send(API.login, 'POST', { passcode });
    const setCookies = response.headers.getSetCookie?.() ??
      (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')!] : []);
    for (const raw of setCookies) {
      const parsed = parseHostCookie(raw);
      if (parsed) return parsed;
    }
    throw new Error('主辦人登入未取得 session cookie');
  }
}

export async function resolveSupportHostCookie(
  client: SupportClient,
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
