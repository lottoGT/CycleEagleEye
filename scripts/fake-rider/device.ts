import {
  API, PairDeviceResponse, TrackerInfoResponse, type JoinEventResponse, type TelemetryReport,
} from '@cgel/shared';
import { RequestError, RiderClient } from './client.js';
import type { Options } from './options.js';
import { Uplink } from './uplink.js';

function traccarForm(id: string, report: TelemetryReport, battery: number) {
  const form = new URLSearchParams({
    id, lat: String(report.lat), lon: String(report.lng), timestamp: String(report.ts / 1000),
    batt: String(battery),
  });
  if (report.speedMps !== undefined) form.set('speed', String(report.speedMps / 0.514444));
  if (report.headingDeg !== undefined) form.set('bearing', String(report.headingDeg));
  if (report.accuracyM !== undefined) form.set('accuracy', String(report.accuracyM));
  if (report.eleM !== undefined) form.set('altitude', String(report.eleM));
  return form;
}

export async function connectDevice(mode: Options['device'], client: RiderClient, joined: JoinEventResponse, scale: number) {
  const eventId = joined.rider.eventId;
  let bearer = joined.riderToken;
  if (mode === 'traccar') {
    const tracker = TrackerInfoResponse.parse(await client.request(API.riderTracker(eventId), 'GET', undefined, bearer));
    let firstTs: number | undefined;
    const link = new Uplink(async ([report]) => {
      firstTs ??= report!.ts;
      const battery = Math.max(1, 100 - Math.floor((report!.ts - firstTs) * scale / 180_000));
      const form = traccarForm(tracker.trackerId, report!, battery);
      const ack = await client.request(API.traccar, 'POST', form) as { accepted: number; reason?: string };
      // The OsmAnd endpoint returns HTTP 200 even when it refuses a fix.
      if (ack.reason === 'rate_limited') throw new RequestError(429, 'rate_limited');
      if (ack.reason === 'ride_not_live') throw new RequestError(409, 'ride_not_live');
      if (ack.reason === 'event_not_found') throw new RequestError(404, 'event_not_found');
      return { accepted: ack.accepted, ended: ack.reason === 'ride_ended' || ack.reason === 'rider_finished' };
    }, 1);
    return { bearer, link, sampleMs: 5000, uploadMs: 5000, replayMs: 550 };
  }
  if (mode === 'karoo') {
    const paired = PairDeviceResponse.parse(await client.request(API.pairDevice, 'POST', { pairingCode: joined.pairingCode }));
    bearer = paired.riderToken;
  }
  const link = new Uplink(async reports => {
    const ack = await client.upload(eventId, bearer, reports);
    return { accepted: ack.accepted, ended: ack.status === 'ended' };
  }, undefined, mode === 'karoo' ? 1200 : 1800);
  return { bearer, link, sampleMs: mode === 'karoo' ? 2500 : 2000, uploadMs: mode === 'karoo' ? 2500 : 5000, replayMs: 200 };
}
