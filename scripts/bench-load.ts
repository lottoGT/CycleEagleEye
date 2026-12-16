/**
 * CycleEagleEye 隔離壓測腳本：量測不同車手數與觀眾 WebSocket 連線數下的
 * 單一 RoomSnapshot 大小、server 上傳頻寬（bytes/s）、server CPU 與 RSS 記憶體。
 *
 * 用法：
 *   npx tsx scripts/bench-load.ts --help
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import {
  API,
  WS_PATH,
  buildRoutePoints,
  parseGpx,
  type CreateEventRequest,
  type EventLinks,
  type JoinEventResponse,
  type RideEvent,
  type Route,
  type RoutePoint,
  type TelemetryReport,
} from '@cgel/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_GPX = path.join(REPO_ROOT, 'scripts/demo/dadaocheng-tamsui.gpx');
const PASSCODE = 'bench-passcode-1234';

export const HELP_TEXT = `CycleEagleEye 負載與頻寬實測腳本（僅限本機 127.0.0.1 隔離測試 server）

用法：
  npx tsx scripts/bench-load.ts [選項]

選項：
  --riders <人數>         車手人數，1–1000（預設 50）
  --spectators <人數>     觀眾 WebSocket 連線數，0–1000（預設 50）
  --interval-ms <毫秒>    每位車手回報間隔（預設 5000）
  --duration <秒>         量測視窗秒數（預設 15）
  --warmup <秒>           暖機等待秒數（預設 2）
  --transport <http|ws>   車手回報方式：http（模擬車錶/HTTP）或 ws（模擬手機網頁）（預設 http）
  --port <埠號>           本機隔離測試 server 埠號，限 3900–3999（預設 3955）
  --gpx <路徑>            路線 GPX 檔（預設 scripts/demo/dadaocheng-tamsui.gpx）
  --no-compress           關閉 client 端 permessage-deflate（用來對照未壓縮基準）
  --matrix                依序執行完整實測矩陣（車手 10/50/200 × 觀眾 10/50/200，含 ws 車手對照）
  --json                  另外輸出 JSON 格式結果
  -h, --help              顯示此說明

範例：
  npx tsx scripts/bench-load.ts --riders 50 --spectators 50 --duration 15
  npx tsx scripts/bench-load.ts --riders 200 --spectators 200 --transport ws
  npx tsx scripts/bench-load.ts --matrix --duration 12`;

interface Options {
  riders: number;
  spectators: number;
  intervalMs: number;
  durationSec: number;
  warmupSec: number;
  transport: 'http' | 'ws';
  port: number;
  gpx: string;
  noCompress: boolean;
  matrix: boolean;
  json: boolean;
}

function parseIntOpt(raw: string, name: string, min: number, max: number): number {
  const n = Number(raw);
  if (!raw.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`參數 --${name} 必須為 ${min}–${max} 的整數（收到 ${raw}）`);
  }
  return n;
}

function parseOptions(argv: string[]): Options | null {
  const { values } = parseArgs({
    args: argv,
    options: {
      riders: { type: 'string', default: '50' },
      spectators: { type: 'string', default: '50' },
      'interval-ms': { type: 'string', default: '5000' },
      duration: { type: 'string', default: '15' },
      warmup: { type: 'string', default: '2' },
      transport: { type: 'string', default: 'http' },
      port: { type: 'string', default: '3955' },
      gpx: { type: 'string', default: DEFAULT_GPX },
      'no-compress': { type: 'boolean', default: false },
      matrix: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(HELP_TEXT);
    return null;
  }
  const transport = values.transport;
  if (transport !== 'http' && transport !== 'ws') {
    throw new Error(`--transport 只能是 http 或 ws（收到 ${transport}）`);
  }
  return {
    riders: parseIntOpt(values.riders, 'riders', 1, 1000),
    spectators: parseIntOpt(values.spectators, 'spectators', 0, 1000),
    intervalMs: parseIntOpt(values['interval-ms'], 'interval-ms', 200, 60_000),
    durationSec: parseIntOpt(values.duration, 'duration', 3, 300),
    warmupSec: parseIntOpt(values.warmup, 'warmup', 0, 60),
    transport,
    port: parseIntOpt(values.port, 'port', 3900, 3999),
    gpx: path.resolve(values.gpx),
    noCompress: values['no-compress'],
    matrix: values.matrix,
    json: values.json,
  };
}

/** 解析 macOS/Linux `ps -o time=`（如 `0:01.23` 或 `1:02:03.45`）成秒數 */
function parsePsCpuTime(raw: string): number {
  const trimmed = raw.trim();
  const parts = trimmed.split(':');
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  return Number.NaN;
}

interface ProcSample {
  cpuTimeSec: number;
  psCpuPct: number;
  rssKb: number;
}

function sampleProcess(pid: number): ProcSample {
  const out = execFileSync('ps', ['-o', 'time=,%cpu=,rss=', '-p', String(pid)], {
    encoding: 'utf8',
  }).trim();
  const tokens = out.split(/\s+/);
  return {
    cpuTimeSec: parsePsCpuTime(tokens[0] ?? '0:00.00'),
    psCpuPct: Number(tokens[1] ?? '0'),
    rssKb: Number(tokens[2] ?? '0'),
  };
}

/** 直接以 node:http 讀取原始回應位元組（不自動解壓），用來量測 HTTP gzip 實際傳輸大小 */
function probeHttpBytes(url: string, headers: Record<string, string> = {}): Promise<{ status: number; encoding: string | null; bytes: number }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          encoding: (res.headers['content-encoding'] as string | undefined) ?? null,
          bytes,
        });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

interface IsolatedServer {
  pid: number;
  baseUrl: string;
  wsUrl: string;
  dataDir: string;
  stop: () => Promise<void>;
}

async function startIsolatedServer(port: number): Promise<IsolatedServer> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-bench-'));
  const envFile = path.join(dataDir, '.env');
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      CGEL_ENV_FILE: envFile,
      OSM_LOCAL: 'off',
      RECAP_VIDEO_ENABLED: '0',
      ADMIN_PASSCODE: PASSCODE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (!child.pid) throw new Error('無法取得測試 server PID');
  const pid = child.pid;
  const logs: string[] = [];
  child.stdout?.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr?.on('data', (chunk) => logs.push(String(chunk)));

  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}${WS_PATH}`;

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`測試 server 提早結束 (${child.exitCode}):\n${logs.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}${API.health}`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // waiting for listen
    }
    await sleep(100);
  }
  if (!ready) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
    throw new Error(`測試 server 啟動逾時:\n${logs.join('')}`);
  }

  const stop = async () => {
    if (child.exitCode === null) {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already exited
      }
      await Promise.race([exited, sleep(3000)]);
      if (child.exitCode === null) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // ignore
        }
        await Promise.race([exited, sleep(1000)]);
      }
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  };

  return { pid, baseUrl, wsUrl, dataDir, stop };
}

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ res: Response; data: T }> {
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${url}: ${text}`);
  }
  return { res, data: (text ? JSON.parse(text) : undefined) as T };
}

interface WsClientHandle {
  ws: WebSocket;
  compressed: boolean;
  wireBytesRead: () => number;
  close: () => Promise<void>;
}

function openWsClient(
  wsUrl: string,
  hello: { role: 'spectator' | 'rider'; eventId: string; token: string },
  perMessageDeflate: boolean,
  onPayload: (rawBytes: number, msg: { type: string; snapshot?: unknown }) => void,
): Promise<WsClientHandle> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate });
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.close();
        reject(new Error(`WS hello timeout (${hello.role})`));
      }
    }, 15_000);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', ...hello }));
    });

    ws.on('message', (data) => {
      const rawText = typeof data === 'string' ? data : String(data);
      const rawBytes = Buffer.byteLength(rawText, 'utf8');
      const parsed = JSON.parse(rawText) as { type: string; snapshot?: unknown };
      if (!settled && parsed.type === 'snapshot') {
        settled = true;
        clearTimeout(timer);
        onPayload(rawBytes, parsed);
        resolve({
          ws,
          compressed: ws.extensions.includes('permessage-deflate'),
          wireBytesRead: () => (ws as unknown as { _socket?: { bytesRead?: number } })._socket?.bytesRead ?? 0,
          close: () =>
            new Promise<void>((done) => {
              if (ws.readyState === WebSocket.CLOSED) return done();
              ws.once('close', () => done());
              ws.close();
            }),
        });
        return;
      }
      onPayload(rawBytes, parsed);
    });

    ws.on('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`WS connection error (${hello.role})`));
      }
    });
  });
}

export interface BenchResult {
  riders: number;
  spectators: number;
  transport: 'http' | 'ws';
  wsCompression: boolean;
  intervalMs: number;
  durationSec: number;
  wsSubscribers: number;
  telemetrySent: number;
  telemetryErrors: number;
  snapshotSizeBytes: { min: number; avg: number; max: number };
  wsSnapshotMsgBytes: { min: number; avg: number; max: number };
  wsWireBytesPerSnapshot: number;
  compressionSavedPct: number;
  httpSnapshotRawBytes: number;
  httpSnapshotGzipBytes: number;
  snapshotsReceivedTotal: number;
  snapshotsPerSecPerClient: number;
  serverRawBytesPerSec: number;
  serverWireBytesPerSec: number;
  serverRawMbps: number;
  serverWireMbps: number;
  cpuPctWindow: number;
  psCpuPctLast: number;
  rssMb: { start: number; avg: number; max: number };
  systemLoadAvg1m: number;
}

async function runScenario(opts: Options): Promise<BenchResult> {
  const gpxXml = fs.readFileSync(opts.gpx, 'utf8');
  const routePoints: RoutePoint[] = buildRoutePoints(parseGpx(gpxXml).points);
  if (routePoints.length < 2) throw new Error('GPX 路線點不足');

  const server = await startIsolatedServer(opts.port);
  const clients: WsClientHandle[] = [];
  const timers: NodeJS.Timeout[] = [];

  try {
    // 1. Login host
    const loginRes = await fetch(`${server.baseUrl}${API.login}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: PASSCODE }),
    });
    if (!loginRes.ok) throw new Error(`登入失敗: ${loginRes.status}`);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    // 2. Import route
    const form = new FormData();
    form.append('file', new Blob([gpxXml], { type: 'application/gpx+xml' }), path.basename(opts.gpx));
    form.append('name', '示範壓測路線');
    const { data: route } = await apiJson<Route>(`${server.baseUrl}${API.importRoute}`, {
      method: 'POST',
      headers: { cookie },
      body: form,
    });

    // 3. Create live event
    const now = Date.now();
    const createBody: CreateEventRequest = {
      title: `壓測活動 R${opts.riders}-S${opts.spectators}`,
      description: '負載測試',
      rules: ['測試規則'],
      meetingPoint: '起點',
      startsAt: now - 60_000,
      endsAt: now + 2 * 3600_000,
      routeId: route.id,
      region: 'TW',
      maxRiders: Math.max(200, opts.riders),
      privacyEndpointM: 0,
    };
    const { data: event } = await apiJson<RideEvent>(`${server.baseUrl}${API.events}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(createBody),
    });

    const { data: links } = await apiJson<EventLinks>(`${server.baseUrl}${API.eventLinks(event.id)}`, {
      headers: { cookie },
    });

    // 4. Join riders (sequential in small batches to avoid SQLite busy spikes)
    const joinedRiders: JoinEventResponse[] = [];
    for (let i = 0; i < opts.riders; i++) {
      const { data: joined } = await apiJson<JoinEventResponse>(`${server.baseUrl}${API.joinEvent(event.id)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          inviteToken: links.riderInviteToken,
          name: `車手${String(i + 1).padStart(3, '0')}`,
          avatarId: 'letter',
          acceptedRules: true,
          shareHeartRate: true,
          sharePower: true,
          shareMetrics: true,
        }),
      });
      joinedRiders.push(joined);
    }

    // 5. Measurement counters
    let measuring = false;
    let totalRawBytes = 0;
    let totalSnapshots = 0;
    let snapObjMin = Infinity;
    let snapObjMax = 0;
    let snapObjSum = 0;
    let wsMsgMin = Infinity;
    let wsMsgMax = 0;
    let wsMsgSum = 0;
    let wsMsgSampleCount = 0;

    const onWsMessage = (rawBytes: number, msg: { type: string; snapshot?: unknown }) => {
      if (!measuring) return;
      totalRawBytes += rawBytes;
      if (msg.type === 'snapshot' && msg.snapshot !== undefined) {
        totalSnapshots += 1;
        // Sample snapshot JSON size up to once per ~50 messages to avoid extra client JSON overhead
        if (wsMsgSampleCount === 0 || totalSnapshots % Math.max(1, opts.spectators) === 1) {
          const objBytes = Buffer.byteLength(JSON.stringify(msg.snapshot), 'utf8');
          snapObjMin = Math.min(snapObjMin, objBytes);
          snapObjMax = Math.max(snapObjMax, objBytes);
          snapObjSum += objBytes;
          wsMsgMin = Math.min(wsMsgMin, rawBytes);
          wsMsgMax = Math.max(wsMsgMax, rawBytes);
          wsMsgSum += rawBytes;
          wsMsgSampleCount += 1;
        }
      }
    };

    const useCompression = !opts.noCompress;

    // 6. Connect spectators in batches of 25
    for (let i = 0; i < opts.spectators; i += 25) {
      const batch = Array.from({ length: Math.min(25, opts.spectators - i) }, () =>
        openWsClient(
          server.wsUrl,
          { role: 'spectator', eventId: event.id, token: links.spectatorToken },
          useCompression,
          onWsMessage,
        ),
      );
      clients.push(...(await Promise.all(batch)));
    }

    // 7. Connect riders (if WS) and send initial telemetry for all riders
    const riderWsMap = new Map<string, WsClientHandle>();
    if (opts.transport === 'ws') {
      for (let i = 0; i < joinedRiders.length; i += 25) {
        const slice = joinedRiders.slice(i, i + 25);
        const batch = await Promise.all(
          slice.map(async (jr) => ({
            id: jr.rider.id,
            handle: await openWsClient(
              server.wsUrl,
              { role: 'rider', eventId: event.id, token: jr.riderToken },
              useCompression,
              onWsMessage,
            ),
          })),
        );
        for (const item of batch) {
          riderWsMap.set(item.id, item.handle);
          clients.push(item.handle);
        }
      }
    }

    const riderIdx = new Array<number>(opts.riders).fill(0);
    const sendTelemetry = async (i: number) => {
      const ptIdx = riderIdx[i]! % routePoints.length;
      riderIdx[i] = ptIdx + 1;
      const pt = routePoints[ptIdx]!;
      const report: TelemetryReport = {
        ts: Date.now(),
        lat: pt.lat,
        lng: pt.lng,
        eleM: pt.eleM ?? 10,
        speedMps: 8.5,
        headingDeg: 90,
        accuracyM: 5,
        hrBpm: 145 + (i % 20),
        powerW: 210 + (i % 40),
        cadenceRpm: 88,
        source: 'phone',
      };
      const jr = joinedRiders[i]!;
      if (opts.transport === 'ws') {
        const ws = riderWsMap.get(jr.rider.id)!.ws;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'telemetry', report }));
        }
      } else {
        const res = await fetch(`${server.baseUrl}${API.telemetry(event.id)}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${jr.riderToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ reports: [report] }),
        });
        if (!res.ok) throw new Error(`telemetry HTTP ${res.status}`);
      }
    };

    // Initial report so every rider has active state in RoomSnapshot
    for (let i = 0; i < opts.riders; i += 25) {
      const end = Math.min(opts.riders, i + 25);
      await Promise.all(Array.from({ length: end - i }, (_, k) => sendTelemetry(i + k)));
    }

    if (opts.warmupSec > 0) {
      await sleep(opts.warmupSec * 1000);
    }

    // 8. Start measurement window
    let telemetrySent = 0;
    let telemetryErrors = 0;
    const rssSamplesMb: number[] = [];
    const startSample = sampleProcess(server.pid);
    rssSamplesMb.push(startSample.rssKb / 1024);
    const wireBytesStart = clients.map((c) => c.wireBytesRead());
    const t0 = performance.now();
    measuring = true;

    // Stagger rider reporting across intervalMs so updates arrive steadily
    for (let i = 0; i < opts.riders; i++) {
      const offsetMs = Math.floor((i * opts.intervalMs) / opts.riders);
      const startTimer = setTimeout(() => {
        const fire = () => {
          sendTelemetry(i)
            .then(() => {
              if (measuring) telemetrySent += 1;
            })
            .catch(() => {
              if (measuring) telemetryErrors += 1;
            });
        };
        fire();
        const iv = setInterval(fire, opts.intervalMs);
        timers.push(iv);
      }, offsetMs);
      timers.push(startTimer);
    }

    // Sample server RSS every 1s
    const psTimer = setInterval(() => {
      try {
        rssSamplesMb.push(sampleProcess(server.pid).rssKb / 1024);
      } catch {
        // ignore transient ps error
      }
    }, 1000);
    timers.push(psTimer);

    await sleep(opts.durationSec * 1000);

    measuring = false;
    const t1 = performance.now();
    const totalWireBytes = clients.reduce(
      (sum, c, idx) => sum + Math.max(0, c.wireBytesRead() - wireBytesStart[idx]!),
      0,
    );
    for (const tm of timers) {
      clearTimeout(tm);
      clearInterval(tm);
    }
    const endSample = sampleProcess(server.pid);
    rssSamplesMb.push(endSample.rssKb / 1024);

    // 單次探測 HTTP API.snapshot 未壓縮 vs gzip 實際位元組（模擬 Karoo / HTTP 輪詢）
    const snapUrl = `${server.baseUrl}${API.snapshot(event.id)}?t=${links.spectatorToken}`;
    const [httpRaw, httpGzip] = await Promise.all([
      probeHttpBytes(snapUrl, { 'accept-encoding': 'identity' }),
      probeHttpBytes(snapUrl, { 'accept-encoding': 'gzip' }),
    ]);

    const elapsedSec = (t1 - t0) / 1000;
    const cpuDeltaSec = Math.max(0, endSample.cpuTimeSec - startSample.cpuTimeSec);
    const cpuPctWindow = (cpuDeltaSec / elapsedSec) * 100;
    const wsSubscribers = opts.spectators + (opts.transport === 'ws' ? opts.riders : 0);

    const serverRawBytesPerSec = totalRawBytes / elapsedSec;
    const serverWireBytesPerSec = totalWireBytes / elapsedSec;
    const avgRss = rssSamplesMb.reduce((a, b) => a + b, 0) / rssSamplesMb.length;
    const wsCompression = clients.length > 0 && clients.every((c) => c.compressed);
    const wsWireBytesPerSnapshot = totalSnapshots > 0 ? Math.round(totalWireBytes / totalSnapshots) : 0;
    const compressionSavedPct =
      totalRawBytes > 0 ? Number(((1 - totalWireBytes / totalRawBytes) * 100).toFixed(1)) : 0;

    return {
      riders: opts.riders,
      spectators: opts.spectators,
      transport: opts.transport,
      wsCompression,
      intervalMs: opts.intervalMs,
      durationSec: Number(elapsedSec.toFixed(2)),
      wsSubscribers,
      telemetrySent,
      telemetryErrors,
      snapshotSizeBytes: {
        min: wsMsgSampleCount ? snapObjMin : 0,
        avg: wsMsgSampleCount ? Math.round(snapObjSum / wsMsgSampleCount) : 0,
        max: wsMsgSampleCount ? snapObjMax : 0,
      },
      wsSnapshotMsgBytes: {
        min: wsMsgSampleCount ? wsMsgMin : 0,
        avg: wsMsgSampleCount ? Math.round(wsMsgSum / wsMsgSampleCount) : 0,
        max: wsMsgSampleCount ? wsMsgMax : 0,
      },
      wsWireBytesPerSnapshot,
      compressionSavedPct,
      httpSnapshotRawBytes: httpRaw.bytes,
      httpSnapshotGzipBytes: httpGzip.bytes,
      snapshotsReceivedTotal: totalSnapshots,
      snapshotsPerSecPerClient: wsSubscribers > 0 ? Number((totalSnapshots / wsSubscribers / elapsedSec).toFixed(2)) : 0,
      serverRawBytesPerSec: Math.round(serverRawBytesPerSec),
      serverWireBytesPerSec: Math.round(serverWireBytesPerSec),
      serverRawMbps: Number(((serverRawBytesPerSec * 8) / 1_000_000).toFixed(3)),
      serverWireMbps: Number(((serverWireBytesPerSec * 8) / 1_000_000).toFixed(3)),
      cpuPctWindow: Number(cpuPctWindow.toFixed(1)),
      psCpuPctLast: endSample.psCpuPct,
      rssMb: {
        start: Number(rssSamplesMb[0]!.toFixed(1)),
        avg: Number(avgRss.toFixed(1)),
        max: Number(Math.max(...rssSamplesMb).toFixed(1)),
      },
      systemLoadAvg1m: Number(os.loadavg()[0]!.toFixed(2)),
    };
  } finally {
    for (const tm of timers) {
      clearTimeout(tm);
      clearInterval(tm);
    }
    await Promise.allSettled(clients.map((c) => c.close()));
    await server.stop();
  }
}

function formatResultLine(r: BenchResult): string {
  const kb = (b: number) => `${(b / 1024).toFixed(1)} KB`;
  return [
    `車手=${r.riders}`,
    `觀眾=${r.spectators}`,
    `傳輸=${r.transport}`,
    `壓縮=${r.wsCompression ? 'deflate' : 'off'}`,
    `快照=${kb(r.snapshotSizeBytes.avg)}→${kb(r.wsWireBytesPerSnapshot)} (-${r.compressionSavedPct}%)`,
    `上傳=${kb(r.serverWireBytesPerSec)}/s (${r.serverWireMbps.toFixed(2)} Mbps, 未壓 ${r.serverRawMbps.toFixed(2)} Mbps)`,
    `HTTP=${kb(r.httpSnapshotRawBytes)}→${kb(r.httpSnapshotGzipBytes)}`,
    `CPU=${r.cpuPctWindow}%`,
    `RSS=${r.rssMb.avg} MB (peak ${r.rssMb.max} MB)`,
    `load1m=${r.systemLoadAvg1m}`,
  ].join(' | ');
}

async function main() {
  const opts = parseOptions(process.argv.slice(2));
  if (!opts) return;

  if (!opts.matrix) {
    const res = await runScenario(opts);
    console.log(formatResultLine(res));
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    return;
  }

  const scenarios: Array<{ riders: number; spectators: number; transport: 'http' | 'ws' }> = [
    // 車手人數 × 觀眾人數（車手走 HTTP 模擬車錶/HTTP 遙測，觀眾純 WS）
    { riders: 10, spectators: 10, transport: 'http' },
    { riders: 10, spectators: 50, transport: 'http' },
    { riders: 10, spectators: 200, transport: 'http' },
    { riders: 50, spectators: 10, transport: 'http' },
    { riders: 50, spectators: 50, transport: 'http' },
    { riders: 50, spectators: 200, transport: 'http' },
    { riders: 200, spectators: 10, transport: 'http' },
    { riders: 200, spectators: 50, transport: 'http' },
    { riders: 200, spectators: 200, transport: 'http' },
    // 對照組：車手也開 WebSocket（手機網頁模式，車手本人也會收快照）
    { riders: 10, spectators: 10, transport: 'ws' },
    { riders: 50, spectators: 50, transport: 'ws' },
    { riders: 200, spectators: 200, transport: 'ws' },
  ];

  const results: BenchResult[] = [];
  for (let i = 0; i < scenarios.length; i++) {
    const sc = scenarios[i]!;
    const port = opts.port + (i % 10); // stay within 3900-3999
    if (port > 3999) throw new Error('port 超出 3900-3999');
    const res = await runScenario({ ...opts, ...sc, port });
    results.push(res);
    console.log(`[${i + 1}/${scenarios.length}] ${formatResultLine(res)}`);
  }

  if (opts.json) {
    console.log('\n--- JSON ---');
    console.log(JSON.stringify(results, null, 2));
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
