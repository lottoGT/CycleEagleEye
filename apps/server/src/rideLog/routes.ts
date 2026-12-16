import { Hono } from 'hono';
import { API } from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import type { Services } from '../services.js';
import { buildRideLog, buildRideLogTrash } from './service.js';

export function rideLogRoutes(s: Services) {
  const app = new Hono();
  app.use(API.hostRideLog, requireHost);
  app.get(API.hostRideLog, (c) => {
    if (c.req.query('trash') === '1') return c.json(buildRideLogTrash(s));
    return c.json(buildRideLog(s));
  });
  return app;
}
