import { API } from '@cgel/shared';

export type NavigationDecision = 'allow-internal' | 'open-strava-oauth' | 'open-external' | 'block';

export type StravaOAuthNavigationDecision =
  | 'allow'
  | 'finish-callback'
  | 'external-third-party-login'
  | 'block';

/** Strava callback 完成後伺服器 302 導回的前端頁面路徑 */
export const STRAVA_RETURN_PATH = '/routes/strava';

const STRAVA_HOST = 'www.strava.com';

const THIRD_PARTY_LOGIN_HOSTS = new Set([
  'accounts.google.com',
  'appleid.apple.com',
]);

/** 對外分享連結的路徑前綴（車手邀請、觀戰、補給車） */
const SHARE_LINK_PATH_PREFIXES = ['/join', '/watch', '/support'] as const;

function isDefaultHttpsPort(parsed: URL): boolean {
  return parsed.protocol === 'https:' && (parsed.port === '' || parsed.port === '443');
}

function hasNoUserInfo(parsed: URL): boolean {
  return parsed.username === '' && parsed.password === '';
}

function isStravaOrigin(parsed: URL): boolean {
  return isDefaultHttpsPort(parsed) && hasNoUserInfo(parsed) && parsed.hostname === STRAVA_HOST;
}

function isPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * 判斷路徑是否為對外分享連結頁（車手 /join/*、觀戰 /watch/*、補給車 /support）。
 * 主辦後台（如 /host/events/:id/replay）與路線頁不在其中。
 */
export function isShareLinkPath(pathname: string): boolean {
  return SHARE_LINK_PATH_PREFIXES.some((prefix) => isPathPrefix(pathname, prefix));
}

/**
 * 判斷某個 URL 是否為允許的本機伺服器來源：
 * 只允許 http://127.0.0.1:<port> 與 http://localhost:<port>。
 */
export function isAllowedLocalOrigin(rawUrl: string, port: number): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  if (!hasNoUserInfo(parsed)) return false;
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false;
  const effectivePort = parsed.port ? Number(parsed.port) : 80;
  return effectivePort === port;
}

/**
 * 判斷是否為 Strava OAuth 授權入口網址（由本機 /api/strava/connect 302 導向）：
 * 只限 https://www.strava.com/oauth/authorize（含 /oauth/mobile/authorize），
 * 其他 Strava 頁面（如 /settings/api）維持由系統瀏覽器開啟。
 */
export function isStravaAuthorizeUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!isStravaOrigin(parsed)) return false;
  return parsed.pathname === '/oauth/authorize' || parsed.pathname === '/oauth/mobile/authorize';
}

/**
 * 判斷是否為 Strava 授權視窗內允許載入的 Strava 路徑：
 * - /oauth/*（授權頁、接受／拒絕表單送出）
 * - /login 與 /login/*（未登入時導向的登入頁與一次性驗證碼步驟）
 * - /session 與 /session/*（登入表單送出與驗證）
 */
export function isStravaOAuthAllowedPath(pathname: string): boolean {
  return (
    pathname.startsWith('/oauth/') ||
    isPathPrefix(pathname, '/login') ||
    isPathPrefix(pathname, '/session')
  );
}

/**
 * 判斷是否為 Strava 登入頁上的第三方登入（Google / Apple）網址。
 * 這類登入不允許在內嵌授權視窗執行（Google 會擋 Electron WebView，Apple 需要額外 popup 與多網域），
 * 交由系統瀏覽器開啟並提示使用者改用 email 登入。
 */
export function isThirdPartyLoginUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!isDefaultHttpsPort(parsed) || !hasNoUserInfo(parsed)) return false;
  if (THIRD_PARTY_LOGIN_HOSTS.has(parsed.hostname)) return true;
  if (parsed.hostname === STRAVA_HOST && parsed.pathname.startsWith('/o_auth/')) return true;
  return false;
}

/**
 * 決定主視窗的導航／轉址行為：
 * - 允許本機伺服器（127.0.0.1:<port> 或 localhost:<port>）與內建狀態頁 file:// URL 在視窗內開啟
 * - Strava OAuth 授權入口改開 App 內專用授權視窗（共用 session 帶主辦人 cookie）
 * - 其他 https:// 網址交由系統瀏覽器開啟（shell.openExternal）
 * - 其餘協議（非本機 http://、其他 file://、javascript:、data: 等）一律擋下
 */
export function classifyNavigationUrl(
  rawUrl: string,
  port: number,
  allowedInternalFileUrls: readonly string[] = [],
): NavigationDecision {
  if (allowedInternalFileUrls.includes(rawUrl)) {
    return 'allow-internal';
  }
  if (isAllowedLocalOrigin(rawUrl, port)) {
    return 'allow-internal';
  }
  if (isStravaAuthorizeUrl(rawUrl)) {
    return 'open-strava-oauth';
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'block';
  }
  if (parsed.protocol === 'https:') {
    return 'open-external';
  }
  return 'block';
}

/**
 * 決定主視窗 setWindowOpenHandler（target="_blank"／window.open）的開窗行為：
 * - 本機伺服器的對外分享連結（/join/*、/watch/*、/support）交由系統預設瀏覽器開啟，不在 App 內開新視窗
 * - 其餘本機頁面（例如 /host/events/:id/replay、/routes/*）維持在 App 內開新視窗
 * - 外部 https://（含 Tailscale Funnel 對外分享連結）交由系統預設瀏覽器開啟
 * - Strava OAuth 授權入口改開專用授權視窗；其餘協議與非本機 http:// 一律封鎖
 */
export function classifyWindowOpenUrl(
  rawUrl: string,
  port: number,
  allowedInternalFileUrls: readonly string[] = [],
): NavigationDecision {
  if (isAllowedLocalOrigin(rawUrl, port)) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return 'block';
    }
    if (isShareLinkPath(parsed.pathname)) {
      return 'open-external';
    }
    return 'allow-internal';
  }
  return classifyNavigationUrl(rawUrl, port, allowedInternalFileUrls);
}

/**
 * 決定 Strava 專用授權視窗的導航／轉址行為：
 * - 允許本機 /api/strava/callback 與 Strava 登入／授權白名單路徑
 * - 收到本機 /routes/strava（callback 完成後的 302）→ 結束授權並導回主視窗
 * - Google／Apple 第三方登入 → 交給系統瀏覽器並提示改用 email 登入
 * - 其餘網址一律擋下
 */
export function classifyStravaOAuthUrl(rawUrl: string, port: number): StravaOAuthNavigationDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'block';
  }
  if (isAllowedLocalOrigin(rawUrl, port)) {
    if (parsed.pathname === API.stravaCallback) return 'allow';
    if (parsed.pathname === STRAVA_RETURN_PATH) return 'finish-callback';
    return 'block';
  }
  if (isStravaOrigin(parsed) && isStravaOAuthAllowedPath(parsed.pathname)) {
    return 'allow';
  }
  if (isThirdPartyLoginUrl(rawUrl)) {
    return 'external-third-party-login';
  }
  return 'block';
}

export interface MainNavigationActions {
  openExternal: (url: string) => void;
  openStravaOAuth: (url: string) => void;
}

/**
 * 套用主視窗的 will-navigate／will-redirect 決策（已排除 cgel-desktop:// 動作後）。
 * 回傳 true 代表允許視窗內導航；false 代表應呼叫 event.preventDefault()。
 * 非 main frame（子框架）遇到非內部網址時直接擋下，不觸發外開瀏覽器或授權視窗。
 */
export function applyMainNavigationDecision(
  url: string,
  port: number,
  actions: MainNavigationActions,
  options: { isMainFrame?: boolean; allowedInternalFileUrls?: readonly string[] } = {},
): boolean {
  const isMainFrame = options.isMainFrame ?? true;
  const decision = classifyNavigationUrl(url, port, options.allowedInternalFileUrls);
  if (decision === 'allow-internal') return true;
  if (!isMainFrame) return false;
  if (decision === 'open-strava-oauth') {
    actions.openStravaOAuth(url);
  } else if (decision === 'open-external') {
    actions.openExternal(url);
  }
  return false;
}

export interface StravaOAuthNavigationActions {
  finishCallback: (returnUrl: string) => void;
  openExternalThirdPartyLogin: (url: string) => void;
}

/**
 * 套用 Strava 專用授權視窗的 will-navigate／will-redirect／setWindowOpenHandler 決策。
 * 回傳 true 代表允許載入；false 代表應呼叫 event.preventDefault() 或 deny。
 *
 * 子框架（例如 Strava 登入頁內嵌的 reCAPTCHA iframe）：
 * 只允許非本機的 https://，絕不允許本機來源、http、file 等，也不觸發 finishCallback 或外開瀏覽器。
 */
export function applyStravaOAuthNavigationDecision(
  url: string,
  port: number,
  actions: StravaOAuthNavigationActions,
  options: { isMainFrame?: boolean; isWindowOpen?: boolean } = {},
): boolean {
  const isMainFrame = options.isMainFrame ?? true;
  if (!isMainFrame) {
    if (url === 'about:blank') return true;
    if (isAllowedLocalOrigin(url, port)) return false;
    try {
      return new URL(url).protocol === 'https:';
    } catch {
      return false;
    }
  }
  const decision = classifyStravaOAuthUrl(url, port);
  if (decision === 'allow') {
    return !options.isWindowOpen;
  }
  if (decision === 'finish-callback') {
    actions.finishCallback(url);
    return false;
  }
  if (decision === 'external-third-party-login') {
    actions.openExternalThirdPartyLogin(url);
    return false;
  }
  return false;
}
