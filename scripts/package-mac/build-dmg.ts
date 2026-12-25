/**
 * Mac 安裝包最後一步：用 electron-builder 把打包目錄做成 .app 與 .dmg（arm64、ad-hoc 簽章）。
 *
 *   node --import tsx scripts/package-mac/build-dmg.ts <stageDir> <outputDir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Arch, build, Platform } from 'electron-builder';
import { MAC_PRODUCT_NAME, macPackageConfig } from '../../apps/desktop/src/packageConfig.js';
import { inspectPackQuick } from '../../apps/server/src/videoPack/verify.js';
import { assertNoForbiddenFiles } from './check-forbidden-files.js';
import { checkAppMacosMinVersions } from './check-macos-min.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const stageDir = path.resolve(process.argv[2] ?? path.join(repoRoot, 'build/package-mac/stage'));
const outputDir = path.resolve(process.argv[3] ?? path.join(repoRoot, 'build/package-mac/out'));
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
const electronPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'node_modules/electron/package.json'), 'utf8')) as {
  version: string;
};

// 打包成 .dmg 前驗證內建影片製作套件 manifest 與入口檔案
const bundledVideoPackDir = path.join(stageDir, 'resources/video-pack');
const packCheck = inspectPackQuick(bundledVideoPackDir, rootPkg.version);
if (packCheck.kind !== 'ok') {
  const detail = packCheck.kind === 'missing' ? '找不到 Resources/video-pack/manifest.json' : packCheck.reason;
  throw new Error(`建置 .dmg 前驗證內建影片製作套件失敗：${detail}`);
}
console.log(`內建影片製作套件已驗證：v${packCheck.manifest.packVersion}（Remotion ${packCheck.manifest.remotionVersion}）`);

const config = macPackageConfig({
  appDir: path.join(stageDir, 'app'),
  resourcesDir: path.join(stageDir, 'resources'),
  outputDir,
  electronDist: path.join(repoRoot, 'node_modules/electron/dist'),
  electronVersion: electronPkg.version,
  iconFile: path.join(repoRoot, 'assets/app-icon/AppIcon.icns'),
});

fs.rmSync(outputDir, { recursive: true, force: true });
const artifacts = await build({
  targets: Platform.MAC.createTarget('dmg', Arch.arm64),
  config: {
    ...config,
    afterPack: async (context) => {
      const appPath = path.join(context.appOutDir, `${MAC_PRODUCT_NAME}.app`);
      assertNoForbiddenFiles(appPath);
      console.log('FFmpeg／compositor 檔案檢查通過（.app 裡沒有）');
      const minCheck = checkAppMacosMinVersions(appPath);
      const summary = minCheck.checked.map((c) => `${c.label}=${c.minos}`).join('、');
      console.log(`最低 macOS 版本檢查通過（Info.plist=${minCheck.plistMinVersion}；${summary}）`);
    },
  },
  projectDir: path.join(stageDir, 'app'),
  publish: 'never',
});
for (const file of artifacts) {
  if (file.endsWith('.dmg')) console.log(`DMG ${file}  ${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB`);
}
