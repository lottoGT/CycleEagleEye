/**
 * 沿線路名與鄉鎮市區的純計算邏輯（不依賴 DOM / Cesium / Leaflet，皆有單元測試）：
 * - 依 RoutePoint.distM 內插座標與平滑方位角
 * - 長路段依道路等級重複配置、過短路段略過、鄉鎮市區置於該段中點
 * - 依縮放層級決定顯示文字（編號 vs 編號＋路名）與出現門檻（Leaflet zoom / Cesium 相機距離）
 * - 2D 沿路旋轉角度正規化（夾在 [-90°, 90°]，確保不倒字）
 * - 高等級對低等級、以及同等級過近標籤的讓位與總量上限（100 km 路線遠低於 300 個）
 */
import {
  haversineM,
  positionAtDistance,
  smoothedHeadingAt,
  type RoadClass,
  type RouteArea,
  type RoutePoint,
  type RouteRoadLabelsResponse,
  type RouteRoadSegment,
} from '@cgel/shared';

export type RoadLabelTier = RoadClass | 'area';
export type RoadLabelDetail = 'compact' | 'full';

/** 道路等級優先序：數值越大越優先，低等級在附近有高等級標籤時讓位 */
export const ROAD_CLASS_RANK: Record<RoadClass, number> = {
  national: 4,
  provincial: 3,
  county: 2,
  local: 1,
};

/**
 * 2D（Leaflet）各等級出現的最小 zoom：
 * - 8：縮到最小（整條路線或縣市尺度）顯示國道、省道編號與鄉鎮市區
 * - 12：中間縮放再加縣道編號
 * - 14：放大看清街道時顯示 local 路名，並展開國省縣道的路名
 */
export const LEAFLET_MIN_ZOOM: Record<RoadLabelTier, number> = {
  national: 8,
  provincial: 8,
  area: 8,
  county: 12,
  local: 14,
};

/** 2D 放大到這個 zoom 以上時，有編號的國道／省道／縣道同時顯示路名 */
export const LEAFLET_DETAIL_MIN_ZOOM = 14;

/**
 * 3D（Cesium）各等級的 DistanceDisplayCondition（相機到標籤的直線距離，公尺）：
 * - 160 km：兼顧桌面與手機直向（390×844）全覽整條 50–100 km 路線或整個縣市
 * - 18 km：中間縮放顯示縣道
 * - 4.5 km：近距離（含預設跟拍視角）顯示街道名稱與完整「編號 路名」
 * - 鄉鎮市區在 < 600 m 極近距離收起，避免貼地跟拍車手時大字壓過畫面
 */
export const CESIUM_DISTANCE_M: Record<RoadLabelTier, { readonly near: number; readonly far: number }> = {
  national: { near: 0, far: 160_000 },
  provincial: { near: 0, far: 160_000 },
  area: { near: 3_000, far: 160_000 },
  county: { near: 0, far: 18_000 },
  local: { near: 0, far: 4_500 },
};

/** 3D 相機距離小於這個門檻時，有編號的國道／省道／縣道改顯示「編號 路名」 */
export const CESIUM_DETAIL_MAX_DISTANCE_M = 4_500;

/** 台灣公路編號標誌配色（國道綠底白字、省道藍底白字、縣道白底黑字黑框） */
export interface RoadShieldPalette {
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
}

export const ROAD_SHIELD_PALETTE: Record<Exclude<RoadClass, 'local'>, RoadShieldPalette> = {
  national: { bg: '#006a4e', fg: '#ffffff', border: '#a7f3d0' },
  provincial: { bg: '#1d4ed8', fg: '#ffffff', border: '#93c5fd' },
  county: { bg: '#f8fafc', fg: '#0f172a', border: '#1e293b' },
};

/** 短於此長度的道路段不放標籤（公尺） */
export const MIN_ROAD_SEGMENT_M: Record<RoadClass, number> = {
  national: 400,
  provincial: 350,
  county: 250,
  local: 180,
};

/** 短於此長度的行政區擦邊段不放標籤（公尺） */
export const MIN_AREA_SEGMENT_M = 500;

/** 長路段每隔多少公尺重複一個標籤（依道路等級） */
export const ROAD_REPEAT_EVERY_M: Record<RoadClass, number> = {
  national: 12_000,
  provincial: 7_500,
  county: 4_500,
  local: 1_800,
};

/** 附近已有更高等級道路標籤時的讓位半徑（公尺，同時檢查路線里程差與直線距離） */
export const YIELD_TO_HIGHER_M: Record<RoadClass, number> = {
  national: 0,
  provincial: 2_500,
  county: 1_200,
  local: 450,
};

/** 同等級道路標籤之間的最小間距（公尺，避免連續短段或髮夾彎疊字） */
export const MIN_SAME_CLASS_GAP_M: Record<RoadClass, number> = {
  national: 6_000,
  provincial: 3_800,
  county: 2_200,
  local: 450,
};

/** 兩個鄉鎮市區標籤之間的最小間距（公尺） */
export const MIN_AREA_GAP_M = 1_500;

/** 單條路線的道路與行政區標籤總數保護上限（加總 <= 280，確保 100 km 路線低於 300 個） */
export const MAX_ROAD_LABELS = 240;
export const MAX_AREA_LABELS = 40;

/** 沿路方位角平滑前後視窗（公尺） */
const HEADING_WINDOW_M = 40;

export interface PlacedRoadLabel {
  id: string;
  roadClass: RoadClass;
  distM: number;
  lat: number;
  lng: number;
  /** 路線前進方位角（0 = 北，順時針 0..360） */
  bearingDeg: number;
  /** 2D 文字旋轉角度（CSS rotate deg，夾在 [-90, 90]，絕不倒字） */
  rotationDeg: number;
  ref: string | null;
  name: string | null;
  /** 遠／中距離文字（國省縣道為編號；無編號或 local 為 null） */
  compactText: string | null;
  /** 放大街道層級的完整文字（例如「台14線 中山路一段」或「中山路二段」） */
  fullText: string;
  /** 2D 盾牌文字（國省縣道有編號時存在，不旋轉；local 為 null） */
  shield: string | null;
  /** 2D 沿路旋轉的路名文字（國省縣道在 detail zoom 顯示，local 直接顯示） */
  streetName: string | null;
  minZoom: number;
  nearDistanceM: number;
  farDistanceM: number;
}

export interface PlacedAreaLabel {
  id: string;
  distM: number;
  lat: number;
  lng: number;
  /** 鄉鎮市區全名（例如「埔里鎮」「大安區」） */
  name: string;
  /** 拉開字距的顯示字樣（供無 CSS letter-spacing 的 3D Label 使用） */
  spacedName: string;
  county: string | null;
  minZoom: number;
  nearDistanceM: number;
  farDistanceM: number;
}

export interface PlacedMapLabels {
  roads: PlacedRoadLabel[];
  areas: PlacedAreaLabel[];
}

function cleanText(s: string | null | undefined): string | null {
  const t = s?.trim();
  return t ? t : null;
}

/**
 * 組合道路標籤文字：
 * - 國道、省道、縣道：compact 只顯示編號；full 顯示「編號 路名」（同名或無路名時只顯示其一）。
 * - local：只在 full 顯示路名（若鄉道同時有代號與路名則顯示「代號 路名」，只有代號如「投83」則顯示代號）。
 * - 兩者皆空時回 null，絕不捏造名字。
 */
export function formatRoadLabelText(
  seg: Pick<RouteRoadSegment, 'roadClass' | 'ref' | 'name'>,
  detail: RoadLabelDetail,
): string | null {
  const ref = cleanText(seg.ref);
  const name = cleanText(seg.name);
  if (!ref && !name) return null;

  if (seg.roadClass === 'local') {
    if (detail === 'compact') return null;
    if (ref && name && ref !== name) return `${ref} ${name}`;
    return name ?? ref;
  }

  if (detail === 'compact') {
    return ref;
  }
  if (ref && name && ref !== name) return `${ref} ${name}`;
  return ref ?? name;
}

/** 拆出 2D 圖層使用的「不旋轉編號盾牌」與「沿路旋轉路名」 */
export function roadLabelParts(seg: Pick<RouteRoadSegment, 'roadClass' | 'ref' | 'name'>): {
  shield: string | null;
  streetName: string | null;
} {
  const ref = cleanText(seg.ref);
  const name = cleanText(seg.name);
  if (seg.roadClass === 'local') {
    return { shield: null, streetName: formatRoadLabelText(seg, 'full') };
  }
  return {
    shield: ref,
    streetName: name && name !== ref ? name : null,
  };
}

/** 將鄉鎮市區名稱字間插入全形級空白拉開字距（例如「埔里鎮」→「埔 里 鎮」） */
export function spacedAreaName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  return Array.from(trimmed).join('\u2003');
}

/**
 * 將路線方位角（0° = 北，順時針）轉成 2D 水平文字的 CSS 旋轉角度（度）：
 * - 正東（90°）與正西（270°）皆為 0°（水平正字）
 * - 東南（135°）與西北（315°）皆為 +45°
 * - 東北（45°）與西南（225°）皆為 -45°
 * - 超過 ±90° 自動翻轉 180°，回傳值永遠落在 [-90, 90]，文字絕不會上下顛倒。
 */
export function roadTextRotationDeg(bearingDeg: number): number {
  if (!Number.isFinite(bearingDeg)) return 0;
  let deg = (((bearingDeg - 90) % 360) + 360) % 360;
  if (deg > 180) deg -= 360;
  if (deg > 90) deg -= 180;
  else if (deg < -90) deg += 180;
  return deg === 0 ? 0 : deg;
}

/** 在 [startDistM, endDistM] 段內算出要放標籤的里程點；短於 minLengthM 回空陣列 */
export function sampleSegmentDistances(
  startDistM: number,
  endDistM: number,
  minLengthM: number,
  repeatEveryM: number,
): number[] {
  const len = endDistM - startDistM;
  if (!Number.isFinite(len) || len < minLengthM || !(repeatEveryM > 0)) return [];
  const count = Math.max(1, Math.round(len / repeatEveryM));
  const out: number[] = [];
  for (let k = 0; k < count; k++) {
    out.push(startDistM + ((k + 0.5) / count) * len);
  }
  return out;
}

/** 判斷某等級在 Leaflet 指定 zoom 是否顯示 */
export function isLabelVisibleAtZoom(tier: RoadLabelTier, zoom: number): boolean {
  return Number.isFinite(zoom) && zoom >= LEAFLET_MIN_ZOOM[tier];
}

/** 判斷某等級在 Cesium 指定相機距離（公尺）是否顯示 */
export function isLabelVisibleAtDistance(tier: RoadLabelTier, distanceM: number): boolean {
  if (!Number.isFinite(distanceM) || distanceM < 0) return false;
  const range = CESIUM_DISTANCE_M[tier];
  return distanceM >= range.near && distanceM <= range.far;
}

interface CandidateRoadLabel extends PlacedRoadLabel {
  segmentLengthM: number;
}

function tooClose(
  a: { distM: number; lat: number; lng: number },
  b: { distM: number; lat: number; lng: number },
  thresholdM: number,
): boolean {
  if (thresholdM <= 0) return false;
  if (Math.abs(a.distM - b.distM) < thresholdM) return true;
  return haversineM(a, b) < thresholdM;
}

export interface BuildRoadLabelsOptions {
  maxRoadLabels?: number;
  maxAreaLabels?: number;
}

/**
 * 從路線點與伺服器回傳的 RouteRoadLabelsResponse 計算所有要顯示的道路與鄉鎮市區標籤。
 * 沒有路線點、路線總長 <= 0 或沒有回應資料時回空陣列。
 */
export function buildRoadLabels(
  points: readonly RoutePoint[],
  response: Pick<RouteRoadLabelsResponse, 'roads' | 'areas'> | null | undefined,
  options: BuildRoadLabelsOptions = {},
): PlacedMapLabels {
  if (!response || points.length < 2) return { roads: [], areas: [] };
  const routeStart = points[0]!.distM;
  const routeEnd = points.at(-1)!.distM;
  if (!Number.isFinite(routeStart) || !Number.isFinite(routeEnd) || routeEnd <= routeStart) {
    return { roads: [], areas: [] };
  }

  const maxRoads = options.maxRoadLabels ?? MAX_ROAD_LABELS;
  const maxAreas = options.maxAreaLabels ?? MAX_AREA_LABELS;

  // ── 1. 建立道路候選點 ──
  const candidates: CandidateRoadLabel[] = [];
  response.roads.forEach((seg, segIdx) => {
    const fullText = formatRoadLabelText(seg, 'full');
    if (!fullText) return;
    const start = Math.max(routeStart, seg.startDistM);
    const end = Math.min(routeEnd, seg.endDistM);
    const segLen = end - start;
    const dists = sampleSegmentDistances(
      start,
      end,
      MIN_ROAD_SEGMENT_M[seg.roadClass],
      ROAD_REPEAT_EVERY_M[seg.roadClass],
    );
    if (dists.length === 0) return;

    const compactText = formatRoadLabelText(seg, 'compact');
    const { shield, streetName } = roadLabelParts(seg);
    const ref = cleanText(seg.ref);
    const name = cleanText(seg.name);
    // 若國省縣道沒有編號只有路名，僅在放大看街道時出現，不在遠處顯示一般路名
    const hasCompact = compactText !== null;
    const minZoom = hasCompact ? LEAFLET_MIN_ZOOM[seg.roadClass] : LEAFLET_DETAIL_MIN_ZOOM;
    const nearDistanceM = CESIUM_DISTANCE_M[seg.roadClass].near;
    const farDistanceM = hasCompact ? CESIUM_DISTANCE_M[seg.roadClass].far : CESIUM_DETAIL_MAX_DISTANCE_M;

    dists.forEach((distM, k) => {
      const pos = positionAtDistance(points, distM);
      const bearingDeg = smoothedHeadingAt(points, distM, HEADING_WINDOW_M, HEADING_WINDOW_M);
      candidates.push({
        id: `road:${segIdx}:${k}:${Math.round(distM)}`,
        roadClass: seg.roadClass,
        distM: pos.distM,
        lat: pos.lat,
        lng: pos.lng,
        bearingDeg,
        rotationDeg: roadTextRotationDeg(bearingDeg),
        ref,
        name,
        compactText,
        fullText,
        shield,
        streetName,
        minZoom,
        nearDistanceM,
        farDistanceM,
        segmentLengthM: segLen,
      });
    });
  });

  // 依道路等級高 → 低、同等級較長路段優先、再依里程排序
  candidates.sort(
    (a, b) =>
      ROAD_CLASS_RANK[b.roadClass] - ROAD_CLASS_RANK[a.roadClass] ||
      b.segmentLengthM - a.segmentLengthM ||
      a.distM - b.distM,
  );

  const keptRoads: PlacedRoadLabel[] = [];
  for (const cand of candidates) {
    if (keptRoads.length >= maxRoads) break;
    let blocked = false;
    for (const existing of keptRoads) {
      const existingRank = ROAD_CLASS_RANK[existing.roadClass];
      const candRank = ROAD_CLASS_RANK[cand.roadClass];
      if (existingRank > candRank) {
        if (tooClose(existing, cand, YIELD_TO_HIGHER_M[cand.roadClass])) {
          blocked = true;
          break;
        }
      } else if (existingRank === candRank) {
        if (tooClose(existing, cand, MIN_SAME_CLASS_GAP_M[cand.roadClass])) {
          blocked = true;
          break;
        }
      }
    }
    if (!blocked) {
      const { segmentLengthM: _len, ...placed } = cand;
      keptRoads.push(placed);
    }
  }
  keptRoads.sort((a, b) => a.distM - b.distM);

  // ── 2. 建立鄉鎮市區標籤（每段中點 1 個） ──
  interface CandidateArea extends PlacedAreaLabel {
    segmentLengthM: number;
  }
  const areaCandidates: CandidateArea[] = [];
  response.areas.forEach((area: RouteArea, idx: number) => {
    const name = cleanText(area.name);
    if (!name) return;
    const start = Math.max(routeStart, area.startDistM);
    const end = Math.min(routeEnd, area.endDistM);
    const len = end - start;
    if (len < MIN_AREA_SEGMENT_M) return;
    const mid = (start + end) / 2;
    const pos = positionAtDistance(points, mid);
    areaCandidates.push({
      id: `area:${idx}:${Math.round(mid)}`,
      distM: pos.distM,
      lat: pos.lat,
      lng: pos.lng,
      name,
      spacedName: spacedAreaName(name),
      county: cleanText(area.county),
      minZoom: LEAFLET_MIN_ZOOM.area,
      nearDistanceM: CESIUM_DISTANCE_M.area.near,
      farDistanceM: CESIUM_DISTANCE_M.area.far,
      segmentLengthM: len,
    });
  });

  areaCandidates.sort((a, b) => b.segmentLengthM - a.segmentLengthM || a.distM - b.distM);
  const keptAreas: PlacedAreaLabel[] = [];
  for (const cand of areaCandidates) {
    if (keptAreas.length >= maxAreas) break;
    if (keptAreas.some((k) => tooClose(k, cand, MIN_AREA_GAP_M))) continue;
    const { segmentLengthM: _len, ...placed } = cand;
    keptAreas.push(placed);
  }
  keptAreas.sort((a, b) => a.distM - b.distM);

  return { roads: keptRoads, areas: keptAreas };
}
