/**
 * 產出影片製作套件：npm run pack:video [-- --out <資料夾>] [-- --keep-stage]
 *
 * 輸出 CycleEagleEye-video-pack-<套件版本>-arm64.zip 與同名 .sha256。內容與格式見 packages/shared/src/videoPack.ts。
 * 預設放 /Volumes/AI-SSD/God-eye-rider/安裝包/video-pack/，SSD 沒接就放暫存目錄。
 * 這個腳本不上傳、不建立 GitHub Release；上傳由維護者手動做（tag 與檔名見 videoPackReleaseTag／videoPackFileName）。
 *
 * 授權提醒：套件含 Remotion（個人、3 人以內公司免費，見 remotion.dev/license），manifest 與設定頁都有提醒。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions } from 'esbuild';
import {
  VIDEO_PACK_ARCH,
  VIDEO_PACK_MANIFEST_FILE,
  VIDEO_PACK_MIN_APP_VERSION,
  VIDEO_PACK_VERSION,
  VIDEO_TOOLS_VERSION,
  videoPackFileName,
} from '@cgel/shared';
import { bundleTemplate, sourceHash } from '../../apps/server/src/recap/video/templateBundle.js';
import { extractZip } from '../../apps/server/src/packCore/zip.js';
import { assertNoForbiddenFiles } from '../package-mac/check-forbidden-files.js';
import { verifyPackDeep } from '../../apps/server/src/videoPack/verify.js';
import {
  buildManifest,
  collectDependencyClosure,
  dirSizeBytes,
  formatMb,
  listStageFiles,
  parseArgs,
  resolveOutDir,
  sha256OfFile,
} from './packLib.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = parseArgs(process.argv.slice(2));
const outDir = resolveOutDir({ out: args.out, tmpDir: os.tmpdir() });
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-video-pack-stage-'));
const log = (msg: string) => console.log(`[pack:video] ${msg}`);

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
const remotionVersion = (JSON.parse(fs.readFileSync(path.join(repoRoot, 'node_modules/remotion/package.json'), 'utf8')) as { version: string }).version;

try {
  log(`套件版本 ${VIDEO_PACK_VERSION}（App ${rootPkg.version}、Remotion ${remotionVersion}）→ ${outDir}`);
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('目前只能在 Apple 晶片的 Mac 上打包（套件是 darwin-arm64）');

  // 1. site：與 compose-worker 即時打包同一組設定
  log('打包 Remotion 模板（site）…');
  const publicDir = path.join(stage, '.public-empty');
  fs.mkdirSync(publicDir, { recursive: true });
  await bundleTemplate(repoRoot, path.join(stage, 'site'), publicDir);
  fs.rmSync(publicDir, { recursive: true, force: true });

  // 2. worker 與時間軸模組：esbuild 單檔，@remotion/* 留給套件自己的 node_modules
  log('打包渲染子行程（worker）…');
  const banner = "import { createRequire as __cgelCreateRequire } from 'node:module'; const require = __cgelCreateRequire(import.meta.url);";
  const common: BuildOptions = { bundle: true, platform: 'node', format: 'esm', target: 'node24', sourcemap: false, banner: { js: banner }, external: ['@remotion/*'], logLevel: 'warning' };
  await build({ ...common, entryPoints: [path.join(repoRoot, 'apps/server/src/recap/video/compose-worker.ts')], outfile: path.join(stage, 'worker/compose-worker.mjs') });
  await build({ ...common, entryPoints: [path.join(repoRoot, 'apps/video/src/painted/timeline.ts')], outfile: path.join(stage, 'worker/timeline.mjs') });

  // 3. node_modules：@remotion/renderer 與它執行需要的相依套件。compositor（內含 FFmpeg）是 optionalDependencies，
  //    刻意不收：使用者的電腦第一次啟動時自己從 npm 下載（apps/server/src/videoTools/）
  log('收集 @remotion/renderer 相依套件…');
  if (remotionVersion !== VIDEO_TOOLS_VERSION) {
    throw new Error(`Remotion ${remotionVersion} 與影片工具固定版本 ${VIDEO_TOOLS_VERSION} 不一致，請更新 packages/shared/src/videoTools.ts`);
  }
  const closure = collectDependencyClosure({
    // react 與 react-dom 是 renderer 的 peerDependencies，載入時會用到（react/jsx-runtime）
    roots: ['@remotion/renderer', 'react', 'react-dom'],
    repoRoot,
  });
  for (const p of closure) {
    fs.cpSync(p.srcDir, path.join(stage, p.destRel), {
      recursive: true,
      dereference: true,
      // 套件自己的 node_modules（巢狀相依）由 closure 另外放，這裡不整包帶；.DS_Store 不要
      filter: (src) => !src.endsWith('.DS_Store') && !path.relative(p.srcDir, src).split(path.sep).includes('node_modules'),
    });
  }
  log(`  ${closure.length} 個套件：${closure.map((p) => p.name).join(', ')}`);

  // 4. chrome-headless-shell：Remotion 官方下載（固定版本，Remotion 4.0.551 對應的那一版）
  log('取得 Chrome Headless Shell（Remotion 官方）…');
  const renderer = await import('@remotion/renderer');
  const status = await renderer.ensureBrowser({ chromeMode: 'headless-shell', logLevel: 'info' });
  if (status.type !== 'local-puppeteer-browser') throw new Error(`取不到 headless shell（${status.type}）`);
  const shellSrcDir = path.dirname(status.path);
  fs.cpSync(shellSrcDir, path.join(stage, 'chrome-headless-shell'), {
    recursive: true,
    dereference: false,
    verbatimSymlinks: true,
    // Finder 打開過資料夾就會留下 .DS_Store，而且之後還會改它，校驗會對不上
    filter: (src) => !src.endsWith('.DS_Store'),
  });
  const chromeVersion = status.path.split(path.sep).find((s) => /^\d+\.\d+\.\d+\.\d+/.test(s)) ?? null;

  // 5. manifest
  assertNoForbiddenFiles(stage);
  const manifest = buildManifest({
    packVersion: VIDEO_PACK_VERSION,
    appVersionMin: VIDEO_PACK_MIN_APP_VERSION,
    appVersionMax: null,
    templateHash: sourceHash(repoRoot),
    remotionVersion,
    chromeVersion,
    videoToolsVersion: VIDEO_TOOLS_VERSION,
    builtAt: new Date().toISOString(),
    entries: {
      site: 'site',
      worker: 'worker/compose-worker.mjs',
      timeline: 'worker/timeline.mjs',
      nodeModules: 'node_modules',
      chrome: `chrome-headless-shell/${path.basename(status.path)}`,
    },
    stageDir: stage,
  });
  fs.writeFileSync(path.join(stage, VIDEO_PACK_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  const fileCount = listStageFiles(stage).length;
  const unpackedBytes = dirSizeBytes(stage);

  // 6. zip 與 .sha256
  fs.mkdirSync(outDir, { recursive: true });
  const zipName = videoPackFileName(VIDEO_PACK_VERSION);
  const zipPath = path.join(outDir, zipName);
  fs.rmSync(zipPath, { force: true });
  log('壓縮…');
  execFileSync('/usr/bin/zip', ['-q', '-r', '-X', zipPath, '.'], { cwd: stage, stdio: 'inherit' });
  const zipBytes = fs.statSync(zipPath).size;
  const zipSha = sha256OfFile(zipPath);
  fs.writeFileSync(`${zipPath}.sha256`, `${zipSha}  ${zipName}\n`);

  // 7. 驗收：用 server 安裝時同一套程式解開、完整驗證，再用套件自己的 node_modules 載入 renderer
  log('驗證產出的 zip（解壓、逐檔 SHA256、載入 renderer、確認沒有 FFmpeg）…');
  const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-video-pack-verify-'));
  try {
    const dest = path.join(verifyDir, 'video-pack');
    await extractZip(zipPath, dest);
    const v = await verifyPackDeep(dest, rootPkg.version);
    if (!v.ok) throw new Error(`產出的套件驗證失敗：${v.reason}`);
    const req = (await import('node:module')).createRequire(path.join(dest, 'node_modules', 'noop.js'));
    if (typeof (req('@remotion/renderer') as { renderMedia?: unknown }).renderMedia !== 'function') throw new Error('套件裡的 @remotion/renderer 無法載入');
    assertNoForbiddenFiles(dest);
  } finally {
    fs.rmSync(verifyDir, { recursive: true, force: true });
  }

  log('完成');
  log(`  檔案：${zipPath}`);
  log(`  SHA256：${zipSha}`);
  log(`  壓縮後大小：${formatMb(zipBytes)}（${zipBytes} 位元組）`);
  log(`  解壓後大小：${formatMb(unpackedBytes)}（${unpackedBytes} 位元組，${fileCount} 個檔案）`);
  log(`  模板雜湊 templateHash：${manifest.templateHash}`);
} finally {
  if (args.keepStage) log(`暫存內容保留在 ${stage}`);
  else fs.rmSync(stage, { recursive: true, force: true });
}
