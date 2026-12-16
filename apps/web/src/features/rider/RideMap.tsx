/**
 * 騎乘頁的地圖（2D Leaflet ↔ 3D GodEyeViewer 原地切換）：
 * - 在同一個 .rd-map 區塊內切換 2D 底圖與 3D 模式，不導頁、不重建外層 RideSession，定位與上傳不中斷。
 * - 2D 與 3D 共用跟隨目標狀態：預設跟隨自己，點車友名字跟隨該車友，按「回到我」回到自己。
 * - 3D 具「＋」「－」縮放按鈕（縮放不解除跟隨），拖動、看全部或改跟車友時才出現「回到我」。
 * - 全螢幕支援再按一次按鈕、Esc 鍵或手機／瀏覽器返回鍵退出。
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { REGION_BOUNDS, type EventRegion, type RoomSnapshot, type Route, type RouteRoadAlertsResponse, type RouteTrafficResponse, type TelemetryReport } from '@cgel/shared';
import { Spinner, toast } from '../../ui/index.js';
import { BASEMAP_DEFS, type BasemapId } from '../basemaps.js';
import { DEFAULT_FOLLOW, type FollowOptions } from '../god-eye/cameraPose.js';
import type { GodEyeViewerHandle } from '../god-eye/GodEyeViewer.js';
import '../god-eye/godEye.css';
import { hasSupportPosition, supportCarImage, type SupportMarker } from '../god-eye/supportVehicle.js';
import { useMapConfig } from '../god-eye/mapConfig.js';
import { entersThreeD, POWER_TIP_3D, POWER_TIP_3D_MS, type MapLayerChoice } from '../god-eye/mapLayer.js';
import {
  TrafficSimulator,
  buildTrafficRouteRuns,
  hasActiveTrafficData,
  locateTrafficVehicle,
} from '../god-eye/trafficSim.js';
import { loadLayers, saveLayers, type Layers } from '../map-data/present.js';
import { buildRoadAlerts3dPlan, type RoadAlertEventWindow } from '../map-data/roadAlerts3d.js';
import { TrafficOverlay } from '../map-data/TrafficOverlay.js';
import { trailVisualStyle, type ViewerRiderTrail } from '../god-eye/riderTrailStyle.js';
import { useRiderTrails } from '../spectator/riderTrails.js';
import { MapControls } from '../spectator/MapControls.js';
import {
  EMPTY_MAP_CONFIG,
  RIDER_DEFAULT_MAP_LAYER,
  RIDER_INITIAL_SELF_ZOOM,
  loadRiderMapLayer,
  markerRows,
  peerTrailSnapshot,
  resolveRider3DFollow,
  resolveRiderMapLayer,
  saveRiderMapLayer,
  toRiderViewerRiders,
  type RiderFollowTarget,
} from './riderMapLayer.js';
import type { RiderRow } from './view.js';
import { mapPalette } from '../../mapPalette.js';

const GodEyeViewer = lazy(() => import('../god-eye/GodEyeViewer.js').then((m) => ({ default: m.GodEyeViewer })));

const TAIWAN_CENTER: L.LatLngTuple = [23.75, 120.95];
const FULLSCREEN_HISTORY_KEY = 'riderMapFullscreen';
const RIDER_LAYERS_KEY = 'cgel.mapData.layers.rider';
const RIDER_GROUP_ORDER = ['2d', '3d'] as const;
const NARROW_FOLLOW: FollowOptions = { rangeM: 650, pitchDeg: -30 };

let cachedLeafletCarSprite: HTMLCanvasElement | null = null;
function leafletCarSprite(): HTMLCanvasElement {
  if (cachedLeafletCarSprite) return cachedLeafletCarSprite;
  const w = 16;
  const h = 24;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f1f5f9';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(2, 1.5, w - 4, h - 3, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(3.5, 5.5, w - 7, 5.5);
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(3, h - 4, 3, 2);
  ctx.fillRect(w - 6, h - 4, 3, 2);
  cachedLeafletCarSprite = c;
  return c;
}

function createTileLayer(id: BasemapId): L.TileLayer {
  const def = BASEMAP_DEFS[id];
  const opts: L.TileLayerOptions = { maxZoom: def.maxZoom, attribution: def.attributionHtml };
  if (def.subdomains) opts.subdomains = def.subdomains.join('');
  return L.tileLayer(def.url, opts);
}

function dotStyle(color: string, online: boolean, self: boolean): L.CircleMarkerOptions {
  return {
    radius: self ? 9 : 7,
    color: self ? mapPalette().selfRing : mapPalette().markerRing,
    weight: self ? 3 : 2,
    fillColor: color,
    fillOpacity: online ? 1 : 0.35,
    opacity: online ? 1 : 0.5,
  };
}

function isFullscreenHistoryState(state: unknown): boolean {
  return Boolean(state && typeof state === 'object' && (state as Record<string, unknown>)[FULLSCREEN_HISTORY_KEY] === true);
}

function useNarrowViewport(): boolean {
  const query = '(max-width: 899px)';
  const [narrow, setNarrow] = useState(() => (typeof window === 'undefined' ? true : window.matchMedia(query).matches));
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

export interface MapOverlayInsets {
  top: number;
  bottom: number;
}

export interface RideMapProps {
  trailSource: {
    eventId: string;
    cred: { kind: 'rider'; token: string };
    snapshot: RoomSnapshot | null;
    ended: boolean;
  };
  route: Route | null;
  rows: RiderRow[];
  selfId: string;
  selfColor: string;
  /** 手機自己的最新定位（比快照即時） */
  selfFix: TelemetryReport | null;
  region?: EventRegion;
  /** 改變就飛到這位車手 */
  focus: { riderId: string; key: number } | null;
  /** 點「回到我」時通知外層（例如把附近攝影機切回自己） */
  onFocusSelf?: () => void;
  /** 上下疊層高度（px），供 2D fitBounds 避開疊層遮擋 */
  overlayInsets?: MapOverlayInsets;
  /** 即時路況資料（有至少一段有效路況時可用於路線變色與模擬車） */
  traffic?: RouteTrafficResponse | null;
  /** 道路管制與即時事件（3D 檢視器與圖例顯示） */
  roadAlerts?: RouteRoadAlertsResponse | null;
  /** 活動開始／結束時間，用於標出時段衝突的管制 */
  eventWindow?: RoadAlertEventWindow | null;
  /** 全螢幕狀態改變時通知外層同步顯示上下疊層 */
  onFullscreenChange?: (fullscreen: boolean) => void;
}

export function RideMap({
  trailSource,
  route,
  rows: rawRows,
  selfId,
  selfColor,
  selfFix,
  region = 'TW',
  focus,
  onFocusSelf,
  overlayInsets,
  traffic = null,
  roadAlerts = null,
  eventWindow = null,
  onFullscreenChange,
}: RideMapProps) {
  const rows = useMemo(() => markerRows(rawRows, trailSource.ended), [rawRows, trailSource.ended]);
  const supportVehicles = trailSource.ended || trailSource.snapshot?.status === 'ended'
    ? undefined : trailSource.snapshot?.supportVehicles;
  const mapConfigLoad = useMapConfig();
  const mapConfig = mapConfigLoad.state === 'ready' ? mapConfigLoad.value : EMPTY_MAP_CONFIG;
  const [storedLayer, setStoredLayer] = useState<MapLayerChoice | null>(() => loadRiderMapLayer());
  const layerChoice = useMemo<MapLayerChoice>(() => {
    if (storedLayer?.kind === '3d' && mapConfigLoad.state === 'loading') return storedLayer;
    return resolveRiderMapLayer(storedLayer, mapConfig);
  }, [storedLayer, mapConfig, mapConfigLoad.state]);

  const [followTarget, setFollowTarget] = useState<RiderFollowTarget>({ kind: 'self' });
  const [layers, setLayers] = useState<Layers>(() => loadLayers(RIDER_LAYERS_KEY));
  const [goSelfSeq, setGoSelfSeq] = useState(0);
  const [showAllSeq, setShowAllSeq] = useState(0);
  const viewerCtlRef = useRef<GodEyeViewerHandle | null>(null);
  const narrow = useNarrowViewport();
  const hasTrafficData = useMemo(() => Boolean(traffic && hasActiveTrafficData(traffic.segments)), [traffic]);
  const toggleLayer = useCallback((key: 'traffic' | 'trails') => {
    setLayers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveLayers(RIDER_LAYERS_KEY, next);
      return next;
    });
  }, []);

  const handleSelectLayer = useCallback(
    (next: MapLayerChoice) => {
      if (entersThreeD(layerChoice, next)) toast(POWER_TIP_3D, 'info', POWER_TIP_3D_MS);
      if (layerChoice.kind !== '3d' && next.kind === '3d') {
        // 切進 3D 時若原本是自由視角或看全部，回到預設跟隨自己；若正跟隨特定車友則保留
        setFollowTarget((prev) => (prev.kind === 'rider' ? prev : { kind: 'self' }));
      }
      setStoredLayer(next);
      saveRiderMapLayer(next);
    },
    [layerChoice],
  );

  // 外層從車友列表點擊車友名字
  useEffect(() => {
    if (!focus) return;
    if (focus.riderId === selfId) {
      setFollowTarget({ kind: 'self' });
    } else {
      setFollowTarget({ kind: 'rider', riderId: focus.riderId });
    }
  }, [focus, selfId]);

  // 全螢幕狀態（支援按鈕再按一次、Esc、手機／瀏覽器返回鍵退出）
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;
  const pushedHistoryRef = useRef(false);

  const enterFullscreen = useCallback(() => {
    if (fullscreenRef.current) return;
    try {
      const prev = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
      window.history.pushState({ ...prev, [FULLSCREEN_HISTORY_KEY]: true }, '');
      pushedHistoryRef.current = true;
    } catch {
      pushedHistoryRef.current = false;
    }
    setFullscreen(true);
  }, []);

  const exitFullscreen = useCallback(() => {
    if (!fullscreenRef.current) return;
    setFullscreen(false);
    if (pushedHistoryRef.current && isFullscreenHistoryState(window.history.state)) {
      pushedHistoryRef.current = false;
      window.history.back();
    } else {
      pushedHistoryRef.current = false;
    }
  }, []);

  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      if (!isFullscreenHistoryState(e.state)) {
        pushedHistoryRef.current = false;
        setFullscreen(false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    onFullscreenChange?.(fullscreen);
  }, [fullscreen, onFullscreenChange]);

  useEffect(() => {
    if (!fullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exitFullscreen();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [fullscreen, exitFullscreen]);

  const selfState = rows.find((r) => r.isSelf)?.state ?? null;
  const hasSelf = Boolean(selfFix || selfState);

  const is3D = layerChoice.kind === '3d';
  const basemapId: BasemapId =
    layerChoice.kind === '2d'
      ? layerChoice.basemap
      : RIDER_DEFAULT_MAP_LAYER.kind === '2d'
        ? RIDER_DEFAULT_MAP_LAYER.basemap
        : 'cyclosm';

  const selfMeta = useMemo(() => ({ id: selfId, color: selfColor }), [selfId, selfColor]);
  const followedOtherId = followTarget.kind === 'rider' && followTarget.riderId !== selfId ? followTarget.riderId : null;
  const viewerRiders = useMemo(
    () => (is3D ? toRiderViewerRiders(rows, selfFix, selfMeta, route?.points ?? null, followedOtherId) : []),
    [is3D, rows, selfFix, selfMeta, route, followedOtherId],
  );
  const plan3D = useMemo(
    () => resolveRider3DFollow(followTarget, viewerRiders, rows, selfId),
    [followTarget, viewerRiders, rows, selfId],
  );
  const followIdsKey = plan3D.followIds.join(',');
  const stableFollowIds = useMemo(() => plan3D.followIds, [followIdsKey]);

  const handleGoSelf = useCallback(() => {
    setFollowTarget({ kind: 'self' });
    setGoSelfSeq((n) => n + 1);
    onFocusSelf?.();
  }, [onFocusSelf]);

  const handleShowAll = useCallback(() => {
    if (is3D) {
      setFollowTarget(viewerRiders.length > 0 ? { kind: 'all' } : { kind: 'free' });
    } else {
      setFollowTarget({ kind: 'free' });
      setShowAllSeq((n) => n + 1);
    }
  }, [is3D, viewerRiders.length]);

  const handleDragFree = useCallback(() => {
    setFollowTarget({ kind: 'free' });
  }, []);

  const followingSelf2D = followTarget.kind === 'self' && hasSelf;

  const drawableAlertCount = useMemo(
    () =>
      is3D && route && roadAlerts
        ? buildRoadAlerts3dPlan(roadAlerts.alerts, route.points, eventWindow).drawableCount
        : 0,
    [is3D, route, roadAlerts, eventWindow],
  );
  const riderMapData = useMemo(
    () =>
      is3D && route && roadAlerts
        ? {
            pois: [],
            cameras: [],
            weather: [],
            roadAlerts: roadAlerts.alerts,
            eventWindow,
            routePoints: route.points,
            layers,
          }
        : undefined,
    [is3D, route, roadAlerts, eventWindow, layers],
  );

  return (
    <div className="rd-map" data-fullscreen={fullscreen || undefined} data-mode={is3D ? '3d' : '2d'}>
      {is3D ? (
        mapConfigLoad.state === 'loading' ? (
          <div className="rd-map-loading">
            <Spinner label="載入地圖設定" />
          </div>
        ) : (
          <>
            <Suspense
              fallback={
                <div className="rd-map-loading">
                  <Spinner label="載入 3D 地圖" />
                </div>
              }
            >
              <GodEyeViewer
                config={mapConfig}
                route={route}
                riders={viewerRiders}
                supportVehicles={supportVehicles}
                followIds={stableFollowIds}
                tracking={plan3D.tracking}
                smoothRetarget
                followOptions={narrow ? NARROW_FOLLOW : DEFAULT_FOLLOW}
                bounds={REGION_BOUNDS[region]}
                mapData={riderMapData}
                traffic={traffic}
                showTraffic={layers.traffic}
                layerChoice={layerChoice}
                controlRef={viewerCtlRef}
                onTrackingChange={(t) => {
                  if (!t) setFollowTarget({ kind: 'free' });
                }}
                className="rd-god-eye"
              />
            </Suspense>
            <div className="rd-zoom-3d" role="group" aria-label="地圖縮放">
              <button
                type="button"
                className="rd-zoom-3d-btn"
                aria-label="放大"
                title="放大"
                onClick={() => viewerCtlRef.current?.zoomIn()}
              >
                ＋
              </button>
              <button
                type="button"
                className="rd-zoom-3d-btn"
                aria-label="縮小"
                title="縮小"
                onClick={() => viewerCtlRef.current?.zoomOut()}
              >
                －
              </button>
            </div>
            {plan3D.followingCaption ? (
              <div className="rd-follow-pill" role="status" aria-live="polite">
                {plan3D.followingCaption}
              </div>
            ) : null}
          </>
        )
      ) : (
        <LeafletRideCanvas
          trailSource={trailSource}
          supportVehicles={supportVehicles}
          selfId={selfId}
          showTrails={layers.trails}
          mobile={narrow}
          basemap={basemapId}
          route={route}
          rows={rows}
          selfColor={selfColor}
          selfFix={selfFix}
          followTarget={followTarget}
          focus={focus}
          fullscreen={fullscreen}
          goSelfSeq={goSelfSeq}
          showAllSeq={showAllSeq}
          overlayInsets={overlayInsets}
          traffic={traffic}
          showTraffic={layers.traffic}
          onDragFree={handleDragFree}
        />
      )}

      <TrafficOverlay
        traffic={traffic}
        enabled={layers.traffic}
        roadAlerts={is3D ? roadAlerts : null}
        roadAlertsEnabled={layers.roadAlerts}
        drawableAlertCount={drawableAlertCount}
        compact={narrow}
        className="rd-traffic-hud"
      />

      <div className="rd-map-top-right">
        <MapControls
          className="rd-layer-ctrls"
          trailToggle={is3D ? undefined : { checked: layers.trails, onToggle: () => toggleLayer('trails') }}
          groupOrder={RIDER_GROUP_ORDER}
          config={mapConfig}
          choice={layerChoice}
          onSelectLayer={handleSelectLayer}
        />
        <button
          type="button"
          className="rd-map-icon-btn"
          aria-pressed={fullscreen}
          aria-label={fullscreen ? '結束全螢幕' : '全螢幕'}
          title={fullscreen ? '結束全螢幕（Esc）' : '全螢幕'}
          onClick={() => (fullscreen ? exitFullscreen() : enterFullscreen())}
        >
          {fullscreen ? (
            <>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
              <span>結束全螢幕</span>
            </>
          ) : (
            <>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
              <span>全螢幕</span>
            </>
          )}
        </button>
      </div>

      <div className="rd-map-buttons">
        {hasTrafficData ? (
          <button
            type="button"
            className="rd-map-btn"
            aria-pressed={layers.traffic}
            onClick={() => toggleLayer('traffic')}
          >
            即時車流
          </button>
        ) : null}
        <button type="button" className="rd-map-btn" onClick={handleShowAll}>
          看全部
        </button>
        {is3D ? (
          plan3D.showReturnToSelf ? (
            <button type="button" className="rd-map-btn rd-map-btn-accent" onClick={handleGoSelf}>
              回到我
            </button>
          ) : null
        ) : (
          <button
            type="button"
            className="rd-map-btn"
            aria-pressed={followingSelf2D}
            disabled={!hasSelf}
            onClick={handleGoSelf}
          >
            回到我
          </button>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── 2D Leaflet 畫布 ─────────────────────────

interface LeafletRideCanvasProps extends Pick<RideMapProps, 'trailSource' | 'selfId'> {
  supportVehicles: RoomSnapshot['supportVehicles'];
  showTrails: boolean;
  mobile: boolean;
  basemap: BasemapId;
  route: Route | null;
  rows: RiderRow[];
  selfColor: string;
  selfFix: TelemetryReport | null;
  followTarget: RiderFollowTarget;
  focus: { riderId: string; key: number } | null;
  fullscreen: boolean;
  goSelfSeq: number;
  showAllSeq: number;
  overlayInsets?: MapOverlayInsets;
  traffic: RouteTrafficResponse | null;
  showTraffic: boolean;
  onDragFree: () => void;
}

function fitBoundsOptions(map: L.Map, insets: MapOverlayInsets | undefined, basePad: number): L.FitBoundsOptions {
  const size = map.getSize();
  const maxTop = size.y > 0 ? Math.floor(size.y * 0.32) : 120;
  const maxBottom = size.y > 0 ? Math.floor(size.y * 0.36) : 220;
  const top = Math.min(maxTop, Math.max(0, insets?.top ?? 0)) + basePad;
  const bottom = Math.min(maxBottom, Math.max(0, insets?.bottom ?? 0)) + basePad;
  return {
    paddingTopLeft: [basePad, top],
    paddingBottomRight: [basePad, bottom],
  };
}

interface PeerLine {
  segments: ViewerRiderTrail['segments'];
  line: L.Polyline;
  casing?: L.Polyline;
}

function supportIcon(v: SupportMarker, above: boolean): L.DivIcon {
  const content = document.createElement('div');
  const car = document.createElement('img');
  car.src = supportCarImage(v.color);
  car.alt = '補給車';
  const label = document.createElement('span');
  label.textContent = v.name;
  content.append(car, label);
  return L.divIcon({
    className: above ? 'rd-support rd-support-above' : 'rd-support',
    html: content,
    iconSize: [36, 32],
    iconAnchor: [18, above ? 32 : 0],
  });
}

function LeafletRideCanvas({
  trailSource,
  supportVehicles,
  selfId,
  showTrails,
  mobile,
  basemap,
  route,
  rows,
  selfColor,
  selfFix,
  followTarget,
  focus,
  fullscreen,
  goSelfSeq,
  showAllSeq,
  overlayInsets,
  traffic,
  showTraffic,
  onDragFree,
}: LeafletRideCanvasProps) {
  const divRef = useRef<HTMLDivElement>(null);
  const trafficCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const routeLayer = useRef<L.LayerGroup | null>(null);
  const riderLayer = useRef<L.LayerGroup | null>(null);
  const selfLayer = useRef<L.LayerGroup | null>(null);
  const peerLines = useRef(new Map<string, PeerLine>());
  const { eventId, cred, snapshot, ended } = trailSource;
  const peers = useMemo(() => peerTrailSnapshot(snapshot, selfId), [snapshot, selfId]);
  const focusedId = followTarget.kind === 'rider' ? followTarget.riderId : null;
  const emphasizedIds = useMemo(() => new Set(focusedId ? [focusedId] : []), [focusedId]);
  const { viewerTrails } = useRiderTrails({
    eventId,
    cred,
    liveSnapshot: peers,
    ended: ended || peers?.status === 'ended',
    rankingMode: peers?.rankingMode ?? (route ? 'route' : 'free'),
    mobile,
    riders: peers?.riders ?? [],
    emphasizedIds,
    enabled: showTrails && Boolean(peers?.riders.length),
  });
  const cars = useRef(new Map<string, { marker: L.Marker; vehicle: SupportMarker; above: boolean }>());
  const markers = useRef(new Map<string, L.CircleMarker>());
  const targetRef = useRef(followTarget);
  targetRef.current = followTarget;
  const insetsRef = useRef(overlayInsets);
  insetsRef.current = overlayInsets;
  const onDragFreeRef = useRef(onDragFree);
  onDragFreeRef.current = onDragFree;
  const fittedRoute = useRef<string | null>(null);
  const selfCentered = useRef(false);
  const trafficSimRef = useRef(new TrafficSimulator());
  const trafficActiveRef = useRef(false);
  const routeRef = useRef(route);
  routeRef.current = route;

  useEffect(() => {
    if (!divRef.current) return;
    const map = L.map(divRef.current, { zoomControl: false, attributionControl: true }).setView(TAIWAN_CENTER, 8);
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'topleft', zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
    tileRef.current = createTileLayer(basemap).addTo(map);
    // 位於圖磚與 overlayPane（路線、車手光點）之間，不攔截拖曳或點擊。
    const pane = map.createPane('peerTrails');
    pane.style.zIndex = '390';
    pane.style.pointerEvents = 'none';
    const lines = peerLines.current;
    routeLayer.current = L.layerGroup().addTo(map);
    riderLayer.current = L.layerGroup().addTo(map);
    selfLayer.current = L.layerGroup().addTo(map);
    map.on('dragstart', () => onDragFreeRef.current());
    mapRef.current = map;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(divRef.current);
    const markerMap = markers.current;
    const carMap = cars.current;
    return () => {
      ro.disconnect();
      map.remove();
      tileRef.current = null;
      mapRef.current = null;
      markerMap.clear();
      carMap.clear();
      lines.clear();
      selfCentered.current = false;
      fittedRoute.current = null;
    };
  }, []);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => mapRef.current?.invalidateSize());
    return () => window.cancelAnimationFrame(id);
  }, [fullscreen]);

  // 切換 2D 底圖：原地替換圖磚圖層，保留視野與跟隨狀態
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    tileRef.current?.remove();
    const next = createTileLayer(basemap).addTo(map);
    next.bringToBack();
    tileRef.current = next;
  }, [basemap]);

  // 路線（開啟即時車流且有有效路況時改畫路況色）
  useEffect(() => {
    const layer = routeLayer.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();
    if (!route || route.points.length < 2) return;
    const coords = route.points.map((p) => [p.lat, p.lng] as L.LatLngTuple);
    L.polyline(coords, { color: mapPalette().casing, weight: 8, opacity: 0.55, interactive: false }).addTo(layer);
    const useTraffic = Boolean(showTraffic && traffic && hasActiveTrafficData(traffic.segments));
    if (useTraffic && traffic) {
      for (const run of buildTrafficRouteRuns(route.points, traffic.segments)) {
        L.polyline(
          run.points.map((p) => [p.lat, p.lng] as L.LatLngTuple),
          {
            color: run.color,
            weight: 4.5,
            opacity: 0.95,
            dashArray: run.dashed ? '10, 8' : undefined,
            interactive: false,
          },
        ).addTo(layer);
      }
    } else {
      L.polyline(coords, { color: mapPalette().line, weight: 4, opacity: 0.95, interactive: false }).addTo(layer);
    }
    const first = coords[0]!;
    const last = coords[coords.length - 1]!;
    L.circleMarker(first, { radius: 5, color: mapPalette().markerRing, weight: 2, fillColor: mapPalette().start, fillOpacity: 1 })
      .bindTooltip('起點')
      .addTo(layer);
    L.circleMarker(last, { radius: 5, color: mapPalette().markerRing, weight: 2, fillColor: mapPalette().end, fillOpacity: 1 })
      .bindTooltip('終點')
      .addTo(layer);
    if (fittedRoute.current !== route.id && !selfCentered.current && targetRef.current.kind !== 'rider') {
      map.fitBounds(L.latLngBounds(coords), fitBoundsOptions(map, insetsRef.current, 24));
    }
    fittedRoute.current = route.id;
  }, [route, traffic, showTraffic]);

  // 每人一條多段折線，保留斷點。沿用沒變的座標，聚焦時另加描邊。
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const lines = peerLines.current;
    const seen = new Set<string>();
    for (const { riderId, segments, color, emphasis } of viewerTrails) {
      seen.add(riderId);
      const style = trailVisualStyle(emphasis);
      const opts = { pane: 'peerTrails', interactive: false };
      let entry = lines.get(riderId);
      const coords = () => segments.map((seg) => seg.map((p): L.LatLngTuple => [p.lat, p.lng]));
      if (!entry) {
        entry = { segments, line: L.polyline(coords(), opts).addTo(map) };
        lines.set(riderId, entry);
      } else if (entry.segments !== segments) {
        const points = coords();
        entry.line.setLatLngs(points);
        entry.casing?.setLatLngs(points);
        entry.segments = segments;
      }
      entry.line.setStyle({ color, weight: style.width, opacity: style.alpha });
      if (style.casingWidth !== null) {
        entry.casing ??= L.polyline(coords(), {
          ...opts, color: mapPalette().casing, weight: style.casingWidth, opacity: style.casingAlpha,
        }).addTo(map);
        entry.casing.bringToFront();
        entry.line.bringToFront();
      } else if (entry.casing) {
        entry.casing.remove();
        delete entry.casing;
      }
    }
    for (const [id, entry] of lines) {
      if (seen.has(id)) continue;
      entry.line.remove();
      entry.casing?.remove();
      lines.delete(id);
    }
  }, [viewerTrails]);

  // 2D 模擬車畫布動畫
  useEffect(() => {
    const active = Boolean(showTraffic && traffic && route && route.points.length >= 2 && hasActiveTrafficData(traffic.segments));
    trafficActiveRef.current = active;
    if (active && traffic) {
      trafficSimRef.current.sync(traffic.segments);
    } else {
      trafficSimRef.current.clear();
      const c = trafficCanvasRef.current;
      if (c) {
        const ctx = c.getContext('2d');
        ctx?.clearRect(0, 0, c.width, c.height);
      }
      return;
    }

    let rafId = 0;
    let lastMs = performance.now();
    const sprite = leafletCarSprite();
    const draw = (nowMs: number) => {
      const dt = Math.min(0.25, (nowMs - lastMs) / 1000);
      lastMs = nowMs;
      const map = mapRef.current;
      const canvas = trafficCanvasRef.current;
      const r = routeRef.current;
      if (trafficActiveRef.current && map && canvas && r && r.points.length >= 2) {
        const size = map.getSize();
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const pw = Math.round(size.x * dpr);
        const ph = Math.round(size.y * dpr);
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, size.x, size.y);
          // 縮放到太大範圍（超過約 15 km 可視寬度）或太小時隱藏，保持地圖清爽
          const zoom = map.getZoom();
          if (zoom >= 11) {
            trafficSimRef.current.step(dt);
            const cars = trafficSimRef.current.vehicles;
            const cw = 9;
            const ch = 14;
            for (const car of cars) {
              const loc = locateTrafficVehicle(r.points, car.distM, car.direction, { useRouteElevation: false });
              if (!loc) continue;
              const pt = map.latLngToContainerPoint([loc.lat, loc.lng]);
              if (pt.x < -24 || pt.y < -24 || pt.x > size.x + 24 || pt.y > size.y + 24) continue;
              ctx.save();
              ctx.translate(pt.x, pt.y);
              ctx.rotate((loc.headingDeg * Math.PI) / 180);
              ctx.drawImage(sprite, -cw / 2, -ch / 2, cw, ch);
              ctx.restore();
            }
          }
        }
      }
      rafId = window.requestAnimationFrame(draw);
    };
    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [route, traffic, showTraffic]);

  const selfState = rows.find((r) => r.isSelf)?.state ?? null;

  // 車身與車名往遠離自己光點的一側排列，避免相距很近時車名遮住自己。
  const selfLat = selfFix?.lat ?? selfState?.lat;
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<string>();
    for (const v of supportVehicles ?? []) {
      if (!hasSupportPosition(v)) continue;
      seen.add(v.id);
      const ll: L.LatLngTuple = [v.lat, v.lng];
      const above = selfLat !== undefined && v.lat >= selfLat;
      const prev = cars.current.get(v.id);
      if (prev) {
        prev.marker.setLatLng(ll);
        if (prev.above !== above || prev.vehicle.name !== v.name || prev.vehicle.color !== v.color) {
          prev.marker.setIcon(supportIcon(v, above));
          prev.above = above;
        }
        prev.vehicle = v;
      } else {
        const marker = L.marker(ll, { icon: supportIcon(v, above), interactive: false, keyboard: false }).addTo(map);
        cars.current.set(v.id, { marker, vehicle: v, above });
      }
    }
    for (const [id, entry] of cars.current) {
      if (seen.has(id)) continue;
      entry.marker.remove();
      cars.current.delete(id);
    }
  }, [supportVehicles, selfLat]);

  // 其他車友（自己若沒有手機定位，改用快照位置畫在這裡）
  useEffect(() => {
    const layer = riderLayer.current;
    const map = mapRef.current;
    if (!layer) return;
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row.state) continue;
      const self = row.isSelf;
      if (self && selfFix) continue;
      seen.add(row.rider.id);
      const ll: L.LatLngTuple = [row.state.lat, row.state.lng];
      const style = dotStyle(row.rider.color, row.state.online, self);
      let m = markers.current.get(row.rider.id);
      if (!m) {
        m = L.circleMarker(ll, style).addTo(layer);
        m.bindTooltip('', { direction: 'top', offset: [0, -8] });
        markers.current.set(row.rider.id, m);
      } else {
        m.setLatLng(ll);
        m.setStyle(style);
      }
      const extra = [row.state.rank != null ? `第 ${row.state.rank} 名` : null, row.signal ?? (row.state.online ? null : '離線')]
        .filter(Boolean)
        .join('・');
      m.setTooltipContent(`${self ? '我' : row.rider.name}${extra ? `・${extra}` : ''}`);
      if (!self) m.bringToFront();
    }
    for (const [id, m] of markers.current) {
      if (!seen.has(id)) {
        m.remove();
        markers.current.delete(id);
      }
    }
    // 跟隨特定車友時，車友快照位置更新也跟著平移
    if (map && targetRef.current.kind === 'rider') {
      const targetId = targetRef.current.riderId;
      const followed = rows.find((r) => r.rider.id === targetId)?.state;
      if (followed) {
        if (!selfCentered.current) {
          map.setView([followed.lat, followed.lng], Math.max(map.getZoom(), 15));
          selfCentered.current = true;
        } else {
          map.panTo([followed.lat, followed.lng], { animate: true });
        }
      }
    }
  }, [rows, selfFix]);

  // 自己：精度圈 + 光點，跟隨模式下置中（第一次縮放 14；Karoo／Traccar 無 selfFix 時跟隨快照位置）
  useEffect(() => {
    const layer = selfLayer.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();
    if (selfFix) {
      const ll: L.LatLngTuple = [selfFix.lat, selfFix.lng];
      if (selfFix.accuracyM != null && selfFix.accuracyM > 10) {
        L.circle(ll, {
          radius: selfFix.accuracyM,
          color: selfColor,
          weight: 1,
          opacity: 0.5,
          fillColor: selfColor,
          fillOpacity: 0.1,
          interactive: false,
        }).addTo(layer);
      }
      L.circleMarker(ll, dotStyle(selfColor, true, true)).bindTooltip('我', { direction: 'top', offset: [0, -10] }).addTo(layer);
    }
    const targetPos = selfFix ?? selfState;
    if (!targetPos) return;
    const ll: L.LatLngTuple = [targetPos.lat, targetPos.lng];
    if (targetRef.current.kind === 'self') {
      if (!selfCentered.current) map.setView(ll, RIDER_INITIAL_SELF_ZOOM);
      else map.panTo(ll, { animate: true });
      selfCentered.current = true;
    }
  }, [selfFix, selfState?.lat, selfState?.lng, selfColor]);

  // 從列表點車友：立即飛到該車友並打開提示
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    const row = rows.find((r) => r.rider.id === focus.riderId);
    const ll =
      row?.isSelf && selfFix
        ? ([selfFix.lat, selfFix.lng] as L.LatLngTuple)
        : row?.state
          ? ([row.state.lat, row.state.lng] as L.LatLngTuple)
          : null;
    if (!ll) return;
    selfCentered.current = true;
    map.setView(ll, Math.max(map.getZoom(), row?.isSelf ? RIDER_INITIAL_SELF_ZOOM : 15));
    markers.current.get(focus.riderId)?.openTooltip();
  }, [focus]);

  // 按「回到我」
  useEffect(() => {
    if (goSelfSeq === 0) return;
    const map = mapRef.current;
    if (!map) return;
    const st = rows.find((r) => r.isSelf)?.state;
    const ll = selfFix ? ([selfFix.lat, selfFix.lng] as L.LatLngTuple) : st ? ([st.lat, st.lng] as L.LatLngTuple) : null;
    if (ll) {
      selfCentered.current = true;
      map.setView(ll, Math.max(map.getZoom(), RIDER_INITIAL_SELF_ZOOM));
    }
  }, [goSelfSeq]);

  // 按「看全部」
  useEffect(() => {
    if (showAllSeq === 0) return;
    const map = mapRef.current;
    if (!map) return;
    const pts: L.LatLngTuple[] = rows.filter((r) => r.state).map((r) => [r.state!.lat, r.state!.lng]);
    for (const v of supportVehicles ?? []) if (hasSupportPosition(v)) pts.push([v.lat, v.lng]);
    if (selfFix) pts.push([selfFix.lat, selfFix.lng]);
    if (pts.length === 0 && route) for (const p of route.points) pts.push([p.lat, p.lng]);
    if (pts.length === 0) return;
    if (pts.length === 1) map.setView(pts[0]!, 15);
    else map.fitBounds(L.latLngBounds(pts), { ...fitBoundsOptions(map, insetsRef.current, 36), maxZoom: 16 });
  }, [showAllSeq]);

  return (
    <div className="rd-map-canvas">
      <div ref={divRef} className="rd-map-canvas" />
      <canvas ref={trafficCanvasRef} className="rd-traffic-canvas" aria-hidden="true" />
    </div>
  );
}
