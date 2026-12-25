/**
 * Mac 安裝包（.dmg）的 electron-builder 設定。scripts/package-mac/build-dmg.ts 呼叫；純函式方便測試。
 *
 * 未簽章雛形：ad-hoc 簽章（identity "-"），不開 hardened runtime（ad-hoc＋hardened runtime 會因 Team ID 不同擋掉
 * Electron framework；之後若申請 Apple Developer 做 Developer ID 簽章＋公證，要改回 hardened runtime 並加
 * allow-jit 等 entitlements 給內建 Java）。
 */
import type { Configuration } from 'electron-builder';

export const MAC_APP_ID = 'com.cycleeagleeye.desktop';
export const MAC_PRODUCT_NAME = "CycleEagleEye";

export interface MacPackageInput {
  /** bundle.ts 產生的 app 目錄（package.json＋main.mjs） */
  appDir: string;
  /** 要放進 Contents/Resources 的目錄（server、web、jre、brouter、.env.example） */
  resourcesDir: string;
  outputDir: string;
  /** node_modules/electron/dist（不重新下載 Electron） */
  electronDist: string;
  electronVersion: string;
  iconFile: string;
}

export function macPackageConfig(input: MacPackageInput): Configuration {
  return {
    appId: MAC_APP_ID,
    productName: MAC_PRODUCT_NAME,
    copyright: 'MIT License',
    artifactName: 'CycleEagleEye-${version}-${arch}.${ext}',
    electronVersion: input.electronVersion,
    electronDist: input.electronDist,
    directories: { app: input.appDir, output: input.outputDir },
    files: ['**/*'],
    asar: true,
    npmRebuild: false,
    nodeGypRebuild: false,
    extraResources: [{ from: input.resourcesDir, to: '.', filter: ['**/*'] }],
    mac: {
      target: [{ target: 'dmg', arch: ['arm64'] }],
      icon: input.iconFile,
      category: 'public.app-category.sports',
      identity: '-',
      hardenedRuntime: false,
      gatekeeperAssess: false,
      // 內建影片製作套件裡的 headless Chrome 已各自簽章，且 manifest.json 記錄了逐檔大小與 SHA256；
      // 略過重新簽章可避免改動二進位檔大小而讓 manifest 驗證失效。
      signIgnore: ['Contents/Resources/video-pack/'],
      // Electron 45 與內建 Chrome Headless Shell 的 minos 皆為 13.0（第一次啟動下載的影片工具 ffmpeg/ffprobe 為 15.0，文件另標示紀念影片需 macOS 15+）
      minimumSystemVersion: '13.0',
    },
    dmg: {
      title: '${productName} ${version}',
      format: 'ULFO',
      window: { width: 540, height: 380 },
      contents: [
        { x: 140, y: 190, type: 'file' },
        { x: 400, y: 190, type: 'link', path: '/Applications' },
      ],
    },
  };
}
