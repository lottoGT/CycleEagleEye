import fs from 'node:fs';
import path from 'node:path';

/**
 * 2026-12-07 產品改名為 CycleEagleEye。Electron 的 userData 資料夾名稱跟著 app 名稱，
 * 舊版資料（`.env`、`data/`、視窗位置）都在舊名稱的資料夾裡。
 * 新版第一次啟動時把整個資料夾搬到新名稱（renameSync，同一顆碟以內是原子的）；
 * 新資料夾已存在或搬移失敗時都不動舊資料夾，只記錄訊息，不影響啟動。
 */

/** 安裝包版與開發版的舊 app 名稱（＝舊 userData 資料夾名稱）。 */
export const LEGACY_USER_DATA_NAMES = {
  packaged: "Cycle God's Eye Live",
  dev: "Cycle God's Eye Live (Dev)",
} as const;

export type UserDataMigrationResult = 'migrated' | 'already-there' | 'nothing-to-migrate' | 'failed';

/**
 * 把 `appSupportDir/legacyName` 搬到 `appSupportDir/newName`。
 *
 * - `migrated`：舊資料夾已搬到新名稱。
 * - `already-there`：新資料夾已存在（不動任何一邊；舊資料夾還在時記錄提示）。
 * - `nothing-to-migrate`：舊資料夾不存在，什麼都不做。
 * - `failed`：搬移失敗（保留舊資料夾，記錄錯誤）。
 */
export function migrateLegacyUserData(
  appSupportDir: string,
  legacyName: string,
  newName: string,
  log: (message: string) => void = () => {},
): UserDataMigrationResult {
  const src = path.join(appSupportDir, legacyName);
  const dst = path.join(appSupportDir, newName);
  try {
    if (fs.existsSync(dst)) {
      if (fs.existsSync(src)) {
        log(`新資料夾 ${dst} 已存在，舊資料夾 ${src} 沒有動；確認新資料夾內容完整後，舊資料夾可以手動刪除。`);
      }
      return 'already-there';
    }
    if (!fs.existsSync(src)) return 'nothing-to-migrate';
    fs.renameSync(src, dst);
    log(`已把資料夾從舊名稱搬到新名稱：${src} → ${dst}`);
    return 'migrated';
  } catch (err) {
    log(`搬移舊名稱資料夾失敗，保留原資料夾：${err instanceof Error ? err.message : String(err)}`);
    return 'failed';
  }
}
