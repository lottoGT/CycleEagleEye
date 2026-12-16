import type { DecisionNoulQuestion } from '../../apps/server/src/ai/decisions.js';

export type PresetName = 'generic' | 'map3d' | 'mobile';

export interface QuestionSpec {
  key: string;
  label: string;
  question: DecisionNoulQuestion;
}

const GENERIC_QUESTIONS: QuestionSpec[] = [
  {
    key: 'text_overlap',
    label: '文字重疊',
    question: {
      type: 'noul',
      instructions:
        '截圖中是否有非預期的文字互相重疊，或浮動面板／版權聲明／按鈕與其他文字或 UI 控制項重疊遮擋？',
      criteria: {
        true_description:
          '兩段文字疊在一起、地圖版權框（如 Cesium ion / OpenStreetMap）壓在面板或卡片文字上、按鈕互相重疊（例如縮放 + 鈕蓋住看全部按鈕），或任何元素意外遮住原本應該可讀的文字。',
        false_description:
          '文字與按鈕排列整齊清楚；彈出式對話框（modal）或半透明卡片正常覆蓋在背景地圖上方屬於正常的圖層遮罩，不算非預期文字重疊。',
      },
    },
  },
  {
    key: 'text_clipped',
    label: '文字裁切',
    question: {
      type: 'noul',
      instructions:
        '截圖中是否有文字因容器過窄／過矮而被容器邊框從字元中間切斷、垂直或水平溢出卡片框線，或重要標籤／按鈕文字因空間不足而被截半？',
      criteria: {
        true_description:
          '文字在字元中間被容器邊緣硬生生切斷、長字串衝出卡片框線外，或按鈕／標題／數據文字因容器空間不足被截半無法讀完。',
        false_description:
          '所有文字都完整容納在各自區塊與螢幕內，換行正常；設計好的單行省略號（...）、輸入框提示文字，或文字被「另一個浮動卡片或按鈕蓋住」的重疊遮擋，均不算文字裁切。',
      },
    },
  },
  {
    key: 'layout_broken',
    label: '版面破損',
    question: {
      type: 'noul',
      instructions:
        '整個畫面是否出現嚴重版面破損、全黑或全白空白畫面、元素嚴重錯位堆疊，或是全頁崩潰／WebGL 錯誤畫面？',
      criteria: {
        true_description:
          '整個畫面全黑、全白空白、只剩程式錯誤堆疊（如 RuntimeError / WebGL context lost / 整頁 404），或版面完全錯位崩壞無法使用。',
        false_description:
          '整體介面排版完整正常；卡片或面板內顯示正常的業務降級或狀態提示（例如「無地形模式」、「CCTV 回應錯誤 (HTTP 404)」、「即時事件暫時無法取得 (HTTP 503)」、「還沒有聊天訊息」）屬於正常的介面提示，不算版面破損。',
      },
    },
  },
  {
    key: 'secret_leaked',
    label: '機敏外洩',
    question: {
      type: 'noul',
      instructions:
        `截圖畫面上是否看得到不應外洩的真實或測試用金鑰／權杖字串、Email、個人電腦本地路徑（如 ${'/' + 'Users/...'} 或 C:\\Users\\...），或私人內網／測試網址？`,
      criteria: {
        true_description:
          `畫面出現 API Key（如 AIza...、sk-...、ghp_...、Bearer token）、JWT、個人電子郵件、包含使用者名稱的本機路徑（如 ${'/' + 'Users/someone/...'}）、私人 Tailscale（*.ts.net）或本機測試位址（127.0.0.1、localhost）連結。`,
        false_description:
          '畫面上只有公開的資料來源聲明或官方網站網址（如 https://data.gov.tw/license、https://cloudless.eox.at、openstreetmap.org、cesium.com、168.thb.gov.tw、remotion.dev/license）、系統暫存目錄 /tmp/...，或一般車手暱稱與騎乘數據。',
      },
    },
  },
];

const MAP3D_EXTRA_QUESTIONS: QuestionSpec[] = [
  {
    key: 'floating_geometry',
    label: '路線浮空',
    question: {
      type: 'noul',
      instructions:
        '3D 地圖或場景中的路線線條、管制路段或標記是否明顯漂浮在半空中而沒有貼合地表？',
      criteria: {
        true_description:
          '路線線條或管制色帶與地面之間有明顯懸空落差或漂浮陰影，看起來浮在空中沒有貼地；立在位置上方的車手名牌或事件旗標氣泡屬於正常標記，不算浮空。',
        false_description:
          '路線與管制色帶緊貼地面／道路繪製，或畫面是平面 2D 地圖／手繪地面道路，沒有異常浮空現象。',
      },
    },
  },
  {
    key: 'map_not_loaded',
    label: '地圖未載入',
    question: {
      type: 'noul',
      instructions:
        '畫面中的地圖區域是否沒有載入底圖，呈現整片單一純色、載入中轉圈圈或只有空白網格？',
      criteria: {
        true_description:
          '地圖視窗是大片空白、單調純灰／純藍／純黑底色或網格線，完全看不到地形、道路或衛星／OSM 底圖圖磚。',
        false_description:
          '地圖底圖已正常顯示道路、綠地、地形或 3D 場景；開啟「無地形模式」僅代表地表平坦無起伏，但底圖道路與地貌有載入即屬正常。',
      },
    },
  },
  {
    key: 'legend_missing',
    label: '圖例缺漏',
    question: {
      type: 'noul',
      instructions:
        '當畫面顯示含多種顏色路線、道路管制或即時車流狀態的地圖時，是否完全缺少對應的圖例（legend）或圖例按鈕入口？',
      criteria: {
        true_description:
          '地圖上有紅、黃、綠、紫等多色分段或事件圖示需要解讀，但畫面上找不到任何圖例卡片、說明標籤或可點擊展開的「圖例」按鈕。',
        false_description:
          '畫面有顯示圖例卡片、已收合的「圖例」按鈕、清楚的文字說明，或該畫面本身只是單純單色路線／手繪風景預覽，不需要額外圖例。',
      },
    },
  },
];

const MOBILE_EXTRA_QUESTIONS: QuestionSpec[] = [
  {
    key: 'horizontal_overflow',
    label: '超出寬度',
    question: {
      type: 'noul',
      instructions:
        '在手機直式畫面中，是否有卡片、按鈕、文字或橫幅超出螢幕左右邊界而被截斷或造成水平溢出？',
      criteria: {
        true_description:
          '按鈕、文字框、卡片或工具列明顯突出手機螢幕右側或左側邊界，看起來被螢幕邊緣切掉或需要左右橫移。',
        false_description:
          '所有卡片、按鈕與文字都恰當容納在手機螢幕寬度內，左右邊距整齊。',
      },
    },
  },
  {
    key: 'tiny_or_blocked_target',
    label: '按鈕過小或被擋',
    question: {
      type: 'noul',
      instructions:
        '手機畫面中的按鈕或可點擊控制項是否過小、過擠，或是被其他浮動元素／面板／版權條擋住一部分而難以點擊？',
      criteria: {
        true_description:
          '按鈕小到幾乎無法用手指點擊，或有按鈕被另一個按鈕、浮動面板或版權文字壓住（例如「看全部」按鈕被「+」縮放鈕蓋住）。',
        false_description:
          '所有可點擊按鈕尺寸足夠、間距清楚，沒有被其他元素重疊遮擋（彈出式對話框打開時覆蓋背景底層按鈕屬於正常情況）。',
      },
    },
  },
];

export const PRESETS: Record<PresetName, QuestionSpec[]> = {
  generic: GENERIC_QUESTIONS,
  map3d: [...GENERIC_QUESTIONS, ...MAP3D_EXTRA_QUESTIONS],
  mobile: [...GENERIC_QUESTIONS, ...MOBILE_EXTRA_QUESTIONS],
};

export function isPresetName(value: string): value is PresetName {
  return value === 'generic' || value === 'map3d' || value === 'mobile';
}

export function getPresetQuestions(preset: PresetName): QuestionSpec[] {
  return PRESETS[preset];
}

export function buildDecisionQuestionsMap(preset: PresetName): Record<string, DecisionNoulQuestion> {
  const out: Record<string, DecisionNoulQuestion> = {};
  for (const spec of PRESETS[preset]) {
    out[spec.key] = spec.question;
  }
  return out;
}
