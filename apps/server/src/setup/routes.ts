import type { ServerResponse } from 'node:http';
import { Hono } from 'hono';
import {
  API,
  safeTailscaleApproveUrl,
  SetFunnelRequest,
  SETUP_FIELDS,
  SETUP_RESTART_EXIT_CODE,
  UpdateSetupFieldsRequest,
  type FunnelErrorDetails,
  type SetupFieldState,
  type SetupFieldsResponse,
} from '@cgel/shared';
import { clearHostSessions, endHostSession, startHostSession } from '../auth/hostSession.js';
import { config } from '../config.js';
import { apiError, readJson } from '../errors.js';
import { readEnvFile, updateEnvFile, validateSetupValues } from './envFile.js';
import { localOnly, requireSetupAuth } from './localOnly.js';
import {
  defaultRestartExit,
  getRegisteredRestartHandler,
  scheduleAfterResponse,
  type RestartHandler,
} from './restart.js';
import { SystemStatusService, type SystemStatusOptions } from './status.js';

export interface SetupRoutesOptions {
  adminPasscode: string | (() => string);
  onPasscodeChange?: (nextPasscode: string) => void;
  envFile?: string;
  envExampleFile?: string;
  supervised?: boolean;
  onRestart?: RestartHandler;
  status?: SystemStatusService | SystemStatusOptions;
}

export function setupRoutes(opts: SetupRoutesOptions) {
  const app = new Hono();
  const rawAdminPasscode = opts.adminPasscode;
  const getAdminPasscode =
    typeof rawAdminPasscode === 'function' ? rawAdminPasscode : () => rawAdminPasscode;
  const envFile = opts.envFile ?? config.envFile;
  const envExampleFile = opts.envExampleFile ?? config.envExampleFile;
  const supervised = opts.supervised ?? config.supervised;
  const statusService =
    opts.status instanceof SystemStatusService ? opts.status : new SystemStatusService(opts.status);
  let restartPending = false;
  let restartScheduled = false;

  const isFirstRun = (): boolean => {
    if (getAdminPasscode().trim() !== '') return false;
    const envMap = readEnvFile(envFile);
    return !(envMap.get('ADMIN_PASSCODE')?.trim());
  };

  const buildFieldsResponse = (envMap: Map<string, string>): SetupFieldsResponse => {
    const firstRun = !getAdminPasscode().trim() && !(envMap.get('ADMIN_PASSCODE')?.trim());
    const fields: SetupFieldState[] = SETUP_FIELDS.map((def) => {
      const val = envMap.get(def.key) ?? '';
      const isSet = val.length > 0;
      return {
        key: def.key,
        isSet,
        value: def.secret ? null : isSet ? val : null,
      };
    });
    return { firstRun, fields, restartPending, supervised };
  };

  app.get(API.setupFields, localOnly, requireSetupAuth(isFirstRun, { allowFirstRun: true }), (c) => {
    const envMap = readEnvFile(envFile);
    return c.json(buildFieldsResponse(envMap));
  });

  app.put(API.setupFields, localOnly, requireSetupAuth(isFirstRun, { allowFirstRun: true }), async (c) => {
    const body = await readJson(c, UpdateSetupFieldsRequest);
    if (!body.ok) return body.response;

    const wasFirstRun = isFirstRun();
    const validation = validateSetupValues(body.data.values, { firstRun: wasFirstRun });
    if (!validation.ok) {
      return apiError(c, 400, validation.code, validation.message);
    }

    const updatedEnv = updateEnvFile({
      envPath: envFile,
      examplePath: envExampleFile,
      updates: validation.normalized,
    });

    const changedKeys = Object.keys(validation.normalized);
    const nextPasscode = validation.normalized.ADMIN_PASSCODE;
    if (typeof nextPasscode === 'string') {
      // 密碼存檔後即時套用到執行中的 server，並清除所有舊 session；
      // 首次設定另發給目前精靈視窗一個主辦人 session，讓它可以繼續填寫其他選填設定。
      opts.onPasscodeChange?.(nextPasscode);
      clearHostSessions();
      if (wasFirstRun) {
        startHostSession(c);
      } else {
        endHostSession(c);
      }
    }

    if (changedKeys.some((key) => key !== 'ADMIN_PASSCODE')) {
      restartPending = true;
    }

    return c.json(buildFieldsResponse(updatedEnv));
  });

  app.post(API.setupRestart, localOnly, requireSetupAuth(isFirstRun), (c) => {
    if (!supervised) {
      return apiError(
        c,
        409,
        'setup_not_supervised',
        '目前不是由桌面程式啟動，無法自動重新啟動，請手動關閉再重新開啟伺服器',
      );
    }

    if (!restartScheduled) {
      restartScheduled = true;
      const handler = opts.onRestart ?? getRegisteredRestartHandler() ?? defaultRestartExit;
      const outgoing = (c.env as { outgoing?: ServerResponse } | undefined)?.outgoing;
      scheduleAfterResponse(outgoing, () => handler(SETUP_RESTART_EXIT_CODE));
    }

    return c.json({ ok: true }, 202);
  });

  app.get(API.systemStatus, localOnly, requireSetupAuth(isFirstRun, { allowFirstRun: true }), async (c) => {
    const data = await statusService.getStatus();
    return c.json(data);
  });

  app.post(API.systemFunnel, localOnly, requireSetupAuth(isFirstRun), async (c) => {
    const body = await readJson(c, SetFunnelRequest);
    if (!body.ok) return body.response;

    const result = await statusService.setFunnel(body.data.on);
    if (!result.ok) {
      const details: FunnelErrorDetails = { approveUrl: safeTailscaleApproveUrl(result.approveUrl) };
      return apiError(c, 409, result.code, result.reason, details);
    }
    return c.json(result.status);
  });

  return app;
}
