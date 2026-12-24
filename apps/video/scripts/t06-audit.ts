// Independent coverage checks on the actual painted camera track, including group members.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RecapMapLayer, RecapScene } from '@cgel/shared';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { buildMapWorldIndex } from '../src/map3d/world.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import { paintedRoadScene } from '../src/painted/riderMotion.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { projectToScreen } from '../src/shared/droneCamera.js';

const out = process.argv[2]!;
assert(path.isAbsolute(out));
for (const key of 'ADCB') {
  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(out, 'work', key, file + '.json'), 'utf8'));
  const scene = RecapScene.parse(read('scene'));
  const adapted = paintedRoadScene(adaptMap3dScene(scene, null, false));
  const mapIndex = buildMapWorldIndex(RecapMapLayer.parse(read('map')), adapted);
  const tl = buildPaintedTimeline(scene, 30, adapted);
  const track = computePaintedCameraTrack(adapted, tl, { mapIndex });
  const distances = new Map<string, number[]>();
  const peaks = (tl.summitSpotlights ?? []).map((s) => s.slots.flatMap((slot) => slot.riders.map((r) => r.riderId)));
  const missing: number[] = [],
    clipped: number[] = [];
  let samples = 0;
  for (const [frame, cam] of track.entries()) {
    const active = (cam.sceneRiders ?? []).filter((r) => r.active && r.opacity > 0.05);
    for (const rider of active) {
      const arr = distances.get(rider.id) ?? [];
      arr.push(rider.distM);
      distances.set(rider.id, arr);
    }
    if (!cam.summitSpotlight) continue;
    const expected = cam.summitSpotlight.riders.map((r) => r.riderId);
    if (expected.length !== active.length || active.some((r) => !expected.includes(r.id))) missing.push(frame);
    for (const r of active) {
      samples++;
      for (const along of [-2.3, 2.3])
        for (const y of [r.worldY, r.worldY + 4.6]) {
          const pt = projectToScreen(
            cam,
            [r.worldX + along * Math.sin(r.sample.yaw), y, r.worldZ + along * Math.cos(r.sample.yaw)],
            1080,
            1920,
          );
          if (pt.depth <= 0 || pt.x < 0 || pt.x > 1080 || pt.y < 340 || pt.y > 1510) clipped.push(frame);
        }
    }
  }
  const ranges = Object.fromEntries([...distances].map(([id, arr]) => [id, [Math.min(...arr), Math.max(...arr)]]));
  console.log(key, peaks, samples, missing.length, clipped.length, ranges.B7, ranges.D4);
  const expectedCounts: Record<string, number[]> = { A: [], B: [8, 7], C: [], D: [20] };
  assert.deepEqual(
    peaks.map((ids) => new Set(ids).size),
    expectedCounts[key],
  );
  assert.equal(distances.size, scene.riders.length);
  assert.deepEqual(missing, []);
  assert.deepEqual(clipped, []);
  if (key === 'B') {
    assert(!peaks[1]!.includes('B7'));
    assert(ranges.B7![1]! <= scene.tracks.find((t) => t.riderId === 'B7')!.points.at(-1)!.distM!);
  }
  if (key === 'D') {
    const last = scene.route!.at(-1)!.distM;
    assert(ranges.D4![0]! >= 300 && ranges.D4![1]! <= last - 300);
  }
  fs.writeFileSync(
    path.join(out, key + '-coverage.json'),
    JSON.stringify({ peaks, samples, missing, clipped, ranges }, null, 2),
  );
}
