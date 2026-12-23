/**
 * 主辦人設定精靈與系統狀態（2026-12-04 使用者決定）：
 * 主辦人不用打指令、不用手改 .env。點兩下安裝、打開桌面程式，就在「設定」頁填管理密碼與各種 API 金鑰，
 * 每個金鑰旁邊有申請網址；儲存後寫進專案根目錄的 .env，再由桌面程式重新啟動 server 生效。
 *
 * 安全規則（server 必須遵守）：
 * 1. 這裡的所有路由只接受「本機請求」：Host 標頭是 localhost／127.0.0.1／[::1]（可帶埠），
 *    而且沒有 X-Forwarded-For、Forwarded、X-Forwarded-Host 標頭。Tailscale Funnel 進來的請求
 *    也是從 127.0.0.1 連線，但 Host 是 *.ts.net 並帶轉送標頭，所以會被擋下，回 403 setup_local_only。
 * 2. 還沒設定 ADMIN_PASSCODE 時（首次設定），本機請求不用登入就能讀取欄位並設定 ADMIN_PASSCODE。
 *    一旦有 ADMIN_PASSCODE，除了本機之外還要主辦人 cookie（requireHost）。
 * 3. 金鑰的值絕不回傳給瀏覽器：GET 只回 `isSet`；非金鑰欄位（例如 GARMIN_STORE_URL、PORT）才回 `value`。
 * 4. 值不可含換行、雙引號 " 或反斜線 \（Node 的 --env-file 不支援跳脫），回 400 setup_invalid_value。
 *    寫入 .env 要原子化（寫暫存檔再 rename），保留檔案中其他行、註解與順序；值含空白、#、引號時加雙引號跳脫。
 *    .env 權限設成 0600。
 * 5. 欄位白名單就是 SETUP_FIELDS，不接受清單以外的 key。
 */
import { z } from 'zod';

/** 欄位分組（設定頁依序顯示） */
export const SetupGroup = z.enum(['required', 'map3d', 'weather', 'traffic', 'routes', 'devices', 'server']);
export type SetupGroup = z.infer<typeof SetupGroup>;

export interface SetupFieldDef {
  /** .env 的變數名稱 */
  key: string;
  group: SetupGroup;
  /** 給人看的名稱（白話） */
  label: string;
  /** true = 金鑰或密碼，值不回傳給瀏覽器、輸入框用 password */
  secret: boolean;
  /** true = 沒填就不能用（只有 ADMIN_PASSCODE） */
  required: boolean;
  /** 一句白話說明：這是做什麼的 */
  purpose: string;
  /** 沒填會少什麼（給「有／沒有申請」對比用） */
  withoutIt: string;
  /** 填了之後多了什麼 */
  withIt: string;
  /** 申請網址；沒有申請流程的欄位為 null */
  applyUrl: string | null;
  /** 輸入框提示 */
  placeholder?: string;
}

/**
 * 設定頁欄位白名單（順序 = 顯示順序）。文字要國小生看得懂。
 * 申請網址以各服務官方頁面為準；改網址時一併更新 README 與教學影片劇本。
 */
export const SETUP_FIELDS: readonly SetupFieldDef[] = [
  {
    key: 'ADMIN_PASSCODE',
    group: 'required',
    label: '主辦人密碼',
    secret: true,
    required: true,
    purpose: '登入主辦人後台用的密碼，只有你知道。',
    withoutIt: '不能建立活動。',
    withIt: '可以開團、畫路線、管理車手。',
    applyUrl: null,
    placeholder: '至少 8 個字',
  },
  {
    key: 'CESIUM_ION_TOKEN',
    group: 'map3d',
    label: 'Cesium ion 金鑰（3D 地形）',
    secret: true,
    required: false,
    purpose: '讓觀戰室的地圖有高山和起伏。',
    withoutIt: '地圖是平的，看不出爬坡。',
    withIt: '3D 地形，看得到山和坡。',
    applyUrl: 'https://ion.cesium.com/signup/',
  },
  {
    key: 'GOOGLE_MAPS_API_KEY',
    group: 'map3d',
    label: 'Google 地圖金鑰（3D 實景）',
    secret: true,
    required: false,
    purpose: '讓觀戰室出現像真的一樣的 3D 建築和街景。',
    withoutIt: '只有一般地圖或衛星照片。',
    withIt: '3D 實景建築，像飛在空中看比賽。',
    applyUrl: 'https://console.cloud.google.com/google/maps-apis/',
  },
  {
    key: 'CWA_API_KEY',
    group: 'weather',
    label: '中央氣象署金鑰',
    secret: true,
    required: false,
    purpose: '加上氣象站的即時觀測（溫度、風、雨）。',
    withoutIt: '只有天氣預報。',
    withIt: '沿線測站的即時天氣。',
    applyUrl: 'https://opendata.cwa.gov.tw/userLogin',
  },
  {
    key: 'TDX_CLIENT_ID',
    group: 'traffic',
    label: 'TDX 用戶 ID（市區路口攝影機）',
    secret: false,
    required: false,
    purpose: 'TDX 運輸資料的帳號 ID，和下一格的密鑰一起用。',
    withoutIt: '只有公路與高速公路的攝影機。',
    withIt: '多了市區路口的即時攝影機。',
    applyUrl: 'https://tdx.transportdata.tw/register',
  },
  {
    key: 'TDX_CLIENT_SECRET',
    group: 'traffic',
    label: 'TDX 密鑰',
    secret: true,
    required: false,
    purpose: '和 TDX 用戶 ID 一起用。',
    withoutIt: '只有公路與高速公路的攝影機。',
    withIt: '多了市區路口的即時攝影機。',
    applyUrl: 'https://tdx.transportdata.tw/register',
  },
  {
    key: 'STRAVA_CLIENT_ID',
    group: 'routes',
    label: 'Strava 用戶端 ID',
    secret: false,
    required: false,
    purpose: '從 Strava 匯入你畫好的路線（要有 Strava 訂閱才能下載路線）。',
    withoutIt: '自己在地圖上畫路線，或上傳 GPX 檔。',
    withIt: '一鍵匯入 Strava 路線。',
    applyUrl: 'https://www.strava.com/settings/api',
  },
  {
    key: 'STRAVA_CLIENT_SECRET',
    group: 'routes',
    label: 'Strava 用戶端密鑰',
    secret: true,
    required: false,
    purpose: '和 Strava 用戶端 ID 一起用。',
    withoutIt: '自己在地圖上畫路線，或上傳 GPX 檔。',
    withIt: '一鍵匯入 Strava 路線。',
    applyUrl: 'https://www.strava.com/settings/api',
  },
  {
    key: 'GARMIN_STORE_URL',
    group: 'devices',
    label: 'Garmin 商店網址',
    secret: false,
    required: false,
    purpose: '車手加入頁的「到 Garmin 商店安裝」按鈕連到這裡。',
    withoutIt: '自動連到 CycleEagleEye 的官方 Garmin 商店頁，一般不用填。',
    withIt: '改連到你自己上架的 Garmin 資料欄位。',
    applyUrl: null,
    placeholder: 'https://apps.garmin.com/apps/…',
  },
  {
    key: 'PORT',
    group: 'server',
    label: '伺服器埠號',
    secret: false,
    required: false,
    purpose: '一般不用改。',
    withoutIt: '使用 3300。',
    withIt: '使用你指定的埠號。',
    applyUrl: null,
    placeholder: '3300',
  },
];

export const SETUP_FIELD_KEYS = SETUP_FIELDS.map((f) => f.key);

/** 主辦人密碼最短長度 */
export const ADMIN_PASSCODE_MIN_LENGTH = 8;

export const SetupFieldState = z.object({
  key: z.string(),
  /** .env 有非空值 */
  isSet: z.boolean(),
  /** 非金鑰欄位的目前值；金鑰一律為 null */
  value: z.string().nullable(),
});
export type SetupFieldState = z.infer<typeof SetupFieldState>;

/** GET API.setupFields */
export const SetupFieldsResponse = z.object({
  /** 還沒設定 ADMIN_PASSCODE（首次設定模式） */
  firstRun: z.boolean(),
  fields: z.array(SetupFieldState),
  /** .env 存檔後，目前執行中的 server 還沒套用（要重新啟動） */
  restartPending: z.boolean(),
  /** 是不是由桌面程式啟動（能自動重新啟動）；false 時頁面要提示「請關掉再打開伺服器」 */
  supervised: z.boolean(),
});
export type SetupFieldsResponse = z.infer<typeof SetupFieldsResponse>;

/**
 * PUT API.setupFields：只帶要改的欄位。
 * - 值為字串：設定（前後空白去掉；空字串 = 清除該欄位，ADMIN_PASSCODE 不可清除）。
 * - 不帶的欄位不變。
 * - 錯誤：400 setup_unknown_key、400 setup_invalid_value（例如密碼太短、PORT 不是 1024–65535、GARMIN_STORE_URL 不是 https）。
 * 回傳更新後的 SetupFieldsResponse（restartPending 為 true）。
 */
export const UpdateSetupFieldsRequest = z.object({
  values: z.record(z.string(), z.string()),
});
export type UpdateSetupFieldsRequest = z.infer<typeof UpdateSetupFieldsRequest>;

/**
 * POST API.setupRestart：請桌面程式重新啟動 server。
 * - supervised 時 server 回 202，送出回應後以結束碼 SETUP_RESTART_EXIT_CODE 結束，桌面程式看到這個結束碼就重新啟動。
 * - 不是 supervised 時回 409 setup_not_supervised。
 */
export const SETUP_RESTART_EXIT_CODE = 75;
/** 桌面程式啟動 server 時設定的環境變數；值為 '1' 代表 supervised */
export const SUPERVISED_ENV = 'CGEL_SUPERVISED';

export const ServiceState = z.enum(['ok', 'down', 'missing', 'unknown']);
export type ServiceState = z.infer<typeof ServiceState>;

/**
 * server 的執行方式（由環境變數判斷，見 apps/server/src/config.ts 的 runtimeMode）：
 * - dev：`npm start`／`npm run dev`（終端機，沒有桌面程式）
 * - desktop：開發版桌面程式 `npm run app` 啟動（CGEL_SUPERVISED=1）
 * - packaged：Mac 安裝包（CGEL_SUPERVISED=1 且 CGEL_PACKAGED=1）
 * desktop／packaged 時，錯誤訊息叫使用者用選單列車輪圖示，不叫他開終端機。
 */
export const RuntimeMode = z.enum(['dev', 'desktop', 'packaged']);
export type RuntimeMode = z.infer<typeof RuntimeMode>;
/** Mac 安裝包啟動 server 時設定；值為 '1'。安裝包模式不執行 git、版本從打包時寫入的 package.json 讀 */
export const PACKAGED_ENV = 'CGEL_PACKAGED';

/** 路線引擎狀態：ServiceState 加上 downloading（安裝包第一次開啟，正在下載台灣路網） */
export const BrouterState = z.enum(['ok', 'down', 'missing', 'unknown', 'downloading']);
export type BrouterState = z.infer<typeof BrouterState>;

/** 路線編輯器修復流程。mode 決定由 npm server 或桌面程式負責啟動。 */
export const BrouterRecoveryStatus = z.object({
  mode: RuntimeMode,
  state: z.enum(['running', 'stopped', 'missing', 'java_missing', 'starting', 'downloading', 'failed', 'external']),
  percent: z.number().min(0).max(100).nullable(),
});
export type BrouterRecoveryStatus = z.infer<typeof BrouterRecoveryStatus>;

/**
 * 桌面程式 → server 的路網下載進度檔（JSON）。安裝包模式由桌面程式寫在 <DATA_DIR>/brouter-setup.json，
 * 路徑用環境變數 BROUTER_SETUP_FILE_ENV 告訴 server；下載完成或程式結束就刪掉。
 * 用檔案而不是 IPC：server 會被重新啟動（設定頁存檔、當掉），檔案不用重送；pid 是寫檔的桌面程式，
 * 那個程序不在了（當掉沒刪檔）server 就當作沒有這個檔。
 */
export const BROUTER_SETUP_FILE_ENV = 'CGEL_BROUTER_SETUP_FILE';
export const BrouterSetupFile = z.object({
  /** downloading＝下載中；download_failed＝下載失敗，等使用者按「重試下載」 */
  kind: z.enum(['downloading', 'download_failed']),
  /** 0–100；還不知道進度為 null */
  percent: z.number().min(0).max(100).nullable(),
  /** 下載失敗的原因；下載中為 null */
  message: z.string().nullable(),
  pid: z.number().int().positive(),
  updatedAt: z.number().int(),
});
export type BrouterSetupFile = z.infer<typeof BrouterSetupFile>;

/** TDX 每月（UTC+8）API 次數與流量配額狀態 */
export const TdxQuotaStatus = z.object({
  enabled: z.boolean(),
  month: z.string(),
  calls: z.number().int().nonnegative(),
  bytes: z.number().nonnegative(),
  callLimit: z.number().int().nonnegative(),
  byteLimit: z.number().nonnegative(),
  callRatio: z.number().nonnegative(),
  byteRatio: z.number().nonnegative(),
  warnRatio: z.number().nonnegative(),
  pauseRatio: z.number().nonnegative(),
  warning: z.boolean(),
  paused: z.boolean(),
  warningMessage: z.string().nullable(),
});
export type TdxQuotaStatus = z.infer<typeof TdxQuotaStatus>;

/** GET API.systemStatus：主辦人儀表板顯示的系統狀態（同樣只限本機） */
export const SystemStatusResponse = z.object({
  server: z.object({
    version: z.string(),
    /** git commit 短碼；取不到為 null */
    commit: z.string().nullable(),
    port: z.number().int(),
    startedAt: z.number().int(),
    /** 執行方式；舊版 server 沒有這個欄位時當作 dev */
    mode: RuntimeMode.default('dev'),
  }),
  /**
   * 路線規劃引擎：ok = 連得上；down = 連不上；missing = 沒安裝（data/brouter 不存在）；
   * downloading = 安裝包正在下載台灣路網（進度在 brouterDownloadPercent）
   */
  brouter: BrouterState,
  /** brouter 為 downloading 時的下載進度 0–100；不知道進度、或不是下載中為 null */
  brouterDownloadPercent: z.number().min(0).max(100).nullable().default(null),
  /** 路網下載失敗時的錯誤訊息（來自 brouter-setup.json 的 download_failed）；沒失敗或未知為 null */
  brouterDownloadError: z.string().nullable().optional(),
  /** 本機 data/brouter 不存在但 BROUTER_URL 連得上（沿用外部 BRouter 程序）時為 true */
  brouterExternal: z.boolean().optional(),
  /** 本機台灣 OSM 資料庫：ok = 有檔案且啟用；missing = 沒有（改用公用 Overpass，不是錯誤） */
  osmLocal: ServiceState,
  tailscale: z.object({
    /** missing = 沒裝 tailscale CLI；down = 沒登入或沒連線；ok = 已連線 */
    state: ServiceState,
    /** Funnel 是否已對外開放這個 server 的埠 */
    funnelOn: z.boolean(),
    /** 對外網址（https://<機器>.<tailnet>.ts.net），Funnel 沒開為 null */
    publicUrl: z.string().nullable(),
    /**
     * `tailscale status --json` 的 BackendState 原值（NeedsLogin、NeedsMachineAuth、Stopped、Starting、Running…）。
     * 沒裝、或連不上 Tailscale 背景服務（App 沒開）為 null。網頁用它決定第 2 步「登入」要怎麼教。
     */
    backendState: z.string().nullable().default(null),
    /**
     * 這台電腦能不能用 Funnel：Self.CapMap 同時有 `funnel` 與 `https` 為 true，有 CapMap 但缺任一為 false
     * （tailnet 還沒在 Tailscale 網站按「啟用」）；沒連線或舊版 Tailscale 沒有 CapMap 為 null（不知道）。
     */
    funnelAllowed: z.boolean().nullable().default(null),
  }),
  /** TDX 每月呼叫次數與流量配額；舊版 server 或未接上時為 null */
  tdxQuota: TdxQuotaStatus.nullable().default(null),
});
export type SystemStatusResponse = z.infer<typeof SystemStatusResponse>;

/**
 * POST API.systemFunnel：開／關 Tailscale Funnel（server 執行 `tailscale funnel --bg <port>` 或 `tailscale funnel --https=443 off`）。
 * 成功回 SystemStatusResponse；失敗回 409，error.code 是 FunnelErrorCode 之一，error.message 是白話的「下一步要做什麼」，
 * error.details 是 FunnelErrorDetails。
 */
export const SetFunnelRequest = z.object({ on: z.boolean() });
export type SetFunnelRequest = z.infer<typeof SetFunnelRequest>;

/**
 * 開／關 Funnel 失敗的分類：
 * - tailscale_missing：找不到 tailscale CLI（沒安裝）
 * - tailscale_not_running：連不上 Tailscale 背景服務（App 沒開）
 * - tailscale_needs_login：BackendState = NeedsLogin
 * - tailscale_needs_machine_auth：BackendState = NeedsMachineAuth（tailnet 管理員還沒核准這台電腦）
 * - tailscale_stopped：BackendState = Stopped（App 裡的連線開關關著）
 * - tailscale_offline：其他沒連線的狀態
 * - funnel_needs_approval：tailnet 第一次用 Funnel，CLI 印出啟用網址等待使用者到 Tailscale 網站按「啟用」。
 *   server 讀到網址就結束子程序，網址放在 details.approveUrl
 * - funnel_timeout：指令逾時
 * - funnel_failed：其他失敗
 */
export const FunnelErrorCode = z.enum([
  'tailscale_missing',
  'tailscale_not_running',
  'tailscale_needs_login',
  'tailscale_needs_machine_auth',
  'tailscale_stopped',
  'tailscale_offline',
  'funnel_needs_approval',
  'funnel_timeout',
  'funnel_failed',
]);
export type FunnelErrorCode = z.infer<typeof FunnelErrorCode>;

export const FunnelErrorDetails = z.object({
  /** 只有 funnel_needs_approval 有值，而且一定通過 safeTailscaleApproveUrl；其他為 null */
  approveUrl: z.string().nullable(),
});
export type FunnelErrorDetails = z.infer<typeof FunnelErrorDetails>;

/**
 * Funnel 啟用網址只接受這個開頭（Tailscale 官方登入／管理網站）。
 * 實際格式由 Tailscale 控制伺服器決定，回報中看到的是 https://login.tailscale.com/f/funnel?node=<節點 ID>。
 */
export const TAILSCALE_APPROVE_URL_PREFIX = 'https://login.tailscale.com/';

/**
 * 檢查啟用網址：必須以 TAILSCALE_APPROVE_URL_PREFIX 開頭（協定與主機都固定，後面只能接路徑與查詢），
 * 不含空白、引號、角括號與反斜線。通過回去掉前後空白的網址，否則回 null（畫面一律不顯示）。
 * 不用 URL 類別：shared 不可依賴 Node 或 DOM。
 * 因為前綴已經含 `https://login.tailscale.com/`，主機名稱一定是 login.tailscale.com，
 * 沒有帳號密碼（user@host）、自訂埠、或 login.tailscale.com.evil.example 這類變形的空間。
 */
export function safeTailscaleApproveUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text.startsWith(TAILSCALE_APPROVE_URL_PREFIX)) return null;
  if (/[\s<>"'`\\]/.test(text)) return null;
  return text;
}
