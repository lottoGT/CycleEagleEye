/**
 * WebSocket 房間連線（WS_PATH）。第一則訊息必須是 hello，驗證失敗送 error 後關閉。
 * 之後：車手可送 telemetry 與 set_share_metrics；所有人收 snapshot 與 ride_ended。
 */
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { ClientMessage, WS_PATH, type Rider, type ServerMessage, type WsErrorCode } from '@cgel/shared';
import { LINK_EXPIRED_MESSAGE } from '../auth/eventAccess.js';
import { hostTokenFromCookieHeader, isHostToken } from '../auth/hostSession.js';
import { safeEqual } from '../auth/safeEqual.js';
import type { Services } from '../services.js';
import type { RoomSubscriber } from './service.js';

const HELLO_TIMEOUT_MS = 10_000;
const MAX_MESSAGE_BYTES = 64 * 1024;

/**
 * WebSocket permessage-deflate 設定：
 * - serverNoContextTakeover / clientNoContextTakeover = true：不跨訊息保留壓縮視窗，
 *   避免每條連線長期持有字典記憶體，且 ws 只在 serverNoContextTakeover=true 時套用 threshold。
 * - threshold = 1024：小於 1 KB 的訊息（error、ride_ended、短聊天）不壓縮，節省 CPU。
 * - zlibDeflateOptions.level = 3：deflate_fast 最高等級，在 200 人快照上可節省 ~91% 頻寬且 CPU 遠低於預設 level 6。
 */
export const WS_PER_MESSAGE_DEFLATE = {
  zlibDeflateOptions: {
    chunkSize: 1024,
    memLevel: 7,
    level: 3,
  },
  zlibInflateOptions: {
    chunkSize: 10 * 1024,
  },
  clientNoContextTakeover: true,
  serverNoContextTakeover: true,
  concurrencyLimit: 10,
  threshold: 1024,
} as const;

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function sendRaw(ws: WebSocket, serialized: string): void {
  if (ws.readyState === ws.OPEN) ws.send(serialized);
}

function fail(ws: WebSocket, code: WsErrorCode, message: string, closeCode = 1008): void {
  send(ws, { type: 'error', code, message });
  ws.close(closeCode, code);
}

/** 對外連結過期（packages/shared 的 WsErrorCode 尚無 link_expired，先直接送 JSON 與 4410 關閉碼） */
function failLinkExpired(ws: WebSocket): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify({ type: 'error', code: 'link_expired', message: LINK_EXPIRED_MESSAGE }));
  }
  ws.close(4410, 'link_expired');
}

export function attachRoomSocket(server: Server, s: Services): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: WS_PER_MESSAGE_DEFLATE,
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname !== WS_PATH) return; // 留給其他模組；沒人處理時由 server 預設行為收尾
    wss.handleUpgrade(req, socket, head, (ws) => handleConnection(ws, req, s));
  });

  return wss;
}

function handleConnection(ws: WebSocket, req: IncomingMessage, s: Services): void {
  let rider: Rider | null = null;
  let unsubscribe: (() => void) | null = null;
  const helloTimer = setTimeout(() => fail(ws, 'unauthorized', '連線後必須先送 hello'), HELLO_TIMEOUT_MS);

  ws.on('close', () => {
    clearTimeout(helloTimer);
    unsubscribe?.();
  });

  ws.on('message', (data) => {
    let msg: ClientMessage;
    try {
      const parsed = ClientMessage.safeParse(JSON.parse(String(data)));
      if (!parsed.success) return fail(ws, 'bad_message', '訊息格式錯誤', 1003);
      msg = parsed.data;
    } catch {
      return fail(ws, 'bad_message', '訊息必須是 JSON', 1003);
    }

    if (!unsubscribe) {
      if (msg.type !== 'hello') return fail(ws, 'unauthorized', '第一則訊息必須是 hello');
      clearTimeout(helloTimer);
      const event = s.events.get(msg.eventId);
      if (!event) return fail(ws, 'event_not_found', '找不到活動');

      let supportId: string | undefined;
      let viewerRiderId: string | null = null;
      if (msg.role === 'rider') {
        rider = s.riders.findByToken(msg.token);
        if (!rider || rider.eventId !== event.id) return fail(ws, 'unauthorized', '車手 token 無效');
        if (s.events.isExternalLinkExpired(event.id)) return failLinkExpired(ws);
        viewerRiderId = rider.id;
      } else if (msg.role === 'support') {
        const vehicle = s.room.support.authenticate(msg.token);
        if (!vehicle || vehicle.eventId !== event.id) return fail(ws, 'unauthorized', '補給車憑證無效');
        if (s.events.isExternalLinkExpired(event.id)) return failLinkExpired(ws);
        supportId = vehicle.id;
      } else if (msg.role === 'spectator') {
        if (!msg.token || !safeEqual(msg.token, s.events.links(event.id)?.spectatorToken)) {
          return fail(ws, 'unauthorized', '觀戰連結無效或已重新產生');
        }
        if (s.events.isExternalLinkExpired(event.id)) return failLinkExpired(ws);
      } else {
        // 主辦人：hello 帶 session token，或瀏覽器在升級請求自動帶上的 httpOnly cookie
        if (!isHostToken(msg.token) && !isHostToken(hostTokenFromCookieHeader(req.headers.cookie))) {
          return fail(ws, 'unauthorized', '需要主辦人登入');
        }
      }

      const sub: RoomSubscriber = {
        role: msg.role,
        riderId: viewerRiderId,
        supportId,
        send: (m) => send(ws, m),
        sendRaw: (serialized) => sendRaw(ws, serialized),
        close: () => fail(ws, 'unauthorized', '連結已失效或活動已刪除'),
      };
      unsubscribe = s.room.subscribe(event.id, sub);
      const snapshot = s.room.snapshotFor(event.id, viewerRiderId);
      if (snapshot) send(ws, { type: 'snapshot', snapshot });
      const ended = s.room.isEnded(event.id);
      if (ended) send(ws, { type: 'ride_ended', endedAt: ended.endsAt });
      return;
    }

    if (msg.type === 'hello') return fail(ws, 'bad_message', '已經 hello 過了');
    if (!rider) return fail(ws, 'unauthorized', '只有車手可以送這個訊息');
    // 重新讀取：shareMetrics 可能被 HTTP 改過，車手也可能已被刪除
    const current = s.riders.get(rider.id);
    if (!current) return fail(ws, 'unauthorized', '車手不存在');
    rider = current;

    if (msg.type === 'telemetry') {
      const result = s.room.ingest(rider, [msg.report]);
      if (!result.ok) {
        if (result.code === 'ride_ended') {
          send(ws, { type: 'error', code: 'ride_ended', message: '活動已結束，請停止定位' });
          send(ws, { type: 'ride_ended', endedAt: s.events.get(rider.eventId)?.endsAt ?? Date.now() });
        } else if (result.code === 'rider_finished') {
          send(ws, { type: 'error', code: 'rider_finished', message: '你已完成約騎，請停止定位' });
        } else if (result.code === 'event_not_found') {
          fail(ws, 'event_not_found', '找不到活動');
        } else {
          send(ws, { type: 'error', code: 'ride_not_live', message: '活動開始前 30 分鐘才接受定位' });
        }
      }
      return;
    }

    if (msg.type === 'heartbeat') {
      s.room.heartbeat(rider);
      return;
    }

    if (msg.type === 'set_share_metrics') {
      s.riders.setShareMetrics(rider.id, msg.shareMetrics);
      s.room.notifyChanged(rider.eventId);
      return;
    }

    if (msg.type === 'set_privacy') {
      if (msg.shareHeartRate !== undefined || msg.sharePower !== undefined) {
        s.riders.updateSettings(rider.id, {
          shareHeartRate: msg.shareHeartRate,
          sharePower: msg.sharePower,
        });
        s.room.notifyChanged(rider.eventId);
      }
    }
  });
}
