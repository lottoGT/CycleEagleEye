import { timingSafeEqual } from 'node:crypto';

/**
 * 定時比對兩個字串（用於 token、密鑰、簽章等憑證）。
 * 任一輸入為 undefined 或 null 時回傳 false；
 * 長度不同時仍執行一次同長度的 timingSafeEqual 再回傳 false，避免從回應時間洩漏長度資訊。
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}
