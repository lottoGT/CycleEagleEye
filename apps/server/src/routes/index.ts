/**
 * 路線 API：規劃（不存檔）、列表與 CRUD、匯入、匯出。全部需要主辦人。
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  API,
  buildRoutePoints,
  CompareRoutesRequest,
  detectRouteFormat,
  MAX_ROUTE_FILE_BYTES,
  parseRouteFile,
  PlanRouteRequest,
  ROUTE_FILE_MIME,
  RouteFileError,
  routeToFit,
  routeToGpx,
  routeToTcx,
  SaveRouteRequest,
  UpdateRouteRequest,
  type PlanRouteErrorDetails,
  type Route,
  type RouteFileFormat,
} from '@cgel/shared';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import { requireHost } from '../auth/hostSession.js';
import { compareSignalRoutes } from './compareSignals.js';
import type { readTrafficSignals } from '../mapdata/osmLocal/trafficSignals.js';
import { createBrouterClient } from './brouter.js';
import { cleanRouteElevation, type RouteElevationCleaner } from './elevation.js';
import { createPlanner, PlanFailure, type Planner } from './planner.js';
import { getRouteStore, type RouteStore } from './store.js';

export { getRoute } from './store.js';

const apiError = (c: Context, status: ContentfulStatusCode, code: string, message: string, details?: unknown) =>
  c.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);

async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return apiError(c, 400, 'bad_request', '請求內容不是 JSON');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return apiError(c, 400, 'bad_request', '請求格式錯誤', parsed.error.issues);
  return parsed.data;
}

function planFailureResponse(c: Context, err: PlanFailure) {
  const engineDown = err.code === 'engine_offline' || err.code === 'engine_downloading';
  const status = engineDown ? 503 : err.code === 'timeout' ? 504 : 422;
  const details: PlanRouteErrorDetails = { failedLegs: err.failedLegs };
  const message =
    engineDown
      ? (err.failedLegs.find((f) => f.code === err.code)?.message ?? '路由引擎離線')
      : err.failedLegs.length === 1
        ? `第 ${(err.failedLegs[0]?.index ?? 0) + 1} 段規劃失敗：${err.failedLegs[0]?.message}`
        : `${err.failedLegs.length} 段規劃失敗`;
  return apiError(c, status, err.code, message, details);
}

/** Content-Disposition：ASCII 後備名稱 + RFC 5987 的 UTF-8 名稱 */
export function attachment(name: string, ext: string) {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'route';
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${safe}.${ext}`)}`;
}

export interface RoutesDeps {
  planner?: Planner;
  readSignals?: typeof readTrafficSignals;
  cleanElevation?: RouteElevationCleaner;
  store?: () => RouteStore;
}

export function createRoutesApp(deps: RoutesDeps = {}) {
  const cleanElevation = deps.cleanElevation ?? cleanRouteElevation;
  const planner = deps.planner ?? createPlanner(createBrouterClient(), { cleanElevation });
  const store = deps.store ?? getRouteStore;
  const app = new Hono();

  app.use('/api/routes', requireHost);
  app.use('/api/routes/*', requireHost);

  app.post(API.planRoute, async (c) => {
    const req = await readJson(c, PlanRouteRequest);
    if (req instanceof Response) return req;
    try {
      return c.json(await planner.plan(req.waypoints, req.profile));
    } catch (err) {
      if (err instanceof PlanFailure) return planFailureResponse(c, err);
      throw err;
    }
  });

  app.post(API.compareRoutes, async (c) => {
    const req = await readJson(c, CompareRoutesRequest);
    if (req instanceof Response) return req;
    try {
      return c.json(await compareSignalRoutes(req.waypoints, planner, deps.readSignals));
    } catch (err) {
      if (err instanceof PlanFailure) return planFailureResponse(c, err);
      throw err;
    }
  });

  app.get(API.routes, (c) => c.json(store().list()));

  app.post(API.routes, async (c) => {
    const req = await readJson(c, SaveRouteRequest);
    if (req instanceof Response) return req;
    try {
      const plan = await planner.plan(req.waypoints, req.profile);
      const route = store().create({
        name: req.name,
        source: 'planned',
        profile: plan.profile,
        waypoints: plan.waypoints,
        points: plan.points,
        distanceM: plan.distanceM,
        ascentM: plan.ascentM,
        descentM: plan.descentM,
      });
      return c.json(route, 201);
    } catch (err) {
      if (err instanceof PlanFailure) return planFailureResponse(c, err);
      throw err;
    }
  });

  app.post(
    API.importRoute,
    bodyLimit({
      // multipart 的邊界與欄位會多出一些位元組
      maxSize: MAX_ROUTE_FILE_BYTES + 64 * 1024,
      onError: (c) => apiError(c, 413, 'file_too_large', `檔案超過 ${MAX_ROUTE_FILE_BYTES / 1024 / 1024} MB 上限`),
    }),
    async (c) => {
      let body: Record<string, string | File | (string | File)[]>;
      try {
        body = await c.req.parseBody();
      } catch {
        return apiError(c, 400, 'bad_request', '請用 multipart/form-data 上傳，欄位名稱 file');
      }
      const file = body.file;
      if (!(file instanceof File)) return apiError(c, 400, 'bad_request', '缺少檔案（欄位名稱 file）');
      if (file.size > MAX_ROUTE_FILE_BYTES) {
        return apiError(c, 413, 'file_too_large', `檔案超過 ${MAX_ROUTE_FILE_BYTES / 1024 / 1024} MB 上限`);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const format = detectRouteFormat(file.name, bytes);
      if (!format) return apiError(c, 415, 'unsupported_format', '只支援 GPX、TCX、FIT 檔');
      let parsed;
      try {
        parsed = parseRouteFile(format, bytes);
      } catch (err) {
        if (err instanceof RouteFileError) return apiError(c, 422, 'invalid_file', err.message);
        return apiError(c, 422, 'invalid_file', '無法解析這個檔案');
      }
      const rawPoints = buildRoutePoints(parsed.points);
      if (rawPoints.length < 2) return apiError(c, 422, 'invalid_file', '檔案裡找不到足夠的軌跡點');
      const { points, stats } = cleanElevation(rawPoints);
      const nameField = typeof body.name === 'string' ? body.name.trim() : '';
      const name = (nameField || parsed.name || file.name.replace(/\.(gpx|tcx|fit)$/i, '') || '匯入的路線').slice(0, 80);
      const route = store().create({
        name,
        source: format,
        profile: null,
        waypoints: [],
        points,
        distanceM: stats.distanceM,
        ascentM: stats.ascentM,
        descentM: stats.descentM,
      });
      return c.json(route, 201);
    },
  );

  app.get('/api/routes/:id', (c) => {
    const route = store().get(c.req.param('id'));
    return route ? c.json(route) : apiError(c, 404, 'not_found', '找不到這條路線');
  });

  app.put('/api/routes/:id', async (c) => {
    const existing = store().get(c.req.param('id'));
    if (!existing) return apiError(c, 404, 'not_found', '找不到這條路線');
    const req = await readJson(c, UpdateRouteRequest);
    if (req instanceof Response) return req;
    let next: Route = { ...existing, name: req.name ?? existing.name };
    if (req.waypoints || req.profile) {
      if (existing.source !== 'planned') {
        return apiError(c, 409, 'not_editable', '匯入的路線只能改名或設定站點，不能改圖釘或模式');
      }
      try {
        const plan = await planner.plan(req.waypoints ?? existing.waypoints, req.profile ?? existing.profile ?? 'fastbike');
        next = {
          ...next,
          profile: plan.profile,
          waypoints: plan.waypoints,
          points: plan.points,
          distanceM: plan.distanceM,
          ascentM: plan.ascentM,
          descentM: plan.descentM,
        };
      } catch (err) {
        if (err instanceof PlanFailure) return planFailureResponse(c, err);
        throw err;
      }
    }
    if (req.markers !== undefined) {
      next = { ...next, markers: req.markers };
    }
    return c.json(store().replace(next));
  });

  app.delete('/api/routes/:id', (c) =>
    store().delete(c.req.param('id')) ? c.body(null, 204) : apiError(c, 404, 'not_found', '找不到這條路線'),
  );

  app.get('/api/routes/:id/:file{export\\.(gpx|tcx|fit)}', (c) => {
    const route = store().get(c.req.param('id'));
    if (!route) return apiError(c, 404, 'not_found', '找不到這條路線');
    if (route.points.length < 2) return apiError(c, 422, 'empty_route', '路線沒有足夠的點可以匯出');
    const format = c.req.param('file').split('.')[1] as RouteFileFormat;
    c.header('Content-Type', ROUTE_FILE_MIME[format]);
    c.header('Content-Disposition', attachment(route.name, format));
    if (format === 'fit') return c.body(routeToFit(route).slice().buffer);
    return c.body(format === 'gpx' ? routeToGpx(route) : routeToTcx(route));
  });

  return app;
}
