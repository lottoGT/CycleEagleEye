import type { RecapZoneSpan } from '@cgel/shared';
import { insideFootprint } from './paintedMap.js';
import { MAP3D_TILE_SIZE_M } from '../map3d/constants.js';
import { tileId, type Bbox, type WorldBuilding } from '../map3d/world.js';
import { PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';

type Point = { x: number; z: number };

/** Index the short segments of the painted road once, including their full pavement width.
 * A footprint intersecting the rider's road keeps the portions on either side of it. */
export function indexRoadCutout(route: readonly Point[], zones: readonly RecapZoneSpan[], sampleStepM: number) {
  const mountains = zones.filter(z => z.zone === 'mountain').sort((a, b) => a.fromDistM - b.fromDistM);
  const mountain = new Uint8Array(route.length);
  let zone = 0;
  const tiles = new Map<string, number[]>();
  const r = PAINTED_ROAD_HALF_WIDTH_M;
  const cell = (v: number) => Math.floor(v / MAP3D_TILE_SIZE_M);
  for (let i = 1; i < route.length; i++) {
    const distM = (i - 0.5) * sampleStepM;
    while (mountains[zone] && mountains[zone]!.toDistM < distM) zone++;
    if (mountains[zone] && mountains[zone]!.fromDistM <= distM) mountain[i] = 1;
    const a = route[i - 1]!;
    const b = route[i]!;
    for (let x = cell(Math.min(a.x, b.x) - r); x <= cell(Math.max(a.x, b.x) + r); x++) {
      for (let z = cell(Math.min(a.z, b.z) - r); z <= cell(Math.max(a.z, b.z) + r); z++) {
        const key = tileId(x, z);
        const segments = tiles.get(key);
        if (segments) segments.push(i);
        else tiles.set(key, [i]);
      }
    }
  }
  function* segments(bounds: Bbox) {
    const seen = new Set<number>();
    for (let x = cell(bounds.minX); x <= cell(bounds.maxX); x++) {
      for (let z = cell(bounds.minZ); z <= cell(bounds.maxZ); z++) {
        for (const i of tiles.get(tileId(x, z)) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const a = route[i - 1]!;
          const b = route[i]!;
          if (Math.max(a.x, b.x) + r < bounds.minX || Math.min(a.x, b.x) - r > bounds.maxX ||
              Math.max(a.z, b.z) + r < bounds.minZ || Math.min(a.z, b.z) - r > bounds.maxZ) continue;
          yield i;
        }
      }
    }
  }
  return {
    pathFor(bounds: Bbox) {
      let path: Path2D | null = null;
      for (const i of segments(bounds)) {
        const a = route[i - 1]!, b = route[i]!;
        path ??= new Path2D();
        path.moveTo(a.x, a.z);
        path.lineTo(b.x, b.z);
      }
      return path;
    },
    // A mountain road through the *interior* of a footprint is conflicting evidence.
    // Keep the road and forest readable instead of splitting a house into two tall slivers.
    conflictsInMountain(b: WorldBuilding) {
      if (!mountains.length) return false;
      for (const i of segments(b)) {
        if (!mountain[i]) continue;
        const a = route[i - 1]!, end = route[i]!;
        if (insideFootprint(a.x, a.z, b.ring) || insideFootprint((a.x + end.x) / 2, (a.z + end.z) / 2, b.ring)) return true;
      }
      return false;
    },
  };
}
