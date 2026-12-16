/**
 * 載入一條路線的沿線資料，並定時更新：
 * - CCTV 清單每 30 分鐘重抓（畫面網址的簽章 24 小時內有效，也順便拿新的）
 * - 天氣每 15 分鐘重抓（伺服器的預報快取 1 小時、觀測 10 分鐘）
 * - 補給點只在 Overpass 部分失敗或還在查時，1 分鐘後重試（最多 3 次）
 * - 沿線路名路網很少變，不定時重抓；但首次冷快取若伺服器先回 partial，每 45 秒背景重抓直到 ok 或 error（最多 6 次）
 * 重新載入時保留舊資料，已拿到的部分先顯示，畫面不會閃成空白或一直轉圈。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MapDataSourceStatus } from '@cgel/shared';
import { fetchMapData, type MapDataKind, type MapDataResponse, type MapDataScope } from './api.js';

export interface Slot<T> {
  data: T | null;
  loading: boolean;
  /** 請求本身失敗（各來源的失敗在 data.sources 裡） */
  error: string | null;
}

export type MapDataState = { [K in MapDataKind]: Slot<MapDataResponse<K>> };

const EMPTY: MapDataState = {
  pois: { data: null, loading: false, error: null },
  cctv: { data: null, loading: false, error: null },
  weather: { data: null, loading: false, error: null },
  roadLabels: { data: null, loading: false, error: null },
};

const REFRESH_MS: Record<MapDataKind, number | null> = {
  pois: null,
  cctv: 30 * 60_000,
  weather: 15 * 60_000,
  roadLabels: null,
};
const POI_RETRY_MS = 60_000;
const POI_RETRIES = 3;

/** 沿線路名收到 partial 時的背景重抓間隔（30–60 秒之間）與上限次數 */
export const ROAD_LABEL_RETRY_MS = 45_000;
export const ROAD_LABEL_MAX_RETRIES = 6;

/** 判斷沿線路名是否需要因 Overpass partial 在背景繼續重抓（ok 或 error 或超過上限即停止） */
export function shouldRetryRoadLabels(
  sources: readonly Pick<MapDataSourceStatus, 'source' | 'state'>[],
  attempt: number,
  maxRetries = ROAD_LABEL_MAX_RETRIES,
): boolean {
  if (attempt >= maxRetries) return false;
  const op = sources.find((x) => x.source === 'overpass');
  return op?.state === 'partial';
}

const DEFAULT_KINDS: readonly MapDataKind[] = ['pois', 'cctv', 'weather', 'roadLabels'];

/** scope 的穩定代號；草稿路線依點的內容 */
export function scopeKey(scope: MapDataScope | null): string {
  if (!scope) return '';
  if (scope.kind === 'route') return `route:${scope.routeId}:${scope.departAt ?? ''}`;
  if (scope.kind === 'event') return `event:${scope.eventId}:${scope.cred.kind}:${scope.cred.token}`;
  const pts = scope.points;
  const a = pts[0];
  const b = pts.at(-1);
  return `draft:${pts.length}:${a?.lat},${a?.lng}:${b?.lat},${b?.lng}:${pts[pts.length >> 1]?.lat}:${scope.departAt ?? ''}`;
}

export function useMapData(scope: MapDataScope | null, kinds: readonly MapDataKind[] = DEFAULT_KINDS) {
  const [state, setState] = useState<MapDataState>(EMPTY);
  const key = scopeKey(scope);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const kindsKey = kinds.join(',');
  const [reloadKey, setReloadKey] = useState(0);
  const lastKeyRef = useRef('');

  useEffect(() => {
    const current = scopeRef.current;
    if (!current) {
      setState(EMPTY);
      return;
    }
    const ctrl = new AbortController();
    const timers: number[] = [];
    const load = async <K extends MapDataKind>(kind: K, attempt = 0) => {
      setState((s) => ({ ...s, [kind]: { ...s[kind], loading: true } }));
      try {
        const data = await fetchMapData(current, kind, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setState((s) => ({ ...s, [kind]: { data, loading: false, error: null } }));
        if (kind === 'pois' && attempt < POI_RETRIES) {
          const op = (data as MapDataResponse<'pois'>).sources.find((x) => x.source === 'overpass');
          if (op && op.state !== 'ok') timers.push(window.setTimeout(() => void load(kind, attempt + 1), POI_RETRY_MS));
        } else if (kind === 'roadLabels') {
          const rl = data as MapDataResponse<'roadLabels'>;
          if (shouldRetryRoadLabels(rl.sources, attempt)) {
            timers.push(window.setTimeout(() => void load(kind, attempt + 1), ROAD_LABEL_RETRY_MS));
          }
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setState((s) => ({ ...s, [kind]: { ...s[kind], loading: false, error: err instanceof Error ? err.message : String(err) } }));
      }
    };
    // 換路線時清掉上一條的資料；手動重新整理時保留
    if (lastKeyRef.current !== key) setState(EMPTY);
    lastKeyRef.current = key;
    for (const kind of kindsKey.split(',') as MapDataKind[]) {
      if (!kind) continue;
      void load(kind);
      const every = REFRESH_MS[kind];
      if (every) timers.push(window.setInterval(() => void load(kind), every));
    }
    return () => {
      ctrl.abort();
      for (const t of timers) {
        window.clearTimeout(t);
        window.clearInterval(t);
      }
    };
  }, [key, kindsKey, reloadKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  return { ...state, reload };
}
