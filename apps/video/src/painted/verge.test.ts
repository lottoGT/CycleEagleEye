import { expect, it } from 'vitest';
import { buildMapWorldIndex } from '../map3d/world.js';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { buildReadmeShowcaseSceneFixture } from './fixtures/readmeShowcaseScene.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { buildRoadsidePlan } from './roadsideAssets.js';
import { buildPaintedTimeline } from './timeline.js';
import { trackingCorridor } from './closeups.js';
import { vergePlan } from './verge.js';

const scene = buildReadmeShowcaseSceneFixture();
const adapted = adaptMap3dScene(scene, null, false);
const cameras = computePaintedCameraTrack(adapted, buildPaintedTimeline(scene, 30, adapted));
const roadside = buildRoadsidePlan(adapted);
const points = scene.route!.map(p => [p.lat, p.lng] as [number, number]);
const empty = { roads: [], areas: [], buildings: [], attributions: [], truncated: false };

it('places decorative trees and lamps only on mapped verges, outside the tracking corridor', () => {
  const world = buildMapWorldIndex({ ...empty, roads: [{ kind: 'cycleway', points }] }, adapted);
  const plan = vergePlan(world, adapted, roadside, cameras);
  const items = [...plan.items.values()].flat();
  expect(new Set(items.map(i => i.kind))).toEqual(new Set(['lamp', 'shade']));
  const crowns = items.filter(i => i.kind === 'shade');
  expect(crowns.every(i => i.scale >= 0.84 && i.scale <= 1.12)).toBe(true);
  expect(new Set(crowns.map(i => i.scale)).size).toBeGreaterThan(1);
  expect(new Set(crowns.map(i => i.warmth)).size).toBeGreaterThan(1);
  expect(vergePlan(world, adapted, roadside, cameras).items).toEqual(plan.items);
  for (const { x, y, z } of items) {
    expect(plan.inShot(x, z)).toBe(false);
    expect(roadside.heights.distToRouteSq(x, z)).toBeGreaterThanOrEqual(49);
    expect(y).toBe(roadside.heights.carvedAt(x, z));
  }
  expect(vergePlan(buildMapWorldIndex(empty, adapted), adapted, roadside, cameras).items.size).toBe(0);
});

it('keeps grass and decorations clear of mapped water and roads even across tile boundaries', () => {
  const world = buildMapWorldIndex({ ...empty, roads: [{ kind: 'cycleway', points }],
    areas: [{ kind: 'water', ring: [[-0.01, -0.01], [0.03, -0.01], [0.03, 0.01], [-0.01, 0.01]] }] }, adapted);
  const plan = vergePlan(world, adapted, roadside, cameras);
  expect(plan.items.size).toBe(0);
  for (const p of adapted.route) expect(plan.blocked(p.x, p.z)).toBe(true);
});

it('includes negative cells and both endpoints in camera clearance', () => {
  const blocked = trackingCorridor([{ position: [-33, 4, -32], target: [34, 0, -32], clock: { tracking: true } }]);
  expect(blocked(-39, -32)).toBe(true);
  expect(blocked(40, -32)).toBe(true);
  expect(blocked(0, -26)).toBe(true);
  expect(blocked(0, -25)).toBe(false);
});
