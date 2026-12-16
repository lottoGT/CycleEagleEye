import type { RawPoint } from '@cgel/shared';
import type { FetchLike } from '../mapdata/http.js';
import type { StravaAuth, StravaStore } from './store.js';

/** Strava 預告 2027-01-04 起 API 網址會改為 https://api-v3.strava.com；改這裡即可 */
export const STRAVA_OAUTH_BASE = 'https://www.strava.com';
export const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
/** 只要讀路線：read_all 才看得到私人路線 */
export const STRAVA_SCOPE = 'read_all';
const REQUEST_TIMEOUT_MS = 20_000;

export type StravaErrorCode =
  | 'strava_not_connected'
  | 'strava_forbidden'
  | 'strava_rate_limited'
  | 'strava_not_found'
  | 'strava_unavailable';

export class StravaError extends Error {
  constructor(
    public readonly code: StravaErrorCode,
    message: string,
    public readonly status: 401 | 403 | 404 | 429 | 502,
  ) {
    super(message);
    this.name = 'StravaError';
  }
}

export interface StravaCredentials {
  clientId: string;
  clientSecret: string;
}

export interface StravaClientOptions {
  creds: StravaCredentials;
  store: StravaStore;
  fetchImpl: FetchLike;
  clock: () => number;
  oauthBase?: string;
  apiBase?: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_at?: number;
  scope?: string;
  athlete?: { id?: number; firstname?: string; lastname?: string; username?: string };
}

export interface StravaRouteRaw {
  id_str?: string;
  id?: number;
  name?: string;
  distance?: number;
  elevation_gain?: number;
  type?: number;
  private?: boolean;
  updated_at?: string;
  timestamp?: number;
}

export class StravaClient {
  private readonly oauthBase: string;
  private readonly apiBase: string;
  /** 同時多個請求只換一次 token（refresh token 換過舊的就失效） */
  private refreshing: Promise<StravaAuth> | null = null;

  constructor(private readonly o: StravaClientOptions) {
    this.oauthBase = o.oauthBase ?? STRAVA_OAUTH_BASE;
    this.apiBase = o.apiBase ?? STRAVA_API_BASE;
  }

  authorizeUrl(redirectUri: string, state: string): string {
    const q = new URLSearchParams({
      client_id: this.o.creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: STRAVA_SCOPE,
      state,
    });
    return `${this.oauthBase}/oauth/authorize?${q}`;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.o.fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new StravaError('strava_unavailable', '連不上 Strava，請稍後再試。', 502);
    }
  }

  private async tokenRequest(params: Record<string, string>): Promise<{ res: Response; json: TokenResponse }> {
    const res = await this.send(`${this.oauthBase}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        client_id: this.o.creds.clientId,
        client_secret: this.o.creds.clientSecret,
        ...params,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as TokenResponse;
    return { res, json };
  }

  /** 用授權碼換 token 並存起來。grantedScope 是 callback 網址上的 scope（使用者可以取消勾選） */
  async exchangeCode(code: string, redirectUri: string, grantedScope: string | null): Promise<StravaAuth> {
    const { res, json } = await this.tokenRequest({ code, grant_type: 'authorization_code' });
    if (!res.ok || !json.access_token || !json.refresh_token || typeof json.expires_at !== 'number') {
      throw new StravaError(
        res.status >= 500 || res.status === 429 ? 'strava_unavailable' : 'strava_forbidden',
        `Strava 拒絕了授權（${res.status}）。授權碼只能用一次，請重新按「連結 Strava」。`,
        res.status >= 500 || res.status === 429 ? 502 : 403,
      );
    }
    const scope = json.scope ?? grantedScope;
    const a = json.athlete;
    const name = [a?.firstname, a?.lastname].filter(Boolean).join(' ').trim() || a?.username || null;
    const auth: StravaAuth = {
      athleteId: String(a?.id ?? ''),
      athleteName: name,
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: json.expires_at,
      scope: scope ?? null,
      redirectUri,
    };
    if (!auth.athleteId) throw new StravaError('strava_unavailable', 'Strava 沒有回傳帳號資料。', 502);
    this.o.store.saveAuth(auth, this.o.clock());
    return auth;
  }

  /** 取得有效的 auth；快過期（一小時內）就換新的 token 並存回 */
  private async validAuth(force = false): Promise<StravaAuth> {
    const auth = this.o.store.getAuth();
    if (!auth) throw new StravaError('strava_not_connected', '還沒有連結 Strava。', 401);
    if (!force && auth.expiresAt * 1000 - this.o.clock() > 60_000) return auth;
    this.refreshing ??= this.refresh(auth).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refresh(auth: StravaAuth): Promise<StravaAuth> {
    const { res, json } = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: auth.refreshToken });
    if (res.status === 400 || res.status === 401) {
      // 使用者在 Strava 撤銷了授權：留著壞掉的 token 沒有意義
      this.o.store.clearAuth();
      throw new StravaError('strava_not_connected', 'Strava 授權已失效，請重新連結。', 401);
    }
    if (!res.ok || !json.access_token || !json.refresh_token || typeof json.expires_at !== 'number') {
      throw new StravaError('strava_unavailable', `Strava 換新 token 失敗（${res.status}）。`, 502);
    }
    const next: StravaAuth = {
      ...auth,
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: json.expires_at,
      scope: json.scope ?? auth.scope,
    };
    this.o.store.saveAuth(next, this.o.clock());
    return next;
  }

  /** 帶 token 的 GET；401 時強制換一次 token 再試 */
  private async apiGet(path: string): Promise<Response> {
    let auth = await this.validAuth();
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(`${this.apiBase}${path}`, {
        headers: { authorization: `Bearer ${auth.accessToken}`, accept: '*/*' },
      });
      if (res.status === 401 && attempt === 0) {
        auth = await this.validAuth(true);
        continue;
      }
      if (res.ok) return res;
      throw this.mapApiError(res.status);
    }
  }

  private mapApiError(status: number): StravaError {
    if (status === 401) return new StravaError('strava_not_connected', 'Strava 授權已失效，請重新連結。', 401);
    if (status === 403) {
      return new StravaError('strava_forbidden', 'Strava 不允許讀取這項資料。授權時請勾選「查看你的私人路線」，必要時重新連結。', 403);
    }
    if (status === 404) return new StravaError('strava_not_found', '在 Strava 找不到這條路線（可能已被刪除或不是你的）。', 404);
    if (status === 429) return new StravaError('strava_rate_limited', 'Strava 的 API 次數用完了（每 15 分鐘與每日都有上限），請稍後再試。', 429);
    return new StravaError('strava_unavailable', `Strava 回應錯誤（${status}），請稍後再試。`, 502);
  }

  /** 全部路線，最多 maxPages 頁（每頁 100 條） */
  async listRoutes(maxPages = 5): Promise<StravaRouteRaw[]> {
    const auth = await this.validAuth();
    const out: StravaRouteRaw[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const res = await this.apiGet(`/athletes/${auth.athleteId}/routes?per_page=100&page=${page}`);
      const batch = (await res.json().catch(() => null)) as StravaRouteRaw[] | null;
      if (!Array.isArray(batch)) throw new StravaError('strava_unavailable', 'Strava 回傳的路線清單格式不對。', 502);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out;
  }

  async exportGpx(routeId: string): Promise<Uint8Array> {
    const res = await this.apiGet(`/routes/${routeId}/export_gpx`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** GPX 匯出端點對部分路線會 404；用路線 stream 組出點。海拔沒有就是 null */
  async routeStreamPoints(routeId: string): Promise<{ name: string | null; points: RawPoint[] }> {
    const res = await this.apiGet(`/routes/${routeId}/streams`);
    const streams = (await res.json().catch(() => null)) as { type?: string; data?: unknown[] }[] | null;
    if (!Array.isArray(streams)) throw new StravaError('strava_unavailable', 'Strava 回傳的路線資料格式不對。', 502);
    const latlng = streams.find((s) => s.type === 'latlng')?.data as [number, number][] | undefined;
    const alt = streams.find((s) => s.type === 'altitude')?.data as number[] | undefined;
    if (!latlng?.length) throw new StravaError('strava_not_found', 'Strava 沒有提供這條路線的軌跡。', 404);
    const points = latlng.map(([lat, lng], i) => {
      const e = alt?.[i];
      return { lat, lng, eleM: typeof e === 'number' && Number.isFinite(e) ? e : null };
    });
    return { name: null, points };
  }

  /** 通知 Strava 撤銷授權。盡力而為：失敗不影響本機中斷連線 */
  async deauthorize(): Promise<void> {
    try {
      const auth = await this.validAuth();
      await this.send(`${this.oauthBase}/oauth/deauthorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ access_token: auth.accessToken }),
      });
    } catch {
      /* 已經失效或連不上，略過 */
    }
  }
}
