import type { WorldRoad } from '../map3d/world.js';

type Segment = { x: number; z: number; dx: number; dz: number; length: number; halfWidth: number };
const CELL_M = 32;
const MAX_SETBACK_M = 8;
const STREET_KINDS = new Set(['residential', 'tertiary', 'secondary', 'primary']);

/** A short search along the facade's outward normal. A painted apron fits only in the
 * actual gap to a nearby parallel street. Paths and freeways get none. */
export function indexStreetFrontage(roads: readonly WorldRoad[]) {
  const cells = new Map<string, Segment[]>();
  const cell = (x: number) => Math.floor(x / CELL_M);
  for (const road of roads) {
    if (!STREET_KINDS.has(road.kind)) continue;
    for (let i = 2; i < road.pts.length; i += 2) {
      const x = road.pts[i - 2]!, z = road.pts[i - 1]!;
      const endX = road.pts[i]!, endZ = road.pts[i + 1]!;
      const length = Math.hypot(endX - x, endZ - z);
      if (length < 0.01) continue;
      const halfWidth = road.widthM / 2;
      const segment = { x, z, dx: (endX - x) / length, dz: (endZ - z) / length, length, halfWidth };
      const pad = halfWidth + MAX_SETBACK_M;
      // Walk long edges in short pieces so a diagonal road indexes a strip, not its entire bounding box.
      const steps = Math.ceil(length / CELL_M);
      const visited = new Set<string>();
      for (let j = 0; j < steps; j++) {
        const x0 = x + (endX - x) * j / steps, x1 = x + (endX - x) * (j + 1) / steps;
        const z0 = z + (endZ - z) * j / steps, z1 = z + (endZ - z) * (j + 1) / steps;
        for (let ix = cell(Math.min(x0, x1) - pad); ix <= cell(Math.max(x0, x1) + pad); ix++) {
          for (let iz = cell(Math.min(z0, z1) - pad); iz <= cell(Math.max(z0, z1) + pad); iz++) {
            const key = ix + ',' + iz;
            if (visited.has(key)) continue;
            visited.add(key);
            const list = cells.get(key);
            if (list) list.push(segment);
            else cells.set(key, [segment]);
          }
        }
      }
    }
  }
  return (x: number, z: number, nx: number, nz: number): number | null => {
    let best = Infinity;
    for (const s of cells.get(cell(x) + ',' + cell(z)) ?? []) {
      if (Math.abs(nx * s.dx + nz * s.dz) > 0.5) continue;
      const along = (x - s.x) * s.dx + (z - s.z) * s.dz;
      if (along < -1 || along > s.length + 1) continue;
      const t = Math.max(0, Math.min(s.length, along));
      const dx = s.x + t * s.dx - x, dz = s.z + t * s.dz - z;
      if (dx * nx + dz * nz <= 0) continue;
      best = Math.min(best, Math.hypot(dx, dz) - s.halfWidth);
    }
    return best <= MAX_SETBACK_M ? Math.max(0, Math.min(1.6, best - 0.3)) : null;
  };
}
