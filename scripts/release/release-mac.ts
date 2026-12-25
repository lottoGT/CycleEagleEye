/**
 * 產出 Mac 發佈檔：npm run release:mac
 *
 *   1. `npm run package:mac` 建置 dmg（加 --skip-package 時沿用 build/package-mac/out 裡同版本的 dmg）
 *   2. 把 dmg 複製到 <發佈根目錄>/release-<版本>/
 *   3. 在同一個資料夾產生 SHA256SUMS-<版本>.txt（`shasum -a 256`，可用 `shasum -a 256 -c` 驗證）並當場驗證
 *   4. 產生 release-notes-<版本>.md
 *   4b. 產生程式內更新用的 update.json 與 update.json.sig（需要 docs/release-notes/<版本>.md 與簽章私鑰，
 *       私鑰路徑 CGEL_UPDATE_SIGNING_KEY，預設 ~/.cycleeagleeye/update_signing_key.pem；缺任一個就在打包前中止）
 *   5. 印出建立「草稿」Release 的 `gh release create --draft` 指令（也存成 gh-release-command.txt）。**不執行**。
 *
 * 選項：
 *   --skip-package     不重新打包
 *   --out <資料夾>     發佈根目錄（預設 $CGEL_RELEASE_ROOT 或 /Volumes/AI-SSD/God-eye-rider/安裝包）
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_RELEASE_ROOT,
  DEFAULT_REPO,
  dmgFileName,
  ghReleaseCommand,
  notesFileName,
  releaseDirName,
  releaseNotes,
  repoFromRemote,
  sha256SumsLine,
  sumsFileName,
} from './releaseLib.js';
import { assertKeyMatches, loadSigningKey, readUpdateNotes, signingKeyPath, signUpdateManifest } from './updateManifest.js';
import { UPDATE_MANIFEST_FILE, UPDATE_PUBLIC_KEY_SPKI_B64, UPDATE_SIGNATURE_FILE } from '../../packages/shared/src/update.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function parseArgs(argv: string[]): { skipPackage: boolean; out: string } {
  let skipPackage = false;
  let out = process.env.CGEL_RELEASE_ROOT || DEFAULT_RELEASE_ROOT;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-package') skipPackage = true;
    else if (a === '--out') out = argv[++i] ?? out;
    else if (a === '-h' || a === '--help') {
      console.log('用法：npm run release:mac [-- --skip-package] [-- --out <發佈根目錄>]');
      process.exit(0);
    } else {
      console.error(`不認得的參數：${a}`);
      process.exit(2);
    }
  }
  return { skipPackage, out: path.resolve(out) };
}

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function shasum(args: string[], cwd: string): string {
  return execFileSync('shasum', args, { cwd, encoding: 'utf8' }).trim();
}

const { skipPackage, out } = parseArgs(process.argv.slice(2));
const version = (JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
const dmgName = dmgFileName(version);
const packageDir = process.env.CGEL_PACKAGE_DIR || path.join(repoRoot, 'build/package-mac');
const builtDmg = path.join(packageDir, 'out', dmgName);

if (process.platform !== 'darwin') {
  console.error('release:mac 只能在 Mac 上執行。');
  process.exit(1);
}
const releaseRootParent = path.dirname(out);
if (!fs.existsSync(releaseRootParent)) {
  console.error(`找不到 ${releaseRootParent}（外接硬碟沒接上？）。可用 --out 或 CGEL_RELEASE_ROOT 指定別的位置。`);
  process.exit(1);
}

if (process.env.CGEL_BUILD_VERSION || process.env.CGEL_UPDATE_TEST_BASE_URL || process.env.CGEL_UPDATE_TEST_PUBLIC_KEY) {
  console.error('環境裡有更新功能的測試用變數（CGEL_BUILD_VERSION／CGEL_UPDATE_TEST_*），請清掉再發布。');
  process.exit(1);
}
// 離線地圖與 AI 安裝說明的網址跟著 origin；從私人 repo 打包，使用者會下載不到
const repo = repoFromRemote(git(['remote', 'get-url', 'origin']) ?? '') ?? DEFAULT_REPO;
if (repo !== DEFAULT_REPO) {
  console.error(`這個資料夾的 origin 是 ${repo}，不是公開的 ${DEFAULT_REPO}。請從公開 repo 的 clone 執行 release:mac。`);
  process.exit(1);
}
// 先確認簽得出更新清單，才花時間打包
let updateNotes: string;
let signingKey: ReturnType<typeof loadSigningKey>;
try {
  updateNotes = readUpdateNotes(repoRoot, version);
  signingKey = loadSigningKey(signingKeyPath(process.env));
  assertKeyMatches(signingKey, UPDATE_PUBLIC_KEY_SPKI_B64);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const commit = git(['rev-parse', 'HEAD']);
const dirty = git(['status', '--porcelain']);
if (dirty) console.warn('⚠ 工作目錄有未提交的修改；安裝包會包含這些修改，但 commit 編號不會反映出來。');

if (skipPackage) {
  console.log(`==> 略過打包，沿用 ${builtDmg}`);
} else {
  console.log('==> npm run package:mac');
  execFileSync('npm', ['run', 'package:mac'], { cwd: repoRoot, stdio: 'inherit' });
}
if (!fs.existsSync(builtDmg)) {
  console.error(`找不到 ${builtDmg}。package.json 的版本是 ${version}，請確認打包成功。`);
  process.exit(1);
}

const releaseDir = path.join(out, releaseDirName(version));
fs.mkdirSync(releaseDir, { recursive: true });
const dmgPath = path.join(releaseDir, dmgName);
console.log(`==> 複製 dmg 到 ${releaseDir}`);
fs.copyFileSync(builtDmg, dmgPath);

console.log('==> 計算 SHA-256');
const hex = shasum(['-a', '256', dmgName], releaseDir).split(/\s+/)[0]!;
const sumsName = sumsFileName(version);
fs.writeFileSync(path.join(releaseDir, sumsName), `${sha256SumsLine(hex, dmgName)}\n`);
// 當場用 shasum -c 驗證一次，格式不對或檔案不一致就失敗
console.log(shasum(['-a', '256', '-c', sumsName], releaseDir));

const notesName = notesFileName(version);
fs.writeFileSync(
  path.join(releaseDir, notesName),
  releaseNotes({ version, sha256: hex, dmgBytes: fs.statSync(dmgPath).size, repo, commit }),
);

console.log('==> 簽署程式內更新清單');
const signed = signUpdateManifest(
  { version, size: fs.statSync(dmgPath).size, sha256: hex, notes: updateNotes, publishedAt: new Date() },
  signingKey,
  UPDATE_PUBLIC_KEY_SPKI_B64,
);
fs.writeFileSync(path.join(releaseDir, UPDATE_MANIFEST_FILE), signed.raw);
fs.writeFileSync(path.join(releaseDir, UPDATE_SIGNATURE_FILE), signed.signature);

const cmd = ghReleaseCommand({ version, repo, releaseDir, commit });
fs.writeFileSync(path.join(releaseDir, 'gh-release-command.txt'), `${cmd}\n`);

console.log(`
完成：${releaseDir}
  ${dmgName}（${(fs.statSync(dmgPath).size / 1024 / 1024).toFixed(1)} MB）
  ${sumsName}
  ${notesName}
  ${UPDATE_MANIFEST_FILE}、${UPDATE_SIGNATURE_FILE}（程式內更新用，要和 dmg 放在同一個 Release）
  gh-release-command.txt

建立「草稿」Release（這個腳本不會執行；確認 commit ${commit?.slice(0, 7) ?? '（未知）'} 已經 push 後，自己貼到終端機）：

${cmd}

草稿只有自己看得到；到 GitHub 的 Releases 頁檢查檔案與說明後再按 Publish。
repo 還是私人的時候，別人下載不到。`);
