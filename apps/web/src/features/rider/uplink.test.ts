import { describe, expect, it } from 'vitest';
import type { TelemetryReport } from '@cgel/shared';
import { Backoff, ReportBuffer } from './uplink.js';

const r = (ts: number): TelemetryReport => ({ ts, lat: 25, lng: 121, source: 'phone' });

describe('ReportBuffer', () => {
  it('drops the oldest beyond the limit and counts them', () => {
    const b = new ReportBuffer(3);
    for (let i = 1; i <= 5; i++) b.push(r(i));
    expect(b.peek().map((x) => x.ts)).toEqual([3, 4, 5]);
    expect(b.dropped).toBe(2);
  });

  it('ignores reports that go back in time', () => {
    const b = new ReportBuffer();
    b.push(r(5));
    b.push(r(5));
    b.push(r(4));
    expect(b.size).toBe(1);
  });

  it('peeks a batch and drops it after a successful upload', () => {
    const b = new ReportBuffer();
    for (let i = 1; i <= 60; i++) b.push(r(i));
    const batch = b.peek();
    expect(batch).toHaveLength(50);
    b.drop(batch.length);
    expect(b.peek().map((x) => x.ts)).toEqual([51, 52, 53, 54, 55, 56, 57, 58, 59, 60]);
  });
});

describe('Backoff', () => {
  it('doubles up to the cap and resets', () => {
    const b = new Backoff(1000, 8000, () => 0.5);
    expect([b.next(), b.next(), b.next(), b.next(), b.next()]).toEqual([1000, 2000, 4000, 8000, 8000]);
    b.reset();
    expect(b.next()).toBe(1000);
  });

  it('adds bounded jitter', () => {
    expect(new Backoff(1000, 30_000, () => 0).next()).toBe(800);
    expect(new Backoff(1000, 30_000, () => 0.999).next()).toBeLessThanOrEqual(1200);
  });
});
