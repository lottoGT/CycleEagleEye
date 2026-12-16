import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API } from '@cgel/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from '../testing.js';
import { downloadRoutes } from './routes.js';

describe('downloads / karooApk', () => {
  let tmpDir: string;
  let apkPath: string;
  let payload: Uint8Array;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-karoo-apk-'));
    apkPath = path.join(tmpDir, 'cgel-karoo.apk');
    // 模擬 APK（ZIP 魔術字開頭 + 多塊資料，確保串流送出完整）
    const buf = Buffer.alloc(128 * 1024);
    buf.write('PK\x03\x04', 0, 'latin1');
    for (let i = 4; i < buf.length; i++) buf[i] = i & 0xff;
    fs.writeFileSync(apkPath, buf);
    payload = new Uint8Array(buf);
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('檔案存在時 GET 回傳 200、正確標頭與完整內容', async () => {
    const app = downloadRoutes({ karooApkPath: apkPath });
    const res = await app.request(API.karooApk);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="cgel-karoo.apk"');
    expect(res.headers.get('content-length')).toBe(String(payload.byteLength));
    expect(res.headers.get('cache-control')).toBe('no-cache');

    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.byteLength).toBe(payload.byteLength);
    expect(Buffer.compare(Buffer.from(body), Buffer.from(payload))).toBe(0);
  });

  it('檔案存在時 HEAD 回傳 200、完整標頭但不送內容', async () => {
    const app = downloadRoutes({ karooApkPath: apkPath });
    const res = await app.request(API.karooApk, { method: 'HEAD' });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="cgel-karoo.apk"');
    expect(res.headers.get('content-length')).toBe(String(payload.byteLength));
    expect(res.headers.get('cache-control')).toBe('no-cache');

    const body = await res.arrayBuffer();
    expect(body.byteLength).toBe(0);
  });

  it('檔案不存在時 GET 回傳 404 apk_not_found、HEAD 回傳 404 不送內容', async () => {
    const app = downloadRoutes({ karooApkPath: path.join(tmpDir, 'missing.apk') });

    const getRes = await app.request(API.karooApk);
    expect(getRes.status).toBe(404);
    const json = (await getRes.json()) as { error: { code: string } };
    expect(json.error.code).toBe('apk_not_found');

    const headRes = await app.request(API.karooApk, { method: 'HEAD' });
    expect(headRes.status).toBe(404);
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);
  });

  it('路徑是資料夾而非檔案時回傳 404 apk_not_found', async () => {
    const app = downloadRoutes({ karooApkPath: tmpDir });
    const res = await app.request(API.karooApk);
    expect(res.status).toBe(404);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('apk_not_found');
  });

  it('掛在 createApp 上可直接存取且不需登入', async () => {
    const { app, services } = setup();
    try {
      const res = await app.request(API.karooApk);
      // 測試環境沒有實體 APK 時應命中下載路由回 404 apk_not_found（或若有檔案則 200）
      if (res.status === 404) {
        const json = (await res.json()) as { error: { code: string } };
        expect(json.error.code).toBe('apk_not_found');
      } else {
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive');
      }
    } finally {
      services.dispose();
    }
  });
});
