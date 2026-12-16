import { Hono } from 'hono';
import { API, UpdateHostSettingsRequest } from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import { apiError, readJson } from '../errors.js';
import type { Services } from '../services.js';

export function hostSettingsRoutes(s: Services) {
  const app = new Hono();

  app.get(API.hostSettings, requireHost, (c) => {
    return c.json(s.hostSettings.getResponse());
  });

  app.patch(API.hostSettings, requireHost, async (c) => {
    const body = await readJson(c, UpdateHostSettingsRequest);
    if (!body.ok) return body.response;
    const res = s.hostSettings.update(body.data);
    if (!res.ok) return apiError(c, 400, res.code, res.message);
    return c.json(res.data);
  });

  return app;
}
