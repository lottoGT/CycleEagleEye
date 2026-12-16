import { describe, expect, it } from 'vitest';
import { haversineM, type RoutePoint, type RouteTrafficSegment } from '@cgel/shared';
import {
  TRAFFIC_LANE_OFFSET_M,
  TRAFFIC_MAX_TOTAL_VEHICLES,
  TRAFFIC_STATUS_META,
  TrafficSimulator,
  allocateVehicleCounts,
  buildTrafficRouteRuns,
  computeSegmentVehicleCount,
  effectiveTrafficSpeedMps,
  hasActiveTrafficData,
  laneLateralOffsetM,
  locateTrafficVehicle,
  offsetLatLngLateral,
  trafficStatusColor,
} from './trafficSim.js';

function straightNorthRoute(totalM = 2000, stepM = 200): RoutePoint[] {
  const pts: RoutePoint[] = [];
  const dLatPerM = 1 / 111_320;
  for (let d = 0; d <= totalM; d += stepM) {
    pts.push({
      lat: 25.0 + d * dLatPerM,
      lng: 121.5,
      eleM: 100 + d * 0.05,
      distM: d,
      gradePct: 5,
    });
  }
  return pts;
}

const seg = (overrides: Partial<RouteTrafficSegment>): RouteTrafficSegment => ({
  startDistM: 0,
  endDistM: 1000,
  status: 'flowing',
  speedKmh: 60,
  volumePerMin: null,
  direction: 'same',
  source: 'live_section',
  updatedAt: 1_700_000_000_000,
  ...overrides,
});

describe('traffic status color scale & helpers', () => {
  it('uses distinct colors for all 5 statuses and dashed style only for closed', () => {
    const colors = Object.values(TRAFFIC_STATUS_META).map((m) => m.color);
    expect(new Set(colors).size).toBe(5);
    expect(trafficStatusColor('no_data')).not.toBe(trafficStatusColor('flowing'));
    expect(TRAFFIC_STATUS_META.closed.dashed).toBe(true);
    expect(TRAFFIC_STATUS_META.flowing.dashed).toBe(false);
    expect(TRAFFIC_STATUS_META.no_data.dashed).toBe(false);
  });

  it('hasActiveTrafficData detects whether at least one segment is not no_data', () => {
    expect(hasActiveTrafficData([])).toBe(false);
    expect(hasActiveTrafficData([seg({ status: 'no_data', direction: null, source: 'none' })])).toBe(false);
    expect(
      hasActiveTrafficData([
        seg({ status: 'no_data', direction: null, source: 'none' }),
        seg({ startDistM: 1000, endDistM: 1500, status: 'busy' }),
      ]),
    ).toBe(true);
  });
});

describe('buildTrafficRouteRuns', () => {
  it('splits route into contiguous runs, prefers same over opposite, and fills gaps with no_data', () => {
    const pts = straightNorthRoute(2000, 500);
    const segments: RouteTrafficSegment[] = [
      seg({ startDistM: 0, endDistM: 800, status: 'flowing', direction: 'same' }),
      seg({ startDistM: 0, endDistM: 800, status: 'congested', direction: 'opposite' }),
      seg({ startDistM: 800, endDistM: 1400, status: 'busy', direction: 'opposite' }),
      seg({ startDistM: 1400, endDistM: 1700, status: 'no_data', direction: null, source: 'none' }),
      seg({ startDistM: 1700, endDistM: 2000, status: 'closed', speedKmh: null, direction: 'same' }),
    ];

    const runs = buildTrafficRouteRuns(pts, segments);
    expect(runs.map((r) => [r.startDistM, r.endDistM, r.status, r.dashed])).toEqual([
      [0, 800, 'flowing', false],
      [800, 1400, 'busy', false],
      [1400, 1700, 'no_data', false],
      [1700, 2000, 'closed', true],
    ]);
    // 相鄰段落共用確切邊界距離，無斷隙
    for (let i = 0; i < runs.length - 1; i++) {
      expect(runs[i]!.points.at(-1)!.distM).toBeCloseTo(runs[i + 1]!.points[0]!.distM, 6);
    }
  });
});

describe('density & speed calculations', () => {
  it('returns 0 vehicles for no_data and closed segments', () => {
    expect(computeSegmentVehicleCount(seg({ status: 'no_data', direction: null }))).toBe(0);
    expect(computeSegmentVehicleCount(seg({ status: 'closed', speedKmh: null, volumePerMin: 20 }))).toBe(0);
    expect(computeSegmentVehicleCount(seg({ status: 'flowing', direction: null }))).toBe(0);
    expect(effectiveTrafficSpeedMps('closed', 50)).toBe(0);
    expect(effectiveTrafficSpeedMps('no_data', 50)).toBe(0);
  });

  it('uses schematic spacing (150 m / 80 m / 35 m) when volumePerMin is null', () => {
    expect(computeSegmentVehicleCount(seg({ startDistM: 0, endDistM: 1500, status: 'flowing', volumePerMin: null }))).toBe(10);
    expect(computeSegmentVehicleCount(seg({ startDistM: 0, endDistM: 800, status: 'busy', volumePerMin: null }))).toBe(10);
    expect(computeSegmentVehicleCount(seg({ startDistM: 0, endDistM: 700, status: 'congested', volumePerMin: null }))).toBe(20);
  });

  it('uses k = q / v * scale and caps per-km density when volumePerMin is provided', () => {
    // 60 veh/min => q = 1 veh/s; 36 km/h => v = 10 m/s => k = 0.1 veh/m => 100 veh/km * 0.35 = 35
    expect(
      computeSegmentVehicleCount(
        seg({ startDistM: 0, endDistM: 1000, status: 'busy', speedKmh: 36, volumePerMin: 60 }),
      ),
    ).toBe(35);
    // 極端高流量仍受每公里上限（35）限制
    expect(
      computeSegmentVehicleCount(
        seg({ startDistM: 0, endDistM: 1000, status: 'congested', speedKmh: 10, volumePerMin: 300 }),
      ),
    ).toBe(35);
    // 流量為 0 時不放車
    expect(
      computeSegmentVehicleCount(
        seg({ startDistM: 0, endDistM: 1000, status: 'flowing', speedKmh: 60, volumePerMin: 0 }),
      ),
    ).toBe(0);
  });

  it('caps total vehicles across the whole route at TRAFFIC_MAX_TOTAL_VEHICLES (400)', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      seg({
        startDistM: i * 1000,
        endDistM: (i + 1) * 1000,
        status: 'congested',
        speedKmh: 15,
        volumePerMin: null,
      }),
    );
    const counts = allocateVehicleCounts(many, TRAFFIC_MAX_TOTAL_VEHICLES);
    const sum = counts.reduce((a, b) => a + b, 0);
    expect(sum).toBe(TRAFFIC_MAX_TOTAL_VEHICLES);
    expect(counts.every((c) => c === 20)).toBe(true);
  });
});

describe('lateral offset & vehicle placement', () => {
  it('places same-direction cars to the right (+3.5 m) and opposite-direction cars to the left (-3.5 m)', () => {
    expect(laneLateralOffsetM('same')).toBe(TRAFFIC_LANE_OFFSET_M);
    expect(laneLateralOffsetM('opposite')).toBe(-TRAFFIC_LANE_OFFSET_M);

    const origin = { lat: 25.0, lng: 121.5 };
    // 往北（0°）：同向偏東（lng 變大）、對向偏西（lng 變小）
    const rightNorth = offsetLatLngLateral(origin, 0, laneLateralOffsetM('same'));
    const leftNorth = offsetLatLngLateral(origin, 0, laneLateralOffsetM('opposite'));
    expect(rightNorth.lng).toBeGreaterThan(origin.lng);
    expect(leftNorth.lng).toBeLessThan(origin.lng);
    expect(Math.abs(rightNorth.lat - origin.lat)).toBeLessThan(1e-7);
    expect(haversineM(origin, rightNorth)).toBeCloseTo(3.5, 1);
    expect(haversineM(origin, leftNorth)).toBeCloseTo(3.5, 1);

    // 往東（90°）：同向偏南（lat 變小）、對向偏北（lat 變大）
    const rightEast = offsetLatLngLateral(origin, 90, laneLateralOffsetM('same'));
    expect(rightEast.lat).toBeLessThan(origin.lat);
    expect(haversineM(origin, rightEast)).toBeCloseTo(3.5, 1);
  });

  it('interpolates route elevation + 1.5 m and reverses heading for opposite direction', () => {
    const pts = straightNorthRoute(1000, 500); // eleM: 100 -> 150
    const sameCar = locateTrafficVehicle(pts, 500, 'same');
    const oppCar = locateTrafficVehicle(pts, 500, 'opposite');
    expect(sameCar).not.toBeNull();
    expect(oppCar).not.toBeNull();
    expect(sameCar!.eleM).toBeCloseTo(126.5, 2); // 125 + 1.5
    expect(sameCar!.headingDeg).toBeCloseTo(0, 0);
    expect(oppCar!.headingDeg).toBeCloseTo(180, 0);
    expect(sameCar!.lng).toBeGreaterThan(oppCar!.lng);

    const flatCar = locateTrafficVehicle(pts, 500, 'same', { useRouteElevation: false });
    expect(flatCar!.eleM).toBeCloseTo(1.5, 4);
  });
});

describe('TrafficSimulator', () => {
  it('advances same cars forward and opposite cars backward in real seconds and wraps continuously', () => {
    const sim = new TrafficSimulator();
    sim.sync([
      seg({ startDistM: 0, endDistM: 1000, status: 'flowing', speedKmh: 72, direction: 'same' }), // 20 m/s
      seg({ startDistM: 0, endDistM: 1000, status: 'busy', speedKmh: 36, direction: 'opposite' }), // 10 m/s
    ]);
    const initialSame = sim.vehicles.filter((c) => c.direction === 'same').map((c) => ({ id: c.id, distM: c.distM }));
    const initialOpp = sim.vehicles.filter((c) => c.direction === 'opposite').map((c) => ({ id: c.id, distM: c.distM }));
    expect(initialSame.length).toBeGreaterThan(0);
    expect(initialOpp.length).toBeGreaterThan(0);

    sim.step(2); // 2 秒：same +40 m，opposite -20 m
    const afterSame = sim.vehicles.filter((c) => c.direction === 'same');
    const afterOpp = sim.vehicles.filter((c) => c.direction === 'opposite');

    for (let i = 0; i < initialSame.length; i++) {
      const expected = (initialSame[i]!.distM + 40) % 1000;
      expect(afterSame[i]!.distM).toBeCloseTo(expected, 5);
    }
    for (let i = 0; i < initialOpp.length; i++) {
      const expected = (initialOpp[i]!.distM - 20 + 1000) % 1000;
      expect(afterOpp[i]!.distM).toBeCloseTo(expected, 5);
    }
  });

  it('preserves existing cars without respawning when traffic updates, only adding/trimming delta', () => {
    const sim = new TrafficSimulator();
    sim.sync([seg({ startDistM: 0, endDistM: 1200, status: 'flowing', speedKmh: 60, direction: 'same' })]); // 8 cars
    sim.step(5);
    const before = sim.vehicles.map((c) => ({ id: c.id, distM: c.distM }));

    // 路況轉車多（密度提高到 15 台），原有 8 台應保留 ID 與位置，只更新速度並補新車
    sim.sync([seg({ startDistM: 0, endDistM: 1200, status: 'busy', speedKmh: 36, direction: 'same' })]);
    const kept = sim.vehicles.filter((c) => before.some((b) => b.id === c.id));
    expect(kept.length).toBe(before.length);
    for (const prev of before) {
      const cur = kept.find((c) => c.id === prev.id)!;
      expect(cur.distM).toBeCloseTo(prev.distM, 6);
      expect(cur.speedMps).toBeCloseTo(10, 4);
    }
    expect(sim.vehicles.length).toBe(15);

    // 若變為 closed 或 no_data，則清除車流
    sim.sync([seg({ startDistM: 0, endDistM: 1200, status: 'closed', speedKmh: null, direction: 'same' })]);
    expect(sim.vehicles).toHaveLength(0);
  });
});
