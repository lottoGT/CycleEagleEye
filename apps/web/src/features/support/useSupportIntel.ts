import { useCallback, useEffect, useMemo, useState } from 'react';
import { TRAFFIC_POLL_INTERVAL_MS, type RouteTrafficResponse, type ServerMessage, type SupportJoinResponse } from '@cgel/shared';
import { useEventChat, type ChatWsEvent } from '../chat/index.js';
import { fetchEventTraffic } from '../map-data/api.js';
import { useEventTraffic } from '../map-data/useEventTraffic.js';
import { useMapData } from '../map-data/useMapData.js';
import { useRoadAlerts } from '../map-data/useRoadAlerts.js';

function channel<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    subscribe(listener: (value: T) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(value: T) {
      for (const listener of listeners) listener(value);
    },
  };
}

export function useSupportIntel(vehicle: SupportJoinResponse, revoked: boolean, showTraffic: boolean, ended: boolean) {
  const { eventId, supportToken: token, points } = vehicle;
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const chats = useMemo(() => channel<ChatWsEvent>(), []);
  const trafficUpdates = useMemo(() => channel<RouteTrafficResponse>(), []);
  const receive = useCallback((msg: ServerMessage, firstSnapshot: boolean) => {
    if (firstSnapshot) setReconnectSeq(seq => seq + 1);
    if (msg.type === 'chat' || msg.type === 'chat_deleted') chats.publish(msg);
    if (msg.type === 'traffic') trafficUpdates.publish(msg.traffic);
  }, [chats, trafficUpdates]);

  const chat = useEventChat({
    eventId, cred: { kind: 'support', token }, subscribeWs: chats.subscribe, reconnectSeq,
  });
  // map-data 的 rider 分支只決定 HTTP 傳輸方式（Bearer、不帶 cookie）。
  // 實際身分由 server 驗證 supportToken，沒有取得車手或觀戰憑證。
  const cred = useMemo(() => ({ kind: 'rider', token } as const), [token]);
  const enabled = !revoked && points.length >= 2;
  const scope = enabled ? { kind: 'event', eventId, cred } as const : null;
  const data = useMapData(scope, ['pois', 'cctv', 'weather']);
  const alerts = useRoadAlerts(scope);
  const watching = enabled && showTraffic;
  const traffic = useEventTraffic({
    eventId, enabled: watching, cred, subscribeWs: trafficUpdates.subscribe, reconnectSeq,
  });

  // 只有補給車在線時，伺服器不啟動車流廣播。收到廣播就重新計時，
  // 超過一輪仍沒有更新才補查；離開路況分頁或活動結束即取消。
  useEffect(() => {
    if (!watching || ended || traffic.loading) return;
    const ctrl = new AbortController();
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const next = await fetchEventTraffic(eventId, cred, ctrl.signal);
        if (!ctrl.signal.aborted) trafficUpdates.publish(next);
      } catch {
        // 保留帶更新時間的上一份資料，下一輪重試。
      }
    }, TRAFFIC_POLL_INTERVAL_MS + 5000);
    return () => {
      window.clearInterval(timer);
      ctrl.abort();
    };
  }, [watching, ended, traffic.data, traffic.loading, eventId, cred, trafficUpdates]);
  return { chat, data, alerts, traffic, receive };
}
