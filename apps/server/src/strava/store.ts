import type { DatabaseSync } from 'node:sqlite';
import { migrate } from '../db.js';

const MIGRATION_001 = `
CREATE TABLE strava_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  athlete_id TEXT NOT NULL,
  athlete_name TEXT,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  scope TEXT,
  redirect_uri TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE strava_imports (
  strava_route_id TEXT PRIMARY KEY,
  route_id TEXT NOT NULL,
  imported_at INTEGER NOT NULL
);
`;

export interface StravaAuth {
  athleteId: string;
  athleteName: string | null;
  accessToken: string;
  refreshToken: string;
  /** 秒（Strava 的 expires_at 原樣） */
  expiresAt: number;
  scope: string | null;
  redirectUri: string;
}

interface AuthRow {
  athlete_id: string;
  athlete_name: string | null;
  access_token: string;
  refresh_token: string;
  expires_at: number;
  scope: string | null;
  redirect_uri: string;
}

/** token 只存在這張表，只在伺服器使用，不會回傳給任何 API */
export class StravaStore {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, 'strava/001_init', MIGRATION_001);
  }

  getAuth(): StravaAuth | null {
    const r = this.db.prepare('SELECT * FROM strava_auth WHERE id = 1').get() as AuthRow | undefined;
    if (!r) return null;
    return {
      athleteId: r.athlete_id,
      athleteName: r.athlete_name,
      accessToken: r.access_token,
      refreshToken: r.refresh_token,
      expiresAt: r.expires_at,
      scope: r.scope,
      redirectUri: r.redirect_uri,
    };
  }

  saveAuth(a: StravaAuth, now: number): void {
    this.db
      .prepare(
        `INSERT INTO strava_auth (id, athlete_id, athlete_name, access_token, refresh_token, expires_at, scope, redirect_uri, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET athlete_id = excluded.athlete_id, athlete_name = excluded.athlete_name,
           access_token = excluded.access_token, refresh_token = excluded.refresh_token, expires_at = excluded.expires_at,
           scope = excluded.scope, redirect_uri = excluded.redirect_uri, updated_at = excluded.updated_at`,
      )
      .run(a.athleteId, a.athleteName, a.accessToken, a.refreshToken, a.expiresAt, a.scope, a.redirectUri, now);
  }

  clearAuth(): void {
    this.db.prepare('DELETE FROM strava_auth WHERE id = 1').run();
  }

  recordImport(stravaRouteId: string, routeId: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO strava_imports (strava_route_id, route_id, imported_at) VALUES (?, ?, ?)
         ON CONFLICT(strava_route_id) DO UPDATE SET route_id = excluded.route_id, imported_at = excluded.imported_at`,
      )
      .run(stravaRouteId, routeId, now);
  }

  /** 已匯入的對照；本系統的路線已被刪掉的不算 */
  importedMap(): Map<string, string> {
    const rows = this.db
      .prepare('SELECT i.strava_route_id AS s, i.route_id AS r FROM strava_imports i JOIN routes r ON r.id = i.route_id')
      .all() as { s: string; r: string }[];
    return new Map(rows.map((x) => [x.s, x.r]));
  }
}
