/**
 * V3「主辦人：設定密碼與金鑰」的唯一資料來源：旁白／字幕、各鏡標題、待補素材格（slot）。
 * 劇本與現況不符處以現況為準（見 README.md「與劇本的差異」）。
 */

export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

/** 打包或發行後才確定、之後可能變動的值集中放這裡；旁白不唸精確數字。 */
export const FACTS = {
  publicHost: 'demo-mac.example.ts.net',
} as const;

export type ShotId =
  | 'S01' | 'S02' | 'S03' | 'S04' | 'S05' | 'S06' | 'S07' | 'S08' | 'S09'
  | 'S10' | 'S11' | 'S12' | 'S13' | 'S14' | 'S15' | 'S16' | 'S17';

export interface Sentence {
  /** [中文字幕（含句內標點）, 英文字幕] */
  cues: readonly (readonly [string, string])[];
}

export interface ShotPlan {
  id: ShotId;
  label: string;
  hint: string;
  sentences: readonly Sentence[];
}

const s = (...cues: (readonly [string, string])[]): Sentence => ({ cues });

const EOX = 'Sentinel-2 cloudless © EOX（CC BY 4.0）';

export const SHOTS: readonly ShotPlan[] = [
  {
    id: 'S01',
    label: '主辦人：設定密碼與金鑰',
    hint: '金鑰全部選填',
    sentences: [
      s(
        ['看完這支，你會設好主辦人密碼，', 'By the end, you’ll set your host password,'],
        ['知道每把金鑰有什麼用，', 'know what each key adds,'],
        ['還會把它填進 CycleEagleEye 裡。', 'and save them in CycleEagleEye.'],
      ),
    ],
  },
  {
    id: 'S02',
    label: '首次設定主辦人密碼',
    hint: '只有這一格必填',
    sentences: [
      s(
        ['第一次打開，先設一個主辦人密碼，', 'First time you open it, set a host password:'],
        ['至少八個字，輸入兩次，', 'at least 8 characters, typed twice,'],
        ['按「儲存密碼，下一步」。', 'then click Save and Next.'],
      ),
    ],
  },
  {
    id: 'S03',
    label: '金鑰卡片怎麼看',
    hint: '設定頁「密碼與金鑰」',
    sentences: [
      s(['每張卡片都寫著沒填會怎樣、填了多什麼。', 'Each card shows what you get with and without the key.']),
      s(
        ['除了密碼，其他全部選填，', 'Except the password, everything is optional,'],
        ['之後再補也可以！', 'and you can add it later!'],
      ),
    ],
  },
  {
    id: 'S04',
    label: '每把金鑰都是四步',
    hint: '申請 → 複製 → 儲存 → 重啟',
    sentences: [
      s(
        ['每把金鑰做法都一樣：', 'Every key works the same way:'],
        ['去申請、複製、', 'apply, copy,'],
        ['貼回來按儲存，', 'paste it in and save,'],
        ['最後按「立即重新啟動」。', 'then click Restart Now.'],
      ),
    ],
  },
  {
    id: 'S05',
    label: '① Cesium：平面 vs 3D 地形',
    hint: EOX,
    sentences: [
      s(
        ['先看 Cesium：沒申請，地圖是平的；', 'Cesium first: without it, the map is flat.'],
        ['有申請，山和坡都立體起來，', 'With it, mountains and slopes stand up,'],
        ['一看就知道大家正在爬坡！', 'so you can see everyone climbing!'],
      ),
    ],
  },
  {
    id: 'S06',
    label: 'Cesium 怎麼申請',
    hint: 'ion.cesium.com',
    sentences: [
      s(
        ['Cesium 免費註冊、不用綁卡，', 'Cesium is free to join, no card needed.'],
        ['到 Access Tokens 複製這串金鑰就好。', 'Just copy the token from Access Tokens.'],
      ),
    ],
  },
  {
    id: 'S07',
    label: '② Google：衛星照片 vs 3D 實景',
    hint: EOX,
    sentences: [
      s(
        ['Google 金鑰會讓地圖出現', 'A Google key gives the map'],
        ['像真的一樣的 3D 實景建築，', 'lifelike 3D buildings,'],
        ['看轉播就像坐直升機飛在空中！', 'like watching the ride from a helicopter!'],
      ),
    ],
  },
  {
    id: 'S08',
    label: 'Google 怎麼申請',
    hint: '需要綁定帳單',
    sentences: [
      s(
        ['Google 要先綁帳單、', 'Google needs a billing account first.'],
        ['開啟 Map Tiles API 建立金鑰，', 'Enable Map Tiles API and create a key,'],
        ['記得限制只能給自己的網址用喔！', 'and restrict it to your own site!'],
      ),
    ],
  },
  {
    id: 'S09',
    label: '③ 氣象署：預報 vs 測站即時',
    hint: '觀戰室天氣面板',
    sentences: [
      s(
        ['氣象署：沒申請只有天氣預報；', 'Weather: without it, you only get forecasts.'],
        ['有申請會多出路線旁邊測站的', 'With it, stations along the route add'],
        ['即時溫度、風和雨！', 'live temperature, wind and rain!'],
      ),
    ],
  },
  {
    id: 'S10',
    label: '氣象署怎麼申請',
    hint: 'opendata.cwa.gov.tw',
    sentences: [
      s(
        ['到氣象資料開放平臺免費註冊會員，', 'Join the CWA open data site for free,'],
        ['按一下就能取得授權碼。', 'then get your API key in one click.'],
      ),
    ],
  },
  {
    id: 'S11',
    label: '④ TDX：公路攝影機 vs 市區路口',
    hint: '示範路線：大稻埕 → 淡水',
    sentences: [
      s(
        ['TDX：沒申請只有國道和省道攝影機；', 'TDX: without it, only highway cameras.'],
        ['有申請會多了市區路口攝影機和沿線車流。', 'With it, you add city cameras and live traffic.'],
      ),
      s(['系統還會自動保護免費額度。', 'The app also protects your free quota.']),
    ],
  },
  {
    id: 'S12',
    label: 'TDX 怎麼申請',
    hint: 'tdx.transportdata.tw',
    sentences: [
      s(
        ['TDX 免費註冊後會拿到兩串字：', 'A free TDX account gives you two values:'],
        ['用戶 ID 和密鑰，', 'a Client ID and a Client Secret.'],
        ['設定頁兩格都要貼進去。', 'Paste both into Settings.'],
      ),
    ],
  },
  {
    id: 'S13',
    label: '⑤ Strava：自己畫 vs 一鍵匯入',
    hint: '匯入需要 Strava 訂閱',
    sentences: [
      s(
        ['Strava：沒申請也能自己畫路線', 'Strava: without it, you can still draw routes'],
        ['或上傳 GPX；', 'or upload a GPX file.'],
        ['有申請就能一鍵匯入，', 'With it, you import in one click,'],
        ['不過要有 Strava 訂閱才能下載路線。', 'but downloading needs a Strava subscription.'],
      ),
    ],
  },
  {
    id: 'S14',
    label: 'Strava 怎麼申請',
    hint: 'strava.com/settings/api',
    sentences: [
      s(
        ['Strava 的 API 設定頁先建立應用程式，', 'On Strava’s API settings page, create an app.'],
        ['回呼網域照匯入頁寫的填，', 'Set the callback domain shown on the import page,'],
        ['再複製 ID 和密鑰。', 'then copy the ID and secret.'],
      ),
    ],
  },
  {
    id: 'S15',
    label: '貼回來、儲存',
    hint: '畫面上是示範用假金鑰',
    sentences: [
      s(
        ['貼進設定頁，按那張卡片的「儲存」，', 'Paste it into Settings and click Save on that card.'],
        ['之後只會顯示「已設定」。', 'After that, it only shows “Set”.'],
      ),
      s(['金鑰就像家裡鑰匙，千萬不要給別人！', 'A key is like your house key. Never share it!']),
      s(
        ['Garmin 已經上架了，', 'Our Garmin app is already in the store,'],
        ['商店網址不用填，預設連到官方頁面。', 'so leave the link blank to use the official page.'],
      ),
    ],
  },
  {
    id: 'S16',
    label: '立即重新啟動',
    hint: '重啟後要重新登入',
    sentences: [
      s(
        ['上面出現「已儲存，重新啟動後生效」，', 'At the top you’ll see “Saved, restart to apply”.'],
        ['按「立即重新啟動」，', 'Click Restart Now,'],
        ['幾秒後用主辦人密碼重新登入就生效了！', 'then sign back in with your host password!'],
      ),
    ],
  },
  {
    id: 'S17',
    label: '五把金鑰總整理',
    hint: '需要哪個再補哪個',
    sentences: [
      s(['需要哪個功能，再回來補哪一把金鑰就好。', 'Add each key only when you want that feature.']),
      s(
        ['下一支 V4，', 'Next, in V4,'],
        ['我們來畫路線、開第一場約騎！', 'we’ll draw a route and host your first ride!'],
      ),
    ],
  },
];

// ───────────────────────── 待補素材格 ─────────────────────────

/** 正規化座標 [x, y, w, h]（0–1，相對於素材格） */
export type NormRect = readonly [number, number, number, number];

export interface SlotDef {
  slotId: string;
  shot: ShotId;
  /** 畫面上的尺寸；交件素材建議兩倍像素 */
  width: number;
  height: number;
  /** with = 總管帶金鑰錄的「有申請」半邊；apply = 使用者提供的申請網站截圖 */
  kind: 'with' | 'apply';
  /**
   * 第幾個字幕開始（從 0 起）。with：開始講「有申請」的字幕；
   * apply：第一個紅框出現的字幕（各句出現哪些紅框寫在 Cards.tsx 的 APPLY）。
   */
  focusCue: number;
  /** 預設紅框；可用 <slotId>.json 的 focus 覆蓋 */
  focus: readonly NormRect[];
  /** 預設打碼區；apply 類一定要另附 <slotId>.json 確認過的 masks */
  masks: readonly NormRect[];
  provider: '總管' | '使用者';
  need: string;
  redact: string;
}

const COMPARE = { width: 900, height: 560, kind: 'with', provider: '總管', masks: [] } as const;
const APPLY = { width: 1240, height: 620, kind: 'apply', provider: '使用者' } as const;

export const SLOTS: readonly SlotDef[] = [
  { ...COMPARE, slotId: 'v3-s05-with', shot: 'S05', focusCue: 1, focus: [], need: 'Cesium ion 金鑰下的 3D 地形觀戰室，與左半邊同路線同鏡位', redact: '無（畫面不含金鑰）；保留地圖版權列' },
  { ...APPLY, slotId: 'v3-s06-cesium-apply', shot: 'S06', focusCue: 1, focus: [[0.68, 0.46, 0.2, 0.11]], masks: [[0.08, 0.02, 0.9, 0.11], [0.1, 0.46, 0.55, 0.11]], need: 'Cesium ion 的 Access Tokens 頁，看得到預設 token 的 Copy 按鈕', redact: '帳號、Email、token 全部打碼' },
  { ...COMPARE, slotId: 'v3-s07-with', shot: 'S07', focusCue: 0, focus: [], need: 'Google 3D 實景觀戰室（mp4，影片最多用 5 秒；保留 Google 標誌與 credit 行）', redact: '無；不可裁掉 Google 標誌與 credit' },
  { ...APPLY, slotId: 'v3-s08-google-apply', shot: 'S08', focusCue: 1, focus: [[0.06, 0.28, 0.42, 0.13], [0.06, 0.48, 0.42, 0.13], [0.06, 0.68, 0.7, 0.2]], masks: [[0.08, 0.02, 0.9, 0.11], [0.5, 0.48, 0.45, 0.13]], need: 'Google Cloud Console：啟用 Map Tiles API、建立 API 金鑰、網站限制（網域填 demo-mac.example.ts.net 與 localhost）', redact: '帳號、專案名稱與編號、API 金鑰、帳單資訊' },
  { ...COMPARE, slotId: 'v3-s09-with', shot: 'S09', focusCue: 1, focus: [], need: '同一天氣面板，有中央氣象署測站即時值', redact: '無' },
  { ...APPLY, slotId: 'v3-s10-cwa-apply', shot: 'S10', focusCue: 1, focus: [[0.55, 0.46, 0.24, 0.12]], masks: [[0.08, 0.02, 0.9, 0.11], [0.1, 0.46, 0.42, 0.12]], need: '氣象資料開放平臺「取得授權碼」頁', redact: '帳號、Email、授權碼' },
  { ...COMPARE, slotId: 'v3-s11-with', shot: 'S11', focusCue: 1, focus: [], need: '同一路線的沿線攝影機面板，有市區路口攝影機（TDX）', redact: '無' },
  { ...APPLY, slotId: 'v3-s12-tdx-apply', shot: 'S12', focusCue: 1, focus: [[0.08, 0.34, 0.62, 0.13], [0.08, 0.56, 0.62, 0.13]], masks: [[0.08, 0.02, 0.9, 0.11], [0.3, 0.34, 0.4, 0.13], [0.3, 0.56, 0.4, 0.13]], need: 'TDX 會員中心「API 金鑰」頁，看得到 Client Id 與 Client Secret 兩欄', redact: '帳號、Email、Client Id、Client Secret' },
  { ...COMPARE, slotId: 'v3-s13-with', shot: 'S13', focusCue: 2, focus: [], need: '路線頁有「從 Strava 匯入」按鈕（用假的 Strava 值就能錄，不需要真金鑰）', redact: '無' },
  { ...APPLY, slotId: 'v3-s14-strava-apply', shot: 'S14', focusCue: 1, focus: [[0.08, 0.64, 0.84, 0.13], [0.08, 0.28, 0.62, 0.13], [0.08, 0.46, 0.62, 0.13]], masks: [[0.08, 0.02, 0.9, 0.11], [0.3, 0.28, 0.4, 0.13], [0.3, 0.46, 0.4, 0.13]], need: 'strava.com/settings/api：Client ID、Client Secret、Authorization Callback Domain（填 demo-mac.example.ts.net，不含 https://）', redact: '帳號、大頭照、Client ID、Secret、任何 token' },
];

export const slotFor = (shot: string) => SLOTS.find((slot) => slot.shot === shot);

/** Google 實景畫面最長秒數（2026-12-05 決定） */
export const GOOGLE_MAX_SEC = 5;

export interface SlotAsset {
  /** publicDir 內的相對路徑 */
  file: string;
  video: boolean;
  /** 素材像素尺寸，紅框與打碼依此比例定位 */
  width: number;
  height: number;
  focus: readonly NormRect[];
  masks: readonly NormRect[];
}
