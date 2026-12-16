/**
 * 活動回顧與紀念影片的契約（2026-11-25 使用者決定）。
 *
 * - 車手與主辦人可以上傳照片，照片會貼在路線上的拍攝位置。
 *   位置判斷順序：照片內的 GPS → 用拍攝時間對上傳者的軌跡 → 上傳者手動點地圖。
 * - 回顧動畫：全隊光點依重播軌跡追逐；經過照片位置時停 RECAP_PHOTO_PAUSE_MS、跳出照片；
 *   到終點時鏡頭盤旋一圈、放煙火，最後顯示成績卡。
 * - 成績卡只放「自己的」數字：距離、爬升、時間、最佳 1／3／5／20 分鐘平均功率。
 *   功率是估算時要標「估」；沒有資料就是 null，不造假。
 * - 影片由主機（Mac）在背景產生 MP4，排隊處理；每位車手只能產生、下載自己的版本，
 *   主辦人可以另外產生不含個人數據的團體版。
 * - 影片的 3D 底圖不可使用 Google Photorealistic 3D Tiles：Google 的條款禁止把地圖內容匯出到服務以外，
 *   宣傳影片也只限 30 秒以內。影片改用 Cesium World Terrain 搭配可錄製的影像圖層，畫面角落要燒入版權標示。
 */
import { z } from 'zod';
import { RecapMarkerBoard } from './recapScene.js';
import { ReplayFrame } from './schemas.js';

// ───────────────────────── 常數 ─────────────────────────

/** 上傳前由瀏覽器把照片縮到長邊不超過這個像素，並轉成 JPEG（canvas 會順便去掉所有 EXIF） */
export const RECAP_PHOTO_MAX_EDGE_PX = 2048;
/** 伺服器接受的單張照片大小上限（縮圖後的 JPEG） */
export const RECAP_PHOTO_MAX_BYTES = 3 * 1024 * 1024;
/**
 * 每位車手每場預設最多幾張（2026-11-25 使用者決定 8 張）。主辦人不受這個限制，但受每場上限。
 * 主辦人可以用 RideEvent.recapPhotosPerRider 調整，範圍 0..RECAP_PHOTOS_PER_RIDER_LIMIT。
 */
export const RECAP_PHOTOS_PER_RIDER_MAX = 8;
/** 主辦人可設定的每人照片張數上限（與 schemas.ts 的 RideEvent.recapPhotosPerRider 同步） */
export const RECAP_PHOTOS_PER_RIDER_LIMIT = 30;
export const RECAP_PHOTOS_PER_EVENT_MAX = 200;
export const RECAP_CAPTION_MAX_CHARS = 40;
/** 用拍攝時間對軌跡時，照片時間與最近一筆軌跡的最大差距；超過就要上傳者手動點位置 */
export const RECAP_TIME_MATCH_MAX_GAP_MS = 5 * 60_000;
/** 回顧動畫經過照片時停留多久 */
export const RECAP_PHOTO_PAUSE_MS = 2000;
/** 回顧動畫的光點移動段（不含照片停留與終點盤旋）壓縮成多長 */
export const RECAP_RIDE_SEGMENT_MS = 60_000;
/** 終點盤旋一圈加煙火的長度 */
export const RECAP_FINISH_ORBIT_MS = 8000;
/** 成績卡停留多久 */
export const RECAP_STATS_CARD_MS = 6000;
/** 成績卡的最佳平均功率視窗（秒）：1、3、5、20 分鐘 */
export const RECAP_BEST_POWER_WINDOWS_S = [60, 180, 300, 1200] as const;
/** 影片規格：直式，方便手機分享 */
export const RECAP_VIDEO_WIDTH = 1080;
export const RECAP_VIDEO_HEIGHT = 1920;
export const RECAP_VIDEO_FPS = 30;
/**
 * @deprecated 2026-11-26 使用者決定影片檔保存在本機、不自動刪除；只有對外下載連結依 EXTERNAL_LINK_TTL_AFTER_END_MS 失效。
 * 留著這個常數只為了相容，server 不可以再用它刪檔。
 */
export const RECAP_VIDEO_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** 影片片頭、片尾長度（Remotion 模板）；中間是回顧畫面（RECAP_RIDE_SEGMENT_MS＋照片停留＋終點盤旋＋成績卡） */
export const RECAP_VIDEO_INTRO_MS = 3000;
export const RECAP_VIDEO_OUTRO_MS = 3000;
/** 影片產生器開回顧頁時用的渲染憑證：網址參數名稱與有效期限（只能讀該活動的 RecapData 與照片） */
export const RECAP_RENDER_TOKEN_PARAM = 'rt';
export const RECAP_RENDER_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
/** 同一時間只錄一支影片，排隊上限（超過回 429 video_queue_full） */
export const RECAP_VIDEO_QUEUE_MAX = 20;

// ───────────────────────── 照片 ─────────────────────────

/** gps = 照片內的座標；time = 拍攝時間對上傳者軌跡；manual = 上傳者在地圖上點的 */
export const RecapPhotoPlacement = z.enum(['gps', 'time', 'manual']);
export type RecapPhotoPlacement = z.infer<typeof RecapPhotoPlacement>;

export const RecapPhoto = z.object({
  id: z.string(),
  eventId: z.string(),
  uploader: z.object({
    kind: z.enum(['rider', 'host']),
    /** kind = rider 時為車手 id */
    riderId: z.string().nullable(),
    /** 顯示用名稱（車手暱稱，主辦人顯示「主辦」） */
    name: z.string(),
  }),
  /** 照片拍攝時間（epoch ms），讀不到為 null */
  takenAt: z.number().nullable(),
  lat: z.number(),
  lng: z.number(),
  /** 投影到路線的里程；活動沒有路線或離路線太遠為 null */
  routeDistM: z.number().nullable(),
  placement: RecapPhotoPlacement,
  caption: z.string().nullable(),
  /** 經伺服器的簽章網址；前端直接放進 <img> */
  imageUrl: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  createdAt: z.number(),
});
export type RecapPhoto = z.infer<typeof RecapPhoto>;

/**
 * POST API.eventRecapPhotos：multipart/form-data，欄位 image（image/jpeg，≤ RECAP_PHOTO_MAX_BYTES）與 meta（本 schema 的 JSON 字串）。
 * EXIF 由瀏覽器在縮圖前讀出來放進 meta；伺服器存檔的 JPEG 不含 EXIF。
 * 伺服器依 gps → takenAt 對軌跡 → manual 的順序決定位置；三者都沒有或對不上時回 422 photo_needs_location，前端請使用者點地圖後重送。
 */
export const UploadRecapPhotoMeta = z.object({
  takenAt: z.number().nullable(),
  gps: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable(),
  manual: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable(),
  caption: z.string().trim().max(RECAP_CAPTION_MAX_CHARS).nullable(),
  /** 主辦人代傳時，用哪位車手的軌跡對拍攝時間；車手上傳時忽略（一律用自己的軌跡） */
  matchRiderId: z.string().nullable().optional(),
});
export type UploadRecapPhotoMeta = z.infer<typeof UploadRecapPhotoMeta>;

/** PATCH API.eventRecapPhoto：上傳者本人或主辦人改位置（改完 placement = manual）或說明 */
export const PatchRecapPhotoRequest = z
  .object({
    manual: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
    caption: z.string().trim().max(RECAP_CAPTION_MAX_CHARS).nullable().optional(),
  })
  .refine((v) => v.manual !== undefined || v.caption !== undefined, { message: '沒有要修改的欄位' });
export type PatchRecapPhotoRequest = z.infer<typeof PatchRecapPhotoRequest>;

/** GET API.eventRecapPhotos：依 routeDistM（沒有就依 takenAt）排序 */
export const RecapPhotosResponse = z.object({ photos: z.array(RecapPhoto) });
export type RecapPhotosResponse = z.infer<typeof RecapPhotosResponse>;

// ───────────────────────── 個人成績 ─────────────────────────

/** meter = 功率計量到的；estimated = 用速度、坡度、體重估算；mixed = 兩者都有；none = 沒有功率資料 */
export const PowerSource = z.enum(['meter', 'estimated', 'mixed', 'none']);
export type PowerSource = z.infer<typeof PowerSource>;

/**
 * 一位車手在一場活動的成績。只給本人（車手 Bearer）與主辦人，不給觀戰者與其他車手。
 * 所有數字取不到就是 null，不填假值。
 */
export const RiderEffort = z.object({
  riderId: z.string(),
  /** 騎乘距離：有路線時為最遠的路線里程，自由騎為累計移動距離 */
  distanceM: z.number().nullable(),
  /** 累計爬升：依路線海拔剖面或裝置海拔計算 */
  elevationGainM: z.number().nullable(),
  /** 第一筆到最後一筆遙測的時間 */
  elapsedMs: z.number().nullable(),
  /** 扣掉停車（速度低於門檻）後的移動時間 */
  movingMs: z.number().nullable(),
  avgMovingSpeedKph: z.number().nullable(),
  /** 抵達終點的名次與時間；沒有路線、自由騎、沒騎到終點為 null */
  finishRank: z.number().int().nullable(),
  finishedAt: z.number().nullable(),
  /** 最佳平均功率（W），key 為 RECAP_BEST_POWER_WINDOWS_S 的秒數字串；資料不足該視窗為 null */
  bestPowerW: z.object({
    '60': z.number().nullable(),
    '180': z.number().nullable(),
    '300': z.number().nullable(),
    '1200': z.number().nullable(),
  }),
  powerSource: PowerSource,
});
export type RiderEffort = z.infer<typeof RiderEffort>;

// ───────────────────────── 回顧資料 ─────────────────────────

/**
 * GET API.eventRecap：回顧動畫需要的全部資料（車手 Bearer、觀戰 ?t=、主辦人 cookie；影片產生器用 ?rt= 渲染憑證）。
 * effort 只有在看的人是該車手本人、主辦人指定車手、或渲染憑證綁定該車手時才有，其他情況為 null。
 */
export const RecapData = z.object({
  event: z.object({
    id: z.string(),
    title: z.string(),
    startsAt: z.number(),
    endsAt: z.number(),
  }),
  /** 路線點（已抽稀）；沒有路線為 null */
  route: z
    .array(z.object({ lat: z.number(), lng: z.number(), eleM: z.number().nullable(), distM: z.number() }))
    .nullable(),
  riders: z.array(z.object({ id: z.string(), name: z.string(), color: z.string(), avatarId: z.string().nullable() })),
  frames: z.array(ReplayFrame),
  photos: z.array(RecapPhoto),
  /** 這份回顧是為哪位車手準備的（成績卡與鏡頭焦點）；團體版為 null */
  focusRiderId: z.string().nullable(),
  effort: RiderEffort.nullable(),
  /** 主辦人設的登山王／衝刺王站點榜（規則見 recapScene.ts 的 RecapMarkerBoard）；沒有站點為 [] 或不帶 */
  markers: z.array(RecapMarkerBoard).optional(),
});
export type RecapData = z.infer<typeof RecapData>;

// ───────────────────────── 影片工作 ─────────────────────────

/**
 * queued 排隊、rendering 產生中、done 完成、failed 失敗（含主辦人取消）。
 * waiting_map：場景或地圖資料還沒取齊（公用 Overpass 忙碌或回傳錯誤）。server 在背景自動重試，資料齊了就接著產生，
 * 主辦人不用再按一次；細節在 RecapVideoJob.mapWait。這個狀態不佔用渲染佇列，不影響其他工作。
 */
export const RecapVideoStatus = z.enum(['queued', 'waiting_map', 'rendering', 'done', 'failed']);
export type RecapVideoStatus = z.infer<typeof RecapVideoStatus>;

/**
 * 等待地圖資料的細節。attempt 是「下一次（或正在進行的）第幾次重試」，從 1 開始。
 * nextRetryAt 是下次重試的時間（epoch ms）；null 表示正在重試。
 * message 是給人看的原因與下一步，不含網址或內部錯誤。
 */
export const RecapVideoMapWait = z.object({
  attempt: z.number().int().min(1),
  nextRetryAt: z.number().nullable(),
  message: z.string(),
});
export type RecapVideoMapWait = z.infer<typeof RecapVideoMapWait>;

/**
 * 影片風格。realistic：Cesium 3D 地形與影像（T-25-06）。
 * cute：手繪動畫風團騎紀念片（apps/video 的 recap-painted／recap-personal）。
 *   - riderId null（只有主辦人）：公版，Remotion 直接算 3D，每場錄一次。
 *   - riderId 為車手：個人照片版 = 最新的公版 + 該車手的照片停格（recap-personal），不重算 3D；
 *     公版還沒完成時回 409 recap_base_not_ready。
 */
/**
 * realistic：舊的 Cesium 錄影「衛星空拍版」，map3d 上線後不接受新工作，舊影片照常下載。
 * map3d：3D 地圖版（規則見 recapMap3d.ts），個人版整段重新渲染、軌跡跟車手自己。
 * cute：手繪風。sunset：three.js 寫實黃昏版（T-26-08，之後才上線；未上線前 400 video_template_unavailable）。
 */
export const RecapVideoTemplate = z.enum(['realistic', 'cute', 'map3d', 'sunset']);
export type RecapVideoTemplate = z.infer<typeof RecapVideoTemplate>;

export const RecapVideoJob = z.object({
  id: z.string(),
  eventId: z.string(),
  /** 個人版為車手 id；團體版（只有主辦人能產生）為 null */
  riderId: z.string().nullable(),
  template: RecapVideoTemplate,
  status: RecapVideoStatus,
  /** 0..1，rendering 時才有 */
  progress: z.number().min(0).max(1).nullable(),
  /** 前面還有幾個工作，queued 時才有 */
  queuePosition: z.number().int().nullable(),
  /** 場景或地圖資料還沒取齊、等待自動重試時才有（status 為 waiting_map，或重試中的 queued／rendering）；其他為 null 或不帶 */
  mapWait: RecapVideoMapWait.nullable().optional(),
  /** 給人看的失敗原因 */
  error: z.string().nullable(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
  /** done 時的下載網址（簽章，有期限） */
  downloadUrl: z.string().nullable(),
  durationMs: z.number().nullable(),
  sizeBytes: z.number().nullable(),
});
export type RecapVideoJob = z.infer<typeof RecapVideoJob>;

/** GET API.eventRecapVideos：車手只看到自己的工作，主辦人看到全部；新的在前 */
export const RecapVideosResponse = z.object({ jobs: z.array(RecapVideoJob) });
export type RecapVideosResponse = z.infer<typeof RecapVideosResponse>;

/**
 * POST API.eventRecapVideos：車手（Bearer）只能產生自己的，body 可省略；主辦人用 riderId 指定，null 為團體版。
 * template 省略時為 map3d。
 * 同一個人、同一個風格、同一組照片已有 queued／rendering／done 的工作時，直接回那個工作，不重複排隊。
 * 照片有增刪時，舊影片保留，可以重新產生。
 */
export const CreateRecapVideoRequest = z.object({
  riderId: z.string().nullable().optional(),
  template: RecapVideoTemplate.default('map3d'),
});
export type CreateRecapVideoRequest = z.infer<typeof CreateRecapVideoRequest>;
