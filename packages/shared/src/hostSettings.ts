/**
 * 主辦人設定（2026-11-26 使用者決定）：主辦人可以自己選擇紀念影片的存放位置，例如外接 SSD。
 * - 存放位置是 server 那台電腦上的資料夾（絕對路徑）。null 為預設（DATA_DIR/recap/videos）。
 * - 影片存成好找的檔名：<資料夾>/<YYYY-MM-DD 活動名稱>/<公版｜照片版-車手名>-<風格>.mp4。
 * - 每支影片在資料庫記錄自己的完整路徑；之後改存放位置，舊影片留在原處，照樣可以下載。
 * - 資料夾不能寫入（例如外接硬碟沒接）時，影片工作失敗並寫清楚原因，**不可以默默改存到別處**；
 *   下載時檔案所在的硬碟沒接，回 409 video_storage_unavailable。
 */
import { z } from 'zod';

export const HostSettings = z.object({
  /** 紀念影片存放資料夾（server 電腦上的絕對路徑）；null 為預設位置 */
  recapVideoDir: z.string().nullable(),
});
export type HostSettings = z.infer<typeof HostSettings>;

/** 一個候選或目前的存放位置的狀態，給設定頁顯示 */
export const StorageLocationStatus = z.object({
  path: z.string(),
  /** 給人看的名稱，例如「預設（專案 data 資料夾）」「外接硬碟 AI-SSD」 */
  label: z.string(),
  exists: z.boolean(),
  writable: z.boolean(),
  /** 剩餘空間（位元組）；取不到為 null */
  freeBytes: z.number().nullable(),
});
export type StorageLocationStatus = z.infer<typeof StorageLocationStatus>;

/** GET API.hostSettings（只有主辦人） */
export const HostSettingsResponse = z.object({
  settings: HostSettings,
  /** 目前實際使用的影片資料夾 */
  current: StorageLocationStatus,
  /** 建議的位置：預設位置，以及 macOS /Volumes 底下已掛載的外接硬碟（不含系統磁碟與 Recovery） */
  suggestions: z.array(StorageLocationStatus),
});
export type HostSettingsResponse = z.infer<typeof HostSettingsResponse>;

/**
 * PATCH API.hostSettings（只有主辦人）：
 * - recapVideoDir 必須是絕對路徑；不存在時 server 會建立；必須可寫入；
 * - 不可以是系統目錄（/、/System、/Library、/usr、/bin、/etc、/private 等）或專案原始碼目錄；
 * - 不合格回 400 invalid_storage_dir 並寫明原因。
 */
export const UpdateHostSettingsRequest = HostSettings.partial();
export type UpdateHostSettingsRequest = z.infer<typeof UpdateHostSettingsRequest>;
