/**
 * 即時車流與道路管制圖例、模擬示意標示、TDX 授權標示與降級警告（供路線預覽、觀戰室與車手地圖共用）。
 * 桌機預設展開，手機／小螢幕預設將圖例收合以保留地圖空間，警告與精簡標示仍固定可見。
 */
import { useEffect, useState } from 'react';
import {
  ROAD_ALERTS_ATTRIBUTION,
  TRAFFIC_ATTRIBUTION,
  type RouteRoadAlertsResponse,
  type RouteTrafficResponse,
} from '@cgel/shared';
import {
  TRAFFIC_STATUS_META,
  TRAFFIC_STATUS_ORDER,
  hasActiveTrafficData,
} from '../god-eye/trafficSim.js';
import { formatTime } from './present.js';

export interface TrafficOverlayProps {
  traffic?: RouteTrafficResponse | null;
  /** 車流圖層是否開啟 */
  enabled?: boolean;
  /** 道路管制回應（有可畫項目或 liveAvailable=false 時顯示圖例或誠實警告） */
  roadAlerts?: RouteRoadAlertsResponse | null;
  /** 道路管制圖層是否開啟 */
  roadAlertsEnabled?: boolean;
  /** 實際會畫在地圖上的管制／事件筆數（不含新聞與 AI 低相關過濾項） */
  drawableAlertCount?: number;
  /** 小螢幕模式（手機直向／緊湊橫向）：預設收合圖例，可點擊展開 */
  compact?: boolean;
  /** 戰情儀表板地圖模式：收合時只保留精簡的「圖例」按鈕，大圖例移至情報欄 */
  legendButtonOnly?: boolean;
  /** 選填：提供直接開關車流圖層的按鈕（例如車手地圖） */
  onToggleEnabled?: () => void;
  className?: string;
}

function formatLiveAlertsWarning(rawWarning: string | null): string {
  const base = '即時事件暫時無法取得，只顯示固定管制';
  if (!rawWarning) return base;
  if (rawWarning.includes(base)) return rawWarning;
  const detailMatch = /（([^）]+)）/.exec(rawWarning);
  if (detailMatch?.[1] && !detailMatch[1].includes('僅顯示固定管制')) {
    return `${base}（${detailMatch[1]}）`;
  }
  return base;
}

export function TrafficOverlay({
  traffic = null,
  enabled = false,
  roadAlerts = null,
  roadAlertsEnabled = true,
  drawableAlertCount = 0,
  compact = false,
  legendButtonOnly = false,
  onToggleEnabled,
  className,
}: TrafficOverlayProps) {
  const [open, setOpen] = useState(!(compact || legendButtonOnly));

  useEffect(() => {
    setOpen(!(compact || legendButtonOnly));
  }, [compact, legendButtonOnly]);

  const hasTrafficData = Boolean(enabled && traffic && hasActiveTrafficData(traffic.segments));
  const showTrafficWarning = Boolean(enabled && traffic && !traffic.liveAvailable && traffic.warning);
  const trafficActive = hasTrafficData || showTrafficWarning;

  const hasDrawableAlerts = Boolean(roadAlertsEnabled && roadAlerts && drawableAlertCount > 0);
  const showAlertsWarning = Boolean(roadAlerts && !roadAlerts.liveAvailable);
  const alertsActive = hasDrawableAlerts || showAlertsWarning;

  if (!trafficActive && !alertsActive) return null;

  const updatedLabel = hasTrafficData && traffic?.updatedAt != null ? formatTime(traffic.updatedAt) : null;
  const attributionText = roadAlerts?.attribution.text ?? traffic?.attribution.text ?? TRAFFIC_ATTRIBUTION.text;
  const advisoryUrl = roadAlerts?.attribution.advisoryUrl ?? ROAD_ALERTS_ATTRIBUTION.advisoryUrl;
  const alertsWarningText = showAlertsWarning ? formatLiveAlertsWarning(roadAlerts?.liveWarning ?? null) : null;

  // 只有警告（無車流資料且無可畫的道路管制）：顯示精簡警告卡片與授權標示（若 legendButtonOnly 且警告已在情報欄呈現，不佔地圖空間）
  if (!hasTrafficData && !hasDrawableAlerts) {
    if (legendButtonOnly) return null;
    return (
      <aside
        className={`ge-panel md-traffic-hud md-traffic-hud-warn-only ${className ?? ''}`}
        role="status"
        aria-label={alertsActive ? '道路管制與即時事件狀態' : '即時車流狀態'}
      >
        {showTrafficWarning && traffic?.warning ? (
          <div className="md-traffic-warning" role="alert">
            <span aria-hidden="true">⚠</span>
            <span>{traffic.warning}</span>
          </div>
        ) : null}
        {alertsWarningText ? (
          <div className="md-traffic-warning" role="alert">
            <span aria-hidden="true">⚠</span>
            <span>{alertsWarningText}</span>
          </div>
        ) : null}
        {alertsActive ? (
          <p className="md-traffic-note">
            僅供參考，出發前以{' '}
            <a href={advisoryUrl} target="_blank" rel="noreferrer noopener" className="md-traffic-ext">
              公路局 168 ↗
            </a>{' '}
            為準
          </p>
        ) : null}
        <p className="md-traffic-attr">{attributionText}</p>
      </aside>
    );
  }

  const titleText =
    hasTrafficData && hasDrawableAlerts
      ? '即時車流・道路管制'
      : hasTrafficData
        ? '即時車流'
        : '道路管制';

  const compactSummary =
    hasTrafficData && hasDrawableAlerts
      ? '依 TDX 路況模擬示意・含道路管制'
      : hasTrafficData
        ? '依 TDX 即時路況模擬示意・灰色無資料'
        : '僅供參考，出發前以公路局 168 為準';

  if (legendButtonOnly && !open) {
    return (
      <aside
        className={`ge-panel md-traffic-hud md-traffic-hud-pill ${className ?? ''}`}
        data-open="false"
        aria-label={hasDrawableAlerts && !hasTrafficData ? '道路管制圖例' : '即時車流與道路管制圖例'}
      >
        <button
          type="button"
          className="md-traffic-pill-btn"
          aria-expanded={false}
          aria-label="展開圖例"
          onClick={() => setOpen(true)}
        >
          <span className="md-traffic-dots" aria-hidden="true">
            {hasTrafficData
              ? TRAFFIC_STATUS_ORDER.map((status) => {
                  const meta = TRAFFIC_STATUS_META[status];
                  return (
                    <span
                      key={status}
                      className={meta.dashed ? 'md-traffic-dot md-traffic-dot-dashed' : 'md-traffic-dot'}
                      style={{ '--tr-color': meta.color } as React.CSSProperties}
                    />
                  );
                })
              : null}
            {hasDrawableAlerts ? (
              <>
                <span className="md-traffic-dot" style={{ '--tr-color': '#ef4444' } as React.CSSProperties} />
                <span className="md-traffic-dot" style={{ '--tr-color': '#f59e0b' } as React.CSSProperties} />
              </>
            ) : null}
          </span>
          <span>圖例</span>
        </button>
      </aside>
    );
  }

  return (
    <aside
      className={`ge-panel md-traffic-hud ${className ?? ''}`}
      data-open={open ? 'true' : 'false'}
      data-compact={compact ? 'true' : undefined}
      aria-label={hasDrawableAlerts && !hasTrafficData ? '道路管制圖例與來源標示' : '即時車流與道路管制圖例'}
    >
      <div className="md-traffic-head">
        <div className="md-traffic-title-group">
          <span className="md-traffic-dots" aria-hidden="true">
            {hasTrafficData
              ? TRAFFIC_STATUS_ORDER.map((status) => {
                  const meta = TRAFFIC_STATUS_META[status];
                  return (
                    <span
                      key={status}
                      className={meta.dashed ? 'md-traffic-dot md-traffic-dot-dashed' : 'md-traffic-dot'}
                      style={{ '--tr-color': meta.color } as React.CSSProperties}
                    />
                  );
                })
              : null}
            {hasDrawableAlerts ? (
              <>
                <span className="md-traffic-dot" style={{ '--tr-color': '#ef4444' } as React.CSSProperties} />
                <span className="md-traffic-dot" style={{ '--tr-color': '#f59e0b' } as React.CSSProperties} />
              </>
            ) : null}
          </span>
          <strong className="md-traffic-title">{titleText}</strong>
          {updatedLabel ? <span className="md-traffic-time">更新 {updatedLabel}</span> : null}
        </div>
        <div className="md-traffic-head-actions">
          {onToggleEnabled && hasTrafficData ? (
            <button
              type="button"
              className="md-traffic-btn"
              aria-pressed={enabled}
              onClick={onToggleEnabled}
            >
              隱藏
            </button>
          ) : null}
          <button
            type="button"
            className="md-traffic-btn"
            aria-expanded={open}
            aria-label={open ? '收合圖例' : '展開圖例'}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? '收合' : '圖例'}
          </button>
        </div>
      </div>

      {!open ? <div className="md-traffic-compact-note">{compactSummary}</div> : null}

      {showTrafficWarning && traffic?.warning ? (
        <div className="md-traffic-warning" role="alert">
          <span aria-hidden="true">⚠</span>
          <span>{traffic.warning}</span>
        </div>
      ) : null}

      {alertsWarningText ? (
        <div className="md-traffic-warning" role="alert">
          <span aria-hidden="true">⚠</span>
          <span>{alertsWarningText}</span>
        </div>
      ) : null}

      {open ? (
        <div className="md-traffic-body">
          {hasTrafficData ? (
            <>
              <ul className="md-traffic-legend" aria-label="路況色階圖例">
                {TRAFFIC_STATUS_ORDER.map((status) => {
                  const meta = TRAFFIC_STATUS_META[status];
                  return (
                    <li key={status} className="md-traffic-legend-item">
                      <span
                        className={meta.dashed ? 'md-traffic-swatch md-traffic-swatch-dashed' : 'md-traffic-swatch'}
                        style={{ '--tr-color': meta.color } as React.CSSProperties}
                        aria-hidden="true"
                      />
                      <span>{meta.label}</span>
                    </li>
                  );
                })}
              </ul>
              <p className="md-traffic-note">依 TDX 即時路況模擬示意（非真實車輛位置）</p>
              <p className="md-traffic-note">灰色路段無資料，不顯示車流</p>
            </>
          ) : null}

          {hasDrawableAlerts ? (
            <div className={hasTrafficData ? 'md-alerts-legend-section' : undefined}>
              <ul className="md-traffic-legend" aria-label="道路管制圖例">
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

          <p className="md-traffic-attr">
            {attributionText}
            {updatedLabel ? `（更新時間 ${updatedLabel}）` : ''}
          </p>
        </div>
      ) : null}
    </aside>
  );
}
