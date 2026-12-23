import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { API } from '@cgel/shared';
import type { EventLinks, JoinEventResponse, RideEvent, Route, SupportInvite, TrackerInfoResponse } from '@cgel/shared';
import { launchChrome, navigate, openPage } from './cdp.js';
import { createApiClient } from '../demo-ride.js';

const SERVER_PORT = 3923;
const CHROME_PORT = 3924;
const base = `http://127.0.0.1:${SERVER_PORT}`;
const dir = resolve(process.argv[2]!);
const work = join(dir, 'work');
const assets = join(dir, 'assets');
mkdirSync(work, { recursive: true });
mkdirSync(assets, { recursive: true });

const temp = mkdtempSync(join(tmpdir(), 'v5-'));
const fakeKarooApk = join(temp, 'cgel-karoo.apk');
writeFileSync(fakeKarooApk, 'demo');
const passcode = randomUUID().slice(0, 12);

const garminOnly = process.argv[3] === '--garmin-only';
const storeUrl = process.env.GARMIN_STORE_URL ?? 'https://apps.garmin.com/apps/80d5a6ce-d0db-4717-91ff-a83e821d4b70';
const keys = !garminOnly && process.argv[3]
  ? parseEnv(
      readFileSync(process.argv[3], 'utf8')
        .split('\n')
        .filter((l) => /^TDX_CLIENT_(ID|SECRET)=/.test(l))
        .join('\n'),
    )
  : {};

const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
  stdio: 'ignore',
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: tmpdir(),
    DATA_DIR: temp,
    CGEL_ENV_FILE: join(temp, 'unused'),
    ADMIN_PASSCODE: passcode,
    PORT: String(SERVER_PORT),
    HOST: '127.0.0.1',
    KAROO_APK_PATH: fakeKarooApk,
    GARMIN_STORE_URL: storeUrl,
    BROUTER_AUTO_START: '0',
    BROUTER_URL: 'http://127.0.0.1:3939',
    TDX_CLIENT_ID: keys.TDX_CLIENT_ID,
    TDX_CLIENT_SECRET: keys.TDX_CLIENT_SECRET,
  },
});
const children = [server];

function simulate(kind: 'rider' | 'support', args: string[]) {
  const child = spawn(process.execPath, ['--import', 'tsx', `scripts/fake-${kind}/index.ts`, ...args], {
    stdio: 'ignore',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ADMIN_PASSCODE: passcode },
  });
  children.push(child);
}

const stop = () => children.forEach((child) => child.kill());
process.once('exit', stop);

// Prepare static Karoo/Garmin simulator renders into assets/ (cropped cleanly, no real device connection).
function prepareDeviceAssets() {
  // Garmin is composed separately from the zoom dashboard, never restore legacy screens.
  const karooDashSrc = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261222-01/zoom-b-z2-to-z4.png';
  const karooMapSrc = '/Volumes/AI-SSD/God-eye-rider/教學影片/V1-v3.3-Karoo實機/assets/karoo-map.mp4';
  if (existsSync(karooMapSrc)) copyFileSync(karooMapSrc, join(assets, 'karoo-map.mp4'));
  if (existsSync(karooDashSrc)) {
    copyFileSync(karooDashSrc, join(assets, 'karoo-dash.png'));
    console.log('prepared karoo-dash.png');
  }
  const karooPairSrc = '/Volumes/AI-SSD/God-eye-rider/Karoo配對圖解/karoo-unpaired.png';
  if (existsSync(karooPairSrc)) {
    copyFileSync(karooPairSrc, join(assets, 'karoo-pair-sim.png'));
    console.log('prepared karoo-pair-sim.png');
  }
}

if (!garminOnly) prepareDeviceAssets();

const chrome = await launchChrome({ port: CHROME_PORT });
capture: try {
  const page = await openPage(chrome.port, {
    width: 412,
    height: 860,
    deviceScaleFactor: 2,
    mobile: true,
  });

  // Never write to the real clipboard or open native share sheet during capture.
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
      Object.defineProperty(navigator, 'share', { value: undefined });
    `,
  });

  await page.send('Fetch.enable', {
    patterns: [
      { urlPattern: '*strava.com/*' },
      { urlPattern: '*googleapis.com/*' },
      { urlPattern: '*apps.garmin.com/*' },
      { urlPattern: `${base}/api/events/*/tracker*` },
    ],
  });

  let realTrackerId = '';
  let lastPingAtOverride: number | null = null;

  page.on('Fetch.requestPaused', async ({ requestId, request }) => {
    if (!request.url.startsWith(base)) {
      return void page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    }
    // Intercept /tracker to mask real trackerId and serverUrl with fake demo values
    try {
      const resp = await fetch(request.url, { headers: request.headers as Record<string, string> });
      const data = (await resp.json()) as TrackerInfoResponse;
      if (data.trackerId) realTrackerId = data.trackerId;
      const masked: TrackerInfoResponse = {
        ...data,
        trackerId: 'demo-884120',
        serverUrl: 'https://demo-mac.example.ts.net/api/traccar',
        setupUrl: 'https://demo-mac.example.ts.net/api/traccar?id=demo-884120',
        lastPingAt: lastPingAtOverride ?? data.lastPingAt,
      };
      void page.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(masked)).toString('base64'),
      });
    } catch {
      void page.send('Fetch.continueRequest', { requestId });
    }
  });

  const go = async (path: string) => {
    await navigate(page, base + path.replace(/(#.*)?$/, '?capture=eox$&'));
    await sleep(950);
  };
  const q = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
  const wait = (s: string, ms = 12000) => page.waitFor(q(s), ms);
  const click = async (s: string, i = 0) => {
    await page.clickSelector(s, i);
    await sleep(320);
  };
  const box = (s: string) =>
    page.evaluate<number[]>(
      `(()=>{const el=${q(s)};if(!el)return [];const {x,y,width,height}=el.getBoundingClientRect();return [x,y,width,height]})()`,
    );
  const snap = async (name: string, s?: string, scroll = false) => {
    if (garminOnly && !name.startsWith('garmin-')) return;
    if (s) {
      await wait(s);
      if (scroll) {
        await page.evaluate(`${q(s)}.scrollIntoView({block:"center"})`);
        await sleep(250);
      }
    }
    await sleep(420);
    if (name.startsWith('garmin-')) {
      await page.evaluate(`
        document.querySelector('.rd-garmin-setup-code').textContent = 'https://demo.example#482915';
        document.querySelectorAll('.rd-garmin-manual-url').forEach(el => el.textContent = 'https://demo.example');
        document.querySelectorAll('.tg-code').forEach(el => el.textContent = '482915');
      `);
    }
    await page.screenshot(join(assets, `${name}.png`));
    const rect = s ? await box(s) : [];
    writeFileSync(join(work, `${name}.json`), JSON.stringify(rect));
    console.log(name, rect.map(Math.round));
  };

  await sleep(2200);
  if (server.exitCode !== null) throw Error('test server failed to start');

  const host = createApiClient(base);
  const guest = createApiClient(base);
  const post = { method: 'POST' };
  await host.request(API.login, { ...post, json: { passcode } });

  // Import demo route (大稻埕河濱)
  const body = new FormData();
  const track = readFileSync('scripts/demo/dadaocheng-tamsui.gpx', 'utf8')
    .match(/<trkpt .*?<\/trkpt>/g)!
    .slice(0, 78);
  body.set(
    'file',
    new File(
      ['<gpx version="1.1" creator="CycleEagleEye"><trk><trkseg>' + track.join('') + '</trkseg></trk></gpx>'],
      'ride.gpx',
      { type: 'application/gpx+xml' },
    ),
  );
  body.set('name', '大稻埕河濱');
  const route = await host.request<Route>(API.importRoute, { ...post, body });

  // 1) Pre-ride event (starts in 45 min) for S02, S04, S06, S08, S09-green-check
  const preEvent = await host.request<RideEvent>(API.events, {
    ...post,
    json: {
      title: '河濱晨騎｜示範',
      description: '大稻埕碼頭出發，輕鬆看河景',
      meetingPoint: '大稻埕碼頭',
      rules: ['配戴安全帽並遵守交通號誌', '保持車距，注意河濱行人'],
      startsAt: Date.now() + 45 * 60 * 1000,
      endsAt: Date.now() + 3 * 60 * 60 * 1000,
      routeId: route.id,
      region: 'TW',
      privacyEndpointM: 500,
    },
  });
  const preLinks = await host.request<EventLinks>(API.eventLinks(preEvent.id));

  // --- S02: /join/:token -> JoinHomePrivacy ---
  await go(`/join/${preLinks.riderInviteToken}`);
  await wait('[aria-label="名字"]');
  await snap('join-top', '[aria-label="名字"]');

  await click('[aria-label="名字"]');
  await page.typeText('小光', 60);
  await click('[aria-label="取回密碼"]');
  await page.typeText('ride2026', 45);
  await sleep(250);
  await snap('join-name', '.rd-pw-row', true);

  await page.evaluate(`
    const secs = [...document.querySelectorAll('.rd-section')];
    const s = secs.find(e => e.textContent?.includes('數據公開設定'));
    if (s) s.scrollIntoView({ block: 'center' });
  `);
  await sleep(300);
  await snap('join-share', '.rd-switch-row');

  await page.evaluate(`
    const el = document.querySelector('.rd-agree');
    if (el) el.scrollIntoView({ block: 'center' });
  `);
  await sleep(300);
  await click('.rd-agree input[type="checkbox"]');
  await sleep(200);
  await snap('join-agree', 'button[type="submit"]');

  await click('button[type="submit"]');
  await wait('.rd-center-methods', 15000);
  await sleep(500);
  await snap('privacy-intro', '.rd-center-methods');

  // Click 「輸入座標」 (index 2) to place 500 m privacy circle on public landmark 大稻埕碼頭
  await click('.rd-center-methods button', 2);
  await wait('.rd-center-query input');
  await click('.rd-center-query input');
  await page.typeText('25.0568, 121.5082', 35);
  await click('.rd-center-query button[type="submit"]');
  await sleep(2200);
  // Change label to public landmark 大稻埕碼頭 (never a real home address)
  await page.evaluate(`
    const inp = document.querySelector('.rd-privacy-form input[type="text"], .rd-privacy-form input:not([type])');
    if (inp) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '大稻埕碼頭');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `);
  await sleep(400);
  await snap('privacy-map', '.rd-privacy-modal-foot button:last-child');

  // Save privacy zone -> return to JoinHomePrivacy showing saved landmark + 完成加入
  await click('.rd-privacy-modal-foot button:last-child');
  await wait('.rd-privacy-item', 10000);
  await sleep(450);
  await snap('privacy-done', '.rd-big', true);

  // Click 完成加入 -> Joined page
  await click('.rd-big');
  await wait('.tg-device', 10000);
  await sleep(500);

  // Helper to mask the pairing code to fake value 482915 in DOM
  const maskPairingCode = async () => {
    await page.evaluate(`
      document.querySelectorAll('.rd-pair-code, .tg-code').forEach(el => {
        el.textContent = '482915';
      });
    `);
  };

  // --- S04: KarooGuide ---
  // Radio options order: 0 = traccar, 1 = karoo, 2 = garmin
  await click('.tg-device-opt', 1);
  await wait('.rd-karoo-install summary', 10000);
  await maskPairingCode();
  await click('.rd-karoo-install summary');
  await sleep(350);
  await maskPairingCode();
  await snap('karoo-install', '.rd-karoo-install-body button', true);

  // Scroll to route share button ("路線分享到 Hammerhead")
  await page.evaluate(`
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('路線分享到 Hammerhead'));
    if (btn) {
      btn.setAttribute('data-v5-route', '1');
      btn.scrollIntoView({ block: 'center' });
    }
  `);
  await sleep(350);
  await snap('karoo-route', '[data-v5-route="1"]');

  // --- S06: GarminGuide ---
  await page.evaluate('window.scrollTo(0, 0)');
  await sleep(250);
  await click('.tg-device-opt', 2);
  await wait('.rd-karoo-install summary', 10000);
  await click('.rd-karoo-install summary');
  await sleep(350);
  await maskPairingCode();
  const href = await page.evaluate<string>(`${q('.rd-karoo-install-body a')}.href`);
  if (href !== storeUrl) throw Error('Unexpected Garmin store link');
  await snap('garmin-install', '.rd-karoo-install-body a', true);

  await page.evaluate(`
    const code = document.querySelector('.rd-garmin-setup-row');
    if (code) code.scrollIntoView({ block: 'center' });
  `);
  await sleep(350);
  await maskPairingCode();
  await snap('garmin-pair', '.rd-garmin-setup-row');

  if (garminOnly) break capture;

  // --- S08: TraccarGuidePage (/ride/:eventId/traccar) ---
  await go(`/ride/${preEvent.id}/traccar`);
  await wait('.tg-launch', 12000);
  await sleep(500);
  await snap('traccar-top', '.tg-launch');

  await page.evaluate(`
    const help = document.querySelector('.tg-help');
    if (help) help.scrollIntoView({ block: 'center' });
  `);
  await sleep(400);
  await snap('traccar-steps', '.tg-help summary');

  // --- S09 part 1: Traccar ping_ok green check ---
  if (realTrackerId) {
    await fetch(
      `${base}${API.traccar}?${new URLSearchParams({
        id: realTrackerId,
        lat: '25.0568',
        lon: '121.5082',
      })}`,
    );
  }
  lastPingAtOverride = Date.now() - 2000;
  await go(`/ride/${preEvent.id}/traccar`);
  await wait('.tg-receipt[data-state="ok"]', 12000);
  await page.evaluate(`
    const rec = document.querySelector('.tg-receipt[data-state="ok"]');
    if (rec) rec.scrollIntoView({ block: 'center' });
  `);
  await sleep(400);
  await snap('traccar-ok', '.tg-receipt[data-state="ok"]');

  await page.evaluate(`
    const done = document.querySelector('.tg-done button');
    if (done) done.scrollIntoView({ block: 'end' });
  `);
  await sleep(300);
  await snap('traccar-done', '.tg-done button');

  // --- S09 part 2: Live RidePage (map with teammates + support van + 4-color chat + speed > 3 km/h lock) ---
  const liveEvent = await host.request<RideEvent>(API.events, {
    ...post,
    json: {
      title: '河濱晨騎｜示範',
      description: '一起看河景',
      meetingPoint: '大稻埕碼頭',
      rules: ['配戴安全帽'],
      startsAt: Date.now() - 120_000,
      endsAt: Date.now() + 7_200_000,
      routeId: route.id,
      region: 'TW',
      privacyEndpointM: 0,
    },
  });
  const liveLinks = await host.request<EventLinks>(API.eventLinks(liveEvent.id));

  // Add support vehicle
  const van = await host.request<SupportInvite>(API.supportVehicles(liveEvent.id), {
    ...post,
    json: { name: '補給車 A' },
  });

  // Join 小光 on liveEvent
  const xiaoguang = await guest.request<JoinEventResponse>(API.joinEvent(liveEvent.id), {
    ...post,
    json: {
      inviteToken: liveLinks.riderInviteToken,
      name: '小光',
      acceptedRules: true,
      shareHeartRate: true,
      sharePower: true,
      weightKg: 65,
    },
  });

  // Spawn fake riders & fake support van
  simulate('rider', [
    '--invite',
    `${base}/join/${liveLinks.riderInviteToken}`,
    '--name',
    '小風',
    '--count',
    '3',
    '--seed',
    '46',
    '--speed-spread',
    '0.55',
    '--time-scale',
    '1.3',
    '--no-stops',
  ]);
  simulate('support', [
    '--invite',
    `${base}/support#${van.inviteToken}`,
    '--role',
    'front',
    '--seed',
    '16',
    '--report-sec',
    '2',
    '--poll-sec',
    '3',
  ]);

  // Activate support van sharing on /support page so it appears on riders' map
  await sleep(2400);
  await go(`/support#${van.inviteToken}`);
  await wait('.sv-action', 12000);
  await click('.sv-action');
  await wait('.sv-sharing', 10000);

  // Send 4-role chat messages: Host, Support van, Rider, Spectator
  const chatPath = API.eventChat(liveEvent.id);
  await host.request(chatPath, { ...post, json: { text: '河濱慢行，注意安全！' } });
  // Support van message via support UI
  await click('.sv-tabs button', 1);
  await wait('.ch-input', 8000);
  await click('.ch-input');
  await page.typeText('前面超商等大家！', 40);
  await click('.ch-send-btn');
  await sleep(600);
  await guest.request(chatPath, { ...post, bearer: xiaoguang.riderToken, json: { text: '收到，出發囉！' } });
  await guest.request(`${chatPath}?t=${liveLinks.spectatorToken}`, {
    ...post,
    json: { text: '大家加油！', nickname: '阿嬤', clientId: randomUUID() },
  });

  // Send live telemetry for 小光 at 28.5 km/h along route so speed > 3 km/h locks chat typing
  const pt = route.points[Math.min(18, route.points.length - 1)]!;
  const sendXiaoguangTelemetry = () =>
    guest.request(API.telemetry(liveEvent.id), {
      ...post,
      bearer: xiaoguang.riderToken,
      json: {
        reports: [
          {
            ts: Date.now(),
            lat: pt.lat,
            lng: pt.lng,
            eleM: pt.eleM ?? 10,
            speedMps: 28.5 / 3.6,
            hrBpm: 152,
            powerW: 215,
            cadenceRpm: 86,
            source: 'phone',
          },
        ],
      },
    });
  await sendXiaoguangTelemetry();

  // Seed localStorage for 小光 on liveEvent and open /ride/:liveEventId
  const storedLive = {
    version: 1,
    eventId: liveEvent.id,
    inviteToken: liveLinks.riderInviteToken,
    ...xiaoguang,
    event: liveEvent,
    savedAt: Date.now(),
    hasRecoveryPassword: true,
    privacyStep: 'done',
  };
  await page.evaluate(
    `localStorage.setItem("cgel.rider.${liveEvent.id}", ${JSON.stringify(JSON.stringify(storedLive))});
     localStorage.setItem("cgel.device.${liveEvent.id}", "traccar");`,
  );
  await go(`/ride/${liveEvent.id}`);
  await sleep(3600);

  // Refresh 小光 telemetry right before snapping so speedKph stays fresh
  await sendXiaoguangTelemetry();
  await sleep(1600);

  // Snap RidePage with map + riders + support van + 4-color chat + quick buttons
  await snap('ride-chat', '.rd-chat');

  // Collapse chat to show more of the map with riders + support van clearly
  await click('.rd-chat-toggle');
  await sleep(900);
  await snap('ride-map', '.rd-quick-bar');
} finally {
  const closed = children.map((proc) =>
    proc.exitCode !== null || proc.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((done) => proc.once('exit', () => done())),
  );
  stop();
  try {
    await chrome.close().catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOTEMPTY') throw err;
    });
  } finally {
    await Promise.all(closed);
    for (const folder of [temp, chrome.userDataDir]) {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
