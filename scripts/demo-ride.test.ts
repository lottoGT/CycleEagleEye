import { describe, expect, it } from 'vitest';
import {
  API,
  CHAT_MAX_CHARS,
  CHAT_MIN_INTERVAL_MS,
  CHAT_NICKNAME_MAX_CHARS,
  buildRoutePoints,
  parseRouteFile,
  type ChatHistoryResponse,
  type HostEventSummary,
  type RoomSnapshot,
} from '@cgel/shared';
import { createApp } from '../apps/server/src/app.js';
import { openDb } from '../apps/server/src/db.js';
import { createServices } from '../apps/server/src/services.js';
import {
  DEMO_EVENT_TITLE,
  DEMO_RIDER_NAMES,
  createApiClient,
  formatSummaryLines,
  loadDemoChat,
  loadDemoGpx,
  parseArgs,
  sendDemoChatLine,
  setupDemoRide,
  startChatScheduler,
} from './demo-ride.js';

function createTestServer() {
  let now = Date.UTC(2026, 11, 4, 8, 0, 0);
  const services = createServices({
    db: openDb(':memory:'),
    clock: () => now,
    adminPasscode: 'demo-secret',
    minBroadcastIntervalMs: 0,
  });
  const app = createApp(services);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(url);
    return app.request(`${u.pathname}${u.search}`, init);
  };
  return {
    app,
    services,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    client: createApiClient('http://127.0.0.1:3610', fetchImpl),
  };
}

describe('demo assets', () => {
  it('ships a valid GPX route (~20-25 km) that parses cleanly', () => {
    const bytes = loadDemoGpx();
    const parsed = parseRouteFile('gpx', bytes);
    const points = buildRoutePoints(parsed.points);
    const totalM = points[points.length - 1]!.distM;
    expect(points.length).toBeGreaterThan(200);
    expect(totalM).toBeGreaterThan(20_000);
    expect(totalM).toBeLessThan(25_000);
  });

  it('ships valid chat lines within character and nickname limits', () => {
    const lines = loadDemoChat();
    expect(lines.length).toBeGreaterThanOrEqual(18);
    expect(lines.some((l) => l.role === 'rider')).toBe(true);
    expect(lines.some((l) => l.role === 'spectator')).toBe(true);
    for (const line of lines) {
      expect(Array.from(line.text).length).toBeGreaterThan(0);
      expect(Array.from(line.text).length).toBeLessThanOrEqual(CHAT_MAX_CHARS);
      if (line.role === 'spectator') {
        expect(Array.from(line.nickname).length).toBeGreaterThan(0);
        expect(Array.from(line.nickname).length).toBeLessThanOrEqual(CHAT_NICKNAME_MAX_CHARS);
      } else {
        expect(line.riderIndex).toBeGreaterThanOrEqual(0);
        expect(line.riderIndex).toBeLessThan(DEMO_RIDER_NAMES.length);
      }
    }
  });
});

describe('parseArgs', () => {
  it('accepts CLI flags and falls back to env vars', () => {
    const cli = parseArgs(['--server', 'http://127.0.0.1:3610/', '--passcode', 'pw', '--speed', '6', '--reset'], {});
    expect(cli).toEqual({
      server: 'http://127.0.0.1:3610',
      passcode: 'pw',
      speed: 6,
      reset: true,
      help: false,
    });

    const fromEnv = parseArgs([], { DEMO_SERVER: 'http://127.0.0.1:3610', ADMIN_PASSCODE: 'env-pw' });
    expect(fromEnv.server).toBe('http://127.0.0.1:3610');
    expect(fromEnv.passcode).toBe('env-pw');
    expect(fromEnv.speed).toBe(4);
    expect(fromEnv.reset).toBe(false);
  });

  it('rejects missing passcode or invalid speed', () => {
    expect(() => parseArgs([], {})).toThrow(/ADMIN_PASSCODE/);
    expect(() => parseArgs(['--passcode', 'pw', '--speed', '99'], {})).toThrow(/0\.1.*20/);
  });
});

describe('setupDemoRide end-to-end', () => {
  it('imports route, creates live event, starts 6 renamed simulated riders, sends rider & spectator chat, and resets cleanly', async () => {
    const srv = createTestServer();
    try {
      const setup = await setupDemoRide(srv.client, {
        passcode: 'demo-secret',
        speed: 4,
        reset: false,
        nowMs: srv.now,
        log: () => {},
      });

      expect(setup.event.title).toBe(DEMO_EVENT_TITLE);
      expect(setup.event.status).toBe('live');
      expect(setup.simulator.running).toBe(true);
      expect(setup.simulator.riderIds).toHaveLength(6);
      expect(setup.riderNames).toEqual([...DEMO_RIDER_NAMES]);

      const snap = await srv.client.request<RoomSnapshot>(
        `${API.snapshot(setup.event.id)}?t=${encodeURIComponent(setup.links.spectatorToken)}`,
      );
      expect(snap.riders).toHaveLength(6);
      expect(snap.riders.map((r) => r.name)).toEqual([...DEMO_RIDER_NAMES]);
      expect(snap.states).toHaveLength(6);
      expect(snap.states.every((s) => s.source === 'simulator')).toBe(true);

      const summary = formatSummaryLines('http://127.0.0.1:3610', setup).join('\n');
      expect(summary).toContain(`/host/events/${setup.event.id}`);
      expect(summary).toContain(`/join/${setup.links.riderInviteToken}`);
      expect(summary).toContain(`/watch/${setup.links.spectatorToken}`);

      // 驗證車手與觀戰者都能發話，且遵守間隔限制
      const spectatorIds = new Map<string, string>();
      const lastSentAt = new Map<string, number>();
      const sleeps: number[] = [];
      const lines = loadDemoChat();
      const firstRiderLine = lines.find((l) => l.role === 'rider')!;
      const firstSpecLine = lines.find((l) => l.role === 'spectator')!;

      await sendDemoChatLine(
        srv.client,
        {
          eventId: setup.event.id,
          spectatorToken: setup.links.spectatorToken,
          riderTokens: setup.riderTokens,
          spectatorIds,
          lastSentAt,
          nowMs: srv.now,
          sleepImpl: async (ms) => {
            sleeps.push(ms);
            srv.advance(ms);
          },
        },
        firstRiderLine,
      );
      await sendDemoChatLine(
        srv.client,
        {
          eventId: setup.event.id,
          spectatorToken: setup.links.spectatorToken,
          riderTokens: setup.riderTokens,
          spectatorIds,
          lastSentAt,
          nowMs: srv.now,
          sleepImpl: async (ms) => {
            sleeps.push(ms);
            srv.advance(ms);
          },
        },
        firstSpecLine,
      );
      // 同一位觀戰者緊接著再送一次時，應補齊 CHAT_MIN_INTERVAL_MS
      await sendDemoChatLine(
        srv.client,
        {
          eventId: setup.event.id,
          spectatorToken: setup.links.spectatorToken,
          riderTokens: setup.riderTokens,
          spectatorIds,
          lastSentAt,
          nowMs: srv.now,
          sleepImpl: async (ms) => {
            sleeps.push(ms);
            srv.advance(ms);
          },
        },
        firstSpecLine,
      );
      expect(sleeps).toEqual([CHAT_MIN_INTERVAL_MS]);

      const history = await srv.client.request<ChatHistoryResponse>(
        `${API.eventChat(setup.event.id)}?t=${encodeURIComponent(setup.links.spectatorToken)}`,
      );
      expect(history.messages).toHaveLength(3);
      expect(history.messages[0]!.kind).toBe('rider');
      expect(history.messages[1]!.kind).toBe('spectator');

      // --reset 應先把 live 活動 finish 再移進垃圾桶並重建
      const resetSetup = await setupDemoRide(srv.client, {
        passcode: 'demo-secret',
        speed: 5,
        reset: true,
        nowMs: srv.now,
        log: () => {},
      });
      expect(resetSetup.event.id).not.toBe(setup.event.id);
      const activeEvents = await srv.client.request<HostEventSummary[]>(API.events);
      expect(activeEvents.map((e) => e.id)).toEqual([resetSetup.event.id]);
      expect(srv.services.events.isTrashed(setup.event.id)).toBe(true);
    } finally {
      srv.services.dispose();
    }
  });

  it('runs chat scheduler over short test delays and stops cleanly', async () => {
    const srv = createTestServer();
    try {
      const setup = await setupDemoRide(srv.client, {
        passcode: 'demo-secret',
        speed: 4,
        reset: false,
        nowMs: srv.now,
        log: () => {},
      });

      const sent: string[] = [];
      const scheduler = startChatScheduler({
        client: srv.client,
        eventId: setup.event.id,
        spectatorToken: setup.links.spectatorToken,
        riderTokens: setup.riderTokens,
        lines: loadDemoChat().slice(0, 2),
        initialDelayMs: 5,
        minDelayMs: 5,
        maxDelayMs: 5,
        onSent: (m) => sent.push(`${m.kind}:${m.nickname}`),
      });

      await scheduler.done;
      expect(sent).toHaveLength(2);
    } finally {
      srv.services.dispose();
    }
  });
});
