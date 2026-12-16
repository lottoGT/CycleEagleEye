import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRoutePoints, routeStats } from '@cgel/shared';
import { openDb } from '../apps/server/src/db.js';
import { OsmWriter } from '../apps/server/src/mapdata/osmLocal/store.js';
import { RouteStore } from '../apps/server/src/routes/store.js';
import { recomputeRouteElevations } from './recompute-route-elevation.js';

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-recompute-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('recompute-route-elevation', () => {
  it('leaves DB untouched on dry-run and updates points/stats on --apply', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'test.sqlite');
    const osmPath = path.join(dir, 'taiwan.sqlite');

    const dLat = 50 / 111_195;
    const rawPts = buildRoutePoints(
      [100, 102, 104, 380, 420, 380, 112, 114, 116].map((eleM, i) => ({
        lat: 24.5 + i * dLat,
        lng: 121.8,
        eleM,
      })),
    );
    const rawStats = routeStats(rawPts);

    const db = openDb(dbPath);
    const store = new RouteStore(db);
    const created = store.create({
      name: '測試隧道線',
      source: 'planned',
      profile: 'fastbike',
      waypoints: [],
      points: rawPts,
      distanceM: rawStats.distanceM,
      ascentM: rawStats.ascentM,
      descentM: rawStats.descentM,
    });
    db.close();

    const writer = new OsmWriter(osmPath);
    writer.add({
      kind: 'w',
      osmId: 9001,
      tags: { highway: 'primary', tunnel: 'yes', name: '測試隧道' },
      parts: [{ role: 'line', pts: rawPts.slice(3, 6).map((p) => [p.lat, p.lng]) }],
    });
    writer.finish({ dataTimestamp: null, sourceFile: null, sourceUrl: null, importedAt: null });

    // 1. Dry-run：計算出修正結果，但資料庫不變
    const dry = recomputeRouteElevations({ dbPath, osmDbPath: osmPath, apply: false });
    expect(dry).toHaveLength(1);
    expect(dry[0]!.tunnelCount).toBe(1);
    expect(dry[0]!.ascentBeforeM).toBeGreaterThan(300);
    expect(dry[0]!.ascentAfterM).toBeLessThan(30);

    const dbCheck1 = openDb(dbPath);
    const afterDry = new RouteStore(dbCheck1).get(created.id)!;
    expect(afterDry.ascentM).toBe(rawStats.ascentM);
    expect(afterDry.updatedAt).toBe(created.updatedAt);
    dbCheck1.close();

    // 2. Apply：真的寫回資料庫並更新 updated_at
    const applied = recomputeRouteElevations({ dbPath, osmDbPath: osmPath, apply: true });
    expect(applied[0]!.ascentAfterM).toBe(dry[0]!.ascentAfterM);

    const dbCheck2 = openDb(dbPath);
    const updated = new RouteStore(dbCheck2).get(created.id)!;
    dbCheck2.close();
    expect(updated.ascentM).toBe(dry[0]!.ascentAfterM);
    expect(updated.points[4]!.eleM!).toBeLessThan(120);
    expect(updated.updatedAt).toBeGreaterThan(created.updatedAt);
  });
});
