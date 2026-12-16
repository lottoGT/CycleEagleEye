/**
 * 共用資料契約。server、web、Karoo 擴充都以這份為準。
 * 單位寫在欄位名稱裡：M = 公尺、Kph = 公里/小時、Mps = 公尺/秒、W = 瓦、Bpm = 每分鐘心跳。
 * 時間一律是 epoch 毫秒（number），活動的日期時間由前端以 Asia/Taipei 顯示。
 */
import { z } from 'zod';
import { DEFAULT_MAX_RIDERS, MAX_RIDERS_LIMIT } from './api.js';
import { MapDataSource, MapDataSourceStatus } from './mapDataTypes.js';
import { RouteTrafficResponse } from './traffic.js';

// ───────────────────────── 路線 ─────────────────────────

export const FEW_SIGNAL_PROFILES = ['fastbike_fewsignals_low', 'fastbike_fewsignals', 'fastbike_fewsignals_high'] as const;
export const RoutingProfile = z.enum(['fastbike', 'trekking', 'moto', 'hiking', ...FEW_SIGNAL_PROFILES]);
export type RoutingProfile = z.infer<typeof RoutingProfile>;

export const RoutePoint = z.object({
  lat: z.number(),
  lng: z.number(),
  /** 海拔（公尺）。只能來自 BRouter/SRTM 或匯入檔，沒有就是 null，不可捏造 */
  eleM: z.number().nullable(),
  /** 從起點累積的距離（公尺） */
  distM: z.number(),
  /** 該點的坡度（%），由伺服器以前後視窗計算 */
  gradePct: z.number(),
});
export type RoutePoint = z.infer<typeof RoutePoint>;

export const Waypoint = z.object({
  lat: z.number(),
  lng: z.number(),
  name: z.string().optional(),
});
export type Waypoint = z.infer<typeof Waypoint>;

export const RouteSource = z.enum(['planned', 'gpx', 'tcx', 'fit', 'strava']);
export type RouteSource = z.infer<typeof RouteSource>;

/**
 * 紀念影片的站點（2026-11-27 使用者要求）：主辦人在 2D 路線編輯器插點，指定登山王、衝刺王的終點。
 * - 存經緯度（路線重新規劃後仍有效）；server 讀路線時投影到路線上算 distM，離路線超過 200 m 的站點 distM 為 null，
 *   編輯器要標示「不在路線上」，回顧與影片忽略它。
 * - 排名依每位車手（截斷後的軌跡）第一次通過該站點的先後，與現行登山王相同的到達時刻內插。
 * - 路線有 kom 站點時，回顧的登山王榜改用站點（每個站點一個榜）；沒有就沿用自動找最高點的舊規則。sprint 同理，沒有就不出衝刺榜。
 * - 每條路線最多 ROUTE_MARKERS_MAX 個。只有用圖釘建立的路線與匯入的路線都可以設。
 */
export const ROUTE_MARKERS_MAX = 10;
export const RouteMarkerKind = z.enum(['kom', 'sprint']);
export type RouteMarkerKind = z.infer<typeof RouteMarkerKind>;
export const RouteMarker = z.object({
  id: z.string().min(1).max(40),
  kind: RouteMarkerKind,
  /** 顯示在影片與回顧的名稱，例如「大坑 5 號步道口」；空白時用「登山王 1」「衝刺 1」 */
  name: z.string().trim().max(30),
  lat: z.number(),
  lng: z.number(),
  /** server 回傳時才有：投影到路線的里程；不在路線上為 null。前端送來時忽略 */
  distM: z.number().nullable().optional(),
});
export type RouteMarker = z.infer<typeof RouteMarker>;

export const Route = z.object({
  id: z.string(),
  name: z.string(),
  source: RouteSource,
  profile: RoutingProfile.nullable(),
  /** 使用者放的圖釘；匯入的路線為空陣列 */
  waypoints: z.array(Waypoint),
  points: z.array(RoutePoint),
  distanceM: z.number(),
  ascentM: z.number(),
  descentM: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** 紀念影片的登山王、衝刺王站點（規則見 RouteMarker 註解）；舊路線不帶 */
  markers: z.array(RouteMarker).optional(),
});
export type Route = z.infer<typeof Route>;

/** 列表用，不含 points */
export const RouteSummary = Route.omit({ points: true, waypoints: true });
export type RouteSummary = z.infer<typeof RouteSummary>;

export const PlanRouteRequest = z.object({
  waypoints: z.array(Waypoint).min(2),
  profile: RoutingProfile.default('fastbike'),
});
export type PlanRouteRequest = z.infer<typeof PlanRouteRequest>;

// ───────────────────────── 活動 ─────────────────────────

/** scheduled：尚未開始；live：開始到結束時間之間，接受定位；ended：結束，拒收定位 */
export const EventStatus = z.enum(['scheduled', 'live', 'ended']);
export type EventStatus = z.infer<typeof EventStatus>;

/** 活動所在國家；觀戰室與預覽的 3D 鏡頭限制在這個國家的範圍內（範圍見 api.ts 的 REGION_BOUNDS） */
export const EventRegion = z.enum(['TW', 'JP', 'KR']);
export type EventRegion = z.infer<typeof EventRegion>;

export const RideEvent = z.object({
  id: z.string(),
  title: z.string().min(1),
  description: z.string(),
  /** 規則與免責條款，逐條顯示；車手加入前必須勾選同意 */
  rules: z.array(z.string()),
  meetingPoint: z.string(),
  startsAt: z.number(),
  endsAt: z.number(),
  routeId: z.string().nullable(),
  region: EventRegion,
  /** 每場活動車手人數上限（1–1000，預設 DEFAULT_MAX_RIDERS = 200） */
  maxRiders: z.number().int().min(1).max(MAX_RIDERS_LIMIT),
  /**
   * 每位車手可上傳的回顧照片張數，0..30（RECAP_PHOTOS_PER_RIDER_LIMIT）。
   * 沒有設定時用 RECAP_PHOTOS_PER_RIDER_MAX（8）。
   */
  recapPhotosPerRider: z.number().int().min(0).max(30).optional(),
  status: EventStatus,
  createdAt: z.number(),
  /**
   * 領騎人（2026-11-27 使用者要求）：主辦人指定的車手 id；null 或不帶 = 沒有指定。
   * 紀念影片的主鏡頭追蹤領騎人所在的集團。集團整體改路線時，主辦人在控制頁換人。
   * 必須是這個活動的車手，否則 PATCH 回 400 invalid_leader；該車手被移除或退出時自動變回 null。
   */
  leaderRiderId: z.string().nullable().optional(),
  /**
   * 偏離領騎人多遠（公里）就暫停追蹤那位車手；null 或不帶 = 全程追蹤所有人（預設，適合雙塔、三塔這類落差很大的活動）。
   * 沒有指定領騎人時不作用。規則見 RiderState.trackingPaused。
   */
  leaderTrackingRadiusKm: z.number().min(1).max(200).nullable().optional(),
  /**
   * 起終點隱私（公尺）：每位車手軌跡的頭尾各這麼長，不給其他人看（規則見 privacy.ts）。不帶 = PRIVACY_ENDPOINT_DEFAULT_M（300）；0 = 關閉。
   */
  privacyEndpointM: z.number().int().min(0).max(2000).optional(),
  /** 主辦人移到垃圾桶的時間；沒有在垃圾桶為 null 或不帶。規則見 rideLog.ts 的 Trash 註解 */
  trashedAt: z.number().nullable().optional(),
});
export type RideEvent = z.infer<typeof RideEvent>;

/** 主辦人可以設定的活動欄位 */
const EventFields = RideEvent.pick({
  title: true,
  description: true,
  rules: true,
  startsAt: true,
  endsAt: true,
  routeId: true,
  region: true,
  maxRiders: true,
  recapPhotosPerRider: true,
  privacyEndpointM: true,
  leaderRiderId: true,
  leaderTrackingRadiusKm: true,
}).extend({
  /** 建立／修改活動時集合點必填（去掉前後空白後 1–120 字）；RideEvent 維持寬鬆以相容舊活動 */
  meetingPoint: z.string().trim().min(1).max(120),
});

export const CreateEventRequest = EventFields.extend({
  /** 沒給就是台灣 */
  region: EventRegion.default('TW'),
  /** 沒給就是 DEFAULT_MAX_RIDERS（200） */
  maxRiders: z.number().int().min(1).max(MAX_RIDERS_LIMIT).default(DEFAULT_MAX_RIDERS),
});
export type CreateEventRequest = z.input<typeof CreateEventRequest>;

/** GET API.events 的每一筆：活動加上已加入的車手人數（含模擬車手） */
export const HostEventSummary = RideEvent.extend({
  riderCount: z.number().int().min(0),
});
export type HostEventSummary = z.infer<typeof HostEventSummary>;

/** 只有主辦人拿得到；兩個 token 分別組成車手邀請連結與觀戰連結 */
export const EventLinks = z.object({
  riderInviteToken: z.string(),
  spectatorToken: z.string(),
});
export type EventLinks = z.infer<typeof EventLinks>;

// ───────────────────────── 車手 ─────────────────────────

/** 'garmin'：Garmin Edge 的 Connect IQ 資料欄位（經手機 Garmin Connect App 轉送 HTTP） */
export const TelemetrySource = z.enum(['phone', 'karoo', 'garmin', 'simulator']);
export type TelemetrySource = z.infer<typeof TelemetrySource>;

export const Rider = z.object({
  id: z.string(),
  eventId: z.string(),
  name: z.string().min(1).max(24),
  /** 新車手一律 'letter'（顯示名字首字）；舊資料保留原值 */
  avatarId: z.string(),
  /** 伺服器依加入順序分配，地圖光點與排名榜頭像框共用 */
  color: z.string(),
  /** 車手自填，沒填是 null */
  heightCm: z.number().nullable(),
  /** 車手自填；沒填用 DEFAULT_RIDER_WEIGHT_KG（70）。功率估算與 W/kg 用 */
  weightKg: z.number(),
  ftpW: z.number(),
  shareHeartRate: z.boolean(),
  sharePower: z.boolean(),
  /** 相容舊版 Karoo：= shareHeartRate && sharePower。新程式不要讀它 */
  shareMetrics: z.boolean(),
  joinedAt: z.number(),
  /**
   * 車手按「完成約騎」的時間；還在騎為 null 或不帶（API.riderFinish）。
   * 完成後：server 拒收這位車手的遙測（HTTP 409 rider_finished、WS error rider_finished），車手端停止定位；
   * 已記錄的資料全部保留，照常出現在名次（以最後位置）、回顧與影片。活動進行中可以按「繼續騎」取消。
   */
  finishedAt: z.number().nullable().optional(),
});
export type Rider = z.infer<typeof Rider>;

/** 取回密碼：4–64 字。不檢查強度，只在 UI 提醒不要用常用密碼 */
export const RecoveryPassword = z.string().min(4).max(64);

/**
 * 同一活動的車手名字不可重複（前後空白去掉、不分大小寫）：加入或改名撞名回 409 name_taken，
 * 網頁提示「這個名字已經有人用了；如果是你本人，請用『我已經加入過』取回」。
 */
export const JoinEventRequest = z.object({
  inviteToken: z.string(),
  name: z.string().min(1).max(24),
  /** 不填 = 'letter'；填了也只接受 'letter' 或 AVATARS 裡的 id */
  avatarId: z.string().optional(),
  heightCm: z.number().min(120).max(220).optional(),
  weightKg: z.number().min(30).max(200).optional(),
  ftpW: z.number().min(50).max(600).optional(),
  /** 不填 = true */
  shareHeartRate: z.boolean().optional(),
  /** 不填 = true */
  sharePower: z.boolean().optional(),
  /** 舊版欄位：只有在上面兩個都沒給時才用，兩者都等於它 */
  shareMetrics: z.boolean().optional(),
  acceptedRules: z.literal(true),
  /**
   * 取回密碼（2026-11-27 使用者要求）：車手關掉網頁、換瀏覽器或換手機後，用「名字 + 這組密碼」取回身分與配對碼
   * （API.riderRecover）。網頁加入時必填，舊版客戶端可以不帶。server 只存雜湊（scrypt），不可記錄或回傳明文。
   * 加入頁要提醒：不要用常用密碼，設一組外洩也無妨的。
   */
  recoveryPassword: RecoveryPassword.optional(),
});
export type JoinEventRequest = z.infer<typeof JoinEventRequest>;

/**
 * POST API.riderRecover(eventId)：用名字 + 取回密碼拿回同一位車手。
 * - 成功回 JoinEventResponse：發一組新的 riderToken（舊的照樣有效，車手可以多台裝置），pairingCode 不變。
 * - 名字比對：前後空白去掉、不分大小寫。名字不存在、密碼錯、該車手沒設密碼，一律 401 invalid_credentials（不透露哪個錯）。
 * - 同一活動同一名字 15 分鐘內錯 5 次：429 too_many_attempts，直到視窗過去。
 * - 活動已結束仍可取回（看回顧、上傳照片）；對外連結失效或在垃圾桶時照 eventAccess 規則回 410。
 */
export const RecoverRiderRequest = z.object({
  inviteToken: z.string(),
  name: z.string().trim().min(1).max(24),
  recoveryPassword: z.string().min(1).max(64),
});
export type RecoverRiderRequest = z.infer<typeof RecoverRiderRequest>;

/** riderToken 是車手之後上傳定位的憑證，存在車手自己的裝置；Karoo 以 pairingCode 配對同一位車手 */
export const JoinEventResponse = z.object({
  rider: Rider,
  riderToken: z.string(),
  pairingCode: z.string(),
});
export type JoinEventResponse = z.infer<typeof JoinEventResponse>;

/** 主辦人後台看到的車手：多了配對碼（現場協助車手配對 Karoo）與是否為模擬器假車手 */
export const HostRider = Rider.extend({
  pairingCode: z.string(),
  /** 這位車手有沒有設取回密碼（主辦人現場提醒用；不可回傳密碼本身） */
  hasRecoveryPassword: z.boolean().optional(),
  simulated: z.boolean(),
  /** Traccar Client 裝置識別碼（現場協助用）；車手還沒設定 Traccar 時為 null */
  trackerId: z.string().nullable(),
});
export type HostRider = z.infer<typeof HostRider>;

// ───────────────────────── 遙測 ─────────────────────────

/** 車手裝置 → 伺服器。手機只會有位置類欄位；Karoo 會帶心率、功率、踏頻 */
export const TelemetryReport = z.object({
  ts: z.number(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  eleM: z.number().optional(),
  speedMps: z.number().min(0).optional(),
  headingDeg: z.number().min(0).max(360).optional(),
  accuracyM: z.number().min(0).optional(),
  hrBpm: z.number().int().min(20).max(250).optional(),
  powerW: z.number().int().min(0).max(2500).optional(),
  cadenceRpm: z.number().int().min(0).max(250).optional(),
  source: TelemetrySource,
});
export type TelemetryReport = z.infer<typeof TelemetryReport>;

/** 伺服器 → 所有人。一位車手目前的狀態 */
export const RiderState = z.object({
  riderId: z.string(),
  lat: z.number(),
  lng: z.number(),
  eleM: z.number().nullable(),
  headingDeg: z.number().nullable(),
  /** 速度未知時為 null（例如手機的第一筆定位沒有回報速度），不可填 0 */
  speedKph: z.number().nullable(),
  /** 投影到路線上的里程（公尺）；偏離路線太遠或活動沒有路線時為 null */
  routeDistM: z.number().nullable(),
  /** 從第一筆位置起累計騎了多遠（公尺，伺服器用前後位置的直線距離加總）；還沒有位置為 null */
  riddenM: z.number().nullable(),
  /** 沒公開或沒有心率帶時為 null，前端就不顯示 */
  hrBpm: z.number().nullable(),
  powerW: z.number().nullable(),
  /** true = powerW 是用速度、坡度、體重估算的，不是功率計量到的 */
  powerEstimated: z.boolean(),
  wPerKg: z.number().nullable(),
  /** 迴轉（rpm）。裝置沒回報、或車手不公開心率或功率時為 null 或不帶；舊快照沒有這個欄位 */
  cadenceRpm: z.number().nullable().optional(),
  /** 1 起算；沒有路線里程時為 null */
  rank: z.number().int().nullable(),
  gapToLeaderM: z.number().nullable(),
  gapToLeaderS: z.number().nullable(),
  groupId: z.string().nullable(),
  source: TelemetrySource,
  lastSeenAt: z.number(),
  /** 超過一段時間沒回報就是 false，光點變暗 */
  online: z.boolean(),
  /**
   * 暫停追蹤：活動設了 leaderTrackingRadiusKm 且有領騎人位置時，這位車手離領騎人超過半徑就是 true，
   * 回到半徑的 80% 以內變回 false（遲滯，避免在邊界來回跳）。距離：兩人都投影到路線上用路線里程差，否則用直線距離。
   * 暫停期間：server 照收位置但只用來判斷何時回來；快照裡的 lat/lng/路線里程停在暫停前最後一個位置，
   * 不寫進重播與回顧軌跡，不參與分組。領騎人自己永遠不暫停。沒帶 = false。
   */
  trackingPaused: z.boolean().optional(),
});
export type RiderState = z.infer<typeof RiderState>;

/** 距離拉開後自動形成的集團，依路線里程由前到後排序 */
export const RiderGroup = z.object({
  id: z.string(),
  /** 例如「領先集團」「主集團」「落後集團」 */
  label: z.string(),
  riderIds: z.array(z.string()),
  /** 該組最前面那位的路線里程；free 模式放該組最前面那位的 riddenM */
  leadRouteDistM: z.number(),
  /** 與前一個集團的差距；第一個集團為 0 */
  gapToAheadM: z.number(),
});
export type RiderGroup = z.infer<typeof RiderGroup>;

// 補給車獨立於車手，不接收生理數據，也不加入排名或重播。
export const SupportPosition = TelemetryReport.pick({
  lat: true, lng: true, ts: true, headingDeg: true, speedMps: true, accuracyM: true,
}).strict();
export type SupportPosition = z.infer<typeof SupportPosition>;

export const SupportNameRequest = z.object({ name: z.string().trim().min(1).max(32) });
export type SupportNameRequest = z.infer<typeof SupportNameRequest>;
const SupportIdentity = SupportNameRequest.extend({ id: z.string(), color: z.string() });

export const SupportVehicle = SupportIdentity.extend({
  sharing: z.boolean(),
  lat: SupportPosition.shape.lat.nullable(),
  lng: SupportPosition.shape.lng.nullable(),
  ts: SupportPosition.shape.ts.nullable(),
  headingDeg: SupportPosition.shape.headingDeg.unwrap().nullable(),
  speedMps: SupportPosition.shape.speedMps.unwrap().nullable(),
}).refine(v => v.sharing && v.lat !== null && v.lng !== null && v.ts !== null ||
  [v.lat, v.lng, v.ts, v.headingDeg, v.speedMps].every(x => x === null));
export type SupportVehicle = z.infer<typeof SupportVehicle>;

/** 僅主辦人可讀，不含座標與回報憑證。 */
export const SupportInvite = SupportIdentity.extend({
  inviteToken: z.string(), sharing: z.boolean(), lastReportAt: z.number().nullable(),
});
export type SupportInvite = z.infer<typeof SupportInvite>;
export const SupportJoinRequest = z.object({ inviteToken: z.string().min(1) });
export type SupportJoinRequest = z.infer<typeof SupportJoinRequest>;
export const SupportJoinResponse = SupportIdentity.extend({
  /** 僅供這台補給車設定 Traccar，識別碼與一鍵設定連結都等同憑證。 */
  trackerId: z.string(), serverUrl: z.string(), setupUrl: z.string(),
  eventId: z.string(), endsAt: z.number(), supportToken: z.string(), points: z.array(RoutePoint),
});
export type SupportJoinResponse = z.infer<typeof SupportJoinResponse>;
export const SupportSharingRequest = z.object({ sharing: z.boolean() });
export type SupportSharingRequest = z.infer<typeof SupportSharingRequest>;

export const RoomSnapshot = z.object({
  eventId: z.string(),
  status: EventStatus,
  serverTime: z.number(),
  endsAt: z.number(),
  riders: z.array(Rider),
  states: z.array(RiderState),
  groups: z.array(RiderGroup),
  /** 只有分享中且定位未過期的補給車。舊版快照解析時補空陣列。 */
  supportVehicles: z.array(SupportVehicle.refine(v => v.sharing && v.ts !== null)).default([]).optional(),
  /**
   * route：名次、差距、集團依路線里程（routeDistM）；
   * free：多數車手不在路線上（或活動沒有路線），名次與差距依 riddenM，集團依彼此的實際距離
   */
  rankingMode: z.enum(['route', 'free']),
});
export type RoomSnapshot = z.infer<typeof RoomSnapshot>;
export type RankingMode = RoomSnapshot['rankingMode'];

// ───────────────────────── 聊天室 ─────────────────────────

/**
 * 車手的快速訊息（騎乘中不能打字時用）。文字在 api.ts 的 QUICK_CHAT_TEXT。
 * mechanical（機械故障）在畫面上要醒目標示，讓主辦人與車友注意。
 */
/**
 * 車隊手勢類（turn_wait、left、right、look、pull）主要給 Karoo 的按鈕動作用，車手頁也能按。
 * 新增 id 只能往後加，舊 id 不可改名（聊天紀錄存的是 id）。
 */
export const QuickChatId = z.enum(['ok', 'wait', 'bonk', 'mechanical', 'cheer', 'turn_wait', 'left', 'right', 'look', 'pull']);
export type QuickChatId = z.infer<typeof QuickChatId>;

/** rider = 參賽車手（暱稱用車手名字）；spectator = 觀戰者（自填暱稱）；host = 主辦人；support = 補給車 */
export const ChatSenderKind = z.enum(['rider', 'spectator', 'host', 'support']);
export type ChatSenderKind = z.infer<typeof ChatSenderKind>;

export const ChatMessage = z.object({
  id: z.string(),
  eventId: z.string(),
  /** 伺服器收到的時間（epoch ms）；重播時照這個時間線出現 */
  sentAt: z.number(),
  kind: ChatSenderKind,
  /** kind = rider 時是車手 id，其他為 null */
  riderId: z.string().nullable(),
  /**
   * 觀戰者裝置自己產生並存在 localStorage 的隨機識別碼，主辦人禁言用；
   * rider、host、support 為 null
   */
  clientId: z.string().nullable(),
  /** 顯示名稱：rider 用車手目前的名字、support 用補給車名稱、host 固定「主辦人」、spectator 用自填暱稱 */
  nickname: z.string(),
  /** 快速訊息也會放對應的文字，舊版畫面照樣能顯示 */
  text: z.string(),
  quickId: QuickChatId.nullable(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

// ───────────────────────── 車錶儀表板 ─────────────────────────

/**
 * API.riderDash 的回應。給車錶（Garmin 資料欄位記憶體只有 128 KB）用，欄位刻意精簡，
 * 不含其他車手的位置、心率、功率。相對風向由車錶用自己的行進方向計算，server 只給風的來向。
 */
export const RiderDashResponse = z.object({
  serverTime: z.number(),
  status: EventStatus,
  /** 目前的開始與結束時間；主辦人改了時間，車錶以這裡為準 */
  startsAt: z.number(),
  endsAt: z.number(),
  /** 車手按了「完成約騎」 */
  finished: z.boolean(),
  /** 車手自己的 FTP，車錶畫功率區間用 */
  ftpW: z.number(),
  rankingMode: z.enum(['route', 'free']),
  /** 自己的名次（1 起）；還沒有位置為 null */
  rank: z.number().int().nullable(),
  /** 有位置、參與排名的車手數 */
  rankedCount: z.number().int(),
  /**
   * 和別人的距離（公尺，正數）。自己不是第一：to = 'leader'，與第一名的距離。
   * 自己是第一：to = 'second'，領先第二名的距離。只有自己一人或還沒有名次為 null。
   * 距離沿用 RiderState.gapToLeaderM 的算法（route 模式依路線里程，free 模式依 riddenM）。
   */
  gap: z
    .object({
      to: z.enum(['leader', 'second']),
      meters: z.number(),
      /** 對方的名字，給車錶顯示 */
      name: z.string(),
    })
    .nullable(),
  /**
   * 離自己目前位置最近的風（沿用活動天氣 API.eventWeather 的快取，不另外打外部來源）。
   * 沒有位置、沒有路線或氣象取不到為 null；值缺的欄位為 null，不可填 0。
   */
  wind: z
    .object({
      speedMps: z.number().nullable(),
      gustMps: z.number().nullable(),
      /** 風的來向，0 = 北風 */
      fromDeg: z.number().nullable(),
      /** 這筆資料代表的時間 */
      time: z.number(),
      kind: z.enum(['forecast', 'observation']),
    })
    .nullable(),
  /**
   * 最新的聊天，由舊到新，最多 DASH_CHAT_LIMIT 則。有 afterChatId 時只回那則之後的。
   * 文字超過 DASH_CHAT_TEXT_MAX 字會截斷並加「…」。被刪除的訊息不出現。
   */
  chat: z.array(
    z.object({
      id: z.string(),
      sentAt: z.number(),
      kind: ChatSenderKind,
      nickname: z.string(),
      text: z.string(),
      /** 機械故障等快速訊息，車錶可醒目標示 */
      quickId: QuickChatId.nullable(),
    }),
  ),
});
export type RiderDashResponse = z.infer<typeof RiderDashResponse>;

/**
 * POST API.eventChat 的 body。text 與 quickId 必須剛好給一個。
 * - spectator（?t=）：必須給 nickname 與 clientId；不能用 quickId
 * - rider（Bearer）：nickname、clientId 會被忽略（用車手名字）
 * - support（Bearer supportToken）：只能傳文字，使用補給車名稱，活動結束即停止發言
 * - host（cookie）：nickname、clientId 會被忽略
 * 回 201 與 ChatMessage；伺服器同時廣播 { type: 'chat' }。
 */
export const SendChatRequest = z
  .object({
    text: z.string().trim().min(1).max(80).optional(),
    quickId: QuickChatId.optional(),
    nickname: z.string().trim().min(1).max(16).optional(),
    clientId: z.string().regex(/^[\w-]{8,64}$/).optional(),
  })
  .refine((v) => (v.text === undefined) !== (v.quickId === undefined), { message: 'text 與 quickId 必須剛好給一個' });
export type SendChatRequest = z.infer<typeof SendChatRequest>;

/** GET API.eventChat：這場活動的全部訊息（已刪除的不含），依 sentAt 由舊到新 */
export const ChatHistoryResponse = z.object({ messages: z.array(ChatMessage) });
export type ChatHistoryResponse = z.infer<typeof ChatHistoryResponse>;

/** POST API.eventChatMute（host）：禁言某個觀戰者裝置；DELETE 同一路徑帶相同 body 解除 */
export const ChatMuteRequest = z.object({ clientId: z.string().regex(/^[\w-]{8,64}$/) });
export type ChatMuteRequest = z.infer<typeof ChatMuteRequest>;

// ───────────────────────── WebSocket ─────────────────────────

export const WsRole = z.enum(['rider', 'spectator', 'support', 'host']);
export type WsRole = z.infer<typeof WsRole>;

/** 連線後第一則訊息必須是 hello；token 依角色為 riderToken、spectatorToken、supportToken 或主辦人 session */
export const ClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), role: WsRole, eventId: z.string(), token: z.string() }),
  z.object({ type: z.literal('telemetry'), report: TelemetryReport }),
  z.object({ type: z.literal('set_share_metrics'), shareMetrics: z.boolean() }),
  z.object({
    type: z.literal('set_privacy'),
    shareHeartRate: z.boolean().optional(),
    sharePower: z.boolean().optional(),
  }),
  /**
   * 車手端在活動進行中每 HEARTBEAT_INTERVAL_MS 送一次。手機停著不動時瀏覽器可能幾十秒不給新定位，
   * 心跳讓伺服器知道這位車手還在線上，不會被標成離線。不帶位置，也不會改變 lastSeenAt。
   */
  z.object({ type: z.literal('heartbeat') }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const WsErrorCode = z.enum([
  'unauthorized',
  'bad_message',
  'event_not_found',
  /** 活動開始前 30 分鐘之前就上傳定位 */
  'ride_not_live',
  'ride_ended',
  /** 這位車手已按「完成約騎」；車手端停止定位 */
  'rider_finished',
]);
export type WsErrorCode = z.infer<typeof WsErrorCode>;

export const ServerMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), snapshot: RoomSnapshot }),
  /** 到活動結束時間：車手端收到後必須立刻停止定位 */
  z.object({ type: z.literal('ride_ended'), endedAt: z.number() }),
  z.object({ type: z.literal('error'), code: WsErrorCode, message: z.string() }),
  /** 新的聊天訊息（POST API.eventChat 成功後廣播給同一活動的所有連線） */
  z.object({ type: z.literal('chat'), message: ChatMessage }),
  /** 主辦人刪除訊息後廣播；前端把這則從畫面拿掉 */
  z.object({ type: z.literal('chat_deleted'), messageId: z.string() }),
  /** 即時路況更新（有觀戰或車手連線時，每 3 分鐘或更新後廣播給該活動連線） */
  z.object({ type: z.literal('traffic'), traffic: RouteTrafficResponse }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

// ───────────────────────── 沿線資料 ─────────────────────────

export const PoiCategory = z.enum([
  'convenience',
  'fuel',
  'water',
  'toilet',
  'bike_shop',
  /** 警察局、派出所 */
  'police',
  /** 火車站（台鐵、高鐵；不含捷運、輕軌） */
  'train_station',
  'favorite',
]);
export type PoiCategory = z.infer<typeof PoiCategory>;

export const Poi = z.object({
  id: z.string(),
  category: PoiCategory,
  name: z.string(),
  /** 例如 7-ELEVEN、全家、中油 */
  brand: z.string().nullable(),
  lat: z.number(),
  lng: z.number(),
  /** 最接近的路線里程與離路線的垂直距離 */
  routeDistM: z.number(),
  offRouteM: z.number(),
  /** osm = Overpass 查到的；favorite = 主辦人自己加的熱門補給點 */
  origin: z.enum(['osm', 'favorite']),
  note: z.string().nullable(),
});
export type Poi = z.infer<typeof Poi>;

export const CctvCamera = z.object({
  id: z.string(),
  name: z.string(),
  /** 例如「台14甲 28K」 */
  road: z.string().nullable(),
  lat: z.number(),
  lng: z.number(),
  routeDistM: z.number(),
  offRouteM: z.number(),
  /** 一律經過伺服器代理的網址，前端不直接連來源站 */
  snapshotUrl: z.string().nullable(),
  /** 即時畫面（multipart/x-mixed-replace 的 MJPEG），經伺服器轉送（API.cctvStream）；來源沒有串流為 null */
  streamUrl: z.string().nullable(),
  provider: z.enum(['freeway', 'thb', 'tdx']),
});
export type CctvCamera = z.infer<typeof CctvCamera>;

export const WeatherSample = z.object({
  routeDistM: z.number(),
  lat: z.number(),
  lng: z.number(),
  /** 這筆資料代表的時間：預報為預報時刻，測站觀測為觀測時刻 */
  time: z.number(),
  kind: z.enum(['forecast', 'observation']),
  tempC: z.number().nullable(),
  windSpeedMps: z.number().nullable(),
  /** 風的來向，0 = 北風 */
  windFromDeg: z.number().nullable(),
  windGustMps: z.number().nullable(),
  precipMm: z.number().nullable(),
  precipProbabilityPct: z.number().nullable(),
  provider: z.enum(['open-meteo', 'cwa']),
  stationName: z.string().nullable(),
  /** 測站離路線的距離（公尺）；預報點就在路線上，為 0。map-data 新增，舊資料可能沒有 */
  offRouteM: z.number().nullable().optional(),
});
export type WeatherSample = z.infer<typeof WeatherSample>;

export { MapDataSource, MapDataSourceStatus };

/** API.routePois、API.eventPois、API.draftPois 的回應，pois 依 routeDistM 排序 */
export const RoutePoisResponse = z.object({
  pois: z.array(Poi),
  sources: z.array(MapDataSourceStatus),
});
export type RoutePoisResponse = z.infer<typeof RoutePoisResponse>;

/** API.routeCctv、API.eventCctv、API.draftCctv 的回應，cameras 依 routeDistM 排序 */
export const RouteCctvResponse = z.object({
  cameras: z.array(CctvCamera),
  sources: z.array(MapDataSourceStatus),
});
export type RouteCctvResponse = z.infer<typeof RouteCctvResponse>;

/** 某個位置附近的攝影機（不依路線；自由騎或點選車手時用）。distanceM 為與查詢點的直線距離 */
export const NearbyCctvCamera = CctvCamera.omit({ routeDistM: true, offRouteM: true }).extend({
  distanceM: z.number(),
});
export type NearbyCctvCamera = z.infer<typeof NearbyCctvCamera>;

/** API.eventCctvNear 的回應：cameras 依 distanceM 由近到遠，最多 NEARBY_CCTV_MAX 支 */
export const NearbyCctvResponse = z.object({
  cameras: z.array(NearbyCctvCamera),
  sources: z.array(MapDataSourceStatus),
});
export type NearbyCctvResponse = z.infer<typeof NearbyCctvResponse>;

/** API.routeWeather、API.eventWeather、API.draftWeather 的回應，samples 依 routeDistM 排序 */
export const RouteWeatherResponse = z.object({
  /** 預報以這個出發時間加上模擬騎乘時間，取每個取樣點「騎到那裡時」的那一小時 */
  departAt: z.number(),
  samples: z.array(WeatherSample),
  sources: z.array(MapDataSourceStatus),
});
export type RouteWeatherResponse = z.infer<typeof RouteWeatherResponse>;

/**
 * 道路等級，決定縮放到多遠還看得到路名：
 * national = 國道（高速公路）；provincial = 省道（台1線、台3線、台61線…）；
 * county = 縣道、市道（139、152…）；local = 其他有名字的路（鄉道、市區道路、產業道路）
 */
export const RoadClass = z.enum(['national', 'provincial', 'county', 'local']);
export type RoadClass = z.infer<typeof RoadClass>;

/** 路線上連續走同一條路的一段（相鄰同名同編號的路段已合併） */
export const RouteRoadSegment = z.object({
  startDistM: z.number(),
  endDistM: z.number(),
  /** 路名，例如「中投公路」「中山路」；OSM 沒有名字為 null */
  name: z.string().nullable(),
  /** 道路編號，已正規化成台灣慣用寫法，例如「國道3號」「台3線」「縣道139」；沒有編號為 null */
  ref: z.string().nullable(),
  roadClass: RoadClass,
});
export type RouteRoadSegment = z.infer<typeof RouteRoadSegment>;

/** 路線經過的鄉鎮市區（連續在同一區的一段） */
export const RouteArea = z.object({
  startDistM: z.number(),
  endDistM: z.number(),
  /** 鄉鎮市區全名，例如「大安區」「六腳鄉」「埔里鎮」 */
  name: z.string(),
  /** 所屬直轄市或縣，例如「臺中市」「嘉義縣」；查不到為 null */
  county: z.string().nullable(),
});
export type RouteArea = z.infer<typeof RouteArea>;

/**
 * API.routeRoadLabels、API.eventRoadLabels、API.draftRoadLabels 的回應，roads、areas 依 startDistM 排序。
 * 資料來自 OSM（經 Overpass，sources 用 'overpass'）。沒有對應到道路的路段不會出現在 roads 裡，不會用猜的名字補。
 */
export const RouteRoadLabelsResponse = z.object({
  roads: z.array(RouteRoadSegment),
  areas: z.array(RouteArea),
  sources: z.array(MapDataSourceStatus),
});
export type RouteRoadLabelsResponse = z.infer<typeof RouteRoadLabelsResponse>;

/** 主辦人自己加的熱門補給點（全站共用，不綁路線） */
export const FavoritePoi = z.object({
  id: z.string(),
  name: z.string().min(1).max(60),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  /** 營業時間、推薦品項等 */
  note: z.string().max(500).nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type FavoritePoi = z.infer<typeof FavoritePoi>;

/** POST API.favoritePois 新增；PATCH API.favoritePoi(id) 用它的任意子集 */
export const FavoritePoiInput = FavoritePoi.pick({ name: true, lat: true, lng: true, note: true }).extend({
  name: z.string().trim().min(1).max(60),
  note: z.string().trim().max(500).nullable(),
});
export type FavoritePoiInput = z.infer<typeof FavoritePoiInput>;

/** 編輯中還沒存的路線（主辦人）：直接送路線點查沿線資料 */
export const DraftCorridorRequest = z.object({
  points: z.array(z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })).min(2).max(5000),
  /** 天氣用的出發時間；不填為現在 */
  departAt: z.number().optional(),
});
export type DraftCorridorRequest = z.infer<typeof DraftCorridorRequest>;

// ───────────────────────── 請求與回應（server-core） ─────────────────────────

export const LoginRequest = z.object({ passcode: z.string() });
export type LoginRequest = z.infer<typeof LoginRequest>;

/** API.me 與 API.login 的回應 */
export const MeResponse = z.object({ host: z.boolean() });
export type MeResponse = z.infer<typeof MeResponse>;

/** 主辦人修改活動：CreateEventRequest 的任意子集 */
// 不能用 CreateEventRequest.partial()：zod 4 會在沒給 region 時套預設值，修改其他欄位就把國家改回台灣
export const UpdateEventRequest = EventFields.partial();
export type UpdateEventRequest = z.infer<typeof UpdateEventRequest>;

/** API.eventByToken 的回應；role 告訴前端這個 token 是邀請連結（rider）還是觀戰連結（spectator） */
export const EventByTokenResponse = z.object({
  role: z.enum(['rider', 'spectator']),
  event: RideEvent,
  /** 路線摘要，讓還沒加入的車手看距離與爬升；活動沒有路線為 null */
  route: Route.pick({ name: true, distanceM: true, ascentM: true }).nullable().optional(),
});
export type EventByTokenResponse = z.infer<typeof EventByTokenResponse>;

export const PairDeviceRequest = z.object({ pairingCode: z.string().regex(/^\d{6}$/) });
export type PairDeviceRequest = z.infer<typeof PairDeviceRequest>;

/** 每次配對都發一個新的 riderToken（手機與 Karoo 各自一個，同時有效） */
export const PairDeviceResponse = z.object({
  riderToken: z.string(),
  eventId: z.string(),
  rider: Rider,
  event: RideEvent,
});
export type PairDeviceResponse = z.infer<typeof PairDeviceResponse>;

export const UpdateRiderSettingsRequest = z
  .object({
    /** 改名字（字母頭像跟著換字）；規則與 JoinEventRequest.name 相同 */
    name: z.string().trim().min(1).max(24).optional(),
    ftpW: z.number().min(50).max(600).optional(),
    shareMetrics: z.boolean().optional(),
    shareHeartRate: z.boolean().optional(),
    sharePower: z.boolean().optional(),
    heightCm: z.number().min(120).max(220).nullable().optional(),
    weightKg: z.number().min(30).max(200).optional(),
    /** 設定或更換取回密碼（之前沒設的車手也可以補設） */
    recoveryPassword: RecoveryPassword.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: '至少要改一項' });
export type UpdateRiderSettingsRequest = z.infer<typeof UpdateRiderSettingsRequest>;

export const TrackerInfoResponse = z.object({
  /** Traccar Client 的「裝置識別碼」。一位車手一個，16 碼小寫英數，等同憑證 */
  trackerId: z.string(),
  /** 給 App 的伺服器網址，例如 https://xxx.ts.net/api/traccar */
  serverUrl: z.string(),
  /** 掃描或點擊就能套用的設定網址（含 id 與建議設定） */
  setupUrl: z.string(),
  /**
   * 開騎前測試定位（2026-11-27 使用者要求）：server 最後一次收到這位車手 Traccar 位置的時間（不論是否在活動時段內）；沒收過為 null。
   * 活動時段外（開始前 TELEMETRY_OPENS_BEFORE_START_MS 之前）收到的位置只更新這個時間，不寫入任何騎乘資料、不廣播、不存座標。
   * 車手頁輪詢 riderTracker 顯示「定位成功，已記錄裝置」；收到後 TRACKER_TEST_TURN_OFF_AFTER_MS 提示車手先關閉 Traccar（server 無法遠端關手機 App），
   * 開騎前 TELEMETRY_OPENS_BEFORE_START_MS 起提示「現在可以打開 Traccar」。只存在記憶體或資料庫都可以；server 重啟後可以變回 null。
   */
  lastPingAt: z.number().nullable().optional(),
});
export type TrackerInfoResponse = z.infer<typeof TrackerInfoResponse>;

export const TelemetryBatchRequest = z.object({
  reports: z.array(TelemetryReport).min(1).max(50),
});
export type TelemetryBatchRequest = z.infer<typeof TelemetryBatchRequest>;

/** accepted：實際採用的筆數（時間早於上一筆、或時間戳在未來的會被略過） */
export const TelemetryBatchResponse = z.object({
  accepted: z.number().int(),
  status: EventStatus,
});
export type TelemetryBatchResponse = z.infer<typeof TelemetryBatchResponse>;

export const SimulatorStartRequest = z.object({
  riders: z.number().int().min(1).max(30).default(8),
  /** 模擬時間倍率，2 = 兩倍速前進 */
  timeScale: z.number().min(0.1).max(20).default(1),
  /** 每幾毫秒送一次遙測 */
  intervalMs: z.number().int().min(200).max(10_000).default(1000),
});
export type SimulatorStartRequest = z.input<typeof SimulatorStartRequest>;

export const SimulatorStatus = z.object({
  eventId: z.string(),
  running: z.boolean(),
  riderIds: z.array(z.string()),
  timeScale: z.number(),
  intervalMs: z.number(),
});
export type SimulatorStatus = z.infer<typeof SimulatorStatus>;

// ───────────────────────── Strava 匯入 ─────────────────────────

/** GET API.stravaStatus：主辦人的 Strava 連線狀態。只讀取與匯入路線，不上傳、不同步 */
export const StravaStatus = z.object({
  /** server 有沒有設 STRAVA_CLIENT_ID／SECRET */
  configured: z.boolean(),
  connected: z.boolean(),
  /** 已授權的 Strava 帳號名稱；沒有就是 null */
  athleteName: z.string().nullable(),
  /** 授權時 Strava 回報實際給的 scope */
  scope: z.string().nullable(),
  /** 授權時用的 redirect_uri：Strava 後台的 Authorization Callback Domain 要包含它的網域 */
  callbackUrl: z.string(),
});
export type StravaStatus = z.infer<typeof StravaStatus>;

export const StravaRouteSummary = z.object({
  /** Strava 的路線 ID（數字，用字串傳） */
  id: z.string(),
  name: z.string(),
  distanceM: z.number(),
  elevationGainM: z.number().nullable(),
  /** 'ride' | 'run' | 'other'（Strava 的 type：1 騎乘、2 跑步） */
  kind: z.enum(['ride', 'run', 'other']),
  private: z.boolean(),
  /** Strava 回報的最後更新時間（ms）；沒有就是 null */
  updatedAt: z.number().nullable(),
  /** 已匯入過的本系統路線 ID（以名稱無關的 Strava ID 比對）；沒有就是 null */
  importedRouteId: z.string().nullable(),
});
export type StravaRouteSummary = z.infer<typeof StravaRouteSummary>;

export const StravaRoutesResponse = z.object({
  routes: z.array(StravaRouteSummary),
  /** 清單的快取時間（ms）；加 ?refresh=1 強制重抓 */
  fetchedAt: z.number(),
});
export type StravaRoutesResponse = z.infer<typeof StravaRoutesResponse>;

// ───────────────────────── 公開設定 ─────────────────────────

/** GET API.config 的回應：前端啟動時需要的設定。地圖金鑰本來就會出現在瀏覽器請求裡 */
export const PublicConfig = z.object({
  /** 有值就用 Google Photorealistic 3D Tiles */
  googleMapsApiKey: z.string(),
  /** 沒有 Google 金鑰時，有值就用 Cesium World Terrain */
  cesiumIonToken: z.string(),
  /** Garmin Connect IQ 商店的資料欄位頁面網址（GARMIN_STORE_URL）；空字串 = 不顯示 Garmin 安裝按鈕 */
  garminStoreUrl: z.string(),
  /** 哪些選用的外部服務已設定金鑰 */
  features: z.object({
    cwa: z.boolean(),
    tdx: z.boolean(),
    strava: z.boolean(),
    /**
     * 紀念影片（RECAP_VIDEO_ENABLED=1 才開）。false 時 web 不顯示任何影片按鈕或卡片，
     * server 的影片 API（eventRecapVideos、eventRecapVideo、recapVideoFile）一律回 404 `feature_disabled`。
     */
    recapVideo: z.boolean(),
  }),
});
export type PublicConfig = z.infer<typeof PublicConfig>;

// ───────────────────────── 錯誤 ─────────────────────────

/** 所有 REST 錯誤回應的格式 */
export const ApiError = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

// ───────────────────────── 重播 ─────────────────────────

/** [riderId, lat, lng, 路線里程（不在路線上為 null）] */
export const ReplayPoint = z.tuple([z.string(), z.number(), z.number(), z.number().nullable()]);
export type ReplayPoint = z.infer<typeof ReplayPoint>;

export const ReplayFrame = z.object({
  /** 伺服器時間（epoch ms） */
  t: z.number(),
  p: z.array(ReplayPoint),
});
export type ReplayFrame = z.infer<typeof ReplayFrame>;

/** GET API.eventReplay 的回應。只有位置與里程，沒有心率、功率（隱私） */
export const ReplayLog = z.object({
  version: z.literal(1),
  eventId: z.string(),
  frames: z.array(ReplayFrame),
});
export type ReplayLog = z.infer<typeof ReplayLog>;
