/**
 * 設定精靈與系統狀態的純邏輯（不碰 DOM、不發請求），方便單元測試。
 * 欄位定義與規則以 packages/shared/src/setup.ts 為準。
 */
import {
  ADMIN_PASSCODE_MIN_LENGTH,
  safeTailscaleApproveUrl,
  type BrouterState,
  type RuntimeMode,
  type ServiceState,
  type SetupFieldDef,
  type SetupFieldState,
  type SetupGroup,
  type SystemStatusResponse,
  type TdxQuotaStatus,
} from '@cgel/shared';

// ───────────────────────── 分組與卡片 ─────────────────────────

export const GROUP_INFO: Record<SetupGroup, { title: string; hint: string }> = {
  required: { title: '必填', hint: '只有這一格一定要填。' },
  map3d: { title: '3D 地圖', hint: '讓觀戰室的地圖更立體、更像真的。' },
  weather: { title: '天氣', hint: '沿路的天氣資訊。' },
  traffic: { title: '路況攝影機', hint: '看沿路的即時影像。' },
  routes: { title: '路線', hint: '從其他網站匯入路線。' },
  devices: { title: '車錶', hint: '讓車友用車錶回報位置。' },
  server: { title: '伺服器', hint: '一般不用改。' },
};

export const GROUP_ORDER: readonly SetupGroup[] = ['required', 'map3d', 'weather', 'traffic', 'routes', 'devices', 'server'];

/** 一張設定卡：通常一個欄位；同一服務的 ID＋密鑰（同組、同申請網址）放同一張 */
export interface SetupCard {
  id: string;
  group: SetupGroup;
  fields: SetupFieldDef[];
  title: string;
  purpose: string;
  withoutIt: string;
  withIt: string;
  applyUrl: string | null;
}

/** 卡片標題：成對欄位時去掉括號說明與「ID」「密鑰」等字，留下服務名稱 */
function pairTitle(first: SetupFieldDef): string {
  const note = /（.*?）/.exec(first.label)?.[0] ?? '';
  const base = first.label
    .replace(/（.*?）/g, '')
    .replace(/\s*(用戶端|用戶)?\s*ID$/i, '')
    .trim();
  return `${base}${note}`;
}

export function buildSetupCards(defs: readonly SetupFieldDef[]): SetupCard[] {
  const cards: SetupCard[] = [];
  for (const def of defs) {
    const prev = cards[cards.length - 1];
    if (prev && def.applyUrl !== null && prev.group === def.group && prev.applyUrl === def.applyUrl) {
      prev.fields.push(def);
      prev.title = pairTitle(prev.fields[0]!);
      continue;
    }
    cards.push({
      id: def.key,
      group: def.group,
      fields: [def],
      title: def.label,
      // 成對時第一個欄位的 purpose 會提到「和下一格一起用」，卡片層級用第一個欄位的說明即可
      purpose: def.purpose,
      withoutIt: def.withoutIt,
      withIt: def.withIt,
      applyUrl: def.applyUrl,
    });
  }
  return cards;
}

export function groupCards(cards: readonly SetupCard[]): { group: SetupGroup; title: string; hint: string; cards: SetupCard[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    ...GROUP_INFO[group],
    cards: cards.filter((c) => c.group === group),
  })).filter((g) => g.cards.length > 0);
}

/** 成對卡片的「已設定」狀態：全部填好、部分填好、都沒填 */
export function cardStatus(card: SetupCard, states: readonly SetupFieldState[]): 'set' | 'partial' | 'unset' {
  const set = card.fields.filter((f) => states.find((s) => s.key === f.key)?.isSet).length;
  if (set === 0) return 'unset';
  return set === card.fields.length ? 'set' : 'partial';
}

// ───────────────────────── 草稿與變更 ─────────────────────────

/** 每個欄位在畫面上的輸入狀態。金鑰欄位 input 留白＝不變；clear＝按了「清除」 */
export interface FieldDraft {
  input: string;
  clear: boolean;
}
export type Drafts = Record<string, FieldDraft>;

export function initialDrafts(defs: readonly SetupFieldDef[], states: readonly SetupFieldState[]): Drafts {
  const drafts: Drafts = {};
  for (const def of defs) {
    const state = states.find((s) => s.key === def.key);
    drafts[def.key] = { input: def.secret ? '' : (state?.value ?? ''), clear: false };
  }
  return drafts;
}

export type FieldChange = { kind: 'none' } | { kind: 'set'; value: string } | { kind: 'clear' };

export function fieldChange(def: SetupFieldDef, state: SetupFieldState | undefined, draft: FieldDraft | undefined): FieldChange {
  if (!draft) return { kind: 'none' };
  const isSet = state?.isSet ?? false;
  const typed = draft.input.trim();
  if (def.secret) {
    if (typed !== '') return { kind: 'set', value: draft.input };
    if (draft.clear && isSet && !def.required) return { kind: 'clear' };
    return { kind: 'none' };
  }
  const current = state?.value ?? '';
  if (draft.clear && isSet && !def.required) return { kind: 'clear' };
  if (typed === current.trim()) return { kind: 'none' };
  if (typed === '') return isSet && !def.required ? { kind: 'clear' } : { kind: 'none' };
  return { kind: 'set', value: draft.input };
}

/** PUT API.setupFields 的 values：只放有改的欄位；清除送空字串 */
export function buildUpdateValues(
  defs: readonly SetupFieldDef[],
  states: readonly SetupFieldState[],
  drafts: Drafts,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const def of defs) {
    const change = fieldChange(def, states.find((s) => s.key === def.key), drafts[def.key]);
    if (change.kind === 'set') values[def.key] = change.value;
    else if (change.kind === 'clear') values[def.key] = '';
  }
  return values;
}

/** 只取出單張卡片有變動的欄位，供單卡儲存送出 */
export function buildCardUpdateValues(
  card: SetupCard,
  states: readonly SetupFieldState[],
  drafts: Drafts,
): Record<string, string> {
  return buildUpdateValues(card.fields, states, drafts);
}

/** 單張卡片是否有未儲存變動 */
export function isCardDirty(card: SetupCard, states: readonly SetupFieldState[], drafts: Drafts): boolean {
  return Object.keys(buildCardUpdateValues(card, states, drafts)).length > 0;
}

/** 只還原單張卡片的草稿，保留其他卡片尚未儲存的輸入 */
export function resetCardDrafts(
  card: SetupCard,
  states: readonly SetupFieldState[],
  drafts: Drafts,
): Drafts {
  const next: Drafts = { ...drafts };
  for (const def of card.fields) {
    const state = states.find((s) => s.key === def.key);
    next[def.key] = { input: def.secret ? '' : (state?.value ?? ''), clear: false };
  }
  return next;
}

/** 儲存部分欄位後，只把已存的欄位重設成最新狀態，保留其他卡片還沒存的草稿 */
export function mergeSavedDrafts(
  savedKeys: readonly string[],
  defs: readonly SetupFieldDef[],
  updatedStates: readonly SetupFieldState[],
  prevDrafts: Drafts,
): Drafts {
  const savedSet = new Set(savedKeys);
  const next: Drafts = { ...prevDrafts };
  for (const def of defs) {
    if (!savedSet.has(def.key)) continue;
    const state = updatedStates.find((s) => s.key === def.key);
    next[def.key] = { input: def.secret ? '' : (state?.value ?? ''), clear: false };
  }
  return next;
}

// ───────────────────────── 驗證 ─────────────────────────

/** 驗證單一欄位要送出的值（清除＝空字串）。回傳白話錯誤或 null */
export function validateFieldValue(def: SetupFieldDef, raw: string): string | null {
  if (/[\r\n\0]/.test(raw)) return '不可以換行。';
  if (/["\\]/.test(raw)) return '不可以包含雙引號 " 或反斜線 \\。';
  const value = raw.trim();
  if (def.key === 'ADMIN_PASSCODE') {
    if (value === '') return '主辦人密碼不能清除。';
    if (value.length < ADMIN_PASSCODE_MIN_LENGTH) return `密碼至少要 ${ADMIN_PASSCODE_MIN_LENGTH} 個字。`;
    return null;
  }
  if (value === '') return null;
  if (def.key === 'PORT') {
    if (!/^\d+$/.test(value)) return '埠號要是數字（1024 到 65535）。';
    const port = Number(value);
    if (port < 1024 || port > 65535) return '埠號要在 1024 到 65535 之間。';
    return null;
  }
  if (def.key === 'GARMIN_STORE_URL') {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || !url.hostname) return '網址要以 https:// 開頭。';
    } catch {
      return '網址要以 https:// 開頭。';
    }
  }
  return null;
}

/**
 * 驗證整份變更。passcodeConfirm 是「再輸入一次密碼」的值；有改密碼時必須一致。
 * 回傳 key → 錯誤訊息；空物件＝可以送出。
 */
export function validateUpdate(
  defs: readonly SetupFieldDef[],
  values: Record<string, string>,
  passcodeConfirm: string,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    const def = defs.find((d) => d.key === key);
    if (!def) continue;
    const err = validateFieldValue(def, value);
    if (err) errors[key] = err;
  }
  const pass = values['ADMIN_PASSCODE'];
  if (pass !== undefined && !errors['ADMIN_PASSCODE'] && pass.trim() !== passcodeConfirm.trim()) {
    errors['ADMIN_PASSCODE'] = '兩次輸入的密碼不一樣。';
  }
  return errors;
}

/**
 * server 的 400 setup_invalid_value 訊息沒有附欄位 key，但開頭是欄位名稱（例如「伺服器埠號必須是…」）。
 * 依訊息裡出現的欄位名稱找出是哪一格；找不到而且只送了一個欄位時就算那一格。
 */
export function serverErrorField(
  defs: readonly SetupFieldDef[],
  message: string,
  sentKeys: readonly string[],
): string | null {
  const candidates = defs
    .filter((d) => sentKeys.includes(d.key) && message.includes(d.label))
    .sort((a, b) => b.label.length - a.label.length);
  if (candidates[0]) return candidates[0].key;
  if (sentKeys.length === 1) return sentKeys[0]!;
  return null;
}

// ───────────────────────── 重新啟動 ─────────────────────────

/** 重新啟動後的輪詢紀錄 */
export interface RestartWatch {
  /** 已經看過 /api/health 失敗（舊 server 已經結束） */
  sawDown: boolean;
}
export interface RestartObservation {
  healthOk: boolean;
  /** /api/auth/me 的 host 值；沒查或查失敗為 null。重啟後記憶體 session 消失會變 false */
  hostSession: boolean | null;
}

/** 輪詢一次後的新狀態與是否已經重新啟動完成 */
export function observeRestart(watch: RestartWatch, obs: RestartObservation): { watch: RestartWatch; done: boolean } {
  if (!obs.healthOk) return { watch: { sawDown: true }, done: false };
  return { watch, done: watch.sawDown || obs.hostSession === false };
}

// ───────────────────────── 系統狀態文字 ─────────────────────────

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';
export interface StatusText {
  label: string;
  tone: Tone;
  /** 一句怎麼辦；正常時為 null */
  help: string | null;
}

/** 台灣路網約略大小（MB），供下載按鈕顯示 */
export const BROUTER_DOWNLOAD_APPROX_MB = 68;

/** 開發模式（終端機）以外，改用白話指引點螢幕右上角選單列的 CycleEagleEye 圖示，不提終端機指令 */
export const ENGINE_RESTART_HINT =
  '路線引擎沒有在執行，請點螢幕右上角選單列的 CycleEagleEye 圖示重新啟動，或結束後再打開程式。';

/**
 * 路線引擎狀態文字。mode 決定怎麼教使用者處理：dev＝終端機指令；desktop＝桌面程式（開發版）；packaged＝Mac 安裝包。
 * percent 是 downloading 時的下載進度（不知道為 null）；downloadError 是下載失敗原因；canDownloadInApp 代表頁面上已提供直接下載按鈕。
 */
export function brouterText(
  state: BrouterState,
  opts: { mode?: RuntimeMode; percent?: number | null; downloadError?: string | null; canDownloadInApp?: boolean } = {},
): StatusText {
  const mode = opts.mode ?? 'dev';
  switch (state) {
    case 'ok':
      return { label: '正常', tone: 'ok', help: null };
    case 'downloading': {
      const pct = opts.percent;
      return {
        label: `路網下載中${pct === null || pct === undefined ? '' : ` ${Math.floor(pct)}%`}`,
        tone: 'warn',
        help: `第一次開啟要下載台灣路網（約 ${BROUTER_DOWNLOAD_APPROX_MB} MB），下載完成就能規劃路線，其他功能可以先用。`,
      };
    }
    case 'down':
      return {
        label: '沒在跑',
        tone: 'bad',
        help:
          mode === 'dev'
            ? '畫路線時沒辦法自動沿著道路走。用桌面程式開啟會自動啟動；用指令的話請執行 npm run brouter:start。'
            : `畫路線時沒辦法自動沿著道路走。${ENGINE_RESTART_HINT}`,
      };
    case 'missing':
      if (opts.downloadError) {
        if (mode === 'packaged') {
          return {
            label: '下載失敗',
            tone: 'bad',
            help: opts.canDownloadInApp
              ? `台灣路網下載失敗（${opts.downloadError}）。可再按上方按鈕重試，或點螢幕右上角選單列的 CycleEagleEye 圖示按「重試下載台灣路網」。`
              : `台灣路網下載失敗（${opts.downloadError}）。請在 CycleEagleEye 桌面程式視窗內下載，或點螢幕右上角選單列的 CycleEagleEye 圖示按「重試下載台灣路網」。`,
          };
        }
        return {
          label: '下載失敗',
          tone: 'bad',
          help: `台灣路網下載失敗（${opts.downloadError}）。請在終端機執行 npm run brouter:setup。`,
        };
      }
      if (mode === 'packaged') {
        return {
          label: '沒有路網',
          tone: 'bad',
          help: opts.canDownloadInApp
            ? '或點螢幕右上角選單列的 CycleEagleEye 圖示按「重試下載台灣路網」。'
            : '台灣路網還沒下載完成。請在 CycleEagleEye 桌面程式視窗內下載，或點螢幕右上角選單列的 CycleEagleEye 圖示按「重試下載台灣路網」。',
        };
      }
      return {
        label: '沒安裝',
        tone: 'bad',
        help: '在終端機執行 npm run brouter:setup',
      };
    default:
      return { label: '查不到', tone: 'warn', help: '暫時查不到路線引擎的狀態，稍後會再試一次。' };
  }
}

/** 從系統狀態取路線引擎文字 */
export function brouterStatusText(
  data: SystemStatusResponse,
  opts: { canDownloadInApp?: boolean } = {},
): StatusText {
  return brouterText(data.brouter, {
    mode: data.server.mode,
    percent: data.brouterDownloadPercent,
    downloadError: data.brouterDownloadError ?? null,
    canDownloadInApp: opts.canDownloadInApp,
  });
}

export function osmText(state: ServiceState): StatusText {
  if (state === 'ok') return { label: '有', tone: 'ok', help: null };
  return {
    label: '沒有',
    tone: 'neutral',
    help: '沒關係，會改用網路上的公用地圖資料，只是查沿路設施比較慢。',
  };
}

export function tailscaleText(ts: SystemStatusResponse['tailscale']): StatusText {
  if (ts.state === 'missing') {
    return { label: '沒安裝', tone: 'bad', help: '還沒安裝 Tailscale。裝好並登入後，外面的車友才連得進來。' };
  }
  if (ts.state === 'down') {
    return { label: '沒連線', tone: 'bad', help: 'Tailscale 沒有登入或沒有連線。請打開 Tailscale 並登入。' };
  }
  if (ts.state === 'unknown') {
    return { label: '查不到', tone: 'warn', help: '暫時查不到 Tailscale 的狀態，稍後會再試一次。' };
  }
  if (!ts.funnelOn) {
    return { label: '對外已關閉', tone: 'warn', help: '只有這台電腦看得到。要讓車友和親友連進來，請打開「對外開放」。' };
  }
  return { label: '對外開放中', tone: 'ok', help: null };
}

/** TDX 月用量狀態文字（80% 黃色警告、95% 紅色暫停非必要車流更新） */
export function tdxQuotaText(quota: TdxQuotaStatus | null | undefined): StatusText {
  if (!quota || !quota.enabled) {
    return {
      label: '未設定金鑰',
      tone: 'neutral',
      help: '尚未設定 TDX 金鑰，僅顯示公路局固定管制與省道／國道資料。',
    };
  }
  const maxRatio = Math.max(quota.callRatio, quota.byteRatio);
  const pct = Math.round(maxRatio * 100);
  const mbUsed = (quota.bytes / (1024 * 1024)).toFixed(1);
  const mbLimit = Math.round(quota.byteLimit / (1024 * 1024));
  const label = `TDX 本月用量 ${pct}%（${quota.calls}/${quota.callLimit} 次 · ${mbUsed}/${mbLimit} MB）`;
  if (quota.paused || maxRatio >= quota.pauseRatio) {
    return {
      label,
      tone: 'bad',
      help: '已達保護上限（95%），已暫停車流更新，僅保留 CCTV 與道路管制查詢。',
    };
  }
  if (quota.warning || maxRatio >= quota.warnRatio) {
    return {
      label,
      tone: 'warn',
      help: '接近 TDX 免費方案每月上限（80%），請留意查詢頻率。',
    };
  }
  return { label, tone: 'ok', help: null };
}

export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';

// ───────────────────────── 對外網址四步引導 ─────────────────────────

export type TailscaleStatus = SystemStatusResponse['tailscale'];
export type GuideStepId = 'install' | 'login' | 'funnel' | 'done';
export type GuideStepState = 'done' | 'current' | 'todo';

export interface GuideStep {
  id: GuideStepId;
  title: string;
  state: GuideStepState;
}

export interface FunnelGuide {
  steps: GuideStep[];
  /** 目前要做的那一步；全部完成為 null */
  currentId: GuideStepId | null;
  allDone: boolean;
}

/** 引導卡每 4 秒重新偵測一次（規格 3–5 秒；server 的狀態快取是 5 秒） */
export const GUIDE_POLL_MS = 4000;

export const GUIDE_STEP_TITLES: Record<GuideStepId, string> = {
  install: '安裝 Tailscale',
  login: '登入 Tailscale',
  funnel: '開啟對外網址',
  done: '完成',
};

export const FRIENDS_NO_TAILSCALE_NOTE = '車友與親友的手機不用安裝 Tailscale，用一般網址就能打開。只有這台電腦需要。';

/**
 * 依偵測結果算出四步各自的狀態。每一步都靠偵測自動打勾：
 * 安裝＝找得到 CLI；登入＝已連線；開啟＝Funnel 開著；完成＝有對外網址。
 */
export function funnelGuide(ts: TailscaleStatus): FunnelGuide {
  const installed = ts.state !== 'missing';
  const loggedIn = ts.state === 'ok';
  const funnelOn = loggedIn && ts.funnelOn;
  const finished = funnelOn && Boolean(ts.publicUrl);
  const doneFlags: Record<GuideStepId, boolean> = {
    install: installed,
    login: installed && loggedIn,
    funnel: installed && funnelOn,
    done: installed && finished,
  };
  const order: GuideStepId[] = ['install', 'login', 'funnel', 'done'];
  const currentId = order.find((id) => !doneFlags[id]) ?? null;
  const steps = order.map<GuideStep>((id) => ({
    id,
    title: GUIDE_STEP_TITLES[id],
    state: doneFlags[id] ? 'done' : id === currentId ? 'current' : 'todo',
  }));
  return { steps, currentId, allDone: currentId === null };
}

export interface LoginHelp {
  /** 一句話狀況 */
  headline: string;
  /** 下一步要做什麼 */
  next: string;
}

/** 第 2 步依 BackendState 說明現在是什麼狀況、下一步要做什麼 */
export function loginHelp(backendState: string | null): LoginHelp {
  switch (backendState) {
    case 'NeedsLogin':
      return {
        headline: 'Tailscale 還沒登入。',
        next: '打開 Tailscale，用 Google、Apple 或 Microsoft 帳號登入。第一次打開時，Mac 會問要不要允許 VPN 設定，請按「允許」。',
      };
    case 'NeedsMachineAuth':
      return {
        headline: '這台電腦還在等 Tailscale 管理員核准。',
        next: '請 Tailscale 帳號的管理員到 login.tailscale.com 的 Machines 頁面核准這台電腦，核准後這裡會自動打勾。',
      };
    case 'Stopped':
      return {
        headline: 'Tailscale 的連線是關著的。',
        next: '點選單列的 Tailscale 圖示，把連線打開。',
      };
    case null:
      return {
        headline: 'Tailscale 沒有開著。',
        next: '打開 Tailscale App 並登入（Google、Apple 或 Microsoft 帳號都可以）。第一次打開時，Mac 會問要不要允許 VPN 設定，請按「允許」。',
      };
    default:
      return {
        headline: `Tailscale 還沒連上（${backendState}）。`,
        next: '等幾秒；如果一直不行，打開 Tailscale App 確認已登入、連線開著。',
      };
  }
}

/** 是不是在桌面程式（Electron）的視窗裡。桌面程式才有「打開 Tailscale App」按鈕 */
export function isDesktopApp(userAgent: string): boolean {
  return /\bElectron\//.test(userAgent);
}

export const OPEN_TAILSCALE_URL = 'cgel-desktop://open-tailscale';

/** 開 Funnel 失敗後，畫面要怎麼顯示 */
export type FunnelFailureView =
  | { kind: 'approval'; approveUrl: string; message: string }
  | { kind: 'message'; message: string };

/**
 * 把 POST /api/system/funnel 的錯誤轉成畫面。只有 funnel_needs_approval 而且網址通過白名單
 * （https://login.tailscale.com/）才顯示「打開啟用頁」；網址不合格時不顯示按鈕，改顯示一般訊息。
 */
export function funnelFailureView(err: { code: string; message: string; details?: unknown }): FunnelFailureView {
  if (err.code === 'funnel_needs_approval') {
    const raw = (err.details as { approveUrl?: unknown } | null | undefined)?.approveUrl;
    const approveUrl = safeTailscaleApproveUrl(raw);
    if (approveUrl) return { kind: 'approval', approveUrl, message: err.message };
    return {
      kind: 'message',
      message: '這個 Tailscale 帳號第一次使用對外網址，要先到 Tailscale 網站啟用，但這次沒有拿到安全的啟用網址。下一步：再試一次；還是不行就到 login.tailscale.com 登入後，在管理頁面啟用 Funnel。',
    };
  }
  return { kind: 'message', message: err.message };
}

/**
 * 使用者去 Tailscale 網站按了「啟用」之後，狀態會出現 funnelAllowed: true；
 * 這時如果畫面上正等著啟用，就自動再按一次「開啟」，不用使用者回來點。
 */
export function shouldRetryAfterApproval(opts: { awaitingApproval: boolean; funnelAllowed: boolean | null; busy: boolean }): boolean {
  return opts.awaitingApproval && opts.funnelAllowed === true && !opts.busy;
}

/**
 * 非本機錯誤頁的本機網址提示：只有在目前網址有明確埠號（例如區網 :3690）時才組合 localhost:<port>；
 * 透過 Tailscale Funnel（443 無埠號）時不知道背後 server 的埠號，回傳 null 避免猜錯 3300。
 */
export function localSetupUrlHint(port: string): string | null {
  const trimmed = port.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return `http://localhost:${trimmed}/host/setup`;
}

/** 「已開 3 小時 12 分」 */
export function formatUptime(startedAt: number, now: number): string {
  const totalMin = Math.max(0, Math.floor((now - startedAt) / 60000));
  if (totalMin < 1) return '剛啟動';
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `已開 ${days} 天 ${hours} 小時`;
  if (hours > 0) return `已開 ${hours} 小時 ${mins} 分`;
  return `已開 ${mins} 分鐘`;
}
