/**
 * 沿線外部資料來源共用狀態 schema，避免各模組契約與 schemas.ts 產生循環引用。
 */
import { z } from 'zod';

/**
 * 沿線資料的外部來源。每個回應都附上各來源的狀態，前端據此標示哪個來源失敗、資料是什麼時候的。
 * osm-local：本機台灣 OSM（Geofabrik 快照，npm run osm:setup）取代公用 Overpass 時用它；資料時間是快照日期
 */
export const MapDataSource = z.enum(['overpass', 'osm-local', 'favorites', 'freeway', 'thb', 'tdx', 'open-meteo', 'cwa']);
export type MapDataSource = z.infer<typeof MapDataSource>;

export const MapDataSourceStatus = z.object({
  source: MapDataSource,
  /** ok：全部成功；partial：部分路段失敗（例如 Overpass 某幾段逾時）；error：完全取不到；disabled：沒有設定金鑰 */
  state: z.enum(['ok', 'partial', 'error', 'disabled']),
  /** 這份資料實際從來源取得的時間（快取的資料是當初取得的時間）；取不到為 null */
  fetchedAt: z.number().nullable(),
  /** 給人看的失敗原因 */
  error: z.string().nullable(),
});
export type MapDataSourceStatus = z.infer<typeof MapDataSourceStatus>;
