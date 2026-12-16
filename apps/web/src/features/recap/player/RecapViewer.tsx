/**
 * 活動回顧專用的 Cesium 3D 畫面。
 *
 * 重用 features/god-eye 的底圖設定、坡度路線著色與鏡頭演算法（followPose、keepAboveGround、OrbitCamera）。
 * 與 GodEyeViewer 的差別：
 * - 所有光點、短尾跡與鏡頭位置皆直接對應 RecapTimelineState（純函式，不依賴 wall-clock 狀態）；
 * - 支援 ?render=1 固定步長渲染模式（useDefaultRenderLoop: false + 等待地形與影像圖磚載入完成）；
 * - 渲染模式嚴禁使用 Google Photorealistic 3D Tiles，並在畫面角落固定顯示版權標示。
 */
import '../../god-eye/cesiumBase.js';
import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  ClassificationType,
  Color,
  ConstantPositionProperty,
  ConstantProperty,
  Credit,
  createGooglePhotorealistic3DTileset,
  createWorldImageryAsync,
  createWorldTerrainAsync,
  EllipsoidTerrainProvider,
  Entity,
  HeightReference,
  HorizontalOrigin,
  Ion,
  ImageryLayer,
  LabelStyle,
  Math as CesiumMath,
  NearFarScalar,
  OpenStreetMapImageryProvider,
  SceneMode,
  SceneTransforms,
  UrlTemplateImageryProvider,
  VerticalOrigin,
  Viewer,
  WebMercatorProjection,
  type Cesium3DTileset,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  densifyRoute,
  RECAP_FINISH_ORBIT_MS,
  type RecapData,
  type RoutePoint,
} from '@cgel/shared';
import {
  followPose,
  keepAboveGround,
  OrbitCamera,
  type CameraPose,
} from '../../god-eye/cameraPose.js';
import { GRADE_BANDS, gradeRuns } from '../../god-eye/gradeColors.js';
import { mapPalette } from '../../../mapPalette.js';
import type { MapConfig } from '../../god-eye/mapConfig.js';
import type { ScreenAnchor } from './PhotoCard.js';
import {
  EOX_ATTRIBUTION,
  EOX_S2_2016_MAX_LEVEL,
  EOX_S2_2016_URL,
  basemapDefFor,
  recapAttributionText,
  resolveRecapLayer,
  type RecapLayerPlan,
} from './recapLayer.js';
import type { RecapTimelineState } from './timeline.js';

export interface RecapViewerHandle {
  /** 將 3D 場景同步到指定時間軸狀態；waitForTiles=true 時等待圖磚與單格繪製完成 */
  /** 回傳 true 表示地形與影像圖磚都載完（waitForTiles=false 時恆為 true）；逾時為 false */
  applyState: (state: RecapTimelineState, waitForTiles?: boolean) => Promise<boolean>;
  /** 取得目前使用中圖層的版權文字 */
  getAttribution: () => string;
}

export interface RecapViewerProps {
  config: MapConfig;
  data: RecapData & { leaderRiderId?: string | null };
  state: RecapTimelineState;
  renderMode: boolean;
  imageryParam?: string | null;
  onReady?: () => void;
  onPhotoAnchorChange?: (anchor: ScreenAnchor | null) => void;
}

/** 發光光點圖示快取（focus 車手較大且外圈加亮環） */
const glowCache = new Map<string, HTMLCanvasElement>();
function recapGlowImage(color: string, dim: boolean, focus: boolean): HTMLCanvasElement {
  const key = `${color}|${dim}|${focus}`;
  const hit = glowCache.get(key);
  if (hit) return hit;
  const size = focus ? 96 : 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  const css = Color.fromCssColorString(color);
  const rgba = (a: number) =>
    `rgba(${Math.round(css.red * 255)},${Math.round(css.green * 255)},${Math.round(css.blue * 255)},${a})`;
  const k = dim ? 0.35 : 1;
  g.addColorStop(0, `rgba(255,255,255,${k})`);
  g.addColorStop(focus ? 0.24 : 0.18, rgba(k));
  g.addColorStop(0.5, rgba(0.45 * k));
  g.addColorStop(1, rgba(0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  if (focus) {
    ctx.beginPath();
    ctx.arc(half, half, half * 0.44, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255,255,255,${0.92 * k})`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  glowCache.set(key, c);
  return c;
}

interface RiderVisual {
  dot: Entity;
  trail: Entity;
  color: string;
  online: boolean;
  isFocus: boolean;
  label: string;
  trailKey: string;
}

interface PhotoMarkerVisual {
  entity: Entity;
  active: boolean;
}

function buildRoutePoints(route: RecapData['route']): RoutePoint[] | null {
  if (!route || route.length < 2) return null;
  return route.map((p) => ({
    lat: p.lat,
    lng: p.lng,
    eleM: p.eleM,
    distM: p.distM,
    gradePct: 0,
  }));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export const RecapViewer = forwardRef<RecapViewerHandle, RecapViewerProps>(function RecapViewer(
  { config, data, state, renderMode, imageryParam, onReady, onPhotoAnchorChange },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const tilesetRef = useRef<Cesium3DTileset | null>(null);
  const riderVisualsRef = useRef(new Map<string, RiderVisual>());
  const photoVisualsRef = useRef(new Map<string, PhotoMarkerVisual>());
  const readyRef = useRef(false);
  const latestStateRef = useRef(state);
  latestStateRef.current = state;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onAnchorRef = useRef(onPhotoAnchorChange);
  onAnchorRef.current = onPhotoAnchorChange;
  const lastAnchorRef = useRef<ScreenAnchor | null>(null);

  const initialPlan = useMemo(
    () => resolveRecapLayer(config, { renderMode, imageryParam }),
    [config.googleMapsApiKey, config.cesiumIonToken, renderMode, imageryParam],
  );
  const [activeLayer, setActiveLayer] = useState<RecapLayerPlan>(initialPlan);
  const activeLayerRef = useRef(activeLayer);
  activeLayerRef.current = activeLayer;

  const groundAt = (viewer: Viewer, lat: number, lng: number, fallbackEleM: number | null): number | null => {
    const scene = viewer.scene;
    const carto = Cartographic.fromDegrees(lng, lat);
    if (tilesetRef.current && scene.sampleHeightSupported) {
      const h = scene.sampleHeight(carto);
      if (h !== undefined && Number.isFinite(h)) return h;
    }
    if (scene.globe.show) {
      const h = scene.globe.getHeight(carto);
      if (h !== undefined && Number.isFinite(h)) return h;
    }
    return fallbackEleM;
  };

  /** 依時間軸狀態同步所有車手光點、尾跡、照片標記與鏡頭（確定性純計算） */
  const syncScene = (viewer: Viewer, st: RecapTimelineState) => {
    if (viewer.isDestroyed()) return;

    // 1. 決定團體版要標記名字的領騎人或領先車手
    let leaderId: string | null = null;
    if (!data.focusRiderId && st.riders.length > 0) {
      const configuredLeader = data.leaderRiderId
        ? st.riders.find((r) => r.id === data.leaderRiderId && r.online)
        : undefined;
      if (configuredLeader) {
        leaderId = configuredLeader.id;
      } else {
        const candidates = st.riders.filter((r) => r.online);
        const pool = candidates.length > 0 ? candidates : st.riders;
        let best = pool[0]!;
        for (const r of pool) {
          if ((r.routeDistM ?? -Infinity) > (best.routeDistM ?? -Infinity)) best = r;
        }
        leaderId = best.id;
      }
    }

    // 2. 更新車手光點與尾跡
    const map = riderVisualsRef.current;
    const seen = new Set<string>();
    for (const r of st.riders) {
      seen.add(r.id);
      const labelText = r.isFocus || r.id === leaderId ? r.name : '';
      const dotPos = Cartesian3.fromDegrees(r.lng, r.lat, 0);
      const trailPositions =
        r.trail.length >= 2
          ? Cartesian3.fromDegreesArray(r.trail.flatMap((pt) => [pt.lng, pt.lat]))
          : [];
      const trailKey =
        r.trail.length >= 2
          ? `${r.trail.length}:${r.trail[0]!.lat.toFixed(6)},${r.trail[0]!.lng.toFixed(6)}:${r.trail[r.trail.length - 1]!.lat.toFixed(6)},${r.trail[r.trail.length - 1]!.lng.toFixed(6)}`
          : '';
      const existing = map.get(r.id);
      if (existing) {
        existing.dot.position = new ConstantPositionProperty(dotPos);
        if (
          existing.color !== r.color ||
          existing.online !== r.online ||
          existing.isFocus !== r.isFocus
        ) {
          existing.dot.billboard!.image = new ConstantProperty(recapGlowImage(r.color, !r.online, r.isFocus));
          const px = r.isFocus ? 54 : 36;
          existing.dot.billboard!.width = new ConstantProperty(px);
          existing.dot.billboard!.height = new ConstantProperty(px);
          existing.color = r.color;
          existing.online = r.online;
          existing.isFocus = r.isFocus;
        }
        if (existing.label !== labelText && existing.dot.label) {
          existing.dot.label.text = new ConstantProperty(labelText);
          existing.label = labelText;
        }
        existing.trail.show = trailKey !== '';
        if (trailKey !== existing.trailKey && existing.trail.polyline) {
          existing.trailKey = trailKey;
          if (trailPositions.length >= 2) {
            existing.trail.polyline.positions = new ConstantProperty(trailPositions);
          }
        }
        continue;
      }

      const px = r.isFocus ? 54 : 36;
      const dot = viewer.entities.add({
        position: dotPos,
        billboard: {
          image: recapGlowImage(r.color, !r.online, r.isFocus),
          width: px,
          height: px,
          eyeOffset: new Cartesian3(0, 0, r.isFocus ? -1.4 : -0.8),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          scaleByDistance: new NearFarScalar(400, 1.15, 35_000, 0.55),
        },
        label: {
          text: labelText,
          font: r.isFocus
            ? '700 14px system-ui, "PingFang TC", sans-serif'
            : '600 12px system-ui, "PingFang TC", sans-serif',
          fillColor: Color.fromCssColorString(mapPalette().labelFill),
          outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
          outlineWidth: 4,
          style: LabelStyle.FILL_AND_OUTLINE,
          horizontalOrigin: HorizontalOrigin.CENTER,
          verticalOrigin: VerticalOrigin.BOTTOM,
          pixelOffset: new Cartesian2(0, r.isFocus ? -26 : -18),
          eyeOffset: new Cartesian3(0, 0, -1.5),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      const trail = viewer.entities.add({
        show: trailPositions.length >= 2,
        polyline: {
          positions: trailPositions,
          width: r.isFocus ? 6 : 4,
          material: Color.fromCssColorString(r.color).withAlpha(r.isFocus ? 0.92 : 0.62),
          clampToGround: true,
          classificationType: ClassificationType.BOTH,
          zIndex: r.isFocus ? 4 : 3,
        },
      });
      map.set(r.id, {
        dot,
        trail,
        color: r.color,
        online: r.online,
        isFocus: r.isFocus,
        label: labelText,
        trailKey,
      });
    }
    for (const [id, vis] of map) {
      if (!seen.has(id)) {
        viewer.entities.remove(vis.dot);
        viewer.entities.remove(vis.trail);
        map.delete(id);
      }
    }

    // 3. 更新照片標記高亮
    const activePhotoId = st.activePhoto?.photo.id ?? null;
    for (const [photoId, pv] of photoVisualsRef.current) {
      const isActive = photoId === activePhotoId;
      if (pv.active !== isActive && pv.entity.point) {
        pv.active = isActive;
        pv.entity.point.pixelSize = new ConstantProperty(isActive ? 16 : 9);
        pv.entity.point.color = new ConstantProperty(
          Color.fromCssColorString(isActive ? '#f59e0b' : mapPalette().labelFill),
        );
        pv.entity.point.outlineWidth = new ConstantProperty(isActive ? 3 : 2);
      }
    }

    // 4. 計算並設定鏡頭（確定性純計算，終點階段重用 OrbitCamera）
    const cam = st.camera;
    const sampleGround = (lat: number, lng: number) => groundAt(viewer, lat, lng, null);
    let pose: CameraPose;
    if (cam.kind === 'orbit') {
      const centerH = groundAt(viewer, cam.lat, cam.lng, cam.eleM) ?? 0;
      const orbitCam = new OrbitCamera({
        rangeM: cam.rangeM,
        pitchDeg: cam.pitchDeg,
        periodS: RECAP_FINISH_ORBIT_MS / 1000,
      });
      const startSeed = cam.orbitStartPose;
      const startPose = startSeed
        ? keepAboveGround(
            followPose(
              {
                lat: startSeed.lat,
                lng: startSeed.lng,
                heightM: groundAt(viewer, startSeed.lat, startSeed.lng, startSeed.eleM) ?? 0,
                headingDeg: startSeed.headingDeg,
              },
              startSeed.headingDeg,
              { rangeM: startSeed.rangeM, pitchDeg: startSeed.pitchDeg },
            ),
            {
              lat: startSeed.lat,
              lng: startSeed.lng,
              heightM: groundAt(viewer, startSeed.lat, startSeed.lng, startSeed.eleM) ?? 0,
              headingDeg: startSeed.headingDeg,
            },
            null,
          )
        : null;
      orbitCam.start(startPose, startSeed?.headingDeg ?? 0);
      const elapsedS = cam.orbitProgress * (RECAP_FINISH_ORBIT_MS / 1000);
      pose = orbitCam.update(
        { lat: cam.lat, lng: cam.lng, heightM: centerH, headingDeg: null },
        elapsedS,
        sampleGround,
      );
    } else {
      const targetH = groundAt(viewer, cam.lat, cam.lng, cam.eleM) ?? 0;
      const target = { lat: cam.lat, lng: cam.lng, heightM: targetH, headingDeg: cam.headingDeg };
      pose = followPose(target, cam.headingDeg, { rangeM: cam.rangeM, pitchDeg: cam.pitchDeg });
      pose = keepAboveGround(pose, target, sampleGround(pose.lat, pose.lng));
    }

    viewer.camera.setView({
      destination: Cartesian3.fromDegrees(pose.lng, pose.lat, pose.heightM),
      orientation: {
        heading: CesiumMath.toRadians(pose.headingDeg),
        pitch: CesiumMath.toRadians(pose.pitchDeg),
        roll: 0,
      },
    });

    // 5. 更新照片光點的螢幕錨點座標
    if (st.activePhoto) {
      const ph = st.activePhoto.photo;
      const h = groundAt(viewer, ph.lat, ph.lng, null) ?? 0;
      const win = SceneTransforms.worldToWindowCoordinates(
        viewer.scene,
        Cartesian3.fromDegrees(ph.lng, ph.lat, h),
      );
      const nextAnchor =
        win && Number.isFinite(win.x) && Number.isFinite(win.y) ? { x: win.x, y: win.y } : null;
      const prev = lastAnchorRef.current;
      if (
        (!nextAnchor && prev) ||
        (nextAnchor && (!prev || Math.abs(nextAnchor.x - prev.x) > 1 || Math.abs(nextAnchor.y - prev.y) > 1))
      ) {
        lastAnchorRef.current = nextAnchor;
        onAnchorRef.current?.(nextAnchor);
      }
    } else if (lastAnchorRef.current !== null) {
      lastAnchorRef.current = null;
      onAnchorRef.current?.(null);
    }
  };

  /** 強制刷新 Cesium 單格並視需要等待地形與影像圖磚全部載入 */
  const renderAndWaitTiles = async (viewer: Viewer, st: RecapTimelineState, waitForTiles: boolean): Promise<boolean> => {
    if (viewer.isDestroyed()) return false;
    syncScene(viewer, st);
    viewer.resize();
    viewer.clock.tick();
    viewer.dataSourceDisplay.update(viewer.clock.currentTime);
    viewer.scene.render();

    if (!waitForTiles) return true;

    const deadline = performance.now() + 8000;
    let stableCount = 0;
    let loaded = false;
    while (performance.now() < deadline) {
      if (viewer.isDestroyed()) return false;
      const displayReady = viewer.dataSourceDisplay.update(viewer.clock.currentTime);
      const globeReady = !viewer.scene.globe.show || viewer.scene.globe.tilesLoaded;
      const tilesetReady = !tilesetRef.current || tilesetRef.current.tilesLoaded;
      if (displayReady && globeReady && tilesetReady) {
        stableCount++;
        if (stableCount >= 4) {
          loaded = true;
          break;
        }
      } else {
        stableCount = 0;
      }
      await sleep(60);
      if (viewer.isDestroyed()) return false;
      // 地形載入後重新算一次地面高度與錨點，避免鑽地或錨點偏移
      syncScene(viewer, st);
      viewer.clock.tick();
      viewer.dataSourceDisplay.update(viewer.clock.currentTime);
      viewer.scene.render();
    }

    if (viewer.isDestroyed()) return false;
    syncScene(viewer, st);
    viewer.clock.tick();
    viewer.dataSourceDisplay.update(viewer.clock.currentTime);
    viewer.scene.render();
    await nextFrame();
    return loaded;
  };

  useImperativeHandle(
    ref,
    () => ({
      applyState: async (st: RecapTimelineState, waitForTiles = false) => {
        latestStateRef.current = st;
        const viewer = viewerRef.current;
        if (!viewer || viewer.isDestroyed()) return false;
        return renderAndWaitTiles(viewer, st, waitForTiles);
      },
      getAttribution: () => recapAttributionText(activeLayerRef.current),
    }),
    [],
  );

  // 建立 Cesium Viewer、載入底圖／地形與靜態圖徵（路線與照片點）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    readyRef.current = false;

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
      sceneMode: SceneMode.SCENE3D,
      mapProjection: new WebMercatorProjection(),
      baseLayer: false,
      terrainProvider: new EllipsoidTerrainProvider(),
      useDefaultRenderLoop: !renderMode,
      requestRenderMode: false,
      contextOptions: {
        webgl: { preserveDrawingBuffer: renderMode },
      },
    });
    viewerRef.current = viewer;

    const scene = viewer.scene;
    scene.globe.depthTestAgainstTerrain = true;
    scene.backgroundColor = Color.fromCssColorString(mapPalette().sceneBg);
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;
    // 回顧動畫由時間軸主導鏡頭；避免使用者誤觸打亂畫面
    if (renderMode) {
      scene.screenSpaceCameraController.enableInputs = false;
    }

    const addOsmImagery = () => {
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.add(
        new ImageryLayer(
          new OpenStreetMapImageryProvider({
            url: 'https://tile.openstreetmap.org/',
            maximumLevel: 19,
            credit: new Credit('© OpenStreetMap contributors', true),
          }),
        ),
      );
    };

    const addEoxImagery = () => {
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.add(
        new ImageryLayer(
          new UrlTemplateImageryProvider({
            url: EOX_S2_2016_URL,
            maximumLevel: EOX_S2_2016_MAX_LEVEL,
            credit: new Credit(EOX_ATTRIBUTION, true),
          }),
        ),
      );
    };

    const addBasemapImagery = (id: 'osm' | 'cyclosm' | 'topo' | 'eox') => {
      if (id === 'eox') {
        addEoxImagery();
        return;
      }
      if (id === 'osm') {
        addOsmImagery();
        return;
      }
      const def = basemapDefFor(id);
      viewer.imageryLayers.removeAll();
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
    };

    const setupBasemap = async () => {
      const plan = resolveRecapLayer(config, { renderMode, imageryParam });

      // 一般網頁模式才允許嘗試 Google 3D Tiles
      if (plan.useGoogle3D && !renderMode) {
        try {
          const tileset = await createGooglePhotorealistic3DTileset({
            key: config.googleMapsApiKey,
            onlyUsingWithGoogleGeocoder: true,
          });
          if (disposed || viewer.isDestroyed()) {
            if (!tileset.isDestroyed()) tileset.destroy();
            return;
          }
          scene.globe.show = false;
          tileset.enableCollision = true;
          scene.primitives.add(tileset);
          tilesetRef.current = tileset;
          setActiveLayer({ useGoogle3D: true, useWorldTerrain: false, imagery: 'osm' });
          return;
        } catch {
          // 降級到 Cesium World Terrain 或 OSM
        }
      }

      if (disposed || viewer.isDestroyed()) return;
      scene.globe.show = true;

      let terrainOk = false;
      if (plan.useWorldTerrain && config.cesiumIonToken) {
        Ion.defaultAccessToken = config.cesiumIonToken;
        try {
          const terrain = await createWorldTerrainAsync();
          if (disposed || viewer.isDestroyed()) return;
          viewer.terrainProvider = terrain;
          terrainOk = true;
        } catch {
          viewer.terrainProvider = new EllipsoidTerrainProvider();
        }
      }

      let finalImagery = plan.imagery;
      if (plan.imagery === 'ion' && config.cesiumIonToken) {
        Ion.defaultAccessToken = config.cesiumIonToken;
        try {
          const provider = await createWorldImageryAsync();
          if (disposed || viewer.isDestroyed()) return;
          viewer.imageryLayers.removeAll();
          viewer.imageryLayers.add(new ImageryLayer(provider));
        } catch {
          finalImagery = renderMode ? 'eox' : 'osm';
          addBasemapImagery(finalImagery);
        }
      } else {
        const bm = plan.imagery === 'ion' ? (renderMode ? 'eox' : 'osm') : plan.imagery;
        finalImagery = bm;
        addBasemapImagery(bm);
      }

      if (!disposed) {
        setActiveLayer({
          useGoogle3D: false,
          useWorldTerrain: terrainOk,
          imagery: finalImagery,
        });
      }
    };

    const addStaticEntities = () => {
      const routePoints = buildRoutePoints(data.route);
      if (routePoints) {
        const dense = densifyRoute(routePoints, 30);
        const toPositions = (pts: readonly { lat: number; lng: number }[]) =>
          Cartesian3.fromDegreesArray(pts.flatMap((p) => [p.lng, p.lat]));
        viewer.entities.add({
          polyline: {
            positions: toPositions(dense),
            width: 10,
            material: Color.fromCssColorString(mapPalette().casing).withAlpha(0.72),
            clampToGround: true,
            classificationType: ClassificationType.BOTH,
            zIndex: 0,
          },
        });
        for (const run of gradeRuns(dense)) {
          viewer.entities.add({
            polyline: {
              positions: toPositions(run.points),
              width: 6,
              material: Color.fromCssColorString(GRADE_BANDS[run.band]!.color),
              clampToGround: true,
              classificationType: ClassificationType.BOTH,
              zIndex: 1,
            },
          });
        }
        const addEndPin = (p: { lat: number; lng: number }, text: string, color: string) =>
          viewer.entities.add({
            position: Cartesian3.fromDegrees(p.lng, p.lat),
            point: {
              pixelSize: 11,
              color: Color.fromCssColorString(color),
              outlineColor: Color.WHITE,
              outlineWidth: 2,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
            label: {
              text,
              font: '700 13px system-ui, "PingFang TC", sans-serif',
              fillColor: Color.fromCssColorString(mapPalette().labelFill),
              outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
              outlineWidth: 4,
              style: LabelStyle.FILL_AND_OUTLINE,
              verticalOrigin: VerticalOrigin.BOTTOM,
              pixelOffset: new Cartesian2(0, -12),
              eyeOffset: new Cartesian3(0, 0, -0.4),
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
          });
        addEndPin(routePoints[0]!, '起點', mapPalette().start);
        addEndPin(routePoints[routePoints.length - 1]!, '終點', mapPalette().end);
      }

      // 照片座標標記
      for (const photo of data.photos) {
        const entity = viewer.entities.add({
          position: Cartesian3.fromDegrees(photo.lng, photo.lat),
          point: {
            pixelSize: 9,
            color: Color.fromCssColorString(mapPalette().labelFill),
            outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
            outlineWidth: 2,
            heightReference: HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
        photoVisualsRef.current.set(photo.id, { entity, active: false });
      }
    };

    void (async () => {
      await setupBasemap();
      if (disposed || viewer.isDestroyed()) return;
      addStaticEntities();
      await renderAndWaitTiles(viewer, latestStateRef.current, renderMode);
      if (disposed || viewer.isDestroyed()) return;
      readyRef.current = true;
      onReadyRef.current?.();
    })();

    return () => {
      disposed = true;
      readyRef.current = false;
      riderVisualsRef.current.clear();
      photoVisualsRef.current.clear();
      tilesetRef.current = null;
      viewerRef.current = null;
      if (!viewer.isDestroyed()) viewer.destroy();
    };
  }, [config.googleMapsApiKey, config.cesiumIonToken, renderMode, imageryParam, data]);

  // 一般播放模式：state 改變時同步 Cesium 場景
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed() || !readyRef.current || renderMode) return;
    syncScene(viewer, state);
  }, [state, renderMode]);

  const attribution = recapAttributionText(activeLayer);

  return (
    <div className="rc-viewer">
      <div ref={containerRef} className="rc-viewer-canvas" />
      <div className="rc-attribution" role="contentinfo" aria-label="地圖版權標示">
        {attribution}
      </div>
    </div>
  );
});
