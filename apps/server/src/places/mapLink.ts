/**
 * Google 地圖分享連結驗證、短網址展開與座標解析。
 * 不使用 Google 付費 API；只接受 Google 地圖主機白名單以防 SSRF。
 */
import type { PlaceResult, ResolveMapLinkResponse } from '@cgel/shared';

export type MapLinkErrorCode = 'unsupported_link' | 'no_coordinates' | 'too_many_points' | 'link_unavailable';

export class MapLinkError extends Error {
  constructor(
    public readonly status: 400 | 422 | 502,
    public readonly code: MapLinkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MapLinkError';
  }
}

const UNSUPPORTED_MSG = '請貼 Google 地圖的分享連結';
const NO_COORDS_MSG = '這個連結沒有座標，請在 Google 地圖按『分享』複製連結';
const MAX_DIRECTION_POINTS = 30;

/**
 * 允許的主機：
 * - maps.app.goo.gl（短網址，需要非根路徑）
 * - goo.gl（短網址，路徑必須是 /maps/...）
 * - google.com / www.google.com / (www.)google.<國碼>（路徑必須是 /maps 或 /maps/...）
 * - maps.google.com / maps.google.<國碼>
 */
const GOOGLE_DOMAIN_RE = /^(?:www\.)?google\.(?:com|(?:com|co)\.[a-z]{2}|[a-z]{2})$/;
const MAPS_GOOGLE_DOMAIN_RE = /^maps\.google\.(?:com|(?:com|co)\.[a-z]{2}|[a-z]{2})$/;

function hasExplicitPortOrCreds(raw: string): boolean {
  const trimmed = raw.trim();
  const schemeEnd = trimmed.indexOf('://');
  let authorityStart = -1;
  if (schemeEnd >= 0) {
    authorityStart = schemeEnd + 3;
  } else if (trimmed.startsWith('//')) {
    authorityStart = 2;
  }
  if (authorityStart < 0) return false;
  const rest = trimmed.slice(authorityStart);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  return authority.includes('@') || authority.includes(':');
}

/**
 * 檢查連結是否符合 Google 地圖主機白名單（一律 https、無帳密、無 port）。
 * base 只在跟隨相對路徑 Location 時傳入。
 */
export function validateGoogleMapsUrl(raw: string, base?: URL): URL {
  const trimmed = raw.trim();
  if (!trimmed || hasExplicitPortOrCreds(trimmed)) {
    throw new MapLinkError(400, 'unsupported_link', UNSUPPORTED_MSG);
  }
  let url: URL;
  try {
    url = base ? new URL(trimmed, base) : new URL(trimmed);
  } catch {
    throw new MapLinkError(400, 'unsupported_link', UNSUPPORTED_MSG);
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') {
    throw new MapLinkError(400, 'unsupported_link', UNSUPPORTED_MSG);
  }

  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  if (host === 'maps.app.goo.gl') {
    if (path.length <= 1) throw new MapLinkError(400, 'unsupported_link', UNSUPPORTED_MSG);
    return url;
  }
  if (host === 'goo.gl') {
    if (!path.startsWith('/maps/') || path.length <= '/maps/'.length) {
      throw new MapLinkError(400, 'unsupported_link', UNSUPPORTED_MSG);
    }
    return url;
  }
  if (MAPS_GOOGLE_DOMAIN_RE.test(host)) {
    return url;
  }
  if (GOOGLE_DOMAIN_RE.test(host)) {
    if (path === '/maps' || path.startsWith('/maps/')) {
      return url;
    }
  }
  throw new MapLinkError(400, 'unsupported_link', UNSUPPORTED_MSG);
}

export function isShortGoogleMapsUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === 'maps.app.goo.gl' || host === 'goo.gl';
}

// ───────────── 純解析邏輯 ─────────────

const COORD_PAIR_RE = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;
const COORD_WITH_LABEL_RE = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\((.+)\)\s*$/;
const MY_LOCATION_RE = /^(?:我的位置|目前位置|目前所在位置|your location|my location|current location)$/i;

function isValidLatLng(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function parseCoordPair(raw: string): { lat: number; lng: number } | null {
  const m = COORD_PAIR_RE.exec(raw);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return isValidLatLng(lat, lng) ? { lat, lng } : null;
}

function formatCoordName(lat: number, lng: number): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function decodeSegment(raw: string): string {
  const spaced = raw.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced).trim();
  } catch {
    return spaced.trim();
  }
}

function makePlace(name: string, lat: number, lng: number, address = ''): PlaceResult {
  return { name: name || formatCoordName(lat, lng), address, lat, lng, kind: 'google_link' };
}

function extractDataParam(url: URL): string {
  for (const seg of url.pathname.split('/')) {
    if (seg.startsWith('data=')) {
      const raw = seg.slice('data='.length);
      return raw.startsWith('%21') ? raw.replace(/%21/gi, '!') : raw;
    }
  }
  const q = url.searchParams.get('data');
  if (q) return q.startsWith('%21') ? q.replace(/%21/gi, '!') : q;
  return '';
}

interface DataNode {
  field: number;
  type: string;
  value: string;
  children: DataNode[];
}

/** 解析 Google Maps 的 ! 區隔 protobuf 結構，用來精準對應 /maps/dir 的每一段 */
function parseDataTree(data: string): DataNode[] {
  if (!data || !data.includes('!')) return [];
  const parts = data.split('!').filter(Boolean);
  const tokens: { field: number; type: string; value: string }[] = [];
  for (const part of parts) {
    const m = /^(\d+)([a-z])(.*)$/i.exec(part);
    if (!m) return [];
    tokens.push({ field: Number(m[1]), type: m[2]!.toLowerCase(), value: m[3]! });
  }

  function read(idx: number): { node: DataNode; next: number } {
    const t = tokens[idx]!;
    if (t.type === 'm') {
      const count = Number(t.value);
      const end = Number.isInteger(count) && count >= 0 ? Math.min(idx + 1 + count, tokens.length) : idx + 1;
      const children: DataNode[] = [];
      let cursor = idx + 1;
      while (cursor < end) {
        const res = read(cursor);
        children.push(res.node);
        cursor = res.next;
      }
      return { node: { field: t.field, type: 'm', value: t.value, children }, next: end };
    }
    return { node: { field: t.field, type: t.type, value: t.value, children: [] }, next: idx + 1 };
  }

  const roots: DataNode[] = [];
  let cursor = 0;
  while (cursor < tokens.length) {
    const res = read(cursor);
    roots.push(res.node);
    cursor = res.next;
  }
  return roots;
}

/** 在一個 !1m 節點裡找 !1d<lng>!2d<lat>（1d 經度、2d 緯度） */
function coordFromDataNode(node: DataNode): { lat: number; lng: number } | null {
  let lng: number | null = null;
  let lat: number | null = null;
  for (const child of node.children) {
    if (child.field === 1 && child.type === 'd') lng = Number(child.value);
    else if (child.field === 2 && child.type === 'd') lat = Number(child.value);
    if (lng !== null && lat !== null) {
      return isValidLatLng(lat, lng) ? { lat, lng } : null;
    }
  }
  for (const child of node.children) {
    if (child.type === 'm') {
      const nested = coordFromDataNode(child);
      if (nested) return nested;
    }
  }
  return null;
}

/** 找到最深層、且直接 !1m 子節點數量與路徑段落數吻合的 !4m 路線區塊 */
function findDirWaypointNodes(data: string, expectedCount: number): DataNode[] | null {
  if (expectedCount <= 0) return null;
  const roots = parseDataTree(data);
  let matched: DataNode[] | null = null;

  function visit(nodes: DataNode[]) {
    for (const n of nodes) {
      if (n.type === 'm') {
        if (n.field === 4) {
          const wpNodes = n.children.filter((c) => c.field === 1 && c.type === 'm');
          if (wpNodes.length === expectedCount) {
            matched = wpNodes;
          }
        }
        visit(n.children);
      }
    }
  }
  visit(roots);
  return matched;
}

function parseApi1Directions(url: URL): ResolveMapLinkResponse {
  const candidates: string[] = [];
  const origin = url.searchParams.get('origin')?.trim();
  if (origin) candidates.push(origin);

  const waypointsRaw = url.searchParams.get('waypoints');
  if (waypointsRaw) {
    for (const part of waypointsRaw.split('|')) {
      const item = part.trim();
      if (item) candidates.push(item);
    }
  }

  const destination = url.searchParams.get('destination')?.trim();
  if (destination) candidates.push(destination);

  const places: PlaceResult[] = [];
  const skipped: string[] = [];

  for (const item of candidates) {
    const coord = parseCoordPair(item);
    if (coord) {
      places.push(makePlace(formatCoordName(coord.lat, coord.lng), coord.lat, coord.lng));
    } else {
      skipped.push(item);
    }
  }

  if (places.length > MAX_DIRECTION_POINTS) {
    throw new MapLinkError(422, 'too_many_points', `路線最多只能匯入 ${MAX_DIRECTION_POINTS} 個點`);
  }
  if (places.length < 2) {
    throw new MapLinkError(422, 'no_coordinates', NO_COORDS_MSG);
  }
  return { kind: 'directions', places, skipped };
}

function parsePathDirections(url: URL): ResolveMapLinkResponse {
  const tail = url.pathname.replace(/^\/maps\/dir\/?/, '');
  const parts = tail.split('/');
  const rawSegments: string[] = [];
  let sawMeta = false;
  for (const seg of parts) {
    if (seg.startsWith('@') || seg.startsWith('data=') || /^am=[a-z]+$/i.test(seg)) {
      sawMeta = true;
      break;
    }
    rawSegments.push(seg);
  }
  if (!sawMeta && rawSegments.length > 0 && rawSegments[rawSegments.length - 1] === '') {
    rawSegments.pop();
  }

  const data = extractDataParam(url);
  const wpNodes = findDirWaypointNodes(data, rawSegments.length);

  const places: PlaceResult[] = [];
  const skipped: string[] = [];

  if (wpNodes) {
    for (let i = 0; i < rawSegments.length; i++) {
      const decoded = decodeSegment(rawSegments[i]!);
      if (!decoded) {
        skipped.push('未指定地點');
        continue;
      }
      if (COORD_PAIR_RE.test(decoded)) {
        const coord = parseCoordPair(decoded);
        if (coord) places.push(makePlace(formatCoordName(coord.lat, coord.lng), coord.lat, coord.lng));
        else skipped.push(decoded);
        continue;
      }
      const coord = coordFromDataNode(wpNodes[i]!);
      if (coord) {
        places.push(makePlace(decoded, coord.lat, coord.lng));
      } else {
        skipped.push(decoded);
      }
    }
  } else {
    // 備援：依序取 data 裡的 !1d<lng>!2d<lat>（1d 經度、2d 緯度）
    const pairs: ({ lat: number; lng: number } | null)[] = [];
    for (const m of data.matchAll(/!1d(-?\d+(?:\.\d+)?)!2d(-?\d+(?:\.\d+)?)/g)) {
      const lng = Number(m[1]);
      const lat = Number(m[2]);
      pairs.push(isValidLatLng(lat, lng) ? { lat, lng } : null);
    }
    let pairIdx = 0;
    for (const rawSeg of rawSegments) {
      const decoded = decodeSegment(rawSeg);
      if (!decoded) {
        skipped.push('未指定地點');
        continue;
      }
      if (COORD_PAIR_RE.test(decoded)) {
        const coord = parseCoordPair(decoded);
        if (coord) places.push(makePlace(formatCoordName(coord.lat, coord.lng), coord.lat, coord.lng));
        else skipped.push(decoded);
        continue;
      }
      if (MY_LOCATION_RE.test(decoded)) {
        skipped.push(decoded);
        continue;
      }
      const coord = pairIdx < pairs.length ? pairs[pairIdx++]! : null;
      if (coord) {
        places.push(makePlace(decoded, coord.lat, coord.lng));
      } else {
        skipped.push(decoded);
      }
    }
  }

  if (places.length > MAX_DIRECTION_POINTS) {
    throw new MapLinkError(422, 'too_many_points', `路線最多只能匯入 ${MAX_DIRECTION_POINTS} 個點`);
  }
  if (places.length < 2) {
    throw new MapLinkError(422, 'no_coordinates', NO_COORDS_MSG);
  }
  return { kind: 'directions', places, skipped };
}

function extract3d4d(data: string): { lat: number; lng: number } | null {
  for (const m of data.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (isValidLatLng(lat, lng)) return { lat, lng };
  }
  return null;
}

function extractAtCoord(pathname: string): { lat: number; lng: number } | null {
  const m = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:[,/]|$)/.exec(pathname);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return isValidLatLng(lat, lng) ? { lat, lng } : null;
}

function parseQueryCoord(raw: string): { lat: number; lng: number; label?: string } | null {
  const stripped = raw.trim().replace(/^loc:/i, '');
  const withLabel = COORD_WITH_LABEL_RE.exec(stripped);
  if (withLabel) {
    const lat = Number(withLabel[1]);
    const lng = Number(withLabel[2]);
    if (isValidLatLng(lat, lng)) return { lat, lng, label: withLabel[3]!.trim() };
    return null;
  }
  const pair = parseCoordPair(stripped);
  return pair ? { lat: pair.lat, lng: pair.lng } : null;
}

/**
 * 解析展開後的 Google 地圖網址。
 * 純函式，不做任何網路請求。
 */
export function parseGoogleMapsUrl(rawUrl: string): ResolveMapLinkResponse {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new MapLinkError(400, 'unsupported_link', UNSUPPORTED_MSG);
  }

  const path = url.pathname;

  // 1. 路線：/maps/dir（api=1 查詢參數或路徑段落）
  if (path === '/maps/dir' || path.startsWith('/maps/dir/')) {
    const hasApi1Params =
      url.searchParams.get('api') === '1' ||
      url.searchParams.has('origin') ||
      url.searchParams.has('destination') ||
      url.searchParams.has('waypoints');
    if (hasApi1Params) {
      return parseApi1Directions(url);
    }
    return parsePathDirections(url);
  }

  // 2. 地點：/maps/place/<名稱>/@lat,lng,zoom/data=...!3d<lat>!4d<lng>...
  const placeMatch = /^\/maps\/(?:preview\/)?place\/(.*)$/.exec(path);
  if (placeMatch) {
    const firstSeg = placeMatch[1]!.split('/')[0] ?? '';
    const placeName = firstSeg && !firstSeg.startsWith('@') && !firstSeg.startsWith('data=') ? decodeSegment(firstSeg) : '';
    const data = extractDataParam(url);
    const coord = extract3d4d(data) ?? extractAtCoord(path) ?? (placeName ? parseCoordPair(placeName) : null);
    if (!coord) {
      throw new MapLinkError(422, 'no_coordinates', NO_COORDS_MSG);
    }
    return {
      kind: 'place',
      places: [makePlace(placeName, coord.lat, coord.lng)],
      skipped: [],
    };
  }

  // 3. 查詢參數地點：?q=lat,lng、?query=lat,lng（api=1）、?ll=lat,lng
  const qParam = url.searchParams.get('q');
  const queryParam = url.searchParams.get('query');
  const llParam = url.searchParams.get('ll');

  if (qParam !== null || queryParam !== null || llParam !== null) {
    const primary = qParam ?? queryParam;
    if (primary !== null) {
      const parsed = parseQueryCoord(primary);
      if (parsed) {
        return {
          kind: 'place',
          places: [makePlace(parsed.label ?? formatCoordName(parsed.lat, parsed.lng), parsed.lat, parsed.lng)],
          skipped: [],
        };
      }
      if (llParam !== null) {
        const ll = parseCoordPair(llParam);
        if (ll) {
          return {
            kind: 'place',
            places: [makePlace(primary.trim() || formatCoordName(ll.lat, ll.lng), ll.lat, ll.lng)],
            skipped: [],
          };
        }
      }
      throw new MapLinkError(422, 'no_coordinates', NO_COORDS_MSG);
    }
    if (llParam !== null) {
      const ll = parseCoordPair(llParam);
      if (ll) {
        return {
          kind: 'place',
          places: [makePlace(formatCoordName(ll.lat, ll.lng), ll.lat, ll.lng)],
          skipped: [],
        };
      }
      throw new MapLinkError(422, 'no_coordinates', NO_COORDS_MSG);
    }
  }

  // 4. 純地圖視角連結：/maps/@lat,lng,zoom
  if (/^\/maps\/@/.test(path)) {
    const coord = extractAtCoord(path);
    if (coord) {
      return {
        kind: 'place',
        places: [makePlace(formatCoordName(coord.lat, coord.lng), coord.lat, coord.lng)],
        skipped: [],
      };
    }
  }

  throw new MapLinkError(422, 'no_coordinates', NO_COORDS_MSG);
}

// ───────────── 短網址展開與 24 小時快取 ─────────────

export const PLACE_USER_AGENT = 'CycleGodEyeLive/0.1 (self-hosted cycling route planner)';
const MAX_REDIRECTS = 5;
const EXPAND_TIMEOUT_MS = 8_000;
const EXPAND_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const EXPAND_CACHE_MAX = 500;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface MapLinkResolverDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export type MapLinkResolver = (rawUrl: string) => Promise<ResolveMapLinkResponse>;

export function createMapLinkResolver(deps: MapLinkResolverDeps = {}): MapLinkResolver {
  const doFetch = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? EXPAND_TIMEOUT_MS;
  const cache = new Map<string, { at: number; expandedUrl: string }>();

  async function expandShortUrl(initial: URL): Promise<string> {
    const key = initial.href;
    const hit = cache.get(key);
    if (hit && now() - hit.at < EXPAND_CACHE_TTL_MS) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.expandedUrl;
    }

    let current = initial;
    const signal = AbortSignal.timeout(timeoutMs);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let res: Response;
      try {
        res = await doFetch(current.href, {
          method: 'GET',
          redirect: 'manual',
          headers: { 'User-Agent': PLACE_USER_AGENT },
          signal,
        });
      } catch {
        throw new MapLinkError(502, 'link_unavailable', '無法展開短網址，請稍後再試或改貼完整網址');
      }
      try {
        await res.body?.cancel();
      } catch {
        // 忽略關閉串流時的錯誤
      }

      if (REDIRECT_STATUSES.has(res.status)) {
        if (hop === MAX_REDIRECTS) {
          throw new MapLinkError(502, 'link_unavailable', '短網址轉址次數過多，無法展開');
        }
        const location = res.headers.get('location');
        if (!location) {
          throw new MapLinkError(502, 'link_unavailable', '短網址回應異常，無法展開');
        }
        current = validateGoogleMapsUrl(location, current);
        // 展開到完整的 Google 地圖網址就夠了，不必再打開那一頁（有些地區會再轉去同意頁而失敗）
        if (!isShortGoogleMapsUrl(current)) {
          cache.set(key, { at: now(), expandedUrl: current.href });
          while (cache.size > EXPAND_CACHE_MAX) cache.delete(cache.keys().next().value as string);
          return current.href;
        }
        continue;
      }

      if (res.status >= 200 && res.status < 300) {
        const expandedUrl = current.href;
        cache.set(key, { at: now(), expandedUrl });
        while (cache.size > EXPAND_CACHE_MAX) cache.delete(cache.keys().next().value as string);
        return expandedUrl;
      }

      throw new MapLinkError(502, 'link_unavailable', `無法展開短網址（上游回應 ${res.status}），請稍後再試`);
    }

    throw new MapLinkError(502, 'link_unavailable', '短網址轉址次數過多，無法展開');
  }

  return async function resolveMapLink(rawUrl: string): Promise<ResolveMapLinkResponse> {
    const validated = validateGoogleMapsUrl(rawUrl);
    const targetUrl = isShortGoogleMapsUrl(validated) ? await expandShortUrl(validated) : validated.href;
    return parseGoogleMapsUrl(targetUrl);
  };
}

