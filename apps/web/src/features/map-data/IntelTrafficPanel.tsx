/**
 * 戰情情報欄專用「即時車流摘要」面板：
 * - 比例條＋各路況（順暢／車多／壅塞／封閉／無資料）所佔 km 數
 * - 更新時間與「依 TDX 即時路況模擬示意（非真實車輛位置）」說明
 * - 承接原本浮在地圖上的車流與道路管制大圖例與授權標示
 */
import { useMemo } from 'react';
import {
  ROAD_ALERTS_ATTRIBUTION,
  TRAFFIC_ATTRIBUTION,
  type RoutePoint,
  type RouteRoadAlertsResponse,
  type RouteTrafficResponse,
} from '@cgel/shared';
import { summarizeTrafficByStatus } from './intelDashboard.js';
import { formatTime } from './present.js';
import type { Slot } from './useMapData.js';

export interface IntelTrafficPanelProps {
  points: readonly RoutePoint[];
  trafficSlot?: Slot<RouteTrafficResponse> | null;
  roadAlerts?: RouteRoadAlertsResponse | null;
  drawableAlertCount?: number;
  trafficLayerEnabled?: boolean;
  onToggleTrafficLayer?: () => void;
  /** 是否為無活動綁定的路線預覽 */
  isStandalonePreview?: boolean;
}

export function IntelTrafficPanel({
  points,
  trafficSlot = null,
  roadAlerts = null,
  drawableAlertCount = 0,
  trafficLayerEnabled = true,
  onToggleTrafficLayer,
  isStandalonePreview = false,
}: IntelTrafficPanelProps) {
  const traffic = trafficSlot?.data ?? null;
  const summary = useMemo(
    () => summarizeTrafficByStatus(points, traffic?.segments ?? []),
    [points, traffic?.segments],
  );

  const updatedLabel = traffic?.updatedAt != null ? formatTime(traffic.updatedAt) : null;
  const attributionText =
    traffic?.attribution.text ?? roadAlerts?.attribution.text ?? TRAFFIC_ATTRIBUTION.text;
  const advisoryUrl = roadAlerts?.attribution.advisoryUrl ?? ROAD_ALERTS_ATTRIBUTION.advisoryUrl;

  return (
    <div className="id-tr-summary">
      {traffic && !traffic.liveAvailable && traffic.warning ? (
        <div className="md-alerts-warn" role="alert">
          <p>⚠ {traffic.warning}</p>
        </div>
      ) : null}

      {trafficSlot?.error && !traffic ? (
        <div className="md-alerts-warn" role="alert">
          <p>即時車流載入失敗：{trafficSlot.error}</p>
        </div>
      ) : null}

      {trafficSlot?.loading && !traffic ? (
        <p className="id-cctv-empty-msg">載入即時車流中…</p>
      ) : !traffic ? (
        <p className="id-cctv-empty-msg">
          {isStandalonePreview
            ? '單純路線預覽未綁定活動，暫無即時車流資料；建立活動或開啟觀戰室後可查看 TDX 即時路況。'
            : '目前沒有即時車流資料。'}
        </p>
      ) : (
        <>
          {summary.totalDistanceM > 0 ? (
            <div
              className="id-tr-bar"
              role="img"
              aria-label={`路線總長 ${summary.totalKm.toFixed(1)} 公里路況分布`}
            >
              {summary.items
                .filter((item) => item.distanceM > 0)
                .map((item) => (
                  <span
                    key={item.status}
                    className="id-tr-bar-seg"
                    data-status={item.status}
                    data-dashed={item.dashed ? 'true' : undefined}
                    style={
                      {
                        width: `${item.pct.toFixed(2)}%`,
                        backgroundColor: item.color,
                        '--seg-color': item.color,
                      } as React.CSSProperties
                    }
                    title={`${item.label}：${item.km.toFixed(1)} km（${Math.round(item.pct)}%）`}
                  />
                ))}
            </div>
          ) : null}

          <ul className="id-tr-grid" aria-label="各路況里程摘要">
            {summary.items.map((item) => (
              <li key={item.status} className="id-tr-stat">
                <span
                  className={item.dashed ? 'md-traffic-swatch md-traffic-swatch-dashed' : 'md-traffic-swatch'}
                  style={{ '--tr-color': item.color } as React.CSSProperties}
                  aria-hidden="true"
                />
                <span className="id-tr-stat-label">{item.label}</span>
                <span className="id-tr-stat-km">{item.km.toFixed(1)} km</span>
              </li>
            ))}
          </ul>

          <div className="id-tr-meta">
            <p>
              {updatedLabel ? `更新時間 ${updatedLabel} · ` : ''}
              依 TDX 即時路況模擬示意（非真實車輛位置）
            </p>
            <p>灰色路段無資料，不顯示模擬車流。</p>
            {onToggleTrafficLayer && summary.hasActiveData ? (
              <div>
                <button
                  type="button"
                  className="md-layer-btn"
                  aria-pressed={trafficLayerEnabled}
                  onClick={onToggleTrafficLayer}
                >
                  {trafficLayerEnabled ? '地圖車流圖層：開啟' : '地圖車流圖層：已隱藏'}
                </button>
              </div>
            ) : null}
          </div>
        </>
      )}

      {drawableAlertCount > 0 || roadAlerts ? (
        <div className="id-tr-alerts-legend">
          <ul className="md-traffic-legend" aria-label="道路管制地圖圖例">
            <li className="md-traffic-legend-item">
              <span className="md-alert-swatch md-alert-swatch-prohibited" aria-hidden="true" />
              <span>禁止單車</span>
            </li>
            <li className="md-traffic-legend-item">
              <span className="md-alert-swatch md-alert-swatch-restricted" aria-hidden="true" />
              <span>單車受限</span>
            </li>
            <li className="md-traffic-legend-item">
              <span className="md-alert-swatch-point" aria-hidden="true">⚠</span>
              <span>點狀事件</span>
            </li>
          </ul>
          <p className="md-traffic-note">
            僅供參考，出發前以{' '}
            <a href={advisoryUrl} target="_blank" rel="noreferrer noopener" className="md-traffic-ext">
              公路局 168 ↗
            </a>{' '}
            為準
          </p>
        </div>
      ) : null}

      <p className="id-tr-attr">
        {attributionText}
        {updatedLabel ? `（更新時間 ${updatedLabel}）` : ''}
      </p>
    </div>
  );
}
