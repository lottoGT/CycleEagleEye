import { parseEnv } from 'node:util';
import { readFileSync, mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  API,
  positionAtDistance,
  type Route,
  type RideEvent,
  type EventLinks,
  type SupportInvite,
  type SupportJoinResponse,
  type JoinEventResponse,
} from '@cgel/shared';
import { createApiClient } from '../demo-ride.js';

export const base = 'http://127.0.0.1:3931';
export function launch(envFile: string) {
  const passcode = randomUUID();
  const keys = parseEnv(
    readFileSync(envFile, 'utf8')
      .split('\n')
      .filter((l) => /^TDX_CLIENT_(ID|SECRET)=/.test(l))
      .join('\n'),
  );
  const dir = mkdtempSync(join(tmpdir(), 'v31-'));
  const proc = spawn(
    process.execPath,
    ['--require', './scripts/tutorial-capture/v31-ports.cjs', '--import', 'tsx', 'apps/server/src/index.ts'],
    {
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: tmpdir(),
        DATA_DIR: dir,
        CGEL_ENV_FILE: join(dir, 'unused'),
        ADMIN_PASSCODE: passcode,
        PORT: '3931',
        HOST: '127.0.0.1',
        BROUTER_AUTO_START: '0',
        BROUTER_URL: 'http://127.0.0.1:3939',
        RECAP_VIDEO_ENABLED: '1',
        TDX_CLIENT_ID: keys.TDX_CLIENT_ID,
        TDX_CLIENT_SECRET: keys.TDX_CLIENT_SECRET,
      },
    },
  );
  process.once('exit', () => {
    if (proc.exitCode === null) proc.kill();
  });
  return { proc, passcode, dir, tdx: Boolean(keys.TDX_CLIENT_ID && keys.TDX_CLIENT_SECRET) };
}

export async function demo(passcode: string, recap = false) {
  const host = createApiClient(base),
    guest = createApiClient(base);
  const post = { method: 'POST' };
  await host.request(API.login, { ...post, json: { passcode } });
  const points: Route['points'] = JSON.parse(
    readFileSync('packages/shared/src/fixtures/suhua-route.json', 'utf8'),
  ).points;
  const form = new FormData();
  form.set(
    'file',
    new File(
      [
        '<gpx version="1.1" creator="CycleEagleEye"><trk><trkseg>' +
          points
            .filter((p) => p.distM < (recap ? 5300 : 68000))
            .map((p) => `<trkpt lat="${p.lat}" lon="${p.lng}"><ele>${p.eleM}</ele></trkpt>`)
            .join('') +
          '</trkseg></trk></gpx>',
      ],
      'ride.gpx',
      { type: 'application/gpx+xml' },
    ),
  );
  form.set('name', '蘇花山海線');
  const route = await host.request<Route>(API.importRoute, { ...post, body: form });
  const now = Date.now();
  const { id } = await host.request<RideEvent>(API.events, {
    ...post,
    json: {
      title: '山海晨騎｜示範',
      description: '一起看海',
      meetingPoint: '蘇澳',
      rules: ['戴好安全帽'],
      startsAt: now - 1200000,
      endsAt: now + 10800000,
      routeId: route.id,
      region: 'TW',
      privacyEndpointM: recap ? 0 : 300,
    },
  });
  const { riderInviteToken, spectatorToken } = await host.request<EventLinks>(API.eventLinks(id));
  const riders = await Promise.all(
    ['小光', '小芳', '阿傑', '阿明', '阿凱'].map((name) =>
      guest.request<JoinEventResponse>(API.joinEvent(id), {
        ...post,
        json: { inviteToken: riderInviteToken, name, sharePower: true, acceptedRules: true, weightKg: 65 },
      }),
    ),
  );
  const { inviteToken } = await host.request<SupportInvite>(API.supportVehicles(id), {
    ...post,
    json: { name: '補給車 A' },
  });
  const { supportToken } = await guest.request<SupportJoinResponse>(API.supportJoin, {
    ...post,
    json: { inviteToken },
  });
  await guest.request(API.supportSharing, { ...post, bearer: supportToken, json: { sharing: true } });
  const chat = API.eventChat(id);
  const reply = (text: string) => guest.request(chat, { ...post, bearer: riders[0]!.riderToken, json: { text } });
  await host.request(chat, { ...post, json: { text: '山路慢行，注意安全！' } });
  await guest.request(chat, { ...post, bearer: supportToken, json: { text: '前方有水和香蕉' } });
  await reply('收到，爬坡中！');
  await guest.request(chat + '?t=' + spectatorToken, {
    ...post,
    json: { text: '大家加油！', nickname: '阿嬤', clientId: randomUUID() },
  });
  let dist = 4800;
  const send = async (ts: number, d: number) => {
    const { lat, lng, headingDeg } = positionAtDistance(route.points, d - 175);
    await guest.request(API.supportPosition, {
      ...post,
      bearer: supportToken,
      json: { ts, lat, lng, headingDeg, speedMps: 6 },
    });
    await Promise.all(
      riders.map(({ riderToken }, i) => {
        const { lat, lng, headingDeg, eleM } = positionAtDistance(route.points, d - [0, 70, 370, 645, 980][i]!);
        return guest.request(API.telemetry(id), {
          ...post,
          bearer: riderToken,
          json: {
            reports: [
              {
                ts,
                lat,
                lng,
                headingDeg,
                eleM,
                speedMps: 6,
                source: 'karoo',
                powerW: i < 4 ? 235 - i * 9 + Math.round(Math.sin(d / 30) * 12) : undefined,
              },
            ],
          },
        });
      }),
    );
  };
  // Seed a separate short ride with real route geometry for the two public recap jobs.
  if (recap) {
    for (const [i, rider] of riders.entries()) {
      for (let batch = 0; batch < 4; batch++) {
        const reports = Array.from({ length: 50 }, (_, n) => {
          const step = batch * 50 + n;
          const d = step * (24 - i * 0.18) + i * 15 * Math.sin(step / 14);
          const { lat, lng, headingDeg, eleM } = positionAtDistance(route.points, d);
          return {
            ts: now - (200 - step) * 4000,
            lat,
            lng,
            headingDeg,
            eleM,
            source: 'karoo',
            speedMps: 6 - i * 0.045,
            powerW: 210 + i * 5 + Math.round(20 * Math.sin(step / 9)),
          };
        });
        await guest.request(API.telemetry(id), { ...post, bearer: rider.riderToken, json: { reports } });
      }
    }
  }
  await send(Date.now(), dist);
  const timer = setInterval(() => {
    dist += 6;
    void send(Date.now(), dist).catch(() => clearInterval(timer));
  }, 1000);
  return {
    watch: base + '/watch/' + spectatorToken + '?capture=eox',
    join: base + '/join/' + riderInviteToken,
    support: base + '/support#' + inviteToken,
    reply,
    host,
    id,
    route,
    stop: () => clearInterval(timer),
    jump: (d: number) => {
      dist = d;
    },
    distance: () => dist,
    finish: async () => {
      clearInterval(timer);
      await wait(1100);
      await host.request(API.eventFinish(id), post);
    },
    render: (template: 'cute' | 'map3d') =>
      host.request(API.eventRecapVideos(id), { ...post, json: { template, riderId: null } }),
  };
}
