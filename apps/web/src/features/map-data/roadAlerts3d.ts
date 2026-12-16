/**
 * 道路管制與即時事件的 3D 地圖圖像化純邏輯（過濾、走廊切片、點位內插、顏色與標籤）。
 * 不依賴 Cesium 或 DOM，方便單元測試。
 */
import {
  positionAtDistance,
  sliceByDistance,
  type BicycleImpact,
  type RoadAlert,
  type RoutePoint,
} from '@cgel/shared';
import { BICYCLE_IMPACT_META, alertTypeKind, isEventInAlertSchedule } from './roadAlerts.js';

/** AI 判讀低於此門檻不畫在 3D 地圖上（仍保留在文字清單） */
export const ROAD_ALERT_AI_MIN_PROB = 0.2;

/** 點狀事件圖示在 Cesium 中的可視距離（公尺） */
export const ROAD_ALERT_POINT_MAX_DIST_M = 45_000;
/** 點狀事件短標籤的可視距離（公尺） */
export const ROAD_ALERT_LABEL_MAX_DIST_M = 12_000;
/** 高度偏移（公尺），避免貼地 icon 切入路面 */
export const ROAD_ALERT_POINT_HEIGHT_OFFSET_M = 8;

export type RoadAlertPointSymbol = '⛔' | '🚧' | '⚠' | 'ℹ';

export interface RoadAlertVisualStyle {
  color: string;
  borderColor: string;
  corridorAlpha: number;
  priority: number;
  defaultSymbol: RoadAlertPointSymbol;
  textColor: string;
  legendKind: 'prohibited' | 'restricted' | 'unaffected';
}

const IMPACT_STYLES: Record<BicycleImpact, RoadAlertVisualStyle> = {
  prohibited: {
    color: '#ef4444',
    borderColor: '#b91c1c',
    corridorAlpha: 0.38,
    priority: 4,
    defaultSymbol: '⛔',
    textColor: '#ffffff',
    legendKind: 'prohibited',
  },
  restricted: {
    color: '#f59e0b',
    borderColor: '#b45309',
    corridorAlpha: 0.34,
    priority: 3,
    defaultSymbol: '🚧',
    textColor: '#1c1002',
    legendKind: 'restricted',
  },
  caution: {
    color: '#f59e0b',
    borderColor: '#d97706',
    corridorAlpha: 0.3,
    priority: 2,
    defaultSymbol: '⚠',
    textColor: '#1c1002',
    legendKind: 'restricted',
  },
  unaffected: {
    color: '#3b82f6',
    borderColor: '#1d4ed8',
    corridorAlpha: 0.22,
    priority: 1,
    defaultSymbol: 'ℹ',
    textColor: '#ffffff',
    legendKind: 'unaffected',
  },
};

export function roadAlertVisualStyle(impact: BicycleImpact): RoadAlertVisualStyle {
  return IMPACT_STYLES[impact];
}

export function roadAlertColor(impact: BicycleImpact): string {
  return IMPACT_STYLES[impact].color;
}

export function roadAlertPointSymbol(
  alert: Pick<RoadAlert, 'bicycleImpact' | 'eventCategory' | 'title'>,
): RoadAlertPointSymbol {
  if (alert.bicycleImpact === 'prohibited') return '⛔';
  const text = `${alert.eventCategory ?? ''} ${alert.title}`;
  if (/施工|養護|災修|整點放行|輪放|刨鋪/.test(text)) return '🚧';
  if (alert.bicycleImpact === 'unaffected') return 'ℹ';
  return '⚠';
}

/** 產出精簡的地圖短標籤（例如「132K+300 施工」、「台21線 落石」） */
export function formatRoadAlertShortLabel(
  alert: Pick<RoadAlert, 'road' | 'mileageRange' | 'eventCategory' | 'title' | 'bicycleImpact'>,
): string {
  const mileage = alert.mileageRange?.split(/[（(]/)[0]?.trim() || null;
  const cat = alert.eventCategory?.trim() || null;
  let tag: string | null = cat && cat !== '固定管制' && cat !== '即時事件' ? cat : null;
  if (!tag) {
    const m = /(施工|落石|坍方|封閉|管制|事故|積水|結冰)/.exec(alert.title);
    tag = m ? m[1]! : BICYCLE_IMPACT_META[alert.bicycleImpact].label;
  }
  const raw = mileage ? `${mileage} ${tag}` : `${alert.road} ${tag}`;
  return raw.length > 18 ? `${raw.slice(0, 17)}…` : raw;
}

/**
 * 判斷一筆管制或事件是否應畫在 3D 地圖上：
 * - 「可能相關新聞」（無精準位置）不畫在地圖上
 * - AI 判讀 relevantProb < 0.2 或 onRouteProb < 0.2 不畫
 * - 沒有任何路線里程或經緯度座標不畫
 */
export function shouldDrawRoadAlertOnMap(alert: RoadAlert): boolean {
  if (alertTypeKind(alert) === 'news') return false;
  const ai = alert.aiAssessment;
  if (ai?.relevantProb != null && ai.relevantProb < ROAD_ALERT_AI_MIN_PROB) return false;
  if (ai?.onRouteProb != null && ai.onRouteProb < ROAD_ALERT_AI_MIN_PROB) return false;
  if (alert.routeKm === null && (alert.lat == null || alert.lng == null)) return false;
  return true;
}

export interface RoadAlertEventWindow {
  startsAt: number | null;
  endsAt: number | null;
}

export interface RoadAlertCorridor3d {
  alert: RoadAlert;
  points: RoutePoint[];
  style: RoadAlertVisualStyle;
  inEventWindow: boolean;
}

export interface RoadAlertPoint3d {
  alert: RoadAlert;
  lat: number;
  lng: number;
  eleM: number | null;
  symbol: RoadAlertPointSymbol;
  shortLabel: string;
  style: RoadAlertVisualStyle;
  inEventWindow: boolean;
}

export interface RoadAlerts3dPlan {
  corridors: RoadAlertCorridor3d[];
  points: RoadAlertPoint3d[];
  drawableCount: number;
}

function compareLayerOrder(
  a: { style: RoadAlertVisualStyle; inEventWindow: boolean },
  b: { style: RoadAlertVisualStyle; inEventWindow: boolean },
): number {
  if (a.style.priority !== b.style.priority) return a.style.priority - b.style.priority;
  return Number(a.inEventWindow) - Number(b.inEventWindow);
}

/**
 * 從 RoadAlert 清單與路線點位算出 3D 要繪製的走廊區段與點狀事件。
 * 點狀高度直接內插路線點的 `eleM`，供 3D 圖層免 `sampleHeight` 直接定位。
 */
export function buildRoadAlerts3dPlan(
  alerts: readonly RoadAlert[],
  routePoints: readonly RoutePoint[],
  eventWindow: RoadAlertEventWindow | null = null,
): RoadAlerts3dPlan {
  const corridors: RoadAlertCorridor3d[] = [];
  const points: RoadAlertPoint3d[] = [];

  for (const alert of alerts) {
    if (!shouldDrawRoadAlertOnMap(alert)) continue;

    const style = roadAlertVisualStyle(alert.bicycleImpact);
    const inEventWindow = Boolean(
      eventWindow && isEventInAlertSchedule(alert.schedule, eventWindow.startsAt, eventWindow.endsAt),
    );

    if (
      alert.routeKm !== null &&
      alert.routeEndKm !== null &&
      alert.routeEndKm > alert.routeKm &&
      routePoints.length >= 2
    ) {
      const seg = sliceByDistance(routePoints, alert.routeKm * 1000, alert.routeEndKm * 1000);
      if (seg.length >= 2 && seg.at(-1)!.distM > seg[0]!.distM) {
        corridors.push({ alert, points: seg, style, inEventWindow });
        continue;
      }
    }

    let lat: number | null = null;
    let lng: number | null = null;
    let eleM: number | null = null;

    if (alert.routeKm !== null && routePoints.length >= 2) {
      const pos = positionAtDistance(routePoints, alert.routeKm * 1000);
      lat = pos.lat;
      lng = pos.lng;
      eleM = pos.eleM;
    } else if (alert.lat != null && alert.lng != null) {
      lat = alert.lat;
      lng = alert.lng;
      eleM = null;
    }

    if (lat === null || lng === null) continue;

    points.push({
      alert,
      lat,
      lng,
      eleM,
      symbol: roadAlertPointSymbol(alert),
      shortLabel: formatRoadAlertShortLabel(alert),
      style,
      inEventWindow,
    });
  }

  corridors.sort(compareLayerOrder);
  points.sort(compareLayerOrder);

  return {
    corridors,
    points,
    drawableCount: corridors.length + points.length,
  };
}
