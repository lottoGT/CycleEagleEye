/**
 * 編輯器狀態：圖釘、模式與「這組圖釘規劃出來的路線」一起進入復原 / 重做堆疊。
 * 只有規劃成功（或圖釘少於兩根）的狀態才會進入歷史，所以畫面上的路線永遠對應目前的圖釘。
 * 純函式，不依賴 DOM 或 Leaflet。
 */
import {
  ROUTE_MARKERS_MAX,
  projectOntoRoute,
  type LatLng,
  type PlanRouteResponse,
  type RouteMarker,
  type RouteMarkerKind,
  type RoutePoint,
  type RoutingProfile,
  type Waypoint,
} from '@cgel/shared';

export const MARKER_MAX_OFFSET_M = 200;

export interface EditorSnapshot {
  waypoints: Waypoint[];
  profile: RoutingProfile;
  /** 圖釘少於兩根時為 null */
  plan: PlanRouteResponse | null;
  /** 紀念影片的登山王／衝刺王站點 */
  markers?: RouteMarker[];
}

export interface History {
  past: EditorSnapshot[];
  present: EditorSnapshot;
  future: EditorSnapshot[];
}

const MAX_HISTORY = 100;

export const initHistory = (present: EditorSnapshot): History => ({ past: [], present, future: [] });

export function pushHistory(h: History, next: EditorSnapshot): History {
  return { past: [...h.past, h.present].slice(-MAX_HISTORY), present: next, future: [] };
}

export function undo(h: History): History {
  const prev = h.past[h.past.length - 1];
  if (!prev) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (!next) return h;
  return { past: [...h.past, h.present], present: next, future: h.future.slice(1) };
}

const pin = (p: LatLng, name?: string): Waypoint => {
  const w: Waypoint = { lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 };
  if (name) w.name = name;
  return w;
};

// ───────────── 圖釘操作：回傳新的圖釘陣列與需要重算的路段 ─────────────

export interface PinEdit {
  waypoints: Waypoint[];
  /** 這次修改影響到的路段（圖釘 i → i+1），用來在失敗時指出位置 */
  affectedLegs: number[];
}

export function addPin(wps: readonly Waypoint[], p: LatLng, name?: string): PinEdit {
  const waypoints = [...wps, pin(p, name)];
  return { waypoints, affectedLegs: waypoints.length >= 2 ? [waypoints.length - 2] : [] };
}

export function movePin(wps: readonly Waypoint[], index: number, p: LatLng): PinEdit {
  const waypoints = wps.map((w, i) => (i === index ? pin(p, w.name) : w));
  return { waypoints, affectedLegs: [index - 1, index].filter((l) => l >= 0 && l < waypoints.length - 1) };
}

export function removePin(wps: readonly Waypoint[], index: number): PinEdit {
  const waypoints = wps.filter((_, i) => i !== index);
  const leg = Math.min(index - 1, waypoints.length - 2);
  return { waypoints, affectedLegs: index > 0 && index < wps.length - 1 && leg >= 0 ? [leg] : [] };
}

/** 在第 legIndex 段（圖釘 legIndex → legIndex+1）中間插入一根圖釘 */
export function insertPin(wps: readonly Waypoint[], legIndex: number, p: LatLng): PinEdit {
  const at = Math.max(1, Math.min(legIndex + 1, wps.length));
  const waypoints = [...wps.slice(0, at), pin(p), ...wps.slice(at)];
  return { waypoints, affectedLegs: [at - 1, at].filter((l) => l < waypoints.length - 1) };
}

export function reversePins(wps: readonly Waypoint[]): PinEdit {
  const waypoints = [...wps].reverse();
  return { waypoints, affectedLegs: waypoints.slice(1).map((_, i) => i) };
}

/** 路線上哪一段包含第 pointIndex 個點 */
export function legOfPoint(plan: PlanRouteResponse, pointIndex: number): number {
  const leg = plan.legs.find((l) => pointIndex >= l.startPoint && pointIndex <= l.endPoint);
  return leg ? leg.index : Math.max(0, plan.legs.length - 1);
}

/** 圖釘在列表與地圖上的標籤 */
export function pinLabel(index: number, total: number): string {
  if (index === 0) return '起';
  if (index === total - 1 && total > 1) return '終';
  return String(index);
}

// ───────────── 登山王／衝刺站點操作 ─────────────

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** 送往伺服器或比對修改用的乾淨站點陣列（去掉 distM） */
export function stripMarkerDist(markers: readonly RouteMarker[]): RouteMarker[] {
  return markers.map((m) => ({
    id: m.id,
    kind: m.kind,
    name: m.name.trim().slice(0, 30),
    lat: r6(m.lat),
    lng: r6(m.lng),
  }));
}

/** 依目前路線點即時投影計算各站點的 distM（離路線 > 200 m 或尚無路線為 null） */
export function projectMarkers(points: readonly RoutePoint[], markers: readonly RouteMarker[]): RouteMarker[] {
  return markers.map((m) => {
    const clean = {
      id: m.id,
      kind: m.kind,
      name: m.name.trim().slice(0, 30),
      lat: r6(m.lat),
      lng: r6(m.lng),
    };
    const hit =
      points.length >= 2
        ? projectOntoRoute(points, { lat: clean.lat, lng: clean.lng }, { ts: 0, maxOffsetM: MARKER_MAX_OFFSET_M })
        : null;
    return {
      ...clean,
      distM: hit ? Math.round(hit.routeDistM * 10) / 10 : null,
    };
  });
}

/** 站點顯示名稱（自訂名稱空白時，在路線上的依里程順序、不在路線上的依列表順序編號「登山王 1」「衝刺 1」） */
export function markerDisplayNames(markers: readonly RouteMarker[]): Map<string, string> {
  const indexed = markers.map((m, idx) => ({ m, idx }));
  indexed.sort((a, b) => {
    const da = a.m.distM ?? Infinity;
    const db = b.m.distM ?? Infinity;
    if (da !== db) return da - db;
    return a.idx - b.idx;
  });
  let komCount = 0;
  let sprintCount = 0;
  const out = new Map<string, string>();
  for (const { m } of indexed) {
    const n = m.kind === 'kom' ? ++komCount : ++sprintCount;
    const trimmed = m.name.trim();
    out.set(m.id, trimmed || (m.kind === 'kom' ? `登山王 ${n}` : `衝刺 ${n}`));
  }
  return out;
}

export function addMarker(
  markers: readonly RouteMarker[],
  kind: RouteMarkerKind,
  pos: LatLng,
  id: string,
  name = '',
): RouteMarker[] {
  if (markers.length >= ROUTE_MARKERS_MAX) return [...markers];
  return [
    ...markers,
    {
      id,
      kind,
      name: name.trim().slice(0, 30),
      lat: r6(pos.lat),
      lng: r6(pos.lng),
    },
  ];
}

export function addMarkers(
  markers: readonly RouteMarker[],
  items: readonly { kind: RouteMarkerKind; pos: LatLng; id: string; name?: string }[],
): RouteMarker[] {
  const next = [...markers];
  for (const item of items) {
    if (next.length >= ROUTE_MARKERS_MAX) break;
    next.push({
      id: item.id,
      kind: item.kind,
      name: (item.name ?? '').trim().slice(0, 30),
      lat: r6(item.pos.lat),
      lng: r6(item.pos.lng),
    });
  }
  return next;
}

export function moveMarker(markers: readonly RouteMarker[], id: string, pos: LatLng): RouteMarker[] {
  return markers.map((m) => (m.id === id ? { ...m, lat: r6(pos.lat), lng: r6(pos.lng) } : m));
}

export function renameMarker(markers: readonly RouteMarker[], id: string, name: string): RouteMarker[] {
  return markers.map((m) => (m.id === id ? { ...m, name: name.trim().slice(0, 30) } : m));
}

export function removeMarker(markers: readonly RouteMarker[], id: string): RouteMarker[] {
  return markers.filter((m) => m.id !== id);
}
