/**
 * Mac 安裝包模式（Electron `app.isPackaged`）的路徑與 server／BRouter 啟動指令。純函式，不依賴 electron。
 *
 * 程式在 `.app/Contents/Resources/`（唯讀）；使用者資料全部在 Electron 的 userData
 * （`~/Library/Application Support/CycleEagleEye/`）：
 *
 *   Resources/server/index.mjs     server（esbuild 單檔，用 Electron 內建 Node 執行）
 *   Resources/web/                 網頁 dist
 *   Resources/.env.example
 *   Resources/jre/bin/java         jlink 精簡 Java
 *   Resources/brouter/brouter.jar、profiles2/
 *   Resources/video-pack/          內建影片製作套件（唯讀；開箱即用，不複製到 userData 避免佔雙份空間）
 *   <userData>/.env
 *   <userData>/data/               DB、log、karoo、osm
 *   <userData>/data/brouter/segments4/        台灣路網（第一次開啟時下載）
 *   <userData>/data/brouter-download/         下載中的暫存（四個檔都完成才整個搬過去）
 *   <userData>/data/brouter-setup.json        下載進度（給 server 的系統狀態與規劃錯誤；下載完成就刪）
 *   <userData>/video-tools/<版本>/             影片工具（FFmpeg 等），第一次啟動時由 server 從 npm 下載
 *   <userData>/video-pack/                    使用者下載的更新版影片製作套件（可寫入；版本較新時優先使用）
 *   <userData>/osm/taiwan.sqlite              離線地圖資料包（使用者在設定頁下載；OSM_LOCAL_DB 指向這裡）
 */
import fs from 'node:fs';
import { serverBrouterUrl } from './config.js';
import path from 'node:path';
import {
  BROUTER_SETUP_FILE_ENV,
  isAppVersionCompatible,
  PACKAGED_ENV,
  SUPERVISED_ENV,
  VIDEO_PACK_MANIFEST_FILE,
  VideoPackManifest,
  VIDEO_TOOLS_VERSION,
} from '@cgel/shared';
import type { DesktopPaths } from './config.js';
import type { LaunchSpec } from './supervisor.js';

/** 安裝包版的 app 名稱：決定 userData 位置 ~/Library/Application Support/CycleEagleEye（2026-12-07 改名，見 userDataMigrate.ts） */
export const PACKAGED_APP_NAME = "CycleEagleEye";
/**
 * 開發版（npm run app）的 app 名稱：userData 是 ~/Library/Application Support/CycleEagleEye Dev，
 * 和安裝包版分開（視窗位置、登入 cookie、單一實例鎖各自一份，兩個可以同時開）。
 */
export const DEV_APP_NAME = "CycleEagleEye Dev";

/** main.ts 在 app ready 前用 app.setName() 設定；Electron 的 userData 與 logs 資料夾名稱跟著它 */
export function desktopAppName(isPackaged: boolean): string {
  return isPackaged ? PACKAGED_APP_NAME : DEV_APP_NAME;
}

export interface PackagedPaths extends DesktopPaths {
  resourcesDir: string;
  userDataDir: string;
  envExampleFile: string;
  javaBinary: string;
  brouterProfilesDir: string;
  brouterSegmentsDir: string;
  brouterCustomProfilesDir: string;
  brouterDownloadDir: string;
  /** 路網下載進度檔（BrouterSetupFile），server 從 CGEL_BROUTER_SETUP_FILE 得知路徑 */
  brouterSetupFile: string;
  /** 使用者下載的更新版影片製作套件位置（<userData>/video-pack，可寫入）；server 從 VIDEO_PACK_DIR 得知 */
  videoPackDir: string;
  /** 安裝包內建的唯讀影片製作套件位置（Resources/video-pack）；server 從 VIDEO_PACK_BUNDLED_DIR 得知 */
  bundledVideoPackDir: string;
  /** 影片工具（第一次啟動時從 npm 下載）放的地方；server 從 VIDEO_TOOLS_DIR 得知 */
  videoToolsDir: string;
  /** 離線地圖資料包的安裝位置（<userData>/osm/taiwan.sqlite）；server 從 OSM_LOCAL_DB 得知 */
  osmDbFile: string;
}

/**
 * 安裝包模式的 .env 位置：CGEL_ENV_FILE（測試用）優先，否則 <userData>/.env。相對路徑以 userData 為準。
 */
export function resolvePackagedEnvFile(userDataDir: string, env: NodeJS.ProcessEnv): string {
  const custom = env.CGEL_ENV_FILE?.trim();
  return custom ? path.resolve(userDataDir, custom) : path.join(userDataDir, '.env');
}

/**
 * 資料目錄：環境變數 DATA_DIR → .env 的 DATA_DIR → <userData>/data。
 * 相對路徑以 userData 為準（程式資料夾唯讀，不能放資料）。
 */
export function resolvePackagedDataDir(
  userDataDir: string,
  env: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
): string {
  const raw = env.DATA_DIR?.trim() || dotEnv.DATA_DIR?.trim() || 'data';
  return path.resolve(userDataDir, raw);
}

export function resolvePackagedPaths(
  resourcesDir: string,
  userDataDir: string,
  env: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
): PackagedPaths {
  const dataDir = resolvePackagedDataDir(userDataDir, env, dotEnv);
  const logsDir = path.join(dataDir, 'logs');
  const serverDir = path.join(resourcesDir, 'server');
  const webDistDir = path.join(resourcesDir, 'web');
  const brouterDir = path.join(dataDir, 'brouter');
  const brouterResources = path.join(resourcesDir, 'brouter');
  return {
    repoRoot: serverDir,
    envFile: resolvePackagedEnvFile(userDataDir, env),
    dataDir,
    logsDir,
    serverLogFile: path.join(logsDir, 'server.log'),
    brouterLogFile: path.join(logsDir, 'brouter.log'),
    appIconFile: path.join(resourcesDir, 'icon-1024.png'),
    webDistDir,
    webDistIndex: path.join(webDistDir, 'index.html'),
    serverDir,
    serverEntry: path.join(serverDir, 'index.mjs'),
    brouterDir,
    brouterJar: path.join(brouterResources, 'brouter.jar'),
    brouterStartScript: '',
    resourcesDir,
    userDataDir,
    envExampleFile: path.join(resourcesDir, '.env.example'),
    javaBinary: path.join(resourcesDir, 'jre', 'bin', 'java'),
    brouterProfilesDir: path.join(brouterResources, 'profiles2'),
    brouterSegmentsDir: path.join(brouterDir, 'segments4'),
    brouterCustomProfilesDir: path.join(brouterDir, 'customprofiles'),
    brouterDownloadDir: path.join(dataDir, 'brouter-download'),
    brouterSetupFile: path.join(dataDir, 'brouter-setup.json'),
    videoPackDir: path.join(userDataDir, 'video-pack'),
    bundledVideoPackDir: path.join(resourcesDir, 'video-pack'),
    videoToolsDir: path.join(userDataDir, 'video-tools'),
    osmDbFile: path.join(userDataDir, 'osm', 'taiwan.sqlite'),
  };
}

/** 安裝包的 server 預設只聽本機（見 buildPackagedServerEnv） */
export const PACKAGED_DEFAULT_HOST = '127.0.0.1';

export type BundledVideoPackCheck =
  | { valid: true; packVersion: string; dir: string }
  | { valid: false; reason: string };

/** 讀 Resources/server/package.json 的版本號（驗證內建套件相容性用） */
export function readPackagedAppVersion(serverDir: string): string {
  try {
    const raw = fs.readFileSync(path.join(serverDir, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * 同步快速檢查安裝包內建的 Resources/video-pack：確認 manifest.json 格式、App 版本相容、
 * 必要入口檔案存在且大小符合、chrome 具備執行權限。套件不含 FFmpeg（server 另外下載）。
 */
export function inspectBundledVideoPack(bundledDir: string, appVersion: string): BundledVideoPackCheck {
  const manifestFile = path.join(bundledDir, VIDEO_PACK_MANIFEST_FILE);
  let text: string;
  try {
    text = fs.readFileSync(manifestFile, 'utf8');
  } catch {
    return { valid: false, reason: '找不到內建套件的 manifest.json' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { valid: false, reason: '內建套件的 manifest.json 不是有效的 JSON' };
  }
  const parsed = VideoPackManifest.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      reason: `內建套件的 manifest.json 格式不符（${parsed.error.issues[0]?.path.join('.') || '欄位'}）`,
    };
  }
  const manifest = parsed.data;
  if (!isAppVersionCompatible(manifest, appVersion)) {
    const hi = manifest.appVersionMax ? `～${manifest.appVersionMax}` : ' 以上';
    return {
      valid: false,
      reason: `內建套件 ${manifest.packVersion} 支援 App ${manifest.appVersionMin}${hi}，目前是 ${appVersion}`,
    };
  }
  const e = manifest.entries;
  const required = [
    `${e.site}/index.html`,
    e.worker,
    e.timeline,
    `${e.nodeModules}/@remotion/renderer/package.json`,
    e.chrome,
  ];
  for (const rel of required) {
    const expected = manifest.files[rel];
    if (!expected) return { valid: false, reason: `內建套件 manifest 缺少必要檔案 ${rel}` };
    let st: fs.Stats;
    try {
      st = fs.statSync(path.join(bundledDir, rel));
    } catch {
      return { valid: false, reason: `內建套件缺少檔案 ${rel}` };
    }
    if (!st.isFile() || st.size !== expected.size) {
      return { valid: false, reason: `內建套件檔案不完整：${rel}` };
    }
  }
  if (manifest.videoToolsVersion !== VIDEO_TOOLS_VERSION) {
    return { valid: false, reason: `內建套件需要影片工具 ${manifest.videoToolsVersion}，這個 App 用的是 ${VIDEO_TOOLS_VERSION}` };
  }
  for (const rel of [e.chrome]) {
    try {
      fs.accessSync(path.join(bundledDir, rel), fs.constants.X_OK);
    } catch {
      return { valid: false, reason: `內建套件執行檔沒有執行權限：${rel}` };
    }
  }
  return { valid: true, packVersion: manifest.packVersion, dir: bundledDir };
}

export interface PackagedServerEnvOptions {
  /** 測試或呼叫端可傳入預先檢查好的結果；未傳時自動檢查 paths.bundledVideoPackDir */
  bundledVideoPack?: BundledVideoPackCheck;
  /** 內建套件無效而降級關閉紀念影片時的提示回呼（由 main.ts 寫進紀錄） */
  onBundledVideoPackWarning?: (message: string) => void;
}

/**
 * server 子行程的環境變數，等效於 `node --env-file-if-exists=<.env>`：
 * .env 的值先放，程式自己的環境變數蓋過去（--env-file 不覆寫已存在的變數）。
 * 最後蓋上安裝包固定值：路徑、埠號、ELECTRON_RUN_AS_NODE、CGEL_PACKAGED，以及紀念影片套件：
 * - `VIDEO_PACK_DIR` 固定指到可寫入的 `<userData>/video-pack`（給設定頁下載更新版套件使用）。
 * - 若安裝包內的 `Resources/video-pack` 驗證通過：同時傳入唯讀的 `VIDEO_PACK_BUNDLED_DIR` 並預設開啟 `RECAP_VIDEO_ENABLED=1`；
 *   不把套件複製到 userData，避免佔雙份硬碟空間。
 * - 若內建套件無效：降級設 `RECAP_VIDEO_ENABLED=0`、不傳 `VIDEO_PACK_BUNDLED_DIR` 並發出提示（若 userData 已有有效下載套件仍可使用）。
 *
 * HOST 預設 127.0.0.1（.env 或環境變數有寫才照寫的）：安裝包是 ad-hoc 簽章，開了防火牆的 Mac 在 0.0.0.0 listen
 * 會跳「是否接受傳入連線」；本機視窗與 Tailscale Funnel（tailscaled 轉到 127.0.0.1）都只需要 loopback。
 */
export function buildPackagedServerEnv(
  baseEnv: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
  paths: PackagedPaths,
  port: number,
  brouterPort: number,
  opts: PackagedServerEnvOptions = {},
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...dotEnv, ...baseEnv };
  delete merged.VIDEO_PACK_BUNDLED_DIR;
  const bundled = opts.bundledVideoPack ?? inspectBundledVideoPack(paths.bundledVideoPackDir, readPackagedAppVersion(paths.serverDir));
  if (!bundled.valid) {
    opts.onBundledVideoPackWarning?.(
      `內建影片製作套件無效（${bundled.reason}），已降級為關閉紀念影片功能；可到設定頁下載影片製作套件。`,
    );
  }
  return {
    ...merged,
    ELECTRON_RUN_AS_NODE: '1',
    [SUPERVISED_ENV]: '1',
    [PACKAGED_ENV]: '1',
    [BROUTER_SETUP_FILE_ENV]: paths.brouterSetupFile,
    HOST: merged.HOST?.trim() || PACKAGED_DEFAULT_HOST,
    PORT: String(port),
    DATA_DIR: paths.dataDir,
    CGEL_ENV_FILE: paths.envFile,
    CGEL_APP_ROOT: paths.repoRoot,
    CGEL_WEB_DIST: paths.webDistDir,
    CGEL_ENV_EXAMPLE: paths.envExampleFile,
    BROUTER_URL: serverBrouterUrl(merged, brouterPort),
    RECAP_VIDEO_ENABLED: bundled.valid ? '1' : '0',
    VIDEO_PACK_DIR: paths.videoPackDir,
    VIDEO_TOOLS_DIR: paths.videoToolsDir,
    ...(bundled.valid ? { VIDEO_PACK_BUNDLED_DIR: bundled.dir } : {}),
    OSM_LOCAL_DB: paths.osmDbFile,
  };
}

/** 安裝包模式：用 Electron 執行檔本身（ELECTRON_RUN_AS_NODE=1）跑 Resources/server/index.mjs，不需要 Node 或 tsx */
export function buildPackagedServerLaunch(
  paths: PackagedPaths,
  electronBinary: string,
  baseEnv: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
  port: number,
  brouterPort: number,
  opts: PackagedServerEnvOptions = {},
): LaunchSpec {
  return {
    command: electronBinary,
    args: [paths.serverEntry],
    cwd: paths.serverDir,
    env: buildPackagedServerEnv(baseEnv, dotEnv, paths, port, brouterPort, opts),
    port,
  };
}

export interface BrouterLaunch {
  command: string;
  args: string[];
}

export interface BrouterTuning {
  /** Java 記憶體上限（預設 512M，同 scripts/brouter-start.sh） */
  xmx?: string;
  threads?: number;
  bind?: string;
}

/** 與 scripts/brouter-start.sh 相同的參數，但直接用安裝包裡的 jre/bin/java 啟動 */
export function buildBrouterLaunch(paths: PackagedPaths, port: number, tuning: BrouterTuning = {}): BrouterLaunch {
  const xmx = tuning.xmx ?? '512M';
  return {
    command: paths.javaBinary,
    args: [
      `-Xmx${xmx}`,
      `-Xms${xmx}`,
      '-Xmn8M',
      '-DmaxRunningTime=300',
      '-DuseRFCMimeType=false',
      '-cp',
      paths.brouterJar,
      'btools.server.RouteServer',
      paths.brouterSegmentsDir,
      paths.brouterProfilesDir,
      paths.brouterCustomProfilesDir,
      String(port),
      String(tuning.threads ?? 8),
      tuning.bind ?? '127.0.0.1',
    ],
  };
}
