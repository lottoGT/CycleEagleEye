/**
 * 載入一條路線（已儲存或編輯中草稿）上的固定管制與 TDX 即時事件。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RouteRoadAlertsResponse } from '@cgel/shared';
import { fetchRoadAlerts, type RoadAlertsScope } from './api.js';
import type { Slot } from './useMapData.js';

type RoadSlot = Slot<RouteRoadAlertsResponse> & { slow?: boolean };
const EMPTY_SLOT: RoadSlot = { data: null, loading: false, error: null };

export function roadAlertsScopeKey(scope: RoadAlertsScope | null): string {
  if (!scope) return '';
  if (scope.kind === 'route') return `route:${scope.routeId}`;
  if (scope.kind === 'event') {
    const ck = scope.cred.kind === 'host' ? 'host' : `${scope.cred.kind}:${scope.cred.token}`;
    return `event:${scope.eventId}:${ck}`;
  }
  const pts = scope.points;
  const a = pts[0];
  const b = pts.at(-1);
  return `draft:${pts.length}:${a?.lat},${a?.lng}:${b?.lat},${b?.lng}:${pts[pts.length >> 1]?.lat}`;
}

/** 提示與請求共用生命週期，重試或切換活動後舊回應不可覆蓋新結果。 */
export function queryRoadAlerts(
  scope: RoadAlertsScope,
  update: (reduce: (prev: RoadSlot) => RoadSlot) => void,
) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => update(prev => ({ ...prev, slow: true })), 10_000);
  void fetchRoadAlerts(scope, ctrl.signal).then(
    data => {
      clearTimeout(timer);
      if (!ctrl.signal.aborted) update(() => ({ data, loading: false, error: null }));
    },
    err => {
      clearTimeout(timer);
      if (!ctrl.signal.aborted) update(prev => ({
        data: prev.data, loading: false, error: err instanceof Error ? err.message : String(err),
      }));
    },
  );
  return () => {
    clearTimeout(timer);
    ctrl.abort();
  };
}

export function useRoadAlerts(scope: RoadAlertsScope | null): RoadSlot & { reload: () => void } {
  const [slot, setSlot] = useState<RoadSlot>(EMPTY_SLOT);
  const key = roadAlertsScopeKey(scope);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [reloadKey, setReloadKey] = useState(0);
  const lastEntityRef = useRef('');

  useEffect(() => {
    const current = scopeRef.current;
    if (!current) {
      setSlot(EMPTY_SLOT);
      lastEntityRef.current = '';
      return;
    }

    const entityKey =
      current.kind === 'route'
        ? `route:${current.routeId}`
        : current.kind === 'event'
          ? `event:${current.eventId}`
          : 'draft';
    if (lastEntityRef.current !== entityKey) {
      setSlot({ data: null, loading: true, error: null });
    } else {
      setSlot((prev) => ({ data: prev.data, loading: true, error: null }));
    }
    lastEntityRef.current = entityKey;

    return queryRoadAlerts(current, setSlot);
  }, [key, reloadKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  return { ...slot, reload };
}
