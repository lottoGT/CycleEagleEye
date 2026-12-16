import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { positionAtDistance, REGION_BOUNDS, smoothedHeadingAt, type RoadAlert, type Route } from '@cgel/shared';
import { Link, useParams } from '../../router.js';
import { ElevationProfile } from './ElevationProfile.js';
import { Button } from '../../ui/index.js';
import { roadAlertsScopeFromMapScope, type MapDataScope } from '../map-data/api.js';
import {
  INTEL_CCTV_TWO_COL_MIN_PX,
  INTEL_MOBILE_TAB_ORDER,
  INTEL_PANEL_LABELS,
  INTEL_PANEL_ORDER,
  defaultSidebarWidth,
  loadCollapsedPanels,
  loadSidebarCollapsed,
  loadSidebarWidth,
  resolveMobileActiveTab,
  resolveRoadAlertFocusPoint,
  saveCollapsedPanels,
  saveSidebarCollapsed,
  saveSidebarWidth,
  togglePanelCollapsed,
  type IntelPanelId,
  type IntelPanelTone,
} from '../map-data/intelDashboard.js';
import { IntelCctvPanel } from '../map-data/IntelCctvPanel.js';
import { IntelDashboardShell, IntelLayerPopover, IntelPanelCard, useIntelViewport, type IntelTabItem } from '../map-data/IntelLayout.js';
import { IntelTrafficPanel } from '../map-data/IntelTrafficPanel.js';
import { useLayerCounts } from '../map-data/MapDataDock.js';
import { loadLayers, saveLayers, type LayerKey, type Layers } from '../map-data/present.js';
import { buildRoadAlerts3dPlan, type RoadAlertEventWindow } from '../map-data/roadAlerts3d.js';
import { RoadAlertsPanel } from '../map-data/RoadAlertsPanel.js';
import { TrafficOverlay } from '../map-data/TrafficOverlay.js';
import { useEventTraffic } from '../map-data/useEventTraffic.js';
import { useMapData } from '../map-data/useMapData.js';
import { useRoadAlerts } from '../map-data/useRoadAlerts.js';
import { WeatherPanel } from '../map-data/WeatherPanel.js';
import { WeatherStrip } from '../map-data/WeatherStrip.js';
import { loadPortraitSplitState, savePortraitSplitState, type PortraitSplitState } from '../spectator/layout.js';
import '../map-data/mapData.css';
import type { GeoBounds } from './bounds.js';
import type { GodEyeViewerHandle } from './GodEyeViewer.js';
import { fetchRoute, isDevFixture, loadDevFixture, RouteLoadError } from './loadRoute.js';
import { useMapConfig, type Loadable, type MapConfig } from './mapConfig.js';
import type { ViewerRider } from './riderMotion.js';
import { hasActiveTrafficData } from './trafficSim.js';
import { PLAYBACK_RATES, usePlayback } from './usePlayback.js';
import './godEye.css';

// Cesium 很大：檢視器獨立成一個 chunk
const GodEyeViewer = lazy(() => import('./GodEyeViewer.js').then((m) => ({ default: m.GodEyeViewer })));

const PREVIEW_ID = 'preview';
const PREVIEW_COLOR = '#38bdf8';
const LAYERS_KEY = 'cgel.mapData.layers.3d';

type RouteState = Loadable<Route> & { loginRequired?: boolean };

function useRoute(routeId: string): RouteState {
  const [state, setState] = useState<RouteState>({ state: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    setState({ state: 'loading' });
    (isDevFixture(routeId) ? loadDevFixture() : fetchRoute(routeId, ctrl.signal))
      .then((value) => !ctrl.signal.aborted && setState({ state: 'ready', value }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const loginRequired = err instanceof RouteLoadError && (err.status === 401 || err.status === 403);
        setState({ state: 'error', message: err instanceof Error ? err.message : String(err), loginRequired });
      });
    return () => ctrl.abort();
  }, [routeId]);
  return state;
}

function formatDuration(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} 小時 ${m} 分` : `${m} 分`;
}

export default function RoutePreviewPage() {
  const { routeId = '' } = useParams<{ routeId: string }>();
  const route = useRoute(routeId);
  const config = useMapConfig();
  const readyRouteId = route.state === 'ready' ? route.value.id : null;
  const mapScope = useMemo<MapDataScope | null>(
    () => (isDevFixture(routeId) || !readyRouteId ? null : { kind: 'route', routeId: readyRouteId }),
    [routeId, readyRouteId],
  );

  if (route.state === 'error' || config.state === 'error') {
    return (
      <div className="ge-root ge-center">
        <div className="ge-panel ge-error" role="alert">
          <h2>無法顯示路線預覽</h2>
          <p>{route.state === 'error' ? route.message : `無法取得地圖設定：${config.state === 'error' ? config.message : ''}`}</p>
          {route.loginRequired ? (
            <Link href="/host" className="ui-btn ui-btn-primary">
              前往主辦人後台
            </Link>
          ) : (
            <Link href="/routes" className="ui-btn">
              回路線列表
            </Link>
          )}
        </div>
      </div>
    );
  }
  if (route.state === 'loading' || config.state === 'loading') {
    return <div className="ge-root ge-center ge-muted">載入路線中…</div>;
  }
  if (route.value.points.length < 2) {
    return (
      <div className="ge-root ge-center">
        <div className="ge-panel ge-error" role="alert">這條路線沒有足夠的點可以預覽</div>
      </div>
    );
  }
  return <RoutePreview route={route.value} config={config.value} mapScope={mapScope} />;
}

export interface PreviewBack {
  href: string;
  label: string;
}

const ROUTES_BACK: PreviewBack = { href: '/routes', label: '回路線列表' };

/** 預覽畫面本體。觀戰室與車手頁用活動憑證取得路線後也用這個（back 指回各自的頁面） */
export function RoutePreview({
  route,
  config,
  back = ROUTES_BACK,
  mapScope = null,
  bounds = REGION_BOUNDS.TW,
  eventWindow = null,
}: {
  route: Route;
  config: MapConfig;
  back?: PreviewBack;
  mapScope?: MapDataScope | null;
  bounds?: GeoBounds | null;
  eventWindow?: RoadAlertEventWindow | null;
}) {
  const pb = usePlayback(route.points);
  const { viewportWidth, mode: layoutMode } = useIntelViewport();
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    typeof window === 'undefined' ? defaultSidebarWidth(1440) : loadSidebarWidth(window.innerWidth),
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => loadSidebarCollapsed());
  const [collapsedPanels, setCollapsedPanels] = useState<ReadonlySet<IntelPanelId>>(() =>
    loadCollapsedPanels('preview'),
  );
  const [stackedSplit, setStackedSplit] = useState<PortraitSplitState>(() => loadPortraitSplitState());
  const [activeMobileTab, setActiveMobileTab] = useState<IntelPanelId>(() =>
    resolveMobileActiveTab('preview', 'roadAlerts'),
  );

  const [layers, setLayers] = useState<Layers>(() => loadLayers(LAYERS_KEY));
  const [highlightedAlert, setHighlightedAlert] = useState<{ id: string; key: number } | null>(null);
  const [highlightedCamera, setHighlightedCamera] = useState<{ id: string; key: number } | null>(null);
  const viewerCtlRef = useRef<GodEyeViewerHandle | null>(null);

  const mapData = useMapData(mapScope);
  const roadAlertsScope = useMemo(() => roadAlertsScopeFromMapScope(mapScope), [mapScope]);
  const roadAlerts = useRoadAlerts(roadAlertsScope);
  const eventTraffic = useEventTraffic({
    eventId: mapScope?.kind === 'event' ? mapScope.eventId : '',
    enabled: mapScope?.kind === 'event',
    cred: mapScope?.kind === 'event' ? mapScope.cred : { kind: 'host' },
  });
  const trafficSlot = mapScope?.kind === 'event' ? eventTraffic : null;
  const traffic = trafficSlot?.data ?? null;
  const hasTraffic = useMemo(() => Boolean(traffic && hasActiveTrafficData(traffic.segments)), [traffic]);

  const drawableAlertCount = useMemo(
    () =>
      roadAlerts.data
        ? buildRoadAlerts3dPlan(roadAlerts.data.alerts, route.points, eventWindow).drawableCount
        : 0,
    [roadAlerts.data, route.points, eventWindow?.startsAt, eventWindow?.endsAt],
  );
  const layerCounts = useLayerCounts(mapData, drawableAlertCount);

  const toggleLayer = useCallback((key: LayerKey) => {
    setLayers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveLayers(LAYERS_KEY, next);
      return next;
    });
  }, []);

  const ensureLayerOn = useCallback((key: LayerKey) => {
    setLayers((prev) => {
      if (prev[key]) return prev;
      const next = { ...prev, [key]: true };
      saveLayers(LAYERS_KEY, next);
      return next;
    });
  }, []);

  const handleTogglePanel = useCallback((panelId: IntelPanelId) => {
    setCollapsedPanels((prev) => {
      const next = togglePanelCollapsed(prev, panelId);
      saveCollapsedPanels('preview', next);
      return next;
    });
  }, []);

  const expandPanel = useCallback((panelId: IntelPanelId) => {
    setCollapsedPanels((prev) => {
      if (!prev.has(panelId)) return prev;
      const next = new Set(prev);
      next.delete(panelId);
      saveCollapsedPanels('preview', next);
      return next;
    });
  }, []);

  const handleSelectAlertFromSidebar = useCallback(
    (alert: RoadAlert) => {
      ensureLayerOn('roadAlerts');
      setHighlightedCamera(null);
      setHighlightedAlert({ id: alert.id, key: Date.now() });
      const target = resolveRoadAlertFocusPoint(alert, route.points);
      if (target) {
        viewerCtlRef.current?.flyToTarget(target);
      }
    },
    [ensureLayerOn, route.points],
  );

  const handleSelectCameraFromSidebar = useCallback(
    (cam: { id: string; lat: number; lng: number }) => {
      ensureLayerOn('cctv');
      setHighlightedAlert(null);
      setHighlightedCamera({ id: cam.id, key: Date.now() });
      viewerCtlRef.current?.flyToTarget({ lat: cam.lat, lng: cam.lng, rangeM: 900 });
    },
    [ensureLayerOn],
  );

  const handleSelectAlertFromMap = useCallback(
    (alert: RoadAlert) => {
      setHighlightedCamera(null);
      setHighlightedAlert({ id: alert.id, key: Date.now() });
      if (layoutMode === 'desktop') {
        if (sidebarCollapsed) {
          setSidebarCollapsed(false);
          saveSidebarCollapsed(false);
        }
        expandPanel('roadAlerts');
      } else {
        if (stackedSplit === 'map-full') {
          setStackedSplit('half');
          savePortraitSplitState('half');
        }
        setActiveMobileTab('roadAlerts');
      }
    },
    [layoutMode, sidebarCollapsed, stackedSplit, expandPanel],
  );

  const handleSelectCameraFromMap = useCallback(
    (cam: { id: string }) => {
      setHighlightedAlert(null);
      setHighlightedCamera({ id: cam.id, key: Date.now() });
      if (layoutMode === 'desktop') {
        if (sidebarCollapsed) {
          setSidebarCollapsed(false);
          saveSidebarCollapsed(false);
        }
        expandPanel('cctv');
      } else {
        if (stackedSplit === 'map-full') {
          setStackedSplit('half');
          savePortraitSplitState('half');
        }
        setActiveMobileTab('cctv');
      }
    },
    [layoutMode, sidebarCollapsed, stackedSplit, expandPanel],
  );

  const pos = useMemo(() => positionAtDistance(route.points, pb.distM), [route.points, pb.distM]);
  const riders = useMemo<ViewerRider[]>(
    () => [
      {
        id: PREVIEW_ID,
        color: PREVIEW_COLOR,
        lat: pos.lat,
        lng: pos.lng,
        eleM: pos.eleM,
        headingDeg: smoothedHeadingAt(route.points, pos.distM),
      },
    ],
    [pos, route.points],
  );
  const followIds = useMemo(() => [PREVIEW_ID], []);
  const totalM = route.points.at(-1)!.distM;

  const isDesktop = layoutMode === 'desktop';
  const isMobilePhone = viewportWidth < 768;

  const viewerMapData = useMemo(
    () =>
      mapScope
        ? {
            pois: mapData.pois.data?.pois ?? [],
            cameras: mapData.cctv.data?.cameras ?? [],
            weather: mapData.weather.data?.samples ?? [],
            roadLabels: mapData.roadLabels.data,
            roadAlerts: roadAlerts.data?.alerts ?? [],
            eventWindow,
            routePoints: route.points,
            layers,
            suppressAlertCard: !isMobilePhone,
            highlightedAlertId: highlightedAlert?.id ?? null,
            highlightedCameraId: highlightedCamera?.id ?? null,
            onSelectRoadAlert: handleSelectAlertFromMap,
            onPinCamera: handleSelectCameraFromMap,
          }
        : undefined,
    [
      mapScope,
      mapData.pois.data,
      mapData.cctv.data,
      mapData.weather.data,
      mapData.roadLabels.data,
      roadAlerts.data,
      eventWindow?.startsAt,
      eventWindow?.endsAt,
      route.points,
      layers,
      isMobilePhone,
      highlightedAlert?.id,
      highlightedCamera?.id,
      handleSelectAlertFromMap,
      handleSelectCameraFromMap,
    ],
  );

  // 計算各面板狀態小圓點與摘要
  const alertCount = roadAlerts.data?.alerts.length ?? 0;
  const alertsTone: IntelPanelTone = !mapScope
    ? 'none'
    : roadAlerts.error || (roadAlerts.data && !roadAlerts.data.liveAvailable)
      ? 'warn'
      : roadAlerts.data
        ? 'ok'
        : 'none';

  const cctvCount = mapData.cctv.data?.cameras.length ?? 0;
  const cctvTone: IntelPanelTone = !mapScope
    ? 'none'
    : mapData.cctv.error || mapData.cctv.data?.sources.some((s) => s.state === 'error' || s.state === 'partial')
      ? 'warn'
      : cctvCount > 0
        ? 'ok'
        : 'none';

  const trafficTone: IntelPanelTone = !trafficSlot
    ? 'none'
    : trafficSlot.error || (traffic && !traffic.liveAvailable)
      ? 'warn'
      : hasTraffic
        ? 'ok'
        : 'none';

  const wxCount = mapData.weather.data?.samples.length ?? 0;
  const weatherTone: IntelPanelTone = !mapScope
    ? 'none'
    : mapData.weather.error || mapData.weather.data?.sources.some((s) => s.state === 'error' || s.state === 'partial')
      ? 'warn'
      : wxCount > 0
        ? 'ok'
        : 'none';

  const twoColCctv = isDesktop ? sidebarWidth >= INTEL_CCTV_TWO_COL_MIN_PX : viewportWidth >= INTEL_CCTV_TWO_COL_MIN_PX;

  const renderPanelBody = (panelId: IntelPanelId) => {
    if (!mapScope) {
      return <p className="md-muted">開發用範例路線不查詢外部沿線資料</p>;
    }
    if (panelId === 'roadAlerts') {
      return (
        <RoadAlertsPanel
          slot={roadAlerts}
          eventWindow={eventWindow}
          onSelectAlert={handleSelectAlertFromSidebar}
          onReload={roadAlerts.reload}
          variant="intel"
          hideHeading
          highlightedAlert={highlightedAlert}
        />
      );
    }
    if (panelId === 'cctv') {
      return (
        <IntelCctvPanel
          slot={mapData.cctv}
          currentDistM={pb.distM}
          twoColumns={twoColCctv}
          highlightedCamera={highlightedCamera}
          onSelectCamera={handleSelectCameraFromSidebar}
        />
      );
    }
    if (panelId === 'traffic') {
      return (
        <IntelTrafficPanel
          points={route.points}
          trafficSlot={trafficSlot}
          roadAlerts={roadAlerts.data}
          drawableAlertCount={drawableAlertCount}
          trafficLayerEnabled={layers.traffic}
          onToggleTrafficLayer={trafficSlot ? () => toggleLayer('traffic') : undefined}
          isStandalonePreview={mapScope.kind === 'route'}
        />
      );
    }
    if (panelId === 'weather') {
      return <WeatherPanel slot={mapData.weather} points={route.points} currentDistM={pb.distM} />;
    }
    return null;
  };

  const panelMeta: Record<
    Extract<IntelPanelId, 'roadAlerts' | 'cctv' | 'traffic' | 'weather'>,
    { tone: IntelPanelTone; badge: string | null }
  > = {
    roadAlerts: { tone: alertsTone, badge: roadAlerts.data ? `${alertCount} 筆` : null },
    cctv: { tone: cctvTone, badge: mapData.cctv.data ? `${cctvCount} 支` : null },
    traffic: { tone: trafficTone, badge: hasTraffic ? '即時' : null },
    weather: { tone: weatherTone, badge: mapData.weather.data ? `${wxCount} 點` : null },
  };

  const tabs: IntelTabItem[] = INTEL_MOBILE_TAB_ORDER.preview.map((id) => ({
    id,
    label: INTEL_PANEL_LABELS[id].shortTab,
    badge: panelMeta[id as keyof typeof panelMeta]?.badge ?? null,
    tone: panelMeta[id as keyof typeof panelMeta]?.tone ?? 'none',
  }));

  return (
    <IntelDashboardShell
      rootClassName="ge-dashboard-root"
      layoutMode={layoutMode}
      sidebarTitle="路線情報欄"
      sidebarWidth={sidebarWidth}
      onChangeSidebarWidth={setSidebarWidth}
      onCommitSidebarWidth={(w) => saveSidebarWidth(w)}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebarCollapsed={() => {
        setSidebarCollapsed((prev) => {
          const next = !prev;
          saveSidebarCollapsed(next);
          return next;
        });
      }}
      stackedSplit={stackedSplit}
      onChangeStackedSplit={(next) => {
        setStackedSplit(next);
        savePortraitSplitState(next);
      }}
      activeMobileTab={activeMobileTab}
      onChangeMobileTab={setActiveMobileTab}
      tabs={tabs}
      mapStage={
        <>
          <Suspense fallback={<div className="ge-center ge-muted">載入 3D 檢視器…</div>}>
            <GodEyeViewer
              config={config}
              route={route}
              riders={riders}
              followIds={followIds}
              jumpKey={pb.jumpKey}
              bounds={bounds}
              mapData={viewerMapData}
              traffic={traffic}
              showTraffic={layers.traffic}
              controlRef={viewerCtlRef}
            />
          </Suspense>

          <div className="ge-top-bar">
            <header className="ge-panel ge-top">
              <Link href={back.href} className="ge-back" aria-label={back.label}>
                ‹
              </Link>
              <div>
                <h1>{route.name}</h1>
                <p className="ge-muted">
                  {(route.distanceM / 1000).toFixed(1)} km · 爬升 {Math.round(route.ascentM)} m · 模擬約 {formatDuration(pb.totalS)}
                </p>
              </div>
            </header>
            {mapScope ? (
              <IntelLayerPopover
                layers={layers}
                onToggleLayer={toggleLayer}
                counts={layerCounts}
                trafficAvailable={hasTraffic}
                roadAlertsCount={drawableAlertCount}
                mapData={mapData}
              />
            ) : null}
          </div>

          <TrafficOverlay
            traffic={traffic}
            enabled={layers.traffic}
            roadAlerts={roadAlerts.data}
            roadAlertsEnabled={layers.roadAlerts}
            drawableAlertCount={drawableAlertCount}
            legendButtonOnly
            className="ge-alerts-hud"
          />
        </>
      }
      sidebarContent={INTEL_PANEL_ORDER.preview.map((panelId) => {
        const meta = panelMeta[panelId as keyof typeof panelMeta];
        return (
          <IntelPanelCard
            key={panelId}
            panelId={panelId}
            title={INTEL_PANEL_LABELS[panelId].title}
            tone={meta?.tone ?? 'none'}
            badge={meta?.badge ?? null}
            collapsed={collapsedPanels.has(panelId)}
            onToggleCollapsed={() => handleTogglePanel(panelId)}
          >
            {renderPanelBody(panelId)}
          </IntelPanelCard>
        );
      })}
      mobileTabContent={renderPanelBody(activeMobileTab)}
      footerBar={
        <section className="ge-bottom" aria-label="播放控制與高度剖面">
          <div className="ge-controls">
            <Button variant="primary" icon className="ge-play" onClick={pb.toggle} aria-label={pb.playing ? '暫停' : '播放'}>
              {pb.playing ? (
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
                  <rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
                </svg>
              )}
            </Button>
            <div className="ge-rates" role="group" aria-label="播放倍速">
              {PLAYBACK_RATES.map((r) => (
                <Button
                  key={r}
                  size="sm"
                  variant={pb.rate === r ? 'primary' : 'default'}
                  className="ge-rate"
                  aria-pressed={pb.rate === r}
                  onClick={() => pb.setRate(r)}
                >
                  {r}×
                </Button>
              ))}
            </div>
            <dl className="ge-stats">
              <div>
                <dt>里程</dt>
                <dd>
                  {(pb.distM / 1000).toFixed(1)}
                  <small> / {(totalM / 1000).toFixed(1)} km</small>
                </dd>
              </div>
              <div>
                <dt>海拔</dt>
                <dd>{pos.eleM === null ? '—' : `${Math.round(pos.eleM)} m`}</dd>
              </div>
              <div>
                <dt>坡度</dt>
                <dd>{pos.gradePct.toFixed(1)}%</dd>
              </div>
            </dl>
          </div>
          <input
            className="ge-range"
            type="range"
            min={0}
            max={totalM}
            step={10}
            value={pb.distM}
            aria-label="進度"
            onChange={(e) => pb.seek(Number(e.currentTarget.value))}
          />
          <ElevationProfile points={route.points} currentDistM={pb.distM} onSeek={pb.seek} />
          {layers.weather && mapData.weather.data ? (
            <WeatherStrip points={route.points} samples={mapData.weather.data.samples} currentDistM={pb.distM} />
          ) : null}
        </section>
      }
    />
  );
}
