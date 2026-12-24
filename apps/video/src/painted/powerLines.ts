import { tileId, tileOf, type WorldBuilding } from '../map3d/world.js';
import { createRng, hash2D } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { distSegmentToSegment2D, pointInPolygonXZ } from './buildingOcclusion.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import { footprint, type RoadsideBuilding, type RoadsidePlan } from './roadsideAssets.js';
import type { StreetPlace } from './streetPlaces.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import type { SightlineIndex } from './visibilityCheck.js';

type Point = { x: number; y: number; z: number };
export type Pole = Point & { distM: number; yaw: number };
export type PowerSpan = { a: Pole; b: Pole; wires: Point[][] };
type Heights = RoadsidePlan['heights'];
export const WIRE_HEIGHT = 9;
export const INSULATORS = [-0.56, 0.56];

/** 無 OSM 外框的宗教場所也有立體模型，另外為騎樓前停車與突出招牌保留空間。 */
export function streetObstacles(buildings: readonly RoadsideBuilding[], places: Iterable<StreetPlace[]>) {
  const blocks = buildings.map(item => item.building);
  for (const group of places) {
    for (const place of group) {
      if (!place.modeled && place.kind !== 'convenience_store') {
        // 最寬屋簷 5.4 m，地標放大 1.25 倍。
        blocks.push(footprint(-1, place.x, place.z, 0, 7, 7, 10));
      }
    }
  }
  for (const { building, shop, yaw } of buildings) {
    if (!shop.scooters.length && !shop.sign) continue;
    blocks.push(footprint(-1, building.cx + 4 * Math.sin(yaw), building.cz + 4 * Math.cos(yaw), yaw, 6.4, 2.2, 6));
  }
  return blocks;
}

// 跨格建物也登記在所有相交格，避免每段電線掃整座城市。
export function indexObstacles(blocks: readonly WorldBuilding[]) {
  const cells = new Map<string, WorldBuilding[]>();
  function visit(x: number, z: number, xx: number, zz: number, pad: number, fn: (key: string) => boolean) {
    const lo = tileOf(Math.min(x, xx) - pad, Math.min(z, zz) - pad, 64);
    const hi = tileOf(Math.max(x, xx) + pad, Math.max(z, zz) + pad, 64);
    for (let i = lo.ix; i <= hi.ix; i++) {
      for (let j = lo.iz; j <= hi.iz; j++) if (fn(tileId(i, j))) return true;
    }
    return false;
  }
  for (const b of blocks) {
    visit(b.minX, b.minZ, b.maxX, b.maxZ, 0, key => {
      const bucket = cells.get(key) ?? [];
      bucket.push(b);
      cells.set(key, bucket);
      return false;
    });
  }
  return (a: Point, b: Point, pad: number) => visit(a.x, a.z, b.x, b.z, pad, key =>
    cells.get(key)?.some(({ ring }) => {
      if (pointInPolygonXZ(a.x, a.z, ring)) return true;
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        if (distSegmentToSegment2D(a.x, a.z, b.x, b.z, ring[j]!, ring[j + 1]!, ring[i]!, ring[i + 1]!) <= pad) return true;
      }
      return false;
    }) ?? false);
}

/** 兩端固定於橫擔礙子。中點垂度 1.1m，逐米檢查起伏，另留路面抬高與線徑餘裕。 */
export function wirePoints(a: Pole, b: Pole, offset: number, carvedAt: Heights['carvedAt']) {
  const x = (p: Pole) => p.x + offset * Math.cos(p.yaw);
  const z = (p: Pole) => p.z - offset * Math.sin(p.yaw);
  const n = Math.max(1, Math.ceil(Math.hypot(x(b) - x(a), z(b) - z(a)) / 10)) * 10;
  const points: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = {
      x: x(a) + (x(b) - x(a)) * t,
      y: WIRE_HEIGHT + a.y + (b.y - a.y) * t - 4.4 * t * (1 - t),
      z: z(a) + (z(b) - z(a)) * t,
    };
    if (p.y - carvedAt(p.x, p.z) < 6.75) return null;
    if (i % (n / 10) === 0) points.push(p);
  }
  return points;
}

export function placePowerLines(
  scene: Pick<AdaptedPaintedScene, 'route' | 'zones' | 'totalRouteDistM'>,
  heights: Heights, blocked: ReturnType<typeof indexObstacles>,
) {
  const spans: PowerSpan[] = [];
  let previous: Pole | undefined;
  let lastEnd = -Infinity;
  for (const zone of scene.zones) {
    if (zone.zone !== 'urban' && zone.zone !== 'plain') continue;
    const start = zone.fromDistM;
    const end = Math.min(zone.toDistM, scene.totalRouteDistM);
    if (lastEnd !== start) previous = undefined;
    lastEnd = end;
    const origin = sampleRouteAtDistance(scene.route, start);
    const rng = createRng(Math.floor(hash2D(Math.round(origin.x), Math.round(origin.z)) * 2 ** 32));
    let d = previous ? Math.max(start, previous.distM + 40) : start + 15;
    while (d < end) {
      const p = sampleRouteAtDistance(scene.route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
      let placed = false;
      for (const offset of [6.6, 5.65, 8.1]) {
        const x = p.x + offset * p.rx;
        const z = p.z + offset * p.rz;
        if (heights.distToRouteSq(x, z) < (PAINTED_ROAD_HALF_WIDTH_M + 1) ** 2) continue;
        const pole = { x, z, y: heights.carvedAt(x, z), distM: d, yaw: p.yaw };
        if (blocked(pole, pole, 1.1)) continue;
        if (previous && d - previous.distM <= 50) {
          // 連線整段都要安全，緩衝帶包含兩側橫擔、突出窗框及簷口。
          const length = Math.hypot(x - previous.x, z - previous.z);
          if (length < 30 || length > 50 || blocked(previous, pole, 1.1)) continue;
          const a = previous;
          const wires = INSULATORS.map(off => wirePoints(a, pole, off, heights.carvedAt));
          if (!wires.every(w => w !== null)) continue;
          spans.push({ a, b: pole, wires });
        }
        previous = pole;
        placed = true;
        break;
      }
      // 障礙物旁先小步找落點，超過 50m 就斷線重起，不跨棟拉線。
      d += placed ? 34 + Math.floor(rng() * 10) : 3;
    }
  }
  return spans;
}

/**
 * 過濾掉山路段（mountainWeight >= 0.25）與遮擋鏡頭／天空視線的電桿與電線，
 * 由 PaintedMapLayer 與 visibilityCheck 共用，確保渲染與可見度檢核完全一致。
 */
export function filterPowerSpansForScene(
  spans: readonly PowerSpan[],
  mountainWeightAtDist?: (distM: number) => number,
  sightline?: SightlineIndex,
): PowerSpan[] {
  const out: PowerSpan[] = [];
  for (const span of spans) {
    if (mountainWeightAtDist) {
      const midDist = 0.5 * (span.a.distM + span.b.distM);
      if (
        mountainWeightAtDist(span.a.distM) >= 0.25 ||
        mountainWeightAtDist(span.b.distM) >= 0.25 ||
        mountainWeightAtDist(midDist) >= 0.25
      ) {
        continue;
      }
    }
    if (sightline) {
      if (
        sightline.occludes(span.a.x, span.a.y, span.a.z, 1.8, 9.8) ||
        sightline.occludes(span.b.x, span.b.y, span.b.z, 1.8, 9.8)
      ) {
        continue;
      }
      let wireBlocked = false;
      for (const wire of span.wires) {
        for (const pt of wire) {
          if (sightline.occludes(pt.x, pt.y - 1.2, pt.z, 1.6, 2.4)) {
            wireBlocked = true;
            break;
          }
        }
        if (wireBlocked) break;
      }
      if (wireBlocked) continue;
    }
    out.push(span);
  }
  return out;
}
