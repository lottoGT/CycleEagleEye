import { Hono } from 'hono';
import { API, StartVideoPackDownloadRequest } from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import { apiError, readJson } from '../errors.js';
import { localOnly } from '../setup/localOnly.js';
import type { Services } from '../services.js';

const STATUS_BY_CODE = {
  local_mode: 400,
  unsupported: 400,
  no_source: 400,
  busy: 409,
  render_busy: 409,
} as const;

/** 影片製作套件：只限主辦人＋本機（Tailscale Funnel 進來的請求一律 403） */
export function videoPackRoutes(s: Services) {
  const app = new Hono();
  const pack = s.videoPack;

  app.get(API.videoPack, localOnly, requireHost, (c) => c.json(pack.getStatus()));

  app.post(API.videoPack, localOnly, requireHost, async (c) => {
    const body = await readJson(c, StartVideoPackDownloadRequest);
    if (!body.ok) return apiError(c, 400, 'license_not_accepted', '下載前要先勾選「我了解」Remotion 的授權規定');
    const res = pack.start();
    if (!res.ok) return apiError(c, STATUS_BY_CODE[res.code], res.code === 'busy' ? 'video_pack_busy' : `video_pack_${res.code}`, res.message);
    return c.json(pack.getStatus(), 202);
  });

  app.post(API.videoPackCancel, localOnly, requireHost, (c) => {
    pack.cancel();
    return c.json(pack.getStatus());
  });

  app.delete(API.videoPack, localOnly, requireHost, (c) => {
    const res = pack.remove();
    if (!res.ok) {
      const status = res.code === 'local_mode' || res.code === 'bundled_only' ? 400 : 409;
      return apiError(c, status, `video_pack_${res.code}`, res.message);
    }
    return c.json(pack.getStatus());
  });

  return app;
}
