import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  powerSaveBlocker,
  screen,
  session,
  shell,
  Tray,
  type NativeImage,
  type WebContents,
} from 'electron';
import { API, SystemStatusResponse, UpdateServerMessage } from '@cgel/shared';
import { launchApplyHelper } from './update/apply.js';
import { createBlockerQuery } from './update/blockerQuery.js';
import { UPDATE_BASE_URL, UPDATE_PUBLIC_KEY } from './update/buildConfig.js';
import { UpdateController } from './update/controller.js';
import { freeBytesAt } from './update/files.js';
import { stopChild, type LoggedChild } from './childProcess.js';
import {
  buildChildPath,
  findNodeBinary,
  findRepoRoot,
  isExecutableFile,
  readDotEnvFile,
  resolveBrouterPort,
  resolveDesktopPaths,
  resolveEnvFile,
  resolvePort,
  serverBrouterUrl,
  type DesktopPaths,
} from './config.js';
import { bannerText, retryLabel, type BrouterSetupState } from './brouterDownload.js';
import { PackagedBrouter } from './brouterManager.js';
import { openTailscaleApp } from './openTailscale.js';
import { readLastLogLines } from './logRotator.js';
import { writePortEnvFile } from './envPasscode.js';
import { portConflictDataUrl, portReminder } from './portConflictPage.js';
import { isPortFree, listenerName } from './ports.js';
import { registerDesktopIpc, revealEnvLocation, type PortConflictPage } from './ipc.js';
import {
  applyMainNavigationDecision,
  applyStravaOAuthNavigationDecision,
  classifyWindowOpenUrl,
  isAllowedLocalOrigin,
} from './navigation.js';
import { detectExistingServer } from './probe.js';
import { buildPackagedServerLaunch, desktopAppName, resolvePackagedEnvFile, resolvePackagedPaths } from './packaged.js';
import { ATTACHED_RESET_MESSAGE, resetDialogDataUrl } from './resetDialogPage.js';
import { LEGACY_USER_DATA_NAMES, migrateLegacyUserData } from './userDataMigrate.js';
import { buildServerLaunch, maybeStartBrouter, startWebBuild, webDistExists } from './services.js';
import {
  appendProgressLog,
  attachedBannerScript,
  brouterBannerScript,
  ERROR_STATUS_ACTIONS,
  PAGE_SAFE_ACTIONS,
  parseDesktopAction,
  statusPageDataUrl,
  type DesktopAction,
  type StatusPageInput,
} from './statusPage.js';
import { ServerSupervisor, type SupervisorState } from './supervisor.js';
import { trayIconPng } from './trayIcon.js';
import { loadWindowBounds, saveWindowBounds } from './windowState.js';

const STATUS_POLL_MS = 20_000;
/**
 * 安裝包模式（.app 裡執行）：程式在唯讀的 Contents/Resources，資料在 userData，server 用 Electron 內建 Node 跑，
 * BRouter 用內建 jre 跑、路網第一次開啟時下載。開發模式（npm run app）維持原本行為。
 */
const packaged = app.isPackaged;
/** 開發版叫「… (Dev)」：userData 與安裝包版分開，兩個可以同時開（見 packaged.ts 的 desktopAppName） */
const APP_NAME = desktopAppName(packaged);

app.setName(APP_NAME);
// 測試時可把視窗位置等資料放到暫存目錄，不寫進使用者的 Application Support
if (process.env.CGEL_DESKTOP_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.CGEL_DESKTOP_USER_DATA));
} else {
  // 2026-12-07 改名：第一次啟動時把舊名稱的 userData 資料夾搬到新名稱
  // （必須在 Electron 建立新資料夾之前做；失敗就保留舊資料夾，不影響啟動）。
  migrateLegacyUserData(
    app.getPath('appData'),
    packaged ? LEGACY_USER_DATA_NAMES.packaged : LEGACY_USER_DATA_NAMES.dev,
    APP_NAME,
    (message) => console.error(`[desktop] ${message}`),
  );
}

/** 目前的模式：managed＝自己啟動 server；attached＝連到已在執行的 server；blocked＝啟動前就失敗（埠被佔用、找不到 node…） */
type Mode = 'checking' | 'managed' | 'attached' | 'blocked';

const repoRoot = packaged ? process.resourcesPath : findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
let mode: Mode = 'checking';
const initial = loadPaths();
let paths: DesktopPaths = initial.paths;
let currentPort = initial.port;
let serverReady = false;
let mainWindow: BrowserWindow | null = null;
let resetDialogWindow: BrowserWindow | null = null;
let stravaOAuthWindow: BrowserWindow | null = null;
let portConflict: PortConflictPage | null = null;
let changedServerPort: number | null = null;
let currentStatusPageUrl: string | null = null;
let activeResetDialogUrl: string | null = null;
let tray: Tray | null = null;
let supervisor: ServerSupervisor | null = null;
let brouter: LoggedChild | null = null;
let brouterState: BrouterSetupState = { kind: 'idle' };
let brouterPortWindow: BrowserWindow | null = null;
let packagedBrouter: PackagedBrouter | null = null;
let webBuild: LoggedChild | null = null;
let blockerId: number | null = null;
let publicUrl: string | null = null;
let statusTimer: NodeJS.Timeout | null = null;
let quitting = false;
let cleanedUp = false;
let screenshotSeq = 0;
/** 程式內更新：只有安裝包版有（開發版沒有可以替換的 .app） */
let updater: UpdateController | null = null;
const blockerQuery = createBlockerQuery((message) => supervisor?.send(message));

/** 每次啟動前重新讀 .env（設定頁可能改了 PORT） */
function loadPaths(): { paths: DesktopPaths; port: number; dotEnv: Record<string, string> } {
  if (packaged) {
    const userData = app.getPath('userData');
    const dotEnv = readDotEnvFile(resolvePackagedEnvFile(userData, process.env));
    return {
      paths: resolvePackagedPaths(process.resourcesPath, userData, process.env, dotEnv),
      port: resolvePort(process.env, dotEnv),
      dotEnv,
    };
  }
  const dotEnv = readDotEnvFile(resolveEnvFile(repoRoot, process.env));
  return {
    paths: resolveDesktopPaths(repoRoot, process.env, dotEnv),
    port: resolvePort(process.env, dotEnv),
    dotEnv,
  };
}

function log(message: string): void {
  console.log(`[desktop] ${message}`);
}

function localUrl(pathname: string): string {
  return `http://127.0.0.1:${currentPort}${pathname}`;
}

// ---------- 視窗 ----------

function windowStateFile(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function saveBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  saveWindowBounds(windowStateFile(), mainWindow.getNormalBounds());
}

function loadAppIcon(): NativeImage | undefined {
  if (!fs.existsSync(paths.appIconFile)) return undefined;
  const image = nativeImage.createFromPath(paths.appIconFile);
  return image.isEmpty() ? undefined : image;
}

function createMainWindow(): BrowserWindow {
  const bounds = loadWindowBounds(
    windowStateFile(),
    screen.getAllDisplays().map((d) => d.workArea),
  );
  const icon = loadAppIcon();
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 640,
    minHeight: 480,
    title: APP_NAME,
    ...(icon ? { icon } : {}),
    backgroundColor: '#0f172a',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: desktopPreloadPath(),
    },
  });
  win.once('ready-to-show', () => win.show());

  let saveTimer: NodeJS.Timeout | null = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveBounds, 500);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  // 關閉視窗＝隱藏到選單列，不結束程式
  win.on('close', (event) => {
    saveBounds();
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  guardWebContents(win.webContents);
  win.webContents.on('did-finish-load', () => onPageLoaded(win.webContents));
  return win;
}

/** 導航限制：只允許本機 server；Strava OAuth 開專用授權視窗；其餘 https 外部連結交給系統瀏覽器；狀態頁按鈕（cgel-desktop://）在這裡執行 */
function guardWebContents(wc: WebContents): void {
  const mainNavActions = {
    openExternal: (url: string) => void shell.openExternal(url),
    openStravaOAuth: (url: string) => openStravaOAuthWindow(url),
  };
  wc.on('will-navigate', (event) => {
    const url = event.url;
    const action = parseDesktopAction(url);
    if (action) {
      event.preventDefault();
      // 只有我們自己的狀態頁（主行程剛載入的 data: URL）可以觸發所有動作；本機頁面只能觸發無害的
      const from = wc.getURL();
      const isStatusPage = currentStatusPageUrl !== null && from === currentStatusPageUrl;
      if (isStatusPage || (PAGE_SAFE_ACTIONS.includes(action) && isAllowedLocalOrigin(from, currentPort))) {
        void runAction(action);
      }
      return;
    }
    if (!applyMainNavigationDecision(url, currentPort, mainNavActions, { isMainFrame: event.isMainFrame })) {
      event.preventDefault();
    }
  });
  wc.on('will-redirect', (event) => {
    if (!applyMainNavigationDecision(event.url, currentPort, mainNavActions, { isMainFrame: event.isMainFrame })) {
      event.preventDefault();
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    const decision = classifyWindowOpenUrl(url, currentPort);
    if (decision === 'allow-internal') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: desktopPreloadPath() },
        },
      };
    }
    if (decision === 'open-strava-oauth') openStravaOAuthWindow(url);
    else if (decision === 'open-external') void shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child) => guardWebContents(child.webContents));
}

/**
 * 開啟 App 內專用的 Strava OAuth 授權視窗：
 * - 與主視窗共用同一個 session，讓 /api/strava/callback 帶得到主辦人登入 cookie
 * - 不掛 preload、開啟 sandbox + contextIsolation + nodeIntegration: false
 * - 只允許 Strava 登入／授權白名單路徑與本機 /api/strava/callback；完成後關窗並重載主視窗
 */
function openStravaOAuthWindow(authorizeUrl: string): void {
  if (stravaOAuthWindow && !stravaOAuthWindow.isDestroyed()) {
    stravaOAuthWindow.destroy();
    stravaOAuthWindow = null;
  }

  const hasVisibleMain = mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible();
  const sharedSession =
    mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.session : session.defaultSession;
  const icon = loadAppIcon();
  const win = new BrowserWindow({
    width: 560,
    height: 760,
    minWidth: 420,
    minHeight: 560,
    title: '連結 Strava',
    ...(icon ? { icon } : {}),
    ...(hasVisibleMain ? { parent: mainWindow! } : {}),
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      session: sharedSession,
    },
  });
  stravaOAuthWindow = win;

  let finished = false;
  let showingThirdPartyNotice = false;

  win.on('closed', () => {
    if (stravaOAuthWindow === win) stravaOAuthWindow = null;
  });

  const oauthActions = {
    finishCallback: (returnUrl: string) => {
      if (finished) return;
      finished = true;
      setImmediate(() => {
        if (!win.isDestroyed()) win.close();
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        currentStatusPageUrl = null;
        void mainWindow.loadURL(returnUrl).catch((err: unknown) => log(`重新載入 Strava 頁面失敗：${String(err)}`));
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    },
    openExternalThirdPartyLogin: (url: string) => {
      void shell.openExternal(url);
      if (showingThirdPartyNotice || win.isDestroyed()) return;
      showingThirdPartyNotice = true;
      void dialog
        .showMessageBox(win, {
          type: 'info',
          title: '請改用 Email 登入 Strava',
          message: '授權視窗不支援 Google 或 Apple 第三方登入',
          detail:
            '這個連結已交由系統瀏覽器開啟，但在系統瀏覽器登入不會同步到桌面 App。請回到這個授權視窗，改用 Strava 帳號的 Email（密碼或一次性驗證碼）登入。',
          buttons: ['我知道了'],
        })
        .catch(() => {})
        .finally(() => {
          showingThirdPartyNotice = false;
        });
    },
  };

  win.webContents.on('will-navigate', (event) => {
    if (!applyStravaOAuthNavigationDecision(event.url, currentPort, oauthActions, { isMainFrame: event.isMainFrame })) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    if (!applyStravaOAuthNavigationDecision(event.url, currentPort, oauthActions, { isMainFrame: false })) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event) => {
    if (!applyStravaOAuthNavigationDecision(event.url, currentPort, oauthActions, { isMainFrame: event.isMainFrame })) {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    applyStravaOAuthNavigationDecision(url, currentPort, oauthActions, { isWindowOpen: true });
    return { action: 'deny' };
  });

  void win.loadURL(authorizeUrl).catch((err: unknown) => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (finished || code === 'ERR_ABORTED') return;
    log(`開啟 Strava 授權視窗失敗：${String(err)}`);
  });
}

function onPageLoaded(wc: WebContents): void {
  const url = wc.getURL();
  if (url.startsWith('data:')) {
    // 狀態頁的 CSP 不允許腳本，由主行程把 log 捲到最新一行
    void wc
      .executeJavaScript(`(() => { const el = document.getElementById('log'); if (el) el.scrollTop = el.scrollHeight; })();`)
      .catch(() => {});
  }
  maybeTakeScreenshot(wc, url.startsWith('data:') ? 'status' : 'dashboard');
  if (!isAllowedLocalOrigin(url, currentPort)) return;
  // 剛更新完的版本：主視窗與自己啟動的 server 都就緒，才算啟動成功
  if (wc === mainWindow?.webContents && mode === 'managed' && serverReady) updater?.confirmStarted();
  if (mode === 'attached') void wc.executeJavaScript(attachedBannerScript()).catch(() => {});
  updateBrouterBanner(brouterState);
}

/** 安裝包模式：把路網下載進度／失敗顯示在儀表板底部（只在本機 server 的頁面上） */
function updateBrouterBanner(state: BrouterSetupState): void {
  const wc = mainWindow?.webContents;
  if (!wc || wc.isDestroyed() || !isAllowedLocalOrigin(wc.getURL(), currentPort)) return;
  if (state.kind === 'conflict' && mode === 'attached') {
    const message = bannerText(state) + ' 請在外部伺服器調整路由引擎設定。';
    void wc.executeJavaScript(brouterBannerScript(message, false)).catch(() => {});
    return;
  }
  const label = retryLabel(state);
  void wc.executeJavaScript(brouterBannerScript(bannerText(state), label !== null, label ?? undefined)).catch(() => {});
}

let lastLoggedBrouterKind: BrouterSetupState['kind'] | null = null;
function onBrouterState(state: BrouterSetupState): void {
  brouterState = state;
  if (state.kind !== 'conflict') brouterPortWindow?.destroy();
  if (state.kind !== lastLoggedBrouterKind) {
    lastLoggedBrouterKind = state.kind;
    log(`路線引擎：${state.kind}${state.kind === 'failed' ? `（${state.message}）` : ''}`);
  }
  updateBrouterBanner(state);
  rebuildTrayMenu();
}

/** 測試／除錯用：設定 CGEL_DESKTOP_SCREENSHOT_DIR 時，每次頁面載入 3 秒後把視窗內容存成 <序號>-<頁面>.png（只截這個視窗，不截整個螢幕） */
function maybeTakeScreenshot(wc: WebContents, kind: 'status' | 'dashboard'): void {
  const dir = process.env.CGEL_DESKTOP_SCREENSHOT_DIR;
  if (!dir) return;
  const file = path.resolve(dir, `${String(++screenshotSeq).padStart(2, '0')}-${kind}.png`);
  setTimeout(() => {
    if (wc.isDestroyed()) return;
    void wc
      .capturePage()
      .then((image) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, image.toPNG());
        log(`截圖：${file}`);
      })
      .catch((err: unknown) => log(`截圖失敗：${String(err)}`));
  }, 3000);
}

function showWindow(): void {
  // macOS 可能在 app ready 之前就送出 activate／second-instance（剛安裝完連點圖示、從 Dock 開啟）。
  // 這時還不能讀 screen 或建立視窗；whenReady 之後本來就會建立主視窗，所以直接略過。
  if (!app.isReady()) return;
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function showServerConflict(port: number): Promise<void> {
  const owner = await listenerName(port);
  if (quitting || !mainWindow || mainWindow.isDestroyed()) return;
  mode = 'blocked';
  setServerReady(false);
  const url = portConflictDataUrl(port, owner);
  const otherPort = resolveBrouterPort(process.env, loadPaths().dotEnv);
  currentStatusPageUrl = url;
  portConflict = {
    url,
    senderId: mainWindow.webContents.id,
    isFree: async (candidate) => candidate !== otherPort && isPortFree(candidate),
    apply: async (candidate) => {
      writePortEnvFile(paths.envFile, 'PORT', candidate);
      // 這次手動改埠優先於啟動 App 時繼承的環境變數。
      delete process.env.PORT;
      changedServerPort = candidate;
      await boot().catch(() => block('啟動失敗', '已儲存新埠號，請重新啟動伺服器。'));
    },
  };
  await mainWindow.loadURL(url);
}

/** 儀表板只能要求開啟狀態頁，寫入權限限於這個 modal 的主 frame。 */
async function showBrouterConflict(port: number): Promise<void> {
  if (mode !== 'managed' || !serverReady || quitting) return;
  showWindow();
  if (brouterPortWindow) {
    brouterPortWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 640, height: 500, resizable: false, show: false,
    parent: mainWindow!, modal: true, backgroundColor: '#0f172a',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: desktopPreloadPath() },
  });
  brouterPortWindow = win;
  win.on('closed', () => {
    if (brouterPortWindow === win) {
      brouterPortWindow = null;
      portConflict = null;
    }
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const owner = await listenerName(port);
  if (win.isDestroyed()) return;
  const url = portConflictDataUrl(port, owner, true);
  portConflict = {
    url,
    senderId: win.webContents.id,
    isFree: async (candidate) => candidate !== currentPort && isPortFree(candidate),
    apply: async (candidate) => {
      writePortEnvFile(paths.envFile, 'BROUTER_PORT', candidate);
      delete process.env.BROUTER_PORT;
      win.destroy();
      mode = 'checking';
      setServerReady(false);
      // 重建 manager 讓 Java 與 server 一起重讀新埠號。外部服務不在監管範圍。
      await supervisor?.stop();
      await packagedBrouter?.stop();
      packagedBrouter = null;
      onBrouterState({ kind: 'idle' });
      if (!quitting) await boot().catch(() => block('啟動失敗', '已儲存新埠號，請重新啟動伺服器。'));
    },
  };
  win.once('ready-to-show', () => win.show());
  await win.loadURL(url).catch(() => { if (!win.isDestroyed()) win.destroy(); });
}

function showStatus(input: StatusPageInput): void {
  portConflict = null;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const url = statusPageDataUrl(input);
  currentStatusPageUrl = url;
  void mainWindow.loadURL(url).catch(() => {});
}

function showError(title: string, message: string, logTail: string): void {
  showStatus({
    kind: 'error',
    title,
    message,
    log: logTail || '（沒有紀錄）',
    actions: ERROR_STATUS_ACTIONS,
  });
}

function loadDashboard(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  currentStatusPageUrl = null;
  void mainWindow.loadURL(localUrl('/host')).catch((err: unknown) => log(`載入儀表板失敗：${String(err)}`));
}

function openResetPasscodeDialog(): void {
  if (stravaOAuthWindow && !stravaOAuthWindow.isDestroyed()) {
    stravaOAuthWindow.destroy();
    stravaOAuthWindow = null;
  }
  if (resetDialogWindow && !resetDialogWindow.isDestroyed()) {
    resetDialogWindow.show();
    resetDialogWindow.focus();
    return;
  }
  const attached = mode === 'attached';
  const dialogUrl = resetDialogDataUrl({ attached });
  activeResetDialogUrl = dialogUrl;

  const hasVisibleMain = mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible();
  const icon = loadAppIcon();
  const win = new BrowserWindow({
    width: 440,
    height: attached ? 220 : 360,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: '重設主辦人密碼',
    ...(icon ? { icon } : {}),
    ...(hasVisibleMain ? { parent: mainWindow!, modal: true } : {}),
    backgroundColor: '#0f172a',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: desktopPreloadPath(),
    },
  });
  resetDialogWindow = win;

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (resetDialogWindow === win) {
      resetDialogWindow = null;
      activeResetDialogUrl = null;
    }
  });

  // 對話框只允許停留在自己的 data: 頁面，禁止導航或開新視窗
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  void win.loadURL(dialogUrl).catch((err: unknown) => {
    log(`開啟重設密碼對話框失敗：${String(err)}`);
    if (!win.isDestroyed()) win.close();
  });
}

/** 進度頁：重新載入整頁會閃，建置輸出用 executeJavaScript 更新 <pre id="log"> */
function updateProgressLog(text: string): void {
  const wc = mainWindow?.webContents;
  if (!wc || !wc.getURL().startsWith('data:')) return;
  void wc
    .executeJavaScript(
      `(() => { const el = document.getElementById('log'); if (el) { el.textContent = ${JSON.stringify(text)}; el.scrollTop = el.scrollHeight; } })();`,
    )
    .catch(() => {});
}

// ---------- 程式內更新 ----------

function createUpdater(): UpdateController {
  return new UpdateController({
    currentVersion: app.getVersion(),
    arch: process.arch,
    osVersion: process.getSystemVersion(),
    publicKey: UPDATE_PUBLIC_KEY,
    baseUrl: UPDATE_BASE_URL,
    userDataDir: app.getPath('userData'),
    execPath: process.execPath,
    pid: process.pid,
    dataDir: () => loadPaths().paths.dataDir,
    // 不帶 cookie、不送任何使用者資料
    fetch: (url, init) => net.fetch(url, { signal: init.signal, credentials: 'omit', cache: 'no-store' }),
    run: (command, args) =>
      new Promise((resolve, reject) => {
        execFile(command, args, { maxBuffer: 1024 * 1024, timeout: 10 * 60_000 }, (err, stdout) =>
          err ? reject(err) : resolve(stdout),
        );
      }),
    freeBytes: freeBytesAt,
    queryBlocker: () => {
      if (mode !== 'managed' || supervisor?.state.kind !== 'running') {
        return Promise.reject(new Error('伺服器不是由這個程式啟動或沒有在執行'));
      }
      return blockerQuery.query();
    },
    stopServices: async () => {
      showStatus({ kind: 'progress', title: '正在安裝更新', message: '完成後程式會自動重新開啟，請不要關機。' });
      await supervisor?.stop();
      await packagedBrouter?.stop();
      packagedBrouter = null;
    },
    restartServices: () => boot(),
    launchHelper: (args) => void launchApplyHelper(args, process.env),
    quit: () => app.quit(),
    openFile: (file) => shell.openPath(file),
    onStatus: (status) => supervisor?.send({ type: 'cgel-update:status', status }),
    log,
    now: Date.now,
  });
}

function onServerMessage(raw: unknown): void {
  const parsed = UpdateServerMessage.safeParse(raw);
  if (!parsed.success || !updater) return;
  const message = parsed.data;
  if (message.type === 'cgel-update:ready') {
    supervisor?.send({ type: 'cgel-update:status', status: updater.status() });
  } else if (message.type === 'cgel-update:blockers') {
    blockerQuery.answer(message.id, message.blocker);
  } else {
    const command = message.command;
    if (command.kind === 'check') void updater.check({ manual: true });
    else if (command.kind === 'cancel') updater.cancel();
    else if (command.kind === 'autoCheck') updater.setAutoCheck(command.enabled);
    else void updater.install(command.version).catch((err: unknown) => log(`安裝更新：${String(err)}`));
  }
}

/** 選單的「檢查更新…」：結果用系統對話框顯示（server 沒開時也能用） */
async function menuCheckUpdate(): Promise<void> {
  const show = (message: string, detail: string, buttons = ['好']) =>
    dialog.showMessageBox({ type: 'info', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });
  if (!updater) {
    await show('這個執行方式不支援程式內更新', '只有安裝包版可以在程式內更新。');
    return;
  }
  await updater.check({ manual: true });
  const status = updater.status();
  if (status.phase !== 'idle') {
    await show('更新正在進行中', '請到「設定」頁看進度。');
  } else if (status.error) {
    await show(status.error.message, status.error.next);
  } else if (!status.available) {
    await show('目前已是最新版本', `版本 ${status.currentVersion}`);
  } else {
    const { version, notes } = status.available;
    const { response } = await show(`有新版 ${version}`, notes, ['立即更新', '稍後']);
    if (response !== 0) return;
    await updater.install(version);
    const after = updater.status();
    if (after.error) await show(after.error.message, after.error.next);
    else if (after.manualInstall) await show('請手動完成安裝', after.manualInstall);
  }
}

// ---------- 防睡眠 ----------

function setServerReady(ready: boolean): void {
  serverReady = ready;
  if (!ready) brouterPortWindow?.destroy();
  if (ready && blockerId === null) {
    blockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!ready && blockerId !== null) {
    powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
  if (ready && changedServerPort === currentPort && mainWindow) {
    changedServerPort = null;
    void dialog.showMessageBox(mainWindow, {
      type: 'info',
      message: `伺服器已改用埠 ${currentPort}`,
      detail: portReminder(currentPort),
      buttons: ['我知道了'],
    });
  }
  if (ready) void refreshPublicUrl();
  rebuildTrayMenu();
}

// ---------- 選單列 ----------

function createTray(): Tray {
  const image = nativeImage.createFromBuffer(trayIconPng(16), { scaleFactor: 1 });
  image.addRepresentation({ scaleFactor: 2, buffer: trayIconPng(32) });
  image.setTemplateImage(true);
  const t = new Tray(image);
  t.setToolTip(APP_NAME);
  return t;
}

function statusLabel(): string {
  if (mode === 'attached') return `已連到現有伺服器（埠 ${currentPort}）`;
  if (mode === 'blocked') return '伺服器沒有啟動';
  if (mode === 'checking') return '檢查中…';
  const state = supervisor?.state;
  switch (state?.kind) {
    case 'running':
      return `伺服器執行中（埠 ${state.port}）`;
    case 'starting':
      return '伺服器啟動中…';
    case 'stopping':
      return '伺服器關閉中…';
    case 'error':
      return '伺服器發生錯誤';
    default:
      return '伺服器沒有執行';
  }
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const canRestart =
    mode === 'blocked' || (mode === 'managed' && supervisor !== null && supervisor.state.kind !== 'stopping');
  const menu = Menu.buildFromTemplate([
    { label: statusLabel(), enabled: false },
    { type: 'separator' },
    { label: '打開儀表板', click: () => openDashboard() },
    {
      label: publicUrl ? `複製對外網址（${publicUrl}）` : '複製對外網址（Funnel 沒開）',
      enabled: publicUrl !== null,
      click: () => {
        if (publicUrl) clipboard.writeText(publicUrl);
      },
    },
    {
      label: mode === 'attached' ? '重新啟動伺服器（請先關掉現有的伺服器）' : '重新啟動伺服器',
      enabled: canRestart,
      click: () => void runAction('restart-server'),
    },
    ...brouterTrayItems(),
    { label: '檢查更新…', click: () => void menuCheckUpdate() },
    { label: '重設主辦人密碼…', click: () => openResetPasscodeDialog() },
    { label: '打開設定檔所在資料夾', click: () => void runAction('reveal-env') },
    { label: '查看紀錄檔', click: () => void runAction('open-logs') },
    { type: 'separator' },
    { label: '結束', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function setupApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  const appSubmenu: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'about' as const, label: `關於 ${APP_NAME}` }, { type: 'separator' as const }] : []),
    { label: '檢查更新…', click: () => void menuCheckUpdate() },
    { label: '重設主辦人密碼…', click: () => openResetPasscodeDialog() },
    { label: '打開設定檔所在資料夾', click: () => void runAction('reveal-env') },
    ...(isMac
      ? [
          { type: 'separator' as const },
          { role: 'hide' as const, label: `隱藏 ${APP_NAME}` },
          { role: 'hideOthers' as const, label: '隱藏其他' },
          { role: 'unhide' as const, label: '全部顯示' },
          { type: 'separator' as const },
          { role: 'quit' as const, label: `結束 ${APP_NAME}` },
        ]
      : [{ type: 'separator' as const }, { role: 'quit' as const, label: '結束' }]),
  ];

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: APP_NAME, submenu: appSubmenu },
      { role: 'editMenu', label: '編輯' },
      { role: 'windowMenu', label: '視窗' },
    ]),
  );
}

/**
 * 路線引擎的選單項目（「連不上路線引擎」的錯誤訊息叫使用者從這裡重新啟動）：
 * - 安裝包：失敗時才出現，下載失敗＝「重試下載台灣路網」，Java 停了＝「重新啟動路線引擎」
 * - 開發版：我們自己啟動的 BRouter 不在時出現「重新啟動路線引擎」（data/brouter 存在才會真的啟動）
 */
function brouterTrayItems(): Electron.MenuItemConstructorOptions[] {
  if (brouterState.kind === 'conflict' && (!serverReady || mode !== 'managed')) return [];
  if (packagedBrouter || brouterState.kind === 'conflict') {
    const label = retryLabel(brouterState);
    return label ? [{ label, click: () => void runAction('retry-brouter-download') }] : [];
  }
  if (packaged || mode === 'checking') return [];
  return [{ label: '重新啟動路線引擎', enabled: brouter === null, click: () => void startDevBrouter() }];
}

/** 開發版：data/brouter 存在且埠沒人在聽就用 scripts/brouter-start.sh 啟動 */
async function startDevBrouter(): Promise<void> {
  if (packaged || brouter) return;
  const loaded = loadPaths();
  const nodeBinary = findNodeBinary(process.env, isExecutableFile);
  const childEnv: NodeJS.ProcessEnv = { ...process.env, PATH: buildChildPath(process.env.PATH, nodeBinary) };
  const port = resolveBrouterPort(process.env, loaded.dotEnv);
  const result = await maybeStartBrouter(loaded.paths, port, childEnv);
  onBrouterState(result.status === 'conflict' ? { kind: 'conflict', port } : { kind: 'idle' });
  log(`BRouter：${result.status}`);
  if (result.status === 'started') {
    brouter = result.handle;
    void result.handle.exited.then(({ code, signal }) => {
      log(`BRouter 結束：code=${code} signal=${signal}`);
      if (brouter === result.handle) brouter = null;
      rebuildTrayMenu();
    });
  }
  rebuildTrayMenu();
}

function openDashboard(): void {
  showWindow();
  // 在狀態頁（錯誤／進度）時維持原畫面；server 正常就確保在儀表板
  const url = mainWindow?.webContents.getURL() ?? '';
  if (serverReady && !isAllowedLocalOrigin(url, currentPort)) loadDashboard();
}

/** 對外網址：呼叫 API.systemStatus（只限本機＋主辦人登入，所以帶上視窗的 cookie）。拿不到就是 null */
async function refreshPublicUrl(): Promise<void> {
  let next: string | null = null;
  if (serverReady) {
    try {
      const res = await session.defaultSession.fetch(localUrl(API.systemStatus), {
        credentials: 'include',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const parsed = SystemStatusResponse.safeParse(await res.json());
        if (parsed.success) next = parsed.data.tailscale.publicUrl;
      }
    } catch {
      next = null;
    }
  }
  if (next !== publicUrl) {
    publicUrl = next;
    rebuildTrayMenu();
  }
}

// ---------- 動作 ----------

async function runAction(action: DesktopAction): Promise<void> {
  switch (action) {
    case 'restart-server':
      if (mode === 'managed' && supervisor) {
        await supervisor.restart();
      } else if (mode === 'blocked') {
        await boot();
      }
      return;
    case 'open-logs':
      fs.mkdirSync(paths.logsDir, { recursive: true });
      await shell.openPath(paths.logsDir);
      return;
    case 'quit':
      app.quit();
      return;
    case 'retry-brouter-download':
      if (brouterState.kind === 'conflict') await showBrouterConflict(brouterState.port);
      else await packagedBrouter?.retry();
      return;
    case 'open-tailscale': {
      const opened = await openTailscaleApp({
        openPath: (p) => shell.openPath(p),
        openByName: (name) =>
          new Promise<void>((resolve, reject) => {
            execFile('open', ['-a', name], (err) => (err ? reject(err) : resolve()));
          }),
        exists: (p) => fs.existsSync(p),
      });
      if (!opened) log('找不到 Tailscale App，沒辦法自動打開');
      return;
    }
    case 'reset-passcode':
      openResetPasscodeDialog();
      return;
    case 'reveal-env': {
      const loaded = loadPaths();
      await revealEnvLocation(loaded.paths.envFile, {
        existsSync: fs.existsSync,
        mkdirSync: fs.mkdirSync,
        showItemInFolder: (p) => shell.showItemInFolder(p),
        openPath: (p) => shell.openPath(p),
      });
      return;
    }
  }
}

function onSupervisorState(state: SupervisorState): void {
  log(`server 狀態：${state.kind}${'port' in state && state.port ? `（埠 ${state.port}）` : ''}`);
  switch (state.kind) {
    case 'starting':
      setServerReady(false);
      showStatus({ kind: 'progress', title: '正在啟動伺服器', message: state.message });
      break;
    case 'running':
      currentPort = state.port;
      setServerReady(true);
      loadDashboard();
      break;
    case 'error':
      setServerReady(false);
      updater?.reportStartFailed();
      showError(state.title, state.message, state.logTail);
      break;
    case 'stopping':
    case 'idle':
      setServerReady(false);
      break;
  }
  rebuildTrayMenu();
}

function block(title: string, message: string, logTail = ''): void {
  updater?.reportStartFailed();
  mode = 'blocked';
  setServerReady(false);
  showError(title, message, logTail);
  rebuildTrayMenu();
}

// ---------- 啟動流程 ----------

async function ensureWebBuilt(npmBinary: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (webDistExists(paths)) return true;
  let output = '';
  showStatus({
    kind: 'progress',
    title: '第一次開啟：正在建置網頁',
    message: '大約需要一到兩分鐘，只有第一次需要。',
    log: '',
  });
  webBuild = startWebBuild(paths, npmBinary, env, (text) => {
    output = appendProgressLog(output, text);
    updateProgressLog(output);
  });
  const { code } = await webBuild.exited;
  webBuild = null;
  if (quitting) return false;
  if (code === 0 && webDistExists(paths)) return true;
  block('網頁建置失敗', `npm run build 失敗（結束碼 ${code ?? '未知'}）。`, readLastLogLines(path.join(paths.logsDir, 'build.log'), 50));
  return false;
}

async function boot(): Promise<void> {
  if (packaged) return bootPackaged();
  mode = 'checking';
  const loaded = loadPaths();
  paths = loaded.paths;
  currentPort = loaded.port;
  rebuildTrayMenu();
  showStatus({ kind: 'progress', title: '正在檢查伺服器', message: `檢查埠 ${currentPort}…` });

  const nodeBinary = findNodeBinary(process.env, isExecutableFile);
  const childEnv: NodeJS.ProcessEnv = { ...process.env, PATH: buildChildPath(process.env.PATH, nodeBinary) };

  // BRouter 不論哪種模式都需要；已經有人在跑就不動它
  await startDevBrouter();

  const existing = await detectExistingServer(currentPort);
  log(`埠 ${currentPort}：${existing}`);
  if (existing === 'healthy-server') {
    mode = 'attached';
    setServerReady(true);
    loadDashboard();
    return;
  }
  if (existing === 'occupied') return showServerConflict(currentPort);
  if (!nodeBinary) {
    block('找不到 Node.js', '伺服器需要 Node.js 24 以上。請先執行安裝精靈，或用 Homebrew 安裝：brew install node');
    return;
  }
  const npmCandidate = path.join(path.dirname(nodeBinary), 'npm');
  const npmBinary = isExecutableFile(npmCandidate) ? npmCandidate : 'npm';
  if (!(await ensureWebBuilt(npmBinary, childEnv))) return;
  if (quitting) return;

  mode = 'managed';
  if (!supervisor) {
    supervisor = new ServerSupervisor({
      logFile: paths.serverLogFile,
      onState: onSupervisorState,
      onMessage: onServerMessage,
      resolveLaunch: () => {
        const fresh = loadPaths();
        paths = fresh.paths;
        currentPort = fresh.port;
        const enginePort = resolveBrouterPort(process.env, fresh.dotEnv);
        const url = serverBrouterUrl({ ...fresh.dotEnv, ...process.env }, enginePort);
        return buildServerLaunch(paths, nodeBinary, { ...childEnv, BROUTER_URL: url }, fresh.port);
      },
    });
  }
  await supervisor.start();
}

/** 安裝包模式的啟動：不需要 node／npm／網頁建置；BRouter 在背景準備（必要時先下載路網） */
async function bootPackaged(): Promise<void> {
  mode = 'checking';
  const loaded = loadPaths();
  paths = loaded.paths;
  currentPort = loaded.port;
  rebuildTrayMenu();
  showStatus({ kind: 'progress', title: '正在檢查伺服器', message: `檢查埠 ${currentPort}…` });
  const pkgPaths = resolvePackagedPaths(process.resourcesPath, app.getPath('userData'), process.env, loaded.dotEnv);
  fs.mkdirSync(pkgPaths.logsDir, { recursive: true });

  if (!packagedBrouter) {
    packagedBrouter = new PackagedBrouter({
      paths: pkgPaths,
      port: resolveBrouterPort(process.env, loaded.dotEnv),
      onState: onBrouterState,
      log,
    });
    void packagedBrouter.start().catch((err: unknown) => log(`路線引擎啟動失敗：${String(err)}`));
  }

  const existing = await detectExistingServer(currentPort);
  log(`埠 ${currentPort}：${existing}`);
  if (existing === 'healthy-server') {
    mode = 'attached';
    setServerReady(true);
    loadDashboard();
    return;
  }
  if (existing === 'occupied') return showServerConflict(currentPort);
  if (quitting) return;

  mode = 'managed';
  if (!supervisor) {
    supervisor = new ServerSupervisor({
      logFile: paths.serverLogFile,
      onState: onSupervisorState,
      onMessage: onServerMessage,
      resolveLaunch: () => {
        const fresh = loadPaths();
        paths = fresh.paths;
        currentPort = fresh.port;
        const freshPkg = resolvePackagedPaths(process.resourcesPath, app.getPath('userData'), process.env, fresh.dotEnv);
        return buildPackagedServerLaunch(
          freshPkg,
          process.execPath,
          process.env,
          fresh.dotEnv,
          fresh.port,
          resolveBrouterPort(process.env, fresh.dotEnv),
          { onBundledVideoPackWarning: (msg) => log(msg) },
        );
      },
    });
  }
  await supervisor.start();
}

async function shutdownAll(): Promise<void> {
  if (statusTimer) clearInterval(statusTimer);
  updater?.dispose();
  if (stravaOAuthWindow && !stravaOAuthWindow.isDestroyed()) {
    stravaOAuthWindow.destroy();
    stravaOAuthWindow = null;
  }
  if (resetDialogWindow && !resetDialogWindow.isDestroyed()) {
    resetDialogWindow.destroy();
    resetDialogWindow = null;
    activeResetDialogUrl = null;
  }
  saveBounds();
  setServerReady(false);
  const tasks: Promise<unknown>[] = [];
  if (supervisor) tasks.push(supervisor.stop());
  if (brouter) tasks.push(stopChild(brouter, 5000));
  if (packagedBrouter) tasks.push(packagedBrouter.stop());
  if (webBuild) tasks.push(stopChild(webBuild, 5000));
  await Promise.allSettled(tasks);
  tray?.destroy();
  tray = null;
}

// ---------- 程式生命週期 ----------

if (!app.requestSingleInstanceLock()) {
  // 已經開著一個：把那個的視窗叫出來（second-instance），這個直接結束
  app.exit(0);
} else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  // 視窗全部關掉也不結束（關閉＝隱藏到選單列）
  app.on('window-all-closed', () => {});

  app.on('before-quit', (event) => {
    if (cleanedUp) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    log('結束中：關閉自己啟動的伺服器與 BRouter…');
    void shutdownAll().finally(() => {
      cleanedUp = true;
      log('已結束');
      // 不再呼叫 app.quit()：沒有子行程要停時 shutdownAll 會在同一輪就完成，
      // 這時 Electron 還在處理剛被 preventDefault 的那次結束，第二次 quit 會被吞掉，程式留在背景。
      app.exit(0);
    });
  });

  // 從終端機 Ctrl+C 或系統登出時也走同一個結束流程
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => app.quit());
  }

  void app.whenReady().then(() => {
    const dockIcon = loadAppIcon();
    if (dockIcon) app.dock?.setIcon(dockIcon);

    // 權限只給本機 server 的頁面
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback, details) => {
      callback(isAllowedLocalOrigin(details.requestingUrl, currentPort));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, _permission, requestingOrigin) =>
      isAllowedLocalOrigin(requestingOrigin, currentPort),
    );

    if (packaged) {
      updater = createUpdater();
      updater.resume();
      updater.schedule();
    }
    setupDesktopIpc();
    setupApplicationMenu();
    mainWindow = createMainWindow();
    tray = createTray();
    rebuildTrayMenu();
    statusTimer = setInterval(() => void refreshPublicUrl(), STATUS_POLL_MS);
    void boot().catch((err: unknown) => block('啟動失敗', err instanceof Error ? err.message : String(err)));
  });
}

function desktopPreloadPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'preload.cjs');
}

function setupDesktopIpc(): void {
  registerDesktopIpc(ipcMain, {
    getPort: () => currentPort,
    getPortConflict: () => quitting ? null : portConflict,
    showOpenDialog: (win, options) => (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)),
    openPath: (targetPath) => shell.openPath(targetPath),
    retryBrouterDownload: async () => {
      // 編輯器也沿用此 IPC 重啟引擎。開發版路網仍由 brouter:setup 準備。
      if (!packaged && mode === 'managed') {
        await startDevBrouter();
        if (brouterState.kind === 'conflict') return { ok: false, message: bannerText(brouterState)! };
        return { ok: true };
      }
      if (!packagedBrouter) {
        return { ok: false, message: '開發模式請在終端機執行 npm run brouter:setup。' };
      }
      return packagedBrouter.requestRetry();
    },
    resetPasscode: {
      getMode: () => mode,
      getAllowedInternalUrls: () => (activeResetDialogUrl ? [activeResetDialogUrl] : []),
      isAllowedInternalSenderId: (senderId) =>
        resetDialogWindow !== null && !resetDialogWindow.isDestroyed() && resetDialogWindow.webContents.id === senderId,
      getEnvPaths: () => {
        const loaded = loadPaths();
        const exampleFile = packaged
          ? resolvePackagedPaths(process.resourcesPath, app.getPath('userData'), process.env, loaded.dotEnv)
              .envExampleFile
          : path.join(loaded.paths.repoRoot, '.env.example');
        return { envFile: loaded.paths.envFile, exampleFile };
      },
      restartServer: async () => {
        if (mode === 'attached') {
          return { ok: false, message: ATTACHED_RESET_MESSAGE };
        }
        if (supervisor) {
          mode = 'managed';
          await supervisor.restart();
          if (supervisor.state.kind === 'running') return { ok: true };
          return { ok: false, message: '密碼已寫入 .env，但伺服器重新啟動失敗，請查看主視窗錯誤說明' };
        }
        await boot();
        const bootedSupervisor = supervisor as ServerSupervisor | null;
        if (mode === 'managed' && bootedSupervisor?.state.kind === 'running') return { ok: true };
        return { ok: false, message: '密碼已寫入 .env，但伺服器目前無法啟動，請查看主視窗錯誤說明' };
      },
      closeDialog: () => {
        if (stravaOAuthWindow && !stravaOAuthWindow.isDestroyed()) {
    stravaOAuthWindow.destroy();
    stravaOAuthWindow = null;
  }
  if (resetDialogWindow && !resetDialogWindow.isDestroyed()) {
          resetDialogWindow.close();
        }
      },
      log,
    },
  });
}
