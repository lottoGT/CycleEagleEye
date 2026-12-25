import { describe, expect, it } from 'vitest';
import { macPackageConfig } from './packageConfig.js';

describe('macPackageConfig', () => {
  const config = macPackageConfig({
    appDir: '/b/stage/app',
    resourcesDir: '/b/stage/resources',
    outputDir: '/b/out',
    electronDist: '/r/node_modules/electron/dist',
    electronVersion: '45.6.1',
    iconFile: '/r/assets/app-icon/AppIcon.icns',
  });

  it('appId、名稱、圖示沿用既有設定', () => {
    expect(config.appId).toBe('com.cycleeagleeye.desktop');
    expect(config.productName).toBe("CycleEagleEye");
    expect(config.mac?.icon).toBe('/r/assets/app-icon/AppIcon.icns');
  });

  it('只做 arm64 dmg，ad-hoc 簽章、不開 hardened runtime', () => {
    expect(config.mac?.target).toEqual([{ target: 'dmg', arch: ['arm64'] }]);
    expect(config.mac?.identity).toBe('-');
    expect(config.mac?.hardenedRuntime).toBe(false);
  });

  it('dmg 視窗有拖到「應用程式」的捷徑', () => {
    expect(config.dmg?.contents).toContainEqual({ x: 400, y: 190, type: 'link', path: '/Applications' });
  });

  it('打包好的資源整個放進 Contents/Resources，Electron 用本機已有的，並略過重簽 video-pack', () => {
    expect(config.extraResources).toEqual([{ from: '/b/stage/resources', to: '.', filter: ['**/*'] }]);
    expect(config.electronDist).toBe('/r/node_modules/electron/dist');
    expect(config.artifactName).toBe('CycleEagleEye-${version}-${arch}.${ext}');
    expect(config.mac?.signIgnore).toEqual(['Contents/Resources/video-pack/']);
  });

  it('最低 macOS 版本設為 13.0（對齊 Electron 45 與內建 Chrome minos）', () => {
    expect(config.mac?.minimumSystemVersion).toBe('13.0');
  });
});
