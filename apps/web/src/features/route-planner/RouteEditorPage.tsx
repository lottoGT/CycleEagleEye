/**
 * 2D 路線編輯器：/routes/new 與 /routes/:routeId/edit。
 * 每次修改圖釘都先向伺服器規劃，成功才進入歷史；失敗就保留上一條成功的路線並說明哪一段失敗。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  API,
  ROUTE_MARKERS_MAX,
  ROUTING_PROFILE_LABELS,
  RoutingProfile,
  pointAtDistance,
  type DetectedClimb,
  type FavoritePoi,
  type LatLng,
  type LegFailure,
  type PlaceResult,
  type ResolveMapLinkResponse,
  type Route,
  type RouteMarker,
  type RouteMarkerKind,
  type RoutePoint,
  type SignalRouteCandidate,
  type Waypoint,
} from '@cgel/shared';
import { Link, navigate, useParams } from '../../router.js';
import { Button, confirmDialog, Field, Notice, promptDialog, Select, Spinner, TextInput, toast } from '../../ui/index.js';
import { favoritesApi, type MapDataScope, type RoadAlertsScope } from '../map-data/api.js';
import { FavoriteDialog, type FavoriteDraft } from '../map-data/FavoriteDialog.js';
import { FavoritesSection } from '../map-data/FavoritesSection.js';
import { LayerToggles } from '../map-data/LayerToggles.js';
import { mergeEditorFavorites } from '../map-data/logic.js';
import { useLayerCounts } from '../map-data/MapDataDock.js';
import { loadLayers, saveLayers, type LayerKey, type Layers } from '../map-data/present.js';
import { RoadAlertsPanel } from '../map-data/RoadAlertsPanel.js';
import { sliceRouteByDistM } from '../map-data/roadAlerts.js';
import { SourceNotes } from '../map-data/SourceNotes.js';
import { useMapData } from '../map-data/useMapData.js';
import { useRoadAlerts } from '../map-data/useRoadAlerts.js';
import { WeatherPanel } from '../map-data/WeatherPanel.js';
import { WeatherStrip } from '../map-data/WeatherStrip.js';
import '../map-data/mapData.css';
import { isRecapVideoVisible, useRecapVideoFlag } from '../recap/video/index.js';
import { ApiRequestError, routesApi } from './api.js';
import { BrouterNotice } from './BrouterNotice.js';
import { ClimbDetectPanel } from './ClimbDetectPanel.js';
import { buildClimbMarkerInputs, snapPointToRoute, type ClimbCandidate } from './climbUi.js';
import { ElevationChart } from './ElevationChart.js';
import { formatKm, formatM, SOURCE_LABELS } from './format.js';
import {
  addMarker,
  addMarkers,
  addPin,
  initHistory,
  insertPin,
  markerDisplayNames,
  moveMarker,
  movePin,
  pinLabel,
  projectMarkers,
  pushHistory,
  redo,
  removeMarker,
  removePin,
  renameMarker,
  reversePins,
  stripMarkerDist,
  undo,
  type EditorSnapshot,
  type History,
  type PinEdit,
} from './history.js';
import { HostRequired } from './HostRequired.js';
import { BASEMAPS, MapView, type BasemapId } from './MapView.js';
import { planFromRoute } from './routeToPlan.js';
import { SignalComparison } from './SignalComparison.js';
import './planner.css';

interface PlanError {
  code: string;
  message: string;
  failedLegs: LegFailure[];
  /** 失敗時嘗試的圖釘，用來在地圖上標出不在目前路線上的那幾根 */
  edit: PinEdit;
  profile: RoutingProfile;
}

type LoadState = { kind: 'loading' } | { kind: 'unauthorized' } | { kind: 'missing'; message: string } | { kind: 'ready' };

const EMPTY: EditorSnapshot = { waypoints: [], profile: 'fastbike', plan: null, markers: [] };
const sameSnapshot = (a: Pick<EditorSnapshot, 'waypoints' | 'profile'>, b: Pick<EditorSnapshot, 'waypoints' | 'profile'>) =>
  a.profile === b.profile && JSON.stringify(a.waypoints) === JSON.stringify(b.waypoints);
const sameMarkers = (a: readonly RouteMarker[] | undefined, b: readonly RouteMarker[] | undefined) =>
  JSON.stringify(stripMarkerDist(a ?? [])) === JSON.stringify(stripMarkerDist(b ?? []));
const newMarkerId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `mk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const BASEMAP_KEY = 'cgel.routePlanner.basemap';
const LAYERS_KEY = 'cgel.mapData.layers.2d';

export default function RouteEditorPage() {
  const { routeId } = useParams<{ routeId?: string }>();
  const [load, setLoad] = useState<LoadState>(routeId ? { kind: 'loading' } : { kind: 'ready' });
  const [saved, setSaved] = useState<Route | null>(null);
  const [name, setName] = useState('');
  const [history, setHistory] = useState<History>(() => initHistory(EMPTY));
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [planError, setPlanError] = useState<PlanError | null>(null);
  const [freshLegs, setFreshLegs] = useState<number[]>([]);
  const [hoverPoint, setHoverPoint] = useState<RoutePoint | null>(null);
  const [basemap, setBasemap] = useState<BasemapId>(() => {
    const v = localStorage.getItem(BASEMAP_KEY);
    return v === 'osm' || v === 'topo' || v === 'cyclosm' ? v : 'cyclosm';
  });
  const [myLocation, setMyLocation] = useState<(LatLng & { accuracyM: number }) | null>(null);
  const [locating, setLocating] = useState(false);
  const [fitKey, setFitKey] = useState(0);
  const [focus, setFocus] = useState<{ lat: number; lng: number; zoom?: number; key: number } | null>(null);
  const [focusBounds, setFocusBounds] = useState<{ points: LatLng[]; key: number } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sideBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (planError?.code !== 'engine_offline' && planError?.code !== 'engine_downloading') return;
    setSheetOpen(true);
    sideBody.current?.scrollTo({ top: 0 });
  }, [planError]);
  const centerRef = useRef<LatLng | null>(null);

  const [layers, setLayers] = useState<Layers>(() => loadLayers(LAYERS_KEY));
  const [favorites, setFavorites] = useState<FavoritePoi[]>([]);
  const [favoritesLoading, setFavoritesLoading] = useState(false);
  const [addingFavorite, setAddingFavorite] = useState(false);
  const [favoriteDraft, setFavoriteDraft] = useState<FavoriteDraft | null>(null);
  const [savingFavorite, setSavingFavorite] = useState(false);
  const [addingMarkerKind, setAddingMarkerKind] = useState<RouteMarkerKind | null>(null);
  const [climbPanelOpen, setClimbPanelOpen] = useState(false);
  const [hoveredClimb, setHoveredClimb] = useState<DetectedClimb | null>(null);
  const [renamingMarker, setRenamingMarker] = useState<{ id: string; kind: RouteMarkerKind; name: string; defaultLabel: string } | null>(null);
  const [showRoadAlertsOnMap, setShowRoadAlertsOnMap] = useState(true);
  const [highlightedAlertId, setHighlightedAlertId] = useState<string | null>(null);
  const recapVideoVisible = isRecapVideoVisible(useRecapVideoFlag());

  const present = history.present;
  const rawMarkers = present.markers ?? [];
  const readOnly = saved != null && saved.source !== 'planned';
  const waypointsDirty = saved
    ? !readOnly && !sameSnapshot(present, { waypoints: saved.waypoints, profile: saved.profile ?? 'fastbike' })
    : present.waypoints.length > 0;
  const markersDirty = saved ? !sameMarkers(rawMarkers, saved.markers) : rawMarkers.length > 0;
  const dirty = waypointsDirty || markersDirty;

  // ───────────── 載入 ─────────────
  useEffect(() => {
    document.title = '路線編輯 · CycleEagleEye';
    setPlanError(null);
    if (!routeId) {
      // 新路線：確認有主辦人身分
      routesApi.list().catch((err) => {
        if (err instanceof ApiRequestError && err.unauthorized) setLoad({ kind: 'unauthorized' });
      });
      return;
    }
    let cancelled = false;
    setLoad({ kind: 'loading' });
    routesApi
      .get(routeId)
      .then((route) => {
        if (cancelled) return;
        setSaved(route);
        setName(route.name);
        setHistory(
          initHistory({
            waypoints: route.waypoints,
            profile: route.profile ?? 'fastbike',
            plan: route.points.length >= 2 ? planFromRoute(route) : null,
            markers: route.markers ?? [],
          }),
        );
        setLoad({ kind: 'ready' });
        setFitKey((k) => k + 1);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiRequestError && err.unauthorized) setLoad({ kind: 'unauthorized' });
        else setLoad({ kind: 'missing', message: (err as Error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [routeId]);

  // 有未儲存的修改時，關閉分頁要確認
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  // 載入主辦人的熱門補給點（全站共用）
  const reloadFavorites = useCallback(async () => {
    setFavoritesLoading(true);
    try {
      setFavorites(await favoritesApi.list());
    } catch (err) {
      if (err instanceof ApiRequestError && err.unauthorized) setLoad({ kind: 'unauthorized' });
    } finally {
      setFavoritesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (load.kind === 'ready') void reloadFavorites();
  }, [load.kind, reloadFavorites]);

  // Esc 取消點地圖新增熱門補給點或站點
  useEffect(() => {
    if (!addingFavorite && !addingMarkerKind) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAddingFavorite(false);
        setAddingMarkerKind(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addingFavorite, addingMarkerKind]);

  // 新算出的路段加亮一下就恢復
  useEffect(() => {
    if (freshLegs.length === 0) return;
    const t = setTimeout(() => setFreshLegs([]), 1600);
    return () => clearTimeout(t);
  }, [freshLegs]);

  // ───────────── 規劃 ─────────────
  const busyRef = useRef(false);
  const commit = useCallback(
    async (edit: PinEdit, profile = history.present.profile): Promise<boolean> => {
      if (busyRef.current) return false;
      if (edit.waypoints.length < 2) {
        setPlanError(null);
        setHistory((h) => pushHistory(h, { waypoints: edit.waypoints, profile, plan: null, markers: h.present.markers ?? [] }));
        return true;
      }
      busyRef.current = true;
      setBusy(true);
      setPlanError(null);
      try {
        const plan = await routesApi.plan(edit.waypoints, profile);
        setHistory((h) => pushHistory(h, { waypoints: edit.waypoints, profile, plan, markers: h.present.markers ?? [] }));
        setFreshLegs(plan.legs.filter((l) => l.fresh).map((l) => l.index));
        return true;
      } catch (err) {
        if (err instanceof ApiRequestError && err.unauthorized) {
          setLoad({ kind: 'unauthorized' });
        } else if (err instanceof ApiRequestError) {
          setPlanError({ code: err.code, message: err.message, failedLegs: err.failedLegs, edit, profile });
        } else {
          setPlanError({ code: 'unknown', message: String(err), failedLegs: [], edit, profile });
        }
        return false;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [history.present.profile],
  );

  const retryPlan = useCallback(() => {
    if (planError) void commit(planError.edit, planError.profile);
  }, [commit, planError]);

  const wps = present.waypoints;
  const [candidates, setCandidates] = useState<SignalRouteCandidate[] | null>(null);
  const [selected, setSelected] = useState(0);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const comparisonRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setCandidates(null);
    setCompareError(null);
    setComparing(false);
    return () => comparisonRequest.current?.abort();
  }, [present.plan, routeId]);

  async function compareSignals() {
    comparisonRequest.current?.abort();
    const controller = new AbortController();
    comparisonRequest.current = controller;
    setComparing(true);
    setCompareError(null);
    try {
      const result = await routesApi.compareSignals(wps, controller.signal);
      if (controller.signal.aborted) return;
      setCandidates(result.candidates);
      setSelected(result.candidates.length > 1 ? 1 : 0);
      setFitKey(k => k + 1);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiRequestError && err.unauthorized) setLoad({ kind: 'unauthorized' });
      else setCompareError((err as Error).message);
    } finally {
      if (!controller.signal.aborted) setComparing(false);
    }
  }

  function applyCandidate() {
    const plan = candidates?.[selected]?.plan;
    if (!plan || busyRef.current || saving) return;
    setHistory(h => pushHistory(h, { ...h.present, profile: plan.profile, waypoints: plan.waypoints, plan }));
    setPlanError(null);
    setFreshLegs([]);
    setCandidates(null);
  }

  const onMapClick = useCallback(
    (p: LatLng) => {
      if (readOnly) return;
      if (busyRef.current) {
        toast('路線計算中，請稍候');
        return;
      }
      void commit(addPin(wps, p));
    },
    [commit, wps, readOnly],
  );
  const onPinMove = useCallback((i: number, p: LatLng) => void commit(movePin(wps, i, p)), [commit, wps]);
  const onPinRemove = useCallback((i: number) => void commit(removePin(wps, i)), [commit, wps]);
  const onLegClick = useCallback((leg: number, p: LatLng) => void commit(insertPin(wps, leg, p)), [commit, wps]);
  const onCenterChange = useCallback((p: LatLng) => {
    centerRef.current = p;
  }, []);

  // ───────────── 登山王／衝刺站點操作 ─────────────
  const projectedMarkers = useMemo(() => projectMarkers(present.plan?.points ?? [], rawMarkers), [present.plan, rawMarkers]);
  const markerNames = useMemo(() => markerDisplayNames(projectedMarkers), [projectedMarkers]);
  const atMarkerLimit = projectedMarkers.length >= ROUTE_MARKERS_MAX;

  const toggleAddMarker = useCallback((kind: RouteMarkerKind) => {
    setAddingFavorite(false);
    setClimbPanelOpen(false);
    setAddingMarkerKind((cur) => (cur === kind ? null : kind));
    setSheetOpen(false);
  }, []);

  const handleToggleClimbPanel = useCallback(() => {
    setAddingFavorite(false);
    if (addingMarkerKind === 'kom') {
      setAddingMarkerKind(null);
      return;
    }
    setAddingMarkerKind(null);
    setClimbPanelOpen((v) => !v);
  }, [addingMarkerKind]);

  const handleAddClimbMarkers = useCallback((selected: ClimbCandidate[]) => {
    const curCount = (history.present.markers ?? []).length;
    const inputs = buildClimbMarkerInputs(history.present.markers ?? [], selected, newMarkerId);
    if (inputs.length === 0) {
      toast(`已達每條路線最多 ${ROUTE_MARKERS_MAX} 個站點上限`, 'error');
      return;
    }
    setHistory((h) => {
      const cur = h.present.markers ?? [];
      const batch = buildClimbMarkerInputs(cur, selected, newMarkerId);
      if (batch.length === 0) return h;
      return pushHistory(h, { ...h.present, markers: addMarkers(cur, batch) });
    });
    setClimbPanelOpen(false);
    setHoveredClimb(null);
    const addedCount = Math.min(inputs.length, Math.max(0, ROUTE_MARKERS_MAX - curCount));
    toast(`已加入 ${addedCount} 個登山王站點`, 'ok');
  }, [history.present.markers]);

  const handleAddMarkerAt = useCallback(
    (pos: LatLng) => {
      if (!addingMarkerKind) return;
      if ((history.present.markers ?? []).length >= ROUTE_MARKERS_MAX) {
        toast(`每條路線最多 ${ROUTE_MARKERS_MAX} 個站點`, 'error');
        setAddingMarkerKind(null);
        return;
      }
      const id = newMarkerId();
      setHistory((h) => {
        const cur = h.present.markers ?? [];
        if (cur.length >= ROUTE_MARKERS_MAX) return h;
        return pushHistory(h, { ...h.present, markers: addMarker(cur, addingMarkerKind, pos, id) });
      });
      setAddingMarkerKind(null);
    },
    [addingMarkerKind, history.present.markers],
  );

  const handleMarkerMove = useCallback((id: string, pos: LatLng) => {
    setHistory((h) => {
      const pts = h.present.plan?.points;
      const snapped = pts && pts.length >= 2 ? snapPointToRoute(pts, pos) : null;
      return pushHistory(h, { ...h.present, markers: moveMarker(h.present.markers ?? [], id, snapped ?? pos) });
    });
  }, []);

  const openMarkerRename = useCallback(
    (id: string) => {
      const target = projectedMarkers.find((m) => m.id === id);
      if (!target) return;
      const withoutCustom = markerDisplayNames(projectedMarkers.map((m) => (m.id === id ? { ...m, name: '' } : m)));
      setRenamingMarker({
        id: target.id,
        kind: target.kind,
        name: target.name,
        defaultLabel: withoutCustom.get(target.id) ?? (target.kind === 'kom' ? '登山王 1' : '衝刺 1'),
      });
    },
    [projectedMarkers],
  );

  const handleMarkerRenameSubmit = useCallback(
    (nextName: string) => {
      if (!renamingMarker) return;
      const targetId = renamingMarker.id;
      setHistory((h) => pushHistory(h, { ...h.present, markers: renameMarker(h.present.markers ?? [], targetId, nextName) }));
      setRenamingMarker(null);
    },
    [renamingMarker],
  );

  const handleMarkerRemove = useCallback((id: string) => {
    setHistory((h) => pushHistory(h, { ...h.present, markers: removeMarker(h.present.markers ?? [], id) }));
  }, []);

  const doUndo = useCallback(() => {
    if (busyRef.current) return;
    setPlanError(null);
    setHistory(undo);
  }, []);
  const doRedo = useCallback(() => {
    if (busyRef.current) return;
    setPlanError(null);
    setHistory(redo);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        doUndo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        doRedo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doUndo, doRedo]);

  const changeProfile = (profile: RoutingProfile) => {
    if (profile === present.profile) return;
    // 換模式要整條重算
    void commit({ waypoints: wps, affectedLegs: wps.slice(1).map((_, i) => i) }, profile);
  };

  const clearAll = async () => {
    const ok = await confirmDialog({
      title: '清空路線',
      message: '會移除所有圖釘與路線。之後可以用「復原」找回來。',
      confirmLabel: '清空',
      danger: true,
    });
    if (ok) void commit({ waypoints: [], affectedLegs: [] });
  };

  const applyDirections = async (places: PlaceResult[]): Promise<boolean> => {
    if (busyRef.current) return false;
    if (wps.length > 0) {
      const ok = await confirmDialog({
        title: '建立路線',
        message: `會取代目前的 ${wps.length} 根圖釘，可以按復原還原`,
        confirmLabel: '確定',
      });
      if (!ok) return false;
    }
    const waypoints: Waypoint[] = places.map((p) => ({
      lat: Math.round(p.lat * 1e6) / 1e6,
      lng: Math.round(p.lng * 1e6) / 1e6,
      ...(p.name ? { name: p.name } : {}),
    }));
    const ok = await commit({ waypoints, affectedLegs: waypoints.slice(1).map((_, i) => i) });
    if (ok) {
      setFitKey((k) => k + 1);
    } else if (waypoints[0]) {
      setFocus({ lat: waypoints[0].lat, lng: waypoints[0].lng, zoom: 11, key: Date.now() });
    }
    return ok;
  };

  const locate = () => {
    if (!('geolocation' in navigator)) {
      toast('這個瀏覽器不支援定位', 'error');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracyM: pos.coords.accuracy };
        setMyLocation(p);
        setFocus({ lat: p.lat, lng: p.lng, zoom: 15, key: Date.now() });
      },
      (err) => {
        setLocating(false);
        toast(err.code === err.PERMISSION_DENIED ? '沒有定位權限，請在瀏覽器設定允許' : '無法取得目前位置', 'error');
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  };

  // ───────────── 儲存 ─────────────
  const save = async () => {
    if (!readOnly && (wps.length < 2 || !present.plan)) return;
    if (readOnly && !saved) return;
    const cleanMarkers = stripMarkerDist(rawMarkers);
    setSaving(true);
    try {
      if (!saved) {
        const n = await promptDialog({
          title: '儲存路線',
          label: '路線名稱',
          value: name || defaultName(wps),
          maxLength: 80,
          confirmLabel: '儲存',
        });
        if (!n) return;
        let route = await routesApi.create({ name: n, profile: present.profile, waypoints: wps });
        if (cleanMarkers.length > 0) {
          route = await routesApi.update(route.id, { markers: cleanMarkers });
        }
        setSaved(route);
        setName(route.name);
        toast('已儲存', 'ok');
        navigate(`/routes/${route.id}/edit`, { replace: true });
      } else if (readOnly) {
        const route = await routesApi.update(saved.id, { markers: cleanMarkers });
        setSaved(route);
        toast('已儲存', 'ok');
      } else {
        const route = await routesApi.update(saved.id, {
          ...(waypointsDirty ? { profile: present.profile, waypoints: wps } : {}),
          ...(markersDirty ? { markers: cleanMarkers } : {}),
        });
        setSaved(route);
        toast('已儲存', 'ok');
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.unauthorized) setLoad({ kind: 'unauthorized' });
      else toast(`儲存失敗：${(err as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const rename = async () => {
    const n = await promptDialog({ title: '重新命名', label: '路線名稱', value: name, maxLength: 80, confirmLabel: '確定' });
    if (!n || n === name) return;
    if (!saved) {
      setName(n);
      return;
    }
    try {
      const route = await routesApi.update(saved.id, { name: n });
      setSaved(route);
      setName(route.name);
      toast('已重新命名', 'ok');
    } catch (err) {
      toast(`重新命名失敗：${(err as Error).message}`, 'error');
    }
  };

  // ───────────── 衍生資料 ─────────────
  const failedPins = useMemo(() => {
    if (!planError) return [];
    const key = (w: LatLng) => `${w.lat},${w.lng}`;
    const current = new Set(wps.map(key));
    return planError.edit.waypoints.filter((w) => !current.has(key(w)));
  }, [planError, wps]);

  if (load.kind === 'unauthorized') return <HostRequired />;
  if (load.kind === 'missing') {
    return (
      <main className="rp-gate">
        <Notice tone="error" title="無法開啟這條路線">
          <p>{load.message}</p>
        </Notice>
        <Link href="/routes" className="ui-btn">
          回路線列表
        </Link>
      </main>
    );
  }

  const plan = present.plan;
  const title = name || (saved ? saved.name : '新路線');

  const mapScope = useMemo<MapDataScope | null>(() => {
    if (load.kind !== 'ready') return null;
    if (saved && !waypointsDirty) return { kind: 'route', routeId: saved.id };
    if (plan && plan.points.length >= 2) return { kind: 'draft', points: plan.points };
    return null;
  }, [load.kind, saved, waypointsDirty, plan]);
  const mapData = useMapData(mapScope);
  const layerCounts = useLayerCounts(mapData);
  const alertsScope = useMemo<RoadAlertsScope | null>(() => {
    if (load.kind !== 'ready') return null;
    if (saved && !waypointsDirty) return { kind: 'route', routeId: saved.id };
    if (plan && plan.points.length >= 2) return { kind: 'draft', points: plan.points };
    return null;
  }, [load.kind, saved, waypointsDirty, plan]);
  const roadAlerts = useRoadAlerts(alertsScope);

  const toggleLayer = useCallback((key: LayerKey) => {
    setLayers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveLayers(LAYERS_KEY, next);
      return next;
    });
  }, []);

  const editorFavorites = useMemo(
    () => mergeEditorFavorites(favorites, mapData.pois.data?.pois ?? []),
    [favorites, mapData.pois.data],
  );

  const openEditFavorite = useCallback((fav: FavoritePoi) => {
    setFavoriteDraft({ id: fav.id, lat: fav.lat, lng: fav.lng, name: fav.name, note: fav.note ?? '' });
  }, []);

  const handleDeleteFavorite = useCallback(
    async (fav: FavoritePoi) => {
      const ok = await confirmDialog({
        title: '刪除熱門補給點',
        message: `確定要刪除「${fav.name}」嗎？`,
        confirmLabel: '刪除',
        danger: true,
      });
      if (!ok) return;
      try {
        await favoritesApi.remove(fav.id);
        toast('已刪除熱門補給點', 'ok');
        await reloadFavorites();
        mapData.reload();
      } catch (err) {
        toast(`刪除失敗：${(err as Error).message}`, 'error');
      }
    },
    [reloadFavorites, mapData.reload],
  );

  const handleSubmitFavorite = useCallback(
    async (values: { name: string; note: string | null }) => {
      if (!favoriteDraft) return;
      setSavingFavorite(true);
      try {
        if (favoriteDraft.id) {
          await favoritesApi.update(favoriteDraft.id, values);
          toast('已更新熱門補給點', 'ok');
        } else {
          await favoritesApi.create({ lat: favoriteDraft.lat, lng: favoriteDraft.lng, ...values });
          toast('已新增熱門補給點', 'ok');
          setAddingFavorite(false);
        }
        setFavoriteDraft(null);
        await reloadFavorites();
        mapData.reload();
      } catch (err) {
        toast(`儲存失敗：${(err as Error).message}`, 'error');
      } finally {
        setSavingFavorite(false);
      }
    },
    [favoriteDraft, reloadFavorites, mapData.reload],
  );

  const mapOverlay = useMemo(
    () => ({
      corridorPois: mapData.pois.data?.pois ?? [],
      favorites: editorFavorites,
      cameras: mapData.cctv.data?.cameras ?? [],
      weatherSamples: mapData.weather.data?.samples ?? [],
      roadLabels: mapData.roadLabels.data,
      roadAlerts: roadAlerts.data?.alerts ?? [],
      showRoadAlerts: showRoadAlertsOnMap,
      highlightedAlertId,
      routePoints: plan?.points ?? [],
      layers,
      addingFavorite,
      onAddFavoriteAt: (p: LatLng) => {
        setFavoriteDraft({ lat: p.lat, lng: p.lng, name: '', note: '' });
      },
      onEditFavorite: openEditFavorite,
      onDeleteFavorite: (fav: FavoritePoi) => {
        void handleDeleteFavorite(fav);
      },
    }),
    [
      mapData.pois.data,
      mapData.cctv.data,
      mapData.weather.data,
      mapData.roadLabels.data,
      roadAlerts.data,
      showRoadAlertsOnMap,
      highlightedAlertId,
      editorFavorites,
      plan,
      layers,
      addingFavorite,
      openEditFavorite,
      handleDeleteFavorite,
    ],
  );

  return (
    <div className={`rp-editor${sheetOpen ? ' rp-sheet-open' : ''}`}>
      <div className="rp-map-wrap">
        <MapView
          basemap={basemap}
          waypoints={wps}
          plan={plan}
          candidates={candidates}
          selectedCandidate={selected}
          freshLegs={freshLegs}
          failedPins={failedPins}
          hoverPoint={hoverPoint}
          myLocation={myLocation}
          readOnly={readOnly || load.kind === 'loading'}
          busy={busy}
          fitKey={fitKey}
          focus={focus}
          focusBounds={focusBounds}
          highlightedClimb={hoveredClimb}
          onMapClick={onMapClick}
          onPinMove={onPinMove}
          onPinRemove={onPinRemove}
          onLegClick={onLegClick}
          onCenterChange={onCenterChange}
          markers={projectedMarkers}
          markerNames={markerNames}
          addingMarkerKind={addingMarkerKind}
          onAddMarkerAt={handleAddMarkerAt}
          onMarkerMove={handleMarkerMove}
          onMarkerRename={openMarkerRename}
          onMarkerRemove={handleMarkerRemove}
          mapData={mapOverlay}
        />
        <div className="rp-map-tools">
          <div className="rp-seg" role="radiogroup" aria-label="底圖">
            {(Object.keys(BASEMAPS) as BasemapId[]).map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={basemap === id}
                className={basemap === id ? 'active' : ''}
                onClick={() => {
                  setBasemap(id);
                  localStorage.setItem(BASEMAP_KEY, id);
                }}
              >
                {BASEMAPS[id].label}
              </button>
            ))}
          </div>
          <Button size="sm" className="rp-map-btn" busy={locating} onClick={locate} title="定位到目前位置">
            目前位置
          </Button>
          {plan ? (
            <Button size="sm" className="rp-map-btn" onClick={() => setFitKey((k) => k + 1)} title="顯示整條路線">
              全覽
            </Button>
          ) : null}
        </div>
        {addingMarkerKind ? (
          <div className="rp-map-status" role="status">
            點地圖放置{addingMarkerKind === 'kom' ? '登山王站點' : '衝刺站點'}（Esc 取消）
          </div>
        ) : addingFavorite ? (
          <div className="rp-map-status" role="status">
            點地圖新增熱門補給點（Esc 取消）
          </div>
        ) : busy ? (
          <div className="rp-map-status" role="status">
            <Spinner /> 計算路線中…
          </div>
        ) : !readOnly && load.kind === 'ready' ? (
          <div className="rp-map-status rp-map-hint">
            {wps.length === 0 ? '連點滑鼠兩下放下起點（手機：點兩下）' : '連點滑鼠兩下新增圖釘（手機：點兩下）'}
          </div>
        ) : null}
      </div>

      <aside className="rp-side" aria-label="路線面板">
        <button
          type="button"
          className="rp-sheet-handle"
          aria-expanded={sheetOpen}
          aria-label={sheetOpen ? '收合面板' : '展開面板'}
          onClick={() => setSheetOpen((v) => !v)}
        >
          <span />
        </button>

        <header className="rp-side-head">
          <Link
            href="/routes"
            className="rp-back"
            aria-label="回路線列表"
            onClick={(e) => {
              if (!dirty) return;
              e.preventDefault();
              void confirmDialog({
                title: '離開編輯器',
                message: '有未儲存的修改，離開後會遺失。',
                confirmLabel: '離開',
                danger: true,
              }).then((ok) => ok && navigate('/routes'));
            }}
          >
            ← 路線
          </Link>
          <div className="rp-title-row">
            <h1 title={title}>{title}</h1>
            <Button variant="ghost" size="sm" onClick={() => void rename()}>
              改名
            </Button>
          </div>
          <div className="rp-stats">
            <Stat label="距離" value={plan ? formatKm(plan.distanceM) : '—'} />
            <Stat label="爬升" value={plan ? formatM(plan.ascentM) : '—'} />
            <Stat label="下降" value={plan ? formatM(plan.descentM) : '—'} />
            <Stat label="最高" value={plan ? formatM(plan.maxEleM) : '—'} />
          </div>
          <div className="rp-save-row">
            <Button
              variant="primary"
              busy={saving}
              disabled={
                busy ||
                (readOnly ? !saved || !dirty : wps.length < 2 || !plan || (saved != null && !dirty))
              }
              onClick={() => void save()}
            >
              {saved && !dirty ? '已儲存' : '儲存'}
            </Button>
            {dirty && saved ? <span className="rp-dirty">有未儲存的修改</span> : null}
          </div>
        </header>

        <div className="rp-side-body" ref={sideBody}>
          {load.kind === 'loading' ? (
            <div className="ui-empty">
              <Spinner label="載入中" />
            </div>
          ) : null}

          {planError?.code === 'engine_offline' || planError?.code === 'engine_downloading' ? (
            <BrouterNotice
              message={planError.message}
              hasPlan={Boolean(plan)}
              onRetry={retryPlan}
              onDismiss={() => setPlanError(null)}
            />
          ) : planError ? <PlanErrorNotice error={planError} onDismiss={() => setPlanError(null)} /> : null}

          {readOnly && saved ? (
            <Notice title={`${SOURCE_LABELS[saved.source]} 匯入的路線`}>
              <p>匯入的軌跡沒有圖釘，不能改走法，但可以改名、插設登山王／衝刺站點或匯出。</p>
            </Notice>
          ) : null}

          {!readOnly && load.kind === 'ready' ? (
            <>
              <section className="rp-section">
                <label className="rp-label" htmlFor="rp-profile">
                  模式
                </label>
                <Select
                  id="rp-profile"
                  value={present.profile}
                  disabled={busy}
                  onChange={(e) => changeProfile(RoutingProfile.parse(e.target.value))}
                >
                  {RoutingProfile.options.filter(p => !p.startsWith('fastbike_fewsignals') || p === present.profile).map((p) => (
                    <option key={p} value={p}>
                      {ROUTING_PROFILE_LABELS[p]}
                    </option>
                  ))}
                </Select>
              </section>

              <SignalComparison candidates={candidates} selected={selected} comparing={comparing} error={compareError}
                disabled={busy || comparing || saving || !plan} onCompare={() => void compareSignals()}
                onSelect={setSelected} onApply={applyCandidate} onClose={() => setCandidates(null)} />

              <PlaceSearch
                disabled={busy}
                centerRef={centerRef}
                onPick={(r) => {
                  setFocus({ lat: r.lat, lng: r.lng, key: Date.now() });
                  // 座標搜尋的結果名稱就是座標本身，不存成圖釘名稱
                  void commit(addPin(wps, r, r.kind === 'coordinate' ? undefined : r.name));
                }}
                onApplyDirections={applyDirections}
                onUnauthorized={() => setLoad({ kind: 'unauthorized' })}
              />

              <div className="rp-toolbar" role="toolbar" aria-label="編輯">
                <Button size="sm" onClick={doUndo} disabled={busy || history.past.length === 0} title="復原（⌘Z）">
                  復原
                </Button>
                <Button size="sm" onClick={doRedo} disabled={busy || history.future.length === 0} title="重做（⇧⌘Z）">
                  重做
                </Button>
                <Button size="sm" onClick={() => void commit(reversePins(wps))} disabled={busy || wps.length < 2}>
                  反轉
                </Button>
                <Button size="sm" variant="danger" onClick={() => void clearAll()} disabled={busy || wps.length === 0}>
                  清空
                </Button>
              </div>
            </>
          ) : null}

          {load.kind === 'ready' ? (
            <section className="rp-section" aria-label="登山王與衝刺站點">
              <div className="rp-marker-head">
                <h2 className="rp-label">
                  登山王／衝刺站點（{projectedMarkers.length}/{ROUTE_MARKERS_MAX}）
                </h2>
                {addingMarkerKind ? (
                  <Button variant="ghost" size="sm" onClick={() => setAddingMarkerKind(null)}>
                    取消插點
                  </Button>
                ) : readOnly && (history.past.length > 0 || history.future.length > 0) ? (
                  <div className="rp-marker-undo">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || history.past.length === 0}
                      onClick={doUndo}
                      title="復原（⌘Z）"
                    >
                      復原
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || history.future.length === 0}
                      onClick={doRedo}
                      title="重做（⇧⌘Z）"
                    >
                      重做
                    </Button>
                  </div>
                ) : null}
              </div>
              <div className="rp-marker-tools">
                <Button
                  size="sm"
                  variant={addingMarkerKind === 'kom' || climbPanelOpen ? 'primary' : 'default'}
                  className={addingMarkerKind === 'kom' || climbPanelOpen ? 'rp-marker-tool-active' : ''}
                  disabled={busy}
                  aria-expanded={climbPanelOpen}
                  onClick={handleToggleClimbPanel}
                >
                  {addingMarkerKind === 'kom' ? '點地圖放登山王…' : '登山王站點'}
                </Button>
                <Button
                  size="sm"
                  variant={addingMarkerKind === 'sprint' ? 'primary' : 'default'}
                  className={addingMarkerKind === 'sprint' ? 'rp-marker-tool-active' : ''}
                  disabled={busy || (atMarkerLimit && addingMarkerKind !== 'sprint')}
                  onClick={() => toggleAddMarker('sprint')}
                >
                  {addingMarkerKind === 'sprint' ? '點地圖放衝刺點…' : '衝刺站點'}
                </Button>
              </div>
              {climbPanelOpen ? (
                <ClimbDetectPanel
                  points={plan?.points ?? []}
                  markers={projectedMarkers}
                  roadLabels={mapData.roadLabels.data}
                  busy={busy}
                  onHoverClimb={setHoveredClimb}
                  onAddSelected={handleAddClimbMarkers}
                  onManualPlace={() => toggleAddMarker('kom')}
                  onClose={() => setClimbPanelOpen(false)}
                />
              ) : null}
              {atMarkerLimit ? (
                <p className="rp-help">已達每條路線最多 {ROUTE_MARKERS_MAX} 個站點上限。</p>
              ) : projectedMarkers.length === 0 ? (
                <p className="rp-help">
                  點上方工具後在地圖上插點，指定{recapVideoVisible ? '回顧與紀念影片' : '回顧'}的登山王、衝刺站點。
                </p>
              ) : null}
              {projectedMarkers.length > 0 ? (
                <ul className="rp-marker-list">
                  {projectedMarkers.map((m) => {
                    const offRoute = m.distM === null || m.distM === undefined;
                    const displayName = markerNames.get(m.id) ?? (m.name || (m.kind === 'kom' ? '登山王' : '衝刺'));
                    return (
                      <li
                        key={m.id}
                        className={`rp-marker-row${offRoute ? ' off-route' : ''}`}
                        data-kind={m.kind}
                        data-off-route={offRoute ? 'true' : 'false'}
                      >
                        <button
                          type="button"
                          className="rp-pin-go"
                          onClick={() => {
                            setFocus({ lat: m.lat, lng: m.lng, zoom: 15, key: Date.now() });
                            setSheetOpen(false);
                          }}
                        >
                          <span className={`rp-marker-dot rp-marker-dot-${offRoute ? 'off' : m.kind}`}>
                            {offRoute ? '!' : m.kind === 'kom' ? '登' : '衝'}
                          </span>
                          <span className="rp-pin-name">
                            <span>{displayName}</span>
                            {offRoute ? (
                              <small className="rp-marker-off-text">不在路線上</small>
                            ) : (
                              <small>
                                {m.kind === 'kom' ? '登山王' : '衝刺'} · {formatKm(m.distM!)}
                              </small>
                            )}
                          </span>
                        </button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => openMarkerRename(m.id)}
                        >
                          改名
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon
                          aria-label={`刪除站點 ${displayName}`}
                          disabled={busy}
                          onClick={() => handleMarkerRemove(m.id)}
                        >
                          ✕
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </section>
          ) : null}

          <section className="rp-section">
            <h2 className="rp-label">沿線圖層</h2>
            <LayerToggles layers={layers} onToggle={toggleLayer} counts={layerCounts} />
            {mapData.pois.error ? <p className="rp-error-text">補給點載入失敗：{mapData.pois.error}</p> : null}
            {mapData.roadLabels.error ? <p className="rp-error-text">路名載入失敗：{mapData.roadLabels.error}</p> : null}
            {mapData.pois.data ? <SourceNotes sources={mapData.pois.data.sources} /> : null}
            {mapData.roadLabels.data ? <SourceNotes sources={mapData.roadLabels.data.sources} onlyProblems /> : null}
            {mapData.cctv.data ? <SourceNotes sources={mapData.cctv.data.sources} onlyProblems /> : null}
          </section>

          {alertsScope ? (
            <section className="rp-section">
              <RoadAlertsPanel
                slot={roadAlerts}
                compact
                showOnMap={showRoadAlertsOnMap}
                onToggleShowOnMap={() => setShowRoadAlertsOnMap((v) => !v)}
                onReload={roadAlerts.reload}
                onSelectAlert={(alert) => {
                  setHighlightedAlertId(alert.id);
                  setShowRoadAlertsOnMap(true);
                  if (
                    alert.routeKm !== null &&
                    alert.routeEndKm !== null &&
                    alert.routeEndKm > alert.routeKm &&
                    plan &&
                    plan.points.length >= 2
                  ) {
                    const seg = sliceRouteByDistM(plan.points, alert.routeKm * 1000, alert.routeEndKm * 1000);
                    if (seg.length >= 2) {
                      setFocusBounds({ points: seg, key: Date.now() });
                      setSheetOpen(false);
                      return;
                    }
                  }
                  if (alert.lat != null && alert.lng != null) {
                    setFocus({ lat: alert.lat, lng: alert.lng, zoom: 15, key: Date.now() });
                    setSheetOpen(false);
                    return;
                  }
                  if (alert.routeKm !== null && plan && plan.points.length >= 2) {
                    const pt = pointAtDistance(plan.points, alert.routeKm * 1000);
                    if (pt) {
                      setFocus({ lat: pt.lat, lng: pt.lng, zoom: 15, key: Date.now() });
                      setSheetOpen(false);
                    }
                  }
                }}
                onDeselectAlert={() => setHighlightedAlertId(null)}
              />
            </section>
          ) : null}

          {plan ? (
            <section className="rp-section">
              <h2 className="rp-label">海拔剖面</h2>
              <ElevationChart points={plan.points} onHover={setHoverPoint} />
              {layers.weather && (mapData.weather.data || mapData.weather.error) ? (
                <WeatherStrip
                  points={plan.points}
                  samples={mapData.weather.data?.samples ?? []}
                  currentDistM={hoverPoint?.distM ?? null}
                />
              ) : null}
              {layers.weather ? (
                <WeatherPanel slot={mapData.weather} points={plan.points} currentDistM={hoverPoint?.distM ?? null} />
              ) : null}
            </section>
          ) : null}

          <FavoritesSection
            items={editorFavorites}
            loading={favoritesLoading}
            adding={addingFavorite}
            onToggleAdd={() => {
              setAddingMarkerKind(null);
              setAddingFavorite((v) => !v);
              setSheetOpen(false);
            }}
            onFocus={(fav) => {
              setFocus({ lat: fav.lat, lng: fav.lng, zoom: 16, key: Date.now() });
              setSheetOpen(false);
            }}
            onEdit={openEditFavorite}
            onDelete={(fav) => void handleDeleteFavorite(fav)}
          />

          {!readOnly && wps.length > 0 ? (
            <section className="rp-section">
              <h2 className="rp-label">圖釘（{wps.length}）</h2>
              <ol className="rp-pins">
                {wps.map((w, i) => {
                  const failed = planError?.failedLegs.some((f) => f.index === i - 1 || f.index === i);
                  return (
                    <li key={`${i}-${w.lat}-${w.lng}`} className={failed ? 'rp-pin-row failed' : 'rp-pin-row'}>
                      <button
                        type="button"
                        className="rp-pin-go"
                        onClick={() => setFocus({ lat: w.lat, lng: w.lng, key: Date.now() })}
                      >
                        <span className={`rp-pin-dot rp-pin-${i === 0 ? 'start' : i === wps.length - 1 ? 'end' : 'via'}`}>
                          {pinLabel(i, wps.length)}
                        </span>
                        <span className="rp-pin-name">
                          {w.name || (i === 0 ? '起點' : i === wps.length - 1 ? '終點' : `途經點 ${i}`)}
                          <small>
                            {w.lat.toFixed(5)}, {w.lng.toFixed(5)}
                          </small>
                        </span>
                      </button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon
                        aria-label={`刪除圖釘 ${pinLabel(i, wps.length)}`}
                        disabled={busy}
                        onClick={() => onPinRemove(i)}
                      >
                        ✕
                      </Button>
                    </li>
                  );
                })}
              </ol>
              <p className="rp-help">連點兩下地圖加下一根圖釘，拖動圖釘修改，連點兩下路線可以在中間插入圖釘。</p>
            </section>
          ) : null}

          {saved ? (
            <section className="rp-section">
              <h2 className="rp-label">匯出</h2>
              <div className="rp-export">
                {(['gpx', 'tcx', 'fit'] as const).map((f) =>
                  dirty ? (
                    <Button key={f} size="sm" disabled title="先儲存才能匯出最新的路線">
                      {f.toUpperCase()}
                    </Button>
                  ) : (
                    <a key={f} className="ui-btn ui-btn-sm" href={API.exportRoute(saved.id, f)} download>
                      {f.toUpperCase()}
                    </a>
                  ),
                )}
              </div>
              {dirty ? <p className="rp-help">有未儲存的修改，先儲存才能匯出。</p> : null}
            </section>
          ) : null}

          {saved ? (
            <section className="rp-section">
              <h2 className="rp-label">3D 預覽</h2>
              {dirty ? (
                <>
                  <Button size="sm" disabled title="先儲存才能預覽最新的路線">
                    沿路線飛一遍
                  </Button>
                  <p className="rp-help">有未儲存的修改，先儲存才能預覽。</p>
                </>
              ) : (
                <Link className="ui-btn ui-btn-sm" href={`/routes/${saved.id}/preview`}>
                  沿路線飛一遍
                </Link>
              )}
            </section>
          ) : null}
        </div>
      </aside>
      <FavoriteDialog
        draft={favoriteDraft}
        busy={savingFavorite}
        onCancel={() => setFavoriteDraft(null)}
        onSubmit={handleSubmitFavorite}
      />
      <MarkerRenameDialog
        draft={renamingMarker}
        onCancel={() => setRenamingMarker(null)}
        onSubmit={handleMarkerRenameSubmit}
      />
    </div>
  );
}

function MarkerRenameDialog({
  draft,
  onCancel,
  onSubmit,
}: {
  draft: { id: string; kind: RouteMarkerKind; name: string; defaultLabel: string } | null;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [val, setVal] = useState('');

  useEffect(() => {
    setVal(draft?.name ?? '');
    const el = ref.current;
    if (!el) return;
    if (draft && !el.open) el.showModal();
    if (!draft && el.open) el.close();
  }, [draft]);

  return (
    <dialog
      ref={ref}
      className="ui-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      {draft ? (
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(val.trim());
          }}
        >
          <h2>{draft.kind === 'kom' ? '修改登山王站點名稱' : '修改衝刺站點名稱'}</h2>
          <Field label="站點名稱（留空則顯示預設編號）">
            <TextInput
              autoFocus
              value={val}
              placeholder={draft.defaultLabel}
              maxLength={30}
              onChange={(e) => setVal(e.target.value)}
            />
          </Field>
          <div className="ui-dialog-actions">
            <Button variant="ghost" onClick={onCancel}>
              取消
            </Button>
            <Button type="submit" variant="primary">
              確定
            </Button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rp-stat">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function defaultName(wps: Waypoint[]): string {
  const a = wps[0]?.name;
  const b = wps[wps.length - 1]?.name;
  if (a && b) return `${a} → ${b}`;
  const d = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' }).format(Date.now());
  return `${d} 的路線`;
}

function PlanErrorNotice({ error, onDismiss }: { error: PlanError; onDismiss: () => void }) {
  if (error.code === 'network') {
    return (
      <Notice tone="error" title="連不上伺服器">
        <p>{error.message}</p>
        <DismissButton onClick={onDismiss} />
      </Notice>
    );
  }
  return (
    <Notice tone="error" title="這次修改無法規劃，已保留上一條成功的路線">
      {error.failedLegs.length ? (
        <ul className="rp-fail-list">
          {error.failedLegs.map((f) => (
            <li key={f.index}>
              <strong>
                第 {f.index + 1} 段（{pinLabel(f.index, error.edit.waypoints.length)} → {pinLabel(f.index + 1, error.edit.waypoints.length)}）
              </strong>
              ：{f.message}
            </li>
          ))}
        </ul>
      ) : (
        <p>{error.message}</p>
      )}
      <DismissButton onClick={onDismiss} />
    </Notice>
  );
}

function DismissButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="rp-dismiss" onClick={onClick}>
      知道了
    </Button>
  );
}

function PlaceSearch({
  disabled,
  centerRef,
  onPick,
  onApplyDirections,
  onUnauthorized,
}: {
  disabled: boolean;
  centerRef: { current: LatLng | null };
  onPick: (r: PlaceResult) => void;
  onApplyDirections: (places: PlaceResult[]) => Promise<boolean>;
  onUnauthorized: () => void;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PlaceResult[] | null>(null);
  const [directions, setDirections] = useState<ResolveMapLinkResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const query = q.trim();
    if (!query) return;
    setSearching(true);
    setError(null);
    setResults(null);
    setDirections(null);
    try {
      if (/^https?:\/\//i.test(query)) {
        const res = await routesApi.resolveMapLink(query);
        if (res.kind === 'directions') {
          setDirections(res);
        } else {
          setResults(res.places);
        }
      } else {
        const res = await routesApi.searchPlaces(query, centerRef.current);
        setResults(res.results);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.unauthorized) {
        onUnauthorized();
      } else {
        setError((err as Error).message);
      }
    } finally {
      setSearching(false);
    }
  };

  return (
    <section className="rp-section">
      <form className="rp-search" onSubmit={(e) => void submit(e)} role="search">
        <TextInput
          type="search"
          value={q}
          placeholder="搜尋地點，或貼上 Google 地圖連結"
          aria-label="搜尋地點，或貼上 Google 地圖連結"
          onChange={(e) => {
            setQ(e.target.value);
            if (!e.target.value) {
              setResults(null);
              setDirections(null);
              setError(null);
            }
          }}
        />
        <Button type="submit" busy={searching} disabled={!q.trim()}>
          搜尋
        </Button>
      </form>
      {error ? <p className="rp-error-text">{error}</p> : null}
      {results ? (
        results.length === 0 ? (
          <p className="rp-help">找不到符合的地點</p>
        ) : (
          <ul className="rp-results">
            {results.map((r, i) => (
              <li key={`${r.lat},${r.lng},${i}`}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onPick(r);
                    setResults(null);
                    setQ('');
                  }}
                  title="設為下一個圖釘"
                >
                  <strong>{r.name}</strong>
                  <small>{r.address || `${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`}</small>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {directions ? (
        <div className="rp-dir-card">
          <div className="rp-dir-head">
            <strong>Google 路線：{directions.places.length} 個點</strong>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon
              aria-label="關閉路線預覽"
              onClick={() => setDirections(null)}
            >
              ✕
            </Button>
          </div>
          <ol className="rp-dir-list">
            {directions.places.map((p, i) => (
              <li key={`${p.lat},${p.lng},${i}`}>
                <span className={`rp-pin-dot rp-pin-${i === 0 ? 'start' : i === directions.places.length - 1 ? 'end' : 'via'}`}>
                  {pinLabel(i, directions.places.length)}
                </span>
                <span className="rp-dir-name">{p.name}</span>
              </li>
            ))}
          </ol>
          {directions.skipped.length > 0 ? (
            <p className="rp-dir-skipped">略過：{directions.skipped.join('、')}（沒有座標）</p>
          ) : null}
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={disabled}
            onClick={async () => {
              const ok = await onApplyDirections(directions.places);
              if (ok) {
                setDirections(null);
                setQ('');
              }
            }}
          >
            用這些點建立路線
          </Button>
          <p className="rp-help">兩點之間用我們的路線引擎重新規劃，走法可能和 Google 不同；不一樣的地方多放一根圖釘即可。</p>
        </div>
      ) : null}
    </section>
  );
}
