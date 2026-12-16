/**
 * 教學影片的劇本資料型別。每支影片是一份 `TutorialScript`，每個鏡頭是一個 `ShotSpec`。
 * 秒數不寫死：由旁白音檔長度（`NarrationManifest`）加前後留白決定，沒有音檔時用字數估算。
 */

/** 素材比例座標（0–1，以素材或畫面的寬高為 1） */
export interface RelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 一句字幕：上中文、下英文。中文一句只放一行（≤ 20 字）。 */
export interface SubtitleLine {
  zh: string;
  en: string;
}

/** Ken Burns 推移的一個關鍵畫面：以素材比例表示可視範圍中心與放大倍率 */
export interface KenBurnsKey {
  /** 可視中心 x（0–1） */
  cx: number;
  /** 可視中心 y（0–1） */
  cy: number;
  /** 放大倍率，1 = 整張素材塞滿畫面 */
  zoom: number;
}

export type AnnotationColor = 'red' | 'blue' | 'green' | 'amber';

/** 截圖或錄影上的標註，座標以素材比例表示，出現時間以鏡頭進度（0–1）表示 */
export type Annotation =
  | { kind: 'box'; rect: RelRect; color?: AnnotationColor; at: number; until?: number }
  | {
      kind: 'arrow';
      /** 箭頭尾端（素材比例） */
      from: { x: number; y: number };
      /** 箭頭尖端（素材比例） */
      to: { x: number; y: number };
      color?: AnnotationColor;
      at: number;
      until?: number;
    }
  | {
      kind: 'label';
      x: number;
      y: number;
      text: string;
      color?: AnnotationColor;
      at: number;
      until?: number;
    };

/** 片尾目錄的一個入口 */
export interface CatalogEntry {
  code: string;
  title: string;
  titleEn: string;
  audience: 'host' | 'rider';
}

export interface PrivacyCardSpec {
  icon: 'clock' | 'home' | 'heart';
  title: string;
  titleEn: string;
  detail: string;
}

export interface RoleCardSpec {
  role: 'host' | 'rider' | 'spectator';
  title: string;
  titleEn: string;
  detail: string;
}

/**
 * 外部影片片段（另外生成的精緻火柴人動畫等），放在 `clips/<鏡號>.mp4`。
 * 片段不夠長時停在最後一格；檔案不存在時顯示佔位。
 */
export interface ClipSpec {
  /** 相對於 `public/local-assets/tutorial/`，例如 `clips/S01.mp4` */
  src: string;
  /** 檔案不存在時佔位框上寫的說明（「待生成：…」） */
  pending: string;
  /** 從片段第幾秒開始播（預設 0） */
  trimStartSec?: number;
  /** 最多播幾秒（預設播到片段結尾） */
  lengthSec?: number;
  /** 片段在畫面上的位置（畫面比例，預設整個畫面）；比例不同時 cover 裁切 */
  rect?: RelRect;
  /** 片段沒蓋到的區域的背景 */
  background?: string;
  /** 片段缺少時 fallback 怎麼放進片段區域：contain＝以 1920×1080 版面等比縮小（預設）、fill＝直接用區域大小畫 */
  fallbackFit?: 'contain' | 'fill';
  /** 疊在片段上或旁邊的裝置畫面 */
  overlays?: DeviceOverlaySpec[];
}

/** 鏡頭內的時間點：第幾句旁白開始後再過幾秒（沒有 line 就從鏡頭開始算） */
export interface Cue {
  line?: number;
  delaySec?: number;
}

export type OverlayDevice = 'phone' | 'karoo' | 'garmin' | 'card';

/** 裝置內的示意畫面（沒有截圖時用，或疊在截圖上） */
export type MockScreen =
  /** 通訊軟體：從 typeAt 開始一個字一個字打，sendAt 送出 */
  | { kind: 'typing'; title: string; earlier: { from: string; text: string }[]; text: string; typeAt: Cue; sendAt: Cue }
  /** 截圖上方滑下來的通知 */
  | { kind: 'toast'; title: string; text: string; at: Cue }
  /** 車錶資料頁＋聊天欄位，可選一鍵回覆 */
  | { kind: 'bike-computer'; model: 'karoo' | 'garmin'; message: string; at: Cue; reply?: { text: string; at: Cue } };

/** 裝置畫面疊層：位置、大小、進場動畫、圓角遮罩、陰影可設定 */
export interface DeviceOverlaySpec {
  device: OverlayDevice;
  /** 左上角（畫面比例） */
  x: number;
  y: number;
  /** 螢幕寬度（畫面寬度比例）；高度依裝置比例，`card` 用 aspect */
  w: number;
  /** `card` 的寬高比（寬 / 高），預設 16:9 */
  aspect?: number;
  /** 裝置內的截圖或錄影（相對於 tutorial 素材資料夾；.mp4/.webm/.mov 當錄影） */
  src?: string;
  /** 截圖缺少時的說明 */
  pending?: string;
  /** 示意畫面：截圖缺少時頂替（標「示意」）；toast 會一直疊在截圖上 */
  mock?: MockScreen;
  /** 裝置下方的說明標籤 */
  label?: string;
  labelColor?: AnnotationColor;
  enter?: Cue & { from?: 'left' | 'right' | 'top' | 'bottom' | 'fade' | 'zoom'; durationSec?: number };
  exit?: Cue;
  /** 這段時間放大並發光（例如輪到它回話） */
  highlight?: { from: Cue; to?: Cue };
  /** 圓角（px，只用在 card），預設 24 */
  radius?: number;
  /** 陰影，預設 true */
  shadow?: boolean;
}

/** 鏡頭畫面。`scene` 是為特定鏡頭寫的動畫（火柴人等），以 id 對應到元件。 */
export type ShotVisual =
  | {
      kind: 'clip';
      clip: ClipSpec;
      /** 片段還沒到位時改畫這個（例如 SVG 火柴人版）；不給就畫灰色佔位框 */
      fallback?: Exclude<ShotVisual, { kind: 'clip' }>;
    }
  | {
      kind: 'screen';
      /** 素材路徑，相對於 `public/local-assets/tutorial/` */
      src: string;
      /** 素材缺少時佔位框上寫的說明（「待錄：…」） */
      pending: string;
      /** 素材寬高比（寬 / 高），佔位框與座標換算用 */
      aspect: number;
      from: KenBurnsKey;
      to: KenBurnsKey;
      annotations?: Annotation[];
      /** 疊在畫面中央的大標題（S02 這種亮相鏡頭） */
      title?: { text: string; sub: string; until: number };
      /** 燒入的版權標示 */
      copyright?: string;
    }
  | { kind: 'scene'; scene: TutorialSceneId }
  | { kind: 'roles'; heading: string; headingEn: string; roles: RoleCardSpec[] }
  | { kind: 'privacy'; heading: string; headingEn: string; cards: PrivacyCardSpec[] }
  | { kind: 'catalog'; heading: string; headingEn: string; entries: CatalogEntry[] }
  | { kind: 'chapter'; index: string; title: string; titleEn: string }
  | { kind: 'title'; title: string; sub: string };

/** 為特定鏡頭寫的動畫元件 id（對應 `scenes/index.tsx`） */
export type TutorialSceneId = 'v1-s01-split' | 'stick-riding-phone' | 'riding' | 'family' | 'broadcast' | 'spectator' | 'traffic-preview' | 'chat' | 'devices' | 'ride-roles';

export interface ShotSpec {
  /** 鏡號，例如 `S05b` */
  id: string;
  /** 給人看的鏡頭說明 */
  label: string;
  visual: ShotVisual;
  /** 旁白依句拆開；TTS 依序唸完，字幕逐句顯示 */
  lines: SubtitleLine[];
  /** 動畫需要的最短秒數（旁白很短時不要讓鏡頭太趕） */
  minSeconds?: number;
}

export interface TutorialScript {
  /** 影片代號，例如 `v1`；同時是素材子資料夾名稱 */
  id: string;
  title: string;
  shots: ShotSpec[];
}

/** `tutorial-tts.ts` 寫出的旁白清單（`<影片代號>/narration.json`） */
export interface NarrationManifest {
  videoId: string;
  voice: string;
  rate: number;
  shots: Record<string, NarrationShot>;
}

export interface NarrationShot {
  /** 相對於 `public/local-assets/tutorial/` 的音檔路徑 */
  file: string;
  /** 產生音檔時的唸稿雜湊；劇本改過就不吻合，模板會退回估算時間並不播舊音檔 */
  textHash: string;
  durationSec: number;
  /** 每一句在音檔內的起訖秒數 */
  lines: { startSec: number; endSec: number }[];
}

/** 渲染前檢查出來的素材狀態（calculateMetadata 或渲染腳本填入） */
export interface TutorialAssetState {
  narration: NarrationManifest | null;
  /** 存在的素材路徑（相對於 `public/local-assets/tutorial/`） */
  available: string[];
  /** 外部影片片段的長度（秒），key 是素材路徑；讀不到長度的不列 */
  clipDurations: Record<string, number>;
}
