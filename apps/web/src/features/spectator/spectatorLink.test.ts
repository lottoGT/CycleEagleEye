import { describe, expect, it } from 'vitest';
import { TRAFFIC_ATTRIBUTION, type RouteTrafficResponse } from '@cgel/shared';
import { reconnectDelay, SpectatorLink, type LinkStatus, type SocketLike, type SpectatorChatEvent } from './spectatorLink.js';
import { snapshot } from './fixtures.js';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.closed = true;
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

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const link = new SpectatorLink({
    eventId: 'e1',
    token: 'tok',
    openSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1234,
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
  });
  let last: LinkStatus | null = null;
  link.subscribe((s) => (last = s));
  return { link, sockets, timers, status: () => last as unknown as LinkStatus };
}

describe('SpectatorLink', () => {
  it('sends a spectator hello and stores snapshots', () => {
    const { link, sockets, status } = setup();
    link.start();
    sockets[0]!.open();
    expect(JSON.parse(sockets[0]!.sent[0]!)).toEqual({ type: 'hello', role: 'spectator', eventId: 'e1', token: 'tok' });
    expect(status().link).toBe('connecting');
    sockets[0]!.receive({ type: 'snapshot', snapshot: snapshot() });
    expect(status()).toMatchObject({ link: 'open', lastSnapshotAt: 1234, endedAt: null });
    expect(status().snapshot?.eventId).toBe('e1');
  });

  it('reconnects with exponential backoff and resets it after a snapshot', () => {
    const { link, sockets, timers, status } = setup();
    link.start();
    sockets[0]!.drop();
    expect(status().link).toBe('reconnecting');
    expect(timers[0]!.ms).toBe(1000);
    timers[0]!.fn();
    sockets[1]!.drop();
    expect(timers[1]!.ms).toBe(2000);
    timers[1]!.fn();
    sockets[2]!.open();
    sockets[2]!.receive({ type: 'snapshot', snapshot: snapshot() });
    sockets[2]!.drop();
    expect(timers[2]!.ms).toBe(1000);
    expect(reconnectDelay(10)).toBe(15_000);
  });

  it('marks the ride ended on ride_ended or an ended snapshot, and reopens if the end is extended', () => {
    const { link, sockets, status } = setup();
    link.start();
    sockets[0]!.open();
    sockets[0]!.receive({ type: 'ride_ended', endedAt: 500 });
    expect(status().endedAt).toBe(500);
    sockets[0]!.receive({ type: 'snapshot', snapshot: snapshot({ status: 'ended', endsAt: 500 }) });
    expect(status().endedAt).toBe(500);
    sockets[0]!.receive({ type: 'snapshot', snapshot: snapshot({ status: 'live', endsAt: 900 }) });
    expect(status().endedAt).toBeNull();
    sockets[0]!.receive({ type: 'snapshot', snapshot: snapshot({ status: 'ended', endsAt: 900 }) });
    expect(status().endedAt).toBe(900);
  });

  it('stops for good when the link is invalid', () => {
    const { link, sockets, timers, status } = setup();
    link.start();
    sockets[0]!.open();
    sockets[0]!.receive({ type: 'error', code: 'unauthorized', message: 'x' });
    sockets[0]!.drop();
    expect(status().fatal).toBe('unauthorized');
    expect(sockets[0]!.closed).toBe(true);
    expect(timers).toHaveLength(0);
  });

  it('ignores malformed messages', () => {
    const { link, sockets, status } = setup();
    link.start();
    sockets[0]!.onmessage?.({ data: 'not json' });
    sockets[0]!.receive({ type: 'snapshot', snapshot: { nope: 1 } });
    expect(status().snapshot).toBeNull();
  });

  it('nudge reconnects immediately; dispose stops everything', () => {
    const { link, sockets, timers } = setup();
    link.start();
    sockets[0]!.drop();
    link.nudge();
    expect(timers[0]!.cleared).toBe(true);
    expect(sockets).toHaveLength(2);
    link.dispose();
    expect(sockets[1]!.closed).toBe(true);
    sockets[1]!.drop();
    expect(sockets).toHaveLength(2);
  });

  it('forwards chat and chat_deleted events and increments openSeq on reconnect', () => {
    const { link, sockets, timers, status } = setup();
    const events: SpectatorChatEvent[] = [];
    const unsub = link.subscribeChat((ev) => events.push(ev));

    link.start();
    sockets[0]!.open();
    expect(status().openSeq).toBe(0);
    sockets[0]!.receive({ type: 'snapshot', snapshot: snapshot() });
    expect(status().openSeq).toBe(1);
    // 同一條連線後續快照不應再遞增 openSeq
    sockets[0]!.receive({ type: 'snapshot', snapshot: snapshot() });
    expect(status().openSeq).toBe(1);

    const chatMsg = {
      id: 'c1',
      eventId: 'e1',
      sentAt: 2000,
      kind: 'rider',
      riderId: 'r1',
      clientId: null,
      nickname: '阿明',
      text: '機械故障了',
      quickId: 'mechanical',
    };
    sockets[0]!.receive({ type: 'chat', message: chatMsg });
    sockets[0]!.receive({ type: 'chat_deleted', messageId: 'c1' });
    expect(events).toEqual([
      { type: 'chat', message: chatMsg },
      { type: 'chat_deleted', messageId: 'c1' },
    ]);

    // 斷線重連後收到快照：openSeq 變為 2
    sockets[0]!.drop();
    timers[0]!.fn();
    sockets[1]!.open();
    sockets[1]!.receive({ type: 'snapshot', snapshot: snapshot() });
    expect(status().openSeq).toBe(2);

    unsub();
    sockets[1]!.receive({ type: 'chat_deleted', messageId: 'c2' });
    expect(events).toHaveLength(2);
  });

  it('forwards traffic updates from WebSocket', () => {
    const { link, sockets } = setup();
    const received: RouteTrafficResponse[] = [];
    const unsub = link.subscribeTraffic((t) => received.push(t));
    link.start();
    sockets[0]!.open();
    const payload: RouteTrafficResponse = {
      segments: [
        {
          startDistM: 0,
          endDistM: 500,
          status: 'busy',
          speedKmh: 38,
          volumePerMin: null,
          direction: 'same',
          source: 'live_section',
          updatedAt: 1000,
        },
      ],
      updatedAt: 1000,
      liveAvailable: true,
      warning: null,
      sources: [{ source: 'tdx', state: 'ok', fetchedAt: 1000, error: null }],
      attribution: TRAFFIC_ATTRIBUTION,
    };
    sockets[0]!.receive({ type: 'traffic', traffic: payload });
    expect(received).toEqual([payload]);
    unsub();
    sockets[0]!.receive({ type: 'traffic', traffic: payload });
    expect(received).toHaveLength(1);
  });
});

it('times the ride from public departure on the server clock', async () => {
  const { liveRideTime } = await import('./BroadcastTitleBar.js');
  const { link, sockets, status } = setup();
  link.start();
  sockets[0]!.open();
  expect(liveRideTime(status(), 1234)).toBe('等待出發');
  sockets[0]!.receive({ type: 'snapshot', snapshot: { ...snapshot(), firstPublicAt: 10000, serverTime: 5034000 } });
  expect(liveRideTime(status(), 2234)).toBe('騎乘 1:23:45');
});
