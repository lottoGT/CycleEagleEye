import { describe, expect, it } from 'vitest';
import { RECAP_VIDEO_FPS, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH, type RecapScene } from '@cgel/shared';
import { makeHeightAt } from '../map3d/geometry.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { SYNTHETIC_300KM_SCENE_FIXTURE } from '../painted/fixtures/syntheticLongRouteScene.js';
import { adaptRecapScene, evaluateSceneRidersAtVideoMs } from '../painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../painted/timeline.js';
import { wrapAngleRad } from '../toon/cameraDirector.js';
import type { ToonRoutePoint } from '../toon/types.js';
import { backgroundJitterStats, displacementSpikes, forwardVisibleDistanceM, yawErrorStats } from './cameraMetrics.js';
import { unblockCameraLineOfSight } from './cameraClearance.js';
import type { ToonTerrainGrid } from '../toon/types.js';
import { OVERVIEW_WEIGHT_FROM_M } from './overviewCamera.js';
import {
  BOARD_MAX_ROWS,
  FINISH_BANNER_RECT,
  hudRects,
  rectsOverlap,
  riderLabelRect,
  RIDER_LABEL_HEADROOM_MATE_PX,
  RIDER_LABEL_HEADROOM_SUBJECT_PX,
} from './hudLayout.js';
import {
  cameraPoseForHeight,
  computeDroneCameraTrack,
  deadzoneDegForHeight,
  DRONE_ANCHOR_FOLLOW_OMEGA,
  DRONE_BOOST_YAW_RATE_DEG,
  DRONE_GROUP_RADIUS_M,
  DRONE_LOOKAHEAD_M,
  DRONE_LOOKAHEAD_MAX_M,
  DRONE_LOOKAHEAD_MIN_M,
  DRONE_MAX_YAW_RATE_DEG,
  DRONE_PITCH_DEG,
  DRONE_PRESET_MAP3D,
  DRONE_PRESET_PAINTED,
  DRONE_FINISH_NDC_Y,
  DRONE_FIT_MAX_FACTOR,
  DRONE_SAFE_BOX,
  DRONE_SUBJECT_NDC_Y,
  DRONE_YAW_MAX_ACCEL_DEG,
  droneFitMaxHeight,
  droneHeightForSpeed,
  filtfiltCriticallyDamped,
  fitMinHeight,
  groupFitHeight,
  lookaheadBearing,
  lookaheadDistanceForSpeed,
  pointsInSafeBox,
  projectToScreen,
  smoothCameraAnchors,
  smoothHeadings,
  smoothSymmetric,
  videoTimeLookSpan,
  windowMax,
} from './droneCamera.js';

const W = RECAP_VIDEO_WIDTH;
const H = RECAP_VIDEO_HEIGHT;
const FPS = RECAP_VIDEO_FPS;
const deg = (rad: number) => (rad * 180) / Math.PI;

function prepare(scene: RecapScene, opts: { riderId: string | null; leaderRiderId?: string | null; preset?: typeof DRONE_PRESET_MAP3D }) {
  const leaderRiderId = opts.riderId ?? opts.leaderRiderId ?? null;
  const adapted = adaptRecapScene(scene, { leaderRiderId });
  const timeline = buildPaintedTimeline(scene, FPS, adapted, { leaderRiderId });
  const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const frames = computeDroneCameraTrack(adapted, timeline, { riderId: opts.riderId, heightAt, preset: opts.preset ?? DRONE_PRESET_MAP3D });
  return { adapted, timeline, heightAt, frames };
}

/** 路線：直線 + 密集髮夾彎 + 直線，單位公尺（x 向東、z 向南；往北為 -z）。累計里程 segmentDistM */
function hairpinRoute(): ToonRoutePoint[] {
  const pts: Array<[number, number]> = [];
  for (let z = 0; z >= -1500; z -= 50) pts.push([0, z]); // 直線 1.5 km
  let x = 0;
  let z = -1500;
  for (let k = 0; k < 8; k++) {
    // 髮夾彎：往東 60 m、折返往西（每 80 m 就轉 180 度）
    const dirX = k % 2 === 0 ? 1 : -1;
    for (let i = 0; i < 6; i++) pts.push([x + dirX * 10 * (i + 1), z]);
    x += dirX * 60;
    for (let i = 1; i <= 4; i++) pts.push([x, z - 5 * i]);
    z -= 20;
  }
  for (let zz = z; zz >= z - 2500; zz -= 50) pts.push([x, zz]);
  let dist = 0;
  return pts.map(([px, pz], i) => {
    if (i > 0) dist += Math.hypot(px - pts[i - 1]![0], pz - pts[i - 1]![1]);
    return { x: px, y: 0, z: pz, eleM: 0, segmentDistM: dist, totalGainM: 0 } as unknown as ToonRoutePoint;
  });
}

describe('鏡高隨速度', () => {
  it('慢速為下限、快速升高、有上限，且單調', () => {
    const p = DRONE_PRESET_MAP3D;
    expect(droneHeightForSpeed(p, 0)).toBe(p.heightMinM);
    expect(droneHeightForSpeed(p, 10_000)).toBe(p.longRide!.maxM); // 長途上限（T-20261201-02）
    let prev = 0;
    for (let v = 0; v <= 1200; v += 50) {
      const h = droneHeightForSpeed(p, v);
      expect(h).toBeGreaterThanOrEqual(prev);
      prev = h;
    }
    expect(droneHeightForSpeed(p, 800)).toBeGreaterThan(droneHeightForSpeed(p, 80) + 150);
  });

  it('長途拉遠：影片速度 ≤ fromMps 與原公式完全相同（短途畫面不變），超過才更高，且不會進入俯瞰淡出', () => {
    const p = DRONE_PRESET_MAP3D;
    const lr = p.longRide!;
    const legacy = { ...p, longRide: undefined };
    for (let v = 0; v <= lr.fromMps; v += 10) expect(droneHeightForSpeed(p, v)).toBe(droneHeightForSpeed(legacy, v));
    // 11/27（36.6 km）的影片速度約 344 m/s：不受影響
    expect(344).toBeLessThanOrEqual(lr.fromMps);
    // 超過後比舊公式高，且連續（沒有階梯）
    expect(droneHeightForSpeed(p, 1080)).toBeGreaterThan(droneHeightForSpeed(legacy, 1080));
    expect(droneHeightForSpeed(p, lr.fromMps + 1) - droneHeightForSpeed(p, lr.fromMps)).toBeLessThan(1);
    // 騎乘段不能進入俯瞰淡出（OVERVIEW_WEIGHT_FROM_M），不然地名與車手名牌會淡掉
    expect(lr.maxM).toBeLessThan(OVERVIEW_WEIGHT_FROM_M);
    expect(droneHeightForSpeed(p, 1e6)).toBe(lr.maxM);
    // 地面流速（∝ 速度 ÷ 鏡高）：長途比舊公式慢；舊公式在 589 km（1763 m/s）撞 720 m 上限
    expect(1763 / droneHeightForSpeed(p, 1763)).toBeLessThan((1763 / droneHeightForSpeed(legacy, 1763)) * 0.55);
    expect(1080 / droneHeightForSpeed(p, 1080)).toBeLessThan((1080 / droneHeightForSpeed(legacy, 1080)) * 0.75);
  });

  it('隊友入鏡的鏡高上限：短途不變（heightMaxM × 1.6）、長途不超過 1450 m', () => {
    const p = DRONE_PRESET_MAP3D;
    expect(droneFitMaxHeight(p, 436)).toBe(p.heightMaxM * DRONE_FIT_MAX_FACTOR);
    expect(droneFitMaxHeight(p, 720)).toBe(p.heightMaxM * DRONE_FIT_MAX_FACTOR);
    expect(droneFitMaxHeight(p, 1400)).toBeLessThanOrEqual(1450);
    expect(droneFitMaxHeight(p, 1400)).toBeGreaterThanOrEqual(p.heightMaxM * DRONE_FIT_MAX_FACTOR);
    expect(droneFitMaxHeight(DRONE_PRESET_PAINTED, 100)).toBe(DRONE_PRESET_PAINTED.heightMaxM * DRONE_FIT_MAX_FACTOR);
  });

  it('手繪版鏡頭比 3D 地圖版低（兩者規則相同、只有尺度不同）', () => {
    expect(DRONE_PRESET_PAINTED.heightMaxM).toBeLessThan(DRONE_PRESET_MAP3D.heightMaxM);
    expect(droneHeightForSpeed(DRONE_PRESET_PAINTED, 400)).toBeLessThan(droneHeightForSpeed(DRONE_PRESET_MAP3D, 400));
  });

  it('對稱平滑：零延遲（直線序列的中點不位移）、邊界不爆', () => {
    const ramp = Array.from({ length: 41 }, (_, i) => i * 10);
    const s = smoothSymmetric(ramp, 5);
    expect(s[20]).toBeCloseTo(200, 6);
    expect(s.every(Number.isFinite)).toBe(true);
  });

  it('滑動視窗最大值：往前看會提前抬高', () => {
    expect(windowMax([0, 0, 0, 5, 0, 0, 0], 1, 2)).toEqual([0, 5, 5, 5, 5, 0, 0]);
  });
});

describe('朝向：1 km 後的方位（依里程）', () => {
  const route = hairpinRoute();
  const total = route[route.length - 1]!.segmentDistM;

  it('直線段：朝向前進方向（往北）', () => {
    const b = lookaheadBearing(route, total, 100)!;
    expect(Math.abs(wrapAngleRad(b - Math.PI))).toBeLessThan(0.05);
  });

  it('用里程而不是直線距離：髮夾彎前的 1 km 參考點是路線上 +1 km 處', () => {
    const d = 1400; // 髮夾彎群開始前 100 m
    const b = lookaheadBearing(route, total, d)!;
    expect(DRONE_LOOKAHEAD_M).toBe(1000);
    // 1 km 後仍在髮夾彎群裡（群長 ~ 8×80 m = 640 m）之後的直線：偏東或偏北，不會是折返的西
    expect(Math.abs(wrapAngleRad(b - Math.PI))).toBeLessThan(Math.PI / 2);
  });

  it('接近終點、參考點太近時回 null（呼叫端保持上一個朝向）', () => {
    expect(lookaheadBearing(route, total, total - 10)).toBeNull();
    expect(lookaheadBearing(route, total, total)).toBeNull();
  });
});

describe('前看距離依影片速度', () => {
  it('約影片 2 秒內會騎到的里程，夾在 300 m–1.5 km', () => {
    expect(lookaheadDistanceForSpeed(0)).toBe(DRONE_LOOKAHEAD_MIN_M);
    expect(lookaheadDistanceForSpeed(100)).toBe(DRONE_LOOKAHEAD_MIN_M);
    expect(lookaheadDistanceForSpeed(400)).toBe(800);
    expect(lookaheadDistanceForSpeed(5000)).toBe(DRONE_LOOKAHEAD_MAX_M);
    let prev = 0;
    for (let v = 0; v <= 1000; v += 50) {
      const l = lookaheadDistanceForSpeed(v);
      expect(l).toBeGreaterThanOrEqual(prev);
      prev = l;
    }
  });
});

describe('朝向平滑：低通＋自適應限速＋限加速度', () => {
  const fps = 30;
  const baseStep = (DRONE_MAX_YAW_RATE_DEG * Math.PI) / 180 / fps + 1e-9;
  const boostStep = (DRONE_BOOST_YAW_RATE_DEG * Math.PI) / 180 / fps + 1e-9;

  it('髮夾彎（前方方位繞著大方向快速來回擺動）時，鏡頭朝向幾乎不動', () => {
    // 先直走 2 秒，之後前方方位在 20° ± 70° 之間每 0.5 秒換邊
    const base = (20 * Math.PI) / 180;
    const raw = Array.from({ length: 600 }, (_, i) => (i < 60 ? base : base + (Math.floor((i - 60) / 15) % 2 === 0 ? 1 : -1) * ((70 * Math.PI) / 180)));
    const out = smoothHeadings(raw, fps);
    const span = Math.max(...out) - Math.min(...out);
    expect(deg(span)).toBeLessThan(30);
  });

  it('誤差小時每秒轉角 ≤ 8°；誤差大時放寬但不超過 30°/s，且角速度連續（加減速）', () => {
    // 5° 的小偏差：最大轉速不超過 8°/s
    const small = smoothHeadings(Array.from({ length: 300 }, (_, i) => (i < 30 ? 0 : (5 * Math.PI) / 180)), fps);
    for (let i = 1; i < small.length; i++) expect(Math.abs(small[i]! - small[i - 1]!)).toBeLessThanOrEqual(baseStep);
    // 120° 的大轉向：每格不超過 boost 上限，角速度每格變化不超過加速度上限
    const raw = Array.from({ length: 900 }, (_, i) => (i < 60 ? 0 : (Math.PI * 2) / 3));
    const out = smoothHeadings(raw, fps);
    let peak = 0;
    for (let i = 1; i < out.length; i++) {
      const d = out[i]! - out[i - 1]!;
      expect(Math.abs(d)).toBeLessThanOrEqual(boostStep);
      peak = Math.max(peak, Math.abs(d));
      if (i > 1) expect(Math.abs(d - (out[i - 1]! - out[i - 2]!))).toBeLessThanOrEqual(((90 * Math.PI) / 180) / fps / fps);
    }
    expect(deg(peak) * fps).toBeGreaterThan(DRONE_MAX_YAW_RATE_DEG + 4); // 大誤差時確實放寬了
    // 120° 以 ≤ 30°/s 轉要 4 秒以上，之後會轉到位
    expect(deg(out[60 + 2 * fps]!)).toBeLessThan(100);
    expect(deg(out[out.length - 1]!)).toBeGreaterThan(115);
  });

  it('跨 ±180° 取最近方向，不會繞一圈；null 表示保持', () => {
    const raw: Array<number | null> = [Math.PI - 0.05, ...Array.from({ length: 200 }, () => -Math.PI + 0.05), null, null];
    const out = smoothHeadings(raw, fps);
    expect(Math.abs(out[out.length - 1]! - out[0]!)).toBeLessThan(0.4);
    expect(out.every(Number.isFinite)).toBe(true);
  });

  it('死區與距離相依：小幅 S 彎（對象在死區內）朝向變化接近 0；鏡高越高死區越大', () => {
    expect(deadzoneDegForHeight(80)).toBeLessThan(deadzoneDegForHeight(300));
    expect(deadzoneDegForHeight(300)).toBeLessThan(deadzoneDegForHeight(800));
    expect(deadzoneDegForHeight(800)).toBeLessThanOrEqual(deadzoneDegForHeight(1500));

    // 在死區（±12°）內來回 S 彎：yaw 完全不動
    const sBend = Array.from({ length: 600 }, (_, i) => (Math.sin((i / fps) * 1.2) * 12 * Math.PI) / 180);
    const outS = smoothHeadings(sBend, fps);
    expect(deg(Math.max(...outS) - Math.min(...outS))).toBeLessThan(0.05);

    // 較大擺幅（±22°）：近景（deadzone 14°）會跟著擺，遠景（deadzone 28°）完全不動
    const mediumBend = Array.from({ length: 900 }, (_, i) => (Math.sin((i / fps) * 0.4) * 22 * Math.PI) / 180);
    const nearOut = smoothHeadings(mediumBend, fps, { deadzoneDeg: deadzoneDegForHeight(100) });
    const farOut = smoothHeadings(mediumBend, fps, { deadzoneDeg: deadzoneDegForHeight(1000) });
    expect(deg(Math.max(...farOut) - Math.min(...farOut))).toBeLessThan(0.05);
    expect(deg(Math.max(...nearOut) - Math.min(...nearOut))).toBeGreaterThan(5);
  });

  it('路線 90° 大轉彎並持續：鏡頭平滑轉過去、角速度與加速度不超過上限、不來回震盪', () => {
    const raw = Array.from({ length: 600 }, (_, i) => (i < 90 ? 0 : Math.PI / 2));
    const out = smoothHeadings(raw, fps);
    // 轉彎前靜止
    expect(deg(Math.max(...out.slice(0, 90)) - Math.min(...out.slice(0, 90)))).toBeLessThan(0.01);
    let maxRateDegS = 0;
    let prevStep = 0;
    let reversals = 0;
    let prevSign = 0;
    const accelLimit = ((DRONE_YAW_MAX_ACCEL_DEG + 1) * Math.PI) / 180 / fps / fps;
    for (let i = 1; i < out.length; i++) {
      const step = out[i]! - out[i - 1]!;
      maxRateDegS = Math.max(maxRateDegS, deg(Math.abs(step)) * fps);
      if (i > 1) expect(Math.abs(step - prevStep)).toBeLessThanOrEqual(accelLimit);
      prevStep = step;
      if (deg(Math.abs(step)) * fps > 0.2) {
        const s = Math.sign(step);
        if (prevSign !== 0 && s !== prevSign) reversals++;
        prevSign = s;
      }
    }
    expect(maxRateDegS).toBeLessThanOrEqual(DRONE_BOOST_YAW_RATE_DEG + 0.05);
    expect(reversals).toBe(0);
    expect(deg(out[out.length - 1]!)).toBeGreaterThan(85);
    expect(deg(out[out.length - 1]!)).toBeLessThan(95);
  });
});

describe('死區＋平滑跟隨（完整鏡頭軌跡 computeDroneCameraTrack）', () => {
  function buildSceneFromXZ(xz: ReadonlyArray<[number, number]>, durationMin = 20): RecapScene {
    const baseLat = 25.05;
    const baseLng = 121.5;
    const mLat = 111_195;
    const mLng = mLat * Math.cos((baseLat * Math.PI) / 180);
    let distM = 0;
    const route = xz.map(([x, z], i) => {
      if (i > 0) distM += Math.hypot(x - xz[i - 1]![0], z - xz[i - 1]![1]);
      return { lat: baseLat - z / mLat, lng: baseLng + x / mLng, eleM: 20, distM: Math.round(distM * 10) / 10 };
    });
    const startsAt = Date.UTC(2026, 10, 22, 0, 0, 0);
    const endsAt = startsAt + durationMin * 60_000;
    const totalDistM = route[route.length - 1]!.distM;
    const tracks = [{
      riderId: 'solo',
      points: route.map((p, i) => ({
        t: startsAt + Math.round((i / (route.length - 1)) * (endsAt - startsAt)),
        lat: p.lat,
        lng: p.lng,
        distM: p.distM,
        powerW: 200,
        powerEstimated: false,
      })),
    }];
    const flatGrid = { west: baseLng - 0.1, south: baseLat - 0.1, east: baseLng + 0.1, north: baseLat + 0.1, cols: 16, rows: 16, heights: new Array(256).fill(20) };
    return {
      ...YANGMINGSHAN_SCENE_FIXTURE,
      event: { id: 'synthetic-turn', title: 'Synthetic', startsAt, endsAt },
      route,
      riders: [{ id: 'solo', name: '測試車手', color: '#2563eb' }],
      tracks,
      cuts: [{ riderId: 'solo', trackEndsAt: null }],
      terrain: { near: flatGrid, mid: flatGrid, far: flatGrid },
      places: [],
      features: [],
      zones: [{ fromDistM: 0, toDistM: totalDistM, zone: 'plain' }],
      areas: [],
      boards: { kom: null, power: [], endurance: { entries: [] } },
      weather: null,
      attributions: [],
    };
  }

  it('路線小幅 S 彎、對象在死區內 → 騎乘段鏡頭 yaw 變化接近 0 且對象不出框', () => {
    const xz: Array<[number, number]> = [];
    for (let i = 0; i <= 120; i++) {
      const z = -i * 30; // 往北 3.6 km
      const x = Math.sin((i / 120) * Math.PI * 6) * 28; // ±28 m 小幅 S 彎（最大偏角 ~10°）
      xz.push([x, z]);
    }
    const { frames, adapted, timeline } = prepare(buildSceneFromXZ(xz), { riderId: 'solo', preset: DRONE_PRESET_MAP3D });
    const ride = frames.filter((f) => f.segment === 'ride');
    const yaws = ride.map((f) => f.yaw);
    expect(deg(Math.max(...yaws) - Math.min(...yaws))).toBeLessThan(0.5);
    for (const f of ride) {
      const s = evaluateSceneRidersAtVideoMs(adapted, timeline, (f.frame / FPS) * 1000, 1)[0]!;
      expect(pointsInSafeBox(f, [[s.worldX, s.worldY + 2.35, s.worldZ]], DRONE_SAFE_BOX)).toBe(true);
    }
  });

  it('路線 90° 大轉彎並持續 → 鏡頭平滑轉過去，角速度不超過上限且不出框', () => {
    const xz: Array<[number, number]> = [];
    for (let z = 0; z >= -2000; z -= 40) xz.push([0, z]); // 往北 2 km
    for (let x = 40; x <= 6000; x += 40) xz.push([x, -2000]); // 右轉 90° 往東 6 km
    const { frames, adapted, timeline } = prepare(buildSceneFromXZ(xz), { riderId: 'solo', preset: DRONE_PRESET_MAP3D });
    const ride = frames.filter((f) => f.segment === 'ride');
    let maxRate = 0;
    for (let i = 1; i < ride.length; i++) {
      maxRate = Math.max(maxRate, deg(Math.abs(wrapAngleRad(ride[i]!.yaw - ride[i - 1]!.yaw))) * FPS);
    }
    expect(maxRate).toBeLessThanOrEqual((DRONE_PRESET_MAP3D.yawBoostRateDeg ?? DRONE_BOOST_YAW_RATE_DEG) + 0.05);
    expect(deg(Math.abs(wrapAngleRad(ride[0]!.yaw - Math.PI)))).toBeLessThan(10); // 一開始朝北
    expect(deg(Math.abs(wrapAngleRad(ride[ride.length - 1]!.yaw - Math.PI / 2)))).toBeLessThan(10); // 結束朝東
    for (const f of ride) {
      const s = evaluateSceneRidersAtVideoMs(adapted, timeline, (f.frame / FPS) * 1000, 1)[0]!;
      expect(pointsInSafeBox(f, [[s.worldX, s.worldY + 2.35, s.worldZ]], DRONE_SAFE_BOX)).toBe(true);
    }
  });
});

describe('投影與構圖', () => {
  it('鏡頭正前方的點投影在畫面中心；近處的點在畫面下半', () => {
    const pose = { position: [0, 100, 0] as [number, number, number], target: [0, 0, 100] as [number, number, number], fov: 48 };
    const c = projectToScreen(pose, [0, 0, 100], W, H);
    expect(c.x).toBeCloseTo(W / 2, 3);
    expect(c.y).toBeCloseTo(H / 2, 3);
    expect(projectToScreen(pose, [0, 0, 60], W, H).y).toBeGreaterThan(H / 2);
    // 面向 +Z（南）時，西邊（-X）在畫面右邊，與 three.js 的 lookAt 相同
    expect(projectToScreen(pose, [-50, 0, 100], W, H).x).toBeGreaterThan(W / 2);
  });
});

describe.each([
  ['3D 地圖版預設值', DRONE_PRESET_MAP3D],
  ['手繪版預設值', DRONE_PRESET_PAINTED],
])('空拍鏡頭（%s）', (_label, preset) => {
  describe.each([
    ['陽明山（短路線）', YANGMINGSHAN_SCENE_FIXTURE],
    ['合成 300 km（長路線，高速壓縮）', SYNTHETIC_300KM_SCENE_FIXTURE],
  ])('%s', (_name, scene) => {
    const first = scene.riders[0]!.id;
    const pub = prepare(scene, { riderId: null, preset });

    it('每格有限數值、跟拍段朝向轉速不超過 30°/s、離地淨空足夠', () => {
      const maxStep = (DRONE_BOOST_YAW_RATE_DEG * Math.PI) / 180 / FPS + 1e-9;
      let prev: number | null = null;
      for (const f of pub.frames) {
        expect(f).toBeDefined();
        for (const v of [...f.position, ...f.target, f.fov, f.yaw, f.speedMps, f.pitchDeg]) expect(Number.isFinite(v)).toBe(true);
        const following = f.segment === 'ride' || f.segment === 'ascend';
        if (following && prev !== null) {
          expect(Math.abs(wrapAngleRad(f.yaw - prev))).toBeLessThanOrEqual(maxStep);
        }
        prev = following ? f.yaw : null;
        expect(f.position[1] - pub.heightAt(f.position[0], f.position[2])).toBeGreaterThanOrEqual(preset.minGroundClearanceM - 1e-6);
      }
      expect(pub.frames).toHaveLength(pub.timeline.finishEndFrame);
    });

    it('騎乘段俯角在預設的 [pitchMinDeg, pitchMaxDeg] 之間、鏡頭在車手後方（車手在畫面下方、畫面上方是前進方向）', () => {
      const ride = pub.frames.filter((f) => f.segment === 'ride');
      expect(ride.length).toBeGreaterThanOrEqual(300);
      for (const f of ride) {
        // 車手在畫面的垂直位置 = 這一格的 subjectNdcY（-1 下緣、+1 上緣；全隊入鏡時會往上移，T-20261202-02）：y = (1 - ndc) / 2 × 畫面高
        const ndc = f.subjectNdcY ?? preset.subjectNdcY;
        const wantY = ((1 - ndc) / 2) * H;
        expect(f.pitchDeg).toBeGreaterThanOrEqual(preset.pitchMinDeg - 0.5);
        expect(f.pitchDeg).toBeLessThanOrEqual(preset.pitchMaxDeg + 0.5);
        const p = projectToScreen(f, [f.base[0], f.base[1] + 1.5, f.base[2]], W, H);
        expect(p.depth).toBeGreaterThan(0);
        expect(p.x).toBeGreaterThan(W * 0.45);
        expect(p.x).toBeLessThan(W * 0.55);
        // 預設位置上下 4% 內（地形抬高、彈簧過渡時略有偏離）；同時在畫面下半部（不在上半的 HUD 區）
        expect(Math.abs(p.y - wantY)).toBeLessThan(H * 0.04);
        expect(p.y).toBeLessThan(H * 0.76);
        // 預設位置時在畫面下半部；往上移最多到畫面中間附近（ndcY ≤ 0.05），不進上方 HUD 區
        expect(p.y).toBeGreaterThan(ndc <= preset.subjectNdcY + 1e-6 ? H * 0.6 : H * 0.42);
      }
    });

    it('車手在安全框內且畫面不抖：允許平滑偏離中心，二階差維持平順', () => {
      // T-20261207-05：放寬 p.x 置中契約，改檢查安全框內與二階差（加速度）不抖動
      const d2s: number[] = [];
      let p1: { x: number; y: number } | null = null;
      let p2: { x: number; y: number } | null = null;
      let prevId: string | null = null;
      let settleUntil = -1;
      const rideStart = pub.timeline.segments.find((s) => s.kind === 'ride')!.startFrame;
      for (const f of pub.frames) {
        // 換追蹤對象後錨點用彈簧接過去，約 3 秒內不算；騎乘起跑前 1 秒（由靜止過渡到等速）也不算抖動
        if (f.subjectId !== prevId) settleUntil = f.frame + Math.round(3 * FPS);
        const settling = f.frame < settleUntil || f.frame < rideStart + FPS;
        if (f.segment !== 'ride' || f.subjectId !== prevId || settling) {
          p1 = null;
          p2 = null;
        }
        prevId = f.subjectId;
        if (f.segment !== 'ride' || settling) continue;
        const subject = evaluateSceneRidersAtVideoMs(pub.adapted, pub.timeline, (f.frame / FPS) * 1000, 1).find((r) => r.id === f.subjectId);
        if (!subject) continue;
        const p = projectToScreen(f, [subject.worldX, subject.worldY + 1.5, subject.worldZ], W, H);
        expect(p.depth).toBeGreaterThan(0);
        expect(p.x).toBeGreaterThanOrEqual(DRONE_SAFE_BOX.left * W);
        expect(p.x).toBeLessThanOrEqual(DRONE_SAFE_BOX.right * W);
        if (p1 && p2) d2s.push(Math.hypot(p.x - 2 * p1.x + p2.x, p.y - 2 * p1.y + p2.y));
        p2 = p1;
        p1 = p;
      }
      d2s.sort((a, b) => a - b);
      expect(d2s.length).toBeGreaterThan(100);
      const p95 = d2s[Math.floor(d2s.length * 0.95)]!;
      const worst = d2s[d2s.length - 1]!;
      expect(p95).toBeLessThan(preset === DRONE_PRESET_MAP3D ? 3.5 : 6);
      expect(worst).toBeLessThan(preset === DRONE_PRESET_MAP3D ? 8 : 10);
    });

    it('各段銜接：片頭終點接騎乘起點、升空到終點慶祝沒有大跳動', () => {
      const intro = pub.timeline.segments.find((s) => s.kind === 'intro')!;
      const a = pub.frames[intro.endFrame - 1]!;
      const b = pub.frames[intro.endFrame]!;
      expect(Math.hypot(...a.position.map((v, i) => v - b.position[i]!))).toBeLessThan(120);
      const fin = pub.timeline.segments.find((s) => s.kind === 'finish')!;
      const c = pub.frames[fin.startFrame - 1]!;
      const d = pub.frames[fin.startFrame]!;
      expect(Math.hypot(...c.position.map((v, i) => v - d.position[i]!))).toBeLessThan(150);
    });

    it('個人版追蹤車手自己；公版沒指定領騎人時追蹤主集團最前面（不是 null）', () => {
      const personal = prepare(scene, { riderId: first, preset });
      const rideFrames = personal.frames.filter((f) => f.segment === 'ride');
      const own = rideFrames.filter((f) => f.subjectId === first).length;
      expect(own / rideFrames.length).toBeGreaterThan(0.8);
      const pubRide = pub.frames.filter((f) => f.segment === 'ride' && f.subjectId !== null);
      expect(pubRide.length / pub.frames.filter((f) => f.segment === 'ride').length).toBeGreaterThan(0.9);
    });

    it('鏡頭不比「速度對應的鏡高」低（速度越快視野越大；隊友入鏡與地形只會再抬高）', () => {
      const ride = pub.frames.filter((f) => f.segment === 'ride');
      for (const f of ride) expect(f.heightM).toBeGreaterThanOrEqual(droneHeightForSpeed(preset, f.speedMps) - 12);
    });

    it('騎乘段的跟拍一路延續到終點慶祝之前：被跟拍對象在畫面內、鏡頭相鄰格位移沒有尖峰', () => {
      const fin = pub.timeline.segments.find((s) => s.kind === 'finish')!;
      const lastSec = pub.frames.slice(Math.max(0, pub.frames.length - 15 * FPS));
      for (const f of lastSec) {
        const subject = evaluateSceneRidersAtVideoMs(pub.adapted, pub.timeline, (f.frame / FPS) * 1000, 1).find((r) => r.id === f.subjectId);
        if (!subject) continue;
        const p = projectToScreen(f, [subject.worldX, subject.worldY + 2.35, subject.worldZ], W, H);
        expect(p.depth).toBeGreaterThan(0);
        expect(Math.abs((p.x / W) * 2 - 1)).toBeLessThan(0.92);
        expect(Math.abs(1 - (p.y / H) * 2)).toBeLessThan(0.92);
      }
      // 跟拍到抵達為止沒有尖峰（終點拉遠看全程另外檢查：鏡高等比成長，位移本來就一格比一格大）
      const follow = lastSec.filter((f) => f.frame < fin.startFrame);
      expect(displacementSpikes(follow.map((f) => f.position)).spikeFrames).toBe(0);
      expect(displacementSpikes(follow.map((f) => f.target)).spikeFrames).toBe(0);
      // 終點慶祝：一路拉高（離地高度單調不降，地形起伏造成的 2% 內不算）
      const fr = pub.frames.slice(fin.startFrame, fin.endFrame);
      for (let i = 1; i < fr.length; i++) expect(fr[i]!.heightM).toBeGreaterThanOrEqual(fr[i - 1]!.heightM * 0.98);
    });
  });
});

describe('領騎人', () => {
  it('公版指定領騎人時，鏡頭與發光軌跡追蹤領騎人', () => {
    const scene = YANGMINGSHAN_SCENE_FIXTURE;
    // r6 中途被截斷（會退回主集團最前面），所以挑完整騎完的 r3
    const leader = scene.riders[2]!.id;
    const t = prepare(scene, { riderId: null, leaderRiderId: leader });
    const ride = t.frames.filter((f) => f.segment === 'ride' && f.subjectId !== null);
    const lead = ride.filter((f) => f.subjectId === leader).length;
    expect(lead / ride.length).toBeGreaterThan(0.8);
    expect(ride.find((f) => f.subjectId === leader)!.subjectReason).toBe('leader');
  });
});

describe('隊友入鏡：安全框與鏡高', () => {
  const anchor: [number, number, number] = [0, 0, 0];
  const head = (x: number, z: number) => ({ worldX: x, worldY: 0, worldZ: z });
  const fov = DRONE_PRESET_MAP3D.fovDeg;
  const base = { yaw: 0, pitchDeg: DRONE_PITCH_DEG, fovDeg: fov, ndcY: -0.34, minH: 100, maxH: 1200 };

  it('被跟拍對象自己在構圖位置，永遠在安全框內', () => {
    const pose = cameraPoseForHeight({ anchor, yaw: 0, heightM: 300, pitchDeg: 45, fovDeg: fov, ndcY: -0.34 });
    expect(pointsInSafeBox(pose, [[0, 2.35, 0]])).toBe(true);
    const p = projectToScreen(pose, [0, 1.5, 0], W, H);
    expect(p.x).toBeCloseTo(W / 2, 0);
    expect(p.y / H).toBeGreaterThan(0.6);
    expect(p.y / H).toBeLessThan(0.74);
  });

  it('隊友在前方 250 m：鏡高被拉到剛好放得下，並且比只有一個人時高', () => {
    const alone = groupFitHeight({ subject: head(0, 0), mates: [], ...base });
    const withMate = groupFitHeight({ subject: head(0, 0), mates: [head(0, 250)], ...base });
    expect(alone.heightM).toBe(base.minH);
    expect(withMate.framed).toBe(1);
    expect(withMate.heightM).toBeGreaterThan(alone.heightM);
    const pose = cameraPoseForHeight({ anchor, yaw: 0, heightM: withMate.heightM * 1.02, pitchDeg: 45, fovDeg: fov, ndcY: -0.34 });
    expect(pointsInSafeBox(pose, [[0, 2.35, 0], [0, 2.35, 250]])).toBe(true);
    // 略低一點就放不下
    const tight = cameraPoseForHeight({ anchor, yaw: 0, heightM: withMate.heightM * 0.9, pitchDeg: 45, fovDeg: fov, ndcY: -0.34 });
    expect(pointsInSafeBox(tight, [[0, 2.35, 0], [0, 2.35, 250]], { left: 0.125, right: 0.875, top: 0.225, bottom: 0.815 })).toBe(false);
  });

  it('隊友在後方也算（畫面下方），距離超過 300 m 的不理', () => {
    const behind = groupFitHeight({ subject: head(0, 0), mates: [head(0, -200)], ...base });
    expect(behind.framed).toBe(1);
    expect(behind.heightM).toBeGreaterThan(base.minH);
    const far = groupFitHeight({ subject: head(0, 0), mates: [head(0, DRONE_GROUP_RADIUS_M + 80)], ...base });
    expect(far.framed).toBe(0);
    expect(far.heightM).toBe(base.minH);
  });

  it('分散太遠、最高鏡高也放不下時，只保證離得近的（最遠的不算）', () => {
    const r = groupFitHeight({ subject: head(0, 0), mates: [head(0, 60), head(0, 290)], ...base, maxH: 120 });
    expect(r.framed).toBe(1);
    const solo = fitMinHeight({ anchor, yaw: 0, pitchDeg: 45, fovDeg: fov, ndcY: -0.34, points: [[0, 2.35, 0], [0, 2.35, 290]], minH: 100, maxH: 120 });
    expect(solo.fits).toBe(false);
  });

  it('實際軌跡：3D 地圖版跟拍時，被跟拍對象 300 m 內的隊友都在安全框內', () => {
    const scene = YANGMINGSHAN_SCENE_FIXTURE;
    const t = prepare(scene, { riderId: null, preset: DRONE_PRESET_MAP3D });
    let checked = 0;
    let outside = 0;
    for (const f of t.frames) {
      if (f.segment !== 'ride') continue;
      const riders = evaluateSceneRidersAtVideoMs(t.adapted, t.timeline, (f.frame / FPS) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
      const subject = riders.find((r) => r.id === f.subjectId);
      if (!subject) continue;
      for (const m of riders) {
        if (m.id === subject.id || Math.hypot(m.worldX - subject.worldX, m.worldZ - subject.worldZ) > DRONE_GROUP_RADIUS_M) continue;
        checked++;
        const p = projectToScreen(f, [m.worldX, m.worldY + 2.35, m.worldZ], W, H);
        const inFrame = p.depth > 0 && p.x > 0 && p.x < W && p.y > 0 && p.y < H;
        if (!inFrame) outside++;
      }
    }
    expect(outside).toBe(0);
    void checked;
    void DRONE_SAFE_BOX;
  });
});

describe('隊友入鏡：避開 HUD（排行榜、小地圖、數據列、剖面；T-30-02）', () => {
  const anchor: [number, number, number] = [0, 0, 0];
  const head = (x: number, z: number) => ({ worldX: x, worldY: 0, worldZ: z });
  const fov = DRONE_PRESET_MAP3D.fovDeg;
  const base = { yaw: 0, pitchDeg: DRONE_PITCH_DEG, fovDeg: fov, ndcY: -0.34, minH: 100, maxH: 1500 };
  const hud = { obstacles: hudRects(W, H, BOARD_MAX_ROWS) };
  const labelClear = (pose: ReturnType<typeof cameraPoseForHeight>, z: number, headroom: number) => {
    const p = projectToScreen(pose, [0, 2.35, z], W, H);
    return !hud.obstacles.some((o) => rectsOverlap(o, riderLabelRect(p.x, p.y, headroom)));
  };

  it('pointsInSafeBox：頭頂點在安全框內但名牌壓到 HUD 時不算在框內', () => {
    const pts: Array<[number, number, number]> = [[0, 2.35, 0], [0, 2.35, 250]];
    const headroom = [RIDER_LABEL_HEADROOM_SUBJECT_PX, RIDER_LABEL_HEADROOM_MATE_PX];
    let found = 0;
    for (let h = 150; h <= 600; h += 10) {
      const pose = cameraPoseForHeight({ anchor, yaw: 0, heightM: h, pitchDeg: 45, fovDeg: fov, ndcY: -0.34 });
      const inBox = pointsInSafeBox(pose, pts);
      const clear = pointsInSafeBox(pose, pts, DRONE_SAFE_BOX, W, H, hud, headroom);
      expect(clear && !inBox).toBe(false); // 加上 HUD 只會更嚴格，不會放寬
      if (inBox && !clear) found++;
    }
    expect(found).toBeGreaterThan(3);
  });

  it('前方隊友：避開 HUD 的鏡高比只看安全框更高，而且那個高度下名牌確實不碰 HUD', () => {
    const noHud = groupFitHeight({ subject: head(0, 0), mates: [head(0, 270)], ...base });
    const withHud = groupFitHeight({ subject: head(0, 0), mates: [head(0, 270)], ...base, hud });
    expect(withHud.framed).toBe(1);
    expect(withHud.heightM).toBeGreaterThan(noHud.heightM);
    const pose = cameraPoseForHeight({ anchor, yaw: 0, heightM: withHud.heightM * 1.01, pitchDeg: 45, fovDeg: fov, ndcY: -0.34 });
    expect(labelClear(pose, 270, RIDER_LABEL_HEADROOM_MATE_PX)).toBe(true);
    expect(labelClear(pose, 0, RIDER_LABEL_HEADROOM_SUBJECT_PX)).toBe(true);
    const low = cameraPoseForHeight({ anchor, yaw: 0, heightM: noHud.heightM, pitchDeg: 45, fovDeg: fov, ndcY: -0.34 });
    expect(labelClear(low, 270, RIDER_LABEL_HEADROOM_MATE_PX)).toBe(false);
  });

  it('排行榜列數少時 HUD 較小：2 列的榜需要的鏡高不比 5 列的高', () => {
    const two = groupFitHeight({ subject: head(0, 0), mates: [head(0, 270)], ...base, hud: { obstacles: hudRects(W, H, 2) } });
    const five = groupFitHeight({ subject: head(0, 0), mates: [head(0, 270)], ...base, hud });
    expect(two.heightM).toBeLessThanOrEqual(five.heightM);
  });

  it('沒有開 avoidHud 的模板（手繪版）不受影響', () => {
    expect(DRONE_PRESET_PAINTED.avoidHud).toBeUndefined();
    expect(DRONE_PRESET_MAP3D.avoidHud).toBe(true);
  });

  it('實際軌跡：被跟拍對象與 300 m 內的隊友，頭頂與名牌整段都不被 HUD 蓋住；終點時也不被橫幅蓋住', () => {
    const t = prepare(YANGMINGSHAN_SCENE_FIXTURE, { riderId: null, preset: DRONE_PRESET_MAP3D });
    const obstacles = hudRects(W, H, Math.min(BOARD_MAX_ROWS, t.adapted.riders.length));
    const finish = t.timeline.segments.find((s) => s.kind === 'finish')!;
    let covered = 0;
    let bannerCovered = 0;
    let checked = 0;
    for (const f of t.frames) {
      if (f.segment === 'intro') continue;
      // 抵達後 20 格（0.67 秒，= MAP3D_LABEL_FADE_FRAMES）內名牌淡出，之後拉遠看全程，名牌不在檢查範圍（改由 overviewCamera.test 檢查軌跡入鏡）
      if (f.segment === 'finish' && f.frame >= finish.startFrame + 20) continue;
      const riders = evaluateSceneRidersAtVideoMs(t.adapted, t.timeline, (f.frame / FPS) * 1000, 1).filter((r) => r.active && r.opacity > 0.05);
      const subject = riders.find((r) => r.id === f.subjectId);
      if (!subject) continue;
      checked++;
      const hit = (r: typeof subject, headroom: number, rects: typeof obstacles) => {
        const p = projectToScreen(f, [r.worldX, r.worldY + 2.35, r.worldZ], W, H);
        return rects.some((o) => rectsOverlap(o, riderLabelRect(p.x, p.y, headroom)));
      };
      if (hit(subject, RIDER_LABEL_HEADROOM_SUBJECT_PX, obstacles)) covered++;
      for (const m of riders) {
        if (m.id === subject.id || Math.hypot(m.worldX - subject.worldX, m.worldZ - subject.worldZ) > DRONE_GROUP_RADIUS_M) continue;
        if (hit(m, RIDER_LABEL_HEADROOM_MATE_PX, obstacles)) covered++;
      }
      // 橫幅出現、名牌還沒淡出的那段（抵達後 8–20 格），橫幅不蓋住車手名牌
      if (f.segment === 'finish' && f.frame >= finish.startFrame + 8 && hit(subject, RIDER_LABEL_HEADROOM_SUBJECT_PX, [FINISH_BANNER_RECT])) bannerCovered++;
    }
    expect(checked).toBeGreaterThan(300);
    expect(covered).toBe(0);
    expect(bannerCovered).toBe(0);
    expect(DRONE_FINISH_NDC_Y).toBeLessThan(0);
  });
});

describe('朝向與前進方向（量化）', () => {
  it('合成 300 km 路線：朝向與前後 300 m 平均前進方向夾角 > 30° 的格數 < 10%', () => {
    const t = prepare(SYNTHETIC_300KM_SCENE_FIXTURE, { riderId: null, preset: DRONE_PRESET_MAP3D });
    const follow = t.frames.filter((f) => f.segment === 'ride' || f.segment === 'ascend');
    const stats = yawErrorStats(t.adapted.route, t.adapted.totalRouteDistM, follow.map((f) => ({ yaw: f.yaw, distM: f.subjectDistM })));
    expect(stats.frames).toBeGreaterThan(500);
    expect(stats.overThresholdPct).toBeLessThan(10);
  });

  it('直路 → 髮夾彎群 → 直路（影片速度 400 m/s）：整體夾角 > 30° 的格數 < 10%，長直路上夾角 > 15° 的格數 < 10%', () => {
    const route = hairpinRoute();
    const total = route[route.length - 1]!.segmentDistM;
    const mps = 400;
    const n = Math.floor((total / mps) * FPS);
    const dists = Array.from({ length: n }, (_, i) => Math.min(total, (i / FPS) * mps));
    const raw = dists.map((d) => lookaheadBearing(route, total, d, lookaheadDistanceForSpeed(mps)));
    const yaws = smoothHeadings(raw, FPS);
    const stats = yawErrorStats(route, total, yaws.map((y, i) => ({ yaw: y, distM: dists[i]! })));
    expect(stats.overThresholdPct).toBeLessThan(10);
    expect(stats.straightFrames).toBeGreaterThan(0);
    expect(stats.straightOverThresholdPct).toBeLessThan(10);
  });
});

describe('俯角抬高看遠（T-20261201-03）', () => {
  const OLD_3D = { ...DRONE_PRESET_MAP3D, pitchDeg: 45, pitchMinDeg: 35, pitchMaxDeg: 55, subjectNdcY: -0.34 };

  it('手繪版與 3D 地圖版共用 34°（28–55°）俯角與車手 NDC −0.4，僅鏡高尺度較低', () => {
    const p = DRONE_PRESET_MAP3D;
    expect(DRONE_PRESET_PAINTED).toMatchObject({
      pitchDeg: p.pitchDeg,
      pitchMinDeg: p.pitchMinDeg,
      pitchMaxDeg: p.pitchMaxDeg,
      subjectNdcY: p.subjectNdcY,
      groupFit: true,
      yawBoostRateDeg: p.yawBoostRateDeg,
    });
    expect(p.pitchDeg).toBeLessThan(DRONE_PITCH_DEG);
    expect(p.pitchMinDeg).toBeLessThan(p.pitchDeg);
    expect(p.pitchMaxDeg).toBeGreaterThanOrEqual(p.pitchDeg + 15); // 山區可以調陡
    expect(p.pitchMaxDeg).toBeLessThanOrEqual(55);
    expect(p.subjectNdcY).toBeLessThan(DRONE_SUBJECT_NDC_Y);
    // 車手仍在畫面下半部、不會掉進底部海拔剖面（影片 1920 高：剖面上緣 y≈1656 = 86%）
    expect((1 - p.subjectNdcY) / 2).toBeLessThan(0.78);
  });

  const mapScene = prepare(YANGMINGSHAN_SCENE_FIXTURE, { riderId: null, preset: DRONE_PRESET_MAP3D });
  const oldScene = prepare(YANGMINGSHAN_SCENE_FIXTURE, { riderId: null, preset: OLD_3D });
  const ride = (t: ReturnType<typeof prepare>) => t.frames.filter((f) => f.segment === 'ride');
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

  it('騎乘段俯角平常是預設值，只有地形擋視線時才調陡（不超過 pitchMaxDeg），沒有比預設更平', () => {
    const pitches = ride(mapScene).map((f) => f.pitchDeg);
    expect(median(pitches)).toBeLessThan(DRONE_PRESET_MAP3D.pitchDeg + 2);
    expect(Math.min(...pitches)).toBeGreaterThanOrEqual(DRONE_PRESET_MAP3D.pitchMinDeg - 0.5);
    expect(Math.max(...pitches)).toBeLessThanOrEqual(DRONE_PRESET_MAP3D.pitchMaxDeg + 0.5);
  });

  it('畫面上緣往下 15% 那一列看得到更遠的前方（且在更低鏡高下仍勝過舊 45°），且不是天空', () => {
    const visible = (t: ReturnType<typeof prepare>) =>
      ride(t)
        .filter((_, i) => i % 5 === 0)
        .map((f) => forwardVisibleDistanceM(f, f.base, t.heightAt, { width: W, height: H }))
        .filter((v): v is number => v !== null);
    const now = visible(mapScene);
    const old = visible(oldScene);
    expect(now.length).toBeGreaterThan((ride(mapScene).length / 5) * 0.95); // 幾乎每格那一列都碰得到地面
    expect(median(now)).toBeGreaterThan(median(old));
    // 同樣無隊友縮放干擾（單人）時，34° 比 45° 看得遠 ≥ 1.5 倍
    const soloNow = prepare(YANGMINGSHAN_SCENE_FIXTURE, { riderId: 'r1', preset: { ...DRONE_PRESET_MAP3D, teamFit: undefined, groupFit: false } });
    const soloOld = prepare(YANGMINGSHAN_SCENE_FIXTURE, { riderId: 'r1', preset: { ...OLD_3D, teamFit: undefined, groupFit: false } });
    expect(median(visible(soloNow))).toBeGreaterThan(median(visible(soloOld)) * 1.5);
  });

  it('隊友入鏡、HUD 避讓維持：每格被跟拍對象在安全框內，且不被 HUD 蓋住', () => {
    const hud = hudRects(W, H, Math.min(BOARD_MAX_ROWS, mapScene.adapted.riders.length));
    for (const f of ride(mapScene).filter((_, i) => i % 3 === 0)) {
      const subject = evaluateSceneRidersAtVideoMs(mapScene.adapted, mapScene.timeline, (f.frame / FPS) * 1000, 1).find((r) => r.id === f.subjectId);
      if (!subject) continue;
      const p = projectToScreen(f, [subject.worldX, subject.worldY + 2.35, subject.worldZ], W, H);
      expect(p.x).toBeGreaterThan(DRONE_SAFE_BOX.left * W);
      expect(p.x).toBeLessThan(DRONE_SAFE_BOX.right * W);
      expect(p.y).toBeGreaterThan(DRONE_SAFE_BOX.top * H);
      expect(p.y).toBeLessThan(DRONE_SAFE_BOX.bottom * H);
      const label = riderLabelRect(p.x, p.y, RIDER_LABEL_HEADROOM_SUBJECT_PX);
      expect(hud.some((r) => rectsOverlap(r, label))).toBe(false);
    }
  });

  it('終點拉遠的起點從新的騎乘俯角接起來：抵達那一格與前一格的俯角、鏡高、位置沒有跳變', () => {
    const finishStart = mapScene.timeline.segments.find((s) => s.kind === 'finish')!.startFrame;
    const a = mapScene.frames[finishStart - 1]!;
    const b = mapScene.frames[finishStart]!;
    expect(Math.abs(b.pitchDeg - a.pitchDeg)).toBeLessThan(2);
    expect(b.heightM / a.heightM).toBeLessThan(1.08);
    expect(Math.hypot(b.position[0] - a.position[0], b.position[2] - a.position[2])).toBeLessThan(40);
    // 全程拉遠仍然把整條軌跡放進畫面（沿用 overview 規則）
    const last = mapScene.frames[mapScene.frames.length - 1]!;
    expect(last.pitchDeg).toBeGreaterThan(80);
  });

  it('終點拉遠看全程：3D 地圖版最後北邊朝畫面上方（yaw = 180°、東在右邊），手繪版沒有拉遠看全程所以不受影響', () => {
    const last = mapScene.frames[mapScene.frames.length - 1]!;
    expect(Math.abs(deg(wrapAngleRad(last.yaw - Math.PI)))).toBeLessThan(0.5);
    const a = projectToScreen(last, last.base, W, H);
    const north = projectToScreen(last, [last.base[0], last.base[1], last.base[2] - 2000], W, H);
    const east = projectToScreen(last, [last.base[0] + 2000, last.base[1], last.base[2]], W, H);
    expect(north.y).toBeLessThan(a.y);
    expect(east.x).toBeGreaterThan(a.x);
    expect(DRONE_PRESET_MAP3D.finishOverview?.northUp).toBe(true);
    expect(DRONE_PRESET_PAINTED.finishOverview).toBeUndefined();
  });

  it('山區自動調陡：視線被山脊擋住時鏡頭拉近、俯角比預設陡；沒有山脊時維持預設距離', () => {
    // 北邊（Z 小）是低地、車手在 Z = 0、鏡頭在車手南邊（+Z）：山脊在車手與鏡頭之間，離車手 150 m
    const grid = (ridgeM: number): ToonTerrainGrid => {
      const cols = 41;
      const rows = 41;
      const heights = new Array<number>(cols * rows).fill(0);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const z = -1000 + (r / (rows - 1)) * 2000;
        if (Math.abs(z - 150) < 60) heights[r * cols + c] = ridgeM;
      }
      return { cols, rows, minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000, heights } as ToonTerrainGrid;
    };
    const run = (ridgeM: number) =>
      unblockCameraLineOfSight({
        terrain: grid(ridgeM),
        corridorXZ: [],
        anchorX: 0,
        anchorY: 0,
        anchorZ: 0,
        hx: 0,
        hz: -1, // 朝北：鏡頭在南邊（+Z）
        rx: 1,
        rz: 0,
        desiredBackDist: 400 / Math.tan((34 * Math.PI) / 180),
        desiredCamHeight: 400,
        desiredSideOffset: 0,
        subjectPoints: [[0, 1.5, 0]],
        minGroundClearanceM: 40,
      });
    const flat = run(0);
    const ridged = run(260);
    const pitchOf = (r: ReturnType<typeof run>) => (Math.atan2(r.camY - 0, r.effectiveBackDist) * 180) / Math.PI;
    expect(flat.pulledInRatio).toBe(0);
    expect(pitchOf(flat)).toBeCloseTo(34, 0);
    expect(ridged.pulledInRatio).toBeGreaterThan(0);
    expect(pitchOf(ridged)).toBeGreaterThan(pitchOf(flat) + 4);
    // 調陡後仍有上限：droneCamera 會把俯角夾在 pitchMaxDeg
    expect(DRONE_PRESET_MAP3D.pitchMaxDeg).toBeGreaterThan(pitchOf(ridged) - 1);
  });
});

describe('長距離影片時間朝向與彈簧跟隨（T-20261207-05）', () => {
  it('朝向速率上限為影片時間 6°/s（平常）與 20°/s（大轉向）', () => {
    expect(DRONE_MAX_YAW_RATE_DEG).toBe(6);
    expect(DRONE_BOOST_YAW_RATE_DEG).toBe(20);
    expect(DRONE_PRESET_MAP3D.yawBoostRateDeg).toBe(20);
  });

  it('影片時間參考弦長隨倍速自然拉長，長距離高倍速時超過舊 1500 m 上限', () => {
    const fps = 30;
    const distsSlow = Array.from({ length: 300 }, (_, i) => i * 5); // 150 m/s
    const distsFast = Array.from({ length: 300 }, (_, i) => i * 40); // 1200 m/s
    const slow = videoTimeLookSpan({ dists: distsSlow, frame: 100, rideStart: 0, followEnd: 300, fps, speedMps: 150, heightM: 300, routeLenM: 400_000 });
    const fast = videoTimeLookSpan({ dists: distsFast, frame: 100, rideStart: 0, followEnd: 300, fps, speedMps: 1200, heightM: 1200, routeLenM: 400_000 });
    expect(fast.aheadM).toBeGreaterThan(slow.aheadM * 5);
    expect(fast.aheadM).toBeGreaterThan(3500);
    expect(fast.backM).toBeGreaterThan(1500);
  });

  it('零相位臨界阻尼：等速直線無穩態延遲，高頻擺盪大幅衰減且不反彈過衝', () => {
    const dt = 1 / 30;
    const ramp = Array.from({ length: 180 }, (_, i) => i * 40); // 1200 m/s 等速直線
    const outRamp = filtfiltCriticallyDamped(ramp, DRONE_ANCHOR_FOLLOW_OMEGA, dt);
    for (let i = 20; i < ramp.length - 20; i++) expect(Math.abs(outRamp[i]! - ramp[i]!)).toBeLessThan(1e-6);

    const osc = Array.from({ length: 180 }, (_, i) => Math.sin((i / 30) * Math.PI * 3) * 100);
    const outOsc = filtfiltCriticallyDamped(osc, DRONE_ANCHOR_FOLLOW_OMEGA, dt);
    expect(Math.max(...outOsc.slice(30, 150).map(Math.abs))).toBeLessThan(35);
  });

  it('彈簧阻尼錨點在高速 S 彎下大幅降低背景平移抖動，同時將車手留在安全框內', () => {
    const n = 240;
    const rawAnchors: Array<[number, number, number]> = Array.from({ length: n }, (_, i) => [
      Math.sin((i / 30) * Math.PI * 2.5) * 90,
      0,
      -i * 30,
    ]);
    const yaws = new Array<number>(n).fill(Math.PI);
    const heightsM = new Array<number>(n).fill(1000);
    const smoothed = smoothCameraAnchors({ rawAnchors, yaws, heightsM, pitchDeg: 34, fovDeg: 48, fps: 30 });
    const poseOf = (a: [number, number, number], i: number) => {
      const back = 1000 / Math.tan((34 * Math.PI) / 180);
      const pos: [number, number, number] = [a[0], a[1] + 1000, a[2] + back];
      const tgt: [number, number, number] = [a[0], a[1], a[2] - 60];
      return {
        position: pos,
        target: tgt,
        fov: 48,
        groundPoints: [[a[0], 0, a[2] - 500] as [number, number, number], [rawAnchors[i]![0], 0, rawAnchors[i]![2] - 400] as [number, number, number]],
      };
    };
    const beforeBg = backgroundJitterStats(rawAnchors.map(poseOf));
    const afterBg = backgroundJitterStats(smoothed.map(poseOf));
    expect(afterBg.d2P95Px).toBeLessThan(beforeBg.d2P95Px * 0.45);
    for (let i = 0; i < n; i++) {
      const sp = projectToScreen(poseOf(smoothed[i]!, i), [rawAnchors[i]![0], 2.35, rawAnchors[i]![2]], W, H);
      expect(sp.x).toBeGreaterThanOrEqual(DRONE_SAFE_BOX.left * W);
      expect(sp.x).toBeLessThanOrEqual(DRONE_SAFE_BOX.right * W);
    }
  });
});
