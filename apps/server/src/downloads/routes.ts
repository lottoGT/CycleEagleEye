/**
 * 公開下載路由：供應 Karoo 擴充安裝檔（APK），供加入頁分享給 Hammerhead App 安裝。
 * 不需要登入；以檔案串流送出，不整個讀進記憶體。
 */
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { API } from '@cgel/shared';
import { config } from '../config.js';
import { apiError } from '../errors.js';

export interface DownloadRouteOptions {
  karooApkPath?: string;
}

const APK_MIME = 'application/vnd.android.package-archive';
const APK_DISPOSITION = 'attachment; filename="cgel-karoo.apk"';

export function downloadRoutes(opts: DownloadRouteOptions = {}) {
  const app = new Hono();
  const apkPath = opts.karooApkPath ?? config.karooApkPath;

  app.on(['GET', 'HEAD'], API.karooApk, async (c) => {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(apkPath);
    } catch {
      return c.req.method === 'HEAD'
        ? new Response(null, { status: 404 })
        : apiError(c, 404, 'apk_not_found', '尚未提供 Karoo 擴充安裝檔');
    }

    if (!stat.isFile()) {
      return c.req.method === 'HEAD'
        ? new Response(null, { status: 404 })
        : apiError(c, 404, 'apk_not_found', '尚未提供 Karoo 擴充安裝檔');
    }

    const headers = new Headers({
      'Content-Type': APK_MIME,
      'Content-Disposition': APK_DISPOSITION,
      'Content-Length': String(stat.size),
      'Cache-Control': 'no-cache',
    });

    if (c.req.method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }

    const stream = Readable.toWeb(fs.createReadStream(apkPath)) as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  return app;
}
