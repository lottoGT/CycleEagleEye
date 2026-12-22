import { expect, it } from 'vitest';
import { indexObstacles, placePowerLines, streetObstacles, wirePoints } from './powerLines.js';
import { PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';

const route = Array.from({ length: 101 }, (_, i) => ({
  x: i * 10, z: 0, y: 0, eleM: 0, segmentDistM: i * 10, totalDistM: i * 10, totalGainM: 0,
}));
const scene = { route, totalRouteDistM: 1000, zones: [
  { zone: 'urban' as const, fromDistM: 0, toDistM: 400 },
  { zone: 'plain' as const, fromDistM: 400, toDistM: 800 },
  { zone: 'mountain' as const, fromDistM: 800, toDistM: 1000 },
] };
const heights = { carvedAt: (x: number) => x / 10, distToRouteSq: (_x: number, z: number) => z * z };
const plan = () => placePowerLines(scene, heights, indexObstacles([]));

it('市區、平地同一側每 30–50 m，跨區連續，電線下垂且全段離地超過 6 m', () => {
  const spans = plan();
  expect(spans).toEqual(plan());
  expect(spans.length).toBeGreaterThan(17);
  for (const [i, { a, b, wires }] of spans.entries()) {
    if (i) expect(a).toBe(spans[i - 1]!.b);
    expect(b.distM).toBeLessThan(800);
    expect(b.distM - a.distM).toBeGreaterThanOrEqual(30);
    expect(b.distM - a.distM).toBeLessThanOrEqual(50);
    expect(a.z).toBeGreaterThan(PAINTED_ROAD_HALF_WIDTH_M);
    expect(wires).toHaveLength(2);
    for (const wire of wires) {
      expect(wire[5]!.y).toBeLessThan((wire[0]!.y + wire.at(-1)!.y) / 2);
      for (const p of wire) expect(p.y - heights.carvedAt(p.x)).toBeGreaterThanOrEqual(6);
    }
  }
});

it('路面隆起時不拉線，髮夾彎另一段道路占用路肩時不放電桿', () => {
  const { a, b } = plan()[0]!;
  expect(wirePoints(a, b, 0.56, x => heights.carvedAt(x) + (x > 23 && x < 25 ? 4 : 0))).toBeNull();
  expect(placePowerLines(scene, { ...heights, distToRouteSq: () => 0 }, indexObstacles([]))).toEqual([]);
});

it('電線不穿過跨格建物，安全路段仍有電桿', () => {
  const blocked = indexObstacles([{
    id: 1, heightM: 12, heightSource: 'default', cx: 128, cz: 7,
    minX: 127, maxX: 129, minZ: 4, maxZ: 10, ring: new Float32Array([127,4,129,4,129,10,127,10]),
  }]);
  const spans = placePowerLines(scene, heights, blocked);
  expect(spans.some(s => s.b.x < 127)).toBe(true);
  expect(spans.some(s => s.a.x > 129)).toBe(true);
  expect(spans.every(({ a, b }) => b.x < 127 || a.x > 129)).toBe(true);
});

it('無外框的獨立教堂同樣阻擋電線，平面圖標不阻擋', () => {
  const place = { name: null, x: 192, y: 0, z: 6.6 };
  const blocks = streetObstacles([], [[
    { ...place, kind: 'church' }, { ...place, kind: 'convenience_store', x: 250 },
    { ...place, kind: 'temple', modeled: true },
  ]]);
  expect(blocks).toHaveLength(1);
  const spans = placePowerLines(scene, heights, indexObstacles(blocks));
  expect(spans.every(({ a, b }) => b.x < 188.5 || a.x > 195.5)).toBe(true);
  expect(spans.some(({ a, b }) => a.x < 250 && b.x > 250)).toBe(true);
});
