/**
 * 團騎紀念片手繪風模板（recap-painted / recap-personal）常數集中管理。
 * 共用契約常數（影片尺寸、fps、地名大字、個人照片上限與停格時間）由 @cgel/shared 匯入。
 */
import {
  RECAP_BOARD_MAX_ENTRIES,
  RECAP_GROUP_POWER_WINDOWS_S,
  RECAP_PERSONAL_PHOTOS_MAX,
  RECAP_PHOTO_PAUSE_MS,
  RECAP_PLACE_TITLE_MIN_GAP_MS,
  RECAP_PLACE_TITLE_MS,
  RECAP_VIDEO_FPS,
  RECAP_VIDEO_HEIGHT,
  RECAP_VIDEO_WIDTH,
} from '@cgel/shared';
import { RIDE_DURATION_MAX_MS, RIDE_DURATION_MIN_MS, RIDE_FORMULA_BASE_MS, RIDE_FORMULA_PER_100KM_MS } from '../shared/rideDuration.js';

export {
  RECAP_BOARD_MAX_ENTRIES,
  RECAP_GROUP_POWER_WINDOWS_S,
  RECAP_PERSONAL_PHOTOS_MAX,
  RECAP_PHOTO_PAUSE_MS,
  RECAP_PLACE_TITLE_MIN_GAP_MS,
  RECAP_PLACE_TITLE_MS,
  RECAP_VIDEO_FPS,
  RECAP_VIDEO_HEIGHT,
  RECAP_VIDEO_WIDTH,
};

/** Composition IDs（供 RemotionRoot 與渲染腳本共用，維持不變） */
export const COMPOSITION_RECAP_PAINTED = 'recap-painted';
export const COMPOSITION_RECAP_PERSONAL = 'recap-personal';

// ───────────────────────── 分鏡長度常數（單位：毫秒） ─────────────────────────

/** 1. 片頭高空穿雲墜落至起點（規格 5–6 秒） */
export const PAINTED_INTRO_MS = 5500;

/** 2. 手繪版騎乘段片長公式常數，見 shared/rideDuration.ts */
export const PAINTED_RIDE_FORMULA_BASE_MS = RIDE_FORMULA_BASE_MS;
export const PAINTED_RIDE_FORMULA_PER_100KM_MS = RIDE_FORMULA_PER_100KM_MS;
export const PAINTED_RIDE_DURATION_MIN_MS = RIDE_DURATION_MIN_MS;
export const PAINTED_RIDE_DURATION_MAX_MS = RIDE_DURATION_MAX_MS;

/** 依內容調整時間流速的區間權重上下限（越大 = 該處放越慢、分到越多影片時間） */
export const PAINTED_TIME_WARP_MIN_WEIGHT = 0.45;
export const PAINTED_TIME_WARP_MAX_WEIGHT = 3.8;

// ───────────────────────── 出發裁剪、靜止剪除與紅燈平滑常數 ─────────────────────────

/** 同批出發容許時間差（毫秒）：在此視窗內起騎的車友於開場一起呈現，更晚出發者於起騎時才淡入 */
export const PAINTED_CO_DEPARTURE_TOLERANCE_MS = 18_000;
/** 晚出發或暫停恢復車手的柔和淡入視窗（活動毫秒） */
export const PAINTED_RIDER_FADEIN_ACT_MS = 8_000;
/** 判定集團靜止的速度門檻（km/h） */
export const PAINTED_STOP_SPEED_KMH = 2.2;
/** 全體（或領騎人集團）連續靜止達此時間視為集合／超商／終點前大停等，直接從時間軸剪除（毫秒） */
export const PAINTED_FULL_STOP_CUT_MIN_MS = 50_000;
/** 主集團連續靜止達此時間但未滿剪除門檻視為紅燈短暫停等，壓縮時間並平滑滑過（毫秒） */
export const PAINTED_SHORT_PAUSE_MIN_MS = 6_000;
/** 紅燈短暫停等的時間流速權重（越小帶過越快） */
export const PAINTED_SHORT_PAUSE_WEIGHT = 0.16;
/** 截斷車友在 trackEndsAt 前保留的安全淡出邊界（毫秒） */
export const PAINTED_RIDER_FADEOUT_MS = 1000;
/** 3D 渲染時對車手里程與朝向做的對稱高斯平滑半寬（影片毫秒），讓紅燈停等平滑滑過、髮夾彎不抖 */
export const PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS = 600;
/** 車手模型朝向的平滑半寬（影片毫秒，比位置寬） */
export const PAINTED_VIDEO_HEADING_SMOOTH_HALF_MS = 1500;
/** 沒有 GPS 的照片以拍攝時間對齊活動時間軸時，允許超出活動首尾的緩衝（毫秒） */
export const PAINTED_PHOTO_TIME_BUFFER_MS = 15 * 60_000;

/** 5. 接近終點：從單人背影慢慢升空至高空拍入全部未截斷車友（長度的下限；實際長度見 shared/rideDuration.ts 的 computeAscendDurationMs） */
export const PAINTED_ASCEND_MS = 4500;

/** 6. 終點慶祝：煙火、彩帶與「完成挑戰」 */
export const PAINTED_FINISH_MS = 4500;

/** 7. 排行榜各卡片長度 */
export const PAINTED_BOARD_KOM_MS = 3800;
export const PAINTED_BOARD_POWER_MS = 4500;
export const PAINTED_BOARD_ENDURANCE_MS = 3800;

/** 8. 片尾（CycleEagleEye 與 attributions） */
export const PAINTED_OUTRO_MS = 3500;

/** 騎乘段進度佔整場活動真實時間的比例（剩餘比例在接近終點升空段推進至終點） */
export const PAINTED_RIDE_PROGRESS_RATIO = 0.9;

// ───────────────────────── 鏡頭臨界阻尼平滑、地形淨空與重投影常數 ─────────────────────────

/** 鏡頭距離正下方與鄰近地形的最小垂直安全淨空（公尺） */
export const PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M = 5.0;
/** 鏡頭距離路旁植被／局部障礙頂部的最小淨空（公尺） */
export const PAINTED_CAMERA_MIN_OBSTACLE_CLEARANCE_M = 3.2;
/** 鏡頭到車手視線（LOS）取樣時高於地形／路肩草叢的安全裕度（公尺） */
export const PAINTED_CAMERA_LOS_MARGIN_M = 1.15;

// ───────────────────────── 遠山與山名常數 ─────────────────────────

/** 山峰（peak）作為地名大字時的預設優先序（介於 township ~10–15 與 landmark ~22–40 之間） */
export const PAINTED_PEAK_PLACE_PRIORITY = 18;
/** 判定山峰是否位在鏡頭朝向附近的最大水平視角半錐（度） */
export const PAINTED_PEAK_VIEW_CONE_DEG = 48;

// ───────────────────────── 車手頭上標籤與坡度進度條常數 ─────────────────────────

/** 車手即時功率平滑視窗（毫秒，預設 3 秒，避免數字劇烈跳動） */
export const PAINTED_POWER_SMOOTH_WINDOW_MS = 3000;
/** 坡度進度條當下坡度計算半窗（公尺，第一名位置前後各約 200 m） */
export const PAINTED_GRADE_HALF_WINDOW_M = 200;
/** 車手頭頂標籤在 3D 世界座標中的垂直偏移（公尺，對齊 2.35x 縮放後的頭盔上方） */
export const PAINTED_RIDER_LABEL_HEAD_OFFSET_M = 4.65;
/** 車手頭上標籤隨距離淡出的起迄距離（公尺；配合 3D 地圖版 34° 俯角與長途鏡高） */
export const PAINTED_RIDER_LABEL_FADE_START_M = 700;
export const PAINTED_RIDER_LABEL_FADE_END_M = 1100;
/** 空拍鏡頭離車手 80–420 m：車手模型依鏡頭距離放大（距離 ÷ 參考距離，上下限），畫面上才看得清楚；標籤高度一起放大 */
export const PAINTED_RIDER_SCALE_REF_DIST_M = 110;
export const PAINTED_RIDER_SCALE_MAX = 4.2;
export function paintedRiderDistanceScale(camDistM: number): number {
  return Math.max(1, Math.min(PAINTED_RIDER_SCALE_MAX, camDistM / PAINTED_RIDER_SCALE_REF_DIST_M));
}

// ───────────────────────── 路面與車手位置安全常數 ─────────────────────────

/** 道路柏油面半寬（公尺，與路肩羽化分開計算） */
export const PAINTED_ROAD_HALF_WIDTH_M = 4.4;
/** 路肩羽化寬度（公尺） */
export const PAINTED_ROAD_VERGE_WIDTH_M = 1.1;
/** 柏油可視安全半寬（公尺）：確保車手與車輪視覺上完全在路面內、絕不踩進草地 */
export const PAINTED_ROAD_SAFE_HALF_WIDTH_M = 3.0;
/** 車手相對於路線中心線的最大橫向偏移（公尺） */
export const PAINTED_MAX_RIDER_LATERAL_OFFSET_M = 1.35;
/** 路面高於地形網格的固定抬升（公尺） */
export const PAINTED_ROAD_ELEVATION_OFFSET_M = 0.44;
/** 路線與車手共用的 Catmull-Rom 切向採樣半窗（公尺），確保車手與道路中心完全一致 */
export const PAINTED_ROUTE_TANGENT_WINDOW_M = 10;
/** 高海拔林線門檻（公尺）：超過此海拔不放闊葉大樹與一般公寓，改放高山玉山箭竹草坡與低矮灌叢 */
export const PAINTED_ALPINE_ELEVATION_M = 2800;

// ───────────────────────── 字型設定（僅用系統內建字型） ─────────────────────────

/** 手寫／書法溫度字型堆疊（macOS 系統內建：行楷、楷體、標楷、翩翩體、宋體） */
export const FONT_CALLIGRAPHY =
  "'Xingkai TC', 'Kaiti TC', 'BiauKaiTC', 'HanziPen TC', 'Hannotate TC', 'Songti TC', 'YuMincho', serif";

/** 溫潤正文與數字字型堆疊 */
export const FONT_SANS =
  "'PingFang TC', -apple-system, BlinkMacSystemFont, 'Hiragino Sans GB', 'Heiti TC', sans-serif";

/** 優雅襯線標題字型堆疊 */
export const FONT_SERIF =
  "'Songti TC', 'Kaiti TC', 'Hiragino Mincho ProN', 'YuMincho', Georgia, serif";
