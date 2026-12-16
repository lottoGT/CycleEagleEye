import { useState } from 'react';
import type { RouteRoadAlertsResponse } from '@cgel/shared';
import { Button } from '../../ui/index.js';
import { isEventInAlertSchedule } from '../map-data/roadAlerts.js';
import { RoadAlertsPanel } from '../map-data/RoadAlertsPanel.js';
import type { Slot } from '../map-data/useMapData.js';

export const HOST_ROAD_ALERTS_COLLAPSED_KEY = 'cgel.host.roadAlerts.collapsed';

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadHostRoadAlertsCollapsed(storage: Storage | null = safeStorage()): boolean {
  try {
    return storage?.getItem(HOST_ROAD_ALERTS_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveHostRoadAlertsCollapsed(collapsed: boolean, storage: Storage | null = safeStorage()): void {
  try {
    storage?.setItem(HOST_ROAD_ALERTS_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* localStorage 不可用時僅保留記憶體狀態 */
  }
}

export interface HostRoadAlertsSummary {
  totalCount: number;
  prohibitedCount: number;
  conflictCount: number;
  liveWarning: boolean;
}

export function summarizeHostRoadAlerts(
  data: RouteRoadAlertsResponse | null,
  eventWindow?: { startsAt: number | null; endsAt: number | null } | null,
): HostRoadAlertsSummary {
  if (!data) {
    return { totalCount: 0, prohibitedCount: 0, conflictCount: 0, liveWarning: false };
  }
  let prohibitedCount = 0;
  let conflictCount = 0;
  for (const alert of data.alerts) {
    if (alert.bicycleImpact === 'prohibited') prohibitedCount++;
    if (eventWindow && isEventInAlertSchedule(alert.schedule, eventWindow.startsAt, eventWindow.endsAt)) {
      conflictCount++;
    }
  }
  return {
    totalCount: data.alerts.length,
    prohibitedCount,
    conflictCount,
    liveWarning: Boolean(!data.liveAvailable && data.liveWarning),
  };
}

export interface HostRoadAlertsSectionProps {
  slot: Slot<RouteRoadAlertsResponse>;
  eventWindow?: { startsAt: number | null; endsAt: number | null } | null;
  onReload?: () => void;
  defaultCollapsed?: boolean;
}

export function HostRoadAlertsSection({
  slot,
  eventWindow = null,
  onReload,
  defaultCollapsed,
}: HostRoadAlertsSectionProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() =>
    defaultCollapsed !== undefined ? defaultCollapsed : loadHostRoadAlertsCollapsed(),
  );

  const summary = summarizeHostRoadAlerts(slot.data, eventWindow);
  const countLabel = slot.data
    ? `${summary.totalCount} 筆`
    : slot.loading
      ? '查詢中…'
      : slot.error
        ? '查詢失敗'
        : '—';

  const toggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      saveHostRoadAlertsCollapsed(next);
      return next;
    });
  };

  return (
    <div className="host-road-alerts" data-collapsed={collapsed ? 'true' : 'false'}>
      <div className="host-alerts-head">
        <button
          type="button"
          className="host-alerts-toggle"
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          <span className="host-alerts-chevron" aria-hidden="true">
            {collapsed ? '▸' : '▾'}
          </span>
          <span className="host-alerts-title">路線上的管制與事件</span>
          <span className="host-alerts-count">{countLabel}</span>
          {summary.prohibitedCount > 0 ? (
            <span className="host-alerts-badge is-danger">禁止單車 {summary.prohibitedCount}</span>
          ) : null}
          {summary.conflictCount > 0 ? (
            <span className="host-alerts-badge is-danger">⚠ 時段衝突 {summary.conflictCount}</span>
          ) : null}
          {summary.liveWarning ? <span className="host-alerts-badge is-warn">即時事件未完整</span> : null}
        </button>

        {onReload ? (
          <Button size="sm" variant="ghost" disabled={slot.loading} onClick={onReload}>
            {slot.loading ? '檢查中…' : '重新檢查'}
          </Button>
        ) : null}
      </div>

      {!collapsed ? (
        <div className="host-alerts-body">
          <RoadAlertsPanel slot={slot} eventWindow={eventWindow} onReload={onReload} compact hideHeading />
        </div>
      ) : null}
    </div>
  );
}
