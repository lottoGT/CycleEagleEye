import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  collectNoticesData,
  extractLicenseField,
  extractPackageUrl,
  parseJdkRelease,
  renderNoticesMarkdown,
} from './generate-notices.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('extractLicenseField & extractPackageUrl', () => {
  it('從 package.json 取出授權與清理後的來源網址', () => {
    expect(extractLicenseField({ license: 'MIT' })).toBe('MIT');
    expect(extractLicenseField({ license: { type: 'Apache-2.0' } })).toBe('Apache-2.0');
    expect(extractLicenseField({ licenses: [{ type: 'MIT' }, { type: 'Zlib' }] })).toBe('MIT OR Zlib');
    expect(extractLicenseField({})).toBe('UNKNOWN');

    expect(extractPackageUrl({ repository: { url: 'git+https://github.com/honojs/hono.git' } })).toBe(
      'https://github.com/honojs/hono',
    );
    expect(extractPackageUrl({ repository: 'github:abrensch/brouter' })).toBe('https://github.com/abrensch/brouter');
    expect(extractPackageUrl({ name: 'zod', homepage: 'https://zod.dev' })).toBe('https://zod.dev');
  });
});

describe('parseJdkRelease', () => {
  it('解析 OpenJDK release 檔鍵值', () => {
    const parsed = parseJdkRelease('IMPLEMENTOR="Homebrew"\nJAVA_VERSION="21.0.13.0.3"\nMODULES="java.base"\n');
    expect(parsed).toEqual({
      IMPLEMENTOR: 'Homebrew',
      JAVA_VERSION: '21.0.13.0.3',
      MODULES: 'java.base',
    });
  });
});

describe('collectNoticesData & renderNoticesMarkdown', () => {
  it('涵蓋安裝包實際用到的關鍵元件且不外洩本機絕對路徑', () => {
    const data = collectNoticesData(repoRoot);
    const names = new Set(data.npmPackages.map((p) => p.name));
    for (const required of ['hono', 'ws', 'zod', 'react', 'cesium', 'leaflet', 'three', 'remotion', '@remotion/renderer']) {
      expect(names.has(required), `缺少預期套件 ${required}`).toBe(true);
    }
    expect(data.electron.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(data.remotion.version).toBe('4.0.551');
    expect(data.cesiumThirdParty.length).toBeGreaterThan(10);
    expect(data.bundledFontFiles).toEqual([]);

    const md = renderNoticesMarkdown(data);
    expect(md).toContain('# Third-Party Notices');
    expect(md).toContain('Electron');
    expect(md).toContain('BRouter');
    expect(md).toContain('Remotion');
    expect(md).toContain('Chrome Headless Shell');
    expect(md).toContain('CesiumJS');
    expect(md).toContain('未打包任何第三方字型檔案');
    expect(names.has('@remotion/compositor-darwin-arm64'), '不發布的套件不可列為打包內容').toBe(false);
    expect(md).toContain('## 2. FFmpeg 工具：不隨安裝包發布');
    expect(md).toContain('libffmpeg.dylib');
    expect(md).toContain('protobuf-java 3.12.2');
    expect(md).toContain('Redistributions in binary form must reproduce');
    // 不可寫入建置機器的本機路徑
    expect(md).not.toContain('/Users/');
    expect(md).not.toContain('/Volumes/');
    expect(md).not.toContain('/opt/homebrew/');

    const fullMd = renderNoticesMarkdown(data, { includeNpmTexts: true });
    expect(fullMd).toContain('### hono@');
    expect(fullMd).toContain('### leaflet@');
    expect(fullMd.length).toBeGreaterThan(md.length);
  });
});
