/** Run after render-real-map.ts with the same output dir. Requires ffmpeg.
 * Depth estimate at 1/4 resolution before HUD, riders, fog and postprocessing.
 * --baseline remeasures the pre-verge scene in before/ (CSV only).
 * Count distinct building and street-object meshes covering >=4 samples.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as THREE from 'three';
import { RecapScene, RecapMapLayer } from '@cgel/shared';
import { buildMapWorldIndex, generateTileTrees, tilesAround, tileId } from '../src/map3d/world.js';
import { buildBuildingsMesh, buildTerrainTileMesh, makeHeightAt } from '../src/map3d/geometry.js';
import { map3dLoadRadiusMaxM } from '../src/map3d/constants.js';
import { planMap3dViewRegion } from '../src/map3d/viewRegion.js';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { buildMap3dTimeline } from '../src/map3d/uniformTimeline.js';
import { computeDroneCameraTrack, DRONE_PRESET_MAP3D } from '../src/shared/droneCamera.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import { buildingOcclusionFactor, type BuildingBounds3D } from '../src/painted/buildingOcclusion.js';
import { createShadeTree, createVergeLamp, vergePlan } from '../src/painted/verge.js';
import { buildRoadsidePlan } from '../src/painted/roadsideAssets.js';

const out = process.argv[2]!;
const suffix = process.argv.includes('--v2') ? '-v2' : '';
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(out, 'work' + suffix, name + '.json'), 'utf8'));
const scene = RecapScene.parse(read('scene'));
const adapted = adaptMap3dScene(scene, null, false);
const world = buildMapWorldIndex(RecapMapLayer.parse(read('map')), adapted);
const roadside = buildRoadsidePlan(adapted, !!suffix && !!world.roads.length);
const { heights, occupied } = roadside;
const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
const painted = computePaintedCameraTrack(adapted, buildPaintedTimeline(scene, 30, adapted), { mapIndex: suffix ? world : null });
const baseline = process.argv.includes('--baseline');
const verge = baseline ? null : vergePlan(world, adapted, roadside, painted);
const drone = computeDroneCameraTrack(adapted, buildMap3dTimeline(scene, 30, adapted, {}), {
  riderId: null, heightAt, preset: DRONE_PRESET_MAP3D,
}).filter(f => f.segment === 'ride');

const pairs = painted.filter(p => p.closeup).map(p => {
  const rider = p.trackingRiders!.find(r => r.id === p.subjectId)!;
  const delta = (d: typeof drone[number]) => Math.abs(d.subjectDistM - rider.distM);
  const d = drone.reduce((a, b) => delta(a) < delta(b) ? a : b);
  return { p, rider, d, error: delta(d) };
});
for (const shot of Object.values(Object.groupBy(pairs, row => row.rider.id))) {
  const { p, rider, d, error } = shot!.reduce((a, b) => a.error < b.error ? a : b);
  console.log(p.frame, rider.distM, d.frame, d.subjectDistM, error);
  if (!baseline && !process.argv.includes('--measure-only')) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(out, 'recap-painted' + suffix + '.mp4'),
      '-i', path.join(out, 'recap-map3d' + suffix + '.mp4'), '-filter_complex',
      `[0:v]trim=start_frame=${p.frame},setpts=PTS-STARTPTS[l];[1:v]trim=start_frame=${d.frame},setpts=PTS-STARTPTS[r];[l][r]hstack`,
      '-frames:v', '1', path.join(out, `compare-${Math.round(rider.distM)}m${suffix}.png`)]);
  }
}

type Kind = 'ground' | 'building' | 'tree' | 'lamp' | 'shade';
type Mesh = {
  kind: Kind; xyz: ArrayLike<number>; indices?: ArrayLike<number>; bounds?: BuildingBounds3D;
};
const cache = new Map<string, Mesh[]>();
function tile(ix: number, iz: number, paint: boolean) {
  const key = tileId(ix, iz);
  const cached = cache.get(key + paint);
  if (cached) return cached;
  const h = paint ? heights.carvedAt : heightAt;
  const ground = buildTerrainTileMesh(ix, iz, h);
  const meshes: Mesh[] = [{ kind: 'ground', xyz: ground.positions, indices: ground.indices }];
  const ranges: Array<{ start: number; count: number; bounds: BuildingBounds3D }> = [];
  const block = buildBuildingsMesh((world.tiles.get(key)?.buildings ?? []).map(i => world.buildings[i]!), h, 1,
    undefined, (building, start, count, baseY, topY) => ranges.push({ start, count, bounds: { building, baseY, topY } }));
  for (const { start, count, bounds } of ranges) {
    meshes.push({ kind: 'building', xyz: block.positions.subarray(start * 3, (start + count) * 3), bounds });
  }
  const types = [new THREE.ConeGeometry(2.5, 10, 6).translate(0, 6.2, 0),
    new THREE.IcosahedronGeometry(3.6, paint && suffix ? 1 : 0).scale(1, 0.95, 1).translate(0, 6.4, 0)];
  if (paint && verge) {
    for (const item of verge.items.get(key) ?? []) {
      const g = (item.kind === 'lamp' ? createVergeLamp() : createShadeTree())
        .scale(item.scale, item.scale, item.scale).rotateY(item.rotY).translate(item.x, item.y, item.z);
      meshes.push({ kind: item.kind, xyz: g.getAttribute('position').array });
    }
  }
  for (const t of generateTileTrees(world, ix, iz)) {
    if (paint && (heights.distToRouteSq(t.x, t.z) <= 49 || occupied(t.x, t.z) || (verge && !verge.clearForTree(t.x, t.z)))) continue;
    const geo = types[t.kind]!.clone().rotateY(t.tint * 6.283)
      .scale(t.scale, t.scale * (0.9 + t.tint * 0.3), t.scale)
      .translate(t.x, h(t.x, t.z) - (paint ? 0.3 : 0.4), t.z);
    if (paint && verge) {
      const trunk = new THREE.CylinderGeometry(0.23, 0.4, 5.3, 6).translate(0, 2.55, 0)
        .scale(t.scale, t.scale * (0.9 + t.tint * 0.3), t.scale).translate(t.x, h(t.x, t.z) - 0.3, t.z);
      const crown = geo.index ? geo.toNonIndexed() : geo;
      meshes.push({ kind: 'tree', xyz: Float32Array.from([...crown.getAttribute('position').array,
        ...trunk.toNonIndexed().getAttribute('position').array]) });
    } else {
      meshes.push({ kind: 'tree', xyz: geo.getAttribute('position').array, indices: geo.index?.array });
    }
  }
  cache.set(key + paint, meshes);
  return meshes;
}

const W = 270, H = 480;
const depth = new Float32Array(W * H), owner = new Int32Array(W * H);
let screen = new Float64Array(0);
function draw(mesh: Mesh, matrix: number[], id: number, occ: number) {
  const { xyz, indices } = mesh;
  if (screen.length < xyz.length) screen = new Float64Array(xyz.length);
  const shrink = occ * occ * (3 - 2 * occ);
  const bottom = (mesh.bounds?.baseY ?? 0) - 0.5;
  for (let i = 0; i < xyz.length; i += 3) {
    const x = xyz[i]!, y = xyz[i + 1]! * (1 - shrink) + shrink * bottom, z = xyz[i + 2]!;
    const w = matrix[3]! * x + matrix[7]! * y + matrix[11]! * z + matrix[15]!;
    screen[i] = (1 + (matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!) / w) * W / 2;
    screen[i + 1] = (1 - (matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!) / w) * H / 2;
    screen[i + 2] = 1 / w;
  }
  // Barycentric interpolation of reciprocal depth. Skip triangles crossing the eye plane.
  const n = indices?.length ?? xyz.length / 3;
  for (let i = 0; i < n; i += 3) {
    const a = 3 * (indices?.[i] ?? i), b = 3 * (indices?.[i + 1] ?? i + 1), c = 3 * (indices?.[i + 2] ?? i + 2);
    const ax = screen[a]!, ay = screen[a + 1]!, az = screen[a + 2]!;
    const bx = screen[b]!, by = screen[b + 1]!, bz = screen[b + 2]!;
    const cx = screen[c]!, cy = screen[c + 1]!, cz = screen[c + 2]!;
    if (Math.min(az, bz, cz) <= 0) continue;
    const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), right = Math.min(W - 1, Math.max(ax, bx, cx));
    if (left > right) continue;
    const top = Math.max(0, Math.ceil(Math.min(ay, by, cy))), end = Math.min(H - 1, Math.max(ay, by, cy));
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area) continue;
    for (let y = top; y <= end; y++) for (let x = left; x <= right; x++) {
      const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area;
      const v = ((y - ay) * (bx - ax) - (x - ax) * (by - ay)) / area;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const z = (1 - u - v) * az + u * bz + v * cz;
      const k = y * W + x;
      if (z > depth[k]!) {
        depth[k] = z;
        owner[k] = id;
      }
    }
  }
}

function counts({ p, rider, d }: typeof pairs[number], paint: boolean) {
  const cam = paint ? p : d;
  const camera = new THREE.PerspectiveCamera(cam.fov, W / H);
  camera.position.set(...cam.position);
  camera.lookAt(...cam.target);
  camera.updateMatrixWorld();
  const matrix = camera.projectionMatrix.multiply(camera.matrixWorldInverse).elements;
  const region = planMap3dViewRegion({
    camPos: d.position, camTarget: d.target, subjectPos: d.base, yaw: d.yaw, pitchDeg: d.pitchDeg,
    aboveGroundM: Math.max(20, d.position[1] - heightAt(d.position[0], d.position[2])),
    radiusMaxM: map3dLoadRadiusMaxM(world.groundCorridorM), overview: 0,
  });
  const tiles = paint ? tilesAround(p.target[0], p.target[2], 850).slice(0, 20)
    : tilesAround(region.centerX, region.centerZ, region.radius);
  const meshes = tiles.flatMap(t => tile(t.ix, t.iz, paint));
  owner.fill(-1);
  depth.fill(0);
  meshes.forEach((m, i) => {
    const occ = paint && m.bounds ? buildingOcclusionFactor(p.position,
      [rider.worldX, rider.worldY + 2, rider.worldZ], m.bounds) : 0;
    if (occ <= 0.92) draw(m, matrix, i, occ);
  });
  const pixels = new Uint32Array(meshes.length);
  const near = new Uint32Array(meshes.length);
  for (let i = 0; i < owner.length; i++) {
    const id = owner[i]!;
    if (id < 0) continue;
    pixels[id]!++;
    if (depth[i]! >= 1 / 60) near[id]!++;
  }
  const count = (kind: Kind) => meshes.filter((m, i) => m.kind === kind && pixels[i]! >= 4).length;
  const counts = [count('building'), count('tree')];
  if (paint) counts.push(count('shade'), count('lamp'),
    meshes.filter((m, i) => m.kind !== 'building' && m.kind !== 'ground' && near[i]! >= 4).length);
  return counts;
}
const rows = pairs.map(pair => [pair.p.frame, pair.rider.distM, ...counts(pair, true),
  pair.d.frame, pair.d.subjectDistM, ...counts(pair, false)]);
const header = 'paintedFrame,paintedM,buildings,trees,shadeTrees,lamps,roadsideWithin60mDepth,map3dFrame,map3dM,map3dBuildings,map3dTrees';
fs.writeFileSync(path.join(out, baseline ? 'before' : '.', 'visibility' + suffix + '.csv'), [header, ...rows.map(r => r.join(','))].join('\n') + '\n');

if (suffix && !process.argv.includes('--measure-only')) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(out, 'recap-painted' + suffix + '.mp4'),
    '-vf', `trim=start_frame=${painted.length - 1}`, '-frames:v', '1', path.join(out, 'overview' + suffix + '.png')]);
}
