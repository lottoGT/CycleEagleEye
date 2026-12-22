import { setTimeout as sleep } from 'node:timers/promises';
import { API, RoomSnapshot, TELEMETRY_OPENS_BEFORE_START_MS, type RideEvent } from '@cgel/shared';
import { RequestError, RiderClient } from './client.js';
import type { Motion } from './motion.js';
import type { Uplink } from './uplink.js';

export interface RideOptions {
  motion: Motion;
  link: Uplink;
  client: RiderClient;
  event: RideEvent;
  bearer: string;
  scale: number;
  sampleMs: number;
  uploadMs: number;
  replayMs: number;
  dropouts: { start: number; end: number }[];
  signal: AbortSignal;
  log: (message: string) => void;
}

export async function ride(o: RideOptions) {
  const { motion, link, event, signal } = o;
  let endsAt = event.endsAt;
  let nextSample = 0, lastSample = 0, nextUpload = 0, nextSnapshot = 0, nextLog = 0;
  let speed = 0;
  let arrived = false;
  let lastState = '';
  let inflight: Promise<void> | undefined;
  let failure: unknown;
  const stopped = () => signal.aborted || link.ended || Date.now() >= endsAt;

  async function sync() {
    const now = Date.now();
    if (now >= nextSnapshot) {
      nextSnapshot = now + 5000;
      try {
        const snapshot = RoomSnapshot.parse(await o.client.request(API.snapshot(event.id), 'GET', undefined, o.bearer));
        endsAt = snapshot.endsAt;
        if (snapshot.status === 'ended') link.stop();
      } catch (e) {
        if (e instanceof RequestError && e.status < 500 && e.status !== 429) throw e;
      }
    }
    if (stopped() || link.offline) return;
    if (Date.now() >= nextUpload) {
      await link.flush();
      nextUpload = Date.now() + (link.pending && !link.offline ? o.replayMs : o.uploadMs);
    }
  }

  try {
    while (!stopped()) {
      if (failure) throw failure;
      const now = Date.now();
      if (!arrived && now >= nextSample && now >= event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS) {
        const delta = lastSample ? (now - lastSample) * o.scale / 1000 : 0;
        const report = motion.sample(delta, now);
        arrived = motion.finished;
        const offline = !arrived && o.dropouts.some(d => motion.distanceM >= d.start && motion.distanceM < d.end);
        link.sample(report, offline);
        speed = (report.speedMps ?? 0) * 3.6;
        lastSample = now;
        nextSample = now + o.sampleMs;
      }
      const state = link.offline ? '斷訊排隊中' : link.replaying ? '補傳' :
        arrived ? '到達終點' : !lastSample ? '等待開騎' : motion.isRegrouping ? '集結等待' : speed === 0 ? '紅燈停等' : '騎乘';
      if (now >= nextLog || state !== lastState) {
        o.log(`${(motion.distanceM / 1000).toFixed(2)} km　${speed.toFixed(1)} km/h　${state}（${link.pending} 筆）　${link.lastResponse}`);
        nextLog = now + 10000;
        lastState = state;
      }
      if (arrived && !link.pending) break;
      if (!link.offline && !inflight && (now >= nextSnapshot || link.pending && now >= nextUpload)) {
        inflight = sync().catch(e => { failure = e; }).finally(() => { inflight = undefined; });
      }
      await sleep(100);
    }
    if (failure) throw failure;
  } finally {
    await inflight;
    const stats = link.stats;
    const avg = stats.requests ? Math.round(stats.latencyMs / stats.requests) : 0;
    o.log(`已送達 ${stats.sent} 筆、被拒 ${stats.rejected} 筆、補傳 ${stats.replayed} 筆、平均回應延遲 ${avg} ms、未送 ${link.pending} 筆、暫存淘汰 ${link.dropped} 筆`);
    link.stop();
  }
  return endsAt;
}
