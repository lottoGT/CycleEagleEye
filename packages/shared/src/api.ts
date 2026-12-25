/**
 * REST 與 WebSocket 路徑。server 與 web 都從這裡取，不要各自寫字串。
 *
 * 驗證方式：
 * - host：POST /api/auth/login 帶 ADMIN_PASSCODE，之後靠 httpOnly cookie
 * - rider：Authorization: Bearer <riderToken>
 * - spectator：查詢參數 ?t=<spectatorToken>
 */
import type { EventRegion, QuickChatId } from './schemas.js';

/** 開騎前測試定位成功後，多久提示車手先關閉 Traccar（規則見 schemas.ts 的 TrackerInfoResponse.lastPingAt） */
/** CycleEagleEye 在 Garmin Connect IQ 商店的正式頁面（2026-12-23 上架）；沒設 GARMIN_STORE_URL 時用這個 */
export const GARMIN_STORE_URL_DEFAULT = 'https://apps.garmin.com/apps/80d5a6ce-d0db-4717-91ff-a83e821d4b70';

export const TRACKER_TEST_TURN_OFF_AFTER_MS = 3 * 60_000;

export const API = {
  health: '/api/health',
  /** 前端啟動時取公開設定（Cesium / Google 3D Tiles 金鑰、哪些選用服務已啟用） */
  config: '/api/config',

  login: '/api/auth/login',
  logout: '/api/auth/logout',
  me: '/api/auth/me',

  events: '/api/events',
  event: (eventId: string) => `/api/events/${eventId}`,
  /** host：取得邀請與觀戰 token；POST 重新產生（舊連結失效） */
  eventLinks: (eventId: string) => `/api/events/${eventId}/links`,
  /** 以邀請或觀戰 token 讀活動公開資訊（加入頁、觀戰室用） */
  eventByToken: (token: string) => `/api/join/${token}`,
  /** POST：車手加入（JoinEventRequest；活動已滿回 409 event_full，撞名回 409 name_taken）；GET（host）：已加入的車手含配對碼，回 HostRider[] */
  joinEvent: (eventId: string) => `/api/events/${eventId}/riders`,
  /** host：GET/POST 列出及新增邀請，PATCH/DELETE 改名及撤銷 */
  supportVehicles: (eventId: string) => `/api/events/${eventId}/support`,
  supportVehicle: (eventId: string, id: string) => `/api/events/${eventId}/support/${id}`,
  /** 邀請 token 放 POST body；分享開關和位置回報均用 supportToken Bearer */
  supportJoin: '/api/support/join',
  supportSharing: '/api/support/sharing',
  supportPosition: '/api/support/position',
  /** Karoo 用配對碼換 riderToken */
  pairDevice: '/api/pair',
  /** POST：已加入的車手用名字 + 取回密碼拿回身分（RecoverRiderRequest → JoinEventResponse），規則見 schemas.ts */
  riderRecover: (eventId: string) => `/api/events/${eventId}/riders/recover`,
  /** rider：HTTP 上傳遙測（Karoo 與 WebSocket 斷線時的手機備援） */
  telemetry: (eventId: string) => `/api/events/${eventId}/telemetry`,
  /**
   * rider（Bearer）GET：車錶儀表板用的精簡狀態（RiderDashResponse）。Garmin 資料欄位與 Karoo 約每 15 秒輪詢一次。
   * 可加 ?afterChatId=<id> 只拿那則之後的聊天。活動不存在 404、憑證錯 401。
   */
  riderDash: (eventId: string) => `/api/events/${eventId}/dash`,
  /** 任何持有該活動 token 的人：輪詢房間快照（Karoo 地圖用） */
  snapshot: (eventId: string) => `/api/events/${eventId}/snapshot`,
  /** GET 重播軌跡（ReplayLog）：車手 Bearer、觀戰 ?t=、主辦人 cookie 都可以讀 */
  eventReplay: (eventId: string) => `/api/events/${eventId}/replay`,
  /** 主辦人設定（HostSettingsResponse；PATCH UpdateHostSettingsRequest） */
  hostSettings: '/api/host/settings',
  /**
   * 影片製作套件（契約見 videoPack.ts；只限主辦人＋本機）：GET 狀態（VideoPackStatusResponse）、
   * POST 開始下載（StartVideoPackDownloadRequest → 202 VideoPackStatusResponse）、DELETE 移除套件（或清掉錯誤狀態）。
   * videoPackCancel：POST 取消進行中的下載。
   */
  videoPack: '/api/video-pack',
  videoPackCancel: '/api/video-pack/cancel',
  /** 影片工具（契約見 videoTools.ts；只限主辦人）：GET 狀態；videoToolsRetry：POST 立刻重試下載。 */
  videoTools: '/api/video-tools',
  videoToolsRetry: '/api/video-tools/retry',
  /**
   * 離線地圖資料包（契約見 osmPack.ts；只限主辦人＋本機）：GET 狀態（OsmPackStatusResponse）、
   * POST 開始下載（StartOsmPackDownloadRequest → 202 OsmPackStatusResponse）、DELETE 移除（或清掉錯誤狀態）。
   * osmPackCancel：POST 取消進行中的下載。
   */
  osmPack: '/api/osm-pack',
  osmPackCancel: '/api/osm-pack/cancel',
  /**
   * 設定精靈（規則見 setup.ts）：GET SetupFieldsResponse、PUT UpdateSetupFieldsRequest。只接受本機請求；
   * 首次設定（沒有 ADMIN_PASSCODE）不用登入，之後要主辦人 cookie。
   */
  setupFields: '/api/setup/fields',
  /** POST：請桌面程式重新啟動 server（202；非 supervised 回 409） */
  setupRestart: '/api/setup/restart',
  /** GET SystemStatusResponse（本機＋主辦人；首次設定時本機即可） */
  systemStatus: '/api/setup/status',
  /**
   * 程式內更新（契約見 update.ts；只限主辦人＋本機）：GET UpdateStatusResponse；
   * POST check／install（InstallUpdateRequest）／cancel；PUT settings（UpdateSettingsRequest）。
   * POST、PUT 一律要求 Content-Type: application/json。
   */
  update: '/api/update',
  updateCheck: '/api/update/check',
  updateInstall: '/api/update/install',
  updateCancel: '/api/update/cancel',
  updateSettings: '/api/update/settings',
  /** 主辦人查詢路由引擎狀態（GET），啟動與下載（POST）均不收參數，回傳 BrouterRecoveryStatus */
  brouterStatus: '/api/brouter/status',
  brouterStart: '/api/brouter/start',
  brouterDownload: '/api/brouter/download',
  /** POST SetFunnelRequest → SystemStatusResponse（本機＋主辦人） */
  systemFunnel: '/api/setup/funnel',
  /** 主辦人的騎乘紀錄（RideLogResponse） */
  hostRideLog: '/api/host/ride-log',
  /** 主辦人重新開放對外連結（ReopenLinksResponse） */
  eventReopenLinks: (eventId: string) => `/api/events/${eventId}/reopen-links`,
  /**
   * 主辦人提早完成活動（POST，無 body，回 RideEvent）。規則見 rideLog.ts 的 FinishEvent 註解。
   */
  eventFinish: (eventId: string) => `/api/events/${eventId}/finish`,
  /**
   * 主辦人的垃圾桶：POST 移到垃圾桶、DELETE 從垃圾桶還原，都回 RideEvent。規則見 rideLog.ts 的 Trash 註解。
   * 垃圾桶清單：GET hostRideLog?trash=1。
   */
  eventTrash: (eventId: string) => `/api/events/${eventId}/trash`,
  /** 與 snapshot 相同的憑證：讀這個活動的路線（車手頁、觀戰室、Karoo 用）；活動沒有路線回 404 可加 ?maxPoints=N（2–100000）取得抽稀後的路線。 */
  eventRoute: (eventId: string) => `/api/events/${eventId}/route`,
  /**
   * 與 eventRoute 相同的憑證：下載這個活動的路線檔，給車手匯入 Garmin Connect／Karoo。
   * 沿線地點（eventPois 的結果）寫進檔案：FIT 為 course point、GPX 為 wpt；地點太多時依 ROUTE_FILE_MAX_COURSE_POINTS 挑選。
   * 活動沒有路線回 404。
   */
  eventRouteFile: (eventId: string, format: 'gpx' | 'fit') => `/api/events/${eventId}/route.${format}`,
  /**
   * rider（Bearer）：
   * - PATCH 更改自己的資料與公開設定，body 為 UpdateRiderSettingsRequest，回 Rider；
   * - DELETE 退出活動：刪除這位車手（含 token、配對碼、Traccar 識別碼），從房間移除並廣播，回 204。
   *   退出後同一支手機可以再用邀請連結重新加入。活動結束後仍可退出。
   */
  riderMe: (eventId: string) => `/api/events/${eventId}/riders/me`,
  /**
   * rider（Bearer）：POST「完成約騎」、DELETE「繼續騎」（只在活動進行中），都回 Rider。冪等。規則見 Rider.finishedAt。
   * 和 DELETE riderMe（退出活動，會刪掉資料）不同：完成約騎不刪任何資料。
   */
  riderFinish: (eventId: string) => `/api/events/${eventId}/riders/me/finish`,
  /** rider（Bearer）：GET／PUT 自己的隱私區（RiderPrivacyZones），規則見 privacy.ts */
  riderPrivacyZones: (eventId: string) => `/api/events/${eventId}/riders/me/privacy-zones`,
  /**
   * host：DELETE 移除某位車手（清掉重複加入留下的殘影），效果與車手自己退出相同，回 204。
   * 伺服器必須先註冊 riderMe 的路由，避免 `me` 被當成 riderId。
   */
  eventRider: (eventId: string, riderId: string) => `/api/events/${eventId}/riders/${riderId}`,
  /** rider（Bearer）：取得（第一次呼叫時產生）Traccar Client 的裝置識別碼與設定網址，回 TrackerInfoResponse */
  riderTracker: (eventId: string) => `/api/events/${eventId}/tracker`,
  /** Traccar Client 的 OsmAnd 接收端點（GET 查詢、POST 表單或 JSON 都收），憑證是 id 參數（trackerId） */
  traccar: '/api/traccar',
  /** host 開發用：POST 啟動（SimulatorStartRequest）、DELETE 停止、GET 狀態，皆回 SimulatorStatus */
  simulator: (eventId: string) => `/api/events/${eventId}/simulator`,

  routes: '/api/routes',
  route: (routeId: string) => `/api/routes/${routeId}`,
  compareRoutes: '/api/routes/compare-signals',
  planRoute: '/api/routes/plan',
  importRoute: '/api/routes/import',
  exportRoute: (routeId: string, format: 'gpx' | 'tcx' | 'fit') =>
    `/api/routes/${routeId}/export.${format}`,
  searchPlaces: '/api/places/search',
  /** 車手 Bearer，查詢只放 POST body（RiderPlaceSearchRequest → PlaceSearchResponse） */
  riderPlaceSearch: (eventId: string) => `/api/events/${eventId}/riders/me/places/search`,
  /** 解析 Google 地圖分享連結成座標（主辦人） */
  resolveMapLink: '/api/places/resolve-link',

  /**
   * 沿線資料（map-data）。route* 只給主辦人，可加 ?at=<epoch ms> 指定天氣的出發時間；
   * event* 的憑證與 eventRoute 相同（車手 Bearer、觀戰 ?t=、主辦人 cookie），天氣以活動開始時間為出發時間；
   * draft* 是主辦人編輯中還沒存的路線，POST DraftCorridorRequest。
   */
  routePois: (routeId: string) => `/api/routes/${routeId}/pois`,
  routeCctv: (routeId: string) => `/api/routes/${routeId}/cctv`,
  routeWeather: (routeId: string) => `/api/routes/${routeId}/weather`,
  eventPois: (eventId: string) => `/api/events/${eventId}/pois`,
  eventCctv: (eventId: string) => `/api/events/${eventId}/cctv`,
  /**
   * GET ?lat=&lng=&radiusM=（radiusM 選填，預設 NEARBY_CCTV_DEFAULT_RADIUS_M，上限 NEARBY_CCTV_MAX_RADIUS_M）：
   * 該位置附近的攝影機，回 NearbyCctvResponse。憑證與 eventCctv 相同。不需要活動有路線。
   */
  eventCctvNear: (eventId: string) => `/api/events/${eventId}/cctv/near`,
  eventWeather: (eventId: string) => `/api/events/${eventId}/weather`,
  /** 沿線路名與經過的鄉鎮市區（RouteRoadLabelsResponse）。憑證規則同 routePois／eventPois／draftPois */
  routeRoadLabels: (routeId: string) => `/api/routes/${routeId}/road-labels`,
  eventRoadLabels: (eventId: string) => `/api/events/${eventId}/road-labels`,
  draftRoadLabels: '/api/mapdata/draft/road-labels',
  /** 活動路線即時車流（RouteTrafficResponse）：觀戰 ?t=、車手 Bearer、主辦人 cookie 皆可讀 */
  eventTraffic: (eventId: string) => `/api/events/${eventId}/traffic`,
  /** 沿線道路管制與即時事件（RouteRoadAlertsResponse，只限主辦人） */
  routeRoadAlerts: (routeId: string) => `/api/routes/${routeId}/road-alerts`,
  /** 活動路線道路管制與即時事件（RouteRoadAlertsResponse）：觀戰 ?t=、車手 Bearer、主辦人 cookie 皆可讀 */
  eventRoadAlerts: (eventId: string) => `/api/events/${eventId}/road-alerts`,
  draftRoadAlerts: '/api/mapdata/draft/road-alerts',
  /**
   * 活動回顧與紀念影片（契約見 recap.ts）。活動結束後才開放（startsAt 之後也可以先上傳照片）。
   * eventRecap：GET RecapData（車手 Bearer、觀戰 ?t=、主辦人 cookie；主辦人可加 ?riderId= 取得該車手的成績；影片產生器用 ?rt=）。
   * eventRecapPhotos：GET 列表（同上的憑證）；POST 上傳（車手 Bearer 或主辦人，multipart，大小上限 RECAP_PHOTO_MAX_BYTES，不受一般 256 KB 限制）。
   * eventRecapPhoto：PATCH 改位置或說明、DELETE 刪除（上傳者本人或主辦人）。
   * recapPhotoImage：照片檔（簽章網址，由 RecapPhoto.imageUrl 提供）。
   * eventRiderEffort：GET RiderEffort（車手 Bearer 只能看自己；主辦人加 ?riderId=）。觀戰者 403。
   * eventRecapVideos：POST 建立影片工作（CreateRecapVideoRequest → RecapVideoJob）；GET 自己的工作列表（主辦人看全部）。
   *   觀戰者（?t=）只能 GET，而且只看到已完成的公版（riderId 為 null 的 cute 與 realistic），不能建立。
   * eventRecapVideo：GET 單一工作狀態。eventRecapVideoCancel：POST 取消（只有主辦人；等待地圖資料、排隊或產生中的工作，回取消後的 RecapVideoJob）。
   * recapVideoFile：MP4 下載（簽章網址，由 RecapVideoJob.downloadUrl 提供）。
   */
  eventRecap: (eventId: string) => `/api/events/${eventId}/recap`,
  eventRecapPhotos: (eventId: string) => `/api/events/${eventId}/recap/photos`,
  eventRecapPhoto: (eventId: string, photoId: string) => `/api/events/${eventId}/recap/photos/${photoId}`,
  recapPhotoImage: (photoId: string) => `/api/recap/photos/${photoId}.jpg`,
  eventRiderEffort: (eventId: string) => `/api/events/${eventId}/recap/effort`,
  eventRecapVideos: (eventId: string) => `/api/events/${eventId}/recap/videos`,
  eventRecapVideo: (eventId: string, jobId: string) => `/api/events/${eventId}/recap/videos/${jobId}`,
  eventRecapVideoCancel: (eventId: string, jobId: string) => `/api/events/${eventId}/recap/videos/${jobId}/cancel`,
  recapVideoFile: (jobId: string) => `/api/recap/videos/${jobId}.mp4`,
  /**
   * 團騎紀念片（手繪風）的場景資料 RecapScene（契約見 recapScene.ts）。只給主辦人 cookie 與影片產生器的 ?rt=；
   * 車手與觀戰者拿不到（裡面有截斷資訊與全隊功率）。活動結束後才有，server 會快取。
   */
  eventRecapScene: (eventId: string) => `/api/events/${eventId}/recap/scene`,
  /** 3D 地圖版的地圖圖層（RecapMapLayer），權限同 eventRecapScene */
  eventRecapMap: (eventId: string) => `/api/events/${eventId}/recap/map`,
  /**
   * 聊天室。GET 讀全部訊息（ChatHistoryResponse；車手或補給車 supportToken 用 Bearer、觀戰 ?t=、主辦人 cookie 都可以讀，活動結束後仍可讀，重播用）。
   * POST 發言（SendChatRequest → 201 ChatMessage）。只有在 [startsAt - TELEMETRY_OPENS_BEFORE_START_MS, endsAt + CHAT_OPEN_AFTER_END_MS]
   * 之間可以發言（補給車限 endsAt 之前），其他時間回 409 chat_closed；太快回 429 chat_too_fast；被禁言回 403 chat_muted。
   */
  eventChat: (eventId: string) => `/api/events/${eventId}/chat`,
  /** host：DELETE 刪除一則訊息，回 204 並廣播 chat_deleted */
  eventChatMessage: (eventId: string, messageId: string) => `/api/events/${eventId}/chat/${messageId}`,
  /** host：POST 禁言、DELETE 解除（body 都是 ChatMuteRequest），回 204。伺服器要先註冊這條再註冊 eventChatMessage，避免 mute 被當成 messageId */
  eventChatMute: (eventId: string) => `/api/events/${eventId}/chat/mute`,
  draftPois: '/api/mapdata/draft/pois',
  draftCctv: '/api/mapdata/draft/cctv',
  draftWeather: '/api/mapdata/draft/weather',
  /** 熱門補給點（主辦人）：GET 全部、POST 新增。車手與觀戰者透過沿線補給點拿到走廊內的 */
  favoritePois: '/api/pois/favorites',
  /** PATCH 修改、DELETE 刪除，只限主辦人 */
  favoritePoi: (id: string) => `/api/pois/favorites/${id}`,
  /**
   * 攝影機目前的單張 JPEG。網址由 CCTV 清單回傳（CctvCamera.snapshotUrl，附有期限的簽章），
   * 前端直接放進 <img>；主辦人登入時不帶簽章也可以。取不到畫面回 502 cctv_unavailable，絕不回假畫面。
   */
  cctvSnapshot: (cameraId: string) => `/api/cctv/${cameraId}/snapshot`,
  /** CCTV 即時畫面（MJPEG 轉送），和 snapshot 一樣用 ?exp=&sig= 簽名 */
  cctvStream: (cameraId: string) => `/api/cctv/${cameraId}/stream`,
  /** Karoo 擴充安裝檔，給 Hammerhead App 分享安裝用（公開，不需要登入） */
  karooApk: '/downloads/cgel-karoo.apk',

  /** 主辦人的 Strava 連線狀態（StravaStatus） */
  stravaStatus: '/api/strava/status',
  /** 瀏覽器導向這裡開始 OAuth（302 到 Strava）；完成後 callback 會導回 /routes/strava */
  stravaConnect: '/api/strava/connect',
  /** POST 中斷連線：刪除本機存的 token 並通知 Strava 撤銷授權 */
  stravaDisconnect: '/api/strava/disconnect',
  stravaCallback: '/api/strava/callback',
  stravaRoutes: '/api/strava/routes',
  stravaImport: (stravaRouteId: string) => `/api/strava/routes/${stravaRouteId}/import`,
} as const;

export const MAX_SUPPORT_VEHICLES = 10;

export const WS_PATH = '/ws';

/** 匯入與匯出檔案上限，Karoo / Garmin / Strava 都收得下 */
export const MAX_ROUTE_FILE_BYTES = 25 * 1024 * 1024;

/** 每場活動預設車手人數上限（1..MAX_RIDERS_LIMIT） */
export const DEFAULT_MAX_RIDERS = 200;
export const MAX_RIDERS_LIMIT = 1000;

/** 超過這個時間沒有回報（定位或心跳），車手顯示為離線 */
export const RIDER_OFFLINE_AFTER_MS = 30_000;

/** 車手端 WebSocket 心跳間隔，必須明顯小於 RIDER_OFFLINE_AFTER_MS */
export const HEARTBEAT_INTERVAL_MS = 10_000;

/** 超過這個速度視為 GPS 跳點，速度當作未知（108 km/h，長下坡也很難超過） */
export const MAX_PLAUSIBLE_SPEED_MPS = 30;

/** 估算功率超過這個值視為無效（與 TelemetryReport.powerW 的上限一致） */
export const MAX_PLAUSIBLE_POWER_W = 2500;

/**
 * 相鄰車手的路線里程差超過這個距離就拆成不同集團。
 * 15 m 是使用者指定的值；手機 GPS 的誤差約 5–10 m，實測若集團頻繁分合再調整或加上延遲判定。
 */
export const GROUP_SPLIT_GAP_M = 15;

/** 活動開始前多久開始接受定位（讓車手在集合點就能先連上） */
export const TELEMETRY_OPENS_BEFORE_START_MS = 30 * 60_000;

/** HTTP 遙測一次最多幾筆 */
export const MAX_TELEMETRY_BATCH = 50;

/** WebSocket 房間快照廣播的最短間隔 */
export const SNAPSHOT_MIN_INTERVAL_MS = 1000;

/** 離路線超過這個距離，routeDistM 為 null */
export const ROUTE_MAX_OFFSET_M = 100;

/** 線上且有位置的車手中，不在路線上的比例超過這個值就考慮切到自由騎 */
export const FREE_RIDE_ENTER_RATIO = 0.5;
/** 在路線上的比例達到這個值就考慮切回路線模式 */
export const FREE_RIDE_EXIT_RATIO = 0.7;
/** 條件要連續成立這麼久才切換，避免來回跳 */
export const FREE_RIDE_HYSTERESIS_MS = 60_000;

/** 沿線補給點（Overpass）的走廊寬度：離路線這麼近才列出 */
export const POI_CORRIDOR_M = 300;
/** 熱門補給點的走廊寬度：常在岔出去一點的巷子裡，放寬一些 */
export const FAVORITE_CORRIDOR_M = 1000;
/** 沿線 CCTV 的走廊寬度 */
export const CCTV_CORRIDOR_M = 200;
/** 沿線道路即時事件的走廊寬度 */
export const ROAD_ALERTS_CORRIDOR_M = 200;
/** 即時車流：SectionShape 投影容差（公尺）與最大切線夾角（度） */
export const TRAFFIC_SECTION_CORRIDOR_M = 100;
export const TRAFFIC_SECTION_MAX_ANGLE_DEG = 45;
/** 即時車流：VD 偵測器比對半徑（公尺） */
export const TRAFFIC_VD_CORRIDOR_M = 300;
/** 即時車流：靜態圖資快取時間（24 小時）與動態輪詢間隔（3 分鐘） */
export const TRAFFIC_STATIC_TTL_MS = 24 * 60 * 60_000;
export const TRAFFIC_POLL_INTERVAL_MS = 3 * 60_000;
/** 即時車流：TDX 月配額達 95% 暫停門檻時的提示訊息 */
export const TRAFFIC_QUOTA_PAUSED_WARNING = '車流更新已暫停（本月用量將滿）';
/** 氣象測站離路線這麼近才列出（山區測站少） */
export const WEATHER_STATION_CORRIDOR_M = 5000;
/** 天氣預報沿線每隔多遠取一點 */
export const WEATHER_SAMPLE_EVERY_M = 5000;
/** CCTV 單張畫面在前端多久重新整理一次 */
export const CCTV_REFRESH_MS = 5000;

/** 各國範圍（含離島與一點外海）；觀戰室與預覽的鏡頭不能移出所選國家 */
export const REGION_BOUNDS: Record<EventRegion, { label: string; south: number; west: number; north: number; east: number }> = {
  // 含金門、馬祖、蘭嶼
  TW: { label: '台灣', south: 21.7, west: 118.0, north: 26.5, east: 122.3 },
  // 與那國島到北海道
  JP: { label: '日本', south: 24.0, west: 122.8, north: 45.7, east: 146.0 },
  // 濟州島到獨島
  KR: { label: '韓國', south: 33.0, west: 124.5, north: 38.7, east: 132.0 },
};

/** 附近攝影機查詢（API.eventCctvNear） */
export const NEARBY_CCTV_DEFAULT_RADIUS_M = 3000;
export const NEARBY_CCTV_MAX_RADIUS_M = 10_000;
export const NEARBY_CCTV_MAX = 5;

/** 聊天室 */
export const CHAT_MAX_CHARS = 80;
export const CHAT_NICKNAME_MAX_CHARS = 16;
/** 同一個發言者（車手、觀戰裝置、主辦人）兩則訊息的最短間隔 */
export const CHAT_MIN_INTERVAL_MS = 2000;
/** 每場活動最多保留幾則；超過時刪最舊的 */
export const CHAT_HISTORY_MAX = 2000;
/** 活動結束後還能聊多久（騎完在咖啡店聊天） */
export const CHAT_OPEN_AFTER_END_MS = 2 * 60 * 60_000;
/** 車手頁：時速低於這個值（停車）才開放打字，騎乘中只能用快速訊息 */
export const CHAT_RIDER_TYPING_MAX_SPEED_KMH = 3;
export const QUICK_CHAT_TEXT: Record<QuickChatId, string> = {
  ok: '收到',
  wait: '等我一下',
  bonk: '我爆了',
  mechanical: '機械故障了',
  cheer: '加油！',
  turn_wait: '待轉',
  left: '左轉',
  right: '右轉',
  look: '注意路邊有妹子',
  pull: '沒力了換人破風',
};

/** API.riderDash 回傳的聊天則數上限與每則文字上限（車錶記憶體小） */
export const DASH_CHAT_LIMIT = 5;
export const DASH_CHAT_TEXT_MAX = 60;
/** 車錶輪詢 API.riderDash 的建議間隔（毫秒） */
export const DASH_POLL_MS = 15_000;

/**
 * 匯出給車錶的路線檔最多放幾個沿線地點。Edge 一條路線約 200 個 course point（含 Garmin 自動產生的轉彎提示），
 * 部分手錶只有 50；保守取 50，留空間給轉彎提示。
 */
export const ROUTE_FILE_MAX_COURSE_POINTS = 50;
