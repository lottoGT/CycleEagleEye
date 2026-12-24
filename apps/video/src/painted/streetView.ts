import { tileId, tilesAround, type MapWorldIndex } from '../map3d/world.js';
import { pointInPolygonXZ } from './buildingOcclusion.js';
import type { PaintedRiderState } from './sceneAdapter.js';

type Anchor = Pick<PaintedRiderState, 'worldX' | 'worldZ'> & { sample: { yaw: number } };

/** Score the view *beyond* the rider in a portrait frame. Positive yaw looks
 * left (+Z forward); use a single offset for the entire tracking interval. */
export function streetView(world: MapWorldIndex, samples: Anchor[], preferred: number, front: boolean) {
  const angles = front ? [120, 140] : [30, 50, 70];
  const views = angles.flatMap(degrees => [-1, 1].map(side => ({
    angle: side * degrees * Math.PI / 180, score: 0, buildings: 0,
  })));
  for (const { worldX: x, worldZ: z, sample } of samples) {
    const tiles = tilesAround(x, z, 420, world.tileSize).map(t => world.tiles.get(tileId(t.ix, t.iz)));
    const buildings = tiles.flatMap(t => t?.buildings ?? []).map(i => world.buildings[i]!)
      .filter(b => Math.hypot(b.cx - x, b.cz - z) <= 420);
    const water = [...new Set(tiles.flatMap(t => t?.areas ?? []))].map(i => world.areas[i]!)
      .filter(a => a.kind === 'water');
    for (const view of views) {
      const yaw = sample.yaw + view.angle, dx = Math.sin(yaw), dz = Math.cos(yaw);
      for (const b of buildings) {
        const bx = b.cx - x, bz = b.cz - z;
        const depth = bx * dx + bz * dz;
        if (depth <= 0) continue;
        const lateral = Math.abs(bx * dz - bz * dx);
        // tan(horizontal half FOV) at 54° vertical FOV and 9:16.
        const width = (depth + 24) * 0.286;
        if (lateral >= width) continue;
        view.buildings++;
        view.score += (1 - 0.45 * lateral / width) * (1 + Math.min(3, b.heightM / 12)) / (1 + depth / 90);
      }
      // Sample actual water coverage, independent of how many polygons or vertices
      // form the bank. Keep islands dry and let a dense street outrank open water.
      for (const distance of [60, 140, 260]) {
        const px = x + dx * distance, pz = z + dz * distance;
        if (water.some(a => px >= a.minX && px <= a.maxX && pz >= a.minZ && pz <= a.maxZ &&
          pointInPolygonXZ(px, pz, a.ring) && !a.holes.some(h => pointInPolygonXZ(px, pz, h)))) {
          view.score += 1.5;
        }
      }
    }
  }
  const rank = (v: typeof views[number]) => v.score * (Math.sign(v.angle) === preferred ? 1.05 : 1);
  const best = views.reduce((a, b) => rank(b) > rank(a) ? b : a);
  return best.score ? { angle: best.angle, dense: best.buildings >= samples.length * 8 } : null;
}
