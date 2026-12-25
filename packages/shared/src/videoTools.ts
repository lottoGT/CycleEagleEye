/**
 * 影片工具（T-20261225-03）：FFmpeg 等執行檔來自 npm 套件 @remotion/compositor-darwin-arm64。
 *
 * 我們發布的安裝包與影片套件**都不含**這個套件；使用者的 Mac 第一次啟動時由 server 在背景從 npm 官方網址下載
 * 下面寫死的版本，sha512 相符才解開使用（apps/server/src/videoTools/）。網址不接受任何設定。
 * Remotion 升級時這裡的版本、integrity、大小、檔案清單要一起更新（videoTools.test.ts 對照 package-lock.json）。
 * 純資料契約，不依賴 Node 或 DOM。
 */
import { z } from 'zod';

export const VIDEO_TOOLS_PACKAGE = '@remotion/compositor-darwin-arm64';
export const VIDEO_TOOLS_VERSION = '4.0.551';
export const VIDEO_TOOLS_URL = `https://registry.npmjs.org/${VIDEO_TOOLS_PACKAGE}/-/compositor-darwin-arm64-${VIDEO_TOOLS_VERSION}.tgz`;
export const VIDEO_TOOLS_INTEGRITY = 'sha512-o1QPO5CgB0rCGqw96ESy7kww13wDycLCd5gYpaM7ZKDCMm7ONJ+lYLG+A55EBDDSqDrdTa/Rj43UOFCGHfU/Lw==';
/** tgz 的大小（位元組） */
export const VIDEO_TOOLS_DOWNLOAD_BYTES = 7_985_188;
export const VIDEO_TOOLS_SOURCE_LABEL = 'npm 官方套件庫（registry.npmjs.org）';
/** 套件頁（授權說明見套件內的 LICENSE.md 與 FFmpeg 官方授權頁） */
export const VIDEO_TOOLS_PACKAGE_URL = `https://www.npmjs.com/package/${VIDEO_TOOLS_PACKAGE}`;
export const VIDEO_TOOLS_LICENSE_URL = 'https://ffmpeg.org/legal.html';

export interface VideoToolsFile {
  name: string;
  size: number;
  executable: boolean;
}

const file = (name: string, size: number, executable = false): VideoToolsFile => ({ name, size, executable });

/** tgz 裡 `package/` 底下的全部檔案；安裝時必須一個不多一個不少 */
export const VIDEO_TOOLS_FILES: readonly VideoToolsFile[] = [
  file('LICENSE.md', 2849),
  file('README.md', 156),
  file('package.json', 547),
  file('index.d.ts', 26),
  file('index.js', 25),
  file('index.mjs', 132),
  file('ffmpeg', 304696, true),
  file('ffprobe', 168520, true),
  file('remotion', 1212560, true),
  file('libavcodec.dylib', 13769840, true),
  file('libavdevice.dylib', 100912, true),
  file('libavfilter.dylib', 510304, true),
  file('libavformat.dylib', 967328, true),
  file('libavutil.dylib', 542896, true),
  file('libswresample.dylib', 86992, true),
  file('libswscale.dylib', 369536, true),
];

export const VideoToolsState = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ready') }),
  /** 還沒裝、也還沒開始下載 */
  z.object({ state: z.literal('missing') }),
  z.object({
    state: z.literal('downloading'),
    receivedBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().positive(),
    percent: z.number().min(0).max(100),
  }),
  z.object({ state: z.literal('installing') }),
  /** 最近一次失敗；retryAt 是自動重試的時間（null = 不會自動重試），也可以按「重試」 */
  z.object({ state: z.literal('error'), message: z.string(), next: z.string(), retryAt: z.number().nullable() }),
]);
export type VideoToolsState = z.infer<typeof VideoToolsState>;

/** GET API.videoTools／POST API.videoToolsRetry 的回應（只限主辦人） */
export const VideoToolsStatusResponse = z.object({
  /** false = 這台用本機環境（開發模式），不需要下載影片工具 */
  required: z.boolean(),
  version: z.string(),
  downloadBytes: z.number().int().positive(),
  sourceLabel: z.string(),
  packageUrl: z.string(),
  licenseUrl: z.string(),
  status: VideoToolsState,
});
export type VideoToolsStatusResponse = z.infer<typeof VideoToolsStatusResponse>;

/** 影片還不能產生時給人看的一句話（網頁與 API 錯誤共用） */
export function videoToolsNotReadyMessage(state: VideoToolsState): string {
  switch (state.state) {
    case 'ready':
      return '影片工具已就緒';
    case 'downloading':
      return `影片工具下載中 ${Math.floor(state.percent)}%，完成後就能產生影片`;
    case 'installing':
      return '影片工具安裝中，完成後就能產生影片';
    case 'error':
      return `影片工具下載失敗：${state.message}。請到主辦人頁面按「重試」`;
    case 'missing':
      return '影片工具還沒下載好，請稍候';
  }
}
