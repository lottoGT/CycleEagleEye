import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { API } from '@cgel/shared';
import { launchChrome, navigate, openPage } from './cdp.js';
import type { RideEvent, EventLinks, SupportInvite, JoinEventResponse, Route } from '@cgel/shared';
import { createApiClient } from '../demo-ride.js';

const base = 'http://127.0.0.1:3921';
const south = process.argv[4] === 'suhua';
const dir = resolve(process.argv[2]!);
const work = join(dir, 'work');
const assets = join(dir, 'assets');
const temp = mkdtempSync(join(tmpdir(), 'v6-'));
const passcode = randomUUID().slice(0, 12);
const keys = process.argv[3]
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
    PORT: '3921',
    HOST: '127.0.0.1',
    OSM_LOCAL_DB: join(work, 'osm', 'taiwan.sqlite'),
    BROUTER_AUTO_START: '0',
    BROUTER_URL: 'http://127.0.0.1:3939',
    TDX_CLIENT_ID: keys.TDX_CLIENT_ID,
    TDX_CLIENT_SECRET: keys.TDX_CLIENT_SECRET,
  },
});
const children = [server];
function simulate(kind: 'rider' | 'support', args: string[]) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/fake-' + kind + '/index.ts', ...args], {
    stdio: 'ignore',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ADMIN_PASSCODE: passcode },
  });
  children.push(child);
}
const stop = () => children.forEach((child) => child.kill());
process.once('exit', stop);
const chrome = await launchChrome({ port: 3922 });
try {
  const page = await openPage(chrome.port, {
    width: 1280,
    height: 880,
    deviceScaleFactor: 2,
  });
  const funnel = true;
  // Never contact the real desktop's Funnel or write the system clipboard.
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}});`,
  });
  await page.send('Fetch.enable', {
    patterns: [
      { urlPattern: base + API.systemStatus + '*' },
      { urlPattern: '*strava.com/*' },
      { urlPattern: '*googleapis.com/*' },
    ],
  });
  page.on('Fetch.requestPaused', ({ requestId, request }) => {
    if (!request.url.startsWith(base))
      return void page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    const status = {
      server: { version: '0.1.0', commit: null, mode: 'desktop', port: 3921, startedAt: Date.now() },
      brouter: 'ok',
      osmLocal: 'missing',
      tailscale: {
        state: 'ok',
        backendState: 'Running',
        funnelAllowed: true,
        funnelOn: funnel,
        publicUrl: funnel ? 'https://demo-mac.example.ts.net' : null,
      },
    };
    void page.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(status)).toString('base64'),
    });
  });
  const go = async (path: string) => {
    await navigate(page, base + path.replace(/(#.*)?$/, '?capture=eox$&'));
    await sleep(850);
  };
  const q = (s: string) => 'document.querySelector(' + JSON.stringify(s) + ')';
  const wait = (s: string) => page.waitFor(q(s), 12000);
  const click = async (s: string, i = 0) => {
    await page.clickSelector(s, i);
    await sleep(300);
  };
  const box = (s: string) =>
    page.evaluate<number[]>(
      `(()=>{const {x,y,width,height}=${q(s)}.getBoundingClientRect();return [x,y,width,height]})()`,
    );
  const snap = async (name: string, s?: string, scroll = false) => {
    if (s) {
      await wait(s);
      if (scroll) await page.evaluate(q(s) + '.scrollIntoView({block:"center"})');
    }
    await sleep(380);
    await page.screenshot(join(assets, name + '.png'));
    const rect = s ? await box(s) : [];
    writeFileSync(join(work, name + '.json'), JSON.stringify(rect));
    console.log(name, rect.map(Math.round));
  };
  // Capture each actual input state, so key timing can follow the voiceover.
  const typing = async (name: string, value: string) => {
    for (const [i, ch] of Array.from(value).entries()) {
      await page.typeText(ch, 70);
      await page.screenshot(join(assets, name + i + '.png'));
    }
  };
  await sleep(2000);
  if (server.exitCode !== null) throw Error('test server failed');
  const host = createApiClient(base),
    guest = createApiClient(base);
  const post = { method: 'POST' };
  await host.request(API.login, { ...post, json: { passcode } });
  const body = new FormData();
  const suhua: Route['points'] = JSON.parse(
    readFileSync('packages/shared/src/fixtures/suhua-route.json', 'utf8'),
  ).points;
  const track = south
    ? suhua
        .filter((p) => p.distM >= 22900 && p.distM < 28600)
        .map((p) => `<trkpt lat="${p.lat}" lon="${p.lng}"><ele>${p.eleM}</ele></trkpt>`)
    : readFileSync('scripts/demo/dadaocheng-tamsui.gpx', 'utf8')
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
  body.set('name', south ? '蘇花南澳' : '大稻埕河濱');
  const route = await host.request<Route>(API.importRoute, { ...post, body });
  const event = await host.request<RideEvent>(API.events, {
    ...post,
    json: {
      title: south ? '南澳晨騎｜示範' : '河濱晨騎｜示範',
      description: '一起看河景',
      meetingPoint: south ? '南澳' : '大稻埕',
      rules: ['戴好安全帽'],
      startsAt: Date.now() - 120000,
      endsAt: Date.now() + 7200000,
      routeId: route.id,
      region: 'TW',
      privacyEndpointM: 0,
    },
  });
  const { id } = event;
  const { riderInviteToken, spectatorToken } = await host.request<EventLinks>(API.eventLinks(id));
  await go('/host');
  await wait('input[type=password]');
  await click('input[type=password]');
  await page.typeText(passcode, 40);
  await page.pressEnter();
  await wait('.setup-strip');
  await go('/host/events/' + id);
  const section = 'section[aria-label=補給車]';
  await wait(section);
  const maskLinks = () =>
    page.evaluate(`new MutationObserver(()=>document.querySelectorAll('.host-link-input').forEach(e=>{
    const path=e.value.includes('/support')?'/support#demo-token':e.value.includes('/join')?'/join/demo':'/watch/demo';
    e.value='https://demo-mac.example.ts.net'+path;
  })).observe(document.body,{childList:true,subtree:true,attributes:true})`);
  await maskLinks();
  await page.evaluate(q(section) + '.scrollIntoView({block:"center"})');
  await sleep(600);
  await snap('empty', section);
  await click('[aria-label=補給車名稱]');
  await typing('name', '補給車 A');
  await snap('add', section + ' button');
  await click(section + ' button');
  await snap('linked', section + ' .host-link', true);
  const [van] = await host.request<SupportInvite[]>(API.supportVehicles(id));
  const invite = van!.inviteToken;
  const rider = await guest.request<JoinEventResponse>(API.joinEvent(id), {
    ...post,
    json: {
      inviteToken: riderInviteToken,
      name: '小光',
      acceptedRules: true,
      sharePower: false,
      weightKg: 65,
    },
  });
  const chat = API.eventChat(id);
  await host.request(chat, { ...post, json: { text: '河濱慢行，注意安全！' } });
  await guest.request(chat, { ...post, bearer: rider.riderToken, json: { text: '收到，出發囉！' } });
  await guest.request(chat + '?t=' + spectatorToken, {
    ...post,
    json: { text: '大家加油！', nickname: '阿嬤', clientId: randomUUID() },
  });
  simulate('rider', [
    '--invite',
    base + '/join/' + riderInviteToken,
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
  // Joining resets web sharing but keeps the Traccar device. Start the transmitter first.
  simulate('support', [
    '--invite',
    base + '/support#' + invite,
    '--role',
    'front',
    '--seed',
    '16',
    '--report-sec',
    '3',
    '--poll-sec',
    '4',
  ]);
  await sleep(2400);
  const viewport = (mobile: boolean) =>
    page.send('Emulation.setDeviceMetricsOverride', {
      width: mobile ? 412 : 1280,
      height: mobile ? 860 : 880,
      deviceScaleFactor: 2,
      mobile,
    });
  await viewport(true);
  await go('/support#' + invite);
  await wait('.sv-action');
  await click('.sv-layers button', 2);
  await sleep(2200);
  await snap('offline', '.sv-setup');
  await click('.sv-setup');
  await snap('setup', '.tg-launch');
  await snap('done', '.tg-done button', true);
  await click('.tg-done button');
  await sleep(1100);
  await click('.sv-layers button', 2);
  await snap('start', '.sv-action');
  await click('.sv-action');
  await wait('.sv-sharing');
  await snap('sharing', '.sv-action');
  await click('.sv-action');
  await snap('stopped', '.sv-action');
  await click('.sv-action');
  await wait('.sv-sharing');
  await snap('map', '.sv-controls');
  for (const [i, n] of ['shop', 'fuel', 'cameras'].entries()) {
    await click('.sv-layers button', i);
    if (i === 0)
      await page
        .waitFor('document.querySelector(".md-poi-marker")', 110000, 'store pins')
        .catch(() => console.warn('POI unavailable'));
    if (i === 2) await wait('.sv-camera').catch(() => console.warn('camera unavailable'));
    await sleep(1000);
    await snap(n, '.sv-layers button:nth-child(' + (i + 1) + ')');
  }
  const tabs = '.sv-tabs button';
  if (await page.evaluate('!!document.querySelector(".sv-camera")')) {
    await page.evaluate(q('.sv-camera') + '.click()');
    await sleep(4500);
    await snap('camera', '.sv-tabs');
    await click(tabs, 2);
  }
  await snap('pull', '.sv-tabs');
  const [, y] = await box('.sv-tabs');
  for (const [type, dy] of [
    ['mousePressed', 0],
    ['mouseMoved', 150],
    ['mouseMoved', 550],
    ['mouseReleased', 550],
  ] as const) {
    await page.send('Input.dispatchMouseEvent', {
      type,
      x: 200,
      y: y! + 10 - dy,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
    });
    await sleep(180);
  }
  await click(tabs, 0);
  if (!(await page.evaluate('!!document.querySelector(".sv-panel")'))) await click(tabs, 0);
  await snap('riders', '.sv-tabs');
  await click(tabs, 1);
  await click('.ch-input');
  await typing('message', '前面超商等大家！');
  await click('.ch-send-btn');
  await sleep(850);
  await snap('chat', '.sv-tabs');
  for (const [i, n] of ['cctv', 'wind', 'traffic'].entries()) {
    await click(tabs, i + 2);
    if (i === 2)
      await page
        .waitFor('document.querySelector(".id-tr-grid")', 240000, 'traffic')
        .catch(() => console.warn('check traffic'));
    await sleep(2300);
    await snap(n, '.sv-tabs');
  }
  const stored = {
    version: 1,
    eventId: id,
    inviteToken: riderInviteToken,
    ...rider,
    event,
    savedAt: Date.now(),
    hasRecoveryPassword: true,
    privacyStep: 'done',
  };
  await page.evaluate(
    'localStorage.setItem("cgel.rider.' + id + '",' + JSON.stringify(JSON.stringify(stored)) + ')',
  );
  await go('/ride/' + id);
  await sleep(3800);
  await snap('phone');
  await viewport(false);
  await go('/host/events/' + id);
  await wait(section + ' .host-link');
  await maskLinks();
  await page.evaluate(q(section) + '.setAttribute("data-demo","true")');
  await snap('online', section + ' .host-link', true);
  await go('/watch/' + spectatorToken);
  await sleep(13500);
  await page.evaluate(
    '[...document.querySelectorAll("button")].find(e=>e.textContent.trim()==="看全部").click()',
  );
  await sleep(4000);
  await snap('watch');
  await sleep(3800);
  await snap('wide');
  await viewport(true);
  await go('/support#' + invite);
  await wait('.sv-action');
  await click('.sv-action');
  await wait('.sv-sharing');
  await sleep(1700);
  await snap('last', '.sv-banner');
  await host.request(API.eventFinish(id), post);
  await sleep(2200);
  await snap('end', '.sv-banner');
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
    for (const folder of [temp, chrome.userDataDir])
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}
