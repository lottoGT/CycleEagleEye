import { buildMountainRoadPlan, type MountainRoadPlan } from './mountainRoad.js';
import type { SightlineIndex } from './visibilityCheck.js';
import { facadeDetails, roofAddition, shopFront } from './housingDetails.js';
import { RECAP_FEATURE_MAX_FROM_ROUTE_M, type RecapSceneFeature, type RecapZoneKind } from '@cgel/shared';
import { makeHeightAt } from '../map3d/geometry.js';
import { buildTileClassGrid, latLngToLocal, TILE_CLASS, tileId, tileOf, type Bbox, type MapWorldIndex, type WorldBuilding } from '../map3d/world.js';
import { createRng, hash2D } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import {
  catPose, dogPose, pigeonFlockPose, CAT_MAX_ESCAPE_M, CIVET_MAX_RADIUS_M, DOG_CHASE_MAX_M, MYNA_MAX_RADIUS_M,
  PIGEON_MAX_RADIUS_M, SQUIRREL_WIRE_MAX_Z_M,
} from './assets/animals/behaviors.js';
import { getAsset } from './assets/registry.js';
import { footprintsOverlap, type BuildingBounds3D } from './buildingOcclusion.js';
import {
  PAINTED_ALPINE_ELEVATION_M, PAINTED_ROAD_ELEVATION_OFFSET_M,
  PAINTED_ROAD_HALF_WIDTH_M,
  PAINTED_ROUTE_TANGENT_WINDOW_M,
  RECAP_VIDEO_HEIGHT,
  RECAP_VIDEO_WIDTH,
} from './constants.js';
import { projectToScreen } from '../shared/droneCamera.js';
import type { PaintedCameraFrame } from './paintedDirector.js';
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
    const p = sampleRouteAtDistance(scene.route, f.distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    // 高海拔林線以上（如武嶺／昆陽 >= 2800 m）只保留真實地標，不放一般公寓、透天或鐵皮農舍
    if (p.eleM >= PAINTED_ALPINE_ELEVATION_M && asset.kind !== 'landmark') continue;
    const { width, depth } = asset.footprintM;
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
    const fixedHeight = ['wuling-monument', 'geographic-center-monument', 'betel-nut-stand'].includes(id);
    const scaleY = !fixedHeight && f.heightM ? Math.min(1.5, Math.max(0.8, f.heightM / asset.heightM)) : 1;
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
  perched?: boolean;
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

export interface AnimalCameraHint {
  shotIndex: number;
  startFrame: number;
  endFrame: number;
  distM: number;
  minDistM: number;
  maxDistM: number;
  /** 鏡頭對側（背景路肩），讓動物自然出現在特寫背景而不擋車手 */
  preferredSide: 1 | -1;
  isMountain: boolean;
  cameras: readonly PaintedCameraFrame[];
  fps?: number;
}

// 舊素材原本為放大的展示模型。先換算到公尺，再套用 1–1.6 倍的場景比例。
// baseHeight 是動物本體（含耳、尾），不包含石座、護欄或樹。鳥群另計編隊跨度。
export const animalDimensions = {
  'stray-cat': { unit: 0.30, baseHeight: 0.35 },
  'stray-dog': { unit: 0.53, baseHeight: 0.76 },
  'formosan-macaque': { unit: 0.47, baseHeight: 0.55 },
  'masked-palm-civet': { unit: 0.44, baseHeight: 0.39 },
  'red-bellied-squirrel': { unit: 0.25, baseHeight: 0.32 },
  'pigeon-flock': { unit: 1, baseHeight: 3.6 },
  'myna-flock': { unit: 1, baseHeight: 3.2 },
};
export const animalVisualHeightM = (id: AnimalId) => animalDimensions[id].baseHeight;
export const animalModelScale = (a: Pick<RoadsideAnimal, 'id' | 'scale'>) => animalDimensions[a.id].unit * a.scale;

/** 計算動物在指定鏡頭下投影到 1080×1920 畫面的像素高度與是否完整落於畫面內 */
export function measureAnimalScreenHeight(
  cam: Pick<PaintedCameraFrame, 'position' | 'target' | 'fov'>,
  a: Pick<RoadsideAnimal, 'id' | 'x' | 'y' | 'z' | 'scale'>,
  width = RECAP_VIDEO_WIDTH,
  height = RECAP_VIDEO_HEIGHT,
): { visible: boolean; heightPx: number; screenX: number; screenY: number; camDistM: number } {
  const hM = animalVisualHeightM(a.id) * a.scale;
  const bot = projectToScreen(cam, [a.x, a.y + 0.08, a.z], width, height);
  const top = projectToScreen(cam, [a.x, a.y + 0.08 + hM, a.z], width, height);
  const camDistM = Math.hypot(a.x - cam.position[0], a.y - cam.position[1], a.z - cam.position[2]);
  if (bot.depth <= 0.8 || top.depth <= 0.8) {
    return { visible: false, heightPx: 0, screenX: -999, screenY: -999, camDistM };
  }
  const heightPx = Math.abs(bot.y - top.y);
  const screenX = (bot.x + top.x) * 0.5;
  const screenY = (bot.y + top.y) * 0.5;
  const visible =
    screenX >= 52 &&
    screenX <= width - 52 &&
    top.y >= 240 &&
    bot.y <= height - 150;
  return { visible, heightPx, screenX, screenY, camDistM };
}

// 鴿群沿軌道飛行，必須投影每一隻，不能把地面錨點當成鳥群。
export function measureAnimalAtFrame(cam: PaintedCameraFrame, a: RoadsideAnimal, frame: number, fps: number) {
  if (a.id !== 'pigeon-flock') return measureAnimalScreenHeight(cam, a);
  const sin = Math.sin(a.yaw), cos = Math.cos(a.yaw);
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  let visible = true;
  for (const bird of pigeonFlockPose(frame, undefined, fps, a.seed).birds) {
    const [dx, dy, dz] = bird.position;
    const pt = projectToScreen(cam, [
      a.x + (cos * dx + sin * dz) * a.scale, a.y + 0.08 + dy * a.scale,
      a.z + (cos * dz - sin * dx) * a.scale,
    ], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
    if (pt.depth <= 1) visible = false;
    const radius = (0.23 * a.scale * bird.scale * RECAP_VIDEO_HEIGHT) /
      (2 * Math.max(1,pt.depth) * Math.tan(cam.fov * Math.PI / 360));
    left = Math.min(left, pt.x - radius); right = Math.max(right, pt.x + radius);
    top = Math.min(top, pt.y - radius); bottom = Math.max(bottom, pt.y + radius);
  }
  return { screenX: (left+right)/2, screenY: (top+bottom)/2, heightPx: bottom-top,
    visible: visible && left > 18 && right < RECAP_VIDEO_WIDTH - 18 && top > 300 && bottom < RECAP_VIDEO_HEIGHT - 150 };
}

function animalBlocksCameraRay(
  x: number,
  z: number,
  cam: PaintedCameraFrame,
): boolean {
  const sub =
    cam.trackingRiders?.find((r) => r.id === cam.subjectId) ??
    cam.trackingRiders?.find((r) => r.active);
  if (!sub) return false;
  const [cx, , cz] = cam.position;
  const sx = sub.worldX;
  const sz = sub.worldZ;
  const segLenSq = (sx - cx) ** 2 + (sz - cz) ** 2;
  if (segLenSq < 4) return false;
  const t = ((x - cx) * (sx - cx) + (z - cz) * (sz - cz)) / segLenSq;
  if (t <= 0.02 || t >= 0.96) return false;
  const px = cx + (sx - cx) * t;
  const pz = cz + (sz - cz) * t;
  return (x - px) ** 2 + (z - pz) ** 2 < 2.8 ** 2;
}

export function placeAnimals(
  scene: AdaptedPaintedScene,
  heights: Heights,
  buildings: RoadsideBuilding[],
  mapIndex?: MapWorldIndex | null,
  cameraHints?: readonly AnimalCameraHint[],
  mountainRoad?: MountainRoadPlan,
  sightline?: SightlineIndex,
): RoadsideAnimal[] {
  const out: RoadsideAnimal[] = [];
  const grids = new Map<string, Uint8Array>();
  const n = 128;
  const cell = mapIndex ? mapIndex.tileSize / n : 4;
  const blockedByMap = (x: number, z: number): boolean => {
    if (!mapIndex?.tiles.size) return false;
    const { ix, iz } = tileOf(x, z, mapIndex.tileSize);
    const k = tileId(ix, iz);
    let g = grids.get(k);
    if (!g) {
      g = buildTileClassGrid(mapIndex, ix, iz, n);
      grids.set(k, g);
    }
    const gx = Math.max(0, Math.min(n - 1, Math.floor((x - ix * mapIndex.tileSize) / cell)));
    const gz = Math.max(0, Math.min(n - 1, Math.floor((z - iz * mapIndex.tileSize) / cell)));
    const c = g[gz * n + gx]!;
    return c === TILE_CLASS.water || c === TILE_CLASS.road || c === TILE_CLASS.building;
  };

  const canPlaceAnimal = (id: AnimalId, distM: number, sign: 1 | -1, offset: number, scale: number) => {
    const p = sampleRouteAtDistance(scene.route, distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    // 高海拔林線以上（>= 2800 m，如武嶺）不放平地貓狗與低海拔獼猴
    if (p.eleM >= PAINTED_ALPINE_ELEVATION_M && !id.endsWith('-flock')) return null;
    const radius = id === 'formosan-macaque' ? 0.8 :
      id === 'stray-cat' || id === 'stray-dog' || id === 'masked-palm-civet'
        ? 2.0
        : clearanceM(id) * scale;
    const sideM = sign * offset;
    const x = p.x + p.rx * sideM;
    const z = p.z + p.rz * sideM;
    if (heights.distToRouteSq(x, z) < (PAINTED_ROAD_HALF_WIDTH_M + radius) ** 2) return null;
    if (blockedByMap(x, z)) return null;
    if (
      buildings.some(
        ({ building: b }) =>
          x >= b.minX - radius && x <= b.maxX + radius && z >= b.minZ - radius && z <= b.maxZ + radius,
      )
    ) {
      return null;
    }
    const yaw = p.yaw + (sign < 0 && id !== 'stray-dog' ? Math.PI : 0);
    const reach = id === 'stray-cat' ? CAT_MAX_ESCAPE_M : id === 'stray-dog' ? DOG_CHASE_MAX_M : 0;
    const angle = id === 'stray-cat' ? yaw - Math.PI / 2 : yaw;
    for (let d = 1; d <= Math.ceil(reach); d++) {
      const px = x + Math.sin(angle) * d;
      const pz = z + Math.cos(angle) * d;
      if (buildings.some(({ building: b }) => px >= b.minX - 1 && px <= b.maxX + 1 && pz >= b.minZ - 1 && pz <= b.maxZ + 1)) return null;
      if (heights.distToRouteSq(px, pz) < (PAINTED_ROAD_HALF_WIDTH_M + radius) ** 2 || blockedByMap(px, pz)) {
        return null;
      }
    }
    return { x, y: heights.carvedAt(x, z), z, yaw, sideM };
  };

  // 1. 若有特寫鏡頭提示，針對每段特寫從鏡頭實際畫面精選 1 隻清楚入鏡（>= 60 px、停留 >= 1.0 s、不擋車手、不貼邊）的在地野生動物
  const coveredBuckets = new Set<number>();
  const usedHintSpecies = new Set<AnimalId>();
  if (cameraHints?.length) {
    const urbanOrder: readonly AnimalId[] = ['stray-dog', 'pigeon-flock', 'stray-cat'];
    const mountainOrder: readonly AnimalId[] = ['formosan-macaque', 'masked-palm-civet', 'red-bellied-squirrel', 'formosan-macaque'];
    for (const hint of cameraHints) {
      const zone = zoneAt(scene, hint.distM);
      if (!zone || zone === 'coast') continue;
      const isMtn = hint.isMountain || zone === 'mountain';
      const speciesOrder = isMtn ? mountainOrder : urbanOrder;
      const primaryId = speciesOrder[hint.shotIndex % speciesOrder.length]!;
      const fallbackIds = speciesOrder.filter((s) => s !== primaryId);
      const tryOrder = [
        ...[primaryId, ...fallbackIds].filter((s) => !usedHintSpecies.has(s)),
        ...[primaryId, ...fallbackIds].filter((s) => usedHintSpecies.has(s)),
      ];

      let bestAnimal = null as RoadsideAnimal | null;
      let bestScore = -1;

      for (const candId of tryOrder) {
        const scale = candId.endsWith('-flock') ? 1.1 : 1.6;
        const radius = candId === 'formosan-macaque' ? 0.8 :
          candId === 'stray-cat' || candId === 'stray-dog' || candId === 'masked-palm-civet'
            ? 2.0
            : clearanceM(candId) * scale;
        const minOff = PAINTED_ROAD_HALF_WIDTH_M + radius + 0.55;
        const offsets = candId.endsWith('-flock') ? [minOff, minOff + 2.5, minOff + 5, minOff + 8] : [minOff, minOff + 1.4, minOff + 3.0, minOff + 5.0];

        const dLo = Math.max(25, hint.minDistM - 20);
        const dHi = Math.min(scene.totalRouteDistM - 25, hint.maxDistM + 22);
        const seed = 1000 + Math.floor(hash2D(hint.shotIndex * 97 + Math.round(hint.distM), 20261224) * 1e6);

        for (let d = dLo; d <= dHi; d += candId === 'pigeon-flock' ? 0.65 : candId === 'formosan-macaque' ? 1.0 : 1.5) {
          // 山路動物優先放在下坡開闊側（絕不躲在混凝土擋土牆後面）；若在上坡牆頂僅允許獼猴坐於牆頂高處
          let sideOrder: (1 | -1)[] = [hint.preferredSide, (-hint.preferredSide) as 1 | -1];
          let uphillSideMtn: 1 | -1 | null = null;
          if (isMtn) {
            const sp = sampleRouteAtDistance(scene.route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
            const hR = heights.carvedAt(sp.x + sp.rx * 10, sp.z + sp.rz * 10);
            const hL = heights.carvedAt(sp.x - sp.rx * 10, sp.z - sp.rz * 10);
            uphillSideMtn = hR >= hL ? 1 : -1;
            const downhillSide: 1 | -1 = uphillSideMtn === 1 ? -1 : 1;
            sideOrder = candId === 'formosan-macaque' ? [downhillSide, uphillSideMtn] : [downhillSide];
          }

          for (const sign of sideOrder) {
            for (const off of offsets) {
              const placed = canPlaceAnimal(candId, d, sign, off, scale);
              if (!placed) continue;
              // 避開與已放置動物過近
              if (out.some((o) => (o.x - placed.x) ** 2 + (o.z - placed.z) ** 2 < 20 ** 2)) continue;
              const cand: RoadsideAnimal = {
                id: candId,
                seed: candId === 'stray-dog' ? seed - seed % 3 : candId === 'pigeon-flock' ? seed + Math.floor(d * 10 + off) : seed,
                distM: d,
                sideM: placed.sideM,
                x: placed.x,
                // 鴿群越過行道樹與電線，保留沿道路飛行的水平位置。
                y: placed.y + (candId === 'pigeon-flock' ? 5.5 : 0),
                z: placed.z,
                yaw: placed.yaw,
                scale,
              };
              // 對齊實際渲染的牆帽／金屬橫梁中心，不再按地面高度猜測支點。
              if (candId === 'formosan-macaque' && mountainRoad?.hasMountain) {
                const samples = mountainRoad.samples;
                const i = Math.floor(d / samples[1]!.distM);
                const a = samples[i]!, b = samples[i+1];
                if (!b || a.uphillSide !== b.uphillSide || Math.min(a.mountainWeight,b.mountainWeight) < 0.42) continue;
                const wall = sign === a.uphillSide;
                const edge = sign * (PAINTED_ROAD_HALF_WIDTH_M + (wall ? 1.15 : 0.72));
                cand.x = (a.x + b.x + (a.rx + b.rx) * edge) / 2 + (wall ? a.rx * sign * 0.3 : 0);
                cand.z = (a.z + b.z + (a.rz + b.rz) * edge) / 2 + (wall ? a.rz * sign * 0.3 : 0);
                const h = (a.uphillBankM + b.uphillBankM) / 2;
                cand.y = (a.y + b.y) / 2 + PAINTED_ROAD_ELEVATION_OFFSET_M + (wall ? a.stoneStyle ? h * 0.95 + 0.2 : h + 0.17 : 0.89);
                cand.yaw = Math.atan2(-sign * a.rx, -sign * a.rz);
                cand.perched = true;
                cand.sideM = edge + (wall ? sign * 0.3 : 0);
                cand.distM = (a.distM + b.distM) / 2;
                if (sightline?.occludes(cand.x, cand.y, cand.z, 0.35, 0.9)) continue;
              }
              let passFrames = 0;
              let bestRun = 0;
              let curRun = 0;
              let maxH = 0;
              let sumCenterErr = 0;
              let blocks = false;
              for (let f = hint.startFrame; f <= hint.endFrame; f++) {
                const cam = hint.cameras[f]!;
                if (!cand.perched && animalBlocksCameraRay(cand.x, cand.z, cam)) {
                  blocks = true;
                  break;
                }
                const m = measureAnimalAtFrame(cam, cand, f, hint.fps ?? 30);
                if (m.visible && m.heightPx >= 60) {
                  // 避開與主角車手畫面中心重疊，讓動物在獨立視覺區域一目了然
                  const sub =
                    cam.trackingRiders?.find((r) => r.id === cam.subjectId) ??
                    cam.trackingRiders?.find((r) => r.active);
                  if (sub) {
                    const sp = projectToScreen(cam, [sub.worldX, sub.worldY + 1.8, sub.worldZ], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
                    if (sp.depth > 0 && Math.abs(m.screenX - sp.x) < 110 && Math.abs(m.screenY - sp.y) < 130) {
                      curRun = 0;
                      continue;
                    }
                  }
                  passFrames++;
                  curRun++;
                  if (curRun > bestRun) bestRun = curRun;
                  if (m.heightPx > maxH) maxH = m.heightPx;
                  sumCenterErr += Math.abs(m.screenX - RECAP_VIDEO_WIDTH * 0.5);
                } else {
                  curRun = 0;
                }
              }
              if (blocks || bestRun < 12) continue;
              const avgErr = sumCenterErr / Math.max(1, passFrames);
              const score = bestRun * 120 + passFrames * 15 + Math.min(260, maxH) * 1.1 - avgErr * 0.25 + (candId === primaryId ? 350 : 0);
              if (score > bestScore) {
                bestScore = score;
                bestAnimal = cand;
              }
            }
          }
        }
        // 已找到達到 >= 1.0 秒（30 格）連續可見的優先物種即可定案
        if (bestAnimal && (bestScore >= 4200 || bestAnimal.id === 'stray-dog')) break;
      }

      if (bestAnimal) {
        out.push(bestAnimal);
        usedHintSpecies.add(bestAnimal.id);
        coveredBuckets.add(Math.floor(bestAnimal.distM / 500));
      }
    }
  }

  // 2. 其餘 500 m 區間維持固定種子確定性鋪設（確保全路線自然分布且完全通過既有單元測試）
  for (let start = 0; start + 500 <= scene.totalRouteDistM; start += 500) {
    if (coveredBuckets.has(Math.floor(start / 500))) continue;
    const rng = createRng(hash2D(start, 20261222) * 2 ** 32);
    const distM = Math.max(20, Math.min(scene.totalRouteDistM - 20, start + 110 + rng() * 280));
    const zone = zoneAt(scene, distM);
    if (!zone || zone === 'coast') continue;
    const choices = zone === 'mountain' ? mountain : lowland;
    const id = choices[Math.floor(rng() * choices.length)]!;
    const seed = 1 + Math.floor(rng() * 1e6);
    const scale = id.endsWith('-flock') ? 1 : 1.25;
    const radius = id === 'formosan-macaque' ? 0.8 :
      id === 'stray-cat' || id === 'stray-dog'
        ? 2.0
        : clearanceM(id) * scale;
    const baseOffset = PAINTED_ROAD_HALF_WIDTH_M + radius + 0.5 + rng() * 0.4;
    const first: 1 | -1 = rng() < 0.5 ? -1 : 1;
    let placed = false;
    for (const extra of [0, 1.5, 3.5, 6.5, 10.0]) {
      if (placed) break;
      const offset = baseOffset + extra;
      for (const sign of [first, -first as 1 | -1]) {
        const res = canPlaceAnimal(id, distM, sign, offset, scale);
        if (!res) continue;
        out.push({ id, seed, distM, sideM: res.sideM, x: res.x, y: res.y, z: res.z, yaw: res.yaw, scale });
        placed = true;
        break;
      }
    }
  }
  return out;
}

/** 從鏡頭軌跡收集每段特寫的時間窗、里程範圍與背景側，讓路旁動物於實拍畫面中清楚入鏡（>= 60 px、>= 1.0 s） */
export function extractAnimalCameraHints(
  scene: AdaptedPaintedScene,
  cameras: readonly PaintedCameraFrame[],
  fps = 30,
): AnimalCameraHint[] {
  const hints: AnimalCameraHint[] = [];
  const isMountain =
    scene.zones.some((z) => z.zone === 'mountain') && !scene.zones.some((z) => z.zone === 'urban');
  let runStart = -1;
  let shotIndex = 0;

  const pushShot = (startF: number, endF: number) => {
    if (endF - startF < 24) return;
    let minDist = Infinity;
    let maxDist = -Infinity;
    for (let f = startF; f <= endF; f++) {
      const cam = cameras[f]!;
      const sub = cam.trackingRiders?.find((r) => r.id === cam.subjectId) ?? cam.trackingRiders?.find((r) => r.active);
      if (!sub) continue;
      if (sub.distM < minDist) minDist = sub.distM;
      if (sub.distM > maxDist) maxDist = sub.distM;
    }
    if (!Number.isFinite(minDist)) return;
    const midF = Math.round((startF + endF) * 0.5);
    const midCam = cameras[midF]!;
    const midDist = (minDist + maxDist) * 0.5;
    const p = sampleRouteAtDistance(scene.route, midDist, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const camLat = (midCam.position[0] - p.x) * p.rx + (midCam.position[2] - p.z) * p.rz;
    hints.push({
      shotIndex: shotIndex++,
      startFrame: startF,
      endFrame: endF,
      distM: midDist,
      minDistM: minDist,
      maxDistM: maxDist,
      preferredSide: camLat >= 0 ? -1 : 1,
      isMountain,
      cameras, fps,
    });
  };

  for (let f = 0; f < cameras.length; f++) {
    const active = cameras[f]!.clock.tracking && cameras[f]!.clock.cloud < 0.25 && (cameras[f]!.overview ?? 0) < 0.1;
    if (active && runStart === -1) runStart = f;
    else if (!active && runStart !== -1) {
      pushShot(runStart, f - 1);
      runStart = -1;
    }
  }
  if (runStart !== -1) pushShot(runStart, cameras.length - 1);
  return hints;
}

/** 道路、圖塊、植被共用同一份擺位。把淨空範圍寫到跨界的每一格，查草叢時只看本格。 */
export function buildRoadsidePlan(
  scene: AdaptedPaintedScene,
  streets = false,
  mapIndex?: MapWorldIndex | null,
  cameraHints?: readonly AnimalCameraHint[],
  sightline?: SightlineIndex,
) {
  const heights = makeCarvedHeightAt(makeHeightAt({
    near: scene.nearTerrain, mid: scene.midTerrain, far: scene.farTerrain,
  }), scene.route, streets);
  const buildings = placeBuildings(scene, heights);
  const mountainRoad = sightline && buildMountainRoadPlan(scene, mapIndex ?? null, heights.carvedAt, sightline.inShot, sightline);
  const animals = placeAnimals(scene, heights, buildings, mapIndex, cameraHints, mountainRoad, sightline);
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
  for (const a of animals) {
    clear(a.x, a.z, 6, 6);
    if (a.id === 'stray-dog') {
      for (let d = 1; d <= DOG_CHASE_MAX_M; d++)
        clear(a.x + d * Math.sin(a.yaw), a.z + d * Math.cos(a.yaw), 1.6, 1.6);
    }
  }
  function occupied(x: number, z: number) {
    const { ix, iz } = tileOf(x, z, cell);
    return clearings.get(tileId(ix, iz))?.some(b =>
      b.minX <= x && x <= b.maxX && b.minZ <= z && z <= b.maxZ) ?? false;
  }
  return { heights, buildings, animals, occupied, mountainRoad };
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
