import fs from 'node:fs';
import path from 'node:path';
import {
  EXTERNAL_LINK_TTL_AFTER_END_MS,
  haversineM,
  thinRoute,
  type ReplayFrame,
  type RideEvent,
  type RideLogEntry,
  type RideLogResponse,
  type RideLogTrashEntry,
  type RideLogTrashResponse,
  type Route,
} from '@cgel/shared';
import { filterReplayFramesForPrivacy } from '../privacy/filter.js';
import type { Services } from '../services.js';

/** 騎乘紀錄總覽地圖每場最多點數 */
export const RIDE_LOG_MAX_PATH_POINTS = 300;
/** 主集團軌跡相鄰兩點小於這個距離（公尺）就略過，避免停等時浪費點數 */
const MIN_TRACK_STEP_M = 1;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * 沒有路線時，從重播軌跡取出「主集團」軌跡：
 * - 每格取所有在線車手座標的緯度／經度中位數（對單一離群車手穩健）
 * - 超過 maxPoints 時用與路線相同的 Douglas–Peucker 抽稀
 */
export function pelotonPathFromReplay(
  frames: readonly ReplayFrame[],
  maxPoints = RIDE_LOG_MAX_PATH_POINTS,
): [number, number][] {
  const raw: [number, number][] = [];
  for (const frame of frames) {
    if (frame.p.length === 0) continue;
    const lats: number[] = [];
    const lngs: number[] = [];
    for (const pt of frame.p) {
      lats.push(pt[1]);
      lngs.push(pt[2]);
    }
    const lat = median(lats);
    const lng = median(lngs);
    const prev = raw[raw.length - 1];
    if (prev && haversineM({ lat: prev[0], lng: prev[1] }, { lat, lng }) < MIN_TRACK_STEP_M) continue;
    raw.push([lat, lng]);
  }
  if (raw.length <= maxPoints) return raw;
  const pseudoRoute: Route = {
    id: '_peloton',
    name: '_peloton',
    source: 'gpx',
    profile: null,
    waypoints: [],
    points: raw.map(([lat, lng]) => ({ lat, lng, eleM: null, distM: 0, gradePct: 0 })),
    distanceM: 0,
    ascentM: 0,
    descentM: 0,
    createdAt: 0,
    updatedAt: 0,
  };
  return thinRoute(pseudoRoute, maxPoints).points.map((p): [number, number] => [p.lat, p.lng]);
}

/**
 * 讀取既有的場景快取檔取得沿線地名（依里程排序、去重）。
 * 只讀磁碟快取，絕不為了紀錄頁觸發 Overpass 或建立場景。
 */
export function readCachedScenePlaces(dataDir: string, eventId: string): string[] {
  const file = path.join(dataDir, 'recap', 'scene', `${eventId}.json`);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      places?: Array<{ name?: unknown; distM?: unknown }>;
    };
    if (!Array.isArray(raw?.places)) return [];
    const items = raw.places
      .filter((p): p is { name: string; distM?: number } => Boolean(p && typeof p.name === 'string' && p.name.trim()))
      .sort((a, b) => (typeof a.distM === 'number' ? a.distM : 0) - (typeof b.distM === 'number' ? b.distM : 0));
    const seen = new Set<string>();
    const names: string[] = [];
    for (const item of items) {
      const name = item.name.trim();
      if (seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    return names;
  } catch {
    return [];
  }
}

function buildRideLogEntry(
  s: Services,
  event: RideEvent,
  riderCounts: Map<string, number>,
): RideLogEntry {
  const route = event.routeId ? s.routes.getRoute(event.routeId) : null;
  let routePath: [number, number][];
  if (route && route.points.length >= 2) {
    routePath = thinRoute(route, RIDE_LOG_MAX_PATH_POINTS).points.map((p): [number, number] => [p.lat, p.lng]);
  } else if (route && route.points.length === 1) {
    routePath = [[route.points[0]!.lat, route.points[0]!.lng]];
  } else {
    const frames = filterReplayFramesForPrivacy(
      s.replay.load(event.id).frames,
      event,
      s.riders.listByEvent(event.id),
      s.privacy.getSettingsByEvent(event.id),
    );
    routePath = pelotonPathFromReplay(frames, RIDE_LOG_MAX_PATH_POINTS);
  }

  const photoCount = s.recap.store.countPhotos(event.id);
  const videoCount = s.video.store.listByEvent(event.id).filter((j) => j.status === 'done').length;
  const externalLinksExpireAt =
    s.events.externalLinksExpireAt(event.id) ?? event.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS;

  return {
    eventId: event.id,
    title: event.title,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    distanceM: route ? route.distanceM : null,
    gainM: route ? route.ascentM : null,
    riderCount: riderCounts.get(event.id) ?? 0,
    photoCount,
    videoCount,
    path: routePath,
    places: readCachedScenePlaces(s.dataDir, event.id),
    externalLinksExpireAt,
  };
}

export function buildRideLog(s: Services): RideLogResponse {
  const ended = s.events
    .list()
    .filter((e) => e.status === 'ended')
    .sort((a, b) => b.startsAt - a.startsAt || b.endsAt - a.endsAt);

  const riderCounts = s.riders.countByEvent();
  return { entries: ended.map((event) => buildRideLogEntry(s, event, riderCounts)) };
}

/** 垃圾桶裡的活動（包含還沒開始就移入的），依移入時間由新到舊 */
export function buildRideLogTrash(s: Services): RideLogTrashResponse {
  const trashed = s.events
    .listTrashed()
    .sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0) || b.startsAt - a.startsAt);

  const riderCounts = s.riders.countByEvent();
  const entries: RideLogTrashEntry[] = trashed.map((event) => ({
    ...buildRideLogEntry(s, event, riderCounts),
    trashedAt: event.trashedAt!,
  }));
  return { entries };
}
