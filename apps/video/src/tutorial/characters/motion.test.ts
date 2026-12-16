import { describe, expect, it } from 'vitest';
import {
  CHIBI_BIKE_RIG,
  chibiRiderPose,
  CLICK_PERIOD_SEC,
  easeInOutCubic,
  glancePose,
  lockOnScreen,
  mousePose,
  PAPER_YAW,
  RIDER_SPEED,
  smoothstep,
  typingPose,
  TYPING_BURST_SEC,
} from './motion.js';

const FPS = 30;

describe('緩動', () => {
  it('smoothstep 與 easeInOutCubic 的端點與中點', () => {
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5);
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
  });
});

describe('小光踩踏', () => {
  it('輪子轉角 × 半徑 = 前進距離（不打滑）', () => {
    const p = chibiRiderPose(90, FPS);
    expect(p.distance).toBeCloseTo(3 * RIDER_SPEED);
    expect(Math.abs(p.wheelAngle) * CHIBI_BIKE_RIG.wheelRadius).toBeCloseTo(p.distance);
  });
  it('左右踏板相差半圈、腳踩得到踏板', () => {
    const p = chibiRiderPose(17, FPS);
    const { bb, crankLen, thighLen, shinLen } = CHIBI_BIKE_RIG;
    expect(p.leftLeg.pedal.x - bb.x).toBeCloseTo(-(p.rightLeg.pedal.x - bb.x));
    expect(Math.hypot(p.rightLeg.pedal.x - bb.x, p.rightLeg.pedal.y - bb.y)).toBeCloseTo(crankLen);
    // 膝蓋到踏板的距離 = 小腿長（腳沒有離開踏板）
    for (const leg of [p.leftLeg, p.rightLeg]) {
      expect(Math.hypot(leg.pedal.x - leg.knee.x, leg.pedal.y - leg.knee.y)).toBeLessThanOrEqual(shinLen + 0.02);
      expect(Math.hypot(leg.knee.x - CHIBI_BIKE_RIG.hip.x, leg.knee.y - CHIBI_BIKE_RIG.hip.y)).toBeLessThanOrEqual(thighLen + 0.03);
    }
  });
  it('踏板一直在轉（不同幀曲柄角不同）', () => {
    expect(chibiRiderPose(0, FPS).crankAngle).not.toBeCloseTo(chibiRiderPose(5, FPS).crankAngle);
  });
});

describe('阿嬤打字', () => {
  it('打字時左右拇指交替，不會同時按下', () => {
    for (let f = 0; f < TYPING_BURST_SEC * FPS; f++) {
      const p = typingPose(f, FPS);
      expect(p.typing).toBe(true);
      expect(Math.min(p.leftThumb, p.rightThumb)).toBe(0);
    }
  });
  it('停頓時兩指抬起、頭稍微抬高', () => {
    const typing = typingPose(15, FPS);
    const pause = typingPose(Math.round((TYPING_BURST_SEC + 0.5) * FPS), FPS);
    expect(pause.typing).toBe(false);
    expect(pause.leftThumb + pause.rightThumb).toBe(0);
    expect(pause.headPitch).toBeLessThan(typing.headPitch);
    expect(pause.headPitch).toBeGreaterThan(0.2);
  });
});

describe('阿傑偷瞄', () => {
  it('大部分時間看文件，週期中段轉頭看螢幕', () => {
    expect(glancePose(0, FPS).headYaw).toBeCloseTo(PAPER_YAW);
    expect(glancePose(Math.round(3 * FPS), FPS).headYaw).toBeCloseTo(0, 1);
    expect(glancePose(Math.round(3 * FPS), FPS).onScreen).toBeGreaterThan(0.95);
  });
  it('眼睛比頭先轉向螢幕', () => {
    const p = glancePose(Math.round(1.98 * FPS), FPS);
    expect(p.eyeShift).toBeGreaterThan(0);
    expect(p.onScreen).toBe(0);
  });
  it('lockOnScreen(1) 一定正看螢幕', () => {
    const p = lockOnScreen(glancePose(0, FPS), 1);
    expect(p.headYaw).toBe(0);
    expect(p.onScreen).toBe(1);
  });
});

describe('小騾點滑鼠', () => {
  it('每個週期點一下，點的時候滑鼠不動', () => {
    let presses = 0;
    let prev = 0;
    const frames = Math.round(CLICK_PERIOD_SEC * 4 * FPS);
    for (let f = 0; f < frames; f++) {
      const p = mousePose(f, FPS);
      if (p.press > 0 && prev === 0) {
        presses++;
        const before = mousePose(f - 3, FPS);
        expect(p.dx).toBeCloseTo(before.dx);
        expect(p.dz).toBeCloseTo(before.dz);
      }
      prev = p.press;
    }
    expect(presses).toBe(4);
  });
  it('滑鼠位移很小（桌面上幾公分）', () => {
    for (let f = 0; f < 300; f += 7) {
      const p = mousePose(f, FPS);
      expect(Math.abs(p.dx)).toBeLessThan(0.05);
      expect(Math.abs(p.dz)).toBeLessThan(0.05);
    }
  });
});
