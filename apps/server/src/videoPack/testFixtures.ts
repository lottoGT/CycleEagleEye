/** 影片製作套件測試共用：假套件內容。通用部分（zip 寫入器、sha256、假下載 server）已抽到 packCore/testFixtures.ts，兩邊一起用；這裡再轉出，既有測試的 import 路徑不用改。 */
import { VIDEO_PACK_MANIFEST_FILE, type VideoPackManifest } from '@cgel/shared';
import { sha256, type FixtureEntry } from '../packCore/testFixtures.js';

export { buildZip, sha256, startFakeDownloadServer, type FakeDownloadServer, type FixtureEntry } from '../packCore/testFixtures.js';

/** 一份小而完整的假套件（chrome 與 ffmpeg 是可執行的假腳本） */
export function fixturePackFiles(overrides: Partial<VideoPackManifest> = {}, extra: FixtureEntry[] = []): FixtureEntry[] {
  const content: Record<string, { data: string; mode?: number }> = {
    'site/index.html': { data: '<html>template</html>' },
    'site/bundle.js': { data: 'console.log("template")' },
    'worker/compose-worker.mjs': { data: 'export {}' },
    'worker/timeline.mjs': { data: 'export {}' },
    'node_modules/@remotion/renderer/package.json': { data: '{"name":"@remotion/renderer"}' },
    'chrome-headless-shell/chrome-headless-shell': { data: '#!/bin/sh\necho chrome\n', mode: 0o100755 },
    'node_modules/@remotion/compositor-darwin-arm64/ffmpeg': { data: '#!/bin/sh\necho ffmpeg\n', mode: 0o100755 },
  };
  const files: VideoPackManifest['files'] = {};
  for (const [name, c] of Object.entries(content)) files[name] = { sha256: sha256(c.data), size: Buffer.byteLength(c.data) };
  const manifest: VideoPackManifest = {
    schemaVersion: 1,
    packVersion: '1.0.0',
    appVersionMin: '0.1.0',
    appVersionMax: null,
    platform: 'darwin',
    arch: 'arm64',
    templateHash: 'abcdef0123456789',
    remotionVersion: '4.0.547',
    chromeVersion: '140.0.0.0',
    builtAt: '2026-12-06T00:00:00.000Z',
    entries: {
      site: 'site',
      worker: 'worker/compose-worker.mjs',
      timeline: 'worker/timeline.mjs',
      nodeModules: 'node_modules',
      chrome: 'chrome-headless-shell/chrome-headless-shell',
      ffmpeg: 'node_modules/@remotion/compositor-darwin-arm64/ffmpeg',
    },
    files,
    license: { summary: 'Remotion', url: 'https://www.remotion.dev/license' },
    ...overrides,
  };
  return [
    { name: VIDEO_PACK_MANIFEST_FILE, data: JSON.stringify(manifest) },
    ...Object.entries(content).map(([name, c]) => ({ name, data: c.data, mode: c.mode })),
    ...extra,
  ];
}
