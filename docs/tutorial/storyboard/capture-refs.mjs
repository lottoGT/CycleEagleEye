#!/usr/bin/env node
/**
 * 截取教學影片分鏡圖用的參考畫面（v2，2026-12-05）。
 * 只在本機測試埠執行：server 3680、web（Vite）5230，絕不碰正式的 3300，也不讀寫專案根目錄的 .env。
 *
 * 流程：
 * A. 首次設定：server 不給 ADMIN_PASSCODE、CGEL_ENV_FILE 指到暫存的空 .env、CGEL_SUPERVISED=1。
 *    截 /host/setup 首次設定 → 用 CDP 填密碼送出 → 金鑰卡片 → 填一組「假的」Cesium 值儲存 → 重新啟動橫幅 → 系統狀態。
 *    /api/setup/status 用 CDP Fetch 攔截改成假資料（對外網址一律 https://demo-mac.example.ts.net），
 *    不讓畫面出現這台 Mac 真正的 Tailscale 狀態或網址。
 * B. 一般使用：關掉 A 的 server，用同一個暫存 .env 再啟動（這次帶 ADMIN_PASSCODE 與假的 Strava ID），
 *    匯入示範路線、建立示範活動、啟動假車手模擬器，截主辦人、觀戰、車手各頁。
 * 只開一個 headless Chrome（CDP），只截瀏覽器頁面，不截全螢幕。
 * 結束時用 PID 關掉自己啟動的程序並刪除暫存資料夾。
 *
 * 用法：node docs/tutorial/storyboard/capture-refs.mjs
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const REFS_DIR = path.join(__dirname, 'refs');
const TMP_ROOT = path.join(os.tmpdir(), 'cgel-storyboard-3680');
const TMP_DATA = path.join(TMP_ROOT, 'data');
const TMP_ENV = path.join(TMP_ROOT, 'test.env');
const TMP_CHROME = path.join(TMP_ROOT, 'chrome');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SERVER_PORT = 3680;
const WEB_PORT = 5230;
const CDP_PORT = 9268;
const PASSCODE = 'demo-storyboard-pass';
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
/** 畫面上出現的對外網址一律用這個假網址 */
const FAKE_PUBLIC_URL = 'https://demo-mac.example.ts.net';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killPid(proc, name) {
  if (!proc || proc.exitCode !== null || proc.killed) return;
  try {
    process.kill(-proc.pid, 'SIGTERM');
  } catch {
    try {
      proc.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  console.log(`[cleanup] 已送出 SIGTERM 給 ${name} (PID ${proc.pid})`);
}

async function waitHttp(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(300);
  }
  throw new Error(`等待 ${url} 超時`);
}

async function waitDown(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(url);
    } catch {
      return;
    }
    await sleep(200);
  }
  throw new Error(`${url} 一直沒有關掉`);
}

function buildDemoGpx() {
  const raw = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'apps/web/src/features/god-eye/fixtures/puli-wuling.json'), 'utf8'),
  );
  // 每隔幾點取樣，保留足夠平滑的軌跡（約 300 點）
  const pts = raw.points.filter((_, i) => i % 4 === 0 || i === raw.points.length - 1);
  const trkpts = pts
    .map((p) => `      <trkpt lat="${p.lat}" lon="${p.lng}"><ele>${p.eleM ?? 500}</ele></trkpt>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="cgel-storyboard" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>埔里 → 武嶺 示範路線</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;
}

/** 系統狀態假資料：只用在截圖，讓畫面不出現這台 Mac 真實的 Tailscale 網址 */
function fakeSystemStatus(funnelOn) {
  return {
    server: { version: '0.1.0', commit: null, port: 3300, startedAt: Date.now() - 42 * 60_000 },
    brouter: 'ok',
    osmLocal: 'missing',
    tailscale: { state: 'ok', funnelOn, publicUrl: funnelOn ? FAKE_PUBLIC_URL : null },
  };
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

function startServer(extraEnv, label) {
  const env = {
    ...process.env,
    PORT: String(SERVER_PORT),
    HOST: '127.0.0.1',
    DATA_DIR: TMP_DATA,
    CGEL_ENV_FILE: TMP_ENV,
    CGEL_SUPERVISED: '1',
    ADMIN_PASSCODE: '',
    GARMIN_STORE_URL: '',
    KAROO_APK_PATH: path.join(TMP_DATA, 'dummy.apk'),
    STRAVA_CLIENT_ID: '',
    STRAVA_CLIENT_SECRET: '',
    GOOGLE_MAPS_API_KEY: '',
    CESIUM_ION_TOKEN: '',
    CWA_API_KEY: '',
    TDX_CLIENT_ID: '',
    TDX_CLIENT_SECRET: '',
    RECAP_VIDEO_ENABLED: '',
    ...extraEnv,
  };
  console.log(`[start] 啟動測試 server ${label}（埠 ${SERVER_PORT}）...`);
  return spawn(path.join(REPO_ROOT, 'node_modules/.bin/tsx'), ['apps/server/src/index.ts'], {
    cwd: REPO_ROOT,
    env,
    detached: true,
    stdio: 'ignore',
  });
}

async function seedDemoData() {
  // 1. 主辦人登入
  const loginRes = await fetch(`${SERVER_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode: PASSCODE }),
  });
  if (!loginRes.ok) throw new Error(`登入失敗：${loginRes.status}`);
  const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';
  if (!cookie) throw new Error('沒有拿到登入 cookie');

  // 2. 匯入示範 GPX 路線
  const fd = new FormData();
  fd.append('file', new Blob([buildDemoGpx()], { type: 'application/gpx+xml' }), 'puli-wuling-demo.gpx');
  const routeRes = await fetch(`${SERVER_URL}/api/routes/import`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: fd,
  });
  if (!routeRes.ok) throw new Error(`匯入路線失敗：${routeRes.status} ${await routeRes.text()}`);
  const route = await routeRes.json();

  // 3. 建立進行中的示範活動
  const now = Date.now();
  const eventRes = await fetch(`${SERVER_URL}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      title: '週六晨騎示範團（埔里 → 武嶺）',
      meetingPoint: '埔里地理中心碑 7-11',
      region: 'TW',
      startsAt: now - 20 * 60_000,
      endsAt: now + 3 * 60 * 60_000,
      description: '示範活動：大家一起輕鬆騎，親友可以在觀戰室留言加油！',
      routeId: route.id,
      rules: ['遵守交通規則、不闖紅燈', '配戴安全帽與前後車燈', '下坡減速慢行、保持安全距離'],
    }),
  });
  if (!eventRes.ok) throw new Error(`建立活動失敗：${eventRes.status} ${await eventRes.text()}`);
  const event = await eventRes.json();

  // 4. 取得邀請與觀戰連結
  const links = await (await fetch(`${SERVER_URL}/api/events/${event.id}/links`, { headers: { Cookie: cookie } })).json();

  // 5. 啟動假車手模擬器（5 位假車手）
  const simRes = await fetch(`${SERVER_URL}/api/events/${event.id}/simulator`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ riders: 5, timeScale: 6, intervalMs: 500 }),
  });
  if (!simRes.ok) throw new Error(`啟動模擬器失敗：${simRes.status} ${await simRes.text()}`);

  // 6. 加入一位示範車手（用於截圖騎乘頁與各裝置教學頁）
  const joinRes = await fetch(`${SERVER_URL}/api/events/${event.id}/riders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      inviteToken: links.riderInviteToken,
      name: '小光',
      avatarId: 'letter',
      weightKg: 65,
      ftpW: 230,
      shareHeartRate: true,
      sharePower: true,
      acceptedRules: true,
      recoveryPassword: 'demo1234',
    }),
  });
  if (!joinRes.ok) throw new Error(`加入車手失敗：${joinRes.status} ${await joinRes.text()}`);
  const joined = await joinRes.json();

  // 7. 聊天：主辦人公告、親友留言加油、車手用手機網頁快速聊天（車手的話才會變成彈幕）
  await fetch(`${SERVER_URL}/api/events/${event.id}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ text: '大家出發囉！前面坡比較緩，先熱身～' }),
  });
  await fetch(`${SERVER_URL}/api/events/${event.id}/chat?t=${encodeURIComponent(links.spectatorToken)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '在家喝咖啡看你們爬坡，加油加油！', nickname: '阿嬤（觀戰中）', clientId: 'demo-spec-0001' }),
  });
  await fetch(`${SERVER_URL}/api/events/${event.id}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${joined.riderToken}` },
    body: JSON.stringify({ quickId: 'cheer' }),
  });

  // 讓模擬器跑幾秒累積軌跡與名次
  await sleep(2500);
  return { cookie, route, event, links, joined };
}

async function main() {
  mkdirSync(REFS_DIR, { recursive: true });
  rmSync(TMP_ROOT, { recursive: true, force: true });
  mkdirSync(TMP_DATA, { recursive: true });
  writeFileSync(path.join(TMP_DATA, 'dummy.apk'), 'demo-apk-placeholder');
  writeFileSync(TMP_ENV, '', { mode: 0o600 });

  const procs = [];
  let serverProc = null;
  let cdp = null;
  try {
    serverProc = startServer({}, 'A：首次設定');
    procs.push([serverProc, 'test-server-3680-A']);

    console.log(`[start] 啟動測試 web Vite（埠 ${WEB_PORT}）...`);
    const webProc = spawn(path.join(REPO_ROOT, 'node_modules/.bin/vite'), ['--port', String(WEB_PORT), '--strictPort', '--host', '127.0.0.1'], {
      cwd: path.join(REPO_ROOT, 'apps/web'),
      env: { ...process.env, PORT: String(SERVER_PORT) },
      detached: true,
      stdio: 'ignore',
    });
    procs.push([webProc, 'test-web-5230']);

    await waitHttp(`${SERVER_URL}/api/health`);
    await waitHttp(`${WEB_URL}/`);
    console.log('[ready] 測試 server 與 web 已就緒');

    console.log('[start] 啟動單一 headless Chrome...');
    const chromeProc = spawn(
      CHROME_BIN,
      [
        '--headless=new',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${TMP_CHROME}`,
        '--window-size=1280,720',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--hide-scrollbars',
        'about:blank',
      ],
      { detached: true, stdio: 'ignore' },
    );
    procs.push([chromeProc, 'headless-chrome']);

    await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page');
    if (!pageTarget) throw new Error('找不到 Chrome 分頁目標');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    // 攔截系統狀態 API，改回假資料
    let funnelOn = true;
    cdp.on('Fetch.requestPaused', (p) => {
      const body = Buffer.from(JSON.stringify(fakeSystemStatus(funnelOn))).toString('base64');
      cdp
        .send('Fetch.fulfillRequest', {
          requestId: p.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body,
        })
        .catch((err) => console.warn('[fetch] 攔截失敗', err.message));
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/setup/status*', requestStage: 'Request' }] });

    const evaluate = (expression) => cdp.send('Runtime.evaluate', { expression, awaitPromise: true });

    async function capture(name, url, { width = 1280, height = 720, waitMs = 2000, afterLoad, fullPage = false } = {}) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      if (url) {
        await cdp.send('Page.navigate', { url });
        await sleep(waitMs);
      }
      if (afterLoad) {
        await afterLoad();
        await sleep(700);
      }
      let shotHeight = height;
      if (fullPage) {
        const r = await evaluate('Math.ceil(document.documentElement.scrollHeight)');
        shotHeight = Math.min(Number(r.result.value) || height, 4000);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: shotHeight, deviceScaleFactor: 1, mobile: false });
        await sleep(400);
      }
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 84 });
      writeFileSync(path.join(REFS_DIR, name), Buffer.from(data, 'base64'));
      console.log(`[shot] ${name} (${width}x${shotHeight})`);
    }

    /** 用 React 認得的方式填輸入框（原生 setter + input 事件） */
    const fillJs = (selector, value, index = 0) => `(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`;
    const clickTextJs = (text, selector = 'button') => `(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(b => b.textContent?.includes(${JSON.stringify(text)}));
      if (el) el.click();
      return Boolean(el);
    })()`;
    const scrollToJs = (selector, block = 'start') => `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el) el.scrollIntoView({ behavior: 'instant', block: ${JSON.stringify(block)} });
      return Boolean(el);
    })()`;

    // ═════════ A. 首次設定（V2、V3） ═════════
    // A1. 打開 /host：沒有密碼時自動轉到設定精靈步驟 1
    await capture('setup-first-run.jpg', `${WEB_URL}/host`, { waitMs: 2500 });

    // A2. 填密碼送出
    await evaluate(fillJs('input[type=password]', PASSCODE, 0));
    await evaluate(fillJs('input[type=password]', PASSCODE, 1));
    await sleep(300);
    await capture('setup-first-run-filled.jpg', null, {});
    await evaluate(clickTextJs('儲存密碼'));
    await sleep(2500);

    // A3. 金鑰卡片（整頁與上半頁）
    await capture('setup-keys-full.jpg', null, { fullPage: true });
    await capture('setup-keys.jpg', null, {
      afterLoad: () => evaluate(scrollToJs('#setup-keys-title')),
    });

    // A4. Cesium 卡填假值 → 下方儲存列出現「有 1 個欄位要儲存」
    const cesiumFilled = await evaluate(`(() => {
      const card = document.querySelector('[aria-labelledby="setup-card-CESIUM_ION_TOKEN"]')
        ?? [...document.querySelectorAll('.setup-card')].find(c => c.textContent?.includes('Cesium'));
      if (!card) return false;
      card.scrollIntoView({ behavior: 'instant', block: 'center' });
      const input = card.querySelector('input');
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'demo-cesium-token-not-real');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    if (!cesiumFilled.result?.value) console.warn('[warn] 找不到 Cesium 卡片輸入框');
    await sleep(500);
    await capture('setup-key-filled.jpg', null, {});

    // A5. 儲存 → 「已儲存，重新啟動後生效」橫幅（不按重新啟動）
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('.setup-savebar button')].find(b => b.textContent?.includes('儲存'));
      if (btn) btn.click();
    })()`);
    await sleep(2500);
    await capture('setup-saved-banner.jpg', null, {
      afterLoad: () => evaluate('window.scrollTo(0, 0)'),
    });

    // A6. 系統狀態（Funnel 已開，假網址）與 Funnel 關閉兩種
    await capture('setup-status.jpg', `${WEB_URL}/host/setup`, {
      waitMs: 2500,
      afterLoad: () => evaluate(scrollToJs('.setup-status')),
    });
    funnelOn = false;
    await capture('setup-status-funnel-off.jpg', `${WEB_URL}/host/setup`, {
      waitMs: 2500,
      afterLoad: () => evaluate(scrollToJs('.setup-status')),
    });

    // A7. 沒有 Strava 金鑰時的路線頁（V3 對比：沒有「從 Strava 匯入」）
    await capture('host-routes-no-strava.jpg', `${WEB_URL}/routes`, { waitMs: 2000 });

    // ═════════ B. 重新啟動成一般模式（帶密碼與假 Strava ID） ═════════
    killPid(serverProc, 'test-server-3680-A');
    await waitDown(`${SERVER_URL}/api/health`);
    serverProc = startServer(
      {
        ADMIN_PASSCODE: PASSCODE,
        GARMIN_STORE_URL: 'https://apps.garmin.com/apps/demo-placeholder',
        STRAVA_CLIENT_ID: 'demo-strava-id',
        STRAVA_CLIENT_SECRET: 'demo-strava-secret',
      },
      'B：一般模式',
    );
    procs.push([serverProc, 'test-server-3680-B']);
    await waitHttp(`${SERVER_URL}/api/health`);

    const demo = await seedDemoData();
    console.log(`[seed] 已建立示範活動 ${demo.event.id} 與路線 ${demo.route.id}`);

    // B1. 主辦人登入頁（未登入；舊 cookie 在 server 重啟後失效）
    await cdp.send('Network.clearBrowserCookies');
    await capture('host-login.jpg', `${WEB_URL}/host`, { waitMs: 2000 });

    const [cookieName, cookieVal] = demo.cookie.split('=');
    await cdp.send('Network.setCookie', { name: cookieName, value: cookieVal, domain: '127.0.0.1', path: '/', httpOnly: true });

    // B2. 儀表板（活動列表）頂端系統狀態列：Funnel 關閉 / 開啟（假網址）
    funnelOn = false;
    await capture('host-dashboard-funnel-off.jpg', `${WEB_URL}/host/events`, { waitMs: 2200 });
    funnelOn = true;
    await capture('host-dashboard.jpg', `${WEB_URL}/host/events`, { waitMs: 2200 });
    await capture('host-events.jpg', null, {});

    // B3. 觀戰室（V1、V3「沒金鑰」：無地形模式）
    const watchUrl = `${WEB_URL}/watch/${encodeURIComponent(demo.links.spectatorToken)}`;
    await capture('spectator-live.jpg', watchUrl, { waitMs: 5000 });
    await capture('spectator-weather.jpg', null, { afterLoad: () => evaluate(clickTextJs('天氣')) });
    await capture('spectator-roadinfo.jpg', watchUrl, { waitMs: 5000, afterLoad: () => evaluate(clickTextJs('沿線資訊')) });
    // 手機尺寸觀戰（V1 在家用手機看）
    await capture('spectator-phone.jpg', watchUrl, { width: 430, height: 860, waitMs: 5000 });

    // B4. 新增活動表單、路線頁（有 Strava）、2D 編輯器、Strava 匯入頁
    await capture('host-event-form.jpg', `${WEB_URL}/host/events/new`, { waitMs: 1800 });
    await capture('host-routes.jpg', `${WEB_URL}/routes`, { waitMs: 2000 });
    await capture('host-route-editor.jpg', `${WEB_URL}/routes/${demo.route.id}/edit`, { waitMs: 3500 });
    await capture('host-strava.jpg', `${WEB_URL}/routes/strava`, { waitMs: 1800 });

    // B5. 活動詳情與分享連結（從 127.0.0.1 打開，連結自動換成假的對外網址；展開 QR code）
    await capture('host-event-detail.jpg', `${WEB_URL}/host/events/${demo.event.id}`, {
      waitMs: 2500,
      afterLoad: () => evaluate(clickTextJs('QR code')),
    });
    await capture('host-share-links.jpg', null, {
      afterLoad: () => evaluate(scrollToJs('.host-link', 'center')),
    });

    // ═════════ C. 車手頁面（手機寬度） ═════════
    await capture('rider-join.jpg', `${WEB_URL}/join/${encodeURIComponent(demo.links.riderInviteToken)}`, {
      width: 430,
      height: 760,
      waitMs: 2000,
    });

    // 寫入 localStorage 模擬已加入車手
    const storedRider = {
      version: 1,
      eventId: demo.event.id,
      inviteToken: demo.links.riderInviteToken,
      riderToken: demo.joined.riderToken,
      pairingCode: demo.joined.pairingCode,
      rider: demo.joined.rider,
      event: demo.event,
      savedAt: Date.now(),
      hasRecoveryPassword: true,
    };
    await evaluate(`localStorage.setItem('cgel.rider.${demo.event.id}', ${JSON.stringify(JSON.stringify(storedRider))});`);

    await evaluate(`localStorage.setItem('cgel.rider.device.${demo.event.id}', 'web');`);
    await capture('rider-ride-web.jpg', `${WEB_URL}/ride/${demo.event.id}`, { width: 430, height: 760, waitMs: 2500 });

    await capture('rider-traccar.jpg', `${WEB_URL}/ride/${demo.event.id}/traccar`, { width: 430, height: 760, waitMs: 2000 });

    const openDeviceGuide = () =>
      evaluate(`(() => {
        const el = document.querySelector('.tg-device');
        if (el) el.scrollIntoView({ behavior: 'instant', block: 'start' });
        const det = document.querySelector('.rd-karoo-install');
        if (det) det.open = true;
      })()`);
    await evaluate(`localStorage.setItem('cgel.rider.device.${demo.event.id}', 'garmin');`);
    await capture('rider-garmin-guide.jpg', `${WEB_URL}/ride/${demo.event.id}`, {
      width: 430,
      height: 760,
      waitMs: 2000,
      afterLoad: openDeviceGuide,
    });
    await evaluate(`localStorage.setItem('cgel.rider.device.${demo.event.id}', 'karoo');`);
    await capture('rider-karoo-guide.jpg', `${WEB_URL}/ride/${demo.event.id}`, {
      width: 430,
      height: 760,
      waitMs: 2000,
      afterLoad: openDeviceGuide,
    });

    console.log('[done] 所有參考截圖已完成！');
  } finally {
    if (cdp) cdp.close();
    for (const [proc, name] of procs.reverse()) killPid(proc, name);
    await sleep(800);
    rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
