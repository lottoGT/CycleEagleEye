import { facadeDetails, roofAddition, shopFront } from './housingDetails.js';
import { RECAP_FEATURE_MAX_FROM_ROUTE_M, type RecapSceneFeature, type RecapZoneKind } from '@cgel/shared';
import { makeHeightAt } from '../map3d/geometry.js';
import { latLngToLocal, tileId, tileOf, type Bbox, type WorldBuilding } from '../map3d/world.js';
import { createRng, hash2D } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import {
  catPose, dogPose, CAT_MAX_ESCAPE_M, CIVET_MAX_RADIUS_M, DOG_CHASE_MAX_M, MYNA_MAX_RADIUS_M,
  PIGEON_MAX_RADIUS_M, SQUIRREL_WIRE_MAX_Z_M,
} from './assets/animals/behaviors.js';
import { getAsset } from './assets/registry.js';
import { footprintsOverlap, type BuildingBounds3D } from './buildingOcclusion.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import { makeCarvedHeightAt } from './terrainMesh.js';

type Heights = ReturnType<typeof makeCarvedHeightAt>;

function zoneAt(scene: AdaptedPaintedScene, d: number) {
  return scene.zones.find(s => s.fromDistM <= d && d < s.toDistM)?.zone;
}

function buildingId(f: RecapSceneFeature, zone: RecapZoneKind | undefined, roll: number) {
  // 專屬地標只接受登錄為 landmark 的 id，避免把任意 assetId 當店家。
  if (f.assetId && getAsset(f.assetId)?.kind === 'landmark') return f.assetId;
  switch (f.kind) {
    case 'apartment': return 'apartment-building';
    case 'shed': return 'tin-roof-farmhouse';
    case 'temple': return 'wayside-temple';
    case 'convenience_store': return 'convenience-store';
    case 'gas_station': return 'gas-station';
    case 'betel_nut_stand': return 'betel-nut-stand';
    case 'house': {
      const h = f.heightM;
      if (h !== null && h >= 12) return 'apartment-building';
      if (h !== null && h >= 9) return 'townhouse-corner';
      if (zone && zone !== 'urban' && (h === null || h <= 6)) {
        if (roll < (zone === 'mountain' ? 0.8 : zone === 'plain' ? 0.65 : 0.4)) return 'tin-roof-farmhouse';
        return 'townhouse-balcony';
      }
      return roll < 0.4 ? 'townhouse-classic' : roll < 0.8 ? 'townhouse-balcony' : 'townhouse-corner';
    }
    default: return null;
  }
}

export function footprint(id: number, cx: number, cz: number, yaw: number, width: number, depth: number, heightM: number): WorldBuilding {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const ring = new Float32Array(8);
  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const u = (i === 0 || i === 3 ? -0.5 : 0.5) * width;
    const v = (i < 2 ? -0.5 : 0.5) * depth;
    xs.push(ring[2 * i] = cx + u * c + v * s);
    zs.push(ring[2 * i + 1] = cz - u * s + v * c);
  }
  return {
    id, cx, cz, ring, heightM, heightSource: 'default',
    minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs),
  };
}

export interface RoadsideBuilding extends BuildingBounds3D {
  feature: RecapSceneFeature;
  id: string;
  seed: number;
  yaw: number;
  scaleY: number;
  shop: ReturnType<typeof shopFront>;
  facade: ReturnType<typeof facadeDetails>;
  roof: ReturnType<typeof roofAddition>;
}

export function placeBuildings(scene: AdaptedPaintedScene, heights: Heights): RoadsideBuilding[] {
  const buildings: RoadsideBuilding[] = [];
  for (const f of scene.features) {
    if (Math.abs(f.sideM) > RECAP_FEATURE_MAX_FROM_ROUTE_M) continue;
    const seed = Math.floor(hash2D(Math.round(f.lat * 1e6), Math.round(f.lng * 1e6)) * 2 ** 32);
    const rng = createRng(seed);
    const zone = zoneAt(scene, f.distM);
    const id = buildingId(f, zone, rng());
    if (!id) continue;
    const asset = getAsset(id)!;
    const { width, depth } = asset.footprintM;
    const p = sampleRouteAtDistance(scene.route, f.distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const sign = f.sideM < 0 ? -1 : 1;
    const yaw = Math.atan2(-sign * p.rx, -sign * p.rz) + (rng() - 0.5) * 0.14;
    let { x, z } = latLngToLocal(scene, f.lat, f.lng);
    // 有些點標在道路中心（例如陽明山 fixture）。只在會壓到路時，按原里程與側別退至路肩。
    const clearance = PAINTED_ROAD_HALF_WIDTH_M + depth / 2 + 1;
    if (heights.distToRouteSq(x, z) < clearance ** 2) {
      const offset = sign * Math.max(clearance, Math.abs(f.sideM));
      x = p.x + offset * p.rx;
      z = p.z + offset * p.rz;
      if (heights.distToRouteSq(x, z) < (clearance - 0.5) ** 2) continue;
    }
    const scaleY = f.heightM ? Math.min(1.5, Math.max(0.8, f.heightM / asset.heightM)) : 1;
    const building = footprint(buildings.length, x, z, yaw, width, depth, asset.heightM * scaleY);
    const baseY = heights.carvedAt(x, z);
    const roof = roofAddition(id, seed);
    const topY = baseY + Math.max(asset.heightM, roof ? roof.y + 2.4 : 0) * scaleY;
    const shop = shopFront(id, seed, zone === 'urban', (u, v) => {
      const px = x + u * Math.cos(yaw) + v * Math.sin(yaw);
      const pz = z - u * Math.sin(yaw) + v * Math.cos(yaw);
      return { distanceSq: heights.distToRouteSq(px, pz), y: heights.carvedAt(px, pz) - baseY };
    });
    buildings.push({ id, shop, feature: f, building, yaw, scaleY, seed, baseY, topY, roof, facade: facadeDetails(id, seed) });
  }
  // 同一棟可能有 POI 和房屋兩筆，保留專屬地標、商家，最後才是一般住宅。
  const priority = (b: RoadsideBuilding) => b.feature.assetId ? 0 :
    ['house', 'apartment', 'shed'].includes(b.feature.kind) ? 2 : 1;
  const result: RoadsideBuilding[] = [];
  for (const b of buildings.sort((a, b) => priority(a) - priority(b))) {
    if (!result.some(other => footprintsOverlap(b.building, other.building))) result.push(b);
  }
  return result;
}

/** 跨圖塊查詢：OSM 依中心分塊，判斷時必須掃過外框所及的每個圖塊。 */
export function indexBuildingConflicts(assets: RoadsideBuilding[], blocks: WorldBuilding[]) {
  const byTile = new Map<string, WorldBuilding[]>();
  const conflicts = new Set<number>();
  function visit(b: WorldBuilding, fn: (key: string) => void) {
    const lo = tileOf(b.minX, b.minZ);
    const hi = tileOf(b.maxX, b.maxZ);
    for (let i = lo.ix; i <= hi.ix; i++) {
      for (let j = lo.iz; j <= hi.iz; j++) fn(tileId(i, j));
    }
  }
  for (const { building } of assets) {
    visit(building, key => {
      const bucket = byTile.get(key) ?? [];
      bucket.push(building);
      byTile.set(key, bucket);
    });
  }
  if (byTile.size) {
    for (const b of blocks) visit(b, key => {
      if (byTile.get(key)?.some(a => footprintsOverlap(a, b))) conflicts.add(b.id);
    });
  }
  return conflicts;
}

const flocks = ['pigeon-flock', 'myna-flock'] as const;
const lowland = ['stray-cat', 'stray-dog', ...flocks] as const;
const mountain = ['formosan-macaque', 'red-bellied-squirrel', 'masked-palm-civet', ...flocks] as const;
type AnimalId = (typeof lowland | typeof mountain)[number];

export interface RoadsideAnimal {
  id: AnimalId;
  seed: number;
  distM: number;
  sideM: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
}

/** 鳥群要留整個盤旋半徑，地面動物另檢查追車與逃跑方向。 */
function clearanceM(id: AnimalId) {
  switch (id) {
    case 'pigeon-flock': return PIGEON_MAX_RADIUS_M + 1;
    case 'myna-flock': return MYNA_MAX_RADIUS_M + 1;
    case 'masked-palm-civet': return CIVET_MAX_RADIUS_M + 1;
    case 'red-bellied-squirrel': return SQUIRREL_WIRE_MAX_Z_M + 1;
    default: return 2;
  }
}

export function placeAnimals(scene: AdaptedPaintedScene, heights: Heights, buildings: RoadsideBuilding[]): RoadsideAnimal[] {
  const out: RoadsideAnimal[] = [];
  // 每個完整的 500 m 區間最多一次，位置與種類不受圖塊載入順序影響。
  for (let start = 0; start + 500 <= scene.totalRouteDistM; start += 500) {
    const rng = createRng(hash2D(start, 20261222) * 2 ** 32);
    const distM = start + 110 + rng() * 280;
    const zone = zoneAt(scene, distM);
    if (!zone || zone === 'coast') continue;
    const choices = zone === 'mountain' ? mountain : lowland;
    const id = choices[Math.floor(rng() * choices.length)]!;
    const seed = 1 + Math.floor(rng() * 1e6);
    const p = sampleRouteAtDistance(scene.route, distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const scale = id.endsWith('-flock') ? 1.25 : 2.35;
    const radius = clearanceM(id) * scale;
    const offset = PAINTED_ROAD_HALF_WIDTH_M + radius + 0.8 + rng();
    const first = rng() < 0.5 ? -1 : 1;
    for (const sign of [first, -first]) {
      const sideM = sign * offset;
      const x = p.x + p.rx * sideM;
      const z = p.z + p.rz * sideM;
      if (heights.distToRouteSq(x, z) < (PAINTED_ROAD_HALF_WIDTH_M + radius) ** 2) continue;
      if (buildings.some(({ building: b }) =>
        x >= b.minX - radius && x <= b.maxX + radius && z >= b.minZ - radius && z <= b.maxZ + radius)) continue;

      // 素材 -X 朝外、+Z 追車。左側貓與白鼻心轉半圈，狗仍沿行車方向跑。
      const yaw = p.yaw + (sign < 0 && id !== 'stray-dog' ? Math.PI : 0);
      const reach = id === 'stray-cat' ? CAT_MAX_ESCAPE_M : id === 'stray-dog' ? DOG_CHASE_MAX_M : 0;
      const angle = id === 'stray-cat' ? yaw - Math.PI / 2 : yaw;
      let clear = true;
      for (let d = 1; d <= Math.ceil(reach); d++) {
        const px = x + Math.sin(angle) * d;
        const pz = z + Math.cos(angle) * d;
        if (heights.distToRouteSq(px, pz) < (PAINTED_ROAD_HALF_WIDTH_M + radius) ** 2) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      out.push({ id, seed, distM, sideM, x, z, yaw, scale, y: heights.carvedAt(x, z) });
      break;
    }
  }
  return out;
}

/** 道路、圖塊、植被共用同一份擺位。把淨空範圍寫到跨界的每一格，查草叢時只看本格。 */
export function buildRoadsidePlan(scene: AdaptedPaintedScene) {
  const heights = makeCarvedHeightAt(makeHeightAt({
    near: scene.nearTerrain, mid: scene.midTerrain, far: scene.farTerrain,
  }), scene.route);
  const buildings = placeBuildings(scene, heights);
  const animals = placeAnimals(scene, heights, buildings);
  const clearings = new Map<string, Bbox[]>();
  const cell = 32;
  function clear(x: number, z: number, dx: number, dz: number) {
    const box = { minX: x - dx, maxX: x + dx, minZ: z - dz, maxZ: z + dz };
    const lo = tileOf(box.minX, box.minZ, cell);
    const hi = tileOf(box.maxX, box.maxZ, cell);
    for (let i = lo.ix; i <= hi.ix; i++) {
      for (let j = lo.iz; j <= hi.iz; j++) {
        const key = tileId(i, j);
        const list = clearings.get(key) ?? [];
        list.push(box);
        clearings.set(key, list);
      }
    }
  }
  for (const { building: b, shop, yaw } of buildings) {
    // 騎樓前保留出入口，避免高草遮住車輪。
    if (shop.scooters.length || shop.sign) clear(b.cx + 7 * Math.sin(yaw), b.cz + 7 * Math.cos(yaw), 5, 5);
    clear(b.cx, b.cz, (b.maxX - b.minX) / 2 + 3, (b.maxZ - b.minZ) / 2 + 3);
  }
  for (const a of animals) clear(a.x, a.z, 6, 6);
  function occupied(x: number, z: number) {
    const { ix, iz } = tileOf(x, z, cell);
    return clearings.get(tileId(ix, iz))?.some(b =>
      b.minX <= x && x <= b.maxX && b.minZ <= z && z <= b.maxZ) ?? false;
  }
  return { heights, buildings, animals, occupied };
}

export type RoadsidePlan = ReturnType<typeof buildRoadsidePlan>;

/** 只放大貓狗的造型，追車／逃跑仍以行為定義的公尺數貼地移動。 */
export function animalOrigin(
  a: RoadsideAnimal, frame: number, reactFrame: number | undefined, fps: number, heightAt: Heights['carvedAt'],
) {
  if (a.id !== 'stray-cat' && a.id !== 'stray-dog') return { x: a.x, y: a.y, z: a.z };
  const pose = a.id === 'stray-cat' ? catPose : dogPose;
  const [px, , pz] = pose(frame, reactFrame, fps, a.seed).position;
  const dx = px * Math.cos(a.yaw) + pz * Math.sin(a.yaw);
  const dz = pz * Math.cos(a.yaw) - px * Math.sin(a.yaw);
  return {
    x: a.x + dx * (1 - a.scale),
    z: a.z + dz * (1 - a.scale),
    y: heightAt(a.x + dx, a.z + dz),
  };
}
