import { describe, expect, it } from 'vitest';
import type { ChatMessage, RoomSnapshot } from '@cgel/shared';
import {
  applyMuteClient,
  applyUnmuteClient,
  collectMechanicalMessages,
  HostChatLink,
  shortClientId,
  syncMutedNicknames,
  type HostSocketLike,
  type MutedClientRecord,
} from './hostChatLogic.js';

function makeMsg(over: Partial<ChatMessage> & { id: string }): ChatMessage {
  return {
    eventId: 'ev1',
    sentAt: 1000,
    kind: 'spectator',
    riderId: null,
    clientId: 'client-12345678',
    nickname: '路人甲',
    text: '加油',
    quickId: null,
    ...over,
  };
}

describe('host chat mute & mechanical pure functions', () => {
  it('formats short clientId and manages mute/unmute records by clientId', () => {
    expect(shortClientId('spectator-uuid-9f8a')).toBe('9f8a');
    expect(shortClientId('abc')).toBe('abc');

    let records: MutedClientRecord[] = [];
    records = applyMuteClient(records, 'cid-aaaa1111', '小美', 100);
    records = applyMuteClient(records, 'cid-bbbb2222', '阿強', 200);
    expect(records).toEqual([
      { clientId: 'cid-aaaa1111', nickname: '小美', mutedAt: 100 },
      { clientId: 'cid-bbbb2222', nickname: '阿強', mutedAt: 200 },
    ]);

    // 同 clientId 重複禁言會更新暱稱與時間，不產生重複項目
    records = applyMuteClient(records, 'cid-aaaa1111', '小美改名', 300);
    expect(records).toHaveLength(2);
    expect(records[0]).toEqual({ clientId: 'cid-aaaa1111', nickname: '小美改名', mutedAt: 300 });

    records = applyUnmuteClient(records, 'cid-aaaa1111');
    expect(records).toEqual([{ clientId: 'cid-bbbb2222', nickname: '阿強', mutedAt: 200 }]);
  });

  it('syncs latest spectator nickname per clientId and collects mechanical messages', () => {
    const initial: MutedClientRecord[] = [{ clientId: 'cid-11112222', nickname: '舊名字', mutedAt: 50 }];
    const msgs: ChatMessage[] = [
      makeMsg({ id: '1', clientId: 'cid-11112222', nickname: '新名字', sentAt: 100 }),
      makeMsg({
        id: '2',
        kind: 'rider',
        riderId: 'r-1',
        clientId: null,
        nickname: '阿傑',
        text: '機械故障了',
        quickId: 'mechanical',
        sentAt: 200,
      }),
    ];

    expect(syncMutedNicknames(initial, msgs)).toEqual([
      { clientId: 'cid-11112222', nickname: '新名字', mutedAt: 50 },
    ]);
    expect(collectMechanicalMessages(msgs).map((m) => m.id)).toEqual(['2']);
  });
});

describe('HostChatLink', () => {
  it('authenticates as host, forwards chat/chat_deleted, and increments openSeq on reconnect', () => {
    const sockets: (HostSocketLike & {
      sent: unknown[];
      open(): void;
      receive(m: unknown): void;
      drop(): void;
    })[] = [];
    let pendingFn: (() => void) | null = null;

    const link = new HostChatLink({
      eventId: 'ev1',
      openSocket: () => {
        const s = {
          readyState: 0,
          sent: [] as unknown[],
          onopen: null as ((ev: unknown) => void) | null,
          onmessage: null as ((ev: { data: unknown }) => void) | null,
          onclose: null as ((ev: unknown) => void) | null,
          onerror: null as ((ev: unknown) => void) | null,
          send(data: string) {
            this.sent.push(JSON.parse(data));
          },
          close() {
            this.readyState = 3;
          },
          open() {
            this.readyState = 1;
            this.onopen?.({});
          },
          receive(m: unknown) {
            this.onmessage?.({ data: JSON.stringify(m) });
          },
          drop() {
            this.readyState = 3;
            this.onclose?.({});
          },
        };
        sockets.push(s);
        return s;
      },
      setTimeout: (fn) => {
        pendingFn = fn;
        return 1;
      },
      clearTimeout: () => {
        pendingFn = null;
      },
    });

    const statuses: number[] = [];
    const events: unknown[] = [];
    link.subscribe((st) => statuses.push(st.openSeq));
    link.subscribeChat((ev) => events.push(ev));

    link.start();
    const snap: RoomSnapshot = {
      eventId: 'ev1',
      status: 'live',
      serverTime: 1000,
      endsAt: 9000,
      riders: [],
      states: [],
      groups: [],
      rankingMode: 'route',
    };
    sockets[0]!.open();
    expect(sockets[0]!.sent[0]).toEqual({ type: 'hello', role: 'host', eventId: 'ev1', token: '' });
    sockets[0]!.receive({ type: 'snapshot', snapshot: snap });
    expect(statuses.at(-1)).toBe(1);

    const chatMsg = makeMsg({ id: 'm-99' });
    sockets[0]!.receive({ type: 'chat', message: chatMsg });
    sockets[0]!.receive({ type: 'chat_deleted', messageId: 'm-99' });
    expect(events).toEqual([
      { type: 'chat', message: chatMsg },
      { type: 'chat_deleted', messageId: 'm-99' },
    ]);

    sockets[0]!.drop();
    expect(pendingFn).not.toBeNull();
    pendingFn!();
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    sockets[1]!.receive({ type: 'snapshot', snapshot: snap });
    expect(statuses.at(-1)).toBe(2);

    link.dispose();
  });
});
