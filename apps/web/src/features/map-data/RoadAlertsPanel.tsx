/**
 * 「路線上的管制與事件」清單元件（路線編輯器、開團頁、活動詳情頁共用）。
 * 依誠實原則呈現：區分固定管制、即時事件與可能相關新聞；TDX 失敗時顯示 liveWarning，不假裝沒有事件；
 * 底部固定顯示政府資料開放授權與 168 路況確認提示。
 */
import { useEffect, useRef, useState } from 'react';
import {
  ROAD_ALERTS_ATTRIBUTION,
  type RoadAlert,
  type RouteRoadAlertsResponse,
} from '@cgel/shared';
import { Button, Spinner } from '../../ui/index.js';
import {
  AI_TOOLTIP,
  BICYCLE_IMPACT_META,
  alertTypeKind,
  alertTypeLabel,
  formatAiDetailText,
  formatAiPrimaryLabel,
  formatAlertRouteKm,
  groupRoadAlerts,
  isEventInAlertSchedule,
  safeOfficialUrls,
  type AlertTypeKind,
} from './roadAlerts.js';
import type { Slot } from './useMapData.js';

const THB_168_URL = ROAD_ALERTS_ATTRIBUTION.advisoryUrl;

export interface RoadAlertsPanelProps {
  slot: Slot<RouteRoadAlertsResponse> & { slow?: boolean };
  /** 活動開始與結束時間（epoch ms）；有傳時比對是否落在管制時段內 */
  eventWindow?: { startsAt: number | null; endsAt: number | null } | null;
  /** 點擊有座標的事件時定位地圖（路線編輯器／戰情情報欄用） */
  onSelectAlert?: (alert: RoadAlert) => void;
  /** compact 模式下收合卡片時通知外層清除地圖高亮 */
  onDeselectAlert?: () => void;
  onReload?: () => void;
  /** 2D 地圖標記開關（路線編輯器用） */
  showOnMap?: boolean;
  onToggleShowOnMap?: () => void;
  compact?: boolean;
  /** 戰情情報欄模式：大字版、每筆可展開完整說明、支援高亮捲動 */
  variant?: 'default' | 'intel';
  /** 隱藏內建標題列（外層 IntelPanelCard 已有標題時使用） */
  hideHeading?: boolean;
  /** 從地圖或列表點選要高亮並捲動定位的管制項目 */
  highlightedAlert?: { id: string; key: number } | null;
}

function isLowRelevanceNews(alert: RoadAlert): boolean {
  return (
    alertTypeKind(alert) === 'news' &&
    alert.aiAssessment?.relevantProb != null &&
    alert.aiAssessment.relevantProb < 0.2
  );
}

function AlertTypeIcon({ kind }: { kind: AlertTypeKind }) {
  const common = {
    width: 15,
    height: 15,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  if (kind === 'fixed') {
    // 固定管制：路障／禁止盾牌圖示
    return (
      <svg {...common}>
        <path d="M12 2 4 5v6c0 5.25 3.4 9.74 8 11 4.6-1.26 8-5.75 8-11V5l-8-3Z" />
        <path d="M9 12h6" />
      </svg>
    );
  }
  if (kind === 'news') {
    // 可能相關新聞：公告／新聞圖示
    return (
      <svg {...common}>
        <path d="M4 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5Z" />
        <path d="M8 9h8M8 13h6" />
      </svg>
    );
  }
  // 即時事件：警示三角
  return (
    <svg {...common}>
      <path d="M12 3 2 20h20L12 3Z" />
      <path d="M12 10v4M12 17h.01" />
    </svg>
  );
}

function AlertDetails({ alert, number, onSelectAlert }: {
  alert: RoadAlert;
  number: number | null;
  onSelectAlert?: (alert: RoadAlert) => void;
}) {
  const urls = safeOfficialUrls(alert);
  const canFocus = onSelectAlert && (alert.routeKm !== null || (alert.lat != null && alert.lng != null));
  const descDiffers = alert.description.trim() !== '' && alert.description.trim() !== alert.title.trim();
  const ai = alert.aiAssessment;
  const aiDetail = ai ? [number && formatAiPrimaryLabel(ai), formatAiDetailText(ai)].filter(Boolean).join(' · ') : null;
  return (
    <>
      {number ? (
        <strong className="md-alert-title">公告 {number}{alert.routeKm !== null ? ` · ${formatAlertRouteKm(alert)}` : ''}</strong>
      ) : null}
      {descDiffers ? <p className="md-alert-desc">{alert.description}</p> : null}

      <dl className="md-alert-meta">
        <div>
          <dt>適用時段</dt>
          <dd>{alert.schedule.summary}</dd>
        </div>
        {alert.bicycleNote ? (
          <div>
            <dt>單車影響</dt>
            <dd>{alert.bicycleNote}</dd>
          </div>
        ) : null}
        {alert.matchNote && alert.kind !== 'fixed' ? (
          <div>
            <dt>比對說明</dt>
            <dd>{alert.matchNote}</dd>
          </div>
        ) : null}
        {alert.kind === 'fixed' && alert.lastVerified ? (
          <div>
            <dt>最後確認</dt>
            <dd>最後確認：{alert.lastVerified}</dd>
          </div>
        ) : null}
        {aiDetail ? (
          <div>
            <dt>AI 參考</dt>
            <dd title={AI_TOOLTIP}>{aiDetail}</dd>
          </div>
        ) : null}
      </dl>

      {canFocus || urls.length > 0 ? (
        <div className="md-alert-actions">
          {canFocus ? (
            <button type="button" className="md-link" onClick={() => onSelectAlert?.(alert)}>
              在地圖標示位置
            </button>
          ) : null}
          {urls.map((url, idx) => (
            <a
              key={url}
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              className="md-alert-ext"
            >
              {urls.length === 1 ? '官方來源 ↗' : `官方來源 ${idx + 1} ↗`}
            </a>
          ))}
        </div>
      ) : null}
    </>
  );
}

function AlertCard({
  alert,
  notices = [alert],
  inEventWindow,
  onSelectAlert,
  compact = false,
  compactExpanded = false,
  onToggleCompact,
  intel = false,
  highlighted = false,
  highlightKey = 0,
}: {
  alert: RoadAlert;
  notices?: RoadAlert[];
  inEventWindow: boolean;
  onSelectAlert?: (alert: RoadAlert) => void;
  compact?: boolean;
  compactExpanded?: boolean;
  onToggleCompact?: (alert: RoadAlert) => void;
  intel?: boolean;
  highlighted?: boolean;
  highlightKey?: number;
}) {
  const typeKind = alertTypeKind(alert);
  const typeLabel = alertTypeLabel(alert);
  const impact = BICYCLE_IMPACT_META[alert.bicycleImpact];
  const canFocus = Boolean(
    onSelectAlert && ((alert.lat != null && alert.lng != null) || (intel && alert.routeKm !== null)),
  );
  const showPossibleTag = alert.matchConfidence === 'possible' && typeKind !== 'news';
  const ai = notices.length === 1 ? alert.aiAssessment : null;
  const aiLabel = ai ? formatAiPrimaryLabel(ai) : null;

  const [intelExpanded, setIntelExpanded] = useState(!intel);
  const cardRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (!highlighted) return;
    setIntelExpanded(true);
    cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [highlighted, highlightKey]);

  const isCompactMode = compact && !intel;
  const expanded = isCompactMode ? compactExpanded : intelExpanded;
  const showDetails = isCompactMode ? compactExpanded : !intel || intelExpanded;
  const isUnpositioned = alert.routeKm === null;
  const kmBadgeText = isCompactMode && isUnpositioned ? '無精確位置' : formatAlertRouteKm(alert, notices);

  const badges = (
    <div className="md-alert-badges">
      <span className="md-alert-type" data-kind={typeKind}>
        <AlertTypeIcon kind={typeKind} />
        <span>{typeLabel}{notices.length > 1 ? ` · ${notices.length} 則` : ''}</span>
      </span>
      {showPossibleTag ? <span className="md-alert-possible">可能相關</span> : null}
      <span className="md-alert-impact" data-tone={impact.tone}>
        {impact.label}
      </span>
      {aiLabel ? (
        <span
          className="md-alert-km md-alert-ai"
          title={AI_TOOLTIP}
          style={{
            borderColor: 'color-mix(in srgb, var(--accent) 40%, var(--border))',
            background: 'color-mix(in srgb, var(--accent) 8%, var(--surface))',
            color: 'var(--c-accent-text)',
            fontWeight: 600,
            cursor: 'help',
          }}
        >
          {aiLabel}
        </span>
      ) : null}
      {isCompactMode && inEventWindow ? <span className="md-alert-conflict-pill">⚠ 時段衝突</span> : null}
      <span className={`md-alert-km${isCompactMode && isUnpositioned ? ' is-unpositioned' : ''}`}>{kmBadgeText}</span>
    </div>
  );

  const detailsBody = notices.map((notice, index) => (
    <AlertDetails
      key={notice.id}
      alert={notice}
      number={notices.length > 1 ? index + 1 : null}
      onSelectAlert={notices.length > 1 || (!intel && !isCompactMode) ? onSelectAlert : undefined}
    />
  ));

  if (isCompactMode) {
    return (
      <li
        ref={cardRef}
        className="md-alert-card"
        data-kind={typeKind}
        data-impact={alert.bicycleImpact}
        data-alert-id={alert.id}
        data-expanded={expanded ? 'true' : 'false'}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        <button
          type="button"
          className="md-alert-compact-toggle"
          aria-expanded={expanded}
          onClick={() => onToggleCompact?.(alert)}
        >
          {badges}
          <div className="md-alert-road-row">
            <strong>{alert.road}</strong>
            {alert.mileageRange ? <span className="md-alert-mileage">{alert.mileageRange}</span> : null}
            <span className="md-alert-chevron" aria-hidden="true">
              {expanded ? '▴' : '▾'}
            </span>
          </div>
        </button>

        {showDetails ? (
          <div className="md-alert-compact-body">
            {inEventWindow ? (
              <div className="md-alert-conflict" role="alert">
                ⚠ 你的活動時間在管制時段內
              </div>
            ) : null}
            <p className="md-alert-title">{alert.title}</p>
            {detailsBody}
          </div>
        ) : null}
      </li>
    );
  }

  return (
    <li
      ref={cardRef}
      className="md-alert-card"
      data-kind={typeKind}
      data-impact={alert.bicycleImpact}
      data-alert-id={alert.id}
      data-highlighted={highlighted ? 'true' : undefined}
    >
      {badges}

      {inEventWindow ? (
        <div className="md-alert-conflict" role="alert">
          ⚠ 你的活動時間在管制時段內
        </div>
      ) : null}

      <div className="md-alert-road-row">
        <strong>{alert.road}</strong>
        {alert.mileageRange ? <span className="md-alert-mileage">{alert.mileageRange}</span> : null}
      </div>

      {intel && canFocus ? (
        <button
          type="button"
          className="md-alert-title-btn"
          onClick={() => onSelectAlert?.(alert)}
          title="飛往地圖檢視位置並高亮"
        >
          {alert.title}
        </button>
      ) : (
        <p className="md-alert-title">{alert.title}</p>
      )}

      {intel ? (
        <div className="md-alert-intel-bar">
          <button
            type="button"
            className="md-alert-expand-btn"
            aria-expanded={expanded}
            onClick={() => setIntelExpanded((prev) => !prev)}
          >
            {expanded ? '收合說明 ▴' : '展開完整說明 ▾'}
          </button>
          {canFocus ? (
            <button type="button" className="md-link" onClick={() => onSelectAlert?.(alert)}>
              在地圖標示位置
            </button>
          ) : null}
        </div>
      ) : null}

      {showDetails ? detailsBody : null}
    </li>
  );
}

export function RoadAlertsPanel({
  slot,
  eventWindow = null,
  onSelectAlert,
  onDeselectAlert,
  onReload,
  showOnMap,
  onToggleShowOnMap,
  compact = false,
  variant = 'default',
  hideHeading = false,
  highlightedAlert = null,
}: RoadAlertsPanelProps) {
  const { data, loading, error } = slot;
  const attribution = data?.attribution ?? ROAD_ALERTS_ATTRIBUTION;
  const mainGroups = groupRoadAlerts(data?.alerts.filter((a) => !isLowRelevanceNews(a)) ?? []);
  const lowRelevanceNews = data ? data.alerts.filter(isLowRelevanceNews) : [];
  const isIntel = variant === 'intel';
  const [compactExpandedId, setCompactExpandedId] = useState<string | null>(() =>
    compact && !isIntel && highlightedAlert ? highlightedAlert.id : null,
  );

  useEffect(() => {
    if (compact && !isIntel && highlightedAlert) {
      setCompactExpandedId(highlightedAlert.id);
    }
  }, [compact, isIntel, highlightedAlert]);

  const expandedGroup = mainGroups.find((group) => group.some((a) => a.id === compactExpandedId));
  const handleToggleCompact = (alert: RoadAlert) => {
    const opening = (expandedGroup?.[0]?.id ?? compactExpandedId) !== alert.id;
    setCompactExpandedId(opening ? alert.id : null);
    if (opening) {
      const hasRouteLocation = alert.routeKm !== null || (alert.lat != null && alert.lng != null);
      if (hasRouteLocation) {
        onSelectAlert?.(alert);
      } else {
        onDeselectAlert?.();
      }
    } else {
      onDeselectAlert?.();
    }
  };

  return (
    <section
      className={`md-alerts${compact ? ' is-compact' : ''}${isIntel ? ' is-intel' : ''}`}
      aria-label="路線上的管制與事件"
    >
      {!hideHeading ? (
        <header className="md-alerts-head">
          <div className="md-alerts-title-wrap">
            <h3 className="md-alerts-heading">路線上的管制與事件</h3>
            {data ? (
              <span className="md-alerts-count">
                {mainGroups.length + lowRelevanceNews.length} 筆
              </span>
            ) : null}
          </div>
          <div className="md-alerts-tools">
            {onToggleShowOnMap ? (
              <button
                type="button"
                className="md-layer-btn"
                aria-pressed={showOnMap}
                onClick={onToggleShowOnMap}
              >
                地圖標記
              </button>
            ) : null}
            {onReload ? (
              <Button size="sm" variant="ghost" disabled={loading} onClick={onReload}>
                {loading ? '檢查中…' : '重新檢查'}
              </Button>
            ) : null}
          </div>
        </header>
      ) : null}

      {loading && !data ? (
        <div className="md-alerts-loading">
          <Spinner label="查詢道路管制中" />
          <span role="status">{slot.slow ? '仍在查詢…' : '查詢路線管制與即時事件中…'}</span>
          {slot.slow && onReload && <Button size="sm" onClick={onReload}>重試</Button>}
        </div>
      ) : null}

      {error && !data ? (
        <div className="md-alerts-warn" role="alert">
          <p>暫時無法取得路線管制資訊：{error}</p>
          {hideHeading && onReload && <Button size="sm" onClick={onReload}>重試</Button>}
          <p>
            出發前請到{' '}
            <a href={THB_168_URL} target="_blank" rel="noreferrer noopener">
              公路局 168 即時路況 ↗
            </a>{' '}
            確認。
          </p>
        </div>
      ) : null}

      {data ? (
        <>
          {!data.liveAvailable && data.liveWarning ? (
            <div className="md-alerts-warn" role="status">
              <p>{data.liveWarning}</p>
            </div>
          ) : null}

          {data.coverageNotices.length > 0 ? (
            <ul className="md-alerts-notices">
              {data.coverageNotices.map((notice, i) => (
                <li key={i}>{notice}</li>
              ))}
            </ul>
          ) : null}

          {data.alerts.length === 0 ? (
            <div className="md-alerts-empty">
              {data.liveAvailable ? (
                <p>
                  目前查不到路線上的管制。出發前請到{' '}
                  <a href={THB_168_URL} target="_blank" rel="noreferrer noopener">
                    公路局 168 路況 ↗
                  </a>{' '}
                  確認。
                </p>
              ) : (
                <p>
                  固定管制表未命中此路線；因即時事件目前無法取得，請務必於出發前到{' '}
                  <a href={THB_168_URL} target="_blank" rel="noreferrer noopener">
                    公路局 168 路況 ↗
                  </a>{' '}
                  確認最新路況。
                </p>
              )}
            </div>
          ) : (
            <>
              {mainGroups.length > 0 ? (
                <ul className="md-alerts-list">
                  {mainGroups.map((group) => (
                    <AlertCard
                      key={group[0]!.id}
                      alert={group[0]!}
                      notices={group}
                      inEventWindow={group.some((a) => eventWindow &&
                        isEventInAlertSchedule(a.schedule, eventWindow.startsAt, eventWindow.endsAt),
                      )}
                      onSelectAlert={onSelectAlert}
                      compact={compact}
                      compactExpanded={expandedGroup === group}
                      onToggleCompact={handleToggleCompact}
                      intel={isIntel}
                      highlighted={group.some((a) => a.id === highlightedAlert?.id)}
                      highlightKey={highlightedAlert?.key ?? 0}
                    />
                  ))}
                </ul>
              ) : null}

              {lowRelevanceNews.length > 0 ? (
                <details
                  className="md-alerts-collapsed"
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                    background: 'var(--c-sunken)',
                    padding: '8px 12px',
                  }}
                >
                  <summary
                    style={{
                      cursor: 'pointer',
                      fontSize: '13px',
                      fontWeight: 600,
                      color: 'var(--muted)',
                      userSelect: 'none',
                    }}
                  >
                    可能無關（AI 判讀）（{lowRelevanceNews.length} 筆）
                  </summary>
                  <ul className="md-alerts-list" style={{ marginTop: '10px' }}>
                    {lowRelevanceNews.map((alert) => (
                      <AlertCard
                        key={alert.id}
                        alert={alert}
                        inEventWindow={Boolean(
                          eventWindow &&
                            isEventInAlertSchedule(alert.schedule, eventWindow.startsAt, eventWindow.endsAt),
                        )}
                        onSelectAlert={onSelectAlert}
                        compact={compact}
                        compactExpanded={compactExpandedId === alert.id}
                        onToggleCompact={handleToggleCompact}
                        intel={isIntel}
                        highlighted={highlightedAlert?.id === alert.id}
                        highlightKey={highlightedAlert?.key ?? 0}
                      />
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}

          <footer className="md-alerts-attribution">
            <p>{attribution.text}</p>
            <p>
              {attribution.advisory}{' '}
              <a href={attribution.advisoryUrl} target="_blank" rel="noreferrer noopener">
                前往 168 即時路況 ↗
              </a>
              {' · '}
              <a href={attribution.licenseUrl} target="_blank" rel="noreferrer noopener">
                {attribution.licenseName} ↗
              </a>
              {' · '}
              <a href={attribution.tdxTermsUrl} target="_blank" rel="noreferrer noopener">
                TDX 授權條款 ↗
              </a>
            </p>
          </footer>
        </>
      ) : null}
    </section>
  );
}
