import { describe, expect, it } from 'vitest';
import { bearingDeg, haversineM } from '@cgel/shared';
import {
  angleDiffDeg,
  blendPose,
  BUTTON_ZOOM_STEP,
  CameraFollower,
  clamp2DHeight,
  clampZoomFactor,
  DEFAULT_ZOOM_FACTOR,
  free3DZoomMoveAmount,
  MAX_2D_HEIGHT_M,
  MAX_FREE_3D_HEIGHT_M,
  MAX_ZOOM_FACTOR,
  MIN_2D_HEIGHT_M,
  MIN_FREE_3D_HEIGHT_M,
  MIN_ZOOM_FACTOR,
  nextFreeZoomHeight,
  OrbitCamera,
  topDownPose,
  WHEEL_ZOOM_STEP,
  zoomByStep,
  zoomFromPinch,
  zoomFromWheel,
  circularMeanDeg,
  followPose,
  frameTargets,
  keepAboveGround,
  smoothHeading,
  type GeoTarget,
} from './cameraPose.js';

const target: GeoTarget = { lat: 24.1, lng: 121.2, heightM: 2000, headingDeg: 90 };

describe('angleDiffDeg', () => {
  it('取最短轉角並處理跨越 0°', () => {
    expect(angleDiffDeg(350, 10)).toBe(20);
    expect(angleDiffDeg(10, 350)).toBe(-20);
    expect(Math.abs(angleDiffDeg(0, 180))).toBe(180);
  });
});

describe('followPose', () => {
  it('鏡頭在目標後上方、朝向行進方向', () => {
    const pose = followPose(target, 90, { rangeM: 1000, pitchDeg: -30 });
    // 往東騎，鏡頭應在目標的西邊
    expect(bearingDeg(target, pose)).toBeCloseTo(270, 0);
    expect(haversineM(target, pose)).toBeCloseTo(1000 * Math.cos(Math.PI / 6), -1);
    expect(pose.heightM).toBeCloseTo(2000 + 500, 3);
    expect(pose.headingDeg).toBe(90);
    expect(pose.pitchDeg).toBe(-30);
  });
});

describe('smoothHeading', () => {
  it('髮夾彎時不猛甩：每一幀的轉角受角速度上限限制', () => {
    let h = 0;
    const dt = 1 / 60;
    let maxStep = 0;
    for (let i = 0; i < 60; i++) {
      const next = smoothHeading(h, 180, dt);
      maxStep = Math.max(maxStep, Math.abs(angleDiffDeg(h, next)));
      h = next;
    }
    expect(maxStep).toBeLessThanOrEqual(35 * dt + 1e-9);
    // 一秒後還沒轉完
    expect(Math.abs(angleDiffDeg(h, 180))).toBeGreaterThan(100);
  });

  it('跨越北方時走短邊', () => {
    const h = smoothHeading(350, 10, 0.1);
    expect(angleDiffDeg(350, h)).toBeGreaterThan(0);
  });

  it('最終收斂到目標', () => {
    let h = 0;
    for (let i = 0; i < 60 * 30; i++) h = smoothHeading(h, 120, 1 / 60);
    expect(h).toBeCloseTo(120, 1);
  });
});

describe('keepAboveGround', () => {
  it('鏡頭低於地面加淨空時抬高並加大俯角', () => {
    const pose = followPose(target, 90, { rangeM: 1000, pitchDeg: -10 });
    const fixed = keepAboveGround(pose, target, 2400, 60);
    expect(fixed.heightM).toBe(2460);
    expect(fixed.pitchDeg).toBeLessThan(-10);
    // 調整後的俯角仍對準目標
    const horiz = haversineM(target, fixed);
    const expectedPitch = -(Math.atan2(460, horiz) * 180) / Math.PI;
    expect(fixed.pitchDeg).toBeCloseTo(expectedPitch, 0);
  });

  it('地面夠低或不知道地面高度時不動', () => {
    const pose = followPose(target, 90);
    expect(keepAboveGround(pose, target, 100)).toBe(pose);
    expect(keepAboveGround(pose, target, null)).toBe(pose);
  });
});

describe('blendPose', () => {
  it('兩端等於輸入，方位走短邊', () => {
    const a = { lat: 0, lng: 0, heightM: 0, headingDeg: 350, pitchDeg: -10 };
    const b = { lat: 1, lng: 1, heightM: 100, headingDeg: 20, pitchDeg: -40 };
    expect(blendPose(a, b, 0)).toEqual(a);
    expect(blendPose(a, b, 1)).toMatchObject({ lat: 1, heightM: 100, pitchDeg: -40 });
    expect(blendPose(a, b, 1).headingDeg).toBeCloseTo(20, 9);
    expect(blendPose(a, b, 0.5).headingDeg).toBeCloseTo(5, 9);
  });
});

describe('frameTargets', () => {
  it('單一目標用基本距離，散開的集團拉遠', () => {
    expect(frameTargets([])).toBeNull();
    expect(frameTargets([target], 800)!.rangeM).toBe(800);
    const spread = frameTargets(
      [target, { ...target, lng: target.lng + 0.03, headingDeg: 80 }],
      800,
    )!;
    expect(spread.rangeM).toBeGreaterThan(3000);
    expect(spread.center.lng).toBeCloseTo(121.215, 6);
    expect(spread.center.headingDeg).toBeCloseTo(85, 6);
  });

  it('方位的圓形平均處理 0° 兩側', () => {
    expect(circularMeanDeg([350, 10])).toBeCloseTo(0, 6);
    expect(circularMeanDeg([null, null])).toBeNull();
  });
});

describe('CameraFollower', () => {
  it('第一幀直接就位，之後平滑跟隨方位變化', () => {
    const f = new CameraFollower({ rangeM: 900, pitchDeg: -28 });
    const p0 = f.update([{ ...target, headingDeg: 0 }], 1 / 60)!;
    expect(p0.headingDeg).toBe(0);
    const p1 = f.update([{ ...target, headingDeg: 180 }], 1 / 60)!;
    expect(Math.abs(angleDiffDeg(p0.headingDeg, p1.headingDeg))).toBeLessThan(1);
  });

  it('使用地面高度函式避免鑽地', () => {
    const f = new CameraFollower({ rangeM: 900, pitchDeg: -8 });
    const p = f.update([target], 1 / 60, () => 2500)!;
    expect(p.heightM).toBeGreaterThanOrEqual(2560);
  });

  it('回到追蹤時從使用者視角平滑飛回', () => {
    const f = new CameraFollower();
    const user = { lat: 23, lng: 120, heightM: 50_000, headingDeg: 0, pitchDeg: -60 };
    f.update([target], 1 / 60);
    f.resumeFromPose(user);
    const first = f.update([target], 1 / 60)!;
    expect(first.heightM).toBeGreaterThan(40_000);
    let last = first;
    for (let i = 0; i < 120; i++) last = f.update([target], 1 / 60)!;
    expect(last.heightM).toBeLessThan(3000);
  });
});

describe('CameraFollower.retargetFromPose（觀戰室切換集團）', () => {
  const far: GeoTarget = { lat: 24.2, lng: 121.2, heightM: 500, headingDeg: 0 };
  const start = { lat: 24.1, lng: 121.2, heightM: 1000, headingDeg: 0, pitchDeg: -30 };

  it('從目前鏡頭沿弧線飛到新目標，中途比兩端都高，結束時就位', () => {
    const f = new CameraFollower({ rangeM: 900, pitchDeg: -28 });
    f.retargetFromPose(start, 2);
    expect(f.transitioning).toBe(true);
    let mid = f.update([far], 1)!;
    const end = followPose(far, 0, { rangeM: 900, pitchDeg: -28 });
    expect(mid.heightM).toBeGreaterThan(Math.max(start.heightM, end.heightM));
    mid = f.update([far], 1.1)!;
    expect(f.transitioning).toBe(false);
    expect(mid.lat).toBeCloseTo(end.lat, 6);
    expect(mid.heightM).toBeCloseTo(end.heightM, 3);
  });

  it('過場途中不低於地面', () => {
    const f = new CameraFollower();
    f.retargetFromPose({ ...start, heightM: 100 }, 2);
    const p = f.update([{ ...far, heightM: 100 }], 0.5, () => 3000)!;
    expect(p.heightM).toBeGreaterThanOrEqual(3060);
  });

  it('blendPose 不帶弧度時與原本相同', () => {
    const a = { ...start };
    const b = { ...start, heightM: 2000 };
    expect(blendPose(a, b, 0.5).heightM).toBeCloseTo(1500);
    expect(blendPose(a, b, 0.5, 400).heightM).toBeCloseTo(1900);
  });

  it('reset() 會取消進行中的弧線過場，讓鏡頭立刻對準新目標（重播開頭／跳轉）', () => {
    const f = new CameraFollower({ rangeM: 900, pitchDeg: -28 });
    const finishOrbitPose = { lat: 24.056, lng: 121.162, heightM: 1200, headingDeg: 0, pitchDeg: -32 };
    const startRider: GeoTarget = { lat: 24.024, lng: 121.129, heightM: 0, headingDeg: 60 };
    f.retargetFromPose(finishOrbitPose, 2.4);
    expect(f.transitioning).toBe(true);
    // 跳轉／進入重播呼叫 reset()：必須立刻取消舊過場並對準起點車手
    f.reset();
    expect(f.transitioning).toBe(false);
    const pose = f.update([startRider], 1 / 60)!;
    const expected = followPose(startRider, 60, { rangeM: 900, pitchDeg: -28 });
    expect(pose.lat).toBeCloseTo(expected.lat, 6);
    expect(pose.lng).toBeCloseTo(expected.lng, 6);
    expect(pose.heightM).toBeCloseTo(expected.heightM, 3);
    expect(pose.headingDeg).toBeCloseTo(expected.headingDeg, 6);
  });
});

describe('OrbitCamera（終點環繞）', () => {
  const finish: GeoTarget = { lat: 24.02, lng: 121.13, heightM: 1100, headingDeg: null };

  it('繞一圈的時間是 periodS，鏡頭一直朝向中心', () => {
    const o = new OrbitCamera({ rangeM: 1000, pitchDeg: -30, periodS: 40 });
    o.start(null, 0);
    const a = o.update(finish, 0);
    const b = o.update(finish, 10);
    expect(angleDiffDeg(a.headingDeg, b.headingDeg)).toBeCloseTo(90, 5);
    // 鏡頭在中心的反方向、距離固定
    expect(bearingDeg(b, finish)).toBeCloseTo(b.headingDeg, 0);
    expect(haversineM(a, finish)).toBeCloseTo(haversineM(b, finish), 0);
    const full = o.update(finish, 30);
    expect(angleDiffDeg(a.headingDeg, full.headingDeg)).toBeCloseTo(0, 5);
  });

  it('從目前鏡頭飛過去，且不低於地面', () => {
    const o = new OrbitCamera();
    o.start({ lat: 23.9, lng: 121.0, heightM: 500, headingDeg: 0, pitchDeg: -30 }, 0);
    const mid = o.update(finish, 1, () => 2500);
    expect(mid.heightM).toBeGreaterThanOrEqual(2560);
    const end = o.update(finish, 5, () => 0);
    expect(haversineM(end, finish)).toBeLessThan(1200);
  });

  it('套用縮放倍率：拉近變小、拉遠變大且平滑過渡', () => {
    const o = new OrbitCamera({ rangeM: 1000, pitchDeg: -30, periodS: 40 });
    o.start(null, 0);
    const p1 = o.update(finish, 0);
    const baseDist = haversineM(p1, finish);

    o.zoomFactor = 0.5;
    // 單幀平滑靠近，不會瞬間跳到位
    const pStep = o.update(finish, 1 / 60);
    const stepDist = haversineM(pStep, finish);
    expect(stepDist).toBeLessThan(baseDist);
    expect(stepDist).toBeGreaterThan(baseDist * 0.5);

    let pNear = pStep;
    for (let i = 0; i < 180; i++) pNear = o.update(finish, 1 / 60);
    expect(haversineM(pNear, finish)).toBeCloseTo(baseDist * 0.5, -1);

    o.zoomFactor = 2;
    let pFar = pNear;
    for (let i = 0; i < 180; i++) pFar = o.update(finish, 1 / 60);
    expect(haversineM(pFar, finish)).toBeCloseTo(baseDist * 2, -1);
  });
});

describe('zoom helpers（追蹤中縮放）', () => {
  it('clampZoomFactor 夾在 0.2–8，NaN 回到預設 1', () => {
    expect(clampZoomFactor(0.05)).toBe(MIN_ZOOM_FACTOR);
    expect(clampZoomFactor(0.2)).toBe(0.2);
    expect(clampZoomFactor(1.5)).toBe(1.5);
    expect(clampZoomFactor(20)).toBe(MAX_ZOOM_FACTOR);
    expect(clampZoomFactor(Number.NaN)).toBe(DEFAULT_ZOOM_FACTOR);
  });

  it('zoomFromWheel 往上滾拉近（÷1.15）、往下滾拉遠（×1.15），支援行模式並夾範圍', () => {
    expect(zoomFromWheel(1, 100)).toBeCloseTo(WHEEL_ZOOM_STEP, 6);
    expect(zoomFromWheel(1, -100)).toBeCloseTo(1 / WHEEL_ZOOM_STEP, 6);
    expect(zoomFromWheel(1, 3, 1)).toBeCloseTo(WHEEL_ZOOM_STEP, 6);
    expect(zoomFromWheel(1, 0)).toBe(1);
    expect(zoomFromWheel(MIN_ZOOM_FACTOR, -300)).toBe(MIN_ZOOM_FACTOR);
    expect(zoomFromWheel(MAX_ZOOM_FACTOR, 300)).toBe(MAX_ZOOM_FACTOR);
  });

  it('zoomFromPinch 兩指張開拉近、收攏拉遠，距離無效時維持不變', () => {
    expect(zoomFromPinch(1, 100, 200)).toBeCloseTo(0.5, 6);
    expect(zoomFromPinch(1, 100, 50)).toBeCloseTo(2, 6);
    expect(zoomFromPinch(1, 100, 1000)).toBe(MIN_ZOOM_FACTOR);
    expect(zoomFromPinch(1, 100, 5)).toBe(MAX_ZOOM_FACTOR);
    expect(zoomFromPinch(1.5, 0, 100)).toBe(1.5);
    expect(zoomFromPinch(1.5, 100, -10)).toBe(1.5);
  });

  it('CameraFollower 套用 zoomFactor 拉近拉遠、平滑靠過去，且 reset／retarget 保留倍率', () => {
    const f = new CameraFollower({ rangeM: 1000, pitchDeg: -30 });
    const pBase = f.update([target], 1 / 60)!;
    const baseDist = haversineM(pBase, target);

    // 拉遠到 2x：單幀平滑移動，收斂後距離變 2 倍
    f.zoomFactor = 2;
    const pMid = f.update([target], 1 / 60)!;
    const midDist = haversineM(pMid, target);
    expect(midDist).toBeGreaterThan(baseDist);
    expect(midDist).toBeLessThan(baseDist * 2);

    let pFar = pMid;
    for (let i = 0; i < 180; i++) pFar = f.update([target], 1 / 60)!;
    expect(haversineM(pFar, target)).toBeCloseTo(baseDist * 2, -1);

    // 拉近到 0.5x：收斂後距離變一半
    f.zoomFactor = 0.5;
    let pNear = pFar;
    for (let i = 0; i < 180; i++) pNear = f.update([target], 1 / 60)!;
    expect(haversineM(pNear, target)).toBeCloseTo(baseDist * 0.5, -1);

    // reset 與 retargetFromPose 保留倍率
    f.reset();
    expect(f.zoomFactor).toBe(0.5);
    const pAfterReset = f.update([target], 1 / 60)!;
    expect(haversineM(pAfterReset, target)).toBeCloseTo(baseDist * 0.5, -1);

    f.retargetFromPose(pFar, 1);
    expect(f.zoomFactor).toBe(0.5);
    let pRetarget = pAfterReset;
    for (let i = 0; i < 90; i++) pRetarget = f.update([target], 1 / 60)!;
    expect(haversineM(pRetarget, target)).toBeCloseTo(baseDist * 0.5, -1);
  });
});

describe('2D 俯視追蹤（topDownPose / CameraFollower / OrbitCamera）', () => {
  it('clamp2DHeight 夾在上下限，無效值回到最小值', () => {
    expect(clamp2DHeight(10)).toBe(MIN_2D_HEIGHT_M);
    expect(clamp2DHeight(1500)).toBe(1500);
    expect(clamp2DHeight(900_000)).toBe(MAX_2D_HEIGHT_M);
    expect(clamp2DHeight(Number.NaN)).toBe(MIN_2D_HEIGHT_M);
    expect(clamp2DHeight(500_000, 120, 200_000)).toBe(200_000);
  });

  it('topDownPose 正對目標中心、正北朝上、不傾斜', () => {
    const p = topDownPose(target, 1200);
    expect(p).toEqual({
      lat: target.lat,
      lng: target.lng,
      heightM: 1200,
      headingDeg: 0,
      pitchDeg: -90,
    });
  });

  it('CameraFollower 2D 模式對準目標中心、不隨車手轉向傾斜、套用縮放倍率、過場不拱起弧線', () => {
    const f = new CameraFollower({ rangeM: 900, pitchDeg: -28 });
    f.topDown = true;
    const p0 = f.update([target], 1 / 60)!;
    expect(p0.lat).toBeCloseTo(target.lat, 6);
    expect(p0.lng).toBeCloseTo(target.lng, 6);
    expect(p0.headingDeg).toBe(0);
    expect(p0.pitchDeg).toBe(-90);
    expect(p0.heightM).toBeCloseTo(900, 3);

    // 縮放拉近一半
    f.zoomFactor = 0.5;
    let pNear = p0;
    for (let i = 0; i < 180; i++) pNear = f.update([target], 1 / 60)!;
    expect(pNear.heightM).toBeCloseTo(450, 0);
    expect(pNear.pitchDeg).toBe(-90);

    // 多位車手自動拉遠框住全體
    const farRider: GeoTarget = { lat: 24.15, lng: 121.25, heightM: 0, headingDeg: 180 };
    f.zoomFactor = 1;
    let pGroup = pNear;
    for (let i = 0; i < 300; i++) pGroup = f.update([target, farRider], 1 / 60)!;
    expect(pGroup.lat).toBeCloseTo((target.lat + farRider.lat) / 2, 5);
    expect(pGroup.lng).toBeCloseTo((target.lng + farRider.lng) / 2, 5);
    expect(pGroup.heightM).toBeGreaterThan(5000);
    expect(pGroup.headingDeg).toBe(0);
    expect(pGroup.pitchDeg).toBe(-90);

    // 過場純平移不拉高 3D 弧線
    const start2d = { lat: 24.0, lng: 121.0, heightM: 900, headingDeg: 0, pitchDeg: -90 };
    f.retargetFromPose(start2d, 2);
    const mid = f.update([target], 1)!;
    expect(mid.heightM).toBeCloseTo(900, 1);
    expect(mid.headingDeg).toBe(0);
    expect(mid.pitchDeg).toBe(-90);
  });

  it('OrbitCamera 2D 模式固定正北俯視中心，不旋轉、不傾斜', () => {
    const o = new OrbitCamera({ rangeM: 1200, pitchDeg: -32, periodS: 40 });
    o.topDown = true;
    o.start(null, 90);
    const a = o.update(target, 0);
    const b = o.update(target, 10);
    expect(a).toEqual({ lat: target.lat, lng: target.lng, heightM: 1200, headingDeg: 0, pitchDeg: -90 });
    expect(b).toEqual(a);
  });
});

describe('縮放按鈕純函式（zoomByStep / nextFreeZoomHeight / free3DZoomMoveAmount）', () => {
  it('zoomByStep 拉近除以倍率、拉遠乘以倍率並夾在上下限', () => {
    expect(zoomByStep(1, 'in')).toBeCloseTo(1 / BUTTON_ZOOM_STEP, 6);
    expect(zoomByStep(1, 'out')).toBeCloseTo(BUTTON_ZOOM_STEP, 6);
    expect(zoomByStep(MIN_ZOOM_FACTOR, 'in')).toBe(MIN_ZOOM_FACTOR);
    expect(zoomByStep(MAX_ZOOM_FACTOR, 'out')).toBe(MAX_ZOOM_FACTOR);
    expect(zoomByStep(Number.NaN, 'in')).toBeCloseTo(1 / BUTTON_ZOOM_STEP, 6);
    expect(zoomByStep(2, 'in', 0.5)).toBe(2);
  });

  it('nextFreeZoomHeight 在上下限內縮放，不穿過邊界', () => {
    expect(nextFreeZoomHeight(900, 'in', 120, 400_000)).toBeCloseTo(600, 6);
    expect(nextFreeZoomHeight(900, 'out', 120, 400_000)).toBeCloseTo(1350, 6);
    expect(nextFreeZoomHeight(140, 'in', 120, 400_000)).toBe(120);
    expect(nextFreeZoomHeight(350_000, 'out', 120, 400_000)).toBe(400_000);
    expect(nextFreeZoomHeight(Number.NaN, 'in', 120, 400_000)).toBe(120);
  });

  it('free3DZoomMoveAmount 到達上下限時回傳 0，避免穿地或超出國家範圍', () => {
    expect(free3DZoomMoveAmount(900, 'in')).toBeCloseTo(300, 6);
    expect(free3DZoomMoveAmount(900, 'out')).toBeCloseTo(450, 6);
    expect(free3DZoomMoveAmount(MIN_FREE_3D_HEIGHT_M, 'in')).toBe(0);
    expect(free3DZoomMoveAmount(400_000, 'out', MIN_FREE_3D_HEIGHT_M, 400_000)).toBe(0);
    expect(free3DZoomMoveAmount(MAX_FREE_3D_HEIGHT_M, 'out')).toBe(0);
    expect(free3DZoomMoveAmount(Number.NaN, 'in')).toBe(0);
  });
});
