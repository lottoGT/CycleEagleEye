/**
 * 檢查網址與公鑰：建置時由 scripts/package-mac/bundle.ts 用 esbuild define 寫死進 main.mjs。
 * 這裡刻意不讀任何執行期的環境變數或設定檔：安裝好的程式沒有辦法換掉公鑰或網址。
 */
import { UPDATE_PUBLIC_KEY_SPKI_B64 } from '@cgel/shared';

declare const __CGEL_UPDATE_BASE_URL__: string | undefined;
declare const __CGEL_UPDATE_PUBLIC_KEY__: string | undefined;

export const UPDATE_BASE_URL =
  typeof __CGEL_UPDATE_BASE_URL__ === 'string' ? __CGEL_UPDATE_BASE_URL__ : 'https://github.com/lottoGT/CycleEagleEye';

export const UPDATE_PUBLIC_KEY =
  typeof __CGEL_UPDATE_PUBLIC_KEY__ === 'string' ? __CGEL_UPDATE_PUBLIC_KEY__ : UPDATE_PUBLIC_KEY_SPKI_B64;
