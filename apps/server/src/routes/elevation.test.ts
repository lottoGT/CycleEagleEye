import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { API, buildRoutePoints, routeToGpx, type Route } from '@cgel/shared';
import { startHostSession } from '../auth/hostSession.js';
import { openDb } from '../db.js';
import { OsmWriter } from '../mapdata/osmLocal/store.js';
import { StravaStore } from '../strava/store.js';
import { stravaRoutes } from '../strava/routes.js';
import { cleanRouteElevation, findTunnelSpansFromOsm } from './elevation.js';
import { createRoutesApp } from './index.js';
import { createPlanner } from './planner.js';
import { RouteStore } from './store.js';

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-ele-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

/** 沿經線往北，每點相距 stepM 公尺 */
function northLine(eles: (number | null)[], stepM = 50, baseLat = 24.5, baseLng = 121.8) {
  const dLat = stepM / 111_195;
  return buildRoutePoints(eles.map((eleM, i) => ({ lat: baseLat + i * dLat, lng: baseLng, eleM })));
}

async function makeHostCookie(): Promise<string> {
  const app = new Hono();
  app.get('/login', (c) => {
    startHostSession(c);
    return c.text('ok');
  });
  const res = await app.request('/login');
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

describe('findTunnelSpansFromOsm', () => {
  it('queries highway tunnels from local OSM sqlite and ignores non-highway, proposed, and distant tunnels', () => {
    const dir = makeTempDir();
    const osmPath = path.join(dir, 'taiwan.sqlite');
    const pts = northLine(Array.from({ length: 21 }, (_, i) => (i >= 4 && i <= 8 ? 400 : 100 + i * 2)), 50);

    const writer = new OsmWriter(osmPath);
    // 1. 路線上的公路隧道（點 4..8，長 200 m）
    writer.add({
      kind: 'w',
      osmId: 1001,
      tags: { highway: 'primary', tunnel: 'yes', name: '測試隧道' },
      parts: [{ role: 'line', pts: pts.slice(4, 9).map((p) => [p.lat, p.lng]) }],
    });
    // 2. 明隧道（avalanche_protector，點 13..15，長 100 m）
    writer.add({
      kind: 'w',
      osmId: 1002,
      tags: { highway: 'primary', tunnel: 'avalanche_protector', name: '測試明隧道' },
      parts: [{ role: 'line', pts: pts.slice(13, 16).map((p) => [p.lat, p.lng]) }],
    });
    // 3. 鐵路隧道（沒有 highway，應略過）
    writer.add({
      kind: 'w',
      osmId: 1003,
      tags: { railway: 'rail', tunnel: 'yes', name: '鐵路隧道' },
      parts: [{ role: 'line', pts: pts.slice(9, 12).map((p) => [p.lat, p.lng]) }],
    });
    // 4. 規劃中道路（highway=proposed，應略過）
    writer.add({
      kind: 'w',
      osmId: 1004,
      tags: { highway: 'proposed', tunnel: 'yes', name: '預定路廊' },
      parts: [{ role: 'line', pts: pts.slice(16, 19).map((p) => [p.lat, p.lng]) }],
    });
    // 5. 平行但偏移 60 m 的另一條隧道（超過 maxOffsetM=15，應略過）
    writer.add({
      kind: 'w',
      osmId: 1005,
      tags: { highway: 'primary', tunnel: 'yes', name: '平行隧道' },
      parts: [{ role: 'line', pts: pts.slice(1, 4).map((p) => [p.lat, p.lng + 0.0006]) }],
    });
    writer.finish({ dataTimestamp: null, sourceFile: null, sourceUrl: null, importedAt: null });

    const res = findTunnelSpansFromOsm(pts, { dbPath: osmPath, enabled: true });
    expect(res.osmAvailable).toBe(true);
    expect(res.spans).toHaveLength(2);
    expect(res.spans[0]!.startM).toBeCloseTo(200, -1);
    expect(res.spans[0]!.endM).toBeCloseTo(400, -1);
    expect(res.spans[1]!.startM).toBeCloseTo(650, -1);
    expect(res.spans[1]!.endM).toBeCloseTo(750, -1);

    const cleaned = cleanRouteElevation(pts, { dbPath: osmPath, enabled: true });
    expect(cleaned.tunnelSpans).toHaveLength(2);
    // 隧道段原本 400 m 的山體高度已被內插平滑回 ~112 m
    expect(cleaned.points[6]!.eleM!).toBeLessThan(120);
    expect(cleaned.points[6]!.eleM!).toBeGreaterThan(105);
  });

  it('falls back to despike-only and logs a warning when local OSM is missing', () => {
    const pts = northLine([100, 102, 104, 240, 240, 108, 110, 112], 25);
    const logs: string[] = [];
    const cleaned = cleanRouteElevation(pts, {
      dbPath: '/nonexistent/taiwan.sqlite',
      enabled: true,
      log: (m) => logs.push(m),
    });

    expect(cleaned.osmAvailable).toBe(false);
    expect(cleaned.tunnelSpans).toEqual([]);
    expect(logs.length).toBe(1);
    expect(logs[0]).toContain('OSM');
    // 仍應完成去尖刺
    expect(cleaned.points[3]!.eleM!).toBeLessThan(120);
  });

  it('leaves elevationless routes as null without fabricating values', () => {
    const pts = northLine([null, null, null, null], 50);
    const logs: string[] = [];
    const cleaned = cleanRouteElevation(pts, {
      dbPath: '/nonexistent/taiwan.sqlite',
      enabled: true,
      log: (m) => logs.push(m),
    });
    expect(cleaned.points.every((p) => p.eleM === null)).toBe(true);
    expect(cleaned.stats.ascentM).toBe(0);
    expect(logs).toHaveLength(0);
  });
});

describe('save pipeline applies elevation cleaning', () => {
  it('cleans elevation on planned routes, GPX imports, and Strava imports', async () => {
    const cookie = await makeHostCookie();
    const db = openDb(':memory:');
    const routeStore = new RouteStore(db);
    const stravaStore = new StravaStore(db);

    const dir = makeTempDir();
    const osmPath = path.join(dir, 'taiwan.sqlite');
    // 含隧道山體假高度 (idx 3..5 = 350 m) 的路線
    const rawPts = northLine([100, 102, 104, 350, 380, 350, 112, 114, 116], 50);
    const writer = new OsmWriter(osmPath);
    writer.add({
      kind: 'w',
      osmId: 2001,
      tags: { highway: 'secondary', tunnel: 'yes', name: '入口隧道' },
      parts: [{ role: 'line', pts: rawPts.slice(3, 6).map((p) => [p.lat, p.lng]) }],
    });
    writer.finish({ dataTimestamp: null, sourceFile: null, sourceUrl: null, importedAt: null });

    const cleaner = (pts: Parameters<typeof cleanRouteElevation>[0]) =>
      cleanRouteElevation(pts, { dbPath: osmPath, enabled: true });

    // 1. 規劃路線（BRouter）
    const planner = createPlanner(
      async () => rawPts.map((p) => ({ lat: p.lat, lng: p.lng, eleM: p.eleM })),
      { cleanElevation: cleaner },
    );
    const routesApp = createRoutesApp({ planner, cleanElevation: cleaner, store: () => routeStore });
    const planSave = await routesApp.request(API.routes, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: '規劃隧道測試',
        waypoints: [
          { lat: rawPts[0]!.lat, lng: rawPts[0]!.lng },
          { lat: rawPts[rawPts.length - 1]!.lat, lng: rawPts[rawPts.length - 1]!.lng },
        ],
      }),
    });
    expect(planSave.status).toBe(201);
    const planned = (await planSave.json()) as Route;
    expect(planned.ascentM).toBeLessThan(30);
    expect(planned.points[4]!.eleM!).toBeLessThan(120);

    // 2. 匯入 GPX
    const gpx = routeToGpx({
      name: 'GPX隧道測試',
      points: rawPts,
      waypoints: [],
      distanceM: 400,
      ascentM: 280,
      descentM: 260,
      createdAt: 0,
    });
    const form = new FormData();
    form.set('file', new File([gpx], 'tunnel.gpx'));
    const gpxRes = await routesApp.request(API.importRoute, {
      method: 'POST',
      headers: { cookie },
      body: form,
    });
    expect(gpxRes.status).toBe(201);
    const importedGpx = (await gpxRes.json()) as Route;
    expect(importedGpx.ascentM).toBeLessThan(30);
    expect(importedGpx.points[4]!.eleM!).toBeLessThan(120);

    // 3. 匯入 Strava
    stravaStore.saveAuth(
      {
        athleteId: '42',
        athleteName: 'Tester',
        accessToken: 'tok',
        refreshToken: 'ref',
        expiresAt: Date.now() + 3_600_000,
        scope: 'read_all',
        redirectUri: 'http://localhost/api/strava/callback',
      },
      Date.now(),
    );
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/athletes/42/routes')) {
        return new Response(JSON.stringify([{ id_str: '999', name: 'Strava隧道測試', distance: 400, type: 1 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/routes/999/export_gpx')) {
        return new Response(gpx, { status: 200, headers: { 'content-type': 'application/gpx+xml' } });
      }
      return new Response('not found', { status: 404 });
    };
    const sApp = stravaRoutes({
      store: stravaStore,
      routeStore,
      creds: { clientId: 'id', clientSecret: 'sec' },
      fetchImpl: fakeFetch,
      cleanElevation: cleaner,
    });
    const stravaRes = await sApp.request('/api/strava/routes/999/import', {
      method: 'POST',
      headers: { cookie },
    });
    expect(stravaRes.status).toBe(201);
    const importedStrava = (await stravaRes.json()) as Route;
    expect(importedStrava.ascentM).toBeLessThan(30);
    expect(importedStrava.points[4]!.eleM!).toBeLessThan(120);
  });
});
