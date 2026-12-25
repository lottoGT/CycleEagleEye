/**
 * V3 教學影片錄影。從 repo 根目錄執行（先 npm run build）。
 *
 *   node --import tsx scripts/tutorial-capture/v3.ts <輸出資料夾> setup
 *   node --import tsx scripts/tutorial-capture/v3.ts <輸出資料夾> compare --side without [--only S05,S09]
 *   node --import tsx scripts/tutorial-capture/v3.ts <輸出資料夾> compare --side with --keys <env 檔> [--only S05,S09]
 *
 * - 暫存 SQLite（port 3935）＋獨立無頭 Chrome（port 3936），不碰 3300、data/、repo 的 .env。
 * - setup 與 without 不讀任何金鑰檔。with 只讀 --keys 指定檔案中該鏡需要的那幾列，值只進暫存 server 的環境變數。
 * - with 寫出 slots/<slotId>.png|mp4；功能沒有真的生效（金鑰錯、服務失敗）就中止，不寫素材。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { API, positionAtDistance, SETUP_RESTART_EXIT_CODE } from '@cgel/shared';
import type { EventLinks, JoinEventResponse, RideEvent, Route } from '@cgel/shared';
import { createApiClient } from '../demo-ride.js';
import { encodeFrames, launchChrome, navigate, openPage, ScreencastRecorder, type CdpSession } from './cdp.js';

const SERVER_PORT = 3935;
const CHROME_PORT = 3936;
const base = `http://127.0.0.1:${SERVER_PORT}`;
const DEMO_HOST = 'https://demo-mac.example.ts.net';

const [dirArg, mode, ...rest] = process.argv.slice(2);
if (!dirArg || (mode !== 'setup' && mode !== 'compare')) throw Error('用法見檔頭');
const option = (name: string) => {
  const i = rest.indexOf(name);
  return i < 0 ? undefined : rest[i + 1];
};
const side = (option('--side') ?? 'without') as 'without' | 'with';
const only = option('--only')?.split(',');
const keysFile = option('--keys');
if (side !== 'without' && side !== 'with') throw Error('--side without|with');

const dir = resolve(dirArg);
const assets = join(dir, 'assets');
const slotsDir = resolve('apps/video/public/local-assets/tutorial/v3/slots');
for (const d of [assets, slotsDir]) mkdirSync(d, { recursive: true });

/** 每個比較鏡頭需要的金鑰欄位 */
const NEEDS: Record<string, string[]> = {
  S05: ['CESIUM_ION_TOKEN'],
  S07: ['GOOGLE_MAPS_API_KEY'],
  S09: ['CWA_API_KEY'],
  S11: ['TDX_CLIENT_ID', 'TDX_CLIENT_SECRET'],
  S13: ['STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET'],
};

const temp = mkdtempSync(join(tmpdir(), 'v3-'));
const envFile = join(temp, '.env');
const passcode = 'demo-' + randomUUID().slice(0, 12);
let server: ChildProcess | undefined;

function baseEnv(): Record<string, string | undefined> {
  const { PATH, HOME, HTTP_PROXY, HTTPS_PROXY, NO_PROXY } = process.env;
  return {
    PATH,
    HOME,
    HTTP_PROXY,
    HTTPS_PROXY,
    NO_PROXY,
    NODE_USE_ENV_PROXY: HTTPS_PROXY ? '1' : undefined,
    TMPDIR: tmpdir(),
    DATA_DIR: join(temp, 'data'),
    CGEL_ENV_FILE: envFile,
    PORT: String(SERVER_PORT),
    HOST: '127.0.0.1',
    BROUTER_AUTO_START: '0',
    BROUTER_URL: 'http://127.0.0.1:3937',
    OSM_LOCAL: 'off',
    RECAP_VIDEO_ENABLED: '0',
  };
}

async function startServer(extra: Record<string, string>) {
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
    stdio: 'ignore',
    env: { ...baseEnv(), ...extra },
  });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error('暫存 server 啟動失敗');
    if (await fetch(base + API.health).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw Error('暫存 server 沒有回應');
}
const stopServer = async () => {
  const proc = server;
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const done = new Promise<void>((r) => proc.once('exit', () => r()));
  proc.kill();
  await done;
};
process.once('exit', () => server?.kill());

/** 瀏覽器端：只放行本機與地圖圖磚；系統狀態一律回示範值（不洩漏這台電腦的 Tailscale 名稱） */
const TILE_HOSTS = [
  'tiles.maps.eox.at',
  'tile.openstreetmap.org',
  ...(side === 'with' ? ['api.cesium.com', 'assets.ion.cesium.com', 'tile.googleapis.com', 'dev.virtualearth.net'] : []),
];
const failedHosts: string[] = [];
const okHosts = new Set<string>();
const dataRequests: string[] = [];

/** 頁面實際收到的沿線資料裡，某個來源最後一次的狀態（ok／partial／error／disabled） */
async function sourceState(page: CdpSession, source: string): Promise<string | null> {
  for (const requestId of [...dataRequests].reverse()) {
    try {
      const { body } = await page.send<{ body: string }>('Network.getResponseBody', { requestId });
      const hit = (JSON.parse(body) as { sources?: { source: string; state: string }[] }).sources?.find((s) => s.source === source);
      if (hit) return hit.state;
    } catch {
      // 串流或已丟棄的回應
    }
  }
  return null;
}

async function guard(page: CdpSession) {
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}});`,
  });
  await page.send('Network.enable');
  page.on('Network.responseReceived', ({ response, requestId }) => {
    if (response.url.startsWith(base + '/api/') && response.mimeType.includes('json')) dataRequests.push(requestId);
    const host = new URL(response.url).host;
    if (response.status >= 400) failedHosts.push(host);
    else okHosts.add(host);
  });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  page.on('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin === base && url.pathname === API.systemStatus) {
      const status = {
        server: { version: '0.1.0', commit: null, mode: 'packaged', port: 3300, startedAt: Date.now() - 600_000 },
        brouter: 'ok',
        osmLocal: 'ok',
        tailscale: { state: 'ok', backendState: 'Running', funnelAllowed: true, funnelOn: true, publicUrl: DEMO_HOST },
      };
      return void page.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(status)).toString('base64'),
      });
    }
    if (url.origin === base && url.pathname === API.systemFunnel)
      return void page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    const local = url.origin === base || url.protocol === 'data:' || url.protocol === 'blob:';
    if (local || TILE_HOSTS.includes(url.host)) return void page.send('Fetch.continueRequest', { requestId });
    void page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
  });
}

const q = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
type Box = [number, number, number, number];
const boxOf = (page: CdpSession, expression: string) =>
  page.evaluate<Box>(
    `(()=>{const e=${expression};if(!e)throw Error('找不到元素');const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()`,
  );
const button = (text: string, root = 'document') =>
  `[...${root}.querySelectorAll('button,a')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(text)}))`;

async function click(page: CdpSession, expression: string) {
  await page.evaluate(`${expression}.scrollIntoView({block:'nearest'})`);
  await sleep(150);
  const [x, y, w, h] = await boxOf(page, expression);
  await page.clickAt(x + w / 2, y + h / 2);
  await sleep(350);
}

// ───────────────────────── 設定頁 ─────────────────────────

async function captureSetup(page: CdpSession) {
  const rects: Record<string, Record<string, Box>> = {};
  async function snap(name: string, targets: Record<string, string> = {}) {
    await sleep(450);
    // 本機登入網址含測試埠號，換成文字
    await page.evaluate(`document.querySelectorAll('code').forEach(el=>{if(el.textContent.includes('127.0.0.1'))el.textContent='本機登入頁'})`);
    rects[name] = {};
    for (const [key, expression] of Object.entries(targets)) rects[name]![key] = await boxOf(page, expression);
    await page.screenshot(join(assets, name + '.png'));
    console.log(name, JSON.stringify(rects[name], (_k, v) => (typeof v === 'number' ? Math.round(v) : v)));
  }

  await startServer({ CGEL_SUPERVISED: '1' });
  await navigate(page, base + '/host/setup');
  await page.waitFor(q('.setup-welcome input'));
  const first = {
    step: q('.setup-step'),
    hint: q('.setup-welcome .host-hint'),
    pass: q('.setup-welcome input'),
    confirm: `document.querySelectorAll('.setup-welcome input')[1]`,
    submit: q('.setup-welcome button[type=submit]'),
  };
  await snap('setup-first', first);
  await click(page, first.pass);
  await page.typeText(passcode, 30);
  await click(page, first.confirm);
  await page.typeText(passcode, 30);
  await page.evaluate('document.activeElement.blur()');
  await snap('setup-first-filled', first);
  await click(page, first.submit);
  await page.waitFor(q('#setup-card-CESIUM_ION_TOKEN'));
  await sleep(3500); // 等「已設定主辦人密碼」提示消失

  const card = (id: string) => `${q('#setup-card-' + id)}.closest('article')`;
  const cesium = card('CESIUM_ION_TOKEN');
  const scrollTo = async (expression: string, top: number) => {
    await page.evaluate(`window.scrollTo(0, window.scrollY + ${expression}.getBoundingClientRect().top - ${top})`);
    await sleep(300);
  };
  await scrollTo(q('#setup-keys-title'), 110);
  await snap('setup-cards', {
    intro: q('.setup-section-head p'),
    card: cesium,
    compare: `${cesium}.querySelector('.setup-compare')`,
    input: `${cesium}.querySelector('input')`,
    apply: `${cesium}.querySelector('.setup-apply')`,
  });

  // 假金鑰（密碼型輸入框只顯示圓點）
  await click(page, `${cesium}.querySelector('input')`);
  await page.typeText('demo-cesium-token-not-a-real-key', 8);
  await page.evaluate('document.activeElement.blur()');
  await scrollTo(cesium, 250);
  await snap('setup-pasted', {
    card: cesium,
    input: `${cesium}.querySelector('input')`,
    save: `${cesium}.querySelector('button[type=submit]')`,
    savebar: q('.setup-savebar'),
  });
  await click(page, `${cesium}.querySelector('button[type=submit]')`);
  await page.waitFor(q('.setup-banner'));
  await sleep(700);
  await scrollTo(cesium, 250);
  await snap('setup-saved', { card: cesium, badge: `${cesium}.querySelector('.setup-badge')` });
  await sleep(3500);
  const garmin = card('GARMIN_STORE_URL');
  await scrollTo(garmin, 260);
  await snap('setup-garmin', {
    card: garmin,
    compare: `${garmin}.querySelector('.setup-compare')`,
    input: `${garmin}.querySelector('input')`,
  });

  await page.evaluate('window.scrollTo(0,0)');
  const banner = { banner: q('.setup-banner'), restart: button('立即重新啟動') };
  await snap('setup-banner', banner);
  const exited = new Promise<number | null>((r) => server!.once('exit', (code) => r(code)));
  await click(page, banner.restart);
  const code = await exited;
  if (code !== SETUP_RESTART_EXIT_CODE) throw Error('server 沒有用重啟結束碼離開：' + code);
  await snap('setup-restarting', { banner: q('.setup-banner') });
  await sleep(1500);
  // 桌面程式的角色：讀回 .env 再啟動
  const saved = parseEnv(readFileSync(envFile, 'utf8')) as Record<string, string>;
  await startServer({ CGEL_SUPERVISED: '1', ADMIN_PASSCODE: saved.ADMIN_PASSCODE! });
  await page.waitFor('location.pathname === "/host" && document.querySelector("input[type=password]")', 30_000);
  await sleep(600);
  await snap('setup-login', { pass: q('input[type=password]'), submit: q('button[type=submit]') });
  writeFileSync(join(assets, 'setup-rects.json'), JSON.stringify(rects, null, 2));
}

// ───────────────────────── 有／沒有金鑰的比較 ─────────────────────────

/** 素材格尺寸 900×560 的同比例 CSS 裁切 */
const ASPECT = 900 / 560;

interface Demo {
  watch: string;
  route: Route;
  stop: () => void;
}

async function demoEvent(
  host: ReturnType<typeof createApiClient>,
  name: string,
  title: string,
  gpx: string,
  atM: number,
): Promise<Demo> {
  const form = new FormData();
  form.set('name', name);
  form.set('file', new File([gpx], 'ride.gpx', { type: 'application/gpx+xml' }));
  const route = await host.request<Route>(API.importRoute, { method: 'POST', body: form });
  const event = await host.request<RideEvent>(API.events, {
    method: 'POST',
    json: {
      title,
      description: '教學示範，車手為模擬資料',
      meetingPoint: '示範起點',
      rules: ['遵守交通號誌'],
      startsAt: Date.now() - 600_000,
      endsAt: Date.now() + 7_200_000,
      routeId: route.id,
      region: 'TW',
      privacyEndpointM: 0,
    },
  });
  const links = await host.request<EventLinks>(API.eventLinks(event.id));
  const guest = createApiClient(base);
  const riders: JoinEventResponse[] = [];
  for (const rider of ['小光', '小風', '小雨', '小晴'])
    riders.push(
      await guest.request<JoinEventResponse>(API.joinEvent(event.id), {
        method: 'POST',
        json: { inviteToken: links.riderInviteToken, name: rider, acceptedRules: true, shareHeartRate: false, sharePower: false, weightKg: 65 },
      }),
    );
  // 車手停在固定距離上持續回報：有／沒有兩次錄影的鏡位才會一致
  const report = () =>
    Promise.all(
      riders.map((joined, i) => {
        const p = positionAtDistance(route.points, atM - i * 6);
        return guest.request(API.telemetry(event.id), {
          method: 'POST',
          bearer: joined.riderToken,
          json: {
            reports: [{ ts: Date.now(), lat: p.lat, lng: p.lng, eleM: p.eleM ?? undefined, speedMps: 6, source: 'simulator' }],
          },
        });
      }),
    );
  await report();
  const timer = setInterval(() => void report().catch(() => {}), 2000);
  return { watch: links.spectatorToken, route, stop: () => clearInterval(timer) };
}

function suhuaGpx() {
  const points: Route['points'] = JSON.parse(readFileSync('packages/shared/src/fixtures/suhua-route.json', 'utf8')).points;
  const trk = points
    .filter((p) => p.distM < 30_000)
    .map((p) => `<trkpt lat="${p.lat}" lon="${p.lng}"><ele>${p.eleM}</ele></trkpt>`)
    .join('');
  return `<gpx version="1.1" creator="CycleEagleEye"><trk><trkseg>${trk}</trkseg></trk></gpx>`;
}

async function compareShot(page: CdpSession, shot: string) {
  const needs = NEEDS[shot]!;
  let keys: Record<string, string> = {};
  if (side === 'with') {
    // Strava 只需要讓按鈕出現，沒給金鑰檔時用假值
    if (keysFile) {
      const parsed = parseEnv(
        readFileSync(keysFile, 'utf8')
          .split('\n')
          .filter((line) => needs.some((k) => line.startsWith(k + '=')))
          .join('\n'),
      );
      for (const k of needs) if (parsed[k]) keys[k] = parsed[k]!;
    } else if (shot === 'S13') keys = { STRAVA_CLIENT_ID: 'demo', STRAVA_CLIENT_SECRET: 'demo' };
    const missing = needs.filter((k) => !keys[k]);
    if (missing.length) throw Error(`${shot} 缺少金鑰欄位：${missing.join('、')}（用 --keys 指定 env 檔）`);
  }
  rmSync(join(temp, 'data'), { recursive: true, force: true });
  await startServer({ ADMIN_PASSCODE: passcode, ...keys });
  const host = createApiClient(base);
  await host.request(API.login, { method: 'POST', json: { passcode } });
  failedHosts.length = 0;
  okHosts.clear();
  dataRequests.length = 0;

  const dadaocheng = () => readFileSync('scripts/demo/dadaocheng-tamsui.gpx', 'utf8');
  const slotId = `v3-${shot.toLowerCase()}-with`;
  const out = side === 'with' ? join(slotsDir, slotId + '.png') : join(assets, `cmp-${shot.toLowerCase()}-without.png`);
  let demo: Demo | undefined;

  async function clip(rect: Box, file = out) {
    const [x, y, width, height] = rect;
    const data = await page.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      clip: { x, y, width, height, scale: 1 },
    });
    writeFileSync(file, Buffer.from(data.data, 'base64'));
    console.log(shot, side, rect.map(Math.round), '->', file.replace(dir, '<D>'));
  }
  /** 以元素左上角為準、固定比例、寬度 width 的裁切框 */
  const frameAt = async (expression: string, width: number, padTop = 0): Promise<Box> => {
    const [x, y, w] = await boxOf(page, expression);
    return [x + (w - width) / 2, y - padTop, width, width / ASPECT];
  };
  const viewport = (width: number, height: number, deviceScaleFactor: number) =>
    page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
  async function watch(d: Demo, capture: boolean) {
    await navigate(page, `${base}/watch/${d.watch}${capture ? '?capture=eox' : ''}`);
    await page.waitFor(q('.ge-viewer canvas'), 30_000);
  }

  try {
    if (shot === 'S05' || shot === 'S07') {
      demo =
        shot === 'S05'
          ? await demoEvent(host, '蘇花示範路線', '蘇花示範約騎', suhuaGpx(), 9000)
          : await demoEvent(host, '大稻埕河濱', '河濱示範約騎', dadaocheng(), 2500);
      await viewport(1440, 896, 1.5);
      // Google 實景不能用錄影模式（那個模式固定 EOX 影像）
      await watch(demo, !(shot === 'S07' && side === 'with'));
      // 自動導播會以斜角跟隨車群；車手固定不動，有／沒有兩次鏡位一致
      await page.waitFor(q('.sp-rider-label'), 30_000);
      await sleep(16_000);
      await page.waitFor(`document.querySelectorAll('.sp-rider-label').length >= 4`, 30_000);
      // 只藏操作按鈕與爬升圖。沒申請那邊是 EOX 影像，出處寫在影片標題列，版權列縮小後讀不了所以藏掉；
      // 有申請那邊保留地圖版權列（Cesium ion／Google 規定要顯示）
      await page.evaluate(`document.head.insertAdjacentHTML('beforeend','<style>.sp-map-right-tools,.sp-map-top-tools,.sp-bottom-bar${side === 'without' ? ',.cesium-widget-credits,.cesium-viewer-bottom' : ''}{display:none!important}</style>')`);
      await sleep(500);
      await page.screenshot(join(dir, 'work', `${shot}-${side}-full.png`));
      if (side === 'with') {
        const need = shot === 'S05' ? 'assets.ion.cesium.com' : 'tile.googleapis.com';
        if (!okHosts.has(need) || failedHosts.includes(need))
          throw Error(`${shot}：${need} 沒有成功載入，金鑰或額度有問題，不寫素材`);
      }
      // 只取 3D 畫布（含下方的地圖版權列），略過上方活動標題
      const [x, y, w, h] = await boxOf(page, q('.ge-viewer'));
      const height = Math.min(h - 75, w / ASPECT);
      const rect: Box = [x + (w - height * ASPECT) / 2, y + h - height, height * ASPECT, height];
      if (shot === 'S07' && side === 'with') {
        const badge = await page.evaluate<string>(`${q('.ge-mode-badge')}?.textContent ?? ''`);
        if (!badge.includes('實景')) throw Error('S07：目前不是 3D 實景圖層：' + badge);
        const recorder = new ScreencastRecorder(page, join(temp, 'frames'), { width: 2160, height: 1344 });
        await recorder.start();
        await sleep(6000);
        const full = join(temp, 'google.mp4');
        await encodeFrames(await recorder.stop(), full);
        // Google 標誌與 credit 在畫布底部，整張保留不裁
        const k = 1.5;
        const crop = `crop=${Math.floor((w * k) / 2) * 2}:${Math.floor((h * k) / 2) * 2}:${Math.round(x * k)}:${Math.round(y * k)}`;
        await new Promise<void>((done, fail) => {
          const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-i', full, '-t', '5', '-vf', crop, '-pix_fmt', 'yuv420p', join(slotsDir, slotId + '.mp4')], { stdio: 'inherit' });
          ff.once('exit', (code) => (code === 0 ? done() : fail(Error('ffmpeg ' + code))));
        });
      } else await clip(rect);
    } else if (shot === 'S09' || shot === 'S11') {
      demo = await demoEvent(host, '大稻埕河濱', '河濱示範約騎', dadaocheng(), 2500);
      await viewport(1280, 1500, 2.4);
      await watch(demo, true);
      await sleep(4000);
      const source = shot === 'S09' ? 'cwa' : 'tdx';
      const panel = q(`.id-panel[data-panel-id="${shot === 'S09' ? 'weather' : 'cctv'}"]`);
      await page.waitFor(panel, 90_000);
      let state: string | null = null;
      for (let i = 0; i < 45 && !state; i++) {
        await sleep(2000);
        state = await sourceState(page, source);
      }
      const expected = side === 'with' ? 'ok' : 'disabled';
      if (state !== expected) throw Error(`${shot}：${source} 狀態是 ${state}，--side ${side} 應為 ${expected}，不寫素材`);
      await sleep(5000);
      await page.screenshot(join(dir, 'work', `${shot}-${side}-full.png`));
      let rect: Box;
      let target: Box;
      if (shot === 'S09') {
        // 面板底部的來源列：沒有金鑰寫「未啟用」，有金鑰寫資料時間
        const note = `[...${panel}.querySelectorAll('li')].filter(e=>e.textContent.includes('中央氣象署')).at(-1)`;
        await page.evaluate(`${note}.scrollIntoView({block:'end'})`);
        await sleep(600);
        target = await boxOf(page, note);
        const [nx, ny, nw, nh] = target;
        const width = Math.max(400, nw + 24);
        rect = [nx + (nw - width) / 2, ny + nh + 14 - width / ASPECT, width, width / ASPECT];
      } else {
        await page.evaluate(`${panel}.scrollIntoView({block:'start'})`);
        await sleep(2500);
        rect = await frameAt(panel, (await boxOf(page, panel))[2] + 8, 4);
        target = await boxOf(page, `${panel}.querySelector('.id-panel-badge')`);
      }
      await clip(rect);
      {
        const [tx, ty, tw, th] = target;
        writeFileSync(
          out.replace('.png', '.json'),
          JSON.stringify({ focus: [[(tx - rect[0]) / rect[2], (ty - rect[1]) / rect[3], tw / rect[2], th / rect[3]]] }),
        );
      }
    } else {
      demo = await demoEvent(host, '大稻埕河濱', '河濱示範約騎', dadaocheng(), 2500);
      demo.stop();
      await viewport(520, 800, 2.5);
      await navigate(page, base + '/host');
      await page.waitFor(q('input[type=password]'));
      await click(page, q('input[type=password]'));
      await page.typeText(passcode, 20);
      await page.pressEnter();
      await sleep(1200);
      await navigate(page, base + '/routes');
      await page.waitFor(q('.rp-route-row'));
      await sleep(900);
      const has = await page.evaluate<boolean>(`Boolean(${button('從 Strava 匯入')})`);
      if (has !== (side === 'with')) throw Error(`S13：Strava 按鈕狀態與 --side ${side} 不符`);
      const [, top] = await boxOf(page, `[...document.querySelectorAll('h1')].find(h=>h.textContent.trim()==='路線')`);
      const rect: Box = [0, Math.max(0, top - 24), 520, 520 / ASPECT];
      await clip(rect);
      const [bx, by, bw, bh] = await boxOf(page, q('.rp-list-actions'));
      writeFileSync(
        out.replace('.png', '.json'),
        JSON.stringify({ focus: [[(bx - rect[0]) / rect[2], (by - rect[1]) / rect[3], bw / rect[2], bh / rect[3]]] }),
      );
    }
    if (side === 'with') console.log(`[v3] 已寫入素材格 ${slotId}`);
  } catch (err) {
    await page.screenshot(join(dir, 'work', `${shot}-${side}-error.png`));
    writeFileSync(join(dir, 'work', `${shot}-${side}-error.html`), await page.evaluate<string>('document.body.innerHTML'));
    throw err;
  } finally {
    demo?.stop();
    await navigate(page, 'about:blank');
    await stopServer();
  }
}

mkdirSync(join(dir, 'work'), { recursive: true });
const chrome = await launchChrome({ port: CHROME_PORT });
try {
  const page = await openPage(chrome.port, { width: 1280, height: 880, deviceScaleFactor: 2 });
  await guard(page);
  if (mode === 'setup') await captureSetup(page);
  else {
    const shots = only ?? Object.keys(NEEDS);
    for (const shot of shots) {
      if (!NEEDS[shot]) throw Error('沒有這個比較鏡頭：' + shot);
      await compareShot(page, shot);
    }
  }
} finally {
  await stopServer();
  await chrome.close().catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOTEMPTY') throw err;
  });
  for (const folder of [temp, chrome.userDataDir])
    if (existsSync(folder)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
