import { Hono } from 'hono';
import { API } from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import type { Services } from '../services.js';

/** 影片工具狀態與重試：只限主辦人。下載來源寫死在 shared，這裡不收任何參數 */
export function videoToolsRoutes(s: Services) {
  const app = new Hono();

  app.get(API.videoTools, requireHost, (c) => c.json(s.videoTools.status()));

  app.post(API.videoToolsRetry, requireHost, (c) => {
    s.videoTools.retry();
    return c.json(s.videoTools.status());
  });

  return app;
}
