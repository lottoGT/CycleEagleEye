/**
 * 重算資料庫裡既有路線的海拔（OSM 隧道段線性內插 + 懸崖雜訊去尖刺 + 重算統計）。
 *
 * 用法：
 *   npm run recompute:elevation -- --db <sqlite 路徑> [--osm <taiwan.sqlite 路徑>] [--id <routeId>] [--apply]
 *
 * 預設為 dry-run（以唯讀 ?immutable=1 開啟資料庫，只印出前後對照，不寫入）。
 * 加上 --apply 才會將修正後的 points_json、distance_m、ascent_m、descent_m 寫回資料庫。
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RoutePoint } from '@cgel/shared';
import { config } from '../apps/server/src/config.js';
import { cleanRouteElevation } from '../apps/server/src/routes/elevation.js';

export interface RecomputeOptions {
  dbPath: string;
  osmDbPath?: string;
  apply?: boolean;
  routeId?: string;
  log?: (msg: string) => void;
}

export interface RecomputeRouteResult {
  id: string;
  name: string;
  distanceM: number;
  tunnelCount: number;
  ascentBeforeM: number;
  ascentAfterM: number;
  descentBeforeM: number;
  descentAfterM: number;
  elapsedMs: number;
  osmAvailable: boolean;
}

interface RouteRow {
  id: string;
  name: string;
  points_json: string;
  distance_m: number;
  ascent_m: number;
  descent_m: number;
  updated_at: number;
}

export function recomputeRouteElevations(opts: RecomputeOptions): RecomputeRouteResult[] {
  const apply = opts.apply === true;
  const dbPath = path.resolve(opts.dbPath);
  const osmDbPath = opts.osmDbPath ? path.resolve(opts.osmDbPath) : config.osmLocalDb;
  const log = opts.log ?? console.warn;

  const db = apply
    ? new DatabaseSync(dbPath)
    : new DatabaseSync(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });

  try {
    const rows = (
      opts.routeId
        ? db
            .prepare(
              'SELECT id, name, points_json, distance_m, ascent_m, descent_m, updated_at FROM routes WHERE id = ? ORDER BY updated_at DESC',
            )
            .all(opts.routeId)
        : db
            .prepare(
              'SELECT id, name, points_json, distance_m, ascent_m, descent_m, updated_at FROM routes ORDER BY updated_at DESC',
            )
            .all()
    ) as unknown as RouteRow[];

    const updateStmt = apply
      ? db.prepare(
          'UPDATE routes SET points_json = ?, distance_m = ?, ascent_m = ?, descent_m = ?, updated_at = ? WHERE id = ?',
        )
      : null;

    const results: RecomputeRouteResult[] = [];
    let warnedNoOsm = false;
    const now = Date.now();

    for (const row of rows) {
      const t0 = performance.now();
      const rawPoints = JSON.parse(row.points_json) as RoutePoint[];
      const cleaned = cleanRouteElevation(rawPoints, {
        dbPath: osmDbPath,
        enabled: true,
        log: (m) => {
          if (!warnedNoOsm) {
            warnedNoOsm = true;
            log(m);
          }
        },
      });
      const elapsedMs = Math.round(performance.now() - t0);

      if (updateStmt) {
        updateStmt.run(
          JSON.stringify(cleaned.points),
          cleaned.stats.distanceM,
          cleaned.stats.ascentM,
          cleaned.stats.descentM,
          Math.max(now, row.updated_at + 1),
          row.id,
        );
      }

      results.push({
        id: row.id,
        name: row.name,
        distanceM: cleaned.stats.distanceM,
        tunnelCount: cleaned.tunnelSpans.length,
        ascentBeforeM: Math.round(row.ascent_m),
        ascentAfterM: cleaned.stats.ascentM,
        descentBeforeM: Math.round(row.descent_m),
        descentAfterM: cleaned.stats.descentM,
        elapsedMs,
        osmAvailable: cleaned.osmAvailable,
      });
    }

    return results;
  } finally {
    db.close();
  }
}

export function parseArgs(argv: readonly string[]): {
  dbPath: string;
  osmDbPath?: string;
  apply: boolean;
  routeId?: string;
} {
  let dbPath = path.join(config.dataDir, 'cgel.sqlite');
  let osmDbPath: string | undefined;
  let apply = false;
  let routeId: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--db' && argv[i + 1]) {
      dbPath = argv[++i]!;
    } else if (arg === '--osm' && argv[i + 1]) {
      osmDbPath = argv[++i]!;
    } else if (arg === '--id' && argv[i + 1]) {
      routeId = argv[++i]!;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        '用法：npm run recompute:elevation -- --db <sqlite 路徑> [--osm <taiwan.sqlite>] [--id <routeId>] [--apply]',
      );
      process.exit(0);
    }
  }
  return { dbPath, osmDbPath, apply, routeId };
}

function formatTable(results: readonly RecomputeRouteResult[], apply: boolean): string {
  const mode = apply ? 'APPLY（已寫入）' : 'DRY-RUN（未寫入，加 --apply 才寫入）';
  const lines = [
    `模式：${mode}，共 ${results.length} 條路線`,
    '',
    'ID       | 里程(km) | 隧道 | 爬升前(m) | 爬升後(m) | 變化(m) | 耗時(ms) | 路線名稱',
    '---------|----------|------|-----------|-----------|---------|----------|---------',
  ];
  for (const r of results) {
    const diff = r.ascentAfterM - r.ascentBeforeM;
    const diffStr = `${diff >= 0 ? '+' : ''}${diff}`;
    lines.push(
      [
        r.id.slice(0, 8).padEnd(8),
        (r.distanceM / 1000).toFixed(1).padStart(8),
        String(r.tunnelCount).padStart(4),
        String(r.ascentBeforeM).padStart(9),
        String(r.ascentAfterM).padStart(9),
        diffStr.padStart(7),
        String(r.elapsedMs).padStart(8),
        r.name,
      ].join(' | '),
    );
  }
  return lines.join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const parsed = parseArgs(process.argv.slice(2));
  const results = recomputeRouteElevations(parsed);
  console.log(formatTable(results, parsed.apply));
}
