/**
 * 截圖鏡頭的版面計算（純函式）：素材以 contain 放進畫面，再依 Ken Burns 關鍵畫面放大與平移。
 * 標註座標都以素材比例表示，套同一個變換就會跟著素材走。
 */
import type { Cue, DeviceOverlaySpec, KenBurnsKey, OverlayDevice, RelRect } from './types.js';

export interface FittedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 素材 contain 進畫面後的位置（像素） */
export function fitContain(aspect: number, frameW: number, frameH: number): FittedRect {
  const frameAspect = frameW / frameH;
  if (aspect >= frameAspect) {
    const height = frameW / aspect;
    return { left: 0, top: (frameH - height) / 2, width: frameW, height };
  }
  const width = frameH * aspect;
  return { left: (frameW - width) / 2, top: 0, width, height: frameH };
}

export interface KenBurnsTransform {
  scale: number;
  /** 以素材框寬高為單位的平移（transform-origin 在素材框左上角） */
  tx: number;
  ty: number;
}

/**
 * 把「可視中心＋放大倍率」換成 scale / translate。zoom ≥ 1 時把平移夾在素材範圍內，
 * 畫面邊緣不會露出素材外的空白。
 */
export function kenBurnsTransform(key: KenBurnsKey): KenBurnsTransform {
  const scale = Math.max(1, key.zoom);
  const clamp = (v: number) => Math.min(0, Math.max(1 - scale, v));
  return { scale, tx: clamp(0.5 - key.cx * scale), ty: clamp(0.5 - key.cy * scale) };
}

/** 兩個關鍵畫面之間插值（t 已套緩動，0–1） */
export function lerpKenBurns(a: KenBurnsKey, b: KenBurnsKey, t: number): KenBurnsKey {
  const k = Math.min(1, Math.max(0, t));
  return {
    cx: a.cx + (b.cx - a.cx) * k,
    cy: a.cy + (b.cy - a.cy) * k,
    zoom: a.zoom + (b.zoom - a.zoom) * k,
  };
}

/** 各裝置螢幕的寬高比（高 / 寬） */
export const DEVICE_SCREEN_RATIO: Record<Exclude<OverlayDevice, 'card'>, number> = {
  phone: 2.05,
  karoo: 1.6,
  garmin: 1.45,
};

/** 鏡頭內時間點換成幀（相對於鏡頭開始）；`lineStarts` 是每句旁白的開始幀 */
export function resolveCue(cue: Cue | undefined, lineStarts: readonly number[], fps: number): number {
  if (!cue) return 0;
  const base = cue.line === undefined ? 0 : (lineStarts[Math.min(Math.max(0, cue.line), lineStarts.length - 1)] ?? 0);
  return Math.max(0, base + Math.round((cue.delaySec ?? 0) * fps));
}

/** 裝置疊層的螢幕區域（像素） */
export function overlayScreenBox(o: DeviceOverlaySpec, frameW: number, frameH: number): FittedRect {
  const width = o.w * frameW;
  const height = o.device === 'card' ? width / (o.aspect ?? 16 / 9) : width * DEVICE_SCREEN_RATIO[o.device];
  return { left: o.x * frameW, top: o.y * frameH, width, height };
}

/** 片段區域（像素） */
export function rectToPixels(rect: RelRect | undefined, frameW: number, frameH: number): FittedRect {
  const r = rect ?? { x: 0, y: 0, w: 1, h: 1 };
  return { left: r.x * frameW, top: r.y * frameH, width: r.w * frameW, height: r.h * frameH };
}
