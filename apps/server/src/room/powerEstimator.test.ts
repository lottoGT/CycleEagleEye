import { describe, expect, it } from 'vitest';
import { DEFAULT_BIKE_KG, estimatePowerW, type RoutePoint } from '@cgel/shared';
import {
  createPowerState,
  roadHoodsCdA,
  routeGradeAtDistance,
  stepRiderPower,
} from './powerEstimator.js';

/** 建立合成路線（使用赤道虛擬座標，不含任何真實地點） */
function syntheticRoute(profile: readonly { distM: number; eleM: number | null; gradePct?: number }[]): RoutePoint[] {
  return profile.map((p) => ({
    lat: 0,
    lng: p.distM / 111_320,
    distM: p.distM,
    eleM: p.eleM,
    gradePct: p.gradePct ?? 0,
  }));
}

describe('roadHoodsCdA', () => {
  it('restores road-hoods Cd (~1.0) when height is provided so 170cm/68kg aligns with the 0.32 default', () => {
    expect(roadHoodsCdA(null, 68)).toBe(0.32);
    const cda170 = roadHoodsCdA(170, 68);
    expect(cda170).toBeCloseTo(0.319, 2);
    expect(roadHoodsCdA(185, 85)).toBeGreaterThan(cda170);
    expect(roadHoodsCdA(158, 50)).toBeLessThan(cda170);
  });
});

describe('routeGradeAtDistance', () => {
  it('smooths out a narrow 90m SRTM stair-step bump using a ±150m window', () => {
    // 模擬 29.7 km 處的 SRTM 假山丘：真實為平緩微下坡，但 DEM 在 500..600 m 處突起 +10 m 後回落
    const route = syntheticRoute([
      { distM: 0, eleM: 80 },
      { distM: 400, eleM: 78 },
      { distM: 500, eleM: 78, gradePct: 10 },
      { distM: 600, eleM: 88, gradePct: 10 },
      { distM: 700, eleM: 77, gradePct: -11 },
      { distM: 1000, eleM: 75 },
    ]);
    const g = routeGradeAtDistance(route, 550);
    expect(g).not.toBeNull();
    // 舊的 50 m 視窗會算出 +10%；300 m 視窗把單格突起大幅壓低到 ~1% 以內
    expect(Math.abs(g!)).toBeLessThan(2);
  });

  it('returns null instead of pretending 0% when the route has no elevation data', () => {
    const flatNoEle = syntheticRoute([
      { distM: 0, eleM: null },
      { distM: 1000, eleM: null },
    ]);
    expect(routeGradeAtDistance(flatNoEle, 500)).toBeNull();
  });
});

describe('stepRiderPower', () => {
  const riderKg = 68;
  const cdaM2 = roadHoodsCdA(170, riderKg);

  it('eliminates false high-power spikes when device elevation shows gentle descent across a DEM bump', () => {
    // 合成重現 33.5 km/h（9.3 m/s）微下坡遇到 DEM +10 m 假山丘的情境
    const route = syntheticRoute([
      { distM: 0, eleM: 86 },
      { distM: 200, eleM: 83 },
      { distM: 300, eleM: 78, gradePct: 9.6 },
      { distM: 400, eleM: 88, gradePct: 9.6 },
      { distM: 500, eleM: 76, gradePct: -9 },
      { distM: 800, eleM: 70 },
    ]);

    let state = createPowerState();
    let lastPower: number | null = null;
    // 每 5 秒前進 46.5 m（33.5 km/h），裝置氣壓高度穩定以 -1.5% 下降
    for (let step = 0; step <= 8; step++) {
      const dist = step * 46.5;
      const res = stepRiderPower({
        prevState: state,
        ts: 1_000_000 + step * 5000,
        speedMps: 33.5 / 3.6,
        movedM: step === 0 ? 0 : 46.5,
        riddenM: dist,
        gpsJumped: false,
        deviceEleM: 86 - dist * 0.015,
        routePoints: route,
        routeDistM: dist,
        measuredW: null,
        riderKg,
        cdaM2,
      });
      state = res.state;
      lastPower = res.power.powerW;
      expect(res.power.powerEstimated).toBe(true);
      // 舊演算法在 dist ≈ 325..375 m 會衝到 650–855 W；校準後全程應維持在合理平路／微下坡功率（< 260 W）
      expect(res.power.powerW!).toBeLessThan(260);
    }
    expect(lastPower).not.toBeNull();
  });

  it('tracks slope flattening after a climb crest instead of staying Above 500 W from lagged DEM grade', () => {
    // 前 250 m 為 9.5% 陡坡，之後轉為 4.5% 緩坡，但 DEM 網格延遲到 350 m 才變緩
    const route = syntheticRoute([
      { distM: 0, eleM: 50 },
      { distM: 250, eleM: 74, gradePct: 13.5 },
      { distM: 350, eleM: 88, gradePct: 13.5 },
      { distM: 600, eleM: 99, gradePct: 4.4 },
    ]);

    let state = createPowerState();
    let atCrestW = 0;
    for (let step = 0; step <= 13; step++) {
      const speedKph = step < 10 ? 16.5 : 18.3;
      const dM = step === 0 ? 0 : (speedKph / 3.6) * 5;
      const riddenM = state.lastRiddenM + dM;
      const trueEle = riddenM <= 250 ? 50 + riddenM * 0.095 : 73.75 + (riddenM - 250) * 0.045;
      const res = stepRiderPower({
        prevState: state,
        ts: 2_000_000 + step * 5000,
        speedMps: speedKph / 3.6,
        movedM: dM,
        riddenM,
        gpsJumped: false,
        deviceEleM: trueEle,
        routePoints: route,
        routeDistM: riddenM,
        measuredW: null,
        riderKg,
        cdaM2,
      });
      state = res.state;
      if (step === 13) atCrestW = res.power.powerW!;
    }
    // 過坡頂進入 4.5% 段（約 320 m）時應明顯低於舊版的 520–570 W
    expect(atCrestW).toBeLessThan(380);
    expect(atCrestW).toBeGreaterThan(180);
  });

  it('automatically downweights noisy GPS altitude (±12m jitter) and relies on the route profile', () => {
    const flatRoute = syntheticRoute([
      { distM: 0, eleM: 20 },
      { distM: 1000, eleM: 20 },
    ]);
    const steadyFlatW = estimatePowerW({
      speedMps: 8,
      gradePct: 0,
      riderKg,
      bikeKg: DEFAULT_BIKE_KG,
      cdaM2,
    });

    let state = createPowerState();
    const noisyOffsets = [0, 14, -12, 15, -13, 11, -14, 12, -11, 13];
    const estimates: number[] = [];
    for (let i = 0; i < noisyOffsets.length; i++) {
      const riddenM = i * 40;
      const res = stepRiderPower({
        prevState: state,
        ts: 3_000_000 + i * 5000,
        speedMps: 8,
        movedM: i === 0 ? 0 : 40,
        riddenM,
        gpsJumped: false,
        deviceEleM: 20 + noisyOffsets[i]!,
        routePoints: flatRoute,
        routeDistM: riddenM,
        measuredW: null,
        riderKg,
        cdaM2,
      });
      state = res.state;
      if (i >= 4) estimates.push(res.power.powerW!);
    }
    // 若直接信 ±12 m / 60 m（±20% 坡度），功率會在 0 W 與 >1000 W 劇烈震盪；自適應加權後維持在平路值附近
    for (const w of estimates) {
      expect(Math.abs(w - steadyFlatW)).toBeLessThan(70);
    }
  });

  it('zeroes out stationary GPS Doppler speed drift at a stop on a steep hill', () => {
    const climbRoute = syntheticRoute([
      { distM: 0, eleM: 0 },
      { distM: 500, eleM: 40 }, // 8%
    ]);
    const first = stepRiderPower({
      ts: 10_000,
      speedMps: 4.5,
      movedM: 0,
      riddenM: 200,
      gpsJumped: false,
      deviceEleM: 16,
      routePoints: climbRoute,
      routeDistM: 200,
      measuredW: null,
      riderKg,
      cdaM2,
    });
    // 車手停在紅燈（movedM = 1.2 m < 3 m），但手機 GPS 都卜勒回報 6.5 km/h（1.8 m/s）
    const stopped = stepRiderPower({
      prevState: first.state,
      ts: 15_000,
      speedMps: 1.8,
      movedM: 1.2,
      riddenM: 200,
      gpsJumped: false,
      deviceEleM: 16.1,
      routePoints: climbRoute,
      routeDistM: 200,
      measuredW: null,
      riderKg,
      cdaM2,
    });
    expect(stopped.power).toEqual({ powerW: 0, powerEstimated: true, wPerKg: 0 });
  });

  it('accounts for acceleration and deceleration, and never alters measured power', () => {
    const flatRoute = syntheticRoute([
      { distM: 0, eleM: 10 },
      { distM: 1000, eleM: 10 },
    ]);
    const s0 = stepRiderPower({
      ts: 0,
      speedMps: 6,
      movedM: 0,
      riddenM: 100,
      gpsJumped: false,
      deviceEleM: 10,
      routePoints: flatRoute,
      routeDistM: 100,
      measuredW: null,
      riderKg,
      cdaM2,
    });
    // 加速：6 -> 9 m/s（5 秒）
    const accel = stepRiderPower({
      prevState: s0.state,
      ts: 5000,
      speedMps: 9,
      movedM: 37.5,
      riddenM: 137.5,
      gpsJumped: false,
      deviceEleM: 10,
      routePoints: flatRoute,
      routeDistM: 137.5,
      measuredW: null,
      riderKg,
      cdaM2,
    });
    const steadyAtSameSmoothV = estimatePowerW({
      speedMps: accel.state.smoothSpeedMps!,
      gradePct: 0,
      riderKg,
      bikeKg: DEFAULT_BIKE_KG,
      cdaM2,
    });
    expect(accel.power.powerW!).toBeGreaterThan(steadyAtSameSmoothV + 40);

    // 減速：9 -> 5.5 m/s（5 秒）
    const decel = stepRiderPower({
      prevState: accel.state,
      ts: 10_000,
      speedMps: 5.5,
      movedM: 35,
      riddenM: 172.5,
      gpsJumped: false,
      deviceEleM: 10,
      routePoints: flatRoute,
      routeDistM: 172.5,
      measuredW: null,
      riderKg,
      cdaM2,
    });
    const steadyDecelV = estimatePowerW({
      speedMps: decel.state.smoothSpeedMps!,
      gradePct: 0,
      riderKg,
      bikeKg: DEFAULT_BIKE_KG,
      cdaM2,
    });
    expect(decel.power.powerW!).toBeLessThan(steadyDecelV - 30);

    // 有功率計時原封不動回傳量測值，powerEstimated 為 false
    const meter = stepRiderPower({
      prevState: decel.state,
      ts: 15_000,
      speedMps: 8,
      movedM: 40,
      riddenM: 212.5,
      gpsJumped: false,
      deviceEleM: 10,
      routePoints: flatRoute,
      routeDistM: 212.5,
      measuredW: 245,
      riderKg,
      cdaM2,
    });
    expect(meter.power).toEqual({ powerW: 245, powerEstimated: false, wPerKg: 3.6 });
  });
});

it('keeps stopped power at estimated zero without grade, preserving unknown speed and meter readings', () => {
  const input = {
    ts: 5000, speedMps: 0, movedM: 0, riddenM: 100, gpsJumped: false,
    deviceEleM: null, routePoints: null, routeDistM: null, measuredW: null,
    riderKg: 68, cdaM2: 0.32,
  };
  const stop = stepRiderPower(input);
  expect(stop.gradePct).toBeNull();
  expect(stop.power).toEqual({ powerW: 0, powerEstimated: true, wPerKg: 0 });
  const drift = stepRiderPower({ ...input, prevState: stop.state, ts: 10000, speedMps: 1.8, movedM: 1 });
  expect(drift.power).toEqual(stop.power);
  expect(stepRiderPower({ ...input, measuredW: 34 }).power)
    .toEqual({ powerW: 34, powerEstimated: false, wPerKg: 0.5 });
  expect(stepRiderPower({ ...input, speedMps: null }).power)
    .toEqual({ powerW: null, powerEstimated: false, wPerKg: null });
});
