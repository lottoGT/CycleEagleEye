import { useCallback, useEffect, useRef, useState } from 'react';
import type { SystemStatusResponse } from '@cgel/shared';
import { errorText, isLocalOnlyError, isUnauthorizedError, setupApi } from './api.js';

export const STATUS_POLL_MS = 10_000;
export const BROUTER_DOWNLOAD_POLL_MS = 1_500;

export type SystemStatusState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: SystemStatusResponse; fetchedAt: number }
  /** 不是在主辦人電腦上打開（Tailscale 網址進來），系統狀態不開放 */
  | { kind: 'local-only' }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string };

/**
 * 系統狀態：每 10 秒輪詢一次，頁面隱藏時暫停，回到頁面立刻再查一次。
 * local-only／unauthorized 之後就不再輪詢（重新整理頁面才會再試）。
 */
export function useSystemStatus(enabled = true) {
  const [state, setState] = useState<SystemStatusState>({ kind: 'loading' });
  const stopped = useRef(false);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (stopped.current || inFlight.current) return;
    inFlight.current = true;
    try {
      const data = await setupApi.status();
      setState({ kind: 'ready', data, fetchedAt: Date.now() });
    } catch (err) {
      if (isLocalOnlyError(err)) {
        stopped.current = true;
        setState({ kind: 'local-only' });
      } else if (isUnauthorizedError(err)) {
        stopped.current = true;
        setState({ kind: 'unauthorized' });
      } else {
        // 暫時失敗時保留上一份資料，只有還沒有資料時才顯示錯誤
        setState((prev) => (prev.kind === 'ready' ? prev : { kind: 'error', message: errorText(err) }));
      }
    } finally {
      inFlight.current = false;
    }
  }, []);

  const isDownloadingBrouter = state.kind === 'ready' && state.data.brouter === 'downloading';
  const pollMs = isDownloadingBrouter ? BROUTER_DOWNLOAD_POLL_MS : STATUS_POLL_MS;

  useEffect(() => {
    if (!enabled) return;
    stopped.current = false;
    void refresh();
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer === null) timer = setInterval(() => void refresh(), pollMs);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        void refresh();
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, refresh, pollMs]);

  /** Funnel 開關之後 server 直接回新的狀態，不用等下一次輪詢 */
  const replace = useCallback((data: SystemStatusResponse) => {
    setState({ kind: 'ready', data, fetchedAt: Date.now() });
  }, []);

  return { state, refresh, replace };
}
