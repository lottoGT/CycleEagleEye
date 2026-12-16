/**
 * TDX 即時車流（Section + SectionShape + Live、VD + VDLive）解析、過濾、路線空間比對與區間切分。
 * 純計算（不碰網路與資料庫），方便單元測試。
 */
import {
  TRAFFIC_SECTION_CORRIDOR_M,
  TRAFFIC_SECTION_MAX_ANGLE_DEG,
  TRAFFIC_VD_CORRIDOR_M,
  bearingDeg,
  haversineM,
  pointAtDistance,
  type LatLng,
  type RoutePoint,
  type RouteRoadSegment,
  type RouteTrafficSegment,
  type TrafficDirection,
  type TrafficSource,
  type TrafficStatus,
} from '@cgel/shared';
import { parseWktPolylines } from '../roadAlerts/tdxLive.js';
import { isExcludedRoad } from './catalog.js';

// ───────────────────────── TDX 原始資料型別 ─────────────────────────

export interface TdxSectionRow {
  SectionID?: string;
  SectionName?: string;
  RoadID?: string;
  RoadName?: string;
  RoadClass?: number | string;
  RoadDirection?: string;
}

export interface TdxSectionShapeRow {
  SectionID?: string;
  Geometry?: string;
}

export interface TdxLiveTrafficRow {
  SectionID?: string;
  TravelTime?: number | string;
  TravelSpeed?: number | string;
  CongestionLevel?: number | string;
  DataCollectTime?: string;
}

export interface TdxVdDetectionLink {
  LinkID?: string;
  Bearing?: number | string;
  RoadDirection?: string;
  LaneNum?: number | string;
}

export interface TdxVdRow {
  VDID?: string;
  BiDirectional?: number | string;
  PositionLon?: number | string;
  PositionLat?: number | string;
  RoadName?: string;
  RoadClass?: number | string;
  DetectionLinks?: TdxVdDetectionLink[];
}

export interface TdxVdVehicleFlow {
  VehicleType?: string;
  Volume?: number | string;
  Speed?: number | string;
}

export interface TdxVdLaneFlow {
  LaneID?: number | string;
  LaneType?: number | string;
  Speed?: number | string;
  Occupancy?: number | string;
  Vehicles?: TdxVdVehicleFlow[];
}

export interface TdxVdLinkFlow {
  LinkID?: string;
  Lanes?: TdxVdLaneFlow[];
}

export interface TdxVdLiveRow {
  VDID?: string;
  Status?: number | string;
  DataCollectTime?: string;
  LinkFlows?: TdxVdLinkFlow[];
}

// ───────────────────────── 靜態資料精簡模型 ─────────────────────────

export interface StaticTrafficSection {
  id: string;
  roadName: string | null;
  roadDirection: string | null;
  /** WKT 解析出的多條折線（過濾掉只有 1 點的線） */
  polylines: LatLng[][];
}

export interface StaticTrafficVdLink {
  linkId: string;
  bearing: number | null;
}

export interface StaticTrafficVd {
  id: string;
  lat: number;
  lng: number;
  roadName: string | null;
  biDirectional: boolean;
  links: StaticTrafficVdLink[];
}

export interface ParsedLiveSection {
  status: TrafficStatus;
  speedKmh: number | null;
  updatedAt: number | null;
}

export interface ParsedLiveVdDirection {
  direction: TrafficDirection;
  status: TrafficStatus;
  speedKmh: number | null;
  volumePerMin: number | null;
  updatedAt: number | null;
}

// ───────────────────────── 解析與過濾 ─────────────────────────

const COMPASS_BEARING: Record<string, number> = {
  N: 0,
  NE: 45,
  E: 90,
  SE: 135,
  S: 180,
  SW: 225,
  W: 270,
  NW: 315,
  北: 0,
  北向: 0,
  東北: 45,
  東: 90,
  東向: 90,
  東南: 135,
  南: 180,
  南向: 180,
  西南: 225,
  西: 270,
  西向: 270,
  西北: 315,
};

export function parseRoadDirectionBearing(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const norm = raw.trim().toUpperCase();
  return COMPASS_BEARING[norm] ?? COMPASS_BEARING[raw.trim()] ?? null;
}

export function parseTimestampMs(raw: string | undefined | null, fallback: number | null): number | null {
  if (!raw) return fallback;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : fallback;
}

/** 將 Section 與 SectionShape 合併並過濾國道、快速道路、高架與引道 */
export function buildStaticSections(
  sections: readonly TdxSectionRow[],
  shapes: readonly TdxSectionShapeRow[],
): StaticTrafficSection[] {
  const byId = new Map<string, TdxSectionRow>();
  for (const s of sections) {
    const id = s.SectionID?.trim();
    if (!id) continue;
    byId.set(id, s);
  }

  const out: StaticTrafficSection[] = [];
  for (const sh of shapes) {
    const id = sh.SectionID?.trim();
    if (!id) continue;
    const meta = byId.get(id);
    if (!meta) continue;
    if (isExcludedRoad(meta.RoadClass, meta.RoadName, meta.SectionName)) continue;
    const polylines = parseWktPolylines(sh.Geometry).filter((line) => line.length >= 2);
    if (polylines.length === 0) continue;
    out.push({
      id,
      roadName: meta.RoadName?.trim() || meta.SectionName?.trim() || null,
      roadDirection: meta.RoadDirection?.trim() || null,
      polylines,
    });
  }
  return out;
}

/** 過濾 VD 並保留必要位置與偵測方向 */
export function buildStaticVds(vds: readonly TdxVdRow[]): StaticTrafficVd[] {
  const out: StaticTrafficVd[] = [];
  for (const vd of vds) {
    const id = vd.VDID?.trim();
    if (!id) continue;
    if (isExcludedRoad(vd.RoadClass, vd.RoadName)) continue;
    const lat = Number(vd.PositionLat);
    const lng = Number(vd.PositionLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;

    const links: StaticTrafficVdLink[] = [];
    for (const l of vd.DetectionLinks ?? []) {
      const linkId = l.LinkID?.trim();
      if (!linkId) continue;
      const bNum = l.Bearing !== undefined && l.Bearing !== null && l.Bearing !== '' ? Number(l.Bearing) : NaN;
      const bearing =
        Number.isFinite(bNum) && bNum >= 0 && bNum <= 360
          ? bNum % 360
          : parseRoadDirectionBearing(l.RoadDirection);
      links.push({ linkId, bearing });
    }

    out.push({
      id,
      lat,
      lng,
      roadName: vd.RoadName?.trim() || null,
      biDirectional: Number(vd.BiDirectional) === 1,
      links,
    });
  }
  return out;
}

export function classifySpeedStatus(speedKmh: number): TrafficStatus {
  if (speedKmh >= 50) return 'flowing';
  if (speedKmh >= 30) return 'busy';
  return 'congested';
}

export function parseLiveTrafficRow(row: TdxLiveTrafficRow, fetchedAt: number | null): ParsedLiveSection {
  const level =
    row.CongestionLevel !== undefined && row.CongestionLevel !== null && row.CongestionLevel !== ''
      ? Number(row.CongestionLevel)
      : NaN;
  const rawSpeed =
    row.TravelSpeed !== undefined && row.TravelSpeed !== null && row.TravelSpeed !== ''
      ? Number(row.TravelSpeed)
      : NaN;
  const rawTime =
    row.TravelTime !== undefined && row.TravelTime !== null && row.TravelTime !== ''
      ? Number(row.TravelTime)
      : NaN;
  const updatedAt = parseTimestampMs(row.DataCollectTime, fetchedAt);

  if (level === -1 || rawSpeed === -1 || rawTime === -1) {
    return { status: 'closed', speedKmh: null, updatedAt };
  }

  const speedKmh =
    Number.isFinite(rawSpeed) && rawSpeed > 0 && rawSpeed < 250 ? Math.round(rawSpeed * 10) / 10 : null;

  let status: TrafficStatus = 'no_data';
  if (Number.isFinite(level) && level >= 1 && level <= 5) {
    status = level === 1 ? 'flowing' : level === 2 ? 'busy' : 'congested';
  } else if (speedKmh !== null) {
    status = classifySpeedStatus(speedKmh);
  }

  return {
    status,
    speedKmh,
    updatedAt: status === 'no_data' ? null : updatedAt,
  };
}

export function indexLiveTraffic(rows: readonly TdxLiveTrafficRow[], fetchedAt: number | null): Map<string, ParsedLiveSection> {
  const map = new Map<string, ParsedLiveSection>();
  for (const row of rows) {
    const id = row.SectionID?.trim();
    if (!id) continue;
    map.set(id, parseLiveTrafficRow(row, fetchedAt));
  }
  return map;
}

/** 解析單一 LinkFlow 的有效車速與車流量（輛／分鐘） */
function summarizeLinkFlow(flow: TdxVdLinkFlow): { speedKmh: number | null; volumePerMin: number | null } {
  let totalVolume = 0;
  let hasVolume = false;
  let weightedSpeedSum = 0;
  let speedWeightSum = 0;
  let plainSpeedSum = 0;
  let plainSpeedCount = 0;

  for (const lane of flow.Lanes ?? []) {
    let laneVol = 0;
    let laneHasVol = false;
    let vehSpeedSum = 0;
    let vehSpeedVol = 0;
    for (const v of lane.Vehicles ?? []) {
      const vol = Number(v.Volume);
      const vSpd = Number(v.Speed);
      if (Number.isFinite(vol) && vol >= 0 && vol <= 1000) {
        laneVol += vol;
        laneHasVol = true;
        if (Number.isFinite(vSpd) && vSpd > 0 && vSpd < 250) {
          vehSpeedSum += vSpd * vol;
          vehSpeedVol += vol;
        }
      }
    }
    if (laneHasVol) {
      totalVolume += laneVol;
      hasVolume = true;
    }

    const rawLaneSpeed = lane.Speed !== undefined && lane.Speed !== null && lane.Speed !== '' ? Number(lane.Speed) : NaN;
    const laneSpeed =
      Number.isFinite(rawLaneSpeed) && rawLaneSpeed > 0 && rawLaneSpeed < 250
        ? rawLaneSpeed
        : vehSpeedVol > 0
          ? vehSpeedSum / vehSpeedVol
          : null;

    if (laneSpeed !== null) {
      if (laneHasVol && laneVol > 0) {
        weightedSpeedSum += laneSpeed * laneVol;
        speedWeightSum += laneVol;
      } else {
        plainSpeedSum += laneSpeed;
        plainSpeedCount++;
      }
    }
  }

  const speedKmh =
    speedWeightSum > 0
      ? Math.round((weightedSpeedSum / speedWeightSum) * 10) / 10
      : plainSpeedCount > 0
        ? Math.round((plainSpeedSum / plainSpeedCount) * 10) / 10
        : null;

  return {
    speedKmh,
    volumePerMin: hasVolume ? Math.round(totalVolume * 10) / 10 : null,
  };
}

// ───────────────────────── 角度與空間索引 ─────────────────────────

/** 兩個方位角（0..360）的最小夾角（0..180） */
export function angleDiffDeg(a: number, b: number): number {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

/** 判斷路段方位角相對於路線切線方向為同向、對向或垂直（不符） */
export function classifyDirection(
  routeBearing: number,
  targetBearing: number,
  maxAngleDeg = TRAFFIC_SECTION_MAX_ANGLE_DEG,
): TrafficDirection | null {
  const diff = angleDiffDeg(routeBearing, targetBearing);
  if (diff <= maxAngleDeg) return 'same';
  if (diff >= 180 - maxAngleDeg) return 'opposite';
  return null;
}

const M_PER_DEG = 111_320;
const CELL_M = 200;

interface SectionSeg {
  secIdx: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  bearing: number;
}

function distToSeg(px: number, py: number, s: SectionSeg): number {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - s.ax) * dx + (py - s.ay) * dy) / len2));
  return Math.hypot(px - (s.ax + dx * t), py - (s.ay + dy * t));
}

export class SectionSpatialIndex {
  private readonly cells = new Map<string, SectionSeg[]>();
  private readonly lat0: number;
  private readonly lng0: number;
  private readonly kx: number;

  constructor(
    readonly sections: readonly StaticTrafficSection[],
    origin: LatLng,
  ) {
    this.lat0 = origin.lat;
    this.lng0 = origin.lng;
    this.kx = Math.cos((origin.lat * Math.PI) / 180) * M_PER_DEG;

    sections.forEach((sec, secIdx) => {
      for (const line of sec.polylines) {
        for (let i = 0; i < line.length - 1; i++) {
          const pA = line[i]!;
          const pB = line[i + 1]!;
          const a = this.xy(pA.lat, pA.lng);
          const b = this.xy(pB.lat, pB.lng);
          if (a.x === b.x && a.y === b.y) continue;
          const seg: SectionSeg = {
            secIdx,
            ax: a.x,
            ay: a.y,
            bx: b.x,
            by: b.y,
            bearing: bearingDeg(pA, pB),
          };
          const x0 = Math.floor(Math.min(a.x, b.x) / CELL_M);
          const x1 = Math.floor(Math.max(a.x, b.x) / CELL_M);
          const y0 = Math.floor(Math.min(a.y, b.y) / CELL_M);
          const y1 = Math.floor(Math.max(a.y, b.y) / CELL_M);
          for (let x = x0; x <= x1; x++) {
            for (let y = y0; y <= y1; y++) {
              const key = `${x},${y}`;
              const list = this.cells.get(key);
              if (list) list.push(seg);
              else this.cells.set(key, [seg]);
            }
          }
        }
      }
    });
  }

  private xy(lat: number, lng: number) {
    return { x: (lng - this.lng0) * this.kx, y: (lat - this.lat0) * M_PER_DEG };
  }

  /** 回傳在 maxOffsetM 內、切線夾角 <= maxAngleDeg 的候選路段（每個 SectionID 保留最近距離與方向） */
  matchCandidates(
    p: LatLng,
    routeBearing: number,
    maxOffsetM = TRAFFIC_SECTION_CORRIDOR_M,
    maxAngleDeg = TRAFFIC_SECTION_MAX_ANGLE_DEG,
  ): { same: Map<number, number>; opposite: Map<number, number> } {
    const { x, y } = this.xy(p.lat, p.lng);
    const r = Math.ceil(maxOffsetM / CELL_M);
    const cx = Math.floor(x / CELL_M);
    const cy = Math.floor(y / CELL_M);
    const seen = new Set<SectionSeg>();
    const same = new Map<number, number>();
    const opposite = new Map<number, number>();

    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const list = this.cells.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (const seg of list) {
          if (seen.has(seg)) continue;
          seen.add(seg);
          const d = distToSeg(x, y, seg);
          if (d > maxOffsetM) continue;
          const dir = classifyDirection(routeBearing, seg.bearing, maxAngleDeg);
          if (!dir) continue;
          const bucket = dir === 'same' ? same : opposite;
          const prev = bucket.get(seg.secIdx);
          if (prev === undefined || d < prev) bucket.set(seg.secIdx, d);
        }
      }
    }
    return { same, opposite };
  }
}

// ───────────────────────── VD 空間索引與優先配對 ─────────────────────────

interface IndexedVd {
  vd: StaticTrafficVd;
  live: TdxVdLiveRow | null;
  fetchedAt: number | null;
}

function normalizeRoadNameForCompare(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/臺/g, '台')
    .replace(/\s+/g, '')
    .replace(/([一二三四五六七八九十]+段|\d+段)$/, '')
    .trim();
}

function roadNameMatches(vdRoadName: string | null, routeSeg: RouteRoadSegment | null): boolean {
  if (!vdRoadName || !routeSeg) return false;
  const a = normalizeRoadNameForCompare(vdRoadName);
  if (!a) return false;
  const cand1 = normalizeRoadNameForCompare(routeSeg.name);
  const cand2 = normalizeRoadNameForCompare(routeSeg.ref);
  return Boolean((cand1 && (a.includes(cand1) || cand1.includes(a))) || (cand2 && (a.includes(cand2) || cand2.includes(a))));
}

function evaluateVdForDirection(
  item: IndexedVd,
  targetDir: TrafficDirection,
  routeBearing: number,
  routeSeg: RouteRoadSegment | null,
): {
  status: TrafficStatus;
  speedKmh: number | null;
  volumePerMin: number | null;
  updatedAt: number | null;
  nameMatched: boolean;
  dirMatched: boolean;
} | null {
  const { vd, live, fetchedAt } = item;
  if (!live || Number(live.Status) !== 0) return null;
  const updatedAt = parseTimestampMs(live.DataCollectTime, fetchedAt);
  const nameMatched = roadNameMatches(vd.roadName, routeSeg);

  const linkById = new Map(vd.links.map((l) => [l.linkId, l]));
  const matchingFlows: TdxVdLinkFlow[] = [];
  let dirMatched = false;
  let hasDirectionalInfo = false;

  for (const flow of live.LinkFlows ?? []) {
    const meta = flow.LinkID ? linkById.get(flow.LinkID) : undefined;
    if (meta && meta.bearing !== null) {
      hasDirectionalInfo = true;
      const dir = classifyDirection(routeBearing, meta.bearing, TRAFFIC_SECTION_MAX_ANGLE_DEG);
      if (dir === targetDir) {
        dirMatched = true;
        matchingFlows.push(flow);
      }
    }
  }

  // 若 VD 沒有任何方位角資訊：只允許單向且沒有方位角的資料給同向（或在路名相符時採用）
  if (!hasDirectionalInfo) {
    if (targetDir === 'opposite') return null;
    if (live.LinkFlows && live.LinkFlows.length > 0) {
      matchingFlows.push(...live.LinkFlows);
    }
  }

  if (matchingFlows.length === 0) return null;

  let totalVol = 0;
  let hasVol = false;
  let weightedSpeedSum = 0;
  let speedWeight = 0;
  let plainSpeedSum = 0;
  let plainSpeedCount = 0;

  for (const flow of matchingFlows) {
    const s = summarizeLinkFlow(flow);
    if (s.volumePerMin !== null) {
      totalVol += s.volumePerMin;
      hasVol = true;
    }
    if (s.speedKmh !== null) {
      if (s.volumePerMin !== null && s.volumePerMin > 0) {
        weightedSpeedSum += s.speedKmh * s.volumePerMin;
        speedWeight += s.volumePerMin;
      } else {
        plainSpeedSum += s.speedKmh;
        plainSpeedCount++;
      }
    }
  }

  const speedKmh =
    speedWeight > 0
      ? Math.round((weightedSpeedSum / speedWeight) * 10) / 10
      : plainSpeedCount > 0
        ? Math.round((plainSpeedSum / plainSpeedCount) * 10) / 10
        : null;
  const volumePerMin = hasVol ? Math.round(totalVol * 10) / 10 : null;

  if (speedKmh === null && volumePerMin === null) return null;
  const status: TrafficStatus = speedKmh !== null ? classifySpeedStatus(speedKmh) : 'no_data';

  return {
    status,
    speedKmh,
    volumePerMin,
    updatedAt,
    nameMatched,
    dirMatched,
  };
}

// ───────────────────────── 路線切段整合 ─────────────────────────

export const TRAFFIC_SAMPLE_STEP_M = 25;

interface SampleCell {
  status: TrafficStatus;
  speedKmh: number | null;
  volumePerMin: number | null;
  direction: TrafficDirection;
  source: Exclude<TrafficSource, 'none'>;
  updatedAt: number | null;
  roadName: string | null;
}

function sameSampleCell(a: SampleCell | null, b: SampleCell | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.status === b.status &&
    a.speedKmh === b.speedKmh &&
    a.volumePerMin === b.volumePerMin &&
    a.direction === b.direction &&
    a.source === b.source &&
    a.updatedAt === b.updatedAt &&
    a.roadName === b.roadName
  );
}

function findRouteRoadAt(roadSegments: readonly RouteRoadSegment[], distM: number): RouteRoadSegment | null {
  for (const r of roadSegments) {
    if (distM >= r.startDistM && distM <= r.endDistM) return r;
  }
  return null;
}

export interface MatchRouteTrafficInput {
  points: readonly RoutePoint[];
  sections: readonly StaticTrafficSection[];
  liveSections: ReadonlyMap<string, ParsedLiveSection>;
  vds: readonly StaticTrafficVd[];
  liveVds: ReadonlyMap<string, { row: TdxVdLiveRow; fetchedAt: number | null }>;
  routeRoads?: readonly RouteRoadSegment[];
}

/**
 * 將靜態／動態 TDX 路段路況與 VD 車流對應到活動路線，依方向切出連續區間，未涵蓋區間誠實標為 no_data。
 * 重疊時 live_section 優先於 vd。
 */
export function matchTrafficToRoute(input: MatchRouteTrafficInput): RouteTrafficSegment[] {
  const { points, sections, liveSections, vds, liveVds, routeRoads = [] } = input;
  if (points.length < 2) return [];
  const totalM = points.at(-1)!.distM;
  if (totalM <= 0) return [];

  const sectionIndex = new SectionSpatialIndex(sections, points[0]!);
  const indexedVds: IndexedVd[] = vds.map((vd) => {
    const hit = liveVds.get(vd.id);
    return { vd, live: hit?.row ?? null, fetchedAt: hit?.fetchedAt ?? null };
  });

  // 預先篩出在整條路線 300 m 包圍盒內的 VD，加速每個取樣點的距離計算
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  const padDeg = (TRAFFIC_VD_CORRIDOR_M + 100) / M_PER_DEG;
  const padLng = padDeg / Math.max(0.2, Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180));
  const nearbyVds = indexedVds.filter(
    ({ vd, live }) =>
      live !== null &&
      Number(live.Status) === 0 &&
      vd.lat >= minLat - padDeg &&
      vd.lat <= maxLat + padDeg &&
      vd.lng >= minLng - padLng &&
      vd.lng <= maxLng + padLng,
  );

  // 沿路線每 TRAFFIC_SAMPLE_STEP_M 取樣
  const sampleDists: number[] = [];
  for (let d = 0; d < totalM; d += TRAFFIC_SAMPLE_STEP_M) sampleDists.push(d);
  if (sampleDists.length === 0 || sampleDists.at(-1)! < totalM) sampleDists.push(totalM);

  const sameCells: (SampleCell | null)[] = new Array(sampleDists.length).fill(null);
  const oppCells: (SampleCell | null)[] = new Array(sampleDists.length).fill(null);

  let prevSameSecIdx: number | null = null;
  let prevOppSecIdx: number | null = null;

  const pickBestSection = (
    cands: Map<number, number>,
    prevIdx: number | null,
  ): { secIdx: number; sec: StaticTrafficSection; live: ParsedLiveSection } | null => {
    let best: { secIdx: number; sec: StaticTrafficSection; live: ParsedLiveSection; score: number } | null = null;
    for (const [secIdx, distM] of cands) {
      const sec = sections[secIdx]!;
      const live = liveSections.get(sec.id);
      if (!live || live.status === 'no_data') continue;
      // 距離差在 5 m 內偏好延續上一點的路段，減少平行或交叉路口跳動
      const stickyBonus = prevIdx === secIdx ? -5 : 0;
      const score = distM + stickyBonus;
      if (!best || score < best.score) {
        best = { secIdx, sec, live, score };
      }
    }
    return best;
  };

  const pickBestVd = (
    pt: LatLng,
    routeBearing: number,
    dir: TrafficDirection,
    routeSeg: RouteRoadSegment | null,
  ) => {
    let best: {
      vd: StaticTrafficVd;
      evalRes: NonNullable<ReturnType<typeof evaluateVdForDirection>>;
      rank: number;
      distM: number;
    } | null = null;
    for (const item of nearbyVds) {
      const d = haversineM(pt, item.vd);
      if (d > TRAFFIC_VD_CORRIDOR_M) continue;
      const evalRes = evaluateVdForDirection(item, dir, routeBearing, routeSeg);
      if (!evalRes) continue;
      // 優先順序：路名與方向皆相符 (0) > 路名或方向相符 (1) > 其他 (2)，同級取距離最近
      const rank = evalRes.nameMatched && evalRes.dirMatched ? 0 : evalRes.nameMatched || evalRes.dirMatched ? 1 : 2;
      if (!best || rank < best.rank || (rank === best.rank && d < best.distM)) {
        best = { vd: item.vd, evalRes, rank, distM: d };
      }
    }
    return best;
  };

  for (let i = 0; i < sampleDists.length; i++) {
    const dist = sampleDists[i]!;
    const pt = pointAtDistance(points, dist)!;
    const ahead = pointAtDistance(points, Math.min(totalM, dist + TRAFFIC_SAMPLE_STEP_M))!;
    const behind = pointAtDistance(points, Math.max(0, dist - TRAFFIC_SAMPLE_STEP_M))!;
    const routeBearing = bearingDeg(behind, ahead);
    const routeSeg = findRouteRoadAt(routeRoads, dist);

    const secCands = sectionIndex.matchCandidates(pt, routeBearing);

    const resolveDir = (dir: TrafficDirection, cands: Map<number, number>, prevSecIdx: number | null): { cell: SampleCell | null; secIdx: number | null } => {
      const secHit = pickBestSection(cands, prevSecIdx);
      const vdHit = pickBestVd(pt, routeBearing, dir, routeSeg);

      if (secHit) {
        const closed = secHit.live.status === 'closed';
        const volumePerMin = !closed && vdHit ? vdHit.evalRes.volumePerMin : null;
        return {
          secIdx: secHit.secIdx,
          cell: {
            status: secHit.live.status,
            speedKmh: secHit.live.speedKmh,
            volumePerMin,
            direction: dir,
            source: 'live_section',
            updatedAt: secHit.live.updatedAt,
            roadName: secHit.sec.roadName,
          },
        };
      }

      if (vdHit && vdHit.evalRes.status !== 'no_data') {
        return {
          secIdx: null,
          cell: {
            status: vdHit.evalRes.status,
            speedKmh: vdHit.evalRes.speedKmh,
            volumePerMin: vdHit.evalRes.volumePerMin,
            direction: dir,
            source: 'vd',
            updatedAt: vdHit.evalRes.updatedAt,
            roadName: vdHit.vd.roadName,
          },
        };
      }

      return { secIdx: null, cell: null };
    };

    const sameRes = resolveDir('same', secCands.same, prevSameSecIdx);
    sameCells[i] = sameRes.cell;
    prevSameSecIdx = sameRes.secIdx;

    const oppRes = resolveDir('opposite', secCands.opposite, prevOppSecIdx);
    oppCells[i] = oppRes.cell;
    prevOppSecIdx = oppRes.secIdx;
  }

  // 將取樣點轉成區間（分界取相鄰取樣點中點）
  const bounds = sampleDists.map((d, i) => ({
    start: i === 0 ? 0 : Math.round((sampleDists[i - 1]! + d) / 2),
    end: i === sampleDists.length - 1 ? Math.round(totalM) : Math.round((d + sampleDists[i + 1]!) / 2),
  }));

  const coalesceDir = (cells: readonly (SampleCell | null)[]): RouteTrafficSegment[] => {
    const out: RouteTrafficSegment[] = [];
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]!;
      const b = bounds[i]!;
      if (!c || b.end <= b.start) continue;
      const last = out.at(-1);
      if (last && last.endDistM === b.start && sameSampleCell(c, {
        status: last.status,
        speedKmh: last.speedKmh,
        volumePerMin: last.volumePerMin,
        direction: last.direction!,
        source: last.source as Exclude<TrafficSource, 'none'>,
        updatedAt: last.updatedAt,
        roadName: last.roadName ?? null,
      })) {
        last.endDistM = b.end;
      } else {
        out.push({
          startDistM: b.start,
          endDistM: b.end,
          status: c.status,
          speedKmh: c.speedKmh,
          volumePerMin: c.volumePerMin,
          direction: c.direction,
          source: c.source,
          updatedAt: c.updatedAt,
          roadName: c.roadName,
        });
      }
    }
    return out;
  };

  const sameSegs = coalesceDir(sameCells);
  const oppSegs = coalesceDir(oppCells);

  // 未涵蓋任何路況（同向與對向皆無資料）的區間誠實標為 no_data
  const noDataSegs: RouteTrafficSegment[] = [];
  for (let i = 0; i < sampleDists.length; i++) {
    if (sameCells[i] !== null || oppCells[i] !== null) continue;
    const b = bounds[i]!;
    if (b.end <= b.start) continue;
    const last = noDataSegs.at(-1);
    if (last && last.endDistM === b.start) {
      last.endDistM = b.end;
    } else {
      noDataSegs.push({
        startDistM: b.start,
        endDistM: b.end,
        status: 'no_data',
        speedKmh: null,
        volumePerMin: null,
        direction: null,
        source: 'none',
        updatedAt: null,
      });
    }
  }

  const DIR_ORDER: Record<string, number> = { same: 0, opposite: 1 };
  return [...sameSegs, ...oppSegs, ...noDataSegs].sort((a, b) => {
    if (a.startDistM !== b.startDistM) return a.startDistM - b.startDistM;
    if (a.endDistM !== b.endDistM) return a.endDistM - b.endDistM;
    return (DIR_ORDER[a.direction ?? ''] ?? 2) - (DIR_ORDER[b.direction ?? ''] ?? 2);
  });
}
