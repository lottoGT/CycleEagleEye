/**
 * Mac 安裝包：用 esbuild 把 server 與 Electron 主行程各打成一個 ESM 檔，放進暫存的打包目錄。
 *
 *   npx tsx scripts/package-mac/bundle.ts <stageDir>
 *
 * 產出：
 *   <stageDir>/app/package.json、main.mjs        → electron-builder 的 app 目錄（進 app.asar）
 *   <stageDir>/resources/server/index.mjs、package.json → Contents/Resources/server（用 Electron 內建 Node 執行）
 *
 * Remotion（紀念影片）與 ws 的選用原生加速模組不直接包進 server/index.mjs；紀念影片由打包流程一併放進唯讀的
 * Contents/Resources/video-pack（由 `npm run pack:video` 產出），使用者也可在設定頁下載更新版到 <userData>/video-pack。
 * 套件與安裝包都不含 compositor／FFmpeg，server 第一次啟動時才從 npm 下載（apps/server/src/videoTools/）。
 * server 的 package.json 另外記錄 githubRepo（從 git remote 取得），server 用它組出更新版套件的下載網址。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { UPDATE_PUBLIC_KEY_SPKI_B64 } from '../../packages/shared/src/update.js';
import { DEFAULT_REPO, repoFromRemote } from '../release/releaseLib.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const stageDir = path.resolve(process.argv[2] ?? path.join(repoRoot, 'build/package-mac/stage'));
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };

// 只給更新功能的端到端測試：在「建置時」換版本、更新網址與公鑰。版本必須帶 -test，
// 正式發布（release-mac.ts 用 package.json 的版本找 dmg）永遠不會拿到這種產物。
const testVersion = process.env.CGEL_BUILD_VERSION;
const testUpdateUrl = process.env.CGEL_UPDATE_TEST_BASE_URL;
const testUpdateKey = process.env.CGEL_UPDATE_TEST_PUBLIC_KEY;
if ((testVersion || testUpdateUrl || testUpdateKey) && !/^\d+\.\d+\.\d+-test(\.\d+)?$/.test(testVersion ?? '')) {
  throw new Error('CGEL_UPDATE_TEST_* 只能搭配 CGEL_BUILD_VERSION=x.y.z-test 使用');
}
const appVersion = testVersion ?? rootPkg.version;

// 打包後的 ESM 檔裡還有 CommonJS 套件會呼叫 require()，補一個以檔案位置為準的 require
const requireBanner = "import { createRequire as __cgelCreateRequire } from 'node:module'; const require = __cgelCreateRequire(import.meta.url);";

const serverOut = path.join(stageDir, 'resources/server');
const appOut = path.join(stageDir, 'app');
fs.rmSync(serverOut, { recursive: true, force: true });
fs.rmSync(appOut, { recursive: true, force: true });
fs.mkdirSync(serverOut, { recursive: true });
fs.mkdirSync(appOut, { recursive: true });

await build({
  entryPoints: [path.join(repoRoot, 'apps/server/src/index.ts')],
  outfile: path.join(serverOut, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: false,
  legalComments: 'linked',
  banner: { js: requireBanner },
  external: ['@remotion/*', 'bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
});
// 版本號與 commit 給系統狀態（apps/server/src/setup/status.ts 讀 <CGEL_APP_ROOT>/package.json）。
// commit 在建置機器上取；安裝包執行時不跑 git（沒裝 Xcode 命令列工具的 Mac 會跳安裝視窗）。
let gitCommit: string | null = null;
try {
  gitCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim() || null;
} catch {
  gitCommit = null;
}
// GitHub 倉庫（owner/repo）：影片製作套件的下載網址由 server 依它與固定的 Release tag 組出；取不到就不提供下載
let githubRepo: string | null = null;
try {
  githubRepo = repoFromRemote(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repoRoot, encoding: 'utf8' }));
} catch {
  githubRepo = null;
}
fs.writeFileSync(
  path.join(serverOut, 'package.json'),
  `${JSON.stringify({ name: 'cgel-server', private: true, version: appVersion, gitCommit, githubRepo, type: 'module' }, null, 2)}\n`,
);

await build({
  entryPoints: [path.join(repoRoot, 'apps/desktop/src/main.ts')],
  outfile: path.join(appOut, 'main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: false,
  legalComments: 'linked',
  banner: { js: requireBanner },
  external: ['electron'],
  logLevel: 'warning',
  // 程式內更新的網址與公鑰寫死在產物裡，執行期沒有辦法覆寫。
  // 網址固定用公開 repo，不看打包時的 git origin：公鑰和網址是一對，裝出去之後就改不了。
  define: {
    __CGEL_UPDATE_BASE_URL__: JSON.stringify(testUpdateUrl ?? `https://github.com/${DEFAULT_REPO}`),
    __CGEL_UPDATE_PUBLIC_KEY__: JSON.stringify(testUpdateKey ?? UPDATE_PUBLIC_KEY_SPKI_B64),
  },
});
// preload（選擇資料夾、在 Finder 中顯示）：main.mjs 會在同一資料夾找 preload.cjs；sandbox 下 preload 必須是 CommonJS
await build({
  entryPoints: [path.join(repoRoot, 'apps/desktop/src/preload.cts')],
  outfile: path.join(appOut, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  sourcemap: false,
  external: ['electron'],
  logLevel: 'warning',
});
fs.writeFileSync(
  path.join(appOut, 'package.json'),
  `${JSON.stringify(
    {
      name: 'cycle-eagle-eye',
      productName: "CycleEagleEye",
      version: appVersion,
      description: '公路車約騎與 3D 觀戰室（主辦人桌面程式）',
      license: 'MIT',
      type: 'module',
      main: 'main.mjs',
    },
    null,
    2,
  )}\n`,
);

for (const file of [path.join(serverOut, 'index.mjs'), path.join(appOut, 'main.mjs')]) {
  console.log(`${path.relative(repoRoot, file)}  ${(fs.statSync(file).size / 1024 / 1024).toFixed(2)} MB`);
}
