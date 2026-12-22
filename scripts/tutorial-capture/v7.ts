/**
 * V7「完騎紀念影片」實機畫面擷取腳本（完全隔離於 port 3951–3952，不碰正式 3300、17777、.env、data/ 與 V6 的 3920–3949）。
 *
 * 用法：
 *   node --import tsx scripts/tutorial-capture/v7.ts <outputDir>
 *
 * 需先備妥：
 *   - `npm run build`（建置 apps/web/dist）
 *   - `<outputDir>/nb/{photo-coast,photo-bikes,photo-summit}.jpg`（Nano Banana 3 生成之無真人臉風景／單車照）
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  API,
  OSM_PACK_APPROX_DOWNLOAD_MB,
  OSM_PACK_LICENSE_SUMMARY,
  OSM_PACK_LICENSE_URL,
  VIDEO_PACK_APPROX_DOWNLOAD_MB,
  VIDEO_PACK_LICENSE_SUMMARY,
  VIDEO_PACK_LICENSE_URL,
  VIDEO_PACK_VERSION,
  positionAtDistance,
  type EventLinks,
  type HostSettingsResponse,
  type JoinEventResponse,
  type OsmPackStatusResponse,
  type RecapVideoJob,
  type RideEvent,
  type Route,
  type SupportInvite,
  type SupportJoinResponse,
  type VideoPackStatusResponse,
} from '@cgel/shared';
import { createApiClient } from '../demo-ride.js';
import { launchChrome, navigate, openPage, type CdpSession } from './cdp.js';

const SERVER_PORT = 3951;
const CHROME_PORT = 3952;
const BASE_URL = `http://127.0.0.1:${SERVER_PORT}`;

const dir = resolve(process.argv[2]!);
const assets = join(dir, 'assets');
const work = join(dir, 'work');
const nb = join(dir, 'nb');
mkdirSync(assets, { recursive: true });
mkdirSync(work, { recursive: true });

for (const name of ['photo-coast.jpg', 'photo-bikes.jpg', 'photo-summit.jpg']) {
  if (!existsSync(join(nb, name))) {
    throw new Error(`Missing Nano Banana 3 demo photo: ${join(nb, name)}`);
  }
}

const temp = mkdtempSync(join(tmpdir(), 'v7-capture-'));
const passcode = randomUUID().slice(0, 12);

const server = spawn(
  process.execPath,
  ['--require', './scripts/tutorial-capture/v31-ports.cjs', '--import', 'tsx', 'apps/server/src/index.ts'],
  {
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
      BROUTER_AUTO_START: '0',
      BROUTER_URL: 'http://127.0.0.1:3959',
      RECAP_VIDEO_ENABLED: '1',
    },
  },
);

const stopServer = () => {
  if (server.exitCode === null) server.kill();
};
process.once('exit', stopServer);

async function waitForHealth(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error(`Isolated server exited early with code ${server.exitCode}`);
    try {
      const res = await fetch(BASE_URL + API.health);
      if (res.ok) return;
    } catch {
      // starting
    }
    await sleep(250);
  }
  throw new Error('Timed out waiting for isolated server on port ' + SERVER_PORT);
}

interface MockState {
  videoJobs: RecapVideoJob[] | null;
  pickedStorageDir: string | null;
}

function buildSettingsResponse(pickedDir: string | null): HostSettingsResponse {
  const defaultLoc = {
    path: '~/Library/Application Support/CycleEagleEye/recap-videos',
    label: '預設（App 資料夾）',
    exists: true,
    writable: true,
    freeBytes: 128 * 1024 ** 3,
  };
  const externalLoc = {
    path: '/Volumes/CycleSSD/紀念影片',
    label: '外接硬碟 CycleSSD',
    exists: true,
    writable: true,
    freeBytes: 512 * 1024 ** 3,
  };
  const current = pickedDir === externalLoc.path ? externalLoc : defaultLoc;
  return {
    settings: { recapVideoDir: pickedDir },
    current,
    suggestions: [defaultLoc, externalLoc],
  };
}

const DEMO_VIDEO_PACK: VideoPackStatusResponse = {
  mode: 'pack',
  platformSupported: true,
  downloadAvailable: false,
  expectedPackVersion: VIDEO_PACK_VERSION,
  approxDownloadMb: VIDEO_PACK_APPROX_DOWNLOAD_MB,
  licenseSummary: VIDEO_PACK_LICENSE_SUMMARY,
  licenseUrl: VIDEO_PACK_LICENSE_URL,
  installedPackVersion: VIDEO_PACK_VERSION,
  status: {
    state: 'installed',
    packVersion: VIDEO_PACK_VERSION,
    remotionVersion: '4.0.290',
    templateHash: 'demo0000',
    installedBytes: 342 * 1024 * 1024,
  },
};

const DEMO_OSM_PACK: OsmPackStatusResponse = {
  mode: 'pack',
  downloadAvailable: true,
  approxDownloadMb: OSM_PACK_APPROX_DOWNLOAD_MB,
  licenseSummary: OSM_PACK_LICENSE_SUMMARY,
  licenseUrl: OSM_PACK_LICENSE_URL,
  installedDataDate: null,
  dataStale: false,
  status: { state: 'not_installed' },
};

async function setupInterception(page: CdpSession, eventId: string, mock: MockState): Promise<void> {
  await page.send('Fetch.enable', {
    patterns: [
      { urlPattern: BASE_URL + API.systemStatus + '*' },
      { urlPattern: BASE_URL + API.videoPack + '*' },
      { urlPattern: BASE_URL + API.osmPack + '*' },
      { urlPattern: BASE_URL + API.hostSettings + '*' },
      { urlPattern: BASE_URL + API.eventRecapVideos(eventId) + '*' },
      { urlPattern: '*googleapis.com/*' },
    ],
  });

  const fulfillJson = (requestId: string, body: unknown) =>
    void page.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(body)).toString('base64'),
    });

  page.on('Fetch.requestPaused', ({ requestId, request }: { requestId: string; request: { url: string; method: string } }) => {
    const url = request.url;
    if (!url.startsWith(BASE_URL)) {
      return void page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    }
    const pathname = new URL(url).pathname;
    if (pathname === API.systemStatus) {
      return fulfillJson(requestId, {
        server: { version: '0.1.0', commit: null, mode: 'packaged', port: SERVER_PORT, startedAt: Date.now() },
        brouter: 'ok',
        osmLocal: 'missing',
        tailscale: {
          state: 'ok',
          backendState: 'Running',
          funnelAllowed: true,
          funnelOn: true,
          publicUrl: 'https://demo-mac.example.ts.net',
        },
      });
    }
    if (pathname === API.videoPack) return fulfillJson(requestId, DEMO_VIDEO_PACK);
    if (pathname === API.osmPack) return fulfillJson(requestId, DEMO_OSM_PACK);
    if (pathname === API.hostSettings) return fulfillJson(requestId, buildSettingsResponse(mock.pickedStorageDir));
    if (pathname === API.eventRecapVideos(eventId) && request.method === 'GET' && mock.videoJobs !== null) {
      return fulfillJson(requestId, { jobs: mock.videoJobs });
    }
    void page.send('Fetch.continueRequest', { requestId });
  });
}

async function seedDemoRide() {
  const host = createApiClient(BASE_URL);
  const guest = createApiClient(BASE_URL);
  const post = { method: 'POST' };
  await host.request(API.login, { ...post, json: { passcode } });

  const points: Route['points'] = JSON.parse(
    readFileSync('packages/shared/src/fixtures/suhua-route.json', 'utf8'),
  ).points;
  const shortPoints = points.filter((p) => p.distM < 5300);

  const form = new FormData();
  form.set(
    'file',
    new File(
      [
        '<gpx version="1.1" creator="CycleEagleEye"><trk><trkseg>' +
          shortPoints.map((p) => `<trkpt lat="${p.lat}" lon="${p.lng}"><ele>${p.eleM}</ele></trkpt>`).join('') +
          '</trkseg></trk></gpx>',
      ],
      'suhua-demo.gpx',
      { type: 'application/gpx+xml' },
    ),
  );
  form.set('name', '蘇花山海線');
  const route = await host.request<Route>(API.importRoute, { ...post, body: form });

  const now = Date.now();
  const event = await host.request<RideEvent>(API.events, {
    ...post,
    json: {
      title: '週六晨騎示範團',
      description: '一起看海迎晨光',
      meetingPoint: '蘇澳車站前廣場',
      rules: ['戴好安全帽', '下坡保持安全車距'],
      startsAt: now - 35 * 60_000,
      endsAt: now + 3 * 3600_000,
      routeId: route.id,
      region: 'TW',
      privacyEndpointM: 0,
    },
  });

  const { riderInviteToken, spectatorToken } = await host.request<EventLinks>(API.eventLinks(event.id));
  const riderNames = ['小光', '小芳', '阿傑', '阿明', '阿凱'] as const;
  const riders = await Promise.all(
    riderNames.map((name) =>
      guest.request<JoinEventResponse>(API.joinEvent(event.id), {
        ...post,
        json: { inviteToken: riderInviteToken, name, sharePower: true, acceptedRules: true, weightKg: 65 },
      }),
    ),
  );

  // Support van + 4-role chat messages
  const { inviteToken: supportInvite } = await host.request<SupportInvite>(API.supportVehicles(event.id), {
    ...post,
    json: { name: '補給車 A' },
  });
  const { supportToken } = await guest.request<SupportJoinResponse>(API.supportJoin, {
    ...post,
    json: { inviteToken: supportInvite },
  });
  await guest.request(API.supportSharing, { ...post, bearer: supportToken, json: { sharing: true } });

  const chat = API.eventChat(event.id);
  await host.request(chat, { ...post, json: { text: '今天海景超美，大家休息時記得拍幾張照上傳喔！' } });
  await guest.request(chat, { ...post, bearer: supportToken, json: { text: '觀景台已就定位，有冰水和香蕉！' } });
  await guest.request(chat, { ...post, bearer: riders[0]!.riderToken, json: { text: '剛拍完海岸線，已上傳兩張！' } });
  await guest.request(`${chat}?t=${spectatorToken}`, {
    ...post,
    json: { text: '大家加油，期待完騎紀念影片！', nickname: '阿嬤', clientId: randomUUID() },
  });

  // Seed rich telemetry across the 5.3 km Suhua climb for all 5 riders
  for (const [i, rider] of riders.entries()) {
    for (let batch = 0; batch < 4; batch++) {
      const reports = Array.from({ length: 50 }, (_, n) => {
        const step = batch * 50 + n;
        const d = Math.min(5250, step * (26 - i * 0.22) + i * 12 * Math.sin(step / 14));
        const { lat, lng, headingDeg, eleM } = positionAtDistance(route.points, d);
        return {
          ts: now - (200 - step) * 4000,
          lat,
          lng,
          headingDeg,
          eleM,
          source: 'karoo' as const,
          speedMps: 6.2 - i * 0.05,
          powerW: 215 + i * 6 + Math.round(18 * Math.sin(step / 9)),
        };
      });
      await guest.request(API.telemetry(event.id), { ...post, bearer: rider.riderToken, json: { reports } });
    }
  }

  // Upload Nano Banana 3 demo photos (2 by rider 小光 with GPS along route, 1 by host with manual pin)
  const uploadPhoto = async (
    filePath: string,
    fileName: string,
    opts: { bearer?: string; distM: number; caption: string; placement: 'gps' | 'manual' },
  ) => {
    const pos = positionAtDistance(route.points, opts.distM);
    const body = new FormData();
    body.set('image', new File([readFileSync(filePath)], fileName, { type: 'image/jpeg' }));
    body.set(
      'meta',
      JSON.stringify({
        takenAt: now - 12 * 60_000,
        gps: opts.placement === 'gps' ? { lat: pos.lat, lng: pos.lng } : null,
        manual: opts.placement === 'manual' ? { lat: pos.lat, lng: pos.lng } : null,
        caption: opts.caption,
      }),
    );
    const client = opts.bearer ? guest : host;
    return client.request(API.eventRecapPhotos(event.id), {
      method: 'POST',
      bearer: opts.bearer,
      body,
    });
  };

  await uploadPhoto(join(nb, 'photo-coast.jpg'), 'coast-climb.jpg', {
    bearer: riders[0]!.riderToken,
    distM: 1850,
    caption: '蘇花海岸爬坡晨光！',
    placement: 'gps',
  });
  await uploadPhoto(join(nb, 'photo-bikes.jpg'), 'rest-stop.jpg', {
    bearer: riders[0]!.riderToken,
    distM: 3450,
    caption: '觀景台補給休息',
    placement: 'gps',
  });
  await uploadPhoto(join(nb, 'photo-summit.jpg'), 'summit-clouds.jpg', {
    distM: 4600,
    caption: '制高點雲海留念',
    placement: 'manual',
  });

  return { host, guest, route, event, riders, riderInviteToken, spectatorToken };
}

await waitForHealth();
const chrome = await launchChrome({ port: CHROME_PORT });

try {
  const ride = await seedDemoRide();
  const xiaoguang = ride.riders[0]!;
  const mock: MockState = { videoJobs: null, pickedStorageDir: null };

  // ── Desktop session (1280x880 @ 2x) ──
  const desktop = await openPage(chrome.port, { width: 1280, height: 880, deviceScaleFactor: 2 });
  await desktop.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.cgelDesktop = {
        pickFolder: async () => '/Volumes/CycleSSD/紀念影片',
        revealInFinder: async () => true,
      };
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
    `,
  });
  await setupInterception(desktop, ride.event.id, mock);

  const q = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
  const wait = (p: CdpSession, s: string, timeout = 20000) => p.waitFor(q(s), timeout, s);
  const box = (p: CdpSession, s: string) =>
    p.evaluate<number[]>(
      `(() => { const el = ${q(s)}; if (!el) return []; const { x, y, width, height } = el.getBoundingClientRect(); return [x, y, width, height]; })()`,
    );
  const snap = async (p: CdpSession, name: string, s?: string, scroll = false) => {
    if (s) {
      await wait(p, s);
      if (scroll) await p.evaluate(`${q(s)}.scrollIntoView({ block: 'center' })`);
    }
    await sleep(450);
    await p.screenshot(join(assets, `${name}.png`));
    const rect = s ? await box(p, s) : [];
    writeFileSync(join(work, `${name}.json`), JSON.stringify(rect));
    console.log('[v7-capture]', name, rect.map(Math.round));
  };

  // Login as host
  await navigate(desktop, `${BASE_URL}/host?capture=eox`);
  await wait(desktop, 'input[type=password]');
  await desktop.clickSelector('input[type=password]');
  await desktop.typeText(passcode, 30);
  await desktop.pressEnter();
  await wait(desktop, '.setup-strip');
  await sleep(400);

  // ── S03: /host/settings (VideoPack installed, OsmPack ~150 MB, External Drive picker) ──
  await navigate(desktop, `${BASE_URL}/host/settings?capture=eox`);
  await wait(desktop, '[data-video-pack-state="installed"]');
  await wait(desktop, '[data-osm-pack-state="not_installed"]');
  await sleep(500);
  await snap(desktop, 's03-pack', '[data-video-pack-state="installed"]', true);
  await snap(desktop, 's03-osm', '[data-osm-pack-state="not_installed"]', true);
  await snap(desktop, 's03-storage', '.host-settings-form', true);
  // Click "選擇資料夾…" so the desktop bridge fills in /Volumes/CycleSSD/紀念影片
  await desktop.evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent?.includes('選擇資料夾'))?.click()`,
  );
  await sleep(450);
  await snap(desktop, 's03-picked', '.host-settings-input-row');

  // ── S04 (Desktop): Host event detail photo section + LocationPickerModal ──
  await navigate(desktop, `${BASE_URL}/host/events/${ride.event.id}?capture=eox`);
  await wait(desktop, '.rp-photos-grid .rp-photo-card');
  await sleep(600);
  await snap(desktop, 's04-host-photos', '.rp-photos-wrap', true);

  // Open LocationPickerModal via "改位置" to show real map pinning UI (switch to OSM tiles for crisp map background)
  await desktop.evaluate(
    `[...document.querySelectorAll('.rp-photo-actions button')].find((b) => b.textContent?.includes('改位置'))?.click()`,
  );
  await wait(desktop, '.leaflet-container');
  await desktop.evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'OSM')?.click()`,
  );
  await sleep(3500);
  await snap(desktop, 's04-host-picker', '.leaflet-container');
  // Close modal
  await desktop.evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '取消')?.click()`,
  );
  await sleep(300);

  // ── S04 (Mobile 390x844 @ 2x): Rider live page RecapPhotosSection ──
  const mobile = await openPage(chrome.port, { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await mobile.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
      Object.defineProperty(navigator, 'share', { value: async () => {}, configurable: true });
    `,
  });
  await setupInterception(mobile, ride.event.id, mock);

  await mobile.send('Page.bringToFront');
  // Seed rider localStorage on origin first
  await navigate(mobile, `${BASE_URL}/?capture=eox`);
  const storedRider = {
    version: 1,
    eventId: ride.event.id,
    inviteToken: ride.riderInviteToken,
    riderToken: xiaoguang.riderToken,
    pairingCode: xiaoguang.pairingCode,
    rider: xiaoguang.rider,
    event: ride.event,
    savedAt: Date.now(),
    privacyStep: 'done',
  };
  await mobile.evaluate(
    `localStorage.setItem(${JSON.stringify('cgel.rider.' + ride.event.id)}, ${JSON.stringify(JSON.stringify(storedRider))})`,
  );

  await navigate(mobile, `${BASE_URL}/ride/${ride.event.id}?capture=eox`);
  await wait(mobile, '.rp-photos-rider-section .rp-photo-card');
  await sleep(700);
  await mobile.evaluate(`document.querySelector('.rp-photos-rider-section').scrollIntoView({ block: 'start' })`);
  await sleep(500);
  await snap(mobile, 's04-rider-photos', '.rp-photos-rider-section');

  // ── Finish the demo ride so Recap & Video panels unlock ──
  await ride.host.request(API.eventFinish(ride.event.id), { method: 'POST' });
  await sleep(600);

  // ── S05: Host event detail RecapVideoHostPanel (idle + rendering) & Host RecapPage ──
  await desktop.send('Page.bringToFront');
  mock.videoJobs = [];
  await navigate(desktop, `${BASE_URL}/host/events/${ride.event.id}?capture=eox`);
  await wait(desktop, '.rv-host-actions');
  await sleep(500);
  await snap(desktop, 's05-host-panel-idle', '.rv-host-actions', true);

  const nowTs = Date.now();
  const jobCuteRendering: RecapVideoJob = {
    id: 'demo-cute-base',
    eventId: ride.event.id,
    riderId: null,
    template: 'cute',
    status: 'rendering',
    progress: 0.64,
    queuePosition: null,
    mapWait: null,
    error: null,
    createdAt: nowTs - 45_000,
    finishedAt: null,
    downloadUrl: null,
    durationMs: null,
    sizeBytes: null,
  };
  const jobMap3dQueued: RecapVideoJob = {
    id: 'demo-map3d-base',
    eventId: ride.event.id,
    riderId: null,
    template: 'map3d',
    status: 'queued',
    progress: null,
    queuePosition: 1,
    mapWait: null,
    error: null,
    createdAt: nowTs - 30_000,
    finishedAt: null,
    downloadUrl: null,
    durationMs: null,
    sizeBytes: null,
  };
  mock.videoJobs = [jobCuteRendering, jobMap3dQueued];
  await navigate(desktop, `${BASE_URL}/host/events/${ride.event.id}?capture=eox`);
  await wait(desktop, '.rv-host-list .rv-progress-track');
  await sleep(500);
  await snap(desktop, 's05-host-panel-running', '.rv-host-wrap', true);

  // Host recap page (/host/events/:id/recap?capture=eox) with RecapVideoCard open
  await navigate(desktop, `${BASE_URL}/host/events/${ride.event.id}/recap?capture=eox`);
  await wait(desktop, '.rv-trigger', 30000);
  // Wait until replay advances past 0:03 so Cesium camera finishes fly-in to Suhua coastline
  await desktop
    .waitFor(`!/^0:0[0-2]\\b/.test(document.body.innerText.match(/\\d+:\\d+\\s*\\/\\s*\\d+:\\d+/)?.[0] ?? '0:00')`, 20000, 'recap fly-in')
    .catch(() => {});
  await sleep(3000);
  await desktop.clickSelector('.rv-trigger');
  await wait(desktop, '.rv-card .rv-progress-track');
  await sleep(600);
  await snap(desktop, 's05-host-recap-card', '.rv-card');

  // Host recap page for individual rider (?riderId=...)
  mock.videoJobs = [
    {
      ...jobCuteRendering,
      status: 'done',
      progress: 1,
      finishedAt: nowTs - 5000,
      downloadUrl: `${BASE_URL}/api/recap/videos/demo-cute-base.mp4?demo=1`,
      durationMs: 45_000,
      sizeBytes: 18_400_000,
    },
    {
      id: 'demo-map3d-xiaoguang',
      eventId: ride.event.id,
      riderId: xiaoguang.rider.id,
      template: 'map3d',
      status: 'rendering',
      progress: 0.48,
      queuePosition: null,
      mapWait: null,
      error: null,
      createdAt: nowTs - 20_000,
      finishedAt: null,
      downloadUrl: null,
      durationMs: null,
      sizeBytes: null,
    },
  ];
  await navigate(
    desktop,
    `${BASE_URL}/host/events/${ride.event.id}/recap?riderId=${encodeURIComponent(xiaoguang.rider.id)}&capture=eox`,
  );
  await wait(desktop, '.rv-trigger', 30000);
  await desktop
    .waitFor(`!/^0:0[0-2]\\b/.test(document.body.innerText.match(/\\d+:\\d+\\s*\\/\\s*\\d+:\\d+/)?.[0] ?? '0:00')`, 20000, 'personal recap fly-in')
    .catch(() => {});
  await sleep(3000);
  await desktop.clickSelector('.rv-trigger');
  await wait(desktop, '.rv-card');
  await sleep(600);
  await snap(desktop, 's05-host-recap-personal', '.rv-card');

  // ── S07: Rider mobile /ride/:eventId/recap (public done + Make My Photo Edition → Personal done + Share) ──
  const doneCuteBase: RecapVideoJob = {
    id: 'demo-cute-base',
    eventId: ride.event.id,
    riderId: null,
    template: 'cute',
    status: 'done',
    progress: 1,
    queuePosition: null,
    mapWait: null,
    error: null,
    createdAt: nowTs - 120_000,
    finishedAt: nowTs - 60_000,
    downloadUrl: `${BASE_URL}/api/recap/videos/demo-cute-base.mp4?demo=1`,
    durationMs: 45_000,
    sizeBytes: 18_400_000,
  };
  const doneMap3dBase: RecapVideoJob = {
    id: 'demo-map3d-base',
    eventId: ride.event.id,
    riderId: null,
    template: 'map3d',
    status: 'done',
    progress: 1,
    queuePosition: null,
    mapWait: null,
    error: null,
    createdAt: nowTs - 110_000,
    finishedAt: nowTs - 40_000,
    downloadUrl: `${BASE_URL}/api/recap/videos/demo-map3d-base.mp4?demo=1`,
    durationMs: 36_000,
    sizeBytes: 11_200_000,
  };
  const donePersonalPhoto: RecapVideoJob = {
    id: 'demo-cute-xiaoguang',
    eventId: ride.event.id,
    riderId: xiaoguang.rider.id,
    template: 'cute',
    status: 'done',
    progress: 1,
    queuePosition: null,
    mapWait: null,
    error: null,
    createdAt: nowTs - 15_000,
    finishedAt: nowTs - 5_000,
    downloadUrl: `${BASE_URL}/api/recap/videos/demo-cute-xiaoguang.mp4?demo=1`,
    durationMs: 49_000,
    sizeBytes: 20_600_000,
  };

  // State 1: Public edition ready, rider has 2 Nano Banana 3 photos -> "產生我的照片版" CTA
  await mobile.send('Page.bringToFront');
  mock.videoJobs = [doneCuteBase];
  await navigate(mobile, `${BASE_URL}/ride/${ride.event.id}/recap?capture=eox`);
  await wait(mobile, '.rv-trigger', 30000);
  await sleep(6000);
  await mobile.clickSelector('.rv-trigger');
  await wait(mobile, '.rv-sub-block button');
  await sleep(500);
  await snap(mobile, 's07-rider-photo-cta', '.rv-sub-block');

  // Record exact button boxes inside mobile viewport for Remotion highlight rings
  const ctaBoxes = await mobile.evaluate<Record<string, number[]>>(`(() => {
    const rect = (el) => { if (!el) return []; const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
    const dl = document.querySelector('.rv-download-link');
    const makeBtn = [...document.querySelectorAll('.rv-sub-block button')].find((b) => b.textContent?.includes('產生我的照片版'));
    return { downloadBase: rect(dl), makePhoto: rect(makeBtn) };
  })()`);
  writeFileSync(join(work, 's07-cta-boxes.json'), JSON.stringify(ctaBoxes, null, 2));
  console.log('[v7-capture] s07-cta-boxes', ctaBoxes);

  // State 2: Rider personal photo edition done -> "下載我的照片版" + "分享／存到相簿"
  mock.videoJobs = [doneCuteBase, donePersonalPhoto];
  await navigate(mobile, `${BASE_URL}/ride/${ride.event.id}/recap?capture=eox`);
  await wait(mobile, '.rv-trigger', 30000);
  await sleep(5500);
  await mobile.clickSelector('.rv-trigger');
  await wait(mobile, '.rv-sub-block .rv-download-link');
  await sleep(500);
  await snap(mobile, 's07-rider-photo-done', '.rv-sub-block');

  const doneBoxes = await mobile.evaluate<Record<string, number[]>>(`(() => {
    const rect = (el) => { if (!el) return []; const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
    const shareBtn = [...document.querySelectorAll('.rv-sub-block button')].find((b) => b.textContent?.includes('分享／存到相簿'));
    return { sharePersonal: rect(shareBtn) };
  })()`);
  writeFileSync(join(work, 's07-done-boxes.json'), JSON.stringify(doneBoxes, null, 2));
  console.log('[v7-capture] s07-done-boxes', doneBoxes);

  // Spectator mobile recap page (/watch/:token/recap?capture=eox) -> "公版下載"
  mock.videoJobs = [doneCuteBase, doneMap3dBase];
  await navigate(mobile, `${BASE_URL}/watch/${ride.spectatorToken}/recap?capture=eox`);
  await wait(mobile, '.rv-trigger', 30000);
  await sleep(5500);
  await mobile.clickSelector('.rv-trigger');
  await wait(mobile, '.rv-card .rv-download-link');
  await sleep(500);
  await snap(mobile, 's07-spectator-recap', '.rv-card');

  desktop.close();
  mobile.close();
  console.log('[v7-capture] All live captures completed.');
} finally {
  const closed =
    server.exitCode !== null || server.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((done) => server.once('exit', () => done()));
  stopServer();
  try {
    await chrome.close().catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOTEMPTY') throw err;
    });
  } finally {
    await closed;
    for (const folder of [temp, chrome.userDataDir]) {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
