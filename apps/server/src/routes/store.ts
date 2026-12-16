import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { projectOntoRoute, type Route, type RouteMarker, type RoutePoint, type RouteSummary } from '@cgel/shared';
import { getDb, migrate } from '../db.js';

/** 站點離路線超過這個距離時，distM 為 null（不在路線上） */
export const ROUTE_MARKER_MAX_OFFSET_M = 200;

const MIGRATION_001 = `
CREATE TABLE routes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  profile TEXT,
  waypoints_json TEXT NOT NULL,
  points_json TEXT NOT NULL,
  distance_m REAL NOT NULL,
  ascent_m REAL NOT NULL,
  descent_m REAL NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX routes_updated_at ON routes (updated_at DESC);
`;

const MIGRATION_002 = `
ALTER TABLE routes ADD COLUMN markers_json TEXT;
`;

type Row = {
  id: string;
  name: string;
  source: string;
  profile: string | null;
  waypoints_json?: string;
  points_json?: string;
  markers_json?: string | null;
  distance_m: number;
  ascent_m: number;
  descent_m: number;
  created_at: number;
  updated_at: number;
};

function cleanMarkerForStorage(m: RouteMarker): Omit<RouteMarker, 'distM'> {
  return {
    id: m.id,
    kind: m.kind,
    name: m.name.trim(),
    lat: m.lat,
    lng: m.lng,
  };
}

/** 將站點經緯度投影到路線上計算 distM（離路線 > 200 m 為 null） */
export function projectRouteMarkers(points: readonly RoutePoint[], markers: readonly RouteMarker[]): RouteMarker[] {
  return markers.map((m) => {
    const base = cleanMarkerForStorage(m);
    const p =
      points.length >= 2
        ? projectOntoRoute(points, { lat: base.lat, lng: base.lng }, { ts: 0, maxOffsetM: ROUTE_MARKER_MAX_OFFSET_M })
        : null;
    return {
      ...base,
      distM: p ? Math.round(p.routeDistM * 10) / 10 : null,
    };
  });
}

const SUMMARY_COLS = 'id, name, source, profile, distance_m, ascent_m, descent_m, created_at, updated_at';

function toSummary(r: Row): RouteSummary {
  return {
    id: r.id,
    name: r.name,
    source: r.source as Route['source'],
    profile: r.profile as Route['profile'],
    distanceM: r.distance_m,
    ascentM: r.ascent_m,
    descentM: r.descent_m,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export type NewRoute = Omit<Route, 'id' | 'createdAt' | 'updatedAt'>;

export class RouteStore {
  private updateHooks: ((route: Route) => void)[] = [];

  constructor(private readonly db: DatabaseSync) {
    migrate(db, 'routes/001_init', MIGRATION_001);
    migrate(db, 'routes/002_markers', MIGRATION_002);
  }

  /** 註冊路線更新通知（例如作廢已結束活動的場景快取），避免跨模組循環依賴 */
  onUpdate(cb: (route: Route) => void): void {
    this.updateHooks.push(cb);
  }

  list(): RouteSummary[] {
    const rows = this.db.prepare(`SELECT ${SUMMARY_COLS} FROM routes ORDER BY updated_at DESC`).all() as Row[];
    return rows.map(toSummary);
  }

  get(id: string): Route | null {
    const r = this.db.prepare('SELECT * FROM routes WHERE id = ?').get(id) as Row | undefined;
    if (!r) return null;
    const points: RoutePoint[] = JSON.parse(r.points_json ?? '[]');
    const rawMarkers: RouteMarker[] | undefined = r.markers_json != null ? JSON.parse(r.markers_json) : undefined;
    return {
      ...toSummary(r),
      waypoints: JSON.parse(r.waypoints_json ?? '[]'),
      points,
      ...(rawMarkers !== undefined ? { markers: projectRouteMarkers(points, rawMarkers) } : {}),
    };
  }

  create(input: NewRoute, now = Date.now()): Route {
    const storedMarkers = input.markers !== undefined ? input.markers.map(cleanMarkerForStorage) : undefined;
    const projectedMarkers = input.markers !== undefined ? projectRouteMarkers(input.points, input.markers) : undefined;
    const { markers: _ignored, ...rest } = input;
    const route: Route = {
      ...rest,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      ...(projectedMarkers !== undefined ? { markers: projectedMarkers } : {}),
    };
    this.db
      .prepare(
        `INSERT INTO routes (id, name, source, profile, waypoints_json, points_json, markers_json, distance_m, ascent_m, descent_m, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        route.id,
        route.name,
        route.source,
        route.profile,
        JSON.stringify(route.waypoints),
        JSON.stringify(route.points),
        storedMarkers !== undefined ? JSON.stringify(storedMarkers) : null,
        route.distanceM,
        route.ascentM,
        route.descentM,
        route.createdAt,
        route.updatedAt,
      );
    return route;
  }

  /** 整筆覆寫（id 與 createdAt 不變） */
  replace(route: Route, now = Date.now()): Route {
    const storedMarkers = route.markers !== undefined ? route.markers.map(cleanMarkerForStorage) : undefined;
    const projectedMarkers = route.markers !== undefined ? projectRouteMarkers(route.points, route.markers) : undefined;
    const { markers: _ignored, ...rest } = route;
    const next: Route = {
      ...rest,
      updatedAt: now,
      ...(projectedMarkers !== undefined ? { markers: projectedMarkers } : {}),
    };
    const res = this.db
      .prepare(
        `UPDATE routes SET name = ?, source = ?, profile = ?, waypoints_json = ?, points_json = ?,
           markers_json = ?, distance_m = ?, ascent_m = ?, descent_m = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        next.name,
        next.source,
        next.profile,
        JSON.stringify(next.waypoints),
        JSON.stringify(next.points),
        storedMarkers !== undefined ? JSON.stringify(storedMarkers) : null,
        next.distanceM,
        next.ascentM,
        next.descentM,
        next.updatedAt,
        next.id,
      );
    if (Number(res.changes) > 0) {
      for (const cb of this.updateHooks) cb(next);
    }
    return next;
  }

  delete(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM routes WHERE id = ?').run(id).changes) > 0;
  }
}

let defaultStore: RouteStore | undefined;

export function getRouteStore(): RouteStore {
  defaultStore ??= new RouteStore(getDb());
  return defaultStore;
}

/** 給活動後端用：讀一條完整路線，不存在回 null */
export function getRoute(id: string): Route | null {
  return getRouteStore().get(id);
}
