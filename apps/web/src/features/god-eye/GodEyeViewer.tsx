import './cesiumBase.js';
import {
  Billboard,
  BillboardCollection,
  BoundingSphere,
  CallbackPositionProperty,
  CallbackProperty,
  Cartesian2,
  Cartesian3,
  Cartographic,
  ClassificationType,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  ConstantPositionProperty,
  Credit,
  DistanceDisplayCondition,
  createGooglePhotorealistic3DTileset,
  createWorldImageryAsync,
  createWorldTerrainAsync,
  EllipsoidTerrainProvider,
  Entity,
  HeadingPitchRange,
  HeightReference,
  HorizontalOrigin,
  ImageryLayer,
  Ion,
  LabelStyle,
  Math as CesiumMath,
  NearFarScalar,
  OpenStreetMapImageryProvider,
  PolylineDashMaterialProperty,
  Rectangle,
  SceneMode,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  UrlTemplateImageryProvider,
  VerticalOrigin,
  Viewer,
  WebMercatorProjection,
  type Cesium3DTileset,
  type CesiumTerrainProvider,
  type IonImageryProvider,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Button } from '../../ui/index.js';
import { bboxOf, densifyRoute, type Route, type RoutePoint, type RouteTrafficResponse, type SupportVehicle } from '@cgel/shared';
import { hasSupportPosition, supportCarImage } from './supportVehicle.js';
import { RiderLabel } from '../spectator/RiderLabel.js';
import { createLabelProjector } from './labelProjection.js';
import { spectatorMarkerImage } from '../spectator/riderMarker.js';
import { BASEMAP_DEFS, type BasemapId } from '../basemaps.js';
import { SelectedMapItemCard, useCesiumMapLayers, type CesiumMapDataInput } from '../map-data/cesiumLayers.js';
import {
  clampToBounds,
  initialBoundsView,
  MAX_REGION_ZOOM_DISTANCE_M,
  type GeoBounds,
} from './bounds.js';
import {
  CameraFollower,
  clamp2DHeight,
  clampZoomFactor,
  DEFAULT_FOLLOW,
  DEFAULT_ZOOM_FACTOR,
  free3DZoomMoveAmount,
  horizontalDistM,
  MAX_2D_HEIGHT_M,
  MAX_FREE_3D_HEIGHT_M,
  MIN_2D_HEIGHT_M,
  MIN_FREE_3D_HEIGHT_M,
  nextFreeZoomHeight,
  OrbitCamera,
  zoomByStep,
  zoomFromPinch,
  zoomFromWheel,
  type CameraPose,
  type FollowOptions,
  type GeoTarget,
  type ZoomDirection,
} from './cameraPose.js';
import { GRADE_BANDS, gradeRuns } from './gradeColors.js';
import { mapPalette } from '../../mapPalette.js';
import { captureLayerChoice, readCaptureMode } from './captureMode.js';
import { type MapConfig, type MapMode } from './mapConfig.js';
import { defaultMapLayer, mapLayerId, mapLayerLabel, type MapLayerChoice } from './mapLayer.js';
import { EOX_ATTRIBUTION, EOX_S2_2016_MAX_LEVEL, EOX_S2_2016_URL } from '../recap/player/recapLayer.js';
import { nextMapMode, shouldSwitchOnTileFailures } from './modeFallback.js';
import { RiderMotion, type ViewerRider } from './riderMotion.js';
import {
  trailSegmentSignature,
  trailVisualStyle,
  type TrailEmphasis,
  type ViewerRiderTrail,
} from './riderTrailStyle.js';
import {
  TRAFFIC_DISPLAY_MAX_DIST_M,
  TrafficSimulator,
  buildTrafficRouteRuns,
  hasActiveTrafficData,
  locateTrafficVehicle,
} from './trafficSim.js';

export type { ViewerRider } from './riderMotion.js';
export type { TrailEmphasis, ViewerRiderTrail } from './riderTrailStyle.js';

export interface GodEyeViewerHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  flyToTarget: (target: { lat: number; lng: number; rangeM?: number }) => void;
}

export interface GodEyeViewerProps {
  config: MapConfig;
  route?: Route | null;
  riders: readonly ViewerRider[];
  supportVehicles?: readonly SupportVehicle[];
  /** 自由騎或偏離路線時的車手已騎軌跡（貼地折線，3D／2D 共用） */
  riderTrails?: readonly ViewerRiderTrail[];
  /** 要追蹤的光點 id；多個時追蹤它們的包圍範圍；空陣列表示不自動追蹤 */
  followIds: readonly string[];
  followOptions?: FollowOptions;
  /** 數值改變時光點與鏡頭直接就位（例如拖動進度條） */
  jumpKey?: number;
  onTrackingChange?: (tracking: boolean) => void;
  /**
   * 受控模式（觀戰室）：由外部決定是否追蹤。使用者拖動、旋轉或傾斜時呼叫 onTrackingChange(false)，
   * 縮放（滾輪／雙指捏合／縮放按鈕）不停止追蹤；外部要自己把 tracking 改回 true，此時不顯示內建的「回到追蹤」按鈕。
   * 不傳就是原本的自管模式（預覽頁）。
   */
  tracking?: boolean;
  /** followIds 改變時從目前鏡頭平滑飛過去（觀戰室切換集團）；預設直接重設 */
  smoothRetarget?: boolean;
  /**
   * 有值時鏡頭改為繞這個點轉圈（觀戰室活動結束後繞終點），不追蹤 followIds。
   * 追蹤暫停（使用者拖動）時一樣停止。
   */
  orbit?: { lat: number; lng: number } | null;
  /** 鏡頭活動範圍（國家邊界）；有給時自由觀看不可移出範圍、最大高度 400 km */
  bounds?: GeoBounds | null;
  /** 沿線資料（補給點、CCTV、天氣）與圖層開關 */
  mapData?: CesiumMapDataInput;
  /** 即時路況資料（有至少一段有效路況時可用於路線變色與模擬車） */
  traffic?: RouteTrafficResponse | null;
  /** 是否顯示即時車流；未傳時跟隨 mapData.layers.traffic（預設 false） */
  showTraffic?: boolean;
  /** 指定地圖圖層（3D 模式或 2D 底圖）；不傳時依金鑰自動挑選 3D 模式（路線預覽維持原行為） */
  layerChoice?: MapLayerChoice;
  /** 觀戰室專用標記；預覽頁維持原有光點。 */
  spectatorMarkers?: { focusedId: string | null; onPick: (id: string) => void; compact?: boolean };
  /** 供外部（例如觀戰室縮放按鈕）操作鏡頭縮放 */
  controlRef?: RefObject<GodEyeViewerHandle | null>;
  className?: string;
}

const MODE_LABEL: Record<MapMode, string> = {
  google: 'Google 3D 實景',
  ion: 'Cesium 地形',
  flat: '無地形模式',
};

/** 發光光點：徑向漸層的 canvas，依顏色快取 */
const glowCache = new Map<string, HTMLCanvasElement>();
function glowImage(color: string, dim: boolean): HTMLCanvasElement {
  const key = `${color}|${dim}`;
  const hit = glowCache.get(key);
  if (hit) return hit;
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const css = Color.fromCssColorString(color);
  const rgba = (a: number) =>
    `rgba(${Math.round(css.red * 255)},${Math.round(css.green * 255)},${Math.round(css.blue * 255)},${a})`;
  const k = dim ? 0.35 : 1;
  g.addColorStop(0, `rgba(255,255,255,${k})`);
  g.addColorStop(0.18, rgba(k));
  g.addColorStop(0.45, rgba(0.45 * k));
  g.addColorStop(1, rgba(0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  glowCache.set(key, c);
  return c;
}

/** 俯視小車圖示（車頭朝上，銀白車身＋深色擋風玻璃，與車手發光圓點明顯區分） */
let cachedTrafficCarCanvas: HTMLCanvasElement | null = null;
function trafficCarImage(): HTMLCanvasElement {
  if (cachedTrafficCarCanvas) return cachedTrafficCarCanvas;
  const w = 32;
  const h = 48;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  // 車身輪廓
  ctx.fillStyle = '#f1f5f9';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(4, 3, w - 8, h - 6, 7);
  ctx.fill();
  ctx.stroke();

  // 車頭燈（朝上）
  ctx.fillStyle = '#fde047';
  ctx.fillRect(6, 4, 5, 3);
  ctx.fillRect(w - 11, 4, 5, 3);

  // 前擋風玻璃
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.roundRect(7, 11, w - 14, 11, 3);
  ctx.fill();

  // 車頂高光
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(8, 22, w - 16, 11, 2);
  ctx.fill();

  // 後擋風玻璃
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.roundRect(8, 34, w - 16, 6, 2);
  ctx.fill();

  // 尾燈
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(6, h - 7, 5, 3);
  ctx.fillRect(w - 11, h - 7, 5, 3);

  cachedTrafficCarCanvas = c;
  return c;
}

interface ColoredRunEntry {
  startDistM: number;
  endDistM: number;
  dashed: boolean;
  entity: Entity;
  colorProp: ConstantProperty;
  fromColor: Color;
  currentColor: Color;
  targetColor: Color;
}

/** 換追蹤目標時，新舊目標中心相距超過這個距離才飛過去 */
const RETARGET_MIN_M = 250;

function centerOf(
  ids: readonly string[],
  sample: (id: string) => { lat: number; lng: number } | null,
): { lat: number; lng: number } | null {
  let lat = 0;
  let lng = 0;
  let n = 0;
  for (const id of ids) {
    const s = sample(id);
    if (!s) continue;
    lat += s.lat;
    lng += s.lng;
    n++;
  }
  return n > 0 ? { lat: lat / n, lng: lng / n } : null;
}

interface RiderEntity {
  entity: Entity;
  color: string;
  online: boolean;
  label: string;
}

interface TrailEntityEntry {
  entity: Entity;
  casing: Entity | null;
  sig: string;
  color: string;
  emphasis: TrailEmphasis;
}

const EMPTY_TRAILS: readonly ViewerRiderTrail[] = [];

export function GodEyeViewer({
  config,
  route,
  riders,
  supportVehicles,
  riderTrails = EMPTY_TRAILS,
  followIds,
  followOptions = DEFAULT_FOLLOW,
  jumpKey,
  onTrackingChange,
  tracking: trackingProp,
  smoothRetarget = false,
  orbit = null,
  bounds = null,
  mapData,
  traffic = null,
  showTraffic,
  layerChoice,
  controlRef,
  spectatorMarkers,
  className,
}: GodEyeViewerProps) {
  const solidMarkers = spectatorMarkers !== undefined;
  const controlled = trackingProp !== undefined;
  // 錄影模式（?capture=eox）：固定 3D + EOX 影像、不用 Google 3D，見 captureMode.ts
  const [captureMode] = useState(readCaptureMode);
  const effectiveLayer = useMemo<MapLayerChoice>(
    () => (captureMode ? captureLayerChoice(config) : (layerChoice ?? defaultMapLayer(config))),
    [captureMode, layerChoice, config.googleMapsApiKey, config.cesiumIonToken],
  );
  const effectiveLayerKey = mapLayerId(effectiveLayer);
  const effectiveLayerRef = useRef(effectiveLayer);
  effectiveLayerRef.current = effectiveLayer;
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const tilesetRef = useRef<Cesium3DTileset | null>(null);
  const applyLayerRef = useRef<((choice: MapLayerChoice) => Promise<void>) | null>(null);
  const appliedLayerKeyRef = useRef<string | null>(null);
  const zoomStepRef = useRef<((dir: ZoomDirection) => void) | null>(null);
  const controlRefRef = useRef(controlRef);
  controlRefRef.current = controlRef;
  const supportEntities = useRef(new Map<string, { entity: Entity; vehicle: SupportVehicle }>());
  const motionRef = useRef(new RiderMotion());
  const followerRef = useRef(new CameraFollower(followOptions));
  const focusedMarkerId = spectatorMarkers?.focusedId ?? null;
  const focusedMarkerRef = useRef(focusedMarkerId);
  focusedMarkerRef.current = focusedMarkerId;
  const labelNodes = useRef(new Map<string, HTMLButtonElement>());
  const riderEntitiesRef = useRef(new Map<string, RiderEntity>());
  const trailEntitiesRef = useRef(new Map<string, TrailEntityEntry>());
  const routeColorPoolRef = useRef<{ entries: ColoredRunEntry[]; tweenStartMs: number }>({
    entries: [],
    tweenStartMs: 0,
  });
  const carCollectionRef = useRef<BillboardCollection | null>(null);
  const carBillboardsRef = useRef<Billboard[]>([]);
  const trafficSimRef = useRef(new TrafficSimulator());
  const trafficDisplayRef = useRef<{
    active: boolean;
    routePoints: readonly RoutePoint[] | null;
    useRouteEle: boolean;
  }>({ active: false, routePoints: null, useRouteEle: true });
  const followIdsRef = useRef(followIds);
  const orbitRef = useRef(orbit);
  orbitRef.current = orbit;
  const boundsRef = useRef<GeoBounds | null>(bounds);
  boundsRef.current = bounds;
  const orbitCamRef = useRef(new OrbitCamera());
  const zoomFactorRef = useRef(DEFAULT_ZOOM_FACTOR);
  const trackingRef = useRef(trackingProp ?? true);
  const is2DRef = useRef(effectiveLayer.kind === '2d');
  const [tracking, setTracking] = useState(trackingProp ?? true);
  const [activeLayer, setActiveLayer] = useState<MapLayerChoice>(effectiveLayer);
  const [modeError, setModeError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const useRouteEle = activeLayer.kind === '3d' && activeLayer.mode !== 'flat';
  const { selected, clearSelected } = useCesiumMapLayers(viewerRef, ready, mapData, useRouteEle);

  followIdsRef.current = followIds;
  followerRef.current.options = followOptions;
  const max2DHeightM = bounds ? MAX_REGION_ZOOM_DISTANCE_M : MAX_2D_HEIGHT_M;
  followerRef.current.maxHeightM = max2DHeightM;
  orbitCamRef.current.maxHeightM = max2DHeightM;

  const isActiveTracking = () =>
    trackingRef.current && (orbitRef.current !== null || followIdsRef.current.length > 0);

  const syncCameraController = () => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const active = isActiveTracking();
    const is2D = is2DRef.current;
    const ctl = viewer.scene.screenSpaceCameraController;
    // 追蹤中由我們處理滾輪與雙指縮放，關掉 Cesium 自己的縮放／雙指手勢避免與每幀 setView 打架
    ctl.enableZoom = !active;
    ctl.enableTilt = !active && !is2D;
    ctl.minimumZoomDistance = is2D ? MIN_2D_HEIGHT_M : 30;
    ctl.maximumZoomDistance = boundsRef.current
      ? MAX_REGION_ZOOM_DISTANCE_M
      : is2D
        ? MAX_2D_HEIGHT_M
        : Number.POSITIVE_INFINITY;
  };
  const syncCameraControllerRef = useRef(syncCameraController);
  syncCameraControllerRef.current = syncCameraController;

  const setTrackingBoth = (v: boolean) => {
    if (trackingRef.current === v) return;
    trackingRef.current = v;
    syncCameraController();
    if (!controlled) setTracking(v);
    onTrackingChange?.(v);
  };
  const setTrackingRef = useRef(setTrackingBoth);
  setTrackingRef.current = setTrackingBoth;

  // ── 建立與釋放 viewer ──
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const initialChoice = effectiveLayerRef.current;
    let disposed = false;

    const viewer = new Viewer(container, {
      animation: false,
      baseLayerPicker: false,
      fullscreenButton: false,
      geocoder: false,
      homeButton: false,
      infoBox: false,
      sceneModePicker: false,
      selectionIndicator: false,
      timeline: false,
      navigationHelpButton: false,
      vrButton: false,
      sceneMode: initialChoice.kind === '2d' ? SceneMode.SCENE2D : SceneMode.SCENE3D,
      mapProjection: new WebMercatorProjection(),
      // 底圖與地形在下面依模式設定，避免 Cesium 預設去連 ion
      baseLayer: false,
      terrainProvider: new EllipsoidTerrainProvider(),
      requestRenderMode: false,
    });
    viewerRef.current = viewer;
    // 只在開發模式：讓 headless 驗證腳本讀鏡頭與 3D Tiles 狀態
    if (import.meta.env.DEV) (window as unknown as { __geViewer?: Viewer }).__geViewer = viewer;
    const scene = viewer.scene;
    const carCollection = new BillboardCollection({ scene });
    carCollection.show = false;
    scene.primitives.add(carCollection);
    carCollectionRef.current = carCollection;
    carBillboardsRef.current = [];
    const scratchCarPos = new Cartesian3();
    const scratchTweenColor = new Color();
    scene.globe.depthTestAgainstTerrain = true;
    scene.screenSpaceCameraController.enableCollisionDetection = true;
    scene.screenSpaceCameraController.minimumZoomDistance = initialChoice.kind === '2d' ? MIN_2D_HEIGHT_M : 30;
    scene.screenSpaceCameraController.maximumZoomDistance = boundsRef.current
      ? MAX_REGION_ZOOM_DISTANCE_M
      : initialChoice.kind === '2d'
        ? MAX_2D_HEIGHT_M
        : Number.POSITIVE_INFINITY;
    scene.backgroundColor = Color.fromCssColorString(mapPalette().sceneBg);
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;
    // 有給國家範圍時，初始畫面立刻落到該國範圍內（避免預設看北美或整顆地球）
    if (boundsRef.current) {
      const init = initialBoundsView(boundsRef.current);
      viewer.camera.setView({
        destination: Cartesian3.fromDegrees(init.lng, init.lat, init.heightM),
        orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
      });
    }

    // 地面高度快取（換模式時清掉，舊模式的樣本不再有效）
    const heightCache = new Map<string, { h: number | null; at: number }>();

    // ── 模式機器：支援 2D 平面底圖與 3D（google → ion → flat），3D 失敗退下一個模式並寫入提示 ──
    type EnterResult = { ok: true } | { ok: false; error: string };
    const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
    // 錄影模式的影像：EOX Sentinel-2 cloudless 2016（CC BY 4.0），版權標示顯示在畫面上
    const eoxLayer = () =>
      new ImageryLayer(
        new UrlTemplateImageryProvider({
          url: EOX_S2_2016_URL,
          maximumLevel: EOX_S2_2016_MAX_LEVEL,
          credit: new Credit(EOX_ATTRIBUTION, true),
        }),
      );
    let activeMode: MapMode | '2d' | null = null;
    let teardownMode: (() => void) | null = null;
    let switchSeq = 0;
    const teardownCurrent = () => {
      teardownMode?.();
      teardownMode = null;
      activeMode = null;
    };

    const setTopDownMode = (topDown: boolean) => {
      is2DRef.current = topDown;
      followerRef.current.topDown = topDown;
      orbitCamRef.current.topDown = topDown;
      syncCameraControllerRef.current();
    };

    const captureGeoView = () => {
      try {
        const c = viewer.camera.positionCartographic;
        if (!c || !Number.isFinite(c.latitude) || !Number.isFinite(c.longitude) || !Number.isFinite(c.height)) return null;
        return {
          lat: CesiumMath.toDegrees(c.latitude),
          lng: CesiumMath.toDegrees(c.longitude),
          heightM: c.height,
        };
      } catch {
        return null;
      }
    };

    const ensure3DScene = () => {
      const was2D = scene.mode !== SceneMode.SCENE3D;
      const prev = was2D ? captureGeoView() : null;
      if (was2D) scene.morphTo3D(0);
      setTopDownMode(false);
      if (was2D) {
        if (trackingRef.current && (orbitRef.current !== null || followIdsRef.current.length > 0)) {
          followerRef.current.reset();
        } else if (prev) {
          viewer.camera.setView({
            destination: Cartesian3.fromDegrees(prev.lng, prev.lat, Math.max(200, prev.heightM)),
            orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
          });
        }
      }
    };

    const enter2D = (basemap: BasemapId) => {
      if (disposed) return;
      const was3D = scene.mode !== SceneMode.SCENE2D;
      const prev = was3D ? captureGeoView() : null;
      teardownCurrent();
      viewer.imageryLayers.removeAll();
      const def = BASEMAP_DEFS[basemap];
      viewer.imageryLayers.add(
        new ImageryLayer(
          new UrlTemplateImageryProvider({
            url: def.url,
            subdomains: def.subdomains ? [...def.subdomains] : undefined,
            maximumLevel: def.maxZoom,
            credit: new Credit(def.creditHtml, true),
          }),
        ),
      );
      viewer.terrainProvider = new EllipsoidTerrainProvider();
      scene.globe.show = true;
      if (was3D) scene.morphTo2D(0);
      setTopDownMode(true);
      if (was3D) {
        if (trackingRef.current && (orbitRef.current !== null || followIdsRef.current.length > 0)) {
          followerRef.current.reset();
          if (orbitRef.current) orbitCamRef.current.start(null, 0);
        } else if (prev) {
          const maxH = boundsRef.current ? MAX_REGION_ZOOM_DISTANCE_M : MAX_2D_HEIGHT_M;
          viewer.camera.setView({
            destination: Cartesian3.fromDegrees(prev.lng, prev.lat, clamp2DHeight(prev.heightM, MIN_2D_HEIGHT_M, maxH)),
            orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
          });
        }
      }
      activeMode = '2d';
      setActiveLayer({ kind: '2d', basemap });
      setModeError(null);
      teardownMode = () => {
        viewer.imageryLayers.removeAll();
      };
    };

    const enterFlat = (why: string | null) => {
      if (disposed) return;
      teardownCurrent();
      ensure3DScene();
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.add(
        captureMode
          ? eoxLayer()
          : new ImageryLayer(
              new OpenStreetMapImageryProvider({
                url: 'https://tile.openstreetmap.org/',
                // OSM 標準圖磚只到第 19 層，再放大會 404；超過就沿用第 19 層放大
                maximumLevel: 19,
                // OSM 要求畫面上可見的版權標示
                credit: new Credit('© OpenStreetMap contributors', true),
              }),
            ),
      );
      viewer.terrainProvider = new EllipsoidTerrainProvider();
      scene.globe.show = true;
      activeMode = 'flat';
      setActiveLayer({ kind: '3d', mode: 'flat' });
      setModeError(why);
      teardownMode = () => {
        viewer.imageryLayers.removeAll();
      };
    };

    const enterIon = async (why: string | null, seq: number): Promise<EnterResult> => {
      Ion.defaultAccessToken = config.cesiumIonToken;
      // 用非同步版建 ion 影像與地形，讓失敗（token 無效、額度問題）能被這裡抓到
      let provider: IonImageryProvider | null;
      let terrain: CesiumTerrainProvider;
      try {
        [provider, terrain] = await Promise.all([
          captureMode ? null : createWorldImageryAsync(),
          createWorldTerrainAsync(),
        ]);
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
      if (disposed || seq !== switchSeq) return { ok: false, error: '' };
      teardownCurrent();
      ensure3DScene();
      viewer.imageryLayers.add(provider ? new ImageryLayer(provider) : eoxLayer());
      viewer.terrainProvider = terrain;
      scene.globe.show = true;
      activeMode = 'ion';
      setActiveLayer({ kind: '3d', mode: 'ion' });
      setModeError(why);
      teardownMode = () => {
        viewer.imageryLayers.removeAll();
        viewer.terrainProvider = new EllipsoidTerrainProvider();
        heightCache.clear();
      };
      return { ok: true };
    };

    const enterGoogle = async (why: string | null, seq: number): Promise<EnterResult> => {
      let tileset: Cesium3DTileset;
      try {
        tileset = await createGooglePhotorealistic3DTileset({
          key: config.googleMapsApiKey,
          // 檢視器沒有任何地點搜尋（geocoder: false），不會混用其他 geocoder
          onlyUsingWithGoogleGeocoder: true,
        });
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
      if (disposed || seq !== switchSeq) {
        if (!tileset.isDestroyed()) tileset.destroy();
        return { ok: false, error: '' };
      }
      teardownCurrent();
      ensure3DScene();
      scene.globe.show = false;
      // 對 tileset 也啟用鏡頭碰撞，Google 模式下防鑽地才有效
      tileset.enableCollision = true;
      scene.primitives.add(tileset);
      tilesetRef.current = tileset;
      // 圖磚陸續載入失敗（例如當日額度用完回 403/429）：累積到門檻才切換，
      // 單張偶發失敗不切
      const failures: number[] = [];
      let firstFailure = '';
      let switched = false;
      const removeFailedListener = tileset.tileFailed.addEventListener((error: { message?: string } | undefined) => {
        if (disposed || switched || seq !== switchSeq || activeMode !== 'google') return;
        if (!firstFailure) firstFailure = error?.message ?? '圖磚載入失敗';
        const now = performance.now();
        failures.push(now);
        if (failures.length > 256) failures.splice(0, failures.length - 256);
        if (!shouldSwitchOnTileFailures(failures, now)) return;
        switched = true;
        const next = nextMapMode('google', config);
        const whyNext = `${MODE_LABEL.google}圖磚持續載入失敗（首次原因：${firstFailure}），改用${next ? MODE_LABEL[next] : '無地形模式'}`;
        if (next === 'ion') {
          void enterIon(whyNext, seq).then((r) => {
            if (!r.ok && !disposed && seq === switchSeq) {
              enterFlat(`${whyNext}；${MODE_LABEL.ion}也載入失敗（${r.error}），改用無地形模式`);
            }
          });
        } else {
          enterFlat(whyNext);
        }
      });
      activeMode = 'google';
      setActiveLayer({ kind: '3d', mode: 'google' });
      setModeError(why);
      teardownMode = () => {
        removeFailedListener();
        // scene.primitives 預設 destroyPrimitives：remove 會順便 destroy。
        // 不可以先手動 destroy，否則 remove 再呼叫 destroy 會丟 DeveloperError。
        if (!tileset.isDestroyed()) scene.primitives.remove(tileset);
        tilesetRef.current = null;
        heightCache.clear();
      };
      return { ok: true };
    };

    const applyLayer = async (choice: MapLayerChoice) => {
      const seq = ++switchSeq;
      appliedLayerKeyRef.current = mapLayerId(choice);
      if (choice.kind === '2d') {
        enter2D(choice.basemap);
        return;
      }
      // 不假裝有地形：載入失敗就退到下一個模式，並把原因寫進畫面標示
      const wanted = choice.mode;
      if (wanted === 'google') {
        const g = await enterGoogle(null, seq);
        if (disposed || seq !== switchSeq) return;
        if (!g.ok) {
          const next = nextMapMode('google', config)!;
          const whyNext = `${MODE_LABEL.google}載入失敗（${g.error}），改用${MODE_LABEL[next]}`;
          if (next === 'ion') {
            const i = await enterIon(whyNext, seq);
            if (disposed || seq !== switchSeq) return;
            if (!i.ok) enterFlat(`${whyNext}；${MODE_LABEL.ion}也載入失敗（${i.error}），改用無地形模式`);
          } else {
            enterFlat(whyNext);
          }
        }
      } else if (wanted === 'ion') {
        const i = await enterIon(null, seq);
        if (disposed || seq !== switchSeq) return;
        if (!i.ok) enterFlat(`${MODE_LABEL.ion}載入失敗（${i.error}），改用無地形模式`);
      } else {
        enterFlat(null);
      }
    };
    applyLayerRef.current = applyLayer;

    (async () => {
      await applyLayer(initialChoice);
      if (!disposed) setReady(true);
    })();

    // 追蹤中：滾輪／雙指捏合只改縮放倍率、不停止追蹤；單指或滑鼠拖動（含右鍵／中鍵／Ctrl 旋轉傾斜）切成自由觀看；單純點一下不算
    const canvas = viewer.canvas;
    const pause = () => setTrackingRef.current(false);
    const activeTrackingNow = () =>
      trackingRef.current && (orbitRef.current !== null || followIdsRef.current.length > 0);
    const applyZoom = (next: number) => {
      const clamped = clampZoomFactor(next);
      zoomFactorRef.current = clamped;
      followerRef.current.zoomFactor = clamped;
      orbitCamRef.current.zoomFactor = clamped;
    };
    const touchDist = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

    let downAt: { x: number; y: number; pointerId: number } | null = null;
    const activeTouchPointers = new Set<number>();
    let pinching = false;
    let pinch: { startDist: number; startZoom: number } | null = null;

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        activeTouchPointers.add(e.pointerId);
        if (activeTouchPointers.size >= 2) {
          pinching = true;
          downAt = null;
          return;
        }
      }
      if (pinching) return;
      downAt = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    };
    const onMove = (e: PointerEvent) => {
      if (pinching || !downAt || e.pointerId !== downAt.pointerId || (e.pointerType === 'mouse' && e.buttons === 0)) return;
      if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 6) pause();
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') activeTouchPointers.delete(e.pointerId);
      if (downAt && e.pointerId === downAt.pointerId) downAt = null;
      if (activeTouchPointers.size === 0) {
        pinching = false;
        pinch = null;
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (!activeTrackingNow()) return;
      e.preventDefault();
      applyZoom(zoomFromWheel(zoomFactorRef.current, e.deltaY, e.deltaMode));
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length < 2) return;
      if (!activeTrackingNow()) return;
      pinching = true;
      downAt = null;
      if (e.touches.length === 2) {
        const dist = touchDist(e.touches[0]!, e.touches[1]!);
        pinch = dist > 0 ? { startDist: dist, startZoom: zoomFactorRef.current } : null;
      } else {
        pinch = null;
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2 || !activeTrackingNow()) return;
      e.preventDefault();
      const dist = touchDist(e.touches[0]!, e.touches[1]!);
      applyZoom(zoomFromPinch(pinch.startZoom, pinch.startDist, dist));
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 2 && activeTrackingNow()) {
        const dist = touchDist(e.touches[0]!, e.touches[1]!);
        pinch = dist > 0 ? { startDist: dist, startZoom: zoomFactorRef.current } : null;
        return;
      }
      pinch = null;
      downAt = null;
      if (e.touches.length === 0) {
        pinching = false;
        activeTouchPointers.clear();
      }
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd, { passive: true });
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: true });
    syncCameraControllerRef.current();

    // 地面高度：ion 用地形、google 用 3D Tiles 取樣（節流）、flat 為 0
    const groundAt = (lat: number, lng: number): number | null => {
      const carto = Cartographic.fromDegrees(lng, lat);
      if (tilesetRef.current) {
        const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
        const now = performance.now();
        const hit = heightCache.get(key);
        if (hit && now - hit.at < 2000) return hit.h;
        const h = scene.sampleHeightSupported ? scene.sampleHeight(carto) : undefined;
        const v = h === undefined ? (hit?.h ?? null) : h;
        if (heightCache.size > 500) heightCache.clear();
        heightCache.set(key, { h: v, at: now });
        return v;
      }
      if (!scene.globe.show) return null;
      return scene.globe.getHeight(carto) ?? null;
    };

    // 縮放按鈕（＋／－）：追蹤中只改縮放倍率、繼續追蹤；自由觀看則一般放大縮小並套用上下限
    const zoomStep = (direction: ZoomDirection) => {
      if (disposed || viewer.isDestroyed()) return;
      if (activeTrackingNow()) {
        applyZoom(zoomByStep(zoomFactorRef.current, direction));
        return;
      }
      const c = viewer.camera.positionCartographic;
      if (!c || !Number.isFinite(c.height)) return;
      const lat = CesiumMath.toDegrees(c.latitude);
      const lng = CesiumMath.toDegrees(c.longitude);
      if (is2DRef.current) {
        const maxH = boundsRef.current ? MAX_REGION_ZOOM_DISTANCE_M : MAX_2D_HEIGHT_M;
        const nextH = nextFreeZoomHeight(c.height, direction, MIN_2D_HEIGHT_M, maxH);
        viewer.camera.setView({
          destination: Cartesian3.fromDegrees(lng, lat, nextH),
          orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
        });
        return;
      }
      const ground = groundAt(lat, lng) ?? 0;
      const maxTotalH = boundsRef.current ? MAX_REGION_ZOOM_DISTANCE_M : MAX_FREE_3D_HEIGHT_M;
      const maxAboveGround = Math.max(MIN_FREE_3D_HEIGHT_M, maxTotalH - ground);
      const aboveGround = Math.max(MIN_FREE_3D_HEIGHT_M, c.height - ground);
      const amount = free3DZoomMoveAmount(aboveGround, direction, MIN_FREE_3D_HEIGHT_M, maxAboveGround);
      if (amount <= 0) return;
      if (direction === 'in') viewer.camera.zoomIn(amount);
      else viewer.camera.zoomOut(amount);
    };
    zoomStepRef.current = zoomStep;
    const flyToTarget = (target: { lat: number; lng: number; rangeM?: number }) => {
      if (disposed || viewer.isDestroyed()) return;
      const b = boundsRef.current;
      const clamped = b ? clampToBounds(target.lat, target.lng, b) : { lat: target.lat, lng: target.lng, clamped: false };
      const rangeM = Math.max(250, Math.min(40_000, target.rangeM ?? 1400));
      setTrackingRef.current(false);
      if (is2DRef.current) {
        const maxH = b ? MAX_REGION_ZOOM_DISTANCE_M : MAX_2D_HEIGHT_M;
        const nextH = clamp2DHeight(Math.max(rangeM * 1.4, 800), MIN_2D_HEIGHT_M, maxH);
        viewer.camera.flyTo({
          destination: Cartesian3.fromDegrees(clamped.lng, clamped.lat, nextH),
          orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
          duration: 0.85,
        });
        return;
      }
      const ground = groundAt(clamped.lat, clamped.lng) ?? 0;
      const center = Cartesian3.fromDegrees(clamped.lng, clamped.lat, ground);
      viewer.camera.flyToBoundingSphere(new BoundingSphere(center, Math.max(80, rangeM * 0.25)), {
        offset: new HeadingPitchRange(0, CesiumMath.toRadians(-42), rangeM),
        duration: 0.85,
      });
    };
    const handle: GodEyeViewerHandle = {
      zoomIn: () => zoomStep('in'),
      zoomOut: () => zoomStep('out'),
      flyToTarget,
    };
    if (controlRefRef.current) controlRefRef.current.current = handle;

    // 分割視窗拖拉或收起情報欄時容器寬高會變，必須同步通知 Cesium resize，避免畫面拉伸或模糊
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!disposed && !viewer.isDestroyed()) {
              viewer.resize();
            }
          })
        : null;
    ro?.observe(container);

    // 每一幀：路況平滑變色、模擬車前進、鏡頭跟隨
    let last = performance.now();
    const onPreRender = () => {
      const now = performance.now();
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;

      const poolState = routeColorPoolRef.current;
      if (poolState.tweenStartMs > 0) {
        const t = Math.min(1, (now - poolState.tweenStartMs) / 500);
        for (const entry of poolState.entries) {
          Color.lerp(entry.fromColor, entry.targetColor, t, scratchTweenColor);
          Color.clone(scratchTweenColor, entry.currentColor);
          entry.colorProp.setValue(entry.currentColor);
        }
        if (t >= 1) poolState.tweenStartMs = 0;
      }

      const td = trafficDisplayRef.current;
      const carCol = carCollectionRef.current;
      if (td.active && td.routePoints && carCol && !carCol.isDestroyed()) {
        trafficSimRef.current.step(dt);
        const cars = trafficSimRef.current.vehicles;
        const camHeadingRad = viewer.camera.heading;
        const billboards = carBillboardsRef.current;
        const n = Math.min(cars.length, billboards.length);
        for (let i = 0; i < n; i++) {
          const car = cars[i]!;
          const loc = locateTrafficVehicle(td.routePoints, car.distM, car.direction, {
            useRouteElevation: td.useRouteEle,
          });
          if (!loc) continue;
          const b = billboards[i]!;
          b.position = Cartesian3.fromDegrees(loc.lng, loc.lat, loc.eleM, undefined, scratchCarPos);
          b.rotation = camHeadingRad - CesiumMath.toRadians(loc.headingDeg);
        }
      }

      if (!trackingRef.current) return;
      const orbitAt = orbitRef.current;
      if (orbitAt) {
        const g = groundAt(orbitAt.lat, orbitAt.lng);
        const o = orbitCamRef.current.update({ lat: orbitAt.lat, lng: orbitAt.lng, heightM: g ?? 0, headingDeg: null }, dt, groundAt);
        viewer.camera.setView({
          destination: Cartesian3.fromDegrees(o.lng, o.lat, o.heightM),
          orientation: { heading: CesiumMath.toRadians(o.headingDeg), pitch: CesiumMath.toRadians(o.pitchDeg), roll: 0 },
        });
        return;
      }
      const ids = followIdsRef.current;
      if (ids.length === 0) return;
      const targets: GeoTarget[] = [];
      for (const id of ids) {
        const s = motionRef.current.sample(id, now);
        if (!s) continue;
        const g = groundAt(s.lat, s.lng);
        targets.push({ lat: s.lat, lng: s.lng, heightM: g ?? s.eleM ?? 0, headingDeg: s.headingDeg });
      }
      const pose = followerRef.current.update(targets, dt, groundAt);
      if (!pose) return;
      viewer.camera.setView({
        destination: Cartesian3.fromDegrees(pose.lng, pose.lat, pose.heightM),
        orientation: {
          heading: CesiumMath.toRadians(pose.headingDeg),
          pitch: CesiumMath.toRadians(pose.pitchDeg),
          roll: 0,
        },
      });
    };
    scene.preRender.addEventListener(onPreRender);

    const projectLabels = createLabelProjector(scene, motionRef.current, labelNodes.current);
    // 自由觀看時：鏡頭超出國家範圍就拉回邊界內（保持高度與方向），最大高度不超過 400 km
    const onPostRender = () => {
      projectLabels(tilesetRef.current, focusedMarkerRef.current);
      const b = boundsRef.current;
      if (!b || activeTrackingNow()) return;
      const c = viewer.camera.positionCartographic;
      const lat = CesiumMath.toDegrees(c.latitude);
      const lng = CesiumMath.toDegrees(c.longitude);
      const clamped = clampToBounds(lat, lng, b);
      const overHeight = c.height > MAX_REGION_ZOOM_DISTANCE_M;
      const under2D = is2DRef.current && c.height < MIN_2D_HEIGHT_M;
      // 忽略浮點來回轉換的微小誤差（< 1e-7 度 ≈ 1 cm）
      const moved = clamped.clamped && (Math.abs(clamped.lat - lat) > 1e-7 || Math.abs(clamped.lng - lng) > 1e-7);
      if (!moved && !overHeight && !under2D) return;
      const nextHeight = is2DRef.current
        ? clamp2DHeight(c.height, MIN_2D_HEIGHT_M, MAX_REGION_ZOOM_DISTANCE_M)
        : Math.min(c.height, MAX_REGION_ZOOM_DISTANCE_M);
      viewer.camera.setView({
        destination: Cartesian3.fromDegrees(
          moved ? clamped.lng : lng,
          moved ? clamped.lat : lat,
          nextHeight,
        ),
        orientation: is2DRef.current
          ? { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 }
          : {
              heading: viewer.camera.heading,
              pitch: viewer.camera.pitch,
              roll: viewer.camera.roll,
            },
      });
    };
    scene.postRender.addEventListener(onPostRender);

    return () => {
      disposed = true;
      ro?.disconnect();
      applyLayerRef.current = null;
      appliedLayerKeyRef.current = null;
      zoomStepRef.current = null;
      if (controlRefRef.current) controlRefRef.current.current = null;
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
      scene.preRender.removeEventListener(onPreRender);
      scene.postRender.removeEventListener(onPostRender);
      routeColorPoolRef.current.entries = [];
      routeColorPoolRef.current.tweenStartMs = 0;
      carBillboardsRef.current = [];
      carCollectionRef.current = null;
      if (!carCollection.isDestroyed() && !scene.isDestroyed()) scene.primitives.remove(carCollection);
      riderEntitiesRef.current.clear();
      supportEntities.current.clear();
      trailEntitiesRef.current.clear();
      tilesetRef.current = null;
      viewerRef.current = null;
      if (!viewer.isDestroyed()) viewer.destroy();
    };
    // 金鑰改變時重建整個 viewer
  }, [config.googleMapsApiKey, config.cesiumIonToken]);

  const denseRoute = useMemo(
    () => (route && route.points.length >= 2 ? densifyRoute(route.points, 30) : null),
    [route],
  );
  const trafficActive = useMemo(
    () =>
      Boolean(
        denseRoute &&
          (showTraffic ?? mapData?.layers.traffic ?? false) &&
          traffic &&
          hasActiveTrafficData(traffic.segments),
      ),
    [denseRoute, showTraffic, mapData?.layers.traffic, traffic],
  );

  // ── 路線基底：貼地深色描邊與起終點 ──
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !route || route.points.length < 2 || !denseRoute) return;
    const toPositions = (pts: readonly { lat: number; lng: number }[]) =>
      Cartesian3.fromDegreesArray(pts.flatMap((p) => [p.lng, p.lat]));
    const added: Entity[] = [];
    // 深色描邊讓路線在影像上清楚
    added.push(
      viewer.entities.add({
        polyline: {
          positions: toPositions(denseRoute),
          width: 10,
          material: Color.fromCssColorString(mapPalette().casing).withAlpha(0.7),
          clampToGround: true,
          classificationType: ClassificationType.BOTH,
          zIndex: 0,
        },
      }),
    );
    const marker = (p: { lat: number; lng: number }, text: string, color: string) =>
      viewer.entities.add({
        position: Cartesian3.fromDegrees(p.lng, p.lat),
        point: {
          pixelSize: 12,
          color: Color.fromCssColorString(color),
          outlineColor: Color.WHITE,
          outlineWidth: 2,
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text,
          font: '600 14px system-ui, "PingFang TC", sans-serif',
          fillColor: Color.fromCssColorString(mapPalette().labelFill),
          outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
          outlineWidth: 4,
          style: LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: VerticalOrigin.BOTTOM,
          pixelOffset: new Cartesian2(0, -12),
          eyeOffset: new Cartesian3(0, 0, -0.3),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    added.push(marker(route.points[0]!, '起點', mapPalette().start));
    added.push(marker(route.points.at(-1)!, '終點', mapPalette().end));

    // 沒有追蹤目標時，把整條路線放進畫面
    if (followIdsRef.current.length === 0) {
      const bb = bboxOf(route.points)!;
      const pad = 0.15 * Math.max(bb.maxLat - bb.minLat, bb.maxLng - bb.minLng);
      viewer.camera.flyTo({
        destination: Rectangle.fromDegrees(bb.minLng - pad, bb.minLat - pad, bb.maxLng + pad, bb.maxLat + pad),
        duration: 0,
      });
    }
    return () => {
      if (viewer.isDestroyed()) return;
      for (const e of added) viewer.entities.remove(e);
      const pool = routeColorPoolRef.current;
      for (const e of pool.entries) viewer.entities.remove(e.entity);
      pool.entries = [];
      pool.tweenStartMs = 0;
    };
  }, [route, denseRoute, ready]);

  // ── 路線上色：開啟車流時改用路況色，否則用坡度色；更新時平滑換色 ──
  useEffect(() => {
    const viewer = viewerRef.current;
    const pool = routeColorPoolRef.current;
    if (!viewer || viewer.isDestroyed() || !denseRoute) {
      pool.entries = [];
      pool.tweenStartMs = 0;
      return;
    }

    const desiredRuns =
      trafficActive && traffic
        ? buildTrafficRouteRuns(denseRoute, traffic.segments).map((r) => ({
            startDistM: r.startDistM,
            endDistM: r.endDistM,
            color: r.color,
            dashed: r.dashed,
            points: r.points,
          }))
        : gradeRuns(denseRoute).map((r) => ({
            startDistM: r.points[0]!.distM,
            endDistM: r.points.at(-1)!.distM,
            color: GRADE_BANDS[r.band]!.color,
            dashed: false,
            points: r.points,
          }));

    const prev = pool.entries;
    const sameLayout =
      prev.length === desiredRuns.length &&
      desiredRuns.every((run, i) => {
        const e = prev[i]!;
        return (
          e.dashed === run.dashed &&
          Math.abs(e.startDistM - run.startDistM) < 1 &&
          Math.abs(e.endDistM - run.endDistM) < 1
        );
      });

    if (sameLayout && prev.length > 0) {
      let changed = false;
      for (let i = 0; i < prev.length; i++) {
        const entry = prev[i]!;
        const nextTarget = Color.fromCssColorString(desiredRuns[i]!.color);
        if (!Color.equals(entry.targetColor, nextTarget)) {
          Color.clone(entry.currentColor, entry.fromColor);
          entry.targetColor = nextTarget;
          changed = true;
        }
      }
      if (changed) pool.tweenStartMs = performance.now();
      return;
    }

    const toPositions = (pts: readonly { lat: number; lng: number }[]) =>
      Cartesian3.fromDegreesArray(pts.flatMap((p) => [p.lng, p.lat]));

    const findPrevColor = (midDistM: number): Color | null => {
      for (const e of prev) {
        if (midDistM >= e.startDistM && midDistM <= e.endDistM) return e.currentColor;
      }
      return null;
    };

    const nextEntries: ColoredRunEntry[] = [];
    let needsTween = false;
    for (const run of desiredRuns) {
      const targetColor = Color.fromCssColorString(run.color);
      const prevColor = prev.length > 0 ? findPrevColor((run.startDistM + run.endDistM) / 2) : null;
      const fromColor = prevColor ? Color.clone(prevColor) : Color.clone(targetColor);
      const currentColor = Color.clone(fromColor);
      if (!Color.equals(fromColor, targetColor)) needsTween = true;
      const colorProp = new ConstantProperty(currentColor);
      const material = run.dashed
        ? new PolylineDashMaterialProperty({ color: colorProp, dashLength: 16 })
        : new ColorMaterialProperty(colorProp);
      const entity = viewer.entities.add({
        polyline: {
          positions: toPositions(run.points),
          width: 6,
          material,
          clampToGround: true,
          classificationType: ClassificationType.BOTH,
          zIndex: 1,
        },
      });
      nextEntries.push({
        startDistM: run.startDistM,
        endDistM: run.endDistM,
        dashed: run.dashed,
        entity,
        colorProp,
        fromColor,
        currentColor,
        targetColor,
      });
    }

    for (const old of prev) viewer.entities.remove(old.entity);
    pool.entries = nextEntries;
    pool.tweenStartMs = needsTween ? performance.now() : 0;
  }, [denseRoute, trafficActive, traffic, ready]);

  // ── 模擬車 BillboardCollection 同步（不全部重生閃爍） ──
  useEffect(() => {
    const viewer = viewerRef.current;
    const carCol = carCollectionRef.current;
    const useRouteEle = activeLayer.kind === '3d' && activeLayer.mode !== 'flat';
    trafficDisplayRef.current = {
      active: Boolean(ready && trafficActive && route && route.points.length >= 2),
      routePoints: route?.points ?? null,
      useRouteEle,
    };

    if (!viewer || viewer.isDestroyed() || !carCol || carCol.isDestroyed()) return;
    if (!trafficActive || !traffic || !route || route.points.length < 2) {
      carCol.show = false;
      for (const b of carBillboardsRef.current) b.show = false;
      if (!traffic || !hasActiveTrafficData(traffic.segments)) trafficSimRef.current.clear();
      return;
    }

    trafficSimRef.current.sync(traffic.segments);
    const cars = trafficSimRef.current.vehicles;
    const pool = carBillboardsRef.current;
    const icon = trafficCarImage();
    while (pool.length < cars.length) {
      pool.push(
        carCol.add({
          position: new Cartesian3(),
          image: icon,
          width: 12,
          height: 18,
          heightReference: HeightReference.NONE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new DistanceDisplayCondition(0, TRAFFIC_DISPLAY_MAX_DIST_M),
          scaleByDistance: new NearFarScalar(250, 1.35, 8000, 0.45),
          show: false,
        }),
      );
    }

    const camHeadingRad = viewer.camera.heading;
    const posScratch = new Cartesian3();
    for (let i = 0; i < pool.length; i++) {
      const b = pool[i]!;
      if (i >= cars.length) {
        b.show = false;
        continue;
      }
      const car = cars[i]!;
      const loc = locateTrafficVehicle(route.points, car.distM, car.direction, {
        useRouteElevation: useRouteEle,
      });
      if (!loc) {
        b.show = false;
        continue;
      }
      b.position = Cartesian3.fromDegrees(loc.lng, loc.lat, loc.eleM, undefined, posScratch);
      b.rotation = camHeadingRad - CesiumMath.toRadians(loc.headingDeg);
      b.show = true;
    }
    carCol.show = cars.length > 0;
  }, [route, traffic, trafficActive, ready, activeLayer]);

  // ── 車手已騎軌跡（自由騎全段／路線模式偏離段；貼地折線，不蓋過車手光點與名字） ──
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed() || !ready) return;
    const map = trailEntitiesRef.current;
    const seen = new Set<string>();
    const casingCss = mapPalette().casing;

    const toPositions = (pts: readonly { lat: number; lng: number }[]) =>
      pts.map((p) => Cartesian3.fromDegrees(p.lng, p.lat));

    const removeEntry = (entry: TrailEntityEntry) => {
      viewer.entities.remove(entry.entity);
      if (entry.casing) viewer.entities.remove(entry.casing);
    };

    for (const trail of riderTrails) {
      const style = trailVisualStyle(trail.emphasis);
      for (let si = 0; si < trail.segments.length; si++) {
        const seg = trail.segments[si]!;
        if (seg.length < 2) continue;
        const key = `${trail.riderId}:${si}`;
        seen.add(key);
        const sig = trailSegmentSignature(seg);
        const existing = map.get(key);

        if (existing) {
          const zChanged = existing.emphasis !== trail.emphasis;
          if (zChanged) {
            removeEntry(existing);
            map.delete(key);
          } else {
            if (existing.sig !== sig) {
              const positions = toPositions(seg);
              existing.entity.polyline!.positions = new ConstantProperty(positions);
              if (existing.casing) {
                existing.casing.polyline!.positions = new ConstantProperty(positions);
              }
              existing.sig = sig;
            }
            if (existing.color !== trail.color) {
              existing.entity.polyline!.material = new ColorMaterialProperty(
                Color.fromCssColorString(trail.color).withAlpha(style.alpha),
              );
              existing.color = trail.color;
            }
            continue;
          }
        }

        const positions = toPositions(seg);
        const casing =
          style.casingWidth !== null
            ? viewer.entities.add({
                id: `rider-trail-casing:${key}`,
                polyline: {
                  positions,
                  width: style.casingWidth,
                  material: Color.fromCssColorString(casingCss).withAlpha(style.casingAlpha),
                  clampToGround: true,
                  classificationType: ClassificationType.BOTH,
                  zIndex: style.casingZIndex,
                },
              })
            : null;
        const entity = viewer.entities.add({
          id: `rider-trail:${key}`,
          polyline: {
            positions,
            width: style.width,
            material: Color.fromCssColorString(trail.color).withAlpha(style.alpha),
            clampToGround: true,
            classificationType: ClassificationType.BOTH,
            zIndex: style.zIndex,
          },
        });
        map.set(key, { entity, casing, sig, color: trail.color, emphasis: trail.emphasis });
      }
    }

    for (const [key, entry] of map) {
      if (!seen.has(key)) {
        removeEntry(entry);
        map.delete(key);
      }
    }
  }, [riderTrails, ready]);

  // 補給車只在地圖上顯示，不交給車手動態、跟拍或選取邏輯。
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const entities = supportEntities.current;
    const seen = new Set<string>();
    for (const v of supportVehicles ?? []) {
      if (!hasSupportPosition(v)) continue;
      seen.add(v.id);
      const prev = entities.get(v.id);
      if (prev && prev.vehicle.color === v.color && prev.vehicle.name === v.name) {
        if (prev.vehicle.lat !== v.lat || prev.vehicle.lng !== v.lng) {
          prev.entity.position = new ConstantPositionProperty(Cartesian3.fromDegrees(v.lng, v.lat));
          prev.vehicle = v;
        }
        continue;
      }
      if (prev) viewer.entities.remove(prev.entity);
      const entity = viewer.entities.add({
        position: Cartesian3.fromDegrees(v.lng, v.lat),
        billboard: {
          image: supportCarImage(v.color),
          width: 36, height: 32,
          verticalOrigin: VerticalOrigin.BOTTOM,
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: v.name,
          font: 'bold 14px system-ui, "PingFang TC", sans-serif',
          showBackground: true,
          backgroundColor: Color.fromCssColorString('#0f172a').withAlpha(0.9),
          backgroundPadding: new Cartesian2(6, 4),
          fillColor: Color.WHITE,
          verticalOrigin: VerticalOrigin.TOP,
          pixelOffset: new Cartesian2(0, 5),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      entities.set(v.id, { entity, vehicle: v });
    }
    for (const [id, entry] of entities) {
      if (seen.has(id)) continue;
      viewer.entities.remove(entry.entity);
      entities.delete(id);
    }
  }, [supportVehicles, ready]);

  // ── 車手光點 ──
  useEffect(() => {
    const viewer = viewerRef.current;
    motionRef.current.update(riders, performance.now());
    if (!viewer) return;
    const map = riderEntitiesRef.current;
    const markerImage = solidMarkers ? spectatorMarkerImage : glowImage;
    const seen = new Set<string>();
    for (const r of riders) {
      seen.add(r.id);
      const online = r.online !== false;
      const existing = map.get(r.id);
      if (existing) {
        if (existing.color !== r.color || existing.online !== online) {
          existing.entity.billboard!.image = new ConstantProperty(markerImage(r.color, !online));
          existing.color = r.color;
          existing.online = online;
        }
        const label = r.label ?? '';
        if (existing.label !== label && existing.entity.label) {
          existing.entity.label.text = new ConstantProperty(label);
          existing.label = label;
        }
        continue;
      }
      const id = r.id;
      const motion = motionRef.current;
      const entity = viewer.entities.add({
        id: solidMarkers ? `spectator-rider:${id}` : undefined,
        position: new CallbackPositionProperty((_time, result) => {
          const s = motion.sample(id, performance.now());
          return s ? Cartesian3.fromDegrees(s.lng, s.lat, 0, undefined, result) : undefined;
        }, false),
        billboard: {
          image: markerImage(r.color, !online),
          width: solidMarkers ? 30 : 40,
          height: solidMarkers ? 30 : 40,
          eyeOffset: new Cartesian3(0, 0, -0.8),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          scaleByDistance: solidMarkers ? undefined : new NearFarScalar(500, 1.2, 40_000, 0.5),
        },
        label: solidMarkers ? undefined : {
          text: r.label ?? '',
          backgroundColor: Color.fromCssColorString(mapPalette().plateBg),
          backgroundPadding: new Cartesian2(5, 3),
          font: '600 13px system-ui, "PingFang TC", sans-serif',
          fillColor: Color.fromCssColorString(mapPalette().labelFill),
          outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
          outlineWidth: 4,
          style: LabelStyle.FILL_AND_OUTLINE,
          horizontalOrigin: HorizontalOrigin.CENTER,
          verticalOrigin: VerticalOrigin.BOTTOM,
          pixelOffset: new Cartesian2(0, -20),
          eyeOffset: new Cartesian3(0, 0, -0.8),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      map.set(id, { entity, color: r.color, online, label: r.label ?? '' });
    }
    for (const [id, re] of map) {
      if (!seen.has(id)) {
        viewer.entities.remove(re.entity);
        map.delete(id);
      }
    }
  }, [riders, ready, solidMarkers]);

  useEffect(() => {
    const viewer = viewerRef.current;
    const rider = focusedMarkerId && riderEntitiesRef.current.get(focusedMarkerId);
    if (!viewer || !rider) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // The ring shares the moving billboard position and stays in screen pixels in both scenes.
    const ring = viewer.entities.add({
      id: `spectator-ring:${focusedMarkerId}`,
      position: rider.entity.position,
      point: {
        color: Color.TRANSPARENT,
        outlineColor: Color.WHITE,
        outlineWidth: 2,
        pixelSize: reducedMotion ? 36 : new CallbackProperty(() => 36 + 5 * Math.sin(performance.now() / 240), false),
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Infinity,
      },
    });
    return () => { if (!viewer.isDestroyed()) viewer.entities.remove(ring); };
  }, [focusedMarkerId, ready]);

  const onPickMarker = spectatorMarkers?.onPick;
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!ready || !viewer || !onPickMarker) return;
    const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction(({ position }: { position: Cartesian2 }) => {
      const id = viewer.scene.pick(position)?.id?.id;
      if (typeof id !== 'string') return;
      const match = /^spectator-(?:ring|rider):(.+)$/.exec(id);
      if (match) onPickMarker(match[1]!);
    }, ScreenSpaceEventType.LEFT_CLICK);
    return () => { handler.destroy(); };
  }, [onPickMarker, ready]);

  // ── 跳轉：光點與鏡頭直接就位 ──
  useEffect(() => {
    if (jumpKey === undefined) return;
    for (const id of motionRef.current.ids()) motionRef.current.snap(id);
    followerRef.current.reset();
  }, [jumpKey]);

  const currentPose = (): CameraPose | null => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return null;
    const c = viewer.camera.positionCartographic;
    return {
      lat: CesiumMath.toDegrees(c.latitude),
      lng: CesiumMath.toDegrees(c.longitude),
      heightM: c.height,
      headingDeg: CesiumMath.toDegrees(viewer.camera.heading),
      pitchDeg: CesiumMath.toDegrees(viewer.camera.pitch),
    };
  };

  // 追蹤目標換人時重設平滑狀態；觀戰室則從目前鏡頭平滑飛過去
  const followKey = followIds.join(',');
  const prevFollowRef = useRef<readonly string[]>([]);
  useEffect(() => {
    const prev = prevFollowRef.current;
    prevFollowRef.current = followIds;
    if (smoothRetarget && followIds.length > 0) {
      // 集團成員小幅變動（多一人、少一人）時中心幾乎沒動：不重設，讓原本的平滑自然跟上
      const now = performance.now();
      const a = centerOf(prev, (id) => motionRef.current.sample(id, now));
      const b = centerOf(followIds, (id) => motionRef.current.sample(id, now));
      if (a && b && horizontalDistM(a, b) < RETARGET_MIN_M) return;
      const pose = currentPose();
      if (pose) {
        followerRef.current.retargetFromPose(pose);
        return;
      }
    }
    followerRef.current.reset();
  }, [followKey]);

  // 開始繞圈（或換中心）：從目前鏡頭飛過去，起始方位取目前鏡頭的方位
  const orbitKey = orbit ? `${orbit.lat.toFixed(6)},${orbit.lng.toFixed(6)}` : '';
  useEffect(() => {
    if (!orbit) return;
    const pose = currentPose();
    orbitCamRef.current.start(pose, pose?.headingDeg ?? 0);
  }, [orbitKey]);

  // 受控模式：外部把 tracking 改回 true 時，從使用者目前的視角飛回去
  useEffect(() => {
    if (!controlled) return;
    const was = trackingRef.current;
    trackingRef.current = trackingProp;
    syncCameraController();
    if (trackingProp && !was) {
      const pose = currentPose();
      if (orbitRef.current) {
        orbitCamRef.current.start(pose, pose?.headingDeg ?? 0);
        return;
      }
      if (pose) followerRef.current.retargetFromPose(pose, 1.6);
    }
  }, [trackingProp]);

  // 追蹤狀態、目標有無或國家範圍改變時，同步 Cesium 控制器開關
  const boundsKey = bounds ? `${bounds.south},${bounds.west},${bounds.north},${bounds.east}` : '';
  useEffect(() => {
    syncCameraController();
  }, [tracking, trackingProp, followKey, orbitKey, boundsKey, ready]);

  // 圖層切換（3D ↔ 2D 或 2D 換底圖）：原地切換不重建 Viewer
  useEffect(() => {
    if (!applyLayerRef.current) return;
    if (appliedLayerKeyRef.current === effectiveLayerKey) return;
    void applyLayerRef.current(effectiveLayer);
  }, [effectiveLayerKey]);

  const resumeTracking = () => {
    const pose = currentPose();
    if (pose) followerRef.current.resumeFromPose(pose);
    setTrackingBoth(true);
  };

  const badgeClass = activeLayer.kind === '2d' ? 'ge-mode-2d' : `ge-mode-${activeLayer.mode}`;
  const badgeText = activeLayer.kind === '2d' ? mapLayerLabel(activeLayer) : MODE_LABEL[activeLayer.mode];

  return (
    <div className={`ge-viewer ${className ?? ''}`}>
      <div ref={containerRef} className="ge-viewer-canvas" />
      {spectatorMarkers && (
        <div className="sp-rider-labels" data-compact={spectatorMarkers.compact}>
          {riders.map((r) => r.spectatorLabel && (
            <RiderLabel
              key={`${jumpKey ?? 'live'}:${r.id}`}
              id={r.id}
              color={r.color}
              label={r.spectatorLabel}
              nodes={labelNodes.current}
              onPick={spectatorMarkers.onPick}
            />
          ))}
        </div>
      )}
      {!captureMode && (
        <div className={`ge-mode-badge ${badgeClass}`} role="status">
          {badgeText}
          {modeError ? (
            <small>{modeError}</small>
          ) : (
            activeLayer.kind === '3d' && activeLayer.mode === 'flat' && (
              <small>未設定地圖金鑰，地表為平面，沒有地形起伏</small>
            )
          )}
        </div>
      )}
      {!controlled && !tracking && followIds.length > 0 && (
        <Button variant="primary" className="ge-resume" onClick={resumeTracking}>
          回到追蹤
        </Button>
      )}
      {selected && mapData ? (
        <SelectedMapItemCard
          item={selected}
          routePoints={mapData.routePoints}
          onClose={clearSelected}
          onPinCamera={mapData.onPinCamera}
        />
      ) : null}
    </div>
  );
}
