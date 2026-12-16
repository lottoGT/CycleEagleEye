import { describe, expect, it } from 'vitest';
import { corridorTiles, RouteCorridor, sampleAlongRoute, withCumulativeDistance, withinCorridor } from './corridor.js';

const LAT0 = 24;
const kx = Math.cos((LAT0 * Math.PI) / 180) * 111_320;
/** 原點東 x 公尺、北 y 公尺 */
const at = (x: number, y = 0) => ({ lat: LAT0 + y / 111_320, lng: 121 + x / kx });

/** 往東 10 km，只有起訖兩點（BRouter 直線段也可能這麼稀） */
const straight = [{ ...at(0), distM: 0 }, { ...at(10_000), distM: 10_000 }];

/** 往東 5 km，北移 100 m 後折返往西（里程照平面距離給） */
const fold = [
  { ...at(0), distM: 0 },
  { ...at(5_000), distM: 5_000 },
  { ...at(5_000, 100), distM: 5_100 },
  { ...at(0, 100), distM: 10_100 },
];

describe('RouteCorridor', () => {
  it('分開折返前後的命中，路口相連的多個線段只算一次', () => {
    const c = new RouteCorridor(fold);
    const passes = c.locatePasses(at(2_000, 20), 200);
    expect(passes.map((h) => Math.round(h.routeDistM))).toEqual([2000, 8100]);
    expect(c.locatePasses(at(5_000, 50), 200)).toHaveLength(1);
    expect(c.locatePasses(at(2_000, 500), 200)).toEqual([]);
  });

  it('算出里程與垂直距離', () => {
    const c = new RouteCorridor(straight);
    const hit = c.locate(at(3_000, 120), 300)!;
    expect(hit.routeDistM).toBeCloseTo(3_000, -1);
    expect(hit.offRouteM).toBeCloseTo(120, 0);
    expect(c.locate(at(3_000, 400), 300)).toBeNull();
  });

  it('起點之前的點投影到起點，距離是到起點的直線距離', () => {
    const c = new RouteCorridor(straight);
    const hit = c.locate(at(-200), 300)!;
    expect(hit.routeDistM).toBe(0);
    expect(hit.offRouteM).toBeCloseTo(200, 0);
  });

  it('折返路線：同一個位置靠近兩段時取較近的一段', () => {
    const c = new RouteCorridor(fold);
    const nearOut = c.locate(at(2_000, 20), 300)!;
    expect(nearOut.routeDistM).toBeCloseTo(2_000, -1);
    const nearBack = c.locate(at(2_000, 90), 300)!;
    expect(nearBack.routeDistM).toBeCloseTo(5_100 + 3_000, -1);
  });

  it('距離幾乎一樣時取里程較小的', () => {
    const hit = new RouteCorridor(fold).locate(at(2_000, 50), 300)!;
    expect(hit.routeDistM).toBeCloseTo(2_000, -1);
  });

  it('空路線與單點路線', () => {
    expect(new RouteCorridor([]).locate(at(0), 100)).toBeNull();
    const one = new RouteCorridor([{ ...at(0), distM: 0 }]);
    expect(one.locate(at(50), 100)?.offRouteM).toBeCloseTo(50, 0);
  });
});

describe('withinCorridor', () => {
  it('篩出走廊內的點並依里程排序，保留原本欄位', () => {
    const items = [
      { id: 'far', ...at(1_000, 900) },
      { id: 'b', ...at(8_000, -50) },
      { id: 'a', ...at(2_000, 250) },
    ];
    const out = withinCorridor(straight, items, 300);
    expect(out.map((i) => i.id)).toEqual(['a', 'b']);
    expect(out[0]!.offRouteM).toBeCloseTo(250, 0);
  });
});

describe('withCumulativeDistance', () => {
  it('以大圓距離累積', () => {
    const r = withCumulativeDistance([at(0), at(1_000), at(1_000, 1_000)]);
    expect(r.map((p) => Math.round(p.distM))).toEqual([0, 999, 1998]);
  });
});

describe('corridorTiles', () => {
  it('長直線覆蓋沿線的每一格，沒有缺口', () => {
    const route = [at(0), at(30_000)];
    const tiles = corridorTiles(route, 300, 0.05);
    const xs = new Set(tiles.map((t) => Number(t.key.split(':')[1])));
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    expect(maxX - minX + 1).toBe(xs.size);
    // 30 km 約 0.295 度經度，至少 6 格
    expect(xs.size).toBeGreaterThanOrEqual(6);
    for (const t of tiles) {
      expect(t.north - t.south).toBeCloseTo(0.05, 6);
      expect(t.east - t.west).toBeCloseTo(0.05, 6);
    }
  });

  it('靠近格線時，緩衝區碰到的鄰格也要算', () => {
    // 緯度 24.05 正好是格線：路線在格線南邊 100 m，緩衝 300 m 會跨到北邊那格
    const south = 24.05 - 100 / 111_320;
    const tiles = corridorTiles([{ lat: south, lng: 121.01 }, { lat: south, lng: 121.02 }], 300, 0.05);
    expect(tiles.map((t) => t.key).sort()).toEqual(['0.05:2420:480', '0.05:2420:481']);
  });
});

describe('sampleAlongRoute', () => {
  it('每 everyM 一點且包含終點', () => {
    const s = sampleAlongRoute(straight, 3_000);
    expect(s.map((p) => Math.round(p.routeDistM))).toEqual([0, 3_000, 6_000, 9_000, 10_000]);
    expect(s.at(-1)!.lng).toBeCloseTo(at(10_000).lng, 6);
  });

  it('最後一段太短時以終點取代', () => {
    const s = sampleAlongRoute(straight, 4_900);
    expect(s.map((p) => Math.round(p.routeDistM))).toEqual([0, 4_900, 10_000]);
    const s2 = sampleAlongRoute(straight, 4_000);
    expect(s2.map((p) => Math.round(p.routeDistM))).toEqual([0, 4_000, 8_000, 10_000]);
    const s3 = sampleAlongRoute(straight, 9_000);
    expect(s3.map((p) => Math.round(p.routeDistM))).toEqual([0, 10_000]);
  });

  it('比間隔還短的路線只有起訖兩點', () => {
    expect(sampleAlongRoute(straight, 50_000).map((p) => Math.round(p.routeDistM))).toEqual([0, 10_000]);
  });
});
