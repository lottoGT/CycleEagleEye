/**
 * 簡單的全域失敗次數限制（猜密碼、猜 6 位數配對碼）。
 * 不分來源 IP：經過 Tailscale Funnel 時所有請求都來自本機代理，IP 不可信。
 * 代價是攻擊者可以讓合法使用者暫時登入不了，對個人自架的規模可以接受。
 */
export class FailureLimiter {
  private failures: number[] = [];

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number,
    private readonly clock: () => number = Date.now,
  ) {}

  private prune(): void {
    const cutoff = this.clock() - this.windowMs;
    this.failures = this.failures.filter((t) => t > cutoff);
  }

  blocked(): boolean {
    this.prune();
    return this.failures.length >= this.maxFailures;
  }

  fail(): void {
    this.failures.push(this.clock());
  }
}
