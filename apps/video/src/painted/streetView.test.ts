import { expect, it } from 'vitest';
import { buildMapWorldIndex, type MapWorldIndex } from '../map3d/world.js';
import { streetView } from './streetView.js';
import { buildReadmeShowcaseSceneFixture } from './fixtures/readmeShowcaseScene.js';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { buildPaintedTimeline } from './timeline.js';
import { wrapAngleRad } from '../toon/cameraDirector.js';

const origin = { originLat: 0, originLng: 0, metersPerDegLat: 1, metersPerDegLng: 1 };
const north = { worldX: 0, worldZ: 0, sample: { yaw: Math.PI } };
const block = (x: number, y: number, heightM: number) => ({
  heightM, heightSource: 'tag' as const,
  ring: [[y, x], [y + 4, x], [y + 4, x + 4], [y, x + 4]] as [number, number][],
});
const map = (buildings: ReturnType<typeof block>[]) => buildMapWorldIndex({
  buildings, areas: [], roads: [], truncated: false, attributions: [],
}, origin);
const angle = (w: MapWorldIndex) => streetView(w, [north], 1, false)?.angle;

it('prefers closer or taller buildings and lets a dense block outweigh open water', () => {
  expect(angle(map([]))).toBeUndefined();
  expect(angle(map([block(-80, 80, 7), block(30, 30, 7)]))).toBeLessThan(0);
  expect(angle(map([block(-40, 40, 7), block(36, 40, 35)]))).toBeLessThan(0);
  const w = buildMapWorldIndex({
    buildings: [], roads: [], truncated: false, attributions: [],
    areas: [{ kind: 'water', ring: [[0, -5], [0, -320], [320, -320], [320, -5]] }],
  }, origin);
  expect(angle(w)).toBeGreaterThan(0);
  w.areas[0]!.holes = [w.areas[0]!.ring];
  expect(angle(w)).toBeUndefined();
  w.areas[0]!.holes = [];
  const city = map(Array.from({ length: 16 }, (_, i) => block(32 + i * 5, 32 + i * 5, 15)));
  city.areas = w.areas;
  for (const tile of city.tiles.values()) tile.areas = [0];
  expect(streetView(city, [north], 1, false)).toMatchObject({ dense: true, angle: expect.any(Number) });
  expect(angle(city)).toBeLessThan(0);
});

it('keeps the street on the same side through each close-up without changing its clock', () => {
  const scene = buildReadmeShowcaseSceneFixture();
  const adapted = adaptMap3dScene(scene, null, false);
  const timeline = buildPaintedTimeline(scene, 30, adapted);
  const world = buildMapWorldIndex({
    buildings: Array.from({ length: 220 }, (_, i) => {
      const b = block(80, i * 10, 12);
      b.ring = b.ring.map(([lat, lng]) => [lat / 111195, lng / 111195]);
      return b;
    }), areas: [], roads: [], truncated: false, attributions: [],
  }, adapted);
  const base = computePaintedCameraTrack(adapted, timeline);
  const frames = computePaintedCameraTrack(adapted, timeline, { mapIndex: world });
  expect(frames.map(f => f.clock)).toEqual(base.map(f => f.clock));
  const closeups = frames.filter(f => f.closeup);
  expect(closeups.length).toBeGreaterThan(30);
  for (const f of closeups) {
    const rider = f.trackingRiders!.find(r => r.id === f.subjectId)!;
    expect(wrapAngleRad(f.viewYaw - rider.sample.yaw)).toBeLessThan(0);
  }
});
