/**
 * 主辦人的騎乘紀錄（2026-11-26 使用者決定）：
 * - 約騎的資料（軌跡、重播、聊天、照片、成績、影片）都保存在本機，不自動刪除，方便日後調閱與編輯。
 * - 對外連結（車手邀請、觀戰、影片下載與分享）在活動結束後 EXTERNAL_LINK_TTL_AFTER_END_MS 失效，
 *   回 410 link_expired；主辦人可以重新開放（從當下起算再一個期限）。資料本身不刪。
 */
import { z } from 'zod';

/** 對外連結在活動結束後多久失效 */
export const EXTERNAL_LINK_TTL_AFTER_END_MS = 7 * 24 * 60 * 60 * 1000;

/** 騎乘紀錄的一筆：一場已結束的活動 */
export const RideLogEntry = z.object({
  eventId: z.string(),
  title: z.string(),
  startsAt: z.number(),
  endsAt: z.number(),
  /** 路線距離與爬升；沒有路線為 null */
  distanceM: z.number().nullable(),
  gainM: z.number().nullable(),
  riderCount: z.number().int(),
  photoCount: z.number().int(),
  videoCount: z.number().int(),
  /** 抽稀後的路線（[lat, lng]，最多約 300 點），用來在總覽地圖畫出騎過哪裡；沒有路線時用主集團軌跡，都沒有為 [] */
  path: z.array(z.tuple([z.number(), z.number()])),
  /** 沿線鄉鎮與地名（場景資料的 places，依里程），沒有就是 [] */
  places: z.array(z.string()),
  /** 對外連結什麼時候失效；主辦人重新開放後會延後 */
  externalLinksExpireAt: z.number(),
});
export type RideLogEntry = z.infer<typeof RideLogEntry>;

/** GET API.hostRideLog（只有主辦人）：已結束的活動，新的在前 */
export const RideLogResponse = z.object({ entries: z.array(RideLogEntry) });
export type RideLogResponse = z.infer<typeof RideLogResponse>;

/** POST API.eventReopenLinks（只有主辦人）：從現在起再開放 EXTERNAL_LINK_TTL_AFTER_END_MS */
export const ReopenLinksResponse = z.object({ externalLinksExpireAt: z.number() });
export type ReopenLinksResponse = z.infer<typeof ReopenLinksResponse>;

/**
 * FinishEvent：POST API.eventFinish（只有主辦人，2026-11-27 使用者要求「活動已完成」按鈕）
 * - 活動進行中（startsAt ≤ now < endsAt）：endsAt 改成 now，之後的行為與自然到 endsAt 完全相同：
 *   server 立刻拒收遙測、向房間廣播 ride_ended、車手端停止定位；對外連結期限照常從新的 endsAt 起算。
 * - 還沒開始（now < startsAt）：409 event_not_started（要取消請用垃圾桶）。
 * - 已經結束：冪等，直接回目前的 RideEvent，不改 endsAt。
 *
 * Trash：POST／DELETE API.eventTrash（只有主辦人）
 * - 進行中的活動不能移到垃圾桶：409 event_live（先按完成）。已結束或還沒開始的可以。
 * - 移到垃圾桶只設 trashedAt，不刪任何資料；DELETE 還原（trashedAt 改回 null）。兩者都冪等。
 * - 在垃圾桶裡的活動：不出現在活動列表與騎乘紀錄（GET hostRideLog 預設不含）；
 *   GET hostRideLog?trash=1 只回垃圾桶裡的（包含還沒開始就丟掉的），每筆多帶 trashedAt。
 *   對外連結（邀請、觀戰、影片下載與分享）一律回 410 link_expired，主辦人還原後恢復原本的期限規則。
 * - 永久刪除不在這一版（之後再做，需要清掉各模組的資料與檔案）。
 */
export const RideLogTrashEntry = RideLogEntry.extend({ trashedAt: z.number() });
export type RideLogTrashEntry = z.infer<typeof RideLogTrashEntry>;
/** GET API.hostRideLog?trash=1 */
export const RideLogTrashResponse = z.object({ entries: z.array(RideLogTrashEntry) });
export type RideLogTrashResponse = z.infer<typeof RideLogTrashResponse>;
