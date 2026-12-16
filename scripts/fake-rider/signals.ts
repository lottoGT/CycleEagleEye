import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { projectOntoRoute, type RoutePoint } from '@cgel/shared';
import { decodeGeom } from '../../apps/server/src/mapdata/osmLocal/codec.js';
import { routeStretches } from '../../apps/server/src/routes/trafficSignals.js';

/** R-tree windows follow the route so a long ride doesn't scan the whole island. */
export function signalDistances(file: string, points: RoutePoint[]): number[] {
  const db = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true });
  try {
    const query = db.prepare(`SELECT f.geom FROM feature_idx i CROSS JOIN feature f ON f.id = i.id
      WHERE i.min_lon <= ? AND i.max_lon >= ? AND i.min_lat <= ? AND i.max_lat >= ?
      AND f.kind = 'n' AND (json_extract(f.tags, '$.highway') = 'traffic_signals'
                         OR json_extract(f.tags, '$.crossing') = 'traffic_signals')`);
    const distances: number[] = [];
    for (const { box, points: stretch } of routeStretches(points)) {
      for (const row of query.iterate(box.maxLon, box.minLon, box.maxLat, box.minLat)) {
        const coord = decodeGeom(row.geom as Uint8Array)[0]?.pts[0];
        if (!coord) continue;
        const hit = projectOntoRoute(stretch, { lat: coord[0], lng: coord[1] }, { ts: 0, maxOffsetM: 20 });
        if (hit) distances.push(hit.routeDistM);
      }
    }
    const merged: number[] = [];
    for (const d of distances.sort((a, b) => a - b)) {
      if (d - (merged.at(-1) ?? -Infinity) > 30) merged.push(d);
    }
    return merged;
  } finally {
    db.close();
  }
}
