/** 真實地圖的地面、建築與樹木，依鏡頭高度和追蹤點選取並快取圖塊。 */
import type { RecapMapLabel } from '@cgel/shared';
import {
  createChurchGeometry,
  createNeutralWorshipGeometry,
  createTempleGeometry,
  createTrafficSignalGeometries,
  indexTrafficSignals,
} from './streetFurniture.js';
import { isWorshipPlaceKind, type WorshipPlaceKind } from './streetPlaceLabels.js';
import { createPlaceMaterial, indexStreetPlaces, type StreetPlace } from './streetPlaces.js';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { MAP3D_TILE_SIZE_M, MAP3D_TILE_TEXTURE_PX } from '../map3d/constants.js';
import { buildTerrainTileMesh } from '../map3d/geometry.js';
import { buildMapWorldIndex, generateTileTrees, tileId, tileOf, tilesAround, type MapWorldIndex } from '../map3d/world.js';
import type { ToonWeather } from '../toon/types.js';
import { getWeatherPalette } from '../toon/weatherMath.js';
import { indexObstacles, placePowerLines, streetObstacles } from './powerLines.js';
import { PowerModels, prepareSpan } from './PowerModels.js';
import { AnimalModels, BuildingModels } from './RoadsideModels.js';
import { indexBuildingConflicts, type RoadsidePlan, type RoadsideAnimal, type RoadsideBuilding } from './roadsideAssets.js';
import type { PaintedTimeline } from './types.js';
import { buildPaintedBlock, createFacadeMaterial } from './paintedBuildings.js';
import type { Vec3 } from './buildingOcclusion.js';
import { indexStreetFrontage } from './streetFrontage.js';
import { indexRoadCutout } from './roadCutout.js';
import { drawPaintedTileTexture } from './paintedMapTexture.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import { buildPaintedDenseRoute } from './terrainMesh.js';

/** 地圖貼圖抬高（公尺）：在平整後的地形上，仍低於路面帶（路面 +0.44） */
const GROUND_LIFT_M = 0.3;
/** 地面貼圖亮度增益（Lambert 在這個場景的打光下約 0.4 倍） */
const GROUND_TEXTURE_GAIN = 1.6;
const FULL_TEXTURE_RADIUS_M = 650;
const TILE_CACHE_MAX = 40;
const MAX_TILES = 20;

interface TileEntry {
  group: THREE.Group;
  disposables: Array<{ dispose(): void }>;
  lastUsed: number;
  updateOcclusion?: (camPos: Vec3, subjectPos: Vec3 | null) => void;
}

/** 與近景地形相同的空氣霧（PaintedTerrain 的 fogT），讓遠處的地圖圖層淡進霧裡，不比地形更鮮豔 */
function applyPaintedFog(material: THREE.Material, fogColor: THREE.Color, cacheKey = 'painted-fog'): void {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    base.call(material, shader, renderer);
    shader.uniforms.uPaintedFog = { value: fogColor };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uPaintedFog;')
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        float pfD = length(vViewPosition);
        float pfT = 1.0 - exp(-max(0.0, pfD - 120.0) * 0.00055);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uPaintedFog, clamp(pfT * 0.82, 0.0, 0.85));`,
      );
  };
  material.customProgramCacheKey = () => cacheKey;
}

interface Resources {
  buildingMat: THREE.MeshToonMaterial;
  furnitureToonMat: THREE.MeshToonMaterial;
  signalLightMat: THREE.MeshBasicMaterial;
  placeMats: { convenience_store: THREE.SpriteMaterial };
  worshipGeos: Record<WorshipPlaceKind, THREE.BufferGeometry>;
  signalBodyGeo: THREE.BufferGeometry;
  signalLightGeo: THREE.BufferGeometry;
  treeMat: THREE.MeshToonMaterial;
  coneGeo: THREE.BufferGeometry;
  broadGeo: THREE.BufferGeometry;
  tiles: Map<string, TileEntry>;
}

function createResources(fogColor: THREE.Color): Resources {
  const buildingMat = createFacadeMaterial();
  const furnitureToonMat = new THREE.MeshToonMaterial({ vertexColors: true, color: '#ffffff' });
  const signalLightMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: '#ffffff' });
  const treeMat = new THREE.MeshToonMaterial({ color: '#ffffff' });
  applyPaintedFog(buildingMat, fogColor, 'painted-facade-fog');
  applyPaintedFog(furnitureToonMat, fogColor, 'painted-furniture-toon-fog');
  applyPaintedFog(treeMat, fogColor);
  const cone = new THREE.ConeGeometry(2.5, 10, 6, 1, false);
  cone.translate(0, 6.2, 0);
  const broad = new THREE.IcosahedronGeometry(3.6, 0);
  broad.scale(1, 0.95, 1);
  broad.translate(0, 6.4, 0);
  const placeMats = {
    convenience_store: createPlaceMaterial('convenience_store'),
  };
  const worshipGeos: Record<WorshipPlaceKind, THREE.BufferGeometry> = {
    temple: createTempleGeometry(),
    church: createChurchGeometry(),
    place_of_worship: createNeutralWorshipGeometry(),
  };
  const { bodyGeo: signalBodyGeo, lightGeo: signalLightGeo } = createTrafficSignalGeometries();
  return {
    placeMats,
    worshipGeos,
    signalBodyGeo,
    signalLightGeo,
    buildingMat,
    furnitureToonMat,
    signalLightMat,
    treeMat,
    coneGeo: cone,
    broadGeo: broad,
    tiles: new Map(),
  };
}

function indexStreets(
  world: MapWorldIndex,
  adapted: AdaptedPaintedScene,
  labels: readonly RecapMapLabel[],
  roadside: RoadsidePlan,
) {
  const step = 4;
  const road = indexRoadCutout(buildPaintedDenseRoute(adapted.route, step), adapted.zones, step);
  const { buildings, heights, occupied } = roadside;
  const conflicts = indexBuildingConflicts(buildings, world.buildings);
  for (const b of world.buildings) if (road.conflictsInMountain(b)) conflicts.add(b.id);
  const models = new Map<string, RoadsideBuilding[]>();
  for (const item of buildings) {
    const { ix, iz } = tileOf(item.building.cx, item.building.cz);
    const key = tileId(ix, iz);
    const group = models.get(key) ?? [];
    group.push(item);
    models.set(key, group);
  }
  const animals = new Map<string, RoadsideAnimal[]>();
  for (const item of roadside.animals) {
    const { ix, iz } = tileOf(item.x, item.z);
    const key = tileId(ix, iz);
    const group = animals.get(key) ?? [];
    group.push(item);
    animals.set(key, group);
  }
  const heightAt = heights.carvedAt;
  const places = indexStreetPlaces(world, adapted.features, labels, heightAt, conflicts, new Set(buildings.map(b => b.feature)));
  const power = new Map<string, ReturnType<typeof prepareSpan>[]>();
  if (adapted.zones.some(z => z.zone === 'urban' || z.zone === 'plain')) {
    const blocked = indexObstacles([
      ...streetObstacles(buildings, places.values()), ...world.buildings.filter(b => !conflicts.has(b.id)),
    ]);
    for (const span of placePowerLines(adapted, heights, blocked)) {
      const { ix, iz } = tileOf(span.a.x, span.a.z);
      const key = tileId(ix, iz);
      const list = power.get(key) ?? [];
      list.push(prepareSpan(span));
      power.set(key, list);
    }
  }
  return {
    pathFor: road.pathFor,
    conflicts,
    frontage: indexStreetFrontage(world.roads),
    places, models, animals, occupied, power,
    signals: indexTrafficSignals(world, adapted, adapted.streetFurniture, heightAt),
  };
}

function addInstancedLandmarks(
  group: THREE.Group,
  disposables: Array<{ dispose(): void }>,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  items: ReadonlyArray<{ x: number; y: number; z: number; rotY?: number }>,
  scale = 1,
): void {
  if (items.length === 0) return;
  const mesh = new THREE.InstancedMesh(geo, mat, items.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3(scale, scale, scale);
  const p = new THREE.Vector3();
  items.forEach((it, i) => {
    e.set(0, it.rotY ?? 0, 0);
    q.setFromEuler(e);
    p.set(it.x, it.y, it.z);
    m.compose(p, q, s);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
  disposables.push({ dispose: () => mesh.dispose() });
}

function buildTile(
  res: Resources,
  index: MapWorldIndex,
  streets: ReturnType<typeof indexStreets>,
  carvedAt: (x: number, z: number) => number,
  distToRouteSq: (x: number, z: number) => number,
  fogColor: THREE.Color,
  ix: number,
  iz: number,
  px: number,
): TileEntry {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const key = tileId(ix, iz);
  const worshipByKind: Record<WorshipPlaceKind, StreetPlace[]> = {
    temple: [],
    church: [],
    place_of_worship: [],
  };
  for (const p of streets.places.get(key) ?? []) {
    // indexStreetPlaces 已先合併 feature 和同名地圖標籤，避免再畫一次舊模型。
    if (p.modeled) continue;
    if (p.kind === 'convenience_store') {
      const pin = new THREE.Sprite(res.placeMats.convenience_store);
      pin.center.set(0.5, 0);
      pin.position.set(p.x, p.y + 0.65, p.z);
      pin.scale.setScalar(5.5);
      group.add(pin);
    } else if (isWorshipPlaceKind(p.kind)) {
      worshipByKind[p.kind].push(p);
    }
  }
  for (const kind of ['temple', 'church', 'place_of_worship'] as const) {
    addInstancedLandmarks(group, disposables, res.worshipGeos[kind], res.furnitureToonMat, worshipByKind[kind], 1.25);
  }
  const tileSignals = streets.signals.get(key) ?? [];
  if (tileSignals.length > 0) {
    addInstancedLandmarks(group, disposables, res.signalBodyGeo, res.furnitureToonMat, tileSignals);
    addInstancedLandmarks(group, disposables, res.signalLightGeo, res.signalLightMat, tileSignals);
  }
  const refs = index.tiles.get(key);
  if (!refs) return { group, disposables, lastUsed: 0 };

  // 地面貼圖：水、林、公園、農田、道路
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  if (drawPaintedTileTexture(canvas.getContext('2d')!, index, ix, iz, px)) {
    const terrain = buildTerrainTileMesh(ix, iz, (x, z) => carvedAt(x, z) + GROUND_LIFT_M);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(terrain.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(terrain.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(terrain.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(terrain.indices, 1));
    geo.computeBoundingSphere();
    const tex = new THREE.CanvasTexture(canvas);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = 8;
    const mat = new THREE.MeshLambertMaterial({
      map: tex,
      // 場景燈光偏暗（地形用自己的著色器補亮），貼圖要提亮才不會把奶油色的路與淺色農田壓成灰
      color: new THREE.Color(GROUND_TEXTURE_GAIN, GROUND_TEXTURE_GAIN, GROUND_TEXTURE_GAIN),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    applyPaintedFog(mat, fogColor);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 1;
    group.add(mesh);
    disposables.push(geo, tex, mat);
  }

  let updateOcclusion: ((camPos: Vec3, subjectPos: Vec3 | null) => void) | undefined;
  const buildings = refs.buildings.map((i) => index.buildings[i]!).filter(b => !streets.conflicts.has(b.id));
  if (buildings.length) {
    const block = buildPaintedBlock(buildings, carvedAt, res.buildingMat, streets.pathFor, streets.frontage);
    group.add(block.mesh);
    disposables.push(...block.disposables);
    updateOcclusion = block.updateOcclusion;
  }

  // 樹：綠地裡的手繪風小樹，避開路線
  const trees = generateTileTrees(index, ix, iz).filter((t) => distToRouteSq(t.x, t.z) > 7 * 7 && !streets.occupied(t.x, t.z));
  const make = (list: typeof trees, geometry: THREE.BufferGeometry, dark: readonly number[], light: readonly number[]) => {
    if (list.length === 0) return;
    const mesh = new THREE.InstancedMesh(geometry, res.treeMat, list.length);
    const colors = new Float32Array(list.length * 3);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    list.forEach((t, i) => {
      e.set(0, t.tint * 6.283, 0);
      q.setFromEuler(e);
      s.set(t.scale, t.scale * (0.9 + t.tint * 0.3), t.scale);
      p.set(t.x, carvedAt(t.x, t.z) - 0.3, t.z);
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      colors[i * 3] = (dark[0]! + (light[0]! - dark[0]!) * t.tint) / 255;
      colors[i * 3 + 1] = (dark[1]! + (light[1]! - dark[1]!) * t.tint) / 255;
      colors[i * 3 + 2] = (dark[2]! + (light[2]! - dark[2]!) * t.tint) / 255;
    });
    mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    disposables.push({ dispose: () => mesh.dispose() });
  };
  make(trees.filter((t) => t.kind === 0), res.coneGeo, [46, 120, 70], [92, 164, 92]);
  make(trees.filter((t) => t.kind === 1), res.broadGeo, [72, 146, 64], [136, 192, 88]);

  return { group, disposables, lastUsed: 0, updateOcclusion };
}

function pruneTiles(res: Resources, keep: Set<string>, maxEntries: number): void {
  if (res.tiles.size <= maxEntries) return;
  const candidates = [...res.tiles.entries()].filter(([k]) => !keep.has(k)).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [k, entry] of candidates) {
    if (res.tiles.size <= maxEntries) break;
    for (const d of entry.disposables) d.dispose();
    res.tiles.delete(k);
  }
}

export interface PaintedMapLayerProps {
  index: MapWorldIndex | null;
  roadside: RoadsidePlan;
  timeline: PaintedTimeline;
  fps: number;
  labels?: readonly RecapMapLabel[];
  adapted: AdaptedPaintedScene;
  weather: ToonWeather;
  frame: number;
  /** 鏡頭看著的點（局部座標）：圖塊與素材依它載入 */
  cameraTarget: readonly [number, number, number];
  cameraPosition: readonly [number, number, number];
  /** 被跟拍車手的世界座標（視線遮擋建物淡出／壓低用）；無車手或片頭未現身時為 null */
  subjectPosition?: readonly [number, number, number] | null;
}

export function PaintedMapLayer({
  index: mapIndex,
  roadside,
  timeline,
  fps,
  labels,
  adapted,
  weather,
  frame,
  cameraTarget,
  cameraPosition,
  subjectPosition = null,
}: PaintedMapLayerProps) {
  const index = useMemo(() => mapIndex ?? buildMapWorldIndex({
    buildings: [], areas: [], roads: [], truncated: false, attributions: [],
  }, adapted), [mapIndex, adapted]);
  const fogColor = useMemo(() => new THREE.Color(getWeatherPalette(weather).fogColor), [weather]);
  const { heights } = roadside;
  const streets = useMemo(() => indexStreets(index, adapted, labels ?? [], roadside), [index, adapted, labels, roadside]);
  const res = useMemo(() => createResources(fogColor), [fogColor, streets]);
  useEffect(
    () => () => {
      for (const e of res.tiles.values()) for (const d of e.disposables) d.dispose();
      res.tiles.clear();
      for (const mat of Object.values(res.placeMats)) {
        mat.map?.dispose();
        mat.dispose();
      }
      for (const geo of Object.values(res.worshipGeos)) geo.dispose();
      res.signalBodyGeo.dispose();
      res.signalLightGeo.dispose();
      res.buildingMat.dispose();
      res.furnitureToonMat.dispose();
      res.signalLightMat.dispose();
      res.treeMat.dispose();
      res.coneGeo.dispose();
      res.broadGeo.dispose();
    },
    [res],
  );

  const tx = cameraTarget[0];
  const tz = cameraTarget[2];
  const aboveGround = Math.max(30, cameraPosition[1] - heights.carvedAt(cameraPosition[0], cameraPosition[2]));
  const radius = Math.max(850, Math.min(1800, aboveGround * 3.2 + 520));
  const tiles = tilesAround(tx, tz, radius).slice(0, MAX_TILES);
  const keep = new Set<string>();
  const groups: THREE.Group[] = [];
  const buildings: RoadsideBuilding[] = [];
  const animals: RoadsideAnimal[] = [];
  const spans: ReturnType<typeof prepareSpan>[] = [];
  for (const t of tiles) {
    for (const span of streets.power.get(tileId(t.ix, t.iz)) ?? []) {
      if (Math.hypot(span.a.x - tx, span.a.z - tz) < 320) spans.push(span);
    }
    for (const item of streets.models.get(tileId(t.ix, t.iz)) ?? []) {
      if (Math.hypot(item.building.cx - tx, item.building.cz - tz) < FULL_TEXTURE_RADIUS_M) buildings.push(item);
    }
    for (const item of streets.animals.get(tileId(t.ix, t.iz)) ?? []) {
      if (Math.hypot(item.x - tx, item.z - tz) < 220) animals.push(item);
    }
    const cx = (t.ix + 0.5) * MAP3D_TILE_SIZE_M;
    const cz = (t.iz + 0.5) * MAP3D_TILE_SIZE_M;
    const near = Math.hypot(cx - tx, cz - tz) < FULL_TEXTURE_RADIUS_M + MAP3D_TILE_SIZE_M * 0.5;
    const px = near ? MAP3D_TILE_TEXTURE_PX : MAP3D_TILE_TEXTURE_PX / 2;
    const key = `${t.ix},${t.iz}@${px}`;
    keep.add(key);
    let entry = res.tiles.get(key);
    if (!entry) {
      entry = buildTile(res, index, streets, heights.carvedAt, heights.distToRouteSq, fogColor, t.ix, t.iz, px);
      res.tiles.set(key, entry);
    }
    entry.updateOcclusion?.(cameraPosition, subjectPosition);
    entry.lastUsed = frame;
    groups.push(entry.group);
  }
  pruneTiles(res, keep, TILE_CACHE_MAX);
  return (
    <>
      {groups.map((g) => <primitive key={g.uuid} object={g} />)}
      {spans.length > 0 && <PowerModels spans={spans} camera={cameraPosition} subject={subjectPosition} />}
      <AnimalModels heightAt={heights.carvedAt} animals={animals} timeline={timeline} frame={frame} />
      <BuildingModels buildings={buildings} camera={cameraPosition} subject={subjectPosition} frame={frame} fps={fps} />
    </>
  );
}
