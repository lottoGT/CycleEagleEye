/**
 * 影片製作套件（T-20261206-06）。
 *
 * 安裝包（.dmg）不含影片功能。主辦人在設定頁按「下載影片製作套件」，server 從 GitHub Releases 下載
 * 一個**建置時預先打包好、版本固定**的 zip，驗證後解壓到 <userData>/video-pack，之後產生紀念影片
 * 就用套件裡的模板與 headless Chrome（FFmpeg 等工具另外下載，見 videoTools.ts），不再即時打包——使用者做出來的影片風格、版面、規則
 * 與官方介紹影片一致。
 *
 * 套件 zip 的內容（scripts/video-pack/ 的 `npm run pack:video` 產出）：
 *   manifest.json                           本檔的 VideoPackManifest
 *   site/                                   Remotion 打包好的模板（serveUrl）
 *   worker/compose-worker.mjs、timeline.mjs 渲染子行程與時間軸模組（esbuild 單檔）
 *   node_modules/                           @remotion/renderer 與其相依套件（不含 compositor／FFmpeg）
 *   chrome-headless-shell/                  Remotion 官方的 headless shell（固定版本）
 *
 * 只能從 server 依 App 版本組出的網址下載（見 apps/server/src/videoPack/）；前端不能傳網址。
 * 純資料契約與純函式，不依賴 Node 或 DOM。
 */
import { z } from 'zod';

export const VIDEO_PACK_MANIFEST_FILE = 'manifest.json';
export const VIDEO_PACK_PLATFORM = 'darwin';
export const VIDEO_PACK_ARCH = 'arm64';
/**
 * 目前這個 App 版本會下載的套件版本。模板、渲染規則或 Remotion／Chrome 版本有變動時才調高，
 * 並重新 `npm run pack:video` 上傳。
 */
export const VIDEO_PACK_VERSION = '2.0.0';
/** 這一版套件最低相容的 App 版本（寫進 manifest.appVersionMin） */
export const VIDEO_PACK_MIN_APP_VERSION = '0.1.0';
/** 下載大小的概估（MB），設定頁在還沒下載前顯示；實際大小以 Release 檔案為準 */
export const VIDEO_PACK_APPROX_DOWNLOAD_MB = 155;
export const VIDEO_PACK_LICENSE_URL = 'https://www.remotion.dev/license';
export const VIDEO_PACK_LICENSE_SUMMARY =
  '影片產生使用 Remotion，個人與 3 人以內公司免費，其他情況請看 remotion.dev/license。';
/** 要先勾選「我了解」才能下載（POST 的 body 一定要帶 acceptLicense: true） */
export const VIDEO_PACK_LICENSE_ACK_TEXT = '我了解 Remotion 的授權規定';

/** 套件在 GitHub Release 上的檔名，例如 CycleEagleEye-video-pack-1.0.0-arm64.zip */
export function videoPackFileName(packVersion: string, arch: string = VIDEO_PACK_ARCH): string {
  return `CycleEagleEye-video-pack-${packVersion}-${arch}.zip`;
}

/** 套件的 Release tag（與 App 版本脫鉤：App 更新但套件沒變時不用重傳） */
export function videoPackReleaseTag(packVersion: string): string {
  return `video-pack-v${packVersion}`;
}

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, '必須是小寫 64 字元的 SHA256');

/** 套件內的相對路徑：不可是絕對路徑、不可含 `..`、反斜線或 NUL */
export function isSafeRelativePath(p: string): boolean {
  if (p === '' || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false;
  return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}
const RelativePath = z.string().refine(isSafeRelativePath, '必須是套件內的相對路徑');

export const VideoPackManifest = z.object({
  schemaVersion: z.literal(1),
  /** 套件版本（semver） */
  packVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  /** 相容的 App 版本範圍（含）；appVersionMax 為 null 表示沒有上限 */
  appVersionMin: z.string().regex(/^\d+\.\d+\.\d+$/),
  appVersionMax: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .nullable(),
  platform: z.literal(VIDEO_PACK_PLATFORM),
  arch: z.literal(VIDEO_PACK_ARCH),
  /** 模板原始碼雜湊（與 compose-worker 的 sourceHash 同一套算法），用來對照 repo 現行模板 */
  templateHash: z.string().min(8),
  remotionVersion: z.string(),
  chromeVersion: z.string().nullable(),
  builtAt: z.string(),
  /** 執行時用到的入口，都是套件內相對路徑，必須出現在 files */
  entries: z.object({
    site: RelativePath,
    worker: RelativePath,
    timeline: RelativePath,
    nodeModules: RelativePath,
    chrome: RelativePath,
  }),
  /** 這份套件要搭配的影片工具版本（videoTools.ts）；工具不放在套件裡 */
  videoToolsVersion: z.string(),
  /** 每個檔案的 SHA256 與大小（不含 manifest.json 本身）。套件內不可有清單以外的檔案 */
  files: z.record(RelativePath, z.object({ sha256: Sha256, size: z.number().int().nonnegative() })),
  license: z.object({ summary: z.string(), url: z.string() }),
});
export type VideoPackManifest = z.infer<typeof VideoPackManifest>;

function parseVersion(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** 比較 semver 的主、次、修訂號；任一邊不是版本號回 null */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! < pb[i]! ? -1 : 1;
  }
  return 0;
}

/** App 版本是否落在 manifest 宣告的範圍內；App 版本認不得時視為不相容（不猜） */
export function isAppVersionCompatible(
  range: { appVersionMin: string; appVersionMax: string | null },
  appVersion: string,
): boolean {
  const lo = compareVersions(appVersion, range.appVersionMin);
  if (lo === null || lo < 0) return false;
  if (range.appVersionMax === null) return true;
  const hi = compareVersions(appVersion, range.appVersionMax);
  return hi !== null && hi <= 0;
}

/**
 * 套件狀態（GET API.videoPack 的 status）：
 * - not_installed：沒裝（或移除後）
 * - downloading：下載中，receivedBytes／totalBytes／percent（server 沒給大小時 totalBytes、percent 為 null）
 * - verifying：下載完成後的比對與安裝，step 為 checksum（SHA256）、extract（解壓）、manifest（驗證清單與檔案）、swap（換上新套件）
 * - installed：可用
 * - incompatible：裝了，但 manifest 與這個 App 版本不相容、清單壞掉或檔案不完整；next 說明下一步（通常是重新下載）
 * - error：最近一次下載或安裝失敗；message 說原因、next 說下一步。舊套件（若有）保持可用，見 installedPackVersion
 */
export const VideoPackVerifyStep = z.enum(['checksum', 'extract', 'manifest', 'swap']);
export type VideoPackVerifyStep = z.infer<typeof VideoPackVerifyStep>;

export const VideoPackState = z.discriminatedUnion('state', [
  z.object({ state: z.literal('not_installed') }),
  z.object({
    state: z.literal('downloading'),
    receivedBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().positive().nullable(),
    percent: z.number().min(0).max(100).nullable(),
  }),
  z.object({ state: z.literal('verifying'), step: VideoPackVerifyStep }),
  z.object({
    state: z.literal('installed'),
    packVersion: z.string(),
    remotionVersion: z.string(),
    templateHash: z.string(),
    installedBytes: z.number().int().nonnegative(),
  }),
  z.object({
    state: z.literal('incompatible'),
    packVersion: z.string().nullable(),
    reason: z.string(),
    next: z.string(),
  }),
  z.object({ state: z.literal('error'), message: z.string(), next: z.string() }),
]);
export type VideoPackState = z.infer<typeof VideoPackState>;

/**
 * GET／POST／DELETE API.videoPack 的回應。
 * mode：pack = server 有設 VIDEO_PACK_DIR（安裝包版），影片用套件；local = 沒設（開發模式、原始碼安裝），
 * 影片用本機的 Chrome／ffmpeg 與即時打包，設定頁顯示「已使用本機環境」，不提供下載。
 */
export const VideoPackStatusResponse = z.object({
  mode: z.enum(['pack', 'local']),
  /** 這台電腦是否能用套件（目前只有 macOS Apple 晶片） */
  platformSupported: z.boolean(),
  /** server 是否知道下載網址（安裝包有記 GitHub 倉庫，或環境變數覆寫） */
  downloadAvailable: z.boolean(),
  /** 這個 App 版本預期的套件版本 */
  expectedPackVersion: z.string(),
  approxDownloadMb: z.number(),
  licenseSummary: z.string(),
  licenseUrl: z.string(),
  /** 目前可用的已安裝套件版本；下載新版失敗時舊的仍可用，這裡仍是舊版本 */
  installedPackVersion: z.string().nullable(),
  status: VideoPackState,
});
export type VideoPackStatusResponse = z.infer<typeof VideoPackStatusResponse>;

/** POST API.videoPack：開始下載；前端不能傳網址，acceptLicense 必須是 true */
export const StartVideoPackDownloadRequest = z.object({
  acceptLicense: z.literal(true),
});
export type StartVideoPackDownloadRequest = z.infer<typeof StartVideoPackDownloadRequest>;
