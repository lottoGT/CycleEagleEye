import { Hono } from 'hono';
import { API, StartOsmPackDownloadRequest } from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import { apiError, readJson } from '../errors.js';
import { localOnly } from '../setup/localOnly.js';
import type { Services } from '../services.js';

const STATUS_BY_CODE = {
  local_mode: 400,
  no_source: 400,
  busy: 409,
} as const;

/** 離線地圖資料包：只給主辦人、只給本機（透過 Tailscale Funnel 過來的請求一律 403） */
export function osmPackRoutes(s: Services) {
  const app = new Hono();
  const pack = s.osmPack;

  app.get(API.osmPack, localOnly, requireHost, (c) => c.json(pack.getStatus()));

  app.post(API.osmPack, localOnly, requireHost, async (c) => {
    const body = await readJson(c, StartOsmPackDownloadRequest);
    if (!body.ok) return apiError(c, 400, 'license_not_accepted', '必須先勾選「我了解地圖資料的 ODbL 授權」才能下載');
    const res = pack.start();
    if (!res.ok) return apiError(c, STATUS_BY_CODE[res.code], res.code === 'busy' ? 'osm_pack_busy' : `osm_pack_${res.code}`, res.message);
    return c.json(pack.getStatus(), 202);
  });

  app.post(API.osmPackCancel, localOnly, requireHost, (c) => {
    pack.cancel();
    return c.json(pack.getStatus());
  });

  app.delete(API.osmPack, localOnly, requireHost, (c) => {
    const res = pack.remove();
    if (!res.ok) return apiError(c, res.code === 'busy' ? 409 : 400, `osm_pack_${res.code}`, res.message);
    return c.json(pack.getStatus());
  });

  return app;
}
