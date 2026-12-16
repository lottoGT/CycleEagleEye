/** 上傳用的小工具：離線暫存（有上限）與退避重試。不依賴 DOM。 */
import { MAX_TELEMETRY_BATCH, type TelemetryReport } from '@cgel/shared';

/** 約 30 分鐘的 1 Hz 定位；超過就丟最舊的，只保留最近的軌跡 */
export const DEFAULT_BUFFER_LIMIT = 1800;

export class ReportBuffer {
  private items: TelemetryReport[] = [];
  /** 因為超過上限被丟掉的筆數，畫面可以顯示 */
  dropped = 0;

  constructor(private readonly limit = DEFAULT_BUFFER_LIMIT) {}

  get size(): number {
    return this.items.length;
  }

  push(report: TelemetryReport): void {
    // 時間倒退的點 server 也會略過，不必暫存
    const last = this.items[this.items.length - 1];
    if (last && report.ts <= last.ts) return;
    this.items.push(report);
    const over = this.items.length - this.limit;
    if (over > 0) {
      this.items.splice(0, over);
      this.dropped += over;
    }
  }

  /** 最舊的一批（不移除）；上傳成功後再用 drop() 移除 */
  peek(max = MAX_TELEMETRY_BATCH): TelemetryReport[] {
    return this.items.slice(0, max);
  }

  /** 移除最舊的 n 筆 */
  drop(n: number): void {
    this.items.splice(0, n);
  }

  takeAll(): TelemetryReport[] {
    const all = this.items;
    this.items = [];
    return all;
  }

  clear(): void {
    this.items = [];
  }
}

/** 指數退避：1 s、2 s、4 s… 上限 30 s，加上 ±20% 抖動避免大家同時重連 */
export class Backoff {
  private attempt = 0;

  constructor(
    private readonly baseMs = 1000,
    private readonly maxMs = 30_000,
    private readonly random: () => number = Math.random,
  ) {}

  get attempts(): number {
    return this.attempt;
  }

  next(): number {
    const raw = Math.min(this.maxMs, this.baseMs * 2 ** this.attempt);
    this.attempt++;
    const jitter = 1 + (this.random() * 0.4 - 0.2);
    return Math.round(Math.min(this.maxMs, raw * jitter));
  }

  reset(): void {
    this.attempt = 0;
  }
}
