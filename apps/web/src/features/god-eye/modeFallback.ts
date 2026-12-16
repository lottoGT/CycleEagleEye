import type { MapConfig, MapMode } from './mapConfig.js';

/**
 * 地圖模式的退路是一條鏈：google → ion → flat。
 * 回傳某模式失敗後該換的下一個模式；`flat` 沒有退路，回 `null`。
 * google 失敗後是否有 ion 可退，取決於設定裡有沒有 ion token。
 */
export function nextMapMode(mode: MapMode, cfg: MapConfig): MapMode | null {
  if (mode === 'google') return cfg.cesiumIonToken ? 'ion' : 'flat';
  if (mode === 'ion') return 'flat';
  return null;
}

export interface TileFailureSwitchOptions {
  /** 時間窗內累積到此數量的圖磚失敗就視為模式失敗 */
  threshold: number;
  /** 時間窗（ms）：比 `now - windowMs` 更早的失敗不算 */
  windowMs: number;
}

/** 預設門檻：60 秒內 5 次以上圖磚失敗才切換，單張偶發失敗不切 */
export const TILE_FAILURE_SWITCH: TileFailureSwitchOptions = {
  threshold: 5,
  windowMs: 60_000,
};

/** `failures` 是失敗時間戳（ms，不需要排序），回傳時間窗內的筆數 */
export function countRecentTileFailures(
  failures: readonly number[],
  now: number,
  windowMs = TILE_FAILURE_SWITCH.windowMs,
): number {
  const cutoff = now - windowMs;
  let n = 0;
  for (const t of failures) {
    if (t >= cutoff) n++;
  }
  return n;
}

/** 圖磚失敗是否在時間窗內累積到門檻，該切換到下一個模式 */
export function shouldSwitchOnTileFailures(
  failures: readonly number[],
  now: number,
  options: TileFailureSwitchOptions = TILE_FAILURE_SWITCH,
): boolean {
  return countRecentTileFailures(failures, now, options.windowMs) >= options.threshold;
}
