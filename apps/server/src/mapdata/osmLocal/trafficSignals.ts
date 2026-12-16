import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { LatLng } from '@cgel/shared';
import { config } from '../../config.js';
import { decodeGeom, type Bounds } from './codec.js';

/** Each box follows a short stretch of road. The R-tree narrows the tag scan before reading geometry. */
export function readTrafficSignals(boxes: Bounds[]): LatLng[] | null {
  if (!config.osmLocalEnabled || !existsSync(config.osmLocalDb)) return null;
  const db = new DatabaseSync(config.osmLocalDb, { readOnly: true });
  try {
    const query = db.prepare(`
      SELECT f.id, f.geom FROM feature_idx i CROSS JOIN feature f ON f.id = i.id
      WHERE i.min_lon <= ? AND i.max_lon >= ? AND i.min_lat <= ? AND i.max_lat >= ?
        AND f.kind = 'n' AND (json_extract(f.tags, '$.highway') = 'traffic_signals'
                          OR json_extract(f.tags, '$.crossing') = 'traffic_signals')`);
    const found = new Map<number, LatLng>();
    for (const box of boxes) {
      for (const row of query.iterate(box.maxLon, box.minLon, box.maxLat, box.minLat)) {
        const id = Number(row.id);
        if (found.has(id)) continue;
        const point = decodeGeom(row.geom as Uint8Array)[0]?.pts[0];
        if (point) found.set(id, { lat: point[0], lng: point[1] });
      }
    }
    return [...found.values()];
  } finally {
    db.close();
  }
}
