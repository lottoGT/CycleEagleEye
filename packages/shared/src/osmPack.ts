/**
 * 離線地圖資料包（T-20261207-11）。
 *
 * 安裝包使用者沒有本機 OSM 資料庫，查地圖只能靠公用 Overpass。主辦人在設定頁按「下載離線地圖資料（台灣）」，
 * server 從 GitHub Releases（tag `osm-taiwan-<日期>`）下載一個**建置時預先打包好**的 zip，驗證後解壓，
 * 把 taiwan.sqlite 換到 <userData>/osm/taiwan.sqlite，osmLocal 立刻改讀它，不再依賴公用站。
 *
 * 資料包 zip 的內容（scripts/osm-pack/ 的 `npm run pack:osm` 產出）：
 *   manifest.json    本檔的 OsmPackManifest
 *   taiwan.sqlite    osmLocal 格式的本機 OSM 資料庫（Geofabrik 台灣 PBF 建出來）
 *
 * 只能從 server 依 Releases 找出的網址下載（見 apps/server/src/osmPack/）；前端不能傳網址。
 * 純資料契約與純函式，不依賴 Node 或 DOM。
 */
import { z } from 'zod';

export const OSM_PACK_MANIFEST_FILE = 'manifest.json';
export const OSM_PACK_DB_FILE = 'taiwan.sqlite';
/** 下載大小的概估（MB），設定頁在還沒下載前顯示；實際大小以 Release 檔案為準 */
export const OSM_PACK_APPROX_DOWNLOAD_MB = 150;
export const OSM_PACK_LICENSE_URL = 'https://www.openstreetmap.org/copyright';
export const OSM_PACK_LICENSE_SUMMARY = '地圖資料 © OpenStreetMap contributors，ODbL 授權';
/** 要先勾選「我了解」才能下載（POST 的 body 一定要帶 acceptLicense: true） */
export const OSM_PACK_LICENSE_ACK_TEXT = '我了解地圖資料的 ODbL 授權';
/** 已安裝的資料超過這個天數，設定頁提示「有新的地圖資料」；不自動下載 */
export const OSM_PACK_STALE_DAYS = 60;
/** 這版 App 預期的資料日期（Release 上預先打包好的 zip 的資料日期）。更新資料時改這裡並重發 Release */
export const OSM_PACK_DATA_DATE = '2026-11-29';

/** 資料包在 GitHub Release 上的檔名，例如 CycleEagleEye-osm-taiwan-2026-11-29.zip */
export function osmPackFileName(dataDate: string): string {
  return `CycleEagleEye-osm-taiwan-${dataDate}.zip`;
}

/** 資料包的 Release tag（日期是 Geofabrik PBF 的資料日期） */
export function osmPackReleaseTag(dataDate: string): string {
  return `osm-taiwan-${dataDate}`;
}

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, '必須是小寫 64 字元的 SHA256');
const DataDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '必須是 YYYY-MM-DD');

export const OsmPackManifest = z.object({
  schemaVersion: z.literal(1),
  /** osmLocal 資料庫格式的版本（mapdata/osmLocal/store.ts 的 SCHEMA_VERSION），server 用來判斷相容性 */
  dbSchemaVersion: z.number().int().positive(),
  /** Geofabrik PBF 的資料日期 */
  dataDate: DataDate,
  /** 資料庫檔名（目前固定 taiwan.sqlite） */
  dbFile: z.literal(OSM_PACK_DB_FILE),
  db: z.object({ sha256: Sha256, size: z.number().int().positive() }),
  builtAt: z.string(),
  license: z.object({ summary: z.string(), url: z.string() }),
});
export type OsmPackManifest = z.infer<typeof OsmPackManifest>;

/**
 * 資料包狀態（GET API.osmPack 的 status）：
 * - not_installed：沒裝（或移除後）
 * - downloading：下載中，receivedBytes／totalBytes／percent（server 沒給大小時 totalBytes、percent 為 null）
 * - verifying：下載完成後的比對與安裝，step 為 checksum（SHA256）、extract（解壓）、manifest（驗證與 schema 相容性）、swap（換上新資料）
 * - installing：驗證通過，正在換名換上新資料並讓 osmLocal 改讀（短暫）
 * - installed：可用，dataDate 是資料日期
 * - incompatible：裝了，但資料庫格式與這個 App 不相容、檔案不完整或損壞；next 說明下一步
 * - error：最近一次下載或安裝失敗；message 說原因、next 說下一步。舊資料（若有）保持可用，見 installedDataDate
 */
export const OsmPackVerifyStep = z.enum(['checksum', 'extract', 'manifest', 'swap']);
export type OsmPackVerifyStep = z.infer<typeof OsmPackVerifyStep>;

export const OsmPackState = z.discriminatedUnion('state', [
  z.object({ state: z.literal('not_installed') }),
  z.object({
    state: z.literal('downloading'),
    receivedBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().positive().nullable(),
    percent: z.number().min(0).max(100).nullable(),
  }),
  z.object({ state: z.literal('verifying'), step: OsmPackVerifyStep }),
  z.object({ state: z.literal('installing') }),
  z.object({
    state: z.literal('installed'),
    dataDate: DataDate,
    installedBytes: z.number().int().nonnegative(),
  }),
  z.object({
    state: z.literal('incompatible'),
    reason: z.string(),
    next: z.string(),
  }),
  z.object({ state: z.literal('error'), message: z.string(), next: z.string() }),
]);
export type OsmPackState = z.infer<typeof OsmPackState>;

/**
 * GET／POST／DELETE API.osmPack 的回應。
 * mode：pack = 安裝包版（OSM_LOCAL_DB 指向 <userData>/osm/taiwan.sqlite），資料包安裝到該路徑；
 * local = 開發模式（資料在 data/osm/），設定頁顯示「使用 npm run osm:setup」，不提供下載。
 */
export const OsmPackStatusResponse = z.object({
  mode: z.enum(['pack', 'local']),
  /** server 是否知道下載來源（安裝包有記 GitHub 倉庫，或環境變數覆寫） */
  downloadAvailable: z.boolean(),
  approxDownloadMb: z.number(),
  licenseSummary: z.string(),
  licenseUrl: z.string(),
  /** 目前已安裝資料庫的資料日期；沒安裝或讀不出來時 null。下載新版失敗時舊的仍可用，這裡仍是舊日期 */
  installedDataDate: z.string().nullable(),
  /** 已安裝資料超過 OSM_PACK_STALE_DAYS 天：設定頁提示「有新的地圖資料」（不自動下載） */
  dataStale: z.boolean(),
  status: OsmPackState,
});
export type OsmPackStatusResponse = z.infer<typeof OsmPackStatusResponse>;

/** POST API.osmPack：開始下載；前端不能傳網址，acceptLicense 必須是 true */
export const StartOsmPackDownloadRequest = z.object({
  acceptLicense: z.literal(true),
});
export type StartOsmPackDownloadRequest = z.infer<typeof StartOsmPackDownloadRequest>;