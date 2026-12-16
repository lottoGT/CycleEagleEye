/**
 * 路線海拔後處理：查詢本機 OSM 隧道區間 → 隧道段線性內插 → 懸崖雜訊去尖刺 → 重算統計。
 * 本機 OSM 資料庫不存在或關閉時，不拋錯、只做去尖刺並在 log 說明。
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  despikeElevation,
  detectRouteTunnels,
  hasElevation,
  interpolateElevationSpans,
  routeStats,
  type ElevationSpan,
  type RoutePoint,
  type RouteStats,
  type TunnelWay,
} from '@cgel/shared';
import { config } from '../config.js';
import { decodeGeom } from '../mapdata/osmLocal/codec.js';
import { routeStretches } from './trafficSignals.js';

/** OSM 隧道投影到路線的最大橫向距離（公尺） */
export const TUNNEL_MAX_OFFSET_M = 15;
/** 納入海拔內插的最短隧道長度（公尺）；含短明隧道 */
export const TUNNEL_MIN_LENGTH_M = 15;

export interface FindTunnelSpansOptions {
  dbPath?: string;
  enabled?: boolean;
  maxOffsetM?: number;
  minLengthM?: number;
}

export interface TunnelLookupResult {
  spans: ElevationSpan[];
  osmAvailable: boolean;
}

/**
 * 沿路線以分段 R-tree 視窗查詢本機 OSM 隧道 way，再投影比對取得路線上的隧道里程區間。
 * 只用唯讀 `?immutable=1` 開啟，不寫入也不建 `-shm`/`-wal`。
 */
export function findTunnelSpansFromOsm(
  points: readonly RoutePoint[],
  opts: FindTunnelSpansOptions = {},
): TunnelLookupResult {
  const enabled = opts.enabled ?? config.osmLocalEnabled;
  const dbPath = opts.dbPath ?? config.osmLocalDb;
  if (!enabled || !existsSync(dbPath)) {
    return { spans: [], osmAvailable: false };
  }
  if (points.length < 2) {
    return { spans: [], osmAvailable: true };
  }

  const maxOffsetM = opts.maxOffsetM ?? TUNNEL_MAX_OFFSET_M;
  const minLengthM = opts.minLengthM ?? TUNNEL_MIN_LENGTH_M;

  const db = new DatabaseSync(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    const query = db.prepare(`
      SELECT f.id, f.tags, f.geom
        FROM feature_idx i CROSS JOIN feature f ON f.id = i.id
       WHERE i.min_lon <= ? AND i.max_lon >= ? AND i.min_lat <= ? AND i.max_lat >= ?
         AND f.kind = 'w'
         AND json_extract(f.tags, '$.highway') IS NOT NULL
         AND json_extract(f.tags, '$.highway') NOT IN ('proposed', 'construction')
         AND json_extract(f.tags, '$.tunnel') IN ('yes', 'building_passage', 'avalanche_protector')
    `);

    const waysById = new Map<number, TunnelWay>();
    for (const { box } of routeStretches(points)) {
      for (const row of query.iterate(box.maxLon, box.minLon, box.maxLat, box.minLat)) {
        const id = Number(row.id);
        if (waysById.has(id)) continue;
        const parts = decodeGeom(row.geom as Uint8Array);
        const pts = parts[0]?.pts;
        if (!pts || pts.length < 2) continue;
        const tags = JSON.parse(String(row.tags)) as { name?: string };
        waysById.set(id, {
          name: typeof tags.name === 'string' ? tags.name : null,
          points: pts.map(([lat, lng]) => ({ lat, lng })),
        });
      }
    }

    if (waysById.size === 0) {
      return { spans: [], osmAvailable: true };
    }

    const detected = detectRouteTunnels(points, [...waysById.values()], {
      maxOffsetM,
      minLengthM,
    });
    return {
      spans: detected.map((t) => ({ startM: t.fromDistM, endM: t.toDistM })),
      osmAvailable: true,
    };
  } finally {
    db.close();
  }
}

export interface CleanRouteElevationOptions extends FindTunnelSpansOptions {
  /** 覆寫隧道查詢（單元測試注入用） */
  findTunnels?: (points: readonly RoutePoint[]) => TunnelLookupResult;
  /** 無本機 OSM 時的紀錄輸出，預設 console.warn */
  log?: (message: string) => void;
}

export interface CleanedRouteElevation {
  points: RoutePoint[];
  stats: RouteStats;
  tunnelSpans: ElevationSpan[];
  osmAvailable: boolean;
}

export type RouteElevationCleaner = (points: readonly RoutePoint[]) => CleanedRouteElevation;

/**
 * 規劃／匯入路線存檔前的海拔整理：
 * 1. 本機 OSM 查隧道區間（沒有本機 OSM 時記錄並略過）
 * 2. interpolateElevationSpans
 * 3. despikeElevation
 * 4. 重算 routeStats
 */
export function cleanRouteElevation(
  points: readonly RoutePoint[],
  opts: CleanRouteElevationOptions = {},
): CleanedRouteElevation {
  if (!hasElevation(points)) {
    const cloned = points.map((p) => ({ ...p }));
    return {
      points: cloned,
      stats: routeStats(cloned),
      tunnelSpans: [],
      osmAvailable: opts.enabled ?? config.osmLocalEnabled,
    };
  }

  const lookup = opts.findTunnels
    ? opts.findTunnels(points)
    : findTunnelSpansFromOsm(points, opts);

  if (!lookup.osmAvailable) {
    const log = opts.log ?? console.warn;
    log('[route-elevation] 本機 OSM 不可用，略過隧道海拔內插，僅執行懸崖雜訊去尖刺');
  }

  const afterTunnels =
    lookup.spans.length > 0 ? interpolateElevationSpans(points, lookup.spans) : points;
  const cleaned = despikeElevation(afterTunnels);
  return {
    points: cleaned,
    stats: routeStats(cleaned),
    tunnelSpans: lookup.spans,
    osmAvailable: lookup.osmAvailable,
  };
}
