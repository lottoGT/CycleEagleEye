/**
 * 等速時間軸的量測用純函式（給 scripts/analyze-uniform.ts 與測試用）。
 */
export interface StepStats {
  count: number;
  mean: number;
  std: number;
  /** 變異係數 = 標準差 ÷ 平均 */
  cv: number;
  min: number;
  max: number;
  p1: number;
  p99: number;
  /** 倒退格數（前進 < 0） */
  negative: number;
  /** 停住格數（前進 < 0.5 m） */
  stalled: number;
  over2x: number;
  over3x: number;
}

/** 跟拍對象相鄰格的前進距離（公尺）統計 */
export function computeSubjectStepStats(steps: readonly number[]): StepStats {
  const n = steps.length;
  if (n === 0) return { count: 0, mean: 0, std: 0, cv: 0, min: 0, max: 0, p1: 0, p99: 0, negative: 0, stalled: 0, over2x: 0, over3x: 0 };
  const mean = steps.reduce((s, v) => s + v, 0) / n;
  const variance = steps.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
  const std = Math.sqrt(variance);
  const sorted = [...steps].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(n - 1, Math.max(0, Math.floor(p * n)))]!;
  return {
    count: n,
    mean,
    std,
    cv: mean > 0 ? std / mean : 0,
    min: sorted[0]!,
    max: sorted[n - 1]!,
    p1: q(0.01),
    p99: q(0.99),
    negative: steps.filter((v) => v < 0).length,
    stalled: steps.filter((v) => v < 0.5).length,
    over2x: steps.filter((v) => v > mean * 2).length,
    over3x: steps.filter((v) => v > mean * 3).length,
  };
}
