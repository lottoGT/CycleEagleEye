import type { RecapMapLayer, RecapScene, RecapVideoTemplate } from '@cgel/shared';
import type { PaintedTimelineSummary } from '../../../../../apps/video/src/painted/types.js';

export type { PaintedTimelineSummary };

/** 給人看的失敗原因；擷取器與合成器丟這個錯誤時，訊息會直接顯示在工作的 error 欄位 */
export class VideoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoError';
  }
}

/**
 * 場景或地圖資料還沒取齊（公用 Overpass 忙碌或回傳錯誤）：不是影片本身的錯。
 * VideoService 收到這個錯誤不會把工作標成失敗，而是進入 waiting_map、背景自動重試。
 */
export class MapDataPendingError extends VideoError {
  constructor(
    message: string,
    /** 內部診斷用（只寫 log，不給使用者看） */
    readonly detail: readonly string[] = [],
  ) {
    super(message);
    this.name = 'MapDataPendingError';
  }
}

export interface VideoJobContext {
  jobId: string;
  eventId: string;
  riderId: string | null;
  template: RecapVideoTemplate;
}

/** 3D 地圖版（recap-map3d）渲染請求：公版跟領騎人，個人版（riderId）整段重新渲染、跟這位車手 */
export interface Map3dRequest extends VideoJobContext {
  /** 只傳活動設定的遮罩距離，場景與軌跡仍只含公開點。 */
  privacyEndpointM: number;
  scene: RecapScene;
  map: RecapMapLayer;
  /** 公版：RideEvent.leaderRiderId；沒指定為 null（跟主集團最前面） */
  leaderRiderId: string | null;
  outFile: string;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

export interface Map3dResult {
  durationMs: number;
}

/** 3D 地圖版紀念片渲染器 */
export interface Map3dRenderer {
  render(req: Map3dRequest): Promise<Map3dResult>;
}

/** 手繪風公版（recap-painted）渲染請求 */
export interface PaintedBaseRequest extends VideoJobContext {
  scene: RecapScene;
  /** 真實地圖圖層（建物、綠地、水域、道路）；手繪版依它建模沿線環境 */
  map: RecapMapLayer;
  leaderRiderId?: string | null;
  /** 隱私端點遮罩距離（公尺），與 3D 地圖版共用等速時間軸完賽線判定 */
  privacyEndpointM?: number;
  /** 主辦人上傳的公開活動照片（對齊路線或拍攝時間停格插入公版） */
  photos?: PaintedPersonalPhotoInput[];
  outFile: string;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

export interface PaintedBaseResult {
  durationMs: number;
  timeline: PaintedTimelineSummary;
}

/** 手繪風個人照片版（recap-personal）的照片輸入（使用本機檔案路徑，絕不公開照片） */
export interface PaintedPersonalPhotoInput {
  id: string;
  filePath: string;
  routeDistM: number | null;
  takenAt?: number | null;
  caption: string | null;
  uploaderName: string;
}

/** 手繪風個人照片版渲染請求 */
export interface PaintedPersonalRequest extends VideoJobContext {
  baseVideoFile: string;
  timeline: PaintedTimelineSummary;
  photos: PaintedPersonalPhotoInput[];
  outFile: string;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

export interface PaintedPersonalResult {
  durationMs: number;
}

/** 手繪風紀念片渲染器（公版 recap-painted 與個人版 recap-personal） */
export interface PaintedRenderer {
  renderBase(req: PaintedBaseRequest): Promise<PaintedBaseResult>;
  renderPersonal(req: PaintedPersonalRequest): Promise<PaintedPersonalResult>;
}
