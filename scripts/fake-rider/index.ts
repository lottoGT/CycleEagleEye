import { readFileSync } from 'node:fs';
import { API, Route, buildRoutePoints, parseGpx, type RoutePoint } from '@cgel/shared';
import { RequestError, RiderClient, resolveHostCookie } from './client.js';
import { connectDevice } from './device.js';
import { Motion, seededRandom, stopDistances } from './motion.js';
import { help, options, riderName, type Options } from './options.js';
import { probeAfterEnd } from './probe.js';
import { RegroupCoordinator, regroupDistances } from './regroup.js';
import { ride } from './ride.js';
import { signalDistances } from './signals.js';

async function course(opts: Options, client: RiderClient, eventId: string, bearer: string, hasEventRoute: boolean) {
  let points: RoutePoint[];
  if (opts.gpx) {
    try { points = buildRoutePoints(parseGpx(readFileSync(opts.gpx, 'utf8')).points); }
    catch { throw new Error('無法讀取 GPX 軌跡檔'); }
  } else {
    if (!hasEventRoute) throw new Error('此活動沒有路線，請用 --gpx 指定軌跡檔');
    points = Route.parse(await client.request(API.eventRoute(eventId), 'GET', undefined, bearer)).points;
  }
  let signals: number[] | null = null;
  if (opts.stops) {
    if (opts.osm) {
      try { signals = signalDistances(opts.osm, points); } catch { /* local database unavailable */ }
    }
    console.log(signals === null ? '未取得本機 OSM 號誌，改以隨機距離停等' : `沿線 OSM 路口 ${signals.length} 處`);
  }
  let coordinator: RegroupCoordinator | null = null;
  if (opts.regroupKm && opts.count > 1) {
    const end = points.at(-1)?.distM ?? 0;
    const regroupRandom = seededRandom((opts.seed ^ 0x9e3779b9) >>> 0);
    const distances = regroupDistances(end, opts.regroupKm.min, opts.regroupKm.max, regroupRandom);
    console.log(`集合點（共 ${distances.length} 處）：${distances.map(d => `${(d / 1000).toFixed(1)} km`).join('、')}`);
    coordinator = new RegroupCoordinator(distances, opts.count, opts.scale, regroupRandom, ev => {
      const dwellNote = ev.allArrived ? `（停留 ${(ev.dwellS / 60).toFixed(1)} 分鐘後出發）` : '';
      console.log(`集合點 ${ev.number}（${(ev.distanceM / 1000).toFixed(1)} km）：${ev.arrived}/${ev.total} 到齊${dwellNote}`);
    });
  }
  return { points, signals, coordinator };
}

async function main(args: string[]) {
  if (args.includes('--help') || args.includes('-h')) { console.log(help); return; }
  const opts = options(args);
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const client = new RiderClient(opts.invite);
  const event = await client.event();
  if (event.endsAt <= Date.now() || event.status === 'ended') throw new Error('活動已結束');
  let hostCookie: string | null = null;
  if (opts.setLeader) {
    hostCookie = await resolveHostCookie(client, opts);
    if (!hostCookie) {
      throw new Error('使用 --set-leader 須提供主辦人憑證（--host-cookie 或環境變數 HOST_COOKIE_FILE / HOST_COOKIE / ADMIN_PASSCODE）');
    }
  }
  if (opts.regroupKm && opts.count === 1) {
    console.log('人數為 1，略過 --regroup-km 集結設定');
  }
  console.log('請從主辦人頁複製觀戰連結');
  if (opts.device === 'traccar' && (opts.hr || opts.power)) console.log('Traccar 接收端僅支援位置類欄位');
  let terrain: ReturnType<typeof course> | undefined;
  async function runRider(i: number) {
    const name = riderName(opts, i);
    const joined = await client.join(event.id, name, opts.shareMetrics);
    const log = (message: string) => console.log(`[車手 ${i + 1}] ${message}`);
    try {
      log(`已加入（${joined.rider.name}，${joined.riderToken.slice(0, 6)}…）`);
      if (i === 0 && hostCookie) {
        await client.setLeader(event.id, joined.rider.id, hostCookie);
        log(`已設為活動領騎者（${joined.rider.name}）`);
      }
      terrain ??= course(opts, client, event.id, joined.riderToken, event.routeId !== null);
      const { points, signals, coordinator } = await terrain;
      if (abort.signal.aborted) return;
      const device = await connectDevice(opts.device, client, joined, opts.scale);
      const random = seededRandom(opts.seed + i);
      const end = points.at(-1)?.distM ?? 0;
      const speedFactor = opts.count === 1 ? 1 : (1 - opts.speedSpread) + (2 * opts.speedSpread * i) / (opts.count - 1);
      const motion = new Motion(points, {
        flatKmh: opts.flatKmh * speedFactor,
        stops: opts.stops ? stopDistances(end, signals, random) : [], drift: opts.drift,
        source: opts.device === 'karoo' ? 'karoo' : 'phone', hr: opts.hr, power: opts.power,
        ...(coordinator && { regroup: { coordinator, riderIndex: i } }),
      }, random);
      const dropouts = [...opts.dropouts];
      if (opts.randomDropouts) {
        for (let d = 0; (d += 600 + random() * 3500) < end;) {
          const start = d;
          d += 150 + random() * 800;
          dropouts.push({ start, end: d });
        }
      }
      const finalEndsAt = await ride({ ...device, motion, client, event, scale: opts.scale, dropouts, signal: abort.signal, log });
      if (opts.afterEndProbe && !abort.signal.aborted) {
        await probeAfterEnd({
          client,
          eventId: event.id,
          bearer: device.bearer,
          endsAt: finalEndsAt,
          report: () => motion.sample(0, Date.now()),
          signal: abort.signal,
          log,
        });
      }
    } finally {
      if (opts.leave) await client.request(API.riderMe(event.id), 'DELETE', undefined, joined.riderToken);
    }
  }
  const sessions = Array.from({ length: opts.count }, (_, i) => runRider(i));
  try {
    await Promise.all(sessions);
  } finally {
    stop();
    await Promise.allSettled(sessions);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

main(process.argv.slice(2)).catch(e => {
  const safe = e instanceof RequestError || (e?.constructor === Error && /^[\u3400-\u9fff-]/u.test(e.message));
  console.error(safe ? e.message : '執行失敗，請檢查參數、測試伺服器與活動路線。');
  process.exitCode = 1;
});
