import { MAX_TELEMETRY_BATCH, type TelemetryReport } from '@cgel/shared';
import { Backoff, ReportBuffer } from '../../apps/web/src/features/rider/uplink.js';
import { RequestError } from './client.js';

export interface Receipt { accepted: number; ended?: boolean }
export type Upload = (reports: TelemetryReport[]) => Promise<Receipt>;

export class Uplink {
  private buffer: ReportBuffer;
  private replayThrough = -Infinity;
  private latestTs = -Infinity;
  private retryAt = 0;
  private backoff = new Backoff();
  offline = false;
  ended = false;
  lastResponse = '等待上傳';
  stats = { sent: 0, rejected: 0, replayed: 0, requests: 0, latencyMs: 0 };

  constructor(private upload: Upload, private batchSize = MAX_TELEMETRY_BATCH, capacity = 1800) {
    this.buffer = new ReportBuffer(capacity);
  }

  get pending() { return this.buffer.size; }
  get dropped() { return this.buffer.dropped; }
  get replaying() { return (this.buffer.peek(1)[0]?.ts ?? Infinity) <= this.replayThrough; }

  sample(report: TelemetryReport, offline: boolean) {
    if (this.ended) return;
    this.buffer.push(report);
    this.latestTs = report.ts;
    this.offline = offline;
    if (offline || this.retryAt > 0) this.replayThrough = report.ts;
  }

  stop() {
    this.ended = true;
    this.buffer.clear();
  }

  /** Caller serializes flushes. New samples can arrive during an in-flight request. */
  async flush(now = Date.now) {
    if (this.ended || this.offline || now() < this.retryAt || !this.pending) return;
    const head = this.buffer.peek(this.batchSize);
    const replay = this.replaying;
    const batch = replay ? head.filter(p => p.ts <= this.replayThrough) : head;
    const start = now();
    try {
      const ack = await this.upload(batch);
      this.stats.sent += ack.accepted;
      this.stats.rejected += batch.length - ack.accepted;
      if (replay) this.stats.replayed += ack.accepted;
      this.stats.requests++;
      this.stats.latencyMs += now() - start;
      this.lastResponse = `HTTP 200 接受 ${ack.accepted}/${batch.length}`;
      if (ack.ended) this.stop();
    } catch (e) {
      const err = e instanceof RequestError ? e : null;
      this.lastResponse = err?.message ?? '網路連線失敗';
      if (!err || err.status >= 500 || err.status === 429 || err.code === 'ride_not_live') {
        this.replayThrough = this.latestTs;
        this.retryAt = now() + (err?.code === 'ride_not_live' ? 30_000 : this.backoff.next());
        return;
      }
      this.stats.rejected += batch.length;
      if (err.code === 'ride_ended' || err.code === 'rider_finished') this.stop();
      else throw err;
    }
    this.retryAt = 0;
    this.backoff.reset();
    // An overflowing bounded buffer may have evicted part of this batch while awaiting its ACK.
    const last = batch.at(-1)!.ts;
    this.buffer.drop(this.buffer.peek(this.batchSize).filter(p => p.ts <= last).length);
  }
}
