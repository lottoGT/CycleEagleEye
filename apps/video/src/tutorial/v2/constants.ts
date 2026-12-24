/**
 * V2 教學影片集中常數檔：打包或發佈後才確定的版本號、檔案大小、示範網址全部集中在此。
 * 日後發佈新版 .dmg 時只需更新這裡，旁白已刻意避開會變動的精確 MB 數字。
 */
export const V2_BUILD_INFO = {
  /** 目前發佈預估版本（發佈後依實際 tag 更新） */
  version: '0.1.0',
  /** GitHub 專案路徑（不含 protocol） */
  repoPath: 'github.com/lottoGT/CycleEagleEye',
  /** Mac arm64 安裝包檔名 */
  dmgFileName: 'CycleEagleEye-0.1.0-arm64.dmg',
  /** 校驗碼檔名 */
  checksumFileName: 'SHA256SUMS-0.1.0.txt',
  /** 實測 .dmg 大小（MB，內建紀念影片套件） */
  dmgSizeMb: 291,
  /** 實測解壓後 App 大小（MB） */
  appSizeMb: 852,
  /** 台灣路網下載大小（MB） */
  roadNetworkDownloadMb: 68,
  /** 台灣路網解壓大小（MB） */
  roadNetworkDiskMb: 70,
  /** 建議剩餘硬碟空間（GB） */
  freeDiskGb: 2,
  /** 基本／紀念影片建議記憶體（GB） */
  minRamGb: 8,
  recapRamGb: 16,
  /** 示範對外網址（嚴禁使用真實網址） */
  demoPublicUrl: 'https://demo-mac.example.ts.net',
  /** 示範主辦人登入網址 */
  demoHostLoginUrl: 'https://demo-mac.example.ts.net/host',
  /** 示範本機埠號 */
  defaultPort: 3300,
} as const;
