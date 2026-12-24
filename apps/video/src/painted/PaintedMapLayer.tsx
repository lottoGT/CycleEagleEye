/** 真實地圖的地面、建築與樹木，依鏡頭高度和追蹤點選取並快取圖塊。 */
import type { RecapMapLabel } from '@cgel/shared';
import {
  mergeColoredParts,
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
import { buildMapWorldIndex, tileId, tileOf, tilesAround, type MapWorldIndex } from '../map3d/world.js';
import {
  PAINTED_FULL_TEXTURE_RADIUS_M,
  paintedTileLimit,
  selectPaintedTileTrees,
  type SightlineIndex,
} from './visibilityCheck.js';
import type { ToonWeather } from '../toon/types.js';
import { getLowpolyWeatherLighting } from './lowpolyLighting.js';
import { filterPowerSpansForScene, indexObstacles, placePowerLines, streetObstacles } from './powerLines.js';
import { PowerModels, prepareSpan } from './PowerModels.js';
import { PAINTED_ALPINE_ELEVATION_M } from './constants.js';
import { AnimalModels, BuildingModels } from './RoadsideModels.js';
import { indexBuildingConflicts, type RoadsidePlan, type RoadsideAnimal, type RoadsideBuilding } from './roadsideAssets.js';
import type { PaintedTimeline } from './types.js';
import { buildPaintedBlock, createFacadeMaterial } from './paintedBuildings.js';
import type { Vec3 } from './buildingOcclusion.js';
import { indexStreetFrontage } from './streetFrontage.js';
import { indexRoadCutout } from './roadCutout.js';
import { drawPaintedTileTexture } from './paintedMapTexture.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import {
  createShadeTreeParts,
  createVergeLamp,
  shadeTreeCanopyColor,
  type vergePlan,
} from './verge.js';
import {
  createBenchGeo,
  createCompactCarGeo,
  createParkedBikesGeo,
  createParkedScooterRowGeo,
  createPlanterShrubGeo,
  createTaxiGeo,
  planLowpolyStreetProps,
  type LowpolyPropKind,
  type LowpolyPropPlacement,
} from './lowpolyProps.js';
import { buildPaintedDenseRoute, paintedTileGroundLiftM } from './terrainMesh.js';
import { sampleTerrainHeight } from '../toon/routeMath.js';
import { gridHasSea, PAINTED_SEA_LEVEL_M, sampleRawTerrainSlope } from './terrainStyle.js';

/** 地圖貼圖抬高（公尺）：在平整後的地形上，仍低於路面帶（路面 +0.44） */
const GROUND_LIFT_M = 0.3;
/** 地面貼圖亮度增益（新打光下維持接近原始色彩並自然承接真實陰影） */
const GROUND_TEXTURE_GAIN = 1.02;
const FULL_TEXTURE_RADIUS_M = PAINTED_FULL_TEXTURE_RADIUS_M;

interface TileEntry {
  ground?: THREE.MeshLambertMaterial;
  group: THREE.Group;
  treeMeshes: THREE.InstancedMesh[];
  disposables: Array<{ dispose(): void }>;
  lastUsed: number;
  updateOcclusion?: (camPos: Vec3, subjectPos: Vec3 | null) => void;
}

/** 與近景地形相同的空氣霧（PaintedTerrain 的 fogT），讓遠處的地圖圖層淡進霧裡，不比地形更鮮豔 */
function applyPaintedFog(material: THREE.Material, fogColor: THREE.Color, cacheKey: string, overview: THREE.Uniform<number>): void {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    base.call(material, shader, renderer);
    shader.uniforms.uOverviewFog = overview;
    shader.uniforms.uPaintedFog = { value: fogColor };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uPaintedFog; uniform float uOverviewFog;')
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        float pfD = length(vViewPosition);
        float pfT = 1.0 - exp(-max(0.0, pfD - 120.0) * 0.00055);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uPaintedFog, clamp(pfT * 0.82, 0.0, 0.85) * (1.0 - 0.95 * uOverviewFog));`,
      );
  };
  material.customProgramCacheKey = () => cacheKey;
}

interface Resources {
  overview: THREE.Uniform<number>;
  fogSuppress: THREE.Uniform<number>;
  vergeMat: THREE.MeshLambertMaterial;
  lamp: THREE.BufferGeometry;
  shadeBase: THREE.BufferGeometry;
  shadeCanopy: THREE.BufferGeometry;
  buildingMat: THREE.MeshLambertMaterial;
  furnitureToonMat: THREE.MeshLambertMaterial;
  signalLightMat: THREE.MeshBasicMaterial;
  placeMats: { convenience_store: THREE.SpriteMaterial };
  worshipGeos: Record<WorshipPlaceKind, THREE.BufferGeometry>;
  signalBodyGeo: THREE.BufferGeometry;
  signalLightGeo: THREE.BufferGeometry;
  treeMat: THREE.MeshLambertMaterial;
  coneTrunkGeo: THREE.BufferGeometry;
  coneCanopyGeo: THREE.BufferGeometry;
  broadTrunkGeo: THREE.BufferGeometry;
  broadCanopyGeo: THREE.BufferGeometry;
  propGeos: Record<LowpolyPropKind, THREE.BufferGeometry>;
  tiles: Map<string, TileEntry>;
}

function createResources(fogColor: THREE.Color): Resources {
  const overview = new THREE.Uniform(0);
  const fogSuppress = new THREE.Uniform(0);
  const buildingMat = createFacadeMaterial(overview);
  const furnitureToonMat = new THREE.MeshLambertMaterial({ vertexColors: true, color: '#ffffff' });
  const signalLightMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: '#ffffff' });
  const vergeMat = new THREE.MeshLambertMaterial({ vertexColors: true, color: '#ffffff' });
  applyPaintedFog(vergeMat, fogColor, 'painted-verge', fogSuppress);
  // 平滑大塊圓潤葉團材質（保留球團輪廓、去除過碎三角切面，明暗過渡柔順）
  const treeMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: false });
  applyPaintedFog(buildingMat, fogColor, 'painted-facade-fog', fogSuppress);
  applyPaintedFog(furnitureToonMat, fogColor, 'painted-furniture-toon-fog', fogSuppress);
  applyPaintedFog(treeMat, fogColor, 'painted-foliage', fogSuppress);

  const shadeParts = createShadeTreeParts();
  // 山林與公園多團圓潤樹叢＋低矮灌木叢（對齊 target-climb.png：橫向蓬鬆多球團、避免直立蛋形）
  const coneTrunkGeo = mergeColoredParts([
    { geo: new THREE.CylinderGeometry(0.26, 0.44, 3.2, 6), color: '#5d3d2e', position: [0, 1.6, 0] },
  ]);
  const coneCanopyGeo = mergeColoredParts([
    // 橫向展開的多團圓樹冠（四顆錯落蓬鬆葉球，寬度大於高度）
    { geo: new THREE.SphereGeometry(2.55, 8, 6), color: '#dbe5d6', position: [0.0, 4.35, 0.0], scale: [1.18, 0.78, 1.12] },
    { geo: new THREE.SphereGeometry(2.15, 8, 6), color: '#eef5e9', position: [1.85, 3.95, 0.75], scale: [1.12, 0.76, 1.05] },
    { geo: new THREE.SphereGeometry(2.20, 8, 6), color: '#cedbd0', position: [-1.75, 3.75, -0.68], scale: [1.10, 0.74, 1.08] },
    { geo: new THREE.SphereGeometry(1.90, 8, 6), color: '#ffffff', position: [0.35, 5.55, -0.25], scale: [1.15, 0.72, 1.05] },
    { geo: new THREE.SphereGeometry(1.65, 7, 5), color: '#e6efe2', position: [-0.55, 4.10, 1.65], scale: [1.08, 0.72, 1.02] },
  ]);
  const broadTrunkGeo = mergeColoredParts([
    { geo: new THREE.CylinderGeometry(0.22, 0.36, 1.8, 6), color: '#5d3d2e', position: [0, 0.9, 0] },
  ]);
  const broadCanopyGeo = mergeColoredParts([
    // 低中層成片圓團灌木樹叢（低重心寬幅多團，與高樹交錯形成自然山坡層次）
    { geo: new THREE.SphereGeometry(2.45, 8, 6), color: '#e1eae0', position: [0.0, 2.35, 0.0], scale: [1.22, 0.68, 1.16] },
    { geo: new THREE.SphereGeometry(1.95, 7, 5), color: '#f3f8ee', position: [1.75, 2.15, 0.60], scale: [1.15, 0.66, 1.08] },
    { geo: new THREE.SphereGeometry(2.05, 7, 5), color: '#cfdcd0', position: [-1.65, 1.95, -0.55], scale: [1.12, 0.65, 1.12] },
    { geo: new THREE.SphereGeometry(1.65, 7, 5), color: '#ffffff', position: [0.15, 3.45, 0.32], scale: [1.10, 0.68, 1.04] },
  ]);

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
    overview,
    fogSuppress,
    vergeMat,
    lamp: createVergeLamp(),
    shadeBase: shadeParts.baseGeo,
    shadeCanopy: shadeParts.canopyGeo,
    placeMats,
    worshipGeos,
    signalBodyGeo,
    signalLightGeo,
    buildingMat,
    furnitureToonMat,
    signalLightMat,
    treeMat,
    coneTrunkGeo,
    coneCanopyGeo,
    broadTrunkGeo,
    broadCanopyGeo,
    propGeos: {
      planter: createPlanterShrubGeo(),
      bench: createBenchGeo(),
      bike_rack: createParkedBikesGeo(),
      scooter_row: createParkedScooterRowGeo(),
      taxi: createTaxiGeo(),
      car: createCompactCarGeo(),
    },
    tiles: new Map(),
  };
}

function indexStreets(
  world: MapWorldIndex,
  adapted: AdaptedPaintedScene,
  labels: readonly RecapMapLabel[],
  roadside: RoadsidePlan,
  verge: PaintedMapLayerProps['verge'],
  streetProps: Map<string, LowpolyPropPlacement[]>,
  inShot?: (x: number, z: number) => boolean,
  clearForMountainSky?: (x: number, z: number) => boolean,
  sightline?: SightlineIndex,
  mountainWeightAtDist?: (distM: number) => number,
) {
  const step = 4;
  const road = indexRoadCutout(buildPaintedDenseRoute(adapted.route, step), adapted.zones, step);
  const { buildings, heights, occupied } = roadside;
  const conflicts = indexBuildingConflicts(buildings, world.buildings);
  for (const b of world.buildings) {
    if (road.conflictsInMountain(b)) conflicts.add(b.id);
    // 高海拔林線以上（>= 2800 m，例如武嶺／昆陽）不放一般 OSM 公寓／房舍
    if (adapted.originEleM + heights.carvedAt(b.cx, b.cz) >= PAINTED_ALPINE_ELEVATION_M) {
      conflicts.add(b.id);
    }
  }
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
    // 動物絕不擋在鏡頭與車手之間（保留路旁可見度，不遮擋主角）
    if (!item.perched && sightline?.occludes(item.x, item.y, item.z, 1.4, 2.2)) continue;
    const { ix, iz } = tileOf(item.x, item.z);
    const key = tileId(ix, iz);
    const group = animals.get(key) ?? [];
    group.push(item);
    animals.set(key, group);
  }
  const heightAt = heights.carvedAt;
  const places = indexStreetPlaces(world, adapted.features, labels, heightAt, conflicts, new Set(buildings.map(b => b.feature)), heights.distToRouteSq);
  const power = new Map<string, ReturnType<typeof prepareSpan>[]>();
  if (adapted.zones.some(z => z.zone === 'urban' || z.zone === 'plain')) {
    const blocked = indexObstacles([
      ...streetObstacles(buildings, places.values()), ...world.buildings.filter(b => !conflicts.has(b.id)),
    ]);
    const filteredSpans = filterPowerSpansForScene(
      placePowerLines(adapted, heights, (a, b, pad) => occupied(a.x, a.z) || occupied(b.x, b.z) || blocked(a, b, pad)),
      mountainWeightAtDist,
      sightline,
    );
    for (const span of filteredSpans) {
      const { ix, iz } = tileOf(span.a.x, span.a.z);
      const key = tileId(ix, iz);
      const list = power.get(key) ?? [];
      list.push(prepareSpan(span));
      power.set(key, list);
    }
  }
  return {
    originEleM: adapted.originEleM,
    slopeAt: adapted.isFallbackTerrain
      ? undefined
      : (x: number, z: number) => sampleRawTerrainSlope(adapted.nearTerrain, x, z),
    isSeaAt: gridHasSea(adapted.nearTerrain, adapted.originEleM, adapted.isFallbackTerrain)
      ? (x: number, z: number) => sampleTerrainHeight(adapted.nearTerrain, x, z) + adapted.originEleM <= PAINTED_SEA_LEVEL_M
      : undefined,
    verge, inShot, clearForMountainSky, sightline, pathFor: road.pathFor,
    conflicts,
    frontage: indexStreetFrontage(world.roads),
    places, models, animals, occupied, power,
    signals: indexTrafficSignals(world, adapted, adapted.streetFurniture, heightAt),
    streetProps,
  };
}

function addInstancedLandmarks(
  group: THREE.Group,
  disposables: Array<{ dispose(): void }>,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  items: ReadonlyArray<{ x: number; y: number; z: number; rotY?: number; scale?: number; warmth?: number }>,
  scale = 1,
  opts?: { tintCanopy?: boolean; castShadow?: boolean; receiveShadow?: boolean },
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
    s.setScalar(scale * (it.scale ?? 1));
    if (opts?.tintCanopy && it.warmth !== undefined) {
      mesh.setColorAt(i, shadeTreeCanopyColor(it.warmth));
    }
    m.compose(p, q, s);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = opts?.castShadow ?? true;
  mesh.receiveShadow = opts?.receiveShadow ?? true;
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
  const verge = streets.verge?.items.get(key);
  if (verge) {
    const shades = verge.filter(v => v.kind === 'shade');
    const lamps = verge.filter(v => v.kind === 'lamp');
    addInstancedLandmarks(group, disposables, res.shadeBase, res.vergeMat, shades, 1, { castShadow: true, receiveShadow: true });
    addInstancedLandmarks(group, disposables, res.shadeCanopy, res.treeMat, shades, 1, { tintCanopy: true, castShadow: true, receiveShadow: true });
    addInstancedLandmarks(group, disposables, res.lamp, res.vergeMat, lamps, 1, { castShadow: true, receiveShadow: true });
  }
  const tileProps = streets.streetProps.get(key);
  if (tileProps?.length) {
    for (const kind of ['planter', 'bench', 'bike_rack', 'scooter_row', 'taxi', 'car'] as const) {
      addInstancedLandmarks(
        group,
        disposables,
        res.propGeos[kind],
        res.vergeMat,
        tileProps.filter((p) => p.kind === kind),
        1,
        { castShadow: true, receiveShadow: true },
      );
    }
  }
  const tileSignals = streets.signals.get(key) ?? [];
  if (tileSignals.length > 0) {
    addInstancedLandmarks(group, disposables, res.signalBodyGeo, res.furnitureToonMat, tileSignals);
    addInstancedLandmarks(group, disposables, res.signalLightGeo, res.signalLightMat, tileSignals, 1, { castShadow: false, receiveShadow: false });
  }
  const refs = index.tiles.get(key);
  if (!refs) return { group, treeMeshes: [], disposables, lastUsed: 0 };

  // 地面貼圖：水、林、公園、農田、道路
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  let ground: THREE.MeshLambertMaterial | undefined;
  // Chromium's CPU canvas gives smoother sub-pixel coverage on diagonal verges.
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  if (px && drawPaintedTileTexture(ctx, index, ix, iz, px, { slopeAt: streets.slopeAt, isSeaAt: streets.isSeaAt })) {
    // 近景細化至 96 格（約 5.3 m）避免山路急彎深灰圖塊刺穿路面；遠景圖塊（> 876 m）用 24 格大幅降低 GPU 頂點上傳負荷
    const meshSegs = px >= MAP3D_TILE_TEXTURE_PX ? 96 : 24;
    const terrain = buildTerrainTileMesh(
      ix,
      iz,
      (x, z) => carvedAt(x, z) + paintedTileGroundLiftM(distToRouteSq(x, z), GROUND_LIFT_M),
      meshSegs,
    );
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
    tex.anisotropy = 4;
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
    ground = mat;
    applyPaintedFog(mat, fogColor, 'painted-fog', res.fogSuppress);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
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

  // 森林與公園自然綠樹色盤（山林綠地維持飽滿深淺自然綠，不混入市區觀賞紅／粉樹）
  const forestCanopyColor = (tint: number) => {
    if (tint > 0.78) return new THREE.Color('#78bd4f');
    if (tint > 0.52) return new THREE.Color('#5da644');
    if (tint > 0.25) return new THREE.Color('#478b3d');
    return new THREE.Color('#357337');
  };
  const isNearTile = px >= MAP3D_TILE_TEXTURE_PX;
  const trees = selectPaintedTileTrees(index, ix, iz, carvedAt, distToRouteSq, isNearTile, {
    occupied: streets.occupied,
    sightline: streets.sightline,
    inShot: streets.inShot,
    clearForMountainSky: streets.clearForMountainSky,
    clearForVergeTree: streets.verge?.clearForTree,
    originEleM: streets.originEleM,
  });
  const treeMeshes: THREE.InstancedMesh[] = [];
  const make = (list: typeof trees, trunkGeo: THREE.BufferGeometry, canopyGeo: THREE.BufferGeometry) => {
    if (list.length === 0) return;
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, res.vergeMat, list.length);
    const canopyMesh = new THREE.InstancedMesh(canopyGeo, res.treeMat, list.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    list.forEach((t, i) => {
      e.set(0, t.tint * 6.283, 0);
      q.setFromEuler(e);
      s.set(t.wScale, t.hScale, t.wScale);
      p.set(t.x, t.y, t.z);
      m.compose(p, q, s);
      trunkMesh.setMatrixAt(i, m);
      canopyMesh.setMatrixAt(i, m);
      canopyMesh.setColorAt(i, forestCanopyColor(t.tint));
    });
    trunkMesh.instanceMatrix.needsUpdate = true;
    canopyMesh.instanceMatrix.needsUpdate = true;
    if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
    trunkMesh.castShadow = isNearTile;
    trunkMesh.receiveShadow = true;
    canopyMesh.castShadow = isNearTile;
    canopyMesh.receiveShadow = true;
    trunkMesh.computeBoundingSphere();
    canopyMesh.computeBoundingSphere();
    group.add(trunkMesh, canopyMesh);
    treeMeshes.push(trunkMesh, canopyMesh);
    disposables.push({ dispose: () => { trunkMesh.dispose(); canopyMesh.dispose(); } });
  };
  make(trees.filter((t) => t.kind === 0), res.coneTrunkGeo, res.coneCanopyGeo);
  make(trees.filter((t) => t.kind === 1), res.broadTrunkGeo, res.broadCanopyGeo);

  return { group, ground, treeMeshes, disposables, lastUsed: 0, updateOcclusion };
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
  overviewMix?: number;
  overviewPalette: number;
  fogSuppress?: number;
  index: MapWorldIndex | null;
  verge: ReturnType<typeof vergePlan> | null;
  inShot?: (x: number, z: number) => boolean;
  sightline?: SightlineIndex;
  clearForMountainSky?: (x: number, z: number) => boolean;
  mountainWeightAtDist?: (distM: number) => number;
  streetProps?: Map<string, LowpolyPropPlacement[]>;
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
  overviewMix = 0,
  overviewPalette,
  fogSuppress = overviewPalette,
  index: mapIndex,
  verge,
  inShot,
  sightline,
  clearForMountainSky,
  mountainWeightAtDist,
  streetProps,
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
  // 台灣當地時間，獨立於渲染主機時區。
  const hour = new Date(timeline.activityTimeAtVideoMs(frame * 1000 / fps) + 8 * 3600000).getUTCHours();
  const fogColor = useMemo(() => new THREE.Color(getLowpolyWeatherLighting(weather).fogColor), [weather]);
  const { heights } = roadside;
  const emptyProps = useMemo(() => new Map<string, LowpolyPropPlacement[]>(), []);
  const streets = useMemo(
    () =>
      indexStreets(
        index,
        adapted,
        labels ?? [],
        roadside,
        verge,
        streetProps ?? emptyProps,
        inShot,
        clearForMountainSky,
        sightline,
        mountainWeightAtDist,
      ),
    [index, adapted, labels, roadside, verge, streetProps, emptyProps, inShot, clearForMountainSky, sightline, mountainWeightAtDist],
  );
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
      for (const geo of Object.values(res.propGeos)) geo.dispose();
      res.signalBodyGeo.dispose();
      res.signalLightGeo.dispose();
      res.buildingMat.dispose();
      res.furnitureToonMat.dispose();
      res.signalLightMat.dispose();
      res.treeMat.dispose();
      res.shadeBase.dispose();
      res.shadeCanopy.dispose();
      res.lamp.dispose();
      res.vergeMat.dispose();
      res.coneTrunkGeo.dispose();
      res.coneCanopyGeo.dispose();
      res.broadTrunkGeo.dispose();
      res.broadCanopyGeo.dispose();
    },
    [res],
  );

  res.overview.value = overviewPalette;
  res.fogSuppress.value = Math.max(overviewPalette, fogSuppress);
  const tx = cameraTarget[0];
  const tz = cameraTarget[2];
  const aboveGround = Math.max(30, cameraPosition[1] - heights.carvedAt(cameraPosition[0], cameraPosition[2]));
  const radius = Math.max(850, Math.min(1800, aboveGround * 3.2 + 520));
  const limit = paintedTileLimit(adapted.riders.length, index.buildings.length);
  const tiles = tilesAround(tx, tz, radius).slice(0, limit);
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
    const tileDist = Math.hypot(cx - tx, cz - tz);
    // 僅最近 2–4 塊使用 1024 px 與 96×96 網格，外圍圖塊改 512 px 與 24×24，大幅降低切鏡時的單格 GPU 上傳尖峰
    const nearTex = tileDist < 520;
    // 高空起降與收尾全覽（overviewMix >= 0.72）已有 overview 底圖覆蓋，略過分塊貼圖避免雙分頁冷啟動與轉場 VRAM 突刺。
    const px = overviewMix >= 0.72 ? 0 : nearTex ? MAP3D_TILE_TEXTURE_PX : MAP3D_TILE_TEXTURE_PX / 2;
    const key = `${t.ix},${t.iz}@${px}`;
    keep.add(key);
    let entry = res.tiles.get(key);
    if (!entry) {
      entry = buildTile(res, index, streets, heights.carvedAt, heights.distToRouteSq, fogColor, t.ix, t.iz, px);
      res.tiles.set(key, entry);
    }
    if (entry.ground) entry.ground.opacity = 1 - overviewMix;
    const showTrees = overviewMix < 0.35;
    const castTreeShadow = showTrees && tileDist < 420;
    for (const tm of entry.treeMeshes) {
      tm.visible = showTrees;
      tm.castShadow = castTreeShadow;
    }
    entry.updateOcclusion?.(cameraPosition, subjectPosition);
    entry.lastUsed = frame;
    groups.push(entry.group);
  }
  pruneTiles(res, keep, Math.floor(limit * 4 / 3));
  return (
    <>
      {groups.map((g) => <primitive key={g.uuid} object={g} />)}
      {spans.length > 0 && <PowerModels spans={spans} camera={cameraPosition} subject={subjectPosition} />}
      <AnimalModels heightAt={heights.carvedAt} animals={animals} timeline={timeline} frame={frame} />
      <BuildingModels night={hour >= 18 || hour < 6} buildings={buildings} camera={cameraPosition} subject={subjectPosition} frame={frame} fps={fps} />
    </>
  );
}
