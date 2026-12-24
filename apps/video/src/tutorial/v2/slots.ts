import type { Rect } from '../common/Desktop.js';

/**
 * V2 待補真實畫面的素材格（Slot）定義。
 *
 * 使用方式：
 * 1. 將真實截圖或錄影命名為 `<slotId>.png` 或 `<slotId>.mp4`（亦支援 .jpg/.webp），
 *    放進 `apps/video/public/local-assets/tutorial/v2/slots/`。
 * 2. 不必改任何程式碼，執行單鏡重出指令即可自動以真實畫面取代示意畫面，並保留紅框標註。
 */
export type V2SlotId = 's03-github-releases' | 's06-first-run' | 's06-route-editor';

export interface V2SlotFocus {
  /** 在哪個 cue 索引（0-based）起亮起這個紅框 */
  fromCue: number;
  /** 到哪個 cue 索引（inclusive）為止 */
  toCue: number;
  /** 紅框座標，以 slot 邏輯尺寸 (width × height) 為基準：[x, y, w, h] */
  rect: Rect;
  /** 紅框旁的簡短標籤（選填） */
  label?: string;
}

export interface V2SlotSpec {
  slotId: V2SlotId;
  shotId: 'S03' | 'S06';
  /** 素材顯示框的標準邏輯尺寸（16:9 友善比例，符合 V2 內容區 1920×730 內框） */
  width: number;
  height: number;
  /** 該鏡基準秒數 */
  seconds: number;
  /** 紅框座標清單（依旁白 cue 出現） */
  focuses: readonly V2SlotFocus[];
  /** 需要什麼畫面（同時供待補清單與測試檢查） */
  description: string;
  /** 由誰提供 */
  provider: string;
  /** 要打碼什麼 */
  redact: string;
}

export interface V2SlotMedia {
  kind: 'image' | 'video';
  /** 相對於 Remotion publicDir 的靜態檔路徑，例如 `slots/s03-github-releases.png` */
  file: string;
}

export type V2SlotMap = Partial<Record<V2SlotId, V2SlotMedia>>;

/** 相對於 repo 根目錄的 slot 投放目錄 */
export const V2_SLOTS_REPO_REL_DIR = 'apps/video/public/local-assets/tutorial/v2/slots';

/** 每個待補 slot 的固定規格 */
export const V2_SLOTS: readonly V2SlotSpec[] = [
  {
    slotId: 's03-github-releases',
    shotId: 'S03',
    width: 1760,
    height: 616,
    seconds: 12,
    focuses: [
      {
        fromCue: 1,
        toCue: 1,
        rect: [56, 398, 1648, 82],
        label: '下載 arm64 .dmg 安裝包',
      },
      {
        fromCue: 2,
        toCue: 3,
        rect: [56, 480, 1648, 76],
        label: '比對 SHA256SUMS 校驗碼',
      },
    ],
    description: 'GitHub Releases 正式發佈頁截圖（須完整看得到 CycleEagleEye-<版本>-arm64.dmg 與 SHA256SUMS-<版本>.txt 兩列資產）。',
    provider: '使用者（發佈第一個正式 Release 後以乾淨無痕視窗截圖）',
    redact: '瀏覽器分頁、書籤列、個人 GitHub 頭像與帳號名稱（請用無痕模式未登入狀態截圖）',
  },
  {
    slotId: 's06-first-run',
    shotId: 'S06',
    width: 1760,
    height: 650,
    seconds: 14,
    focuses: [
      {
        fromCue: 0,
        toCue: 0,
        rect: [460, 76, 840, 474],
        label: '步驟 1：設定主辦人密碼',
      },
      {
        fromCue: 1,
        toCue: 1,
        rect: [28, 566, 1704, 64],
        label: '底部自動下載台灣路網進度列',
      },
    ],
    description: '新版 CycleEagleEye Mac 安裝包首次開啟視窗截圖或短片：顯示「步驟 1：設定主辦人密碼」表單，同時底部有藍色台灣路網下載進度列。',
    provider: '使用者（新版 .dmg 打包完成後，於乾淨 userData 首次開啟實拍）',
    redact: '桌面背景、個人帳號路徑、不可輸入真實常用密碼（密碼欄保持空或已遮蔽圓點）',
  },
  {
    slotId: 's06-route-editor',
    shotId: 'S06',
    width: 1760,
    height: 650,
    seconds: 14,
    focuses: [
      {
        fromCue: 2,
        toCue: 3,
        rect: [24, 118, 1138, 502],
        label: '下載完成！馬上就能畫路線',
      },
    ],
    description: '新版 CycleEagleEye 進入 2D 路線編輯器畫面截圖（頂端導覽列顯示 CycleEagleEye、右側已有規劃好的示範路線與距離／爬升）。',
    provider: '使用者或測試腳本（新版安裝包完成路網下載後截圖）',
    redact: '示範路線不可包含真實住家起終點；若右上角有對外網址須確保為 demo-mac.example.ts.net 或僅本機',
  },
] as const;

export function getV2SlotSpec(slotId: V2SlotId): V2SlotSpec {
  const found = V2_SLOTS.find((s) => s.slotId === slotId);
  if (!found) throw new Error(`Unknown V2 slotId: ${slotId}`);
  return found;
}
