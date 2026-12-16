/**
 * 產出 Mac 發佈檔：npm run release:mac
 *
 *   1. `npm run package:mac` 建置 dmg（加 --skip-package 時沿用 build/package-mac/out 裡同版本的 dmg）
 *   2. 把 dmg 複製到 <發佈根目錄>/release-<版本>/
 *   3. 在同一個資料夾產生 SHA256SUMS-<版本>.txt（`shasum -a 256`，可用 `shasum -a 256 -c` 驗證）並當場驗證
 *   4. 產生 release-notes-<版本>.md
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

const repo = repoFromRemote(git(['remote', 'get-url', 'origin']) ?? '') ?? DEFAULT_REPO;
const notesName = notesFileName(version);
fs.writeFileSync(
  path.join(releaseDir, notesName),
  releaseNotes({ version, sha256: hex, dmgBytes: fs.statSync(dmgPath).size, repo, commit }),
);

const cmd = ghReleaseCommand({ version, repo, releaseDir, commit });
fs.writeFileSync(path.join(releaseDir, 'gh-release-command.txt'), `${cmd}\n`);

console.log(`
完成：${releaseDir}
  ${dmgName}（${(fs.statSync(dmgPath).size / 1024 / 1024).toFixed(1)} MB）
  ${sumsName}
  ${notesName}
  gh-release-command.txt

建立「草稿」Release（這個腳本不會執行；確認 commit ${commit?.slice(0, 7) ?? '（未知）'} 已經 push 後，自己貼到終端機）：

${cmd}

草稿只有自己看得到；到 GitHub 的 Releases 頁檢查檔案與說明後再按 Publish。
repo 還是私人的時候，別人下載不到。`);
