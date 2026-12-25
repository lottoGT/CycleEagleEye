import { Hono, type MiddlewareHandler } from 'hono';
import {
  API,
  InstallUpdateRequest,
  UPDATE_BLOCKER_TEXT,
  UpdateSettingsRequest,
  type UpdateCommand,
  type UpdateStatusResponse,
} from '@cgel/shared';
import { requireHost } from '../auth/hostSession.js';
import { apiError, readJson } from '../errors.js';
import { localOnly } from '../setup/localOnly.js';
import type { Services } from '../services.js';

/** 跨站表單送不出 application/json（會先被 CORS 預檢擋下） */
const jsonOnly: MiddlewareHandler = async (c, next) => {
  if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
    return apiError(c, 415, 'json_required', '需要 application/json');
  }
  await next();
};

/** 程式內更新：只限主辦人＋本機（Tailscale Funnel 進來的請求一律 403） */
export function updateRoutes(s: Services) {
  const app = new Hono();
  const bridge = s.update;
  const guard = [localOnly, requireHost] as const;

  app.get(API.update, ...guard, (c) => {
    const status = bridge.status;
    return c.json({
      supported: status !== null,
      status,
      installBlocked: status === null ? null : bridge.blocker(),
    } satisfies UpdateStatusResponse);
  });

  const unsupported = '這個執行方式不能在程式內更新';
  const forward = (command: UpdateCommand) => {
    bridge.command(command);
    return { ok: true };
  };

  app.post(API.updateCheck, ...guard, jsonOnly, (c) => {
    if (!bridge.status) return apiError(c, 409, 'update_unsupported', unsupported);
    return c.json(forward({ kind: 'check' }), 202);
  });

  app.post(API.updateCancel, ...guard, jsonOnly, (c) => {
    if (!bridge.status) return apiError(c, 409, 'update_unsupported', unsupported);
    return c.json(forward({ kind: 'cancel' }), 202);
  });

  app.post(API.updateInstall, ...guard, jsonOnly, async (c) => {
    const status = bridge.status;
    if (!status) return apiError(c, 409, 'update_unsupported', unsupported);
    const body = await readJson(c, InstallUpdateRequest);
    if (!body.ok) return body.response;
    const blocker = bridge.blocker();
    if (blocker) return apiError(c, 409, 'update_blocked', UPDATE_BLOCKER_TEXT[blocker]);
    if (status.phase !== 'idle' || status.available?.version !== body.data.version) {
      return apiError(c, 409, 'update_not_available', '目前不能安裝這個版本，請先檢查更新');
    }
    return c.json(forward({ kind: 'install', version: body.data.version }), 202);
  });

  app.put(API.updateSettings, ...guard, jsonOnly, async (c) => {
    if (!bridge.status) return apiError(c, 409, 'update_unsupported', unsupported);
    const body = await readJson(c, UpdateSettingsRequest);
    if (!body.ok) return body.response;
    return c.json(forward({ kind: 'autoCheck', enabled: body.data.autoCheck }), 202);
  });

  return app;
}
