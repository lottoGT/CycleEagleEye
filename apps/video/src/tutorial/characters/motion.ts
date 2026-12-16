/**
 * V1 教學影片 3D 角色的動作曲線（純函式，只依 frame 決定，不依賴 Remotion 或 three.js）。
 *
 * - 小光：踩踏（沿用紀念影片的兩段 IK `toon/pedalIk.ts`，換成 Q 版腿長）、輪子依前進距離轉動
 * - 阿嬤：低頭用兩根拇指打字
 * - 阿傑：假裝看文件，偷瞄桌上螢幕
 * - 小騾：右手移動滑鼠、食指點擊
 */
import { computePedalPose, type BikeRigDimensions, type RiderPedalPose } from '../../toon/pedalIk.js';

export const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** 平滑起訖（0→1），三次 smoothstep */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 三次緩入緩出 */
export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

// ───────────── 小光：踩踏 ─────────────

/** Q 版車手的單車與腿長（單位約公尺，+x 車頭、+y 上） */
export const CHIBI_BIKE_RIG: BikeRigDimensions = {
  bb: { x: 0, y: 0.3 },
  hip: { x: -0.17, y: 0.77 },
  crankLen: 0.11,
  thighLen: 0.3,
  shinLen: 0.3,
  wheelRadius: 0.33,
};

/** 小光的騎乘速度（場景單位／秒）與踏頻 */
export const RIDER_SPEED = 3.2;
export const RIDER_CADENCE_RPM = 80;

export interface ChibiRiderPose extends RiderPedalPose {
  /** 已前進距離（場景單位） */
  distance: number;
}

/**
 * 小光在第 `frame` 幀的姿態。輪子轉角由前進距離換算（不打滑：角度 × 半徑 = 距離），
 * 背景捲動與輪子才會對得上。
 */
export function chibiRiderPose(frame: number, fps: number, speed = RIDER_SPEED): ChibiRiderPose {
  const base = computePedalPose(frame, fps, RIDER_CADENCE_RPM, 0, CHIBI_BIKE_RIG);
  const distance = (frame / fps) * speed;
  return { ...base, wheelAngle: -distance / CHIBI_BIKE_RIG.wheelRadius, distance };
}

// ───────────── 阿嬤：低頭打字 ─────────────

export interface TypingPose {
  /** 頭往下看的角度（弧度，正值＝低頭） */
  headPitch: number;
  /** 左右拇指按下的程度 0..1 */
  leftThumb: number;
  rightThumb: number;
  /** 這一刻是不是在打字（停頓時兩指都抬起） */
  typing: boolean;
}

/** 打字節奏：打 2.2 秒、停 0.8 秒（看一下螢幕），左右拇指交替，每秒約 6 下 */
export const TYPING_BURST_SEC = 2.2;
export const TYPING_PAUSE_SEC = 0.8;
const TAPS_PER_SEC = 6;

export function typingPose(frame: number, fps: number): TypingPose {
  const t = frame / fps;
  const cycle = TYPING_BURST_SEC + TYPING_PAUSE_SEC;
  const local = t % cycle;
  const typing = local < TYPING_BURST_SEC;
  // 每下拇指按下的形狀：半個正弦（只取正半週），左右相差半拍
  const phase = t * TAPS_PER_SEC * Math.PI;
  const left = typing ? Math.max(0, Math.sin(phase)) : 0;
  const right = typing ? Math.max(0, -Math.sin(phase)) : 0;
  // 停頓時頭稍微抬一點（看訊息），打字時低頭並跟著節奏微點
  const pauseLift = smoothstep(TYPING_BURST_SEC, TYPING_BURST_SEC + 0.25, local) * (1 - smoothstep(cycle - 0.25, cycle, local));
  const headPitch = 0.42 - pauseLift * 0.12 + (typing ? Math.sin(phase * 0.5) * 0.015 : 0);
  return { headPitch, leftThumb: left, rightThumb: right, typing };
}

// ───────────── 阿傑：偷瞄螢幕 ─────────────

export interface GlancePose {
  /** 頭的左右轉角（弧度）；0 = 正對螢幕，負值 = 轉向左手邊的文件 */
  headYaw: number;
  /** 眼睛的左右偏移（-1..1，比頭轉得早、轉得多，表現「偷」看） */
  eyeShift: number;
  /** 0 = 看文件，1 = 看螢幕 */
  onScreen: number;
}

/** 偷瞄週期：看文件 1.8 秒 → 眼睛先飄過去 0.3 秒 → 頭跟著轉、盯螢幕 1.4 秒 → 回文件 */
export const GLANCE_CYCLE_SEC = 4;
export const PAPER_YAW = -0.6;

export function glancePose(frame: number, fps: number, offsetSec = 0): GlancePose {
  const local = (frame / fps + offsetSec) % GLANCE_CYCLE_SEC;
  const eyeOn = smoothstep(1.8, 2.0, local) * (1 - smoothstep(3.6, 3.75, local));
  const headOn = smoothstep(2.0, 2.45, local) * (1 - smoothstep(3.5, 3.95, local));
  return {
    headYaw: lerp(PAPER_YAW, 0, headOn),
    eyeShift: lerp(-0.8, 0.6, eyeOn) * (1 - headOn * 0.6),
    onScreen: headOn,
  };
}

/** 一直盯著螢幕（S03 推近時用；從偷瞄轉為正看，`blend` 0..1） */
export function lockOnScreen(pose: GlancePose, blend: number): GlancePose {
  const b = clamp01(blend);
  return {
    headYaw: lerp(pose.headYaw, 0, b),
    eyeShift: lerp(pose.eyeShift, 0, b),
    onScreen: lerp(pose.onScreen, 1, b),
  };
}

// ───────────── 小騾：點滑鼠 ─────────────

export interface MousePose {
  /** 滑鼠在桌面上的位移（場景單位，x 左右、z 前後） */
  dx: number;
  dz: number;
  /** 食指按下 0..1 */
  press: number;
}

/** 每 1.5 秒點一下（按下 0.14 秒），點之前滑鼠移到新位置 */
export const CLICK_PERIOD_SEC = 1.5;
const CLICK_DOWN_SEC = 0.14;
const MOUSE_TARGETS: readonly [number, number][] = [
  [0, 0],
  [0.035, -0.02],
  [-0.02, 0.025],
  [0.03, 0.02],
];

export function mousePose(frame: number, fps: number): MousePose {
  const t = frame / fps;
  const k = Math.floor(t / CLICK_PERIOD_SEC);
  const local = t - k * CLICK_PERIOD_SEC;
  const from = MOUSE_TARGETS[((k % MOUSE_TARGETS.length) + MOUSE_TARGETS.length) % MOUSE_TARGETS.length]!;
  const to = MOUSE_TARGETS[(((k + 1) % MOUSE_TARGETS.length) + MOUSE_TARGETS.length) % MOUSE_TARGETS.length]!;
  // 前 0.7 秒移動，之後停住，1.1 秒時點一下
  const move = easeInOutCubic(local / 0.7);
  const clickAt = 1.1;
  const press = local >= clickAt && local < clickAt + CLICK_DOWN_SEC ? Math.sin(((local - clickAt) / CLICK_DOWN_SEC) * Math.PI) : 0;
  return { dx: lerp(from[0], to[0], move), dz: lerp(from[1], to[1], move), press };
}

// ───────────── 共用：待機呼吸 ─────────────

/** 身體上下呼吸起伏（場景單位），週期約 3 秒 */
export function breathe(frame: number, fps: number, phase = 0): number {
  return Math.sin((frame / fps) * ((2 * Math.PI) / 3) + phase) * 0.008;
}
