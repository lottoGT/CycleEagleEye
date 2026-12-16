/**
 * 追蹤被關注車手並向伺服器查詢附近 CCTV（API.eventCctvNear）。
 * 透過 stepNearbyCctvFollow 控制何時重查（首次、換人、移動 > 500 m 且滿 30 秒），
 * 並以 AbortController 避免舊請求覆蓋新結果。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { NEARBY_CCTV_DEFAULT_RADIUS_M, type NearbyCctvResponse } from '@cgel/shared';
import type { EventCredential } from '../spectator/api.js';
import { fetchNearbyCctv } from './api.js';
import {
  initialNearbyCctvFollow,
  stepNearbyCctvFollow,
  type FollowedRiderTarget,
  type NearbyCctvFollowState,
} from './nearbyCctvFollow.js';

export interface NearbyCctvState {
  data: NearbyCctvResponse | null;
  loading: boolean;
  error: string | null;
}

const EMPTY_STATE: NearbyCctvState = {
  data: null,
  loading: false,
  error: null,
};

export function useNearbyCctv(
  eventId: string,
  cred: EventCredential,
  target: FollowedRiderTarget | null,
  radiusM = NEARBY_CCTV_DEFAULT_RADIUS_M,
): NearbyCctvState & { retry: () => void } {
  const [state, setState] = useState<NearbyCctvState>(EMPTY_STATE);
  const [tick, setTick] = useState(0);

  const followRef = useRef<NearbyCctvFollowState>(initialNearbyCctvFollow());
  const inFlightRef = useRef<AbortController | null>(null);
  const prevRiderIdRef = useRef<string | null>(null);
  const scopeKeyRef = useRef('');

  const riderId = target?.riderId ?? null;
  const riderName = target?.name ?? '';
  const lat = target?.pos?.lat ?? null;
  const lng = target?.pos?.lng ?? null;
  const scopeKey = `${eventId}:${cred.kind}:${cred.token}:${radiusM}`;

  // 離開頁面時中斷進行中的查詢
  useEffect(() => {
    return () => {
      inFlightRef.current?.abort();
      inFlightRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (scopeKeyRef.current !== scopeKey) {
      scopeKeyRef.current = scopeKey;
      followRef.current = initialNearbyCctvFollow();
      prevRiderIdRef.current = null;
      inFlightRef.current?.abort();
      inFlightRef.current = null;
      setState(EMPTY_STATE);
    }

    const currentTarget: FollowedRiderTarget | null =
      riderId === null
        ? null
        : {
            riderId,
            name: riderName,
            pos: lat !== null && lng !== null ? { lat, lng } : null,
          };

    // 換關注對象時立刻清掉上一位車手的畫面資料與進行中請求，避免張冠李戴
    if (prevRiderIdRef.current !== riderId) {
      prevRiderIdRef.current = riderId;
      inFlightRef.current?.abort();
      inFlightRef.current = null;
      setState(EMPTY_STATE);
    }

    const { state: nextFollow, decision } = stepNearbyCctvFollow(followRef.current, currentTarget, Date.now());
    followRef.current = nextFollow;

    if (decision.action === 'close') {
      inFlightRef.current?.abort();
      inFlightRef.current = null;
      setState(EMPTY_STATE);
      return;
    }

    if (decision.action === 'idle') {
      if (decision.reason === 'cooldown' && decision.retryAfterMs !== null) {
        const timer = window.setTimeout(() => setTick((t) => t + 1), Math.max(50, decision.retryAfterMs));
        return () => window.clearTimeout(timer);
      }
      return;
    }

    // decision.action === 'fetch'
    inFlightRef.current?.abort();
    const ctrl = new AbortController();
    inFlightRef.current = ctrl;
    const reqCred: EventCredential = { kind: cred.kind, token: cred.token };

    setState((prev) => ({
      data: decision.reason === 'moved' ? prev.data : null,
      loading: true,
      error: null,
    }));

    fetchNearbyCctv(eventId, reqCred, decision.pos, radiusM, ctrl.signal)
      .then((data) => {
        if (ctrl.signal.aborted) return;
        if (inFlightRef.current === ctrl) inFlightRef.current = null;
        setState({ data, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        if (inFlightRef.current === ctrl) inFlightRef.current = null;
        const message = err instanceof Error ? err.message : String(err);
        setState((prev) => ({
          data: decision.reason === 'moved' ? prev.data : null,
          loading: false,
          error: message,
        }));
      });
  }, [scopeKey, eventId, cred.kind, cred.token, radiusM, riderId, riderName, lat, lng, tick]);

  const retry = useCallback(() => {
    followRef.current = initialNearbyCctvFollow();
    setTick((t) => t + 1);
  }, []);

  return { ...state, retry };
}
