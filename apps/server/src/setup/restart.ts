import type { ServerResponse } from 'node:http';
import { SETUP_RESTART_EXIT_CODE } from '@cgel/shared';

export type RestartHandler = (exitCode: number) => void;

let registeredRestartHandler: RestartHandler | null = null;
let runtimePort: number | null = null;

/** 由 index.ts 在啟動 server 後註冊優雅關閉與結束碼處理 */
export function registerRestartHandler(handler: RestartHandler | null): void {
  registeredRestartHandler = handler;
}

export function getRegisteredRestartHandler(): RestartHandler | null {
  return registeredRestartHandler;
}

/** 記錄實際監聽埠號（例如啟動時傳入動態埠號） */
export function registerRuntimePort(port: number | null): void {
  runtimePort = port;
}

export function getRuntimePort(): number | null {
  return runtimePort;
}

/**
 * 等 HTTP 回應送出後再觸發重啟（避免 server.closeAllConnections 把 202 回應掐斷）。
 * 在 @hono/node-server 下等 ServerResponse finish 事件；在 app.request() 測試中用 setImmediate。
 */
export function scheduleAfterResponse(outgoing: ServerResponse | undefined, callback: () => void): void {
  let fired = false;
  const runOnce = () => {
    if (fired) return;
    fired = true;
    clearTimeout(fallbackTimer);
    callback();
  };

  const fallbackTimer = setTimeout(runOnce, 500);
  fallbackTimer.unref?.();

  if (outgoing && typeof outgoing.once === 'function') {
    if (outgoing.writableFinished) {
      setImmediate(runOnce);
    } else {
      outgoing.once('finish', () => setImmediate(runOnce));
      outgoing.once('close', () => setImmediate(runOnce));
    }
  } else {
    setImmediate(runOnce);
  }
}

export function defaultRestartExit(exitCode: number = SETUP_RESTART_EXIT_CODE): void {
  process.exit(exitCode);
}
