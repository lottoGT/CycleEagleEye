/**
 * 3D 檢視器（Cesium）的沿線資料圖層（補給點、CCTV、天氣、沿線路名與鄉鎮市區）與點擊資訊卡。
 * 所有圖示與標籤都貼地（CLAMP_TO_GROUND），點擊不中斷自動追蹤；車手標籤優先序高於路名。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  BillboardCollection,
  Cartesian2,
  Cartesian3,
  ClassificationType,
  Color,
  ColorGeometryInstanceAttribute,
  DistanceDisplayCondition,
  Entity,
  GeometryInstance,
  GroundPolylineGeometry,
  GroundPolylinePrimitive,
  HeightReference,
  HorizontalOrigin,
  LabelCollection,
  LabelGraphics,
  LabelStyle,
  Material,
  NearFarScalar,
  PolylineColorAppearance,
  PolylineMaterialAppearance,
  PrimitiveCollection,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  VerticalOrigin,
  type Viewer,
} from 'cesium';
import {
  densifyRoute,
  windDirectionName,
  type CctvCamera,
  type Poi,
  type RoadAlert,
  type RoutePoint,
  type RouteRoadLabelsResponse,
  type WeatherSample,
} from '@cgel/shared';
import { Button } from '../../ui/index.js';
import { CctvLightbox } from './CctvLightbox.js';
import { useCctvFrame } from './RouteCctvPanel.js';
import {
  AI_TOOLTIP,
  BICYCLE_IMPACT_META,
  alertTypeKind,
  alertTypeLabel,
  formatAiDetailText,
  formatAiPrimaryLabel,
  formatAlertRouteKm,
  safeOfficialUrls,
} from './roadAlerts.js';
import {
  ROAD_ALERT_LABEL_MAX_DIST_M,
  ROAD_ALERT_POINT_HEIGHT_OFFSET_M,
  ROAD_ALERT_POINT_MAX_DIST_M,
  buildRoadAlerts3dPlan,
  type RoadAlertEventWindow,
  type RoadAlertPointSymbol,
  type RoadAlertVisualStyle,
} from './roadAlerts3d.js';
import {
  CESIUM_DETAIL_MAX_DISTANCE_M,
  ROAD_SHIELD_PALETTE,
  buildRoadLabels,
  type PlacedRoadLabel,
} from './roadLabels.js';
import {
  CALM_WIND_COLOR,
  GOOGLE_MAPS_LABEL,
  formatTime,
  googleMapsLink,
  km,
  poiBranchName,
  poiStyle,
  rainLevel,
  tempLevel,
  visiblePois,
  windBlowToDeg,
  windColor,
  windOnRoute,
  type Layers,
  type PoiStyle,
  type RainLevel,
  type TempIconKind,
} from './present.js';
import { RainIndicator, Thermometer, WindCompass } from './WeatherGlyphs.js';
import { mapPalette } from '../../mapPalette.js';

export interface CesiumMapDataInput {
  pois: readonly Poi[];
  cameras: readonly CctvCamera[];
  weather: readonly WeatherSample[];
  roadLabels?: RouteRoadLabelsResponse | null;
  roadAlerts?: readonly RoadAlert[];
  eventWindow?: RoadAlertEventWindow | null;
  routePoints: readonly RoutePoint[];
  layers: Layers;
  onPinCamera?: (camera: CctvCamera) => void;
  /** 桌面戰情版面：點道路管制時不跳出地圖上的小卡片，改由情報欄捲動高亮 */
  suppressAlertCard?: boolean;
  onSelectRoadAlert?: (alert: RoadAlert) => void;
  highlightedAlertId?: string | null;
  highlightedCameraId?: string | null;
}

export type SelectedMapItem =
  | { kind: 'poi'; poi: Poi }
  | { kind: 'cctv'; camera: CctvCamera }
  | { kind: 'weather'; sample: WeatherSample }
  | { kind: 'roadAlert'; alert: RoadAlert; inEventWindow: boolean };

const iconCache = new Map<string, HTMLCanvasElement>();

function poiCanvas(style: PoiStyle): HTMLCanvasElement {
  const key = `poi:${style.bg}:${style.fg}:${style.ring}:${style.glyph}`;
  const hit = iconCache.get(key);
  if (hit) return hit;
  const size = 48;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const r = size / 2 - 4;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
  ctx.fillStyle = style.bg;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = style.ring;
  ctx.stroke();
  ctx.fillStyle = style.fg;
  ctx.font = `700 ${style.glyph.length > 1 ? 16 : 20}px system-ui, "PingFang TC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(style.glyph, size / 2, size / 2 + 1);
  iconCache.set(key, c);
  return c;
}

function badgeCanvas(style: PoiStyle): HTMLCanvasElement {
  const badge = style.badge ?? style.glyph;
  const key = `badge:${style.bg}:${style.fg}:${style.ring}:${badge}`;
  const hit = iconCache.get(key);
  if (hit) return hit;
  const w = 104;
  const h = 52;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const pad = 4;
  ctx.beginPath();
  ctx.roundRect(pad, pad, w - pad * 2, h - pad * 2, (h - pad * 2) / 2);
  ctx.fillStyle = style.bg;
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = style.ring;
  ctx.stroke();
  ctx.fillStyle = style.fg;
  ctx.font = `700 ${badge.length >= 3 ? 22 : 24}px system-ui, "PingFang TC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badge, w / 2, h / 2 + 1, w - 20);
  iconCache.set(key, c);
  return c;
}

function cctvCanvas(): HTMLCanvasElement {
  const key = 'cctv';
  const hit = iconCache.get(key);
  if (hit) return hit;
  const size = 48;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = mapPalette().plateBg;
  ctx.strokeStyle = mapPalette().plateEdge;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(4, 4, size - 8, size - 8, 10);
  ctx.fill();
  ctx.stroke();
  // 攝影機幾何圖形
  ctx.fillStyle = mapPalette().plateEdge;
  ctx.beginPath();
  ctx.roundRect(12, 16, 17, 16, 3);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(29, 20);
  ctx.lineTo(37, 15);
  ctx.lineTo(37, 33);
  ctx.lineTo(29, 28);
  ctx.closePath();
  ctx.fill();
  iconCache.set(key, c);
  return c;
}

function drawCanvasSnowflake(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 3);
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(0, r);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawCanvasFireball(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.bezierCurveTo(r * 0.9, -r * 0.2, r * 0.95, r * 0.85, 0, r);
  ctx.bezierCurveTo(-r * 0.95, r * 0.85, -r * 0.9, -r * 0.2, 0, -r);
  ctx.fill();
  ctx.fillStyle = '#fef08a';
  ctx.beginPath();
  ctx.arc(0, r * 0.25, r * 0.36, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** 風向、氣溫、雨的色階（present.ts）是為深底設計的，淺色主題也維持深色圓盤，不然淡色箭頭看不清楚 */
const WEATHER_PLATE_BG = 'rgba(11, 17, 32, 0.92)';
const WEATHER_PLATE_INNER = '#0b1120';

function weatherCanvas(
  color: string,
  toDeg: number | null,
  calm: boolean,
  rain: RainLevel,
  tempIcon: TempIconKind,
  tempColor: string,
): HTMLCanvasElement {
  const bucket = toDeg === null ? 'none' : String(Math.round(toDeg / 15) * 15);
  const key = `wx:${color}:${bucket}:${calm}:${rain}:${tempIcon}:${tempColor}`;
  const hit = iconCache.get(key);
  if (hit) return hit;
  const size = 56;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.beginPath();
  ctx.arc(mid, mid, 21, 0, Math.PI * 2);
  ctx.fillStyle = WEATHER_PLATE_BG;
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = color;
  ctx.stroke();
  if (toDeg !== null && !calm) {
    ctx.save();
    ctx.translate(mid, mid);
    ctx.rotate((toDeg * Math.PI) / 180);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(8, 10);
    ctx.lineTo(0, 5);
    ctx.lineTo(-8, 10);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  } else if (calm) {
    ctx.beginPath();
    ctx.arc(mid, mid, 5, 0, Math.PI * 2);
    ctx.fillStyle = CALM_WIND_COLOR;
    ctx.fill();
  }
  if (tempIcon !== 'none') {
    const bx = 11;
    const by = 11;
    ctx.beginPath();
    ctx.arc(bx, by, 9.5, 0, Math.PI * 2);
    ctx.fillStyle = WEATHER_PLATE_INNER;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = tempColor;
    ctx.stroke();
    if (tempIcon === 'snowflake') drawCanvasSnowflake(ctx, bx, by, 5.2, tempColor);
    else drawCanvasFireball(ctx, bx, by, 5.5, tempColor);
  }
  if (rain === 'rain' || rain === 'possible') {
    const rx = size - 11;
    const ry = 11;
    ctx.beginPath();
    ctx.arc(rx, ry, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = WEATHER_PLATE_INNER;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(rx, ry - 4.8);
    ctx.bezierCurveTo(rx + 4.5, ry + 0.5, rx + 4, ry + 4.8, rx, ry + 4.8);
    ctx.bezierCurveTo(rx - 4, ry + 4.8, rx - 4.5, ry + 0.5, rx, ry - 4.8);
    if (rain === 'rain') {
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
    } else {
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
  }
  iconCache.set(key, c);
  return c;
}

const ROAD_EYE_OFFSET = new Cartesian3(0, 0, 0.6);
const AREA_EYE_OFFSET = new Cartesian3(0, 0, 1.0);
const ROAD_ALERT_PICK_PREFIX = 'road-alert:';
const ROAD_ALERT_CORRIDOR_WIDTH_PX = 22;
const ROAD_ALERT_CORRIDOR_RIM_WIDTH_PX = 28;
const ROAD_ALERT_CORRIDOR_ACTIVE_RIM_WIDTH_PX = 31;

function alertPointCanvas(
  symbol: RoadAlertPointSymbol,
  style: RoadAlertVisualStyle,
  inEventWindow: boolean,
): HTMLCanvasElement {
  const key = `alert:${symbol}:${style.color}:${style.borderColor}:${inEventWindow ? 1 : 0}`;
  const hit = iconCache.get(key);
  if (hit) return hit;

  const size = 64;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;

  // 活動時段衝突時加上醒目亮黃光環
  if (inEventWindow) {
    ctx.beginPath();
    ctx.arc(mid, mid, 29, 0, Math.PI * 2);
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  if (symbol === '⚠') {
    // 警告三角
    ctx.beginPath();
    ctx.moveTo(mid, 9);
    ctx.lineTo(54, 52);
    ctx.lineTo(10, 52);
    ctx.closePath();
    ctx.fillStyle = style.color;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#1c1002';
    ctx.beginPath();
    ctx.roundRect(mid - 2.6, 22, 5.2, 15, 2.5);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(mid, 43.5, 3, 0, Math.PI * 2);
    ctx.fill();
  } else if (symbol === '🚧') {
    // 施工圓菱牌＋斜紋橫槓
    ctx.beginPath();
    ctx.arc(mid, mid, 23, 0, Math.PI * 2);
    ctx.fillStyle = style.color;
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#1c1002';
    ctx.beginPath();
    ctx.roundRect(15, 24, 34, 12, 3);
    ctx.fill();
    ctx.fillStyle = '#fef08a';
    for (let x = 18; x < 45; x += 10) {
      ctx.beginPath();
      ctx.moveTo(x, 24);
      ctx.lineTo(x + 5, 24);
      ctx.lineTo(x + 1, 36);
      ctx.lineTo(x - 4, 36);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#1c1002';
    ctx.fillRect(21, 36, 3.5, 9);
    ctx.fillRect(39.5, 36, 3.5, 9);
  } else if (symbol === '⛔') {
    // 禁止進入紅牌
    ctx.beginPath();
    ctx.arc(mid, mid, 23, 0, Math.PI * 2);
    ctx.fillStyle = style.color;
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(18, mid - 4, 28, 8, 3);
    ctx.fill();
  } else {
    // 資訊圓牌
    ctx.beginPath();
    ctx.arc(mid, mid, 22, 0, Math.PI * 2);
    ctx.fillStyle = style.color;
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(mid, 21, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(mid - 2.6, 27, 5.2, 16, 2.5);
    ctx.fill();
  }

  iconCache.set(key, c);
  return c;
}

function dedupPositions(pts: readonly RoutePoint[]): Cartesian3[] {
  const out: Cartesian3[] = [];
  let prevLat: number | null = null;
  let prevLng: number | null = null;
  for (const p of pts) {
    if (prevLat !== null && prevLng !== null) {
      if (Math.abs(p.lat - prevLat) < 1e-6 && Math.abs(p.lng - prevLng) < 1e-6) continue;
    }
    out.push(Cartesian3.fromDegrees(p.lng, p.lat));
    prevLat = p.lat;
    prevLng = p.lng;
  }
  return out;
}

function roadLabelGraphics(
  road: PlacedRoadLabel,
  text: string,
  nearM: number,
  farM: number,
): LabelGraphics.ConstructorOptions {
  const base: LabelGraphics.ConstructorOptions = {
    text,
    horizontalOrigin: HorizontalOrigin.CENTER,
    verticalOrigin: VerticalOrigin.CENTER,
    heightReference: HeightReference.CLAMP_TO_GROUND,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
    distanceDisplayCondition: new DistanceDisplayCondition(nearM, farM),
    eyeOffset: ROAD_EYE_OFFSET,
    scaleByDistance: new NearFarScalar(600, 1.06, 120_000, 0.86),
  };

  if (road.roadClass === 'local') {
    return {
      ...base,
      font: '700 13px system-ui, "PingFang TC", "Noto Sans TC", sans-serif',
      fillColor: Color.fromCssColorString(mapPalette().labelFill),
      outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
      outlineWidth: 5,
      style: LabelStyle.FILL_AND_OUTLINE,
    };
  }

  const pal = ROAD_SHIELD_PALETTE[road.roadClass];
  if (road.roadClass === 'county') {
    return {
      ...base,
      font: '700 12.5px system-ui, "PingFang TC", "Noto Sans TC", sans-serif',
      fillColor: Color.fromCssColorString(pal.fg),
      style: LabelStyle.FILL,
      showBackground: true,
      backgroundColor: Color.fromCssColorString(pal.bg).withAlpha(0.96),
      backgroundPadding: new Cartesian2(7, 4),
    };
  }

  return {
    ...base,
    font: '700 12.5px system-ui, "PingFang TC", "Noto Sans TC", sans-serif',
    fillColor: Color.fromCssColorString(pal.fg),
    outlineColor: Color.fromCssColorString('#020617'),
    outlineWidth: 2,
    style: LabelStyle.FILL_AND_OUTLINE,
    showBackground: true,
    backgroundColor: Color.fromCssColorString(pal.bg).withAlpha(0.95),
    backgroundPadding: new Cartesian2(8, 4),
  };
}

export function useCesiumMapLayers(
  viewerRef: RefObject<Viewer | null>,
  ready: boolean,
  input?: CesiumMapDataInput,
  useRouteElevation = true,
) {
  const [selected, setSelected] = useState<SelectedMapItem | null>(null);
  const inputRef = useRef(input);
  inputRef.current = input;
  const metaRef = useRef(new Map<Entity, SelectedMapItem>());
  const primitiveMetaRef = useRef(new Map<string, SelectedMapItem>());
  const alertPrimitivesRef = useRef<{
    corridors: PrimitiveCollection;
    billboards: BillboardCollection;
    labels: LabelCollection;
    pulsingMats: Material[];
  } | null>(null);
  const placedLabels = useMemo(
    () => (input?.roadLabels ? buildRoadLabels(input.routePoints, input.roadLabels) : { roads: [], areas: [] }),
    [input?.routePoints, input?.roadLabels],
  );
  const roadAlertsPlan = useMemo(
    () =>
      input?.roadAlerts && input.roadAlerts.length > 0 && input.routePoints.length >= 2
        ? buildRoadAlerts3dPlan(input.roadAlerts, input.routePoints, input.eventWindow ?? null)
        : { corridors: [], points: [], drawableCount: 0 },
    [input?.roadAlerts, input?.routePoints, input?.eventWindow?.startsAt, input?.eventWindow?.endsAt],
  );

  // 初始化批次 Primitive／BillboardCollection 容器並於點擊時用 drillPick 辨識 Entity 與 Primitive
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const scene = viewer.scene;

    const corridors = new PrimitiveCollection();
    const billboards = new BillboardCollection({ scene });
    const labels = new LabelCollection({ scene });
    scene.groundPrimitives.add(corridors, 0);
    scene.primitives.add(billboards);
    scene.primitives.add(labels);
    const state = { corridors, billboards, labels, pulsingMats: [] as Material[] };
    alertPrimitivesRef.current = state;

    const reducedMotion =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    const onPreRender = () => {
      if (viewer.isDestroyed()) return;
      // 確保道路管制走廊永遠位於路線底層，不蓋掉路況或坡度色
      if (corridors.length > 0 && scene.groundPrimitives.length > 0 && scene.groundPrimitives.get(0) !== corridors) {
        scene.groundPrimitives.lowerToBottom(corridors);
      }
      if (!reducedMotion && state.pulsingMats.length > 0) {
        const pulse = 0.55 + 0.43 * (0.5 + 0.5 * Math.sin(performance.now() * 0.0055));
        for (const mat of state.pulsingMats) {
          const c = mat.uniforms.color as Color | undefined;
          if (c) c.alpha = pulse;
        }
      }
    };
    scene.preRender.addEventListener(onPreRender);

    const handlePickedItem = (item: SelectedMapItem) => {
      if (item.kind === 'roadAlert') {
        inputRef.current?.onSelectRoadAlert?.(item.alert);
        if (inputRef.current?.suppressAlertCard) {
          setSelected(null);
          return;
        }
      } else if (item.kind === 'cctv') {
        inputRef.current?.onPinCamera?.(item.camera);
        if (inputRef.current?.suppressAlertCard) {
          setSelected(null);
          return;
        }
      }
      setSelected(item);
    };

    const handler = new ScreenSpaceEventHandler(scene.canvas);
    handler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const hits = scene.drillPick(movement.position, 8) as { id?: unknown }[];
        for (const hit of hits) {
          if (hit?.id instanceof Entity) {
            const item = metaRef.current.get(hit.id);
            if (item) {
              handlePickedItem(item);
              return;
            }
          } else if (typeof hit?.id === 'string') {
            const item = primitiveMetaRef.current.get(hit.id);
            if (item) {
              handlePickedItem(item);
              return;
            }
          }
        }
        setSelected(null);
      } catch {
        setSelected(null);
      }
    }, ScreenSpaceEventType.LEFT_CLICK);

    return () => {
      scene.preRender.removeEventListener(onPreRender);
      if (!handler.isDestroyed()) handler.destroy();
      state.pulsingMats = [];
      alertPrimitivesRef.current = null;
      primitiveMetaRef.current.clear();
      if (!viewer.isDestroyed() && !scene.isDestroyed()) {
        if (!corridors.isDestroyed()) scene.groundPrimitives.remove(corridors);
        if (!billboards.isDestroyed()) scene.primitives.remove(billboards);
        if (!labels.isDestroyed()) scene.primitives.remove(labels);
      }
    };
  }, [viewerRef, ready]);

  // 繪製 POI、CCTV、天氣實體
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed() || !input) return;
    const added: Entity[] = [];
    const meta = metaRef.current;
    meta.clear();

    const add = (opts: Entity.ConstructorOptions, item: SelectedMapItem) => {
      const entity = viewer.entities.add(opts);
      added.push(entity);
      meta.set(entity, item);
    };

    const pois = visiblePois(input.pois, input.layers);
    for (const poi of pois) {
      const style = poiStyle(poi);
      const isBadge = style.badge !== null;
      const branch = isBadge ? poiBranchName(poi) : null;
      const labelText = poi.category === 'favorite' ? poi.name : branch;
      add(
        {
          position: Cartesian3.fromDegrees(poi.lng, poi.lat),
          billboard: {
            image: isBadge ? badgeCanvas(style) : poiCanvas(style),
            width: isBadge ? 52 : 28,
            height: isBadge ? 26 : 28,
            heightReference: HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
            scaleByDistance: new NearFarScalar(500, 1.15, 35_000, 0.55),
          },
          label: labelText
            ? {
                text: labelText,
                font: '600 12px system-ui, "PingFang TC", sans-serif',
                fillColor: Color.fromCssColorString(mapPalette().labelFill),
                outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
                outlineWidth: 4,
                style: LabelStyle.FILL_AND_OUTLINE,
                horizontalOrigin: HorizontalOrigin.CENTER,
                verticalOrigin: VerticalOrigin.BOTTOM,
                pixelOffset: new Cartesian2(0, -18),
                heightReference: HeightReference.CLAMP_TO_GROUND,
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
                distanceDisplayCondition: new DistanceDisplayCondition(0, poi.category === 'favorite' ? 8000 : 1500),
              }
            : undefined,
        },
        { kind: 'poi', poi },
      );
    }

    if (input.layers.cctv) {
      const img = cctvCanvas();
      for (const cam of input.cameras) {
        add(
          {
            position: Cartesian3.fromDegrees(cam.lng, cam.lat),
            billboard: {
              image: img,
              width: 26,
              height: 26,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              scaleByDistance: new NearFarScalar(500, 1.15, 35_000, 0.55),
            },
          },
          { kind: 'cctv', camera: cam },
        );
      }
    }

    if (input.layers.weather) {
      for (const sample of input.weather) {
        const wind = input.routePoints.length >= 2 ? windOnRoute(input.routePoints, sample) : null;
        const rain = rainLevel(sample);
        const color = windColor(wind);
        const temp = tempLevel(sample.tempC);
        const isCalm = wind?.feel === 'calm';
        const toDeg = sample.windSpeedMps !== null && !isCalm ? windBlowToDeg(sample.windFromDeg) : null;
        const text = sample.tempC !== null ? `${Math.round(sample.tempC)}°` : '';
        add(
          {
            position: Cartesian3.fromDegrees(sample.lng, sample.lat),
            billboard: {
              image: weatherCanvas(color, toDeg, isCalm, rain, temp.icon, temp.color),
              width: 30,
              height: 30,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              scaleByDistance: new NearFarScalar(800, 1.15, 45_000, 0.6),
            },
            label: text
              ? {
                  text,
                  font: '700 11px system-ui, "PingFang TC", sans-serif',
                  fillColor: Color.fromCssColorString(mapPalette().labelFill),
                  outlineColor: Color.fromCssColorString(mapPalette().labelOutline),
                  outlineWidth: 3,
                  style: LabelStyle.FILL_AND_OUTLINE,
                  horizontalOrigin: HorizontalOrigin.CENTER,
                  verticalOrigin: VerticalOrigin.BOTTOM,
                  pixelOffset: new Cartesian2(0, -18),
                  heightReference: HeightReference.CLAMP_TO_GROUND,
                  disableDepthTestDistance: Number.POSITIVE_INFINITY,
                  distanceDisplayCondition: new DistanceDisplayCondition(0, 15_000),
                }
              : undefined,
          },
          { kind: 'weather', sample },
        );
      }
    }

    if (input.layers.roads) {
      for (const area of placedLabels.areas) {
        added.push(
          viewer.entities.add({
            position: Cartesian3.fromDegrees(area.lng, area.lat),
            label: {
              text: area.spacedName,
              font: '600 19px system-ui, "PingFang TC", "Noto Sans TC", sans-serif',
              fillColor: Color.fromCssColorString(mapPalette().labelFill).withAlpha(0.78),
              outlineColor: Color.fromCssColorString(mapPalette().labelOutline).withAlpha(0.8),
              outlineWidth: 4,
              style: LabelStyle.FILL_AND_OUTLINE,
              horizontalOrigin: HorizontalOrigin.CENTER,
              verticalOrigin: VerticalOrigin.BOTTOM,
              pixelOffset: new Cartesian2(0, -32),
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              distanceDisplayCondition: new DistanceDisplayCondition(area.nearDistanceM, area.farDistanceM),
              eyeOffset: AREA_EYE_OFFSET,
              scaleByDistance: new NearFarScalar(3_500, 1.06, 140_000, 0.88),
            },
          }),
        );
      }

      for (const road of placedLabels.roads) {
        const pos = Cartesian3.fromDegrees(road.lng, road.lat);
        if (road.compactText !== null && road.compactText !== road.fullText && road.farDistanceM > CESIUM_DETAIL_MAX_DISTANCE_M) {
          added.push(
            viewer.entities.add({
              position: pos,
              label: roadLabelGraphics(road, road.compactText, CESIUM_DETAIL_MAX_DISTANCE_M + 0.1, road.farDistanceM),
            }),
            viewer.entities.add({
              position: pos,
              label: roadLabelGraphics(road, road.fullText, road.nearDistanceM, CESIUM_DETAIL_MAX_DISTANCE_M),
            }),
          );
        } else {
          added.push(
            viewer.entities.add({
              position: pos,
              label: roadLabelGraphics(road, road.fullText, road.nearDistanceM, road.farDistanceM),
            }),
          );
        }
      }
    }

    return () => {
      meta.clear();
      if (viewer.isDestroyed()) return;
      for (const e of added) viewer.entities.remove(e);
    };
  }, [viewerRef, ready, input?.pois, input?.cameras, input?.weather, input?.routePoints, input?.layers, placedLabels]);

  // 繪製道路管制走廊（GroundPolylinePrimitive 批次）與點狀事件（BillboardCollection + LabelCollection）
  useEffect(() => {
    const viewer = viewerRef.current;
    const state = alertPrimitivesRef.current;
    const pMeta = primitiveMetaRef.current;
    if (!viewer || viewer.isDestroyed() || !state) return;

    const clearAlerts = () => {
      pMeta.clear();
      state.pulsingMats = [];
      if (!state.corridors.isDestroyed()) state.corridors.removeAll();
      if (!state.billboards.isDestroyed()) state.billboards.removeAll();
      if (!state.labels.isDestroyed()) state.labels.removeAll();
    };

    clearAlerts();
    if (!input || !input.layers.roadAlerts || roadAlertsPlan.drawableCount === 0) {
      return clearAlerts;
    }

    const groundSupported = GroundPolylinePrimitive.isSupported(viewer.scene);
    const fillInstances: GeometryInstance[] = [];
    const rimGroups = new Map<
      string,
      { borderColor: string; inEventWindow: boolean; instances: GeometryInstance[] }
    >();

    for (const c of roadAlertsPlan.corridors) {
      if (!groundSupported) continue;
      const dense = densifyRoute(c.points, 30);
      const positions = dedupPositions(dense);
      if (positions.length < 2) continue;

      const pickId = `${ROAD_ALERT_PICK_PREFIX}${c.alert.id}`;
      pMeta.set(pickId, { kind: 'roadAlert', alert: c.alert, inEventWindow: c.inEventWindow });

      const fillAlpha = c.inEventWindow ? Math.min(0.48, c.style.corridorAlpha + 0.08) : c.style.corridorAlpha;
      const fillColor = Color.fromCssColorString(c.style.color).withAlpha(fillAlpha);

      fillInstances.push(
        new GeometryInstance({
          geometry: new GroundPolylineGeometry({ positions, width: ROAD_ALERT_CORRIDOR_WIDTH_PX }),
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(fillColor),
          },
          id: pickId,
        }),
      );

      const groupKey = `${c.style.borderColor}|${c.inEventWindow ? 1 : 0}`;
      let group = rimGroups.get(groupKey);
      if (!group) {
        group = { borderColor: c.style.borderColor, inEventWindow: c.inEventWindow, instances: [] };
        rimGroups.set(groupKey, group);
      }
      group.instances.push(
        new GeometryInstance({
          geometry: new GroundPolylineGeometry({
            positions,
            width: c.inEventWindow
              ? ROAD_ALERT_CORRIDOR_ACTIVE_RIM_WIDTH_PX
              : ROAD_ALERT_CORRIDOR_RIM_WIDTH_PX,
          }),
          id: pickId,
        }),
      );
    }

    // 外框虛線先加（更下層），半透明走廊帶加在其上，兩者皆低於路線實體（lowerToBottom）
    for (const group of rimGroups.values()) {
      const baseColor = Color.fromCssColorString(group.borderColor).withAlpha(group.inEventWindow ? 0.94 : 0.72);
      const material = Material.fromType('PolylineDash', {
        color: baseColor,
        gapColor: Color.TRANSPARENT,
        dashLength: 18,
      });
      if (group.inEventWindow) state.pulsingMats.push(material);
      state.corridors.add(
        new GroundPolylinePrimitive({
          geometryInstances: group.instances,
          appearance: new PolylineMaterialAppearance({ material }),
          classificationType: ClassificationType.BOTH,
          allowPicking: true,
        }),
      );
    }

    if (fillInstances.length > 0 && groundSupported) {
      state.corridors.add(
        new GroundPolylinePrimitive({
          geometryInstances: fillInstances,
          appearance: new PolylineColorAppearance(),
          classificationType: ClassificationType.BOTH,
          allowPicking: true,
        }),
      );
    }

    if (state.corridors.length > 0 && viewer.scene.groundPrimitives.length > 0) {
      viewer.scene.groundPrimitives.lowerToBottom(state.corridors);
    }

    // 點狀事件：BillboardCollection + LabelCollection（高度取路線點內插，絕不逐格 sampleHeight）
    const pointDistCond = new DistanceDisplayCondition(0, ROAD_ALERT_POINT_MAX_DIST_M);
    const labelDistCond = new DistanceDisplayCondition(0, ROAD_ALERT_LABEL_MAX_DIST_M);
    const pointScale = new NearFarScalar(500, 1.2, 35_000, 0.55);
    const labelScale = new NearFarScalar(500, 1.05, 12_000, 0.85);

    for (const pt of roadAlertsPlan.points) {
      const pickId = `${ROAD_ALERT_PICK_PREFIX}${pt.alert.id}`;
      pMeta.set(pickId, { kind: 'roadAlert', alert: pt.alert, inEventWindow: pt.inEventWindow });

      const hasEle = pt.eleM !== null && useRouteElevation;
      const heightM = hasEle ? pt.eleM! + ROAD_ALERT_POINT_HEIGHT_OFFSET_M : ROAD_ALERT_POINT_HEIGHT_OFFSET_M;
      const position = Cartesian3.fromDegrees(pt.lng, pt.lat, pt.eleM === null && useRouteElevation ? 0 : heightM);
      const heightRef =
        pt.eleM === null && useRouteElevation ? HeightReference.CLAMP_TO_GROUND : HeightReference.NONE;

      state.billboards.add({
        id: pickId,
        position,
        image: alertPointCanvas(pt.symbol, pt.style, pt.inEventWindow),
        width: pt.inEventWindow ? 38 : 34,
        height: pt.inEventWindow ? 38 : 34,
        heightReference: heightRef,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: pointDistCond,
        scaleByDistance: pointScale,
      });

      state.labels.add({
        id: pickId,
        position,
        text: `${pt.inEventWindow ? '⚠ ' : ''}${pt.shortLabel}`,
        font: '700 12px system-ui, "PingFang TC", "Noto Sans TC", sans-serif',
        fillColor: Color.WHITE,
        outlineColor: Color.fromCssColorString('#020617'),
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        showBackground: true,
        backgroundColor: Color.fromCssColorString(pt.style.borderColor).withAlpha(0.92),
        backgroundPadding: new Cartesian2(7, 4),
        horizontalOrigin: HorizontalOrigin.CENTER,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -24),
        heightReference: heightRef,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: labelDistCond,
        scaleByDistance: labelScale,
      });
    }

    return clearAlerts;
  }, [viewerRef, ready, roadAlertsPlan, input?.layers.roadAlerts, useRouteElevation]);

  // 高亮目前從情報欄或地圖點選的道路管制或 CCTV
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed() || !ready || !input) return;
    const added: Entity[] = [];

    if (input.highlightedCameraId) {
      const cam = input.cameras.find((c) => c.id === input.highlightedCameraId);
      if (cam) {
        added.push(
          viewer.entities.add({
            position: Cartesian3.fromDegrees(cam.lng, cam.lat),
            point: {
              pixelSize: 34,
              color: Color.fromCssColorString('#f97316').withAlpha(0.24),
              outlineColor: Color.fromCssColorString('#fbbf24'),
              outlineWidth: 3,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
          }),
        );
      }
    }

    if (input.highlightedAlertId) {
      const corridor = roadAlertsPlan.corridors.find((c) => c.alert.id === input.highlightedAlertId);
      if (corridor && corridor.points.length >= 2) {
        const dense = densifyRoute(corridor.points, 30);
        added.push(
          viewer.entities.add({
            polyline: {
              positions: Cartesian3.fromDegreesArray(dense.flatMap((p) => [p.lng, p.lat])),
              width: 14,
              material: Color.fromCssColorString('#fbbf24').withAlpha(0.75),
              clampToGround: true,
              classificationType: ClassificationType.BOTH,
              zIndex: 2,
            },
          }),
        );
      }
      const pt = roadAlertsPlan.points.find((p) => p.alert.id === input.highlightedAlertId);
      if (pt) {
        added.push(
          viewer.entities.add({
            position: Cartesian3.fromDegrees(pt.lng, pt.lat),
            point: {
              pixelSize: 42,
              color: Color.fromCssColorString('#fbbf24').withAlpha(0.24),
              outlineColor: Color.fromCssColorString('#fbbf24'),
              outlineWidth: 3,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
          }),
        );
      }
    }

    return () => {
      if (viewer.isDestroyed()) return;
      for (const e of added) viewer.entities.remove(e);
    };
  }, [
    viewerRef,
    ready,
    input?.highlightedAlertId,
    input?.highlightedCameraId,
    input?.cameras,
    roadAlertsPlan,
  ]);

  return { selected, clearSelected: () => setSelected(null) };
}

export function SelectedMapItemCard({
  item,
  routePoints,
  onClose,
  onPinCamera,
}: {
  item: SelectedMapItem;
  routePoints: readonly RoutePoint[];
  onClose: () => void;
  onPinCamera?: (camera: CctvCamera) => void;
}) {
  const frame = useCctvFrame(item.kind === 'cctv' ? item.camera.snapshotUrl : null);
  const [lightboxCam, setLightboxCam] = useState<CctvCamera | null>(null);

  if (item.kind === 'poi') {
    const { poi } = item;
    const style = poiStyle(poi);
    return (
      <div className="md-3d-card" role="dialog" aria-label={poi.name}>
        <div className="md-3d-card-head">
          <div>
            <span className="md-popup-badge" style={{ background: style.bg, color: style.fg }}>
              {style.label}
            </span>
            <div className="md-popup-title">{poi.name}</div>
          </div>
          <button type="button" className="md-3d-card-close" aria-label="關閉" onClick={onClose}>
            ✕
          </button>
        </div>
        {poi.note ? <div className="md-popup-note">{poi.note}</div> : null}
        <div className="md-popup-meta">
          里程 {km(poi.routeDistM)} · 離路線 {Math.round(poi.offRouteM)} m
        </div>
        <a {...googleMapsLink(poi)}>{GOOGLE_MAPS_LABEL}</a>
      </div>
    );
  }

  if (item.kind === 'cctv') {
    const { camera } = item;
    return (
      <>
        <div className="md-3d-card md-3d-card-cctv" role="dialog" aria-label={camera.name}>
          <div className="md-3d-card-head">
            <div>
              <div className="md-popup-title">{camera.name}</div>
              <div className="md-popup-meta">
                {camera.road ? `${camera.road} · ` : ''}里程 {km(camera.routeDistM)}
              </div>
            </div>
            <button type="button" className="md-3d-card-close" aria-label="關閉" onClick={onClose}>
              ✕
            </button>
          </div>
          <button
            type="button"
            className="md-cctv-frame md-cctv-clickable"
            data-state={frame.kind}
            aria-label={`放大檢視 ${camera.name}`}
            onClick={() => setLightboxCam(camera)}
          >
            {frame.kind === 'ok' ? <img src={frame.url} alt={`${camera.name} 即時畫面`} /> : null}
            {frame.kind === 'loading' ? <span className="md-muted">載入畫面…</span> : null}
            {frame.kind === 'error' ? <span className="md-cctv-error">{frame.message}</span> : null}
            <span className="md-cctv-zoom" aria-hidden="true">
              {camera.streamUrl ? '即時放大' : '放大'}
            </span>
            {frame.kind === 'ok' && frame.capturedAt ? <span className="md-cctv-time">{formatTime(frame.capturedAt)}</span> : null}
          </button>
          {onPinCamera ? (
            <Button size="sm" onClick={() => onPinCamera(camera)}>
              固定在 CCTV 面板
            </Button>
          ) : null}
        </div>
        {lightboxCam ? <CctvLightbox camera={lightboxCam} onClose={() => setLightboxCam(null)} /> : null}
      </>
    );
  }

  if (item.kind === 'roadAlert') {
    const { alert, inEventWindow } = item;
    const typeKind = alertTypeKind(alert);
    const typeLabel = alertTypeLabel(alert);
    const impact = BICYCLE_IMPACT_META[alert.bicycleImpact];
    const urls = safeOfficialUrls(alert);
    const descDiffers = alert.description.trim() !== '' && alert.description.trim() !== alert.title.trim();
    const ai = alert.aiAssessment ?? null;
    const aiLabel = ai ? formatAiPrimaryLabel(ai) : null;
    const aiDetail = ai ? formatAiDetailText(ai) : null;

    return (
      <div className="md-3d-card md-3d-card-alert" role="dialog" aria-label={`${alert.road} ${alert.title}`}>
        <div className="md-3d-card-head">
          <div className="md-alert-badges">
            <span className="md-alert-type" data-kind={typeKind}>
              {typeLabel}
            </span>
            <span className="md-alert-impact" data-tone={impact.tone}>
              {impact.label}
            </span>
            {alert.matchConfidence === 'possible' ? <span className="md-alert-possible">可能相關</span> : null}
            {aiLabel ? (
              <span className="md-alert-km md-alert-ai" title={AI_TOOLTIP}>
                {aiLabel}
              </span>
            ) : null}
          </div>
          <button type="button" className="md-3d-card-close" aria-label="關閉" onClick={onClose}>
            ✕
          </button>
        </div>

        {inEventWindow ? (
          <div className="md-alert-conflict" role="alert">
            ⚠ 活動時間在管制時段內
          </div>
        ) : null}

        <div className="md-alert-road-row">
          <strong>{alert.road}</strong>
          {alert.mileageRange ? <span className="md-alert-mileage">{alert.mileageRange}</span> : null}
        </div>
        <div className="md-popup-title">{alert.title}</div>
        {descDiffers ? <div className="md-popup-note">{alert.description}</div> : null}

        <dl className="md-alert-meta">
          <div>
            <dt>適用時段</dt>
            <dd>{alert.schedule.summary}</dd>
          </div>
          <div>
            <dt>單車影響</dt>
            <dd>{alert.bicycleNote ?? impact.label}</dd>
          </div>
          <div>
            <dt>路線里程</dt>
            <dd>{formatAlertRouteKm(alert)}</dd>
          </div>
          {alert.kind === 'fixed' && alert.lastVerified ? (
            <div>
              <dt>最後確認</dt>
              <dd>{alert.lastVerified}</dd>
            </div>
          ) : null}
          {aiDetail ? (
            <div>
              <dt>AI 參考</dt>
              <dd title={AI_TOOLTIP}>{aiDetail}</dd>
            </div>
          ) : null}
        </dl>

        {urls.length > 0 ? (
          <div className="md-alert-actions">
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
      </div>
    );
  }

  const { sample } = item;
  const wind = routePoints.length >= 2 ? windOnRoute(routePoints, sample) : null;
  const rain = rainLevel(sample);
  const color = windColor(wind);
  const sourceLabel = sample.kind === 'observation' ? '中央氣象署測站觀測' : 'Open-Meteo 預報';
  const summaryParts: string[] = [];
  if (wind) summaryParts.push(wind.text);
  else if (sample.windSpeedMps !== null) summaryParts.push(`風速 ${sample.windSpeedMps.toFixed(1)} m/s`);
  else summaryParts.push('無風速資料');
  if (sample.windFromDeg !== null) summaryParts.push(windDirectionName(sample.windFromDeg));

  return (
    <div className="md-3d-card" role="dialog" aria-label="沿線天氣">
      <div className="md-3d-card-head">
        <div>
          <span className="md-popup-badge md-popup-wx-badge" style={{ borderColor: color }}>
            <i className="md-popup-wx-dot" style={{ background: color }} />
            {sourceLabel}
          </span>
          <div className="md-popup-title">
            {sample.kind === 'observation' ? sample.stationName ?? '氣象測站' : `路線 ${km(sample.routeDistM)}`}
          </div>
        </div>
        <button type="button" className="md-3d-card-close" aria-label="關閉" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="md-wx-visuals md-wx-visuals-compact">
        <WindCompass sample={sample} wind={wind} compact />
        <Thermometer tempC={sample.tempC} compact />
        <RainIndicator sample={sample} rain={rain} compact />
      </div>
      <div className="md-wx-summary">{summaryParts.join(' · ')}</div>
      <div className="md-popup-meta">
        {sample.kind === 'observation' ? '觀測時間' : '預報時間'} {formatTime(sample.time)}
        {sample.kind === 'observation' && sample.offRouteM != null ? ` · 離路線 ${km(sample.offRouteM)}` : ''}
      </div>
    </div>
  );
}
