/**
 * V1 雛形鏡頭：關鍵影格插值、S01 側跟＋推近、S03 肩後推進螢幕。純函式，不依賴 three.js。
 * 座標：+y 上。S01 小光往 +x 騎、鏡頭在 +z 側；S03 螢幕在 -z、面向 +z，阿傑背對鏡頭。
 */
import { clamp01, easeInOutCubic, lerp, smoothstep } from '../characters/motion.js';

export type Vec3 = [number, number, number];

export interface CameraShot {
  position: Vec3;
  target: Vec3;
  /** 垂直視角（度） */
  fov: number;
}

export interface CameraKey extends CameraShot {
  /** 秒（相對於鏡頭開始） */
  t: number;
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

/** 依時間取鏡頭；關鍵影格之間用三次緩入緩出，超出範圍就停在頭尾 */
export function sampleCameraKeys(keys: readonly CameraKey[], t: number): CameraShot {
  if (keys.length === 0) throw new Error('至少要一個關鍵影格');
  const first = keys[0]!;
  if (t <= first.t) return { position: first.position, target: first.target, fov: first.fov };
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    if (t <= b.t) {
      const u = easeInOutCubic(b.t === a.t ? 1 : (t - a.t) / (b.t - a.t));
      return { position: lerpVec3(a.position, b.position, u), target: lerpVec3(a.target, b.target, u), fov: lerp(a.fov, b.fov, u) };
    }
  }
  const last = keys[keys.length - 1]!;
  return { position: last.position, target: last.target, fov: last.fov };
}

/**
 * 鏡頭正對一個矩形螢幕時，要多近才能讓螢幕剛好蓋滿畫面（兩個方向都不露邊）。
 * `margin` > 1 時再靠近一點，保證切全螢幕前不會看到螢幕框。
 */
export function distanceToFill(screenW: number, screenH: number, fovDeg: number, viewAspect: number, margin = 1): number {
  const halfV = Math.tan((fovDeg * Math.PI) / 360);
  // 視野在距離 d 時的高 = 2 d tan(fov/2)、寬 = 高 × aspect；要 ≤ 螢幕的高與寬
  const dForH = screenH / (2 * halfV);
  const dForW = screenW / (2 * halfV * viewAspect);
  return Math.min(dForH, dForW) / margin;
}

/** 距離 d 時螢幕高度佔畫面高度的比例（>= 1 表示已蓋滿） */
export function screenFillRatio(screenH: number, distance: number, fovDeg: number): number {
  return screenH / (2 * distance * Math.tan((fovDeg * Math.PI) / 360));
}

// ───────────── S01：小光側跟，最後 2 秒推近 ─────────────

export const S01_PUSH_SEC = 2;

/**
 * S01 鏡頭。`riderX` 是小光目前的 x；`headPos` 是小光頭的世界座標（推近的目標）。
 * 前段：側面中景跟拍（鏡頭與小光同速）；最後 `S01_PUSH_SEC` 秒：慢慢推近到臉。
 */
export function s01Camera(tSec: number, durationSec: number, riderX: number, headPos: Vec3): CameraShot {
  const follow: CameraShot = {
    position: [riderX + 0.25, 1.05, 4.6],
    target: [riderX + 0.1, 0.78, 0],
    fov: 36,
  };
  const close: CameraShot = {
    // 從小光右前方 3/4 角度看臉（他面向 +x），才看得到笑臉而不是側臉
    position: [headPos[0] + 1.35, headPos[1] + 0.02, headPos[2] + 1.3],
    target: [headPos[0] + 0.02, headPos[1] - 0.08, headPos[2]],
    fov: 32,
  };
  const push = easeInOutCubic(smoothstep(durationSec - S01_PUSH_SEC, durationSec, tSec));
  return {
    position: lerpVec3(follow.position, close.position, push),
    target: lerpVec3(follow.target, close.target, push),
    fov: lerp(follow.fov, close.fov, push),
  };
}

// ───────────── S03：肩後推進螢幕 ─────────────

/** 阿傑桌上螢幕（顯示區）的世界座標與尺寸；S03 場景照這個擺 */
export const S03_SCREEN = {
  center: [0, 1.12, -1.05] as Vec3,
  width: 0.72,
  height: 0.405,
};

export const S03_FOV = 38;
/** 推到螢幕填滿時再多靠近 3%，保證切全螢幕前沒有露出螢幕框 */
export const S03_FILL_MARGIN = 1.03;

export interface S03Plan {
  /** 開場停在肩後（秒） */
  holdSec: number;
  /** 推進結束、切全螢幕錄影（秒） */
  cutSec: number;
}

/** S03 的節奏：肩後先停 `holdSec`（阿傑點開連結），再推進到 `cutSec` 螢幕填滿、切全螢幕 */
export function s03Plan(durationSec: number, fullscreenSec: number): S03Plan {
  const cutSec = Math.max(0, durationSec - fullscreenSec);
  const holdSec = Math.min(1.6, cutSec * 0.3);
  return { holdSec, cutSec };
}

/** 二次貝茲曲線 */
export function bezier2(p0: Vec3, p1: Vec3, p2: Vec3, u: number): Vec3 {
  const a = (1 - u) * (1 - u);
  const b = 2 * (1 - u) * u;
  const c = u * u;
  return [a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1], a * p0[2] + b * p1[2] + c * p2[2]];
}

/** 阿傑頭部中心（世界座標，S03 場景）；鏡頭路徑要繞開 */
export const S03_HEAD: Vec3 = [0, 1.19, 0];
export const S03_SHOULDER_CAM: Vec3 = [0.85, 1.5, 1.1];
/** 貝茲控制點：先往阿傑右肩外側前方繞，避免穿過他的頭 */
const S03_CONTROL: Vec3 = [0.75, 1.3, -0.2];

/**
 * S03 鏡頭：肩後停 `holdSec`，之後沿貝茲曲線（緩入緩出）推到螢幕正前方剛好填滿畫面的位置。
 */
export function s03Camera(plan: S03Plan, tSec: number, viewAspect: number): CameraShot {
  const [cx, cy, cz] = S03_SCREEN.center;
  const fillDist = distanceToFill(S03_SCREEN.width, S03_SCREEN.height, S03_FOV, viewAspect, S03_FILL_MARGIN);
  const u = easeInOutCubic(s03PushProgress(plan, tSec));
  const end: Vec3 = [cx, cy, cz + fillDist];
  return {
    position: bezier2(S03_SHOULDER_CAM, S03_CONTROL, end, u),
    target: lerpVec3([cx + 0.05, cy - 0.04, cz], [cx, cy, cz], u),
    fov: S03_FOV,
  };
}

/** 推進的進度 0..1（給阿傑「從偷瞄變成盯著看」與螢幕亮度用） */
export function s03PushProgress(plan: S03Plan, tSec: number): number {
  if (plan.cutSec <= plan.holdSec) return 1;
  return clamp01((tSec - plan.holdSec) / (plan.cutSec - plan.holdSec));
}
