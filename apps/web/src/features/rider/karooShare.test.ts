import { describe, expect, it, vi } from 'vitest';
import type { ExportableRoute } from '@cgel/shared';
import {
  buildApkShareData,
  buildRouteShareData,
  canShareFiles,
  isApkHeadAvailable,
  KAROO_APK_SHARE_TITLE,
  sanitizeGpxFilename,
} from './karooShare.js';

const sampleRoute: ExportableRoute = {
  name: '陽明山冷水坑',
  points: [
    { lat: 25.084, lng: 121.525, eleM: 20, distM: 0, gradePct: 5 },
    { lat: 25.166, lng: 121.563, eleM: 740, distM: 12000, gradePct: 6 },
  ],
  waypoints: [
    { lat: 25.084, lng: 121.525, name: '劍潭' },
    { lat: 25.166, lng: 121.563, name: '冷水坑' },
  ],
  distanceM: 12000,
  ascentM: 720,
  descentM: 0,
  createdAt: Date.UTC(2026, 10, 23, 0, 0, 0),
};

describe('karooShare / sanitizeGpxFilename', () => {
  it('保留中文與英數字並補上 .gpx', () => {
    expect(sanitizeGpxFilename('週日陽明山 2026')).toBe('週日陽明山 2026.gpx');
  });

  it('替換不合法路徑字元與控制字元', () => {
    expect(sanitizeGpxFilename('北宜/坪林:清晨*?<>|"\n約騎')).toBe('北宜_坪林_清晨_約騎.gpx');
  });

  it('不重複附加 .gpx 並移除前導點', () => {
    expect(sanitizeGpxFilename('...武嶺.GPX')).toBe('武嶺.gpx');
    expect(sanitizeGpxFilename('陽明山.gpx')).toBe('陽明山.gpx');
  });

  it('空字串或只有空白與點時退回 route.gpx', () => {
    expect(sanitizeGpxFilename('')).toBe('route.gpx');
    expect(sanitizeGpxFilename('   ...  ')).toBe('route.gpx');
  });

  it('過長名稱會截斷至 80 字再補副檔名', () => {
    const longTitle = '騎'.repeat(100);
    expect(sanitizeGpxFilename(longTitle)).toBe(`${'騎'.repeat(80)}.gpx`);
  });
});

describe('karooShare / buildApkShareData', () => {
  it('組出標題與絕對 APK 網址', () => {
    expect(buildApkShareData('https://example.test')).toEqual({
      title: KAROO_APK_SHARE_TITLE,
      url: 'https://example.test/downloads/cgel-karoo.apk',
    });
    expect(buildApkShareData('https://example.test/')).toEqual({
      title: KAROO_APK_SHARE_TITLE,
      url: 'https://example.test/downloads/cgel-karoo.apk',
    });
  });
});

describe('karooShare / buildRouteShareData', () => {
  it('用活動名與 routeToGpx 建立可分享的 GPX File', async () => {
    const data = buildRouteShareData('週日/陽明山', sampleRoute);
    expect(data.files).toHaveLength(1);
    const [file] = data.files;
    expect(file.name).toBe('週日_陽明山.gpx');
    expect(file.type).toBe('application/gpx+xml');

    const text = await file.text();
    expect(text).toContain('<gpx ');
    expect(text).toContain('<name>陽明山冷水坑</name>');
    expect(text).toContain('<trkpt lat="25.084000" lon="121.525000"><ele>20.0</ele></trkpt>');
  });
});

describe('karooShare / canShareFiles', () => {
  it('只在 share 與 canShare 都存在且回傳 true 時為 true', () => {
    const data = buildRouteShareData('測試', sampleRoute);
    expect(canShareFiles(undefined, data)).toBe(false);
    expect(canShareFiles({ share: vi.fn() }, data)).toBe(false);
    expect(canShareFiles({ share: vi.fn(), canShare: () => false }, data)).toBe(false);
    expect(canShareFiles({ share: vi.fn(), canShare: () => true }, data)).toBe(true);
    expect(
      canShareFiles(
        {
          share: vi.fn(),
          canShare: () => {
            throw new TypeError('unsupported');
          },
        },
        data,
      ),
    ).toBe(false);
  });
});

describe('karooShare / isApkHeadAvailable', () => {
  it('200 且非 text/html 才視為存在', () => {
    expect(
      isApkHeadAvailable({
        ok: true,
        headers: new Headers({ 'content-type': 'application/vnd.android.package-archive' }),
      }),
    ).toBe(true);
    expect(
      isApkHeadAvailable({
        ok: true,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      }),
    ).toBe(false);
    expect(
      isApkHeadAvailable({
        ok: false,
        headers: new Headers(),
      }),
    ).toBe(false);
  });
});
