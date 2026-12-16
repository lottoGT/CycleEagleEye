import { expect, it } from 'vitest';
import { API, type ReplayLog, type TelemetryReport } from '@cgel/shared';
import { eastboundRoute, hostWithEvent, joinRider, offset, setup } from '../testing.js';
import { staticRoutes } from './routeProvider.js';
import { projectRide } from './loopFinish.js';

// 外騎重播，12:52–12:54 的安全片段，僅保留 [相對秒數, 路線里程]。
// 12:55–13:02 全部落在頭尾 1 km 禁區，只取各來源的階段統計，絕不存定位點。
// 以合成環線重建離開、重返、抵達、越線後被起點吸走的順序。
const replay = {
  phone: {
    approach: [[51, 30528], [56, 30564], [61, 30586], [66, 30596], [71, 30596], [81, 30596],
      [86, 30596], [108, 30614], [113, 30641], [118, 30676]],
    offRouteSeconds: 195, closestM: 16,
  },
  karoo: {
    approach: [[20, 30218], [30, 30324], [40, 30369], [46, 30449], [51, 30502], [61, 30568],
      [71, 30593], [108, 30596], [113, 30624], [123, 30677]],
    offRouteSeconds: 195, closestM: 17,
  },
} as const;

const length = 31979;
const loop = {
  ...eastboundRoute(), distanceM: length,
  points: [[203, 0, 0], [8000, 0, 7800], [8000, 8000, 15800], [-8000, 8000, 20000],
    [-8000, 0, length - 8000], [0, 0, length]].map(([x, y, d]) =>
      ({ ...offset(x!, y!), distM: d!, eleM: null, gradePct: 0 })),
};

async function ride(route = loop) {
  const ctx = setup({ routes: staticRoutes([route]) });
  const { event, links } = await hostWithEvent(ctx, { privacyEndpointM: 300 });
  const { data: { rider } } = await joinRider(ctx.app, event.id, links.riderInviteToken);
  const send = (reports: TelemetryReport[]) => {
    ctx.clock.set(reports.at(-1)!.ts);
    return ctx.services.room.ingest(ctx.services.riders.get(rider.id)!, reports);
  };
  return { ...ctx, rider, event, links, send };
}

it.each(['phone', 'karoo'] as const)('finishes the outdoor %s loop before redaction, stopping mid-batch', async source => {
  const { event, links, rider, send, services, app } = await ride();
  const { approach, offRouteSeconds, closestM } = replay[source];
  const fix = (sec: number, x: number, y = 0) => ({ ...offset(x, y), source, ts: event.startsAt + sec * 1000 });
  const back = 180 + offRouteSeconds;
  send([...approach.map(([sec, d]) => fix(sec, d - length)), fix(180, -600, 250),
    fix(back, -270), fix(back + 25, -80)]);
  expect(services.riders.get(rider.id)?.finishedAt).toBeNull();
  const arrival = fix(back + 35, -closestM);
  expect(send([arrival, fix(back + 60, 155)])).toMatchObject({ accepted: 1 });
  expect(services.riders.get(rider.id)?.finishedAt).not.toBeNull();
  expect(send([fix(back + 70, 203)])).toMatchObject({ code: 'rider_finished' });
  const snap = services.room.snapshotFor(event.id, rider.id)!;
  expect(snap.states[0]!.routeDistM).toBeGreaterThan(length - 50);
  const res = await app.request(API.eventReplay(event.id) + '?t=' + links.spectatorToken);
  const log = await res.json() as ReplayLog;
  expect(log.frames.length).toBeGreaterThan(0);
  expect(log.frames.every(frame => frame.t < arrival.ts)).toBe(true);
  services.riders.unfinish(rider.id);
  send([fix(back + 80, 0)]);
  expect(services.riders.get(rider.id)?.finishedAt).toBeNull();
});

it('does not finish at departure or project a late fix onto the start', async () => {
  const { event, rider, send, services } = await ride();
  const fixes = [0, 3, 15, 203].map((x, i) => ({
    ...offset(x), ts: event.startsAt + i * 15_000, source: 'phone' as const,
  }));
  send(fixes);
  expect(services.riders.get(rider.id)?.finishedAt).toBeNull();
  const departure = services.room.snapshotFor(event.id, rider.id)!.states[0]!;
  expect(departure.routeDistM).toBe(0);
  const last = fixes.at(-1)!;
  expect(projectRide(loop.points, last, null)?.routeDistM).toBe(0);
  expect(projectRide(loop.points, last, { ts: event.startsAt, routeDistM: length - 70 })).toBeNull();
});

it('requires a return leg on a loop with identical start and finish coordinates', async () => {
  const points = [...loop.points];
  points[0] = { ...points[0]!, ...offset(0) };
  const { event, rider, send, services } = await ride({ ...loop, points });
  const fix = (seconds: number, x: number) => ({
    ...offset(x), ts: event.startsAt + seconds * 1000, source: 'phone' as const,
  });
  send([fix(0, 0), fix(8, 30), fix(16, 85)]);
  expect(services.riders.get(rider.id)?.finishedAt).toBeNull();
  send([fix(3600, -600), fix(3660, -100), fix(3670, 0)]);
  expect(services.riders.get(rider.id)?.finishedAt).toBe(event.startsAt + 3670000);
});
