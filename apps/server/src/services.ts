import type { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { getDb } from './db.js';
import { EventStore, type Clock } from './events/store.js';
import { ChatStore } from './chat/store.js';
import { ReplayStore } from './replay/store.js';
import { RiderStore } from './riders/store.js';
import { PrivacyZoneStore } from './privacy/store.js';
import type { RouteProvider } from './room/routeProvider.js';
import { RouteStore } from './routes/store.js';
import { RoomService } from './room/service.js';
import { SimulatorService } from './simulator/service.js';
import { StravaStore } from './strava/store.js';
import { stravaCredsFromConfig } from './strava/routes.js';
import { RecapService } from './recap/service.js';
import { VideoService } from './recap/video/service.js';
import { SceneService } from './recap/scene/service.js';
import { OverpassOverviewFetcher } from './recap/map/overview.js';
import { MapLayerService, OverpassMapFetcher, type MapOsmFetcher } from './recap/map/service.js';
import { HostSettingsService } from './host/service.js';
import { HostSettingsStore } from './host/store.js';
import type { Map3dRenderer, PaintedRenderer } from './recap/video/types.js';
import { RemotionMap3dRenderer, RemotionPaintedRenderer } from './recap/video/compose.js';
import { createMapData, type MapDataOptions } from './mapdata/service.js';
import { TrafficPoller } from './mapdata/traffic/poller.js';
import { OsmPackService, type OsmPackServiceOptions } from './osmPack/service.js';
import { VideoPackService, type VideoPackServiceOptions } from './videoPack/service.js';
import { appVersion, invalidateVideoPackCache, readGithubRepo, videoToolsBaseDir, videoToolsRequired } from './videoPack/runtime.js';
import { VideoToolsService, type VideoToolsServiceOptions } from './videoTools/service.js';
import { blocksUpdate, processChannel, UpdateBridge, type UpdateChannel } from './update/bridge.js';
import { describeOsmLocal, openOsmLocal, reloadOsmLocal } from './mapdata/osmLocal/index.js';

export interface ServiceOptions {
  db?: DatabaseSync;
  /** 路線來源；預設是同一個資料庫裡儲存的路線，測試可以換成固定的假路線 */
  routes?: RouteProvider;
  clock?: Clock;
  adminPasscode?: string;
  minBroadcastIntervalMs?: number;
  /** 沿線資料（map-data）的外部請求與金鑰；測試傳假的 fetch，不連外部網路 */
  mapData?: Partial<Omit<MapDataOptions, 'db' | 'clock'>>;
  /** Strava 匯入：測試傳假金鑰、假 fetch 與假端點；不傳就用 .env 的金鑰與真的 Strava */
  /** 回顧照片與成績：測試把 dataDir 指到暫存目錄 */
  recap?: {
    dataDir?: string;
    terrainFetch?: import('./mapdata/http.js').FetchLike;
    osmFetcher?: import('./recap/scene/features.js').SceneOsmFetcher;
    /** 3D 地圖版的地圖圖層來源；測試傳假的，不連 Overpass */
    mapFetcher?: MapOsmFetcher;
    /** 大範圍底圖來源；沒傳時，有傳 mapFetcher（測試）就不查，否則走正式的 Overpass／本機 OSM */
    overviewFetcher?: import('./recap/map/overview.js').OverviewFetcher;
  };
  /** 影片產生器：測試傳假的渲染器；autoRun 預設只在 startServer 呼叫 video.start() 之後才處理佇列 */
  video?: { map3d?: Map3dRenderer; painted?: PaintedRenderer; autoRun?: boolean };
  /** 影片製作套件：測試傳假的安裝位置、假的 fetch 與 App 版本 */
  videoPack?: Partial<VideoPackServiceOptions>;
  /** 影片工具下載：測試傳假的來源 */
  videoTools?: Partial<VideoToolsServiceOptions>;
  /** 離線地圖資料包：測試時傳假的安裝位置、假 fetch 與預期資料日期 */
  osmPack?: Partial<OsmPackServiceOptions>;
  /** 主辦人設定：測試覆寫 /Volumes 與 repoRoot */
  hostSettings?: { volumesDir?: string; repoRoot?: string };
  /** 程式內更新：和桌面主行程的 IPC 通道；不傳就依執行方式決定，測試傳假的或 null */
  update?: { channel?: UpdateChannel | null };
  strava?: { creds?: import('./strava/client.js').StravaCredentials | null; fetchImpl?: import('./mapdata/http.js').FetchLike; oauthBase?: string; apiBase?: string };
}

export type Services = ReturnType<typeof createServices>;

/** 組裝 server-core 的所有服務。測試傳 openDb(':memory:')、假路線、可調的時鐘。 */
export function createServices(opts: ServiceOptions = {}) {
  const db = opts.db ?? getDb();
  const clock = opts.clock ?? Date.now;
  const routeStore = new RouteStore(db);
  const routes: RouteProvider = opts.routes ?? { getRoute: (id) => routeStore.get(id) };
  const events = new EventStore(db, clock);
  const riders = new RiderStore(db, clock);
  const privacy = new PrivacyZoneStore(db, clock);
  const replay = new ReplayStore(db);
  // 2026-11-26 使用者決定：約騎資料保存在本機，不自動刪除（prune 方法保留給之後的手動清理）
  const chat = new ChatStore(db, clock);
  const recap = new RecapService({
    db,
    events,
    riders,
    routes,
    replay,
    privacy,
    clock,
    dataDir: opts.recap?.dataDir ?? config.dataDir,
  });
  const dataDir = opts.recap?.dataDir ?? config.dataDir;
  const hostSettingsStore = new HostSettingsStore(db);
  const hostSettings = new HostSettingsService({
    store: hostSettingsStore,
    dataDir,
    repoRoot: opts.hostSettings?.repoRoot ?? config.repoRoot,
    clock,
    volumesDir: opts.hostSettings?.volumesDir,
  });
  // 本機 OSM 資料庫（npm run osm:setup）：沒有傳假的 fetch 或明確指定時，依 config 自動使用；沒有檔案就照舊用公用 Overpass
  const osmLocal =
    opts.mapData?.osmLocal !== undefined
      ? opts.mapData.osmLocal
      : !opts.mapData?.fetchImpl && config.osmLocalEnabled
        ? openOsmLocal(config.osmLocalDb)
        : null;
  if (osmLocal && opts.mapData?.osmLocal === undefined) console.log(`[osm] ${describeOsmLocal(osmLocal.meta)}`);
  const mapData = createMapData({
    db,
    clock,
    osmLocal,
    overpassEndpoints: config.overpassEndpoints ?? undefined,
    cwaApiKey: config.cwaApiKey,
    tdx: config.tdxClientId && config.tdxClientSecret ? { clientId: config.tdxClientId, clientSecret: config.tdxClientSecret } : null,
    geminiApiKey: config.geminiApiKey,
    geminiDecisionsDailyLimit: config.geminiDecisionsDailyLimit,
    ...opts.mapData,
  });
  const scene = new SceneService({
    db,
    events,
    riders,
    routes,
    replay,
    recap,
    privacy,
    mapData,
    clock,
    dataDir,
    terrainFetch: opts.recap?.terrainFetch,
    osmFetcher: opts.recap?.osmFetcher,
  });
  recap.onDeleteEvent((id) => scene.deleteEvent(id));
  routeStore.onUpdate((route) => scene.invalidateByRoute(route.id));
  const map = new MapLayerService({
    routes,
    clock,
    dataDir,
    fetcher: opts.recap?.mapFetcher ?? new OverpassMapFetcher(mapData.overpass, mapData.cache, clock),
    overview: opts.recap?.overviewFetcher ?? (opts.recap?.mapFetcher ? undefined : new OverpassOverviewFetcher(mapData.overpass, mapData.cache, clock)),
  });
  recap.onDeleteEvent((id) => map.deleteEvent(id));
  const videoTools = new VideoToolsService({
    dir: videoToolsBaseDir(),
    isRequired: videoToolsRequired,
    isBusy: () => video.isRendering(),
    onReady: () => video.kick(),
    ...opts.videoTools,
  });
  const video: VideoService = new VideoService({
    tools: videoTools,
    db,
    events,
    riders,
    recap,
    scene,
    routes,
    clock,
    dataDir,
    getVideoDir: () => hostSettings.activeVideoDir(),
    volumesDir: hostSettings.volumesDir,
    map,
    map3d: opts.video?.map3d ?? new RemotionMap3dRenderer({ dataDir }),
    painted: opts.video?.painted ?? new RemotionPaintedRenderer({ dataDir }),
    autoRun: opts.video?.autoRun ?? true,
  });
  recap.onDeleteEvent((id) => video.deleteEvent(id));
  const videoPack = new VideoPackService({
    packDir: config.videoPackDir,
    bundledPackDir: config.videoPackBundledDir,
    appVersion: appVersion(),
    githubRepo: readGithubRepo(config.repoRoot),
    urlOverride: config.videoPackUrl,
    isBusy: () => video.isRendering(),
    ...opts.videoPack,
    onChange: () => {
      invalidateVideoPackCache();
      videoTools.ensure();
      opts.videoPack?.onChange?.();
    },
  });
  const osmPack = new OsmPackService({
    // 開發模式（資料在 data/osm/）是 local 模式：設定頁提示用 npm run osm:setup，不提供下載
    dbPath: config.packaged ? config.osmLocalDb : null,
    githubRepo: readGithubRepo(config.repoRoot),
    urlOverride: config.osmPackUrl,
    ...opts.osmPack,
    onInstalled: (dbPath) => {
      // 讓 osmLocal 立刻改讀新資料庫，地圖查詢立即生效；
      // osmLocal 是 null（啟動時資料庫不存在）表示檔案已定位，重啟後生效
      if (osmLocal && !reloadOsmLocal(osmLocal, dbPath)) throw new Error('新資料庫開啟失敗');
      opts.osmPack?.onInstalled?.(dbPath);
    },
  });
  let room: RoomService;
  const trafficPoller = new TrafficPoller({
    events,
    routes,
    clock,
    fetchTraffic: (points) => mapData.traffic(points),
    publish: (eventId, traffic) => room.publish(eventId, { type: 'traffic', traffic }),
    pollIntervalMs: opts.mapData?.trafficPollIntervalMs,
  });
  room = new RoomService({
    events,
    riders,
    routes,
    clock,
    minBroadcastIntervalMs: opts.minBroadcastIntervalMs,
    replay,
    privacy,
    onSample: (rider, state, ts) => recap.record(rider, state, ts),
    onWatchersChanged: (eventId, watcherCount) => trafficPoller.syncWatchers(eventId, watcherCount),
  });
  const simulator = new SimulatorService({ events, riders, room, routes, clock });
  const stravaStore = new StravaStore(db);
  const strava = {
    store: stravaStore,
    routeStore,
    clock,
    creds: opts.strava && 'creds' in opts.strava ? (opts.strava.creds ?? null) : stravaCredsFromConfig(),
    fetchImpl: opts.strava?.fetchImpl,
    oauthBase: opts.strava?.oauthBase,
    apiBase: opts.strava?.apiBase,
  };
  const update = new UpdateBridge(
    opts.update?.channel !== undefined ? opts.update.channel : processChannel(config.supervised),
    () => (events.list().some((e) => blocksUpdate(e, clock())) ? 'live_event' : video.isRendering() ? 'video_rendering' : null),
  );
  return {
    update,
    strava,
    adminPasscode: opts.adminPasscode ?? config.adminPasscode,
    clock,
    dataDir,
    routes,
    routeStore,
    events,
    riders,
    privacy,
    replay,
    chat,
    recap,
    video,
    videoPack,
    videoTools,
    osmPack,
    scene,
    map,
    hostSettings,
    room,
    trafficPoller,
    simulator,
    mapData,
    /** 停掉計時器（測試結束、server 關閉時） */
    dispose() {
      trafficPoller.stopAll();
      simulator.stopAll();
      video.dispose();
      videoTools.dispose();
      scene.dispose();
      recap.dispose();
      room.stop();
    },
  };
}
