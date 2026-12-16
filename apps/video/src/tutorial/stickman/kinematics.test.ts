import { describe, expect, it } from 'vitest';
import {
  BIKE,
  BODY,
  boneLengths,
  cheeringSkeleton,
  pedalPositions,
  ridingSkeleton,
  seatedSkeleton,
  twoBoneIK,
  type Skeleton,
} from './kinematics.js';

const expectBonesIntact = (s: Skeleton, torsoTol = 1.5) => {
  const b = boneLengths(s) as Record<string, number>;
  expect(Math.abs(b.torso! - BODY.torso)).toBeLessThan(torsoTol);
  for (const k of ['upperArmNear', 'upperArmFar'] as const) expect(b[k]).toBeCloseTo(BODY.upperArm, 4);
  for (const k of ['forearmNear', 'forearmFar'] as const) expect(b[k]).toBeCloseTo(BODY.forearm, 4);
  for (const k of ['thighNear', 'thighFar'] as const) expect(b[k]).toBeCloseTo(BODY.thigh, 4);
  for (const k of ['shinNear', 'shinFar'] as const) expect(b[k]).toBeCloseTo(BODY.shin, 4);
};

const d = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('twoBoneIK', () => {
  it('可達時末端正好在目標，兩節長度不變', () => {
    const root = { x: 0, y: 0 };
    const target = { x: 30, y: 40 };
    const { joint, end } = twoBoneIK(root, target, 40, 30, 1);
    expect(end.x).toBeCloseTo(30, 6);
    expect(end.y).toBeCloseTo(40, 6);
    expect(d(root, joint)).toBeCloseTo(40, 6);
    expect(d(joint, end)).toBeCloseTo(30, 6);
  });

  it('太遠時伸直停在邊緣，仍然相連', () => {
    const { joint, end } = twoBoneIK({ x: 0, y: 0 }, { x: 500, y: 0 }, 40, 30, 1);
    expect(end.x).toBeCloseTo(70, 4);
    expect(d(joint, end)).toBeCloseTo(30, 4);
  });

  it('bend 決定關節彎向哪一側', () => {
    const a = twoBoneIK({ x: 0, y: 0 }, { x: 0, y: 60 }, 40, 40, 1).joint;
    const b = twoBoneIK({ x: 0, y: 0 }, { x: 0, y: 60 }, 40, 40, -1).joint;
    expect(a.x).toBeLessThan(0);
    expect(b.x).toBeGreaterThan(0);
  });
});

describe('騎車動作', () => {
  it('曲柄轉一整圈，腳一直踩在踏板上、骨頭長度不變、膝蓋在前方', () => {
    for (let i = 0; i < 72; i++) {
      const theta = (i / 72) * Math.PI * 2;
      const s = ridingSkeleton(theta);
      const pedals = pedalPositions(theta);
      expect(d(s.footNear, pedals.near)).toBeLessThan(1e-6);
      expect(d(s.footFar, pedals.far)).toBeLessThan(1e-6);
      expect(d(s.handNear, BIKE.hoods)).toBeLessThan(1e-6);
      expectBonesIntact(s);
      expect(s.kneeNear.x).toBeGreaterThan(s.hip.x);
      // 腿在最低點也不能完全伸直（否則腳離開踏板）
      expect(d(s.hip, pedals.near)).toBeLessThan(BODY.thigh + BODY.shin - 4);
    }
  });

  it('相鄰幀關節移動量小（動作順、不跳）', () => {
    const step = (Math.PI * 2) / 30; // 每秒 60 轉、30 fps 的一幀
    let prev = ridingSkeleton(0);
    for (let i = 1; i <= 60; i++) {
      const s = ridingSkeleton(i * step);
      // 每秒一圈時膝蓋每幀約移動 3–8 單位；超過 10 就是跳動
      expect(d(s.kneeNear, prev.kneeNear)).toBeLessThan(10);
      expect(d(s.head, prev.head)).toBeLessThan(1);
      prev = s;
    }
  });
});

describe('坐姿與加油', () => {
  it('坐著拿手機：手到目標、腳在地上', () => {
    const s = seatedSkeleton({
      seat: { x: 0, y: 0 },
      floorY: 50,
      lean: 0.15,
      handNearTarget: { x: 30, y: -40 },
      handFarTarget: { x: 28, y: -38 },
      breath: 0.3,
    });
    expect(d(s.handNear, { x: 30, y: -40 })).toBeLessThan(1e-6);
    expect(s.footNear.y).toBeCloseTo(50, 6);
    expectBonesIntact(s);
  });

  it('揮手時骨頭長度不變，揮手的手在頭頂附近', () => {
    for (let i = 0; i < 40; i++) {
      const s = cheeringSkeleton({ feetY: 200, x: 0, wave: i * 0.3, bothHands: i % 2 === 0 });
      expectBonesIntact(s);
      expect(s.handNear.y).toBeLessThan(s.shoulder.y);
      expect(s.footNear.y).toBeCloseTo(200, 6);
    }
  });
});
