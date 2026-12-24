/**
 * 七種小動物的確定性行為與骨架姿態純函式（完全由 frame、reactFrame、fps、seed 決定）。
 *
 * 座標慣例：
 * - 原點 (0, 0, 0) 位於素材底面中心，+Y 向上，本地 +Z 對齊車友前進方向。
 * - 車道位於 +X 側，外側草坡／樹林位於 -X 側；因此逃跑與躲藏朝 -X，追車沿 +Z。
 * - 絕不使用 Math.random 或真實時間；位移皆有明確上限，動作結束後回到原位或安全隱藏。
 */
import { createRng } from '../../../toon/prng.js';

export type Vec3 = [number, number, number];

export const SQUIRREL_TRUNK_POS: readonly [number, number] = [-1.05, 0.45];
export const SQUIRREL_MAX_CLIMB_Y_M = 3.2;
export const SQUIRREL_WIRE_HEIGHT_M = 3.1;
export const SQUIRREL_WIRE_MAX_Z_M = 2.6;

export const MACAQUE_GUARDRAIL_Y_M = 0.96;
export const MACAQUE_ROCK_Y_M = 0.36;

export const CIVET_BUSH_POS: readonly [number, number] = [-1.75, 0.35];
export const CIVET_MAX_RADIUS_M = 2.3;

export const CAT_MAX_ESCAPE_M = 6.5;

export const DOG_CHASE_MIN_M = 15;
export const DOG_CHASE_MAX_M = 28;
export const DOG_STAY_LUNGE_MAX_M = 0.85;

export const PIGEON_MAX_RADIUS_M = 8.5;
export const MYNA_WIRE_HEIGHT_M = 3.3;
export const MYNA_MAX_RADIUS_M = 7.5;

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function normalizeSeed(seed: number): number {
  return Math.abs(Math.trunc(Number.isFinite(seed) ? seed : 1)) || 1;
}

function reactionElapsedSec(frame: number, reactFrame: number | null | undefined, fps: number): number {
  if (reactFrame == null || !Number.isFinite(reactFrame) || frame < reactFrame) {
    return -1;
  }
  return (frame - reactFrame) / Math.max(1, fps);
}

// ───────────────────────── 1. 赤腹松鼠（mountain） ─────────────────────────

export interface SquirrelPose {
  mode: 'tree' | 'wire';
  phase: 'idle' | 'hop' | 'climb' | 'perch' | 'wire-run' | 'return';
  position: Vec3;
  yaw: number;
  bodyPitch: number;
  headYaw: number;
  headPitch: number;
  /** 蓬鬆大尾巴的左右與上下擺動角（弧度） */
  tailWagY: number;
  tailWagX: number;
  /** 四肢跨步擺動（弧度） */
  frontLegAngle: number;
  backLegAngle: number;
  /** 身體微拱／伸展幅度 */
  spineFlex: number;
}

export function squirrelPose(
  frame: number,
  reactFrame: number | null | undefined,
  fps = 30,
  seed = 1,
): SquirrelPose {
  const s = normalizeSeed(seed);
  const rng = createRng(s * 101 + 7);
  const phaseOff = rng() * Math.PI * 2;
  const mode: 'tree' | 'wire' = s % 3 === 2 ? 'wire' : 'tree';
  const t = frame / Math.max(1, fps);
  const rt = reactionElapsedSec(frame, reactFrame, fps);

  const idleTailY = Math.sin(t * 5.6 + phaseOff) * 0.34;
  const idleTailX = Math.sin(t * 3.1 + phaseOff) * 0.16;

  if (mode === 'wire') {
    const wireX = -0.35;
    const wireY = SQUIRREL_WIRE_HEIGHT_M;

    if (rt < 0 || rt >= 5.2) {
      return {
        mode,
        phase: 'idle',
        position: [wireX, wireY, 0],
        yaw: 0.18 * Math.sin(t * 1.1 + phaseOff),
        bodyPitch: 0.04,
        headYaw: Math.sin(t * 2.2 + phaseOff) * 0.38,
        headPitch: 0.12 + Math.sin(t * 3.4) * 0.08,
        tailWagY: idleTailY,
        tailWagX: idleTailX,
        frontLegAngle: 0,
        backLegAngle: 0,
        spineFlex: Math.sin(t * 2.5) * 0.04,
      };
    }

    const runEnd = 1.5;
    const pauseEnd = 3.2;
    const returnEnd = 5.2;
    const maxZ = 2.4;

    if (rt < runEnd) {
      const u = smoothstep01(rt / runEnd);
      const stride = Math.sin(rt * 22);
      const bounce = Math.abs(Math.sin(rt * 11)) * 0.14;
      return {
        mode,
        phase: 'wire-run',
        position: [wireX, wireY + bounce, clamp(u * maxZ, 0, SQUIRREL_WIRE_MAX_Z_M)],
        yaw: 0,
        bodyPitch: 0.12 + stride * 0.06,
        headYaw: 0.15,
        headPitch: -0.05,
        tailWagY: Math.sin(rt * 12) * 0.25,
        tailWagX: -0.35,
        frontLegAngle: stride * 0.65,
        backLegAngle: -stride * 0.65,
        spineFlex: stride * 0.12,
      };
    }

    if (rt < pauseEnd) {
      return {
        mode,
        phase: 'perch',
        position: [wireX, wireY, maxZ],
        yaw: 0.45,
        bodyPitch: 0.06,
        headYaw: 0.4 + Math.sin(rt * 2.6) * 0.22,
        headPitch: 0.28,
        tailWagY: Math.sin(rt * 7.2) * 0.42,
        tailWagX: 0.15,
        frontLegAngle: 0,
        backLegAngle: 0,
        spineFlex: 0.03,
      };
    }

    const u = smoothstep01((rt - pauseEnd) / (returnEnd - pauseEnd));
    const stride = Math.sin(rt * 18);
    const bounce = Math.abs(Math.sin(rt * 9)) * 0.1;
    const z = lerp(maxZ, 0, u);
    const turnBack = smoothstep01((u - 0.85) / 0.15);
    return {
      mode,
      phase: 'return',
      position: [wireX, wireY + bounce * (1 - turnBack), clamp(z, 0, SQUIRREL_WIRE_MAX_Z_M)],
      yaw: lerp(Math.PI, 0, turnBack),
      bodyPitch: 0.1 * (1 - turnBack),
      headYaw: 0,
      headPitch: 0.05,
      tailWagY: Math.sin(rt * 10) * 0.28,
      tailWagX: -0.25 * (1 - turnBack),
      frontLegAngle: stride * 0.55 * (1 - turnBack),
      backLegAngle: -stride * 0.55 * (1 - turnBack),
      spineFlex: stride * 0.09 * (1 - turnBack),
    };
  }

  // mode === 'tree': 地上跳幾下 → 爬上樹幹 → 枝頭張望 → 爬下回原位
  const trunkEntryX = SQUIRREL_TRUNK_POS[0] + 0.34; // -0.71
  const trunkEntryZ = SQUIRREL_TRUNK_POS[1] - 0.04; // 0.41
  const perchX = SQUIRREL_TRUNK_POS[0] + 0.26;
  const perchZ = SQUIRREL_TRUNK_POS[1] + 0.08;
  const climbTopY = 2.85;
  const yawToTrunk = Math.atan2(trunkEntryX, trunkEntryZ);

  if (rt < 0 || rt >= 5.6) {
    const idleHop = Math.max(0, Math.sin(t * 3.4 + phaseOff) - 0.65) * 0.28;
    return {
      mode,
      phase: 'idle',
      position: [0, idleHop, 0],
      yaw: 0.25 + Math.sin(t * 0.9 + phaseOff) * 0.25,
      bodyPitch: -0.18,
      headYaw: Math.sin(t * 2.1 + phaseOff) * 0.36,
      headPitch: 0.08 + Math.sin(t * 4.5 + phaseOff) * 0.09,
      tailWagY: idleTailY,
      tailWagX: idleTailX,
      frontLegAngle: 0.35 + Math.sin(t * 5.2) * 0.1,
      backLegAngle: -0.1,
      spineFlex: 0.08,
    };
  }

  const hopEnd = 0.68;
  const climbEnd = 1.68;
  const perchEnd = 4.0;
  const downEnd = 4.9;
  const returnEnd = 5.6;

  if (rt < hopEnd) {
    const u = rt / hopEnd;
    const hopCount = 3;
    const hopArc = Math.abs(Math.sin(u * Math.PI * hopCount));
    const su = smoothstep01(u);
    return {
      mode,
      phase: 'hop',
      position: [lerp(0, trunkEntryX, su), hopArc * 0.42, lerp(0, trunkEntryZ, su)],
      yaw: yawToTrunk,
      bodyPitch: -0.25 * Math.cos(u * Math.PI * hopCount * 2),
      headYaw: 0,
      headPitch: -0.1,
      tailWagY: Math.sin(rt * 14) * 0.32,
      tailWagX: -0.25,
      frontLegAngle: (hopArc - 0.3) * 0.9,
      backLegAngle: -(hopArc - 0.3) * 0.9,
      spineFlex: (0.5 - hopArc) * 0.25,
    };
  }

  if (rt < climbEnd) {
    const u = smoothstep01((rt - hopEnd) / (climbEnd - hopEnd));
    const scramble = Math.sin(rt * 24);
    const y = clamp(lerp(0.15, climbTopY, u), 0, SQUIRREL_MAX_CLIMB_Y_M);
    return {
      mode,
      phase: 'climb',
      position: [lerp(trunkEntryX, perchX, u), y, lerp(trunkEntryZ, perchZ, u)],
      yaw: yawToTrunk,
      bodyPitch: -1.32,
      headYaw: 0.12 * scramble,
      headPitch: 0.4,
      tailWagY: Math.sin(rt * 16) * 0.22,
      tailWagX: -0.45,
      frontLegAngle: scramble * 0.72,
      backLegAngle: -scramble * 0.72,
      spineFlex: scramble * 0.14,
    };
  }

  if (rt < perchEnd) {
    const localT = rt - climbEnd;
    return {
      mode,
      phase: 'perch',
      position: [perchX, climbTopY, perchZ],
      yaw: 1.05,
      bodyPitch: 0.08,
      headYaw: 0.25 + Math.sin(localT * 2.4) * 0.28,
      headPitch: 0.34,
      tailWagY: Math.sin(rt * 7.8) * 0.44,
      tailWagX: 0.18 + Math.sin(rt * 4.1) * 0.12,
      frontLegAngle: 0.28,
      backLegAngle: -0.1,
      spineFlex: 0.05,
    };
  }

  if (rt < downEnd) {
    const u = smoothstep01((rt - perchEnd) / (downEnd - perchEnd));
    const scramble = Math.sin(rt * 20);
    return {
      mode,
      phase: 'return',
      position: [lerp(perchX, trunkEntryX, u), clamp(lerp(climbTopY, 0.12, u), 0, SQUIRREL_MAX_CLIMB_Y_M), lerp(perchZ, trunkEntryZ, u)],
      yaw: yawToTrunk + Math.PI,
      bodyPitch: 1.15,
      headYaw: 0,
      headPitch: -0.3,
      tailWagY: Math.sin(rt * 12) * 0.2,
      tailWagX: -0.2,
      frontLegAngle: scramble * 0.6,
      backLegAngle: -scramble * 0.6,
      spineFlex: scramble * 0.1,
    };
  }

  const u = smoothstep01((rt - downEnd) / (returnEnd - downEnd));
  const hopArc = Math.abs(Math.sin(u * Math.PI * 2));
  const yawHome = Math.atan2(-trunkEntryX, -trunkEntryZ);
  const settleBlend = smoothstep01((u - 0.78) / 0.22);
  return {
    mode,
    phase: 'return',
    position: [lerp(trunkEntryX, 0, u), hopArc * 0.3 * (1 - settleBlend), lerp(trunkEntryZ, 0, u)],
    yaw: lerp(yawHome, 0.25, settleBlend),
    bodyPitch: -0.15,
    headYaw: 0,
    headPitch: 0.05,
    tailWagY: idleTailY,
    tailWagX: idleTailX,
    frontLegAngle: hopArc * 0.5 * (1 - settleBlend),
    backLegAngle: -hopArc * 0.5 * (1 - settleBlend),
    spineFlex: 0.06,
  };
}

// ───────────────────────── 2. 台灣獼猴（mountain） ─────────────────────────

export interface MacaquePose {
  onGuardrail: boolean;
  phase: 'idle-look' | 'idle-scratch' | 'track-rider' | 'recover';
  position: Vec3;
  torsoYaw: number;
  torsoLean: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  /** 右臂抬起抓癢角度（0 = 放鬆在膝上，~1.45 = 舉到臉頰抓癢） */
  rightArmRaise: number;
  rightArmScratchOsc: number;
  leftArmRest: number;
  tailSway: number;
  breathScaleY: number;
}

export function macaquePose(
  frame: number,
  reactFrame: number | null | undefined,
  fps = 30,
  seed = 1,
): MacaquePose {
  const s = normalizeSeed(seed);
  const rng = createRng(s * 131 + 19);
  const phaseOff = rng() * Math.PI * 2;
  const onGuardrail = s % 2 === 0;
  const perchY = onGuardrail ? MACAQUE_GUARDRAIL_Y_M : MACAQUE_ROCK_Y_M;

  const t = frame / Math.max(1, fps);
  const rt = reactionElapsedSec(frame, reactFrame, fps);

  // 閒置抓癢週期：在 0..3.6s 中前 2.2s 抓癢、後 1.4s 張望（確保預覽前段就能看見抓癢）
  const cycleT = (t + (phaseOff % 0.4)) % 3.6;
  const scratchBlend =
    smoothstep01(cycleT / 0.25) * (1 - smoothstep01((cycleT - 1.95) / 0.3));
  const idleScratchOsc = Math.sin(t * 22) * 0.22 * scratchBlend;

  const idlePose: MacaquePose = {
    onGuardrail,
    phase: scratchBlend > 0.35 ? 'idle-scratch' : 'idle-look',
    position: [0, perchY, 0],
    torsoYaw: Math.sin(t * 0.7 + phaseOff) * 0.08,
    torsoLean: 0.06 + scratchBlend * 0.08,
    headYaw: Math.sin(t * 1.15 + phaseOff) * 0.28 - scratchBlend * 0.22,
    headPitch: 0.05 + scratchBlend * 0.14,
    headRoll: scratchBlend * 0.18,
    rightArmRaise: 0.15 + scratchBlend * 1.38,
    rightArmScratchOsc: idleScratchOsc,
    leftArmRest: 0.2 + Math.sin(t * 1.4) * 0.05,
    tailSway: Math.sin(t * 2.1 + phaseOff) * 0.26,
    breathScaleY: 1 + Math.sin(t * 2.8) * 0.025,
  };

  if (rt < 0 || rt >= 5.0) {
    return idlePose;
  }

  const alertDur = 0.28;
  const trackEnd = 3.8;
  const recoverEnd = 5.0;

  // 車友從 -Z（+X 側）往 +Z 騎過，獼猴轉頭從後方一路追蹤到前方
  const enterW = smoothstep01(rt / alertDur);
  const exitW = 1 - smoothstep01((rt - trackEnd) / (recoverEnd - trackEnd));
  const reactW = enterW * exitW;

  const trackU = clamp((rt - 0.15) / 2.2, 0, 1);
  // 轉頭角：從看往右後方 (+1.35 rad) 平滑轉過右側 (+0.7) 到右前方 (+0.12 rad)
  const targetHeadYaw = lerp(1.32, 0.1, smoothstep01(trackU));
  const targetTorsoYaw = lerp(0.32, 0.05, smoothstep01(trackU));

  return {
    onGuardrail,
    phase: rt < trackEnd ? 'track-rider' : 'recover',
    position: [0, perchY, 0],
    torsoYaw: lerp(idlePose.torsoYaw, targetTorsoYaw, reactW),
    torsoLean: lerp(idlePose.torsoLean, 0.22, reactW),
    headYaw: lerp(idlePose.headYaw, targetHeadYaw, reactW),
    headPitch: lerp(idlePose.headPitch, -0.06 + Math.sin(trackU * Math.PI) * 0.08, reactW),
    headRoll: lerp(idlePose.headRoll, 0.14 * Math.sin(trackU * Math.PI), reactW),
    rightArmRaise: lerp(idlePose.rightArmRaise, 0.18, reactW),
    rightArmScratchOsc: idlePose.rightArmScratchOsc * (1 - reactW),
    leftArmRest: lerp(idlePose.leftArmRest, 0.32, reactW),
    tailSway: Math.sin(t * 3.4 + phaseOff) * 0.18,
    breathScaleY: 1 + Math.sin(t * 3.8) * 0.028,
  };
}

// ───────────────────────── 3. 白鼻心（mountain） ─────────────────────────

export interface CivetPose {
  phase: 'idle-stroll' | 'alert' | 'dash-hide' | 'hidden' | 'return';
  position: Vec3;
  yaw: number;
  headYaw: number;
  headPitch: number;
  gaitAngle: number;
  tailSway: number;
  /** 蹲伏躲藏程度 0..1 */
  crouch: number;
  /** 在草叢裡的縮放／露出度（躲進草叢時壓低縮入） */
  visibilityScale: number;
  /** 路邊草叢晃動幅度 */
  bushRustle: number;
}

export function civetPose(
  frame: number,
  reactFrame: number | null | undefined,
  fps = 30,
  seed = 1,
): CivetPose {
  const s = normalizeSeed(seed);
  const rng = createRng(s * 167 + 29);
  const phaseOff = rng() * Math.PI * 2;
  const t = frame / Math.max(1, fps);
  const rt = reactionElapsedSec(frame, reactFrame, fps);

  // 閒置：沿路邊慢走嗅聞
  const walkFreq = 0.62;
  const walkAmp = 0.85;
  const idleZ = Math.sin(t * walkFreq + phaseOff) * walkAmp;
  const walkVelZ = Math.cos(t * walkFreq + phaseOff) * walkAmp * walkFreq;
  const idleYaw = walkVelZ >= 0 ? 0 : Math.PI;
  const idleGait = Math.sin(t * 6.5) * 0.38;

  const makeIdle = (): CivetPose => ({
    phase: 'idle-stroll',
    position: [0, 0, idleZ],
    yaw: idleYaw,
    headYaw: Math.sin(t * 2.1 + phaseOff) * 0.24,
    headPitch: 0.18 + Math.sin(t * 3.8) * 0.1,
    gaitAngle: idleGait,
    tailSway: Math.sin(t * 3.0 + phaseOff) * 0.28,
    crouch: 0,
    visibilityScale: 1,
    bushRustle: Math.sin(t * 1.4) * 0.03,
  });

  if (rt < 0 || rt >= 6.0) {
    return makeIdle();
  }

  // 記錄觸發當下的起點 Z，確保轉折連續
  const reactT = (reactFrame ?? 0) / Math.max(1, fps);
  const startZ = Math.sin(reactT * walkFreq + phaseOff) * walkAmp;
  const [bushX, bushZ] = CIVET_BUSH_POS;
  const yawToBush = Math.atan2(bushX - 0, bushZ - startZ);

  const alertEnd = 0.24;
  const dashEnd = 1.25;
  const hideEnd = 4.2;
  const returnEnd = 6.0;

  if (rt < alertEnd) {
    const u = smoothstep01(rt / alertEnd);
    return {
      phase: 'alert',
      position: [0, 0, startZ],
      yaw: lerp(idleYaw, 0.35, u),
      headYaw: 0.65 * u,
      headPitch: lerp(0.16, -0.18, u),
      gaitAngle: 0,
      tailSway: 0.08,
      crouch: 0.12 * u,
      visibilityScale: 1,
      bushRustle: 0.03,
    };
  }

  if (rt < dashEnd) {
    const u = smoothstep01((rt - alertEnd) / (dashEnd - alertEnd));
    const x = lerp(0, bushX, u);
    const z = lerp(startZ, bushZ, u);
    const duckU = smoothstep01((u - 0.58) / 0.42);
    return {
      phase: 'dash-hide',
      position: [x, 0, z],
      yaw: yawToBush,
      headYaw: 0,
      headPitch: 0.12,
      gaitAngle: Math.sin(rt * 19) * 0.68 * (1 - duckU * 0.6),
      tailSway: Math.sin(rt * 12) * 0.16,
      crouch: lerp(0.15, 0.92, duckU),
      visibilityScale: lerp(1, 0.42, duckU),
      bushRustle: Math.sin(rt * 22) * 0.22 * smoothstep01((u - 0.45) / 0.55),
    };
  }

  if (rt < hideEnd) {
    const localT = rt - dashEnd;
    const rustleDecay = Math.exp(-localT * 1.4);
    return {
      phase: 'hidden',
      position: [bushX, 0, bushZ],
      yaw: 1.15,
      headYaw: Math.sin(localT * 1.8) * 0.25,
      headPitch: 0.05,
      gaitAngle: 0,
      tailSway: 0.05,
      crouch: 0.95,
      visibilityScale: 0.36,
      bushRustle: Math.sin(localT * 18) * 0.18 * rustleDecay,
    };
  }

  const u = smoothstep01((rt - hideEnd) / (returnEnd - hideEnd));
  const emergeU = smoothstep01(u / 0.35);
  const yawHome = Math.atan2(0 - bushX, idleZ - bushZ);
  const settleU = smoothstep01((u - 0.82) / 0.18);
  return {
    phase: 'return',
    position: [lerp(bushX, 0, u), 0, lerp(bushZ, idleZ, u)],
    yaw: lerp(yawHome, idleYaw, settleU),
    headYaw: 0.15 * (1 - settleU),
    headPitch: 0.14,
    gaitAngle: Math.sin(rt * 10) * 0.45 * (1 - settleU * 0.3),
    tailSway: Math.sin(rt * 4) * 0.22,
    crouch: lerp(0.95, 0, emergeU),
    visibilityScale: lerp(0.36, 1, emergeU),
    bushRustle: Math.sin(rt * 16) * 0.12 * (1 - emergeU),
  };
}

// ───────────────────────── 4. 野貓（urban） ─────────────────────────

export type CatCoatVariant = 'tabby' | 'tuxedo' | 'calico';

export interface CatPose {
  coat: CatCoatVariant;
  idleStyle: 'groom' | 'loaf';
  phase: 'idle-groom' | 'idle-loaf' | 'startled' | 'flee' | 'hidden';
  position: Vec3;
  yaw: number;
  /** 嚇到弓背程度 0..1 */
  backArch: number;
  /** 尾巴高舉蓬鬆程度 0..1 */
  tailLift: number;
  tailWag: number;
  /** 耳朵向後貼平程度 0..1 */
  earFlatten: number;
  /** 理毛舉爪幅度 0..1 */
  groomPaw: number;
  /** 趴臥壓低程度 0..1 */
  loafAmount: number;
  headYaw: number;
  headPitch: number;
  gaitAngle: number;
  /** 逃出畫面或躲藏後的縮放比例 0..1 */
  visibilityScale: number;
  visible: boolean;
}

const CAT_COATS: readonly CatCoatVariant[] = ['tabby', 'tuxedo', 'calico'];

export function catPose(
  frame: number,
  reactFrame: number | null | undefined,
  fps = 30,
  seed = 1,
): CatPose {
  const s = normalizeSeed(seed);
  const rng = createRng(s * 193 + 41);
  const phaseOff = rng() * Math.PI * 2;
  const coat = CAT_COATS[s % CAT_COATS.length]!;
  const idleStyle: 'groom' | 'loaf' = s % 2 === 0 ? 'loaf' : 'groom';
  const fleeAngleOffset = (rng() - 0.5) * 0.38; // 逃往 -X 側略帶角度

  const t = frame / Math.max(1, fps);
  const rt = reactionElapsedSec(frame, reactFrame, fps);

  if (rt < 0) {
    if (idleStyle === 'groom') {
      const groomCycle = 0.5 + 0.5 * Math.sin(t * 5.2 + phaseOff);
      return {
        coat,
        idleStyle,
        phase: 'idle-groom',
        position: [0, 0, 0],
        yaw: 0.42,
        backArch: 0,
        tailLift: 0.12,
        tailWag: Math.sin(t * 2.4 + phaseOff) * 0.35,
        earFlatten: 0,
        groomPaw: 0.35 + groomCycle * 0.65,
        loafAmount: 0.25,
        headYaw: -0.22 + groomCycle * 0.14,
        headPitch: 0.22 + groomCycle * 0.16,
        gaitAngle: 0,
        visibilityScale: 1,
        visible: true,
      };
    }

    return {
      coat,
      idleStyle,
      phase: 'idle-loaf',
      position: [0, 0, 0],
      yaw: 0.35,
      backArch: 0,
      tailLift: 0.05,
      tailWag: Math.sin(t * 1.9 + phaseOff) * 0.24,
      earFlatten: 0,
      groomPaw: 0,
      loafAmount: 1,
      headYaw: Math.sin(t * 1.3 + phaseOff) * 0.28,
      headPitch: 0.08,
      gaitAngle: 0,
      visibilityScale: 1,
      visible: true,
    };
  }

  const startleEnd = 0.46;
  const fleeEnd = 1.95;

  if (rt < startleEnd) {
    const u = rt / startleEnd;
    const jumpArc = Math.sin(u * Math.PI);
    const archPeak = Math.sin(Math.min(1, u * 1.15) * Math.PI * 0.85);
    return {
      coat,
      idleStyle,
      phase: 'startled',
      position: [-u * 0.35, jumpArc * 0.88, 0],
      yaw: lerp(0.4, -Math.PI * 0.35, smoothstep01(u)),
      backArch: clamp(archPeak * 1.05, 0, 1),
      tailLift: clamp(0.4 + archPeak * 0.65, 0, 1),
      tailWag: Math.sin(rt * 26) * 0.18,
      earFlatten: clamp(archPeak * 0.9, 0, 1),
      groomPaw: 0,
      loafAmount: 0,
      headYaw: lerp(0.55, 0.1, u),
      headPitch: -0.12,
      gaitAngle: (jumpArc - 0.25) * 0.85,
      visibilityScale: 1,
      visible: true,
    };
  }

  const dirX = -Math.cos(fleeAngleOffset);
  const dirZ = Math.sin(fleeAngleOffset);
  const fleeYaw = Math.atan2(dirX, dirZ);

  if (rt < fleeEnd) {
    const u = (rt - startleEnd) / (fleeEnd - startleEnd);
    const su = smoothstep01(u);
    const dist = clamp(lerp(0.35, CAT_MAX_ESCAPE_M, su), 0, CAT_MAX_ESCAPE_M);
    const stride = Math.sin(rt * 22);
    const hopY = Math.abs(Math.sin(rt * 11)) * 0.32 * (1 - u * 0.35);
    const fadeOut = 1 - smoothstep01((u - 0.72) / 0.28);
    return {
      coat,
      idleStyle,
      phase: 'flee',
      position: [dirX * dist, hopY, dirZ * dist],
      yaw: fleeYaw,
      backArch: lerp(0.65, 0.15, smoothstep01(u * 2)),
      tailLift: lerp(0.95, 0.45, u),
      tailWag: Math.sin(rt * 16) * 0.22,
      earFlatten: 0.75,
      groomPaw: 0,
      loafAmount: 0,
      headYaw: 0,
      headPitch: -0.05,
      gaitAngle: stride * 0.88,
      visibilityScale: fadeOut,
      visible: fadeOut > 0.02,
    };
  }

  return {
    coat,
    idleStyle,
    phase: 'hidden',
    position: [dirX * CAT_MAX_ESCAPE_M, 0, dirZ * CAT_MAX_ESCAPE_M],
    yaw: fleeYaw,
    backArch: 0,
    tailLift: 0.2,
    tailWag: 0,
    earFlatten: 0.4,
    groomPaw: 0,
    loafAmount: 0.5,
    headYaw: 0,
    headPitch: 0,
    gaitAngle: 0,
    visibilityScale: 0,
    visible: false,
  };
}

// ───────────────────────── 5. 野狗（urban） ─────────────────────────

export type DogCoatVariant = 'yellow' | 'black' | 'spotted';

export interface DogPose {
  coat: DogCoatVariant;
  /** 依 seed 決定是否追車（約三分之一） */
  willChase: boolean;
  /** 本隻狗追車上限距離（公尺，15..28 m） */
  chaseMaxM: number;
  phase: 'idle' | 'bark-stay' | 'bark-chase' | 'pause' | 'return';
  position: Vec3;
  yaw: number;
  headYaw: number;
  headPitch: number;
  /** 下顎張合角度（弧度，吠叫時明顯開合） */
  jawAngle: number;
  /** 是否處於吠叫狀態 */
  isBarking: boolean;
  /** 手繪聲波弧線擴散進度 0..1（0 表示不顯示） */
  barkWaveProgress: number;
  tailWag: number;
  tailLift: number;
  gaitAngle: number;
  bodyBounceY: number;
}

const DOG_COATS: readonly DogCoatVariant[] = ['yellow', 'black', 'spotted'];

export function dogPose(
  frame: number,
  reactFrame: number | null | undefined,
  fps = 30,
  seed = 1,
): DogPose {
  const s = normalizeSeed(seed);
  const rng = createRng(s * 227 + 53);
  const phaseOff = rng() * Math.PI * 2;
  const coat = DOG_COATS[s % DOG_COATS.length]!;
  // 約三分之一的野狗會追車一小段（15–28 m）
  const willChase = s % 3 === 0;
  const chaseMaxM = DOG_CHASE_MIN_M + rng() * (DOG_CHASE_MAX_M - DOG_CHASE_MIN_M);

  const t = frame / Math.max(1, fps);
  const rt = reactionElapsedSec(frame, reactFrame, fps);

  const idlePose: DogPose = {
    coat,
    willChase,
    chaseMaxM,
    phase: 'idle',
    position: [0, 0, 0],
    yaw: 0.22,
    headYaw: Math.sin(t * 1.35 + phaseOff) * 0.34,
    headPitch: 0.04 + Math.sin(t * 2.4) * 0.05,
    jawAngle: 0.04,
    isBarking: false,
    barkWaveProgress: 0,
    tailWag: Math.sin(t * 7.4 + phaseOff) * 0.52,
    tailLift: 0.35,
    gaitAngle: 0,
    bodyBounceY: Math.sin(t * 3.0) * 0.015,
  };

  if (rt < 0) return idlePose;

  // 吠叫脈衝（每秒約 2.6 聲）
  const barkFreq = 2.6;
  const barkPhase = (rt * barkFreq) % 1;
  const barkBurst = Math.sin(clamp(barkPhase / 0.68, 0, 1) * Math.PI);

  if (!willChase) {
    const barkEnd = 3.6;
    const returnEnd = 4.8;
    if (rt >= returnEnd) return idlePose;

    if (rt < barkEnd) {
      const lungeU = smoothstep01(rt / 0.35) * (1 - smoothstep01((rt - 2.9) / 0.7));
      const z = clamp(lungeU * DOG_STAY_LUNGE_MAX_M, 0, DOG_STAY_LUNGE_MAX_M);
      const trackYaw = lerp(0.55, 0.12, smoothstep01(rt / barkEnd));
      return {
        coat,
        willChase,
        chaseMaxM,
        phase: 'bark-stay',
        position: [0, 0, z],
        yaw: trackYaw,
        headYaw: 0.18,
        headPitch: -0.18 * barkBurst,
        jawAngle: 0.06 + barkBurst * 0.56,
        isBarking: true,
        barkWaveProgress: clamp(barkPhase, 0.01, 1),
        tailWag: Math.sin(rt * 13) * 0.42,
        tailLift: 0.78,
        gaitAngle: Math.sin(rt * 11) * 0.22 * barkBurst,
        bodyBounceY: barkBurst * 0.09,
      };
    }

    const u = smoothstep01((rt - barkEnd) / (returnEnd - barkEnd));
    return {
      coat,
      willChase,
      chaseMaxM,
      phase: 'return',
      position: [0, 0, lerp(DOG_STAY_LUNGE_MAX_M * 0.2, 0, u)],
      yaw: lerp(0.15, idlePose.yaw, u),
      headYaw: 0,
      headPitch: 0.05,
      jawAngle: 0.05,
      isBarking: false,
      barkWaveProgress: 0,
      tailWag: idlePose.tailWag,
      tailLift: lerp(0.65, 0.35, u),
      gaitAngle: Math.sin(rt * 8) * 0.28 * (1 - u),
      bodyBounceY: 0.01,
    };
  }

  // 追車狗：先吠叫起跑 → 沿 +Z 追車 15–28 m → 停下張望 → 轉身走回原位
  const launchEnd = 0.42;
  const chaseEnd = 3.4;
  const pauseEnd = 4.5;
  const turnEnd = 4.95;
  const walkBackEnd = 9.1;
  const resetTurnEnd = 9.6;

  if (rt >= resetTurnEnd) return idlePose;

  if (rt < launchEnd) {
    const u = smoothstep01(rt / launchEnd);
    return {
      coat,
      willChase,
      chaseMaxM,
      phase: 'bark-chase',
      position: [0, 0, u * 0.6],
      yaw: lerp(0.22, 0.04, u),
      headYaw: 0.15 * (1 - u),
      headPitch: -0.2 * barkBurst,
      jawAngle: 0.08 + barkBurst * 0.58,
      isBarking: true,
      barkWaveProgress: clamp(barkPhase, 0.01, 1),
      tailWag: Math.sin(rt * 15) * 0.45,
      tailLift: 0.85,
      gaitAngle: Math.sin(rt * 16) * 0.45 * u,
      bodyBounceY: barkBurst * 0.11,
    };
  }

  if (rt < chaseEnd) {
    const u = (rt - launchEnd) / (chaseEnd - launchEnd);
    // 平滑加速後漸緩停下，嚴格不超過 chaseMaxM
    const distCurve = 1 - (1 - smoothstep01(u)) * (1 - u * 0.35);
    const z = clamp(lerp(0.6, chaseMaxM, clamp(distCurve, 0, 1)), 0, chaseMaxM);
    const speedFactor = 1 - smoothstep01((u - 0.72) / 0.28);
    const stillBarking = u < 0.82;
    return {
      coat,
      willChase,
      chaseMaxM,
      phase: 'bark-chase',
      position: [Math.sin(u * Math.PI) * 0.35, 0, z],
      yaw: 0.02,
      headYaw: 0.08,
      headPitch: stillBarking ? -0.16 * barkBurst : 0.04,
      jawAngle: stillBarking ? 0.08 + barkBurst * 0.54 : 0.16 + Math.sin(rt * 12) * 0.06,
      isBarking: stillBarking,
      barkWaveProgress: stillBarking ? clamp(barkPhase, 0.01, 1) : 0,
      tailWag: Math.sin(rt * 16) * 0.38,
      tailLift: 0.82,
      gaitAngle: Math.sin(rt * 20) * 0.82 * (0.25 + 0.75 * speedFactor),
      bodyBounceY: Math.abs(Math.sin(rt * 10)) * 0.22 * speedFactor,
    };
  }

  if (rt < pauseEnd) {
    const localT = rt - chaseEnd;
    return {
      coat,
      willChase,
      chaseMaxM,
      phase: 'pause',
      position: [0, 0, chaseMaxM],
      yaw: 0,
      headYaw: Math.sin(localT * 2.5) * 0.18,
      headPitch: 0.04,
      jawAngle: 0.14 + Math.sin(rt * 10) * 0.06, // 喘氣
      isBarking: false,
      barkWaveProgress: 0,
      tailWag: Math.sin(rt * 7) * 0.45,
      tailLift: 0.5,
      gaitAngle: 0,
      bodyBounceY: Math.sin(rt * 5) * 0.02,
    };
  }

  if (rt < turnEnd) {
    const u = smoothstep01((rt - pauseEnd) / (turnEnd - pauseEnd));
    return {
      coat,
      willChase,
      chaseMaxM,
      phase: 'return',
      position: [0, 0, chaseMaxM],
      yaw: lerp(0, Math.PI, u),
      headYaw: 0,
      headPitch: 0.06,
      jawAngle: 0.1,
      isBarking: false,
      barkWaveProgress: 0,
      tailWag: Math.sin(rt * 6) * 0.4,
      tailLift: 0.42,
      gaitAngle: Math.sin(rt * 9) * 0.28,
      bodyBounceY: 0.02,
    };
  }

  if (rt < walkBackEnd) {
    const u = smoothstep01((rt - turnEnd) / (walkBackEnd - turnEnd));
    const z = clamp(lerp(chaseMaxM, 0, u), 0, chaseMaxM);
    return {
      coat,
      willChase,
      chaseMaxM,
      phase: 'return',
      position: [0, 0, z],
      yaw: Math.PI,
      headYaw: Math.sin(rt * 1.5) * 0.15,
      headPitch: 0.1,
      jawAngle: 0.08,
      isBarking: false,
      barkWaveProgress: 0,
      tailWag: Math.sin(rt * 6.5) * 0.48,
      tailLift: 0.38,
      gaitAngle: Math.sin(rt * 11) * 0.48,
      bodyBounceY: Math.abs(Math.sin(rt * 5.5)) * 0.06,
    };
  }

  const u = smoothstep01((rt - walkBackEnd) / (resetTurnEnd - walkBackEnd));
  return {
    coat,
    willChase,
    chaseMaxM,
    phase: 'return',
    position: [0, 0, 0],
    yaw: lerp(Math.PI, idlePose.yaw, u),
    headYaw: 0,
    headPitch: 0.05,
    jawAngle: 0.04,
    isBarking: false,
    barkWaveProgress: 0,
    tailWag: idlePose.tailWag,
    tailLift: 0.35,
    gaitAngle: Math.sin(rt * 8) * 0.18 * (1 - u),
    bodyBounceY: 0.01,
  };
}

// ───────────────────────── 6. 鴿子群（plain, urban） ─────────────────────────

export interface BirdMemberPose {
  id: number;
  position: Vec3;
  yaw: number;
  pitch: number;
  bankRoll: number;
  /** 翅膀拍動角（弧度，正值上揚、負值下壓） */
  wingAngle: number;
  /** 鳥體微調縮放 */
  scale: number;
  /** 羽色微調索引 */
  tintIndex: number;
  /** 是否正停在電線上 */
  perched: boolean;
}

export interface PigeonFlockPose {
  count: number;
  birds: BirdMemberPose[];
}

export function pigeonFlockPose(
  frame: number,
  reactFrame: number | null | undefined,
  fps = 30,
  seed = 1,
): PigeonFlockPose {
  const s = normalizeSeed(seed);
  const rng = createRng(s * 257 + 71);
  const count = 4 + (s % 4); // 4..7 隻
  const t = frame / Math.max(1, fps);
  const rt = reactionElapsedSec(frame, reactFrame, fps);

  const baseOrbitPhase = rng() * Math.PI * 2;
  const orbitRadiusX = 3.2 + rng() * 1.4;
  const orbitRadiusZ = 4.2 + rng() * 1.6;
  const baseAltitude = 4.8 + rng() * 1.1;
  const angularSpeed = 0.58 + rng() * 0.14;

  // 若車友經過（reactFrame 有值），群體平滑拉升並略加速盤旋
  const swoopBoost = rt >= 0 && rt < 4.5 ? Math.sin((rt / 4.5) * Math.PI) : 0;

  const evalLeader = (timeSec: number): Vec3 => {
    const a = baseOrbitPhase + timeSec * angularSpeed;
    const x = Math.sin(a) * orbitRadiusX;
    const z = Math.sin(a * 0.5 + 0.4) * orbitRadiusZ;
    const y = baseAltitude + Math.sin(a * 1.5) * 0.55 + swoopBoost * 1.15;
    return [x, y, z];
  };

  const dt = 0.05;
  const p0 = evalLeader(t);
  const p1 = evalLeader(t + dt);
  const vx = (p1[0] - p0[0]) / dt;
  const vy = (p1[1] - p0[1]) / dt;
  const vz = (p1[2] - p0[2]) / dt;
  const horizSpeed = Math.hypot(vx, vz) || 1;
  const leaderYaw = Math.atan2(vx, vz);
  const leaderPitch = clamp(-Math.atan2(vy, horizSpeed) * 0.55, -0.35, 0.35);

  const pPrev = evalLeader(t - dt);
  const prevYaw = Math.atan2(p0[0] - pPrev[0], p0[2] - pPrev[2]);
  let yawRate = (leaderYaw - prevYaw) / dt;
  while (yawRate > Math.PI / dt) yawRate -= (Math.PI * 2) / dt;
  while (yawRate < -Math.PI / dt) yawRate += (Math.PI * 2) / dt;
  const leaderBank = clamp(-yawRate * 0.32, -0.45, 0.45);

  // 右向量與前向量，方便把編隊偏移旋轉到飛行朝向
  const fwdX = vx / horizSpeed;
  const fwdZ = vz / horizSpeed;
  const rightX = -fwdZ;
  const rightZ = fwdX;

  const birds: BirdMemberPose[] = [];
  for (let i = 0; i < count; i++) {
    const rank = Math.ceil(i / 2);
    const side = i === 0 ? 0 : i % 2 === 1 ? 1 : -1;
    const latOff = side * (0.95 + rank * 0.52) + (rng() - 0.5) * 0.35;
    const backOff = -rank * 0.85 + (rng() - 0.5) * 0.35;
    // V 形編隊的後排略低，側拍時保留上下層次。
    const altOff = (rng() - 0.5) * 0.65 - rank * 0.68;
    const flapPhase = rng() * Math.PI * 2;
    const flapFreq = 12.5 + rng() * 2.2;
    const scale = 0.9 + rng() * 0.22;
    const tintIndex = i % 3;

    const bob = Math.sin(t * 2.4 + flapPhase) * 0.14;
    const bx = p0[0] + rightX * latOff + fwdX * backOff;
    const bz = p0[2] + rightZ * latOff + fwdZ * backOff;
    const by = p0[1] + altOff + bob;

    // 拍翅與短暫滑翔交替，看起來更自然
    const glideCycle = Math.sin(t * 1.45 + flapPhase);
    const flapAmp = glideCycle > 0.62 && swoopBoost < 0.2 ? 0.18 : 0.92 + swoopBoost * 0.16;
    const wingAngle = Math.sin(t * flapFreq + flapPhase) * flapAmp + (glideCycle > 0.62 ? 0.15 : 0);

    // 確保嚴格落在邊界半徑內
    const r = Math.hypot(bx, bz);
    const scaleR = r > PIGEON_MAX_RADIUS_M ? PIGEON_MAX_RADIUS_M / r : 1;

    birds.push({
      id: i,
      position: [bx * scaleR, clamp(by, 2.5, 9.5), bz * scaleR],
      yaw: leaderYaw + Math.sin(t * 1.5 + flapPhase) * 0.05,
      pitch: leaderPitch,
      bankRoll: leaderBank + Math.sin(t * 2.1 + flapPhase) * 0.06,
      wingAngle,
      scale,
      tintIndex,
      perched: false,
    });
  }

  return { count, birds };
}

// ───────────────────────── 7. 八哥群（plain） ─────────────────────────

export interface MynaFlockPose {
  mode: 'wire' | 'fly';
  count: number;
  birds: BirdMemberPose[];
}

export function mynaFlockPose(
  frame: number,
  reactFrame: number | null | undefined,
  fps = 30,
  seed = 1,
): MynaFlockPose {
  const s = normalizeSeed(seed);
  const rng = createRng(s * 311 + 83);
  const count = 2 + (s % 4); // 2..5 隻
  const mode: 'wire' | 'fly' = s % 2 === 0 ? 'wire' : 'fly';
  const t = frame / Math.max(1, fps);
  const rt = reactionElapsedSec(frame, reactFrame, fps);

  const wireX = -0.35;
  const wireY = MYNA_WIRE_HEIGHT_M;
  const birds: BirdMemberPose[] = [];

  if (mode === 'wire') {
    const flightDur = 4.6;
    const spacing = 0.72;
    const startZ = -((count - 1) * spacing) / 2;

    for (let i = 0; i < count; i++) {
      const perchZ = startZ + i * spacing;
      const stagger = i * 0.09;
      const phaseOff = rng() * Math.PI * 2;
      const scale = 0.92 + rng() * 0.16;
      const arcRadX = 2.0 + rng() * 1.1;
      const arcPeakY = 2.2 + rng() * 1.0;
      const arcForwardZ = 2.4 + rng() * 1.4;
      const localRt = rt >= 0 ? rt - stagger : -1;

      if (localRt < 0 || localRt >= flightDur) {
        // 停在電線上，偶爾點頭或微振翅膀
        const hop = Math.max(0, Math.sin(t * 2.4 + phaseOff) - 0.82) * 0.4;
        const flutter = Math.max(0, Math.sin(t * 2.8 + phaseOff * 2) - 0.85) * 2.2;
        birds.push({
          id: i,
          position: [wireX, wireY + hop * 0.16, perchZ],
          yaw: 1.35 + Math.sin(t * 1.5 + phaseOff) * 0.32,
          pitch: 0.08 + Math.sin(t * 2.6 + phaseOff) * 0.08,
          bankRoll: 0,
          wingAngle: -0.95 + flutter * Math.sin(t * 24) * 0.35, // 收翅狀態
          scale,
          tintIndex: i % 2,
          perched: true,
        });
        continue;
      }

      // 受驚起飛 → 盤旋展翅露出白斑 → 平滑降回電線
      const u = localRt / flightDur;
      const evalArc = (uu: number): Vec3 => {
        const theta = uu * Math.PI * 2;
        const lift = Math.sin(uu * Math.PI);
        const x = wireX - Math.sin(theta) * arcRadX * lift;
        const y = wireY + Math.pow(lift, 0.75) * arcPeakY;
        const z = perchZ + Math.sin(uu * Math.PI) * arcForwardZ * Math.cos(theta * 0.5);
        return [x, y, z];
      };

      const p0 = evalArc(u);
      const p1 = evalArc(Math.min(1, u + 0.02));
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const dz = p1[2] - p0[2];
      const hLen = Math.hypot(dx, dz) || 1;
      const r = Math.hypot(p0[0], p0[2]);
      const clampScale = r > MYNA_MAX_RADIUS_M ? MYNA_MAX_RADIUS_M / r : 1;

      birds.push({
        id: i,
        position: [p0[0] * clampScale, clamp(p0[1], wireY, 8.8), p0[2] * clampScale],
        yaw: Math.atan2(dx, dz),
        pitch: clamp(-Math.atan2(dy, hLen) * 0.45, -0.4, 0.4),
        bankRoll: clamp(-Math.cos(u * Math.PI * 2) * 0.34 * Math.sin(u * Math.PI), -0.42, 0.42),
        wingAngle: Math.sin(localRt * 16.5 + phaseOff) * 1.05,
        scale,
        tintIndex: i % 2,
        perched: false,
      });
    }

    return { mode, count, birds };
  }

  // mode === 'fly'：成群在平原上空平順飛過（有界 8 字迴圈）
  const basePhase = rng() * Math.PI * 2;
  const rx = 3.0 + rng() * 1.2;
  const rz = 4.0 + rng() * 1.4;
  const baseY = 4.6 + rng() * 1.0;
  const speed = 0.72 + rng() * 0.14;
  const swoop = rt >= 0 && rt < 4.0 ? Math.sin((rt / 4.0) * Math.PI) : 0;

  const evalPath = (timeSec: number): Vec3 => {
    const a = basePhase + timeSec * speed;
    return [
      Math.cos(a) * rx,
      baseY + Math.sin(a * 2) * 0.48 + swoop * 0.9,
      Math.sin(a) * rz,
    ];
  };

  const dt = 0.05;
  const p0 = evalPath(t);
  const p1 = evalPath(t + dt);
  const vx = (p1[0] - p0[0]) / dt;
  const vy = (p1[1] - p0[1]) / dt;
  const vz = (p1[2] - p0[2]) / dt;
  const hLen = Math.hypot(vx, vz) || 1;
  const yaw = Math.atan2(vx, vz);
  const pitch = clamp(-Math.atan2(vy, hLen) * 0.5, -0.35, 0.35);
  const fwdX = vx / hLen;
  const fwdZ = vz / hLen;
  const rightX = -fwdZ;
  const rightZ = fwdX;

  for (let i = 0; i < count; i++) {
    const rank = Math.ceil(i / 2);
    const side = i === 0 ? 0 : i % 2 === 1 ? 1 : -1;
    const latOff = side * (0.78 + rank * 0.45);
    const backOff = -rank * 0.72;
    const altOff = (rng() - 0.5) * 0.55;
    const flapPhase = rng() * Math.PI * 2;
    const scale = 0.92 + rng() * 0.18;

    const bx = p0[0] + rightX * latOff + fwdX * backOff;
    const bz = p0[2] + rightZ * latOff + fwdZ * backOff;
    const by = p0[1] + altOff + Math.sin(t * 3.1 + flapPhase) * 0.12;
    const r = Math.hypot(bx, bz);
    const clampScale = r > MYNA_MAX_RADIUS_M ? MYNA_MAX_RADIUS_M / r : 1;

    birds.push({
      id: i,
      position: [bx * clampScale, clamp(by, 2.8, 8.8), bz * clampScale],
      yaw: yaw + Math.sin(t * 1.8 + flapPhase) * 0.05,
      pitch,
      bankRoll: -0.22 + Math.sin(t * 2.0 + flapPhase) * 0.08,
      wingAngle: Math.sin(t * 15.5 + flapPhase) * 1.0,
      scale,
      tintIndex: i % 2,
      perched: false,
    });
  }

  return { mode, count, birds };
}
