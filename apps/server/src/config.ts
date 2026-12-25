import path from 'node:path';
import { BROUTER_SETUP_FILE_ENV, GARMIN_STORE_URL_DEFAULT, PACKAGED_ENV, SUPERVISED_ENV, type PublicConfig, type RuntimeMode } from '@cgel/shared';
import { fileURLToPath } from 'node:url';

const env = process.env;
/**
 * 程式根目錄。開發／npm start 是 repo 根目錄；Mac 安裝包（apps/desktop 打包模式）由主行程設 CGEL_APP_ROOT
 * 指到 .app 裡唯讀的 Resources/server（esbuild 打成單檔後 import.meta.url 不再位於 apps/server/src）。
 */
const repoRoot = env.CGEL_APP_ROOT
  ? path.resolve(env.CGEL_APP_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dataDir = path.resolve(repoRoot, env.DATA_DIR ?? 'data');
const startedAt = Date.now();
const supervised = env[SUPERVISED_ENV] === '1';
/** Mac 安裝包：桌面程式（apps/desktop/src/packaged.ts）設 CGEL_PACKAGED=1 */
const packaged = env[PACKAGED_ENV] === '1';
/**
 * 執行方式：CGEL_PACKAGED=1 → packaged；否則 CGEL_SUPERVISED=1（桌面程式 npm run app 啟動）→ desktop；其他 → dev。
 * 決定錯誤訊息要叫使用者開終端機（dev）還是用選單列車輪圖示（desktop、packaged）。
 */
const runtimeMode: RuntimeMode = packaged ? 'packaged' : supervised ? 'desktop' : 'dev';

/**
 * OVERPASS_ENDPOINTS：公用 Overpass 站台清單覆寫（逗號或空白分隔的 http(s) 網址，依序嘗試）。
 * 沒設或沒有任何有效網址就回 null，由 mapdata/overpass.ts 用預設清單。
 */
export function parseOverpassEndpoints(raw: string | undefined): string[] | null {
  const urls: string[] = [];
  for (const part of (raw ?? '').split(/[\s,]+/)) {
    if (!part) continue;
    try {
      const u = new URL(part);
      if (u.protocol === 'https:' || u.protocol === 'http:') urls.push(u.toString());
    } catch {
      // 不是網址就略過
    }
  }
  return urls.length > 0 ? urls : null;
}

export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function parseRatio(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : fallback;
}

/** 所有環境變數只在這裡讀取。金鑰不可出現在其他檔案或回傳給前端（publicConfig 除外）。 */
export const config = {
  repoRoot,
  envFile: env.CGEL_ENV_FILE ? path.resolve(repoRoot, env.CGEL_ENV_FILE) : path.join(repoRoot, '.env'),
  /** 安裝包模式：CGEL_ENV_EXAMPLE 指到 Resources/.env.example */
  envExampleFile: env.CGEL_ENV_EXAMPLE ? path.resolve(repoRoot, env.CGEL_ENV_EXAMPLE) : path.join(repoRoot, '.env.example'),
  supervised,
  packaged,
  runtimeMode,
  /** 安裝包模式：桌面程式寫的路網下載進度檔（BrouterSetupFile）；沒設為 null */
  brouterSetupFile: env[BROUTER_SETUP_FILE_ENV] ? path.resolve(repoRoot, env[BROUTER_SETUP_FILE_ENV]) : null,
  startedAt,
  port: Number(env.PORT ?? 3300),
  host: env.HOST ?? '0.0.0.0',
  dataDir,
  karooApkPath: env.KAROO_APK_PATH
    ? path.resolve(repoRoot, env.KAROO_APK_PATH)
    : path.join(dataDir, 'karoo', 'cgel-karoo.apk'),
  /** 安裝包模式：CGEL_WEB_DIST 指到 Resources/web */
  webDistDir: path.resolve(repoRoot, env.CGEL_WEB_DIST ?? 'apps/web/dist'),
  adminPasscode: env.ADMIN_PASSCODE ?? '',
  /** 本機台灣 OSM 資料庫（npm run osm:setup 建立）。檔案存在且 OSM_LOCAL 不是 off 就取代公用 Overpass */
  osmLocalDb: env.OSM_LOCAL_DB ? path.resolve(repoRoot, env.OSM_LOCAL_DB) : path.join(dataDir, 'osm', 'taiwan.sqlite'),
  osmLocalEnabled: (env.OSM_LOCAL ?? 'auto').toLowerCase() !== 'off',
  /** 公用 Overpass 站台清單覆寫；null = 用 mapdata/overpass.ts 的預設清單 */
  overpassEndpoints: parseOverpassEndpoints(env.OVERPASS_ENDPOINTS),
  /** 只在 npm start 自動啟動，設 BROUTER_AUTO_START=0 關閉，桌面版由 App 管理。 */
  brouterAutoStart: runtimeMode === 'dev' && env.npm_lifecycle_event === 'start' && env.BROUTER_AUTO_START !== '0',
  brouterUrl: env.BROUTER_URL ?? 'http://127.0.0.1:17777',
  googleMapsApiKey: env.GOOGLE_MAPS_API_KEY ?? '',
  cesiumIonToken: env.CESIUM_ION_TOKEN ?? '',
  cwaApiKey: env.CWA_API_KEY ?? '',
  geminiApiKey: env.GEMINI_API_KEY?.trim() ?? '',
  geminiDecisionsDailyLimit: parsePositiveInt(env.GEMINI_DECISIONS_DAILY_LIMIT, 1000),
  tdxClientId: env.TDX_CLIENT_ID ?? '',
  tdxClientSecret: env.TDX_CLIENT_SECRET ?? '',
  tdxQuota: {
    monthlyCallLimit: parsePositiveInt(env.TDX_MONTHLY_CALL_LIMIT, 4500),
    monthlyByteLimit: parsePositiveInt(env.TDX_MONTHLY_BYTE_LIMIT, 450 * 1024 * 1024),
    warnRatio: parseRatio(env.TDX_QUOTA_WARN_RATIO, 0.8),
    pauseRatio: parseRatio(env.TDX_QUOTA_PAUSE_RATIO, 0.95),
  },
  stravaClientId: env.STRAVA_CLIENT_ID ?? '',
  stravaClientSecret: env.STRAVA_CLIENT_SECRET ?? '',
  /** Garmin Connect IQ 商店的資料欄位頁面（公開網址，不是金鑰）；沒設 = 官方商店頁，設成空字串 = 加入頁不顯示 Garmin */
  garminStoreUrl: env.GARMIN_STORE_URL ?? GARMIN_STORE_URL_DEFAULT,
  /** 紀念影片產生器：錄影用的 Chrome、網頁網址前綴、ffmpeg 與背景工作的 nice 值 */
  recapChromePath: env.RECAP_CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  recapVideoBaseUrl: env.RECAP_VIDEO_BASE_URL ?? `http://127.0.0.1:${Number(env.PORT ?? 3300)}`,
  ffmpegPath: env.FFMPEG_PATH ?? '/opt/homebrew/bin/ffmpeg',
  recapVideoNice: Number(env.RECAP_VIDEO_NICE ?? 10),
  /** 紀念影片功能開關（手繪版完成前預設關閉）。安裝包版固定 0，改由影片製作套件是否安裝決定 */
  recapVideoEnabled: env.RECAP_VIDEO_ENABLED === '1',
  /**
   * 影片製作套件的安裝位置（安裝包版由桌面程式設成 <userData>/video-pack）。沒設 = 本機模式：
   * 即時打包模板，用系統 Chrome 與 ffmpeg，不提供套件下載。
   */
  videoPackDir: env.VIDEO_PACK_DIR?.trim() ? path.resolve(repoRoot, env.VIDEO_PACK_DIR.trim()) : null,
  /** 影片工具（FFmpeg 等，第一次啟動時下載）的資料夾；安裝包版由桌面程式設成 <userData>/video-tools */
  videoToolsDir: env.VIDEO_TOOLS_DIR?.trim() ? path.resolve(repoRoot, env.VIDEO_TOOLS_DIR.trim()) : null,
  /** 安裝包內建的唯讀影片製作套件位置（Resources/video-pack）；<userData>/video-pack 沒有較新套件時使用 */
  videoPackBundledDir: env.VIDEO_PACK_BUNDLED_DIR?.trim() ? path.resolve(repoRoot, env.VIDEO_PACK_BUNDLED_DIR.trim()) : null,
  /** 直接指定套件 zip 的下載網址（校驗碼在同網址加 .sha256）；測試指到本機假 server，沒設就依 App 版本組出 GitHub Releases 位置 */
  videoPackUrl: env.VIDEO_PACK_URL?.trim() ? env.VIDEO_PACK_URL.trim() : null,
  /** 離線地圖資料包 zip 網址（測試與自架用；正式安裝包用 GitHub Releases，見 shared/osmPack.ts） */
  osmPackUrl: env.OSM_PACK_URL?.trim() ? env.OSM_PACK_URL.trim() : null,
} as const;

/** 前端需要的設定。地圖金鑰本來就會出現在瀏覽器請求裡，請在供應商後台限制網域。 */
export function publicConfig(live: { recapVideo?: boolean } = {}): PublicConfig {
  return {
    googleMapsApiKey: config.googleMapsApiKey,
    cesiumIonToken: config.cesiumIonToken,
    garminStoreUrl: config.garminStoreUrl,
    features: {
      cwa: Boolean(config.cwaApiKey),
      tdx: Boolean(config.tdxClientId && config.tdxClientSecret),
      strava: Boolean(config.stravaClientId && config.stravaClientSecret),
      /** 影片製作套件裝好後才開，所以由呼叫端傳入即時的值（services.video.enabled） */
      recapVideo: live.recapVideo ?? config.recapVideoEnabled,
    },
  };
}
