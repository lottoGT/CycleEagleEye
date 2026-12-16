/**
 * 踩踏兩段 IK（餘弦定理）與曲柄／輪組旋轉的純函式。
 * 局部座標採單車矢狀面：+x 朝車頭（前方）、+y 朝上。
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface TwoBoneIKResult {
  knee: Vec2;
  /** 大腿從 hip 指向 knee 的角度（弧度，相對於 +x 軸） */
  thighAngle: number;
  /** 小腿從 knee 指向 foot 的角度（弧度，相對於 +x 軸） */
  shinAngle: number;
  hipToFootDist: number;
}

/**
 * 2D 兩段逆向運動學（hip -> knee -> foot）。
 * bendDir = 1 時膝蓋往前（+x 側）彎曲，符合騎士踩踏解剖方向。
 */
export function solveTwoBoneIK(
  hip: Vec2,
  foot: Vec2,
  thighLen: number,
  shinLen: number,
  bendDir: 1 | -1 = 1,
): TwoBoneIKResult {
  const dx = foot.x - hip.x;
  const dy = foot.y - hip.y;
  const rawDist = Math.hypot(dx, dy);
  const minDist = Math.abs(thighLen - shinLen) + 1e-4;
  const maxDist = thighLen + shinLen - 1e-4;
  const d = Math.max(minDist, Math.min(maxDist, rawDist));

  // 單位軸向量 u（hip -> foot）與其垂直向量 p
  const ux = rawDist > 1e-6 ? dx / rawDist : 0;
  const uy = rawDist > 1e-6 ? dy / rawDist : -1;

  // 餘弦定理：a = hip 到膝蓋在 u 上的投影，h = 垂直高度
  const a = (thighLen * thighLen - shinLen * shinLen + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, thighLen * thighLen - a * a));

  // 向量 (-uy, ux) 當 foot 在 hip 下方（uy < 0）時指向 +x（前方）
  const px = -uy * bendDir;
  const py = ux * bendDir;

  const knee: Vec2 = {
    x: hip.x + ux * a + px * h,
    y: hip.y + uy * a + py * h,
  };

  return {
    knee,
    thighAngle: Math.atan2(knee.y - hip.y, knee.x - hip.x),
    shinAngle: Math.atan2(foot.y - knee.y, foot.x - knee.x),
    hipToFootDist: d,
  };
}

export interface BikeRigDimensions {
  /** 曲柄軸（五通）在單車局部矢狀面座標 */
  bb: Vec2;
  /** 坐墊髖關節在單車局部矢狀面座標 */
  hip: Vec2;
  crankLen: number;
  thighLen: number;
  shinLen: number;
  wheelRadius: number;
}

export const DEFAULT_BIKE_RIG: BikeRigDimensions = {
  bb: { x: 0.0, y: 0.32 },
  hip: { x: -0.22, y: 1.02 },
  crankLen: 0.175,
  thighLen: 0.44,
  shinLen: 0.43,
  wheelRadius: 0.34,
};

export interface LegPose {
  pedal: Vec2;
  knee: Vec2;
  thighAngle: number;
  shinAngle: number;
  shoeAngle: number;
}

export interface RiderPedalPose {
  crankAngle: number;
  wheelAngle: number;
  /** 隨踩踏節奏的微幅身體起伏（公尺） */
  torsoBobY: number;
  leftLeg: LegPose;
  rightLeg: LegPose;
}

/** 由 frame 計算整套踩踏姿態（左右踏板相位差 π，純函式） */
export function computePedalPose(
  frame: number,
  fps = 30,
  cadenceRpm = 78,
  phaseOffsetRad = 0,
  rig: BikeRigDimensions = DEFAULT_BIKE_RIG,
): RiderPedalPose {
  const timeSec = frame / fps;
  // 順時針踩踏（從右側看 +x 往前、+y 往上，往前下方踩即角度遞減）
  const crankAngle = phaseOffsetRad - timeSec * (cadenceRpm / 60) * Math.PI * 2;
  const wheelAngle = crankAngle * 2.1;
  const torsoBobY = Math.sin(crankAngle * 2) * 0.018;

  const hip: Vec2 = { x: rig.hip.x, y: rig.hip.y + torsoBobY };

  const makeLeg = (angle: number): LegPose => {
    const pedal: Vec2 = {
      x: rig.bb.x + Math.cos(angle) * rig.crankLen,
      y: rig.bb.y + Math.sin(angle) * rig.crankLen,
    };
    const ik = solveTwoBoneIK(hip, pedal, rig.thighLen, rig.shinLen, 1);
    // 腳踝隨曲柄位置微傾
    const shoeAngle = -0.18 + Math.sin(angle) * 0.14;
    return {
      pedal,
      knee: ik.knee,
      thighAngle: ik.thighAngle,
      shinAngle: ik.shinAngle,
      shoeAngle,
    };
  };

  return {
    crankAngle,
    wheelAngle,
    torsoBobY,
    rightLeg: makeLeg(crankAngle),
    leftLeg: makeLeg(crankAngle + Math.PI),
  };
}
