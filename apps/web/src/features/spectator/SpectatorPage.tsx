/**
 * 觀戰室 /watch/:token。親友用主辦人分享的觀戰連結進來，不用帳號。
 * 3D 檢視器滿版，排名面板浮在上面（桌面在右側，手機在下方可收合）。
 * 鏡頭與自動導播都在這個瀏覽器計算；server 只送快照。
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  eventStatusAt,
  REGION_BOUNDS,
  WS_PATH,
  type ChatMessage,
  type EventByTokenResponse,
  type RideEvent,
  type RiderGroup,
  type RoadAlert,
  type Route,
  type RouteTrafficResponse,
} from '@cgel/shared';
import { Link, navigate, useParams } from '../../router.js';
import { Button, Notice, Spinner, toast } from '../../ui/index.js';
import {
  ChatComposer,
  ChatMessageList,
  ChatSenderBadge,
  collectReplayDanmaku,
  DanmakuLayer,
  filterMessagesAtTime,
  isChatWindowOpen,
  loadDanmakuEnabled,
  MechanicalAlertBanner,
  saveDanmakuEnabled,
  useDanmakuQueue,
  useEventChat,
} from '../chat/index.js';
import { DEFAULT_FOLLOW, type FollowOptions } from '../god-eye/cameraPose.js';
import type { GodEyeViewerHandle } from '../god-eye/GodEyeViewer.js';
import { useMapConfig, type MapConfig } from '../god-eye/mapConfig.js';
import { hasActiveTrafficData } from '../god-eye/trafficSim.js';
import {
  entersThreeD,
  loadMapLayer,
  POWER_TIP_3D,
  POWER_TIP_3D_MS,
  saveMapLayer,
  type MapLayerChoice,
} from '../god-eye/mapLayer.js';
import { hostApi } from '../host/api.js';
import { redirectIfUnauthorized } from '../host/session.js';
import { formatEventTime } from '../host/time.js';
import type { MapDataScope } from '../map-data/api.js';
import {
  INTEL_CCTV_TWO_COL_MIN_PX,
  INTEL_CHAT_HEIGHT_KEY_STEP_PX,
  INTEL_CHAT_HEIGHT_MAX_PX,
  INTEL_CHAT_HEIGHT_MIN_PX,
  INTEL_MOBILE_TAB_ORDER,
  INTEL_PANEL_LABELS,
  INTEL_PANEL_ORDER,
  defaultSidebarWidth,
  loadChatPanelHeight,
  loadCollapsedPanels,
  loadSidebarCollapsed,
  loadSidebarWidth,
  resolveMobileActiveTab,
  resolveRoadAlertFocusPoint,
  saveChatPanelHeight,
  saveCollapsedPanels,
  saveSidebarCollapsed,
  saveSidebarWidth,
  togglePanelCollapsed,
  type IntelLayoutMode,
  type IntelPanelId,
  type IntelPanelTone,
} from '../map-data/intelDashboard.js';
import { IntelCctvPanel } from '../map-data/IntelCctvPanel.js';
import {
  IntelDashboardShell,
  IntelLayerPopover,
  IntelPanelCard,
  isCoarseOnlyPointer,
  useIntelViewport,
  type IntelTabItem,
} from '../map-data/IntelLayout.js';
import { IntelTrafficPanel } from '../map-data/IntelTrafficPanel.js';
import { followedRouteDistM } from '../map-data/logic.js';
import { useLayerCounts, type NearbyCctvDockModel } from '../map-data/MapDataDock.js';
import type { FollowedRiderTarget } from '../map-data/nearbyCctvFollow.js';
import {
  formatTime,
  loadLayers,
  saveLayers,
  SPECTATOR_DEFAULT_LAYERS,
  type LayerKey,
  type Layers,
} from '../map-data/present.js';
import { buildRoadAlerts3dPlan } from '../map-data/roadAlerts3d.js';
import { RoadAlertsPanel } from '../map-data/RoadAlertsPanel.js';
import { TrafficOverlay } from '../map-data/TrafficOverlay.js';
import { useEventTraffic } from '../map-data/useEventTraffic.js';
import { useMapData } from '../map-data/useMapData.js';
import { useNearbyCctv } from '../map-data/useNearbyCctv.js';
import { useRoadAlerts } from '../map-data/useRoadAlerts.js';
import { WeatherPanel } from '../map-data/WeatherPanel.js';
import { WeatherStrip } from '../map-data/WeatherStrip.js';
import '../map-data/mapData.css';
import { formatCountdown } from '../rider/rideWindow.js';
import { ApiRequestError, errorMessage, fetchEventByToken, fetchEventRoute, type ReplayCredential } from './api.js';
import { isLinkExpiredError, LINK_EXPIRED_BODY, LINK_EXPIRED_TITLE } from './linkExpired.js';
import { buildBoard } from './board.js';
import { computeTitleDistance } from './broadcast.js';
import { BroadcastBottomBar } from './BroadcastBottomBar.js';
import { BroadcastTitleBar } from './BroadcastTitleBar.js';
import { groupFollowOptions, resolveSpectatorCamera, toggleAll, toggleGroup, toggleRider, toViewerRiders, type CameraMode } from './camera.js';
import { initialDirector, stepDirector, type DirectorShot } from './director.js';
import {
  HOME_SCREEN_HINT_STORAGE_KEY,
  WAR_ROOM_CHAT_HEIGHT_KEY_STEP_PX,
  WAR_ROOM_CHAT_HEIGHT_MAX_PX,
  WAR_ROOM_CHAT_HEIGHT_MIN_PX,
  WAR_ROOM_CHAT_MAX_VIEWPORT_RATIO,
  clampWarRoomChatHeight,
  loadPortraitRatio,
  loadPortraitSplitState,
  loadWarRoomChatCollapsed,
  loadWarRoomChatHeight,
  resolveSpectatorChatSendCred,
  savePortraitRatio,
  savePortraitSplitState,
  saveWarRoomChatCollapsed,
  saveWarRoomChatHeight,
  shouldShowHomeScreenHint,
  type PortraitSplitState,
} from './layout.js';
import {
  isMobileQuarterCompact,
  loadMobileSplit,
  MAP_HINT_KEY,
  MOBILE_SPLIT_KEY,
  readPreference,
  showMapHint,
  spectatorMapLayer,
  useSpectatorMobile,
  writePreference,
} from './mobileLayout.js';
import { MobileRanking, showMobileRanking } from './MobileRanking.js';
import { MapControls } from './MapControls.js';
import { RankingBoard } from './RankingBoard.js';
import { Celebration } from './Celebration.js';
import { loadFavorites, saveFavorites, toggleFavorite } from './favorites.js';
import { ageSnapshot } from './liveState.js';
import { replaySnapshot } from './replay.js';
import { ReplayBar, useReplay } from './ReplayBar.js';
import { useRiderTrails } from './riderTrails.js';
import { useBroadcastViewport } from './SpectatorBroadcastLayout.js';
import { SpectatorLink, type LinkStatus, type SocketLike, type SpectatorChatEvent } from './spectatorLink.js';
import { WarRoomChatDock, WarRoomPane, type WarRoomPaneTab } from './WarRoomPanels.js';
import '../god-eye/godEye.css';
import './spectator.css';

const GodEyeViewer = lazy(() => import('../god-eye/GodEyeViewer.js').then((m) => ({ default: m.GodEyeViewer })));

export interface SpectatorPageSlots {
  /** 聊天訊息插槽（橫式右側中間、直式浮於 CCTV 上）；預設 null 空間還給地圖 */
  chat?: ReactNode;
  /** 最下方對話輸入欄插槽；預設 null 空間還給地圖 */
  composer?: ReactNode;
}

type EventState =
  | { state: 'loading' }
  | { state: 'ready'; info: EventByTokenResponse }
  | { state: 'error'; message: string; notFound: boolean; expired: boolean };

export default function SpectatorPage({ chat, composer }: SpectatorPageSlots = {}) {
  const { token = '' } = useParams<{ token: string }>();
  const [ev, setEv] = useState<EventState>({ state: 'loading' });
  const config = useMapConfig();

  useEffect(() => {
    const ctrl = new AbortController();
    setEv({ state: 'loading' });
    fetchEventByToken(token, ctrl.signal)
      .then((info) => {
        if (ctrl.signal.aborted) return;
        // 拿到的是車手邀請連結：送去加入頁
        if (info.role === 'rider') navigate(`/join/${encodeURIComponent(token)}`, { replace: true });
        else setEv({ state: 'ready', info });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const notFound = err instanceof ApiRequestError && err.status === 404;
        const expired = isLinkExpiredError(err);
        setEv({ state: 'error', message: errorMessage(err), notFound, expired });
      });
    return () => ctrl.abort();
  }, [token]);

  useEffect(() => {
    document.title = ev.state === 'ready' ? `觀戰・${ev.info.event.title}` : '觀戰室';
  }, [ev]);

  if (ev.state === 'error' || config.state === 'error') {
    const title =
      ev.state === 'error'
        ? ev.expired
          ? LINK_EXPIRED_TITLE
          : ev.notFound
            ? '觀戰連結無效'
            : '無法開啟觀戰室'
        : '無法開啟觀戰室';
    return (
      <div className="ge-root ge-center sp-pad">
        <Notice tone="error" title={title}>
          <p>
            {ev.state === 'error'
              ? ev.expired
                ? LINK_EXPIRED_BODY
                : ev.notFound
                  ? '連結可能已被主辦人重新產生，請向主辦人索取新的觀戰連結。'
                  : ev.message
              : `無法取得地圖設定：${config.state === 'error' ? config.message : ''}`}
          </p>
        </Notice>
      </div>
    );
  }
  if (ev.state === 'loading' || config.state === 'loading') {
    return (
      <div className="ge-root ge-center">
        <Spinner label="載入中" />
      </div>
    );
  }
  return (
    <Watch
      access={{ kind: 'spectator', token }}
      event={ev.info.event}
      config={config.value}
      chat={chat}
      composer={composer}
    />
  );
}

type HostEventState =
  | { state: 'loading' }
  | { state: 'ready'; event: RideEvent }
  | { state: 'error'; message: string };

/** 主辦人重播頁 /host/events/:eventId/replay（走主辦人 cookie，不受對外連結 7 天期限影響） */
export function HostReplayPage() {
  const { eventId = '' } = useParams<{ eventId: string }>();
  const [ev, setEv] = useState<HostEventState>({ state: 'loading' });
  const config = useMapConfig();

  useEffect(() => {
    let alive = true;
    setEv({ state: 'loading' });
    hostApi
      .event(eventId)
      .then((event) => {
        if (alive) setEv({ state: 'ready', event });
      })
      .catch((err: unknown) => {
        if (!alive || redirectIfUnauthorized(err)) return;
        setEv({ state: 'error', message: errorMessage(err) });
      });
    return () => {
      alive = false;
    };
  }, [eventId]);

  useEffect(() => {
    document.title = ev.state === 'ready' ? `${ev.event.status === 'ended' ? '重播' : '觀戰（主辦）'}・${ev.event.title}` : '觀戰室';
  }, [ev]);

  if (ev.state === 'error' || config.state === 'error') {
    return (
      <div className="ge-root ge-center sp-pad">
        <Notice tone="error" title="無法開啟重播">
          <p>
            {ev.state === 'error'
              ? ev.message
              : `無法取得地圖設定：${config.state === 'error' ? config.message : ''}`}
          </p>
          <p>
            <Link href="/host/ride-log" className="ui-btn ui-btn-sm">
              回騎乘紀錄
            </Link>
          </p>
        </Notice>
      </div>
    );
  }
  if (ev.state === 'loading' || config.state === 'loading') {
    return (
      <div className="ge-root ge-center">
        <Spinner label="載入中" />
      </div>
    );
  }
  return <Watch access={{ kind: 'host' }} event={ev.event} config={config.value} />;
}

// ───────────────────────── 連線與資料 ─────────────────────────

function wsUrl(): string {
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${WS_PATH}`;
}

type WatchAccess = { kind: 'spectator'; token: string } | { kind: 'host' };

function useSpectatorLink(eventId: string, access: WatchAccess): {
  status: LinkStatus | null;
  subscribeChat: (fn: (ev: SpectatorChatEvent) => void) => () => void;
  subscribeTraffic: (fn: (traffic: RouteTrafficResponse) => void) => () => void;
} {
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const chatListenersRef = useRef<Set<(ev: SpectatorChatEvent) => void>>(new Set());
  const trafficListenersRef = useRef<Set<(traffic: RouteTrafficResponse) => void>>(new Set());

  const subscribeChat = useCallback((fn: (ev: SpectatorChatEvent) => void) => {
    chatListenersRef.current.add(fn);
    return () => {
      chatListenersRef.current.delete(fn);
    };
  }, []);

  const subscribeTraffic = useCallback((fn: (traffic: RouteTrafficResponse) => void) => {
    trafficListenersRef.current.add(fn);
    return () => {
      trafficListenersRef.current.delete(fn);
    };
  }, []);

  const token = access.kind === 'spectator' ? access.token : '';
  const role = access.kind;

  useEffect(() => {
    const link = new SpectatorLink({
      eventId,
      token,
      role,
      openSocket: () => new WebSocket(wsUrl()) as unknown as SocketLike,
      now: () => Date.now(),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
    });
    const unsub = link.subscribe(setStatus);
    const unsubChat = link.subscribeChat((ev) => {
      for (const fn of chatListenersRef.current) fn(ev);
    });
    const unsubTraffic = link.subscribeTraffic((traffic) => {
      for (const fn of trafficListenersRef.current) fn(traffic);
    });
    link.start();
    const nudge = () => {
      if (document.visibilityState === 'visible') link.nudge();
    };
    document.addEventListener('visibilitychange', nudge);
    window.addEventListener('online', nudge);
    return () => {
      document.removeEventListener('visibilitychange', nudge);
      window.removeEventListener('online', nudge);
      unsubTraffic();
      unsubChat();
      unsub();
      link.dispose();
    };
  }, [eventId, token, role]);

  return { status, subscribeChat, subscribeTraffic };
}

function useEventRoute(eventId: string, access: WatchAccess) {
  const [route, setRoute] = useState<Route | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const token = access.kind === 'spectator' ? access.token : '';
  const kind = access.kind;
  useEffect(() => {
    const ctrl = new AbortController();
    const cred: ReplayCredential = kind === 'spectator' ? { kind: 'spectator', token } : { kind: 'host' };
    fetchEventRoute(eventId, cred, ctrl.signal)
      .then((r) => !ctrl.signal.aborted && setRoute(r))
      .catch((err: unknown) => !ctrl.signal.aborted && setError(errorMessage(err)))
      .finally(() => !ctrl.signal.aborted && setLoaded(true));
    return () => ctrl.abort();
  }, [eventId, kind, token]);
  return { route, error, loaded };
}

/** 手機直向畫面窄，鏡頭拉近一點光點才看得清楚 */
const NARROW_FOLLOW: FollowOptions = { rangeM: 650, pitchDeg: -30 };

function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

const sameShot = (a: DirectorShot | null, b: DirectorShot | null) =>
  a === b || (a !== null && b !== null && a.label === b.label && a.riderIds.join() === b.riderIds.join());

/** 每秒推進一次自動導播；只在鏡頭真的換目標時更新 state */
function useDirector(groups: readonly RiderGroup[]) {
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const stateRef = useRef(initialDirector(Date.now()));
  const [shot, setShot] = useState<DirectorShot | null>(null);
  const tick = useCallback(() => {
    const r = stepDirector(stateRef.current, groupsRef.current, Date.now());
    stateRef.current = r.state;
    setShot((prev) => (sameShot(prev, r.shot) ? prev : r.shot));
  }, []);
  useEffect(() => {
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [tick]);
  // 集團成員變了也馬上反映（例如領先集團多了一個人）
  useEffect(tick, [groups, tick]);
  return shot;
}

// ───────────────────────── 主畫面 ─────────────────────────

const LAYERS_KEY = 'cgel.mapData.layers.spectator';

function isRunningStandalone(): boolean {
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((navigator as { standalone?: boolean }).standalone)
    );
  } catch {
    return false;
  }
}

function loadHintDismissed(): boolean {
  try {
    return window.localStorage.getItem(HOME_SCREEN_HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveHintDismissed(): void {
  try {
    window.localStorage.setItem(HOME_SCREEN_HINT_STORAGE_KEY, '1');
  } catch {
    /* 忽略無痕限制 */
  }
}

function Watch({
  access,
  event,
  config,
  chat,
  composer,
}: {
  access: WatchAccess;
  event: RideEvent;
  config: MapConfig;
  chat?: ReactNode;
  composer?: ReactNode;
}) {
  const isHostAccess = access.kind === 'host';
  const spectatorToken = access.kind === 'spectator' ? access.token : null;
  const { layout, compactLandscape, warRoom } = useBroadcastViewport();
  const { viewportWidth, mode: widthMode } = useIntelViewport();
  const mobile = useSpectatorMobile();
  const layoutMode: IntelLayoutMode = mobile ? 'stacked' : warRoom ? 'war-room' : widthMode;
  const isWarRoom = layoutMode === 'war-room';
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window === 'undefined' ? 900 : window.innerHeight,
  );
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    typeof window === 'undefined' ? defaultSidebarWidth(1440) : loadSidebarWidth(window.innerWidth),
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => loadSidebarCollapsed());
  const [chatPanelHeight, setChatPanelHeight] = useState(() => loadChatPanelHeight());
  const [warRoomChatHeight, setWarRoomChatHeight] = useState(() =>
    loadWarRoomChatHeight(typeof window === 'undefined' ? 900 : window.innerHeight),
  );
  const [warRoomChatCollapsed, setWarRoomChatCollapsed] = useState(() => loadWarRoomChatCollapsed());
  const [warRoomChatDragging, setWarRoomChatDragging] = useState(false);
  const [warRoomLeftSecondaryTab, setWarRoomLeftSecondaryTab] = useState<'roadAlerts' | 'traffic'>('roadAlerts');
  const [warRoomLeftSecondaryCollapsed, setWarRoomLeftSecondaryCollapsed] = useState(false);
  const [collapsedPanels, setCollapsedPanels] = useState<ReadonlySet<IntelPanelId>>(() =>
    loadCollapsedPanels('spectator'),
  );
  const [narrowSplit, setNarrowSplit] = useState<PortraitSplitState>(() => loadPortraitSplitState());
  const [mobileSplit, setMobileSplit] = useState(loadMobileSplit);
  const [stackedRatio, setStackedRatio] = useState<number | null>(() =>
    isCoarseOnlyPointer() ? null : loadPortraitRatio(),
  );
  const stackedSplit = mobile ? mobileSplit : narrowSplit;
  const [activeMobileTab, setActiveMobileTab] = useState<IntelPanelId>(() =>
    resolveMobileActiveTab('spectator', null),
  );
  const [hintDismissed, setHintDismissed] = useState(() => loadHintDismissed());
  const [standalone] = useState(() => isRunningStandalone());
  const showHomeHint = shouldShowHomeScreenHint({
    compactLandscape,
    standalone,
    dismissed: hintDismissed,
  });
  const handleDismissHint = useCallback(() => {
    setHintDismissed(true);
    saveHintDismissed();
  }, []);
  const updateStackedRatio = useCallback((next: number | null) => {
    setStackedRatio(next);
    savePortraitRatio(next);
  }, []);
  const updateStackedSplit = useCallback((next: PortraitSplitState) => {
    setStackedRatio(null);
    savePortraitRatio(null);
    if (mobile) {
      setMobileSplit(next);
      writePreference(MOBILE_SPLIT_KEY, next);
    } else {
      setNarrowSplit(next);
      savePortraitSplitState(next);
    }
  }, [mobile]);

  const { status: link, subscribeChat, subscribeTraffic } = useSpectatorLink(event.id, access);
  // 管制 API 只需活動憑證。先送出，不等路線幾何或排在四個沿線請求後面。
  const roadAlertsSlot = useRoadAlerts(event.routeId ? {
    kind: 'event', eventId: event.id,
    cred: spectatorToken !== null ? { kind: 'spectator', token: spectatorToken } : { kind: 'host' },
  } : null);
  const { route, error: routeError } = useEventRoute(event.id, access);
  const mapScope = useMemo<MapDataScope | null>(() => {
    if (!route) return null;
    if (spectatorToken !== null) {
      return { kind: 'event', eventId: event.id, cred: { kind: 'spectator', token: spectatorToken } };
    }
    return event.routeId ? { kind: 'route', routeId: event.routeId, departAt: event.startsAt } : null;
  }, [route, event.id, event.routeId, event.startsAt, spectatorToken]);
  const mapData = useMapData(mapScope);
  const eventWindow = useMemo(
    () => ({ startsAt: event.startsAt, endsAt: event.endsAt }),
    [event.startsAt, event.endsAt],
  );
  const drawableAlertCount = useMemo(
    () =>
      roadAlertsSlot.data && route
        ? buildRoadAlerts3dPlan(roadAlertsSlot.data.alerts, route.points, eventWindow).drawableCount
        : 0,
    [roadAlertsSlot.data, route, eventWindow],
  );
  const layerCounts = useLayerCounts(mapData, drawableAlertCount);
  const [layers, setLayers] = useState<Layers>(() => loadLayers(LAYERS_KEY, undefined, SPECTATOR_DEFAULT_LAYERS));
  const [storedMapLayer, setStoredMapLayer] = useState<MapLayerChoice | null>(() => loadMapLayer());
  const mapLayer = useMemo(() => spectatorMapLayer(mobile, storedMapLayer, config), [mobile, storedMapLayer, config]);
  const [mapHintDismissed, setMapHintDismissed] = useState(() => readPreference(MAP_HINT_KEY) === 'true');
  const dismissMapHint = () => {
    setMapHintDismissed(true);
    writePreference(MAP_HINT_KEY, 'true');
  };
  const handleSelectMapLayer = useCallback(
    (choice: MapLayerChoice) => {
      if (entersThreeD(mapLayer, choice)) toast(POWER_TIP_3D, 'info', POWER_TIP_3D_MS);
      setStoredMapLayer(choice);
      saveMapLayer(choice);
    },
    [mapLayer],
  );
  const [highlightedAlert, setHighlightedAlert] = useState<{ id: string; key: number } | null>(null);
  const [highlightedCamera, setHighlightedCamera] = useState<{ id: string; key: number } | null>(null);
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
      saveCollapsedPanels('spectator', next);
      return next;
    });
  }, []);
  const expandPanel = useCallback((panelId: IntelPanelId) => {
    setCollapsedPanels((prev) => {
      if (!prev.has(panelId)) return prev;
      const next = new Set(prev);
      next.delete(panelId);
      saveCollapsedPanels('spectator', next);
      return next;
    });
  }, []);

  const now = useNow();
  const rawSnapshot = link?.snapshot ?? null;
  const replayCred = useMemo<ReplayCredential>(
    () => (spectatorToken !== null ? { kind: 'spectator', token: spectatorToken } : { kind: 'host' }),
    [spectatorToken],
  );
  const trafficSlot = useEventTraffic({
    eventId: event.id,
    enabled: Boolean(route && route.points.length >= 2),
    cred: replayCred,
    subscribeWs: subscribeTraffic,
    reconnectSeq: link?.openSeq ?? 0,
  });
  const traffic = trafficSlot.data;
  const hasTrafficData = useMemo(() => Boolean(traffic && hasActiveTrafficData(traffic.segments)), [traffic]);
  const replayCtl = useReplay(event.id, rawSnapshot, replayCred);
  const replay = replayCtl.replay;
  // 直播沿用伺服器已校正與套用遲滯的集團，避免把隱私凍結的車手重新分組。
  const liveSnapshot = useMemo(() => ageSnapshot(rawSnapshot, link?.lastSnapshotAt, now), [rawSnapshot, link?.lastSnapshotAt, now]);
  const snapshot = useMemo(
    () => (replay && liveSnapshot ? replaySnapshot(liveSnapshot, replayCtl.log, replay.time) : liveSnapshot),
    [replay?.time, liveSnapshot, replayCtl.log],
  );
  const [favorites, setFavorites] = useState<Set<string>>(() => loadFavorites(event.id));
  const toggleFav = useCallback(
    (riderId: string) =>
      setFavorites((prev) => {
        const next = toggleFavorite(prev, riderId);
        saveFavorites(event.id, next);
        return next;
      }),
    [event.id],
  );
  const [celebrate, setCelebrate] = useState<'pending' | 'playing' | 'done'>('pending');
  const [mode, setMode] = useState<CameraMode>({ kind: 'auto' });
  const rootRef = useRef<HTMLDivElement>(null);
  const viewerCtlRef = useRef<GodEyeViewerHandle | null>(null);

  const spectatorCred = useMemo(
    () => (spectatorToken !== null ? ({ kind: 'spectator' as const, token: spectatorToken }) : null),
    [spectatorToken],
  );
  const chatCred = useMemo(
    () => (spectatorToken !== null ? ({ kind: 'spectator' as const, token: spectatorToken }) : ({ kind: 'host' as const })),
    [spectatorToken],
  );
  // 同瀏覽器已登入主辦人開啟觀眾連結 /watch/:token 時，透過既有 /api/auth/me 偵測並預設以主辦人身分發言（可切換回觀眾）
  const [hostLoggedIn, setHostLoggedIn] = useState(isHostAccess);
  const [sendAsHost, setSendAsHost] = useState(true);
  useEffect(() => {
    if (isHostAccess) {
      setHostLoggedIn(true);
      setSendAsHost(true);
      return;
    }
    let alive = true;
    hostApi
      .me()
      .then((res) => {
        if (!alive) return;
        setHostLoggedIn(Boolean(res.host));
      })
      .catch(() => {
        if (alive) setHostLoggedIn(false);
      });
    return () => {
      alive = false;
    };
  }, [isHostAccess]);
  const chatSendCred = useMemo(
    () => resolveSpectatorChatSendCred({ isHostAccess, hostLoggedIn, sendAsHost, spectatorToken }),
    [isHostAccess, hostLoggedIn, sendAsHost, spectatorToken],
  );
  const selectedRiderId = mode.kind === 'rider' ? mode.riderId : null;
  const followedRider = useMemo<FollowedRiderTarget | null>(() => {
    if (!selectedRiderId || !snapshot) return null;
    const rider = snapshot.riders.find((r) => r.id === selectedRiderId);
    if (!rider) return null;
    const st = snapshot.states.find((s) => s.riderId === selectedRiderId) ?? null;
    return {
      riderId: rider.id,
      name: rider.name,
      pos: st ? { lat: st.lat, lng: st.lng } : null,
    };
  }, [selectedRiderId, snapshot]);
  const nearbyCctv = useNearbyCctv(
    event.id,
    spectatorCred ?? { kind: 'spectator', token: '' },
    spectatorCred ? followedRider : null,
  );

  const handlePickRider = useCallback(
    (id: string) => {
      setMode((prev) => toggleRider(prev, id));
    },
    [],
  );

  const handleFocusRider = useCallback((id: string) => {
    setMode({ kind: 'rider', riderId: id });
  }, []);

  const handleSelectAlertFromSidebar = useCallback(
    (alert: RoadAlert) => {
      if (!route) return;
      ensureLayerOn('roadAlerts');
      setHighlightedCamera(null);
      setHighlightedAlert({ id: alert.id, key: Date.now() });
      const pt = resolveRoadAlertFocusPoint(alert, route.points);
      if (pt) {
        setMode({ kind: 'free' });
        viewerCtlRef.current?.flyToTarget(pt);
      }
    },
    [ensureLayerOn, route],
  );

  const handleSelectCameraFromSidebar = useCallback(
    (cam: { id: string; lat: number; lng: number }) => {
      ensureLayerOn('cctv');
      setHighlightedAlert(null);
      setHighlightedCamera({ id: cam.id, key: Date.now() });
      setMode({ kind: 'free' });
      viewerCtlRef.current?.flyToTarget({ lat: cam.lat, lng: cam.lng, rangeM: 900 });
    },
    [ensureLayerOn],
  );

  const handleSelectAlertFromMap = useCallback(
    (alert: RoadAlert) => {
      setHighlightedCamera(null);
      setHighlightedAlert({ id: alert.id, key: Date.now() });
      if (layoutMode === 'desktop' || layoutMode === 'war-room') {
        if (sidebarCollapsed) {
          setSidebarCollapsed(false);
          saveSidebarCollapsed(false);
        }
        if (layoutMode === 'war-room') {
          setWarRoomLeftSecondaryTab('roadAlerts');
          setWarRoomLeftSecondaryCollapsed(false);
        } else {
          expandPanel('roadAlerts');
        }
      } else {
        if (stackedSplit === 'map-full' && stackedRatio === null) updateStackedSplit('half');
        setActiveMobileTab('roadAlerts');
      }
    },
    [layoutMode, sidebarCollapsed, stackedSplit, stackedRatio, expandPanel, updateStackedSplit],
  );

  const handleSelectCameraFromMap = useCallback(
    (cam: { id: string }) => {
      setHighlightedAlert(null);
      setHighlightedCamera({ id: cam.id, key: Date.now() });
      if (layoutMode === 'desktop' || layoutMode === 'war-room') {
        if (sidebarCollapsed) {
          setSidebarCollapsed(false);
          saveSidebarCollapsed(false);
        }
        expandPanel('cctv');
      } else {
        if (stackedSplit === 'map-full' && stackedRatio === null) updateStackedSplit('half');
        setActiveMobileTab('cctv');
      }
    },
    [layoutMode, sidebarCollapsed, stackedSplit, stackedRatio, expandPanel, updateStackedSplit],
  );

  // ── 聊天室、彈幕、機械故障提示與重播時間線 ──
  const [danmakuEnabled, setDanmakuEnabled] = useState(() => loadDanmakuEnabled());
  const handleToggleDanmaku = useCallback(() => {
    setDanmakuEnabled((prev) => {
      const next = !prev;
      saveDanmakuEnabled(next);
      return next;
    });
  }, []);
  const danmaku = useDanmakuQueue(danmakuEnabled);
  const [mechanicalAlert, setMechanicalAlert] = useState<ChatMessage | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const [chatFlashActive, setChatFlashActive] = useState(false);
  const chatFlashTimerRef = useRef<number | null>(null);
  const alertedMechanicalIdsRef = useRef<Set<string>>(new Set());
  const isReplayingRef = useRef(false);
  isReplayingRef.current = replay !== null;

  const isChatCurrentlyHidden =
    (isWarRoom && warRoomChatCollapsed) ||
    (layoutMode === 'stacked' &&
      ((stackedRatio === null && stackedSplit === 'map-full') || activeMobileTab !== 'chat'));
  const chatHiddenRef = useRef(isChatCurrentlyHidden);
  chatHiddenRef.current = isChatCurrentlyHidden;

  useEffect(() => {
    if (!isChatCurrentlyHidden && chatUnreadCount > 0) {
      setChatUnreadCount(0);
    }
  }, [isChatCurrentlyHidden, chatUnreadCount]);

  useEffect(() => {
    return () => {
      if (chatFlashTimerRef.current !== null) window.clearTimeout(chatFlashTimerRef.current);
    };
  }, []);

  const triggerChatFlash = useCallback(() => {
    setChatFlashActive(false);
    if (chatFlashTimerRef.current !== null) window.clearTimeout(chatFlashTimerRef.current);
    window.requestAnimationFrame(() => {
      setChatFlashActive(true);
      chatFlashTimerRef.current = window.setTimeout(() => {
        setChatFlashActive(false);
        chatFlashTimerRef.current = null;
      }, 1200);
    });
  }, []);

  const handleLiveChatMessage = useCallback(
    (msg: ChatMessage) => {
      if (isReplayingRef.current) return;
      triggerChatFlash();
      if (chatHiddenRef.current) {
        setChatUnreadCount((c) => c + 1);
      }
      if (msg.kind === 'rider') {
        danmaku.push(msg);
      }
      if (msg.quickId === 'mechanical' && !alertedMechanicalIdsRef.current.has(msg.id)) {
        alertedMechanicalIdsRef.current.add(msg.id);
        setMechanicalAlert(msg);
      }
    },
    [danmaku.push, triggerChatFlash],
  );

  const eventChat = useEventChat({
    eventId: event.id,
    cred: chatCred,
    sendCred: chatSendCred,
    subscribeWs: subscribeChat,
    reconnectSeq: link?.openSeq ?? 0,
    onLiveMessage: handleLiveChatMessage,
  });

  const riderColors = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of snapshot?.riders ?? []) map.set(r.id, r.color);
    return map;
  }, [snapshot?.riders]);

  const displayedMessages = useMemo(
    () => (replay ? filterMessagesAtTime(eventChat.messages, replay.time) : eventChat.messages),
    [replay?.time, eventChat.messages],
  );

  // 重播時間線推進：正常速度（<= 4×）經過車手訊息時觸發彈幕；快轉或跳轉時不觸發
  const prevReplayRef = useRef<{ time: number; jumpKey: number } | null>(null);
  useEffect(() => {
    if (!replay) {
      if (prevReplayRef.current !== null) {
        prevReplayRef.current = null;
        danmaku.clear();
      }
      return;
    }
    const prev = prevReplayRef.current;
    const jumped = prev === null || replay.jumpKey !== prev.jumpKey;
    if (jumped || replay.time < prev.time) {
      danmaku.clear();
    } else {
      const crossed = collectReplayDanmaku(eventChat.messages, prev.time, replay.time, {
        playing: replay.playing,
        rate: replay.rate,
        jumped: false,
      });
      for (const m of crossed) danmaku.push(m);
    }
    prevReplayRef.current = { time: replay.time, jumpKey: replay.jumpKey };
  }, [replay?.time, replay?.playing, replay?.rate, replay?.jumpKey, eventChat.messages, danmaku.push, danmaku.clear]);

  useEffect(() => {
    if (replay !== null && keyboardOpen) setKeyboardOpen(false);
  }, [replay !== null, keyboardOpen]);

  const nearbyDockModel = useMemo<NearbyCctvDockModel | null>(
    () =>
      followedRider
        ? {
            riderId: followedRider.riderId,
            riderName: followedRider.name,
            hasPosition: followedRider.pos !== null,
            state: nearbyCctv,
            onRetry: nearbyCctv.retry,
          }
        : null,
    [followedRider, nearbyCctv.data, nearbyCctv.loading, nearbyCctv.error, nearbyCctv.retry],
  );

  const groups = useMemo(() => snapshot?.groups ?? [], [snapshot]);
  const directorShot = useDirector(groups);

  const endsAt = rawSnapshot?.endsAt ?? event.endsAt;
  const ended = link?.endedAt != null || rawSnapshot?.status === 'ended' || now >= endsAt;
  const status = ended ? 'ended' : (rawSnapshot?.status ?? eventStatusAt(event.startsAt, endsAt, now));
  const finish = route && route.points.length >= 2 ? route.points.at(-1)! : null;

  const target = useMemo(
    () =>
      resolveSpectatorCamera({
        mode,
        snapshot,
        directorShot,
        replaying: replay !== null,
        ended,
        finish,
      }),
    [mode, snapshot, directorShot, replay !== null, ended, finish],
  );
  const orbit = target.orbit;
  // 姓名與即時數據：鏡頭中的車手 + 關注的車手
  const highlightKey = [...target.highlightIds, ...favorites].join();
  const highlight = useMemo(() => new Set([...target.highlightIds, ...favorites]), [highlightKey]);
  const boardEnded = ended && !replay;
  const riders = useMemo(
    () => toViewerRiders(snapshot, route?.points ?? null, highlight, boardEnded),
    [snapshot, route, highlight, boardEnded],
  );
  // 軌跡強調：被選取或關注（星號）的車手加粗，其餘變淡；無人選取／關注時全部正常半透明
  const trailEmphasizedKey = [...favorites, ...(selectedRiderId ? [selectedRiderId] : [])].sort().join(',');
  const trailEmphasizedIds = useMemo(
    () => new Set([...favorites, ...(selectedRiderId ? [selectedRiderId] : [])]),
    [trailEmphasizedKey],
  );
  const effectiveRankingMode = snapshot?.rankingMode ?? (route ? 'route' : 'free');
  const { viewerTrails, trailCount } = useRiderTrails({
    eventId: event.id,
    cred: replayCred,
    liveSnapshot,
    replayLog: replayCtl.log,
    replayTime: replay?.time ?? null,
    ended,
    rankingMode: effectiveRankingMode,
    mobile,
    riders: snapshot?.riders ?? [],
    emphasizedIds: trailEmphasizedIds,
    enabled: layers.trails,
  });
  const spectatorLayerCounts = useMemo(
    () => (trailCount > 0 ? { ...layerCounts, trails: trailCount } : layerCounts),
    [layerCounts, trailCount],
  );
  const followKey = target.followIds.join();
  const followIds = useMemo(() => target.followIds, [followKey]);
  const cctvDistM = useMemo(() => followedRouteDistM(followIds, snapshot), [followIds, snapshot]);

  const isDesktop = layoutMode === 'desktop';

  const viewerMapData = useMemo(
    () =>
      route
        ? {
            pois: mapData.pois.data?.pois ?? [],
            cameras: mapData.cctv.data?.cameras ?? [],
            weather: mapData.weather.data?.samples ?? [],
            roadLabels: mapData.roadLabels.data,
            roadAlerts: roadAlertsSlot.data?.alerts ?? [],
            eventWindow,
            routePoints: route.points,
            layers,
            suppressAlertCard: !mobile,
            highlightedAlertId: highlightedAlert?.id ?? null,
            highlightedCameraId: highlightedCamera?.id ?? null,
            onSelectRoadAlert: handleSelectAlertFromMap,
            onPinCamera: handleSelectCameraFromMap,
          }
        : undefined,
    [
      route,
      mapData.pois.data,
      mapData.cctv.data,
      mapData.weather.data,
      mapData.roadLabels.data,
      roadAlertsSlot.data,
      eventWindow,
      layers,
      mobile,
      highlightedAlert?.id,
      highlightedCamera?.id,
      handleSelectAlertFromMap,
      handleSelectCameraFromMap,
    ],
  );

  const board = useMemo(() => buildBoard(snapshot, { ended: boardEnded, favorites }), [snapshot, boardEnded, favorites]);
  const titleDistance = useMemo(() => computeTitleDistance(route, snapshot), [route, snapshot]);
  const isFreeMode = !route || snapshot?.rankingMode === 'free';
  const replayElapsedMs = replay && replayCtl.range ? replay.time - replayCtl.range.start : null;

  // 第一次看到結束（不論是看著結束還是結束後才打開）放一次慶祝
  useEffect(() => {
    if (ended && celebrate === 'pending' && !replay) setCelebrate('playing');
    // 開始重播時收掉還在播的彩帶，不要飄過重播控制列
    if (replay && celebrate === 'playing') setCelebrate('done');
  }, [ended, celebrate, replay]);

  if (link?.fatal) {
    const expired = link.fatal === 'link_expired';
    return (
      <div className="ge-root ge-center sp-pad">
        <Notice tone="error" title={expired ? LINK_EXPIRED_TITLE : '觀戰連結已失效'}>
          <p>
            {expired
              ? LINK_EXPIRED_BODY
              : '主辦人可能重新產生了連結或刪除了活動。請向主辦人索取新的觀戰連結。'}
          </p>
        </Notice>
      </div>
    );
  }

  const free = mode.kind === 'free';
  const baseFollow = layout === 'portrait' || compactLandscape ? NARROW_FOLLOW : DEFAULT_FOLLOW;
  const followOptions = replay ? baseFollow : groupFollowOptions(baseFollow, mode, followIds, snapshot);
  const selectedGroup = mode.kind === 'group' ? mode.riderIds : null;

  const chatWindowOpen = isChatWindowOpen(event.startsAt, endsAt, now);
  const quarterCompact = stackedRatio === null && isMobileQuarterCompact(layoutMode, stackedSplit, layout);
  const resolvedChat =
    chat !== undefined ? (
      chat
    ) : (
      <ChatMessageList
        messages={displayedMessages}
        riderColors={riderColors}
        variant="panel"
        compact={quarterCompact}
        emptyText={replay ? '這個時間點還沒有訊息' : '還沒有聊天訊息'}
        loadError={eventChat.loadError}
        onRetryLoad={eventChat.reload}
        onPickRider={handleFocusRider}
      />
    );
  const hostSenderControl = isHostAccess
    ? { activeAsHost: true, canSwitchToSpectator: false }
    : hostLoggedIn
      ? { activeAsHost: sendAsHost, canSwitchToSpectator: true, onChangeAsHost: setSendAsHost }
      : undefined;

  const resolvedComposer =
    replay !== null ? null : composer !== undefined ? (
      composer
    ) : (
      <ChatComposer
        onSend={eventChat.send}
        requireNickname={chatSendCred.kind === 'spectator'}
        hostSender={hostSenderControl}
        danmakuEnabled={danmakuEnabled}
        onToggleDanmaku={handleToggleDanmaku}
        windowClosed={!chatWindowOpen}
        compact={quarterCompact}
        compactLandscape={compactLandscape}
        keyboardOpen={keyboardOpen}
        onKeyboardModeChange={setKeyboardOpen}
      />
    );

  // 各戰情面板狀態點與摘要
  const rankingTone: IntelPanelTone =
    status === 'scheduled' ? 'none' : board.total === 0 ? 'none' : board.online > 0 || board.ended ? 'ok' : 'warn';
  const rankingBadge =
    status === 'scheduled'
      ? board.total > 0
        ? `尚未開始 · ${board.total} 人`
        : '尚未開始'
      : board.total === 0
        ? '0 人'
        : board.ended
          ? `${board.total} 人`
          : `${board.online}/${board.total}`;

  const alertCount = roadAlertsSlot.data?.alerts.length ?? 0;
  const alertsTone: IntelPanelTone = !event.routeId
    ? 'none'
    : roadAlertsSlot.error || (roadAlertsSlot.data && !roadAlertsSlot.data.liveAvailable)
      ? 'warn'
      : roadAlertsSlot.data
        ? 'ok'
        : 'none';

  const activeCctvCount = nearbyDockModel
    ? (nearbyDockModel.state.data?.cameras.length ?? 0)
    : (mapData.cctv.data?.cameras.length ?? 0);
  const cctvTone: IntelPanelTone = nearbyDockModel
    ? nearbyDockModel.state.error
      ? 'warn'
      : activeCctvCount > 0
        ? 'ok'
        : 'none'
    : !route
      ? 'none'
      : mapData.cctv.error || mapData.cctv.data?.sources.some((s) => s.state === 'error' || s.state === 'partial')
        ? 'warn'
        : activeCctvCount > 0
          ? 'ok'
          : 'none';

  const trafficTone: IntelPanelTone = !route
    ? 'none'
    : trafficSlot.error || (traffic && !traffic.liveAvailable)
      ? 'warn'
      : hasTrafficData
        ? 'ok'
        : 'none';
  const trafficTime = traffic?.updatedAt != null ? formatTime(traffic.updatedAt) : null;

  const wxCount = mapData.weather.data?.samples.length ?? 0;
  const weatherTone: IntelPanelTone = !route
    ? 'none'
    : mapData.weather.error || mapData.weather.data?.sources.some((s) => s.state === 'error' || s.state === 'partial')
      ? 'warn'
      : wxCount > 0
        ? 'ok'
        : 'none';

  const chatTone: IntelPanelTone = eventChat.loadError ? 'warn' : displayedMessages.length > 0 ? 'ok' : 'none';

  const panelMeta: Record<
    IntelPanelId,
    { title: string; tone: IntelPanelTone; badge: string | null; updatedAtLabel?: string | null }
  > = {
    ranking: { title: INTEL_PANEL_LABELS.ranking.title, tone: rankingTone, badge: rankingBadge },
    roadAlerts: {
      title: INTEL_PANEL_LABELS.roadAlerts.title,
      tone: alertsTone,
      badge: roadAlertsSlot.data ? `${alertCount} 筆` : null,
    },
    cctv: {
      title: nearbyDockModel ? `CCTV・${nearbyDockModel.riderName}` : INTEL_PANEL_LABELS.cctv.title,
      tone: cctvTone,
      badge: route || nearbyDockModel ? `${activeCctvCount} 支` : null,
    },
    traffic: {
      title: INTEL_PANEL_LABELS.traffic.title,
      tone: trafficTone,
      badge: hasTrafficData ? '即時' : null,
      updatedAtLabel: trafficTime,
    },
    weather: {
      title: INTEL_PANEL_LABELS.weather.title,
      tone: weatherTone,
      badge: route && mapData.weather.data ? `${wxCount} 點` : null,
    },
    chat: {
      title: INTEL_PANEL_LABELS.chat.title,
      tone: chatTone,
      badge: displayedMessages.length > 0 ? `${displayedMessages.length}` : null,
    },
  };

  const twoColCctv = isWarRoom
    ? false
    : isDesktop
      ? sidebarWidth >= INTEL_CCTV_TWO_COL_MIN_PX
      : viewportWidth >= INTEL_CCTV_TWO_COL_MIN_PX;

  const renderPanelBody = (panelId: IntelPanelId) => {
    if (panelId === 'ranking') {
      return (
        <div className="id-ranking-wrap">
          {status === 'scheduled' ? (
            <div className="sp-ranking-scheduled" role="status">
              <strong>尚未開始</strong>
              <span>{board.total > 0 ? `已加入 ${board.total} 位車手，出發後即時更新名次` : '出發後將即時更新車手名次'}</span>
            </div>
          ) : null}
          {status === 'scheduled' && board.total === 0 ? null : (
            <RankingBoard
              board={board}
              selectedRiderId={selectedRiderId}
              selectedGroup={selectedGroup}
              onPickRider={handlePickRider}
              onPickGroup={(g) => setMode((m) => toggleGroup(m, g))}
              onToggleFavorite={toggleFav}
            />
          )}
        </div>
      );
    }
    if (panelId === 'roadAlerts') {
      if (!event.routeId) return <p className="md-muted">這場活動沒有設定路線，沒有沿線道路管制資料。</p>;
      return (
        <RoadAlertsPanel
          slot={roadAlertsSlot}
          eventWindow={eventWindow}
          onSelectAlert={route ? handleSelectAlertFromSidebar : undefined}
          onReload={roadAlertsSlot.reload}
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
          currentDistM={cctvDistM}
          twoColumns={twoColCctv}
          hasRoute={route !== null}
          nearbyCctv={nearbyDockModel}
          highlightedCamera={highlightedCamera}
          onSelectCamera={handleSelectCameraFromSidebar}
        />
      );
    }
    if (panelId === 'traffic') {
      if (!route) return <p className="md-muted">這場活動沒有設定路線，沒有即時車流資料。</p>;
      return (
        <IntelTrafficPanel
          points={route.points}
          trafficSlot={trafficSlot}
          roadAlerts={roadAlertsSlot.data}
          drawableAlertCount={drawableAlertCount}
          trafficLayerEnabled={layers.traffic}
          onToggleTrafficLayer={() => toggleLayer('traffic')}
        />
      );
    }
    if (panelId === 'weather') {
      if (!route) return <p className="md-muted">這場活動沒有設定路線，沒有沿線天氣資料。</p>;
      return (
        <div>
          {mapData.weather.data || mapData.weather.error ? (
            <div className="md-sp-wx-strip">
              <WeatherStrip points={route.points} samples={mapData.weather.data?.samples ?? []} currentDistM={cctvDistM} />
            </div>
          ) : null}
          <WeatherPanel slot={mapData.weather} points={route.points} currentDistM={cctvDistM} />
        </div>
      );
    }
    if (panelId === 'chat') {
      return (
        <div className="id-chat-panel">
          {resolvedChat}
          {resolvedComposer}
        </div>
      );
    }
    return null;
  };

  const tabs: IntelTabItem[] = INTEL_MOBILE_TAB_ORDER.spectator.map((id) => ({
    id,
    label: INTEL_PANEL_LABELS[id].shortTab,
    badge: panelMeta[id].badge,
    tone: panelMeta[id].tone,
  }));

  const warRoomLeftSecondaryTabs: WarRoomPaneTab[] = [
    {
      id: 'roadAlerts',
      label: INTEL_PANEL_LABELS.roadAlerts.title,
      badge: panelMeta.roadAlerts.badge,
      tone: panelMeta.roadAlerts.tone,
    },
    {
      id: 'traffic',
      label: '即時車流',
      badge: panelMeta.traffic.badge,
      tone: panelMeta.traffic.tone,
    },
  ];
  const warRoomChatMaxPx = Math.min(
    WAR_ROOM_CHAT_HEIGHT_MAX_PX,
    Math.max(WAR_ROOM_CHAT_HEIGHT_MIN_PX, Math.floor(viewportHeight * WAR_ROOM_CHAT_MAX_VIEWPORT_RATIO)),
  );
  const clampedWarRoomChatHeight = clampWarRoomChatHeight(warRoomChatHeight, viewportHeight);
  const latestChatMessage = displayedMessages.length > 0 ? displayedMessages[displayedMessages.length - 1]! : null;
  const latestChatPreview = latestChatMessage ? (
    <>
      <ChatSenderBadge message={latestChatMessage} riderColors={riderColors} />
      <strong>{latestChatMessage.nickname}：</strong>
      <span className="id-war-chat-preview-text">{latestChatMessage.text}</span>
    </>
  ) : (
    <span className="sp-muted">{replay ? '這個時間點還沒有訊息' : '還沒有聊天訊息'}</span>
  );

  return (
    <IntelDashboardShell
      rootRef={rootRef}
      rootClassName="sp-root sp-dashboard-root"
      dataAttrs={{
        'data-status': status,
        'data-layout': layout,
        'data-compact': compactLandscape ? 'true' : undefined,
        'data-keyboard-open': compactLandscape && keyboardOpen && replay === null ? 'true' : undefined,
      }}
      layoutMode={layoutMode}
      externalDragging={warRoomChatDragging}
      warRoom={{
        rightToolbarTitle: '戰情情報',
        leftContent: (
          <>
            <WarRoomPane
              panelId="ranking"
              role="primary"
              title={panelMeta.ranking.title}
              tone={panelMeta.ranking.tone}
              badge={panelMeta.ranking.badge}
              collapsed={collapsedPanels.has('ranking')}
              onToggleCollapsed={() => handleTogglePanel('ranking')}
            >
              {renderPanelBody('ranking')}
            </WarRoomPane>
            <WarRoomPane
              panelId={warRoomLeftSecondaryTab}
              role="secondary"
              title="道路情報"
              tabs={warRoomLeftSecondaryTabs}
              activeTabId={warRoomLeftSecondaryTab}
              onSelectTab={(id) => {
                if (id === 'roadAlerts' || id === 'traffic') setWarRoomLeftSecondaryTab(id);
              }}
              collapsed={warRoomLeftSecondaryCollapsed}
              onToggleCollapsed={() => setWarRoomLeftSecondaryCollapsed((v) => !v)}
            >
              {renderPanelBody(warRoomLeftSecondaryTab)}
            </WarRoomPane>
          </>
        ),
        rightContent: (
          <>
            <WarRoomPane
              panelId="cctv"
              role="primary"
              title={panelMeta.cctv.title}
              tone={panelMeta.cctv.tone}
              badge={panelMeta.cctv.badge}
              collapsed={collapsedPanels.has('cctv')}
              onToggleCollapsed={() => handleTogglePanel('cctv')}
            >
              {renderPanelBody('cctv')}
            </WarRoomPane>
            <WarRoomPane
              panelId="weather"
              role="secondary"
              title={panelMeta.weather.title}
              tone={panelMeta.weather.tone}
              badge={panelMeta.weather.badge}
              collapsed={collapsedPanels.has('weather')}
              onToggleCollapsed={() => handleTogglePanel('weather')}
            >
              {renderPanelBody('weather')}
            </WarRoomPane>
          </>
        ),
        chatDock: (
          <WarRoomChatDock
            heightPx={clampedWarRoomChatHeight}
            minPx={WAR_ROOM_CHAT_HEIGHT_MIN_PX}
            maxPx={warRoomChatMaxPx}
            stepPx={WAR_ROOM_CHAT_HEIGHT_KEY_STEP_PX}
            collapsed={warRoomChatCollapsed}
            onToggleCollapsed={() => {
              setWarRoomChatCollapsed((prev) => {
                const next = !prev;
                saveWarRoomChatCollapsed(next);
                return next;
              });
            }}
            onChangeHeight={setWarRoomChatHeight}
            onCommitHeight={(h) => saveWarRoomChatHeight(h)}
            onDraggingChange={setWarRoomChatDragging}
            tone={panelMeta.chat.tone}
            badge={displayedMessages.length > 0 ? `${displayedMessages.length} 則` : null}
            unreadCount={chatUnreadCount}
            flashActive={chatFlashActive}
            latestPreview={latestChatPreview}
            messages={resolvedChat}
            composer={resolvedComposer}
          />
        ),
      }}
      mobileChatQuickOpen={{
        unreadCount: chatUnreadCount,
        messageCount: displayedMessages.length,
        flashActive: chatFlashActive,
        onOpenChat: () => {
          setActiveMobileTab('chat');
          updateStackedSplit('half');
        },
      }}
      sidebarTitle="觀戰情報欄"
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
      mobileSpectator={mobile}
      compactQuarter={quarterCompact}
      stackedSplit={stackedSplit}
      onChangeStackedSplit={updateStackedSplit}
      stackedRatio={stackedRatio}
      onChangeStackedRatio={updateStackedRatio}
      activeMobileTab={activeMobileTab}
      onChangeMobileTab={setActiveMobileTab}
      tabs={tabs}
      mapStage={
        <>
          <div className="sp-viewer-host">
            <Suspense fallback={<div className="ge-center ge-muted">載入 3D 檢視器…</div>}>
              <GodEyeViewer
                config={config}
                route={route}
                riders={riders}
                supportVehicles={ended || replay ? undefined : snapshot?.supportVehicles}
                riderTrails={viewerTrails}
                spectatorMarkers={{ focusedId: selectedRiderId, onPick: handlePickRider, compact: mobile }}
                followIds={followIds}
                tracking={!free}
                smoothRetarget={target.smoothRetarget}
                orbit={orbit}
                jumpKey={replay?.jumpKey}
                followOptions={followOptions}
                bounds={REGION_BOUNDS[event.region]}
                onTrackingChange={(t) => {
                  if (!t) setMode({ kind: 'free' });
                }}
                mapData={viewerMapData}
                traffic={traffic}
                showTraffic={layers.traffic}
                layerChoice={mapLayer}
                controlRef={viewerCtlRef}
              />
            </Suspense>
          </div>
          <BroadcastTitleBar
            event={event}
            status={status}
            now={now}
            distanceInfo={titleDistance}
            isFreeMode={isFreeMode}
            replayElapsedMs={replayElapsedMs}
            link={link}
          />
          {showHomeHint ? (
            <div className="sp-a2hs-hint" role="note">
              <span>加入主畫面可隱藏網址列</span>
              <button
                type="button"
                className="sp-a2hs-close"
                aria-label="關閉主畫面提示"
                onClick={handleDismissHint}
              >
                ✕
              </button>
            </div>
          ) : null}
          <div className="sp-camera-ranking">
            <div className="sp-cam" role="status" aria-live="polite">
              {free ? (
                <Button variant="primary" className="sp-resume" onClick={() => setMode({ kind: 'auto' })}>
                  回到自動導播
                </Button>
              ) : target.followIds.length === 0 && mode.kind === 'auto' && !orbit ? null : (
                <span className="sp-cam-pill" data-kind={mode.kind}>
                  {target.caption}
                  {mode.kind !== 'auto' ? (
                    <button type="button" className="sp-cam-auto" onClick={() => setMode({ kind: 'auto' })}>
                      自動導播
                    </button>
                  ) : null}
                </span>
              )}
            </div>
            {stackedRatio === null && showMobileRanking(mobile, stackedSplit) && board.total > 0 && (
              <MobileRanking board={board} selectedRiderId={selectedRiderId} onPick={handlePickRider} />
            )}
          </div>
          {status === 'ended' && !replay ? (
            <div className="ge-panel sp-ended" role="status">
              <strong>約騎已結束</strong>
              <span>位置分享已停止，光點停在最後的位置。</span>
              <div className="sp-ended-actions">
                {replayCtl.range ? (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      setMode({ kind: 'auto' });
                      replayCtl.start();
                    }}
                  >
                    重播約騎
                  </Button>
                ) : null}
                <Link
                  href={
                    isHostAccess
                      ? `/host/events/${encodeURIComponent(event.id)}/recap`
                      : `/watch/${encodeURIComponent(spectatorToken!)}/recap`
                  }
                  className="ui-btn ui-btn-sm"
                >
                  看回顧
                </Link>
                {isHostAccess ? (
                  <Link href="/host/ride-log" className="ui-btn ui-btn-sm ui-btn-ghost">
                    回騎乘紀錄
                  </Link>
                ) : null}
              </div>
              {!replayCtl.range ? (
                <span className="sp-muted">這個瀏覽器沒有記錄到騎乘過程，無法重播。</span>
              ) : null}
            </div>
          ) : null}
          {status === 'scheduled' ? (
            <div className="ge-panel sp-ended" role="status">
              <strong>約騎尚未開始</strong>
              <span>
                {formatEventTime(event.startsAt, event.endsAt)} 出發，還有 {formatCountdown(event.startsAt - now)}。可以先看路線。
              </span>
            </div>
          ) : null}
          {routeError ? <p className="ge-panel sp-route-error">路線載入失敗：{routeError}</p> : null}
          <MechanicalAlertBanner
            message={mechanicalAlert}
            onFocusRider={handleFocusRider}
            onDismiss={() => setMechanicalAlert(null)}
          />
          <DanmakuLayer
            items={danmaku.items}
            reducedMotion={danmaku.reducedMotion}
            riderColors={riderColors}
          />
          <div className="sp-map-overlays">
            <div className="sp-map-top-tools">
              <IntelLayerPopover
                layers={layers}
                onToggleLayer={toggleLayer}
                counts={spectatorLayerCounts}
                trailsAvailable
                routeLayersAvailable={route !== null}
                trafficAvailable={hasTrafficData}
                roadAlertsCount={drawableAlertCount}
                mapData={mapData}
                label={route ? '沿線圖層' : '圖層'}
              />
              {route ? (
                <Link
                  href={
                    isHostAccess && event.routeId
                      ? `/routes/${encodeURIComponent(event.routeId)}/preview`
                      : `/watch/${encodeURIComponent(spectatorToken ?? '')}/preview`
                  }
                  className="sp-tool-pill sp-preview-link"
                >
                  路線預覽
                </Link>
              ) : null}
            </div>
            <TrafficOverlay
              traffic={traffic}
              enabled={layers.traffic}
              roadAlerts={roadAlertsSlot.data}
              roadAlertsEnabled={layers.roadAlerts}
              drawableAlertCount={drawableAlertCount}
              legendButtonOnly
              className="sp-traffic-hud"
            />
            <div className="sp-map-right-tools">
              <button
                type="button"
                className="ge-panel sp-show-all-btn"
                aria-pressed={mode.kind === 'all'}
                disabled={riders.length === 0}
                onClick={() => setMode((m) => toggleAll(m))}
                title={mode.kind === 'all' ? '回到自動導播' : '鏡頭框住全部車手'}
              >
                看全部
              </button>
              <MapControls
                config={config}
                choice={mapLayer}
                onSelectLayer={handleSelectMapLayer}
                showModeLabel
                compactModeLabel={mobile || compactLandscape}
                hint={showMapHint(mobile, storedMapLayer, mapHintDismissed)
                  ? (config.googleMapsApiKey ? '可以打開 3D 實景圖層' : '可以切換到 3D 地圖')
                  : undefined}
                onDismissHint={dismissMapHint}
                onZoomIn={() => viewerCtlRef.current?.zoomIn()}
                onZoomOut={() => viewerCtlRef.current?.zoomOut()}
              />
            </div>
            {replay && replayCtl.range ? (
              <ReplayBar
                range={replayCtl.range}
                state={replay}
                onChange={(s) => replayCtl.setReplay(s)}
                onExit={() => {
                  replayCtl.stop();
                  setMode({ kind: 'auto' });
                }}
              />
            ) : null}
            <BroadcastBottomBar
              route={route}
              snapshot={snapshot}
              focusedRiderId={selectedRiderId}
              selectedGroup={selectedGroup}
              onPickRider={handlePickRider}
              onPickGroup={(g) => setMode((m) => toggleGroup(m, g))}
            />
          </div>
          {celebrate === 'playing' ? <Celebration onDone={() => setCelebrate('done')} /> : null}
        </>
      }
      sidebarContent={INTEL_PANEL_ORDER.spectator.map((panelId) => {
        const meta = panelMeta[panelId];
        return (
          <IntelPanelCard
            key={panelId}
            panelId={panelId}
            title={meta.title}
            tone={meta.tone}
            badge={meta.badge}
            updatedAtLabel={meta.updatedAtLabel ?? null}
            collapsed={collapsedPanels.has(panelId)}
            onToggleCollapsed={() => handleTogglePanel(panelId)}
            resizableHeight={
              panelId === 'chat'
                ? {
                    heightPx: chatPanelHeight,
                    minPx: INTEL_CHAT_HEIGHT_MIN_PX,
                    maxPx: INTEL_CHAT_HEIGHT_MAX_PX,
                    stepPx: INTEL_CHAT_HEIGHT_KEY_STEP_PX,
                    onChange: setChatPanelHeight,
                    onCommit: (h) => saveChatPanelHeight(h),
                  }
                : undefined
            }
          >
            {renderPanelBody(panelId)}
          </IntelPanelCard>
        );
      })}
      mobileTabContent={renderPanelBody(activeMobileTab)}
    />
  );
}
