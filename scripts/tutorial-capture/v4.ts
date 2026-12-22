import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { API } from '@cgel/shared';
import { launchChrome, navigate, openPage, ScreencastRecorder, encodeFrames } from './cdp.js';
import { base, demo } from './v31-demo.js';

const dir = resolve(process.argv[2]!);
const work = join(dir, 'work');
const assets = join(dir, 'assets');
const mode = process.argv[3];
const temp = mkdtempSync(join(tmpdir(), 'v4-'));
const passcode = randomUUID().slice(0, 12);
const keys =
  (mode === 'preview' || mode === 'layers' || mode === 'alerts') && process.argv[4]
    ? parseEnv(
        readFileSync(process.argv[4], 'utf8')
          .split('\n')
          .filter((l) => /^TDX_CLIENT_(ID|SECRET)=/.test(l))
          .join('\n'),
      )
    : {};
const router = spawn(
  '/opt/homebrew/opt/openjdk@21/bin/java',
  [
    '-Xmx512m',
    '-cp',
    'brouter.jar',
    'btools.server.RouteServer',
    'segments4',
    'profiles2',
    'customprofiles',
    '3939',
    '2',
    '127.0.0.1',
  ],
  { cwd: join(work, 'router'), stdio: 'ignore' },
);
const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
  stdio: 'ignore',
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: tmpdir(),
    DATA_DIR: temp,
    CGEL_ENV_FILE: join(temp, 'unused'),
    ADMIN_PASSCODE: passcode,
    PORT: '3931',
    HOST: '127.0.0.1',
    BROUTER_AUTO_START: '0',
    BROUTER_URL: 'http://127.0.0.1:3939',
    STRAVA_CLIENT_ID: 'demo',
    STRAVA_CLIENT_SECRET: 'demo',
    RECAP_VIDEO_ENABLED: '0',
    ...keys,
  },
});
const stop = () => {
  server.kill();
  router.kill();
};
process.once('exit', stop);
const chrome = await launchChrome({ port: 3932 });
let ride: Awaited<ReturnType<typeof demo>> | undefined;
try {
  const page = await openPage(chrome.port, {
    width: 1280,
    height: 880,
    deviceScaleFactor: mode === 'preview' ? 1.5 : 2,
  });
  let funnel = true;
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
      server: { version: '0.1.0', commit: null, mode: 'desktop', port: 3931, startedAt: Date.now() },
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
    await navigate(page, base + path + '?capture=eox');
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
  await sleep(2200);
  if (server.exitCode !== null || router.exitCode !== null) throw Error('isolated service failed');
  await go('/host');
  await wait('input[type=password]');
  if (mode === 'draw') await snap('login', '.host-login');
  await click('input[type=password]');
  if (mode === 'host') await typing('password', passcode);
  else await page.typeText(passcode, 55);
  if (mode === 'draw') await snap('password', '.host-login button[type=submit]');
  await page.pressEnter();
  await wait('.setup-strip');
  await sleep(450);
  if (mode === 'draw') {
    await snap('status', '.setup-strip-chips');
    funnel = false;
    await go('/host/events');
    await snap('closed', '.setup-strip-chips');
    funnel = true;
    await go('/host/events');
    await snap('nav', 'a[href="/routes"]');
    await click('a[href="/routes"]');
    await wait('.rp-list,main button');
    await snap('routes', '.rp-list-actions');
    await page.send('Browser.grantPermissions', { permissions: ['geolocation'], origin: base });
    await page.send('Emulation.setGeolocationOverride', { latitude: 24.997, longitude: 121.545, accuracy: 10 });
    await page.evaluate(
      '[...document.querySelectorAll("button")].find(e=>e.textContent.includes("新增路線")).click()',
    );
    await wait('.leaflet-container');
    await click('[title="定位到目前位置"]');
    await sleep(2600);
    await snap('map', '.leaflet-container');
    for (const [i, [x, y]] of [
      [265, 185],
      [360, 470],
      [345, 660],
      [615, 683],
    ].entries()) {
      await page.clickAt(x!, y!);
      for (const type of ['mousePressed', 'mouseReleased'])
        await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 2 });
      await sleep(1250);
      await snap('point' + i, '.rp-stats');
      console.log(await page.evaluate(q('.rp-stats') + '.innerText'));
    }
    await click('.rp-save-row button');
    await snap('save', 'dialog[open]');
    await page.evaluate('document.querySelector("dialog input").select()');
    await page.typeText('河畔晨騎');
    await snap('named', 'dialog[open]');
    await page.pressEnter();
    await sleep(900);
    await snap('saved', '.rp-side-head');
  }
  if (mode === 'host' || mode === 'preview' || mode === 'layers' || mode === 'alerts') {
    ride = await demo(passcode);
    const detail = '/host/events/' + ride.id;
    if (mode === 'host') {
      await snap('newEvent', '.host-page-header button');
      await click('.host-page-header button');
      const title = 'input[placeholder*="北宜"]',
        meeting = 'input[placeholder*="捷運站"]';
      await wait(title);
      await click(title);
      await typing('title', '週六晨騎示範團');
      await snap('title', title);
      await click(meeting);
      await page.typeText('蘇澳車站前廣場');
      const date = new Date();
      date.setDate(date.getDate() + ((6 - date.getDay() + 7) % 7 || 7));
      const day = date.toLocaleDateString('sv-SE');
      await page.evaluate(`document.querySelectorAll('input[type=datetime-local]').forEach((e,i)=>{
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'${day}T'+(i?'11':'06')+':30');e.dispatchEvent(new Event('input',{bubbles:true}))})`);
      await snap('time', '.host-field-row', true);
      await snap('limit', 'input[type=number]', true);
      const routeSelect = 'select:has(option[value="' + ride.route.id + '"])';
      await wait(routeSelect);
      await page.evaluate(
        `(()=>{const e=${q(routeSelect)};e.value='${ride.route.id}';e.dispatchEvent(new Event('change',{bubbles:true}))})()`,
      );
      await snap('select', routeSelect, true);
      await click('.host-templates input', 0);
      await click('.host-templates input', 1);
      await click('.host-templates-actions .ui-btn-primary');
      await snap('rules', '.host-rule-list', true);
      await snap('create', 'button[type=submit]', true);
      await click('button[type=submit]');
      await wait('.host-share-reminder');
      await sleep(2700);
      await snap('share', '.host-share-reminder', true);
      await page.screenshot(join(dir, 'v4-share-links.png'));
      await click('.host-link button', 0);
      await snap('copy', '.host-link button');
      await click('.host-link button', 3);
      await snap('qr', '.host-qr-wrap', true);
      await click('.host-link button', 3);
      await snap('van', 'section[aria-label=補給車]', true);
      await go(detail);
      await snap('extend', '.host-page-header .host-inline-actions');
      await click('.host-page-header button', 1);
      await sleep(500);
      await snap('extended', '.host-page-header button');
      await snap('chat', '.host-chat-stack', true);
      await click('.ch-input');
      await typing('post', '前方下坡，請保持車距！');
      await snap('post', '.ch-composer', true);
      await click('.ch-send-btn');
      await sleep(700);
      await snap('moderate', '.host-chat-act-mute', true);
      await ride.finish();
      await go(detail);
      await snap('recap', 'a[href$="/recap"]');
    } else if (mode === 'layers') {
      await go('/routes/' + ride.route.id + '/preview');
      await wait('.ge-play');
      await sleep(28000);
      await click('[aria-label="切換地圖圖層"]');
      await snap('layers', '.md-layers');
    } else if (mode === 'preview') {
      await go('/routes');
      await snap('previewButton', 'a[href$="/preview"]');
      await go('/routes/' + ride.route.id + '/preview');
      await wait('.ge-play');
      await sleep(13500);
      await snap('flight', '.ge-play');
      const recorder = new ScreencastRecorder(page, join(work, 'flight'), { width: 1920, height: 1320 });
      await recorder.start();
      if (await page.evaluate(q('.ge-play') + '.ariaLabel==="播放"')) await click('.ge-play');
      await sleep(10500);
      await encodeFrames(await recorder.stop(), join(assets, 'flight.mp4'));
      await snap('flying');
    } else {
      // A separate restriction example, never offered as a rideable route.
      const controls = JSON.parse(
        readFileSync('apps/server/src/mapdata/roadAlerts/fixedControls.json', 'utf8'),
      );
      const corridor: number[][] = controls.find(
        (c: { id: string }) => c.id === 'fixed-t21-night-closure',
      ).corridorPolyline;
      const body = new FormData();
      body.set('name', '台21線夜間管制範例');
      body.set(
        'file',
        new File(
          [
            '<gpx version="1.1" creator="CycleEagleEye"><trk><trkseg>' +
              corridor.map(([lat, lon]) => `<trkpt lat="${lat}" lon="${lon}"/>`).join('') +
              '</trkseg></trk></gpx>',
          ],
          'control.gpx',
        ),
      );
      const route = await ride.host.request<{ id: string }>(API.importRoute, { method: 'POST', body });
      const tomorrow = new Date(Date.now() + 86400000);
      tomorrow.setHours(19, 0, 0, 0);
      const event = await ride.host.request<{ id: string }>(API.events, {
        method: 'POST',
        json: {
          title: '管制檢查示範',
          meetingPoint: '草坪頭',
          description: '僅示範檢查，請勿騎行',
          rules: [],
          region: 'TW',
          routeId: route.id,
          startsAt: +tomorrow,
          endsAt: +tomorrow + 7200000,
        },
      });
      await go('/host/events/' + event.id);
      await page.waitFor(
        'document.querySelectorAll(".host-alerts-badge.is-danger").length>=2',
        120000,
        'both alerts',
      );
      await snap('alerts', '.host-alerts-head', true);
    }
  }
} finally {
  ride?.stop();
  const closed = [server, router].map((proc) =>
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
