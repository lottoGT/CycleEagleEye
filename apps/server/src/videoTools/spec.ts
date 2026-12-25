/**
 * 影片工具的固定來源與位置。常數只來自 packages/shared（不讀環境變數、不接受前端輸入）；
 * 測試用 VideoToolsService 的 spec 選項換成假套件。
 */
import path from 'node:path';
import {
  VIDEO_TOOLS_DOWNLOAD_BYTES,
  VIDEO_TOOLS_FILES,
  VIDEO_TOOLS_INTEGRITY,
  VIDEO_TOOLS_URL,
  VIDEO_TOOLS_VERSION,
  type VideoToolsFile,
} from '@cgel/shared';

export interface VideoToolsSpec {
  version: string;
  url: string;
  integrity: string;
  downloadBytes: number;
  files: readonly VideoToolsFile[];
}

export const PINNED_VIDEO_TOOLS: VideoToolsSpec = {
  version: VIDEO_TOOLS_VERSION,
  url: VIDEO_TOOLS_URL,
  integrity: VIDEO_TOOLS_INTEGRITY,
  downloadBytes: VIDEO_TOOLS_DOWNLOAD_BYTES,
  files: VIDEO_TOOLS_FILES,
};

/** 目前版本工具所在的資料夾（Remotion 的 binariesDirectory） */
export function videoToolsVersionDir(baseDir: string, version: string = VIDEO_TOOLS_VERSION): string {
  return path.join(baseDir, version);
}
