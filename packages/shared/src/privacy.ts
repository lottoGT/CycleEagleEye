/**
 * 車手位置隱私（2026-11-27 使用者要求）：避免住家等地點被其他人追蹤。
 *
 * 兩種規則，都只影響「給其他人看的」資料；車手本人永遠看得到自己的完整資料，原始紀錄照常保存在本機：
 *
 * 1. 起終點隱私（RideEvent.privacyEndpointM，預設 PRIVACY_ENDPOINT_DEFAULT_M）：
 *    - 起點：車手累計騎乘距離（riddenM）還沒超過這個距離前，即時快照不送他的位置（不放進 states，名次板顯示「尚未出發」）。
 *    - 終點：活動結束或車手完成約騎後，重播、回顧、影片、騎乘紀錄的軌跡把最後這段拿掉。即時進行中無法預知終點，不處理。
 *    - 0 = 關閉。
 *    - 距離由主辦人設定；要不要隱藏起點、終點由每位車手各自決定（RiderPrivacyZones.hideStart／hideEnd，預設都隱藏）。
 *      活動距離為 0 時兩個開關都無效。
 *
 * 2. 車手自訂隱私區（PrivacyZone，每位車手最多 PRIVACY_ZONES_MAX 個，圓形）：
 *    - 位置落在任一區內：即時快照凍結在進區前最後一個公開位置（同 RiderState.trackingPaused 的凍結方式，但不標示原因）；
 *      重播、回顧、影片、騎乘紀錄的軌跡拿掉區內的點。
 *    - 隱私區本身只有車手本人看得到：不可出現在 Rider、快照、主辦人頁或任何公開回應。
 *
 * 主辦人與觀戰者看到的都是套用後的結果；server 在對外送出與產生回顧資料時套用，不依賴前端過濾。
 */
import { z } from 'zod';

export const PRIVACY_ENDPOINT_DEFAULT_M = 300;
export const PRIVACY_ZONES_MAX = 3;

export const PrivacyZone = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  /** 半徑（公尺） */
  radiusM: z.number().int().min(100).max(1000),
  /** 車手自己看的標籤，例如「家」；不會給別人看 */
  label: z.string().trim().max(20).optional(),
});
export type PrivacyZone = z.infer<typeof PrivacyZone>;

/**
 * GET／PUT API.riderPrivacyZones（只有車手本人 Bearer）。
 * - zones：PUT 整組取代。
 * - hideStart／hideEnd：車手自己決定是否隱藏起點、終點那一段（距離是活動的 privacyEndpointM）。
 *   GET 一定回傳兩個值（沒設定過 = true）；PUT 沒帶就維持原值。只有本人看得到，不可出現在 Rider、快照或其他公開回應。
 */
export const RiderPrivacyZones = z.object({
  zones: z.array(PrivacyZone).max(PRIVACY_ZONES_MAX),
  hideStart: z.boolean().optional(),
  hideEnd: z.boolean().optional(),
});
export type RiderPrivacyZones = z.infer<typeof RiderPrivacyZones>;
