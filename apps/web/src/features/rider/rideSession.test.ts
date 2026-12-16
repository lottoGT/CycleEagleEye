import { describe, expect, it } from 'vitest';
import { HEARTBEAT_INTERVAL_MS, TELEMETRY_OPENS_BEFORE_START_MS, type RoomSnapshot } from '@cgel/shared';
import {
  HTTP_INTERVAL_MS,
  RideSession,
  type HttpResult,
  type SocketLike,
} from './rideSession.js';

const T0 = Date.UTC(2026, 10, 20, 0, 0, 0);
const START = T0 + 10 * 60_000; // 已在開放時間內（開始前 30 分鐘開放）
const END = T0 + 3 * 60 * 60_000;

/** 手動推進的時鐘與計時器 */
function fakeClock(start = T0) {
  let now = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (h: unknown) => void timers.delete(h as number),
    pending: () => timers.size,
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | undefined;
        for (const e of timers) if (e[1].at <= target && (!next || e[1].at < next[1].at)) next = e;
        if (!next) break;
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].fn();
        await flush();
      }
      now = target;
      await flush();
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: unknown[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({});
  }
}

function snapshot(over: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return { eventId: 'ev1', status: 'live', serverTime: T0, endsAt: END, riders: [], states: [], groups: [], rankingMode: 'route', ...over };
}

function setup(opts: { startsAt?: number; endsAt?: number; ws?: boolean } = {}) {
  const clock = fakeClock();
  const sockets: FakeSocket[] = [];
  let snapResult: HttpResult<RoomSnapshot> = { ok: true, data: snapshot() };
  const session = new RideSession({
    eventId: 'ev1',
    riderToken: 'tok',
    event: { startsAt: opts.startsAt ?? START, endsAt: opts.endsAt ?? END },
    openSocket:
      opts.ws === false
        ? null
        : () => {
            const s = new FakeSocket();
            sockets.push(s);
            return s;
          },
    fetchSnapshot: async () => snapResult,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: () => 0.5,
  });
  return {
    clock,
    sockets,
    session,
    setSnap: (r: typeof snapResult) => (snapResult = r),
    /** 連上並完成 hello */
    async connectWs(i = sockets.length - 1) {
      const s = sockets[i]!;
      s.open();
      s.receive({ type: 'snapshot', snapshot: snapshot() });
      await flush();
      return s;
    },
  };
}

describe('RideSession', () => {
  it('opens the ride window without starting telemetry', async () => {
    const startsAt = T0 + 2 * 60 * 60_000;
    const t = setup({ startsAt });
    t.session.start();
    await flush();
    expect(t.session.state.phase).toBe('waiting');
    // WebSocket 仍然連上，用來看其他人
    expect(t.sockets).toHaveLength(1);

    await t.clock.advance(startsAt - TELEMETRY_OPENS_BEFORE_START_MS - T0 - 2000);
    await t.clock.advance(3000);
    expect(t.session.state.phase).toBe('open');
    const ws = await t.connectWs();
    t.session.onVisible();
    await t.clock.advance(HEARTBEAT_INTERVAL_MS);
    expect(ws.sent[0]).toEqual({ type: 'hello', role: 'rider', eventId: 'ev1', token: 'tok' });
    expect(ws.sent).not.toContainEqual(expect.objectContaining({ type: 'telemetry' }));
  });

  it('sends a heartbeat over WebSocket while the ride is open, and none after it ends', async () => {
    const t = setup();
    t.session.start();
    const ws = await t.connectWs();
    const beats = () => ws.sent.filter((m) => (m as { type: string }).type === 'heartbeat').length;
    await t.clock.advance(1000);
    expect(beats()).toBe(1);
    await t.clock.advance(HEARTBEAT_INTERVAL_MS - 1000);
    expect(beats()).toBe(1);
    await t.clock.advance(1000);
    expect(beats()).toBe(2);
    ws.receive({ type: 'ride_ended', endedAt: T0 });
    await t.clock.advance(HEARTBEAT_INTERVAL_MS * 3);
    expect(beats()).toBe(2);
  });

  it('falls back to HTTP, and reconnects with backoff', async () => {
    const t = setup();
    t.session.start();
    await t.connectWs();
    t.sockets[0]!.drop();
    expect(t.session.state.link).toBe('offline');

    t.setSnap({ ok: false, status: 0, code: 'network' });
    await t.clock.advance(1000);
    // 第一次重連約 1 秒後
    expect(t.sockets).toHaveLength(2);
    t.sockets[1]!.drop();
    await t.clock.advance(1500);
    expect(t.sockets).toHaveLength(2); // 第二次退避 2 秒
    await t.clock.advance(1000);
    expect(t.sockets).toHaveLength(3);
    t.sockets[2]!.drop();

    t.setSnap({ ok: true, data: snapshot() });
    await t.clock.advance(20_000);
    expect(t.session.state.link).toBe('http');

    await t.connectWs(t.sockets.length - 1);
    expect(t.session.state.link).toBe('ws');
  });

  it('stops everything when the server sends ride_ended', async () => {
    const t = setup();
    t.session.start();
    const ws = await t.connectWs();
    ws.receive({ type: 'ride_ended', endedAt: T0 });
    await flush();
    expect(t.session.state.phase).toBe('ended');
    expect(t.session.state.endReason).toBe('server');
    expect(ws.closed).toBe(true);
    await t.clock.advance(120_000);
    expect(t.sockets).toHaveLength(1);
    expect(t.clock.pending()).toBe(0);
  });

  it('stops when the phone clock reaches endsAt even without the server', async () => {
    const t = setup({ endsAt: T0 + 60_000, ws: false });
    t.setSnap({ ok: false, status: 0, code: 'network' });
    t.session.start();
    await flush();
    await t.clock.advance(60_000);
    expect(t.session.state.phase).toBe('ended');
    expect(t.session.state.endReason).toBe('time');
    expect(t.clock.pending()).toBe(0);
  });

  it('stops when an HTTP snapshot answers ride_ended', async () => {
    const t = setup({ ws: false });
    t.session.start();
    await flush();
    t.setSnap({ ok: false, status: 409, code: 'ride_ended' });
    await t.clock.advance(HTTP_INTERVAL_MS);
    expect(t.session.state.phase).toBe('ended');
    expect(t.clock.pending()).toBe(0);
  });

  it('stops when a snapshot says the ride has ended or endsAt moved earlier', async () => {
    const t = setup();
    t.session.start();
    const ws = await t.connectWs();
    ws.receive({ type: 'snapshot', snapshot: snapshot({ endsAt: T0 - 1 }) });
    await flush();
    expect(t.session.state.phase).toBe('ended');
  });

  it('never starts when opened after the end', async () => {
    const t = setup({ startsAt: T0 - 5 * 60 * 60_000, endsAt: T0 - 60_000 });
    t.session.start();
    await flush();
    expect(t.session.state.phase).toBe('ended');
    expect(t.sockets).toHaveLength(0);
  });

  it('stops on an invalid rider token without retrying', async () => {
    const t = setup();
    t.session.start();
    const ws = t.sockets[0]!;
    ws.open();
    ws.receive({ type: 'error', code: 'unauthorized', message: '車手 token 無效' });
    ws.drop();
    await t.clock.advance(60_000);
    expect(t.session.state.fatal).toBe('unauthorized');
    expect(t.sockets).toHaveLength(1);
  });

  it('sends set_privacy over WebSocket when connected and returns false when disconnected or ended', async () => {
    const t = setup();
    t.session.start();
    expect(t.session.setPrivacy({ shareHeartRate: false })).toBe(false);
    const ws = await t.connectWs();
    expect(t.session.setPrivacy({ shareHeartRate: false })).toBe(true);
    expect(t.session.setPrivacy({ sharePower: false })).toBe(true);
    expect(ws.sent.filter((m) => (m as { type: string }).type === 'set_privacy')).toEqual([
      { type: 'set_privacy', shareHeartRate: false },
      { type: 'set_privacy', sharePower: false },
    ]);
    ws.drop();
    expect(t.session.setPrivacy({ shareHeartRate: true })).toBe(false);
  });

  it('dispose stops timers and sockets', async () => {
    const t = setup();
    t.session.start();
    await t.connectWs();
    t.session.dispose();
    expect(t.sockets[0]!.closed).toBe(true);
    expect(t.clock.pending()).toBe(0);
  });

  it('forwards chat and chat_deleted over existing WebSocket', async () => {
    const t = setup();
    const received: unknown[] = [];
    const unsub = t.session.subscribeChat((ev) => received.push(ev));

    t.session.start();
    const ws = await t.connectWs();
    expect(t.session.state.wsOpenSeq).toBe(1);

    const chatMsg = {
      id: 'm-1',
      eventId: 'ev1',
      sentAt: T0 + 500,
      kind: 'rider' as const,
      riderId: 'r-2',
      clientId: null,
      nickname: '小華',
      text: '等我一下',
      quickId: 'wait' as const,
    };
    ws.receive({ type: 'chat', message: chatMsg });
    ws.receive({ type: 'chat_deleted', messageId: 'm-1' });

    expect(received).toEqual([
      { type: 'chat', message: chatMsg },
      { type: 'chat_deleted', messageId: 'm-1' },
    ]);
    expect(t.sockets).toHaveLength(1);
    await t.clock.advance(1500);

    // 斷線重連後 wsOpenSeq 遞增，供聊天重讀歷史
    ws.drop();
    await t.clock.advance(1000);
    expect(t.sockets).toHaveLength(2);
    await t.connectWs(1);
    expect(t.session.state.wsOpenSeq).toBe(2);

    unsub();
    t.sockets[1]!.receive({ type: 'chat_deleted', messageId: 'm-2' });
    expect(received).toHaveLength(2);
  });

  it('forwards traffic updates over existing WebSocket', async () => {
    const t = setup();
    const trafficList: unknown[] = [];
    const unsub = t.session.subscribeTraffic((tr) => trafficList.push(tr));
    t.session.start();
    const ws = await t.connectWs();
    const payload = {
      segments: [
        {
          startDistM: 0,
          endDistM: 800,
          status: 'flowing' as const,
          speedKmh: 62,
          volumePerMin: null,
          direction: 'same' as const,
          source: 'live_section' as const,
          updatedAt: T0,
        },
      ],
      updatedAt: T0,
      liveAvailable: true,
      warning: null,
      sources: [{ source: 'tdx' as const, state: 'ok' as const, fetchedAt: T0, error: null }],
      attribution: {
        text: 'TDX',
        licenseName: 'L1',
        licenseUrl: 'https://data.gov.tw/license',
        tdxTermsUrl: 'https://tdx.transportdata.tw/term',
      },
    };
    ws.receive({ type: 'traffic', traffic: payload });
    expect(trafficList).toEqual([payload]);
    unsub();
    ws.receive({ type: 'traffic', traffic: payload });
    expect(trafficList).toHaveLength(1);
  });

  it('keeps the connection after rider_finished and allows resuming', async () => {
    const t = setup();
    t.session.start();
    const ws = await t.connectWs();
    ws.receive({ type: 'error', code: 'rider_finished', message: '你已完成約騎，請停止定位' });
    await flush();
    expect(t.session.state.finished).toBe(true);
    expect(ws.closed).toBe(false);
    await t.clock.advance(HEARTBEAT_INTERVAL_MS * 2);
    expect(ws.sent.filter((m) => (m as { type: string }).type === 'heartbeat')).toHaveLength(0);

    t.session.setFinished(false);
    await flush();
    expect(t.session.state.finished).toBe(false);
    const h = setup({ ws: false });
    h.session.start();
    await flush();
    h.setSnap({ ok: false, status: 409, code: 'rider_finished' });
    await h.clock.advance(HTTP_INTERVAL_MS);
    expect(h.session.state.finished).toBe(true);
  });
});
