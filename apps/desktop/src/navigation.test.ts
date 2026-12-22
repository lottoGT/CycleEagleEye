import { describe, expect, it, vi } from 'vitest';
import {
  applyMainNavigationDecision,
  applyStravaOAuthNavigationDecision,
  classifyNavigationUrl,
  classifyStravaOAuthUrl,
  classifyWindowOpenUrl,
  isAllowedLocalOrigin,
  isShareLinkPath,
  isStravaAuthorizeUrl,
  isStravaOAuthAllowedPath,
  isThirdPartyLoginUrl,
} from './navigation.js';

describe('isAllowedLocalOrigin', () => {
  it('允許 127.0.0.1:<port> 與 localhost:<port>', () => {
    expect(isAllowedLocalOrigin('http://127.0.0.1:3650/host', 3650)).toBe(true);
    expect(isAllowedLocalOrigin('http://localhost:3650/host/setup?step=1', 3650)).toBe(true);
  });

  it('拒絕不同埠、不同主機、含帳號資訊或非 http 協議', () => {
    expect(isAllowedLocalOrigin('http://127.0.0.1:3300/host', 3650)).toBe(false);
    expect(isAllowedLocalOrigin('http://192.168.1.10:3650/host', 3650)).toBe(false);
    expect(isAllowedLocalOrigin('https://127.0.0.1:3650/host', 3650)).toBe(false);
    expect(isAllowedLocalOrigin('http://localhost.evil.com:3650/', 3650)).toBe(false);
    expect(isAllowedLocalOrigin('http://user:pass@127.0.0.1:3650/host', 3650)).toBe(false);
  });
});

describe('isStravaAuthorizeUrl', () => {
  it('只匹配 https://www.strava.com 的 OAuth 授權入口', () => {
    expect(
      isStravaAuthorizeUrl(
        'https://www.strava.com/oauth/authorize?client_id=123&redirect_uri=http%3A%2F%2F127.0.0.1%3A3650%2Fapi%2Fstrava%2Fcallback&response_type=code&scope=read_all&state=abc',
      ),
    ).toBe(true);
    expect(isStravaAuthorizeUrl('https://www.strava.com/oauth/mobile/authorize?client_id=123')).toBe(true);
  });

  it('不匹配其他 Strava 頁面、非 https、非標準埠、假網域或含帳號資訊', () => {
    expect(isStravaAuthorizeUrl('https://www.strava.com/settings/api')).toBe(false);
    expect(isStravaAuthorizeUrl('https://www.strava.com/login')).toBe(false);
    expect(isStravaAuthorizeUrl('http://www.strava.com/oauth/authorize?client_id=123')).toBe(false);
    expect(isStravaAuthorizeUrl('https://www.strava.com:8443/oauth/authorize')).toBe(false);
    expect(isStravaAuthorizeUrl('https://www.strava.com.evil.com/oauth/authorize')).toBe(false);
    expect(isStravaAuthorizeUrl('https://evil@www.strava.com/oauth/authorize')).toBe(false);
  });
});

describe('classifyNavigationUrl', () => {
  const statusUrl = 'file:///app/apps/desktop/src/status.html';

  it('允許本機伺服器（含 Strava connect 與 callback）與內建狀態頁在視窗內導航', () => {
    expect(classifyNavigationUrl('http://127.0.0.1:3650/host', 3650, [statusUrl])).toBe('allow-internal');
    expect(classifyNavigationUrl('http://localhost:3650/routes', 3650, [statusUrl])).toBe('allow-internal');
    expect(classifyNavigationUrl('http://127.0.0.1:3650/api/strava/connect', 3650, [statusUrl])).toBe('allow-internal');
    expect(classifyNavigationUrl('http://127.0.0.1:3650/api/strava/callback?code=1&state=2', 3650, [statusUrl])).toBe(
      'allow-internal',
    );
    expect(classifyNavigationUrl(statusUrl, 3650, [statusUrl])).toBe('allow-internal');
  });

  it('Strava OAuth 授權網址改開專用授權視窗', () => {
    expect(
      classifyNavigationUrl(
        'https://www.strava.com/oauth/authorize?client_id=99&redirect_uri=http%3A%2F%2F127.0.0.1%3A3650%2Fapi%2Fstrava%2Fcallback',
        3650,
        [statusUrl],
      ),
    ).toBe('open-strava-oauth');
  });

  it('其他 https 外部網址（含 Strava API 設定頁）用系統瀏覽器開啟', () => {
    expect(classifyNavigationUrl('https://www.google.com/maps/search/?api=1&query=24.12345%2C120.67', 3950)).toBe(
      'open-external',
    );
    expect(classifyNavigationUrl('https://www.strava.com/settings/api', 3650, [statusUrl])).toBe('open-external');
    expect(classifyNavigationUrl('https://ion.cesium.com/signup/', 3650, [statusUrl])).toBe('open-external');
    expect(classifyNavigationUrl('https://console.cloud.google.com/google/maps-apis/', 3650, [statusUrl])).toBe(
      'open-external',
    );
  });

  it('封鎖非本機 http、任意 file://、javascript:、data:、無效網址', () => {
    expect(classifyNavigationUrl('http://example.com/', 3650, [statusUrl])).toBe('block');
    expect(classifyNavigationUrl('http://www.strava.com/oauth/authorize', 3650, [statusUrl])).toBe('block');
    expect(classifyNavigationUrl('http://127.0.0.1:3300/host', 3650, [statusUrl])).toBe('block');
    expect(classifyNavigationUrl('file:///etc/passwd', 3650, [statusUrl])).toBe('block');
    expect(classifyNavigationUrl('javascript:alert(1)', 3650, [statusUrl])).toBe('block');
    expect(classifyNavigationUrl('data:text/html,<h1>hi</h1>', 3650, [statusUrl])).toBe('block');
    expect(classifyNavigationUrl('not-a-url', 3650, [statusUrl])).toBe('block');
  });
});

describe('isShareLinkPath 與 classifyWindowOpenUrl（_blank 另開決策）', () => {
  it('只將 /join、/watch、/support 路徑（含子路徑）視為對外分享連結', () => {
    expect(isShareLinkPath('/join')).toBe(true);
    expect(isShareLinkPath('/join/rider-token-1')).toBe(true);
    expect(isShareLinkPath('/watch')).toBe(true);
    expect(isShareLinkPath('/watch/spec-token-2')).toBe(true);
    expect(isShareLinkPath('/watch/spec-token-2/preview')).toBe(true);
    expect(isShareLinkPath('/support')).toBe(true);
    expect(isShareLinkPath('/support/extra')).toBe(true);

    expect(isShareLinkPath('/host')).toBe(false);
    expect(isShareLinkPath('/host/events/evt-1/replay')).toBe(false);
    expect(isShareLinkPath('/host/events/evt-1/recap')).toBe(false);
    expect(isShareLinkPath('/routes/new')).toBe(false);
    expect(isShareLinkPath('/routes/r1/preview')).toBe(false);
    expect(isShareLinkPath('/join-us')).toBe(false);
    expect(isShareLinkPath('/watcher')).toBe(false);
    expect(isShareLinkPath('/supports')).toBe(false);
  });

  it('本機 127.0.0.1 與 localhost 的分享連結一律交由系統瀏覽器開啟', () => {
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/join/invite-123', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/watch/watch-456', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/support#sup-789', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('http://localhost:3650/join/invite-123', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('http://localhost:3650/watch/watch-456', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('http://localhost:3650/support#sup-789', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/host/../join/invite-123', 3650)).toBe('open-external');
  });

  it('Funnel 公開 https 分享連結同樣交由系統瀏覽器開啟', () => {
    expect(classifyWindowOpenUrl('https://your-mac.example.ts.net/join/invite-123', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('https://your-mac.example.ts.net/watch/watch-456', 3650)).toBe('open-external');
    expect(classifyWindowOpenUrl('https://your-mac.example.ts.net/support#sup-789', 3650)).toBe('open-external');
  });

  it('主辦後台與路線頁的本機 _blank 連結維持 App 內開窗', () => {
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/host/events/evt-1/replay', 3650)).toBe('allow-internal');
    expect(classifyWindowOpenUrl('http://localhost:3650/host/events/evt-1/replay', 3650)).toBe('allow-internal');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/host/events/evt-1/recap', 3650)).toBe('allow-internal');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/routes/new', 3650)).toBe('allow-internal');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/routes/r1/preview', 3650)).toBe('allow-internal');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/host?next=/join/abc', 3650)).toBe('allow-internal');
    expect(classifyWindowOpenUrl('http://127.0.0.1:3650/join/../host/events/evt-1/replay', 3650)).toBe(
      'allow-internal',
    );
  });

  it('不同埠、非本機 http 與危險協議仍一律封鎖，Strava OAuth 維持專用授權視窗', () => {
    expect(classifyWindowOpenUrl('http://127.0.0.1:3300/join/invite-123', 3650)).toBe('block');
    expect(classifyWindowOpenUrl('http://192.168.1.10:3650/watch/watch-456', 3650)).toBe('block');
    expect(classifyWindowOpenUrl('http://example.com/support#sup-789', 3650)).toBe('block');
    expect(classifyWindowOpenUrl('javascript:alert(1)', 3650)).toBe('block');
    expect(classifyWindowOpenUrl('file:///etc/passwd', 3650)).toBe('block');
    expect(classifyWindowOpenUrl('https://www.strava.com/oauth/authorize?client_id=1', 3650)).toBe(
      'open-strava-oauth',
    );
  });
});

describe('applyMainNavigationDecision（主視窗 will-navigate 與 will-redirect）', () => {
  it('本機網址直接放行，不外開也不開授權視窗', () => {
    const actions = { openExternal: vi.fn(), openStravaOAuth: vi.fn() };
    expect(applyMainNavigationDecision('http://127.0.0.1:3650/api/strava/connect', 3650, actions)).toBe(true);
    expect(actions.openExternal).not.toHaveBeenCalled();
    expect(actions.openStravaOAuth).not.toHaveBeenCalled();
  });

  it('302 轉址到 Strava OAuth 時阻擋主視窗跳頁並開啟授權視窗', () => {
    const actions = { openExternal: vi.fn(), openStravaOAuth: vi.fn() };
    const authUrl = 'https://www.strava.com/oauth/authorize?client_id=1&state=xyz';
    expect(applyMainNavigationDecision(authUrl, 3650, actions)).toBe(false);
    expect(actions.openStravaOAuth).toHaveBeenCalledWith(authUrl);
    expect(actions.openExternal).not.toHaveBeenCalled();
  });

  it('302 轉址到一般外部 https 網址時交給 openExternal，不再默默擋掉', () => {
    const actions = { openExternal: vi.fn(), openStravaOAuth: vi.fn() };
    const extUrl = 'https://www.strava.com/settings/api';
    expect(applyMainNavigationDecision(extUrl, 3650, actions)).toBe(false);
    expect(actions.openExternal).toHaveBeenCalledWith(extUrl);
    expect(actions.openStravaOAuth).not.toHaveBeenCalled();
  });

  it('非本機 http、file:// 等危險網址擋下且不外開', () => {
    const actions = { openExternal: vi.fn(), openStravaOAuth: vi.fn() };
    expect(applyMainNavigationDecision('http://example.com/phish', 3650, actions)).toBe(false);
    expect(applyMainNavigationDecision('file:///etc/passwd', 3650, actions)).toBe(false);
    expect(actions.openExternal).not.toHaveBeenCalled();
    expect(actions.openStravaOAuth).not.toHaveBeenCalled();
  });

  it('非 main frame 的外部轉址只擋下，不觸發外開或授權視窗', () => {
    const actions = { openExternal: vi.fn(), openStravaOAuth: vi.fn() };
    expect(
      applyMainNavigationDecision('https://www.strava.com/oauth/authorize?client_id=1', 3650, actions, {
        isMainFrame: false,
      }),
    ).toBe(false);
    expect(
      applyMainNavigationDecision('https://example.com/', 3650, actions, {
        isMainFrame: false,
      }),
    ).toBe(false);
    expect(actions.openExternal).not.toHaveBeenCalled();
    expect(actions.openStravaOAuth).not.toHaveBeenCalled();
  });
});

describe('classifyStravaOAuthUrl（授權視窗白名單）', () => {
  it('允許 Strava 登入與授權相關路徑', () => {
    expect(isStravaOAuthAllowedPath('/oauth/authorize')).toBe(true);
    expect(isStravaOAuthAllowedPath('/oauth/accept_application')).toBe(true);
    expect(isStravaOAuthAllowedPath('/login')).toBe(true);
    expect(isStravaOAuthAllowedPath('/login/request_otp')).toBe(true);
    expect(isStravaOAuthAllowedPath('/session')).toBe(true);

    expect(classifyStravaOAuthUrl('https://www.strava.com/oauth/authorize?client_id=1&state=s', 3650)).toBe('allow');
    expect(classifyStravaOAuthUrl('https://www.strava.com/oauth/accept_application', 3650)).toBe('allow');
    expect(classifyStravaOAuthUrl('https://www.strava.com/oauth/decline_application', 3650)).toBe('allow');
    expect(classifyStravaOAuthUrl('https://www.strava.com/login?hl=zh-TW', 3650)).toBe('allow');
    expect(classifyStravaOAuthUrl('https://www.strava.com/login/request_otp', 3650)).toBe('allow');
    expect(classifyStravaOAuthUrl('https://www.strava.com/login/otp_opt_in', 3650)).toBe('allow');
    expect(classifyStravaOAuthUrl('https://www.strava.com/session', 3650)).toBe('allow');
  });

  it('允許本機 /api/strava/callback，不允許其他本機路徑或其他埠', () => {
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3650/api/strava/callback?code=abc&state=xyz', 3650)).toBe(
      'allow',
    );
    expect(classifyStravaOAuthUrl('http://localhost:3650/api/strava/callback?error=access_denied&state=xyz', 3650)).toBe(
      'allow',
    );
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3300/api/strava/callback?code=abc', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3650/host', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3650/api/setup/fields', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3650/api/strava/callback/../../setup/fields', 3650)).toBe('block');
  });

  it('callback 完成後導向本機 /routes/strava 時回傳 finish-callback', () => {
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3650/routes/strava?connected=1', 3650)).toBe('finish-callback');
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3650/routes/strava?strava_error=denied', 3650)).toBe(
      'finish-callback',
    );
    expect(classifyStravaOAuthUrl('http://localhost:3650/routes/strava?connected=1', 3650)).toBe('finish-callback');
    // 錯誤埠或子路徑不可當作完成
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3300/routes/strava?connected=1', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('http://127.0.0.1:3650/routes/strava/extra', 3650)).toBe('block');
  });

  it('Google／Apple 第三方登入標記為 external-third-party-login', () => {
    expect(isThirdPartyLoginUrl('https://accounts.google.com/o/oauth2/auth?client_id=1')).toBe(true);
    expect(isThirdPartyLoginUrl('https://appleid.apple.com/auth/authorize?client_id=com.strava')).toBe(true);
    expect(isThirdPartyLoginUrl('https://www.strava.com/o_auth/google')).toBe(true);
    expect(isThirdPartyLoginUrl('https://www.strava.com/o_auth/apple')).toBe(true);

    expect(classifyStravaOAuthUrl('https://accounts.google.com/o/oauth2/v2/auth?scope=email', 3650)).toBe(
      'external-third-party-login',
    );
    expect(classifyStravaOAuthUrl('https://appleid.apple.com/auth/authorize?client_id=x', 3650)).toBe(
      'external-third-party-login',
    );
    expect(classifyStravaOAuthUrl('https://www.strava.com/o_auth/google', 3650)).toBe('external-third-party-login');
  });

  it('封鎖其他 Strava 頁面、路徑穿越、前綴偽造、外部網站與危險協議', () => {
    expect(classifyStravaOAuthUrl('https://www.strava.com/dashboard', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://www.strava.com/settings/api', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://www.strava.com/register/free', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://www.strava.com/oauth/../dashboard', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://www.strava.com/login-evil', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://www.strava.com/sessions', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://www.strava.com/oauth', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://evil.strava.com/login', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('http://www.strava.com/login', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://www.strava.com:8443/login', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('https://example.com/', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('http://example.com/', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('file:///etc/passwd', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('javascript:alert(1)', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('data:text/html,hi', 3650)).toBe('block');
    expect(classifyStravaOAuthUrl('not-a-url', 3650)).toBe('block');
  });
});

describe('applyStravaOAuthNavigationDecision', () => {
  it('白名單網址在導航與轉址放行，但不允許 window.open 開新視窗', () => {
    const actions = { finishCallback: vi.fn(), openExternalThirdPartyLogin: vi.fn() };
    expect(applyStravaOAuthNavigationDecision('https://www.strava.com/login', 3650, actions)).toBe(true);
    expect(
      applyStravaOAuthNavigationDecision('https://www.strava.com/login', 3650, actions, { isWindowOpen: true }),
    ).toBe(false);
    expect(actions.finishCallback).not.toHaveBeenCalled();
    expect(actions.openExternalThirdPartyLogin).not.toHaveBeenCalled();
  });

  it('收到 /routes/strava 時觸發 finishCallback 並阻止授權視窗繼續載入', () => {
    const actions = { finishCallback: vi.fn(), openExternalThirdPartyLogin: vi.fn() };
    const returnUrl = 'http://127.0.0.1:3650/routes/strava?connected=1';
    expect(applyStravaOAuthNavigationDecision(returnUrl, 3650, actions)).toBe(false);
    expect(actions.finishCallback).toHaveBeenCalledWith(returnUrl);
    expect(actions.openExternalThirdPartyLogin).not.toHaveBeenCalled();
  });

  it('點到 Google／Apple 第三方登入（含 popup）時交給系統瀏覽器並通知', () => {
    const actions = { finishCallback: vi.fn(), openExternalThirdPartyLogin: vi.fn() };
    const appleUrl = 'https://appleid.apple.com/auth/authorize?client_id=com.strava';
    expect(applyStravaOAuthNavigationDecision(appleUrl, 3650, actions, { isWindowOpen: true })).toBe(false);
    expect(actions.openExternalThirdPartyLogin).toHaveBeenCalledWith(appleUrl);
    expect(actions.finishCallback).not.toHaveBeenCalled();
  });

  it('子框架允許外部 https（如 reCAPTCHA）與 about:blank，但封鎖本機來源與非 https', () => {
    const actions = { finishCallback: vi.fn(), openExternalThirdPartyLogin: vi.fn() };
    expect(
      applyStravaOAuthNavigationDecision('https://www.google.com/recaptcha/api2/anchor', 3650, actions, {
        isMainFrame: false,
      }),
    ).toBe(true);
    expect(
      applyStravaOAuthNavigationDecision('about:blank', 3650, actions, {
        isMainFrame: false,
      }),
    ).toBe(true);
    expect(
      applyStravaOAuthNavigationDecision('http://127.0.0.1:3650/routes/strava?connected=1', 3650, actions, {
        isMainFrame: false,
      }),
    ).toBe(false);
    expect(
      applyStravaOAuthNavigationDecision('http://example.com/frame', 3650, actions, {
        isMainFrame: false,
      }),
    ).toBe(false);
    expect(actions.finishCallback).not.toHaveBeenCalled();
    expect(actions.openExternalThirdPartyLogin).not.toHaveBeenCalled();
  });
});
