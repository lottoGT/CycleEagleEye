/**
 * Strava 匯入：只讀取主辦人自己的路線並匯入，不上傳、不同步任何東西到 Strava。
 * OAuth 授權碼流程；token 只存在伺服器的 SQLite。全部路由都需要主辦人。
 */
import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { Hono } from 'hono';
import {
  API,
  buildRoutePoints,
  parseRouteFile,
  RouteFileError,
  type Route,
  type StravaRouteSummary,
  type StravaRoutesResponse,
  type StravaStatus,
} from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import { config } from '../config.js';
import { apiError, pathParam } from '../errors.js';
import type { FetchLike } from '../mapdata/http.js';
import { cleanRouteElevation, type RouteElevationCleaner } from '../routes/elevation.js';
import type { RouteStore } from '../routes/store.js';
import { StravaClient, StravaError, STRAVA_SCOPE, type StravaCredentials, type StravaRouteRaw } from './client.js';
import type { StravaStore } from './store.js';

const STATE_TTL_MS = 10 * 60_000;
const LIST_TTL_MS = 5 * 60_000;
/** 匯入完成後導回的前端頁面 */
export const STRAVA_PAGE = '/routes/strava';

export interface StravaDeps {
  store: StravaStore;
  routeStore: RouteStore;
  /** null = 沒設金鑰，功能整個關閉 */
  creds: StravaCredentials | null;
  fetchImpl?: FetchLike;
  clock?: () => number;
  oauthBase?: string;
  apiBase?: string;
  cleanElevation?: RouteElevationCleaner;
}

/** 以請求的來源組出 callback 網址（localhost、區網或 Tailscale Funnel） */
export function callbackUrlFor(c: Context): string {
  const u = new URL(c.req.url);
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || u.protocol.replace(':', '');
  const host = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host') || u.host;
  return `${proto}://${host}${API.stravaCallback}`;
}

function toSummary(r: StravaRouteRaw, imported: Map<string, string>): StravaRouteSummary | null {
  const id = r.id_str ?? (typeof r.id === 'number' ? String(r.id) : '');
  if (!id) return null;
  const updated = r.updated_at ? Date.parse(r.updated_at) : typeof r.timestamp === 'number' ? r.timestamp * 1000 : NaN;
  return {
    id,
    name: r.name?.trim() || `Strava 路線 ${id}`,
    distanceM: typeof r.distance === 'number' ? r.distance : 0,
    elevationGainM: typeof r.elevation_gain === 'number' ? r.elevation_gain : null,
    kind: r.type === 1 ? 'ride' : r.type === 2 ? 'run' : 'other',
    private: r.private === true,
    updatedAt: Number.isFinite(updated) ? updated : null,
    importedRouteId: imported.get(id) ?? null,
  };
}

export function stravaRoutes(deps: StravaDeps) {
  const clock = deps.clock ?? Date.now;
  const cleanElevation = deps.cleanElevation ?? cleanRouteElevation;
  const { store, routeStore } = deps;
  const client = deps.creds
    ? new StravaClient({
        creds: deps.creds,
        store,
        fetchImpl: deps.fetchImpl ?? fetch,
        clock,
        oauthBase: deps.oauthBase,
        apiBase: deps.apiBase,
      })
    : null;
  const states = new Map<string, { expiresAt: number; redirectUri: string }>();
  let listCache: { athleteId: string; at: number; routes: StravaRouteRaw[] } | null = null;
  let listInflight: Promise<StravaRouteRaw[]> | null = null;

  const app = new Hono();
  app.use('/api/strava/*', requireHost);

  const needClient = (c: Context) =>
    client ? null : apiError(c, 503, 'strava_not_configured', '伺服器沒有設定 STRAVA_CLIENT_ID／STRAVA_CLIENT_SECRET。');

  const fail = (c: Context, err: unknown) => {
    if (err instanceof StravaError) return apiError(c, err.status, err.code, err.message);
    throw err;
  };

  async function cachedList(force: boolean): Promise<{ routes: StravaRouteRaw[]; at: number }> {
    const auth = store.getAuth();
    if (!client || !auth) throw new StravaError('strava_not_connected', '還沒有連結 Strava。', 401);
    if (!force && listCache && listCache.athleteId === auth.athleteId && clock() - listCache.at < LIST_TTL_MS) {
      return listCache;
    }
    listInflight ??= client.listRoutes().finally(() => {
      listInflight = null;
    });
    const routes = await listInflight;
    listCache = { athleteId: auth.athleteId, at: clock(), routes };
    return listCache;
  }

  app.get(API.stravaStatus, (c) => {
    const auth = store.getAuth();
    const body: StravaStatus = {
      configured: Boolean(client),
      connected: Boolean(auth),
      athleteName: auth?.athleteName ?? null,
      scope: auth?.scope ?? null,
      callbackUrl: callbackUrlFor(c),
    };
    return c.json(body);
  });

  app.get(API.stravaConnect, (c) => {
    const off = needClient(c);
    if (off) return off;
    const now = clock();
    for (const [k, v] of states) if (v.expiresAt < now) states.delete(k);
    const state = randomBytes(24).toString('base64url');
    const redirectUri = callbackUrlFor(c);
    states.set(state, { expiresAt: now + STATE_TTL_MS, redirectUri });
    return c.redirect(client!.authorizeUrl(redirectUri, state), 302);
  });

  app.get(API.stravaCallback, async (c) => {
    const back = (q: Record<string, string>) => c.redirect(`${STRAVA_PAGE}?${new URLSearchParams(q)}`, 302);
    const off = needClient(c);
    if (off) return off;
    const stateParam = c.req.query('state') ?? '';
    const pending = states.get(stateParam);
    states.delete(stateParam); // 一次性
    if (!pending || pending.expiresAt < clock()) {
      return back({ strava_error: 'bad_state' });
    }
    if (c.req.query('error')) return back({ strava_error: 'denied' });
    const code = c.req.query('code');
    if (!code) return back({ strava_error: 'denied' });
    const scope = c.req.query('scope') ?? null;
    if (scope !== null && !scope.split(/[,\s]+/).includes(STRAVA_SCOPE)) {
      return back({ strava_error: 'missing_scope' });
    }
    try {
      await client!.exchangeCode(code, pending.redirectUri, scope);
    } catch (err) {
      if (err instanceof StravaError) return back({ strava_error: err.code });
      throw err;
    }
    listCache = null;
    return back({ connected: '1' });
  });

  app.post(API.stravaDisconnect, async (c) => {
    if (client && store.getAuth()) await client.deauthorize();
    store.clearAuth();
    listCache = null;
    return c.body(null, 204);
  });

  app.get(API.stravaRoutes, async (c) => {
    const off = needClient(c);
    if (off) return off;
    try {
      const { routes, at } = await cachedList(c.req.query('refresh') === '1');
      const imported = store.importedMap();
      const body: StravaRoutesResponse = {
        routes: routes.map((r) => toSummary(r, imported)).filter((r): r is StravaRouteSummary => r !== null),
        fetchedAt: at,
      };
      return c.json(body);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.post('/api/strava/routes/:id/import', async (c) => {
    const off = needClient(c);
    if (off) return off;
    const id = pathParam(c, 'id');
    if (!/^\d{1,20}$/.test(id)) return apiError(c, 400, 'bad_request', '路線 ID 格式錯誤');
    try {
      // 只匯入主辦人自己清單裡的路線
      let { routes } = await cachedList(false);
      let raw = routes.find((r) => (r.id_str ?? String(r.id)) === id);
      if (!raw) {
        ({ routes } = await cachedList(true));
        raw = routes.find((r) => (r.id_str ?? String(r.id)) === id);
      }
      if (!raw) return apiError(c, 404, 'strava_not_found', '你的 Strava 路線清單裡沒有這一條。');

      let parsedPoints;
      let fileName: string | null = null;
      try {
        const bytes = await client!.exportGpx(id);
        const parsed = parseRouteFile('gpx', bytes);
        parsedPoints = parsed.points;
        fileName = parsed.name;
      } catch (err) {
        // GPX 端點對部分路線會回 404 或內容不完整，退回 stream；其他錯誤（429、授權）照實回報
        const gpxProblem = err instanceof RouteFileError || (err instanceof StravaError && err.code === 'strava_not_found');
        if (!gpxProblem) throw err;
        parsedPoints = (await client!.routeStreamPoints(id)).points;
      }
      const rawPoints = buildRoutePoints(parsedPoints);
      if (rawPoints.length < 2) return apiError(c, 422, 'invalid_file', 'Strava 的路線裡找不到足夠的軌跡點。');
      const { points, stats } = cleanElevation(rawPoints);
      const name = (raw.name?.trim() || fileName || `Strava 路線 ${id}`).slice(0, 80);
      const route: Route = routeStore.create({
        name,
        source: 'strava',
        profile: null,
        waypoints: [],
        points,
        distanceM: stats.distanceM,
        ascentM: stats.ascentM,
        descentM: stats.descentM,
      });
      store.recordImport(id, route.id, clock());
      return c.json(route, 201);
    } catch (err) {
      return fail(c, err);
    }
  });

  return app;
}

/** 正式環境：金鑰來自 config */
export function stravaCredsFromConfig(): StravaCredentials | null {
  return config.stravaClientId && config.stravaClientSecret
    ? { clientId: config.stravaClientId, clientSecret: config.stravaClientSecret }
    : null;
}
