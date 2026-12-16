import { describe, expect, it } from 'vitest';
import { haversineM, type LatLng } from './geo.js';
import { pointAtDistance, projectOntoRoute, type ProjectionAnchor, type RouteVertex } from './routeProjection.js';

/** 依序連接經緯度，補上累積里程 */
function buildRoute(coords: LatLng[]): RouteVertex[] {
  let d = 0;
  return coords.map((c, i) => {
    if (i > 0) d += haversineM(coords[i - 1] as LatLng, c);
    return { ...c, distM: d, eleM: 10 + i, gradePct: 0 };
  });
}

/** 在 (lat0, lng0) 東邊 dx、北邊 dy 公尺的點 */
function offset(origin: LatLng, dxM: number, dyM: number): LatLng {
  return {
    lat: origin.lat + dyM / 111_320,
    lng: origin.lng + dxM / (111_320 * Math.cos((origin.lat * Math.PI) / 180)),
  };
}

const O = { lat: 25.03, lng: 121.56 };

describe('projectOntoRoute', () => {
  const straight = buildRoute([O, offset(O, 1000, 0), offset(O, 2000, 0)]);

  it('projects a point beside a straight road', () => {
    const p = projectOntoRoute(straight, offset(O, 750, 30), { ts: 0 });
    expect(p).not.toBeNull();
    expect(p!.routeDistM).toBeCloseTo(750, -1);
    expect(p!.offsetM).toBeCloseTo(30, 0);
  });

  it('returns null when farther than ~100 m from the route', () => {
    expect(projectOntoRoute(straight, offset(O, 500, 150), { ts: 0 })).toBeNull();
    expect(projectOntoRoute(straight, offset(O, 500, 90), { ts: 0 })).not.toBeNull();
  });

  it('does not search the whole route when an anchor is given', () => {
    // 有 anchor 在 100 m、只過了 1 秒，1900 m 處的點不在搜尋視窗內
    const anchor: ProjectionAnchor = { routeDistM: 100, ts: 0 };
    expect(projectOntoRoute(straight, offset(O, 1900, 0), { anchor, ts: 1000 })).toBeNull();
    // 過了很久（例如斷線 2 分鐘）視窗放寬
    expect(projectOntoRoute(straight, offset(O, 1900, 0), { anchor, ts: 120_000 })?.routeDistM).toBeCloseTo(1900, -1);
  });

  it('stays on the outbound leg of an out-and-back until the turnaround', () => {
    // 往東 1 km 再原路折返
    const route = buildRoute([O, offset(O, 500, 0), offset(O, 1000, 0), offset(O, 500, 0.5), offset(O, 0, 1)]);
    let anchor: ProjectionAnchor | null = null;
    const seen: number[] = [];
    // 每 5 秒前進 40 m（8 m/s），沒有回報速度（手機），全程 2 km
    for (let step = 0; step <= 50; step++) {
      const along = step * 40;
      const x = along <= 1000 ? along : 2000 - along;
      const ts = step * 5000;
      const p = projectOntoRoute(route, offset(O, x, 0), { anchor, ts });
      expect(p, `step ${step}`).not.toBeNull();
      anchor = { routeDistM: p!.routeDistM, ts };
      seen.push(p!.routeDistM);
    }
    // 每一步都接近真實里程，且從不大幅倒退
    seen.forEach((d, step) => expect(Math.abs(d - step * 40), `step ${step}`).toBeLessThan(30));
  });

  it('keeps following the right leg through a figure-eight crossing', () => {
    // 先往東 600 m、往北、往西繞回，從南往北穿過第一段（在 x=300 交叉）
    const route = buildRoute([
      offset(O, 0, 0),
      offset(O, 600, 0),
      offset(O, 600, 300),
      offset(O, 300, 300),
      offset(O, 300, -300),
      offset(O, 0, -300),
    ]);
    const crossing = offset(O, 300, 0);
    // 第一次經過（里程約 300）
    const first = projectOntoRoute(route, crossing, { anchor: { routeDistM: 280, ts: 0 }, ts: 2500, speedMps: 8 });
    expect(first!.routeDistM).toBeCloseTo(300, -1);
    // 第二次經過（里程約 600+300+300+300 = 1500）
    const second = projectOntoRoute(route, crossing, { anchor: { routeDistM: 1480, ts: 0 }, ts: 2500, speedMps: 8 });
    expect(second!.routeDistM).toBeCloseTo(1500, -1);
  });

  it('uses heading to pick the leg on a first fix over overlapping legs', () => {
    const route = buildRoute([O, offset(O, 1000, 0), offset(O, 0, 1)]);
    const goingEast = projectOntoRoute(route, offset(O, 400, 0), { ts: 0, headingDeg: 90 });
    expect(goingEast!.routeDistM).toBeCloseTo(400, -1);
    const goingWest = projectOntoRoute(route, offset(O, 400, 0), { ts: 0, headingDeg: 270 });
    expect(goingWest!.routeDistM).toBeCloseTo(1600, -1);
    // 沒有方向時取里程較小的
    expect(projectOntoRoute(route, offset(O, 400, 0), { ts: 0 })!.routeDistM).toBeCloseTo(400, -1);
  });
});

describe('pointAtDistance', () => {
  it('interpolates position and elevation, clamped to the ends', () => {
    const route = buildRoute([O, offset(O, 1000, 0)]);
    const mid = pointAtDistance(route, 500)!;
    expect(haversineM(mid, offset(O, 500, 0))).toBeLessThan(1);
    expect(mid.eleM).toBeCloseTo(10.5);
    expect(mid.headingDeg).toBeCloseTo(90, 0);
    expect(haversineM(pointAtDistance(route, 5000)!, offset(O, 1000, 0))).toBeLessThan(1);
  });
});
