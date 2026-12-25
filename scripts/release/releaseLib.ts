/**
 * `npm run release:mac` 用到的純函式：檔名、SHA256SUMS 格式、發佈說明、`gh release create` 指令。
 * 不碰檔案系統，方便測試；實際動作在 release-mac.ts。
 */

import { UPDATE_MANIFEST_FILE, UPDATE_SIGNATURE_FILE } from '../../packages/shared/src/update.js';

export const DEFAULT_REPO = 'lottoGT/CycleEagleEye';
export const DEFAULT_RELEASE_ROOT = '/Volumes/AI-SSD/God-eye-rider/安裝包';

/** electron-builder 的 artifactName（apps/desktop/src/packageConfig.ts）：`CycleEagleEye-${version}-${arch}.${ext}` */
export function dmgFileName(version: string, arch = 'arm64'): string {
  return `CycleEagleEye-${version}-${arch}.dmg`;
}

export function sumsFileName(version: string): string {
  return `SHA256SUMS-${version}.txt`;
}

export function notesFileName(version: string): string {
  return `release-notes-${version}.md`;
}

export function releaseDirName(version: string): string {
  return `release-${version}`;
}

/**
 * `shasum -a 256 -c` 認得的一行：64 個小寫十六進位、兩個空白（文字模式）、檔名。
 * 檔名不可以有換行（shasum 會改用跳脫格式，這裡直接拒絕）。
 */
export function sha256SumsLine(hex: string, fileName: string): string {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`不是 SHA-256：${hex}`);
  if (/[\n\r\\]/.test(fileName)) throw new Error(`檔名不可含換行或反斜線：${fileName}`);
  return `${hex}  ${fileName}`;
}

/** 解析 SHA256SUMS 的一行（給測試與 DEPLOY_WITH_AI 的說明對照用） */
export function parseSha256SumsLine(line: string): { hex: string; fileName: string } | null {
  const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
  return m ? { hex: m[1]!, fileName: m[2]! } : null;
}

/** 單引號包起來，給 bash／zsh 貼上執行（檔名裡有 `'` 與空白） */
export function shellQuote(s: string): string {
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** 從 `git remote get-url origin` 取出 `owner/repo`；認不得就回 null */
export function repoFromRemote(url: string): string | null {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

export interface GhCommandInput {
  version: string;
  repo: string;
  releaseDir: string;
  /** 打包時的完整 commit；有給才加 `--target`（tag 在發佈時才建立，指向這個 commit） */
  commit?: string | null;
}

/** 建立「草稿」Release 的指令（只印出來給使用者自己執行，腳本不執行） */
export function ghReleaseCommand(input: GhCommandInput): string {
  const { version, repo, releaseDir, commit } = input;
  const args = [
    'gh',
    'release',
    'create',
    `v${version}`,
    '--repo',
    repo,
    '--draft',
    '--title',
    `CycleEagleEye ${version}`,
    '--notes-file',
    notesFileName(version),
  ];
  if (commit) args.push('--target', commit);
  args.push(dmgFileName(version), sumsFileName(version), UPDATE_MANIFEST_FILE, UPDATE_SIGNATURE_FILE);
  return [`cd ${shellQuote(releaseDir)}`, args.map(shellQuote).join(' ')].join('\n');
}

export interface NotesInput {
  version: string;
  sha256: string;
  dmgBytes: number;
  repo: string;
  commit?: string | null;
}

/** 發佈說明（貼到 GitHub Release；中文為主，附簡短英文） */
export function releaseNotes(input: NotesInput): string {
  const { version, sha256, dmgBytes, repo, commit } = input;
  const dmg = dmgFileName(version);
  const sums = sumsFileName(version);
  const mb = (dmgBytes / 1024 / 1024).toFixed(0);
  const commitLine = commit ? `（commit \`${commit.slice(0, 7)}\`）` : '';
  return `# CycleEagleEye ${version}

公路車約騎與 3D 觀戰室的主辦人桌面程式${commitLine}。**目前只有 Apple 晶片（M1 以後）的 Mac 版，需要 macOS 13 以上；紀念影片需要的工具標示 macOS 15 以上，13、14 沒有實測**；Intel Mac、Windows、Linux 製作中。

| 檔案 | 說明 |
|---|---|
| \`${dmg}\` | Mac 安裝包（${mb} MB，未經 Apple 公證） |
| \`${sums}\` | SHA-256 校驗碼 |

## 安裝

1. 下載 \`${dmg}\`，點兩下打開。
2. 把 **CycleEagleEye** 拖到旁邊的 **Applications（應用程式）** 資料夾，然後在 Finder 側邊欄退出安裝包。
3. 打開「應用程式」裡的 **CycleEagleEye**。第一次會被 macOS 擋下，請看下一節「強制打開」。
4. 第一次開啟會進設定頁：設定主辦人密碼，金鑰都可以之後再填。同時會在背景下載台灣路網（約 68 MB），下載完才能規劃路線，其他功能可以先用。另外會從 npm 官方網址下載影片工具（FFmpeg 等，約 8 MB；安裝包不含），下載完才能產生紀念影片。
5. 要讓車友與親友從外面連進來，另外安裝 [Tailscale](https://tailscale.com/download/mac)（官網或 Mac App Store）並登入，再到儀表板打開「對外網址」。

## 第一次打開被擋下：「強制打開」

這個安裝包是個人專案，沒有向 Apple 付費做開發者簽章與公證，所以第一次打開時 macOS 會顯示「無法打開『CycleEagleEye』」或「Apple 無法驗證…」。

1. 按「完成」關掉提示（**不要**按「移到垃圾桶」）。
2. 打開 **「蘋果」選單 → 系統設定 → 隱私權與安全性**，往下捲到「安全性」。
3. 找到「已阻擋『CycleEagleEye』…」，按 **「強制打開」**，依畫面提示輸入登入密碼並再確認一次。

這個按鈕在被擋下後約一小時內出現。之後就可以直接點兩下打開。
**請不要**為了打開這個程式而關閉 Gatekeeper（\`spctl --master-disable\`）或其他系統安全設定。

## 校驗碼

下載後可以在「終端機」比對，確定檔案沒有損壞或被換掉：

\`\`\`bash
cd ~/Downloads
shasum -a 256 -c ${sums}
\`\`\`

看到 \`${dmg}: OK\` 就是正確的。也可以用下面的指令自己算，輸出的第一段要和這裡的完全相同：

\`\`\`bash
shasum -a 256 ~/Downloads/CycleEagleEye-${version}-arm64.dmg
\`\`\`

\`\`\`
${sha256SumsLine(sha256, dmg)}
\`\`\`

## 請 AI 幫忙安裝

把這句話貼給會操作終端機的 AI 助理（Claude Code、Codex 等）：

> 請照 https://github.com/${repo} 的 DEPLOY_WITH_AI.md 幫我安裝 CycleEagleEye

## 更新與移除

- **更新**：有新版時主辦人畫面會通知，按「立即更新」即可；也可以自己下載新版 dmg，把 App 拖到「應用程式」覆蓋舊的。活動、路線與設定存在 \`~/Library/Application Support/CycleEagleEye\`，不會不見。
- **移除**：見 README 的「移除」一節。

---

**English**: Unsigned (ad-hoc) build for Apple silicon Macs (macOS 13+; the recap video tools target macOS 15+, and
macOS 13/14 are untested). On first launch the app downloads the Taiwan road network and the video tools (FFmpeg etc., from the official npm registry; not included in the installer). After the first launch is blocked, open
System Settings → Privacy & Security and click **Open Anyway**. Do not disable Gatekeeper.
Verify the download with \`shasum -a 256 -c ${sums}\`.
`;
}
