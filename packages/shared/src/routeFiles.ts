/**
 * 路線檔案的產生與解析：GPX 1.1、TCX（Course）、FIT（Course，見 fit.ts）。
 * 不依賴 Node 或 DOM：XML 用簡單的掃描器解析，只讀需要的元素。
 * 沒有海拔的點不輸出海拔欄位，匯入時檔案沒有海拔就是 null。
 */
import {
  decodeFit,
  encodeFitCourse,
  FIT_COURSE_POINT_TYPE,
  FitError,
  type FitCourseMark,
  type FitCoursePointTypeName,
} from './fit.js';
import { haversineM } from './geo.js';
import type { RawPoint } from './routeStats.js';
import { utf8Decode, utf8Encode } from './text.js';
import type { PoiCategory, Route, RoutePoint, Waypoint } from './schemas.js';

export type RouteFileFormat = 'gpx' | 'tcx' | 'fit';

export const ROUTE_FILE_MIME: Record<RouteFileFormat, string> = {
  gpx: 'application/gpx+xml',
  tcx: 'application/vnd.garmin.tcx+xml',
  fit: 'application/vnd.ant.fit',
};

export class RouteFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RouteFileError';
  }
}

/** 沿線地點分類對應到官方 Garmin FIT SDK 的 course_point 類型；無對應者用 generic */
export const POI_CATEGORY_COURSE_POINT_TYPE: Record<PoiCategory, FitCoursePointTypeName> = {
  convenience: 'store',
  fuel: 'generic',
  water: 'water',
  toilet: 'toilet',
  bike_shop: 'service',
  police: 'generic',
  train_station: 'transport',
  favorite: 'food',
};

const GPX_COURSE_POINT_SYM: Record<FitCoursePointTypeName, string> = {
  generic: 'Flag, Blue',
  water: 'Drinking Water',
  food: 'Food Source',
  first_aid: 'Medical Facility',
  aid_station: 'Medical Facility',
  rest_area: 'Restroom',
  service: 'Repair Service',
  toilet: 'Restroom',
  store: 'Convenience Store',
  transport: 'Ground Transportation',
};

export interface RouteCoursePoint {
  lat: number;
  lng: number;
  /** 沿路線的累積里程（公尺） */
  distM: number;
  name: string;
  /** FIT course_point 類型；未指定時為 generic */
  type?: FitCoursePointTypeName;
  /** 選填備註（輸出到 GPX <desc>） */
  note?: string | null;
}

export type ExportableRoute = Pick<
  Route,
  'name' | 'points' | 'waypoints' | 'distanceM' | 'ascentM' | 'descentM' | 'createdAt'
> & {
  /** 沿線地點等額外標記：FIT 寫成 course_point（依里程排序）、GPX 寫成 <wpt> */
  coursePoints?: readonly RouteCoursePoint[];
};

/**
 * FIT 與 TCX 的每個點都要求時間。路線沒有真正的時間，所以用這個虛擬配速產生，
 * 只代表「跟虛擬對手比」的預設速度（約 20 km/h），不是任何人的實測資料。
 */
export const VIRTUAL_PACE_MPS = 20 / 3.6;

/** 固定的起始時間讓同一條路線每次匯出的檔案相同 */
const exportStartTime = (r: ExportableRoute) => r.createdAt;

// ───────────────────────── 標記點 ─────────────────────────

export interface RouteMark {
  lat: number;
  lng: number;
  distM: number;
  name: string;
  kind: 'start' | 'via' | 'end';
}

/** 起點、途經圖釘、終點。途經點以最接近的路線點定位里程 */
export function routeMarks(route: Pick<Route, 'points' | 'waypoints'>): RouteMark[] {
  const pts = route.points;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return [];
  const wps = route.waypoints;
  const marks: RouteMark[] = [
    { lat: first.lat, lng: first.lng, distM: first.distM, name: wps[0]?.name || '起點', kind: 'start' },
  ];
  let searchFrom = 0;
  for (let i = 1; i < wps.length - 1; i++) {
    const w = wps[i] as Waypoint;
    let best = searchFrom;
    let bestD = Infinity;
    for (let j = searchFrom; j < pts.length; j++) {
      const d = haversineM(w, pts[j] as RoutePoint);
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    }
    searchFrom = best;
    const p = pts[best] as RoutePoint;
    marks.push({ lat: p.lat, lng: p.lng, distM: p.distM, name: w.name || `途經點 ${i}`, kind: 'via' });
  }
  marks.push({
    lat: last.lat,
    lng: last.lng,
    distM: last.distM,
    name: (wps.length > 1 ? wps[wps.length - 1]?.name : undefined) || '終點',
    kind: 'end',
  });
  return marks;
}

// ───────────────────────── XML 小工具 ─────────────────────────

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 找出所有 <tag ...>...</tag> 或 <tag .../>（忽略命名空間前綴），回傳屬性字串與內容 */
function* elements(xml: string, tag: string): Generator<{ attrs: string; inner: string }> {
  const re = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}\\s*>)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) yield { attrs: m[1] ?? '', inner: m[2] ?? '' };
}

function firstText(xml: string, tag: string): string | null {
  for (const el of elements(xml, tag)) {
    const t = unescapeXml(el.inner).trim();
    return t || null;
  }
  return null;
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function num(s: string | null): number | null {
  if (s == null || s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const fmtCoord = (v: number) => v.toFixed(6);
const fmtEle = (v: number) => v.toFixed(1);
const isoAt = (startMs: number, distM: number) =>
  new Date(startMs + Math.round((distM / VIRTUAL_PACE_MPS) * 1000)).toISOString().replace(/\.\d{3}Z$/, 'Z');

// ───────────────────────── GPX ─────────────────────────

export function routeToGpx(route: ExportableRoute): string {
  const name = escapeXml(route.name);
  const markWpts = routeMarks(route).map((m) => {
    const sym = m.kind === 'start' ? 'Flag, Green' : m.kind === 'end' ? 'Flag, Red' : 'Flag, Blue';
    return `  <wpt lat="${fmtCoord(m.lat)}" lon="${fmtCoord(m.lng)}"><name>${escapeXml(m.name)}</name><sym>${sym}</sym><type>${m.kind}</type></wpt>`;
  });
  const poiWpts = [...(route.coursePoints ?? [])]
    .sort((a, b) => a.distM - b.distM)
    .map((cp) => {
      const type = cp.type ?? 'generic';
      const sym = GPX_COURSE_POINT_SYM[type];
      const desc = cp.note?.trim() ? `<desc>${escapeXml(cp.note.trim())}</desc>` : '';
      return `  <wpt lat="${fmtCoord(cp.lat)}" lon="${fmtCoord(cp.lng)}"><name>${escapeXml(cp.name)}</name>${desc}<sym>${escapeXml(sym)}</sym><type>${escapeXml(type)}</type></wpt>`;
    });
  const wpts = [...markWpts, ...poiWpts].join('\n');
  const trkpts = route.points
    .map((p) =>
      p.eleM == null
        ? `      <trkpt lat="${fmtCoord(p.lat)}" lon="${fmtCoord(p.lng)}"/>`
        : `      <trkpt lat="${fmtCoord(p.lat)}" lon="${fmtCoord(p.lng)}"><ele>${fmtEle(p.eleM)}</ele></trkpt>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="CycleEagleEye" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${name}</name>
    <time>${new Date(exportStartTime(route)).toISOString()}</time>
  </metadata>
${wpts}
  <trk>
    <name>${name}</name>
    <type>cycling</type>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`;
}

export interface ParsedGpxWaypoint {
  lat: number;
  lng: number;
  name: string | null;
  desc: string | null;
  sym: string | null;
  type: string | null;
}

/** 解析 GPX 裡的所有 <wpt> 航點 */
export function parseGpxWaypoints(xml: string): ParsedGpxWaypoint[] {
  if (!/<(?:[\w.-]+:)?gpx\b/.test(xml)) throw new RouteFileError('不是 GPX 檔');
  const out: ParsedGpxWaypoint[] = [];
  for (const el of elements(xml, 'wpt')) {
    const lat = num(attr(el.attrs, 'lat'));
    const lng = num(attr(el.attrs, 'lon'));
    if (lat == null || lng == null) continue;
    out.push({
      lat,
      lng,
      name: firstText(el.inner, 'name'),
      desc: firstText(el.inner, 'desc'),
      sym: firstText(el.inner, 'sym'),
      type: firstText(el.inner, 'type'),
    });
  }
  return out;
}

export interface ParsedRouteFile {
  name: string | null;
  points: RawPoint[];
}

export function parseGpx(xml: string): ParsedRouteFile {
  if (!/<(?:[\w.-]+:)?gpx\b/.test(xml)) throw new RouteFileError('不是 GPX 檔');
  const read = (tag: string) => {
    const pts: RawPoint[] = [];
    for (const el of elements(xml, tag)) {
      const lat = num(attr(el.attrs, 'lat'));
      const lng = num(attr(el.attrs, 'lon'));
      if (lat == null || lng == null) continue;
      pts.push({ lat, lng, eleM: num(firstText(el.inner, 'ele')) });
    }
    return pts;
  };
  // 軌跡優先；只有 <rte> 的檔案就讀 <rtept>
  let points = read('trkpt');
  if (points.length < 2) points = read('rtept');
  const metadata = firstText(xml, 'metadata');
  const trk = firstText(xml, 'trk') ?? firstText(xml, 'rte');
  const name = (metadata && firstText(metadata, 'name')) || (trk && firstText(trk, 'name')) || null;
  return { name, points };
}

// ───────────────────────── TCX ─────────────────────────

/** TCX schema 限制 Course 名稱最多 15 個字、CoursePoint 名稱最多 10 個字 */
const clip = (s: string, n: number) => Array.from(s).slice(0, n).join('');

export function routeToTcx(route: ExportableRoute): string {
  const start = exportStartTime(route);
  const pts = route.points;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) throw new RouteFileError('路線沒有任何點');
  const totalS = Math.round(last.distM / VIRTUAL_PACE_MPS);
  const pos = (p: { lat: number; lng: number }) =>
    `<Position><LatitudeDegrees>${fmtCoord(p.lat)}</LatitudeDegrees><LongitudeDegrees>${fmtCoord(p.lng)}</LongitudeDegrees></Position>`;
  const trackpoints = pts
    .map(
      (p) =>
        `        <Trackpoint><Time>${isoAt(start, p.distM)}</Time>${pos(p)}${
          p.eleM == null ? '' : `<AltitudeMeters>${fmtEle(p.eleM)}</AltitudeMeters>`
        }<DistanceMeters>${p.distM.toFixed(1)}</DistanceMeters></Trackpoint>`,
    )
    .join('\n');
  const coursePoints = routeMarks(route)
    .map(
      (m) =>
        `      <CoursePoint><Name>${escapeXml(clip(m.name, 10))}</Name><Time>${isoAt(start, m.distM)}</Time>${pos(m)}<PointType>Generic</PointType></CoursePoint>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Courses>
    <Course>
      <Name>${escapeXml(clip(route.name, 15))}</Name>
      <Lap>
        <TotalTimeSeconds>${totalS}</TotalTimeSeconds>
        <DistanceMeters>${last.distM.toFixed(1)}</DistanceMeters>
        <BeginPosition><LatitudeDegrees>${fmtCoord(first.lat)}</LatitudeDegrees><LongitudeDegrees>${fmtCoord(first.lng)}</LongitudeDegrees></BeginPosition>
        <EndPosition><LatitudeDegrees>${fmtCoord(last.lat)}</LatitudeDegrees><LongitudeDegrees>${fmtCoord(last.lng)}</LongitudeDegrees></EndPosition>
        <Intensity>Active</Intensity>
      </Lap>
      <Track>
${trackpoints}
      </Track>
${coursePoints}
    </Course>
  </Courses>
</TrainingCenterDatabase>
`;
}

export function parseTcx(xml: string): ParsedRouteFile {
  if (!/<(?:[\w.-]+:)?TrainingCenterDatabase\b/.test(xml)) throw new RouteFileError('不是 TCX 檔');
  const points: RawPoint[] = [];
  for (const tp of elements(xml, 'Trackpoint')) {
    const position = firstText(tp.inner, 'Position');
    if (!position) continue;
    const lat = num(firstText(position, 'LatitudeDegrees'));
    const lng = num(firstText(position, 'LongitudeDegrees'));
    if (lat == null || lng == null) continue;
    points.push({ lat, lng, eleM: num(firstText(tp.inner, 'AltitudeMeters')) });
  }
  // Course 的 <Name>；活動檔沒有名稱
  const course = firstText(xml, 'Course');
  const name = course ? firstText(course.split(/<(?:[\w.-]+:)?Lap\b/)[0] ?? '', 'Name') : null;
  return { name, points };
}

// ───────────────────────── FIT ─────────────────────────

export function routeToFit(route: ExportableRoute): Uint8Array {
  const baseMarks: FitCourseMark[] = routeMarks(route).map((m) => ({
    lat: m.lat,
    lng: m.lng,
    distM: m.distM,
    name: m.name,
    type: FIT_COURSE_POINT_TYPE.generic,
  }));
  const extraMarks: FitCourseMark[] = (route.coursePoints ?? []).map((cp) => ({
    lat: cp.lat,
    lng: cp.lng,
    distM: Math.max(0, cp.distM),
    name: cp.name,
    type: FIT_COURSE_POINT_TYPE[cp.type ?? 'generic'],
  }));
  const marks = extraMarks.length > 0 ? [...baseMarks, ...extraMarks].sort((a, b) => a.distM - b.distM) : baseMarks;
  return encodeFitCourse({
    name: route.name,
    points: route.points,
    marks,
    ascentM: route.ascentM,
    descentM: route.descentM,
    startTime: exportStartTime(route),
    paceMps: VIRTUAL_PACE_MPS,
  });
}

export function parseFit(bytes: Uint8Array): ParsedRouteFile {
  try {
    return decodeFit(bytes);
  } catch (err) {
    if (err instanceof FitError) throw new RouteFileError(err.message);
    throw err;
  }
}

// ───────────────────────── 統一入口 ─────────────────────────

/** 依副檔名或內容判斷格式；判斷不出來回 null */
export function detectRouteFormat(fileName: string, bytes: Uint8Array): RouteFileFormat | null {
  const ext = /\.(gpx|tcx|fit)$/i.exec(fileName)?.[1]?.toLowerCase();
  if (ext === 'gpx' || ext === 'tcx' || ext === 'fit') return ext;
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(8, 12)) === '.FIT') return 'fit';
  const head = utf8Decode(bytes.subarray(0, 2048));
  if (/<(?:[\w.-]+:)?gpx\b/.test(head)) return 'gpx';
  if (/<(?:[\w.-]+:)?TrainingCenterDatabase\b/.test(head)) return 'tcx';
  return null;
}

export function parseRouteFile(format: RouteFileFormat, bytes: Uint8Array): ParsedRouteFile {
  const parsed =
    format === 'fit' ? parseFit(bytes) : format === 'gpx' ? parseGpx(decodeText(bytes)) : parseTcx(decodeText(bytes));
  if (parsed.points.length < 2) throw new RouteFileError('檔案裡找不到足夠的軌跡點（至少要兩個有座標的點）');
  return parsed;
}

function decodeText(bytes: Uint8Array): string {
  return utf8Decode(bytes).replace(/^﻿/, '');
}
