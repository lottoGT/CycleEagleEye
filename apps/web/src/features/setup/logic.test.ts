import { describe, expect, it } from 'vitest';
import { SETUP_FIELDS, type SetupFieldState, type TdxQuotaStatus } from '@cgel/shared';
import {
  brouterStatusText,
  brouterText,
  buildCardUpdateValues,
  buildSetupCards,
  buildUpdateValues,
  cardStatus,
  fieldChange,
  formatUptime,
  FRIENDS_NO_TAILSCALE_NOTE,
  funnelFailureView,
  funnelGuide,
  groupCards,
  initialDrafts,
  isCardDirty,
  isDesktopApp,
  localSetupUrlHint,
  loginHelp,
  mergeSavedDrafts,
  observeRestart,
  osmText,
  resetCardDrafts,
  serverErrorField,
  shouldRetryAfterApproval,
  tailscaleText,
  tdxQuotaText,
  type TailscaleStatus,
  validateFieldValue,
  validateUpdate,
} from './logic.js';

const ts = (over: Partial<TailscaleStatus> = {}): TailscaleStatus => ({
  state: 'ok',
  funnelOn: false,
  publicUrl: null,
  backendState: 'Running',
  funnelAllowed: null,
  ...over,
});
const def = (key: string) => SETUP_FIELDS.find((f) => f.key === key)!;
const states = (overrides: Partial<Record<string, Partial<SetupFieldState>>> = {}): SetupFieldState[] =>
  SETUP_FIELDS.map((f) => ({ key: f.key, isSet: false, value: null, ...overrides[f.key] }));

describe('buildSetupCards', () => {
  const cards = buildSetupCards(SETUP_FIELDS);

  it('TDX 與 Strava 的 ID＋密鑰成對放在同一張卡', () => {
    const tdx = cards.find((c) => c.id === 'TDX_CLIENT_ID')!;
    expect(tdx.fields.map((f) => f.key)).toEqual(['TDX_CLIENT_ID', 'TDX_CLIENT_SECRET']);
    expect(tdx.title).toBe('TDX（市區路口攝影機）');
    const strava = cards.find((c) => c.id === 'STRAVA_CLIENT_ID')!;
    expect(strava.fields.map((f) => f.key)).toEqual(['STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET']);
    expect(strava.title).toBe('Strava');
  });

  it('不同申請網址的欄位各自一張卡，沒有申請網址的也不合併', () => {
    expect(cards.find((c) => c.id === 'CESIUM_ION_TOKEN')!.fields).toHaveLength(1);
    expect(cards.find((c) => c.id === 'GOOGLE_MAPS_API_KEY')!.fields).toHaveLength(1);
    expect(cards.map((c) => c.id)).toEqual([
      'ADMIN_PASSCODE',
      'CESIUM_ION_TOKEN',
      'GOOGLE_MAPS_API_KEY',
      'CWA_API_KEY',
      'TDX_CLIENT_ID',
      'STRAVA_CLIENT_ID',
      'GARMIN_STORE_URL',
      'PORT',
    ]);
  });

  it('依分組排序，每組有白話標題', () => {
    const groups = groupCards(cards);
    expect(groups.map((g) => g.title)).toEqual(['必填', '3D 地圖', '天氣', '路況攝影機', '路線', '車錶', '伺服器']);
    expect(groups[1]!.cards).toHaveLength(2);
  });

  it('成對卡片的狀態：全填、部分、都沒填', () => {
    const tdx = cards.find((c) => c.id === 'TDX_CLIENT_ID')!;
    expect(cardStatus(tdx, states())).toBe('unset');
    expect(cardStatus(tdx, states({ TDX_CLIENT_ID: { isSet: true } }))).toBe('partial');
    expect(cardStatus(tdx, states({ TDX_CLIENT_ID: { isSet: true }, TDX_CLIENT_SECRET: { isSet: true } }))).toBe('set');
  });
});

describe('哪些欄位有改', () => {
  it('初始草稿：金鑰留白，非金鑰帶目前值', () => {
    const d = initialDrafts(SETUP_FIELDS, states({ PORT: { isSet: true, value: '3300' }, CWA_API_KEY: { isSet: true } }));
    expect(d['PORT']).toEqual({ input: '3300', clear: false });
    expect(d['CWA_API_KEY']).toEqual({ input: '', clear: false });
  });

  it('沒動任何欄位就沒有要送的值', () => {
    const s = states({ PORT: { isSet: true, value: '3300' }, CWA_API_KEY: { isSet: true } });
    expect(buildUpdateValues(SETUP_FIELDS, s, initialDrafts(SETUP_FIELDS, s))).toEqual({});
  });

  it('金鑰：留白＝不變，輸入＝設定，按清除＝送空字串', () => {
    const s = states({ CWA_API_KEY: { isSet: true } });
    expect(fieldChange(def('CWA_API_KEY'), s[3], { input: '', clear: false })).toEqual({ kind: 'none' });
    expect(fieldChange(def('CWA_API_KEY'), s[3], { input: 'abc', clear: false })).toEqual({ kind: 'set', value: 'abc' });
    expect(fieldChange(def('CWA_API_KEY'), s[3], { input: '', clear: true })).toEqual({ kind: 'clear' });
  });

  it('沒設定過的金鑰按清除不送', () => {
    expect(fieldChange(def('CWA_API_KEY'), states()[3], { input: '', clear: true })).toEqual({ kind: 'none' });
  });

  it('主辦人密碼不會被清除', () => {
    const s = states({ ADMIN_PASSCODE: { isSet: true } });
    expect(fieldChange(def('ADMIN_PASSCODE'), s[0], { input: '', clear: true })).toEqual({ kind: 'none' });
  });

  it('非金鑰：改值才送，改成空白＝清除，前後空白不算改', () => {
    const s = states({ PORT: { isSet: true, value: '3300' } });
    const port = s.find((x) => x.key === 'PORT');
    expect(fieldChange(def('PORT'), port, { input: ' 3300 ', clear: false })).toEqual({ kind: 'none' });
    expect(fieldChange(def('PORT'), port, { input: '3400', clear: false })).toEqual({ kind: 'set', value: '3400' });
    expect(fieldChange(def('PORT'), port, { input: '', clear: false })).toEqual({ kind: 'clear' });
  });

  it('只把有改的欄位組成 PUT 內容', () => {
    const s = states({ ADMIN_PASSCODE: { isSet: true }, TDX_CLIENT_SECRET: { isSet: true } });
    const drafts = initialDrafts(SETUP_FIELDS, s);
    drafts['CESIUM_ION_TOKEN'] = { input: 'tok', clear: false };
    drafts['TDX_CLIENT_SECRET'] = { input: '', clear: true };
    expect(buildUpdateValues(SETUP_FIELDS, s, drafts)).toEqual({ CESIUM_ION_TOKEN: 'tok', TDX_CLIENT_SECRET: '' });
  });

  it('單卡儲存與還原只影響該張卡片，成對卡片一起送出', () => {
    const cards = buildSetupCards(SETUP_FIELDS);
    const cesium = cards.find((c) => c.id === 'CESIUM_ION_TOKEN')!;
    const tdx = cards.find((c) => c.id === 'TDX_CLIENT_ID')!;
    const s = states({ ADMIN_PASSCODE: { isSet: true } });
    const drafts = initialDrafts(SETUP_FIELDS, s);
    drafts['CESIUM_ION_TOKEN'] = { input: 'cesium-1', clear: false };
    drafts['TDX_CLIENT_ID'] = { input: 'tdx-id', clear: false };
    drafts['TDX_CLIENT_SECRET'] = { input: 'tdx-secret', clear: false };

    expect(isCardDirty(cesium, s, drafts)).toBe(true);
    expect(isCardDirty(tdx, s, drafts)).toBe(true);
    expect(buildCardUpdateValues(cesium, s, drafts)).toEqual({ CESIUM_ION_TOKEN: 'cesium-1' });
    expect(buildCardUpdateValues(tdx, s, drafts)).toEqual({
      TDX_CLIENT_ID: 'tdx-id',
      TDX_CLIENT_SECRET: 'tdx-secret',
    });

    // 還原 TDX 卡片不會清掉 Cesium 的輸入
    const afterReset = resetCardDrafts(tdx, s, drafts);
    expect(afterReset['TDX_CLIENT_ID']).toEqual({ input: '', clear: false });
    expect(afterReset['TDX_CLIENT_SECRET']).toEqual({ input: '', clear: false });
    expect(afterReset['CESIUM_ION_TOKEN']).toEqual({ input: 'cesium-1', clear: false });

    // 存好 TDX 後合併狀態：TDX 帶入新狀態（非金鑰保留值、金鑰清空），Cesium 尚未儲存的草稿仍保留
    const updatedStates = states({
      ADMIN_PASSCODE: { isSet: true },
      TDX_CLIENT_ID: { isSet: true, value: 'tdx-id' },
      TDX_CLIENT_SECRET: { isSet: true, value: null },
    });
    const merged = mergeSavedDrafts(['TDX_CLIENT_ID', 'TDX_CLIENT_SECRET'], SETUP_FIELDS, updatedStates, drafts);
    expect(merged['TDX_CLIENT_ID']).toEqual({ input: 'tdx-id', clear: false });
    expect(merged['TDX_CLIENT_SECRET']).toEqual({ input: '', clear: false });
    expect(merged['CESIUM_ION_TOKEN']).toEqual({ input: 'cesium-1', clear: false });
  });
});

describe('驗證', () => {
  it('密碼至少 8 個字，不可含 " 或 \\，不可換行', () => {
    expect(validateFieldValue(def('ADMIN_PASSCODE'), 'short')).toMatch('至少要 8 個字');
    expect(validateFieldValue(def('ADMIN_PASSCODE'), 'abc"defgh')).toMatch('雙引號');
    expect(validateFieldValue(def('ADMIN_PASSCODE'), 'abc\\defgh')).toMatch('反斜線');
    expect(validateFieldValue(def('ADMIN_PASSCODE'), 'abcd\nefgh')).toMatch('換行');
    expect(validateFieldValue(def('ADMIN_PASSCODE'), '')).toMatch('不能清除');
    expect(validateFieldValue(def('ADMIN_PASSCODE'), 'good pass 1')).toBeNull();
  });

  it('埠號 1024–65535 的整數，清除可以', () => {
    expect(validateFieldValue(def('PORT'), '80')).toMatch('1024');
    expect(validateFieldValue(def('PORT'), '3300x')).toMatch('數字');
    expect(validateFieldValue(def('PORT'), '3300')).toBeNull();
    expect(validateFieldValue(def('PORT'), '')).toBeNull();
  });

  it('Garmin 網址必須 https', () => {
    expect(validateFieldValue(def('GARMIN_STORE_URL'), 'http://apps.garmin.com/x')).toMatch('https');
    expect(validateFieldValue(def('GARMIN_STORE_URL'), 'not a url')).toMatch('https');
    expect(validateFieldValue(def('GARMIN_STORE_URL'), 'https://apps.garmin.com/apps/1')).toBeNull();
  });

  it('改密碼時兩次輸入要一樣', () => {
    expect(validateUpdate(SETUP_FIELDS, { ADMIN_PASSCODE: 'password1' }, 'password2')).toEqual({
      ADMIN_PASSCODE: '兩次輸入的密碼不一樣。',
    });
    expect(validateUpdate(SETUP_FIELDS, { ADMIN_PASSCODE: 'password1' }, 'password1')).toEqual({});
    expect(validateUpdate(SETUP_FIELDS, { PORT: '1' }, '')).toEqual({ PORT: '埠號要在 1024 到 65535 之間。' });
  });

  it('server 的錯誤訊息對應到欄位', () => {
    expect(serverErrorField(SETUP_FIELDS, '伺服器埠號必須是 1024 到 65535 的整數', ['PORT', 'CWA_API_KEY'])).toBe('PORT');
    expect(serverErrorField(SETUP_FIELDS, 'TDX 密鑰 不可包含換行字元', ['TDX_CLIENT_SECRET', 'PORT'])).toBe(
      'TDX_CLIENT_SECRET',
    );
    expect(serverErrorField(SETUP_FIELDS, '其他錯誤', ['CWA_API_KEY'])).toBe('CWA_API_KEY');
    expect(serverErrorField(SETUP_FIELDS, '其他錯誤', ['CWA_API_KEY', 'PORT'])).toBeNull();
  });
});

describe('重新啟動輪詢', () => {
  it('看過伺服器斷線再回來才算完成', () => {
    let w = { sawDown: false };
    let r = observeRestart(w, { healthOk: true, hostSession: true });
    expect(r.done).toBe(false);
    r = observeRestart(r.watch, { healthOk: false, hostSession: null });
    expect(r).toEqual({ watch: { sawDown: true }, done: false });
    w = r.watch;
    expect(observeRestart(w, { healthOk: true, hostSession: null }).done).toBe(true);
  });

  it('重啟太快沒看到斷線，但登入狀態消失也算完成', () => {
    expect(observeRestart({ sawDown: false }, { healthOk: true, hostSession: false }).done).toBe(true);
  });
});

describe('系統狀態文字', () => {
  it('路線引擎各狀態都有白話說明', () => {
    expect(brouterText('ok')).toEqual({ label: '正常', tone: 'ok', help: null });
    expect(brouterText('down').help).toMatch('brouter:start');
    expect(brouterText('missing').help).toMatch('brouter:setup');
  });

  it('路網下載中顯示百分比', () => {
    expect(brouterText('downloading', { mode: 'packaged', percent: 37 })).toMatchObject({ label: '路網下載中 37%', tone: 'warn' });
    expect(brouterText('downloading', { mode: 'packaged', percent: null }).label).toBe('路網下載中');
    expect(
      brouterStatusText({
        server: { version: '0.1.0', commit: null, port: 3300, startedAt: 1, mode: 'packaged' },
        brouter: 'downloading',
        brouterDownloadPercent: 37.6,
        osmLocal: 'missing',
        tailscale: { state: 'missing', funnelOn: false, publicUrl: null, backendState: null, funnelAllowed: null },
        tdxQuota: null,
      }).label,
    ).toBe('路網下載中 37%');
  });

  it('桌面程式與安裝包改用清楚的選單列指引，不叫人開終端機也不寫「選單列車輪圖示」', () => {
    for (const mode of ['desktop', 'packaged'] as const) {
      const down = brouterText('down', { mode });
      expect(down.help).toContain('螢幕右上角選單列的 CycleEagleEye 圖示');
      expect(down.help).not.toContain('選單列車輪圖示');
      expect(down.help).not.toContain('npm');
    }
    const missingPkg = brouterText('missing', { mode: 'packaged', canDownloadInApp: true });
    expect(missingPkg.help).toContain('螢幕右上角選單列的 CycleEagleEye 圖示');
    expect(missingPkg.help).not.toContain('選單列車輪圖示');
    expect(missingPkg.help).not.toContain('npm');

    const failedPkg = brouterText('missing', { mode: 'packaged', downloadError: 'HTTP 503', canDownloadInApp: true });
    expect(failedPkg.label).toBe('下載失敗');
    expect(failedPkg.tone).toBe('bad');
    expect(failedPkg.help).toContain('HTTP 503');
    expect(failedPkg.help).toContain('螢幕右上角選單列的 CycleEagleEye 圖示');

    // 開發版桌面程式用專案的 data/brouter，沒裝還是要跑 brouter:setup
    expect(brouterText('missing', { mode: 'desktop' }).help).toMatch('brouter:setup');
  });

  it('本機 OSM 沒有不是錯誤', () => {
    expect(osmText('missing').tone).toBe('neutral');
    expect(osmText('ok').tone).toBe('ok');
  });

  it('Tailscale', () => {
    expect(tailscaleText(ts({ state: 'missing', funnelOn: false, publicUrl: null })).label).toBe('沒安裝');
    expect(tailscaleText(ts({ state: 'down', funnelOn: false, publicUrl: null })).help).toMatch('登入');
    expect(tailscaleText(ts({ state: 'ok', funnelOn: false, publicUrl: null })).tone).toBe('warn');
    expect(tailscaleText(ts({ state: 'ok', funnelOn: true, publicUrl: 'https://a.b.ts.net' })).tone).toBe('ok');
  });

  it('TDX 月用量（未設定、正常、80% 黃色、95% 紅色暫停車流更新）', () => {
    const quota = (over: Partial<TdxQuotaStatus> = {}): TdxQuotaStatus => ({
      enabled: true,
      month: '2026-12',
      calls: 450,
      bytes: 45 * 1024 * 1024,
      callLimit: 4500,
      byteLimit: 450 * 1024 * 1024,
      callRatio: 0.1,
      byteRatio: 0.1,
      warnRatio: 0.8,
      pauseRatio: 0.95,
      warning: false,
      paused: false,
      warningMessage: null,
      ...over,
    });
    expect(tdxQuotaText(null).tone).toBe('neutral');
    expect(tdxQuotaText(quota({ enabled: false })).tone).toBe('neutral');

    const ok = tdxQuotaText(quota());
    expect(ok.tone).toBe('ok');
    expect(ok.label).toContain('TDX 本月用量 10%');

    const warn = tdxQuotaText(quota({ calls: 3600, callRatio: 0.8, warning: true }));
    expect(warn.tone).toBe('warn');
    expect(warn.label).toContain('TDX 本月用量 80%');

    const paused = tdxQuotaText(quota({ calls: 4275, callRatio: 0.95, warning: true, paused: true }));
    expect(paused.tone).toBe('bad');
    expect(paused.label).toContain('TDX 本月用量 95%');
    expect(paused.help).toContain('已暫停車流更新');
  });

  it('啟動多久', () => {
    const t0 = 1_000_000;
    expect(formatUptime(t0, t0 + 30_000)).toBe('剛啟動');
    expect(formatUptime(t0, t0 + 5 * 60_000)).toBe('已開 5 分鐘');
    expect(formatUptime(t0, t0 + (3 * 60 + 12) * 60_000)).toBe('已開 3 小時 12 分');
    expect(formatUptime(t0, t0 + (2 * 1440 + 4 * 60) * 60_000)).toBe('已開 2 天 4 小時');
  });

  it('非本機說明網址依目前埠號決定，無埠號時不硬寫 3300', () => {
    expect(localSetupUrlHint('3690')).toBe('http://localhost:3690/host/setup');
    expect(localSetupUrlHint('')).toBeNull();
    expect(localSetupUrlHint('abc')).toBeNull();
  });
});


// ───────────────────────── 對外網址四步引導 ─────────────────────────

const stateOf = (g: ReturnType<typeof funnelGuide>) => g.steps.map((s) => `${s.id}:${s.state}`).join(' ');

describe('funnelGuide：四步依偵測結果自動打勾', () => {
  it('沒安裝：第 1 步進行中，其餘待做', () => {
    const g = funnelGuide(ts({ state: 'missing', backendState: null }));
    expect(stateOf(g)).toBe('install:current login:todo funnel:todo done:todo');
    expect(g.currentId).toBe('install');
    expect(g.allDone).toBe(false);
  });

  it('已安裝但沒登入／沒連線：第 1 步打勾，第 2 步進行中', () => {
    for (const backendState of ['NeedsLogin', 'Stopped', 'NeedsMachineAuth', null]) {
      const g = funnelGuide(ts({ state: 'down', backendState }));
      expect(stateOf(g), String(backendState)).toBe('install:done login:current funnel:todo done:todo');
    }
  });

  it('已登入但還沒對外：第 1、2 步打勾，第 3 步進行中', () => {
    const g = funnelGuide(ts());
    expect(stateOf(g)).toBe('install:done login:done funnel:current done:todo');
    expect(g.currentId).toBe('funnel');
  });

  it('Funnel 開著而且有網址：四步全部打勾', () => {
    const g = funnelGuide(ts({ funnelOn: true, publicUrl: 'https://demo-mac.example.ts.net' }));
    expect(stateOf(g)).toBe('install:done login:done funnel:done done:done');
    expect(g.currentId).toBeNull();
    expect(g.allDone).toBe(true);
  });

  it('Funnel 開著但還沒有網址：第 4 步仍待完成；中途斷線時後面的步驟不會誤打勾', () => {
    expect(stateOf(funnelGuide(ts({ funnelOn: true, publicUrl: null })))).toBe(
      'install:done login:done funnel:done done:current',
    );
    // 斷線（down）時 funnelOn 沒意義，不能顯示「已完成」
    expect(stateOf(funnelGuide(ts({ state: 'down', funnelOn: true, publicUrl: 'https://x.ts.net' })))).toBe(
      'install:done login:current funnel:todo done:todo',
    );
    // 沒安裝時即使資料殘留也不打勾
    expect(stateOf(funnelGuide(ts({ state: 'missing', funnelOn: true, publicUrl: 'https://x.ts.net' })))).toBe(
      'install:current login:todo funnel:todo done:todo',
    );
  });
});

describe('loginHelp：第 2 步依 BackendState 說明下一步', () => {
  it('NeedsLogin 提到 Google、Apple、Microsoft 與允許 VPN 設定', () => {
    const h = loginHelp('NeedsLogin');
    for (const word of ['Google', 'Apple', 'Microsoft', 'VPN']) expect(h.next).toContain(word);
  });

  it('App 沒開（null）、已停止、等核准、其他狀態各有不同的下一步', () => {
    const texts = [null, 'Stopped', 'NeedsMachineAuth', 'Starting'].map((s) => loginHelp(s).next);
    expect(new Set(texts).size).toBe(4);
    expect(loginHelp('Stopped').next).toContain('選單列');
    expect(loginHelp('NeedsMachineAuth').next).toContain('管理員');
    expect(loginHelp('Starting').headline).toContain('Starting');
  });
});

describe('funnelFailureView：只有通過白名單的啟用網址才顯示「打開啟用頁」', () => {
  const approveUrl = 'https://login.tailscale.com/f/funnel?node=nDemo123CNTRL';

  it('funnel_needs_approval ＋ 官方網址 → approval', () => {
    expect(funnelFailureView({ code: 'funnel_needs_approval', message: 'm', details: { approveUrl } })).toEqual({
      kind: 'approval',
      approveUrl,
      message: 'm',
    });
  });

  it('網址不是 login.tailscale.com、沒有網址、details 壞掉 → 不顯示按鈕，改顯示說明', () => {
    for (const details of [
      { approveUrl: 'https://evil.example/f/funnel' },
      { approveUrl: 'http://login.tailscale.com/f/funnel' },
      { approveUrl: 'https://login.tailscale.com.evil.example/' },
      { approveUrl: null },
      {},
      null,
      undefined,
      'oops',
    ]) {
      const v = funnelFailureView({ code: 'funnel_needs_approval', message: 'm', details });
      expect(v.kind, JSON.stringify(details)).toBe('message');
      expect('approveUrl' in v).toBe(false);
      expect(v.message).toContain('下一步');
    }
  });

  it('其他錯誤碼原樣顯示 server 的白話訊息（即使 details 帶了網址也不理會）', () => {
    expect(funnelFailureView({ code: 'funnel_timeout', message: '逾時，下一步：再試', details: { approveUrl } })).toEqual({
      kind: 'message',
      message: '逾時，下一步：再試',
    });
  });
});

describe('shouldRetryAfterApproval：使用者在網站啟用後自動接手', () => {
  it('只有「正在等啟用」＋ funnelAllowed 變 true ＋ 沒在忙 才再試一次', () => {
    expect(shouldRetryAfterApproval({ awaitingApproval: true, funnelAllowed: true, busy: false })).toBe(true);
    expect(shouldRetryAfterApproval({ awaitingApproval: true, funnelAllowed: false, busy: false })).toBe(false);
    expect(shouldRetryAfterApproval({ awaitingApproval: true, funnelAllowed: null, busy: false })).toBe(false);
    expect(shouldRetryAfterApproval({ awaitingApproval: true, funnelAllowed: true, busy: true })).toBe(false);
    expect(shouldRetryAfterApproval({ awaitingApproval: false, funnelAllowed: true, busy: false })).toBe(false);
  });
});

describe('其他', () => {
  it('isDesktopApp 認得 Electron 的 User-Agent', () => {
    expect(isDesktopApp('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130 Electron/33.0.0 Safari/537.36')).toBe(true);
    expect(isDesktopApp('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15')).toBe(false);
  });

  it('車友與親友不用裝 Tailscale 的說明文字固定', () => {
    expect(FRIENDS_NO_TAILSCALE_NOTE).toBe(
      '車友與親友的手機不用安裝 Tailscale，用一般網址就能打開。只有這台電腦需要。',
    );
  });
});
