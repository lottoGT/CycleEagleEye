/**
 * 依鍵值（例如 eventId + 正規化車手名字）計算滑動視窗內的失敗次數限制。
 * 存在記憶體中，server 重啟歸零。
 */
export class KeyedFailureLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number,
    private readonly clock: () => number = Date.now,
  ) {}

  private prune(key: string): number[] {
    const list = this.buckets.get(key);
    if (!list) return [];
    const cutoff = this.clock() - this.windowMs;
    const active = list.filter((t) => t > cutoff);
    if (active.length === 0) this.buckets.delete(key);
    else this.buckets.set(key, active);
    return active;
  }

  blocked(key: string): boolean {
    return this.prune(key).length >= this.maxFailures;
  }

  fail(key: string): void {
    const active = this.prune(key);
    active.push(this.clock());
    this.buckets.set(key, active);
    // 防止極端情況下過期鍵長期累積在記憶體
    if (this.buckets.size > 1000) {
      const cutoff = this.clock() - this.windowMs;
      for (const [k, times] of this.buckets) {
        if (times.every((t) => t <= cutoff)) this.buckets.delete(k);
      }
    }
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
