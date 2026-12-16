/**
 * 自動偵測爬坡面板與站點拖曳吸附純邏輯（不依賴 DOM / Leaflet）。
 */
import {
  ROUTE_MARKERS_MAX,
  detectClimbs,
  haversineM,
  type DetectedClimb,
  type LatLng,
  type RouteMarker,
  type RoutePoint,
  type RouteRoadLabelsResponse,
} from '@cgel/shared';

export const NEARBY_MARKER_THRESHOLD_M = 300;
const ROAD_NAME_SEARCH_RADIUS_M = 150;
const M_PER_DEG_LAT = 111_320;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

export interface ClimbCandidate {
  key: string;
  climb: DetectedClimb;
  /** 頂點附近路名（取不到時為空字串） */
  roadName: string;
  /** 300 m 內是否已有登山王站點 */
  alreadyMarked: boolean;
}

export interface ClimbDetectionSummary {
  candidates: ClimbCandidate[];
  partialElevation: boolean;
  defaultSelectedKeys: string[];
}

export const climbCandidateKey = (climb: DetectedClimb): string => `${climb.startIndex}-${climb.summitIndex}`;

export function formatClimbCategory(category: DetectedClimb['category']): string {
  return category === 'HC' ? 'HC 級' : `${category} 級`;
}

/** 將任意座標吸附到路線折線上最近的點（無 200 m 上限，確保拖曳後站點留在路線上） */
export function snapPointToRoute(
  points: readonly RoutePoint[],
  pos: LatLng,
): { lat: number; lng: number; distM: number } | null {
  if (points.length < 2) return null;
  const cosLat = Math.cos((pos.lat * Math.PI) / 180);
  const k = cosLat * M_PER_DEG_LAT;
  let bestDist2 = Infinity;
  let bestLat = pos.lat;
  let bestLng = pos.lng;
  let bestRouteDistM = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const ax = (a.lng - pos.lng) * k;
    const ay = (a.lat - pos.lat) * M_PER_DEG_LAT;
    const bx = (b.lng - pos.lng) * k;
    const by = (b.lat - pos.lat) * M_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const cx = ax + dx * t;
    const cy = ay + dy * t;
    const d2 = cx * cx + cy * cy;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestLat = a.lat + (b.lat - a.lat) * t;
      bestLng = a.lng + (b.lng - a.lng) * t;
      bestRouteDistM = a.distM + (b.distM - a.distM) * t;
    }
  }

  return {
    lat: r6(bestLat),
    lng: r6(bestLng),
    distM: Math.round(bestRouteDistM * 10) / 10,
  };
}

export function hasNearbyKomMarker(
  climb: DetectedClimb,
  markers: readonly RouteMarker[],
  thresholdM = NEARBY_MARKER_THRESHOLD_M,
): boolean {
  for (const m of markers) {
    if (m.kind !== 'kom') continue;
    if (m.distM !== null && m.distM !== undefined) {
      if (Math.abs(m.distM - climb.summit.distM) <= thresholdM) return true;
    } else if (haversineM(climb.summit, m) <= thresholdM) {
      return true;
    }
  }
  return false;
}

export function resolveClimbRoadName(
  climb: DetectedClimb,
  roadLabels: RouteRoadLabelsResponse | null | undefined,
): string {
  const roads = roadLabels?.roads;
  if (!roads || roads.length === 0) return '';
  const d = climb.summit.distM;

  let bestSeg: (typeof roads)[number] | null = null;
  let bestDist = Infinity;
  for (const seg of roads) {
    const label = formatRoadSegmentLabel(seg.ref, seg.name);
    if (!label) continue;
    const gap = d < seg.startDistM ? seg.startDistM - d : d > seg.endDistM ? d - seg.endDistM : 0;
    if (gap > ROAD_NAME_SEARCH_RADIUS_M) continue;
    if (gap < bestDist) {
      bestDist = gap;
      bestSeg = seg;
    }
  }
  return bestSeg ? formatRoadSegmentLabel(bestSeg.ref, bestSeg.name) : '';
}

function formatRoadSegmentLabel(ref: string | null, name: string | null): string {
  const r = ref?.trim() ?? '';
  const n = name?.trim() ?? '';
  if (r && n) {
    const combined = `${r} ${n}`;
    return combined.length <= 30 ? combined : n.slice(0, 30);
  }
  return (n || r).slice(0, 30);
}

export function buildClimbCandidates(
  points: readonly RoutePoint[],
  markers: readonly RouteMarker[],
  roadLabels?: RouteRoadLabelsResponse | null,
): ClimbDetectionSummary {
  if (points.length < 2) {
    return { candidates: [], partialElevation: false, defaultSelectedKeys: [] };
  }
  const { climbs, partialElevation } = detectClimbs(points);
  const sorted = [...climbs].sort((a, b) => (b.score !== a.score ? b.score - a.score : a.startIndex - b.startIndex));
  const candidates: ClimbCandidate[] = sorted.map((climb) => ({
    key: climbCandidateKey(climb),
    climb,
    roadName: resolveClimbRoadName(climb, roadLabels),
    alreadyMarked: hasNearbyKomMarker(climb, markers),
  }));

  const remainingSlots = Math.max(0, ROUTE_MARKERS_MAX - markers.length);
  const defaultSelectedKeys = candidates
    .filter((c) => !c.alreadyMarked)
    .slice(0, remainingSlots)
    .map((c) => c.key);

  return { candidates, partialElevation, defaultSelectedKeys };
}

export function buildClimbMarkerInputs(
  existingMarkers: readonly RouteMarker[],
  selectedCandidates: readonly ClimbCandidate[],
  createId: () => string,
): { kind: 'kom'; pos: LatLng; id: string; name: string }[] {
  const remainingSlots = Math.max(0, ROUTE_MARKERS_MAX - existingMarkers.length);
  if (remainingSlots <= 0 || selectedCandidates.length === 0) return [];

  const usedNames = new Set(existingMarkers.map((m) => m.name.trim()).filter(Boolean));
  let fallbackIndex = 1;
  const nextFallbackName = (): string => {
    while (usedNames.has(`爬坡 ${fallbackIndex}`)) fallbackIndex++;
    const label = `爬坡 ${fallbackIndex}`;
    usedNames.add(label);
    fallbackIndex++;
    return label;
  };

  return selectedCandidates.slice(0, remainingSlots).map((item) => {
    const road = item.roadName.trim().slice(0, 30);
    const name = road || nextFallbackName();
    return {
      kind: 'kom' as const,
      pos: { lat: item.climb.summit.lat, lng: item.climb.summit.lng },
      id: createId(),
      name,
    };
  });
}
