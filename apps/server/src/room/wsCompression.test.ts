import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  WS_PATH,
  type EventLinks,
  type JoinEventResponse,
  type RideEvent,
  type ServerMessage,
  type TelemetryReport,
} from '@cgel/shared';
import { openDb } from '../db.js';
import { startServer, type RunningServer } from '../server.js';
import { eastboundRoute, eventBody, hostWithEvent, joinRider, makeClock, offset, PASSCODE, setup } from '../testing.js';
import { staticRoutes } from './routeProvider.js';
import { RoomService } from './service.js';

interface WsHelper {
  ws: WebSocket;
  open: () => Promise<void>;
  send: (m: unknown) => void;
  next: (pred: (m: ServerMessage) => boolean, timeoutMs?: number) => Promise<{ msg: ServerMessage; rawBytes: number }>;
  wireBytesRead: () => number;
}

function connectWs(url: string, opts?: WebSocket.ClientOptions): WsHelper {
  const ws = new WebSocket(url, opts);
  const queue: Array<{ msg: ServerMessage; rawBytes: number }> = [];
  let cursor = 0;
  let wake: (() => void) | null = null;
  ws.on('message', (data) => {
    const text = String(data);
    queue.push({ msg: JSON.parse(text) as ServerMessage, rawBytes: Buffer.byteLength(text, 'utf8') });
    wake?.();
  });
  return {
    ws,
    open: () => new Promise<void>((resolve, reject) => (ws.once('open', () => resolve()), ws.once('error', reject))),
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    wireBytesRead: () => (ws as unknown as { _socket?: { bytesRead?: number } })._socket?.bytesRead ?? 0,
    async next(pred, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        while (cursor < queue.length) {
          const item = queue[cursor++]!;
          if (pred(item.msg)) return item;
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`timed out; got ${JSON.stringify(queue.map((q) => q.msg.type))}`);
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, left);
          wake = () => (clearTimeout(t), resolve());
        });
        wake = null;
      }
    },
  };
}

let running: RunningServer | null = null;
afterEach(async () => {
  await running?.close();
  running = null;
});

describe('WebSocket perMessageDeflate and grouped broadcast', () => {
  it('negotiates permessage-deflate, shrinks snapshot wire size, and still serves uncompressed clients', async () => {
    const clock = makeClock();
    running = await startServer({
      port: 0,
      hostname: '127.0.0.1',
      serviceOptions: {
        db: openDb(':memory:'),
        adminPasscode: PASSCODE,
        clock: clock.now,
        routes: staticRoutes([eastboundRoute()]),
        minBroadcastIntervalMs: 0,
      },
    });
    const base = running.url;
    const wsUrl = `ws://127.0.0.1:${running.port}${WS_PATH}`;

    const loginRes = await fetch(base + API.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: PASSCODE }),
    });
    const cookie = loginRes.headers.get('set-cookie')!.split(';')[0]!;

    const event = (await (
      await fetch(base + API.events, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(eventBody()),
      })
    ).json()) as RideEvent;
    const links = (await (await fetch(base + API.eventLinks(event.id), { headers: { cookie } })).json()) as EventLinks;

    clock.set(event.startsAt + 60_000);

    // Join 20 riders so snapshot is well above the 1024-byte compression threshold
    const riders: JoinEventResponse[] = [];
    for (let i = 0; i < 20; i++) {
      const joined = (await (
        await fetch(base + API.joinEvent(event.id), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            inviteToken: links.riderInviteToken,
            name: `車手${String(i + 1).padStart(2, '0')}`,
            acceptedRules: true,
            shareHeartRate: true,
            sharePower: true,
          }),
        })
      ).json()) as JoinEventResponse;
      riders.push(joined);
      const rep: TelemetryReport = {
        ts: clock.now(),
        ...offset(100 + i * 50, 5),
        speedMps: 8.5,
        hrBpm: 150 + (i % 10),
        powerW: 220 + (i % 30),
        cadenceRpm: 88,
        source: 'karoo',
      };
      await fetch(base + API.telemetry(event.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${joined.riderToken}` },
        body: JSON.stringify({ reports: [rep] }),
      });
    }

    const compressed = connectWs(wsUrl, { perMessageDeflate: true });
    const plain = connectWs(wsUrl, { perMessageDeflate: false });
    await Promise.all([compressed.open(), plain.open()]);

    expect(compressed.ws.extensions).toContain('permessage-deflate');
    expect(plain.ws.extensions).toBe('');

    const wireBeforeCompressed = compressed.wireBytesRead();
    const wireBeforePlain = plain.wireBytesRead();

    compressed.send({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });
    plain.send({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });

    const [gotCompressed, gotPlain] = await Promise.all([
      compressed.next((m) => m.type === 'snapshot'),
      plain.next((m) => m.type === 'snapshot'),
    ]);

    expect(gotCompressed.msg.type).toBe('snapshot');
    expect(gotPlain.msg.type).toBe('snapshot');
    if (gotCompressed.msg.type !== 'snapshot' || gotPlain.msg.type !== 'snapshot') throw new Error('expected snapshot');

    expect(gotCompressed.msg.snapshot.riders).toHaveLength(20);
    expect(gotCompressed.msg.snapshot.states).toHaveLength(20);
    expect(gotPlain.msg.snapshot.riders).toHaveLength(20);
    expect(gotPlain.msg.snapshot.states).toHaveLength(20);

    const wireDeltaCompressed = compressed.wireBytesRead() - wireBeforeCompressed;
    const wireDeltaPlain = plain.wireBytesRead() - wireBeforePlain;

    // 20-rider snapshot JSON (~14 KB) should compress well below 40% of raw size on the wire
    expect(gotCompressed.rawBytes).toBeGreaterThan(5000);
    expect(wireDeltaCompressed).toBeLessThan(gotCompressed.rawBytes * 0.4);
    expect(wireDeltaPlain).toBeGreaterThanOrEqual(gotPlain.rawBytes);

    compressed.ws.close();
    plain.ws.close();
  });

  it('stringifies once per privacy group and preserves strict HR/power privacy across WS spectators, host, and riders', async () => {
    const ctx = setup();
    const host = await hostWithEvent(ctx);
    ctx.clock.set(host.event.startsAt + 60_000);

    const a = (await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, {
      name: 'PrivateA',
      shareMetrics: false,
    })).data;
    const b = (await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, {
      name: 'PublicB',
      shareHeartRate: true,
      sharePower: true,
    })).data;
    const c = (await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, {
      name: 'HrOnlyC',
      shareHeartRate: true,
      sharePower: false,
    })).data;

    const room = new RoomService({
      events: ctx.services.events,
      riders: ctx.services.riders,
      routes: ctx.services.routes,
      clock: ctx.clock.now,
      minBroadcastIntervalMs: 0,
    });

    const received = {
      spec1: [] as string[],
      spec2: [] as string[],
      host: [] as string[],
      riderB: [] as string[],
      riderATab1: [] as string[],
      riderATab2: [] as string[],
      riderC: [] as string[],
    };

    const mkSub = (role: 'spectator' | 'host' | 'rider', riderId: string | null, bucket: string[]) => ({
      role,
      riderId,
      send: () => {
        throw new Error('expected sendRaw to be used');
      },
      sendRaw: (raw: string) => bucket.push(raw),
      close: () => {},
    });

    // Shared group (4 subscribers: 2 spectators + 1 host + 1 public rider B)
    room.subscribe(host.event.id, mkSub('spectator', null, received.spec1));
    room.subscribe(host.event.id, mkSub('spectator', null, received.spec2));
    room.subscribe(host.event.id, mkSub('host', null, received.host));
    room.subscribe(host.event.id, mkSub('rider', b.rider.id, received.riderB));
    // Private group for A (2 connections for same rider A)
    room.subscribe(host.event.id, mkSub('rider', a.rider.id, received.riderATab1));
    room.subscribe(host.event.id, mkSub('rider', a.rider.id, received.riderATab2));
    // Private group for C (1 connection)
    room.subscribe(host.event.id, mkSub('rider', c.rider.id, received.riderC));

    const now = ctx.clock.now();
    const riderA = ctx.services.riders.get(a.rider.id)!;
    const riderB = ctx.services.riders.get(b.rider.id)!;
    const riderC = ctx.services.riders.get(c.rider.id)!;

    // Seed positions for B and C first
    room.ingest(riderB, [{ ts: now, ...offset(400, 5), speedMps: 8, hrBpm: 140, powerW: 200, cadenceRpm: 85, source: 'karoo' }]);
    room.ingest(riderC, [{ ts: now, ...offset(450, 5), speedMps: 8, hrBpm: 155, powerW: 230, cadenceRpm: 90, source: 'karoo' }]);

    // Now spy on JSON.stringify for a single broadcast triggered by A's telemetry
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      room.ingest(riderA, [{ ts: now, ...offset(500, 5), speedMps: 8, hrBpm: 168, powerW: 295, cadenceRpm: 94, source: 'karoo' }]);
      // 7 subscribers across 3 distinct audience groups (shared, A, C) => exactly 3 JSON.stringify calls!
      expect(stringifySpy).toHaveBeenCalledTimes(3);
    } finally {
      stringifySpy.mockRestore();
    }

    const lastSnap = (bucket: string[]) => {
      const parsed = JSON.parse(bucket.at(-1)!) as ServerMessage;
      if (parsed.type !== 'snapshot') throw new Error('expected snapshot');
      return parsed.snapshot;
    };
    const stateOf = (bucket: string[], id: string) => lastSnap(bucket).states.find((s) => s.riderId === id)!;

    // Shared group subscribers all receive the exact same string reference
    expect(received.spec1.at(-1)).toBe(received.spec2.at(-1));
    expect(received.spec1.at(-1)).toBe(received.host.at(-1));
    expect(received.spec1.at(-1)).toBe(received.riderB.at(-1));
    // A's two tabs receive the exact same string reference
    expect(received.riderATab1.at(-1)).toBe(received.riderATab2.at(-1));

    // Privacy check: spectators, host, and rider B must NOT see A's HR/power/cadence or C's power/cadence
    for (const bucket of [received.spec1, received.spec2, received.host, received.riderB]) {
      expect(stateOf(bucket, a.rider.id)).toMatchObject({
        hrBpm: null,
        powerW: null,
        wPerKg: null,
        powerEstimated: false,
        cadenceRpm: null,
      });
      expect(stateOf(bucket, b.rider.id)).toMatchObject({ hrBpm: 140, powerW: 200, cadenceRpm: 85 });
      expect(stateOf(bucket, c.rider.id)).toMatchObject({
        hrBpm: 155,
        powerW: null,
        wPerKg: null,
        powerEstimated: false,
        cadenceRpm: null,
      });
    }

    // Rider A sees their own HR/power/cadence, but still must NOT see C's power/cadence
    expect(stateOf(received.riderATab1, a.rider.id)).toMatchObject({ hrBpm: 168, powerW: 295, cadenceRpm: 94 });
    expect(stateOf(received.riderATab1, c.rider.id)).toMatchObject({ hrBpm: 155, powerW: null, cadenceRpm: null });

    // Rider C sees their own HR/power/cadence, but still must NOT see A's HR/power/cadence
    expect(stateOf(received.riderC, c.rider.id)).toMatchObject({ hrBpm: 155, powerW: 230, cadenceRpm: 90 });
    expect(stateOf(received.riderC, a.rider.id)).toMatchObject({ hrBpm: null, powerW: null, cadenceRpm: null });

    room.stop();
  });

  it('enforces privacy over compressed WebSocket when rider A disables shareMetrics', async () => {
    const clock = makeClock();
    running = await startServer({
      port: 0,
      hostname: '127.0.0.1',
      serviceOptions: {
        db: openDb(':memory:'),
        adminPasscode: PASSCODE,
        clock: clock.now,
        routes: staticRoutes([eastboundRoute()]),
        minBroadcastIntervalMs: 0,
      },
    });
    const base = running.url;
    const wsUrl = `ws://127.0.0.1:${running.port}${WS_PATH}`;

    const loginRes = await fetch(base + API.login, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: PASSCODE }),
    });
    const cookie = loginRes.headers.get('set-cookie')!.split(';')[0]!;
    const event = (await (
      await fetch(base + API.events, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(eventBody()),
      })
    ).json()) as RideEvent;
    const links = (await (await fetch(base + API.eventLinks(event.id), { headers: { cookie } })).json()) as EventLinks;
    clock.set(event.startsAt + 60_000);

    const a = (await (
      await fetch(base + API.joinEvent(event.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          inviteToken: links.riderInviteToken,
          name: 'RiderA',
          acceptedRules: true,
          shareMetrics: false,
        }),
      })
    ).json()) as JoinEventResponse;

    const spec = connectWs(wsUrl, { perMessageDeflate: true });
    const riderWs = connectWs(wsUrl, { perMessageDeflate: true });
    await Promise.all([spec.open(), riderWs.open()]);

    spec.send({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });
    riderWs.send({ type: 'hello', role: 'rider', eventId: event.id, token: a.riderToken });
    await Promise.all([
      spec.next((m) => m.type === 'snapshot'),
      riderWs.next((m) => m.type === 'snapshot'),
    ]);

    riderWs.send({
      type: 'telemetry',
      report: {
        ts: clock.now(),
        ...offset(600, 5),
        speedMps: 9,
        hrBpm: 172,
        powerW: 310,
        cadenceRpm: 95,
        source: 'phone',
      },
    });

    const [specMsg, selfMsg] = await Promise.all([
      spec.next((m) => m.type === 'snapshot' && m.snapshot.states.length === 1),
      riderWs.next((m) => m.type === 'snapshot' && m.snapshot.states.length === 1),
    ]);

    if (specMsg.msg.type !== 'snapshot' || selfMsg.msg.type !== 'snapshot') throw new Error('expected snapshot');
    expect(specMsg.msg.snapshot.states[0]).toMatchObject({
      riderId: a.rider.id,
      hrBpm: null,
      powerW: null,
      wPerKg: null,
      powerEstimated: false,
      cadenceRpm: null,
    });
    expect(selfMsg.msg.snapshot.states[0]).toMatchObject({
      riderId: a.rider.id,
      hrBpm: 172,
      powerW: 310,
      cadenceRpm: 95,
    });

    spec.ws.close();
    riderWs.ws.close();
  });
});
