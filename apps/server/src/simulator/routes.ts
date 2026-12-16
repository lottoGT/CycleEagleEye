import { Hono } from 'hono';
import { API, SimulatorStartRequest } from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import { apiError, pathParam, readJson } from '../errors.js';
import type { Services } from '../services.js';

const START_ERRORS = {
  event_not_found: [404, '找不到活動'],
  route_required: [409, '活動沒有路線，模擬器無法前進'],
  ride_not_live: [409, '活動還沒開放定位（開始前 30 分鐘才開放）'],
  ride_ended: [409, '活動已結束'],
} as const;

/** 主辦人開發用：POST 啟動、DELETE 停止（?purge=1 同時刪除假車手）、GET 狀態 */
export function simulatorRoutes(s: Services) {
  const app = new Hono();
  const path = API.simulator(':eventId');
  app.use(path, requireHost);

  app.get(path, (c) => c.json(s.simulator.status(pathParam(c, 'eventId'))));

  app.post(path, async (c) => {
    const body = await readJson(c, SimulatorStartRequest);
    if (!body.ok) return body.response;
    const result = s.simulator.start(pathParam(c, 'eventId'), body.data);
    if (!result.ok) {
      const [status, message] = START_ERRORS[result.code];
      return apiError(c, status, result.code, message);
    }
    return c.json(result.status);
  });

  app.delete(path, (c) => {
    const eventId = pathParam(c, 'eventId');
    if (c.req.query('purge') === '1') s.simulator.purge(eventId);
    else s.simulator.stop(eventId);
    return c.json(s.simulator.status(eventId));
  });

  return app;
}
