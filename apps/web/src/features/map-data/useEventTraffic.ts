/**
 * 載入活動路線即時車流（RouteTrafficResponse）：
 * - 進入觀戰室或車手頁（有路線時）先 GET 一次 API.eventTraffic
 * - 之後透過 WebSocket `{ type: 'traffic', traffic }` 即時更新（不自行輪詢，避免浪費 TDX 配額）
 * - WebSocket 斷線重連後（reconnectSeq > 1）再補抓一次，保留舊資料直到新資料到位
 */
import { useEffect, useRef, useState } from 'react';
import type { RouteTrafficResponse } from '@cgel/shared';
import type { ReplayCredential } from '../spectator/api.js';
import { fetchEventTraffic } from './api.js';
import type { Slot } from './useMapData.js';

export interface UseEventTrafficOptions {
  eventId: string;
  enabled: boolean;
  cred: ReplayCredential;
  subscribeWs?: (fn: (traffic: RouteTrafficResponse) => void) => () => void;
  reconnectSeq?: number;
}

function credKey(cred: ReplayCredential): string {
  if (cred.kind === 'host') return 'host';
  return `${cred.kind}:${cred.token}`;
}

export function useEventTraffic({
  eventId,
  enabled,
  cred,
  subscribeWs,
  reconnectSeq = 0,
}: UseEventTrafficOptions): Slot<RouteTrafficResponse> {
  const [slot, setSlot] = useState<Slot<RouteTrafficResponse>>({
    data: null,
    loading: false,
    error: null,
  });
  const credRef = useRef(cred);
  credRef.current = cred;
  const cKey = credKey(cred);
  const scopeId = `${eventId}:${cKey}`;
  const lastScopeRef = useRef('');

  useEffect(() => {
    if (!enabled) {
      setSlot({ data: null, loading: false, error: null });
      return;
    }
    if (lastScopeRef.current !== scopeId) {
      setSlot({ data: null, loading: true, error: null });
    } else {
      setSlot((prev) => ({ ...prev, loading: true }));
    }
    lastScopeRef.current = scopeId;

    const ctrl = new AbortController();
    fetchEventTraffic(eventId, credRef.current, ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setSlot({ data, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) {
          setSlot((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          }));
        }
      });
    return () => ctrl.abort();
  }, [enabled, eventId, cKey, scopeId]);

  // 斷線重連後（reconnectSeq > 1）補 GET 一次，避免錯失斷線期間的更新
  useEffect(() => {
    if (!enabled || reconnectSeq <= 1) return;
    const ctrl = new AbortController();
    fetchEventTraffic(eventId, credRef.current, ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setSlot({ data, loading: false, error: null });
      })
      .catch(() => {
        /* 保留現有資料，不蓋掉 */
      });
    return () => ctrl.abort();
  }, [enabled, eventId, cKey, reconnectSeq]);

  useEffect(() => {
    if (!enabled || !subscribeWs) return;
    return subscribeWs((traffic) => {
      setSlot({ data: traffic, loading: false, error: null });
    });
  }, [enabled, subscribeWs]);

  return slot;
}
