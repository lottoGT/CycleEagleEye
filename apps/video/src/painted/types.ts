/**
 * 手繪風團騎紀念片（recap-painted）與個人照片版（recap-personal）型別定義。
 * 核心場景輸入嚴格採用 @cgel/shared 的 RecapScene 契約，不自行擴充或修改契約。
 * composition id 與 props 形狀（RecapPaintedProps / RecapPersonalProps）維持不變。
 */
import type { RecapMapLayer, RecapScene, RecapWeatherKind } from '@cgel/shared';

export type PaintedSegmentKind =
  | 'intro'
  | 'ride'
  | 'ascend'
  | 'finish'
  | 'board-kom'
  | 'board-marker'
  | 'board-power'
  | 'board-endurance'
  | 'outro';

export interface PaintedTimelineSegment {
  kind: PaintedSegmentKind;
  startMs: number;
  endMs: number;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
  /** 僅 kind === 'board-marker' 時對應 scene.boards.markers 的索引 */
  markerIndex?: number;
}

export type ScheduledPlaceKind = 'landmark' | 'township' | 'peak';

export interface ScheduledPlaceTitle {
  name: string;
  kind: ScheduledPlaceKind;
  distM: number;
  priority: number;
  /** 山峰海拔（僅 kind === 'peak' 且有海拔時填寫） */
  eleM?: number | null;
  startMs: number;
  endMs: number;
  startFrame: number;
  endFrame: number;
}

export interface DistVideoMsSample {
  distM: number;
  videoMs: number;
}

export interface ActivityTimeVideoMsSample {
  activityMs: number;
  videoMs: number;
}

export interface PaintedTimeline {
  /** 位置平滑取樣超過車手截斷時間時，沿用最後公開位置，避免淡出前倒退。 */
  holdAtTrackCut?: boolean;
  fps: number;
  totalDurationMs: number;
  totalFrames: number;
  /** 活動軌跡時間窗（epoch ms） */
  activityStartMs: number;
  activityEndMs: number;
  /** 總路線長度（公尺，無路線時為推估移動總距離） */
  totalRouteDistM: number;
  segments: PaintedTimelineSegment[];
  placeTitles: ScheduledPlaceTitle[];
  /** 主集團里程 → 影片毫秒的單調遞增查表（可序列化，供個人版使用） */
  distToVideoMsSamples: DistVideoMsSample[];
  /** 活動真實時間 → 影片毫秒的單調遞增查表（供無 GPS 照片依拍攝時間對齊） */
  activityTimeToVideoMsSamples?: ActivityTimeVideoMsSample[];
  /** 終點慶祝結束的影片時刻（無位置照片的插入點） */
  finishEndMs: number;
  finishEndFrame: number;
  /** 純函式：主集團騎到指定里程 distM 時對應的影片毫秒 */
  videoMsAtRouteDist: (distM: number) => number;
  /** 輔助查詢：指定影片毫秒對應的活動真實時間（epoch ms） */
  activityTimeAtVideoMs: (videoMs: number) => number;
  /** 輔助查詢：指定活動真實時間對應的影片毫秒（嚴格單調遞增） */
  videoMsAtActivityTime?: (activityMs: number) => number;
}

/** 可序列化的時間軸摘要，透過 JSON inputProps 傳給 recap-personal（不重算 3D） */
export interface PaintedTimelineSummary {
  fps: number;
  totalDurationMs: number;
  totalFrames: number;
  finishEndMs: number;
  finishEndFrame: number;
  distToVideoMsSamples: DistVideoMsSample[];
  activityTimeToVideoMsSamples?: ActivityTimeVideoMsSample[];
}

export interface RecapPaintedProps {
  scene: RecapScene;
  /** 可選領騎人 ID：有設定且在線上時，鏡頭與時間軸跟隨領騎人 */
  leaderRiderId?: string | null;
  /** 個人版可選車手 ID；公版為 null */
  riderId?: string | null;
  /** 隱私端點遮罩距離（公尺），用於等速時間軸完賽線判定 */
  privacyEndpointM?: number;
  /** 真實地圖圖層（建物、綠地、水域、道路）；沒有就只畫手繪地形與隨機種的樹 */
  map?: RecapMapLayer;
}

export interface RecapPersonalPhoto {
  id: string;
  /** 路線里程（公尺）；沒有路線位置時為 null */
  routeDistM: number | null;
  /** 拍攝時間（epoch ms）；無 GPS 時用來對齊活動時間軸，兩者皆無才排在終點慶祝後 */
  takenAt?: number | null;
  caption: string | null;
  uploaderName: string;
  /** 圖片網址或 staticFile 檔名 */
  imageUrl: string;
}

export interface RecapPersonalProps {
  /** 公版 MP4 的路徑（staticFile 檔名或 http(s) URL） */
  baseVideoSrc: string;
  /** 個人照片清單（上限 RECAP_PERSONAL_PHOTOS_MAX 張） */
  photos: RecapPersonalPhoto[];
  /** 由 buildPaintedTimeline(scene) 產出的時間軸摘要 */
  timeline: PaintedTimelineSummary;
}

export interface PersonalPhotoInsert {
  photo: RecapPersonalPhoto;
  /** 在公版影片中停格的毫秒位置 */
  baseMs: number;
  /** 在公版影片中停格的格數位置 */
  baseFrame: number;
  /** 在個人版輸出時間軸中開始的格數 */
  outputStartFrame: number;
  /** 停格長度（格數） */
  pauseFrames: number;
  /** 是否為無位置照片（排於終點慶祝後、排行榜前） */
  afterFinish: boolean;
}

export interface PersonalVideoSlice {
  kind: 'play' | 'freeze';
  /** 個人版輸出起始格 */
  outputStartFrame: number;
  /** 本段長度（格數） */
  durationFrames: number;
  /** 公版起始格（play）或停格格號（freeze） */
  baseFrame: number;
  /** 僅 kind='freeze' 時有值 */
  photo?: RecapPersonalPhoto;
  afterFinish?: boolean;
}

export interface PersonalPhotoPlan {
  fps: number;
  baseTotalFrames: number;
  outputTotalFrames: number;
  outputDurationMs: number;
  inserts: PersonalPhotoInsert[];
  slices: PersonalVideoSlice[];
}

export type EffectiveWeatherKind = RecapWeatherKind;
