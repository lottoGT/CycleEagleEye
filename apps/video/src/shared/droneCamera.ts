/**
 * 紀念影片的空拍機鏡頭（純函式，逐格）。手繪版與 3D 地圖版共用這一份，沒有第二套鏡頭邏輯。
 *
 * 騎乘段（ride）的鏡頭規則（T-29-11，使用者回饋；T-30-01 第二輪調整）：
 * 1. **朝向看「前方一段距離」的大方向**：從追蹤對象目前位置指向路線上前方的點（依里程，不是直線距離）。
 *    前看距離依「影片速度」決定：約影片 2 秒內會騎到的里程，夾在 300 m–1.5 km（影片放得慢就看近一點）。
 *    這個方位在影片時間上強平滑，角速度平常 ≤ 8°/s；誤差超過 10° 起上限逐步放寬、≥ 30° 時到 30°/s（有加減速，不突跳），
 *    讓過彎之後長直路上的前進方向很快回到畫面上方。密集髮夾彎時，前方方位來回擺盪，平滑後幾乎不動。
 * 2. **位置在車手後方、朝向的反方向，俯角約 45 度**（地形與速度可在 35–55 度間微調）：
 *    車手在畫面下方約 1/3、畫面上方是車手前進的方向，看得到前方一段路。
 * 3. **高速段拉遠不轉快**：鏡高隨影片裡每秒前進的公尺數升高，車手永遠在鏡頭正前方的同一條線上，不會出框。
 *    T-30-01：鏡高再依「被跟拍對象附近的隊友」拉高，讓距離 ≤ 300 m 的車手都落在安全框內（見 `fitMinHeight`）。
 * 4. **地形淨空沿用 T-29-07 的視線淨空**，但提前預判（往後看 1.5 秒內會被擋的最大抬升量），再用彈簧過渡，
 *    被擋時是緩緩抬高，不會突然跳。
 * 5. **車手不抖**：鏡頭錨點就是畫面上畫出來的那位車手的位置（同一條平滑軌跡，見 sceneAdapter 的
 *    `evaluateSceneRidersAtVideoMs`），不再用另一套平滑，所以車手相對鏡頭不會晃；換追蹤對象時錨點用彈簧接過去。
 *
 * 片頭（intro）、終點慶祝（finish）也在這裡，兩個模板只有鏡高等預設值不同。
 * 接近終點（ascend）段與騎乘段是同一條跟拍：跟到被跟拍對象抵達終點，finish 段才平滑升高拉遠
 *（T-30-01：舊版在 ascend 把鏡頭目標滑向「最終位置」，車手還在路上就被丟出畫面）。
 */
import { PAINTED_ROAD_ELEVATION_OFFSET_M, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '../painted/constants.js';
import { evaluateSceneRidersAtVideoMs, type AdaptedPaintedScene, type PaintedRiderState } from '../painted/sceneAdapter.js';
import type { PaintedSegmentKind, PaintedTimeline } from '../painted/types.js';
import { GROUP_CLUSTER_GAP_M, groupRidersByDistance, wrapAngleRad } from '../toon/cameraDirector.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import {
  buildLocalRoadCorridorXZ,
  reprojectTargetAfterTerrainClamp,
  stepCriticallyDamped,
  unblockCameraLineOfSight,
} from './cameraClearance.js';
import {
  BOARD_MAX_ROWS,
  FINISH_BANNER_RECT,
  hudRects,
  inflateRect,
  rectsOverlap,
  riderLabelRect,
  RIDER_LABEL_HEADROOM_MATE_PX,
  RIDER_LABEL_HEADROOM_SUBJECT_PX,
  type Rect,
} from './hudLayout.js';
import { decimateTrackPoints, overviewTarget, overviewWeight, planFinishZoom } from './overviewCamera.js';
import { selectGlowSubject, type SubjectChoice } from './subject.js';

// ───────────────────────── 常數 ─────────────────────────

/** 朝向參考點（沒有速度資料時的預設）：追蹤對象前方這麼多公尺（依里程） */
export const DRONE_LOOKAHEAD_M = 1000;
/** 前看距離 = 影片速度 × 這麼多秒（預設舊函式相容用），再夾在下面兩個值之間（公尺） */
export const DRONE_LOOKAHEAD_SECONDS = 2;
export const DRONE_LOOKAHEAD_MIN_M = 300;
export const DRONE_LOOKAHEAD_MAX_M = 1500;
/** 朝向參考弦向量（影片時間，T-20261207-05）：前瞻 3.5 秒、後顧 1.5 秒，倍速越高弦長自然越長 */
export const DRONE_LOOKAHEAD_VIDEO_S = 3.5;
export const DRONE_LOOKBACK_VIDEO_S = 1.5;
/** 朝向追目標的一階增益（1/s）：較緩的追蹤時間常數，起步與停止平滑 */
export const DRONE_YAW_OMEGA = 0.55;
/** 朝向每秒最大轉角（度）：平常 */
export const DRONE_MAX_YAW_RATE_DEG = 6;
/** 誤差大時（目標與目前朝向差 ≥ FULL）放寬到這個角速度；誤差在 FROM–FULL 之間平滑過渡 */
export const DRONE_BOOST_YAW_RATE_DEG = 20;
export const DRONE_BOOST_ERR_FROM_DEG = 10;
export const DRONE_BOOST_ERR_FULL_DEG = 30;
/** 朝向死區的最小／最大半角（度）：依鏡高（鏡頭遠近）線性平方根放大，遠景時幾乎不轉 */
export const DRONE_YAW_DEADZONE_MIN_DEG = 12;
export const DRONE_YAW_DEADZONE_MAX_DEG = 28;
/** 預設未指定鏡高時的朝向死區半角（度） */
export const DRONE_YAW_DEFAULT_DEADZONE_DEG = 16;
/** 開始轉向後，回到目標附近這麼多度以內就重新鎖定（遲滯，避免在邊界來回抖動） */
export const DRONE_YAW_EXIT_DEADZONE_DEG = 3;
/** 連續超出死區的累積角度·秒門檻（度·秒）：短暫小彎不觸發，持續大方向改變才轉 */
export const DRONE_YAW_TRIGGER_DEG_SEC = 16;
/**
 * 原始方位先做的時間低通（秒，對單位向量做指數平滑）：髮夾彎時前方方位每隔一兩秒就大幅擺盪，
 * 低通把它平均掉（平均向量幾乎為零時保持原朝向）；持續的偏移（過彎後的直路）幾乎不受影響。
 */
export const DRONE_YAW_TARGET_TAU_S = 1.4;
/** 朝向角加速度上限（度/秒²）：起轉與停轉都有加減速，不突跳 */
export const DRONE_YAW_MAX_ACCEL_DEG = 14;
/** 朝向輸出再做對稱平滑的半寬（秒）：磨掉限速與限加速度的折角 */
export const DRONE_YAW_FINAL_SMOOTH_S = 0.5;
/** 鏡頭錨點彈簧阻尼跟隨自然頻率（rad/s，前向＋反向零相位臨界阻尼，T-20261207-05） */
export const DRONE_ANCHOR_FOLLOW_OMEGA = 5.5;
/**
 * 俯角（鏡頭看向車手的角度，= 鏡頭相對車手的仰角，不是視線方向的俯角）：預設與可微調範圍（度）。
 * 這三個與下面的 DRONE_SUBJECT_NDC_Y 是手繪版的值（T-20261201-03 起各模板自己的值放在 DronePreset：
 * pitchDeg、pitchMinDeg、pitchMaxDeg、subjectNdcY；3D 地圖版改平，手繪版維持原值）。
 */
export const DRONE_PITCH_DEG = 45;
export const DRONE_PITCH_MIN_DEG = 35;
export const DRONE_PITCH_MAX_DEG = 55;
/** 車手在直式畫面的垂直 NDC：-0.34 約在畫面由上往下的 2/3 處，也就是下方 1/3（手繪版） */
export const DRONE_SUBJECT_NDC_Y = -0.34;
/** 鏡高、鏡距的臨界阻尼自然頻率（rad/s） */
export const DRONE_SPRING_OMEGA = 1.9;
/** 預判地形遮擋：鏡頭提前看前方這麼多秒內需要的最大抬升量 */
export const DRONE_CLEARANCE_LOOKAHEAD_S = 1.5;
export const DRONE_CLEARANCE_LOOKBEHIND_S = 0.4;
/** 換追蹤對象時錨點接過去的自然頻率（rad/s） */
export const DRONE_ANCHOR_SWITCH_OMEGA = 3.6;
/** 朝向參考點與目前位置太近（路線快走完）時，保持上一個朝向 */
export const DRONE_MIN_CHORD_M = 60;
/** 隊友入鏡：離被跟拍對象水平距離 ≤ 這麼多公尺的車手都要在安全框內 */
export const DRONE_GROUP_RADIUS_M = 300;
/**
 * 安全框（畫面比例，左上為原點）：四邊各留約 10%，上方再多留給車手頭上的名牌（名字＋瓦數約 130 px）與頂部數據列，
 * 下方留給海拔剖面（T-30-02：剖面變高，下緣由 0.84 收到 0.82）。車手頭頂的點必須落在框內。
 * 框內還有排行榜（左上）與小地圖＋行政區條（右上）會蓋住畫面，那兩塊另外用 `DroneHud` 的範圍排除（含車手名牌的高度）。
 */
export const DRONE_SAFE_BOX = { left: 0.1, right: 0.9, top: 0.2, bottom: 0.82 } as const;
/**
 * 算「隊友入鏡」鏡高時用的框：比安全框再往內縮一點（實際鏡頭受地形抬高、彈簧過渡影響，俯角會偏離 45°，
 * 留一點餘裕，實際的畫面才不會剛好壓在安全框邊上）。
 */
export const DRONE_FIT_BOX = { left: 0.125, right: 0.875, top: 0.225, bottom: 0.80 } as const;
/** 為了隊友入鏡最多拉到預設最高鏡高的這麼多倍 */
export const DRONE_FIT_MAX_FACTOR = 1.6;
/** 隊友入鏡的需求高度往前看／往後留的秒數（同時是對稱平滑的半寬；平滑後仍不低於原始需求） */
export const DRONE_FIT_WINDOW_S = 1.2;
/** 全隊入鏡的鏡高往前看／往後留的秒數與平滑半寬（比 DRONE_FIT_WINDOW_S 長：有人進出畫面邊界時鏡高不上下抽動） */
export const DRONE_TEAM_FIT_WINDOW_S = 2.5;
/** 全隊入鏡時被跟拍對象畫面位置（ndcY）取最大值的前後秒數與平滑半寬 */
export const DRONE_TEAM_NDC_SMOOTH_S = 3;
/** 全隊入鏡時被跟拍對象畫面位置每秒最多移動的 NDC（0.06 ≈ 1920 高的畫面每格 1.9 px：看起來是鏡頭慢慢調整，不是車手在抖） */
export const DRONE_TEAM_NDC_RATE_PER_S = 0.06;

/**
 * 限制序列每格的變化量（不低於原值）：往前掃限制下降（高值留久一點），往後掃限制上升（提早開始升），
 * 結果每格變化 ≤ maxStep，而且每格都 ≥ 原值（需要的位置一定到得了）。
 */
export function limitRiseFall(values: readonly number[], maxStep: number): number[] {
  const out = [...values];
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i]!, out[i - 1]! - maxStep);
  for (let i = out.length - 2; i >= 0; i--) out[i] = Math.max(out[i]!, out[i + 1]! - maxStep);
  return out;
}

/** 終點慶祝：最後的俯角、攝影機繞行的最大角度與升到的最低倍率 */
export const DRONE_FINISH_PITCH_DEG = 58;
export const DRONE_FINISH_MAX_SWEEP_DEG = 40;
export const DRONE_FINISH_MIN_RISE = 1.35;
/**
 * 終點構圖時車手停在畫面的垂直 NDC（原本是 0 = 正中央）：往下移一些，
 * 讓「抵達終點」橫幅放在小地圖之下、車手名牌之上，不蓋住車手（T-30-02）。
 */
export const DRONE_FINISH_NDC_Y = -0.2;

/** 鏡頭安全框要避開的 HUD：排行榜、小地圖、數據列、剖面（px，影片座標），與車手名牌的高度 */
export interface DroneHud {
  obstacles: readonly Rect[];
  /** 離 HUD 至少多遠（px） */
  marginPx?: number;
}

/** 兩個模板各自的鏡頭尺度預設值（其餘規則完全相同） */
export interface DronePreset {
  fovDeg: number;
  /** 慢速時的鏡高（公尺，相對車手腳下路面）、每「影片秒前進 1 公尺」增加的鏡高、上限 */
  heightMinM: number;
  heightPerMps: number;
  heightMaxM: number;
  /** 鏡頭離地最小淨空（公尺） */
  minGroundClearanceM: number;
  /**
   * 俯角（T-20261201-03）：鏡頭相對車手的仰角（度），數字越小越接近地平線、前方看得越遠。
   * 平常用 pitchDeg；地形擋住視線被迫拉近鏡頭時俯角變大（山區自動調陡），範圍夾在 [pitchMinDeg, pitchMaxDeg]。
   */
  pitchDeg: number;
  pitchMinDeg: number;
  pitchMaxDeg: number;
  /** 車手在直式畫面的垂直 NDC（-1 下緣、+1 上緣）；越小車手越靠下，前方留的畫面越多 */
  subjectNdcY: number;
  /**
   * 長途拉遠（T-20261201-02）：影片速度（每影片秒前進公尺數）超過 fromMps 之後，每多 1 m/s 再多升 extraPerMps 公尺，
   * 上限改用 maxM（高於 heightMaxM）。影片速度 ≤ fromMps 的短途完全不受影響（鏡高與原公式相同）。
   * 沒給就維持 heightMinM + heightPerMps × 速度、上限 heightMaxM（手繪版）。
   */
  longRide?: { fromMps: number; extraPerMps: number; maxM: number };
  /** 依被跟拍對象附近的隊友拉高鏡頭，讓他們都在安全框內（T-30-01，3D 地圖版） */
  groupFit?: boolean;
  /**
   * 全隊入鏡（T-20261202-02 C，3D 地圖版；有給時取代 groupFit 的「300 m 內隊友」）：盡量讓所有在場車手都在安全框內，
   * 隊友分散就拉高，最高 maxM；放不下時優先框住被跟拍對象與人最多的集團，其餘離得近的能放就放。
   * 被跟拍對象可以在 ndcYOptions 之間往畫面上方移（騎在後面的人才有地方放），選完再平滑，不跳。
   */
  teamFit?: { maxM: number; ndcYOptions: readonly number[] };
  /** 為 true 時，隊友入鏡也要避開 3D 地圖版的 HUD（排行榜、小地圖、數據列、剖面；T-30-02） */
  avoidHud?: boolean;
  /** 朝向誤差大時的角速度上限（度/秒）；沒給就用 DRONE_BOOST_YAW_RATE_DEG（手繪版）。3D 地圖版片長縮短後影片變快，彎道來得更急，所以放寬（T-30-04） */
  yawBoostRateDeg?: number;
  /**
   * 終點後拉遠看全程（T-30-04 C）：抵達後一路拉遠，最後把整條騎過的軌跡框進安全框，再停留 holdS 秒。
   * 沒給就維持原本的終點慶祝（手繪版）。
   */
  finishOverview?: { holdS: number; /** 最後北邊朝畫面上方（T-20261201-03） */ northUp?: boolean };
}

/**
 * 3D 地圖版：向量地圖，高處看得到前方路網。T-30-01：整體比 T-29-11（150／0.45／520）再拉遠，
 * 因為騎乘段放慢後影片速度降低，同樣的公式會變低；另外還會依隊友距離再拉高（fitMinHeight）。
 */
export const DRONE_PRESET_MAP3D: DronePreset = {
  fovDeg: 48,
  heightMinM: 230,
  heightPerMps: 0.6,
  heightMaxM: 720,
  minGroundClearanceM: 40,
  pitchDeg: 34,
  pitchMinDeg: 28,
  pitchMaxDeg: 55,
  subjectNdcY: -0.4,
  // T-20261201-02：長途（影片速度 > 350 m/s，約 > 40 km）拉遠。11/27（344 m/s）不受影響。
  // 量測（analyze-camera 的 groundFlow）：589 km 地面每秒流過畫面高度 1.57 → 0.8 倍、357 km 0.96 → 0.65 倍。
  // 上限 1400 m：鏡高超過 OVERVIEW_WEIGHT_FROM_M（1500 m）會開始淡出地名、車手名牌與近景特效，騎乘段不能碰到。
  longRide: { fromMps: 350, extraPerMps: 0.25, maxM: 1400 },
  groupFit: true,
  // T-20261202-02：全隊入鏡最高 2200 m。騎乘段的鏡頭沒有 overview 權重（只有終點拉遠才有），所以鏡高超過 1500 m 也不會淡出
  // 車手名牌與世界地名；名牌與地名都不淡出，取捨是：拉高時地面細節變小（底圖從鏡高 0.8 km 起補遠處）。
  teamFit: { maxM: 2200, ndcYOptions: [-0.4, -0.25, -0.1, 0.05] },
  avoidHud: true,
  // 重大轉向時的最大角速度上限（20°/s），兼顧長途高倍速平順與大轉彎跟隨
  yawBoostRateDeg: 20,
  finishOverview: { holdS: 3, northUp: true },
};

/** 手繪版：運鏡與規則照 3D 地圖版（同 34° 俯角、車手在 -0.4、全隊入鏡、長途拉遠、高速轉向平滑），僅維持適合手繪街景細節的鏡高尺度，終點保留手繪慶祝 */
export const DRONE_PRESET_PAINTED: DronePreset = {
  fovDeg: DRONE_PRESET_MAP3D.fovDeg,
  heightMinM: 80,
  heightPerMps: 0.2,
  heightMaxM: 280,
  minGroundClearanceM: 28,
  pitchDeg: DRONE_PRESET_MAP3D.pitchDeg,
  pitchMinDeg: DRONE_PRESET_MAP3D.pitchMinDeg,
  pitchMaxDeg: DRONE_PRESET_MAP3D.pitchMaxDeg,
  subjectNdcY: DRONE_PRESET_MAP3D.subjectNdcY,
  longRide: { fromMps: 350, extraPerMps: 0.1, maxM: 420 },
  groupFit: true,
  teamFit: { maxM: 560, ndcYOptions: DRONE_PRESET_MAP3D.teamFit!.ndcYOptions },
  yawBoostRateDeg: DRONE_PRESET_MAP3D.yawBoostRateDeg,
};

// ───────────────────────── 純數學 ─────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};
const easeInOutCubic = (t: number) => {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
};
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** 對稱（零相位延遲）移動平均，邊界取鄰近值 */
export function smoothSymmetric(values: readonly number[], halfWindow: number): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let w = 0;
    for (let k = -halfWindow; k <= halfWindow; k++) {
      const j = clamp(i + k, 0, n - 1);
      const weight = 1 - Math.abs(k) / (halfWindow + 1);
      sum += values[j]! * weight;
      w += weight;
    }
    out[i] = sum / w;
  }
  return out;
}

/** 滑動視窗最大值（含端點），O(n·window) 夠用 */
export function windowMax(values: readonly number[], behind: number, ahead: number): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let m = -Infinity;
    for (let k = Math.max(0, i - behind); k <= Math.min(n - 1, i + ahead); k++) if (values[k]! > m) m = values[k]!;
    out[i] = m;
  }
  return out;
}

/** 鏡高：慢速時 MIN，隨速度（影片每秒前進公尺數）升高，上限 MAX */
export function droneHeightForSpeed(preset: DronePreset, speedMps: number): number {
  const v = Math.max(0, speedMps);
  const lr = preset.longRide;
  if (!lr) return clamp(preset.heightMinM + preset.heightPerMps * v, preset.heightMinM, preset.heightMaxM);
  // 影片速度 ≤ fromMps 的部分與原公式相同；超過的部分斜率加大，上限放寬到 maxM（不低於 heightMaxM）
  const raw = preset.heightMinM + preset.heightPerMps * v + lr.extraPerMps * Math.max(0, v - lr.fromMps);
  return clamp(raw, preset.heightMinM, Math.max(preset.heightMaxM, lr.maxM));
}

/** 隊友入鏡最多能把鏡頭拉到多高：原本是 heightMaxM 的 1.6 倍；長途基本鏡高已高於 heightMaxM 時，基本鏡高的 1.15 倍（不超過 1450 m，避免進入俯瞰淡出） */
export function droneFitMaxHeight(preset: DronePreset, baseHeightM: number): number {
  const legacy = preset.heightMaxM * DRONE_FIT_MAX_FACTOR;
  if (!preset.longRide || baseHeightM <= preset.heightMaxM) return legacy;
  return Math.max(legacy, Math.min(1450, baseHeightM * 1.15));
}

/** 依鏡高決定朝向死區半角（度）：鏡頭越遠死區越大，遠景時幾乎不轉 */
export function deadzoneDegForHeight(heightM: number): number {
  return clamp(6 + 0.68 * Math.sqrt(Math.max(0, heightM)), DRONE_YAW_DEADZONE_MIN_DEG, DRONE_YAW_DEADZONE_MAX_DEG);
}

/**
 * 從 distM − lookbackM 指向 distM + lookaheadM（依里程，夾在起終點之間）的水平方位角（atan2(x, z)）。
 * 兩點太近（< DRONE_MIN_CHORD_M，例如快到終點，或路線繞回原地）回傳 null，由呼叫端保持上一個朝向。
 */
export function lookaheadBearing(
  route: Parameters<typeof sampleRouteAtDistance>[0],
  totalDistM: number,
  distM: number,
  lookaheadM = DRONE_LOOKAHEAD_M,
  lookbackM = 0,
): number | null {
  const cur = clamp(distM, 0, totalDistM);
  const from = clamp(cur - lookbackM, 0, totalDistM);
  const to = Math.min(totalDistM, cur + lookaheadM);
  const a = sampleRouteAtDistance(route, from, 10);
  const b = sampleRouteAtDistance(route, to, 10);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  if (Math.hypot(dx, dz) < DRONE_MIN_CHORD_M) return null;
  return Math.atan2(dx, dz);
}

/** 前看距離（公尺）：影片約 2 秒內會騎到的里程，夾在 300 m–1.5 km */
export function lookaheadDistanceForSpeed(speedMps: number): number {
  return clamp(Math.max(0, speedMps) * DRONE_LOOKAHEAD_SECONDS, DRONE_LOOKAHEAD_MIN_M, DRONE_LOOKAHEAD_MAX_M);
}

/** 依影片時間決定前瞻與後顧里程（公尺）：倍速越高弦長自然越長，濾除高倍速時連續小彎的擺盪 */
export function videoTimeLookSpan(opts: {
  dists: readonly number[];
  frame: number;
  rideStart: number;
  followEnd: number;
  fps: number;
  speedMps: number;
  heightM: number;
  routeLenM: number;
}): { aheadM: number; backM: number } {
  const { dists, frame, rideStart, followEnd, fps, speedMps, heightM, routeLenM } = opts;
  const aheadFrames = Math.round(DRONE_LOOKAHEAD_VIDEO_S * fps);
  const backFrames = Math.round(DRONE_LOOKBACK_VIDEO_S * fps);
  const dCur = dists[frame] ?? 0;
  const dAhead = (dists[Math.min(followEnd - 1, frame + aheadFrames)] ?? dCur) - dCur;
  const dBack = dCur - (dists[Math.max(rideStart, frame - backFrames)] ?? dCur);
  const minAhead = DRONE_LOOKAHEAD_MIN_M * 0.75;
  const minBack = DRONE_LOOKAHEAD_MIN_M * 0.25;
  const maxAhead = Math.max(DRONE_LOOKAHEAD_MIN_M, routeLenM * 0.35);
  const maxBack = Math.max(DRONE_LOOKAHEAD_MIN_M * 0.5, routeLenM * 0.15);
  return {
    aheadM: clamp(Math.max(dAhead, speedMps * DRONE_LOOKAHEAD_VIDEO_S, heightM * 1.8, minAhead), minAhead, maxAhead),
    backM: clamp(Math.max(dBack, speedMps * DRONE_LOOKBACK_VIDEO_S, heightM * 0.6, minBack), minBack, maxBack),
  };
}

/**
 * 零相位前向＋反向臨界阻尼彈簧平滑：
 * 等速直線運動時前向滯後（−2v/ω）與反向領先（+2v/ω）完全抵銷，故任何倍速下都無穩態延遲，
 * 同時濾除高頻左右擺盪與起伏而不產生過衝。
 */
export function filtfiltCriticallyDamped(values: readonly number[], omega: number, dt: number): number[] {
  const n = values.length;
  if (n <= 2) return [...values];
  // 先減去頭尾直線趨勢再濾波後加回，讓等速直線運動在起終點與中段皆為精確零誤差、無邊界暫態
  const y0 = values[0]!;
  const slope = (values[n - 1]! - y0) / (n - 1);
  const detrended = values.map((v, i) => v - (y0 + slope * i));
  const fwd = new Array<number>(n);
  let val = detrended[0]!;
  let vel = (detrended[1]! - detrended[0]!) / dt;
  fwd[0] = val;
  for (let i = 1; i < n; i++) {
    const s = stepCriticallyDamped(val, vel, detrended[i]!, omega, dt);
    val = s.value;
    vel = s.velocity;
    fwd[i] = val;
  }
  const bwd = new Array<number>(n);
  val = fwd[n - 1]!;
  vel = -(fwd[n - 1]! - fwd[n - 2]!) / dt;
  bwd[n - 1] = val;
  for (let i = n - 2; i >= 0; i--) {
    const s = stepCriticallyDamped(val, vel, fwd[i]!, omega, dt);
    val = s.value;
    vel = s.velocity;
    bwd[i] = val;
  }
  return bwd.map((v, i) => v + (y0 + slope * i));
}

const softCap = (x: number, limit: number) => (limit > 1e-6 ? limit * Math.tanh(x / limit) : 0);

/**
 * 鏡頭位置彈簧阻尼跟隨：先以零相位臨界阻尼平滑車手錨點軌跡，再在相機座標系（橫向、縱向、垂直）
 * 用平滑飽和限制偏差量，允許車手在安全框內自然偏離中心、只有接近邊緣時才跟緊。
 */
export function smoothCameraAnchors(opts: {
  rawAnchors: ReadonlyArray<readonly [number, number, number]>;
  yaws: readonly number[];
  heightsM: readonly number[];
  pitchDeg: number;
  fovDeg: number;
  fps: number;
  omega?: number;
}): Array<[number, number, number]> {
  const n = opts.rawAnchors.length;
  if (n === 0) return [];
  const dt = 1 / opts.fps;
  const omega = opts.omega ?? DRONE_ANCHOR_FOLLOW_OMEGA;
  const fx = filtfiltCriticallyDamped(opts.rawAnchors.map((a) => a[0]), omega, dt);
  const fy = filtfiltCriticallyDamped(opts.rawAnchors.map((a) => a[1]), omega, dt);
  const fz = filtfiltCriticallyDamped(opts.rawAnchors.map((a) => a[2]), omega, dt);
  const tanHalfY = Math.tan(toRad(opts.fovDeg) / 2);
  const tanHalfX = tanHalfY * (RECAP_VIDEO_WIDTH / RECAP_VIDEO_HEIGHT);
  const sinP = Math.max(0.1, Math.sin(toRad(opts.pitchDeg)));
  const out: Array<[number, number, number]> = new Array(n);
  for (let i = 0; i < n; i++) {
    const rPos = opts.rawAnchors[i]!;
    const h = Math.max(20, opts.heightsM[i] ?? 200);
    const distCam = h / sinP;
    const limitLat = distCam * tanHalfX * 0.55;
    const limitLong = distCam * tanHalfY * 0.08;
    const limitY = Math.max(4, h * 0.06);
    const yaw = opts.yaws[i] ?? 0;
    const hx = Math.sin(yaw);
    const hz = Math.cos(yaw);
    const rx = -hz;
    const rz = hx;
    const ex = rPos[0] - fx[i]!;
    const ey = rPos[1] - fy[i]!;
    const ez = rPos[2] - fz[i]!;
    const cLat = softCap(ex * rx + ez * rz, limitLat);
    const cLong = softCap(ex * hx + ez * hz, limitLong);
    const cY = softCap(ey, limitY);
    out[i] = [
      rPos[0] - rx * cLat - hx * cLong,
      rPos[1] - cY,
      rPos[2] - rz * cLat - hz * cLong,
    ];
  }
  return out;
}

export interface HeadingSmoothOptions {
  omega?: number;
  maxRateDeg?: number;
  boostRateDeg?: number;
  boostFromErrDeg?: number;
  boostFullErrDeg?: number;
  maxAccelDeg?: number;
  /** 原始方位的低通時間常數（秒）；0 = 不濾 */
  targetTauS?: number;
  /** 朝向死區半角（度）；可傳固定值或逐格陣列（依鏡高變化） */
  deadzoneDeg?: number | ReadonlyArray<number>;
  /** 轉向完成後回到目標幾度內才重新鎖定（遲滯）；預設 DRONE_YAW_EXIT_DEADZONE_DEG */
  exitDeadzoneDeg?: number;
  /** 連續超出死區的累積門檻（度·秒）；預設 DRONE_YAW_TRIGGER_DEG_SEC */
  triggerDegSec?: number;
}

/**
 * 把原始方位序列（逐影片格）變成平穩的鏡頭朝向（死區＋遲滯＋限速限加速度）：
 * - 死區＋遲滯：誤差在 `deadzoneDeg` 內時朝向完全不動；只有連續超出門檻（累積超過 `triggerDegSec`）
 *   代表方向確實持續改變時才開始轉向，並平滑轉到 `exitDeadzoneDeg` 內再重新鎖定，不來回修正；
 * - 角速度平常不超過 `maxRateDeg`，大幅轉向才平滑放寬到 `boostRateDeg`，且以運動學煞車上限防止過衝；
 * - 角速度變化受 `maxAccelDeg` 限制，起步和停止都有緩加減速；
 * - 原始方位先過時間常數 `targetTauS` 的單位向量低通，過濾髮夾彎擺盪。
 * 輸入 null（沒有參考點）表示保持。序列的第一個有效值當初始朝向。回傳連續（不繞圈）的角度，單位弧度。
 */
export function smoothHeadings(raw: ReadonlyArray<number | null>, fps: number, opts: HeadingSmoothOptions = {}): number[] {
  const omega = opts.omega ?? DRONE_YAW_OMEGA;
  const baseRate = toRad(opts.maxRateDeg ?? DRONE_MAX_YAW_RATE_DEG);
  const boostRate = Math.max(baseRate, toRad(opts.boostRateDeg ?? DRONE_BOOST_YAW_RATE_DEG));
  const maxAccel = toRad(opts.maxAccelDeg ?? DRONE_YAW_MAX_ACCEL_DEG);
  const maxDv = maxAccel / fps;
  const dt = 1 / fps;
  const out = new Array<number>(raw.length);
  const firstValid = raw.find((v): v is number => v !== null) ?? 0;
  let yaw = firstValid;
  let vel = 0;
  let target = firstValid;
  const tau = opts.targetTauS ?? DRONE_YAW_TARGET_TAU_S;
  const alpha = tau > 0 ? 1 - Math.exp(-dt / tau) : 1;
  let fx = Math.cos(firstValid);
  let fy = Math.sin(firstValid);
  const dzOpt = opts.deadzoneDeg ?? DRONE_YAW_DEFAULT_DEADZONE_DEG;
  const exitDzBase = toRad(opts.exitDeadzoneDeg ?? DRONE_YAW_EXIT_DEADZONE_DEG);
  const triggerBase = toRad(opts.triggerDegSec ?? DRONE_YAW_TRIGGER_DEG_SEC);
  let turning = false;
  let accum = 0;

  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    if (r !== null && r !== undefined) {
      fx += alpha * (Math.cos(r) - fx);
      fy += alpha * (Math.sin(r) - fy);
      if (Math.hypot(fx, fy) > 0.45) target = Math.atan2(fy, fx);
    }
    const dzDeg = typeof dzOpt === 'number' ? dzOpt : (dzOpt[i] ?? DRONE_YAW_DEFAULT_DEADZONE_DEG);
    const enterDz = toRad(Math.max(0, dzDeg));
    const exitDz = enterDz <= 0 ? 0 : Math.min(exitDzBase, enterDz * 0.5);
    const triggerInt = enterDz <= 0 ? 0 : triggerBase;

    // 目標用「離目前朝向最近的等價角」，避免繞一圈
    const err = wrapAngleRad(target - yaw);
    const absErr = Math.abs(err);

    if (enterDz <= 0) {
      turning = true;
    } else if (!turning) {
      if (absErr > enterDz) {
        const excess = Math.sign(err) * (absErr - enterDz);
        if (accum !== 0 && Math.sign(accum) !== Math.sign(excess)) accum = 0;
        accum += excess * dt;
        if (Math.abs(accum) >= triggerInt) {
          turning = true;
          accum = 0;
        }
      } else {
        accum *= Math.exp(-dt / 0.5);
        if (Math.abs(accum) < 1e-4) accum = 0;
      }
    } else if (absErr <= exitDz) {
      turning = false;
      accum = 0;
    }

    let wantVel = 0;
    if (turning) {
      const from = toRad(opts.boostFromErrDeg ?? (dzDeg + DRONE_BOOST_ERR_FROM_DEG));
      const full = Math.max(from + 1e-6, toRad(opts.boostFullErrDeg ?? (dzDeg + DRONE_BOOST_ERR_FULL_DEG + 10)));
      const cap = lerp(baseRate, boostRate, smoothstep((absErr - from) / (full - from)));
      const stopCap = Math.sqrt(2 * maxAccel * absErr);
      wantVel = Math.sign(err) * Math.min(cap, omega * absErr, stopCap);
    }
    vel += clamp(wantVel - vel, -maxDv, maxDv);
    yaw += vel * dt;
    out[i] = yaw;
  }
  return out;
}

// ───────────────────────── 隊友入鏡（安全框內的最小鏡高） ─────────────────────────

type Vec3 = [number, number, number];

/** 以 anchor 為構圖錨點（落在畫面 ndcY 處）、朝 yaw、俯角 pitchDeg、鏡高 heightM 的鏡頭姿態（不含地形夾限） */
export function cameraPoseForHeight(opts: {
  anchor: readonly [number, number, number];
  yaw: number;
  heightM: number;
  pitchDeg: number;
  fovDeg: number;
  ndcY: number;
}): { position: Vec3; target: Vec3; fov: number } {
  const hx = Math.sin(opts.yaw);
  const hz = Math.cos(opts.yaw);
  const back = opts.heightM / Math.tan(toRad(opts.pitchDeg));
  const position: Vec3 = [opts.anchor[0] - hx * back, opts.anchor[1] + opts.heightM, opts.anchor[2] - hz * back];
  const target = reprojectTargetAfterTerrainClamp({
    camPos: position,
    subjectPos: [opts.anchor[0], opts.anchor[1] + 1.5, opts.anchor[2]],
    yaw: opts.yaw,
    lookDistanceM: back + 60,
    fovDeg: opts.fovDeg,
    desiredSubjectNdcY: opts.ndcY,
  });
  return { position, target, fov: opts.fovDeg };
}

/** 所有點都在深度 > 0 且落在安全框內 */
export function pointsInSafeBox(
  pose: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  points: ReadonlyArray<readonly [number, number, number]>,
  box: { left: number; right: number; top: number; bottom: number } = DRONE_SAFE_BOX,
  width = RECAP_VIDEO_WIDTH,
  height = RECAP_VIDEO_HEIGHT,
  hud?: DroneHud,
  /** 每個點頭上的名牌高度（px，與 points 同順序）；沒給的用隊友的高度 */
  headroomPx?: ReadonlyArray<number>,
): boolean {
  const obstacles = hud ? hud.obstacles.map((r) => inflateRect(r, hud.marginPx ?? 12)) : [];
  for (let i = 0; i < points.length; i++) {
    const p = projectToScreen(pose, points[i]!, width, height);
    if (p.depth <= 0) return false;
    if (p.x < box.left * width || p.x > box.right * width || p.y < box.top * height || p.y > box.bottom * height) return false;
    if (obstacles.length > 0) {
      const label = riderLabelRect(p.x, p.y, headroomPx?.[i] ?? RIDER_LABEL_HEADROOM_MATE_PX);
      if (obstacles.some((o) => rectsOverlap(o, label))) return false;
    }
  }
  return true;
}

/**
 * 讓 points 全部落在安全框內的最小鏡高（二分搜尋；越高越能容納）。
 * `fits` 為 false 表示連 maxH 都放不下（呼叫端應該少放幾個點再試）。
 */
export function fitMinHeight(opts: {
  anchor: readonly [number, number, number];
  yaw: number;
  pitchDeg: number;
  fovDeg: number;
  ndcY: number;
  points: ReadonlyArray<readonly [number, number, number]>;
  minH: number;
  maxH: number;
  box?: { left: number; right: number; top: number; bottom: number };
  hud?: DroneHud;
  headroomPx?: ReadonlyArray<number>;
}): { heightM: number; fits: boolean } {
  const fitsAt = (h: number) =>
    pointsInSafeBox(
      cameraPoseForHeight({ anchor: opts.anchor, yaw: opts.yaw, heightM: h, pitchDeg: opts.pitchDeg, fovDeg: opts.fovDeg, ndcY: opts.ndcY }),
      opts.points,
      opts.box ?? DRONE_FIT_BOX,
      RECAP_VIDEO_WIDTH,
      RECAP_VIDEO_HEIGHT,
      opts.hud,
      opts.headroomPx,
    );
  if (fitsAt(opts.minH)) return { heightM: opts.minH, fits: true };
  if (!fitsAt(opts.maxH)) return { heightM: opts.maxH, fits: false };
  let lo = opts.minH;
  let hi = opts.maxH;
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) / 2;
    if (fitsAt(mid)) hi = mid;
    else lo = mid;
  }
  return { heightM: hi, fits: true };
}

/**
 * 被跟拍對象 + 附近（水平距離 ≤ radiusM）的隊友：由近到遠一個一個加進來，放得下的最多人數。
 * 回傳需要的鏡高與有幾位隊友被框進去（不含被跟拍對象）；分散太遠放不下時，只保證離得近的。
 */
export function groupFitHeight(opts: {
  subject: { worldX: number; worldY: number; worldZ: number };
  mates: ReadonlyArray<{ worldX: number; worldY: number; worldZ: number }>;
  yaw: number;
  pitchDeg: number;
  fovDeg: number;
  ndcY: number;
  minH: number;
  maxH: number;
  radiusM?: number;
  hud?: DroneHud;
}): { heightM: number; framed: number } {
  const radius = opts.radiusM ?? DRONE_GROUP_RADIUS_M;
  const anchor: Vec3 = [opts.subject.worldX, opts.subject.worldY, opts.subject.worldZ];
  const head = (r: { worldX: number; worldY: number; worldZ: number }): Vec3 => [r.worldX, r.worldY + 2.35, r.worldZ];
  const near = opts.mates
    .map((m) => ({ m, d: Math.hypot(m.worldX - anchor[0], m.worldZ - anchor[2]) }))
    .filter((x) => x.d <= radius)
    .sort((a, b) => a.d - b.d);
  for (let k = near.length; k >= 0; k--) {
    const pts: Vec3[] = [head(opts.subject), ...near.slice(0, k).map((x) => head(x.m))];
    const headroomPx = pts.map((_, i) => (i === 0 ? RIDER_LABEL_HEADROOM_SUBJECT_PX : RIDER_LABEL_HEADROOM_MATE_PX));
    const r = fitMinHeight({ anchor, yaw: opts.yaw, pitchDeg: opts.pitchDeg, fovDeg: opts.fovDeg, ndcY: opts.ndcY, points: pts, minH: opts.minH, maxH: opts.maxH, hud: opts.hud, headroomPx });
    if (r.fits) return { heightM: r.heightM, framed: k };
  }
  return { heightM: opts.minH, framed: 0 };
}

/**
 * 全隊入鏡（T-20261202-02 C）的框入順序：被跟拍對象 → 人最多的集團（依離被跟拍對象近到遠）→ 其他人（近到遠）。
 * 集團用與導播相同的分法（GROUP_CLUSTER_GAP_M）；被跟拍對象自己就在最大集團時，那個集團照樣排第二順位。
 */
export function teamFitOrder<T extends { id: string; worldX: number; worldZ: number; distM: number }>(subject: T, mates: readonly T[]): T[] {
  const all = [subject, ...mates];
  const groups = groupRidersByDistance(all.map((r) => ({ id: r.id, distanceM: r.distM })), GROUP_CLUSTER_GAP_M);
  let biggest = groups[0]?.riders ?? [];
  for (const g of groups) if (g.riders.length > biggest.length) biggest = g.riders;
  const inBig = new Set(biggest.map((r) => r.id));
  const d = (r: T) => Math.hypot(r.worldX - subject.worldX, r.worldZ - subject.worldZ);
  const byNear = (a: T, b: T) => d(a) - d(b) || (a.id < b.id ? -1 : 1);
  return [subject, ...mates.filter((m) => inBig.has(m.id)).sort(byNear), ...mates.filter((m) => !inBig.has(m.id)).sort(byNear)];
}

/**
 * 某個被跟拍對象畫面位置（ndcY）下，依 teamFitOrder 一個一個加進來、在 maxH 放得下的就收（放不下的跳過，繼續試下一位），
 * 最後算收進來的人需要的最小鏡高。回傳收進來的 id 與鏡高。
 */
export function teamFitAt(opts: {
  ordered: ReadonlyArray<{ id: string; worldX: number; worldY: number; worldZ: number }>;
  yaw: number;
  pitchDeg: number;
  fovDeg: number;
  ndcY: number;
  minH: number;
  maxH: number;
  hud?: DroneHud;
}): { heightM: number; ids: string[] } {
  const subject = opts.ordered[0]!;
  const anchor: Vec3 = [subject.worldX, subject.worldY, subject.worldZ];
  const head = (r: { worldX: number; worldY: number; worldZ: number }): Vec3 => [r.worldX, r.worldY + 2.35, r.worldZ];
  const poseAt = (h: number) => cameraPoseForHeight({ anchor, yaw: opts.yaw, heightM: h, pitchDeg: opts.pitchDeg, fovDeg: opts.fovDeg, ndcY: opts.ndcY });
  const top = poseAt(opts.maxH);
  const kept = [subject];
  const pts: Vec3[] = [head(subject)];
  const headroom: number[] = [RIDER_LABEL_HEADROOM_SUBJECT_PX];
  for (const r of opts.ordered.slice(1)) {
    const trial = [...pts, head(r)];
    if (pointsInSafeBox(top, trial, DRONE_FIT_BOX, RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT, opts.hud, [...headroom, RIDER_LABEL_HEADROOM_MATE_PX])) {
      kept.push(r);
      pts.push(head(r));
      headroom.push(RIDER_LABEL_HEADROOM_MATE_PX);
    }
  }
  const fit = fitMinHeight({ anchor, yaw: opts.yaw, pitchDeg: opts.pitchDeg, fovDeg: opts.fovDeg, ndcY: opts.ndcY, points: pts, minH: opts.minH, maxH: opts.maxH, hud: opts.hud, headroomPx: headroom });
  return { heightM: fit.fits ? fit.heightM : opts.maxH, ids: kept.map((r) => r.id) };
}

/**
 * 在幾個被跟拍對象畫面位置中挑一個：框進最多人的優先；一樣多時鏡高 ×（1 + 0.6 × 偏離預設位置）最小的
 * （預設位置是 options[0]；為了少升一點高才把車手往上移，太小的差別不值得）。
 */
export function chooseTeamNdcY(
  ordered: ReadonlyArray<{ id: string; worldX: number; worldY: number; worldZ: number }>,
  base: { yaw: number; pitchDeg: number; fovDeg: number; minH: number; maxH: number; hud?: DroneHud },
  options: readonly number[],
): { ndcY: number; heightM: number; framed: number } {
  let best: { ndcY: number; heightM: number; framed: number; score: number } | null = null;
  for (const ndcY of options) {
    const r = teamFitAt({ ordered, ndcY, ...base });
    const score = r.heightM * (1 + 0.6 * Math.abs(ndcY - options[0]!));
    if (!best || r.ids.length > best.framed || (r.ids.length === best.framed && score < best.score - 1e-6)) best = { ndcY, heightM: r.heightM, framed: r.ids.length, score };
  }
  return { ndcY: best!.ndcY, heightM: best!.heightM, framed: best!.framed };
}

// ───────────────────────── 鏡頭軌跡 ─────────────────────────

export interface DroneCameraFrame {
  frame: number;
  segment: PaintedSegmentKind;
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  /** 鏡頭水平朝向（弧度，atan2(x, z)） */
  yaw: number;
  /** 追蹤對象（發光軌跡與鏡頭跟的人）；沒有人在路上為 null */
  subjectId: string | null;
  subjectReason: SubjectChoice['reason'];
  /** 追蹤對象在路線上的里程（與畫面上畫的車手是同一條平滑軌跡） */
  subjectDistM: number;
  /** 追蹤對象的位置（路面上，含車道偏移） */
  base: [number, number, number];
  /** 影片裡每秒前進的公尺數（平滑後）：鏡高隨它升高 */
  speedMps: number;
  /** 鏡頭離追蹤對象腳下路面的高度（公尺） */
  heightM: number;
  /** 鏡頭看向追蹤對象的俯角（度） */
  pitchDeg: number;
  /** 被框進安全框的隊友數（不含追蹤對象；沒有開 groupFit 時為 0） */
  groupSize: number;
  /** 被跟拍對象在畫面上的垂直 NDC（全隊入鏡時會往上移；沒有為 preset.subjectNdcY） */
  subjectNdcY?: number;
  /** 俯瞰權重 0..1（鏡頭離地高於 OVERVIEW_WEIGHT_FROM_M 起漸增）；只有 3D 地圖版的終點拉遠會大於 0，世界地名、車手名牌與近景特效依它淡出 */
  overview?: number;
}

export interface DroneCameraOptions {
  /** 個人版的車手；公版為 null */
  riderId: string | null;
  heightAt: (x: number, z: number) => number;
  preset?: DronePreset;
  /** 無路線活動可傳自訂每格車手狀態求值函式（使用各車手真實軌跡座標）；有路線活動不傳 */
  evaluateRiders?: (videoMs: number) => PaintedRiderState[];
  /** 無路線活動標記：鏡頭朝向與終點總覽改依真實車手軌跡，不強制依單一計畫路線 */
  freeRide?: boolean;
}

interface FrameEval {
  choice: SubjectChoice;
  riders: PaintedRiderState[];
  subject: PaintedRiderState | null;
}

export function computeDroneCameraTrack(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  opts: DroneCameraOptions,
): DroneCameraFrame[] {
  const preset = opts.preset ?? DRONE_PRESET_MAP3D;
  const fps = timeline.fps;
  const dt = 1 / fps;
  const total = timeline.finishEndFrame;
  const introSeg = timeline.segments.find((s) => s.kind === 'intro')!;
  const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
  const ascendSeg = timeline.segments.find((s) => s.kind === 'ascend')!;
  const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;
  const routeLen = adapted.totalRouteDistM;
  const tanPitch = (deg: number) => Math.tan(toRad(deg));
  // 3D 地圖版：隊友入鏡與終點構圖都要避開 HUD（排行榜列數 = 場景車手數，最多 5；單人為 1 顆膠囊）
  const hud: DroneHud | undefined = preset.avoidHud
    ? { obstacles: hudRects(RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT, adapted.riders.length >= 2 ? Math.min(BOARD_MAX_ROWS, adapted.riders.length) : 1) }
    : undefined;

  // ── 第 1 趟：每格的追蹤對象（含 hysteresis，避免主集團最前面互換時來回跳） ──
  const evals: FrameEval[] = [];
  let prevId: string | null = null;
  for (let f = 0; f < total; f++) {
    const videoMs = (f / fps) * 1000;
    const riders = opts.evaluateRiders ? opts.evaluateRiders(videoMs) : evaluateSceneRidersAtVideoMs(adapted, timeline, videoMs, 1);
    const choice = selectGlowSubject({
      riderId: opts.riderId,
      leaderRiderId: adapted.leaderRiderId,
      riders: riders.map((r) => ({ id: r.id, active: r.active, distM: r.distM })),
      previousId: prevId,
    });
    prevId = choice.riderId;
    const subject = choice.riderId ? riders.find((r) => r.id === choice.riderId) ?? null : null;
    evals.push({ choice, riders, subject });
  }

  // ── 第 2 趟：錨點（車手畫在畫面上的位置；換人時用彈簧接過去）、里程、速度 ──
  const anchors: Array<[number, number, number]> = [];
  const dists: number[] = [];
  {
    let last: [number, number, number] = [adapted.route[0]!.x, adapted.route[0]!.y + PAINTED_ROAD_ELEVATION_OFFSET_M, adapted.route[0]!.z];
    let lastDist = 0;
    let lastSubjectId: string | null = null;
    let off: [number, number, number] = [0, 0, 0];
    let vel: [number, number, number] = [0, 0, 0];
    for (let f = 0; f < total; f++) {
      const s = evals[f]!.subject;
      const pos: [number, number, number] = s ? [s.worldX, s.worldY, s.worldZ] : last;
      if (s && lastSubjectId !== null && s.id !== lastSubjectId) {
        // 換人：讓錨點先留在舊位置，再用彈簧移過去
        off = [last[0] - pos[0], last[1] - pos[1], last[2] - pos[2]];
        vel = [0, 0, 0];
      }
      if (s) lastSubjectId = s.id;
      const sx = stepCriticallyDamped(off[0], vel[0], 0, DRONE_ANCHOR_SWITCH_OMEGA, dt);
      const sy = stepCriticallyDamped(off[1], vel[1], 0, DRONE_ANCHOR_SWITCH_OMEGA, dt);
      const sz = stepCriticallyDamped(off[2], vel[2], 0, DRONE_ANCHOR_SWITCH_OMEGA, dt);
      off = [sx.value, sy.value, sz.value];
      vel = [sx.velocity, sy.velocity, sz.velocity];
      const anchor: [number, number, number] = [pos[0] + off[0], pos[1] + off[1], pos[2] + off[2]];
      anchors.push(anchor);
      last = anchor;
      lastDist = s ? s.distM : lastDist;
      dists.push(lastDist);
    }
  }
  const rawSpeed = dists.map((_, i) => {
    const a = dists[Math.max(0, i - 4)]!;
    const b = dists[Math.min(total - 1, i + 4)]!;
    const span = Math.min(total - 1, i + 4) - Math.max(0, i - 4);
    return span > 0 ? Math.abs(b - a) / (span / fps) : 0;
  });
  const speeds = smoothSymmetric(rawSpeed, Math.round(fps * 0.5));

  const frames: DroneCameraFrame[] = new Array(total);
  const make = (
    f: number,
    segment: PaintedSegmentKind,
    position: [number, number, number],
    target: [number, number, number],
    yaw: number,
    pitchDeg: number,
    groupSize = 0,
  ): DroneCameraFrame => ({
    frame: f,
    segment,
    position,
    target,
    fov: preset.fovDeg,
    yaw,
    subjectId: evals[f]!.choice.riderId,
    subjectReason: evals[f]!.choice.reason,
    subjectDistM: dists[f]!,
    base: anchors[f]!,
    speedMps: speeds[f]!,
    heightM: position[1] - anchors[f]![1],
    pitchDeg,
    groupSize,
  });

  // ── 第 3 趟：朝向（依影片速度與預估鏡高決定前看尺度與死區；死區內不動，持續轉向才平滑跟過去） ──
  const rideStart = introSeg.endFrame;
  const followEnd = Math.min(total, finishSeg.startFrame); // 騎乘與接近終點段共用同一條跟拍，終點慶祝才拉遠
  const nRide = Math.max(0, followEnd - rideStart);
  // 前看距離用比較長的平滑速度，避免前看點隨速度抖動
  const lookSpeeds = smoothSymmetric(rawSpeed, Math.round(fps * 1.5));
  const rawEstHeights: number[] = [];
  for (let f = rideStart; f < followEnd; f++) {
    const baseH = droneHeightForSpeed(preset, lookSpeeds[f]!);
    let estH = baseH;
    const ev = evals[f]!;
    if ((preset.teamFit || preset.groupFit) && ev.subject) {
      const subj = ev.subject;
      const maxSpread = preset.teamFit ? Math.max(preset.teamFit.maxM, droneFitMaxHeight(preset, baseH)) * 0.85 : DRONE_GROUP_RADIUS_M;
      let maxD = 0;
      for (const r of ev.riders) {
        if (!r.active || r.opacity <= 0.05 || r.id === subj.id) continue;
        const d = Math.hypot(r.worldX - subj.worldX, r.worldZ - subj.worldZ);
        if (d <= maxSpread && d > maxD) maxD = d;
      }
      const capH = preset.teamFit ? Math.max(preset.teamFit.maxM, droneFitMaxHeight(preset, baseH)) : droneFitMaxHeight(preset, baseH);
      estH = Math.min(capH, Math.max(baseH, maxD * 1.5));
    }
    rawEstHeights.push(estH);
  }
  const estHeights = smoothSymmetric(rawEstHeights, Math.round(fps * 2));
  const rawBearings: Array<number | null> = [];
  const deadzones: number[] = [];
  const aheadFramesFree = Math.round(DRONE_LOOKAHEAD_VIDEO_S * fps);
  const backFramesFree = Math.round(DRONE_LOOKBACK_VIDEO_S * fps);
  for (let i = 0; i < nRide; i++) {
    const f = rideStart + i;
    const h = estHeights[i]!;
    const span = videoTimeLookSpan({
      dists,
      frame: f,
      rideStart,
      followEnd,
      fps,
      speedMps: lookSpeeds[f]!,
      heightM: h,
      routeLenM: routeLen,
    });
    let bearing: number | null = null;
    if (opts.freeRide) {
      const aPos = anchors[Math.max(rideStart, f - backFramesFree)]!;
      const bPos = anchors[Math.min(followEnd - 1, f + aheadFramesFree)]!;
      const dx = bPos[0] - aPos[0];
      const dz = bPos[2] - aPos[2];
      if (Math.hypot(dx, dz) >= DRONE_MIN_CHORD_M) {
        bearing = Math.atan2(dx, dz);
      }
    }
    if (bearing === null) {
      bearing = lookaheadBearing(adapted.route, routeLen, dists[f]!, span.aheadM, span.backM);
    }
    rawBearings.push(bearing);
    deadzones.push(deadzoneDegForHeight(h));
  }
  const yaws = smoothSymmetric(
    smoothHeadings(rawBearings, fps, { deadzoneDeg: deadzones, boostRateDeg: preset.yawBoostRateDeg }),
    Math.round(fps * DRONE_YAW_FINAL_SMOOTH_S),
  );

  // ── 第 3.2 趟：鏡頭位置彈簧阻尼跟隨（允許車手在安全框內偏離中心，接近邊緣時跟緊） ──
  if (nRide > 0) {
    const smoothed = smoothCameraAnchors({
      rawAnchors: anchors.slice(rideStart, followEnd),
      yaws,
      heightsM: estHeights,
      pitchDeg: preset.pitchDeg,
      fovDeg: preset.fovDeg,
      fps,
    });
    for (let i = 0; i < nRide; i++) anchors[rideStart + i] = smoothed[i]!;
  }

  // ── 第 3.5 趟：隊友入鏡需要的鏡高（只算有開 groupFit 的模板）。先往前看、往後留，再對稱平滑；平滑後不會低於原始需求 ──
  const fitHeights: number[] = new Array(nRide).fill(0);
  const fitFramed: number[] = new Array(nRide).fill(0);
  const ndcYs: number[] = new Array(nRide).fill(preset.subjectNdcY);
  if (preset.teamFit) {
    const tf = preset.teamFit;
    const options = tf.ndcYOptions.length > 0 ? tf.ndcYOptions : [preset.subjectNdcY];
    // 第 1 步：每格挑被跟拍對象的畫面位置（框進最多人），再平滑
    const ctx = (i: number) => {
      const f = rideStart + i;
      const ev = evals[f]!;
      const subject = ev.subject;
      if (!subject) return null;
      const base = droneHeightForSpeed(preset, speeds[f]!);
      const mates = ev.riders.filter((r) => r.active && r.opacity > 0.05 && r.id !== subject.id);
      return {
        ordered: teamFitOrder(subject, mates),
        base: { yaw: yaws[i]!, pitchDeg: preset.pitchDeg, fovDeg: preset.fovDeg, minH: base, maxH: Math.max(tf.maxM, droneFitMaxHeight(preset, base)), hud },
      };
    };
    const ctxs = Array.from({ length: nRide }, (_, i) => ctx(i));
    const rawNdc = ctxs.map((c) => (c && c.ordered.length > 1 ? chooseTeamNdcY(c.ordered, c.base, options).ndcY : options[0]!));
    // 位置往上移（ndcY 大）是為了放後面的人：取前後 DRONE_TEAM_NDC_SMOOTH_S 的最大值再平滑，車手在畫面上不會幾秒就上下換位
    const wn = Math.round(DRONE_TEAM_NDC_SMOOTH_S * fps);
    const ndcStep = DRONE_TEAM_NDC_RATE_PER_S / fps;
    const smoothNdc = limitRiseFall(smoothSymmetric(windowMax(rawNdc, wn, wn), wn), ndcStep);
    // 跟拍結束（抵達終點）時回到預設位置：終點拉遠與「抵達終點」橫幅的構圖都以預設位置為起點（同樣的速率往下收）
    for (let i = 0; i < nRide; i++) smoothNdc[i] = Math.min(smoothNdc[i]!, options[0]! + (nRide - 1 - i) * ndcStep);
    // 第 2 步：平滑後的位置下，框得進的人與需要的鏡高；鏡高取前後 2.5 秒最大值再平滑（有人進出邊界時不抽動）
    const rawFit: number[] = [];
    for (let i = 0; i < nRide; i++) {
      const c = ctxs[i];
      ndcYs[i] = smoothNdc[i]!;
      if (!c) {
        rawFit.push(0);
        continue;
      }
      const r = teamFitAt({ ordered: c.ordered, ndcY: ndcYs[i]!, ...c.base });
      rawFit.push(r.heightM);
      fitFramed[i] = r.ids.length - 1;
    }
    const w = Math.round(DRONE_TEAM_FIT_WINDOW_S * fps);
    const smoothed = smoothSymmetric(windowMax(rawFit, w, w), w);
    for (let i = 0; i < nRide; i++) fitHeights[i] = smoothed[i]!;
  } else if (preset.groupFit) {
    const rawFit: number[] = [];
    for (let i = 0; i < nRide; i++) {
      const f = rideStart + i;
      const ev = evals[f]!;
      const subject = ev.subject;
      if (!subject) {
        rawFit.push(0);
        continue;
      }
      const base = droneHeightForSpeed(preset, speeds[f]!);
      const mates = ev.riders.filter((r) => r.active && r.opacity > 0.05 && r.id !== subject.id);
      const g = groupFitHeight({
        subject,
        mates,
        yaw: yaws[i]!,
        pitchDeg: preset.pitchDeg,
        fovDeg: preset.fovDeg,
        ndcY: preset.subjectNdcY,
        minH: base,
        maxH: droneFitMaxHeight(preset, base),
        hud,
      });
      rawFit.push(g.heightM);
      fitFramed[i] = g.framed;
    }
    const w = Math.round(DRONE_FIT_WINDOW_S * fps);
    const smoothed = smoothSymmetric(windowMax(rawFit, w, w), w);
    for (let i = 0; i < nRide; i++) fitHeights[i] = smoothed[i]!;
  }

  // ── 第 4 趟：每格需要的鏡高與鏡距（地形淨空與視線，預判往前 1.5 秒） ──
  const needH: number[] = [];
  const needB: number[] = [];
  for (let i = 0; i < nRide; i++) {
    const f = rideStart + i;
    const a = anchors[f]!;
    const yaw = yaws[i]!;
    const hx = Math.sin(yaw);
    const hz = Math.cos(yaw);
    const desiredH = Math.max(droneHeightForSpeed(preset, speeds[f]!), fitHeights[i]!);
    const desiredB = desiredH / tanPitch(preset.pitchDeg);
    const unblocked = unblockCameraLineOfSight({
      terrain: adapted.nearTerrain,
      corridorXZ: buildLocalRoadCorridorXZ(adapted.route, dists[f]!),
      anchorX: a[0],
      anchorY: a[1],
      anchorZ: a[2],
      hx,
      hz,
      rx: -hz,
      rz: hx,
      desiredBackDist: desiredB,
      desiredCamHeight: desiredH,
      desiredSideOffset: 0,
      subjectPoints: [[a[0], a[1] + 1.5, a[2]]],
      minGroundClearanceM: preset.minGroundClearanceM,
    });
    // 鏡頭正下方的地形也要夠低（山坡接近鏡頭時提前抬高）
    const groundUnder = opts.heightAt(a[0] - hx * desiredB, a[2] - hz * desiredB) + preset.minGroundClearanceM - a[1];
    needH.push(Math.max(unblocked.camY - a[1], desiredH, groundUnder));
    needB.push(Math.max(unblocked.effectiveBackDist, 8.5));
  }
  const ahead = Math.round(DRONE_CLEARANCE_LOOKAHEAD_S * fps);
  const behind = Math.round(DRONE_CLEARANCE_LOOKBEHIND_S * fps);
  const targetH = windowMax(needH, behind, ahead);

  // ── 第 5 趟：彈簧過渡，組成鏡頭 ──
  if (nRide > 0) {
    let h = targetH[0]!;
    let vh = 0;
    let b = h / tanPitch(preset.pitchDeg);
    let vb = 0;
    for (let i = 0; i < nRide; i++) {
      const f = rideStart + i;
      const a = anchors[f]!;
      const yaw = yaws[i]!;
      const hx = Math.sin(yaw);
      const hz = Math.cos(yaw);
      // 鏡距跟著鏡高維持預設俯角；被遮擋拉近時俯角變大（山區自動調陡），限制在 [pitchMinDeg, pitchMaxDeg]
      const wantB = clamp(
        Math.min(needB[i]!, targetH[i]! / tanPitch(preset.pitchDeg)),
        targetH[i]! / tanPitch(preset.pitchMaxDeg),
        targetH[i]! / tanPitch(preset.pitchMinDeg),
      );
      const sh = stepCriticallyDamped(h, vh, targetH[i]!, DRONE_SPRING_OMEGA, dt);
      const sb = stepCriticallyDamped(b, vb, wantB, DRONE_SPRING_OMEGA, dt);
      h = sh.value;
      vh = sh.velocity;
      b = sb.value;
      vb = sb.velocity;
      // 硬性保證：高度不低於當格的需求，俯角在範圍內
      const hh = Math.max(h, needH[i]!);
      const bb = clamp(b, hh / tanPitch(preset.pitchMaxDeg), hh / tanPitch(preset.pitchMinDeg));
      const pos: [number, number, number] = [a[0] - hx * bb, a[1] + hh, a[2] - hz * bb];
      pos[1] = Math.max(pos[1], opts.heightAt(pos[0], pos[2]) + preset.minGroundClearanceM);
      const pitchDeg = (Math.atan2(pos[1] - a[1], bb) * 180) / Math.PI;
      const target = reprojectTargetAfterTerrainClamp({
        camPos: pos,
        subjectPos: [a[0], a[1] + 1.5, a[2]],
        yaw,
        lookDistanceM: bb + 60,
        fovDeg: preset.fovDeg,
        desiredSubjectNdcY: ndcYs[i]!,
      });
      frames[f] = { ...make(f, f < rideSeg.endFrame ? 'ride' : 'ascend', pos, target, yaw, pitchDeg, fitFramed[i]!), subjectNdcY: ndcYs[i]! };
    }
  }

  // ── 終點慶祝：跟拍到被跟拍對象抵達之後，才從跟拍姿態平滑升高、拉遠、微微繞行，把到終點的車手都框進來 ──
  if (finishSeg.endFrame > finishSeg.startFrame && finishSeg.startFrame > rideStart) {
    const startF = finishSeg.startFrame;
    const endF = Math.min(total, finishSeg.endFrame) - 1;
    const lastFollow = frames[startF - 1]!;
    const endRiders = evals[endF]!.riders.filter((r) => r.active && r.opacity > 0.05);
    let gx = lastFollow.base[0];
    let gz = lastFollow.base[2];
    if (endRiders.length > 0) {
      gx = endRiders.reduce((sum, r) => sum + r.worldX, 0) / endRiders.length;
      gz = endRiders.reduce((sum, r) => sum + r.worldZ, 0) / endRiders.length;
    }
    const gy = opts.heightAt(gx, gz) + PAINTED_ROAD_ELEVATION_OFFSET_M;
    const fin = adapted.finishPoint;
    // 終點標記離車手停下的位置不遠時一起框進來；車手的資料在終點前結束時，終點標記在前方，朝它轉過去
    const finDist = Math.hypot(fin.x - gx, fin.z - gz);
    const finClose = finDist <= 700;
    const sweepMax = toRad(DRONE_FINISH_MAX_SWEEP_DEG);
    let yawF = lastFollow.yaw;
    if (finClose && finDist > 60) yawF = lastFollow.yaw + clamp(wrapAngleRad(Math.atan2(fin.x - gx, fin.z - gz) - lastFollow.yaw), -sweepMax, sweepMax);
    const framePts: Vec3[] = endRiders.map((r) => [r.worldX, r.worldY + 2.35, r.worldZ] as Vec3);
    if (finClose) framePts.push([fin.x, fin.y + 8, fin.z]);
    const fitF = fitMinHeight({
      anchor: [gx, gy, gz],
      yaw: yawF,
      pitchDeg: DRONE_FINISH_PITCH_DEG,
      fovDeg: preset.fovDeg,
      ndcY: hud ? DRONE_FINISH_NDC_Y : 0,
      points: framePts.length > 0 ? framePts : [[gx, gy + 2, gz]],
      minH: lastFollow.heightM * DRONE_FINISH_MIN_RISE,
      maxH: Math.max(preset.heightMaxM * 2.4, lastFollow.heightM * 2),
      // 終點的橫幅也不能蓋住車手；每位車手都有名牌（名字＋瓦數）
      hud: hud ? { obstacles: [...hud.obstacles, FINISH_BANNER_RECT] } : undefined,
      headroomPx: framePts.map((_, i) => (i < endRiders.length ? RIDER_LABEL_HEADROOM_SUBJECT_PX : 0)),
    });
    const hF = fitF.heightM;
    const h0 = lastFollow.heightM;
    const pitch0 = lastFollow.pitchDeg;
    const span = Math.max(1, endF - startF);
    // ── T-30-04 C：拉遠看全程。軌跡取場景的 tracks（已套用隱私過濾），抽稀後交給 planOverview ──
    const overviewRiders =
      opts.freeRide && opts.riderId !== null
        ? adapted.riders.filter((r) => r.riderId === opts.riderId)
        : adapted.riders;
    const ridersForOverview = overviewRiders.length > 0 ? overviewRiders : adapted.riders;
    const perRider = Math.max(150, Math.floor(900 / Math.max(1, ridersForOverview.length)));
    const trackLines: Vec3[][] = ridersForOverview.map((r) =>
      decimateTrackPoints(r.points, perRider).map((p) => [p.x, opts.heightAt(p.x, p.z), p.z] as Vec3),
    );
    const holdFrames = preset.finishOverview ? Math.min(Math.round(preset.finishOverview.holdS * fps), Math.max(0, endF - startF - 1)) : 0;
    const zoomFrames = endF - startF + 1 - holdFrames;
    const a0 = anchors[startF]!;
    const subjectHead: Vec3 = [a0[0], a0[1] + 2.35, a0[2]];
    const zoom = preset.finishOverview
      ? planFinishZoom({
          tracks: trackLines,
          subjectAnchors: Array.from({ length: zoomFrames }, (_, i) => anchors[startF + i]!),
          subjectHead,
          lastFollow: { yaw: lastFollow.yaw, heightM: h0, pitchDeg: pitch0, ndcY: lastFollow.subjectNdcY ?? preset.subjectNdcY },
          fovDeg: preset.fovDeg,
          hud,
          northUp: preset.finishOverview.northUp,
        })
      : null;
    if (zoom) {
      for (let f = startF; f <= endF; f++) {
        const z = zoom.frames[Math.min(zoom.frames.length - 1, f - startF)]!;
        const bb = z.heightM / tanPitch(z.pitchDeg);
        const pos: Vec3 = [z.anchor[0] - Math.sin(z.yaw) * bb, z.anchor[1] + z.heightM, z.anchor[2] - Math.cos(z.yaw) * bb];
        pos[1] = Math.max(pos[1], opts.heightAt(pos[0], pos[2]) + preset.minGroundClearanceM);
        const target = overviewTarget(pos, [z.anchor[0], z.anchor[1] + 1.5, z.anchor[2]], z.yaw, preset.fovDeg, z.ndcY);
        const fr = make(f, 'finish', pos, target, z.yaw, (Math.atan2(pos[1] - z.anchor[1], bb) * 180) / Math.PI, 0);
        const above = pos[1] - opts.heightAt(z.anchor[0], z.anchor[2]);
        frames[f] = { ...fr, heightM: above, overview: overviewWeight(above) };
      }
    }
    for (let f = startF; f <= endF && !zoom; f++) {
      const e = easeInOutCubic((f - startF) / span);
      const a = anchors[f]!;
      const tgt: Vec3 = [lerp(a[0], gx, e), lerp(a[1], gy, e), lerp(a[2], gz, e)];
      const yaw = lerp(lastFollow.yaw, yawF, e);
      const hh = lerp(h0, hF, e);
      const pitch = lerp(pitch0, DRONE_FINISH_PITCH_DEG, e);
      const bb = hh / tanPitch(pitch);
      const hx = Math.sin(yaw);
      const hz = Math.cos(yaw);
      const pos: Vec3 = [tgt[0] - hx * bb, tgt[1] + hh, tgt[2] - hz * bb];
      pos[1] = Math.max(pos[1], opts.heightAt(pos[0], pos[2]) + preset.minGroundClearanceM);
      const target = reprojectTargetAfterTerrainClamp({
        camPos: pos,
        subjectPos: [tgt[0], tgt[1] + 1.5, tgt[2]],
        yaw,
        lookDistanceM: bb + 60,
        fovDeg: preset.fovDeg,
        desiredSubjectNdcY: lerp(lastFollow.subjectNdcY ?? preset.subjectNdcY, hud ? DRONE_FINISH_NDC_Y : 0, e),
      });
      frames[f] = make(f, 'finish', pos, target, yaw, (Math.atan2(pos[1] - tgt[1], bb) * 180) / Math.PI, endRiders.length > 1 ? endRiders.length - 1 : 0);
    }
  }

  // ── 片頭：從高空往下降到騎乘起點的構圖 ──
  const first = frames[rideStart] ?? frames[Math.min(total - 1, introSeg.endFrame)]!;
  if (introSeg.endFrame > 0 && first) {
    const hi = clamp(Math.max(900, first.heightM * 5), 900, 2600);
    const hxs = Math.sin(first.yaw);
    const hzs = Math.cos(first.yaw);
    const startBase = first.base;
    const highPos: [number, number, number] = [startBase[0] - hxs * hi * 0.28, startBase[1] + hi, startBase[2] - hzs * hi * 0.28];
    const highTarget: [number, number, number] = [startBase[0] + hxs * hi * 0.1, startBase[1], startBase[2] + hzs * hi * 0.1];
    for (let f = 0; f < introSeg.endFrame; f++) {
      const u = easeInOutCubic(f / Math.max(1, introSeg.endFrame));
      const pos: [number, number, number] = [lerp(highPos[0], first.position[0], u), lerp(highPos[1], first.position[1], u), lerp(highPos[2], first.position[2], u)];
      const target: [number, number, number] = [lerp(highTarget[0], first.target[0], u), lerp(highTarget[1], first.target[1], u), lerp(highTarget[2], first.target[2], u)];
      frames[f] = make(f, 'intro', pos, target, first.yaw, lerp(80, first.pitchDeg, u), first.groupSize);
    }
  }
  return frames;
}

/** 純數學投影：世界座標 → 畫面像素（與 DeterministicCamera 相同的 lookAt 與透視），不依賴 three */
export function projectToScreen(
  pose: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>,
  point: readonly [number, number, number],
  width: number,
  height: number,
): { x: number; y: number; depth: number } {
  const [px, py, pz] = pose.position;
  let fx = pose.target[0] - px;
  let fy = pose.target[1] - py;
  let fz = pose.target[2] - pz;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  // right = forward × up(0,1,0)
  let rx = fy * 0 - fz * 1;
  let ry = fz * 0 - fx * 0;
  let rz = fx * 1 - fy * 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  // up' = right × forward
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;
  const dx = point[0] - px;
  const dy = point[1] - py;
  const dz = point[2] - pz;
  const depth = dx * fx + dy * fy + dz * fz;
  const cx = dx * rx + dy * ry + dz * rz;
  const cy = dx * ux + dy * uy + dz * uz;
  const tanHalf = Math.tan(((pose.fov * Math.PI) / 180) / 2);
  const ndcX = cx / (depth * tanHalf * (width / height));
  const ndcY = cy / (depth * tanHalf);
  return { x: (ndcX * 0.5 + 0.5) * width, y: (-ndcY * 0.5 + 0.5) * height, depth };
}
