/**
 * 3D 地圖版的 three.js 場景：分塊地形（含地面貼圖）、擠出建物、實例化樹、貼地路線、發光軌跡、車手光點、
 * 天空、花粉／夜景光點、雲、終點。每格的畫面只由 props 決定（沒有 Math.random、沒有 useFrame）。
 * 分塊資源依鏡頭位置建立，放在以地圖索引為鍵的快取，超出範圍的塊會釋放。
 */
import { useThree } from '@react-three/fiber';
import type { RecapMapOverview } from '@cgel/shared';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { AdaptedPaintedScene, PaintedRiderState } from '../painted/sceneAdapter.js';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { DroneCameraFrame } from '../shared/droneCamera.js';
import {
  buildRiderTrailRibbon,
  COMET_DIMMED_DOT_FACTOR,
  COMET_MAX_TOTAL_PARTICLES,
  COMET_TAIL_LEN_M,
  computeCometDrawRange,
  computeCometParticles,
  computeRouteCometParticles,
  type LocalRiderTrail,
} from './cometTrails.js';
import {
  MAP3D_ROUTE_LIFT_M,
  MAP3D_ROUTE_STEP_M,
  MAP3D_TILE_FAR_TEXTURE_FROM_M,
  MAP3D_TILE_SIZE_M,
  MAP3D_TILE_TEXTURE_PX,
  MAP3D_TRAIL_FADE_LEN_M,
  MAP3D_TRAIL_FULL_LEN_M,
  MAP3D_TRAIL_MIN_INTENSITY,
  map3dLoadRadiusMaxM,
} from './constants.js';
import { buildBuildingsMesh, buildRouteRibbon, buildTerrainTileMesh } from './geometry.js';
import {
  applyLook,
  createBuildingMaterial,
  createCloudMaterial,
  createCometHeadGlowMaterial,
  createCometParticleMaterial,
  createCometTrailMaterial,
  createGroundMaterial,
  createBaseMapMaterial,
  createOverviewRoadMaterial,
  createLookUniforms,
  createParticleMaterial,
  createRiderDotMaterial,
  createRouteMaterial,
  createSkyMaterial,
  createTrailMaterial,
  createTreeMaterial,
  type LookUniforms,
} from './materials.js';
import type { Map3dLook } from './sun.js';
import { buildBaseMap, buildBaseMeshData, buildOverviewRoadRibbon, type BaseMap } from './overviewMap.js';
import { drawTileTexture, groundSolidRgb } from './tileTexture.js';
import { moonShaderDirs, nightSkyVisibility, skyHorizonDipDeg } from './sky.js';
import { planMap3dViewRegion } from './viewRegion.js';
import { buildTileWaterField, createEmptyWaterTexture, createWaterDataTexture, tileNeedsWaterField } from './water.js';
import { generateTileTrees, tileId, tilesAround, type MapWorldIndex } from './world.js';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// ───────────────────────── 分塊資源 ─────────────────────────

interface TileEntry {
  group: THREE.Group;
  disposables: Array<{ dispose(): void }>;
  lastUsed: number;
}

interface WorldResources {
  uniforms: LookUniforms;
  buildingMat: THREE.ShaderMaterial;
  treeMat: THREE.ShaderMaterial;
  routeMat: THREE.ShaderMaterial;
  trailMat: THREE.ShaderMaterial;
  dotMat: THREE.ShaderMaterial;
  skyMat: THREE.ShaderMaterial;
  baseMat: THREE.ShaderMaterial;
  roadMat: THREE.ShaderMaterial;
  particleMat: THREE.ShaderMaterial;
  cometParticleMat: THREE.ShaderMaterial;
  cometHeadGlowMat: THREE.ShaderMaterial;
  cloudMat: THREE.ShaderMaterial;
  coneGeo: THREE.BufferGeometry;
  broadGeo: THREE.BufferGeometry;
  plainTexture: THREE.Texture;
  emptyWaterTexture: THREE.DataTexture;
  tiles: Map<string, TileEntry>;
}

function smoothstepJs(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function createResources(): WorldResources {
  const uniforms = createLookUniforms();
  const cone = new THREE.ConeGeometry(2.5, 10, 6, 1, false);
  cone.translate(0, 6.2, 0);
  const broad = new THREE.IcosahedronGeometry(3.6, 0);
  broad.scale(1, 0.95, 1);
  broad.translate(0, 6.4, 0);
  const plain = document.createElement('canvas');
  plain.width = 4;
  plain.height = 4;
  const pctx = plain.getContext('2d')!;
  pctx.fillStyle = groundSolidRgb();
  pctx.fillRect(0, 0, 4, 4);
  const plainTexture = new THREE.CanvasTexture(plain);
  plainTexture.flipY = false;
  return {
    uniforms,
    buildingMat: createBuildingMaterial(uniforms),
    treeMat: createTreeMaterial(uniforms),
    routeMat: createRouteMaterial(uniforms),
    trailMat: createTrailMaterial(uniforms, MAP3D_TRAIL_FULL_LEN_M, MAP3D_TRAIL_FADE_LEN_M, MAP3D_TRAIL_MIN_INTENSITY),
    dotMat: createRiderDotMaterial(uniforms),
    skyMat: createSkyMaterial(),
    baseMat: createBaseMapMaterial(uniforms),
    roadMat: createOverviewRoadMaterial(uniforms),
    particleMat: createParticleMaterial(uniforms),
    cometParticleMat: createCometParticleMaterial(uniforms),
    cometHeadGlowMat: createCometHeadGlowMaterial(uniforms),
    cloudMat: createCloudMaterial(uniforms),
    coneGeo: cone,
    broadGeo: broad,
    plainTexture,
    emptyWaterTexture: createEmptyWaterTexture(),
    tiles: new Map(),
  };
}

function buildTile(
  res: WorldResources,
  index: MapWorldIndex,
  heightAt: (x: number, z: number) => number,
  ix: number,
  iz: number,
  px: number,
  originEleM: number,
): TileEntry {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];

  const terrain = buildTerrainTileMesh(ix, iz, heightAt);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(terrain.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(terrain.normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(terrain.uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(terrain.indices, 1));
  geo.computeBoundingSphere();
  disposables.push(geo);

  let texture = res.plainTexture;
  if (index.tiles.has(tileId(ix, iz))) {
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d')!;
    drawTileTexture(ctx, index, ix, iz, px);
    const t = new THREE.CanvasTexture(canvas);
    t.flipY = false;
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    texture = t;
    disposables.push(t);
  }
  let waterTexture = res.emptyWaterTexture;
  if (tileNeedsWaterField(index, ix, iz, heightAt, originEleM)) {
    waterTexture = createWaterDataTexture(buildTileWaterField(index, ix, iz, heightAt, { originEleM }));
    disposables.push(waterTexture);
  }
  const groundMat = createGroundMaterial(res.uniforms, texture, texture === res.plainTexture, waterTexture);
  disposables.push(groundMat);
  group.add(new THREE.Mesh(geo, groundMat));

  const refs = index.tiles.get(tileId(ix, iz));
  if (refs && refs.buildings.length > 0) {
    const data = buildBuildingsMesh(
      refs.buildings.map((i) => index.buildings[i]!),
      heightAt,
    );
    if (data.vertexCount > 0) {
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      bg.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
      bg.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      bg.setAttribute('aWall', new THREE.BufferAttribute(data.wall, 1));
      bg.setAttribute('aU', new THREE.BufferAttribute(data.uCoord, 1));
      bg.setAttribute('aH', new THREE.BufferAttribute(data.hCoord, 1));
      bg.setAttribute('aSeed', new THREE.BufferAttribute(data.seeds, 1));
      bg.computeBoundingSphere();
      disposables.push(bg);
      group.add(new THREE.Mesh(bg, res.buildingMat));
    }
  }

  if (refs) {
    const trees = generateTileTrees(index, ix, iz);
    const conifers = trees.filter((t) => t.kind === 0);
    const broads = trees.filter((t) => t.kind === 1);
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
        p.set(t.x, heightAt(t.x, t.z) - 0.4, t.z);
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
    make(conifers, res.coneGeo, [52, 112, 78], [88, 150, 96]);
    make(broads, res.broadGeo, [78, 136, 70], [128, 182, 92]);
  }

  return { group, disposables, lastUsed: 0 };
}

function pruneTiles(res: WorldResources, keep: Set<string>, maxEntries: number): void {
  if (res.tiles.size <= maxEntries) return;
  const candidates = [...res.tiles.entries()].filter(([k]) => !keep.has(k)).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [k, entry] of candidates) {
    if (res.tiles.size <= maxEntries) break;
    for (const d of entry.disposables) d.dispose();
    res.tiles.delete(k);
  }
}

// ───────────────────────── 鏡頭 ─────────────────────────

/**
 * 近遠裁切面：全程俯瞰（鏡高數千到數十萬公尺）時依鏡高放大，深度精度才夠。
 * T-20261201-03：鏡頭俯角改平後，前方 3–6 km 的路線貼地帶（離地 0.9 m）也在畫面裡；近平面 1 m 時 5 km 外的深度解析度約 1.5 m，
 * 路線與地面會閃（z-fighting），所以近平面隨鏡高放大到 3%（鏡高 460 m ≈ 14 m；鏡頭離任何東西至少是鏡高的幾倍，不會切到）。
 * 遠平面 ≥ 9000 m 且 ≥ 鏡高 × 4 + 9000 m，大於載入範圍前緣的最遠距離（viewRegion：鏡頭到圓前緣 ≤ 約 7 km）。
 */
export function cameraClipPlanes(heightAboveGroundM: number): { near: number; far: number } {
  const h = Math.max(0, heightAboveGroundM);
  return { near: Math.max(1, (h - 800) * 0.012, h * 0.03), far: Math.max(9000, h * 4 + 9000) };
}

function DeterministicCamera({ pose, heightAboveGroundM }: { pose: Pick<DroneCameraFrame, 'position' | 'target' | 'fov'>; heightAboveGroundM: number }) {
  const { camera } = useThree();
  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (camera instanceof THREE.PerspectiveCamera) {
    const clip = cameraClipPlanes(heightAboveGroundM);
    if (Math.abs(camera.fov - pose.fov) > 1e-4 || camera.near !== clip.near || camera.far !== clip.far) {
      camera.fov = pose.fov;
      camera.near = clip.near;
      camera.far = clip.far;
      camera.updateProjectionMatrix();
    }
  }
  camera.updateMatrixWorld();
  return null;
}

// ───────────────────────── 路線與軌跡 ─────────────────────────

interface BuiltRouteRibbon {
  geometry: THREE.BufferGeometry;
  quadStartDist: Float32Array;
  quadEndDist: Float32Array;
}

function useRouteRibbon(adapted: AdaptedPaintedScene, heightAt: (x: number, z: number) => number, enabled: boolean): BuiltRouteRibbon | null {
  return useMemo(() => {
    if (!enabled) return null;
    const total = adapted.totalRouteDistM;
    const step = Math.max(MAP3D_ROUTE_STEP_M, total / 40_000);
    const pts: Array<{ x: number; z: number; distM: number }> = [];
    for (let d = 0; d < total; d += step) {
      const s = sampleRouteAtDistance(adapted.route, d, 20);
      pts.push({ x: s.x, z: s.z, distM: d });
    }
    const last = sampleRouteAtDistance(adapted.route, total, 20);
    pts.push({ x: last.x, z: last.z, distM: total });
    const data = buildRouteRibbon(pts, heightAt, MAP3D_ROUTE_LIFT_M);
    const quadCount = Math.max(0, pts.length - 1);
    const quadStartDist = new Float32Array(quadCount);
    const quadEndDist = new Float32Array(quadCount);
    for (let i = 0; i < quadCount; i++) {
      quadStartDist[i] = pts[i]!.distM;
      quadEndDist[i] = pts[i + 1]!.distM;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.centers, 3));
    geometry.setAttribute('aPerp', new THREE.BufferAttribute(data.perps, 2));
    geometry.setAttribute('aSide', new THREE.BufferAttribute(data.sides, 1));
    geometry.setAttribute('aDist', new THREE.BufferAttribute(data.dists, 1));
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
    return { geometry, quadStartDist, quadEndDist };
  }, [adapted, heightAt, enabled]);
}

// ───────────────────────── 彗星頭發光光暈（加法混合，無路線與有路線共用） ─────────────────────────

function CometHeadGlows({
  riders,
  retainedTrailRiderId,
  focusRiderId,
  overview,
  material,
}: {
  riders: readonly PaintedRiderState[];
  retainedTrailRiderId: string | null;
  focusRiderId: string | null;
  overview: number;
  material: THREE.ShaderMaterial;
}) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const n = Math.max(1, riders.length);
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
    return g;
    // 車手人數固定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riders.length]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  const ovFade = clamp(1 - overview * 0.85, 0, 1);
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const col = geometry.getAttribute('aColor') as THREE.BufferAttribute;
  const size = geometry.getAttribute('aSize') as THREE.BufferAttribute;
  const alpha = geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
  const tmp = new THREE.Color();
  let count = 0;
  for (const r of riders) {
    if (!r.active || r.opacity <= 0.01) continue;
    const isDimmed = focusRiderId !== null && r.id !== focusRiderId;
    const isRetained = r.id === retainedTrailRiderId;
    pos.setXYZ(count, r.worldX, r.worldY + 2.2, r.worldZ);
    tmp.set(r.color);
    col.setXYZ(count, tmp.r, tmp.g, tmp.b);
    size.setX(count, isRetained ? 1.45 : isDimmed ? 0.72 : 1.15);
    alpha.setX(count, r.opacity * (isDimmed ? 0.35 : 1.0) * ovFade);
    count++;
  }
  pos.needsUpdate = true;
  col.needsUpdate = true;
  size.needsUpdate = true;
  alpha.needsUpdate = true;
  geometry.setDrawRange(0, count);

  if (count === 0 || ovFade <= 0.01) return null;
  return <points geometry={geometry} material={material} frustumCulled={false} renderOrder={17} />;
}

// ───────────────────────── 無路線活動：各車手彗星軌跡與粒子拖尾 ─────────────────────────

function CometTrails({
  trails,
  riders,
  retainedTrailRiderId,
  subjectId,
  focusRiderId,
  uniforms,
  particleMat,
  headGlowMat,
  heightAt,
  timeSec,
  overview,
}: {
  trails: readonly LocalRiderTrail[];
  riders: readonly PaintedRiderState[];
  retainedTrailRiderId: string | null;
  subjectId: string | null;
  focusRiderId: string | null;
  uniforms: LookUniforms;
  particleMat: THREE.ShaderMaterial;
  headGlowMat: THREE.ShaderMaterial;
  heightAt: (x: number, z: number) => number;
  timeSec: number;
  overview: number;
}) {
  // 每位車手的帶狀幾何與著色器只建一次，逐格只更新 scalar uniform 與 drawRange
  const trailMeshes = useMemo(() => {
    return trails.map((trail, idx) => {
      const retainHistory = retainedTrailRiderId === trail.riderId;
      const isDimmed = focusRiderId !== null && trail.riderId !== focusRiderId;
      const lift = MAP3D_ROUTE_LIFT_M + (retainHistory ? 0.35 : isDimmed ? -0.08 : (idx % 6) * 0.04);
      const data = buildRiderTrailRibbon(trail, heightAt, lift);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.centers, 3));
      geometry.setAttribute('aPerp', new THREE.BufferAttribute(data.perps, 2));
      geometry.setAttribute('aSide', new THREE.BufferAttribute(data.sides, 1));
      geometry.setAttribute('aDist', new THREE.BufferAttribute(data.dists, 1));
      geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
      const material = createCometTrailMaterial(uniforms, trail.color, {
        retainHistory,
        isDimmed,
        isSubject: retainHistory,
      });
      return {
        riderId: trail.riderId,
        retainHistory,
        isDimmed,
        geometry,
        material,
        quadStartDist: data.quadStartDist,
        quadEndDist: data.quadEndDist,
      };
    });
  }, [trails, retainedTrailRiderId, focusRiderId, heightAt, uniforms]);

  useEffect(
    () => () => {
      for (const item of trailMeshes) {
        item.geometry.dispose();
        item.material.dispose();
      }
    },
    [trailMeshes],
  );

  // 所有車手共用單一粒子緩衝區（硬上限 COMET_MAX_TOTAL_PARTICLES）
  const particleGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES * 3), 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES * 3), 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES), 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
    return g;
  }, []);

  useEffect(() => () => particleGeo.dispose(), [particleGeo]);

  const riderHeadById = useMemo(() => {
    const map = new Map<string, { distM: number; active: boolean; opacity: number }>();
    for (const r of riders) {
      map.set(r.id, { distM: r.distM, active: r.active, opacity: r.opacity });
    }
    return map;
  }, [riders]);

  for (const item of trailMeshes) {
    const head = riderHeadById.get(item.riderId);
    const isTop = item.retainHistory || item.riderId === subjectId;
    const activeHead = head && head.active ? head : null;
    (item.material.uniforms.uRiderHeadDist as THREE.IUniform<number>).value = activeHead ? activeHead.distM : -1e6;
    (item.material.uniforms.uRiderOpacity as THREE.IUniform<number>).value = activeHead ? activeHead.opacity : 0;
    (item.material.uniforms.uOverview as THREE.IUniform<number>).value = overview;
    (item.material.uniforms.uFadeOff as THREE.IUniform<number>).value = overview;
    (item.material.uniforms.uSubjectBoost as THREE.IUniform<number>).value = isTop ? 1.18 : 1.0;

    if (!activeHead || activeHead.opacity <= 0.005) {
      item.geometry.setDrawRange(0, 0);
    } else if (item.retainHistory) {
      const range = computeCometDrawRange(item.quadStartDist, item.quadEndDist, 0, activeHead.distM + 40);
      item.geometry.setDrawRange(range.start, range.count);
    } else {
      const range = computeCometDrawRange(
        item.quadStartDist,
        item.quadEndDist,
        activeHead.distM - COMET_TAIL_LEN_M - 40,
        activeHead.distM + 40,
      );
      item.geometry.setDrawRange(range.start, range.count);
    }
  }

  const particles = computeCometParticles({
    trails,
    riderHeadById,
    heightAt,
    timeSec,
    overview,
    focusRiderId,
  });
  const posAttr = particleGeo.getAttribute('position') as THREE.BufferAttribute;
  const colAttr = particleGeo.getAttribute('aColor') as THREE.BufferAttribute;
  const sizeAttr = particleGeo.getAttribute('aSize') as THREE.BufferAttribute;
  const alphaAttr = particleGeo.getAttribute('aAlpha') as THREE.BufferAttribute;
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!;
    posAttr.setXYZ(i, p.x, p.y, p.z);
    colAttr.setXYZ(i, p.r, p.g, p.b);
    sizeAttr.setX(i, p.size);
    alphaAttr.setX(i, p.alpha);
  }
  posAttr.needsUpdate = true;
  colAttr.needsUpdate = true;
  sizeAttr.needsUpdate = true;
  alphaAttr.needsUpdate = true;
  particleGeo.setDrawRange(0, particles.length);

  return (
    <>
      {trailMeshes.map((item) => {
        const order = item.retainHistory ? 14 : item.isDimmed ? 10 : 12;
        return <mesh key={item.riderId} geometry={item.geometry} material={item.material} frustumCulled={false} renderOrder={order} />;
      })}
      {particles.length > 0 && <points geometry={particleGeo} material={particleMat} frustumCulled={false} renderOrder={16} />}
      <CometHeadGlows riders={riders} retainedTrailRiderId={retainedTrailRiderId} focusRiderId={focusRiderId} overview={overview} material={headGlowMat} />
    </>
  );
}

// ───────────────────────── 有路線活動：靜態路線 + 各車手彗星與保留軌跡 ─────────────────────────

function PlannedRouteComets({
  ribbon,
  routeMat,
  adapted,
  riders,
  retainedTrailRiderId,
  subjectId,
  focusRiderId,
  uniforms,
  particleMat,
  headGlowMat,
  heightAt,
  timeSec,
  overview,
}: {
  ribbon: BuiltRouteRibbon;
  routeMat: THREE.ShaderMaterial;
  adapted: AdaptedPaintedScene;
  riders: readonly PaintedRiderState[];
  retainedTrailRiderId: string | null;
  subjectId: string | null;
  focusRiderId: string | null;
  uniforms: LookUniforms;
  particleMat: THREE.ShaderMaterial;
  headGlowMat: THREE.ShaderMaterial;
  heightAt: (x: number, z: number) => number;
  timeSec: number;
  overview: number;
}) {
  // 所有車手共用 ribbon.geometry 的頂點緩衝區（零拷貝），各自只掛獨立的 drawRange 與材質
  const riderMeshes = useMemo(() => {
    const pos = ribbon.geometry.getAttribute('position');
    const perp = ribbon.geometry.getAttribute('aPerp');
    const side = ribbon.geometry.getAttribute('aSide');
    const dist = ribbon.geometry.getAttribute('aDist');
    const index = ribbon.geometry.getIndex();
    return adapted.riders.map((track) => {
      const retainHistory = retainedTrailRiderId === track.riderId;
      const isDimmed = focusRiderId !== null && track.riderId !== focusRiderId;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', pos);
      geometry.setAttribute('aPerp', perp);
      geometry.setAttribute('aSide', side);
      geometry.setAttribute('aDist', dist);
      if (index) geometry.setIndex(index);
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
      const material = createCometTrailMaterial(uniforms, track.color, {
        retainHistory,
        isDimmed,
        isSubject: retainHistory,
      });
      return { riderId: track.riderId, retainHistory, isDimmed, geometry, material };
    });
  }, [ribbon, adapted.riders, retainedTrailRiderId, focusRiderId, uniforms]);

  useEffect(
    () => () => {
      for (const item of riderMeshes) {
        // 只釋放材質（頂點緩衝區由 ribbon.geometry 擁有）
        item.material.dispose();
      }
    },
    [riderMeshes],
  );

  const particleGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES * 3), 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES * 3), 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES), 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(COMET_MAX_TOTAL_PARTICLES), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
    return g;
  }, []);

  useEffect(() => () => particleGeo.dispose(), [particleGeo]);

  const riderById = useMemo(() => new Map(riders.map((r) => [r.id, r])), [riders]);

  for (const item of riderMeshes) {
    const r = riderById.get(item.riderId);
    const active = r && r.active && r.opacity > 0.005 ? r : null;
    const isTop = item.retainHistory || item.riderId === subjectId;
    (item.material.uniforms.uRiderHeadDist as THREE.IUniform<number>).value = active ? active.distM : -1e6;
    (item.material.uniforms.uRiderOpacity as THREE.IUniform<number>).value = active ? active.opacity : 0;
    (item.material.uniforms.uOverview as THREE.IUniform<number>).value = overview;
    (item.material.uniforms.uFadeOff as THREE.IUniform<number>).value = overview;
    (item.material.uniforms.uSubjectBoost as THREE.IUniform<number>).value = isTop ? 1.18 : 1.0;

    if (!active) {
      item.geometry.setDrawRange(0, 0);
    } else if (item.retainHistory) {
      const range = computeCometDrawRange(ribbon.quadStartDist, ribbon.quadEndDist, 0, active.distM + 40);
      item.geometry.setDrawRange(range.start, range.count);
    } else {
      const range = computeCometDrawRange(
        ribbon.quadStartDist,
        ribbon.quadEndDist,
        active.distM - COMET_TAIL_LEN_M - 40,
        active.distM + 40,
      );
      item.geometry.setDrawRange(range.start, range.count);
    }
  }

  const particles = computeRouteCometParticles({
    route: adapted.route,
    riders,
    heightAt,
    timeSec,
    overview,
    focusRiderId,
  });
  const posAttr = particleGeo.getAttribute('position') as THREE.BufferAttribute;
  const colAttr = particleGeo.getAttribute('aColor') as THREE.BufferAttribute;
  const sizeAttr = particleGeo.getAttribute('aSize') as THREE.BufferAttribute;
  const alphaAttr = particleGeo.getAttribute('aAlpha') as THREE.BufferAttribute;
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!;
    posAttr.setXYZ(i, p.x, p.y, p.z);
    colAttr.setXYZ(i, p.r, p.g, p.b);
    sizeAttr.setX(i, p.size);
    alphaAttr.setX(i, p.alpha);
  }
  posAttr.needsUpdate = true;
  colAttr.needsUpdate = true;
  sizeAttr.needsUpdate = true;
  alphaAttr.needsUpdate = true;
  particleGeo.setDrawRange(0, particles.length);

  return (
    <>
      <mesh geometry={ribbon.geometry} material={routeMat} frustumCulled={false} renderOrder={10} />
      {riderMeshes.map((item) => {
        const order = item.retainHistory ? 14 : item.isDimmed ? 11 : 12;
        return <mesh key={item.riderId} geometry={item.geometry} material={item.material} frustumCulled={false} renderOrder={order} />;
      })}
      {particles.length > 0 && <points geometry={particleGeo} material={particleMat} frustumCulled={false} renderOrder={16} />}
      <CometHeadGlows riders={riders} retainedTrailRiderId={retainedTrailRiderId} focusRiderId={focusRiderId} overview={overview} material={headGlowMat} />
    </>
  );
}

// ───────────────────────── 車手光點 ─────────────────────────

function RiderDots({
  riders,
  subjectId,
  focusRiderId,
  material,
}: {
  riders: readonly PaintedRiderState[];
  subjectId: string | null;
  focusRiderId: string | null;
  material: THREE.ShaderMaterial;
}) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const n = Math.max(1, riders.length);
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
    return g;
    // 車手人數固定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riders.length]);

  // 先畫其他人，領騎／本人最後畫（蓋在最上面）
  const order = useMemo(() => riders.map((r, i) => ({ r, i })).sort((a, b) => Number(a.r.id === subjectId) - Number(b.r.id === subjectId)), [riders, subjectId]);
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const col = geometry.getAttribute('aColor') as THREE.BufferAttribute;
  const size = geometry.getAttribute('aSize') as THREE.BufferAttribute;
  const alpha = geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
  const tmp = new THREE.Color();
  order.forEach(({ r }, k) => {
    pos.setXYZ(k, r.worldX, r.worldY + 2.5, r.worldZ);
    tmp.set(r.color);
    // 顏色當作顯示空間的值直接用
    col.setXYZ(k, tmp.r, tmp.g, tmp.b);
    const isSubject = r.id === subjectId;
    const dimFactor = focusRiderId !== null && r.id !== focusRiderId ? COMET_DIMMED_DOT_FACTOR : 1;
    size.setX(k, isSubject ? 1.5 : 1);
    alpha.setX(k, r.active ? r.opacity * dimFactor : 0);
  });
  pos.needsUpdate = true;
  col.needsUpdate = true;
  size.needsUpdate = true;
  alpha.needsUpdate = true;
  geometry.setDrawRange(0, riders.length);

  return <points geometry={geometry} material={material} frustumCulled={false} renderOrder={20} />;
}

// ───────────────────────── 粒子與雲 ─────────────────────────

const PARTICLE_COUNT = 360;
const NIGHT_LIGHT_COUNT = 60;
const PARTICLE_BOX_M = 560;
const CLOUD_COUNT = 14;
const CLOUD_CELL_M = 3600;

function Atmosphere({
  uniforms,
  particleMat,
  cloudMat,
  center,
  heightAt,
  timeSec,
}: {
  uniforms: LookUniforms;
  particleMat: THREE.ShaderMaterial;
  cloudMat: THREE.ShaderMaterial;
  center: readonly [number, number, number];
  heightAt: (x: number, z: number) => number;
  timeSec: number;
}) {
  const seeds = useMemo(() => {
    const rng = createRng(2026_1129);
    return Array.from({ length: PARTICLE_COUNT }, (_, i) => ({
      sx: rng() * PARTICLE_BOX_M,
      sz: rng() * PARTICLE_BOX_M,
      alt: 8 + rng() * 150,
      phase: rng() * 6.283,
      size: i >= PARTICLE_COUNT - NIGHT_LIGHT_COUNT ? 1.6 + rng() * 1.4 : 0.8 + rng() * 1.6,
      kind: i >= PARTICLE_COUNT - NIGHT_LIGHT_COUNT ? 1 : 0,
      wind: 0.6 + rng() * 1.8,
    }));
  }, []);
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(PARTICLE_COUNT * 3), 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(PARTICLE_COUNT), 1));
    g.setAttribute('aFade', new THREE.BufferAttribute(new Float32Array(PARTICLE_COUNT), 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(PARTICLE_COUNT), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
    return g;
  }, []);
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const sizeA = geometry.getAttribute('aSize') as THREE.BufferAttribute;
  const fadeA = geometry.getAttribute('aFade') as THREE.BufferAttribute;
  const kindA = geometry.getAttribute('aKind') as THREE.BufferAttribute;
  const L = PARTICLE_BOX_M;
  const cx = center[0];
  const cz = center[2];
  seeds.forEach((p, i) => {
    // 粒子固定在世界座標，鏡頭往前時從身邊流過；離開範圍的從另一頭繞回來（兩端淡出）
    const wx = p.sx + timeSec * p.wind * 2.2 + Math.sin(timeSec * 0.7 + p.phase) * 3;
    const wz = p.sz + timeSec * p.wind * 0.9 + Math.cos(timeSec * 0.6 + p.phase) * 3;
    const x = cx + ((((wx - cx) % L) + L + L / 2) % L) - L / 2;
    const z = cz + ((((wz - cz) % L) + L + L / 2) % L) - L / 2;
    const edge = Math.max(Math.abs(x - cx), Math.abs(z - cz)) / (L / 2);
    const fade = clamp((1 - edge) / 0.25, 0, 1);
    pos.setXYZ(i, x, heightAt(x, z) + p.alt + Math.sin(timeSec * 1.3 + p.phase) * 2.5, z);
    sizeA.setX(i, p.size);
    fadeA.setX(i, fade);
    kindA.setX(i, p.kind);
  });
  pos.needsUpdate = true;
  sizeA.needsUpdate = true;
  fadeA.needsUpdate = true;
  kindA.needsUpdate = true;

  const clouds = useMemo(() => {
    const rng = createRng(1129_2026);
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), cloudMat, CLOUD_COUNT);
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    const meta = Array.from({ length: CLOUD_COUNT }, () => ({
      sx: rng() * CLOUD_CELL_M,
      sz: rng() * CLOUD_CELL_M,
      alt: 300 + rng() * 140,
      size: 380 + rng() * 420,
      wind: 2 + rng() * 3,
    }));
    return { mesh, meta };
  }, [cloudMat]);
  {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    clouds.meta.forEach((c, i) => {
      const wx = c.sx + timeSec * c.wind;
      const wz = c.sz + timeSec * c.wind * 0.35;
      const x = cx + ((((wx - cx) % CLOUD_CELL_M) + CLOUD_CELL_M + CLOUD_CELL_M / 2) % CLOUD_CELL_M) - CLOUD_CELL_M / 2;
      const z = cz + ((((wz - cz) % CLOUD_CELL_M) + CLOUD_CELL_M + CLOUD_CELL_M / 2) % CLOUD_CELL_M) - CLOUD_CELL_M / 2;
      p.set(x, center[1] + c.alt, z);
      s.set(c.size, c.size, c.size);
      m.compose(p, q, s);
      clouds.mesh.setMatrixAt(i, m);
    });
    clouds.mesh.instanceMatrix.needsUpdate = true;
  }
  void uniforms;

  return (
    <>
      <points geometry={geometry} material={particleMat} frustumCulled={false} renderOrder={8} />
      <primitive object={clouds.mesh} />
    </>
  );
}

// ───────────────────────── 全程俯瞰的大範圍底圖（T-30-05） ─────────────────────────

interface BaseMapEntry {
  map: BaseMap;
  geometry: THREE.BufferGeometry;
  roads: THREE.BufferGeometry | null;
}

function buildBaseEntry(adapted: AdaptedPaintedScene, heightAt: (x: number, z: number) => number, overview: RecapMapOverview | undefined): BaseMapEntry {
  const map = buildBaseMap(adapted, heightAt, overview);
  const mesh = buildBaseMeshData(map.bounds, heightAt, adapted.originEleM);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geometry.boundingSphere = new THREE.Sphere(
    new THREE.Vector3((map.bounds.minX + map.bounds.maxX) / 2, 0, (map.bounds.minZ + map.bounds.maxZ) / 2),
    Math.hypot(map.bounds.maxX - map.bounds.minX, map.bounds.maxZ - map.bounds.minZ),
  );
  let roads: THREE.BufferGeometry | null = null;
  if (overview && overview.roads.length > 0) {
    const r = buildOverviewRoadRibbon(overview.roads, adapted, heightAt, adapted.originEleM);
    roads = new THREE.BufferGeometry();
    roads.setAttribute('position', new THREE.BufferAttribute(r.centers, 3));
    roads.setAttribute('aPerp', new THREE.BufferAttribute(r.perps, 2));
    roads.setAttribute('aSide', new THREE.BufferAttribute(r.sides, 1));
    roads.setAttribute('aKind', new THREE.BufferAttribute(r.kinds, 1));
    roads.setIndex(new THREE.BufferAttribute(r.indices, 1));
    roads.boundingSphere = geometry.boundingSphere.clone();
  }
  return { map, geometry, roads };
}

// ───────────────────────── 終點 ─────────────────────────

function FinishMarker({
  adapted,
  heightAt,
  localTimeSec,
  night,
}: {
  adapted: AdaptedPaintedScene;
  heightAt: (x: number, z: number) => number;
  localTimeSec: number;
  night: number;
}) {
  const sample = useMemo(() => sampleRouteAtDistance(adapted.route, adapted.finishPoint.distM, 20), [adapted]);
  const gy = heightAt(adapted.finishPoint.x, adapted.finishPoint.z);
  const confetti = useMemo(() => {
    const rng = createRng(2611_29);
    const palette = ['#fbbf24', '#fb7185', '#38bdf8', '#4ade80', '#fde047', '#c084fc'].map((c) => new THREE.Color(c));
    return Array.from({ length: 140 }, (_, i) => ({
      a: rng() * Math.PI * 2,
      r: 6 + rng() * 40,
      h0: 30 + rng() * 60,
      fall: 6 + rng() * 9,
      spin: (rng() - 0.5) * 3,
      color: palette[i % palette.length]!,
    }));
  }, []);
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(confetti.length * 3), 3));
    const colors = new Float32Array(confetti.length * 3);
    confetti.forEach((c, i) => {
      colors[i * 3] = c.color.r;
      colors[i * 3 + 1] = c.color.g;
      colors[i * 3 + 2] = c.color.b;
    });
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e9);
    return g;
  }, [confetti]);
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const t = Math.max(0, localTimeSec);
  confetti.forEach((c, i) => {
    const y = c.h0 - (t * c.fall) % (c.h0 + 4);
    pos.setXYZ(
      i,
      adapted.finishPoint.x + Math.cos(c.a + t * c.spin) * c.r,
      gy + Math.max(1, y),
      adapted.finishPoint.z + Math.sin(c.a + t * c.spin) * c.r,
    );
  });
  pos.needsUpdate = true;

  const beamColor = night > 0.4 ? '#9be7ff' : '#38bdf8';
  return (
    <>
      <group position={[adapted.finishPoint.x, gy, adapted.finishPoint.z]} rotation={[0, sample.yaw, 0]}>
        <mesh position={[-9, 11, 0]}>
          <boxGeometry args={[1.6, 22, 1.6]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
        <mesh position={[9, 11, 0]}>
          <boxGeometry args={[1.6, 22, 1.6]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
        <mesh position={[0, 21, 0]}>
          <boxGeometry args={[19.6, 3.4, 1.2]} />
          <meshBasicMaterial color="#f43f5e" />
        </mesh>
        <mesh position={[0, 21, 0.7]}>
          <boxGeometry args={[19.6, 1.2, 0.2]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
        <mesh position={[0, 90, 0]}>
          <cylinderGeometry args={[2.2, 4, 180, 16, 1, true]} />
          <meshBasicMaterial color={beamColor} transparent opacity={0.14} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      </group>
      {localTimeSec >= 0 && <points geometry={geometry} frustumCulled={false}>
        <pointsMaterial vertexColors size={1.7} sizeAttenuation transparent opacity={0.95} depthWrite={false} />
      </points>}
    </>
  );
}

// ───────────────────────── 主場景 ─────────────────────────

export interface Map3dWorldProps {
  index: MapWorldIndex;
  adapted: AdaptedPaintedScene;
  heightAt: (x: number, z: number) => number;
  cam: DroneCameraFrame;
  look: Map3dLook;
  frame: number;
  fps: number;
  riders: readonly PaintedRiderState[];
  /** 發光軌跡的車頭里程；沒有人在路上為 null（軌跡不畫） */
  headDistM: number | null;
  /** 終點慶祝已進行的秒數（還沒到為負） */
  finishLocalSec: number;
  /** 全程俯瞰底圖要畫的都市、水域、主要道路（RecapMapLayer.overview）；沒有就只有地形與海 */
  overview?: RecapMapOverview;
  /** 無路線活動各車手自己的局部軌跡（有值時啟用各車手彗星粒子軌跡，不畫靜態計畫路線） */
  localTrails?: readonly LocalRiderTrail[];
  /** 個人版主角 riderId；團體版為 null */
  focusRiderId?: string | null;
  /** 唯一保留已騎過歷史軌跡線的車手 id（團體版＝領騎者或騎最遠者；個人版＝主角） */
  retainedTrailRiderId?: string | null;
}

export function Map3dWorld(props: Map3dWorldProps) {
  const { index, adapted, heightAt, cam, look, frame, fps, riders, headDistM, finishLocalSec, overview, localTrails, focusRiderId = null, retainedTrailRiderId = null } = props;
  const isFreeRide = Boolean(localTrails && localTrails.length > 0);
  const res = useMemo(() => createResources(), []);
  // 大範圍底圖：鏡頭第一次升到需要時才烘（騎乘段用不到），之後留著；場景或地形換了就重烘
  const baseRef = useRef<{ adapted: AdaptedPaintedScene; overview: RecapMapOverview | undefined; entry: BaseMapEntry } | null>(null);
  useEffect(
    () => () => {
      baseRef.current?.entry.map.texture.dispose();
      baseRef.current?.entry.geometry.dispose();
      baseRef.current?.entry.roads?.dispose();
      baseRef.current = null;
    },
    [adapted, heightAt, overview],
  );
  useEffect(
    () => () => {
      for (const e of res.tiles.values()) for (const d of e.disposables) d.dispose();
      res.tiles.clear();
    },
    [res],
  );

  const ribbon = useRouteRibbon(adapted, heightAt, !isFreeRide);
  const timeSec = frame / fps;

  const groundUnderCam = heightAt(cam.position[0], cam.position[2]);
  const aboveGround = Math.max(20, cam.position[1] - groundUnderCam);
  // 載入範圍與霧（T-20261201-03）：鏡頭俯角平時，圓心往車手前方移，霧拉遠到前方，見 viewRegion.ts
  const ov = cam.overview ?? 0;
  const region = planMap3dViewRegion({
    camPos: cam.position,
    camTarget: cam.target,
    yaw: cam.yaw,
    pitchDeg: cam.pitchDeg,
    subjectPos: cam.base,
    aboveGroundM: aboveGround,
    radiusMaxM: map3dLoadRadiusMaxM(index.groundCorridorM),
    overview: ov,
  });
  // 全程俯瞰（T-30-04 C）：分塊地面只剩一小塊，隨著升高讓它的淡出範圍縮小，由底下的粗網格地面接手（region 內處理）
  // 底圖從鏡頭高於地面約 0.8 km 起漸漸出現（比 overview 權重 1.5 km 起算早，分塊地面外圈就不會先露出一圈霧色）
  const baseK = smoothstepJs(800, 1800, aboveGround);
  let baseEntry: BaseMapEntry | null = null;
  if (baseK > 0) {
    const cur = baseRef.current;
    if (!cur || cur.adapted !== adapted || cur.overview !== overview) {
      cur?.entry.map.texture.dispose();
      cur?.entry.geometry.dispose();
      cur?.entry.roads?.dispose();
      baseRef.current = { adapted, overview, entry: buildBaseEntry(adapted, heightAt, overview) };
    }
    baseEntry = baseRef.current!.entry;
    const b = baseEntry.map.bounds;
    res.uniforms.uBaseMap.value = baseEntry.map.texture;
    res.uniforms.uBaseMin.value.set(b.minX, b.minZ);
    res.uniforms.uBaseSize.value.set(b.maxX - b.minX, b.maxZ - b.minZ);
  }
  res.uniforms.uBaseOn.value = baseEntry ? baseK : 0;
  res.uniforms.uSeaY.value = -adapted.originEleM;
  applyLook(res.uniforms, look, timeSec, region.fogNear, region.fogFar, [region.centerX, 0, region.centerZ], region.fadeNear, region.fadeFar);
  (res.trailMat.uniforms.uOverview as THREE.IUniform<number>).value = ov;
  (res.trailMat.uniforms.uFadeOff as THREE.IUniform<number>).value = ov;
  (res.routeMat.uniforms.uFadeOff as THREE.IUniform<number>).value = ov;
  res.uniforms.uHeadDist.value = headDistM ?? -1e6;

  // 天空顏色：白天藍、黃昏紫橘、夜景深藍紫
  {
    const w = look.weights;
    const horizon = res.skyMat.uniforms.uHorizon!.value as THREE.Vector3;
    const zenith = res.skyMat.uniforms.uZenith!.value as THREE.Vector3;
    horizon.set(look.fogColor[0], look.fogColor[1], look.fogColor[2]);
    zenith.set(
      0.3 * w.day + 0.26 * w.dusk + 0.02 * w.night,
      0.56 * w.day + 0.3 * w.dusk + 0.025 * w.night,
      0.9 * w.day + 0.58 * w.dusk + 0.11 * w.night,
    );
    // 星空與月亮（T-20261202-01）：白天不見、黃昏淡入；星空的天球地平線對齊畫面上地面消失的地方（見 sky.ts）；月亮在地平線下不畫
    const u = res.skyMat.uniforms;
    const vis = nightSkyVisibility(look.night);
    u.uStars!.value = vis;
    const dipRad = (skyHorizonDipDeg(aboveGround, region.frontEdgeFromCameraM, ov) * Math.PI) / 180;
    u.uDip!.value = dipRad;
    // 月亮畫在真實方向（T-20261202-02）：星空沿用 dip，月亮與太陽方向先轉 dip 抵銷，見 sky.ts moonShaderDirs
    const moon = look.moon;
    const dirs = moonShaderDirs(moon ? moon.dir : [0, 1, 0], look.sunDir, dipRad);
    (u.uMoonDir!.value as THREE.Vector3).set(dirs.moonDir[0], dirs.moonDir[1], dirs.moonDir[2]);
    u.uMoonOn!.value = moon && moon.up ? 1 : 0;
    u.uMoonIllum!.value = moon ? moon.illumination : 0;
    (u.uSunDir!.value as THREE.Vector3).set(dirs.sunDir[0], dirs.sunDir[1], dirs.sunDir[2]);
  }

  const tiles = ov >= 0.999 ? [] : tilesAround(region.centerX, region.centerZ, region.radius);
  const keep = new Set<string>();
  const groups: THREE.Group[] = [];
  const nearM = 820;
  for (const t of tiles) {
    const cx = (t.ix + 0.5) * MAP3D_TILE_SIZE_M;
    const cz = (t.iz + 0.5) * MAP3D_TILE_SIZE_M;
    const dist = Math.hypot(cx - cam.target[0], cz - cam.target[2]);
    // 近 1024、中 512；超過 1900 m（只有長途的載入範圍才會到）降到 256：那麼遠的地面在霧裡，省記憶體
    const px = dist < nearM ? MAP3D_TILE_TEXTURE_PX : dist < MAP3D_TILE_FAR_TEXTURE_FROM_M ? MAP3D_TILE_TEXTURE_PX / 2 : MAP3D_TILE_TEXTURE_PX / 4;
    const key = `${t.ix},${t.iz}@${px}`;
    keep.add(key);
    let entry = res.tiles.get(key);
    if (!entry) {
      entry = buildTile(res, index, heightAt, t.ix, t.iz, px, adapted.originEleM);
      res.tiles.set(key, entry);
    }
    entry.lastUsed = frame;
    groups.push(entry.group);
  }
  // 長途載入範圍變大時圖塊數超過 56，快取上限要跟著放大，否則每格都在重建圖塊
  pruneTiles(res, keep, Math.max(56, keep.size + 12));

  return (
    <>
      <DeterministicCamera pose={cam} heightAboveGroundM={aboveGround} />
      <mesh renderOrder={-10} frustumCulled={false} material={res.skyMat}>
        <sphereGeometry args={[5000, 24, 12]} />
      </mesh>
      {baseEntry && baseK > 0 && <mesh geometry={baseEntry.geometry} material={res.baseMat} frustumCulled={false} renderOrder={-5} />}
      {baseEntry?.roads && baseK > 0 && <mesh geometry={baseEntry.roads} material={res.roadMat} frustumCulled={false} renderOrder={-4} />}
      {groups.map((g) => (
        <primitive key={g.uuid} object={g} />
      ))}
      {isFreeRide && localTrails ? (
        <CometTrails
          trails={localTrails}
          riders={riders}
          retainedTrailRiderId={retainedTrailRiderId}
          subjectId={cam.subjectId}
          focusRiderId={focusRiderId}
          uniforms={res.uniforms}
          particleMat={res.cometParticleMat}
          headGlowMat={res.cometHeadGlowMat}
          heightAt={heightAt}
          timeSec={timeSec}
          overview={ov}
        />
      ) : ribbon ? (
        <PlannedRouteComets
          ribbon={ribbon}
          routeMat={res.routeMat}
          adapted={adapted}
          riders={riders}
          retainedTrailRiderId={retainedTrailRiderId}
          subjectId={cam.subjectId}
          focusRiderId={focusRiderId}
          uniforms={res.uniforms}
          particleMat={res.cometParticleMat}
          headGlowMat={res.cometHeadGlowMat}
          heightAt={heightAt}
          timeSec={timeSec}
          overview={ov}
        />
      ) : null}
      <FinishMarker adapted={adapted} heightAt={heightAt} localTimeSec={finishLocalSec} night={look.night} />
      {ov < 0.3 && (
        <Atmosphere
          uniforms={res.uniforms}
          particleMat={res.particleMat}
          cloudMat={res.cloudMat}
          center={cam.base}
          heightAt={heightAt}
          timeSec={timeSec}
        />
      )}
      <RiderDots riders={riders} subjectId={cam.subjectId} focusRiderId={focusRiderId} material={res.dotMat} />
    </>
  );
}
