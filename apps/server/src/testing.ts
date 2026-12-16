/** 測試共用：記憶體資料庫、可調時鐘、假路線、主辦人登入。只給 *.test.ts 用。 */
import { haversineM, type CreateEventRequest, type Route, type RoutePoint } from '@cgel/shared';
import { createApp } from './app.js';
import { openDb } from './db.js';
import { staticRoutes } from './room/routeProvider.js';
import { createServices, type ServiceOptions } from './services.js';

export const PASSCODE = 'test-passcode';
export const T0 = Date.UTC(2026, 10, 15, 0, 0, 0);
export const ORIGIN = { lat: 25.03, lng: 121.56 };

/** 原點東邊 dx、北邊 dy 公尺 */
export function offset(dxM: number, dyM = 0) {
  return {
    lat: ORIGIN.lat + dyM / 111_320,
    lng: ORIGIN.lng + dxM / (111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180)),
  };
}

/** 往東 5 km 的直線路線，每 500 m 一點，前半平、後半 5% 上坡 */
export function eastboundRoute(id = 'route-east'): Route {
  const points: RoutePoint[] = [];
  let d = 0;
  for (let i = 0; i <= 10; i++) {
    const p = offset(i * 500);
    if (i > 0) d += haversineM(points[i - 1]!, p);
    points.push({ ...p, eleM: i <= 5 ? 10 : 10 + (i - 5) * 25, distM: d, gradePct: i < 5 ? 0 : 5 });
  }
  return {
    id,
    name: 'East',
    source: 'planned',
    profile: 'fastbike',
    waypoints: [],
    points,
    distanceM: d,
    ascentM: 125,
    descentM: 0,
    createdAt: T0,
    updatedAt: T0,
  };
}

export function makeClock(start = T0) {
  let now = start;
  return {
    now: () => now,
    set: (t: number) => (now = t),
    advance: (ms: number) => (now += ms),
  };
}

export interface TestSetupOptions extends ServiceOptions {
  /** 紀念影片開關（測試預設開啟，讓既有的影片與連結到期測試維持原本行為；可傳 false 測試關閉狀態） */
  recapVideoEnabled?: boolean;
}

export function setup(opts: TestSetupOptions = {}) {
  const { recapVideoEnabled = true, ...serviceOpts } = opts;
  const clock = makeClock();
  const services = createServices({
    db: openDb(':memory:'),
    clock: clock.now,
    routes: staticRoutes([eastboundRoute()]),
    adminPasscode: PASSCODE,
    minBroadcastIntervalMs: 0,
    ...serviceOpts,
  });
  services.video.enabled = recapVideoEnabled;
  const app = createApp(services);
  return { clock, services, app };
}

export type TestApp = ReturnType<typeof setup>['app'];

export async function loginCookie(app: TestApp): Promise<string> {
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: PASSCODE }),
  });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

export function json(body: unknown, headers: Record<string, string> = {}, method = 'POST'): RequestInit {
  return { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

export function eventBody(overrides: Partial<CreateEventRequest> = {}): CreateEventRequest {
  return {
    title: '週日陽明山',
    description: '慢慢騎',
    rules: ['戴安全帽', '自負風險'],
    meetingPoint: '捷運劍潭站',
    startsAt: T0 + 60 * 60_000,
    endsAt: T0 + 5 * 60 * 60_000,
    routeId: 'route-east',
    region: 'TW',
    privacyEndpointM: 0,
    ...overrides,
  };
}

/** 主辦人登入、建活動、取連結 */
export async function hostWithEvent(ctx: ReturnType<typeof setup>, overrides: Partial<CreateEventRequest> = {}) {
  const cookie = await loginCookie(ctx.app);
  const event = (await (await ctx.app.request('/api/events', json(eventBody(overrides), { cookie }))).json()) as {
    id: string;
    startsAt: number;
    endsAt: number;
  };
  const links = (await (await ctx.app.request(`/api/events/${event.id}/links`, { headers: { cookie } })).json()) as {
    riderInviteToken: string;
    spectatorToken: string;
  };
  return { cookie, event, links };
}

export async function joinRider(
  app: TestApp,
  eventId: string,
  inviteToken: string,
  body: Record<string, unknown> = {},
) {
  const res = await app.request(
    `/api/events/${eventId}/riders`,
    json({ inviteToken, name: 'Luo', avatarId: 'wolf_68', acceptedRules: true, ...body }),
  );
  return { res, data: (await res.json()) as import('@cgel/shared').JoinEventResponse };
}
