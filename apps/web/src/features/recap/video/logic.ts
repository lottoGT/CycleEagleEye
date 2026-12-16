/**
 * 紀念影片介面的純邏輯：輪詢開關、狀態對應、片長與檔案大小格式、白話錯誤訊息、檔案分享偵測。
 */
import type { RecapPhoto, RecapVideoJob, RecapVideoTemplate } from '@cgel/shared';
import { ApiRequestError } from '../../route-planner/api.js';
import { formatDurationHms } from '../player/statsFormat.js';

export const RECAP_VIDEO_POLL_MS = 5000;

/** 從 PublicConfig 回應判斷紀念影片功能是否開啟；載入失敗或欄位異常一律回傳 false */
export function parseRecapVideoEnabled(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const features = (raw as { features?: unknown }).features;
  if (!features || typeof features !== 'object') return false;
  return (features as { recapVideo?: unknown }).recapVideo === true;
}

/** 只有設定載入完成且為 true 時才顯示紀念影片介面（載入中 null 或 false 都不顯示） */
export function isRecapVideoVisible(flag: boolean | null | undefined): boolean {
  return flag === true;
}

export const RECAP_VIDEO_INFO_TEXT =
  '3D 地圖版：直式 1080×1920，約 1 分半；主辦人的電腦錄製需要一段時間，可以先離開，回來再下載。公版跟著領騎人，個人版跟著你自己。';

export const RECAP_PAINTED_INFO_TEXT =
  '手繪動畫風團騎紀念片（直式 1080×1920）；主辦人產生公版後，車友可下載公版或加上自己的照片合成個人版。';

export function isVideoJobPending(job: Pick<RecapVideoJob, 'status'> | null | undefined): boolean {
  return job?.status === 'queued' || job?.status === 'waiting_map' || job?.status === 'rendering';
}

/** 有任一工作處於 queued、waiting_map 或 rendering 時需要持續輪詢 */
export function shouldPollRecapVideos(jobs: readonly Pick<RecapVideoJob, 'status'>[]): boolean {
  return jobs.some((job) => isVideoJobPending(job));
}

/** 分頁在背景時暫停輪詢；只有存在進行中工作且分頁可見才排程下一次輪詢 */
export function shouldScheduleRecapVideoPoll(
  jobs: readonly Pick<RecapVideoJob, 'status'>[],
  visibilityState: DocumentVisibilityState | string,
): boolean {
  return visibilityState === 'visible' && shouldPollRecapVideos(jobs);
}

/** 從工作列表中選出指定對象（riderId 或 null 團體／公版）與風格的最新工作 */
export function selectTargetVideoJob(
  jobs: readonly RecapVideoJob[],
  riderId: string | null,
  template: RecapVideoTemplate = 'map3d',
): RecapVideoJob | null {
  let latest: RecapVideoJob | null = null;
  for (const job of jobs) {
    if (job.template !== template) continue;
    if (job.riderId !== riderId) continue;
    if (!latest || job.createdAt > latest.createdAt) {
      latest = job;
    }
  }
  return latest;
}

/** 選出最新的手繪版公版工作 */
export function selectCuteBaseJob(jobs: readonly RecapVideoJob[]): RecapVideoJob | null {
  return selectTargetVideoJob(jobs, null, 'cute');
}

/** 選出指定車手最新的手繪版個人照片版工作 */
export function selectCutePersonalJob(
  jobs: readonly RecapVideoJob[],
  riderId: string | null,
): RecapVideoJob | null {
  if (!riderId) return null;
  return selectTargetVideoJob(jobs, riderId, 'cute');
}

/** 計算指定車手自己上傳的照片張數 */
export function countRiderOwnPhotos(
  photos: readonly Pick<RecapPhoto, 'uploader'>[],
  riderId: string | null,
): number {
  if (!riderId) return 0;
  let count = 0;
  for (const p of photos) {
    if (p.uploader.kind === 'rider' && p.uploader.riderId === riderId) count++;
  }
  return count;
}

/** 播放器控制列按鈕摘要狀態：優先顯示進行中的工作，否則顯示已完成可下載的工作 */
export function selectTriggerVideoJob(
  jobs: readonly RecapVideoJob[],
  riderId: string | null,
): RecapVideoJob | null {
  const candidates = [
    selectCutePersonalJob(jobs, riderId),
    selectCuteBaseJob(jobs),
    selectTargetVideoJob(jobs, riderId, 'map3d'),
    selectTargetVideoJob(jobs, riderId, 'realistic'),
  ].filter((j): j is RecapVideoJob => j !== null);

  return (
    candidates.find((j) => j.status === 'rendering') ??
    candidates.find((j) => j.status === 'queued') ??
    candidates.find((j) => j.status === 'waiting_map') ??
    candidates.find((j) => j.status === 'done' && Boolean(j.downloadUrl)) ??
    candidates.find((j) => j.status === 'failed') ??
    candidates[0] ??
    null
  );
}

/** 新增或更新單筆工作，維持最新建立的在前面 */
export function upsertRecapVideoJob(
  jobs: readonly RecapVideoJob[],
  next: RecapVideoJob,
): RecapVideoJob[] {
  const without = jobs.filter((job) => job.id !== next.id);
  return [next, ...without].sort((a, b) => b.createdAt - a.createdAt);
}

export function formatQueuePosition(queuePosition: number | null): string {
  if (queuePosition === null || !Number.isFinite(queuePosition)) {
    return '排隊中';
  }
  return `排隊中，前面還有 ${Math.max(0, Math.floor(queuePosition))} 支`;
}

export function formatRenderPercent(progress: number | null): number {
  if (progress === null || !Number.isFinite(progress)) return 0;
  const clamped = Math.min(1, Math.max(0, progress));
  return Math.round(clamped * 100);
}

export function formatVideoDuration(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) {
    return '—';
  }
  return formatDurationHms(durationMs);
}

export function formatVideoBytes(sizeBytes: number | null): string {
  if (sizeBytes === null || !Number.isFinite(sizeBytes) || sizeBytes < 0) {
    return '—';
  }
  if (sizeBytes < 1024) {
    return `${Math.round(sizeBytes)} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${Math.round(sizeBytes / 1024)} KB`;
  }
  if (sizeBytes < 1024 * 1024 * 1024) {
    return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(sizeBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 倒數用的 mm:ss（超過一小時為 h:mm:ss）；負數與無效值當 0 */
export function formatCountdown(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 1000)) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/**
 * 等待地圖資料的狀態文字：「等待地圖資料（第 N 次重試，下次 mm:ss 後）」；
 * 正在重試時（沒有下次時間）寫「正在重試取得地圖資料（第 N 次）」。
 */
export function formatMapWaitStatus(mapWait: RecapVideoJob['mapWait'], now: number): string {
  if (!mapWait) return '等待地圖資料';
  if (mapWait.nextRetryAt === null) return `正在重試取得地圖資料（第 ${mapWait.attempt} 次）`;
  return `等待地圖資料（第 ${mapWait.attempt} 次重試，下次 ${formatCountdown(mapWait.nextRetryAt - now)} 後）`;
}

/** 主辦人可以取消的工作：等待地圖資料、排隊、產生中 */
export function isVideoJobCancelable(job: Pick<RecapVideoJob, 'status'>): boolean {
  return job.status === 'waiting_map' || job.status === 'queued' || job.status === 'rendering';
}

export function recapVideoStatusLabel(job: RecapVideoJob, now: number = Date.now()): string {
  switch (job.status) {
    case 'queued':
      return job.mapWait ? formatMapWaitStatus(job.mapWait, now) : formatQueuePosition(job.queuePosition);
    case 'waiting_map':
      return formatMapWaitStatus(job.mapWait, now);
    case 'rendering':
      return job.mapWait ? formatMapWaitStatus(job.mapWait, now) : `錄製中 ${formatRenderPercent(job.progress)}%`;
    case 'done':
      return '已完成';
    case 'failed':
      return '產生失敗';
  }
}

export function recapVideoTriggerLabel(job: RecapVideoJob | null, spectator = false): string {
  if (!job) return spectator ? '下載公版' : '紀念影片';
  switch (job.status) {
    case 'queued':
      return job.mapWait ? '等待地圖資料' : '排隊中';
    case 'waiting_map':
      return '等待地圖資料';
    case 'rendering':
      return job.mapWait ? '等待地圖資料' : `錄製 ${formatRenderPercent(job.progress)}%`;
    case 'done':
      return job.downloadUrl ? (spectator ? '下載公版' : '下載影片') : spectator ? '下載公版' : '紀念影片';
    case 'failed':
      return '產生失敗';
  }
}

/** 把伺服器／網路錯誤轉成白話中文訊息 */
export function recapVideoErrorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.code === 'feature_disabled') {
      return '紀念影片功能目前尚未開放。';
    }
    if (err.code === 'ride_not_ended') {
      return '活動還沒結束，結束後才能產生影片。';
    }
    if (err.code === 'recap_base_not_ready') {
      return '手繪版公版還沒完成，請等主辦人產生公版後再試。';
    }
    if (err.code === 'video_template_unavailable') {
      return '這個影片風格已停用，請改用 3D 地圖版或手繪版。';
    }
    if (err.code === 'video_not_cancellable') {
      return '這支影片已經結束，不能取消。';
    }
    if (err.code === 'video_queue_full') {
      return '排隊已滿，請稍後再試。';
    }
    if (err.status === 410 || err.code === 'link_expired') {
      return '這個連結已經過期，請向主辦人索取新的連結或請主辦人重新開放。';
    }
    if (err.status === 401 || err.code === 'unauthorized') {
      return '登入憑證已失效，請重新整理或重新進入頁面。';
    }
    if (err.status === 403 || err.code === 'forbidden') {
      return '沒有權限操作紀念影片。';
    }
    if (err.status === 404) {
      return '找不到這個活動、車手或影片。';
    }
    if (err.code === 'network') {
      return '連不上伺服器，請確認網路後再試。';
    }
    if (err.message) return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return '影片操作失敗，請稍後再試。';
}

export interface ShareCapableNavigator {
  share?: (data: { files?: File[]; title?: string }) => Promise<void>;
  canShare?: (data: { files?: File[] }) => boolean;
}

/** 檢查瀏覽器是否支援透過 Web Share API 分享／存檔 MP4 */
export function canShareVideoFiles(
  nav: ShareCapableNavigator | undefined = typeof navigator !== 'undefined' ? (navigator as ShareCapableNavigator) : undefined,
): boolean {
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') {
    return false;
  }
  if (typeof File !== 'function') return false;
  try {
    const probe = new File([], 'recap.mp4', { type: 'video/mp4' });
    return Boolean(nav.canShare({ files: [probe] }));
  } catch {
    return false;
  }
}

export function videoDownloadFilename(job: Pick<RecapVideoJob, 'id' | 'riderId' | 'template'>): string {
  const short = job.id.slice(0, 8);
  if (job.template === 'cute') {
    return `recap-painted-${job.riderId ? 'rider' : 'base'}-${short}.mp4`;
  }
  return `recap-${job.riderId ? 'rider' : 'team'}-${short}.mp4`;
}

export function videoTemplateBadge(job: Pick<RecapVideoJob, 'riderId' | 'template'>): string {
  if (job.template === 'cute') {
    return job.riderId === null ? '手繪版公版' : '手繪版照片版';
  }
  if (job.template === 'map3d') {
    return job.riderId === null ? '3D 地圖版公版' : '3D 地圖版個人版';
  }
  // 舊的衛星空拍影片（已停用的 realistic 風格）仍可下載，標籤照舊
  return job.riderId === null ? '衛星空拍團體版' : '衛星空拍個人版';
}

export function videoTargetLabel(
  riderId: string | null,
  riderMap: ReadonlyMap<string, { name: string }>,
): string {
  if (riderId === null) return '團體版';
  return riderMap.get(riderId)?.name ?? '車手個人版';
}
