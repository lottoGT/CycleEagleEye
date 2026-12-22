import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import {
  ServerMessage, WS_PATH, type ClientMessage, type TelemetryReport,
} from '@cgel/shared';
import { RequestError, type RiderClient } from './client.js';

export interface AfterEndProbeOptions {
  client: RiderClient;
  eventId: string;
  bearer: string;
  endsAt: number;
  report: () => TelemetryReport;
  signal?: AbortSignal;
  log: (message: string) => void;
  /** 超過 endsAt 後多等一小段再探測，避免本機與 server 微小時間差 */
  graceMs?: number;
  wsTimeoutMs?: number;
  now?: () => number;
  openSocket?: (url: string) => WebSocket;
}

export interface AfterEndProbeResult {
  skipped?: boolean;
  httpOk: boolean;
  wsOk: boolean;
  httpDetail: string;
  wsDetail: string;
}

async function waitUntil(targetMs: number, now: () => number, signal?: AbortSignal): Promise<boolean> {
  while (now() < targetMs) {
    if (signal?.aborted) return false;
    const wait = Math.min(250, targetMs - now());
    try {
      await sleep(Math.max(1, wait), undefined, signal ? { signal } : undefined);
    } catch {
      return false;
    }
  }
  return !signal?.aborted;
}

async function probeHttp(
  client: RiderClient,
  eventId: string,
  bearer: string,
  sample: TelemetryReport,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const ack = await client.upload(eventId, bearer, [sample]);
    return { ok: false, detail: `HTTP 未被拒（status=${ack.status}，accepted=${ack.accepted}）` };
  } catch (e) {
    if (e instanceof RequestError && e.code === 'ride_ended') {
      return { ok: true, detail: `HTTP ${e.status} ride_ended` };
    }
    if (e instanceof RequestError) {
      return { ok: false, detail: `HTTP ${e.status}（${e.code}，預期 ride_ended）` };
    }
    return { ok: false, detail: 'HTTP 請求連線失敗' };
  }
}

async function probeWebSocket(
  origin: string,
  eventId: string,
  bearer: string,
  sample: TelemetryReport,
  timeoutMs: number,
  openSocket: (url: string) => WebSocket,
): Promise<{ ok: boolean; detail: string }> {
  const wsUrl = new URL(WS_PATH, origin);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';

  return new Promise(resolve => {
    let settled = false;
    let gotErrorRideEnded = false;
    let gotRideEnded = false;
    let unexpectedError: string | null = null;
    let socketError: string | null = null;

    const ws = openSocket(wsUrl.toString());
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch { /* ignore close error */ }
      if (gotErrorRideEnded && gotRideEnded) {
        resolve({ ok: true, detail: 'WebSocket error(ride_ended) + ride_ended' });
        return;
      }
      const missing: string[] = [];
      if (!gotErrorRideEnded) missing.push('缺少 error(ride_ended)');
      if (!gotRideEnded) missing.push('缺少 ride_ended 通知');
      if (unexpectedError) missing.push(`收到錯誤 ${unexpectedError}`);
      if (socketError) missing.push(socketError);
      resolve({ ok: false, detail: `WebSocket 驗證未過（${missing.join('、')}）` });
    };

    const timer = setTimeout(finish, timeoutMs);

    ws.on('open', () => {
      const hello: ClientMessage = { type: 'hello', role: 'rider', eventId, token: bearer };
      const telemetry: ClientMessage = { type: 'telemetry', report: sample };
      ws.send(JSON.stringify(hello));
      ws.send(JSON.stringify(telemetry));
    });

    ws.on('message', raw => {
      let json: unknown;
      try { json = JSON.parse(String(raw)); } catch { return; }
      const parsed = ServerMessage.safeParse(json);
      if (!parsed.success) return;
      const msg = parsed.data;
      if (msg.type === 'ride_ended') {
        gotRideEnded = true;
      } else if (msg.type === 'error') {
        if (msg.code === 'ride_ended') gotErrorRideEnded = true;
        else unexpectedError = msg.code;
      }
      if (gotErrorRideEnded && gotRideEnded) finish();
    });

    ws.on('error', () => {
      socketError = '連線錯誤';
      finish();
    });

    ws.on('close', () => {
      finish();
    });
  });
}

export async function probeAfterEnd(opts: AfterEndProbeOptions): Promise<AfterEndProbeResult> {
  const now = opts.now ?? Date.now;
  const graceMs = opts.graceMs ?? 500;
  const wsTimeoutMs = opts.wsTimeoutMs ?? 5000;
  const openSocket = opts.openSocket ?? ((url: string) => new WebSocket(url));

  const ready = await waitUntil(opts.endsAt + graceMs, now, opts.signal);
  if (!ready) {
    return { skipped: true, httpOk: false, wsOk: false, httpDetail: '已中斷', wsDetail: '已中斷' };
  }

  const http = await probeHttp(opts.client, opts.eventId, opts.bearer, opts.report());
  const ws = await probeWebSocket(opts.client.invite.origin, opts.eventId, opts.bearer, opts.report(), wsTimeoutMs, openSocket);
  const result: AfterEndProbeResult = {
    httpOk: http.ok,
    wsOk: ws.ok,
    httpDetail: http.detail,
    wsDetail: ws.detail,
  };

  if (http.ok && ws.ok) {
    opts.log(`結束後驗證通過：${http.detail}；${ws.detail}`);
    return result;
  }

  const failure = `驗證失敗：${http.detail}；${ws.detail}`;
  opts.log(failure);
  throw new Error(failure);
}
