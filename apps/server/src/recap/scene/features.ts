/**
 * 團騎紀念片的周邊物件、海岸線與華南路 Overpass 查詢與解析。
 *
 * - 所有查詢皆經由共用的 OverpassService（節流、雙端點切換、重試）與 SQLite KvCache（14 天快取）。
 * - 失敗時回傳空陣列與 ok: false，不造假、不快取失敗結果。
 */
import { createHash } from 'node:crypto';
import {
  RECAP_AQUACULTURE_MAX_FROM_ROUTE_M,
  RECAP_FAR_FEATURE_MAX_FROM_ROUTE_M,
  RECAP_STREET_FURNITURE_MAX_FROM_ROUTE_M,
  RECAP_WIND_TURBINE_MAX_FROM_ROUTE_M,
  RECAP_ZONE_COAST_MAX_DIST_M,
  corridorTiles,
  haversineM,
  type CorridorTile,
  type LatLng,
  type RecapFeatureKind,
  type RoutePoint,
  type TunnelWay,
} from '@cgel/shared';
import type { KvCache } from '../../mapdata/http.js';
import type { OverpassService } from '../../mapdata/overpass.js';
import { HUANAN_ROAD_BBOX, HUANAN_ROAD_NAME } from './landmarks.js';

/** Overpass 周邊物件快取時間（14 天） */
export const SCENE_OSM_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const SCENE_OSM_MAX_STALE_MS = 90 * 24 * 60 * 60 * 1000;

/** 近景 around 查詢半徑（略大於 250 m 以涵蓋路線簡化弦差，之後再用精確投影篩到 250 m） */
export const NEAR_QUERY_AROUND_M = 300;
const NEAR_CHUNK_MAX_POINTS = 70;
const NEAR_CHUNK_MAX_DIST_M = 15_000;
const NEAR_DECIMATE_STEP_M = 80;
const FAR_TILE_DEG = 0.25;
const FAR_TILES_PER_REQUEST = 4;
const COAST_TILE_DEG = 0.25;
const COAST_TILES_PER_REQUEST = 4;

/** 建物篩選門檻：面積 ≥ 180 m² 或樓層 ≥ 3 或高度 ≥ 10 m（排除超大校園 relation） */
export const BUILDING_MIN_AREA_M2 = 180;
export const BUILDING_MAX_AREA_M2 = 200_000;
export const BUILDING_MIN_LEVELS = 3;
export const BUILDING_MIN_HEIGHT_M = 10;
const METERS_PER_LEVEL = 3.2;

/** 紅綠燈與路燈的 around 查詢半徑（略大於 60 m 以涵蓋路線簡化弦差，之後再用精確投影篩到 60 m） */
export const STREET_FURNITURE_QUERY_AROUND_M = 75;
/** 大型火車站可放寬到 500 m（一般物件仍用 RECAP_FEATURE_MAX_FROM_ROUTE_M = 250 m） */
export const TRAIN_STATION_MAJOR_FROM_ROUTE_M = 500;
const TRAIN_STATION_MAJOR_AREA_M2 = 1500;
const TRAIN_STATION_MAJOR_HEIGHT_M = 12;

const M_PER_DEG_LAT = 111_320;

export interface RawOsmFeature {
  id: string;
  kind: RecapFeatureKind;
  lat: number;
  lng: number;
  name: string | null;
  heightM: number | null;
  eleM: number | null;
  areaM2: number | null;
  /** 覆寫距離路線上限（例如大型車站放寬到 500 m）；未設則依近景／遠景預設上限 */
  maxFromRouteM?: number;
}

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  geometry?: ({ lat: number; lon: number } | null)[];
  tags?: Record<string, string>;
}

interface OverpassJson {
  elements?: OverpassElement[];
  remark?: string;
}

// ───────────────────────── 標籤解析 ─────────────────────────

const SHED_BUILDINGS = new Set([
  'shed',
  'barn',
  'farm_auxiliary',
  'greenhouse',
  'warehouse',
  'industrial',
  'roof',
  'garage',
  'garages',
  'hut',
  'cabin',
  'farm',
]);

const APARTMENT_BUILDINGS = new Set([
  'apartments',
  'commercial',
  'office',
  'hotel',
  'hospital',
  'public',
  'civic',
  'retail',
  'dormitory',
  'university',
  'train_station',
]);

const SKIP_BUILDINGS = new Set(['no', 'bridge', 'ruins', 'construction', 'collapsed', 'demolished']);

const TOWER_KEEP_TYPES = new Set(['observation', 'communication', 'bell_tower', 'cooling', 'lighthouse', 'lighting', 'radar']);

function parseNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function parseHeight(tags: Record<string, string>): { heightM: number | null; levels: number | null } {
  const levels = parseNumber(tags['building:levels']);
  const rawH = parseNumber(tags.height ?? tags['building:height']);
  if (rawH !== null && rawH > 0 && rawH < 1000) return { heightM: Math.round(rawH * 10) / 10, levels };
  if (levels !== null && levels > 0 && levels < 200) return { heightM: Math.round(levels * METERS_PER_LEVEL * 10) / 10, levels };
  return { heightM: null, levels };
}

function elementCenter(e: OverpassElement): { lat: number; lng: number; areaM2: number | null } | null {
  if (typeof e.lat === 'number' && typeof e.lon === 'number') return { lat: e.lat, lng: e.lon, areaM2: null };
  if (e.bounds) {
    const { minlat, minlon, maxlat, maxlon } = e.bounds;
    const lat = (minlat + maxlat) / 2;
    const lng = (minlon + maxlon) / 2;
    const w = Math.max(0, maxlon - minlon) * M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
    const h = Math.max(0, maxlat - minlat) * M_PER_DEG_LAT;
    return { lat, lng, areaM2: Math.round(w * h) };
  }
  if (e.center) return { lat: e.center.lat, lng: e.center.lon, areaM2: null };
  return null;
}

function tagName(tags: Record<string, string>): string | null {
  const raw = tags['name:zh']?.trim() || tags.name?.trim() || '';
  return raw ? raw.slice(0, 80) : null;
}

/** 檳榔攤（台灣 OSM 常見標記：shop=betel_nut/beetlenut/betelnut、areca=yes、或 kiosk/tobacco 搭配名稱含檳榔） */
export function isBetelNutStand(tags: Record<string, string>): boolean {
  const shop = (tags.shop ?? '').toLowerCase();
  if (shop === 'betel_nut' || shop === 'beetlenut' || shop === 'betelnut') return true;
  if (tags.areca === 'yes') return true;
  if (shop === 'kiosk' || shop === 'tobacco') {
    const text = `${tags['name:zh'] ?? ''} ${tags.name ?? ''} ${tags.description ?? ''}`;
    if (/檳榔|betel/i.test(text)) return true;
  }
  return false;
}

/** 台鐵／高鐵／輕軌與捷運地面或高架站（排除地下車站） */
function isGroundTrainStation(tags: Record<string, string>): boolean {
  if (tags.railway !== 'station') return false;
  if (tags.location === 'underground' || tags.tunnel === 'yes') return false;
  const layer = parseNumber(tags.layer);
  if (layer !== null && layer < 0) return false;
  const level = parseNumber(tags.level);
  if (level !== null && level < 0) return false;
  // 捷運站（station=subway）若未標為地面／高架／建物或非負樓層，多屬地下站，避免誤放地面場景
  if (tags.station === 'subway') {
    const loc = (tags.location ?? '').toLowerCase();
    const hasSurfaceHint =
      loc === 'surface' ||
      loc === 'overground' ||
      loc === 'elevated' ||
      loc === 'ground' ||
      tags.elevated === 'yes' ||
      (tags.building !== undefined && tags.building !== 'no') ||
      (layer !== null && layer >= 0) ||
      (level !== null && level >= 0);
    if (!hasSurfaceHint) return false;
  }
  return true;
}

function isMajorTrainStation(
  e: OverpassElement,
  tags: Record<string, string>,
  areaM2: number | null,
  heightM: number | null,
): boolean {
  if (e.type === 'relation') return true;
  if (areaM2 !== null && areaM2 >= TRAIN_STATION_MAJOR_AREA_M2) return true;
  if (heightM !== null && heightM >= TRAIN_STATION_MAJOR_HEIGHT_M) return true;
  const platforms = parseNumber(tags.platforms);
  if (platforms !== null && platforms >= 2) return true;
  const tracks = parseNumber(tags.tracks);
  if (tracks !== null && tracks >= 4) return true;
  if (tags.highspeed === 'yes' || tags.station === 'high_speed' || tags.usage === 'main') return true;
  return false;
}

const AQUACULTURE_MIN_AREA_M2 = 200;
const AQUACULTURE_MAX_AREA_M2 = 500_000;

function isWindTurbine(tags: Record<string, string>): boolean {
  return tags.power === 'generator' && (tags['generator:source'] ?? '').trim().toLowerCase() === 'wind';
}

function classifyNearPoi(tags: Record<string, string>): RecapFeatureKind | null {
  if (tags.highway === 'traffic_signals') return 'traffic_signal';
  if (tags.highway === 'street_lamp') return 'street_lamp';
  if (isWindTurbine(tags)) return 'wind_turbine';
  if (tags.landuse === 'aquaculture') return 'aquaculture';
  if (isGroundTrainStation(tags)) return 'train_station';
  if (isBetelNutStand(tags)) return 'betel_nut_stand';
  if (tags.shop === 'convenience') return 'convenience_store';
  if (tags.amenity === 'place_of_worship') {
    const religion = (tags.religion ?? '').trim().toLowerCase();
    if (religion === 'taoist' || religion === 'buddhist') return 'temple';
    if (religion === 'christian') return 'church';
    return 'place_of_worship';
  }
  if (tags.amenity === 'fuel') return 'gas_station';
  if (tags.amenity === 'school') return 'school';
  return null;
}

function stationBaseName(name: string): string {
  const stripped = name.replace(/(?:火車站|車站|站)$/, '').trim();
  return stripped || name;
}

/** 合併同一個火車站同時出現的 node 與建物 way（同名或同站名如「福隆」與「福隆車站」，且相距 ≤ 200 m） */
function dedupTrainStations(pois: RawOsmFeature[]): RawOsmFeature[] {
  const stations: RawOsmFeature[] = [];
  const others: RawOsmFeature[] = [];
  for (const p of pois) {
    if (p.kind !== 'train_station') {
      others.push(p);
      continue;
    }
    const base = p.name ? stationBaseName(p.name) : null;
    const existing = base
      ? stations.find((s) => s.name !== null && stationBaseName(s.name) === base && haversineM(s, p) <= 200)
      : undefined;
    if (!existing) {
      stations.push({ ...p });
      continue;
    }
    if (p.name && existing.name && /(?:車站|站)$/.test(p.name) && !/(?:車站|站)$/.test(existing.name)) {
      existing.name = p.name;
    }
    if (p.maxFromRouteM && (!existing.maxFromRouteM || p.maxFromRouteM > existing.maxFromRouteM)) {
      existing.maxFromRouteM = p.maxFromRouteM;
    }
    if (existing.heightM === null && p.heightM !== null) existing.heightM = p.heightM;
    if (existing.eleM === null && p.eleM !== null) existing.eleM = p.eleM;
    if (existing.areaM2 === null && p.areaM2 !== null) existing.areaM2 = p.areaM2;
  }
  return [...others, ...stations];
}

/** 解析近景 Overpass 回應：先收 POI，再篩較大建物並去除與 POI 重疊者 */
export function parseNearFeatures(elements: readonly OverpassElement[]): RawOsmFeature[] {
  const pois: RawOsmFeature[] = [];
  const poiIds = new Set<string>();
  const buildings: { id: string; tags: Record<string, string>; lat: number; lng: number; areaM2: number | null }[] = [];

  for (const e of elements) {
    const tags = e.tags ?? {};
    const pos = elementCenter(e);
    if (!pos) continue;
    const id = `${e.type[0]}${e.id}`;
    const poiKind = classifyNearPoi(tags);
    if (poiKind) {
      if (
        poiKind === 'aquaculture' &&
        pos.areaM2 !== null &&
        (pos.areaM2 < AQUACULTURE_MIN_AREA_M2 || pos.areaM2 > AQUACULTURE_MAX_AREA_M2)
      ) {
        continue;
      }
      const { heightM } = parseHeight(tags);
      const item: RawOsmFeature = {
        id,
        kind: poiKind,
        lat: pos.lat,
        lng: pos.lng,
        name: tagName(tags),
        heightM: heightM ?? (poiKind === 'wind_turbine' ? parseNumber(tags['height:hub']) : null),
        eleM: parseNumber(tags.ele),
        areaM2: pos.areaM2,
      };
      if (poiKind === 'train_station' && isMajorTrainStation(e, tags, pos.areaM2, heightM)) {
        item.maxFromRouteM = TRAIN_STATION_MAJOR_FROM_ROUTE_M;
      } else if (poiKind === 'traffic_signal' || poiKind === 'street_lamp') {
        item.maxFromRouteM = RECAP_STREET_FURNITURE_MAX_FROM_ROUTE_M;
      } else if (poiKind === 'aquaculture') {
        item.maxFromRouteM = RECAP_AQUACULTURE_MAX_FROM_ROUTE_M;
      } else if (poiKind === 'wind_turbine') {
        item.maxFromRouteM = RECAP_WIND_TURBINE_MAX_FROM_ROUTE_M;
      }
      pois.push(item);
      poiIds.add(id);
      continue;
    }
    if (tags.building && !SKIP_BUILDINGS.has(tags.building.toLowerCase())) {
      buildings.push({ id, tags, lat: pos.lat, lng: pos.lng, areaM2: pos.areaM2 });
    }
  }

  const out: RawOsmFeature[] = dedupTrainStations(pois);
  const nonFurniturePois = pois.filter(
    (p) => p.kind !== 'traffic_signal' && p.kind !== 'street_lamp' && p.kind !== 'aquaculture',
  );
  for (const b of buildings) {
    if (poiIds.has(b.id)) continue;
    if (nonFurniturePois.some((p) => haversineM(p, b) < 15)) continue;
    const { heightM, levels } = parseHeight(b.tags);
    const area = b.areaM2;
    const largeEnough =
      (levels !== null && levels >= BUILDING_MIN_LEVELS) ||
      (heightM !== null && heightM >= BUILDING_MIN_HEIGHT_M) ||
      (area !== null && area >= BUILDING_MIN_AREA_M2 && area <= BUILDING_MAX_AREA_M2);
    if (!largeEnough) continue;
    if (area !== null && area > BUILDING_MAX_AREA_M2) continue;

    const bType = b.tags.building!.toLowerCase();
    let kind: RecapFeatureKind = 'house';
    if (SHED_BUILDINGS.has(bType)) kind = 'shed';
    else if (
      APARTMENT_BUILDINGS.has(bType) ||
      (levels !== null && levels >= 4) ||
      (heightM !== null && heightM >= 13) ||
      (area !== null && area >= 600)
    ) {
      kind = 'apartment';
    }
    out.push({
      id: b.id,
      kind,
      lat: b.lat,
      lng: b.lng,
      name: tagName(b.tags),
      heightM,
      eleM: parseNumber(b.tags.ele),
      areaM2: area,
    });
  }
  return out;
}

/** 解析遠景 Overpass 回應：山峰、燈塔、觀景點、高塔 */
export function parseFarFeatures(elements: readonly OverpassElement[]): RawOsmFeature[] {
  const out: RawOsmFeature[] = [];
  for (const e of elements) {
    const tags = e.tags ?? {};
    const pos = elementCenter(e);
    if (!pos) continue;
    const id = `${e.type[0]}${e.id}`;
    const name = tagName(tags);
    const eleM = parseNumber(tags.ele);
    const { heightM } = parseHeight(tags);

    if (tags.natural === 'peak') {
      out.push({ id, kind: 'peak', lat: pos.lat, lng: pos.lng, name, heightM: null, eleM, areaM2: null });
    } else if (tags.man_made === 'lighthouse') {
      out.push({ id, kind: 'lighthouse', lat: pos.lat, lng: pos.lng, name, heightM, eleM, areaM2: null });
    } else if (tags.tourism === 'viewpoint') {
      out.push({ id, kind: 'viewpoint', lat: pos.lat, lng: pos.lng, name, heightM: null, eleM, areaM2: null });
    } else if (tags.man_made === 'tower' || tags.man_made === 'communications_tower') {
      const tType = (tags['tower:type'] ?? '').toLowerCase();
      if (name || (heightM !== null && heightM >= 15) || TOWER_KEEP_TYPES.has(tType)) {
        out.push({ id, kind: 'tower', lat: pos.lat, lng: pos.lng, name, heightM, eleM, areaM2: null });
      }
    } else if (isWindTurbine(tags)) {
      out.push({
        id,
        kind: 'wind_turbine',
        lat: pos.lat,
        lng: pos.lng,
        name,
        heightM: heightM ?? parseNumber(tags['height:hub']),
        eleM,
        areaM2: null,
        maxFromRouteM: RECAP_WIND_TURBINE_MAX_FROM_ROUTE_M,
      });
    }
  }
  return out;
}

/** 解析 way 幾何並抽稀點距（供海岸線與華南路） */
export function parseWayPolylines(elements: readonly OverpassElement[], minStepM = 0): LatLng[][] {
  const out: LatLng[][] = [];
  for (const e of elements) {
    if (e.type !== 'way' || !Array.isArray(e.geometry)) continue;
    const pts: LatLng[] = [];
    for (const g of e.geometry) {
      if (!g) continue;
      const cur = { lat: Math.round(g.lat * 1e6) / 1e6, lng: Math.round(g.lon * 1e6) / 1e6 };
      if (minStepM > 0 && pts.length > 0 && haversineM(pts[pts.length - 1]!, cur) < minStepM) continue;
      pts.push(cur);
    }
    const lastG = [...e.geometry].reverse().find((g) => g !== null);
    if (lastG && pts.length > 0) {
      const end = { lat: Math.round(lastG.lat * 1e6) / 1e6, lng: Math.round(lastG.lon * 1e6) / 1e6 };
      if (pts[pts.length - 1]!.lat !== end.lat || pts[pts.length - 1]!.lng !== end.lng) pts.push(end);
    }
    if (pts.length >= 2) out.push(pts);
  }
  return out;
}

const SKIP_TUNNEL_HIGHWAYS = new Set([
  'steps',
  'corridor',
  'elevator',
  'platform',
  'proposed',
  'construction',
  'abandoned',
  'razed',
  'bridleway',
]);

export interface RawOsmTunnelWay extends TunnelWay {
  id: string;
}

/** 判斷是否為單車／道路可通行的隧道 way（排除行人地下道、施工中與國道隧道） */
export function isRoadTunnelWay(tags: Record<string, string>): boolean {
  const hw = (tags.highway ?? '').trim().toLowerCase();
  if (!hw || tags.tunnel !== 'yes') return false;
  if (SKIP_TUNNEL_HIGHWAYS.has(hw)) return false;
  const bikeAllowed = tags.bicycle === 'yes' || tags.bicycle === 'designated';
  if ((hw === 'footway' || hw === 'pedestrian' || hw === 'path') && !bikeAllowed) return false;
  if ((hw === 'motorway' || hw === 'motorway_link') && !bikeAllowed) return false;
  return true;
}

function tunnelTagName(tags: Record<string, string>): string | null {
  const raw =
    tags['tunnel:name:zh']?.trim() ||
    tags['tunnel:name']?.trim() ||
    tags['name:zh']?.trim() ||
    tags.name?.trim() ||
    '';
  return raw ? raw.slice(0, 80) : null;
}

/** 解析沿線隧道 Overpass 回應（保留完整節點與隧道名稱，無名則為 null） */
export function parseTunnelWays(elements: readonly OverpassElement[]): RawOsmTunnelWay[] {
  const out: RawOsmTunnelWay[] = [];
  for (const e of elements) {
    if (e.type !== 'way' || !Array.isArray(e.geometry)) continue;
    const tags = e.tags ?? {};
    if (!isRoadTunnelWay(tags)) continue;
    const points: LatLng[] = [];
    for (const g of e.geometry) {
      if (!g) continue;
      const cur = { lat: Math.round(g.lat * 1e6) / 1e6, lng: Math.round(g.lon * 1e6) / 1e6 };
      if (points.length > 0 && points[points.length - 1]!.lat === cur.lat && points[points.length - 1]!.lng === cur.lng) continue;
      points.push(cur);
    }
    if (points.length >= 2) {
      out.push({ id: `w${e.id}`, name: tunnelTagName(tags), points });
    }
  }
  return out;
}

// ───────────────────────── Overpass 查詢建構 ─────────────────────────

/** 隧道 around 查詢半徑（公尺）與切塊參數（單塊涵蓋約 22 km，減少請求數） */
export const TUNNEL_QUERY_AROUND_M = 120;
const TUNNEL_DECIMATE_STEP_M = 100;
const TUNNEL_CHUNK_MAX_POINTS = 220;
const TUNNEL_CHUNK_MAX_DIST_M = 22_000;

export function chunkRoute(points: readonly RoutePoint[], stepM: number, maxPoints: number, maxDistM: number): LatLng[][] {
  if (points.length === 0) return [];
  const decimated: RoutePoint[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    if (p.distM - decimated[decimated.length - 1]!.distM >= stepM) decimated.push(p);
  }
  const last = points[points.length - 1]!;
  if (decimated[decimated.length - 1] !== last) decimated.push(last);

  const chunks: LatLng[][] = [];
  let start = 0;
  while (start < decimated.length) {
    const chunk: LatLng[] = [decimated[start]!];
    const d0 = decimated[start]!.distM;
    let i = start + 1;
    while (i < decimated.length && chunk.length < maxPoints && decimated[i]!.distM - d0 <= maxDistM) {
      chunk.push({ lat: decimated[i]!.lat, lng: decimated[i]!.lng });
      i++;
    }
    if (chunk.length === 1 && i < decimated.length) {
      chunk.push({ lat: decimated[i]!.lat, lng: decimated[i]!.lng });
      i++;
    }
    chunks.push(chunk);
    if (i >= decimated.length) break;
    start = i - 1; // 重疊端點避免縫隙
  }
  return chunks;
}

/** 將路線簡化並切塊，每塊最多約 15 km / 70 點，相鄰塊重疊 1 點 */
export function chunkRouteForAround(points: readonly RoutePoint[]): LatLng[][] {
  return chunkRoute(points, NEAR_DECIMATE_STEP_M, NEAR_CHUNK_MAX_POINTS, NEAR_CHUNK_MAX_DIST_M);
}

export function chunkRouteForTunnels(points: readonly RoutePoint[]): LatLng[][] {
  return chunkRoute(points, TUNNEL_DECIMATE_STEP_M, TUNNEL_CHUNK_MAX_POINTS, TUNNEL_CHUNK_MAX_DIST_M);
}

export function buildTunnelsQuery(chunk: readonly LatLng[], radiusM = TUNNEL_QUERY_AROUND_M): string {
  const coords = chunk.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(',');
  return `[out:json][timeout:25];way(around:${radiusM},${coords})["highway"]["tunnel"="yes"];out geom qt;`;
}

export function buildNearFeaturesQuery(chunk: readonly LatLng[], radiusM = NEAR_QUERY_AROUND_M): string {
  const coords = chunk.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(',');
  const stationRadiusM = Math.max(radiusM, TRAIN_STATION_MAJOR_FROM_ROUTE_M + 50);
  const aquacultureRadiusM = Math.max(radiusM, RECAP_AQUACULTURE_MAX_FROM_ROUTE_M + 50);
  const furnitureRadiusM = Math.min(radiusM, STREET_FURNITURE_QUERY_AROUND_M);
  return (
    `[out:json][timeout:25];(` +
    `nwr(around:${radiusM},${coords})["shop"~"^(convenience|betel_nut|beetlenut|betelnut|kiosk|tobacco)$"];` +
    `nwr(around:${radiusM},${coords})["areca"="yes"];` +
    `nwr(around:${radiusM},${coords})["amenity"~"^(fuel|school|place_of_worship)$"];` +
    `nwr(around:${stationRadiusM},${coords})["railway"="station"];` +
    `nwr(around:${aquacultureRadiusM},${coords})["landuse"="aquaculture"];` +
    `node(around:${furnitureRadiusM},${coords})["highway"~"^(traffic_signals|street_lamp)$"];` +
    `way(around:${radiusM},${coords})["building"];` +
    `);out bb tags qt;`
  );
}

export function buildFarFeaturesQuery(tiles: readonly CorridorTile[]): string {
  const parts: string[] = [];
  for (const t of tiles) {
    const bbox = `(${t.south},${t.west},${t.north},${t.east})`;
    parts.push(
      `nwr["natural"="peak"]${bbox};`,
      `nwr["man_made"="lighthouse"]${bbox};`,
      `nwr["tourism"="viewpoint"]${bbox};`,
      `nwr["man_made"~"^(tower|communications_tower)$"]${bbox};`,
      `nwr["power"="generator"]["generator:source"="wind"]${bbox};`,
    );
  }
  return `[out:json][timeout:25];(${parts.join('')});out center tags qt;`;
}

export function buildCoastlineQuery(tiles: readonly CorridorTile[]): string {
  const parts = tiles.map((t) => `way["natural"="coastline"](${t.south},${t.west},${t.north},${t.east});`);
  const minS = Math.min(...tiles.map((t) => t.south));
  const minW = Math.min(...tiles.map((t) => t.west));
  const maxN = Math.max(...tiles.map((t) => t.north));
  const maxE = Math.max(...tiles.map((t) => t.east));
  return `[out:json][timeout:25];(${parts.join('')});out geom(${minS},${minW},${maxN},${maxE}) qt;`;
}

export function buildHuananRoadQuery(): string {
  const b = HUANAN_ROAD_BBOX;
  return `[out:json][timeout:25];way["highway"]["name"="${HUANAN_ROAD_NAME}"](${b.south},${b.west},${b.north},${b.east});out geom qt;`;
}

export function routeOverlapsHuananBox(points: readonly LatLng[]): boolean {
  const b = HUANAN_ROAD_BBOX;
  return points.some((p) => p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east);
}

const inTile = (t: CorridorTile, p: LatLng) => p.lat >= t.south && p.lat < t.north && p.lng >= t.west && p.lng < t.east;

function polylineOverlapsTile(line: readonly LatLng[], t: CorridorTile): boolean {
  let s = Infinity;
  let n = -Infinity;
  let w = Infinity;
  let e = -Infinity;
  for (const p of line) {
    if (p.lat < s) s = p.lat;
    if (p.lat > n) n = p.lat;
    if (p.lng < w) w = p.lng;
    if (p.lng > e) e = p.lng;
  }
  return n >= t.south && s < t.north && e >= t.west && w < t.east;
}

// ───────────────────────── 查詢服務（帶快取） ─────────────────────────

export interface FetchBudgetOpts {
  deadlineAt?: number;
}

export interface SceneOsmFetcher {
  nearFeatures(points: readonly RoutePoint[], opts?: FetchBudgetOpts): Promise<{ items: RawOsmFeature[]; ok: boolean; error: string | null }>;
  farFeatures(points: readonly RoutePoint[], opts?: FetchBudgetOpts): Promise<{ items: RawOsmFeature[]; ok: boolean; error: string | null }>;
  coastlines(points: readonly RoutePoint[], opts?: FetchBudgetOpts): Promise<{ lines: LatLng[][]; ok: boolean; error: string | null }>;
  huananRoad(opts?: FetchBudgetOpts): Promise<{ lines: LatLng[][]; ok: boolean; error: string | null }>;
  tunnels?(points: readonly RoutePoint[], opts?: FetchBudgetOpts): Promise<{ ways: TunnelWay[]; ok: boolean; error: string | null }>;
}

const SCENE_QUERY_TIMEOUT_MS = 25_000;

export class OverpassSceneFetcher implements SceneOsmFetcher {
  constructor(
    private readonly overpass: OverpassService,
    private readonly cache: KvCache,
    private readonly now: () => number = Date.now,
  ) {}

  private chunkKey(chunk: readonly LatLng[]): string {
    const raw = chunk.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(';');
    const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16);
    return `scene:near:v4:${hash}`;
  }

  async nearFeatures(points: readonly RoutePoint[], opts: FetchBudgetOpts = {}): Promise<{ items: RawOsmFeature[]; ok: boolean; error: string | null }> {
    const chunks = chunkRouteForAround(points);
    const now = this.now();
    const byId = new Map<string, RawOsmFeature>();
    let failed = 0;
    let lastError: string | null = null;

    for (const chunk of chunks) {
      const key = this.chunkKey(chunk);
      const hit = this.cache.get<RawOsmFeature[]>(key);
      if (hit && now - hit.fetchedAt < SCENE_OSM_TTL_MS) {
        for (const item of hit.value) byId.set(item.id, item);
        continue;
      }
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        lastError = 'Overpass 查詢超過時間預算';
        if (hit && now - hit.fetchedAt <= SCENE_OSM_MAX_STALE_MS) {
          for (const item of hit.value) byId.set(item.id, item);
        } else {
          failed++;
        }
        continue;
      }
      try {
        const data = await this.overpass.fetchJson<OverpassJson>(buildNearFeaturesQuery(chunk), {
          retries: 2,
          timeoutMs: SCENE_QUERY_TIMEOUT_MS,
          deadlineAt: opts.deadlineAt,
        });
        const parsed = parseNearFeatures(data.elements ?? []);
        this.cache.set(key, parsed, this.now());
        for (const item of parsed) byId.set(item.id, item);
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (hit && now - hit.fetchedAt <= SCENE_OSM_MAX_STALE_MS) {
          for (const item of hit.value) byId.set(item.id, item);
        } else {
          failed++;
        }
      }
    }
    return { items: [...byId.values()], ok: failed === 0, error: failed > 0 ? lastError : null };
  }

  async farFeatures(points: readonly RoutePoint[], opts: FetchBudgetOpts = {}): Promise<{ items: RawOsmFeature[]; ok: boolean; error: string | null }> {
    const tiles = corridorTiles(points, RECAP_FAR_FEATURE_MAX_FROM_ROUTE_M, FAR_TILE_DEG);
    const now = this.now();
    const keyOf = (t: CorridorTile) => `scene:far:v2:${t.key}`;
    const missing = tiles.filter((t) => {
      const hit = this.cache.get<RawOsmFeature[]>(keyOf(t));
      return !(hit && now - hit.fetchedAt < SCENE_OSM_TTL_MS);
    });

    let lastError: string | null = null;
    for (let i = 0; i < missing.length; i += FAR_TILES_PER_REQUEST) {
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        lastError = 'Overpass 查詢超過時間預算';
        break;
      }
      const batch = missing.slice(i, i + FAR_TILES_PER_REQUEST);
      try {
        const data = await this.overpass.fetchJson<OverpassJson>(buildFarFeaturesQuery(batch), {
          retries: 2,
          timeoutMs: SCENE_QUERY_TIMEOUT_MS,
          deadlineAt: opts.deadlineAt,
        });
        const parsed = parseFarFeatures(data.elements ?? []);
        const at = this.now();
        for (const t of batch) {
          this.cache.set(keyOf(t), parsed.filter((f) => inTile(t, f)), at);
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    const byId = new Map<string, RawOsmFeature>();
    let failed = 0;
    for (const t of tiles) {
      const hit = this.cache.get<RawOsmFeature[]>(keyOf(t));
      if (!hit || now - hit.fetchedAt > SCENE_OSM_MAX_STALE_MS) {
        failed++;
        continue;
      }
      for (const item of hit.value) byId.set(item.id, item);
    }
    return { items: [...byId.values()], ok: failed === 0, error: failed > 0 ? lastError : null };
  }

  async coastlines(points: readonly RoutePoint[], opts: FetchBudgetOpts = {}): Promise<{ lines: LatLng[][]; ok: boolean; error: string | null }> {
    const tiles = corridorTiles(points, RECAP_ZONE_COAST_MAX_DIST_M + 500, COAST_TILE_DEG);
    const now = this.now();
    const keyOf = (t: CorridorTile) => `scene:coast:v1:${t.key}`;
    const missing = tiles.filter((t) => {
      const hit = this.cache.get<LatLng[][]>(keyOf(t));
      return !(hit && now - hit.fetchedAt < SCENE_OSM_TTL_MS);
    });

    let lastError: string | null = null;
    for (let i = 0; i < missing.length; i += COAST_TILES_PER_REQUEST) {
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        lastError = 'Overpass 查詢超過時間預算';
        break;
      }
      const batch = missing.slice(i, i + COAST_TILES_PER_REQUEST);
      try {
        const data = await this.overpass.fetchJson<OverpassJson>(buildCoastlineQuery(batch), {
          retries: 2,
          timeoutMs: SCENE_QUERY_TIMEOUT_MS,
          deadlineAt: opts.deadlineAt,
        });
        const lines = parseWayPolylines(data.elements ?? [], 100);
        const at = this.now();
        for (const t of batch) {
          this.cache.set(keyOf(t), lines.filter((line) => polylineOverlapsTile(line, t)), at);
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    const all: LatLng[][] = [];
    let failed = 0;
    for (const t of tiles) {
      const hit = this.cache.get<LatLng[][]>(keyOf(t));
      if (!hit || now - hit.fetchedAt > SCENE_OSM_MAX_STALE_MS) {
        failed++;
        continue;
      }
      all.push(...hit.value);
    }
    return { lines: all, ok: failed === 0, error: failed > 0 ? lastError : null };
  }

  async huananRoad(opts: FetchBudgetOpts = {}): Promise<{ lines: LatLng[][]; ok: boolean; error: string | null }> {
    const key = 'scene:huanan-road:v1';
    const now = this.now();
    const hit = this.cache.get<LatLng[][]>(key);
    if (hit && now - hit.fetchedAt < SCENE_OSM_TTL_MS) return { lines: hit.value, ok: true, error: null };
    if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
      return hit && now - hit.fetchedAt <= SCENE_OSM_MAX_STALE_MS
        ? { lines: hit.value, ok: true, error: null }
        : { lines: [], ok: false, error: 'Overpass 查詢超過時間預算' };
    }
    try {
      const data = await this.overpass.fetchJson<OverpassJson>(buildHuananRoadQuery(), {
        retries: 2,
        timeoutMs: SCENE_QUERY_TIMEOUT_MS,
        deadlineAt: opts.deadlineAt,
      });
      const lines = parseWayPolylines(data.elements ?? [], 0);
      this.cache.set(key, lines, this.now());
      return { lines, ok: true, error: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (hit && now - hit.fetchedAt <= SCENE_OSM_MAX_STALE_MS) return { lines: hit.value, ok: true, error: null };
      return { lines: [], ok: false, error: msg };
    }
  }

  private tunnelChunkKey(chunk: readonly LatLng[]): string {
    const raw = chunk.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(';');
    const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16);
    return `scene:tunnels:v1:${hash}`;
  }

  async tunnels(points: readonly RoutePoint[], opts: FetchBudgetOpts = {}): Promise<{ ways: TunnelWay[]; ok: boolean; error: string | null }> {
    if (points.length < 2) return { ways: [], ok: true, error: null };
    const chunks = chunkRouteForTunnels(points);
    const now = this.now();
    const byId = new Map<string, RawOsmTunnelWay>();
    let failed = 0;
    let lastError: string | null = null;

    for (const chunk of chunks) {
      const key = this.tunnelChunkKey(chunk);
      const hit = this.cache.get<RawOsmTunnelWay[]>(key);
      if (hit && now - hit.fetchedAt < SCENE_OSM_TTL_MS) {
        for (const w of hit.value) byId.set(w.id, w);
        continue;
      }
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        lastError = 'Overpass 查詢超過時間預算';
        if (hit && now - hit.fetchedAt <= SCENE_OSM_MAX_STALE_MS) {
          for (const w of hit.value) byId.set(w.id, w);
        } else {
          failed++;
        }
        continue;
      }
      try {
        const data = await this.overpass.fetchJson<OverpassJson>(buildTunnelsQuery(chunk), {
          retries: 2,
          timeoutMs: SCENE_QUERY_TIMEOUT_MS,
          deadlineAt: opts.deadlineAt,
        });
        const parsed = parseTunnelWays(data.elements ?? []);
        this.cache.set(key, parsed, this.now());
        for (const w of parsed) byId.set(w.id, w);
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (hit && now - hit.fetchedAt <= SCENE_OSM_MAX_STALE_MS) {
          for (const w of hit.value) byId.set(w.id, w);
        } else {
          failed++;
        }
      }
    }
    return {
      ways: [...byId.values()].map(({ name, points: pts }) => ({ name, points: pts })),
      ok: failed === 0,
      error: failed > 0 ? lastError : null,
    };
  }
}
