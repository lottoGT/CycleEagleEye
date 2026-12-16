/**
 * 火柴人的骨架計算（純函式）。所有動作都由「軀幹位置＋手腳目標點」經兩節 IK 解出關節，
 * 手腳長度固定，關節永遠接在一起，不會斷開；動作只用連續函數（sin、曲柄角）驅動，不會抖。
 * 座標是 SVG 座標（y 向下），單位是火柴人比例單位，元件再整體縮放。
 */

export interface Pt {
  x: number;
  y: number;
}

export interface Skeleton {
  hip: Pt;
  shoulder: Pt;
  head: Pt;
  /** 遠側（畫在身體後面）與近側的手腳 */
  elbowFar: Pt;
  handFar: Pt;
  elbowNear: Pt;
  handNear: Pt;
  kneeFar: Pt;
  footFar: Pt;
  kneeNear: Pt;
  footNear: Pt;
}

export const BODY = {
  headR: 15,
  neck: 7,
  torso: 54,
  upperArm: 31,
  forearm: 29,
  thigh: 46,
  shin: 46,
} as const;

const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

/**
 * 兩節 IK：從 root 伸到 target，兩節長 l1、l2，回傳中間關節與實際末端。
 * target 太遠時伸直並停在可達範圍邊緣（末端仍與關節相連）。
 * bend = 1 時關節彎向 root→target 方向的左手邊（SVG 座標中為順時針側），-1 相反。
 */
export function twoBoneIK(root: Pt, target: Pt, l1: number, l2: number, bend: 1 | -1): { joint: Pt; end: Pt } {
  const dx = target.x - root.x;
  const dy = target.y - root.y;
  const raw = Math.hypot(dx, dy);
  const maxReach = l1 + l2 - 1e-6;
  const minReach = Math.abs(l1 - l2) + 1e-6;
  const d = Math.min(maxReach, Math.max(minReach, raw));
  const ux = raw > 1e-9 ? dx / raw : 1;
  const uy = raw > 1e-9 ? dy / raw : 0;
  const end = { x: root.x + ux * d, y: root.y + uy * d };
  // 餘弦定理：關節沿 root→end 的投影長 a，垂直偏移 h
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const joint = {
    x: root.x + ux * a - uy * h * bend,
    y: root.y + uy * a + ux * h * bend,
  };
  return { joint, end };
}

function headFrom(hip: Pt, shoulder: Pt, tilt = 0): Pt {
  const len = dist(hip, shoulder) || 1;
  const ux = (shoulder.x - hip.x) / len;
  const uy = (shoulder.y - hip.y) / len;
  const r = BODY.neck + BODY.headR;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  return { x: shoulder.x + (ux * c - uy * s) * r, y: shoulder.y + (ux * s + uy * c) * r };
}

function shoulderFrom(hip: Pt, leanRad: number): Pt {
  // leanRad = 0 直立，正值往前（+x）傾
  return { x: hip.x + Math.sin(leanRad) * BODY.torso, y: hip.y - Math.cos(leanRad) * BODY.torso };
}

function arm(shoulder: Pt, target: Pt, bend: 1 | -1) {
  const { joint, end } = twoBoneIK(shoulder, target, BODY.upperArm, BODY.forearm, bend);
  return { elbow: joint, hand: end };
}

function leg(hip: Pt, target: Pt, bend: 1 | -1) {
  const { joint, end } = twoBoneIK(hip, target, BODY.thigh, BODY.shin, bend);
  return { knee: joint, foot: end };
}

/** 公路車幾何（以五通 BB 為原點，y 向下），`Bicycle` 元件也用同一組數字 */
export const BIKE = {
  crank: 16,
  wheelR: 34,
  rearAxle: { x: -54, y: -8 },
  frontAxle: { x: 58, y: -8 },
  saddle: { x: -20, y: -68 },
  seatCluster: { x: -16, y: -60 },
  headTop: { x: 44, y: -64 },
  headBottom: { x: 49, y: -42 },
  hoods: { x: 58, y: -66 },
} as const;

/** 曲柄角 θ 時的兩個踏板位置（近側踏板在 θ，遠側差 180°） */
export function pedalPositions(theta: number): { near: Pt; far: Pt } {
  return {
    near: { x: Math.cos(theta) * BIKE.crank, y: Math.sin(theta) * BIKE.crank },
    far: { x: Math.cos(theta + Math.PI) * BIKE.crank, y: Math.sin(theta + Math.PI) * BIKE.crank },
  };
}

/** 騎車：臀部在座墊、手在變把、腳踩踏板；曲柄每轉一圈身體有兩次很小的起伏 */
export function ridingSkeleton(theta: number): Skeleton {
  const bob = Math.sin(theta * 2) * 0.8;
  const hip = { x: BIKE.saddle.x, y: BIKE.saddle.y + 1 + bob * 0.3 };
  const shoulder = { x: hip.x + 41, y: hip.y - 35 + bob };
  const pedals = pedalPositions(theta);
  // 膝蓋往前上方彎：從臀部往下伸，彎向 +x 側
  const near = leg(hip, pedals.near, -1);
  const far = leg(hip, pedals.far, -1);
  // 手肘往後下方彎（公路車騎姿）
  const handNear = arm(shoulder, BIKE.hoods, 1);
  const handFar = arm(shoulder, { x: BIKE.hoods.x - 2, y: BIKE.hoods.y + 1 }, 1);
  return {
    hip,
    shoulder,
    head: headFrom(hip, shoulder, -0.55),
    elbowNear: handNear.elbow,
    handNear: handNear.hand,
    elbowFar: handFar.elbow,
    handFar: handFar.hand,
    kneeNear: near.knee,
    footNear: near.foot,
    kneeFar: far.knee,
    footFar: far.foot,
  };
}

/**
 * 坐著（沙發或椅子）：臀部在 seat，腳放在地上；手伸向 handTarget（手機、鍵盤）。
 * breath 0–1 的呼吸相位讓上身有極小的起伏，看起來是活的。
 */
export function seatedSkeleton(opts: {
  seat: Pt;
  floorY: number;
  lean: number;
  handNearTarget: Pt;
  handFarTarget: Pt;
  breath: number;
  headTilt?: number;
}): Skeleton {
  const { seat, floorY, lean, breath } = opts;
  const hip = seat;
  const shoulder = shoulderFrom(hip, lean + Math.sin(breath * Math.PI * 2) * 0.015);
  const footNear = { x: hip.x + 44, y: floorY };
  const footFar = { x: hip.x + 38, y: floorY };
  const near = leg(hip, footNear, -1);
  const far = leg(hip, footFar, -1);
  const handNear = arm(shoulder, opts.handNearTarget, 1);
  const handFar = arm(shoulder, opts.handFarTarget, 1);
  return {
    hip,
    shoulder,
    head: headFrom(hip, shoulder, opts.headTilt ?? 0),
    elbowNear: handNear.elbow,
    handNear: handNear.hand,
    elbowFar: handFar.elbow,
    handFar: handFar.hand,
    kneeNear: near.knee,
    footNear: near.foot,
    kneeFar: far.knee,
    footFar: far.foot,
  };
}

/**
 * 站著揮手加油：近側手在頭頂左右揮，遠側手握拳舉起或插腰；wave 是揮手相位（弧度）。
 * hop 0–1 讓整個人有一點點上下彈跳（跟著揮手節奏）。
 */
export function cheeringSkeleton(opts: { feetY: number; x: number; wave: number; bothHands?: boolean }): Skeleton {
  const { feetY, x, wave } = opts;
  const hop = Math.max(0, Math.sin(wave)) * 3;
  const hip = { x, y: feetY - (BODY.thigh + BODY.shin) + 4 - hop };
  const shoulder = shoulderFrom(hip, 0.03);
  const near = leg(hip, { x: x + 12, y: feetY }, -1);
  const far = leg(hip, { x: x - 12, y: feetY }, -1);
  // 揮手：手在肩膀上方的弧線上左右擺動
  const swing = Math.sin(wave) * 0.55;
  const reach = BODY.upperArm + BODY.forearm - 6;
  const waveTarget = {
    x: shoulder.x + 10 + Math.sin(0.35 + swing) * reach,
    y: shoulder.y - Math.cos(0.35 + swing) * reach,
  };
  const otherTarget = opts.bothHands
    ? {
        x: shoulder.x - 10 - Math.sin(0.35 - swing) * reach,
        y: shoulder.y - Math.cos(0.35 - swing) * reach,
      }
    : { x: hip.x - 14, y: hip.y - 4 };
  const handNear = arm(shoulder, waveTarget, 1);
  // 雙手揮時手肘往外；插腰時手肘往後
  const handFar = arm(shoulder, otherTarget, opts.bothHands ? -1 : 1);
  return {
    hip,
    shoulder,
    head: headFrom(hip, shoulder, Math.sin(wave) * 0.06),
    elbowNear: handNear.elbow,
    handNear: handNear.hand,
    elbowFar: handFar.elbow,
    handFar: handFar.hand,
    kneeNear: near.knee,
    footNear: near.foot,
    kneeFar: far.knee,
    footFar: far.foot,
  };
}

/** 骨架每一節的長度（測試用：確認關節沒有斷開或伸長） */
export function boneLengths(s: Skeleton): Record<string, number> {
  return {
    torso: dist(s.hip, s.shoulder),
    upperArmNear: dist(s.shoulder, s.elbowNear),
    forearmNear: dist(s.elbowNear, s.handNear),
    upperArmFar: dist(s.shoulder, s.elbowFar),
    forearmFar: dist(s.elbowFar, s.handFar),
    thighNear: dist(s.hip, s.kneeNear),
    shinNear: dist(s.kneeNear, s.footNear),
    thighFar: dist(s.hip, s.kneeFar),
    shinFar: dist(s.kneeFar, s.footFar),
  };
}
