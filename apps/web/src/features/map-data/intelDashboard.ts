/**
 * 戰情儀表板版面的純邏輯與設定（不依賴 DOM，皆有單元測試）：
 * - 斷點判定（>= 1100 px 桌面左右分割；< 1100 px 上下分割＋分頁）
 * - 右側情報欄寬度上下限（360–760 px、預設 38%）、收合與 localStorage 持久化
 * - 面板順序設定（觀戰室／路線預覽各自順序，與手機版分頁順序）
 * - 各面板收合狀態管理與持久化
 * - 即時車流摘要（順暢／車多／壅塞／封閉／無資料各佔幾 km 與百分比）
 * - 道路管制焦點位置計算（供地圖飛往對應走廊或點位）
 */
import {
  positionAtDistance,
  type RoadAlert,
  type RoutePoint,
  type RouteTrafficSegment,
  type TrafficStatus,
} from '@cgel/shared';
import {
  TRAFFIC_STATUS_META,
  TRAFFIC_STATUS_ORDER,
  buildTrafficRouteRuns,
} from '../god-eye/trafficSim.js';

export type IntelLayoutMode = 'war-room' | 'desktop' | 'stacked';
export type IntelSurface = 'preview' | 'spectator';
export type IntelPanelId = 'ranking' | 'roadAlerts' | 'cctv' | 'traffic' | 'weather' | 'chat';
export type IntelPanelTone = 'ok' | 'warn' | 'none';

export const INTEL_DESKTOP_MIN_WIDTH_PX = 1100;
export const INTEL_MOBILE_MAX_WIDTH_PX = 767;

export const INTEL_SIDEBAR_MIN_PX = 360;
export const INTEL_SIDEBAR_MAX_PX = 760;
export const INTEL_SIDEBAR_DEFAULT_RATIO = 0.38;
export const INTEL_MIN_MAP_WIDTH_PX = 340;
export const INTEL_CCTV_TWO_COL_MIN_PX = 560;

export const INTEL_SIDEBAR_WIDTH_STORAGE_KEY = 'cgel.intel.sidebarWidth';
export const INTEL_SIDEBAR_COLLAPSED_STORAGE_KEY = 'cgel.intel.sidebarCollapsed';
export const INTEL_COLLAPSED_PANELS_STORAGE_KEY = 'cgel.intel.collapsedPanels';

export const INTEL_CHAT_HEIGHT_STORAGE_KEY = 'cgel.intel.chatPanelHeight';
export const INTEL_CHAT_HEIGHT_MIN_PX = 180;
export const INTEL_CHAT_HEIGHT_MAX_PX = 960;
export const INTEL_CHAT_HEIGHT_DEFAULT_PX = 320;
export const INTEL_CHAT_HEIGHT_KEY_STEP_PX = 24;

/** 桌面情報欄面板順序（設定集中於此，可隨時調整） */
export const INTEL_PANEL_ORDER: Record<IntelSurface, readonly IntelPanelId[]> = {
  spectator: ['ranking', 'roadAlerts', 'cctv', 'traffic', 'weather', 'chat'],
  preview: ['roadAlerts', 'cctv', 'traffic', 'weather'],
};

/** 手機／窄螢幕（< 1100 px）下半部分頁順序 */
export const INTEL_MOBILE_TAB_ORDER: Record<IntelSurface, readonly IntelPanelId[]> = {
  spectator: ['chat', 'ranking', 'roadAlerts', 'cctv', 'traffic'],
  preview: ['roadAlerts', 'cctv', 'traffic', 'weather'],
};

export const INTEL_PANEL_LABELS: Record<IntelPanelId, { title: string; shortTab: string }> = {
  ranking: { title: '名次', shortTab: '名次' },
  roadAlerts: { title: '道路管制', shortTab: '管制' },
  cctv: { title: 'CCTV 路況', shortTab: 'CCTV' },
  traffic: { title: '即時車流摘要', shortTab: '車流' },
  weather: { title: '沿線天氣', shortTab: '天氣' },
  chat: { title: '聊天室', shortTab: '聊天' },
};

export function resolveIntelLayoutMode(viewportWidthPx: number): IntelLayoutMode {
  if (!Number.isFinite(viewportWidthPx)) return 'desktop';
  return viewportWidthPx >= INTEL_DESKTOP_MIN_WIDTH_PX ? 'desktop' : 'stacked';
}

export function clampSidebarWidth(widthPx: number, viewportWidthPx?: number): number {
  const maxByViewport =
    viewportWidthPx !== undefined && Number.isFinite(viewportWidthPx) && viewportWidthPx >= INTEL_SIDEBAR_MIN_PX + INTEL_MIN_MAP_WIDTH_PX
      ? Math.min(INTEL_SIDEBAR_MAX_PX, Math.floor(viewportWidthPx - INTEL_MIN_MAP_WIDTH_PX))
      : INTEL_SIDEBAR_MAX_PX;
  const maxAllowed = Math.max(INTEL_SIDEBAR_MIN_PX, maxByViewport);
  if (!Number.isFinite(widthPx)) return clampSidebarWidth(defaultSidebarWidth(viewportWidthPx ?? 1440), viewportWidthPx);
  return Math.round(Math.min(maxAllowed, Math.max(INTEL_SIDEBAR_MIN_PX, widthPx)));
}

export function defaultSidebarWidth(viewportWidthPx: number): number {
  const basis = Number.isFinite(viewportWidthPx) && viewportWidthPx > 0 ? viewportWidthPx : 1440;
  return clampSidebarWidth(basis * INTEL_SIDEBAR_DEFAULT_RATIO, basis);
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadSidebarWidth(
  viewportWidthPx: number,
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): number {
  try {
    const raw = storage?.getItem(INTEL_SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return defaultSidebarWidth(viewportWidthPx);
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return defaultSidebarWidth(viewportWidthPx);
    return clampSidebarWidth(n, viewportWidthPx);
  } catch {
    return defaultSidebarWidth(viewportWidthPx);
  }
}

export function saveSidebarWidth(
  widthPx: number,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(INTEL_SIDEBAR_WIDTH_STORAGE_KEY, String(clampSidebarWidth(widthPx)));
  } catch {
    /* 忽略無痕或容量上限 */
  }
}

export function loadSidebarCollapsed(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(INTEL_SIDEBAR_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSidebarCollapsed(
  collapsed: boolean,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(INTEL_SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    /* 忽略無痕或容量上限 */
  }
}

export function clampChatPanelHeight(heightPx: number): number {
  if (!Number.isFinite(heightPx) || heightPx <= 0) return INTEL_CHAT_HEIGHT_DEFAULT_PX;
  return Math.round(Math.min(INTEL_CHAT_HEIGHT_MAX_PX, Math.max(INTEL_CHAT_HEIGHT_MIN_PX, heightPx)));
}

export function loadChatPanelHeight(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): number {
  try {
    const raw = storage?.getItem(INTEL_CHAT_HEIGHT_STORAGE_KEY);
    if (!raw) return INTEL_CHAT_HEIGHT_DEFAULT_PX;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return INTEL_CHAT_HEIGHT_DEFAULT_PX;
    return clampChatPanelHeight(n);
  } catch {
    return INTEL_CHAT_HEIGHT_DEFAULT_PX;
  }
}

export function saveChatPanelHeight(
  heightPx: number,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(INTEL_CHAT_HEIGHT_STORAGE_KEY, String(clampChatPanelHeight(heightPx)));
  } catch {
    /* 忽略無痕或容量上限 */
  }
}

function collapsedPanelsKey(surface: IntelSurface): string {
  return `${INTEL_COLLAPSED_PANELS_STORAGE_KEY}.${surface}`;
}

export function parseCollapsedPanels(
  raw: string | null | undefined,
  surface: IntelSurface,
): ReadonlySet<IntelPanelId> {
  const allowed = new Set<IntelPanelId>(INTEL_PANEL_ORDER[surface]);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set<IntelPanelId>();
    for (const item of parsed) {
      if (typeof item === 'string' && allowed.has(item as IntelPanelId)) {
        out.add(item as IntelPanelId);
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

export function loadCollapsedPanels(
  surface: IntelSurface,
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): ReadonlySet<IntelPanelId> {
  try {
    return parseCollapsedPanels(storage?.getItem(collapsedPanelsKey(surface)), surface);
  } catch {
    return new Set();
  }
}

export function saveCollapsedPanels(
  surface: IntelSurface,
  collapsed: ReadonlySet<IntelPanelId>,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    const ordered = INTEL_PANEL_ORDER[surface].filter((id) => collapsed.has(id));
    storage?.setItem(collapsedPanelsKey(surface), JSON.stringify(ordered));
  } catch {
    /* 忽略無痕或容量上限 */
  }
}

export function togglePanelCollapsed(
  collapsed: ReadonlySet<IntelPanelId>,
  panelId: IntelPanelId,
): Set<IntelPanelId> {
  const next = new Set(collapsed);
  if (next.has(panelId)) next.delete(panelId);
  else next.add(panelId);
  return next;
}

export function resolveMobileActiveTab(
  surface: IntelSurface,
  candidate: IntelPanelId | null | undefined,
): IntelPanelId {
  const allowed = INTEL_MOBILE_TAB_ORDER[surface];
  if (candidate && allowed.includes(candidate)) return candidate;
  return allowed[0]!;
}

// ───────────────────────── 即時車流摘要純計算 ─────────────────────────

export interface TrafficSummaryItem {
  status: TrafficStatus;
  label: string;
  color: string;
  dashed: boolean;
  distanceM: number;
  km: number;
  pct: number;
}

export interface TrafficSummaryResult {
  totalDistanceM: number;
  totalKm: number;
  hasActiveData: boolean;
  items: TrafficSummaryItem[];
}

export function summarizeTrafficByStatus(
  points: readonly RoutePoint[],
  segments: readonly RouteTrafficSegment[],
): TrafficSummaryResult {
  const byStatus: Record<TrafficStatus, number> = {
    flowing: 0,
    busy: 0,
    congested: 0,
    closed: 0,
    no_data: 0,
  };

  if (points.length >= 2) {
    const runs = buildTrafficRouteRuns(points, segments);
    for (const run of runs) {
      const len = Math.max(0, run.endDistM - run.startDistM);
      byStatus[run.status] += len;
    }
  } else {
    for (const seg of segments) {
      const len = Math.max(0, seg.endDistM - seg.startDistM);
      byStatus[seg.status] += len;
    }
  }

  const totalDistanceM = TRAFFIC_STATUS_ORDER.reduce((sum, s) => sum + byStatus[s], 0);
  const totalKm = totalDistanceM / 1000;
  const hasActiveData = TRAFFIC_STATUS_ORDER.some((s) => s !== 'no_data' && byStatus[s] > 0);

  const items: TrafficSummaryItem[] = TRAFFIC_STATUS_ORDER.map((status) => {
    const meta = TRAFFIC_STATUS_META[status];
    const distanceM = byStatus[status];
    const pct = totalDistanceM > 0 ? (distanceM / totalDistanceM) * 100 : 0;
    return {
      status,
      label: meta.label,
      color: meta.color,
      dashed: meta.dashed,
      distanceM,
      km: distanceM / 1000,
      pct,
    };
  });

  return {
    totalDistanceM,
    totalKm,
    hasActiveData,
    items,
  };
}

// ───────────────────────── 地圖飛往目標定位 ─────────────────────────

export interface MapFlyTarget {
  lat: number;
  lng: number;
  rangeM: number;
}

export function resolveRoadAlertFocusPoint(
  alert: Pick<RoadAlert, 'routeKm' | 'routeEndKm' | 'lat' | 'lng'>,
  routePoints: readonly RoutePoint[],
): MapFlyTarget | null {
  if (
    alert.routeKm !== null &&
    alert.routeEndKm !== null &&
    alert.routeEndKm > alert.routeKm &&
    routePoints.length >= 2
  ) {
    const startM = alert.routeKm * 1000;
    const endM = alert.routeEndKm * 1000;
    const mid = positionAtDistance(routePoints, (startM + endM) / 2);
    const spanM = endM - startM;
    const rangeM = Math.max(1500, Math.min(24_000, Math.round(spanM * 1.35)));
    return { lat: mid.lat, lng: mid.lng, rangeM };
  }

  if (alert.routeKm !== null && routePoints.length >= 2) {
    const pos = positionAtDistance(routePoints, alert.routeKm * 1000);
    return { lat: pos.lat, lng: pos.lng, rangeM: 1200 };
  }

  if (alert.lat != null && alert.lng != null) {
    return { lat: alert.lat, lng: alert.lng, rangeM: 1200 };
  }

  return null;
}
