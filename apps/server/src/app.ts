import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { API } from '@cgel/shared';
import { publicConfig } from './config.js';
import { isHost } from './auth/hostSession.js';
import { apiError } from './errors.js';
import { authRoutes } from './auth/routes.js';
import { eventRoutes } from './events/routes.js';
import { riderRoutes } from './riders/routes.js';
import { traccarRoutes } from './traccar/routes.js';
import { supportRoutes } from './support/routes.js';
import { roomRoutes } from './room/routes.js';
import { chatRoutes } from './chat/routes.js';
import { simulatorRoutes } from './simulator/routes.js';
import { createServices, type Services } from './services.js';
import { createPlacesApp } from './places/index.js';
import { brouterRoutes } from './routes/brouterSetup.js';
import { createRoutesApp } from './routes/index.js';
import { stravaRoutes } from './strava/routes.js';
import { mapDataRoutes } from './mapdata/routes.js';
import { RECAP_UPLOAD_MAX_BODY_BYTES, isRecapPhotoUpload, recapRoutes } from './recap/routes.js';
import { videoRoutes } from './recap/video/routes.js';
import { recapSceneRoutes } from './recap/scene/routes.js';
import { recapMapRoutes } from './recap/map/routes.js';
import { rideLogRoutes } from './rideLog/routes.js';
import { hostSettingsRoutes } from './host/routes.js';
import { osmPackRoutes } from './osmPack/routes.js';
import { videoPackRoutes } from './videoPack/routes.js';
import { videoToolsRoutes } from './videoTools/routes.js';
import { updateRoutes } from './update/routes.js';
import { downloadRoutes } from './downloads/routes.js';
import { setupRoutes, type SetupRoutesOptions } from './setup/routes.js';
import { SystemStatusService } from './setup/status.js';

export interface CreateAppOptions {
  setup?: Partial<SetupRoutesOptions>;
}

/**
 * 建立 HTTP app。各功能模組在這裡掛上自己的路由（app.route(...)）。
 * 測試傳入用 openDb(':memory:') 建的 services；不傳時用 data/ 裡的資料庫。
 */
/** 沒有主辦人身分的請求（車手、觀戰者、Karoo、Traccar）一次最多送多少位元組；遙測一批 50 筆也只有幾 KB */
export const PUBLIC_MAX_BODY_BYTES = 256 * 1024;
/** 主辦人的請求（例如帶整條草稿路線點的沿線查詢）上限 */
export const HOST_MAX_BODY_BYTES = 32 * 1024 * 1024;

export function createApp(services: Services = createServices(), options?: CreateAppOptions) {
  const app = new Hono();

  // JSON API 回應壓縮：僅針對 >= 1 KB 的 application/json 且用戶端支援 gzip 時壓縮，
  // 不壓已壓縮的影片/圖片/APK/串流，也不碰 Range 請求。
  const jsonCompress = compress({
    encoding: 'gzip',
    threshold: 1024,
    contentTypeFilter: /^application\/json\b/i,
  });
  app.use('/api/*', (c, next) => {
    if (c.req.header('range')) return next();
    return jsonCompress(c, async () => {
      await next();
      const acceptEncoding = c.req.header('accept-encoding');
      if (
        acceptEncoding &&
        /\bgzip\b|\*/i.test(acceptEncoding) &&
        c.req.method !== 'HEAD' &&
        c.res.status !== 206 &&
        !c.res.headers.has('content-length') &&
        !c.res.headers.has('content-encoding') &&
        /^application\/json\b/i.test(c.res.headers.get('content-type') ?? '') &&
        c.res.body
      ) {
        const buf = await c.res.arrayBuffer();
        const headers = new Headers(c.res.headers);
        headers.set('content-length', String(buf.byteLength));
        c.res = new Response(buf, { status: c.res.status, statusText: c.res.statusText, headers });
      }
    });
  });

  // 所有 API 都限制請求大小，超過就回 413、不把內容讀進記憶體（防止有人用超大請求把主機記憶體吃光）。
  // 匯入路線檔有自己的 25 MB 上限；聊天在 chat/routes.ts 另有更小的上限。
  const publicLimit = bodyLimit({
    maxSize: PUBLIC_MAX_BODY_BYTES,
    onError: (c) => apiError(c, 413, 'payload_too_large', '請求內容太大'),
  });
  const hostLimit = bodyLimit({
    maxSize: HOST_MAX_BODY_BYTES,
    onError: (c) => apiError(c, 413, 'payload_too_large', '請求內容太大'),
  });
  // 回顧照片上傳：用自己的上限（照片上限加表單開銷），主辦人與車手相同，不使用上面兩個上限
  const photoLimit = bodyLimit({
    maxSize: RECAP_UPLOAD_MAX_BODY_BYTES,
    onError: (c) => apiError(c, 413, 'payload_too_large', '照片太大'),
  });
  app.use('/api/*', (c, next) => {
    if (c.req.path === API.importRoute) return next();
    if (isRecapPhotoUpload(c)) return photoLimit(c, next);
    return isHost(c) ? hostLimit(c, next) : publicLimit(c, next);
  });

  app.get(API.health, (c) => c.json({ ok: true, time: Date.now() }));
  app.get(API.config, (c) => c.json(publicConfig({ recapVideo: services.video.enabled })));
  app.route('/', authRoutes({ adminPasscode: () => services.adminPasscode }));
  app.route('/', eventRoutes(services));
  app.route('/', riderRoutes(services));
  app.route('/', roomRoutes(services));
  app.route('/', supportRoutes(services));
  app.route('/', chatRoutes(services));
  app.route('/', recapRoutes(services));
  app.route('/', videoRoutes(services));
  app.route('/', recapSceneRoutes(services));
  app.route('/', recapMapRoutes(services));
  app.route('/', rideLogRoutes(services));
  app.route('/', hostSettingsRoutes(services));
  app.route('/', videoPackRoutes(services));
  app.route('/', videoToolsRoutes(services));
  app.route('/', osmPackRoutes(services));
  app.route('/', updateRoutes(services));
  app.route('/', traccarRoutes(services));
  app.route('/', simulatorRoutes(services));
  app.route('/', brouterRoutes());
  app.route('/', createRoutesApp({ store: () => services.routeStore }));
  app.route('/', createPlacesApp(services));
  app.route('/', mapDataRoutes(services, services.mapData));
  app.route('/', stravaRoutes(services.strava));
  app.route('/', downloadRoutes());
  const setupOpts = options?.setup;
  const setupStatus =
    setupOpts?.status instanceof SystemStatusService
      ? setupOpts.status
      : { getTdxQuota: () => services.mapData.tdx.quotaStatus(), ...setupOpts?.status };
  app.route(
    '/',
    setupRoutes({
      adminPasscode: () => services.adminPasscode,
      ...setupOpts,
      onPasscodeChange: (nextPasscode) => {
        services.adminPasscode = nextPasscode;
        setupOpts?.onPasscodeChange?.(nextPasscode);
      },
      status: setupStatus,
    }),
  );

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: { code: 'not_found', message: `No route for ${c.req.path}` } }, 404);
    }
    return c.text('Not found', 404);
  });

  return app;
}
