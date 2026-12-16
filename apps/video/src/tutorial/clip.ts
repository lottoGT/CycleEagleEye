/**
 * 外部影片片段的播放計算（純函式）：裁切起點、可播長度，超過就停在最後一格。
 */
import type { ClipSpec } from './types.js';

export interface ClipPlayback {
  /** 傳給 OffthreadVideo 的 trimBefore（片段幀數） */
  trimBefore: number;
  /** 可以播的幀數；null 表示不知道片段長度（照常播） */
  playableFrames: number | null;
  /** 這一幀要凍結在第幾幀（相對於鏡頭）；null 表示照常播 */
  freezeAt: number | null;
}

export function clipPlayback(frame: number, fps: number, spec: ClipSpec, clipDurationSec: number | undefined): ClipPlayback {
  const trimStart = Math.max(0, spec.trimStartSec ?? 0);
  const trimBefore = Math.round(trimStart * fps);
  const limits: number[] = [];
  if (clipDurationSec !== undefined) limits.push(clipDurationSec - trimStart);
  if (spec.lengthSec !== undefined) limits.push(spec.lengthSec);
  if (limits.length === 0) return { trimBefore, playableFrames: null, freezeAt: null };
  // 少算一幀，避免要到片段結尾之後不存在的那一格
  const playableFrames = Math.max(1, Math.floor(Math.min(...limits) * fps) - 1);
  return { trimBefore, playableFrames, freezeAt: frame >= playableFrames ? playableFrames - 1 : null };
}
