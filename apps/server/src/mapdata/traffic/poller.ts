/**
 * 活動即時車流背景輪詢排程器：
 * - 只在該活動有觀戰者（spectator）或車手（rider）WebSocket 連線時，每 3 分鐘（TRAFFIC_POLL_INTERVAL_MS）更新一次
 * - 無人連線時立即停止計時器，不浪費 TDX 配額
 * - 更新完成後透過 room.publish 廣播 { type: 'traffic', traffic } 給該活動連線
 */
import { TRAFFIC_POLL_INTERVAL_MS, type RoutePoint, type RouteTrafficResponse } from '@cgel/shared';
import type { Clock, EventStore } from '../../events/store.js';
import type { RouteProvider } from '../../room/routeProvider.js';

export interface TrafficPollerDeps {
  events: Pick<EventStore, 'get' | 'isTrashed'>;
  routes: RouteProvider;
  clock: Clock;
  fetchTraffic: (points: readonly RoutePoint[]) => Promise<RouteTrafficResponse>;
  publish: (eventId: string, traffic: RouteTrafficResponse) => void;
  pollIntervalMs?: number;
}

export class TrafficPoller {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inFlight = new Set<string>();
  private readonly intervalMs: number;

  constructor(private readonly deps: TrafficPollerDeps) {
    this.intervalMs = deps.pollIntervalMs ?? TRAFFIC_POLL_INTERVAL_MS;
  }

  /** 目前正在輪詢中的活動數量（供測試檢查） */
  get activeCount(): number {
    return this.timers.size;
  }

  isPolling(eventId: string): boolean {
    return this.timers.has(eventId);
  }

  /** RoomService 的觀戰／車手連線數異動時呼叫 */
  syncWatchers(eventId: string, watcherCount: number): void {
    if (watcherCount <= 0) {
      const existing = this.timers.get(eventId);
      if (existing) {
        clearInterval(existing);
        this.timers.delete(eventId);
      }
      return;
    }

    if (this.timers.has(eventId)) return;
    const event = this.deps.events.get(eventId);
    if (!event || this.deps.events.isTrashed(eventId) || !event.routeId) return;
    if (this.deps.clock() >= event.endsAt) return;

    const timer = setInterval(() => {
      void this.pollOnce(eventId);
    }, this.intervalMs);
    timer.unref();
    this.timers.set(eventId, timer);
  }

  /** 執行單次路況更新並廣播給房間（定時器觸發，測試亦可直接呼叫驗證） */
  async pollOnce(eventId: string): Promise<RouteTrafficResponse | null> {
    if (this.inFlight.has(eventId)) return null;
    const event = this.deps.events.get(eventId);
    if (!event || this.deps.events.isTrashed(eventId) || !event.routeId || this.deps.clock() >= event.endsAt) {
      this.syncWatchers(eventId, 0);
      return null;
    }
    const route = this.deps.routes.getRoute(event.routeId);
    if (!route || route.points.length < 2) return null;

    this.inFlight.add(eventId);
    try {
      const traffic = await this.deps.fetchTraffic(route.points);
      // 等待期間可能已無人連線或活動被刪除／結束
      if (!this.timers.has(eventId)) return traffic;
      this.deps.publish(eventId, traffic);
      return traffic;
    } catch {
      return null;
    } finally {
      this.inFlight.delete(eventId);
    }
  }

  stopAll(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }
}
