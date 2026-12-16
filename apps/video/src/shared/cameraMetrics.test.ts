import { describe, expect, it } from 'vitest';
import type { ToonRoutePoint } from '../toon/types.js';
import { backgroundJitterStats, bearingDiffDeg, directionChangeDeg, displacementSpikes, forwardBearing, forwardVisibleDistanceM, rayGroundHit, screenRayDirection, segmentBlockedByTerrain, yawAccelStats, yawErrorStats, yawMotionStats } from './cameraMetrics.js';
import { projectToScreen } from './droneCamera.js';

/** 往北（-z）1 km，再右轉往東 1 km，再往東；x 向東、z 向南 */
function lRoute(): ToonRoutePoint[] {
  const pts: Array<[number, number]> = [];
  for (let z = 0; z >= -2000; z -= 50) pts.push([0, z]);
  for (let x = 50; x <= 2000; x += 50) pts.push([x, -2000]);
  let dist = 0;
  return pts.map(([px, pz], i) => {
    if (i > 0) dist += Math.hypot(px - pts[i - 1]![0], pz - pts[i - 1]![1]);
    return { x: px, y: 0, z: pz, eleM: 0, segmentDistM: dist, totalGainM: 0 } as unknown as ToonRoutePoint;
  });
}
const NORTH = Math.PI; // atan2(0, -1)
const EAST = Math.PI / 2;

describe('相鄰方位夾角', () => {
  it('取最短夾角（跨 ±180°）', () => {
    expect(bearingDiffDeg(Math.PI - 0.01, -Math.PI + 0.01)).toBeCloseTo((0.02 * 180) / Math.PI, 3);
    expect(bearingDiffDeg(0, Math.PI / 2)).toBeCloseTo(90, 6);
  });
});

describe('前後 300 m 的平均前進方向', () => {
  const route = lRoute();
  const total = route[route.length - 1]!.segmentDistM;
  it('直線上就是行進方向；轉角處介於兩段之間', () => {
    expect(bearingDiffDeg(forwardBearing(route, total, 500)!, NORTH)).toBeLessThan(0.1);
    expect(bearingDiffDeg(forwardBearing(route, total, 3000)!, EAST)).toBeLessThan(0.1);
    const corner = forwardBearing(route, total, 2000)!;
    expect(bearingDiffDeg(corner, NORTH)).toBeGreaterThan(30);
    expect(bearingDiffDeg(corner, EAST)).toBeGreaterThan(30);
  });
  it('前後 1 km 方向變化：直路中段 ≈ 0，轉角處 ≈ 90°，靠近兩端沒有資料回 null', () => {
    expect(directionChangeDeg(route, total, 900)).toBeNull();
    expect(directionChangeDeg(route, total, 3500 - 1)).toBeNull();
    expect(directionChangeDeg(route, total, 2000)).toBeGreaterThan(80);
    expect(directionChangeDeg(route, total, 1200)!).toBeLessThan(20);
  });
});

describe('朝向誤差統計', () => {
  const route = lRoute();
  const total = route[route.length - 1]!.segmentDistM;
  it('朝向剛好等於前進方向：夾角 0、沒有超標', () => {
    const samples = Array.from({ length: 60 }, (_, i) => {
      const d = 400 + i * 40;
      return { yaw: forwardBearing(route, total, d)!, distM: d };
    });
    const s = yawErrorStats(route, total, samples);
    expect(s.maxDeg).toBeLessThan(0.2);
    expect(s.overThresholdPct).toBe(0);
  });
  it('朝向固定往東、路在往北的直路上：全部超標，長直路統計也全部超標', () => {
    const samples = Array.from({ length: 20 }, (_, i) => ({ yaw: EAST, distM: 1100 + i * 10 }));
    const s = yawErrorStats(route, total, samples);
    expect(s.overThresholdPct).toBe(100);
    expect(s.straightFrames).toBeGreaterThan(10);
    expect(s.straightOverThresholdPct).toBe(100);
    expect(s.straightMedianDeg).toBeGreaterThan(80);
  });
});

describe('相鄰格位移尖峰', () => {
  const line = (n: number, step: number): Array<[number, number, number]> => Array.from({ length: n }, (_, i) => [i * step, 0, 0]);
  it('等速移動沒有尖峰', () => {
    const s = displacementSpikes(line(60, 10));
    expect(s.spikeFrames).toBe(0);
    expect(s.maxSpikeRatio).toBeCloseTo(1, 1);
  });
  it('某一格突然瞬移 200 m 就是尖峰', () => {
    const pts = line(60, 10);
    for (let i = 30; i < pts.length; i++) pts[i]![0] += 200;
    const s = displacementSpikes(pts);
    expect(s.spikeFrames).toBe(1);
    expect(s.maxStepM).toBeGreaterThan(200);
  });
});

describe('畫面視線與前方可見距離（T-20261201-03）', () => {
  const flat = () => 0;
  // 鏡頭在車手後方 500 m、高 500 m（俯角 45°），朝 +Z（yaw 0）看，視線往下 30°
  const pose = { position: [0, 500, -500] as [number, number, number], target: [0, 500 - Math.tan((30 * Math.PI) / 180) * 1000, 500] as [number, number, number], fov: 48 };

  it('畫面中心的視線等於鏡頭朝向，並且與 projectToScreen 互逆', () => {
    const d = screenRayDirection(pose, 540, 960, 1080, 1920);
    const f = [pose.target[0] - pose.position[0], pose.target[1] - pose.position[1], pose.target[2] - pose.position[2]];
    const fl = Math.hypot(...f);
    expect(d[0]).toBeCloseTo(f[0]! / fl, 6);
    expect(d[1]).toBeCloseTo(f[1]! / fl, 6);
    expect(d[2]).toBeCloseTo(f[2]! / fl, 6);
    // 取畫面上任一像素的視線，打到平地上的點再投影回去，要回到同一個像素
    const ray = screenRayDirection(pose, 300, 700, 1080, 1920);
    const hit = rayGroundHit(pose.position, ray, flat)!;
    const back = projectToScreen(pose, hit.point, 1080, 1920);
    expect(back.x).toBeCloseTo(300, 0);
    expect(back.y).toBeCloseTo(700, 0);
  });

  it('朝天空的視線沒有碰到地面', () => {
    expect(rayGroundHit([0, 100, 0], [0, 0.2, 0.98], flat)).toBeNull();
    expect(rayGroundHit([0, 100, 0], [0, 0, 1], flat)).toBeNull();
  });

  it('平地：視線碰到地面的水平距離與三角函數一致', () => {
    const hit = rayGroundHit([0, 300, 0], [0, -Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)], flat)!;
    expect(hit.horizontalM).toBeCloseTo(300 / Math.tan(Math.PI / 6), 0);
  });

  it('前方可見距離：俯角越平，畫面上緣附近看得越遠；太平就看到天空', () => {
    const anchor: [number, number, number] = [0, 0, 0];
    const poseAt = (thetaDeg: number, ndcY: number) => {
      const h = 500;
      const back = h / Math.tan((thetaDeg * Math.PI) / 180);
      const position: [number, number, number] = [0, h, -back];
      // 讓車手落在畫面 ndcY（與 reprojectTargetAfterTerrainClamp 同一個作法）
      const tanHalf = Math.tan((48 * Math.PI) / 360);
      const pitch = Math.atan2(-h, back) - Math.atan(ndcY * tanHalf);
      return { position, target: [0, h + 1000 * Math.tan(pitch), -back + 1000] as [number, number, number], fov: 48 };
    };
    const d45 = forwardVisibleDistanceM(poseAt(45, -0.34), anchor, flat)!;
    const d38 = forwardVisibleDistanceM(poseAt(38, -0.4), anchor, flat)!;
    const d34 = forwardVisibleDistanceM(poseAt(34, -0.4), anchor, flat)!;
    expect(d45).toBeGreaterThan(500);
    expect(d38).toBeGreaterThan(d45 * 1.5);
    expect(d34).toBeGreaterThan(d38);
    expect(forwardVisibleDistanceM(poseAt(22, -0.4), anchor, flat)).toBeNull();
  });

  it('地形擋住視線：山脊在中間就擋住，從上方越過就不擋', () => {
    const ridge = (x: number, z: number) => (Math.abs(z - 200) < 20 ? 150 : 0);
    expect(segmentBlockedByTerrain([0, 100, 0], [0, 0, 400], ridge)).toBe(true);
    expect(segmentBlockedByTerrain([0, 400, 0], [0, 0, 400], ridge)).toBe(false);
    expect(segmentBlockedByTerrain([0, 100, 0], [0, 0, 400], flat)).toBe(false);
  });
});

describe('鏡頭朝向轉動統計（yawMotionStats）', () => {
  it('靜止與單向轉彎：反轉次數為 0', () => {
    const still = Array.from({ length: 60 }, () => 0);
    expect(yawMotionStats(still, 30)).toEqual({ frames: 60, maxYawRateDegPerSec: 0, meanYawRateDegPerSec: 0, yawReversals: 0, movingPct: 0 });
    const oneWay = Array.from({ length: 60 }, (_, i) => ((i * 1.5) * Math.PI) / 180);
    const s = yawMotionStats(oneWay, 30);
    expect(s.maxYawRateDegPerSec).toBeCloseTo(45, 1);
    expect(s.meanYawRateDegPerSec).toBeCloseTo(45, 1);
    expect(s.yawReversals).toBe(0);
    expect(s.movingPct).toBe(100);
  });

  it('來回擺動會累計反轉次數，跨 ±180° 不會誤判', () => {
    const deg = (d: number) => (d * Math.PI) / 180;
    // +10° -> +20° -> +10° -> +20°（兩次反轉）
    const swing = [
      ...Array.from({ length: 15 }, (_, i) => deg(i * 1)),
      ...Array.from({ length: 15 }, (_, i) => deg(14 - i * 1)),
      ...Array.from({ length: 15 }, (_, i) => deg(i * 1)),
    ];
    expect(yawMotionStats(swing, 30).yawReversals).toBe(2);
    // 跨 +175° -> -175°（只往同一方向轉 10°，0 次反轉）
    const wrap = Array.from({ length: 20 }, (_, i) => deg(175 + i * 0.5));
    expect(yawMotionStats(wrap, 30).yawReversals).toBe(0);
  });
});

describe('朝向角加速度與背景平移抖動（yawAccelStats / backgroundJitterStats）', () => {
  it('等角速度轉向的角加速度接近 0，急轉急停的角加速度大', () => {
    const deg = (d: number) => (d * Math.PI) / 180;
    const steady = Array.from({ length: 60 }, (_, i) => deg(i * 0.5));
    expect(yawAccelStats(steady, 30).maxYawAccelDegPerSec2).toBeCloseTo(0, 3);
    const jerky = Array.from({ length: 60 }, (_, i) => (i < 30 ? 0 : deg((i - 30) * 1.0)));
    const js = yawAccelStats(jerky, 30);
    expect(js.maxYawAccelDegPerSec2).toBeGreaterThan(500);
  });

  it('鏡頭等速平移時固定地面點二階差很小；鏡頭左右擺動時二階差大幅上升', () => {
    const smoothFrames = Array.from({ length: 40 }, (_, i) => ({
      position: [0, 500, -i * 5] as [number, number, number],
      target: [0, 0, -i * 5 - 500] as [number, number, number],
      fov: 48,
      groundPoints: [[0, 0, -i * 5 - 500] as [number, number, number]],
    }));
    const smoothStats = backgroundJitterStats(smoothFrames);
    expect(smoothStats.samples).toBeGreaterThan(20);
    expect(smoothStats.d2MaxPx).toBeLessThan(0.5);

    const jitterFrames = Array.from({ length: 40 }, (_, i) => {
      const sway = (i % 2 === 0 ? 1 : -1) * 8;
      return {
        position: [sway, 500, -i * 5] as [number, number, number],
        target: [sway, 0, -i * 5 - 500] as [number, number, number],
        fov: 48,
        groundPoints: [[0, 0, -i * 5 - 500] as [number, number, number]],
      };
    });
    const jitterStats = backgroundJitterStats(jitterFrames);
    expect(jitterStats.d2P95Px).toBeGreaterThan(20);
    expect(jitterStats.d2MaxPx).toBeGreaterThan(20);
  });
});
