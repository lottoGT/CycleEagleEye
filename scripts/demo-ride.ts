/**
 * 示範約騎腳本（教學錄影與 README 截圖用）。
 *
 * 功能：
 *   在目標 server 上匯入台北河濱示範路線（大稻埕碼頭 → 淡水）、建立進行中活動、
 *   啟動 6 位模擬假車手並以配對 API 改成親切暱稱，定時在聊天室發送車手／觀戰者對話，
 *   最後印出主辦人頁、車手邀請連結與觀戰連結。按 Ctrl-C 會停止模擬器並結束。
 *
 * 用法：
 *   npm run demo:ride -- --server http://127.0.0.1:3610 --passcode <密碼>
 *   npm run demo:ride -- --server http://127.0.0.1:3610 --passcode <密碼> --speed 4 --reset
 *
 * 參數與環境變數：
 *   --server <url>       目標 server 網址（也可用環境變數 DEMO_SERVER，預設 http://127.0.0.1:3300）
 *   --passcode <密碼>    主辦人登入密碼（也可用環境變數 ADMIN_PASSCODE）
 *   --speed <倍率>       模擬器時間倍率 0.1–20（預設 4，約 10 分鐘騎完 20.8 km）
 *   --reset              先把上一次建立的示範活動完成並移到垃圾桶，再重新建立
 *   -h, --help           顯示說明
 *
 * 示範路線 GPX（scripts/demo/dadaocheng-tamsui.gpx）說明：
 *   此檔案已事先用 BRouter（API.planRoute，profile: trekking，途經點：大稻埕碼頭 → 社子島 → 關渡宮 → 淡水金色水岸）
 *   規劃並匯出存進 repo，因此執行本腳本時不需要啟動 BRouter。
 *   若未來要重新產生此 GPX：先啟動 BRouter（npm run brouter:start）與 server，登入後呼叫
 *   POST API.planRoute（或 POST API.routes + GET API.exportRoute(id, 'gpx')）即可覆蓋該檔。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API,
  CHAT_MAX_CHARS,
  CHAT_MIN_INTERVAL_MS,
  CHAT_NICKNAME_MAX_CHARS,
  type ChatMessage,
  type CreateEventRequest,
  type EventLinks,
  type HostEventSummary,
  type HostRider,
  type PairDeviceResponse,
  type RideEvent,
  type Route,
  type SendChatRequest,
  type SimulatorStartRequest,
  type SimulatorStatus,
} from '@cgel/shared';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_GPX_PATH = path.join(HERE, 'demo', 'dadaocheng-tamsui.gpx');
export const DEFAULT_CHAT_PATH = path.join(HERE, 'demo', 'chat.json');

export const DEMO_ROUTE_NAME = '台北河濱｜大稻埕碼頭 → 淡水';
export const DEMO_EVENT_TITLE = '示範約騎｜河濱晨騎';
export const DEMO_MEETING_POINT = '大稻埕碼頭（五號水門廣場）';
export const DEMO_RIDER_NAMES = ['小風', '阿輪', '爬坡王', '破風手', '咖啡控', '追風貓'] as const;

export const DEFAULT_SERVER = 'http://127.0.0.1:3300';
export const DEFAULT_RIDERS = 6;
/** 河濱約 20.8 km，一般步調約 32 km/h；4 倍速約 10 分鐘騎完 */
export const DEFAULT_SPEED = 4;
export const DEFAULT_INTERVAL_MS = 1000;
export const EVENT_DURATION_MS = 3 * 60 * 60_000;
export const CHAT_INITIAL_DELAY_MS = 3_000;
export const CHAT_DELAY_MIN_MS = 20_000;
export const CHAT_DELAY_MAX_MS = 40_000;

export interface DemoOptions {
  server: string;
  passcode: string;
  speed: number;
  reset: boolean;
  help: boolean;
}

export type DemoChatLine =
  | { role: 'rider'; riderIndex: number; text: string }
  | { role: 'spectator'; nickname: string; text: string };

export interface ApiClient {
  baseUrl: string;
  request<T>(apiPath: string, init?: RequestInit & { json?: unknown; bearer?: string }): Promise<T>;
}

export interface DemoSetupResult {
  event: RideEvent;
  route: Route;
  links: EventLinks;
  simulator: SimulatorStatus;
  riderTokens: string[];
  riderNames: string[];
}

export function usageText(): string {
  return [
    '用法：npm run demo:ride -- --server http://127.0.0.1:3610 --passcode <密碼> [--speed 4] [--reset]',
    '',
    '選項：',
    `  --server <url>     目標 server（可用環境變數 DEMO_SERVER，預設 ${DEFAULT_SERVER}）`,
    '  --passcode <密碼>  主辦人密碼（可用環境變數 ADMIN_PASSCODE）',
    `  --speed <倍率>     模擬時間倍率 0.1–20（預設 ${DEFAULT_SPEED}，約 10 分鐘騎完 20.8 km）`,
    '  --reset            先把前一場示範活動移到垃圾桶再重建',
    '  -h, --help         顯示此說明',
  ].join('\n');
}

function readFlagValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} 缺少參數值`);
  }
  return value;
}

export function parseArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): DemoOptions {
  let server = env.DEMO_SERVER?.trim() || DEFAULT_SERVER;
  let passcode = env.ADMIN_PASSCODE ?? '';
  let speed = DEFAULT_SPEED;
  let reset = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--reset') {
      reset = true;
    } else if (arg === '--server') {
      server = readFlagValue(argv, i, '--server').trim();
      i++;
    } else if (arg.startsWith('--server=')) {
      server = arg.slice('--server='.length).trim();
    } else if (arg === '--passcode') {
      passcode = readFlagValue(argv, i, '--passcode');
      i++;
    } else if (arg.startsWith('--passcode=')) {
      passcode = arg.slice('--passcode='.length);
    } else if (arg === '--speed') {
      speed = Number(readFlagValue(argv, i, '--speed'));
      i++;
    } else if (arg.startsWith('--speed=')) {
      speed = Number(arg.slice('--speed='.length));
    } else {
      throw new Error(`不認得的參數：${arg}`);
    }
  }

  server = server.replace(/\/+$/, '');
  if (!help) {
    if (!/^https?:\/\/.+/.test(server)) {
      throw new Error(`--server 必須是 http:// 或 https:// 開頭的網址，收到：${server}`);
    }
    if (!passcode) {
      throw new Error('請提供主辦人密碼：--passcode <密碼> 或設定環境變數 ADMIN_PASSCODE');
    }
    if (!Number.isFinite(speed) || speed < 0.1 || speed > 20) {
      throw new Error(`--speed 必須介於 0.1 到 20 之間，收到：${speed}`);
    }
  }

  return { server, passcode, speed, reset, help };
}

/** 從 HTTP 回應取出 Set-Cookie 的 key=value（Node fetch 不會自動保存 cookie） */
export function extractCookiePairs(res: Response): Record<string, string> {
  const hdrs = res.headers as Headers & { getSetCookie?: () => string[] };
  const rawList = typeof hdrs.getSetCookie === 'function'
    ? hdrs.getSetCookie()
    : res.headers.get('set-cookie')
      ? [res.headers.get('set-cookie')!]
      : [];

  const cookies: Record<string, string> = {};
  for (const line of rawList) {
    const firstPart = line.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eq = firstPart.indexOf('=');
    if (eq <= 0) continue;
    cookies[firstPart.slice(0, eq)] = firstPart.slice(eq + 1);
  }
  return cookies;
}

export function createApiClient(baseUrl: string, fetchImpl: typeof fetch = fetch): ApiClient {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const cookieJar: Record<string, string> = {};

  return {
    baseUrl: normalizedBase,
    async request<T>(apiPath: string, init: RequestInit & { json?: unknown; bearer?: string } = {}): Promise<T> {
      const headers = new Headers(init.headers);
      if (init.bearer) {
        headers.set('authorization', `Bearer ${init.bearer}`);
      } else {
        const cookieEntries = Object.entries(cookieJar);
        if (cookieEntries.length > 0 && !headers.has('cookie')) {
          headers.set('cookie', cookieEntries.map(([k, v]) => `${k}=${v}`).join('; '));
        }
      }

      let body = init.body;
      if (init.json !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(init.json);
      }

      const res = await fetchImpl(`${normalizedBase}${apiPath}`, { ...init, headers, body });
      Object.assign(cookieJar, extractCookiePairs(res));

      const text = await res.text();
      if (!res.ok) {
        let detail = text;
        try {
          const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
          if (parsed?.error?.code || parsed?.error?.message) {
            detail = `${parsed.error.code ?? 'error'}: ${parsed.error.message ?? text}`;
          }
        } catch {
          // 保留原始回應文字
        }
        throw new Error(`${init.method ?? 'GET'} ${apiPath} 失敗 (${res.status})：${detail}`);
      }

      if (res.status === 204 || !text) return undefined as T;
      return JSON.parse(text) as T;
    },
  };
}

export function loadDemoGpx(gpxPath: string = DEFAULT_GPX_PATH): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(fs.readFileSync(gpxPath));
}

export function loadDemoChat(chatPath: string = DEFAULT_CHAT_PATH): DemoChatLine[] {
  const raw = JSON.parse(fs.readFileSync(chatPath, 'utf8')) as unknown;
  if (!Array.isArray(raw)) {
    throw new Error('chat.json 必須是陣列');
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`chat.json 第 ${idx + 1} 筆格式錯誤`);
    }
    const obj = item as Record<string, unknown>;
    const text = typeof obj.text === 'string' ? obj.text.trim() : '';
    if (!text || Array.from(text).length > CHAT_MAX_CHARS) {
      throw new Error(`chat.json 第 ${idx + 1} 筆文字長度不符（1–${CHAT_MAX_CHARS} 字）`);
    }
    if (obj.role === 'rider') {
      const riderIndex = Number(obj.riderIndex);
      if (!Number.isInteger(riderIndex) || riderIndex < 0) {
        throw new Error(`chat.json 第 ${idx + 1} 筆 riderIndex 無效`);
      }
      return { role: 'rider', riderIndex, text };
    }
    if (obj.role === 'spectator') {
      const nickname = typeof obj.nickname === 'string' ? obj.nickname.trim() : '';
      if (!nickname || Array.from(nickname).length > CHAT_NICKNAME_MAX_CHARS) {
        throw new Error(`chat.json 第 ${idx + 1} 筆觀戰者暱稱長度不符（1–${CHAT_NICKNAME_MAX_CHARS} 字）`);
      }
      return { role: 'spectator', nickname, text };
    }
    throw new Error(`chat.json 第 ${idx + 1} 筆 role 必須是 rider 或 spectator`);
  });
}

/**
 * 把上一次建立的示範活動移到垃圾桶：
 * 若活動還在進行中（live），API.eventTrash 會回 409，因此要先停模擬器並呼叫 API.eventFinish。
 */
export async function resetPreviousDemoEvents(client: ApiClient): Promise<string[]> {
  const events = await client.request<HostEventSummary[]>(API.events);
  const targets = events.filter((e) => e.title === DEMO_EVENT_TITLE);
  const trashedIds: string[] = [];

  for (const ev of targets) {
    await client.request(API.simulator(ev.id), { method: 'DELETE' });
    if (ev.status === 'live') {
      await client.request(API.eventFinish(ev.id), { method: 'POST' });
    }
    await client.request(API.eventTrash(ev.id), { method: 'POST' });
    trashedIds.push(ev.id);
  }
  return trashedIds;
}

/**
 * 登入、匯入示範路線、建立活動、啟動模擬器並將假車手配對改名。
 */
export async function setupDemoRide(
  client: ApiClient,
  opts: {
    passcode: string;
    speed: number;
    reset: boolean;
    gpxPath?: string;
    nowMs?: () => number;
    log?: (line: string) => void;
  },
): Promise<DemoSetupResult> {
  const log = opts.log ?? console.log;
  const now = (opts.nowMs ?? Date.now)();

  await client.request(API.login, { method: 'POST', json: { passcode: opts.passcode } });
  log('[1/5] 主辦人登入成功');

  if (opts.reset) {
    const trashed = await resetPreviousDemoEvents(client);
    log(
      trashed.length > 0
        ? `[reset] 已將前一場示範活動移到垃圾桶：${trashed.join(', ')}`
        : '[reset] 沒有找到需要清理的示範活動',
    );
  }

  const gpxBytes = loadDemoGpx(opts.gpxPath);
  const form = new FormData();
  form.set('file', new File([gpxBytes], 'dadaocheng-tamsui.gpx', { type: 'application/gpx+xml' }));
  form.set('name', DEMO_ROUTE_NAME);
  const route = await client.request<Route>(API.importRoute, { method: 'POST', body: form });
  log(`[2/5] 已匯入示範路線「${route.name}」（${(route.distanceM / 1000).toFixed(2)} km）`);

  const createReq: CreateEventRequest = {
    title: DEMO_EVENT_TITLE,
    description: '大稻埕碼頭出發，沿淡水河右岸經過社子島與關渡，一路騎到淡水金色水岸的輕鬆晨騎。',
    rules: [
      '請配戴安全帽並遵守河濱自行車道速限',
      '路口減速慢行，注意行人與對向來車',
      '需要休息或機械狀況請在聊天室通知大家',
    ],
    meetingPoint: DEMO_MEETING_POINT,
    startsAt: now,
    endsAt: now + EVENT_DURATION_MS,
    routeId: route.id,
    region: 'TW',
    // 示範活動都是假車手在公開碼頭出發，關閉起終點隱私遮蔽讓打開觀戰頁立刻看得到全部光點
    privacyEndpointM: 0,
  };
  const event = await client.request<RideEvent>(API.events, { method: 'POST', json: createReq });
  const links = await client.request<EventLinks>(API.eventLinks(event.id));
  log(`[3/5] 已建立示範活動「${event.title}」（id: ${event.id}）`);

  const simReq: SimulatorStartRequest = {
    riders: DEFAULT_RIDERS,
    timeScale: opts.speed,
    intervalMs: DEFAULT_INTERVAL_MS,
  };
  const simulator = await client.request<SimulatorStatus>(API.simulator(event.id), {
    method: 'POST',
    json: simReq,
  });
  log(`[4/5] 已啟動模擬器（${simulator.riderIds.length} 位車手，時間倍率 ${simulator.timeScale}x）`);

  // 利用既有的配對碼與車手設定 API，把模擬器預設名字換成好辨認的示範暱稱，並保留 riderToken 供聊天發言
  const hostRiders = await client.request<HostRider[]>(API.joinEvent(event.id));
  const simRiderSet = new Set(simulator.riderIds);
  const simRiders = hostRiders.filter((r) => simRiderSet.has(r.id));
  const riderTokens: string[] = [];
  const riderNames: string[] = [];

  for (let i = 0; i < simRiders.length; i++) {
    const hr = simRiders[i]!;
    const paired = await client.request<PairDeviceResponse>(API.pairDevice, {
      method: 'POST',
      json: { pairingCode: hr.pairingCode },
    });
    const desiredName = DEMO_RIDER_NAMES[i % DEMO_RIDER_NAMES.length]!;
    const renamed = await client.request<RideEvent & { name: string }>(API.riderMe(event.id), {
      method: 'PATCH',
      bearer: paired.riderToken,
      json: { name: desiredName },
    });
    riderTokens.push(paired.riderToken);
    riderNames.push(renamed.name);
  }
  log(`[5/5] 已設定假車手暱稱：${riderNames.join('、')}`);

  return { event, route, links, simulator, riderTokens, riderNames };
}

export function spectatorClientIdFor(nickname: string, indexMap: Map<string, string>): string {
  const existing = indexMap.get(nickname);
  if (existing) return existing;
  const id = `demo_spec_${String(indexMap.size + 1).padStart(2, '0')}`;
  indexMap.set(nickname, id);
  return id;
}

export async function sendDemoChatLine(
  client: ApiClient,
  ctx: {
    eventId: string;
    spectatorToken: string;
    riderTokens: readonly string[];
    spectatorIds: Map<string, string>;
    lastSentAt: Map<string, number>;
    nowMs?: () => number;
    sleepImpl?: (ms: number) => Promise<void>;
  },
  line: DemoChatLine,
): Promise<ChatMessage> {
  const nowFn = ctx.nowMs ?? Date.now;
  const sleep = ctx.sleepImpl ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let senderKey: string;
  let apiPath: string;
  let bearer: string | undefined;
  let body: SendChatRequest;

  if (line.role === 'rider') {
    const token = ctx.riderTokens[line.riderIndex % ctx.riderTokens.length];
    if (!token) throw new Error(`找不到第 ${line.riderIndex} 位模擬車手的 token`);
    senderKey = `rider:${line.riderIndex % ctx.riderTokens.length}`;
    apiPath = API.eventChat(ctx.eventId);
    bearer = token;
    body = { text: line.text };
  } else {
    const clientId = spectatorClientIdFor(line.nickname, ctx.spectatorIds);
    senderKey = `spectator:${clientId}`;
    apiPath = `${API.eventChat(ctx.eventId)}?t=${encodeURIComponent(ctx.spectatorToken)}`;
    body = { text: line.text, nickname: line.nickname, clientId };
  }

  const prev = ctx.lastSentAt.get(senderKey);
  if (prev !== undefined) {
    const elapsed = nowFn() - prev;
    if (elapsed < CHAT_MIN_INTERVAL_MS) {
      await sleep(CHAT_MIN_INTERVAL_MS - elapsed);
    }
  }

  const msg = await client.request<ChatMessage>(apiPath, {
    method: 'POST',
    bearer,
    json: body,
  });
  ctx.lastSentAt.set(senderKey, nowFn());
  return msg;
}

export function startChatScheduler(opts: {
  client: ApiClient;
  eventId: string;
  spectatorToken: string;
  riderTokens: readonly string[];
  lines: readonly DemoChatLine[];
  initialDelayMs?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  randomFn?: () => number;
  onSent?: (msg: ChatMessage, index: number, total: number) => void;
  onComplete?: () => void;
  onError?: (err: unknown) => void;
}): { stop: () => void; done: Promise<void> } {
  const initialDelayMs = opts.initialDelayMs ?? CHAT_INITIAL_DELAY_MS;
  const minDelayMs = opts.minDelayMs ?? CHAT_DELAY_MIN_MS;
  const maxDelayMs = opts.maxDelayMs ?? CHAT_DELAY_MAX_MS;
  const randomFn = opts.randomFn ?? Math.random;
  const spectatorIds = new Map<string, string>();
  const lastSentAt = new Map<string, number>();

  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let idx = 0;

  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const nextDelay = () => {
    if (idx === 0) return initialDelayMs;
    return Math.round(minDelayMs + randomFn() * Math.max(0, maxDelayMs - minDelayMs));
  };

  const scheduleNext = () => {
    if (stopped) {
      resolveDone();
      return;
    }
    if (idx >= opts.lines.length) {
      opts.onComplete?.();
      resolveDone();
      return;
    }
    timer = setTimeout(() => {
      void tick();
    }, nextDelay());
  };

  const tick = async () => {
    if (stopped || idx >= opts.lines.length) {
      resolveDone();
      return;
    }
    const currentIndex = idx++;
    const line = opts.lines[currentIndex]!;
    try {
      const msg = await sendDemoChatLine(
        opts.client,
        {
          eventId: opts.eventId,
          spectatorToken: opts.spectatorToken,
          riderTokens: opts.riderTokens,
          spectatorIds,
          lastSentAt,
        },
        line,
      );
      opts.onSent?.(msg, currentIndex + 1, opts.lines.length);
    } catch (err) {
      opts.onError?.(err);
    }
    scheduleNext();
  };

  scheduleNext();

  return {
    done,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      resolveDone();
    },
  };
}

export function formatSummaryLines(serverUrl: string, setup: DemoSetupResult): string[] {
  const base = serverUrl.replace(/\/+$/, '');
  return [
    '',
    '================ 示範約騎已啟動 ================',
    `活動名稱：${setup.event.title}`,
    `活動 ID ：${setup.event.id}`,
    `主辦人頁：${base}/host/events/${setup.event.id}`,
    `車手邀請：${base}/join/${setup.links.riderInviteToken}`,
    `觀戰連結：${base}/watch/${setup.links.spectatorToken}`,
    '================================================',
    '模擬器與聊天室運行中，按 Ctrl-C 停止模擬器並結束。',
    '',
  ];
}

async function main(): Promise<void> {
  const envPath = path.resolve(HERE, '..', '.env');
  if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usageText());
    return;
  }

  const client = createApiClient(opts.server);
  const setup = await setupDemoRide(client, {
    passcode: opts.passcode,
    speed: opts.speed,
    reset: opts.reset,
  });

  for (const line of formatSummaryLines(opts.server, setup)) {
    console.log(line);
  }

  const lines = loadDemoChat();
  const chat = startChatScheduler({
    client,
    eventId: setup.event.id,
    spectatorToken: setup.links.spectatorToken,
    riderTokens: setup.riderTokens,
    lines,
    onSent(msg, index, total) {
      const roleLabel = msg.kind === 'rider' ? '車手' : '觀戰';
      console.log(`[chat ${index}/${total}][${roleLabel}] ${msg.nickname}：${msg.text}`);
    },
    onComplete() {
      console.log('[chat] 示範台詞已全數送出，模擬器繼續運行中（按 Ctrl-C 停止並結束）。');
    },
    onError(err) {
      console.error('[chat] 發送失敗：', err instanceof Error ? err.message : err);
    },
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[demo] 收到 ${signal}，正在停止模擬器...`);
    chat.stop();
    try {
      await client.request(API.simulator(setup.event.id), { method: 'DELETE' });
      console.log('[demo] 模擬器已停止，結束。');
    } catch (err) {
      console.error('[demo] 停止模擬器時發生錯誤：', err instanceof Error ? err.message : err);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  // 保持行程運行直到使用者按 Ctrl-C
  await new Promise<void>(() => {});
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error('[demo-ride] 執行失敗：', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
